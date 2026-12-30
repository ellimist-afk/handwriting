import { describe, expect, it } from "vitest";
import type { InkOverlayPlugin } from "./InkOverlay";
import { beginTransform, handlePoints, leftLimit, stepTransform, transformedBox, wallSlide } from "./LassoTransform";

const PEN = { shift: false, input: "pen" as const };

interface Reading {
	camera: number; band?: number;
	font?: number; raster?: number; zoom?: number; column?: number | null;
}
const overlay = (r: Reading): InkOverlayPlugin => ({
	view: { get scrollDOM(): never { throw new Error("a layout read"); } },
	pinchScaleNow: r.zoom ?? 1, fontZoom: r.font ?? 1, band: r.band === undefined ? null : { left: r.band },
	rasterPan: r.raster === undefined ? null : { x: r.raster, y: 0 }, camera: { snapshot: { x: r.camera, y: 0, zoom: r.font ?? 1 } },
	viewportLayout: r.column === undefined ? null : { columnLocal: r.column },
}) as unknown as InkOverlayPlugin;

describe("where the left limit stands", () => {
	it.each<[string, Reading, number]>([
		["the paper beside the text at 100 percent", { camera: -150, band: 0 }, -150],
		["a page scrolled so far that the band went along: the same place", { camera: 250, band: 400 }, -150],
		["a band whose pixels stand off by a pan", { camera: -170, band: 0, raster: 20 }, -150],
		["a larger font than the note was written in", { camera: 200, band: 400, font: 1.25 }, -120],
		["a pane with no paper beside the text", { camera: 0, band: 0 }, 0],
		["a text that starts left of the page's edge", { camera: 12, band: 0 }, 0],
		["zoomed out: the column's place at 100 percent", { camera: -650, band: 0, zoom: 0.5, column: 150 }, -150],
		["zoomed in: the column's place at 100 percent", { camera: -20, band: 0, zoom: 2, column: 150 }, -150],
		["zoomed, a larger font", { camera: -20, band: 0, zoom: 2, column: 150, font: 1.25 }, -120],
		["zoomed, the column not measured", { camera: -650, band: 0, zoom: 0.5, column: null }, 0],
		["zoomed, no layout kept", { camera: -650, band: 0, zoom: 0.5 }, 0],
		["a camera with no number", { camera: NaN, band: 0 }, 0],
		["a note whose ink layer has no box yet", { camera: -150 }, 0],
	])("%s", (_name, reading, want) => {
		expect(leftLimit(overlay(reading))).toBeCloseTo(want, 9);
	});
});

describe("a step at a wall left of the text", () => {
	const box = { x: 40, y: 200, width: 200, height: 60 };
	const pulled = (left?: number) => {
		const from = handlePoints(box, 1).sw, g = beginTransform(box, "sw", from, 1);
		const step = stepTransform(g, { x: g.pivot.x + (from.x - g.pivot.x) * 3, y: g.pivot.y + (from.y - g.pivot.y) * 3 }, { ...PEN, left });
		return { x: transformedBox(box, step).x, scale: step.scale };
	};
	const turned = (of: typeof box, left?: number) => {
		const g = beginTransform(of, "rotate", handlePoints(of, 1).rotate, 1);
		return transformedBox(of, stepTransform(g, { x: g.pivot.x - 500, y: g.pivot.y }, { ...PEN, left })).x;
	};

	it("a corner pulled past it lands the box on it, at the size asked for", () => {
		expect(pulled(-150)).toEqual({ x: expect.closeTo(-150, 6), scale: expect.closeTo(3, 6) });
		expect(pulled(-500).x, "a pull that does not reach it is free").toBeCloseTo(-360, 6);
		expect(pulled().x, "a caller that names no limit has the text's left edge").toBeCloseTo(0, 6);
	});

	it("a quarter turn past it lands the box on it", () => {
		const tall = { x: -100, y: 100, width: 10, height: 300 };
		expect(turned(tall, -150)).toBeCloseTo(-150, 6);
		expect(turned(tall), "a caller that names no limit goes no further out than it stood").toBeCloseTo(-100, 6);
	});

	it("a box already further left than the limit may come back and goes no further out", () => {
		const at = { x: -300, y: 10, width: 50, height: 50 };
		expect(wallSlide(at, { ...at, x: -340 }, -150).x).toBeCloseTo(40, 9);
		expect(wallSlide(at, { ...at, x: -200 }, -150).x).toBe(0);
		expect(wallSlide({ ...at, x: 5 }, { ...at, x: -200 }, -150).x).toBeCloseTo(50, 9);
		expect(wallSlide({ ...at, x: 5 }, { ...at, x: -200 }).x).toBeCloseTo(200, 9);
	});

	it("the top stays a wall", () => {
		expect(wallSlide({ x: 5, y: 5, width: 5, height: 5 }, { x: 5, y: -9, width: 5, height: 5 }, -150)).toEqual({ x: 0, y: 9 });
	});
});
