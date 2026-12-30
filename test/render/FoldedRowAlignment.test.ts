import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser } from "playwright";
import { launch, openStrip } from "./harness";

let browser: Browser;
beforeAll(async () => {
	browser = await launch();
});
afterAll(async () => {
	await browser?.close();
});

const NARROW = [380, 420, 460] as const;

describe("the folded second row is centred under the first", () => {
	for (const width of NARROW) {
		it(`centres the fold at ${width}px`, async () => {
			const h = await openStrip(browser, {});
			try {
				const p = await h.moreRow(width);
				expect(p.needed, "the strip did not decide it needed a fold").toBe(true);
				expect(p.open, "the fold did not open").toBe(true);
				expect(p.secondRow).toBeGreaterThan(0);
				expect(
					p.secondRow,
					"the second row is as full as the first, so there is no slack to place"
				).toBeLessThan(p.firstRow);
				expect(p.slackLeft + p.slackRight).toBeGreaterThan(4);

				expect(Math.abs(p.slackLeft - p.slackRight)).toBeLessThanOrEqual(1);
			} finally {
				await h.close();
			}
		});
	}

	it("still folds the same buttons it always did", async () => {
		const h = await openStrip(browser, {});
		try {
			const p = await h.moreRow(360);
			expect(p.firstRow + p.secondRow).toBeGreaterThan(6);
			expect(p.secondRow).toBeGreaterThan(0);
		} finally {
			await h.close();
		}
	});
});
