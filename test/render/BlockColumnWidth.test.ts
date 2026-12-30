import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import css from "../../styles.css?raw";
import type { BlockColumnApi, Look, Mount } from "./blockColumnWidthPage";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";
import { countInk, decodePng } from "./pngInk";

const MINIMAL_CSS = readFileSync(fileURLToPath(new URL("./fixtures/minimal-9.0.2-theme.css", import.meta.url)), "utf8");
const APP_CSS = `*, *::before, *::after { box-sizing: border-box; }
body { margin: 0; background: #fff; --size-4-2: 8px; --size-4-4: 16px; --size-4-6: 24px; --size-4-8: 32px; --size-4-12: 48px;
--file-margins-x: var(--size-4-8); --file-margins-y: var(--size-4-8); --file-margins: var(--file-margins-y) var(--file-margins-x); --scrollbar-width: 12px; --scrollbar-height: 12px; }
.view-content>.markdown-source-view.mod-cm6>.cm-editor>.cm-scroller{padding:var(--file-margins)}
.cm-s-obsidian .HyperMD-table-row{white-space:pre;word-break:normal;overflow-wrap:normal}
.markdown-source-view.mod-cm6 .cm-line.HyperMD-table-row{min-width:max-content}
body.styled-scrollbars ::-webkit-scrollbar { width: var(--scrollbar-width); height: var(--scrollbar-height); background-color: transparent; }`;

const ROW = 24;
const STRIP = ((1 + Math.sqrt(5)) / 2) * ROW;
const TEXT = Array.from({ length: 60 }, (_, i) => `line ${i + 1} of a note to write on`).join("\n");
const PANE = 1201;
const ROW_TEXT = `| ${"a cell of a long table row | ".repeat(12)}`;
const rowsOf = (n: number): string => Array.from({ length: n }, () => ROW_TEXT).join("\n");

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

type Theme = "Minimal" | "default";
type Fn = Exclude<keyof BlockColumnApi, never>;
const call = <K extends Fn>(page: Page, fn: K, ...args: Parameters<BlockColumnApi[K]>): Promise<Awaited<ReturnType<BlockColumnApi[K]>>> =>
	page.evaluate(([f, a]) => (window as unknown as { blockColumn: Record<string, (...x: unknown[]) => unknown> }).blockColumn[f as string]!(...(a as unknown[])), [fn, args] as const) as Promise<Awaited<ReturnType<BlockColumnApi[K]>>>;

async function note(theme: Theme, o: Partial<Mount>, run: (page: Page, opened: Look) => Promise<void>): Promise<void> {
	const context = await browser.newContext({ viewport: { width: Math.max(1300, (o.paneW ?? PANE) + 40), height: 860 }, deviceScaleFactor: 1 });
	try {
		const page = await context.newPage();
		await page.setContent(`<!doctype html><body class="theme-light styled-scrollbars${theme === "Minimal" ? " minimal-theme" : ""}"></body>`);
		await page.addStyleTag({ content: APP_CSS + REAL_OBSIDIAN_CSS + css });
		if (theme === "Minimal") await page.addStyleTag({ content: MINIMAL_CSS });
		await page.addScriptTag({ content: script });
		const opened = await call(page, "mount", { text: TEXT, readable: true, paneW: PANE, ...o });
		expect(opened.k, "premise: the note opens at 100 percent").toBe(1);
		await run(page, opened);
		expect((await call(page, "look")).errors, "page errors").toEqual([]);
	} finally {
		await context.close();
	}
}

const wide = (b: { l: number; r: number }): number => b.r - b.l;
const against = (l: Look): { before: number; past: number } => ({ before: (l.text!.l - l.frame!.l) / l.k, past: (l.frame!.r - l.text!.r) / l.k });

