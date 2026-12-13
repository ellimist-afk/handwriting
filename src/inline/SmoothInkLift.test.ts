/**
 * Smooth ink at the lift, through the overlay's real penDown, penRaw and penUp: a pen's freehand stroke on a note
 * settles onto a smooth curve, every point under one device px from where it was drawn. Mouse, finger, a snapped
 * shape and Ink smoothing off commit the stroke as drawn. Undo then redo gives the settled stroke once. The fit has
 * one call site, the pen lift; PDF and slides never reach it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { StrokeBuilder } from "../ink/StrokeBuilder";
import { type InkStroke } from "../ink/Stroke";
import { setInkShaping, inkShapingEnabled } from "../ink/InkShape";
import { InkOverlayPlugin, inlineInk, setShapeSnap } from "./InkOverlay";
import { StrokeIndex } from "../ink/StrokeIndex";
import { DEFAULT_PEN } from "../ink/PenStyle";
import { invertInkOp, type InkOp } from "./InkHistory";

beforeEach(() => vi.useFakeTimers());
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); setShapeSnap(true); setInkShaping(true); });

const path = "smooth-ink-note.md";
const gap = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);
/** The parts of a stroke the page draws and the file keeps. */
const kept = (s: InkStroke) => JSON.stringify({ points: s.points, bbox: s.bbox, width: s.width, tool: s.tool, color: s.color });

/** A hand-like line: a slow wave with a 0.6 px tremor. */
const WAVE: Array<[number, number]> = Array.from({ length: 60 }, (_, i) => [20 + i * 3, 100 + 10 * Math.sin(i / 10) + 0.6 * Math.sin(i * 2.7)]);

function rig(opts: { pointerType?: "pen" | "mouse" | "touch"; dpr?: number; scale?: number } = {}) {
	const pointerType = opts.pointerType ?? "pen";
	inlineInk.applyRemove(path, inlineInk.strokes(path).map(stroke => stroke.id));
	const finished = vi.spyOn(StrokeBuilder.prototype, "finishReleaseFiltered");
	const v = Object.create(InkOverlayPlugin.prototype) as any;
	const ops: InkOp[] = [];
	const ctx = { beginPath(){}, moveTo(){}, lineTo(){}, closePath(){}, arc(){}, fill(){}, stroke(){}, save(){}, restore(){} };
	const wet = { clear(){}, clearStroke(){}, countPainted: () => 0, appendPoint: vi.fn(), beginStroke(){}, contactHalfWidth: () => 1, head: () => null };
	const tail = { clear: vi.fn(), clearAll(){}, drawHead: vi.fn(), configureInlineBacking(){}, placeInline(){}, restoreFullSurface(){}, prepareLive: vi.fn() };
	const win: Record<string, unknown> = { setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms), clearTimeout: (id: number) => clearTimeout(id) };
	if (opts.dpr !== undefined) win.devicePixelRatio = opts.dpr;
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
		backingNow: () => 1, dispatchInk: (op: InkOp) => ops.push(op),
	});
	let t = 0;
	const down = (x: number, y: number) =>
		v.penDown({ x, y, pressure: 0.5, timestamp: 0 }, { pointerType, pointerId: 7, buttons: 1, button: 0 });
	const raw = (x: number, y: number) => { t += 8; v.penRaw([{ x, y, pressure: 0.5, timestamp: t }], { timeStamp: t }); };
	const up = () => v.penUp({ type: "pointerup", pointerType, pointerId: 7, buttons: 0, pressure: 0 });
	/** The stroke the builder finished at the lift: what the lift committed before this change. */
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
	return { v, ops, down, raw, up, drawn, saved, line };
}

