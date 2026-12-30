import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "esbuild";
import { chromium, type Browser } from "playwright";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";
import type { At, Grows, Leg, Under } from "./landsFromTheLiftPage";
import type { Read } from "./regularNoteRoomPage";

declare const process: { env: Record<string, string | undefined> };
const here = (f: string) => fileURLToPath(new URL(f, import.meta.url));
const OBSIDIANS: [string, string][] = [
	["if (!this.inView && !this.scrollTarget && !inWindow(view.dom))", "if (!this.inView)"],
	["let { scrollAnchorPos, scrollAnchorHeight } = this.viewState;", "let { scrollAnchorPos, scrollAnchorHeight, scaleY: anchorScale } = this.viewState;"],
	["scrollAnchorHeight = block.top;\n                    }", "scrollAnchorHeight = block.top;\n                    }\n                    anchorScale = this.scaleY;"],
	["let diff = newAnchorHeight - scrollAnchorHeight;", "let diff = newAnchorHeight - scrollAnchorHeight * this.scaleY / anchorScale;"],
	["sDOM.scrollTop = scrollTop / this.scaleY;", "sDOM.scrollTop += diff / this.scaleY; scrollTop = sDOM.scrollTop * this.scaleY;"],
];
const PINCH = process.env.HW_LIFT_PINCH;
let script = "", browser: Browser;
beforeAll(async () => {
	let put = 0;
	const asObsidian = { name: "the editor as Obsidian has it", setup: (b: any) => {
		b.onLoad({ filter: /@codemirror[\\/]view[\\/]dist[\\/]index\.js$/ }, (a: any) => {
			let s = readFileSync(a.path, "utf8").replace(/\r\n/g, "\n");
			for (const [from, to] of OBSIDIANS) { if (s.split(from).length !== 2) throw new Error(`not once in the editor: ${from}`); s = s.replace(from, () => to); }
			return { contents: s, loader: "js", resolveDir: a.path.replace(/[\\/][^\\/]+$/, "") };
		});
		if (PINCH) b.onLoad({ filter: /src[\\/]inline[\\/]InkOverlayPinch\.ts$/ }, (a: any) => { put++; return { contents: readFileSync(PINCH, "utf8"), loader: "ts", resolveDir: a.path.replace(/[\\/][^\\/]+$/, "") }; });
	} };
	script = (await build({ entryPoints: [here("./landsFromTheLiftPage.ts")], bundle: true, write: false, format: "iife", platform: "browser", logLevel: "error", alias: { obsidian: here("./iphoneObsidianStub.ts") }, plugins: [asObsidian] })).outputFiles[0]!.text;
	if (PINCH && put !== 1) throw new Error(`the file for InkOverlayPinch.ts was put in ${put} times`);
	browser = await chromium.launch({ headless: true, ignoreDefaultArgs: ["--hide-scrollbars"] });
}, 180_000);
afterAll(async () => { await browser?.close(); });

type Ask = <T = any>(m: string, ...a: unknown[]) => Promise<T>;
type Form = "PC" | "iPad";
const PANE = 700, LAST = 64, END = 3150;
const NOTE = Array.from({ length: LAST }, (_, i) => (i === LAST - 1 ? "till it is still" : `Row ${i + 1}: warm mammoths swam among mossy commons while women hummed, and the rest went home by the mill${i % 3 ? "" : " and"}.`)).join("\n");
const ink = (under: boolean): [number, number][] => [...Array.from({ length: 35 }, (_, i): [number, number] => [500, 20 + i * 90]), ...(under ? Array.from({ length: 300 }, (_, i): [number, number] => [40 + (i % 10) * 130, END + Math.floor(i / 10) * 70]) : [])];
const spot = async (ask: Ask, k: number, over = .75): Promise<number> => { const { height, client } = await ask<Read>("read"); return height - client / k + over * client / 2 * (1 / k - 1); };

