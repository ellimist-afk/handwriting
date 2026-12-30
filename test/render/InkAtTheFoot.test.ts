import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "esbuild";
import { chromium, type Browser, type Page } from "playwright";
import { fileURLToPath } from "node:url";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";
import type { Laid, Mount, Read, Stray } from "./regularNoteRoomPage";

const here = (f: string) => fileURLToPath(new URL(f, import.meta.url));
let script = "", browser: Browser;
beforeAll(async () => {
	script = (await build({ entryPoints: [here("./regularNoteRoomPage.ts")], bundle: true, write: false, format: "iife", platform: "browser", logLevel: "error", alias: { obsidian: here("./iphoneObsidianStub.ts") } })).outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true, ignoreDefaultArgs: ["--hide-scrollbars"] });
}, 180_000);
afterAll(async () => { await browser?.close(); });

type Step = [string, ...unknown[]];
const call = <T = Read>(p: Page, ...[m, ...a]: Step): Promise<T> => p.evaluate(([m, a]) => (window as any).room[m](...a), [m, a] as const) as Promise<T>;
type Kind = { what: string; m: Mount; spots: number[]; low: number; at60?: number };
const KINDS: Kind[] = [
	{ what: "a picture out of sight, and a table over the last lines", m: { lines: 300, inkTo: 0, paneH: 720, blocks: [[270, "picture"], [296, "table"]] }, spots: [272, 288, 290, 292, 294, 1000, 4000, 8000, 297, 298, 300], low: 7 },
	{ what: "a table out of sight, and one long line in seven", m: { lines: 300, inkTo: 0, paneH: 720, wrap: 7, blocks: [[262, "table"]] }, spots: [264, 288, 290, 292, 294, 295, 296, 297, 298, 299, 300], low: 6,
		at60: 0.55 },
];
async function note(run: (page: Page) => Promise<void>, m: Mount, spots: number[] = []): Promise<void> {
	const page = await browser.newPage({ viewport: { width: 960, height: 960 } }), errors: string[] = [];
	try {
		page.on("pageerror", e => errors.push(e.message.slice(0, 200)));
		await page.setContent('<!doctype html><body class="theme-light"></body>');
		await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS + "body{margin:0;background:#fff;overflow:hidden}" });
		await page.addScriptTag({ content: script });
		await call(page, "mount", m);
		if (spots.length) await call(page, "lay", spots);
		await run(page);
		expect(errors).toEqual([]);
	} finally { await page.close(); }
}
async function onTheirLines(page: Page, rest: string, low: number, within = 0.5, rows = within): Promise<Stray[]> {
	const all = await call<Stray[]>(page, "strays");
	expect(all.length, `${rest}: premise: strokes on drawn lines`).toBeGreaterThanOrEqual(low);
	expect(all.filter(s => Math.abs(s.off) > (s.spot < 1000 ? within : rows)), `${rest}: strokes off their lines, note px`).toEqual([]);
	return all;
}
async function painted(page: Page, rest: string, low: number): Promise<void> {
	await call(page, "bring", 300, 500);
	const seen = (await onTheirLines(page, rest, low)).filter(s => s.seen);
	expect(seen.length, `${rest}: premise: lines with ink in the pane`).toBeGreaterThanOrEqual(4);
	expect(seen.filter(s => s.ink < 20), `${rest}: strokes not painted on their lines`).toEqual([]);
}
async function fromTheEnd(page: Page, ...pen: number[]): Promise<void> {
	await call(page, "bar", 1.5);
	await call(page, "scroll", 1e6);
	const at = await call(page, "pinch", 1, 0, 0, ...pen);
	expect(at.k, "premise: back at 100 percent").toBe(1);
	expect(at.text + at.typed, "premise: the last line is above the pane").toBeLessThan(at.pane[1]);
}
async function openedAnew(page: Page, m: Mount, low: number): Promise<void> {
	const again = { file: await call<string>(page, "file"), laid: await call<Laid[]>(page, "laid") };
	await note(async next => {
		await painted(next, "opened from its file", low);
		const drawn = await call<Stray[]>(next, "strays");
		expect(drawn.filter(s => s.spot === again.laid.at(-1)!.spot).length, "premise: the stroke written last has its line drawn").toBeGreaterThan(0);
	}, { ...m, again });
}