function expectOnColumn(l: Look, what: string, short = 0): void {
	expect(l.frame, `${what}: the block is drawn`).not.toBeNull();
	const seen = JSON.stringify({ k: l.k, frame: l.frame, dom: l.dom, text: l.text, content: l.content, layout: l.layout, style: l.style, box: l.box });
	const { before, past } = against(l);
	expect.soft(Math.abs(past - short), `${what}: the block's right edge is ${past.toFixed(1)} px past the text's: ${seen}`).toBeLessThanOrEqual(1);
	expect.soft(Math.abs(before - (STRIP - short) * l.layout!.zoom), `${what}: the block starts ${before.toFixed(1)} px left of the text, not its strip: ${seen}`).toBeLessThanOrEqual(1);
}

function expectSavedOnColumn(l: Look, what: string): void {
	const text = wide(l.text!) / l.k;
	expect.soft(Math.abs(l.box!.width - (STRIP + text)), `${what}: the saved width is ${l.box!.width}, the strip and the text are ${STRIP + text}`).toBeLessThanOrEqual(1.5);
	expect.soft(Math.abs(l.layout!.zoom - 1), `${what}: drawn at its own size: ${l.layout!.zoom}`).toBeLessThanOrEqual(0.002);
}

describe("Minimal: a new block is as wide as the text", () => {
	it("Readable line length on: its right edge is the text's, it starts its strip left of the text, and that is the width it saves", async () => {
		await note("Minimal", {}, async (page, opened) => {
			expect(wide(opened.text!), "premise: the text is narrower than .cm-content").toBeLessThan(wide(opened.content) - 300);
			const l = await call(page, "insert", 5);
			expectOnColumn(l, "at 100 percent");
			expectSavedOnColumn(l, "at 100 percent");
			expect(l.scrollWidth, "no sideways room").toBeLessThanOrEqual(l.clientWidth);
		});
	});

	it("Readable line length off: the text fills the pane, and so does the block", async () => {
		await note("Minimal", { readable: false }, async (page, opened) => {
			expect(Math.abs(wide(opened.text!) - wide(opened.content)), "premise: the text is as wide as .cm-content").toBeLessThanOrEqual(1);
			const l = await call(page, "insert", 5);
			expectOnColumn(l, "readable off", STRIP - 32);
			expect(l.box!.width).toBeCloseTo(STRIP + (await call(page, "contentWidth")), 6);
		});
	});

	it.each([0.6, 1, 1.5])("put in at zoom %f, then the note at 60, 100 and 150 percent: on the text at each", async (k) => {
		await note("Minimal", {}, async (page) => {
			await call(page, "zoom", k);
			const l = await call(page, "insert", 9);
			expectOnColumn(l, `put in at ${k}`);
			expectSavedOnColumn(l, `put in at ${k}`);
			for (const to of [0.6, 1, 1.5, 1]) expectOnColumn(await call(page, "zoom", to), `put in at ${k}, now at ${to}`);
		});
	});

	it("a zoom step never pulls it off the text: every frame from 100 to 60 percent, back, to 150 and back", async () => {
		await note("Minimal", {}, async (page) => {
			await call(page, "insert", 5);
			for (const to of [0.6, 1, 1.5, 1]) {
				const frames = await call(page, "zoomFrames", to);
				expect(frames.length, "premise: frames with the block in them").toBeGreaterThan(6);
				expect(frames.filter((f) => Math.abs(f.start - STRIP) > 1.5), `to ${to}: the frames where it does not start its strip left of the text`).toEqual([]);
			}
		});
	});

	it("Infinite canvas on: on the text at 100, 60 and 150 percent", async () => {
		await note("Minimal", { infinite: true }, async (page) => {
			expectOnColumn(await call(page, "insert", 5), "at 100 percent");
			for (const to of [0.6, 1.5, 1]) expectOnColumn(await call(page, "zoom", to), `at ${to}`);
		});
	});

	it("cssclasses: wide: as wide as that note's wider text", async () => {
		await note("Minimal", { noteClass: "wide" }, async (page, opened) => {
			expect(wide(opened.text!), "premise: the text is wider than Minimal's own 640").toBeGreaterThan(700);
			const l = await call(page, "insert", 5);
			expectOnColumn(l, "wide");
			expectSavedOnColumn(l, "wide");
		});
	});

	it("an empty note", async () => {
		await note("Minimal", { text: "" }, async (page) => {
			const l = await call(page, "insert", 1);
			expectOnColumn(l, "an empty note");
			expectSavedOnColumn(l, "an empty note");
		});
	});

	it.each([["a table", "[table]", undefined], ["a picture", "[picture]", undefined], ["a picture as wide as the pane", "[picture]", "img-100"]] as const)("below %s", async (_name, piece, noteClass) => {
		await note("Minimal", { text: `One line.\n\n${piece}\n\nAnother line.`, noteClass }, async (page) => {
			const l = await call(page, "insert", 4);
			expectOnColumn(l, "below it");
			expectSavedOnColumn(l, "below it");
		});
	});

	it.each([["a table", "[table]", undefined], ["a picture as wide as the pane", "[picture]", "img-100"]] as const)("a note that is %s alone, no line of text to read: as wide as the text of any note here", async (_name, piece, noteClass) => {
		let text = 0;
		await note("Minimal", { noteClass }, async (_page, opened) => {
			text = wide(opened.text!);
		});
		await note("Minimal", { text: piece, noteClass }, async (page, opened) => {
			expect(opened.text, "premise: no line of text").toBeNull();
			expect(Math.abs((await call(page, "size")).width - text), "the width Insert measures").toBeLessThanOrEqual(1);
			const l = await call(page, "insert", 1);
			const middle = (l.content.l + l.content.r) / 2;
			expect.soft(Math.abs(l.frame!.r - (middle + text / 2)), `its right edge is where the text's would be: ${JSON.stringify(l)}`).toBeLessThanOrEqual(1);
			expect.soft(Math.abs(l.frame!.l - (middle - text / 2 - STRIP)), "and its left edge its strip left of it").toBeLessThanOrEqual(1);
		});
	});

	it("zoomed in to 200 and 300 percent, where the theme's margin beside the text runs out: on the text, and Insert measures the text", async () => {
		await note("Minimal", {}, async (page, opened) => {
			const text = wide(opened.text!);
			await call(page, "insert", 15);
			for (const to of [2, 3, 1]) {
				expectOnColumn(await call(page, "zoom", to), `at ${to}`);
				expect.soft(Math.abs((await call(page, "size")).width - text), `what Insert measures at ${to}`).toBeLessThanOrEqual(1);
			}
		});
	});

	it("long table rows as source at both ends of what is drawn, a line of text between: the text's width, not a row's", async () => {
		await note("Minimal", { text: `${rowsOf(18)}\nA line of text.\n\n${rowsOf(18)}` }, async (page) => {
			const l = await call(page, "insert", 20);
			expectOnColumn(l, "among table rows");
			expectSavedOnColumn(l, "among table rows");
		});
	});

	it("a note of long table rows as source alone: the width the text of any note has here", async () => {
		await note("Minimal", { text: rowsOf(8) }, async (page, opened) => {
			expect(opened.text, "premise: no other line").toBeNull();
			expect(Math.abs((await call(page, "size")).width - 640)).toBeLessThanOrEqual(1);
		});
	});

	it("a narrow pane, where the text is a share of the pane", async () => {
		await note("Minimal", { paneW: 560 }, async (page, opened) => {
			expect(wide(opened.text!), "premise: the text is narrower than Minimal's own 640").toBeLessThan(560);
			const l = await call(page, "insert", 5);
			expectOnColumn(l, "in a narrow pane", STRIP - (l.text!.l - l.pane.l));
			expectSavedOnColumn(l, "in a narrow pane");
		});
	});

	it("the pane, the readable width and the note's own width change while a block is open: it follows the text", async () => {
		await note("Minimal", {}, async (page) => {
			await call(page, "insert", 5);
			expectOnColumn(await call(page, "paneWidth", 900), "a narrower pane");
			expectOnColumn(await call(page, "paneWidth", 1240), "a wider pane");
			const off = await call(page, "readable", false);
			expect(Math.abs(wide(off.text!) - wide(off.content)), "premise: the text fills .cm-content").toBeLessThanOrEqual(1);
			expect.soft(Math.abs(against(off).past), `Readable line length turned off: ${JSON.stringify(off)}`).toBeLessThanOrEqual(1);
			expect.soft(off.style!.maxWidth, "nothing of the column is left on the DOM").toBe("");
			expectOnColumn(await call(page, "readable", true), "Readable line length turned on again");
			const l = await call(page, "noteClass", "wide", true);
			expect(wide(l.text!), "premise: the text is wider now").toBeGreaterThan(700);
			expectOnColumn(l, "the note made wide");
			expectOnColumn(await call(page, "noteClass", "wide", false), "and normal again");
		});
	});
});

