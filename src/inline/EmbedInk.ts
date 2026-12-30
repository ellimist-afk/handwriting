import { Platform } from "obsidian";
import { CameraState } from "../camera/coordinates";
import { drawStroke } from "../ink/StrokeRenderer";
import { InkStroke, settleLineAnchors } from "../ink/Stroke";
import type { HandwritingPlugin } from "../main";
import type { InlineInkStore } from "./InlineInkStore";
import type { ImageData as PageImage } from "../model/PageData";
import { drawImages, forgetImages, loadImages, placesFor, provideImages } from "../images/NoteImageExport";
import { imageBounds, imageRuns, projectImages } from "../images/NoteImagePrint";
import { tie } from "../images/NoteImageFollow";
import { fontZoomFactor } from "./ZoomScale";
import { surfaceExtents } from "./SurfaceExtent";
import { attachedDx, keptRuns, newestAnchorSignature, otherLines, shownStrokes, type LineSpans } from "./EmbedInkLines";
import type { AttachmentData } from "./InkAttachments";
import type { LineSignature } from "./LineAnchor";
import { growPrintContainer, isPrintContainer, printing, printSpans, printVectorFor, releasePrintStrips } from "./EmbedInkPrint";
import { exportDivOf } from "./EmbedInkMobileExport";
import { embedInkAnchor, embedInkRootHidden, embedInkRootIsEmbed, type EmbedInkVia } from "./EmbedInkRoot";
import { type HeldTops, holdBlankRoom, holdsBlankRoom, leadRoomOf, lineMemos, lineSources, measureSpans, releaseBlankRoom } from "./EmbedInkMeasure";
import { embedInkTile, embedInkTileHolds, embedInkUsesTile, type InkRect, type InkTile, TILE_PX, TILE_PX_MOBILE } from "./EmbedInkTile";
import { cancelPendingWaits, clearTimer, pendingWaitPaths, setTimer, stopAllAnchorWatches, stopAllSizeWatches, stopAnchorWatch, stopSizeWatch, sweepSizeWatches, watchAnchor, watchIfCollapsed } from "./EmbedInkWatch";

export {
	disarmPrintSwaps,
	embedInkPrintSwaps,
	printColumnWidth,
} from "./EmbedInkPrint";
export {
	EMBED_INK_WAIT_MS,
	embedInkAnchor,
	embedInkDiagLine,
	embedInkInPopover,
	embedInkIsCollapsed,
	embedInkIsLiveEditorBlock,
	embedInkIsSectionEmbed,
	embedInkKeepWaiting,
	embedInkResolveRoot,
	embedInkRetryDelay,
	embedInkRoot,
	embedInkRootFor,
	embedInkRootIsEmbed,
} from "./EmbedInkRoot";
export type {
	EmbedInkVia,
} from "./EmbedInkRoot";
export type {
	EmbedInkLineSource,
	HeldTops,
} from "./EmbedInkMeasure";
export {
	attachEmbedInk,
	attachEmbedInkOnceReady,
	embedInkAnchorWatchCount,
	embedInkPendingWaitCount,
	embedInkSizeWatchCount,
} from "./EmbedInkWatch";

const MAX_LAYER_PX = 4_000_000;
const MAX_LAYER_SIDE_PX = 65_000;
export const MARKER_ATTR = "data-handwriting-embed-ink";
export const MIN_HEIGHT_ATTR = "data-handwriting-embed-min-height";
const POSITION_ATTR = "data-handwriting-embed-position";
const RESERVE_ATTR = "data-handwriting-embed-left-reserve";
const SCROLL_RESERVE_ATTR = "data-handwriting-embed-scroll-reserve";
const SCROLL_RESERVE_CLS = "handwriting-embed-scroll-reserve";
const READING_EXTENT_CLS = "handwriting-reading-extent";
const SCROLL_AXIS_CLS = "handwriting-embed-hscroll";
export const SVG_NS = "http://www.w3.org/2000/svg";


const CAM: CameraState = { x: 0, y: 0, zoom: 1 };

export const layers = new Map<HTMLElement, string>();
const revisions = new Map<string, number>();
export let strokesFor: ((path: string) => readonly InkStroke[]) | null = null;
export let columnWidthFor: ((path: string) => number | null) | null = null;
let canvasNoteOf: ((path: string) => boolean) | null = null;
let fontRefFor: ((path: string) => number | null) | null = null;
let lineSignatureFor: ((path: string) => LineSignature | null) | null = null;
let penDown: (() => boolean) | null = null;
let attachmentsFor: ((path: string) => readonly AttachmentData[]) | null = null;
const paintedZooms = new WeakMap<HTMLElement, number>();
export let diagnose: ((via: EmbedInkVia, path: string, waitedMs: number) => void) | null = null;
export const layerOrigins = new WeakMap<HTMLElement, { x: number; y: number }>();


