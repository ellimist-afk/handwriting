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

const START = 5000;
const ROOM = 389;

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
	leftWrites: () => number;
}

interface At {
	left: number;
	top: number;
}

let clock = 1000;
let undoWindow: () => void;
const routers: InlinePenRouter[] = [];
const gates: object[] = [];

function rig(canvasOn: boolean, scale = 1, startLeft = 0): Rig {
	resetPenToolsForTest();
	const noop = (): void => undefined;
	const el = Object.assign(fakeEl(), {
		scrollWidth: 800 + ROOM,
		clientWidth: 800,
		scrollHeight: 600 + 20000,
		clientHeight: 600,
		scrollTo(o: { left?: number; top?: number }) {
			if (o.left !== undefined) el.scrollLeft = o.left;
			if (o.top !== undefined) el.scrollTop = o.top;
		},
	}) as El;
	const clamp = (n: number, range: number): number => Math.min(Math.max(n, 0), range);
	let left = startLeft;
	let top = START;
	let leftWrites = 0;
	Object.defineProperty(el, "scrollLeft", {
		get: () => left,
		set: (n: number) => {
			leftWrites++;
			left = clamp(n, el.scrollWidth - el.clientWidth);
		},
		configurable: true,
	});
	Object.defineProperty(el, "scrollTop", {
		get: () => top,
		set: (n: number) => {
			top = clamp(n, el.scrollHeight - el.clientHeight);
		},
		configurable: true,
	});
	let strokes = 0;
	const v = Object.create(InkOverlayPlugin.prototype) as Record<string, unknown>;
	v.mode = "ink";
	v.canvasMode = canvasOn;
	v.camera = new Camera();
	v.scale = 1;
	v.cssScale = scale;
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
			onPenDown: (s: PenSample, ev: PointerEvent) => proto.penDown.call(v, s, ev),
			onPenRaw: (s: PenSample[], ev: PointerEvent) => proto.penRaw.call(v, s, ev),
			onPenUp: (ev?: PointerEvent) => proto.penUp.call(v, ev),
			fingerInk: () => false,
			penOff: () => false,
			overscrollAllowancePx: () => 0,
		},
		() => scale,
	);
	router.setCanvasMomentumDisabled(canvasOn);
	v.router = router;
	routers.push(router);
	const pane = new RigEl("div", new RigDocument(), "workspace-leaf-content");
	const strip = { host: () => pane as unknown as HTMLElement, canvasOn: () => v.canvasMode === true };
	(mountPenOnlyGate as unknown as (...args: unknown[]) => void)(v, el, new RigWin(), () => false, strip);
	gates.push(v);
	return { inst: v, el, router, inked: () => strokes, leftWrites: () => leftWrites };
}

function pen(r: Rig, type: string, x: number, y: number): void {
	clock += 16;
	const end = type === "pointerup" || type === "pointercancel";
	const ev = penEvent(type, clock, { pointerId: 7, pointerType: "pen", x, y, pressure: end ? 0 : 0.5, buttons: end ? 0 : 1 });
	const h = r.el.handlers.get(ev.type);
	if (!h) throw new Error(`router registered no handler for ${ev.type}`);
	h(ev);
}

function stroke(r: Rig, x: number, y: number, steps: ReadonlyArray<readonly [number, number]>): { moves: At[]; lift: At } {
	pen(r, "pointerdown", x, y);
	const moves: At[] = [];
	for (const [dx, dy] of steps) {
		x += dx;
		y += dy;
		pen(r, "pointermove", x, y);
		moves.push({ left: r.el.scrollLeft, top: r.el.scrollTop });
	}
	pen(r, "pointerup", x, y);
	return { moves, lift: { left: r.el.scrollLeft, top: r.el.scrollTop } };
}

