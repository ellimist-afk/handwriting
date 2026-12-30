import { describe, expect, it } from "vitest";
import css from "../../styles.css?raw";
import {
	DRAG_THRESHOLD_PX,
	TOOLBAR_ANCHOR_INSET_PX,
	anchorRestingCentre,
	dragPassedThreshold,
	nearestAnchor,
} from "./ToolbarDrag";
import {
	TOOLBAR_CORNERS,
	toolbarAnchorColumn,
	toolbarAnchorRow,
	toolbarCornerClass,
} from "./ToolbarCorner";
import type { ToolbarCorner } from "./ToolbarCorner";

const PANE = { left: 0, top: 0, right: 1000, bottom: 800 };
const STRIP = { width: 400, height: 40 };
const PILL = { width: 34, height: 34 };

const drop = (
	x: number,
	y: number,
	size = STRIP,
	current: ToolbarCorner = "top-right"
): ToolbarCorner =>
	nearestAnchor({
		centre: { x, y },
		pane: PANE,
		size,
		inset: TOOLBAR_ANCHOR_INSET_PX,
		current,
	});

describe("dragPassedThreshold: a tap stays a tap", () => {
	it("a contact that has not moved is not a drag", () => {
		expect(dragPassedThreshold(0, 0)).toBe(false);
	});

	it("pen jitter is not a drag - the whole reason the pill can still be tapped", () => {
		expect(dragPassedThreshold(1, 0)).toBe(false);
		expect(dragPassedThreshold(-2, 2)).toBe(false);
		expect(dragPassedThreshold(3, 4)).toBe(false);
	});

	it("exactly the threshold is still a tap - BEYOND it is the drag", () => {
		expect(dragPassedThreshold(DRAG_THRESHOLD_PX, 0)).toBe(false);
		expect(dragPassedThreshold(0, -DRAG_THRESHOLD_PX)).toBe(false);
		expect(dragPassedThreshold(DRAG_THRESHOLD_PX + 1, 0)).toBe(true);
	});

	it("measures the distance, not either axis on its own", () => {
		expect(dragPassedThreshold(5, 5)).toBe(true);
		expect(dragPassedThreshold(-5, -5)).toBe(true);
		expect(dragPassedThreshold(4, 4)).toBe(false);
	});

	it("is symmetric in direction", () => {
		for (const [dx, dy] of [
			[9, 0],
			[-9, 0],
			[0, 9],
			[0, -9],
		]) {
			expect(dragPassedThreshold(dx!, dy!), `${dx},${dy}`).toBe(true);
		}
	});
});

describe("anchorRestingCentre: where the 3x3 grid puts the strip's middle", () => {
	it("returns all nine distinct expected centres for the expanded strip", () => {
		const expected: Record<(typeof TOOLBAR_CORNERS)[number], { x: number; y: number }> = {
			"top-left": { x: 208, y: 28 },
			"top-center": { x: 500, y: 28 },
			"top-right": { x: 792, y: 28 },
			"middle-left": { x: 208, y: 400 },
			"middle-center": { x: 500, y: 400 },
			"middle-right": { x: 792, y: 400 },
			"bottom-left": { x: 208, y: 772 },
			"bottom-center": { x: 500, y: 772 },
			"bottom-right": { x: 792, y: 772 },
		};
		for (const corner of TOOLBAR_CORNERS) {
			expect(anchorRestingCentre(corner, PANE, STRIP, 8), corner).toEqual(expected[corner]);
		}
		expect(new Set(Object.values(expected).map(({ x, y }) => `${x},${y}`))).toHaveLength(9);
	});

	it("uses the pane midline for the whole middle row in both toolbar sizes", () => {
		for (const size of [STRIP, PILL]) {
			for (const corner of ["middle-left", "middle-center", "middle-right"] as const) {
				expect(anchorRestingCentre(corner, PANE, size, 8).y, corner).toBe(400);
			}
		}
	});

	it("keeps the centre column centred as the toolbar width changes", () => {
		for (const size of [STRIP, PILL, { width: 984, height: 40 }]) {
			for (const corner of ["top-center", "middle-center", "bottom-center"] as const) {
				expect(anchorRestingCentre(corner, PANE, size, 8).x, corner).toBe(500);
			}
		}
	});

	it("keeps top and bottom edge centres concentric in the pill size", () => {
		expect(anchorRestingCentre("top-center", PANE, PILL, 8).y).toBe(25);
		expect(anchorRestingCentre("bottom-center", PANE, PILL, 8).y).toBe(775);
	});
});

