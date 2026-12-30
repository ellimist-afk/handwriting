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
const ID = "0a1b2c3d-0000-4000-8000-0000000000aa", ROWS = 900, FIRST = 300, OPENED = 700;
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
	script = (await build({ entryPoints: [here("./rowsAboveHandsPage.ts")], bundle: true, write: false, format: "iife", platform: "browser", target: "es2022", logLevel: "error", alias: { obsidian: here("./iphoneObsidianStub.ts") } })).outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
	place = await app(async (ask) => { await ask("open", textOf(ROW), {}, { how: "top", line: 1, canvas: false, rest: 100 }); return Object.keys(await ask<object>("make", [1]))[0]!; });
}, 120_000);
afterAll(() => browser?.close());

const heading = (n: number): boolean => n % 10 === 5;
const ROW = Array.from({ length: ROWS }, (_, i) => (heading(i + 1) ? `## Part ${(i + 6) / 10}` : `Row ${i + 1} of the note.`)), textOf = (rows: string[]): string => rows.join("\n");
function inkFile(high: Record<number, number> = {}, k = 1): Disk {
	const strokes: object[] = [];
	for (let n = 1, top = 0; n <= ROWS; n++) {
		const h = high[n] ?? (heading(n) ? 40 : 15);
		if (n >= FIRST && n % 8 === 4 && !heading(n) && !(n in high)) strokes.push({ id: `old-${n}`, tool: "pen", color: "#de6b12", width: 2, createdAt: 1, points: Array.from({ length: 11 }, (_, i) => ({ x: (240 + i * 6) * k, y: (top + h / 2) * k, pressure: 0.5, t: i * 8 })) });
		top += h;
	}
	return { [place]: JSON.stringify({ schemaVersion: 1, pageId: ID, surface: "inline", ...(k === 1 ? {} : { fontRefPx: 10 * k }), strokes, textBoxes: [], images: [], attachments: [] }) };
}
const LEFT = { how: "left", line: OPENED, canvas: false };
function count(lines: Lines, typed = Infinity, under = Infinity): { own: number; another: number; none: number } {
	const all = Object.entries(lines).filter(([id]) => id.startsWith("old-")).map(([id, l]) => [+id.slice(4), l] as const).filter(([n]) => n < under), own = all.filter(([n, l]) => l === (n > typed ? n + 1 : n)).length, none = all.filter(([, l]) => l === null).length;
	return { own, another: all.length - own - none, none };
}
const inFile = async (ask: Ask): Promise<Lines> => Object.fromEntries(Object.entries(await ask<Record<string, { line: { line: number } | null }>>("kept")).map(([id, k]) => [id, k.line?.line ?? null]));
interface Pair { id: string; beside: string; lower: number }
const r2 = (v: number) => Math.round(v * 100) / 100 + 0;
async function writes(ask: Ask): Promise<Pair> {
	const beside = await ask<string>("nearest");
	expect(beside, "premise: old ink in the pane").not.toBe("");
	const { id } = await ask<{ id: string }>("mark", "beside", beside);
	expect(id, "premise: the pen made a stroke").not.toBe("");
	return { id, beside, lower: (await ask<number[]>("apart", beside, [id]))[0]! };
}
async function parted(ask: Ask, { id, beside, lower }: Pair): Promise<number> { await ask("brings", id); return r2((await ask<number[]>("apart", beside, [id]))[0]! - lower); }
const typedAt = async (ask: Ask): Promise<number> => (await ask<{ row: number }>("stands")).row + 2;
const NEW = "One more row.", withRow = (n: number): string => textOf([...ROW.slice(0, n), NEW, ...ROW.slice(n)]), withLetter = (n: number): string => textOf([...ROW.slice(0, n - 1), `${ROW[n - 1]}x`, ...ROW.slice(n)]);

