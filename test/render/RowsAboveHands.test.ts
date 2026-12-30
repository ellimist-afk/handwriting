import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, expect, it } from "vitest";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";

const here = (f: string) => fileURLToPath(new URL(f, import.meta.url));
const PAGE_CSS = `body { --file-margins: 0; --file-folding-offset: 0px; margin: 0; background: #fff; }
.markdown-source-view.mod-cm6 .cm-content>*{margin:0!important;display:block}
.cm-content>.cm-line{padding:0!important}
.cm-content>.cm-line.tall-heading{font-size:1.6em;font-weight:600;line-height:2.5}`;
const ID = "0a1b2c3d-0000-4000-8000-0000000000aa", ROWS = 900;
interface InkFile { strokes: object[]; columnRefPx?: number }
let script = "", place = "", wrote = "", browser: Browser;
beforeAll(async () => {
	script = (await build({ entryPoints: [here("./rowsAboveHandsPage.ts")], bundle: true, write: false, format: "iife", platform: "browser", target: "es2022", logLevel: "error", alias: { obsidian: here("./iphoneObsidianStub.ts") } })).outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true, ignoreDefaultArgs: ["--hide-scrollbars"] });
	[place, wrote] = await app("", async (ask) => { await ask("open", noteOf(), {}, { how: "top", line: 1, canvas: false, rest: 100 }); for (let i = 0; i < 2; i++) { await ask("mark", "alone", ""); await ask("rest", 1500); } return Object.entries(await ask<Record<string, string>>("disk")).find(([at]) => at.endsWith(`/${ID}.json`))!; });
	expect((JSON.parse(wrote) as InkFile).columnRefPx ?? 0, "premise: the file with two strokes at the note's top says how wide the text is, in the wide pane").toBeGreaterThan(800);
}, 120_000);
afterAll(() => browser?.close());

type Ask = <T = void>(what: string, ...a: unknown[]) => Promise<T>;
type Lines = Record<string, number | null>;
async function app<T>(look: string, then: (ask: Ask, page: Page, said: string[], left: string[]) => Promise<T>, wide = 1000, touch = false): Promise<T> {
	const context = await browser.newContext({ viewport: { width: wide, height: 860 }, hasTouch: touch });
	try {
		const page = await context.newPage(), wrong: string[] = [], said: string[] = [], left: string[] = [];
		page.on("pageerror", (e) => void wrong.push(e.message.slice(0, 300)));
		page.on("console", (m) => { if (m.text().includes("above the pane were read")) said.push(m.text()); if (m.text().includes("above the pane was read")) left.push(m.text()); if (m.type() === "error" && m.text().includes("andwriting")) wrong.push(m.text().slice(0, 300)); });
		await page.setContent('<!doctype html><body class="theme-light"></body>');
		await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS + PAGE_CSS + look });
		await page.addScriptTag({ content: script });
		const out = await then(<R>(what: string, ...a: unknown[]) => page.evaluate(([what, a]) => (window as any).ra[what](...a), [what, a] as const) as Promise<R>, page, said, left);
		if (left.length) console.log(`LEFT ${left.join(" | ")}`);
		expect(wrong, "premise: nothing failed in the page").toEqual([]);
		return out;
	} finally { await context.close(); }
}

const heading = (n: number): boolean => n % 10 === 5;
const noteOf = (other: Record<number, string> = {}, rows = ROWS): string => Array.from({ length: rows }, (_, i) => other[i + 1] ?? (heading(i + 1) ? `## Part ${(i + 6) / 10}` : `Row ${i + 1} of the note.`)).join("\n");
function inkFile(from: number, high: Record<number, number> = {}, rows = ROWS, wide = true): Record<string, string> {
	const strokes: object[] = [];
	for (let n = 1, top = 0; n <= rows; n++) {
		const h = high[n] ?? (heading(n) ? 40 : 15);
		if (n >= from && n % 8 === 4 && !heading(n) && !(n in high)) strokes.push({ id: `old-${n}`, tool: "pen", color: "#de6b12", width: 2, createdAt: 1, points: Array.from({ length: 11 }, (_, i) => ({ x: 240 + i * 6, y: top + h / 2, pressure: 0.5, t: i * 8 })) });
		top += h;
	}
	const page: InkFile = wide ? JSON.parse(wrote) : { schemaVersion: 1, pageId: ID, surface: "inline", strokes: [], textBoxes: [], images: [], attachments: [] };
	return { [place]: JSON.stringify({ ...page, strokes }) };
}
const PICTURE = "![[picture.png]]";
const LEFT = { how: "left", line: 700, canvas: false, rest: 4500 };
const held = (lines: Lines, from: number, to: number) => { const of = Object.entries(lines).map(([id, l]) => [+id.slice(4), l] as const).filter(([n]) => n >= from && n <= to); return { of: of.length, right: of.filter(([n, l]) => l === n).length, wrong: of.filter(([n, l]) => l !== null && l !== n).length }; };
const all = ({ of }: { of: number }) => ({ of, right: of, wrong: 0 }), none = ({ of }: { of: number }) => ({ of, right: 0, wrong: 0 });

it("the scroll bar held still in the hand for four seconds: nothing is read under it, it goes on from where the page is, and the rows are read once it is let go", async () => {
	const is = await app("", async (ask, page, said) => {
		await ask("open", noteOf(), inkFile(460), { how: "top", line: 1, canvas: false, rest: 500 });
		const bar = await ask<{ x: number; top: number; wide: number; scrolled: number }>("bar"), y = bar.top + bar.wide + 12, to = y + 560;
		await page.mouse.move(bar.x, y); await page.mouse.down(); await page.mouse.move(bar.x, to, { steps: 20 });
		await ask("rest", 4000);
		const still = await ask<{ scrolled: number }>("bar"), under = [...said], lines = await ask<Lines>("lines");
		await page.mouse.move(bar.x, to + 6, { steps: 3 }); await ask("rest", 100);
		const on = await ask<{ scrolled: number }>("bar"), first = await ask<{ row: number; top: number }>("stands");
		await page.mouse.up(); await ask("rest", 2500);
		return { wide: bar.wide, still: still.scrolled, each: still.scrolled / (to - y), under, before: held(lines, 1, ROWS), on: on.scrolled, first, after: await ask<{ top: number }>("stands", first.row), said, lines: await ask<Lines>("lines") };
	});
	console.log(`SUM the bar held | ${JSON.stringify(is)}`);
	expect([is.wide > 5, is.still > 5000], "premise: a bar that takes room, and the page far down under it").toEqual([true, true]);
	expect([is.under, is.before], "nothing read while the bar was held").toEqual([[], none(is.before)]);
	expect(Math.abs(is.on - is.still - 6 * is.each), "how far the page is from where 6 px more of the bar bring it, px").toBeLessThan(3 * is.each);
	const above = held(is.lines, 1, is.first.row);
	expect(above.of, "premise: old ink above the pane").toBeGreaterThan(5);
	expect(above, "read once the bar was let go").toEqual(all(above));
	expect(Math.abs(is.after.top - is.first.top), "how far the pane's first row went, px").toBeLessThanOrEqual(0.5);
}, 120_000);

it("a row far above is the first in a font that comes 0.1 s later: no old ink gets a line by the row's height without it", async () => {
	const dir = here("../../node_modules/playwright-core/lib/vite/traceViewer/"), face = readFileSync(dir + readdirSync(dir).find((f) => f.endsWith(".ttf"))!), SIGNS = Array.from({ length: 60 }, () => "\uEA60").join(" ");
	const look = "@font-face{font-family:Late;src:url(https://fonts.test/late.ttf);unicode-range:U+EA60;size-adjust:300%} .cm-content{font-family:Late,Arial,sans-serif!important}";
	const is = await app(look, async (ask, page, said) => {
		let there = false, sent!: () => void;
		const asked = new Promise<void>((r) => { sent = r; });
		await page.route("https://fonts.test/late.ttf", async (route) => { sent(); await ask("rest", 100); there = true; await route.fulfill({ body: face, contentType: "font/ttf", headers: { "access-control-allow-origin": "*" } }); });
		const open = ask("open", noteOf({ 300: SIGNS }), inkFile(460, { 300: 45 }), { ...LEFT, rest: 5000 });
		await asked; await open;
		const lines = await ask<Lines>("lines");
		await ask("through", 400); await ask("counts", 300, 300);
		const [row, next] = [await ask<{ top: number }>("stands", 300), await ask<{ top: number }>("stands", 301)];
		return { there, high: next.top - row.top, above: held(lines, 1, 699), said };
	});
	console.log(`SUM the font | ${JSON.stringify(is)}`);
	expect([is.there, is.high], "premise: the font was asked for and came, and the row is three rows high in it").toEqual([true, 45]);
	expect(is.above).toEqual(all(is.above));
}, 120_000);

it("a second pane on the note, in which a section is closed that is open here: nothing is read, and no ink gets a line of it", async () => {
	const is = await app("", async (ask, _page, said) => {
		await ask("closes", [[300, 320], null]);
		await ask("open", noteOf(), inkFile(200), { ...LEFT, second: true });
		const lines = await ask<Lines>("lines");
		return { above: held(lines, 1, 299), below: held(lines, 300, ROWS), said };
	}, 1880);
	console.log(`SUM closed in the other pane | ${JSON.stringify(is)}`);
	expect([is.above.of > 5, is.below.of > 40], "premise: old ink on both sides").toEqual([true, true]);
	expect([is.above, is.below, is.said]).toEqual([none(is.above), none(is.below), []]);
}, 120_000);

it.each([["", 0], [", a letter typed under it before that", 730]])("a closed section in the pane: the ink below it waits, and gets its lines once the section is open, with nothing scrolled%s", async (_typed, typed) => {
	const is = await app("", async (ask, _page, said) => {
		await ask("closes", [[702, 712]]);
		await ask("open", noteOf(), inkFile(460), { ...LEFT, line: 695 });
		const shut = await ask<Lines>("lines");
		if (typed) { await ask("types", typed); await ask("rest", 1500); }
		await ask("unfolds", 0); await ask("rest", 1500);
		return { above: held(shut, 1, 701), below: held(shut, 702, ROWS), open: held(await ask<Lines>("lines"), 702, 730), said };
	});
	console.log(`SUM closed in the pane${_typed} | ${JSON.stringify(is)}`);
	expect([is.above.of > 20, is.open.of > 2], "premise: old ink on both sides").toEqual([true, true]);
	expect([is.above, is.below], "closed").toEqual([all(is.above), none(is.below)]);
	expect(is.open, "opened").toEqual(all(is.open));
}, 120_000);

it.each([["with no ink", 0, 0], ["with old ink in its first rows alone", 1, 0], ["with old ink far down, as control", 460, 1]] as const)("a note %s: how often the page is scrolled and measured at rest far down in it", async (_name, from, reads) => {
	const is = await app("", async (ask, _page, said) => {
		const file = JSON.parse(inkFile(from || ROWS)[place]!) as { strokes: { id: string }[] };
		if (from <= 1) file.strokes = file.strokes.slice(0, from * 5);
		await ask("open", noteOf(), from ? { [place]: JSON.stringify(file) } : {}, { how: "top", line: 1, canvas: false, rest: 1500 });
		return { ...await ask<{ scrolls: number; measures: number }>("counts", 700, 4500), strokes: file.strokes.length, said };
	});
	console.log(`SUM ${_name} | ${JSON.stringify(is)}`);
	expect([is.scrolls > 0, is.measures > 0, is.said.length], "scrolled, measured at once, and said so").toEqual([!!reads, !!reads, reads]);
}, 120_000);

const TABLE = ["| Name | Number |", "| --- | --- |", "| one | two |"], CALLOUT = ["> [!note] A title", "> Some words in it.", "> And some more."];
const put = (from: number, rows: string[], high: number, more: object = {}) => ({ from, to: from + rows.length - 1, rows, high, ...more });
type Put = ReturnType<typeof put>;
const textOf = (list: Put[]): Record<number, string> => Object.fromEntries(list.flatMap((b) => b.rows.map((r, i) => [b.from + i, r])));
const highOf = (list: Put[]): Record<number, number> => Object.fromEntries(list.flatMap((b) => b.rows.map((_, i) => [b.from + i, i ? 0 : b.high])));
const opened = (list: Put[], late = 0, rest = 4500) => app("", async (ask, _page, said) => {
	await ask("puts", list.map(({ from, to, high, ...b }) => ({ ...b, from, to, high })), late);
	const is = await ask<{ moved: number }>("open", noteOf(textOf(list)), inkFile(20, highOf(list)), { ...LEFT, rest }), lines = await ask<Lines>("lines");
	return { moved: is.moved, said, lines };
});

