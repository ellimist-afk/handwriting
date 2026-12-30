import { registerImageStore } from "../images/NoteImageFiles";
import {
	PageData,
	ParseResult,
	SAVE_SLICE_MS,
	newPageId,
	parsePage,
	serializePage,
} from "../model/PageData";
import { deviceNamePart } from "./InkFolder";
import { carrierSucceeds, installPageStoreLoad } from "./PageStoreLoad";
import { installPageStorePaths } from "./PageStorePaths";
import { type Baseline, baselineOf, installPageStoreAdopt, noteTook, putBaseline } from "./PageStoreAdopt";
import { installPageStoreWrite, watchInlineSave } from "./PageStoreWrite";
import { installPageStoreSchedule } from "./PageStoreSchedule";
import { installPageStoreRemove } from "./PageStoreRemove";

export interface PageAdapterLike {
	exists(path: string): Promise<boolean>;
	read(path: string): Promise<string>;
	write(path: string, data: string): Promise<void>;
	rename(from: string, to: string): Promise<void>;
	remove(path: string): Promise<void>;
	mkdir(path: string): Promise<void>;
	stat(path: string): Promise<{ mtime: number; size?: number } | null>;
	list?(path: string): Promise<{ files: string[]; folders: string[] }>;
}

export interface PageStoreHost {
	vault: { adapter: PageAdapterLike };
}

export type PageWriter = string;

let writerSeq = 0;

export function newPageWriter(label = "writer"): PageWriter {
	return `${label}#${++writerSeq}`;
}

export const WRITE_RETRY_MS = 1500;
export const WRITE_MAX_RETRIES = 3;
export const WRITE_ATTEMPTS = 1 + WRITE_MAX_RETRIES;

export function contentStamp(s: string): string {
	let a = 0x811c9dc5;
	let b = 0x811c9dc5 ^ 0xdeadbeef;
	for (let i = 0; i < s.length; i++) {
		const c = s.charCodeAt(i);
		a = Math.imul(a ^ c, 0x01000193);
		b = Math.imul(b ^ c, 0x01000197);
	}
	return `${s.length}:${a >>> 0}:${b >>> 0}`;
}

export interface ContentStampStream {
	push(s: string, from?: number, to?: number): void;
	end(): string;
}

export function beginContentStamp(): ContentStampStream {
	let a = 0x811c9dc5;
	let b = 0x811c9dc5 ^ 0xdeadbeef;
	let length = 0;
	return {
		push(s: string, from = 0, to = s.length): void {
			let x = a;
			let y = b;
			for (let i = from; i < to; i++) {
				const c = s.charCodeAt(i);
				x = Math.imul(x ^ c, 0x01000193);
				y = Math.imul(y ^ c, 0x01000197);
			}
			a = x;
			b = y;
			length += to - from;
		},
		end: () => `${length}:${a >>> 0}:${b >>> 0}`,
	};
}

const STAMP_CHUNK = 1 << 16;

export async function contentStampSliced(
	s: string,
	pause: () => Promise<void>,
	sliceMs: number = SAVE_SLICE_MS
): Promise<string> {
	const stamp = beginContentStamp();
	let since = performance.now();
	for (let at = 0; at < s.length; at += STAMP_CHUNK) {
		if (at > 0 && performance.now() - since >= sliceMs) {
			await pause();
			since = performance.now();
		}
		stamp.push(s, at, Math.min(s.length, at + STAMP_CHUNK));
	}
	return stamp.end();
}

export async function sameTextSliced(
	read: string,
	wrote: string,
	pause: () => Promise<void>,
	sliceMs: number = SAVE_SLICE_MS
): Promise<boolean> {
	if (read.length !== wrote.length) return false;
	let since = performance.now();
	for (let at = 0; at < read.length; at += STAMP_CHUNK) {
		if (at > 0 && performance.now() - since >= sliceMs) {
			await pause();
			since = performance.now();
		}
		const end = Math.min(read.length, at + STAMP_CHUNK);
		if (read.slice(at, end) !== wrote.slice(at, end)) return false;
	}
	return true;
}

