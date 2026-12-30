import { beforeAll, afterAll, it, expect } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { chromium, type Browser } from "playwright";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";

interface Rings<T> { blue: T; pink: T }
interface Step {
	step: string;
	look: { blue: number[][]; pink: number[][]; pin: string; gone: number; is: Rings<number[] | null>; right: Rings<number[]> };
	wrote: number;
	reads?: number;
	own?: { text: string; at: number[][]; is: number[] | null; kept: number[] } | null;
	saved?: { shown: Rings<number[]>; line: Rings<number[] | null>; by: number | null; pinkMoved: number; strokes: number };
}

let browser: Browser, script: string;
beforeAll(async () => {
	const b = await build({ entryPoints: [fileURLToPath(new URL("./attachTextMovesPage.ts", import.meta.url))], bundle: true, write: false, format: "iife", platform: "browser",
		alias: { obsidian: fileURLToPath(new URL("./iphoneObsidianStub.ts", import.meta.url)) } });
	script = b.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
}, 180_000);
afterAll(async () => { await browser?.close(); });

async function onPage<T>(method: "scene" | "reads", ...args: unknown[]): Promise<T> {
	const page = await browser.newPage({ viewport: { width: 1420, height: 720 }, deviceScaleFactor: 1 }), errors: string[] = [];
	page.on("pageerror", (e) => errors.push(String(e.message).slice(0, 300)));
	try {
		await page.setContent(`<!doctype html><body class="theme-light" style="margin:0;background:#fff;--font-text-size:16px"></body>`);
		await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS });
		await page.addScriptTag({ content: script });
		if (method === "reads") await page.evaluate(() => (window as any).tm.scene("open"));
		const out = await page.evaluate(([m, a]) => (window as any).tm[m](...a), [method, args] as const);
		expect(errors, "no error on the page").toEqual([]);
		return out as T;
	} finally { await page.close(); }
}

const PINK_LINE = 8;
const as = (v: number[] | null, want: number[], by: number) => (v && v.length === want.length && v.every((n, i) => Math.abs(n - want[i]!) <= by) ? want : v);
function right(all: Step[], pinkLine = PINK_LINE) {
	const pinkAt = [pinkLine, 2];
	const at = (q: number[][]) => q.map((v) => as(v, [0, 0], 3)), typed = all.filter((s) => s.step.startsWith("typed")), steps = all.filter((s) => !s.step.startsWith("typed"));
	for (const { step, look, saved } of typed) {
		expect([at(look.blue), as(look.is.blue, look.right.blue, 0.5), ...(saved ? [as(saved.shown.blue, look.right.blue, 0.5), as([saved.by ?? NaN], [look.right.blue[1]!], 1)] : [])], `the blue ring after a line typed above: ${step}`)
			.toEqual([[[0, 0]], look.right.blue, ...(saved ? [look.right.blue, [look.right.blue[1]]] : [])]);
	}
	expect(steps.map((s) => ({ step: s.step, blue: at(s.look.blue), pink: at(s.look.pink), is: { blue: as(s.look.is.blue, s.look.right.blue, 0.5), pink: s.look.is.pink },
		...(s.saved ? { kept: { blue: as(s.saved.shown.blue, s.look.right.blue, 0.5), pink: s.saved.shown.pink }, byLine: as([s.saved.by ?? NaN], [s.look.right.blue[1]!], 1), line: as(s.saved.line.pink, pinkAt, 1) } : {}) })))
		.toEqual(steps.map((s) => ({ step: s.step, blue: [[0, 0]], pink: [[0, 0]], is: s.look.right,
			...(s.saved ? { kept: s.look.right, byLine: [s.look.right.blue[1]], line: pinkAt } : {}) })));
	expect(all.map((s) => s.look.gone), "overlays taken down that still stand on the note's list").toEqual(all.map(() => 0));
}

