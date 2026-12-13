/**
 * The readable-ink switch on PDF pages, on screen: white, grey and black pen ink readable against the page it is on.
 * Harness copied from PdfFileDarkPage.test.ts; the fake context also keeps the colour each paint was made in.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InkOp } from "../inline/InkHistory";
import { computeBBox, InkStroke } from "../ink/Stroke";
import { PenSample } from "../input/PointerRouter";
import { resetTipModeForTest } from "../inline/TipMode";
import { addStripSurface, pickStripColor, setInlineTool } from "../inline/InkOverlay";
import type { PdfPageAssumption } from "../ink/InkPdf";
import * as InkTheme from "../ink/InkTheme";
import { getInkColorHex, setInkColorHex } from "../ink/InkColor";
import { setPrediction } from "../inline/StrokePrediction";

const probe = vi.hoisted(() => ({ current: null as unknown, reads: [] as unknown[] }));
vi.mock("./PdfViewerProbe", async (importOriginal) => {
	const real = await importOriginal<typeof import("./PdfViewerProbe")>();
	return {
		...real,
		probeViewer: () => probe.current,
		// The pixel read, stubbed to the shade the fake canvas carries; every call logged.
		readCanvasDark: (canvas: { shade?: string }) => {
			probe.reads.push(canvas);
			return canvas.shade === "unreadable" ? null : canvas.shade === "dark";
		},
	};
});
vi.mock("../inline/MobileTools", () => ({
	MobileTools: class {
		setCorner() {}
		refresh() {}
		setInking() {}
		closeInkSliders() {}
		stale() {
			return false;
		}
		destroy() {}
	},
}));

import { PdfInkController } from "./PdfInkController";
import { applyOp } from "./PdfInkHistory";
import { OVERLAY_CLASS, setViewTurnSource } from "./PdfInkBand";

const PAGE_W = 600;
const PAGE_H = 800;
const GAP = 10;

// ---- records, delivered as a browser delivers them ----

interface Rec {
	type: "childList" | "attributes";
	target: El;
	attributeName: string | null;
	addedNodes: El[];
	removedNodes: El[];
}
interface Watch {
	mo: FakeObserver;
	target: El;
	opts: MutationObserverInit;
}
let watches: Watch[] = [];

/** The browser's MutationObserver as far as the root observer uses it: options honoured, one batch per microtask. */
class FakeObserver {
	private pending: Rec[] | null = null;
	constructor(private readonly cb: (records: MutationRecord[]) => void) {}
	observe(target: El, opts: MutationObserverInit): void {
		watches.push({ mo: this, target, opts });
	}
	disconnect(): void {
		watches = watches.filter((w) => w.mo !== this);
	}
	takeRecords(): MutationRecord[] {
		return [];
	}
	deliver(rec: Rec): void {
		if (!this.pending) {
			this.pending = [];
			queueMicrotask(() => {
				const batch = this.pending ?? [];
				this.pending = null;
				this.cb(batch as unknown as MutationRecord[]);
			});
		}
		this.pending.push(rec);
	}
}
class NoopResizeObserver {
	observe(): void {}
	unobserve(): void {}
	disconnect(): void {}
}

function within(el: El, top: El): boolean {
	for (let at: El | null = el; at; at = at.parentElement) if (at === top) return true;
	return false;
}
function emit(rec: Rec): void {
	for (const w of watches) {
		const here = rec.target === w.target || (w.opts.subtree === true && within(rec.target, w.target));
		if (!here) continue;
		if (rec.type === "childList" && !w.opts.childList) continue;
		if (rec.type === "attributes") {
			if (!w.opts.attributes) continue;
			if (w.opts.attributeFilter && !w.opts.attributeFilter.includes(rec.attributeName ?? "")) continue;
		}
		w.mo.deliver(rec);
	}
}
/** Let every queued microtask run, as the browser does between two tasks. */
async function settle(): Promise<void> {
	for (let i = 0; i < 6; i++) await Promise.resolve();
}

// ---- one canvas's 2d context, logged ----

/** One fill or stroke a canvas took, with the state it was taken in. */
interface Paint {
	op: string;
	alpha: number;
	composite: string;
	/** The fill or stroke colour the paint was made in. */
	style: string;
}

