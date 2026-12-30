import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import css from "../../styles.css?raw";
import type { BlockUnderInkApi, Look, Mount } from "./blockUnderInkPage";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";
import { decodePng } from "./pngInk";

const APP_CSS = `*, *::before, *::after { box-sizing: border-box; }
body { margin: 0; background: #fff; color: #222; --text-normal: #222; --text-faint: #ababab; --scrollbar-width: 12px; }
.view-content>.markdown-source-view.mod-cm6>.cm-editor>.cm-scroller{padding:32px}
body.styled-scrollbars ::-webkit-scrollbar { width: 12px; height: 12px; background-color: transparent; }`;

const ROW = 15;
const ID = "6128f6fb-7e34-43f0-8a01-a8b1e74098b9";
const NOTE = ["---", `handwriting-page-id: ${ID}`, "---", "The first words of the note.", "", "A paragraph over the ink.", "", "", "", "", "", "The words under the ink.", "", "The last words."].join("\n");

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

async function note(o: Partial<Mount>, run: (call: Call, opened: Look, page: Page) => Promise<void>): Promise<void> {
	const context = await browser.newContext({ viewport: { width: 1200, height: 760 * (o.panes ?? 1) }, deviceScaleFactor: 2 });
	try {
		const page = await context.newPage();
		await page.setContent(`<!doctype html><body class="theme-light styled-scrollbars"></body>`);
		await page.addStyleTag({ content: APP_CSS + REAL_OBSIDIAN_CSS + css });
		await page.addScriptTag({ content: script });
		const call: Call = (fn, ...args) => page.evaluate(([f, a]) => (window as unknown as { underInk: Record<string, (...x: unknown[]) => unknown> }).underInk[f as string]!(...(a as unknown[])), [fn, args] as const) as never;
		const opened = await call("mount", { files: { "Note.md": NOTE }, auto: true, ...o });
		await run(call, opened, page);
		expect((await call("look")).errors, "page errors").toEqual([]);
	} finally {
		await context.close();
	}
}

async function painted(page: Page, look: Look): Promise<{ top: number; foot: number; px: number }> {
	const d = decodePng(await page.screenshot({ clip: { x: look.corner.x - 20, y: look.corner.y, width: 330, height: 640 } }));
	let top = Infinity, foot = -Infinity, px = 0;
	for (let y = 0; y < d.height; y++) for (let x = 0; x < d.width; x++) {
		const i = (y * d.width + x) * d.channels;
		if (!(d.px[i]! > 130 && d.px[i + 1]! < 110 && d.px[i + 2]! < 110)) continue;
		px++;
		top = Math.min(top, y);
		foot = Math.max(foot, y + 1);
	}
	return { top, foot, px };
}

const top = (l: Look, n: number): number => l.lines.find((x) => x.n === n)!.top;
const words = (l: Look): number => l.lines.find((x) => x.text.startsWith("The words under"))!.top;
const down = (x: number, y0: number, y1: number): number[][] => Array.from({ length: 13 }, (_, i) => [x + (i % 2) * 6, y0 + ((y1 - y0) * i) / 12]);
const above = (l: Look): number[][][] => [
	Array.from({ length: 12 }, (_, i) => [20 + i * 8, top(l, 9) + (i % 2 ? 24 : 4)]),
	Array.from({ length: 12 }, (_, i) => [130 + i * 6, top(l, 10) + (i % 2 ? 12 : -8)]),
	down(150, top(l, 10), top(l, 11) + 7),
];

