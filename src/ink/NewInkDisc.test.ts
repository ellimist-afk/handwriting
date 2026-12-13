import { afterEach, describe, expect, it } from "vitest";
import type { CameraState } from "../camera/coordinates";
import { setInkShaping } from "./InkShape";
import { DEFAULT_PEN, type PenStyle } from "./PenStyle";
import type { InkStroke } from "./Stroke";
import { StrokeBuilder } from "./StrokeBuilder";
import type { StrokeWidthMode } from "./StrokeWidth";
import { drawStroke, ribbonCacheStats } from "./StrokeRenderer";
import { TailRenderer } from "./TailRenderer";
import { WetInkRenderer } from "./WetInkRenderer";

/** Older ink paints call for call as before; new ink above 100% takes the thin disc on note paints only. */

const CAM: CameraState = { x: 0, y: 0, zoom: 1 };
type Call = readonly unknown[];
type Floor = { backing: number; dpr: number } | undefined;

afterEach(() => setInkShaping(true));

/** A context that records every call and every property set, in order. */
function recCtx(): { ctx: CanvasRenderingContext2D; calls: Call[] } {
	const calls: Call[] = [];
	const canvas = { width: 800, height: 600 };
	const ctx = new Proxy({} as CanvasRenderingContext2D, {
		get(_t, prop) {
			if (prop === "canvas") return canvas;
			if (prop === "getTransform") return () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 });
			if (prop === "getContextAttributes") return () => ({ desynchronized: false });
			return (...args: unknown[]) => void calls.push([String(prop), ...args]);
		},
		set(_t, prop, value) {
			calls.push([`=${String(prop)}`, value]);
			return true;
		},
	});
	return { ctx, calls };
}

/** A stroke from the builder: samples at 8 ms, pressure rising then falling. */
function built(tool: "pen" | "highlighter", width: number, samples: readonly (readonly [number, number])[], widthMode?: StrokeWidthMode, device?: "mouse"): InkStroke {
	const b = new StrokeBuilder(tool, "#123456", width, undefined, device, widthMode);
	b.start(0);
	samples.forEach(([x, y], i) => b.add(x, y, 0.2 + 0.6 * Math.sin((Math.PI * i) / Math.max(1, samples.length - 1)), i * 8));
	return b.finish()!;
}

/** The same stroke as older builds saved it: no generation key. */
function older(s: InkStroke): InkStroke {
	const rest: InkStroke & { gen?: number } = { ...s };
	delete rest.gen;
	return rest;
}

const BENT: readonly (readonly [number, number])[] = [[10, 10], [11, 10], [12, 10.5], [12.5, 11.5], [12.5, 12.5], [12, 13.5], [11, 14], [9, 14.2]];
const LONG: readonly (readonly [number, number])[] = [[0, 0], [600, 40], [1200, 0], [1900, 60]];

/** Older strokes of every kind the builder makes. */
const OLDER: readonly (readonly [string, () => InkStroke])[] = [
	["thin pressure pen", () => older(built("pen", 0.1, BENT))],
	["pressure pen 2.2", () => older(built("pen", 2.2, BENT))],
	["uniform pen 0.2", () => older(built("pen", 0.2, BENT, "uniform"))],
	["highlighter 6", () => older(built("highlighter", 6, BENT))],
	["mouse 0.1", () => older(built("pen", 0.1, BENT, undefined, "mouse"))],
	["tap 0.2", () => older(built("pen", 0.2, [[5, 5]]))],
];

/** Note paints at these screens, and no floor (export, PDF, slides, pen lab, clipboard). */
const FLOORS: readonly (readonly [string, Floor])[] = [
	["no floor", undefined],
	["backing 0.5 dpr 2", { backing: 0.5, dpr: 2 }],
	["backing 2 dpr 2", { backing: 2, dpr: 2 }],
	["backing 3 dpr 2", { backing: 3, dpr: 2 }],
	["backing 6 dpr 2", { backing: 6, dpr: 2 }],
	["backing 16 dpr 2", { backing: 16, dpr: 2 }],
	["backing 9.8 dpr 2 (trimmed 800%)", { backing: 9.8, dpr: 2 }],
	["backing 8 dpr 1", { backing: 8, dpr: 1 }],
	["backing 24 dpr 3", { backing: 24, dpr: 3 }],
];

