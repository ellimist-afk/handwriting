import { invertedEffects } from "@codemirror/commands";
import { syntaxTree } from "@codemirror/language";
import { Prec, StateEffect, StateField, type ChangeDesc, type ChangeSet, type EditorState, type Extension, type Text, type Transaction } from "@codemirror/state";
import type { Tree } from "@lezer/common";
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { editorEditorField, editorInfoField, editorLivePreviewField, MarkdownView, Platform, setIcon } from "obsidian";
import { HIGHLIGHTER_ALPHA } from "../ink/PenStyle";
import { readSvgCopyMarker, type SvgCopyMarker } from "../ink/SvgExport";
import type { PageData } from "../model/PageData";
import { isBlockPageId } from "./BlockIdentity";
import { blockDrawnAway, ledgerAlone, type BlockOwners } from "./BlockOwnership";
export { blockHeldAway, type BlockOwners } from "./BlockOwnership";
import { blockLayout, blockSpan, paintBlockGuides, paintBlockInk, svgEmbedsIn, type BlockLayout, type BlockPane } from "./BlockEmbed";
import { blockAt, listBlock } from "./BlockHits";
import { type BlockRead, afterBlockContact, blockContactDown, beginBlockRead, finishBlockRead, blockSizeLocked, drawBlockChanges, liveBlockPage, setBlockLock } from "./BlockInkSession";
import { blockFrame } from "./BlockSvgWriter";
import type { BlockKeeper } from "./BlockKeep";
import { BlockKeepRunner, isUserEdit, keepHistory, keepWaitField, waitsAt, type KeepWait } from "./BlockKeepEditor";
import { isDraftBlock, onDraftSaved } from "./BlockMake";
import { blockLineAfterEdit, blockPlaceStart, blockStructures, placeOutside, type BlockStructure } from "./BlockPlace";
import { putOver, type BlockPlaceData } from "./BlockPlaceSave";
import { letterWidth, textColumn, type TextColumn } from "../inline/ContentOrigin";
import { inkLookKey, SCALE_EPSILON } from "../inline/InkOverlayConstants";
import { backingScale, effectiveScale } from "../inline/ZoomScale";

type LayoutBox = { width: number; height: number; madeWidth?: number; strip?: number };

function layoutBox(page: PageData): LayoutBox | null {
	const frame = blockFrame(page);
	if (frame === null) return null;
	const { madeWidth, strip } = page.blockBox ?? {};
	return { width: frame.width, height: frame.height, ...(madeWidth !== undefined ? { madeWidth } : {}), ...(strip !== undefined ? { strip } : {}) };
}

export interface BlockPlacesHost {
	read(notePath: string): { places: readonly BlockPlaceData[]; twice: readonly string[]; unplaced: readonly string[] } | undefined;
	shows(notePath: string, pageId: string): boolean | null;
	lost?(notePath: string): readonly string[];
	watch(run: (notePath: string) => void): () => void;
	listAgain?(): Promise<void>;
	set(notePath: string, place: BlockPlaceData, under?: readonly string[]): void;
	move(notePath: string, at: ReadonlyMap<string, number>): void;
	takeOut(notePath: string, pageId: string): void;
	picture(notePath: string, pageId: string): string | null;
	ownPicture(notePath: string, pageId: string): Promise<string | null>;
	remove(notePath: string, pageId: string, picturePath: string | undefined, draft: boolean): Promise<boolean>;
}

export interface BlockEmbedHost {
	keep?: BlockKeeper;
	places?: BlockPlacesHost;
	resolveSvg(link: string, sourcePath: string): string | null;
	stat(path: string): Promise<{ mtime: number; size: number } | null>;
	read(path: string): Promise<string>;
	loadBlock(pageId: string): Promise<PageData | null>;
	blockReadStamp?(pageId: string, page: PageData): string | null | undefined;
	acceptBlockRead?(pageId: string): void;
	keepWaitingBlock?(pageId: string, page: PageData, base: PageData): void | Promise<boolean>;
	blockRemoval?(pageId: string): number;
	blockReadRefused?(pageId: string): boolean;
	rowPx(view: EditorView): number;
	guideColor(view: EditorView): string;
	fontZoom?(view: EditorView): number;
	infiniteCanvas?(view: EditorView): boolean;
	penDown?(state: EditorState): boolean;
	keptScroll?(view: EditorView): number | null;
	noteFor?: (noteId: string) => string | null;
	owners?: BlockOwners;
	onPictureLost?(path: string, pageId: string): void;
	onSvgChange?(run: (path: string) => void): () => void;
	pictureSrc?(path: string): string | null;
}

function withoutQuery(src: string): string {
	const at = src.indexOf("?");
	return at < 0 ? src : src.slice(0, at);
}

export class BlockMarks {
	private readonly seen = new Map<string, { mtime: number; size: number; marker: SvgCopyMarker | null; stale?: boolean }>();
	private readonly reading = new Map<string, Promise<boolean>>();

	invalidate(path: string): void {
		const known = this.seen.get(path);
		if (known) known.stale = true;
		this.reading.delete(path);
	}

	constructor(private readonly host: Pick<BlockEmbedHost, "stat" | "read" | "onPictureLost">) {}

	peek(path: string): SvgCopyMarker | null | undefined {
		const known = this.seen.get(path);
		return known === undefined ? undefined : known.marker;
	}

	refresh(path: string): Promise<boolean> {
		const live = this.reading.get(path);
		if (live) return live;
		let run!: Promise<boolean>;
		run = (async (): Promise<boolean> => {
			const before = this.peek(path);
			const st = await this.host.stat(path).catch(() => null);
			if (this.reading.get(path) !== run) return false;
			if (st === null) {
				this.seen.delete(path);
				if (before) this.host.onPictureLost?.(path, before.pageId);
				return before !== undefined;
			}
			const known = this.seen.get(path);
			if (known && !known.stale && known.mtime === st.mtime && known.size === st.size) return false;
			const marker = readSvgCopyMarker(await this.host.read(path).catch(() => ""));
			if (this.reading.get(path) !== run) return false;
			this.seen.set(path, { mtime: st.mtime, size: st.size, marker });
			if (before && before.pageId !== marker?.pageId) this.host.onPictureLost?.(path, before.pageId);
			return before === undefined ? marker !== null : before?.pageId !== marker?.pageId || before?.stamp !== marker?.stamp;
		})().finally(() => {
			if (this.reading.get(path) === run) this.reading.delete(path);
		});
		this.reading.set(path, run);
		return run;
	}
}

interface LiveEmbed {
	retired(): boolean;
	bound(): boolean;
	marked(): Promise<boolean>;
}

type FindEmbed = (pageId: string, removal: number) => LiveEmbed | undefined;

export class BlockPages {
	static readonly STAMPS_KEPT = 4;
	private readonly pages = new Map<string, PageData | null>();
	private request = 0;
	private readonly accepted = new Map<string, number>();
	private readonly latest = new Map<string, { stamp: string | undefined; page: PageData }>();
	private readonly reading = new Map<string, {
		run: Promise<boolean>;
		readers: Set<{ readonly destroyed: boolean } | undefined>;
	}>();

	constructor(
		private readonly host: Pick<BlockEmbedHost, "loadBlock" | "blockReadStamp" | "acceptBlockRead" | "blockRemoval" | "blockReadRefused" | "keepWaitingBlock">,
		private readonly findEmbed?: FindEmbed
	) {}

	static key(pageId: string, stamp: string | undefined): string {
		return `${pageId}\n${stamp ?? ""}`;
	}

	peek(pageId: string, stamp: string | undefined): PageData | null | undefined {
		return this.pages.get(BlockPages.key(pageId, stamp));
	}

	held(pageId: string): { stamp: string | undefined; page: PageData } | undefined {
		return this.latest.get(pageId);
	}

	load(pageId: string, stamp: string | undefined, reader?: { readonly destroyed: boolean }): Promise<boolean> {
		const key = BlockPages.key(pageId, stamp);
		if (this.pages.get(key)) return Promise.resolve(false);
		const live = this.reading.get(key);
		if (live) {
			live.readers.add(reader);
			return live.run;
		}
		const removal = this.host.blockRemoval?.(pageId);
		const readers = new Set([reader]);
		const forget = (): void => {
			if (this.reading.get(key)?.readers === readers) this.reading.delete(key);
		};
		const closed = () => [...readers].every((r) => r?.destroyed);
		const idle = () => new Promise<void>((free) => afterBlockContact(pageId, free));
		const resume = async (waiting: (active?: BlockRead) => boolean): Promise<void> => {
			if (removal === undefined || !this.findEmbed) return;
			await idle();
			while (blockContactDown(pageId)) await idle();
			if (!waiting() || removal !== this.host.blockRemoval?.(pageId)) return;
			const embed = this.findEmbed(pageId, removal);
			if (!embed) return;
			const valid = await embed.marked();
			while (blockContactDown(pageId)) await idle();
			if (!waiting() || removal !== this.host.blockRemoval?.(pageId)) return;
			if (embed.retired()) return resume(waiting);
			if (!valid || !embed.bound()) return;
			const read = beginBlockRead(pageId, undefined, removal, this.host.keepWaitingBlock);
			try {
				const page = await this.host.loadBlock(pageId);
				const stamp = page && this.host.blockReadStamp?.(pageId, page);
				const current = () => !!page && typeof stamp === "string" && removal === this.host.blockRemoval?.(pageId) &&
					embed.bound() && !this.host.blockReadRefused?.(pageId) && this.host.blockReadStamp?.(pageId, page) === stamp;
				while (blockContactDown(pageId)) await idle();
				const marked = embed.bound() && await embed.marked();
				while (blockContactDown(pageId)) await idle();
				if (!waiting(read) || !marked || !embed.bound() || !page || page.pageId !== pageId || page.surface !== "block" || !current()) {
					finishBlockRead(pageId, read, this.host.blockReadRefused?.(pageId) ? null : undefined);
					if (embed.retired() && waiting()) return resume(waiting);
					return;
				}
				finishBlockRead(pageId, read, page, () => this.host.acceptBlockRead?.(pageId), { removal, current, closed: false });
			} catch (err) {
				finishBlockRead(pageId, read, null);
				throw err;
			}
		};
		const run = (async () => {
			await idle();
			while (blockContactDown(pageId)) await idle();
			if (closed() || removal !== this.host.blockRemoval?.(pageId)) return false;
			const before = this.latest.get(pageId);
			const request = ++this.request;
			const read = beginBlockRead(pageId, before?.page, removal, this.host.keepWaitingBlock, closed);
			let page: PageData | null;
			try {
				page = await this.host.loadBlock(pageId);
			} catch {
				page = null;
			}
			while (blockContactDown(pageId)) await idle();
			const actual = page && this.host.blockReadStamp?.(pageId, page);
			const removed = removal !== this.host.blockRemoval?.(pageId);
			const refused = this.host.blockReadRefused?.(pageId);
			const staleMiss = !page && !refused && (this.accepted.get(pageId) ?? 0) > request;
			const current = () => !!page && removal !== undefined && removal === this.host.blockRemoval?.(pageId) &&
				!this.host.blockReadRefused?.(pageId) && typeof actual === "string" &&
				this.host.blockReadStamp?.(pageId, page) === actual;
			if (closed() && page && !removed && !refused) {
				finishBlockRead(pageId, read, page, () => this.host.acceptBlockRead?.(pageId), { removal, current, closed: true, resume });
				return false;
			}
			if (closed() || removed || (page && this.host.blockReadStamp && !current()) || staleMiss) {
				const hold = refused || ((removed || !page) && !staleMiss && before === this.latest.get(pageId));
				finishBlockRead(pageId, read, hold ? null : undefined, undefined, { removal, current, closed: true, resume });
				return false;
			}
			if (!finishBlockRead(pageId, read, page, () => {
				if (current()) this.host.acceptBlockRead?.(pageId);
			}, { removal, current, closed: false, resume })) return false;
			if (!page && !this.latest.has(pageId)) return false;
			if (page && actual && stamp && /^\d+:\d+:\d+$/.test(stamp) && actual !== stamp) {
				this.latest.set(pageId, { stamp: actual, page });
				this.accepted.set(pageId, Math.max(this.accepted.get(pageId) ?? 0, request));
				return before?.stamp !== actual;
			}
			if (!page && this.pages.has(key)) return false;
			this.pages.set(key, page);
			if (page) {
				this.latest.set(pageId, { stamp, page });
				this.accepted.set(pageId, request);
			}
			const stamps = [...this.pages.keys()].filter((k) => k.startsWith(pageId + "\n"));
			while (stamps.length > BlockPages.STAMPS_KEPT) this.pages.delete(stamps.shift()!);
			return true;
		})().finally(forget);
		this.reading.set(key, { run, readers });
		return run;
	}
}

