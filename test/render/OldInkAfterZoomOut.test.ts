import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium, type Browser } from "playwright";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";
import type { Look, Off, Tie, Truth } from "./oldInkZoomedPage";

const here = (f: string) => fileURLToPath(new URL(f, import.meta.url));
const EXTRA_CSS = `body { --size-4-8: 32px; --file-margins: 0; --file-folding-offset: 0px; margin: 0; background: #fff; }
.markdown-source-view.mod-cm6 .cm-content>*{margin:0!important;display:block}
.cm-content>.cm-line{padding:0}
.cm-strong{font-weight:700}
.cm-line.real-heading{font-size:16px;font-weight:600;line-height:20.3px;border-bottom:1px solid #ccc}
.a-table{padding:16px;white-space:normal}
.a-table table{border-collapse:collapse;line-height:1.3}
.a-table td{padding:4px 8px;border:1px solid #ccc}
.a-callout{border:1px solid #ccc;padding:8px;white-space:normal}
.a-callout p{margin:0}
.a-picture p{margin:0;height:var(--picture,21px);overflow:hidden}`;
const BUILDS = { real: [], "heights of now": [["const atFull = this.mixed ?", "const atFull = false ?"]] } satisfies Record<string, string[][]>;
type Build = keyof typeof BUILDS;
const CURED = readFileSync(here("../../src/inline/LineAnchor.ts"), "utf8").includes("topsAtFull");
const scripts = new Map<Build, Promise<string>>();
const script = (of: Build): Promise<string> => {
	let changed = 0;
	if (!scripts.has(of)) scripts.set(of, build({ entryPoints: [here("./oldInkZoomedPage.ts")], bundle: true, write: false, format: "iife", platform: "browser", logLevel: "error", alias: { obsidian: here("./iphoneObsidianStub.ts") },
		plugins: [{ name: "the-cure-taken-out", setup(b) {
			if (BUILDS[of].length) b.onLoad({ filter: /[\\/]LineAnchor\.ts$/ }, a => {
				let s = readFileSync(a.path, "utf8");
				for (const [from, to] of BUILDS[of]) { changed += s.split(from!).length - 1; s = s.replace(from!, () => to!); }
				return { contents: s, loader: "ts" };
			});
		} }] }).then(b => { if (changed !== (CURED ? BUILDS[of].length : 0)) throw new Error(`${of}: ${changed} places changed`); return b.outputFiles[0]!.text; }));
	return scripts.get(of)!;
};
let browser: Browser;
beforeAll(async () => { await script("real"); browser = await chromium.launch({ headless: true, ignoreDefaultArgs: ["--hide-scrollbars"], args: ["--force-device-scale-factor=1", "--window-size=1200,1000", "--disable-lcd-text"] }); }, 180_000);
afterAll(() => browser?.close());

