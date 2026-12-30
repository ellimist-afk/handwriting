import { createFreshFile } from "../export/CreateFreshFile";
import { inkToSvgSliced, readSvgCopyMarker, type SvgCopyMarker } from "../ink/SvgExport";
import type { PageData } from "../model/PageData";
import { stripMarkdownExtension } from "../util/MarkdownPath";
import { BLOCK_ID_SUFFIX, isBlockPageId, noteIdOfBlock } from "./BlockIdentity";

export const NO_BLOCK_HOLDER = "no note holds its note's page id";

export const BLOCK_SLICE_MS = 4;
const LOOK_AGAIN_MS = 250;
const UNLOAD_DRAIN_MS = 10_000;
const LAST_RUN_LOOKS = 40;
const OWED_KEY = "handwriting-block-pictures-owed";
const MAX_NAMES = 999;
const FREE_RUN = 16;

const unresolved = new Error("unresolved-picture");
const notThisSave = new Error("not-this-save");
type NotePath = (() => string | null) & { awaitingId?: (pageId: string) => boolean };

export interface BlockSvgHost {
	followNote?(source: string, previous?: NotePath, fromStore?: boolean): NotePath;
	holderOf?(noteId: string): string | null;
	noteForId(noteId: string, source: string): string | null;
	svgEmbedsOf(notePath: string, pageId: string): string[] | Promise<string[] | null>;
	verifiedStamp?(pageId: string, stamp: string | undefined): Promise<boolean>;
	hasQueuedWrite(pageId: string): boolean;
	landedPage(pageId: string, pause: () => Promise<boolean>): { page: PageData; stamp: string | undefined } | null | Promise<{ page: PageData; stamp: string | undefined } | null>;
	fileHolds?(pageId: string, stamp: string | undefined): Promise<boolean>;
	exists(path: string): Promise<boolean>;
	read(path: string): Promise<string>;
	stat(path: string): Promise<{ mtime: number; size: number } | null>;
	create(path: string, text: string): Promise<void>;
	modify(path: string, text: string): Promise<void>;
	now?(): number;
}

export interface OwedPictureKeep {
	load(key: string): unknown;
	save(key: string, value: unknown): void;
}

interface Seen {
	mtime: number;
	size: number;
	marker: SvgCopyMarker | null;
	text?: string;
}

export type BlockPictureOutcome = { kind: "written"; path: string } | { kind: "skipped"; why: string } | { kind: "failed" };

const NOT_LANDED = "its page's save has not landed";

const sleep = (ms: number): Promise<void> => new Promise((resolve) => window.setTimeout(resolve, ms));

function svgOnly(path: string): void {
	if (!path.endsWith(".svg")) throw new Error(`the block picture writes only .svg files, not ${path}`);
}

function pictureName(notePath: string, pageId: string, i: number): string {
	const base = `${stripMarkdownExtension(notePath)}${BLOCK_ID_SUFFIX}${pageId.slice(pageId.lastIndexOf(BLOCK_ID_SUFFIX) + BLOCK_ID_SUFFIX.length)}`;
	return i === 1 ? `${base}.svg` : `${base}-${i}.svg`;
}

export async function ownPictureBeside(
	notePath: string,
	pageId: string,
	exists: (path: string) => Promise<boolean>,
	markAt: (path: string) => Promise<SvgCopyMarker | null>
): Promise<string | null> {
	let run = 0;
	for (let i = 1; i <= MAX_NAMES && run < FREE_RUN; i++) {
		const name = pictureName(notePath, pageId, i);
		if (!(await exists(name).catch(() => false))) {
			run++;
			continue;
		}
		run = 0;
		if ((await markAt(name).catch(() => null))?.pageId === pageId) return name;
	}
	return null;
}

export async function nextFreePictureName(notePath: string, pageId: string, exists: (path: string) => Promise<boolean>): Promise<string | null> {
	for (let i = 2; i <= MAX_NAMES; i++) {
		const name = pictureName(notePath, pageId, i);
		if (!(await exists(name))) return name;
	}
	return null;
}

export function blockFrame(page: PageData): { x: number; y: number; width: number; height: number } | null {
	const b = page.blockBox;
	if (!b || !(b.width > 0) || !(b.height > 0) || !Number.isFinite(b.width) || !Number.isFinite(b.height)) return null;
	return { x: 0, y: 0, width: b.width, height: b.height };
}

