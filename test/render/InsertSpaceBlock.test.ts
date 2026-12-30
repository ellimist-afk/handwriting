import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import css from "../../styles.css?raw";
import type { InsertSpaceBlockApi, Place } from "./insertSpaceBlockPage";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";

let script = "";
let browser: Browser;

beforeAll(async () => {
	const out = await build({
		entryPoints: [fileURLToPath(new URL("./insertSpaceBlockPage.ts", import.meta.url))],
		bundle: true,
		write: false,
		format: "iife",
		platform: "browser",
		target: "es2022",
		alias: { obsidian: fileURLToPath(new URL("./blockColumnWidthObsidian.ts", import.meta.url)) },
	});
	script = out.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
}, 180_000);

afterAll(async () => {
	await browser?.close();
});

type Open = Parameters<InsertSpaceBlockApi["open"]>[0];
const call = <K extends keyof InsertSpaceBlockApi>(page: Page, fn: K, ...args: Parameters<InsertSpaceBlockApi[K]>): Promise<Awaited<ReturnType<InsertSpaceBlockApi[K]>>> =>
	page.evaluate(([f, a]) => (window as unknown as { spaceBlock: Record<string, (...x: unknown[]) => unknown> }).spaceBlock[f as string]!(...(a as unknown[])), [fn, args] as const) as Promise<Awaited<ReturnType<InsertSpaceBlockApi[K]>>>;

async function note(o: Open, run: (page: Page, was: Place) => Promise<Place>): Promise<void> {
	const context = await browser.newContext({ viewport: { width: 1000, height: 860 }, deviceScaleFactor: 1 });
	try {
		const page = await context.newPage();
		await page.setContent(`<!doctype html><body class="theme-light"></body>`);
		await page.addStyleTag({ content: `*, *::before, *::after { box-sizing: border-box; } body { margin: 0; }${REAL_OBSIDIAN_CSS}${css}` });
		await page.addScriptTag({ content: script });
		const was = await call(page, "open", o);
		expect(was.blocks.length, "premise: every block is drawn").toBe(o.blocks.length);
		expect((await run(page, was)).errors, "page errors").toEqual([]);
	} finally {
		await context.close();
	}
}

function expectMoved(now: Place, was: Place, rows: { blocks: number[]; ink: Record<string, number> }, text: string, what: string): void {
	expect.soft(now.text, `${what}: the text`).toBe(text);
	now.blocks.forEach((b, i) => {
		const moved = b.top - was.blocks[i]!.top;
		expect.soft(Math.abs(moved - rows.blocks[i]! * was.row), `${what}: block ${i + 1} moved ${moved.toFixed(1)} px, not ${rows.blocks[i]} rows of ${was.row}`).toBeLessThanOrEqual(1);
	});
	for (const [id, n] of Object.entries(rows.ink)) {
		const moved = now.ink[id]! - was.ink[id]!;
		expect.soft(Math.abs(moved - n * was.row), `${what}: ink "${id}" moved ${moved.toFixed(1)} px, not ${n} rows of ${was.row}`).toBeLessThanOrEqual(1);
	}
}

const blank = (n: number): string => `Title${"\n".repeat(n - 1)}`;

