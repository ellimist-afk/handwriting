import { describe, expect, it, vi } from "vitest";

(globalThis as { window?: unknown }).window = globalThis;

import { InkOverlayPlugin } from "./InkOverlay";
import { BESIDE_100, MIN_PINCH_SCALE } from "./PinchScale";

type Phase = "start" | "move" | "end";
type Fields = Record<string, unknown>;
type Methods = { pinch(phase: Phase, ratio: number, at: { x: number; y: number }): void; rebasePinch(): void; endZoomGestureInFlight(): void; applyPinchScale(next: number, settle: boolean): void; commitCameraScale(...a: unknown[]): boolean };

function makeRig(start: number, canvas = true) {
	let id = 1;
	const frames = new Map<number, FrameRequestCallback>(), styles: Record<string, string> = {};
	const win = { requestAnimationFrame: (run: FrameRequestCallback): number => { frames.set(id, run); return id++; }, cancelAnimationFrame: (n: number): void => { frames.delete(n); }, setTimeout: vi.fn((): number => 0), clearTimeout: vi.fn() };
	const host = {
		clientWidth: 640, clientHeight: 480, ownerDocument: { defaultView: win }, getBoundingClientRect: () => ({ left: 0, top: 0 }),
		style: { getPropertyValue: (n: string): string => styles[n] ?? "", setProperty: (n: string, v: string): void => { styles[n] = v; }, removeProperty: (n: string): void => { delete styles[n]; } },
		setCssStyles: (s: Record<string, string>): void => { Object.assign(styles, s); },
	};
	const scroller = { scrollLeft: 0, scrollTop: 0, scrollWidth: 64000, scrollHeight: 48000, getBoundingClientRect: () => ({ left: 0, top: 0, width: 640, height: 480 }) };
	const o = Object.create(InkOverlayPlugin.prototype) as Fields, methods = InkOverlayPlugin.prototype as unknown as Methods;
	Object.assign(o, {
		view: { dom: host, scrollDOM: scroller, contentDOM: { getBoundingClientRect: () => ({ left: 0, top: 0 }), children: [] }, posAtCoords: () => null, requestMeasure: vi.fn(), measure: vi.fn() },
		container: { setCssStyles: vi.fn() }, frame: { locked: false }, builder: null, mode: "ink", canvasMode: canvas, noteZoomOn: () => true, cssScale: start, fontZoom: 1, scale: start, pinchScaleNow: start, zoomFloor: MIN_PINCH_SCALE,
		pinchRasterScale: start, pinchRefScale: null, pinchStartPan: { x: 0, y: 0 }, pinchBand: { history: [], lastPan: { x: 0, y: 0 } }, pinchAnchor: null, pinchPending: null, pinchGive: null, pinchRaf: 0,
		pinchScrollAt: 0, pinchHiddenCanvases: new Map(), viewportGeneration: 0, retiring: false, panAnchorHold: null, scrollExpansion: null, viewportLayout: { width: 640, height: 480, baseTransform: "none" },
		getNoteViewportState: () => ({ zoom: o.pinchScaleNow, busy: false, fitAvailable: true }), prepareViewportLayout: () => true, filePath: () => "note.md", panX: () => 0, panY: () => 0,
		applyViewportBox: (k: number) => host.setCssStyles({ transform: `scale(${k})` }), setViewportScroll: (l: number, t: number) => { scroller.scrollLeft = l; scroller.scrollTop = t; }, syncBand: () => "none", firstSettleConsumer: () => false,
	});
	for (const name of ["restorePinchLayers", "retirePanSettle", "releaseMeasures", "clearViewportPan", "updatePaperSpacing", "refreshPenCursor", "updateExtent", "reanchorPan", "scheduleRepaint", "handleResize", "syncRegularPage"]) o[name] = vi.fn();
	const committed: number[] = [];
	o.commitCameraScale = (...a: unknown[]): boolean => {
		committed.push(a[0] as number);
		if (canvas) return methods.commitCameraScale.apply(o, a);
		o.pinchScaleNow = a[0];
		return true;
	};
	const painted: number[] = [];
	o.applyPinchScale = (next: number, settle: boolean): void => { if (!settle) painted.push(next); methods.applyPinchScale.call(o, next, settle); };
	let at = { x: 320, y: 240 };
	const pinch = (phase: Phase, ratio: number): void => methods.pinch.call(o, phase, ratio, at);
	return {
		committed, painted, held: (): number[] => [o.pinchPaintedX as number, o.pinchPaintedY as number], scale: (): number => o.pinchScaleNow as number, easing: (): boolean => o.pinchGive !== null,
		start: (): void => pinch("start", 1), end: (): void => pinch("end", 1), unpainted: (ratio: number): void => pinch("move", ratio),
		move: (ratio: number, down = 0): number => { at = { x: at.x, y: at.y + down }; pinch("move", ratio); for (const [n, run] of [...frames]) { frames.delete(n); run(0); } return o.pinchScaleNow as number; },
		hold: (): void => methods.rebasePinch.call(o),
		switched: (): void => methods.endZoomGestureInFlight.call(o),
		scrolls: (left: number, top: number): void => {
			const no = { left: 0, top: 0, paneWidth: 640, paneHeight: 480, gutterScreen: 0, width: 640, pageWidth: 640, height: 480, external: 1, x: false, naturalLeft: null, y: false, naturalTop: null, centre: 0 };
			(o.pinchAnchor as { constraint: Fields }).constraint.geometry = { ...no, scrollLeft: scroller.scrollLeft, scrollTop: scroller.scrollTop };
			scroller.scrollLeft += left;
			scroller.scrollTop += top;
		},
	};
}

