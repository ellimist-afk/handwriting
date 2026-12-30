import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import css from "../../styles.css?raw";
import type { BlockColumnApi, Look, Mount } from "./blockColumnWidthPage";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";

const MINIMAL_CSS = readFileSync(fileURLToPath(new URL("./fixtures/minimal-9.0.2-theme.css", import.meta.url)), "utf8");
const RIGHT_TO_LEFT = "runs-right-to-left";
const appCss = (space: number): string => `*, *::before, *::after { box-sizing: border-box; }
body { margin: 0; background: #fff; --size-4-2: 8px; --size-4-4: 16px; --size-4-6: 24px; --size-4-8: 32px; --size-4-12: 48px;
--file-margins-x: ${space}px; --file-margins-y: var(--size-4-8); --file-margins: var(--file-margins-y) var(--file-margins-x); --scrollbar-width: 12px; --scrollbar-height: 12px; }
.view-content>.markdown-source-view.mod-cm6>.cm-editor>.cm-scroller{padding:var(--file-margins)}
.${RIGHT_TO_LEFT} .cm-editor{direction:rtl}
body.styled-scrollbars ::-webkit-scrollbar { width: var(--scrollbar-width); height: var(--scrollbar-height); background-color: transparent; }`;

const ROW = 24;
const STRIP = ((1 + Math.sqrt(5)) / 2) * ROW;
const TEXT = Array.from({ length: 60 }, (_, i) => `line ${i + 1} of a note to write on`).join("\n");

let script = "";
let browser: Browser;

beforeAll(async () => {
	const out = await build({
		entryPoints: [fileURLToPath(new URL("./blockColumnWidthPage.ts", import.meta.url))],
		bundle: true,
		write: false,
		format: "iife",
		platform: "browser",
		target: "es2022",
		alias: { obsidian: fileURLToPath(new URL("./blockColumnWidthObsidian.ts", import.meta.url)) },
	});
	script = out.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true, ignoreDefaultArgs: ["--hide-scrollbars"] });
}, 180_000);

afterAll(async () => {
	await browser?.close();
});

const call = <K extends keyof BlockColumnApi>(page: Page, fn: K, ...args: Parameters<BlockColumnApi[K]>): Promise<Awaited<ReturnType<BlockColumnApi[K]>>> =>
	page.evaluate(([f, a]) => (window as unknown as { blockColumn: Record<string, (...x: unknown[]) => unknown> }).blockColumn[f as string]!(...(a as unknown[])), [fn, args] as const) as Promise<Awaited<ReturnType<BlockColumnApi[K]>>>;

async function note(theme: "Minimal" | "default", space: number, rtl: boolean, o: Partial<Mount>, run: (page: Page, block: Look) => Promise<void>): Promise<void> {
	const context = await browser.newContext({ viewport: { width: 1300, height: 860 }, deviceScaleFactor: 1 });
	try {
		const page = await context.newPage();
		await page.setContent(`<!doctype html><body class="theme-light styled-scrollbars${theme === "Minimal" ? " minimal-theme" : ""}"></body>`);
		await page.addStyleTag({ content: appCss(space) + REAL_OBSIDIAN_CSS + css });
		if (theme === "Minimal") await page.addStyleTag({ content: MINIMAL_CSS });
		await page.addScriptTag({ content: script });
		await call(page, "mount", { text: TEXT, readable: false, paneW: 1033, ...(rtl ? { noteClass: RIGHT_TO_LEFT } : {}), ...o });
		const block = await call(page, "insert", 5);
		expect(block.frame, "premise: the block is drawn").not.toBeNull();
		expect(await page.evaluate(() => getComputedStyle(document.querySelector(".handwriting-block")!).direction), "premise: the way the note runs").toBe(rtl ? "rtl" : "ltr");
		await run(page, block);
		expect((await call(page, "look")).errors, "page errors").toEqual([]);
	} finally {
		await context.close();
	}
}

interface Frame {
	block: number;
	text: number;
	pen: "not down yet" | "down" | "lifted";
}
const watch = (page: Page, count: number): Promise<Frame[]> =>
	page.evaluate(
		(n) =>
			new Promise<Frame[]>((done) => {
				const api = (window as unknown as { blockColumn: { look(): Look } }).blockColumn;
				const seen: Frame[] = [];
				let pen: Frame["pen"] = "not down yet";
				window.addEventListener("pointerdown", () => void (pen = "down"), { capture: true, once: true });
				window.addEventListener("pointerup", () => void (pen = "lifted"), { capture: true, once: true });
				const read = (): void => {
					const now = api.look();
					seen.push({ block: now.frame?.l ?? Number.NaN, text: now.text?.l ?? Number.NaN, pen });
					if (seen.length < n) requestAnimationFrame(read);
					else done(seen);
				};
				requestAnimationFrame(read);
			}),
		count
	);