class Ctx {
	paints: Paint[] = [];
	log: string[] = [];
	private m: [number, number, number, number, number, number] = [1, 0, 0, 1, 0, 0];
	private stack: Array<[number, number, number, number, number, number]> = [];
	private states: Array<Record<string, unknown>> = [];
	readonly state: Record<string, unknown> = {
		globalAlpha: 1,
		globalCompositeOperation: "source-over",
		fillStyle: "#000000",
		strokeStyle: "#000000",
		lineWidth: 1,
		lineCap: "butt",
		lineJoin: "miter",
		filter: "none",
		imageSmoothingEnabled: true,
	};
	readonly proxy: CanvasRenderingContext2D;
	constructor(readonly canvas: El) {
		const self = this;
		const paint = (op: string) => {
			const style = String(op === "stroke" ? self.state.strokeStyle : self.state.fillStyle);
			self.paints.push({ op, alpha: Number(self.state.globalAlpha), composite: String(self.state.globalCompositeOperation), style });
		};
		const fns: Record<string, (...a: number[]) => unknown> = {
			setTransform: (...a: number[]) => {
				self.m = (typeof a[0] === "object" ? [1, 0, 0, 1, 0, 0] : a.slice(0, 6)) as typeof self.m;
			},
			save: () => {
				self.stack.push(self.m);
				self.states.push({ ...self.state });
			},
			restore: () => {
				self.m = self.stack.pop() ?? self.m;
				const kept = self.states.pop();
				if (kept) Object.assign(self.state, kept);
			},
			getTransform: () => ({ a: self.m[0], b: self.m[1], c: self.m[2], d: self.m[3], e: self.m[4], f: self.m[5] }),
			fill: () => paint("fill"),
			stroke: () => paint("stroke"),
			drawImage: () => paint("drawImage"),
			getImageData: () => {
				paint("getImageData");
				throw new Error("a canvas of this rig was read back");
			},
			getContextAttributes: () => ({ desynchronized: false }),
		};
		this.proxy = new Proxy({} as Record<string, unknown>, {
			get(_t, p) {
				const key = String(p);
				if (key === "canvas") return self.canvas;
				if (key in self.state) return self.state[key];
				const fn = fns[key];
				return (...args: number[]) => {
					self.log.push(`${key}(${args.map((x) => (typeof x === "number" ? x.toFixed(3) : typeof x)).join(",")})`);
					return fn ? fn(...args) : undefined;
				};
			},
			set(_t, p, v) {
				self.state[String(p)] = v;
				return true;
			},
		}) as unknown as CanvasRenderingContext2D;
	}
}

// ---- an element fake with a real child list and the records a browser writes ----

interface Doc {
	body: El;
}

