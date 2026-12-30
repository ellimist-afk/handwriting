import { afterAll, beforeAll, expect, it } from "vitest";
import { build } from "esbuild";
import { chromium, type Browser } from "playwright";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";
import type { At, Leg, Under } from "./landsFromTheLiftPage";
import type { Read } from "./regularNoteRoomPage";
import type { Look } from "./zoomTextOutPage";

const here = (f: string) => fileURLToPath(new URL(f, import.meta.url));
const OBSIDIANS: [string, string][] = [
	["if (!this.inView && !this.scrollTarget && !inWindow(view.dom))", "if (!this.inView)"],
	["let { scrollAnchorPos, scrollAnchorHeight } = this.viewState;", "let { scrollAnchorPos, scrollAnchorHeight, scaleY: anchorScale } = this.viewState;"],
	["scrollAnchorHeight = block.top;\n                    }", "scrollAnchorHeight = block.top;\n                    }\n                    anchorScale = this.scaleY;"],
	["let diff = newAnchorHeight - scrollAnchorHeight;", "let diff = newAnchorHeight - scrollAnchorHeight * this.scaleY / anchorScale;"],
	["sDOM.scrollTop = scrollTop / this.scaleY;", "sDOM.scrollTop += diff / this.scaleY; scrollTop = sDOM.scrollTop * this.scaleY;"],
];
const CURE = "!settleAnchorLines.has(hold) && (end.left || linesLeft(o.view))", WITHOUT = "!settleAnchorLines.has(hold) && false && (end.left || linesLeft(o.view))", HALF = "!settleAnchorLines.has(hold) && linesLeft(o.view)";
let browser: Browser, script = "", without = "", half = "", cured = 0;
const bundle = async (plant: string | null): Promise<string> => (await build({ entryPoints: [here("./landsFromTheLiftPage.ts")], bundle: true, write: false, format: "iife", platform: "browser", logLevel: "error", alias: { obsidian: here("./iphoneObsidianStub.ts") }, plugins: [{ name: "the editor as Obsidian has it", setup: (b: any) => {
	b.onLoad({ filter: /@codemirror[\\/]view[\\/]dist[\\/]index\.js$/ }, (a: any) => {
		let s = readFileSync(a.path, "utf8").replace(/\r\n/g, "\n");
		for (const [from, to] of OBSIDIANS) { if (s.split(from).length !== 2) throw new Error(`not once in the editor: ${from}`); s = s.replace(from, () => to); }
		return { contents: s, loader: "js", resolveDir: a.path.replace(/[\\/][^\\/]+$/, "") };
	});
	if (plant) b.onLoad({ filter: /src[\\/]inline[\\/]InkOverlayPinch\.ts$/ }, (a: any) => {
		const s = readFileSync(a.path, "utf8"); cured = s.split(CURE).length - 1;
		return { contents: s.replace(CURE, () => plant), loader: "ts", resolveDir: a.path.replace(/[\\/][^\\/]+$/, "") };
	});
} }] })).outputFiles[0]!.text;
beforeAll(async () => { script = await bundle(null); without = await bundle(WITHOUT); half = await bundle(HALF); browser = await chromium.launch({ headless: true, ignoreDefaultArgs: ["--hide-scrollbars"] }); }, 180_000);
afterAll(async () => { await browser?.close(); });

type Ask = <T = any>(m: string, ...a: unknown[]) => Promise<T>;
const PANE = 700, LAST = 640, high = (lines: number): number => 48 * lines - 24, OUT = .6, ink = (lines: number): [number, number][] => [[500, high(lines) - 60], [500, high(lines) + 34]];
const DOWN = 240, FOUR = [500, 320, 360, 400, 440].map((x, i): [number, number] => [x, high(LAST) + (i ? DOWN : -60)]);
const SIDE: [number, number][] = [[500, high(LAST) - 60], [500, high(LAST) + DOWN]];
const note = (lines: number): string => Array.from({ length: lines }, (_, i) => (i === lines - 1 ? "till it is still" : `Row ${i + 1}: warm mammoths swam among mossy commons while women hummed, and the rest went home by the mill${i % 3 ? "" : " and"}.`)).join("\n");
const r2 = (v: number | null): number | null => v === null ? null : Math.round(v * 100) / 100;

