/** A pdf pinch's preview stops at the viewer's 1000% and 10%, the sizes its landing stops at. */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PdfViewerStub, type StubTimers } from "../testUtils/PdfViewerStub";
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

/** The size the preview shows, as a multiple of the size the pinch began at; 1 with no preview on. */
const shown = (v: PdfViewerStub): number => {
	const m = /scale\(([\d.]+)\)/.exec(v.styles["transform"] ?? "");
	return m ? Number(m[1]) : 1;
};

describe("a pdf pinch's preview stops at the viewer's limits", () => {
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

	it.each([
		[5, 3, 2],
		[5, 6, 2],
		[8, 1.5, 1.25],
		[2.5, 5, 4],
	])("from %s the fingers spread x%s: the page stops growing at x%s, the viewer's 1000 percent", (start, ratio, stop) => {
		v.scale = start;
		v.fingersDown();
		v.fingersApart(ratio);
		expect(shown(v)).toBeCloseTo(stop, 9);
		expect(start * shown(v)).toBeCloseTo(10, 9);
	});

	it.each([
		[0.3, 0.25, 1 / 3],
		[0.2, 0.3, 0.5],
		[0.125, 0.5, 0.8],
	])("from %s the fingers close to x%s: the page stops shrinking at x%s, the viewer's 10 percent", (start, ratio, stop) => {
		v.scale = start;
		v.fingersDown();
		v.fingersApart(ratio);
		expect(shown(v)).toBeCloseTo(stop, 9);
		expect(start * shown(v)).toBeCloseTo(0.1, 9);
	});

	it.each([
		[10, 1.5],
		[10, 4],
		[0.1, 0.5],
		[0.1, 0.3],
	])("a pinch that begins on the limit at %s and goes x%s further past it: the page keeps its size", (start, ratio) => {
		v.scale = start;
		v.fingersDown();
		v.fingersApart(ratio);
		expect(shown(v)).toBeCloseTo(1, 9);
	});

	it.each([
		[5, 3, 10],
		[5, 6, 10],
		[8, 1.5, 10],
		[0.3, 0.25, 0.1],
		[0.2, 0.3, 0.1],
	])("from %s by x%s, held past the limit and lifted: the size after the lift is the size held, %s", (start, ratio, limit) => {
		v.scale = start;
		v.fingersDown();
		v.fingersApart(ratio);
		const held = start * shown(v);
		v.fingersOff();
		vi.advanceTimersByTime(500);
		expect(v.scale).toBe(limit);
		expect(v.scale / held).toBeGreaterThanOrEqual(0.98);
		expect(v.scale / held).toBeLessThanOrEqual(1.02);
		expect(v.styles["transform"]).toBe("");
	});

	it("the fingers go past the top limit and come back under it: the page follows them again, and the lift lands that size", () => {
		v.scale = 5;
		v.fingersDown();
		v.fingersApart(3);
		expect(shown(v)).toBeCloseTo(2, 9);
		v.fingersApart(1.5);
		expect(shown(v)).toBe(1.5);
		v.fingersOff();
		vi.advanceTimersByTime(500);
		expect(Math.abs(v.scale / 7.5 - 1)).toBeLessThanOrEqual(0.01);
	});

	it("the fingers go past the bottom limit and come back over it: the page follows them again, and the lift lands that size", () => {
		v.scale = 0.2;
		v.fingersDown();
		v.fingersApart(0.3);
		expect(shown(v)).toBeCloseTo(0.5, 9);
		v.fingersApart(0.75);
		expect(shown(v)).toBe(0.75);
		v.fingersOff();
		vi.advanceTimersByTime(500);
		expect(Math.abs(v.scale - 0.15)).toBeLessThanOrEqual(0.005 + 1e-9);
	});

	it("a second pinch right after one landed on the top limit: the page keeps its size while the fingers spread", () => {
		v.scale = 5;
		v.pinch(3);
		vi.advanceTimersByTime(250);
		expect(v.scale, "precondition: landed on the limit").toBe(10);
		v.fingersDown();
		v.fingersApart(2);
		expect(shown(v)).toBeCloseTo(1, 9);
		v.fingersApart(0.5);
		expect(shown(v)).toBe(0.5);
	});
});

describe("control: away from the viewer's limits the preview is as it was", () => {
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

	it.each([
		[3, 1.5],
		[3, 0.65],
		[5, 1.9],
		[1, 3.2],
		[0.5, 0.4],
		[0.3, 0.5],
	])("from %s the preview follows the fingers to x%s", (start, ratio) => {
		v.scale = start;
		v.fingersDown();
		v.fingersApart(ratio);
		expect(shown(v)).toBe(ratio);
	});

	it.each([
		[1, 8, 6],
		[1.5, 9, 6],
		[1, 0.1, 0.25],
		[2, 0.2, 0.25],
	])("from %s the fingers go to x%s: the preview stops at x%s, as before", (start, ratio, stop) => {
		v.scale = start;
		v.fingersDown();
		v.fingersApart(ratio);
		expect(shown(v)).toBe(stop);
	});

	it.each([
		[5, 3, 10],
		[0.3, 0.25, 0.1],
	])("a pinch from %s by x%s lands on the limit %s, its last two wheels moving nothing, as before", (start, ratio, limit) => {
		v.scale = start;
		v.pinch(ratio);
		vi.advanceTimersByTime(500);
		expect(v.scale).toBe(limit);
		expect(v.wheels.length).toBeGreaterThan(2);
		expect(v.wheels.slice(-2).map((w) => w.after === w.before)).toEqual([true, true]);
		expect(v.wheels.every((w) => w.road === "pinch")).toBe(true);
	});

	it("a viewer whose size cannot be read: the preview keeps the old stops, x6 and x0.25", () => {
		const blind = new PinchBridge(
			() => true,
			() => null
		);
		const w = new PdfViewerStub(timers);
		w.scale = 5;
		blind.attach(w.el);
		w.fingersDown();
		w.fingersApart(8);
		expect(shown(w)).toBe(6);
		w.fingersApart(0.1);
		expect(shown(w)).toBe(0.25);
		blind.dispose();
	});
});
