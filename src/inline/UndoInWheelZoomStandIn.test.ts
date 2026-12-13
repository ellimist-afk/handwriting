/** An undo of a lasso move 40 ms after one ctrl+wheel notch: after the wheel's settle s1 must show where the undo put it. */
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

/** Where a stroke's colour shows on the pen layer, as one device box, or "not shown". */
function shownBox(rig: MixRig, colour: string): string {
	const rects = rig.canvases.committed.scene().get(colour);
	if (!rects || rects.length === 0) return "not shown";
	const r = rects.reduce((a, b) => ({ x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) }));
	return `[${Math.round(r.x0)},${Math.round(r.y0)} ${Math.round(r.x1)},${Math.round(r.y1)}]`;
}

/** Where the store puts a stroke on the pen layer at the current camera and backing. */
function storeBox(rig: MixRig, id: string): string {
	const o = rig.overlay as Fields, cam = o.camera.snapshot as { x: number; y: number; zoom: number }, k = o.committedBacking as number;
	const b = inlineInk.strokes(rig.path).find((s) => s.id === id)!.bbox;
	const d = (n: number, c: number) => Math.round((n - c) * cam.zoom * k);
	return `[${d(b.x, cam.x)},${d(b.y, cam.y)} ${d(b.x + b.width, cam.x)},${d(b.y + b.height, cam.y)}]`;
}

/** How far a stroke's shown centre sits from the store's on the pen layer, in device px on the larger axis, or null when not shown. */
function offPx(rig: MixRig, colour: string, id: string): number | null {
	const rects = rig.canvases.committed.scene().get(colour);
	if (!rects || rects.length === 0) return null;
	const o = rig.overlay as Fields, cam = o.camera.snapshot as { x: number; y: number; zoom: number }, k = o.committedBacking as number;
	const b = inlineInk.strokes(rig.path).find((s) => s.id === id)!.bbox;
	const x0 = Math.min(...rects.map((r) => r.x0)), x1 = Math.max(...rects.map((r) => r.x1));
	const y0 = Math.min(...rects.map((r) => r.y0)), y1 = Math.max(...rects.map((r) => r.y1));
	const sx = (b.x + b.width / 2 - cam.x) * cam.zoom * k, sy = (b.y + b.height / 2 - cam.y) * cam.zoom * k;
	return Math.max(Math.abs((x0 + x1) / 2 - sx), Math.abs((y0 + y1) / 2 - sy));
}

