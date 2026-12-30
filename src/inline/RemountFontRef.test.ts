import { describe, expect, it } from "vitest";

(globalThis as { window?: unknown }).window = globalThis;

import { InkOverlayPlugin } from "./InkOverlay";
import { WheelZoomRun } from "./WheelZoom";

type Fields = Record<string, unknown>;

function styleFor(host: { fontSize: string }): { fontSize: string } {
	return {
		get fontSize() {
			return host.fontSize;
		},
	};
}

function el(extra: Fields = {}): Fields {
	return {
		setCssStyles: () => undefined,
		remove: () => undefined,
		classList: { add: () => undefined, remove: () => undefined },
		style: { removeProperty: () => undefined },
		...extra,
	};
}

interface Rig {
	resize(fontPx: number): void;
	resizeRaw(raw: string): void;
	unmount(): void;
	remount(): void;
	scale(): number;
	fontZoom(): number;
	refFontPx(): number;
	contentStyleCached(): boolean;
}

function makeRig(): Rig {
	const o = Object.create(InkOverlayPlugin.prototype) as Fields;

	const contentHost = { fontSize: "16px" };

	const canvas = (): Fields =>
		el({ width: 0, height: 0, getContext: () => null });
	const canvases = [canvas(), canvas(), canvas(), canvas(), canvas()];

	const container = el({
		getBoundingClientRect: () => ({
			left: 0,
			top: 0,
			width: 800,
			height: 600,
			right: 800,
			bottom: 600,
		}),
		offsetWidth: 800,
		offsetHeight: 600,
	});

	const scrollDOM = el({
		scrollLeft: 0,
		scrollTop: 0,
		clientWidth: 800,
		clientHeight: 600,
		scrollWidth: 800,
		scrollHeight: 600,
		addEventListener: () => undefined,
		removeEventListener: () => undefined,
	});

	const win = {
		devicePixelRatio: 1,
		getComputedStyle: () => styleFor(contentHost),
		cancelAnimationFrame: () => undefined,
		clearTimeout: () => undefined,
	};

	const dom = el({ ownerDocument: { defaultView: win }, parentElement: null });

	o.view = {
		state: { field: () => undefined },
		dom,
		scrollDOM,
		contentDOM: el({
			children: [] as unknown[],
			getBoundingClientRect: () => ({
				left: 0,
				top: 0,
				width: 0,
				height: 0,
				right: 0,
				bottom: 0,
			}),
		}),
		scaleX: 1,
		scaleY: 1,
		documentTop: 0,
	};

	o.container = container;
	o.committedCanvas = canvases[0];
	o.wetCanvas = canvases[1];
	o.tailCanvas = canvases[2];
	o.highlightCanvas = canvases[3];
	o.highlightWetCanvas = canvases[4];
	o.committedCtx = { setTransform: () => undefined };
	o.highlightCtx = { setTransform: () => undefined };
	const renderer = { applyDpr: () => undefined, clear: () => undefined };
	o.wet = renderer;
	o.highlightWet = renderer;
	o.tail = {
		applyDpr: () => undefined, clearAll: () => undefined,
		configureInlineBacking: () => undefined,
		placeInline: () => undefined,
		restoreFullSurface: () => undefined,
		prepareLive: () => undefined,
	};

	o.contentStyle = null;
	o.refFontPx = 0;
	o.lastFontStr = "";
	o.cssScale = 1;
	o.fontZoom = 1;
	o.scale = 1;
	o.dpr = 1;
	o.cssWidth = 0;
	o.cssHeight = 0;

	o.frame = { locked: false, cancel: () => undefined };
	o.wheelZoomRun = new WheelZoomRun();
	o.paperKindWatch = [];
	o.paperKindFrame = null;
	o.band = null;
	o.router = null;
	o.axisChecked = false;
	o.lastReach = null;
	o.indexDirty = true;
	o.lastPaintCam = null;
	o.damage = { addAll: () => undefined };
	o.builder = null;
	o.mode = "ink";
	o.erased = [];
	o.erasePieces = new Set<string>();
	o.eraseFrom = [];
	o.eraseWhole = false;
	o.lassoPts = [];
	o.lassoActive = false;
	o.dragFrom = null;
	o.dragTotal = null;
	o.spaceLineY = null;
	o.spaceIds = [];
	o.spaceBounds = null;
	o.spaceClient = null;
	o.spaceTotalDy = 0;
	o.panLast = null;
	o.selection = { clear: () => undefined, isEmpty: true };
	o.selectionDeleteKeys = { reset: () => undefined };
	o.axisGuard = { restore: () => undefined, capture: () => undefined };
	o.penCursorEl = null;
	o.eraserEl = null;
	o.mobileTools = null;
	o.resizeObserver = null;
	o.scrollFn = null;
	o.wheelFn = null;
	o.mediaQuery = null;
	o.mediaFn = null;
	o.offInkChanged = null;
	o.lastExtentInputs = null;
	o.spacer = null;
	o.spacerLeft = Number.NaN;
	o.spacerTop = Number.NaN;
	o.metadataObserver = null;
	o.metadataFrame = null;
	o.pageClassHost = null;
	o.hoverWatchdog = null;
	o.frameTicking = false;
	o.pinchRaf = 0;
	o.pinchPending = null;
	o.pinchScaleNow = 1;
	o.pinchRasterScale = 1;
	o.pinchRefScale = null;
	o.pinchAnchor = null;
	o.pinchScrollAt = 0;
	o.scrollPositionPatched = false;
	o.hostPositionPatched = false;
	o.chromeHostPatched = null;

	o.repaint = () => undefined;
	o.scheduleRepaint = () => undefined;

	const proto = InkOverlayPlugin.prototype as unknown as {
		handleResize: () => void;
		unmount: () => void;
	};

	return {
		resize(fontPx: number) {
			contentHost.fontSize = `${fontPx}px`;
			proto.handleResize.call(o);
		},
		resizeRaw(raw: string) {
			contentHost.fontSize = raw;
			proto.handleResize.call(o);
		},
		unmount() {
			proto.unmount.call(o);
		},
		remount() {
			o.container = container;
		},
		scale: () => o.scale as number,
		fontZoom: () => o.fontZoom as number,
		refFontPx: () => o.refFontPx as number,
		contentStyleCached: () => o.contentStyle !== null,
	};
}