export interface SaveRecord {
	tmp: string;
	base: string | null;
	self: string;
}

export const SAVE_RECORD_KEY = "handwriting-save-record-";

export class SaveNotLanded extends Error {
	constructor(readonly path: string, readonly reason: "different" | "unreadable") {
		super(`the live file did not read back as the save's bytes (${reason}): ${path}`);
		this.name = "SaveNotLanded";
	}
}

export function stripJson(path: string): string {
	return path.endsWith(".json") ? path.slice(0, -".json".length) : path;
}

export function folderOf(path: string): string {
	const i = path.lastIndexOf("/");
	return i <= 0 ? "" : path.slice(0, i);
}
export const MAX_DIRTY_MS = 5000;

export interface PreparedExternalAdoption {
	readonly pageId: string;
	readonly data: PageData;
	readonly outgoingPath?: string;
	readonly incomingPath?: string;
	readonly reused: boolean;
	readonly mtime: number;
	readonly stamp: string;
}

export type ExternalAdoptionPrep =
	| { readonly kind: "prepared"; readonly prepared: PreparedExternalAdoption }
	| { readonly kind: "stale"; readonly why: string }
	| {
			readonly kind: "unavailable";
			readonly why: string;
			readonly reason: "no-live-sidecar" | "incoming-unusable";
	  };

export type ExternalChangeObservation = "changed" | "unchanged" | "missing-live-sidecar";

export type LoadResult = ParseResult & { transient?: true };

export const EXACT_OUTGOING_KEY = "handwriting:exactOutgoing";

export const ADOPTED_BY_KEY = "handwriting:adoptedBy";

export function recoverExactPage(parsed: PageData): PageData {
	const exact = parsed.unknownTop?.[EXACT_OUTGOING_KEY];
	return exact !== undefined && exact !== null ? (exact as PageData) : parsed;
}

export function outgoingDiverges(outgoing: PageData, incoming: PageData): boolean {
	const mine = parsePage(serializePage(outgoing), outgoing.pageId).data;
	return (
		lostFrom(mine.strokes, incoming.strokes) ||
		lostFrom(mine.textBoxes, incoming.textBoxes) ||
		lostFrom(mine.images, incoming.images) ||
		lostFrom(mine.attachments ?? [], incoming.attachments ?? []) ||
		(mine.surface === "pdf" && pdfLinksLost(mine, incoming))
	);
}

function lostFrom(mine: readonly { id: string }[], theirs: readonly { id: string }[]): boolean {
	const byId = new Map(theirs.map((t) => [t.id, JSON.stringify(t)]));
	return mine.some((m) => byId.get(m.id) !== JSON.stringify(m));
}

type LinkFields = Partial<Pick<PageData, "unknownTop" | "pdfLinks">>;

export function pdfLinksLost(mine: LinkFields, incoming: LinkFields): boolean {
	if (mine.unknownTop && Object.hasOwn(mine.unknownTop, "pdfLinks")) {
		return !incoming.unknownTop || !Object.hasOwn(incoming.unknownTop, "pdfLinks") ||
			JSON.stringify(mine.unknownTop.pdfLinks) !== JSON.stringify(incoming.unknownTop.pdfLinks);
	}
	if (!mine.pdfLinks?.length) return false;
	return lostFrom(mine.pdfLinks, incoming.pdfLinks ?? []);
}

export function samePdfLinks(a: PageData, b: PageData): boolean {
	const opaque = Object.hasOwn(a.unknownTop, "pdfLinks");
	if (opaque !== Object.hasOwn(b.unknownTop, "pdfLinks")) return false;
	return opaque
		? JSON.stringify(a.unknownTop.pdfLinks) === JSON.stringify(b.unknownTop.pdfLinks)
		: JSON.stringify(a.pdfLinks) === JSON.stringify(b.pdfLinks);
}

