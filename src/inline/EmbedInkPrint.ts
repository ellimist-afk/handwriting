import { Notice, Platform } from "obsidian";
import { appendImages, placesFor } from "../images/NoteImageExport";
import { imageBounds } from "../images/NoteImagePrint";
import type { ImageData as PageImage } from "../model/PageData";
import { InkStroke } from "../ink/Stroke";
import { EXPORT_PAGE_DARK, exportPageNow } from "../ink/InkPdf";
import { contrastRatio, inkExportReadabilityEnabled, isOpaqueInkColor, relativeLuminance } from "../ink/InkTheme";
import { normalizeInkColor } from "../ink/InkColor";
import { tl } from "../i18n/tl";
import { inkSvgLayers, InkSvgRun } from "../ink/SvgExport";
import { HIGHLIGHTER_ALPHA, shapeFor } from "../ink/PenStyle";
import { anchorLayer, anchorSizer, columnWidthFor, diagnose, embedInkBounds, inkZoomOf, isNotColumn, layerOrigins, layers, MIN_HEIGHT_ATTR, placeStrokes, reserveLeft, strokesFor, SVG_NS, sweepDisconnected } from "./EmbedInk";
import { armMobileExport, buildMobileExport, exportDivOf, mobileExportDiv } from "./EmbedInkMobileExport";
import { blocksAboveRuns, feetOverPictures, leadRoomOf, releaseBlankRoom, ROOM_BOX_CLS } from "./EmbedInkMeasure";
import { shiftedStroke } from "./LineAnchor";

const printArmed = new WeakSet<Window>();
export const printing = new WeakSet<Window>();
const printDisarms = new Map<Window, Array<() => void>>();
let printSwaps = 0;

export function embedInkPrintSwaps(): number {
	return printSwaps;
}

export function countPrintSwap(): void {
	printSwaps++;
}

const UNSEEN_CONTRAST = 1.5;

function rgbOf(css: string): [number, number, number] | null {
	const s = css.trim().toLowerCase();
	const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(s);
	if (hex) {
		const h = hex[1]!.length === 3 ? [...hex[1]!].map((c) => c + c).join("") : hex[1]!;
		return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
	}
	const fn = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/.exec(s);
	return fn ? [Number(fn[1]), Number(fn[2]), Number(fn[3])] : null;
}

export function hasUnseenInk(strokes: readonly InkStroke[], page: string): boolean {
	if (inkExportReadabilityEnabled()) return false;
	const bg = rgbOf(page);
	if (bg === null) return false;
	const pageLum = relativeLuminance(...bg);
	return strokes.some((s) => {
		if (s.tool === "highlighter" || s.points.length === 0) return false;
		const ink = rgbOf(normalizeInkColor(s.tool, s.color));
		return ink !== null && contrastRatio(relativeLuminance(...ink), pageLum) < UNSEEN_CONTRAST;
	});
}

export function noticeUnseenInk(strokes: readonly InkStroke[], page: string, x: "export" | "print" | "snip"): boolean {
	if (!hasUnseenInk(strokes, page)) return false;
	new Notice(tl("Handwriting: some ink can't be seen in this {x}. Ink color in exports is set to Keep original colors. Set it to Automatic and {x} again.", { x }));
	return true;
}

const printNoticed = new WeakSet<Window | HTMLElement>();

const PRINT_PAGE_WHITE = "#ffffff";

let printPageSetting: () => unknown = () => undefined;

export function setPrintPageSetting(read: () => unknown): void {
	printPageSetting = read;
}

const printPages = new WeakMap<Window, {
	color: string;
	container: Element;
	body: HTMLElement;
	light: boolean;
	dark: boolean;
	sheet: CSSStyleSheet | null;
}>();

export function printInkPage(root: HTMLElement): string {
	const win = root.ownerDocument?.defaultView;
	return (win && printPages.get(win)?.color) ?? PRINT_PAGE_WHITE;
}

const DARK_EXPORT_CLASS = "handwriting-dark-export";
const DARK_SHEET_CLASS = "handwriting-dark-export-sheet";
const DARK_EXPORT_SHEET = "@page { background-color: var(--handwriting-export-paper); }";
const DARK_EXPORT_BLEND = "--handwriting-export-blend";
const DARK_EXPORT_CODE = "--handwriting-export-code";
const INK_PAGE_ATTR = "data-handwriting-ink-page";

function darkExportPage(win: Window): void {
	if (Platform.isMobileApp) return;
	if (exportPageNow(printPageSetting()) !== "dark") {
		endDarkExportPage(win);
		return;
	}
	const body = win.document?.body;
	const container = body?.querySelector?.(":scope > div.print");
	if (!container || printPages.get(win)?.container === container || win.matchMedia?.("print")?.matches === true) return;
	endDarkExportPage(win);
	const light = body.classList.contains("theme-light");
	const dark = body.classList.contains("theme-dark");
	body.classList.remove("theme-light");
	body.classList.add("theme-dark");
	const css = win.getComputedStyle(body);
	const blend = css.getPropertyValue("--highlight-mix-blend-mode").trim();
	const code = css.getPropertyValue("--code-background").trim();
	const probe = body.createDiv();
	probe.setCssProps({ color: "var(--background-primary)" });
	const read = win.getComputedStyle(probe).color;
	probe.remove();
	const readOk = isOpaqueInkColor(read);
	const sheet = holdDarkSheet(win);
	printPages.set(win, { color: readOk ? read : EXPORT_PAGE_DARK, container, body, light, dark, sheet });
	body.setCssProps({ [DARK_EXPORT_BLEND]: blend, [DARK_EXPORT_CODE]: code });
	body.setAttribute(INK_PAGE_ATTR, readOk ? "read" : "fallback");
	body.classList.add(DARK_EXPORT_CLASS);
	win.document.documentElement?.setCssProps?.({ "--handwriting-export-paper": read });
	win.document.documentElement?.classList?.add?.(DARK_EXPORT_CLASS);
	if (sheet) win.document.documentElement?.classList?.add?.(DARK_SHEET_CLASS);
}

function holdDarkSheet(win: Window): CSSStyleSheet | null {
	try {
		const sheet = new (win as Window & { CSSStyleSheet: typeof CSSStyleSheet }).CSSStyleSheet();
		sheet.replaceSync(DARK_EXPORT_SHEET);
		win.document.adoptedStyleSheets = [...win.document.adoptedStyleSheets, sheet];
		return sheet;
	} catch {
		return null;
	}
}

function endDarkExportPage(win: Window): void {
	const page = printPages.get(win);
	if (!page) return;
	printPages.delete(win);
	printing.delete(win);
	printNoticed.delete(win);
	const { body } = page;
	const doc = body.ownerDocument, html = doc.documentElement;
	try { page.sheet?.replaceSync("");
		if (page.sheet) doc.adoptedStyleSheets = doc.adoptedStyleSheets.filter((s) => s !== page.sheet);
	} catch { /* empty */ }
	html?.setCssProps?.({ "--handwriting-export-paper": "" });
	html?.classList?.remove?.(DARK_EXPORT_CLASS, DARK_SHEET_CLASS);
	body.classList.remove(DARK_EXPORT_CLASS);
	body.setCssProps({ [DARK_EXPORT_BLEND]: "", [DARK_EXPORT_CODE]: "" });
	body.removeAttribute(INK_PAGE_ATTR);
	body.classList.toggle("theme-dark", page.dark);
	body.classList.toggle("theme-light", page.light);
}

export let printNote = "";

export function armPrintSwap(win: Window): void {
	darkExportPage(win);
	if (printArmed.has(win)) return;
	printArmed.add(win);
	const disarms: Array<() => void> = [];
	printDisarms.set(win, disarms);
	disarms.push(() => endDarkExportPage(win));
	const on = () => usePrintVector(true, win);
	const off = () => {
		usePrintVector(false, win);
		endDarkExportPage(win);
	};
	win.addEventListener("beforeprint", on);
	win.addEventListener("afterprint", off);
	disarms.push(() => {
		win.removeEventListener("beforeprint", on);
		win.removeEventListener("afterprint", off);
	});
	const mq = win.matchMedia?.("print");
	const onMq = (e: MediaQueryListEvent) => usePrintVector(e.matches, win);
	mq?.addEventListener?.("change", onMq);
	if (mq) disarms.push(() => mq.removeEventListener?.("change", onMq));
	const mobile = armMobileExport(win);
	if (mobile) disarms.push(mobile);
	const onClose = () => {
		printing.delete(win);
		printDisarms.delete(win);
		printArmed.delete(win);
		for (const d of disarms) d();
	};
	win.addEventListener("pagehide", onClose);
	disarms.push(() => win.removeEventListener("pagehide", onClose));
}

let canvasNoteFor: ((path: string) => boolean) | null = null;