describe("fontZoom reference across an unmount/remount of the same instance", () => {
	it("a first mount latches the reference and leaves fontZoom at 1", () => {
		const rig = makeRig();
		rig.resize(16);
		expect(rig.refFontPx()).toBe(16);
		expect(rig.fontZoom()).toBe(1);
	});

	it("a live font change scales ink with the text - the feature, working", () => {
		const rig = makeRig();
		rig.resize(16);
		rig.resize(20);
		expect(rig.fontZoom()).toBeCloseTo(1.25, 10);
	});

	it("unmount() clears neither refFontPx nor contentStyle", () => {
		const rig = makeRig();
		rig.resize(16);
		expect(rig.refFontPx()).toBe(16);
		expect(rig.contentStyleCached()).toBe(true);

		rig.unmount();

		expect(rig.refFontPx()).toBe(16);
		expect(rig.contentStyleCached()).toBe(true);
	});

	it.fails("a remount under a different font produces the same scale as a fresh mount", () => {
		const fresh = makeRig();
		fresh.resize(20);

		const reused = makeRig();
		reused.resize(16);
		reused.unmount();
		reused.remount();
		reused.resize(20);

		expect(reused.scale()).toBe(fresh.scale());
	});

	it("documents the size of the drift the .fails test above pins", () => {
		const fresh = makeRig();
		fresh.resize(20);

		const reused = makeRig();
		reused.resize(16);
		reused.unmount();
		reused.remount();
		reused.resize(20);

		expect(fresh.fontZoom()).toBe(1);
		expect(fresh.scale()).toBe(1);
		expect(reused.refFontPx()).toBe(16);
		expect(reused.fontZoom()).toBeCloseTo(1.25, 10);
		expect(reused.scale()).toBeCloseTo(1.25, 10);
	});
});

describe("contentStyle cached against a detached contentDOM", () => {
	it("a detached read collapses fontZoom to 1 and discards a live zoom", () => {
		const rig = makeRig();
		rig.resize(16);
		rig.resize(20);
		expect(rig.fontZoom()).toBeCloseTo(1.25, 10);

		rig.resizeRaw("");
		expect(rig.fontZoom()).toBe(1);
		expect(rig.scale()).toBe(1);

		rig.resize(20);
		expect(rig.fontZoom()).toBeCloseTo(1.25, 10);
	});

	it("a detached FIRST read does not poison the reference", () => {
		const rig = makeRig();
		rig.resizeRaw("");
		expect(rig.refFontPx()).toBe(0);
		expect(rig.contentStyleCached()).toBe(true);

		rig.resize(18);
		expect(rig.refFontPx()).toBe(18);
		expect(rig.fontZoom()).toBe(1);
	});
});
