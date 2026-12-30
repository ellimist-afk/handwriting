import { normalizePath } from "obsidian";
import { RECYCLE_GRACE_MS } from "../ink/RecycleOnDelete";
import { inkToSvgSliced, type SvgCopyMarker } from "../ink/SvgExport";
import type { PageData } from "../model/PageData";
import { blockPageId, isBlockPageId, noteIdOfBlock } from "./BlockIdentity";
import { BLOCK_PLACED_KEY } from "./BlockPlaceSave";
import { BLOCK_SLICE_MS, blockFrame, blockPictureFrame } from "./BlockSvgWriter";

export interface BlockKeepHost {
	noteId(notePath: string): string | null;
	noteFor(noteId: string, source?: string): string | null;
	resolveSvg(link: string, notePath: string): string | null;
	linkText(path: string, notePath: string): string;
	markAt(path: string): Promise<SvgCopyMarker | null>;
	embedLinksOf(notePath: string): string[];
	shownElsewhere(path: string, except: string | null): boolean;
	embedsElsewhere(test: (path: string) => boolean, except: string): boolean;
	loadPage(pageId: string, copyOnly?: boolean): Promise<PageData | null>;
	removePage(pageId: string): Promise<boolean>;
	trashSvg(path: string): Promise<void>;
	stampOf(pageId: string): string | undefined;
	createSvg(path: string, text: string, pageId: string, notePath: string): Promise<boolean>;
	makeBlock(
		notePath: string,
		box: { width: number; height: number },
		editor: unknown,
		claiming?: (noteId: string) => boolean,
		initial?: PageData
	): Promise<{ pageId: string; svgPath: string; populated?: boolean }>;
	savePage(pageId: string, page: PageData, notePath: string): Promise<string | null>;
	setTimeout(run: () => void, ms: number): number;
	clearTimeout(timer: number): void;
	catchUp?(notePath: string, noteId: string | null): Promise<void>;
	placed?(pageId: string): Promise<boolean>;
}

export type BlockCame =
	| { kind: "none" }
	| { kind: "back"; pageId: string }
	| { kind: "restored"; pageId: string; path: string }
	| { kind: "copied"; from: string; pageId: string; svgPath: string; link: string; claimed?: string };

export interface CameNow {
	link: string;
	others: readonly string[];
	byHistory?: boolean;
	noteId?: string | null;
}

const BLOCK_LINK = /(?:^|\/)[^/]*\.block([1-9][0-9]*)(?:-[0-9]+)?\.svg$/i;

export function blockLinkNumber(link: string): number | null {
	const m = BLOCK_LINK.exec(linkFile(link));
	return m ? Number(m[1]) : null;
}

function linkFile(link: string): string {
	return (link.split("|")[0] ?? "").split("#")[0]!.trim();
}

export function linkPathFrom(link: string, notePath: string): string {
	const file = linkFile(link);
	const slash = notePath.lastIndexOf("/");
	const folder = slash < 0 ? "" : notePath.slice(0, slash);
	if (file.startsWith("./") || file.startsWith("../")) {
		const parts = folder === "" ? [] : folder.split("/");
		for (const seg of file.split("/")) {
			if (seg === "..") parts.pop();
			else if (seg !== "." && seg !== "") parts.push(seg);
		}
		return normalizePath(parts.join("/"));
	}
	if (file.includes("/")) return normalizePath(file);
	return normalizePath(folder === "" ? file : `${folder}/${file}`);
}

export function isOwnBlockPath(path: string, notePath: string, n: number): boolean {
	const head = `${notePath.replace(/\.md$/i, "")}.block${n}`.toLowerCase();
	const lower = path.toLowerCase();
	return lower.startsWith(head) && /^(?:-[0-9]+)?\.svg$/.test(lower.slice(head.length));
}

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

function nullProto<T extends object>(v: T): T {
	return Object.assign(Object.create(null) as T, v);
}

export function copiedPage(page: PageData, pageId: string): PageData {
	const byObject = Object.create(null) as Record<string, Record<string, unknown>>;
	for (const [k, v] of Object.entries(page.unknownByObject ?? {})) byObject[k] = nullProto(clone(v));
	const top = nullProto(clone(page.unknownTop ?? {}));
	delete top[BLOCK_PLACED_KEY];
	return {
		...clone({ ...page, unknownTop: undefined, unknownByObject: undefined }),
		pageId,
		unknownTop: top,
		unknownByObject: byObject,
	};
}

