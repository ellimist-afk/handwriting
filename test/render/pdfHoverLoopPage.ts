/**
 * The page for PdfHoverLoop.test.ts: the real PdfInkController over a stand-in viewer, `.pdf-container` holding the
 * `.pdf-viewer-container` scroller, `.pdfViewer` and two pages smaller than the pane. The cell sets the pane's size,
 * the page fill and the theme classes. It is not pdf.js.
 *
 * The reader: an animation frame callback changes a 1 px sentinel's width every frame, and a ResizeObserver on the
 * sentinel reads after every animation frame callback of the frame and before paint. Per frame: the scroller's scroll
 * offsets, client size and scroll size, the first page's box, and running counts of resumed rows, syncs, the
 * scroller's observer deliveries, reticle shows and reticle hides by caller.
 *
 * Callers are told apart here only, by wrapping what calls in: the observer callbacks, the timers set while the reticle
 * is shown (its watchdog), and the router's leave, hand and foreign pointer callbacks. Anything else is "other", with
 * the top of its stack kept. A resumed row is counted where showCursor turns its trace flag from hidden to shown,
 * which is where the row is written when diagnostics are on.
 */
import { PdfInkController } from "../../src/pdf/PdfInkController";
import { applyOp } from "../../src/pdf/PdfInkHistory";
import { setInlineTool } from "../../src/inline/InkOverlay";
import { resetTipModeForTest } from "../../src/inline/TipMode";
import type { InkOp } from "../../src/inline/InkHistory";
import type { InkStroke } from "../../src/ink/Stroke";
import { frames, installHostDom } from "./penMarks";

installHostDom();

/** A page at pdf scale 1, css px. */
export const PAGE = { w: 600, h: 800 };
const PAGES = 2;
const GAP = 10;

/** White pages; the app's dark pages ("Adapt to theme" under a dark theme); a file whose own pages are dark. */
export type Arm = "white" | "app-dark" | "file-dark";
export interface OpenOptions {
	arm: Arm;
	/** The pane's size in css px; fractional on purpose in the red cell. */
	paneW: number;
	paneH: number;
	/** The viewer's zoom. */
	scale: number;
	/** Obsidian's `styled-scrollbars` on the body: its 12 px bars, which take room. */
	styledBars: boolean;
}

export const CALLERS = ["observer", "observer-other", "pen-leave", "watchdog", "hand-landing", "foreign-pointer", "other"] as const;
export type Caller = (typeof CALLERS)[number];
type Counts = Record<Caller, number>;

export interface Box {
	x: number;
	y: number;
	w: number;
	h: number;
}
export interface FrameRead {
	t: number;
	scrollTop: number;
	scrollLeft: number;
	clientW: number;
	clientH: number;
	scrollW: number;
	scrollH: number;
	box: Box;
	resumed: number;
	syncs: number;
	roScroller: number;
	shows: number;
	hides: Counts;
}

const zero = (): Counts => Object.fromEntries(CALLERS.map((c) => [c, 0])) as Counts;

let controller: PdfInkController | null = null;
let root: HTMLElement | null = null;
let scroller: HTMLElement | null = null;
let viewer: HTMLElement | null = null;
let strokes: InkStroke[] = [];
let resumed = 0;
let syncs = 0;
let roScroller = 0;
let shows = 0;
let hides = zero();
let otherStacks: string[] = [];
let log: FrameRead[] | null = null;
let sentinel: HTMLElement | null = null;
let ticking = false;

/** Who is calling in right now: the innermost wrapped entry point. */
const ctx: Caller[] = [];
let inShow = false;

const now = (): number => Math.round(performance.now() * 10) / 10;
const pageEl = (n: number): HTMLElement => viewer!.querySelector<HTMLElement>(`div.page[data-page-number="${n}"]`)!;
function boxOf(el: HTMLElement): Box {
	const r = el.getBoundingClientRect();
	return { x: r.left, y: r.top, w: r.width, h: r.height };
}

