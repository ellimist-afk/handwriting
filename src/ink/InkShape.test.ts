import { afterEach, describe, expect, it } from "vitest";
import {
	IncrementalShaper,
	PEN_SHAPE,
	ShapeParams,
	applyEndTaper,
	flattenStrokeShaped,
	shapedHalfWidths,
} from "./InkShape";
import { flattenStroke } from "./Ribbon";
import { DEFAULT_PEN, setPressureSensitivity, widthForPressure } from "./PenStyle";
import { InkPoint } from "./Stroke";

const NEUTRAL: ShapeParams = {
	pressureAlpha: 1,
	velocityAlpha: 1,
	thinningK: 0,
	minVelocityFactor: 1,
	taperWidths: 0,
	taperMaxShare: 0,
	tipFloor: 1,
	liftHoldRatio: 0,
	exp7TipTaper: false,
	edgeSlope: Number.POSITIVE_INFINITY,
};

function line(n: number, spacing: number, dtMs: number, pressure = 0.5): InkPoint[] {
	const out: InkPoint[] = [];
	for (let i = 0; i < n; i++) {
		out.push({ x: i * spacing, y: 0, pressure, t: i * dtMs });
	}
	return out;
}

afterEach(() => setPressureSensitivity(true));

describe("shapedHalfWidths — pressure filtering and velocity thinning", () => {
	it("is deterministic: same samples, same widths", () => {
		const pts = line(30, 2, 5, 0.6);
		expect(shapedHalfWidths(pts, DEFAULT_PEN)).toEqual(shapedHalfWidths(pts, DEFAULT_PEN));
	});

	it("neutral parameters reproduce the unshaped width law exactly", () => {
		const pts = line(10, 2, 5, 0.7);
		const hws = shapedHalfWidths(pts, DEFAULT_PEN, NEUTRAL);
		for (const hw of hws) {
			expect(hw).toBeCloseTo(widthForPressure(DEFAULT_PEN, 0.7) / 2, 10);
		}
	});

	it("a fast stroke comes out thinner than a slow one", () => {
		const slow = shapedHalfWidths(line(30, 0.5, 5), DEFAULT_PEN);
		const fast = shapedHalfWidths(line(30, 10, 5), DEFAULT_PEN);
		expect(fast[29]!).toBeLessThan(slow[29]!);
	});

	it("thinning bottoms out at the velocity floor", () => {
		const absurd = shapedHalfWidths(line(30, 1000, 1), DEFAULT_PEN);
		const floor = (widthForPressure(DEFAULT_PEN, 0.5) / 2) * PEN_SHAPE.minVelocityFactor;
		expect(absurd[29]!).toBeGreaterThanOrEqual(floor * 0.99);
	});

	it("damps a single-sample pressure spike instead of printing it", () => {
		const pts = line(10, 2, 5, 0.5);
		pts[5]!.pressure = 1;
		const hws = shapedHalfWidths(pts, DEFAULT_PEN);
		const raw = widthForPressure(DEFAULT_PEN, 1) / 2;
		const base = hws[4]!;
		expect(hws[5]!).toBeGreaterThan(base);
		expect(hws[5]! - base).toBeLessThan(raw - base);
	});
});

describe("applyEndTaper — tips, not blunt caps", () => {
	function ribbon(n: number, spacing: number, hw: number) {
		const out = [];
		for (let i = 0; i < n; i++) out.push({ x: i * spacing, y: 0, hw });
		return out;
	}

	it("pulls both ends down toward the tip floor and leaves the middle alone", () => {
		const pts = ribbon(101, 1, 2);
		applyEndTaper(pts, DEFAULT_PEN, PEN_SHAPE);
		expect(pts[0]!.hw).toBeCloseTo(2 * PEN_SHAPE.tipFloor, 6);
		expect(pts[100]!.hw).toBeCloseTo(2 * PEN_SHAPE.tipFloor, 6);
		expect(pts[50]!.hw).toBeCloseTo(2, 6);
	});

	it("widens monotonically away from each tip", () => {
		const pts = ribbon(101, 1, 2);
		applyEndTaper(pts, DEFAULT_PEN, PEN_SHAPE);
		for (let i = 1; i < 8; i++) expect(pts[i]!.hw).toBeGreaterThanOrEqual(pts[i - 1]!.hw);
		for (let i = 93; i < 100; i++) expect(pts[i + 1]!.hw).toBeLessThanOrEqual(pts[i]!.hw);
	});

	it("a short stroke tapers over its capped share, never to nothing", () => {
		const pts = ribbon(11, 0.5, 2);
		applyEndTaper(pts, DEFAULT_PEN, PEN_SHAPE);
		for (const p of pts) expect(p.hw).toBeGreaterThan(0);
		expect(pts[5]!.hw).toBeGreaterThan(pts[0]!.hw);
	});

	it("leaves a tap alone: a ribbon of two ends is not a line", () => {
		const pts = [
			{ x: 0, y: 0, hw: 1.1 },
			{ x: 0.8, y: 0, hw: 1.1 },
		];
		applyEndTaper(pts, DEFAULT_PEN, PEN_SHAPE);
		expect(pts[0]!.hw).toBe(1.1);
		expect(pts[1]!.hw).toBe(1.1);
	});

	it("leaves a tap alone whatever the ribbon resolution", () => {
		const pts = [
			{ x: 0, y: 0, hw: 1.1 },
			{ x: 0.4, y: 0, hw: 1.1 },
			{ x: 0.8, y: 0, hw: 1.1 },
		];
		applyEndTaper(pts, DEFAULT_PEN, PEN_SHAPE);
		expect(pts.map((p) => p.hw)).toEqual([1.1, 1.1, 1.1]);
	});

	it("still tapers a narrow endpoint as soon as the stroke is longer than the nib", () => {
		const pts = [
			{ x: 0, y: 0, hw: 0.2 },
			{ x: 1.5, y: 0, hw: 1.1 },
			{ x: 3, y: 0, hw: 0.2 },
		];
		applyEndTaper(pts, DEFAULT_PEN, PEN_SHAPE);
		expect(pts[0]!.hw).toBeLessThan(0.2);
		expect(pts[2]!.hw).toBeLessThan(0.2);
	});

	it("leaves a dot (single point) untouched", () => {
		const pts = [{ x: 0, y: 0, hw: 2 }];
		applyEndTaper(pts, DEFAULT_PEN, PEN_SHAPE);
		expect(pts[0]!.hw).toBe(2);
	});

	it("preserves the historical geometric endpoint floor while pressure is ON", () => {
		const pts = [
			{ x: 0, y: 0, hw: 0.2 },
			{ x: 10, y: 0, hw: 1 },
			{ x: 20, y: 0, hw: 0.8 },
		];
		applyEndTaper(pts, DEFAULT_PEN, PEN_SHAPE);
		expect(pts[0]!.hw).toBeCloseTo(0.2 * PEN_SHAPE.tipFloor, 12);
		expect(pts[2]!.hw).toBeCloseTo(0.8 * PEN_SHAPE.tipFloor, 12);
	});

	it("preserves the historical geometric endpoint floor while pressure is OFF", () => {
		setPressureSensitivity(false);
		const pts = [
			{ x: 0, y: 0, hw: 0.2 },
			{ x: 10, y: 0, hw: 1 },
			{ x: 20, y: 0, hw: 0.8 },
		];
		applyEndTaper(pts, DEFAULT_PEN, PEN_SHAPE);
		expect(pts[0]!.hw).toBeCloseTo(0.2 * PEN_SHAPE.tipFloor, 12);
		expect(pts[2]!.hw).toBeCloseTo(0.8 * PEN_SHAPE.tipFloor, 12);
	});
});

