import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, expect, it } from "vitest";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";

const here = (f: string) => fileURLToPath(new URL(f, import.meta.url));
const PAGE_CSS = `body { --file-margins: 0; --file-folding-offset: 0px; margin: 0; background: #fff; }
.markdown-source-view.mod-cm6 .cm-content>*{margin:0!important;display:block}
.cm-content>.cm-line{padding:0!important}
.cm-content>.cm-line.tall-heading{font-size:1.6em;font-weight:600;line-height:2.5}`;
const ID = "0a1b2c3d-0000-4000-8000-0000000000aa", OTHER = "0a1b2c3d-0000-4000-8000-0000000000bb", ROWS = 900, FIRST = 300, FAR = 700;
type Ask = <T = void>(what: string, ...a: unknown[]) => Promise<T>;
type Lines = Record<string, number | null>;
type Disk = Record<string, string>;
let script = "", place = "", browser: Browser;
async function app<T>(then: (ask: Ask) => Promise<T>): Promise<T> {
	const context = await browser.newContext({ viewport: { width: 1000, height: 860 } });
	try {
		const page = await context.newPage(), wrong: string[] = [];
		page.on("pageerror", (e) => void wrong.push(e.message.slice(0, 300)));
		page.on("console", (m) => void (m.type() === "error" && m.text().includes("andwriting") && wrong.push(m.text().slice(0, 300))));
		await page.setContent('<!doctype html><body class="theme-light"></body>');
		await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS + PAGE_CSS });
		await page.addScriptTag({ content: script });
		const out = await then(<R>(what: string, ...a: unknown[]) => page.evaluate(([what, a]) => (window as any).ra[what](...a), [what, a] as const) as Promise<R>);
		expect(wrong, "premise: nothing failed in the page").toEqual([]);
		return out;
	} finally { await context.close(); }
}
beforeAll(async () => {
	script = (await build({ entryPoints: [here("./renamedNotePage.ts")], bundle: true, write: false, format: "iife", platform: "browser", target: "es2022", logLevel: "error", alias: { obsidian: here("./iphoneObsidianStub.ts") } })).outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
	place = await app(async (ask) => { await ask("open", ROW.join("\n"), {}, { how: "top", line: 1, canvas: false, rest: 100 }); return Object.keys(await ask<object>("make", [1]))[0]!; });
}, 120_000);
afterAll(() => browser?.close());

