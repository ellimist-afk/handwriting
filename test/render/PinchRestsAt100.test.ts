import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { chromium, type Browser } from "playwright";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";
import type { Off, Tie, Truth } from "./oldInkZoomedPage";

const here = (f: string) => fileURLToPath(new URL(f, import.meta.url));
const EXTRA_CSS = `body { --size-4-8: 32px; --file-margins: 0; --file-folding-offset: 0px; margin: 0; background: #fff; }
.markdown-source-view.mod-cm6 .cm-content>*{margin:0!important;display:block}
.cm-content>.cm-line{padding:0}
.cm-line.real-heading{font-size:16px;font-weight:600;line-height:20.3px;border-bottom:1px solid #ccc}`;
let script = "", browser: Browser;
beforeAll(async () => {
	script = (await build({ entryPoints: [here("./pinchRestsAt100Page.ts")], bundle: true, write: false, format: "iife", platform: "browser", logLevel: "error", alias: { obsidian: here("./iphoneObsidianStub.ts") } })).outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true, ignoreDefaultArgs: ["--hide-scrollbars"], args: ["--force-device-scale-factor=1", "--window-size=1200,1000", "--disable-lcd-text"] });
}, 180_000);
afterAll(() => browser?.close());

type Ask = <T>(what: string, ...a: unknown[]) => Promise<T>;
async function inWindow<T>(then: (ask: Ask) => Promise<T>): Promise<T> {
	const context = await browser.newContext({ viewport: null, hasTouch: true });
	try {
		const page = await context.newPage(), errors: string[] = [];
		page.on("pageerror", e => { errors[errors.length] = e.message.slice(0, 200); });
		await page.setContent('<!doctype html><body class="theme-light"></body>');
		await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS + EXTRA_CSS });
		await page.addScriptTag({ content: script });
		const out = await then(<T>(what: string, ...a: unknown[]): Promise<T> => page.evaluate(([what, a]) => (window as any).oi[what](...a), [what, a] as const) as Promise<T>);
		expect(errors, "page errors").toEqual([]);
		return out;
	} finally { await context.close(); }
}
const said = (what: string, is: unknown) => console.log(`SAID ${what} | ${JSON.stringify(is)}`);
const NOTES = {
	plain: Array.from({ length: 500 }, (_, i) => `Line ${i + 1} of the note, a few plain words.`).join("\n"),
	headings: Array.from({ length: 500 }, (_, i) => (i % 9 === 2 ? `## Part ${i + 1}` : `Line ${i + 1} of the note, a few plain words.`)).join("\n"),
};
type Way = Record<string, [number, number] | null>;
type Across = [number, number] | null;
type Lift = { at: number; held: number; rest: { k: number; moved: Way }; words: [Across, Across]; pane: number; wrote: { under: [number, number] | null; made: string[] } | null };
const kind = (canvas: boolean) => (canvas ? "Infinite canvas" : "a regular note");