export class PageStore {
	readonly adds = new Map<string, { out: number; note: Baseline }>();
	private beginAdd(id: string, over?: Baseline): void {
		if (!this.adds.has(id)) this.adds.set(id, { out: 0, note: baselineOf(this, id) });
		this.adds.get(id)!.out++;
		if (over) putBaseline(this, id, over);
	}
	private endAdd(id: string, wrote = false): Baseline | undefined {
		const adds = this.adds.get(id)!, found = baselineOf(this, id);
		if (--adds.out === 0) this.adds.delete(id);
		if (!wrote && found.own !== adds.note.own) adds.note = { ...found, mtime: 0, hash: found.own };
		if (found.hash === undefined || found.hash === adds.note.hash) return undefined;
		putBaseline(this, id, adds.note);
		adds.note = baselineOf(this, id);
		return found;
	}
	async appendCopyInk(id: string, add: (base: PageData | null, unread?: boolean) => PageData | null, deadline: number,
		recovery?: { separate?: boolean; id?: string; retryMissing?: boolean }): Promise<{ id: string; page: PageData; unassigned: boolean; taken?(): void } | null> {
		const verify = async (page: PageData, unassigned: boolean) => {
			const target = page.pageId;
			const version = this.scheduled.get(target);
			const file = await this.resolveFor(target);
			if (!file.found) throw new Error(`copy ${target}`);
			const read = parsePage(await this.readText(file.path), target);
			if (read.damaged || read.recovered || read.futureVersion !== undefined ||
				this.scheduled.get(target) !== version || this.hasQueuedWrite(target) || this.latestUnlanded(target) ||
				serializePage(read.data) !== serializePage(parsePage(serializePage(page), target).data)) {
				throw new Error(`copy ${target}`);
			}
			return { id: target, page: read.data, unassigned };
		};
		let timer: number | undefined;
		const timeout = new Promise<undefined>(resolve => {
			timer = window.setTimeout(() => resolve(undefined), Math.max(0, deadline - Date.now()));
		});
		try {
			while (!recovery?.separate && !recovery?.id) {
				const version = this.scheduled.get(id);
				this.beginAdd(id);
				let found: Baseline | undefined;
				const read = await Promise.race([this.load(id).catch(() => undefined).then((got) => { found = this.endAdd(id); return got; }), timeout]);
				if (read === undefined || (read && (read.damaged || read.transient || read.futureVersion !== undefined ||
					(read.data.surface !== undefined && read.data.surface !== "inline")))) break;
				if (version !== this.scheduled.get(id)) continue;
				const page = add(read?.data ?? null);
				if (!page) return null;
				if (found) this.beginAdd(id, found);
				this.schedule(id, page);
				const saving = this.flushPage(id), ending = found && this.chain(id, async () => this.endAdd(id, true));
				if (!await saving) throw new Error(`copy ${id}`);
				const saved = await verify(page, false), written = await ending;
				return { ...saved, taken: () => noteTook(this, id, written) };
			}
		} finally {
			window.clearTimeout(timer);
		}
		const addition = add(null, true);
		if (!addition) return null;
		const fresh = recovery?.id ?? newPageId();
		const page = { ...addition, pageId: fresh };
		const first = !recovery?.id;
		if (recovery) recovery.id = fresh;
		if (first || (recovery?.retryMissing && !(await this.resolveFor(fresh)).found)) {
			if (recovery) recovery.retryMissing = false;
			try {
				if (this.hasQueuedWrite(fresh)) await this.flushPage(fresh);
				else await this.saveNow(fresh, page);
			} catch (error) {
				if (recovery && !(await this.resolveFor(fresh)).found) {
					recovery.retryMissing = true;
					throw error;
				}
				console.error("[handwriting] copy write acknowledgment failed", error);
			}
		}
		return verify(page, true);
	}