const OBSIDIANS_OWN = new Set([
	"inline-code",
	"hmd-codeblock",
	"hmd-indented-code",
	"hmd-frontmatter",
	"math",
	"quote",
	"HyperMD-codeblock",
	"HyperMD-callout",
	"HyperMD-quote",
	"HyperMD-math",
]);

export function inObsidiansOwnText(tree: Tree, from: number, to: number): boolean {
	if (tree.length < to) return true;
	let own = false;
	tree.iterate({
		from,
		to,
		enter: (node) => {
			if (own) return false;
			if (node.from >= to || node.to <= from) return;
			if (node.type.name.split("_").some((c) => OBSIDIANS_OWN.has(c) || c.startsWith("HyperMD-table") || c.includes("comment"))) own = true;
		},
	});
	return own;
}

export interface BlockEmbedAt {
	from: number;
	to: number;
	path: string;
	pageId: string;
	stamp: string | undefined;
	page: PageData;
}

export function blockEmbedsIn(
	doc: Text,
	ranges: readonly { from: number; to: number }[],
	sourcePath: string,
	resolve: (link: string, sourcePath: string) => string | null,
	peek: (path: string) => SvgCopyMarker | null | undefined,
	pageOf: (pageId: string, stamp: string | undefined) => PageData | null | undefined,
	selection: readonly { from: number; to: number }[],
	unread: Set<string> = new Set(),
	unloaded: Map<string, { pageId: string; stamp: string | undefined }> = new Map(),
	obsidiansOwn: (from: number, to: number) => boolean = () => false,
	held: (pageId: string) => { stamp: string | undefined; page: PageData } | undefined = () => undefined,
	foreign: (pageId: string) => boolean = () => false
): BlockEmbedAt[] {
	const out: BlockEmbedAt[] = [];
	for (const r of ranges) {
		for (const e of svgEmbedsIn(doc.sliceString(r.from, r.to), r.from)) {
			if (obsidiansOwn(e.from, e.to)) continue;
			const path = resolve(e.link, sourcePath);
			if (path === null) continue;
			const marker = peek(path);
			if (marker === undefined) unread.add(path);
			if (!marker || !isBlockPageId(marker.pageId)) continue;
			if (foreign(marker.pageId)) continue;
			let page = pageOf(marker.pageId, marker.stamp);
			let stamp = marker.stamp;
			if (page == null) unloaded.set(BlockPages.key(marker.pageId, marker.stamp), { pageId: marker.pageId, stamp: marker.stamp });
			if (page === undefined) {
				const last = held(marker.pageId);
				if (last) {
					page = last.page;
					stamp = last.stamp;
				}
			}
			if (!page || blockFrame(page) === null) continue;
			if (selection.some((s) => s.from <= e.to && s.to >= e.from)) continue;
			out.push({ from: e.from, to: e.to, path, pageId: marker.pageId, stamp, page });
		}
	}
	return out;
}

const unwatch = new WeakMap<HTMLElement, () => void>();

const unlist = new WeakMap<HTMLElement, () => void>();

const undraw = new WeakMap<HTMLElement, () => void>();

const shown = new WeakMap<HTMLElement, { pageId: string; sourcePath?: string; picturePath?: string; placed: boolean; redraw(page: PageData): boolean }>();

const lastSeen = new WeakMap<object, { width: number; rowPx: number; fontZoom: number; pane: BlockPane; pitch: number; file: unknown }>();

export function linesSeen(view: EditorView): { readonly width: number; readonly rowPx: number; readonly pitch: number } | null {
	const pane = view.state.field(editorInfoField, false), seen = pane && lastSeen.get(pane);
	return seen?.file && seen.file === pane?.file ? seen : null;
}

const fileIn = (view: EditorView): unknown => (view as { state?: EditorState }).state?.field?.(editorInfoField, false)?.file;

const MAX_MOBILE_CANVAS_PX = 16_000_000;

function fittedRatio(ratio: number, w: number, h: number): number {
	if (!Platform.isMobileApp || w * ratio * h * ratio <= MAX_MOBILE_CANVAS_PX) return ratio;
	const half = (w + h) / 2;
	return (Math.sqrt(half * half + 4 * w * h * (MAX_MOBILE_CANVAS_PX - 0.25)) - half) / (2 * w * h);
}

const LAID_OUT_PX = 0.1;
const FLOORED_PX = 1.1;

function windowOf(view: EditorView): Window & { ResizeObserver?: typeof ResizeObserver; MutationObserver?: typeof MutationObserver } {
	return (view as { dom?: HTMLElement }).dom?.ownerDocument?.defaultView ?? window;
}

function scrollerOf(view: EditorView): HTMLElement | null {
	const s = (view as { scrollDOM?: HTMLElement }).scrollDOM;
	return s && typeof s.getBoundingClientRect === "function" ? s : null;
}

function scaleOnScreen(el: HTMLElement, r: DOMRect): number {
	return el.clientWidth > 0 && r.width > 0 && Math.abs(r.width - el.clientWidth) >= 1 ? r.width / el.clientWidth : 1;
}

