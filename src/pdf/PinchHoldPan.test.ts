/**
 * A pan the pen starts while a pinch's settle is still owed: the pen path drops that settle, so the pan's lift
 * leaves the page where the pan put it. The Pan tool on a held selection is not a pan: it drags the selection, moves no
 * page, and keeps the settle for its lift, as the lasso tool's grab does. Driven through the real controller pen-down
 * (pan or lasso tip mode), move and lift, with a real PinchBridge on the viewer stub, wired as the bind wires it (attach
 * to the scroller, allowed while idle).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InkOp } from "../inline/InkHistory";
import type { InkStroke } from "../ink/Stroke";
import { resetTipModeForTest, setTipMode } from "../inline/TipMode";
import type { PenSample } from "../input/PointerRouter";
import { PdfViewerStub, type StubTimers } from "../testUtils/PdfViewerStub";
import { applyOp } from "./PdfInkHistory";
import { PinchBridge } from "./PinchBridge";
const probe = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("./PdfViewerProbe", () => ({ probeViewer: () => probe.current, viewerCanvasOf: () => null }));
import { PdfInkController } from "./PdfInkController";

// Node has neither WheelEvent nor HTMLElement; the bridge builds wheels and the stub's elements need a prototype.
const g = globalThis as unknown as Record<string, unknown>;
g["WheelEvent"] ??= class {
	constructor(type: string, init: Record<string, unknown>) {
		Object.assign(this, { type }, init);
	}
};
g["HTMLElement"] ??= class {};
const timers: StubTimers = {
	setTimeout: (fn, ms) => setTimeout(fn, ms) as unknown as number,
	clearTimeout: (id) => clearTimeout(id),
};

/** The viewer takes this long to apply a wheel's zoom, as pdf.js does after its own frame. */
const ZOOM_LAG_MS = 40;
/** Long enough for every settle the pinch owes and the whole ease after it. */
const AT_REST_MS = 1500;
const T0 = 100000;

type Pen = {
	boundScroller: unknown;
	pinchBridge: PinchBridge;
	idle: boolean;
	cursorEl: unknown;
	showCursor(s: PenSample): unknown;
	attachPair(pageEl: unknown, box: unknown): void;
	ensureOverlay(page: number): void;
	penDown(s: PenSample, ev?: PointerEvent): void;
	penRaw(s: PenSample[], ev?: PointerEvent): void;
	penUp(ev?: PointerEvent): void;
	selected: string[];
	selectionPage: number;
};

/** One stroke on page 1 whose box covers the whole page, so a contact anywhere lands on it. */
const HELD: InkStroke = {
	id: "held",
	tool: "pen",
	color: "#000000",
	width: 2,
	points: [{ x: 10, y: 10, pressure: 0.5, t: 0 }],
	bbox: { x: 0, y: 0, width: 20000, height: 20000 },
	createdAt: 0,
	page: 1,
};

function sample(x: number, y: number, timestamp: number): PenSample {
	return { x, y, pressure: 0.5, timestamp, tiltX: 0, tiltY: 0 };
}

/**
 * A pane at zoom 1 scrolled to (300, 300), whose viewer applies a wheel's zoom lagMs late, under a controller whose pinch
 * bridge sits on it. `held`: that stroke is on page 1 and held as the selection.
 */
function rig(held?: InkStroke): { v: PdfViewerStub; pen: Pen; bridge: PinchBridge } {
	const v = new PdfViewerStub(timers);
	const dispatch = v.el.dispatchEvent.bind(v.el);
	(v.el as unknown as { dispatchEvent: (e: Event) => boolean }).dispatchEvent = (e: Event) => {
		const before = v.scale;
		const out = dispatch(e);
		const after = v.scale;
		v.scale = before;
		if (after !== before) setTimeout(() => { v.scale = after; }, ZOOM_LAG_MS);
		return out;
	};
	// The pan's grabbing hand goes on through the scroller's class list.
	(v.el as unknown as { classList: unknown }).classList = { add() {}, remove() {}, contains: () => false };
	v.scale = 1;
	v.el.scrollLeft = 300;
	v.el.scrollTop = 300;
	// One page that covers the whole pane wherever it is scrolled, so the pen always lands on it.
	probe.current = {
		scroller: v.el, scaleFactor: 1, scaleSource: "test",
		pages: [{ pageNumber: 1, leftPx: 0, topPx: 0, widthPx: 20000, heightPx: 20000, hasCanvas: true }],
	};
	let ink: InkStroke[] = held ? [held] : [];
	const win = {
		devicePixelRatio: 1,
		setTimeout: (fn: () => void, ms?: number) => setTimeout(fn, ms) as unknown as number,
		clearTimeout: (id: number) => clearTimeout(id),
		getComputedStyle: () => ({ position: "relative" }),
		requestAnimationFrame: (cb: (t: number) => void) => setTimeout(() => cb(Date.now()), 16) as unknown as number,
		cancelAnimationFrame: (id: number) => clearTimeout(id),
	};
	const controller = new PdfInkController(
		{} as HTMLElement,
		win as unknown as Window,
		(page) => ink.filter((s) => s.page === page),
		() => "pdf-id",
		() => ink,
		(op: InkOp) => {
			ink = applyOp(ink, op);
		},
		() => {},
		() => {},
		vi.fn()
	);
	const pen = controller as unknown as Pen;
	pen.boundScroller = v.el;
	pen.cursorEl = { setCssStyles() {}, parentElement: null };
	pen.showCursor = () => "wrote";
	// A pan draws nothing: no ink layer is put on the stub's page.
	pen.attachPair = () => {};
	pen.ensureOverlay = () => {};
	// As the bind wires it: the bridge on the scroller, bridging only while the controller is idle, reading the viewer's scale.
	const bridge = new PinchBridge(() => pen.idle, v.read);
	bridge.attach(v.el);
	pen.pinchBridge = bridge;
	if (held) {
		pen.selected = [held.id];
		pen.selectionPage = 1;
	}
	return { v, pen, bridge };
}