	pending = new Map<string, PageData>();
	pendingWriter = new Map<string, PageWriter | undefined>();
	pendingCovers = new Map<string, number | undefined>();
	lastWriter = new Map<string, PageWriter | undefined>();
	retiredWriters = new Set<PageWriter>();
	timers = new Map<string, number>();
	maxTimers = new Map<string, number>();
	scheduled = new Map<string, number>();
	movedIds = new Map<string, { to: string; stamp?: string; named: () => boolean }>();
	moving = new Map<string, number>();
	pensDown = new Set<number>();
	heldForPen = new Set<string>();
	heldPastBound = new Map<string, number>();
	parked = new Set<() => void>();
	flushing = new Map<string | null, number>();
	penWatch: (() => void) | null = null;
	tails = new Map<string, Promise<void>>();

	private outstandingWrites = new Map<string, number>();

	inFlight = new Map<string, { seq: number; data: PageData }[]>();

	consumedSeq = new Map<string, Map<PageWriter | undefined, number>>();
	consumeSeq = 0;
	removals = new Map<string, number>();
	removedWithQueued = new Map<string, number>();
	liveMoveRetries = new Map<string, { timer: number; at: string; take: () => Promise<void> }>();

	superseded(pageId: string, writer: PageWriter | undefined, seq: number | undefined): boolean {
		if (seq === undefined) return false;
		const newest = this.consumedSeq.get(pageId)?.get(writer);
		return newest !== undefined && newest > seq;
	}

	beginOutstandingWrite(pageId: string): void {
		this.outstandingWrites.set(pageId, (this.outstandingWrites.get(pageId) ?? 0) + 1);
	}

	latestUnlanded(pageId: string): PageData | null {
		const queued = this.pending.get(pageId);
		if (queued) return queued;
		const attempts = this.inFlight.get(pageId);
		if (!attempts || attempts.length === 0) return null;
		let newest = attempts[0]!;
		for (const a of attempts) if (a.seq > newest.seq) newest = a;
		return newest.data;
	}

	endOutstandingWrite(pageId: string): void {
		const left = (this.outstandingWrites.get(pageId) ?? 0) - 1;
		if (left > 0) this.outstandingWrites.set(pageId, left);
		else this.outstandingWrites.delete(pageId);
		this.writesEnded.set(pageId, (this.writesEnded.get(pageId) ?? 0) + 1);
	}

	chainBehindAll<T>(pageId: string, run: () => Promise<T>): Promise<T> {
		const all = Promise.all([...this.tails.values()]).then(() => undefined);
		this.tails.set(pageId, all);
		return this.chain(pageId, run);
	}

	chain<T>(pageId: string, run: () => Promise<T>): Promise<T> {
		const tail = this.tails.get(pageId) ?? Promise.resolve();
		const chained = tail.then(run);
		const kept = chained.then(() => undefined, () => undefined).then(() => {
			if (this.tails.get(pageId) === kept) this.tails.delete(pageId);
		});
		this.tails.set(pageId, kept);
		return chained;
	}
	knownMtime = new Map<string, number>();
	keepWaitingBlock(pageId: string, page: PageData, base: PageData): Promise<boolean> {
		return this.chain(pageId, async () => {
			const final = this.pinnedPath(pageId);
			const prior = serializePage(base);
			for (let attempt = 0; ; attempt++) {
				try {
					const pair = await this.preserveAdoptionPair(pageId, final, page, contentStamp(prior), prior);
					await this.flushToDisk(pair.outgoingPath);
					await this.flushToDisk(pair.incomingPath);
					return true;
				} catch (err) {
					if (attempt >= WRITE_MAX_RETRIES) throw err;
				}
			}
		}).catch((err: unknown) => {
			console.error("[handwriting] a waiting block edit could not be kept", pageId, err);
			this.onWriteError?.(pageId, String(err));
			return false;
		});
	}

	observedMissing = new Set<string>();
	knownHash = new Map<string, string>();

	readOrder = 0;
	readonly lastDiskRead = new Map<string, { order: number; stamp: string | null }>();
	readonly readStamps = new WeakMap<PageData, string | null>();
	landedPages = new WeakSet<PageData>();

	watchInlineSave(page: PageData, lifetime: AbortSignal): () => string | undefined {
		return watchInlineSave(this, page, lifetime);
	}

