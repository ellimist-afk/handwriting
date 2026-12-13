/**
 * Smooth ink at the lift, two edges, through the overlay's real penDown, penRaw and penUp:
 * - a pen scribble that erases is decided on the stroke as drawn, as before smooth ink, and is never fitted;
 *   a scribble that erases nothing lands as plain ink and settles like any pen stroke;
 * - a give the pen paused holds the scale the stroke was mapped with through the lift: the stroke settles at that
 *   scale, and the ease goes on from a later frame (resumePinchGive requests it; it does not run inside the lift).
 * The fit and the scribble check are the real ones, wrapped to see what they were handed.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { StrokeBuilder } from "../ink/StrokeBuilder";
import { type InkStroke } from "../ink/Stroke";
import { setInkShaping } from "../ink/InkShape";
import { InkOverlayPlugin, inlineInk, setScribbleErase, setShapeSnap } from "./InkOverlay";
import { StrokeIndex } from "../ink/StrokeIndex";
import { DEFAULT_PEN } from "../ink/PenStyle";
import { type InkOp } from "./InkHistory";
import { installFakeWindow } from "../../test/routerHarness";
import { scribble, threeStrokeWord, wordNeighbours } from "../ink/ScribbleErase.fixture";
import { fitStrokeAtLift } from "../ink/FitAtLift";
import { scribbleEraseTargets } from "../ink/ScribbleErase";

vi.mock("../ink/FitAtLift", async (actual) => {
	const m = await actual<typeof import("../ink/FitAtLift")>();
	return { ...m, fitStrokeAtLift: vi.fn(m.fitStrokeAtLift) };
});
vi.mock("../ink/ScribbleErase", async (actual) => {
	const m = await actual<typeof import("../ink/ScribbleErase")>();
	return { ...m, scribbleEraseTargets: vi.fn(m.scribbleEraseTargets) };
});

const path = "smooth-ink-scribble-scale.md";
const fitCalls = vi.mocked(fitStrokeAtLift);
const scribbleCalls = vi.mocked(scribbleEraseTargets);
const gap = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);
/** The parts of a stroke the page draws and the file keeps. */
const kept = (s: InkStroke) => JSON.stringify({ points: s.points, bbox: s.bbox, width: s.width, tool: s.tool, color: s.color });
const pointsOf = (s: InkStroke) => JSON.stringify(s.points);
const ids = (list: readonly InkStroke[]): string[] => list.map((s) => s.id);

/** A hand-like line: a slow wave with a 0.6 px tremor. */
const WAVE: Array<[number, number]> = Array.from({ length: 60 }, (_, i) => [20 + i * 3, 100 + 10 * Math.sin(i / 10) + 0.6 * Math.sin(i * 2.7)]);
/** The scribble the scribble-erase lift test erases a three-stroke word with. */
const SCRIBBLE: Array<[number, number]> = scribble("scribble", 96, 204, 101, 117).points.map((p) => [p.x, p.y]);

