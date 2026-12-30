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

async function open(column: number, dark: boolean, stored: Record<string, string> = STORED, hasTouch = false): Promise<Page> {
	const page = await browser.newPage({ hasTouch, viewport: { width: column < 400 ? column + 24 : 1100, height: 1400 } });
	await page.setContent("<!doctype html><meta charset=utf-8><title>settings pictures</title>");
	await page.addStyleTag({ content: BOX_SIZING_RESET });
	await page.addStyleTag({ content: hostCss(dark) });
	await page.addStyleTag({ content: rawStyles });
	await page.addScriptTag({ content: bundle });
	await page.evaluate(({ column, stored }) => window.__pictures.build(column, stored), { column, stored });
	return page;
}

const read = (page: Page, id: string, kind: string): Promise<PictureLook> =>
	page.evaluate(({ id, kind }) => window.__pictures.look(id, kind), { id, kind });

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

function checkPicture(l: PictureLook, words: string[][], stored: string, column: number): void {
	expect(l.choices.map((c) => [c.value, c.label])).toEqual(words);
	for (const c of l.choices) {
		expect(c.width, `${c.value} width`).toBeGreaterThanOrEqual(36);
		expect(c.height, `${c.value} height`).toBeGreaterThanOrEqual(36);
	}
	expect(l.picture.right, "the picture sits at the row's right edge, where its menu was").toBeGreaterThanOrEqual(l.rowIn.right - EDGE);
	if (column >= 560) expect(l.picture.top, "the picture sits beside the name").toBeLessThan(l.info.bottom);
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
					checkPicture(spots, [...SPOTS, ...edgeLabels.map(([v, label]) => [v, label])], STORED.toolbarCorner, column);
					expect(new Set(spots.choices.map(c => c.value)).size).toBe(11);
					const group = page.locator("#" + id + " .handwriting-picture-placement[role=radiogroup]");
					expect(await group.count()).toBe(1);
					expect(await group.locator("[role=radio]").count()).toBe(11);
					const grid = spots.choices.filter(c => !c.value.endsWith("-edge"));
					checkPicture({ ...spots, choices: grid }, SPOTS, STORED.toolbarCorner, column);
					grid.forEach((c, i) => {
						const right = grid[i + 1];
						const below = grid[i + 3];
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

interface TileMarks {
	size: string;
	marked: number;
	rulesAcross: number;
	rulesDown: number;
	bandsAcross: number;
	bandsDown: number;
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
		it("B placement transition saves each tile's and each spot's own value under the menu's key and shows it checked", async () => {
			const page = await open(700, false);
			try {
				for (const [kind, key, words] of [["paper", "paperStyle", PAPER], ["placement", "toolbarCorner", [...SPOTS, ...edgeLabels]]] as const) {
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

		it("B placement transition moves and saves with arrow keys, Home and End, as a radio group does", async () => {
			const page = await open(700, false);
			try {
				const steps: [kind: string, key: string, press: string, expected: string, saved: boolean][] = [
					["paper", "paperStyle", "ArrowRight", "dots", true],
					["paper", "paperStyle", "ArrowRight", "dots", false],
					["paper", "paperStyle", "Home", "none", true],
					["paper", "paperStyle", "ArrowDown", "lines", true],
					["placement", "toolbarCorner", "ArrowDown", "middle-right", true],
					["placement", "toolbarCorner", "ArrowRight", "right-edge", true],
					["placement", "toolbarCorner", "ArrowRight", "right-edge", false],
					["placement", "toolbarCorner", "ArrowLeft", "middle-right", true],
					["placement", "toolbarCorner", "ArrowLeft", "middle-center", true],
					["placement", "toolbarCorner", "End", "bottom-right", true],
					["placement", "toolbarCorner", "ArrowUp", "middle-right", true],
				];
				await pressAll(page, id, steps);
			} finally {
				await page.close();
			}
		}, 60_000);

		it("B placement transition with an edge placement stored, no spot is checked and the caption is the edge's word; a spot pressed saves it and checks it", async () => {
			const page = await open(700, false, { ...STORED, toolbarCorner: "left-edge" });
			try {
				const l = await read(page, id, "placement");
				expect(l.choices).toHaveLength(11);
				expect(l.choices.filter(c => c.checked === "true").map(c => c.value)).toEqual(["left-edge"]);
				expect(l.choices.filter(c => c.tab === 0).map(c => c.value)).toEqual(["left-edge"]);
				const grid = l.choices.filter(c => !c.value.endsWith("-edge"));
				expect(grid, "nine spots").toHaveLength(SPOTS.length);
				expect(grid.filter((c) => c.checked === "true").map((c) => c.value), "no spot checked").toEqual([]);
				expect(l.caption, "the edge's word under the spots").toBe("Left vertical");
				const before = (await page.evaluate(() => window.__pictures.saves())).length;
				await page.locator(`#${id} .handwriting-picture-placement [data-value="bottom-left"]`).click();
				const saves = await page.evaluate(() => window.__pictures.saves());
				expect(saves.slice(before), "the spot's own value saved").toEqual([["toolbarCorner", "bottom-left"]]);
				const after = await read(page, id, "placement");
				expect(after.choices.filter((c) => c.checked === "true").map((c) => c.value), "that spot checked").toEqual(["bottom-left"]);
				expect(after.caption, "its word under the spots").toBe("Bottom left");
			} finally {
				await page.close();
			}
		}, 60_000);

		it("does nothing for a key held with Alt, Ctrl, Cmd or Shift: no move, no save", async () => {
			const page = await open(700, false);
			try {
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

const edgeLabels = [["left-edge", "Left vertical"], ["right-edge", "Right vertical"]] as const;

for (const [painter, id] of PAINTERS) {
	describe("B edge selection on " + painter, () => {
		const group = "#" + id + " .handwriting-picture-placement";
		const button = (value: string) => group + ' [data-value="' + value + '"]';
		const saves = (p: Page) => p.evaluate(() => window.__pictures.saves());
		const checked = async (p: Page, value: string) => {
			const l = await read(p, id, "placement");
			expect(l.choices.filter(c => c.checked === "true").map(c => c.value)).toEqual([value]);
			expect(l.choices.filter(c => c.tab === 0).map(c => c.value)).toEqual([value]);
			expect(await p.locator(group + " .is-checked").evaluateAll(es => es.map(e => e.getAttribute("data-value")))).toEqual([value]);
			expect(l.caption).toBe([...SPOTS, ...edgeLabels].find(s => s[0] === value)![1]);
		};
		const place = (l: PictureLook): number[] => [l.picture.left - l.rowIn.left, l.picture.top - l.rowIn.top, l.picture.width, l.picture.height, l.rowIn.width, l.rowIn.height].map(Math.round);

		for (const dark of [false, true]) {
			for (const width of [320, 560, 700, 1000]) {
				it("keeps eleven choices inside " + width + (dark ? " dark" : " light"), async () => {
					const p = await open(width, dark);
					try {
						const l = await read(p, id, "placement");
						expect(l.choices, "nine spots and two edges").toHaveLength(11);
						const grid = l.choices.filter(c => !c.value.endsWith("-edge"));
						checkPicture({ ...l, choices: grid }, SPOTS, STORED.toolbarCorner, width);
						checkPicture(await read(p, id, "paper"), PAPER, STORED.paperStyle, width);
						expect(await p.locator(group + '[role="radiogroup"]').count()).toBe(1);
						expect(await p.locator(group).getAttribute("aria-label")).toBe("Toolbar placement");
						expect(await p.locator(group + ' [role="radio"]').count()).toBe(11);
						expect(await p.locator(group + " select").count()).toBe(0);
						await checked(p, STORED.toolbarCorner);
						const top = Math.min(...grid.map(c => c.top)), bottom = Math.max(...grid.map(c => c.bottom));
						for (const [edge, name] of edgeLabels) {
							const c = l.choices.find(x => x.value === edge)!;
							expect(c.label).toBe(name);
							expect(c.word).toBe("");
							expect(c.width).toBeGreaterThanOrEqual(36);
							expect(c.height).toBeGreaterThanOrEqual(36);
							expect(Math.abs(c.top - top)).toBeLessThanOrEqual(EDGE);
							expect(Math.abs(c.bottom - bottom)).toBeLessThanOrEqual(EDGE);
							expect(c.left).toBeGreaterThanOrEqual(l.rowIn.left + l.rowIn.width / 3 - EDGE);
							expect(c.right).toBeLessThanOrEqual(l.rowIn.right + EDGE);
							expect(grid.every(s => edge === "left-edge" ? c.right <= s.left + EDGE : c.left >= s.right - EDGE)).toBe(true);
							const b = p.locator(button(edge));
							expect(await b.textContent()).toBe("");
							expect(c.title).toBe(name);
							expect(await b.getAttribute("aria-describedby")).toBeNull();
							expect(await b.locator('[aria-hidden="true"]').count()).toBeGreaterThan(0);
							await b.click();
							await checked(p, edge);
							const selected = await read(p, id, "placement");
							expect(selected.picture.height).toBeCloseTo(l.picture.height, 0);
							expect(place(selected), `the picture's place with the caption ${name}`).toEqual(place(l));
							expect(selected.rowScroll).toBeLessThanOrEqual(selected.rowClient);
						}
						expect(await p.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
						expect(await saves(p)).toEqual(edgeLabels.map(([edge]) => ["toolbarCorner", edge]));
					} finally { await p.close(); }
				});
			}
		}

		it("each edge is named as the nine spots are: its word as aria-label and title, and no other text in the button", async () => {
			const p = await open(560, false);
			try {
				const l = await read(p, id, "placement");
				for (const [value, name] of [...SPOTS, ...edgeLabels] as [string, string][]) {
					const c = l.choices.find(x => x.value === value);
					expect([c?.label, c?.title], value + " aria-label and title").toEqual([name, name]);
					expect(await p.locator(button(value)).textContent(), value + " has no second name inside").toBe("");
					const named = p.locator(group).getByRole("radio", { name, exact: true });
					expect(await named.count(), name).toBe(1);
					expect(await named.getAttribute("data-value")).toBe(value);
				}
			} finally { await p.close(); }
		});

		for (const [edge] of edgeLabels) {
			const left = edge === "left-edge";
			const inward = left ? "ArrowRight" : "ArrowLeft";
			const outward = left ? "ArrowLeft" : "ArrowRight";
			const spot = (row: string) => row + (left ? "-left" : "-right");
			it(edge + " returns along each row, stops at the edge and preserves native keys", async () => {
				const p = await open(700, false);
				try {
					const key = (name: string, value: string, save = true) =>
						pressAll(p, id, [["placement", "toolbarCorner", name, value, save]]);
					for (const row of ["top", "middle", "bottom"]) {
						await p.locator(button(spot(row))).click();
						await key(outward, edge);
						await checked(p, edge);
						const ring = await p.locator(button(edge)).evaluate(e => {
							const css = getComputedStyle(e);
							return e.matches(":focus-visible") && css.outlineStyle !== "none" && parseFloat(css.outlineWidth) > 0;
						});
						expect(ring).toBe(true);
						for (const stop of ["ArrowUp", "ArrowDown", outward]) await key(stop, edge, false);
						await key(inward, spot(row));
					}
					await key(outward, edge);
					await key("Home", "top-left");
					await key("ArrowDown", "middle-left");
					await key("ArrowRight", "middle-center");
					await key("ArrowRight", "middle-right");
					await key("ArrowRight", "right-edge");
					await key("End", "bottom-right");
					for (const modifier of ["Alt", "Control", "Meta", "Shift"]) await key(modifier + "+ArrowRight", "bottom-right", false);
					const before = await saves(p);
					await p.keyboard.press("Tab");
					expect(await p.locator(group).evaluate(el => el.contains(document.activeElement))).toBe(false);
					expect(await saves(p)).toEqual(before);
				} finally { await p.close(); }
			});

			it(edge + " saves once per change by click, tap, Enter and Space and reopens", async () => {
				const p = await open(560, true, STORED, true);
				try {
					const b = p.locator(button(edge));
					expect(await b.count(), "edge button").toBe(1);
					for (const action of ["click", "tap", "Enter", "Space"]) {
						const before = (await saves(p)).length;
						for (let repeat = 0; repeat < 2; repeat++) {
							if (action === "click") await b.click();
							else if (action === "tap") await b.tap();
							else await b.press(action);
						}
						await checked(p, edge);
						expect((await saves(p)).slice(before)).toEqual([["toolbarCorner", edge]]);
						await pressAll(p, id, [["placement", "toolbarCorner", inward, spot("middle"), true]]);
					}
					await b.click();
					const last = (await saves(p)).at(-1)!;
					expect(last).toEqual(["toolbarCorner", edge]);
					await p.evaluate(([k, v]) => window.__pictures.build(560, { paperStyle: "grid", [k]: v }), last);
					await checked(p, edge);
					expect(await saves(p)).toEqual([]);
					await pressAll(p, id, [["placement", "toolbarCorner", inward, spot("middle"), true]]);
					for (const [value] of SPOTS) {
						await p.locator(button(value!)).click();
						await checked(p, value!);
					}
					checkPicture(await read(p, id, "paper"), PAPER, "grid", 560);
				} finally { await p.close(); }
			});
		}
	});
}