function row(r: Rig, type: string, points: ReadonlyArray<readonly [number, number]>): void {
	const from = clock;
	clock += 16;
	const samples = points.map(([x, y], i) => ({ t: from + (16 * (i + 1)) / points.length, x, y, pressure: 0.5 }));
	const [x, y] = points[points.length - 1] ?? [0, 0];
	const ev = penEvent(type, clock, { pointerId: 7, pointerType: "pen", x, y, pressure: 0.5, buttons: 1, coalescedSamples: samples });
	const h = r.el.handlers.get(ev.type);
	if (!h) throw new Error(`router registered no handler for ${ev.type}`);
	h(ev);
}

function rows(r: Rig, type: string, start: readonly [number, number], all: ReadonlyArray<ReadonlyArray<readonly [number, number]>>): At {
	pen(r, "pointerdown", start[0], start[1]);
	for (const points of all) row(r, type, points);
	const [x, y] = all.at(-1)?.at(-1) ?? start;
	pen(r, "pointerup", x, y);
	return { left: r.el.scrollLeft, top: r.el.scrollTop };
}

function liftRow(
	r: Rig,
	type: string,
	start: readonly [number, number],
	points: ReadonlyArray<readonly [number, number]>,
	then: "move copy" | "no move" = "move copy"
): At & { early: At | null; at99: At | null } {
	pen(r, "pointerdown", start[0], start[1]);
	const from = clock;
	clock += 16;
	const [x, y] = points[points.length - 1] ?? start;
	const samples = points.map(([px, py], i) => ({ t: from + (16 * (i + 1)) / (points.length + 1), x: px, y: py, pressure: 0.5 }));
	samples.push({ t: clock, x, y, pressure: 0 });
	const lift = (t: string, list = samples) => penEvent(t, clock, { pointerId: 7, pointerType: "pen", x, y, pressure: 0, buttons: 0, coalescedSamples: list });
	const fire = (ev: PointerEvent) => {
		const h = r.el.handlers.get(ev.type);
		if (!h) throw new Error(`router registered no handler for ${ev.type}`);
		h(ev);
	};
	const where = (): At => ({ left: r.el.scrollLeft, top: r.el.scrollTop });
	let early: At | null = null;
	let at99: At | null = null;
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
	try {
		if (type !== "pointerrawupdate") fire(lift(type));
		else if (then === "move copy") {
			fire(lift(type, samples.length > 2 ? samples.slice(1) : samples));
			early = where();
			fire(lift("pointermove"));
		} else {
			fire(lift(type));
			early = where();
			vi.advanceTimersByTime(99);
			at99 = where();
			vi.advanceTimersByTime(1);
		}
	} finally {
		vi.useRealTimers();
	}
	return { ...where(), early, at99 };
}

function kit(side: number, dir: number): Array<[number, number]> {
	return Array.from({ length: 12 }, () => [(side * 30) / 12, (dir * 600) / 12] as [number, number]);
}

function frames(r: Rig, max = 2000): number[] {
	const lefts: number[] = [];
	for (let i = 0; i < max && rafCallbacks.size > 0; i++) {
		const [id, cb] = rafCallbacks.entries().next().value as [number, FrameRequestCallback];
		rafCallbacks.delete(id);
		clock += 16;
		cb(clock);
		lefts.push(r.el.scrollLeft);
	}
	return lefts;
}

function gliding(r: Rig): boolean {
	return (r.router as unknown as { flingRaf: number }).flingRaf !== 0;
}

