import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser } from "playwright";
import { hostVars, launch, openStrip } from "./harness";
import type { PopBox } from "./stripPage";

let browser: Browser;
beforeAll(async () => {
	browser = await launch();
});
afterAll(async () => {
	await browser?.close();
});

const OLD = {
	penWidth: 144,
	penHeight: 232,
	eraserHeight: 167,
} as const;

const POP_WIDTH = 144;

const openPop = async (
	tool: "pen" | "highlighter" | "eraser",
	presets = 0
): Promise<{ box: PopBox; close: () => Promise<void> }> => {
	const h = await openStrip(browser, {});
	const box = await h.pop({ tool, presets });
	return { box, close: h.close };
};

describe("the pop is shorter than the one it replaces", () => {
	it("takes a third off the pen pop's height", async () => {
		const { box, close } = await openPop("pen", 4);
		try {
			expect(box.pop.height).toBeLessThan(OLD.penHeight * 0.7);
			expect(box.pop.height).toBeGreaterThan(100);
		} finally {
			await close();
		}
	});

	it("is never wider than the pop already got with four pens saved", async () => {
		const { box, close } = await openPop("pen", 4);
		try {
			expect(box.pop.width).toBeLessThanOrEqual(OLD.penWidth);
		} finally {
			await close();
		}
	});

	it("covers less of the page than it used to, all told", async () => {
		const { box, close } = await openPop("pen", 4);
		try {
			const area = box.pop.width * box.pop.height;
			expect(area).toBeLessThan(OLD.penWidth * OLD.penHeight);
		} finally {
			await close();
		}
	});

	it("shortens the eraser's pop too, which shares the container", async () => {
		const { box, close } = await openPop("eraser");
		try {
			expect(box.pop.height).toBeLessThan(OLD.eraserHeight * 0.7);
			expect(box.children).toEqual([
				"handwriting-mode-chips",
				"handwriting-eraser-slider",
				"handwriting-slider-num",
			]);
		} finally {
			await close();
		}
	});
});

describe("the pop does not change shape as it is used", () => {
	it("is the same width with no pens saved and with four", async () => {
		const empty = await openPop("pen", 0);
		const full = await openPop("pen", 4);
		try {
			expect(empty.box.pop.width).toBe(full.box.pop.width);
			expect(empty.box.pop.width).toBe(POP_WIDTH);
			const rowOf = (b: PopBox) => b.rows["handwriting-pop-presets"]!;
			expect(rowOf(empty.box).count).toBe(1);
			expect(rowOf(full.box).count).toBe(5);
		} finally {
			await empty.close();
			await full.close();
		}
	});

	it("is the same width for the pen and the highlighter", async () => {
		const pen = await openPop("pen", 4);
		const hl = await openPop("highlighter", 4);
		try {
			expect(pen.box.pop.width).toBe(hl.box.pop.width);
		} finally {
			await pen.close();
			await hl.close();
		}
	});

	it("keeps every row inside the pop it is declared to fit", async () => {
		const { box, close } = await openPop("pen", 4);
		try {
			for (const [cls, row] of Object.entries(box.rows)) {
				expect(row.width, `${cls} overflows the pop`).toBeLessThanOrEqual(box.pop.width);
			}
			const presets = box.rows["handwriting-pop-presets"]!;
			expect(presets.count).toBe(5);
			expect(presets.height).toBeLessThan(30);
		} finally {
			await close();
		}
	});
});

describe("the slider is flat and can be hit with a finger", () => {
	for (const tool of ["pen", "highlighter", "eraser"] as const) {
		it(`lays ${tool}'s slider across the pop, unrotated`, async () => {
			const { box, close } = await openPop(tool, 4);
			try {
				expect(box.slider.transform).toBe("none");
				expect(box.slider.width).toBeGreaterThan(box.slider.height * 2);
				expect(box.slider.width).toBeGreaterThan(box.pop.width * 0.8);
				expect(box.slider.width).toBeGreaterThan(96);
				expect(box.slider.height).toBeGreaterThanOrEqual(20);
			} finally {
				await close();
			}
		});
	}
});

