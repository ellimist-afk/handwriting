/** Keeps an svg copy of each changed note's ink beside the note, as "Export ink as SVG" writes it. */
import { createFreshFile } from "./CreateFreshFile";
import type { InkStroke } from "../ink/Stroke";
import { emptyCopySvg, inkToSvgSliced, readSvgCopyMarker, type SvgCopyMarker } from "../ink/SvgExport";
import { stripMarkdownExtension } from "../util/MarkdownPath";

/** A note whose ink keeps changing gets a copy this long after the first change since its last copy. */
export const COPY_EVERY_MS = 5 * 60 * 1000;
/** This device's list of pages owed a copy, in the app's local storage. */
export const SVG_COPY_OWED_KEY = "handwriting-svg-copy-owed";
/** How long a copy waits for its page's queued save to land before it is built from what is shown. */
export const QUEUED_SAVE_WAIT_MS = 10_000;
/** How long an opening waits for the note's ink to be read before it looks at the copy. */
export const OPEN_READ_WAIT_MS = 10_000;
/** Work between two yields of the build. */
export const COPY_SLICE_MS = 4;
const LOOK_AGAIN_MS = 250;
/** Names looked at beside a note before the search gives up. */
const MAX_NAMES = 999;
/** Free names in a row the search looks past for the page's own copy; a search looks at most this many past the last taken name. */
const FREE_RUN = 16;

export interface AutoSvgCopyHost {
	/** The setting, read at every decision. */
	enabled(): boolean;
	/** The first note this session holds the page under, or null. */
	pathForPageId(pageId: string): string | null;
	pageIdForPath(path: string): string | null;
	noteExists(path: string): boolean;
	/** The strokes the export command writes for the note, or null while the note's ink is not read. */
	strokes(path: string): readonly InkStroke[] | null;
	/** The note's ink as its page holds it (what a save writes), or null while the note's ink is not read. */
	noteInk(path: string): readonly InkStroke[] | null;
	/** True while the note's ink is held read-only; absent reads as false. */
	readOnly?(path: string): boolean;
	/** The content stamp of the page's last landed save, or of the file as last read; undefined when neither. */
	landedStamp(pageId: string): string | undefined;
	hasQueuedWrite(pageId: string): boolean;
	/** Starts the pen watch pensDown reads, when it is not running. */
	watchPens(): void;
	pensDown(): boolean;
	/** Settles at the next lift, or a little later; the caller looks at the pen again. */
	untilPensUp(): Promise<void>;
	exists(path: string): Promise<boolean>;
	read(path: string): Promise<string>;
	stat(path: string): Promise<{ mtime: number; size: number } | null>;
	create(path: string, text: string): Promise<void>;
	modify(path: string, text: string): Promise<void>;
	loadOwed(): unknown;
	saveOwed(ids: readonly string[]): void;
	now?(): number;
}

interface Seen {
	mtime: number;
	size: number;
	marker: SvgCopyMarker | null;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => window.setTimeout(resolve, ms));
const nextTask = (): Promise<void> => sleep(0);

const at = (n: number): number => Math.round(n * 100);

/** Every point's place, in order, folded into one number (FNV-1a): a turn or a flip inside the same box changes it. */
function pointsKey(s: InkStroke): number {
	let h = 0x811c9dc5;
	for (const p of s.points) {
		h = Math.imul(h ^ at(p.x), 0x01000193);
		h = Math.imul(h ^ at(p.y), 0x01000193);
	}
	return h >>> 0;
}

/** What a stroke looks like, without its times or the file's layout: two lists with the same key draw the same ink. */
export function inkKey(strokes: readonly InkStroke[]): string {
	let key = "";
	for (const s of strokes) {
		const b = s.bbox;
		key += `${s.id}|${s.tool}|${s.color}|${at(s.width)}|${s.widthMode ?? ""}|${s.pressureProfile ?? ""}|${s.pressureSensitivity ?? ""}|${at(b.x)},${at(b.y)},${at(b.width)},${at(b.height)}|${s.points.length}|${pointsKey(s)}\n`;
	}
	return key;
}

function readOwed(host: AutoSvgCopyHost): string[] {
	try {
		const raw = host.loadOwed();
		const parsed = typeof raw === "string" ? (JSON.parse(raw) as unknown) : raw;
		return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string" && id !== "") : [];
	} catch {
		return [];
	}
}