type Ask = <T>(what: string, ...a: unknown[]) => Promise<T>;
let reads = true;
async function inWindow<T>(of: Build, then: (ask: Ask) => Promise<T>, read = reads): Promise<T> {
	const context = await browser.newContext({ viewport: null, hasTouch: true });
	try {
		const page = await context.newPage(), errors: string[] = [];
		page.on("pageerror", e => errors.push(e.message.slice(0, 200)));
		await page.setContent('<!doctype html><body class="theme-light"></body>');
		await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS + EXTRA_CSS });
		await page.addScriptTag({ content: await script(of) });
		if (!read) await page.evaluate(() => (window as any).oi.source());
		const out = await then(<T>(what: string, ...a: unknown[]): Promise<T> => page.evaluate(([what, a]) => (window as any).oi[what](...a), [what, a] as const) as Promise<T>);
		expect(errors, "page errors").toEqual([]);
		return out;
	} finally { await context.close(); }
}
const truths = new Map<string, Promise<Truth>>();
const truthOf = (text: string): Promise<Truth> => {
	if (!truths.has(text)) truths.set(text, inWindow("real", async ask => {
		await ask("open", text, "");
		const t = await ask<Truth>("truth");
		said("the truth of a note", { first: t.tops.slice(0, 2), lines: t.tops.length, firstRowsNot15: t.high.slice(0, 40).map((h, i) => [i + 1, h]).filter(([, h]) => h !== 15).slice(0, 6) });
		return t;
	}));
	return truths.get(text)!;
};
type Ink = Record<string, { line: number; from: number }>;
const inkOn = (lines: number[]): Ink => Object.fromEntries(lines.map(n => [`${n}`, { line: n, from: 8 }]));
const none = (ink: Ink, v = 0) => Object.fromEntries(Object.keys(ink).map(id => [id, v]));
const said = (what: string, is: unknown) => console.log(`SAID ${what} | ${JSON.stringify(is)}`);
const furthest = (off: Off) => Math.max(...Object.values(off).map(v => (v === null ? 1e6 : Math.abs(v))));
const seen = (off: Off): Off => { const in_ = Object.entries(off).filter(([, v]) => v !== null); expect(in_.length, "premise: two strokes at least on drawn lines").toBeGreaterThan(1); return Object.fromEntries(in_); };
const isOwn = (tie: Tie, line: number, truth: Truth): boolean => tie === null || (tie.line === line && Math.abs(tie.top - truth.tops[line - 1]!) <= 0.5);
function onItsLine(what: string, ties: Record<string, Tie>, ink: Ink, truth: Truth) {
	expect.soft(Object.fromEntries(Object.keys(ink).map(id => [id, ties[id]?.line ?? null])), `${what}: the lines in the file`).toEqual(Object.fromEntries(Object.entries(ink).map(([id, i]) => [id, i.line])));
	expect.soft(Math.max(...Object.entries(ink).map(([id, i]) => Math.abs((ties[id]?.top ?? 1e6) - truth.tops[i.line - 1]!))), `${what}: the furthest a top in the file is off, px`).toBeLessThanOrEqual(0.5);
}

const row = (n: number) => `Line ${n} of the note, a few plain words.`, SAY = "words of a paragraph that runs over several rows of the page and ends somewhere, ";
const HEADINGS = Array.from({ length: 500 }, (_, i) => (i % 9 === 2 ? `## Part ${i + 1}` : row(i + 1))).join("\n");
const ROWS = Array.from({ length: 500 }, (_, i) => row(i + 1)).join("\n");
const PROSE = Array.from({ length: 200 }, (_, i) => (i % 7 === 2 ? `## Part ${i + 1}` : `Paragraph ${i + 1}: ${SAY.repeat(1 + (i * 5) % 17)}${"and so on ".repeat(i % 6)}`)).join("\n");

const BOLD = Array.from({ length: 260 }, (_, i) => (i % 9 === 2 ? `## Part ${i + 1}` : `Paragraph ${i + 1}: ${i % 3 ? "" : "**in bold** "}${SAY.repeat(1 + (i * 7) % 11)}${i % 6 ? "" : "and **again**, to its end"}`)).join("\n");
const P = 140, KINDS = [...Array.from({ length: P }, (_, i) => row(i + 1)), "## A heading", row(P + 2), row(P + 3), `## ${"A long heading of more words than fit ".repeat(4)}`, row(P + 5), row(P + 6),
	...Array.from({ length: 12 }, (_, i) => `| part ${i} | a few words |`), row(P + 19), row(P + 20), "> [!note] A callout", "> with a row of words", row(P + 23), row(P + 24), "![[picture]]", row(P + 26), row(P + 27),
	"```", "const a = 1;", "```", row(P + 31), ...Array.from({ length: 60 }, (_, i) => row(P + 32 + i))].join("\n");
const TABLE = [...Array.from({ length: P }, (_, i) => row(i + 1)), ...Array.from({ length: 30 }, (_, i) => `| part ${i} | a few words |`), ...Array.from({ length: 100 }, (_, i) => row(P + 31 + i))].join("\n");
const NOTED = [...Array.from({ length: P }, (_, i) => row(i + 1)), "> [!note] A callout", ...Array.from({ length: 19 }, (_, i) => `> row ${i} of its words`), ...Array.from({ length: 100 }, (_, i) => row(P + 21 + i))].join("\n");

async function openedAgain(ask: Ask, text: string, to: number, k: number): Promise<number> {
	await ask("close"); await ask("open", text, null);
	const at = await ask<number>("at");
	expect(Math.abs(at / k - 1), `premise: opened again it is at ${k}, as it was closed`).toBeLessThan(0.002);
	await ask("jump", to);
	return at;
}

