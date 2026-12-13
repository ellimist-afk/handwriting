/**
 * A pan left standing right of its ceiling is paid into the scroll when every contact lifts. Above 100 percent the host
 * transform carries the fraction of the scroll the scroller cannot hold, so the page is painted at the kept scroll plus that
 * residual. Paying from there keeps the text where it sat at the lift, on both axes, and the page still rests where it did.
 * The overlay is bare (no DOM); the scroller keeps whole px, as a real one does here.
 */
import { describe, expect, it } from "vitest";

import { InkOverlayPlugin } from "./InkOverlay";

const K = 8;

type Scroller = { scrollLeft: number; scrollTop: number; scrollWidth: number; clientWidth: number; scrollHeight: number; clientHeight: number };

/** A scroller that keeps whole px and stays in its range. */
function wholePxScroller(left: number, top: number): Scroller {
	let l = left, t = top;
	const s = {
		scrollWidth: 20000, clientWidth: 1000, scrollHeight: 60000, clientHeight: 800,
		get scrollLeft() { return l; },
		set scrollLeft(v: number) { l = Math.min(Math.max(0, Math.round(v)), s.scrollWidth - s.clientWidth); },
		get scrollTop() { return t; },
		set scrollTop(v: number) { t = Math.min(Math.max(0, Math.round(v)), s.scrollHeight - s.clientHeight); },
	};
	return s;
}

function rig(o: { left: number; top: number; residual: { x: number; y: number }; pan: { x: number; y: number }; reserve: number }) {
	const scroller = wholePxScroller(o.left, o.top);
	const overlay = Object.create(InkOverlayPlugin.prototype) as InkOverlayPlugin;
	const bounce = { x: 0, y: 0 };
	Object.assign(overlay, {
		view: { scrollDOM: scroller, dom: { style: {} } },
		frame: { locked: false },
		bounceState: null,
		pinchPreview: false,
		viewportPan: { ...o.pan },
		cssScale: K,
		hostTransformScale: K,
		viewportLayout: { baseTransform: "none" },
		scrollResidual: { x: o.residual.x, y: o.residual.y, left: o.left, top: o.top },
		leftReserveHeld: o.reserve,
		canvasMode: true,
		scrollExpansion: null,
		writeViewportPan: () => {},
		startOverscrollBounce: (_o: object, dx: number, dy: number) => {
			bounce.x = dx;
			bounce.y = dy;
			return true;
		},
	});
	/** Where the text is on screen, px: the painted scroll times the scale, moved by the pan and the bounce still to run. */
	const text = (withBounce: boolean) => ({
		x: -(scroller.scrollLeft + overlay.scrollResidual.x) * K + overlay.viewportPan.x + (withBounce ? bounce.x : 0),
		y: -(scroller.scrollTop + overlay.scrollResidual.y) * K + overlay.viewportPan.y + (withBounce ? bounce.y : 0),
	});
	return { overlay, scroller, text };
}

describe("a stranded pan paid into the scroll above 100 percent", () => {
	it("the zoom bar's numbers at 800 percent: the text stays at the lift and once the page is still, on both axes", () => {
		const h = rig({ left: 1000, top: 5000, residual: { x: 0.4566, y: -0.2024 }, pan: { x: 0.0126, y: -2.41 }, reserve: 0 });
		const sat = h.text(false);
		h.overlay.resumeStrandedPan();
		const lift = h.text(true), still = h.text(false);
		expect(lift.x, "x at the lift").toBeCloseTo(sat.x, 6);
		expect(lift.y, "y at the lift").toBeCloseTo(sat.y, 6);
		expect(still.x, "x once still").toBeCloseTo(sat.x, 6);
		expect(still.y, "y once still").toBeCloseTo(sat.y, 6);
		expect(h.overlay.viewportPan.x, "the pan rests at its ceiling").toBeCloseTo(0, 9);
	});

	it("a pan bigger than the scroll past the left reserve: the text stays at the lift, and the page rests at the reserve", () => {
		const h = rig({ left: 1000, top: 5000, residual: { x: 0.4566, y: -0.2024 }, pan: { x: 40, y: 0 }, reserve: 998 });
		const sat = h.text(false);
		h.overlay.resumeStrandedPan();
		const lift = h.text(true);
		expect(lift.x, "x at the lift").toBeCloseTo(sat.x, 6);
		expect(lift.y, "y at the lift").toBeCloseTo(sat.y, 6);
		expect(h.scroller.scrollLeft + h.overlay.scrollResidual.x, "the page rests at the reserve").toBeCloseTo(998, 6);
	});
});
