/**
 * The embed ink print path: the swap to a vector layer while a print or an export runs, the fit of the printed
 * column, the strips and the export diagnostic line. EmbedInk.ts re-exports the names it exported before.
 */
import { Notice, Platform } from "obsidian";
import { InkStroke } from "../ink/Stroke";
import { EXPORT_PAGE_DARK, exportPageNow } from "../ink/InkPdf";
import { contrastRatio, inkExportReadabilityEnabled, isOpaqueInkColor, relativeLuminance } from "../ink/InkTheme";
import { normalizeInkColor } from "../ink/InkColor";
import { tl } from "../i18n/tl";
import { inkSvgLayers, InkSvgRun } from "../ink/SvgExport";
import { HIGHLIGHTER_ALPHA, shapeFor } from "../ink/PenStyle";
import { anchorLayer, anchorSizer, columnWidthFor, diagnose, embedInkBounds, inkZoomOf, isNotColumn, layerOrigins, layers, MIN_HEIGHT_ATTR, placeStrokes, reserveLeft, strokesFor, SVG_NS, sweepDisconnected } from "./EmbedInk";
import { armMobileExport, buildMobileExport, exportDivOf, mobileExportDiv } from "./EmbedInkMobileExport";
import { blocksAboveRuns, leadRoomOf, releaseBlankRoom, ROOM_BOX_CLS } from "./EmbedInkMeasure";
import { shiftedStroke } from "./LineAnchor";

/** Windows whose print swap is already wired; popouts each get their own. */
const printArmed = new WeakSet<Window>();
/**
 * Windows whose print is running now: set when the swap asks for the vector
 * layer, cleared when it lets go, and when the window closes. An embed that
 * attaches while its window is printing (its note was still being read) joins
 * the print; with no print the module never builds a vector layer.
 */
export const printing = new WeakSet<Window>();
/**
 * Teardowns for the print listeners, because the WeakSet above cannot survive
 * a plugin reload. Disable and re-enable and the module is evaluated afresh:
 * the set is empty, the listeners are added again, and the previous pair is
 * still on the window calling into the old module. Printing then fires both.
 *
 * Kept per window, and a window's entry leaves when that window closes: each
 * teardown holds its Window, so a flat list emptied only at unload kept every
 * closed popout that ever rendered an embed alive until the plugin went
 * (audit 58).
 */
const printDisarms = new Map<Window, Array<() => void>>();
/**
 * How many times a print actually asked for the vector layer.
 *
 * `beforeprint` is not guaranteed: an export that renders through its own
 * pipeline rather than the browser's print flow may never fire it, and the
 * symptom of that is indistinguishable by eye from a swap that fired and
 * didn't help. A count settles it in one export instead of another round of
 * inference from how the ink looks.
 */
let printSwaps = 0;

export function embedInkPrintSwaps(): number {
	return printSwaps;
}

/** A phone or tablet export built its ink (EmbedInkMobileExport.ts): it counts as a print swap, as a desktop print does. */
export function countPrintSwap(): void {
	printSwaps++;
}

/** Below this contrast against its page a pen stroke counts as unseen. */
const UNSEEN_CONTRAST = 1.5;

/** The r, g, b of a #rgb, #rrggbb or rgb()/rgba() colour, or null. */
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

/** Whether, on Keep original colors, a pen stroke has contrast under 1.5 to 1 against page. */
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

/** The notice for a PDF export, print or snip that leaves pen ink unseen on its page; true when it showed. */
export function noticeUnseenInk(strokes: readonly InkStroke[], page: string, x: "export" | "print" | "snip"): boolean {
	if (!hasUnseenInk(strokes, page)) return false;
	new Notice(tl("Handwriting: some ink can't be seen in this {x}. Ink color in exports is set to Keep original colors. Set it to Automatic and {x} again.", { x }));
	return true;
}

/** Where the unseen ink notice has shown: a phone or tablet export's div, one per export; else the window, one per print. */
const printNoticed = new WeakSet<Window | HTMLElement>();

/**
 * What the print vector layer is landing on.
 *
 * This layer exists ONLY while a print or an export is happening, and what it
 * lands on then is paper or a PDF page rather than the reading view's theme -
 * a print stylesheet drops the page to white whatever the editor looked like,
 * unless the export page setting gives Obsidian's Export to PDF a dark page
 * (`darkExportPage`). That is why the ink is made readable against the export's
 * page here and NOT against the body's background: the swap is the moment the
 * destination stops being the screen. Outside the swap this module paints
 * canvases, which are on-screen surfaces and are left alone.
 */
const PRINT_PAGE_WHITE = "#ffffff";

/** Reads the export page setting; the export commands wire it. */
let printPageSetting: () => unknown = () => undefined;

export function setPrintPageSetting(read: () => unknown): void {
	printPageSetting = read;
}

/** The page colour each dark note export window paints. */
const printPages = new WeakMap<Window, string>();

/** The page the print ink in root's window lands on: that export window's dark page, else white. */
export function printInkPage(root: HTMLElement): string {
	const win = root.ownerDocument?.defaultView;
	return (win && printPages.get(win)) ?? PRINT_PAGE_WHITE;
}

/** On the export window's html and body while it exports a dark page; styles.css paints the print page from it. */
const DARK_EXPORT_CLASS = "handwriting-dark-export";
/** The two values read under the dark class, which styles.css pins on the print page. */
const DARK_EXPORT_BLEND = "--handwriting-export-blend";
const DARK_EXPORT_CODE = "--handwriting-export-code";
/** Which page the print ink was made readable on: the page colour read, or the dark export page. */
const INK_PAGE_ATTR = "data-handwriting-ink-page";

/** Obsidian's desktop Export to PDF window, when the export page setting is dark: the page takes the dark theme. */
function darkExportPage(win: Window): void {
	if (Platform.isMobileApp || exportPageNow(printPageSetting()) !== "dark" || win.matchMedia?.("print")?.matches === true) return;
	const body = win.document?.body;
	if (!body?.querySelector?.(":scope > div.print")) return;
	body.classList.remove("theme-light");
	body.classList.add("theme-dark");
	const css = win.getComputedStyle(body);
	const blend = css.getPropertyValue("--highlight-mix-blend-mode").trim();
	const code = css.getPropertyValue("--code-background").trim();
	const probe = body.createDiv();
	probe.setCssProps({ color: "var(--background-primary)" });
	const read = win.getComputedStyle(probe).color;
	probe.remove();
	// The fallback is for the ink only; the page itself is always painted from the theme variable.
	const readOk = isOpaqueInkColor(read);
	printPages.set(win, readOk ? read : EXPORT_PAGE_DARK);
	body.setCssProps({ [DARK_EXPORT_BLEND]: blend, [DARK_EXPORT_CODE]: code });
	body.setAttribute(INK_PAGE_ATTR, readOk ? "read" : "fallback");
	body.classList.add(DARK_EXPORT_CLASS);
	win.document.documentElement?.classList?.add?.(DARK_EXPORT_CLASS);
}

/** The export ended or its window went: the class, the two values, the ink page mark and the held page come off. */
function endDarkExportPage(win: Window): void {
	printPages.delete(win);
	win.document?.documentElement?.classList?.remove?.(DARK_EXPORT_CLASS);
	const body = win.document?.body;
	if (!body?.classList?.contains?.(DARK_EXPORT_CLASS)) return;
	body.classList.remove(DARK_EXPORT_CLASS);
	body.setCssProps({ [DARK_EXPORT_BLEND]: "", [DARK_EXPORT_CODE]: "" });
	body.removeAttribute(INK_PAGE_ATTR);
}

/** The text of the export's diagnostic line, left here for `embedInkDiagLine` (see `noteExport`). */
export let printNote = "";

/**
 * Canvas on screen, vector on paper.
 *
 * The two representations are good at opposite things and the choice is not a
 * compromise, it is a switch. A canvas costs what the PAGE costs - ten strokes
 * and ten thousand render identically - so no amount of drawing can slow a
 * note down, which is the only acceptable behaviour for a surface people are
 * meant to draw freely on. But a canvas is a fixed grid of pixels, and a
 * printer wants a resolution nobody knew at render time, so ink came out of a
 * PDF visibly soft beside the text.
 *
 * Vector has exactly the inverse profile: nothing to choose a resolution for,
 * and a cost that grows with how much was drawn. So it exists only while a
 * print is actually happening - built on `beforeprint`, dropped on
 * `afterprint`, never present during ordinary use.
 *
 * If a print path never fires these events, nothing swaps and the canvas is
 * printed as it was drawn on screen; with the on-screen switch on, that print
 * carries the screen's colours.
 */
export function armPrintSwap(win: Window): void {
	if (printArmed.has(win)) return;
	printArmed.add(win);
	const disarms: Array<() => void> = [];
	printDisarms.set(win, disarms);
	darkExportPage(win);
	// The fail path: the window closes, or the plugin unloads, with no afterprint.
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
	// Second trigger, because the first is unreliable. A print stylesheet
	// becoming active is a media-query change, and some print paths flip that
	// without ever dispatching beforeprint. Both are idempotent: whichever
	// arrives first builds the layer and the other finds it already there.
	const mq = win.matchMedia?.("print");
	const onMq = (e: MediaQueryListEvent) => usePrintVector(e.matches, win);
	mq?.addEventListener?.("change", onMq);
	if (mq) disarms.push(() => mq.removeEventListener?.("change", onMq));
	// The phone and tablet export fires neither: its own triggers (EmbedInkMobileExport.ts), on the mobile app only.
	const mobile = armMobileExport(win);
	if (mobile) disarms.push(mobile);
	// A popout closing lets go of its window here, not at plugin unload.
	// pagehide rather than unload: it fires on every close, and Chromium is
	// retiring unload.
	const onClose = () => {
		printing.delete(win);
		printDisarms.delete(win);
		// A window that outlives pagehide (kept for back/forward) arms again
		// at its next embed.
		printArmed.delete(win);
		for (const d of disarms) d();
	};
	win.addEventListener("pagehide", onClose);
	disarms.push(() => win.removeEventListener("pagehide", onClose));
}

