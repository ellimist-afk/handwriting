import { expect } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";
import type { Exported, Page_ } from "./attachedInkExportPage";

export const WORD = "benzene", ROW = 430, BESIDE = 442;
export const LINES = Array.from({ length: 900 }, (_, i) => i < 3 ? ["---", "made: up", "---"][i]! : (i + 1 === ROW ? `Here ${WORD} is named.` : i % 18 === 8 ? `## Part ${(i + 10) / 18}` : `Line ${i + 1} of the note.`));
export const NOTE = LINES.join("\n");
export const WRITTEN = [["tied", ROW, 500], ["tiedOld", ROW, 620], ["free", ROW, 740], ["up", 255, 500], ["down", 285, 500]] as const;
export type Key = (typeof WRITTEN)[number][0] | "beside";
export const COLOURS: Record<Key, string> = { tied: "#a01010", tiedOld: "#800080", free: "#1020c0", up: "#604000", down: "#005070", beside: "#1a1a1a" };
const EXTRA_CSS = `body { --size-4-8: 32px; --file-margins: 0; --file-folding-offset: 0px; margin: 0; background: #fff; }
.markdown-source-view.mod-cm6 .cm-content>*{margin:0!important;display:block}
.cm-content>.cm-line{padding:0}
.cm-line.part-heading{font-size:16px;font-weight:600;line-height:20.3px;border-bottom:1px solid #ccc}
.cm-line.code-row{font-size:8.75px;line-height:13.1px}
.cm-line.box-row{line-height:24px}`;
const here = (f: string) => fileURLToPath(new URL(f, import.meta.url));

export type Ask = <T = void>(what: string, ...a: unknown[]) => Promise<T>;
export type Ids = Partial<Record<Key, string>>;
let browser: Browser, script = "";

export async function start() {
	script = (await build({ entryPoints: [here("./attachedInkExportPage.ts")], bundle: true, write: false, format: "iife", platform: "browser", logLevel: "error", alias: { obsidian: here("./iphoneObsidianStub.ts") } })).outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true, ignoreDefaultArgs: ["--hide-scrollbars"] });
}
export const stop = () => browser?.close();

export async function opened<T>(note: string, json: string, then: (page: Page, ask: Ask) => Promise<T>, { width = 1500, parse = false, pane = 1400, canvas = true, box = true } = {}): Promise<T> {
	const context = await browser.newContext({ viewport: { width, height: 1100 }, deviceScaleFactor: 2, hasTouch: true });
	try {
		const page = await context.newPage(), errors: string[] = [], ask: Ask = <T>(what: string, ...a: unknown[]): Promise<T> => page.evaluate(([what, a]) => (window as any).ax[what](...a), [what, a] as const) as Promise<T>;
		page.on("pageerror", (e) => errors.push(String(e.message).slice(0, 200)));
		await page.setContent('<!doctype html><body class="theme-light"></body>');
		await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS + EXTRA_CSS });
		await page.addScriptTag({ content: script });
		expect(await ask("open", note, json, parse, pane, canvas, box), "premise: all its ink has come, Infinite canvas is on or off").toEqual({ strokes: json ? JSON.parse(json).strokes.length : 0, canvas });
		const out = await then(page, ask);
		expect(errors, "page errors").toEqual([]);
		return out;
	} finally { await context.close(); }
}
export async function zoomOut(page: Page) {
	const cdp = await page.context().newCDPSession(page), pair = (spread: number) => [-1, 1].map((side, i) => ({ id: i + 1, x: 700 + side * 0.4 * spread, y: 540 + side * 0.3 * spread, radiusX: 11, radiusY: 11, force: 1 }));
	const touch = (type: "touchStart" | "touchMove" | "touchEnd", touchPoints: ReturnType<typeof pair>) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints });
	await touch("touchStart", pair(520));
	for (let i = 1; i <= 24; i++) { await touch("touchMove", pair(520 - 390 * i / 24)); await page.waitForTimeout(12); }
	await touch("touchEnd", []);
	await page.waitForTimeout(3000);
}
export async function pan(page: Page, px: number) {
	const cdp = await page.context().newCDPSession(page), at = (y: number) => [{ id: 7, x: 700, y, radiusX: 11, radiusY: 11, force: 1 }];
	await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: at(700) });
	for (let i = 1; i <= 20; i++) { await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: at(700 - px * i / 20) }); await page.waitForTimeout(16); }
	await page.waitForTimeout(200);
	await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}
export const write = (note: string, lines: readonly number[] = WRITTEN.map(([, row]) => row)) => opened(note, "", async (page, ask) => {
	const made: Ids = {};
	await ask("readPast", ROW);
	for (const [key, row, dx] of WRITTEN) { await ask("jump", row); made[key] = (await ask<string[]>("pen", row, dx))[0]!; }
	await page.waitForTimeout(2000);
	const records = [await ask<object>("jump", ROW).then(() => ask<object>("record", "group-1", WORD, made.tied)), await ask<object>("record", "group-2", WORD, made.tiedOld)];
	const kept = JSON.parse(await ask<string>("file")) as { strokes: { id: string; color: string; gen?: unknown; lineAnchor?: { line: number } }[]; attachments?: unknown[] };
	expect(WRITTEN.map(([key]) => kept.strokes.find((s) => s.id === made[key])?.lineAnchor?.line), "premise: the line each stroke is filed on").toEqual(lines);
	for (const [key] of WRITTEN) {
		const s = kept.strokes.find((s) => s.id === made[key])!;
		s.color = COLOURS[key]; delete s.gen;
		if (key === "tiedOld") delete s.lineAnchor;
	}
	kept.attachments = records;
	return { json: JSON.stringify(kept), made };
});