export class AutoSvgCopy {
	private readonly owed: Set<string>;
	/** Marks per page this session: a copy clears its page's debt only when no mark came while it was made. */
	private readonly marks = new Map<string, number>();
	private readonly timers = new Map<string, number>();
	private readonly running = new Map<string, Promise<void>>();
	private readonly again = new Set<string>();
	/** Pages whose copy goes now, without waiting for a queued save: the app is being left. */
	private readonly hurried = new Set<string>();
	/** Each svg file looked at, by its stat, so an unchanged file is not read again. */
	private readonly seen = new Map<string, Seen>();
	/** The ink each page held when this device last read it with nothing owed, or last wrote its copy (inkKey). */
	private readonly lastInk = new Map<string, string>();
	/** Reads of each page's ink while its copy was owed. */
	private readonly owedReads = new Map<string, number>();
	/** Pages owed because the opening found their copy stale: written whatever the ink. */
	private readonly stale = new Set<string>();
	/** Pages that held a stroke on this device this session: read, saved or copied with ink. */
	private readonly inked = new Set<string>();
	/** Pages with a look at their ink queued after a save. */
	private readonly looking = new Set<string>();
	private active: string | null = null;
	private disposed = false;

	constructor(private readonly host: AutoSvgCopyHost) {
		this.owed = new Set(readOwed(host));
	}

	/** This device handed the page's ink to a save. */
	markOwed(pageId: string): void {
		if (this.disposed) return;
		this.lookForInk(pageId);
		if (!this.host.enabled()) return;
		this.host.watchPens();
		this.marks.set(pageId, (this.marks.get(pageId) ?? 0) + 1);
		if (!this.owed.has(pageId)) {
			this.owed.add(pageId);
			this.persist();
		}
		this.arm(pageId);
	}

	/** This device read the page's ink; with nothing owed, an owed copy later is written only if the ink differs from it. */
	inkRead(pageId: string, strokes: readonly InkStroke[]): void {
		if (this.disposed) return;
		if (strokes.length > 0) this.inked.add(pageId);
		if (!this.host.enabled()) return;
		if (this.owed.has(pageId)) {
			// Read while owed: the next copy is written whatever the ink.
			this.lastInk.delete(pageId);
			this.owedReads.set(pageId, (this.owedReads.get(pageId) ?? 0) + 1);
			return;
		}
		this.lastInk.set(pageId, inkKey(strokes));
	}

	isOwed(pageId: string): boolean {
		return this.owed.has(pageId);
	}

	hasOwed(): boolean {
		return this.owed.size > 0;
	}

	/** The active note changed: every owed copy but the new note's is written. */
	activeChanged(path: string | null): void {
		const left = this.active;
		this.active = path;
		if (left === null || left === path || this.disposed) return;
		for (const pageId of [...this.owed]) {
			if (path !== null && this.host.pathForPageId(pageId) === path) continue;
			void this.request(pageId);
		}
	}

	/** A note opened: its owed copy, or a copy whose stamp is not the loaded ink's, is written once its ink is read. */
	opened(path: string | null): void {
		this.activeChanged(path);
		if (path === null || this.disposed || !this.host.enabled()) return;
		// Watched from the opening, so a stroke begun before the note's first save holds the copy.
		this.host.watchPens();
		void this.checkAtOpening(path).catch((err) => console.error("[handwriting] the svg copy at opening failed", err));
	}

	/** The app is being hidden: every owed copy is started now and none is awaited. */
	hidden(): void {
		for (const pageId of [...this.owed]) {
			this.hurried.add(pageId);
			void this.request(pageId);
		}
	}

	/** The app is closing: every owed copy, started now; settles when each has been tried. */
	async quit(): Promise<void> {
		const all = [...this.owed].map((pageId) => {
			this.hurried.add(pageId);
			return this.request(pageId);
		});
		await Promise.all(all);
	}

	/** The setting turned off: nothing is owed and no copy is written; the copies on disk stay as they are. */
	turnedOff(): void {
		for (const t of this.timers.values()) window.clearTimeout(t);
		this.timers.clear();
		this.stale.clear();
		if (this.owed.size === 0) return;
		this.owed.clear();
		this.persist();
	}

	dispose(): void {
		this.disposed = true;
		for (const t of this.timers.values()) window.clearTimeout(t);
		this.timers.clear();
	}

	private now(): number {
		return this.host.now ? this.host.now() : performance.now();
	}

	private readOnly(path: string): boolean {
		return this.host.readOnly?.(path) === true;
	}

