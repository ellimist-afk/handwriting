import { createServer, type Server } from "node:http";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, expect, it } from "vitest";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";
import type { Row } from "./pictureAbovePage";
import type { Opened } from "./rowsAbovePage";

const here = (f: string) => fileURLToPath(new URL(f, import.meta.url));
const PAGE_CSS = `body { --file-margins: 0; --file-folding-offset: 0px; margin: 0; background: #fff; }
.markdown-source-view.mod-cm6 .cm-content>*{margin:0!important;display:block}
.cm-content>.cm-line{padding:0!important}
.cm-content>.cm-line.tall-heading{font-size:1.6em;font-weight:600;line-height:2.5}`;
const ID = "0a1b2c3d-0000-4000-8000-0000000000aa", ROWS = 900;
const fileOf = (high: number): Uint8Array => {
	const row = 120, b = new Uint8Array(54 + row * high).fill(160), v = new DataView(b.buffer);
	b.fill(0, 0, 54); b.set([66, 77]);
	for (const [at, is] of [[2, b.length], [10, 54], [14, 40], [18, 40], [22, high], [34, row * high]] as const) v.setUint32(at, is, true);
	v.setUint16(26, 1, true); v.setUint16(28, 24, true);
	return b;
};
interface InkFile { strokes: object[]; columnRefPx?: number }
let takes: Record<string, number | null> = {}, tall = 266, asked: string[] = [], server: Server, script = "", place = "", wrote = "", browser: Browser;
beforeAll(async () => {
	server = createServer((q, a) => {
		const name = /made-up-\d+\.png/.exec(q.url ?? "")?.[0];
		if (!name) return void a.writeHead(200, { "content-type": "text/html" }).end('<!doctype html><body class="theme-light"></body>');
		asked.push(name);
		const ms = takes[name] ?? null;
		if (ms !== null) setTimeout(() => a.writeHead(200, { "content-type": "image/bmp", "cache-control": "max-age=3600" }).end(fileOf(tall)), ms);
	});
	await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
	const { port } = server.address();
	script = (await build({ entryPoints: [here("./pictureAbovePage.ts")], bundle: true, write: false, format: "iife", platform: "browser", target: "es2022", logLevel: "error", alias: { obsidian: here("./iphoneObsidianStub.ts") } })).outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true, args: [`--host-resolver-rules=MAP localhost:80 127.0.0.1:${port}`] });
	[place, wrote] = await app(async (ask) => { await ask("open", noteOf(), {}, { how: "top", line: 1, canvas: false, rest: 100 }); for (let i = 0; i < 2; i++) { await ask("mark", "alone", ""); await ask("rest", 1500); } return Object.entries(await ask<Record<string, string>>("disk")).find(([at]) => at.endsWith(`/${ID}.json`))!; });
	expect((JSON.parse(wrote) as InkFile).columnRefPx ?? 0, "premise: the file with two strokes at the note's top says how wide the text is, in the wide pane").toBeGreaterThan(800);
}, 120_000);
afterAll(async () => { await browser?.close(); server?.closeAllConnections(); await new Promise<void>((ok) => (server ? server.close(ok) : ok())); });

type Ask = <T = void>(what: string, ...a: unknown[]) => Promise<T>;
type Lines = Record<string, number | null>;
interface Met { drawn: Record<string, number>; ours: string[] }
async function app<T>(then: (ask: Ask, said: string[]) => Promise<T>): Promise<T> {
	const context = await browser.newContext({ viewport: { width: 1000, height: 860 } });
	asked = [];
	try {
		const page = await context.newPage(), wrong: string[] = [], said: string[] = [];
		page.on("pageerror", (e) => void wrong.push(e.message.slice(0, 300)));
		page.on("console", (m) => { if (/above the pane (?:were|was) read/.test(m.text())) said.push(m.text()); if (m.type() === "error" && m.text().includes("andwriting")) wrong.push(m.text().slice(0, 300)); });
		await page.goto("http://localhost/");
		await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS + PAGE_CSS });
		await page.addScriptTag({ content: script });
		const out = await then(<R>(what: string, ...a: unknown[]) => page.evaluate(([what, a]) => (window as any).ra[what](...a), [what, a] as const) as Promise<R>, said);
		expect(wrong, "premise: nothing failed in the page").toEqual([]);
		return out;
	} finally { await context.close(); }
}

