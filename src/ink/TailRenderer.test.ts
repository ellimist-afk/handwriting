import { beforeEach, describe, expect, it, vi } from "vitest";

const capturedRibbons: { x: number; y: number; hw: number }[][] = [];

vi.mock("./RibbonRenderer", async (importOriginal) => {
	const actual = await importOriginal<typeof import("./RibbonRenderer")>();
	return {
		...actual,
		fillRibbon: (_ctx: unknown, _cam: unknown, pts: { x: number; y: number; hw: number }[]) => {
			capturedRibbons.push(pts);
		},
	};
});

import type { CameraState } from "../camera/coordinates";
import { DEFAULT_PEN, widthForPressure } from "./PenStyle";
import { TailRenderer } from "./TailRenderer";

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
	return { canvas: { getContext: () => ctx } as unknown as HTMLCanvasElement, clears };
}

const cam: CameraState = { x: 100, y: 200, zoom: 2 };
const style = DEFAULT_PEN;
const from = { x: 110, y: 210 };
const to = { x: 130, y: 215 };

function drawnHalfWidth(): number {
	expect(capturedRibbons).toHaveLength(1);
	const pts = capturedRibbons[0]!;
	expect(pts).toHaveLength(2);
	expect(pts[0]!.hw).toBe(pts[1]!.hw);
	return pts[0]!.hw;
}

describe("TailRenderer.drawHead width", () => {
	beforeEach(() => {
		capturedRibbons.length = 0;
	});

	it("takes the world half-width it is handed, not the pressure law", () => {
		const shaped = 0.31;
		const fromPressure = widthForPressure(style, 0.9) / 2;
		expect(shaped).not.toBeCloseTo(fromPressure, 6);

		const { canvas } = fakeCanvas();
		new TailRenderer(canvas).drawHead(cam, style, from, to, 0.9, shaped);
		expect(drawnHalfWidth()).toBe(shaped);
	});

	it("uses the width in world units, with no camera conversion of its own", () => {
		const { canvas } = fakeCanvas();
		new TailRenderer(canvas).drawHead(cam, style, from, to, 0.9, 0.31);
		expect(cam.zoom).toBe(2);
		expect(drawnHalfWidth()).toBe(0.31);
	});

	it("falls back to the pressure law when no width is given", () => {
		const { canvas } = fakeCanvas();
		new TailRenderer(canvas).drawHead(cam, style, from, to, 0.9);
		expect(drawnHalfWidth()).toBe(widthForPressure(style, 0.9) / 2);
	});

	it("pads the dirty rect with the width it actually drew", () => {
		const wide = 12;
		const fromPressure = widthForPressure(style, 0.9) / 2;
		expect(wide).toBeGreaterThan(fromPressure);

		const { canvas, clears } = fakeCanvas();
		const tail = new TailRenderer(canvas);
		tail.drawHead(cam, style, from, to, 0.9, wide);
		tail.clear();

		expect(clears).toHaveLength(1);
		const [x, y, w, h] = clears[0]!;
		const pad = wide * cam.zoom + 2;
		const x1 = (from.x - cam.x) * cam.zoom;
		const y1 = (from.y - cam.y) * cam.zoom;
		const x2 = (to.x - cam.x) * cam.zoom;
		const y2 = (to.y - cam.y) * cam.zoom;
		expect(x).toBeCloseTo(Math.min(x1, x2) - pad, 10);
		expect(y).toBeCloseTo(Math.min(y1, y2) - pad, 10);
		expect(w).toBeCloseTo(Math.abs(x2 - x1) + pad * 2, 10);
		expect(h).toBeCloseTo(Math.abs(y2 - y1) + pad * 2, 10);
	});
});

describe("TailRenderer.clear falls back to the whole canvas when it has no box", () => {
	const W = 320;
	const H = 240;

	function paintAndNull(tail: TailRenderer): void {
		tail.drawSelectionBox(cam, { x: 110, y: 210, width: 40, height: 25 }, "#1e6ec8");
	}

	it("clears the whole canvas when the box was nulled by the selection UI", () => {
		const { canvas, clears } = fakeCanvas();
		const tail = new TailRenderer(canvas);
		paintAndNull(tail);
		tail.clear();
		expect(clears, "a bare clear() erased something, so the fallback is untested").toEqual(
			[]
		);

		tail.clear(W, H);
		expect(clears, "the nulled box did not fall back to the whole canvas").toEqual([
			[0, 0, W, H],
		]);
	});

	it("still prefers the dirty rect when it has one, so the hot path is untouched", () => {
		const { canvas, clears } = fakeCanvas();
		const tail = new TailRenderer(canvas);
		tail.drawHead(cam, style, from, to, 0.9, 4);
		tail.clear(W, H);
		expect(clears).toHaveLength(1);
		const [x, y, w, h] = clears[0]!;
		expect([x, y, w, h], "a head with a real box took the whole-canvas path").not.toEqual([
			0, 0, W, H,
		]);
		expect(w).toBeLessThan(W);
		expect(h).toBeLessThan(H);
	});

	it("is a no-op with no box and no size, which is what the hot path calls", () => {
		const { canvas, clears } = fakeCanvas();
		const tail = new TailRenderer(canvas);
		paintAndNull(tail);
		tail.clear();
		expect(clears).toEqual([]);
	});
});

