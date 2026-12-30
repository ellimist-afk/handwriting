import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium, type Browser } from "playwright";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";
import type { Off, Tie, Truth } from "./oldInkZoomedPage";

const here = (f: string) => fileURLToPath(new URL(f, import.meta.url));
const EXTRA_CSS = `body { --size-4-8: 32px; --file-margins: 0; --file-folding-offset: 0px; margin: 0; background: #fff; }
.markdown-source-view.mod-cm6 .cm-content>*{margin:0!important;display:block}
.cm-content>.cm-line{padding:0}
.cm-line.real-heading{font-size:16px;font-weight:600;line-height:20.3px;border-bottom:1px solid #ccc}
.a-callout{border:1px solid #ccc;padding:8px;white-space:normal}
.a-callout p{margin:0}
.a-picture p{margin:0;height:200px;overflow:hidden}`;
type Build = "real" | "heights of now" | "rows never drawn count as read, by the heights of now";
const NOW = "const atFull = this.mixed ? Float64Array.from({ length: through + 2 }, (_, n) => (n ? this.trueTop(n) : 0)) : null";
const BUILDS: Record<Build, [string, string, string][]> = {
	real: [],
	"heights of now": [["LineAnchor.ts", "const atFull = this.mixed ? this.topsAtFull(through + 1, layout, soon) : null", NOW]],
	"rows never drawn count as read, by the heights of now": [["LineAnchor.ts", "const atFull = this.mixed ? this.topsAtFull(through + 1, layout, soon) : null", NOW], ["InkOverlayLineAnchors.ts", "anchors.drawn(from, to, !only, measure)", "anchors.drawn(1, to, !only, measure)"]],
};
const CURED = readFileSync(here("../../src/inline/LineAnchor.ts"), "utf8").includes("topsAtFull");
const scripts = new Map<Build, Promise<string>>();
const script = (of: Build): Promise<string> => {
	let changed = 0;
	const edits = BUILDS[of].filter(([file]) => CURED || file !== "LineAnchor.ts");
	if (!scripts.has(of)) scripts.set(of, build({ entryPoints: [here("./strokeBesideOldInkPage.ts")], bundle: true, write: false, format: "iife", platform: "browser", logLevel: "error", alias: { obsidian: here("./iphoneObsidianStub.ts") },
		plugins: [{ name: "the-wait-taken-out", setup(b) {
			if (edits.length) b.onLoad({ filter: /[\\/](LineAnchor|InkOverlayLineAnchors)\.ts$/ }, a => {
				let s = readFileSync(a.path, "utf8");
				for (const [file, from, to] of edits) if (a.path.split(/[\\/]/).at(-1) === file) { changed += s.split(from).length - 1; s = s.replace(from, () => to); }
				return { contents: s, loader: "ts" };
			});
		} }] }).then(b => { if (changed !== edits.length) throw new Error(`${of}: ${changed} places changed`); return b.outputFiles[0]!.text; }));
	return scripts.get(of)!;
};
let browser: Browser;
beforeAll(async () => { await script("real"); browser = await chromium.launch({ headless: true, ignoreDefaultArgs: ["--hide-scrollbars"], args: ["--force-device-scale-factor=1", "--window-size=1200,1000", "--disable-lcd-text"] }); }, 180_000);
afterAll(() => browser?.close());

