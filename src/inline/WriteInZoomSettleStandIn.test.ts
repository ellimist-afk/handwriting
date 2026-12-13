/** A redo, a recolour's undo and a heavy note's undo in a ctrl+wheel run, and a lasso drop in the give ease: after the settle no frame shows the old picture. */
import { describe, expect, it } from "vitest";
import { openMixRig, type MixRig } from "./overlayRig.testutil";
import { inlineInk } from "./InkOverlayRegistry";
import { computeBBox, type BBox, type InkStroke } from "../ink/Stroke";
import { DEFAULT_PEN } from "../ink/PenStyle";
import type { PenSample } from "../input/PointerRouter";
import { WheelZoomRun } from "./WheelZoom";

type P = { x: number; y: number };
type Fields = Record<string, any>;

const colourOf = (i: number): string => `#a0${i.toString(16).padStart(4, "0")}`;
const GREEN = "#00aa00";

function stroke(i: number, y: number): InkStroke {
	const points = Array.from({ length: 7 }, (_, j) => ({ x: 350 + j * 10, y: y + (j % 2) * 4, pressure: 0.5, t: j * 8 }));
	return { id: `s${i}`, tool: "pen", color: colourOf(i), width: DEFAULT_PEN.baseWidth, points, bbox: computeBBox(points, DEFAULT_PEN.baseWidth), createdAt: i };
}

/** The pinch and wheel fields at their initial values (InkOverlay.ts field initializers), which the rig leaves unset. */
function wheelReady(o: Fields): void {
	const init: Fields = {
		wheelZoomRun: new WheelZoomRun(), wheelZoomTimer: 0, pinchPending: null, pinchScrollAt: 0, pinchPaintedValid: false, pinchPaintedX: 0,
		pinchPaintedY: 0, pinchPaintedOffsetX: 0, pinchPaintedOffsetY: 0, pinchGiveEnding: false, measureHold: null, pinchRatioBase: 1, pinchGive: null,
		pinchLastRatio: 1, pinchPaintedTarget: null, pinchStartPan: { x: 0, y: 0 }, pinchBand: { history: [], lastPan: { x: 0, y: 0 } },
		previewSettleOwed: false, previewPaintedBlank: null, pinchComposite: false, previewColumnLocal: null, pinchRaf: 0, pinchRasterScale: 1,
		rasterColumnLocal: null, previewAnchorStale: false, repaintDeferredByPinch: false, pinchDeferTimer: 0, viewportStyleDirty: null,
		paperPanWritten: null, previewPaperEl: null, previewPaperPitch: 0, previewPaperPhaseX: 0, previewPaperPhaseY: 0, previewPaperBox: null,
		previewPaperKd: 0, previewPaperBoxDirty: false, previewPaperInset: "", previewPaperTransform: "", previewPaperHandoff: false,
		previewPaperSettling: false, previewPaperEnded: null, previewPaperSwaps: 0,
	};
	for (const [k, v] of Object.entries(init)) if (o[k] === undefined) o[k] = v;
	// DOM the rig leaves out and the wheel's first frame reads: the host's box (the scroller's) and no line under the pointer.
	const view = o.view as Fields;
	view.dom.getBoundingClientRect ??= () => view.scrollDOM.getBoundingClientRect();
	if (view.dom.parentElement) view.dom.parentElement.getBoundingClientRect ??= () => view.scrollDOM.getBoundingClientRect();
	view.posAtCoords ??= () => null;
	view.measure ??= () => undefined;
}

let t = 0;
const sample = (o: Fields, w: P): PenSample => {
	const s = o.camera.worldToScreen(w.x, w.y) as P;
	return { x: s.x, y: s.y, pressure: 0.5, timestamp: ++t * 8, tiltX: 0, tiltY: 0 };
};
const settle = (rig: MixRig): void => {
	for (let i = 0; i < 20 && rig.mix.frame() > 0; i++);
};

/** A lasso contact as the mix test makes it: down at `from`, through `path` a frame apart, up. */
function gesture(rig: MixRig, from: P, path: P[]): void {
	const o = rig.overlay as Fields;
	o.mode = "lasso";
	o.lassoDown(sample(o, from), "pen");
	for (const p of path) {
		o.lassoMove([sample(o, p)], false);
		settle(rig);
	}
	o.mode = "ink";
	o.lassoUp(false);
}

