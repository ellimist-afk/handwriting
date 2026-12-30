import { afterAll, beforeAll, expect, it } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";

const EXTRA_CSS = `body { --file-margins: 32px 32px; margin: 0; background: #fff; }
.view-content>.markdown-source-view.mod-cm6>.cm-editor>.cm-scroller{padding:var(--file-margins)}`;
const TEXT = Array.from({ length: 400 }, (_, i) => `line ${i + 1} of one row`).join("\n");
const HEADED = Array.from({ length: 120 }, (_, i) => `# heading ${i + 1}\n${"words that fill a paragraph over some rows ".repeat(16)}${i + 1}\nline ${i + 1} of one row`).join("\n");
let script = "", browser: Browser;

beforeAll(async () => {
	const b = await build({ entryPoints: [fileURLToPath(new URL("./zoomFirstWordPage.ts", import.meta.url))], bundle: true, write: false, format: "iife", platform: "browser",
		alias: { obsidian: fileURLToPath(new URL("./iphoneObsidianStub.ts", import.meta.url)) } });
	script = b.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true, ignoreDefaultArgs: ["--hide-scrollbars"] });
}, 120_000);
afterAll(() => browser?.close());

async function open(source: boolean, text: string, saved: string | null, id: string | null): Promise<Page> {
	const context = await browser.newContext({ viewport: { width: 1440, height: 960 }, deviceScaleFactor: 2, hasTouch: true }), page = await context.newPage();
	await page.setContent(`<!doctype html><body class="theme-light"></body>`);
	await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS + EXTRA_CSS });
	await page.addScriptTag({ content: script });
	await zf(page, "mount", { source, text, page: saved, id });
	return page;
}
const zf = <T>(page: Page, name: string, ...args: unknown[]) => page.evaluate(([n, a]) => (window as any).zf[n as string](...(a as unknown[])), [name, args] as const) as Promise<T>;

type Read = { k: number; line: number; store: number; saved: number | null; strokes: number; painted: number | null; text: string; page: string; id: string };
type Landed = { ms: number; waits: boolean; preview: boolean; k: number; pan: number; scroll: number };
type Fingers = { close: number; spread: number; up?: number };
const IN: Fingers = { close: 200, spread: 432 }, OUT: Fingers = { close: 420, spread: 195 };
type Case = { name: string; headed?: true; scroll?: number; by: Fingers | "the bar" | "the bar twice" | "the wheel"; zoom: number; write: "before" | "held" | "soon" | "after" };
const FIRST: Case[] = [
	{ name: "100 to 200 percent at the note's top, the write while the fingers are down", by: IN, zoom: 2, write: "held" },
	{ name: "100 to 50 percent at the note's top, the write after the lift", by: OUT, zoom: 0.5, write: "after" },
	{ name: "the page moved up 250 px at 100 percent at the note's top, the write while the fingers are down", by: { close: 240, spread: 257, up: 250 }, zoom: 1, write: "held" },
	{ name: "100 to 200 percent 3000 px down, the write while the fingers are down", scroll: 3000, by: IN, zoom: 2, write: "held" },
];
const LIVE: Case[] = [
	...FIRST,
	{ name: "to 200 percent under headings 3000 px down, the write while the fingers are down", headed: true, scroll: 3000, by: IN, zoom: 2, write: "held" },
	{ name: "100 to 50 percent 3000 px down, the write while the fingers are down", scroll: 3000, by: OUT, zoom: 0.5, write: "held" },
	{ name: "100 to 200 percent at the note's top, the write before the fingers", by: IN, zoom: 2, write: "before" },
	{ name: "zoomed out by the wheel at the note's top, the write while it runs", by: "the wheel", zoom: 0.4, write: "held" },
];
const SOURCE: Case[] = [
	...FIRST,
	{ name: "one step out by the zoom bar at the note's top, then the write", by: "the bar", zoom: 0.8, write: "soon" },
	{ name: "two steps out by the zoom bar at the note's top, then the write", by: "the bar twice", zoom: 0.64, write: "soon" },
	{ name: "100 to 75 percent at the note's top, the write soon after the lift", by: { close: 420, spread: 300 }, zoom: 0.77, write: "soon" },
	{ name: "100 to 50 percent at the note's top, the write while the fingers are down", by: OUT, zoom: 0.5, write: "held" },
	{ name: "zoomed out by the wheel at the note's top, the write while it runs", by: "the wheel", zoom: 0.4, write: "held" },
	{ name: "the page pulled down 200 px at the note's top, the write while it springs back", by: { close: 240, spread: 257, up: -200 }, zoom: 1, write: "soon" },
];

