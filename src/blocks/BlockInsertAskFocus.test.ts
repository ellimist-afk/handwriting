import { afterAll, beforeAll, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium, type Browser, type Page } from "playwright";
import type { FocusMove } from "../../test/blocks/blockInsertAskObsidian";
import type { Focus } from "../../test/blocks/blockInsertAskPage";

let browser: Browser;
let page: Page;
const errors: string[] = [];

beforeAll(async () => {
	const bundle = await build({
		entryPoints: [fileURLToPath(new URL("../../test/blocks/blockInsertAskPage.ts", import.meta.url))],
		bundle: true,
		write: false,
		format: "iife",
		platform: "browser",
		target: "es2022",
		alias: { obsidian: fileURLToPath(new URL("../../test/blocks/blockInsertAskObsidian.ts", import.meta.url)) },
	});
	browser = await chromium.launch({ headless: true });
	page = await browser.newPage();
	page.on("pageerror", (error) => errors.push(error.message));
	await page.setContent("<!doctype html><html><body></body></html>");
	await page.addScriptTag({ content: bundle.outputFiles[0]!.text });
	await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
}, 30000);

afterAll(async () => {
	await browser?.close();
}, 30000);

it.each<FocusMove>(["right after onOpen", "on the next frame"])("Cancel has focus at 300 ms and at 1 s when Obsidian moves focus %s", async (move) => {
	const { frameMs, ...seen } = await page.evaluate((m) => (window as unknown as { insertAskFocus(m: FocusMove): Promise<Focus> }).insertAskFocus(m), move);
	expect(frameMs).toBeLessThan(150);
	expect(seen).toEqual({ afterOpen: "Cancel", atTaskEnd: "Cancel", atFrame: "Cancel", at300ms: "Cancel", at1s: "Cancel", answer: false });
	expect(errors).toEqual([]);
});