// Every observer callback says whether it carried the scroller. Installed before any controller exists, so the
// controller's own observers are built from this class.
const NativeRO = window.ResizeObserver;
class CountingRO extends NativeRO {
	constructor(cb: ResizeObserverCallback) {
		super((entries, obs) => {
			if (entries.some((e) => e.target === sentinel)) return cb(entries, obs);
			const mine = scroller !== null && entries.some((e) => e.target === scroller);
			if (mine) roScroller++;
			ctx.push(mine ? "observer" : "observer-other");
			try {
				cb(entries, obs);
			} finally {
				ctx.pop();
			}
		});
	}
}
window.ResizeObserver = CountingRO;

// A timer set while the reticle is being shown is its watchdog.
const nativeSetTimeout = window.setTimeout.bind(window);
(window as unknown as { setTimeout: unknown }).setTimeout = (fn: unknown, ms?: number, ...rest: unknown[]): number => {
	if (inShow && typeof fn === "function") {
		const f = fn as (...a: unknown[]) => void;
		fn = (...a: unknown[]): void => {
			ctx.push("watchdog");
			try {
				f(...a);
			} finally {
				ctx.pop();
			}
		};
	}
	return nativeSetTimeout(fn as TimerHandler, ms, ...rest);
};

type CursorProto = {
	showCursor: (...a: unknown[]) => unknown;
	hideCursor: (...a: unknown[]) => unknown;
	cursorTraceHidden: boolean;
};
const proto = PdfInkController.prototype as unknown as CursorProto;
const ownShow = proto.showCursor;
proto.showCursor = function (this: CursorProto, ...a: unknown[]): unknown {
	const before = this.cursorTraceHidden;
	inShow = true;
	try {
		return ownShow.apply(this, a);
	} finally {
		inShow = false;
		shows++;
		if (before && !this.cursorTraceHidden) resumed++;
	}
};
const ownHide = proto.hideCursor;
proto.hideCursor = function (this: CursorProto, ...a: unknown[]): unknown {
	const c: Caller = ctx.length > 0 ? ctx[ctx.length - 1]! : "other";
	hides[c]++;
	if (c === "other" && otherStacks.length < 8) otherStacks.push((new Error().stack ?? "").split("\n").slice(2, 6).join(" | "));
	return ownHide.apply(this, a);
};

type RouterCb = Record<"onPenLeave" | "onHandOnGlass" | "onForeignPointer", ((...a: unknown[]) => unknown) | undefined>;
let wrappedCb: RouterCb | null = null;
/** The router's leave, hand and foreign pointer callbacks, wrapped once per router. */
function wrapRouter(): boolean {
	const cb = (controller as unknown as { router: { cb: RouterCb } | null }).router?.cb ?? null;
	if (!cb) return false;
	if (cb === wrappedCb) return true;
	const tag: Array<[keyof RouterCb, Caller]> = [["onPenLeave", "pen-leave"], ["onHandOnGlass", "hand-landing"], ["onForeignPointer", "foreign-pointer"]];
	for (const [k, c] of tag) {
		const own = cb[k];
		if (typeof own !== "function") continue;
		cb[k] = (...a: unknown[]): unknown => {
			ctx.push(c);
			try {
				return own(...a);
			} finally {
				ctx.pop();
			}
		};
	}
	wrappedCb = cb;
	return true;
}

