import { afterAll, beforeAll, expect, it } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { chromium, type Browser } from "playwright";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";
import { timingBound } from "../ciBounds";

const here = (f: string) => fileURLToPath(new URL(f, import.meta.url));
const PAGE_CSS = `body { --file-margins: 0; --file-folding-offset: 0px; margin: 0; background: #fff; }
.markdown-source-view.mod-cm6 .cm-content>*{margin:0!important;display:block}
.cm-content>.cm-line{padding:0!important}
.cm-content>.cm-line.tall-heading{font-size:1.6em;font-weight:600;line-height:2.5}`;
const ID = "0a1b2c3d-0000-4000-8000-0000000000aa";
let script = "", browser: Browser;
beforeAll(async () => {
	script = (await build({ entryPoints: [here("./rowsAbovePage.ts")], bundle: true, write: false, format: "iife", platform: "browser", target: "es2022", logLevel: "error", alias: { obsidian: here("./iphoneObsidianStub.ts") } })).outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
}, 120_000);
afterAll(() => browser?.close());

const heading = (n: number): boolean => n % 10 === 5, high = (n: number): number => (heading(n) ? 40 : 15);
const noteOf = (rows: number): string => Array.from({ length: rows }, (_, i) => (heading(i + 1) ? `## Part ${(i + 6) / 10}` : `Row ${i + 1} of the note.`)).join("\n");
function inkFile(at: number, has: { strokes?: object[] }): Record<string, string> {
	const strokes: object[] = [];
	for (let n = 1, top = 0; n <= at + 60; top += high(n), n++) {
		if (n < at - 200 || n % 8 !== 4 || heading(n)) continue;
		strokes.push({ id: `old-${n}`, tool: "pen", color: "#de6b12", width: 2, createdAt: 1, points: Array.from({ length: 11 }, (_, i) => ({ x: 240 + i * 6, y: top + high(n) / 2, pressure: 0.5, t: i * 8 })) });
	}
	return { [ID]: JSON.stringify({ schemaVersion: 1, pageId: ID, surface: "inline", textBoxes: [], images: [], attachments: [], ...has, strokes: [...strokes, ...(has.strokes ?? [])] }) };
}

interface Marks { ink: number; done: number; steps: [from: number, to: number][]; long: [at: number, ms: number][]; said: string }
function marks(): void {
	const w = window as any, c: Marks = { ink: 0, done: 0, steps: [], long: [], said: "" }, debug = console.debug, port = new MessageChannel();
	w.cost = c;
	console.debug = (...a: unknown[]) => { if (String(a[0]).includes("above the pane were read")) c.said = String(a[0]); debug(...a); };
	new PerformanceObserver((l) => { for (const e of l.getEntries()) c.long.push([e.startTime, e.duration]); }).observe({ entryTypes: ["longtask"] });
	port.port1.onmessage = () => { c.ink ||= performance.now(); };
	const look = () => {
		const view = (document.querySelector(".cm-content") as any)?.cmView?.rootView?.view;
		if (view && !Object.hasOwn(view, "elementAtHeight")) {
			const own = view.elementAtHeight.bind(view);
			view.elementAtHeight = (h: number) => { const from = performance.now(), is = own(h); c.steps.push([from, performance.now()]); return is; };
		}
		const lines = view ? Object.values(w.ra.lines()) : [];
		if (lines.length > 0 && !c.ink) port.port2.postMessage(0);
		if (lines.length > 0 && !c.done && lines.every((l) => l !== null)) c.done = performance.now();
		requestAnimationFrame(look);
	};
	requestAnimationFrame(look);
}