	/** A task after the save call, off the pen's path: notes the page as inked when it holds a stroke. */
	private lookForInk(pageId: string): void {
		if (this.inked.has(pageId) || this.looking.has(pageId)) return;
		this.looking.add(pageId);
		window.setTimeout(() => {
			this.looking.delete(pageId);
			if (this.disposed) return;
			const path = this.host.pathForPageId(pageId);
			if (path !== null && (this.host.noteInk(path)?.length ?? 0) > 0) this.inked.add(pageId);
		}, 0);
	}

	private persist(): void {
		try {
			this.host.saveOwed([...this.owed]);
		} catch {
			/* the list is a convenience: the stamp at the next opening still finds a stale copy */
		}
	}

	private arm(pageId: string): void {
		if (this.timers.has(pageId)) return;
		this.timers.set(
			pageId,
			window.setTimeout(() => {
				this.timers.delete(pageId);
				void this.request(pageId);
			}, COPY_EVERY_MS)
		);
	}

	/** One copy run per page at a time; a request during a run gets one more run after it. Never rejects. */
	private request(pageId: string, path?: string): Promise<void> {
		const live = this.running.get(pageId);
		if (live) {
			this.again.add(pageId);
			return live;
		}
		const run = (async () => {
			do {
				this.again.delete(pageId);
				await this.copyOnce(pageId, path);
			} while (this.again.has(pageId) && !this.disposed);
		})().finally(() => {
			this.running.delete(pageId);
			this.hurried.delete(pageId);
		});
		this.running.set(pageId, run);
		return run;
	}

	private async untilPensUp(): Promise<void> {
		while (this.host.pensDown() && !this.disposed) await this.host.untilPensUp();
	}

	private async untilSaveLanded(pageId: string): Promise<void> {
		const until = Date.now() + QUEUED_SAVE_WAIT_MS;
		while (this.host.hasQueuedWrite(pageId) && !this.hurried.has(pageId) && !this.disposed && Date.now() < until) {
			await sleep(LOOK_AGAIN_MS);
		}
	}

	/** Between two slices of the build: a turn of the event loop, then false when a pen is down. */
	private async pause(): Promise<boolean> {
		await nextTask();
		return !this.host.pensDown() && !this.disposed;
	}

	/** The note to write beside: the one asked for while it still holds the page, else the first that does. */
	private noteFor(pageId: string, path?: string): string | null {
		if (path !== undefined && this.host.pageIdForPath(path) === pageId) return path;
		return this.host.pathForPageId(pageId);
	}

	private async copyOnce(pageId: string, path?: string): Promise<void> {
		if (this.disposed || !this.host.enabled() || !this.owed.has(pageId)) return;
		const mark = this.marks.get(pageId) ?? 0;
		try {
			await this.untilSaveLanded(pageId);
			for (;;) {
				await this.untilPensUp();
				if (this.disposed || !this.host.enabled() || !this.owed.has(pageId)) return;
				const note = this.noteFor(pageId, path);
				// Not open this session: written at its next opening.
				if (note === null) return;
				if (!this.host.noteExists(note)) {
					// The note is gone; its copy stays as it was.
					this.owed.delete(pageId);
					this.persist();
					return;
				}
				// Ink held read-only: its copy is left as it is.
				if (this.readOnly(note)) return;
				const reads = this.owedReads.get(pageId) ?? 0;
				const strokes = this.host.strokes(note);
				const held = this.host.noteInk(note);
				if (strokes === null || held === null) return;
				if (held.length > 0) this.inked.add(pageId);
				// A page that never held a stroke on this device leaves the copy as it is.
				else if (!this.inked.has(pageId)) break;
				const ink = inkKey(held);
				// The same ink as last read or copied: a save of it owes no copy.
				if (!this.stale.has(pageId) && this.lastInk.get(pageId) === ink) break;
				// The stamp is taken with the strokes, before the build: it is never newer than what the copy shows.
				const stamp = this.host.landedStamp(pageId);
				const marker: SvgCopyMarker = stamp !== undefined ? { pageId, stamp } : { pageId };
				const svg = await inkToSvgSliced(strokes, marker, () => this.pause(), COPY_SLICE_MS, () => this.now());
				if (svg === null) continue;
				if (!(await this.write(note, pageId, svg === "" ? null : svg, marker))) continue;
				// A read while this copy was made leaves the next copy written whatever the ink.
				if ((this.owedReads.get(pageId) ?? 0) === reads) this.lastInk.set(pageId, ink);
				break;
			}
			if ((this.marks.get(pageId) ?? 0) === mark) {
				this.stale.delete(pageId);
				this.owed.delete(pageId);
				this.persist();
				const t = this.timers.get(pageId);
				if (t !== undefined) window.clearTimeout(t);
				this.timers.delete(pageId);
			} else {
				this.arm(pageId);
			}
		} catch (err) {
			console.error("[handwriting] the svg copy could not be written", err);
		}
	}

