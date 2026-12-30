import { PdfInkController } from "../../src/pdf/PdfInkController";
import { applyOp } from "../../src/pdf/PdfInkHistory";
import { setInlineTool } from "../../src/inline/InkOverlay";
import { resetTipModeForTest } from "../../src/inline/TipMode";
import type { InkOp } from "../../src/inline/InkHistory";
import type { InkStroke } from "../../src/ink/Stroke";
import { backingAlpha, frames, gesture, installHostDom, line, type Pt } from "./penMarks";

installHostDom();
Object.defineProperty(Document.prototype, "win", {
	configurable: true, get(this: Document) { return this.defaultView; },
});

const PAGE = { w: 600, h: 800 };
const PAGES = 6;
const GAP = 10;
const PANE = { w: 1000, h: 860 };

let scroller: HTMLElement | null = null;
let viewer: HTMLElement | null = null;
let scale = 1;
let strokes: InkStroke[] = [];
let unusedTicks = 0;
let point: { page: number; fx: number; fy: number } | null = null;
let tracked: Array<{ page: number; fx: number; fy: number }> = [];
let liftAt: number | null = null;
const probes: Array<{ type: string; t: number; transform: string }> = [];
const mapped: Array<{ t: number; transform: string }> = [];

export interface FrameRead {
	t: number;
	top: number;
	left: number;
	scale: number;
	transform: string;
	p: Pt | null;
	ink: number | null;
}
let log: FrameRead[] | null = null;
let sentinel: HTMLElement | null = null;
let ticking = false;

const pageEl = (n: number): HTMLElement => viewer!.querySelector<HTMLElement>(`div.page[data-page-number="${n}"]`)!;
const now = (): number => Math.round(performance.now() * 10) / 10;
const r1 = (x: number): number => Math.round(x * 10) / 10;

function sizeAll(): void {
	viewer!.style.setProperty("--scale-factor", String(scale));
	for (let n = 1; n <= PAGES; n++) {
		const el = pageEl(n);
		el.style.width = `${PAGE.w * scale}px`;
		el.style.height = `${PAGE.h * scale}px`;
		const c = el.querySelector("canvas");
		if (c) c.style.cssText = `display:block;width:${PAGE.w * scale}px;height:${PAGE.h * scale}px`;
	}
}

function makeCanvas(): HTMLElement {
	const wrap = document.createElement("div");
	wrap.className = "canvasWrapper";
	const canvas = document.createElement("canvas");
	canvas.width = PAGE.w;
	canvas.height = PAGE.h;
	const g = canvas.getContext("2d")!;
	g.fillStyle = "#f4f4f4";
	g.fillRect(0, 0, canvas.width, canvas.height);
	wrap.appendChild(canvas);
	return wrap;
}

function onWheel(e: WheelEvent): void {
	if (!e.ctrlKey) return;
	e.preventDefault();
	const before = scale;
	let next = before;
	const o = Math.exp(-e.deltaY / 100);
	if (e.deltaMode === 0 && Math.abs(o - 1) < 0.05) next = Math.round(before * o * 100) / 100;
	else {
		const t = -e.deltaY / 30;
		if ((unusedTicks > 0 && t < 0) || (unusedTicks < 0 && t > 0)) unusedTicks = 0;
		unusedTicks += t;
		let steps = Math.trunc(unusedTicks);
		unusedTicks -= steps;
		if (steps) {
			const d = steps > 0 ? 1.1 : 1 / 1.1;
			const round = steps > 0 ? Math.ceil : Math.floor;
			steps = Math.abs(steps);
			do next = round(10 * Number((next * d).toFixed(2))) / 10;
			while (--steps > 0);
		}
	}
	next = Math.min(10, Math.max(0.1, next));
	if (Math.abs(next - before) < 1e-15) return;
	const el = scroller!, r = el.getBoundingClientRect(), f = next / before;
	const keepTop = el.scrollTop * f, keepLeft = el.scrollLeft * f;
	scale = next;
	sizeAll();
	el.scrollTop = keepTop + (e.clientY - r.top) * (f - 1);
	el.scrollLeft = keepLeft + (e.clientX - r.left) * (f - 1);
}

function clientOf(q: { page: number; fx: number; fy: number }): Pt {
	const r = pageEl(q.page).getBoundingClientRect();
	return { x: r.left + q.fx * r.width, y: r.top + q.fy * r.height };
}

function ourCanvases(n: number): HTMLCanvasElement[] {
	return Array.from(pageEl(n).querySelectorAll("canvas")).filter((c) => !c.closest(".canvasWrapper"));
}

function inkNear(n: number, p: Pt): number {
	let best = 0;
	for (const c of ourCanvases(n))
		for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) best = Math.max(best, backingAlpha(c, { x: p.x + dx, y: p.y + dy }));
	return best;
}

function readFrame(): void {
	if (!log || !scroller || !viewer) return;
	const p = point ? clientOf(point) : null;
	const ink = tracked.length > 0 ? Math.min(...tracked.map((q) => inkNear(q.page, clientOf(q)))) : null;
	log.push({ t: now(), top: scroller.scrollTop, left: scroller.scrollLeft, scale, transform: viewer.style.transform || "", p: p ? { x: r1(p.x), y: r1(p.y) } : null, ink });
}