const COLUMN_SAMPLE = 8;

const NOT_COLUMN = [
	"mod-header",
	"markdown-preview-pusher",
	"mod-footer",
	"handwriting-embed-ink",
	"handwriting-embed-ink-end",
	"handwriting-block-picture",
	SCROLL_RESERVE_CLS,
];

export function isNotColumn(child: Element): boolean {
	for (const cls of NOT_COLUMN) if (child.classList.contains(cls)) return true;
	return false;
}

const lastColumnInset = new WeakMap<HTMLElement, number>();

export function columnInset(root: HTMLElement, scope: HTMLElement | null, base: HTMLElement, remeasure: boolean): number | null {
	const held = lastColumnInset.get(root);
	if (held !== undefined && !remeasure) return held;
	const box =
		scope ??
		root.querySelector<HTMLElement>(".markdown-preview-sizer") ??
		(exportDivOf(root) ? root.querySelector<HTMLElement>(":scope > .markdown-preview-view") : null) ??
		root;
	const children = box.children as ArrayLike<Element> | undefined;
	if (!children || typeof base.getBoundingClientRect !== "function") return held ?? null;
	let best = -Infinity;
	let taken = 0;
	for (let i = 0; i < children.length && taken < COLUMN_SAMPLE; i++) {
		const child = children[i];
		if (!child || typeof child.getBoundingClientRect !== "function") continue;
		if (isNotColumn(child)) continue;
		taken++;
		const rect = child.getBoundingClientRect();
		if (rect.width <= 0) continue;
		if (rect.left > best) best = rect.left;
	}
	if (best === -Infinity) return held ?? null;
	const baseRect = base.getBoundingClientRect();
	const baseLeft = baseRect.left + (base === root ? root.clientLeft || 0 : 0);
	const zoom = base.offsetWidth > 0 && baseRect.width > 0 ? baseRect.width / base.offsetWidth : 1;
	const inset = (best - baseLeft) / zoom;
	lastColumnInset.set(root, inset);
	return inset;
}

export function printAnchor(root: HTMLElement, remeasure: boolean): { left: number; top: number } | null {
	if (!root.classList?.contains("markdown-preview-view")) return null;
	const title = root.querySelector<HTMLElement>(":scope > h1");
	const first = printFirstBlock(root, title);
	const at = first ?? title;
	if (!at || !at.offsetParent) return null;
	const top = first ? first.offsetTop - leadRoomOf(root, first) : at.offsetTop + at.offsetHeight;
	const left = columnInset(root, root, root, remeasure) ?? at.offsetLeft;
	return { left, top };
}

function printFirstBlock(root: HTMLElement, title: HTMLElement | null): HTMLElement | null {
	const children = root.children as ArrayLike<Element> | undefined;
	if (!children) return null;
	for (let i = 0; i < children.length; i++) {
		const child = children[i] as HTMLElement | undefined;
		if (!child || child === title || isNotColumn(child)) continue;
		if (!child.offsetParent) continue;
		return child;
	}
	return null;
}

export function anchorSizer(root: HTMLElement): HTMLElement | null {
	if (!root.classList?.contains("markdown-preview-view")) return null;
	return root.querySelector<HTMLElement>(":scope > .markdown-preview-sizer");
}

export function sizerHeaderHeight(sizer: HTMLElement): number {
	const header = sizer.querySelector<HTMLElement>(":scope > .mod-header");
	if (header) {
		const h = header.offsetHeight;
		lastHeaderHeight.set(sizer, h);
		return h;
	}
	return lastHeaderHeight.get(sizer) ?? 0;
}

const lastHeaderHeight = new WeakMap<HTMLElement, number>();

export function layerAt(root: HTMLElement, remeasure = false): { left: number; top: number } {
	const sizer = embedInkAnchor(root, remeasure);
	return sizer
		? anchorSizer(root)
			? { left: sizer.left + scrollReserveHeld(root), top: sizer.top }
			: { left: sizer.left + reserveHeld(root), top: sizer.top }
		: { left: reserveHeld(root), top: 0 };
}

export function anchorLayer(root: HTMLElement, el: { style: CSSStyleDeclaration }, remeasure = false): void {
	const origin = layerOrigins.get(root) ?? { x: 0, y: 0 };
	const at = layerAt(root, remeasure);
	const watch = tiles.get(root);
	const tiled = watch && watch.canvas === el ? watch : null;
	if (tiled) {
		tiled.at = { left: at.left + origin.x, top: at.top + origin.y };
		tiled.client = { w: root.clientWidth, h: root.clientHeight };
	}
	if (anchorSizer(root) && !isPrintContainer(root)) readingExtent(root, at);
	el.style.left = `${at.left + origin.x + (tiled?.tile?.x ?? 0)}px`;
	el.style.top = `${at.top + origin.y + (tiled?.tile?.y ?? 0)}px`;
	if (tiled) askTile(root, tiled);
}

