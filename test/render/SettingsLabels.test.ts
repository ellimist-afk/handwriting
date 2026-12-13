// The settings page's big labels on both painters: each drawn once, in the page's order, above what it holds, larger than any row, no small heading. The support line drawn apart, last.
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser, Page } from "playwright";
import rawStyles from "../../styles.css?raw";
import { BOX_SIZING_RESET, launch } from "./harness";

// No Advanced page: its four groups are big labels on the main page after Modes.
const LABELS = ["Toolbar", "Colors", "Page", "Files", "Storage", "Modes", "Ink", "Pen", "Commands", "Developer"];

// Obsidian 1.15.1's own rules for a settings row, a heading and a group, from its app.css, with the tokens they read.
const hostCss = `:root { --font-ui-medium: 15px; --font-semibold: 600; --font-bold: 700; --size-4-2: 8px; --size-4-3: 12px;
	--size-4-4: 16px; --size-4-6: 24px; --size-4-8: 32px; --setting-item-name-size: 15px; --line-height-tight: 1.3;
	--setting-group-heading-size: var(--font-ui-medium); --setting-group-heading-weight: var(--font-semibold); }
body { margin: 0; font-family: Arial, sans-serif; font-size: 16px; }
.setting-item{position:relative;display:flex;align-items:flex-start;row-gap:var(--size-4-3);padding:var(--size-4-4);margin-bottom:var(--size-4-2)}
.setting-item-info{flex:1 1 auto;min-width:0}
.setting-item-name{font-size:var(--setting-item-name-size);line-height:var(--line-height-tight);text-overflow:ellipsis;overflow:hidden}
.setting-group+.setting-group{margin-top:var(--size-4-6)}
.setting-group .setting-group-search:empty{display:none}
.setting-group .setting-items:empty{display:none}
.setting-group .setting-item-heading{padding:0 var(--size-4-4);flex-wrap:wrap;background-color:transparent;margin-bottom:var(--size-4-4)}
.setting-item+div>.setting-item-heading,.setting-item+.setting-item-heading{margin-top:.75em}
.setting-item-heading{align-items:center;border:none;background-color:transparent;font-size:var(--setting-group-heading-size);font-weight:var(--setting-group-heading-weight);padding:0 var(--size-4-4);margin:0 0 var(--size-4-4)}
.setting-item-heading .setting-item-name{font-size:var(--setting-group-heading-size);font-weight:var(--setting-group-heading-weight)}`;

type Painted = { kind: "heading" | "row"; text: string; top: number; bottom: number; size: number };

let browser: Browser;
let page: Page;

beforeAll(async () => {
	browser = await launch();
	const out = await build({
		entryPoints: [fileURLToPath(new URL("./settingsLabelsPage.ts", import.meta.url))],
		bundle: true,
		write: false,
		format: "iife",
		platform: "browser",
		target: "es2022",
		alias: { obsidian: fileURLToPath(new URL("./settingsLabelsObsidian.ts", import.meta.url)) },
	});
	page = await browser.newPage({ viewport: { width: 700, height: 900 } });
	await page.setContent("<!doctype html><meta charset=utf-8><title>settings labels</title>");
	await page.addStyleTag({ content: BOX_SIZING_RESET });
	await page.addStyleTag({ content: hostCss });
	await page.addStyleTag({ content: rawStyles });
	await page.addScriptTag({ content: out.outputFiles[0]!.text });
	await page.evaluate(() => window.__labels.build());
}, 60_000);

afterAll(async () => {
	await browser?.close();
});

for (const [painter, id] of [["the 1.12 painter", "p112"], ["the 1.13 renderer", "p113"]] as const) {
	describe(`the big labels on ${painter}`, () => {
		const read = (): Promise<Painted[]> => page.evaluate((root) => window.__labels.painted(root), id);

		it("draws each label once, in the page's order", async () => {
			const drawn = await read();
			expect(drawn.filter((d) => LABELS.includes(d.text)).map((d) => d.text)).toEqual(LABELS);
		});

		// Alan, 2026-12-11, of the support line drawn inside the Developer box: "can you also separate this".
		it("draws the support line apart, last: in a box of its own, no other row or heading in it, clear space above it", async () => {
			const s = await page.evaluate((root) => window.__labels.support(root), id);
			expect(s.after, "rows drawn after it").toBe(0);
			expect(s.grouped, "a group of its own round it").toBe(true);
			expect(s.others, `rows or headings sharing its box, the row above it "${s.above}"`).toEqual([]);
			expect(s.gap, `space above it, under "${s.above}"`).toBeGreaterThanOrEqual(24);
		});

		it("draws each label above its first heading or row", async () => {
			const drawn = await read();
			for (const word of LABELS) {
				const at = drawn.findIndex((d) => d.text === word);
				expect(at, word).toBeGreaterThan(-1);
				const label = drawn[at]!;
				const next = drawn[at + 1];
				expect(label.bottom - label.top, `${word} is drawn`).toBeGreaterThan(0);
				if (next) expect(next.top, `${word} sits above ${next.text}`).toBeGreaterThanOrEqual(label.bottom);
			}
		});

		it("draws no small heading, no Advanced, and each label in larger text than any row", async () => {
			const drawn = await read();
			expect(drawn.filter((d) => d.kind === "heading" && !LABELS.includes(d.text)).map((d) => d.text), "small headings").toEqual([]);
			expect(drawn.filter((d) => d.text === "Advanced").map((d) => d.kind), "Advanced").toEqual([]);
			const rows = drawn.filter((d) => d.kind === "row" && !LABELS.includes(d.text));
			expect(rows.length, "rows drawn").toBeGreaterThan(0);
			const biggest = Math.max(...rows.map((d) => d.size));
			for (const word of LABELS) {
				const label = drawn.find((d) => d.text === word);
				expect(label?.kind, `${word} is a heading`).toBe("heading");
				expect(label?.size ?? 0, `${word} ${label?.size}px, biggest row ${biggest}px`).toBeGreaterThan(biggest);
			}
		});

		if (id === "p113") {
			it("puts the same gap above each big label", async () => {
				const gaps = await page.evaluate(() =>
					Array.from(document.querySelectorAll<HTMLElement>("#p113 > .setting-group.handwriting-settings-label"))
						.map((g) => [g.querySelector(".setting-item-name")?.textContent ?? "", getComputedStyle(g).marginTop]));
				expect(gaps.map(([name]) => name), "the big labels' boxes").toEqual(LABELS);
				const toolbar = gaps[0]![1];
				expect(parseFloat(toolbar ?? ""), "a gap above Toolbar").toBeGreaterThan(24);
				expect(gaps, "every big label's gap is Toolbar's").toEqual(LABELS.map((word) => [word, toolbar]));
			});
		}
	});
}
