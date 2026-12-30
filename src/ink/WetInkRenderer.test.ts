import { afterEach, describe, expect, it } from "vitest";
import { WetInkRenderer } from "./WetInkRenderer";
import { flattenStrokeShaped, setInkShaping } from "./InkShape";
import type { CameraState } from "../camera/coordinates";
import { DEFAULT_PEN, HIGHLIGHTER_PEN, widthForPressure } from "./PenStyle";
import type { InkPoint } from "./Stroke";

type Rect = [number, number, number, number];

function fakeCanvas(): { canvas: HTMLCanvasElement; clears: Rect[] } {
	const clears: Rect[] = [];
	const ctx = new Proxy(
		{},
		{
			get(_t, prop) {
				if (prop === "clearRect") return (...a: Rect) => void clears.push(a);
				if (prop === "getContextAttributes") return () => ({ desynchronized: false });
				if (prop === "setTransform") return () => undefined;
				return () => undefined;
			},
			set() {
				return true;
			},
		}
	);
	const canvas = { getContext: () => ctx } as unknown as HTMLCanvasElement;
	return { canvas, clears };
}

const cam: CameraState = { x: 100, y: 200, zoom: 2 };
const style = DEFAULT_PEN;

function pathCanvas() {
	interface Box { x0: number; y0: number; x1: number; y1: number }
	const paints: Box[] = [];
	const clears: Rect[] = [];
	const calls: Array<readonly unknown[]> = [];
	let path: Box | undefined;
	let throwOnPaint = false;
	let transform = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
	let clip: Box | undefined;
	const states: Array<{ transform: typeof transform; clip: Box | undefined }> = [];
	const include = (x: number, y: number) => {
		path = path
			? { x0: Math.min(path.x0, x), y0: Math.min(path.y0, y), x1: Math.max(path.x1, x), y1: Math.max(path.y1, y) }
			: { x0: x, y0: y, x1: x, y1: y };
	};
	const paint = (padding: number) => {
		if (throwOnPaint) throw new Error("paint refused");
		if (path) paints.push({ x0: path.x0 - padding, y0: path.y0 - padding, x1: path.x1 + padding, y1: path.y1 + padding });
	};
	const ctx = {
		get canvas() { return canvas; },
		fillStyle: "", strokeStyle: "", lineWidth: 1, lineCap: "butt", lineJoin: "miter",
		beginPath() { calls.push(["beginPath"]); path = undefined; },
		moveTo(x: number, y: number) { calls.push(["moveTo", x, y]); include(x, y); },
		lineTo(x: number, y: number) { calls.push(["lineTo", x, y]); include(x, y); },
		rect(x: number, y: number, width: number, height: number) {
			calls.push(["rect", x, y, width, height]); include(x, y); include(x + width, y + height);
		},
		clip() {
			calls.push(["clip"]);
			if (path) clip = clip
				? { x0: Math.max(clip.x0, path.x0), y0: Math.max(clip.y0, path.y0), x1: Math.min(clip.x1, path.x1), y1: Math.min(clip.y1, path.y1) }
				: { ...path };
		},
		quadraticCurveTo(cx: number, cy: number, x: number, y: number) {
			calls.push(["quadraticCurveTo", cx, cy, x, y]); include(cx, cy); include(x, y);
		},
		arc(x: number, y: number, r: number, a0: number, a1: number, anticlockwise?: boolean) {
			calls.push(["arc", x, y, r, a0, a1, anticlockwise]);
			const tau = Math.PI * 2;
			const mod = (a: number) => ((a % tau) + tau) % tau;
			const delta = anticlockwise ? a0 - a1 : a1 - a0;
			const sweep = Math.abs(delta) >= tau ? tau : mod(delta);
			include(x + r * Math.cos(a0), y + r * Math.sin(a0));
			include(x + r * Math.cos(a1), y + r * Math.sin(a1));
			for (const angle of [0, Math.PI / 2, Math.PI, 3 * Math.PI / 2]) {
				if (mod(anticlockwise ? a0 - angle : angle - a0) <= sweep + 1e-12) {
					include(x + r * Math.cos(angle), y + r * Math.sin(angle));
				}
			}
		},
		closePath() { calls.push(["closePath"]); },
		fill() { calls.push(["fill"]); paint(0); },
		stroke() { calls.push(["stroke"]); paint(this.lineWidth / 2); },
		clearRect(...rect: Rect) { calls.push(["clearRect", ...rect]); clears.push(rect); },
		setTransform(a: number, b: number, c: number, d: number, e: number, f: number) {
			calls.push(["setTransform", a, b, c, d, e, f]); transform = { a, b, c, d, e, f };
		},
		getTransform() { return { ...transform }; },
		save() { calls.push(["save"]); states.push({ transform: { ...transform }, clip: clip && { ...clip } }); },
		restore() {
			calls.push(["restore"]);
			const state = states.pop();
			if (state) { transform = state.transform; clip = state.clip; }
		},
		drawImage(_image: unknown, x: number, y: number) { calls.push(["drawImage", x, y]); },
		getContextAttributes() { return { desynchronized: false }; },
	};
	const canvas = { width: 120000, height: 120000, getContext: () => ctx } as unknown as HTMLCanvasElement;
	const wet = new WetInkRenderer(canvas, false);
	wet.beforeWrite = () => { calls.push(["beforeWrite"]); };
	return { wet, ctx, paints, clears, calls, get clip() { return clip; }, refusePaint() { throwOnPaint = true; } };
}