function rig(opts: { scale?: number } = {}) {
	const finished = vi.spyOn(StrokeBuilder.prototype, "finishReleaseFiltered");
	const v = Object.create(InkOverlayPlugin.prototype) as any;
	const ops: InkOp[] = [];
	const ctx = { beginPath(){}, moveTo(){}, lineTo(){}, closePath(){}, arc(){}, fill(){}, stroke(){}, save(){}, restore(){} };
	const wet = { clear(){}, clearStroke(){}, countPainted: () => 0, appendPoint: vi.fn(), beginStroke(){}, contactHalfWidth: () => 1, head: () => null };
	const tail = { clear: vi.fn(), clearAll(){}, drawHead: vi.fn(), configureInlineBacking(){}, placeInline(){}, restoreFullSurface(){}, prepareLive: vi.fn() };
	const win = { setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms), clearTimeout: (id: number) => clearTimeout(id) };
	Object.assign(v, { mode: "ink", strokePenGesture: true, strokeRawMax: 0, mouseStroke: false, strokeGain: 1,
		builder: null, frameTicking: false, scrollsDuringStroke: 0, scale: opts.scale ?? 1, cssWidth: 800, cssHeight: 600,
		container: {}, wet, penStyle: { ...DEFAULT_PEN }, highlighterStyle: { ...DEFAULT_PEN }, activeStyle: { ...DEFAULT_PEN }, rawLastMoveT: 0, rawLastMoveX: 0, rawLastMoveY: 0,
		strokeIndex: new StrokeIndex(), indexDirty: true, repaintQueued: false, activeWet: wet, highlightWet: wet,
		highlightWetCanvas: { setCssStyles(){} }, tail, committedCtx: ctx, highlightCtx: ctx,
		damage: { addRect(){}, addAll(){} }, eraserEl: null, frame: { end(){}, cancel(){}, begin(){} },
		viewportPan: { x: 0, y: 0 }, previewInkOffset: 0,
		boundReadout: { floorX: 0, floorY: 0, bx: 0, width: 0, rawX: 0, cx: 0, rawY: 0, cy: 0, dragFrame: false, neverZoomed: false, steady: false, next: 0, fromScale: 0, fromScaleValid: false, restCeilX: 0, startX: 0, startY: 0, lastX: 0, lastY: 0, bounded: false, settling: false },
		selection: { clear(){}, prune(){}, isEmpty: true }, selectionDeleteKeys: { reset(){} },
		erased: [], erasePieces: new Set(), eraseFrom: [], eraseWhole: false, predReal: [], predLastTail: [],
		camera: { snapshot: { x: 0, y: 0, zoom: 1 }, screenToWorld: (x: number, y: number) => ({ x, y }) },
		view: { hasFocus: true, dom: { ownerDocument: { defaultView: win } } },
		filePath: () => path, updateHandwritingPageClass(){}, repaintPath(){}, updateExtent(){}, recordCommitDiagnostics(){},
		scheduleRepaint(){}, hidePenCursor(){}, hideEraserCursor(){}, schedulePresentProbe(){}, drawPredictedTail(){},
		syncCamera(){}, recordPenDownState(){}, ensurePenTools(){}, startFrameTicker(){}, probeSample(){},
		// The note's strokes as this pane shows them; no line anchors in this rig, so the store's own.
		noteStrokes: (p: string) => inlineInk.strokes(p), frontierCache: { invalidate(){} }, emptyNoticeGate: { claim(){} },
		backingNow: () => 1, dispatchInk: (op: InkOp) => ops.push(op),
	});
	let t = 0;
	const down = (x: number, y: number) =>
		v.penDown({ x, y, pressure: 0.5, timestamp: 0 }, { pointerType: "pen", pointerId: 7, buttons: 1, button: 0 });
	const raw = (x: number, y: number) => { t += 8; v.penRaw([{ x, y, pressure: 0.5, timestamp: t }], { timeStamp: t }); };
	const up = () => v.penUp({ type: "pointerup", pointerType: "pen", pointerId: 7, buttons: 0, pressure: 0 });
	/** The stroke the builder finished at the lift: the stroke as drawn. */
	const drawn = (): InkStroke => {
		const out = finished.mock.results.at(-1)?.value as InkStroke[] | undefined;
		expect(out, "the lift never finished a stroke").toHaveLength(1);
		return structuredClone(out![0]!);
	};
	const saved = (): InkStroke => inlineInk.strokes(path).at(-1)!;
	const line = (pts: Array<[number, number]>) => {
		down(pts[0]![0], pts[0]![1]);
		for (const [x, y] of pts.slice(1)) raw(x, y);
		up();
	};
	return { v, ops, drawn, saved, line };
}

/** Not a discriminator unless the real fit would move this stroke at this tolerance. */
async function fitWouldMove(stroke: InkStroke, tol: number): Promise<void> {
	const real = await vi.importActual<typeof import("../ink/FitAtLift")>("../ink/FitAtLift");
	expect(kept(real.fitStrokeAtLift(stroke, tol)), "the fit would not move this stroke: the cell cannot tell fitted from drawn").not.toBe(kept(stroke));
}

let undoWindow: () => void;
beforeAll(() => { undoWindow = installFakeWindow(); });
afterAll(() => undoWindow());
beforeEach(() => {
	vi.useFakeTimers();
	inlineInk.applyRemove(path, ids(inlineInk.strokes(path)));
	setShapeSnap(false);
	setScribbleErase(true);
	fitCalls.mockClear();
	scribbleCalls.mockClear();
});
afterEach(() => {
	inlineInk.applyRemove(path, ids(inlineInk.strokes(path)));
	vi.restoreAllMocks();
	vi.useRealTimers();
	setShapeSnap(true);
	setInkShaping(true);
	setScribbleErase(false);
});