function paint(s: InkStroke, floor: Floor, cam = CAM, cache = false): Call[] {
	const { ctx, calls } = recCtx();
	drawStroke(ctx, cam, s, undefined, true, cache, floor);
	return calls;
}

/** Each record as its call count and the first 32 hex of the SHA-256 of its calls as JSON. */
async function digests(recs: Record<string, Call[]>): Promise<Record<string, string>> {
	const out: Record<string, string> = {};
	for (const [key, calls] of Object.entries(recs)) {
		const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(calls)));
		const hex = Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, "0")).join("");
		out[key] = `${calls.length}:${hex.slice(0, 32)}`;
	}
	return out;
}

describe("older ink paints call for call as the build before", () => {
	it("every kind, every note screen and no floor, shaping on and off, plus the bounded long-path route", async () => {
		const recs: Record<string, Call[]> = {};
		for (const shaping of [true, false]) {
			setInkShaping(shaping);
			for (const [kind, make] of OLDER) {
				for (const [screen, floor] of FLOORS) recs[`${shaping ? "shaped" : "flat"} | ${kind} | ${screen}`] = paint(make(), floor);
			}
			const long = older(built("pen", 0.1, LONG));
			recs[`${shaping ? "shaped" : "flat"} | long path at zoom 10 | backing 16 dpr 2`] = paint(long, { backing: 16, dpr: 2 }, { x: 0, y: 0, zoom: 10 });
		}
		expect(await digests(recs)).toMatchSnapshot();
	});

	it("the cached ribbon paints older ink the same as a fresh one", () => {
		const s = older(built("pen", 0.1, BENT));
		const fresh = paint(s, { backing: 16, dpr: 2 });
		expect(paint(s, { backing: 16, dpr: 2 }, CAM, true)).toEqual(fresh);
		expect(paint(s, { backing: 16, dpr: 2 }, CAM, true)).toEqual(fresh);
	});
});

/** A canvas whose 2D context is `ctx`, on a dpr 2 window. */
function canvasOf(ctx: CanvasRenderingContext2D): HTMLCanvasElement {
	const win = { devicePixelRatio: 2, CSS: { supports: (p: string) => p === "translate" } };
	return { width: 800, height: 600, style: {}, ownerDocument: { defaultView: win }, getContext: () => ctx } as unknown as HTMLCanvasElement;
}

const PEN: PenStyle = { ...DEFAULT_PEN, color: "#000", baseWidth: 0.1 };

/** One live stroke on a surface with no inline band (PDF, slides, pen lab): wet strip, head, end cut, finish. */
function liveOffNote(backing: number, samples: readonly (readonly [number, number])[]): Call[] {
	const wetRec = recCtx(), tailRec = recCtx();
	const wet = new WetInkRenderer(canvasOf(wetRec.ctx), false);
	wet.smooth = true;
	wet.applyDpr(backing);
	const tail = new TailRenderer(canvasOf(tailRec.ctx));
	tail.applyDpr(backing);
	const b = new StrokeBuilder("pen", "#000", PEN.baseWidth);
	b.start(0);
	let started = false;
	samples.forEach(([x, y], i) => {
		const p = b.add(x, y, 0.5, i * 8);
		if (!p) return;
		if (!started) { wet.beginStroke(p, PEN); started = true; } else wet.appendPoint(CAM, PEN, p);
	});
	const head = wet.head();
	if (head) tail.drawHead(CAM, PEN, head.from, head.to, head.pressure, wet.liveHalfWidth(PEN, head.pressure));
	const end = wet.stripEnd();
	if (end) tail.cutDisc(CAM, end);
	wet.finishStroke(CAM, PEN);
	return [...wetRec.calls, ["tail"], ...tailRec.calls];
}

describe("off the note, live ink paints call for call as the build before", () => {
	it("wet strip, head and end cut with no inline band, shaping on and off", async () => {
		const recs: Record<string, Call[]> = {};
		for (const shaping of [true, false]) {
			setInkShaping(shaping);
			for (const backing of [16, 6, 2]) recs[`${shaping ? "shaped" : "flat"} | backing ${backing}`] = liveOffNote(backing, BENT);
		}
		expect(await digests(recs)).toMatchSnapshot();
	});
});

const arcs = (calls: Call[]) => calls.filter(c => c[0] === "arc").map(c => c[3] as number);