const ODD_RATIO = 1.8257418870925903;
type TailRow = { dpr: number; zoom: number; band: [number, number]; grid: number; size: [number, number] };
const TAIL_ROWS: TailRow[] = [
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

type InlineBacking = { grid: number | null; tileW: number; tileH: number };

describe("the compact tail's size across note zoom", () => {
	for (const row of TAIL_ROWS) {
		const at = row.zoom <= 2 ? "as it is today" : "never larger than at 200 percent";
		it(`ratio ${row.dpr}, note zoom ${row.zoom}: the compact tail is ${row.size[0]} x ${row.size[1]}, ${at}, and at most half the band`, () => {
			const backing = row.dpr * row.zoom;
			const cssW = row.zoom === 1 ? 1778 : row.band[0] / backing, cssH = row.zoom === 1 ? 1367 : row.band[1] / backing;
			expect([Math.round(cssW * backing), Math.round(cssH * backing)], "the band in backing px").toEqual(row.band);
			const tail = new TailRenderer(ratioCanvas(row.dpr));
			tail.configureInlineBacking(cssW, cssH, backing, row.zoom, true);
			const config = (tail as unknown as { inlineBacking: InlineBacking | null }).inlineBacking;
			expect(config?.grid ?? null, "the grid").toBe(row.grid);
			expect([config?.tileW, config?.tileH], `the compact tail at ${row.zoom} (0 x 0 is off: the tail stays full size)`).toEqual(row.size);
			expect((config?.tileW ?? 0) * (config?.tileH ?? 0), "the tile covers more than half the band").toBeLessThanOrEqual(row.band[0] * row.band[1] / 2);
		});
	}
});

function loggingCanvas(width: number, height: number): { canvas: HTMLCanvasElement; calls: string[] } {
	const calls: string[] = [];
	const ctx = new Proxy(
		{},
		{
			get(_t, prop) {
				if (prop === "getContextAttributes") return () => ({ desynchronized: false });
				if (prop === "setTransform" || prop === "clearRect" || prop === "drawImage") {
					return (...a: unknown[]) => void calls.push(`${String(prop)}:${a.filter((v) => typeof v === "number").join(",")}`);
				}
				return () => undefined;
			},
			set() {
				return true;
			},
		}
	);
	return { canvas: { width, height, getContext: () => ctx } as unknown as HTMLCanvasElement, calls };
}

describe("TailRenderer.applyDpr: one scale per axis", () => {
	it("one scale is both axes: applyDpr(s) and applyDpr(s, s) make the same calls through a carry, a sized clear and a head", () => {
		const run = (apply: (tail: TailRenderer) => void) => {
			const { canvas, calls } = loggingCanvas(400, 600);
			const tail = new TailRenderer(canvas);
			apply(tail);
			tail.carry(3, 5);
			tail.clear(200, 300);
			const blank = tail.provenBlank;
			tail.drawHead(cam, style, from, to, 0.9);
			tail.clear();
			return { calls, blank };
		};
		const one = run((tail) => tail.applyDpr(2));
		expect(one.calls[0]).toBe("setTransform:2,0,0,2,0,0");
		expect(one.blank).toBe(true);
		expect(run((tail) => tail.applyDpr(2, 2))).toEqual(one);
	});

	it("two scales: the transform, the carry's pixel shift and the sized clear's whole-canvas test each take their own axis", () => {
		const { canvas, calls } = loggingCanvas(200, 300);
		const tail = new TailRenderer(canvas);
		tail.applyDpr(2, 3);
		expect(calls[0]).toBe("setTransform:2,0,0,3,0,0");
		tail.clear(100, 100);
		expect(tail.provenBlank, "100 x 100 css px covers a 200 x 300 backing at 2 x 3").toBe(true);
		tail.carry(5, 5);
		expect(calls.filter((c) => c.startsWith("drawImage"))).toEqual(["drawImage:10,15"]);
	});
});
