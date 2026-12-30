import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium, type Browser } from "playwright";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";
import type { Off, Tie, Truth } from "./oldInkZoomedPage";

declare const process: { env: Record<string, string | undefined> };
const here = (f: string) => fileURLToPath(new URL(f, import.meta.url));
const EXTRA_CSS = `body { --size-4-8: 32px; --file-margins: 0; --file-folding-offset: 0px; margin: 0; background: #fff; }
.markdown-source-view.mod-cm6 .cm-content>*{margin:0!important;display:block}
.cm-content>.cm-line{padding:0}
.cm-line.real-heading{font-size:16px;font-weight:600;line-height:20.3px;border-bottom:1px solid #ccc}
.a-table{padding:16px;white-space:normal}
.a-table table{border-collapse:collapse;line-height:1.3}
.a-table td{padding:4px 8px;border:1px solid #ccc}
.a-picture p{margin:0;height:var(--picture,21px);overflow:hidden}
.a-callout{padding:4px;border:1px solid #ccc}
.a-callout p{margin:0;height:20px}
body:not(.callouts-open) .folds p:not(:first-child){display:none}`;
const BUILDS = { real: null, "at rest alone": ["InkOverlayLineAnchors.ts", "if (still && anchors.tieWaits(src))", "if (false)"] } satisfies Record<string, [string, string, string] | null>;
type Build = keyof typeof BUILDS;
const source = (file: string) => here(`../../src/inline/${file}`), CURED = { real: false, "at rest alone": readFileSync(source("InkOverlayLineAnchors.ts"), "utf8").includes("tieWaits") } satisfies Record<Build, boolean>;
const scripts = new Map<Build, Promise<string>>();
const script = (of: Build): Promise<string> => {
	let changed = 0;
	const out = BUILDS[of];
	if (!scripts.has(of)) scripts.set(of, build({ entryPoints: [here("./strokeBesideOldInkPage.ts")], bundle: true, write: false, format: "iife", platform: "browser", logLevel: "error", alias: { obsidian: here("./iphoneObsidianStub.ts") },
		plugins: [{ name: "one-line-taken-out", setup(b) {
			if (out) b.onLoad({ filter: new RegExp(`[\\\\/]${out[0].replace(".", "\\.")}$`) }, a => {
				const s = readFileSync(a.path, "utf8");
				changed += s.split(out[1]).length - 1;
				return { contents: s.replace(out[1], () => out[2]), loader: "ts" };
			});
		} }] }).then(b => { if (changed !== (CURED[of] ? 1 : 0)) throw new Error(`${of}: ${changed} places changed`); return b.outputFiles[0]!.text; }));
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
		page.on("pageerror", e => errors.push(e.message.slice(0, 200)));
		await page.setContent('<!doctype html><body class="theme-light"></body>');
		await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS + EXTRA_CSS });
		await page.addScriptTag({ content: await script(of) });
		const out = await then(<T>(what: string, ...a: unknown[]): Promise<T> => page.evaluate(([what, a]) => (window as any).oi[what](...a), [what, a] as const) as Promise<T>);
		expect(errors, "page errors").toEqual([]);
		return out;
	} finally { await context.close(); }
}
const said = (what: string, is: unknown) => console.log(`SAID ${what} | ${JSON.stringify(is)}`);

const LINES = 1300, OLD = 1000, row = (n: number) => `Line ${n} of the note, a few plain words.`;
const note = (other: Record<number, string> = {}) => Array.from({ length: LINES }, (_, i) => other[i + 1] ?? (i % 9 === 2 ? `## Part ${i + 1}` : row(i + 1))).join("\n");
const HEADINGS = note(), TABLE = note(Object.fromEntries(Array.from({ length: 30 }, (_, i) => [141 + i, i === 1 ? "| --- | --- |" : `| part ${i} | a few words |`])));
const FORMULA = note({ 990: "words and $a formula$ in a row" }), PICTURE = note({ 985: "![[picture]]" }), IN_TEXT = "words and ![[late]] in a row", GROWS = note({ 985: "a row where 3 < 4, and words" });
const truths = new Map<string, Promise<Truth>>();
const truthOf = (text: string) => { if (!truths.has(text)) truths.set(text, inWindow("real", async ask => { await ask("open", text, ""); return ask<Truth>("truth"); })); return truths.get(text)!; };

