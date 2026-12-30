import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, expect, it } from "vitest";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";
import type { Jump, Landed, Then } from "./inkAfterAJumpPage";
import type { Disk } from "./rowsAbovePage";

const here = (f: string) => fileURLToPath(new URL(f, import.meta.url));
const PAGE_CSS = `body { --file-margins: 0; --file-folding-offset: 0px; margin: 0; background: #fff; }
.markdown-source-view.mod-cm6 .cm-content>*{margin:0!important;display:block}
.cm-content>.cm-line{padding:0!important}`;
type Ask = <T = void>(what: string, ...a: unknown[]) => Promise<T>;
let script = "", browser: Browser, disk: Disk, shortDisk: Disk;

async function app<T>(then: (ask: Ask) => Promise<T>): Promise<T> {
	const context = await browser.newContext({ viewport: { width: 1000, height: 860 }, hasTouch: true });
	try {
		const page = await context.newPage(), failed: string[] = [];
		page.on("pageerror", (e) => void failed.push(e.message.slice(0, 300)));
		page.on("console", (m) => { if (m.type() === "error" && m.text().includes("andwriting")) failed.push(m.text().slice(0, 300)); });
		await page.setContent('<!doctype html><body class="theme-light"></body>');
		await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS + PAGE_CSS });
		await page.addScriptTag({ content: script });
		const out = await then(<R>(what: string, ...a: unknown[]) => page.evaluate(([what, a]) => (window as any).ra[what](...a), [what, a] as const) as Promise<R>);
		expect(failed, "premise: nothing failed in the page").toEqual([]);
		return out;
	} finally { await context.close(); }
}

const WORDS = Array.from({ length: 1500 }, (_, i) => `Row ${i + 1} of the note.`).join("\n"), INK = [4, ...Array.from({ length: 36 }, (_, i) => 160 + 4 * i), 1400];
const SHORT = WORDS.split("\n").slice(0, 40).join("\n"), SHORT_INK = Array.from({ length: 18 }, (_, i) => 4 + 2 * i);
beforeAll(async () => {
	script = (await build({ entryPoints: [here("./inkAfterAJumpPage.ts")], bundle: true, write: false, format: "iife", platform: "browser", target: "es2022", logLevel: "error", alias: { obsidian: here("./iphoneObsidianStub.ts") } })).outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
	const inked = (words: string, ink: number[]) => app(async (ask) => { await ask("open", words, {}, { how: "top", line: 1, canvas: true, rest: 300 }); return ask<Disk>("make", ink); });
	disk = await inked(WORDS, INK); shortDisk = await inked(SHORT, SHORT_INK);
}, 180_000);
afterAll(() => browser?.close());

const walk = (k: number, at: number, jump: Jump | null, then: Then, when: number[], every = false, short = false) => app(async (ask) => {
	await ask("open", short ? SHORT : WORDS, short ? shortDisk : disk, short ? { how: "top", line: 1, canvas: true, rest: 300 } : { how: "left", line: 200, canvas: true, rest: 300 }); await ask("begins");
	expect(await ask<number>("out", 0.25, 800, true), "premise: the zoom before").toBe(0.25);
	return ask<Landed>("lands", k, at, jump, then, when, every, short);
});
const tell = (what: string, w: Landed) => console.log(`JUMP ${what} | ${JSON.stringify(w)}`);
function whole(what: string, w: Landed): void {
	for (const l of w.looks) {
		expect(l.there, `premise, ${what}: old strokes whose place is in the pane`).toBeGreaterThan(6);
		expect.soft(l.seen, `${what}: of ${l.there} strokes in the pane, in the picture ${l.ms} ms later`).toBe(l.there);
		expect.soft(l.off, `${what}: the furthest of them from its place, px of the glass, ${l.ms} ms later`).toBeLessThanOrEqual(1);
	}
}

