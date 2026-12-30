import { Platform } from "obsidian";
import { ensureFolder } from "./InkFolder";
import { PageData, parsePage, serializePageSlicedStamped } from "../model/PageData";
import { mergePages } from "./PageMerge";
import { runDetached } from "../util/Detached";
import { diagnosticsEnabled } from "../diag/DiagSwitch";
import { scrollProbeSave } from "../inline/ScrollProbe";
import { installMethods } from "../inline/InstallMethods";
import { beginContentStamp, contentStampSliced, folderOf, MAX_DIRTY_MS, type PageWriter, recoverExactPage, sameTextSliced, SaveNotLanded, stripJson, WRITE_MAX_RETRIES, WRITE_RETRY_MS, type PageStore } from "./PageStore";
import { stillReads } from "./StillReads";

type Receipt = { issued: number; confirmed: number; text?: string };
const receipts = new WeakMap<PageStore, WeakMap<AbortSignal, Receipt>>();
type Confirm = (id: string, text: string) => void;
const requests = new WeakMap<PageStore, WeakMap<PageData, Confirm>>();
export type KeptOwn = { path: string; stamp: string; text: string | null };

export function watchInlineSave(store: PageStore, page: PageData, lifetime: AbortSignal): () => string | undefined {
	let notes = receipts.get(store);
	if (!notes) receipts.set(store, (notes = new WeakMap()));
	let pages = requests.get(store);
	if (!pages) requests.set(store, (pages = new WeakMap()));
	const current = notes.get(lifetime);
	const slot: Receipt = current ?? { issued: 0, confirmed: 0 };
	if (!current) {
		notes.set(lifetime, slot);
		lifetime.addEventListener("abort", () => { delete slot.text; }, { once: true });
	}
	const id = page.pageId;
	const issued = ++slot.issued;
	pages.set(page, (served, text) => {
		if (lifetime.aborted || served !== id || issued < slot.confirmed) return;
		slot.confirmed = issued;
		slot.text = text;
	});
	return () => lifetime.aborted ? undefined : slot.text;
}

declare module "./PageStore" {
	interface PageStore {
		writeVerified(pageId: string, path: string, text: string, exact?: PageData): Promise<void>;
		penPause(yieldToPen: boolean, pageId: string): () => Promise<void>;
		writePending(pageId: string, yieldToPen?: boolean): Promise<void>;
		retireWriter(writer: PageWriter): void;
		reconcileInProcess(pageId: string, data: PageData, writer: PageWriter | undefined, final: string): Promise<PageData>;
		writeNow(pageId: string, data: PageData, writer?: PageWriter, coversCarrier?: number, seq?: number, yieldToPen?: boolean): Promise<void>;
		writeNowInFlight(flight: { stamp: string | null }, pageId: string, data: PageData, writer?: PageWriter, coversCarrier?: number, seq?: number, yieldToPen?: boolean): Promise<void>;
		absorbProvisional(pageId: string, final: string): Promise<void>;
		freeConflictPath(final: string, mtime: number): Promise<string>;
		flushToDisk(path: string): Promise<void> | null;
		keptOwn?: Map<string, KeptOwn[]>;
	}
}

const flushCounts = { done: 0, failed: 0 };
let flushFailureTold = false;

export function pageFlushCounts(): { done: number; failed: number } {
	return { done: flushCounts.done, failed: flushCounts.failed };
}

interface FlushHandle {
	sync(): Promise<void>;
	close(): Promise<void>;
}
interface FlushFs {
	promises: { open(path: string, flags: string): Promise<FlushHandle> };
}

function coversWithCarried(store: PageStore, pageId: string, data: PageData, coversCarrier: number | undefined): number | undefined {
	const carried = store.carriedInFlight.get(pageId);
	if (carried === undefined || carried.data !== data) return coversCarrier;
	return coversCarrier === undefined ? carried.generation : Math.max(coversCarrier, carried.generation);
}

const nextTask = (): Promise<void> => new Promise((resolve) => window.setTimeout(resolve, 0));

const ownWriteStamps = new WeakMap<PageStore, Map<string, string>>();

function ownWriteStamp(store: PageStore): Map<string, string> {
	let stamps = ownWriteStamps.get(store);
	if (stamps === undefined) {
		stamps = new Map();
		ownWriteStamps.set(store, stamps);
	}
	return stamps;
}

export function ownWriteStampOf(store: PageStore, pageId: string): string | undefined { return ownWriteStamps.get(store)?.get(pageId); }

interface OwnCarrier {
	generation: number;
	text: string;
	base: string | null;
	inFlight: readonly (string | null)[];
	landedOnly: boolean;
	done: boolean;
	covered: boolean;
	settled: Promise<void>;
}

interface PageCarriers {
	own: OwnCarrier[];
	running: Promise<void> | null;
	again: boolean;
	landed: { stamp: string; text: string } | null;
	looks: number;
	rewritten: boolean;
	leaving: boolean;
	timer: number | null;
}

