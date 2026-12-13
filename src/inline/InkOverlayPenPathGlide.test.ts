/** Pen only, editor: a scroll drag lifted at speed glides on with the finger flick's glide, through the router. */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { InlinePenRouter } from "./InlinePenRouter";
import { InkOverlayPlugin, releaseTipModes, setInlineTool, setPenReticle } from "./InkOverlay";
import { RigDocument, RigEl, RigWin } from "./mountRig.test.util";
import { mountPenOnlyGate, resetPenOnlyForTest, setPenOnly, unmountPenOnlyGate } from "./PenOnlyTouch";
import { resetPenToolsForTest } from "./PenToolsMode";
import { SelectionModel } from "../objects/SelectionModel";
import { Camera } from "../camera/Camera";
import { StrokeFrame } from "./StrokeFrame";
import { resetTipModeForTest, setTipMode } from "./TipMode";
import { DEFAULT_PEN } from "../ink/PenStyle";
import { setPenInk } from "./PenInk";
import type { PenSample } from "../input/PointerRouter";
import { fakeEl, installFakeWindow, penEvent, rafCallbacks, recorder } from "../../test/routerHarness";

/** Where every drag starts: deep inside a 20000 px range, so no glide here meets an end. */
const START = 5000;
/** A flick: 12 moves of 20 px, 16 ms apart, so 1.25 px/ms. */
const FAST = 20;
/** A slow drag: 2 px per 16 ms, under the speed that starts a glide. */
const SLOW = 2;

interface Proto {
	penDown(this: unknown, s: PenSample, ev: PointerEvent): void;
	penRaw(this: unknown, s: PenSample[], ev: PointerEvent): void;
	penUp(this: unknown, ev?: PointerEvent): void;
}
const proto = InkOverlayPlugin.prototype as unknown as Proto;

type El = ReturnType<typeof fakeEl> & { scrollWidth: number; clientWidth: number; scrollHeight: number; clientHeight: number };

interface Rig {
	inst: Record<string, unknown>;
	el: El;
	router: InlinePenRouter;
	inked: () => number;
	/** Each sample the router handed the overlay's pen down. */
	downs: PenSample[];
}

let clock = 1000;
let undoWindow: () => void;
const routers: InlinePenRouter[] = [];
const gates: object[] = [];

/**
 * A real overlay's pen path behind a real router on one scroller, column 200 to 600 of a pane 0 to 800. The fields
 * are the ones its pen down, moves and lift read; what the lift runs ahead of its pan branch is stubbed, none of it
 * under test here.
 */