describe("WetInkRenderer bounded draw entry points", () => {
	afterEach(() => setInkShaping(true));
	const camera: CameraState = { x: 1000, y: -2000, zoom: 1 };
	const point = (x: number, y = 0, t = 0): InkPoint => ({ x: camera.x + x, y: camera.y + y, pressure: 0.8, t });
	const bounded = (paints: ReturnType<typeof pathCanvas>["paints"]) => {
		expect(paints.length, "the public wet operation must actually paint").toBeGreaterThan(0);
		for (const box of paints) {
			expect(box.x1 - box.x0, "each emitted draw, including nib width, fits the layout limit").toBeLessThanOrEqual(16000);
			expect(box.y1 - box.y0, "both axes are bounded").toBeLessThanOrEqual(16000);
		}
	};
	const coversX = (paints: ReturnType<typeof pathCanvas>["paints"], from: number, to: number) => {
		let covered = from;
		for (const box of [...paints].sort((a, b) => a.x0 - b.x0)) {
			if (box.x1 < from || box.x0 > to) continue;
			expect(box.x0, "splitting must not leave a gap along this straight stroke").toBeLessThanOrEqual(covered + 1e-6);
			covered = Math.max(covered, box.x1);
		}
		expect(covered, "the actual final sample remains covered").toBeGreaterThanOrEqual(to);
	};

	it("does not hide oversized submitted geometry behind a small Canvas clip", () => {
		const rec = pathCanvas();
		rec.ctx.save();
		rec.ctx.beginPath();
		rec.ctx.rect(0, 0, 10, 10);
		rec.ctx.clip();
		rec.ctx.beginPath();
		rec.ctx.moveTo(0, 5);
		rec.ctx.lineTo(20000, 5);
		rec.ctx.stroke();
		expect(rec.paints[0]!.x1 - rec.paints[0]!.x0).toBeGreaterThan(16000);
		expect(rec.clip).toEqual({ x0: 0, y0: 0, x1: 10, y1: 10 });
		rec.ctx.restore();
		expect(rec.clip).toBeUndefined();
	});

	it.each([false, true])("records full-disc extrema with anticlockwise=%s", anticlockwise => {
		const { ctx, paints } = pathCanvas();
		for (const end of [Math.PI * 2, -Math.PI * 2]) {
			ctx.beginPath();
			ctx.arc(3, 5, 10, 0, end, anticlockwise);
			ctx.fill();
		}
		expect(paints).toEqual([
			{ x0: -7, y0: -5, x1: 13, y1: 15 },
			{ x0: -7, y0: -5, x1: 13, y1: 15 },
		]);
	});

	it("records only the swept arc, including crossed cardinal extrema", () => {
		const { ctx, paints } = pathCanvas();
		ctx.beginPath();
		ctx.arc(0, 0, 10, -Math.PI / 4, Math.PI / 4);
		ctx.fill();
		expect(paints[0]!.x0).toBeCloseTo(Math.sqrt(50));
		expect(paints[0]!.x1).toBe(10);
		expect(paints[0]!.y0).toBeCloseTo(-Math.sqrt(50));
		expect(paints[0]!.y1).toBeCloseTo(Math.sqrt(50));
		ctx.beginPath();
		ctx.arc(0, 0, 10, Math.PI / 4, -Math.PI / 4, true);
		ctx.fill();
		expect(paints[1]).toEqual(paints[0]);
	});

	it("bounds a single sparse raw segment without losing its far endpoint", () => {
		const { wet, paints } = pathCanvas();
		wet.beginStroke(point(0), style);
		wet.appendPoint(camera, style, point(54000, 0, 10));
		bounded(paints);
		coversX(paints, 0, 54000);
	});

	it("bounds the raw ribbon branch when smoothing is disabled", () => {
		setInkShaping(false);
		const { wet, paints } = pathCanvas();
		wet.smooth = true;
		wet.beginStroke(point(0), style);
		wet.appendPoint(camera, style, point(54000, 0, 10));
		bounded(paints);
		coversX(paints, 0, 54000);
		expect(wet.head()).toBeUndefined();
	});

	it("bounds a settled smoothed strip without resetting its live head", () => {
		const { wet, paints } = pathCanvas();
		wet.smooth = true;
		wet.beginStroke(point(0), style);
		wet.appendPoint(camera, style, point(40000, 0, 10));
		paints.length = 0;
		wet.appendPoint(camera, style, point(80000, 0, 20));
		bounded(paints);
		coversX(paints, 20000, 60000);
		expect(wet.head()).toEqual({ from: { x: 61000, y: -2000 }, to: { x: 81000, y: -2000 }, pressure: 0.8 });
	});

	it("bounds the pen-up closing strip and keeps its final nib width", () => {
		const { wet, paints } = pathCanvas();
		wet.smooth = true;
		wet.shape = true;
		wet.beginStroke(point(0), style);
		wet.appendPoint(camera, style, point(60000, 0, 10));
		const width = wet.liveHalfWidth(style, 0.8);
		paints.length = 0;
		wet.finishStroke(camera, style);
		bounded(paints);
		coversX(paints, 30000, 60000);
		expect(wet.liveHalfWidth(style, 0.8)).toBe(width);
	});

	it("bounds both axes of a long diagonal highlighter strip", () => {
		const { wet, paints } = pathCanvas();
		wet.smooth = true;
		wet.beginStroke(point(0), HIGHLIGHTER_PEN, true);
		wet.appendPoint(camera, HIGHLIGHTER_PEN, point(50000, 60000, 10));
		wet.finishStroke(camera, HIGHLIGHTER_PEN);
		bounded(paints);
		expect(Math.max(...paints.map(p => p.x1))).toBeGreaterThanOrEqual(50000);
		expect(Math.max(...paints.map(p => p.y1))).toBeGreaterThanOrEqual(60000);
	});

	it("applies the limit after the camera projection, including width", () => {
		const { wet, paints } = pathCanvas();
		wet.beginStroke(point(0), style);
		wet.appendPoint({ ...camera, zoom: 2 }, style, point(9000, 0, 10));
		bounded(paints);
		coversX(paints, 0, 18000);
	});

	it("keeps a below-limit raw draw's exact path and calls beforeWrite first", () => {
		const { wet, paints, calls } = pathCanvas();
		wet.beginStroke(point(10, 20), style);
		wet.appendPoint(camera, style, point(30, 40, 10));
		expect(calls).toEqual([["beforeWrite"], ["beginPath"], ["moveTo", 10, 20], ["lineTo", 30, 40], ["stroke"]]);
		expect(paints).toHaveLength(1);
	});

	it("carries the entire dirty union and clears it once after a long stroke", () => {
		const { wet, clears, calls } = pathCanvas();
		wet.noteBackingCleared();
		wet.beginStroke(point(100, 100), style);
		wet.appendPoint(camera, style, point(54100, 100, 10));
		wet.carry(20, 30);
		wet.clearStroke(120000, 120000);
		expect(clears).toHaveLength(1);
		const [x, y, width, height] = clears[0]!;
		expect(x).toBeLessThan(120);
		expect(x + width).toBeGreaterThan(54120);
		expect(y).toBeLessThan(130);
		expect(y + height).toBeGreaterThan(130);
		expect(calls[calls.length - 2]).toEqual(["beforeWrite"]);
		expect(wet.provenBlank).toBe(true);
	});

	it("never declares blank after an interrupted paint followed by a partial stroke clear", () => {
		const { wet, refusePaint } = pathCanvas();
		wet.noteBackingCleared();
		wet.beginStroke(point(100, 100), style);
		wet.appendPoint(camera, style, point(200, 100, 10));
		refusePaint();
		expect(() => wet.appendPoint(camera, style, point(54200, 100, 20))).toThrow("paint refused");
		wet.clearStroke(120000, 120000);
		expect(wet.provenBlank).toBe(false);
	});
});