it.concurrent.each([["a letter", 1000, 2000], ["a letter", 3000, 4000], ["a row", 1000, 2000], ["a row", 3000, 4000]] as const)("%s typed above the ink %i ms after it had come, and a stroke beside old ink at %i: no old ink gets another row's line without a hand, and a stroke written once the rows were read stays beside it", async (what, typed, pen) => {
	const letter = what === "a letter";
	const is = await app(async (ask) => {
		await ask("open", textOf(ROW), inkFile(), { ...LEFT, rest: typed });
		const n = await typedAt(ask), put = letter ? Infinity : n;
		await ask(letter ? "types" : "rowIn", n); await ask("rest", pen - typed);
		const pair = await writes(ask);
		await ask("rest", 2500);
		const held = count(await ask<Lines>("lines"), put), rest = await parted(ask, pair);
		for (let i = 0; i < 2; i++) { await ask("mark", "alone", ""); await ask("rest", 1500); }
		const file = count(await inFile(ask), put), disk = await ask<Disk>("disk");
		await ask("through", 400);
		return { n, pair, held, file, disk, rest, through: await parted(ask, pair), after: count(await ask<Lines>("lines"), put) };
	});
	const anew = await app(async (ask) => {
		await ask("open", letter ? withLetter(is.n) : withRow(is.n), is.disk, { ...LEFT, rest: 4500 });
		const rest = await parted(ask, is.pair);
		await ask("through", 400);
		return { rest, through: await parted(ask, is.pair) };
	});
	console.log(`SUM ${what} typed at ${typed}, a stroke at ${pen} | ${JSON.stringify({ ...is, disk: Object.keys(is.disk).length, anew })}`);
	expect([is.held.another, is.file.another], "old ink with another row's line: in the app at rest, and in the file two strokes later").toEqual([0, 0]);
	if (pen >= 3000) expect([is.rest, is.through, anew.rest, anew.through].map((v) => (Math.abs(v) <= 1 ? 0 : v)), "how far the new stroke and the old ink have parted: at rest, gone through, opened anew, and gone through then, px").toEqual([0, 0, 0, 0]);
	if (letter) expect(is.after, "after a hand has gone through the note").toEqual({ own: is.after.own, another: 0, none: 0 });
}, 120_000);

it.concurrent.each([["after the stroke", false], ["before the stroke", true]] as const)("a row typed above the ink once the rows were read, read again with it, and taken out %s: every old stroke has its own row's line or none, in the app and in the file", async (_when, first) => {
	const is = await app(async (ask) => {
		await ask("open", textOf(ROW), inkFile(), { ...LEFT, rest: 4500 });
		const n = await typedAt(ask);
		await ask("rowIn", n); await ask("rest", 2500);
		if (first) { await ask("rowOut", n + 1); await ask("rest", 1500); }
		const pair = await writes(ask);
		await ask("rest", 2500);
		const held = count(await ask<Lines>("lines"), first ? Infinity : n);
		if (!first) { await ask("rowOut", n + 1); await ask("rest", 2500); }
		const out = count(await ask<Lines>("lines")), above = count(await ask<Lines>("lines"), Infinity, OPENED);
		await ask("mark", "alone", ""); await ask("rest", 1500);
		return { held, out, above, file: count(await inFile(ask)), rest: await parted(ask, pair) };
	});
	console.log(`SUM a row typed and taken out ${first ? "before" : "after"} the stroke | ${JSON.stringify(is)}`);
	expect([is.held.another, is.out.another, is.file.another], "old ink with another row's line: after the stroke, once the row was out, and in the file").toEqual([0, 0, 0]);
	expect(is.above, "old ink above the pane once the row was out: it has its own line without a hand").toEqual({ own: is.above.own + is.above.none, another: 0, none: 0 });
	expect(Math.abs(is.rest), "how far the new stroke and the old ink have parted, px").toBeLessThanOrEqual(1);
}, 120_000);