type Place = "loose ink, near the end" | "the last loose ink, near the end" | "loose ink, further up" | "a text line, near the end" | "a text line, past the page's end" | "a text line, further up" | "ink with a line, near the end";
const PLACES: Record<Place, { under: boolean; back: boolean; past?: true; put: (ask: Ask, k: number) => Promise<Under> }> = {
	"a text line, past the page's end": { under: false, back: true, past: true, put: async (ask: Ask, k: number) => ask<Under>("lineAt", await spot(ask, k, 1.35)) },
	"the last loose ink, near the end": { under: true, back: true, put: async (ask: Ask, k: number) => ask<Under>("loose", await spot(ask, k) + PANE / 2 + 680) },
	"loose ink, near the end": { under: true, back: true, put: async (ask: Ask, k: number) => ask<Under>("loose", await spot(ask, k) + PANE / 2) },
	"loose ink, further up": { under: true, back: false, put: ask => ask<Under>("loose", END) },
	"a text line, near the end": { under: false, back: true, put: async (ask: Ask, k: number) => ask<Under>("lineAt", await spot(ask, k)) },
	"a text line, further up": { under: true, back: false, put: ask => ask<Under>("lineAt", 1500) },
	"ink with a line, near the end": { under: false, back: true, put: async (ask: Ask, k: number) => { await ask("lineAt", await spot(ask, k)); const id = await ask<string>("write"); return ask<Under>("on", id, await ask<number>("lineOf", id)); } },
};

const BAR = (k: number): number => Math.min(4, Math.max(1, k));
const r2 = (v: number | null): number | null => v === null ? null : Math.round(v * 100) / 100;

async function cell(place: Place, to: readonly number[], form: Form, canvas = false, dpr = 1, grows: Grows = "never"): Promise<void> {
	const { under, back, past, put } = PLACES[place];
	const page = await browser.newPage({ viewport: { width: 960, height: 960 }, hasTouch: true, deviceScaleFactor: dpr }), errors: string[] = [];
	page.on("pageerror", e => errors.push(e.message.slice(0, 200)));
	try {
		await page.setContent('<!doctype html><body class="theme-light"></body>');
		await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS + "body{margin:0;background:#fff;overflow:hidden}.cm-content{letter-spacing:calc(8.796875px - 1ch)}" }); await page.addScriptTag({ content: script });
		const ask: Ask = <T>(m: string, ...a: unknown[]): Promise<T> => page.evaluate(([m, a]) => (window as any).room[m](...a), [m, a] as const) as Promise<T>;
		await ask("form", form === "iPad");
		await ask("mountWith", { text: NOTE, lines: LAST, inkTo: 0, paneH: PANE, wide: 1500, wrap: true, canvas, above: 40 }, ink(under));
		expect(Math.abs(await ask<number>("walk") - (48 * LAST - 24)), "premise: the editor has read every line, all two rows high").toBeLessThan(2);
		await ask("rest", 30);
		const u = await put(ask, to[0]!), was = await ask<string>("inFile");
		if (place.startsWith("ink with")) expect(u.line, "premise: the stroke has its line").not.toBeNull();
		let taken = 0;
		for (const [i, k] of to.entries()) {
			const from = i ? to[i - 1]! : 1, l = await ask<Leg>("leg", k, u, i ? "never" : grows), name = `${from} to ${k}`, bar = BAR(k);
			const say = (a: At): string => `${r2(a.scroll)} of ${r2(a.range)} pan ${r2(a.pan)}`, off = (a: At): number => r2(a.held - l.last.held)!, most = l.way.reduce((a, b) => Math.abs(b) > Math.abs(a) ? b : a, 0);
			console.log(`LIFT ${place}, canvas ${canvas ? "on" : "off"}, ${form}, dpr ${dpr}${grows === "never" ? "" : `, more above ${grows}`}, ${name}: scroll at the start ${say(l.start)}; last frame ${say(l.last)}; lift ${say(l.lift)}; half a second ${say(l.half)}; rest ${say(l.rest)}. Off the last frame at the lift ${off(l.lift)}, at most ${most}, half a second ${off(l.half)}, rest ${off(l.rest)}; ink under the fingers in the last frame ${r2(l.last.ink)}, on the first six after it ${l.first.map(v => v === null ? "none shown" : r2(v)).join(" | ")}, half a second ${r2(l.half.ink)}, rest ${r2(l.rest.ink)}; asked ${l.asked}, from the start's scroll ${l.asStart}`);
			if (k < from) taken = Math.max(taken, l.start.scroll - l.last.scroll);
			if (!back && grows === "never") expect(l.last.scroll, `premise: the scroll was not touched, ${name}`).toBe(l.start.scroll);
			if (grows !== "never" && i === 0) expect(l.last.scroll - l.start.scroll, "premise: the scroll went along with what grew").toBeGreaterThan(50);
			if (!back && grows === "never" && !canvas && form === "iPad") expect(l.asked, `the scroll the landing asks for, ${name}`).toBe(l.asStart);
			if (past) {
				expect.soft(off(l.rest), "px it came back").toBeGreaterThan(20);
				expect.soft(Math.abs(off(l.lift)), "px of that in the first frame").toBeLessThan(off(l.rest) * .6);
				expect.soft([l.rest.range - l.rest.scroll < 2.5, Math.abs(l.rest.pan) < 1], `at rest the scroll is at its furthest, and no pan is left: ${say(l.rest)}`).toEqual([true, true]);
				continue;
			}
			for (const [when, v] of [["at the lift", off(l.lift)], ["on any frame of the half second after it", most], ["half a second later", off(l.half)], ["at rest", off(l.rest)]] as const) expect.soft(Math.abs(v), `px off what the last frame showed, ${when}, ${name}`).toBeLessThan(bar);
			if (u.id === null) continue;
			expect.soft(l.first.filter(v => v !== null && Math.abs(v) >= bar + .5).map(r2), `the ink under the fingers out of its place, first six frames, ${name}`).toEqual([]);
			for (const [when, a] of [["half a second later", l.half], ["at rest", l.rest]] as const) expect.soft(a.ink === null ? "gone" : Math.abs(a.ink) < bar + .5 ? "there" : r2(a.ink), `the ink under the fingers, ${when}, ${name}`).toBe("there");
		}
		if (back) expect.soft(taken, "premise: px of scroll taken back under the fingers").toBeGreaterThan(50);
		expect.soft(await ask<string>("inFile"), "the strokes in the note's file").toBe(was);
		expect(errors).toEqual([]);
	} finally { await page.close(); }
}

