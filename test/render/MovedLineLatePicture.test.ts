import { afterAll, beforeAll, expect, it } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { chromium, type Browser } from "playwright";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";
import type { Disk, Stands } from "./movedLinePage";
import type { Call } from "./movedLineRig";

const here = (f: string) => fileURLToPath(new URL(f, import.meta.url));
const EXTRA_CSS = `body { --file-margins: 0; --file-folding-offset: 0px; margin: 0; background: #fff; }
.markdown-source-view.mod-cm6 .cm-content>*{margin:0!important;display:block}
.cm-content>.cm-line{padding:0}
.cm-line.tall-heading{font-size:16px;font-weight:600;line-height:20.3px;border-bottom:1px solid #ccc}`;
let script = "", browser: Browser;
beforeAll(async () => {
	script = (await build({ entryPoints: [here("./movedLinePicturePage.ts")], bundle: true, write: false, format: "iife", platform: "browser", target: "es2022", logLevel: "error", alias: { obsidian: here("./iphoneObsidianStub.ts") } })).outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
}, 180_000);
afterAll(() => browser?.close());

const NOTE = "notes/short.md", ROW = 24, TOP = 5, ROWS = 30;
const START: Disk = { texts: { [NOTE]: Array.from({ length: ROWS }, (_, i) => (i % 10 === 9 ? `## Part ${(i + 1) / 10}` : `Row ${i + 1} of the note`)).join("\n") }, ids: { [NOTE]: "0a1b2c3d-0000-4000-8000-000000000003" }, ink: {}, local: {} };
const LOW = 24, HIGH = 150;
const ROW_HIGH = 15, AWAY = 12;

async function app<T>(disk: Disk, high: number, keeps: boolean, lines: number, then: (ml: Call) => Promise<T>): Promise<T> {
	const context = await browser.newContext({ viewport: { width: 1000, height: 860 } });
	try {
		const page = await context.newPage(), wrong: string[] = [];
		page.on("pageerror", (e) => void wrong.push(e.message));
		page.on("console", (m) => void (m.type() === "error" && m.text().includes("[handwriting]") && wrong.push(m.text())));
		await page.setContent('<!doctype html><body class="theme-light"></body>');
		await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS + EXTRA_CSS });
		await page.addScriptTag({ content: script });
		const ml: Call = <T>(what: string, ...a: unknown[]): Promise<T> => page.evaluate(([what, a]) => (window as any).ml[what](...a), [what, a] as const) as Promise<T>;
		await ml("pictures", high);
		const { drawn } = await ml<{ drawn: [number, number] }>("open", disk, NOTE, 15, false, false, 900, keeps, null);
		expect(drawn, "premise: the whole note is drawn").toEqual([1, lines]);
		const out = await then(ml);
		expect(wrong, "premise: nothing failed in the page").toEqual([]);
		return out;
	} finally { await context.close(); }
}

interface Cell {
	name: string;
	text: string;
	more: number;
	drawn: [end: number[], again: number[]];
	records: number;
	first?: (ml: Call) => Promise<unknown>;
	act: (ml: Call) => Promise<unknown>;
	then?: (ml: Call) => Promise<unknown>;
}
const PICTURE = { text: "\n![[pic.png]]", more: 1 };
const out = async (ml: Call): Promise<void> => expect(await ml<number>("zoom", 0.5), "premise: zoomed out").toBeCloseTo(0.5, 2);
const CELLS: Cell[] = [
	{ name: "a picture not loaded, the app closed 1 s after the typing", ...PICTURE, drawn: [[LOW, 0, ROW_HIGH], [HIGH, 0, HIGH]], records: 0, act: (ml) => ml("rest", 1000) },
	{ name: "a picture not loaded, the caret in another row, the app closed 3 s after the typing", ...PICTURE, drawn: [[LOW, 0, LOW], [HIGH, 0, HIGH]], records: 0, act: async (ml) => { await ml("caret", AWAY); await ml("rest", 3000); } },
	{ name: "a picture loaded 3 s after the typing, the caret still in its row, the app closed 3 s after that", ...PICTURE, drawn: [[HIGH, 0, ROW_HIGH], [HIGH, 0, HIGH]], records: 0, act: async (ml) => { await ml("rest", 3000); await ml("grow", HIGH); await ml("rest", 3000); } },
	{ name: "a picture loaded 3 s after the typing, the caret in another row, the app closed 3 s after that", ...PICTURE, drawn: [[HIGH, 0, HIGH], [HIGH, 0, HIGH]], records: 1, act: async (ml) => { await ml("rest", 3000); await ml("grow", HIGH); await ml("caret", AWAY); await ml("rest", 3000); } },
	{ name: "a callout, the caret in it, the app closed 3 s after the typing", text: "\n> [!note] A callout\n> with a row", more: 2, drawn: [[0, 0, ROW_HIGH], [0, 90, 0]], records: 0, act: (ml) => ml("rest", 3000) },
	{ name: "a callout with a picture not loaded, the caret in another row, the app closed 3 s after the typing", text: "\n> [!note] A callout\n> ![[pic.png]]", more: 2, drawn: [[0, 90, 0], [0, 90 + HIGH - LOW, 0]], records: 0, act: async (ml) => { await ml("caret", AWAY); await ml("rest", 3000); } },
	{ name: "a table, the caret in it, the app closed 3 s after the typing", text: "\n| one | two |\n| --- | --- |\n| 1 | 2 |", more: 3, drawn: [[0, 0, ROW_HIGH], [0, 130, 0]], records: 0, act: (ml) => ml("rest", 3000) },
	{ name: "a link with a long address, the caret in it, the app closed 3 s after the typing", text: `\n[the pages](https://example.org/${"a-long-address/".repeat(14)})`, more: 1, drawn: [[0, 0, 2 * ROW_HIGH], [0, 0, ROW_HIGH]], records: 0, act: (ml) => ml("rest", 3000) },
	{ name: "a row of words, 3 s later the note zoomed out to 50 percent, the app closed 3 s after that", text: "\nA row of words", more: 1, drawn: [[0, 0, ROW_HIGH], [0, 0, ROW_HIGH]], records: 1, act: (ml) => ml("rest", 3000), then: async (ml) => { await out(ml); await ml("rest", 3000); } },
	{ name: "a row of words typed in a pane at 50 percent, one at 100 percent beside it, the app closed 3 s after that", text: "\nA row of words", more: 1, drawn: [[0, 0, Math.round(ROW_HIGH / 2)], [0, 0, ROW_HIGH]], records: 0, first: async (ml) => { await ml("beside", 15); await out(ml); }, act: (ml) => ml("rest", 3000) },
];
const tieOf = (ink: string | null, id: string): string => {
	const a = (JSON.parse(ink ?? '{"strokes":[]}').strokes as any[]).find((s) => s.id === id)?.lineAnchor;
	return a ? `line ${a.line}, top ${Math.round(a.top * 10) / 10}, y ${Math.round(a.y * 10) / 10}${a.above === undefined ? "" : ", the text above it"}` : "no line";
};

