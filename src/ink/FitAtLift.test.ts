/**
 * Fit at the lift: a pen's freehand stroke settles onto a smooth curve, every point under the tolerance from where it
 * was drawn, ends, pressure, time and tilt kept. Anything that goes wrong keeps the stroke as drawn: a point or a
 * tolerance that is not a finite number, depth or work over its cap, or a throw.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

let bboxThrows = false;
vi.mock("./Stroke", async (importOriginal) => {
	const m = await importOriginal<typeof import("./Stroke")>();
	return {
		...m,
		computeBBox: (...a: Parameters<typeof m.computeBBox>) => {
			if (bboxThrows) throw new Error("planted bbox throw");
			return m.computeBBox(...a);
		},
	};
});

import * as Fit from "./FitAtLift";
import { computeBBox, type InkPoint, type InkStroke } from "./Stroke";

afterEach(() => { bboxThrows = false; });

const { fitAtLift, fitStrokeAtLift } = Fit;
const finite = (p: { x: number; y: number }) => Number.isFinite(p.x) && Number.isFinite(p.y);
const gap = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);

/** A hand-like line: a slow wave with a 0.4 unit tremor, pressure, time and tilt that all change along it. */
function wavy(n = 120, step = 1.5): InkPoint[] {
	return Array.from({ length: n }, (_, i) => ({
		x: 10 + i * step,
		y: 50 + 12 * Math.sin(i / 14) + 0.4 * Math.sin(i * 2.7),
		pressure: 0.3 + 0.4 * (i / n),
		t: i * 8,
		tiltX: (i % 7) - 3,
		tiltY: 2 - (i % 5),
	}));
}

/** A zigzag whose swing grows along the line, so every range's worst miss is its last inner point: one-sided splits. */
function oneSided(n: number): InkPoint[] {
	return Array.from({ length: n }, (_, i) => ({ x: i, y: (i % 2 ? 1 : -1) * (i + 1) * 0.5, pressure: 0.5, t: i * 8 }));
}

function stroke(points: InkPoint[], width = 2): InkStroke {
	return { id: "s1", tool: "pen", color: "#112233", width, points, bbox: computeBBox(points, width * 2), createdAt: 1234 };
}

const NO_CAPS = { depth: Infinity, work: Infinity };

describe("the fit keeps every point under the tolerance", () => {
	it.each([[1], [0.25]])("tolerance %s: each point moves less than it, ends exact, count, order, pressure, time and tilt kept", (tol) => {
		const raw = wavy();
		const fit = fitAtLift(raw, tol);
		expect(fit.asDrawn).toBeNull();
		expect(fit.points).toHaveLength(raw.length);
		let moved = 0;
		fit.points.forEach((p, i) => {
			const r = raw[i]!;
			expect(gap(p, r), `point ${i}`).toBeLessThan(tol);
			expect([p.pressure, p.t, p.tiltX, p.tiltY]).toEqual([r.pressure, r.t, r.tiltX, r.tiltY]);
			moved = Math.max(moved, gap(p, r));
		});
		expect(fit.points[0]).toEqual(raw[0]);
		expect(fit.points.at(-1)).toEqual(raw.at(-1));
		// Proof of reach: the tremor was taken out, so the fit ran.
		expect(moved).toBeGreaterThan(tol / 10);
	});

	it("the stroke keeps its id, tool, colour, width and time; its box is taken again by the builder's rule", () => {
		const s = stroke(wavy(), 3);
		const out = fitStrokeAtLift(s, 1);
		expect(out).not.toBe(s);
		expect({ ...out, points: null, bbox: null }).toEqual({ ...s, points: null, bbox: null });
		expect(out.bbox).toEqual(computeBBox(out.points, 3 * 2));
		expect(out.points.some((p, i) => gap(p, s.points[i]!) > 0)).toBe(true);
	});

	it("a stroke under three points comes back as drawn: a tap's dot does not change", () => {
		const dot: InkPoint[] = [{ x: 5, y: 6, pressure: 0.4, t: 0 }, { x: 5, y: 6, pressure: 0.4, t: 9 }];
		expect(fitAtLift(dot, 1).points).toEqual(dot);
		expect(fitAtLift(dot.slice(0, 1), 1).points).toEqual(dot.slice(0, 1));
		const s = stroke(dot);
		expect(JSON.stringify(fitStrokeAtLift(s, 1))).toBe(JSON.stringify(s));
	});
});