class El {
	readonly classes = new Set<string>();
	children: El[] = [];
	parentElement: El | null = null;
	ownerDocument: Doc | undefined;
	css: Record<string, string> = {};
	attrs: Record<string, string> = {};
	width = 300;
	height = 150;
	clientWidth = 0;
	clientHeight = 0;
	scrollLeft = 0;
	scrollTop = 0;
	scrollWidth = 0;
	scrollHeight = 0;
	hidden = false;
	offsetParent: El | null = null;
	offsetLeft = 0;
	offsetTop = 0;
	ctx: Ctx | null = null;
	/** A canvas with no 2d context to give, as a browser at its canvas memory cap. */
	noContext = false;
	/** For a viewer canvas: what its pixels are, as the stubbed read reports them. */
	shade: "dark" | "light" | "unreadable" = "light";
	constructor(readonly tag: string, cls?: string | string[]) {
		for (const c of cls === undefined ? [] : Array.isArray(cls) ? cls : cls.split(" ")) if (c) this.classes.add(c);
	}
	get lastElementChild(): El | null {
		return this.children[this.children.length - 1] ?? null;
	}
	get nextElementSibling(): El | null {
		const p = this.parentElement;
		if (!p) return null;
		return p.children[p.children.indexOf(this) + 1] ?? null;
	}
	private setClass(c: string, on: boolean): void {
		if (this.classes.has(c) === on) return;
		if (on) this.classes.add(c);
		else this.classes.delete(c);
		emit({ type: "attributes", target: this, attributeName: "class", addedNodes: [], removedNodes: [] });
	}
	get classList() {
		return {
			contains: (c: string) => this.classes.has(c),
			add: (...c: string[]) => c.forEach((x) => this.setClass(x, true)),
			remove: (...c: string[]) => c.forEach((x) => this.setClass(x, false)),
			toggle: (c: string, on?: boolean) => this.setClass(c, on ?? !this.classes.has(c)),
		};
	}
	get className(): string {
		return [...this.classes].join(" ");
	}
	instanceOf(): boolean {
		return true;
	}
	/** Class selectors only (".a" or ".a, .b"), which is all the controller asks. */
	closest(selector: string): El | null {
		const want = selector.split(",").map((s) => s.trim());
		if (!want.every((s) => /^\.[\w-]+$/.test(s))) throw new Error(`the fake's closest takes class selectors, got ${selector}`);
		for (let at: El | null = this; at; at = at.parentElement) {
			if (want.some((s) => at!.classes.has(s.slice(1)))) return at;
		}
		return null;
	}
	private detach(): void {
		const p = this.parentElement;
		if (!p) return;
		p.children.splice(p.children.indexOf(this), 1);
		this.parentElement = null;
		emit({ type: "childList", target: p, attributeName: null, addedNodes: [], removedNodes: [this] });
	}
	insertBefore(n: El, ref: El | null): El {
		n.detach();
		const i = ref ? this.children.indexOf(ref) : -1;
		if (i < 0) this.children.push(n);
		else this.children.splice(i, 0, n);
		n.parentElement = this;
		emit({ type: "childList", target: this, attributeName: null, addedNodes: [n], removedNodes: [] });
		return n;
	}
	appendChild(n: El): El {
		return this.insertBefore(n, null);
	}
	remove(): void {
		this.detach();
	}
	createEl(tag: string, o?: { cls?: string | string[] }): El {
		return this.appendChild(new El(tag, o?.cls));
	}
	createDiv(o?: { cls?: string | string[] }): El {
		return this.createEl("div", o);
	}
	setAttribute(k: string, v: string): void {
		this.attrs[k] = v;
	}
	getAttribute(k: string): string | null {
		return this.attrs[k] ?? null;
	}
	hasAttribute(k: string): boolean {
		return k in this.attrs;
	}
	setCssProps(p: Record<string, string>): void {
		Object.assign(this.css, p);
	}
	setCssStyles(p: Record<string, string>): void {
		Object.assign(this.css, p);
	}
	toggleClass(c: string, on: boolean): void {
		this.setClass(c, on);
	}
	getContext(): CanvasRenderingContext2D | null {
		if (this.noContext) return null;
		this.ctx ??= new Ctx(this);
		return this.ctx.proxy;
	}
	toBlob(done: (blob: Blob | null) => void): void {
		done(new Blob(["png"]));
	}
	/** The scroller's page lookup by number, the one selector the controller hands it. */
	querySelector(sel: string): El | null {
		const n = /data-page-number="(\d+)"/.exec(sel)?.[1];
		return n === undefined ? null : (this.all().find((c) => c.attrs["data-page-number"] === n) ?? null);
	}
	/** `canvas:not(.handwriting-pdf-ink)`, as the viewer probe asks it: every canvas under here that is not ours. */
	querySelectorAll(sel: string): El[] {
		if (sel !== `canvas:not(.${OVERLAY_CLASS})`) return [];
		return this.all().filter((c) => c.tag === "canvas" && !c.classes.has(OVERLAY_CLASS));
	}
	getBoundingClientRect() {
		return { left: 0, top: 0, width: this.clientWidth, height: this.clientHeight, right: this.clientWidth, bottom: this.clientHeight };
	}
	/** Listeners by type, as the router, the pinch bridge and the palm shield add them; `fire` delivers to them. */
	readonly listeners = new Map<string, Array<(ev: unknown) => void>>();
	addEventListener(type: string, fn: (ev: unknown) => void): void {
		if (typeof fn !== "function") return;
		this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
	}
	removeEventListener(type: string, fn: (ev: unknown) => void): void {
		const list = this.listeners.get(type);
		if (list) this.listeners.set(type, list.filter((f) => f !== fn));
	}
	/** One event to every listener of its type, in the order they were added, as a browser dispatches it. */
	fire(ev: { type: string }): void {
		for (const fn of [...(this.listeners.get(ev.type) ?? [])]) fn(ev);
	}
	setPointerCapture(): void {}
	releasePointerCapture(): void {}
	contains(): boolean {
		return false;
	}
	get style() {
		return this.css;
	}
	/** Every element under this one, depth first. */
	all(): El[] {
		return this.children.flatMap((c) => [c, ...c.all()]);
	}
}

// ---- strokes ----

function stroke(id: string, tool: "pen" | "highlighter", cx: number, cy: number, color: string, page = 1): InkStroke {
	const points = [-20, 0, 20].map((d, i) => ({ x: cx + d, y: cy, pressure: 0.5, t: i * 8 }));
	return { id, tool, color, width: tool === "highlighter" ? 12 : 2, points, bbox: computeBBox(points, tool === "highlighter" ? 12 : 4), createdAt: 0, page };
}
const penAt = (id: string, cx: number, cy: number, page = 1) => stroke(id, "pen", cx, cy, "#000000", page);
const highlightAt = (id: string, cx: number, cy: number, page = 1) => stroke(id, "highlighter", cx, cy, "#ffd60a", page);
const saved = () => [penAt("a", 300, 200), highlightAt("h", 300, 200)];

