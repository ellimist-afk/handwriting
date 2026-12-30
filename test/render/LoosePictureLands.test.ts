import { afterAll, beforeAll, expect, it } from "vitest";
import { build } from "esbuild";
import { chromium, type Browser } from "playwright";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";
import type { Under } from "./landsFromTheLiftPage";
import type { LegWith, Stood } from "./loosePictureLandsPage";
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
const HELD = "return heightsKept(view) || (left";
let browser: Browser, script = "", without = "", held = 0;
const bundle = async (plant: boolean): Promise<string> => (await build({ entryPoints: [here("./loosePictureLandsPage.ts")], bundle: true, write: false, format: "iife", platform: "browser", logLevel: "error", alias: { obsidian: here("./iphoneObsidianStub.ts") }, plugins: [{ name: "the editor as Obsidian has it", setup: (b: any) => {
	b.onLoad({ filter: /@codemirror[\\/]view[\\/]dist[\\/]index\.js$/ }, (a: any) => {
		let s = readFileSync(a.path, "utf8").replace(/\r\n/g, "\n");
		for (const [from, to] of OBSIDIANS) { if (s.split(from).length !== 2) throw new Error(`not once in the editor: ${from}`); s = s.replace(from, () => to); }
		return { contents: s, loader: "js", resolveDir: a.path.replace(/[\\/][^\\/]+$/, "") };
	});
	if (plant) b.onLoad({ filter: /src[\\/]inline[\\/]InkOverlayMeasureHold\.ts$/ }, (a: any) => {
		const s = readFileSync(a.path, "utf8"); held = s.split(HELD).length - 1;
		return { contents: s.replace(HELD, () => "return (left"), loader: "ts", resolveDir: a.path.replace(/[\\/][^\\/]+$/, "") };
	});
} }] })).outputFiles[0]!.text;
beforeAll(async () => { script = await bundle(false); without = await bundle(true); browser = await chromium.launch({ headless: true, ignoreDefaultArgs: ["--hide-scrollbars"] }); }, 180_000);
afterAll(async () => { await browser?.close(); });

type Ask = <T = any>(m: string, ...a: unknown[]) => Promise<T>;
type Form = "PC" | "iPad";
type Note = { lines: number; ink: [number, number][]; picture: [x: number, y: number, wide: number, high: number] };
const PANE = 700, LAST = 640, OUT = .6, r2 = (v: number): number => Math.round(v * 100) / 100;
const high = (lines: number): number => 48 * lines - 24;
const textOf = (lines: number): string => Array.from({ length: lines }, (_, i) => (i === lines - 1 ? "till it is still" : `Row ${i + 1}: warm mammoths swam among mossy commons while women hummed, and the rest went home by the mill${i % 3 ? "" : " and"}.`)).join("\n");
const long = (lines: number, under = 34): Note => ({ lines, ink: [[500, high(lines) - 60], [500, high(lines) + under]], picture: [620, high(lines) - 160, 120, 90] });

async function open(form: Form, note: Note, body: (ask: Ask) => Promise<void>, page = script): Promise<void> {
	const p = await browser.newPage({ viewport: { width: 960, height: 960 }, hasTouch: true }), errors: string[] = [];
	p.on("pageerror", e => errors.push(e.message.slice(0, 200)));
	try {
		await p.setContent('<!doctype html><body class="theme-light"></body>');
		await p.addStyleTag({ content: css + REAL_OBSIDIAN_CSS + "body{margin:0;background:#fff;overflow:hidden}.cm-content{letter-spacing:calc(8.796875px - 1ch)}" }); await p.addScriptTag({ content: page });
		const ask: Ask = <T>(m: string, ...a: unknown[]): Promise<T> => p.evaluate(([m, a]) => (window as any).room[m](...a), [m, a] as const) as Promise<T>;
		await ask("form", form === "iPad");
		await ask("mountWith", { text: textOf(note.lines), lines: note.lines, inkTo: 0, paneH: PANE, wide: 1500, wrap: true, canvas: false, above: 40 }, note.ink);
		expect(Math.abs(await ask<number>("walk") - high(note.lines)), "premise: the editor has read every line, all two rows high").toBeLessThan(2);
		await ask("putPicture", ...note.picture); await ask("rest", 30);
		const was = await ask<string>("inFile");
		await body(ask);
		const points = (s: string): unknown => JSON.parse(s).map((k: any) => [k.id, k.pts ?? k.points, k.bbox]);
		expect(points(await ask<string>("inFile")), "the strokes in the note's file").toEqual(points(was));
		expect(errors).toEqual([]);
	} finally { await p.close(); }
}
const underTheEnd = async (ask: Ask, lines = LAST): Promise<Under> => { const { height, client } = await ask<Read>("read"); return ask<Under>("lineAt", height - client / OUT + .75 * client / 2 * (1 / OUT - 1)); };
const nearTheEnd = async (ask: Ask): Promise<Under> => { await underTheEnd(ask); const now = await ask<Look>("look"); return ask<Under>("lineAt", now.scroll[1] - (await ask<number>("middleOfThePane") - now.lines[LAST]!) + 180); };
const besideInk = async (ask: Ask): Promise<Under> => ({ ...await ask<Under>("loose", high(LAST) + 240), line: LAST });