const ownCarriers = new WeakMap<PageStore, Map<string, PageCarriers>>();

const CARRIER_LOOKS_MS = [1, 100, 1000];

function carriersOf(store: PageStore, pageId: string, make: boolean): PageCarriers | undefined {
	let byPage = ownCarriers.get(store);
	if (byPage === undefined) {
		if (!make) return undefined;
		ownCarriers.set(store, (byPage = new Map<string, PageCarriers>()));
	}
	let page = byPage.get(pageId);
	if (page === undefined && make) {
		page = { own: [], running: null, again: false, landed: null, looks: 0, rewritten: false, leaving: false, timer: null };
		byPage.set(pageId, page);
	}
	return page;
}

function forgetIfDone(store: PageStore, pageId: string, page: PageCarriers): void {
	if (page.own.length > 0 || page.running !== null || page.timer !== null) return;
	const byPage = ownCarriers.get(store);
	if (byPage?.get(pageId) === page) byPage.delete(pageId);
}

function listCarrier(
	store: PageStore,
	pageId: string,
	entry: Omit<OwnCarrier, "done" | "settled">,
	written: Promise<void>
): void {
	const page = carriersOf(store, pageId, true)!;
	const own = page.own;
	const overwritten = own.filter((c) => c.done);
	const listed: OwnCarrier = { ...entry, done: false, settled: Promise.resolve() };
	listed.settled = Promise.resolve(written).then(
		() => settle(true),
		() => settle(false)
	);
	own.push(listed);
	function settle(landed: boolean): void {
		listed.done = true;
		if (landed) {
			for (const c of overwritten) {
				const at = own.indexOf(c);
				if (at >= 0) own.splice(at, 1);
			}
		}
		if (own.some((c) => c.covered)) runDetached(cleanCarriers(store, pageId), `flush carrier cleanup of ${pageId}`);
		else forgetIfDone(store, pageId, page);
	}
}

export function rememberCarrierText(
	store: PageStore,
	pageId: string,
	generation: number,
	text: string,
	written: Promise<void>,
	base: string | null,
	inFlight: readonly (string | null)[]
): void {
	listCarrier(store, pageId, { generation, text, base, inFlight, landedOnly: false, covered: false }, written);
}

function coverCarriers(store: PageStore, pageId: string, upTo: number, stamp: string, text: string): boolean {
	const page = carriersOf(store, pageId, false);
	if (page === undefined) return false;
	page.landed = { stamp, text };
	page.looks = 0;
	page.rewritten = false;
	page.leaving = false;
	for (const c of page.own) if (c.generation <= upTo) c.covered = true;
	return page.own.some((c) => c.covered);
}

export function pagesWithCoveredCarriers(store: PageStore): string[] {
	const byPage = ownCarriers.get(store);
	if (byPage === undefined) return [];
	return [...byPage].filter(([, page]) => page.own.some((c) => c.covered)).map(([pageId]) => pageId);
}

export function cleanCarriers(store: PageStore, pageId: string, leaving = false): Promise<void> {
	const page = carriersOf(store, pageId, false);
	if (page === undefined) return Promise.resolve();
	if (leaving) {
		page.leaving = true;
		page.rewritten = false;
	}
	if (page.running !== null) {
		page.again = true;
		return page.running;
	}
	const run = (async () => {
		try {
			do {
				page.again = false;
				await cleanOnce(store, pageId, page);
			} while (page.again);
		} catch (err) {
			console.error("[handwriting] flush carrier cleanup failed", pageId, err);
		} finally {
			page.running = null;
			forgetIfDone(store, pageId, page);
		}
	})();
	page.running = run;
	return run;
}