function sample(x: number, y: number, t: number): PenSample {
	return { x, y, pressure: 0.5, timestamp: t, tiltX: 0, tiltY: 0 };
}

// ---- the rig ----

interface Priv {
	mounted: boolean;
	boundScroller: unknown;
	pair: { wetCanvas: El; headCanvas: El } | null;
	overlays: Map<number, { canvas: El }>;
	sync(): void;
	invalidateProbe(): void;
	penDown(s: PenSample, ev?: PointerEvent): void;
	penRaw(s: PenSample[], ev?: PointerEvent): void;
	penUp(ev?: PointerEvent): void;
	frame: unknown;
	selectionPage: number;
	selected: string[];
	snipSelection(): Promise<{ ok: boolean; reason?: string }>;
	mount(): void;
	unmount(): void;
}

interface Look {
	/** Obsidian's mark on the viewer's container: "Adapt to theme" is on. */
	themed: boolean;
	/** The body class of the window the PDF is in. */
	dark: boolean;
	assumption?: PdfPageAssumption;
}

interface Rig {
	priv: Priv;
	look: Look;
	container: El;
	scroller: El;
	/** Page 1's div. */
	page: El;
	pageEl(n: number): El;
	/** The viewer's whole-page canvas on page n, as it is now. */
	viewer(n?: number): El;
	/** The viewer draws page n again: its canvas replaced by a new element with these pixels. */
	rerender(n: number, shade: El["shade"]): El;
	strokes(): InkStroke[];
	setStrokes(ink: InkStroke[]): void;
	sync(): void;
	/** Run every timer and animation frame the controller asked for, until none is left; how many ran. */
	drain(): number;
	/** Run the timers and frames queued now, once, as one frame passing; not the ones they queue. How many ran. */
	tick(): number;
}

const cleanups: Array<() => void> = [];

/** A canvas of the viewer's own, spanning its page div, as pdf.js places one. */
function viewerCanvas(page: El, shade: El["shade"]): El {
	const c = new El("canvas");
	c.shade = shade;
	c.offsetParent = page;
	c.clientWidth = PAGE_W;
	c.clientHeight = PAGE_H;
	c.width = PAGE_W * 2;
	c.height = PAGE_H * 2;
	return c;
}

function rig(look: Look, ink: InkStroke[] = saved(), opts: { pages?: number; shade?: El["shade"]; loading?: boolean; persist?: (id: string) => void } = {}): Rig {
	resetTipModeForTest();
	const queued: Array<() => void> = [];
	let strokes = ink;
	const count = opts.pages ?? 1;
	const root = new El("div", "workspace-leaf-content");
	const container = root.createDiv({ cls: look.themed ? "pdf-container mod-themed" : "pdf-container" });
	const scroller = container.createDiv({ cls: "pdf-viewer-container" });
	const pages: El[] = [];
	for (let n = 1; n <= count; n++) {
		const page = scroller.createDiv({ cls: opts.loading ? "page loadingIcon" : "page" });
		page.attrs["data-page-number"] = String(n);
		page.appendChild(viewerCanvas(page, opts.shade ?? "light"));
		pages.push(page);
	}
	const body = new El("body", look.dark ? "theme-dark" : "theme-light");
	const doc: Doc = { body };
	container.ownerDocument = doc;
	vi.stubGlobal("document", doc);
	const size = () => {
		for (const page of pages) {
			page.clientWidth = PAGE_W;
			page.clientHeight = PAGE_H;
		}
		scroller.clientWidth = PAGE_W;
		scroller.clientHeight = PAGE_H;
		scroller.scrollWidth = PAGE_W;
		scroller.scrollHeight = count * PAGE_H + (count - 1) * GAP;
	};
	size();
	const boxes = () => pages.map((_, i) => ({ pageNumber: i + 1, leftPx: 0, topPx: i * (PAGE_H + GAP), widthPx: PAGE_W, heightPx: PAGE_H, hasCanvas: true }));
	probe.current = { scroller, scaleFactor: 1, scaleSource: "test", pages: boxes() };
	const win = {
		devicePixelRatio: 1,
		setTimeout: (cb: () => void) => {
			queued.push(cb);
			return queued.length;
		},
		clearTimeout: () => {},
		requestAnimationFrame: (cb: () => void) => {
			queued.push(cb);
			return queued.length;
		},
		cancelAnimationFrame: () => {},
		getComputedStyle: () => ({ position: "relative" }),
		navigator: { userAgent: "", platform: "", maxTouchPoints: 0 },
	};
	const controller = new PdfInkController(
		root as unknown as HTMLElement,
		win as unknown as Window,
		() => strokes,
		() => "doc-1",
		() => strokes,
		(op: InkOp) => {
			strokes = applyOp(strokes, op);
		},
		() => {},
		() => {},
		(id: string) => opts.persist?.(id),
		() => false,
		() => look.assumption ?? "darken"
	);
	setViewTurnSource(controller, () => 0);
	const priv = controller as unknown as Priv;
	priv.mounted = true;
	priv.boundScroller = scroller;
	const pageEl = (n: number) => pages[n - 1]!;
	const viewer = (n = 1) => {
		const own = pageEl(n).children.filter((c) => c.tag === "canvas" && !c.classes.has(OVERLAY_CLASS));
		const c = own[own.length - 1];
		if (!c) throw new Error(`page ${n} has no viewer canvas`);
		return c;
	};
	return {
		priv,
		look,
		container,
		scroller,
		page: pages[0]!,
		pageEl,
		viewer,
		rerender: (n, shade) => {
			const page = pageEl(n);
			viewer(n).remove();
			return page.insertBefore(viewerCanvas(page, shade), page.children[0] ?? null);
		},
		strokes: () => strokes,
		setStrokes: (next) => {
			strokes = next;
		},
		sync: () => {
			size();
			priv.invalidateProbe();
			priv.sync();
		},
		drain: () => {
			let ran = 0;
			for (let cb = queued.shift(); cb; cb = queued.shift()) {
				if (++ran > 50) throw new Error("the controller keeps asking for timers or frames");
				cb();
			}
			return ran;
		},
		tick: () => {
			const now = queued.splice(0);
			for (const cb of now) cb();
			return now.length;
		},
	};
}