export function initEmbedInkPrintCanvas(provider: ((path: string) => boolean) | null): void {
	canvasNoteFor = provider;
}

export function disarmPrintSwaps(): void {
	canvasNoteFor = null;
	const all = [...printDisarms.values()];
	printDisarms.clear();
	for (const disarms of all) for (const d of disarms) d();
	releaseNoteFonts();
	releaseEmbedHeights();
}

function usePrintVector(on: boolean, win?: Window): void {
	if (on) printSwaps++;
	if (win) {
		if (on) printing.add(win);
		else {
			printing.delete(win);
			printNoticed.delete(win);
		}
	}
	sweepDisconnected();
	for (const [root, path] of layers) printVectorFor(root, path, on);
	if (!on) {
		releaseNoteFonts();
		releaseEmbedHeights();
	}
}

const APP_DEFAULT_FONT = "\"??\"";
const noteFonts = new Set<HTMLElement>();

function holdNoteFont(root: HTMLElement): void {
	for (const held of noteFonts) if (!held.isConnected) noteFonts.delete(held);
	const div = exportDivOf(root);
	if (!div || noteFonts.has(div) || div.style.getPropertyValue("--font-text") !== "") return;
	const win = div.ownerDocument?.defaultView;
	if (!win || win.matchMedia?.("print").matches) return;
	const style = win.getComputedStyle(div);
	if (style.getPropertyValue("--font-print-override").trim() !== APP_DEFAULT_FONT) return;
	const font = style.getPropertyValue("--font-text").trim();
	if (!font) return;
	div.style.setProperty("--font-text", font);
	noteFonts.add(div);
}

function releaseNoteFonts(): void {
	for (const div of noteFonts) div.style.removeProperty("--font-text");
	noteFonts.clear();
}

const PDF_EMBED_SEL = ".pdf-embed:not(.canvas-node-content)";

const heldEmbeds = new Map<HTMLElement, { root: HTMLElement; before: string | null; ours: string | null }>();

function holdEmbedHeights(root: HTMLElement, layer: SVGSVGElement, strokes: readonly InkStroke[], images: readonly PageImage[], zoom: number, box: { y: number; h: number }): void {
	for (const span of heldEmbeds.keys()) if (!span.isConnected) heldEmbeds.delete(span);
	if (!exportDivOf(root) || printMedia(root) || (!strokes.length && !images.length) || !(box.h > 0)) return;
	const spans = Array.from(root.querySelectorAll<HTMLElement>(PDF_EMBED_SEL));
	if (spans.length === 0) return;
	const at = layer.getBoundingClientRect();
	if (!(at.height > 0)) return;
	const scale = at.height / box.h;
	let foot = -Infinity;
	for (const s of strokes) foot = Math.max(foot, drawnRowsOf(s).bottom * zoom);
	for (const i of images) foot = Math.max(foot, (i.y + i.height) * zoom);
	const inkFoot = at.top + (foot - box.y) * scale;
	const win = root.ownerDocument?.defaultView;
	for (const span of spans) {
		if (heldEmbeds.has(span) || span.style.maxHeight !== "") continue;
		if (inkFoot <= span.getBoundingClientRect().top + DRAWN_SLACK_PX * scale) continue;
		const value = win?.getComputedStyle(span).maxHeight ?? "";
		if (!value) continue;
		const before = span.getAttribute("style");
		span.style.setProperty("max-height", value);
		heldEmbeds.set(span, { root, before, ours: span.getAttribute("style") });
	}
}

function releaseEmbedHeights(root?: HTMLElement): void {
	for (const [span, held] of heldEmbeds) {
		if (root && held.root !== root) continue;
		heldEmbeds.delete(span);
		if (span.getAttribute("style") !== held.ours) span.style.removeProperty("max-height");
		else if (held.before === null) span.removeAttribute("style");
		else span.setAttribute("style", held.before);
	}
}

export function printVectorFor(root: HTMLElement, path: string, on: boolean, mobileCut = false): void {
	if (on && !mobileCut) {
		const div = mobileExportDiv(root);
		if (div) {
			buildMobileExport(root, path, div);
			return;
		}
	}
	const canvas = root.querySelector<HTMLCanvasElement>(
		":scope > canvas.handwriting-embed-ink"
	);
	const existing = root.querySelector<SVGSVGElement>(
		":scope > svg.handwriting-embed-ink"
	);
	if (!on) {
		existing?.remove();
		releasePrintStrips(root);
		releaseEmbedHeights(root);
		printSpans.delete(root);
		printFoots.delete(root);
		releasePrintFit(root);
		canvas?.style.removeProperty("display");
		if (canvas) {
			reserveLeft(root);
			anchorLayer(root, canvas);
		}
		return;
	}
	const all = strokesFor ? strokesFor(path) : [];
	const box = embedInkBounds(all);
	if (!placesFor(path).length && (all.length === 0 || box.w <= 0 || box.h <= 0)) {
		existing?.remove();
		releasePrintStrips(root);
		releaseEmbedHeights(root);
		releaseBlankRoom(root);
		return;
	}
	const noticed = mobileExportDiv(root) ?? root.ownerDocument?.defaultView;
	if (noticed && !printNoticed.has(noticed) && noticeUnseenInk(all, printInkPage(root), "print")) printNoticed.add(noticed);
	holdNoteFont(root);
	const zoom = inkZoomOf(root, path);
	const across = placeStrokes(root, all, undefined, zoom, path);
	const acrossBox = imageBounds(embedInkBounds(across.strokes), across.images ?? []);
	const onCanvas = canvasNoteFor?.(path) === true;
	const settle = placesFor(path).length > 0 ? (): void => void placeStrokes(root, all, undefined, zoom, path) : undefined;
	let spans: number | null | undefined = onCanvas ? holdPrintSpans(root, path, mobileCut, settle) : undefined;
	const foot = onCanvas ? textFoot(root) : null;
	const chosen = onCanvas ? printFits.get(root)?.onePage === true : false;
	const room = pictureRoom(root, across.images ?? [], zoom);
	const reachLeft = chosen ? Math.max(0, -imageBounds(embedInkBounds(across.strokes, zoom), across.images ?? [], zoom).x) : room;
	const fit = fitPrintColumn(root, path, (acrossBox.x + acrossBox.w) * zoom, reachLeft);
	spans = fit ? null : spans !== undefined ? spans : holdPrintSpans(root, path, mobileCut, settle);
	const layout = printFits.get(root), padded = layout?.reachLeft;
	if (layout && room > 0) layout.pictured = true;
	holdReach(root, reachLeft, 0);
	if (canvas && layout?.pictured && layout.reachLeft !== padded) anchorLayer(root, canvas, true);
	const held = fit ? printSpans.get(root) : undefined;
	const blocks = held ? printBlocks(root) : [];
	let placed = placeStrokes(root, all, held && blocks.length === held.tops.length ? { blocks, tops: held.tops, feet: held.feet } : undefined, zoom, path);
	if (!fit && settle && typeof spans === "number" && heldTopsMoved(root)) {
		spans = holdPrintSpans(root, path, mobileCut, settle);
		placed = placeStrokes(root, all, undefined, zoom, path);
	}
	const { strokes, images = [] } = placed;
	if (!fit) {
		const hold = !mobileCut && typeof spans === "number" && spans > 0 ? printSpans.get(root) : undefined;
		const up = hold && hold.lead !== 0 && printBlocks(root).length === hold.tops.length ? hold.lead / zoom : 0;
		const still = new Map<string, number>();
		screenTops.set(root, new Map(strokes.map((s, k) => {
			if (up !== 0 && s.lineAnchor && s === all[k]) still.set(s.id, s.bbox.y);
			return [s.id, s.lineAnchor ? s.bbox.y - up : s.bbox.y];
		})));
		if (still.size > 0) screenStill.set(root, still);
		else screenStill.delete(root);
	}
	const placedBox = imageBounds(embedInkBounds(strokes), images);
	const placedRight = (placedBox.x + placedBox.w) * zoom, placedReach = Math.max(0, -imageBounds(embedInkBounds(strokes, zoom), images, zoom).x);
	const { x, y, w, h } = imageBounds(embedInkBounds(strokes, zoom), images, zoom);
	layerOrigins.set(root, { x, y });
	const svg = existing ?? root.ownerDocument.createElementNS(SVG_NS, "svg");
	svg.setAttribute("class", "handwriting-embed-ink");
	svg.setAttribute("aria-hidden", "true");
	svg.setAttribute("viewBox", `${x / zoom} ${y / zoom} ${w / zoom} ${h / zoom}`);
	svg.setAttribute("width", `${w}`);
	svg.setAttribute("height", `${h}`);
	while (svg.firstChild) svg.removeChild(svg.firstChild);
	appendImages(svg, path, images);
	appendInk(root, svg, strokes);
	if (!existing) root.appendChild(svg);
	reserveLeft(root);
	holdReach(root, reachLeft, chosen ? Math.max(0, -y) : 0);
	anchorLayer(root, svg);
	growPrintContainer(root, svg, h);
	let onePage = chosen;
	if (!fit && onCanvas && foot !== null) {
		const inkFoot = Number.parseFloat(root.style.minHeight ?? "");
		const shown = inkReachOf(strokes, zoom);
		for (const i of images) shown.y = Math.min(shown.y, Math.floor(i.y * zoom));
		onePage = wantsOnePage(root, path, { x: shown.x, y: shown.y, bottom: Number.isFinite(inkFoot) ? inkFoot : y + h, right: placedRight }, foot);
		const heldFit = printFits.get(root);
		if (heldFit) heldFit.onePage = onePage;
		if (onePage !== chosen) {
			holdReach(root, onePage ? placedReach : room, onePage ? Math.max(0, -y) : 0);
			anchorLayer(root, svg, true);
			growPrintContainer(root, svg, h);
		}
	}
	holdEmbedHeights(root, svg, strokes, images, zoom, { y, h });
	if (!fit && !mobileCut && !onePage) holdInkEnd(root, svg, h);
	const strips = fit || mobileCut ? buildPrintStrips(root, svg, { x, y, w, h }, strokes, path, images, zoom, mobileCut, held ? 0 : printSpans.get(root)?.lead ?? 0) : 0;
	if (fit && !mobileCut && !onePage && strips > 0) fitInkEnd(root);
	canvas?.setCssStyles({ display: "none" });
	const screened = fit ? null : holdScreenZoom(root, path, placedRight, onePage && foot !== null ? { reachLeft: placedReach, reachTop: Math.max(0, -y), foot } : undefined);
	noteExport(root, path, fit ?? screened, spans, strips);
}

