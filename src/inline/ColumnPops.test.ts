import { describe, expect, it } from "vitest";
import { popFlipFor, popTopOffset } from "./PopPlacement";
import { TOOLBAR_CORNERS } from "./ToolbarCorner";

describe("popFlipFor on a column", () => {
	it("opens into the pane: right from the left edge, left from the right edge", () => {
		expect(popFlipFor("left-edge")).toBe("right");
		expect(popFlipFor("right-edge")).toBe("left");
	});

	it("the nine still open up or down", () => {
		for (const c of TOOLBAR_CORNERS) expect(["up", "down"]).toContain(popFlipFor(c));
	});
});

describe("popTopOffset", () => {
	const strip = { top: 200, bottom: 600 };
	const pane = { top: 0, bottom: 800 };

	it("centres the pop on its button", () => {
		expect(popTopOffset({ strip, button: { top: 300, bottom: 340 }, popHeight: 100, pane })).toBe(70);
	});

	it("clamps at the pane's top", () => {
		const high = { top: 10, bottom: 410 };
		expect(popTopOffset({ strip: high, button: { top: 20, bottom: 60 }, popHeight: 100, pane })).toBe(-10);
	});

	it("clamps at the pane's bottom", () => {
		const low = { top: 400, bottom: 790 };
		expect(popTopOffset({ strip: low, button: { top: 760, bottom: 800 }, popHeight: 100, pane })).toBe(300);
	});

	it("a pop taller than the pane keeps its top on the pane's top", () => {
		expect(popTopOffset({ strip, button: { top: 300, bottom: 340 }, popHeight: 900, pane })).toBe(-200);
	});
});