function startReader(): void {
	log = [];
	if (!sentinel) {
		sentinel = document.body.createDiv();
		sentinel.style.cssText = "position:absolute;left:0;top:0;width:1px;height:1px;visibility:hidden;pointer-events:none";
		new ResizeObserver(() => readFrame()).observe(sentinel);
	}
	if (ticking) return;
	ticking = true;
	let wide = false;
	const tick = (): void => {
		if (!ticking || !sentinel) return;
		wide = !wide;
		sentinel.style.width = wide ? "2px" : "1px";
		requestAnimationFrame(tick);
	};
	requestAnimationFrame(tick);
}

async function open(startTop: number): Promise<{ scroll: number; scale: number; sh: number }> {
	resetTipModeForTest();
	setInlineTool("pen");
	document.body.className = "theme-light";
	const root = document.body.createDiv();
	root.style.cssText = `position:absolute;left:0;top:0;width:${PANE.w}px;height:${PANE.h}px`;
	scroller = root.createDiv({ cls: "pdf-viewer-container" });
	scroller.style.cssText = `position:relative;width:${PANE.w}px;height:${PANE.h}px;overflow:auto;background:#808080`;
	viewer = scroller.createDiv({ cls: "pdfViewer" });
	viewer.style.cssText = "position:relative;padding:10px 0";
	for (let n = 1; n <= PAGES; n++) {
		const el = viewer.createDiv({ cls: "page" });
		el.setAttribute("data-page-number", String(n));
		el.style.cssText = `position:relative;margin:0 auto ${GAP}px auto;background:#f4f4f4`;
		el.appendChild(makeCanvas());
	}
	scale = 1;
	sizeAll();
	scroller.addEventListener("wheel", onWheel, { passive: false });
	for (const type of ["pointerdown", "touchstart", "wheel"])
		document.addEventListener(type, () => probes.push({ type, t: now(), transform: viewer!.style.transform || "" }), { capture: true, passive: true });
	window.addEventListener("touchend", (e) => { if ((e as TouchEvent).touches.length === 0) liftAt = now(); }, { capture: true });
	const proto = PdfInkController.prototype as unknown as { toContent: (...a: unknown[]) => unknown };
	const toContent = proto.toContent;
	proto.toContent = function (this: unknown, ...a: unknown[]) {
		mapped.push({ t: now(), transform: viewer!.style.transform || "" });
		return toContent.apply(this, a);
	};
	const controller = new PdfInkController(
		root, window,
		(n: number) => strokes.filter((s) => s.page === n),
		() => "pdf-lift-ease",
		() => strokes,
		(op: InkOp) => { strokes = applyOp(strokes, op); },
		() => {}, () => {}, () => {}, () => false, () => "darken"
	);
	controller.mount();
	await frames(8);
	scroller.scrollTop = startTop;
	await frames(20);
	return { scroll: scroller.scrollTop, scale, sh: scroller.scrollHeight };
}

function pin(x: number, y: number): { page: number; fx: number; fy: number } | null {
	for (let n = 1; n <= PAGES; n++) {
		const r = pageEl(n).getBoundingClientRect();
		if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return (point = { page: n, fx: (x - r.left) / r.width, fy: (y - r.top) / r.height });
	}
	return null;
}

async function stroke(a: Pt, b: Pt): Promise<Pt[]> {
	const pts = line(a, b, 15);
	await gesture(pts, 7);
	return pts;
}

function track(pts: Pt[]): number {
	tracked = [];
	for (const p of pts) {
		for (let n = 1; n <= PAGES; n++) {
			const r = pageEl(n).getBoundingClientRect();
			if (p.x >= r.left && p.x <= r.right && p.y >= r.top && p.y <= r.bottom) tracked.push({ page: n, fx: (p.x - r.left) / r.width, fy: (p.y - r.top) / r.height });
		}
	}
	return tracked.length;
}

const api = {
	open,
	pin,
	stroke,
	track,
	inkAt: (pts: Pt[]): number => Math.min(...pts.map((p) => {
		for (let n = 1; n <= PAGES; n++) {
			const r = pageEl(n).getBoundingClientRect();
			if (p.x >= r.left && p.x <= r.right && p.y >= r.top && p.y <= r.bottom) return inkNear(n, p);
		}
		return 0;
	})),
	start: () => { startReader(); probes.length = 0; mapped.length = 0; liftAt = null; return true; },
	stop: () => { ticking = false; const out = { frames: log ?? [], liftAt, probes: probes.slice(), mapped: mapped.slice(), strokes: strokes.length }; log = null; return out; },
	read: () => ({ top: scroller!.scrollTop, left: scroller!.scrollLeft, scale, transform: viewer!.style.transform || "", p: point ? clientOf(point) : null, liftAt, strokes: strokes.length }),
	mark: () => ({ t: now(), transform: viewer!.style.transform || "" }),
	frames: async (n: number) => { await frames(n); return true; },
};
declare global { interface Window { pdfLiftEase: typeof api } }
window.pdfLiftEase = api;
