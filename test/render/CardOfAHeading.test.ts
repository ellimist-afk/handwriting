import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium, type Browser, type Page } from "playwright";
import css from "../../styles.css?raw";
import type { InkStroke } from "../../src/ink/Stroke";
import type { CardApi, Kind, Seen, Show } from "./cardOfAHeadingPage";
import { countInk, decodePng } from "./pngInk";

const here = (name: string): string => fileURLToPath(new URL(name, import.meta.url));
const APP_CSS = `
*, *::before, *::after { box-sizing: border-box; }
body { margin: 0; background: #fff; color: #333; font: 10px/1.5 Arial, sans-serif; }
p, h4 { font-size: 10px; margin: 10px 0; }
.canvas-wrapper { position: absolute; inset: 0; } .canvas { position: absolute; transform-origin: 0 0; }
.canvas-node, .hover-popover, .pane { position: absolute; background: #fff; }
.canvas-node-container, .canvas-node-content { width: 100%; height: 100%; overflow: hidden; }
.canvas-node-content > .markdown-embed-content { height: 100%; overflow: auto; }
.hover-popover { overflow: auto; } .pane { overflow: hidden; }
.markdown-preview-view { position: relative; padding: 0 24px; } .markdown-reading-view > .markdown-preview-view { height: 400px; overflow: auto; }
.internal-embed { display: block; }
h4, p, .inline-title { color: transparent; }
`;
const NOTE = "---\nhandwriting-page-id: a0d17000-0000-4000-8000-00000000d7f2\n---\n#### The left shelf\n\nThe held black lid hides the old ink hill.\n\n\n#### The bare shelf\n\nThe cold kettle holds no old lid. ^kettle\n\n\n\n\n#### The right shelf\n\nThe tall clock ticked in the back hall.\n\n\nA bolder kettle boils on the old black hob.";
const line = (id: string, x: number, y: number, color = "#ff0000"): InkStroke => ({
	id, tool: "pen", color, width: 3.41, createdAt: 1,
	points: Array.from({ length: 9 }, (_, i) => ({ x: x + 8 * i, y: y + (i % 2) * 16.5, pressure: 0.55, t: 30 * i })),
	bbox: { x: x - 2, y: y - 2, width: 68, height: 20.5 },
}) as InkStroke;
const INK = [line("loose", 8, 218.93)];

let browser: Browser, page: Page;
const errors: string[] = [];
beforeAll(async () => {
	const out = await build({ entryPoints: [here("./cardOfAHeadingPage.ts")], bundle: true, write: false, format: "iife", platform: "browser", target: "es2022", alias: { obsidian: here("../obsidian-stub.ts") } });
	browser = await chromium.launch({ headless: true });
	page = await browser.newPage({ viewport: { width: 1300, height: 900 } });
	page.on("pageerror", (e) => errors.push(e.message));
	await page.setContent("<!doctype html><body></body>");
	await page.addStyleTag({ content: css + APP_CSS });
	await page.addScriptTag({ content: out.outputFiles[0]!.text });
	expect(await call("computer"), "premise: the page is a computer").toBe(true);
});
afterAll(async () => {
	await browser?.close();
});
beforeEach(async () => {
	errors.length = 0;
	await call("note", NOTE, INK);
});

type Name = keyof CardApi;
const call = <K extends Name>(name: K, ...args: Parameters<CardApi[K]>): Promise<Awaited<ReturnType<CardApi[K]>>> =>
	page.evaluate(([n, a]) => ((window as unknown as { cards: Record<string, (...x: unknown[]) => unknown> }).cards[n as string]!)(...(a as unknown[])), [name, args] as const) as Promise<Awaited<ReturnType<CardApi[K]>>>;

async function red(v: Seen, k = 1): Promise<{ left: number; top: number; width: number; height: number } | null> {
	const got = countInk(decodePng(await page.screenshot({ clip: v.box })), "red");
	if (!got.n) return null;
	const { x0, y0, x1, y1 } = got as { x0: number; y0: number; x1: number; y1: number };
	return { left: x0 / k - v.words.left, top: y0 / k - v.words.top, width: (x1 - x0 + 1) / k, height: (y1 - y0 + 1) / k };
}
const CARD: [number, number, number, number] = [20, 20, 500, 400], BESIDE: [number, number, number, number] = [540, 20, 500, 400];