/** Select s1 with a lasso loop; then, with `drag`, move it 30 px right (one history step). */
async function selectS1(rig: MixRig, drag: boolean): Promise<void> {
	const o = rig.overlay as Fields;
	settle(rig);
	const ring: P[] = [{ x: 340, y: 372 }, { x: 420, y: 372 }, { x: 420, y: 392 }, { x: 340, y: 392 }, { x: 340, y: 373 }];
	gesture(rig, ring[0]!, ring.slice(1));
	expect([...(o.selection.strokeIds as Iterable<string>)], "premise: the loop selected s1 alone").toEqual(["s1"]);
	if (!drag) return;
	const box = o.selectionBounds() as BBox;
	const c = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
	const written = rig.mix.written;
	gesture(rig, c, [1, 2, 3, 4].map((i) => ({ x: c.x + (30 * i) / 4, y: c.y })));
	expect(rig.mix.written, "premise: the drag wrote one history step").toBe(written + 1);
	await rig.mix.wait(1000);
}

const s1 = (rig: MixRig): InkStroke => inlineInk.strokes(rig.path).find((s) => s.id === "s1")!;

/** The rects the pen layer shows in `colour`, as one device box, or null. */
function shownRect(rig: MixRig, colour: string): { x0: number; y0: number; x1: number; y1: number } | null {
	const rects = rig.canvases.committed.scene().get(colour);
	if (!rects || rects.length === 0) return null;
	return rects.reduce((a, b) => ({ x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) }));
}

/** How far s1's shown centre (in `colour`) sits from the store's on the pen layer, in device px on the larger axis, or null when not shown. */
function offPx(rig: MixRig, colour: string): number | null {
	const r = shownRect(rig, colour);
	if (!r) return null;
	const o = rig.overlay as Fields, cam = o.camera.snapshot as { x: number; y: number; zoom: number }, k = o.committedBacking as number;
	const b = s1(rig).bbox;
	const sx = (b.x + b.width / 2 - cam.x) * cam.zoom * k, sy = (b.y + b.height / 2 - cam.y) * cam.zoom * k;
	return Math.max(Math.abs((r.x0 + r.x1) / 2 - sx), Math.abs((r.y0 + r.y1) / 2 - sy));
}

/** One frame edge's reading: s1 where the store puts it ("ok"), elsewhere or in a colour the store no longer has ("stale"), or not shown. */
type Reading = { verdict: "ok" | "stale" | "missing"; note: string };
const byPlace = (rig: MixRig): Reading => {
	const d = offPx(rig, colourOf(1));
	return d === null ? { verdict: "missing", note: "not shown" } : { verdict: d > 2 ? "stale" : "ok", note: `off ${d.toFixed(1)}` };
};
const byColour = (rig: MixRig): Reading => {
	const want = s1(rig).color, other = want === GREEN ? colourOf(1) : GREEN;
	const right = shownRect(rig, want) !== null, wrong = shownRect(rig, other) !== null;
	return { verdict: wrong ? "stale" : right ? "ok" : "missing", note: `${right ? "store colour" : "no store colour"}${wrong ? ", old colour" : ""}` };
};

/**
 * One ctrl+wheel notch out at s2, `write` 40 ms later, then no input: from the settle on, for 1 s, every frame edge read by `read`.
 * `heavy`: the extent raster builds three strokes a piece and one piece a frame, as a heavy note's would.
 */
