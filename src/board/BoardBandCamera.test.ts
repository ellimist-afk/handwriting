import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const drawn: { cam: { x: number; y: number; zoom: number }; w: number; h: number }[] = [];
vi.mock("../ink/StrokeRenderer", () => ({
	drawCommitted: (_ctx: unknown, cam: { x: number; y: number; zoom: number }, _s: unknown, w: number, h: number) => drawn.push({ cam, w, h }),
}));

import type { CameraState } from "../camera/coordinates";
import type { PenStyle } from "../ink/PenStyle";
import type { InkStroke } from "../ink/Stroke";
import { resetTipModeForTest } from "../inline/TipMode";
import { BoardBand, type BandCanvas } from "./BoardBand";
import { bandDrawTransform, fitBand, type BandFit, type BoardRect } from "./BoardBandFit";
import { BoardInkPath, type BoardInkPathHost } from "./BoardInkPath";

const TOL = 0.01;

interface Cam {
	cx: number;
	cy: number;
	s: number;
	dpr: number;
}

const ORIGIN = { x: 500, y: 350 };

function cameraDevice(c: Cam, x: number, y: number): { x: number; y: number } {
	return { x: c.dpr * (ORIGIN.x + (x - c.cx) * c.s), y: c.dpr * (ORIGIN.y + (y - c.cy) * c.s) };
}

function bandDevice(c: Cam, region: BoardRect, fit: BandFit, bx: number, by: number): { x: number; y: number } {
	const ux = (bx * (region.x1 - region.x0)) / fit.backingW;
	const uy = (by * (region.y1 - region.y0)) / fit.backingH;
	return cameraDevice(c, region.x0 + fit.tx + fit.sx * ux, region.y0 + fit.ty + fit.sy * uy);
}

function setup(c: Cam) {
	const transforms: number[][] = [];
	const ctx = new Proxy({} as Record<string, unknown>, {
		get: (_t, k) => (k === "setTransform" ? (...a: number[]) => transforms.push(a) : () => undefined),
	}) as unknown as CanvasRenderingContext2D;
	const px = (v: string) => Number.parseFloat(v) || 0;
	const makeCanvas = (): BandCanvas => {
		const el: BandCanvas = {
			width: 300,
			height: 150,
			style: {} as CSSStyleDeclaration,
			setCssStyles: (st) => void Object.assign(el.style, st),
			getContext: () => ctx,
			getBoundingClientRect: () => ({
				left: ORIGIN.x + (px(el.style.left) - c.cx) * c.s,
				top: ORIGIN.y + (px(el.style.top) - c.cy) * c.s,
				width: px(el.style.width) * c.s,
				height: px(el.style.height) * c.s,
			}),
		};
		return el;
	};
	const board = {
		canvasEl: { getBoundingClientRect: () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }), appendChild: <T>(x: T) => x },
		wrapperEl: { getBoundingClientRect: () => ({ left: 100, top: 50, right: 900, bottom: 650, width: 800, height: 600 }), appendChild: <T>(x: T) => x },
		get x() { return c.cx; },
		get y() { return c.cy; },
		get scale() { return c.s; },
		zoom: 0,
		undo: () => undefined,
		redo: () => undefined,
		posFromClient: (p: { x: number; y: number }) => ({ x: c.cx + (p.x - ORIGIN.x) / c.s, y: c.cy + (p.y - ORIGIN.y) / c.s }),
	};
	const band = new BoardBand({
		board,
		makeLayer: () => ({ style: {} as CSSStyleDeclaration, appendChild: <T>(x: T) => x, remove: () => undefined }),
		makeCanvas,
		dpr: () => c.dpr,
	});
	return { band, transforms };
}

function committedDevice(c: Cam, band: BoardBand, transforms: number[][], x: number, y: number): { x: number; y: number } {
	const lf = band.lastFit;
	if (!lf) throw new Error("no committed fit");
	const [a, , , d, e, f] = transforms[transforms.length - 1] ?? [];
	const cam = drawn[drawn.length - 1]?.cam;
	if (a === undefined || d === undefined || e === undefined || f === undefined || !cam) throw new Error("nothing drawn");
	return bandDevice(c, lf.region, lf.fit, a * (x - cam.x) + e, d * (y - cam.y) + f);
}

