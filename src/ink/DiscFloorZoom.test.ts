import { afterEach, describe, expect, it } from "vitest";
import type { CameraState } from "../camera/coordinates";
import { backingScale, MAX_ZOOM_BACKING } from "../inline/ZoomScale";
import type { RibbonPt } from "./Ribbon";
import { fillRibbon, isDot } from "./RibbonRenderer";
import { STROKE_GEN, type InkStroke } from "./Stroke";
import { TailRenderer } from "./TailRenderer";
import { DEFAULT_PEN, type PenStyle } from "./PenStyle";
import { setInkShaping } from "./InkShape";
import { StrokeBuilder } from "./StrokeBuilder";
import type { StrokeWidthMode } from "./StrokeWidth";
import { drawStroke } from "./StrokeRenderer";
import { WetInkRenderer } from "./WetInkRenderer";

/** End and joint discs of a thin stroke above 100% zoom, against the line's own width on screen. */

const CAM: CameraState = { x: 0, y: 0, zoom: 1 };
type Arc = { x: number; y: number; r: number };

afterEach(() => setInkShaping(true));

/** A context that records every arc; all other calls are no-ops. */
function arcCtx(dpr = 2, width = 1, height = 1, arcs: Arc[] = []): { ctx: CanvasRenderingContext2D; arcs: Arc[]; canvas: HTMLCanvasElement } {
	const ctx = new Proxy({} as CanvasRenderingContext2D, {
		get(_t, prop) {
			if (prop === "arc") return (x: number, y: number, r: number) => void arcs.push({ x, y, r });
			if (prop === "getContextAttributes") return () => ({ desynchronized: false });
			return () => undefined;
		},
		set() { return true; },
	});
	const win = { devicePixelRatio: dpr, CSS: { supports: (p: string) => p === "translate" } };
	const canvas = { width, height, style: {}, ownerDocument: { defaultView: win }, getContext: () => ctx } as unknown as HTMLCanvasElement;
	return { ctx, arcs, canvas };
}

/** A thin bent line: hw 0.05 world, so 0.8 css px wide at 800% (backing 16, dpr 2). */
function thinBent(hw = 0.05): RibbonPt[] {
	return [
		{ x: 10, y: 10, hw }, { x: 12, y: 10, hw }, { x: 13, y: 12, hw }, { x: 13, y: 14, hw }, { x: 11, y: 15, hw },
	];
}

/** The base painter's radius for a point: max(0.25, hw x zoom). */
const baseR = (hw: number) => Math.max(0.25, hw * CAM.zoom);
const onScreen = (r: number, backing: number, dpr: number) => 2 * r * (backing / dpr);
const bound2 = (hw: number, backing: number, dpr: number) => Math.max(2 * hw * (backing / dpr), 0.5);

/** A thin pen: 0.1 world wide at full pressure, so every half-width is 0.05 or less. */
const THIN: PenStyle = { ...DEFAULT_PEN, color: "#000", baseWidth: 0.1 };
/** Samples of a bent stroke, each a whole builder step or more from the last. */
const SAMPLES: readonly (readonly [number, number])[] = [[10, 10], [11, 10], [12, 10.5], [12.5, 11.5], [12.5, 12.5], [12, 13.5], [11, 14]];

type Live = { wet: Arc[]; head: Arc[]; cut: Arc[]; kept: Arc[]; stroke: InkStroke };

/**
 * One stroke the way the inline band paints it: builder samples into the wet strip and the live head on the band's
 * backing (`inline`), or on a plain surface with no band (`inline` false), then the saved stroke through the committed
 * painter with the band's floor. `samples` of length 1 is a tap.
 */
