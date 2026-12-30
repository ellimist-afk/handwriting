import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium, type Browser, type Page } from "playwright";
import css from "../../styles.css?raw";
import type { Place, SizeApi, SizeCase } from "./blockReadingSizePage";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";
import { countInk, decodePng, type Ink } from "./pngInk";

const here = (name: string): string => fileURLToPath(new URL(name, import.meta.url));
const MINIMAL_CSS = readFileSync(here("./fixtures/minimal-9.0.2-theme.css"), "utf8");
const APP_CSS = `
*, *::before, *::after { box-sizing: border-box; }
body { margin: 0; background: #fff; color: #333; --size-4-2: 8px; --size-4-4: 16px; --size-4-6: 24px; --size-4-8: 32px; --size-4-12: 48px;
	--file-margins-x: var(--size-4-8); --file-margins-y: var(--size-4-8); --file-margins: var(--file-margins-y) var(--file-margins-x); }
p { margin-block-start: 1rem; margin-block-end: 1rem; }
.markdown-reading-view { display: flex; flex-direction: column; }
.markdown-preview-view { font-size: var(--font-preferred-size); font-family: var(--font-text); line-height: var(--line-height-normal); width: 100%; height: 100%;
	padding: var(--file-margins); position: relative; overflow-y: auto; overflow-wrap: break-word; scrollbar-gutter: stable; }
.markdown-preview-view.is-readable-line-width .markdown-preview-sizer { max-width: var(--file-line-width); margin-left: auto; margin-right: auto; }
.workspace-leaf-content img:not([width]) { max-width: 100%; }
.markdown-preview-view img, .markdown-rendered img { max-width: 100%; }
.markdown-source-view.mod-cm6 { height: 100%; display: flex; flex-direction: column; font-size: var(--font-preferred-size); }
.markdown-source-view.mod-cm6 .cm-line { position: relative; padding: 0; }
.view-content > .markdown-source-view.mod-cm6 > .cm-editor > .cm-scroller { padding: var(--file-margins); }
`;
const UNSEEN_WORDS = "p, td, .cm-line { color: transparent !important; }";

type Theme = "Obsidian's own theme" | "Minimal";
const THEMES: Theme[] = ["Obsidian's own theme", "Minimal"];
const errors: string[] = [];
let browser: Browser;
const pages = new Map<Theme, Page>();

beforeAll(async () => {
	const out = await build({
		entryPoints: [here("./blockReadingSizePage.ts")], bundle: true, write: false, format: "iife", platform: "browser", target: "es2022",
		alias: { obsidian: here("../blocks/blockEmbedMountObsidian.ts") },
	});
	browser = await chromium.launch({ headless: true });
	for (const theme of THEMES) {
		const page = await browser.newPage({ viewport: { width: 4700, height: 920 } });
		page.on("pageerror", (e) => errors.push(e.message));
		await page.setContent(`<!doctype html><body class="theme-light${theme === "Minimal" ? " minimal-theme" : ""}"></body>`);
		await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS + APP_CSS + (theme === "Minimal" ? MINIMAL_CSS : "") + UNSEEN_WORDS });
		await page.addScriptTag({ content: out.outputFiles[0]!.text });
		pages.set(theme, page);
	}
});
afterAll(async () => {
	await browser?.close();
});

type Name = keyof SizeApi;
const call = <K extends Name>(theme: Theme, name: K, ...args: Parameters<SizeApi[K]>): Promise<Awaited<ReturnType<SizeApi[K]>>> =>
	pages.get(theme)!.evaluate(([n, a]) => ((window as unknown as { blockSize: Record<string, (...x: unknown[]) => unknown> }).blockSize[n as string]!)(...(a as unknown[])), [name, args] as const) as Promise<Awaited<ReturnType<SizeApi[K]>>>;

