/**
 * A pdf pinch that ended just before the pen landed: nothing it still owed scrolls or eases the page under the pen, and
 * after the lift the page ends where the pinch would have put it with no pen at all.
 */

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

/** The viewer takes this long to apply a wheel's zoom, as pdf.js does after its own frame. */
const ZOOM_LAG_MS = 40;

/** Long enough for every settle the pinch owes and the whole ease after it. */
const AT_REST_MS = 1500;

describe("a pdf pinch that ended just before the pen landed", () => {
	let bridges: PinchBridge[] = [];

	/** A pane at zoom 1 scrolled to (300, 300), whose viewer applies a wheel's zoom lagMs late, under its own bridge. */
	function pane(lagMs = ZOOM_LAG_MS): { v: PdfViewerStub; bridge: PinchBridge } {
		const v = new PdfViewerStub(timers);
		// The zoom a wheel asks for lands lagMs later, not inside the wheel.
		const dispatch = v.el.dispatchEvent.bind(v.el);
		(v.el as unknown as { dispatchEvent: (e: Event) => boolean }).dispatchEvent = (e: Event) => {
			const before = v.scale;
			const out = dispatch(e);
			const after = v.scale;
			v.scale = before;
			if (after !== before) setTimeout(() => { v.scale = after; }, lagMs);
			return out;
		};
		const bridge = new PinchBridge(() => true, v.read);
		bridge.attach(v.el);
		bridges.push(bridge);
		v.scale = 1;
		v.el.scrollLeft = 300;
		v.el.scrollTop = 300;
		return { v, bridge };
	}

	beforeEach(() => {
		vi.useFakeTimers();
		bridges = [];
	});
	afterEach(() => {
		for (const b of bridges) b.dispose();
		vi.useRealTimers();
	});

	it("the pen landing 20 ms after the fingers lift: no scroll and no ease while the pen is down; after the lift the page ends where the pinch puts it with no pen", () => {
		// The same pinch with no pen: where the page comes to rest.
		const free = pane();
		free.v.pinch(1.6, 500, 400);
		vi.advanceTimersByTime(AT_REST_MS);
		const rest = { x: free.v.sx, y: free.v.sy };
		expect(rest, "premise: with no pen the pinch moved the page").not.toEqual({ x: 300, y: 300 });
		expect(free.v.transform, "premise: with no pen the page comes to rest").toBe("");

		const { v, bridge } = pane();
		v.pinch(1.6, 500, 400);
		expect(v.wheels.length, "premise: the pinch sent its wheel").toBeGreaterThan(0);
		vi.advanceTimersByTime(20);
		expect(v.scale, "premise: the zoom has not landed yet").toBe(1);
		bridge.cancel();
		const at = { x: v.sx, y: v.sy };
		vi.advanceTimersByTime(300);
		expect(v.scale, "premise: the zoom landed while the pen was down").toBe(free.v.scale);
		expect({ x: v.sx, y: v.sy }, "nothing scrolled the page under the pen").toEqual(at);
		expect(v.transform, "nothing eased the page under the pen").toBe("");
		// The pen path tells the bridge at the lift; a bridge with no such call is told nothing.
		(bridge as unknown as { penLifted?: () => void }).penLifted?.();
		vi.advanceTimersByTime(AT_REST_MS);
		expect(Math.abs(v.sx - rest.x), `after the lift: x ${v.sx}, with no pen ${rest.x}`).toBeLessThanOrEqual(0.5);
		expect(Math.abs(v.sy - rest.y), `after the lift: y ${v.sy}, with no pen ${rest.y}`).toBeLessThanOrEqual(0.5);
		expect(v.transform, "the page comes to rest after the lift").toBe("");
	});

	/** A pen stroke as the pen path tells the bridge: it lands (cancel), then it lifts. */
	function penStroke(bridge: PinchBridge): void {
		bridge.cancel();
		(bridge as unknown as { penLifted?: () => void }).penLifted?.();
	}

	/** A zoom by another road (toolbar, keys, fit on resize) and a scroll to elsewhere; then the page at rest. */
	function zoomElsewhere(v: PdfViewerStub): { x: number; y: number } {
		v.scale = 1.5;
		v.el.scrollLeft = 120;
		v.el.scrollTop = 900;
		vi.advanceTimersByTime(AT_REST_MS);
		return { x: v.sx, y: v.sy };
	}

	it("a pinch the pen cut off, a zoom by another road, then a plain pen stroke: the page does not move", () => {
		const { v, bridge } = pane();
		v.fingersDown(500, 400);
		v.fingersApart(1.6, 500, 400);
		penStroke(bridge);
		v.fingersOff();
		vi.advanceTimersByTime(AT_REST_MS);
		expect(v.wheels.length, "premise: the cut-off pinch sent no wheel").toBe(0);
		const at = zoomElsewhere(v);
		penStroke(bridge);
		vi.advanceTimersByTime(AT_REST_MS);
		expect({ x: v.sx, y: v.sy }, "a plain pen stroke moved the page").toEqual(at);
		expect(v.transform, "a plain pen stroke eased the page").toBe("");
	});

	it("a pinch too small to zoom, a zoom by another road, then a plain pen stroke: the page does not move", () => {
		const { v, bridge } = pane();
		v.pinch(1.02, 500, 400);
		vi.advanceTimersByTime(AT_REST_MS);
		expect(v.wheels.length, "premise: the pinch too small to zoom sent no wheel").toBe(0);
		const at = zoomElsewhere(v);
		penStroke(bridge);
		vi.advanceTimersByTime(AT_REST_MS);
		expect({ x: v.sx, y: v.sy }, "a plain pen stroke moved the page").toEqual(at);
		expect(v.transform, "a plain pen stroke eased the page").toBe("");
	});

	it("a pinch a finger left without a lift, a zoom by another road, then a plain pen stroke: the page does not move", () => {
		const { v, bridge } = pane();
		v.fingersDown(500, 400);
		v.fingersApart(1.6, 500, 400);
		// One finger lifts and the other is gone from the event: the pinch ends there with no zoom.
		v.fire("touchend", [], [1]);
		vi.advanceTimersByTime(AT_REST_MS);
		expect(v.wheels.length, "premise: the pinch that lost a finger sent no wheel").toBe(0);
		expect(v.transform, "premise: its preview came off").toBe("");
		const at = zoomElsewhere(v);
		penStroke(bridge);
		vi.advanceTimersByTime(AT_REST_MS);
		expect({ x: v.sx, y: v.sy }, "a plain pen stroke moved the page").toEqual(at);
		expect(v.transform, "a plain pen stroke eased the page").toBe("");
	});

	it("a pinch past the zoom limit, a zoom by another road, then a plain pen stroke: the page does not move", () => {
		const { v, bridge } = pane();
		v.scale = 10;
		v.pinch(1.6, 500, 400);
		vi.advanceTimersByTime(AT_REST_MS);
		expect(v.wheels.length, "premise: the pinch sent its wheels").toBeGreaterThan(0);
		expect(v.scale, "premise: the viewer stayed on its limit").toBe(10);
		const at = zoomElsewhere(v);
		penStroke(bridge);
		vi.advanceTimersByTime(AT_REST_MS);
		expect({ x: v.sx, y: v.sy }, "a plain pen stroke moved the page").toEqual(at);
		expect(v.transform, "a plain pen stroke eased the page").toBe("");
	});

	it("a pinch whose zoom lands after its last settle try, a zoom by another road, then a plain pen stroke: the page does not move", () => {
		const { v, bridge } = pane(400);
		v.pinch(1.6, 500, 400);
		expect(v.wheels.length, "premise: the pinch sent its wheel").toBeGreaterThan(0);
		vi.advanceTimersByTime(300);
		expect(v.scale, "premise: the zoom has not landed by the last try").toBe(1);
		vi.advanceTimersByTime(AT_REST_MS);
		expect(v.scale, "premise: the zoom landed later").not.toBe(1);
		const at = zoomElsewhere(v);
		penStroke(bridge);
		vi.advanceTimersByTime(AT_REST_MS);
		expect({ x: v.sx, y: v.sy }, "a plain pen stroke moved the page").toEqual(at);
		expect(v.transform, "a plain pen stroke eased the page").toBe("");
	});

	it("the pen landing 20 ms after the fingers lift, its contact ending with no lift told, a zoom by another road, then a plain pen stroke: the page does not move", () => {
		const { v, bridge } = pane();
		v.pinch(1.6, 500, 400);
		vi.advanceTimersByTime(20);
		bridge.cancel();
		const held = { x: v.sx, y: v.sy };
		vi.advanceTimersByTime(AT_REST_MS);
		expect(v.scale, "premise: the zoom landed while the pen was down").not.toBe(1);
		expect({ x: v.sx, y: v.sy }, "premise: nothing scrolled the page under the pen").toEqual(held);
		const at = zoomElsewhere(v);
		penStroke(bridge);
		vi.advanceTimersByTime(AT_REST_MS);
		expect({ x: v.sx, y: v.sy }, "a plain pen stroke moved the page").toEqual(at);
		expect(v.transform, "a plain pen stroke eased the page").toBe("");
	});

	it("the pen landing 20 ms after the fingers lift, then a switch to another file: the settle it held is dropped, and the pen's later lift moves nothing", () => {
		const { v, bridge } = pane();
		v.pinch(1.6, 500, 400);
		vi.advanceTimersByTime(20);
		bridge.cancel();
		(bridge as unknown as { forgetSettle?: () => void }).forgetSettle?.();
		vi.advanceTimersByTime(300);
		expect(v.scale, "premise: the zoom landed after the switch").not.toBe(1);
		const at = { x: v.sx, y: v.sy };
		(bridge as unknown as { penLifted?: () => void }).penLifted?.();
		vi.advanceTimersByTime(AT_REST_MS);
		expect({ x: v.sx, y: v.sy }, "the lift after a file switch moved the page").toEqual(at);
		expect(v.transform, "the lift after a file switch eased the page").toBe("");
	});
});