describe("pen only, editor, canvas off: a margin drag picks its way from its first 8 px", () => {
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

	it("MW1 a quick drag 600 px up or down either margin, the hand drifting 30 px, moves the page up and down only and never writes the sideways scroll", () => {
		for (const x of [100, 700]) {
			for (const dir of [1, -1]) {
				const r = rig(false);
				const { moves, lift } = stroke(r, x, dir < 0 ? 750 : 150, kit(-1, dir));
				const tag = `x ${x} ${dir < 0 ? "up" : "down"}`;
				expect(r.inked(), `premise: ${tag} the margin drag inked`).toBe(0);
				expect(lift.top, `premise: ${tag} the drag did not scroll 600 up and down`).toBe(START - dir * 600);
				expect(moves.map((m) => m.left), `claim: ${tag} the page moved sideways during the drag`).toEqual(moves.map(() => 0));
				expect(r.leftWrites(), `claim: ${tag} the drag wrote the sideways scroll`).toBe(0);
			}
		}
		const d = rig(false);
		const { lift } = stroke(d, 700, 400, Array.from({ length: 12 }, () => [-6, -6] as [number, number]));
		expect(lift.top, "premise: the diagonal drag did not scroll 72 up and down").toBe(START + 72);
		expect(lift.left, "claim: a drag as much sideways as up and down moved the page sideways").toBe(0);
		expect(d.leftWrites(), "claim: the diagonal drag wrote the sideways scroll").toBe(0);
	});

	it("MW2 the glide after that drag's fast lift runs up and down only, as far as a straight drag's", () => {
		for (const dir of [-1, 1]) {
			const tag = dir < 0 ? "up" : "down";
			const r = rig(false);
			const { lift } = stroke(r, 700, dir < 0 ? 750 : 150, kit(-1, dir));
			expect(gliding(r), `premise: ${tag} no glide after the fast lift`).toBe(true);
			frames(r);
			expect(rafCallbacks.size, `premise: ${tag} the glide did not come to rest`).toBe(0);
			expect(r.el.scrollLeft - lift.left, `claim: ${tag} the glide moved the page sideways`).toBe(0);
			const s = rig(false);
			const straight = stroke(s, 700, dir < 0 ? 750 : 150, kit(0, dir)).lift;
			frames(s);
			const glide = r.el.scrollTop - lift.top;
			const want = s.el.scrollTop - straight.top;
			expect(Math.abs(want), `premise: ${tag} the straight drag did not glide`).toBeGreaterThan(100);
			expect(Math.abs(glide - want), `claim: ${tag} the glide went ${glide} px up and down, the straight drag's ${want} px`).toBeLessThanOrEqual(1);
		}
	});

	it("MW3 a mostly sideways margin drag moves the page sideways from the move that passes 8 px; what it travelled before is dropped, so nothing jumps", () => {
		const r = rig(false);
		stroke(r, 700, 150, kit(-1, 1));
		frames(r);
		const top0 = r.el.scrollTop;
		expect(r.el.scrollLeft, "premise: the first drag moved the page sideways").toBe(0);
		const { moves } = stroke(r, 780, 300, Array.from({ length: 12 }, () => [-3, 1] as [number, number]));
		expect(moves.map((m) => m.top), "claim: the page did not follow the pen up and down from the first move").toEqual(moves.map((_, i) => top0 - (i + 1)));
		expect(moves.map((m) => m.left), "claim: the page did not hold still sideways for two moves, then follow the pen 3 px a move").toEqual([0, 0, 3, 6, 9, 12, 15, 18, 21, 24, 27, 30]);
	});

	it("MW4 a drag that starts up and down and turns sideways, pen still down, keeps moving the page up and down only, through its glide", () => {
		const r = rig(false);
		const steps: Array<[number, number]> = [...Array.from({ length: 4 }, () => [0, -50] as [number, number]), ...Array.from({ length: 8 }, () => [-40, -5] as [number, number])];
		const { moves, lift } = stroke(r, 700, 750, steps);
		expect(lift.top, "premise: the drag did not scroll 240 up and down").toBe(START + 240);
		expect(moves.map((m) => m.left), "claim: the page followed the turn sideways").toEqual(moves.map(() => 0));
		expect(r.leftWrites(), "claim: the turned drag wrote the sideways scroll").toBe(0);
		frames(r);
		expect(r.el.scrollLeft, "claim: the glide after the turned drag moved the page sideways").toBe(0);
	});

	it("MW5 zoomed in or out, the same picks: the 8 px are screen px, and the page moves by the pen's travel over the zoom", () => {
		for (const scale of [2, 0.5]) {
			const r = rig(false, scale);
			const { moves, lift } = stroke(r, 700, 150, kit(-1, 1));
			expect(lift.top, `premise: zoom ${scale} the drag did not scroll 600 screen px up and down`).toBe(START - 600 / scale);
			expect(moves.map((m) => m.left), `claim: zoom ${scale} the page moved sideways during the drag`).toEqual(moves.map(() => 0));
			expect(r.leftWrites(), `claim: zoom ${scale} the drag wrote the sideways scroll`).toBe(0);
			expect(gliding(r), `premise: zoom ${scale} no glide after the fast lift`).toBe(true);
			frames(r);
			expect(r.el.scrollLeft, `claim: zoom ${scale} the glide moved the page sideways`).toBe(0);
			const s = rig(false, scale);
			const side = stroke(s, 780, 300, Array.from({ length: 12 }, () => [-3, 1] as [number, number]));
			const want = [0, 0, 3, 6, 9, 12, 15, 18, 21, 24, 27, 30].map((px) => px / scale);
			expect(side.moves.map((m) => m.left), `claim: zoom ${scale} the sideways drag did not pick at the third move and follow the pen`).toEqual(want);
		}
	});

	it("MW6 a drag lifted before the pen has travelled 8 px moved the page up and down only", () => {
		const r = rig(false);
		const { moves, lift } = stroke(r, 700, 400, [[-2, -2], [-2, -2], [-1, -1]]);
		expect(lift.top, "premise: the short drag did not scroll 5 up and down").toBe(START + 5);
		expect(moves.map((m) => m.left), "claim: the short drag moved the page sideways").toEqual([0, 0, 0]);
		frames(r);
		expect(r.el.scrollLeft, "claim: the page moved sideways after the short drag's lift").toBe(0);
	});

	it("MW7 a pan tool drag still moves the page both ways, as before", () => {
		setTipMode("pan");
		for (const x of [300, 700]) {
			const r = rig(false);
			const { lift } = stroke(r, x, 150, kit(-1, 1));
			expect(lift.top, `premise: x ${x} the pan tool drag did not scroll 600 up and down`).toBe(START - 600);
			expect(lift.left, `claim: x ${x} the pan tool drag no longer moves the page sideways with the pen`).toBe(30);
		}
	});

	it("MW8 canvas on, an edge strip drag still moves the page both ways and glides both ways, as before", () => {
		const r = rig(true);
		const { lift } = stroke(r, 40, 150, kit(-1, 1));
		expect(r.inked(), "premise: the strip drag inked").toBe(0);
		expect(lift.top, "premise: the strip drag did not scroll 600 up and down").toBe(START - 600);
		expect(lift.left, "claim: the strip drag no longer moves the page sideways with the pen").toBe(30);
		expect(gliding(r), "premise: no glide after the fast strip lift").toBe(true);
		frames(r);
		expect(r.el.scrollLeft, "claim: the strip glide no longer carries the page sideways").toBeGreaterThan(lift.left);
	});

	it("MW9 the pick reads each sample the pen sent, so a turn in one event picks as it does split over events, on the move and the raw path", () => {
		for (const type of ["pointermove", "pointerrawupdate"]) {
			for (const scale of [1, 2]) {
				const tag = `${type} zoom ${scale}`;
				const turnSplit = rig(false, scale);
				const a = rows(turnSplit, type, [700, 400], [[[700, 391]], [[688, 391]], [[676, 391]]]);
				const turnOne = rig(false, scale);
				const b = rows(turnOne, type, [700, 400], [[[700, 391], [688, 391]], [[676, 391]]]);
				expect(a.top, `premise: ${tag} the split turn did not scroll 9 screen px up and down`).toBe(START + 9 / scale);
				expect(b.top, `premise: ${tag} the turn in one event did not scroll as the split one`).toBe(a.top);
				expect(a.left, `premise: ${tag} the split turn moved the page sideways`).toBe(0);
				expect(b.left, `claim: ${tag} the turn in one event moved the page sideways`).toBe(0);
				expect(turnOne.leftWrites(), `claim: ${tag} the turn in one event wrote the sideways scroll`).toBe(0);
				const sideSplit = rig(false, scale);
				const c = rows(sideSplit, type, [700, 400], [[[697, 400]], [[694, 400]], [[691, 400]], [[688, 400]]]);
				const sideOne = rig(false, scale);
				const d = rows(sideOne, type, [700, 400], [[[697, 400], [694, 400], [691, 400], [688, 400]]]);
				expect(c.left, `premise: ${tag} the split sideways drag did not move the page 6 screen px sideways`).toBe(6 / scale);
				expect(d.left, `claim: ${tag} the sideways drag in one event did not move the page as the split one`).toBe(c.left);
			}
		}
	});

	it("MW10 a pen glide starts from where the page is, never from an older glide's sideways target: the sideways scroll holds from the lift to the last frame", () => {
		const cases = [
			{ tag: "margin, canvas off", canvasOn: false, x: 700, nudge: [[-7, 0], [-1, 0]] as Array<[number, number]> },
			{ tag: "edge strip, canvas on", canvasOn: true, x: 40, nudge: [[-1, 0]] as Array<[number, number]> },
		];
		for (const { tag, canvasOn, x, nudge } of cases) {
			const r = rig(canvasOn);
			stroke(r, x, 750, kit(0, -1));
			expect(gliding(r), `premise: ${tag} the first drag did not glide`).toBe(true);
			frames(r);
			expect(r.el.scrollLeft, `premise: ${tag} the first glide moved the page sideways`).toBe(0);
			stroke(r, x, 400, nudge);
			expect(gliding(r), `premise: ${tag} the nudge glided`).toBe(false);
			expect(r.el.scrollLeft, `premise: ${tag} the nudge did not leave the page 1 px sideways`).toBe(1);
			const { lift } = stroke(r, x, 750, kit(0, -1));
			expect(lift.left, `premise: ${tag} the straight drag moved the page sideways`).toBe(1);
			expect(gliding(r), `premise: ${tag} the straight drag did not glide`).toBe(true);
			const lefts = frames(r);
			expect(lefts.length, `premise: ${tag} the glide ran no frame`).toBeGreaterThan(0);
			expect(lefts, `claim: ${tag} the glide moved the page sideways`).toEqual(lefts.map(() => 1));
		}
	});

	it("MW11 at the page's left end, a sideways drag out and back ends where the same samples split over events end, on the move and the raw path", () => {
		for (const type of ["pointermove", "pointerrawupdate"]) {
			for (const scale of [1, 2]) {
				const tag = `${type} zoom ${scale}`;
				const split = rig(false, scale);
				const a = rows(split, type, [700, 400], [[[709, 400]], [[700, 400]]]);
				const one = rig(false, scale);
				const b = rows(one, type, [700, 400], [[[709, 400], [700, 400]]]);
				expect(a.left, `premise: ${tag} split over events, the return did not move the page 9 screen px sideways`).toBe(9 / scale);
				expect(b.left, `claim: ${tag} in one event, the drag did not end where the split one did`).toBe(a.left);
				expect(b.top, `premise: ${tag} the drag moved the page up or down`).toBe(START);
			}
		}
	});

	const HAIR = 1.3;

	it("MW12 zoomed to 1.3, a drag 8 px down that then turns sideways moves nothing sideways, split over events, in one event, or in the row of a lift with no pointerup", () => {
		expect((408 / HAIR) * HAIR, "premise: 408 maps back exactly at this zoom, so the cell tests nothing").not.toBe(408);
		for (const type of ["pointermove", "pointerrawupdate"]) {
			const tag = `${type} zoom ${HAIR}`;
			const split = rig(false, HAIR);
			const a = rows(split, type, [700, 400], [[[700, 408]], [[687, 408]]]);
			expect(a.top, `premise: ${tag} split over events, the turn did not scroll 8 screen px up and down`).toBeCloseTo(START - 8 / HAIR, 9);
			expect(a.left, `premise: ${tag} split over events, the turn moved the page sideways`).toBe(0);
			const one = rig(false, HAIR);
			const b = rows(one, type, [700, 400], [[[700, 408], [687, 408]]]);
			expect(b.top, `premise: ${tag} in one event, the turn did not scroll as the split one`).toBeCloseTo(a.top, 9);
			expect(b.left, `claim: ${tag} in one event, the turn moved the page sideways`).toBe(0);
			expect(one.leftWrites(), `claim: ${tag} in one event, the turn wrote the sideways scroll`).toBe(0);
			for (const then of type === "pointerrawupdate" ? (["move copy", "no move"] as const) : ([undefined] as const)) {
				const where = then === undefined ? tag : `${tag} then ${then}`;
				const lifted = rig(false, HAIR);
				const c = liftRow(lifted, type, [700, 400], [[700, 408], [687, 408]], then);
				if (c.early) expect(c.early, `claim: ${where} the page moved before the lift's move copy or the end of its wait`).toEqual({ left: 0, top: START });
				if (c.at99) expect(c.at99, `claim: ${where} the wait ended before 100 ms`).toEqual({ left: 0, top: START });
				expect(c.top, `premise: ${where} in the row of the lift, the turn did not scroll as the split one`).toBeCloseTo(a.top, 9);
				expect(c.left, `claim: ${where} in the row of the lift, the turn moved the page sideways`).toBe(0);
				expect(lifted.leftWrites(), `claim: ${where} in the row of the lift, the turn wrote the sideways scroll`).toBe(0);
			}
		}
	});

	it("MW13 zoomed to 1.3, a drag as much sideways as up and down moves the page up and down only", () => {
		expect((408 / HAIR) * HAIR, "premise: 408 maps back exactly at this zoom, so the cell tests nothing").not.toBe(408);
		for (const type of ["pointermove", "pointerrawupdate"]) {
			const tag = `${type} zoom ${HAIR}`;
			const r = rig(false, HAIR);
			const a = rows(r, type, [700, 400], [[[692, 408]]]);
			expect(a.top, `premise: ${tag} the diagonal did not scroll 8 screen px up and down`).toBeCloseTo(START - 8 / HAIR, 9);
			expect(a.left, `claim: ${tag} the equal diagonal moved the page sideways`).toBe(0);
			expect(r.leftWrites(), `claim: ${tag} the equal diagonal wrote the sideways scroll`).toBe(0);
		}
	});

	it("MW14 zoomed to 1.3, a drag a px more sideways than up and down still moves both ways, and 7 px of travel still picks nothing", () => {
		for (const type of ["pointermove", "pointerrawupdate"]) {
			const tag = `${type} zoom ${HAIR}`;
			const side = rig(false, HAIR);
			const a = rows(side, type, [700, 400], [[[691, 408]]]);
			expect(a.left, `claim: ${tag} a drag 9 px sideways and 8 px down did not move the page 9 screen px sideways`).toBeCloseTo(9 / HAIR, 9);
			const short = rig(false, HAIR);
			const b = rows(short, type, [700, 400], [[[700, 407], [687, 407]]]);
			expect(b.top, `premise: ${tag} the short drag did not scroll 7 screen px up and down`).toBeCloseTo(START - 7 / HAIR, 9);
			expect(b.left, `claim: ${tag} 7 px of travel picked up and down, so the 13 px after it moved nothing sideways`).toBeCloseTo(13 / HAIR, 9);
		}
	});

	it("MW15 at zooms 1.1, 1.3, 0.7 and 2.6, exactly 8 px down or up then sideways, and an equal diagonal, move the page up and down only, in one event and in the row of a lift", () => {
		const zooms = [1.1, 1.3, 0.7, 2.6];
		const hair = zooms.filter((z) => [408, 392, 692, 687].some((v) => (v / z) * z !== v));
		expect(hair.length, "premise: every zoom maps the points back exactly, so the cell tests nothing").toBeGreaterThan(0);
		for (const type of ["pointermove", "pointerrawupdate"]) {
			for (const z of zooms) {
				const tag = `${type} zoom ${z}`;
				const one = rig(false, z);
				const a = rows(one, type, [700, 400], [[[700, 408], [687, 408]]]);
				expect(a.top, `premise: ${tag} in one event, the drag did not scroll 8 screen px up and down`).toBeCloseTo(START - 8 / z, 9);
				expect(a.left, `claim: ${tag} in one event, the turn after 8 px down moved the page sideways`).toBe(0);
				expect(one.leftWrites(), `claim: ${tag} in one event, the turn after 8 px down wrote the sideways scroll`).toBe(0);
				const up = rig(false, z);
				const b = rows(up, type, [700, 400], [[[700, 392], [687, 392]]]);
				expect(b.top, `premise: ${tag} in one event, the drag did not scroll 8 screen px up and down`).toBeCloseTo(START + 8 / z, 9);
				expect(b.left, `claim: ${tag} in one event, the turn after 8 px up moved the page sideways`).toBe(0);
				expect(up.leftWrites(), `claim: ${tag} in one event, the turn after 8 px up wrote the sideways scroll`).toBe(0);
				for (const then of type === "pointerrawupdate" ? (["move copy", "no move"] as const) : ([undefined] as const)) {
					const where = then === undefined ? tag : `${tag} then ${then}`;
					const lifted = rig(false, z);
					const c = liftRow(lifted, type, [700, 400], [[700, 408], [687, 408]], then);
					if (c.early) expect(c.early, `claim: ${where} the page moved before the lift's move copy or the end of its wait`).toEqual({ left: 0, top: START });
					if (c.at99) expect(c.at99, `claim: ${where} the wait ended before 100 ms`).toEqual({ left: 0, top: START });
					expect(c.top, `premise: ${where} in the row of the lift, the drag did not scroll 8 screen px up and down`).toBeCloseTo(START - 8 / z, 9);
					expect(c.left, `claim: ${where} in the row of the lift, the turn moved the page sideways`).toBe(0);
					expect(lifted.leftWrites(), `claim: ${where} in the row of the lift, the turn wrote the sideways scroll`).toBe(0);
				}
				const diag = rig(false, z);
				const d = rows(diag, type, [700, 400], [[[692, 408]]]);
				expect(d.top, `premise: ${tag} the diagonal did not scroll 8 screen px up and down`).toBeCloseTo(START - 8 / z, 9);
				expect(d.left, `claim: ${tag} the equal diagonal moved the page sideways`).toBe(0);
				expect(diag.leftWrites(), `claim: ${tag} the equal diagonal wrote the sideways scroll`).toBe(0);
			}
		}
	});

	it("MW16 at zooms 1, 1.3 and 2.6, a ten-thousandth of a px short of the pick picks nothing, and a ten-thousandth more sideways than up and down goes both ways", () => {
		for (const type of ["pointermove", "pointerrawupdate"]) {
			for (const z of [1, 1.3, 2.6]) {
				const tag = `${type} zoom ${z}`;
				const short = rig(false, z);
				const a = rows(short, type, [700, 400], [[[700, 407.9999], [687, 407.9999]]]);
				expect(a.top, `premise: ${tag} the short drag did not scroll 7.9999 screen px up and down`).toBeCloseTo(START - 7.9999 / z, 9);
				expect(a.left, `claim: ${tag} 7.9999 px of travel picked up and down, so the 13 px after it moved nothing sideways`).toBeCloseTo(13 / z, 9);
				const side = rig(false, z);
				const b = rows(side, type, [700, 400], [[[691.9999, 408]]]);
				expect(b.top, `premise: ${tag} the near diagonal did not scroll 8 screen px up and down`).toBeCloseTo(START - 8 / z, 9);
				expect(b.left, `claim: ${tag} 8.0001 px sideways beside 8 px down did not move the page 8.0001 screen px sideways`).toBeCloseTo(8.0001 / z, 9);
			}
		}
	});
});
