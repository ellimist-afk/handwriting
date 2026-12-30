import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "esbuild";
import { chromium, type Browser } from "playwright";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";
import type { Back, Cut, Near, Shown, Tied } from "./inkUnderTheTextPage";
import type { Mount } from "./regularNoteRoomPage";
import type { Look } from "./zoomTextOutPage";

const here = (f: string) => fileURLToPath(new URL(f, import.meta.url));
const OBSIDIANS: [string, string][] = [
	["if (!this.inView && !this.scrollTarget && !inWindow(view.dom))", "if (!this.inView)"],
	["let { scrollAnchorPos, scrollAnchorHeight } = this.viewState;", "let { scrollAnchorPos, scrollAnchorHeight, scaleY: anchorScale } = this.viewState;"],
	["scrollAnchorHeight = block.top;\n                    }", "scrollAnchorHeight = block.top;\n                    }\n                    anchorScale = this.scaleY;"],
	["let diff = newAnchorHeight - scrollAnchorHeight;", "let diff = newAnchorHeight - scrollAnchorHeight * this.scaleY / anchorScale;"],
	["sDOM.scrollTop = scrollTop / this.scaleY;", "sDOM.scrollTop += diff / this.scaleY; scrollTop = sDOM.scrollTop * this.scaleY;"],
];
let script = "", browser: Browser;
beforeAll(async () => {
	const asObsidian = { name: "the editor as Obsidian has it", setup: (b: any) => b.onLoad({ filter: /@codemirror[\\/]view[\\/]dist[\\/]index\.js$/ }, (a: any) => {
		let s = readFileSync(a.path, "utf8").replace(/\r\n/g, "\n");
		for (const [from, to] of OBSIDIANS) { if (s.split(from).length !== 2) throw new Error(`not once in the editor: ${from}`); s = s.replace(from, () => to); }
		return { contents: s, loader: "js", resolveDir: a.path.replace(/[\\/][^\\/]+$/, "") };
	}) };
	script = (await build({ entryPoints: [here("./inkUnderTheTextPage.ts")], bundle: true, write: false, format: "iife", platform: "browser", logLevel: "error", alias: { obsidian: here("./iphoneObsidianStub.ts") }, plugins: [asObsidian] })).outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true, ignoreDefaultArgs: ["--hide-scrollbars"] });
}, 180_000);
afterAll(async () => { await browser?.close(); });

const PANE = 720, MID = 20 + PANE / 2, r1 = (v: number) => Math.round(v * 10) / 10;
const words = (lines: number): string => Array.from({ length: lines }, (_, i) => (i === lines - 1 ? "till it is still" : `Row ${i + 1}: warm mammoths swam among mossy commons while women hummed, and the rest went home by the mill${i % 3 ? "" : " and"}.`)).join("\n");
const NOTES = {
	words: { text: words(64), last: 64, end: 3150, blocks: undefined },
	pictures: { text: words(40), last: 40, end: 5150, blocks: Array.from({ length: 12 }, (_, i): [number, "picture"] => [3 * i + 2, "picture"]) },
} as const;
const old = (end: number): [number, number][] => [...Array.from({ length: Math.floor(end / 90) }, (_, i): [number, number] => [500, 20 + i * 90]), ...Array.from({ length: 300 }, (_, i): [number, number] => [40 + (i % 10) * 130, end + Math.floor(i / 10) * 70])];
type Kind = "on the last line" | "with no line" | "on a line further up";
type Place = "above the pane" | "in the pane" | "just over the fingers";
const DOWN = (kind: Kind, place: Place): number => place !== "just over the fingers" ? 60 : PANE / 2 - (kind === "with no line" ? 160 : 60);

