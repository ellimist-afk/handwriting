import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { chromium, type Browser } from "playwright";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";
import type { Act, Cell, Got } from "./penWhilePageScrollsPage";

const APP_CSS = `body{--file-margins:32px 32px;margin:0;background:#fff;overflow:hidden;--scrollbar-width:12px;--scrollbar-height:12px}
.view-content>.markdown-source-view.mod-cm6>.cm-editor>.cm-scroller{padding:var(--file-margins)}
body.styled-scrollbars ::-webkit-scrollbar{width:var(--scrollbar-width);height:var(--scrollbar-height)}`;

let script = "", browser: Browser;
beforeAll(async () => {
	const here = (name: string) => fileURLToPath(new URL(name, import.meta.url));
	const out = await build({ entryPoints: [here("./penWhilePageScrollsPage.ts")], bundle: true, write: false, format: "iife", platform: "browser", target: "es2022", logLevel: "error", alias: { obsidian: here("./iphoneObsidianStub.ts") } });
	script = out.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true, ignoreDefaultArgs: ["--hide-scrollbars"] });
}, 180_000);
afterAll(async () => { await browser?.close(); });

async function run(cell: Cell): Promise<Got> {
	const context = await browser.newContext({ viewport: { width: 1900, height: 912 }, deviceScaleFactor: 2 });
	try {
		const page = await context.newPage(), errors: string[] = [];
		page.on("pageerror", (e) => errors.push(e.message.slice(0, 200)));
		await page.setContent('<!doctype html><body class="theme-light styled-scrollbars"></body>');
		await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS + APP_CSS });
		await page.addScriptTag({ content: script });
		const got = await page.evaluate((c) => (window as any).pageUnderPen.run(c) as Promise<Got>, cell);
		expect(errors).toEqual([]);
		return got;
	} finally {
		await context.close();
	}
}

const px = (v: number): number => Math.round(v * 10) / 10;
const OFF = "px of the note from where the pen was";
function onItsRoad(g: Got, most = 1): void {
	expect(px(g.off), OFF).toBeLessThanOrEqual(most);
	expect({ missed: g.missed, others: g.others }, "marks under the contact that were left, and others that were taken").toEqual({ missed: 0, others: 0 });
	expect(px(g.hover), "px of the screen from the pen a hover is taken after the lift").toBe(0);
}
const BESIDE = "px of the note the line stands on the screen from the text the pen went over";
function seen(g: Got): void {
	expect(px(g.beside), BESIDE).toBeLessThanOrEqual(1);
	expect(g.wet[0], "premise: the line is on the glass").toBeGreaterThan(10);
	expect(g.wet[0] - g.wet[1], "NOT PAINTED with the pen down, places of it").toBe(0);
	expect(g.lifted[0] - g.lifted[1], "NOT PAINTED after the lift, points of the line").toBe(0);
}
const WHEEL: Act[] = Array.from({ length: 12 }, () => ({ by: 20 }));

for (const k of [1, 1.5]) describe(`at ${k * 100} percent the page scrolls under a contact, and the contact goes on where the pen points`, () => {
	it.each([60, -120])("a pen, %d px", async (by) => {
		const g = await run({ k, acts: [{ by }] });
		expect(g.scrolled[1], "premise: the page scrolled").toBe(by);
		onItsRoad(g);
		seen(g);
	});

	it("a pen, further than the ink layer reaches", async () => {
		const g = await run({ k, acts: [{ by: 400 }] });
		expect(g.went[1], "premise: the ink layer went after the page").toBeGreaterThan(200);
		onItsRoad(g);
		seen(g);
	});

	it("a mouse, the wheel turning on", async () => {
		const g = await run({ k, tool: "mouse", acts: WHEEL, glide: true });
		expect(g.scrolled[1], "premise: the page scrolled").toBe(240);
		onItsRoad(g, 12);
	});

	it.each([100, -100])("the eraser, %d px: it takes the ink under it and no other", async (by) => {
		const g = await run({ k, tool: "eraser", acts: [{ by }] });
		expect(g.under, "premise: marks under the eraser").toBeGreaterThan(0);
		onItsRoad(g);
	});

	it.each([100, -100])("the lasso's loop, %d px: it takes the ink in it and no other", async (by) => {
		const g = await run({ k, tool: "loop", acts: [{ by }] });
		expect(g.under, "premise: marks in the loop").toBeGreaterThan(2);
		onItsRoad(g);
	});

	it("ink the lasso moves", async () => {
		onItsRoad(await run({ k, tool: "drag", acts: [{ by: 100 }] }));
	});
});

it("a zoomed page scrolls sideways under a pen near its right edge: the line goes on where the pen points", async () => {
	const g = await run({ k: 1.5, fromRight: 1000, acts: [{ left: -133 }] });
	expect(g.scrolled[0], "premise: the page scrolled sideways").toBe(-133);
	onItsRoad(g);
	seen(g);
});

describe("the page scrolls up through long paragraphs never drawn before: the line goes on where the pen points", () => {
	it("one step of 600 px, at 100 percent", async () => {
		const g = await run({ k: 1, long: true, acts: [{ by: -600 }] });
		expect(Math.abs(g.scrolled[1] + 600), `premise: the editor scrolled too, ${g.scrolled[1]} px`).toBeGreaterThan(20);
		onItsRoad(g);
	});

	it("many small steps, at 150 percent", async () => {
		const g = await run({ k: 1.5, later: true, long: true, glide: true, acts: Array.from({ length: 20 }, () => ({ by: -60 })) });
		expect(Math.abs(g.scrolled[1] + 1200), `premise: the editor scrolled too, ${g.scrolled[1]} px`).toBeGreaterThan(20);
		onItsRoad(g);
	});
});

