import { describe, expect, it } from "vitest";
import { gridColumns, overflowPlan, type StripItem } from "./StripOverflow";
import { DEFAULT_FOLD_ORDER } from "./MobileTools";

const BTN = 42;
const DIV = 11;
const COLLAPSE = 42;
const CHEVRON = 42;

const PHONE: StripItem[] = [
	{ id: "handwriting:inline-tool-pen", width: BTN },
	{ id: "handwriting:inline-tool-highlighter", width: BTN },
	{ id: "handwriting:inline-tool-eraser", width: BTN },
	{ id: "handwriting:inline-tool-lasso", width: BTN },
	{ id: "handwriting:inline-tool-space", width: BTN },
	{ id: "handwriting:pen-ink-toggle", width: BTN },
	{ id: "handwriting:delete-selected-ink", width: BTN },
	{ id: "handwriting:copy-selected-ink", width: BTN },
	{ id: "handwriting:paste-ink", width: BTN },
	{ id: "editor:undo", width: BTN },
	{ id: "editor:redo", width: BTN },
];

const FIXED = COLLAPSE + 3 * DIV;

const DEMOTE = [
	"editor:redo",
	"handwriting:pen-ink-toggle",
	"handwriting:paste-ink",
	"handwriting:copy-selected-ink",
	"handwriting:inline-tool-space",
];

const plan = (available: number, items: StripItem[] = PHONE): ReturnType<typeof overflowPlan> =>
	overflowPlan({ available, fixed: FIXED, items, chevron: CHEVRON, demote: DEMOTE });

const FULL = FIXED + PHONE.length * BTN;

describe("overflowPlan: a row that fits is left alone", () => {
	it("gives no chevron and moves nothing when there is room to spare", () => {
		expect(plan(FULL + 200)).toEqual({ moved: [], chevron: false, fits: true });
	});

	it("counts an exactly-fitting row as fitting", () => {
		expect(plan(FULL)).toEqual({ moved: [], chevron: false, fits: true });
	});

	it("folds as soon as it is one pixel short", () => {
		expect(plan(FULL - 1).chevron).toBe(true);
	});
});

describe("overflowPlan: what folds, and in what order", () => {
	it("produces Alan's stated phone reading at the width that produces it", () => {
		const got = plan(411);
		expect(got.chevron).toBe(true);
		expect(got.moved).toEqual([
			"handwriting:copy-selected-ink",
			"handwriting:paste-ink",
			"handwriting:pen-ink-toggle",
			"editor:redo",
		]);
		const stayed = PHONE.filter((i) => !got.moved.includes(i.id)).map((i) => i.id);
		expect(stayed).toEqual([
			"handwriting:inline-tool-pen",
			"handwriting:inline-tool-highlighter",
			"handwriting:inline-tool-eraser",
			"handwriting:inline-tool-lasso",
			"handwriting:inline-tool-space",
			"handwriting:delete-selected-ink",
			"editor:undo",
		]);
	});

	it("takes insert space as well once the row is narrower still", () => {
		const got = plan(364);
		expect(got.moved).toEqual([
			"handwriting:inline-tool-space",
			"handwriting:copy-selected-ink",
			"handwriting:paste-ink",
			"handwriting:pen-ink-toggle",
			"editor:redo",
		]);
	});

	it("never moves Delete, at any width", () => {
		for (const available of [411, 364, 300, 200, 100, 1]) {
			expect(plan(available).moved).not.toContain("handwriting:delete-selected-ink");
		}
	});

	it("never folds exactly one button, because the chevron eats that width", () => {
		for (let available = FULL - 1; available > FULL - 400; available -= 7) {
			const moved = plan(available).moved;
			expect(moved.length, `at available=${available}`).not.toBe(1);
		}
	});

	it("stops as soon as the row fits, rather than emptying the list", () => {
		const got = overflowPlan({
			available: FULL - 1,
			fixed: FIXED,
			items: PHONE,
			chevron: 20,
			demote: DEMOTE,
		});
		expect(got.moved).toEqual(["editor:redo"]);
	});

	it("reads the second row in the reverse of the order things left", () => {
		const got = plan(364);
		const leftIn = [...got.moved].reverse();
		expect(leftIn).toEqual(DEMOTE);
	});
});