for (const [mode, cases] of [["Live Preview", LIVE], ["Source mode", SOURCE]] as const) it.each(cases)(`${mode}, $name: the first word stays on its line, saved and opened anew too`, async c => {
	const source = mode === "Source mode", page = await open(source, c.headed ? HEADED : TEXT, null, null);
	let again: Page | null = null;
	try {
		if (c.scroll) await zf(page, "scroll", c.scroll);
		const x = 500, y = 460, text = await zf<string>(page, "lineAt", y + 30);
		await zf(page, "write", text);
		const drawn = await zf<Read>(page, "read", text), cdp = await page.context().newCDPSession(page);
		let landed = c.write === "before" ? await zf<Landed>(page, "land") : null;
		if (typeof c.by === "object") {
			const { close, spread, up = 0 } = c.by;
			const touch = (type: "touchStart" | "touchMove", part: number) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: [-1, 1].map((side, i) => {
				const apart = close + (spread - close) * (up ? Math.min(1, part * 6) : part);
				return { id: i + 1, x: x + side * 0.4 * apart, y: y - up * part + side * 0.3 * apart, radiusX: 11, radiusY: 11, force: 1 };
			}) });
			await touch("touchStart", 0);
			for (let i = 1; i <= 24; i++) { await touch("touchMove", i / 24); await zf(page, "frame"); }
			if (c.write === "held") landed = await zf<Landed>(page, "land");
			await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
		} else if (c.by === "the wheel") await zf(page, "wheel", x, y);
		else for (let i = 0; i < (c.by === "the bar" ? 1 : 2); i++) { await zf(page, "bar", 0.8); await zf(page, "rest", 250); }
		if (c.write === "after") await zf(page, "rest", 500);
		landed ??= await zf<Landed>(page, "land");
		await zf(page, "rest", 1200);
		const end = await zf<Read>(page, "read", text);
		again = await open(source, end.text, end.page, end.id);
		if (c.scroll) await zf(again, "scroll", c.scroll);
		const anew = await zf<Read>(again, "read", text), want = drawn.store + anew.line - drawn.line;
		const where = JSON.stringify({ line: text, drawn: drawn.store, want, landed, k: end.k, store: end.store, saved: end.saved, painted: end.painted, anew: anew.store, anewPainted: anew.painted });
		console.info(`WORD ${mode}, ${c.name}: the write came ${landed.ms} ms after the stroke`);
		expect(landed.waits, `premise: the editor waited for the write ${where}`).toBe(true);
		if (source) expect(landed.ms, `premise: the write came within the 3 s the editor waits for it ${where}`).toBeLessThan(3000);
		expect(landed.preview, `premise: the page was held at the write, or not ${where}`).toBe(c.write === "held");
		expect(Math.abs(end.k / c.zoom - 1), `premise: the zoom ${where}`).toBeLessThan(0.1);
		expect(end.strokes, "premise: one stroke").toBe(1);
		expect(Math.abs(end.store - want), `the word's place in the store ${where}`).toBeLessThan(1);
		expect(Math.abs(end.saved! - want), `the word's place in the page saved ${where}`).toBeLessThan(1);
		expect(Math.abs(end.painted ?? Infinity), `the painted word against its line ${where}`).toBeLessThan(4 * Math.max(1, end.k));
		expect(Math.abs(anew.store - want), `the word's place after a new open ${where}`).toBeLessThan(1);
		expect(Math.abs(anew.painted ?? Infinity), `the painted word against its line after a new open ${where}`).toBeLessThan(4);
	} finally { await page.context().close(); await again?.context().close(); }
}, 60_000);