async function ink(theme: Theme, at: Place, color: Ink): Promise<{ left: number; top: number; width: number; height: number; mid: number } | null> {
	const got = countInk(decodePng(await pages.get(theme)!.screenshot({ clip: at.pane })), color);
	if (!got.n) return null;
	const { x0, y0, x1, y1 } = got as { x0: number; y0: number; x1: number; y1: number };
	return { left: at.pane.x + x0 - at.text.left, top: at.pane.y + y0, width: x1 - x0 + 1, height: y1 - y0 + 1, mid: at.pane.y + (y0 + y1 + 1) / 2 };
}

const near = (got: number, want: number, by: number, what: string): void => expect(Math.abs(got - want), `${what}: ${got.toFixed(2)}, not ${want.toFixed(2)}`).toBeLessThanOrEqual(by);

async function check(theme: Theme, o: SizeCase, cut = false, up = 0): Promise<number[]> {
	const { editor, reading } = await call(theme, "look"), box = await call(theme, "box"), text = o.font / o.ref, zooms: number[] = [];
	const from = { x: 60, y: 24 }, to = { x: box.width - 20, y: box.height - 12 };
	const thick = 5;
	for (const [k, at] of reading.entries()) {
		const red = await ink(theme, at, "red"), { zoom, left, height } = await call(theme, "frame", k);
		expect(red, "the block's ink is on the screen").not.toBeNull();
		if (!cut) near(red!.width, (to.x - from.x + thick) * zoom, 1 + 1.5 * zoom, `view ${k}: the ink's width`);
		near(red!.left, (from.x - thick / 2) * zoom - left, 1 + 1.5 * zoom, `view ${k}: the ink's left against the text`);
		if (!cut) near(red!.height, (to.y - from.y + thick) * zoom, 1 + 1.5 * zoom, `view ${k}: the ink's height`);
		near(red!.top - at.block, (from.y - thick / 2) * zoom, 1 + 1.5 * zoom, `view ${k}: the ink's top in the block`);
		if (o.over !== "table") near(at.words - at.block, height, 1, `view ${k}: the block's height, down to the words under it`);
		const onText = Math.abs(editor.from + left - editor.text.left) <= 1.5 && editor.wide >= left + editor.text.width - 1.5;
		if (k === 0 && (onText || !(theme === "Minimal" && o.readable))) {
			const drawn = await ink(theme, editor, "red");
			expect(drawn, "premise: the editor draws the block").not.toBeNull();
			near(red!.left, drawn!.left, 2.5, "the ink's left, beside the editor's");
			near(red!.width, drawn!.width, 2.5, "the ink's width, beside the editor's");
			near(red!.height, drawn!.height, 2.5, "the ink's height, beside the editor's");
			if (o.over !== "table") near(at.words - at.block, editor.words - editor.block, 1, "the block's height, beside the editor's");
		}
		const green = await ink(theme, at, "green"), blue = await ink(theme, at, "blue");
		expect([green !== null, blue !== null], "the note's ink over the block and under it").toEqual([true, true]);
		near(green!.mid - at.block, 8 * text, 1.5, `view ${k}: the ink over the block, from the block's top`);
		near(blue!.mid - at.words, 0.75 * o.font + up, 1.5, `view ${k}: the ink under the block, from its words`);
		near(blue!.left, 10 * text, 3 * text, `view ${k}: the ink under the block, from the text's left`);
		if (!o.infinite) expect(at.sideways, `view ${k}: nothing to scroll sideways`).toBeLessThanOrEqual(0);
		zooms.push(zoom);
	}
	expect(errors).toEqual([]);
	return zooms;
}

async function opened(theme: Theme, o: SizeCase, then?: (change: (how: "change" | "away" | "hidden", to: Partial<SizeCase>, up?: number) => Promise<number[]>) => Promise<void>): Promise<number[]> {
	await call(theme, "mount", o);
	const zooms = await check(theme, o);
	let now = o;
	await then?.(async (how, to, up) => {
		now = { ...now, ...to };
		await call(theme, how, to);
		return check(theme, now, false, up);
	});
	await call(theme, "end");
	return zooms;
}