describe("Minimal: writing in the block, and saved blocks", () => {
	const across = (x0: number, x1: number, y: number, dy = 0): number[][] => Array.from({ length: 13 }, (_, i) => [x0 + ((x1 - x0) * i) / 12, y + (dy * i) / 12]);
	async function red(page: Page, clip: { x: number; y: number; width: number; height: number }): Promise<{ l: number; r: number; t: number; b: number } | null> {
		const c = countInk(decodePng(await page.screenshot({ clip })), "red");
		return c.n > 0 && "x0" in c ? { l: clip.x + c.x0!, r: clip.x + c.x1! + 1, t: clip.y + c.y0!, b: clip.y + c.y1! + 1 } : null;
	}

	it.each([1, 0.6, 1.5])("the first stroke in a new block lands where the pen is, at zoom %f", async (k) => {
		await note("Minimal", {}, async (page) => {
			await call(page, "zoom", k);
			const l = await call(page, "insert", 9);
			const x0 = Math.round(l.text!.l + 40 * k), x1 = Math.round(l.text!.l + 260 * k), y = Math.round((l.frame!.t + l.frame!.b) / 2);
			const drawn = await call(page, "pen", across(x0, x1, y));
			expect(drawn.strokes, `the stroke is in the block: ${JSON.stringify(l)}`).toBe(1);
			const xs = drawn.screen.map((p) => p[0]!), ys = drawn.screen.map((p) => p[1]!);
			expect.soft(Math.abs(Math.min(...xs) - x0), "its first point").toBeLessThanOrEqual(1.5);
			expect.soft(Math.abs(Math.max(...xs) - x1), "its last point").toBeLessThanOrEqual(1.5);
			expect.soft(Math.max(...ys.map((v) => Math.abs(v - y))), "its height").toBeLessThanOrEqual(1.5);
			const ink = await red(page, { x: x0 - 30, y: y - 12, width: x1 - x0 + 60, height: 24 });
			expect(ink, "painted there").not.toBeNull();
			expect.soft(Math.abs((ink!.l + ink!.r) / 2 - (x0 + x1) / 2), `painted across the pen's way: ${JSON.stringify(ink)}`).toBeLessThanOrEqual(2);
			expectOnColumn(drawn.look, "written in");
		});
	});

	it("from 100 to 60 to 150 to 100 percent: its left edge and its ink keep their place against the text, and the ink its full size", async () => {
		await note("Minimal", {}, async (page) => {
			const l = await call(page, "insert", 5);
			const drawn = await call(page, "pen", across(l.text!.l + 40, l.text!.l + 260, (l.frame!.t + l.frame!.b) / 2));
			expect(drawn.strokes, "premise: the stroke is in the block").toBe(1);
			for (const to of [1, 0.6, 1.5, 1]) {
				const now = await call(page, "zoom", to);
				const ink = await call(page, "ink");
				expect(ink, `at ${to}: the ink is painted`).not.toBeNull();
				const seen = JSON.stringify({ ink, text: now.text, frame: now.frame, layout: now.layout });
				expect.soft(Math.abs(against(now).before - STRIP), `at ${to}: the left edge, its strip left of the text: ${seen}`).toBeLessThanOrEqual(1);
				expect.soft(now.layout!.zoom, `at ${to}: the ink's scale in the note`).toBe(1);
				expect.soft(Math.abs((ink!.l + ink!.r) / 2 / to - now.text!.l / to - 150), `at ${to}: the ink's middle against the text: ${seen}`).toBeLessThanOrEqual(2);
				expect.soft(Math.abs(wide(ink!) / to - 222), `at ${to}: the ink's length: ${seen}`).toBeLessThanOrEqual(5);
			}
		});
	});

	it("it grows down and right as before: past the bottom by rows, past the right edge to the ink, its left edge and its size as they were", async () => {
		await note("Minimal", {}, async (page) => {
			const l = await call(page, "insert", 5);
			const down = (await call(page, "pen", across(l.text!.l + 60, l.text!.l + 90, l.frame!.b - 20, 60))).look;
			expect(down.box!.height, "taller").toBeGreaterThan(l.box!.height);
			expect(down.box!.height % ROW, "by whole rows").toBeCloseTo(0, 6);
			expect(down.box!.width, "no wider").toBe(l.box!.width);
			expectOnColumn(down, "grown down");
			const right = (await call(page, "pen", across(l.text!.r - 60, l.text!.r + 120, l.frame!.t + 60))).look;
			expect(right.box!.width, "wider").toBeGreaterThan(l.box!.width + 100);
			expect(right.box!.madeWidth, "the made width is kept").toBeCloseTo(l.box!.width, 1);
			expect(right.layout!.zoom, "the same size").toBe(1);
			expect(Math.abs(right.frame!.l - l.frame!.l), "the left edge where it was").toBeLessThanOrEqual(0.5);
			expect(Math.abs(right.frame!.r - (right.frame!.l + right.box!.width)), "the frame is the widened box").toBeLessThanOrEqual(1);
			const cap = right.pane.r - right.text!.l;
			expect(right.layout!.cap - right.layout!.left, "it may widen to the pane's right edge, and no further").toBeLessThanOrEqual(cap + 1);
			expect(right.layout!.cap - right.layout!.left).toBeGreaterThan(cap - 20);
		});
	});

	it("the note opened again draws the block the same, and saves the same bytes", async () => {
		await note("Minimal", {}, async (page) => {
			const l = await call(page, "insert", 5);
			const was = (await call(page, "pen", across(l.text!.l + 40, l.text!.l + 300, l.frame!.t + 36))).look;
			const bytes = await call(page, "bytes");
			const now = await call(page, "reopen");
			expect(now.frame, "drawn").not.toBeNull();
			for (const side of ["l", "r", "t", "b"] as const) expect.soft(Math.abs(now.frame![side] - was.frame![side]), `the frame's ${side}`).toBeLessThanOrEqual(0.5);
			expect(now.layout!.zoom).toBe(was.layout!.zoom);
			expect(await call(page, "bytes")).toBe(bytes);
			expectOnColumn(now, "opened again");
		});
	});

	it("a block saved narrower than the text keeps its size and its bytes, its frame out to the text's right edge", async () => {
		let bytes = "";
		await note("Minimal", { paneW: 560 }, async (page) => {
			const l = await call(page, "insert", 5);
			await call(page, "pen", across(l.text!.l + 20, l.text!.l + 200, l.frame!.t + 36));
			bytes = await call(page, "bytes");
		});
		await note("Minimal", { saved: { bytes, from: 0 } }, async (page, opened) => {
			expect(opened.box!.width, "premise: narrower than this note's text").toBeLessThan(wide(opened.text!) - 50);
			expect(opened.layout!.zoom, "its own size").toBe(1);
			expectOnColumn(opened, "opened in a wide pane");
			expect(await call(page, "bytes")).toBe(bytes);
			await call(page, "paneWidth", 700);
			await call(page, "paneWidth", PANE);
			expect(await call(page, "bytes"), "a pane change writes nothing").toBe(bytes);
		});
	});

	it("a block saved wider than the text (made with Readable line length off) fits the text as in the default theme, and keeps its bytes", async () => {
		for (const theme of ["default", "Minimal"] as const) {
			let bytes = "";
			await note(theme, { readable: false }, async (page) => {
				const l = await call(page, "insert", 5);
				await call(page, "pen", across(l.text!.l + 20, l.text!.l + 200, l.frame!.t + 36));
				bytes = await call(page, "bytes");
			});
			await note(theme, { saved: { bytes, from: 0 } }, async (page, opened) => {
				const text = wide(opened.text!), made = opened.box!.width - opened.box!.strip!;
				expect(made, `${theme}: premise: made wider than this note's text`).toBeGreaterThan(text + 300);
				expect(opened.layout!.zoom, `${theme}: scaled to the text`).toBeCloseTo(text / made, 2);
				expectOnColumn(opened, theme);
				expect(await call(page, "bytes"), theme).toBe(bytes);
			});
		}
	});
});