describe("the value under the track cannot move the track", () => {
	const TOLERANCE = 0.5;

	const DECIMALS = { pen: 1, highlighter: 0, eraser: 0 } as const;
	const shown = (tool: keyof typeof DECIMALS, v: string): string =>
		`${Number(v).toFixed(DECIMALS[tool])}px`;

	for (const tool of ["pen", "highlighter", "eraser"] as const) {
		it(`sweeps ${tool}'s slider end to end without moving anything`, async () => {
			const h = await openStrip(browser, {});
			try {
				const probe = await h.readout({ tool, presets: 4 });
				expect(probe.steps.length).toBeGreaterThan(1);

				for (const step of probe.steps) {
					expect(step.text, `${tool} at ${step.value}`).toBe(shown(tool, step.value));
				}

				const first = probe.steps[0]!;
				const last = probe.steps[probe.steps.length - 1]!;
				expect(Math.abs(first.popWidth - last.popWidth)).toBeLessThanOrEqual(TOLERANCE);
				expect(Math.abs(first.trackLeft - last.trackLeft)).toBeLessThanOrEqual(TOLERANCE);
				expect(Math.abs(first.trackWidth - last.trackWidth)).toBeLessThanOrEqual(TOLERANCE);
				expect(Math.abs(first.popHeight - last.popHeight)).toBeLessThanOrEqual(TOLERANCE);
				expect(Math.abs(first.numWidth - last.numWidth)).toBeLessThanOrEqual(TOLERANCE);
				expect(new Set(probe.steps.map((s) => s.popWidth)).size).toBe(1);
				expect(new Set(probe.steps.map((s) => s.trackLeft)).size).toBe(1);

				for (const step of probe.steps) {
					expect(step.textWidth, `${tool}'s "${step.text}" overflows`).toBeLessThanOrEqual(
						step.numWidth + 0.01
					);
				}

				expect(first.numWidth).toBeGreaterThan(0);

				const lengths = new Set(probe.steps.map((s) => s.text.length));
				if (tool === "pen") expect([...lengths]).toEqual([5]);
				else expect(lengths.size).toBeGreaterThan(1);
			} finally {
				await h.close();
			}
		});
	}
});

describe("the pop is opaque", () => {
	it("paints its background rather than letting the page through", async () => {
		const { box, close } = await openPop("pen", 4);
		try {
			expect(Number(box.opacity)).toBe(1);
		} finally {
			await close();
		}
	});
});

describe("the preset chips do not go oval when their row has no room", () => {
	const SQUEEZED_POP_WIDTH = 90;

	it("holds each chip's measured width equal to its measured height", async () => {
		const h = await openStrip(browser, {});
		try {
			await h.page.addStyleTag({
				content: `.handwriting-slider-pop { width: ${SQUEEZED_POP_WIDTH}px !important; }`,
			});
			const box = await h.pop({ tool: "pen", presets: 4 });

			const row = box.rows["handwriting-pop-presets"]!;
			expect(row.count).toBe(5);
			expect(row.width).toBeLessThan(126);

			const chips = await h.page.evaluate(() =>
				[
					...document.querySelectorAll(".handwriting-preset-chip, .handwriting-preset-star"),
				].map((el) => {
					const r = el.getBoundingClientRect();
					return { width: +r.width.toFixed(2), height: +r.height.toFixed(2) };
				})
			);
			expect(chips.length).toBe(5);
			for (const chip of chips) {
				expect(chip.height).toBeGreaterThan(15);
				expect(
					Math.abs(chip.width - chip.height),
					`chip measured ${chip.width} x ${chip.height} - that is an oval`
				).toBeLessThanOrEqual(0.5);
			}
		} finally {
			await h.close();
		}
	});
});

