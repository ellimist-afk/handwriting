import { describe, expect, it } from "vitest";
import { columnBudgetTop, stripClearance } from "./StripClearance";

const PANE = { left: 0, top: 0, right: 1000, bottom: 800 };
const GAP = 8;
const RIGHT = { left: 952, right: 992, top: 200, bottom: 600 };
const LEFT = { left: 8, right: 48, top: 200, bottom: 600 };

describe("column clearance", () => {
	it("no overlap, no move", () => {
		const actions = { left: 900, right: 990, top: 0, bottom: 30 };
		expect(stripClearance({ corner: "right-edge", strip: RIGHT, actions, pane: PANE, gap: GAP })).toEqual({ x: 0, y: 0 });
	});

	it("overlapping the actions row goes down, never sideways, even where sideways fits", () => {
		const tall = { ...RIGHT, top: 10 };
		const actions = { left: 900, right: 1000, top: 0, bottom: 30 };
		expect(stripClearance({ corner: "right-edge", strip: tall, actions, pane: PANE, gap: GAP })).toEqual({ x: 0, y: 28 });
	});

	it("overlapping the zoom bar goes down below it", () => {
		const zoomBar = { left: 940, right: 996, top: 52, bottom: 260 };
		expect(stripClearance({ corner: "right-edge", strip: RIGHT, actions: null, zoomBar, pane: PANE, gap: GAP })).toEqual({
			x: 0,
			y: 68,
		});
	});

	it("both in the way: clears whichever ends lower", () => {
		const tall = { ...RIGHT, top: 10 };
		const actions = { left: 900, right: 1000, top: 0, bottom: 30 };
		const zoomBar = { left: 940, right: 996, top: 40, bottom: 200 };
		expect(
			stripClearance({ corner: "right-edge", strip: tall, actions, zoomBar, pane: PANE, gap: GAP })
		).toEqual({ x: 0, y: 198 });
	});

	it("a zero-size zoom bar (hidden) is not in the way", () => {
		const zoomBar = { left: 0, right: 0, top: 0, bottom: 0 };
		expect(stripClearance({ corner: "right-edge", strip: RIGHT, actions: null, zoomBar, pane: PANE, gap: GAP })).toEqual({
			x: 0,
			y: 0,
		});
	});

	it("the left edge goes down too", () => {
		const tall = { ...LEFT, top: 10 };
		const actions = { left: 0, right: 120, top: 0, bottom: 30 };
		expect(stripClearance({ corner: "left-edge", strip: tall, actions, pane: PANE, gap: GAP })).toEqual({ x: 0, y: 28 });
	});
});

describe("column budget top: the room starts under what stands across the column", () => {
	const PANE_AT_100 = { ...PANE, top: 100, bottom: 900 };

	it("nothing in the way: the inset", () => {
		expect(columnBudgetTop(RIGHT, PANE, [null, null], GAP, 8)).toBe(8);
	});

	it("a PDF leaf's actions row across the column: its bottom + gap, in pane px", () => {
		const actions = { left: 900, right: 1000, top: 100, bottom: 140 };
		expect(columnBudgetTop(RIGHT, PANE_AT_100, [actions, null], GAP, 8)).toBe(48);
	});

	it("both in the way: the lower one wins", () => {
		const actions = { left: 900, right: 1000, top: 0, bottom: 30 };
		const zoomBar = { left: 940, right: 996, top: 40, bottom: 200 };
		expect(columnBudgetTop(RIGHT, PANE, [actions, zoomBar], GAP, 8)).toBe(208);
	});

	it("an obstacle beside the column, not across it, costs nothing", () => {
		const actions = { left: 900, right: 1000, top: 0, bottom: 30 };
		expect(columnBudgetTop(LEFT, PANE, [actions, null], GAP, 8)).toBe(8);
	});

	it("a zero-size box (hidden) costs nothing", () => {
		expect(columnBudgetTop(RIGHT, PANE, [{ left: 0, right: 0, top: 0, bottom: 0 }, null], GAP, 8)).toBe(8);
	});

	it("budget and clearance agree: a column planned to the budget and then moved ends inside the pane", () => {
		const actions = { left: 900, right: 1000, top: 0, bottom: 120 };
		const top = columnBudgetTop(RIGHT, PANE, [actions, null], GAP, 8);
		const height = PANE.bottom - 8 - top;
		const strip = { ...RIGHT, top: (PANE.bottom - height) / 2, bottom: (PANE.bottom + height) / 2 };
		const move = stripClearance({ corner: "right-edge", strip, actions, pane: PANE, gap: GAP });
		expect(strip.top + move.y).toBe(top);
		expect(strip.bottom + move.y).toBeLessThanOrEqual(PANE.bottom - 8);
	});
});

describe("the nine are unchanged by the column branch", () => {
	it("a top-right row still dodges sideways when it fits", () => {
		const strip = { left: 700, right: 992, top: 8, bottom: 48 };
		const actions = { left: 900, right: 1000, top: 0, bottom: 30 };
		expect(stripClearance({ corner: "top-right", strip, actions, pane: PANE, gap: GAP })).toEqual({ x: -(992 - 900 + 8), y: 0 });
	});

	it("a row ignores the zoom bar, as before", () => {
		const strip = { left: 700, right: 992, top: 8, bottom: 48 };
		const zoomBar = { left: 940, right: 996, top: 0, bottom: 260 };
		expect(stripClearance({ corner: "top-right", strip, actions: null, zoomBar, pane: PANE, gap: GAP })).toEqual({ x: 0, y: 0 });
	});
});
