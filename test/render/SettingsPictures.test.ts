// Paper background as four tiles and Toolbar placement as nine spots, on both painters, light and dark, at 320, 560, 700 and 1000 px: on the right, out of the row's left third.
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser, Page } from "playwright";
import rawStyles from "../../styles.css?raw";
import { BOX_SIZING_RESET, launch } from "./harness";
import type { PictureLook } from "./settingsPicturesPage";

declare const process: { env: Record<string, string | undefined> };

const EDGE = 0.5;
const PAINTERS = [["the 1.12 painter", "p112"], ["the 1.13 renderer", "p113"]] as const;
const PAPER = [["none", "None"], ["lines", "Lines"], ["grid", "Grid"], ["dots", "Dots"]];
const SPOTS = [
	["top-left", "Top left"], ["top-center", "Top middle"], ["top-right", "Top right"],
	["middle-left", "Middle left"], ["middle-center", "Middle center"], ["middle-right", "Middle right"],
	["bottom-left", "Bottom left"], ["bottom-center", "Bottom middle"], ["bottom-right", "Bottom right"],
];
const STORED = { paperStyle: "grid", toolbarCorner: "top-right" };

// Obsidian 1.15.1's own rules for a settings row and a button, from its app.css, with the tokens they read.
const hostCss = (dark: boolean): string => `:root { --font-ui-small: 13px; --size-4-2: 8px; --size-4-3: 12px; --size-4-4: 16px; --input-height: 30px;
	--background-primary: ${dark ? "#1e1e1e" : "#ffffff"}; --background-secondary: ${dark ? "#262626" : "#f6f6f6"};
	--background-modifier-border: ${dark ? "#363636" : "#e0e0e0"}; --interactive-normal: ${dark ? "#363636" : "#ffffff"};
	--interactive-accent: ${dark ? "#8a5cf5" : "#7c3aed"}; --text-normal: ${dark ? "#dadada" : "#222222"};
	--text-muted: ${dark ? "#b3b3b3" : "#5c5c5c"}; --text-faint: ${dark ? "#666666" : "#ababab"}; }
body { margin: 0; padding: 12px; font-family: Arial, sans-serif; font-size: 16px; background: var(--background-primary); color: var(--text-normal); }
.painter { margin-bottom: 24px; }
.setting-item{position:relative;display:flex;align-items:center;row-gap:var(--size-4-3);padding:var(--size-4-4) 0;border-top:1px solid var(--background-modifier-border)}
.setting-item-info{flex:1 1 auto;min-width:0;margin-inline-end:var(--size-4-4)}
.setting-item-name{font-size:15px;line-height:1.3}
.setting-item-description{font-size:var(--font-ui-small);color:var(--text-muted);padding-top:4px}
.setting-item-control{flex:1 1 auto;display:flex;align-items:center;justify-content:flex-end;gap:var(--size-4-2)}
.setting-item-heading{border:none;font-weight:600}
button:not(.clickable-icon){display:inline-flex;align-items:center;justify-content:center;height:var(--input-height);padding:4px 12px;
	font-size:var(--font-ui-small);border:0;border-radius:4px;background-color:var(--interactive-normal);box-shadow:0 1px 2px rgba(0,0,0,.2);cursor:var(--cursor)}`;

let browser: Browser;
let bundle = "";

beforeAll(async () => {
	browser = await launch();
	const out = await build({
		entryPoints: [fileURLToPath(new URL("./settingsPicturesPage.ts", import.meta.url))],
		bundle: true,
		write: false,
		format: "iife",
		platform: "browser",
		target: "es2022",
		alias: { obsidian: fileURLToPath(new URL("./settingsLabelsObsidian.ts", import.meta.url)) },
	});
	bundle = out.outputFiles[0]!.text;
}, 60_000);

afterAll(async () => {
	await browser?.close();
});

async function open(column: number, dark: boolean): Promise<Page> {
	const page = await browser.newPage({ viewport: { width: column < 400 ? column + 24 : 1100, height: 1400 } });
	await page.setContent("<!doctype html><meta charset=utf-8><title>settings pictures</title>");
	await page.addStyleTag({ content: BOX_SIZING_RESET });
	await page.addStyleTag({ content: hostCss(dark) });
	await page.addStyleTag({ content: rawStyles });
	await page.addScriptTag({ content: bundle });
	await page.evaluate(({ column, stored }) => window.__pictures.build(column, stored), { column, stored: STORED });
	return page;
}