async function open(form: "PC" | "iPad", body: (ask: Ask) => Promise<void>, page = script, lines = LAST, strokes = ink(lines)): Promise<void> {
	const p = await browser.newPage({ viewport: { width: 960, height: 960 }, hasTouch: true }), errors: string[] = [];
	p.on("pageerror", e => errors.push(e.message.slice(0, 200)));
	try {
		await p.setContent('<!doctype html><body class="theme-light"></body>');
		await p.addStyleTag({ content: css + REAL_OBSIDIAN_CSS + "body{margin:0;background:#fff;overflow:hidden}.cm-content{letter-spacing:calc(8.796875px - 1ch)}" }); await p.addScriptTag({ content: page });
		const ask: Ask = <T>(m: string, ...a: unknown[]): Promise<T> => p.evaluate(([m, a]) => (window as any).room[m](...a), [m, a] as const) as Promise<T>;
		await ask("form", form === "iPad");
		await ask("mountWith", { text: note(lines), lines, inkTo: 0, paneH: PANE, wide: 1500, wrap: true, canvas: false, above: 40 }, strokes);
		expect(Math.abs(await ask<number>("walk") - high(lines)), "premise: the editor has read every line, all two rows high").toBeLessThan(2);
		await ask("rest", 30);
		const was = await ask<string>("inFile");
		await body(ask);
		const points = (s: string): unknown => JSON.parse(s).map((k: any) => [k.id, k.pts ?? k.points, k.bbox]);
		expect(points(await ask<string>("inFile")), "the strokes in the note's file").toEqual(points(was));
		expect(errors).toEqual([]);
	} finally { await p.close(); }
}
const underTheEnd = async (ask: Ask, lines = LAST): Promise<Under> => { const { height, client } = await ask<Read>("read"), u = await ask<Under>("lineAt", height - client / OUT + .75 * client / 2 * (1 / OUT - 1)); expect(u.line, "premise: the fingers are under the last line").toBe(lines); return u; };
const nearTheEnd = async (ask: Ask): Promise<Under> => {
	const { line } = await underTheEnd(ask), now = await ask<Look>("look"), u = await ask<Under>("lineAt", now.scroll[1] - (await ask<number>("middleOfThePane") - now.lines[line!]!) + 180), then = await ask<Look>("look");
	expect(Math.abs(await ask<number>("middleOfThePane") - then.lines[LAST]! - 180), "premise: the fingers are 180 px under the last line's top").toBeLessThan(2);
	return u;
};
const besideInk = async (ask: Ask): Promise<Under> => {
	const u = await ask<Under>("loose", high(LAST) + DOWN), far = u.from[0] - 4;
	expect([far >= 24, 2 * far < DOWN], `premise: the ink is ${far} px to the side, over a row and under half as far as the words`).toEqual([true, true]);
	return { ...u, line: LAST };
};
async function rounds(ask: Ask, u: Under, name: string, times = 2): Promise<{ lift: string; off: number; ink: number | null; left: boolean }[]> {
	const out: { lift: string; off: number; ink: number | null; left: boolean }[] = [];
	let before = await ask<boolean>("linesLeft");
	for (let i = 0; i < 2 * times; i++) {
		const k = i % 2 ? 1 : OUT, l = await ask<Leg>("leg", k, u), by = (a: At): number => a.held - l.last.held, off = [...l.way, by(l.lift), by(l.half), by(l.rest)].reduce((a, b) => !(Math.abs(b) <= Math.abs(a)) ? b : a, 0);
		const now = await ask<boolean>("linesLeft"), left = now || before, said = now ? "lines left" : before ? "lines read that were left before" : "every line read";
		before = now;
		out.push({ lift: `lift ${i + 1}, to ${k}`, off, ink: l.rest.ink, left });
		console.log(`LONG ${name}, lift ${i + 1}, to ${k}: at the lift ${r2(by(l.lift))}, at most ${r2(off)}, at rest ${r2(by(l.rest))} px; ${said}; the last line at ${r2(l.last.end)} then ${r2(l.rest.end)}; the ink under the fingers ${r2(l.rest.ink)}; scroll ${r2(l.last.scroll)} then ${r2(l.rest.scroll)} of ${r2(l.rest.range)}, pan ${r2(l.rest.pan)}`);
	}
	return out;
}

it.each(["PC", "iPad"] as const)("%s: two fingers under the last words, out to 60 percent and back, twice: the words stay at each lift", form => open(form, async ask => {
	for (const r of await rounds(ask, await underTheEnd(ask), form)) expect.soft(Math.abs(r.off), `px the last line went at ${r.lift}`).toBeLessThan(1);
}), 90_000);