	/** Writes over the page's own copy or makes one at the first free name; null `svg` empties an own copy; false if a pen came down. */
	private async write(note: string, pageId: string, svg: string | null, marker: SvgCopyMarker): Promise<boolean> {
		// In the export commands' turn (createFreshFile), so no export takes the name between the look and the write.
		const pick = { own: false, empty: false };
		const { path: at, result } = await createFreshFile(
			async () => {
				const found = await this.findCopy(note, pageId);
				pick.own = found.own !== null;
				pick.empty = found.empty;
				return found.own ?? found.free;
			},
			async (path): Promise<"held" | "written" | "none"> => {
				// An empty file is written over only while it is still empty; else it is left and the name chosen again.
				if (pick.empty && svg !== null && !(await this.isEmpty(path))) throw new Error(`${path} is no longer empty`);
				if (this.host.pensDown() || this.readOnly(note)) return "held";
				if (pick.own) await this.host.modify(path, svg ?? emptyCopySvg(marker));
				else if (svg === null) return "none";
				else if (pick.empty) await this.host.modify(path, svg);
				else await this.host.create(path, svg);
				return "written";
			}
		);
		if (result === "written") {
			const st = await this.host.stat(at).catch(() => null);
			if (st) this.seen.set(at, { mtime: st.mtime, size: st.size, marker });
		}
		return result !== "held";
	}

	/** The page's own copy beside the note, looked for past free names; else the first name that is free or an empty file (`empty`). */
	private async findCopy(note: string, pageId: string): Promise<{ own: string | null; free: string; empty: boolean }> {
		const base = stripMarkdownExtension(note) + ".ink";
		let free: string | null = null;
		let empty = false;
		let run = 0;
		for (let n = 1; n <= MAX_NAMES && run < FREE_RUN; n++) {
			const name = n === 1 ? `${base}.svg` : `${base}-${n}.svg`;
			if (!(await this.host.exists(name))) {
				if (free === null) free = name;
				run++;
				continue;
			}
			run = 0;
			const marker = await this.markerAt(name);
			if (marker?.pageId === pageId) return { own: name, free: name, empty: false };
			// An empty file is taken like a free name.
			if (free === null && marker === null && (await this.isEmpty(name))) {
				free = name;
				empty = true;
			}
		}
		if (free === null) throw new Error(`no free name for the svg copy beside ${note}`);
		return { own: null, free, empty };
	}

	private async isEmpty(name: string): Promise<boolean> {
		const st = await this.host.stat(name).catch(() => null);
		return st !== null && st.size === 0;
	}

	private async markerAt(name: string): Promise<SvgCopyMarker | null> {
		const st = await this.host.stat(name).catch(() => null);
		const known = this.seen.get(name);
		if (st && known && known.mtime === st.mtime && known.size === st.size) return known.marker;
		const marker = readSvgCopyMarker(await this.host.read(name));
		if (st) this.seen.set(name, { mtime: st.mtime, size: st.size, marker });
		return marker;
	}

	private async checkAtOpening(path: string): Promise<void> {
		const pageId = this.host.pageIdForPath(path);
		if (pageId === null) return;
		const until = Date.now() + OPEN_READ_WAIT_MS;
		while (this.host.strokes(path) === null) {
			if (this.disposed || Date.now() >= until) return;
			await sleep(LOOK_AGAIN_MS);
		}
		if (!this.host.enabled() || this.disposed || this.readOnly(path)) return;
		if (this.owed.has(pageId)) {
			await this.request(pageId, path);
			return;
		}
		await this.untilPensUp();
		const stamp = this.host.landedStamp(pageId);
		if (stamp === undefined) return;
		const found = await this.findCopy(path, pageId);
		if (found.own === null) return;
		if ((await this.markerAt(found.own))?.stamp === stamp) return;
		this.stale.add(pageId);
		this.markOwed(pageId);
		await this.request(pageId, path);
	}
}