const heading = (n: number): boolean => n % 10 === 5, nameOf = (n: number): string => `made-up-${n}.png`;
const noteOf = (at: number[] = [], rows: Record<number, string> = {}): string => Array.from({ length: ROWS }, (_, i) => rows[i + 1] ?? (at.includes(i + 1) ? `![[${nameOf(i + 1)}]]` : heading(i + 1) ? `## Part ${(i + 6) / 10}` : `Row ${i + 1} of the note.`)).join("\n");
function inkFile(heights: Record<number, number>, wide = true): Record<string, string> {
	const strokes: object[] = [];
	for (let n = 1, top = 0; n <= ROWS; n++) {
		const h = heights[n] ?? (heading(n) ? 40 : 15);
		if (n >= 453 && n % 8 === 5 && !heading(n)) strokes.push({ id: `old-${n}`, tool: "pen", color: "#de6b12", width: 2, createdAt: 1, points: Array.from({ length: 11 }, (_, i) => ({ x: 240 + i * 6, y: top + h / 2, pressure: 0.5, t: i * 8 })) });
		top += h;
	}
	const page: InkFile = wide ? JSON.parse(wrote) : { schemaVersion: 1, pageId: ID, surface: "inline", strokes: [], textBoxes: [], images: [], attachments: [] };
	return { [place]: JSON.stringify({ ...page, strokes }) };
}
const PANE = 691, LEFT = { how: "left", line: 700, canvas: false, rest: 6000, atPaint: true };
const held = (lines: Lines, from: number, to: number) => { const of = Object.entries(lines).map(([id, l]) => [+id.slice(4), l] as const).filter(([n]) => n >= from && n <= to); return { of: of.length, right: of.filter(([n, l]) => l === n).length, wrong: of.filter(([n, l]) => l !== null && l !== n).length }; };
const all = ({ of }: { of: number }) => ({ of, right: of, wrong: 0 });
const opened = async (label: string, at: number[], ms: number | null, how: Row, then: (ask: Ask) => Promise<void> = async () => {}, rest = LEFT.rest, high = 266, mark = "", opens: { line?: number; far?: number; atPaint?: boolean; comes?: "before the look" | "in a frame"; shown?: boolean } = {}, wide = true) => {
	[takes, tall] = [Object.fromEntries(at.map((n) => [nameOf(n), ms])), high - (how.more ?? 0)];
	const is = await app(async (ask, said) => {
		await ask("pictures", Object.fromEntries(at.map((n) => [nameOf(n), how])));
		const is = await ask<Opened & { listed: number[]; stands: number; over: number; last: boolean; within: number; painted: number; gone: number }>("opensTimed", noteOf(at, Object.fromEntries(at.map((n) => [n, `${mark}![[${nameOf(n)}]]`]))), inkFile(Object.fromEntries(at.map((n) => [n, high])), wide), { ...LEFT, rest, ...opens }, PANE), lines = await ask<Lines>("lines"), met = await ask<Met>("met"), files = [...asked];
		await then(ask);
		const after = await ask<Lines>("lines");
		return { listed: is.listed, stands: is.stands, over: is.over, last: is.last, first: [lines["old-453"], lines["old-461"]], moved: is.moved, row: is.row, off: is.off, offs: is.offs, writes: is.writes, within: is.within, painted: is.painted, gone: is.gone, above: held(lines, 1, PANE - 1), under: held(lines, at.at(-1)! + 1, PANE - 1), whole: held(lines, 1, ROWS), met, files, said, later: { met: await ask<Met>("met"), under: held(after, at.at(-1)! + 1, PANE - 1), wrong: held(after, 1, ROWS).wrong } };
	});
	console.log(`SUM ${label}: ${JSON.stringify(is)}`);
	expect([is.above.of > 20, at.at(-1)! >= 680 || is.under.of > 3], "premise: old ink above the pane, and between the picture and the pane").toEqual([true, true]);
	return is;
};
type Is = Awaited<ReturnType<typeof opened>>;
const listed = ({ listed: [first = NaN, then] }: Is) => [first < 20 ? "a plain row" : first, then];
const still = ({ moved, writes }: Is) => expect([moved <= 0.5, writes], "the page stood still, and nothing was saved").toEqual([true, 0]);