type Ask = <T = any>(m: string, ...a: unknown[]) => Promise<T>;
async function open(m: Mount, end: number, body: (ask: Ask, wheel: (n: number, dy: number) => Promise<void>) => Promise<void>, said = false, ink = old(end)): Promise<void> {
	const page = await browser.newPage({ viewport: { width: 960, height: 960 }, hasTouch: true }), errors: string[] = [];
	page.on("pageerror", e => errors.push(e.message.slice(0, 200)));
	if (said) page.on("console", c => { if (c.type() === "error") errors.push(c.text().slice(0, 200)); });
	try {
		await page.setContent('<!doctype html><body class="theme-light"></body>');
		await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS + "body{margin:0;background:#fff;overflow:hidden}.cm-content{letter-spacing:calc(8.796875px - 1ch)}" }); await page.addScriptTag({ content: script });
		const ask: Ask = <T>(m: string, ...a: unknown[]): Promise<T> => page.evaluate(([m, a]) => (window as any).room[m](...a), [m, a] as const) as Promise<T>;
		await ask("mountWith", m, ink);
		await ask("walk"); await ask("rest", 30);
		const high = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>(".cm-line")].slice(0, -1).map(l => l.offsetHeight));
		expect([...new Set(high)], "premise: every line drawn but the last has two rows, 48 px").toEqual([48]);
		await body(ask, async (n, dy) => { await page.mouse.move(470, MID); for (let i = 0; i < n; i++) { await page.mouse.wheel(0, dy); await ask("rest", 2); } });
		expect(errors).toEqual([]);
	} finally { await page.close(); }
}
const BAR = (k: number): number => Math.min(4, Math.max(1, k));
const TURN = (canvas: boolean, k: number): number => canvas ? 50 * Math.max(1, k) : 50;
async function wayBack(ask: Ask, wheel: (n: number, dy: number) => Promise<void>, own: string, last: number, k: number, canvas: boolean): Promise<{ off: string[]; way: number; want: number; most: number; ink: string }> {
	const turn = TURN(canvas, k), n = Math.round(500 / turn), want = n * turn;
	expect(await ask<number>("watchBack", own), "premise: px the page can go up").toBeGreaterThan(want);
	await wheel(n, -50); await ask("rest", 30);
	const all = await ask<Back[]>("wentBack"), first = all[0]!.lines[last]!, bar = BAR(k), off: string[] = [], inks = all.map(f => f.ink).filter(v => v !== "out of the pane");
	let done = 0, most = 0;
	all.forEach((f, i) => {
		const went = f.lines[last]! - first, turns = Math.round(went / turn), was = all[i - 1];
		most = Math.max(most, Math.abs(went - turns * turn));
		if (!(Math.abs(went - turns * turn) < bar) || turns < done || turns > f.turns) off.push(`frame ${i}: the last line ${r1(went)} after ${f.turns} turns`);
		done = turns;
		if (was) for (const n of Object.keys(f.lines).map(Number)) {
			if (was.lines[n] === undefined || ![was, f].some(g => g.lines[n]! > 20 && g.lines[n]! < 20 + PANE)) continue;
			const by = f.lines[n]! - was.lines[n]! - (f.lines[last]! - was.lines[last]!);
			if (!(Math.abs(by) < bar)) off.push(`frame ${i}: line ${n} ${r1(by)} beside the last one`);
		}
		if (f.ink === "none" || typeof f.ink === "number" && Math.abs(f.ink) > bar + .5) off.push(`frame ${i}: the ink ${f.ink === "none" ? "nowhere near" : r1(f.ink)} on its line`);
	});
	return { off, way: all.at(-1)!.lines[last]! - first, want, most, ink: inks.length ? `${inks.length} frames, at most ${inks.includes("none") ? "gone" : r1(Math.max(...inks.map(v => Math.abs(v as number))))}` : "out of the pane" };
}
async function penRow(canvas: boolean, to: number): Promise<void> {
	const { text, last: LAST, end } = NOTES.words;
	await open({ text, lines: LAST, inkTo: 0, paneH: PANE, wide: 1500, wrap: true, canvas }, end, async ask => {
		await ask("bring", LAST, PANE / 2 - 60); const own = await ask<string>("write"); await ask("rest", 40);
		const near = await ask<Near[]>("near"), free = near.find(s => s.line === null)!.id, a = await ask<Look>("look");
		expect([near[0]!.id, near[0]!.line], "premise: the fingers lie on ink on the last line").toEqual([own, LAST]);
		const { id } = await ask("penInZoom", to), b = await ask<Look>("look"), step = (y0: number, y1: number): number => r1(y1 - (MID + (y0 - MID) * b.k / a.k));
		const pen = r1(b.ink[id]! - MID), last = step(a.lines[LAST]!, b.lines[LAST]!), none = step(a.ink[free]!, b.ink[free]!);
		console.log(`UNDER a pen ends it, canvas ${canvas ? "on" : "off"}, 1 to ${to}: the stroke starts ${pen} px from the pen; the last line ${last}, ink with no line ${none}`);
		expect.soft(Math.abs(pen), "the stroke's start under the pen, px").toBeLessThan(2);
		expect.soft(Math.abs(canvas ? none : last), "what is held, px").toBeLessThan(2);
	});
}