async function once(v: Seen, what: string, k = 1): Promise<void> {
	expect(v.layers.length, `${what}: ink layers`).toBe(1);
	const seen = await red(v, k);
	expect(seen, `${what}: the line is on the screen`).not.toBeNull();
	expect(Math.abs(seen!.left - 8), `${what}: the line's left, from the words: ${seen!.left.toFixed(1)}`).toBeLessThanOrEqual(1.5 / k);
	expect(Math.abs(seen!.width - 64), `${what}: the line's width: ${seen!.width.toFixed(1)}`).toBeLessThanOrEqual(2.5 / k);
}
async function none(v: Seen, what: string): Promise<void> {
	const seen = await red(v);
	console.log(`CARD ${what}: layers ${JSON.stringify(v.layers)}, red ${JSON.stringify(seen)}`);
	expect.soft(v.layers, `${what}: ink layers`).toEqual([]);
	expect.soft(seen, `${what}: red on the screen`).toBeNull();
}
afterEach(() => expect(errors).toEqual([]));

const PARTS: [string, string][] = [["one heading", "#The bare shelf"], ["one block", "#^kettle"]];

describe("a part of a note shows none of the note's ink", () => {
	for (const kind of ["card", "hover", "embed"] as Kind[]) for (const [what, sub] of PARTS) it(`a ${kind} of ${what}`, async () => {
		const { v } = await call("open", { v: { kind, sub } });
		await none(v!, `a ${kind} of ${what}`);
	});

	it("a card of one heading beside the whole note's: zoomed, made larger, out of the page and back, drawn anew", async () => {
		const all: Record<string, Show> = { whole: { kind: "card", at: CARD }, piece: { kind: "card", sub: "#The bare shelf", at: BESIDE } };
		const both = async (now: Record<string, Seen>, what: string, k = 1): Promise<void> => {
			await none(now.piece!, `the heading's card, ${what}`);
			await once(now.whole!, `the whole note's card, ${what}`, k);
		};
		await both(await call("open", all), "opened");
		for (const k of [0.67, 1.15, 1]) await both(await call("zoom", k), `zoomed to ${k}`, k);
		await call("size", "whole", 460, 420);
		await both(await call("size", "piece", 460, 420), "made another size");
		await call("away", "whole");
		await both(await call("away", "piece"), "out of the page and back");
		await both(await call("open", all), "drawn anew");
	});

	const LINKS: [string, string, boolean][] = [["a heading", "#The bare shelf", false], ["a block", "#^kettle", false], ["a heading with no words under it", "#The empty shelf", false], ["a heading, the card out of the page and back before", "#The bare shelf", true]];
	for (const emptied of [false, true]) for (const [what, sub, away] of LINKS)
		it(`a card whose link is changed from the whole note to ${what} and back, its box ${emptied ? "emptied" : "kept with all that is not the view"}, beside other views of the note`, async () => {
			await call("note", `${NOTE}\n\n#### The empty shelf`, INK);
			const others: Record<string, Show> = { card: { kind: "card", at: BESIDE }, hover: { kind: "hover", at: [20, 440, 500, 400] }, embed: { kind: "embed", at: [540, 440, 500, 400] } };
			await call("open", { v: { kind: "card", at: CARD }, ...others });
			if (away) await once((await call("away", "v")).v!, "out of the page and back");
			const all = "1".repeat(12), nil = "0".repeat(12);
			for (const time of ["first", "second"]) {
				const part = await call("relink", "v", sub, emptied);
				console.log(`CARD changed to ${what}, the ${time} time: ${JSON.stringify(part.frames)}, scrolls ${part.now.v!.range}, ${part.now.v!.bare}`);
				expect.soft(part.frames, `${what}: ink layers in every frame`).toEqual({ v: nil, card: all, hover: all, embed: all });
				await none(part.now.v!, `the card's link changed to ${what}`);
				expect.soft(part.now.v!.bare, "the room made for the whole note's ink").not.toContain("min-height");
				const more = await call("ink", [...INK, line("more", 30, 100)]);
				await none(more.v!, `one more line written in the note, the card of ${what}`);
				for (const name of Object.keys(others)) expect.soft(more[name]!.layers.length, `one more line written in the note, ${name}`).toBe(1);
				await call("ink", INK);
				const whole = await call("relink", "v", undefined, emptied);
				console.log(`CARD and back to the whole note, the ${time} time: ${JSON.stringify(whole.frames)}`);
				expect.soft(whole.frames, "the whole note again: ink layers in every frame").toEqual({ v: all, card: all, hover: all, embed: all });
				for (const [name, v] of Object.entries(whole.now)) await once(v, `the whole note again, ${name}`);
			}
			const part = (await call("relink", "v", sub, emptied)).now.v!;
			expect(part.range, "it scrolls as a card opened on that part does").toBe((await call("open", { v: { kind: "card", sub, at: CARD } })).v!.range);
		});

	it("a card of one heading drawn before the plugin has set where a link is read, at its next draw", async () => {
		const piece: Record<string, Show> = { v: { kind: "card", sub: "#The bare shelf" } };
		await call("links", false);
		const early = (await call("open", piece)).v!;
		await once((await call("open", { whole: { kind: "card", at: BESIDE } })).whole!, "the whole note's card, not set yet");
		await call("links", true);
		expect(early.layers.map((l) => l.on), "the heading's card, not set yet").toEqual(["markdown-embed-content"]);
		const now = await call("open", { ...piece, whole: { kind: "card", at: BESIDE } });
		await none(now.v!, "the heading's card, drawn again");
		await once(now.whole!, "the whole note's card, drawn again");
	});

	it("the note's ink rubbed out and written again with the card and the hover of a heading open", async () => {
		await call("open", { card: { kind: "card", sub: "#The bare shelf", at: CARD }, hover: { kind: "hover", sub: "#The bare shelf", at: BESIDE } });
		for (const [what, ink] of [["rubbed out", []], ["written again", [line("other", 30, 100)]]] as [string, InkStroke[]][]) {
			const now = await call("ink", ink);
			await none(now.card!, `the heading's card, the ink ${what}`);
			await none(now.hover!, `the heading's hover, the ink ${what}`);
		}
	});

	it("a note that is one heading and nothing over it", async () => {
		await call("note", "# One\n\nThe only words of it.\n\nAnd some more.", INK);
		const now = await call("open", { whole: { kind: "card", at: CARD }, piece: { kind: "card", sub: "#One", at: BESIDE } });
		await none(now.piece!, "the card of the only heading");
		await once(now.whole!, "the card of the note");
		await none((await call("open", { hover: { kind: "hover", sub: "#One" } })).hover!, "the hover of the only heading");
	});
});