async function expectStill(page: Page, was: { look: Look; paint: { top: number; foot: number; px: number } }, now: Look, what: string): Promise<void> {
	expect(now.strokes.map((s) => s.id), `${what}: the note's own strokes`).toEqual(was.look.strokes.map((s) => s.id));
	for (const [i, s] of now.strokes.entries()) {
		expect(s.top, `${what}: stroke ${i + 1}`).toBeCloseTo(was.look.strokes[i]!.top, 1);
		expect(s.foot, `${what}: stroke ${i + 1}`).toBeCloseTo(was.look.strokes[i]!.foot, 1);
	}
	const seen = await painted(page, now);
	expect(seen.top, `${what}: painted from`).toBe(was.paint.top);
	expect(seen.foot, `${what}: painted to`).toBe(was.paint.foot);
	expect(Math.abs(seen.px - was.paint.px), `${what}: ${seen.px} px of ink, ${was.paint.px} before`).toBeLessThanOrEqual(was.paint.px * 0.03);
}
async function written(call: Call, opened: Look, page: Page): Promise<{ look: Look; paint: { top: number; foot: number; px: number }; kept: { ties: string; strokes: string } }> {
	const look = await call("write", above(opened));
	expect(look.strokes, "premise: written on the note").toHaveLength(3);
	expect(look.groups.length, "premise: attached").toBeGreaterThan(0);
	expect(look.groups.every((g) => g.from >= NOTE.indexOf("The words under")), "premise: to the words under it").toBe(true);
	return { look, paint: await painted(page, look), kept: await call("kept") };
}