describe("a block at rest asks for no measure", () => {
	it.each([
		["default", "a wide pane (control)", { paneW: 1401 }, 16],
		["default", "Readable line length off", { paneW: 1401, readable: false }, 16],
		["default", "a pane narrower than the readable width", { paneW: 620 }, 16],
		["default", "a phone's width", { paneW: 390 }, 16],
		["default", "Readable line length off, 20 px text", { paneW: 1033, readable: false }, 20],
		["Minimal", "a wide pane (control)", { paneW: 1401 }, 16],
		["Minimal", "Readable line length off", { paneW: 1401, readable: false }, 16],
		["Minimal", "a narrow pane", { paneW: 560 }, 16],
	] as const)("%s theme, %s", async (theme, _name, o, font) => {
		await note(theme, o, async (page) => {
			if (font !== 16) await call(page, "fontSize", font);
			const l = await call(page, "insert", 5);
			expect(l.frame, "premise: the block is drawn").not.toBeNull();
			const seen = await call(page, "atRest", 2000);
			expect(seen.frames, "premise: frames went by").toBeGreaterThan(30);
			expect(seen.writes, `its DOM is written with nothing done: ${JSON.stringify(seen)}`).toBe(0);
			expect(seen.measures, `measures asked with nothing done: ${JSON.stringify(seen)}`).toBeLessThanOrEqual(2);
		});
	});
});

