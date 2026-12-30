import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium, type Browser, type Page } from "playwright";
import type { TopReading } from "./settleTopPage";

const here = (rel: string): string => fileURLToPath(new URL(rel, import.meta.url));

const PADDING = 8;
const INCH = 96;
const PEN_Y = 60;

let bundled: string | null = null;
async function pageBundle(): Promise<string> {
	if (bundled) return bundled;
	const out = await build({
		entryPoints: [here("./settleTopPage.ts")],
		bundle: true,
		write: false,
		format: "iife",
		platform: "browser",
		target: "es2022",
		alias: { obsidian: here("../obsidian-stub.ts") },
	});
	const file = out.outputFiles[0];
	if (!file) throw new Error("esbuild produced no output for settleTopPage.ts");
	bundled = file.text;
	return bundled;
}

async function openTopPage(browser: Browser): Promise<Page> {
	const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
	await page.setContent("<!doctype html><meta charset=utf-8><title>document top settle</title>");
	await page.addScriptTag({ content: await pageBundle() });
	return page;
}

async function mountAndStore(page: Page): Promise<{ early: TopReading; stored: number }> {
	return page.evaluate(
		(a) => {
			const early = window.__hwtop.mount({ paddingTop: a.padding });
			return { early, stored: window.__hwtop.store(a.penY) };
		},
		{ padding: PADDING, penY: PEN_Y }
	);
}

async function mountAndStoreBothWays(
	page: Page
): Promise<{ early: TopReading; raw: number; anchored: number }> {
	return page.evaluate(
		(a) => {
			const early = window.__hwtop.mount({ paddingTop: a.padding });
			return {
				early,
				raw: window.__hwtop.store(a.penY),
				anchored: window.__hwtop.storeAnchored(a.penY),
			};
		},
		{ padding: PADDING, penY: PEN_Y }
	);
}

let browser: Browser;
beforeAll(async () => {
	browser = await chromium.launch();
});
afterAll(async () => {
	await browser?.close();
});

describe("mechanism P: CodeMirror's padding latch", () => {
	it("moves the top by an amount the overlay could have computed at store time, and moves no text", async () => {
		const page = await openTopPage(browser);
		const { early, stored } = await mountAndStore(page);
		const late = await page.evaluate(() => window.__hwtop.settle());
		const paintsAt = await page.evaluate((y) => window.__hwtop.paint(y), stored);
		await page.close();

		// eslint-disable-next-line no-console
		console.log("P early:", JSON.stringify(early));
		// eslint-disable-next-line no-console
		console.log("P late: ", JSON.stringify(late), "stored", stored, "paints at", paintsAt);

		expect(early.believedPadding).toBe(0);
		expect(early.declaredPadding).toBe(PADDING);
		expect(early.documentTop).toBeCloseTo(early.contentTop, 6);

		expect(late.believedPadding).toBe(PADDING);
		expect(late.geometryUpdates).toBeGreaterThan(0);
		expect(late.documentTop - early.documentTop).toBeCloseTo(
			early.declaredPadding - early.believedPadding,
			6
		);

		expect(late.lineTop).toBeCloseTo(early.lineTop, 6);
		expect(late.contentTop).toBeCloseTo(early.contentTop, 6);
		expect(paintsAt - PEN_Y).toBeCloseTo(PADDING, 6);
	});
});

describe("mechanism R: something above .cm-content grows", () => {
	it("moves the text by the whole delta with the top, so the stored stroke is still on its line", async () => {
		const page = await openTopPage(browser);
		await page.evaluate((p) => window.__hwtop.mount({ paddingTop: p }), PADDING);
		const before = await page.evaluate(() => window.__hwtop.settle());
		const stored = await page.evaluate((y) => window.__hwtop.store(y), PEN_Y);
		await page.evaluate((px) => window.__hwtop.growAbove(px), INCH);
		const after = await page.evaluate(() => window.__hwtop.read());
		const paintsAt = await page.evaluate((y) => window.__hwtop.paint(y), stored);
		const reanchoredPaintsAt = await page.evaluate(
			(y) => window.__hwtop.paint(y),
			stored - (after.documentTop - before.documentTop)
		);
		const settled = await page.evaluate(() => window.__hwtop.settle());
		await page.close();

		// eslint-disable-next-line no-console
		console.log("R before:", JSON.stringify(before));
		// eslint-disable-next-line no-console
		console.log(
			"R after: ",
			JSON.stringify(after),
			"stored",
			stored,
			"paints at",
			paintsAt,
			"re-anchored would paint at",
			reanchoredPaintsAt
		);

		expect(after.documentTop - before.documentTop).toBeCloseTo(INCH, 6);
		expect(after.believedPadding).toBe(before.believedPadding);

		expect(after.lineTop - before.lineTop).toBeCloseTo(INCH, 6);

		expect(paintsAt - PEN_Y).toBeCloseTo(INCH, 6);
		expect(paintsAt - after.lineTop).toBeCloseTo(PEN_Y - before.lineTop, 6);

		expect(reanchoredPaintsAt).toBeCloseTo(PEN_Y, 6);
		expect(reanchoredPaintsAt - after.lineTop).toBeCloseTo(PEN_Y - before.lineTop - INCH, 6);

		expect(settled.geometryUpdates).toBe(before.geometryUpdates);
	});
});