const CELLS: [string, string, object, string[], number?][] = [
	["a second pane whose Properties block comes after its text; then a stroke, and its undo", "second pane", {}, ["open", "second pane", "written", "undone"]],
	["Source mode and back, the block gone and there again; strokes, and an undo", "source", {}, ["open", "Source", "written", "back", "written", "undone"]],
	["the pane made narrow and wide again; then a stroke", "width", {}, ["open", "narrow", "wide", "written"]],
	["both side bars gone in one frame, the pane's left edge moved and the text not; a stroke; both there again, then one of them gone and there", "side bars", {}, ["open", "both gone", "written", "both there", "one gone", "one there"]],
	["the same with Infinite canvas off", "side bars", { canvas: false }, ["open", "both gone", "written", "both there", "one gone", "one there"]],
	["the pane's top edge moved and the text not; a stroke; and back", "tab bar", {}, ["open", "gone", "written", "there"]],
	["away and back in the same tab, its Properties block gone in the frame it is measured, looked at again 2 s later; twice in a row", "again", { measured: true, twice: true }, ["open", "again", "2 s later", "once more", "2 s later"]],
	["the same, its groups looked for in the text right after that measure", "again", { measured: true, wait: 0 }, ["open", "again"]],
	["the note again in the same tab, other words standing where the pink ring's stood", "again", { pink: "other" }, ["open", "again"]],
	["a second pane, other words standing where the pink ring's stood", "second pane", { pink: "other" }, ["open", "second pane", "written", "undone"]],
	["the note again in the same tab, a line put in above the words while it was away", "again", { measured: true, longer: true }, ["open", "again"]],
	["the note again in the same tab, an empty line put in above the words and a letter taken out: as many letters before them, one line lower", "again", { measured: true, even: true }, ["open", "again"]],
	["the note again in the same tab, the blue ring tied in a table's cell", "again", { measured: true, tie: "cell" }, ["open", "again"], PINK_LINE + 2],
	["the note again in the same tab, the blue ring tied in a closed section", "again", { measured: true, tie: "closed" }, ["open", "again"]],
	["the note's name before its text, the editor drawing again between the two, in a pane whose text holds the pink ring's words", "again", { measured: true, gap: "redraw" }, ["open", "again"]],
	["the note's name before its text, the pane's width changed between the two", "again", { measured: true, gap: "width", wait: 400 }, ["open", "again"]],
	["the note's name a second before its text, automatic attach putting out the words it lit in the note before in that second", "again", { measured: true, gap: "timer" }, ["open", "again"]],
	["a copy of the note, the same letters, opened in its tab, its name before its text; then a line typed above the words", "copy", { measured: true, gap: "redraw" }, ["open", "copy", "typed"]],
	["text typed in the other note just before the link back, the editor emptied on the way, twice; then a line typed above the words, a stroke, and the note opened anew", "link back", { unsaved: true }, ["open", "back", "typed", "typed, written", "typed, opened anew"]],
	["the same with Infinite canvas off", "link back", { unsaved: true, canvas: false }, ["open", "back", "typed", "typed, written", "typed, opened anew"]],
	["the same with nothing typed in the other note", "link back", {}, ["open", "back", "typed", "typed, written", "typed, opened anew"]],
	["the editor emptied on the way back, twice; then Source mode, a stroke, and back", "link back", { unsaved: true, source: true }, ["open", "back", "Source", "written", "Live"]],
	["the same, Source mode with Infinite canvas off", "link back", { unsaved: true, source: true, canvas: false }, ["open", "back", "Source", "written", "Live"]],
	["a file that holds a wrong correction and a wrong line is right once opened", "wrong file", {}, ["open", "written"]],
];
it.each(CELLS)("each tied ring stands once at its place, on the screen and in the page: %s", async (_name, scene, o, steps, pinkLine) => {
	const got = await onPage<Step[]>("scene", scene, o);
	expect(got.map((s) => s.step)).toEqual(steps);
	right(got, pinkLine);
	if ((o as { gap?: string }).gap) expect(got[1]!.saved!.pinkMoved, "the pink ring's tie went to words of the note before").toBe(0);
	expect(got.map((s) => s.look.pin), "the pink ring's pin").toEqual(steps.map(() => "drag it to the text"));
	expect(got.filter((s) => s.wrote > 0 && !/^(written|undone|typed)/.test(s.step)).map((s) => s.step), "steps in which reading a tie alone wrote the page").toEqual([]);
}, 60_000);

it.each([
	["its Properties block gone in the frame it is measured", { measured: true, pen: true }],
	["its groups looked for in the text right after that measure", { measured: true, pen: true, wait: 0 }],
	["the block gone two frames later", { hide: 2, pen: true }],
	["other words standing where the pink ring's stood", { pink: "other", measured: true, pen: true }],
])("the note again in the same tab with the pen down on it from the first moment, %s: nothing is kept or written under the pen, and the ties are right after the lift", async (_name, o) => {
	const got = await onPage<Step[]>("scene", "again", o), [open, held, again] = got;
	expect(got.map((s) => s.step)).toEqual(["open", "pen down", "again"]);
	right([open!, again!]);
	expect(held!.saved, "the page under the pen: as it was").toEqual({ shown: { blue: [0, 0], pink: [0, 0] }, line: { blue: null, pink: null }, by: null, pinkMoved: 0, strokes: 2 });
	expect(held!.wrote, "pages written under the pen").toBe(0);
	expect([null, held!.look.right.blue], "under the pen the blue ring's correction is right or not read").toContainEqual(as(held!.look.is.blue, held!.look.right.blue, 0.5));
	expect(again!.saved!.strokes, "the pen's own stroke is in the page").toBe(3);
	expect(again!.reads!, "words read after the lift").toBeLessThanOrEqual(2);
}, 60_000);

it("automatic attach on, a line drawn through a word: it ties itself to the word and stands on it once, on the screen and in the page, after another note and back in the same tab, the pen down at each arrival, twice", async () => {
	const got = await onPage<Step[]>("scene", "automatic", { measured: true, pen: true });
	expect(got.map((s) => s.step)).toEqual(["open", "tied", "back 1", "back 2"]);
	right(got);
	expect(got.slice(1).map(({ own }) => own && { text: own.text, at: own.at.map((v) => as(v, [0, 0], 3)), is: as(own.is, [0, 0], 0.5), kept: as(own.kept, [0, 0], 0.5) }))
		.toEqual([1, 2, 3].map(() => ({ text: "word", at: [[0, 0]], is: [0, 0], kept: [0, 0] })));
}, 60_000);

it("the ties cost no more reads: none in a still pane, one camera sync and no box more in a scroll's frame", async () => {
	expect(await onPage("reads", "idle"), "30 still frames").toEqual({ boxes: 0, ranges: 0, syncs: 0 });
	const scroll = await onPage<{ boxes: number; ranges: number; syncs: number }>("reads", "scroll");
	expect(scroll.syncs, "30 scroll frames, camera syncs").toBeLessThanOrEqual(30);
	expect(scroll.boxes, "30 scroll frames, boxes: 15 a frame").toBeLessThanOrEqual(450);
	const type = await onPage<{ boxes: number; ranges: number; syncs: number }>("reads", "type");
	expect(type.syncs, "20 typed letters, camera syncs").toBeLessThanOrEqual(20);
	expect(type.boxes, "20 typed letters, boxes: three more for each measure that reads a tie").toBeLessThanOrEqual(744 + 40);
}, 60_000);
