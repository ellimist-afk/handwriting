import { describe, expect, it } from "vitest";
import { snapChipOrigin, SNAP_CHIP_W, SNAP_CHIP_H } from "./SnapChip";

const PANE = { width: 800, height: 600 };
const covers = (at: { left: number; top: number }, x: number, y: number): boolean =>
	x >= at.left && x <= at.left + SNAP_CHIP_W && y >= at.top && y <= at.top + SNAP_CHIP_H;

describe("the snap chip never covers the end of the stroke it offers to replace", () => {
	for (const [x, y] of [
		[400, 300],
		[790, 300],
		[400, 590],
	] as const) {
		it(`control: stroke ending at (${x}, ${y})`, () => {
			const at = snapChipOrigin(x, y, PANE);
			expect(covers(at, x, y), `chip at ${JSON.stringify(at)} covers the stroke end`).toBe(false);
		});
	}

	for (const [x, y] of [
		[790, 590],
		[780, 585],
	] as const) {
		it(`stroke ending near the bottom-right corner at (${x}, ${y})`, () => {
			const at = snapChipOrigin(x, y, PANE);
			expect(covers(at, x, y), `chip at ${JSON.stringify(at)} covers the stroke end`).toBe(false);
		});
	}

	it("control: the chip stays inside the pane at the corner", () => {
		const at = snapChipOrigin(790, 590, PANE);
		expect(at.left).toBeGreaterThanOrEqual(0);
		expect(at.top).toBeGreaterThanOrEqual(0);
		expect(at.left + SNAP_CHIP_W).toBeLessThanOrEqual(PANE.width);
		expect(at.top + SNAP_CHIP_H).toBeLessThanOrEqual(PANE.height);
	});
});