const printFoots = new WeakMap<HTMLElement, number>();

function textFoot(root: HTMLElement): number | null {
	if (!isPrintContainer(root) || !root.offsetParent) return null;
	let foot = printFoots.get(root);
	if (foot === undefined) {
		foot = 0;
		for (const block of printBlocks(root)) foot = Math.max(foot, block.offsetTop + block.offsetHeight);
		const title = foot === 0 ? root.querySelector<HTMLElement>(":scope > h1") : null;
		if (title?.offsetParent) foot = title.offsetTop + title.offsetHeight;
		printFoots.set(root, foot);
	}
	return foot;
}

export function isPrintContainer(root: HTMLElement): boolean {
	return root.classList?.contains("markdown-preview-view") === true && anchorSizer(root) === null;
}

interface PrintFit {
	width: string;
	zoom: string;
	overflow: string;
	paper: number;
	pad: number;
	padLeft: number;
	padRight: number;
	padTop: number;
	paddingLeft: string;
	paddingTop: string;
	layoutWidth: number;
	borderBox: boolean;
	reachLeft: number;
	reachTop: number;
	pictured?: boolean;
	screenZoom?: number;
	screenPaper?: number;
	onePage?: boolean;
	screenTall?: number;
	screenPage?: number;
}

const printFits = new WeakMap<HTMLElement, PrintFit>();

function holdPrintLayout(root: HTMLElement, column: number): PrintFit {
	const style = root.ownerDocument?.defaultView?.getComputedStyle?.(root);
	const padLeft = parseFloat(style?.paddingLeft ?? "") || 0, padRight = parseFloat(style?.paddingRight ?? "") || 0;
	const pad = padLeft + padRight;
	const borderBox = style?.boxSizing !== "content-box";
	const layoutWidth = column + (borderBox ? pad : 0);
	const held: PrintFit = {
		width: root.style.width, zoom: root.style.zoom, overflow: root.style.overflow, paper: 0, pad,
		padLeft, padRight, padTop: parseFloat(style?.paddingTop ?? "") || 0,
		paddingLeft: root.style.paddingLeft, paddingTop: root.style.paddingTop, layoutWidth, borderBox, reachLeft: 0, reachTop: 0,
	};
	printFits.set(root, held);
	root.setCssStyles({ overflow: "visible" });
	root.style.width = `${layoutWidth}px`;
	return held;
}

const PRINT_INK_PAD = 16;

function holdReach(root: HTMLElement, left: number, top: number): void {
	const held = printFits.get(root);
	if (!held) return;
	if (left !== held.reachLeft) {
		held.reachLeft = left;
		if (left > 0) root.style.paddingLeft = `${held.padLeft + left}px`;
		else if (held.paddingLeft) root.style.paddingLeft = held.paddingLeft;
		else root.style.removeProperty("padding-left");
		if (held.borderBox) root.style.width = `${held.layoutWidth + left}px`;
	}
	if (top !== held.reachTop) {
		held.reachTop = top;
		if (top > 0) root.style.paddingTop = `${held.padTop + top}px`;
		else if (held.paddingTop) root.style.paddingTop = held.paddingTop;
		else root.style.removeProperty("padding-top");
	}
}

function pictureRoom(root: HTMLElement, images: readonly PageImage[], zoom: number): number {
	if (!images.length || !isPrintContainer(root)) return 0;
	const padLeft = printFits.get(root)?.padLeft ?? (parseFloat(root.ownerDocument?.defaultView?.getComputedStyle?.(root)?.paddingLeft ?? "") || 0);
	return Math.max(0, -imageBounds({ x: 0, y: 0, w: 0, h: 0 }, images, zoom).x - padLeft);
}

function wantsOnePage(root: HTMLElement, path: string, ink: { x: number; y: number; bottom: number; right: number }, foot: number): boolean {
	if (!isPrintContainer(root) || !root.offsetParent || !columnWidthFor || printMedia(root)) return false;
	const column = printColumnFor(path);
	if (column === null || !Number.isFinite(column) || column <= 0) return false;
	const held = printFits.get(root);
	if (!held) return false;
	let saved: unknown = null;
	try {
		saved = paperSettingsFor ? paperSettingsFor() : null;
	} catch {
		/* empty */
	}
	const paper = paperWidthFor(saved);
	const page = paperHeightFor(saved);
	if (paper === null || page === null) return false;
	return printOnePage({
		column, padLeft: held.padLeft, padRight: held.padRight, textTop: 0, paper, page, inkRight: ink.right,
		drawnLeft: ink.x, drawnTop: ink.y, placedLeft: 0, placedTop: 0, inkFoot: ink.bottom, textFoot: foot,
	});
}

export interface PrintPageGeometry {
	column: number;
	padLeft: number;
	padRight: number;
	textTop: number;
	paper: number;
	page: number | null;
	inkRight: number;
	drawnLeft: number;
	drawnTop: number;
	placedLeft: number;
	placedTop: number;
	inkFoot: number;
	textFoot: number;
	inkBottom?: number;
	room?: number;
}

export function printOnePage(g: PrintPageGeometry): boolean {
	if (g.page === null) return false;
	if (g.drawnLeft < -PRINT_INK_PAD || g.drawnTop < -PRINT_INK_PAD) return true;
	const widthZoom = Math.min(1, g.paper / printWidthOf(g.padLeft + g.padRight, g.column, g.inkRight, 0));
	return g.inkFoot > g.textFoot + g.page / widthZoom;
}

export function printPageZoom(g: PrintPageGeometry, onePage: boolean): { widthZoom: number; zoom: number; tall: number; reachLeft: number; reachTop: number } {
	const pad = g.padLeft + g.padRight;
	const widthZoom = Math.min(1, g.paper / printWidthOf(pad, g.column, g.inkRight, 0));
	const reachLeft = onePage ? Math.max(0, -g.placedLeft) : g.room ?? 0, reachTop = onePage ? Math.max(0, -g.placedTop) : 0;
	let zoom = Math.min(1, g.paper / printWidthOf(pad, g.column, g.inkRight, reachLeft));
	let tall = 0;
	if (onePage) {
		tall = Math.max(g.textTop + g.textFoot + reachTop, (g.inkBottom ?? g.textTop + reachTop + g.inkFoot) + PRINT_INK_PAD) + (reachTop > 0 ? PRINT_INK_PAD : 0);
		if (g.page !== null && tall > 0) zoom = Math.min(zoom, g.page / tall);
	}
	return { widthZoom, zoom, tall, reachLeft, reachTop };
}

export function printPageFit(g: PrintPageGeometry): { onePage: boolean; widthZoom: number; zoom: number; tall: number; reachLeft: number; reachTop: number } {
	const onePage = printOnePage(g);
	return { onePage, ...printPageZoom(g, onePage) };
}