describe("the host's tablet button padding does not turn the pop's circles into ovals", () => {
	const HOST_TABLET_BUTTON_CSS = [
		".is-tablet button:not(.clickable-icon) {",
		"\tpadding: var(--size-4-1) var(--size-4-5);",
		"}",
	].join("\n");

	const HOST_TABLET_VARS = hostVars({ "--size-4-1": "4px", "--size-4-5": "20px" });

	const SIDE = 22;
	const TOL = 0.5;

	type Rect = { w: number; h: number; left: number; right: number; top: number; bottom: number };

	const measure = async (tablet: boolean) => {
		const h = await openStrip(browser, { hostCss: [HOST_TABLET_BUTTON_CSS, HOST_TABLET_VARS] });
		if (tablet) await h.page.evaluate(() => document.body.classList.add("is-tablet"));
		const box = await h.pop({ tool: "pen", presets: 4 });
		const seen = await h.page.evaluate(() => {
			const rect = (el: Element) => {
				const r = el.getBoundingClientRect();
				return {
					w: +r.width.toFixed(2),
					h: +r.height.toFixed(2),
					left: +r.left.toFixed(2),
					right: +r.right.toFixed(2),
					top: +r.top.toFixed(2),
					bottom: +r.bottom.toFixed(2),
				};
			};
			const row = document.querySelector(".handwriting-pop-presets")!;
			const pop = row.closest(".handwriting-slider-pop")!;
			return {
				pop: rect(pop),
				swatches: [...pop.querySelectorAll(".handwriting-color-swatch")].map(rect),
				chips: [...pop.querySelectorAll(".handwriting-preset-chip, .handwriting-preset-star")].map(rect),
			};
		});
		return { h, box, seen };
	};

	const assertSquare = (what: string, rects: Rect[]) => {
		for (const r of rects) {
			expect(r.h, `${what} measured ${r.w} x ${r.h}`).toBeGreaterThan(15);
			expect(
				Math.abs(r.w - r.h),
				`${what} measured ${r.w} x ${r.h} - that is an oval, not a circle`
			).toBeLessThanOrEqual(TOL);
			expect(Math.abs(r.w - SIDE), `${what} is ${r.w}px wide, not ${SIDE}px`).toBeLessThanOrEqual(TOL);
		}
	};

	const assertNoOverlap = (what: string, rects: Rect[]) => {
		const rows = new Map<number, Rect[]>();
		for (const r of rects) {
			const key = Math.round(r.top);
			rows.set(key, [...(rows.get(key) ?? []), r]);
		}
		for (const [, row] of rows) {
			const sorted = [...row].sort((a, b) => a.left - b.left);
			for (let i = 1; i < sorted.length; i++) {
				expect(
					sorted[i]!.left,
					`${what} overlap: one ends at ${sorted[i - 1]!.right}, the next starts at ${sorted[i]!.left}`
				).toBeGreaterThanOrEqual(sorted[i - 1]!.right - TOL);
			}
		}
	};

	const assertInside = (what: string, pop: Rect, rects: Rect[]) => {
		for (const r of rects) {
			expect(r.left, `${what} starts at ${r.left}, outside the pop at ${pop.left}`).toBeGreaterThanOrEqual(pop.left - TOL);
			expect(r.right, `${what} ends at ${r.right}, outside the pop at ${pop.right}`).toBeLessThanOrEqual(pop.right + TOL);
		}
	};

	it("keeps both rows square, unoverlapped and inside the pop with the tablet rule loaded", async () => {
		const { h, box, seen } = await measure(true);
		try {
			expect(seen.chips.length).toBe(5);
			expect(seen.swatches.length).toBeGreaterThanOrEqual(4);
			expect(box.rows["handwriting-pop-presets"]!.count).toBe(5);

			assertSquare("a colour swatch", seen.swatches);
			assertSquare("a preset chip", seen.chips);
			assertNoOverlap("colour swatches", seen.swatches);
			assertNoOverlap("preset chips", seen.chips);
			assertInside("a colour swatch", seen.pop, seen.swatches);
			assertInside("a preset chip", seen.pop, seen.chips);
		} finally {
			await h.close();
		}
	});

	it("is square on the desktop cascade too, so the fix did not just move the problem", async () => {
		const { h, seen } = await measure(false);
		try {
			expect(seen.chips.length).toBe(5);
			assertSquare("a colour swatch", seen.swatches);
			assertSquare("a preset chip", seen.chips);
		} finally {
			await h.close();
		}
	});
});