const pushed = (label: string, opens: { atPaint: boolean; comes: "before the look" | "in a frame" }) => opened(label, [680], null, { how: "told", high: [266], web: true }, undefined, undefined, 266, "", opens);
it.each<[string, boolean, number, number]>([["in a frame's callback, before the editor's own", false, 251, 685], ["as the frame is painted", true, 0, 699]])("a picture above the pane that gets its height right before the page is looked at first, the look taken %s", async (how, atPaint, moved, row) => {
	const is = await pushed(`right before the look, ${how}`, { atPaint, comes: "before the look" });
	expect([Math.round(is.moved), is.row], "how far the pane's first row went, px, and which one it was taken for").toEqual([moved, row]);
}, 60_000);
it("the text painted 251 px too low in one frame, as a picture above the pane gets its height and the editor measures a frame later: it is seen", async () => {
	const is = await pushed("painted too low", { atPaint: true, comes: "in a frame" });
	expect([Math.round(is.moved), is.off, is.row], "how far, px, in how many painted frames, and the pane's first row").toEqual([251, 1, 699]);
	expect(() => still(is), "a page that stood still").toThrow();
}, 60_000);

it.each<[number, string, number | null]>([[266, "that comes", 50], [400, "that comes", 50], [400, "that never comes", null]])("a picture %i px high %s, and never shown before: the 100 px the app guesses for it are nobody's height, and no old ink gets another row's line", async (high, comes, ms) => {
	const is = await opened(`guessed, ${high} px, ${comes}`, [5], ms, { how: "with the row" }, undefined, undefined, high);
	expect(listed(is), "premise: the editor has its row as a plain one, and at the app's guess once the text is parsed past it").toEqual(["a plain row", 100]);
	expect(is.whole.wrong, "old strokes with another row's line").toBe(0);
	still(is);
}, 60_000);

it("a table that was never drawn, 60 px high and 160 by the app's guess: it is read as high as it is, and the old ink has its lines", async () => {
	const is = await app(async (ask) => {
		await ask("puts", [{ from: 301, to: 303, high: 60, guess: 160 }]);
		const is = await ask<Opened>("open", noteOf([], { 300: "", 301: "| Made | up |", 302: "| --- | --- |", 303: "| 1 | 2 |", 304: "" }), inkFile({ 301: 60, 302: 0, 303: 0 }), LEFT), lines = await ask<Lines>("lines");
		return { moved: is.moved, writes: is.writes, above: held(lines, 1, PANE - 1), wrong: held(lines, 1, ROWS).wrong };
	});
	console.log(`SUM a table guessed: ${JSON.stringify(is)}`);
	expect([is.above, is.wrong, is.moved <= 0.5, is.writes], "each its own line, none a wrong one, the page stood still, and nothing was saved").toEqual([all(is.above), 0, true, 0]);
}, 60_000);

const none = ({ of }: { of: number }) => ({ of, right: 0, wrong: 0 }), file = (n: number): string => `_capacitor_file_/vault/${nameOf(n)}?1`, waits = (ask: Ask): Promise<void> => ask("rest", 2000);
const left = (is: Is) => {
	expect([is.under, is.whole.wrong, is.later.under, is.later.wrong], "no line under the picture, and no wrong one").toEqual([none(is.under), 0, none(is.under), 0]);
	expect(is.later.met.drawn, "no try after the last").toEqual(is.met.drawn);
	still(is);
};

it.each([50, 150, 300])("a picture near the note's top that takes %i ms to come the first time: the old ink under it has its lines after it came, all by themselves", async (ms) => {
	const is = await opened(`comes after ${ms}`, [5], ms, { how: "with the row" });
	expect([is.under, is.whole.wrong], "each its own line, and none a wrong one").toEqual([all(is.under), 0]);
	expect(is.met.ours, "the plugin's own images asked for this file alone, once").toEqual([file(5)]);
	expect(is.within, "from the opening until the last of them had its line, ms").toBeLessThan(3500);
	still(is);
}, 60_000);

