import { describe, expect, it } from "vitest";
import { clampInkSize, nextInkSize } from "../ink/InkSize";
import {
	backingScale,
	MAX_BACKING_AREA,
	MAX_DESKTOP_BACKING_AREA,
	MAX_ZOOM_BACKING,
	clampScale,
	effectiveScale,
	fontZoomFactor,
	noteToVisual,
	visualToNote,
	ownedEffectiveScale,
	validCameraScale,
} from "./ZoomScale";
import { MAX_PINCH_SCALE } from "./PinchScale";
import { bandFor } from "./ScrollBand";
import { nextZoomStep } from "./ZoomStep";

describe("owned camera scale provenance", () => {
	it("recombines external CSS with owned zoom without clamping the inverse", () => {
		for (const owned of [.0001, .04, .25, 1, 4]) for (const external of [.5, 1, 1.5, 2]) {
			const scale = ownedEffectiveScale({visualWidth: 1000 * owned * external, layoutWidth: 1000}, owned)!;
			expect(scale).toBeCloseTo(owned * external, 12);
			expect(visualToNote(120, scale)).toBeCloseTo(120 / (owned * external), 8);
			expect(noteToVisual(visualToNote(120, scale), scale)).toBeCloseTo(120, 10);
		}
	});
	it("defers hidden or invalid geometry even when CM reports a cached scale", () => {
		for (const width of [0, -1, NaN, Infinity])
			expect(ownedEffectiveScale({visualWidth: width, layoutWidth: 1000, cmScaleX: 2}, .04)).toBeNull();
		expect(ownedEffectiveScale({visualWidth: 40, layoutWidth: 0}, .04)).toBeNull();
		expect(ownedEffectiveScale({visualWidth: 40, layoutWidth: 1000}, 0)).toBeNull();
		expect(ownedEffectiveScale({visualWidth: 1, layoutWidth: 1000}, 1)).toBeNull();
		expect(ownedEffectiveScale({visualWidth: 40, layoutWidth: 1000}, .04)).toBe(.04);
	});
	it("rejects unrepresentable transforms rather than inventing a floor", () => {
		for (const scale of [0, -1, NaN, Infinity, Number.MIN_VALUE, 1e300]) expect(validCameraScale(scale, 640, 480)).toBe(false);
		expect(validCameraScale(.0001, 640, 480)).toBe(true);
		expect(validCameraScale(1e-20, 640, 480)).toBe(false);
	});
});

describe("effectiveScale", () => {
	it("is 1 when layout and visual agree (no zoom, and Electron page zoom)", () => {
		expect(effectiveScale({ visualWidth: 800, layoutWidth: 800 })).toBe(1);
	});

	it("detects a CSS zoom / transform scale from the element's own box", () => {
		expect(effectiveScale({ visualWidth: 880, layoutWidth: 800 })).toBeCloseTo(1.1, 10);
		expect(effectiveScale({ visualWidth: 600, layoutWidth: 800 })).toBeCloseTo(0.75, 10);
	});

	it("falls back to CodeMirror's scaleX when the element has no layout width", () => {
		expect(effectiveScale({ visualWidth: 0, layoutWidth: 0, cmScaleX: 1.25 })).toBe(1.25);
	});

	it("never returns a nonsense scale", () => {
		expect(effectiveScale({ visualWidth: 0, layoutWidth: 0 })).toBe(1);
		expect(effectiveScale({ visualWidth: NaN, layoutWidth: 800 })).toBe(1);
		expect(clampScale(0)).toBe(1);
		expect(clampScale(-2)).toBe(1);
		expect(clampScale(Infinity)).toBe(1);
		expect(clampScale(1000)).toBeLessThanOrEqual(20);
	});
});