	hasLanded(page: PageData): boolean {
		return this.landedPages.has(page);
	}
	fileMark(pageId: string): string {
		return `${this.scheduled.get(pageId) ?? 0}|${this.hasQueuedWrite(pageId)}|${this.knownMtime.get(pageId) ?? ""}|${this.knownHash.get(pageId) ?? ""}`;
	}
	contentCheckedAt = new Map<string, number>();
	unreadable = new Map<string, string | null>();
	resolved = new Map<string, string>();
	provisional = new Set<string>();
	displacedProvisional = new Map<string, string>();
	ownTmp = new Set<string>();
	wholeTmp = new Map<string, { stamp: string; writer: PageWriter | undefined }>();
	deviceId: string | null = null;
	tmpDevicePart(): string {
		return deviceNamePart(this.deviceId);
	}

	writeSaveRecord(pageId: string, record: SaveRecord | null): void {
		const app = this.app as unknown as { saveLocalStorage?: (key: string, value: unknown) => void };
		try {
			app.saveLocalStorage?.(`${SAVE_RECORD_KEY}${pageId}`, record === null ? null : JSON.stringify(record));
		} catch (err) {
			console.error("[handwriting] could not keep a save's record", pageId, err);
		}
	}

	readSaveRecord(pageId: string): SaveRecord | null {
		const app = this.app as unknown as { loadLocalStorage?: (key: string) => unknown };
		try {
			const raw = app.loadLocalStorage?.(`${SAVE_RECORD_KEY}${pageId}`);
			const rec = (typeof raw === "string" ? JSON.parse(raw) : raw) as Partial<SaveRecord> | null | undefined;
			if (!rec || typeof rec.tmp !== "string" || typeof rec.self !== "string" || !(rec.base === null || typeof rec.base === "string")) return null;
			return { tmp: rec.tmp, base: rec.base, self: rec.self };
		} catch {
			return null;
		}
	}

	useDeviceId(id: string): void {
		this.deviceId = id;
	}
	migrating = false;
	failures = new Map<string, number>();
	errorNotified = new Set<string>();
	private changeCheckLogged = new Set<string>();
	private externalChangeObservations = new Map<string, ExternalChangeObservation>();
	pendingConflict = new Map<string, string[]>();

	parkConflict(pageId: string, kept: string): void {
		const list = this.pendingConflict.get(pageId);
		if (list === undefined) this.pendingConflict.set(pageId, [kept]);
		else list.push(kept);
	}
	preservedAdoptions = new Map<
		string,
		{ key: string; outgoingPath: string; incomingPath: string }
	>();
	onWriteError:
		| ((pageId: string, problem: string, preservedAs?: string) => void)
		| null = null;
	onConflict: ((pageId: string, keptAs: string) => void) | null = null;
	onLanded: ((pageId: string, page: PageData, json: string) => void) | null = null;
	onRecovered: ((pageId: string, keptAs: string) => void) | null = null;
	onInkTrashRestored: ((pageId: string, restoredTo: string) => void) | null = null;
	onFlushKeptAside: ((pageId: string, keptAs: string) => void) | null = null;
	onFlushPromoted: ((pageId: string, keptAs: string) => void) | null = null;

	constructor(
		readonly app: PageStoreHost,
		public folder = ".handwriting",
		readonly now: () => number = Date.now
	) { registerImageStore(this); }

	twoFolderForks = new Map<string, string>();

	get busy(): boolean {
		return (
			this.pending.size > 0 ||
			this.timers.size > 0 ||
			this.maxTimers.size > 0 ||
			this.outstandingWrites.size > 0 ||
			this.migrating
		);
	}

	get movingFolder(): boolean {
		return this.migrating;
	}

	readText(path: string): Promise<string> {
		return this.app.vault.adapter.read(path);
	}

	hasQueuedWrite(pageId: string): boolean {
		return (
			this.pending.has(pageId) ||
			this.timers.has(pageId) ||
			this.maxTimers.has(pageId) ||
			(this.outstandingWrites.get(pageId) ?? 0) > 0
		);
	}