describe("a block through a zoom out and back, Infinite canvas off: one size, on every frame and once the page has stopped", () => {
	const ways = [["fingers", 10], ["wheel", 3], ["buttons", 2], ["fit", 2]] as const;
	const cells = (["default", "Minimal"] as const).flatMap((theme) => ways.flatMap(([way, rounds]) => [true, false].map((widened) => [theme, way, widened ? "widened by ink" : "as made", widened, rounds] as const)));
	it.each(cells)("%s theme, %s, a block %s", { timeout: 240_000 }, async (theme, way, _name, widened, rounds) => {
		await note(theme, { paneW: 1401, text: Array.from({ length: 160 }, (_, i) => `line ${i + 1} of a note to write on`).join("\n") }, async (page) => {
			const l = await call(page, "insert", 5);
			const y = Math.round((l.frame!.t + l.frame!.b) / 2);
			const to = widened ? l.text!.r + 150 : l.text!.r - 200;
			await call(page, "pen", Array.from({ length: 13 }, (_, i) => [l.text!.r - 300 + ((to - l.text!.r + 300) * i) / 12, y]));
			if (way === "fit") await call(page, "farInk");
			const was = await call(page, "settled");
			if (widened) expect(was.box!.width, "premise: widened").toBeGreaterThan(l.box!.width + 100);
			const bytes = await call(page, "bytes");
			const start = (was.text!.l - was.dom!.l) / was.k;
			let slid = 0;
			for (let i = 0; i < rounds; i++) {
				const x = was.text!.l + 100 - 40 * (i % 4);
				const out = [...(way === "fingers" ? (await call(page, "zoomByHand", way, 0.75, x, y)).frames : []), ...(await call(page, "zoomByHand", way, 0.4, x, y)).frames];
				expect(Math.min(...out.map((f) => f.k)), "premise: zoomed out").toBeLessThan(0.95);
				const back = await call(page, "zoomByHand", way, 1, x, y);
				expect(back.look.k, "premise: back at 100 percent").toBeCloseTo(1, 3);
				expect(back.look.layout, "premise: the block is still drawn").not.toBeNull();
				const home = back.frames.filter((f) => Math.abs(f.k - 1) < 1e-3).map((f) => f.text - back.look.text!.l + back.look.pane.l);
				slid = Math.max(slid, ...home.map(Math.abs));
				const off = [...out, ...back.frames].filter((f) => Math.abs(f.width - was.layout!.width) > 1 || Math.abs(f.scale / was.layout!.zoom - 1) > 0.002 || Math.abs(f.before - start) > 1.5);
				expect.soft(off.length, `round ${i + 1}: frames with the block at another size or place than ${was.layout!.width.toFixed(1)} at ${was.layout!.zoom.toFixed(4)}, ${start.toFixed(1)} left of the text; first ${JSON.stringify(off[0])}, last ${JSON.stringify(off[off.length - 1])}`).toBe(0);
				expect.soft(Math.abs(back.look.layout!.width - was.layout!.width), `round ${i + 1}: its width once the page has stopped`).toBeLessThanOrEqual(1);
				expect.soft(back.look.layout!.height, `round ${i + 1}: its height`).toBe(was.layout!.height);
			}
			if (way === "fingers") expect(slid, "premise: the page slid home at 100 percent after the lift").toBeGreaterThan(100);
			const rest = await call(page, "atRest", 1000);
			expect(rest.writes, "written at rest").toBe(0);
			expect(rest.measures, "measures at rest").toBeLessThanOrEqual(2);
			expect(await call(page, "bytes"), "a zoom writes nothing").toBe(bytes);
		});
	});
});