beforeEach(() => {
	watches = [];
	probe.reads = [];
	setInlineTool("pen");
	vi.stubGlobal("Element", El);
	vi.stubGlobal("MutationObserver", FakeObserver);
	vi.stubGlobal("ResizeObserver", NoopResizeObserver);
});
afterEach(() => {
	for (const c of cleanups.splice(0).reverse()) c();
	setInlineTool("pen");
	probe.current = null;
	probe.reads = [];
	watches = [];
	vi.unstubAllGlobals();
});

/** How many times this canvas's pixels were read. */
const reads = (canvas: El) => probe.reads.filter((c) => c === canvas).length;

/** The saved pen canvas: the page's own overlay. */
function penCanvasOf(r: Rig, n = 1): El {
	const a = r.priv.overlays.get(n);
	if (!a) throw new Error(`no saved-ink canvas on page ${n}`);
	return a.canvas;
}
/** Every colour a canvas was filled or stroked in, lowercased, each once, in order. */
const colours = (...els: El[]) => [
	...new Set(els.flatMap((el) => (el.ctx?.paints ?? []).filter((p) => p.op === "fill" || p.op === "stroke").map((p) => p.style.toLowerCase()))),
];
/** A pen stroke on page 1, down and moved; the caller lifts it. */
function penDown(r: Rig): void {
	setInlineTool("pen");
	r.priv.penDown(sample(150, 400, 0), { pointerType: "pen" } as PointerEvent);
	r.priv.penRaw([sample(200, 400, 16), sample(250, 400, 32), sample(300, 400, 48)]);
}
/** With prediction on, the pen that penDown put down moves on slowly so the predicted tail paints: its colours, each once. */
function drawTail(r: Rig): string[] {
	setPrediction(true);
	cleanups.push(() => setPrediction(false));
	const pair = r.priv.pair!;
	const tail = (pair as unknown as { tail: { draw: (...a: unknown[]) => void } }).tail;
	const draw = tail.draw.bind(tail);
	const painted: string[] = [];
	tail.draw = (...a: unknown[]) => {
		const from = pair.headCanvas.ctx?.paints.length ?? 0;
		draw(...a);
		for (const p of pair.headCanvas.ctx?.paints.slice(from) ?? []) {
			const c = p.style.toLowerCase();
			if ((p.op === "fill" || p.op === "stroke") && !painted.includes(c)) painted.push(c);
		}
	};
	// Slow and straight, so the tail stays inside its 10 px cap and is not suppressed.
	const slow = [64, 80, 96, 112, 128].map((t, i) => sample(304 + i * 4, 400, t));
	r.priv.penRaw(slow, { pointerType: "pen", buttons: 1, button: 0, timeStamp: 128 } as PointerEvent);
	return painted;
}