function paintLive(backing: number, dpr: number, raster: number, smoothed: boolean, samples = SAMPLES, inline = true): Live {
	setInkShaping(smoothed);
	const cssW = 400, cssH = 900;
	const wetRec = arcCtx(dpr, Math.round(cssW * backing), Math.round(cssH * backing));
	const tileRec = arcCtx(dpr, 1, 1, wetRec.arcs);
	const wet = new WetInkRenderer(wetRec.canvas, false);
	wet.smooth = true;
	wet.applyDpr(backing);
	if (inline) wet.configureWetTile(tileRec.canvas, cssW, cssH, backing, raster, false);
	const builder = new StrokeBuilder("pen", "#000", THIN.baseWidth, undefined, undefined, "uniform");
	builder.start(0);
	let started = false;
	let t = 0;
	for (const [x, y] of samples) {
		const p = builder.add(x, y, 0.5, t += 8);
		if (!p) continue;
		if (!started) { wet.beginStroke(p, THIN); started = true; } else wet.appendPoint(CAM, THIN, p);
	}
	const headRec = arcCtx(dpr, Math.round(cssW * backing), Math.round(cssH * backing));
	const tail = new TailRenderer(headRec.canvas);
	tail.applyDpr(backing);
	if (inline) tail.configureInlineBacking(cssW, cssH, backing, raster, false);
	const head = wet.head();
	const first = builder.lastPoint!;
	if (samples.length === 1) tail.drawHead(CAM, THIN, { x: first.x, y: first.y }, { x: first.x, y: first.y }, 0.5, wet.contactHalfWidth(THIN, 0.5));
	else if (head) tail.drawHead(CAM, THIN, head.from, head.to, head.pressure, wet.liveHalfWidth(THIN, head.pressure));
	const cutRec = arcCtx(dpr, Math.round(cssW * backing), Math.round(cssH * backing));
	const cutTail = new TailRenderer(cutRec.canvas);
	cutTail.applyDpr(backing);
	if (inline) cutTail.configureInlineBacking(cssW, cssH, backing, raster, false);
	const end = wet.stripEnd();
	if (end) cutTail.cutDisc(CAM, end);
	wet.finishStroke(CAM, THIN);
	const stroke = builder.finish()!;
	const keptRec = arcCtx(dpr);
	drawStroke(keptRec.ctx, CAM, stroke, undefined, true, false, { backing, dpr });
	return { wet: wetRec.arcs, head: headRec.arcs, cut: cutRec.arcs, kept: keptRec.arcs, stroke };
}

/** The disc floor the fix paints at a backing and dpr, in canvas px. */
const floorAt = (backing: number, dpr: number) => (backing / dpr > 1 ? 0.25 / (backing / dpr) : 0.25);

describe("above 100%, new ink's end and joint discs are no wider on screen than the line or 0.5 css px", () => {
	for (const backing of [16, 6, 2.2]) {
		for (const perSegment of [true, false]) {
			it(`committed ribbon, backing ${backing} dpr 2, ${perSegment ? "raw" : "smoothed"} path: ends`, () => {
				const { ctx, arcs } = arcCtx();
				const pts = thinBent();
				fillRibbon(ctx, CAM, pts, "#000", perSegment, { backing, dpr: 2 }, false, { backing, dpr: 2 });
				const ends = arcs.filter(a => (a.x === 10 && a.y === 10) || (a.x === 11 && a.y === 15));
				expect(ends.length).toBe(2);
				for (const a of ends) expect(onScreen(a.r, backing, 2)).toBeLessThanOrEqual(bound2(0.05, backing, 2) + 1e-9);
			});
		}
		it(`committed raw ribbon, backing ${backing} dpr 2: joints`, () => {
			const { ctx, arcs } = arcCtx();
			fillRibbon(ctx, CAM, thinBent(), "#000", true, { backing, dpr: 2 }, false, { backing, dpr: 2 });
			const joints = arcs.filter(a => !((a.x === 10 && a.y === 10) || (a.x === 11 && a.y === 15)));
			expect(joints.length).toBe(3);
			for (const a of joints) expect(onScreen(a.r, backing, 2)).toBeLessThanOrEqual(bound2(0.05, backing, 2) + 1e-9);
		});
	}
	it("the live head on an 800% inline tail: both discs", () => {
		const { arcs, canvas } = arcCtx(2);
		const tail = new TailRenderer(canvas);
		tail.configureInlineBacking(200, 200, 16, 8, true);
		tail.drawHead(CAM, DEFAULT_PEN, { x: 10, y: 10 }, { x: 12, y: 11 }, 0.1, 0.05);
		expect(arcs.length).toBe(2);
		for (const a of arcs) expect(onScreen(a.r, 16, 2)).toBeLessThanOrEqual(bound2(0.05, 16, 2) + 1e-9);
	});
	for (const smoothed of [true, false]) {
		it(`the live wet strip on an 800% inline band, ${smoothed ? "smoothed" : "raw"}: every disc`, () => {
			const live = paintLive(16, 2, 8, smoothed);
			expect(live.wet.length).toBeGreaterThan(0);
			for (const a of live.wet) expect(onScreen(a.r, 16, 2)).toBeLessThanOrEqual(bound2(0.05, 16, 2) + 1e-9);
		});
	}
});