const ID = `${OLD}`, INK = Object.fromEntries([990, OLD, 1010].map(n => [`${n}`, { line: n, from: 8 }]));
type Apart = { row: [number, number] | null; others: ({ lower: number; row: [number, number] | null } | null)[] };
const spread = ({ others }: Apart) => { const all = others.map(o => o?.lower ?? 1e6); return Math.max(...all) - Math.min(...all); };
const strayed = (now: Apart, lift: Apart) => Math.max(...now.others.map((o, i) => { const was = lift.others[i]?.row, is = o?.row; return was && is && is[0] === was[0] ? Math.abs(is[1] - was[1]) : 1e6; }));
type Now = Record<string, number | null>;
const three = (ask: Ask, after: number) => ask<{ made: string[]; waited: number; downTook: number }[]>("several", ID, 3, after);
async function lined(ask: Ask, ids: string[]): Promise<void> {
	for (const from = Date.now(); Date.now() - from < 5000;) { const now = await ask<Now>("now"); if (ids.every(id => (now[id] ?? null) !== null)) break; await ask("rest", 100); }
	await ask("rest", 800);
}
async function through(ask: Ask, truth: Truth): Promise<void> { for (let n = 1, at = -Infinity; n <= LINES; n++) if (truth.tops[n - 1]! > at + 1400) { at = truth.tops[n - 1]!; await ask("jump", n); } }
type Way = { build?: Build; readTo?: number; late?: "before" | "landed" | "later"; more?: (ask: Ask) => Promise<unknown> };
async function out25<T>(text: string, o: Way, then: (ask: Ask, truth: Truth) => Promise<T>): Promise<T> {
	const truth = await truthOf(text);
	return inWindow(o.build ?? "real", async ask => {
		const comes = async () => expect(await ask("comes"), "premise: the picture was drawn before it came in").toBeGreaterThan(0);
		if (o.late) await ask("late");
		expect(await ask("open", text, await ask<string>("old", Object.entries(INK).map(([id, { line, from }]) => ({ id, y: truth.tops[line - 1]! + from })))), "premise: all its ink has come").toBe(3);
		if (o.readTo) await ask("readOn", o.readTo);
		if (o.late === "before") { await comes(); await ask("rest", 500); }
		expect([await ask("fingers", 0.25, 600), await ask("drawn", OLD)], "premise: at 25 percent, and the old ink's line not drawn yet").toEqual([0.25, false]);
		if (o.late === "landed") await comes();
		return then(ask, truth);
	});
}
function ownOrNone(what: string, now: Record<string, number | null>): void { expect.soft(Object.fromEntries(Object.keys(INK).map(id => [id, now[id] ?? null])), what).toEqual(Object.fromEntries(Object.entries(INK).map(([id, { line }]) => [id, now[id] === null ? null : line]))); }
async function rightAnew(what: string, text: string, json: string): Promise<void> {
	const { off, now } = await inWindow("real", async ask => { await ask("open", text, json); await ask<Off>("off", INK); await lined(ask, Object.keys(INK)); return { off: await ask<Off>("off", INK), now: await ask<Now>("now") }; });
	said(`${what}, opened anew`, { off, now });
	expect.soft(Math.max(...Object.values(off).map(v => Math.abs(v ?? 1e6))), `${what}, opened anew: off its words, px`).toBeLessThanOrEqual(0.5);
	expect.soft(Object.keys(INK).map(id => now[id]), `${what}, opened anew: the lines`).toEqual(Object.values(INK).map(({ line }) => line));
}
async function rightAt100(what: string, ask: Ask, truth: Truth, text: string): Promise<void> {
	await ask("fingers", 1, 1000);
	await through(ask, truth);
	const off = await ask<Off>("off", INK);
	expect(await ask("pen"), "premise: the pen made a stroke at the end").toBe(1);
	const ties = await ask<Record<string, Tie>>("ties");
	said(`${what}, gone through at 100`, { off, ties: Object.keys(INK).map(id => ties[id]) });
	for (const [id, { line }] of Object.entries(INK)) {
		expect.soft(Math.abs(off[id] ?? 1e6), `${what}: off its words, px`).toBeLessThanOrEqual(0.5);
		expect.soft([ties[id]?.line, Math.abs((ties[id]?.top ?? 1e6) - truth.tops[line - 1]!) <= 0.5], `${what}: its line in the file`).toEqual([line, true]);
	}
	await rightAnew(what, text, await ask<string>("file"));
}

