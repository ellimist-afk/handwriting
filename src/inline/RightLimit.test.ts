import { describe, expect, it } from "vitest";
import type { InkOverlayPlugin } from "./InkOverlay";
import { beginTransform, handlePoints, rightLimit, stepTransform, transformedBox, wallSlide } from "./LassoTransform";

const ROUNDED = 0.02;

interface Reading {
	canvas?: boolean; zoom?: number; font?: number;
	view?: { path?: string; clientWidth: number; originLeft: number } | null;
	layout?: { width: number; gutterScreen: number; columnLocal: number | null; externalScale?: number } | null;
}
const overlay = (r: Reading): InkOverlayPlugin => ({
	view: { get scrollDOM(): never { throw new Error("a layout read"); } },
	canvasMode: r.canvas ?? false, pinchScaleNow: r.zoom ?? 1, fontZoom: r.font ?? 1, filePath: () => "a.md",
	sidewaysView: r.view ? { path: "a.md", scrollLeft: 0, fontZoom: r.font ?? 1, ...r.view } : null,
	viewportLayout: r.layout ? { externalScale: 1, ...r.layout } : null,
}) as unknown as InkOverlayPlugin;

const VIEW = { clientWidth: 985, originLeft: 142.5 };
const layout = (gutterScreen: number) => ({ width: 1000, gutterScreen, columnLocal: 142.5 });

describe("where the right limit stands", () => {
	it.each<[string, Reading, number]>([
		["the pane's right edge at 100 percent", { view: VIEW }, 842.5],
		["a larger font than the note was written in", { view: VIEW, font: 1.25 }, 674],
		["zoomed out: the pane less its scrollbar, from the column's place at 100 percent", { zoom: 0.5, layout: layout(15) }, 842.5],
		["zoomed in: the same edge", { zoom: 2, layout: layout(30) }, 842.5],
		["zoomed, a larger font", { zoom: 2, layout: layout(30), font: 1.25 }, 674],
		["zoomed, a window drawn larger", { zoom: 0.5, layout: { ...layout(30), externalScale: 2 } }, 842.5],
	])("%s", (_name, reading, want) => {
		expect(rightLimit(overlay(reading))).toBeCloseTo(want - ROUNDED, 9);
	});

	it.each<[string, Reading]>([
		["Infinite canvas on", { canvas: true, view: VIEW }],
		["Infinite canvas on, zoomed", { canvas: true, zoom: 0.5, layout: layout(15) }],
		["the pane not measured", {}],
		["another note's numbers", { view: { ...VIEW, path: "b.md" } }],
		["zoomed, no layout kept", { zoom: 0.5, view: VIEW }],
		["zoomed, the column not measured", { zoom: 0.5, layout: { ...layout(15), columnLocal: null } }],
		["a pane that is hidden", { view: { clientWidth: 0, originLeft: 0 } }],
	])("none: %s", (_name, reading) => {
		expect(rightLimit(overlay(reading))).toBe(Infinity);
	});
});

describe("a corner's pull between the two limits", () => {
	const pull = (box: { x: number; y: number; width: number; height: number }, corner: "se" | "sw", times: number, right?: number) => {
		const from = handlePoints(box, 1)[corner], g = beginTransform(box, corner, from, 1);
		const step = stepTransform(g, { x: g.pivot.x + (from.x - g.pivot.x) * times, y: g.pivot.y + (from.y - g.pivot.y) * times }, { shift: false, input: "pen", left: -150, right });
		const out = transformedBox(box, step);
		return { left: out.x, right: out.x + out.width, times: step.scale };
	};
	const near = (left: number, right: number, times: number) => ({ left: expect.closeTo(left, 6), right: expect.closeTo(right, 6), times: expect.closeTo(times, 6) });
	const box = { x: 500, y: 200, width: 200, height: 60 };

	it("past the right limit it lands on it, at the size asked for", () => {
		expect(pull(box, "se", 1.5, 850)).toEqual(near(500, 800, 1.5));
		expect(pull(box, "se", 3, 850)).toEqual(near(250, 850, 3));
	});

	it("it grows no wider than from one limit to the other, by either corner", () => {
		expect(pull(box, "se", 9, 850)).toEqual(near(-150, 850, 5));
		expect(pull(box, "sw", 9, 850)).toEqual(near(-150, 850, 5));
	});

	it("a box already further right goes no further out, may get smaller and is not moved in", () => {
		const out = { ...box, x: 800 };
		expect(pull(out, "se", 1.5, 850)).toEqual(near(700, 1000, 1.5));
		expect(pull(out, "se", 9, 850)).toEqual(near(-150, 1000, 5.75));
		expect(pull(out, "sw", 0.5, 850)).toEqual(near(900, 1000, 0.5));
	});

	it("a caller that names no right limit has none, and no widest size", () => {
		expect(pull(box, "se", 9)).toEqual(near(500, 2300, 9));
		expect(pull(box, "sw", 9)).toEqual(near(-150, 1650, 9));
	});
});

it("a slide: onto the right limit, never in from further out, and onto the left one where the box is too wide for both", () => {
	const at = { x: 500, y: 10, width: 100, height: 50 };
	expect(wallSlide(at, { ...at, x: 800 }, -150, 850).x).toBeCloseTo(-50, 9);
	expect(wallSlide(at, { ...at, x: 800 }, -150).x, "none named, none kept").toBe(0);
	expect(wallSlide({ ...at, x: 900 }, { ...at, x: 890 }, -150, 850).x, "part of the way back").toBe(0);
	expect(wallSlide({ ...at, x: 900 }, { ...at, x: 950 }, -150, 850).x, "no further out").toBeCloseTo(-50, 9);
	expect(wallSlide(at, { ...at, x: 0, width: 1200 }, -150, 850).x, "too wide").toBeCloseTo(-150, 9);
});