const column = (theme: Theme, readable: boolean, pane: number): number => (!readable ? pane - 15 - 64 : theme === "Minimal" ? 640 : 700);
const widened = (text: number, past: number, zoom: number): SizeCase["box"] => ({ width: (text + past) / zoom + 24.27, height: 240, madeWidth: text / zoom + 24.27, strip: 24.27 });

const HIS: SizeCase["box"] = { width: 1108.27, height: 330, strip: 24.27 };

describe("the note it was seen in: text size 12, its ink kept against 10, a pane 1512 px wide", () => {
	it("Minimal: a block made beside the text column is drawn 1.2 times its note units", async () => {
		const zooms = await opened("Minimal", { panes: [1512], readable: true, font: 12, ref: 10, box: 640 });
		near(zooms[0]!, 1.2, 1e-6, "premise: the editor's zoom");
	});

	it.each(THEMES)("%s: the saved block, 1108.27 wide, Readable line length off: 1330 px wide as in the editor", async (theme) => {
		const zooms = await opened(theme, { panes: [1512], readable: false, font: 12, ref: 10, box: HIS });
		near(zooms[0]! * 1108.27, 1329.9, 0.1, "premise: the editor's width");
	});

	it.each(THEMES)("%s: the saved block beside a text column narrower than it was made for: fitted to the column, as in the editor", async (theme) => {
		const zooms = await opened(theme, { panes: [1512], readable: true, font: 12, ref: 10, box: HIS });
		near(zooms[0]!, column(theme, true, 1512) / 1084, 1e-6, "premise: the editor's zoom");
	});
});

describe("the app started again, no editor of the note on the screen: how tall it takes a block to be, by free ink under it", () => {
	const started = async (theme: Theme, o: Partial<SizeCase>, then: Partial<SizeCase>): Promise<{ words: number | null; made: number }> => {
		await call(theme, "mount", { panes: [1512], readable: true, font: 12, ref: 10, box: { width: 1108.27, height: 75, strip: 24.27 }, low: true, ...o });
		const { at, made } = await call(theme, "startedAgain", then), blue = await ink(theme, at, "blue");
		await call(theme, "end");
		expect(errors).toEqual([]);
		return { words: blue && blue.mid - at.words, made };
	};
	it.each<[string, Theme, Partial<SizeCase>, Partial<SizeCase>, number]>([
		["Minimal, a block made in its column", "Minimal", { box: 640 }, { panes: [700] }, 0],
		["Obsidian's own theme", "Obsidian's own theme", {}, { panes: [700] }, 0],
	])("%s", async (_, theme, o, then, made) => {
		const got = await started(theme, o, then);
		near(got.words ?? NaN, 0.75 * 12, 1.5, "the ink under the block, from its words");
		expect(got.made, "editors made to ask the theme").toBe(made);
	});

	it.each<[string, Partial<SizeCase>, Partial<SizeCase>, number]>([
		["in Reading view", {}, { panes: [700] }, 0],
		["in an embed", {}, { panes: [700], inside: "markdown-embed" }, 0],
		["other ink on the block's fifth row", { mark: [70, 67] }, { panes: [700] }, 0],
		["other ink on the block, right of the theme's column", { mark: [700, 52] }, { panes: [700] }, 0],
		["Readable line length switched off since, as in the editor now", {}, { panes: [700], readable: false }, 0],
	])("Minimal, a block wider than the text, %s: as tall as beside the whole pane", async (_, o, then, made) => {
		const got = await started("Minimal", o, then);
		near(got.words ?? NaN, 0.75 * 12 - 36, 1.5, "the ink under the block, from its words");
		expect(got.made, "editors made to ask the theme").toBe(made);
	});
});