type How = { build?: Build; read?: boolean; first?: number; k?: number; typed?: "zoomed out" | "back at 100"; closed?: boolean; caret?: boolean; by?: number; into?: number };
async function trip(text: string, ink: Ink, to: number, o: How = {}) {
	const truth = await truthOf(text), rows = truth.tops.length, k = o.k ?? 0.25;
	return inWindow(o.build ?? "real", async ask => {
		const file = await ask<string>("old", Object.entries(ink).map(([id, { line, from }]) => ({ id, y: truth.tops[line - 1]! + from })));
		expect(await ask("open", text, file), "premise: all its ink has come").toBe(Object.keys(ink).length);
		await ask("jump", to);
		if (o.first) await ask("rest", o.first);
		if (o.caret) await ask("caretAtEnd");
		if (o.by) await ask("zoom", o.by);
		await ask("zoom", k);
		if (o.typed === "zoomed out") await ask("type", 5, "typed\n");
		const out = await ask<Off>("off", ink, true);
		if (o.into) { expect(await ask("caret", o.into), "premise: no callout is drawn as a block").toBe(0); await ask("rest", 2000); }
		const again = o.closed ? await openedAgain(ask, text, to, k) : null;
		expect(await ask("pen"), "premise: the pen made a stroke").toBe(1);
		const far = await ask<Record<string, Tie>>("ties");
		if (o.into) expect(await ask("caret", 1), "premise: the callout is drawn as a block again").toBe(1);
		await ask("zoom", 1);
		expect(Math.abs(await ask<number>("at") - 1), "premise: at 100 percent before it is gone through").toBeLessThan(0.002);
		if (o.typed === "back at 100") await ask("type", 5, "typed\n");
		const still = await ask<Off>("off", ink, true);
		const tries: number[] = [];
		for (let n = 1, at = -Infinity; n <= rows; n++) if (truth.tops[n - 1]! > at + 1400) { at = truth.tops[n - 1]!; tries.push(await ask<number>("jump", n)); }
		expect(Math.max(...tries), "premise: each line it stops at was drawn, scrolls it took").toBeLessThan(20);
		await ask("rest");
		const back = await ask<Off>("off", ink);
		expect(await ask("pen"), "premise: the pen made a stroke at the end").toBe(1);
		const ties = await ask<Record<string, Tie>>("ties"), json = await ask<string>("file");
		const anew = o.typed ? null : await inWindow(o.build ?? "real", async ask => { await ask("open", text, json); return ask<Off>("off", ink); }, o.read);
		return { out, again, far, still, back, ties, anew, truth };
	}, o.read);
}
type Trip = Awaited<ReturnType<typeof trip>>;
function right(what: string, t: Trip, ink: Ink): void {
	said(what, { ...(t.again === null ? {} : { "opened again at": t.again }), out: t.out, still: t.still, back: t.back, anew: t.anew, far: Object.keys(ink).map(id => t.far[id]), ties: Object.keys(ink).map(id => t.ties[id]) });
	expect.soft(furthest(t.back), `${what}: gone through at 100, the furthest off its words, px`).toBeLessThanOrEqual(0.5);
	if (t.anew) expect.soft(furthest(t.anew), `${what}: opened anew from its file`).toBeLessThanOrEqual(0.5);
	onItsLine(what, t.ties, ink, t.truth);
	for (const [id, { line }] of Object.entries(ink)) if (t.far[id]) expect.soft([t.far[id]!.line, Math.abs(t.far[id]!.top - t.truth.tops[line - 1]!) <= 0.5], `${what}: a line in the file while zoomed out`).toEqual([line, true]);
}