it("three tables of words and an open callout of words above the pane: the rows are read down to the pane", async () => {
	const { lines, ...is } = await opened([put(100, TABLE, 90), put(250, TABLE, 90), put(330, CALLOUT, 70), put(400, TABLE, 90)]), above = held(lines, 1, 699);
	console.log(`SUM tables of words | ${JSON.stringify({ ...is, above })}`);
	expect(above.of, "premise: old ink above, between and under them").toBeGreaterThan(60);
	expect([above, is.moved <= 0.5], "their lines, and the page stood still").toEqual([all(above), true]);
}, 120_000);

it("the same rows in a note whose file does not say how wide its text is: the page stands still and no old ink gets a line; a stroke of the pen gives the note its width, and all above have theirs", async () => {
	const list = [put(100, TABLE, 90), put(250, TABLE, 90), put(330, CALLOUT, 70), put(400, TABLE, 90)], is = await app("", async (ask, _page, said) => {
		await ask("puts", list.map(({ from, to, high }) => ({ from, to, high })));
		const { moved } = await ask<{ moved: number }>("open", noteOf(textOf(list)), inkFile(20, highOf(list), ROWS, false), LEFT), rested = held(await ask<Lines>("lines"), 1, 699);
		await ask("mark", "alone", ""); await ask("rest", 2500);
		return { moved, rested, written: held(await ask<Lines>("lines"), 1, 699), said };
	});
	console.log(`SUM tables of words, no width | ${JSON.stringify(is)}`);
	expect(is.rested.of, "premise: old ink above, between and under them").toBeGreaterThan(60);
	expect([is.rested, is.moved <= 0.5], "no line at rest, and the page stood still").toEqual([none(is.rested), true]);
	expect(is.written, "with the stroke").toEqual(all(is.written));
}, 120_000);

it.each([
	["a table with room that a theme leaves round it", put(250, TABLE, 90, { room: 16 }), 253],
	["a table with code in a cell", put(250, ["| Name | Number |", "| --- | --- |", "| `code` | two |"], 60, { first: 60, high: 90, after: 150 }), 250],
	["a callout with a link in it", put(250, ["> [!note] A title", "> [[Other note]]"], 40, { first: 40, high: 75, after: 150 }), 250],
	["a callout with a formula in it", put(250, ["> [!note] A title", "> Some words, $x^2$ and more."], 105, { first: 105, high: 137, after: 200 }), 250],
	["a callout with a check box in it", put(250, ["> [!note] A title", "> - [ ] to do"], 40, { first: 40, high: 75, after: 150 }), 250],
	["a callout that is shut", put(250, ["> [!note]- A title", "> Some words in it."], 30, { first: 30, high: 49.6, after: 120 }), 250],
])("%s far above, which is higher than the editor has it a moment later: no ink gets a line, above it or below", async (name, block, stop) => {
	const { lines, ...is } = await opened([block]), above = held(lines, 1, stop - 1), below = held(lines, stop, ROWS);
	console.log(`SUM ${name} | ${JSON.stringify({ ...is, above, below })}`);
	expect([above.of > 10, below.of > 40, is.moved <= 0.5], "premise: old ink on both sides; and the page stood still").toEqual([true, true, true]);
	expect([above, below]).toEqual([none(above), none(below)]);
}, 120_000);

const LINKED = ["| Name | Number |", "| --- | --- |", "| [[Other note\\|other]] and **bold** | #tag |"], LISTS = ["> [!note] A title", "> - one", "> - two"];
it.each([
	["a table of words", TABLE, 90],
	["a table with a link, bold words and a tag", LINKED, 132],
	["an open callout of words", CALLOUT, 72.63],
	["a callout with a list", LISTS, 100],
])("%s that stands there as plain rows until 2.8 s after the opening: no ink gets a line by their height, and all get theirs once it has its look", async (_name, rows, high) => {
	const list = [put(250, rows, high)], early = await opened(list, 60_000, 2900), { lines, ...is } = await opened(list, 2800, 5000), below = held(early.lines, 253, ROWS), after = held(lines, 1, 699);
	console.log(`SUM ${_name} that comes late | ${JSON.stringify({ ...is, before: early.said, below, after })}`);
	expect([below, after]).toEqual([none(below), all(after)]);
}, 120_000);

it.each([70, 250, 500, 900])("a callout right above the pane that stands as plain rows for %i ms while the rows are read: no ink gets a line by the height of these", async (ms) => {
	const list = [put(690, ["> [!note] A title", "> Some words in it."], 72.63)];
	const is = await app("", async (ask, _page, said) => {
		await ask("puts", list.map(({ from, to, high }) => ({ from, to, high }))); await ask("swaps", ms);
		await ask("open", noteOf(textOf(list)), inkFile(20, highOf(list)), { ...LEFT, rest: 5000 });
		return { above: held(await ask<Lines>("lines"), 1, 689), under: held(await ask<Lines>("lines"), 692, 740), said };
	});
	console.log(`SUM a callout drawn anew for ${ms} ms | ${JSON.stringify(is)}`);
	expect([is.above.of > 60, is.under.of > 4, is.said.length > 0], "premise: old ink above and under it, and the rows were read").toEqual([true, true, true]);
	expect([is.above, is.under]).toEqual([all(is.above), all(is.under)]);
}, 120_000);

it.each([
	["with the caret in it, whose look that is", 251],
	["with the caret elsewhere", 0],
])("a callout that stays plain rows, %s: no ink gets a line, above it or under it, for it is another height without", async (name, caret) => {
	const { lines, said } = await app("", async (ask, _page, said) => {
		await ask("carets", caret);
		await ask("open", noteOf(Object.fromEntries(CALLOUT.map((r, i) => [250 + i, r]))), inkFile(20), { ...LEFT, rest: 7000 });
		return { lines: await ask<Lines>("lines"), said };
	});
	const above = held(lines, 1, 249), under = held(lines, 253, 699);
	console.log(`SUM a callout of plain rows, ${name} | ${JSON.stringify({ above, under, said })}`);
	expect([above.of > 20, under.of > 40], "premise: old ink above and under it").toEqual([true, true]);
	expect([above, under]).toEqual([none(above), none(under)]);
}, 120_000);

it.each([
	["ten check boxes", 120, "HyperMD-task-line", 17, (n: number) => ["- [ ] ", "* [x] ", "1. [ ] "][n % 3]! + "to do"],
	["ten check boxes", 500, "HyperMD-task-line", 17, (n: number) => ["- [ ] ", "* [x] ", "1. [ ] "][n % 3]! + "to do"],
	["ten headings in quotes and lists", 500, "HyperMD-header", 21, (n: number) => ["> ## ", "- # ", "1. ### "][n % 3]! + "a heading"],
])("%s far above that get their look %i ms after they are drawn: no ink gets a line by the height they have without, and all get theirs", async (name, after, look, high, text) => {
	const rows = Array.from({ length: 10 }, (_, i) => 250 + i), lines = await app(`.cm-content>.cm-line.${look}:not(.tall-heading){line-height:${high}px}`, async (ask, _page, said) => {
		await ask("codes", 250, 259, after, look);
		await ask("open", noteOf(Object.fromEntries(rows.map((n) => [n, text(n)]))), inkFile(20, Object.fromEntries(rows.map((n) => [n, high]))), { ...LEFT, rest: 5500 });
		return { ...held(await ask<Lines>("lines"), 1, 699), said };
	});
	console.log(`SUM ${name}, look after ${after} ms | ${JSON.stringify(lines)}`);
	expect(lines.of, "premise: old ink above and under them").toBeGreaterThan(60);
	expect([lines.right, lines.wrong], "on their own rows' lines, and on others'").toEqual([lines.of, 0]);
}, 120_000);

it("ten groups of check boxes on the way, each of which gets its look 0.12 s after it is drawn: the rows are read down to the pane all the same", async () => {
	const groups = Array.from({ length: 10 }, (_, i) => 60 * (i + 1)), rows = groups.flatMap((n) => [n, n + 1, n + 2]), is = await app(".cm-content>.cm-line.HyperMD-task-line{line-height:17px}", async (ask, _page, said) => {
		for (const n of groups) await ask("codes", n, n + 2, 120, "HyperMD-task-line");
		await ask("open", noteOf(Object.fromEntries(rows.map((n) => [n, "- [ ] to do"]))), inkFile(20, Object.fromEntries(rows.map((n) => [n, 17]))), { ...LEFT, rest: 11_000 });
		return { ...held(await ask<Lines>("lines"), 1, 699), said };
	});
	console.log(`SUM ten groups | ${JSON.stringify(is)}`);
	expect(is.of, "premise: old ink between them").toBeGreaterThan(60);
	expect([is.right, is.wrong], "on their own rows' lines, and on others'").toEqual([is.of, 0]);
}, 120_000);

it.each([["a table", TABLE, 90], ["an open callout", CALLOUT, 72.63]])("%s far above that is plain rows again for 0.5 s at every visit: no ink gets a line, above it or below, and the reading comes to an end", async (name, rows, high) => {
	const list = [put(250, rows, high)], is = await app("", async (ask, _page, said, left) => {
		await ask("puts", list.map(({ from, to, high }) => ({ from, to, high })), 0, 500);
		await ask("open", noteOf(textOf(list)), inkFile(20, highOf(list)), { ...LEFT, rest: 9000 });
		const ends = left.length, lines = await ask<Lines>("lines"), { scrolls } = await ask<{ scrolls: number }>("counts", 760, 3000);
		return { above: held(lines, 1, 249), below: held(lines, 253, ROWS), ends, scrolls, said };
	});
	console.log(`SUM ${name}, plain at every visit | ${JSON.stringify(is)}`);
	expect([is.above, is.below, is.said]).toEqual([none(is.above), none(is.below), []]);
	expect([is.ends, is.scrolls], "how often it came to its end in 9 s, and how often the page was scrolled after that, at rest a little further down").toEqual([1, 0]);
}, 120_000);

it("a check box that never gets its look, as in a comment, far above and once more in the pane: no ink gets a line", async () => {
	const is = await app("", async (ask, _page, said) => {
		await ask("open", noteOf({ 250: "- [ ] to do", 705: "- [ ] to do" }), inkFile(20), { ...LEFT, rest: 18_000 });
		const lines = await ask<Lines>("lines");
		return { above: held(lines, 1, 249), below: held(lines, 251, ROWS), said };
	});
	console.log(`SUM a check box that gets no look | ${JSON.stringify(is)}`);
	expect([is.above, is.below]).toEqual([none(is.above), none(is.below)]);
}, 120_000);

it("forty rows of code far above, the lower half without its look 0.28 s longer than the upper: no ink gets a line by the height they have without, and all get theirs", async () => {
	const rows = Array.from({ length: 40 }, (_, i) => 250 + i), text = Object.fromEntries(rows.map((n) => [n, n === 250 ? "```js" : n === 289 ? "```" : "let one = 1;"])), high = Object.fromEntries(rows.map((n) => [n, 13]));
	const is = await app(".cm-content>.cm-line.HyperMD-codeblock{line-height:13px}", async (ask, _page, said) => {
		await ask("codes", 250, 289, 60, "HyperMD-codeblock", [270, 280]);
		await ask("open", noteOf(text), inkFile(20, high), { ...LEFT, rest: 5500 });
		return { ...held(await ask<Lines>("lines"), 1, 699), said };
	});
	console.log(`SUM half dressed code | ${JSON.stringify(is)}`);
	expect(is.of, "premise: old ink above and under it").toBeGreaterThan(60);
	expect([is.right, is.wrong], "on their own rows' lines, and on others'").toEqual([is.of, 0]);
}, 120_000);