describe("a pen scribble at the lift, with smooth ink on", () => {
	it("a scribble that erases is decided on the stroke as drawn: the same erase set with smooth ink on and off, and the fit is not called for it", async () => {
		/** The page with a three-stroke word, the scribble over it lifted with smooth ink on or off. */
		const scribbleOver = (shaping: boolean) => {
			inlineInk.applyRemove(path, ids(inlineInk.strokes(path)));
			inlineInk.applyAdd(path, [...wordNeighbours().slice(0, 1), ...threeStrokeWord(), ...wordNeighbours().slice(1)]);
			setInkShaping(shaping);
			fitCalls.mockClear();
			scribbleCalls.mockClear();
			const r = rig();
			r.line(SCRIBBLE);
			return r;
		};
		const removed = (ops: InkOp[]) => ids((ops[0] as Extract<InkOp, { type: "remove" }>).strokes);
		const on = scribbleOver(true);
		const asDrawn = on.drawn();
		await fitWouldMove(asDrawn, 1);
		expect(on.ops.map((op) => op.type), "the scribble did not erase").toEqual(["remove"]);
		expect(fitCalls, "an erasing scribble was fitted").not.toHaveBeenCalled();
		expect(scribbleCalls).toHaveBeenCalledTimes(1);
		expect(pointsOf(scribbleCalls.mock.calls[0]![0]), "the scribble was decided on a fitted stroke").toBe(pointsOf(asDrawn));
		const onSet = removed(on.ops);
		expect(ids(inlineInk.strokes(path))).toEqual(["next-word", "row-below", "underline"]);
		const off = scribbleOver(false);
		expect(off.ops.map((op) => op.type), "with smooth ink off the scribble did not erase").toEqual(["remove"]);
		expect(onSet, "smooth ink on changed what the scribble erased").toEqual(removed(off.ops));
		expect(onSet).toEqual(["w1", "w2", "w3"]);
	});

	it("a scribble over an empty page is decided as drawn, then lands as plain ink settled once", async () => {
		const r = rig();
		r.line(SCRIBBLE);
		const asDrawn = r.drawn();
		await fitWouldMove(asDrawn, 1);
		expect(r.ops.map((op) => op.type)).toEqual(["add"]);
		expect(scribbleCalls).toHaveBeenCalledTimes(1);
		expect(pointsOf(scribbleCalls.mock.calls[0]![0]), "the scribble was decided on a fitted stroke").toBe(pointsOf(asDrawn));
		expect(fitCalls).toHaveBeenCalledTimes(1);
		expect(kept(r.saved()), "the plain ink did not settle").not.toBe(kept(asDrawn));
		r.saved().points.forEach((p, i) => expect(gap(p, asDrawn.points[i]!), `point ${i}`).toBeLessThan(1));
	});
});

describe("a give the pen paused, at the lift", () => {
	beforeEach(() => setScribbleErase(false));

	it("a give held for the stroke keeps its scale: the stroke settles at that scale, and the ease goes on after the lift", () => {
		const r = rig({ scale: 1.6 });
		const raf = vi.fn(() => 5);
		const give = { from: 1.7, to: 1.5, startedAt: 0, raf: 0, centroid: { x: 0, y: 0 }, stepping: false, scrollLeft: 0, scrollTop: 0, paused: true };
		Object.assign(r.v, { pinchGive: give, pinchScaleNow: 1.6 });
		// winRef is a getter (the view's own window), so the rig's window takes the frame request.
		Object.assign(r.v.view.dom.ownerDocument.defaultView, { requestAnimationFrame: raf, cancelAnimationFrame(){} });
		r.line(WAVE);
		const asDrawn = r.drawn(), after = r.saved();
		const tol = 1 / 1.6;
		expect(r.ops.map((op) => op.type)).toEqual(["add"]);
		let moved = 0;
		after.points.forEach((p, i) => {
			expect(gap(p, asDrawn.points[i]!), `point ${i}`).toBeLessThan(tol);
			moved = Math.max(moved, gap(p, asDrawn.points[i]!));
		});
		expect(moved, "the stroke under a held give did not settle").toBeGreaterThan(tol / 10);
		expect(give.paused, "the give was not let go at the lift").toBe(false);
		expect(raf, "the ease did not go on after the lift").toHaveBeenCalledTimes(1);
	});
});