type When = "between two zooms" | "while the fingers are down" | "while the note was closed";
async function cutRow(canvas: boolean, when: When): Promise<void> {
	const { text, last: LAST, end } = NOTES.words, half = LAST / 2;
	await open({ text, lines: LAST, inkTo: 0, paneH: PANE, wide: 1500, wrap: true, canvas }, end, async ask => {
		await ask("bring", LAST, PANE / 2 - 60); const id = await ask<string>("write"); await ask("rest", 40);
		expect(await ask("attach", id), "premise: tied to the last line's words").toBe(LAST);
		const before = await ask<Cut>("zoomCut", 1.6, id);
		if (when === "between two zooms") await ask("cut", half);
		if (when === "while the note was closed") { await ask("openAgain", half); await ask("rest", 60); }
		await ask("under", id);
		const near = await ask<Near[]>("near"), z = await ask<Cut>("zoomCut", 2.459, id, when === "while the fingers are down" ? half : 0);
		console.log(`UNDER cut ${when}, canvas ${canvas ? "on" : "off"}: nearest ${near[0]?.id === id ? "the tied ink" : near[0]?.id}; ${JSON.stringify([before, z])}`);
		expect(near[0]?.id, "premise: the fingers lie on the tied ink").toBe(id);
		for (const at of z.held) expect.soft(at === null || at <= z.length, `a place in the text: ${at} of ${z.length}`).toBe(true);
		expect.soft([z.settled, z.strokes]).toEqual([true, before.strokes]);
	}, true);
}

async function tiedRow(canvas: boolean): Promise<void> {
	const { text, last: LAST, end } = NOTES.words, half = LAST / 2;
	await open({ text, lines: LAST, inkTo: 0, paneH: PANE, wide: 1500, wrap: true, canvas }, end, async ask => {
		await ask("bring", LAST, PANE / 2 - 60); const id = await ask<string>("write"); await ask("rest", 40);
		expect(await ask("attach", id), "premise: tied to the last line's words").toBe(LAST);
		const before = await ask<Tied>("tied", id);
		await ask("openAgain", undefined, half); await ask("rest", 60); await ask("under", id);
		const again = await ask<Tied>("tied", id), { length } = text.split("\n").slice(half).join("\n");
		await ask("bring", 20, 300); await ask("write"); await ask("rest", 40);
		const { file } = await ask<Tied>("tied", id);
		console.log(`UNDER tied, canvas ${canvas ? "on" : "off"}: ${JSON.stringify([before, again, file])}`);
		expect([before.file!.from > length, before.under !== null], "premise: the place they had is past the text's end, and the ink shows").toEqual([true, true]);
		expect([again.line, again.words], "the words it is tied to").toEqual([half, before.words]);
		expect(Math.abs(again.under! - before.under!), "on its own line, note px").toBeLessThan(1);
		expect([file!.words, file!.ref, Math.abs(file!.shown.dy - before.file!.shown.dy + 1536) < 1], "the file: its words, where it was written, and how far up it went").toEqual([before.words, before.file!.ref, true]);
	}, true);
}

async function betweenRow(canvas: boolean, under: number, to: readonly number[], stays: "the last words" | "the ink"): Promise<void> {
	const { text, last: LAST } = NOTES.words, END = 3048, loose = Array.from({ length: 32 }, (_, i): [number, number] => [40 + 40 * i, END + 320]);
	await open({ text, lines: LAST, inkTo: 0, paneH: PANE, wide: 1500, wrap: true, canvas }, 0, async ask => {
		await ask("bring", LAST, PANE / 2 - 24 - under); await ask("rest", 40);
		const near = await ask<Near[]>("near"), id = near[0]!.id, a = await ask<Look>("look"), from = await ask<[number, number]>("from", id), out: string[] = [];
		expect([near[0]!.line, Math.abs(a.lines[LAST]! + 24 + under - MID) < 2, Math.abs(a.ink[id]! - MID - 320 + under) < 6], "premise: ink with no line, and both as far as meant").toEqual([null, true, true]);
		for (const k of to) {
			const [, l] = await ask<Shown[]>("spread", k, [70], id, from), step = (y0: number, y1: number): number => r1(y1 - (MID + (y0 - MID) * l!.k / a.k)), words = l!.lines[LAST] === undefined ? null : step(a.lines[LAST]!, l!.lines[LAST]!), ink = l!.off === null ? null : r1(l!.off);
			out.push(`at ${k} the last words ${words ?? "gone"}, the ink ${ink ?? `gone (${step(a.ink[id]!, l!.ink[id]!)})`}`);
			expect.soft(stays === "the ink" ? ink === null ? "gone" : Math.abs(ink) < 2 ? "there" : ink : words === null ? "gone" : Math.abs(words) < 2 ? "there" : words, `${stays}, at ${k}`).toBe("there");
		}
		console.log(`UNDER between, canvas ${canvas ? "on" : "off"}, the fingers ${under} px under the text's end and ${r1(a.ink[id]! - MID)} over the ink: ${out.join("; ")}`);
	}, false, loose);
}