describe("near the note's end, Infinite canvas off", () => {
	it.each<[Place, number[], Form, number]>([
		["ink with a line, near the end", [.24], "iPad", 1],
		["ink with a line, near the end", [.24], "PC", 1],
		["loose ink, near the end", [.24], "iPad", 2],
		["the last loose ink, near the end", [.24], "iPad", 1],
		["loose ink, near the end", [.42, .24, 1], "iPad", 1],
		["loose ink, near the end", [.42, .24, 1], "PC", 1],
		["loose ink, near the end", [.5, 1], "PC", 2],
		["a text line, near the end", [.24], "iPad", 1],
		["a text line, near the end", [.35, 1], "PC", 1],
	])("%s, 1 to %j, %s, dpr %s", (place, to, form, dpr) => cell(place, to, form, false, dpr), 60_000);
});
describe("past the page's own end, Infinite canvas off", () => {
	it("the page eases back to its end, 1 to .24, iPad", () => cell("a text line, past the page's end", [.24], "iPad"), 60_000);
});
describe("further up, where nothing takes the scroll back, Infinite canvas off", () => {
	it.each<[Place, number[], Form]>([
		["loose ink, further up", [.5], "iPad"],
		["a text line, further up", [.24], "iPad"],
		["a text line, further up", [.24], "PC"],
	])("%s, 1 to %j, %s: as before", (place, to, form) => cell(place, to, form), 60_000);
});
describe("the scroll goes along with what grows above the text, and the page stands still", () => {
	it.each<[Grows, Form]>([["in the middle of the zoom", "iPad"], ["after the last frame", "iPad"], ["in the middle of the zoom", "PC"]])("%s, %s", (grows, form) => cell("a text line, further up", [.5], form, false, 1, grows), 60_000);
});
it("Infinite canvas on, loose ink near the end, 1 to .24", () => cell("loose ink, near the end", [.24], "iPad", true), 60_000);