it("a picture near the note's top that takes 150 ms to come the first time, in a note whose file does not say how wide its text is: the old ink under it gets no line; a stroke of the pen gives the note its width, and each has its own", async () => {
	const is = await opened("comes after 150, no width", [5], 150, { how: "with the row" }, async (ask) => { await ask("mark", "alone", ""); await ask("rest", 2500); }, undefined, 266, "", {}, false);
	expect([is.under, is.whole.wrong], "no line at rest").toEqual([none(is.under), 0]);
	expect([is.later.under, is.later.wrong], "with the stroke each its own line, and none a wrong one").toEqual([all(is.later.under), 0]);
	still(is);
}, 60_000);

it("a picture whose row has another image element each time it is drawn: the browser still has the file, and the old ink under it has its lines", async () => {
	const is = await opened("another element", [5], 150, { how: "with the row", anew: true });
	expect([is.under, is.whole.wrong, is.met.ours], "each its own line, and none a wrong one; asked for once").toEqual([all(is.under), 0, [file(5)]]);
	still(is);
}, 60_000);

it("a picture in row 150 that was never on the screen, behind a list's mark: the editor has it 100 px high before the reading and after it, and no old ink under it gets a line", async () => {
	const is = await opened("row 150, in a list", [150], 50, { how: "with the row" }, waits, undefined, 266, "- ");
	expect([listed(is), is.stands, is.met.drawn], "premise: the app's guess, before and after, and never drawn").toEqual([["a plain row", 100], 100, {}]);
	expect(is.first, "the lines of the old strokes on rows 453 and 461").toEqual([null, null]);
	left(is);
}, 60_000);

it("a picture in row 150 that was never on the screen, alone on its line: 100 px high in the editor's list before the reading, as high as it is after it, and each old stroke has its own row's line", async () => {
	const is = await opened("row 150, alone", [150], 50, { how: "with the row" });
	expect([listed(is), is.stands], "in the editor's list").toEqual([["a plain row", 100], 266]);
	expect([is.first, is.under, is.whole.wrong], "the old strokes on rows 453 and 461, all under the picture, and none a wrong one").toEqual([[453, 461], all(is.under), 0]);
	still(is);
}, 60_000);

it("a picture that another plugin makes 24 px higher right after it was first drawn, once and for good: the old ink under it has its lines by the height it has then", async () => {
	const is = await opened("24 px more", [5], 150, { how: "with the row", more: 24 }, undefined, undefined, 290);
	expect([is.stands, is.under, is.whole.wrong], "as high as it is by then, each stroke its own line, and none a wrong one").toEqual([290, all(is.under), 0]);
	still(is);
}, 60_000);

it("a picture that another plugin makes 24 px higher anew right after each drawing, a known limit: it is read as high as it was drawn, and the old ink under it can get the line of a row or two further down", async () => {
	const is = await opened("24 px more, each time", [5], 150, { how: "with the row", more: 24, each: true }, undefined, undefined, 290);
	expect([453, 461].map((own, i) => { const line = is.first[i] ?? own; return line >= own && line <= own + 2; }), "the lines of the old strokes on rows 453 and 461").toEqual([true, true]);
	still(is);
}, 60_000);

it("two pictures above, each 150 ms on its way: the ink under both has its lines", async () => {
	const is = await opened("two", [5, 205], 150, { how: "with the row" });
	expect([is.under, is.whole.wrong], "each its own line, and none a wrong one").toEqual([all(is.under), 0]);
	expect(is.met.ours, "one image of the plugin's own for each").toEqual([file(5), file(205)]);
	still(is);
}, 60_000);

it("a picture that never comes: no ink under it gets a line, and it is tried a few times and no more", async () => {
	const is = await opened("never", [605], null, { how: "with the row" }, waits);
	left(is);
	expect(is.met.drawn[nameOf(605)] ?? 0, "how often it was drawn").toBeLessThanOrEqual(6);
}, 60_000);

it("a picture that never comes, and a pen that writes on between the tries: they are not counted anew by a stroke", async () => {
	const is = await opened("never, and a pen", [605], null, { how: "with the row" }, async (ask) => { for (let i = 0; i < 8; i++) { await ask("mark", "alone", ""); await ask("rest", 550); } await waits(ask); }, 700);
	expect([is.later.under, is.later.wrong], "no line under the picture, and no wrong one").toEqual([none(is.under), 0]);
	expect(is.later.met.drawn[nameOf(605)] ?? 0, "how often it was drawn").toBeLessThanOrEqual(6);
}, 60_000);

