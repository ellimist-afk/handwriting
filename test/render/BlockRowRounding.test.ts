import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import css from "../../styles.css?raw";
import type { BlockUnderInkApi, Look, Mount } from "./blockUnderInkPage";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";
import { decodePng } from "./pngInk";

const APP_CSS = `*, *::before, *::after { box-sizing: border-box; }
body { margin: 0; background: #fff; color: #222; --font-text: Arial, sans-serif; --text-normal: #222; --text-faint: #ababab; --scrollbar-width: 12px; }
.view-content>.markdown-source-view.mod-cm6>.cm-editor>.cm-scroller{padding:32px}
body.styled-scrollbars ::-webkit-scrollbar { width: 12px; height: 12px; background-color: transparent; }`;

const ID = "6128f6fb-7e34-43f0-8a01-a8b1e74098b9";
const NOTE = ["---", `handwriting-page-id: ${ID}`, "---", "The first words of the note.", "", "A paragraph over the block.", "", "", "", "", "", "The words under the block.", "", "The last words."].join("\n");

interface Text { letters: number; line: number; row: number }
const THEMES: Text[] = [{ letters: 17, line: 1.618, row: 3 }, { letters: 17, line: 1.625, row: 2 }, { letters: 16, line: 1.618, row: 3 }];
const OWN: Text[] = [{ letters: 16, line: 1.5, row: 3 }, { letters: 17, line: 1.5, row: 2 }];
const name = (t: Text): string => `letters ${t.letters} px at line height ${t.line}`;

let script = "", browser: Browser;
beforeAll(async () => {
	const here = (file: string) => fileURLToPath(new URL(file, import.meta.url));
	const out = await build({ entryPoints: [here("./blockUnderInkPage.ts")], bundle: true, write: false, format: "iife", platform: "browser", target: "es2022", alias: { obsidian: here("./blockUnderInkObsidian.ts") } });
	script = out.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true, ignoreDefaultArgs: ["--hide-scrollbars"], args: ["--disable-lcd-text"] });
}, 180_000);
afterAll(async () => {
	await browser?.close();
});

type Call = <K extends keyof BlockUnderInkApi>(fn: K, ...args: Parameters<BlockUnderInkApi[K]>) => Promise<Awaited<ReturnType<BlockUnderInkApi[K]>>>;

async function note(text: Text, o: Partial<Mount>, run: (call: Call, opened: Look, page: Page) => Promise<void>): Promise<void> {
	const context = await browser.newContext({ viewport: { width: 1200, height: 960 }, deviceScaleFactor: 2 });
	try {
		const page = await context.newPage();
		await page.setContent(`<!doctype html><body class="theme-light styled-scrollbars"></body>`);
		await page.addStyleTag({ content: `${APP_CSS}${REAL_OBSIDIAN_CSS}${css}
.cm-editor .cm-content { line-height: ${text.line} !important; }
.markdown-preview-view { font-size: ${text.letters}px !important; line-height: ${text.line} !important; }` });
		await page.addScriptTag({ content: script });
		const call: Call = (fn, ...args) => page.evaluate(([f, a]) => (window as unknown as { underInk: Record<string, (...x: unknown[]) => unknown> }).underInk[f as string]!(...(a as unknown[])), [fn, args] as const) as never;
		const opened = await call("mount", { files: { "Note.md": NOTE }, auto: false, height: 900, font: text.letters, ...o });
		await run(call, opened, page);
		expect((await call("look")).errors, "page errors").toEqual([]);
	} finally {
		await context.close();
	}
}

const VIEW = 1148;
const OFF = { "Reading view": 1.6, "the PDF's page": 2.2 };
const rowsOf = (text: Text, s: { top: number; foot: number }): number => Math.round(((s.foot - s.top) / (text.letters * text.line)) * 100) / 100;
const inRow = (text: Text, row: number, x: number): number[][] => Array.from({ length: 14 }, (_, i) => [x + i * 8, (row - 0.5) * text.letters * text.line + (i % 2) * 5]);
const boxIn = (files: Record<string, string>): { path: string; page: { blockBox: { height: number; locked?: true } } } => {
	const path = Object.keys(files).find((p) => /\.block\d+\.json$/.test(p))!;
	return { path, page: JSON.parse(files[path]!) as { blockBox: { height: number } } };
};

async function ink(page: Page, which: "red" | "blue"): Promise<{ top: number; foot: number; px: number }> {
	const d = decodePng(await page.screenshot());
	let top = Infinity, foot = -Infinity, px = 0;
	for (let y = 0; y < d.height; y++) for (let x = 0; x < d.width; x++) {
		const i = (y * d.width + x) * d.channels, r = d.px[i]!, g = d.px[i + 1]!, b = d.px[i + 2]!;
		if (!(which === "red" ? r > 130 && g < 110 && b < 110 : b > 130 && r < 110)) continue;
		px++;
		top = Math.min(top, y / 2);
		foot = Math.max(foot, (y + 1) / 2);
	}
	return { top, foot, px };
}
const lettersTop = (page: Page): Promise<number> => page.evaluate(() => {
	const el = [...document.querySelectorAll<HTMLElement>(".cm-line, .markdown-preview-view p")].find((e) => e.getClientRects().length > 0 && e.textContent!.startsWith("The words under"))!;
	const range = document.createRange();
	range.selectNodeContents(el);
	return range.getClientRects()[0]!.top;
});