function went(from: Stood, to: Stood, k: number): { words: number; picture: number; apart: number } {
	const line = Math.max(...Object.keys(from.lines).map(Number).filter(n => n in to.lines));
	return { words: r2(to.lines[line]! - from.lines[line]!), picture: r2(to.picture - from.picture), apart: r2((to.lines[line]! - to.picture) / k) };
}
type Lift = { lift: string; k: number; at: ReturnType<typeof went>[]; left: LegWith };
async function legs(ask: Ask, u: Under, name: string, to: readonly number[]): Promise<Lift[]> {
	const out: Lift[] = [];
	for (const [i, k] of to.entries()) {
		const l = await ask<LegWith>("legWith", k, u), { last, lift, half, rest } = l.stood, at = [lift, half, rest].map(s => went(last, s, k));
		console.log(`LOOSE ${name}, lift ${i + 1}, to ${k}: ${at.map((a, j) => `${["at the lift", "half a second later", "at rest"][j]} words ${a.words}, picture ${a.picture} px`).join("; ")}; the last line ${at[2]!.apart} px under the picture; scroll ${r2(l.rest.scroll)} of ${r2(l.rest.range)}, pan ${r2(l.rest.pan)}`);
		out.push({ lift: `lift ${i + 1}, to ${k}`, k, at, left: l });
	}
	return out;
}
const BY_ROWS = 14;
const ACTS: [string, Form, Note, (ask: Ask, lines?: number) => Promise<Under>][] = [
	["the last words over the pane, PC", "PC", long(LAST), underTheEnd], ["the last words over the pane, iPad", "iPad", long(LAST), underTheEnd], ["the last words in the pane", "PC", long(LAST), nearTheEnd],
	["a note half as long", "PC", long(LAST / 2), underTheEnd], ["the fingers beside loose ink", "PC", long(LAST, 240), besideInk],
];
it.each(ACTS)("two fingers under the last words, out to 60 percent and back, twice, %s: the words stay at each lift, the picture goes by no more than the rows' rounding, and is by them as before at 100 percent", (name, form, note, place) => open(form, note, async ask => {
	for (const { lift, k, at } of await legs(ask, await place(ask, note.lines), name, [OUT, 1, OUT, 1])) {
		for (const { words, picture } of at) expect.soft([Math.abs(words) < 1, Math.abs(picture) < BY_ROWS], `${lift}: words ${words}, picture ${picture} px`).toEqual([true, true]);
		if (k === 1) expect.soft(Math.abs(at[2]!.apart - 136), `px the picture is off its place by the words, ${lift}`).toBeLessThan(1);
	}
}), 90_000);

it("the zoom bar, out to 60 percent and back, twice: the words stay, and at 100 percent the picture is where it was", () => open("PC", long(LAST), async ask => {
	await underTheEnd(ask);
	const mid = await ask<number>("middleOfThePane"), at = async (k: number): Promise<[number, number]> => { const s = await ask<Stood>("stoodNow"); return [(s.lines[LAST]! - mid) / k, (s.picture - mid) / k]; }, first = await at(1), all: number[][] = [];
	for (const k of [OUT, 1, OUT, 1]) { await ask("zoom", k, "the zoom bar"); const now = await at(k); all.push([k, r2(now[0] - first[0]), r2(now[1] - first[1])]); }
	console.log(`LOOSE the zoom bar [zoom, words, picture, px of 100 percent off their places at first] ${JSON.stringify(all)}`);
	for (const [k, words, picture] of all as [number, number, number][]) expect.soft([Math.abs(words) < 4, Math.abs(picture) < (k === 1 ? 4 : BY_ROWS)], `${k}: words ${words}, picture ${picture} px`).toEqual([true, true]);
}), 90_000);

it("control: with the words not held where the heights were kept, they go", () => open("PC", long(LAST), async ask => {
	expect(held, "that stands once in the source").toBe(1);
	const all = await legs(ask, await nearTheEnd(ask), "not held", [OUT, 1]);
	expect(Math.min(...all.map(({ at }) => Math.abs(at[2]!.words))), "px the words went at each lift").toBeGreaterThan(5);
}, without), 90_000);

const END = 3150, UNDER: Note = { lines: 64, picture: [620, 5050, 120, 90], ink: [...Array.from({ length: 35 }, (_, i): [number, number] => [500, 20 + i * 90]), ...Array.from({ length: 300 }, (_, i): [number, number] => [40 + (i % 10) * 130, END + Math.floor(i / 10) * 70])] };
it.each<[Form]>([["iPad"], ["PC"]])("the fingers on the last loose ink of the page, out to 24 percent, where they leave the page past its own end, %s: it eases back to its end and rests there, the words and the picture together", form => open(form, UNDER, async ask => {
	const { height, client } = await ask<Read>("read"), k = .24, u = await ask<Under>("loose", height - client / k + .75 * client / 2 * (1 / k - 1) + PANE / 2 + 680);
	const [{ at, left }] = await legs(ask, u, `past the end, ${form}`, [k]) as [Lift];
	expect(left.asked - left.rest.range, "premise: the page was left past its end, px of the scroll").toBeGreaterThan(100);
	expect([left.rest.range - left.rest.scroll < 2.5, Math.abs(left.rest.pan) < 1], "at rest it is at its end").toEqual([true, true]);
	expect([Math.abs(at[0]!.words) < 2, Math.abs(at[0]!.picture) < 2], `right after the lift nothing has moved: ${JSON.stringify(at[0])}`).toEqual([true, true]);
	expect(Math.abs(at[2]!.words - at[2]!.picture), `px they part as it eases back: ${JSON.stringify(at[2])}`).toBeLessThan(2);
}), 90_000);