it("the last words in the pane too, the stroke between them and the fingers, three times: the words stay at each lift", () => open("PC", async ask => {
	for (const r of await rounds(ask, await nearTheEnd(ask), "words in the pane", 3)) expect.soft(Math.abs(r.off), `px the last line went at ${r.lift}`).toBeLessThan(1);
}), 90_000);

it("a note half as long, three times: the words stay at each lift with lines left before or after it, and go by the browser's rounding at the others", () => open("PC", async ask => {
	const all = await rounds(ask, await underTheEnd(ask, LAST / 2), "half as long", 3);
	expect(all.some(r => r.left), "premise: a landing left lines").toBe(true);
	for (const r of all) expect.soft(Math.abs(r.off), `px the last line went at ${r.lift}, ${r.left ? "lines left before or after it" : "every line read"}`).toBeLessThan(r.left ? 4 : 7);
}, script, LAST / 2), 90_000);

it("the zoom bar, out to 60 percent and back, twice: the words stay", () => open("PC", async ask => {
	const { line } = await underTheEnd(ask), mid = await ask<number>("middleOfThePane"), at = (l: Look): number => (l.lines[line!]! - mid) / l.k, first = at(await ask<Look>("look"));
	for (let i = 0; i < 4; i++) {
		const now = at(await ask<Look>("zoom", i % 2 ? 1 : OUT, "the zoom bar"));
		console.log(`LONG zoom bar, ${i % 2 ? 1 : OUT}: the last line ${r2(now - first)} px of 100 percent from its place`);
		expect.soft(Math.abs(now - first), `px of 100 percent the last line went, step ${i + 1}`).toBeLessThan(4);
	}
}), 90_000);

it("the fingers level with the stroke and further from it than from the words: the words stay", () => open("PC", async ask => {
	const u = await ask<Under>("loose", high(LAST) + 34);
	expect(u.from[0], "premise: the stroke is further to the side than the words are up").toBeGreaterThan(38);
	for (const r of await rounds(ask, { ...u, line: LAST }, "words nearer")) expect.soft(Math.abs(r.off), `px the last line went at ${r.lift}`).toBeLessThan(1);
}), 90_000);

it("the fingers beside loose ink and not on it, the words more than twice as far: the words stay", () => open("PC", async ask => {
	for (const r of await rounds(ask, await besideInk(ask), "beside the ink")) expect.soft(Math.abs(r.off), `px the last line went at ${r.lift}`).toBeLessThan(1);
}, script, LAST, SIDE), 90_000);

it("the fingers on loose ink, 240 px under the words: the ink stays", () => open("PC", async ask => {
	const u = await ask<Under>("loose", high(LAST) + DOWN), side = 440 - u.from[0];
	expect([side > 316, side < 476], "premise: the fingers are on one of the four strokes").toEqual([true, true]);
	for (const r of await rounds(ask, u, "on the ink")) {
		expect.soft(Math.abs(r.off), `px the paper went at ${r.lift}`).toBeLessThan(1);
		expect.soft(r.ink === null ? "gone" : Math.abs(r.ink) < 1.5 ? "there" : r2(r.ink), `the ink under the fingers after ${r.lift}`).toBe("there");
	}
}, script, LAST, FOUR), 90_000);

it.each([["the words 400 px over the fingers", underTheEnd, 2, undefined], ["the words in the pane", nearTheEnd, 1, undefined], ["the fingers beside loose ink", besideInk, 1, SIDE]] as const)("control: with the cure taken out the words are gone, %s", (_, place, times, strokes) => open("PC", async ask => {
	expect(cured, "the cure stands once in the source").toBe(1);
	const all = await rounds(ask, await place(ask), "without the cure", times);
	expect(Math.max(...all.map(r => Math.abs(r.off))), "px the last line went at one of the lifts").toBeGreaterThan(1000);
}, without, LAST, strokes), 90_000);

it("control: without the half for lines the landing before had left, the words of the note half as long go", () => open("PC", async ask => {
	const all = await rounds(ask, await underTheEnd(ask, LAST / 2), "without that half");
	expect(Math.max(...all.map(r => Math.abs(r.off))), "px the last line went at one of the lifts").toBeGreaterThan(100);
}, half, LAST / 2), 90_000);