function readingExtent(root: HTMLElement, at: { left: number; top: number }): void {
	const path = layers.get(root);
	const spacer = root.querySelector<HTMLElement>(`:scope > .${READING_EXTENT_CLS}`);
	const extent = path !== undefined && canvasNoteOf?.(path) === true ? surfaceExtents.get(path) : null;
	if (!extent || (extent.x <= 0 && extent.y <= 0)) {
		spacer?.remove();
		return;
	}
	const zoom = paintedZooms.get(root) ?? inkZoomOf(root, path!);
	const el = spacer ?? root.createDiv({ cls: READING_EXTENT_CLS });
	el.setAttribute("aria-hidden", "true");
	el.setCssStyles({
		position: "absolute",
		width: "1px",
		height: "1px",
		visibility: "hidden",
		pointerEvents: "none",
		left: `${Math.round(at.left + Math.max(0, extent.x) * zoom)}px`,
		top: `${Math.round(at.top + Math.max(0, extent.y) * zoom)}px`,
	});
}

interface TileWatch {
	canvas: HTMLCanvasElement;
	drawn: readonly InkStroke[];
	images: readonly PageImage[];
	path: string;
	zoom: number;
	box: { x: number; y: number; w: number; h: number };
	dpr: number;
	tile: InkTile | null;
	at: { left: number; top: number };
	client: { w: number; h: number };
	frame: number;
	quiet: boolean;
	onScroll: () => void;
}
const tiles = new WeakMap<HTMLElement, TileWatch>();
const TILE_PROPS = ["box-sizing", "border-style", "border-color", "border-width"];

function tileView(root: HTMLElement, w: TileWatch): InkRect {
	return { x: root.scrollLeft - w.at.left, y: root.scrollTop - w.at.top, w: w.client.w, h: w.client.h };
}

function askTile(root: HTMLElement, w: TileWatch): void {
	if (w.quiet || w.frame !== 0 || embedInkTileHolds(w.tile, { w: w.box.w, h: w.box.h }, tileView(root, w))) return;
	const win = root.ownerDocument.defaultView ?? window;
	w.frame = win.requestAnimationFrame(() => {
		w.frame = 0;
		if (tiles.get(root) !== w || !root.isConnected || !w.canvas.isConnected) return;
		drawTile(root, w);
	});
}

function untile(root: HTMLElement): void {
	const w = tiles.get(root);
	if (!w) return;
	tiles.delete(root);
	root.removeEventListener("scroll", w.onScroll);
	if (w.frame !== 0) (root.ownerDocument.defaultView ?? window).cancelAnimationFrame(w.frame);
	for (const prop of TILE_PROPS) w.canvas.style.removeProperty(prop);
}

function drawTile(root: HTMLElement, w: TileWatch): void {
	const { canvas, box, zoom, dpr } = w;
	const budget = Platform.isMobile ? TILE_PX_MOBILE : TILE_PX;
	const tile = embedInkTile({ w: box.w, h: box.h }, tileView(root, w), (tw, th) => embedInkScale(tw, th, dpr, budget));
	w.tile = tile;
	const bw = tile?.bw ?? 1, bh = tile?.bh ?? 1;
	if (canvas.width !== bw || canvas.height !== bh) {
		canvas.width = bw;
		canvas.height = bh;
	}
	const tw = tile?.w ?? 0, th = tile?.h ?? 0;
	const right = Math.max(0, box.w - (tile?.x ?? 0) - tw), bottom = Math.max(0, box.h - (tile?.y ?? 0) - th);
	canvas.setCssStyles({ boxSizing: "content-box", borderStyle: "solid", borderColor: "transparent" });
	canvas.style.setProperty("border-width", `0px ${right}px ${bottom}px 0px`);
	canvas.setCssStyles({ width: `${tw}px`, height: `${th}px` });
	anchorLayer(root, canvas);
	const ctx = canvas.getContext("2d");
	if (!ctx) return;
	ctx.setTransform(1, 0, 0, 1, 0, 0);
	ctx.clearRect(0, 0, bw, bh);
	if (!tile) return;
	const s = tile.scale;
	ctx.setTransform(s, 0, 0, s, -box.x * s - tile.bx, -box.y * s - tile.by);
	const x0 = box.x + tile.x, y0 = box.y + tile.y, x1 = x0 + tile.w, y1 = y0 + tile.h;
	const meets = (st: InkStroke): boolean => {
		const b = st.bbox, m = st.width * zoom + 1;
		return b.x * zoom - m <= x1 && b.y * zoom - m <= y1 && (b.x + b.width) * zoom + m >= x0 && (b.y + b.height) * zoom + m >= y0;
	};
	const cam = zoom === 1 ? CAM : { x: 0, y: 0, zoom };
	const visible = w.images.filter(i => i.x * zoom < x1 && i.y * zoom < y1 &&
		(i.x + i.width) * zoom > x0 && (i.y + i.height) * zoom > y0);
	drawImages(ctx, w.path, visible, zoom);
	ctx.globalAlpha = 0.35;
	for (const st of w.drawn) if (st.tool === "highlighter" && meets(st)) drawStroke(ctx, cam, st, undefined, true);
	ctx.globalAlpha = 1;
	for (const st of w.drawn) if (st.tool !== "highlighter" && meets(st)) drawStroke(ctx, cam, st, undefined, true);
}