describe("new ink", () => {
	it("every stroke the builder makes is saved as new ink, taps included", () => {
		expect(built("pen", 0.1, BENT).gen).toBe(1);
		expect(built("highlighter", 6, BENT).gen).toBe(1);
		expect(built("pen", 0.1, BENT, undefined, "mouse").gen).toBe(1);
		expect(built("pen", 0.2, [[5, 5]]).gen).toBe(1);
	});

	for (const shaping of [true, false]) {
		for (const [kind, widthMode, device] of [["pressure pen", undefined, undefined], ["uniform pen", "uniform", undefined], ["mouse", undefined, "mouse"]] as const) {
			it(`a hairline new ${kind} at 800% (${shaping ? "shaped" : "flat"}): every end and joint disc is 0.5 css px across or less`, () => {
				setInkShaping(shaping);
				const s = built("pen", 0.02, BENT, widthMode, device);
				const r = arcs(paint(s, { backing: 16, dpr: 2 }));
				expect(r.length).toBeGreaterThan(1);
				// A 0.02 line is under 0.5 css px wide at backing 16 over dpr 2 at any pressure, so 0.5 css px is the limit.
				for (const x of r) expect(2 * x * 8).toBeLessThanOrEqual(0.5 + 1e-9);
			});
		}
	}

	it("a hairline new pen at 800% keeps the thin discs through the ribbon cache, missed then hit, and on the long-path route", () => {
		const screen = { backing: 16, dpr: 2 };
		const thin = (calls: Call[], route: string) => {
			const r = arcs(calls);
			expect(r.length, route).toBeGreaterThan(1);
			for (const x of r) expect(2 * x * 8, route).toBeLessThanOrEqual(0.5 + 1e-9);
		};
		const s = built("pen", 0.02, BENT);
		const before = ribbonCacheStats();
		thin(paint(s, screen, CAM, true), "cache miss");
		const missed = ribbonCacheStats();
		thin(paint(s, screen, CAM, true), "cache hit");
		const hit = ribbonCacheStats();
		expect([missed.misses - before.misses, hit.hits - missed.hits]).toEqual([1, 1]);
		// The bent hairline stays on screen; one far point takes the ribbon past the raster limit.
		const long = built("pen", 0.02, [...BENT, [17000, 14]]);
		for (const route of ["long path, cache miss", "long path, cache hit"]) {
			const calls = paint(long, screen, CAM, true);
			expect(calls.some(c => c[0] === "clip"), route).toBe(true);
			thin(calls, route);
		}
	});

	it("the same stroke as older ink keeps the 0.25 disc at 800%", () => {
		const r = arcs(paint(older(built("pen", 0.1, BENT)), { backing: 16, dpr: 2 }));
		expect(r.length).toBeGreaterThan(1);
		for (const x of r) expect(x).toBe(0.25);
	});

	it("off the note (no floor) a new stroke paints call for call as older ink", () => {
		for (const [, make] of OLDER) {
			const s = make();
			expect(paint({ ...s, gen: 1 }, undefined)).toEqual(paint(s, undefined));
		}
	});

	it("at 100% and below a new stroke paints call for call as older ink", () => {
		for (const floor of [{ backing: 2, dpr: 2 }, { backing: 1, dpr: 2 }, { backing: 0.5, dpr: 2 }, { backing: 1, dpr: 1 }]) {
			for (const [, make] of OLDER) {
				const s = make();
				expect(paint({ ...s, gen: 1 }, floor)).toEqual(paint(s, floor));
			}
		}
	});

	it("a new tap keeps the 0.25 dot at every zoom", () => {
		const tap = built("pen", 0.2, [[5, 5]]);
		for (const backing of [16, 6, 2, 1]) {
			const r = arcs(paint(tap, { backing, dpr: 2 }));
			expect(r.length).toBeGreaterThan(0);
			for (const x of r) expect(x).toBe(0.25);
		}
	});

	it("a generation this build does not read paints as older ink", () => {
		const s = older(built("pen", 0.1, BENT));
		for (const gen of [0, -1, 1.5, Number.NaN]) expect(paint({ ...s, gen }, { backing: 16, dpr: 2 })).toEqual(paint(s, { backing: 16, dpr: 2 }));
		expect(paint({ ...s, gen: 2 }, { backing: 16, dpr: 2 })).toEqual(paint({ ...s, gen: 1 }, { backing: 16, dpr: 2 }));
	});
});
