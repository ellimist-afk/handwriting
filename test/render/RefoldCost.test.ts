import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { launch, openFoldOrder, type Browser } from "./harness";

let browser: Browser;
beforeAll(async () => {
	browser = await launch();
}, 120_000);
afterAll(async () => {
	await browser?.close();
});

const FROM = 760;
const STEP = 5;
const STEPS = 40;

describe("narrowing the window with the toolbar buttons open", () => {
	it("settles every resize inside its own frame, and folds monotonically", async () => {
		const h = await openFoldOrder(browser, {
			viewport: FROM,
			realStrip: true,
			modalWidth: 700,
			sidebar: 250,
		});
		try {
			await h.armReflow();
			const folded: number[] = [];
			const widths: number[] = [];
			for (let i = 0; i < STEPS; i++) {
				const w = FROM - i * STEP;
				await h.setWidth(w);
				const p = await h.probe();
				widths.push(w);
				folded.push(p.previewSecondRow.length);
				expect([...p.arrows].sort(), `fold arrows at ${w}px`).toEqual([...p.previewSecondRow].sort());
			}
			const cost = await h.readReflow();

			expect(folded[0], "the widest step already had a folded row").toBe(0);
			expect(Math.max(...folded), "nothing ever folded over the sweep").toBeGreaterThan(2);

			expect(
				cost.loops,
				"a resize callback resized something an observer was watching"
			).toBe(0);

			expect(cost.callbacks / STEPS).toBeLessThan(8);

			for (let i = 1; i < folded.length; i++) {
				expect(
					folded[i]!,
					`folded ${folded[i - 1]} at ${widths[i - 1]}px and ${folded[i]} at ${widths[i]}px`
				).toBeGreaterThanOrEqual(folded[i - 1]!);
			}
		} finally {
			await h.close();
		}
	}, 120_000);
});