async function walk(what: string, text: string, after: number, o: Way = {}) {
	const t = await out25(text, o, async (ask, truth) => {
		await ask("watch", ID, OLD, 8);
		const how = await ask("flick", OLD), made = await three(ask, after), ids = made.flatMap(m => m.made);
		expect(ids.length, "premise: the pen made three strokes").toBe(3);
		const atOnce = await ask<Apart>("apart", ID, ids);
		await ask("rest", 800);
		const rested = await ask<Apart>("apart", ID, ids), out = await ask<Now>("now"), pictures = await ask<{ pictures: number; off: number[]; still: number[]; moves: number; went: number[] }>("seen");
		await o.more?.(ask);
		await ask("fingers", 1, 1000);
		await ask<Off>("off", INK); await lined(ask, [...Object.keys(INK), ...ids]);
		const home = await ask<Apart>("apart", ID, ids), off = await ask<Off>("off", INK), lines = await ask<Now>("now"), left = await ask<string>("file");
		expect(await ask("pen"), "premise: the pen made a stroke at the end").toBe(1);
		const ties = await ask<Record<string, Tie>>("ties"), json = await ask<string>("file");
		return { how, pictures, made: made.map(m => [m.waited, m.downTook]), atOnce, rested, out, home, off, lines, ties: [ID, ...ids].map(q => ties[q]), left, json, ids, top: truth.tops[OLD - 1]! };
	});
	const open = (json: string) => inWindow("real", async ask => { await ask("open", text, json); await ask<Off>("off", INK); await lined(ask, [ID, ...t.ids]); return ask<Apart>("apart", ID, t.ids); });
	const anew = await open(t.json), never = await open(t.left);
	said(what, { how: t.how, pictures: t.pictures, made: t.made, atOnce: t.atOnce, rested: t.rested, out: t.out, home: t.home, lines: [ID, ...t.ids].map(id => t.lines[id]), off: t.off, anew, never, ties: t.ties });
	return { ...t, anew, never };
}

