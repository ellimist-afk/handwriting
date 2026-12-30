import { describe, expect, it, vi } from "vitest";

(globalThis as { window?: unknown }).window = globalThis;

import { InkOverlayPlugin } from "./InkOverlay";

type Phase = "start" | "move" | "end";
type Point = { x: number; y: number };
type Fields = Record<string, unknown>;

interface OverlayPrototype {
	pinch(this: unknown, phase: Phase, ratio: number, centroid: Point): void;
}

function makeRig() {
	let nextFrame = 1;
	const frames = new Map<number, FrameRequestCallback>();
	const requestAnimationFrame = vi.fn((callback: FrameRequestCallback): number => {
		const id = nextFrame++;
		frames.set(id, callback);
		return id;
	});
	const cancelAnimationFrame = vi.fn((id: number): void => {
		frames.delete(id);
	});
	const setTimeout = vi.fn((): number => 0);
	const clearTimeout = vi.fn();
	const win = { requestAnimationFrame, cancelAnimationFrame, setTimeout, clearTimeout };

	const hostStyles: Record<string, string> = {};
	const host = { clientWidth: 640, clientHeight: 480,
		ownerDocument: { defaultView: win },
		getBoundingClientRect: () => ({ left: 0, top: 0 }),
		style: {
			removeProperty(name: string): void {
				delete hostStyles[name];
			},
		},
		setCssStyles(styles: Record<string, string>): void {
			Object.assign(hostStyles, styles);
		},
	};
	const scroller = {
		scrollLeft: 12,
		scrollTop: 20,
		getBoundingClientRect: () => ({ left: 0, top: 0 }),
	};

	const overlay = Object.create(InkOverlayPlugin.prototype) as Fields;
	const requestMeasure = vi.fn();
	overlay.view = { dom: host, scrollDOM: scroller, contentDOM: { getBoundingClientRect: () => ({ left: 0, top: 0 }), children: [] as unknown[] }, posAtCoords: () => null, requestMeasure, measure: vi.fn() };
	overlay.container = { setCssStyles: vi.fn() };
 overlay.frame = { locked: false }; overlay.cssScale = 1; overlay.fontZoom = 1;
 overlay.canvasMode = true;
	overlay.pinchScaleNow = 1;
	overlay.pinchRasterScale = 1;
	overlay.pinchRefScale = null;
	overlay.pinchStartPan = { x: 0, y: 0 };
	overlay.pinchBand = { history: [] as number[], lastPan: { x: 0, y: 0 } };
	overlay.pinchAnchor = null;
	overlay.pinchPending = null;
	overlay.pinchRaf = 0;
	overlay.pinchScrollAt = 0;
	overlay.pinchHiddenCanvases = new Map();

	const handleResize = vi.fn();
	overlay.handleResize = handleResize;
	overlay.getNoteViewportState = () => ({ busy: false });
	overlay.prepareViewportLayout = () => true;
	overlay.viewportLayout = {width:640,height:480,baseTransform:"none"};
	overlay.applyViewportBox = (next:number) => host.setCssStyles({transform:`scale(${next})`,transformOrigin:"0 0"});
	overlay.commitCameraScale = (next: number, scroll?: { left: number; top: number }) => {
		if (scroll) { scroller.scrollLeft = scroll.left; scroller.scrollTop = scroll.top; }
		overlay.pinchScaleNow = next;
		overlay.cssScale = next;
		host.setCssStyles({ transform: `scale(${next})`, transformOrigin: "0 0" });
		handleResize();requestMeasure();
		return true;
	};

	const prototype = InkOverlayPlugin.prototype as unknown as OverlayPrototype;
	const onPinch = (phase: Phase, ratio: number, centroid: Point): void =>
		prototype.pinch.call(overlay, phase, ratio, centroid);
	const runNextFrame = (): void => {
		const entry = frames.entries().next().value as
			| [number, FrameRequestCallback]
			| undefined;
		if (!entry) throw new Error("expected one requested animation frame");
		frames.delete(entry[0]);
		entry[1](0);
	};

	return {
		onPinch,
		runNextFrame,
		pendingFrames: () => frames.size,
		scale: () => overlay.pinchScaleNow as number,
		rasterScale: () => overlay.pinchRasterScale as number,
		scroll: () => ({ left: scroller.scrollLeft, top: scroller.scrollTop }),
		hostStyles,
		handleResize,
		requestMeasure,
		cancelAnimationFrame,
	};
}