describe("an undo of a lasso move inside a ctrl+wheel run", () => {
	it("after the wheel's settle no frame shows s1 where the drag left it", async () => {
		const rig = await openMixRig([stroke(1, 380), stroke(2, 420), stroke(3, 460)]);
		const o = rig.overlay as Fields;
		const path = rig.path;
		settle(rig);
		// Select s1 with a lasso loop, then drag it 30 px right: one history step.
		const ring: P[] = [{ x: 340, y: 372 }, { x: 420, y: 372 }, { x: 420, y: 392 }, { x: 340, y: 392 }, { x: 340, y: 373 }];
		gesture(rig, ring[0]!, ring.slice(1));
		expect([...(o.selection.strokeIds as Iterable<string>)], "premise: the loop selected s1 alone").toEqual(["s1"]);
		const box = o.selectionBounds() as BBox;
		const c = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
		const written = rig.mix.written;
		gesture(rig, c, [1, 2, 3, 4].map((i) => ({ x: c.x + (30 * i) / 4, y: c.y })));
		expect(rig.mix.written, "premise: the drag wrote one history step").toBe(written + 1);
		await rig.mix.wait(1000);
		const moved = inlineInk.strokes(path).find((s) => s.id === "s1")!.bbox.x;
		expect(moved, "premise: the store moved s1 right").toBeGreaterThan(345);

		// Record what the zoom commit takes and offers, and every committed paint.
		wheelReady(o);
		const proto = Object.getPrototypeOf(o) as Fields;
		let paints = 0, sinceUndo = -1, undoAt = 0, settleAt = -1;
		let copy: { standIn: unknown; paintsSinceUndo: number } | null = null;
		let accepted = 0;
		const timeline: string[] = [];
		o.paintCommittedWork = function (...a: unknown[]) {
			paints++;
			const r = proto.paintCommittedWork.apply(this, a);
			if (sinceUndo >= 0) timeline.push(`paint ${paints - sinceUndo} at +${performance.now() - undoAt} ms off ${offPx(rig, colourOf(1), "s1")?.toFixed(1) ?? "not shown"}`);
			return r;
		};
		// Each takeStandIn call's gate values.
		const gates: string[] = [];
		let restores = 0;
		o.dropRestoredPictures = function (...a: unknown[]) {
			restores++;
			return proto.dropRestoredPictures.apply(this, a);
		};
		o.takeStandIn = function (...a: unknown[]) {
			const p = o.filePath() as string;
			gates.push(`{held ${!!o.standIn}, locked ${o.frame.locked}, dpr ${String(a[0])}/${o.dpr}, pinchHeld ${o.pinchHeld()}, paperSettling ${o.previewPaperSettling}, raster ${!!o.extentRaster}, lastPaintCam ${!!o.lastPaintCam}, paintedPath ${o.paintedPath === p}, blank ${o.committedBlank}, backing ${o.committedBacking}->${String(a[1])}, width ${o.committedCanvas.width}, painted ${o.paintedStrokeCount}/${(o.freeStrokes(p) as unknown[]).length}, scale ${o.cssScale}, paints since undo ${sinceUndo < 0 ? "-" : paints - sinceUndo}}`);
			// A new stand-in object is a taken copy.
			const before = o.standIn;
			const r = proto.takeStandIn.apply(this, a);
			if (o.standIn && o.standIn !== before) copy = { standIn: o.standIn, paintsSinceUndo: sinceUndo < 0 ? -1 : paints - sinceUndo };
			if (sinceUndo >= 0 && settleAt < 0) settleAt = performance.now();
			return r;
		};
		o.usableStandIn = function (...a: unknown[]) {
			const r = proto.usableStandIn.apply(this, a);
			if (copy && r === copy.standIn) accepted++;
			return r;
		};
		// Every picture copied onto the layers after the undo, by kind and by when its pixels were made.
		const held = new Set<unknown>(), drawn = new Map<string, number>();
		for (const name of ["copyFromExtent", "copyFromStandIn"]) {
			o[name] = function (...a: unknown[]) {
				const r = proto[name].apply(this, a);
				if (sinceUndo >= 0 && r) {
					const pic = a[0] as { pen: unknown };
					const made = held.has(pic.pen) ? "pixels held at the undo" : copy && pic === copy.standIn ? `layer copy taken ${copy.paintsSinceUndo} paints after the undo` : "pixels made after the undo";
					const key = `${name === "copyFromExtent" ? "raster" : "stand-in"} (${made}) at ${paints - sinceUndo} paints`;
					drawn.set(key, (drawn.get(key) ?? 0) + 1);
				}
				return r;
			};
		}

		// One ctrl+wheel notch, zooming out, at s2.
		const run = o.wheelZoomRun as WheelZoomRun;
		const at = o.camera.worldToScreen(380, 420) as P;
		o.wheelZoom({ ctrlKey: true, metaKey: false, deltaY: 100, deltaMode: 0, clientX: at.x, clientY: at.y, preventDefault: () => undefined, stopPropagation: () => undefined });
		expect(run.isLive, "premise: the notch opened a wheel run").toBe(true);
		await rig.mix.wait(40);
		expect(o.pinchPreview, "premise: the preview frame is up").toBe(true);

		// Ctrl+Z 40 ms after the notch: the editor's own undo of the drag.
		const gen = inlineInk.generation(path), count = inlineInk.strokes(path).length;
		sinceUndo = paints;
		undoAt = performance.now();
		for (const p of [o.extentRaster, o.standIn, o.extentBuild] as ({ pen: unknown } | null)[]) if (p?.pen) held.add(p.pen);
		expect(rig.mix.undo(), "premise: the undo took the drag").toBe(true);
		expect(inlineInk.strokes(path).find((s) => s.id === "s1")!.bbox.x, "premise: the undo put s1 back").toBeLessThan(moved);
		expect([inlineInk.strokes(path).length, inlineInk.generation(path) !== gen], "premise: same count, generation moved").toEqual([count, true]);

		// No more input; from the settle on, for 1 s, count the frame edges that show s1 more than 2 device px off the store.
		const edges: string[] = [];
		let stale = 0, missing = 0, settled = "";
		for (let i = 0; i < 100; i++) {
			const now = performance.now();
			await rig.mix.wait((Math.floor(now / 16) + 1) * 16 - now);
			if (settleAt < 0 || run.isLive) continue;
			if (!settled) settled = `scale ${o.cssScale}, s1 shown ${shownBox(rig, colourOf(1))}, store ${storeBox(rig, "s1")}, copies ${rig.canvases.committed.copies}`;
			const d = offPx(rig, colourOf(1), "s1");
			if (d === null) missing++;
			else if (d > 2) stale++;
			if (edges.length < 4) edges.push(`+${performance.now() - settleAt} ms off ${d?.toFixed(1) ?? "not shown"}`);
			if (performance.now() - settleAt > 1000) break;
		}
		expect(run.isLive, "premise: the run ended on its quiet timer").toBe(false);
		expect(settled, "premise: the settle ran (takeStandIn after the undo)").not.toBe("");
		const later = `s1 shown ${shownBox(rig, colourOf(1))}, store ${storeBox(rig, "s1")}`;

		const taken = copy as { standIn: unknown; paintsSinceUndo: number } | null;
		const pictures = [...drawn].map(([k, n]) => `${k} x${n}`).join("; ") || "none";
		const seen = `frames after the settle showing s1 off the store by more than 2 device px: ${stale}, not showing s1: ${missing}; first frame edges after the settle (at +${settleAt - undoAt} ms from the undo): ${edges.join(", ")}; paints after the undo: ${timeline.slice(0, 6).join(", ")}; pictures copied after the undo: ${pictures}; layer copy ${taken ? `taken with ${taken.paintsSinceUndo} committed paints since the undo` : "not taken"}, accepted ${accepted} times; takeStandIn calls ${gates.join(" ") || "none"}; restored-layer passes ${restores}; at the first frame edge after the settle: ${settled}; 1 s later: ${later}`;
		console.info(`SEEN ${seen}`);
		// A frame with s1 off the pen layer is a blank, not a pass.
		expect([stale, missing], seen).toEqual([0, 0]);
	});
});