it.concurrent("the caret put into a callout of the pane once the rows were read, three rows then and twice as high without, and a stroke under it: the ink under it takes no other row's line, and its own once the caret has left it", async () => {
	const at = 704, box = { [at]: 90, [at + 1]: 0, [at + 2]: 0 }, rows = ROW.map((r, i) => (i + 1 === at ? "> [!note] A box" : i === at ? "> One row in it." : i === at + 1 ? "> And one more." : r));
	const is = await app(async (ask) => {
		await ask("puts", [{ from: at, to: at + 2, high: 90, as: "cm-embed-block cm-callout", signs: true }]);
		await ask("open", textOf(rows), inkFile(box), { ...LEFT, rest: 4500 });
		const free = await ask<{ row: number; top: number } | null>("stands", at + 6);
		await ask("clicks", at + 2); await ask("rest", 1500);
		const lower = r2(free!.top - (await ask<{ top: number } | null>("stands", at + 6))!.top);
		await writes(ask); await ask("rest", 2500);
		const held = count(await ask<Lines>("lines"));
		await ask("clicks", at + 8); await ask("rest", 3000);
		return { lower, held, left: count(await ask<Lines>("lines")), above: count(await ask<Lines>("lines"), Infinity, OPENED) };
	});
	console.log(`SUM the caret in a callout above the ink | ${JSON.stringify(is)}`);
	expect(is.lower, "premise: the rows under the callout stand higher while the caret is in it, px").toBeGreaterThan(30);
	expect([is.held.another, is.left.another], "old ink with another row's line: with the caret in the callout, and once it has left").toEqual([0, 0]);
	expect(is.above, "old ink above the pane has its own line").toEqual({ own: is.above.own + is.above.none, another: 0, none: 0 });
}, 120_000);

interface Sent { id: string; lineAnchor?: { line: number; key: number } }
async function fromElsewhere(): Promise<Sent> {
	const made = await app(async (ask) => {
		await ask("open", textOf(ROW), inkFile(), { ...LEFT, rest: 4500 });
		const { id } = await writes(ask);
		await ask("rest", 2500);
		return (JSON.parse((await ask<Disk>("disk"))[place]!) as { strokes: Sent[] }).strokes.find((s) => s.id === id)!;
	});
	expect(made.lineAnchor, "premise: that stroke has a line").toBeTruthy();
	return made;
}
it.concurrent("the note's width comes in a file from another device while nobody touches the page: old ink takes its own lines or none, and nothing is saved", async () => {
	const made = await fromElsewhere();
	const is = await app(async (ask) => {
		await ask("open", textOf(ROW), inkFile(), { ...LEFT, rest: 4500 });
		const was = await ask<Disk>("disk"), before = count(await ask<Lines>("lines"));
		await ask("synced", [made]); await ask("told"); await ask("rest", 4000);
		return { before, came: await ask<number | null>("tied", made.id), held: count(await ask<Lines>("lines")), above: count(await ask<Lines>("lines"), Infinity, OPENED), saved: JSON.stringify(await ask<Disk>("disk")) !== JSON.stringify(was) };
	});
	console.log(`SUM the width from another device | ${JSON.stringify(is)}`);
	expect(is.before, "premise: no old ink had a line").toEqual({ own: 0, another: 0, none: is.before.none });
	expect(is.came, "premise: the stroke came with its line").toBe(made.lineAnchor!.line);
	expect([is.held.another, is.saved], "old ink with another row's line, and whether anything was saved").toEqual([0, false]);
	expect(is.above, "old ink above the pane has its own line").toEqual({ own: is.above.own + is.above.none, another: 0, none: 0 });
}, 120_000);

it.concurrent("old ink stored at a text size of 12 in a note shown at 10, and a stroke beside it once the rows were read: the old ink above has its own lines, and the two stay together", async () => {
	const is = await app(async (ask) => {
		await ask("open", textOf(ROW), inkFile({}, 1.2), { ...LEFT, rest: 4500 });
		const pair = await writes(ask);
		await ask("rest", 2500);
		const held = count(await ask<Lines>("lines")), above = count(await ask<Lines>("lines"), Infinity, OPENED);
		await ask("mark", "alone", ""); await ask("rest", 1500);
		const { columnRefPx, fontRefPx } = JSON.parse((await ask<Disk>("disk"))[place]!) as { columnRefPx?: number; fontRefPx?: number }, rest = await parted(ask, pair);
		await ask("through", 400);
		return { held, above, columnRefPx, fontRefPx, rest, through: await parted(ask, pair) };
	});
	console.log(`SUM ink of another text size | ${JSON.stringify(is)}`);
	expect(is.fontRefPx, "premise: the size it is stored at").toBe(12);
	expect(is.held.another, "old ink with another row's line").toBe(0);
	expect(is.above, "old ink above the pane has its own line").toEqual({ own: is.above.own + is.above.none, another: 0, none: 0 });
	expect([is.rest, is.through].map((v) => (Math.abs(v) <= 1 ? 0 : v)), "how far the new stroke and the old ink have parted: at rest, and gone through, px").toEqual([0, 0]);
}, 120_000);