const ROW = Array.from({ length: ROWS }, (_, i) => (i % 10 === 4 ? `## Part ${(i + 6) / 10}` : `Row ${i + 1} of the note.`));
const LONG = ROW.map((r, i) => (i % 10 === 6 ? r + " and more words".repeat(8) : r));
const LONGER = [ROW[0]!, "One more row.", ...ROW.slice(1)];
function inkFile(rows: string[], id = ID): Disk {
	const strokes: object[] = [];
	let top = 0;
	rows.forEach((row, i) => {
		const h = row.startsWith("## ") ? 40 : 15, n = i + 1;
		if (n >= FIRST && n % 8 === 4 && h === 15) strokes.push({ id: `old-${n}`, tool: "pen", color: "#de6b12", width: 2, createdAt: 1, points: Array.from({ length: 11 }, (_, k) => ({ x: 240 + k * 6, y: top + h / 2, pressure: 0.5, t: k * 8 })) });
		top += h;
	});
	return { [place.replace(ID, id)]: JSON.stringify({ schemaVersion: 1, pageId: id, surface: "inline", strokes, textBoxes: [], images: [], attachments: [] }) };
}
function count(lines: Lines, typed = Infinity, under = Infinity): { own: number; another: number; none: number; off?: [number, number] } {
	const all = Object.entries(lines).filter(([id]) => id.startsWith("old-")).map(([id, l]) => [+id.slice(4), l] as const).filter(([n]) => n < under).map(([n, l]) => (l === null ? null : l - (n > typed ? n + 1 : n)));
	const off = all.filter((by): by is number => !!by);
	return { own: all.filter((by) => by === 0).length, another: off.length, none: all.filter((by) => by === null).length, ...(off.length > 0 ? { off: [Math.min(...off), Math.max(...off)] } : {}) };
}
interface Seen { before: ReturnType<typeof count>; app: ReturnType<typeof count>; file: ReturnType<typeof count>; above: ReturnType<typeof count>; row: number | null; tied: (number | null)[]; ids: string[] }
async function strokes(ask: Ask, typed = Infinity, id = ID): Promise<Seen> {
	const before = count(await ask<Lines>("lines"), typed), made = await ask<{ id: string; row: number | null }>("mark", "alone", "");
	expect([made.id === "", made.row === null], "premise: the pen made a stroke, on a row").toEqual([false, false]);
	await ask("rest", 3000);
	const lines = await ask<Lines>("lines"), saved = (JSON.parse((await ask<Disk>("disk"))[place.replace(ID, id)]!) as { strokes: { id: string; lineAnchor?: { line: number } }[] }).strokes, inFile = Object.fromEntries(saved.map((s) => [s.id, s.lineAnchor?.line ?? null]));
	return { before, app: count(lines, typed), file: count(inFile, typed), above: count(lines, typed, FAR), row: made.row, tied: [await ask<number | null>("tied", made.id), inFile[made.id] ?? null], ids: saved.map((s) => (s.id === made.id ? "new" : s.id)).sort() };
}
function holds(is: Seen, disk: Disk): void {
	expect([is.before, is.app, is.file].map(({ another }) => another), "old ink with another row's line: before the stroke, after it, and in the file").toEqual([0, 0, 0]);
	expect(is.tied, "the line of the new stroke, in the app and in the file: that of the row it was written on").toEqual([is.row, is.row]);
	const old = Object.values(disk).flatMap((page) => (JSON.parse(page) as { strokes: { id: string }[] }).strokes.map((s) => s.id));
	expect(is.ids, "the strokes of the file: all the old ones and the new one, each once").toEqual(["new", ...old].sort());
}
interface Renamed { stands: boolean; path: string; strokes: number[] }
async function renames(ask: Ask, to: string, had: number): Promise<void> {
	expect(await ask<Renamed>("renames", to), "premise: the pane stands as it did, and all its ink is at the new path").toEqual({ stands: true, path: to, strokes: [had, 0, had] });
}
const size = (disk: Disk): number => (JSON.parse(Object.values(disk)[0]!) as { strokes: object[] }).strokes.length;

const NAME = "notes/another-name.md", FOLDER = "notes/sub/rows-above.md";
it.concurrent.each([
	["a row typed above the old ink in the pane", null], ["a row typed above the old ink in the pane", NAME],
	["a row typed at the note's top, and a way far down after it", null], ["a row typed at the note's top, and a way far down after it", NAME],
	["the pane made narrower", null], ["the pane made narrower", NAME], ["the pane made narrower", FOLDER], ["the pane made narrower once it had its new path", NAME],
] as const)("%s, the open note's new path %s, a scroll and the first stroke: no old ink gets another row's line, the stroke has its own", async (what, to) => {
	const narrow = what.startsWith("the pane made narrower"), late = what.endsWith("once it had its new path"), top = what.startsWith("a row typed at the note's top"), rows = narrow ? LONG : ROW, disk = inkFile(rows);
	const { is, text } = await app(async (ask) => {
		await ask("open", rows.join("\n"), disk, { how: top ? "top" : "left", line: top ? 1 : FAR, canvas: false, rest: 3000 });
		const typed = narrow ? Infinity : top ? 1 : (await ask<{ row: number }>("stands")).row + 2;
		if (to && late) { await renames(ask, to, size(disk)); await ask("rest", 1000); }
		if (narrow) await ask("widens", 600);
		else await ask("rowIn", typed);
		await ask("rest", 3000);
		if (to && !late) await renames(ask, to, size(disk));
		if (top) await ask("goes", FAR);
		else await ask("hand", (await ask<{ row: number }>("stands")).row + 60, 60);
		await ask("rest", 4000);
		return { is: await strokes(ask, typed), text: await ask<number>("text") };
	});
	console.log(`SUM ${what}, the new path ${to} | ${JSON.stringify({ ...is, ids: is.ids.length })}`);
	expect(text > 800, "premise: the text goes with the pane").toBe(!narrow);
	holds(is, disk);
}, 120_000);