describe("a handwriting block put in on the blank line under a line of ink", () => {
	it.each([
		["by the command", { infinite: false }, "command"],
		["by the row in the right-click menu, Infinite canvas on", { infinite: true }, "menu"],
	] as const)("%s: the ink stays, the words go down, a second block and a block that grows too", async (_name, o, by) => {
		await note(o, async (call, opened, page) => {
			const was = await written(call, opened, page);
			const one = await call("insert", 11, by);
			expect(one.blocks, "premise: one block").toHaveLength(1);
			expect(one.blocks[0]!.top, "premise: at the blank line under the ink").toBeCloseTo(top(opened, 11), -1);
			expect(words(one), "the words go down").toBeGreaterThan(words(opened) + 2 * ROW);
			await expectStill(page, was, one, "one block");
			const two = await call("insert", 11, by);
			expect(two.blocks, "premise: two blocks").toHaveLength(2);
			await expectStill(page, was, two, "two blocks");
			const tall = two.blocks[0]!.foot - two.blocks[0]!.top, grown = await call("writeInBlock", 0, down(500, tall / 2, tall + 40));
			expect(grown.blocks[0]!.foot - grown.blocks[0]!.top, "premise: the block grew").toBeGreaterThan(tall + ROW);
			await expectStill(page, was, grown, "the block grown");
		});
	});

	it("each Undo takes back one step, the last one gives the ties back exactly; Redo lets the ink go again", async () => {
		await note({}, async (call, opened, page) => {
			const was = await written(call, opened, page);
			await call("insert", 11);
			const after = await call("kept");
			await call("insert", 11);
			const one = await call("undo");
			expect(one.blocks).toHaveLength(1);
			expect(await call("kept")).toEqual(after);
			const none = await call("undo");
			expect(none.blocks).toHaveLength(0);
			expect(await call("kept")).toEqual(was.kept);
			await expectStill(page, was, none, "after Undo");
			const again = await call("redo");
			expect(again.blocks).toHaveLength(1);
			expect(await call("kept")).toEqual(after);
			await expectStill(page, was, again, "after Redo");
		});
	});

	it("the tail over the block's top edge stays the note's ink, whole, beside a line written in the block there, and in the note opened again", async () => {
		let files: Record<string, string> = {}, was: Awaited<ReturnType<typeof written>> | null = null;
		await note({}, async (call, opened, page) => {
			was = await written(call, opened, page);
			const one = await call("insert", 11);
			expect(one.ink!.foot, "premise: the tail hangs over the block's edge").toBeGreaterThan(one.blocks[0]!.top + 4);
			const wrote = await call("writeInBlock", 0, Array.from({ length: 12 }, (_, i) => [20 + i * 18, 11 + (i % 2) * 5]));
			expect(wrote.blocks[0]!.ink, "the new line is the block's").toBe(1);
			await expectStill(page, was, wrote, "a line in the block");
			files = await call("files");
		});
		await note({ files }, async (call, opened, page) => {
			expect(opened.blocks, "opened again").toHaveLength(1);
			await expectStill(page, was!, opened, "opened again");
			expect((await call("look")).groups).toEqual([]);
		});
	});

	it("the bin takes the block out later: the ink stays, with no tie", async () => {
		await note({}, async (call, opened, page) => {
			const was = await written(call, opened, page);
			await call("insert", 11);
			const out = await call("bin", 0);
			expect(out.blocks).toHaveLength(0);
			expect(words(out)).toBeCloseTo(words(opened), 1);
			expect(out.groups).toEqual([]);
			await expectStill(page, was, out, "after the bin");
		});
	});

	it("a second pane on the note shows the same, before and after the block is written in and comes there too", async () => {
		await note({ panes: 2 }, async (call, opened, page) => {
			const was = await written(call, opened, page);
			await expectStill(page, was, await call("insert", 11), "this pane");
			await expectStill(page, was, await call("look", 1), "the other pane");
			await call("writeInBlock", 0, down(500, 20, 85));
			await expectStill(page, was, await call("wait", 2500), "this pane, the block written in");
			const other = await call("look", 1);
			expect(other.blocks, "premise: the block shows there too").toHaveLength(1);
			await expectStill(page, was, other, "the other pane, the block written in");
		});
	});

	it("a line under a row of words, tied to that row, stays there and keeps its tie", async () => {
		await note({}, async (call, opened) => {
			const y = top(opened, 7) - 1, look = await call("write", [Array.from({ length: 12 }, (_, i) => [20 + i * 8, y + (i % 2)])]);
			const at = NOTE.indexOf("A paragraph over"), tied = look.groups.map((g) => g.from);
			expect(tied.map((from) => from >= at && from < NOTE.indexOf("\n", at)), "premise: tied to the row over it").toEqual([true]);
			const one = await call("insert", 7);
			expect(one.blocks).toHaveLength(1);
			expect(one.groups.map((g) => [g.from, g.follows])).toEqual([[tied[0], true]]);
			expect(one.ink!.top).toBeCloseTo(look.ink!.top, 1);
		});
	});

	it.each([1, 2])("an underline and a full stop just under the place stay with their word, the next line written there goes down: the note at zoom %s", async (k) => {
		await note({ infinite: k !== 1 }, async (call, opened) => {
			const at = top(opened, 11) - 1, word = (x: number, y0: number, y1: number) => Array.from({ length: 12 }, (_, i) => [x + i * 7, i % 2 ? y1 : y0]);
			for (const s of [word(20, at - 24, at - 4), word(20, at + 2, at + 3), Array.from({ length: 6 }, (_, i) => [118 + (i % 2) * 2, at - 1 + i * 0.8]), word(160, at + 2, at + 11)]) await call("write", [s]);
			expect(await call("zoom", k), "premise: zoomed").toBeCloseTo(k, 5);
			const saved = async () => { const { ties, strokes } = await call("kept"); return { ties: (JSON.parse(ties) as { id: string }[]).sort((a, b) => (a.id < b.id ? -1 : 1)), strokes }; };
			const was = await call("look"), kept = await saved();
			expect(was.groups.map((g) => [g.n, g.from >= NOTE.indexOf("The words under")]), "premise: a tie each, to the words under them").toEqual([[1, true], [1, true], [1, true], [1, true]]);
			const one = await call("insert", 11), moved = words(one) - words(was);
			expect(moved, "premise: the words go down").toBeGreaterThan(2 * ROW * k);
			for (const [i, by] of [0, 0, 0, moved].entries()) expect(one.strokes[i]!.top - was.strokes[i]!.top, `stroke ${i + 1}`).toBeCloseTo(by, 1);
			expect(one.groups).toHaveLength(1);
			const back = await call("undo");
			for (const [i, s] of back.strokes.entries()) expect(s.top, `stroke ${i + 1} after Undo`).toBeCloseTo(was.strokes[i]!.top, 1);
			expect(await saved()).toEqual(kept);
		});
	});

	it.each([["on the blank line over the closed heading", 5], ["on the closed heading itself", 6]] as const)("ink tied to words in a closed section, the cursor %s: opened again, it stands at its words", async (_name, caret) => {
		const files = { "Note.md": NOTE.replace("A paragraph over", "## The part over") };
		await note({ files }, async (call, opened, page) => {
			const was = await written(call, opened, page), shut = await call("fold", 6, 12);
			expect(shut.ink!.top, "premise: shown up at the heading").toBeLessThan(was.look.ink!.top - 2 * ROW);
			await call("insert", caret);
			const { ties, strokes } = await call("kept"), tied = (JSON.parse(ties) as { shown?: object }[]).map((a) => ({ ...a, shown: undefined }));
			expect([tied, strokes], "the ties and the ink").toEqual([JSON.parse(was.kept.ties), was.kept.strokes]);
			const open = await call("fold"), moved = words(open) - words(was.look);
			expect(open.blocks).toHaveLength(1);
			expect(moved, "premise: the words stand under the block").toBeGreaterThan(2 * ROW);
			for (const [i, s] of open.strokes.entries()) expect(s.top - was.look.strokes[i]!.top, `stroke ${i + 1}`).toBeCloseTo(moved, 1);
			expect(Math.abs((await painted(page, open)).px - was.paint.px), "painted whole").toBeLessThanOrEqual(was.paint.px * 0.03);
		});
	});

	const HOME = { width: 1160, font: 10 }, SPLIT = { width: 580 }, LARGER = { font: 13 };
	it.each([
		["a split, the text wraps more there", "there", 70, SPLIT, true],
		["a split, the text wraps more there", "back home", 70, SPLIT, true],
		["a split, the text wraps more there", "there", 0, SPLIT, true],
		["a split, the text wraps more there", "there", 2, SPLIT, true],
		["a split, the text wraps more there", "back home", 0, SPLIT, true],
		["a split, the text wraps more there", "back home", 2, SPLIT, true],
		["a split, the text wraps no more there", "there", 70, SPLIT, false],
		["a split, the text wraps no more there", "back home", 70, SPLIT, false],
		["larger text", "there", 70, LARGER, false],
		["larger text", "back home", 70, LARGER, false],
	] as const)("one line, its first word tied in the whole pane, its second in %s, the insert %s after %s frames: whole", async (_name, where, frames, there, wraps) => {
		const text = wraps ? NOTE.replace("of the note.", `of the note. ${"They go on for a while and wrap over some rows. ".repeat(11)}`) : NOTE;
		await note({ files: { "Note.md": text } }, async (call, opened) => {
			const word = (x: number, y: number) => Array.from({ length: 12 }, (_, i) => [x + i * 8, y + (i % 2 ? 20 : 0)]);
			const k = "font" in there ? there.font / HOME.font : 1, sizeOf = (r: object) => (r === there ? k : 1);
			const stand = (l: Look, r: object): number[] => l.strokes.map((s) => (s.top - words(l)) / sizeOf(r));
			const one = await call("write", [word(20, top(opened, 9) + 4)]), over = await call("room", there), two = await call("write", [word(130, over.strokes[0]!.top / k)]);
			expect(two.groups.map((g) => [g.n, g.from]), "premise: a tie each, to the words under them").toEqual([[1, text.indexOf("The words under")], [1, text.indexOf("The words under")]]);
			expect(two.strokes[1]!.top, "premise: side by side").toBeCloseTo(two.strokes[0]!.top, 0);
			const now = where === "there" ? there : HOME, other = where === "there" ? HOME : there, goes = wraps || k !== 1;
			if (frames !== 70 && where === "there") await call("room", HOME);
			const was = frames === 70 ? await call("room", now) : null, put = was ? await call("insert", 11) : await call("room", now, frames, 11);
			expect(put.blocks).toHaveLength(1);
			for (const [l, r] of [[put, now], [await call("room", other), other]] as const) {
				expect((l.strokes[1]!.top - l.strokes[0]!.top) / sizeOf(r), "side by side").toBeCloseTo((two.strokes[1]!.top - two.strokes[0]!.top) / k, 0);
				expect(l.groups).toHaveLength(goes ? 2 : 0);
				if (goes) for (const at of stand(l, r)) expect(Math.abs(at - stand(one, HOME)[0]!), "at its words").toBeLessThan(1);
			}
			if (was && !goes) for (const [i, s] of put.strokes.entries()) expect(s.top, "stays").toBeCloseTo(was.strokes[i]!.top, 1);
		});
	});

	it.each([["there: both go down", SPLIT, [1, 1]], ["back in the whole pane: the upper one stays, the lower one goes down", HOME, [0, 1]]] as const)("two lines, the upper one tied in the whole pane, the lower one in a split where the text wraps more, the insert %s", async (_name, now, goes) => {
		const text = NOTE.replace("of the note.", `of the note. ${"They go on for a while and wrap over some rows. ".repeat(11)}`), at = text.indexOf("The words under");
		await note({ files: { "Note.md": text } }, async (call, opened) => {
			const word = (y: number) => Array.from({ length: 12 }, (_, i) => [20 + i * 8, y + (i % 2 ? 12 : 0)]);
			await call("write", [word(top(opened, 9) + 6)]);
			const over = await call("room", SPLIT), both = await call("write", [word(over.strokes[0]!.top + 15)]);
			expect(both.groups.map((g) => [g.n, g.from]), "premise: a tie each, to the words under them").toEqual([[1, at], [1, at]]);
			const was = await call("room", now), put = await call("insert", 11), down = words(put) - words(was);
			expect(was.strokes[1]!.top - was.strokes[0]!.top, "premise: one under the other").toBeCloseTo(15, 0);
			expect(put.blocks).toHaveLength(1);
			expect(down, "premise: the words go down").toBeGreaterThan(2 * ROW);
			for (const [i, s] of put.strokes.entries()) expect(s.top - was.strokes[i]!.top, `line ${i + 1}`).toBeCloseTo(goes[i]! * down, 1);
			expect(put.groups).toHaveLength(goes[0] + goes[1]);
			for (const [i, s] of (await call("undo")).strokes.entries()) expect(s.top, `line ${i + 1} after Undo`).toBeCloseTo(was.strokes[i]!.top, 1);
		});
	});

	it("a circle on a word under the block goes down with it", async () => {
		await note({}, async (call, opened) => {
			const y = words(opened), look = await call("write", [Array.from({ length: 16 }, (_, i) => [40 + 25 * Math.cos(i / 2.4), y + 6 + 9 * Math.sin(i / 2.4)])]);
			expect(look.groups, "premise: attached").toHaveLength(1);
			const one = await call("insert", 11), moved = words(one) - words(opened);
			expect(moved).toBeGreaterThan(2 * ROW);
			expect(one.groups).toHaveLength(1);
			expect(one.ink!.top - look.ink!.top).toBeCloseTo(moved, 1);
		});
	});
});

describe("a handwriting block that is there first", () => {
	it.each([["right over the words", 12], ["over the blank line over them", 11]] as const)("%s: ink on the blank line over it is not attached through it, and stays when the block grows", async (_name, at) => {
		await note({}, async (call, _opened, page) => {
			const placed = await call("place", at, 3), y = top(placed, at - 1);
			const look = await call("write", [Array.from({ length: 16 }, (_, i) => [20 + i * 8, y + (i % 2 ? 11 : 1)])]);
			expect(look.strokes, "premise: on the note").toHaveLength(1);
			expect(look.groups, "attached to nothing").toEqual([]);
			const paint = await painted(page, look), tall = look.blocks[0]!.foot - look.blocks[0]!.top;
			const grown = await call("writeInBlock", 0, down(500, tall / 2, tall + 40));
			expect(words(grown), "premise: the block grew").toBeGreaterThan(words(look) + ROW);
			await expectStill(page, { look, paint }, grown, "the block grown");
		});
	});
});