for (const [k, ms] of [[0.95, 15], [0.95, 60], [0.95, 300], [1, 15], [1, 60]] as const) it(`home from 25 percent to ${k * 100}, and ${ms} ms after the fingers let go the pane goes to the text in one go: all the ink of the pane is in the picture 0.3, 1 and 6 s later`, async () => {
	const w = await walk(k, 0.5, { ms, to: 20 }, {}, [300, 1000, 6000]), what = `${k * 100} percent, ${ms} ms`;
	tell(what, w);
	expect([w.zoom, w.went < -600, ms < 120 === w.told < 120], `premise, ${what}: the zoom, a long way in one go, told in time (${w.told} ms)`).toEqual([k * 100, true, true]);
	whole(what, w);
}, 60_000);

it("a short note, as high as the pane: from 25 percent two fingers let go at 97.5, the note rests at 100, and 60 ms after the fingers let go the pane goes to the text in one go: all its ink is in the picture 0.3, 1 and 6 s later", async () => {
	const w = await walk(0.975, 0.5, { ms: 60, to: 20 }, {}, [300, 1000, 6000], false, true);
	tell("short note, let go at 97.5 percent, 60 ms", w);
	expect([w.zoom, w.level, w.went < -600, w.told < 120, w.looks.map((l) => l.there)], `premise: at rest on 100, all 18 strokes as high as the pane before it goes, a long way in one go, told in time (${w.told} ms), all 18 in the pane then`).toEqual([100, 18, true, true, [18, 18, 18]]);
	whole("short note", w);
}, 60_000);

it("home from 25 percent to 95 with the text in the pane, and 60 ms later the pane goes 20 px: the ink of the pane is in the picture within 1 px of its place", async () => {
	const w = await walk(0.95, 0.02,{ ms: 60, by: 20 }, {}, [300, 1000]);
	tell("95 percent, 20 px", w);
	expect(w.went, "premise: how far the pane went").toBe(20);
	whole("20 px", w);
}, 60_000);

for (const k of [0.95, 1]) it(`home from 25 percent to ${k * 100}, and the pane stands: no more is painted once the landing is over, and no picture is without the ink or has it elsewhere`, async () => {
	const w = await walk(k, 0.02, null, {}, [300, 1500], true);
	tell(`${k * 100} percent, no jump`, w);
	expect(w.zoom, "premise: the zoom").toBe(k * 100);
	whole("no jump", w);
	expect(w.pictures, "premise: pictures looked at").toBeGreaterThan(5);
	expect.soft(w.blank, `of ${w.pictures} pictures after the fingers let go, without all the ink at its place`).toBe(0);
	expect.soft(w.paints.filter((p) => p.ms > 110), "paints of the ink later than 0.11 s after the fingers let go").toEqual([]);
}, 60_000);

for (const ms of [60, 200, 1500]) it(`home from 25 percent to 95, 60 ms later the pane goes to the text in one go, and ${ms} ms after that the pen writes: its stroke is seen while it is written, as the pen is lifted and later, under the pen and on its row`, async () => {
	const w = await walk(0.95, 0.5, { ms: 60, to: 20 }, { pen: ms }, []), p = w.wrote!;
	tell(`95 percent, the pen after ${ms} ms`, w);
	expect([w.told < 120, w.went < -600, p.ms < ms + 250, p.made], "premise: told in time, a long way in one go, the pen on time, one stroke").toEqual([true, true, true, 1]);
	expect.soft({ writing: p.writing, lifted: p.lifted, later: p.later }, "the stroke in the picture").toEqual({ writing: true, lifted: true, later: true });
	expect.soft(p.off, "its place from the pen's way, px of the glass").toBeLessThanOrEqual(1);
	expect.soft([null, p.row], "the row its line is of, if it has one: the one under the pen").toContain(p.line);
}, 60_000);

it("home from 25 percent to 95, the pane goes 60 ms later, and two fingers come down again 30 ms after that, zoom, and stand still for 0.3 s in it: nothing is painted while they zoom, and the ink is there once they have let go", async () => {
	const w = await walk(0.95, 0.5, { ms: 60, to: 20 }, { fingers: 30 }, [2500]);
	tell("95 percent, a new zoom", w);
	expect([w.told < 120, w.went < -600], "premise: told in time, a long way in one go").toEqual([true, true]);
	expect.soft(w.paints.filter((p) => p.zooming), "paints of the ink while the fingers were zooming").toEqual([]);
	expect.soft(w.looks[0]!.seen, "strokes in the picture after that zoom").toBe(w.looks[0]!.there);
}, 60_000);