export function inkReachOf(strokes: readonly InkStroke[], zoom: number): { x: number; y: number } {
	let minX = 0, minY = 0;
	for (const s of strokes) {
		const half = drawnHalfOf(s);
		let left = Infinity, top = Infinity;
		for (const p of s.points) {
			left = Math.min(left, p.x - half);
			top = Math.min(top, p.y - half);
		}
		minX = Math.min(minX, Math.max(s.bbox.x, left) * zoom);
		minY = Math.min(minY, Math.max(s.bbox.y, top) * zoom);
	}
	return { x: Math.floor(minX), y: Math.floor(minY) };
}

function drawnHalfOf(s: InkStroke): number {
	const shape = shapeFor(s.tool === "highlighter", s.pressureProfile);
	return Math.max(0.5, (s.width * Math.max(shape.minWidthFactor, shape.maxWidthFactor, shape.pressureOffWidthFactor)) / 2);
}

function drawnRowsOf(s: InkStroke): { top: number; bottom: number } {
	const boxTop = s.bbox.y, boxBottom = s.bbox.y + s.bbox.height;
	if (s.points.length === 0) return { top: boxTop, bottom: boxBottom };
	const half = drawnHalfOf(s);
	let top = Infinity, bottom = -Infinity;
	for (const p of s.points) {
		top = Math.min(top, p.y - half);
		bottom = Math.max(bottom, p.y + half);
	}
	return { top: Math.max(boxTop, top), bottom: Math.min(boxBottom, bottom) };
}

function wantedWidth(held: PrintFit, column: number, inkRight: number, reachLeft: number): number {
	return printWidthOf(held.pad, column, inkRight, reachLeft);
}

function printWidthOf(pad: number, column: number, inkRight: number, reachLeft: number): number {
	return pad + reachLeft + (reachLeft > 0 ? PRINT_INK_PAD : 0) + Math.max(column, inkRight + PRINT_INK_PAD);
}

function fitPrintColumn(root: HTMLElement, path: string, inkRight: number, reachLeft = 0): PrintFitInfo | null {
	if (!isPrintContainer(root) || !root.offsetParent || !columnWidthFor || !printMedia(root)) return null;
	const column = printColumnFor(path);
	if (column === null || !Number.isFinite(column) || column <= 0) return null;
	let held = printFits.get(root) ?? holdPrintLayout(root, column);
	if (held.paper <= 0) {
		const ours = root.style.width;
		const oursZoom = root.style.zoom;
		const oursPad = root.style.paddingLeft;
		if (held.width) root.style.width = held.width;
		else root.style.removeProperty("width");
		root.style.removeProperty("zoom");
		if (held.pictured) root.style.paddingLeft = held.paddingLeft;
		held.paper = root.offsetWidth;
		if (held.pictured) root.style.paddingLeft = oursPad;
		root.style.width = ours;
		if (oursZoom) root.style.zoom = oursZoom;
	}
	const wanted = wantedWidth(held, column, inkRight, reachLeft);
	const exact = held.paper > 0 ? Math.min(1, held.paper / wanted) : 1;
	const kept = held.screenZoom !== undefined && held.screenPaper !== undefined && held.paper + 1 >= held.screenPaper;
	let zoom = kept ? held.screenZoom! : exact;
	if (held.screenTall !== undefined && held.screenPage !== undefined && held.paper > 0) {
		const page = shortestPageFor(held.paper, held.screenPaper);
		if (page !== null && page + 1 < held.screenPage) zoom = Math.min(zoom, exact, page / held.screenTall);
	}
	if (zoom < 1) root.style.zoom = `${zoom}`;
	else if (held.zoom) root.style.zoom = held.zoom;
	else root.style.removeProperty("zoom");
	return { column, paper: held.paper, zoom, screenZoom: held.screenZoom, expected: held.screenPaper };
}

let paperSettingsFor: (() => unknown) | null = null;

export function initEmbedInkPrintPaper(provider: (() => unknown) | null): void {
	paperSettingsFor = provider;
}

export function savedPaperSettings(): unknown {
	try {
		return paperSettingsFor ? paperSettingsFor() : null;
	} catch {
		return null;
	}
}

const PAGE_INCHES: Record<string, readonly [number, number]> = {
	A3: [11.69, 16.54],
	A4: [8.27, 11.69],
	A5: [5.83, 8.27],
	Legal: [8.5, 14],
	Letter: [8.5, 11],
	Tabloid: [11, 17],
};

const MARGIN_INCHES: Record<string, number> = { "0": 0.4, "2": 0.16, "1": 0 };

function paperSettings(raw: unknown): { size: readonly [number, number]; margin: number; landscape: boolean; scale: number } | null {
	if (typeof raw !== "object" || raw === null) return null;
	const o = raw as Record<string, unknown>;
	const size = typeof o.pageSize === "string" && Object.prototype.hasOwnProperty.call(PAGE_INCHES, o.pageSize) ? PAGE_INCHES[o.pageSize] : undefined;
	const margin = typeof o.margin === "string" && Object.prototype.hasOwnProperty.call(MARGIN_INCHES, o.margin) ? MARGIN_INCHES[o.margin] : undefined;
	const percent = o.downscalePercent;
	if (!size || margin === undefined || typeof o.landscape !== "boolean" || typeof percent !== "number" || !Number.isFinite(percent) || percent <= 0) return null;
	return { size, margin, landscape: o.landscape, scale: Math.min(2, Math.max(0.1, percent / 100)) };
}

export function paperWidthFor(raw: unknown): number | null {
	const o = paperSettings(raw);
	return o ? ((o.landscape ? o.size[1] : o.size[0]) - 2 * o.margin) * 96 / o.scale : null;
}

export function printedPageHeightFor(raw: unknown): number | null {
	const o = paperSettings(raw);
	if (!o) return null;
	const margin = (raw as Record<string, unknown>).margin === "2" ? 0 : o.margin;
	return ((o.landscape ? o.size[0] : o.size[1]) - 2 * margin) * 96 / o.scale;
}

const PAPER_MATCH_PX = 8;

function shortestPageFor(measured: number, saved: number | undefined): number | null {
	if (saved !== undefined && Math.abs(measured - saved) <= PAPER_MATCH_PX) return null;
	let raw: unknown = null;
	try {
		raw = paperSettingsFor ? paperSettingsFor() : null;
	} catch {
		return null;
	}
	const o = paperSettings(raw);
	if (!o) return null;
	let best: number | null = null;
	for (const size of Object.values(PAGE_INCHES)) {
		for (const landscape of [false, true]) {
			const w = ((landscape ? size[1] : size[0]) - 2 * o.margin) * 96 / o.scale;
			const h = ((landscape ? size[0] : size[1]) - 2 * o.margin) * 96 / o.scale;
			if (Math.abs(w - measured) <= PAPER_MATCH_PX && (best === null || h < best)) best = h;
		}
	}
	return best;
}

export function paperHeightFor(raw: unknown): number | null {
	const o = paperSettings(raw);
	return o ? ((o.landscape ? o.size[0] : o.size[1]) - 2 * o.margin) * 96 / o.scale : null;
}

function holdScreenZoom(root: HTMLElement, path: string, inkRight: number, canvas?: { reachLeft: number; reachTop: number; foot: number }): PrintFitInfo | null {
	if (!isPrintContainer(root) || !root.offsetParent || !columnWidthFor || printMedia(root)) return null;
	const column = printColumnFor(path);
	if (column === null || !Number.isFinite(column) || column <= 0) return null;
	let saved: unknown = null;
	try {
		saved = paperSettingsFor ? paperSettingsFor() : null;
	} catch {
		/* empty */
	}
	const paper = paperWidthFor(saved);
	if (paper === null) return null;
	const held = printFits.get(root) ?? holdPrintLayout(root, column);
	held.screenTall = undefined;
	held.screenPage = undefined;
	const page = canvas ? paperHeightFor(saved) : null;
	const inkFoot = canvas ? Number.parseFloat(root.style.minHeight ?? "") : Number.NaN;
	const fit = printPageZoom({
		column, padLeft: held.padLeft, padRight: held.padRight, textTop: 0, paper, page, inkRight, drawnLeft: 0, drawnTop: 0,
		placedLeft: -(canvas?.reachLeft ?? 0), placedTop: -(canvas?.reachTop ?? 0), inkFoot: 0, textFoot: canvas?.foot ?? 0,
		inkBottom: Number.isFinite(inkFoot) ? inkFoot : Number.NEGATIVE_INFINITY, room: held.reachLeft,
	}, canvas !== undefined);
	const zoom = fit.zoom;
	if (canvas && page !== null && fit.tall > 0) {
		held.screenTall = fit.tall;
		held.screenPage = page;
	}
	held.screenZoom = zoom;
	held.screenPaper = paper;
	if (zoom < 1) root.style.zoom = `${zoom}`;
	else if (held.zoom) root.style.zoom = held.zoom;
	else root.style.removeProperty("zoom");
	return { column, paper: 0, zoom, screenZoom: zoom, expected: paper };
}