it.each([120, 500])("a block of Python far above whose rows look like headings, a check box, a quote and a table, and get their look %i ms after they are drawn: the rows are read past it, and a new stroke stays beside old ink", async (after) => {
	const rows = ["```python", ...Array.from({ length: 10 }, (_, i) => `# step ${i + 1}`), "- [ ] x", "> x", "| a | b |", "| --- | --- |", "```"], numbers = rows.map((_, i) => 250 + i), high = Object.fromEntries(numbers.map((n) => [n, 13]));
	const is = await app(".cm-content>.cm-line.HyperMD-codeblock{line-height:13px}", async (ask, _page, said) => {
		await ask("codes", 250, numbers.at(-1), after, "HyperMD-codeblock", [numbers.at(-1), 20]);
		await ask("open", noteOf(Object.fromEntries(rows.map((r, i) => [250 + i, r]))), inkFile(20, high), { ...LEFT, rest: 5500 });
		const lines = await ask<Lines>("lines"), beside = "old-708", under = await ask<number | null>("brings", beside), pen = await ask<{ id: string }>("mark", "beside", beside), apart = async () => (await ask<number[]>("apart", beside, [pen.id]))[0];
		const px = [await apart()];
		await ask("through", 400); px.push(await apart());
		return { ...held(lines, 1, 699), under, pen: !!pen.id, px, said };
	});
	console.log(`SUM a block of Python, look after ${after} ms | ${JSON.stringify(is)}`);
	expect([is.of > 60, is.pen], "premise: old ink above and under it, and the pen wrote").toEqual([true, true]);
	expect([is.right, is.wrong], "on their own rows' lines, and on others'").toEqual([is.of, 0]);
	expect(is.px[1], "how far the new stroke is under the old one, px, the note gone through").toBe(is.px[0]);
}, 120_000);

it("a block of code far above that gets its look 0.12 s after it is drawn: no ink below it gets a line by the height it has without", async () => {
	const rows = ["```js", "let one = 1;", "```"], high = { 250: 13, 251: 13, 252: 13 };
	const is = await app(".cm-content>.cm-line.HyperMD-codeblock{line-height:13px}", async (ask, _page, said) => {
		await ask("codes", 250, 252, 120);
		await ask("open", noteOf(Object.fromEntries(rows.map((r, i) => [250 + i, r]))), inkFile(20, high), { ...LEFT, rest: 5000 });
		return { below: held(await ask<Lines>("lines"), 253, ROWS), said };
	});
	console.log(`SUM code that gets its look late | ${JSON.stringify(is)}`);
	expect(is.below.of, "premise: old ink below it").toBeGreaterThan(40);
	expect(is.below).toEqual(none(is.below));
}, 120_000);

const LINK = `Row 250 of the note, and [[${"A folder with a long name/".repeat(9)}Other note|another]] one.`;
it("a row of two on the screen with the caret in it, whose link shows its address so: no ink gets a line, and all get theirs once the caret has left it", async () => {
	const is = await app("", async (ask, _page, said) => {
		await ask("links", 0); await ask("carets", 250);
		await ask("open", noteOf({ 250: LINK }), inkFile(20, { 250: 15 }), LEFT);
		const lines = await ask<Lines>("lines");
		await ask("clicks", 700); await ask("rest", 2500);
		return { above: held(lines, 1, 249), under: held(lines, 251, ROWS), left: held(await ask<Lines>("lines"), 1, 699), said };
	});
	console.log(`SUM the caret in a long link | ${JSON.stringify(is)}`);
	expect([is.above, is.under, is.left]).toEqual([none(is.above), none(is.under), all(is.left)]);
}, 120_000);

const linksAbove = async (after: number, stays: boolean, link: string | ((n: number) => string) = LINK, arrow = 0) => {
	const is = await app("", async (ask, _page, said, left) => {
		await ask("links", after, stays, arrow);
		const is = await ask<{ moved: number; writes: number }>("open", noteOf(Object.fromEntries(Array.from({ length: 30 }, (_, i) => [200 + 2 * i, typeof link === "string" ? link.replace("250", `${200 + 2 * i}`) : link(200 + 2 * i)]))), inkFile(20), { ...LEFT, rest: 7000 });
		return { moved: is.moved, writes: is.writes, above: held(await ask<Lines>("lines"), 1, 690), said, left };
	});
	console.log(`SUM thirty links, ${after} ms, ${stays ? "for good" : "each time anew"} | ${JSON.stringify(is)}`);
	expect([is.above.of > 60, is.moved <= 0.5, is.writes], "old ink above; the page stood still, and nothing was saved").toEqual([true, true, 0]);
	return is;
};
it.each([["at once", 0], ["a frame after the row was drawn", 16], ["300 ms after it", 300]])("thirty rows with a link above old ink, each of two rows on the screen until the link hides its address, %s: the rows are read as high as they are without it", async (_when, after) => {
	const is = await linksAbove(after, true);
	expect(is.above, "each its own line").toEqual(all(is.above));
}, 120_000);
it("thirty rows with a link to the web above old ink, whose address of two rows on the screen gives way to a small arrow 300 ms after the row was drawn: the rows are read as high as they are with the arrow", async () => {
	const is = await linksAbove(300, true, `Row 250 of the note, and [another](https://example.org/${"a-long-name/".repeat(16)}end) one.`, 16);
	expect(is.above, "each its own line").toEqual(all(is.above));
}, 120_000);
it.each([["", 0], [", and a small arrow stands in its place", 16]])("forty rows of words with links whose address is hidden%s, a letter more before them in each, so that one comes to begin and one to end a row of the screen: the rows are read down to the pane", async (_what, arrow) => {
	const rows = Array.from({ length: 40 }, (_, i) => 200 + 2 * i), is = await app("", async (ask, _page, said, left) => {
		await ask("links", 0, true, arrow);
		await ask("open", noteOf(Object.fromEntries(rows.map((n, i) => [n, `Row ${n} ${"a".repeat(i + 1)} ${"word [[A note|other]] and [words](folder/note.md) too ".repeat(8)}${"b".repeat(40 - i)}`]))), inkFile(20, Object.fromEntries(rows.map((n) => [n, 30]))), { ...LEFT, rest: 7000 });
		return { above: held(await ask<Lines>("lines"), 1, 690), said, left };
	});
	console.log(`SUM forty rows of links, arrow ${arrow} px | ${JSON.stringify(is)}`);
	expect(is.above.of, "premise: old ink above").toBeGreaterThan(50);
	expect([is.above, is.left], "each its own line, and never left unread").toEqual([all(is.above), []]);
}, 120_000);
it("thirty rows of bold words above old ink that just fill a row of the screen, and two while the words show their signs, gone 130 ms after the row was drawn: the rows are read as high as they are without them", async () => {
	const across = await app("", async (ask) => { await ask("open", noteOf(), {}, { how: "top", line: 1, canvas: false, rest: 100 }); return ask<number>("across"); });
	const fills = (n: number): string => { const begins = `Row ${n} `; return `${begins}${"some more words ".repeat(30).slice(0, across - begins.length - 5)} **bold**`; }, is = await linksAbove(130, true, fills);
	expect(is.above, "each its own line").toEqual(all(is.above));
}, 120_000);
it("thirty-two rows of two on the screen with signs in them that stay for good, a lone one, in a name, in an address, after a \\ and a list's: the rows are read as high as they are", async () => {
	const signs = ["has 2 ** 3 in it", "names snake_case_names and a__b__c", "has a lone * or _ in it", "has \\*these\\* as typed", "goes to https://example.org/a_b_/_c_", "has 5*2 and 6*3 in it", "has ** two ** of them apart"];
	const rows = Array.from({ length: 32 }, (_, i) => 200 + 2 * i), begins = (n: number, i: number) => (i % 8 === 7 ? `* Row ${n} in a list` : `Row ${n} ${signs[i % 8]}`), is = await app("", async (ask, _page, _said, left) => {
		await ask("links", 0);
		await ask("open", noteOf(Object.fromEntries(rows.map((n, i) => [n, `${begins(n, i)}, ${"and some more words ".repeat(11)}`]))), inkFile(20, Object.fromEntries(rows.map((n) => [n, 30]))), { ...LEFT, rest: 7000 });
		return { above: held(await ask<Lines>("lines"), 1, 690), left };
	});
	console.log(`SUM signs that stay | ${JSON.stringify(is)}`);
	expect([is.above, is.left], "each its own line, and never left unread").toEqual([all(is.above), []]);
}, 120_000);
it.each([["never", -1], ["300 ms after the row was drawn, each time anew", 300]])("thirty such rows whose link hides its address %s: no ink gets a line, and the reading ends at the first of them", async (_when, after) => {
	const is = await linksAbove(after, false);
	expect([is.above, is.said, is.left.at(-1)], "no line; not read; and why").toEqual([none(is.above), [], expect.stringMatching(/line 200, it gets no look$/)]);
}, 120_000);

it.each<[string, number, number]>([
	["the note's first line, the caret in a plain row above the pane", 1, 250], ["the first line under the note's properties, the caret at the note's start, as an app opens it", 4, 0], ["the first line under the note's properties, the caret in a plain row above the pane", 4, 250],
])("a heading of one row in %s: the rows are read down to the pane, in four pieces", async (name, row, caret) => {
	const is = await app("", async (ask, _page, said) => {
		if (caret) await ask("carets", caret);
		if (row > 1) await ask("puts", [{ from: 1, to: 3, high: 0 }]);
		await ask("parts", 3);
		await ask("open", noteOf(row > 1 ? { 1: "---", 2: "tags: one", 3: "---", 4: "## The note" } : { 1: "## The note" }), inkFile(20, row > 1 ? { 1: 0, 2: 0, 3: 0, 4: 40 } : { 1: 40 }), LEFT);
		return { ...held(await ask<Lines>("lines"), 1, 699), said };
	});
	console.log(`SUM a heading in ${name} | ${JSON.stringify(is)}`);
	expect([is.of > 60, is.said.length, is.said[0]?.includes("pieces: 4")], "premise: old ink above; read once, in four pieces").toEqual([true, 1, true]);
	expect([is.right, is.wrong]).toEqual([is.of, 0]);
}, 120_000);

const LINES: Record<number, string> = { 249: "", 250: "***", 251: "---", 400: "- - -", 697: "", 698: "---" }, DIVIDERS = [250, 251, 400, 698], DRAWN = { high: 9, guess: 13, as: "hr cm-line", signs: true }, LOW = Object.fromEntries(DIVIDERS.map((n) => [n, 9]));
it.each([["from the start on", 0], ["2.8 s after the opening, and as their signs until then", 2800]])("four dividers above, one of stars right over another one and the last right above the pane, each a line the app draws in the place of its row, lower than words and guessed 4 px too high, %s: the rows are read past them", async (when, late) => {
	const is = await app("", async (ask, _page, said, left) => {
		await ask("puts", DIVIDERS.map((n) => ({ from: n, to: n, ...DRAWN })), late);
		await ask("open", noteOf(LINES), inkFile(20, LOW), LEFT);
		return { ...held(await ask<Lines>("lines"), 1, 697), sums: await ask<[number, number]>("sums", 699), said, left };
	});
	console.log(`SUM four dividers ${when} | ${JSON.stringify(is)}`);
	expect(is.of, "premise: old ink above").toBeGreaterThan(60);
	expect([is.right, is.wrong], "on their own rows' lines, and on others'").toEqual([is.of, 0]);
	expect(is.sums.map((h) => Math.abs(h - topOf(699, LOW)) <= 0.5), "the row under the last one at its place, by the plugin's own sum and by the editor's list").toEqual([true, true]);
}, 120_000);

it("a divider far above that stands as its signs for a moment each time it is drawn: no ink gets another row's line, and the reading comes to an end", async () => {
	const is = await app("", async (ask, _page, said, left) => {
		await ask("puts", [{ from: 250, to: 250, ...DRAWN }], 0, 20);
		await ask("open", noteOf({ 249: "", 250: "---" }), inkFile(20, { 250: 9 }), { ...LEFT, rest: 13_000 });
		const lines = await ask<Lines>("lines"), { scrolls } = await ask<{ scrolls: number }>("counts", 700, 2000);
		return { above: held(lines, 1, 249), under: held(lines, 251, ROWS), scrolls, said, left };
	});
	console.log(`SUM a divider as its signs at each drawing | ${JSON.stringify(is)}`);
	expect([is.above.of > 20, is.under.of > 60], "premise: old ink above it and under it").toEqual([true, true]);
	expect([is.above.wrong, is.under.wrong, is.scrolls]).toEqual([0, 0, 0]);
}, 120_000);

it("the note's properties shown as the rows they are, the caret at the note's start, in the signs they begin with: the rows are read", async () => {
	const is = await app("", async (ask, _page, said) => {
		await ask("open", noteOf({ 1: "---", 2: "tags: one", 3: "---" }), inkFile(20), LEFT);
		return { ...held(await ask<Lines>("lines"), 1, 699), said };
	});
	console.log(`SUM the properties as rows | ${JSON.stringify(is)}`);
	expect(is.of, "premise: old ink above").toBeGreaterThan(60);
	expect([is.right, is.wrong]).toEqual([is.of, 0]);
}, 120_000);

