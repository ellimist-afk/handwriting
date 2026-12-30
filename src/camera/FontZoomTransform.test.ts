import { describe, expect, it } from "vitest";
import { screenToWorld, worldToScreen } from "./coordinates";
import { noteToVisual, visualToNote } from "../inline/ZoomScale";

interface Frame {
	overlayLeft: number;
	overlayTop: number;
	contentLeft: number;
	documentTop: number;
	cssScale: number;
	zoom: number;
}

function cameraFor(f: Frame) {
	const total = f.cssScale * f.zoom;
	return {
		x: visualToNote(f.overlayLeft - f.contentLeft, total),
		y: visualToNote(f.overlayTop - f.documentTop, total),
		zoom: f.zoom,
	};
}

function pointerToWorld(f: Frame, clientX: number, clientY: number) {
	const cam = cameraFor(f);
	return screenToWorld(
		cam,
		visualToNote(clientX - f.overlayLeft, f.cssScale),
		visualToNote(clientY - f.overlayTop, f.cssScale)
	);
}

function worldToVisual(f: Frame, wx: number, wy: number) {
	const cam = cameraFor(f);
	const s = worldToScreen(cam, wx, wy);
	return {
		x: f.overlayLeft + noteToVisual(s.x, f.cssScale),
		y: f.overlayTop + noteToVisual(s.y, f.cssScale),
	};
}

const FRAMES: Frame[] = [
	{ overlayLeft: 413.5, overlayTop: 78.29, contentLeft: 445, documentTop: 48.79, cssScale: 1, zoom: 1 },
	{ overlayLeft: 413.5, overlayTop: 78.29, contentLeft: 445, documentTop: 48.79, cssScale: 1, zoom: 1.875 },
	{ overlayLeft: 413.5, overlayTop: 78.29, contentLeft: 445, documentTop: 48.79, cssScale: 1, zoom: 0.5 },
	{ overlayLeft: 413.5, overlayTop: 78.29, contentLeft: -15962.23, documentTop: 290.79, cssScale: 1, zoom: 1.875 },
	{ overlayLeft: 200, overlayTop: 50, contentLeft: 260, documentTop: 30, cssScale: 1.25, zoom: 2.5 },
	{ overlayLeft: 413.5, overlayTop: 78.29, contentLeft: 445, documentTop: -4200, cssScale: 1, zoom: 1.4 },
];

const POINTS: Array<[number, number]> = [
	[450, 100],
	[900, 400],
	[1400, 800],
];

describe("font-zoom transform — forward and inverse are true inverses", () => {
	it("round-trips representative points in every frame (≤1e-9 px)", () => {
		for (const f of FRAMES) {
			for (const [vx, vy] of POINTS) {
				const w = pointerToWorld(f, vx, vy);
				const back = worldToVisual(f, w.x, w.y);
				expect(Math.abs(back.x - vx)).toBeLessThan(1e-9);
				expect(Math.abs(back.y - vy)).toBeLessThan(1e-9);
			}
		}
	});

	it("REGRESSION: a right-side pointer renders on the right at zoom 1.875", () => {
		const f = FRAMES[1]!;
		const w = pointerToWorld(f, 1400, 300);
		const back = worldToVisual(f, w.x, w.y);
		expect(back.x).toBeCloseTo(1400, 6);
		expect(Math.abs(back.x - 1400 / f.zoom)).toBeGreaterThan(100);
	});

	it("the note origin stays anchored at the content origin at every zoom", () => {
		for (const f of FRAMES) {
			const v = worldToVisual(f, 0, 0);
			expect(v.x).toBeCloseTo(f.contentLeft, 6);
			expect(v.y).toBeCloseTo(f.documentTop, 6);
		}
	});

	it("ink scales about the origin: rendered distance = note × cssScale × zoom", () => {
		for (const f of FRAMES) {
			const a = worldToVisual(f, 0, 0);
			const b = worldToVisual(f, 100, 100);
			expect(b.x - a.x).toBeCloseTo(100 * f.cssScale * f.zoom, 6);
			expect(b.y - a.y).toBeCloseTo(100 * f.cssScale * f.zoom, 6);
		}
	});

	it("zoom round trip returns ink to the identical visual position", () => {
		const rest = FRAMES[0]!;
		const zoomed = FRAMES[1]!;
		const w = pointerToWorld(rest, 1234.5, 456.7);
		const home = worldToVisual(rest, w.x, w.y);
		void worldToVisual(zoomed, w.x, w.y);
		const back = worldToVisual(rest, w.x, w.y);
		expect(back.x).toBe(home.x);
		expect(back.y).toBe(home.y);
	});
});
