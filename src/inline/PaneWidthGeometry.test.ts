import { describe, expect, it } from "vitest";

(globalThis as { window?: unknown }).window = globalThis;

import { Camera } from "../camera/Camera";
import { InkOverlayPlugin } from "./InkOverlay";
import { bandFor, bandMargin } from "./ScrollBand";

type Fields = Record<string, unknown>;

function el(extra: Fields = {}): Fields {
	return {
		setCssStyles: () => undefined,
		remove: () => undefined,
		classList: { add: () => undefined, remove: () => undefined },
		style: { removeProperty: () => undefined },
		...extra,
	};
}

const FILE_LINE_WIDTH = 700;

interface PaneState {
	paneWidth: number;
	paneHeight: number;
	paneScreenLeft: number;
	scrollWidth: number;
	scrollLeft: number;
	scrollTop: number;
	scrollHeight: number;
	transform: number;
	readableLineLength: boolean;
}

interface Band {
	left: number;
	top: number;
	width: number;
	height: number;
}

interface Rig {
	pane: PaneState;
	setDpr(dpr: number): void;
	setFontPx(px: number): void;
	resize(): number;
	syncBand(): "none" | "moved" | "resized";
	syncCamera(): void;
	lock(locked: boolean): void;
	cssScale(): number;
	scale(): number;
	fontZoom(): number;
	cssWidth(): number;
	band(): Band | null;
	lastFontStr(): string;
	updateWouldResize(): boolean;
	lastSyncContentLeft(): number;
	lastSyncRectLeft(): number;
	contentLeft(): number;
	containerOffsetWidth(): number;
	paintedX(noteX: number): number;
	trueX(noteX: number): number;
}

