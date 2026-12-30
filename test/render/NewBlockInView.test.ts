import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { chromium, type Browser } from "playwright";
import css from "../../styles.css?raw";
import type { BlockUnderInkApi, Look, Mount } from "./blockUnderInkPage";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";

const APP_CSS = `*, *::before, *::after { box-sizing: border-box; }
body { margin: 0; background: #fff; --scrollbar-width: 12px; }
.view-content>.markdown-source-view.mod-cm6>.cm-editor>.cm-scroller{padding:32px}
body.styled-scrollbars ::-webkit-scrollbar { width: 12px; height: 12px; background-color: transparent; }`;
const NOTE = ["---", "handwriting-page-id: 6128f6fb-7e34-43f0-8a01-a8b1e74098b9", "---", ...Array.from({ length: 200 }, (_, i) => [`Paragraph ${i + 1} of a long note. ${i % 5 === 4 ? "It goes on for a while and wraps. ".repeat(40) : ""}`.trim(), ""]).flat()].slice(0, -1).join("\n");
const FIRST = 5, MIDDLE = 205, LAST = NOTE.split("\n").length;

let script = "", browser: Browser;
beforeAll(async () => {
	const here = (name: string) => fileURLToPath(new URL(name, import.meta.url));
	const out = await build({ entryPoints: [here("./blockUnderInkPage.ts")], bundle: true, write: false, format: "iife", platform: "browser", target: "es2022", alias: { obsidian: here("./blockUnderInkObsidian.ts") } });
	script = out.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true, ignoreDefaultArgs: ["--hide-scrollbars"] });
}, 180_000);
afterAll(async () => {
	await browser?.close();
});

type Call = <K extends keyof BlockUnderInkApi>(fn: K, ...args: Parameters<BlockUnderInkApi[K]>) => Promise<Awaited<ReturnType<BlockUnderInkApi[K]>>>;
type Seen = Awaited<ReturnType<BlockUnderInkApi["insertFrom"]>>;

async function note(o: Partial<Mount>, run: (call: Call) => Promise<void>): Promise<void> {
	const context = await browser.newContext({ viewport: { width: 1200, height: 760 * (o.panes ?? 1) }, deviceScaleFactor: 1 });
	try {
		const page = await context.newPage();
		await page.setContent(`<!doctype html><body class="theme-light styled-scrollbars"></body>`);
		await page.addStyleTag({ content: APP_CSS + REAL_OBSIDIAN_CSS + css });
		await page.addScriptTag({ content: script });
		const call: Call = (fn, ...args) => page.evaluate(([f, a]) => (window as unknown as { underInk: Record<string, (...x: unknown[]) => unknown> }).underInk[f as string]!(...(a as unknown[])), [fn, args] as const) as never;
		await call("mount", { files: { "Note.md": NOTE }, auto: true, ...o });
		await run(call);
		expect((await call("look")).errors, "page errors").toEqual([]);
	} finally {
		await context.close();
	}
}

const FAR = 1e9;
const middle = (s: { top: number; foot: number }): number => (s.top + s.foot) / 2;
function shown(look: Look): Look["blocks"][number] {
	expect(look.blocks, "one block, drawn").toHaveLength(1);
	const block = look.blocks[0]!;
	expect(block.top, "its top is in the pane").toBeGreaterThanOrEqual(look.pane.top - 0.5);
	expect(block.foot, "its foot is in the pane").toBeLessThanOrEqual(look.pane.foot + 0.5);
	return block;
}
const once = (seen: Seen, pane = 0): void => expect(new Set(seen.pages.slice(1).map((p) => p[pane])).size, `the page's places: ${seen.pages.map((p) => p[pane]).join(" ")}`).toBe(1);