describe.each(THEMES)("%s", (theme) => {
	describe.each([true, false])("Readable line length %s", (readable) => {
		it.each([10, 12, 16])("text size %i against 10: a new block, one widened to the right, and one wider than the pane", async (font) => {
			const pane = 1200, text = column(theme, readable, pane), zoom = font / 10, room = readable ? 120 : 20;
			const one = await opened(theme, { panes: [pane], readable, font, ref: 10, box: text });
			near(one[0]!, zoom, 1e-3, "premise: a new block draws at the note's text size");
			const two = await opened(theme, { panes: [pane], readable, font, ref: 10, box: widened(text, room, zoom) });
			near(two[0]!, zoom, 1e-3, "premise: a widened block with room does too");
			const three = await opened(theme, { panes: [pane], readable, font, ref: 10, box: widened(text, 900, zoom) });
			expect(three[0]!, "premise: a block past the pane is scaled to it").toBeLessThan(zoom * 0.95);
		});

		it("text size 16 against 10, a block made at 12 beside the same column: fitted to the column, and the ink written under it since is on its words", async () => {
			const text = column(theme, readable, 1200);
			const zooms = await opened(theme, { panes: [1200], readable, font: 16, ref: 10, box: { width: text / 1.2 + 24.27, height: 330, strip: 24.27 } });
			near(zooms[0]!, 1.2, 1e-3, "premise: the editor's zoom");
		});

		it("the pane is dragged narrow and wide again, and the text size and Readable line length change, while the note is open", async () => {
			const text = column(theme, readable, 1200);
			await opened(theme, { panes: [1200], readable, font: 12, ref: 10, box: widened(text, readable ? 60 : 20, 1.2) }, async (change) => {
				const narrow = await change("change", { panes: [520] });
				expect(narrow[0]!, "premise: scaled in the narrow pane").toBeLessThan(0.9);
				near((await change("change", { panes: [1200] }))[0]!, 1.2, 1e-3, "premise: back at its size");
				expect((await change("change", { font: 16 }, theme === "Minimal" && readable ? 96 : 0))[0]!, "premise: the text column holds it").toBeLessThan(1.6);
				await change("change", { font: 10 });
				await change("change", { readable: !readable }, theme === "Minimal" && !readable ? 75 : 0);
				await change("change", { readable });
			});
		});
	});

	it("the pane alone gets narrower, the text column does not: a widened block is scaled to the pane, and back", async () => {
		const text = column(theme, true, 1200);
		await opened(theme, { panes: [1200], readable: true, font: 12, ref: 10, box: widened(text, 150, 1.2) }, async (change) => {
			const width = async (): Promise<number> => (await call(theme, "look")).reading[0]!.text.width, was = await width();
			expect((await change("change", { panes: [880] }))[0]!, "premise: scaled to the pane").toBeLessThan(1.15);
			expect(await width(), "premise: the text column is as it was").toBe(was);
			near((await change("change", { panes: [1200] }))[0]!, 1.2, 1e-3, "premise: back at its size");
		});
	});

	it("the block's section leaves the page, or the view is hidden, while the pane and the text size change: right when it is back", async () => {
		await opened(theme, { panes: [1200], readable: true, font: 12, ref: 10, box: 640 }, async (change) => {
			await change("away", { panes: [560], font: 16 });
			await change("hidden", { panes: [1200], font: 10 });
			await change("away", { font: 12 });
		});
	});

	it("two open views of the note, one narrow and one wide: each has its own size", async () => {
		const zooms = await opened(theme, { panes: [1200, 480], readable: true, font: 12, ref: 10, box: 640 });
		expect(zooms[0]! - zooms[1]!, "premise: they differ").toBeGreaterThan(0.2);
	});

	it("Infinite canvas on: a block past the pane keeps its size, and the view scrolls to it", async () => {
		const o: SizeCase = { panes: [900], readable: true, font: 12, ref: 10, box: widened(640, 500, 1.2), infinite: true };
		await call(theme, "mount", o);
		const [zoom] = await check(theme, o, true);
		const { reading } = await call(theme, "look");
		await call(theme, "end");
		near(zoom!, 1.2, 1e-6, "premise: the editor's zoom");
		expect(reading[0]!.sideways).toBeGreaterThan(200);
	});

	it("over a table, whose section the theme may set further left: the block stands against the text", async () => {
		await opened(theme, { panes: [1200], readable: true, font: 12, ref: 10, box: 640, over: "table" });
	});

	it.each(["popover hover-popover", "markdown-embed"])("in a %s the picture is fitted to the width there, as before", async (inside) => {
		const o: SizeCase = { panes: [600], readable: true, font: 12, ref: 10, box: HIS, inside };
		await call(theme, "mount", o);
		const { reading } = await call(theme, "look"), got = await ink(theme, reading[0]!, "red");
		await call(theme, "end");
		const fitted = reading[0]!.text.width / 1108.27;
		near(got!.width, (1108.27 - 80 + 5) * fitted, 2.5, "the ink's width");
		near(got!.left, (60 - 2.5) * fitted, 2.5, "the ink's left");
	});
});