export function blockPictureFrame(page: PageData): { x: number; y: number; width: number; height: number } | null {
	const frame = blockFrame(page);
	if (frame === null) return null;
	let { width, height } = frame;
	for (const s of page.strokes) {
		const right = s.bbox.x + s.bbox.width;
		const bottom = s.bbox.y + s.bbox.height;
		if (Number.isFinite(right) && right > width) width = right;
		if (Number.isFinite(bottom) && bottom > height) height = bottom;
	}
	return { x: 0, y: 0, width, height };
}

export class BlockSvgWriter {
	private readonly refresh = new WeakSet<NotePath>();
	private readonly owed = new Map<string, NotePath>();
	private pass: Promise<void> | null = null;
	private again = false;
	private timer: ReturnType<typeof setTimeout> | null = null;
	private readonly seen = new Map<string, Seen>();
	private keep: OwedPictureKeep | null = null;
	private readonly lastRun = new Map<string, boolean>();
	private readonly resumed = new WeakMap<NotePath, number>();
	private closing = false;
	private drain: ReturnType<typeof setTimeout> | null = null;
	private disposed = false;
	private readonly waiting = new Map<string, ((outcome: BlockPictureOutcome) => void)[]>();

	savesFor!: (source: string | undefined, joined?: boolean) => {
		notePath?: NotePath;
		schedule(id: string, page: PageData): void;
		saveNow(id: string, page: PageData): Promise<boolean>;
	};

	constructor(private readonly host: BlockSvgHost) {}

	outcomeOf(pageId: string): Promise<BlockPictureOutcome> {
		if (this.closing) return Promise.resolve({ kind: "skipped", why: "the plugin was unloaded" });
		return new Promise((resolve) => {
			const list = this.waiting.get(pageId) ?? [];
			list.push(resolve);
			this.waiting.set(pageId, list);
		});
	}

	private answer(pageId: string, outcome: BlockPictureOutcome): void {
		const list = this.waiting.get(pageId);
		this.waiting.delete(pageId);
		for (const resolve of list ?? []) resolve(outcome);
	}

	noteHolding(noteId: string, source: string): string | null {
		return this.host.noteForId(noteId, source);
	}

	heldBy(pageId: string, source: string | null | undefined): boolean {
		const noteId = noteIdOfBlock(pageId);
		return !!source && noteId !== null && this.noteHolding(noteId, source) === source;
	}

	notePath(source: string | null): NotePath {
		return source && this.host.followNote ? this.host.followNote(source) : () => source;
	}

	saved(pageId: string, source: string | null = null, previous?: NotePath): Promise<void> {
		const path = source && this.host.followNote ? this.host.followNote(source, previous) : this.notePath(source);
		this.keepOwedId(pageId);
		return this.queuePicture(pageId, path);
	}

	reopened(pageId: string): Promise<void> {
		if (this.isOwed(pageId)) return this.idle();
		const id = noteIdOfBlock(pageId);
		const holder = id && this.host.holderOf?.(id);
		if (!holder) {
			if (this.lastRun.has(pageId)) this.lastRun.set(pageId, true);
			return Promise.resolve();
		}
		const path = this.notePath(holder);
		if (this.lastRun.delete(pageId)) this.resumed.set(path, LAST_RUN_LOOKS);
		else this.refresh.add(path);
		return this.queuePicture(pageId, path);
	}

	savedFromStore(pageId: string): Promise<void> {
		const noteId = noteIdOfBlock(pageId);
		const holder = noteId && this.host.holderOf?.(noteId);
		this.keepOwedId(pageId);
		return this.queuePicture(pageId, holder && this.host.followNote ? this.host.followNote(holder, undefined, true) : this.notePath(holder ?? null));
	}

	private queuePicture(pageId: string, path: NotePath): Promise<void> {
		if (this.disposed || !isBlockPageId(pageId)) return Promise.resolve();
		this.owed.set(pageId, path);
		return this.look();
	}

	async keepOwed(keep: OwedPictureKeep, ready: () => boolean, read: (pageId: string) => Promise<unknown>): Promise<void> {
		this.keep = keep;
		for (const pageId of this.keptIds()) this.lastRun.set(pageId, false);
		if (this.lastRun.size === 0) return;
		while (!ready()) {
			await sleep(LOOK_AGAIN_MS);
			if (this.closing) return;
		}
		for (const pageId of [...this.lastRun.keys()]) {
			if (this.closing) return;
			if (this.lastRun.get(pageId) === true) await this.reopened(pageId);
			if (this.lastRun.get(pageId) !== false) continue;
			try {
				if ((await read(pageId)) === null && this.lastRun.delete(pageId)) this.dropOwedId(pageId);
			} catch (err) {
				console.error("[handwriting] the handwriting block's page could not be read for its picture", err);
			}
		}
	}