describe("space opened above a block with no typed text under it", () => {
	it.each<{ name: string; zoom?: number; font?: number }>([
		{ name: "at 100 percent" },
		{ name: "zoomed in", zoom: 1.5 },
		{ name: "zoomed out", zoom: 0.6 },
		{ name: "with larger text", font: 24 },
	])("the block goes down as far as the ink, where the drag showed it, and one Undo and one Redo carry both: $name", async ({ zoom, font }) => {
		await note({ text: blank(12), blocks: [8], ink: { over: 3, under: 6 }, zoom, font }, async (page, was) => {
			const d = await call(page, "space", was.lines[4]! + 0.2 * was.row, 2.9 * was.row);
			expect(Math.abs(d.seam! - was.lines[4]!), "the line stands at the top of row 5").toBeLessThanOrEqual(1);
			expect(d.moving).toEqual(["under"]);
			expect(Math.abs(d.landing! - d.seam! - 3 * was.row), "the drag's label stands 3 rows down").toBeLessThanOrEqual(1);
			const opened = { blocks: [3], ink: { over: 0, under: 3 } }, none = { blocks: [0], ink: { over: 0, under: 0 } };
			expectMoved(d.after, was, opened, blank(15), "after the drag");
			expectMoved(await call(page, "undo"), was, none, blank(12), "after one Undo");
			const again = await call(page, "redo");
			expectMoved(again, was, opened, blank(15), "after one Redo");
			return again;
		});
	});

	it("with nothing but the block under the line, the block goes down", async () => {
		await note({ text: blank(12), blocks: [8], ink: { over: 3 } }, async (page, was) => {
			const d = await call(page, "space", was.lines[4]! + 0.2 * was.row, 2.9 * was.row);
			expectMoved(d.after, was, { blocks: [3], ink: { over: 0 } }, blank(15), "after the drag");
			return d.after;
		});
	});

	it("the block on the note's last line, and two blocks: each one under the line goes down, one above it stays", async () => {
		await note({ text: blank(8), blocks: [8], ink: { under: 6 } }, async (page, was) => {
			const d = await call(page, "space", was.lines[4]! + 0.2 * was.row, 1.9 * was.row);
			expectMoved(d.after, was, { blocks: [2], ink: { under: 2 } }, blank(10), "the last line");
			return d.after;
		});
		await note({ text: blank(12), blocks: [4, 8], ink: { over: 2, under: 7 } }, async (page, was) => {
			const between = await call(page, "space", was.lines[5]! + 0.2 * was.row, 1.9 * was.row);
			expectMoved(between.after, was, { blocks: [0, 2], ink: { over: 0, under: 2 } }, blank(14), "the line between the blocks");
			const above = await call(page, "space", was.lines[1]! + 0.2 * was.row, 0.9 * was.row);
			expectMoved(above.after, between.after, { blocks: [1, 1], ink: { over: 1, under: 1 } }, blank(15), "the line above both");
			return above.after;
		});
	});

	it("dragged up, the block comes up with the ink", async () => {
		await note({ text: blank(12), blocks: [8], ink: { under: 6 } }, async (page, was) => {
			const d = await call(page, "space", was.lines[4]! + 0.2 * was.row, -1.9 * was.row);
			expectMoved(d.after, was, { blocks: [-2], ink: { under: -2 } }, blank(10), "after the drag");
			return d.after;
		});
	});

	it("a line right under the block: the ink there comes up alone, and typed text under a block takes it down (green before and after)", async () => {
		await note({ text: blank(12), blocks: [4], ink: { over: 2, under: 8 } }, async (page, was) => {
			const d = await call(page, "space", was.lines[3]! + 0.2 * was.row, -2 * was.row);
			expectMoved(d.after, was, { blocks: [0], ink: { over: 0, under: -2 } }, blank(12), "the line under the block");
			return d.after;
		});
		await note({ text: `${blank(10)}Notes`, blocks: [8], ink: { over: 3, under: 6 } }, async (page, was) => {
			const d = await call(page, "space", was.lines[4]! + 0.2 * was.row, 2.9 * was.row);
			expectMoved(d.after, was, { blocks: [3], ink: { over: 0, under: 3 } }, `${blank(13)}Notes`, "typed text under the block");
			return d.after;
		});
	});
});

describe("space closed under a block with typed text under it", () => {
	it.each<{ name: string; zoom?: number; font?: number }>([
		{ name: "at 100 percent" },
		{ name: "zoomed in", zoom: 1.5 },
		{ name: "zoomed out", zoom: 0.6 },
		{ name: "with larger text", font: 24 },
	])("no blank line under the block: nothing moves, and the block stays off the ink above it: $name", async ({ zoom, font }) => {
		await note({ text: `${blank(5)}Notes\nMore`, blocks: [5], ink: { over: 3, under: 5 }, zoom, font }, async (page, was) => {
			const d = await call(page, "space", was.lines[4]! + 0.2 * was.row, -2.4 * was.row);
			expect(Math.abs(d.seam! - was.lines[4]!), "the line stands at the block's foot").toBeLessThanOrEqual(1);
			expect(Math.abs(d.landing! - d.seam!), "the drag's label stays at the line").toBeLessThanOrEqual(1);
			expectMoved(d.after, was, { blocks: [0], ink: { over: 0, under: 0 } }, was.text, "after the drag");
			return d.after;
		});
	});

	it("blank lines under the block: those go, the block stays, and one Undo and one Redo carry text and ink", async () => {
		await note({ text: `${blank(7)}Notes`, blocks: [4], ink: { over: 2, under: 7 } }, async (page, was) => {
			const d = await call(page, "space", was.lines[6]! + 0.2 * was.row, -5.2 * was.row);
			const closed = { blocks: [0], ink: { over: 0, under: -3 } }, none = { blocks: [0], ink: { over: 0, under: 0 } };
			expect(Math.abs(d.landing! - d.seam! + 3 * was.row), "the drag's label stands 3 rows up").toBeLessThanOrEqual(1);
			expectMoved(d.after, was, closed, `${blank(4)}Notes`, "after the drag");
			expectMoved(await call(page, "undo"), was, none, was.text, "after one Undo");
			const again = await call(page, "redo");
			expectMoved(again, was, closed, `${blank(4)}Notes`, "after one Redo");
			return again;
		});
	});
});