describe("at 100% and below, every disc is the 0.25 floor disc", () => {
	for (const backing of [2, 1, 0.5]) {
		for (const perSegment of [true, false]) {
			it(`backing ${backing} dpr 2, ${perSegment ? "raw" : "smoothed"}: radius max(0.25, hw x zoom) at every disc`, () => {
				const { ctx, arcs } = arcCtx();
				const pts = thinBent();
				fillRibbon(ctx, CAM, pts, "#000", perSegment, { backing, dpr: 2 }, false, { backing, dpr: 2 });
				expect(arcs.length).toBeGreaterThan(0);
				for (const a of arcs) expect(a.r).toBe(baseR(Math.max(0.05, Math.min(0.5, 0.1) / backing)));
			});
		}
		for (const smoothed of [true, false]) {
			it(`the live wet strip and head, inline band at backing ${backing} dpr 2, ${smoothed ? "smoothed" : "raw"}: 0.25 at every disc`, () => {
				const live = paintLive(backing, 2, backing / 2, smoothed);
				expect(live.wet.length).toBeGreaterThan(0);
				for (const a of [...live.wet, ...live.head]) expect(a.r).toBe(0.25);
			});
		}
	}
	it("no scale given (export, snip): radius max(0.25, hw x zoom)", () => {
		const { ctx, arcs } = arcCtx();
		fillRibbon(ctx, CAM, thinBent(), "#000", true);
		for (const a of arcs) expect(a.r).toBe(baseR(0.05));
	});
	it("a wet strip and tail with no inline band (PDF, slides, pen lab) at backing 16: 0.25 at every disc", () => {
		for (const smoothed of [true, false]) {
			const live = paintLive(16, 2, 8, smoothed, SAMPLES, false);
			expect(live.wet.length).toBeGreaterThan(0);
			for (const a of [...live.wet, ...live.head, ...live.cut]) expect(a.r).toBe(0.25);
		}
	});
	it("the tail at 100%: head discs and cut are the base discs", () => {
		const { arcs, canvas } = arcCtx(2);
		const tail = new TailRenderer(canvas);
		tail.configureInlineBacking(200, 200, 2, 1, true);
		tail.drawHead(CAM, DEFAULT_PEN, { x: 10, y: 10 }, { x: 12, y: 11 }, 0.1, 0.05);
		tail.cutDisc(CAM, { x: 10, y: 10, hw: 0.05 });
		expect(arcs.map(a => a.r)).toEqual([0.25, 0.25, 0.25]);
	});
});

/** A tap as the base build saves it: one sample, then StrokeBuilder.finish. */
function savedTap(width: number, widthMode?: StrokeWidthMode, device?: "mouse") {
	const b = new StrokeBuilder("pen", "#000", width, undefined, device, widthMode);
	b.start(0);
	b.add(5, 5, 0.5, 0);
	return b.finish()!;
}