async function inTheApp(text: string, ink: Ink, to: number, { zooms, down, closed, caret }: { zooms: number[]; down?: number[]; closed?: boolean; caret?: boolean }) {
	const truth = await truthOf(text);
	const t = await inWindow("real", async ask => {
		const file = await ask<string>("old", Object.entries(ink).map(([id, { line, from }]) => ({ id, y: truth.tops[line - 1]! + from })));
		expect(await ask("open", text, file), "premise: all its ink has come").toBe(Object.keys(ink).length);
		if (!down) await ask("jump", to);
		if (caret) await ask("caretAtEnd");
		for (const k of zooms) expect(Math.abs(await ask<number>("zoom", k) / k - 1), "premise: the zoom as asked").toBeLessThan(0.002);
		for (const n of down ?? []) await ask("jump", n);
		const out = await ask<Look[]>("watch", ink, 2000);
		const again = closed ? await openedAgain(ask, text, to, zooms.at(-1)!) : null;
		expect(await ask("pen"), "premise: the pen made a stroke").toBe(1);
		const far = await ask<Record<string, Tie>>("ties");
		if (zooms.length) await ask("zoom", 1, 0);
		expect(Math.abs(await ask<number>("at") - 1), "premise: home at 100 percent").toBeLessThan(0.002);
		if (closed || down) await ask("jump", to);
		const home = await ask<Look[]>("watch", ink, 6000);
		expect(await ask("pen"), "premise: the pen made a stroke at the end").toBe(1);
		return { out, again, far, home, ties: await ask<Record<string, Tie>>("ties"), json: await ask<string>("file") };
	}, true);
	const anew = await inWindow("real", async ask => {
		await ask("open", text, t.json); await ask("jump", to);
		return { looks: await ask<Look[]>("watch", ink, 6000), off: await ask<Off>("off", ink) };
	}, true);
	return { ...t, anew, truth };
}
function rightInTheApp(what: string, t: Awaited<ReturnType<typeof inTheApp>>, ink: Ink, still: boolean): void {
	const lines = (ties: Record<string, Tie>) => Object.fromEntries(Object.keys(ink).map(id => [id, ties[id] ? ties[id]!.line : null]));
	const short = (l: Look) => ({ ms: l.ms, off: Object.fromEntries(Object.keys(ink).map(id => [id, l.ink[id]!.off])), lines: lines(Object.fromEntries(Object.keys(ink).map(id => [id, l.ink[id]!.tie]))) });
	said(`as in the app, ${what}`, { ...(t.again === null ? {} : { "opened again at": t.again }), out: t.out.map(short), far: lines(t.far), home: t.home.map(short), ties: Object.keys(ink).map(id => t.ties[id]), anew: t.anew.looks.map(short), off: t.anew.off });
	const own = (id: string, tie: Tie) => isOwn(tie, ink[id]!.line, t.truth);
	for (const [when, looks] of [["zoomed out", t.out], ["home at 100", t.home], ["opened anew", t.anew.looks]] as const) for (const id of Object.keys(ink)) {
		expect.soft(looks.filter(l => !own(id, l.ink[id]!.tie)).map(l => [l.ms, l.ink[id]!.tie]), `${when}, stroke ${id}: a line that is not its own, and when`).toEqual([]);
		const off = looks.map(l => l.ink[id]!.off).filter(v => v !== null);
		if (still && off.length) expect.soft(Math.max(...off) - Math.min(...off), `${when}, stroke ${id}: how far it moved against its words while nobody did anything, px`).toBeLessThanOrEqual(1);
	}
	for (const id of Object.keys(ink)) expect.soft(own(id, t.far[id] ?? null), `stroke ${id}: the line in the file after the stroke out there is its own, if it has one`).toBe(true);
	const there = t.out.at(-1)!.ink;
	seen(Object.fromEntries(Object.keys(ink).map(id => [id, there[id]!.off])));
	for (const [id, { line, from }] of Object.entries(ink)) {
		const { off, tie, paper } = there[id]!;
		if (off !== null && Math.abs(off) > 3) expect.soft([tie, Math.abs(paper - (t.truth.tops[line - 1]! + from)) <= 0.5], `zoomed out, stroke ${id}, ${off} px off its words: its line, and whether it is on the paper where it was written`).toEqual([null, true]);
	}
	for (const [when, looks] of [["6 s after the page rests at 100", t.home], ["opened anew, after 6 s", t.anew.looks]] as const) {
		const last = looks.at(-1)!.ink;
		expect.soft(furthest(seen(Object.fromEntries(Object.keys(ink).map(id => [id, last[id]!.off])))), `${when}: the furthest off its words, px`).toBeLessThanOrEqual(0.5);
		onItsLine(when, Object.fromEntries(Object.keys(ink).map(id => [id, last[id]!.tie])), ink, t.truth);
	}
	onItsLine("in the file of one new stroke", t.ties, ink, t.truth);
	expect.soft(furthest(t.anew.off), "opened anew, each line gone to: the furthest off its words, px").toBeLessThanOrEqual(0.5);
}

