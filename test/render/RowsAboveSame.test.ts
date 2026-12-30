import { afterAll, beforeAll, expect, it } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { chromium, type Browser } from "playwright";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";
import type { Moment, Told } from "./rowsAboveSamePage";

const here = (f: string) => fileURLToPath(new URL(f, import.meta.url));
const PAGE_CSS = `body { --file-margins: 0; --file-folding-offset: 0px; margin: 0; background: #fff; }
.markdown-source-view.mod-cm6 .cm-content>*{margin:0!important;display:block}
.cm-content>.cm-line{padding:0!important}
.cm-content>.cm-line.tall-heading{font-size:1.6em;font-weight:600;line-height:2.5}`;
const ID = "0a1b2c3d-0000-4000-8000-0000000000aa", ROWS = 900, OPENED = 701;
let script = "", browser: Browser, place = "", pageFile: { strokes?: object[] } = {};

const heading = (n: number): boolean => n % 10 === 5;
const noteOf = (rows: number, mixed = false): string => Array.from({ length: rows }, (_, i) => {
	const n = i + 1;
	if (mixed && n >= 100 && n <= 102) return "";
	if (mixed && n === 151) return "Row 151 of the note. " + "It has many more words than go into one row. ".repeat(20).trim();
	if (mixed && n >= 251 && n <= 253) return ["| One | Two |", "| --- | --- |", "| three | four |"][n - 251]!;
	return heading(n) ? `## Part ${(n + 5) / 10}` : `Row ${n} of the note.`;
}).join("\n");
function inkFile(wide: boolean): string {
	const strokes: object[] = [];
	for (let n = 1, top = 0; n <= OPENED + 60; top += heading(n) ? 40 : 15, n++) {
		if (n < OPENED - 200 || n % 8 !== 4 || heading(n)) continue;
		strokes.push({ id: `old-${n}`, tool: "pen", color: "#de6b12", width: 2, createdAt: 1, points: Array.from({ length: 11 }, (_, i) => ({ x: 240 + i * 6, y: top + 7.5, pressure: 0.5, t: i * 8 })) });
	}
	return JSON.stringify({ schemaVersion: 1, pageId: ID, surface: "inline", textBoxes: [], images: [], attachments: [], ...(wide && pageFile), strokes: [...strokes, ...((wide && pageFile.strokes) || [])] });
}

async function fresh() {
	const context = await browser.newContext({ viewport: { width: 1000, height: 860 } }), page = await context.newPage(), wrong: string[] = [];
	page.on("pageerror", (e) => void wrong.push(e.message.slice(0, 300)));
	page.on("console", (m) => void (m.type() === "error" && wrong.push(m.text().slice(0, 300))));
	await page.setContent('<!doctype html><body class="theme-light"></body>');
	await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS + PAGE_CSS });
	await page.addScriptTag({ content: script });
	const ask = <T = void>(what: string, ...a: unknown[]): Promise<T> => page.evaluate(([what, a]) => (window as any).ra[what](...a), [what, a] as const) as Promise<T>;
	return { context, page, wrong, ask };
}
beforeAll(async () => {
	script = (await build({ entryPoints: [here("./rowsAboveSamePage.ts")], bundle: true, write: false, format: "iife", platform: "browser", target: "es2022", logLevel: "error", alias: { obsidian: here("./iphoneObsidianStub.ts") } })).outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
	const { context, ask } = await fresh();
	await ask("open", noteOf(20), {}, { how: "top", line: 1, canvas: false, rest: 1000 });
	await ask("mark", "alone", "");
	await ask("rest", 1500);
	const [key, text] = Object.entries(await ask<Record<string, string>>("disk")).find(([k]) => k.endsWith(`/${ID}.json`))!;
	[place, pageFile] = [key, JSON.parse(text)];
	await context.close();
}, 120_000);
afterAll(() => browser?.close());