export class BlockKeeper {
	private readonly leaving = new Map<string, { path: string; timer: number }>();
	private readonly chains = new Map<string, Promise<unknown>>();
	private readonly trashedSvg = new Map<string, string>();
	private readonly claimed = new Set<string>();
	private disposed = false;

	constructor(readonly host: BlockKeepHost) {}

	claimedId(noteId: string): boolean {
		return this.claimed.has(noteId);
	}

	isLeaving(pageId: string): boolean {
		return this.leaving.has(pageId);
	}

	back(pageId: string): void {
		const was = this.leaving.get(pageId);
		if (was === undefined) return;
		this.host.clearTimeout(was.timer);
		this.leaving.delete(pageId);
	}

	schedule(pageId: string, path: string): void {
		if (this.disposed) return;
		this.back(pageId);
		const timer = this.host.setTimeout(() => {
			this.leaving.delete(pageId);
			this.trashIfGone(pageId, path).catch((err) => console.error("[handwriting] a handwriting block could not go to the trash", err));
		}, RECYCLE_GRACE_MS);
		this.leaving.set(pageId, { path, timer });
	}

	async shown(pageId: string, path: string): Promise<boolean> {
		if (this.host.shownElsewhere(path, null)) return true;
		if (await this.host.placed?.(pageId).catch(() => false)) return true;
		const noteId = noteIdOfBlock(pageId);
		const owner = noteId === null ? null : this.host.noteFor(noteId);
		if (owner === null) return false;
		for (const link of this.host.embedLinksOf(owner)) {
			const at = this.host.resolveSvg(link, owner);
			if (at === null || at === path) continue;
			if ((await this.host.markAt(at).catch(() => null))?.pageId === pageId) return true;
		}
		return false;
	}

	async trashIfGone(pageId: string, path: string): Promise<void> {
		if (this.disposed || (await this.shown(pageId, path))) return;
		if (!(await this.host.removePage(pageId))) return;
		const shownAgain = await this.shown(pageId, path);
		if (this.disposed || shownAgain) return;
		const mark = await this.host.markAt(path).catch(() => null);
		if (mark?.pageId !== pageId) return;
		await this.host.trashSvg(path);
		this.trashedSvg.set(pageId, path);
	}

	async remove(pageId: string, path: string | null): Promise<boolean> {
		if (this.disposed || !isBlockPageId(pageId)) return false;
		this.back(pageId);
		if (!(await this.host.removePage(pageId))) return false;
		if (path === null) return true;
		const mark = await this.host.markAt(path).catch(() => null);
		if (mark?.pageId !== pageId) return true;
		await this.host.trashSvg(path);
		this.trashedSvg.set(pageId, path);
		return true;
	}

	came(notePath: string, now: () => CameNow | null, editor: unknown): Promise<BlockCame> {
		const before = this.chains.get(notePath) ?? Promise.resolve();
		const decide = async (): Promise<BlockCame> => {
			let at = now();
			if (at !== null && (await this.caughtUp(notePath, at.noteId))) at = now();
			if (at === null) return { kind: "none" };
			const link = at.link;
			const wanted = (): boolean => now()?.link === link;
			return this.decide(notePath, link, at.others, editor, at.byHistory === true, wanted);
		};
		const run = before.then(decide, decide);
		const tail = run.catch(() => undefined);
		this.chains.set(notePath, tail);
		void tail.then(() => {
			if (this.chains.get(notePath) === tail) this.chains.delete(notePath);
		});
		return run;
	}

	private async caughtUp(notePath: string, shown: string | null | undefined): Promise<boolean> {
		if (shown === undefined || this.host.catchUp === undefined) return false;
		const held = this.host.noteId(notePath);
		if (held === shown || !((held !== null && this.claimed.has(held)) || (shown !== null && this.claimed.has(shown)))) return false;
		await this.host.catchUp(notePath, shown).catch((err: unknown) => console.error("[handwriting] the note could not be saved before its block was kept", err));
		return true;
	}

	private async decide(notePath: string, link: string, others: readonly string[], editor: unknown, byHistory: boolean, wanted: () => boolean): Promise<BlockCame> {
		if (this.disposed) return { kind: "none" };
		const path = this.host.resolveSvg(link, notePath);
		if (path === null) return this.restore(notePath, link, others, byHistory);
		const mark = await this.host.markAt(path).catch(() => null);
		if (!mark || !isBlockPageId(mark.pageId)) return { kind: "none" };
		const pageId = mark.pageId;
		if (noteIdOfBlock(pageId) === this.host.noteId(notePath) && !(await this.shownBesides(notePath, path, pageId, others))) {
			this.back(pageId);
			return { kind: "back", pageId };
		}
		return this.makeCopy(notePath, pageId, editor, wanted);
	}