describe("a saved block stands at its height as the note opens, so the text under it does not move", () => {
	const box = (rows: number, text: number, made?: number) => ({ width: STRIP + text, height: rows * ROW, strip: STRIP, ...(made === undefined ? {} : { madeWidth: STRIP + made }) });
	const cases: [string, ReturnType<typeof box>, Partial<Mount>][] = [
		["ten rows, as made (control)", box(10, 640), {}],
		["four rows, widened by ink to 900", box(4, 900, 640), {}],
		["ten rows, widened by ink to 900", box(10, 900, 640), {}],
		["ten rows, widened, Infinite canvas on", box(10, 900, 640), { infinite: true }],
		["ten rows, widened past the pane's right edge", box(10, 1500, 640), {}],
		["ten rows, widened, a pane narrower than the block", box(10, 900, 640), { paneW: 760 }],
		["ten rows, Readable line length off, no room for the strip", box(10, 1300, 1125), { readable: false }],
		["ten rows, a phone's width", box(10, 640), { paneW: 390 }],
	];
	it.each((["default", "Minimal"] as const).flatMap((theme) => cases.map((c) => [theme, ...c] as const)))("%s theme: %s", async (theme, _name, saved, o) => {
		let bytes = "";
		await note(theme, {}, async (page) => {
			bytes = await call(page, "bytesOf", saved);
		});
		await note(theme, { paneW: 1401, ...o, saved: { bytes, from: 0 } }, async (page, opened) => {
			expect(opened.box, "premise: the saved box").toMatchObject({ height: saved.height });
			const { first, now } = await call(page, "heights");
			expect(now, "premise: the block is drawn").toBeGreaterThan(0);
			expect(first, `rows it moves the text by: ${((now - (first ?? 0)) / ROW).toFixed(1)}; ${JSON.stringify(opened.layout)}`).toBeCloseTo(now, 1);
		});
	});
});