describe("a pan the pen starts while a pinch's settle is still owed", () => {
	let bridges: PinchBridge[] = [];

	beforeEach(() => {
		vi.useFakeTimers();
		resetTipModeForTest();
		bridges = [];
	});
	afterEach(() => {
		for (const b of bridges) b.dispose();
		setTipMode("nib");
		resetTipModeForTest();
		vi.useRealTimers();
	});

	it("pinch, the pan pen lands 20 ms after the fingers lift, the zoom lands, the pen drags the page, lifts: the page stays where the pan left it", () => {
		const { v, pen, bridge } = rig();
		bridges.push(bridge);
		setTipMode("pan");
		v.pinch(1.6, 500, 400);
		expect(v.wheels.length, "premise: the pinch sent its wheel").toBeGreaterThan(0);
		vi.advanceTimersByTime(20);
		expect(v.scale, "premise: the zoom has not landed yet").toBe(1);
		const down = { buttons: 1, button: 0, pointerType: "pen" } as PointerEvent;
		pen.penDown(sample(500, 400, T0), down);
		vi.advanceTimersByTime(300);
		expect(v.scale, "premise: the zoom landed while the pen was down").not.toBe(1);
		const before = { x: v.sx, y: v.sy };
		for (let i = 1; i <= 5; i++) {
			pen.penRaw([sample(500, 400 + i * 30, T0 + i * 16)], { buttons: 1, button: -1, pointerType: "pen" } as PointerEvent);
			vi.advanceTimersByTime(16);
		}
		const left = { x: v.sx, y: v.sy };
		expect(Math.abs(left.y - before.y), `premise: the pan moved the page (y ${before.y} -> ${left.y})`).toBeGreaterThanOrEqual(100);
		pen.penUp({ type: "pointerup", pointerType: "pen", clientX: 500, clientY: 550, timeStamp: T0 + 100 } as PointerEvent);
		vi.advanceTimersByTime(AT_REST_MS);
		expect(Math.abs(v.sx - left.x), `after the lift: x ${v.sx}, where the pan left it ${left.x}`).toBeLessThanOrEqual(0.5);
		expect(Math.abs(v.sy - left.y), `after the lift: y ${v.sy}, where the pan left it ${left.y}`).toBeLessThanOrEqual(0.5);
		expect(v.transform, "nothing eases the page after the lift").toBe("");
	});

	/**
	 * Pinch with a selection held; the pen in `mode` lands on the selection 20 ms after the fingers lift, the zoom lands
	 * while it is down, it drags the selection, lifts. Where the page rests once everything has settled.
	 */
	function grabAfterPinch(mode: "pan" | "lasso"): { x: number; y: number; transform: string } {
		const { v, pen, bridge } = rig({ ...HELD });
		bridges.push(bridge);
		setTipMode(mode);
		v.pinch(1.6, 500, 400);
		expect(v.wheels.length, `${mode}: premise: the pinch sent its wheel`).toBeGreaterThan(0);
		vi.advanceTimersByTime(20);
		expect(v.scale, `${mode}: premise: the zoom has not landed yet`).toBe(1);
		pen.penDown(sample(500, 400, T0), { buttons: 1, button: 0, pointerType: "pen" } as PointerEvent);
		expect(pen.selected, `${mode}: premise: the pen grabbed the held selection`).toEqual([HELD.id]);
		vi.advanceTimersByTime(300);
		expect(v.scale, `${mode}: premise: the zoom landed while the pen was down`).not.toBe(1);
		for (let i = 1; i <= 5; i++) {
			pen.penRaw([sample(500, 400 + i * 30, T0 + i * 16)], { buttons: 1, button: -1, pointerType: "pen" } as PointerEvent);
			vi.advanceTimersByTime(16);
		}
		pen.penUp({ type: "pointerup", pointerType: "pen", clientX: 500, clientY: 550, timeStamp: T0 + 100 } as PointerEvent);
		vi.advanceTimersByTime(AT_REST_MS);
		return { x: v.sx, y: v.sy, transform: v.transform };
	}

	it("pinch, a selection held, the Pan-tool pen lands on it 20 ms after the fingers lift, the zoom lands, it drags the selection, lifts: the page rests where the lasso tool's grab leaves it", () => {
		const lasso = grabAfterPinch("lasso");
		const pan = grabAfterPinch("pan");
		expect(Math.abs(pan.x - lasso.x), `x: Pan-tool grab ${pan.x}, lasso grab ${lasso.x}`).toBeLessThanOrEqual(0.5);
		expect(Math.abs(pan.y - lasso.y), `y: Pan-tool grab ${pan.y}, lasso grab ${lasso.y}`).toBeLessThanOrEqual(0.5);
		expect(pan.transform, "nothing eases the page after the lift").toBe(lasso.transform);
	});
});
