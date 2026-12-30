import { beforeAll, afterAll, it, expect } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { chromium, type Browser } from "playwright";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";
import type { Scene } from "./tiedOncePage";

interface Run { x: number; y: number; px: number }
interface Look { word: number | null; tied: Run[]; loose: Run[] }
interface Road { unseenFirst: number; paints: number; whole: number; blits: number; blitPx: number; ms: number; most: number; calls: number }
interface Got {
	written: Look; opened: Look; nudged: Look; read: Look; road: Road; off: number;
	frames: { ms: number; tied: number[]; loose: number; px: number; index: number; pink: number; green: number }[];
	tools?: (Look & { step: string; picked: boolean; off: number })[];
	beside?: { step: string; tied: Run[]; loose: Run[]; pink: Run[]; green: Run[]; rubbed: number; off: number; far: number }[];
	others: { pink: Run[]; green: Run[] } | null; other: Look | null;
	atFile: { page: number; runs: Run[] }; moved: number[] | null; writes: number; strokes: number;
	moves: { from: number; to: number; seen: boolean; glass: number }[];
}

let browser: Browser, script: string;
beforeAll(async () => {
	const b = await build({ entryPoints: [fileURLToPath(new URL("./tiedOncePage.ts", import.meta.url))], bundle: true, write: false, format: "iife", platform: "browser",
		alias: { obsidian: fileURLToPath(new URL("./iphoneObsidianStub.ts", import.meta.url)) } });
	script = b.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
}, 180_000);
afterAll(async () => { await browser?.close(); });

async function scene<T = Got>(o: Scene): Promise<T> {
	const page = await browser.newPage({ viewport: { width: o.second ? 1840 : 920, height: 920 }, deviceScaleFactor: 2 }), errors: string[] = [];
	page.on("pageerror", (e) => errors.push(String(e.message).slice(0, 300)));
	try {
		await page.setContent(`<!doctype html><body class="theme-light" style="margin:0;background:#fff;--font-text-size:16px"></body>`);
		await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS });
		await page.addScriptTag({ content: script });
		const out = await page.evaluate((a) => (window as any).to.scene(a), o);
		expect(errors, "no error on the page").toEqual([]);
		return out as T;
	} finally { await page.close(); }
}

function once(got: Got, forced = false) {
	const { written, frames, opened } = got, one = written.tied[0]!.px, off = written.tied[0]!.y - written.word!;
	const first = frames.findIndex((f) => f.tied.length + f.loose > 0), seen = frames.slice(first);
	const changes = frames.filter((f, i) => i === 0 || JSON.stringify([f.tied, f.loose]) !== JSON.stringify([frames[i - 1]!.tied, frames[i - 1]!.loose])).map((f) => [f.ms, f.tied, f.loose]);
	const told = JSON.stringify({ road: got.road, moves: got.moves, moved: got.moved, index: frames.find((f) => f.index > 0)?.ms, off: got.off, word: [written.word, opened.word], frames: frames.length, changes });
	if (forced) expect(got.moves.some((m) => !m.seen && m.glass > 0), `premise: it moved before anybody had asked for it, ${told}`).toBe(true);
	expect(first, "the stroke is seen at all").toBeGreaterThanOrEqual(0);
	const from = (l: Look) => l.tied.map((r) => Math.round(r.y - l.word! - off));
	expect({ opened: from(opened), loose: opened.loose.length }, `1.5 s after the opening, nothing touched, ${told}`).toEqual({ opened: [0], loose: 0 });
	expect(seen.filter((f) => f.tied.length + f.loose !== 1), "frames that show the stroke twice, or not at all").toEqual([]);
	expect(seen.filter((f) => Math.abs(f.px / one - 1) > 0.2), "frames that show a part of it").toEqual([]);
	expect(got.off, "pixels a whole paint changes at that place").toBe(0);
	const ys = seen.flatMap((f) => f.tied);
	return { from, seen, told, went: Math.max(...ys) - Math.min(...ys) };
}

const CELLS: [string, Scene][] = [
	["forced: the pen's index not rebuilt before the word is found, a line put in near the top while it was away", { line: true, wait: 250, paintAt: 100, forced: true }],
	["forced: the same with the app's second scroll step, the headings getting their look late", { line: true, dressAt: 160, stepAt: 120, wait: 250, forced: true }],
	["a line put in near the top while it was away", { line: true, stepAt: 120, wait: 130 }],
	["a line put in, the headings getting their look before the ink file's answer", { line: true, dressAt: 90, stepAt: 120, wait: 130 }],
	["a line put in, the headings getting their look after the ink file's answer", { line: true, dressAt: 200, stepAt: 120, wait: 110 }],
	["no line put in, the headings getting their look late", { dressAt: 160, stepAt: 120, wait: 60 }],
	["a second pane, the headings getting their look late", { second: true, dressAt: 80 }],
	["every row read before the stroke was written, so the file's place lies far from the word", { line: true, readAll: true, dressAt: 40, wait: 100 }],
	["other tied ink and loose ink across the place the file holds", { line: true, crossed: true, stepAt: 120, wait: 130 }],
];
it.each(CELLS)("a stroke tied to a word far down stands once, on its word, in every frame from its first on: %s", async (_name, o) => {
	const got = await scene(o), { written, nudged, read } = got;
	expect([written.tied.length, written.loose.length], "premise: once on the glass before").toEqual([1, 0]);
	const off = written.tied[0]!.y - written.word!, { from, seen, told, went } = once(got, o.forced);
	if (!o.readAll) expect(went, `premise: the stroke was painted at one place and then at another, ${told}`).toBeGreaterThan(8);
	expect({ nudged: from(nudged), read: from(read) }, "after 20 px of scroll, and after a trip").toEqual({ nudged: [0], read: [0] });
	expect(got.atFile.runs.filter((r) => Math.abs(r.y - got.atFile.page - off) < 4 && Math.abs(got.moved![1]!) > 8), "at the place the file holds nothing is left").toEqual([]);
	if (got.others) {
		expect([got.others.pink.length, got.others.green.length], "the pink and the green stroke across that place, whole").toEqual([1, 1]);
		const [pink, green] = [got.others.pink[0]!.px, got.others.green[0]!.px];
		expect(seen.filter((f) => Math.abs(f.pink - pink) > 0.02 * pink || Math.abs(f.green - green) > 0.02 * green), "frames that show the ink across that place in part").toEqual([]);
	}
	if (got.other) expect({ first: from(got.other) }, "the first pane").toEqual({ first: [0] });
	expect([got.writes, got.strokes], "the page is not written, and holds each stroke once").toEqual([0, o.crossed ? 3 : 1]);
}, 90_000);