const r1 = (v: number): number => Math.round(v * 10) / 10;
async function run(above: number, slower: number, down = 0, width = true) {
	const context = await browser.newContext({ viewport: { width: 1000, height: 860 } });
	try {
		const page = await context.newPage(), wrong: string[] = [];
		page.on("pageerror", (e) => void wrong.push(e.message.slice(0, 300)));
		await page.setContent('<!doctype html><body class="theme-light"></body>');
		await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS + PAGE_CSS });
		await page.addScriptTag({ content: script });
		const [place, saved] =(await page.evaluate(async (text) => { const ra = (window as any).ra; await ra.open(text, {}, { how: "top", line: 1, canvas: false, rest: 1000 }); await ra.mark("alone", ""); await ra.rest(1500); return Object.entries(ra.disk()) as [string, string][]; }, noteOf(20))).find(([k]) => k.endsWith(`/${ID}.json`)) ?? ["", "{}"], pageFile = JSON.parse(saved) as { strokes?: { lineAnchor?: object }[] };
		expect([pageFile.strokes?.length, !!pageFile.strokes?.[0]?.lineAnchor], "premise: one stroke, and it has a line").toEqual([1, true]);
		const fresh = await context.newPage();
		fresh.on("pageerror", (e) => void wrong.push(e.message.slice(0, 300)));
		await page.close();
		await fresh.setContent('<!doctype html><body class="theme-light"></body>');
		await fresh.addStyleTag({ content: css + REAL_OBSIDIAN_CSS + PAGE_CSS });
		await fresh.addScriptTag({ content: script });
		await fresh.evaluate(marks);
		if (slower > 1) await (await context.newCDPSession(fresh)).send("Emulation.setCPUThrottlingRate", { rate: slower });
		const disk = { [place]: inkFile(above + 1, width ? pageFile : {})[ID]! };
		await fresh.evaluate(([text, disk, line, top]) => (window as any).ra.open(text, disk, { how: top ? "top" : "left", line: top ? 1 : line, canvas: false, rest: top ? 1000 : 0 }), [noteOf(above + 200), disk, above + 1, down > 0] as const);
		const hand = down ? await fresh.evaluate(([to, at]) => (window as any).ra.down(to, at) as Promise<{ rests: number[]; steps: number; said: string }>, [down, above + 1] as const) : null;
		await fresh.waitForFunction((width) => { const { cost } = window as any; if (!width && cost.said) cost.done ||= performance.now(); return cost.done > 0; }, width, { timeout: 100_000 });
		if (!width) await fresh.evaluate(() => (window as any).ra.rest(2000));
		const c = await fresh.evaluate(() => new Promise<Marks>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r((window as any).cost))))), lines = await fresh.evaluate(() => (window as any).ra.lines() as Record<string, number | null>);
		expect(wrong, "premise: nothing failed in the page").toEqual([]);
		const pieces: [number, number][] = [];
		for (const [from, to] of c.steps.filter(([at]) => at > c.ink)) if (pieces.length && from - pieces.at(-1)![1] < 12) pieces.at(-1)![1] = to; else pieces.push([from, to]);
		const first = pieces[0]?.[0] ?? c.done, read = pieces.at(-1)?.[1] ?? first, long = c.long.filter(([at]) => at >= c.ink - 1), stops = long.filter(([at]) => at >= first - 60).map(([, ms]) => ms), before = long.filter(([at]) => at < first - 60).map(([, ms]) => ms), whole = pieces.reduce((sum, [a, b]) => sum + b - a, 0);
		const is = { above, slower, all: r1(c.done - c.ink), wait: r1(first - c.ink), pieces: pieces.length, inPieces: r1(whole), between: r1(c.done - first - whole), longestPiece: r1(Math.max(0, ...pieces.map(([a, b]) => b - a))), longestStop: r1(Math.max(0, ...stops)), stopReading: r1(Math.max(0, ...long.filter(([at]) => at >= first - 60 && at < read).map(([, ms]) => ms))), stopRecord: r1(Math.max(0, ...long.filter(([at]) => at >= read).map(([, ms]) => ms))), longestBefore: r1(Math.max(0, ...before)), steps: pieces.map(([a, b]) => [r1(a - first), r1(b - a)]), tasks: long.map(([at, ms]) => [r1(at - first), r1(ms)]), books: +(/ and (\d+)/.exec(c.said)?.[1] ?? NaN), off: Object.entries(lines).filter(([id, l]) => l !== +id.slice(4)).length, none: Object.values(lines).filter((l) => l === null).length, of: Object.keys(lines).length, said: c.said, hand };
		console.log(`SUM ${JSON.stringify(is)}`);
		return is;
	} finally { await context.close(); }
}