async function cleanOnce(store: PageStore, pageId: string, page: PageCarriers): Promise<void> {
	const own = page.own;
	const covered = own.filter((c) => c.covered);
	if (covered.length === 0) return;
	if (store.migrating) return;
	if (covered.some((c) => !c.done)) await Promise.all(covered.map((c) => c.settled));
	if (own.some((c) => !c.done)) return;
	const newest = own[own.length - 1];
	const adapter = store.app.vault.adapter;
	const final = store.pinnedPath(pageId);
	const carrier = store.carrierFor(final);
	const holdsCovered = (text: string): boolean =>
		own.some((c) => c.covered && c.text === text) && !own.some((c) => !c.covered && c.text === text);
	const now = await adapter.read(carrier).then(
		(text) => text,
		() => null
	);
	const st = await adapter.stat(carrier).then(
		(found) => found,
		() => undefined
	);
	if (now === null) {
		if (st === null || (st !== undefined && !ownSize(page, st.size))) {
			dropCovered(store, pageId, page, covered);
			return;
		}
		if (!lastLook(store, pageId, page)) {
			lookSoon(store, pageId, page);
			return;
		}
	} else if (!holdsCovered(now)) {
		dropCovered(store, pageId, page, covered);
		return;
	}
	const aside = await store.freeKeptPath(final, "flush-conflict", st?.mtime ?? 0);
	if (own[own.length - 1] !== newest) return;
	const moved = await adapter.rename(carrier, aside).then(
		() => true,
		() => false
	);
	if (!moved) {
		if (lastLook(store, pageId, page)) await writeLandedOver(store, pageId, page);
		else lookSoon(store, pageId, page);
		return;
	}
	const there = await adapter.read(aside).then(
		(text) => text,
		() => null
	);
	if (there !== null && holdsCovered(there)) {
		const removed = await adapter.remove(aside).then(
			() => true,
			() => false
		);
		if (!removed) store.parkConflict(pageId, aside);
		dropCovered(store, pageId, page, covered);
		return;
	}
	if (there === null && lastLook(store, pageId, page) && own.every((c) => c.covered)) {
		const kept = await adapter.stat(aside).catch(() => null);
		if (kept !== null && ownSize(page, kept.size)) {
			store.parkConflict(pageId, aside);
			dropCovered(store, pageId, page, covered);
			return;
		}
	}
	const free = !(await adapter.exists(carrier).catch(() => true));
	const back = free && (await adapter.rename(aside, carrier).then(
		() => true,
		() => false
	));
	if (!back) store.parkConflict(pageId, aside);
	if (there === null && back) lookSoon(store, pageId, page);
	else dropCovered(store, pageId, page, covered);
}

function pullsBack(store: PageStore, pageId: string, page: PageCarriers): boolean {
	const live = store.knownHash.get(pageId);
	return page.own.some(
		(c) => c.covered && !c.landedOnly && (live === undefined || c.base === live || c.inFlight.includes(live) || c.inFlight.includes(null))
	);
}

function ownSize(page: PageCarriers, size: number | undefined): boolean {
	return page.own.some((c) => c.covered && new TextEncoder().encode(c.text).length === size);
}

function lastLook(store: PageStore, pageId: string, page: PageCarriers): boolean {
	return page.leaving || (page.looks >= CARRIER_LOOKS_MS.length && pullsBack(store, pageId, page));
}

function lookSoon(store: PageStore, pageId: string, page: PageCarriers): void {
	const wait = CARRIER_LOOKS_MS[page.looks];
	if (wait === undefined || !pullsBack(store, pageId, page)) return;
	page.looks++;
	if (page.timer !== null) window.clearTimeout(page.timer);
	page.timer = window.setTimeout(() => {
		page.timer = null;
		runDetached(cleanCarriers(store, pageId), `flush carrier cleanup of ${pageId}`);
	}, wait);
}

async function writeLandedOver(store: PageStore, pageId: string, page: PageCarriers): Promise<void> {
	const landed = page.landed;
	if (page.rewritten || landed === null) return;
	const text = `{"flushBase":${JSON.stringify(landed.stamp)},"flushInFlight":[],"page":${landed.text}}`;
	if (page.own.every((c) => c.landedOnly && c.text === text)) return;
	const adapter = store.app.vault.adapter;
	const carrier = store.carrierFor(store.pinnedPath(pageId));
	const st = await adapter.stat(carrier).catch(() => null);
	if (st === null || !ownSize(page, st.size)) return;
	if (page.landed !== landed || store.knownHash.get(pageId) !== landed.stamp) return;
	if (page.own.some((c) => !c.covered || !c.done)) return;
	page.rewritten = true;
	const written = adapter.write(carrier, text);
	listCarrier(store, pageId, { generation: 0, text, base: landed.stamp, inFlight: [], landedOnly: true, covered: true }, written);
	await written.catch(() => undefined);
}

function dropCovered(store: PageStore, pageId: string, page: PageCarriers, judged: readonly OwnCarrier[]): void {
	const own = page.own;
	for (let i = own.length - 1; i >= 0; i--) if (judged.includes(own[i]!)) own.splice(i, 1);
	forgetIfDone(store, pageId, page);
}

const wholeTexts = new WeakMap<object, string>();

const unverifiedStamps = new WeakMap<PageStore, Map<string, string>>();

function rememberUnverified(store: PageStore, pageId: string, stamp: string): void {
	let stamps = unverifiedStamps.get(store);
	if (stamps === undefined) unverifiedStamps.set(store, (stamps = new Map<string, string>()));
	stamps.set(pageId, stamp);
}

export function forgetUnverified(store: PageStore, pageId: string): void {
	unverifiedStamps.get(store)?.delete(pageId);
}

const readMarks = new WeakMap<PageStore, Map<string, { owed: number; stamps: Set<string> }>>();

function marksOf(store: PageStore, pageId: string): { owed: number; stamps: Set<string> } {
	let pages = readMarks.get(store);
	if (pages === undefined) readMarks.set(store, (pages = new Map<string, { owed: number; stamps: Set<string> }>()));
	const marks = pages.get(pageId) ?? { owed: 0, stamps: new Set<string>() };
	pages.set(pageId, marks);
	return marks;
}

export function oweReloadRead(store: PageStore, pageId: string): void {
	marksOf(store, pageId).owed++;
}