type Ask = <T>(what: string, ...a: unknown[]) => Promise<T>;
async function inWindow<T>(of: Build, then: (ask: Ask) => Promise<T>): Promise<T> {
	const context = await browser.newContext({ viewport: null, hasTouch: true });
	try {
		const page = await context.newPage(), errors: string[] = [];
		page.on("pageerror", e => { errors[errors.length] = e.message.slice(0, 200); });
		await page.setContent('<!doctype html><body class="theme-light"></body>');
		await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS + EXTRA_CSS });
		await page.addScriptTag({ content: await script(of) });
		const out = await then(<T>(what: string, ...a: unknown[]): Promise<T> => page.evaluate(([what, a]) => (window as any).oi[what](...a), [what, a] as const) as Promise<T>);
		expect(errors, "page errors").toEqual([]);
		return out;
	} finally { await context.close(); }
}
const truths = new Map<string, Promise<Truth>>();
const truthOf = (text: string): Promise<Truth> => {
	if (!truths.has(text)) truths.set(text, inWindow("real", async ask => { await ask("open", text, ""); return ask<Truth>("truth"); }));
	return truths.get(text)!;
};
const said = (what: string, is: unknown) => console.log(`SAID ${what} | ${JSON.stringify(is)}`);
type Ink = Record<string, { line: number; from: number }>;
const inkOn = (lines: number[]): Ink => Object.fromEntries(lines.map(n => [`${n}`, { line: n, from: 8 }]));
const furthest = (off: Off) => Math.max(...Object.values(off).map(v => (v === null ? 1e6 : Math.abs(v))));
const drawnOf = (off: Off): Off => Object.fromEntries(Object.entries(off).filter(([, v]) => v !== null));
const strokesOf = (json: string) => JSON.parse(json).strokes as Record<string, unknown>[];
const lineOf = (json: string, id: string) => (strokesOf(json).find(q => q.id === id)?.lineAnchor as { line: number } | null | undefined)?.line ?? null;
const places = (json: string, ids: string[]) => Object.fromEntries(ids.map(id => { const all = strokesOf(json).filter(q => q.id === id), s = all[0]; return [id, s && all.length === 1 ? { points: s.pts ?? s.ptsd ?? "none", line: s.lineAnchor ?? null } : `${all.length} times`]; }));
const pointsOf = (json: string, ids: string[]) => Object.fromEntries(Object.entries(places(json, ids)).map(([id, p]) => [id, typeof p === "string" ? p : p.points]));
const lowerAt100 = ({ high, at25 }: Truth, line: number, row: number): number => { let by = 0; for (let n = line; n < row; n++) by += at25[n - 1]! - high[n - 1]!; return by; };

const SAY = "words of a paragraph that runs over several rows of the page and ends somewhere, ";
const LONG = Array.from({ length: 300 }, (_, i) => (i % 7 === 2 ? `## Part ${i + 1}` : `Paragraph ${i + 1}: ${SAY.repeat(1 + (i * 5) % 17)}${"and so on ".repeat(i % 6)}`)).join("\n");
const PICTURED = LONG.split("\n").map((row, i) => (i === 119 ? "![[picture]]" : row)).join("\n");
const PARTS = Array.from({ length: 500 }, (_, i) => (i >= 140 && i % 9 === 2 ? `## Part ${i + 1}` : `Line ${i + 1} of the note, a few plain words.`)).join("\n");
const TABLED = Array.from({ length: 500 }, (_, i) => (i >= 140 && i < 170 ? `| part ${i} | a few words |` : `Line ${i + 1} of the note, a few plain words.`)).join("\n");
const CALLOUTS = Array.from({ length: 500 }, (_, i) => (i >= 140 && i < 260 && (i - 140) % 24 < 3 ? ["> [!note] A callout", "> with a row of words", `> and ${SAY.repeat(4)}`][(i - 140) % 24]! : `Line ${i + 1} of the note, a few plain words.`)).join("\n");

type Case = { text: string; ink: Ink; waits: string[]; to: number; first: "zoom" | "jump" | "scroll"; stays?: boolean };
const BELOW = ["232", "240", "250", "256", "268", "280"], UNDER = ["160", "200", "230", "260", "300"], DEEP = ["175", "230", "335", "400", "463"], NOTED = ["150", "200", "335", "381", "463"];
const CASES = {
	"zoomed out, then at one go down past rows never on the screen": { text: LONG, ink: inkOn([20, ...BELOW.map(Number)]), waits: BELOW, to: 230, first: "zoom" },
	"at one go down past rows never on the screen and a picture above them, then zoomed out": { text: PICTURED, ink: inkOn([20, ...BELOW.map(Number)]), waits: BELOW, to: 230, first: "jump" },
	"zoomed out as the first thing, below headings not read at 100 percent": { text: PARTS, ink: inkOn([20, ...UNDER.map(Number)]), waits: UNDER, to: 150, first: "zoom" },
	"zoomed out, then scrolled down by a hand, below a table not read at 100 percent": { text: TABLED, ink: inkOn([20, ...DEEP.map(Number)]), waits: DEEP, to: 330, first: "scroll" },
	"zoomed out with two fingers, scrolled down by a hand, below callouts not read at 100 percent, and back at 100 in the same opening": { text: CALLOUTS, ink: inkOn([20, ...NOTED.map(Number)]), waits: NOTED, to: 330, first: "scroll", stays: true },
} satisfies Record<string, Case>;