it("the pane made 4 px wider right after the opening, less than a letter: the rows are read, and all ink gets its line", async () => {
	const is = await app("", async (ask, _page, said) => {
		await ask("open", noteOf(), inkFile(20), { ...LEFT, rest: 0 });
		await ask("widens", 904); await ask("rest", 5000);
		return { ...held(await ask<Lines>("lines"), 1, 699), said };
	});
	console.log(`SUM wider by less than a letter | ${JSON.stringify(is)}`);
	expect(is.of, "premise: old ink above").toBeGreaterThan(60);
	expect([is.right, is.wrong]).toEqual([is.of, 0]);
}, 120_000);

it("a divider right under a block of code far above, 12 px lower than words, as its signs until 2.8 s after the opening: the rows are read past it", async () => {
	const is = await app("", async (ask, _page, said) => {
		await ask("puts", [{ from: 303, to: 303, ...DRAWN, high: 3 }], 2800); await ask("codes", 300, 302, 60, "HyperMD-codeblock", [302, 20]);
		await ask("open", noteOf({ 300: "```", 301: "one", 302: "```", 303: "---" }), inkFile(20, { 300: 15, 301: 15, 302: 15, 303: 3 }), LEFT);
		return { ...held(await ask<Lines>("lines"), 1, 699), said };
	});
	console.log(`SUM a divider under code | ${JSON.stringify(is)}`);
	expect(is.of, "premise: old ink above").toBeGreaterThan(60);
	expect([is.right, is.wrong]).toEqual([is.of, 0]);
}, 120_000);

it("the caret in a divider far above, which shows its signs so: no ink gets a line, and all get theirs once the caret is in a row of words", async () => {
	const is = await app("", async (ask, _page, said) => {
		await ask("carets", 250);
		await ask("puts", [250, 400].map((n) => ({ from: n, to: n, ...DRAWN })));
		await ask("open", noteOf({ 249: "", 250: "---", 399: "", 400: "---" }), inkFile(20, { 250: 9, 400: 9 }), LEFT);
		const before = held(await ask<Lines>("lines"), 1, ROWS), early = [...said];
		await ask("clicks", 700); await ask("rest", 2500);
		return { before, early, left: held(await ask<Lines>("lines"), 1, 699), said };
	});
	console.log(`SUM the caret in a divider | ${JSON.stringify(is)}`);
	expect(is.left.of, "premise: old ink above").toBeGreaterThan(60);
	expect([is.before, is.early, is.left]).toEqual([none(is.before), [], all(is.left)]);
}, 120_000);

it("the caret in a heading far above, which stands as low as a plain row out there: no ink gets a line, and all get theirs once the caret is in a row of words", async () => {
	const is = await app("", async (ask, _page, said) => {
		await ask("carets", 45);
		await ask("open", noteOf(), inkFile(60), LEFT);
		const before = held(await ask<Lines>("lines"), 1, ROWS), early = [...said];
		await ask("clicks", 700); await ask("rest", 2500);
		return { before, early, left: held(await ask<Lines>("lines"), 1, 699), said };
	});
	console.log(`SUM the caret in a heading | ${JSON.stringify(is)}`);
	expect(is.left.of, "premise: old ink above").toBeGreaterThan(60);
	expect([is.before, is.early, is.left]).toEqual([none(is.before), [], all(is.left)]);
}, 120_000);

it("the caret in a heading far above, in a note whose file does not say how wide its text is: no ink gets a line, not even once the caret has left it; a stroke of the pen gives the note its width, and all above have theirs", async () => {
	const is = await app("", async (ask, _page, said) => {
		await ask("carets", 45);
		await ask("open", noteOf(), inkFile(60, {}, ROWS, false), LEFT);
		const before = held(await ask<Lines>("lines"), 1, ROWS);
		await ask("clicks", 700); await ask("rest", 2500);
		const left = held(await ask<Lines>("lines"), 1, ROWS);
		await ask("mark", "alone", ""); await ask("rest", 2500);
		return { before, left, written: held(await ask<Lines>("lines"), 1, 699), said };
	});
	console.log(`SUM the caret in a heading, no width | ${JSON.stringify(is)}`);
	expect(is.written.of, "premise: old ink above").toBeGreaterThan(60);
	expect([is.before, is.left], "with the caret in it, and after").toEqual([none(is.before), none(is.left)]);
	expect(is.written, "with the stroke").toEqual(all(is.written));
}, 120_000);

it.each([6, 15, 25, 0.4])("a plain row far above that the editor has %f px higher after the piece that read it: by half a px and more the rows are not taken as they were read, and are read anew", async (by) => {
	const is = await app("", async (ask, _page, said) => {
		await ask("gains", by);
		await ask("open", noteOf(), inkFile(200), LEFT);
		return { ...held(await ask<Lines>("lines"), 1, 699), sums: await ask<[number, number]>("sums", 690), said };
	});
	console.log(`SUM a row ${by} px higher | ${JSON.stringify(is)}`);
	expect([is.of > 50, is.said.length], "premise: old ink above, and the rows were taken once").toEqual([true, 1]);
	expect(is.said[0], "in the first reading, of two pieces, or in one after it").toContain(by < 0.5 ? "pieces: 2" : "pieces: 1");
	expect([is.right, is.wrong], "on their own rows' lines, and on others'").toEqual([is.of, 0]);
	expect(is.sums.map((h) => Math.abs(h - topOf(690, {})) <= 0.5), "a row in the pane at its place, by the plugin's own sum and by the editor's list").toEqual([true, true]);
}, 120_000);

it("the headings read plain at the top as the note was opened, and a table far above with room round it, which ends the reading: no ink gets another line than by hand, and nothing more is read at rest further down", async () => {
	const list = [put(250, TABLE, 90, { room: 16 })], is = await app("", async (ask, _page, said, left) => {
		await ask("puts", list.map(({ from, to, high, room }: Put & { room?: number }) => ({ from, to, high, room })));
		await ask("open", noteOf(textOf(list)), inkFile(20, highOf(list)), { how: "top", line: 1, canvas: false, lookAfter: 3200, rest: 300 });
		const top = await ask<number>("drawnTo");
		await ask("goes", 700); await ask("rest", 5000);
		const lines = await ask<Lines>("lines"), { scrolls } = await ask<{ scrolls: number }>("counts", 760, 2500);
		return { top, first: Object.entries(lines).map(([id, line]) => [+id.slice(4), line] as const).filter(([n]) => n <= top), rest: held(lines, top + 1, ROWS), scrolls, said, left: left.length };
	});
	console.log(`SUM headings read plain, and a stop far above | ${JSON.stringify(is)}`);
	expect([is.rest, is.said]).toEqual([none(is.rest), []]);
	expect.soft(is.first.filter(([n, line]) => line !== null && line !== n && [7.5, 2.5].every((down) => line !== Math.floor((topOf(n, {}) + down) / 15) + 1)), "a line that is neither the ink's own nor the one by the rows as they were drawn").toEqual([]);
	expect.soft([is.left, is.scrolls], "how often the reading came to its end, and how often the page was scrolled at rest further down").toEqual([1, 0]);
}, 120_000);

it("a table and a callout read as plain rows at the top as the note was opened, and then so little further down that its rows join those: old ink gets the line of the row it was written on, or none", async () => {
	const list = [put(20, TABLE, 90), put(40, CALLOUT, 72.63)], is = await app("", async (ask, _page, said) => {
		await ask("puts", list.map(({ from, to, high }) => ({ from, to, high })), 3200);
		await ask("open", noteOf(textOf(list)), inkFile(125, highOf(list)), { how: "top", line: 1, canvas: false, rest: 300 });
		await ask("goes", 130); await ask("rest", 5500);
		await ask("goes", 695); await ask("rest", 2500);
		return { ...held(await ask<Lines>("lines"), 1, 699), record: await ask<number[]>("record", 20), said };
	});
	console.log(`SUM a table and a callout read plain, joined | ${JSON.stringify(is)}`);
	expect(is.of, "premise: old ink above").toBeGreaterThan(50);
	expect([is.right, is.wrong]).toEqual([is.of, 0]);
}, 120_000);

const SEVEN = ["```js", "let one = 1;", "let two = 2;", "let three = 3;", "let four = 4;", "let five = 5;", "```"], BOXES = ["- [ ] one", "- [x] two", "- [ ] three"];
it.each<[string, Record<number, string>, [number, number], string, number]>([
	["seven rows of code", Object.fromEntries(SEVEN.map((r, i) => [10 + i, r])), [10, 16], "HyperMD-codeblock", 13],
	["three check boxes", Object.fromEntries(BOXES.map((r, i) => [10 + i, r])), [10, 12], "HyperMD-task-line", 20],
	["a heading in a quote", { 10: "> ## Words" }, [10, 10], "HyperMD-header", 24],
	["a heading with signs under it in the note's first row", { 1: "A title", 2: "===" }, [1, 1], "HyperMD-header", 24],
])("%s read as plain rows at the top as the note was opened, and then so little further down that its rows join those: old ink far down gets the line of the row it was written on", async (name, rows, [from, to], look, px) => {
	const high = Object.fromEntries(Array.from({ length: to - from + 1 }, (_, i) => [from + i, px]));
	const is = await app(".cm-content>.HyperMD-codeblock{line-height:13px}.cm-content>.HyperMD-task-line{line-height:20px}.cm-content>.HyperMD-header:not(.tall-heading){line-height:24px}", async (ask, _page, said) => {
		await ask("codes", from, to, 3200, look, [to, 20]);
		await ask("open", noteOf(rows), inkFile(300, high), { how: "top", line: 1, canvas: false, rest: 300 });
		await ask("goes", 130); await ask("rest", 5500);
		await ask("goes", 695); await ask("rest", 2500);
		return { ...held(await ask<Lines>("lines"), 1, 699), record: await ask<number[]>("record", from), said };
	});
	console.log(`SUM ${name} read plain | ${JSON.stringify(is)}`);
	expect(is.of, "premise: old ink above").toBeGreaterThan(30);
	expect([is.right, is.wrong]).toEqual([is.of, 0]);
}, 120_000);

it("a picture not in yet at the top as the note was opened, lower there than a row of words, and then so little further down that its rows join those: no old ink far down gets a line by that height", async () => {
	const is = await app("", async (ask, _page, said) => {
		await ask("open", noteOf({ 10: PICTURE }), inkFile(300, { 10: 200 }), { how: "top", line: 1, canvas: false, late: 3200, rest: 300 });
		await ask("goes", 130); await ask("rest", 5500);
		await ask("goes", 695); await ask("rest", 2500);
		return { ...held(await ask<Lines>("lines"), 1, 699), record: await ask<number[]>("record", 10), said };
	});
	console.log(`SUM a picture read before it was in | ${JSON.stringify(is)}`);
	expect(is.of, "premise: old ink above").toBeGreaterThan(30);
	expect(is.wrong, "on another row's line").toBe(0);
}, 120_000);

it.each<[string, string, number, number]>([
	["an embedded note, 150 px high", "![[Another note]]", 150, 15],
	["a formula, 60 px high", "$$a + b = c$$", 60, 15],
	["a long link that shows its address in a second row until then", `[Some words](https://example.com/${"a-long-address-".repeat(17)})`, 15, 30],
])("%s, has its height 0.6 s after it is drawn, and a hand from the note's top is far past it by then; after a rest a link far down: no ink there gets a line by the height it was passed with", async (name, text, px, as) => {
	const is = await app(".cm-content>.in-one-row{white-space:nowrap!important;overflow:hidden}", async (ask, _page, said, left) => {
		if (as > px) await ask("codes", 200, 200, 600, "in-one-row"); else await ask("puts", [{ from: 200, to: 200, high: px, first: as, after: 600 }]);
		await ask("open", noteOf({ 200: text }), inkFile(20, { 200: px }), { how: "top", line: 1, canvas: false, rest: 1000 });
		await ask("hand", 300, 900);
		const [past] = await ask<number[]>("record", 200);
		await ask("rest", 3000);
		const to = await ask<number>("drawnTo"), then = said.length;
		await ask("goes", 700); await ask("rest", 3500);
		const lines = await ask<Lines>("lines");
		return { past, to, near: held(lines, 1, to + 9), far: held(lines, to + 10, 760), then, said, left };
	});
	console.log(`SUM passed before it had its height, ${name} | ${JSON.stringify(is)}`);
	expect([is.past, is.then, is.far.of > 40], "premise: passed as high as that, nothing read by the rest, and old ink further down").toEqual([as, 0, true]);
	expect(is.far.wrong, "on another row's line").toBe(0);
}, 120_000);