function makeRig(initial: Partial<PaneState> = {}): Rig {
	const pane: PaneState = {
		paneWidth: 800,
		paneHeight: 600,
		paneScreenLeft: 300,
		scrollWidth: 800,
		scrollLeft: 0,
		scrollTop: 0,
		scrollHeight: 4000,
		transform: 1,
		readableLineLength: true,
		...initial,
	};

	const box = { left: 0, top: 0, width: 0, height: 0 };
	const px = (v: unknown): number => Number.parseFloat(String(v));

	const columnWidth = (): number =>
		pane.readableLineLength ? Math.min(pane.paneWidth, FILE_LINE_WIDTH) : pane.paneWidth;
	const contentLeft = (): number =>
		pane.paneScreenLeft + ((pane.paneWidth - columnWidth()) / 2) * pane.transform;

	const scrollerRect = () => ({
		left: pane.paneScreenLeft,
		top: 100,
		width: pane.paneWidth * pane.transform,
		height: pane.paneHeight * pane.transform,
	});

	const canvas = (): Fields => el({ width: 0, height: 0, getContext: () => null });
	const canvases = [canvas(), canvas(), canvas(), canvas(), canvas()];

	const container = el({
		getBoundingClientRect: () => {
			const s = scrollerRect();
			return {
				left: s.left + (box.left - pane.scrollLeft) * pane.transform,
				top: s.top + (box.top - pane.scrollTop) * pane.transform,
				width: box.width * pane.transform,
				height: box.height * pane.transform,
				right: s.left + (box.left - pane.scrollLeft + box.width) * pane.transform,
				bottom: s.top + (box.top - pane.scrollTop + box.height) * pane.transform,
			};
		},
		setCssStyles: (s: Record<string, string>) => {
			if (s.left !== undefined) box.left = px(s.left);
			if (s.top !== undefined) box.top = px(s.top);
			if (s.width !== undefined) box.width = px(s.width);
			if (s.height !== undefined) box.height = px(s.height);
		},
	});
	Object.defineProperties(container, {
		offsetWidth: { get: () => Math.round(box.width) },
		offsetHeight: { get: () => Math.round(box.height) },
	});

	const scrollDOM = el({
		getBoundingClientRect: () => scrollerRect(),
		addEventListener: () => undefined,
		removeEventListener: () => undefined,
	});
	Object.defineProperties(scrollDOM, {
		scrollLeft: { get: () => pane.scrollLeft },
		scrollTop: { get: () => pane.scrollTop },
		clientWidth: { get: () => pane.paneWidth },
		clientHeight: { get: () => pane.paneHeight },
		scrollWidth: { get: () => pane.scrollWidth },
		scrollHeight: { get: () => pane.scrollHeight },
	});

	const contentFont = { fontSize: "16px" };
	const win = {
		devicePixelRatio: 1,
		getComputedStyle: () => contentFont,
		cancelAnimationFrame: () => undefined,
		clearTimeout: () => undefined,
	};

	const dom = el({ ownerDocument: { defaultView: win }, parentElement: null });

	const o = Object.create(InkOverlayPlugin.prototype) as Fields;

	o.view = {
		dom,
		scrollDOM,
		contentDOM: el({
			children: [] as unknown[],
			getBoundingClientRect: () => ({
				left: contentLeft(),
				top: 100,
				width: columnWidth() * pane.transform,
				height: 3000,
				right: contentLeft() + columnWidth() * pane.transform,
				bottom: 3100,
			}),
		}),
		get scaleX() {
			return pane.transform;
		},
		get scaleY() {
			return pane.transform;
		},
		documentTop: 100,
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
	o.camera = new Camera();
	o.lastSyncRectLeft = 0;
	o.lastSyncRectTop = 0;
	o.lastSyncContentLeft = 0;
	o.lastSyncDocumentTop = 0;
	o.lastSyncScrollLeft = 0;
	o.lastSyncScrollTop = 0;

	o.frame = { locked: false, cancel: () => undefined };
	o.band = null;
	o.router = null;
	o.axisChecked = false;
	o.lastReach = null;
	o.indexDirty = true;
	o.lastPaintCam = null;
	o.damage = { addAll: () => undefined };
	o.builder = null;
	o.mode = "ink";
	o.selection = { clear: () => undefined, isEmpty: true };
	o.axisGuard = { restore: () => undefined, capture: () => undefined };
	o.penCursorEl = null;
	o.eraserEl = null;
	o.mobileTools = null;
	o.lastExtentInputs = null;
	o.spacer = null;
	o.spacerLeft = Number.NaN;
	o.spacerTop = Number.NaN;
	o.pinchScaleNow = 1;
	o.pinchRasterScale = 1;

	const proto = InkOverlayPlugin.prototype as unknown as {
		handleResize: () => void;
		syncBand: () => "none" | "moved" | "resized";
		syncCamera: () => void;
	};

	let repaints = 0;
	o.repaint = () => {
		repaints++;
		if (proto.syncBand.call(o) === "resized") {
			proto.handleResize.call(o);
			return;
		}
		proto.syncCamera.call(o);
	};
	o.scheduleRepaint = () => {
		repaints++;
	};

	return {
		pane,
		setDpr(dpr: number) {
			win.devicePixelRatio = dpr;
		},
		setFontPx(px: number) {
			contentFont.fontSize = `${px}px`;
		},
		resize() {
			repaints = 0;
			proto.handleResize.call(o);
			return repaints;
		},
		syncBand: () => proto.syncBand.call(o),
		syncCamera: () => proto.syncCamera.call(o),
		lock(locked: boolean) {
			(o.frame as { locked: boolean }).locked = locked;
		},
		cssScale: () => o.cssScale as number,
		scale: () => o.scale as number,
		fontZoom: () => o.fontZoom as number,
		cssWidth: () => o.cssWidth as number,
		band: () => o.band as Band | null,
		lastFontStr: () => o.lastFontStr as string,
		updateWouldResize: () => contentFont.fontSize !== (o.lastFontStr as string),
		lastSyncContentLeft: () => o.lastSyncContentLeft as number,
		lastSyncRectLeft: () => o.lastSyncRectLeft as number,
		contentLeft,
		containerOffsetWidth: () => container.offsetWidth as number,
		paintedX(noteX: number) {
			const cam = o.camera as Camera;
			const layout = cam.worldToScreen(noteX, 0).x;
			const rect = (
				container.getBoundingClientRect as () => { left: number }
			)();
			return rect.left + layout * (o.cssScale as number);
		},
		trueX(noteX: number) {
			return contentLeft() + noteX * (o.scale as number);
		},
	};
}

const DPRS = [1, 2, 2.625, 2.75, 3, 3.5];

describe("pane-width change: does cssScale move?", () => {
	it("is exactly 1 before and after, because both reads are of one element", () => {
		const r = makeRig();
		r.resize();
		expect(r.cssScale()).toBe(1);
		for (const w of [800, 799, 401, 393, 375, 320, 1201]) {
			r.pane.paneWidth = w;
			r.resize();
			expect(r.cssScale()).toBe(1);
			expect(r.scale()).toBe(1);
		}
	});

	it("survives a fractional device pixel ratio, which is the mobile case", () => {
		for (const dpr of DPRS) {
			const r = makeRig();
			r.setDpr(dpr);
			r.resize();
			expect(r.cssScale()).toBe(1);
			for (const w of [800, 393, 375, 320]) {
				r.pane.paneWidth = w;
				r.resize();
				expect(r.cssScale()).toBe(1);
				expect(r.paintedX(500)).toBeCloseTo(r.trueX(500), 9);
			}
		}
	});

	it("has no fractional width to be wrong about: syncBand writes integers", () => {
		for (const w of [393, 375, 801, 1207]) {
			for (const sw of [w, w + 1, w + 5000]) {
				const band = bandFor({
					scrollLeft: 0,
					scrollTop: 0,
					clientWidth: w,
					clientHeight: 601,
					scrollWidth: sw,
					scrollHeight: 4001,
				});
				expect(Number.isInteger(band.width)).toBe(true);
				expect(Number.isInteger(band.height)).toBe(true);
				expect(band.width).toBe(Math.round(band.width));
			}
		}
	});

	it("keeps cssScale equal to the transform, not to the width ratio", () => {
		const r = makeRig({ transform: 1.7115 });
		r.resize();
		expect(r.cssScale()).toBeCloseTo(1.7115, 10);
		r.pane.paneWidth = 393;
		r.resize();
		expect(r.cssScale()).toBeCloseTo(1.7115, 10);
	});

	it("never reaches effectiveScale's cmScaleX fallback on this path", () => {
		const r = makeRig();
		r.resize();
		for (const w of [0, 1, 2, 3]) {
			r.pane.paneWidth = w;
			r.resize();
			const off = r.containerOffsetWidth();
			expect(Number.isInteger(off)).toBe(true);
			expect(off === 0).toBe(w === 0);
			expect(r.cssScale()).toBe(1);
		}
	});
});

describe("pane-width change: is the paint fresh?", () => {
	it("re-derives the camera so painted x equals the reduced law", () => {
		const r = makeRig();
		r.resize();
		const before = r.paintedX(500);
		expect(before).toBeCloseTo(r.trueX(500), 9);

		r.pane.paneWidth = 393;
		r.resize();
		expect(r.contentLeft()).not.toBe(r.pane.paneScreenLeft + 50);
		expect(r.paintedX(500)).toBeCloseTo(r.trueX(500), 9);
		expect(Math.abs(r.paintedX(500) - before)).toBeGreaterThan(1);
	});

	it("DOES detach when the camera is denied its resync - the probe has teeth", () => {
		const r = makeRig();
		r.resize();
		const contentLeftBefore = r.contentLeft();
		const painted = r.paintedX(500);

		r.lock(true);
		r.pane.paneWidth = 393;
		r.resize();

		const moved = r.contentLeft() - contentLeftBefore;
		expect(moved).toBeCloseTo(-50, 9);
		expect(r.paintedX(500) - r.trueX(500)).toBeCloseTo(-moved, 6);
		expect(painted).toBeCloseTo(r.paintedX(500), 6);

		r.lock(false);
		r.resize();
		expect(r.paintedX(500)).toBeCloseTo(r.trueX(500), 9);
	});

	it("cannot take handleResize's unchanged early return on a width change", () => {
		const r = makeRig();
		r.resize();
		for (const w of [799, 798, 400, 399, 393, 1200]) {
			const prevCss = r.cssWidth();
			r.pane.paneWidth = w;
			const repaints = r.resize();
			expect(r.cssWidth()).not.toBe(prevCss);
			expect(repaints).toBeGreaterThan(0);
		}
	});

	it("re-syncs when the column re-centres at CONSTANT width (sidebar toggle, readable line length on)", () => {
		const r = makeRig({ paneWidth: 1400, paneScreenLeft: 300 });
		r.resize();
		expect(r.paintedX(500)).toBeCloseTo(r.trueX(500), 9);
		const contentLeftBefore = r.contentLeft();

		const prevCssWidth = r.cssWidth();
		r.pane.paneScreenLeft = 60;
		const repaints = r.resize();

		expect(r.cssWidth()).toBe(prevCssWidth);
		expect(Math.abs(r.contentLeft() - contentLeftBefore)).toBeCloseTo(240, 9);
		expect(repaints).toBeGreaterThan(0);
		expect(r.paintedX(500)).toBeCloseTo(r.trueX(500), 9);
	});

	it("settles the band before repaint runs, so no second resize recurses", () => {
		const r = makeRig();
		r.resize();
		r.pane.paneWidth = 393;
		r.resize();
		expect(r.syncBand()).toBe("none");
	});

	it("refreshes every cached geometry field the resize invalidates", () => {
		const r = makeRig();
		r.resize();
		const was = {
			band: { ...(r.band() as { width: number; left: number }) },
			cssWidth: r.cssWidth(),
			contentLeft: r.lastSyncContentLeft(),
			rectLeft: r.lastSyncRectLeft(),
		};
		r.pane.paneWidth = 393;
		r.pane.paneScreenLeft = 0;
		r.resize();
		expect((r.band() as { width: number }).width).not.toBe(was.band.width);
		expect(r.cssWidth()).not.toBe(was.cssWidth);
		expect(r.lastSyncContentLeft()).not.toBe(was.contentLeft);
		expect(r.lastSyncRectLeft()).not.toBe(was.rectLeft);
		expect(r.lastSyncContentLeft()).toBeCloseTo(r.contentLeft(), 9);
	});

	it("holds when the extent spacer has made the surface h-scrollable", () => {
		const r = makeRig();
		r.resize();
		r.pane.scrollWidth = 5000;
		r.pane.paneWidth = 393;
		r.resize();
		expect(bandMargin(r.pane.paneHeight)).toBeGreaterThan(0);
		expect((r.band() as { left: number }).left).toBeLessThan(0);
		expect(r.paintedX(500)).toBeCloseTo(r.trueX(500), 9);
	});
});

describe("pane-width change: the mobile asymmetry", () => {
	it("re-wraps the text column on a phone and does not on a wide desktop", () => {
		const wide = makeRig({ paneWidth: 1400 });
		const wideCol = Math.min(wide.pane.paneWidth, FILE_LINE_WIDTH);
		wide.pane.paneWidth = 1100;
		expect(Math.min(wide.pane.paneWidth, FILE_LINE_WIDTH)).toBe(wideCol);

		const phone = makeRig({ paneWidth: 393 });
		const phoneCol = Math.min(phone.pane.paneWidth, FILE_LINE_WIDTH);
		phone.pane.paneWidth = 320;
		expect(Math.min(phone.pane.paneWidth, FILE_LINE_WIDTH)).not.toBe(phoneCol);

		for (const r of [wide, phone]) {
			r.resize();
			expect(r.cssScale()).toBe(1);
			expect(r.paintedX(500)).toBeCloseTo(r.trueX(500), 9);
		}
	});
});

describe("syncCamera and the editor font size", () => {
	it("refreshes the font zoom, so `scale` is right without a handleResize", () => {
		const r = makeRig({ paneWidth: 1400 });
		r.resize();
		expect(r.fontZoom()).toBe(1);
		const mounted = r.scale();

		r.setFontPx(20);
		r.syncCamera();

		expect(r.fontZoom()).toBeCloseTo(20 / 16, 12);
		expect(r.scale()).toBeCloseTo(r.cssScale() * (20 / 16), 12);
		expect(r.scale()).not.toBe(mounted);
	});

	it("leaves the reference font alone, so persisted coordinates keep meaning", () => {
		const r = makeRig({ paneWidth: 1400 });
		r.resize();
		r.setFontPx(20);
		r.syncCamera();
		r.setFontPx(24);
		r.syncCamera();
		expect(r.fontZoom()).toBeCloseTo(24 / 16, 12);
	});

	it("does not disarm update()'s own handleResize trigger", () => {
		const r = makeRig({ paneWidth: 1400 });
		r.resize();
		expect(r.updateWouldResize()).toBe(false);

		r.setFontPx(20);
		r.syncCamera();

		expect(r.fontZoom()).toBeCloseTo(20 / 16, 12);
		expect(r.lastFontStr()).toBe("16px");
		expect(r.updateWouldResize()).toBe(true);

		r.resize();
		expect(r.updateWouldResize()).toBe(false);
		expect(r.fontZoom()).toBeCloseTo(20 / 16, 12);
	});

	it("costs one string compare when the font did not change", () => {
		const r = makeRig({ paneWidth: 1400 });
		r.resize();
		r.setFontPx(20);
		r.syncCamera();
		const after = r.scale();
		r.syncCamera();
		r.syncCamera();
		expect(r.scale()).toBe(after);
	});
});