describe("a stroke of the pen beside old ink whose rows came into the pane a moment ago, zoomed out to 25 percent", () => {
	for (const [what, text, readTo] of [["headings above, never read at 100", HEADINGS, 0], ["a table of 30 rows above, read at 100", TABLE, 172]] as const)
		for (const after of [50, 250]) it(`${what}, ${after} ms after: three strokes stay on the words under the pen and together, at 100 percent and opened anew, the old ink goes to its own words there, and no picture shows it move out here`, async () => {
			const t = await walk(`${what}, ${after} ms`, text, after, { readTo }), { still, moves, went } = t.pictures, waits = t.out[ID] === null, looks = { "0.8 s later": t.rested, "back at 100": t.home, "opened anew": t.anew, "opened anew as it was left at 25": t.never };
			const under = t.atOnce.others.map(o => o?.row?.[0]);
			expect(under.every(n => n), "premise: a row under each new stroke at the lift").toBe(true);
			for (const [when, a] of Object.entries(looks)) expect.soft(strayed(a, t.atOnce), `the new strokes off the words under the pen, px, ${when}`).toBeLessThanOrEqual(0.5);
			for (const [when, a] of Object.entries({ "at the lift": t.atOnce, ...looks })) expect.soft(spread(a), `between the new strokes, px, ${when}`).toBeLessThanOrEqual(0.5);
			expect.soft([t.ids.map(id => t.out[id]), t.ids.map(id => t.lines[id]), t.ties.slice(1).map(q => q?.line)], "the new strokes' lines at 25, at 100 and in the file: the row under the pen").toEqual([under, under, under]);
			ownOrNone("the old ink at 25", t.out);
			expect.soft([t.lines[ID], t.ties[0]?.line], "the old one's line at 100 and in the file").toEqual([OLD, OLD]);
			expect.soft(Math.abs((t.ties[0]?.top ?? 1e6) - t.top), "the old one's top in the file, px off").toBeLessThanOrEqual(0.5);
			expect.soft(Math.max(...Object.values(t.off).map(v => Math.abs(v ?? 1e6))), "back at 100: the old ink off its words").toBeLessThanOrEqual(0.5);
			expect.soft([t.anew.row, t.never.row].map(r => r?.[0]), "opened anew, saved at 100 and as it was left at 25: the row the old one is over").toEqual([OLD, OLD]);
			expect([t.pictures.pictures > 5, still.length > 0], "premise: pictures with its line, some of them with the note at rest").toEqual([true, true]);
			expect.soft(waits ? Math.max(...still) - Math.min(...still) : Math.max(...still.map(Math.abs)), `the note stands, the old one ${waits ? "waits: how far the pictures show it move" : "has its line: the furthest a picture shows it off its words"}, px of the glass`).toBeLessThanOrEqual(1);
			expect(went.length, "premise: how far the ink went is known for each time it was painted anew").toBe(moves);
			expect.soft(moves, `all ink painted anew, for the whole scroll, the three strokes and 0.8 s after them: ${waits ? "once" : "twice"} at the most`).toBeLessThanOrEqual(waits ? 1 : 2);
			expect.soft(Math.max(0, ...(waits ? went : went.slice(1))), `${waits ? "each time" : "after the first time"}: the furthest an old stroke went, px of the glass`).toBeLessThanOrEqual(0.1);
		}, 120_000);
	it("scrolled on without a stop through ten panes of old ink: none of it moves by its line or against its row on the way, and it is painted anew once more at the most than with the line at rest alone; gone through at 100, all of it has its own line", async () => {
		type Runs = { way: { ties: number; moves: number }; after: { ties: number; moves: number }; lines: number; jump: number };
		const truth = await truthOf(HEADINGS), all = Array.from({ length: 60 }, (_, i) => 20 * (i + 1)), walk = (build: Build) => inWindow(build, async ask => {
			expect(await ask("open", HEADINGS, await ask<string>("old", all.map(n => ({ id: `${n}`, y: truth.tops[n - 1]! + 8 })))), "premise: all its ink has come").toBe(60);
			await ask("fingers", 0.25, 600);
			const had = await ask<Record<string, number | null>>("now"), on = await ask<Runs>("runs", 120, 34, 800), now = await ask<Record<string, number | null>>("now");
			const runs = [on, await ask<Runs>("runs", -120, 20, 800), await ask<Runs>("runs", 120, 20, 800)];
			await ask("fingers", 1, 1000); await through(ask, truth); await lined(ask, all.map(String));
			const home = await ask<Record<string, number | null>>("now"); await ask("pen");
			return { had, now, runs, home, json: await ask<string>("file") };
		}), t = await walk("real"), late = await walk("at rest alone"), anew = await inWindow("real", async ask => { await ask("open", HEADINGS, t.json); await through(ask, truth); await lined(ask, all.map(String)); return ask<Now>("now"); });
		const count = (now: Record<string, number | null>) => Object.values(now).filter(l => l !== null).length, moves = (runs: Runs[]) => runs.map(r => r.way.moves + r.after.moves);
		said("scrolled on without a stop", { runs: t.runs, atRestAlone: late.runs, lined: [count(t.had), count(t.now), count(late.now), count(t.home), count(anew)] });
		expect(t.runs[0]!.lines, "premise: lines that went through the pane").toBeGreaterThan(600);
		expect(count(t.had), "premise: old ink without a line, before").toBeLessThan(20);
		expect.soft(Object.entries(t.now).filter(([id, l]) => l !== null && l !== +id), "a line that is not its own").toEqual([]);
		expect.soft([t.home, anew].map(is => all.filter(n => is[`${n}`] !== n)), "gone through at 100, and opened anew: ink without its own line").toEqual([[], []]);
		expect.soft(t.runs.map(r => r.way.ties), "moved by its line on the way").toEqual([0, 0, 0]);
		expect.soft(Math.max(...t.runs.map(r => r.jump)), "the furthest a stroke in the pane went against its row on the way, px").toBeLessThanOrEqual(0.25);
		expect.soft(t.runs.map((r, i) => r.after.ties <= (i ? 0 : 1)), "at the end: at one go after the first, and never again").toEqual([true, true, true]);
		for (const [i, n] of moves(t.runs).entries()) expect.soft(n, `scroll ${i + 1}: all ink painted anew, against the line at rest alone`).toBeLessThanOrEqual(moves(late.runs)[i]! + 1);
	}, 120_000);
	it("a pen that lands while the note still runs on: no old ink moves under it, its stroke stays on the words it was written on, and the old ink gets its line after it", async () => {
		await out25(HEADINGS, {}, async (ask, truth) => {
			const t = await ask<{ moved: number; down: boolean; made: string[] }>("landsWhile", ID, OLD), at = await ask<[number, number]>("under", t.made[0], true);
			await ask("rest", 1000);
			const end = await ask<Record<string, number | null>>("now"), ties = await ask<Record<string, Tie>>("ties");
			said("the pen lands in a running scroll", { ...t, at, end, tie: ties[t.made[0]!] });
			expect([t.down, t.made.length], "premise: the pen was down, and made a stroke").toEqual([true, 1]);
			expect.soft(t.moved, "the old ink while it was down").toBe(0);
			expect.soft(ties[t.made[0]!]?.line, "the new stroke's line, the row its top was on").toBe(at[0]);
			ownOrNone("at rest", end);
			await rightAt100("the pen lands in a running scroll", ask, truth, HEADINGS);
		});
	}, 120_000);
	it("a finger still on the glass as the scroll stops: no ink moves under it, and none gets another row's line once the finger is off", async () => {
		const t = await out25(HEADINGS, {}, async (ask, truth) => {
			await ask("finger", true); await ask("flick", OLD); await ask("rest", 700);
			const on = await ask<Record<string, number | null>>("now");
			await ask("finger", false); await ask("rest", 50);
			const off = await ask<Record<string, number | null>>("now");
			await rightAt100("a finger on the glass", ask, truth, HEADINGS);
			return { on, off };
		});
		said("a finger on the glass", t);
		expect.soft(t.on, "on it").toEqual(Object.fromEntries(Object.keys(INK).map(id => [id, null])));
		ownOrNone("off it", t.off);
	}, 120_000);
	it("Undo of all three, the first one too: no old ink gets another row's line, and each has its own and is on its words at 100", async () => {
		const t = await out25(HEADINGS, {}, async (ask, truth) => {
			await ask("flick", OLD);
			await three(ask, 50);
			const did = [await ask("undo"), await ask("undo"), await ask("undo")], now = await ask<Record<string, number | null>>("now");
			await rightAt100("all undone", ask, truth, HEADINGS);
			return { did, now };
		});
		expect(t.did, "premise: there was something to undo").toEqual([true, true, true]);
		expect.soft(Object.keys(t.now).sort(), "the strokes left").toEqual(Object.keys(INK).sort());
		ownOrNone("all undone", t.now);
	}, 120_000);
	it("Undo right after: the last stroke goes, the other two stay on the words under the pen, and the old ink has its own at 100", async () => {
		const t = await out25(HEADINGS, {}, async ask => {
			await ask("flick", OLD);
			const ids = (await three(ask, 50)).flatMap(m => m.made), two = ids.slice(0, 2), lift = await ask<Apart>("apart", ID, two), did = await ask("undo"), now = await ask<Now>("now"), apart = await ask<Apart>("apart", ID, two);
			await ask("fingers", 1, 1000); await ask<Off>("off", INK); await lined(ask, [...Object.keys(INK), ...two]);
			const home = await ask<Apart>("apart", ID, two), off = await ask<Off>("off", INK), lines = await ask<Now>("now"); await ask("pen");
			return { did, now, two, lift, apart, home, off, lines, json: await ask<string>("file") };
		});
		const anew = await inWindow("real", async ask => { await ask("open", HEADINGS, t.json); await ask<Off>("off", INK); await lined(ask, [ID, ...t.two]); return { apart: await ask<Apart>("apart", ID, t.two), off: await ask<Off>("off", INK), lines: await ask<Now>("now") }; });
		said("undo", { ...t, json: "", anew });
		expect(t.did, "premise: there was something to undo").toBe(true);
		expect.soft(Object.keys(t.now).sort(), "the strokes left").toEqual([...Object.keys(INK), ...t.two].sort());
		ownOrNone("the last one undone", t.now);
		const under = t.lift.others.map(o => o?.row?.[0]);
		expect.soft([t.now, t.lines, anew.lines].map(is => t.two.map(id => is[id])), "the two left at 25, at 100 and opened anew: the line under the pen").toEqual([under, under, under]);
		for (const [when, a] of Object.entries({ "at 25": t.apart, "back at 100": t.home, "opened anew": anew.apart })) expect.soft([strayed(a, t.lift), spread(a)].filter(px => px > 0.5), `the two left off the words under the pen, and apart, px, ${when}`).toEqual([]);
		expect.soft([t.lines, anew.lines].map(is => Object.keys(INK).map(id => is[id])), "the old ink's lines at 100 and opened anew").toEqual([[990, OLD, 1010], [990, OLD, 1010]]);
		expect.soft([t.off, anew.off].flatMap(o => Object.values(o)).filter(v => Math.abs(v ?? 1e6) > 0.5), "the old ink off its words, px, there").toEqual([]);
	}, 120_000);
});