async function walk(cell: Cell, keeps: boolean) {
	const row = ROW + cell.more, lines = ROWS + cell.more;
	const wrote = await app(START, HIGH, keeps, ROWS, async (ml) => {
		const id = await ml<string>("pen", ROW), place = await ml<number>("place", NOTE, id);
		await ml("rest", 1500); await ml("quit");
		return { id, place, left: await ml<Disk>("disk") };
	});
	const { id } = wrote;
	const typed = await app(wrote.left, LOW, keeps, ROWS, async (ml) => {
		const opened = await ml<number>("place", NOTE, id);
		await cell.first?.(ml);
		await ml("type", TOP, cell.text);
		await cell.act(ml);
		const place = await ml<number>("place", NOTE, id), drawn = await ml<number[]>("drawnHigh", TOP + 1);
		await cell.then?.(ml);
		await ml("quit");
		return { opened, place, drawn, left: await ml<Disk>("disk"), file: tieOf(await ml<string | null>("inkText", NOTE), id) };
	});
	const again = await app(typed.left, HIGH, keeps, lines, async (ml) => {
		const opened = await ml<number>("place", NOTE, id), drawn = await ml<number[]>("drawnHigh", TOP + 1), stands = await ml<Stands>("stands", id, row);
		await ml("pen", row + 2); await ml("rest", 1500);
		const place = await ml<number>("place", NOTE, id), file = tieOf(await ml<string | null>("inkText", NOTE), id);
		await ml("quit");
		return { opened, drawn, stands, place, file, left: await ml<Disk>("disk") };
	});
	const last = await app(again.left, HIGH, keeps, lines, (ml) => ml<number>("place", NOTE, id));
	const records = Object.keys(typed.left.local).length;
	console.log(`SUM ${cell.name}${keeps ? "" : ", nothing kept"} | WRITTEN at ${wrote.place} | STARTED ${typed.opened}; ENDED ${typed.place}; ${records} records; the file: ${typed.file} | STARTED AGAIN ${again.opened}, ${again.stands.under} px under the top of its row, on row ${again.stands.on}, line ${again.stands.line} | ONE MORE STROKE ${again.place}; the file: ${again.file} | STARTED ONCE MORE ${last}`);
	return { ends: typed.place, drawn: [typed.drawn, again.drawn], records, places: { "written": wrote.place, "started, before the typing": typed.opened, "started again": again.opened, "after one more stroke": again.place, "started once more": last } };
}
const near = (a: number, b: number): number => (Math.abs(a - b) <= 0.5 ? 0 : Math.round((a - b) * 10) / 10);

it.each(CELLS)("$name: the ink stands where it stood when the app is started again", async (cell) => {
	const [kept, none] = await Promise.all([walk(cell, true), walk(cell, false)]);
	expect.soft(kept.drawn, "premise: the picture and the block as high as asked, at the end and at the next start").toEqual(cell.drawn);
	const zero = Object.fromEntries(Object.keys(kept.places).map((k) => [k, 0]));
	expect.soft(Object.fromEntries(Object.entries(none.places).map(([k, v]) => [k, near(v, none.ends)])), "a device that keeps nothing: px from where it stood as the app ended").toEqual(zero);
	expect.soft(Object.fromEntries(Object.entries(kept.places).map(([k, v]) => [k, near(v, kept.ends)])), "px from where it stood as the app ended").toEqual(zero);
	expect.soft(near(kept.ends, none.ends), "px from the device that keeps nothing, as the app ended").toBe(0);
	expect.soft(kept.records, "this device keeps the typed line where every row stands as it will at the next start").toBe(cell.records);
}, 180_000);