const WHITE = "#ffffff";
const BLACK = "#000000";
const BLUE = "#1e66f5";
const YELLOW = "#ffd60a";
/** White, grey or black ink readable on a white page. */
const DARK_ON_LIGHT = "#000000";
/** Black ink readable on a dark page. */
const LIGHT_ON_DARK = "#e6e6e6";
const white = (id: string, y = 200) => stroke(id, "pen", 300, y, WHITE);
const black = (id: string, y = 300) => stroke(id, "pen", 300, y, BLACK);

/** The readable-ink switch and the pen's colour for this cell, put back after it. */
function readable(on: boolean, pen = WHITE): void {
	const had = getInkColorHex("pen");
	InkTheme.resetInkTheme();
	InkTheme.setInkReadableOnScreen(on);
	setInkColorHex("pen", pen);
	cleanups.push(() => {
		setInkColorHex("pen", had);
		InkTheme.resetInkTheme();
	});
}

describe("READABLE-INK-PDF-01: the readable-ink switch on PDF pages, on screen", () => {
	it("i thought it was all drawn white ink that will turn black on a white background: switch on, white ink, a white PDF page, dark theme", () => {
		readable(true);
		const r = rig({ themed: false, dark: true }, [white("w")], { shade: "light" });
		r.sync();
		expect(colours(penCanvasOf(r)), "the saved white ink on a white page").toEqual([DARK_ON_LIGHT]);
		penDown(r);
		const tail = drawTail(r);
		const pair = r.priv.pair!;
		expect(colours(pair.wetCanvas, pair.headCanvas), "the live white ink on a white page: wet and head").toEqual([DARK_ON_LIGHT]);
		expect(tail, "the live white ink on a white page: the predicted tail").toEqual([DARK_ON_LIGHT]);
		r.priv.penUp();
		r.drain();
		expect(r.strokes().map((s) => s.color), "the saved colours").toEqual([WHITE, WHITE]);
		expect(colours(penCanvasOf(r)), "the white ink after the lift").toEqual([DARK_ON_LIGHT]);
	});

	it("control, switch off: white ink on a white page paints as saved, live and after the lift, and no pixel is read", () => {
		readable(false);
		const r = rig({ themed: false, dark: true }, [white("w")], { shade: "light" });
		r.sync();
		expect(colours(penCanvasOf(r)), "the saved white ink").toEqual([WHITE]);
		penDown(r);
		const tail = drawTail(r);
		const pair = r.priv.pair!;
		expect(colours(pair.wetCanvas, pair.headCanvas), "the live white ink: wet and head").toEqual([WHITE]);
		expect(tail, "the live white ink: the predicted tail").toEqual([WHITE]);
		r.priv.penUp();
		r.drain();
		r.sync();
		expect(colours(penCanvasOf(r)), "the white ink after the lift").toEqual([WHITE]);
		expect(probe.reads.length, "pixels read with the switch off on a page with no highlight").toBe(0);
	});

	it("control, switch off: a page holding a highlight is read once, as before", () => {
		readable(false);
		const r = rig({ themed: false, dark: false }, [white("w"), stroke("h", "highlighter", 300, 400, YELLOW)], { shade: "light" });
		r.sync();
		r.sync();
		expect(reads(r.viewer()), "reads of a page holding a highlight").toBe(1);
	});

	it("a page the PDF file draws dark: white ink stays white and black ink shows light, the page read once", () => {
		readable(true);
		const r = rig({ themed: false, dark: false }, [white("w"), black("b")], { shade: "dark" });
		r.sync();
		r.sync();
		expect(reads(r.viewer()), "reads of the page").toBe(1);
		expect(colours(penCanvasOf(r)).sort(), "white and black ink on a dark page").toEqual([LIGHT_ON_DARK, WHITE].sort());
	});

	it("where the app shows the pages dark: black ink shows light, white stays white, and no pixel is read", () => {
		readable(true);
		const r = rig({ themed: true, dark: true }, [white("w"), black("b")], { shade: "light" });
		r.sync();
		expect(probe.reads.length, "pixels read under the app's dark pages").toBe(0);
		expect(colours(penCanvasOf(r)).sort(), "white and black ink on the app's dark pages").toEqual([LIGHT_ON_DARK, WHITE].sort());
	});

	it("on a dark theme with white PDF pages, black ink stays black", () => {
		readable(true, BLACK);
		const r = rig({ themed: false, dark: true }, [black("b")], { shade: "light" });
		r.sync();
		expect(colours(penCanvasOf(r)), "black ink on a white page").toEqual([BLACK]);
	});

	it("a read that lands repaints the page's saved ink at once", () => {
		readable(true);
		const r = rig({ themed: false, dark: false }, [white("w")], { loading: true });
		const canvas = r.viewer();
		r.sync();
		expect(reads(canvas), "precondition: a page still drawing is not read").toBe(0);
		expect(colours(penCanvasOf(r)), "precondition: light until read").toEqual([DARK_ON_LIGHT]);
		canvas.shade = "dark";
		r.page.classes.delete("loadingIcon");
		r.sync();
		expect(reads(canvas), "the finished page read once").toBe(1);
		expect(colours(penCanvasOf(r)), "the saved ink after the read").toContain(WHITE);
	});

	it("no pixel is read while a pen is down; the lift's own sync reads the page once", () => {
		readable(true);
		const r = rig({ themed: false, dark: false }, [white("w")], { loading: true });
		const canvas = r.viewer();
		r.sync();
		penDown(r);
		canvas.shade = "dark";
		r.page.classes.delete("loadingIcon");
		r.sync();
		expect(reads(canvas), "reads with the pen down").toBe(0);
		const pair = r.priv.pair!;
		expect(colours(pair.wetCanvas, pair.headCanvas), "the live stroke keeps its pen-down answer").toEqual([DARK_ON_LIGHT]);
		r.priv.penUp();
		r.drain();
		expect(reads(canvas), "reads after the lift").toBe(1);
	});

	it("the flatten row's \"Lighten for dark pages\" does not decide: a white page is read and white ink shows dark", () => {
		readable(true);
		const r = rig({ themed: false, dark: false, assumption: "lighten" }, [white("w")], { shade: "light" });
		r.sync();
		expect(reads(r.viewer()), "reads of the page").toBe(1);
		expect(colours(penCanvasOf(r)), "white ink on a white page").toEqual([DARK_ON_LIGHT]);
	});

	it("highlighter and coloured ink paint as saved with the switch on", () => {
		readable(true, BLUE);
		const r = rig({ themed: false, dark: true }, [stroke("c", "pen", 300, 200, BLUE), stroke("h", "highlighter", 300, 400, YELLOW)], { shade: "light" });
		r.sync();
		const ours = r.page.all().filter((c) => c.tag === "canvas" && c.classes.has(OVERLAY_CLASS));
		expect(colours(...ours).sort(), "coloured pen and highlighter").toEqual([BLUE, YELLOW].sort());
	});
});