function rig(canvasOn: boolean): Rig {
	resetPenToolsForTest();
	const noop = (): void => undefined;
	const el = Object.assign(fakeEl(), {
		scrollWidth: 800,
		clientWidth: 800,
		scrollHeight: 600 + 20000,
		clientHeight: 600,
		scrollTo(o: { left?: number; top?: number }) {
			if (o.left !== undefined) el.scrollLeft = o.left;
			if (o.top !== undefined) el.scrollTop = o.top;
		},
	}) as El;
	el.scrollTop = START;
	let strokes = 0;
	const downs: PenSample[] = [];
	const v = Object.create(InkOverlayPlugin.prototype) as Record<string, unknown>;
	v.mode = "ink";
	v.canvasMode = canvasOn;
	v.camera = new Camera();
	v.scale = 1;
	v.cssScale = 1;
	v.fontZoom = 1;
	v.selection = new SelectionModel();
	v.lassoPts = [];
	v.lassoActive = false;
	v.dragFrom = null;
	v.dragTotal = null;
	v.panLast = null;
	v.erased = [];
	v.eraseFrom = [];
	v.mobileTools = null;
	v.hoverWatchdog = null;
	v.mouseStroke = false;
	v.frame = new StrokeFrame();
	v.viewportPan = { x: 0, y: 0 };
	v.previewInkOffset = 0;
	v.penCursorEl = { setAttribute: noop, classList: { add: noop, remove: noop }, setCssStyles: noop };
	v.penStyle = { ...DEFAULT_PEN };
	v.highlighterStyle = { ...DEFAULT_PEN };
	const wet = { shape: true, beginStroke: () => void strokes++, contactHalfWidth: () => 1 };
	v.wet = wet;
	v.highlightWet = wet;
	v.allocateWet = noop;
	v.allocateHighlightPair = noop;
	v.dressTail = noop;
	v.predReal = [];
	v.predLastTail = [];
	v.tail = { clear: noop, drawHead: noop, prepareLive: noop };
	v.view = {
		hasFocus: true,
		focus: noop,
		scrollDOM: el,
		contentDOM: { children: [], getBoundingClientRect: () => ({ left: 200, right: 600, top: 0, bottom: 2000, width: 400, height: 2000 }) },
		dom: { ownerDocument: { defaultView: { devicePixelRatio: 1, setTimeout: () => 1, clearTimeout: noop } } },
	};
	v.container = { getBoundingClientRect: () => ({ left: 0, top: 0 }) };
	v.syncCamera = noop;
	v.captureProbeGeometry = noop;
	v.recordPenDownState = noop;
	v.redrawSelectionUI = noop;
	v.selectionBounds = () => null;
	v.updateExtent = noop;
	v.filePath = (): string | null => "note.md";
	v.startFrameTicker = noop;
	v.ensurePenTools = noop;
	v.probeSample = noop;
	v.beginSnapPreview = noop;
	for (const k of ["retryCanvasOffReset", "releaseHeldFontRef", "replayDeferredResize", "resumeStrandedPan", "hidePenCursor", "restoreReticleAfterPan"]) v[k] = noop;
	const rec = recorder();
	const router = new InlinePenRouter(
		el as unknown as HTMLElement,
		el as unknown as HTMLElement,
		{
			...rec.cb,
			onPenDown: (s: PenSample, ev: PointerEvent) => {
				downs.push(s);
				proto.penDown.call(v, s, ev);
			},
			onPenRaw: (s: PenSample[], ev: PointerEvent) => proto.penRaw.call(v, s, ev),
			onPenUp: (ev?: PointerEvent) => proto.penUp.call(v, ev),
			fingerInk: () => false,
			penOff: () => false,
			overscrollAllowancePx: () => 0,
		},
		() => 1,
	);
	// The overlay hands the router its canvas answer at mount: on, the glide runs on the canvas curve.
	router.setCanvasMomentumDisabled(canvasOn);
	v.router = router;
	routers.push(router);
	// The edge strips: a pane 0 to 800 wide, the canvas answer the overlay's own.
	const pane = new RigEl("div", new RigDocument(), "workspace-leaf-content");
	const strip = { host: () => pane as unknown as HTMLElement, canvasOn: () => v.canvasMode === true };
	(mountPenOnlyGate as unknown as (...args: unknown[]) => void)(v, el, new RigWin(), () => false, strip);
	gates.push(v);
	return { inst: v, el, router, inked: () => strokes, downs };
}

function fire(r: Rig, ev: PointerEvent): void {
	const h = r.el.handlers.get(ev.type);
	if (!h) throw new Error(`router registered no handler for ${ev.type}`);
	h(ev);
}

function pen(r: Rig, type: string, x: number, y: number): PointerEvent {
	clock += 16;
	const end = type === "pointerup" || type === "pointercancel";
	const ev = penEvent(type, clock, { pointerId: 7, pointerType: "pen", x, y, pressure: end ? 0 : 0.5, buttons: end ? 0 : 1 });
	fire(r, ev);
	return ev;
}

/** A pen row with its own pressure and buttons: pressure 0 with no contact bit is the hover row of a lift that sent no pointerup. */
function penRow(r: Rig, type: string, x: number, y: number, pressure: number, buttons: number): void {
	clock += 16;
	fire(r, penEvent(type, clock, { pointerId: 7, pointerType: "pen", x, y, pressure, buttons }));
}

function finger(r: Rig, type: string, x: number, y: number): void {
	clock += 16;
	const end = type === "pointerup" || type === "pointercancel";
	fire(r, penEvent(type, clock, { pointerId: 31, pointerType: "touch", x, y, pressure: 0, buttons: end ? 0 : 1 }));
}

/** Lands at (x, 400), moves up `step` px twelve times, 16 ms apart, then ends with `end`. Returns the scroll at the end. */
function drag(r: Rig, by: typeof pen | typeof finger, x: number, step: number, end = "pointerup"): number {
	by(r, "pointerdown", x, 400);
	for (let i = 1; i <= 12; i++) by(r, "pointermove", x, 400 - i * step);
	by(r, end, x, 400 - 12 * step);
	return r.el.scrollTop;
}

