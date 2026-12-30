import { afterAll, beforeAll, it, type ExpectStatic } from "vitest";
import { build } from "esbuild";
import { chromium, type Browser } from "playwright";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";
import type { BlockKind, Mount } from "./regularNoteRoomPage";
import type { Letters, Middle, Reel, Rows } from "./zoomStepRowsPage";
import type { Saved } from "./zoomTextOutPage";

declare const process: { env: Record<string, string | undefined> };
const PLANT = process.env.HW_ROWS_PLANT ?? "", FOLLOW = "n.height *= by;";
const here = (f: string) => fileURLToPath(new URL(f, import.meta.url));
let script = "", browser: Browser;
beforeAll(async () => {
	if (!["", "near", "bare"].includes(PLANT)) throw new Error(`unknown HW_ROWS_PLANT ${PLANT}`);
	let planted = 0;
	script = (await build({ entryPoints: [here("./zoomStepRowsPage.ts")], bundle: true, write: false, format: "iife", platform: "browser", logLevel: "error", alias: { obsidian: here("./iphoneObsidianStub.ts") },
		plugins: PLANT === "near" ? [{ name: "rows-plant", setup(b) { b.onLoad({ filter: /src[\\/]inline[\\/]HeightsFollowScale\.ts$/ }, args => { const text = readFileSync(args.path, "utf8"); planted += text.split(FOLLOW).length - 1; return { loader: "ts", contents: text.replace(FOLLOW, "n.height *= by * 1.001;") }; }); } }] : [] })).outputFiles[0]!.text;
	if (PLANT === "near" && planted !== 1) throw new Error(`plant near: matched ${planted} times, want 1`);
	browser = await chromium.launch({ headless: true });
}, 180_000);
afterAll(async () => { await browser?.close(); });

const PANE = 700;
const blocksAt = (at: number, far: BlockKind = "table"): [number, BlockKind][] => [[10, "picture"], [40, far], [at - 190, "picture"], [at - 170, far], [at - 160, "ink"], [at - 150, "picture"], [at - 6, "table"], [at + 6, "picture"], [at + 9, "ink"], [at + 150, "picture"]];
const textOf = (lines: number): string => Array.from({ length: lines }, (_, i) => (i % 40 === 20 ? `# Heading ${i + 1}` : `Typed line ${i + 1}${i % 7 === 0 ? ", and the crates come up the steps two at a time while somebody counts them aloud".repeat(1 + i % 4) : ""}`)).join("\n");