describe("WetInkRenderer.clearStroke", () => {
	it("clears the whole canvas when nothing was drawn", () => {
		const { canvas, clears } = fakeCanvas();
		const wet = new WetInkRenderer(canvas, false);
		wet.clearStroke(800, 600);
		expect(clears).toEqual([[0, 0, 800, 600]]);
	});

	it("clears only the box the stroke painted, in screen px, padded by its width", () => {
		const { canvas, clears } = fakeCanvas();
		const wet = new WetInkRenderer(canvas, false);
		wet.beginStroke({ x: 110, y: 210, pressure: 0.5, t: 0 }, style);
		wet.appendPoint(cam, style, { x: 160, y: 240, pressure: 0.5, t: 1 });
		wet.clearStroke(800, 600);
		expect(clears).toHaveLength(1);
		const [x, y, w, h] = clears[0]!;
		expect(x).toBeLessThanOrEqual(20);
		expect(y).toBeLessThanOrEqual(20);
		expect(x + w).toBeGreaterThanOrEqual(120);
		expect(y + h).toBeGreaterThanOrEqual(80);
		expect(w).toBeLessThan(200);
		expect(h).toBeLessThan(150);
		expect(20 - x).toBeLessThanOrEqual(style.baseWidth * cam.zoom + 3);
	});

	it("clamps the box to the canvas", () => {
		const { canvas, clears } = fakeCanvas();
		const wet = new WetInkRenderer(canvas, false);
		wet.beginStroke({ x: 95, y: 195, pressure: 0.5, t: 0 }, style);
		wet.appendPoint(cam, style, { x: 105, y: 205, pressure: 0.5, t: 1 });
		wet.clearStroke(800, 600);
		const [x, y] = clears[0]!;
		expect(x).toBe(0);
		expect(y).toBe(0);
	});

	it("falls back to a full clear when the box is poisoned, never to no clear", () => {
		const { canvas, clears } = fakeCanvas();
		const wet = new WetInkRenderer(canvas, false);
		wet.beginStroke({ x: 110, y: 210, pressure: NaN, t: 0 }, style);
		wet.appendPoint(cam, style, { x: 160, y: 240, pressure: NaN, t: 1 });
		wet.clearStroke(800, 600);
		expect(clears).toEqual([[0, 0, 800, 600]]);
	});

	it("forgets the box after clearing, so the next stroke starts fresh", () => {
		const { canvas, clears } = fakeCanvas();
		const wet = new WetInkRenderer(canvas, false);
		wet.beginStroke({ x: 110, y: 210, pressure: 0.5, t: 0 }, style);
		wet.appendPoint(cam, style, { x: 160, y: 240, pressure: 0.5, t: 1 });
		wet.clearStroke(800, 600);
		wet.clearStroke(800, 600);
		expect(clears[1]).toEqual([0, 0, 800, 600]);
	});
});