describe("a safe lift: anything that goes wrong keeps the stroke as drawn", () => {
	it.each([
		["x is NaN", { x: NaN }],
		["y is Infinity", { y: Infinity }],
		["x is -Infinity", { x: -Infinity }],
	] as const)("a point in that is not finite (%s): the stroke as drawn, before any fit work, and nothing non-finite made", (_name, bad) => {
		const pts = wavy();
		pts[40] = { ...pts[40]!, ...bad };
		const s = stroke(pts);
		const fit = fitAtLift(pts, 1);
		expect(fit.asDrawn).toBe("bad-in");
		expect(fit.work.evals).toBe(0);
		expect(fit.points).toBe(pts);
		expect(fitStrokeAtLift(s, 1)).toBe(s);
		// Only the drawn point itself is not finite.
		expect(fit.points.filter((p) => !finite(p))).toHaveLength(1);
	});

	it.each([[Infinity], [NaN], [0], [-1]])("a tolerance of %s: the stroke as drawn, before any fit work", (tol) => {
		const s = stroke(wavy());
		const fit = fitAtLift(s.points, tol);
		expect(fit.asDrawn).toBe("bad-in");
		expect(fit.work.evals).toBe(0);
		expect(fitStrokeAtLift(s, tol)).toBe(s);
	});

	it("a miss that is not a number is the worst miss, never 0: a curve built on a bad number is never written", () => {
		const d = [{ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 2, y: 0 }, { x: 3, y: 1 }];
		const z = { a: { x: 0, y: 0 }, b: { x: NaN, y: 0 }, c: { x: 2, y: 0 }, d: { x: 3, y: 1 } };
		const w = Fit.worst(d, 0, 3, z, [0, 0.3, 0.6, 1]);
		expect(w.err).toBe(Infinity);
		expect(w.split).toBeGreaterThan(0);
		expect(w.split).toBeLessThan(3);
	});

	it("depth over its cap: the stroke as drawn; the same stroke with no cap fits deeper than the cap", () => {
		const s = stroke(oneSided(200));
		const free = fitAtLift(s.points, 1, NO_CAPS);
		expect(free.asDrawn).toBeNull();
		expect(free.work.depth).toBeGreaterThan(10);
		const capped = fitAtLift(s.points, 1, { depth: 10, work: Infinity });
		expect(capped.asDrawn).toBe("depth");
		expect(capped.points).toBe(s.points);
		expect(fitStrokeAtLift(s, 1, { depth: 10, work: Infinity })).toBe(s);
	});

	it("work over its cap: the stroke as drawn; the same stroke with no cap takes more point evaluations than the cap", () => {
		const s = stroke(wavy(400));
		const free = fitAtLift(s.points, 0.05, NO_CAPS);
		expect(free.asDrawn).toBeNull();
		expect(free.work.evals).toBeGreaterThan(500);
		const capped = fitAtLift(s.points, 0.05, { depth: Infinity, work: 500 });
		expect(capped.asDrawn).toBe("work");
		expect(capped.points).toBe(s.points);
		expect(fitStrokeAtLift(s, 0.05, { depth: Infinity, work: 500 })).toBe(s);
	});

	it("a throw: the stroke as drawn, and the call returns", () => {
		const s = stroke(wavy());
		bboxThrows = true;
		let out: InkStroke | undefined;
		expect(() => { out = fitStrokeAtLift(s, 1); }).not.toThrow();
		expect(out).toBe(s);
	});

	it("a throw inside the fit (a point that throws on its second read, past the entry check): the stroke as drawn, and the call returns", () => {
		const pts = wavy();
		const y = pts[30]!.y;
		let reads = 0;
		Object.defineProperty(pts[30]!, "y", { get() { if (++reads > 1) throw new Error("planted point throw"); return y; } });
		const fit = fitAtLift(pts, 1);
		expect(fit.asDrawn, "the throw came before the fit, not inside it").toBe("throw");
		expect(fit.points).toBe(pts);
		reads = 0;
		const s = { ...stroke(wavy()), points: pts };
		let out: InkStroke | undefined;
		expect(() => { out = fitStrokeAtLift(s, 1); }).not.toThrow();
		expect(out).toBe(s);
	});

	it("with the shipped caps, a 5000 point stroke that splits one-sided every time is kept as drawn", () => {
		const s = stroke(oneSided(5000));
		const fit = fitAtLift(s.points, 1);
		expect(fit.asDrawn === "depth" || fit.asDrawn === "work").toBe(true);
		expect(fitStrokeAtLift(s, 1)).toBe(s);
	});

	it("with the shipped caps, a 200 point one-sided zigzag goes past the depth cap and is kept as drawn", () => {
		const s = stroke(oneSided(200));
		const fit = fitAtLift(s.points, 1);
		expect(fit.asDrawn).toBe("depth");
		expect(fit.work.depth).toBe(65);
		expect(fit.points).toBe(s.points);
		expect(fitStrokeAtLift(s, 1)).toBe(s);
	});

	it("with the shipped caps, a 40,000 point wave under the depth cap goes past the work cap and is kept as drawn", () => {
		const s = stroke(wavy(40_000));
		const free = fitAtLift(s.points, 0.01, { depth: 64, work: Infinity });
		expect(free.asDrawn, "the wave needs the depth cap to stay out of it").toBeNull();
		expect(free.work.depth).toBeLessThan(64);
		expect(free.work.evals).toBeGreaterThan(500_000);
		expect(free.work.evals).toBeLessThan(2_000_000);
		const fit = fitAtLift(s.points, 0.01);
		expect(fit.asDrawn).toBe("work");
		expect(fit.points).toBe(s.points);
		expect(fitStrokeAtLift(s, 0.01)).toBe(s);
	});
});