interface PrintFitInfo {
	column: number;
	paper: number;
	zoom: number;
	screenZoom?: number;
	expected?: number;
}

function printMedia(root: HTMLElement): boolean {
	return root.ownerDocument?.defaultView?.matchMedia?.("print")?.matches === true;
}

function printBlocks(root: HTMLElement): HTMLElement[] {
	const title = root.querySelector<HTMLElement>(":scope > h1");
	const out: HTMLElement[] = [];
	const children = root.children as ArrayLike<Element> | undefined;
	if (!children) return out;
	for (let i = 0; i < children.length; i++) {
		const child = children[i] as HTMLElement | undefined;
		if (!child || child === title || isNotColumn(child) || !child.offsetParent) continue;
		out.push(child);
	}
	return out;
}

export const printSpans = new WeakMap<HTMLElement, { tops: number[]; lead: number; feet?: ReadonlyMap<HTMLElement, number> }>();

function holdPrintSpans(root: HTMLElement, path: string, whole = false, settle?: () => void): number | null {
	if (!isPrintContainer(root) || !root.offsetParent || !columnWidthFor || printMedia(root)) return null;
	const column = printColumnFor(path);
	if (column === null || !Number.isFinite(column) || column <= 0) return null;
	if (!printFits.has(root)) holdPrintLayout(root, column);
	releasePrintStrips(root);
	settle?.();
	const blocks = printBlocks(root);
	const raw = blocks.map((b) => b.offsetTop);
	const tops = raw.map((top) => top - (raw[0] ?? 0));
	if (tops.length === 0) {
		printSpans.delete(root);
		return 0;
	}
	const spans = { tops, lead: leadRoomOf(root, blocks[0]!) };
	printSpans.set(root, spans);
	holdBlockBoxes(root, blocks, tops, whole);
	const feet = feetOverPictures(blocks);
	if (feet.size > 0) printSpans.set(root, { ...spans, feet });
	for (const block of blocks) {
		const rows = rowMarks(block);
		if (rows) heldRows.set(block, rows);
		else heldRows.delete(block);
	}
	return tops.length;
}

function heldTopsMoved(root: HTMLElement): boolean {
	const held = printSpans.get(root);
	if (!held) return false;
	const raw = printBlocks(root).map((b) => b.offsetTop);
	return raw.length !== held.tops.length || raw.some((top, k) => Math.abs(top - (raw[0] ?? 0) - held.tops[k]!) > 0.5);
}

function holdBlockBoxes(root: HTMLElement, blocks: HTMLElement[], tops: readonly number[], whole = false): void {
	const held: PrintStrips = { blocks: [], strips: [], rooms: [], roomsBack: 0, whole };
	for (const block of blocks) {
		held.blocks.push({ el: block, position: block.style.position, breakInside: block.style.breakInside });
		const keep = whole || block.tagName === "TABLE" || block.querySelector("table") !== null;
		block.setCssStyles(keep ? { position: "relative", breakInside: "avoid" } : { position: "relative" });
	}
	printStrips.set(root, held);
	const above = new Set(blocksAboveRuns(root));
	const keep = (fold: RoomFold | null | undefined): void => {
		if (fold) held.rooms.push(fold);
		else if (fold === null) held.roomsBack++;
	};
	for (const el of above) {
		const i = el.parentElement ? blocks.indexOf(el.parentElement) : -1, under = i < 0 ? null : (el.nextElementSibling as HTMLElement | null);
		if (under) keep(foldRoom(el, under, tops[i]! + topIn(blocks[i]!, under), true));
	}
	for (let i = 0; i + 1 < blocks.length; i++) {
		if (!above.has(blocks[i]!)) continue;
		keep(foldRoom(blocks[i]!, blocks[i + 1]!, tops[i + 1]!));
	}
}

function topIn(block: HTMLElement, el: HTMLElement): number {
	const frame = block.getBoundingClientRect();
	const scale = frame.height > 0 && Math.abs(block.offsetHeight - frame.height) > 1 ? block.offsetHeight / frame.height : 1;
	return (el.getBoundingClientRect().top - frame.top) * scale;
}

interface HeldMargins {
	margins: Array<{ el: HTMLElement; prop: "margin-top" | "margin-bottom"; prev: string; priority: string }>;
	bare: HTMLElement[];
}

interface RoomFold extends HeldMargins {
	box: SVGSVGElement;
	top: number;
	h: number;
	inside: boolean;
}

const PRINT_ZERO_MARGIN = "0px";

function zeroMargin(held: HeldMargins, el: HTMLElement, prop: "margin-top" | "margin-bottom"): void {
	if (!held.bare.includes(el) && el.getAttribute("style") === null) held.bare.push(el);
	held.margins.push({ el, prop, prev: el.style.getPropertyValue(prop), priority: el.style.getPropertyPriority(prop) });
	el.style.setProperty(prop, PRINT_ZERO_MARGIN, "important");
}

function giveBackMargins(held: HeldMargins): void {
	for (const m of [...held.margins].reverse()) {
		if (m.prev) m.el.style.setProperty(m.prop, m.prev, m.priority);
		else m.el.style.removeProperty(m.prop);
	}
	for (const el of held.bare) if (el.getAttribute("style") === "") el.removeAttribute("style");
}

function edgeChild(el: Element | null): HTMLElement | null {
	if (!el || isNotColumn(el) || el.classList.contains(STRIP_CLS) || el.classList.contains(ROOM_BOX_CLS)) return null;
	const display = el.ownerDocument?.defaultView?.getComputedStyle?.(el)?.display || "block";
	return display.startsWith("inline") || display === "contents" || display === "none" ? null : (el as HTMLElement);
}

function foldRoom(a: HTMLElement, b: HTMLElement, bTop: number, inside = false): RoomFold | null | undefined {
	const ra = a.getBoundingClientRect(), from = b.getBoundingClientRect().top;
	const gap = from - (ra.top + ra.height);
	let scale = ra.height > 0 && Math.abs(a.offsetHeight - ra.height) > 1 ? a.offsetHeight / ra.height : 1;
	let h = gap * scale;
	if (!(h > 0.5)) return undefined;
	const box = a.ownerDocument.createElementNS(SVG_NS, "svg");
	const fold: RoomFold = { box, margins: [], bare: [], top: bTop - h, h, inside };
	for (let el: HTMLElement | null = a; el; el = edgeChild(el.lastElementChild)) zeroMargin(fold, el, "margin-bottom");
	for (let el: HTMLElement | null = b; el; el = edgeChild(el.firstElementChild)) zeroMargin(fold, el, "margin-top");
	box.setAttribute("class", ROOM_BOX_CLS);
	box.setAttribute("aria-hidden", "true");
	const size = (): void => {
		box.setAttribute("height", `${h}`);
		box.style.height = `${h}px`;
	};
	box.setCssStyles({ display: "block" });
	size();
	if (inside) a.parentElement!.insertBefore(box, b);
	else a.appendChild(box);
	const read = box.getBoundingClientRect().height;
	if (read > 0 && Math.abs(gap * (h / read) - h) > 0.05) {
		scale = h / read;
		h = gap * scale;
		fold.top = bTop - h;
		fold.h = h;
		size();
	}
	if (Math.abs(b.getBoundingClientRect().top - from) * scale < 0.5) return fold;
	giveBackRoom(fold);
	return null;
}

function giveBackRoom(fold: RoomFold): void {
	fold.box.remove();
	giveBackMargins(fold);
}

interface PrintStrips {
	blocks: Array<{ el: HTMLElement; position: string; breakInside: string }>;
	whole: boolean;
	strips: Element[];
	rooms: RoomFold[];
	roomsBack: number;
	end?: HTMLElement;
	endMargins?: HeldMargins;
}

const printStrips = new WeakMap<HTMLElement, PrintStrips>();

const STRIP_CLS = "handwriting-embed-ink-strip";

const STRIPPED_CLS = "is-stripped";

const DRAWN_SLACK_PX = 1;

function buildStrip(root: HTMLElement, strokes: readonly InkStroke[], box: { x: number; y: number; w: number; h: number }, start: number, end: number, zoom: number, drawnOnly: boolean, path: string, images: readonly PageImage[], by: number): SVGSVGElement | null {
	const strip = root.ownerDocument.createElementNS(SVG_NS, "svg");
	if (!drawSpan(root, strip, strokes, box, start, end, zoom, drawnOnly, path, images, by)) return null;
	strip.setAttribute("class", STRIP_CLS);
	strip.setAttribute("aria-hidden", "true");
	return strip;
}

