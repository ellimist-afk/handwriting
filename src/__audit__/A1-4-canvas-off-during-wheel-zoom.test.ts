import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { InkOverlayPlugin } from "../inline/InkOverlay";
import { WheelZoomRun } from "../inline/WheelZoom";

type Fields = Record<string, unknown>;
const proto = InkOverlayPlugin.prototype as unknown as Record<string, (...a: unknown[]) => unknown>;
const CENTROID = { x: 400, y: 300 };

function overlayMidWheelZoom() {
	const o = Object.create(InkOverlayPlugin.prototype) as Fields;
	const settles: boolean[] = [];
	const run = new WheelZoomRun();
	run.feed({ x: CENTROID.x, y: CENTROID.y, deltaY: -100, deltaMode: 0, t: 0 } as Parameters<WheelZoomRun["feed"]>[0]);
	Object.assign(o, {
		filePath: () => "a1-4-wheel.md",
		router: null,
		retiring: false,
		canvasMode: true,
		container: {},
		frame: { locked: false },
		builder: null,
		zoomAroundCenter: vi.fn((next: number) => { o.pinchScaleNow = next; return true; }),
		wheelZoomRun: run,
		wheelZoomTimer: 0,
		pinchPreview: true,
		pinchRefScale: 1,
		pinchScaleNow: 1.1,
		pinchPending: { next: 1.2 },
		pinchAnchor: { focalX: CENTROID.x, focalY: CENTROID.y },
		zoomFloor: 0.1,
		pinchGive: null,
		pinchRaf: 0,
		previewPaperHandoff: false,
		paperPanWritten: false,
		viewportStyleDirty: false,
		reducePinchConstraint: () => undefined,
		flushPinch: (settle: boolean) => {
			settles.push(settle);
		},
		restorePinchLayers: () => undefined,
		endPreviewPaper: () => undefined,
		releaseMeasures: () => undefined,
		scheduleRepaint: () => undefined,
	});
	return { o, settles, run };
}

beforeEach(() => {
	vi.stubGlobal("window", globalThis);
});
afterEach(() => {
	vi.unstubAllGlobals();
});

it("a note's frontmatter turning Infinite Canvas off mid wheel zoom returns directly to 100 percent", () => {
	const { o, settles, run } = overlayMidWheelZoom();
	expect(run.isLive, "precondition: a wheel zoom run is live").toBe(true);

	proto.applyCanvasMode!.call(o);

	expect(o.canvasMode, "precondition: the note's canvas is off").toBe(false);
	expect(run.isLive, "precondition: the run was ended").toBe(false);
	expect(settles, "a discarded wheel step was committed").toEqual([]);
	expect(o.zoomAroundCenter).toHaveBeenCalledTimes(1);
	expect(o.pinchPending).toBeNull();
	expect(o.pinchScaleNow).toBe(1);
	expect(o.pinchPreview, "the preview is still up with the canvas off").toBe(false);
	expect(o.pinchAnchor, "the gesture anchor is still live, so the note reads busy").toBeNull();
});

it("a wheel run that ended before the setting changed settled once", () => {
	const { o, settles } = overlayMidWheelZoom();
	proto.endWheelZoomRun!.call(o);
	proto.applyCanvasMode!.call(o);
	expect(settles).toEqual([true]);
	expect(o.pinchPreview).toBe(false);
	expect(o.pinchAnchor).toBeNull();
});

it("a note's frontmatter turning Infinite Canvas off mid two-finger pinch: the preview comes down and the note is at 100 percent", () => {
	const o = Object.create(InkOverlayPlugin.prototype) as Fields;
	const settles: boolean[] = [];
	const resets: number[] = [];
	Object.assign(o, {
		filePath: () => "a1-4-pinch.md",
		router: null,
		retiring: false,
		canvasMode: true,
		container: {},
		frame: { locked: false },
		builder: null,
		wheelZoomRun: new WheelZoomRun(),
		wheelZoomTimer: 0,
		pinchPreview: true,
		pinchRefScale: 1,
		pinchScaleNow: 1,
		pinchPending: { next: 1.5 },
		pinchAnchor: { focalX: CENTROID.x, focalY: CENTROID.y },
		zoomFloor: 0.1,
		pinchGive: null,
		pinchRaf: 0,
		previewPaperHandoff: false,
		paperPanWritten: false,
		viewportStyleDirty: false,
		reducePinchConstraint: () => undefined,
		flushPinch: (settle: boolean) => {
			settles.push(settle);
			o.pinchScaleNow = (o.pinchPending as { next: number } | null)?.next ?? o.pinchScaleNow;
			o.pinchPending = null;
		},
		restorePinchLayers: () => undefined,
		endPreviewPaper: () => undefined,
		releaseMeasures: () => undefined,
		scheduleRepaint: () => undefined,
		zoomAroundCenter: (next: number) => {
			resets.push(next);
			o.pinchScaleNow = next;
			return true;
		},
	});

	proto.applyCanvasMode!.call(o);
	proto.pinch!.call(o, "end", 1, CENTROID);

	expect(o.canvasMode, "precondition: the note's canvas is off").toBe(false);
	expect(settles, "a discarded pinch step was committed").toEqual([]);
	expect(o.pinchPending).toBeNull();
	expect(o.pinchPreview, "the preview is still up with the canvas off").toBe(false);
	expect(o.pinchAnchor, "the gesture anchor is still live, so the note reads busy").toBeNull();
	expect(resets, "the note was not reset to 100 percent").toEqual([1]);
	expect(o.pinchScaleNow).toBe(1);
});
