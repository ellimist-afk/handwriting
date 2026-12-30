import { describe, expect, it, vi } from "vitest";
import { stroke } from "../../test/recover/findHarness";
import * as renderer from "../ink/StrokeRenderer";
import * as imageLayer from "../images/NoteImageLayer";
import * as imageStore from "../images/NoteImageStore";
import * as imageDecode from "../images/NoteImageDecode";
import { inlineInk } from "./InkOverlayRegistry";
import { CAMERA_STILL_BACKING_PX, cameraWithin, committedRepaintPlan, InkOverlayPlugin, type RasterCamera } from "./InkOverlay";

const BACKING = 2;
const ZOOM = 1.1176426850344592;
const PX = 1 / (BACKING * ZOOM);
const painted: RasterCamera = { x: -151.77, y: -265.41, zoom: ZOOM };
const none: never[] = [];

describe("the committed raster's camera test", () => {
	it("a camera move of 1e-6 with no damage paints nothing and keeps the painted camera", () => {
		const plan = committedRepaintPlan(painted, { x: painted.x + 1e-6, y: painted.y - 1e-6, zoom: ZOOM }, none, BACKING);
		expect(plan.work).toEqual([]);
		expect(plan.sources).toEqual([]);
		expect(plan.painted, "the record stays the camera the raster was painted with").toBe(painted);
	});

	it("a move of 0.2 backing pixel paints all and records the camera now", () => {
		const cam = { x: painted.x + 0.2 * PX, y: painted.y, zoom: ZOOM };
		const plan = committedRepaintPlan(painted, cam, none, BACKING);
		expect(plan.work).toBe("all");
		expect(plan.sources).toEqual(["camera"]);
		expect(plan.painted).toEqual(cam);
	});

	it("many small steps summing over the bar paint all once", () => {
		let rec: RasterCamera = painted;
		let x = painted.x;
		const alls: number[] = [];
		for (let i = 1; i <= 5; i++) {
			x += 0.03 * PX;
			const plan = committedRepaintPlan(rec, { x, y: painted.y, zoom: ZOOM }, none, BACKING);
			if (plan.work === "all") alls.push(i);
			rec = plan.painted;
		}
		expect(alls).toEqual([4]);
	});

	it("names each source of a full redraw", () => {
		expect(committedRepaintPlan(null, painted, none, BACKING).sources).toEqual(["first"]);
		expect(committedRepaintPlan(painted, { ...painted, zoom: ZOOM + 1e-9 }, none, BACKING).sources, "zoom stays exact").toEqual(["zoom"]);
		const damaged = committedRepaintPlan(painted, { ...painted, x: painted.x + 1e-6 }, "all", BACKING);
		expect(damaged.work).toBe("all");
		expect(damaged.sources).toEqual(["damage"]);
		expect(damaged.painted, "a full redraw paints at the camera now").toEqual({ ...painted, x: painted.x + 1e-6 });
		expect(committedRepaintPlan(painted, { ...painted, x: painted.x + 2 * PX }, "all", BACKING).sources).toEqual(["camera", "damage"]);
	});

	it("gives a carried frame no wider bar: half a backing pixel redraws", () => {
		const rect = { x: 0, y: 0, width: 10, height: 10 };
		const cam = { x: painted.x + 0.5 * PX, y: painted.y - 0.5 * PX, zoom: ZOOM };
		expect(committedRepaintPlan(painted, cam, [rect], BACKING).work).toBe("all");
		const near = { x: painted.x + 0.05 * PX, y: painted.y - 0.05 * PX, zoom: ZOOM };
		const kept = committedRepaintPlan(painted, near, [rect], BACKING);
		expect(kept.work, "inside the bar the damage rects are what is owed").toEqual([rect]);
		expect(kept.painted).toBe(painted);
	});

	it("at the bar on either axis and sign the camera is still; just past it the layer redraws", () => {
		const rect = { x: 0, y: 0, width: 10, height: 10 };
		for (const [ax, ay] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
			const at = { x: painted.x + ax * 0.099 * PX, y: painted.y + ay * 0.099 * PX, zoom: ZOOM };
			const atPlan = committedRepaintPlan(painted, at, [rect], BACKING);
			expect(atPlan.work, `0.099 px along (${ax},${ay})`).toEqual([rect]);
			expect(atPlan.painted).toBe(painted);
			const past = { x: painted.x + ax * 0.101 * PX, y: painted.y + ay * 0.101 * PX, zoom: ZOOM };
			const pastPlan = committedRepaintPlan(painted, past, [rect], BACKING);
			expect(pastPlan.work, `0.101 px along (${ax},${ay})`).toBe("all");
			expect(pastPlan.sources).toEqual(["camera"]);
			expect(pastPlan.painted).toEqual(past);
		}
	});

	it("still repaints a real origin move, a zoom change, explicit damage and a band change", () => {
		const rect = { x: 5, y: 5, width: 20, height: 20 };
		const origin = committedRepaintPlan(painted, { ...painted, y: painted.y + 3 * PX }, none, BACKING);
		expect(origin.work, "the origin moved three backing pixels").toBe("all");
		const zoom = committedRepaintPlan(painted, { ...painted, zoom: ZOOM * 1.0001 }, none, BACKING);
		expect(zoom.work).toBe("all");
		expect(zoom.sources).toEqual(["zoom"]);
		const damage = committedRepaintPlan(painted, painted, [rect], BACKING);
		expect(damage.work, "damage with the camera still paints its rects").toEqual([rect]);
		const band = committedRepaintPlan(painted, { ...painted, x: painted.x + 101.10526315789474 }, none, BACKING);
		expect(band.work, "a band move that did not carry shifts the camera by the move").toBe("all");
		expect(band.sources).toEqual(["camera"]);
	});

	it("passes only an exact match when the backing cannot say how big a pixel is", () => {
		expect(cameraWithin(1, 2, ZOOM, 1, 2, ZOOM, 0, CAMERA_STILL_BACKING_PX)).toBe(true);
		expect(cameraWithin(1, 2, ZOOM, 1 + 1e-9, 2, ZOOM, 0, CAMERA_STILL_BACKING_PX)).toBe(false);
		expect(cameraWithin(1, 2, ZOOM, 1 + 1e-9, 2, ZOOM, Number.NaN, CAMERA_STILL_BACKING_PX)).toBe(false);
	});
});

