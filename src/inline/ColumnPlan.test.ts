import { describe, expect, it } from "vitest";
import { columnPlan } from "./StripOverflow";

const CELL = 38;
const GAP = 2;
const items = (ids: string[]) => ids.map((id) => ({ id, height: CELL + GAP }));
const SIX = items(["a", "b", "c", "d", "e", "f"]);
const base = { fixed: 3 * (CELL + GAP), fixedCells: 2, cell: CELL, gap: GAP, demote: ["a", "b", "c", "d", "e", "f"] };

describe("columnPlan", () => {
	it("a stack that fits is one column, nothing moved, no chevron", () => {
		const plan = columnPlan({ ...base, available: 400, items: SIX });
		expect(plan).toEqual({ columns: 1, rows: 0, moved: [], chevron: false, fits: true });
	});

	it("exactly as tall as the room is still one column", () => {
		expect(columnPlan({ ...base, available: 360, items: SIX }).columns).toBe(1);
	});

	it("too tall for one column becomes two, every button kept", () => {
		const plan = columnPlan({ ...base, available: 200, items: SIX });
		expect(plan).toEqual({ columns: 2, rows: 4, moved: [], chevron: false, fits: true });
	});

	it("More never appears while two columns would still fit", () => {
		const plan = columnPlan({ ...base, available: 158, items: SIX });
		expect(plan.columns).toBe(2);
		expect(plan.chevron).toBe(false);
		expect(plan.moved).toEqual([]);
	});

	it("too tall for two columns folds in the fold order, last demoted reads first", () => {
		const plan = columnPlan({ ...base, available: 118, items: SIX });
		expect(plan.columns).toBe(2);
		expect(plan.rows).toBe(3);
		expect(plan.chevron).toBe(true);
		expect(plan.moved).toEqual(["c", "b", "a"]);
		expect(plan.fits).toBe(true);
	});

	it("an id the strip does not have costs nothing and moves nothing", () => {
		const plan = columnPlan({ ...base, demote: ["a", "zz", "b", "c"], available: 118, items: SIX });
		expect(plan.moved).toEqual(["c", "b", "a"]);
	});

	it("fully folded and still too tall at two takes a third column, nothing more folds", () => {
		const plan = columnPlan({ ...base, demote: ["a"], available: 118, items: SIX });
		expect(plan).toEqual({ columns: 3, rows: 3, moved: ["a"], chevron: true, fits: true });
	});

	it("then a fourth: the fewest columns whose rows fit", () => {
		const plan = columnPlan({ ...base, demote: ["a"], available: 78, items: SIX });
		expect(plan).toEqual({ columns: 4, rows: 2, moved: ["a"], chevron: true, fits: true });
	});

	it("a third column only once every demotable button has folded", () => {
		const plan = columnPlan({ ...base, available: 118, items: SIX });
		expect(plan.columns).toBe(2);
		expect(plan.moved).toEqual(["c", "b", "a"]);
	});

	it("a pane too narrow for the columns: as many as fit, and it runs past the bottom", () => {
		const plan = columnPlan({ ...base, demote: ["a"], available: 78, items: SIX, maxColumns: 3 });
		expect(plan).toEqual({ columns: 3, rows: 3, moved: ["a"], chevron: true, fits: false });
	});

	it("under one row of cells is the floor: it reports fits false", () => {
		const plan = columnPlan({ ...base, demote: ["a"], available: CELL - 1, items: SIX });
		expect(plan.chevron).toBe(true);
		expect(plan.moved).toEqual(["a"]);
		expect(plan.fits).toBe(false);
	});

	it("no height to plan against gives the one-column answer", () => {
		expect(columnPlan({ ...base, available: 0, items: SIX }).columns).toBe(1);
	});
});