function wetStart(c: Cam, wetFit: { region: BoardRect; fit: BandFit }, x: number, y: number) {
	const seen: { dpr: [number, number][]; headDpr: [number, number][]; cams: CameraState[]; clears: [number, number][] } = { dpr: [], headDpr: [], cams: [], clears: [] };
	const fake = (o: Record<string, unknown>) => new Proxy(o, { get: (t, k) => (k in t ? t[k as string] : () => undefined), set: () => true });
	const wet = fake({
		applyDpr: (sx: number, sy?: number) => void seen.dpr.push([sx, sy ?? sx]),
		clear: (w: number, h: number) => void seen.clears.push([w, h]),
		contactHalfWidth: () => 1,
	});
	const head = fake({
		applyDpr: (sx: number, sy?: number) => void seen.headDpr.push([sx, sy ?? sx]),
		drawHead: (cam: CameraState) => void seen.cams.push(cam),
	});
	const host = {
		toBoard: (cx: number, cy: number) => ({ x: c.cx + (cx - ORIGIN.x) / c.s, y: c.cy + (cy - ORIGIN.y) / c.s }),
		scale: () => c.s,
		dpr: () => c.dpr,
		wetFit: () => wetFit,
		wet: () => wet,
		head: () => head,
		nib: () => ({ tool: "pen", color: "#112233", width: 2 }),
		style: () => ({ color: "#112233", baseWidth: 2, minWidthFactor: 0.5 }) as PenStyle,
		strokes: () => [] as InkStroke[],
		save: () => undefined,
		record: () => undefined,
		redraw: () => undefined,
		live: () => undefined,
		eraserRadiusPx: () => 10,
		eraseWholeStrokes: () => true,
	} as unknown as BoardInkPathHost;
	const path = new BoardInkPath(host);
	const client = { x: ORIGIN.x + (x - c.cx) * c.s, y: ORIGIN.y + (y - c.cy) * c.s };
	path.down({ pointerId: 1, clientX: client.x, clientY: client.y, pressure: 0.5, timeStamp: 0, pointerType: "pen", buttons: 1, button: 0, tiltX: 0, tiltY: 0 } as unknown as PointerEvent, false);
	const p = host.toBoard(client.x, client.y);
	const [kx, ky] = seen.dpr[0] ?? [];
	const cam = seen.cams[0];
	if (!p || kx === undefined || ky === undefined || !cam) throw new Error("the stroke did not start");
	return { seen, device: bandDevice(c, wetFit.region, wetFit.fit, kx * (p.x - cam.x), ky * (p.y - cam.y)), p };
}

const strokes = [{ tool: "pen", bbox: { x: -20.4, y: 3.2, width: 120.5, height: 40.1 } }] as unknown as InkStroke[];
const POINTS: [number, number][] = [
	[-20.4, 3.2],
	[40.37, 22.91],
	[100.1, 43.3],
];
const CAMS: Cam[] = [
	{ cx: 10.3, cy: -4.7, s: 1.5, dpr: 1.25 },
	{ cx: 3.71, cy: 8.13, s: 0.37, dpr: 2 },
	{ cx: -61.9, cy: 27.45, s: 1.13, dpr: 1.5 },
];

beforeEach(() => {
	drawn.length = 0;
});
afterEach(() => {
	resetTipModeForTest();
});