describe("where a pinch comes to rest", () => {
	const HOME: [string, [number, number][]][] = [
		["at 97 to 100", [[0.97, 1], [0.975, 1], [0.98, 1], [0.997, 1], [0.999999, 1], [1, 1], [1.000001, 1]]],
		["at 100 to 103, and where it ends outside of 97 to 103", [[1.0015, 1], [1.015, 1], [1.025, 1], [1.03, 1], [0.95, 0.95], [0.96, 0.96], [1.04, 1.04]]],
	];
	for (const canvas of [true, false]) for (const [where, ends] of HOME) it(`from 25 percent, ${kind(canvas)}: on 100 where it ends ${where}`, async ({ expect }) => {
		await inWindow(async ask => {
			await ask("open", NOTES.plain, ""); await ask("canvas", canvas);
			for (const [to, rests] of ends) {
				await ask("lifts", 0.25, 400, 400, 60);
				const is = await ask<Lift>("lifts", to, 400, 400, 60);
				said(`${kind(canvas)}, from 0.25, let go at ${to}`, is.rest.k);
				expect.soft(is.held, `the fingers let go at ${to}`).toBeCloseTo(to, 3);
				if (rests === 1) expect.soft(is.rest.k, `let go at ${to}`).toBe(1); else expect.soft(is.rest.k, `let go at ${to}`).toBeCloseTo(rests, 6);
			}
		});
	}, 60_000);

	const BESIDE: [string, [number, number, number][]][] = [
		["from 100 itself", [[1, 0.995, 1], [1, 1.0015, 1], [1, 0.98, 0.98], [1, 1.02, 1.02], [1, 1.04, 1.04]]],
		["from beside it", [[1.02, 1.04, 1.04], [1.02, 1.005, 1], [0.98, 0.997, 1], [0.988, 0.988, 0.988], [0.988, 0.997, 0.988], [0.988, 1.001, 1], [1.05, 1.04, 1.05]]],
	];
	for (const canvas of [true, false]) for (const [where, ways] of BESIDE) it(`begun within 3 percent of 100, ${kind(canvas)}, ${where}: on 100 within 1.2 percent of it, else where it ends; an end by its own begin is no zoom`, async ({ expect }) => {
		await inWindow(async ask => {
			await ask("open", NOTES.plain, ""); await ask("canvas", canvas);
			for (const [from, to, rests] of ways) {
				await ask("zoom", 0.5, 60); await ask("zoom", from, 60);
				expect.soft(await ask("zoomNow"), "premise: the note stands at").toBeCloseTo(from, 9);
				const l = await ask<Lift>("lifts", to, 400, 400, 60), is = l.rest.k;
				expect.soft(l.held, `from ${from}: the zoom the fingers let go at`).toBeCloseTo(to, 3);
				said(`${kind(canvas)}, from ${from}, let go at ${to}`, is);
				if (rests === 1) expect.soft(is, `from ${from}, let go at ${to}`).toBe(1); else expect.soft(is, `from ${from}, let go at ${to}`).toBeCloseTo(rests, 6);
			}
		});
	}, 60_000);

	it("home in two goes: 25 to 96, a pause, and 96 to 98.5", async ({ expect }) => {
		await inWindow(async ask => {
			await ask("open", NOTES.plain, ""); await ask("lifts", 0.25, 400, 400, 60);
			expect((await ask<Lift>("lifts", 0.96, 400, 400, 500)).rest.k).toBeCloseTo(0.96, 6);
			expect((await ask<Lift>("lifts", 0.985, 400, 400, 500)).rest.k).toBe(1);
		});
	}, 60_000);

	for (const by of ["fingers", "touchpad"]) it(`five steps of 1.5 percent with a pause after each lead away from 100, by ${by === "touchpad" ? "a touchpad, and the same steps back in one go lead onto it" : by}`, async ({ expect }) => {
		await inWindow(async ask => {
			await ask("open", NOTES.plain, "");
			for (const way of [1, -1]) {
				const each: number[] = [], px = Math.log(1.015) / 0.005;
				await ask("zoom", 0.5, 60); await ask("zoom", 1, 200);
				for (let i = 1; i <= 5; i++) each.push(by === "touchpad" ? await ask<number>("notches", -way, px) : (await ask<Lift>("lifts", 1.015 ** (way * i), 400, 400, 100)).rest.k);
				said(`five steps of 1.5 percent ${way > 0 ? "in" : "out"}, by ${by}`, each);
				each.forEach((k, i) => expect.soft(k, `${by}, step ${i + 1}, ${way > 0 ? "in" : "out"}`).toBeCloseTo(1.015 ** (way * (i + 1)), 6));
				if (by === "touchpad") expect.soft(await ask<number>("notches", way * 5, px, true), "and back").toBe(1);
			}
		});
	}, 60_000);

	for (const canvas of [true, false]) it(`one, two and three notches of a mouse wheel from 100, ${kind(canvas)}: none comes back to 100`, async ({ expect }) => {
		await inWindow(async ask => {
			await ask("open", NOTES.plain, ""); await ask("canvas", canvas);
			for (const n of [1, 2, 3, -1, -2, -3]) { await ask("zoom", 1, 200); expect.soft(await ask<number>("notches", n), `${n} notches`).toBeCloseTo(Math.exp(-0.2 * n), 6); }
		});
	}, 60_000);
});