export function embedInkTileOf(root: HTMLElement): InkTile | null {
	return tiles.get(root)?.tile ?? null;
}

interface HeldReserve { prop: string; was: string; priority: string; ours: string; reserve: number }

function readReserve(el: HTMLElement): HeldReserve | null {
	const held = el.getAttribute(RESERVE_ATTR);
	if (held === null) return null;
	try {
		return JSON.parse(held) as HeldReserve;
	} catch {
		return null;
	}
}

function reserveHeld(root: HTMLElement): number {
	const r = readReserve(root)?.reserve;
	return typeof r === "number" && Number.isFinite(r) ? r : 0;
}

function releaseReserve(el: HTMLElement): void {
	if (el.getAttribute(RESERVE_ATTR) === null) return;
	const h = readReserve(el);
	el.removeAttribute(RESERVE_ATTR);
	if (!h || el.style.getPropertyValue(h.prop) !== h.ours) return;
	if (h.was) el.style.setProperty(h.prop, h.was, h.priority);
	else el.style.removeProperty(h.prop);
}

function scrollReserveHeld(root: HTMLElement): number {
	const r = Number.parseFloat(root.getAttribute(SCROLL_RESERVE_ATTR) ?? "");
	return Number.isFinite(r) && r > 0 ? r : 0;
}

function setScrollReserve(root: HTMLElement, sizer: HTMLElement | null, reserve: number): void {
	const held = scrollReserveHeld(root);
	const spacer = root.querySelector<HTMLElement>(`:scope > .${SCROLL_RESERVE_CLS}`);
	if (reserve <= 0) {
		if (held <= 0 && !spacer) return;
		root.removeAttribute(SCROLL_RESERVE_ATTR);
		if (sizer && sizer.style.getPropertyValue("translate") === `${held}px`) sizer.style.removeProperty("translate");
		spacer?.remove();
		root.classList.remove(SCROLL_AXIS_CLS);
		if (held > 0) root.scrollLeft = Math.max(0, root.scrollLeft - held);
		return;
	}
	if (!sizer) return;
	const view = root.ownerDocument?.defaultView;
	root.setAttribute(SCROLL_RESERVE_ATTR, `${reserve}`);
	sizer.style.setProperty("translate", `${reserve}px`);
	const el = spacer ?? (root.ownerDocument.win as Window & { createDiv(): HTMLDivElement }).createDiv();
	if (!spacer) {
		el.className = SCROLL_RESERVE_CLS;
		el.setAttribute("aria-hidden", "true");
		root.appendChild(el);
	}
	el.style.left = `${Math.ceil(root.clientWidth + reserve) - 1}px`;
	if (view && typeof view.getComputedStyle === "function" && !/^(auto|scroll|overlay)$/.test(view.getComputedStyle(root).overflowX)) {
		root.classList.add(SCROLL_AXIS_CLS);
	}
	if (reserve !== held) root.scrollLeft = Math.max(0, root.scrollLeft + reserve - held);
}

export function reserveLeft(root: HTMLElement): void {
	const sizer = anchorSizer(root);
	releaseReserve(sizer ?? root);
	setScrollReserve(root, sizer, 0);
}

export function embedInkBounds(strokes: readonly InkStroke[], zoom = 1): { x: number; y: number; w: number; h: number } {
	let minX = 0, minY = 0, maxX = 0, maxY = 0;
	for (const s of strokes) {
		minX = Math.min(minX, s.bbox.x * zoom);
		minY = Math.min(minY, s.bbox.y * zoom);
		maxX = Math.max(maxX, (s.bbox.x + s.bbox.width) * zoom);
		maxY = Math.max(maxY, (s.bbox.y + s.bbox.height) * zoom);
	}
	const x = Math.floor(minX), y = Math.floor(minY);
	return { x, y, w: Math.ceil(maxX) - x, h: Math.ceil(maxY) - y };
}