	private async shownBesides(notePath: string, path: string, pageId: string, others: readonly string[]): Promise<boolean> {
		if (this.host.shownElsewhere(path, notePath)) return true;
		for (const link of others) {
			const at = this.host.resolveSvg(link, notePath);
			if (at === null) continue;
			if (at === path || (await this.host.markAt(at).catch(() => null))?.pageId === pageId) return true;
		}
		return false;
	}

	private async namedBesides(notePath: string, pageId: string, n: number, writeAt: string, others: readonly string[]): Promise<boolean> {
		const at = writeAt.toLowerCase();
		const own = (path: string): boolean => isOwnBlockPath(path, notePath, n) || path.toLowerCase() === at;
		if (this.host.embedsElsewhere(own, notePath)) return true;
		for (const link of others) {
			const at = this.host.resolveSvg(link, notePath);
			if (own(at ?? linkPathFrom(link, notePath))) return true;
			if (at !== null && (await this.host.markAt(at).catch(() => null))?.pageId === pageId) return true;
		}
		return false;
	}

	private async restore(notePath: string, link: string, others: readonly string[], byHistory: boolean): Promise<BlockCame> {
		const n = blockLinkNumber(link);
		const noteId = this.host.noteId(notePath);
		const pageId = n === null || noteId === null ? null : blockPageId(noteId, n);
		if (pageId === null || n === null || noteId === null) return { kind: "none" };
		const path = linkPathFrom(link, notePath);
		const remembered = byHistory && this.trashedSvg.get(pageId) === path;
		if (!(remembered || isOwnBlockPath(path, notePath, n))) return { kind: "none" };
		if (await this.namedBesides(notePath, pageId, n, path, others)) return { kind: "none" };
		const held = () => this.host.noteId(notePath) === noteId && this.host.noteFor(noteId, notePath) === notePath;
		if (this.disposed || !held()) return { kind: "none" };
		const page = await this.host.loadPage(pageId);
		const frame = page === null ? null : blockPictureFrame(page);
		if (page === null || frame === null || this.disposed) return { kind: "none" };
		const stamp = this.host.stampOf(pageId);
		const marker: SvgCopyMarker = stamp !== undefined ? { pageId, stamp } : { pageId };
		const pause = (): Promise<boolean> => new Promise((resolve) => this.host.setTimeout(() => resolve(!this.disposed), 0));
		const svg = await inkToSvgSliced(page.strokes, marker, pause, BLOCK_SLICE_MS, () => performance.now(), frame);
		if (!svg || !held() || !(await this.host.createSvg(path, svg, pageId, notePath))) return { kind: "none" };
		this.back(pageId);
		return { kind: "restored", pageId, path };
	}

	private async makeCopy(notePath: string, from: string, editor: unknown, wanted: () => boolean): Promise<BlockCame> {
		const page = await this.host.loadPage(from, true);
		const box = page === null ? null : blockFrame(page);
		if (page === null || box === null || this.disposed) return { kind: "none" };
		let claimedId: string | undefined;
		let stopped = false;
		const claiming =
			this.host.noteId(notePath) !== null
				? undefined
				: (noteId: string): boolean => {
						if (this.disposed || !wanted()) {
							stopped = true;
							return false;
						}
						this.claimed.add(noteId);
						claimedId = noteId;
						return true;
					};
		const made = await this.host.makeBlock(notePath, { width: box.width, height: box.height }, editor, claiming, page).catch((err) => {
			if (!stopped) console.error("[handwriting] the handwriting block was not copied", err);
			return null;
		});
		if (made === null) return { kind: "none" };
		const claimed = claimedId !== undefined && noteIdOfBlock(made.pageId) === claimedId ? claimedId : undefined;
		const svgPath = made.populated ? made.svgPath : await this.host.savePage(made.pageId, copiedPage(page, made.pageId), notePath);
		if (svgPath === null) {
			this.schedule(made.pageId, made.svgPath);
			return { kind: "none" };
		}
		return { kind: "copied", from, pageId: made.pageId, svgPath, link: this.host.linkText(svgPath, notePath), ...(claimed ? { claimed } : {}) };
	}

	dropCopy(came: BlockCame & { kind: "copied" }): void {
		this.schedule(came.pageId, came.svgPath);
	}

	dispose(): void {
		this.disposed = true;
		for (const { timer } of this.leaving.values()) this.host.clearTimeout(timer);
		this.leaving.clear();
		this.trashedSvg.clear();
		this.claimed.clear();
	}
}