function readFrame(): void {
	if (!log || !scroller || !viewer) return;
	log.push({
		t: now(),
		scrollTop: scroller.scrollTop,
		scrollLeft: scroller.scrollLeft,
		clientW: scroller.clientWidth,
		clientH: scroller.clientHeight,
		scrollW: scroller.scrollWidth,
		scrollH: scroller.scrollHeight,
		box: boxOf(pageEl(1)),
		resumed,
		syncs,
		roScroller,
		shows,
		hides: { ...hides },
	});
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

function pageCanvas(fill: string, scale: number): HTMLElement {
	const wrap = document.createElement("div");
	wrap.className = "canvasWrapper";
	const canvas = document.createElement("canvas");
	canvas.width = Math.round(PAGE.w * scale * devicePixelRatio);
	canvas.height = Math.round(PAGE.h * scale * devicePixelRatio);
	canvas.style.cssText = `display:block;width:${PAGE.w * scale}px;height:${PAGE.h * scale}px`;
	const g = canvas.getContext("2d")!;
	g.fillStyle = fill;
	g.fillRect(0, 0, canvas.width, canvas.height);
	wrap.appendChild(canvas);
	return wrap;
}

async function open(o: OpenOptions): Promise<{ wrapped: boolean; pane: Box; clientW: number; clientH: number; scrollW: number; scrollH: number; box: Box; fill: string }> {
	controller?.unmount();
	root?.remove();
	strokes = [];
	wrappedCb = null;
	resetTipModeForTest();
	setInlineTool("pen");
	const dark = o.arm !== "white";
	// The app's dark pages are drawn dark by the viewer and marked on the container and the body; a dark file is
	// drawn dark with neither mark.
	document.body.className = `${o.arm === "app-dark" ? "theme-dark" : "theme-light"}${o.styledBars ? " styled-scrollbars" : ""}`;
	root = document.body.createDiv({ cls: "pdf-container" });
	if (o.arm === "app-dark") root.addClass("mod-themed");
	root.style.cssText = `position:absolute;left:0;top:0;width:${o.paneW}px;height:${o.paneH}px`;
	scroller = root.createDiv({ cls: "pdf-viewer-container" });
	scroller.style.cssText = `position:absolute;inset:0;overflow:auto;background:${dark ? "#202020" : "#808080"}`;
	viewer = scroller.createDiv({ cls: "pdfViewer" });
	viewer.style.cssText = "position:relative;padding:0";
	viewer.style.setProperty("--scale-factor", String(o.scale));
	const fill = dark ? "#1e1e1e" : "#ffffff";
	for (let n = 1; n <= PAGES; n++) {
		const el = viewer.createDiv({ cls: "page" });
		el.setAttribute("data-page-number", String(n));
		el.style.cssText = `position:relative;margin:${GAP}px auto;width:${PAGE.w * o.scale}px;height:${PAGE.h * o.scale}px;background:${fill}`;
		el.appendChild(pageCanvas(fill, o.scale));
	}
	controller = new PdfInkController(
		root,
		window,
		(n: number) => strokes.filter((s) => s.page === n),
		() => "pdf-hover-loop",
		() => strokes,
		(op: InkOp) => {
			strokes = applyOp(strokes, op);
		},
		() => {},
		() => {},
		() => {},
		() => false,
		() => "darken"
	);
	const c = controller as unknown as { sync(): void };
	const ownSync = c.sync;
	c.sync = function (this: unknown): void {
		syncs++;
		ownSync.call(this);
	};
	controller.mount();
	await frames(12);
	const wrapped = wrapRouter();
	return {
		wrapped,
		pane: boxOf(scroller),
		clientW: scroller.clientWidth,
		clientH: scroller.clientHeight,
		scrollW: scroller.scrollWidth,
		scrollH: scroller.scrollHeight,
		box: boxOf(pageEl(1)),
		fill,
	};
}

const api = {
	open,
	/** Client points: the first page's centre, and a point on the pane beside the page, right of it. */
	points: (): { onPage: { x: number; y: number }; beside: { x: number; y: number } } => {
		const p = boxOf(pageEl(1));
		const s = boxOf(scroller!);
		return { onPage: { x: p.x + p.w / 2, y: p.y + p.h / 2 }, beside: { x: (p.x + p.w + s.x + s.w) / 2, y: p.y + p.h / 2 } };
	},
	start: (): boolean => {
		resumed = 0;
		syncs = 0;
		roScroller = 0;
		shows = 0;
		hides = zero();
		otherStacks = [];
		startReader();
		return true;
	},
	stop: () => {
		ticking = false;
		const cb = (controller as unknown as { router: { cb: RouterCb } | null }).router?.cb ?? null;
		const out = { frames: log ?? [], otherStacks: otherStacks.slice(), sameRouter: cb !== null && cb === wrappedCb };
		log = null;
		return out;
	},
	frames: async (n: number): Promise<boolean> => {
		await frames(n);
		return true;
	},
};
declare global {
	interface Window {
		pdfHoverLoop: typeof api;
	}
}
window.pdfHoverLoop = api;