it.concurrent("the note's width comes in a file from another device, with a stroke more whose line is over other words: no old ink takes a line without a hand", async () => {
	const made = await fromElsewhere(), other: Sent = { ...made, id: "other-words", lineAnchor: { ...made.lineAnchor!, line: made.lineAnchor!.line + 3, key: 12345 } };
	const is = await app(async (ask) => {
		await ask("open", textOf(ROW), inkFile(), { ...LEFT, rest: 4500 });
		await ask("synced", [made, other]); await ask("told"); await ask("rest", 4000);
		return { held: count(await ask<Lines>("lines")), lines: [await ask<number | null>("tied", made.id), await ask<number | null>("tied", other.id)] };
	});
	console.log(`SUM a line over other words from another device | ${JSON.stringify(is)}`);
	expect(is.lines, "premise: both strokes came with their lines").toEqual([made.lineAnchor!.line, other.lineAnchor!.line]);
	expect(is.held, "old ink").toEqual({ own: 0, another: 0, none: is.held.none });
}, 120_000);

it.concurrent.each([["off", false], ["on", true]] as const)("a new note, its first stroke written in a narrow pane, that made wide, and two strokes more: the file has the width of the first stroke, with the second stroke's save (Infinite canvas %s)", async (_is, canvas) => {
	const is = await app(async (ask) => {
		await ask("open", textOf(ROW), {}, { ...LEFT, canvas, width: 600, rest: 1000 });
		const numbers: (number | undefined)[] = [], reads = async (): Promise<void> => { const page = (await ask<Disk>("disk"))[place]; numbers.push(page === undefined ? undefined : (JSON.parse(page) as { columnRefPx?: number }).columnRefPx); };
		await ask("mark", "alone", ""); await ask("rest", 2500); await reads();
		await ask("widens", 900); await ask("rest", 2500); await reads();
		for (let i = 0; i < 2; i++) { await ask("mark", "alone", ""); await ask("rest", 2500); await reads(); }
		return { numbers, widths: Object.values(await ask<Record<string, { line: { width: number } | null }>>("kept")).map(({ line }) => line?.width ?? null) };
	});
	console.log(`SUM a new note, canvas ${canvas ? "on" : "off"} | ${JSON.stringify(is)}`);
	expect(is.widths[0], "premise: the first stroke has a line, of the narrow text").toBeLessThan(620);
	expect(is.numbers, "the note's width in the file after the first stroke, in the wide pane, and after each of the two more").toEqual([undefined, undefined, is.widths[0], is.widths[0]]);
}, 120_000);

const LONG = ROW.map((r, i) => (i % 10 === 6 ? r + " and more words".repeat(8) : r));
it.concurrent("KNOWN, AS IT STANDS: the first stroke, written in a pane narrower than the old ink was, gives the ink above the pane lines of other rows with its own save, and they stay in the file as that stroke is undone", async () => {
	const is = await app(async (ask) => {
		await ask("open", textOf(LONG), inkFile(), { ...LEFT, width: 600, rest: 4500 });
		const before = count(await ask<Lines>("lines"));
		await ask("mark", "alone", ""); await ask("rest", 2000);
		const written = count(await inFile(ask));
		await ask("undo"); await ask("rest", 2500);
		const disk = await ask<Disk>("disk");
		return { before, written, undone: count(await inFile(ask)), strokes: (JSON.parse(disk[place]!) as { strokes: object[] }).strokes.length, disk };
	});
	const anew = await app(async (ask) => { await ask("open", textOf(LONG), is.disk, { ...LEFT, rest: 4500 }); return count(await ask<Lines>("lines")); });
	console.log(`SUM a stroke in a narrow pane, undone | ${JSON.stringify({ ...is, disk: undefined, anew })}`);
	expect(is.before, "premise: no old ink had a line").toEqual({ own: 0, another: 0, none: is.before.none });
	expect(is.strokes, "premise: the stroke was undone, and the file has the old ink alone").toBe(is.before.none);
	expect(is.written.own, "old ink with its own row's line in the file, at the stroke's save").toBe(0);
	expect(is.written.another, "old ink with another row's line in the file, at the stroke's save").toBeGreaterThan(0);
	expect(is.undone, "the same in the file once the stroke is undone").toEqual(is.written);
}, 120_000);