/**
 * Whether a note shows Infinite Canvas now: its own choice, else the global one, as the overlay answers it. Wired by
 * the note surface beside the strokes provider; null (no answer) keeps every note on today's rule.
 */
let canvasNoteFor: ((path: string) => boolean) | null = null;

export function initEmbedInkPrintCanvas(provider: ((path: string) => boolean) | null): void {
	canvasNoteFor = provider;
}

/** Drop the print listeners at unload, so a reload cannot leave a pair behind. */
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

/**
 * The app's value for a font override nobody chose (app.css 1.15.1: --font-text-override and --font-print-override are
 * "??" until Appearance sets a font, and app.js writes a chosen text font to both).
 */
const APP_DEFAULT_FONT = "\"??\"";
/** Export divs holding the note's font inline for the print now running. */
const noteFonts = new Set<HTMLElement>();

/**
 * An export with ink prints its text in the font the note shows: the whole export, embedded notes too. The app's print
 * media rule sets body --font-text to its print chain
 * (Arial with no font chosen), so the text re-wraps under the ink, which was placed against the screen font. The screen
 * value is read on the export div in screen media, before the fit measures the text, and set inline on the div, where
 * it wins over the body's print value for everything inside.
 *
 * Nothing is written outside an export div (an open note keeps its font), when the div has its own inline --font-text,
 * when a print font is chosen or set by a snippet (--font-print-override is not the app's default: that font prints, as
 * before), or when the screen value is empty. Once per div: the first inked root writes it, every later one finds it held.
 */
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

/**
 * The print is over: each held div's inline font comes off. Only a value this module wrote is held, so a div's own value
 * is never touched. Not per root: the mobile build takes a root off before it builds it again.
 */
function releaseNoteFonts(): void {
	for (const div of noteFonts) div.style.removeProperty("--font-text");
	noteFonts.clear();
}

/** A PDF embed's span, as the app's print rule names it (app.css 1.15.1: `.pdf-embed:not(.canvas-node-content){max-height:80vh}`). */
const PDF_EMBED_SEL = ".pdf-embed:not(.canvas-node-content)";

/** PDF embeds held at their screen height for the print now running: the root that held each, its style attribute before and after. */
const heldEmbeds = new Map<HTMLElement, { root: HTMLElement; before: string | null; ours: string | null }>();

/**
 * Where ink is at stake, a PDF embed prints at the height it shows. In print media the app caps a PDF embed at 80vh, so on
 * US Letter (either way up) the embed prints shorter than the screen it was drawn on, and every word under it rises while
 * the ink cut from the screen does not: the ink in its block (one strip per block, placed from the block's top), and with
 * no strips cut (the one box) the ink in every block below it. Its max-height is read here in screen media, the value the
 * screen shows, and set inline on its span, where it beats the print rule; the span keeps it in the phone and tablet
 * export's string, the line written as a div included.
 *
 * Set at the screen call only (beforeprint on the desktop, the build on a phone or tablet), like the block holds: the print
 * takes its page count as the media flips, so a height grown later would leave the foot of the note unprinted. A print
 * that never ran a screen call is left as it was.
 *
 * Only in an export div, only where the root's drawn ink reaches below the embed's top (in any block: whether the strips are
 * cut is known only at the print-media call), only where the span has no inline max-height of its own (a snippet's or a
 * user's value prints, as before), and once per span: a span another root holds is left to that root. Every PDF embed in
 * the root, nested ones too (a callout, a list, an embedded note).
 */
function holdEmbedHeights(root: HTMLElement, layer: SVGSVGElement, strokes: readonly InkStroke[], zoom: number, box: { y: number; h: number }): void {
	for (const span of heldEmbeds.keys()) if (!span.isConnected) heldEmbeds.delete(span);
	if (!exportDivOf(root) || printMedia(root) || strokes.length === 0 || !(box.h > 0)) return;
	const spans = Array.from(root.querySelectorAll<HTMLElement>(PDF_EMBED_SEL));
	if (spans.length === 0) return;
	// The layer's px against the page's: the svg is `box.h` px tall and is drawn at the zoom it sits under.
	const at = layer.getBoundingClientRect();
	if (!(at.height > 0)) return;
	const scale = at.height / box.h;
	let foot = -Infinity;
	for (const s of strokes) foot = Math.max(foot, drawnRowsOf(s).bottom * zoom);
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

/**
 * Each held span gets its style attribute back as it was, byte for byte; one root's (it is taken off or its ink went), or
 * every one (the print is over). A span whose style changed since the hold loses only the max-height this module set.
 */
function releaseEmbedHeights(root?: HTMLElement): void {
	for (const [span, held] of heldEmbeds) {
		if (root && held.root !== root) continue;
		heldEmbeds.delete(span);
		if (span.getAttribute("style") !== held.ours) span.style.removeProperty("max-height");
		else if (held.before === null) span.removeAttribute("style");
		else span.setAttribute("style", held.before);
	}
}

/**
 * One root's print layer: built from the ink as it is now, or taken away.
 * Called for every root when a print starts or ends, for a root whose ink
 * changes under a print that is running (its canvas is hidden then, so the
 * vector layer is the picture), and for a root that attaches mid-print.
 *
 * A root inside a phone or tablet export is built by `buildMobileExport`, a repaint's call included: that build cuts the
 * strips at once (`mobileCut`), since the native side pages the layout after the page is taken and no print-media call
 * follows to cut them.
 */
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
		// Back on screen: the print's room comes off and a reading view's scroll room returns.
		if (canvas) {
			reserveLeft(root);
			anchorLayer(root, canvas);
		}
		return;
	}
	const all = strokesFor ? strokesFor(path) : [];
	const box = embedInkBounds(all);
	if (all.length === 0 || box.w <= 0 || box.h <= 0) {
		// The last stroke went while the print ran: the vector layer goes too, and with no ink no embed is held for it.
		existing?.remove();
		releasePrintStrips(root);
		releaseEmbedHeights(root);
		// The fold is given back: a kept run's room, held for it until now, has no ink left to keep.
		releaseBlankRoom(root);
		return;
	}
	// One unseen ink notice per print, or per phone or tablet export however many builds it gets, on the page this root's ink lands on.
	const noticed = mobileExportDiv(root) ?? root.ownerDocument?.defaultView;
	if (noticed && !printNoticed.has(noticed) && noticeUnseenInk(all, printInkPage(root), "print")) printNoticed.add(noticed);
	// This export has ink: its text prints in the note's font, set before anything below measures the text.
	holdNoteFont(root);
	// The ink at its text's size, as the canvas draws it (`inkZoomOf`): px per world unit. Read before the fit.
	const zoom = inkZoomOf(root, path);
	// The ink's side edges as it will be drawn: an attached group's member is placed sideways by its group's move (dx), so the
	// fit and the reach are measured from the placed strokes. Their sideways move does not wait on the column width; their
	// tops do, and they are placed again below once it holds.
	const across = placeStrokes(root, all, undefined, zoom, path).strokes;
	const acrossBox = embedInkBounds(across);
	// An Infinite Canvas note can hold ink anywhere. While all of it lies on the text's pages the note prints as any note does
	// (the width fit of all the ink, the room grown for it). Once ink leaves those pages the export is one page: the text and every
	// stroke are fitted together, as Fit shows them (`wantsOnePage`). The screen call lays the text out at the column width first,
	// so its foot is read as it will print.
	const onCanvas = canvasNoteFor?.(path) === true;
	let spans: number | null | undefined = onCanvas ? holdPrintSpans(root, path, mobileCut) : undefined;
	const foot = onCanvas ? textFoot(root) : null;
	// The print-media call keeps the layout the screen call chose; a print with no screen call keeps the plain layout.
	const chosen = onCanvas ? printFits.get(root)?.onePage === true : false;
	// Ink left of the text is on the page: the container is padded by the reach. Ink above the text likewise, once it is placed.
	const reachLeft = chosen ? Math.max(0, -embedInkBounds(across, zoom).x) : 0;
	// Before the layer is anchored: the text re-wraps at the column width, so the first block is measured after.
	// The ink's right edge is the placed one (a member's sideways move counted), drawn at the zoom.
	const fit = fitPrintColumn(root, path, (acrossBox.x + acrossBox.w) * zoom, reachLeft);
	spans = fit ? null : spans !== undefined ? spans : holdPrintSpans(root, path, mobileCut);
	holdReach(root, reachLeft, 0);
	// Placed once the column width holds. The print-media call has paged the layout, and a block on a later page reads a
	// top that includes the room left at the foot of the page before it: there the tops held before paging are used.
	const held = fit ? printSpans.get(root) : undefined;
	const blocks = held ? printBlocks(root) : [];
	const strokes = placeStrokes(root, all, held && blocks.length === held.tops.length ? { blocks, tops: held.tops } : undefined, zoom, path).strokes;
	// At the screen call, before paging: where each stroke stands, so the strips can tell how far paging moved it (`buildPrintStrips`).
	// A desktop print places on the tops just held, the first block at 0: a stroke placed by its line reads `lead` higher.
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
	// The placed ink's right edge and its reach left of the text, px at the zoom: what the screen call decides the layout on.
	const placedBox = embedInkBounds(strokes);
	const placedRight = (placedBox.x + placedBox.w) * zoom, placedReach = Math.max(0, -embedInkBounds(strokes, zoom).x);
	// The layer's box in px, as the canvas's; the viewBox is that box in world units, so the svg draws them at the zoom.
	const { x, y, w, h } = embedInkBounds(strokes, zoom);
	layerOrigins.set(root, { x, y });
	// createElementNS, not createEl: an <svg> built as an HTML element is
	// an unknown tag that renders nothing.
	const svg = existing ?? root.ownerDocument.createElementNS(SVG_NS, "svg");
	svg.setAttribute("class", "handwriting-embed-ink");
	svg.setAttribute("aria-hidden", "true");
	svg.setAttribute("viewBox", `${x / zoom} ${y / zoom} ${w / zoom} ${h / zoom}`);
	svg.setAttribute("width", `${w}`);
	svg.setAttribute("height", `${h}`);
	// Built as elements rather than markup. The content is safe either
	// way - colours pass through normalizeInkColor and the rest is
	// formatted numbers - but assigning markup is flagged on sight by
	// the community review, and building nodes costs nothing here.
	while (svg.firstChild) svg.removeChild(svg.firstChild);
	appendInk(root, svg, strokes);
	if (!existing) root.appendChild(svg);
	// A print lays the page out at the paper's width, so the room is measured again.
	reserveLeft(root);
	holdReach(root, reachLeft, chosen ? Math.max(0, -y) : 0);
	anchorLayer(root, svg);
	// Again here: a print lays the page out anew, and a title that wraps at
	// the paper's width moves the layer down after the paint grew the room.
	growPrintContainer(root, svg, h);
	// The screen call decides the layout once the layer stands and the room is grown; ink that left the text's pages pads the
	// container by its reach, and the layer is placed again inside the padding.
	let onePage = chosen;
	if (!fit && onCanvas && foot !== null) {
		const inkFoot = Number.parseFloat(root.style.minHeight ?? "");
		const shown = inkReachOf(strokes, zoom);
		onePage = wantsOnePage(root, path, { x: shown.x, y: shown.y, bottom: Number.isFinite(inkFoot) ? inkFoot : y + h, right: placedRight }, foot);
		const heldFit = printFits.get(root);
		if (heldFit) heldFit.onePage = onePage;
		if (onePage !== chosen) {
			holdReach(root, onePage ? placedReach : 0, onePage ? Math.max(0, -y) : 0);
			anchorLayer(root, svg);
			growPrintContainer(root, svg, h);
		}
	}
	// At the screen call, the layer placed: a PDF embed above drawn ink keeps its screen height in print (`holdEmbedHeights`).
	holdEmbedHeights(root, svg, strokes, zoom, { y, h });
	// At the screen call, the last layout step before the zoom: the container's end moves down the pages with the ink.
	if (!fit && !mobileCut && !onePage) holdInkEnd(root, svg, h);
	// The print-media call is the one that has paged the layout: the ink is cut into one strip per block then. A phone or
	// tablet export has no such call: its build cuts here, at the screen call, from the spans just held.
	const strips = fit || mobileCut ? buildPrintStrips(root, svg, { x, y, w, h }, strokes, zoom, mobileCut, held ? 0 : printSpans.get(root)?.lead ?? 0) : 0;
	// At the print-media call, the strips cut: the container ends at the ink's foot as the print lays it out.
	if (fit && !mobileCut && !onePage && strips > 0) fitInkEnd(root);
	canvas?.setCssStyles({ display: "none" });
	// At the screen call (no fit yet), after the layer is placed from the unzoomed flow: the zoom for the page count.
	const screened = fit ? null : holdScreenZoom(root, path, placedRight, onePage && foot !== null ? { reachLeft: placedReach, reachTop: Math.max(0, -y), foot } : undefined);
	noteExport(root, path, fit ?? screened, spans, strips);
}