const read = (page: Page, id: string, kind: string): Promise<PictureLook> =>
	page.evaluate(({ id, kind }) => window.__pictures.look(id, kind), { id, kind });

/** Presses each key on the picture's tabbable button: what it saved, where focus landed and which button is checked. */
async function pressAll(page: Page, id: string, steps: [kind: string, key: string, press: string, expected: string, saved: boolean][]): Promise<void> {
	for (const [kind, key, press, expected, saved] of steps) {
		expect((await read(page, id, kind)).choices.length, `${kind} buttons`).toBeGreaterThan(0);
		await page.locator(`#${id} .handwriting-picture-${kind} [tabindex="0"]`).focus();
		const before = (await page.evaluate(() => window.__pictures.saves())).length;
		await page.keyboard.press(press);
		const saves = (await page.evaluate(() => window.__pictures.saves())).slice(before);
		expect(saves, `${kind} ${press}`).toEqual(saved ? [[key, expected]] : []);
		const focused = await page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.value ?? null);
		expect(focused, `${kind} ${press} focus`).toBe(expected);
		const l = await read(page, id, kind);
		expect(l.choices.filter((c) => c.checked === "true").map((c) => c.value), `${kind} ${press} checked`).toEqual([expected]);
	}
}

/** Every button 36 px or more, the picture at the row's right edge, beside the name from 560 px, out of the row's left third, inside its edges, the stored value the one checked and tabbable. */
function checkPicture(l: PictureLook, words: string[][], stored: string, column: number): void {
	expect(l.choices.map((c) => [c.value, c.label])).toEqual(words);
	for (const c of l.choices) {
		expect(c.width, `${c.value} width`).toBeGreaterThanOrEqual(36);
		expect(c.height, `${c.value} height`).toBeGreaterThanOrEqual(36);
	}
	expect(l.picture.right, "the picture sits at the row's right edge, where its menu was").toBeGreaterThanOrEqual(l.rowIn.right - EDGE);
	if (column >= 560) expect(l.picture.top, "the picture sits beside the name").toBeLessThan(l.info.bottom);
	// The row's left third is the line a swipe down the page takes; no picture button sits in it.
	const third = l.rowIn.left + (l.rowIn.right - l.rowIn.left) / 3;
	for (const c of l.choices) expect(c.left, `${c.value} left ${c.left}, the row's left third ends at ${third}`).toBeGreaterThanOrEqual(third - EDGE);
	expect(l.picture.left, `picture left ${l.picture.left}, row ${l.rowIn.left}`).toBeGreaterThanOrEqual(l.rowIn.left - EDGE);
	expect(l.picture.right, `picture right ${l.picture.right}, row ${l.rowIn.right}`).toBeLessThanOrEqual(l.rowIn.right + EDGE);
	expect(l.rowScroll, "row scroll width").toBeLessThanOrEqual(l.rowClient);
	expect(l.choices.filter((c) => c.checked === "true").map((c) => c.value), "the stored value checked").toEqual([stored]);
	expect(l.choices.filter((c) => c.tab === 0).map((c) => c.value), "the stored value in the tab order").toEqual([stored]);
}

for (const dark of [false, true]) {
	for (const column of [320, 560, 700, 1000] as const) {
		const theme = dark ? "dark" : "light";
		it(`${theme}, a ${column} px column: four tiles and nine spots of 36 px or more on both painters, inside the row, the stored ones checked`, async () => {
			const page = await open(column, dark);
			try {
				for (const [, id] of PAINTERS) {
					const paper = await read(page, id, "paper");
					checkPicture(paper, PAPER, STORED.paperStyle, column);
					expect(paper.choices.map((c) => c.word), "each tile shows its word").toEqual(PAPER.map(([, w]) => w));
					expect(new Set(paper.choices.map((c) => Math.round(c.top))).size, "the four tiles on one line").toBe(1);
					const spots = await read(page, id, "placement");
					checkPicture(spots, SPOTS, STORED.toolbarCorner, column);
					spots.choices.forEach((c, i) => {
						const right = spots.choices[i + 1];
						const below = spots.choices[i + 3];
						if (right && i % 3 < 2) expect(right.left, `${right.value} right of ${c.value}`).toBeGreaterThan(c.right - EDGE);
						if (below) expect(below.top, `${below.value} under ${c.value}`).toBeGreaterThan(c.bottom - EDGE);
					});
					expect(spots.caption, "the stored spot's word under the spots").toBe("Top right");
				}
				const page2 = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
				expect(page2.scroll, "page scroll width").toBeLessThanOrEqual(page2.client);
				const shots = process.env.PICTURE_SHOTS;
				if (shots) await page.screenshot({ path: `${shots}/pictures-${theme}-${column}.png`, fullPage: true });
			} finally {
				await page.close();
			}
		}, 60_000);
	}
}