type Go = ["100" | "+" | "-" | "fit" | "off"] | ["pinch" | "wheel" | "bar", number];
type Step = { name: string; from: Go[]; go: Go; k: number; kept?: number; loose?: number; fresh?: true; small?: true; canvas?: boolean; row?: 15; never?: boolean; guess?: number; moves?: boolean; lines?: number };
const BESIDE_UP: Go[] = [["pinch", 0.6], ["100"], ["pinch", 1.012]], BESIDE_DOWN: Go[] = [["pinch", 0.6], ["100"], ["pinch", 0.988]];
const STEPS: Step[] = [
	{ name: "100 to 102 by two fingers", from: [], go: ["pinch", 1.02], k: 1.02 },
	{ name: "100 to 102 by two fingers, Infinite canvas", from: [], go: ["pinch", 1.02], k: 1.02, canvas: true },
	{ name: "100 to 98.8 by two fingers", from: [], go: ["pinch", 0.988], k: 0.988, small: true },
	{ name: "98.8 to 100 by the bar's 100", from: BESIDE_DOWN, go: ["100"], k: 1, small: true },
	{ name: "98.8 to 100 by Fit", from: BESIDE_DOWN, go: ["fit"], k: 1, moves: true, small: true },
	{ name: "98.8 to 100 by the bar's 100, Infinite canvas, never drawn, a note left at 98.8", kept: 0.988, from: [], go: ["100"], k: 1, canvas: true, never: true },
	{ name: "100 to 98.8 by two fingers, tables with loose borders", from: [], go: ["pinch", 0.988], k: 0.988, loose: 9, small: true },
	{ name: "101.2 to 100 by the bar's 100", from: BESIDE_UP, go: ["100"], k: 1, fresh: true },
	{ name: "100 to 101.2 by two fingers", from: [], go: ["pinch", 1.012], k: 1.012 },
	{ name: "101.2 to 100 by the bar's 100, rows of 15 px", from: BESIDE_UP, go: ["100"], k: 1, row: 15 },
	{ name: "101.2 to 100 by the bar's 100, never drawn", from: BESIDE_UP, go: ["100"], k: 1, never: true },
	{ name: "101.2 to 100 by the bar's 100, never drawn, a note left at 101.2", kept: 1.012, from: [], go: ["100"], k: 1, never: true },
	{ name: "100 to 101.2 by two fingers, never drawn", from: [], go: ["pinch", 1.012], k: 1.012, never: true },
	{ name: "101.2 to 100 by minus", from: BESIDE_UP, go: ["-"], k: 1 },
	{ name: "98.5 to 100 by plus", from: [["pinch", 0.6], ["100"], ["pinch", 0.985]], go: ["+"], k: 1, small: true },
	{ name: "101.2 to 100 by the wheel", from: BESIDE_UP, go: ["wheel", 1], k: 1 },
	{ name: "101.2 to 100 by two fingers", from: BESIDE_UP, go: ["pinch", 1], k: 1 },
	{ name: "101.2 to 100 as the zoom of regular notes is switched off", from: BESIDE_UP, go: ["off"], k: 1, moves: true },
	{ name: "50 to 52 by two fingers", from: [["bar", 0.5]], go: ["pinch", 0.52], k: 0.52, small: true },
	{ name: "11 to 14 by two fingers", from: [["bar", 0.11]], go: ["pinch", 0.14], k: 0.14, lines: 3000, small: true },
	{ name: "101.2 to 100 by the bar's 100, Infinite canvas", from: BESIDE_UP, go: ["100"], k: 1, canvas: true },
	{ name: "50 to 52 by two fingers, Infinite canvas", from: [["bar", 0.5]], go: ["pinch", 0.52], k: 0.52, canvas: true, small: true },
	{ name: "100 to 125 by plus", from: [], go: ["+"], k: 1.25, guess: 3935.93 },
	{ name: "125 to 100 by minus", from: [["+"]], go: ["-"], k: 1, guess: 3983.48 },
	{ name: "100 to 80 by minus", from: [], go: ["-"], k: 0.8, guess: 3886.32 },
	{ name: "80 to 100 by plus", from: [["-"]], go: ["+"], k: 1, guess: 3854.64 },
];

const SAME = 0.05, PLACE = 1;
const LETTER = 0.5498046875, LETTERS = `.cm-line:not(.heading){letter-spacing:calc(${LETTER}em - 1ch)}`;
const ROWS: Record<number, number> = { 460: 549, 1300: 1567, 3000: 3630 };
const r2 = (v: number): number => Math.round(v * 100) / 100;
const most = (off: number[]): { px: number; line: number } => off.reduce((m, v, i) => (Math.abs(v) > Math.abs(m.px) ? { px: v, line: i + 1 } : m), { px: 0, line: 0 });
let free = 3; const queue: (() => void)[] = [];
async function slot<T>(run: () => Promise<T>): Promise<T> {
	if (free > 0) free--; else await new Promise<void>(go => queue.push(go));
	try { return await run(); } finally { const next = queue.shift(); if (next) next(); else free++; }
}