	private keptIds(): string[] {
		try {
			const ids = this.keep?.load(OWED_KEY);
			return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string" && isBlockPageId(id)) : [];
		} catch (err) {
			console.error("[handwriting] the list of block pictures owed could not be read", err);
			return [];
		}
	}

	private saveKept(ids: string[]): void {
		try {
			this.keep?.save(OWED_KEY, ids.length > 0 ? ids : null);
		} catch (err) {
			console.error("[handwriting] the list of block pictures owed could not be kept", err);
		}
	}

	private keepOwedId(pageId: string): void {
		if (this.keep === null || !isBlockPageId(pageId)) return;
		this.lastRun.delete(pageId);
		const ids = this.keptIds();
		if (!ids.includes(pageId)) this.saveKept([...ids, pageId]);
	}

	private dropOwedId(pageId: string): void {
		if (this.keep === null) return;
		const ids = this.keptIds();
		if (ids.includes(pageId)) this.saveKept(ids.filter((id) => id !== pageId));
	}

	idle(): Promise<void> {
		return this.pass ?? Promise.resolve();
	}

	isOwed(pageId: string): boolean {
		return this.owed.has(pageId);
	}

	private look(): Promise<void> {
		if (this.pass) {
			this.again = true;
			return this.pass;
		}
		if (this.timer !== null) {
			window.clearTimeout(this.timer);
			this.timer = null;
		}
		const pass = (async () => {
			do {
				this.again = false;
				for (const pageId of [...this.owed.keys()]) {
					if (this.disposed) return;
					if (this.host.hasQueuedWrite(pageId)) continue;
					const source = this.owed.get(pageId);
					if (!source) continue;
					this.owed.delete(pageId);
					const result = await this.writeOnce(pageId, source);
					if (this.disposed || this.owed.has(pageId)) continue;
					const looks = this.resumed.get(source);
					if (result === null) {
						if (looks === 0) continue;
						if (looks !== undefined) this.resumed.set(source, looks - 1);
						this.owed.set(pageId, source);
						continue;
					}
					this.answer(pageId, result);
					if (result.kind === "written" || (result.kind === "skipped" && looks !== undefined && !this.closing)) this.dropOwedId(pageId);
				}
			} while (this.again && !this.disposed);
		})().finally(() => {
			this.pass = null;
			if (this.closing && !this.disposed && this.owed.size === 0) this.stop();
			if (!this.disposed && this.owed.size > 0 && this.timer === null) {
				this.timer = window.setTimeout(() => {
					this.timer = null;
					void this.look();
				}, LOOK_AGAIN_MS);
			}
		});
		this.pass = pass;
		return pass;
	}

	async markerAt(path: string): Promise<SvgCopyMarker | null> {
		const st = await this.host.stat(path).catch(() => null);
		const known = this.seen.get(path);
		if (st && known && known.mtime === st.mtime && known.size === st.size) return known.marker;
		const text = await this.host.read(path);
		const marker = readSvgCopyMarker(text);
		if (st) this.seen.set(path, { mtime: st.mtime, size: st.size, marker, text: marker ? text : undefined });
		else this.seen.delete(path);
		return marker;
	}

	dispose(): void {
		if (this.closing) return;
		this.closing = true;
		for (const pageId of [...this.waiting.keys()]) this.answer(pageId, { kind: "skipped", why: "the plugin was unloaded" });
		if (this.owed.size === 0 && this.pass === null) this.stop();
		else this.drain = window.setTimeout(() => this.stop(), UNLOAD_DRAIN_MS);
	}

	private stop(): void {
		this.disposed = true;
		if (this.timer !== null) window.clearTimeout(this.timer);
		this.timer = null;
		if (this.drain !== null) window.clearTimeout(this.drain);
		this.drain = null;
		for (const [pageId, path] of this.owed) if (!this.refresh.has(path)) this.keepOwedId(pageId);
		this.owed.clear();
	}

	private now(): number {
		return this.host.now?.() ?? performance.now();
	}