/** What a paper tile shows, read off a screenshot of its swatch at its real size, 3 px in from each edge (the rounding). */
interface TileMarks {
	size: string;
	/** Pixels that differ from the tile's own colour. */
	marked: number;
	/** Runs of pixel rows (columns) marked from side to side: the rules. */
	rulesAcross: number;
	rulesDown: number;
	/** Runs of pixel rows (columns) with any mark in them: for dots, the rows (columns) of dots. */
	bandsAcross: number;
	bandsDown: number;
	/** The strongest mark's contrast against the tile, WCAG ratio. */
	contrast: number;
}

async function tileMarks(page: Page, id: string, value: string): Promise<TileMarks> {
	const shot = await page.locator(`#${id} .handwriting-picture-paper [data-value="${value}"] .handwriting-paper-swatch`).screenshot();
	return page.evaluate(async (b64) => {
		const img = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
		const c = document.createElement("canvas");
		c.width = img.width;
		c.height = img.height;
		const g = c.getContext("2d")!;
		g.drawImage(img, 0, 0);
		const d = g.getImageData(0, 0, c.width, c.height).data;
		const IN = 3;
		const w = c.width - 2 * IN;
		const h = c.height - 2 * IN;
		const at = (x: number, y: number): number => ((y + IN) * c.width + x + IN) * 4;
		const linear = (v: number): number => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
		const lum = (i: number): number => 0.2126 * linear(d[i]!) + 0.7152 * linear(d[i + 1]!) + 0.0722 * linear(d[i + 2]!);
		// The tile's own colour: its commonest pixel.
		const tally = new Map<string, number>();
		for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
			const i = at(x, y);
			const k = `${d[i]},${d[i + 1]},${d[i + 2]}`;
			tally.set(k, (tally.get(k) ?? 0) + 1);
		}
		const [r, gr, b] = [...tally.entries()].sort((p, q) => q[1] - p[1])[0]![0].split(",").map(Number) as [number, number, number];
		const tile = 0.2126 * linear(r) + 0.7152 * linear(gr) + 0.0722 * linear(b);
		const ratio = (x: number, y: number): number => {
			const l = lum(at(x, y));
			return (Math.max(l, tile) + 0.05) / (Math.min(l, tile) + 0.05);
		};
		const marked = (x: number, y: number): boolean => ratio(x, y) >= 1.1;
		const runs = (hits: boolean[]): number => hits.filter((v, i) => v && !hits[i - 1]).length;
		const rowCount = (y: number): number => Array.from({ length: w }, (_, x) => marked(x, y)).filter(Boolean).length;
		const columnCount = (x: number): number => Array.from({ length: h }, (_, y) => marked(x, y)).filter(Boolean).length;
		const rows = Array.from({ length: h }, (_, y) => rowCount(y));
		const columns = Array.from({ length: w }, (_, x) => columnCount(x));
		let contrast = 1;
		for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) contrast = Math.max(contrast, ratio(x, y));
		return {
			size: `${c.width}x${c.height}`,
			marked: rows.reduce((a, b) => a + b, 0),
			rulesAcross: runs(rows.map((n) => n >= 0.8 * w)),
			rulesDown: runs(columns.map((n) => n >= 0.8 * h)),
			bandsAcross: runs(rows.map((n) => n > 0)),
			bandsDown: runs(columns.map((n) => n > 0)),
			contrast: Math.round(contrast * 100) / 100,
		};
	}, shot.toString("base64"));
}