/** The foot of a note's text, px from its container's top: read once, before a reach pads the container, and held to the print's end. */
const printFoots = new WeakMap<HTMLElement, number>();

/**
 * The foot of a canvas note's text in a print container, px from the container's top: the bottom of its last laid-out block
 * (the title's with no block, 0 with neither), read once and held to the print's end. The text's own, never the container's
 * box: in the app the print container is a fixed height (800 px for any note) that a long text runs past, and the box also
 * takes in the room grown for the ink. Not the scroll height either: the canvas the paint laid out, as tall as the ink,
 * overflows the box and would count in it. Null with no print container.
 */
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

/** Obsidian's print container: a `.markdown-preview-view` with no sizer (see `printAnchor`). */
export function isPrintContainer(root: HTMLElement): boolean {
	return root.classList?.contains("markdown-preview-view") === true && anchorSizer(root) === null;
}

/** What a print changed on its container: the inline width and zoom it had, and the paper it measured. */
interface PrintFit {
	width: string;
	zoom: string;
	overflow: string;
	/** The container's own width before the print changed it: the paper, padding and scrollbar included. */
	paper: number;
	/** Left plus right padding, px. */
	pad: number;
	/** The left and top padding the theme gives, px, and the inline values the container had; a canvas note's reach pads on top of them. */
	padLeft: number;
	/** The right padding the theme gives, px. */
	padRight: number;
	padTop: number;
	paddingLeft: string;
	paddingTop: string;
	/** The width the print lays the container out at before any reach, and whether it is a border box (the padding counts in it). */
	layoutWidth: number;
	borderBox: boolean;
	/** Room a canvas note's ink needs left of and above its text, px: the container is padded by it. */
	reachLeft: number;
	reachTop: number;
	/** The zoom the screen call set from the viewport (see `holdScreenZoom`); the print-media call keeps it. Unset: no screen call fitted. */
	screenZoom?: number;
	/** The paper's width in px the screen call computed from the export dialog's settings; the print-media call checks the measured paper against it. */
	screenPaper?: number;
	/** A canvas note whose ink left the text's pages: the screen call chose the one-page layout, the print-media call keeps it. */
	onePage?: boolean;
	/** The one-page box's height in px the screen call fitted to the saved page's height, and that height; unset for a width fit. */
	screenTall?: number;
	screenPage?: number;
}

const printFits = new WeakMap<HTMLElement, PrintFit>();

/**
 * Lay the container out at the column width and keep it there until the print ends.
 *
 * The print counts its pages from the layout it makes as the media flips, before the print-media call can change
 * anything, and prints nothing past that count. A container still as wide as the paper at that moment counts fewer
 * lines than the column's width wraps to, so the last lines of a long note were lost. The screen call therefore sets
 * the width (and no scrollbar: it would take 15 px off the text width) and the print-media call only adds the zoom.
 * The container's own width, zoom and overflow are held for `releasePrintFit`; the paper is read at the print-media
 * call (`paper` 0 until then).
 */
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

/** Room kept around the ink inside the shrunk page, px (right and below it; left and above it where it reaches past the text). */
const PRINT_INK_PAD = 16;

/**
 * Pad a canvas note's print container by the room its ink needs left of and above the text, so the layer's origin, which lies
 * at the ink's own left and top, falls on the page and not off it. The text stays where it is relative to the first block; the
 * anchor moves with the padding. The container's own width grows by the left reach when it is a border box. Idempotent: the
 * theme's padding and the width are the ones held by `holdPrintLayout`, a reach of 0 puts them back, and `releasePrintFit`
 * gives them back at the print's end.
 */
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

/**
 * Whether a canvas note's ink has left the pages its text makes, so the note exports as one page. At the screen call, with the
 * layer placed and the container grown to its foot. Ink at x or y of at least minus the print pad, whose bottom is at most the
 * text's foot plus one page's height at the width fit's zoom, is on the text's pages. Anything else is not. Without the export
 * dialog's settings the page's size is not known, and the note keeps the plain layout.
 */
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
		// The config is unofficial API: a provider that throws is no settings.
	}
	const paper = paperWidthFor(saved);
	const page = paperHeightFor(saved);
	if (paper === null || page === null) return false;
	return printOnePage({
		column, padLeft: held.padLeft, padRight: held.padRight, textTop: 0, paper, page, inkRight: ink.right,
		drawnLeft: ink.x, drawnTop: ink.y, placedLeft: 0, placedTop: 0, inkFoot: ink.bottom, textFoot: foot,
	});
}

/** A canvas note's print, px: column, padding, page area, ink and text feet below the text's top, `textTop` below the page's top. */
export interface PrintPageGeometry {
	column: number;
	padLeft: number;
	padRight: number;
	textTop: number;
	paper: number;
	/** The page area's height; null when unknown: never one page. */
	page: number | null;
	inkRight: number;
	/** The drawn ink's reach left of and above the text (`inkReachOf`), and the placed boxes': 0 or less. */
	drawnLeft: number;
	drawnTop: number;
	placedLeft: number;
	placedTop: number;
	inkFoot: number;
	textFoot: number;
	/** The ink's foot from the page's top where the one-page layout has measured it; else the text's top, the reach and `inkFoot`. */
	inkBottom?: number;
}

/** Whether the print is one page: drawn ink past the pad left of or above the text, or below the text's pages at the width fit. */
export function printOnePage(g: PrintPageGeometry): boolean {
	if (g.page === null) return false;
	if (g.drawnLeft < -PRINT_INK_PAD || g.drawnTop < -PRINT_INK_PAD) return true;
	const widthZoom = Math.min(1, g.paper / printWidthOf(g.padLeft + g.padRight, g.column, g.inkRight, 0));
	return g.inkFoot > g.textFoot + g.page / widthZoom;
}

