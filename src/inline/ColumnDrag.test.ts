import { describe, expect, it } from "vitest";
import { anchorRestingCentre, nearestAnchor } from "./ToolbarDrag";
import type { ToolbarCorner } from "./ToolbarCorner";

const PANE = { left: 0, top: 0, right: 1000, bottom: 800 };
const COLUMN = { width: 40, height: 300 };
const INSET = 8;

const drop = (x: number, y: number, current: ToolbarCorner, size = COLUMN): ToolbarCorner =>
	nearestAnchor({ centre: { x, y }, pane: PANE, size, inset: INSET, current });

describe("edge column resting centres", () => {
	it("left edge: inset from the left, centred top to bottom", () => {
		expect(anchorRestingCentre("left-edge", PANE, COLUMN, INSET)).toEqual({ x: 28, y: 400 });
	});

	it("right edge: inset from the right, centred top to bottom", () => {
		expect(anchorRestingCentre("right-edge", PANE, COLUMN, INSET)).toEqual({ x: 972, y: 400 });
	});
});

describe("edge column drops", () => {
	it("a column dropped anywhere picks the nearer edge", () => {
		expect(drop(100, 50, "right-edge")).toBe("left-edge");
		expect(drop(900, 750, "left-edge")).toBe("right-edge");
	});

	it("a column dropped on a corner's spot stays a column", () => {
		const topLeft = anchorRestingCentre("top-left", PANE, COLUMN, INSET);
		expect(drop(topLeft.x, topLeft.y, "right-edge")).toBe("left-edge");
		const centre = anchorRestingCentre("middle-center", PANE, COLUMN, INSET);
		expect(["left-edge", "right-edge"]).toContain(drop(centre.x, centre.y, "left-edge"));
	});

	it("a row dropped on a column's spot stays a row", () => {
		const row = { width: 400, height: 40 };
		const left = anchorRestingCentre("left-edge", PANE, row, INSET);
		expect(drop(left.x, left.y, "top-right", row)).toBe("middle-left");
	});

	it("a dead-centre drop keeps the edge it started on", () => {
		expect(drop(500, 400, "left-edge")).toBe("left-edge");
		expect(drop(500, 400, "right-edge")).toBe("right-edge");
	});
});