export function embedInkExtent(strokes: readonly InkStroke[]): { w: number; h: number } {
	let maxX = 0;
	let maxY = 0;
	for (const s of strokes) {
		maxX = Math.max(maxX, s.bbox.x + s.bbox.width);
		maxY = Math.max(maxY, s.bbox.y + s.bbox.height);
	}
	return { w: Math.ceil(maxX), h: Math.ceil(maxY) };
}

export function embedInkScale(w: number, h: number, dpr: number, budget = MAX_LAYER_PX): number {
	if (w <= 0 || h <= 0) return 1;
	const want = Math.max(1, dpr);
	const area = w * h * want * want;
	const areaScale = area <= budget ? want : Math.max(0.25, Math.sqrt(budget / (w * h)));
	const sideScale = Math.min(MAX_LAYER_SIDE_PX / w, MAX_LAYER_SIDE_PX / h);
	return Math.min(areaScale, sideScale);
}

export function embedInkMarker(path: string, rev: number): string {
	return `${path}@${rev}`;
}

export function embedInkNeedsPaint(
	currentMarker: string | null,
	wantedMarker: string,
	hasCanvas: boolean
): boolean {
	return currentMarker !== wantedMarker || !hasCanvas;
}

export function embedInkLayerCount(): number {
	return layers.size;
}

export function initEmbedInkRefresh(provider: (path: string) => readonly InkStroke[]): void {
	strokesFor = provider;
}

export function initEmbedImages(plugin: HandwritingPlugin, ink: InlineInkStore): void {
	provideImages(ink, plugin.app, embedInkChanged);
}

export function initEmbedInkFontRef(provider: ((path: string) => number | null) | null): void {
	fontRefFor = provider;
}

export function inkZoomOf(root: HTMLElement, path: string): number {
	const ref = fontRefFor ? fontRefFor(path) : null;
	if (ref === null) return 1;
	const text = root.querySelector<HTMLElement>(".markdown-preview-sizer") ?? root;
	const font = Number.parseFloat(root.ownerDocument.defaultView?.getComputedStyle(text).fontSize ?? "");
	return fontZoomFactor(font, ref);
}

export function initEmbedInkCanvasNote(provider: ((path: string) => boolean) | null): void {
	canvasNoteOf = provider;
}

export function initEmbedInkColumnWidth(provider: (path: string) => number | null): void {
	columnWidthFor = provider;
}

export function initEmbedInkLineSignature(provider: ((path: string) => LineSignature | null) | null): void {
	lineSignatureFor = provider;
}

export function initEmbedInkPenDown(provider: (() => boolean) | null): void {
	penDown = provider;
}

export function initEmbedInkAttachments(provider: ((path: string) => readonly AttachmentData[]) | null): void {
	attachmentsFor = provider;
}

export function initEmbedInkDiagnostics(
	sink: ((via: EmbedInkVia, path: string, waitedMs: number) => void) | null
): void {
	diagnose = sink;
}


export function embedInkChanged(path: string): void {
	revisions.set(path, (revisions.get(path) ?? 0) + 1);
	sweepDisconnected();
	for (const [root, p] of layers) {
		if (p !== path) continue;
		if (embedInkRootHidden(root)) {
			watchIfCollapsed(root, path);
			continue;
		}
		paint(root, path, strokesFor ? strokesFor(path) : []);
		const win = root.ownerDocument.defaultView;
		if (root.querySelector(":scope > svg.handwriting-embed-ink") || (win !== null && printing.has(win))) {
			printVectorFor(root, path, true);
		}
	}
}

const lineTextDrops = new Map<string, Set<() => void>>();

export function onEmbedInkLinesMoved(path: string, drop: () => void): () => void {
	let drops = lineTextDrops.get(path);
	if (!drops) lineTextDrops.set(path, (drops = new Set()));
	drops.add(drop);
	return () => {
		const now = lineTextDrops.get(path);
		if (now?.delete(drop) && now.size === 0) lineTextDrops.delete(path);
	};
}

export function embedInkLinesMoved(path: string): boolean {
	const drops = lineTextDrops.get(path);
	if (drops) for (const drop of [...drops]) drop();
	if (!attachmentsFor || attachmentsFor(path).length === 0) return false;
	sweepDisconnected();
	for (const p of layers.values()) if (p === path) return true;
	return false;
}

export function embedInkLinesReplace(path: string): void {
	sweepDisconnected();
	for (const [root, p] of layers) if (p === path && holdsBlankRoom(root) && !embedInkRootHidden(root)) queueReplace(root);
}