type Ask = <T = any>(m: string, ...a: unknown[]) => Promise<T>;
const TABLES = ".markdown-rendered table{border-collapse:collapse;line-height:1.3}.markdown-rendered td{padding:4px 8px;border:1px solid #ccc;vertical-align:top}";
const onPage = (style: string, run: (ask: Ask, go: (g: Go) => Promise<unknown>) => Promise<void>) => slot(async () => {
	const page = await browser.newPage({ viewport: { width: 960, height: 960 }, hasTouch: true }), errors: string[] = [];
	page.on("pageerror", e => errors.push(e.message.slice(0, 200)));
	try {
		await page.setContent('<!doctype html><body class="theme-light"></body>');
		await page.addStyleTag({ content: `${css}${REAL_OBSIDIAN_CSS}body{margin:0;background:#fff;overflow:hidden}.cm-line.heading{font-size:1.6em;line-height:1.5}${LETTERS}${style}` });
		await page.addScriptTag({ content: script });
		const ask: Ask = (m, ...a) => page.evaluate(([m, a]) => (window as any).room[m](...a), [m, a] as const);
		await run(ask, ([how, k]) => (how === "pinch" ? ask("pinch", k) : how === "wheel" ? ask("ctrlWheel", k, "touchpad") : how === "bar" ? ask("bar", k) : how === "fit" ? ask("fit") : how === "off" ? ask("zoomOff") : ask("tap", how)));
		if (errors.length) throw new Error(`errors on the page: ${errors.join(" | ")}`);
	} finally { await page.close(); }
});
type Painted = (number | null)[];
async function stroke(ask: Ask, at: number, own: (line: number, after: Painted) => number): Promise<{ line: number | null; top: number | null; goes: number; now: number | null; end: Rows; after: Painted }> {
	const id = await ask<string>("write"), saved = await ask<Saved>("saved", id), stood = (await ask<Record<string, number>>("stood"))[id]!, r = await ask<{ px: number; k: number }>("read"), note = r.px / r.k;
	await ask("readThrough", at);
	const end = await ask<Rows>("rows"), stands = (await ask<Record<string, number>>("stood"))[id]!, after = await ask<Painted>("paintedHeights"), by = saved.line === null ? 0 : own(saved.line, after);
	return { line: saved.line, top: saved.line === null || saved.top === null ? null : r2(saved.top * note - end.tops[saved.line - 1]! + by), goes: r2(stands - stood - by), now: (await ask<Saved>("saved", id)).line, end, after };
}
const drawn = (r: Rows, line: number): boolean => line >= r.from && line <= r.to;
function wrapsAlike(expect: ExpectStatic, name: string, l: Letters, after: Painted, blocks: [number, BlockKind][], row = 24): void {
	const rows = after.reduce<number>((sum, h, i) => sum + (blocks.some(([line]) => line === i + 1) ? 0 : i % 40 === 20 ? 1 : Math.round((h ?? NaN) / row)), 0);
	console.log(`LETTERS ${name} | ${l.size} px, one is ${l.wide.toFixed(6)} px wide with ${l.between} between two | the note's ${after.length} lines are painted in ${rows} rows of text`);
	expect(l.wide, "premise: px a letter of the text is wide as painted").toBeCloseTo(LETTER * l.size, 2);
	if (row === 24) expect(rows, "premise: rows of text in the whole note as painted").toBe(ROWS[after.length]);
}