it("the rows read, then out to 50 percent and by hand past a table that stands as its rows meanwhile, back down, to 100 percent, and a link further down: no old ink gets another row's line", async () => {
	const list = [put(500, TABLE, 120, { guess: 45 })], is = await app("", async (ask, _page, said, left) => {
		await ask("puts", list.map(({ from, to, high }) => ({ from, to, high, guess: 45 })));
		await ask("open", noteOf(textOf(list)), inkFile(20, highOf(list)), { ...LEFT, line: 620, canvas: true });
		const read = held(await ask<Lines>("lines"), 1, 619);
		await ask("zoom", 0.5, 1500);
		await ask("bares", true); await ask("hand", 440, 300); await ask("rest", 600); await ask("hand", 620, 300); await ask("bares", false);
		await ask("zoom", 1, 1500);
		await ask("goes", 850); await ask("rest", 3500);
		return { read, all: held(await ask<Lines>("lines"), 1, ROWS), said, left };
	});
	console.log(`SUM past a table at 50 percent | ${JSON.stringify(is)}`);
	expect(is.read, "premise: read first").toEqual(all(is.read));
	expect(is.all.wrong, "on another row's line").toBe(0);
}, 120_000);

const QUOTED_LOOK = ".cm-content>.HyperMD-header:not(.tall-heading){line-height:24px}";
it.each<[string, number, number, number, string, number, number, number]>([
	["an embedded note a little under the pane that gets its height 4.5 s after it is drawn", 300, 605, 655, "![[Another note]]", 150, 15, 30],
	["an embedded note further down than is drawn, gone past before it had its height", 150, 400, 760, "![[Another note]]", 150, 15, 17],
	["a long link further down than is drawn, gone past as its address stood there in a second row", 150, 400, 760, LINK, 15, 30, 18],
])("gone through by hand at 25 percent, back at 100 and a rest, with a heading in a quote above the pane that was gone past without its look, and %s: no more ink under it gets a line by the height it has before than with nothing read", async (name, row, to, at, text, px, as, most) => {
	const is = await app(QUOTED_LOOK, async (ask, _page, said, left) => {
		await ask("codes", row, row, 1500, "HyperMD-header", [row, 20]);
		if (as > px) await ask("links", 1500, false); else await ask("puts", [{ from: at, to: at, high: px, first: as, after: 4500 }]);
		await ask("open", noteOf({ [row]: "> ## Words", [at]: text }), inkFile(20, { [row]: 24, [at]: px }), { how: "top", line: 1, canvas: true, rest: 1000 });
		await ask("zoom", 0.25, 0); await ask("hand", 890, 900); await ask("goes", to);
		const past = [(await ask<number[]>("record", row))[0]! * 4, (await ask<number[]>("record", at))[0]! * 4], then = said.length;
		await ask("zoom", 1, 0); await ask("goes", to); await ask("rest", 3700);
		const drawn = await ask<number>("drawnTo"), early = await ask<Lines>("lines"), read = said.slice(then);
		await ask("rest", 4200);
		const late = await ask<Lines>("lines"), parts = (lines: Lines) => ({ above: held(lines, 1, at - 1), under: held(lines, at + 1, ROWS) });
		await ask("hand", 1, 240); await ask("rest", 800); await ask("hand", at - 20, 240); await ask("rest", 5000); await ask("hand", 850, 240); await ask("rest", 1500);
		return { past, drawn, early: parts(early), late: parts(late), hand: parts(await ask<Lines>("lines")), read, said: said.length, left };
	});
	console.log(`SUM gone through at 25 percent, ${name} | ${JSON.stringify(is)}`);
	expect([is.past, is.drawn > at, is.early.under.of > 10], "premise: gone past so high, where it stands, and old ink under it").toEqual([[15, as], to > 600, true]);
	expect(Math.max(is.early.under.wrong, is.late.under.wrong), "on another row's line under it, 3.7 s after the rest began and 4.2 s later").toBeLessThanOrEqual(most);
	expect([is.early.above.wrong, is.late.above.wrong], "above it").toEqual([0, 0]);
}, 120_000);

it("gone through by hand at 25 percent past a heading in a quote that has its look 1.5 s after it is drawn, back at 100 further down and a rest, and then slowly up past it: the ink between has its own lines", async () => {
	const is = await app(QUOTED_LOOK, async (ask, _page, said, left) => {
		await ask("codes", 300, 300, 1500, "HyperMD-header", [300, 20]);
		await ask("open", noteOf({ 300: "> ## Words" }), inkFile(20, { 300: 24 }), { how: "top", line: 1, canvas: true, rest: 1000 });
		await ask("zoom", 0.25, 0); await ask("hand", 890, 900); await ask("goes", 605);
		const past = (await ask<number[]>("record", 300))[0]! * 4, then = said.length;
		await ask("zoom", 1, 0); await ask("goes", 605); await ask("rest", 5500);
		const parts = (lines: Lines) => ({ above: held(lines, 1, 299), between: held(lines, 301, 604), below: held(lines, 605, ROWS) }), rest = parts(await ask<Lines>("lines")), read = said.slice(then);
		await ask("hand", 250, 60); await ask("rest", 2500);
		return { past, rest, up: parts(await ask<Lines>("lines")), read, said: said.length, left };
	});
	console.log(`SUM gone through at 25 percent, and slowly up past a heading | ${JSON.stringify(is)}`);
	expect([is.past, is.rest.between.of > 20], "premise: gone past without its look, and old ink under it").toEqual([15, true]);
	expect([is.rest, is.up].map(({ above, between, below }) => above.wrong + between.wrong + below.wrong), "on another row's line, at the rest and once the hand has gone up").toEqual([0, 0]);
	expect(is.up.between.right, "on their own rows' lines between").toBeGreaterThan(0);
}, 120_000);

it("a hand goes down a plain note from its top with rests: nothing is read and the page is not scrolled; then a link far down, and the pen comes as the rows are read: the page and the ink stand still, the reading waits, and the stroke stays on its row", async () => {
	const is = await app("", async (ask, _page, said) => {
		await ask("open", noteOf(), inkFile(20), { how: "top", line: 1, canvas: false, rest: 1000 });
		const rests: number[] = [];
		for (const to of [120, 240, 360]) { await ask("hand", to, 60); rests.push((await ask<{ scrolls: number }>("counts", to, 1500)).scrolls); }
		const then = said.length;
		await ask("parts", 40);
		const pen = await ask<{ id: string; row: number | null; down: number; steps: number; under: number; pictures: number; moved: number; ink: number }>("meets", 760);
		const line = await ask<number | null>("tied", pen.id);
		await ask("rest", 5000);
		return { rests, then, pen, line, later: await ask<number | null>("tied", pen.id), over: await ask<number | null>("brings", pen.id), all: held(await ask<Lines>("lines"), 1, 759), said };
	});
	console.log(`SUM down by hand, a link, and the pen in the reading | ${JSON.stringify(is)}`);
	expect([is.rests, is.then], "scrolls at each rest, and readings").toEqual([[0, 0, 0], 0]);
	expect([is.pen.id !== "", is.pen.steps > 2, is.pen.pictures > 5], "premise: the pen wrote as the rows were read").toEqual([true, true, true]);
	expect([is.pen.moved, is.pen.ink, is.pen.under], "how far the pane's first row and an old stroke went in any painted picture, and steps of the reading under the pen").toEqual([0, 0, 0]);
	expect([is.line, is.later, is.over], "the stroke's line, the same later, and the row it is over then").toEqual([is.pen.row, is.pen.row, is.pen.row]);
	expect(is.all, "old ink, once the pen has gone").toEqual(all(is.all));
}, 120_000);

it("a letter typed in the second row of a callout far above, which stands as plain rows from then on, and then a link far down: no ink under the callout gets a line by the height of those rows, and all get theirs once the caret has left it", async () => {
	const list = [put(250, CALLOUT, 72.63)], is = await app("", async (ask, _page, said) => {
		await ask("puts", list.map(({ from, to, high }) => ({ from, to, high })));
		await ask("open", noteOf(textOf(list)), inkFile(300, highOf(list)), { how: "top", line: 1, canvas: false, rest: 300 });
		await ask("through", 400, 245);
		const hand = held(await ask<Lines>("lines"), 300, 699);
		await ask("bares", true); await ask("types", 251); await ask("rest", 600);
		await ask("goes", 700); await ask("rest", 4500);
		const lines = await ask<Lines>("lines");
		await ask("clicks", 705); await ask("bares", false); await ask("rest", 3500);
		return { hand, caret: held(lines, 300, 699), left: held(await ask<Lines>("lines"), 300, 699), said };
	});
	console.log(`SUM a letter in a callout | ${JSON.stringify(is)}`);
	expect([is.caret.of > 40, is.hand.wrong], "premise: old ink under it, and what the hand went past has its own line").toEqual([true, 0]);
	expect([is.caret, is.left], "with the caret in it, and after").toEqual([is.hand, all(is.left)]);
}, 120_000);

it("the rows read far down, and then Source mode, where a table stands as its rows, and a little further down past it: no old ink gets a line by the heights of before", async () => {
	const list = [put(790, TABLE, 90)], is = await app("", async (ask, _page, said) => {
		await ask("puts", list.map(({ from, to, high }) => ({ from, to, high })));
		await ask("open", noteOf(textOf(list)), inkFile(460, highOf(list)), LEFT);
		const read = held(await ask<Lines>("lines"), 1, 699);
		await ask("turns"); await ask("rest", 500);
		for (const n of [720, 745, 770, 790, 805]) { await ask("goes", n); await ask("rest", 600); }
		return { read, under: held(await ask<Lines>("lines"), 793, ROWS), said };
	});
	console.log(`SUM Source mode after a reading | ${JSON.stringify(is)}`);
	expect([is.read, is.under.of > 5], "premise: read first, and old ink under the table").toEqual([all(is.read), true]);
	expect(is.under.wrong, "old ink under the table on another row's line").toBe(0);
}, 120_000);

it("another device's file comes after the rows were read, with a stroke more whose line is of another width and one whose line is over other words: both keep those lines", async () => {
	const more = [{ id: "new-width", width: 500, key: 1 }, { id: "new-words", width: 885, key: 12345 }].map(({ id, width, key }, i) => {
		const y = topOf(604 + 8 * i, {}) + 7.5;
		return { id, tool: "pen", color: "#de6b12", width: 2, createdAt: 1, points: Array.from({ length: 11 }, (_, k) => ({ x: 340 + k * 6, y, pressure: 0.5, t: k * 8 })), lineAnchor: { line: 590 + i, top: y - 100, y: y - 1, key, width, fontPx: 10, above: 77 } };
	});
	const is = await app("", async (ask, _page, said) => {
		await ask("open", noteOf(), inkFile(460), LEFT);
		const read = held(await ask<Lines>("lines"), 1, 699);
		await ask("synced", more); await ask("goes", 690); await ask("rest", 1500);
		return { read, after: held(await ask<Lines>("lines"), 1, 699), lines: await Promise.all(more.map(({ id }) => ask<{ line: number; width: number } | null>("lineOf", id))), said };
	});
	console.log(`SUM strokes from another device | ${JSON.stringify(is)}`);
	expect([is.read, is.after], "premise: read first").toEqual([all(is.read), all(is.after)]);
	expect(is.lines.map((l) => [l?.line, l?.width])).toEqual(more.map(({ lineAnchor: l }) => [l.line, l.width]));
}, 120_000);

it("another device's file comes after the rows were read, with a stroke more whose line is of another width: once a hand has gone slowly through the note it has the line of its own row, and a new stroke beside it stands there still as the note is opened anew", async () => {
	const y = topOf(606, {}) + 7.5, id = "old-606", more = { id, tool: "pen", color: "#de6b12", width: 2, createdAt: 1, points: Array.from({ length: 11 }, (_, k) => ({ x: 240 + k * 6, y, pressure: 0.5, t: k * 8 })), lineAnchor: { line: 590, top: y - 100, y: y - 1, key: 1, width: 500, fontPx: 10, above: 77 } };
	const is = await app("", async (ask, _page, said) => {
		await ask("open", noteOf(), inkFile(460), LEFT);
		await ask("synced", [more]); await ask("goes", 690); await ask("rest", 1500);
		const kept = await ask<number | null>("tied", id);
		await ask("through", 400);
		const hand = await ask<number | null>("tied", id), under = await ask<number | null>("brings", id), pen = (await ask<{ id: string }>("mark", "beside", id)).id, px = (await ask<number[]>("apart", id, [pen]))[0];
		await ask("rest", 1500);
		return { kept, hand, under, pen, px, all: held(await ask<Lines>("lines"), 1, ROWS), file: (await ask<Record<string, string>>("disk"))[place]!, said };
	});
	const anew = await app("", async (ask) => {
		await ask("open", noteOf(), { [place]: is.file }, LEFT);
		return { lines: [await ask<number | null>("tied", id), await ask<number | null>("tied", is.pen)], under: await ask<number | null>("brings", id), px: (await ask<number[]>("apart", id, [is.pen]))[0] };
	});
	console.log(`SUM another device's stroke, and a hand after the reading | ${JSON.stringify({ ...is, file: is.file.length, anew })}`);
	expect([is.said.length > 0, is.kept, !!is.pen], "premise: read first, the stroke came with its line, and the pen wrote").toEqual([true, 590, true]);
	expect([is.hand, is.under, is.all.wrong], "its line once the hand has gone past, the row it is over, and ink on another row's line").toEqual([606, 606, 0]);
	expect(anew, "opened anew").toEqual({ lines: [606, 606], under: 606, px: is.px });
}, 120_000);