export function embedInkRepaintAll(): void {
	for (const path of new Set(layers.values())) embedInkChanged(path);
}

export function embedInkRenamed(oldPath: string, newPath: string): void {
	if (oldPath === newPath) return;
	let moved = false;
	for (const [root, p] of layers) {
		if (p !== oldPath) continue;
		layers.set(root, newPath);
		moved = true;
	}
	for (const wait of pendingWaitPaths.values()) if (wait.path === oldPath) wait.path = newPath;
	const rev = revisions.get(oldPath);
	if (rev !== undefined) {
		revisions.set(newPath, Math.max(rev, revisions.get(newPath) ?? 0));
		revisions.delete(oldPath);
	}
	if (moved) embedInkChanged(newPath);
}

export function embedInkFileOpened(viewEl: { contains(node: Node): boolean } | null, path: string): void {
	if (!viewEl) return;
	const stale: HTMLElement[] = [];
	for (const [root, p] of layers) {
		if (p === path || !root.classList.contains("markdown-preview-view")) continue;
		if (viewEl.contains(root)) stale.push(root);
	}
	if (stale.length === 0) return;
	for (const root of stale) layers.set(root, path);
	embedInkChanged(path);
}

export function sweepDisconnected(): void {
	for (const root of [...layers.keys()]) {
		if (!root.isConnected) layers.delete(root);
	}
	sweepSizeWatches();
}


export function teardownEmbedInk(): void {
	cancelPendingWaits();
	stopAllSizeWatches();
	stopAllAnchorWatches();
	for (const root of [...layers.keys()]) {
		if (!root.isConnected) continue;
		untile(root);
		root.querySelector(":scope > canvas.handwriting-embed-ink")?.remove();
		releasePrintStrips(root);
		printSpans.delete(root);
		root.querySelector(":scope > svg.handwriting-embed-ink")?.remove();
		root.querySelector(`:scope > .${READING_EXTENT_CLS}`)?.remove();
		root.removeAttribute(MARKER_ATTR);
		if (root.getAttribute(POSITION_ATTR) !== null && root.style.position === "relative") root.style.removeProperty("position");
		root.removeAttribute(POSITION_ATTR);
		clearEmbedMinHeight(root);
		releaseBlankRoom(root);
		const sizer = anchorSizer(root);
		releaseReserve(sizer ?? root);
		setScrollReserve(root, sizer, 0);
		lineSources.delete(root);
		lineMemos.delete(root);
		placements.delete(root);
		paintedZooms.delete(root);
	}
	replaceQueue.clear();
	for (const stop of asking.values()) stop();
	asking.clear();
	layers.clear();
	revisions.clear();
	strokesFor = null;
	forgetImages();
	attachmentsFor = null;
	canvasNoteOf = null;
	columnWidthFor = null;
	fontRefFor = null;
	diagnose = null;
}


function clearEmbedMinHeight(root: HTMLElement): void {
	const ours = root.getAttribute(MIN_HEIGHT_ATTR);
	if (ours !== null && root.style.minHeight === ours) {
		root.style.removeProperty("min-height");
	}
	root.removeAttribute(MIN_HEIGHT_ATTR);
}

const placements = new WeakMap<HTMLElement, string>();
const replaceQueue = new Set<HTMLElement>();


export function placeStrokes(
	root: HTMLElement,
	strokes: readonly InkStroke[],
	held?: HeldTops,
	zoom = 1,
	path?: string
): { strokes: readonly InkStroke[]; key: string; images?: readonly PageImage[] } {
	const at = zoom === 1 ? "" : `@${zoom};`;
	const records = path !== undefined && attachmentsFor ? attachmentsFor(path) : null;
	const handed = records?.some(r => !("opaque" in r) && r.id.startsWith("att-picture-line-") &&
		(r.shown?.dx || r.shown?.dy));
	const images = placesFor(path);
	const withImages = images.length > 0 || records?.some(a => !!tie(a));
	if (!withImages && !handed && !strokes.some((s) => s.lineAnchor) && !attachedDx(records)) {
		if (!held && !inPrintMedia(root)) releaseBlankRoom(root);
		return { strokes, key: at };
	}
	settleLineAnchors();
	const live = path !== undefined && lineSignatureFor ? lineSignatureFor(path) : null;
	const view = images.length ? pictureView(root, path) : undefined;
	let spans = viewed(measureSpans(root, held, () => layerAt(root).left), view);
	if (spans) {
		const sig = live ?? newestAnchorSignature(strokes);
		const ink = keptRuns(strokes, spans, sig);
		const pictured = images.length ? imageRuns(images, strokes, records ?? [], spans, zoom, sig) : null;
		const runs = pictured?.length ? [...ink, ...pictured.filter((p) => !ink.some((r) => r.from === p.from))].sort((a, b) => a.from - b.from) : ink;
		const kept = holdBlankRoom(root, spans, runs, !held && !inPrintMedia(root));
		if (pictured) spans = viewed(measureSpans(root, held, () => layerAt(root).left), view) ?? spans;
		spans.kept = kept;
	}
	const normal = shownStrokes(strokes, spans, zoom, live, records);
	const projected = withImages ? projectImages(images, strokes, normal, records ?? [], spans, zoom, live) : null;
	const shown = projected?.strokes ?? normal;
	if (!projected && shown === strokes) return { strokes, key: at };
	let key = at;
	if (projected) for (const i of projected.images) key += `i${i.id}:${i.x},${i.y},${i.width},${i.height},${i.z};`;
	for (let k = 0; k < strokes.length; k++) {
		const a = strokes[k]!, b = shown[k]!;
		if (a === b) continue;
		const dx = b.bbox.x - a.bbox.x;
		key += `${k}:${(b.bbox.y - a.bbox.y).toFixed(2)}${dx === 0 ? "" : `,${dx.toFixed(2)}`};`;
	}
	return projected ? { ...projected, key } : { strokes: shown, key };
}

