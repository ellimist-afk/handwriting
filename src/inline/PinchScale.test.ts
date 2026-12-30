import { describe, expect, it } from "vitest";

import {
	BESIDE_100,
	MAX_PINCH_SCALE,
	MIN_PINCH_SCALE,
	fitInkBounds,
	anchoredScroll,
	clampPinchScale,
	counterSizePercent,
	landingScale,
	pinchScale,
	tooNear,
} from "./PinchScale";
import { wheelRatio } from "./WheelZoom";

describe("pinchScale", () => {
	it("scales the value captured at gesture start", () => {
		expect(pinchScale(1, 2)).toBe(2);
		expect(pinchScale(2, 0.5)).toBe(1);
	});

	it("never accumulates: out and back returns to the starting scale", () => {
		const start = 1.5;
		expect(pinchScale(start, 1.6)).toBeCloseTo(2.4, 6);
		expect(pinchScale(start, 1)).toBe(start);
	});

	it("steps out and the same steps back land on exactly 1", () => {
		for (const [px, n] of [[125, 1], [100, 5], [80, 6]] as const) for (const way of [1, -1]) {
			let k = 1;
			for (const dir of [way, -way]) for (let i = 0; i < n; i++) k = pinchScale(k, wheelRatio(dir * px));
			expect(k, `${n} of ${px} px, ${way > 0 ? "out" : "in"} first`).toBe(1);
		}
		expect(pinchScale(1.5, 0.7), "a pinch lands where its fingers end").toBe(1.5 * 0.7);
	});

	it("a gesture goes through 1 scale for scale", () => {
		for (const from of [0.6, 0.988, 1.3]) for (let n = -140; n <= 140; n++) {
			const ratio = (1 + n / 10_000) / from, k = pinchScale(from, ratio, undefined, true);
			if (n === 0) expect(k).toBe(1); else expect(k).toBe(from * ratio);
		}
	});

	it("no gesture comes to rest beside 1, or so near to its start that the editor's heights do not follow", () => {
		const editor = (k: number): number => (k > 0.995 && k < 1.005 ? 1 : k);
		for (const from of [0.06, 0.1, 0.25, 0.604, 0.98, 0.988, 1, 1.00151, 1.012, 1.02, 1.5, 7.95, 8.05, 8.3]) for (const canvas of [false, true]) {
			for (const about of [from, 1, 8]) for (let n = -300; n <= 300; n++) {
				const at = about * (1 + n / 10_000), k = landingScale(from, at, undefined, canvas), what = `${from} to ${at}`;
				expect(k, what).toBeLessThanOrEqual(MAX_PINCH_SCALE);
				expect(landingScale(from, k, undefined, canvas), `${what}: the landing's own scale stays`).toBe(k);
				if (k === from || k === 1) continue;
				expect(editor(k), what).toBe(k);
				expect(Math.abs(k - from), what).toBeGreaterThan(0.005);
				if (from <= MAX_PINCH_SCALE) expect(Math.abs(from / k - 1), what).toBeGreaterThan(0.01);
				if (at <= MAX_PINCH_SCALE && at >= MIN_PINCH_SCALE) expect(Math.abs(k - at), what).toBeLessThanOrEqual(2 * BESIDE_100);
			}
		}
		const near = 1 + BESIDE_100 * 0.92;
		expect([1.0015, 0.9985, near, 1].map((at) => landingScale(0.6, at)), "beside 100 it is on 100").toEqual([1, 1, 1, 1]);
		expect([1.0015, 0.9985, near].map((at) => landingScale(1, at)), "a regular note that has left 100").toEqual([1, 1, 1]);
		expect([1.0015, 0.9985, near].map((at) => landingScale(1, at, undefined, true)), "an Infinite canvas note that has left 100").toEqual([1, 1, 1]);
		expect([landingScale(1.02, 1.005), landingScale(1.5, 1.51), landingScale(0.25, 0.254), landingScale(0.105, 0.1)], "beside 100 it is on 100, and an end by its own begin is that begin").toEqual([1, 1.5, 0.25, 0.105]);
		expect([1.00151, 1.005, 0.998, 1, 1.03].map((at) => landingScale(1.00151, at)), "a zoom kept beside 1: an end near it stays on it, any other leaves it").toEqual([1.00151, 1.00151, 1.00151, 1, 1.03]);
		expect([landingScale(7.95, 8.4), landingScale(8.05, 8.05), landingScale(8.05, 8.4), landingScale(8.3, 8.3)], "a start past the cap is no place to rest at").toEqual([7.95, 8, 8, 8]);
		expect([tooNear(0.988, 1), tooNear(1.012, 1), tooNear(1.00151, 1.003)]).toEqual([false, true, false]);
	});

	it("caps magnification and clamps zoom-out at ten percent", () => {
		expect(pinchScale(1, 100)).toBe(MAX_PINCH_SCALE);
		expect(pinchScale(1, 0.001)).toBe(0.1);
		expect(pinchScale(0.1, 0.5)).toBe(0.1);
		expect(pinchScale(0.1, 2)).toBe(0.2);
	});

	it("clamps zoom-out at a Fit floor below ten percent without jumping up to it", () => {
		expect(pinchScale(0.06, 0.5, 0.06)).toBe(0.06);
		expect(pinchScale(0.06, 4 / 3, 0.06)).toBeCloseTo(0.08, 12);
		expect(pinchScale(0.06, 1, 0.06)).toBe(0.06);
		expect(pinchScale(0.08, 0.75, 0.06)).toBeCloseTo(0.06, 12);
		expect(pinchScale(0.08, 0.5, 0.06)).toBe(0.06);
		expect(pinchScale(0.06, Number.NaN, 0.06)).toBe(0.06);
	});

	it("below ten percent a pinch cannot zoom out past its reference scale", () => {
		expect(pinchScale(0.07, 6 / 7)).toBe(0.07);
		expect(pinchScale(0.05, 0.5)).toBe(0.05);
		expect(pinchScale(0.07, 9 / 7)).toBeCloseTo(0.09, 12);
		expect(pinchScale(0.05, 2)).toBeCloseTo(0.1, 12);
		expect(pinchScale(0.12, 0.05 / 0.12)).toBe(0.1);
		expect(pinchScale(0.05, Number.NaN)).toBe(0.05);
	});

	it("never lets a floor raise the constant or come from junk", () => {
		expect(clampPinchScale(0.05, 0.5)).toBe(0.1);
		expect(clampPinchScale(0.05, Number.NaN)).toBe(0.1);
		expect(clampPinchScale(0.05, 0)).toBe(0.1);
		expect(clampPinchScale(0.05, -1)).toBe(0.1);
	});

	it("holds still on junk rather than collapsing the editor", () => {
		expect(pinchScale(Number.NaN, 2)).toBe(1);
		expect(pinchScale(2, Number.NaN)).toBe(2);
		expect(clampPinchScale(0)).toBe(1);
	});
});