it.each([["down to the pane", false], ["back", true]])("an add-on writes words in a row far above while the first piece of the reading is on its way %s, and a block of Python stands below: the rows are read with the text as it is then, and all ink gets its line", async (way, back) => {
	const rows = ["```python", ...Array.from({ length: 10 }, (_, i) => `# step ${i + 1}`), "- [ ] x", "> x", "| a | b |", "| --- | --- |", "```"], numbers = rows.map((_, i) => 600 + i), high = Object.fromEntries(numbers.map((n) => [n, 13]));
	const is = await app(".cm-content>.cm-line.HyperMD-codeblock{line-height:13px}", async (ask, _page, said, left) => {
		await ask("codes", 600, numbers.at(-1), 120, "HyperMD-codeblock", [numbers.at(-1), 20]);
		await ask("adds", back);
		await ask("open", noteOf(Object.fromEntries(rows.map((r, i) => [600 + i, r]))), inkFile(20, high), { ...LEFT, rest: 8000 });
		return { ...held(await ask<Lines>("lines"), 1, 699), said, left };
	});
	console.log(`SUM an add-on writes on the way ${way} | ${JSON.stringify(is)}`);
	expect(is.of, "premise: old ink above").toBeGreaterThan(60);
	expect([is.right, is.wrong], "on their own rows' lines, and on others'").toEqual([is.of, 0]);
}, 120_000);

it("after the reading a hand goes slowly on down, with a rest here and there: at each rest all old ink down to the pane's foot has its line, and with nothing new nothing is read again", async () => {
	const is = await app("", async (ask, _page, said) => {
		await ask("open", noteOf(), inkFile(20), LEFT);
		const rests: { foot: number; ink: { of: number; right: number; wrong: number } }[] = [];
		for (const to of [708, 730, 742, 775, 778, 830]) {
			await ask("hand", to, 40); await ask("rest", 1500);
			const foot = await ask<number>("foot");
			rests.push({ foot, ink: held(await ask<Lines>("lines"), 1, foot) });
		}
		const then = said.length, { scrolls } = await ask<{ scrolls: number }>("counts", 830, 3000);
		return { rests, then, later: said.length, scrolls, said };
	});
	console.log(`SUM slowly on down | ${JSON.stringify(is)}`);
	expect(is.rests.map(({ foot }) => foot > 720), "premise: the pane went down").toEqual(is.rests.map(() => true));
	expect(is.rests.map(({ ink }) => ink), "at each rest").toEqual(is.rests.map(({ ink }) => all(ink)));
	expect([is.later, is.scrolls], "readings by the last rest and 3 s later, and how often the page was scrolled in them").toEqual([is.then, 0]);
}, 120_000);

it.each<[string, Record<number, string>, Record<number, number>, number]>([
	["a picture whose image comes 0.3 s after it is drawn", { 800: "![[picture.png]]" }, { 800: 200 }, 0],
	["a heading that gets its look 0.3 s after it is drawn", { 800: "> ## Words" }, { 800: 40 }, 0],
	["rows of words alone", {}, {}, 1],
])("right after the opening a hand goes fast down past %s and back, before the rows above are read: the ink under it has none after six seconds, and under rows of words its own once the hand has drawn every row", async (name, other, high, plain) => {
	const is = await app(".cm-content>.HyperMD-header:not(.tall-heading){line-height:40px}", async (ask, _page, said) => {
		if (name.startsWith("a heading")) await ask("codes", 800, 800, 300, "HyperMD-codeblock HyperMD-header");
		await ask("open", noteOf(other), inkFile(20, high), { ...LEFT, anew: 300, rest: 0 });
		await ask("hand", 860, 900); await ask("hand", 700, 900);
		const early = said.length;
		await ask("rest", 6000);
		const low = async () => held(await ask<Lines>("lines"), 801, 880), first = await low(), above = held(await ask<Lines>("lines"), 1, 699);
		await ask("hand", 1, 300); await ask("rest", 1500);
		const up = await low();
		await ask("hand", 760, 300); await ask("rest", 1500);
		return { early, above, first, up, down: await low(), said };
	});
	console.log(`SUM fast past ${name} | ${JSON.stringify(is)}`);
	expect([is.early, is.said.length > 0, is.first.of > 6], "premise: read after the hand was back, and old ink under it").toEqual([0, true, true]);
	expect(is.above, "above the pane").toEqual(all(is.above));
	expect.soft(is.first, "after six seconds nobody has asked those rows").toEqual(none(is.first));
	if (plain) expect(is.up, "a hand has drawn every row").toEqual(all(is.up));
}, 120_000);

it("the rows above read, and then a hand goes fast up past a table that stands as its rows meanwhile, back, and on down: the ink down there has its own line", async () => {
	const list = [put(640, TABLE, 120, { guess: 45 })], is = await app("", async (ask, _page, said) => {
		await ask("puts", list.map(({ from, to, high }) => ({ from, to, high, guess: 45 })));
		await ask("open", noteOf(textOf(list)), inkFile(20, highOf(list)), LEFT);
		const read = held(await ask<Lines>("lines"), 1, 699);
		await ask("bares", true); await ask("hand", 600, 900); await ask("hand", 700, 900); await ask("bares", false);
		const record = await ask<[number, number]>("sums", 690);
		await ask("hand", 800, 900); await ask("rest", 3000);
		return { read, record, all: held(await ask<Lines>("lines"), 1, await ask<number>("foot")), said };
	});
	console.log(`SUM a table passed again as its rows | ${JSON.stringify(is)}`);
	expect(is.read, "premise: read first").toEqual(all(is.read));
	expect(is.all).toEqual(all(is.all));
}, 120_000);

it("the rows above read, and then a hand goes fast up to the note's top past a table that stands as its rows meanwhile, the last rows as high as the editor had them, and at once a link back down to rows never drawn: no ink there gets another row's line, and each its own once a hand has gone slowly up and down", async () => {
	const list = [put(300, TABLE, 120, { guess: 45 })], words = Object.fromEntries(Array.from({ length: 15 }, (_, i) => [10 * i + 5, `Row ${10 * i + 5} of the note.`])), high = { ...highOf(list), ...Object.fromEntries(Object.keys(words).map((n) => [n, 15])) };
	const is = await app("", async (ask, _page, said) => {
		await ask("puts", list.map(({ from, to, high }) => ({ from, to, high, guess: 45 })));
		await ask("open", noteOf({ ...textOf(list), ...words }), inkFile(20, high), LEFT);
		const read = held(await ask<Lines>("lines"), 1, 699), drawn = await ask<number>("drawnTo"), alone = await ask<[number, number][] | null>("alone");
		await ask("rest", 1000);
		const later = await ask<[number, number][] | null>("alone");
		await ask("bares", true); await ask("hand", 1, 900); await ask("goes", drawn - 30);
		const left = await ask<[number, number][] | null>("alone");
		await ask("rest", 1500);
		const to = await ask<number>("drawnTo"), under = held(await ask<Lines>("lines"), drawn + 1, to);
		await ask("bares", false); await ask("hand", 1, 120); await ask("rest", 600); await ask("hand", drawn - 30, 120); await ask("rest", 2500);
		return { read, drawn, alone, later, left, to, under, slow: held(await ask<Lines>("lines"), 1, to), end: await ask<[number, number][] | null>("alone"), said };
	});
	console.log(`SUM fast to the top and at once back | ${JSON.stringify(is)}`);
	expect([is.read, is.to > is.drawn + 16, is.under.of > 1], "premise: read first, and old ink on rows not drawn before").toEqual([all(is.read), true, true]);
	expect([is.alone?.length, is.alone?.[0]?.[0], (is.alone?.[0]?.[1] ?? 0) > 600, is.later], "on record through the reading alone right after it: all rows above those drawn, and a second later the same").toEqual([1, 1, true, is.alone]);
	expect(is.under.wrong, "on another row's line").toBe(0);
	expect([is.slow, is.end], "after a slow hand").toEqual([all(is.slow), []]);
}, 120_000);

it("a key to the end of a note, where an embedded note stands ten rows above the last one, the rows above read, a key to its top, and by hand slowly down to the end: the ink in the last rows has its own line", async () => {
	const high = { 720: 150 }, is = await app("", async (ask, _page, said) => {
		await ask("puts", [{ from: 720, to: 720, high: 150 }]);
		await ask("open", noteOf({ 720: "![[Another note]]" }, 730), inkFile(20, high, 730), { how: "top", line: 1, canvas: false, rest: 1000 });
		await ask("goes", 730); await ask("rest", 5500);
		const first = held(await ask<Lines>("lines"), 721, 730), alone = await ask<[number, number][] | null>("alone");
		await ask("goes", 1); await ask("rest", 300); await ask("hand", 730, 60); await ask("rest", 3000);
		return { first, alone, under: held(await ask<Lines>("lines"), 721, 730), all: held(await ask<Lines>("lines"), 1, 730), end: await ask<[number, number][] | null>("alone"), said };
	});
	console.log(`SUM the last rows of a note | ${JSON.stringify(is)}`);
	expect([is.first.of, is.first.wrong], "premise: old ink under the embedded note").toEqual([1, 0]);
	expect([is.under, is.all.wrong], "once the hand is at the end").toEqual([all(is.under), 0]);
}, 120_000);

it("a table and code far above on record as plain rows, a hand went past them so; the table is read again and the code still lacks its look as the hand goes on: no ink gets a line by the one and not by the other", async () => {
	const CODE = ["```", "one", "two", "three", "four", "```"], codeAt = 306, high: Record<number, number> = { 100: 120, 101: 0, 102: 0, ...Object.fromEntries(CODE.map((_, i) => [codeAt + i, 30])) };
	const text = noteOf({ 100: TABLE[0]!, 101: TABLE[1]!, 102: TABLE[2]!, ...Object.fromEntries(CODE.map((r, i) => [codeAt + i, r])) });
	const is = await app(".cm-content>.cm-line.HyperMD-codeblock{line-height:30px}", async (ask, _page, said, left) => {
		await ask("puts", [{ from: 100, to: 102, high: 120 }], 1500); await ask("codes", codeAt, codeAt + CODE.length - 1, 600);
		await ask("open", text, inkFile(20, high), { how: "top", line: 1, canvas: false, rest: 100 });
		await ask("hand", 480, 900); await ask("rest", 4200);
		const before = await ask<Lines>("lines"), to = await ask<number>("drawnTo");
		await ask("hand", 540, 300); await ask("rest", 600);
		return { before, to, after: await ask<Lines>("lines"), said, left };
	});
	const passed = (n: number): number => { const y = topOf(n, high) + 7.5; let row = 1; for (let top = 0; row < ROWS; row++) { top += heading(row) ? 40 : 15; if (y < top) break; } return row; };
	const gained = Object.entries(is.after).map(([id, line]) => [+id.slice(4), line] as const).filter(([n, line]) => n > codeAt + CODE.length && line !== null && line !== n && line !== passed(n));
	console.log(`SUM the one read again and the other not | ${JSON.stringify({ to: is.to, gained, of: Object.values(is.after).filter((l) => l !== null).length, before: Object.values(is.before).filter((l) => l !== null).length, said: is.said, left: is.left })}`);
	expect(is.said, "premise: the reading did not come to its end").toEqual([]);
	expect(gained, "old ink with a line that is neither its own nor the one by the rows as they were passed").toEqual([]);
}, 120_000);