type Lines = Record<string, number | null>;
interface OnRecord { record: Record<string, string>; turns: number; read: number; first: number; none: number; grew: number; said: string[] }
interface Case { name: string; mixed?: boolean; at?: Moment; later?: boolean; zoomed?: boolean; widthless?: boolean }
async function run({ mixed = false, at, later = false, zoomed = false, widthless = false }: Case, told: Told) {
	const { context, page, wrong, ask } = await fresh();
	try {
		await ask("step", told, at ?? null);
		if (mixed) await ask("puts", [{ from: 251, to: 253, high: 70 }]);
		await ask("open", noteOf(ROWS, mixed), { [place]: inkFile(!widthless) }, { how: "left", line: OPENED, canvas: zoomed, rest: zoomed ? 600 : 0 });
		if (zoomed) { await ask("zoom", 0.5, 400); await ask("zoom", 1, 100); }
		await page.waitForFunction(() => (window as any).ra.said() > 0, undefined, { timeout: 60_000 });
		await ask("rest", 2500);
		const rested = await ask<OnRecord>("onRecord"), lines = await ask<Lines>("lines");
		if (later) { await ask("grows"); await ask("rest", 2500); }
		if (widthless) { await ask("mark", "alone", ""); await ask("rest", 2500); }
		const grown = await ask<OnRecord>("onRecord"), linesThen = await ask<Lines>("lines");
		await ask("hand", 560, 300); await ask("rest", 1500); await ask("hand", OPENED, 300); await ask("rest", 2500);
		const end = await ask<OnRecord>("onRecord"), linesEnd = await ask<Lines>("lines"), kept = await ask<Record<string, unknown>>("kept");
		const compared = Object.fromEntries(Object.entries(end.record).filter(([name]) => !zoomed || name !== "mixed"));
		expect(wrong, "premise: nothing failed in the page").toEqual([]);
		return { said: end.said.map((t) => t.replace(/pieces: \d+, ms: \d+ and \d+/, "")), rested: rested.record, lines, grown: grown.record, linesThen, end: compared, linesEnd, kept: Object.fromEntries(Object.entries(kept).filter(([id]) => id in linesEnd)), grew: end.grew, first: end.first, none: grown.none, read: rested.read, turns: rested.turns };
	} finally { await context.close(); }
}
type Is = Awaited<ReturnType<typeof run>>;
const PARTS = ["said", "rested", "lines", "grown", "linesThen", "end", "linesEnd", "kept", "grew"] as const;
const unlike = (a: Is, b: Is): string[] => PARTS.flatMap((part) => {
	const [x, y] = [a[part], b[part]] as Record<string, unknown>[], names = x && typeof x === "object" ? [...new Set([...Object.keys(x), ...Object.keys(y!)])] : [];
	if (names.length === 0) return JSON.stringify(x) === JSON.stringify(y) ? [] : [`${part}: ${JSON.stringify(x)} / ${JSON.stringify(y)}`];
	return names.filter((k) => JSON.stringify(x![k]) !== JSON.stringify(y![k])).map((k) => {
		const [p, q] = [x![k], y![k]].map((v) => (typeof v === "string" ? v.split(" ") : [JSON.stringify(v)])) as [string[], string[]], n = p.findIndex((v, i) => v !== q[i]);
		return `${part}, ${k}${p.length > 5 ? ` at ${n}` : ""}: ${p[n]?.slice(0, 60)} / ${q[n]?.slice(0, 60)}`;
	});
});

const CASES: Case[] = [
	{ name: "nothing changes" },
	{ name: "nothing changes, with empty rows, a long row and a table", mixed: true },
	{ name: "a row above gets higher in the middle of the step", at: "middle" },
	{ name: "a row above gets higher right after the step", at: "after" },
	{ name: "a row above gets higher right after the step, with empty rows, a long row and a table", mixed: true, at: "after" },
	{ name: "a row above gets higher more than two seconds later", later: true },
	{ name: "the note gets its width by a stroke after its rows were read, and the next step reads no row", widthless: true },
	{ name: "zoomed once", zoomed: true },
	{ name: "zoomed once, and a row above gets higher in the middle of the step", zoomed: true, at: "middle" },
	{ name: "zoomed once, and a row above gets higher right after the step", zoomed: true, at: "after" },
];
it.concurrent.each(CASES)("$name: the same heights and marks on record, the same lines and the same file with the pane's rows told as drawn first and without", async (one) => {
	const without = await run(one, "not first"), is = await run(one, "as it is"), other = unlike(without, is), ink = Object.values(is.linesThen), end = Object.entries(is.linesEnd);
	console.log(`SUM ${JSON.stringify({ name: one.name, other: other.slice(0, 12), first: [without.first, is.first], noRow: is.none, grew: is.grew, said: is.said.length, ink: ink.length, none: ink.filter((l) => l === null).length, offAtEnd: end.filter(([id, l]) => l !== +id.slice(4)).length, read: is.read, turns: is.turns })}`);
	expect([ink.length > 20, ink.some((l) => l !== null)], "premise: old ink, and it took its lines").toEqual([true, true]);
	if (one.at || one.later) expect(is.grew, "premise: a row got higher").toBeGreaterThan(0);
	if (one.widthless) expect([Object.values(is.lines).some((l) => l !== null), is.none > 0], "premise: no line before the note has its width, and a last step that has read no row").toEqual([false, true]);
	expect(is.turns > 0, "premise: whether the note was zoomed").toBe(!!one.zoomed);
	expect({ first: is.first, other }, "how often the step told the pane's rows as drawn first, in a note never zoomed each time it had read a row; and what is not the same with it and without").toEqual({ first: one.zoomed ? 0 : is.said.length, other: [] });
}, 200_000);
it.concurrent("the pane's rows not told at all: the record is another one, and the comparison sees it", async () => {
	const without = await run(CASES[0]!, "not first"), none = await run(CASES[0]!, "not at all"), other = unlike(without, none);
	console.log(`SUM ${JSON.stringify({ name: "not told at all", other: other.slice(0, 12) })}`);
	expect(other).not.toEqual([]);
}, 200_000);