type PictureView = Pick<LineSpans, "view" | "editorColumn">;

function pictureView(root: HTMLElement, path: string | undefined): PictureView | undefined {
	if (isPrintContainer(root)) {
		const column = path !== undefined ? columnWidthFor?.(path) ?? 0 : 0;
		return column > 0 ? { view: "editor", editorColumn: column } : undefined;
	}
	return anchorSizer(root) && !root.closest?.(".markdown-embed, .popover") && !exportDivOf(root) ? { view: "own" } : undefined;
}

function viewed(spans: LineSpans | null, view: PictureView | undefined): LineSpans | null {
	if (spans && view) Object.assign(spans, view);
	return spans;
}

function inPrintMedia(root: HTMLElement): boolean {
	return root.ownerDocument?.defaultView?.matchMedia?.("print")?.matches === true;
}

export function queueReplace(root: HTMLElement): void {
	if (replaceQueue.has(root)) return;
	replaceQueue.add(root);
	queueMicrotask(() => {
		if (!replaceQueue.delete(root)) return;
		replace(root);
	});
}

function replace(root: HTMLElement): void {
	const path = layers.get(root);
	if (path === undefined || !root.isConnected || embedInkRootHidden(root)) return;
	if (!root.querySelector(":scope > canvas.handwriting-embed-ink")) return;
	const strokes = strokesFor ? strokesFor(path) : [];
	const placed = placeStrokes(root, strokes, undefined, inkZoomOf(root, path), path);
	if (placed.key === (placements.get(root) ?? "")) return askAgain(root, path, strokes);
	paint(root, path, strokes, placed);
	const win = root.ownerDocument.defaultView;
	if (root.querySelector(":scope > svg.handwriting-embed-ink") || (win !== null && printing.has(win))) {
		printVectorFor(root, path, true);
	}
}

const ASK_AGAIN_MS = [500, 1000, 3000];
const PEN_LOOK_MS = 250;
const asking = new Map<HTMLElement, () => void>();
const asked = new WeakMap<HTMLElement, { of: string; times: number }>();

function askAgain(root: HTMLElement, path: string, strokes: readonly InkStroke[]): void {
	const sig = lineSignatureFor?.(path) ?? null, of = sig && otherLines(strokes, sig) ? `${sig.width},${sig.fontPx},${path}` : "";
	let at = asked.get(root);
	if (at?.of !== of) {
		asking.get(root)?.();
		asking.delete(root);
		asked.set(root, (at = { of, times: 0 }));
	}
	const now = at, first = ASK_AGAIN_MS[now.times], view = root.ownerDocument.defaultView;
	if (of === "" || first === undefined || asking.has(root) || isPrintContainer(root)) return;
	const wait = (ms: number): void => {
		const timer = setTimer(view, () => {
			if (root.isConnected && penDown?.()) return wait(PEN_LOOK_MS);
			asking.delete(root);
			now.times++;
			replace(root);
		}, ms);
		asking.set(root, () => clearTimer(view, timer));
	};
	wait(first);
}

export function emptyLayer(root: HTMLElement): void {
	untile(root);
	root.querySelector(":scope > canvas.handwriting-embed-ink")?.remove();
	if (embedInkRootIsEmbed(root) || isPrintContainer(root)) clearEmbedMinHeight(root);
	releaseBlankRoom(root);
	layerOrigins.delete(root);
	placements.delete(root);
	paintedZooms.delete(root);
	releaseReserve(anchorSizer(root) ?? root);
	setScrollReserve(root, anchorSizer(root), 0);
	root.querySelector(`:scope > .${READING_EXTENT_CLS}`)?.remove();
	stopSizeWatch(root);
	stopAnchorWatch(root);
}

