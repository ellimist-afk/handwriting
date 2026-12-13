/**
 * A PDF page stand-in under the real PdfInkController, for the held shape's preview: one page div holding an opaque
 * canvas, as pdf.js lays a page out, inside a scroller that can scroll, and the shipped stylesheet (injected by the test).
 * The controller's own sync, paint, wet pair, root observer and pen callbacks run on it, on the page's real clock and
 * frames; strokes are saved straight into its store. Nothing of the plugin is stubbed.
 */
import { PdfInkController, SYNC_MIN_GAP_MS } from "../../src/pdf/PdfInkController";
import type { InkStroke } from "../../src/ink/Stroke";
import { setInlineTool, setShapeSnap } from "../../src/inline/InkOverlayToolState";
import { setInkColorHex } from "../../src/ink/InkColor";
import { applyOp } from "../../src/pdf/PdfInkHistory";
import type { InkOp } from "../../src/inline/InkHistory";
import type { PenSample } from "../../src/input/PointerRouter";
import { frames, installHostDom, type Pt } from "./penMarks";

installHostDom();

/** The page in points; shown at `zoom` css px a point. */
export const PAGE = { w: 600, h: 800 };

let controller: PdfInkController | null = null;
let root: HTMLElement | null = null;
let scroller: HTMLElement | null = null;
let pageEl: HTMLElement | null = null;
let strokes: InkStroke[] = [];
let zoomNow = 1;
let heldAt: Pt | null = null;
let docId = "pdf-snap-preview-fixture";

/** The viewer in `host`: a scroller holding the page at `zoom` with its opaque canvas, and room below it to scroll. */
function layOut(host: HTMLElement, zoom: number, rtl: boolean): void {
	scroller = host.createDiv({ cls: "pdfViewer" });
	scroller.style.cssText = "position:relative;width:700px;height:860px;overflow:auto;background:#808080";
	if (rtl) scroller.dir = "rtl";
	pageEl = scroller.createDiv({ cls: "page" });
	pageEl.setAttribute("data-page-number", "1");
	pageEl.style.cssText = `position:relative;margin:0;width:${PAGE.w * zoom}px;height:${PAGE.h * zoom}px;--scale-factor:${zoom}`;
	const wrap = pageEl.createDiv({ cls: "canvasWrapper" });
	const canvas = wrap.createEl("canvas");
	canvas.width = PAGE.w * zoom;
	canvas.height = PAGE.h * zoom;
	canvas.style.cssText = `display:block;width:${PAGE.w * zoom}px;height:${PAGE.h * zoom}px`;
	const g = canvas.getContext("2d")!;
	g.fillStyle = "#ffffff";
	g.fillRect(0, 0, canvas.width, canvas.height);
	scroller.createDiv().style.cssText = "height:400px";
}

/** Build the page at `zoom`, scrolled down by `scrollTop` so a jump at the lift has room to show; `rtl` lays it out right to left. */
async function open(zoom: number, scrollTop: number, rtl = false): Promise<void> {
	controller?.unmount();
	root?.remove();
	strokes = [];
	heldAt = null;
	docId = "pdf-snap-preview-fixture";
	zoomNow = zoom;
	setShapeSnap(true);
	setInlineTool("pen");
	setInkColorHex("pen", "#000000");
	document.body.className = "theme-light";
	root = document.body.createDiv();
	root.style.cssText = "position:absolute;left:0;top:0;width:700px;height:860px";
	layOut(root, zoom, rtl);
	controller = new PdfInkController(
		root,
		window,
		() => strokes,
		() => docId,
		() => strokes,
		(op: InkOp) => {
			strokes = applyOp(strokes, op);
		},
		() => {},
		() => {},
		() => {}
	);
	controller.mount();
	await frames(4);
	scroller!.scrollTop = scrollTop;
	await frames(4);
}

type Pen = { penDown(s: PenSample, ev?: unknown): void; penRaw(s: PenSample[], ev?: unknown): void; penUp(ev?: unknown): void };
const pen = (): Pen => controller as unknown as Pen;
/** A pen sample at a point in the scroller's client box, stamped now. */
const at = (p: Pt): PenSample => ({ x: p.x, y: p.y, pressure: 0.5, timestamp: performance.now(), tiltX: 0, tiltY: 0 });
const PEN = { pointerType: "pen", buttons: 1, button: -1 };

/** A wobbly line from a to b through the controller's own pen callbacks, one sample a frame; the pen stays down. */
async function stroke(a: Pt, b: Pt): Promise<void> {
	const n = Math.max(2, Math.round(Math.hypot(b.x - a.x, b.y - a.y) / 12));
	pen().penDown(at(a), { ...PEN, button: 0 });
	for (let i = 1; i <= n; i++) {
		await frames(1);
		const wob = i === n ? 0 : i % 2 ? 3 : -3;
		pen().penRaw([at({ x: a.x + ((b.x - a.x) * i) / n, y: a.y + ((b.y - a.y) * i) / n + wob })], PEN);
	}
	heldAt = b;
}

/** Keep the pen still where it is for `ms` of the page's real clock. */
async function still(ms: number): Promise<void> {
	await new Promise((r) => setTimeout(r, ms));
	await frames(2);
}