const FOLDS = note(Object.fromEntries([20, 300].flatMap(at => Array.from({ length: 8 }, (_, i) => [at + i, i ? `> words ${at + i}` : `> [!note]- A callout ${at}`])))), UNDER = { "330": { line: 330, from: 8 }, "345": { line: 345, from: 8 } }, NEAR = { "40": { line: 40, from: 8 }, "45": { line: 45, from: 8 } }, GAIN = 2 * 140;
describe("a callout above old ink opened and closed", () => {
	const folds = async <T,>(ink: typeof UNDER | typeof NEAR, then: (ask: Ask) => Promise<T>): Promise<T> => {
		const truth = await truthOf(FOLDS);
		return inWindow("real", async ask => {
			expect(await ask("open", FOLDS, await ask<string>("old", Object.entries(ink).map(([id, { line, from }]) => ({ id, y: truth.tops[line - 1]! + from })))), "premise: all its ink has come").toBe(2);
			return then(ask);
		});
	};
	const lines = async (ask: Ask, ink: object | string[]) => { const ties = await ask<Record<string, Tie>>("ties"); return (Array.isArray(ink) ? ink : Object.keys(ink)).map(id => ties[id]?.line ?? null); };
	it("never read at 100 percent, opened zoomed out while the ink under it waits: no line in the file as long as it is open, a stroke beside that ink on its own words, and all of it right in the note opened again and, the callout closed, once the note was gone through at 100", async () => {
		const t = await folds(UNDER, async ask => {
			expect(await ask("fingers", 0.25, 600)).toBe(0.25);
			await ask("flick", 330); await ask("rest", 800);
			const waits = await ask<Record<string, number | null>>("now");
			await ask("callouts", true); await ask("rest", 800);
			const off = await ask<Off>("off", UNDER, true), made = (await ask<{ made: string[] }>("beside", "330", 20, 0)).made, at = await ask<[number, number]>("under", made[0]);
			await ask("rest", 800);
			const out = { lines: await lines(ask, UNDER), stroke: (await ask<Record<string, Tie>>("ties"))[made[0]!], json: await ask<string>("file") };
			await ask("fingers", 1, 1000);
			const open = await ask<Off>("off", UNDER); await ask("rest", 800);
			const home = { off: open, lines: await lines(ask, UNDER), at: await ask<[number, number] | null>("under", made[0]), json: await ask<string>("file") };
			await ask("callouts", false);
			const shut = await ask<Off>("off", UNDER); await ask("rest", 6000);
			const closed = await ask<Now>("now");
			await ask("jump", 1); await ask("readOn", 400); await ask<Off>("off", UNDER); await lined(ask, Object.keys(UNDER));
			const through = await ask<Off>("off", UNDER), under = await ask<[number, number] | null>("under", made[0]); await ask("pen");
			return { waits, off, made, at, out, home, shut, closed, through, under, lines: await lines(ask, UNDER), json: await ask<string>("file") };
		});
		const anew = async (json: string) => inWindow("real", async ask => {
			await ask("open", FOLDS, json);
			for (let n = 1; n <= 400; n += 40) await ask("jump", n);
			return { off: await ask<Off>("off", UNDER), at: await ask<[number, number] | null>("under", t.made[0]), now: await ask<Record<string, number | null>>("now") };
		});
		const again = { "saved zoomed out": await anew(t.out.json), "saved back at 100": await anew(t.home.json), "saved closed": await anew(t.json) };
		said("a callout opened zoomed out", { ...t, json: "", out: { ...t.out, json: "" }, home: { ...t.home, json: "" }, again });
		expect(t.waits, "premise: the ink waits").toEqual({ "330": null, "345": null });
		expect.soft(t.out.lines, "in the file, the callout open at 25").toEqual([null, null]);
		expect.soft(t.home.lines, "and at 100").toEqual([null, null]);
		for (const id of ["330", "345"]) expect.soft(Math.abs(t.home.off[id]! + GAIN), "open at 100: off by what the callouts are higher, and no more").toBeLessThanOrEqual(1);
		expect.soft(t.out.stroke?.line, "the stroke's line is the row it was written on").toBe(t.at[0]);
		expect.soft([t.home.at?.[0], t.under?.[0]], "it is on that row at 100, the callout open and closed").toEqual([t.at[0], t.at[0]]);
		for (const id of ["330", "345"]) expect.soft([null, +id], `closed again, 6 s: the line of the stroke on row ${id}, its own or none`).toContain(t.closed[id]);
		expect.soft(Math.max(...Object.values(t.through).map(v => Math.abs(v ?? 1e6))), "closed again, the note gone through once: off its words").toBeLessThanOrEqual(0.5);
		expect.soft(t.lines, "closed again: in the file").toEqual([330, 345]);
		for (const [what, a] of Object.entries(again)) {
			expect.soft(Math.max(...Object.values(a.off).map(v => Math.abs(v ?? 1e6))), `${what}, opened again: off its words`).toBeLessThanOrEqual(0.5);
			expect.soft([a.now["330"], a.now["345"], a.at?.[0]], `${what}, opened again: the lines`).toEqual([330, 345, t.at[0]]);
		}
	}, 200_000);
	for (const zoomed of [false, true]) it(`at 100 percent${zoomed ? ", after a zoom out and back" : ", never zoomed"}: the ink under it goes with its words, open and closed`, async () => {
		const t = await folds(NEAR, async ask => {
			await ask("rest", 800);
			if (zoomed) { await ask("fingers", 0.25, 600); await ask("fingers", 1, 1000); }
			const is = async (open: boolean) => { await ask("callouts", open); await ask("rest", 800); return ask<Off>("off", NEAR, true); };
			const off = { shut: await ask<Off>("off", NEAR), open: await is(true), again: await is(false), twice: await is(true) };
			await ask("pen");
			return { off, lines: await lines(ask, NEAR) };
		});
		said(`a callout opened at 100${zoomed ? ", zoomed before" : ""}`, t);
		for (const [when, off] of Object.entries(t.off)) expect.soft(Math.max(...Object.values(off).map(v => Math.abs(v ?? 1e6))), `${when}: off its words`).toBeLessThanOrEqual(0.5);
		expect.soft(t.lines, "in the file").toEqual([40, 45]);
	}, 120_000);
});