async function sentFrom(width: number, strokes: number): Promise<{ strokes: Sent[]; says: { columnRefPx?: number } }> {
	const { strokes: all, columnRefPx } = await app(async (ask) => {
		await ask("open", textOf(LONG), inkFile(), { ...LEFT, width, rest: 1000 });
		for (let i = 0; i < strokes; i++) { await ask("mark", "alone", ""); await ask("rest", 2500); }
		return JSON.parse((await ask<Disk>("disk"))[place]!) as { strokes: Sent[]; columnRefPx?: number };
	}), made = all.filter(({ id }) => !id.startsWith("old-"));
	expect([made.length, made.every((s) => s.lineAnchor), columnRefPx !== undefined], "premise: its strokes, each with a line, and whether its file says a width: with the second stroke").toEqual([strokes, true, strokes > 1]);
	return { strokes: made, says: columnRefPx === undefined ? {} : { columnRefPx } };
}
it.concurrent.each([
	["one stroke of a narrower pane, once the rows were read", 1, 600, 4500], ["two strokes of a narrower pane, whose file says its width, once the rows were read", 2, 600, 4500],
	["one stroke of a narrower pane, half a second after the note was opened", 1, 600, 500], ["one stroke of a pane as wide, once the rows were read", 1, 900, 4500],
] as const)("from another device: %s: no old ink gets another row's line, while nobody touches the page and with a stroke here", async (what, strokes, width, at) => {
	const { strokes: more, says } = await sentFrom(width, strokes);
	const is = await app(async (ask) => {
		await ask("open", textOf(LONG), inkFile(), { ...LEFT, rest: at });
		const was = await ask<number>("text");
		await ask("synced", more, says); await ask("told"); await ask("rest", 3000);
		const three = count(await ask<Lines>("lines"));
		await ask("rest", 6000);
		const nine = count(await ask<Lines>("lines")), above = count(await ask<Lines>("lines"), Infinity, OPENED), text = await ask<number>("text");
		await ask("mark", "alone", ""); await ask("rest", 2500);
		return { was, text, three, nine, above, stroke: count(await ask<Lines>("lines")), file: count(await inFile(ask)) };
	});
	console.log(`SUM from another device: ${what} | ${JSON.stringify(is)}`);
	expect([is.was > 800, is.text > 800], "premise: the text is wide first, and then as wide as that stroke says").toEqual([true, width === 900]);
	expect([is.three, is.nine, is.stroke, is.file].map(({ another }) => another), "old ink with another row's line: 3 and 9 s after it came, after a stroke here, and in the file then").toEqual([0, 0, 0, 0]);
	if (width === 900) expect(is.above, "old ink above the pane has its own line").toEqual({ own: is.above.own + is.above.none, another: 0, none: 0 });
}, 120_000);

