import { PdfInkController, type OpMode } from "../../src/pdf/PdfInkController";
import { applyOp } from "../../src/pdf/PdfInkHistory";
import { computeBBox, type InkStroke } from "../../src/ink/Stroke";
import { setInlineTool } from "../../src/inline/InkOverlay";
import { setInkColorHex } from "../../src/ink/InkColor";
import { resetTipModeForTest, setTipMode, type TipMode } from "../../src/inline/TipMode";
import type { InkOp } from "../../src/inline/InkHistory";
import { backingAlpha, frames, installHostDom, type Pt } from "./penMarks";

installHostDom();
Object.defineProperty(Document.prototype, "win", {
	configurable: true, get(this: Document) { return this.defaultView; },
});

export const PAGE = { w: 600, h: 800 };
export const PAGES = 8;
const PANE = { w: 700, h: 640 };
const GAP = 10;
const DRAW_MS = 60;

let controller: PdfInkController | null = null;
let root: HTMLElement;
let scroller: HTMLElement;
let box: HTMLInputElement;
let pages: HTMLElement[] = [];
let strokes: InkStroke[] = [];
let currentPage = 1;
let jumps = 0;

function goToPage(value: string): void {
	const n = Number(value) | 0;
	if (n < 1 || n > PAGES) return;
	jumps++;
	currentPage = n;
	box.value = String(n);
	scroller.scrollTop = pages[n - 1]!.offsetTop;
}

function drawPage(el: HTMLElement): void {
	if (el.querySelector(".canvasWrapper")) return;
	const canvas = el.createDiv({ cls: "canvasWrapper" }).createEl("canvas");
	canvas.width = PAGE.w;
	canvas.height = PAGE.h;
	canvas.style.cssText = `display:block;width:${PAGE.w}px;height:${PAGE.h}px`;
	const g = canvas.getContext("2d")!;
	g.fillStyle = "#ffffff";
	g.fillRect(0, 0, PAGE.w, PAGE.h);
}

function inView(): HTMLElement[] {
	const top = scroller.scrollTop;
	return pages.filter((p) => p.offsetTop < top + PANE.h && p.offsetTop + PAGE.h > top);
}

function onScroll(): void {
	const seen = inView();
	const first = seen[0];
	if (first && pages.indexOf(first) + 1 !== currentPage) {
		currentPage = pages.indexOf(first) + 1;
		box.value = String(currentPage);
	}
	setTimeout(() => seen.forEach(drawPage), DRAW_MS);
}

function lineAt(id: string, page: number, x: number, y: number): InkStroke {
	const points = Array.from({ length: 9 }, (_, i) => ({ x: x - 40 + 10 * i, y, pressure: 0.5, t: i * 8 }));
	return { id, page, tool: "pen", color: "#000000", width: 3, points, bbox: computeBBox(points, 3), createdAt: 0 };
}

function take(op: InkOp, mode?: OpMode): void {
	const page = mode === "live-page" && op.type === "replace" ? (op.removed[0] ?? op.inserted[0])?.page : undefined;
	if (page === undefined) strokes = applyOp(strokes, op);
	else strokes = [...strokes.filter((s) => s.page !== page), ...applyOp(strokes.filter((s) => s.page === page), op)];
}

async function open(ink: { id: string; page: number; x: number; y: number }[], mode: TipMode): Promise<void> {
	controller?.unmount();
	document.body.replaceChildren();
	document.body.className = "theme-light";
	strokes = ink.map((i) => lineAt(i.id, i.page, i.x, i.y));
	currentPage = 1;
	jumps = 0;
	resetTipModeForTest();
	setInlineTool("pen");
	setInkColorHex("pen", "#000000");
	root = document.body.createDiv();
	root.style.cssText = "position:absolute;left:20px;top:10px";
	const container = root.createDiv({ cls: "pdf-container" });
	const toolbar = container.createDiv({ cls: "pdf-toolbar" });
	toolbar.style.cssText = "height:40px";
	box = toolbar.createEl("input", { cls: "pdf-page-input" });
	box.type = "number";
	box.value = "1";
	box.addEventListener("click", () => box.select());
	box.addEventListener("change", () => goToPage(box.value));
	scroller = container.createDiv({ cls: "pdf-viewer-container" });
	scroller.style.cssText = `position:relative;overflow:auto;width:${PANE.w}px;height:${PANE.h}px;background:#808080`;
	const viewer = scroller.createDiv({ cls: "pdfViewer" });
	viewer.style.setProperty("--scale-factor", "1");
	pages = Array.from({ length: PAGES }, (_, i) => {
		const el = viewer.createDiv({ cls: "page" });
		el.setAttribute("data-page-number", String(i + 1));
		el.style.cssText = `position:relative;margin:0 auto ${GAP}px;width:${PAGE.w}px;height:${PAGE.h}px;background:#fff`;
		return el;
	});
	drawPage(pages[0]!);
	scroller.addEventListener("scroll", onScroll, { passive: true });
	controller = new PdfInkController(
		root,
		window,
		(n: number) => strokes.filter((s) => s.page === n),
		() => "pdf-page-box",
		() => strokes,
		take
	);
	controller.mount();
	await frames(12);
	setTipMode(mode);
	await frames(2);
}

function inked(points: readonly Pt[]): boolean[] {
	const canvases = [...scroller.querySelectorAll<HTMLCanvasElement>("canvas.handwriting-pdf-ink")]
		.filter((c) => c.width > 0 && getComputedStyle(c).opacity !== "0");
	const near = [-2, -1, 0, 1, 2].flatMap((dx) => [-2, -1, 0, 1, 2].map((dy) => ({ dx, dy })));
	return points.map((p) => canvases.some((c) => near.some((d) => backingAlpha(c, { x: p.x + d.dx, y: p.y + d.dy }) > 0)));
}

function read() {
	const place = (p: HTMLElement) => {
		const r = p.getBoundingClientRect();
		return { left: r.left, top: r.top, bottom: r.bottom };
	};
	return {
		scrollTop: scroller.scrollTop,
		jumps,
		boxValue: box.value,
		boxHasKeys: document.activeElement === box,
		drawn: pages.map((p) => p.querySelector(".canvasWrapper") !== null),
		pages: pages.map(place),
		selectionPage: controller!.selectionPage,
		selected: [...controller!.selected],
		idle: controller!.idle,
		strokes: strokes.map((s) => ({ id: s.id, page: s.page!, points: s.points.map((p) => ({ x: p.x, y: p.y })) })),
	};
}

function boxAt(): Pt {
	const r = box.getBoundingClientRect();
	return { x: r.left + r.width / 3, y: r.top + r.height / 2 };
}
function paneAt(x: number, y: number): Pt {
	const r = scroller.getBoundingClientRect();
	return { x: r.left + x, y: r.top + y };
}

const viewDrawn = (): boolean => inView().every((p) => p.querySelector(".canvasWrapper") !== null);

const api = { open, read, inked, boxAt, paneAt, viewDrawn, frames: async (n: number): Promise<boolean> => { await frames(n); return true; } };
declare global {
	interface Window {
		pdfPageBox: typeof api;
	}
}
window.pdfPageBox = api;