describe("the two mechanisms compose, in steps", () => {
	it("leaves strokes stored between steps against different tops, needing different kinds of correction", async () => {
		const page = await openTopPage(browser);
		const { early, stored: s1 } = await mountAndStore(page);
		const latched = await page.evaluate(() => window.__hwtop.settle());
		const s2 = await page.evaluate((y) => window.__hwtop.store(y), PEN_Y);
		await page.evaluate((px) => window.__hwtop.growAbove(px), INCH);
		const grown = await page.evaluate(() => window.__hwtop.read());
		const s3 = await page.evaluate((y) => window.__hwtop.store(y), PEN_Y);
		const paints = await page.evaluate(
			(ys) => ys.map((y) => window.__hwtop.paint(y)),
			[s1, s2, s3]
		);
		await page.close();

		// eslint-disable-next-line no-console
		console.log("steps:", JSON.stringify({ early, latched, grown, s1, s2, s3, paints }));

		expect(s1 - s2).toBeCloseTo(PADDING, 6);
		expect(s2 - s3).toBeCloseTo(INCH, 6);

		const lineOffset = PEN_Y - early.lineTop;
		expect(paints[0]! - grown.lineTop).toBeCloseTo(lineOffset + PADDING, 6);
		expect(paints[1]! - grown.lineTop).toBeCloseTo(lineOffset, 6);
		expect(paints[2]!).toBeCloseTo(PEN_Y, 6);
	});
});

describe("the anchor `anchorTop` builds the camera from", () => {
	it("stores a pre-measure stroke where a post-measure stroke of the same pen point goes", async () => {
		const page = await openTopPage(browser);
		const { early, raw, anchored } = await mountAndStoreBothWays(page);
		const late = await page.evaluate(() => window.__hwtop.settle());
		const afterRaw = await page.evaluate((y) => window.__hwtop.store(y), PEN_Y);
		const afterAnchored = await page.evaluate((y) => window.__hwtop.storeAnchored(y), PEN_Y);
		const anchoredPaintsAt = await page.evaluate(
			(y) => window.__hwtop.paintAnchored(y),
			anchored
		);
		const rawPaintsAt = await page.evaluate((y) => window.__hwtop.paint(y), raw);
		await page.close();

		// eslint-disable-next-line no-console
		console.log(
			"anchor:",
			JSON.stringify({
				early,
				late,
				raw,
				anchored,
				afterRaw,
				afterAnchored,
				rawPaintsAt,
				anchoredPaintsAt,
			})
		);

		expect(early.believedPadding).toBe(0);
		expect(early.declaredPadding).toBe(PADDING);

		expect(anchored).toBeCloseTo(afterAnchored, 6);
		expect(anchoredPaintsAt - late.lineTop).toBeCloseTo(PEN_Y - early.lineTop, 6);
		expect(Math.abs(anchoredPaintsAt - PEN_Y)).toBeLessThanOrEqual(1);

		expect(raw - anchored).toBeCloseTo(PADDING, 6);
		expect(rawPaintsAt - PEN_Y).toBeCloseTo(PADDING, 6);

		expect(afterAnchored).toBe(afterRaw);
		expect(late.believedPadding).toBe(late.declaredPadding);
	});

	it("does not move ink when a block above the content grows, which is the case that must not move", async () => {
		const page = await openTopPage(browser);
		await page.evaluate((p) => window.__hwtop.mount({ paddingTop: p }), PADDING);
		const before = await page.evaluate(() => window.__hwtop.settle());
		const stored = await page.evaluate((y) => window.__hwtop.storeAnchored(y), PEN_Y);
		await page.evaluate((px) => window.__hwtop.growAbove(px), INCH);
		const after = await page.evaluate(() => window.__hwtop.read());
		const anchoredPaintsAt = await page.evaluate(
			(y) => window.__hwtop.paintAnchored(y),
			stored
		);
		const rawPaintsAt = await page.evaluate((y) => window.__hwtop.paint(y), stored);
		await page.close();

		// eslint-disable-next-line no-console
		console.log(
			"anchor R:",
			JSON.stringify({ before, after, stored, anchoredPaintsAt, rawPaintsAt })
		);

		expect(after.documentTop - before.documentTop).toBeCloseTo(INCH, 6);
		expect(after.believedPadding).toBe(before.believedPadding);
		expect(after.lineTop - before.lineTop).toBeCloseTo(INCH, 6);

		expect(anchoredPaintsAt - PEN_Y).toBeCloseTo(INCH, 6);
		expect(anchoredPaintsAt - after.lineTop).toBeCloseTo(PEN_Y - before.lineTop, 6);

		expect(anchoredPaintsAt).toBe(rawPaintsAt);
	});
});