/** The print's zoom: the width fit, the reach padded on one page, and there the one page's height (`tall`) fitted to the page. */
export function printPageZoom(g: PrintPageGeometry, onePage: boolean): { widthZoom: number; zoom: number; tall: number; reachLeft: number; reachTop: number } {
	const pad = g.padLeft + g.padRight;
	const widthZoom = Math.min(1, g.paper / printWidthOf(pad, g.column, g.inkRight, 0));
	const reachLeft = onePage ? Math.max(0, -g.placedLeft) : 0, reachTop = onePage ? Math.max(0, -g.placedTop) : 0;
	let zoom = Math.min(1, g.paper / printWidthOf(pad, g.column, g.inkRight, reachLeft));
	let tall = 0;
	if (onePage) {
		tall = Math.max(g.textTop + g.textFoot + reachTop, (g.inkBottom ?? g.textTop + reachTop + g.inkFoot) + PRINT_INK_PAD) + (reachTop > 0 ? PRINT_INK_PAD : 0);
		if (g.page !== null && tall > 0) zoom = Math.min(zoom, g.page / tall);
	}
	return { widthZoom, zoom, tall, reachLeft, reachTop };
}

/** The export's whole fit for a canvas note: one page or not, the zooms, the one page's height and the reach it pads. */
export function printPageFit(g: PrintPageGeometry): { onePage: boolean; widthZoom: number; zoom: number; tall: number; reachLeft: number; reachTop: number } {
	const onePage = printOnePage(g);
	return { onePage, ...printPageZoom(g, onePage) };
}

/**
 * How far the drawn ink reaches left of and above the layer's origin, px at `zoom`: each stroke's points widened by the half
 * width its pen can draw at most. The stored box is padded by twice the stroke's width, four times the highlighter's drawn
 * reach, so a highlight over a line's first word read as ink off the text's pages. Both bound the drawn ink, so each stroke
 * counts the tighter of the two. Only the one-page choice reads this; the layer and its padding keep the stored box.
 */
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

/** Half the width a stroke's pen can draw at most, world units: how far its drawn ink reaches past its points. */
function drawnHalfOf(s: InkStroke): number {
	const shape = shapeFor(s.tool === "highlighter", s.pressureProfile);
	return Math.max(0.5, (s.width * Math.max(shape.minWidthFactor, shape.maxWidthFactor, shape.pressureOffWidthFactor)) / 2);
}

/** The rows a stroke's drawn ink covers, world units: its points widened by the half width, the tighter of that and its box. */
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

/** The width a fit has to hold: the container's padding, the room left of the text, and the column or the ink past it. */
function wantedWidth(held: PrintFit, column: number, inkRight: number, reachLeft: number): number {
	return printWidthOf(held.pad, column, inkRight, reachLeft);
}

/** `wantedWidth` from the padding's sum. */
function printWidthOf(pad: number, column: number, inkRight: number, reachLeft: number): number {
	return pad + reachLeft + (reachLeft > 0 ? PRINT_INK_PAD : 0) + Math.max(column, inkRight + PRINT_INK_PAD);
}

/**
 * Print the note the way it looked on screen, shrunk to the paper.
 *
 * Ink is stored against the editor's text column, so it only stays under its
 * words if the text wraps where it wrapped on screen. The print container is
 * as wide as the paper (739 px on Letter with 0.4 in margins against a 700 px
 * column), so every paragraph that re-wrapped pushed the words below it down
 * and away from their ink. The container is therefore laid out at the column
 * width the note surface reports and `zoom`ed down to the paper; wide ink
 * counts toward what has to fit. A paper wider than the layout keeps full
 * size. With no column width to report (no editor shows the note) the
 * container is left as it is. `releasePrintFit` puts both properties back.
 *
 * The paper is the container's width in the PRINT layout. `beforeprint` fires
 * while the page is still laid out for the screen (Chromium 151: 816 px where
 * Letter with 0.4 in margins prints 742), so only a call made with the print
 * media on measures; the earlier one leaves the container alone and the media
 * change that follows does the work.
 *
 * Only a print container with a box is touched, and only at a print; nothing
 * on screen reads or writes this.
 */
function fitPrintColumn(root: HTMLElement, path: string, inkRight: number, reachLeft = 0): PrintFitInfo | null {
	if (!isPrintContainer(root) || !root.offsetParent || !columnWidthFor || !printMedia(root)) return null;
	const column = printColumnFor(path);
	if (column === null || !Number.isFinite(column) || column <= 0) return null;
	let held = printFits.get(root) ?? holdPrintLayout(root, column);
	if (held.paper <= 0) {
		// The screen call already set the column's width, so the paper is read with the container's own width back for
		// this one read, then the column's width returns.
		const ours = root.style.width;
		const oursZoom = root.style.zoom;
		if (held.width) root.style.width = held.width;
		else root.style.removeProperty("width");
		// The paper is the container's width unzoomed: the screen call's zoom comes off for this one read.
		root.style.removeProperty("zoom");
		held.paper = root.offsetWidth;
		root.style.width = ours;
		if (oursZoom) root.style.zoom = oursZoom;
	}
	const wanted = wantedWidth(held, column, inkRight, reachLeft);
	// The screen call's zoom stands: the print counted its pages from the layout at the flip, and a zoom grown or shrunk
	// after that leaves a blank page or clips the right edge. Only a print that had no screen call (the media came first)
	// takes its zoom from the paper it measures here.
	const exact = held.paper > 0 ? Math.min(1, held.paper / wanted) : 1;
	// The computed paper stands only while the measured one is at least as wide (a px of rounding aside); a narrower paper (the
	// settings were stale, or the margin's inches differ) takes the exact zoom, which never clips: a blank page is possible that once.
	const kept = held.screenZoom !== undefined && held.screenPaper !== undefined && held.paper + 1 >= held.screenPaper;
	let zoom = kept ? held.screenZoom! : exact;
	// A one-page fit was sized to the saved page's height. A measured paper that is another page of the dialog's (the settings were
	// stale: landscape printed against portrait saved, Letter against A4) may be a shorter page, and the kept zoom would spill the one
	// page onto a second. The height is not measurable here, so it is the shortest dialog page this wide; the zoom refits to it.
	if (held.screenTall !== undefined && held.screenPage !== undefined && held.paper > 0) {
		const page = shortestPageFor(held.paper, held.screenPaper);
		if (page !== null && page + 1 < held.screenPage) zoom = Math.min(zoom, exact, page / held.screenTall);
	}
	if (zoom < 1) root.style.zoom = `${zoom}`;
	else if (held.zoom) root.style.zoom = held.zoom;
	else root.style.removeProperty("zoom");
	return { column, paper: held.paper, zoom, screenZoom: held.screenZoom, expected: held.screenPaper };
}

/**
 * What Obsidian's export dialog last saved ("pdfExportSettings": pageSize, landscape, margin, downscalePercent), or null.
 * Wired once at plugin load; null with no provider. The shape is unofficial, so every field is checked at use.
 */
let paperSettingsFor: (() => unknown) | null = null;

export function initEmbedInkPrintPaper(provider: (() => unknown) | null): void {
	paperSettingsFor = provider;
}

/** The dialog's saved settings as the provider gives them now, or null with no provider or one that throws. */
export function savedPaperSettings(): unknown {
	try {
		return paperSettingsFor ? paperSettingsFor() : null;
	} catch {
		// The config is unofficial API: a provider that throws is no settings.
		return null;
	}
}

/** Page sizes the export dialog offers, in inches (portrait width, height). */
const PAGE_INCHES: Record<string, readonly [number, number]> = {
	A3: [11.69, 16.54],
	A4: [8.27, 11.69],
	A5: [5.83, 8.27],
	Legal: [8.5, 14],
	Letter: [8.5, 11],
	Tabloid: [11, 17],
};

/** The dialog's margin codes ("0" default, "2" minimal, "1" none) and a side's inches. */
const MARGIN_INCHES: Record<string, number> = { "0": 0.4, "2": 0.16, "1": 0 };

/** The dialog's saved settings as numbers, or null when the settings are missing or any field is not one the dialog writes. */
function paperSettings(raw: unknown): { size: readonly [number, number]; margin: number; landscape: boolean; scale: number } | null {
	if (typeof raw !== "object" || raw === null) return null;
	const o = raw as Record<string, unknown>;
	const size = typeof o.pageSize === "string" && Object.prototype.hasOwnProperty.call(PAGE_INCHES, o.pageSize) ? PAGE_INCHES[o.pageSize] : undefined;
	const margin = typeof o.margin === "string" && Object.prototype.hasOwnProperty.call(MARGIN_INCHES, o.margin) ? MARGIN_INCHES[o.margin] : undefined;
	const percent = o.downscalePercent;
	if (!size || margin === undefined || typeof o.landscape !== "boolean" || typeof percent !== "number" || !Number.isFinite(percent) || percent <= 0) return null;
	return { size, margin, landscape: o.landscape, scale: Math.min(2, Math.max(0.1, percent / 100)) };
}

/**
 * The page area's width in css px that a print with these settings lays out: the paper's width at 96 px an inch (the height when
 * landscape) less two margins, over the downscale (the dialog's percent as a scale, 0.1 to 2 as Obsidian clamps it). Null when
 * the settings are missing or any field is not one the dialog writes.
 */
export function paperWidthFor(raw: unknown): number | null {
	const o = paperSettings(raw);
	return o ? ((o.landscape ? o.size[1] : o.size[0]) - 2 * o.margin) * 96 / o.scale : null;
}

/** The PDF page's height, css px: as `paperHeightFor`, but margin "2" prints with margins 0, so its page is the whole sheet tall. */
export function printedPageHeightFor(raw: unknown): number | null {
	const o = paperSettings(raw);
	if (!o) return null;
	const margin = (raw as Record<string, unknown>).margin === "2" ? 0 : o.margin;
	return ((o.landscape ? o.size[0] : o.size[1]) - 2 * margin) * 96 / o.scale;
}

