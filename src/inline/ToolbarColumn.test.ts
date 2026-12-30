import { describe, expect, it } from "vitest";
import {
	DEFAULT_TOOLBAR_CORNER,
	TOOLBAR_COLUMNS,
	TOOLBAR_CORNERS,
	allToolbarCornerClasses,
	allToolbarPlacementClasses,
	collapseChevronGlyph,
	collapseChevronIcon,
	isColumnPlacement,
	normalizeToolbarCorner,
	previewCornerFor,
	toolbarCornerClass,
} from "./ToolbarCorner";

const NINE = [
	"top-right",
	"top-left",
	"top-center",
	"middle-right",
	"middle-left",
	"middle-center",
	"bottom-right",
	"bottom-left",
	"bottom-center",
] as const;

describe("edge placements: values", () => {
	it("the two edges normalise to themselves", () => {
		expect(normalizeToolbarCorner("left-edge")).toBe("left-edge");
		expect(normalizeToolbarCorner("right-edge")).toBe("right-edge");
	});

	it("the nine and junk normalise as before", () => {
		for (const c of NINE) expect(normalizeToolbarCorner(c)).toBe(c);
		for (const junk of ["edge", "left", "Left-edge", "", 3, null, undefined, { c: "left-edge" }]) {
			expect(normalizeToolbarCorner(junk)).toBe(DEFAULT_TOOLBAR_CORNER);
		}
	});

	it("TOOLBAR_CORNERS is still exactly the nine, and the columns are the two", () => {
		expect([...TOOLBAR_CORNERS]).toEqual([...NINE]);
		expect([...TOOLBAR_COLUMNS]).toEqual(["left-edge", "right-edge"]);
	});

	it("isColumnPlacement is true for the two only", () => {
		for (const c of NINE) expect(isColumnPlacement(c)).toBe(false);
		expect(isColumnPlacement("left-edge")).toBe(true);
		expect(isColumnPlacement("right-edge")).toBe(true);
	});
});

describe("edge placements: classes", () => {
	it("the row sweep stays nine; the placement sweep is eleven, unique", () => {
		expect(allToolbarCornerClasses()).toHaveLength(9);
		const all = allToolbarPlacementClasses();
		expect(all).toHaveLength(11);
		expect(new Set(all).size).toBe(11);
		expect(all).toContain("handwriting-corner-left-edge");
		expect(all).toContain("handwriting-corner-right-edge");
		expect(toolbarCornerClass("right-edge")).toBe("handwriting-corner-right-edge");
	});
});

describe("edge placements: chevrons", () => {
	it("the collapse chevron points at the edge the column stands on", () => {
		expect(collapseChevronIcon("left-edge")).toBe("chevron-left");
		expect(collapseChevronIcon("right-edge")).toBe("chevron-right");
		expect(collapseChevronGlyph("left-edge")).toBe("<");
		expect(collapseChevronGlyph("right-edge")).toBe(">");
	});
});

describe("settings fold-order preview keeps a row", () => {
	it("an edge maps to the top corner on its side; the nine map to themselves", () => {
		expect(previewCornerFor("left-edge")).toBe("top-left");
		expect(previewCornerFor("right-edge")).toBe("top-right");
		for (const c of NINE) expect(previewCornerFor(c)).toBe(c);
	});
});
