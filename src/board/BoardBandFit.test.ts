import { describe, expect, it } from "vitest";
import { bandDrawTransform, bandFor, bandNeedsRedraw, bandRegion, fitBand, wholeLayoutPx, type DeviceBox } from "./BoardBandFit";

const MAX_PX = 10_000_000;
const gridDist = (v: number): number => {
	const f = ((v % 1) + 1) % 1;
	return Math.min(f, 1 - f);
};

function boxOf(camX: number, camY: number, region: { x0: number; y0: number; w: number; h: number }, scale: number, dpr: number): DeviceBox {
	return { x: (camX + region.x0 * scale) * dpr, y: (camY + region.y0 * scale) * dpr, w: region.w * scale * dpr, h: region.h * scale * dpr };
}

describe("band fit to device pixels: size and origin", () => {
	const cameras: [number, number][] = [
		[0, 0],
		[123.456, -78.9],
		[-0.3, 0.7],
	];
	for (const dpr of [1.2, 2.000000031789142]) {
		for (const scale of [0.5, 1, 2]) {
			it(`ratio ${dpr.toFixed(1)}, zoom ${scale}x: backing = on-screen box in device px, and the device origin is whole`, () => {
				for (const [cx, cy] of cameras) {
					const box = boxOf(cx, cy, { x0: 101, y0: -37, w: 641, h: 333 }, scale, dpr);
					const fit = fitBand(box, scale, dpr, MAX_PX);
					expect(fit).not.toBeNull();
					if (!fit) return;
					const unit = scale * dpr;
					const after = { x: box.x + fit.tx * unit, y: box.y + fit.ty * unit, w: box.w * fit.sx, h: box.h * fit.sy };
					expect(fit.budgetCut).toBe(false);
					expect(Math.abs(after.w - fit.backingW), `width at camera ${cx},${cy}`).toBeLessThan(1e-6);
					expect(Math.abs(after.h - fit.backingH), `height at camera ${cx},${cy}`).toBeLessThan(1e-6);
					expect(gridDist(after.x), `origin x at camera ${cx},${cy}`).toBeLessThan(1e-6);
					expect(gridDist(after.y), `origin y at camera ${cx},${cy}`).toBeLessThan(1e-6);
				}
			});
		}
	}

	it("past the area budget the backing is cut, never over the budget, and the on-screen box stays whole", () => {
		const box: DeviceBox = { x: 10.25, y: 3.5, w: 5000.4, h: 4000.6 };
		const fit = fitBand(box, 1, 2, MAX_PX);
		expect(fit?.budgetCut).toBe(true);
		if (!fit) return;
		expect(fit.backingW * fit.backingH).toBeLessThanOrEqual(MAX_PX);
		expect([fit.screenW, fit.screenH]).toEqual([5000, 4001]);
		expect(fitBand({ x: 0, y: 0, w: 2000, h: 1500 }, 1, 2, MAX_PX)?.budgetCut).toBe(false);
	});

	it("an empty box has no fit", () => {
		expect(fitBand({ x: 0, y: 0, w: 0.2, h: 50 }, 1, 2, MAX_PX)).toBeNull();
	});
});

describe("where the band covers", () => {
	it("the view plus a quarter of it per side, held between the note band's floor and ceiling, in screen px", () => {
		expect(bandFor({ x0: 0, y0: 0, x1: 1000, y1: 800 }, 1)).toEqual({ x0: -250, y0: -200, x1: 1250, y1: 1000 });
		expect(bandFor({ x0: 0, y0: 0, x1: 500, y1: 400 }, 2)).toEqual({ x0: -125, y0: -100, x1: 625, y1: 500 });
		expect(bandFor({ x0: 0, y0: 0, x1: 4000, y1: 200 }, 1)).toEqual({ x0: -320, y0: -120, x1: 4320, y1: 320 });
		expect(bandFor({ x0: 0.4, y0: 0.6, x1: 999.5, y1: 800.2 }, 1)).toEqual({ x0: -250, y0: -200, x1: 1250, y1: 1001 });
	});

	it("the drawn region is the band cut to the ink's box, or nothing when no ink is inside", () => {
		const band = { x0: -250, y0: -200, x1: 1250, y1: 1000 };
		expect(bandRegion(band, { x0: 10.5, y0: 20.2, x1: 300.1, y1: 400.9 })).toEqual({ x0: 10, y0: 20, x1: 301, y1: 401 });
		expect(bandRegion(band, { x0: -900, y0: 0, x1: 5000, y1: 50 })).toEqual({ x0: -250, y0: 0, x1: 1250, y1: 50 });
		expect(bandRegion(band, { x0: 2000, y0: 0, x1: 2100, y1: 50 })).toBeNull();
		expect(bandRegion(band, null)).toBeNull();
	});

	it("a region grows to whole layout px: it still covers all it did, by less than one more a side, and a ratio a hair off 2 leaves it", () => {
		const r = { x0: -305, y0: 3, x1: 166, y1: 45 };
		for (const dpr of [1.100000023841858, 1.25, 1.5, 1.728, 1.75, 1.8257, 2, 2.000000031789142, 2.625]) {
			const got = wholeLayoutPx(r, dpr);
			for (const k of ["x0", "y0", "x1", "y1"] as const) {
				const grown = (got[k] - r[k]) * dpr * (k.endsWith("0") ? -1 : 1);
				expect(gridDist(got[k] * dpr), `${k} at ${dpr}`).toBeLessThan(1e-9);
				expect(grown, `${k} at ${dpr}: covers`).toBeGreaterThan(-0.011);
				expect(grown, `${k} at ${dpr}: no wider`).toBeLessThan(1);
			}
		}
		expect(wholeLayoutPx(r, 2)).toEqual(r);
		const near = wholeLayoutPx(r, 2.000000031789142);
		for (const k of ["x0", "y0", "x1", "y1"] as const) expect(near[k], k).toBeCloseTo(r[k], 4);
	});

	it("after a settle: redraw on a new zoom, a new device ratio, or a view outside the band; not on a pan inside it", () => {
		const last = { band: { x0: -250, y0: -200, x1: 1250, y1: 1000 }, scale: 1, dpr: 2 };
		const inside = { x0: 100, y0: 100, x1: 1100, y1: 900 };
		expect(bandNeedsRedraw(last, inside, 1, 2)).toBe(false);
		expect(bandNeedsRedraw(last, { x0: 300, y0: 100, x1: 1300, y1: 900 }, 1, 2)).toBe(true);
		expect(bandNeedsRedraw(last, inside, 1.25, 2)).toBe(true);
		expect(bandNeedsRedraw(last, inside, 1, 1.5)).toBe(true);
		expect(bandNeedsRedraw(null, inside, 1, 2)).toBe(true);
	});

	it("the draw transform puts the region's corners on the backing's corners", () => {
		const region = { x0: 10, y0: 20, x1: 301, y1: 401 };
		const fit = fitBand({ x: 0, y: 0, w: 582, h: 762 }, 1, 2, MAX_PX);
		if (!fit) throw new Error("no fit");
		const [a, , , d, e, f] = bandDrawTransform(region, fit);
		expect([region.x0 * a + e, region.y0 * d + f]).toEqual([0, 0]);
		expect([region.x1 * a + e, region.y1 * d + f]).toEqual([fit.backingW, fit.backingH]);
	});
});