function drawSpan(root: HTMLElement, svg: SVGSVGElement, strokes: readonly InkStroke[], box: { x: number; y: number; w: number; h: number }, start: number, end: number, zoom: number, drawnOnly: boolean, path: string, images: readonly PageImage[], by = 0): boolean {
	const meeting = strokes.filter(drawnOnly
		? (s) => { const r = drawnRowsOf(s); return r.top * zoom - DRAWN_SLACK_PX <= end && r.bottom * zoom + DRAWN_SLACK_PX >= start; }
		: (s) => s.bbox.y * zoom <= end && (s.bbox.y + s.bbox.height) * zoom >= start);
	const visible = images.filter(i => i.y * zoom + by < end && (i.y + i.height) * zoom + by > start);
	if (!meeting.length && !visible.length) return false;
	svg.setAttribute("viewBox", `${box.x / zoom} ${start / zoom} ${box.w / zoom} ${(end - start) / zoom}`);
	svg.setAttribute("width", `${box.w}`);
	svg.setAttribute("height", `${end - start}`);
	appendImages(svg, path, visible, by / zoom);
	appendInk(root, svg, meeting);
	return true;
}

function appendInk(root: HTMLElement, svg: SVGSVGElement, strokes: readonly InkStroke[]): void {
	const layers = inkSvgLayers(strokes, printInkPage(root), { penPerStroke: true });
	if (layers.highlighter.length > 0) {
		const g = root.ownerDocument.createElementNS(SVG_NS, "g");
		g.setAttribute("opacity", String(HIGHLIGHTER_ALPHA));
		for (const run of layers.highlighter) g.appendChild(inkPathEl(root, run));
		svg.appendChild(g);
	}
	for (const run of layers.pen) svg.appendChild(inkPathEl(root, run));
}

interface RowMark {
	top: number;
	bottom: number;
	box?: true;
	el?: Element;
}

const heldRows = new WeakMap<HTMLElement, RowMark[]>();

const ROW_BOXES = new Set(["IMG", "SVG", "CANVAS", "VIDEO", "IFRAME", "OBJECT", "EMBED"]);

function rowBox(el: Element): boolean {
	return ROW_BOXES.has(el.tagName.toUpperCase()) && !el.classList?.contains("svg-icon");
}

const screenTops = new WeakMap<HTMLElement, Map<string, number>>();

const screenStill = new WeakMap<HTMLElement, Map<string, number>>();

function outOfFlow(el: Element, block: HTMLElement): boolean {
	const win = block.ownerDocument?.defaultView;
	if (typeof win?.getComputedStyle !== "function") return false;
	for (let n: Element | null = el; n && n !== block; n = n.parentElement) {
		const s = win.getComputedStyle(n);
		if ((s.cssFloat && s.cssFloat !== "none") || s.position === "absolute" || s.position === "fixed") return true;
	}
	return false;
}

function rowMarks(block: HTMLElement): RowMark[] | null {
	const doc = block.ownerDocument;
	if (typeof doc?.createRange !== "function" || typeof doc.createTreeWalker !== "function") return null;
	const frame = block.getBoundingClientRect();
	if (!(frame.height > 0) || !(block.offsetHeight > 0)) return null;
	const diff = Math.abs(block.offsetHeight - frame.height);
	const scale = diff <= 1 ? 1 : block.offsetHeight / frame.height;
	const out: RowMark[] = [];
	if (diff > 0 && diff <= 1) rowsRatio.set(out, block.offsetHeight / frame.height);
	const walker = doc.createTreeWalker(block, 0x5);
	const range = doc.createRange();
	for (let node = walker.nextNode(); node; node = walker.nextNode()) {
		if (node.nodeType !== 3) {
			if (!rowBox(node as Element) || outOfFlow(node as Element, block)) continue;
			const r = (node as Element).getBoundingClientRect();
			if (r.height > 0) out.push({ top: (r.top - frame.top) * scale, bottom: (r.bottom - frame.top) * scale, box: true, el: node as Element });
			continue;
		}
		range.selectNodeContents(node);
		for (const r of Array.from(range.getClientRects())) {
			if (r.height > 0) out.push({ top: (r.top - frame.top) * scale, bottom: (r.bottom - frame.top) * scale });
		}
	}
	return out;
}

const rowsRatio = new WeakMap<RowMark[], number>();

function pageCuts(block: HTMLElement): Array<{ at: number; by: number }> {
	const all = heldRows.get(block);
	const now = all ? rowMarks(block) : null;
	if (!all || !now) return [];
	let kept: (r: RowMark) => boolean = () => true;
	if (now.length !== all.length) {
		const read = new Set(now.map((r) => r.el));
		kept = (r) => !r.el || read.has(r.el);
		if (now.length !== all.filter(kept).length) return wrapCuts(all, now);
	}
	let best: Array<{ at: number; by: number }> | null = null;
	for (const h of rowReadings(all)) {
		for (const n of rowReadings(now)) {
			const cuts = cutsBetween(h, n, kept);
			if (cuts && (best === null || cuts.length < best.length)) best = cuts;
		}
	}
	return best ?? [];
}

function rowReadings(rows: RowMark[]): RowMark[][] {
	const f = rowsRatio.get(rows);
	return f === undefined ? [rows] : [rows, rows.map((r) => ({ ...r, top: r.top * f, bottom: r.bottom * f }))];
}

function cutsBetween(all: RowMark[], now: RowMark[], kept: (r: RowMark) => boolean): Array<{ at: number; by: number }> | null {
	const held = all.filter(kept);
	let gone = Infinity;
	for (const r of all) if (!kept(r)) gone = Math.min(gone, r.top);
	const cuts: Array<{ at: number; by: number }> = [];
	let by = 0, foot = -Infinity, a = 0;
	for (let j = 0; j < held.length; j++) {
		const row = held[j]!, moved = now[j]!.top - row.top;
		while (all[a] !== row) foot = Math.max(foot, all[a++]!.bottom);
		a++;
		if (moved < by - 0.5 && row.bottom <= gone) return null;
		if (Math.abs(moved - by) > 0.5) {
			let first = row;
			for (let k = j + 1; k < held.length && held[k]!.top < row.bottom && Math.abs(now[k]!.top - held[k]!.top - moved) <= 0.5; k++) {
				if (held[k]!.top < first.top) first = held[k]!;
			}
			cuts.push({ at: foot === -Infinity ? -Infinity : first.box || foot > first.top ? first.top : (foot + first.top) / 2, by: moved });
			by = moved;
		}
		foot = Math.max(foot, row.bottom);
	}
	return cuts;
}

interface TextLine {
	top: number;
	bottom: number;
	mid: number;
}

const wrapRead = new WeakSet<object>();

function wrapCuts(all: RowMark[], now: RowMark[]): Array<{ at: number; by: number }> {
	let best: Array<{ at: number; by: number }> | null = null;
	for (const h of rowReadings(all)) {
		const held = textLines(h);
		if (!held) return [];
		for (const n of rowReadings(now)) {
			const lines = textLines(n);
			const cuts = lines ? linesCuts(held, lines) : null;
			if (cuts && (best === null || cuts.length < best.length)) best = cuts;
		}
	}
	if (!best || best.length === 0) return [];
	wrapRead.add(best);
	return best;
}

function textLines(rows: RowMark[]): TextLine[] | null {
	const out: TextLine[] = [];
	for (const r of rows) {
		if (r.box) return null;
		const line = out[out.length - 1];
		if (!line || r.top >= line.mid) {
			out.push({ top: r.top, bottom: r.bottom, mid: (r.top + r.bottom) / 2 });
			continue;
		}
		if (r.bottom <= line.top) return null;
		line.top = Math.min(line.top, r.top);
		line.bottom = Math.max(line.bottom, r.bottom);
	}
	return out.length > 0 ? out : null;
}