async function writeInWheelRun(rig: MixRig, write: () => void, read: (rig: MixRig) => Reading, heavy = false): Promise<{ stale: number; missing: number; frames: number; text: string; pieces: number }> {
	const o = rig.overlay as Fields;
	wheelReady(o);
	const proto = Object.getPrototypeOf(o) as Fields;
	let armed = false, settleAt = -1, writeAt = 0, taken = 0, accepted = 0, pieces = 0;
	o.takeStandIn = function (...a: unknown[]) {
		const before = o.standIn;
		const r = proto.takeStandIn.apply(this, a);
		if (armed && o.standIn && o.standIn !== before) taken++;
		if (armed && settleAt < 0) settleAt = performance.now();
		return r;
	};
	o.copyFromStandIn = function (...a: unknown[]) {
		const r = proto.copyFromStandIn.apply(this, a);
		if (armed && r) accepted++;
		return r;
	};
	if (heavy) {
		o.runExtentPiece = function (...a: unknown[]) {
			const real = performance.now, base = real.call(performance);
			let n = 0;
			performance.now = () => base + ++n * 1.5;
			try {
				return proto.runExtentPiece.apply(this, a);
			} finally {
				performance.now = real;
				if (settleAt >= 0) pieces++;
			}
		};
		o.scheduleExtentPiece = function (ms: number, first?: boolean) {
			return proto.scheduleExtentPiece.call(this, first ? ms : Math.max(ms, 16), first);
		};
	}
	const run = o.wheelZoomRun as WheelZoomRun;
	const at = o.camera.worldToScreen(380, 420) as P;
	o.wheelZoom({ ctrlKey: true, metaKey: false, deltaY: 100, deltaMode: 0, clientX: at.x, clientY: at.y, preventDefault: () => undefined, stopPropagation: () => undefined });
	expect(run.isLive, "premise: the notch opened a wheel run").toBe(true);
	await rig.mix.wait(40);
	expect(o.pinchPreview, "premise: the preview frame is up").toBe(true);
	const gen = inlineInk.generation(rig.path), count = inlineInk.strokes(rig.path).length;
	armed = true;
	writeAt = performance.now();
	write();
	expect([inlineInk.strokes(rig.path).length, inlineInk.generation(rig.path) !== gen], "premise: same count, generation moved").toEqual([count, true]);
	let stale = 0, missing = 0, frames = 0;
	const edges: string[] = [];
	for (let i = 0; i < 100; i++) {
		const now = performance.now();
		await rig.mix.wait((Math.floor(now / 16) + 1) * 16 - now);
		if (settleAt < 0 || run.isLive) continue;
		const r = read(rig);
		frames++;
		if (r.verdict === "stale") stale++;
		else if (r.verdict === "missing") missing++;
		if (edges.length < 6) edges.push(`+${performance.now() - settleAt} ms ${r.verdict} (${r.note})`);
		if (performance.now() - settleAt > 1000) break;
	}
	expect(run.isLive, "premise: the run ended on its quiet timer").toBe(false);
	expect(settleAt, "premise: the settle ran (takeStandIn after the write)").toBeGreaterThanOrEqual(0);
	const text = `frames after the settle: ${frames}, stale: ${stale}, not showing s1: ${missing}; settle at +${settleAt - writeAt} ms from the write; layer copies taken ${taken}, stand-in copies shown ${accepted}${heavy ? `, raster pieces after the settle ${pieces}` : ""}; first frame edges: ${edges.join(", ")}`;
	console.info(`SEEN ${text}`);
	return { stale, missing, frames, text, pieces };
}

/** No frame after the settle shows s1 stale or not at all, and frames were read after it. */
function noStaleOrBlank(seen: { stale: number; missing: number; frames: number; text: string }): void {
	expect(seen.frames, `premise: frames were read after the settle; ${seen.text}`).toBeGreaterThan(0);
	expect([seen.stale, seen.missing], seen.text).toEqual([0, 0]);
}

const three = (): InkStroke[] => [stroke(1, 380), stroke(2, 420), stroke(3, 460)];