it.concurrent.each([
	["the pane made narrower once the rows were read, and the first stroke written then: no old ink takes a line without a hand", 900, 600],
	["AS IT STANDS, the pane made wider once the rows were read, and the first stroke written then: no old ink gets another row's line; it waits for a hand, and has its own after it", 600, 900],
] as const)("%s", async (what, first, then) => {
	const is = await app(async (ask) => {
		await ask("open", textOf(LONG), inkFile(), { ...LEFT, width: first, rest: 4500 });
		const was = await ask<number>("text");
		await ask("widens", then); await ask("rest", 2500);
		const text = await ask<number>("text");
		await ask("mark", "alone", ""); await ask("rest", 2500);
		const held = count(await ask<Lines>("lines")), file = count(await inFile(ask));
		await ask("through", 400);
		return { was, text, held, file, after: count(await ask<Lines>("lines")) };
	});
	console.log(`SUM ${what} | ${JSON.stringify(is)}`);
	expect([is.was, is.text].map((w) => w > 800), "premise: the text goes with the pane").toEqual([first === 900, then === 900]);
	expect([is.held.another, is.file.another], "old ink with another row's line after the stroke, in the app and in the file").toEqual([0, 0]);
	if (then === 600) expect(is.held.own, "old ink with a line").toBe(0);
	else expect(is.after, "after a hand has gone through the note").toEqual({ own: is.after.own, another: 0, none: 0 });
}, 120_000);

it.concurrent("a note open at its top, a stroke of a narrower pane comes from another device, and then a way far down at once: no old ink gets another row's line, at rest and with a stroke here", async () => {
	const { strokes: more, says } = await sentFrom(600, 1);
	const is = await app(async (ask) => {
		await ask("open", textOf(LONG), inkFile(), { how: "top", line: 1, canvas: false, rest: 3000 });
		await ask("synced", more, says); await ask("told"); await ask("rest", 1500);
		await ask("goes", OPENED); await ask("rest", 4500);
		const held = count(await ask<Lines>("lines")), text = await ask<number>("text");
		await ask("mark", "alone", ""); await ask("rest", 2500);
		return { text, held, stroke: count(await ask<Lines>("lines")), file: count(await inFile(ask)) };
	});
	console.log(`SUM open at its top | ${JSON.stringify(is)}`);
	expect(is.text, "premise: the text as wide as that stroke says").toBeLessThan(620);
	expect([is.held.another, is.stroke.another, is.file.another], "old ink with another row's line: at rest far down, after a stroke there, and in the file").toEqual([0, 0, 0]);
}, 120_000);

it.concurrent("a pane that is narrow for the first second and a half, as before a side panel has gone, and the first stroke later: the old ink above has its own row's line", async () => {
	const is = await app(async (ask) => {
		await ask("open", textOf(LONG), inkFile(), { ...LEFT, width: 600, rest: 1500 });
		const was = await ask<number>("text");
		await ask("widens", 900); await ask("rest", 5000);
		await ask("mark", "alone", ""); await ask("rest", 2500);
		return { was, text: await ask<number>("text"), above: count(await ask<Lines>("lines"), Infinity, OPENED), file: count(await inFile(ask)) };
	});
	console.log(`SUM narrow at first | ${JSON.stringify(is)}`);
	expect([is.was, is.text].map((w) => w > 800), "premise: the text goes with the pane").toEqual([false, true]);
	expect(is.file.another, "old ink with another row's line in the file").toBe(0);
	expect(is.above, "old ink above the pane has its own line").toEqual({ own: is.above.own + is.above.none, another: 0, none: 0 });
}, 120_000);

it.concurrent.each([["at a text size of 15 px and two thirds", 47 / 3, false], ["zoomed out to 50 percent and home once the rows were read", 10, true]] as const)("a note %s, and then its first stroke: the old ink above has its own row's line", async (what, font, zooms) => {
	const is = await app(async (ask) => {
		await ask("open", textOf(ROW), inkFile({}, font / 10), { ...LEFT, canvas: zooms, font, rest: 4500 });
		const before = count(await ask<Lines>("lines"));
		if (zooms) { await ask("zoom", 0.5, 1000); await ask("zoom", 1, 0); await ask("rest", 3000); }
		await ask("mark", "alone", ""); await ask("rest", 3500);
		return { before, above: count(await ask<Lines>("lines"), Infinity, OPENED), file: count(await inFile(ask)) };
	});
	console.log(`SUM a note ${what} | ${JSON.stringify(is)}`);
	expect(is.before, "premise: no old ink had a line").toEqual({ own: 0, another: 0, none: is.before.none });
	expect(is.file.another, "old ink with another row's line in the file").toBe(0);
	expect(is.above, "old ink above the pane has its own line").toEqual({ own: is.above.own + is.above.none, another: 0, none: 0 });
}, 120_000);
