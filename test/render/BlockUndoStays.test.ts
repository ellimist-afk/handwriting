import { afterAll, beforeAll, expect, it } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import css from "../../styles.css?raw";
import type { BlockUndoApi, UndoLook } from "./blockUndoStaysPage";
import { linePoints, penStroke } from "./cdpPen";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";

let script = "";
let browser: Browser;

beforeAll(async () => {
	const out = await build({
		entryPoints: [fileURLToPath(new URL("./blockUndoStaysPage.ts", import.meta.url))],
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

const call = <K extends keyof BlockUndoApi>(page: Page, fn: K, ...args: Parameters<BlockUndoApi[K]>): Promise<Awaited<ReturnType<BlockUndoApi[K]>>> =>
	page.evaluate(([f, a]) => (window as unknown as { blockUndo: Record<string, (...x: unknown[]) => unknown> }).blockUndo[f as string]!(...(a as unknown[])), [fn, args] as const) as Promise<Awaited<ReturnType<BlockUndoApi[K]>>>;

async function note(o: { infinite: boolean; zoom: number; ink?: boolean; two?: boolean }, run: (page: Page) => Promise<void>): Promise<void> {
	const context = await browser.newContext({ viewport: { width: o.two ? 1900 : 1000, height: 700 }, deviceScaleFactor: 1 });
	try {
		const page = await context.newPage();
		await page.setContent(`<!doctype html><body class="theme-light" style="margin:0"></body>`);
		await page.addStyleTag({ content: `*, *::before, *::after { box-sizing: border-box; }${REAL_OBSIDIAN_CSS}${css}` });
		await page.addScriptTag({ content: script });
		const opened = await call(page, "mount", { ...o, line: 120 });
		expect(opened.zoom, "premise: the zoom").toBeCloseTo(o.zoom, 6);
		expect(opened.block, "premise: the block is drawn").not.toBeNull();
		await run(page);
		expect((await call(page, "look")).errors, "page errors").toEqual([]);
	} finally {
		await context.close();
	}
}

async function write(page: Page, down: number): Promise<UndoLook> {
	const { block, depth } = await call(page, "look");
	const cdp = await page.context().newCDPSession(page);
	const from = { x: block!.left + 120, y: block!.top + 15 };
	await penStroke(cdp, linePoints(from, { x: from.x + 40, y: from.y + down }, 12));
	await cdp.detach();
	const now = await call(page, "settled");
	expect({ strokes: now.strokes, depth: now.depth.undo }, "premise: one stroke in the block, one step more").toEqual({ strokes: 1, depth: depth.undo + 1 });
	return now;
}

async function press(page: Page, key: "Control+z" | "Control+y"): Promise<{ tops: number[]; lines: (number | null)[]; otherTops: number[]; look: UndoLook }> {
	await call(page, "focus");
	expect((await call(page, "settled")).focused, "premise: the editor has the keyboard").toBe(true);
	await call(page, "watch");
	await page.keyboard.press(key);
	const seen = await call(page, "seen");
	expect(seen.tops.length, "premise: frames were read").toBeGreaterThan(20);
	return seen;
}

const onScreen = (l: UndoLook): boolean => l.block !== null && l.block.top < l.pane.bottom && l.block.bottom > l.pane.top;
const offMiddle = (l: UndoLook, box: { top: number; bottom: number } = l.block!): number => (box.top + box.bottom - l.pane.top - l.pane.bottom) / 2;

function stoodStill(what: string, before: UndoLook, seen: { tops: number[]; lines: (number | null)[] }): void {
	expect(before.line, `${what}: the line over the block is drawn`).not.toBeNull();
	expect(seen.lines.filter((l) => l === null || Math.abs(l - before.line!) > 0.5), `${what}: the line over the block stood at ${before.line} at every frame`).toEqual([]);
	expect(seen.tops.filter((t) => t !== before.scrollTop), `${what}: the page stood at ${before.scrollTop} at every frame`).toEqual([]);
}

const WAYS = [
	{ name: "at 100 percent", infinite: false, zoom: 1 },
	{ name: "with Infinite canvas on", infinite: true, zoom: 1 },
	{ name: "at 50 percent", infinite: false, zoom: 0.5 },
	{ name: "at 150 percent", infinite: false, zoom: 1.5 },
	{ name: "with Infinite canvas on, at 150 percent", infinite: true, zoom: 1.5 },
];

it.each(WAYS)("$name: a pen line in a block far down, then Ctrl+Z and Ctrl+Y: the line goes and comes, the page stands still", async (way) => {
	await note(way, async (page) => {
		await call(page, "putBlock", "top", 150);
		const wrote = await write(page, 30);
		expect(wrote.scrollTop, "premise: the note's top is far off the screen").toBeGreaterThan(1500);
		expect(onScreen(wrote), "premise: the block is on the screen").toBe(true);
		for (const [key, strokes] of [["Control+z", 0], ["Control+y", 1]] as const) {
			const before = await call(page, "settled");
			const { look, ...seen } = await press(page, key);
			expect(look.strokes, `${key}: the block's strokes`).toBe(strokes);
			stoodStill(key, before, seen);
			expect(look.block!.top, `${key}: the block stands where it stood`).toBeCloseTo(before.block!.top, 0);
		}
	});
}, 120_000);

it.each(WAYS)("$name: the block scrolled off, Ctrl+Z from the note's top and Ctrl+Y from its end bring the block to the pane's middle", async (way) => {
	await note(way, async (page) => {
		await call(page, "putBlock", "top", 150);
		await write(page, 30);
		for (const [key, from, strokes] of [["Control+z", 0, 0], ["Control+y", 1e6, 1]] as const) {
			const off = await call(page, "scrollTo", from);
			if (way.zoom >= 1) expect(off.block, "premise: the block is too far off to be drawn").toBeNull();
			else expect(onScreen(off), "premise: the block is off the screen").toBe(false);
			const { look } = await press(page, key);
			expect(look.strokes, `${key}: the block's strokes`).toBe(strokes);
			expect(look.block, `${key}: the block is drawn, the page at ${look.scrollTop}`).not.toBeNull();
			expect(Math.abs(offMiddle(look)), `${key}: the block's middle is ${offMiddle(look).toFixed(1)} px off the pane's`).toBeLessThanOrEqual(3);
		}
	});
}, 120_000);

it("a line that had made the block taller: with only the block's foot on the screen, Ctrl+Z makes it short again and the page stands still", async () => {
	await note(WAYS[0]!, async (page) => {
		await call(page, "putBlock", "top", 60);
		const wrote = await write(page, 400);
		expect(wrote.block!.bottom - wrote.block!.top, "premise: the block grew for the line").toBeGreaterThan(350);
		const before = await call(page, "putBlock", "bottom", 40);
		expect(onScreen(before), "premise: the block's foot is on the screen").toBe(true);
		const { tops, look } = await press(page, "Control+z");
		expect(look.strokes, "the line went").toBe(0);
		expect(look.block!.bottom - look.block!.top, "the block is short again").toBeLessThan(200);
		expect(tops.filter((t) => t !== before.scrollTop), `the page stood at ${before.scrollTop} at every frame`).toEqual([]);
	});
}, 120_000);

const INSERTS = [...WAYS.map((way) => ({ ...way, ink: false })), { name: "with a line of ink at the note's top in the same step", infinite: false, zoom: 1, ink: true }];

it.each(INSERTS)("the insert, $name: Ctrl+Z and Ctrl+Y with the block on the screen: it goes and comes, the page stands still", async (way) => {
	await note(way, async (page) => {
		const put = await call(page, "putBlock", "top", 150);
		expect(put.scrollTop, "premise: the note's top is far off the screen").toBeGreaterThan(1500);
		for (const [key, there] of [["Control+z", false], ["Control+y", true]] as const) {
			const { look, ...seen } = await press(page, key);
			expect({ block: look.block !== null, ink: look.noteStrokes }, `${key}: what the note holds`).toEqual({ block: there, ink: there && way.ink ? 1 : 0 });
			stoodStill(key, put, seen);
			if (there) expect(look.block!.top, `${key}: the block stands where it stood`).toBeCloseTo(put.block!.top, 0);
		}
	});
}, 120_000);

it.each(INSERTS)("the insert, $name: Ctrl+Z from the note's top and Ctrl+Y from its end, the block's place off the screen: the page goes to that place", async (way) => {
	await note(way, async (page) => {
		for (const [key, from, there] of [["Control+z", 0, false], ["Control+y", 1e6, true]] as const) {
			const off = await call(page, "scrollTo", from);
			if (way.zoom >= 1 && !way.ink) expect(off.row, "premise: the block's place is too far off to be drawn").toBeNull();
			else expect(off.row === null || offMiddle(off, off.row) < -300 || offMiddle(off, off.row) > 300, "premise: the block's place is off the screen").toBe(true);
			const { look } = await press(page, key);
			expect({ block: look.block !== null, ink: look.noteStrokes }, `${key}: what the note holds, the page at ${look.scrollTop}`).toEqual({ block: there, ink: there && way.ink ? 1 : 0 });
			expect(look.row, `${key}: the line the block went in at is drawn, the page at ${look.scrollTop}`).not.toBeNull();
			const off2 = offMiddle(look, there ? look.block! : look.row!);
			expect(Math.abs(off2), `${key}: the place's middle is ${off2.toFixed(1)} px off the pane's`).toBeLessThanOrEqual(3);
		}
	});
}, 120_000);

it("two panes of the note: Ctrl+Z of a pen line and then of the insert moves the pane it was pressed in, the other pane stands still", async () => {
	await note({ ...WAYS[0]!, two: true }, async (page) => {
		await call(page, "putBlock", "top", 150);
		await write(page, 30);
		for (const [from, there] of [[1e6, true], [0, false]] as const) {
			await call(page, "scrollTo", from);
			const off = await call(page, "scrollOther", 700);
			expect({ block: off.block, other: off.otherTop }, "premise: the block is off this pane's screen, the other pane is scrolled").toEqual({ block: null, other: 700 });
			const { otherTops, look } = await press(page, "Control+z");
			expect({ block: look.block !== null, strokes: look.strokes }, `what stands, the page at ${look.scrollTop}`).toEqual({ block: there, strokes: 0 });
			expect(look.row, `the line the block went in at is drawn, the page at ${look.scrollTop}`).not.toBeNull();
			const off2 = offMiddle(look, there ? look.block! : look.row!);
			expect(Math.abs(off2), `the place's middle is ${off2.toFixed(1)} px off this pane's`).toBeLessThanOrEqual(3);
			expect(otherTops.filter((t) => t !== 700), "the other pane stood at 700 at every frame").toEqual([]);
		}
	});
}, 120_000);
