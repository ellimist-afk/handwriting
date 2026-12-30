import { afterAll, beforeAll, expect, it } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";

let browser: Browser, bundle: string;

beforeAll(async () => {
	const b = await build({
		entryPoints: [fileURLToPath(new URL("./regularNoteZoomBarPage.ts", import.meta.url))],
		bundle: true, write: false, format: "iife", platform: "browser",
		alias: { obsidian: fileURLToPath(new URL("./iphoneObsidianStub.ts", import.meta.url)) },
	});
	bundle = b.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
}, 180_000);

afterAll(async () => { await browser?.close(); });

const PANE = { w: 945, h: 834 } as const;
type Choice = "auto" | "show" | "hide";
type Bar = { hidden: boolean; inking: boolean; display: string; opacity: number; events: string; box: { x: number; y: number; w: number; h: number } } | null;

async function mounted(canvas: boolean, regularZoom: boolean): Promise<Page> {
	const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, deviceScaleFactor: 1 });
	await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS });
	await page.addScriptTag({ content: bundle });
	await page.evaluate(() => (window as any).canvasMode.install());
	await page.evaluate(([pane]) => (window as any).scrollColumnAnchor.runTearMount(1, 0, pane, true, { fx: 0.5, fy: 0.5 }), [{ w: PANE.w, h: PANE.h }] as const);
	await page.evaluate(g => (window as any).scrollColumnAnchor.setScrollExpansionEnabled(g), canvas);
	await page.evaluate(g => (window as any).regularZoom.setBarCanvas(g), canvas);
	await page.evaluate(on => (window as any).regularZoom.setEnabled(on), regularZoom);
	await page.evaluate(() => (window as any).canvasMode.settle(2));
	return page;
}

const zb = (page: Page, method: string, ...args: unknown[]) => page.evaluate(([m, a]) => (window as any).regularZoomBar[m](...a), [method, args] as const);
const painted = (b: Bar): boolean => !!b && b.display !== "none" && b.opacity > 0.5;

const other = (choice: Choice): Choice => (choice === "hide" ? "auto" : "hide");
const rows: { id: string; canvas: boolean; choice: Choice; on: boolean }[] = [];
for (const canvas of [false, true]) {
	for (const on of [true, false]) {
		for (const choice of ["auto", "show", "hide"] as const) rows.push({ id: `${canvas ? "C" : "R"}${rows.filter(r => r.canvas === canvas).length + 1}`, canvas, choice, on });
	}
}

for (const { id, canvas, choice, on } of rows) {
	const shown = canvas ? choice !== "hide" : on && choice !== "hide";
	const writing = shown && choice !== "auto";
	it(`${id}: ${canvas ? "Infinite canvas" : "regular"} note, its row ${choice}, zoom on regular notes ${on ? "on" : "off"}: ${shown ? "shown" : "hidden"}, ${writing ? "stays" : shown ? "steps aside" : "hidden"} while the pen writes`, async () => {
		const page = await mounted(canvas, on);
		try {
			const regularRow = canvas ? other(choice) : choice, canvasRow = canvas ? choice : other(choice);
			expect(await zb(page, "setRegularRow", regularRow), "premise: this build has a zoom bar row for regular notes").toBe(true);
			expect(await zb(page, "setCanvasRow", canvasRow)).toBe(true);
			await zb(page, "wait", 50);
			const rest = await zb(page, "bar") as Bar;
			expect(rest, "premise: the note has a zoom bar").not.toBeNull();
			expect(painted(rest), `at rest: ${JSON.stringify(rest)}`).toBe(shown);
			const down = await zb(page, "penDown") as { claimed: boolean; building: boolean };
			expect(down.building, `premise: the pen inks: ${JSON.stringify(down)}`).toBe(true);
			await zb(page, "wait", 150);
			const held = await zb(page, "bar") as Bar;
			expect(painted(held), `while the pen writes: ${JSON.stringify(held)}`).toBe(writing);
			await zb(page, "penUp");
			await zb(page, "wait", 500);
			const after = await zb(page, "bar") as Bar;
			expect(painted(after), `after the lift: ${JSON.stringify(after)}`).toBe(shown);
		} finally { await page.close(); }
	}, 120_000);
}