function neverWrong(what: string, t: Trip, ink: Ink): void {
	said(what, { out: t.out, still: t.still, back: t.back, far: Object.keys(ink).map(id => t.far[id]), ties: Object.keys(ink).map(id => t.ties[id]) });
	expect.soft(furthest(t.back), `${what}: gone through at 100, the furthest off its words, px`).toBeLessThanOrEqual(0.5);
	for (const [when, ties] of [["zoomed out", t.far], ["at the end", t.ties]] as const) for (const [id, { line }] of Object.entries(ink))
		if (ties[id]) expect.soft([ties[id]!.line, Math.abs(ties[id]!.top - t.truth.tops[line - 1]!) <= 0.5], `${what}, ${when}: a line in the file`).toEqual([line, true]);
}

describe("ink without a line far down a note, zoomed out and back", () => {
	beforeAll(() => { reads = false; });
	afterAll(() => { reads = true; });
	const FAR = inkOn([20, 130, 180, 221, 226]), TO = 215, PROSED = inkOn([5, 26, 33, 46, 48, 50]);
	const DOWN = [60, 110, 160, 200, TO];
	const READ = 5000;
	const WALKS: [string, string, Ink, number, How][] = [
		["headings and plain rows", HEADINGS, FAR, TO, {}],
		["headings and plain rows, those above the pane read before the zoom", HEADINGS, FAR, TO, { read: true, first: READ }],
		["plain rows alone at 25.6 percent", ROWS, FAR, TO, { k: 0.256 }],
		["plain rows alone at 10.6 percent", ROWS, FAR, TO, { k: 0.106 }],
		["headings, closed at 25 and opened again in the same app, and only then a stroke", HEADINGS, FAR, TO, { closed: true }],
		["paragraphs of every length", PROSE, PROSED, 45, {}],
	];
	for (const [what, text, ink, to, how] of WALKS) {
		let made: Promise<Trip> | null = null;
		const once = () => (made ??= trip(text, ink, to, how));
		it(`${what}: gone through at 100 it stands on its own line, here, in the file and opened anew`, async () => right(what, await once(), ink), 120_000);
		if (how.closed) continue;
		const unread = text !== ROWS && !how.first;
		it(`${what}: at once on its words, ${unread ? "" : "zoomed out and "}back at 100`, async () => {
			const t = await once(), { high, at25 } = t.truth;
			const other = high.map((h, i) => [i + 1, h, at25[i]!] as const).filter(([, h, o]) => Math.round(o / 15.04) !== Math.round(h / 15) && h % 15 === 0);
			said(`${what}: rows`, { third: [high[2], at25[2]], fourth: [high[3], at25[3]], longer: high.filter(h => h > 29).length, breakOtherwiseAt25: other.length, some: other.slice(0, 5) });
			if (text === HEADINGS) expect(at25[2]! - high[2]!, "premise: a heading stands higher at 25 percent than its share, px").toBeGreaterThan(2);
			if (how.first) onItsLine("zoomed out", t.far, ink, t.truth);
			if (!unread) expect.soft(furthest(seen(t.out)), "zoomed out, the furthest off its words, px").toBeLessThanOrEqual(3);
			expect.soft(furthest(seen(t.still)), "back at 100, nothing scrolled").toBeLessThanOrEqual(0.5);
		}, 120_000);
	}
	const APP: [string, string, Ink, number, Parameters<typeof inTheApp>[3]][] = [
		["headings and plain rows", HEADINGS, FAR, TO, { zooms: [0.25] }],
		["headings, closed at 25 and opened again in the same app, and only then a stroke", HEADINGS, FAR, TO, { zooms: [0.25], closed: true }],
		["headings, the caret at the text's end", HEADINGS, FAR, TO, { zooms: [0.25], caret: true }],
		["paragraphs of every length", PROSE, PROSED, 45, { zooms: [0.25] }],
		["zoomed out and in four times, the place first gone to at 25 percent", HEADINGS, FAR, TO, { zooms: [0.25, 1, 0.1, 1, 0.5, 1, 0.6, 1, 0.25], down: DOWN }],
		["the place first gone to at 98 percent", HEADINGS, FAR, TO, { zooms: [0.98], down: DOWN }],
		["the place first gone to at 98 percent, after 25 and 100", HEADINGS, FAR, TO, { zooms: [0.25, 1, 0.98], down: DOWN }],
		["headings, never zoomed", HEADINGS, FAR, TO, { zooms: [] }],
	];
	for (const [what, text, ink, to, how] of APP) it(`as in the app, ${what}: never a line that is not its own and still while nobody does anything; 6 s after the page rests at 100 the ink is on its words, and so in the file of one new stroke, opened anew`,
		async () => rightInTheApp(what, await inTheApp(text, ink, to, how), ink, how.zooms.length > 0), 120_000);
	async function outAndBack(k: number | null, ms: number, closed: boolean) {
		const truth = await truthOf(HEADINGS), ink = FAR;
		const t = await inWindow("real", async ask => {
			const file = await ask<string>("old", Object.entries(ink).map(([id, { line, from }]) => ({ id, y: truth.tops[line - 1]! + from })));
			expect(await ask("open", HEADINGS, file), "premise: all its ink has come").toBe(Object.keys(ink).length);
			await ask("jump", TO);
			if (k !== null) { await ask("zoom", k, ms); await ask("zoom", 1, 0); }
			const landed = await ask<Off>("off", ink, true);
			if (closed) { await ask("close"); await ask("open", HEADINGS, null); await ask("jump", TO); }
			else await ask("rest", 2000);
			const rest = await ask<Off>("off", ink, true);
			await ask("jump", 100); await ask("jump", TO); await ask("rest", 2000);
			const scrolled = await ask<Off>("off", ink, true);
			expect(await ask("pen"), "premise: the pen made a stroke").toBe(1);
			return { landed, rest, scrolled, ties: await ask<Record<string, Tie>>("ties"), json: await ask<string>("file") };
		});
		const anew = await inWindow("real", async ask => { await ask("open", HEADINGS, t.json); return ask<Off>("off", ink); });
		said(`OWN out to ${k ?? "no zoom"}, ${ms} ms there${closed ? ", then closed" : ""}`, { landed: t.landed, rest: t.rest, scrolled: t.scrolled, anew, ties: Object.keys(ink).map(id => t.ties[id]) });
		for (const [id, { line }] of Object.entries(ink)) if (t.ties[id]) expect.soft([t.ties[id]!.line, Math.abs(t.ties[id]!.top - truth.tops[line - 1]!) <= 0.5], "its line in the file, if it has one").toEqual([line, true]);
		return { "back at 100": seen(t.landed), "at rest": seen(t.rest), "after a scroll": seen(t.scrolled), "opened anew": anew };
	}
	for (const k of [0.1, 0.25]) for (const [how, ms] of [["with a rest there", 2000], ["and back at once", 0]] as const) it(`headings above it, out to ${k * 100} percent ${how}, nothing else done: within 2 px of its words back at 100, at rest, after a scroll and opened anew`, async () => {
		for (const [when, off] of Object.entries(await outAndBack(k, ms, false))) expect.soft(furthest(off), `${when}, the furthest off its words, px`).toBeLessThanOrEqual(2);
	}, 120_000);
	it("headings above it, out to 10 and to 25 percent, back at once and closed before anything ran over its ink: opened again it stands no further off its words than in the same note never zoomed, and no wrong line in the file", async () => {
		const never = await outAndBack(null, 0, true);
		for (const k of [0.1, 0.25]) {
			const t = await outAndBack(k, 0, true);
			for (const when of ["at rest", "after a scroll", "opened anew"] as const) for (const [id, off] of Object.entries(never[when])) expect.soft(Math.abs(t[when][id] ?? 1e6) - Math.abs(off!), `out to ${k}, ${when}, stroke ${id}: how much further off its words than there, px`).toBeLessThanOrEqual(2);
		}
	}, 120_000);
	it("by the heights of now, in a pane that reads nothing above it, it takes a line further up, so these cells see it", async () => {
		const t = await trip(HEADINGS, FAR, TO, { build: "heights of now" });
		said("headings, the heights of now", { out: t.out, still: t.still, back: t.back, anew: t.anew, ties: Object.keys(FAR).map(id => t.ties[id]) });
		expect(t.ties["221"]!.line).toBeLessThan(221);
		expect(Math.abs(t.back["221"]!)).toBeGreaterThan(20);
	}, 120_000);
	it("a note never zoomed, and ink that has its line: the file is the same with the cure and without", async () => {
		const truth = await truthOf(HEADINGS), files: Record<string, unknown[]> = {};
		for (const of of ["real", "heights of now"] as const) files[of] = await inWindow(of, async ask => {
			const file = await ask<string>("old", Object.entries(FAR).map(([id, { line, from }]) => ({ id, y: truth.tops[line - 1]! + from })));
			await ask("open", HEADINGS, file);
			for (const n of [60, 110, 160, 200, TO]) await ask("jump", n);
			await ask("type", 5, "typed\n"); await ask("pen");
			const old = async () => (JSON.parse(await ask<string>("file")).strokes as any[]).filter(s => FAR[s.id]).map(s => JSON.stringify(s));
			const never = await old();
			await ask("zoom", 0.25); await ask("pen"); await ask("zoom", 1); await ask("pen");
			return [never, await old()];
		});
		said("never zoomed, and then with its lines", files.real);
		expect(files.real).toEqual(files["heights of now"]);
	}, 120_000);
	it("somebody who is always at 60 percent and then at 125: no wrong line in the file", async () => {
		const truth = await truthOf(HEADINGS), ink = FAR;
		const t = await inWindow("real", async ask => {
			const file = await ask<string>("old", Object.entries(ink).map(([id, { line, from }]) => ({ id, y: truth.tops[line - 1]! + from })));
			await ask("open", HEADINGS, file); await ask("zoom", 0.6); await ask("jump", 100); await ask("jump", TO);
			const out = await ask<Off>("off", ink);
			expect(await ask("pen"), "premise: the pen made a stroke").toBe(1);
			const ties = await ask<Record<string, Tie>>("ties");
			await ask("zoom", 1.25);
			return { out, ties, near: await ask<Off>("off", ink) };
		});
		said("at 60, then at 125", { out: t.out, near: t.near, ties: Object.keys(ink).map(id => t.ties[id]) });
		for (const [id, { line }] of Object.entries(ink)) if (t.ties[id]) expect.soft([t.ties[id]!.line, Math.abs(t.ties[id]!.top - truth.tops[line - 1]!) <= 0.5], "its line in the file, if it has one").toEqual([line, true]);
	}, 120_000);
	it("the place first gone to at 98 percent, after 25 and 100, in a pane that reads nothing above it: never a line that is not its own, and its own once gone past at 100, in the file and opened anew", async () => {
		const truth = await truthOf(HEADINGS), ink = FAR;
		const t = await inWindow("real", async ask => {
			const file = await ask<string>("old", Object.entries(ink).map(([id, { line, from }]) => ({ id, y: truth.tops[line - 1]! + from })));
			expect(await ask("open", HEADINGS, file), "premise: all its ink has come").toBe(Object.keys(ink).length);
			for (const k of [0.25, 1, 0.98]) expect(Math.abs(await ask<number>("zoom", k) / k - 1), "premise: the zoom as asked").toBeLessThan(0.002);
			for (const n of DOWN) await ask("jump", n);
			const out = await ask<Look[]>("watch", ink, 2000);
			await ask("zoom", 1); await ask("jump", TO);
			const home = await ask<Look[]>("watch", ink, 6000);
			for (const n of [1, ...DOWN]) await ask("jump", n);
			await ask("rest", 2000);
			const past = await ask<Off>("off", ink);
			expect(await ask("pen"), "premise: the pen made a stroke").toBe(1);
			return { out, home, past, ties: await ask<Record<string, Tie>>("ties"), json: await ask<string>("file") };
		});
		const anew = await inWindow("real", async ask => { await ask("open", HEADINGS, t.json); return ask<Off>("off", ink); });
		said("first gone to at 98, nothing read above", { out: t.out, home: t.home, past: t.past, anew, ties: Object.keys(ink).map(id => t.ties[id]) });
		for (const l of [...t.out, ...t.home]) for (const [id, { line }] of Object.entries(ink)) expect.soft(isOwn(l.ink[id]!.tie, line, truth), `stroke ${id}, its line in the note: ${JSON.stringify(l.ink[id]!.tie)}`).toBe(true);
		expect.soft(furthest(seen(Object.fromEntries(Object.entries(t.home.at(-1)!.ink).map(([id, l]) => [id, l.off])))), "back at 100, the furthest off its words, px").toBeLessThanOrEqual(1);
		expect.soft(furthest(t.past), "gone past at 100, the furthest off its words, px").toBeLessThanOrEqual(0.5);
		expect.soft(furthest(anew), "opened anew from its file").toBeLessThanOrEqual(0.5);
		onItsLine("gone past at 100", t.ties, ink, truth);
	}, 120_000);
	const LOW: [string, string, Ink, number, How][] = [
		["headings", HEADINGS, FAR, TO, {}],
		["paragraphs never read at 100, at 60 percent and then at 25", PROSE, PROSED, 1, { by: 0.6 }],
		["paragraphs with bold words never read at 100, at 60 percent and then at 25", BOLD, inkOn([20, 60, 90, 120]), 1, { by: 0.6 }],
	];
	for (const [what, text, ink, to, how] of LOW) it(`the caret at the text's end, ${what}: the right line or none, and the right one once gone through at 100`, async () => {
		const t = await trip(text, ink, to, { ...how, caret: true });
		neverWrong(`the caret at the end, ${what}`, t, ink);
	}, 120_000);
	for (const k of [0.25, 0.27]) it(`paragraphs with bold words at ${k * 100} percent: the right line or none, and the right one once gone through at 100`, async () => {
		const lines = [20, 60, 90, 120, 150, 155, 160], t = await trip(BOLD, inkOn(lines), 150, { k });
		said(`bold at ${k}`, { without: lines.filter(n => !t.far[n]), rows: t.truth.high.map((h, i) => [h, t.truth.at25[i]!] as const).filter((_, i) => i % 3 === 0 && i % 9 !== 2).slice(0, 8) });
		right(`bold at ${k}`, t, inkOn(lines));
	}, 120_000);
});

