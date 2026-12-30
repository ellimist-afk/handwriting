import { afterAll, beforeAll, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium, type Browser, type Page } from "playwright";
import type { StillPicture } from "../blocks/blockEmbedMountPage";
import { countInk, decodePng } from "./pngInk";

const ORIGIN = "http://vault.test";
const WIDTH = 739;
const WRITTEN: Record<string, string> = {
	"1": `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="72" viewBox="0 0 ${WIDTH} 72"></svg>`,
	"2": `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="456" viewBox="0 0 ${WIDTH} 456"><path d="M40 40 L700 420" stroke="#0000ff" stroke-width="12" fill="none"/></svg>`,
};

let browser: Browser;
let page: Page;
const errors: string[] = [];

beforeAll(async () => {
	const bundle = await build({
		entryPoints: [fileURLToPath(new URL("../blocks/blockEmbedMountPage.ts", import.meta.url))],
		bundle: true,
		write: false,
		format: "iife",
		platform: "browser",
		target: "es2022",
		alias: { obsidian: fileURLToPath(new URL("../blocks/blockEmbedMountObsidian.ts", import.meta.url)) },
	});
	browser = await chromium.launch({ headless: true });
	page = await browser.newPage({ viewport: { width: 800, height: 900 } });
	page.on("pageerror", (error) => errors.push(error.message));
	await page.route(`${ORIGIN}/**`, (route) => {
		const url = new URL(route.request().url());
		if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: "<!doctype html><html><body></body></html>" });
		const svg = url.pathname === "/note.block1.svg" ? WRITTEN[url.search.slice(1)] : undefined;
		return svg === undefined ? route.fulfill({ status: 404, body: "" }) : route.fulfill({ contentType: "image/svg+xml", body: svg });
	});
	await page.goto(`${ORIGIN}/`);
	await page.addScriptTag({ content: bundle.outputFiles[0]!.text });
});

afterAll(async () => {
	await browser?.close();
});

it("a caret on a block's line after the block was written in: Obsidian's picture is drawn from the written svg, at its height, with its ink", async () => {
	const seen = await page.evaluate(
		(origin) => (window as unknown as { blockStillPicture(o: { origin: string; keep: boolean }): Promise<StillPicture> }).blockStillPicture({ origin, keep: true }),
		ORIGIN
	);
	const last = seen.steps[seen.steps.length - 1];
	expect(last?.a.blocks, "precondition: the caret on the line hands it back to Obsidian's picture").toBe(0);
	expect(last?.a.obsidians, "precondition: Obsidian's picture is in the editor").toBe(1);
	expect(seen.builds[0], "precondition: Obsidian's picture is the one it built before the svg was written").toBe(1);
	const drawn = seen.drawn;
	expect(drawn, "precondition: the picture loaded").toBeDefined();
	expect(drawn!.natural, "the picture is the written svg").toEqual([WIDTH, 456]);
	expect(Math.abs(drawn!.box.height - (drawn!.box.width * 456) / WIDTH), "drawn at the written svg's height").toBeLessThanOrEqual(1);
	const png = await page.screenshot({ clip: drawn!.box });
	expect(countInk(decodePng(png), "blue").n, "the written ink is on the screen").toBeGreaterThan(1000);
	expect(errors).toEqual([]);
});