/** How far a measured paper may sit from a computed one and still be that page: the print layout's own rounding (742 for 739). */
const PAPER_MATCH_PX = 8;

/**
 * The page area's height, px, of the shortest page the export dialog offers whose width is the measured paper's, under the saved
 * settings' margin and scale; null when the measured paper is the saved one (`saved`, its computed width) or no page matches.
 */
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

/** The page area's height, from the same settings as `paperWidthFor`: the other side of the paper, less two margins, over the downscale. */
export function paperHeightFor(raw: unknown): number | null {
	const o = paperSettings(raw);
	return o ? ((o.landscape ? o.size[0] : o.size[1]) - 2 * o.margin) * 96 / o.scale : null;
}

/**
 * Phase 1 of the fit, at the screen call: the zoom the text prints at.
 *
 * The print takes its page count from the layout it makes as the media flips, before the print-media call can change
 * anything. A zoom first set in the print-media call shrinks content the pages were counted without, and the count has a
 * blank page at the foot (measured: forcing the zoom to 1 clears all three blanks of the control). The paper is not
 * measurable at the screen call (the window's viewport is the window's, not the paper's), so it is computed from the
 * export dialog's saved settings (`paperWidthFor`) and the zoom is set here with the column width; the print-media
 * call measures the paper and keeps this zoom while the measured paper is at least as wide.
 * Nothing is set when the settings cannot be read: the print-media call then zooms to what it measures, as before.
 * Returns what was decided, for the export line, or null.
 */