describe("nearestAnchor: which cell of the 3x3 grid a drop landed on", () => {
	it("a drop right on an anchor's resting centre chooses that anchor", () => {
		for (const corner of TOOLBAR_CORNERS) {
			const at = anchorRestingCentre(corner, PANE, STRIP, TOOLBAR_ANCHOR_INSET_PX);
			expect(drop(at.x, at.y, STRIP, "bottom-right"), corner).toBe(corner);
			expect(drop(at.x, at.y, STRIP, "top-left"), corner).toBe(corner);
		}
	});

	it("retains top and bottom drops and adds all three centre-height drops", () => {
		expect(drop(208, 100)).toBe("top-left");
		expect(drop(500, 100)).toBe("top-center");
		expect(drop(792, 100)).toBe("top-right");
		expect(drop(208, 400)).toBe("middle-left");
		expect(drop(500, 400)).toBe("middle-center");
		expect(drop(792, 400)).toBe("middle-right");
		expect(drop(208, 700)).toBe("bottom-left");
		expect(drop(500, 700)).toBe("bottom-center");
		expect(drop(792, 700)).toBe("bottom-right");
	});

	it("the same drop lands differently for the strip and for the collapsed pill", () => {
		expect(drop(350, 28, STRIP, "bottom-right")).toBe("top-left");
		expect(drop(350, 28, PILL, "bottom-right")).toBe("top-center");
	});

	it("a strip as wide as the pane allows leaves the placement where it was", () => {
		const wide = { width: PANE.right - 2 * TOOLBAR_ANCHOR_INSET_PX, height: 40 };
		for (const corner of ["top-left", "top-right", "top-center"] as ToolbarCorner[]) {
			expect(anchorRestingCentre(corner, PANE, wide, TOOLBAR_ANCHOR_INSET_PX).x).toBe(500);
			expect(drop(500, 28, wide, corner), corner).toBe(corner);
		}
	});

	it("but a tie never pins the strip to the edge it started on", () => {
		const wide = { width: PANE.right - 2 * TOOLBAR_ANCHOR_INSET_PX, height: 40 };
		expect(drop(500, 772, wide, "top-left")).toBe("bottom-right");
		expect(drop(500, 772, wide, "bottom-center")).toBe("bottom-center");
	});
});

describe("styles.css - the anchor inset the drop rule assumes is the one the sheet uses", () => {
	const bare = css.replace(/\/\*[\s\S]*?\*\//g, " ");

	it("every base corner rule holds the strip that far off the pane's edge", () => {
		for (const corner of TOOLBAR_CORNERS) {
			const selector = `.handwriting-mobile-tools.${toolbarCornerClass(corner)}`;
			const rule = bare.match(
				new RegExp(`(?:^|,|\\})[^{}]*${selector.replace(/\./g, "\\.")}\\s*(?:,[^{}]*)?\\{([^{}]*)\\}`)
			);
			expect(rule, `rule missing: ${selector}`).not.toBeNull();
			const vertical =
				toolbarAnchorRow(corner) === "middle"
					? (["top", "bottom"] as const)
					: ([toolbarAnchorRow(corner)] as const);
			const column = toolbarAnchorColumn(corner);
			const horizontal = column === "center" ? [] : [column];
			for (const edge of [...vertical, ...horizontal]) {
				expect(
					rule![1],
					`${selector} does not hold the strip ${TOOLBAR_ANCHOR_INSET_PX}px off the ${edge} bound`
				).toMatch(
					new RegExp(
						`${edge}:\\s*calc\\(\\s*env\\([^)]*\\)\\s*\\+\\s*${TOOLBAR_ANCHOR_INSET_PX}px\\s*\\)`
					)
				);
			}
		}
	});
});