describe("InkOverlay pinch end with a coalesced move still pending", () => {
	it("the last sample replaces a pending zoom when it returns to the rendered scale", () => {
		const rig=makeRig(),centroid={x:100,y:80};
		rig.onPinch("start",1,centroid);
		rig.onPinch("move",2,centroid);
		rig.onPinch("move",1,centroid);
		rig.onPinch("end",1,centroid);
		expect(rig.scale()).toBe(1);
		expect(rig.pendingFrames()).toBe(0);
	});
	it("settles after returning to the starting scale", () => {
		const rig=makeRig(),centroid={x:100,y:80};
		rig.onPinch("start",1,centroid);
		rig.onPinch("move",2,centroid);rig.runNextFrame();
		rig.onPinch("move",1,centroid);rig.runNextFrame();
		rig.onPinch("end",1,centroid);
		expect(rig.scale()).toBe(1);
		expect(rig.handleResize).toHaveBeenCalledTimes(1);
		expect(rig.pendingFrames()).toBe(0);
	});
	it("lands the last painted scale, drops the unpainted move, and settles exactly once", () => {
		const rig = makeRig();
		const centroid = { x: 100, y: 80 };

		rig.onPinch("start", 1, centroid);
		rig.onPinch("move", 2, centroid);
		rig.runNextFrame();
		expect(rig.scale()).toBe(2);
		expect(rig.handleResize).not.toHaveBeenCalled();
		expect(rig.requestMeasure).not.toHaveBeenCalled();

		rig.onPinch("move", 3, centroid);
		expect(rig.pendingFrames()).toBe(1);
		rig.onPinch("end", 3, centroid);

		expect.soft(rig.scale(), "the lift committed the unpainted move").toBe(2);
		expect.soft(rig.rasterScale(), "the raster did not land the painted frame").toBe(2);
		expect.soft(rig.hostStyles.transform, "the compositor left the painted frame").toBe(
			"scale(2)"
		);
		expect.soft(rig.handleResize, "pinch end never settled/recomputed extent").toHaveBeenCalledTimes(1);
		expect(rig.requestMeasure).toHaveBeenCalledTimes(1);
		const start = { left: 12, top: 20 }, landed = 2;
		expect(rig.scroll().left, "the landing lost the gesture-start x anchor").toBeCloseTo(
			start.left + centroid.x - centroid.x / landed,
			7
		);
		expect(rig.scroll().top, "the landing lost the gesture-start y anchor").toBeCloseTo(
			start.top + centroid.y - centroid.y / landed,
			7
		);
		expect(rig.pendingFrames(), "a callback survived pinch end").toBe(0);
		expect(rig.cancelAnimationFrame).toHaveBeenCalledTimes(1);
	});

	it("control: an end with no move pending settles the applied frame once", () => {
		const rig = makeRig();
		const centroid = { x: 100, y: 80 };

		rig.onPinch("start", 1, centroid);
		rig.onPinch("move", 2, centroid);
		rig.runNextFrame();
		rig.onPinch("end", 2, centroid);

		expect(rig.scale()).toBe(2);
		expect(rig.rasterScale()).toBe(2);
		expect(rig.hostStyles.transform).toBe("scale(2)");
		expect(rig.handleResize).toHaveBeenCalledTimes(1);
		expect(rig.requestMeasure).toHaveBeenCalledTimes(1);
		expect(rig.pendingFrames()).toBe(0);
		expect(rig.cancelAnimationFrame).not.toHaveBeenCalled();
	});
});