	hasAnyQueuedWrite(): boolean {
		return (
			this.pending.size > 0 ||
			this.timers.size > 0 ||
			this.maxTimers.size > 0 ||
			[...this.outstandingWrites.values()].some((n) => n > 0)
		);
	}

	private async observeExternalChange(pageId: string, includeUntracked = false): Promise<ExternalChangeObservation> {
		if (this.hasQueuedWrite(pageId)) return "unchanged";
		if (this.unreadable.has(pageId)) return this.observeUnreadable(pageId);
		const known = this.knownMtime.get(pageId);
		const knownHash = this.knownHash.get(pageId);
		const folder = this.folder;
		if (known === undefined && !this.observedMissing.has(pageId) && !includeUntracked) return "unchanged";
		const adapter = this.app.vault.adapter;
		let observation: ExternalChangeObservation;
		try {
			const watched = await this.resolveFor(pageId);
			if (!watched.found) {
				observation = known === undefined ? "unchanged" : "missing-live-sidecar";
			} else {
				const st = await adapter.stat(watched.path).catch(() => null);
				const now = performance.now();
				const checkedAt = this.contentCheckedAt.get(pageId);
				if (!st) {
					observation = "unchanged";
				} else if (st.mtime === known && checkedAt !== undefined && now - checkedAt < 5000) {
					return "unchanged";
				} else {
					this.contentCheckedAt.set(pageId, now);
					const stamp = contentStamp(await adapter.read(watched.path));
					if (this.folder !== folder || this.hasQueuedWrite(pageId) || this.knownMtime.get(pageId) !== known || this.knownHash.get(pageId) !== knownHash) return "unchanged";
					if (stamp === knownHash) {
						this.knownMtime.set(pageId, st.mtime);
						observation = "unchanged";
					} else {
						observation = "changed";
					}
				}
			}
		} catch (err) {
			if (!this.changeCheckLogged.has(pageId)) {
				this.changeCheckLogged.add(pageId);
				console.error(
					`[handwriting] change check failed for ${pageId}; live reload is paused for this page`,
					err
				);
			}
			return "unchanged";
		}
		this.changeCheckLogged.delete(pageId);
		return observation;
	}

	private async observeUnreadable(pageId: string): Promise<ExternalChangeObservation> {
		const failed = this.unreadable.get(pageId) ?? null;
		const folder = this.folder;
		const now = performance.now();
		const checkedAt = this.contentCheckedAt.get(pageId);
		if (checkedAt !== undefined && now - checkedAt < 5000) return "unchanged";
		this.contentCheckedAt.set(pageId, now);
		let stamp: string | null = null;
		try {
			const watched = await this.resolveFor(pageId);
			if (!watched.found) return failed === null ? "changed" : "unchanged";
			stamp = contentStamp(await this.app.vault.adapter.read(watched.path));
		} catch {
			stamp = null;
		}
		if (this.folder !== folder || this.hasQueuedWrite(pageId) || this.unreadable.get(pageId) !== failed) {
			return "unchanged";
		}
		if (stamp === null) return failed === null ? "changed" : "unchanged";
		return stamp === failed ? "unchanged" : "changed";
	}

	async externallyChanged(pageId: string, includeUntracked = false): Promise<boolean> {
		const observation = await this.observeExternalChange(pageId, includeUntracked);
		this.externalChangeObservations.set(pageId, observation);
		return observation === "changed";
	}

	externalChangeObservation(pageId: string): ExternalChangeObservation {
		return this.externalChangeObservations.get(pageId) ?? "unchanged";
	}

	private readonly pdfClaimsRead = new Map<string, { mtime: number; size: number | undefined; writes: number; paths: string[] }>();
	private readonly writesEnded = new Map<string, number>();
	private readonly livePutsOut = new Map<string, number>();