describe("WetInkRenderer takes the tool's flatness from the stroke", () => {
	afterEach(() => setInkShaping(true));

	const drive = (opts: { shape: boolean; flat: boolean }) => {
		const { canvas } = fakeCanvas();
		const wet = new WetInkRenderer(canvas, false);
		wet.smooth = true;
		wet.shape = opts.shape;
		wet.beginStroke({ x: 110, y: 210, pressure: 0.5, t: 0 }, style, opts.flat);
		wet.appendPoint(cam, style, { x: 120, y: 210, pressure: 0.5, t: 8 });
		wet.appendPoint(cam, style, { x: 130, y: 215, pressure: 0.5, t: 16 });
		return wet;
	};

	it("draws a pen stroke raw when smoothing is off", () => {
		setInkShaping(false);
		expect(drive({ shape: true, flat: false }).head()).toBeUndefined();
	});

	it("keeps the highlighter smoothed on a layer dressed for the pen", () => {
		setInkShaping(false);
		expect(drive({ shape: true, flat: true }).head()).toBeDefined();
	});

	it("draws a mouse stroke raw when smoothing is off", () => {
		setInkShaping(false);
		expect(drive({ shape: false, flat: false }).head()).toBeUndefined();
	});

	it("smooths every tool when the setting is on", () => {
		for (const shape of [true, false]) {
			for (const flat of [true, false]) {
				expect(drive({ shape, flat }).head()).toBeDefined();
			}
		}
	});

	it("shapes the width only for a non-flat tool on a shaping device", () => {
		const raw = widthForPressure(style, 0.5);
		const at = (shape: boolean, flat: boolean) => {
			const { canvas } = fakeCanvas();
			const wet = new WetInkRenderer(canvas, false);
			wet.smooth = true;
			wet.shape = shape;
			wet.beginStroke({ x: 0, y: 0, pressure: 0.5, t: 0 }, style, flat);
			wet.appendPoint(cam, style, { x: 20, y: 0, pressure: 0.5, t: 5 });
			return wet.liveWidthPx({ x: 0, y: 0, zoom: 1 }, style, 0.5);
		};
		expect(at(true, false)).toBeLessThan(raw);
		expect(at(true, true)).toBeCloseTo(raw, 10);
		expect(at(false, false)).toBeCloseTo(raw, 10);
	});
});