/** Runs waiting frames, 16 ms apart, up to `max`; the scroll after each. */
function frames(r: Rig, max = 2000): number[] {
	const tops: number[] = [];
	for (let i = 0; i < max && rafCallbacks.size > 0; i++) {
		const [id, cb] = rafCallbacks.entries().next().value as [number, FrameRequestCallback];
		rafCallbacks.delete(id);
		clock += 16;
		cb(clock);
		tops.push(r.el.scrollTop);
	}
	return tops;
}

function gliding(r: Rig): boolean {
	return (r.router as unknown as { flingRaf: number }).flingRaf !== 0;
}

describe("pen only, editor: a scroll drag lifted at speed glides on", () => {
	beforeAll(() => {
		undoWindow = installFakeWindow();
	});

	afterAll(() => {
		undoWindow();
	});

	beforeEach(() => {
		clock = 1000;
		rafCallbacks.clear();
		vi.spyOn(performance, "now").mockImplementation(() => clock);
		resetTipModeForTest();
		releaseTipModes();
		setTipMode("nib");
		setInlineTool("pen");
		setPenReticle(true);
		setPenInk(true);
		resetPenOnlyForTest();
		setPenOnly(true);
	});

	afterEach(() => {
		for (const r of routers.splice(0)) r.dispose();
		for (const o of gates.splice(0)) unmountPenOnlyGate(o);
		rafCallbacks.clear();
		vi.restoreAllMocks();
		resetTipModeForTest();
		releaseTipModes();
		setPenInk(true);
		resetPenOnlyForTest();
	});

	it("PG1 canvas on: a fast lift off an edge strip glides on, the same way and as far as a finger flick at the same speed", () => {
		const r = rig(true);
		const lift = drag(r, pen, 8, FAST);
		expect(lift, "premise: the strip drag did not scroll 240").toBe(START + 12 * FAST);
		expect(gliding(r), "claim: no glide after a fast strip lift").toBe(true);
		const tops = frames(r);
		expect(rafCallbacks.size, "claim: the glide did not come to rest").toBe(0);
		const first = (tops[0] ?? lift) - lift;
		expect(first, "claim: the first glide frame jumped back or stood still").toBeGreaterThan(0);
		expect(first, "claim: the first glide frame jumped ahead of the drag").toBeLessThanOrEqual(2 * FAST);
		const rest = (tops.at(-1) ?? lift) - lift;
		const f = rig(true);
		const fLift = drag(f, finger, 400, FAST);
		const fRest = (frames(f).at(-1) ?? fLift) - fLift;
		expect(fRest, "premise: the finger flick did not glide").toBeGreaterThan(100);
		expect(Math.abs(rest - fRest), `claim: the pen glide went ${rest} px, the finger flick ${fRest} px`).toBeLessThanOrEqual(1);
	});

	it("PG2 canvas off: a fast lift beside the text column glides on and slows to a stop on the finger flick's curve", () => {
		for (const x of [100, 700]) {
			const r = rig(false);
			const lift = drag(r, pen, x, FAST);
			expect(lift, `premise: the margin drag at x ${x} did not scroll 240`).toBe(START + 12 * FAST);
			expect(gliding(r), `claim: no glide after a fast margin lift at x ${x}`).toBe(true);
			const tops = frames(r);
			expect(rafCallbacks.size, `claim: the glide at x ${x} did not come to rest`).toBe(0);
			const rest = (tops.at(-1) ?? lift) - lift;
			// The finger's own curve off the canvas: travel about speed x 325 ms.
			const want = (FAST / 16) * 325;
			expect(Math.abs(rest - want), `claim: the glide at x ${x} went ${rest} px, about ${want} wanted`).toBeLessThanOrEqual(want * 0.05);
		}
	});

	it("PG3 a slow lift off a strip or a margin does not glide", () => {
		for (const [canvasOn, x] of [[true, 8], [false, 100]] as const) {
			const r = rig(canvasOn);
			const lift = drag(r, pen, x, SLOW);
			expect(lift, `premise: canvas ${canvasOn} the slow drag did not scroll`).toBe(START + 12 * SLOW);
			expect(gliding(r), `claim: canvas ${canvasOn} a slow lift glided`).toBe(false);
			frames(r);
			expect(r.el.scrollTop, `claim: canvas ${canvasOn} the page moved after a slow lift`).toBe(lift);
		}
	});

	it("PG4 a pan tool drag lifted at speed stops where it is, as today", () => {
		setTipMode("pan");
		for (const canvasOn of [true, false]) {
			const r = rig(canvasOn);
			const lift = drag(r, pen, 300, FAST);
			expect(lift, `premise: canvas ${canvasOn} the pan tool drag did not scroll 240`).toBe(START + 12 * FAST);
			expect(gliding(r), `claim: canvas ${canvasOn} a pan tool lift glided`).toBe(false);
			frames(r);
			expect(r.el.scrollTop, `claim: canvas ${canvasOn} the page moved after a pan tool lift`).toBe(lift);
		}
	});

	it("PG5 a strip drag ended by a cancel does not glide", () => {
		const r = rig(true);
		const end = drag(r, pen, 8, FAST, "pointercancel");
		expect(end, "premise: the strip drag did not scroll 240").toBe(START + 12 * FAST);
		expect(gliding(r), "claim: a cancel glided").toBe(false);
		frames(r);
		expect(r.el.scrollTop, "claim: the page moved after a cancel").toBe(end);
	});

	it("PG6 a pen landing in the column mid-glide stops the glide at once and inks under the nib", () => {
		const r = rig(true);
		const lift = drag(r, pen, 8, FAST);
		const tops = frames(r, 5);
		expect((tops.at(-1) ?? lift) - lift, "claim: no glide carried the page on before the pen landed").toBeGreaterThan(FAST);
		const stopped = r.el.scrollTop;
		const down = pen(r, "pointerdown", 300, 300);
		expect(gliding(r), "claim: the glide ran on under a pen landing").toBe(false);
		expect(r.inst.mode, "claim: the pen in the column did not ink").toBe("ink");
		expect(r.inked(), "claim: no stroke began").toBe(1);
		frames(r);
		expect(r.el.scrollTop, "claim: the page moved after the pen landed").toBe(stopped);
		const at = r.router.sampleFrom(down);
		expect({ x: r.downs.at(-1)?.x, y: r.downs.at(-1)?.y }, "claim: the stroke began away from the nib").toEqual({ x: at.x, y: at.y });
	});

	it("PG7 a fast strip lift that sends no pointerup glides on as far as one that does, ended by a move or a raw row", () => {
		const u = rig(true);
		const uLift = drag(u, pen, 8, FAST);
		const uRest = (frames(u).at(-1) ?? uLift) - uLift;
		expect(uRest, "premise: the strip lift with a pointerup did not glide").toBeGreaterThan(100);
		for (const type of ["pointermove", "pointerrawupdate"]) {
			const r = rig(true);
			pen(r, "pointerdown", 8, 400);
			for (let i = 1; i <= 12; i++) pen(r, "pointermove", 8, 400 - i * FAST);
			penRow(r, type, 8, 400 - 12 * FAST, 0, 0);
			const lift = r.el.scrollTop;
			expect(lift, `premise: ${type} the strip drag did not scroll 240`).toBe(START + 12 * FAST);
			expect(r.inst.mode, `premise: ${type} the hover row did not end the drag`).toBe("ink");
			expect(gliding(r), `claim: ${type} no glide after a fast lift with no pointerup`).toBe(true);
			const tops = frames(r);
			expect(rafCallbacks.size, `claim: ${type} the glide did not come to rest`).toBe(0);
			const rest = (tops.at(-1) ?? lift) - lift;
			expect(Math.abs(rest - uRest), `claim: ${type} the glide went ${rest} px, the lift with a pointerup ${uRest} px`).toBeLessThanOrEqual(1);
		}
	});

	it("PG8 the same row with the tip still down is not a lift: the drag goes on and nothing glides", () => {
		const r = rig(true);
		pen(r, "pointerdown", 8, 400);
		for (let i = 1; i <= 12; i++) pen(r, "pointermove", 8, 400 - i * FAST);
		penRow(r, "pointermove", 8, 400 - 12 * FAST, 0, 1);
		const at = r.el.scrollTop;
		expect(at, "premise: the strip drag did not scroll 240").toBe(START + 12 * FAST);
		expect(r.inst.mode, "claim: a row with the tip bit ended the drag").toBe("pan");
		expect(gliding(r), "claim: a row with the tip bit glided").toBe(false);
		frames(r);
		expect(r.el.scrollTop, "claim: the page moved with the tip still down").toBe(at);
	});
});