describe("a pen's freehand stroke settles at the lift", () => {
	beforeEach(() => setShapeSnap(false));

	it.each([[1, 1], [2, 1.5]])("at dpr %s and zoom %s: every point moves under one device px, ends exact, count and order kept, one add", (dpr, scale) => {
		const r = rig({ dpr, scale });
		r.line(WAVE);
		const before = r.drawn(), after = r.saved();
		const tol = 1 / (dpr * scale);
		expect(r.ops.map(op => op.type)).toEqual(["add"]);
		expect(after.points).toHaveLength(before.points.length);
		let moved = 0;
		after.points.forEach((p, i) => {
			const b = before.points[i]!;
			expect(gap(p, b), `point ${i}`).toBeLessThan(tol);
			expect([p.pressure, p.t, p.tiltX, p.tiltY]).toEqual([b.pressure, b.t, b.tiltX, b.tiltY]);
			moved = Math.max(moved, gap(p, b));
		});
		expect(after.points[0]).toEqual(before.points[0]);
		expect(after.points.at(-1)).toEqual(before.points.at(-1));
		expect({ ...after, points: null, bbox: null }).toEqual({ ...before, points: null, bbox: null });
		// Proof of reach: the tremor was taken out at the lift.
		expect(moved, "no point moved: the lift did not settle the stroke").toBeGreaterThan(tol / 10);
	});

	it("with Ink smoothing off, the pen stroke commits as drawn, byte for byte", () => {
		setInkShaping(false);
		expect(inkShapingEnabled()).toBe(false);
		const r = rig();
		r.line(WAVE);
		expect(r.ops.map(op => op.type)).toEqual(["add"]);
		expect(kept(r.saved())).toBe(kept(r.drawn()));
	});

	it.each([["mouse"], ["touch"]] as const)("a %s stroke commits as drawn, byte for byte", (pointerType) => {
		const r = rig({ pointerType });
		r.line(WAVE);
		expect(r.ops.map(op => op.type)).toEqual(["add"]);
		expect(kept(r.saved())).toBe(kept(r.drawn()));
	});

	it("a tap's dot commits as drawn, byte for byte", () => {
		const r = rig();
		r.down(300, 200);
		r.up();
		expect(r.ops.map(op => op.type)).toEqual(["add"]);
		expect(kept(r.saved())).toBe(kept(r.drawn()));
	});

	it("undo then redo gives the settled stroke once: not settled again, not doubled", () => {
		const r = rig();
		r.line(WAVE);
		const settled = kept(r.saved());
		expect(settled, "the lift did not settle the stroke").not.toBe(kept(r.drawn()));
		const count = inlineInk.strokes(path).length;
		r.v.applyInkOp(invertInkOp(r.ops[0]!));
		expect(inlineInk.strokes(path)).toHaveLength(count - 1);
		r.v.applyInkOp(r.ops[0]!);
		expect(inlineInk.strokes(path)).toHaveLength(count);
		expect(kept(r.saved())).toBe(settled);
	});

	it("a stroke past the fit's caps commits as drawn and the lift goes on", () => {
		const r = rig();
		// A zigzag whose swing grows along the line: each range's worst miss is its last inner point, so the fit only
		// ever splits one point off and runs past its depth cap.
		const zig = Array.from({ length: 1500 }, (_, i) => [100 + i, 300 + (i % 2 ? 1 : -1) * (i + 1) * 0.5] as [number, number]);
		r.line(zig);
		expect(r.ops.map(op => op.type)).toEqual(["add"]);
		expect(kept(r.saved())).toBe(kept(r.drawn()));
	});
});

describe("the fit has one call site", () => {
	function sources(dir: string): string[] {
		return readdirSync(dir).flatMap((name) => {
			const at = join(dir, name);
			if (statSync(at).isDirectory()) return sources(at);
			return /\.ts$/.test(name) && !/\.test\.ts$/.test(name) ? [at.replace(/\\/g, "/")] : [];
		});
	}

	it("only the note's pen lift calls it, once; no PDF or slides file brings it in", () => {
		const callers = sources("src").filter((f) => !f.endsWith("src/ink/FitAtLift.ts"))
			.map((f) => ({ f, text: readFileSync(f, "utf8") }))
			.filter(({ text }) => /\bfit(Stroke)?AtLift\s*\(/.test(text) || /FitAtLift/.test(text));
		expect(callers.map(({ f }) => f)).toEqual(["src/inline/InkOverlayPenPath.ts"]);
		expect(callers[0]!.text.match(/\bfit(Stroke)?AtLift\s*\(/g)).toHaveLength(1);
	});
});