	async putAtLiveName<T>(pageId: string, put: () => Promise<T>): Promise<T> {
		this.livePutsOut.set(pageId, (this.livePutsOut.get(pageId) ?? 0) + 1);
		try {
			return await put();
		} finally {
			const left = (this.livePutsOut.get(pageId) ?? 0) - 1;
			if (left > 0) this.livePutsOut.set(pageId, left);
			else this.livePutsOut.delete(pageId);
			this.writesEnded.set(pageId, (this.writesEnded.get(pageId) ?? 0) + 1);
		}
	}

	async readPdfClaim(pageId: string): Promise<{ paths: string[] | null; mtime: number } | null> {
		const failedLook = { paths: null, mtime: 0 };
		const adapter = this.app.vault.adapter;
		const stat = async (path: string) => {
			try {
				return await adapter.stat(path);
			} catch (err) {
				const code = (err as { code?: unknown } | null)?.code;
				if (typeof code !== "string" || code === "ENOENT") return null;
				throw err;
			}
		};
		try {
			const final = await this.resolvePath(pageId);
			const putOutAsked = this.livePutsOut.has(pageId);
			const endedAsked = this.writesEnded.get(pageId) ?? 0;
			const st = await stat(final);
			if (!st) {
				for (const folder of this.searchFolders()) {
					const other = this.pathIn(folder, pageId);
					if (other !== final && (await stat(other))) return failedLook;
				}
				if (putOutAsked || this.livePutsOut.has(pageId) || (this.writesEnded.get(pageId) ?? 0) !== endedAsked || (this.outstandingWrites.get(pageId) ?? 0) > 0) return failedLook;
				this.pdfClaimsRead.delete(pageId);
				return null;
			}
			const known = this.pdfClaimsRead.get(pageId);
			const writes = this.writesEnded.get(pageId) ?? 0;
			const out = (this.outstandingWrites.get(pageId) ?? 0) > 0 || this.livePutsOut.has(pageId);
			if (known && !out && known.writes === writes && known.mtime === st.mtime && known.size === st.size) return { paths: known.paths, mtime: st.mtime };
			const paths = await this.readPdfPaths(pageId);
			if (paths !== null) this.pdfClaimsRead.set(pageId, { mtime: st.mtime, size: st.size, writes, paths });
			return { paths, mtime: st.mtime };
		} catch {
			return failedLook;
		}
	}

	async readPdfPaths(pageId: string): Promise<string[] | null> {
		const adapter = this.app.vault.adapter;
		try {
			const final = await this.resolvePath(pageId);
			if (!(await adapter.exists(final))) return null;
			const result = parsePage(await adapter.read(final), pageId);
			return result.damaged ? null : (result.data.pdfPaths ?? []);
		} catch {
			return null;
		}
	}

	async readCutSavePaths(pageId: string): Promise<string[] | null> {
		const adapter = this.app.vault.adapter;
		try {
			const final = await this.resolvePath(pageId);
			if (await adapter.exists(final)) return await this.readPdfPaths(pageId);
			const save = await this.findInterruptedSave(pageId, final);
			const whole = save !== null && !save.result.damaged ? save : null;
			const carrierPath = this.carrierFor(whole?.live ?? final);
			const carried = (await adapter.exists(carrierPath)) ? this.parseCarrier(await adapter.read(carrierPath), pageId) : null;
			if (whole === null) return carried === null ? null : (carried.page.pdfPaths ?? []);
			if (carried !== null && carrierSucceeds(carried, whole.text, pageId)) return carried.page.pdfPaths ?? [];
			return whole.result.data.pdfPaths ?? [];
		} catch {
			return null;
		}
	}

	carriersWritten = new Map<string, number>();
	carrierGeneration = 0;
	carriedInFlight = new Map<string, { generation: number; data: PageData; written: Promise<void> }>();
	savesInFlight = new Map<string, Set<{ stamp: string | null; data: PageData | null; begun?: PageData | undefined; writer: PageWriter | undefined }>>();
}

installPageStorePaths(PageStore.prototype);
installPageStoreAdopt(PageStore.prototype);
installPageStoreWrite(PageStore.prototype);
installPageStoreSchedule(PageStore.prototype);
installPageStoreRemove(PageStore.prototype);
installPageStoreLoad(PageStore.prototype);