it("a note in Source mode: nothing is read, and no ink gets a line of it", async () => {
	const is = await app("", async (ask, _page, said) => {
		await ask("sources");
		await ask("open", noteOf(), inkFile(20), LEFT);
		return { all: held(await ask<Lines>("lines"), 100, ROWS), said };
	});
	console.log(`SUM Source mode | ${JSON.stringify(is)}`);
	expect([is.all, is.said]).toEqual([none(is.all), []]);
}, 120_000);

const madeNarrower = (width: number, to: number, wide: boolean) => app("", async (ask, page, said) => {
	const text = () => page.evaluate(() => document.querySelector<HTMLElement>(".cm-content")!.offsetWidth), above = async (): Promise<Lines> => Object.fromEntries(Object.entries(await ask<Lines>("lines")).filter(([id]) => +id.slice(4) <= 600));
	if (to) await ask("narrows", to);
	await ask("open", noteOf(Object.fromEntries(Array.from({ length: ROWS / 10 }, (_, i) => [10 * i + 3, `Row ${10 * i + 3} of the note, ${"with some more words in it, ".repeat(5)}and its end.`]))), inkFile(460, {}, ROWS, wide), { ...LEFT, width, rest: 0 });
	const came = await text();
	await ask("rest", 6000);
	if (!wide) { await ask("mark", "alone", ""); await ask("rest", 2500); }
	const lines = await above(), end = await text();
	await ask("hand", 1, 120); await ask("rest", 600); await ask("hand", 690, 120); await ask("rest", 2500);
	return { text: [came, end], lines, hand: await above(), said };
});

it("the pane made narrower between two pieces of the reading, the note without a width, so that every tenth row takes two rows of the screen: no old ink takes a line without a hand, and after a slow one it has those it gets in a pane that was so narrow from the start", async () => {
	const narrow = await madeNarrower(500, 0, false), made = await madeNarrower(900, 500, false);
	console.log(`SUM made narrower between two pieces, no width | ${JSON.stringify({ narrow, made })}`);
	expect(Object.values(narrow.lines).filter((l) => l !== null).length, "premise: old ink with a line in the narrow pane").toBeGreaterThan(10);
	expect(made.text[1], "premise: the text got narrower").toBeLessThan(made.text[0]! - 100);
	expect(Object.values(made.lines).filter((l) => l !== null), "old ink with a line, nobody having gone through the note").toEqual([]);
	expect(made.hand, "after a slow hand").toEqual(narrow.hand);
}, 120_000);

it("the pane made narrower between two pieces of the reading, so that every tenth row takes two rows of the screen: old ink gets the lines it gets in a pane that was so narrow from the start", async () => {
	const narrow = await madeNarrower(500, 0, true), made = await madeNarrower(900, 500, true);
	console.log(`SUM made narrower between two pieces | ${JSON.stringify({ narrow, made })}`);
	expect(Object.values(narrow.lines).filter((l) => l !== null).length, "premise: old ink with a line in the narrow pane").toBeGreaterThan(10);
	expect(made.text[1], "premise: the text got narrower").toBeLessThan(made.text[0]! - 100);
	expect(made.lines).toEqual(narrow.lines);
}, 120_000);

const topOf = (n: number, high: Record<number, number>): number => Array.from({ length: n - 1 }, (_, i) => high[i + 1] ?? (heading(i + 1) ? 40 : 15)).reduce((a, h) => a + h, 0);
async function fromTheTop(line: number, list: Put[] = [], more?: number, wide = true) {
	const open = { how: "top", line: 1, canvas: false, lookAfter: 3200, rest: 300 }, to = more === undefined ? 0 : await app("", async (ask) => { await ask("open", noteOf(), {}, open); return ask<number>("drawnTo"); }) + more;
	const high = { ...highOf(list), ...(to ? { [to]: 40 } : {}) }, text = noteOf({ ...textOf(list), ...(to ? { [to]: "## One more" } : {}) }), row = line - 10;
	return app(".cm-content>.cm-line.HyperMD-task-line:not(.tall-heading){line-height:17px}", async (ask, _page, said) => {
		if (list.length) { await ask("puts", list.filter((b) => b.rows.length > 1).map(({ from, to, high }) => ({ from, to, high })), 3200); for (const { from, to } of list.filter((b) => b.rows.length === 1)) await ask("codes", from, to, 3200, "HyperMD-task-line"); }
		await ask("open", text, inkFile(460, high, ROWS, wide), open);
		const drawn = await ask<number>("drawnTo");
		await ask("goes", line); await ask("rest", 5500);
		const sums = await ask<[number, number]>("sums", row), record = await ask<number[]>("record", 5);
		if (line < 600) { await ask("goes", 695); await ask("rest", 2500); }
		const lines = await ask<Lines>("lines"), under = await ask<number | null>("brings", "old-708"), pen = await ask<{ id: string }>("mark", "beside", "old-708"), lower = async () => (await ask<number[]>("apart", "old-708", [pen.id]))[0], px = [await lower()];
		await ask("through", 400); px.push(await lower());
		return { drawn, heading: to, above: held(lines, 1, 699), sums, right: topOf(row, high), record, under, pen: !!pen.id, px, said };
	});
}
it.each<[string, number, Put[], number?]>([
	["its headings, one of them three rows under the last row drawn there; then far down", 700, [], 3],
	["its headings, one of them right under the last row drawn there; then far down", 700, [], 1],
	["its headings, one of them two rows above the last row drawn there; then far down", 700, [], -2],
	["its headings, a table and a check box; then far down", 700, [put(20, TABLE, 90), put(30, ["- [ ] to do"], 17)]],
	["its headings; then so little further down that its rows join those, and a link to a row far down after a while", 130, []],
])("a note drawn at its top for a moment as it is opened, without the look of %s: old ink gets the line of the row it was written on, and a new stroke stays beside it", async (name, line, list, more) => {
	const is = await fromTheTop(line, list, more);
	console.log(`SUM at its top for a moment, ${name} | ${JSON.stringify(is)}`);
	expect([is.above.of > 20, is.pen], "premise: old ink above the pane, and the pen wrote").toEqual([true, true]);
	expect.soft(is.sums.map((h) => Math.abs(h - is.right) <= 0.5), "a row in the pane at its place, after a rest, by the plugin's own sum and by the editor's list").toEqual([true, true]);
	expect.soft(is.record, "the first heading's height on record, px: as the plugin goes by it, as it was read, at 100 percent").toEqual([40, 40, 40]);
	expect.soft([is.above, is.under], "the lines of the old ink, and the row the one in the pane is over").toEqual([all(is.above), 708]);
	expect.soft(is.px[1], "how much lower than the old ink the new stroke is, px, the note gone through").toBe(is.px[0]);
}, 120_000);

it("such a note whose file does not say how wide its text is, one of its headings three rows under the last row drawn there: old ink gets no line until the pen has written, and a new stroke stays beside it", async () => {
	const is = await fromTheTop(700, [], 3, false);
	console.log(`SUM at its top for a moment, no width | ${JSON.stringify(is)}`);
	expect([is.above.of > 20, is.pen], "premise: old ink above the pane, and the pen wrote").toEqual([true, true]);
	expect(is.above, "the old ink before the stroke").toEqual(none(is.above));
	expect(is.px[1], "how much lower than the old ink the new stroke is, px, the note gone through").toBe(is.px[0]);
}, 120_000);

it.each([["tables", TABLE, 90], ["tables with a header of dashes", ["| - | - |", "| --- | --- |", "| one | two |"], 90], ["callouts", CALLOUT, 72.63], ["blocks of code", ["```js", "let one = 1;", "```"], 39]])("thirty %s one after the other that stand as plain rows for half a second, so that one begins with the last row drawn wherever that is: old ink under them gets the line of the row it was written on", async (name, rows, high) => {
	const code = name === "blocks of code", found = await Promise.all([0, 1, 2, 3].map((shift) => app(".cm-content>.cm-line.HyperMD-codeblock{line-height:13px}", async (ask, _page, said) => {
		const list = Array.from({ length: 30 }, (_, i) => put(60 + shift + 4 * i, rows, high)), empty = Object.fromEntries(list.map((b) => [b.to + 1, ""])), low = Object.fromEntries(list.flatMap((b) => [[b.to + 1, 15], ...(code ? [0, 1, 2].map((i) => [b.from + i, 13]) : [])]));
		if (code) for (const { from, to } of list) await ask("codes", from, to, 500, "HyperMD-codeblock", [to, 20]);
		else await ask("puts", list.map(({ from, to, high }) => ({ from, to, high })), 2800);
		await ask("open", noteOf({ ...textOf(list), ...empty }), inkFile(200, { ...highOf(list), ...low }), { ...LEFT, rest: 8000 });
		return { ...held(await ask<Lines>("lines"), 1, 699), pieces: said.length };
	})));
	console.log(`SUM thirty ${name} | ${JSON.stringify(found)}`);
	expect(found.map(({ of }) => of > 50), "premise: old ink under them").toEqual([true, true, true, true]);
	expect(found.map(({ right, wrong }) => [right, wrong]), "on their own rows' lines, and on others'").toEqual(found.map(({ of }) => [of, 0]));
}, 120_000);

it("a note drawn at its top for a moment as it is opened, with a picture up there that is not in yet, and then far down: no ink under it gets a line by the height it has without the picture", async () => {
	const is = await app("", async (ask, _page, said) => {
		await ask("open", noteOf({ 5: PICTURE }), inkFile(460, { 5: 200 }), { how: "top", line: 1, canvas: false, late: 3200, rest: 300 });
		await ask("goes", 700); await ask("rest", 4500);
		const file = await ask<Record<string, { line: object | null }>>("kept");
		return { all: held(await ask<Lines>("lines"), 1, ROWS), saved: Object.values(file).filter(({ line }) => line).length, said };
	});
	console.log(`SUM a picture at the top that is not in yet | ${JSON.stringify(is)}`);
	expect([is.all, is.saved]).toEqual([none(is.all), 0]);
}, 120_000);

it("scrolled on right after the opening, and a picture that was never drawn, and comes 0.2 s late, a few rows under the last row drawn then: the ink under it gets its own line or none", async () => {
	const scrolled = <T>(other: Record<number, string>, high: Record<number, number>, then: (ask: Ask, to: number, said: string[]) => Promise<T>) => app("", async (ask, page, said) => {
		await page.mouse.move(400, 400);
		await ask("open", noteOf(other), inkFile(460, high), { ...LEFT, late: 200, rest: 0 });
		await page.mouse.wheel(0, 450); await ask("rest", 60);
		return then(ask, await ask<number>("drawnTo"), said);
	});
	const at = await scrolled({}, {}, async (_ask, to) => to + (heading(to + 5) ? 6 : 5));
	const is = await scrolled({ [at]: PICTURE }, { [at]: 200 }, async (ask, to, said) => { await ask("rest", 4500); return { to, now: await ask<number>("drawnTo"), above: held(await ask<Lines>("lines"), 1, at - 1), under: held(await ask<Lines>("lines"), at + 1, ROWS), said }; });
	console.log(`SUM a picture under the rows drawn | ${JSON.stringify({ at, ...is })}`);
	expect([is.to < at, is.under.of > 3, is.said.length > 0], "premise: not drawn as the reading began, ink under it, and the rows above were read").toEqual([true, true, true]);
	expect([is.above, is.under.wrong]).toEqual([all(is.above), 0]);
}, 120_000);

it("a closed section of a hundred rows in the pane, opened after the rows above were read: the ink in it and under it gets its own line or none", async () => {
	const is = await app("", async (ask, _page, said) => {
		await ask("closes", [[702, 802]]);
		await ask("open", noteOf(), inkFile(460), { ...LEFT, line: 695 });
		await ask("unfolds", 0); await ask("rest", 1500);
		const lines = await ask<Lines>("lines");
		return { first: held(lines, 703, 735), all: held(lines, 703, ROWS), said };
	});
	console.log(`SUM a long section opened | ${JSON.stringify(is)}`);
	expect([is.first.of > 2, is.all.of > 20], "premise: old ink in it and under it").toEqual([true, true]);
	expect([is.first, is.all.wrong]).toEqual([all(is.first), 0]);
}, 120_000);