async function row(kind: Kind, canvas: boolean, place: Place, from: number, to: readonly number[], pause = 0, note: keyof typeof NOTES = "words"): Promise<void> {
	const { text, last: LAST, end, blocks } = NOTES[note];
	await open({ text, lines: LAST, inkTo: 0, paneH: PANE, wide: 1500, wrap: true, canvas, blocks: blocks && [...blocks] }, end, async (ask, wheel) => {
		await ask("keepHeights");
		if (from !== 1) await ask("zoom", from, "the zoom bar");
		await ask("bring", LAST, DOWN(kind, place));
		if (place === "above the pane") expect(await ask("putOut", "above", 60), "premise: the text is out of the pane").toBe("above");
		await ask("rest", 40);
		const own = await ask<string>("write", ...(kind === "on the last line" ? [0, 0] : [-180, 150]));
		const above = place === "above the pane", bare = above && from !== 1, takes = bare ? null : LAST as number;
		if (above) expect([await ask<number>("guessed") > 0, await ask("nextTo", own)], "premise: whether the editor guesses a line above, and the old ink beside the stroke has no line").toEqual([bare, null]);
		let line = kind === "with no line" ? null : takes;
		if (kind === "on a line further up") {
			const [n, by, listed] = await ask<[number, number, boolean]>("hang", (await ask<Near[]>("near")).find(s => s.line === null)!.id);
			console.log(`UNDER further up: the stroke has line ${n}, ${listed ? "and is" : "but is NOT"} in the overlay's list of ink with a line, ${r1(by)} px from where it was written`);
			expect([Math.abs(n - LAST / 2) < 5, Math.abs(by) < .5, listed], "premise: a line in the middle, the stroke stands where it stood, and it is ink with a line").toEqual([true, true, true]);
			line = n;
		}
		await ask("rest", 40);
		const near = await ask<Near[]>("near"), id = near[0]!.id;
		expect([near[0]!.line, near.find(s => s.id === own)?.line], `premise: which ink is nearest the fingers, and the stroke has ${bare ? "no line, for a line above is guessed" : "the last line"}`).toEqual([line, takes]);
		const other = near.find(s => (kind === "with no line" ? (bare ? s.id === own : s.line === LAST) : s.line === null && s.id !== own))!.id;

		const a = await ask<Look>("look"), high = await ask<number>("high"), under = await ask<[number, number]>("from", id);
		for (const k of to.slice(0, -1)) await ask("spread", k, [pause], id, under);
		const [held, rest, half, later] = await ask<Shown[]>("spread", to.at(-1), [40, 30, 30], id, under), after = await ask<number>("high");
		const step = (l: Look, i: string): number => r1(l.ink[i]! - (MID + (a.ink[i]! - MID) * l.k / a.k)), off = (l: Shown): string => l.off === null ? `gone (${step(l, id)})` : `${r1(l.off)}`;
		const lines = r1(rest!.lines[LAST]! - held!.lines[LAST]!), back = await wayBack(ask, wheel, own, LAST, later!.k, canvas), up = await ask<Look>("look"), went = (i: string): number => up.ink[i]! - later!.ink[i]!;
		console.log(`UNDER ${kind}, ${note}, canvas ${canvas ? "on" : "off"}, text ${place}, ${from} to ${to.join(" to ")}${to.length > 1 ? `, ${pause} frames between` : ""}: the ink under the fingers in the last frame ${held!.off === null ? "gone" : r1(held!.off)}, at rest ${off(rest!)}, later ${off(half!)} and ${off(later!)} px; the last line at the lift ${lines}; ink of the other kind ${step(rest!, other)}; the wheel up by ${r1(back.want)} px: the last line ${r1(back.way)}, at most ${r1(back.most)} beside a turn in a frame, the ink on it ${r1(went(own))}, painted off its place on it: ${back.ink}; ink with no line ${r1(went(kind === "with no line" ? id : other))}; not with the wheel: ${back.off.join(", ") || "in no frame"}; the text by the editor ${high} px high, then ${after}, and read ${await ask<number>("high")}`);
		for (const [when, l] of [["the last frame before the lift", held], ["at rest", rest], ["half a second later", half], ["a second later", later]] as const) expect.soft(l!.off === null ? "gone" : Math.abs(l!.off) < 2 ? "there" : r1(l!.off), `the ink under the fingers, ${when}`).toBe("there");
		expect.soft(back.off, "frames of the way back up in which the text or the ink on it did not go with the wheel").toEqual([]);
		expect.soft(Math.abs(back.way - back.want), "px the last line rests beside the wheel's turns").toBeLessThan(BAR(later!.k));
		expect.soft(Math.abs(went(own) - back.way), "px the ink on it went otherwise").toBeLessThan(BAR(later!.k));
	});
}