describe("a same-count write inside a ctrl+wheel run", () => {
	it("a redo of a lasso move 40 ms after the notch: no frame after the settle shows s1 where the undo left it", async () => {
		const rig = await openMixRig(three());
		await selectS1(rig, true);
		const moved = s1(rig).bbox.x;
		expect(rig.mix.undo(), "premise: the undo took the drag").toBe(true);
		await rig.mix.wait(1000);
		expect(s1(rig).bbox.x, "premise: the undo put s1 back").toBeLessThan(moved);
		const seen = await writeInWheelRun(rig, () => {
			expect(rig.mix.redo(), "premise: the redo took the drag again").toBe(true);
			expect(s1(rig).bbox.x, "premise: the redo moved s1 right").toBe(moved);
		}, byPlace);
		noStaleOrBlank(seen);
	});

	it("an undo of a recolour 40 ms after the notch: no frame after the settle shows s1 in the colour the undo took off", async () => {
		const rig = await openMixRig(three());
		await selectS1(rig, false);
		const o = rig.overlay as Fields, written = rig.mix.written;
		expect(o.recolourInk(["s1"], "pen", GREEN), "premise: the recolour ran").toBe(true);
		expect([rig.mix.written, s1(rig).color], "premise: the recolour wrote one history step").toEqual([written + 1, GREEN]);
		await rig.mix.wait(1000);
		expect(byColour(rig).verdict, "premise: the layers show s1 green before the run").toBe("ok");
		const seen = await writeInWheelRun(rig, () => {
			expect(rig.mix.undo(), "premise: the undo took the recolour").toBe(true);
			expect(s1(rig).color, "premise: the undo put s1's colour back").toBe(colourOf(1));
		}, byColour);
		noStaleOrBlank(seen);
	});

	it("a heavy note (the raster in three or more pieces, one a frame): an undo of a lasso move shows no frame of the old place", async () => {
		const rig = await openMixRig([stroke(1, 380), ...Array.from({ length: 14 }, (_, i) => stroke(i + 2, 420 + i * 24))]);
		await selectS1(rig, true);
		const moved = s1(rig).bbox.x;
		const seen = await writeInWheelRun(rig, () => {
			expect(rig.mix.undo(), "premise: the undo took the drag").toBe(true);
			expect(s1(rig).bbox.x, "premise: the undo put s1 back").toBeLessThan(moved);
		}, byPlace, true);
		expect(seen.pieces, `premise: the raster took three or more pieces after the settle; ${seen.text}`).toBeGreaterThanOrEqual(3);
		noStaleOrBlank(seen);
	});
});

