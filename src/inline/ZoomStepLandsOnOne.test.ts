import { describe, expect, it, vi } from "vitest";

(globalThis as { window?: unknown }).window = globalThis;

import { InkOverlayPlugin } from "./InkOverlay";
import { MIN_PINCH_SCALE } from "./PinchScale";

type Fields = Record<string, unknown>;

interface OverlayMethods {
	zoomNoteBy(factor: number): boolean;
	commitCameraScale(next: number, scroll?: { left: number; top: number }): boolean;
}

function makeRig(start: number) {
	const win = { requestAnimationFrame: vi.fn((): number => 1), cancelAnimationFrame: vi.fn(), setTimeout: vi.fn((): number => 0), clearTimeout: vi.fn() };
	const hostStyles: Record<string, string> = {};
	const host = {
		clientWidth: 640, clientHeight: 480,
		ownerDocument: { defaultView: win },
		getBoundingClientRect: () => ({ left: 0, top: 0 }),
		style: {
			getPropertyValue(name: string): string { return hostStyles[name] ?? ""; },
			setProperty(name: string, value: string): void { hostStyles[name] = value; },
			removeProperty(name: string): void { delete hostStyles[name]; },
		},
		setCssStyles(styles: Record<string, string>): void { Object.assign(hostStyles, styles); },
	};
	const scroller = { scrollLeft: 0, scrollTop: 0, scrollWidth: 64000, scrollHeight: 48000, getBoundingClientRect: () => ({ left: 0, top: 0, width: 640, height: 480 }) };

	const overlay = Object.create(InkOverlayPlugin.prototype) as Fields;
	overlay.view = { dom: host, scrollDOM: scroller, contentDOM: { getBoundingClientRect: () => ({ left: 0, top: 0 }), children: [] as unknown[] }, posAtCoords: () => null, requestMeasure: vi.fn(), measure: vi.fn() };
	overlay.container = { setCssStyles: vi.fn() };
	overlay.frame = { locked: false };
	overlay.canvasMode = true;
	overlay.cssScale = start; overlay.fontZoom = 1; overlay.scale = start;
	overlay.pinchScaleNow = start;
	overlay.zoomFloor = MIN_PINCH_SCALE;
	overlay.pinchRasterScale = start;
	overlay.pinchRefScale = null;
	overlay.pinchStartPan = { x: 0, y: 0 };
	overlay.pinchBand = { history: [] as number[], lastPan: { x: 0, y: 0 } };
	overlay.pinchAnchor = null;
	overlay.pinchPending = null;
	overlay.pinchRaf = 0;
	overlay.pinchScrollAt = 0;
	overlay.pinchHiddenCanvases = new Map();
	overlay.viewportGeneration = 0;
	overlay.retiring = false;
	overlay.panAnchorHold = null;
	overlay.scrollExpansion = null;
	overlay.getNoteViewportState = () => ({ zoom: overlay.pinchScaleNow, busy: false, fitAvailable: true });
	overlay.prepareViewportLayout = () => true;
	overlay.viewportLayout = { width: 640, height: 480, baseTransform: "none" };
	overlay.filePath = () => "note.md";
	overlay.panX = () => 0;
	overlay.panY = () => 0;
	for (const name of ["restorePinchLayers", "retirePanSettle", "releaseMeasures", "clearViewportPan", "updatePaperSpacing", "refreshPenCursor", "updateExtent", "reanchorPan", "scheduleRepaint", "handleResize"]) overlay[name] = vi.fn();
	overlay.applyViewportBox = (next: number) => host.setCssStyles({ transform: `scale(${next})`, transformOrigin: "0 0" });
	overlay.setViewportScroll = (left: number, top: number) => { scroller.scrollLeft = left; scroller.scrollTop = top; };
	overlay.syncBand = () => "none";
	overlay.firstSettleConsumer = () => false;

	const methods = InkOverlayPlugin.prototype as unknown as OverlayMethods;
	return {
		scale: (): number => overlay.pinchScaleNow as number,
		commit: (next: number): boolean => methods.commitCameraScale.call(overlay, next, { left: 0, top: 0 }),
		stepTo: (target: number): boolean => methods.zoomNoteBy.call(overlay, target / (overlay.pinchScaleNow as number)),
	};
}

describe("a zoom bar step to 100 percent lands on exactly 100 percent", () => {
	it("from 81.01557 percent, the plus step to 100 percent commits exactly 1", () => {
		const OFF_GRID = 0.8101557;
		expect(OFF_GRID * (1 / OFF_GRID), "premise: this zoom times its inverse misses 1").not.toBe(1);
		const rig = makeRig(1);
		expect(rig.commit(OFF_GRID), "premise: the off-grid zoom commits").toBe(true);
		expect(rig.scale()).toBe(OFF_GRID);
		expect(rig.stepTo(1)).toBe(true);
		expect(rig.scale(), "the step landed one float step off 100 percent").toBe(1);
	});

	it.each([[0.8, 0.9881], [0.8, 0.9985], [1.25, 1.00151], [1.25, 1.0119], [1.00151, 1.00151]])("a step from %s that would land on %s commits exactly 1", (from, to) => {
		const rig = makeRig(1);
		expect(rig.commit(from), "premise: the zoom before commits").toBe(true);
		expect(rig.stepTo(to)).toBe(true);
		expect(rig.scale()).toBe(1);
	});

	it.each([[0.323, 0.32768], [0.164, 0.16777216], [0.13, 0.134217728], [0.1045, 0.1]])("a step from %s to %s, too near for the editor to take the new scale, is none", (from, to) => {
		const rig = makeRig(1);
		expect(rig.commit(from), "premise: the zoom before commits").toBe(true);
		expect(rig.stepTo(to)).toBe(true);
		expect(rig.scale()).toBe(from);
	});

	it("a step from 1.012 to 100 percent is never too near", () => {
		const rig = makeRig(1);
		expect(rig.commit(1.012)).toBe(true);
		expect(rig.stepTo(1)).toBe(true);
		expect(rig.scale()).toBe(1);
	});

	it.each([0.9875, 1.0125])("control: a step to %s stays there", (to) => {
		const rig = makeRig(1);
		expect(rig.commit(0.8)).toBe(true);
		expect(rig.stepTo(to)).toBe(true);
		expect(rig.scale()).toBeCloseTo(to, 12);
	});

	it("control: a step to a zoom other than 100 percent commits the product as before", () => {
		const rig = makeRig(1);
		expect(rig.commit(0.8101557)).toBe(true);
		expect(rig.stepTo(1.25)).toBe(true);
		expect(rig.scale()).toBe(0.8101557 * (1.25 / 0.8101557));
		expect(Math.abs(rig.scale() - 1.25)).toBeLessThan(1e-9);
	});
});