type Fields = Record<string, any>;
const noop = (): undefined => undefined;

describe("a band carry records the camera its pixels sit at", () => {
	it("the painted camera plus the shift, not the camera held, when the two sit a hair apart", () => {
		const o = Object.create(InkOverlayPlugin.prototype) as Fields;
		const ctx = { save: noop, restore: noop, setTransform: noop, drawImage: noop, globalCompositeOperation: "" };
		const held = { x: 0, y: 0, zoom: 1 };
		const rec = { x: 4e-7, y: -3e-7, zoom: 1 };
		Object.assign(o, {
			band: { left: 0, top: 0, width: 800, height: 1200 }, container: { setCssStyles: noop },
			committedBacking: 1, fontZoom: 1, cssWidth: 800, cssHeight: 1200,
			camera: { snapshot: held, setState: noop }, lastPaintCam: rec,
			committedCtx: ctx, committedCanvas: {}, highlightCtx: ctx, highlightCanvas: {},
			wet: { carry: noop }, highlightWet: { carry: noop }, tail: { carry: noop },
			damage: { addRect: noop }, router: { refreshRect: noop }, bandSyncDeferred: false,
			predReal: [], predLastTail: [],
		});
		expect(o.carryBandUnderLock({ left: 0, top: 300, width: 800, height: 1200 })).toBe("moved");
		expect(o.lastPaintCam).toEqual({ x: rec.x, y: rec.y + 300, zoom: 1 });
	});
});