describe("overflowPlan: buttons that are not on this strip", () => {
	const NO_PEN = PHONE.filter((i) => i.id !== "handwriting:pen-ink-toggle");

	it("skips an absent button without spending a demotion on it", () => {
		const fullNoPen = FIXED + NO_PEN.length * BTN;
		const got = overflowPlan({
			available: fullNoPen - 2 * BTN + CHEVRON - 1 + BTN,
			fixed: FIXED,
			items: NO_PEN,
			chevron: CHEVRON,
			demote: DEMOTE,
		});
		expect(got.moved).not.toContain("handwriting:pen-ink-toggle");
		expect(got.moved).toEqual(["handwriting:paste-ink", "editor:redo"]);
	});
});

describe("overflowPlan: a row that cannot fit however much folds", () => {
	it("folds everything it may and still offers the chevron", () => {
		const got = plan(1);
		expect(got.chevron).toBe(true);
		expect(got.moved.length).toBe(DEMOTE.length);
		expect([...got.moved].reverse()).toEqual(DEMOTE);
	});
});

describe("overflowPlan: the chevron pays for itself", () => {
	it("charges the chevron before deciding how much to fold", () => {
		const got = plan(FULL - BTN);
		expect(got.moved.length).toBeGreaterThan(1);
		const free = overflowPlan({
			available: FULL - BTN,
			fixed: FIXED,
			items: PHONE,
			chevron: 0,
			demote: DEMOTE,
		});
		expect(free.moved).toEqual(["editor:redo"]);
	});
});

describe("overflowPlan: the shipping fold order, and the second row it produces", () => {
	const PHONE_TODAY: StripItem[] = [
		{ id: "handwriting:inline-tool-pen", width: BTN },
		{ id: "handwriting:inline-tool-highlighter", width: BTN },
		{ id: "handwriting:inline-tool-eraser", width: BTN },
		{ id: "handwriting:inline-tool-lasso", width: BTN },
		{ id: "handwriting:inline-tool-space", width: BTN },
		{ id: "handwriting:inline-tool-pan", width: BTN },
		{ id: "handwriting:pen-ink-toggle", width: BTN },
		{ id: "handwriting:delete-selected-ink", width: BTN },
		{ id: "handwriting:copy-selected-ink", width: BTN },
		{ id: "handwriting:paste-ink", width: BTN },
		{ id: "editor:undo", width: BTN },
		{ id: "editor:redo", width: BTN },
	];

	const FULL_TODAY = FIXED + PHONE_TODAY.length * BTN;

	const today = (available: number, demote: readonly string[] = DEFAULT_FOLD_ORDER) =>
		overflowPlan({ available, fixed: FIXED, items: PHONE_TODAY, chevron: CHEVRON, demote });

	it("folds five at 411px and the second row reads Copy, Paste, Keyboard, Pan, Redo", () => {
		const got = today(411);
		expect(got.chevron).toBe(true);
		expect(got.moved).toEqual([
			"handwriting:copy-selected-ink",
			"handwriting:paste-ink",
			"handwriting:pen-ink-toggle",
			"handwriting:inline-tool-pan",
			"editor:redo",
		]);
		const stayed = PHONE_TODAY.filter((i) => !got.moved.includes(i.id)).map((i) => i.id);
		expect(stayed).toEqual([
			"handwriting:inline-tool-pen",
			"handwriting:inline-tool-highlighter",
			"handwriting:inline-tool-eraser",
			"handwriting:inline-tool-lasso",
			"handwriting:inline-tool-space",
			"handwriting:delete-selected-ink",
			"editor:undo",
		]);
	});

	it("sends redo first and pan second", () => {
		const got = today(FULL_TODAY - 42);
		expect(got.moved).toEqual(["handwriting:inline-tool-pan", "editor:redo"]);
	});

	it("follows a custom order, and the second row is that order reversed", () => {
		const mine = [
			"handwriting:inline-tool-space",
			"handwriting:copy-selected-ink",
			"handwriting:inline-tool-pan",
			"handwriting:paste-ink",
			"handwriting:pen-ink-toggle",
			"editor:redo",
		];
		const got = today(411, mine);
		expect(got.moved).toEqual([
			"handwriting:pen-ink-toggle",
			"handwriting:paste-ink",
			"handwriting:inline-tool-pan",
			"handwriting:copy-selected-ink",
			"handwriting:inline-tool-space",
		]);
		expect([...got.moved].reverse()).toEqual(mine.slice(0, 5));
	});

	it("skips an id the strip does not have", () => {
		const noKeyboard = PHONE_TODAY.filter((i) => i.id !== "handwriting:pen-ink-toggle");
		const got = overflowPlan({
			available: 411,
			fixed: FIXED,
			items: noKeyboard,
			chevron: CHEVRON,
			demote: DEFAULT_FOLD_ORDER,
		});
		expect(got.moved).not.toContain("handwriting:pen-ink-toggle");
		expect(got.moved).toContain("handwriting:inline-tool-pan");
	});
});

