import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser } from "playwright";
import { launch, openSourceViewStrip } from "./harness";

declare const process: { env: Record<string, string | undefined> };

const ITS_NOTE_CONTAINER = `.view-content > div:is(.markdown-source-view, .markdown-reading-view) > div {
  container: note/inline-size;
}`;

const fullTheme = process.env.HW_ITS_THEME;

let browser: Browser;
beforeAll(async () => {
	browser = await launch();
});
afterAll(async () => {
	await browser?.close();
});

async function check(arm: string, hostCss?: string): Promise<void> {
	const h = await openSourceViewStrip(browser, hostCss === undefined ? {} : { hostCss });
	try {
		const p = await h.probe();
		// eslint-disable-next-line no-console
		console.log(`${arm}: ${JSON.stringify(p)}`);
		expect(p.strip.found, "premise: the strip is a direct child of the pane").toBe(true);
		expect(p.zoomBar.found, "premise: the zoom bar is a direct child of the pane").toBe(true);
		expect(p.pillTip.found, "premise: the pill tip is a direct child of the pane").toBe(true);
		expect(p.controlYs.length, "premise: the strip shows several controls").toBeGreaterThanOrEqual(5);

		const spread = Math.max(...p.controlYs) - Math.min(...p.controlYs);
		expect(spread, "every control centre on one line").toBeLessThanOrEqual(1);
		expect(p.strip.containerType, "the strip is not a size container").toBe("normal");
		expect(p.pillTip.containerType, "the pill tip is not a size container").toBe("normal");
		expect(p.zoomBar.containerType, "the zoom bar is not a size container").toBe("normal");
	} finally {
		await h.close();
	}
}

describe("the toolbar in the note pane, under a theme's container rule", () => {
	it("C: no host sheet, one row", async () => {
		await check("C no theme");
	});

	it("A: the ITS note container rule alone, still one row", async () => {
		await check("A ITS rule", ITS_NOTE_CONTAINER);
	});

	it.runIf(fullTheme !== undefined)("B: the whole ITS theme, still one row", async () => {
		await check("B ITS theme", readFileSync(fullTheme!, "utf8"));
	});
});