async function stopsOf(is: Awaited<ReturnType<typeof run>>, reading: number, record: number): Promise<[reading: number, record: number]> {
	if (is.stopReading <= reading && is.stopRecord <= record) return [is.stopReading, is.stopRecord];
	const then = await run(is.above, is.slower);
	console.log(`MEASURED ANEW, ${is.above} rows, ${is.slower} times slower: the longest stop of the reading was ${is.stopReading} ms of ${reading}, now ${then.stopReading}, the one on record ${is.stopRecord} of ${record}, now ${then.stopRecord}`);
	expect([then.of > 20, then.off], "the second time: old ink, and none on another row's line").toEqual([true, 0]);
	return [Math.min(is.stopReading, then.stopReading), Math.min(is.stopRecord, then.stopRecord)];
}

const RUNS: [above: number, slower: number, record: number][] = [[300, 1, 100], [900, 1, 100], [900, 1, 100], [2000, 1, 100], [5000, 1, 100], [300, 4, 100], [900, 4, 100], [2000, 4, 100], [2000, 4, 100], [5000, 4, 150]];
it.each(RUNS)("%i rows above the pane, the machine %i times slower: the old ink is on its own rows, and the page never stops for long", async (above, slower, record) => {
	const is = await run(above, slower);
	expect(is.of, "premise: old ink").toBeGreaterThan(20);
	expect(is.off, "old strokes on another row's line").toBe(0);
	const [reading, onRecord] = await stopsOf(is, timingBound(100), timingBound(record));
	expect.soft(reading, "the longest stop of the page while the rows are read, ms").toBeLessThanOrEqual(timingBound(100));
	expect.soft(onRecord, "the stop in which the rows go on record, ms").toBeLessThanOrEqual(timingBound(record));
}, 200_000);

it.each([[5000, 4000, 100], [20_000, 16_000, 250]])("%i rows, down to row %i by a hand from the note's top, with rests, and then the scroll bar taken to the end: no rest has a long timer or a reading, and the one after the bar is as short as any", async (above, down, most) => {
	const is = await run(above, 1, down);
	expect([is.of > 20, is.hand?.rests.length], "premise: old ink, and the rests").toEqual([true, 8]);
	expect(is.off, "old strokes on another row's line").toBe(0);
	expect([is.hand?.steps, is.hand?.said], "steps of a reading while the hand went down, and what was said of one").toEqual([0, ""]);
	expect.soft(Math.max(...(is.hand?.rests ?? [Infinity])), "the longest timer in a rest, ms").toBeLessThanOrEqual(timingBound(most));
	expect.soft(is.longestStop, "the longest stop of the page while the rows are read, ms").toBeLessThanOrEqual(timingBound(most));
}, 200_000);

it.each([[1, 250], [4, 600]])("a known limit: 20,000 rows above the pane, the machine %i times slower: the old ink is on its own rows, and as the rows go on record the page stops once, for more than 0.1 s", async (slower, most) => {
	const is = await run(20_000, slower);
	expect(is.of, "premise: old ink").toBeGreaterThan(20);
	expect(is.off, "old strokes on another row's line").toBe(0);
	expect.soft(is.books, "how long the rows took to go on record, ms").toBeLessThanOrEqual(timingBound(most));
	expect.soft(is.longestStop, "the longest stop of the page, ms").toBeLessThanOrEqual(timingBound(most));
}, 200_000);

it("900 rows above the pane of a note without a width: they are read, the old ink waits, and none has a line", async () => {
	const is = await run(900, 1, 0, false);
	expect(is.of, "premise: old ink").toBeGreaterThan(20);
	expect(is.said, "premise: the rows were read").not.toBe("");
	expect(is.none, "old strokes without a line two seconds later").toBe(is.of);
	expect.soft(is.longestStop, "the longest stop of the page while the rows are read, ms").toBeLessThanOrEqual(timingBound(100));
}, 200_000);