const INSIDE = 1 + BESIDE_100 * 0.92;

describe("two fingers through 100 percent", () => {
	it.each([[0.6, 1], [1.5, -1]])("from %s the page goes with the fingers frame for frame, also over 100 percent", (from, way) => {
		const r = makeRig(from);
		r.start();
		r.move((1 - way * 0.03) / from);
		for (let i = -60; i <= 60; i++) {
			const ratio = (1 + way * i * 0.0005) / from;
			expect(r.move(ratio), `frame ${i}`).toBe(i === 0 ? 1 : from * ratio);
		}
		r.end();
		expect([r.scale(), r.easing()], "let go at 3 percent past it").toEqual([1, false]);
	});

	it.each([[1.0015, 1], [0.9985, 1], [INSIDE, 1], [1, 1], [1.02, 1], [0.975, 1], [1.04, 1.04], [0.95, 0.95]])("lifted at %s it rests at %s, by one frame more at that zoom", (at, rest) => {
		const r = makeRig(0.6);
		r.start();
		r.move(1.5);
		expect(r.move(at / 0.6)).toBeCloseTo(at, 12);
		const frames = r.painted.length;
		r.end();
		expect(r.scale()).toBeCloseTo(rest, 12);
		expect([r.easing(), r.committed]).toEqual([false, [r.scale()]]);
		expect(r.painted.slice(frames), "the frames of the lift").toEqual(Math.abs(at - rest) < 1e-9 ? [] : [r.scale()]);
		expect(r.held(), "for the finger point that was painted").toEqual([320, 240]);
	});

	it("lifted beside 100 before a frame was painted, it lands on it too", () => {
		for (const asked of [1.0015, 0.9985]) {
			const r = makeRig(0.6);
			r.start();
			r.unpainted(asked / 0.6);
			r.end();
			expect([r.scale(), r.easing()], `${asked}`).toEqual([1, false]);
		}
	});

	it("what the page scrolled under the fingers after the last frame stays: the frame of the lift holds the note where it stands", () => {
		const r = makeRig(0.6);
		r.start();
		const k = r.move(0.9985 / 0.6);
		r.scrolls(3, 5);
		r.end();
		expect(r.scale()).toBe(1);
		expect(r.held()).toEqual([expect.closeTo(320 - 3 * k, 9), expect.closeTo(240 - 5 * k, 9)]);
	});
});