function besideTheZoom(l: Lift, y: number): Way {
	const q = l.rest.k / l.held - 1, of: Record<string, [number, number]> = { fingers: [0, 0], left300: [-300, 0], right300: [300, 0], up300: [0, -300], down300: [0, 300], leftEdge: [2 - l.at, 0], rightEdge: [l.pane - 2 - l.at, 0], top: [0, 2 - y], foot: [0, 798 - y] };
	return Object.fromEntries(Object.entries(l.rest.moved).map(([name, m]) => [name, m && [Math.round((m[0] - of[name]![0] * q) * 100) / 100, Math.round((m[1] - of[name]![1] * q) * 100) / 100]]));
}
const outOf = (w: Across, pane: number) => (w ? Math.max(0, -w[0]) + Math.max(0, w[1] - pane) : NaN);

describe("the words as the fingers lift", () => {
	for (const note of ["plain", "headings"] as const) for (const canvas of [true, false]) for (const far of [false, true]) for (const to of [0.971, 0.988, 0.997, 1.012, 1.029]) it(`${note}, ${kind(canvas)}, ${far ? "far down after a scroll zoomed out" : "at the top"}, let go at ${to}: ${canvas ? "they go by the zoom round the fingers and by no more than 1 px beside it" : "up and down they go by the zoom round the fingers, and the page rests in its own place"}`, async ({ expect }) => {
		await inWindow(async ask => {
			await ask("open", NOTES[note], ""); await ask("canvas", canvas);
			const own = (await ask<Across>("across", 400))!;
			await ask("lifts", 0.25, 400, 400, 100); if (far) await ask("wheelTo", 330);
			const l = await ask<Lift>("lifts", to, 400, 400), beside = besideTheZoom(l, 400);
			said(`${note}, ${kind(canvas)}, ${far ? "far down" : "top"}, let go at ${to}`, { rests: l.rest.k, moved: l.rest.moved, beside, words: l.words, own });
			expect.soft(l.rest.k, `let go at ${to}`).toBe(1);
			for (const [name, m] of Object.entries(beside)) if (m) expect.soft(Math.max(canvas ? Math.abs(m[0]) : 0, Math.abs(m[1])), `let go at ${to}, ${name}`).toBeLessThanOrEqual(1);
			if (canvas) return;
			expect.soft(Math.abs(l.words[1]![0] - own[0]), `let go at ${to}: px the words stand beside their own place across the pane`).toBeLessThanOrEqual(1);
			expect.soft(outOf(l.words[1], l.pane), `let go at ${to}: px of the words out of the pane`).toBeLessThanOrEqual(Math.max(outOf(l.words[0], l.pane), outOf(own, l.pane)) + 0.5);
		});
	}, 90_000);
});

const truths = new Map<string, Promise<Truth>>();
const truthOf = (text: string): Promise<Truth> => {
	if (!truths.has(text)) truths.set(text, inWindow(async ask => { await ask("open", text, ""); return ask<Truth>("truth"); }));
	return truths.get(text)!;
};
const furthest = (off: Off) => Math.max(...Object.values(off).map(v => (v === null ? 1e6 : Math.abs(v))));
const FAR = [310, 325, 340, 355], FOOT = [470, 482, 494];
const linesOf = (lines: readonly number[], ties: Record<string, Tie>) => Object.fromEntries(lines.map(n => { const tie = ties[`${n}`]; return [`${n}`, tie ? tie.line : tie]; }));
const astray = (lines: readonly number[], now: Record<string, number | null | undefined>) => lines.filter(n => now[`${n}`] !== null && now[`${n}`] !== n);