describe("WetInkRenderer.liveHalfWidth", () => {
	afterEach(() => setInkShaping(true));

	const at = (opts: { shape: boolean; flat: boolean; pressure?: number }) => {
		const { canvas } = fakeCanvas();
		const wet = new WetInkRenderer(canvas, false);
		wet.smooth = true;
		wet.shape = opts.shape;
		const p = opts.pressure ?? 0.5;
		wet.beginStroke({ x: 110, y: 210, pressure: p, t: 0 }, style, opts.flat);
		wet.appendPoint(cam, style, { x: 120, y: 210, pressure: p, t: 8 });
		wet.appendPoint(cam, style, { x: 130, y: 215, pressure: p, t: 16 });
		return wet;
	};

	it("is exactly half of liveWidthPx's world width, on both branches", () => {
		for (const shape of [true, false]) {
			const wet = at({ shape, flat: false });
			const half = wet.liveHalfWidth(style, 0.5);
			const px = wet.liveWidthPx(cam, style, 0.5);
			expect(cam.zoom).toBe(2);
			expect(half).not.toBeCloseTo(px, 6);
			expect(half).toBeCloseTo(px / cam.zoom / 2, 10);
		}
	});

	it("reads the shaper only on the shaped branch, never a stale one", () => {
		const { canvas } = fakeCanvas();
		const wet = new WetInkRenderer(canvas, false);
		wet.smooth = true;

		wet.shape = true;
		wet.beginStroke({ x: 110, y: 210, pressure: 1, t: 0 }, style, false);
		for (let i = 1; i <= 6; i++) {
			wet.appendPoint(cam, style, { x: 110 + i * 6, y: 210, pressure: 1, t: i * 8 });
		}
		const shaped = wet.liveHalfWidth(style, 1);
		const rawAt = widthForPressure(style, 0.2) / 2;
		expect(shaped).toBeGreaterThan(rawAt * 1.5);

		wet.shape = false;
		wet.beginStroke({ x: 300, y: 300, pressure: 0.2, t: 100 }, style, false);
		expect(wet.head()).toBeDefined();
		expect(wet.liveHalfWidth(style, 0.2)).toBeCloseTo(rawAt, 10);
	});
});