describe.runIf(process.env.OLD_INK_COST)("what one frame costs", () => {
	for (const k of [0.25, 0.1, 1]) it(`3,000 old strokes at ${k * 100} percent, scrolled on quickly`, async () => {
		const truth = await truthOf(HEADINGS), ink = Array.from({ length: 3000 }, (_, i) => ({ id: `${i}`, y: truth.tops[Math.floor(i / 2.5)]! + 2 + (i % 5) * 2 }));
		for (const build of ["real", "at rest alone"] as const) said(`3,000 strokes at ${k}, ${build}`, await inWindow(build, async ask => {
			await ask("open", HEADINGS, await ask<string>("old", ink));
			if (k < 1) await ask("fingers", k, 1000);
			return [await ask("cost", 120, 30), await ask("cost", -120, 30), await ask("cost", 120, 30)];
		}));
	}, 120_000);
});

describe("old ink zoomed out, where a line taken at once could be a wrong one", () => {
	for (const [what, text] of [["a formula in a row of text above, higher 0.1 s after it is drawn", FORMULA], ["a picture above, in 0.1 s after it is drawn", PICTURE]] as const) it(`${what}: its own line or none, and its own once gone through at 100`, async () => {
		const how = await out25(text, {}, async (ask, truth) => {
			await ask("flick", OLD); await ask("rest", 90);
			const early = await ask<Record<string, number | null>>("now");
			if (text === PICTURE) await ask("pictures", 21);
			await ask("rest", 1000);
			const later = await ask<Record<string, number | null>>("now");
			said(what, { early, later });
			ownOrNone("0.1 s after", early); ownOrNone("at rest", later);
			await rightAt100(what, ask, truth, text);
			return early;
		});
		expect.soft(how[ID], "no line while the row can still grow").toBe(null);
	}, 120_000);
	for (const [what, at, readFirst, late] of [["never read at 100, in 1 s after it is drawn", 985, false, "later"], ["read at 100, in well before the zoom", 20, true, "before"]] as const) it(`a picture in a row of text above, ${what}: its own line or none all that time, and its own once gone through at 100`, async () => {
		const words = note({ [at]: IN_TEXT });
		await out25(words, { late, ...(readFirst && { readTo: 40 }) }, async (ask, truth) => {
			await ask("flick", OLD);
			const lines: Record<string, number | null>[] = [];
			for (const [i, ms] of [500, 350, 700, 1500].entries()) {
				if (late === "later" && i === 2) expect(await ask("comes"), "premise: the picture was drawn before it came in").toBeGreaterThan(0);
				await ask("rest", ms); lines.push(await ask("now"));
			}
			said(`a picture in a row of text, ${what}`, lines);
			for (const [i, now] of lines.entries()) ownOrNone(`the ${i + 1}. time`, now);
			await rightAt100(`a picture in a row of text, ${what}`, ask, truth, words);
		});
	}, 120_000);
	it("a row above whose words could grow and do not: no line in the first pass at rest, its own or none 1.5 s after the scroll with nobody touching anything, at one go and in one paint, and its own once gone through at 100", async () => {
		await out25(GROWS, {}, async (ask, truth) => {
			await ask("flick", OLD); await ask("rest", 400);
			const first = await ask<Record<string, number | null>>("now"), then = (await ask<{ after: { ties: number; moves: number } }>("runs", 0, 0, 1800)).after;
			const next = await ask<Record<string, number | null>>("now"), later = (await ask<{ after: { ties: number; moves: number } }>("runs", 0, 0, 3000)).after;
			said("a row whose words could grow", { first, then, next, later });
			expect.soft(first[ID], "0.4 s after").toBe(null);
			ownOrNone("2.2 s after", next);
			const once = next[ID] === null ? 0 : 1;
			expect.soft(then, "moved once and painted anew once with its line, not at all without").toEqual({ ties: once, moves: once });
			expect.soft(later, "and never again").toEqual({ ties: 0, moves: 0 });
			await rightAt100("a row whose words could grow", ask, truth, GROWS);
		});
	}, 120_000);
	it("the pane made narrower in ten steps while the note is scrolled on: no line for a width on the way", async () => {
		await out25(HEADINGS, {}, async ask => {
			await ask("flick", 940); await ask("rest", 600);
			const had = await ask<Record<string, number | null>>("now"), widths = await ask<number[]>("widths", 700);
			await ask("rest", 1000);
			const end = await ask<Record<string, number | null>>("now");
			said("the pane made narrower", { had, widths, end });
			expect.soft(widths.length, "widths of the text any ink had its line for on the way").toBeLessThanOrEqual(1);
			ownOrNone("at rest", end);
		});
	}, 120_000);
	it("a pen that is down while the rows come in: no old ink moves under it, and its line comes at rest", async () => {
		await out25(HEADINGS, {}, async (ask, truth) => {
			const t = await ask<{ how: unknown; down: boolean; lines: Record<string, number | null>; still: Record<string, number | null> }>("heldWhile", OLD);
			await ask("rest", 1000);
			const end = await ask<Record<string, number | null>>("now");
			said("the pen down", { ...t, end });
			expect(t.down, "premise: the pen was down").toBe(true);
			expect.soft(Object.keys(INK).map(id => t.still[id]), "the pen down").toEqual([null, null, null]);
			ownOrNone("at rest", end);
			await rightAt100("the pen down", ask, truth, HEADINGS);
		});
	}, 120_000);
});