it.each<[string, Scene]>([
	["a second time after that line came", { line: true, stepAt: 120, wait: 130, again: true }],
	["for the first time after the app was started anew", { line: true, stepAt: 120, wait: 130, fresh: true }],
])("the note opened %s: the stroke once in every frame, on its word", async (name, o) => {
	const { told } = once(await scene(o));
	console.log(`OPENED ${name}: ${told}`);
}, 90_000);

it("an opening in which nothing moves: the stroke once in every frame, and no more paints than before", async () => {
	const got = await scene({ wait: 60 }), { went, told } = once(got);
	console.log(`STILL ${told}`);
	expect(went, "how far the stroke went").toBeLessThan(1);
}, 90_000);

it("the stroke that moved while the note opened, rubbed out, lassoed and drawn aside, each taken back: it stands once or not at all", async () => {
	const got = await scene({ line: true, wait: 60, tools: true }), steps = got.tools!, was = steps[0]!, one = got.written.tied[0]!.px;
	console.log(`TOOLS ${JSON.stringify(steps)}`);
	const at = (s: Look) => [...s.tied, ...s.loose].map((r) => [Math.round((r.x - was.tied[0]!.x) / 4) * 4 || 0, Math.round((r.y - was.tied[0]!.y) / 2) * 2 || 0, Math.abs(r.px / one - 1) < 0.2]);
	expect(steps.map((s) => [s.step, at(s)])).toEqual([["before", [[0, 0, true]]], ["rubbed out", []], ["taken back", [[0, 0, true]]], ["lassoed", [[0, 0, true]]],
		["drawn aside", [[120, 0, true]]], ["aside taken back", [[0, 0, true]]]]);
	expect(steps.map((s) => s.picked), "the lasso held the stroke").toEqual([false, false, false, true, false, false]);
	expect(steps.filter((s) => s.off > 0).map((s) => [s.step, s.off]), "pixels a whole paint changes").toEqual([]);
}, 90_000);

it("the stroke rubbed out beside a second tied group, whole and in part, taken out by the lasso and cut, each taken back: it stands once or not at all", async () => {
	const got = await scene({ line: true, crossed: true, stepAt: 120, wait: 130, beside: true }), steps = got.beside!, was = steps[0]!, one = was.tied[0]!.px, there = [[0, "whole"]];
	console.log(`BESIDE ${JSON.stringify(steps)}`);
	expect(steps.map((s) => [s.step, [...s.tied, ...s.loose].map((r) => [Math.round((r.y - was.tied[0]!.y) / 2) * 2 || 0, Math.abs(r.px / one - 1) < 0.05 ? "whole" : r.px < one ? "part" : "more"])])).toEqual([
		["before", there], ["rubbed out", []], ["taken back", there], ["rubbed out in part", [[0, "part"]]], ["taken back", there], ["taken out by the lasso", []], ["taken back", there],
		["cut", []], ["taken back", there]]);
	expect(steps.filter((s) => s.pink.length !== 1 || s.green.length !== 1 || Math.abs(s.pink[0]!.px / was.pink[0]!.px - 1) > 0.02 || Math.abs(s.green[0]!.px / was.green[0]!.px - 1) > 0.02).map((s) => s.step), "steps that cut the other ink").toEqual([]);
	expect(steps.filter((s) => s.rubbed > 0).map((s) => s.step), "steps with ink of any shade where the ring went").toEqual(["before", "taken back", "taken back", "taken back", "taken back"]);
	expect(steps.filter((s) => (s.step === "rubbed out in part" ? s.far : s.off) !== 0).map((s) => [s.step, s.off, s.far]), "pixels a whole paint changes, and those away from an edge").toEqual([]);
}, 90_000);

it.each([
	["200 tied strokes", { groups: 200, each: 1, loose: 0 }],
	["3,000 strokes, half of them tied, 15 to a word", { groups: 100, each: 15, loose: 1500 }],
])("the cost of an opening with a line put in, its headings' look late: %s", async (name, many) => {
	const { road, off } = await scene<{ road: Road; off: number }>({ line: true, dressAt: 60, wait: 100, many });
	console.log(`COST ${name}: ${JSON.stringify(road)}`);
	expect(off, "pixels a whole paint changes").toBe(0);
}, 90_000);