describe("WetInkRenderer.contactHalfWidth", () => {
	afterEach(() => setInkShaping(true));

	const atPenDown = (opts: { shape: boolean; flat: boolean; pressure: number }) => {
		const { canvas } = fakeCanvas();
		const wet = new WetInkRenderer(canvas, false);
		wet.smooth = true;
		wet.shape = opts.shape;
		wet.beginStroke({ x: 0, y: 0, pressure: opts.pressure, t: 0 }, style, opts.flat);
		return wet;
	};

	it("holds the tap at the nib when the shaped width is at the tip floor", () => {
		const wet = atPenDown({ shape: true, flat: false, pressure: 0.5 });
		expect(wet.liveHalfWidth(style, 0.5)).toBeLessThan(style.baseWidth / 2 / 4);
		expect(wet.contactHalfWidth(style, 0.5)).toBeCloseTo(style.baseWidth / 2, 10);
	});

	it("floors the raw branch too - Boox and mouse still draw this dot", () => {
		setInkShaping(false);
		const wet = atPenDown({ shape: true, flat: false, pressure: 0.2 });
		const raw = widthForPressure(style, 0.2) / 2;
		expect(wet.liveHalfWidth(style, 0.2)).toBeCloseTo(raw, 10);
		expect(raw).toBeLessThan(style.baseWidth / 2);
		expect(wet.contactHalfWidth(style, 0.2)).toBeCloseTo(style.baseWidth / 2, 10);
	});

	it("is the nib of the tool in hand, not of the pen", () => {
		const wet = atPenDown({ shape: true, flat: true, pressure: 0.5 });
		expect(HIGHLIGHTER_PEN.baseWidth).toBeGreaterThan(style.baseWidth);
		expect(wet.contactHalfWidth(HIGHLIGHTER_PEN, 0.5)).toBeCloseTo(
			HIGHLIGHTER_PEN.baseWidth / 2,
			10
		);
	});

	it("never falls below the nib whatever the pressure sample says", () => {
		for (const pressure of [0, 0.25, 0.5, 0.75, 1]) {
			const wet = atPenDown({ shape: true, flat: false, pressure });
			expect(wet.contactHalfWidth(style, pressure)).toBeCloseTo(style.baseWidth / 2, 10);
		}
	});

	it("keeps the nib-sized contact while the wet stroke starts at the committed high-pressure width", () => {
		const points = Array.from({ length: 40 }, (_, i) => ({
			x: i * 3,
			y: 0,
			pressure: 1,
			t: i * 5,
		}));
		const committed = flattenStrokeShaped(points, style, 1);
		const wet = atPenDown({ shape: true, flat: false, pressure: 1 });

		expect(wet.contactHalfWidth(style, 1), "the accepted tap remains one nib").toBeCloseTo(
			style.baseWidth / 2,
			10
		);
		expect(wet.liveHalfWidth(style, 1), "the wet line does not fatten at handoff").toBeCloseTo(
			committed[0]!.hw,
			10
		);
	});
});

const ODD_RATIO = 1.8257418870925903;
type TileRow = { dpr: number; zoom: number; band: [number, number]; grid: number; size: [number, number] };
const TILE_ROWS: TileRow[] = [
	{ dpr: 2, zoom: 1, band: [3556, 2734], grid: 1, size: [512, 512] },
	{ dpr: 2, zoom: 1.5, band: [3555, 2733], grid: 3, size: [768, 768] },
	{ dpr: 2, zoom: 1.79, band: [3555, 2732], grid: 1, size: [917, 917] },
	{ dpr: 2, zoom: 1.95, band: [3557, 2734], grid: 39, size: [1014, 1014] },
	{ dpr: 2, zoom: 2, band: [3556, 2736], grid: 1, size: [1024, 1024] },
	{ dpr: 2, zoom: 2.5, band: [3555, 2730], grid: 5, size: [1025, 1025] },
	{ dpr: 2, zoom: 3.5, band: [3556, 2730], grid: 7, size: [1029, 1029] },
	{ dpr: 2, zoom: 4, band: [3560, 2736], grid: 1, size: [1024, 1024] },
	{ dpr: 2, zoom: 6, band: [3552, 2736], grid: 3, size: [1026, 1026] },
	{ dpr: 2, zoom: 8, band: [3568, 2752], grid: 1, size: [1024, 1024] },
	{ dpr: ODD_RATIO, zoom: 1, band: [3246, 2496], grid: 1, size: [468, 468] },
	{ dpr: ODD_RATIO, zoom: 1.5, band: [3245, 2495], grid: 1, size: [702, 702] },
	{ dpr: ODD_RATIO, zoom: 1.79, band: [3245, 2494], grid: 1, size: [837, 837] },
	{ dpr: ODD_RATIO, zoom: 1.95, band: [3247, 2496], grid: 1, size: [912, 912] },
	{ dpr: ODD_RATIO, zoom: 2, band: [3246, 2494], grid: 1, size: [935, 935] },
	{ dpr: ODD_RATIO, zoom: 2.5, band: [3245, 2492], grid: 1, size: [935, 935] },
	{ dpr: ODD_RATIO, zoom: 3.5, band: [3246, 2492], grid: 1, size: [935, 935] },
	{ dpr: ODD_RATIO, zoom: 4, band: [3243, 2498], grid: 1, size: [935, 935] },
	{ dpr: ODD_RATIO, zoom: 6, band: [3243, 2498], grid: 1, size: [935, 935] },
	{ dpr: ODD_RATIO, zoom: 8, band: [3257, 2512], grid: 1, size: [935, 935] },
];