export const r2 = (v: number) => Math.round(v * 100) / 100;
export function middlesByColour(what: "svg" | "pdf", text: string): Map<string, number> {
	const ys = new Map<string, number[]>(), put = (colour: string, more: number[]) => ys.set(colour, [...(ys.get(colour) ?? []), ...more]);
	if (what === "svg") for (const [, colour, d] of text.matchAll(/fill="(#[0-9a-f]{6})" fill-rule="nonzero"(?:><path)? d="([^"]*)"/g)) put(colour!, [...d!.matchAll(/[ML] ?-?[\d.]+[ ,](-?[\d.]+)/g)].map((m) => Number(m[1])));
	else for (const run of text.split(/(?=(?<![\d.])[\d.]+ [\d.]+ [\d.]+ rg )/).slice(1)) put(`#${run.split(" ").slice(0, 3).map((v) => Math.round(Number(v) * 255).toString(16).padStart(2, "0")).join("")}`, [...run.matchAll(/ (-?[\d.]+) l\b/g)].map((m) => Number(m[1])));
	return new Map([...ys].filter(([, v]) => v.length > 0).map(([colour, v]) => [colour, r2((Math.min(...v) + Math.max(...v)) / 2)]));
}
export const heightsIn = (what: "svg" | "pdf", text: string): Partial<Record<Key, number>> => {
	const found = middlesByColour(what, text), near = (a: string, b: string) => [1, 3, 5].every((i) => Math.abs(parseInt(a.slice(i, i + 2), 16) - parseInt(b.slice(i, i + 2), 16)) < 6);
	return Object.fromEntries((Object.keys(COLOURS) as Key[]).flatMap((k) => { const hit = [...found].find(([colour]) => near(colour, COLOURS[k])); return hit ? [[k, hit[1]]] : []; }));
};
export function judged(name: string, what: "svg" | "pdf", e: Exported, keys: Key[], right: (number | null)[]) {
	const y = heightsIn(what, e.file), of = (at: (k: Key, i: number) => number | null | undefined) => Object.fromEntries(keys.map((k, i) => [k, r2((at(k, i) ?? NaN) - right[i]!)]));
	const now = of((k) => y[k]), today = of((_, i) => e.today[i]), span = (o: Record<string, number>) => { const v = keys.map((k) => o[k]!); return r2(Math.max(...v) - Math.min(...v)); };
	console.log(`LOOK ${name} | ${what} | ${JSON.stringify({ ms: e.ms, moved: e.moved, writes: e.writes, same: e.same, said: e.said, off: now, apart: span(now), offUnread: today, apartUnread: span(today), before: e.before, after: e.after, later: e.later })}`);
	return { now, today, apart: span(now), unread: span(today) };
}
export function quiet(e: Exported, paper = 256, guessed = false) {
	const rest = ({ y: _y, paper: _paper, text: _text, drawnTo: _to, onRecord: _on, ...p }: Page_) => p;
	expect([rest(e.after), rest(e.later)], "the first row, the sideways scroll, the selection, the focus, the zoom and how the theme scrolls, right after the export and a second later").toEqual([rest(e.before), rest(e.before)]);
	if (e.before.row > 0) expect([e.moved, Math.abs(e.after.y - e.before.y), Math.abs(e.later.y - e.before.y)].map((d) => d <= 0.5), `the rows in the pane stay, px: ${e.moved}, ${e.after.y} and ${e.later.y} for ${e.before.y}`).toEqual([true, true, true]);
	expect([e.writes, e.same, e.memory[1]], "[pages saved, the ink file as it was, in memory each stroke and its line's number as they were]").toEqual([0, true, true]);
	expect(e.later.onRecord, "the rows on record as read: none that the pane itself does not show or had not read").toBeLessThanOrEqual(Math.max(e.before.onRecord, e.before.drawnTo, e.later.drawnTo));
	expect(Math.max(e.after.paper, e.later.paper) - e.before.paper, "px of paper more").toBeLessThanOrEqual(paper);
	if (!guessed) expect([e.after.text, e.later.text].filter((text) => text < e.before.text - 1), `the text's height, px, where it is lower than the ${e.before.text} before`).toEqual([]);
}
export const inkStays = (e: Exported) => expect(Math.max(...e.ink.flatMap((now) => now.map((y, i) => Math.abs((y ?? NaN) - (e.ink[0]![i] ?? NaN))))), "how far a stroke stands off its place on the screen after the export, px").toBeLessThanOrEqual(RIGHT);
export function unread(name: string, e: Exported, why: string) {
	console.log(`LOOK ${name} | ${JSON.stringify({ ...e, file: undefined })}`);
	expect([e.plain, e.scrolls, e.sent], "[the file to the letter as without the reading, the page's scrolls, transactions sent to the editor]").toEqual([true, [], 0]);
	expect(e.said, "what the console says").toEqual([`Handwriting: the rows above the ink were not read for the export: ${why}`]);
	expect(e.memory[0], "all of the ink in memory as it was, right after the export").toBe(true);
	quiet(e, 0);
}
export const shown = async (ask: Ask, keys: Key[], made: Ids) => { await ask("readPast", BESIDE); await ask("jump", ROW); return ask<(number | null)[]>("screen", keys.map((k) => made[k]!)); };
export const KEYS = WRITTEN.map(([key]) => key as Key), RIGHT = 1;