for (const s of STEPS) it.concurrent(`${s.name}: every line keeps its height, the page its place, and a stroke written then its line`, ({ expect }) => onPage(
	`${s.loose ? "" : TABLES}${s.row ? `.cm-content{font-size:10px!important;line-height:${s.row}px!important}` : ""}`, async (ask, go) => {
		const LINES = s.lines ?? 460, AT = s.lines ? 1500 : 300;
		const blocks = blocksAt(AT, s.k < 0.6 ? "picture" : "table"), tables = blocks.filter(([, what]) => what === "table").map(([line]) => line);
		const m: Mount = { text: textOf(LINES), lines: LINES, inkTo: 0, paneH: PANE, blocks, canvas: !!s.canvas, ...(s.kept ? { camera: { zoom: s.kept, left: 0, top: 0 } } : {}) };
		await ask("mountWith", m, [[560, 24 * AT]]);
		await ask("headings", PLANT === "bare");
		const letters = await ask<Letters>("letters");
		const fresh = s.fresh ? (await ask("readThrough", AT), await ask<Rows>("rows")) : null;
		await ask("toMiddle", AT);
		const early = (await ask<unknown[]>("thrown")).length;
		for (const g of s.from) await go(g);
		const there = (await ask<unknown[]>("thrown")).length;
		if (!s.never) await ask("readThrough", AT); else await ask("toMiddle", AT);
		const a = await ask<Rows>("rows"), at = await ask<Middle>("atMiddle"), before = await ask<Painted>("paintedHeights"), paintedBefore = await ask<number>("paintedRows");
		await ask("watchMiddle");
		await go(s.go);
		const reel = await ask<Reel>("middleSeen"), b = await ask<Rows>("rows"), bt = await ask<Middle>("atMiddle"), painted = await ask<number>("paintedRows");
		const read = (line: number): boolean => drawn(b, line) || (tables.includes(line) && drawn(a, line)), gained = b.heights.map((h, i) => (read(i + 1) ? h - a.heights[i]! : 0));
		const heights = most(b.heights.map((h, i) => (read(i + 1) ? 0 : h - a.heights[i]!)));
		let under = 0;
		const offs = b.tops.map((t, i) => { const by = t - a.tops[i]! - under; under += gained[i]!; return by; }), tops = most(offs);
		const steps = Object.keys(bt.blocks).filter(n => n in at.blocks).map(n => [Number(n), r2((bt.blocks[Number(n)]! - at.blocks[Number(n)]!) * b.k)] as const);

		console.log(`STEP ${s.name} | ${a.k} to ${b.k}, editor ${r2(a.scaleY * 1000) / 1000} to ${r2(b.scaleY * 1000) / 1000}, drawn ${a.from}-${a.to} to ${b.from}-${b.to} | an undrawn line's height ${heights.px.toFixed(3)} at line ${heights.line} (${a.heights[heights.line - 1]?.toFixed(2)} to ${b.heights[heights.line - 1]?.toFixed(2)}) | tops: line 50 ${r2(offs[49]!)}, 200 ${r2(offs[199]!)}, last ${r2(offs.at(-1)!)}, most ${r2(tops.px)} at ${tops.line} | drawn lines against their paint ${painted.toFixed(3)}`
			+ ` | the middle on ${reel.frames} painted frames ${r2(reel.most)}, ${reel.missing} without it | blocks ${JSON.stringify(steps)}${fresh ? ` | against the note opened fresh: ${r2(most(b.tops.map((t, i) => t - fresh.tops[i]!)).px)}` : ""}`);
		const [, was]: Go = s.kept ? ["bar", s.kept] : s.from.at(-1) ?? ["100"];
		if (was !== undefined) expect(a.k, "premise: the zoom the step starts at").toBeCloseTo(was, 9);
		expect(b.k, "premise: the zoom the step ends at").toBeCloseTo(s.k, 9);
		expect(a.from, "premise: a long text over the drawn part").toBeGreaterThan(150);

		const kept = (await ask<unknown[]>("thrown")).length;
		const own: Record<"text" | BlockKind, number> = { text: 0, table: 0, picture: 0, ink: 0 }; let rows = 0, blocksBy = 0;
		const { line, top, goes, now, end, after } = await stroke(ask, AT, (line, after) => {
			if (!s.small) return 0;
			for (let n = 1; n < line; n++) {
				if (read(n)) continue;
				const was = before[n - 1], is = after[n - 1], what = blocks.find(([l]) => l === n)?.[1] ?? "text";
				if (typeof was !== "number" || typeof is !== "number") throw new Error(`line ${n} was not painted on the way through the note`);
				own[what] += is - was;
				if (what === "text") rows += n % 40 === 21 ? 1 : Math.round(was / (s.row ?? 24));
				else if (what !== "table" || !s.loose) blocksBy += Math.abs(is - was);
			}
			return own.text + own.table + own.picture + own.ink;
		});
		const cut = rows / 64 / Math.min(a.k, b.k), thrown = await ask<unknown[]>("thrown");
		console.log(`LIST ${s.name} | the editor threw its list away ${thrown.length} times, ${thrown.length - kept} of them after the step: ${JSON.stringify(thrown)}`);
		console.log(`STROKE ${s.name} | line ${line}, its saved top off the true one ${top ?? "none"}, on the paper the stroke goes ${goes} as the note is read, then line ${now}`
			+ (s.small ? ` | beside what is painted another height by itself over it: ${rows} rows of text ${r2(own.text)} (a 64th of a px of the screen each: ${r2(cut)}), tables ${r2(own.table)}, pictures ${r2(own.picture)}, handwriting blocks ${r2(own.ink)}, ${s.loose ? "without the loose tables" : "all blocks"}, up and down added, ${r2(blocksBy)}` : "")
			+ ` | a row painted ${before[1]?.toFixed(4)}, then ${after[1]?.toFixed(4)} | the tables ${JSON.stringify(tables.map(t => [t, r2(before[t - 1] ?? 0), r2(b.heights[t - 1]!), r2(after[t - 1] ?? 0)]))} | the true top by the paint ${r2(after.slice(0, (line ?? 1) - 1).reduce<number>((sum, h) => sum + (h ?? 0), 0) - end.tops[(line ?? 1) - 1]!)} off the list`);

		wrapsAlike(expect, s.name, letters, after, blocks, s.row);
		if (s.guess === undefined) expect(early + thrown.length - there, `premise: the list was guessed anew, this row judges nothing: ${JSON.stringify(thrown)}`).toBe(0);
		expect.soft(paintedBefore, "px a drawn line's height in the editor is off its paint before the step").toBeLessThanOrEqual(SAME);
		expect.soft(painted, "px a drawn line's height in the editor is off its paint").toBeLessThanOrEqual(SAME);
		if (!s.moves) {
			expect(reel.frames, "premise: painted frames seen after the step").toBeGreaterThan(10);
			expect.soft(reel.missing, "painted frames without the line at the pane's middle").toBe(0);
			expect.soft(reel.most, "px of the screen that line stood off its place on a painted frame, the most").toBeLessThanOrEqual(PLACE);
			expect(steps.length, "premise: blocks drawn in the pane").toBeGreaterThan(0);
			for (const [line, by] of steps) expect.soft(Math.abs(by), `px of the screen the block on line ${line} stepped`).toBeLessThanOrEqual(PLACE);
		}
		if (s.guess === undefined) {
			expect.soft(Math.abs(heights.px), `px the height of a line nobody sees changed by, the most, line ${heights.line}`).toBeLessThanOrEqual(SAME);
			expect.soft(Math.abs(tops.px), `px a line's top went, the most, line ${tops.line}`).toBeLessThanOrEqual(PLACE);
			if (fresh) expect.soft(Math.abs(most(b.tops.map((t, i) => t - fresh.tops[i]!)).px), "px a line's top is off the same note opened fresh and scrolled through at 100 percent, the most").toBeLessThanOrEqual(PLACE);
		} else expect.soft(Math.abs(tops.px), "px a line's top went as the editor guessed its list anew, the most: no worse than before").toBeLessThanOrEqual(s.guess);
		if (s.loose) {
			const by = Math.abs(after[AT - 7]! - before[AT - 7]!);
			expect(by, "premise: the loose table is painted another height at the new zoom").toBeGreaterThan(PLACE);
			expect.soft(by, "px the loose table's own painted height changed by").toBeLessThanOrEqual(s.loose);
		}
		if (s.small) {
			expect(rows, "premise: rows of text over the stroke that were not drawn at the pen").toBeGreaterThan(100);
			expect.soft(Math.abs(own.text), "px the rows of text are painted higher or lower by themselves, all told: a 64th of a px of the screen for each").toBeLessThanOrEqual(cut);
			expect.soft(blocksBy, "px the blocks are painted higher or lower by themselves, all of them together, up and down added").toBeLessThanOrEqual(PLACE);
			if (s.loose) expect.soft(Math.abs(own.table), "px the two loose tables are painted higher or lower by themselves").toBeLessThanOrEqual(2 * s.loose);
			for (const t of tables) if (drawn(a, t) && !drawn(b, t)) expect.soft(Math.abs(b.heights[t - 1]! - after[t - 1]!), `px the height the editor has for the table on line ${t}, read as the zoom changed, is off its paint`).toBeLessThanOrEqual(SAME);
		}
		if (s.guess === undefined && !s.never) {
			expect(top, "premise: the stroke has a line and its top").not.toBeNull();
			expect.soft(Math.abs(top!), "px the top saved with the new stroke's line is off that line's true top").toBeLessThanOrEqual(PLACE);
			expect.soft(Math.abs(goes), "px the new stroke parts from loose ink beside it as the note is scrolled through").toBeLessThanOrEqual(PLACE);
		}
	}), 230_000);

