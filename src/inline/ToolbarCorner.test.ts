import { describe, expect, it } from "vitest";
import { codeOnly } from "../CodeOnly";
import {
	DEFAULT_TOOLBAR_CORNER,
	TOOLBAR_CORNERS,
	TOOLBAR_CORNER_LABELS,
	collapseChevronGlyph,
	collapseChevronIcon,
	isCenterColumnAnchor,
	isMiddleAnchor,
	allToolbarCornerClasses,
	normalizeToolbarCorner,
	toolbarAnchorColumn,
	toolbarAnchorRow,
	toolbarCornerClass,
} from "./ToolbarCorner";
import css from "../../styles.css?raw";

describe("ToolbarCorner", () => {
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

	it("offers the exact 3x3 grid and keeps the shipped default", () => {
		expect(TOOLBAR_CORNERS).toEqual(NINE);
		expect(DEFAULT_TOOLBAR_CORNER).toBe("top-right");
	});

	it("keeps all six prior values exactly as they were persisted", () => {
		for (const corner of [
			"top-right",
			"top-left",
			"top-center",
			"bottom-right",
			"bottom-left",
			"bottom-center",
		] as const) {
			expect(TOOLBAR_CORNERS).toContain(corner);
			expect(normalizeToolbarCorner(corner)).toBe(corner);
		}
	});

	it("accepts the three new middle-row values", () => {
		for (const corner of ["middle-right", "middle-left", "middle-center"] as const) {
			expect(normalizeToolbarCorner(corner)).toBe(corner);
		}
	});

	it("gives the nine values their exact labels", () => {
		expect(TOOLBAR_CORNER_LABELS).toEqual([
			{ value: "top-right", label: "Top right" },
			{ value: "top-left", label: "Top left" },
			{ value: "top-center", label: "Top middle" },
			{ value: "middle-right", label: "Middle right" },
			{ value: "middle-left", label: "Middle left" },
			{ value: "middle-center", label: "Middle center" },
			{ value: "bottom-right", label: "Bottom right" },
			{ value: "bottom-left", label: "Bottom left" },
			{ value: "bottom-center", label: "Bottom middle" },
		]);
	});

	it("keeps row and column explicit, including both meanings of middle", () => {
		expect(toolbarAnchorRow("middle-right")).toBe("middle");
		expect(toolbarAnchorColumn("middle-right")).toBe("right");
		expect(toolbarAnchorRow("top-center")).toBe("top");
		expect(toolbarAnchorColumn("top-center")).toBe("center");
		expect(isCenterColumnAnchor("middle-center")).toBe(true);
		expect(isCenterColumnAnchor("middle-right")).toBe(false);
		expect(isMiddleAnchor("top-center")).toBe(true);
		expect(isMiddleAnchor("middle-center")).toBe(true);
		expect(isMiddleAnchor("middle-right")).toBe(false);
	});

	it("offers exactly one label per placement, in the same order", () => {
		expect(TOOLBAR_CORNER_LABELS.map((r) => r.value)).toEqual([...TOOLBAR_CORNERS]);
	});

	it("turns anything off disk into a real corner", () => {
		expect(normalizeToolbarCorner("bottom-left")).toBe("bottom-left");
		expect(normalizeToolbarCorner("sideways")).toBe(DEFAULT_TOOLBAR_CORNER);
		expect(normalizeToolbarCorner(undefined)).toBe(DEFAULT_TOOLBAR_CORNER);
		expect(normalizeToolbarCorner(null)).toBe(DEFAULT_TOOLBAR_CORNER);
		expect(normalizeToolbarCorner(3)).toBe(DEFAULT_TOOLBAR_CORNER);
		expect(normalizeToolbarCorner({ corner: "top-left" })).toBe(DEFAULT_TOOLBAR_CORNER);
	});

	it("labels every corner exactly once, for the dropdown", () => {
		expect(TOOLBAR_CORNER_LABELS.map((o) => o.value).sort()).toEqual([...TOOLBAR_CORNERS].sort());
	});

	it("gives each corner its own class, and can list them all to clear", () => {
		const classes = allToolbarCornerClasses();
		expect(classes).toEqual(NINE.map((corner) => `handwriting-corner-${corner}`));
		expect(new Set(classes).size).toBe(TOOLBAR_CORNERS.length);
		for (const c of TOOLBAR_CORNERS) expect(classes).toContain(toolbarCornerClass(c));
	});

	it("every corner class actually exists in the stylesheet", () => {
		const cssCode = codeOnly(css);
		for (const corner of TOOLBAR_CORNERS) {
			expect(cssCode).toContain(`.${toolbarCornerClass(corner)}`);
		}
	});
});

describe("the stylesheet check reads rules, not sentences", () => {
	const CLASS = toolbarCornerClass(DEFAULT_TOOLBAR_CORNER);

	it("accepts a real rule", () => {
		expect(codeOnly(`.handwriting-mobile-tools.${CLASS} { top: 0; }\n`)).toContain(`.${CLASS}`);
	});

	it("does NOT accept a comment that merely names the class", () => {
		const named = `/* Corners get one positioning rule each: .${CLASS} and three more. */\n`;
		expect(codeOnly(named)).not.toContain(`.${CLASS}`);
	});

	it("does NOT accept a rule that has been commented out", () => {
		const retired = `/*\n.handwriting-mobile-tools.${CLASS} { top: 0; }\n*/\n`;
		expect(codeOnly(retired)).not.toContain(`.${CLASS}`);
	});
});

describe("collapseChevronIcon: the arrow names the edge the strip goes to", () => {
	it("points sideways for the four corners, as it always has", () => {
		expect(collapseChevronIcon("top-right")).toBe("chevron-right");
		expect(collapseChevronIcon("bottom-right")).toBe("chevron-right");
		expect(collapseChevronIcon("top-left")).toBe("chevron-left");
		expect(collapseChevronIcon("bottom-left")).toBe("chevron-left");
	});

	it("points at the edge for the top and bottom centre-column anchors", () => {
		expect(collapseChevronIcon("top-center")).toBe("chevron-up");
		expect(collapseChevronIcon("bottom-center")).toBe("chevron-down");
	});

	it("uses each side for the middle row and a neutral centre", () => {
		expect(collapseChevronIcon("middle-left")).toBe("chevron-left");
		expect(collapseChevronIcon("middle-right")).toBe("chevron-right");
		expect(collapseChevronIcon("middle-center")).toBe("minus");
	});

	it("has a glyph fallback for every placement, matching the icon", () => {
		const want: Record<string, string> = {
			"top-right": ">",
			"top-left": "<",
			"top-center": "^",
			"middle-right": ">",
			"middle-left": "<",
			"middle-center": "−",
			"bottom-right": ">",
			"bottom-left": "<",
			"bottom-center": "v",
		};
		for (const corner of TOOLBAR_CORNERS) {
			expect(collapseChevronGlyph(corner), corner).toBe(want[corner]);
		}
	});
});
