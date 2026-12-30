import { createFreshFile } from "./CreateFreshFile";
import type { InkStroke } from "../ink/Stroke";
import { emptyCopySvg, inkToSvgSliced, readSvgCopyMarker, type SvgCopyMarker } from "../ink/SvgExport";
import { stripMarkdownExtension } from "../util/MarkdownPath";

export const COPY_EVERY_MS = 5 * 60 * 1000;
export const SVG_COPY_OWED_KEY = "handwriting-svg-copy-owed";
export const QUEUED_SAVE_WAIT_MS = 10_000;
export const OPEN_READ_WAIT_MS = 10_000;
export const COPY_SLICE_MS = 4;
const LOOK_AGAIN_MS = 250;
const MAX_NAMES = 999;
const FREE_RUN = 16;

export interface AutoSvgCopyHost {
	enabled(): boolean;
	pathForPageId(pageId: string): string | null;
	pageIdForPath(path: string): string | null;
	noteExists(path: string): boolean;
	strokes(path: string): readonly InkStroke[] | null;
	noteInk(path: string): readonly InkStroke[] | null;
	readOnly?(path: string): boolean;
	landedStamp(pageId: string): string | undefined;
	hasQueuedWrite(pageId: string): boolean;
	watchPens(): void;
	pensDown(): boolean;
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

function pointsKey(s: InkStroke): number {
	let h = 0x811c9dc5;
	for (const p of s.points) {
		h = Math.imul(h ^ at(p.x), 0x01000193);
		h = Math.imul(h ^ at(p.y), 0x01000193);
	}
	return h >>> 0;
}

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
	private readonly marks = new Map<string, number>();
	private readonly timers = new Map<string, number>();
	private readonly running = new Map<string, Promise<void>>();
	private readonly again = new Set<string>();
	private readonly hurried = new Set<string>();
	private readonly seen = new Map<string, Seen>();
	private readonly lastInk = new Map<string, string>();
	private readonly owedReads = new Map<string, number>();
	private readonly stale = new Set<string>();
	private readonly inked = new Set<string>();
	private readonly looking = new Set<string>();
	private active: string | null = null;
	private disposed = false;

	constructor(private readonly host: AutoSvgCopyHost) {
		this.owed = new Set(readOwed(host));
	}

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

	inkRead(pageId: string, strokes: readonly InkStroke[]): void {
		if (this.disposed) return;
		if (strokes.length > 0) this.inked.add(pageId);
		if (!this.host.enabled()) return;
		if (this.owed.has(pageId)) {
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

	activeChanged(path: string | null): void {
		const left = this.active;
		this.active = path;
		if (left === null || left === path || this.disposed) return;
		for (const pageId of [...this.owed]) {
			if (path !== null && this.host.pathForPageId(pageId) === path) continue;
			void this.request(pageId);
		}
	}

	opened(path: string | null): void {
		this.activeChanged(path);
		if (path === null || this.disposed || !this.host.enabled()) return;
		this.host.watchPens();
		void this.checkAtOpening(path).catch((err) => console.error("[handwriting] the svg copy at opening failed", err));
	}

	hidden(): void {
		for (const pageId of [...this.owed]) {
			this.hurried.add(pageId);
			void this.request(pageId);
		}
	}

	async quit(): Promise<void> {
		const all = [...this.owed].map((pageId) => {
			this.hurried.add(pageId);
			return this.request(pageId);
		});
		await Promise.all(all);
	}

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
			/* empty */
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

	private async pause(): Promise<boolean> {
		await nextTask();
		return !this.host.pensDown() && !this.disposed;
	}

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
				if (note === null) return;
				if (!this.host.noteExists(note)) {
					this.owed.delete(pageId);
					this.persist();
					return;
				}
				if (this.readOnly(note)) return;
				const reads = this.owedReads.get(pageId) ?? 0;
				const strokes = this.host.strokes(note);
				const held = this.host.noteInk(note);
				if (strokes === null || held === null) return;
				if (held.length > 0) this.inked.add(pageId);
				else if (!this.inked.has(pageId)) break;
				const ink = inkKey(held);
				if (!this.stale.has(pageId) && this.lastInk.get(pageId) === ink) break;
				const stamp = this.host.landedStamp(pageId);
				const marker: SvgCopyMarker = stamp !== undefined ? { pageId, stamp } : { pageId };
				const svg = await inkToSvgSliced(strokes, marker, () => this.pause(), COPY_SLICE_MS, () => this.now());
				if (svg === null) continue;
				if (!(await this.write(note, pageId, svg === "" ? null : svg, marker))) continue;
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

	private async write(note: string, pageId: string, svg: string | null, marker: SvgCopyMarker): Promise<boolean> {
		const pick = { own: false, empty: false };
		const { path: at, result } = await createFreshFile(
			async () => {
				const found = await this.findCopy(note, pageId);
				pick.own = found.own !== null;
				pick.empty = found.empty;
				return found.own ?? found.free;
			},
			async (path): Promise<"held" | "written" | "none"> => {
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