function linesCuts(held: TextLine[], now: TextLine[]): Array<{ at: number; by: number }> | null {
	const lead = now[0]!.mid - held[0]!.mid;
	if (lead < -0.5) return null;
	const gaps = (lines: TextLine[]): number[] => lines.slice(1).map((l, k) => l.top - lines[k]!.top);
	const gh = gaps(held), gn = gaps(now);
	const d = gn.length - gh.length, k = Math.abs(d);
	const inRun = (g: number[], i: number): boolean => Math.abs(g[i]! - (g[i - 1] ?? NaN)) <= 0.5 || Math.abs(g[i]! - (g[i + 1] ?? NaN)) <= 0.5;
	type Pairing = Array<[number, number]>;
	const table: Array<Array<Pairing | null>> = [];
	for (let i = 0; i <= gh.length; i++) {
		table.push([]);
		for (let s = 0; s <= k; s++) {
			const j = d < 0 ? i - s : i + s;
			let best: Pairing | null = i === 0 && j === 0 ? [] : null;
			const prev = i > 0 && j > 0 ? table[i - 1]![s] : null;
			if (prev) {
				const wider = gn[j - 1]! - gh[i - 1]!;
				if (wider >= -0.5) {
					const p: Pairing = wider > 0.5 ? [...prev, [j - 1, wider]] : prev;
					best = p;
				}
			}
			const over = s === 0 ? null : d < 0 ? (i > 0 && inRun(gh, i - 1) ? table[i - 1]![s - 1] : null) : j > 0 && inRun(gn, j - 1) ? table[i]![s - 1] : null;
			if (over && (best === null || over.length < best.length)) best = over;
			table[i]!.push(best);
		}
	}
	const pairing = table[gh.length]![k];
	if (!pairing) return null;
	const cuts: Array<{ at: number; by: number }> = [];
	let by = 0;
	if (lead > 0.5) cuts.push({ at: -Infinity, by: (by = lead) });
	for (const [j, wider] of pairing) {
		const foot = now[j]!.bottom - by, top = now[j + 1]!.top - by - wider;
		by += wider;
		cuts.push({ at: foot < top ? (foot + top) / 2 : top, by });
	}
	return cuts;
}

function buildPrintStrips(root: HTMLElement, svg: SVGSVGElement, box: { x: number; y: number; w: number; h: number }, strokes: readonly InkStroke[], path: string, images: readonly PageImage[], zoom: number, drawnOnly = false, lead = 0): number {
	dropStrips(root);
	const spans = printSpans.get(root);
	if (!spans) return 0;
	const tops = spans.tops;
	const top = (i: number): number => tops[i]! + lead;
	const held = printStrips.get(root);
	const screened = screenTops.get(root), still = screenStill.get(root);
	const blocks = printBlocks(root);
	if (!held || blocks.length === 0 || blocks.length !== tops.length || held.blocks.some((b, i) => b.el !== blocks[i])) return 0;
	const boxLeft = parseFloat(svg.style.left) || 0;
	const placedBy = (s: InkStroke): number => {
		const was = still?.get(s.id) === s.bbox.y ? s.bbox.y : screened?.get(s.id);
		return was === undefined ? 0 : (s.bbox.y - was) * zoom;
	};
	let unpagedStrokes: readonly InkStroke[] | null = null;
	const screenStrokes = (): readonly InkStroke[] => (unpagedStrokes ??= strokes.map((s) => {
		const dy = placedBy(s);
		return Math.abs(dy) < 0.01 ? s : shiftedStroke(s, -dy / zoom);
	}));
	let screenInk: { y: number; foot: number } | null = null;
	const unpaged = (): { y: number; foot: number } => {
		if (!screenInk) {
			const b = imageBounds(embedInkBounds(screenStrokes(), zoom), images, zoom);
			screenInk = { y: b.y, foot: b.y + b.h };
		}
		return screenInk;
	};
	let owners: number[] | null = null;
	const ownerOf = (k: number): number => (owners ??= screenStrokes().map((s) => {
		let b = 0;
		while (b + 1 < blocks.length && top(b + 1) <= s.bbox.y * zoom) b++;
		return b;
	}))[k]!;
	const moved = strokes.some((s) => Math.abs(placedBy(s)) >= 0.01);
	const ownFor = (i: number): { strokes: readonly InkStroke[]; y: number; foot: number } => {
		if (!moved) return { strokes, y: box.y, foot: box.y + box.h };
		const back = screenStrokes();
		const own = strokes.map((s, k) => (ownerOf(k) === i ? s : back[k]!));
		const b = imageBounds(embedInkBounds(own, zoom), images, zoom);
		return { strokes: own, y: b.y, foot: b.y + b.h };
	};
	let rooms = 0;
	const taken = new Set<number>();
	const notTaken = (list: readonly InkStroke[]): readonly InkStroke[] => (taken.size === 0 ? list : list.filter((_, k) => !taken.has(k)));
	blocks.forEach((block, i) => {
		const cuts = held.whole ? [] : pageCuts(block);
		const inBlock = held.rooms.filter((r) => r.box.parentElement === block), room = inBlock.find((r) => !r.inside);
		const holes = inBlock.filter((r) => r.inside).sort((p, q) => p.top - q.top);
		const holed = (s: InkStroke): boolean => holes.some((h) => s.bbox.y * zoom < h.top + lead + h.h && (s.bbox.y + s.bbox.height) * zoom > h.top + lead);
		const mine = cuts.length === 0 ? ownFor(i) : null;
		let wrapped: { strokes: readonly InkStroke[]; y: number; foot: number } | null = null;
		if (cuts.length > 0 && wrapRead.has(cuts)) {
			const back = screenStrokes();
			const list = strokes.map((s, k) => {
				if (ownerOf(k) !== i || Math.abs(placedBy(s)) < 0.01) return back[k]!;
				const mid = (s.bbox.y + s.bbox.height / 2) * zoom;
				let m = 0;
				for (const c of cuts) {
					if (mid < top(i) + c.at + m) break;
					m = c.by;
				}
				return Math.abs(m) < 0.01 ? s : shiftedStroke(s, -m / zoom);
			});
			const b = imageBounds(embedInkBounds(list, zoom), images, zoom);
			wrapped = { strokes: list, y: b.y, foot: b.y + b.h };
		}
		const ink = cuts.length === 0 ? mine! : wrapped ?? unpaged();
		const start = i === 0 ? ink.y : Math.max(top(i), ink.y);
		const end = Math.min(i === blocks.length - 1 ? ink.foot : Math.min(top(i + 1), ink.foot), room ? room.top + lead : Infinity);
		const placed = cuts.length === 0 ? mine : wrapped;
		const edge = room ? room.top + lead : i < blocks.length - 1 ? top(i + 1) : Infinity;
		const own = (k: number): boolean => ownerOf(k) === i && (!room || (screenStrokes()[k]!.bbox.y * zoom < edge && Math.abs(placedBy(strokes[k]!)) >= 0.01));
		const wentOn = (k: number): boolean => own(k) && !taken.has(k) && Math.abs(placedBy(strokes[k]!)) >= 0.01;
		let far = end, intoHole = false;
		if (placed && (room || i < blocks.length - 1)) {
			placed.strokes.forEach((s, k) => {
				if (wentOn(k)) far = Math.max(far, (s.bbox.y + s.bbox.height) * zoom);
			});
		}
		if (placed && holes.length > 0) intoHole = placed.strokes.some((s, k) => wentOn(k) && holed(s));
		let long: ((k: number) => boolean) | null = null;
		if (far > end + 0.5 || intoHole) {
			const whole = placed!.strokes.map((s, k) => !taken.has(k) && (s.bbox.y + s.bbox.height) * zoom <= (own(k) ? far : edge) && (wentOn(k) || !holed(s)));
			whole.forEach((w, k) => { if (w && ownerOf(k) === i) taken.add(k); });
			long = (k) => whole[k]!;
		}
		for (const r of inBlock) {
			if (!drawSpan(root, r.box, notTaken(mine ? mine.strokes : screenStrokes()), box, r.top + lead, r.top + lead + r.h, zoom, drawnOnly, path, images)) continue;
			r.box.setCssStyles({ position: "relative" });
			r.box.style.left = `${boxLeft - block.offsetLeft}px`;
			rooms++;
		}
		const pieceAt = (by: number): readonly InkStroke[] => cuts.length === 0 ? mine!.strokes : wrapped ? (by === 0 ? wrapped.strokes : wrapped.strokes.map((s) => shiftedStroke(s, by / zoom))) : by === 0 ? screenStrokes() : strokes.map((s) => {
			const dy = by - placedBy(s);
			return Math.abs(dy) < 0.01 ? s : shiftedStroke(s, dy / zoom);
		});
		const between = (from: number, to: number): (readonly [number, number])[] => {
			const out: (readonly [number, number])[] = [];
			for (const h of holes) {
				out.push([from, Math.min(to, h.top + lead)]);
				from = Math.max(from, h.top + lead + h.h);
			}
			return [...out, [from, to]];
		};
		const lay = (keep: ((k: number) => boolean) | null, last: number, pictures: readonly PageImage[], through = false): void => {
			for (let n = 0, from = start; n <= cuts.length && from < last; n++) {
				const by = n === 0 ? 0 : cuts[n - 1]!.by;
				const to = n < cuts.length ? Math.min(last, Math.max(from, top(i) + cuts[n]!.at)) : last;
				const all = pieceAt(by), piece = keep ? all.filter((_, k) => keep(k)) : notTaken(all);
				for (const [a, b] of through ? [[from, to] as const] : between(from, to)) {
					const strip = b - a > 0.5 ? buildStrip(root, piece, box, a + by, b + by, zoom, drawnOnly, path, pictures, by) : null;
					if (!strip) continue;
					strip.style.left = `${boxLeft - block.offsetLeft}px`;
					strip.style.top = `${a + by - top(i)}px`;
					block.appendChild(strip);
					held.strips.push(strip);
				}
				from = to;
			}
		};
		if (!long) {
			if (end - start > 0.5) lay(null, end, images);
			return;
		}
		const inLong = long;
		if (images.length && end - start > 0.5) lay(() => false, end, images);
		lay(inLong, far, [], true);
		if (end - start > 0.5) lay((k) => !inLong(k) && !taken.has(k), end, []);
	});
	if (held.strips.length + rooms === 0) return 0;
	svg.classList.add(STRIPPED_CLS);
	return held.strips.length + rooms;
}

