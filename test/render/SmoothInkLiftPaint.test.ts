/**
 * Smooth ink, the paint cell: after a pen lift the canvases show one line, the settled
 * one, with no raw line left under it. Real Chromium canvases; the overlay's own penDown, penRaw and penUp.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium, type Browser, type Page } from "playwright";
import type { PaintResult } from "./smoothInkLiftPaintPage";

let browser: Browser;
let page: Page;
const errors: string[] = [];

beforeAll(async () => {
	const bundle = await build({
		entryPoints: [fileURLToPath(new URL("./smoothInkLiftPaintPage.ts", import.meta.url))],
		bundle: true,
		write: false,
		format: "iife",
		platform: "browser",
		target: "es2022",
		alias: { obsidian: fileURLToPath(new URL("../obsidian-stub.ts", import.meta.url)) },
	});
	browser = await chromium.launch({ headless: true });
	page = await browser.newPage();
	page.on("pageerror", (e) => errors.push(e.message));
	await page.setContent("<!doctype html><html><body></body></html>");
	await page.addScriptTag({ content: bundle.outputFiles[0]!.text });
});

afterAll(async () => {
	await browser?.close();
});

describe("smooth ink at the lift, in real Chromium canvases", () => {
	// 100% and one other zoom: the wet layer's clear box has to map through the camera zoom.
	it.each([1, 1.5])("at zoom %s, after the lift the canvases show one line, the settled one: no raw line on the wet layer or under the settled line", async (zoom) => {
		const r = await page.evaluate((z) => (window as unknown as { smoothInkLiftPaint: { run: (zoom: number) => Promise<PaintResult> } }).smoothInkLiftPaint.run(z), zoom);
		expect(errors).toEqual([]);
		expect(r.zoom).toBe(zoom);
		expect(r.ops).toEqual(["add"]);
		// Proof of reach: the raw line was on the wet layer while the pen moved, and the lift moved the points.
		expect(r.wetBeforeLift, "the raw line never reached the wet canvas").toBeGreaterThan(0);
		expect(r.savedMoved, "the lift did not settle the stroke").toBe(true);
		expect(r.committedInk, "nothing was committed").toBeGreaterThan(0);
		// The raw line is gone from the wet layer.
		expect(r.wetAfterLift, "the raw line was left on the wet canvas").toBe(0);
		// The committed canvas is the saved (settled) stroke alone, pixel for pixel, and it is not the raw line.
		expect(r.vsSaved, "the committed canvas is not the settled stroke alone").toBe(0);
		expect(r.vsDrawn, "the committed canvas shows the raw line").toBeGreaterThan(0);
	});
});