describe("an embed of another note inside one heading goes by its own link", () => {
	const SKETCH = "The first words of the sketch.\n\n#### Part\n\nThe words of its part.";
	beforeEach(() => call("other", SKETCH, [line("sketch", 8, 30, "#0000ff")]));
	const PLACES: [string, (link: string) => string, (name: string) => string][] = [
		["in that heading", (link) => `Some words.\n\n#### ${link}\n\nThe cold kettle holds no old lid.\n\n#### The end\n\nMore words.`, (name) => `#${name}`],
		["in the text under it", (link) => `Some words.\n\n#### The shelf\n\nThe cold kettle holds no old lid.\n\n${link}\n\n#### The end\n\nMore words.`, () => "#The shelf"],
	];
	for (const kind of ["card", "hover", "embed"] as Kind[]) for (const [where, text, sub] of PLACES) for (const part of ["", "#Part"])
		it(`a ${kind} of a heading, an embed of ${part ? "a part of" : "the whole of"} another note ${where}`, async () => {
			await call("note", text(`![[Sketch${part}]]`), [line("loose", 8, 120)]);
			const v = (await call("open", { v: { kind, sub: sub(`Sketch${part.replace("#", " ")}`) } })).v!;
			const got = countInk(decodePng(await page.screenshot({ clip: v.box })), "blue") as { n: number; x0: number; x1: number };
			console.log(`CARD ${kind}, ${part || "whole"} ${where}: the note's layers ${JSON.stringify(v.layers)}, the embed ${JSON.stringify(v.inner)}, blue ${JSON.stringify(got)}`);
			expect.soft(v.layers, "the note's own ink").toEqual([]);
			expect.soft(v.inner!.layers, "ink layers in the embed").toBe(part ? 0 : 1);
			expect.soft(got.n > 0, "the other note's line is on the screen").toBe(!part);
			if (!part) {
				expect.soft(Math.abs(got.x0 - v.inner!.words.left - 8), "its left, from the embed's words").toBeLessThanOrEqual(1.5);
				expect.soft(Math.abs(got.x1 - got.x0 + 1 - 64), "its width").toBeLessThanOrEqual(2.5);
			}
		});
});

