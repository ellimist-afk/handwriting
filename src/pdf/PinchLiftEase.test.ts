/** A pdf pinch out that ends where no scroll can hold the point: the page stays where the fingers left it, then eases to where the scroll holds it. */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PdfViewerStub, type StubTimers } from "../testUtils/PdfViewerStub";
import { LIFT_EASE_MS, PinchBridge } from "./PinchBridge";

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

const FRAME = 16;

/** The translate on the viewer's content, or null when there is none. */
function shift(t: string): { x: number; y: number } | null {
	const m = /^translate\((-?[\d.e+-]+)px, (-?[\d.e+-]+)px\)$/.exec(t);
	return m ? { x: Number(m[1]), y: Number(m[2]) } : null;
}

describe("a pdf pinch that ends where no scroll can hold the point", () => {
	let v: PdfViewerStub;
	let bridge: PinchBridge;
	const at = { x: 700, y: 500 };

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

	/** At 100%, scrolled to the top left, a pinch out to half about a point right of and below the page's centre. */
	function liftUnreachable(): { x: number; y: number } {
		v.scale = 1;
		v.el.scrollLeft = 0;
		v.el.scrollTop = 0;
		const r0 = v.pageRect();
		const page = { x: (at.x - r0.left) / v.scale, y: (at.y - r0.top) / v.scale };
		v.pinch(0.5, at.x, at.y);
		const r = v.pageRect();
		// Where the point sits with the scroll the browser kept, less where the fingers left it.
		return { x: r.left + page.x * v.scale - at.x, y: r.top + page.y * v.scale - at.y };
	}

	it("holds the point under the fingers at the lift: the transform takes what the scroll could not", () => {
		const off = liftUnreachable();
		expect(Math.hypot(off.x, off.y), "premise: no scroll holds this point at half size").toBeGreaterThan(100);
		const s = shift(v.transform);
		expect(s, `a transform holds the page at the lift: ${v.transform}`).not.toBeNull();
		expect(s!.x).toBeCloseTo(-off.x, 6);
		expect(s!.y).toBeCloseTo(-off.y, 6);
	});

	it("the first frame after the lift shows the page where the fingers left it", () => {
		liftUnreachable();
		const lifted = shift(v.transform);
		vi.advanceTimersByTime(FRAME);
		const first = shift(v.transform);
		expect(first, "still held on the first frame").not.toBeNull();
		expect(Math.hypot(first!.x - lifted!.x, first!.y - lifted!.y)).toBeLessThanOrEqual(2);
	});

	it(`then eases to rest, never back out, and leaves no transform by ${LIFT_EASE_MS + 200} ms`, () => {
		liftUnreachable();
		const held = shift(v.transform);
		expect(held, "premise: the page is held at the lift").not.toBeNull();
		let last = Math.hypot(held!.x, held!.y);
		let restAt: number | null = null;
		for (let ms = FRAME; ms <= LIFT_EASE_MS + 200; ms += FRAME) {
			vi.advanceTimersByTime(FRAME);
			const s = shift(v.transform);
			const d = s ? Math.hypot(s.x, s.y) : 0;
			expect(d, `${ms} ms: ${v.transform}`).toBeLessThanOrEqual(last + 0.5);
			last = d;
			if (!s && restAt === null) restAt = ms;
		}
		expect(restAt, "the ease ended").not.toBeNull();
		expect(restAt!).toBeLessThanOrEqual(LIFT_EASE_MS + 200);
		expect(v.transform).toBe("");
		expect(v.styles["willChange"]).toBe("");
		expect(v.winHandlers.size, "no contact heard once at rest").toBe(0);
	});

	it.each(["pointerdown", "touchstart", "wheel"] as const)("a %s in the pane during the ease puts the page at rest at once", (type) => {
		liftUnreachable();
		vi.advanceTimersByTime(3 * FRAME);
		expect(shift(v.transform), "premise: the ease is running").not.toBeNull();
		v.contact(type);
		expect(v.transform, "at rest before anything else hears the contact").toBe("");
		expect(v.winHandlers.size).toBe(0);
		vi.advanceTimersByTime(LIFT_EASE_MS);
		expect(v.transform, "no frame of the ended ease writes it back").toBe("");
	});

	it("a contact outside the pane leaves the ease running", () => {
		liftUnreachable();
		vi.advanceTimersByTime(3 * FRAME);
		const before = v.transform;
		expect(shift(before), "premise: the ease is running").not.toBeNull();
		v.contact("pointerdown", false);
		expect(v.transform).toBe(before);
		vi.advanceTimersByTime(FRAME);
		expect(shift(v.transform), "still easing").not.toBeNull();
	});

	it("closing the pane during the ease puts the page at rest", () => {
		liftUnreachable();
		vi.advanceTimersByTime(3 * FRAME);
		expect(shift(v.transform), "premise: the ease is running").not.toBeNull();
		bridge.dispose();
		expect(v.transform).toBe("");
		expect(v.winHandlers.size).toBe(0);
	});

	it("a pinch at a point the scroll can hold is not eased", () => {
		v.el.scrollLeft = 1000;
		v.el.scrollTop = 1000;
		v.pinch(0.8);
		expect(v.transform).toBe("");
		for (let ms = 0; ms <= LIFT_EASE_MS + 200; ms += FRAME) {
			vi.advanceTimersByTime(FRAME);
			expect(v.transform, `${ms} ms`).toBe("");
		}
		expect(v.winHandlers.size).toBe(0);
	});

	it("eases for as long as the note page's overscroll bounce", () => {
		const src = readFileSync(fileURLToPath(new URL("../inline/InkOverlayConstants.ts", import.meta.url)), "utf8");
		const m = /export const OVERSCROLL_BOUNCE_MS = (\d+);/.exec(src);
		expect(m, "the note page's bounce time is where it was").not.toBeNull();
		expect(LIFT_EASE_MS).toBe(Number(m![1]));
	});
});