const ZOOMS = (kind: Kind, place: Place): [number, number][] => place === "above the pane" ? [[1.329, 3.806], [.746, 2.459], [1, 1.39], [1, .55]] : [[kind === "with no line" ? 1 : 1.329, 3.806]];
describe.each(["on the last line", "with no line"] as const)("the ink under the fingers is %s", kind => {
	describe.each([["on", true], ["off", false]] as const)("Infinite canvas %s", (_, canvas) => {
		describe.each(["above the pane", "in the pane"] as const)("the text %s", place => {
			it.each(ZOOMS(kind, place))("from %s to %s", (from, to) => row(kind, canvas, place, from, [to]), 90_000);
		});
		describe("the text's end just over the fingers", () => {
			it.each([[2.459], [.55]])("from 1 to %s", to => row(kind, canvas, "just over the fingers", 1, [to]), 90_000);
			it("from 1 to 2 and to 3.816, 2 frames later", () => row(kind, canvas, "just over the fingers", 1, [2, 3.816], 2), 90_000);
			it("twelve pictures in the text, from 1 to 2.459", () => row(kind, canvas, "just over the fingers", 1, [2.459], 0, "pictures"), 90_000);
			it("twelve pictures in the text, from 1 to 1.6 and to 2.459, 2 frames later", () => row(kind, canvas, "just over the fingers", 1, [1.6, 2.459], 2, "pictures"), 90_000);
		});
	});
});
describe("the fingers on ink on the last line, and a pen that writes ends the zoom", () => {
	it.each([[true, 2.459], [true, .55], [false, 2.459], [false, .55]] as const)("Infinite canvas %s, from 1 to %s: the stroke starts where the pen came down, and what the pen holds stays: ink with no line, or the last line of a regular note", (canvas, to) => penRow(canvas, to), 90_000);
});
describe("ink with no line under the text's end, and the fingers between the two", () => {
	describe.each([["on", true], ["off", false]] as const)("Infinite canvas %s", (_, canvas) => {
		it.each([[2.459], [.55]])("20 px under the last words and the ink 300 px off, from 1 to %s: the words stay", to => betweenRow(canvas, 20, [to], "the last words"), 90_000);
		it.each([[2.459], [.55]])("20 px over the ink and the last words 300 px off, from 1 to %s: the ink stays", to => betweenRow(canvas, 300, [to], "the ink"), 90_000);
		it("in the middle, from 1 to 1.6 and back: the words stay both times", () => betweenRow(canvas, 156, [1.6, 1], "the last words"), 90_000);
	});
});
describe("the ink under the fingers is tied to words, and the note gets shorter than where they stood", () => {
	describe.each([["on", true], ["off", false]] as const)("Infinite canvas %s", (_, canvas) => {
		it.each<[When]>([["between two zooms"], ["while the fingers are down"], ["while the note was closed"]])("%s: what the zoom holds is a place the text has, and nothing breaks", when => cutRow(canvas, when), 90_000);
		it("the note is opened again without its first half: the ink is on its own words, further up than the text then reaches", () => tiedRow(canvas), 90_000);
	});
});
describe("the ink under the fingers is on a line further up", () => {
	it.each([["on", true], ["off", false]] as const)("Infinite canvas %s", (_, canvas) => row("on a line further up", canvas, "above the pane", 1.329, [3.806]), 90_000);
});