it.concurrent("forty small steps to and fro over lines nobody draws: every line is as high as before them, and a stroke 20,000 px down keeps its line", ({ expect }) => onPage(TABLES, async (ask, go) => {
	const LINES = 1300, AT = 800;
	await ask("mountWith", { text: textOf(LINES), lines: LINES, inkTo: 0, paneH: PANE, blocks: blocksAt(AT) } satisfies Mount, [[560, 24 * AT]]);
	await ask("headings");
	const letters = await ask<Letters>("letters");
	await ask("readThrough", 60);
	const a = await ask<Rows>("rows");
	let far = 0;
	for (let i = 0; i < 40; i++) {
		await go(([["pinch", 1.012], ["100"], ["pinch", 0.988], ["100"]] as Go[])[i % 4]!);
		far = Math.max(far, (await ask<Rows>("rows")).to);
	}
	const b = await ask<Rows>("rows"), heights = most(b.heights.map((h, i) => h - a.heights[i]!)), tops = most(b.tops.map((t, i) => t - a.tops[i]!));
	await ask("toMiddle", AT);
	const { line, top, goes, now, end, after } = await stroke(ask, AT, () => 0), down = end.tops[AT - 1]!, thrown = await ask<unknown[]>("thrown");
	console.log(`STEP forty | ${a.k} to ${b.k}, no line under ${far} drawn on the way | a line's height ${heights.px.toFixed(3)} at line ${heights.line} | tops: most ${r2(tops.px)} at ${tops.line}`);
	console.log(`STROKE forty | line ${line}, ${r2(down)} px down, its saved top off the true one ${top ?? "none"}, on the paper the stroke goes ${goes} as the note is read, then line ${now}`);
	wrapsAlike(expect, "forty", letters, after, blocksAt(AT));
	expect(thrown, "premise: the list was guessed anew, this row judges nothing").toEqual([]);
	expect([a.k, b.k], "premise: from 100 percent to 100 percent").toEqual([1, 1]);
	expect(far, "premise: the lines over the stroke are not drawn on the way").toBeLessThan(AT - 400);
	expect(down, "premise: px of text over the stroke's line").toBeGreaterThan(20_000);
	expect.soft(Math.abs(heights.px), `px the height of a line changed by, the most, line ${heights.line}`).toBeLessThanOrEqual(SAME);
	expect.soft(Math.abs(tops.px), `px a line's top went, the most, line ${tops.line}`).toBeLessThanOrEqual(PLACE);
	expect(top, "premise: the stroke has a line and its top").not.toBeNull();
	expect.soft(Math.abs(top!), "px the top saved with the new stroke's line is off that line's true top").toBeLessThanOrEqual(PLACE);
	expect.soft(Math.abs(goes), "px the new stroke parts from loose ink beside it as the note is scrolled through").toBeLessThanOrEqual(PLACE);
}), 230_000);