export function markLoadedRead(store: PageStore, pageId: string, stamp: string, reloadRead = false): void {
	const marks = reloadRead ? marksOf(store, pageId) : readMarks.get(store)?.get(pageId);
	if (marks === undefined || (!reloadRead && marks.owed === 0 && marks.stamps.size === 0)) return;
	if (marks.owed > 0) marks.owed--;
	marks.stamps.add(stamp);
}

export function endReadMarks(store: PageStore, pageId: string): void {
	const pages = readMarks.get(store);
	const marks = pages?.get(pageId);
	if (marks === undefined) return;
	marks.stamps.clear();
	if (marks.owed === 0) pages!.delete(pageId);
}

function readMarked(store: PageStore, pageId: string, stamp: string): boolean {
	return readMarks.get(store)?.get(pageId)?.stamps.has(stamp) === true;
}

const keptAsCopy = new WeakMap<PageStore, Map<string, string>>();

export function keepFileAsCopy(store: PageStore, pageId: string, stamp: string): void {
	let pages = keptAsCopy.get(store);
	if (pages === undefined) keptAsCopy.set(store, (pages = new Map<string, string>()));
	pages.set(pageId, stamp);
}

export function currentCarrier(store: PageStore, pageId: string, text: string): boolean {
	const newest = store.carriersWritten.get(pageId);
	return newest !== undefined && carriersOf(store, pageId, false)?.own.some((c) => c.generation === newest && c.text === text) === true;
}

export const boardSaves = new WeakMap<PageData, { shown?: PageData | undefined; waiting?: Promise<void> | undefined }>();

export function saveBase(store: PageStore, pageId: string, page: PageData): string | undefined {
	const known = store.knownHash.get(pageId);
	const board = boardSaves.get(page);
	if (!board || known === undefined || known === ownWriteStampOf(store, pageId)) return known;
	return (board.shown && store.readStamps.get(board.shown)) ?? undefined;
}

async function tmpText(adapter: PageStore["app"]["vault"]["adapter"], tmp: string): Promise<string | null> {
	let met = true;
	try {
		if (!(await adapter.stat(tmp))) return null;
	} catch (err) {
		const code = (err as { code?: unknown } | null)?.code;
		if (code === "ENOENT") return null;
		if (typeof code === "string") throw err;
		met = false;
	}
	try {
		return await adapter.read(tmp);
	} catch (err) {
		if (met) throw err;
		const code = (err as { code?: unknown } | null)?.code;
		if (typeof code !== "string" || code === "ENOENT") return null;
		throw err;
	}
}

function holdsEveryKeptStroke(page: PageData, copyText: string | null, pageId: string): boolean {
	if (copyText === null) return false;
	const copy = parsePage(copyText, pageId);
	if (copy.damaged || copy.futureVersion !== undefined) return false;
	const ids = new Set(page.strokes.map((s) => s.id));
	return copy.data.strokes.every((s) => ids.has(s.id)) && copy.data.images.every((i) => page.images.some((saved) => saved.id === i.id));
}

async function readBack(adapter: PageStore["app"]["vault"]["adapter"], final: string, wrote: string, pause: () => Promise<void>): Promise<void> {
	const back = await adapter.read(final).catch(() => null);
	if (back === null) throw new SaveNotLanded(final, "unreadable");
	if (!(await sameTextSliced(back, wrote, pause))) throw new SaveNotLanded(final, "different");
}