function holdScreenZoom(root: HTMLElement, path: string, inkRight: number, canvas?: { reachLeft: number; reachTop: number; foot: number }): PrintFitInfo | null {
	if (!isPrintContainer(root) || !root.offsetParent || !columnWidthFor || printMedia(root)) return null;
	const column = printColumnFor(path);
	if (column === null || !Number.isFinite(column) || column <= 0) return null;
	let saved: unknown = null;
	try {
		saved = paperSettingsFor ? paperSettingsFor() : null;
	} catch {
		// The config is unofficial API: a provider that throws is no settings.
	}
	const paper = paperWidthFor(saved);
	if (paper === null) return null;
	const held = printFits.get(root) ?? holdPrintLayout(root, column);
	held.screenTall = undefined;
	held.screenPage = undefined;
	// A canvas note whose ink left the text's pages is one page: the height decides too. The box runs from the container's top to the lower of the text's foot
	// (padded by the reach above it) and the ink's foot, which the container has just been grown to.
	const page = canvas ? paperHeightFor(saved) : null;
	const inkFoot = canvas ? Number.parseFloat(root.style.minHeight ?? "") : Number.NaN;
	const fit = printPageZoom({
		column, padLeft: held.padLeft, padRight: held.padRight, textTop: 0, paper, page, inkRight, drawnLeft: 0, drawnTop: 0,
		placedLeft: -(canvas?.reachLeft ?? 0), placedTop: -(canvas?.reachTop ?? 0), inkFoot: 0, textFoot: canvas?.foot ?? 0,
		inkBottom: Number.isFinite(inkFoot) ? inkFoot : Number.NEGATIVE_INFINITY,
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

/** What a fit measured, for the export's line. */
interface PrintFitInfo {
	column: number;
	paper: number;
	zoom: number;
	/** The zoom the screen call set, and the paper's width it computed from the export settings (see `holdScreenZoom`). */
	screenZoom?: number;
	expected?: number;
}

function printMedia(root: HTMLElement): boolean {
	return root.ownerDocument?.defaultView?.matchMedia?.("print")?.matches === true;
}

/** The blocks of the note in a print container: every child that is not the title, not one of our layers, and laid out. */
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

/** Each block's top relative to the first block, px, measured at the screen call (see `holdPrintSpans`); `lead` is the opening room above the first block. */
export const printSpans = new WeakMap<HTMLElement, { tops: number[]; lead: number }>();

/**
 * Phase 1 of a print: where each block of the note sits when the text flows at the column width, before any page.
 *
 * The print-media call comes after the layout has been paged, and a block that moved to the next page reads a top
 * that includes the space left at the foot of the page before it. The ink does not move with that space, so the
 * spans the ink is cut by must come from the flow before paging: this call, made at `beforeprint` (screen media,
 * one tall column), sets the container to the column width (`holdPrintLayout`, which stays until the print ends) and
 * reads every block's offset from the first block. Nothing is zoomed: the paper is not known until the media flips.
 * Returns the block count held, or null when nothing was measured (not a print container, no column width, a print
 * already in media). `whole`: a phone or tablet export, each block held whole (`holdBlockBoxes`).
 */
function holdPrintSpans(root: HTMLElement, path: string, whole = false): number | null {
	if (!isPrintContainer(root) || !root.offsetParent || !columnWidthFor || printMedia(root)) return null;
	const column = printColumnFor(path);
	if (column === null || !Number.isFinite(column) || column <= 0) return null;
	if (!printFits.has(root)) holdPrintLayout(root, column);
	releasePrintStrips(root);
	const blocks = printBlocks(root);
	const raw = blocks.map((b) => b.offsetTop);
	const tops = raw.map((top) => top - (raw[0] ?? 0));
	if (tops.length === 0) {
		printSpans.delete(root);
		return 0;
	}
	printSpans.set(root, { tops, lead: leadRoomOf(root, blocks[0]!) });
	holdBlockBoxes(root, blocks, tops, whole);
	// Each block's rows before paging, read after its room is folded in, as the print-media call reads them (`pageCuts`).
	for (const block of blocks) {
		const rows = rowMarks(block);
		if (rows) heldRows.set(block, rows);
		else heldRows.delete(block);
	}
	return tops.length;
}

/**
 * Make each block the box its strip is placed in. A block that holds a table is held whole; any other block breaks across
 * pages where the same note's with no ink does, and its strip is cut where the block is (`pageCuts`). A phone or tablet
 * export (`whole`) holds every block whole: the strips are cut before the native side pages the layout, and no later call
 * cuts them again.
 *
 * Set at the screen call: the print takes its page count from the layout it makes as the media flips. Inline, held and
 * given back at `releasePrintStrips`; it does not change the screen layout this call runs in. A kept run's room is held in
 * the block above it (`foldRoom`), at the same height, so the blocks below stay where they are. `tops` are the held tops.
 */
function holdBlockBoxes(root: HTMLElement, blocks: HTMLElement[], tops: readonly number[], whole = false): void {
	const held: PrintStrips = { blocks: [], strips: [], rooms: [], roomsBack: 0, whole };
	for (const block of blocks) {
		held.blocks.push({ el: block, position: block.style.position, breakInside: block.style.breakInside });
		// Held whole: every block of a phone or tablet export, and a block that holds a table.
		const keep = whole || block.tagName === "TABLE" || block.querySelector("table") !== null;
		block.setCssStyles(keep ? { position: "relative", breakInside: "avoid" } : { position: "relative" });
	}
	printStrips.set(root, held);
	// A kept run's room goes into the block above it, so it moves and breaks with that block.
	const above = new Set(blocksAboveRuns(root));
	for (let i = 0; i + 1 < blocks.length; i++) {
		if (!above.has(blocks[i]!)) continue;
		const fold = foldRoom(blocks[i]!, blocks[i + 1]!, tops[i + 1]!);
		if (fold) held.rooms.push(fold);
		else if (fold === null) held.roomsBack++;
	}
}

/** Margins set to 0 for a print, each with its own value and priority. */
interface HeldMargins {
	margins: Array<{ el: HTMLElement; prop: "margin-top" | "margin-bottom"; prev: string; priority: string }>;
	/** Elements that had no style attribute before ours. */
	bare: HTMLElement[];
}

/** A kept run's room held in the block above it for a print: the box, each margin set to 0 and its own value, the room's span. */
interface RoomFold extends HeldMargins {
	box: SVGSVGElement;
	/** The room's top, px in the held tops' frame, and its height. */
	top: number;
	h: number;
}

/** The margin a print holds a block's edge at. */
const PRINT_ZERO_MARGIN = "0px";

/** Set `el`'s margin `prop` to 0 as important, so a theme's important rule cannot beat it; its own value and priority kept in `held`. */
function zeroMargin(held: HeldMargins, el: HTMLElement, prop: "margin-top" | "margin-bottom"): void {
	if (!held.bare.includes(el) && el.getAttribute("style") === null) held.bare.push(el);
	held.margins.push({ el, prop, prev: el.style.getPropertyValue(prop), priority: el.style.getPropertyPriority(prop) });
	el.style.setProperty(prop, PRINT_ZERO_MARGIN, "important");
}

/** Give each held margin, its priority and style attribute back as it was. */
function giveBackMargins(held: HeldMargins): void {
	for (const m of [...held.margins].reverse()) {
		if (m.prev) m.el.style.setProperty(m.prop, m.prev, m.priority);
		else m.el.style.removeProperty(m.prop);
	}
	for (const el of held.bare) if (el.getAttribute("style") === "") el.removeAttribute("style");
}

/** `el` when it is a laid-out element of the text whose margin can reach its parent's edge, else null. */
function edgeChild(el: Element | null): HTMLElement | null {
	if (!el || isNotColumn(el) || el.classList.contains(STRIP_CLS) || el.classList.contains(ROOM_BOX_CLS)) return null;
	const display = el.ownerDocument?.defaultView?.getComputedStyle?.(el)?.display || "block";
	return display.startsWith("inline") || display === "contents" || display === "none" ? null : (el as HTMLElement);
}

/**
 * Hold the room between `a`, the block above a kept run, and `b`, the block below, inside `a`: every margin in the gap set
 * to 0 (a's and its last children's bottom, b's and its first children's top) and one empty in-flow svg of the gap's height
 * added as `a`'s last child. `b` must not move; if it does, everything is given back and null returned. Undefined when
 * there is no gap. `bTop` is b's held top.
 */
function foldRoom(a: HTMLElement, b: HTMLElement, bTop: number): RoomFold | null | undefined {
	// The gap and the move, read from the rects in layout px.
	const ra = a.getBoundingClientRect(), from = b.getBoundingClientRect().top;
	const gap = from - (ra.top + ra.height);
	let scale = ra.height > 0 && Math.abs(a.offsetHeight - ra.height) > 1 ? a.offsetHeight / ra.height : 1;
	let h = gap * scale;
	if (!(h > 0.5)) return undefined;
	const box = a.ownerDocument.createElementNS(SVG_NS, "svg");
	const fold: RoomFold = { box, margins: [], bare: [], top: bTop - h, h };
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
	a.appendChild(box);
	// The box's own rect over its set height is the zoom the rects are read at: off by over 0.05 px, the box is sized again by it.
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

/** Take a room's box off and give each margin and style attribute back as it was. */
function giveBackRoom(fold: RoomFold): void {
	fold.box.remove();
	giveBackMargins(fold);
}

/** What strips took over on one container: each block's own position and break-inside, the strips added, the rooms held. */
interface PrintStrips {
	blocks: Array<{ el: HTMLElement; position: string; breakInside: string }>;
	/** A phone or tablet export: every block is held whole and the print-media call cuts no strip. */
	whole: boolean;
	strips: Element[];
	rooms: RoomFold[];
	/** Rooms not held because holding them would have moved the block below. */
	roomsBack: number;
	/** The empty block after the last one that holds the container open to the ink's foot (`holdInkEnd`). */
	end?: HTMLElement;
	/** The margins under the last block's foot, set to 0 while the end block stands. */
	endMargins?: HeldMargins;
}

const printStrips = new WeakMap<HTMLElement, PrintStrips>();

/** Class of the per-block strips of the print ink layer (position and pointer events come from the stylesheet). */
const STRIP_CLS = "handwriting-embed-ink-strip";

/** Class on the one ink box while strips stand in its place (the stylesheet hides it). */
const STRIPPED_CLS = "is-stripped";

/** Px of room kept round a stroke's drawn rows when a phone or tablet strip picks its strokes: the edge's anti-aliasing. */
const DRAWN_SLACK_PX = 1;

/**
 * One strip: an svg whose viewBox is the span [start, end) of the layer, drawn from the strokes whose vertical extent
 * meets that span, in their own order (a stroke across a break is in both strips, each clipped by its viewBox). Built
 * from the strokes rather than copied from the layer, so a note of many blocks does not carry every path in every strip.
 * The box and the span are px; the strokes and the viewBox are world units, drawn at `zoom` px each as the layer is.
 * Null when no stroke meets the span.
 *
 * `drawnOnly` (a phone or tablet export): a stroke is in the strip only when its drawn ink, not its padded box, meets the
 * span. The div's zoom is written after the build, and at a deep downscale the zoomed blocks sit up to about half a page
 * px off their scaled places, so a stroke kept in the block above for its padding showed past that strip's clip: ink
 * twice. Ink that truly crosses a break stays in both strips.
 */
function buildStrip(root: HTMLElement, strokes: readonly InkStroke[], box: { x: number; y: number; w: number; h: number }, start: number, end: number, zoom: number, drawnOnly = false): SVGSVGElement | null {
	const strip = root.ownerDocument.createElementNS(SVG_NS, "svg");
	if (!drawSpan(root, strip, strokes, box, start, end, zoom, drawnOnly)) return null;
	strip.setAttribute("class", STRIP_CLS);
	strip.setAttribute("aria-hidden", "true");
	return strip;
}

/** Draw into `svg` the strokes that meet the layer's span [start, end), its viewBox that span (see `buildStrip`). False when none meets it. */
function drawSpan(root: HTMLElement, svg: SVGSVGElement, strokes: readonly InkStroke[], box: { x: number; y: number; w: number; h: number }, start: number, end: number, zoom: number, drawnOnly: boolean): boolean {
	const meeting = strokes.filter(drawnOnly
		? (s) => { const r = drawnRowsOf(s); return r.top * zoom - DRAWN_SLACK_PX <= end && r.bottom * zoom + DRAWN_SLACK_PX >= start; }
		: (s) => s.bbox.y * zoom <= end && (s.bbox.y + s.bbox.height) * zoom >= start);
	if (meeting.length === 0) return false;
	svg.setAttribute("viewBox", `${box.x / zoom} ${start / zoom} ${box.w / zoom} ${(end - start) / zoom}`);
	svg.setAttribute("width", `${box.w}`);
	svg.setAttribute("height", `${end - start}`);
	appendInk(root, svg, meeting);
	return true;
}

/**
 * Draw strokes into an svg: the highlighter runs in one translucent group under the pen strokes, each pen stroke its
 * own <path>. Chromium prints each path as one PDF fill; folded into runs, a heavily inked note printed as a few fills
 * of a million segments, which a PDF reader took seconds to draw (Untitled 1: 9 s in Obsidian's pdf.js).
 */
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

/** A row of a block's text: its box's top and foot, px from the block's top. `box`: a picture's or a frame's row (`ROW_BOXES`), `el` its element. */
interface RowMark {
	top: number;
	bottom: number;
	box?: true;
	el?: Element;
}

/** Each block's rows as the screen call read them, before paging (`holdPrintSpans`). */
const heldRows = new WeakMap<HTMLElement, RowMark[]>();

/** Boxes in a block's flow that hold no text of their own and take a row: a picture (an img, an inline svg, a canvas), a frame, a video. */
const ROW_BOXES = new Set(["IMG", "SVG", "CANVAS", "VIDEO", "IFRAME", "OBJECT", "EMBED"]);

/** Whether `el` is a `ROW_BOXES` box (an svg's tagName is lower case in an HTML document), not a host icon (svg.svg-icon). */
function rowBox(el: Element): boolean {
	return ROW_BOXES.has(el.tagName.toUpperCase()) && !el.classList?.contains("svg-icon");
}

/** Each stroke's top as the screen call placed it, world units, by id: what the print call's placement adds is the move its row took. */
const screenTops = new WeakMap<HTMLElement, Map<string, number>>();

/** Each anchored stroke's own top, world units, by id, where the screen call left it in place (`buildPrintStrips` placedBy). */
const screenStill = new WeakMap<HTMLElement, Map<string, number>>();

/** Whether `el`, or a box round it inside `block`, is out of the line flow: floated, or positioned absolute or fixed. */
function outOfFlow(el: Element, block: HTMLElement): boolean {
	const win = block.ownerDocument?.defaultView;
	if (typeof win?.getComputedStyle !== "function") return false;
	for (let n: Element | null = el; n && n !== block; n = n.parentElement) {
		const s = win.getComputedStyle(n);
		if ((s.cssFloat && s.cssFloat !== "none") || s.position === "absolute" || s.position === "fixed") return true;
	}
	return false;
}

/** Each text row of `block` and each picture or frame in its line flow (`ROW_BOXES`), in text order, layout px from its top; null where text cannot be measured. */
function rowMarks(block: HTMLElement): RowMark[] | null {
	const doc = block.ownerDocument;
	if (typeof doc?.createRange !== "function" || typeof doc.createTreeWalker !== "function") return null;
	const frame = block.getBoundingClientRect();
	if (!(frame.height > 0) || !(block.offsetHeight > 0)) return null;
	const diff = Math.abs(block.offsetHeight - frame.height);
	const scale = diff <= 1 ? 1 : block.offsetHeight / frame.height;
	const out: RowMark[] = [];
	// Heights apart by 1 px or less but not equal: the two-heights ratio is kept as the rows' other reading (`pageCuts`).
	if (diff > 0 && diff <= 1) rowsRatio.set(out, block.offsetHeight / frame.height);
	// 0x5 is NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, written out: a document without a window has no NodeFilter.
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

/** A block's rows read at scale 1 though its two heights differ: the factor that reads them at the two-heights ratio. */
const rowsRatio = new WeakMap<RowMark[], number>();

/**
 * Where the paged layout broke `block` across pages: each place a row moved down from where the screen call held it, as
 * the cut (px from the block's top before paging, between the last row that stayed and the first that moved) and how far
 * the rows from there down moved. Empty when no row moved, or when the rows read now are not the rows held (a row moved
 * up): the block's ink is then one strip, as before paging. Another count of rows is the text wrapped another way at print,
 * read by its lines (`wrapCuts`). A held picture or frame that gives no row now
 * (hidden at print) is passed over: the rows from it down may have moved up, and are cut there as well.
 * Rows with another reading (`rowsRatio`) are compared each way, and the reading with the fewest cuts is used.
 */
function pageCuts(block: HTMLElement): Array<{ at: number; by: number }> {
	const all = heldRows.get(block);
	const now = all ? rowMarks(block) : null;
	if (!all || !now) return [];
	// The held pictures and frames read now: the rows compared.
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

/** The rows as read, then at their other reading where `rowsRatio` holds one. */
function rowReadings(rows: RowMark[]): RowMark[][] {
	const f = rowsRatio.get(rows);
	return f === undefined ? [rows] : [rows, rows.map((r) => ({ ...r, top: r.top * f, bottom: r.bottom * f }))];
}

/** `pageCuts` for one reading of the held rows `all` and the rows read now; null where a row moved up. */
function cutsBetween(all: RowMark[], now: RowMark[], kept: (r: RowMark) => boolean): Array<{ at: number; by: number }> | null {
	const held = all.filter(kept);
	// `gone`: the top of the first held picture or frame that is not read now.
	let gone = Infinity;
	for (const r of all) if (!kept(r)) gone = Math.min(gone, r.top);
	const cuts: Array<{ at: number; by: number }> = [];
	let by = 0, foot = -Infinity, a = 0;
	for (let j = 0; j < held.length; j++) {
		const row = held[j]!, moved = now[j]!.top - row.top;
		// A passed-over row above this one: its foot counts.
		while (all[a] !== row) foot = Math.max(foot, all[a++]!.bottom);
		a++;
		// A row moved up: only one that reaches below the first passed-over row's top.
		if (moved < by - 0.5 && row.bottom <= gone) return null;
		if (Math.abs(moved - by) > 0.5) {
			// The moved line's highest row: this one or a later one on the same line that moved as far.
			let first = row;
			for (let k = j + 1; k < held.length && held[k]!.top < row.bottom && Math.abs(now[k]!.top - held[k]!.top - moved) <= 0.5; k++) {
				if (held[k]!.top < first.top) first = held[k]!;
			}
			// The cut: halfway into the gap above that row, or at its top where it is a picture or the rows meet; -Infinity at the first row.
			cuts.push({ at: foot === -Infinity ? -Infinity : first.box || foot > first.top ? first.top : (foot + first.top) / 2, by: moved });
			by = moved;
		}
		foot = Math.max(foot, row.bottom);
	}
	return cuts;
}

/** A line of a block's text: its rows' least top and greatest foot, and its first row's middle, px from the block's top. */
interface TextLine {
	top: number;
	bottom: number;
	mid: number;
}

/** The cut lists `wrapCuts` made: the block's text wrapped another way at print, so its rows are not the rows held. */
const wrapRead = new WeakSet<object>();

/**
 * `pageCuts` for a block whose text wraps into another count of rows at print than at the screen call (a print font unlike
 * the screen's), read by its lines and the gaps between them. The wrap adds or drops lines inside a paragraph, each a gap
 * as wide as one beside it, and leaves the other gaps as they were; a page end widens a gap, and the lines from there
 * down are cut there and moved by how much it widened. The cut is placed as the print lays the lines out before paging.
 * The first line's move is read at its middle, which one line height holds in place in either font. Empty where the
 * lines do not read so (a picture or a frame among the rows, a row above its line, a gap narrower at print, no pairing):
 * the block's ink is then one strip, as before paging. Of the readings (`rowReadings`), the one with the fewest cuts is used.
 */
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

/** `rows` as lines, in order: a row at or below its line's first middle starts the next line. Null where a row is a picture's or a frame's, or lies above its line. */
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

/**
 * The cuts `wrapCuts` reads from the held lines and the lines read now: the gaps between lines paired in order, each
 * line the wrap added or dropped passed over as one gap that is as wide as a gap beside it. A gap wider now by more
 * than half a px is a page end; narrower by more, or no pairing, is null. Of the pairings, the one with the fewest page
 * ends is used, a pairing before a pass-over where two tie.
 */
function linesCuts(held: TextLine[], now: TextLine[]): Array<{ at: number; by: number }> | null {
	const lead = now[0]!.mid - held[0]!.mid;
	if (lead < -0.5) return null;
	const gaps = (lines: TextLine[]): number[] => lines.slice(1).map((l, k) => l.top - lines[k]!.top);
	const gh = gaps(held), gn = gaps(now);
	const d = gn.length - gh.length, k = Math.abs(d);
	// A gap inside a run of lines one height apart: a line the wrap may add or drop.
	const inRun = (g: number[], i: number): boolean => Math.abs(g[i]! - (g[i - 1] ?? NaN)) <= 0.5 || Math.abs(g[i]! - (g[i + 1] ?? NaN)) <= 0.5;
	// table[i][s]: the held gaps to i paired with the gaps read now to i - s (dropped lines) or i + s (added lines), s passed
	// over: the widened gaps read now, as [index, how much wider].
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
		// The gap's ends as the print lays the lines out before paging: the lines above moved `by`, those below `by + wider`.
		const foot = now[j]!.bottom - by, top = now[j + 1]!.top - by - wider;
		by += wider;
		cuts.push({ at: foot < top ? (foot + top) / 2 : top, by });
	}
	return cuts;
}

/**
 * Phase 2 of a print: cut the ink layer into one strip per block, so a block that moves to the next page takes its
 * ink with it. Called with the print media on, after the layer is anchored.
 *
 * The blocks already hold `position: relative` (the strips are absolute in them), set at the screen call (see
 * `holdBlockBoxes`). A block's span runs from its held top to the
 * next block's held top, the first from the top of the ink and the last to its foot; a block whose span meets no ink
 * gets no strip. A block the print laid out taller runs on to the foot of its own placed ink.
 * The strip is an svg drawn from the strokes that meet the span, whose viewBox starts at the span and
 * whose box is placed at the span's start inside the block, left at the layer's own left. The layer itself is hidden while strips stand.
 * A block the pages break is cut where they break it (`pageCuts`): each piece's ink moves down as far as its rows did, so a
 * stroke across the break prints its part above on the page before and its part below with the rows below.
 * With no spans held (the print media came first), or a different block count, the layer stays as one box.
 * `box` is the layer's in px; `zoom` is the px per world unit it draws at. `drawnOnly`: see `buildStrip`. Returns the strips made.
 */
function buildPrintStrips(root: HTMLElement, svg: SVGSVGElement, box: { x: number; y: number; w: number; h: number }, strokes: readonly InkStroke[], zoom: number, drawnOnly = false, lead = 0): number {
	dropStrips(root);
	const spans = printSpans.get(root);
	if (!spans) return 0;
	const tops = spans.tops;
	// A block's top in the layer's frame: the layer's 0 is the opening room's top, `lead` above the first block.
	const top = (i: number): number => tops[i]! + lead;
	const held = printStrips.get(root);
	const screened = screenTops.get(root), still = screenStill.get(root);
	const blocks = printBlocks(root);
	if (!held || blocks.length === 0 || blocks.length !== tops.length || held.blocks.some((b, i) => b.el !== blocks[i])) return 0;
	const boxLeft = parseFloat(svg.style.left) || 0;
	// A stroke placed on a row below a cut is already as far down as that row (`placeStrokes`): what it moved since the screen call.
	// An anchored stroke both calls left at its own top was never placed (its anchor fails a guard): it has not moved.
	const placedBy = (s: InkStroke): number => {
		const was = still?.get(s.id) === s.bbox.y ? s.bbox.y : screened?.get(s.id);
		return was === undefined ? 0 : (s.bbox.y - was) * zoom;
	};
	// Every stroke where the screen call stood it: a cut block's spans are before paging, so it draws from these.
	let unpagedStrokes: readonly InkStroke[] | null = null;
	const screenStrokes = (): readonly InkStroke[] => (unpagedStrokes ??= strokes.map((s) => {
		const dy = placedBy(s);
		return Math.abs(dy) < 0.01 ? s : shiftedStroke(s, -dy / zoom);
	}));
	// The ink's top and foot as the screen call stood it, px: a cut block's ends are read here.
	let screenInk: { y: number; foot: number } | null = null;
	const unpaged = (): { y: number; foot: number } => {
		if (!screenInk) {
			const b = embedInkBounds(screenStrokes(), zoom);
			screenInk = { y: b.y, foot: b.y + b.h };
		}
		return screenInk;
	};
	// Each stroke's block: the one whose span holds its top where the screen call stood it.
	let owners: number[] | null = null;
	const ownerOf = (k: number): number => (owners ??= screenStrokes().map((s) => {
		let b = 0;
		while (b + 1 < blocks.length && top(b + 1) <= s.bbox.y * zoom) b++;
		return b;
	}))[k]!;
	const moved = strokes.some((s) => Math.abs(placedBy(s)) >= 0.01);
	// What block i draws where no page cuts it, with its ink's ends: its own strokes where the print placed them, others where the screen call stood them.
	const ownFor = (i: number): { strokes: readonly InkStroke[]; y: number; foot: number } => {
		if (!moved) return { strokes, y: box.y, foot: box.y + box.h };
		const back = screenStrokes();
		const own = strokes.map((s, k) => (ownerOf(k) === i ? s : back[k]!));
		const b = embedInkBounds(own, zoom);
		return { strokes: own, y: b.y, foot: b.y + b.h };
	};
	let rooms = 0;
	// Strokes a block above drew whole past its span (`far` below): no later block draws them again.
	const taken = new Set<number>();
	const notTaken = (list: readonly InkStroke[]): readonly InkStroke[] => (taken.size === 0 ? list : list.filter((_, k) => !taken.has(k)));
	blocks.forEach((block, i) => {
		// A phone or tablet export holds each block whole: nothing cuts it.
		const cuts = held.whole ? [] : pageCuts(block);
		// A room held in this block draws its own span; the block's strip stops at the room's top.
		const room = held.rooms.find((r) => r.box.parentElement === block);
		const mine = cuts.length === 0 ? ownFor(i) : null;
		// Text the print wrapped another way (`wrapCuts`): a stroke of the block's own that the print placed is on its line,
		// already paged; it is read back before paging by the move of the piece its middle prints in. Others draw unplaced.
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
			const b = embedInkBounds(list, zoom);
			wrapped = { strokes: list, y: b.y, foot: b.y + b.h };
		}
		const ink = cuts.length === 0 ? mine! : wrapped ?? unpaged();
		const start = i === 0 ? ink.y : Math.max(top(i), ink.y);
		const end = Math.min(i === blocks.length - 1 ? ink.foot : Math.min(top(i + 1), ink.foot), room ? room.top + lead : Infinity);
		// Rows the print added to this block place its own ink past the next block's held top, or past its room's top: its strip runs on to that ink's foot.
		const placed = cuts.length === 0 ? mine : wrapped;
		const edge = room ? room.top + lead : i < blocks.length - 1 ? top(i + 1) : Infinity;
		// With a room, only the text's own ink the print moved: the room's ink and unmoved ink draw as before.
		const own = (k: number): boolean => ownerOf(k) === i && (!room || (screenStrokes()[k]!.bbox.y * zoom < edge && Math.abs(placedBy(strokes[k]!)) >= 0.01));
		let far = end;
		if (placed && (room || i < blocks.length - 1)) {
			placed.strokes.forEach((s, k) => {
				if (own(k) && !taken.has(k) && Math.abs(placedBy(strokes[k]!)) >= 0.01) far = Math.max(far, (s.bbox.y + s.bbox.height) * zoom);
			});
		}
		// Past that edge the longer strip draws only this block's own ink; ink that crosses the edge stays in the old span.
		let long: ((k: number) => boolean) | null = null;
		if (far > end + 0.5) {
			const whole = placed!.strokes.map((s, k) => !taken.has(k) && (s.bbox.y + s.bbox.height) * zoom <= (own(k) ? far : edge));
			whole.forEach((w, k) => { if (w && ownerOf(k) === i) taken.add(k); });
			long = (k) => whole[k]!;
		}
		// A cut block's room moves with its rows: it draws the ink where the screen call stood it.
		if (room && drawSpan(root, room.box, notTaken(mine ? mine.strokes : screenStrokes()), box, room.top + lead, room.top + lead + room.h, zoom, drawnOnly)) {
			room.box.setCssStyles({ position: "relative" });
			room.box.style.left = `${boxLeft - block.offsetLeft}px`;
			rooms++;
		}
		const pieceAt = (by: number): readonly InkStroke[] => cuts.length === 0 ? mine!.strokes : wrapped ? (by === 0 ? wrapped.strokes : wrapped.strokes.map((s) => shiftedStroke(s, by / zoom))) : by === 0 ? screenStrokes() : strokes.map((s) => {
			const dy = by - placedBy(s);
			return Math.abs(dy) < 0.01 ? s : shiftedStroke(s, dy / zoom);
		});
		// Each piece: the span [from, to) before paging, drawn and placed `by` lower, as its rows print.
		const lay = (keep: ((k: number) => boolean) | null, last: number): void => {
			for (let n = 0, from = start; n <= cuts.length && from < last; n++) {
				const by = n === 0 ? 0 : cuts[n - 1]!.by;
				const to = n < cuts.length ? Math.min(last, Math.max(from, top(i) + cuts[n]!.at)) : last;
				const all = pieceAt(by), piece = keep ? all.filter((_, k) => keep(k)) : notTaken(all);
				const strip = to - from > 0.5 ? buildStrip(root, piece, box, from + by, to + by, zoom, drawnOnly) : null;
				if (strip) {
					strip.style.left = `${boxLeft - block.offsetLeft}px`;
					strip.style.top = `${from + by - top(i)}px`;
					block.appendChild(strip);
					held.strips.push(strip);
				}
				from = to;
			}
		};
		if (!long) {
			if (end - start > 0.5) lay(null, end);
			return;
		}
		const inLong = long;
		lay(inLong, far);
		if (end - start > 0.5) lay((k) => !inLong(k) && !taken.has(k), end);
	});
	if (held.strips.length + rooms === 0) return 0;
	svg.classList.add(STRIPPED_CLS);
	return held.strips.length + rooms;
}

/** Take the strips off and show the layer again, keeping the blocks as held. */
function dropStrips(root: HTMLElement): void {
	const held = printStrips.get(root);
	if (!held) return;
	for (const strip of held.strips) strip.remove();
	held.strips = [];
	// A room's box stays, holding the room; only its ink goes.
	for (const room of held.rooms) while (room.box.firstChild) room.box.removeChild(room.box.firstChild);
	root.querySelector<SVGSVGElement>(":scope > svg.handwriting-embed-ink")?.classList.remove(STRIPPED_CLS);
}

/** Take the strips and the rooms' boxes off, give the blocks their own margins and position back, show the layer. Returns 0. */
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
		// Each block's own break-inside back, whether or not it was held whole.
		if (b.breakInside) b.el.style.breakInside = b.breakInside;
		else b.el.style.removeProperty("break-inside");
	}
	root.querySelector<SVGSVGElement>(":scope > svg.handwriting-embed-ink")?.classList.remove(STRIPPED_CLS);
	return 0;
}

/**
 * The export's one diagnostic line, behind the developer diagnostics setting: which call this was (the screen call
 * that holds the spans, or the print-media call that fits and cuts), whether spans were held, the blocks, the strips
 * made, the zoom, the paper and the column the fit used, and how many print swaps have run. A dash where the call
 * measured nothing. It is the line that tells, from one export on a machine we cannot see, whether the fit measured
 * the paper in the print media change.
 */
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

/**
 * The column a print of `path` lays out at: the column of the view showing the note. The editor's when it is laid out,
 * else the note's own Reading view: Reading view hides the editor, whose column then reads null, and a print with no
 * column keeps the plain layout, the ink at full size and cut at the paper's edge (the 10-23 export). The 10-16 rule
 * shrinks the screen column to the paper, and under Reading view the screen column is the Reading view's.
 */
function printColumnFor(path: string): number | null {
	return (columnWidthFor ? columnWidthFor(path) : null) ?? readingColumnFor(path);
}

/**
 * The text column of a Reading view showing `path`, px: its sizer's content width. Only a view of the note itself
 * counts: a print container (no sizer), an embed of the note in another note and a hover popover are skipped, and a
 * hidden view (width 0, the editor shown) is no answer. Null when no Reading view of the note is laid out.
 */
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

/**
 * The text column width a print should lay out at: the editor's column box when it has one, else the first line's width.
 * A column box of 0 (the editor hidden, or not measured yet) is no answer, so it falls through to the line; null when neither has width.
 */
export function printColumnWidth(columnBox: number | null | undefined, lineWidth: number | null | undefined): number | null {
	if (columnBox !== null && columnBox !== undefined && columnBox > 0) return columnBox;
	return lineWidth !== null && lineWidth !== undefined && lineWidth > 0 ? lineWidth : null;
}

/** Give a print container back the inline width and zoom it had before `fitPrintColumn`. */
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

/**
 * Grow the print container to the foot of its ink layer, as `paint` grows an
 * embed. The container sizes itself to its text, and the print rules make html
 * and body scroll containers that tall, so ink running below the text was cut
 * off the exported page at the text's bottom edge. The layer's top is the
 * print anchor's top plus the ink's y (`anchorLayer`), so its foot is that
 * plus h. Left alone until the container is laid out: with no box there is no
 * anchor to measure from.
 */
export function growPrintContainer(root: HTMLElement, layer: { style: CSSStyleDeclaration }, h: number): void {
	if (!isPrintContainer(root) || !root.offsetParent) return;
	const minHeight = `${parseFloat(layer.style.top) + h}px`;
	root.setCssStyles({ minHeight });
	root.setAttribute(MIN_HEIGHT_ATTR, minHeight);
}

/** Class of the empty block after a print container's last block (`holdInkEnd`); the column walkers skip it. */
const INK_END_CLS = "handwriting-embed-ink-end";
/** The HTML namespace: the end block is made through createElementNS, as the file's other print elements are. */
const HTML_NS = "http://www.w3.org/1999/xhtml";

/** At the screen call: the margins under the last block's foot set to 0, then an empty block down to the ink's foot less the container's bottom padding and border; held with the strips. */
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
	// Under the end block: the container's bottom padding and border, CSS px.
	const style = root.ownerDocument?.defaultView?.getComputedStyle?.(root);
	const under = (parseFloat(style?.paddingBottom ?? "") || 0) + (parseFloat(style?.borderBottomWidth ?? "") || 0);
	// From the end block's top to the ink layer's foot, rect px to CSS px; a layer with no box is read from its style.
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

/** At the print-media call: the end block sized again, made if none, so the container ends at the lowest strip's foot. */
function fitInkEnd(root: HTMLElement): void {
	const held = printStrips.get(root);
	if (!held || held.strips.length === 0 || !isPrintContainer(root) || !root.offsetParent) return;
	// Under the end block: the container's bottom padding and border, CSS px.
	const style = root.ownerDocument?.defaultView?.getComputedStyle?.(root);
	const under = (parseFloat(style?.paddingBottom ?? "") || 0) + (parseFloat(style?.borderBottomWidth ?? "") || 0);
	for (let pass = 0; pass < 2; pass++) {
		const box = root.getBoundingClientRect();
		const foot = Math.max(...held.strips.map((s) => s.getBoundingClientRect().bottom));
		// Rect px to CSS px.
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
		// Sized from the end block's own top to the foot.
		end.style.height = `${Math.max(0, (foot - end.getBoundingClientRect().top) * scale - under)}px`;
	}
}

/** One merged run as an SVG <path>, in the root's own document. */
function inkPathEl(root: HTMLElement, run: InkSvgRun): SVGPathElement {
	const el = root.ownerDocument.createElementNS(SVG_NS, "path");
	el.setAttribute("fill", run.color);
	el.setAttribute("fill-rule", "nonzero");
	el.setAttribute("d", run.d);
	return el;
}