it.concurrent("the open note renamed with nothing else done to it, a scroll and the first stroke: the old ink above the pane has its own row's line", async () => {
	const disk = inkFile(ROW), is = await app(async (ask) => {
		await ask("open", ROW.join("\n"), disk, { how: "left", line: FAR, canvas: false, rest: 3000 });
		await renames(ask, NAME, size(disk));
		await ask("hand", (await ask<{ row: number }>("stands")).row + 60, 60); await ask("rest", 4000);
		return strokes(ask);
	});
	console.log(`SUM renamed alone | ${JSON.stringify({ ...is, ids: is.ids.length })}`);
	holds(is, disk);
	expect(is.above, "old ink above the pane").toEqual({ own: is.above.own + is.above.none, another: 0, none: 0 });
}, 120_000);

it.concurrent("another note opened in the pane of a renamed one, with that one's text but for a row that is then typed at its top: no old ink of it gets another row's line, for its first text is its own", async () => {
	const disk = inkFile(ROW, OTHER), { is, came } = await app(async (ask) => {
		const first = inkFile(LONGER);
		await ask("open", LONGER.join("\n"), first, { how: "top", line: 1, canvas: false, rest: 3000 });
		await renames(ask, NAME, size(first));
		const came = await ask<object>("leads", "notes/the-other.md", OTHER, ROW.join("\n"), disk);
		await ask("rest", 3000);
		await ask("rowIn", 1); await ask("rest", 3000);
		await ask("goes", FAR); await ask("rest", 4000);
		return { came, is: await strokes(ask, 1, OTHER) };
	});
	console.log(`SUM another note, another text | ${JSON.stringify({ ...is, ids: is.ids.length })}`);
	expect(came, "premise: the other note is open in the pane with its ink").toEqual({ path: "notes/the-other.md", strokes: size(disk) });
	holds(is, disk);
}, 120_000);

it.concurrent("another note with the very same text opened in the pane of a renamed one, which was narrow at first and is wide by then: its old ink has its own rows' lines, for its first width is its own", async () => {
	const disk = inkFile(LONG, OTHER), { is, came, texts } = await app(async (ask) => {
		const first = inkFile(LONG);
		await ask("open", LONG.join("\n"), first, { how: "top", line: 1, canvas: false, width: 600, rest: 3000 });
		const narrow = await ask<number>("text");
		await renames(ask, NAME, size(first));
		await ask("widens", 900); await ask("rest", 2500);
		const came = await ask<object>("leads", "notes/the-other.md", OTHER, LONG.join("\n"), disk);
		await ask("rest", 3000);
		await ask("goes", FAR); await ask("rest", 4000);
		return { came, is: await strokes(ask, Infinity, OTHER), texts: [narrow, await ask<number>("text")] };
	});
	console.log(`SUM another note, the same text | ${JSON.stringify({ ...is, ids: is.ids.length })}`);
	expect(came, "premise: the other note is open in the pane with its ink").toEqual({ path: "notes/the-other.md", strokes: size(disk) });
	expect(texts.map((w) => w > 800), "premise: the text is narrow in the first note, and wide in the other").toEqual([false, true]);
	holds(is, disk);
	expect(is.above, "old ink of the other note above the pane").toEqual({ own: is.above.own + is.above.none, another: 0, none: 0 });
}, 120_000);