describe("ink after a pinch home", () => {
	for (const [name, lines, at] of [["far down", FAR, 330], ["at the foot of the note", FOOT, 485]] as const) for (const [canvas, to] of [[true, 0.997], [true, 0.98], [false, 0.98]] as const) it(`old ink under headings never read at 100, ${kind(canvas)}, ${name}, let go at ${to}: on its words 6 s later with nothing pressed, never with another row's line, with its own one in the file from the second stroke on, and on its words and its own line within 6 s when either stroke's file is opened anew`, async ({ expect }) => {
		const truth = await truthOf(NOTES.headings), ink = Object.fromEntries(lines.map(n => [`${n}`, { line: n, from: 8 }])), own = Object.fromEntries(lines.map(n => [`${n}`, n]));
		const files = await inWindow(async ask => {
			await ask("open", NOTES.headings, await ask("old", lines.map(n => ({ id: `${n}`, y: truth.tops[n - 1]! + 8 }))));
			await ask("canvas", canvas); await ask("lifts", 0.25, 400, 400, 300); await ask("wheelTo", at); await ask("rest", 2000);
			const l = await ask<Lift>("lifts", to, 20, 400, 0);
			expect(Math.min(l.pane, l.words[1]?.[1] ?? -1e6) - Math.max(0, l.words[1]?.[0] ?? 0), "premise: px of the words in view").toBeGreaterThan(100);
			await ask("rest", 6000);
			const now = await ask<Record<string, number | null>>("now"), still = await ask<Off>("off", ink, true), off = await ask<Off>("off", ink);
			said(`${kind(canvas)}, ${name}, let go at ${to}`, { rests: l.rest.k, now, still, off });
			expect.soft(astray(lines, now), "with another row's line before any stroke").toEqual([]);
			expect.soft(furthest(off), "px off the words").toBeLessThanOrEqual(2);
			const saved: string[] = [];
			for (const stroke of ["first", "second"] as const) {
				expect.soft(await ask<number>("pen"), `the ${stroke} stroke, so that the page is saved`).toBe(1); await ask("rest", 1500);
				const kept = linesOf(lines, await ask<Record<string, Tie>>("ties"));
				said(`${kind(canvas)}, ${name}, let go at ${to}, in the file of the ${stroke} stroke`, kept);
				expect.soft(astray(lines, kept), `with another row's line in the file of the ${stroke} stroke`).toEqual([]);
				if (stroke === "second") expect.soft(kept, "in the file of the second stroke").toEqual(own);
				saved.push(await ask<string>("file"));
				await ask("rest", 1500);
			}
			return saved;
		});
		for (const [i, stroke] of ["first", "second"].entries()) await inWindow(async ask => {
			await ask("open", NOTES.headings, files[i]); await ask("rest", 1500);
			const soon = await ask<Off>("off", ink);
			await ask("rest", 6000);
			const off = await ask<Off>("off", ink), now = await ask<Record<string, number | null>>("now");
			said(`${kind(canvas)}, ${name}, let go at ${to}, opened anew from the file of the ${stroke} stroke`, { soon, off, now });
			if (stroke === "second") expect.soft(furthest(soon), "opened anew from the file of the second stroke: px off the words as it comes into the pane").toBeLessThanOrEqual(2);
			expect.soft(furthest(off), `opened anew from the file of the ${stroke} stroke: px off the words 6 s later`).toBeLessThanOrEqual(2);
			expect.soft(Object.fromEntries(lines.map(n => [`${n}`, now[`${n}`]])), `opened anew from the file of the ${stroke} stroke: the lines 6 s later`).toEqual(own);
		});
	}, 90_000);

	for (const to of [0.997, 0.975, 1.025]) it(`the pen right after the lift at ${to}: its stroke is on the row that was under it, and stays there`, async ({ expect }) => {
		await inWindow(async ask => {
			await ask("open", NOTES.headings, ""); await ask("lifts", 0.25, 400, 400, 300); await ask("wheelTo", 330); await ask("rest", 1500);
			const l = await ask<Lift>("lifts", to, 20, 400, 0, true), { under, made } = l.wrote!;
			expect.soft(made.length, `let go at ${to}: strokes`).toBe(1);
			await ask("rest", 5000);
			const row = await ask<[number, number] | null>("under", made[0]);
			said(`the pen right after the lift at ${to}`, { rests: l.rest.k, under, row });
			expect.soft(row?.[0], `let go at ${to}: the row`).toBe(under?.[0]);
			expect.soft(Math.abs((row?.[1] ?? 1e6) - (under?.[1] ?? 0)), `let go at ${to}: px further down it or up`).toBeLessThanOrEqual(1);
		});
	}, 90_000);
});
