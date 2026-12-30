import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { launch, openFoldOrder, type Browser, type FoldHarness } from "./harness";

let browser: Browser;

beforeAll(async () => {
	browser = await launch();
}, 120_000);

afterAll(async () => {
	await browser?.close();
});

const NARROWING = [1400, 520, 500, 480, 460, 440, 420, 400] as const;

const WIDEST = NARROWING[0];
const NARROWEST = NARROWING[NARROWING.length - 1] as number;

const MODAL = 600;

const open = (over: { realStrip: boolean }): Promise<FoldHarness> =>
	openFoldOrder(browser, { modalWidth: MODAL, viewport: WIDEST, ...over });

describe("the two boxes the fold is measured against are display: none", () => {
	it("the chevron measures nothing until the row needs it", async () => {
		const h = await open({ realStrip: true });
		try {
			await h.setWidth(WIDEST);
			const wide = await h.hidden();
			expect(wide.moreNeeded).toBe(false);
			expect(wide.chevronAsIs).toBe(0);
			expect(wide.chevronForced).toBeGreaterThan(24);
		} finally {
			await h.close();
		}
	}, 120_000);

	it("a button behind a closed More measures nothing either", async () => {
		const h = await open({ realStrip: true });
		try {
			await h.setWidth(NARROWEST);
			const narrow = await h.hidden();
			expect(narrow.secondRowForced.length).toBeGreaterThan(0);
			for (const w of narrow.secondRowForced) expect(w).toBeGreaterThan(24);
		} finally {
			await h.close();
		}
	}, 120_000);
});

describe("narrowing the window updates the fold arrows", () => {
	for (const realStrip of [true, false]) {
		const surface = realStrip ? "with the toolbar up" : "with no toolbar on screen";

		it(`changes the painted fold arrows, ${surface}`, async () => {
			const h = await open({ realStrip });
			try {
				await h.setWidth(WIDEST);
				const wide = await h.probe();
				await h.setWidth(NARROWEST);
				const narrow = await h.probe();
				expect(wide.previewSecondRow).toHaveLength(0);
				expect(wide.caption).toBe("Customize the toolbar by dragging buttons on or off.");
				expect(wide.arrows).toEqual([]);
				expect(narrow.previewSecondRow.length).toBeGreaterThan(0);
				expect(narrow.controlRootWidth).toBe(wide.controlRootWidth);
				expect(wide.paneClientWidth).toBe(WIDEST);
				expect(narrow.paneClientWidth).toBe(NARROWEST);
				expect(narrow.bar.length - narrow.arrows.length).toBeLessThan(wide.bar.length - wide.arrows.length);
				expect(narrow.arrows.length).toBeGreaterThan(wide.arrows.length);
				expect(narrow.spoken).toEqual(narrow.arrows);
				expect(narrow.caption).toBe("Customize the toolbar by dragging buttons on or off.");
			} finally {
				await h.close();
			}
		}, 120_000);

		it(`keeps the blocks and the strip saying the same thing, ${surface}`, async () => {
			const h = await open({ realStrip });
			try {
				for (const w of [...NARROWING, ...[...NARROWING].reverse()]) {
					await h.setWidth(w);
					const p = await h.probe();
					const held = p.bar.filter((name) => !p.arrows.includes(name));
					expect(p.paneClientWidth).toBe(w);
					expect(held.length + p.previewSecondRow.length, `at ${w}px`).toBe(p.bar.length);
					expect([...p.arrows].sort(), `arrows at ${w}px`).toEqual([...p.previewSecondRow].sort());
					expect(p.spoken).toEqual(p.arrows);
					expect(p.previewFirstRow.filter((name) => p.bar.includes(name)).sort()).toEqual(held.sort());
				}
			} finally {
				await h.close();
			}
		}, 120_000);
	}

	it("never puts FEWER behind More as the window gets narrower", async () => {
		const h = await open({ realStrip: true });
		try {
			const counts: number[] = [];
			for (const w of NARROWING) {
				await h.setWidth(w);
				counts.push((await h.probe()).previewSecondRow.length);
			}
			expect(counts).toEqual([...counts].sort((a, b) => a - b));
		} finally {
			await h.close();
		}
	}, 120_000);

	it("lands in the same place whichever way the window got there", async () => {
		const direct = await open({ realStrip: true });
		const stepped = await open({ realStrip: true });
		try {
			await direct.setWidth(440);
			await stepped.setWidth(480);
			await stepped.setWidth(440);
			const a = await direct.probe();
			const b = await stepped.probe();
			expect(a.detected).toBe(b.detected);
			expect(b.bar).toEqual(a.bar);
			expect(b.arrows).toEqual(a.arrows);
			expect(b.spoken).toEqual(a.spoken);
			expect(b.previewSecondRow).toEqual(a.previewSecondRow);
		} finally {
			await direct.close();
			await stepped.close();
		}
	}, 120_000);
});
