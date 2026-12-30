import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { InkOverlayPlugin } from "../inline/InkOverlay";

type Fields = Record<string, unknown>;
const proto = InkOverlayPlugin.prototype as unknown as Record<string, (...a: unknown[]) => unknown>;

function overlay() {
	const o = Object.create(InkOverlayPlugin.prototype) as Fields;
	const resets: number[] = [];
	const frame = { locked: true, end() { frame.locked = false; } };
	const clear = { clear: () => undefined, clearStroke: () => undefined, clearAll: () => undefined, prepareLive: () => undefined };
	Object.assign(o, {
		filePath: () => "a1-3-zoomed.md",
		container: {},
		frame,
		canvasMode: true,
		pinchScaleNow: 1.5,
		router: null,
		builder: { flushRaw: () => undefined, finishReleaseFiltered: () => [] },
		strokePenGesture: true,
		strokeRawMax: 0,
		mouseStroke: false,
		snapPreview: null,
		mode: "ink",
		bandSyncDeferred: false,
		resizeDeferred: false,
		viewportStyleDirty: false,
		mobileTools: null,
		noteZoomControls: null,
		pinchGive: null,
		leftReserveHeld: 0,
		activeWet: clear,
		tail: clear,
		highlightWetCanvas: { setCssStyles: () => undefined },
		cssWidth: 800,
		cssHeight: 600,
		endWheelZoomRun: () => undefined,
		scheduleRepaint: () => undefined,
		stopFrameTicker: () => undefined,
		clearSnapPreview: () => undefined,
		resumeStrandedPan: () => false,
		zoomAroundCenter: (next: number) => {
			resets.push(next);
			(o as Fields).pinchScaleNow = next;
			return true;
		},
	});
	return { o, resets, frame };
}

beforeEach(() => {
	vi.stubGlobal("window", globalThis);
});
afterEach(() => {
	vi.unstubAllGlobals();
});

it("Infinite Canvas turned off mid-stroke on a zoomed note: the pen lift resets the note to 100 percent", () => {
	const { o, resets } = overlay();

	proto.applyCanvasMode!.call(o);
	expect(o.canvasMode, "precondition: the note's canvas is off").toBe(false);
	expect(o.canvasOffResetPending, "precondition: the reset is pending for the lift").toBe(true);
	expect(resets, "precondition: no reset while the stroke owns the frame").toEqual([]);

	proto.penUp!.call(o, { type: "pointerup", pointerType: "pen", pointerId: 1 });

	expect(o.builder, "precondition: the lift ended the stroke").toBeNull();
	expect(resets, "pen-up never retried the canvas-off reset").toEqual([1]);
	expect(o.pinchScaleNow, "the note stays zoomed with the canvas off").toBe(1);
});

it("discriminator: with no stroke in flight the same pending reset runs at once", () => {
	const { o, resets, frame } = overlay();
	proto.applyCanvasMode!.call(o);
	frame.end();
	o.builder = null;
	expect(proto.retryCanvasOffReset!.call(o), "the builder is the only thing refusing").toBe(true);
	expect(resets).toEqual([1]);
});