export function paint(root: HTMLElement, path: string, strokes: readonly InkStroke[], placed: ReturnType<typeof placeStrokes> | null = null): void {
	sweepSizeWatches();
	const images = placesFor(path);
	void loadImages(path);
	const marker = embedInkMarker(path, revisions.get(path) ?? 0);
	let canvas = root.querySelector<HTMLCanvasElement>(
		":scope > canvas.handwriting-embed-ink"
	);
	const zoom = inkZoomOf(root, path);
	if (
		!embedInkNeedsPaint(root.getAttribute(MARKER_ATTR), marker, canvas !== null) &&
		(placed === null || placed.key === (placements.get(root) ?? "")) &&
		zoom === (paintedZooms.get(root) ?? 1)
	) {
		if (canvas) anchorLayer(root, canvas);
		watchAnchor(root);
		if (placed === null && (images.length || strokes.some((s) => s.lineAnchor))) queueReplace(root);
		return;
	}
	root.setAttribute(MARKER_ATTR, marker);
	const view = root.ownerDocument.defaultView ?? window;
	const stored = embedInkBounds(strokes);
	if (!images.length && (strokes.length === 0 || stored.w <= 0 || stored.h <= 0)) {
		emptyLayer(root);
		return;
	}
	if (view.getComputedStyle(root).position === "static") {
		root.setCssStyles({ position: "relative" });
		root.setAttribute(POSITION_ATTR, "");
	}
	const shown = placed ?? placeStrokes(root, strokes, undefined, zoom, path);
	placements.set(root, shown.key);
	paintedZooms.set(root, zoom);
	askAgain(root, path, strokes);
	const drawn = shown.strokes;
	const pictures = shown.images ?? [];
	const { x, y, w, h } = imageBounds(embedInkBounds(drawn, zoom), pictures, zoom);
	if (embedInkRootIsEmbed(root)) {
		const minHeight = `${h + y}px`;
		root.setCssStyles({ minHeight });
		root.setAttribute(MIN_HEIGHT_ATTR, minHeight);
	}
	if (!canvas) {
		canvas = root.createEl("canvas", { cls: "handwriting-embed-ink" });
	}
	const dpr = view.devicePixelRatio || 1;
	const scale = embedInkScale(w, h, dpr);
	const tiled = embedInkUsesTile(anchorSizer(root) !== null, scale, dpr);
	const held = tiles.get(root);
	if (!tiled || (held && held.canvas !== canvas)) untile(root);
	layerOrigins.set(root, { x, y });
	reserveLeft(root);
	if (tiled) {
		let watch = tiles.get(root);
		if (!watch) {
			const made: TileWatch = { canvas, drawn, images: pictures, path, zoom, box: { x, y, w, h }, dpr, tile: null, at: { left: 0, top: 0 },
				client: { w: 0, h: 0 }, frame: 0, quiet: false, onScroll: () => askTile(root, made) };
			watch = made;
			tiles.set(root, made);
			root.addEventListener("scroll", made.onScroll, { passive: true });
		}
		Object.assign(watch, { drawn, images: pictures, path, zoom, box: { x, y, w, h }, dpr, tile: null });
		watch.quiet = true;
		anchorLayer(root, canvas);
		watch.quiet = false;
		growPrintContainer(root, canvas, h);
		watchAnchor(root);
		drawTile(root, watch);
		watchIfCollapsed(root, path);
		return;
	}
	anchorLayer(root, canvas);
	growPrintContainer(root, canvas, h);
	watchAnchor(root);
	const backingW = Math.max(1, Math.round(w * scale));
	const backingH = Math.max(1, Math.round(h * scale));
	if (canvas.width !== backingW || canvas.height !== backingH) {
		canvas.width = backingW;
		canvas.height = backingH;
	}
	canvas.setCssStyles({ width: `${w}px`, height: `${h}px` });
	const ctx = canvas.getContext("2d");
	if (!ctx) return;
	ctx.setTransform(scale, 0, 0, scale, -x * scale, -y * scale);
	ctx.clearRect(x, y, w, h);
	const cam = zoom === 1 ? CAM : { x: 0, y: 0, zoom };
	drawImages(ctx, path, pictures, zoom);
	ctx.globalAlpha = 0.35;
	for (const s of drawn) if (s.tool === "highlighter") drawStroke(ctx, cam, s, undefined, true);
	ctx.globalAlpha = 1;
	for (const s of drawn) if (s.tool !== "highlighter") drawStroke(ctx, cam, s, undefined, true);
	watchIfCollapsed(root, path);
}