describe("the page goes to a new block that is out of view", () => {
	it.each([
		["over the pane, the cursor at the note's top", FIRST, FAR, {}],
		["under the pane", MIDDLE, 0, {}],
		["over the pane, in the middle of the note", MIDDLE, FAR, {}],
		["under the pane, Infinite canvas on", MIDDLE, 0, { infinite: true }],
	] as const)("%s", async (_name, line, down, o) => {
		await note(o, async (call) => {
			const seen = await call("insertFrom", line, down);
			const block = shown(seen.look);
			once(seen);
			if (line === FIRST) expect(seen.pages.at(-1)![0]).toBe(0);
			else expect(Math.abs(middle(block) - middle(seen.look.pane)), "in the middle of the pane").toBeLessThanOrEqual(1.5);
			expect(seen.look.caret, "the text cursor stays").toBe(line);
			expect(seen.focus, "the focus stays").toBe(true);
		});
	});

	it("at the note's very end, where the block stands under its line", async () => {
		await note({}, async (call) => {
			const seen = await call("insertFrom", LAST, 0);
			const block = shown(seen.look), last = seen.look.lines.find((l) => l.n === LAST)!;
			expect(block.top, "premise: under the last line").toBeGreaterThan(last.top);
			once(seen);
		});
	});

	it("with a strip of it in view at the pane's foot", async () => {
		await note({}, async (call) => {
			const { look } = await call("insertFrom", MIDDLE, 0);
			const top = look.blocks[0]!.top;
			await call("undo");
			const at = await call("insertFrom", MIDDLE, top - (look.pane.foot - look.pane.top) + 42);
			const block = shown(at.look), strip = at.pages[0]![0]! - at.pages.at(-1)![0]! + at.look.pane.foot - block.top;
			expect(strip, "premise: a strip of its place was in view").toBeGreaterThan(1);
			expect(strip, "premise: not all of it").toBeLessThan(block.foot - block.top - 1);
			once(at);
			expect(Math.abs(middle(block) - middle(at.look.pane))).toBeLessThanOrEqual(1.5);
		});
	});

	it.each([0.5, 2])("in a note on Infinite canvas zoomed to %s", async (k) => {
		await note({ infinite: true }, async (call) => {
			expect(await call("zoom", k), "premise: zoomed").toBeCloseTo(k, 5);
			const seen = await call("insertFrom", MIDDLE, null);
			const block = shown(seen.look);
			once(seen);
			expect(Math.abs(middle(block) - middle(seen.look.pane)), `block ${block.top} to ${block.foot}, pane ${seen.look.pane.top} to ${seen.look.pane.foot}`).toBeLessThanOrEqual(1.5);
		});
	});

	it("a block taller than the pane shows from its top", async () => {
		await note({ height: 40, font: 20 }, async (call) => {
			const seen = await call("insertFrom", MIDDLE, 0), block = seen.look.blocks[0]!;
			expect(block.foot - block.top, "premise: taller than the pane").toBeGreaterThan(seen.look.pane.foot - seen.look.pane.top);
			once(seen);
			expect(Math.abs(block.top - seen.look.pane.top)).toBeLessThanOrEqual(1.5);
		});
	});

	it("only the pane it was put in from moves", async () => {
		await note({ panes: 2, height: 340 }, async (call) => {
			const seen = await call("insertFrom", MIDDLE, 0);
			shown(seen.look);
			once(seen);
			expect(new Set(seen.pages.map((p) => p[1])), "the other pane's page").toEqual(new Set([0]));
		});
	});
});

describe("the page stays", () => {
	it("the whole new block shows over the row a zoom has just held: not one px", async () => {
		await note({ infinite: true }, async (call) => {
			expect(await call("zoom", 0.5), "premise: zoomed").toBeCloseTo(0.5, 5);
			const seen = await call("insertFrom", FIRST, null);
			expect(new Set(seen.pages.map((p) => p[0])).size, `the page's places: ${seen.pages.map((p) => p[0]).join(" ")}`).toBe(1);
			expect(shown(seen.look).foot, "premise: over the pane's middle, where the buttons hold").toBeLessThan(middle(seen.look.pane));
		});
	});
	it.each([["in the first pane of the note", 21, 0], ["in the middle of the note", MIDDLE, -1]] as const)("the whole new block shows %s: not one px, and one Undo takes it out", async (_name, line, down) => {
		await note({}, async (call) => {
			let at: number = down;
			if (at < 0) {
				at = (await call("insertFrom", line, 0)).look.blocks[0]!.top - 300;
				await call("undo");
			}
			const seen = await call("insertFrom", line, at);
			shown(seen.look);
			expect(new Set(seen.pages.map((p) => p[0])).size, `the page's places: ${seen.pages.map((p) => p[0]).join(" ")}`).toBe(1);
			expect((await call("undo")).blocks).toHaveLength(0);
		});
	});
});