	private async writeOnce(pageId: string, source: NotePath): Promise<BlockPictureOutcome | null> {
		try {
			const note = source();
			if (source.awaitingId?.(pageId)) return null;
			if (this.disposed || !note || !this.heldBy(pageId, note)) return { kind: "skipped", why: NO_BLOCK_HOLDER };
			const landed = await this.host.landedPage(pageId, () => this.pause());
			if (landed === null) return { kind: "skipped", why: NOT_LANDED };
			const frame = blockPictureFrame(landed.page);
			if (frame === null) return { kind: "skipped", why: "its page holds no box" };
			const marker: SvgCopyMarker = landed.stamp !== undefined ? { pageId, stamp: landed.stamp } : { pageId };
			const svg = await inkToSvgSliced(landed.page.strokes, marker, () => this.pause(), BLOCK_SLICE_MS, () => this.now(), frame);
			if (svg === null || svg === "" || this.disposed) return { kind: "skipped", why: "the plugin was unloaded" };
			const path = await this.write(note, pageId, svg, marker, source);
			if (path !== null) return { kind: "written", path };
			if (source() !== note || source.awaitingId?.(pageId)) return null;
			return { kind: "skipped", why: NO_BLOCK_HOLDER };
		} catch (err) {
			if (err === unresolved) return null;
			if (err === notThisSave) return { kind: "skipped", why: NOT_LANDED };
			console.error("[handwriting] the handwriting block's picture could not be written", err);
			return { kind: "failed" };
		}
	}

	private async pause(): Promise<boolean> {
		await sleep(0);
		return !this.disposed;
	}

	private async write(note: string, pageId: string, svg: string, marker: SvgCopyMarker, source: NotePath): Promise<string | null> {
		const pick = { own: false, empty: false, text: undefined as string | undefined };
		const { path, result } = await createFreshFile(
			async () => {
				const found = await this.findPicture(note, pageId);
				pick.own = found.own !== null;
				pick.empty = found.empty;
				pick.text = found.own === null ? undefined : this.seen.get(found.own)?.text;
				return found.own ?? found.free;
			},
			async (at): Promise<"written" | "skipped" | "pending" | "kept"> => {
				svgOnly(at);
				const matches = pick.own && readSvgCopyMarker(pick.text ?? "")?.stamp === marker.stamp;
				if ((this.refresh.has(source) && !pick.own) || (matches && (this.refresh.has(source) || this.resumed.has(source)))) return "skipped";
				if (this.host.fileHolds && !(await this.host.fileHolds(pageId, marker.stamp))) return "kept";
				if (this.host.verifiedStamp && !(await this.host.verifiedStamp(pageId, marker.stamp))) return "pending";
				if (pick.own || pick.empty) {
					const current = await this.host.read(at).catch(() => null);
					if (current === null) return "skipped";
					if (pick.empty && current !== "") throw new Error(`${at} is no longer empty`);
					if (pick.own && (current !== pick.text || readSvgCopyMarker(current)?.pageId !== pageId)) {
						this.seen.delete(at);
						return "skipped";
					}
				}
				if (this.disposed || this.owed.has(pageId) || this.host.hasQueuedWrite(pageId) || source() !== note || !this.heldBy(pageId, note)) return "skipped";
				if (pick.own || pick.empty) await this.host.modify(at, svg);
				else await this.host.create(at, svg);
				return "written";
			}
		);
		if (result === "pending") throw unresolved;
		if (result === "kept") throw notThisSave;
		if (result === "skipped") return null;
		if (result === "written") {
			const st = await this.host.stat(path).catch(() => null);
			if (st) this.seen.set(path, { mtime: st.mtime, size: st.size, marker, text: svg });
		}
		return path;
	}

	private async findPicture(note: string, pageId: string): Promise<{ own: string | null; free: string; empty: boolean }> {
		const embeds = await this.host.svgEmbedsOf(note, pageId);
		if (!embeds) throw unresolved;
		for (const embed of embeds) {
			if (!embed.endsWith(".svg")) continue;
			if (!(await this.host.exists(embed))) continue;
			if ((await this.markerAt(embed))?.pageId === pageId) return { own: embed, free: embed, empty: false };
		}
		const n = pageId.slice(pageId.lastIndexOf(BLOCK_ID_SUFFIX) + BLOCK_ID_SUFFIX.length);
		const base = `${stripMarkdownExtension(note)}${BLOCK_ID_SUFFIX}${n}`;
		let free: string | null = null;
		let empty = false;
		let run = 0;
		for (let i = 1; i <= MAX_NAMES && run < FREE_RUN; i++) {
			const name = i === 1 ? `${base}.svg` : `${base}-${i}.svg`;
			if (!(await this.host.exists(name))) {
				if (free === null) free = name;
				run++;
				continue;
			}
			run = 0;
			const marker = await this.markerAt(name);
			if (marker?.pageId === pageId) return { own: name, free: name, empty: false };
			if (free === null && marker === null && (await this.isEmpty(name))) {
				free = name;
				empty = true;
			}
		}
		if (free === null) throw new Error(`no free name for the handwriting block's picture beside ${note}`);
		return { own: null, free, empty };
	}

	private async isEmpty(path: string): Promise<boolean> {
		const st = await this.host.stat(path).catch(() => null);
		return st !== null && st.size === 0;
	}
}