for (const dark of [false, true]) {
	for (const column of [320, 1000] as const) {
		const theme = dark ? "dark" : "light";
		it(`${theme}, a ${column} px column: each paper tile reads as its paper - three lines or more, a grid three by three or more, dots plain to see`, async () => {
			const page = await open(column, dark);
			try {
				for (const [, id] of PAINTERS) {
					const none = await tileMarks(page, id, "none");
					const lines = await tileMarks(page, id, "lines");
					const grid = await tileMarks(page, id, "grid");
					const dots = await tileMarks(page, id, "dots");
					// eslint-disable-next-line no-console
					console.log(`${theme} ${column} ${id} tiles: ${JSON.stringify({ none, lines, grid, dots })}`);
					expect(none.marked, "premise: None is a plain tile, so a mark is the paper's").toBe(0);
					expect(lines.rulesAcross, "Lines: three lines or more").toBeGreaterThanOrEqual(3);
					expect(lines.rulesDown, "Lines: no rule up and down").toBe(0);
					expect(grid.rulesAcross, "Grid: three rules across or more").toBeGreaterThanOrEqual(3);
					expect(grid.rulesDown, "Grid: three rules down or more").toBeGreaterThanOrEqual(3);
					expect([dots.rulesAcross, dots.rulesDown], "Dots: no rule").toEqual([0, 0]);
					expect(dots.bandsAcross, "Dots: three rows or more").toBeGreaterThanOrEqual(3);
					expect(dots.bandsDown, "Dots: three columns or more").toBeGreaterThanOrEqual(3);
					expect(dots.contrast, "Dots: 3 to 1 or more against the tile").toBeGreaterThanOrEqual(3);
				}
			} finally {
				await page.close();
			}
		}, 60_000);
	}
}

for (const [painter, id] of PAINTERS) {
	describe(`the pictures on ${painter}`, () => {
		it("saves each tile's and each spot's own value under the menu's key and shows it checked", async () => {
			const page = await open(700, false);
			try {
				for (const [kind, key, words] of [["paper", "paperStyle", PAPER], ["placement", "toolbarCorner", SPOTS]] as const) {
					expect((await read(page, id, kind)).choices, `${kind} buttons`).toHaveLength(words.length);
					for (const [value] of words) {
						const before = (await page.evaluate(() => window.__pictures.saves())).length;
						await page.locator(`#${id} .handwriting-picture-${kind} [data-value="${value}"]`).click();
						const saves = await page.evaluate(() => window.__pictures.saves());
						expect(saves.slice(before), `pressing ${value}`).toEqual([[key, value]]);
						const l = await read(page, id, kind);
						expect(l.choices.filter((c) => c.checked === "true").map((c) => c.value), `${value} checked`).toEqual([value]);
					}
				}
			} finally {
				await page.close();
			}
		}, 60_000);

		it("moves and saves with arrow keys, Home and End, as a radio group does", async () => {
			const page = await open(700, false);
			try {
				// [picture, key, press, where focus lands, saved: false at an edge, where nothing moves]
				const steps: [kind: string, key: string, press: string, expected: string, saved: boolean][] = [
					["paper", "paperStyle", "ArrowRight", "dots", true],
					["paper", "paperStyle", "ArrowRight", "dots", false],
					["paper", "paperStyle", "Home", "none", true],
					["paper", "paperStyle", "ArrowDown", "lines", true],
					["placement", "toolbarCorner", "ArrowDown", "middle-right", true],
					["placement", "toolbarCorner", "ArrowRight", "middle-right", false],
					["placement", "toolbarCorner", "ArrowLeft", "middle-center", true],
					["placement", "toolbarCorner", "End", "bottom-right", true],
					["placement", "toolbarCorner", "ArrowUp", "middle-right", true],
				];
				await pressAll(page, id, steps);
			} finally {
				await page.close();
			}
		}, 60_000);

		it("does nothing for a key held with Alt, Ctrl, Cmd or Shift: no move, no save", async () => {
			const page = await open(700, false);
			try {
				// From the stored values, each of which a bare arrow, Home or End would move.
				await pressAll(page, id, [
					["paper", "paperStyle", "Alt+ArrowRight", "grid", false],
					["paper", "paperStyle", "Control+ArrowLeft", "grid", false],
					["paper", "paperStyle", "Meta+ArrowDown", "grid", false],
					["paper", "paperStyle", "Shift+ArrowUp", "grid", false],
					["paper", "paperStyle", "Control+Home", "grid", false],
					["placement", "toolbarCorner", "Alt+ArrowDown", "top-right", false],
					["placement", "toolbarCorner", "Control+ArrowLeft", "top-right", false],
					["placement", "toolbarCorner", "Meta+ArrowDown", "top-right", false],
					["placement", "toolbarCorner", "Shift+ArrowLeft", "top-right", false],
					["placement", "toolbarCorner", "Shift+End", "top-right", false],
				]);
			} finally {
				await page.close();
			}
		}, 60_000);
	});
}