describe("board ink lands where the board's camera puts it", () => {
	it("a fitted band at a fractional origin and width, budget cut or not: a board point through the draw transform and the CSS fit lands on the camera's device px", () => {
		const unit = 1.5 * 1.25;
		const region = { x0: -21, y0: 3, x1: 2112, y1: 1603 };
		for (const maxPx of [100_000_000, 1_000_000]) {
			const box = { x: 1234.567, y: -89.123, w: (region.x1 - region.x0) * unit, h: (region.y1 - region.y0) * unit };
			const fit = fitBand(box, 1.5, 1.25, maxPx);
			expect(fit).not.toBeNull();
			if (!fit) return;
			expect(fit.budgetCut).toBe(maxPx < 100_000_000);
			const [a, , , d, e, f] = bandDrawTransform(region, fit);
			for (const [x, y] of [[-21, 3], [500.37, 811.9], [2112, 1603]] as const) {
				const bx = a * x + e;
				const by = d * y + f;
				const devX = box.x + (fit.tx + (fit.sx * bx * (region.x1 - region.x0)) / fit.backingW) * unit;
				const devY = box.y + (fit.ty + (fit.sy * by * (region.y1 - region.y0)) / fit.backingH) * unit;
				expect(Math.abs(devX - (box.x + (x - region.x0) * unit)), `x at ${x}, budget ${maxPx}`).toBeLessThan(TOL);
				expect(Math.abs(devY - (box.y + (y - region.y0) * unit)), `y at ${y}, budget ${maxPx}`).toBeLessThan(TOL);
			}
		}
	});

	it.each(CAMS)("drawn: the committed pen canvas shows each board point on the camera's device px (scale $s, ratio $dpr)", (c) => {
		const { band, transforms } = setup(c);
		band.redraw(strokes);
		for (const [x, y] of POINTS) {
			const got = committedDevice(c, band, transforms, x, y);
			const want = cameraDevice(c, x, y);
			expect(Math.abs(got.x - want.x), `x at ${x}`).toBeLessThan(TOL);
			expect(Math.abs(got.y - want.y), `y at ${y}`).toBeLessThan(TOL);
		}
	});

	it.each(CAMS)("live: a stroke started on the wet band shows on the camera's device px, and the drawn ink agrees (scale $s, ratio $dpr)", (c) => {
		const { band, transforms } = setup(c);
		band.redraw(strokes);
		const wf = band.wetFit;
		expect(wf).not.toBeNull();
		if (!wf) return;
		for (const [x, y] of POINTS) {
			const { device, p, seen } = wetStart(c, wf, x, y);
			const want = cameraDevice(c, p.x, p.y);
			expect(Math.abs(device.x - want.x), `x at ${x}`).toBeLessThan(TOL);
			expect(Math.abs(device.y - want.y), `y at ${y}`).toBeLessThan(TOL);
			expect(seen.headDpr[0]).toEqual(seen.dpr[0]);
			const ink = committedDevice(c, band, transforms, p.x, p.y);
			expect(Math.abs(ink.x - device.x), `drawn vs live x at ${x}`).toBeLessThan(TOL);
			expect(Math.abs(ink.y - device.y), `drawn vs live y at ${y}`).toBeLessThan(TOL);
		}
	});

	it("after a pan far enough to redraw, the drawn ink is still on the camera's device px (no whole px jump)", () => {
		const c: Cam = { cx: 10.3, cy: -4.7, s: 1.5, dpr: 1.25 };
		const { band, transforms } = setup(c);
		expect(band.settle(strokes)).toBe(true);
		for (const [dx, dy] of [[333.37, 0], [-333.37, 0], [0, 251.29], [0, -251.29]] as const) {
			c.cx += dx;
			c.cy += dy;
			expect(band.settle(strokes), `redraw after a pan of ${dx}, ${dy}`).toBe(true);
			for (const [x, y] of POINTS) {
				const got = committedDevice(c, band, transforms, x, y);
				const want = cameraDevice(c, x, y);
				expect(Math.abs(got.x - want.x), `x at ${x} after ${dx}, ${dy}`).toBeLessThan(TOL);
				expect(Math.abs(got.y - want.y), `y at ${y} after ${dx}, ${dy}`).toBeLessThan(TOL);
			}
		}
	});

	it.each(CAMS)("each clear covers the whole backing, committed and wet (scale $s, ratio $dpr)", (c) => {
		const { band, transforms } = setup(c);
		band.redraw(strokes);
		const lf = band.lastFit;
		const wf = band.wetFit;
		const [a, , , d] = transforms[transforms.length - 1] ?? [];
		const last = drawn[drawn.length - 1];
		if (!lf || !wf || a === undefined || d === undefined || !last) throw new Error("nothing drawn");
		expect(last.w * a).toBeGreaterThanOrEqual(lf.fit.backingW - 1e-6);
		expect(last.h * d).toBeGreaterThanOrEqual(lf.fit.backingH - 1e-6);
		const { seen } = wetStart(c, wf, 40.37, 22.91);
		const [kx, ky] = seen.dpr[0] ?? [];
		const [w, h] = seen.clears[0] ?? [];
		if (kx === undefined || ky === undefined || w === undefined || h === undefined) throw new Error("no wet clear");
		expect(w * kx).toBeGreaterThanOrEqual(wf.fit.backingW - 1e-6);
		expect(h * ky).toBeGreaterThanOrEqual(wf.fit.backingH - 1e-6);
	});
});