describe("counterSizePercent", () => {
	it("sizes the box so the painted result fills the pane", () => {
		expect(counterSizePercent(2, MIN_PINCH_SCALE)).toBe(50);
		expect(counterSizePercent(1, MIN_PINCH_SCALE)).toBe(100);
		expect(counterSizePercent(0.5, MIN_PINCH_SCALE)).toBe(200);
	});

	it("counter-sizes a Fit scale below ten percent against the floor Fit left", () => {
		expect(counterSizePercent(0.06, 0.06)).toBeCloseTo(1000 / 0.6, 9);
		expect(counterSizePercent(0.06, MIN_PINCH_SCALE)).toBe(1000);
	});
});

describe("anchoredScroll", () => {
	it("keeps the point the pinch STARTED on under the same place", () => {
		expect(anchoredScroll(100, 300, 1, 2)).toBe(250);
	});

	it("never chases the fingers: the anchor is the START point, not the live one", () => {
		const a = anchoredScroll(100, 300, 1, 1.5);
		const b = anchoredScroll(100, 300, 1, 1.5);
		expect(a).toBe(b);
	});

	it("does not accumulate: the answer comes from the gesture start every time", () => {
		const direct = anchoredScroll(100, 300, 1, 2);
		const stepped = anchoredScroll(100, 300, 1, 2);
		expect(stepped).toBe(direct);
		expect(anchoredScroll(100, 300, 1, 1.5)).toBeCloseTo(100 + 300 * (1 - 1 / 1.5), 10);
	});

	it("returns exactly to the start scroll when the pinch returns to its scale", () => {
		expect(anchoredScroll(100, 300, 1, 2)).toBe(250);
		expect(anchoredScroll(100, 300, 1, 1)).toBe(100);
	});

	it("does nothing when the scale does not change", () => {
		expect(anchoredScroll(250, 300, 1.5, 1.5)).toBe(250);
	});

	it("never scrolls above the top of the document", () => {
		expect(anchoredScroll(0, 50, 2, 1)).toBe(0);
	});

	it("holds the current offset on junk scales", () => {
		expect(anchoredScroll(120, 300, 0, 2)).toBe(120);
		expect(anchoredScroll(120, 300, 1, Number.NaN)).toBe(120);
	});
});

