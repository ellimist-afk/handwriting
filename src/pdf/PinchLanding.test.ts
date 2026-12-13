/** A pdf pinch lands at the size its last preview frame showed, on a stub viewer that steps wheels as the measured one does. */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PdfViewerStub, SCALE_FACTOR, tickStep, type StubTimers } from "../testUtils/PdfViewerStub";
import { PinchBridge } from "./PinchBridge";

// Node has neither WheelEvent nor HTMLElement; the bridge builds wheels and the stub's elements need a prototype.
const g = globalThis as unknown as Record<string, unknown>;
g["WheelEvent"] ??= class {
	constructor(type: string, init: Record<string, unknown>) {
		Object.assign(this, { type }, init);
	}
};
g["HTMLElement"] ??= class {};
const timers: StubTimers = {
	setTimeout: (fn, ms) => setTimeout(fn, ms) as unknown as number,
	clearTimeout: (id) => clearTimeout(id),
};

const off = (landed: number, target: number): number => landed / target - 1;
const STEP = 0.01;
/** Half a viewer step: the most a landing on the nearest step can be off. */
const HALF = STEP / 2 + 1e-9;

describe("the stub viewer steps wheels as the measured viewer did", () => {
	it("one big wheel goes by whole 1.1 ticks and carries the fraction", () => {
		const v = new PdfViewerStub(timers);
		v.wheel(-Math.log(1.5) / 0.0035);
		expect(v.scale).toBe(4.1);
		expect(v.ticks).toBeCloseTo(0.8616, 4);
		v.scale = 3;
		v.wheel(-Math.log(0.65) / 0.0035);
		expect(v.scale).toBe(1.9);
		expect(v.ticks).toBeCloseTo(-0.1027, 4);
	});

	it("small wheels go by a factor floored to 0.01 and leave the ticks alone", () => {
		const v = new PdfViewerStub(timers);
		for (let i = 0; i < 10; i++) v.wheel((-100 * Math.log(1.5)) / 10);
		expect(v.scale).toBe(4.47);
		v.scale = 3;
		for (let i = 0; i < 10; i++) v.wheel((-100 * Math.log(0.65)) / 10);
		expect(v.scale).toBe(1.9);
		expect(v.ticks).toBe(0);
	});

	it("a 3% wheel zooms nothing but leaves a third of a tick, and moves the next big wheel", () => {
		const v = new PdfViewerStub(timers);
		v.wheel(-0.03 / 0.0035);
		expect(v.scale).toBe(3);
		expect(v.ticks).toBeCloseTo(0.2857, 4);
		v.wheel(-Math.log(1.5) / 0.0035);
		expect(v.scale).toBe(4.6);
		expect(tickStep(3, 3)).toBe(4.1);
	});
});