function expectStill(frames: Frame[], least: number, strip: number, what: string): void {
	expect(frames.length, `premise: ${frames.length} frames seen ${what}, ${least} wanted`).toBeGreaterThanOrEqual(least);
	expect(frames.filter((f) => Number.isNaN(f.block + f.text)).length, `premise: frames without the block or the text, ${what}`).toBe(0);
	const places = [...new Set(frames.map((f) => f.block.toFixed(2)))];
	expect.soft(Math.max(...frames.map((f) => f.block)) - Math.min(...frames.map((f) => f.block)), `${what}: its left edge was at ${places.slice(0, 8).join(", ")}`).toBeLessThanOrEqual(0.1);
	expect.soft(frames.filter((f) => Math.abs(f.text - f.block - strip) > 1).length, `${what}: frames where it does not start ${strip.toFixed(2)} px left of the text, at ${frames[0]!.text}; its left edge was at ${places.slice(0, 8).join(", ")}`).toBe(0);
}

async function writeAndWatch(page: Page, block: Look, strip: number): Promise<void> {
	const y = Math.round((block.frame!.t + block.frame!.b) / 2);
	const x0 = Math.round((block.text!.l + block.text!.r) / 2), x1 = Math.round(block.text!.r - 6);
	const points = Array.from({ length: 25 }, (_, i) => [x0 + ((x1 - x0) * i) / 24, y]);
	const [frames, drawn] = await Promise.all([watch(page, 90), call(page, "pen", points)]);
	expect(drawn.strokes, "premise: the stroke is in the block").toBe(1);
	expect(["down", "lifted"].filter((pen) => !frames.some((f) => f.pen === pen)), "premise: read with the pen down and after its lift").toEqual([]);
	expectStill(frames, 90, strip, "through the stroke");
	expectStill(await watch(page, 30), 30, strip, "after the lift");
	const xs = drawn.screen.map((p) => p[0]!), ys = drawn.screen.map((p) => p[1]!);
	expect.soft(Math.abs(Math.min(...xs) - x0), "its first point, from the tip's").toBeLessThanOrEqual(1);
	expect.soft(Math.abs(Math.max(...xs) - x1), "its last point, from the tip's").toBeLessThanOrEqual(1);
	expect.soft(Math.max(...ys.map((v) => Math.abs(v - y))), "its height, from the tip's").toBeLessThanOrEqual(1);
	const ink = await call(page, "ink");
	expect(ink, "the stroke is painted").not.toBeNull();
	expect.soft(Math.abs((ink!.l + ink!.r) / 2 - (x0 + x1) / 2), `painted across the pen's way: ${JSON.stringify(ink)}`).toBeLessThanOrEqual(2);
}

describe.each([["right to left", true], ["left to right", false]] as const)("a block in a note that runs %s", (_, rtl) => {
	describe.each([20, 32, 60])("%i px of space beside the text", (space) => {
		const strip = Math.min(STRIP, space);

		it("stands still with nothing done, its strip left of the text and inside the pane", async () => {
			await note("default", space, rtl, {}, async (page, block) => {
				const bar = block.pane.r - block.pane.l - block.clientWidth;
				expect(bar, "premise: the scroll bar").toBe(12);
				expect(Math.abs(block.text!.l - block.pane.l - (rtl ? bar : 0) - space), "premise: the space left of the text").toBeLessThanOrEqual(1);
				const frames = await watch(page, 60);
				expectStill(frames, 60, strip, "at rest");
				expect.soft(Math.min(...frames.map((f) => f.block)), "inside the pane").toBeGreaterThanOrEqual(block.pane.l + (rtl ? bar : 0) - 0.5);
				const rest = await call(page, "atRest", 1000);
				expect.soft(rest.writes, `its DOM is written with nothing done: ${JSON.stringify(rest)}`).toBe(0);
				expect.soft(rest.measures, `measures asked with nothing done: ${JSON.stringify(rest)}`).toBeLessThanOrEqual(2);
			});
		});

		it("a pen-down, the stroke and its lift leave it where it is, and the ink is where the pen was", async () => {
			await note("default", space, rtl, {}, (page, block) => writeAndWatch(page, block, strip));
		});
	});

	it("under a theme that sizes its own lines (Minimal): it stands still at the text, and a stroke leaves it there", async () => {
		await note("Minimal", 32, rtl, { readable: true, paneW: 1201 }, async (page, block) => {
			expect(block.text!.r - block.text!.l, "premise: the text is narrower than .cm-content").toBeLessThan(block.content.r - block.content.l - 300);
			expectStill(await watch(page, 60), 60, STRIP, "at rest");
			await writeAndWatch(page, block, STRIP);
		});
	});
});