describe("the default theme is as it was", () => {
	it.each([[true, 1, false], [true, 0.6, false], [true, 1.5, false], [false, 1, false], [true, 1, true], [true, 0.6, true]] as const)("Readable line length %s, zoom %f, Infinite canvas %s: the size is .cm-content's to the pixel, the DOM is styled as before", async (readable, k, infinite) => {
		await note("default", { readable, infinite }, async (page) => {
			await call(page, "zoom", k);
			expect((await call(page, "size")).width, "what Insert measures").toBe(await call(page, "contentWidth"));
			const l = await call(page, "insert", 5);
			expect([l.style!.maxWidth, l.style!.cls]).toEqual(["", "handwriting-block"]);
			expect(Number(/^calc\(100% \+ ([\d.]+)px\)$/.exec(l.style!.width)?.[1]), l.style!.width).toBeCloseTo(l.layout!.width - (await call(page, "contentWidth")), 0);
			expect(Number(/^-([\d.]+)px$/.exec(l.style!.left)?.[1]), l.style!.left).toBeCloseTo(l.layout!.left, 2);
			expectOnColumn(l, "the default theme", readable ? 0 : STRIP - 32);
			expect(l.box!.width).toBeCloseTo(STRIP + (await call(page, "contentWidth")), 6);
		});
	});

	it.each([true, false])("a note that opens with long table rows as source, Readable line length %s: .cm-content's width, never a row's", async (readable) => {
		await note("default", { readable, text: `${rowsOf(4)}\n\nA line of text.\n\nAnother.` }, async (page) => {
			const content = await call(page, "contentWidth");
			expect((await call(page, "size")).width, "what Insert measures").toBe(content);
			const l = await call(page, "insert", 5);
			expect(l.box!.width).toBeCloseTo(STRIP + content, 6);
			expect(l.style!.maxWidth).toBe("");
			expectOnColumn(l, "under table rows", readable ? 0 : STRIP - 32);
		});
	});

	it("Infinite canvas on, ink in the note, then larger text: the held column is wider than a line may be, and the block keeps to the column", async () => {
		await note("default", { infinite: true }, async (page, opened) => {
			const y = (opened.text!.t + opened.text!.b) / 2 + 3 * ROW;
			await call(page, "pen", Array.from({ length: 9 }, (_, i) => [opened.text!.l + 30 + i * 12, y]));
			const made = await call(page, "insert", 9);
			const { line, fontZoom, look: l } = await call(page, "fontSize", 20);
			const content = await call(page, "contentWidth");
			const seen = JSON.stringify({ line, content, fontZoom, layout: l.layout, style: l.style, box: l.box });
			expect(fontZoom, `premise: the note's text is 1.25 times as large: ${seen}`).toBeCloseTo(1.25, 6);
			expect(content, `premise: the column is held wider than a line: ${seen}`).toBeGreaterThan(line + 100);
			expect(l.layout!.zoom, `the block grows with the note's text: ${seen}`).toBeCloseTo(1.25, 3);
			expect(l.box, "its saved box stays").toEqual(made.box);
			expect(l.style!.maxWidth).toBe("");
			expect((await call(page, "size")).width, "what Insert measures").toBeCloseTo(content / 1.25, 6);
		});
	});

	it("a note that is a table alone, no line of text: .cm-content's width, as before", async () => {
		await note("default", { text: "[table]" }, async (page, opened) => {
			expect(opened.text, "premise: no line of text").toBeNull();
			expect((await call(page, "size")).width).toBe(await call(page, "contentWidth"));
			expect((await call(page, "insert", 1)).style!.maxWidth).toBe("");
		});
	});
});