async function written<T>(of: Build, { text, ink, to, first, stays }: Case, then: (ask: Ask, wrote: string, row: number | null) => Promise<T>) {
	const truth = await truthOf(text), ids = Object.keys(ink);
	return inWindow(of, async ask => {
		const at = (more: number) => Object.entries(ink).map(([id, { line, from }]) => ({ id, y: truth.tops[line - 1]! + from + more }));
		const lower = await ask<string>("old", at(0.5)), given = await ask<string>("old", at(0));
		expect(pointsOf(lower, ids), "premise: ink half a px lower has other points in the file").not.toEqual(pointsOf(given, ids));
		expect(await ask("open", text, given), "premise: all its ink has come").toBe(ids.length);
		let before: Off = {};
		if (first === "jump") {
			await ask("jump", to);
			await ask("rest", 2000);
			before = drawnOf(await ask<Off>("off", ink, true));
		}
		if (stays) expect(await ask("fingers", 0.25, 1000), "premise: two fingers zoomed out").toBe(0.25);
		else await ask("zoom", 0.25);
		if (first === "zoom") await ask("jump", to);
		if (first === "scroll") await ask("readOn", to);
		await ask("rest", 2000);
		const off = drawnOf(await ask<Off>("off", ink, true));
		expect(await ask("pen"), "premise: the pen made a stroke").toBe(1);
		const saved = await ask<string>("file"), wrote = strokesOf(saved).map(s => s.id as string).filter(id => !ink[id]);
		expect(wrote.length, "premise: it is in the file").toBe(1);
		await ask("rest", 2000);
		const after = drawnOf(await ask<Off>("off", ink, true)), row = await ask<[number, number] | null>("under", wrote[0]), file = await ask<string>("file");
		if (!stays) await ask("close");
		await ask("rest", 500);
		const shut = await ask<string>("file");
		return { given, before, off, after, row, wrote: wrote[0]!, first: saved, file, shut, more: await then(ask, wrote[0]!, row?.[0] ?? null) };
	});
}
async function readThrough(ask: Ask, { ink, text, stays }: Case, wrote: string, row: number | null) {
	const { tops } = await truthOf(text), rows = text.split("\n"), seen = new Set<number>();
	if ((await ask<{ k: number }>("apart", Object.keys(ink)[0], [])).k < 0.99) await ask(stays ? "fingers" : "zoom", 1, 1200);
	await ask("jump", 1);
	for (let n = 1, at = -Infinity; n <= tops.length; n++) if (tops[n - 1]! > at + 600 || n === tops.length) {
		at = tops[n - 1]!;
		await ask("readOn", n);
		for (let m = n; m <= tops.length && tops[m - 1]! < at + 780; m++) if (await ask<boolean>("drawn", m)) seen.add(m);
	}
	expect(rows.map((r, i) => (/^(?:[|>]|!\[\[)/.test(r) || seen.has(i + 1) ? 0 : i + 1)).filter(n => n > 0), "premise: rows that never were on the screen on the way, those of the table and the callouts and the picture left out").toEqual([]);
	await ask("rest", 2000);
	const off = await ask<Off>("off", ink);
	if (row) await ask("jump", row);
	const now = await ask<[number, number] | null>("under", wrote);
	expect(await ask("pen"), "premise: the pen made a stroke at the end").toBe(1);
	return { off, now, ties: await ask<Record<string, Tie>>("ties"), json: await ask<string>("file") };
}
async function liesOver(ask: Ask, ink: Ink, ids: string[]): Promise<Record<string, number | null>> {
	const on: Record<string, number | null> = {};
	for (const id of ids) { await ask("jump", ink[id]!.line); on[id] = (await ask<[number, number] | null>("under", id))?.[0] ?? null; }
	return on;
}
function lineAsPainted(json: string, lies: Record<string, number | null>, when: string): void {
	expect(Object.values(lies), `premise: ${when}: every stroke lies over a drawn row`).not.toContain(null);
	for (const [id, row] of Object.entries(lies)) expect.soft([row, null], `${when}: stroke ${id}: its line in the file, the row it lies over or none`).toContain(lineOf(json, id));
}

describe("old ink that waits for its line, and one new stroke that saves the page", () => {
	for (const [what, c] of Object.entries(CASES) as [string, Case][]) it(`${what}: ${c.stays ? "every old stroke is there once, with the points it came with, and on its words, and so opened anew" : "the old ink's points and lines in the file are the ones it came with, and opened anew it is on its words"}`, async () => {
		const ids = Object.keys(c.ink), truth = await truthOf(c.text), { tops } = truth;
		const t = await written("real", c, async (ask, wrote, row) => {
			if (!c.stays) expect(await ask("open", c.text, null), "premise: all ink is there again").toBe(ids.length + 1);
			const read = await readThrough(ask, c, wrote, row);
			return { ...read, lies: c.stays ? await liesOver(ask, c.ink, c.waits) : {} };
		});
		const start = await inWindow("real", async ask => {
			const saved = c.stays ? t.more.json : t.shut;
			expect(await ask("open", c.text, saved), "premise: all ink of the saved file has come").toBe(ids.length + (c.stays ? 2 : 1));
			return readThrough(ask, c, t.wrote, t.row?.[0] ?? null);
		});
		const again = { "in the same app": t.more, "in a new start": start };
		said(what, { waits: t.off, after: t.after, wroteOn: t.row, firstSave: lineOf(t.first, t.wrote), lines: c.waits.map(id => (places(t.shut, [id])[id] as { line?: unknown }).line ?? null),
			again: Object.fromEntries(Object.entries(again).map(([how, a]) => [how, { off: a.off, wroteOn: a.now, ties: ids.map(id => a.ties[id]), its: a.ties[t.wrote] }])) });
		const waiting = Object.entries(t.off).filter(([id]) => c.waits.includes(id)).map(([, v]) => Math.abs(v!));
		expect(waiting.length, "premise: two at least of the ink that waits are on drawn lines").toBeGreaterThan(1);
		expect(Math.max(...waiting), "premise: it stands off its words while it waits, px").toBeGreaterThan(3);
		for (const [when, json] of [["after the stroke", t.file], ["the note closed", t.shut]] as const) {
			expect.soft(places(json, c.waits), `${when}: the points and lines of the ink that waits`).toEqual(places(t.given, c.waits));
			expect.soft(pointsOf(json, ids), `${when}: the points of all old ink`).toEqual(pointsOf(t.given, ids));
			expect.soft(Math.abs((lineOf(json, t.wrote) ?? 1e6) - t.row![0]), `${when}: the new stroke's line, from the row it was written on`).toBeLessThanOrEqual(1);
		}
		lineAsPainted(t.more.json, t.more.lies, "in the same app");
		const lower = lowerAt100(truth, lineOf(t.shut, t.wrote) ?? t.row![0], t.row![0]);
		for (const [how, a] of Object.entries(again)) {
			expect.soft(furthest(a.off), `opened anew ${how}, scrolled through at 100: the furthest off its words, px`).toBeLessThanOrEqual(0.5);
			const lined = c.stays && how === "in the same app" ? ids.filter(id => !c.waits.includes(id)) : ids;
			expect.soft(Object.fromEntries(lined.map(id => [id, a.ties[id]?.line ?? null])), `${how}: the lines in the file`).toEqual(Object.fromEntries(lined.map(id => [id, c.ink[id]!.line])));
			expect.soft(Math.max(...lined.map(id => Math.abs((a.ties[id]?.top ?? 1e6) - tops[c.ink[id]!.line - 1]!))), `${how}: the furthest a top in the file is off, px`).toBeLessThanOrEqual(0.5);
			expect.soft(pointsOf(a.json, ids), `${how}: the points of all old ink`).toEqual(pointsOf(t.given, ids));
			expect.soft(pointsOf(a.json, [t.wrote]), `${how}: the new stroke's points`).toEqual(pointsOf(t.shut, [t.wrote]));
			expect.soft(a.now?.[0], `${how}: the row the new stroke stands on at 100`).toBe(t.row![0]);
			expect.soft(Math.abs((a.now?.[1] ?? 1e6) - t.row![1] - lower), `${how}: how far from its place in that row, px`).toBeLessThanOrEqual(1);
		}
	}, 150_000);
	it("zoomed out with two fingers and back at 100, the note scrolled through, then two lines typed near its top: every old stroke is there once, with the points it came with, and at its place on the page, and so opened anew", async () => {
		const c = (Object.values(CASES) as Case[]).find(q => q.stays)!, ids = Object.keys(c.ink), moved: Ink = Object.fromEntries(Object.entries(c.ink).map(([id, i]) => [id, { ...i, line: i.line + 2 }]));
		const down = 2 * (await truthOf(c.text)).high[4]!, fromItsPlace = (off: Off) => Math.max(...Object.values(off).map(v => (v === null ? 1e6 : Math.abs(v + down))));
		const { given, more } = await written("real", c, async (ask, wrote, row) => {
			const read = await readThrough(ask, c, wrote, row);
			await ask("jump", 1);
			await ask("type", 5, "typed\nand typed\n");
			await ask("rest", 2000);
			const off = await ask<Off>("off", moved);
			expect(await ask("pen"), "premise: the pen made a stroke").toBe(1);
			return { before: ids.map(id => read.ties[id]?.line ?? null), off, ties: await ask<Record<string, Tie>>("ties"), json: await ask<string>("file") };
		});
		const rows = c.text.split("\n"), typed = [...rows.slice(0, 4), "typed", "and typed", ...rows.slice(4)].join("\n");
		const anew = await inWindow("real", async ask => {
			expect(await ask("open", typed, more.json), "premise: all ink of the saved file has come, three new strokes with it").toBe(ids.length + 3);
			const off = await ask<Off>("off", moved);
			expect(await ask("pen"), "premise: the pen made a stroke there too").toBe(1);
			return { off, json: await ask<string>("file") };
		});
		said("two lines typed above", { before: more.before, off: more.off, anew: anew.off, ties: ids.map(id => more.ties[id]), linesAnew: ids.map(id => lineOf(anew.json, id)) });
		expect.soft(fromItsPlace(more.off), "the furthest from its place, px").toBeLessThanOrEqual(0.5);
		expect.soft(fromItsPlace(anew.off), "opened anew: the furthest from its place, px").toBeLessThanOrEqual(0.5);
		expect.soft(pointsOf(more.json, ids), "the points of all old ink").toEqual(pointsOf(given, ids));
		expect.soft(pointsOf(anew.json, ids), "opened anew: the points of all old ink").toEqual(pointsOf(given, ids));
		for (const [when, json] of [["after the typing", more.json], ["opened anew", anew.json]] as const) expect.soft(Object.fromEntries(ids.map(id => [id, lineOf(json, id)])), `${when}: the lines in the file`).toEqual(Object.fromEntries(ids.map(id => [id, moved[id]!.line])));
	}, 150_000);
	it("at one go down past rows never on the screen, then zoomed out: the old ink on rows drawn by then stands on its words before the zoom out, after it and after a new stroke, with its own line in the file, the ink further down has its own or none, and opened anew all of it stands on its words, with the points it came with", async () => {
		const c: Case = { text: LONG, ink: inkOn([20, ...BELOW.map(Number)]), waits: BELOW, to: 230, first: "jump" }, ids = Object.keys(c.ink), truth = await truthOf(c.text), { tops } = truth;
		const t = await written("real", c, async (ask, wrote, row) => {
			expect(await ask("open", c.text, null), "premise: all ink is there again").toBe(ids.length + 1);
			return readThrough(ask, c, wrote, row);
		});
		const lineIn = (json: string, id: string) => strokesOf(json).find(q => q.id === id)?.lineAnchor as Tie | undefined, own = (tie: Tie | undefined, id: string) => tie?.line === c.ink[id]!.line && Math.abs(tie.top - tops[tie.line - 1]!) <= 0.5;
		said("the rows above read before the zoom out", { before: t.before, off: t.off, after: t.after, lines: ids.map(id => lineIn(t.shut, id) ?? null), wroteOn: t.row, again: { off: t.more.off, wroteOn: t.more.now, ties: ids.map(id => t.more.ties[id]) } });
		const waits = c.waits.filter(id => !(id in t.before)), read = (off: Off): Off => Object.fromEntries(Object.entries(off).filter(([id]) => !waits.includes(id)));
		for (const [when, off] of [["at 100 percent, before the zoom out", t.before], ["zoomed out", t.off], ["zoomed out, after the new stroke", t.after]] as const) {
			const far = c.waits.filter(id => id in read(off));
			expect(far.length, `premise: ${when}: two at least of the ink far down are on drawn lines, and were at 100 percent`).toBeGreaterThan(1);
			expect.soft(furthest(read(off)), `${when}: the furthest off its words, px`).toBeLessThanOrEqual(0.5);
			for (const [how, json] of [["after the stroke", t.file], ["the note closed", t.shut]] as const) expect.soft(ids.filter(id => (lineIn(json, id) || far.includes(id)) && !own(lineIn(json, id), id)), `${how}: ink on rows drawn ${when} without its own line at that line's top, or ink with another line`).toEqual([]);
		}
		expect.soft(pointsOf(t.shut, ids), "the note closed: the points of all old ink").toEqual(pointsOf(t.given, ids));
		expect.soft(furthest(t.more.off), "opened anew, scrolled through at 100: the furthest off its words, px").toBeLessThanOrEqual(0.5);
		expect.soft(ids.filter(id => !own(t.more.ties[id], id)), "opened anew: ink without its own line at that line's top").toEqual([]);
		expect.soft(pointsOf(t.more.json, ids), "opened anew: the points of all old ink").toEqual(pointsOf(t.given, ids));
		expect.soft(t.more.now?.[0], "opened anew: the row the new stroke stands on at 100").toBe(t.row![0]);
		expect.soft(Math.abs((t.more.now?.[1] ?? 1e6) - t.row![1] - lowerAt100(truth, lineOf(t.shut, t.wrote) ?? t.row![0], t.row![0])), "opened anew: how far the new stroke is from its place in that row, px").toBeLessThanOrEqual(1);
	}, 150_000);
	const BROKEN: [Build, keyof typeof CASES][] = [
		["rows never drawn count as read, by the heights of now", "zoomed out, then at one go down past rows never on the screen"],
		["heights of now", "zoomed out, then scrolled down by a hand, below a table not read at 100 percent"],
		["heights of now", "zoomed out with two fingers, scrolled down by a hand, below callouts not read at 100 percent, and back at 100 in the same opening"],
		["heights of now", "zoomed out as the first thing, below headings not read at 100 percent"],
	];
	for (const [of, what] of BROKEN) it(`${of}, ${what}: the file is another one, so these cells see it`, async () => {
		const c: Case = CASES[what], t = await written(of, c, async () => null);
		said(`${of}, ${what}`, { off: t.off, after: t.after, lines: c.waits.map(id => (places(t.shut, [id])[id] as { line?: unknown }).line ?? null) });
		expect(places(t.shut, c.waits)).not.toEqual(places(t.given, c.waits));
	}, 90_000);
	it("one letter typed right as two fingers have the page back at 100 percent, where old ink still waits, and then the note scrolled through, in the same opening: all of it has its own line in the file with the next stroke, and is on its words", async () => {
		const c = (Object.values(CASES) as Case[]).find(q => q.stays)!, ids = Object.keys(c.ink), { tops } = await truthOf(c.text);
		const { given, more } = await written("real", c, async (ask, wrote, row) => {
			expect(await ask("fingers", 1, 0), "premise: two fingers zoomed back").toBe(1);
			const before = await ask<Record<string, number | null>>("now");
			await ask("type", 5, "x");
			const after = await ask<Record<string, number | null>>("now");
			return { before, after, ...await readThrough(ask, c, wrote, row) };
		});
		said("one letter typed", { before: ids.map(id => more.before[id]), after: ids.map(id => more.after[id]), off: more.off, ties: ids.map(id => more.ties[id]) });
		expect(c.waits.map(id => more.before[id]), "premise: the ink that waits has no line right before the letter").toEqual(c.waits.map(() => null));
		expect.soft(ids.filter(id => more.after[id] !== null && more.after[id] !== c.ink[id]!.line), "right after the letter: ink with another line than its own").toEqual([]);
		expect.soft(furthest(more.off), "the furthest off its words, px").toBeLessThanOrEqual(0.5);
		expect.soft(Object.fromEntries(ids.map(id => [id, more.ties[id]?.line ?? null])), "the lines in the file").toEqual(Object.fromEntries(ids.map(id => [id, c.ink[id]!.line])));
		expect.soft(Math.max(...ids.map(id => Math.abs((more.ties[id]?.top ?? 1e6) - tops[c.ink[id]!.line - 1]!))), "the furthest a top in the file is off, px").toBeLessThanOrEqual(0.5);
		expect.soft(pointsOf(more.json, ids), "the points of all old ink").toEqual(pointsOf(given, ids));
	}, 150_000);
});