describe("a tap is the 0.25 dot at every zoom", () => {
	const taps = [
		["pressure pen 0.2", () => savedTap(0.2)],
		["uniform pen 0.2", () => savedTap(0.2, "uniform")],
		["mouse 0.1", () => savedTap(0.1, undefined, "mouse")],
	] as const;
	for (const backing of [16, 6, 2, 1]) {
		for (const [name, make] of taps) {
			for (const smoothed of [true, false]) {
				it(`saved tap (${name}), committed painter, backing ${backing} dpr 2, ${smoothed ? "smoothed" : "raw"}: the 0.25 dot`, () => {
					setInkShaping(smoothed);
					const tap = make();
					expect(tap.points.length).toBe(2);
					const { ctx, arcs } = arcCtx();
					drawStroke(ctx, CAM, tap, undefined, true, false, { backing, dpr: 2 });
					expect(arcs.length).toBeGreaterThan(0);
					for (const a of arcs) expect(a.r).toBe(0.25);
				});
			}
		}
	}
	it("the pen-down dot on an 800% tail (head from = to)", () => {
		const { arcs, canvas } = arcCtx(2);
		const tail = new TailRenderer(canvas);
		tail.configureInlineBacking(200, 200, 16, 8, true);
		tail.drawHead(CAM, DEFAULT_PEN, { x: 10, y: 10 }, { x: 10, y: 10 }, 0.1, 0.05);
		for (const a of arcs) expect(a.r).toBe(0.25);
	});
	for (const smoothed of [true, false]) {
		it(`a tap live on an 800% inline band, ${smoothed ? "smoothed" : "raw"}: wet, contact head and kept all paint the 0.25 dot`, () => {
			const live = paintLive(16, 2, 8, smoothed, [[5, 5]]);
			expect(live.head.length).toBeGreaterThan(0);
			expect(live.kept.length).toBeGreaterThan(0);
			for (const a of [...live.wet, ...live.head, ...live.kept]) expect(a.r).toBe(0.25);
		});
	}
});

/**
 * A hairpin: out 0.2 and straight back. Smoothed, its segment runs from the midpoint of the way out to the midpoint of
 * the way back, the same point, and bends too little at 100% to be split, so the live strip paints it as one piece
 * whose points all sit inside one save step.
 */
const HAIRPIN: readonly (readonly [number, number])[] = [...SAMPLES, [11.2, 14], [11, 14], [10, 15]];
/**
 * A slow start: three samples inside the first save step, then the bent line moves on.
 * A guard, green today: the builder drops a sample closer than 0.15 to the last one, so these never reach the live
 * layers. If it goes red, something live paints the 0.25 dot at the start and the head needs its own fix.
 */
const SLOW_START: readonly (readonly [number, number])[] = [[10, 10], [10.004, 10.003], [10.008, 10.005], [10.012, 10.006], ...SAMPLES.slice(1)];
/**
 * The bent line, then the pen held still at its tip: three more samples inside the last sample's save step.
 * A guard, green today: the head runs half a sample step, 0.075 or more, so it never sits inside one save step.
 * If it goes red, the head paints the 0.25 dot at the tip and needs its own fix.
 */
const HELD_TIP: readonly (readonly [number, number])[] = [...SAMPLES, [11.003, 14.002], [11.001, 13.999], [11.004, 14.001]];

