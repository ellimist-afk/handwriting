import { afterAll, beforeAll, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium, type Browser, type Page } from "playwright";
import type { ZoomedBlock } from "../blocks/blockInkZoomPage";
import { decodePng } from "./pngInk";

let browser: Browser;
let bundle = "";
const errors: string[] = [];

beforeAll(async () => {
	const out = await build({
		entryPoints: [fileURLToPath(new URL("../blocks/blockInkZoomPage.ts", import.meta.url))],
		bundle: true,
		write: false,
		format: "iife",
		platform: "browser",
		target: "es2022",
		alias: { obsidian: fileURLToPath(new URL("../blocks/blockEmbedMountObsidian.ts", import.meta.url)) },
	});
	bundle = out.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
});

afterAll(async () => {
	await browser?.close();
});

async function pageAt(dpr: number): Promise<Page> {
	const page = await browser.newPage({ viewport: { width: 800, height: 600 }, deviceScaleFactor: dpr });
	page.on("pageerror", (error) => errors.push(error.message));
	await page.setContent("<!doctype html><html><body></body></html>");
	await page.addScriptTag({ content: bundle });
	return page;
}

const zoomed = (page: Page, zoom: number, width = 640): Promise<ZoomedBlock | null> =>
	page.evaluate(([z, w]) => (window as unknown as { blockInkZoom(z: number, w: number): Promise<ZoomedBlock | null> }).blockInkZoom(z!, w!), [zoom, width]);

async function lineWidth(page: Page, at: ZoomedBlock, zoom: number): Promise<number> {
	const png = decodePng(await page.screenshot({ clip: at.box }));
	const { width, height, channels, px } = png;
	let sum = 0;
	let cols = 0;
	for (let x = Math.round(100 * zoom); x < Math.min(width, Math.round(400 * zoom)); x++) {
		let ink = 0;
		for (let y = 0; y < height; y++) {
			const i = (y * width + x) * channels;
			ink += 1 - (px[i]! + px[i + 1]! + px[i + 2]!) / (3 * 255);
		}
		sum += ink;
		cols++;
	}
	return sum / cols;
}

it("at 200 percent the block's pen canvas holds twice its css size in pixels, at device ratio 1 and 2", async () => {
	for (const dpr of [1, 2]) {
		const page = await pageAt(dpr);
		const at = await zoomed(page, 2);
		expect(at, "precondition: the block is drawn").not.toBeNull();
		expect(at!.dpr).toBe(dpr);
		expect(Math.abs(at!.box.width - at!.css[0] * 2), "precondition: on screen at twice its css width").toBeLessThanOrEqual(2);
		expect(at!.pixels[0], "pen canvas px across").toBe(Math.round(at!.css[0] * 2 * dpr));
		expect(at!.pixels[1], "pen canvas px down").toBe(Math.round(at!.css[1] * 2 * dpr));
		await page.close();
	}
	expect(errors).toEqual([]);
});

it("at 50 percent a thin line keeps its width on screen at 100 percent, as note ink keeps it", async () => {
	const page = await pageAt(1);
	const full = await zoomed(page, 1);
	expect(full, "precondition: the block is drawn at 100 percent").not.toBeNull();
	const w1 = await lineWidth(page, full!, 1);
	expect(w1, "precondition: the line is thinner than one device px at 100 percent").toBeLessThan(1);
	expect(w1, "precondition: the line shows at 100 percent").toBeGreaterThan(0.2);
	const half = await zoomed(page, 0.5);
	expect(half, "precondition: the block is drawn at 50 percent").not.toBeNull();
	const w05 = await lineWidth(page, half!, 0.5);
	expect(w05 / w1, `width at 50 percent over width at 100 percent: ${w05.toFixed(3)} / ${w1.toFixed(3)}`).toBeGreaterThan(0.8);
	expect(half!.pixels[0], "pen canvas px across at half zoom").toBe(Math.round(half!.css[0] * 0.5));
	await page.close();
	expect(errors).toEqual([]);
});

it("a column with a fraction of a px is no zoom: the pen canvas holds the device ratio at 100 percent, twice it at 200", async () => {
	for (const dpr of [2, 1]) {
		const page = await pageAt(dpr);
		for (const zoom of [1, 2]) {
			for (const column of [230.4, 250.5, 300.5]) {
				const at = await zoomed(page, zoom, column * zoom);
				expect(at, "precondition: the block is drawn").not.toBeNull();
				expect(Math.abs(at!.wide[0] / (at!.wide[1] * zoom) - 1), `precondition: ${column} px wide, ${at!.wide[1]} in whole px`).toBeGreaterThan(1e-3);
				expect(at!.pixels[0], `pen canvas px across, column ${column}, zoom ${zoom}, device ratio ${dpr}`).toBe(at!.css[0] * zoom * dpr);
			}
		}
		await page.close();
	}
	expect(errors).toEqual([]);
});