it("Minimal in dark mode: the block's picture is not dimmed in Reading view, a hover or an embed, as the note's other pictures are", async () => {
	const page = pages.get("Minimal")!;
	const dark = (on: boolean): Promise<void> => page.evaluate((d) => {
		document.body.classList.toggle("theme-dark", d);
		document.body.classList.toggle("theme-light", !d);
	}, on);
	await dark(true);
	const seen: unknown[] = [];
	for (const inside of [undefined, "popover hover-popover", "markdown-embed"]) {
		await call("Minimal", "mount", { panes: [600], readable: true, font: 12, ref: 10, box: HIS, inside });
		seen.push(await page.evaluate(() => {
			const view = document.querySelector(".markdown-preview-view")!, block = view.querySelector(".handwriting-block-picture img")!;
			const other = view.appendChild(document.createElement("img"));
			return { block: getComputedStyle(block).opacity, other: getComputedStyle(other).opacity, hovered: block.matches(":hover") };
		}));
	}
	await call("Minimal", "end");
	await dark(false);
	const want = { block: "1", other: "0.7", hovered: false };
	expect(seen).toEqual([want, want, want]);
	expect(errors).toEqual([]);
});

it.each<[string, string | undefined]>([
	["Reading view", undefined],
	["a hover", "popover hover-popover"],
	["an embed", "markdown-embed"],
	["a Canvas card", "canvas-node-content"],
])("a click in the middle of the block opens no picture in %s, a click on a picture of the note does", async (_, inside) => {
	const page = pages.get("Obsidian's own theme")!;
	await call("Obsidian's own theme", "mount", { panes: [600], readable: true, font: 12, ref: 10, box: HIS, inside });
	const at = await page.evaluate(() => {
		const view = document.querySelector<HTMLElement>(".markdown-preview-view")!, block = view.querySelector(".handwriting-block-picture img")!;
		const other = view.insertBefore(document.createElement("img"), view.firstChild);
		other.style.cssText = "display:block;width:40px;height:40px";
		const opened: string[] = [];
		view.addEventListener("click", (e) => {
			const img = (e.target as Element).closest("img");
			if (img) opened.push(img === block ? "the block" : "the note's picture");
		});
		(window as unknown as { opened: string[] }).opened = opened;
		return [block, other].map((el) => {
			const r = el.getBoundingClientRect();
			return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
		});
	});
	for (const { x, y } of at) await page.mouse.click(x, y);
	const opened = await page.evaluate(() => (window as unknown as { opened: string[] }).opened);
	await page.mouse.move(0, 0);
	await call("Obsidian's own theme", "end");
	expect(opened).toEqual(["the note's picture"]);
	expect(errors).toEqual([]);
});