/** The held pen moved on to b, one sample a frame. */
async function dragTo(b: Pt): Promise<void> {
	if (!heldAt) throw new Error("no stroke held");
	const a = heldAt;
	for (let i = 1; i <= 6; i++) {
		await frames(1);
		pen().penRaw([at({ x: a.x + ((b.x - a.x) * i) / 6, y: a.y + ((b.y - a.y) * i) / 6 })], PEN);
	}
	heldAt = b;
	await frames(2);
}

/** The lift, `off` px from where the pen is held: a pointerup with its own position. */
async function lift(off: Pt = { x: 0, y: 0 }): Promise<void> {
	if (!heldAt || !scroller) throw new Error("no stroke held");
	const box = scroller.getBoundingClientRect();
	pen().penUp({ type: "pointerup", pointerType: "pen", clientX: box.left + heldAt.x + off.x, clientY: box.top + heldAt.y + off.y, timeStamp: performance.now() });
	heldAt = null;
	await frames(4);
}

/** The page shown at another width, as a zoom lays it out; the root observer sees the page div change. */
async function zoomTo(zoom: number): Promise<void> {
	if (!pageEl) throw new Error("no page");
	pageEl.style.width = `${PAGE.w * zoom}px`;
	pageEl.style.height = `${PAGE.h * zoom}px`;
	await frames(4);
}

/** The pane made `width` px wide, as a sidebar opening or a split dragged does; the page keeps its zoom and width. */
async function resizePane(width: number): Promise<void> {
	if (!root || !scroller) throw new Error("no pane");
	root.style.width = `${width}px`;
	scroller.style.width = `${width}px`;
	await frames(4);
}

/** The page drawn again at the same width, as pdf.js does: every child but its canvas wrapper taken off, one at a time. */
async function rerender(): Promise<void> {
	if (!pageEl) throw new Error("no page");
	for (const child of [...pageEl.children]) if (!child.classList.contains("canvasWrapper")) child.remove();
	await frames(4);
}

/**
 * The viewer rebuilt in the same pane: the scroller and its page taken out, a new one laid out in their place at the same
 * zoom and scroll. The controller's root observer sees it and binds the new scroller. `pageFirst`: the page leaves the old
 * scroller before the scroller goes, so the stroke's page is not found under it and only the controller's sync sees the
 * rebuild.
 */
async function rebuild(pageFirst = false): Promise<void> {
	if (!root || !scroller || !pageEl) throw new Error("no pane");
	const top = scroller.scrollTop;
	const rtl = scroller.dir === "rtl";
	if (pageFirst) pageEl.remove();
	scroller.remove();
	layOut(root, zoomNow, rtl);
	scroller.scrollTop = top;
	// The observer's sync is throttled to one per SYNC_MIN_GAP_MS; wait past it.
	await new Promise((r) => setTimeout(r, SYNC_MIN_GAP_MS + 30));
	await frames(4);
}

/** Another file opens in the same pane, as the plugin switches it in place (PdfClaims.ts): a new id, its own empty store. */
async function switchFile(): Promise<void> {
	if (!controller) throw new Error("no controller");
	docId = "pdf-snap-preview-fixture-2";
	strokes = [];
	controller.forgetHistory();
	await frames(4);
}

/** Largest distance of any point from the segment between the stroke's ends. */
function wobble(s: InkStroke): number {
	const a = s.points[0]!;
	const b = s.points[s.points.length - 1]!;
	const len = Math.hypot(b.x - a.x, b.y - a.y);
	return Math.max(...s.points.map((p) => Math.abs((b.x - a.x) * (a.y - p.y) - (a.x - p.x) * (b.y - a.y)) / len));
}

/** What is on screen and in the store now. Boxes in the page div's own css px. */
function read() {
	const previews = [...(pageEl?.ownerDocument.querySelectorAll<HTMLCanvasElement>("canvas.handwriting-snap-preview") ?? [])];
	const page = pageEl!.getBoundingClientRect();
	const preview = previews[0];
	let paint = 0;
	if (preview && preview.width > 0 && preview.height > 0) {
		const d = preview.getContext("2d")!.getImageData(0, 0, preview.width, preview.height).data;
		for (let i = 3; i < d.length; i += 4) if (d[i]! > 0) paint++;
	}
	const box = preview?.getBoundingClientRect();
	return {
		previews: previews.length,
		inkCanvases: pageEl!.querySelectorAll("canvas.handwriting-pdf-ink:not(.handwriting-snap-preview)").length,
		parentIsPage: preview ? preview.parentElement === pageEl : null,
		className: preview?.className ?? null,
		opacity: preview ? getComputedStyle(preview).opacity : null,
		box: box ? { left: box.left - page.left, top: box.top - page.top, width: box.width, height: box.height } : null,
		paint,
		pageBox: { left: page.left, top: page.top, width: page.width, height: page.height },
		scroll: { left: scroller!.scrollLeft, top: scroller!.scrollTop },
		stored: strokes.map((s) => ({
			page: s.page,
			wobble: wobble(s),
			points: s.points.length,
			bbox: { x: s.bbox.x * zoomNow, y: s.bbox.y * zoomNow, width: s.bbox.width * zoomNow, height: s.bbox.height * zoomNow },
		})),
	};
}

const api = { open, stroke, still, dragTo, lift, zoomTo, resizePane, rerender, rebuild, switchFile, read, frames };
declare global {
	interface Window {
		pdfSnap: typeof api;
	}
}
window.pdfSnap = api;