describe("overflowPlan: whether the row it planned actually fits", () => {
	it("reports a fit when nothing had to move", () => {
		expect(plan(FULL + 200).fits).toBe(true);
	});

	it("reports a fit when folding was enough", () => {
		const got = plan(FULL - BTN * 2);
		expect(got.chevron).toBe(true);
		expect(got.moved.length).toBeGreaterThan(0);
		expect(got.moved.length).toBeLessThan(DEMOTE.length);
		expect(got.fits).toBe(true);
	});

	it("reports NO fit when every demotable button has gone and it is still too wide", () => {
		const floor = FIXED + (PHONE.length - DEMOTE.length) * BTN + CHEVRON;
		const got = plan(floor - 1);
		expect([...got.moved].sort()).toEqual([...DEMOTE].sort());
		expect(got.fits).toBe(false);
	});

	it("switches from fit to no-fit at exactly one pixel", () => {
		const floor = FIXED + (PHONE.length - DEMOTE.length) * BTN + CHEVRON;
		expect(plan(floor).fits).toBe(true);
		expect(plan(floor - 1).fits).toBe(false);
	});
});

describe("gridColumns", () => {
	it("gives one line its own length when everything fits on it", () => {
		expect(gridColumns(9, 12)).toBe(9);
		expect(gridColumns(9, 9)).toBe(9);
	});

	it("spreads the remainder instead of stranding it", () => {
		expect(gridColumns(11, 5)).toBe(4);
		expect(gridColumns(12, 5)).toBe(4);
	});

	it("never uses more lines than the widest packing would have", () => {
		for (let cells = 1; cells <= 20; cells++) {
			for (let perLine = 1; perLine <= 10; perLine++) {
				const cols = gridColumns(cells, perLine);
				expect(cols).toBeLessThanOrEqual(perLine);
				expect(Math.ceil(cells / cols)).toBe(Math.ceil(cells / perLine));
			}
		}
	});

	it("leaves fewer empty cells on the last line than there are lines", () => {
		for (let cells = 1; cells <= 20; cells++) {
			for (let perLine = 2; perLine <= 10; perLine++) {
				const cols = gridColumns(cells, perLine);
				const lines = Math.ceil(cells / cols);
				expect(cols * lines - cells).toBeLessThan(lines);
			}
		}
	});

	it("answers one rather than dividing by zero", () => {
		expect(gridColumns(9, 1)).toBe(1);
		expect(gridColumns(9, 0)).toBe(1);
		expect(gridColumns(0, 5)).toBe(1);
	});
});