const GREY = "#5f6673";

/**
 * A strip swatch tapped (pickStripColor), reaching this PDF through the call PluginOnload's strip callback makes.
 * Returns how many syncs the pick ran.
 */
function pickPenColour(r: Rig, name: string, hex: string): number {
	const c = r.priv as unknown as PdfInkController;
	let synced = 0;
	const sync = r.priv.sync.bind(r.priv);
	r.priv.sync = () => {
		synced++;
		sync();
	};
	const undo = addStripSurface(() => c.syncForTool());
	try {
		pickStripColor(name, hex);
	} finally {
		undo();
		r.priv.sync = sync;
	}
	return synced;
}

describe("the first white, grey or black pen stroke on a page the PDF file draws dark", () => {
	it("control: a page that already holds black ink is read first, and a live black stroke there shows as its saved copy", () => {
		readable(true, BLACK);
		const r = rig({ themed: false, dark: false }, [black("b")], { shade: "dark" });
		r.sync();
		expect(reads(r.viewer()), "precondition: the page was read before the pen came down").toBe(1);
		penDown(r);
		const pair = r.priv.pair!;
		const live = colours(pair.wetCanvas, pair.headCanvas);
		r.priv.penUp();
		r.drain();
		expect(colours(penCanvasOf(r)), "the saved black ink on the dark page").toEqual([LIGHT_ON_DARK]);
		expect(live, "the live black stroke on the same dark page").toEqual([LIGHT_ON_DARK]);
	});

	it("a page with no ink yet: the live black stroke shows as its saved copy shows after the lift", () => {
		readable(true, BLACK);
		const r = rig({ themed: false, dark: false }, [], { shade: "dark" });
		r.sync();
		expect(reads(r.viewer()), "a page with no ink is read once before the pen while the pen holds black").toBe(1);
		penDown(r);
		const pair = r.priv.pair!;
		const live = colours(pair.wetCanvas, pair.headCanvas);
		r.priv.penUp();
		r.drain();
		expect(r.strokes().map((s) => s.color), "the saved colour, unchanged").toEqual([BLACK]);
		expect(colours(penCanvasOf(r)), "the saved black ink after the lift, on the dark page").toEqual([LIGHT_ON_DARK]);
		expect(live, "the live black stroke on the same dark page").toEqual([LIGHT_ON_DARK]);
		expect(reads(r.viewer()), "no read from pen-down to the lift").toBe(1);
	});

	it("a page holding only coloured ink: the live white stroke shows as its saved copy shows after the lift", () => {
		readable(true, WHITE);
		const r = rig({ themed: false, dark: false }, [stroke("c", "pen", 300, 200, BLUE)], { shade: "dark" });
		r.sync();
		expect(reads(r.viewer()), "a page with coloured ink only is read once before the pen while the pen holds white").toBe(1);
		penDown(r);
		const pair = r.priv.pair!;
		const live = colours(pair.wetCanvas, pair.headCanvas);
		r.priv.penUp();
		r.drain();
		expect(r.strokes().map((s) => s.color), "the saved colours, unchanged").toEqual([BLUE, WHITE]);
		expect(colours(penCanvasOf(r)), "the saved ink after the lift, on the dark page").toContain(WHITE);
		expect(live, "the live white stroke on the same dark page").toEqual([WHITE]);
		expect(reads(r.viewer()), "no read from pen-down to the lift").toBe(1);
	});

	it("a page with no ink yet: the live grey stroke shows as its saved copy shows after the lift", () => {
		readable(true, GREY);
		const r = rig({ themed: false, dark: false }, [], { shade: "dark" });
		r.sync();
		penDown(r);
		const pair = r.priv.pair!;
		const live = colours(pair.wetCanvas, pair.headCanvas);
		r.priv.penUp();
		r.drain();
		expect(r.strokes().map((s) => s.color), "the saved colour, unchanged").toEqual([GREY]);
		expect(live, "the live grey stroke on the same dark page").toEqual(colours(penCanvasOf(r)));
		expect(reads(r.viewer()), "the page read once in all").toBe(1);
	});

	it.each([
		["black", BLACK],
		["grey", GREY],
		["white", WHITE],
	])("a pen changed to %s on the strip lands with no sync between: the page is read in the pick, and the live stroke shows as its saved copy", (name, hex) => {
		readable(true, BLUE);
		const r = rig({ themed: false, dark: false }, [], { shade: "dark" });
		r.sync();
		expect(reads(r.viewer()), "precondition: a blue pen leaves a page with no ink unread").toBe(0);
		expect(pickPenColour(r, name, hex), "syncs the pick ran").toBe(1);
		expect(reads(r.viewer()), "read in the pick's own task").toBe(1);
		penDown(r);
		const pair = r.priv.pair!;
		const live = colours(pair.wetCanvas, pair.headCanvas);
		r.priv.penUp();
		r.drain();
		expect(r.strokes().map((s) => s.color), "the saved colour, unchanged").toEqual([hex]);
		expect(live, "the live stroke on the dark page").toEqual(colours(penCanvasOf(r)));
		expect(reads(r.viewer()), "the page read once in all").toBe(1);
		expect(pickPenColour(r, name, hex), "the same colour picked again").toBe(0);
	});

	it("a pen holding a colour: a page with no white, grey or black ink is not read, and a pick of another colour runs no sync", () => {
		readable(true, BLUE);
		const r = rig({ themed: false, dark: false }, [stroke("c", "pen", 300, 200, BLUE)], { shade: "dark" });
		r.sync();
		penDown(r);
		r.priv.penUp();
		r.drain();
		r.sync();
		expect(pickPenColour(r, "red", "#cf3040"), "syncs the pick ran").toBe(0);
		r.sync();
		expect(probe.reads.length, "pixels read while the pen holds a colour").toBe(0);
	});

	it("switch off: a pen changed to black runs no sync and no pixel is read, before, during or after the stroke", () => {
		readable(false, BLUE);
		const r = rig({ themed: false, dark: false }, [], { shade: "dark" });
		r.sync();
		expect(pickPenColour(r, "black", BLACK), "syncs the pick ran").toBe(0);
		penDown(r);
		r.priv.penUp();
		r.drain();
		r.sync();
		expect(probe.reads.length, "pixels read with the switch off").toBe(0);
	});

	it("the app's dark pages: a pen changed to black runs no sync and no pixel is read", () => {
		readable(true, BLUE);
		const r = rig({ themed: true, dark: true }, [], { shade: "dark" });
		r.sync();
		expect(pickPenColour(r, "black", BLACK), "syncs the pick ran").toBe(0);
		penDown(r);
		r.priv.penUp();
		r.drain();
		r.sync();
		expect(probe.reads.length, "pixels read under the app's dark pages").toBe(0);
	});
});