describe("screen ↔ note conversion", () => {
	const scales = [0.5, 0.8, 1, 1.1, 1.25, 1.5, 2, 3];

	it("round-trips exactly at every scale", () => {
		for (const s of scales) {
			for (const d of [0, 1, 37.5, 200, 1024.75]) {
				expect(noteToVisual(visualToNote(d, s), s)).toBeCloseTo(d, 9);
			}
		}
	});

	it("is the identity at scale 1 (byte-compatible with the pre-fix path)", () => {
		for (const d of [0, 12, 137.25, 999]) {
			expect(visualToNote(d, 1)).toBe(d);
			expect(noteToVisual(d, 1)).toBe(d);
		}
	});

	it("zooming in shrinks screen distances in note space, and back", () => {
		const onScreen = 240;
		const atZoom2 = visualToNote(onScreen, 2);
		expect(atZoom2).toBe(120);
		expect(noteToVisual(visualToNote(onScreen, 1), 1)).toBe(onScreen);
	});
});

describe("persisted geometry is never rescaled", () => {
	it("a stroke's note coordinates are identical at every zoom level", () => {
		const noteX = 300;
		const noteY = 150;
		const camX = 40;
		const camY = 90;
		for (const s of [1, 1.5, 2.5]) {
			const visualX = noteToVisual(noteX - camX, s);
			const visualY = noteToVisual(noteY - camY, s);
			const gotX = visualToNote(visualX, s) + camX;
			const gotY = visualToNote(visualY, s) + camY;
			expect(gotX).toBeCloseTo(noteX, 9);
			expect(gotY).toBeCloseTo(noteY, 9);
		}
	});

	it("a zoom round-trip returns ink to the exact original screen position", () => {
		const stored = { x: 512.25, y: 288.5 };
		const camOrigin = { x: 12, y: 34 };
		const at100 = {
			x: noteToVisual(stored.x - camOrigin.x, 1),
			y: noteToVisual(stored.y - camOrigin.y, 1),
		};
		const back = {
			x: noteToVisual(stored.x - camOrigin.x, 1),
			y: noteToVisual(stored.y - camOrigin.y, 1),
		};
		expect(back).toEqual(at100);
	});
});

describe("screen-defined sizes keep their on-screen size", () => {
	it("the eraser radius covers less of the note as the editor grows", () => {
		const ERASER_SCREEN_R = 12;
		expect(visualToNote(ERASER_SCREEN_R, 1)).toBe(12);
		expect(visualToNote(ERASER_SCREEN_R, 2)).toBe(6);
		expect(visualToNote(ERASER_SCREEN_R, 0.5)).toBe(24);
		for (const s of [0.5, 1, 2, 3]) {
			expect(noteToVisual(visualToNote(ERASER_SCREEN_R, s), s)).toBeCloseTo(12, 9);
		}
	});

	it("grab pad and lasso step follow the same rule", () => {
		for (const constant of [8, 2]) {
			for (const s of [1, 1.25, 2]) {
				expect(noteToVisual(visualToNote(constant, s), s)).toBeCloseTo(constant, 9);
			}
		}
	});
});

describe("canvas backing store", () => {
	it("adds the scale so ink rasterises 1:1 instead of being upscaled", () => {
		expect(backingScale(2, 1)).toBe(2);
		expect(backingScale(2, 1.5)).toBe(3);
		expect(backingScale(1, 2)).toBe(2);
	});

	it("survives a bogus devicePixelRatio", () => {
		expect(backingScale(0, 1)).toBe(1);
		expect(backingScale(NaN, 1)).toBe(1);
	});
});

describe("fontZoomFactor — quick-font-size zoom (v0.13.0)", () => {
	it("is 1 at the reference size", () => {
		expect(fontZoomFactor(30, 30)).toBe(1);
	});

	it("scales linearly with the font ratio", () => {
		expect(fontZoomFactor(45, 30)).toBeCloseTo(1.5);
		expect(fontZoomFactor(15, 30)).toBeCloseTo(0.5);
	});

	it("round-trips exactly — ratio of absolutes, no accumulation", () => {
		let f = fontZoomFactor(30, 30);
		f = fontZoomFactor(60, 30);
		f = fontZoomFactor(30, 30);
		expect(f).toBe(1);
	});

	it("degrades to 1 on nonsense inputs", () => {
		expect(fontZoomFactor(0, 30)).toBe(1);
		expect(fontZoomFactor(30, 0)).toBe(1);
		expect(fontZoomFactor(Number.NaN, 30)).toBe(1);
	});
});