/** A pen lands while the ease back to the cap runs, drags the selection by `steps` (world px right, one a frame), and lifts. */
async function dropInGive(steps: readonly number[]): Promise<void> {
	// Short strokes where the rig's view lands at the cap (its scroller does not follow the pinch's anchor).
	const short = (i: number, x: number, y: number): InkStroke => {
		const points = Array.from({ length: 7 }, (_, j) => ({ x: x + j * 2, y: y + (j % 2) * 2, pressure: 0.5, t: j * 8 }));
		return { id: `s${i}`, tool: "pen", color: colourOf(i), width: DEFAULT_PEN.baseWidth, points, bbox: computeBBox(points, DEFAULT_PEN.baseWidth), createdAt: i };
	};
	// s4 holds the ink extent's corner, so where s1 sits does not move the view.
	const X1 = 283, Y1 = 562;
	const rig = await openMixRig([short(1, X1, Y1), short(2, 310, 530), stroke(3, 380), short(4, 250, 600)]);
	const o = rig.overlay as Fields;
	settle(rig);
	gesture(rig, { x: X1 - 5, y: Y1 - 5 }, [{ x: X1 + 18, y: Y1 - 5 }, { x: X1 + 18, y: Y1 + 7 }, { x: X1 - 5, y: Y1 + 7 }, { x: X1 - 5, y: Y1 - 4 }]);
	expect([...(o.selection.strokeIds as Iterable<string>)], "premise: the loop selected s1 alone").toEqual(["s1"]);
	wheelReady(o);
	const proto = Object.getPrototypeOf(o) as Fields;
	const box0 = o.selectionBounds() as BBox;
	// One client point for both pinches, so where the view lands does not hang on s1.
	const pinchAt = o.camera.worldToScreen(360, 470) as P;
	const pinchTo = async (scale: number): Promise<void> => {
		const c = pinchAt, from = o.pinchScaleNow as number;
		o.pinch("start", 1, c);
		o.pinch("move", scale / from, c);
		await rig.mix.wait(32);
		o.pinch("end", 1, c);
	};
	// Near the cap, then past it: the lift eases back to the cap.
	await pinchTo(7.5);
	await rig.mix.wait(1000);
	expect([o.pinchScaleNow, o.cssScale], "premise: the first pinch settled at 7.5").toEqual([7.5, 7.5]);
	let armed = false, settleAt = -1, dropAt = 0, paints = 0, paintsAtTake = -1, taken = 0;
	const gates: string[] = [];
	o.paintCommittedWork = function (...a: unknown[]) {
		if (armed) paints++;
		return proto.paintCommittedWork.apply(this, a);
	};
	o.takeStandIn = function (...a: unknown[]) {
		const before = o.standIn;
		if (armed) gates.push(`{pinchHeld ${o.pinchHeld()}, settling ${o.previewPaperSettling}, raster ${!!o.extentRaster}, painted ${o.paintedStrokeCount}/${(o.freeStrokes(rig.path) as unknown[]).length}, scale ${o.cssScale}}`);
		const r = proto.takeStandIn.apply(this, a);
		if (armed && o.standIn && o.standIn !== before) taken++;
		if (armed && settleAt < 0) { settleAt = performance.now(); paintsAtTake = paints; }
		return r;
	};
	await pinchTo(8.6);
	expect(o.pinchGive, "premise: the lift past the cap started the ease back").not.toBeNull();
	await rig.mix.wait(48);
	// The pen lands (beforePenDown pauses the ease), drags the selection, and lifts: endPenGesture resumes the ease, then drops.
	o.beforePenDown();
	expect(o.pinchGive?.paused, "premise: the pen paused the ease").toBe(true);
	const c = { x: box0.x + box0.width / 2, y: box0.y + box0.height / 2 }, written = rig.mix.written, gen = inlineInk.generation(rig.path);
	o.mode = "lasso";
	o.lassoDown(sample(o, c), "pen");
	let lifted = false;
	for (const dx of steps) {
		o.lassoMove([sample(o, { x: c.x + dx, y: c.y })], false);
		lifted ||= !!o.spaceSnapshot;
		await rig.mix.wait(16);
	}
	expect(lifted, "premise: the drag lifted the selection off the layers").toBe(true);
	expect(o.pinchGive?.paused, "premise: the ease is still paused under the pen").toBe(true);
	armed = true;
	dropAt = performance.now();
	proto.resumePinchGive.call(o);
	o.mode = "ink";
	o.lassoUp(false);
	if (steps[steps.length - 1] !== 0) {
		expect([rig.mix.written, inlineInk.generation(rig.path) !== gen], "premise: the drop wrote one history step").toEqual([written + 1, true]);
		expect(s1(rig).bbox.x, "premise: the drop moved s1 right").toBeGreaterThan(box0.x + 3);
	} else expect([rig.mix.written, inlineInk.generation(rig.path)], "premise: the drop put s1 back, nothing written").toEqual([written, gen]);
	let wrong = 0, frames = 0;
	const edges: string[] = [];
	for (let i = 0; i < 100; i++) {
		const now = performance.now();
		await rig.mix.wait((Math.floor(now / 16) + 1) * 16 - now);
		if (settleAt < 0 || o.pinchGive) continue;
		const r = byPlace(rig);
		frames++;
		if (r.verdict !== "ok") wrong++;
		if (edges.length < 6) edges.push(`+${performance.now() - settleAt} ms ${r.verdict} (${r.note})`);
		if (performance.now() - settleAt > 1000) break;
	}
	const cam = o.camera.snapshot as { x: number; y: number; zoom: number }, k = o.committedBacking as number, b = s1(rig).bbox;
	const d = (n: number, c0: number) => Math.round((n - c0) * cam.zoom * k);
	const where = `s1 in the store at [${d(b.x, cam.x)},${d(b.y, cam.y)} ${d(b.x + b.width, cam.x)},${d(b.y + b.height, cam.y)}] on a ${o.cssWidth}x${o.cssHeight} css view, colours shown ${[...rig.canvases.committed.scene().keys()].join(" ") || "none"}`;
	expect(o.pinchGive, "premise: the ease finished").toBeNull();
	expect(settleAt, "premise: the settle ran (takeStandIn after the drop)").toBeGreaterThanOrEqual(0);
	const text = `frames after the settle: ${frames}, not where the store puts s1: ${wrong}; settle at +${settleAt - dropAt} ms from the drop with ${paintsAtTake} committed paints since; layer copies taken ${taken}; takeStandIn calls ${gates.join(" ")}; first frame edges: ${edges.join(", ")}; 1 s later ${where}`;
	console.info(`SEEN ${text}`);
	expect(wrong, text).toBe(0);
}

describe("a lasso drop inside the give ease", () => {
	it("a pen drags the selection 4 px while the ease back to the cap is paused: after the settle every frame shows s1 where the drop put it", () => dropInGive([1, 2, 3, 4]));
	it("a pen lifts the selection and puts it back while the ease is paused: after the settle every frame shows s1", () => dropInGive([1, 2, 1, 0]));
});