describe("the whole note shows its ink once", () => {
	for (const kind of ["card", "hover", "embed", "reading"] as Kind[]) it(`in a ${kind}`, async () => {
		const { v } = await call("open", { v: { kind } });
		await once(v!, `the whole note in a ${kind}`);
	});

	it.each(["none", "no getData", "an error", "not listed"] as const)("in a card whose canvas has for its link: %s", async (link) => {
		await once((await call("open", { v: { kind: "card", link } })).v!, `the whole note, its link: ${link}`);
		const { v } = await call("open", { v: { kind: "card", sub: "#The bare shelf", link } });
		expect(v!.layers.map((l) => l.on), `a heading, its link: ${link}`).toEqual(["markdown-embed-content"]);
	});

	it("until its last line is rubbed out: the picture and its room go, and a new line has both again", async () => {
		const all: Record<string, Show> = { card: { kind: "card", at: CARD }, hover: { kind: "hover", at: BESIDE }, embed: { kind: "embed", at: [20, 440, 500, 400] } }, far = [line("far", 8, 700)];
		await call("note", NOTE, []);
		const never = await call("open", all), drawn = await call("ink", far), gone = await call("ink", []), again = await call("ink", far);
		for (const name of Object.keys(all)) {
			const [was, now, then] = [drawn[name]!, gone[name]!, again[name]!];
			console.log(`CARD ${name}: with ink ${was.bare} scrolls ${was.range}, rubbed out ${now.bare} scrolls ${now.range}`);
			expect.soft(was.bare, `${name}: room for the line`).toContain("min-height");
			expect.soft(now.layers, `${name}: rubbed out`).toEqual([]);
			expect.soft(now.bare, `${name}: rubbed out, its room`).not.toContain("min-height");
			expect.soft(now.range, `${name}: rubbed out, scrolls as before any ink`).toBe(never[name]!.range);
			expect.soft([then.range, then.layers], `${name}: written again`).toEqual([was.range, was.layers]);
		}
	});

	it("in two cards of one note", async () => {
		const now = await call("open", { one: { kind: "card", at: CARD }, two: { kind: "card", at: BESIDE } });
		await once(now.one!, "the first card");
		await once(now.two!, "the second card");
	});

	it("in a card its words are typed in, before they are in the file and after", async () => {
		await call("open", { v: { kind: "card" } });
		const typed: [string, string][] = [
			["words typed", NOTE.replace("old lid.", "old lid today.")],
			["the last words taken out", NOTE.slice(0, NOTE.indexOf("\n\n\nA bolder"))],
			["all but one heading taken out", NOTE.slice(NOTE.indexOf("The cold"), NOTE.indexOf("\n\n\n\n\n#### The right"))],
		];
		for (const [what, text] of typed) {
			await call("note", NOTE, INK);
			await call("open", { v: { kind: "card" } });
			const frames = await call("type", "v", text);
			console.log(`CARD ${what}, the same view: layers in 20 frames ${frames.join("")}`);
			expect.soft(new Set(frames), `${what}: ink layers in every frame`).toEqual(new Set([1]));
			const anew = await call("watch", "v", { kind: "card", text }, 12);
			console.log(`CARD ${what}, the view built anew: layers in 12 frames ${anew.map((f) => f.layers).join("")}`);
			expect.soft(new Set(anew.map((f) => f.layers)), `${what}, the view built anew: ink layers in every frame`).toEqual(new Set([1]));
			expect.soft((await call("save", text)).v!.layers.length, `${what}, in the file`).toBe(1);
		}
	});

	for (const ms of [0, 40]) for (const kind of ["card", "hover"] as Kind[]) it(`in a ${kind} from the first picture on, a read of the file taking ${ms} ms`, async () => {
		await call("note", NOTE, INK, ms);
		const frames = await call("watch", "v", { kind }, 20), first = frames.findIndex((f) => f.layers > 0);
		console.log(`CARD first picture, ${kind}, a read of ${ms} ms: ink in frame ${first + 1}, ${frames[first]?.ms} ms; ${JSON.stringify(frames.slice(0, 8))}`);
		expect(new Set(frames.map((f) => f.top)).size, "the words stand still").toBe(1);
		if (kind === "card" || ms === 0) {
			expect(first, "the ink is in the first picture").toBe(0);
			expect(new Set(frames.map((f) => `${f.range} ${f.height}`)).size, "and nothing else moves").toBe(1);
		}
	});
});