describe("flattenStrokeShaped — the committed geometry", () => {
	it("neutral parameters reproduce flattenStroke's geometry", () => {
		const pts = line(20, 3, 5, 0.5);
		const unshaped = flattenStroke(pts, DEFAULT_PEN, 1);
		const shaped = flattenStrokeShaped(pts, DEFAULT_PEN, 1, NEUTRAL);
		expect(shaped.length).toBe(unshaped.length);
		for (let i = 0; i < unshaped.length; i++) {
			expect(shaped[i]!.x).toBeCloseTo(unshaped[i]!.x, 10);
			expect(shaped[i]!.y).toBeCloseTo(unshaped[i]!.y, 10);
			expect(shaped[i]!.hw).toBeCloseTo(unshaped[i]!.hw, 10);
		}
	});

	it("with pen shaping, the ends are thinner than the middle", () => {
		const pts = line(40, 3, 5, 0.5);
		const shaped = flattenStrokeShaped(pts, DEFAULT_PEN, 1);
		const mid = shaped[Math.floor(shaped.length / 2)]!.hw;
		expect(shaped[0]!.hw).toBeLessThan(mid);
		expect(shaped[shaped.length - 1]!.hw).toBeLessThan(mid);
	});

	it("tapers a constant high-pressure start to the historical tip floor", () => {
		const pts = line(40, 3, 5, 1);
		const shaped = flattenStrokeShaped(pts, DEFAULT_PEN, 1);
		expect(shaped[0]!.hw).toBeCloseTo(
			(widthForPressure(DEFAULT_PEN, 1) / 2) * PEN_SHAPE.tipFloor,
			10
		);
	});

	it("erases raw pressure from the full OFF ribbon, while ON still responds", () => {
		const low = line(24, 3, 5, 0.06);
		const high = line(24, 3, 5, 0.959);
		expect(flattenStrokeShaped(low, DEFAULT_PEN, 1)).not.toEqual(
			flattenStrokeShaped(high, DEFAULT_PEN, 1)
		);
		setPressureSensitivity(false);
		expect(flattenStrokeShaped(low, DEFAULT_PEN, 1)).toEqual(
			flattenStrokeShaped(high, DEFAULT_PEN, 1)
		);
	});
});

describe("IncrementalShaper — the wet layer speaks the same law", () => {
	it("matches shapedHalfWidths sample for sample, apart from the taper", () => {
		const pts = line(25, 2, 5, 0.6);
		const whole = shapedHalfWidths(pts, DEFAULT_PEN);
		const inc = new IncrementalShaper({ ...PEN_SHAPE, tipFloor: 1, taperWidths: 0 });
		inc.reset(pts[0], DEFAULT_PEN);
		const got = [whole[0]!];
		for (let i = 1; i < pts.length; i++) got.push(inc.push(DEFAULT_PEN, pts[i]!));
		for (let i = 1; i < pts.length; i++) {
			expect(got[i]!).toBeCloseTo(whole[i]!, 10);
		}
	});

	it.each([true, false])("preserves the historical wet start taper with pressure=%s", (on) => {
		setPressureSensitivity(on);
		const pts = line(25, 0.5, 5, 0.6);
		const inc = new IncrementalShaper();
		inc.reset(pts[0], DEFAULT_PEN);
		const hws: number[] = [];
		for (let i = 1; i < pts.length; i++) hws.push(inc.push(DEFAULT_PEN, pts[i]!));
		expect(hws[0]!).toBeLessThan(hws[hws.length - 1]!);
	});
});