describe("two fingers by the zoom they began at", () => {
	it.each([0.25, 0.6, 1, 1.00151, 1.5])("a slow start from %s: the page goes with the fingers from the first frame on", (from) => {
		const r = makeRig(from);
		r.start();
		for (let i = 1; i <= 100; i++) expect(r.move(1 + i * 0.0003), `frame ${i}`).toBe(from * (1 + i * 0.0003));
		r.end();
		expect(r.scale()).toBeCloseTo(from * 1.03, 12);
	});

	it.each([[1, true], [1, false], [1.00151, true], [1.00151, false], [0.6, true], [1.5, true], [0.25, true]])("scrolling at %s, Infinite canvas %s, with the spread wandering by 0.3 percent: the page shows it, and nothing is committed but the scroll", (from, canvas) => {
		const r = makeRig(from, canvas);
		r.start();
		for (let i = 1; i <= 40; i++) expect(r.move(1 + 0.003 * Math.sin(i), 5)).toBe(from === 1 && !canvas ? 1 : from * (1 + 0.003 * Math.sin(i)));
		r.end();
		expect([r.scale(), r.easing(), r.committed]).toEqual([from, false, [from]]);
	});

	it("out and back: past its start the page goes with the fingers, and an end too near to it is on it", () => {
		const r = makeRig(0.6);
		r.start();
		r.move(1.3);
		for (const ratio of [1.01, 1.004, 0.998, 0.99, 1.005]) expect(r.move(ratio)).toBe(0.6 * ratio);
		r.end();
		expect([r.scale(), r.easing(), r.committed]).toEqual([0.6, false, [0.6]]);
	});

	it.each([[true, 1.0015, 1], [true, 0.9985, 1], [false, 1.0015, 1], [false, 0.9985, 1]])("begun at exactly 100 percent, Infinite canvas %s, gone out and lifted at %s: it rests at %s", (canvas, at, rest) => {
		const r = makeRig(1, canvas);
		r.start();
		const zoom = (k: number): number => r.move(canvas ? k : 1.08 * k);
		expect(zoom(1.3)).toBeCloseTo(1.3, 12);
		expect(zoom(at)).toBeCloseTo(at, 12);
		r.end();
		expect([r.scale(), r.easing(), r.committed]).toEqual([rest, false, [rest]]);
	});

	it("a start past the cap, as one that takes over the way back to it: the lift goes to the cap", () => {
		const r = makeRig(8.05);
		r.start();
		expect(r.move(1.001, 4)).toBe(8.05 * 1.001);
		r.end();
		expect([r.easing(), r.committed]).toEqual([true, []]);
	});
});

describe("an end the fingers did not make", () => {
	it.each([["ten seconds", "hold"], ["a canvas switch", "switched"]] as const)("%s with the page painted beside 100 percent: it rests on 100", (_, by) => {
		const r = makeRig(0.6);
		r.start();
		r.move(1.5);
		r.move(1.0015 / 0.6);
		r[by]();
		expect([r.scale(), r.easing(), r.committed]).toEqual([1, false, [1]]);
		if (by === "switched") return;
		expect(r.move(1.0015 / 0.6)).toBe(1);
		expect(r.move(1.5 * 1.0015 / 0.6)).toBeCloseTo(1.5, 12);
	});
});

describe("a note an older build left at 100.151 percent", () => {
	const KEPT = 1.00151;
	it("two fingers that come down and lift commit nothing", () => {
		const r = makeRig(KEPT);
		r.start();
		r.end();
		expect([r.scale(), r.easing(), r.committed]).toEqual([KEPT, false, []]);
	});

	it.each([["ten seconds", "hold"], ["a canvas switch", "switched"]] as const)("two fingers that only scroll it leave its zoom, also over %s", (_, by) => {
		const r = makeRig(KEPT);
		r.start();
		for (let i = 1; i < 6; i++) r.move(1 + 0.003 * Math.sin(i), 6);
		r[by]();
		expect([r.scale(), r.easing()]).toEqual([KEPT, false]);
		if (by === "hold") for (let i = 1; i < 6; i++) r.move(1 + 0.003 * Math.sin(i), 6);
		r.end();
		expect([r.scale(), r.easing(), [...new Set(r.committed)]]).toEqual([KEPT, false, [KEPT]]);
	});

	it("a zoom clear of it ends it, one that comes back to it does not", () => {
		for (const [ratio, landed] of [[1.013, KEPT * 1.013], [0.98, KEPT * 0.98]] as const) {
			const r = makeRig(KEPT);
			r.start();
			r.move(ratio);
			r.end();
			expect(r.scale(), `by ${ratio}`).toBeCloseTo(landed, 12);
		}
		const r = makeRig(KEPT);
		r.start();
		r.move(1.1);
		r.move(1.002);
		r.end();
		expect(r.scale(), "out, and back by where it began").toBe(KEPT);
	});
});