function pannedBy(s: HTMLElement): number {
	const sizer = "querySelector" in s ? s.querySelector<HTMLElement>(".cm-sizer") : null;
	const x = Number.parseFloat(/^translate\(([^,]+)px/.exec(sizer?.style?.transform ?? "")?.[1] ?? "");
	return Number.isFinite(x) ? x : 0;
}

export function paneAround(view: EditorView, wrap: HTMLElement, left?: number): { room: number; margin: number } {
	const s = scrollerOf(view);
	if (s === null || typeof wrap.getBoundingClientRect !== "function") return { room: Number.NaN, margin: Number.NaN };
	const sr = s.getBoundingClientRect();
	const wr = wrap.getBoundingClientRect();
	const scale = scaleOnScreen(wrap, wr);
	const at = ((left ?? wr.left) - sr.left) / scale - (s.clientLeft || 0) + (s.scrollLeft || 0) - pannedBy(s);
	return { room: Math.floor(s.clientWidth - at), margin: at };
}

export function extentAround(view: EditorView, wrap: HTMLElement, left?: number): number {
	const s = scrollerOf(view);
	if (s === null || !("querySelector" in s) || typeof wrap.getBoundingClientRect !== "function") return Number.NaN;
	const spacer = s.querySelector(".handwriting-surface-extent");
	if (spacer === null) return Number.NaN;
	const wr = wrap.getBoundingClientRect();
	return Math.floor((spacer.getBoundingClientRect().right - (left ?? wr.left)) / scaleOnScreen(wrap, wr));
}

function columnIn(view: EditorView): TextColumn | null {
	const content = (view as { contentDOM?: HTMLElement }).contentDOM;
	return content ? textColumn(content) : null;
}

type PlaceKeeper = "none" | { owner: "editor" | "scroll"; top: number; max: number };

function placeKeeper(view: EditorView, wrap: HTMLElement): PlaceKeeper {
	const s = scrollerOf(view);
	if (s === null || typeof wrap.getBoundingClientRect !== "function") return "none";
	const sr = s.getBoundingClientRect();
	const wr = wrap.getBoundingClientRect();
	const scale = wrap.clientWidth > 0 && wr.width > 0 ? wr.width / wrap.clientWidth : 1;
	if (Math.abs(scale - 1) > 0.01) return "none";
	if (!(wr.bottom <= sr.top + sr.height / 2)) return "none";
	const top = s.scrollTop;
	const max = Math.max(0, s.scrollHeight - s.clientHeight);
	const scroll = { owner: "scroll" as const, top, max };
	const editor = { owner: "editor" as const, top, max };
	const asks = view as { lineBlockAtHeight?: unknown; posAtDOM?: unknown };
	if (typeof asks.lineBlockAtHeight !== "function" || typeof asks.posAtDOM !== "function") return scroll;
	try {
		const anchorTop = top * (view.scaleY || 1);
		if (anchorTop + 8 > view.lineBlockAt(view.state.doc.length).bottom) return "none";
		if (top > Math.max(1, max - 4)) return editor;
		const at = view.lineBlockAtHeight(anchorTop + 8);
		const first = view.viewportLineBlocks[0];
		const anchor = at.from >= view.viewport.from || first === undefined || first.top - anchorTop > 200 ? at : first;
		return view.posAtDOM(wrap) < anchor.from ? editor : scroll;
	} catch {
		return scroll;
	}
}

const placeOwed = new WeakMap<EditorView, { by: number; editor: number }>();

function keepPlace(view: EditorView, keeper: PlaceKeeper, change: number): void {
	if (keeper === "none" || change === 0) return;
	let owed = placeOwed.get(view);
	if (owed === undefined) {
		const debt = { by: 0, editor: 0 };
		owed = debt;
		placeOwed.set(view, debt);
		view.requestMeasure({ key: debt, read: () => null, write: () => undefined });
		queueMicrotask(() => {
			if (placeOwed.get(view) === debt) placeOwed.delete(view);
			const s = scrollerOf(view);
			if (s === null || debt.by === 0) return;
			const observed = s.scrollTop;
			let by = debt.by;
			if (by < 0) {
				const max = Math.max(0, s.scrollHeight - s.clientHeight);
				const afterEditor = keeper.top + debt.editor;
				if (max < keeper.max && afterEditor > max && Math.abs(observed - max) <= 1) {
					by = Math.max(0, Math.min(max, afterEditor + by)) - observed;
				}
			}
			if (by !== 0) s.scrollTop += by;
		});
	}
	if (keeper.owner === "scroll") owed.by += change;
	else owed.editor += change;
}

export function takeBlockPress(e: MouseEvent, view?: EditorView): boolean {
	const target = e.target as { closest?: (s: string) => unknown } | null;
	if (!target || typeof target.closest !== "function" || !target.closest(".handwriting-block")) return false;
	if (view !== undefined && blockAt(view, e.clientX, e.clientY) === null) return false;
	e.preventDefault();
	return true;
}

export class BlockInkWidget extends WidgetType {
	readonly counted: number;

	constructor(
		readonly pageId: string,
		readonly stamp: string | undefined,
		private readonly page: PageData,
		private readonly host: BlockEmbedHost,
		private readonly pane?: object,
		private readonly sourcePath?: string,
		private readonly picturePath?: string,
		readonly placed = false,
		private readonly told?: number
	) {
		super();
		this.counted = placed ? this.drawnHeight : -1;
	}

	eq(other: BlockInkWidget): boolean {
		return other.picturePath === this.picturePath && other.sourcePath === this.sourcePath && other.pageId === this.pageId && other.stamp === this.stamp && other.placed === this.placed && other.told === this.told && other.counted === this.counted;
	}

	private pageNow(): PageData {
		return liveBlockPage(this.pageId) ?? this.page;
	}

	get estimatedHeight(): number {
		return this.drawnHeight * ((this.pane as { editor?: { cm?: EditorView } } | undefined)?.editor?.cm?.scaleY ?? 1);
	}

	get drawnHeight(): number {
		const seen = lastSeen.get(this.pane ?? this.host);
		const frame = layoutBox(this.pageNow());
		if (!seen || frame === null) return -1;
		return blockLayout(frame, seen.width, seen.rowPx, seen.fontZoom, seen.pane)?.cssHeight ?? -1;
	}

	updateDOM(dom: HTMLElement, _view: EditorView): boolean {
		const was = shown.get(dom);
		const page = this.pageNow();
		if (!was || was.picturePath !== this.picturePath || was.sourcePath !== this.sourcePath || was.pageId !== this.pageId || was.placed !== this.placed || blockFrame(page) === null) return false;
		const est = this.drawnHeight;
		if (est > 0) dom.style.height = `${est}px`;
		return was.redraw(page);
	}

	toDOM(view: EditorView): HTMLElement {
		const wrap = createDiv({ cls: "handwriting-block" });
		wrap.setCssStyles({ position: "relative", width: "100%" });
		const layer = (): HTMLCanvasElement => {
			const c = wrap.createEl("canvas");
			c.setCssStyles({ position: "absolute", left: "0", top: "0", pointerEvents: "none" });
			return c;
		};
		const guides = layer();
		const highlight = layer();
		highlight.style.opacity = String(HIGHLIGHTER_ALPHA);
		const pen = layer();
		let wet: HTMLCanvasElement | null = null;
		let page = this.pageNow();
		let frame = layoutBox(page);
		if (frame === null) return wrap;
		const host = this.host;
		if (this.placed && !lastSeen.has(this.pane ?? host)) seePane(view, host, this.pane);
		const est = this.drawnHeight;
		if (est > 0) wrap.style.height = `${est}px`;
		const placed = this.placed;
		const pane = this.pane;
		const pageId = this.pageId;
		const win = windowOf(view);
		let drawn = "";
		let current: BlockLayout | null = null;
		type Measured = { width: number; rowPx: number; color: string; fontZoom: number; pane: BlockPane; edge: number; keeper: PlaceKeeper; scale: number; start: string | null; line: Element | null; text: number; pitch: number; file: unknown };
		let measured: Measured | null = null;
		let shift = 0;
		let added = 0;
		let given: { width: number; start: string } | null = null;
		let contact = false;
		let wetWidth = 0;
		let spanEdge = Number.NaN;
		const cover = (): void => {
			const layout = current;
			if (layout === null || measured === null) return;
			const { width, start } = measured;
			const edge = contact && spanEdge > measured.edge ? spanEdge : measured.edge;
			const draws = contact ? Math.max(layout.cssWidth, wetWidth) : layout.cssWidth;
			const limit = layout.left + edge;
			const reach = Math.max(layout.left + width, Number.isFinite(limit) ? Math.min(draws, limit) : draws);
			const more = reach - width;
			const same = start === null ? given === null : given !== null && given.width === width && given.start === start;
			if (layout.left === shift && more === added && same) return;
			shift = layout.left;
			added = more;
			const moved = shift !== 0 || added !== 0;
			wrap.style.left = moved ? `${-shift}px` : "";
			wrap.style.right = moved ? `${shift - added}px` : "";
			wrap.style.width = start !== null ? `${width + added}px` : added > 0 ? `calc(100% + ${added}px)` : "100%";
			if (same) return;
			given = start === null ? null : { width, start };
			wrap.classList.toggle("is-in-text-column", start !== null);
			wrap.style.maxWidth = start === null ? "" : "none";
			if (start === null) {
				wrap.style.removeProperty("--handwriting-block-start");
				wrap.style.removeProperty("--handwriting-block-end");
			} else {
				wrap.style.setProperty("--handwriting-block-start", start);
				wrap.style.setProperty("--handwriting-block-end", `calc(100% - ${width}px - ${start})`);
			}
		};
		let shownScale = 1;
		let wetBacking = 1;
		let flatPane: { room: number; margin: number } | null = null;
		let flatStart: string | null = null;
		const sized = (c: HTMLCanvasElement, layout: BlockLayout, backing: number): void => {
			c.width = Math.round(layout.cssWidth * backing);
			c.height = Math.round(layout.cssHeight * backing);
			c.style.width = `${layout.cssWidth}px`;
			c.style.height = `${layout.cssHeight}px`;
		};
		const extentOnly = (a: Measured, b: Measured): boolean =>
			Object.is(a.width, b.width) &&
			Object.is(a.rowPx, b.rowPx) &&
			a.color === b.color &&
			Object.is(a.fontZoom, b.fontZoom) &&
			Object.is(a.scale, b.scale) &&
			a.start === b.start &&
			Object.is(a.pane.room, b.pane.room) &&
			Object.is(a.pane.margin, b.pane.margin) &&
			a.pane.infinite === b.pane.infinite;
		const near = (a = Number.NaN, b = Number.NaN, by = LAID_OUT_PX): boolean => Object.is(a, b) || Math.abs(a - b) < by;
		const samePane = (a: Measured, b: Measured): boolean =>
			near(a.text, b.text) &&
			near(a.pane.margin, b.pane.margin) &&
			near(a.pane.room, b.pane.room, FLOORED_PX) &&
			near(a.edge, b.edge, FLOORED_PX) &&
			near(a.scale, b.scale, b.scale * SCALE_EPSILON) &&
			a.pane.infinite === b.pane.infinite &&
			a.start === b.start &&
			Object.is(a.rowPx, b.rowPx) &&
			Object.is(a.fontZoom, b.fontZoom);
		let settled = false;
		const capNow = (): number | null => {
			if (current === null || measured === null) return null;
			return blockSpan(current, measured.width, { room: measured.pane.room, infinite: host.infiniteCanvas?.(view) ?? false }).cap;
		};
		const lockButton = typeof wrap.addEventListener === "function" ? wrap.createEl("button", { cls: "handwriting-block-lock", attr: { type: "button" } }) : null;
		let lockShown: boolean | null = null;
		const showLock = (): void => {
			if (lockButton === null) return;
			const on = blockSizeLocked(pageId, page);
			if (on === lockShown) return;
			lockShown = on;
			setIcon(lockButton, on ? "lock" : "lock-open");
			lockButton.classList.toggle("is-locked", on);
			lockButton.setAttribute("aria-pressed", String(on));
		};
		const binButton = placed && lockButton !== null ? wrap.createEl("button", { cls: "handwriting-block-bin", attr: { type: "button" } }) : null;
		if (binButton !== null) setIcon(binButton, "trash-2");
		const placeLock = (): void => {
			const layout = current;
			if (lockButton === null || layout === null || measured === null) return;
			const on = measured.pane.infinite;
			const { edge } = blockSpan(layout, measured.width, { room: measured.pane.room, infinite: on, scrollLeft: on ? (scrollerOf(view)?.scrollLeft ?? 0) : 0 });
			const right = Math.min(layout.cssWidth, layout.left + edge);
			const left = Math.max(binButton === null ? 0 : 36, right - 36);
			lockButton.style.left = `${left}px`;
			if (binButton !== null) binButton.style.left = `${left - 36}px`;
		};
		let pressedAt = Number.NEGATIVE_INFINITY;
		const pressLock = (): void => {
			const f = measured?.fontZoom ?? 1;
			const rows = current === null ? undefined : current.rowPx / (Number.isFinite(f) && f > 0 ? f : 1);
			setBlockLock(pageId, "toggle", liveBlockPage(pageId) ?? page, rows, capNow, this.sourcePath);
		};
		if (lockButton !== null) {
			showLock();
			lockButton.addEventListener("click", (e) => {
				e.preventDefault();
				e.stopPropagation();
				if (performance.now() - pressedAt < 700) return;
				pressLock();
			});
		}
		let binPressedAt = Number.NEGATIVE_INFINITY;
		let binAsking = false;
		const sourcePath = this.sourcePath;
		const picturePath = this.picturePath;
		const pressBin = (): void => {
			const places = host.places;
			if (places === undefined || sourcePath === undefined || binAsking) return;
			binAsking = true;
			const draft = isDraftBlock(pageId);
			places
				.remove(sourcePath, pageId, picturePath, draft)
				.then((removed) => {
					if (!removed) return;
					binned.add(pageId);
					if ((view as { state?: unknown }).state !== undefined) view.dispatch({ effects: removePlaced.of(pageId) });
				})
				.catch((err: unknown) => console.error("[handwriting] the handwriting block could not be removed", err))
				.finally(() => {
					binAsking = false;
				});
		};
		if (binButton !== null) {
			binButton.addEventListener("click", (e) => {
				e.preventDefault();
				e.stopPropagation();
				if (performance.now() - binPressedAt < 700) return;
				pressBin();
			});
		}
		const touchRect = (button: HTMLElement) => (): { left: number; top: number; right: number; bottom: number } | null => {
			if (current === null || !button.isConnected) return null;
			const r = button.getBoundingClientRect();
			const pad = (r.right - r.left) / 8;
			return r.right > r.left ? { left: r.left - pad, top: r.top - pad, right: r.right + pad, bottom: r.bottom + pad } : null;
		};
		let owed = false;
		const paint = (m: Measured, pass = false): void => {
			if (measured !== null && m !== measured && blockContactDown(pageId)) {
				if (extentOnly(m, measured)) {
					measured = { ...measured, edge: m.edge };
					cover();
				} else if (!owed) {
					owed = true;
					afterBlockContact(pageId, () => {
						owed = false;
						if (wrap.isConnected) measure();
					});
				}
				return;
			}
			if (m !== measured) {
				const same = measured !== null && samePane(m, measured);
				if (same && settled) m = { ...measured!, color: m.color, line: m.line, keeper: m.keeper, pitch: m.pitch };
				settled = same;
			}
			const { width, rowPx, color, fontZoom, pane: room, pitch, file } = m;
			if (frame === null) return;
			const layout = blockLayout(frame, width, rowPx, fontZoom, room);
			if (layout === null) return;
			const switched = pass && measured !== null && room.infinite !== measured.pane.infinite;
			current = layout;
			measured = m;
			if (pane) lastSeen.set(pane, { width, rowPx, fontZoom, pane: room, pitch, file });
			lastSeen.set(host, { width, rowPx, fontZoom, pane: room, pitch, file });
			cover();
			placeLock();
			const dpr = win.devicePixelRatio || 1;
			if (Math.abs(m.scale - shownScale) > shownScale * SCALE_EPSILON) shownScale = Math.abs(m.scale - 1) <= SCALE_EPSILON ? 1 : m.scale;
			const asNote = backingScale(dpr, shownScale, layout.cssWidth, layout.cssHeight, Platform.isMobileApp);
			const backing = Math.max(asNote, fittedRatio(dpr * Math.min(shownScale, 1), layout.cssWidth, layout.cssHeight));
			const key = `${layout.cssWidth} ${layout.rowPx} ${layout.cam.zoom} ${color} ${dpr} ${backing} ${inkLookKey()} ${layout.left}`;
			if (key === drawn) return;
			drawn = key;
			const was = parseFloat(wrap.style.height);
			wrap.style.height = `${layout.cssHeight}px`;
			if (switched && Number.isFinite(was)) keepPlace(view, m.keeper, layout.cssHeight - was);
			if (placed && was !== layout.cssHeight) {
				view.requestMeasure({ key: wrap, read: () => null });
				const height = layout.cssHeight;
				queueMicrotask(() => {
					if (!wrap.isConnected || (view as { state?: unknown }).state === undefined || parseFloat(wrap.style.height) !== height) return;
					view.dispatch({ effects: placedSized.of({ pageId, height }) });
				});
			}
			const ctxOf = (c: HTMLCanvasElement): CanvasRenderingContext2D | null => {
				sized(c, layout, backing);
				const ctx = c.getContext("2d");
				ctx?.setTransform(backing, 0, 0, backing, 0, 0);
				return ctx;
			};
			const g = ctxOf(guides);
			const h = ctxOf(highlight);
			const p = ctxOf(pen);
			if (!g || !h || !p) return;
			paintBlockGuides(g, layout, color);
			paintBlockInk(h, p, page.strokes, layout, backing, dpr);
		};
		const read = (pass = false): Measured => {
			const column = columnIn(view);
			const around = paneAround(view, wrap, column?.left);
			const r = typeof wrap.getBoundingClientRect === "function" ? wrap.getBoundingClientRect() : null;
			const laid = typeof win.getComputedStyle === "function" ? parseFloat(win.getComputedStyle(wrap).width) : Number.NaN;
			const exact = Math.abs(laid - wrap.clientWidth) < 1;
			const layoutWidth = exact ? laid : wrap.clientWidth;
			const flat = r === null || Math.abs(r.width - layoutWidth) <= (exact ? layoutWidth * SCALE_EPSILON : 1);
			const scale = flat ? 1 : effectiveScale({ visualWidth: r.width, layoutWidth });
			const live = column === null ? { room: around.room - shift, margin: around.margin + shift } : around;
			let start: string | null = null;
			if (column !== null) {
				start = column.centred || !flat ? `calc(50% - ${column.width / 2}px)` : `${column.start}px`;
				if (flat) flatStart = start;
				else start = flatStart ?? start;
			}
			if (flat && wrap.clientWidth > 0) flatPane = live;
			const seen = lastSeen.get(pane ?? host)?.pane;
			const { room, margin } = flat ? live : (flatPane ?? (seen ? { room: seen.room, margin: seen.margin ?? live.margin } : live));
			const infinite = host.infiniteCanvas?.(view) ?? false;
			const extent = infinite ? extentAround(view, wrap, column?.left) - (column === null ? shift : 0) : Number.NaN;
			return {
				width: column === null ? wrap.clientWidth - added : column.width,
				rowPx: host.rowPx(view),
				color: host.guideColor(view),
				fontZoom: host.fontZoom?.(view) ?? 1,
				pane: { room, margin, infinite },
				edge: extent > room ? extent : room,
				keeper: pass && measured !== null && infinite !== measured.pane.infinite ? placeKeeper(view, wrap) : "none",
				scale,
				start,
				line: column?.line ?? null,
				text: column === null ? layoutWidth - added : column.width,
				pitch: letterWidth(view.contentDOM),
				file: fileIn(view),
			};
		};
		let followLine: (line: Element | null) => void = () => {};
		const measure = (): void =>
			view.requestMeasure({
				read: () => read(true),
				write: (m) => {
					followLine(m.line);
					paint(m, true);
				},
			});
		measure();
		let pendingFrame: LayoutBox | null = null;
		const redraw = (next: PageData, now: boolean): boolean => {
			const nextFrame = layoutBox(next);
			if (nextFrame === null) return false;
			page = next;
			showLock();
			if (measured !== null && blockContactDown(pageId)) {
				if (pendingFrame === null) {
					afterBlockContact(pageId, () => {
						frame = layoutBox(page) ?? pendingFrame;
						pendingFrame = null;
						drawn = "";
						if (wrap.isConnected && measured !== null) paint(measured);
					});
				}
				pendingFrame = nextFrame;
			} else {
				frame = nextFrame;
			}
			drawn = "";
			if ((now || pendingFrame !== null) && measured !== null) paint(measured);
			else measure();
			return true;
		};
		shown.set(wrap, { pageId: this.pageId, sourcePath: this.sourcePath, picturePath: this.picturePath, placed, redraw: (next) => redraw(next, false) });
		undraw.set(wrap, drawBlockChanges(this.pageId, (next) => void redraw(next, true)));
		const unlistBlock = (
			listBlock(view, {
				sourcePath: this.sourcePath,
				picturePath: this.picturePath,
				wrap,
				pageId,
				layout: () => current,
				measure,
				layOut: () => {
					const m = read();
					return () => paint(m);
				},
				...(lockButton === null
					? {}
					: {
							lock: {
								rect: touchRect(lockButton),
								press: () => {
									pressedAt = performance.now();
									pressLock();
								},
								took: () => void (pressedAt = performance.now()),
							},
						}),
				pen: {
					page: () => liveBlockPage(pageId) ?? page,
					fontZoom: () => measured?.fontZoom ?? 1,
					dpr: () => win.devicePixelRatio || 1,
					wetBacking: () => wetBacking,
					span: () => {
						if (current === null || measured === null) return null;
						const on = host.infiniteCanvas?.(view) ?? false;
						if (on !== measured.pane.infinite) paint(read());
						if (current === null || measured === null) return null;
						const { cap, reach, edge } = blockSpan(current, measured.width, { room: measured.pane.room, infinite: on, scrollLeft: scrollerOf(view)?.scrollLeft ?? 0 });
						spanEdge = edge;
						return { cap, reach };
					},
					cap: capNow,
					wet: (reach?: number) => {
						if (current === null) return null;
						if (wet === null) wet = layer();
						const wide = reach !== undefined && Number.isFinite(reach) && reach > 0 ? reach : current.reach;
						wetBacking = fittedRatio(win.devicePixelRatio || 1, wide, current.cssHeight);
						sized(wet, { ...current, cssWidth: wide }, wetBacking);
						contact = true;
						wetWidth = wide;
						cover();
						return wet;
					},
					dry: () => {
						contact = false;
						spanEdge = Number.NaN;
						cover();
					},
				},
			})
		);
		const unlistBin =
			binButton === null
				? null
				: listBlock(view, {
						sourcePath: this.sourcePath,
						picturePath: this.picturePath,
						wrap,
						pageId,
						layout: () => current,
						lock: {
							rect: touchRect(binButton),
							press: () => {
								binPressedAt = performance.now();
								pressBin();
							},
							took: () => void (binPressedAt = performance.now()),
						},
					});
		unlist.set(wrap, () => {
			unlistBlock();
			unlistBin?.();
		});
		const Observer = win.ResizeObserver ?? (typeof ResizeObserver !== "undefined" ? ResizeObserver : undefined);
		const scroller = scrollerOf(view);
		const stops: Array<() => void> = [];
		if (Observer !== undefined) {
			const watch = new Observer(() => measure());
			watch.observe(wrap);
			if (scroller !== null) watch.observe(scroller);
			let followed: Element | null = null;
			followLine = (line) => {
				if (line === followed) return;
				if (followed !== null) watch.unobserve(followed);
				if (line !== null) watch.observe(line);
				followed = line;
			};
			stops.push(() => {
				followLine = () => {};
				watch.disconnect();
			});
		}
		const Mutations = win.MutationObserver ?? (typeof MutationObserver !== "undefined" ? MutationObserver : undefined);
		if (Mutations !== undefined && scroller !== null && "querySelector" in scroller) {
			const followSpacer = (moves: MutationObserver): void => {
				const spacer = scroller.querySelector(".handwriting-surface-extent");
				if (spacer !== null) moves.observe(spacer, { attributes: true, attributeFilter: ["style"] });
			};
			const moves = new Mutations(() => {
				followSpacer(moves);
				measure();
			});
			moves.observe(scroller, { childList: true });
			followSpacer(moves);
			stops.push(() => moves.disconnect());
		}
		if (lockButton !== null && scroller !== null && typeof scroller.addEventListener === "function") {
			const follow = (): void => placeLock();
			scroller.addEventListener("scroll", follow, { passive: true });
			stops.push(() => scroller.removeEventListener("scroll", follow));
		}
		if (stops.length > 0) unwatch.set(wrap, () => { for (const stop of stops) stop(); });
		return wrap;
	}

	destroy(dom: HTMLElement): void {
		unwatch.get(dom)?.();
		unwatch.delete(dom);
		unlist.get(dom)?.();
		unlist.delete(dom);
		undraw.get(dom)?.();
		undraw.delete(dom);
	}

	ignoreEvent(): boolean {
		return false;
	}
}

const looked = StateEffect.define<null>();

export interface PlacedBlock {
	pageId: string;
	from: number;
	line?: number;
	page?: PageData;
	draft?: boolean;
	draftId?: string;
}

export const placeDraft = StateEffect.define<{ pageId: string; from: number; page: PageData; draft: boolean; under?: readonly string[] }>({
	map: (value, changes) => ({ ...value, from: changes.mapPos(value.from, -1) }),
});
export const dropPlaced = StateEffect.define<string>();
export const removePlaced = StateEffect.define<string>();
const draftMade = StateEffect.define<{ draftId: string; pageId: string; page: PageData }>();
const placesRead = StateEffect.define<null>();
const placedSized = StateEffect.define<{ pageId: string; height: number }>();

function placeAfterOther(pos: number, changes: ChangeDesc): number {
	const held = Math.min(pos, changes.length);
	return changes.mapPos(held, -1) + pos - held;
}

const placeBack = StateEffect.define<{ pageId: string; from: number; line?: number }>({
	map: ({ pageId, from, line }, changes) => ({ pageId, from: placeAfterOther(from, changes), ...(line === undefined ? {} : { line: placeAfterOther(line, changes) }) }),
});

const binned = new Set<string>();

function seePane(view: EditorView, host: BlockEmbedHost, pane?: object): void {
	try {
		const content = (view as { contentDOM?: HTMLElement }).contentDOM;
		if (!content || typeof getComputedStyle !== "function") return;
		const style = getComputedStyle(content);
		const padLeft = Number.parseFloat(style.paddingLeft) || 0;
		const column = columnIn(view);
		const width = column?.width ?? content.clientWidth - padLeft - (Number.parseFloat(style.paddingRight) || 0);
		const around = paneAround(view, content, column?.left);
		const inset = column === null ? padLeft : 0;
		const room = { room: around.room - inset, margin: around.margin + inset, infinite: host.infiniteCanvas?.(view) ?? false };
		if (width > 0) lastSeen.set(pane ?? host, { width, rowPx: host.rowPx(view), fontZoom: host.fontZoom?.(view) ?? 1, pane: room, pitch: letterWidth(content), file: fileIn(view) });
	} catch {
		/* empty */
	}
}

export function lookAgainOnOwners(owners: BlockOwners, dispatch: (spec: { effects: StateEffect<null> }) => void): () => void {
	let asked = false;
	let stopped = false;
	const stop = owners.onChange(() => {
		if (asked || stopped) return;
		asked = true;
		queueMicrotask(() => {
			asked = false;
			if (!stopped) dispatch({ effects: looked.of(null) });
		});
	});
	return () => {
		stopped = true;
		stop();
	};
}

export interface EmbedRange {
	from: number;
	to: number;
}

export interface HeldBlocks {
	embeds: readonly EmbedRange[];
	placed: readonly PlacedBlock[];
	sized: ReadonlyMap<string, number>;
	blocks: DecorationSet;
}

export interface BlockReads {
	peek(path: string): SvgCopyMarker | null | undefined;
	pageOf(pageId: string, stamp: string | undefined): PageData | null | undefined;
	held?(pageId: string): { stamp: string | undefined; page: PageData } | undefined;
}

export function aloneOnItsLine(doc: Text, from: number, to: number): boolean {
	const line = doc.lineAt(from);
	return to <= line.to && /^[ \t]*$/.test(doc.sliceString(line.from, from)) && /^[ \t]*$/.test(doc.sliceString(to, line.to));
}

function embedsIn(doc: Text, from: number, to: number): EmbedRange[] {
	return svgEmbedsIn(doc.sliceString(from, to), from).map((e) => ({ from: e.from, to: e.to }));
}

function embedsAfter(embeds: readonly EmbedRange[], changes: ChangeSet, doc: Text): EmbedRange[] {
	const touched: EmbedRange[] = [];
	changes.iterChangedRanges((_fromA, _toA, fromB, toB) => {
		const from = doc.lineAt(fromB).from;
		const to = doc.lineAt(toB).to;
		const prev = touched[touched.length - 1];
		if (prev && from <= prev.to) prev.to = Math.max(prev.to, to);
		else touched.push({ from, to });
	});
	const out: EmbedRange[] = [];
	for (const e of embeds) {
		const from = changes.mapPos(e.from, 1);
		const to = changes.mapPos(e.to, -1);
		if (!touched.some((t) => from <= t.to && to >= t.from)) out.push({ from, to });
	}
	for (const t of touched) out.push(...embedsIn(doc, t.from, t.to));
	return out.sort((a, b) => a.from - b.from);
}

function blocksIn(
	state: EditorState,
	embeds: readonly EmbedRange[],
	host: BlockEmbedHost,
	reads: BlockReads,
	unread?: Set<string>,
	unloaded?: Map<string, { pageId: string; stamp: string | undefined }>,
	waits?: StateField<readonly KeepWait[]>
): BlockEmbedAt[] {
	const sourcePath = state.field(editorInfoField, false)?.file?.path;
	if (!sourcePath || state.field(editorLivePreviewField, false) !== true) return [];
	const doc = state.doc;
	const tree = syntaxTree(state);
	const waiting = waits === undefined ? undefined : state.field(waits, false);
	return blockEmbedsIn(
		doc,
		embeds,
		sourcePath,
		(link, from) => host.resolveSvg(link, from),
		(path) => reads.peek(path),
		(pageId, stamp) => reads.pageOf(pageId, stamp),
		state.selection.ranges,
		unread,
		unloaded,
		(from, to) => !aloneOnItsLine(doc, from, to) || inObsidiansOwnText(tree, from, to) || waitsAt(waiting, from, to),
		(pageId) => reads.held?.(pageId),
		(pageId) => blockDrawnAway(pageId, sourcePath, host.noteFor, host.owners)
	);
}

interface PlacedAt {
	from: number;
	after: boolean;
	pageId: string;
	stamp: string | undefined;
	page: PageData;
	path: string | undefined;
}

function placedIn(
	state: EditorState,
	placed: readonly PlacedBlock[],
	host: BlockEmbedHost,
	reads: BlockReads,
	unread?: Set<string>,
	unloaded?: Map<string, { pageId: string; stamp: string | undefined }>,
	seen?: (path: string, pageId: string) => void
): PlacedAt[] {
	const sourcePath = state.field(editorInfoField, false)?.file?.path;
	if (!sourcePath || host.places === undefined) return [];
	const end = state.doc.length;
	const out: PlacedAt[] = [];
	const one = (pageId: string, from: number, after: boolean, own?: PageData, draft = false): void => {
		if (out.some((o) => o.pageId === pageId)) return;
		let page = own ?? liveBlockPage(pageId);
		let stamp: string | undefined;
		let path: string | undefined;
		if (!draft) {
			if (blockDrawnAway(pageId, sourcePath, host.noteFor, host.owners)) return;
			const picture = host.places!.picture(sourcePath, pageId);
			if (picture !== null) {
				const marker = reads.peek(picture);
				if (marker === undefined) unread?.add(picture);
				if (marker?.pageId === pageId) {
					path = picture;
					stamp = marker.stamp;
					seen?.(picture, pageId);
				}
			}
			const read = reads.pageOf(pageId, stamp);
			if (read) page = read;
			else if (read === undefined) {
				if (page === undefined || stamp !== undefined) unloaded?.set(BlockPages.key(pageId, stamp), { pageId, stamp });
				const last = reads.held?.(pageId);
				if (last) {
					page = last.page;
					stamp = last.stamp;
				}
			}
		}
		if (!page || blockFrame(page) === null) return;
		out.push({ from, after, pageId, stamp, page, path });
	};
	const live = state.field(editorLivePreviewField, false) === true;
	for (const p of placed) {
		const at = Math.min(p.from, end);
		const from = live ? placeOutside(structuresIn(state.doc), at) : at;
		one(p.pageId, from, from === end && state.doc.lineAt(end).from !== end, p.page, p.draft === true);
	}
	const saved = host.places.read(sourcePath);
	for (const pageId of saved ? [...saved.twice, ...saved.unplaced] : []) {
		if (binned.has(pageId)) continue;
		one(pageId, end, true);
	}
	return out;
}

function notesOwnEditor(state: EditorState): boolean {
	const cm = state.field(editorEditorField, false);
	const owner = state.field(editorInfoField, false) as unknown as { editor?: { cm?: EditorView }; subpath?: string } | null | undefined;
	if (owner?.subpath && !(owner instanceof MarkdownView)) return false;
	const own = owner?.editor?.cm;
	return !cm || !own || cm === own;
}

function standUnder(placed: readonly PlacedBlock[], p: PlacedBlock): string[] {
	return placed.slice(placed.indexOf(p) + 1).filter((o) => o.from === p.from).map((o) => o.pageId);
}

function placesFor(state: EditorState, host: BlockEmbedHost, held: readonly PlacedBlock[]): readonly PlacedBlock[] {
	const sourcePath = state.field(editorInfoField, false)?.file?.path;
	const saved = sourcePath ? host.places?.read(sourcePath) : undefined;
	if (!saved) return held;
	let text: string | null = null;
	let out: PlacedBlock[] = [];
	const savedAt = new Map(saved.places.map((s) => [s.pageId, s.from]));
	const over = (p: PlacedBlock): PlacedBlock[] => putOver(out, p, (o) => standUnder(held, p).includes(o.pageId) && savedAt.get(o.pageId) !== savedAt.get(p.pageId));
	for (const s of saved.places) {
		if (binned.has(s.pageId)) continue;
		const mine = held.find((p) => p.pageId === s.pageId);
		out = mine ? over(mine) : [...out, { pageId: s.pageId, from: blockPlaceStart((text ??= state.doc.toString()), s.from) }];
	}
	for (const p of held) if (p.draft && !out.some((o) => o.pageId === p.pageId)) out = over(p);
	const same = out.length === held.length && out.every((p, i) => p === held[i]);
	return same ? held : out;
}

const structuresOf = new WeakMap<Text, readonly BlockStructure[]>();

function structuresIn(doc: Text, text?: string): readonly BlockStructure[] {
	let found = structuresOf.get(doc);
	if (found === undefined) structuresOf.set(doc, (found = blockStructures(text ?? doc.toString())));
	return found;
}

function savedInside(p: PlacedBlock, doc: Text): boolean {
	const at = Math.min(p.from, doc.length);
	return p.line === undefined && placeOutside(structuresIn(doc), at) !== at;
}

function placedOn(p: PlacedBlock, line: number, doc: Text, text: string, mayStayInside: () => boolean): PlacedBlock {
	const at = blockPlaceStart(text, line);
	const outside = placeOutside(structuresIn(doc, text), at);
	const from = outside !== at && mayStayInside() ? at : outside;
	const kept = from === line ? undefined : line;
	if (from === p.from && kept === p.line) return p;
	const next: PlacedBlock = { ...p, from };
	if (kept === undefined) delete next.line;
	else next.line = kept;
	return next;
}

function replacesAll(changes: ChangeSet, before: Text): boolean {
	let count = 0;
	let whole = false;
	changes.iterChanges((fromA, toA) => {
		count++;
		whole = fromA === 0 && toA === before.length && before.length > 0;
	});
	return whole && count === 1;
}

function lineWrittenAgain(pos: number, changes: ChangeSet, before: Text): number | null {
	let out: number | null = null;
	changes.iterChanges((fromA, toA, fromB, _toB, inserted) => {
		if (pos <= fromA || pos >= toA || inserted.length === 0) return;
		const old = before.sliceString(fromA, toA).split("\n");
		const now = inserted.toString().split("\n");
		const above = before.sliceString(fromA, pos).split("\n").length - 1;
		const under = old.length - above;
		let same = 0;
		while (same < Math.min(under, now.length) && old[old.length - 1 - same] === now[now.length - 1 - same]) same++;
		const line = same === under ? now.length - under : Math.min(above, now.length - same);
		out = line === now.length ? fromB + inserted.length : fromB + now.slice(0, line).reduce((n, l) => n + l.length + 1, 0);
	});
	return out;
}

function sharedEnds(a: string, b: string): { pre: number; post: number } {
	const most = Math.min(a.length, b.length);
	let pre = 0;
	while (pre < most && a.charCodeAt(pre) === b.charCodeAt(pre)) pre++;
	let post = 0;
	while (post < most - pre && a.charCodeAt(a.length - 1 - post) === b.charCodeAt(b.length - 1 - post)) post++;
	return { pre, post };
}

const wordsIn = (line: string): string => line.replace(/[\s-]+/g, "");

function sameLine(a: string, b: string): boolean {
	const [x, y] = [wordsIn(a), wordsIn(b)];
	if (x === "" || y === "") return x === y && (a.trim() === "") === (b.trim() === "");
	const { pre, post } = sharedEnds(x, y);
	return 3 * (pre + post) >= Math.max(2 * Math.min(x.length, y.length), Math.max(x.length, y.length));
}

function besideItsWords(old: readonly string[], now: readonly string[]): (i: number) => { line: number; whole: boolean } | null {
	const most = Math.min(old.length, now.length);
	let top = 0;
	while (top < most && old[top] === now[top]) top++;
	let same = 0;
	while (same < most - top && old[old.length - 1 - same] === now[now.length - 1 - same]) same++;
	const once = (lines: readonly string[]): Map<string, number> => {
		const at = new Map<string, number>();
		for (let k = top; k < lines.length - same; k++) at.set(lines[k]!, at.has(lines[k]!) ? -1 : k);
		return at;
	};
	const [stood, stands, last, end] = [once(old), once(now), old.length - 1 - same, now.length - 1 - same];
	const lineNow = (k: number): number => {
		const line = old[k]!;
		if (line.trim() === "") return -1;
		if (k < top) return k;
		if (k > last) return k + end - last;
		const at = stood.get(line) === k ? (stands.get(line) ?? -1) : -1;
		if (at !== -1 || end < top || (end === top && last !== top)) return at;
		if (k === top && sameLine(line, now[top]!)) return top;
		return k === last && sameLine(line, now[end]!) ? end : -1;
	};
	return (i) => {
		const beside = (step: 1 | -1): { away: number; shift: number; line: number; whole: boolean } => {
			const first = step === 1 ? i : i - 1;
			let k = first;
			while (k >= 0 && k < old.length && lineNow(k) === -1) k += step;
			if (k < 0 || k >= old.length) return { away: Infinity, shift: k < 0 ? 0 : now.length - old.length, line: -1, whole: false };
			const away = Math.abs(k - first);
			let at = lineNow(k);
			const shift = at - k;
			while (k !== first && now[at - step] !== undefined && sameLine(old[k - step]!, now[at - step]!)) {
				k -= step;
				at -= step;
			}
			return { away, shift, line: step === 1 ? at : at + 1, whole: k === first };
		};
		const [under, over] = [beside(1), beside(-1)];
		const near = under.away <= over.away ? under : over;
		const whole = near.whole ? near : near === under ? over : under;
		if (whole.whole) return whole;
		if (under.shift === over.shift) return { line: i + under.shift, whole: true };
		return near.line === -1 || i - 1 === top ? null : near;
	};
}

function placeByWords(changes: ChangeSet, before: Text, after: Text): (pos: number) => { at: number; whole: boolean } | null {
	const read = new Map<number, ReturnType<typeof besideItsWords>>();
	const lines = (doc: Text, from: number, to: number): string[] => doc.sliceString(doc.lineAt(from).from, doc.lineAt(to).to).split("\n");
	return (pos) => {
		let out: { at: number; whole: boolean } | null = null;
		changes.iterChanges((fromA, toA, fromB, toB, inserted) => {
			if (pos <= fromA || pos >= toA || inserted.length === 0) return;
			let find = read.get(fromA);
			if (find === undefined) read.set(fromA, (find = besideItsWords(lines(before, fromA, toA), lines(after, fromB, toB))));
			const found = find(before.lineAt(pos).number - before.lineAt(fromA).number);
			if (found === null) return;
			const line = after.lineAt(fromB).number + found.line;
			out = { at: line > after.lines ? after.length : after.line(line).from, whole: found.whole };
		});
		return out;
	};
}

function placedAfter(placed: readonly PlacedBlock[], tr: Transaction): readonly PlacedBlock[] {
	const before = tr.startState.doc;
	const text = tr.state.doc.toString();
	const byWords: ReturnType<typeof placeByWords> = isUserEdit(tr) ? () => null : placeByWords(tr.changes, before, tr.state.doc);
	let map: (pos: number, atEnd: boolean) => number = (pos, atEnd) => byWords(pos)?.at ?? tr.changes.mapPos(pos, atEnd ? 1 : -1);
	if (replacesAll(tr.changes, before)) {
		const { pre, post } = sharedEnds(before.toString(), text);
		map = (pos) => (pos <= pre ? pos : pos >= before.length - post ? pos + text.length - before.length : (byWords(pos)?.at ?? pre));
	}
	let moved = false;
	const stood = (p: PlacedBlock): number => placeOutside(structuresIn(before), Math.min(p.from, before.length));
	const out = [...placed].sort((a, b) => stood(a) - stood(b)).map((p) => {
		const was = Math.min(p.line ?? p.from, before.length);
		const atEnd = was >= before.length && before.lineAt(before.length).from !== before.length;
		const inside = savedInside(p, before);
		const words = inside || p.line !== undefined ? byWords(was) : null;
		const again = words?.whole ? words.at : inside || p.line !== undefined ? lineWrittenAgain(was, tr.changes, before) : null;
		const next = placedOn(p, blockLineAfterEdit(text, again ?? map(was, atEnd)), tr.state.doc, text, () => inside);
		if (next !== p) moved = true;
		return next;
	});
	return moved ? out : placed;
}

export function blockEmbedField(host: BlockEmbedHost, reads: BlockReads, waits?: StateField<readonly KeepWait[]>): StateField<HeldBlocks> {
	const placesHere = (state: EditorState, held: readonly PlacedBlock[]) => (notesOwnEditor(state) ? placesFor(state, host, held) : []);
	const draw = (state: EditorState, embeds: readonly EmbedRange[], placed: readonly PlacedBlock[], sized: ReadonlyMap<string, number>, before?: DecorationSet): HeldBlocks => {
		const may = before && new Set(placed.filter((p) => p.page).map((p) => p.pageId));
		for (const it = before?.iter(); it?.value; it.next()) may?.add((it.value.spec as { widget: BlockInkWidget }).widget.pageId);
		const shows = (f: { pageId: string }): boolean => !may || may.has(f.pageId);
		const pane = state.field(editorInfoField, false) ?? undefined;
		const own = notesOwnEditor(state);
		const hasPlace = new Set((own ? placed : placesFor(state, host, [])).map((p) => p.pageId));
		const atPlaces = placedIn(state, placed, host, reads).filter(shows);
		const lost = new Set(atPlaces.filter((p) => !hasPlace.has(p.pageId)).map((p) => p.pageId));
		const first = new Map<string, number>();
		const sourcePath = pane?.file?.path;
		if (sourcePath && lost.size > 0) {
			const tree = syntaxTree(state);
			for (const f of blockEmbedsIn(state.doc, embeds, sourcePath, (link, from) => host.resolveSvg(link, from), (path) => reads.peek(path), (pageId, stamp) => reads.pageOf(pageId, stamp), [], undefined, undefined,
				(from, to) => !aloneOnItsLine(state.doc, from, to) || inObsidiansOwnText(tree, from, to), (pageId) => reads.held?.(pageId), (pageId) => blockDrawnAway(pageId, sourcePath, host.noteFor, host.owners))) {
				if (!first.has(f.pageId)) first.set(f.pageId, f.from);
			}
		}
		const onLines = blocksIn(state, embeds, host, reads, undefined, undefined, waits).filter((f) => shows(f) && !hasPlace.has(f.pageId) && (!lost.has(f.pageId) || first.get(f.pageId) === f.from));
		const onLine = new Set(onLines.map((f) => f.pageId));
		return {
			embeds,
			placed,
			sized,
			blocks: Decoration.set(
				[
					...onLines.map((f) =>
						Decoration.replace({ widget: new BlockInkWidget(f.pageId, f.stamp, f.page, host, pane, pane?.file?.path, f.path), block: true }).range(f.from, f.to)
					),
					...atPlaces.filter((p) => own && (hasPlace.has(p.pageId) || !onLine.has(p.pageId))).map((p) =>
						Decoration.widget({ widget: new BlockInkWidget(p.pageId, p.stamp, p.page, host, pane, pane?.file?.path, p.path, true, sized.get(p.pageId)), block: true, side: p.after ? 1 : -1 }).range(p.from)
					),
				],
				true
			),
		};
	};
	const field: StateField<HeldBlocks> = StateField.define<HeldBlocks>({
		create: (state) => draw(state, embedsIn(state.doc, 0, state.doc.length), placesHere(state, []), new Map()),
		update: (held, tr) => {
			const embeds = tr.docChanged ? embedsAfter(held.embeds, tr.changes, tr.state.doc) : held.embeds;
			let placed = held.placed;
			if (tr.state.field(editorInfoField, false)?.file !== tr.startState.field(editorInfoField, false)?.file) placed = placesHere(tr.state, []);
			else if (tr.docChanged && placed.length > 0) placed = placedAfter(placed, tr);
			let placeAsked = false;
			let sized = held.sized;
			for (const e of tr.effects) {
				if (e.is(placedSized)) {
					if (sized.get(e.value.pageId) !== e.value.height) sized = new Map(sized).set(e.value.pageId, e.value.height);
				} else if (e.is(placeDraft)) {
					const { pageId, page, draft, under = [] } = e.value;
					if (binned.has(pageId) || placed.some((p) => p.pageId === pageId)) continue;
					const from = blockPlaceStart(tr.state.doc.toString(), e.value.from);
					placed = putOver(placed, { pageId, from, page, ...(draft ? { draft } : {}) }, (o) => o.from === from && (under.includes(o.pageId) || under.includes(o.draftId ?? "")));
				} else if (e.is(dropPlaced) || e.is(removePlaced)) {
					placed = placed.filter((p) => p.pageId !== e.value && p.draftId !== e.value);
				} else if (e.is(draftMade)) {
					const { draftId, pageId, page } = e.value;
					placed = placed.map((p) => (p.pageId === draftId && p.draft ? { pageId, from: p.from, ...(p.line === undefined ? {} : { line: p.line }), page, ...(pageId === draftId ? {} : { draftId }) } : p));
				} else if (e.is(placesRead)) {
					placed = placesHere(tr.state, placed);
					placeAsked = true;
				} else if (e.is(placeBack)) {
					const { pageId, from, line } = e.value;
					const text = tr.state.doc.toString();
					placed = placed.map((p) => (p.pageId === pageId || p.draftId === pageId ? placedOn(p, line ?? from, tr.state.doc, text, () => line === undefined) : p));
				}
			}
			const again =
				placed !== held.placed ||
				sized !== held.sized ||
				placeAsked ||
				tr.docChanged ||
				tr.selection !== undefined ||
				tr.reconfigured ||
				tr.effects.some((e) => e.is(looked)) ||
				(waits !== undefined && tr.state.field(waits, false) !== tr.startState.field(waits, false)) ||
				syntaxTree(tr.state) !== syntaxTree(tr.startState) ||
				tr.state.field(editorInfoField, false) !== tr.startState.field(editorInfoField, false) ||
				tr.state.field(editorLivePreviewField, false) !== tr.startState.field(editorLivePreviewField, false);
			return again ? draw(tr.state, embeds, placed, sized, host.penDown?.(tr.startState) ? held.blocks : undefined) : held;
		},
		provide: (f) => [
			Prec.highest(EditorView.decorations.from(f, (held) => held.blocks)),
			invertedEffects.of((tr) => {
				const out: StateEffect<unknown>[] = [];
				const before = tr.startState.field(f, false)?.placed ?? [];
				for (const e of tr.effects) {
					if (e.is(placeDraft)) out.push(dropPlaced.of(e.value.pageId));
					else if (e.is(dropPlaced)) {
						const was = before.find((p) => p.pageId === e.value || p.draftId === e.value);
						if (was?.page) out.push(placeDraft.of({ pageId: was.pageId, from: was.from, page: was.page, draft: was.draft === true, under: [...standUnder(before, was), ...before.filter((o) => o.from > was.from).map((o) => o.pageId)] }));
					}
				}
				if (tr.docChanged && before.length > 0) {
					const now = tr.state.field(f, false)?.placed ?? [];
					const back = tr.changes.invert(tr.startState.doc);
					const all = replacesAll(tr.changes, tr.startState.doc);
					for (const p of before) {
						const q = now.find((n) => n.pageId === p.pageId);
						if (q === undefined) continue;
						const mapped = back.mapPos(Math.min(q.line ?? q.from, tr.state.doc.length), -1);
						if (all || mapped !== (p.line ?? p.from) || savedInside(p, tr.startState.doc)) out.push(placeBack.of({ pageId: p.pageId, from: p.from, ...(p.line === undefined ? {} : { line: p.line }) }));
					}
				}
				return out;
			}),
		],
	});
	return field;
}

const FIRST_READ_WAIT_MS = 3000;

const TOUCHES = ["pointerdown", "wheel", "touchstart", "keydown"];

export const PLACE_SAVE_REST_MS = 1000;

const runners = new Set<BlockPlaceRunner>();

export function placesInEditor(notePath: string): ReadonlyMap<string, number> {
	return noteInEditor(notePath)?.at ?? new Map<string, number>();
}

export function noteInEditor(notePath: string): { doc: Text; at: ReadonlyMap<string, number> } | undefined {
	for (const runner of runners) {
		const pane = runner["view"].state.field(editorInfoField, false) as { getMode?(): string } | undefined;
		const at = runner.notePath() === notePath && pane?.getMode?.() !== "preview" ? runner.standing() : undefined;
		if (at?.size) return { doc: runner["view"].state.doc, at };
	}
	return undefined;
}

export class BlockPlaceRunner {
	private readonly stops: Array<() => void> = [];
	private timer: number | null = null;
	private destroyed = false;
	private readonly own: unknown;
	private telling = false;

	constructor(
		private readonly view: EditorView,
		private readonly host: BlockEmbedHost,
		private readonly field: StateField<HeldBlocks>
	) {
		this.own = view.state.field(editorInfoField, false)?.file;
		const places = host.places;
		if (places === undefined) return;
		runners.add(this);
		this.stops.push(
			places.watch((notePath) => {
				if (!this.telling && !this.destroyed && notePath === this.notePath()) this.view.dispatch({ effects: placesRead.of(null) });
			})
		);
		this.stops.push(onDraftSaved((draftId, pageId, page) => this.made(draftId, pageId, page)));
	}

	notePath(): string | undefined {
		const file = this.view.state.field(editorInfoField, false)?.file;
		return file === this.own ? file?.path : undefined;
	}

	private made(draftId: string, pageId: string, page: PageData): void {
		const notePath = this.notePath();
		const placed = this.destroyed ? [] : (this.view.state.field(this.field, false)?.placed ?? []);
		const held = placed.find((p) => p.pageId === draftId && p.draft);
		if (!held || !notePath) return;
		this.view.dispatch({ effects: draftMade.of({ draftId, pageId, page }) });
		this.host.places?.set(notePath, { pageId, from: held.from }, standUnder(placed, held));
	}

	update(view: EditorView, transactions: readonly { effects: readonly StateEffect<unknown>[]; docChanged: boolean; startState: EditorState }[]): void {
		const places = this.host.places;
		const notePath = this.notePath();
		if (places === undefined || !notePath || this.destroyed) return;
		let moved = false;
		this.telling = true;
		for (const tr of transactions) {
			for (const e of tr.effects) {
				if (e.is(dropPlaced)) {
					const was = tr.startState.field(this.field, false)?.placed.find((p) => p.pageId === e.value || p.draftId === e.value);
					if (was && !was.draft) places.takeOut(notePath, was.pageId);
				} else if (e.is(placeDraft) && !e.value.draft && !binned.has(e.value.pageId)) {
					const placed = view.state.field(this.field, false)?.placed ?? [];
					const now = placed.find((p) => p.pageId === e.value.pageId);
					if (now) places.set(notePath, { pageId: now.pageId, from: now.from }, standUnder(placed, now));
				}
			}
			if (tr.docChanged && (tr.startState.field(this.field, false)?.placed.length ?? 0) > 0) moved = true;
		}
		this.telling = false;
		if (!moved) return;
		if (this.timer !== null) window.clearTimeout(this.timer);
		this.timer = window.setTimeout(() => {
			this.timer = null;
			this.save();
		}, PLACE_SAVE_REST_MS);
	}

	standing(): Map<string, number> {
		const at = new Map<string, number>();
		for (const p of this.view.state.field(this.field, false)?.placed ?? []) if (!p.draft) at.set(p.pageId, p.from);
		return at;
	}

	private save(): void {
		const notePath = this.notePath();
		if (!notePath) return;
		const at = this.standing();
		if (at.size > 0) this.host.places?.move(notePath, at);
	}

	destroy(): void {
		this.destroyed = true;
		runners.delete(this);
		if (this.timer !== null) {
			window.clearTimeout(this.timer);
			this.timer = null;
			if ((this.view as { state?: unknown }).state !== undefined) this.save();
		}
		for (const stop of this.stops) stop();
	}
}

export function blockEmbedExtension(host: BlockEmbedHost): Extension {
	const marks = new BlockMarks(host);
	type Binding = (id: string, removal: number) => { path: string; source: string } | undefined;
	const survivors = new Map<symbol, Binding>();
	const pages = new BlockPages(host, (id, removal) => {
		for (const key of survivors.keys()) {
			const link = survivors.get(key)?.(id, removal);
			if (!link) continue;
			return {
				retired: () => !survivors.has(key),
				bound: () => {
					const now = survivors.get(key)?.(id, removal);
					return now?.source === link.source && now.path === link.path;
				},
				marked: async () => readSvgCopyMarker(await host.read(link.path).catch(() => ""))?.pageId === id,
			};
		}
	});
	const reads: BlockReads = {
		peek: (path) => marks.peek(path),
		pageOf: (pageId, stamp) => pages.peek(pageId, stamp),
		held: (pageId) => pages.held(pageId),
	};
	const keep = host.keep;
	const keepReads = keep === undefined ? undefined : { keeper: keep, peek: (path: string) => marks.peek(path) };
	const waits = keepReads === undefined ? undefined : keepWaitField(keepReads);
	const field = blockEmbedField(host, reads, waits);
	const reader = ViewPlugin.fromClass(
		class {
			destroyed = false;
			readonly keeping = keepReads === undefined || waits === undefined ? null : new BlockKeepRunner(keepReads, waits);
			readonly placing: BlockPlaceRunner;
			readonly stopOwners: (() => void) | null;
			readonly stopFiles?: () => void;
			readonly stopReads?: () => void;
			private seenId: string | null | undefined;
			private readonly visible = new Set<string>();

			private readonly unread = new Set<string>();
			private readonly met = new Set<string>();
			private owed: boolean | null = null;
			private readonly waited = new WeakSet<Promise<boolean>>();

			private kept: number | null;
			private sent = false;

			private readonly key = Symbol();

			constructor(readonly view: EditorView) {
				this.kept = host.keptScroll?.(view) ?? null;
				if (this.kept !== null) {
					for (const type of TOUCHES) (view as { dom?: HTMLElement }).dom?.addEventListener?.(type, this.forgetKept, { capture: true, passive: true });
					window.setTimeout(this.forgetKept, FIRST_READ_WAIT_MS);
				}
				this.placing = new BlockPlaceRunner(view, host, field);
				this.stopOwners = host.owners === undefined ? null : lookAgainOnOwners(host.owners, (spec) => view.dispatch(spec));
				this.stopReads = host.owners?.onNoteRead?.((path) => {
					if (path !== view.state.field(editorInfoField, false)?.file?.path) return;
					const id = host.owners?.noteIdOf(path) ?? null;
					if (this.seenId === undefined || (id !== null && id !== this.seenId)) queueMicrotask(() => this.look(true));
				});
				this.sawNote();
				this.stopFiles = host.onSvgChange?.((path) => {
					marks.invalidate(path);
					queueMicrotask(() => {
						if (this.destroyed) return;
						this.freshen(path);
						if (!this.visible.has(path)) {
							this.read(false);
							return;
						}
						this.once(marks.refresh(path));
					});
				});
				this.read(true);
				queueMicrotask(() => this.look(false));
			}

			look(asked: boolean): void {
				if (this.destroyed) return;
				const kept = asked ? this.kept : null;
				if (host.penDown?.(this.view.state)) {
					if (this.owed === null) window.setTimeout(this.lifted, 100);
					this.owed ||= asked;
					(this.view as { scrollDOM?: HTMLElement }).scrollDOM?.addEventListener?.("pointerup", this.lifted, { capture: true, once: true });
					return;
				}
				const view = this.view, { placed, blocks } = view.state.field(field), pane = view.state.field(editorInfoField, false) ?? undefined;
				const drawn = (view as { contentDOM?: Partial<HTMLElement> }).contentDOM?.querySelector?.(".handwriting-block");
				if (placed.length > 0 && !drawn && (!lastSeen.has(pane ?? host) || (!asked && view.scaleY === 1))) seePane(view, host, pane);
				for (const it = blocks.iter(); it.value; it.next()) {
					const w = (it.value.spec as { widget: BlockInkWidget }).widget;
					asked ||= w.placed && w.counted !== w.drawnHeight;
				}
				if (!asked) return;
				if (kept !== null) view.lineBlockAtHeight(0);
				const tall = view.contentHeight, s = kept === null ? null : scrollerOf(view);
				const left = s !== null && kept !== null && (Math.abs(s.scrollTop - kept) <= 1 || (!this.sent && kept > s.scrollTop && s.scrollTop >= s.scrollHeight - s.clientHeight - 1));
				if (placed.length > 0) view.requestMeasure({ read: () => null });
				view.dispatch({ effects: looked.of(null) });
				if (placed.length === 0 || view.contentHeight === tall) return;
				view.lineBlockAtHeight(0);
				if (left) s.scrollTop = kept;
			}

			readonly lifted = (): void => {
				const { owed } = this;
				this.owed = null;
				if (owed !== null) this.look(owed);
			};

			readonly forgetKept = (): void => {
				this.kept = null;
				for (const type of TOUCHES) (this.view as { dom?: HTMLElement }).dom?.removeEventListener?.(type, this.forgetKept, true);
			};

			destroy(): void {
				this.destroyed = true;
				this.forgetKept();
				this.stopOwners?.();
				this.stopFiles?.();
				this.stopReads?.();
				survivors.delete(this.key);
				this.keeping?.destroy();
				this.placing.destroy();
			}

			private sawNote(): void {
				const path = this.view.state.field(editorInfoField, false)?.file?.path;
				if (path !== undefined) this.seenId = ledgerAlone(path, host.owners) ? undefined : (host.owners?.noteIdOf(path) ?? null);
			}

			update(u: ViewUpdate): void {
				if (u.state.field(field) !== u.startState.field(field)) this.sawNote();
				this.keeping?.update(u.view, u.transactions);
				this.placing.update(u.view, u.transactions);
				this.sent ||= u.transactions.some((tr) => tr.scrollIntoView || tr.effects.some((e) => (e.value as { isSnapshot?: boolean } | null)?.isSnapshot === false));
				if (u.transactions.length > 0 && host.penDown?.(u.state)) this.look(true);
				if (u.docChanged || u.viewportChanged || u.state.field(field) !== u.startState.field(field)) this.read(u.docChanged || u.viewportChanged);
				if (u.geometryChanged && !u.docChanged && u.state.field(field).placed.length > 0) window.setTimeout(() => this.look(false));
			}

			docViewUpdate(): void {
				if (!this.destroyed) this.freshen();
			}

			freshen(only?: string): void {
				const content = (this.view as { contentDOM?: HTMLElement }).contentDOM;
				if (!content?.ownerDocument || host.pictureSrc === undefined) return;
				const images = content.querySelectorAll("img");
				if (images.length === 0) return;
				const now = new Map<string, string>();
				for (const path of only === undefined ? this.visible : [only]) {
					const marker = marks.peek(path);
					const src = marker && isBlockPageId(marker.pageId) ? host.pictureSrc(path) : null;
					if (src) now.set(withoutQuery(src), src);
				}
				if (now.size === 0) return;
				for (const img of Array.from(images)) {
					const shown = img.getAttribute("src");
					const src = shown === null ? undefined : now.get(withoutQuery(shown));
					if (src === undefined || src === shown) continue;
					img.addEventListener("load", () => {
						if (!this.destroyed) this.view.requestMeasure();
					}, { once: true });
					img.setAttribute("src", src);
				}
			}

			once(read: Promise<boolean>, came = (changed: boolean): void => { if (changed) this.look(true); }): void {
				if (this.waited.has(read)) return;
				this.waited.add(read);
				void read.then(came, () => came(false));
			}

			read(lookAgain: boolean): void {
				const view = this.view;
				const { from, to } = view.viewport;
				const inView = view.state.field(field).embeds.filter((e) => e.to >= from && e.from <= to);
				const unread = new Set<string>();
				const unloaded = new Map<string, { pageId: string; stamp: string | undefined }>();
				const visible = this.visible;
				visible.clear();
				const links = new Map<string, { path: string; generation?: number }>();
				blocksIn(view.state, inView, host, {
					...reads,
					peek(path: string) {
						visible.add(path);
						const marker = reads.peek(path);
						if (marker && isBlockPageId(marker.pageId)) {
							if (lookAgain) unread.add(path);
							links.set(marker.pageId, { path, generation: host.blockRemoval?.(marker.pageId) });
						}
						return marker;
					},
				}, unread, unloaded, waits);
				const peeked: BlockReads = {
					...reads,
					peek(path: string) {
						visible.add(path);
						return reads.peek(path);
					},
				};
				placedIn(view.state, view.state.field(field).placed, host, peeked, unread, unloaded, (path, pageId) => {
					if (lookAgain) unread.add(path);
					links.set(pageId, { path, generation: host.blockRemoval?.(pageId) });
				});
				const file = view.state.field(editorInfoField, false)?.file;
				const source = file?.path;
				survivors.set(this.key, (id, removal) => {
					const link = links.get(id);
					if (this.destroyed || !source || file.path !== source || view.state.field(editorInfoField, false)?.file !== file ||
						link?.generation !== removal || removal !== host.blockRemoval?.(id)) return;
					const area = view.viewport;
					const here = view.state.field(field).embeds.filter((e) => e.to >= area.from && e.from <= area.to);
					const shown = blocksIn(view.state, here, host, reads, undefined, undefined, waits);
					if (shown.some((item) => item.path === link.path && item.pageId === id)) return { path: link.path, source };
					if (placedIn(view.state, view.state.field(field).placed, host, reads).some((item) => item.path === link.path && item.pageId === id)) return { path: link.path, source };
				});
				const toRead = lookAgain ? visible : unread;
				for (const path of toRead) this.once(marks.refresh(path));
				const { placed } = view.state.field(field);
				for (const { pageId, stamp } of unloaded.values()) {
					if (!this.met.has(pageId) && placed.some((p) => p.pageId === pageId) && !reads.held?.(pageId) && !liveBlockPage(pageId)) this.unread.add(pageId);
					this.met.add(pageId);
					this.once(pages.load(pageId, stamp, this), (changed) => {
						this.unread.delete(pageId);
						if (changed) this.look(true);
						if (this.unread.size === 0) this.forgetKept();
					});
				}
				if (this.kept !== null && this.unread.size === 0 && source !== undefined && host.places?.read(source) !== undefined) this.forgetKept();
			}
		},
		{
			provide: () => (waits === undefined ? field : [waits, keepHistory, field]),
			eventHandlers: { mousedown: (e, view) => takeBlockPress(e, view) },
		}
	);
	return reader;
}