describe("fitInkBounds",()=>{
 const g={viewportWidthScreen:640,viewportHeightScreen:480,externalScale:1,fontZoom:1,marginScreen:24};
 it("fits separated ink within the zoom range and accounts for font/external exactly once",()=>{
  const bounds={x:0,y:0,width:1800,height:2200};
  expect(fitInkBounds({...g,bounds})).toEqual({kind:"fit",zoom:432/2200});
  expect(fitInkBounds({...g,bounds,fontZoom:1.5,externalScale:2})).toEqual({kind:"fit",zoom:432/(2200*2*1.5)});
 });
 it("fits an exact ten percent and anything smaller that native layout can represent",()=>{
  expect(fitInkBounds({...g,bounds:{x:0,y:0,width:5920,height:4320}})).toEqual({kind:"fit",zoom:.1});
  expect(fitInkBounds({...g,bounds:{x:0,y:0,width:5921,height:4320}})).toEqual({kind:"fit",zoom:592/5921});
  expect(fitInkBounds({...g,bounds:{x:0,y:0,width:18000,height:22000}})).toEqual({kind:"fit",zoom:432/22000});
  expect(fitInkBounds({...g,bounds:{x:0,y:0,width:7_600_000,height:1}})).toEqual({kind:"unrepresentable"});
 });
 it("a fit just under 100 percent goes as far under it as the editor needs to see it",()=>{
  for(const [width,zoom] of [[592,1],[593,.988],[599,.988],[600,592/600]] as const) expect(fitInkBounds({...g,bounds:{x:0,y:0,width,height:1}}),`${width} px of ink`).toEqual({kind:"fit",zoom});
 });
 it("a fit too near to the zoom that stands leaves it, where the ink is in the pane at that zoom",()=>{
  const at=(width:number,zoomNow:number)=>fitInkBounds({...g,bounds:{x:0,y:0,width,height:1},zoomNow});
  expect(at(1184,.505)).toEqual({kind:"fit",zoom:.505});
  expect(at(1184,.496)).toEqual({kind:"fit",zoom:.496});
  expect(at(1184,.51)).toEqual({kind:"fit",zoom:.5});
  expect(at(1184,1)).toEqual({kind:"fit",zoom:.5});
  expect(fitInkBounds({...g,viewportWidthScreen:100,viewportHeightScreen:480,marginScreen:0,bounds:{x:0,y:0,width:200,height:1},zoomNow:.505})).toEqual({kind:"fit",zoom:.5});
 });
 it("caps a point at normal size and returns an explicit empty plan",()=>{
  expect(fitInkBounds({...g,bounds:{x:10,y:20,width:0,height:0}})).toEqual({kind:"fit",zoom:1});
  expect(fitInkBounds({...g,bounds:null})).toEqual({kind:"empty",zoom:1});
 });
 it("refuses invalid geometry and finite bounds outside native representation",()=>{
  expect(fitInkBounds({...g,bounds:{x:0,y:0,width:1e20,height:1}})).toEqual({kind:"unrepresentable"});
  expect(fitInkBounds({...g,viewportWidthScreen:0,bounds:null})).toEqual({kind:"unrepresentable"});
 });
});

function before(from: number, painted: number, canvas: boolean): number {
	const near = (a: number, b: number): boolean => Math.abs(b / a - 1) < BESIDE_100 || Math.abs(b - a) < 0.006;
	const at = clampPinchScale(painted, Math.min(MIN_PINCH_SCALE, from)), to = at === 1 || Math.abs(at - 1) >= BESIDE_100 ? at : at < 1 ? 1 - BESIDE_100 : 1 + BESIDE_100;
	if (at === 1 || from > MAX_PINCH_SCALE) return to;
	if (from === 1) return canvas && Math.abs(at - 1) < BESIDE_100 ? 1 : to;
	return near(from, at) || near(from, to) ? from : to;
}