for (const { what, m, spots, low, at60 = 0.5 } of KINDS) describe(`two fingers at the very end of a long note, its text out of the pane: ${what}`, () => {
	it("150 to 100 percent: at rest there every stroke stands on its line, and the note's file is as it was", async () => {
		await note(async page => {
			const before = await call<string>(page, "file");
			await fromTheEnd(page);
			await onTheirLines(page, "at rest at 100 percent", 6);
			await call(page, "rest");
			expect(await call<string>(page, "file"), "the note's file").toBe(before);
			await painted(page, "scrolled back at 100 percent", low);
			await call(page, "rest");
			expect(await call<string>(page, "file"), "the note's file, scrolled back").toBe(before);
		}, m, spots);
	}, 60_000);

	it("150 to 100 percent, then scrolled back: the last lines have their ink", async () => {
		await note(async page => {
			await fromTheEnd(page);
			await painted(page, "scrolled back at 100 percent", low);
		}, m, spots);
	}, 60_000);

	it("150 to 100 percent, then 150 again and scrolled back: the last lines have their ink", async () => {
		await note(async page => {
			await fromTheEnd(page);
			await call(page, "bar", 1.5);
			await painted(page, "at 150 percent, the last lines in the pane", low);
		}, m, spots);
	}, 60_000);

	it("100 to 60 percent and back, all with two fingers", async () => {
		await note(async page => {
			const before = await call<string>(page, "file");
			await call(page, "scroll", 1e6);
			await call(page, "pinch", 0.6);
			await onTheirLines(page, "at rest at 60 percent", low, at60, 6);
			await call(page, "pinch", 1);
			await onTheirLines(page, "back at 100 percent", 1);
			await painted(page, "scrolled back at 100 percent", low);
			await call(page, "rest");
			expect(await call<string>(page, "file"), "the note's file").toBe(before);
		}, m, spots);
	}, 60_000);

	it("a stroke written on the last line at that rest stands on its word after the next zoom, and when the note is opened again", async () => {
		await note(async page => {
			await fromTheEnd(page);
			await call(page, "lay", [299]);
			await onTheirLines(page, "just written", low);
			await call(page, "bar", 1.5);
			await onTheirLines(page, "zoomed once", low);
			await call(page, "bar", 1);
			await painted(page, "back at 100 percent", low);
			await openedAnew(page, m, low);
		}, m, spots);
	}, 90_000);

	it("a stroke written in the blank room at that rest keeps its place under the last line, and when the note is opened again", async () => {
		await note(async page => {
			await fromTheEnd(page);
			await call(page, "under", 300);
			await onTheirLines(page, "just written", low);
			await painted(page, "scrolled back", low);
			await call(page, "bar", 1.5);
			await onTheirLines(page, "zoomed once", low);
			await call(page, "bar", 1);
			await openedAnew(page, m, low);
		}, m, spots);
	}, 90_000);

	for (const at of [0, 1, 2, 3, 6]) it(`a stroke written ${at} frames after the fingers lift keeps its place under the last line, and when the note is opened again`, async () => {
		await note(async page => {
			await fromTheEnd(page, at, 300);
			await onTheirLines(page, "at rest at 100 percent", low);
			await painted(page, "scrolled back", low);
			await openedAnew(page, m, low);
		}, m, spots);
	}, 90_000);
});

describe("the lines' reads at the foot of a long note", () => {
	it("a stroke just made, the page scrolled to its end before the editor has read its line: it stands on its word there, and when the note is opened again", async () => {
		const { m, spots, low } = KINDS[0]!;
		await note(async page => {
			await call(page, "bar", 1.5);
			await call(page, "lay", [299], true);
			await onTheirLines(page, "at the end, at 150 percent", low);
			await call(page, "pinch", 1);
			await onTheirLines(page, "at rest at 100 percent", low);
			await openedAnew(page, m, low);
		}, m, spots);
	}, 90_000);

	it("the lines are not read at rest, nor on the way through the blank paper", async () => {
		await note(async page => {
			await call(page, "scroll", 1e6);
			const at = await call<number>(page, "boxReads");
			expect(at, "premise: lines were read").toBeGreaterThan(0);
			await call(page, "wheel", -20, 20);
			await call(page, "wheel", 20, 20);
			const rolled = await call<number>(page, "boxReads");
			await call(page, "rest", 60);
			expect({ rolled: rolled - at, rest: await call<number>(page, "boxReads") - rolled }).toEqual({ rolled: 0, rest: 0 });
		}, { lines: 300, inkTo: 7200, every: 24, paneH: 720 });
	}, 60_000);
});