describe("a thin new stroke at 800%: what shows live at its last frame is within 0.5 device px of the lift", () => {
	const PLACES = [
		["a slow start that moves on (guards the 0.15 sample spacing)", SLOW_START, { x: 10, y: 10 }],
		["a mid-stroke piece inside a save step (a hairpin)", HAIRPIN, { x: 11.1, y: 14 }],
		["a pen held still at the tip (guards the half-step head)", HELD_TIP, { x: 11, y: 14 }],
	] as const;
	for (const [place, samples, at] of PLACES) {
		it(`at ${place}`, () => {
			const backing = 16, dpr = 2;
			const live = paintLive(backing, dpr, 8, true, samples);
			expect(live.stroke.gen, "premise: new ink").toBe(STROKE_GEN);
			expect(isDot(live.stroke.points), "premise: the stroke is no tap").toBe(false);
			const near = (a: Arc) => Math.abs(a.x - at.x) <= 0.01 && Math.abs(a.y - at.y) <= 0.01;
			expect([...live.wet, ...live.head].filter(near).length, "premise: something live paints a disc there").toBeGreaterThan(0);
			// What covers the spot: the line's own half-width (uniform THIN, so one value) or a disc centred there.
			const covered = (arcs: Arc[]) => Math.max((THIN.baseWidth / 2) * CAM.zoom, ...arcs.filter(near).map(a => a.r));
			const liveR = covered([...live.wet, ...live.head]), keptR = covered(live.kept);
			expect(Math.abs(liveR - keptR) * backing, `live ${liveR} vs kept ${keptR} canvas px, in device px`).toBeLessThanOrEqual(0.5);
		});
	}
});

describe("the tail's cut matches the strip end disc it takes off", () => {
	for (const [backing, zoom] of [[16, 8], [6, 3], [2, 1]] as const) {
		it(`backing ${backing}: cut radius = the strip's end disc radius at the same scale`, () => {
			const strip = arcCtx(2);
			fillRibbon(strip.ctx, CAM, [{ x: 8, y: 10, hw: 0.05 }, { x: 10, y: 10, hw: 0.05 }], "#000", false, undefined, false, { backing, dpr: 2 });
			const end = strip.arcs.find(a => a.x === 10)!;
			const cut = arcCtx(2);
			const tail = new TailRenderer(cut.canvas);
			tail.configureInlineBacking(200, 200, backing, zoom, true);
			tail.cutDisc(CAM, { x: 10, y: 10, hw: 0.05 }, { from: { x: 10, y: 10 }, to: { x: 12, y: 10 } });
			expect(cut.arcs[0]!.r).toBe(end.r);
			expect(cut.arcs[1]!.r).toBeCloseTo(end.r + 1.5, 12);
		});
	}
});

/** Panes whose 800% backing the area budget trims: [dpr, layout w, layout h, mobile]. */
const TRIMMED: readonly (readonly [number, number, number, boolean])[] = [
	[2, 800, 1200, true],
	[3, 400, 900, true],
	[2, 1600, 1000, false],
	[1, 2400, 1500, false],
];

describe("under the area budget trim: live and kept new ink take one disc floor at the lift", () => {
	for (const [dpr, w, h, mobile] of TRIMMED) {
		const raster = MAX_ZOOM_BACKING;
		const backing = backingScale(dpr, raster, w, h, mobile);
		const ratio = (dpr * raster) / backing;
		for (const smoothed of [true, false]) {
			it(`dpr ${dpr}, ${w}x${h} ${mobile ? "mobile" : "desktop"} at 800%: backing ${backing.toFixed(3)} (trim ${ratio.toFixed(2)}x), ${smoothed ? "smoothed" : "raw"}`, () => {
				expect(ratio).toBeGreaterThan(1.5);
				const live = paintLive(backing, dpr, raster, smoothed);
				const r = floorAt(backing, dpr);
				expect(live.wet.length).toBeGreaterThan(0);
				expect(live.kept.length).toBeGreaterThan(0);
				expect(live.cut.length).toBeGreaterThan(0);
				if (smoothed) expect(live.head.length).toBeGreaterThan(0);
				for (const a of [...live.wet, ...live.head, ...live.kept, live.cut[0]!]) expect(a.r).toBe(r);
			});
		}
	}
});