describe("a stroke in a handwriting block, two seconds of rest, the next stroke", () => {
	it.each([...THEMES, ...OWN].map((t) => [name(t), t] as const))("%s: the words under the block go down for the ink and stay there", async (_name, text) => {
		await note(text, {}, async (call, _opened, page) => {
			const put = await call("insert", 6), row = text.letters * text.line;
			expect(put.blocks.map((b) => rowsOf(text, b)), "premise: a new block").toEqual([3]);
			await page.evaluate(() => {
				const seen: number[][] = ((window as unknown as { seen: number[][] }).seen = []);
				const look = (): void => {
					const block = document.querySelector(".handwriting-block")?.getBoundingClientRect(), words = [...document.querySelectorAll(".cm-line")].find((e) => e.textContent!.startsWith("The words under"))?.getBoundingClientRect();
					const now = [block?.height ?? 0, words?.top ?? 0].map((v) => Math.round(v * 100) / 100), last = seen.at(-1);
					if (!last || last.some((v, i) => Math.abs(v - now[i]!) > 0.1)) seen.push(now);
					requestAnimationFrame(look);
				};
				look();
			});
			for (const x of [40, 200, 360]) {
				await call("writeInBlock", 0, inRow(text, text.row, x));
				await call("wait", 2000);
			}
			const now = await call("look"), seen = await page.evaluate(() => (window as unknown as { seen: number[][] }).seen), files = await call("files");
			console.log("ROWS", name(text), JSON.stringify({ rows: seen.map(([h]) => Math.round((h! / row) * 100) / 100), words: seen.map(([, w]) => w), file: boxIn(files).page.blockBox.height }));
			expect(now.blocks[0]!.ink, "premise: three strokes in the block").toBe(3);
			expect(seen.map(([h]) => Math.round((h! / row) * 100) / 100), "the rows the block stood with, one after the other").toEqual([3, text.row + 3]);
			expect(new Set(seen.map(([, w]) => w)).size, `the places the words stood at: ${JSON.stringify(seen)}`).toBe(2);
		});
	}, 60_000);
});

describe("a note with a line of ink under its block, opened again: the open note, its Reading view and the page of its PDF", () => {
	const cases = [...THEMES, ...OWN].flatMap((t) => ([false, true] as const).map((tied) => [name(t), tied ? "tied to the words under it" : "loose", t, tied] as const));
	it.each(cases)("%s, the ink %s: the block has the same rows, the ink stands as far from the words", async (_name, _how, text, tied) => {
		let files: Record<string, string> = {};
		await note(text, { auto: tied }, async (call) => {
			await call("insert", 6);
			await call("writeInBlock", 0, inRow(text, text.row, 40));
			const stood = await call("wait", 2500), y = stood.lines.find((l) => l.n === 10)!.top;
			const wrote = await call("write", [Array.from({ length: 14 }, (_, i) => [30 + i * 8, y + 6 + (i % 2) * 9])]);
			expect(wrote.strokes, "premise: written on the note").toHaveLength(1);
			expect(wrote.groups, "premise: tied or loose").toHaveLength(tied ? 1 : 0);
			files = await call("files");
		});
		await note(text, { auto: tied, files }, async (call, opened, page) => {
			const said: Record<string, { rows: number; ink: number }> = {}, saw = async (view: string, block: { top: number; foot: number }): Promise<void> => {
				const red = await ink(page, "red");
				expect(red.px, `premise: the ink is in ${view}`).toBeGreaterThan(100);
				said[view] = { rows: rowsOf(text, block), ink: Math.round((red.top - (await lettersTop(page))) * 10) / 10 };
			};
			await saw("the open note", opened.blocks[0]!);
			await saw("Reading view", (await call("read", "reading", VIEW)).pictures[0]!);
			await saw("the PDF's page", (await call("read", "print", VIEW)).pictures[0]!);
			console.log("VIEWS", name(text), tied ? "tied" : "loose", JSON.stringify(said), "file", boxIn(files).page.blockBox.height);
			for (const [view, off] of Object.entries(OFF)) expect.soft(Math.abs(said[view]!.ink - said["the open note"]!.ink), `the ink's top against the words in ${view}: ${JSON.stringify(said)}`).toBeLessThanOrEqual(off);
			expect.soft(Object.entries(said).map(([view, s]) => (view === "the PDF's page" ? Math.round(s.rows) : s.rows)), JSON.stringify(said)).toEqual([text.row + 3, text.row + 3, text.row + 3]);
		});
	}, 60_000);
});

describe("the height at which a block needs its next row", () => {
	it("a hundredth over whole rows is what a file rounds away, and the lowest stroke is whole; two hundredths are a row more", async () => {
		const text = OWN[0]!, row = text.letters * text.line, shown: { over: number; rows: number; px: number }[] = [];
		let files: Record<string, string> = {};
		await note(text, {}, async (call) => {
			await call("insert", 6);
			await call("writeInBlock", 0, Array.from({ length: 14 }, (_, i) => [40 + i * 8, 3 * row - 2.5 - (i % 2) * 12]));
			files = await call("files");
		});
		for (const over of [0, 0.01, 0.02]) {
			const { path, page } = boxIn(files);
			page.blockBox = { ...page.blockBox, height: Math.round((3 * row + over) * 100) / 100, locked: true };
			await note(text, { files: { ...files, [path]: JSON.stringify(page) } }, async (_call, opened, shot) => void shown.push({ over, rows: rowsOf(text, opened.blocks[0]!), px: (await ink(shot, "blue")).px }));
		}
		console.log("BORDER", JSON.stringify(shown));
		expect(shown.map((s) => s.rows)).toEqual([3, 3, 4]);
		expect(shown[0]!.px, "premise: the stroke shows").toBeGreaterThan(100);
		expect(shown.map((s) => s.px), "the same px of the stroke in all three").toEqual([shown[0]!.px, shown[0]!.px, shown[0]!.px]);
	}, 120_000);
});