describe("two fingers near 100 percent rest on 100", () => {
	const FROM = [0.06, 0.1, 0.25, 0.604, 0.9, 0.96, 0.9699, 0.97, 0.98, 0.988, 0.99, 0.993, 0.9985, 1, 1.0015, 1.012, 1.02, 1.03, 1.0301, 1.04, 1.2, 1.5, 3, 7.95, 8.05, 8.3];
	const inBand = (k: number): boolean => k >= 0.97 && k <= 1.03;

	it("where the gesture ends outside of 97 to 103, or began in there and ends more than 1.2 percent off 100, it rests where it did, to the last bit", () => {
		let seen = 0;
		for (const from of FROM) for (const canvas of [false, true]) for (let n = 1000; n <= 30_000; n++) {
			const at = n / 10_000;
			if (Math.abs(at - 1) < BESIDE_100 || (inBand(at) && !inBand(from))) continue;
			seen++;
			if (!Object.is(landingScale(from, at, undefined, canvas), before(from, at, canvas))) expect(landingScale(from, at, undefined, canvas), `${from} to ${at}, Infinite canvas ${canvas}`).toBe(before(from, at, canvas));
		}
		expect(seen).toBeGreaterThan(1_400_000);
	});

	it("nothing rests between 98.8 and 101.2 but 100 itself, and a zoom the gesture began at and did not leave; from outside nothing rests between 97 and 103 but 100", () => {
		for (const from of FROM) for (const canvas of [false, true]) for (let n = 9600; n <= 10_400; n++) for (const by of [0, 1e-6, -1e-6]) {
			const at = n / 10_000 + by, k = landingScale(from, at, undefined, canvas), what = `${from} to ${at}, Infinite canvas ${canvas}`;
			if (k === 1 || (k === from && (Math.abs(at / from - 1) < BESIDE_100 || Math.abs(at - from) < 0.006))) continue;
			if (Math.abs(k - 1) < BESIDE_100 - 1e-12 || (inBand(k) && !inBand(from))) expect(k, what).toBe(1);
		}
	});

	it.each<[what: string, from: number, at: number, rests: number]>([
		["97 and 103 themselves", 0.25, 0.97, 1], ["97 and 103 themselves", 0.25, 1.03, 1], ["97 and 103 themselves", 1.5, 1.03, 1], ["just outside", 0.25, 0.9699, 0.9699], ["just outside", 0.25, 1.0301, 1.0301],
		["a hair beside 100", 0.25, 0.999999, 1], ["a hair beside 100", 0.25, 1.000001, 1], ["a hair beside 100", 1, 0.999999, 1], ["a hair beside 100", 1, 1.000001, 1],
		["home", 0.25, 0.975, 1], ["home", 0.25, 0.997, 1], ["home", 0.25, 1.025, 1], ["home", 0.25, 0.95, 0.95], ["home in two goes", 0.96, 0.985, 1],
		["from 100", 1, 0.995, 1], ["from 100", 1, 1.0015, 1], ["from 100", 1, 0.98, 0.98], ["from 100", 1, 1.02, 1.02], ["from 100", 1, 1.04, 1.04], ["from past the cap", 8.05, 1.0015, 1], ["from past the cap", 8.05, 1.03, 1],
		["begun near 100", 0.98, 0.997, 1], ["begun near 100", 1.012, 0.999, 1], ["begun near 100", 0.99, 1.003, 1], ["begun near 100", 0.988, 1.001, 1], ["begun near 100", 1.02, 1.005, 1],
		["no zoom: within 1.2 percent of its begin", 0.988, 0.988, 0.988], ["no zoom: within 1.2 percent of its begin", 0.988, 0.997, 0.988], ["no zoom: within 1.2 percent of its begin", 1.0015, 1.004, 1.0015],
		["no zoom: within 1.2 percent of its begin", 0.993, 0.995, 0.993], ["no zoom: within 1.2 percent of its begin", 0.98, 0.986, 0.98], ["no zoom: within 1.2 percent of its begin", 1.02, 1.014, 1.02],
	])("%s: begun at %s, let go at %s, it rests at %s", (_, from, at, rests) => {
		for (const canvas of [false, true]) expect(landingScale(from, at, undefined, canvas), `Infinite canvas ${canvas}`).toBe(rests);
	});

	it("Fit and the steps of the zoom bar have their own rule, and it is as it was", () => {
		const fit = (k: number) => fitInkBounds({ bounds: { x: 0, y: 0, width: 1000 / k, height: 10 }, viewportWidthScreen: 1000, viewportHeightScreen: 1000, externalScale: 1, fontZoom: 1, marginScreen: 0 });
		expect([0.995, 0.98, 0.95].map(fit)).toEqual([0.988, expect.closeTo(0.98, 12), expect.closeTo(0.95, 12)].map(zoom => ({ kind: "fit", zoom })));
		expect([tooNear(0.988, 1), tooNear(1.012, 1), tooNear(1, 1.0119), tooNear(0.96, 0.97)]).toEqual([false, true, false, true]);
	});
});