it("a hand past a closed section, a rest above it in which the rows are read down to it, on down past it, the section opened from there, and from the note's top down again: the ink in it and under it has its own line or none all the while, and in the end its own; so has the ink above it, under a table and a callout", async () => {
	const list = [put(100, TABLE, 90), put(250, CALLOUT, 70)];
	const is = await app("", async (ask, _page, said) => {
		const now = async () => { const lines = await ask<Lines>("lines"); return { above: held(lines, 20, 694), under: held(lines, 695, ROWS), alone: await ask<[number, number][] | null>("alone"), to: await ask<number>("drawnTo") }; };
		await ask("puts", list);
		await ask("closes", [[695, 704]]);
		await ask("open", noteOf(textOf(list)), inkFile(20, highOf(list)), { ...LEFT, line: 780, rest: 0 });
		await ask("hand", 840, 300); await ask("rest", 200); await ask("hand", 690, 9000); await ask("rest", 5000);
		const read = await now();
		await ask("hand", 860, 300); await ask("rest", 1500);
		const shut = await now();
		await ask("unfolds", 0); await ask("rest", 300);
		await ask("goes", 1); await ask("rest", 700);
		const top = await now();
		await ask("hand", 520, 150);
		let near = await now();
		for (let row = 525; near.alone?.length && row < 600 && near.to < 690; row += 5) { await ask("hand", row, 150); await ask("rest", 50); near = await now(); }
		await ask("rest", 700); near = await now();
		let row = 560, last = await now();
		for (; row < 640 && last.to !== 703; row++) { await ask("goes", 200); await ask("goes", row); last = await now(); }
		await ask("rest", 700); last = await now();
		await ask("goes", 520); await ask("hand", 860, 150); await ask("rest", 1500);
		return { read, shut, top, near, last, end: await now(), said };
	});
	console.log(`SUM opened far above the pane | ${JSON.stringify(is)}`);
	expect([is.read.under.right, is.said.length > 0, is.near.alone, is.near.to < 695, is.last.to], "premise: the rows were read down to the closed section, all of them were drawn by hand after it was opened, none of its own; and then all of its own but the last").toEqual([0, true, [], true, 703]);
	expect([is.top, is.near, is.last, is.end].map((s) => [s.above.wrong, s.under.wrong]), "ink on another row's line").toEqual([[0, 0], [0, 0], [0, 0], [0, 0]]);
	expect([is.end.above, is.end.under], "in the end").toEqual([all(is.end.above), all(is.end.under)]);
}, 240_000);

it.each([["gone past by a hand from the note's top without a rest", false], ["the rows above it read, and then gone past by a hand", true]])("a closed section, %s, opened with the pane far under it, nothing touched, and then a stroke of the pen: no old ink is saved with another row's line, the new stroke has its own, and in the end so has all", async (_how, read) => {
	const is = await app("", async (ask, _page, said) => {
		await ask("closes", [[395, 404]]);
		await ask("open", noteOf(), inkFile(20), read ? { ...LEFT, line: 480, rest: 0 } : { how: "top", line: 1, canvas: false, rest: 0 });
		if (read) { await ask("hand", 540, 300); await ask("hand", 390, 9000); await ask("rest", 5000); }
		await ask("hand", 760, 300);
		const shut = held(await ask<Lines>("lines"), 395, ROWS);
		await ask("unfolds", 0); await ask("rest", 3500);
		const row = (await ask<{ row: number }>("stands")).row, open = await ask<Lines>("lines"), pen = await ask<{ id: string; row: number }>("mark", "alone", "");
		await ask("rest", 2500);
		const kept = await ask<Record<string, { line: { line: number } | null }>>("kept"), saved = Object.fromEntries(Object.entries(kept).filter(([id]) => id.startsWith("old-")).map(([id, s]) => [id, s.line?.line ?? null]));
		const now = { shut, row, open: held(open, 1, ROWS), pen: [pen.row, kept[pen.id]?.line?.line ?? null], saved: { above: held(saved, 1, 394), under: held(saved, 395, row - 1), pane: held(saved, row, ROWS) }, said: [...said] };
		await ask("through", 300); await ask("rest", 1000);
		return { ...now, end: held(await ask<Lines>("lines"), 1, ROWS), later: await ask<number | null>("tied", pen.id) };
	});
	console.log(`SUM opened with nothing drawn anew, ${_how} | ${JSON.stringify(is)}`);
	expect([is.shut.right + is.shut.wrong, is.row > 700, is.saved.above.of > 30, is.saved.under.of > 20, is.saved.pane.of > 10], "premise: no line under the section before it was opened, the pane far under it, and old ink all over").toEqual([0, true, true, true, true]);
	expect([is.open.wrong, is.saved.above.wrong, is.saved.under.wrong, is.saved.pane.wrong], "ink on another row's line").toEqual([0, 0, 0, 0]);
	expect(is.pen[1], "the new stroke").toBe(is.pen[0]);
	expect([is.end, is.later], "in the end").toEqual([all(is.end), is.pen[0]]);
}, 120_000);

it("a row that a style hides and the note's properties, the rows above read, out to 25 percent, a little by hand, and back: all ink above keeps its line, and that under it gets its own", async () => {
	const is = await app(".cm-content>.cm-line.gone{display:none!important}", async (ask, _page, said) => {
		await ask("codes", 30, 30, 0, "gone");
		await ask("open", noteOf({ 1: "---", 2: "tags: one", 3: "---" }), inkFile(20, { 30: 0 }), { ...LEFT, canvas: true });
		const read = held(await ask<Lines>("lines"), 1, 699);
		await ask("zoom", 0.25, 1500); await ask("hand", 640, 150); await ask("rest", 1000); await ask("zoom", 1, 1500);
		await ask("goes", 700); await ask("rest", 3500);
		const lines = await ask<Lines>("lines");
		return { read, above: held(lines, 1, 699), under: held(lines, 700, 730), said };
	});
	console.log(`SUM a row a style hides | ${JSON.stringify(is)}`);
	expect(is.read.of, "premise: old ink above").toBeGreaterThan(60);
	expect([is.read, is.above, is.under]).toEqual([all(is.read), all(is.above), all(is.under)]);
}, 120_000);

it("a finger that has moved the page and lies still on it for four seconds: nothing is read under it, the page goes on from where it is, and the rows are read once the finger is lifted", async () => {
	const is = await app("", async (ask, page, said) => {
		const cdp = await page.context().newCDPSession(page), x = 500, touch = (type: "touchStart" | "touchMove" | "touchEnd", y = 0) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y, id: 1 }] });
		const drags = async (from: number, to: number) => { for (let i = 1; i <= 10; i++) { await touch("touchMove", from + (to - from) * i / 10); await ask("rest", 16); } };
		await ask("open", noteOf(), inkFile(460), { how: "top", line: 1, canvas: false, rest: 500 });
		await ask("goes", 700);
		const was = await ask<{ row: number; top: number }>("stands", 715);
		await touch("touchStart", 600); await drags(600, 480);
		const moved = await ask<{ top: number }>("stands", 715);
		await ask("rest", 4000);
		const under = [...said], lines = await ask<Lines>("lines"), still = await ask<{ top: number }>("stands", 715);
		await drags(480, 440);
		const on = await ask<{ top: number }>("stands", 715);
		await touch("touchEnd"); await ask("rest", 3000);
		return { went: moved.top - was.top, still: still.top - moved.top, on: on.top - still.top, under, before: held(lines, 1, ROWS), above: held(await ask<Lines>("lines"), 1, 699), said };
	}, 1000, true);
	console.log(`SUM a finger that lies still | ${JSON.stringify(is)}`);
	expect(is.went, "premise: the finger moved the page, px").toBeLessThan(-60);
	expect([is.under, is.before, is.still], "nothing read and nothing moved while it lay there").toEqual([[], none(is.before), 0]);
	expect(Math.abs(is.on + 40), "how far the page is from where 40 px more of the finger bring it, px").toBeLessThan(20);
	expect(is.above, "read once it was lifted").toEqual(all(is.above));
}, 120_000);

interface Blank { section?: [number, number]; blocks?: Put[]; picture?: number; over: number }
it.each<[string, Blank]>([
	["a closed section far above, and old ink under it alone", { section: [600, 650], over: 0 }],
	["a closed section far above, and old ink over it too", { section: [600, 650], over: 599 }],
	["a picture far above that comes 0.2 s late each time it is drawn, and old ink over it too", { picture: 600, over: 599 }],
	["a closed section in the pane, opened then, and old ink over it too", { section: [885, 888], over: 884 }],
	["a long closed section in the pane, opened then, and old ink over it too", { section: [885, 897], over: 884 }],
	["a table in the pane with room that a theme leaves round it, and old ink over it too", { blocks: [put(882, TABLE, 60, { room: 16 })], over: 881 }],
])("%s: a stroke of the pen beside old ink on the blank page under the last row, and the two stay side by side, also as the note is gone through", async (name, { section, blocks = [], picture, over }) => {
	const note = noteOf({ ...textOf(blocks), ...(picture ? { [picture]: PICTURE } : {}) }), far = section?.[0] === 885 || blocks.length ? 880 : 890;
	const open = async (ask: Ask, disk: Record<string, string>) => { await ask("closes", [section ?? null]); await ask("puts", blocks); return ask("open", note, disk, { ...LEFT, line: far, ...(picture ? { anew: 200 } : {}), rest: 4500 }); };
	const high: Record<number, number> = { ...highOf(blocks), ...(picture ? { [picture]: 200 } : {}) }, hidden = (n: number) => !!section && n > section[0] && n <= section[1];
	const y = 90 + Array.from({ length: ROWS }, (_, i) => (hidden(i + 1) ? 0 : high[i + 1] ?? (heading(i + 1) ? 40 : 15))).reduce((a, h) => a + h, 0);
	const is = await app("", async (ask, _page, said) => {
		const file = JSON.parse(inkFile(over ? 460 : ROWS, high)[place]!) as { strokes: { id: string }[] };
		file.strokes = [...file.strokes.filter(({ id }) => +id.slice(4) <= over), { id: "old-9999", tool: "pen", color: "#de6b12", width: 2, createdAt: 1, points: Array.from({ length: 11 }, (_, i) => ({ x: 240 + i * 6, y, pressure: 0.5, t: i * 8 })) } as { id: string }];
		await open(ask, { [place]: JSON.stringify(file) });
		const read = held(await ask<Lines>("lines"), 1, over), under = await ask<number | null>("brings", "old-9999"), pen = await ask<{ id: string }>("mark", "beside", "old-9999"), tied = await ask<number | null>("tied", pen.id), lower = async () => (await ask<number[]>("apart", "old-9999", [pen.id]))[0];
		const px = [await lower()];
		await ask("rest", 1500); px.push(await lower());
		if (section) { await ask("unfolds", 0); await ask("rest", 1500); px.push(await lower()); }
		await ask("through", 400); px.push(await lower());
		return { pen: !!pen.id, under, tied, px, read, lines: [(await ask<Lines>("lines"))["old-9999"], await ask<number | null>("tied", pen.id)], said };
	});
	console.log(`SUM the pen on the blank page, ${name} | ${JSON.stringify(is)}`);
	expect([is.pen, is.under], "premise: the pen wrote, and no row under the ink").toEqual([true, null]);
	expect(is.px, "how much lower than the old ink the new stroke is, px: at the lift, at rest, with the section open, the note gone through").toEqual(is.px.map(() => is.px[0]));
}, 120_000);

it("a closed section far above and old ink under it alone: nothing is read, and the ink stays where it is", async () => {
	const is = await app("", async (ask, _page, said) => {
		await ask("closes", [[300, 320]]);
		await ask("open", noteOf(), inkFile(460), { ...LEFT, rest: 0 });
		const early = await ask<number[]>("shows", "old-700", "old-708"); await ask("rest", 4500);
		return { early, late: await ask<number[]>("shows", "old-700", "old-708"), said, lines: held(await ask<Lines>("lines"), 1, ROWS) };
	});
	console.log(`SUM ink under a section alone | ${JSON.stringify(is)}`);
	expect([is.late, is.said, is.lines]).toEqual([is.early, [], none(is.lines)]);
}, 120_000);

it.each([[false, "off"], [true, "on"]])("the note is made shorter from outside as it stands at its end, Infinite canvas on: %s: the page does not move as the rows are read", async (canvas) => {
	const is = await app("", async (ask, _page, said) => {
		await ask("open", noteOf(), inkFile(460), { ...LEFT, line: 850, canvas, rest: 0 });
		await ask("cuts", 871); await ask("rest", 100);
		const first = await ask<{ row: number; top: number }>("stands"); await ask("rest", 4500);
		return { first, after: await ask<{ top: number } | null>("stands", first.row), said };
	});
	console.log(`SUM made shorter at its end, canvas ${canvas} | ${JSON.stringify(is)}`);
	expect(is.said.length, "premise: the rows were read").toBeGreaterThan(0);
	expect(Math.abs((is.after?.top ?? 1e6) - is.first.top), "how far the pane's first row went, px").toBeLessThanOrEqual(0.5);
}, 120_000);