describe("picture damage while the preview holds its raster", () => {
	it.each(["pinch", "no work", "ordinary"])("paints each layer once on the right camera during %s", async mode => {
		const path = "held-camera.md";
		const held = Object.freeze({ x: 4, y: 2, zoom: 2 });
		const current = Object.freeze({ x: 6, y: 3, zoom: 3 });
		const picture = { id: "photo", x: 10, y: 10, width: 20, height: 12, z: 0 };
		const mark = stroke("mark");
		delete mark.page;
		const rec = inlineInk.record(path);
		rec.images = [picture];
		rec.strokes = [mark];
		const original = JSON.stringify([rec.images, rec.strokes]);
		const damage = mode === "no work" ? [] : "all";
		const preview = mode !== "ordinary";
		const syncCamera = vi.fn(), clearPreviewInkOffset = vi.fn(), syncBand = vi.fn();
		const o = Object.create(InkOverlayPlugin.prototype, { winRef: { value: { devicePixelRatio: 1 } } }) as InkOverlayPlugin;
		const canvas = { getContext: () => ({ drawImage }) };
		const drawImage = vi.fn(), style = vi.fn();
		const frame = { setCssStyles: style, replaceChildren: noop, remove: noop, classList: { add: noop, remove: noop } };
		const root = { createDiv: vi.fn(() => frame), setAttribute: noop, remove: noop };
		const layer = { createDiv: () => root } as unknown as HTMLElement;
		Object.assign(o, {
			deferPinchRaster: () => false, restorePinchLayers: noop, container: {}, pinchPreview: preview,
			lastPaintCam: held, camera: { snapshot: current }, damage: { take: () => damage, isEmpty: true },
			syncBand, syncCamera, clearPreviewInkOffset, rasterPanNeedsBake: () => false,
			filePath: () => path, freeStrokes: () => rec.strokes, committedStrokes: (list: typeof rec.strokes) => list,
			cssWidth: 400, cssHeight: 600, cssScale: 1, dpr: 1,
			committedBacking: 1, frame: { locked: false }, selection: { isEmpty: true }, spaceLineY: null,
			extentBuildAllowed: () => false, usableExtent: () => null, markCommittedPaint: noop,
			highlightPairDeferred: true, armOverviewWhenNoExtent: noop, committedCtx: {}, paintAttached: noop, updateExtent: noop,
		});
		const draw = vi.spyOn(renderer, "drawCommitted").mockImplementation(noop);
		const paint = vi.spyOn(imageLayer, "paintImages");
		vi.spyOn(imageStore, "pendingBytes").mockReturnValue(new ArrayBuffer(1));
		vi.spyOn(imageDecode, "decodeImage").mockResolvedValue({ close: noop } as ImageBitmap);
		vi.stubGlobal("createEl", () => canvas);
		try {
			imageLayer.mountImages(o, layer, {});
			o.repaint();
			await Promise.resolve();
			const expected = preview ? held : current;
			expect(syncCamera).toHaveBeenCalledTimes(preview ? 0 : 1);
			expect(syncBand).toHaveBeenCalledTimes(preview ? 0 : 1);
			expect(clearPreviewInkOffset).not.toHaveBeenCalled();
			expect(o.lastPaintCam).toEqual(expected);
			if (preview) expect(o.lastPaintCam).toBe(held);
			expect(o.camera.snapshot).toBe(current);
			expect(JSON.stringify([rec.images, rec.strokes])).toBe(original);
			const count = mode === "no work" ? 0 : 1;
			for (const fn of [paint, root.createDiv, style, drawImage, draw]) expect(fn).toHaveBeenCalledTimes(count);
			if (!count) return;
			expect(paint.mock.calls[0]![2]).toBe(path);
			expect(paint.mock.calls[0]![3]).toBe(o.lastPaintCam);
			expect(draw.mock.calls[0]![1]).toBe(expected);
			expect(draw.mock.calls[0]![2]).toEqual([mark]);
			expect(draw.mock.calls[0]![6]).toBe("pen");
			expect(style.mock.calls[0]![0]).toEqual(preview
				? { transform: "translate(12px,16px)", width: "40px", height: "24px", zIndex: "0" }
				: { transform: "translate(12px,21px)", width: "60px", height: "36px", zIndex: "0" });
		} finally {
			imageLayer.closeImages(o);
			inlineInk.byPath.delete(path);
			vi.restoreAllMocks();
			vi.unstubAllGlobals();
		}
	});
});