for (const [name, zoom] of [["101.2", 1.012], ["98.8", 0.988]] as const) it.concurrent(`a note opened at the ${name} percent it was left at: every line is as high as it is once read, and a stroke far down keeps its line`, ({ expect }) => onPage("", async ask => {
	const LINES = 460, AT = 300;
	await ask("mountWith", { text: Array.from({ length: LINES }, (_, i) => `Typed line ${i + 1}`).join("\n"), lines: LINES, inkTo: 0, paneH: PANE, camera: { zoom, left: 0, top: 0 } } satisfies Mount, [[560, 24 * AT]]);
	const a = await ask<Rows>("rows");
	await ask("toMiddle", AT);
	const b = await ask<Rows>("rows"), { line, top, goes, now, end } = await stroke(ask, AT, () => 0), heights = most(a.heights.map((h, i) => h - end.heights[i]!)), tops = most(b.tops.map((t, i) => t - end.tops[i]!));
	console.log(`STEP opened at ${name} | ${a.k}, editor ${r2(a.scaleY * 1000) / 1000}, drawn ${a.from}-${a.to}, then ${b.from}-${b.to} | as it opens a line's height is ${heights.px.toFixed(3)} off at line ${heights.line} (${a.heights[heights.line - 1]?.toFixed(2)}) | tops at the stroke: most ${r2(tops.px)} at ${tops.line}`);
	console.log(`STROKE opened at ${name} | line ${line}, its saved top off the true one ${top ?? "none"}, on the paper the stroke goes ${goes} as the note is read, then line ${now}`);
	expect(a.k, "premise: the note opens at the zoom it was left at").toBeCloseTo(zoom, 9);
	expect(b.from, "premise: a long text over the drawn part, never drawn").toBeGreaterThan(150);
	expect.soft(Math.abs(heights.px), `px the height of a line is off as the note opens, the most, line ${heights.line}`).toBeLessThanOrEqual(SAME);
	expect.soft(Math.abs(tops.px), `px a line's top is off, the most, line ${tops.line}`).toBeLessThanOrEqual(PLACE);
	expect(top, "premise: the stroke has a line and its top").not.toBeNull();
	expect.soft(Math.abs(top!), "px the top saved with the new stroke's line is off that line's true top").toBeLessThanOrEqual(PLACE);
	expect.soft(Math.abs(goes), "px the new stroke parts from loose ink beside it as the note is scrolled through").toBeLessThanOrEqual(PLACE);
}), 230_000);