function dropStrips(root: HTMLElement): void {
	const held = printStrips.get(root);
	if (!held) return;
	for (const strip of held.strips) strip.remove();
	held.strips = [];
	for (const room of held.rooms) while (room.box.firstChild) room.box.removeChild(room.box.firstChild);
	root.querySelector<SVGSVGElement>(":scope > svg.handwriting-embed-ink")?.classList.remove(STRIPPED_CLS);
}

export function releasePrintStrips(root: HTMLElement): number {
	screenTops.delete(root);
	screenStill.delete(root);
	const held = printStrips.get(root);
	if (!held) return 0;
	printStrips.delete(root);
	for (const strip of held.strips) strip.remove();
	held.end?.remove();
	if (held.endMargins) giveBackMargins(held.endMargins);
	for (const room of held.rooms) giveBackRoom(room);
	for (const b of held.blocks) {
		heldRows.delete(b.el);
		if (b.position) b.el.style.position = b.position;
		else b.el.style.removeProperty("position");
		if (b.breakInside) b.el.style.breakInside = b.breakInside;
		else b.el.style.removeProperty("break-inside");
	}
	root.querySelector<SVGSVGElement>(":scope > svg.handwriting-embed-ink")?.classList.remove(STRIPPED_CLS);
	return 0;
}

function noteExport(root: HTMLElement, path: string, fit: PrintFitInfo | null, held: number | null, strips: number): void {
	if (!diagnose) return;
	const media = printMedia(root);
	const spans = printSpans.get(root);
	const folds = printStrips.get(root);
	const num = (v: number | undefined, digits = 3): string => (v === undefined || !Number.isFinite(v) ? "-" : `${Math.round(v * 10 ** digits) / 10 ** digits}`);
	printNote = [
		`phase=${media ? "print" : "screen"}`,
		`spans=${spans ? "held" : "none"}`,
		`blocks=${spans ? spans.tops.length : held ?? "-"}`,
		`strips=${strips}`,
		`zoom=${num(fit?.zoom)}`,
		`paper=${num(fit?.paper, 1)}`,
		`column=${num(fit?.column, 1)}`,
		...(fit?.screenZoom !== undefined ? [`screen=${num(fit.screenZoom)}`, `expected=${num(fit.expected, 1)}`] : []),
		`swaps=${printSwaps}`,
		...(folds && (folds.rooms.length > 0 || folds.roomsBack > 0) ? [`rooms=${folds.rooms.length}`, `roomsBack=${folds.roomsBack}`] : []),
	].join(" ");
	diagnose("print", path, 0);
}

function printColumnFor(path: string): number | null {
	return (columnWidthFor ? columnWidthFor(path) : null) ?? readingColumnFor(path);
}

export function readingColumnFor(path: string): number | null {
	for (const [root, shown] of layers) {
		if (shown !== path || !root.isConnected || isPrintContainer(root)) continue;
		if (root.closest(".markdown-embed, .popover")) continue;
		const sizer = anchorSizer(root);
		if (!sizer) continue;
		const style = sizer.ownerDocument?.defaultView?.getComputedStyle(sizer);
		const pad = style ? (Number.parseFloat(style.paddingLeft) || 0) + (Number.parseFloat(style.paddingRight) || 0) : 0;
		const width = sizer.clientWidth - pad;
		if (Number.isFinite(width) && width > 0) return width;
	}
	return null;
}

export function printColumnWidth(columnBox: number | null | undefined, lineWidth: number | null | undefined): number | null {
	if (columnBox !== null && columnBox !== undefined && columnBox > 0) return columnBox;
	return lineWidth !== null && lineWidth !== undefined && lineWidth > 0 ? lineWidth : null;
}

function releasePrintFit(root: HTMLElement): void {
	const held = printFits.get(root);
	if (!held) return;
	printFits.delete(root);
	if (held.width) root.style.width = held.width;
	else root.style.removeProperty("width");
	if (held.overflow) root.style.overflow = held.overflow;
	else root.style.removeProperty("overflow");
	if (held.zoom) root.style.zoom = held.zoom;
	else root.style.removeProperty("zoom");
	if (held.reachLeft > 0) {
		if (held.paddingLeft) root.style.paddingLeft = held.paddingLeft;
		else root.style.removeProperty("padding-left");
	}
	if (held.reachTop > 0) {
		if (held.paddingTop) root.style.paddingTop = held.paddingTop;
		else root.style.removeProperty("padding-top");
	}
}

export function growPrintContainer(root: HTMLElement, layer: { style: CSSStyleDeclaration }, h: number): void {
	if (!isPrintContainer(root) || !root.offsetParent) return;
	const minHeight = `${parseFloat(layer.style.top) + h}px`;
	root.setCssStyles({ minHeight });
	root.setAttribute(MIN_HEIGHT_ATTR, minHeight);
}

const INK_END_CLS = "handwriting-embed-ink-end";
const HTML_NS = "http://www.w3.org/1999/xhtml";

function holdInkEnd(root: HTMLElement, layer: SVGSVGElement, h: number): void {
	const held = printStrips.get(root);
	const last = held?.blocks[held.blocks.length - 1]?.el;
	if (!held || !last || !isPrintContainer(root) || !root.offsetParent) return;
	const margins: HeldMargins = { margins: [], bare: [] };
	for (let el: HTMLElement | null = last; el; el = edgeChild(el.lastElementChild)) zeroMargin(margins, el, "margin-bottom");
	const end = root.ownerDocument.createElementNS(HTML_NS, "div");
	end.setAttribute("class", INK_END_CLS);
	end.setAttribute("aria-hidden", "true");
	root.appendChild(end);
	const style = root.ownerDocument?.defaultView?.getComputedStyle?.(root);
	const under = (parseFloat(style?.paddingBottom ?? "") || 0) + (parseFloat(style?.borderBottomWidth ?? "") || 0);
	const box = root.getBoundingClientRect(), ink = layer.getBoundingClientRect();
	const scale = box.height > 0 ? root.offsetHeight / box.height : 1;
	const reach = ink.height > 0 ? (ink.bottom - end.getBoundingClientRect().top) * scale : parseFloat(layer.style.top) + h - end.offsetTop;
	const room = reach - under;
	if (!Number.isFinite(room) || !(room > 0.5)) {
		end.remove();
		giveBackMargins(margins);
		return;
	}
	end.style.height = `${room}px`;
	held.end = end;
	held.endMargins = margins;
}

function fitInkEnd(root: HTMLElement): void {
	const held = printStrips.get(root);
	if (!held || held.strips.length === 0 || !isPrintContainer(root) || !root.offsetParent) return;
	const style = root.ownerDocument?.defaultView?.getComputedStyle?.(root);
	const under = (parseFloat(style?.paddingBottom ?? "") || 0) + (parseFloat(style?.borderBottomWidth ?? "") || 0);
	for (let pass = 0; pass < 2; pass++) {
		const box = root.getBoundingClientRect();
		const foot = Math.max(...held.strips.map((s) => s.getBoundingClientRect().bottom));
		const scale = box.height > 0 ? root.offsetHeight / box.height : 1;
		const gap = (foot - box.bottom) * scale;
		if (!Number.isFinite(gap) || !(gap > 0.01 || gap < -1)) return;
		let end = held.end;
		if (!end) {
			if (gap < 0) return;
			end = root.ownerDocument.createElementNS(HTML_NS, "div");
			end.setAttribute("class", INK_END_CLS);
			end.setAttribute("aria-hidden", "true");
			root.appendChild(end);
			held.end = end;
		}
		end.style.height = `${Math.max(0, (foot - end.getBoundingClientRect().top) * scale - under)}px`;
	}
}

function inkPathEl(root: HTMLElement, run: InkSvgRun): SVGPathElement {
	const el = root.ownerDocument.createElementNS(SVG_NS, "path");
	el.setAttribute("fill", run.color);
	el.setAttribute("fill-rule", "nonzero");
	el.setAttribute("d", run.d);
	return el;
}