describe("a pdf pinch lands where its preview showed", () => {
	let v: PdfViewerStub;
	let bridge: PinchBridge;

	beforeEach(() => {
		vi.useFakeTimers();
		v = new PdfViewerStub(timers);
		bridge = new PinchBridge(() => true, v.read);
		bridge.attach(v.el);
	});
	afterEach(() => {
		bridge.dispose();
		vi.useRealTimers();
	});

	it("a x1.5 pinch from 3.0 lands within 1% of x1.5", () => {
		v.pinch(1.5);
		vi.advanceTimersByTime(500);
		expect(Math.abs(off(v.scale, 4.5))).toBeLessThanOrEqual(0.01);
	});

	it("a x0.65 pinch after a wheel left tick carry lands within 1% and leaves that carry alone", () => {
		v.ticks = 0.8616;
		v.pinch(0.65);
		vi.advanceTimersByTime(500);
		expect(Math.abs(off(v.scale, 1.95))).toBeLessThanOrEqual(0.01);
		expect(v.ticks).toBeCloseTo(0.8616, 6);
	});

	it("a x0.65 pinch from 3.0 lands within 1% where small wheels sent blind land 1.90", () => {
		const blind = new PdfViewerStub(timers);
		for (let i = 0; i < 10; i++) blind.wheel((-100 * Math.log(0.65)) / 10);
		expect(blind.scale).toBe(1.9);
		v.pinch(0.65);
		vi.advanceTimersByTime(500);
		expect(Math.abs(off(v.scale, 1.95))).toBeLessThanOrEqual(0.01);
	});

	it("no wheel goes out before the lift, and the landing leaves no tick carry", () => {
		v.fingersDown();
		v.fingersApart(1.2);
		v.fingersApart(1.5);
		vi.advanceTimersByTime(300);
		expect(v.wheels).toHaveLength(0);
		v.fingersOff();
		vi.advanceTimersByTime(500);
		expect(Math.abs(off(v.scale, 4.5))).toBeLessThanOrEqual(0.01);
		expect(v.ticks).toBe(0);
	});

	it("every wheel of a landing goes out in the lift's own task, none on a later frame", () => {
		v.fingersDown();
		v.fingersApart(2);
		vi.advanceTimersByTime(100);
		const framesAtLift = v.frames.length;
		v.fingersOff();
		const sent = v.wheels.length;
		expect(sent).toBeGreaterThan(1);
		expect(v.wheels.every((w) => w.frame === framesAtLift && w.road === "pinch")).toBe(true);
		vi.advanceTimersByTime(1000);
		expect(v.wheels).toHaveLength(sent);
	});

	it("a viewer that moves on no small wheel gets two of them, then one big wheel, once", () => {
		v.smallRoad = false;
		v.pinch(1.5);
		vi.advanceTimersByTime(1000);
		expect(v.wheels.map((w) => w.after === w.before)).toEqual([true, true, false]);
		expect(Math.abs(v.wheels[2]!.deltaY)).toBeGreaterThan(30);
	});

	it("under 100% a landing stops on the viewer step nearest its target, where 1% cannot be met", () => {
		v.scale = 0.5;
		v.pinch(0.69);
		vi.advanceTimersByTime(500);
		expect(Math.abs(v.scale - 0.345)).toBeLessThanOrEqual(HALF);
		expect(v.wheels.length).toBeLessThanOrEqual(12);
	});

	it("a x2 pinch from 20%, where small wheels move every other one, lands on 40% with no tick wheel", () => {
		v.scale = 0.2;
		v.pinch(2);
		vi.advanceTimersByTime(500);
		expect(Math.abs(v.scale - 0.4)).toBeLessThanOrEqual(HALF);
		expect(v.wheels.every((w) => w.road === "pinch")).toBe(true);
		expect(v.ticks).toBe(0);
	});

	it("a x2 pinch from the 10% floor lands on 20% with no tick wheel", () => {
		v.scale = 0.1;
		v.pinch(2);
		vi.advanceTimersByTime(500);
		expect(Math.abs(v.scale - 0.2)).toBeLessThanOrEqual(HALF);
		expect(v.wheels.every((w) => w.road === "pinch")).toBe(true);
		expect(v.ticks).toBe(0);
	});

	it.each([
		[0.1, 2, 1],
		[0.1, 1.5, 1],
		[0.15, 6, 1],
		[0.4, 0.5, 1],
		[0.6, 0.5, 1],
		[0.8, 0.25, 1],
		[1.5, 0.5, 1],
		[0.23, 0.9152, 0.9538],
	])("a pinch from %s by x%s to under 100 percent, the viewer keeping a factor of %s, lands on the step nearest its target, with no tick wheel", (start, ratio, kept) => {
		v.scale = start;
		v.factor = kept;
		v.pinch(ratio);
		vi.advanceTimersByTime(500);
		expect(Math.abs(v.scale - start * ratio)).toBeLessThanOrEqual(HALF);
		expect(v.wheels.every((w) => w.road === "pinch")).toBe(true);
		expect(v.wheels.length).toBeLessThan(64);
		expect(v.ticks).toBe(0);
	});

	it("every pinch from 10 to 99 percent to a size under 100 percent lands on the nearest step, whatever factor the viewer kept from earlier small wheels", () => {
		const misses: string[] = [];
		let most = 0;
		for (const kept of [1, 1.02, 0.98, 1.045, 0.96]) {
			for (let s = 10; s < 100; s++) {
				for (const ratio of [0.25, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1.1, 1.25, 1.5, 2, 3, 4, 6]) {
					const target = (s / 100) * ratio;
					if (target < 0.1 || target >= 1) continue;
					const w = new PdfViewerStub(timers);
					w.scale = s / 100;
					w.factor = kept;
					const b = new PinchBridge(() => true, w.read);
					b.attach(w.el);
					w.pinch(ratio);
					vi.advanceTimersByTime(200);
					b.dispose();
					most = Math.max(most, w.wheels.length);
					const bad = Math.abs(w.scale - target) > HALF || w.ticks !== 0 || w.wheels.some((x) => x.road !== "pinch") || w.wheels.length >= 64;
					if (bad) misses.push(`${s / 100} x${ratio} kept ${kept}: ${w.scale} after ${w.wheels.length} wheels`);
				}
			}
		}
		expect(misses).toEqual([]);
		expect(most).toBeLessThan(64);
	});

	it.each([
		[3, 1.5, 4.5, [...Array<number>(9).fill(-4.4), -1.3423]],
		[3, 0.65, 1.95, [...Array<number>(9).fill(4.4), 2.0305]],
		[2, 0.5, 1, [...Array<number>(14).fill(4.4), 2.9559]],
		[0.8, 1.5, 1.2, [...Array<number>(9).fill(-4.4), -2.5318]],
	])("a pinch from %s by x%s to 100 percent or over sends whole small wheels then one short one, and lands on %s", (start, ratio, landed, deltas) => {
		v.scale = start;
		v.pinch(ratio);
		vi.advanceTimersByTime(500);
		expect(v.wheels.map((w) => Math.round(w.deltaY * 1e4) / 1e4)).toEqual(deltas);
		expect(v.scale).toBe(landed);
	});

	it.each([
		[0.3, 0.25, 0.1],
		[5, 3, 10],
	])("a pinch from %s to past the viewer's limit lands on the limit with no tick wheel and no tick carry", (start, ratio, limit) => {
		v.scale = start;
		v.pinch(ratio);
		vi.advanceTimersByTime(500);
		expect(v.scale).toBe(limit);
		expect(v.wheels.every((w) => w.road === "pinch")).toBe(true);
		expect(v.ticks).toBe(0);
	});

	it.each([
		[0.1, 0.5],
		[10, 1.5],
	])("a pinch from the limit at %s further past it sends two small wheels that move nothing, then stops", (start, ratio) => {
		v.scale = start;
		v.pinch(ratio);
		vi.advanceTimersByTime(500);
		expect(v.scale).toBe(start);
		expect(v.wheels.map((w) => [w.road, w.after === w.before])).toEqual([
			["pinch", true],
			["pinch", true],
		]);
		expect(v.ticks).toBe(0);
	});

	it("a viewer that oversteps every small wheel both ways stops the landing at 64 wheels, with no tick wheel", () => {
		const step = v.wheel.bind(v);
		v.wheel = (deltaY: number) => {
			// After 200 wheels the viewer lands, so a landing with no cap still ends.
			if (v.wheels.length >= 200) v.scale = 4.5;
			else if (Math.abs(Math.exp(-deltaY / 100) - 1) < 0.05) v.scale = deltaY < 0 ? 4.5 * 1.05 : 4.5 * 0.95;
			else return step(deltaY);
			return "pinch";
		};
		v.pinch(1.5);
		vi.advanceTimersByTime(1000);
		expect(v.wheels).toHaveLength(64);
		expect(v.wheels.every((w) => w.road === "pinch" && w.after !== w.before)).toBe(true);
		expect(v.ticks).toBe(0);
	});

	it.each([
		[0.32, 0.27, 0.32],
		[0.33, 0.29, 0.29],
	])("a viewer that oversteps every small wheel unevenly, in to %s and out to %s, ends a landing on 30 percent in the lift's task on the nearer read %s, under 64 wheels, with no tick wheel", (up, down, nearer) => {
		const step = v.wheel.bind(v);
		v.wheel = (deltaY: number) => {
			// After 200 wheels the viewer lands, so a landing with no cap still ends.
			if (v.wheels.length >= 200) v.scale = 0.3;
			else if (Math.abs(Math.exp(-deltaY / 100) - 1) < 0.05) v.scale = deltaY < 0 ? up : down;
			else return step(deltaY);
			return "pinch";
		};
		v.scale = 0.5;
		v.pinch(0.6);
		const inTask = v.wheels.length;
		vi.advanceTimersByTime(1000);
		expect(v.wheels).toHaveLength(inTask);
		expect(inTask).toBeLessThan(64);
		expect(v.scale).toBe(nearer);
		expect(v.wheels.every((w) => w.road === "pinch")).toBe(true);
		expect(v.ticks).toBe(0);
	});

	it("a viewer that oversteps unevenly, in to 33 and out to 29 percent, then lands on 30 percent from the 8th small wheel, ends the landing on that wheel, with no tick wheel", () => {
		const step = v.wheel.bind(v);
		v.wheel = (deltaY: number) => {
			if (Math.abs(Math.exp(-deltaY / 100) - 1) < 0.05) v.scale = v.wheels.length >= 7 ? 0.3 : deltaY < 0 ? 0.33 : 0.29;
			else return step(deltaY);
			return "pinch";
		};
		v.scale = 0.5;
		v.pinch(0.6);
		const inTask = v.wheels.length;
		vi.advanceTimersByTime(1000);
		expect(v.wheels).toHaveLength(inTask);
		expect(inTask).toBe(8);
		expect(v.scale).toBe(0.3);
		expect(v.wheels.every((w) => w.road === "pinch")).toBe(true);
		expect(v.ticks).toBe(0);
	});

	it.each([
		{ row: "in to 36 and out to 25 percent from 33", start: 0.33, pinch: 0.909, up: 0.36, down: 0.25, first: null, lands: 0.25 },
		{ row: "to 31 percent on its first wheel only, then in to 32 and out to 27", start: 0.5, pinch: 0.6, up: 0.32, down: 0.27, first: 0.31, lands: 0.32 },
		{ row: "in to 33 and out to 26 percent from 33, so it comes back to where it started", start: 0.33, pinch: 0.909, up: 0.33, down: 0.26, first: null, lands: 0.33 },
	])("a viewer that oversteps $row ends a landing on 30 percent on $lands, the nearest read it comes back to, in the lift's task, under 64 wheels, with no tick wheel", ({ start, pinch, up, down, first, lands }) => {
		const step = v.wheel.bind(v);
		v.wheel = (deltaY: number) => {
			// After 200 wheels the viewer lands, so a landing with no cap still ends.
			if (v.wheels.length >= 200) v.scale = 0.3;
			else if (Math.abs(Math.exp(-deltaY / 100) - 1) < 0.05) v.scale = first !== null && v.wheels.length === 0 ? first : deltaY < 0 ? up : down;
			else return step(deltaY);
			return "pinch";
		};
		v.scale = start;
		v.pinch(pinch);
		const inTask = v.wheels.length;
		vi.advanceTimersByTime(1000);
		expect(v.wheels).toHaveLength(inTask);
		expect(inTask).toBeLessThan(64);
		expect(v.scale).toBe(lands);
		expect(v.wheels.every((w) => w.road === "pinch")).toBe(true);
		expect(v.ticks).toBe(0);
	});

	type Overstep = { start: number; pinch: number; up: number; down: number; out: number; into: number | null; times: number; after: number; every: number };
	/** Makes the viewer overstep both ways under small wheels and give a read between the two on some of them; returns the count of those reads so far. */
	const overstep = ({ start, pinch, up, down, out, into, times, after, every }: Overstep): (() => number) => {
		const step = v.wheel.bind(v);
		let wait = after;
		let asked = 0;
		let outs = 0;
		let ins = 0;
		// The read between comes on every `every`th wheel that could give it.
		v.wheel = (deltaY: number) => {
			// After 200 wheels the viewer lands, so a landing with no cap still ends.
			if (v.wheels.length >= 200) v.scale = Math.round(start * pinch * 100) / 100;
			else if (Math.abs(Math.exp(-deltaY / 100) - 1) >= 0.05) return step(deltaY);
			else if (deltaY > 0 && v.scale === up && outs < times && wait-- <= 0 && asked++ % every === 0) {
				outs++;
				v.scale = out;
			} else if (deltaY < 0 && v.scale === down && into !== null && asked++ % every === 0) {
				ins++;
				v.scale = into;
			} else v.scale = deltaY < 0 ? up : down;
			return "pinch";
		};
		return () => outs + ins;
	};

	it.each([
		{ row: "in to 36 and out to 25 percent from 33, but to 31 once, on its first wheel out from 36,", start: 0.33, pinch: 0.909, up: 0.36, down: 0.25, out: 0.31, into: null, times: 1, after: 0, every: 1, lands: 0.25 },
		{ row: "in to 36 and out to 25 percent from 33, but to 31 once, on its third wheel out from 36,", start: 0.33, pinch: 0.909, up: 0.36, down: 0.25, out: 0.31, into: null, times: 1, after: 2, every: 1, lands: 0.25 },
		{ row: "in to 36 and out to 25 percent from 33, and to 31 on every wheel out from 36,", start: 0.33, pinch: 0.909, up: 0.36, down: 0.25, out: 0.31, into: null, times: Infinity, after: 0, every: 1, lands: 0.31 },
		{ row: "in to 59 and out to 55 percent from 80, and to 58 on every wheel out from 59,", start: 0.8, pinch: 0.7, up: 0.59, down: 0.55, out: 0.58, into: null, times: Infinity, after: 0, every: 1, lands: 0.55 },
		{ row: "in to 75 and out to 71 percent from 80, and to 74 on every wheel out from 75 and in from 71,", start: 0.8, pinch: 0.9, up: 0.75, down: 0.71, out: 0.74, into: 0.74, times: Infinity, after: 0, every: 1, lands: 0.71 },
		{ row: "in to 50 and out to 47 percent from 60, and to 48 on every wheel out from 50 and 49 in from 47,", start: 0.6, pinch: 0.8, up: 0.5, down: 0.47, out: 0.48, into: 0.49, times: Infinity, after: 0, every: 1, lands: 0.48 },
		{ row: "in to 36 and out to 25 percent from 33, and to 31 on every third wheel out from 36,", start: 0.33, pinch: 0.909, up: 0.36, down: 0.25, out: 0.31, into: null, times: Infinity, after: 0, every: 3, lands: 0.31 },
		{ row: "in to 36 and out to 25 percent from 33, and to 31 on every fourth wheel out from 36,", start: 0.33, pinch: 0.909, up: 0.36, down: 0.25, out: 0.31, into: null, times: Infinity, after: 0, every: 4, lands: 0.31 },
		{ row: "in to 36 and out to 25 percent from 33, and to 31 on every fourth wheel in from 25,", start: 0.33, pinch: 0.909, up: 0.36, down: 0.25, out: 0.31, into: 0.31, times: 0, after: 0, every: 4, lands: 0.31 },
	])("a viewer that oversteps $row ends the landing on $lands, the nearest read it keeps coming back to, in the lift's task, under 64 wheels, with no tick wheel", ({ lands, ...viewer }) => {
		const given = overstep(viewer);
		v.scale = viewer.start;
		v.pinch(viewer.pinch);
		const inTask = v.wheels.length;
		vi.advanceTimersByTime(1000);
		// A read between the two came, so the row is the one its name says.
		expect(given()).toBeGreaterThan(0);
		expect(v.wheels).toHaveLength(inTask);
		expect(inTask).toBeLessThan(64);
		expect(v.scale).toBe(lands);
		expect(v.wheels.every((w) => w.road === "pinch")).toBe(true);
		expect(v.ticks).toBe(0);
	});

	it.each([
		{ row: "in to 36 and out to 25 percent from 33, and to 31 only on every fifth wheel out from 36, is not waited for: the landing ends on 25", start: 0.33, pinch: 0.909, up: 0.36, down: 0.25, out: 0.31, into: null, times: Infinity, after: 0, every: 5, lands: [0.25] },
		{ row: "in to 34 and out to 28 percent from 60, but to 30, the target's step, once, on its third wheel out from 34, has the landing end there", start: 0.6, pinch: 0.5, up: 0.34, down: 0.28, out: 0.3, into: null, times: 1, after: 2, every: 1, lands: [0.3] },
		{ row: "in to 41 from 40, and to 31 percent on every wheel out from 41, both as near a target of 36, has the landing end on either", start: 0.4, pinch: 0.9, up: 0.41, down: 0.3, out: 0.31, into: null, times: Infinity, after: 0, every: 1, lands: [0.41, 0.31] },
	])("a viewer that oversteps $row, in the lift's task, under 64 wheels, with no tick wheel", ({ lands, ...viewer }) => {
		const given = overstep(viewer);
		v.scale = viewer.start;
		v.pinch(viewer.pinch);
		const inTask = v.wheels.length;
		vi.advanceTimersByTime(1000);
		// A read between the two came, so the row is the one its name says.
		expect(given()).toBeGreaterThan(0);
		expect(v.wheels).toHaveLength(inTask);
		expect(inTask).toBeLessThan(64);
		expect(lands).toContain(v.scale);
		expect(v.wheels.every((w) => w.road === "pinch")).toBe(true);
		expect(v.ticks).toBe(0);
	});

	it("the page point under the fingers at touchdown is back under them after a pinch that went deeper first", () => {
		v.scale = 2;
		v.el.scrollLeft = 1000;
		v.el.scrollTop = 1000;
		const r0 = v.pageRect();
		const px = (400 - r0.left) / v.scale;
		const py = (300 - r0.top) / v.scale;
		v.fingersDown();
		for (const r of [0.95, 0.9, 0.8, 0.7, 0.6, 0.7, 0.8]) v.fingersApart(r);
		expect(v.sx).toBeLessThan(1000);
		v.fingersOff();
		vi.advanceTimersByTime(500);
		const r = v.pageRect();
		expect(r.left + px * v.scale).toBeCloseTo(400, 0);
		expect(r.top + py * v.scale).toBeCloseTo(300, 0);
		expect(v.read()).toBeCloseTo(1.6 * SCALE_FACTOR, 1);
	});
});