function ratioCanvas(dpr: number): HTMLCanvasElement {
	const ctx = new Proxy({} as CanvasRenderingContext2D, {
		get(_t, prop) {
			if (prop === "getContextAttributes") return () => ({ desynchronized: false });
			return () => undefined;
		},
		set() { return true; },
	});
	const win = { devicePixelRatio: dpr, CSS: { supports: (property: string) => property === "translate" } };
	return { width: 1, height: 1, style: {}, ownerDocument: { defaultView: win }, getContext: () => ctx } as unknown as HTMLCanvasElement;
}

describe("the wet tile's size across note zoom", () => {
	for (const row of TILE_ROWS) {
		const at = row.zoom <= 2 ? "as it is today" : "never larger than at 200 percent";
		it(`ratio ${row.dpr}, note zoom ${row.zoom}: the tile is ${row.size[0]} x ${row.size[1]}, ${at}, and at most half the band`, () => {
			const backing = row.dpr * row.zoom;
			const cssW = row.zoom === 1 ? 1778 : row.band[0] / backing, cssH = row.zoom === 1 ? 1367 : row.band[1] / backing;
			expect([Math.round(cssW * backing), Math.round(cssH * backing)], "the band in backing px").toEqual(row.band);
			const wet = new WetInkRenderer(ratioCanvas(row.dpr), false);
			const tile = ratioCanvas(row.dpr);
			wet.configureWetTile(tile, cssW, cssH, backing, row.zoom, true);
			expect(wet.tileGrid, "the grid").toBe(row.grid);
			expect([tile.width, tile.height], `the wet tile at ${row.zoom} (1 x 1 is off: every pen event draws into the full wet canvas)`).toEqual(row.size);
			expect(tile.width * tile.height, "the tile covers more than half the band").toBeLessThanOrEqual(row.band[0] * row.band[1] / 2);
		});
	}
});

describe("the last px of the layer, past the last place of the wet tile", () => {
	const BACKING = 3.125, WIDTH = 1894, HEIGHT = 1559, still: CameraState = { x: 0, y: 0, zoom: 1 };
	it.each([["right", 1, 0], ["bottom", 0, 1]] as const)("a line over the %s edge: no piece is cut off by the tile, and the lift clears them all", (_, dx, dy) => {
		const full = pathCanvas(), small = pathCanvas(), { wet } = full;
		const tile = Object.assign(small.ctx.canvas, { style: {}, ownerDocument: { defaultView: { devicePixelRatio: 1.25 } } }) as unknown as HTMLCanvasElement;
		wet.applyDpr(BACKING);
		wet.configureWetTile(tile, WIDTH / BACKING, HEIGHT / BACKING, BACKING, 2.5, true);
		expect([wet.tileGrid, tile.width, tile.height], "premise: the grid and the tile").toEqual([25, 650, 650]);
		wet.smooth = true;
		const at = (i: number): InkPoint => ({ x: 300 + dx * i * 6, y: 200 + dy * i * 6, pressure: 0.5, t: i * 8 });
		wet.beginStroke(at(0), style);
		for (let i = 1; i <= 60; i++) {
			const onTile = small.paints.length, place = wet.tileOrigin;
			full.paints.length = 0;
			wet.appendPoint(still, style, at(i));
			const now = wet.tileOrigin!;
			for (const p of small.paints.slice(onTile)) {
				expect(Math.min(p.x1 * BACKING, WIDTH), `piece ${i}: its right end on the tile`).toBeLessThanOrEqual(now.x + 650);
				expect(Math.min(p.y1 * BACKING, HEIGHT), `piece ${i}: its lower end on the tile`).toBeLessThanOrEqual(now.y + 650);
			}
			if (full.paints.length) expect(now, `piece ${i}, drawn on the layer itself: the tile stays`).toEqual(place);
			else if (i > 1 && small.paints.length === onTile) expect.fail(`piece ${i} was drawn nowhere`);
		}
		expect(wet.tileFallbackTotal, "pieces drawn on the layer itself").toBeGreaterThan(0);
		expect(small.paints.length, "pieces drawn on the tile").toBeGreaterThan(20);
		wet.clearStroke(WIDTH / BACKING, HEIGHT / BACKING);
		const [x, y, w, h] = full.clears[full.clears.length - 1]!;
		expect(Math.max(x - 300, y - 200), "px of the line before what the lift clears").toBeLessThanOrEqual(0);
		expect(dx ? x + w : y + h, "the lift clears as far as the layer's edge").toBeCloseTo((dx ? WIDTH : HEIGHT) / BACKING, 6);
	});
});