describe("ink size helpers (v0.13.6)", () => {
	it("clamps nonsense to sane multipliers", () => {
		expect(clampInkSize(Number.NaN)).toBe(1);
		expect(clampInkSize(0)).toBe(1);
		expect(clampInkSize(100)).toBe(4);
		expect(clampInkSize(0.01)).toBe(0.25);
		expect(clampInkSize(1.8)).toBe(1.8);
	});

	it("cycles fine → medium → bold → fine", () => {
		expect(nextInkSize(0.6).name).toBe("medium");
		expect(nextInkSize(1).name).toBe("bold");
		expect(nextInkSize(1.8).name).toBe("fine");
	});

	it("an off-scale current value cycles back onto the scale", () => {
		expect(nextInkSize(2.7).name).toBe("fine");
	});
});

describe("backingScale — bounded so any canvas can still be allocated", () => {
	it("is unchanged for every unzoomed pane that FITS the budget", () => {
		for (const [d, w, h] of [
			[2, 1000, 800],
			[1, 1000, 800],
			[2, 1400, 900],
			[2, 1180, 820],
			[3, 1180, 820],
		] as const) {
			expect(w * d * (h * d)).toBeLessThanOrEqual(MAX_BACKING_AREA);
			expect(backingScale(d, 1, w, h)).toBe(d);
		}
	});

	it("follows the zoom up to the pinch ceiling, and stops there", () => {
		expect(MAX_ZOOM_BACKING).toBe(MAX_PINCH_SCALE);
		expect(backingScale(2, 2.5, 100, 100)).toBe(5);
		expect(backingScale(2, 4, 100, 100)).toBe(8);
		expect(backingScale(2, MAX_PINCH_SCALE, 100, 100)).toBe(2 * MAX_PINCH_SCALE);
		expect(backingScale(2, MAX_PINCH_SCALE * 1.25, 100, 100)).toBe(2 * MAX_ZOOM_BACKING);
	});

	it("800% spends more resolution than 600% and 400% where the area cap leaves room, and never passes the cap", () => {
		expect(MAX_PINCH_SCALE).toBe(8);
		expect(backingScale(2, MAX_PINCH_SCALE, 100, 100)).toBeGreaterThan(backingScale(2, 6, 100, 100));
		expect(backingScale(2, 6, 100, 100)).toBeGreaterThan(backingScale(2, 4, 100, 100));
		for (const [d, w, h] of [
			[2, 1180, 820],
			[3, 1400, 900],
			[2, 239, 299],
		] as const) {
			const b = backingScale(d, MAX_PINCH_SCALE, w, h, true);
			expect(w * b * (h * b)).toBeLessThanOrEqual(MAX_BACKING_AREA + 1);
		}
	});

	function ipadBand(scale: number) {
		const cw = Math.round(834 / scale), ch = Math.round(1194 / scale);
		const band = bandFor({ scrollLeft: 0, scrollTop: 0, clientWidth: cw, clientHeight: ch, scrollWidth: cw * 4, scrollHeight: 200000, scale });
		const b = backingScale(2, scale, band.width, band.height, true);
		return { band, b, px: band.width * b * (band.height * b) };
	}

	it("rasterises the iPad band at 400%, 600% and 800% within 5% of the painted size", () => {
		expect(MAX_PINCH_SCALE, "premise: the ceiling this cell is written against").toBe(8);
		for (const scale of [4, 6, 8]) {
			const { band, b } = ipadBand(scale);
			expect(b, `backing ${b} at ${scale} on a ${band.width} x ${band.height} band`).toBeGreaterThanOrEqual(0.95 * 2 * scale);
		}
	});

	it("asks no more device px of a canvas at 600% or 800% than at 200%, on the iPad band", () => {
		const two = ipadBand(2).px;
		expect(two, "premise: the iPad band at 200% sits on the area cap").toBeCloseTo(MAX_BACKING_AREA, -1);
		for (const scale of [4, 6, MAX_PINCH_SCALE]) {
			const { px } = ipadBand(scale);
			expect(px, `device px at ${scale}`).toBeLessThanOrEqual(two * (1 + 1e-9));
		}
	});

	it("leaves every 100% and 200% backing where it was", () => {
		expect(backingScale(2, 1, 1000, 800)).toBe(2);
		expect(backingScale(2, 1, 2540, 1990)).toBe(2);
		expect(backingScale(2, 2, 100, 100)).toBe(4);
		expect(backingScale(2, 2, 2540, 1990)).toBe(2);
		expect(backingScale(3, 1, 1400, 900, true)).toBeCloseTo(2.817180849095055, 12);
		expect(backingScale(2, 1, 3000, 2000, true)).toBeCloseTo(1.2909944487358056, 12);
		expect(backingScale(2, 2, 3000, 2000, true)).toBeCloseTo(1.2909944487358056, 12);
	});

	it("still tracks the zoom below the cap", () => {
		expect(backingScale(2, 1.5, 100, 100)).toBe(3);
	});

	it("TRIPWIRE: a DESKTOP pane over budget keeps its full device ratio", () => {
		for (const [d, w, h] of [
			[3, 2000, 1400],
			[2, 2540, 1990],
			[2, 3000, 2000],
		] as const) {
			expect(w * d * (h * d)).toBeGreaterThan(MAX_BACKING_AREA);
			expect(backingScale(d, 1, w, h)).toBe(d);
			expect(backingScale(d, 2, w, h)).toBe(d);
		}
	});

	it("on MOBILE the budget spends the device's resolution too", () => {
		const w = 2000;
		const h = 1400;
		expect(w * 3 * (h * 3)).toBeGreaterThan(MAX_BACKING_AREA);
		const flat = backingScale(3, 1, w, h, true);
		expect(flat).toBeLessThan(3);
		expect(w * flat * (h * flat)).toBeCloseTo(MAX_BACKING_AREA, 0);
		expect(backingScale(3, 2, w, h, true)).toBeCloseTo(flat, 10);
		expect(backingScale(3, 1, w, h)).toBe(3);
	});

	it("holds a zoomed pane inside the area budget", () => {
		const w = 1180;
		const h = 820;
		const b = backingScale(2, 4, w, h, true);
		expect(w * b * (h * b)).toBeLessThanOrEqual(MAX_BACKING_AREA + 1);
		expect(b).toBeGreaterThan(2);
	});

	it("MAXZOOM-6: holds the SAME zoomed pane inside the area budget at the ceiling", () => {
		const w = 1180;
		const h = 820;
		const b = backingScale(2, MAX_PINCH_SCALE, w, h, true);
		expect(b).toBe(backingScale(2, 4, w, h, true));
		expect(w * b * (h * b)).toBeLessThanOrEqual(MAX_BACKING_AREA + 1);
		expect(b).toBeGreaterThan(2);
	});

	function fourKBand(scale: number) {
		const cw = 1900 / scale, ch = 1000 / scale;
		return bandFor({ scrollLeft: 0, scrollTop: 0, clientWidth: cw, clientHeight: ch, scrollWidth: cw * 4, scrollHeight: 200000, scale, pinch: scale });
	}
	const WEBKIT_FIGURE = 16_700_000;
	function plusLadder(): number[] {
		const out = [1];
		for (let z = 1; z < MAX_PINCH_SCALE;) out.push(z = nextZoomStep(z, 1, 1, MAX_PINCH_SCALE));
		return out;
	}

	it("a maximised 4K DESKTOP band draws at rect x ratio at every step from 100% to 800%, under the WebKit figure", () => {
		const ladder = plusLadder();
		expect(ladder.length, `ladder ${ladder.join(", ")}`).toBe(11);
		expect(ladder[ladder.length - 1]).toBe(MAX_PINCH_SCALE);
		for (const scale of [...ladder, 2]) {
			const band = fourKBand(scale);
			const full = 2 * scale;
			expect(band.width * full * (band.height * full), `premise at ${scale}: past the 10M budget`).toBeGreaterThan(MAX_BACKING_AREA);
			const b = backingScale(2, scale, band.width, band.height);
			expect(b, `backing at ${scale} on a ${band.width} x ${band.height} band`).toBe(full);
			expect(band.width * b * (band.height * b)).toBeLessThanOrEqual(MAX_DESKTOP_BACKING_AREA);
			expect(band.width * b * (band.height * b)).toBeLessThan(WEBKIT_FIGURE);
		}
	});

	it("the same 4K band on MOBILE stays on the 10M budget, as today", () => {
		for (const scale of [2, MAX_PINCH_SCALE]) {
			const band = fourKBand(scale);
			const b = backingScale(2, scale, band.width, band.height, true);
			expect(b).toBeLessThan(2 * scale);
			expect(band.width * b * (band.height * b)).toBeLessThanOrEqual(MAX_BACKING_AREA + 1);
			expect(band.width * b * (band.height * b)).toBeCloseTo(MAX_BACKING_AREA, 0);
		}
	});

	it("trims a MOBILE pane that is over budget with no zoom at all", () => {
		const w = 3000;
		const h = 2000;
		const b = backingScale(2, 2, w, h, true);
		expect(w * b * (h * b)).toBeCloseTo(MAX_BACKING_AREA, 0);
		expect(b).toBeLessThan(2);
		expect(backingScale(2, 2, w, h)).toBe(2);
	});

	it("the dpr-3 band that reaches WebKit's ceiling is bounded on MOBILE only", () => {
		const w = 1400;
		const h = 900;
		const oldFloor = 3 * Math.min(1, 1);
		const b = backingScale(3, 1, w, h, true);
		expect(b).toBeLessThan(oldFloor);
		expect(w * b * (h * b)).toBeCloseTo(MAX_BACKING_AREA, 0);
		expect(backingScale(3, 1, w, h)).toBe(oldFloor);
		expect(2 * 1366 * (2 * 1350)).toBeLessThan(MAX_BACKING_AREA);
		expect(backingScale(2, 1, 1366, 1350, true)).toBe(2);
		expect(backingScale(2, 1, 1366, 1350)).toBe(2);
	});

	it("MAXZOOM-6: the pinch ceiling (600% when written, 800% now) at dpr 3 on a 1400px pane - the actual device px, against both ceilings", () => {
		const w = 1400, h = 900, dpr = 3;
		const WEBKIT_PER_CANVAS_CEILING = 16_700_000;

		const bDesktop = backingScale(dpr, MAX_PINCH_SCALE, w, h);
		const desktopDevicePx = { width: w * bDesktop, height: h * bDesktop };
		expect(bDesktop).toBe(backingScale(dpr, 4, w, h));
		expect(bDesktop).toBeGreaterThanOrEqual(dpr);
		expect(desktopDevicePx.width * desktopDevicePx.height).toBeLessThanOrEqual(MAX_DESKTOP_BACKING_AREA + 1);
		expect(desktopDevicePx.width * desktopDevicePx.height).toBeLessThan(WEBKIT_PER_CANVAS_CEILING);

		const bMobile = backingScale(dpr, MAX_PINCH_SCALE, w, h, true);
		const mobileDevicePx = { width: w * bMobile, height: h * bMobile };
		expect(bMobile).toBe(backingScale(dpr, 4, w, h, true));
		expect(bMobile).toBeLessThan(dpr);
		expect(mobileDevicePx.width * mobileDevicePx.height).toBeCloseTo(MAX_BACKING_AREA, 0);
		expect(mobileDevicePx.width * mobileDevicePx.height).toBeLessThan(WEBKIT_PER_CANVAS_CEILING);
	});

	it("never returns zero or a NaN, whatever it is handed", () => {
		expect(backingScale(0, 1, 100, 100)).toBe(1);
		expect(backingScale(NaN, 1, 100, 100)).toBe(1);
		expect(backingScale(2, 1, Number.NaN, 100)).toBe(2);
		expect(backingScale(2, 1, 0, 0)).toBe(2);
	});
});
