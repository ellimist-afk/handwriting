import { afterAll, beforeAll, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium, type Browser, type Page } from "playwright";
import type { HeldPage, How, Mount, OutOfPage, Step, StillPicture, TwoStamps } from "../../test/blocks/blockEmbedMountPage";

let browser: Browser;
let page: Page;
const errors: string[] = [];

beforeAll(async () => {
	const bundle = await build({
		entryPoints: [fileURLToPath(new URL("../../test/blocks/blockEmbedMountPage.ts", import.meta.url))],
		bundle: true,
		write: false,
		format: "iife",
		platform: "browser",
		target: "es2022",
		alias: { obsidian: fileURLToPath(new URL("../../test/blocks/blockEmbedMountObsidian.ts", import.meta.url)) },
	});
	browser = await chromium.launch({ headless: true });
	page = await browser.newPage({ viewport: { width: 800, height: 600 } });
	page.on("pageerror", (error) => errors.push(error.message));
	await page.setContent("<!doctype html><html><body></body></html>");
	await page.addScriptTag({ content: bundle.outputFiles[0]!.text });
}, 30000);

afterAll(async () => {
	await browser?.close();
}, 30000);

const drawnAsBlock = (step: string): Step => ({ step, blocks: 1, obsidians: 0 });
const mount = (how: How): Promise<Mount> => page.evaluate((h) => (window as unknown as { blockMount(h: How): Promise<Mount> }).blockMount(h), how);
const MEASURED: [number, number] = [-300000001, 200000001];

it.each<[How, string[]]>([
	["from the start", ["first build", "selection elsewhere", "text typed elsewhere"]],
	["after the first draw", ["first build", "Obsidian's embed comes", "selection elsewhere", "text typed elsewhere"]],
])("the block stays drawn over Obsidian's image embed, Obsidian's embed there %s", async (how, steps) => {
	const seen = await mount(how);
	expect(seen.sides, "precondition: Obsidian's embed has the sides measured on the device").toEqual(MEASURED);
	expect(seen.steps).toEqual(steps.map(drawnAsBlock));
	expect(errors).toEqual([]);
});

it("an embed with text beside it on its line is never drawn as a block: Obsidian's embed stands", async () => {
	const seen = await mount("beside text");
	expect(seen.steps).toEqual(["first build", "selection elsewhere", "text typed elsewhere"].map((step) => ({ step, blocks: 0, obsidians: 1 })));
	expect(errors).toEqual([]);
});

it("two copies of one block at different stamps: both stay drawn, and the page reads stop", async () => {
	const seen = await page.evaluate(() => (window as unknown as { blockTwoStamps(): Promise<TwoStamps> }).blockTwoStamps());
	expect(seen).toEqual({ blocks: [2, 2, 2], loads: [2, 2, 2] });
	expect(errors).toEqual([]);
});

it("a newer picture of a drawn block whose page is not read yet: the page read before stays drawn till then", async () => {
	const seen = await page.evaluate(() => (window as unknown as { blockHeldPage(): Promise<HeldPage> }).blockHeldPage());
	expect(seen.loads, "precondition: the page read at the first stamp, then one asked at the newer one").toBe(2);
	expect(seen.steps).toEqual([
		{ step: "first build", blocks: 1, obsidians: 0 },
		{ step: "a newer picture, its page not read yet", blocks: 1, obsidians: 0 },
		{ step: "its page read", blocks: 1, obsidians: 0 },
	]);
	expect(errors).toEqual([]);
});

it("the block's svg written after Obsidian built its own picture: that picture shows the written file in every open editor, on screen and once a caret reaches the block's line", async () => {
	const seen = await page.evaluate(() => (window as unknown as { blockStillPicture(): Promise<StillPicture> }).blockStillPicture());
	const at = (mtime: number): string => `app://vault/note.block1.svg?${mtime}`;
	expect(seen.builds, "precondition: each editor built Obsidian's picture once, A's at the first build, before the block").toEqual([1, 1]);
	expect(seen.steps).toEqual([
		{ step: "A shows the block, B has the caret on its line", a: { blocks: 1, obsidians: 0, picture: null }, b: { blocks: 0, obsidians: 1, picture: at(1) } },
		{ step: "the svg written", a: { blocks: 1, obsidians: 0, picture: null }, b: { blocks: 0, obsidians: 1, picture: at(2) } },
		{ step: "A's caret on the block's line", a: { blocks: 0, obsidians: 1, picture: at(2) }, b: { blocks: 0, obsidians: 1, picture: at(2) } },
	]);
	expect(errors).toEqual([]);
});

it("a page read that ends while the editor is out of the page (its tab switched away): back in the page, the block is drawn with no edit", async () => {
	const seen = await page.evaluate(() => (window as unknown as { blockOutOfPage(): Promise<OutOfPage> }).blockOutOfPage());
	expect(seen.loads, "precondition: one page read was asked").toBe(1);
	expect(seen.endedOut, "precondition: the read ended while the editor was out of the page").toBe(true);
	expect(seen.steps).toEqual([
		{ step: "first build, the page not read yet", blocks: 0, obsidians: 1 },
		{ step: "back in the page", blocks: 1, obsidians: 0 },
	]);
	expect(errors).toEqual([]);
});