it("a picture whose row makes its image 200 ms late each time it is drawn: no ink under it gets a line", async () => left(await opened("late each time", [605], 0, { how: "late", late: 200 }, waits)), 60_000);
it("a picture whose row makes its image a task later than itself: no ink under it gets a line", async () => left(await opened("a task later", [605], 0, { how: "a task later" }, waits)), 60_000);
it("a picture that stands at another height the next time it is drawn: no ink under it gets a line", async () => left(await opened("another height", [605], 50, { how: "with the row", high: [266, 266, 150] }, waits)), 60_000);

it("a picture from the web: the plugin asks for nothing, and no ink under it gets a line", async () => {
	const is = await opened("web", [605], 50, { how: "with the row", web: true }, waits);
	left(is);
	expect(is.later.met.ours, "addresses the plugin's own images have asked for").toEqual([]);
}, 60_000);

const THERE = { shown: true };
const stays = (is: Is) => { expect([is.painted > 100, is.gone], "frames painted, and those of them without a picture that was there").toEqual([true, 0]); still(is); };
it.each<[string, number[]]>([["a little above the pane", [680]], ["a little above the pane, and one near the top that nobody has seen,", [5, 680]]])("a picture %s: the old ink above has its lines, and the page stands still", async (where, at) => {
	const is = await opened(where, at, 50, { how: "with the row" }, undefined, undefined, 266, "", THERE);
	expect([is.above, is.whole.wrong], "each its own line, and none a wrong one").toEqual([all(is.above), 0]);
	expect(is.met.ours, "asked for: the one nobody has seen, and none that was there").toEqual(at.length > 1 ? [file(5)] : []);
	still(is);
}, 60_000);

it("a picture 700 px above the pane that the editor draws as the reading begins, by a hand that scrolls on: the old ink above has its lines", async () => {
	const is = await opened("700 px above", [651], 50, { how: "with the row" }, undefined, undefined, 266, "", { line: 680, far: 700 });
	expect(is.over, "premise: drawn 700 px above the pane").toBeGreaterThan(690);
	expect([is.above, is.whole.wrong, is.stands, is.writes], "each its own line, and none a wrong one; as high as it is in the editor's list, and nothing saved").toEqual([all(is.above), 0, 266, 0]);
}, 60_000);

it("a picture in the pane as the note is opened, and then the page is scrolled on: the rows above are read there", async () => {
	let after: Lines = {};
	const is = await opened("in the first pane, and then further down", [705], 50, { how: "with the row" }, async (ask) => { await ask("goes", 810); await ask("rest", 2500); after = await ask<Lines>("lines"); }, 3500), now = held(after, 1, 809);
	console.log(`SUM further down: ${JSON.stringify({ now, said: is.said })}`);
	expect([is.above, now.of > 30], "premise: nothing read beside the picture, and old ink above the later pane").toEqual([none(is.above), true]);
	expect(now, "each its own line, and none a wrong one").toEqual(all(now));
}, 60_000);

it.each<[string, number, Row]>([["in the pane", 702, { how: "with the row" }], ["from the web, a little above the pane", 680, { how: "with the row", web: true }]])("a picture %s: nothing is read, and it is not drawn anew", async (what, at, how) => {
	const is = await opened(what, [at], 50, how, waits, undefined, 266, "", THERE);
	expect([is.above, is.whole.wrong, is.later.met], "no line, nothing asked for, and the picture drawn once").toEqual([none(is.above), 0, { drawn: { [nameOf(at)]: 1 }, ours: [] }]);
	stays(is);
}, 60_000);

it("a picture a little above the pane that the app brings 200 ms late each time: no old ink gets another row's line, and the reading ends", async () => {
	const is = await opened("a little above, late each time", [680], 0, { how: "late", late: 200 }, waits, undefined, 266, "", THERE);
	expect([is.whole.wrong, is.later.wrong, is.later.met], "no wrong line, and not drawn anew any more").toEqual([0, 0, is.met]);
	still(is);
}, 60_000);