describe("WetInkRenderer.repaintUncovered, the layer moved sideways by 200 px under a live line", () => {
	function moved(shift: number, line: readonly [number, number][]) {
		const rec = pathCanvas(), { wet } = rec;
		Object.assign(rec.ctx.canvas, { width: 1000, height: 600 });
		wet.smooth = true;
		const draw = (camera: CameraState): void => line.forEach(([x, y], i) => {
			const p = { x, y, pressure: 0.5, t: i * 8 };
			if (i) wet.appendPoint(camera, style, p); else wet.beginStroke(p, style);
		});
		draw({ x: 0, y: 0, zoom: 1 });
		wet.carry(shift, 0);
		rec.paints.length = 0;
		wet.repaintUncovered(shift, 0, () => draw({ x: -shift, y: 0, zoom: 1 }));
		return rec.paints;
	}
	it.each([["right", -200, 800, 890], ["left", 200, 100, 200]])("what comes in at the %s is painted", (_, shift, from, to) => {
		const paints = moved(shift, Array.from({ length: 61 }, (_, i) => [-100 + i * 20, 300]));
		expect(paints.length, "pieces painted").toBeGreaterThan(0);
		expect(Math.min(...paints.map((p) => p.x0)), "where they start").toBeLessThanOrEqual(from);
		expect(Math.max(...paints.map((p) => p.x1)), "where they end").toBeGreaterThanOrEqual(to);
	});
	it("a line that leaves what came in and comes back to it: nothing is painted across, from where it left to where it came back", () => {
		const go = (n: number, at: (i: number) => [number, number]): [number, number][] => Array.from({ length: n }, (_, i) => at(i));
		const paints = moved(-200, [...go(20, (i) => [1100 - i * 20, 100]), ...go(20, (i) => [700, 100 + i * 20]), ...go(20, (i) => [700 + i * 20, 500])]);
		expect([paints.some((p) => p.y1 < 150), paints.some((p) => p.y0 > 450)], "premise: painted where it left, and where it came back").toEqual([true, true]);
		expect(Math.max(...paints.map((p) => p.y1 - p.y0)), "the tallest piece").toBeLessThan(60);
	});
});

describe("WetInkRenderer device scale per axis", () => {
	it("applyDpr(s) draws as applyDpr(s, s): the same transform, carry and clears", () => {
		const one = pathCanvas();
		const two = pathCanvas();
		one.wet.applyDpr(2);
		two.wet.applyDpr(2, 2);
		const blank: boolean[][] = [[], []];
		[one, two].forEach((r, i) => {
			r.wet.carry(1.5, -2.25);
			r.wet.clear(10, 10);
			blank[i]!.push(r.wet.provenBlank);
			r.wet.clear(60000, 60000);
			blank[i]!.push(r.wet.provenBlank);
		});
		expect(two.calls).toEqual(one.calls);
		expect(blank[1]).toEqual(blank[0]);
		expect(blank[0]).toEqual([false, true]);
	});

	it("applyDpr(sx, sy): the transform, a carry and the full-clear test each take their own axis", () => {
		const r = pathCanvas();
		r.wet.applyDpr(2, 3);
		expect(r.calls[r.calls.length - 1]).toEqual(["setTransform", 2, 0, 0, 3, 0, 0]);
		r.wet.carry(1.5, 2);
		expect(r.calls.filter((c) => c[0] === "drawImage")).toEqual([["drawImage", 3, 6]]);
		r.wet.clear(60000, 39999);
		expect(r.wet.provenBlank).toBe(false);
		r.wet.clear(60000, 40000);
		expect(r.wet.provenBlank).toBe(true);
	});
});