describe("a height above changes under a pen: the line is one piece, in the page as it was at the landing", () => {
	const CASES: [string, Omit<Cell, "acts"> & { acts: Act[] }, stands: boolean, down: number][] = [
		["a picture 80 px higher, at 100 percent", { k: 1, acts: [{ higher: 80 }] }, true, 80],
		["a picture 400 px higher, at 150 percent", { k: 1.5, later: true, acts: [{ higher: 400 }] }, false, 400],
		["a picture 400 px lower, at 100 percent", { k: 1, acts: [{ higher: -400 }] }, false, -400],
		["eight pictures of 60 px, one after the other, at 100 percent", { k: 1, glide: true, acts: Array.from({ length: 8 }, () => ({ higher: 60 })) }, false, 480],
		["a picture 400 px higher and then a scroll of 60 px, at 150 percent", { k: 1.5, later: true, acts: [{ higher: 400 }, { by: 60 }] }, false, 460],
		["25 lines of a sync, at 150 percent", { k: 1.5, acts: [{ typed: 25 }] }, false, 450],
		["3 lines of a sync and then a scroll of 100 px, at 100 percent", { k: 1, acts: [{ typed: 3 }, { by: 100 }] }, true, 154],
		["six folded lines opened and then a scroll of 100 px, at 100 percent", { k: 1, acts: [{ opens: true }, { by: 100 }] }, true, 208],
	];
	it.each(CASES)("%s", async (_, cell, stands, down) => {
		const g = await run(cell);
		expect(px(g.scrolled[1]), "premise: what the page scrolled").toBe(down);
		expect(g.went[1] === 0, `premise: the ink layer ${stands ? "stood" : "went after the page"}, ${g.went[1]} px`).toBe(stands);
		onItsRoad(g);
	});

	it.each<[string, Cell]>([
		["a picture 400 px higher", { k: 1.5, acts: [{ higher: 400 }] }],
		["many small steps up through long paragraphs never drawn before", { k: 1.5, long: true, glide: true, acts: Array.from({ length: 20 }, () => ({ by: -60 })) }],
	])("begun right after a zoom to 150 percent, %s: the line is one piece, on the words the pen went over", async (_, cell) => {
		const g = await run(cell);
		expect(Math.abs(g.scrolled[1] - (cell.long ? -1200 : 0)), `premise: the editor scrolled too, ${g.scrolled[1]} px in all`).toBeGreaterThan(20);
		expect(px(g.beside), BESIDE).toBeLessThanOrEqual(1);
		expect(g.lifted[0] - g.lifted[1], "NOT PAINTED after the lift, points of the line").toBe(0);
		expect(px(g.hover), "px of the screen from the pen a hover is taken after the lift").toBe(0);
	});

	it("the eraser goes on taking the ink under it, which held still with its text", async () => {
		const g = await run({ k: 1, tool: "eraser", acts: [{ higher: 100 }] });
		expect(g.scrolled[1], "premise: what the page scrolled").toBe(100);
		expect(g.under, "premise: marks under the eraser").toBeGreaterThan(0);
		onItsRoad(g);
	});

	const ID: [string, Omit<Cell, "acts" | "k">, number][] = [["the note's first stroke, in the text", { first: true }, 54], ["the note's first stroke, in the properties", { first: true, box: true }, 26],
		["the second stroke, in the text", {}, 54], ["the second stroke, in the properties", { box: true }, 26]];
	function onePiece(g: Got, by: number, row: number): void {
		expect(g.scrolled[1], "premise: the page scrolled by the row, and by hand").toBe(row + by);
		expect(px(g.step - by), "TORN, px of the line's step that are not the scroll by hand").toBe(0);
		expect(g.lifted[0], "premise: the line is on the glass").toBeGreaterThan(10);
		expect(g.lifted[0] - g.lifted[1], "NOT PAINTED after the lift, points of the line").toBe(0);
		expect(px(g.hover), "px of the screen from the pen a hover is taken after the lift").toBe(0);
	}
	describe.each([1, 1.5])("the row with the note's id comes in, at zoom %d", (k) => {
		describe.each(ID)("under %s", (_, cell, row) => {
			it.each([0, 100, -100])("and the page is scrolled by %d px: the line is one piece, on its words", async (by) => {
				const g = await run({ k, atLeft: true, ...cell, acts: by ? [{ id: true }, { by }] : [{ id: true }] });
				onePiece(g, by, row);
				expect(px(g.beside), BESIDE).toBeLessThanOrEqual(1);
			});
		});
	});

	it.each([0, 100])("the row comes into the properties of a page scrolled sideways, at 150 percent, and the page is scrolled by %d px: the line is one piece", async (by) => {
		onePiece(await run({ k: 1.5, box: true, later: true, acts: by ? [{ id: true }, { by }] : [{ id: true }] }), by, 0);
	});

	it.each([0, 100])("begun right after a zoom to 150 percent, the row comes into the properties of a page scrolled sideways, and the page is scrolled by %d px: the line is one piece, on its words", async (by) => {
		const g = await run({ k: 1.5, box: true, acts: by ? [{ id: true }, { by }] : [{ id: true }] });
		onePiece(g, by, 26);
		expect(px(g.beside), BESIDE).toBeLessThanOrEqual(1);
	});
});