function keepOwnAside(store: PageStore, pageId: string, path: string, stamp: string | undefined, text: string | null): void {
	const own = (store.keptOwn ??= new Map<string, KeptOwn[]>());
	own.set(pageId, [...(own.get(pageId) ?? []), { path, stamp: stamp ?? `aside:${path}`, text }]);
}
async function keepWholeTmpAside(store: PageStore, pageId: string, final: string, tmp: string): Promise<void> {
	const adapter = store.app.vault.adapter;
	const whole = store.wholeTmp.get(tmp);
	const stamp = whole?.stamp;
	const text = whole === undefined ? null : (wholeTexts.get(whole) ?? null);
	const own = (store.keptOwn ??= new Map<string, KeptOwn[]>());
	if (stamp === undefined || own.get(pageId)?.some((k) => k.stamp === stamp)) {
		store.wholeTmp.delete(tmp);
		return;
	}
	const tst = await adapter.stat(tmp).catch(() => undefined);
	if (tst === null) {
		store.wholeTmp.delete(tmp);
		return;
	}
	const keptAt = await store.freeConflictPath(final, tst?.mtime ?? 0);
	try {
		await adapter.rename(tmp, keptAt);
	} catch (err) {
		if (await adapter.exists(tmp).catch(() => false)) throw err;
		store.wholeTmp.delete(tmp);
		store.ownTmp.delete(tmp);
		return;
	}
	store.wholeTmp.delete(tmp);
	own.set(pageId, [...(own.get(pageId) ?? []), { path: keptAt, stamp, text }]);
}


	async function writeVerified(this: PageStore,
		pageId: string,
		path: string,
		text: string,
		exact?: PageData
	): Promise<void> {
		const adapter = this.app.vault.adapter;
		await adapter.write(path, text);
		const back = await adapter.read(path);
		if (back !== text) {
			throw new Error(`Handwriting: the recovery copy at ${path} did not read back identical`);
		}
		const parsed = parsePage(back, pageId);
		if (parsed.damaged) {
			throw new Error(`Handwriting: the recovery copy at ${path} does not parse on its own`);
		}
		if (exact !== undefined) {
			const recovered = recoverExactPage(parsed.data);
			if (JSON.stringify(recovered) !== JSON.stringify(exact)) {
				throw new Error(
					`Handwriting: the recovery copy at ${path} did not reopen with the ink that was captured`
				);
			}
		}
	}

	function penPause(this: PageStore, yieldToPen: boolean, pageId: string): () => Promise<void> {
		let until = 0;
		const parked = (this.parked ??= new Set());
		return async () => {
			await nextTask();
			while (yieldToPen && !this.flushingPage(pageId) && (this.pensDown?.size ?? 0) > 0) {
				const now = Date.now();
				if (until === 0) until = now + MAX_DIRTY_MS;
				if (now >= until) return;
				await new Promise<void>((resolve) => {
					const wake = (): void => {
						window.clearTimeout(timer);
						parked.delete(wake);
						resolve();
					};
					const timer = window.setTimeout(wake, until - now);
					parked.add(wake);
				});
				await nextTask();
			}
		};
	}

	async function writePending(this: PageStore, pageId: string, yieldToPen = false): Promise<void> {
		const data = this.pending.get(pageId);
		if (!data) return;
		const writer = this.pendingWriter.get(pageId);
		const seq = ++this.consumeSeq;
		let byWriter = this.consumedSeq.get(pageId);
		if (byWriter === undefined) {
			byWriter = new Map();
			this.consumedSeq.set(pageId, byWriter);
		}
		byWriter.set(writer, seq);
		this.beginOutstandingWrite(pageId);
		try {
			const covers = this.pendingCovers.get(pageId);
			this.pending.delete(pageId);
			this.pendingWriter.delete(pageId);
			this.pendingCovers.delete(pageId);
			this.clearTimers(pageId);
			let attempts = this.inFlight.get(pageId);
			if (!attempts) {
				attempts = [];
				this.inFlight.set(pageId, attempts);
			}
			attempts.push({ seq, data });
			await this.chain(pageId, () => this.writeNow(pageId, data, writer, covers, seq, yieldToPen));
		} finally {
			this.endOutstandingWrite(pageId);
			const left = (this.inFlight.get(pageId) ?? []).filter((a) => a.seq !== seq);
			if (left.length > 0) this.inFlight.set(pageId, left);
			else this.inFlight.delete(pageId);
		}
		const move = this.movedIds?.get(pageId);
		if (move !== undefined && move.named()) {
			this.movedIds.delete(pageId);
		} else if (move !== undefined && !this.moving?.has(pageId) && !this.pending.has(pageId)) {
			try {
				await this.keepAsideUnder(pageId, move.to, move.stamp, move.named);
			} catch (err) {
				console.error("[handwriting] could not move a save that landed under a moved page id beside the new page", pageId, move.to, err);
			}
		}
	}

	function retireWriter(this: PageStore, writer: PageWriter): void {
		this.retiredWriters.add(writer);
		for (const [pageId, last] of this.lastWriter) {
			if (last === writer) this.lastWriter.set(pageId, undefined);
		}
	}

	async function reconcileInProcess(this: PageStore,
		pageId: string,
		data: PageData,
		writer: PageWriter | undefined,
		final: string
	): Promise<PageData> {
		if (writer === undefined) return data;
		const last = this.lastWriter.get(pageId);
		if (last === undefined || last === writer) return data;
		const adapter = this.app.vault.adapter;
		try {
			if (!(await adapter.exists(final))) return data;
			const parsed = parsePage(await adapter.read(final), pageId);
			if (parsed.damaged || parsed.futureVersion !== undefined) return data;
			return mergePages(parsed.data, data);
		} catch (err) {
			console.error("[handwriting] could not reconcile a second writer's sidecar", pageId, err);
			return data;
		}
	}

	async function writeNow(this: PageStore,
		pageId: string,
		data: PageData,
		writer?: PageWriter,
		coversCarrier?: number,
		seq?: number,
		yieldToPen = false
	): Promise<void> {
		const flight: { stamp: string | null; data: PageData | null; writer: PageWriter | undefined } = { stamp: null, data, writer };
		let flights = this.savesInFlight.get(pageId);
		if (!flights) this.savesInFlight.set(pageId, (flights = new Set()));
		flights.add(flight);
		try {
			await this.writeNowInFlight(flight, pageId, data, writer, coversCarrier, seq, yieldToPen);
		} finally {
			flights.delete(flight);
			if (flights.size === 0 && this.savesInFlight.get(pageId) === flights) this.savesInFlight.delete(pageId);
		}
	}

	async function writeNowInFlight(this: PageStore,
		flight: { stamp: string | null; data: PageData | null; begun?: PageData | undefined },
		pageId: string,
		data: PageData,
		writer?: PageWriter,
		coversCarrier?: number,
		seq?: number,
		yieldToPen = false
	): Promise<void> {
		const request = requests.get(this)?.get(data);
		const adapter = this.app.vault.adapter;
		const removalsAtStart = this.removals.get(pageId) ?? 0;
		let home: string | undefined;
		let at: { final: string; tmp: string } | undefined;
		let ownAside: { path: string; stamp: string | undefined; text: string | null } | null = null;
		if (this.migrating) {
			if (this.superseded(pageId, writer, seq)) return;
			if (!this.pending.has(pageId)) {
				this.pending.set(pageId, data);
				this.pendingWriter.set(pageId, writer);
				this.pendingCovers.set(pageId, coversWithCarried(this, pageId, data, coversCarrier));
			}
			if (!this.timers.has(pageId)) {
				this.timers.set(
					pageId,
					window.setTimeout(() => {
						this.timers.delete(pageId);
						runDetached(this.writePending(pageId), `write held for the folder move ${pageId}`);
					}, WRITE_RETRY_MS)
				);
			}
			return;
		}
		try {
			const { path: final, found } = await this.resolveFor(pageId);
			home = folderOf(final);
			await ensureFolder(adapter, folderOf(final));
			const legacyTmp = this.tmpFor(final);
			const tmp = this.saveTmpFor(final);
			at = { final, tmp };
			const whole = this.wholeTmp.get(tmp);
			if (whole !== undefined && this.ownTmp.has(tmp) && (await adapter.exists(final))) await keepWholeTmpAside(this, pageId, final, tmp);
			else if (whole !== undefined && this.ownTmp.has(tmp)) {
				const text = await tmpText(adapter, tmp);
				if (text === null || (await contentStampSliced(text, this.penPause(false, pageId))) !== whole.stamp) this.wholeTmp.delete(tmp);
				else {
					await adapter.rename(tmp, final);
					this.ownTmp.delete(tmp);
					this.wholeTmp.delete(tmp);
					await readBack(adapter, final, text, this.penPause(false, pageId)).catch((err: unknown) => {
						if (err instanceof SaveNotLanded) rememberUnverified(this, pageId, whole.stamp);
						throw err;
					});
					forgetUnverified(this, pageId);
					this.writeSaveRecord(pageId, null);
					this.resolved.set(pageId, final);
					if (!found) this.provisional.add(pageId);
					const st = await adapter.stat(final).catch(() => null);
					if (st) this.knownMtime.set(pageId, st.mtime);
					this.knownHash.set(pageId, whole.stamp);
					ownWriteStamp(this).set(pageId, whole.stamp);
					this.lastWriter.set(pageId, whole.writer !== undefined && this.retiredWriters.has(whole.writer) ? undefined : whole.writer);
				}
			}
			const effective = await this.reconcileInProcess(pageId, data, writer, final);
			const pause = this.penPause(yieldToPen, pageId);
			flight.begun = { ...data, strokes: data.strokes.slice() };
			const { text: serialized, stamp } = await serializePageSlicedStamped(effective, pause, beginContentStamp);
			flight.stamp = effective === data ? stamp : null;
			flight.data = null;
			flight.begun = undefined;
			for (const other of [tmp, legacyTmp]) {
				if (this.ownTmp.has(other) || !(await adapter.exists(other))) continue;
				const tst = await adapter.stat(other).catch(() => null);
				const stranded = await this.freeConflictPath(final, tst?.mtime ?? 0);
				await adapter.rename(other, stranded);
				this.parkConflict(pageId, stranded);
			}
			if (yieldToPen && (this.pensDown?.size ?? 0) > 0) await pause();
			this.writeSaveRecord(pageId, { tmp, base: saveBase(this, pageId, data) ?? null, self: stamp });
			this.ownTmp.add(tmp);
			const diag = diagnosticsEnabled();
			let readSyncMs: number | null = null;
			const writeAt = diag ? performance.now() : 0;
			const written = adapter.write(tmp, serialized);
			const writeSyncMs = diag ? performance.now() - writeAt : 0;
			await written;
			const wholeEntry = { stamp, writer };
			this.wholeTmp.set(tmp, wholeEntry);
			wholeTexts.set(wholeEntry, serialized);
			const flushed = this.flushToDisk(tmp);
			if (flushed) await flushed;
			await this.absorbProvisional(pageId, final);
			if (await adapter.exists(final)) {
				const st = await adapter.stat(final).catch(() => null);
				const aside = await this.freeConflictPath(final, st?.mtime ?? 0);
				await adapter.rename(final, aside);
				const known = this.knownMtime.get(pageId);
				const knownHash = saveBase(this, pageId, data);
				let external = st === null || st.mtime !== known || (knownHash === undefined && boardSaves.has(data));
				const ownStamp = knownHash !== undefined && ownWriteStamp(this).get(pageId) === knownHash;
				const unverified = unverifiedStamps.get(this)?.get(pageId);
				let ownUnverified = false;
				let asideText: string | null | undefined;
				const judged = st === null || !external || ownStamp;
				if ((judged && knownHash !== undefined) || unverified !== undefined) {
					const readAt = diag ? performance.now() : 0;
					const reading = adapter.read(aside);
					if (diag) readSyncMs = performance.now() - readAt;
					const cur = await reading.catch(() => null);
					asideText = cur;
					const curStamp = cur === null ? null : await contentStampSliced(cur, this.penPause(false, pageId));
					ownUnverified = curStamp !== null && curStamp === unverified;
					if (ownUnverified) external = false;
					else if (judged && knownHash !== undefined) external = curStamp === null || curStamp !== knownHash;
				}
				if (!external && !ownStamp && !ownUnverified && knownHash !== undefined && readMarked(this, pageId, knownHash)) external = true;
				if (!external && knownHash !== undefined && keptAsCopy.get(this)?.get(pageId) === knownHash) external = true;
				if (external) {
					this.parkConflict(pageId, aside);
				} else {
					if (asideText === undefined) asideText = await adapter.read(aside).catch(() => null);
					ownAside = { path: aside, stamp: ownUnverified ? unverified : knownHash, text: asideText };
				}
			}
			if (diag) scrollProbeSave({ writeSyncMs, readSyncMs, len: serialized.length });
			let renamed = false;
			try {
				if (await adapter.exists(final)) {
					const st = await adapter.stat(final).catch(() => null);
					const kept = await this.freeConflictPath(final, st?.mtime ?? 0);
					await adapter.rename(final, kept);
					this.parkConflict(pageId, kept);
				}
				await adapter.rename(tmp, final);
				renamed = true;
				this.ownTmp.delete(tmp);
				this.wholeTmp.delete(tmp);
				await readBack(adapter, final, serialized, pause);
			} catch (err) {
				if (ownAside !== null) keepOwnAside(this, pageId, ownAside.path, ownAside.stamp, ownAside.text);
				if (renamed && err instanceof SaveNotLanded) rememberUnverified(this, pageId, stamp);
				throw err;
			}
			this.writeSaveRecord(pageId, null);
			if (ownAside !== null) {
				const { path, text } = ownAside;
				if (await stillReads(adapter, path, text)) {
					await adapter.remove(path).catch((err) => {
						console.error("[handwriting] could not remove the replaced sidecar", path, err);
					});
				} else console.warn("[handwriting] left a replaced sidecar's copy in place: it no longer reads as this session's bytes", path);
			}
			const st = await adapter.stat(final).catch(() => null);
			this.resolved.set(pageId, final);
			if (!found) this.provisional.add(pageId);
			if (st) this.knownMtime.set(pageId, st.mtime);
			this.knownHash.set(pageId, stamp);
			ownWriteStamp(this).set(pageId, stamp);
			forgetUnverified(this, pageId);
			endReadMarks(this, pageId);
			keptAsCopy.get(this)?.delete(pageId);
			this.landedPages.add(data);
			try {
				this.onLanded?.(pageId, data, serialized);
			} catch (err) {
				console.error("[handwriting] telling of a landed save failed", pageId, err);
			}
			if (request && requests.get(this)?.get(data) === request && data.pageId === pageId) request(pageId, serialized);
			const carrier = this.carriersWritten.get(pageId);
			const carried = this.carriedInFlight.get(pageId);
			const carriedHere = carried !== undefined && carried.data === data;
			const mine = carriedHere && carried.generation === carrier;
			if (mine) await carried.written;
			if (carrier !== undefined && this.carriersWritten.get(pageId) === carrier &&
				((coversCarrier !== undefined && coversCarrier >= carrier) || mine)) {
				this.carriersWritten.delete(pageId);
				this.carriedInFlight.delete(pageId);
			}
			if (coverCarriers(this, pageId, Math.max(coversCarrier ?? 0, carriedHere ? carried.generation : 0), stamp, serialized)) await cleanCarriers(this, pageId);
			this.lastWriter.set(pageId, writer !== undefined && this.retiredWriters.has(writer) ? undefined : writer);
			this.failures.delete(pageId);
			this.errorNotified.delete(pageId);
			const kept = this.pendingConflict.get(pageId);
			if (kept !== undefined) {
				this.pendingConflict.delete(pageId);
				for (const path of kept) this.onConflict?.(pageId, path);
			}
			const keptOwn = this.keptOwn?.get(pageId);
			if (keptOwn !== undefined) {
				this.keptOwn?.delete(pageId);
				for (const { path, text } of keptOwn) {
					if (!holdsEveryKeptStroke(effective, await adapter.read(path).catch(() => null), pageId)) {
						this.onFlushKeptAside?.(pageId, path);
						continue;
					}
					if (await stillReads(adapter, path, text)) {
						await adapter.remove(path).catch((e) => console.error("[handwriting] could not remove a kept copy of this save's tmp", path, e));
					} else console.warn("[handwriting] left a kept copy in place: it no longer reads as this session's bytes", path);
				}
			}
		} catch (err) {
			console.error("[handwriting] sidecar write failed", pageId, err);
			const removalsNow = this.removals.get(pageId) ?? 0;
			if (removalsNow !== removalsAtStart) {
				const failures = (this.failures.get(pageId) ?? 0) + 1;
				const superseded = this.removedWithQueued.get(pageId) === removalsNow;
				this.recycleFailedWrite(pageId, data, home, WRITE_MAX_RETRIES - failures + 1, superseded ? "superseded" : undefined);
				return;
			}
			const left = at;
			if (left !== undefined && this.wholeTmp.has(left.tmp) && this.ownTmp.has(left.tmp)) {
				try {
					if (await adapter.exists(left.final)) await keepWholeTmpAside(this, pageId, left.final, left.tmp);
				} catch (e) {
					console.error("[handwriting] could not set this save's tmp aside", left.tmp, e);
				}
			}
			if (this.superseded(pageId, writer, seq)) return;
			if (!this.pending.has(pageId)) {
				this.pending.set(pageId, data);
				this.pendingWriter.set(pageId, writer);
				this.pendingCovers.set(pageId, coversWithCarried(this, pageId, data, coversCarrier));
			}
			const n = (this.failures.get(pageId) ?? 0) + 1;
			this.failures.set(pageId, n);
			if (n <= WRITE_MAX_RETRIES) {
				if (!this.timers.has(pageId)) {
					this.timers.set(
						pageId,
						window.setTimeout(() => {
							this.timers.delete(pageId);
							runDetached(this.writePending(pageId, true), `retry sidecar write ${pageId}`);
						}, WRITE_RETRY_MS)
					);
				}
			} else if (!this.errorNotified.has(pageId)) {
				this.errorNotified.add(pageId);
				this.onWriteError?.(pageId, err instanceof SaveNotLanded ? err.path : String(err), this.pendingConflict.get(pageId)?.[0]);
			}
		}
	}

	async function absorbProvisional(this: PageStore, pageId: string, final: string): Promise<void> {
		const stale = this.displacedProvisional.get(pageId);
		if (stale === undefined) return;
		this.displacedProvisional.delete(pageId);
		if (stale === final) return;
		const adapter = this.app.vault.adapter;
		try {
			if (!(await adapter.exists(stale))) return;
			const st = await adapter.stat(stale).catch(() => null);
			const kept = await this.freeConflictPath(final, st?.mtime ?? 0);
			try {
				const { carryImageFiles } = await import("../images/NoteImageFiles");
				await carryImageFiles(adapter, stale, kept);
			} catch {
				/* empty */
			}
			await adapter.rename(stale, kept);
			this.parkConflict(pageId, kept);
		} catch (err) {
			console.error("[handwriting] could not preserve a blind local sidecar", pageId, err);
		}
	}

	async function freeConflictPath(this: PageStore, final: string, mtime: number): Promise<string> {
		const adapter = this.app.vault.adapter;
		const base = `${stripJson(final)}.conflict-${mtime}`;
		let candidate = `${base}.json`;
		for (let n = 2; await adapter.exists(candidate); n++) {
			candidate = `${base}-${n}.json`;
		}
		return candidate;
	}

	function flushToDisk(this: PageStore, path: string): Promise<void> | null {
		const adapter = this.app.vault.adapter as unknown as { getFullPath?: (path: string) => string };
		if (typeof adapter.getFullPath !== "function") return null;
		const w = window as { require?: (mod: string) => unknown };
		if (typeof w.require !== "function") return null;
		if (!Platform.isDesktopApp) return null;
		const fullPathOf = adapter.getFullPath.bind(adapter);
		const load = w.require;
		return (async () => {
			try {
				const full = fullPathOf(path);
				if (typeof full !== "string" || full.length === 0) return;
				const fs = load("fs") as FlushFs;
				const handle = await fs.promises.open(full, "r+");
				try {
					await handle.sync();
				} finally {
					await handle.close().catch(() => undefined);
				}
				flushCounts.done++;
			} catch (err) {
				flushCounts.failed++;
				if (!flushFailureTold) {
					flushFailureTold = true;
					console.warn("[handwriting] could not flush a page file to disk; saves go on without it", path, err);
				}
			}
		})();
	}

export function installPageStoreWrite(proto: PageStore): void {
	installMethods(proto, {
		writeVerified,
		penPause,
		writePending,
		retireWriter,
		reconcileInProcess,
		writeNow,
		writeNowInFlight,
		absorbProvisional,
		freeConflictPath,
		flushToDisk,
	});
}