describe("a note whose rows below the first screens were never drawn at 100 percent, zoomed out as the first thing", () => {
	const noLine = (t: Trip, lines: number[]) => expect.soft(Object.fromEntries(lines.map(n => [n, t.far[n] ?? null])), "in the file while zoomed out").toEqual(Object.fromEntries(lines.map(n => [n, null])));
	it("a heading, a table, a callout, a picture and code: ink below has no line in the file, and its own once they are read at 100", async () => {
		const under = [P + 2, P + 5, P + 19, P + 23, P + 26, P + 31, P + 70], ink = inkOn([20, ...under]), t = await trip(KINDS, ink, 1);
		said("kinds: rows", { high: t.truth.high.slice(P, P + 31), at25: t.truth.at25.slice(P, P + 31) });
		noLine(t, under);
		right("kinds", t, ink);
	}, 120_000);
	it("a callout of twenty lines, which stands there as its lines while the caret is in it: ink below has no line in the file, and its own once the callout was read at 100", async () => {
		const under = [P + 25, P + 60], ink = inkOn(under), t = await trip(NOTED, ink, 1, { into: P + 10 });
		said("a long callout: its height", [t.truth.high[P + 19], t.truth.at25[P + 19]]);
		noLine(t, under);
		right("a long callout the caret was in", t, ink);
	}, 120_000);
	for (const typed of [undefined, "zoomed out", "back at 100"] as const) it(`a table of 30 rows${typed ? `, a line typed above ${typed}` : ""}: the same`, async () => {
		const under = [P + 35, P + 90], t = await trip(TABLE, inkOn(under), 1, { typed });
		said("a long table: its height", [t.truth.high[P + 29], t.truth.at25[P + 29]]);
		noLine(t, under);
		right(`a long table, typed ${typed ?? "nothing"}`, t, inkOn(under));
	}, 120_000);
});
