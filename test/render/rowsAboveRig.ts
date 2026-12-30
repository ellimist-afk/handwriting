import { expect } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";
import type { Disk, Kept, Once, Opened, Opens, Stands } from "./rowsAbovePage";

const here = (f: string) => fileURLToPath(new URL(f, import.meta.url));
const EXTRA_CSS = `body { --file-margins: 0; --file-folding-offset: 0px; margin: 0; background: #fff; }
.markdown-source-view.mod-cm6 .cm-content>*{margin:0!important;display:block}
.cm-content>.cm-line{padding:0!important}
.cm-content>.cm-line.tall-heading{font-size:1.6em;font-weight:600;line-height:2.5}`;
let script = "", browser: Browser;
export async function start(): Promise<void> {
	script = (await build({ entryPoints: [here("./rowsAbovePage.ts")], bundle: true, write: false, format: "iife", platform: "browser", target: "es2022", logLevel: "error", alias: { obsidian: here("./iphoneObsidianStub.ts") } })).outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
}
export const stop = (): Promise<void> | undefined => browser?.close();
export function pool<W, R>(ways: readonly W[], run: (way: W) => Promise<R>): Map<W, Promise<R>> {
	const left = ways.map((way) => { let done!: (r: Promise<R>) => void; const is = new Promise<R>((ok) => { done = ok; }); is.catch(() => {}); return { way, is, done }; }), all = new Map(left.map(({ way, is }) => [way, is]));
	const lane = async () => { for (let one; (one = left.shift());) { const is = run(one.way); one.done(is); await is.catch(() => {}); } };
	for (let i = 0; i < 4; i++) void lane();
	return all;
}

export type Ask = <T = void>(what: string, ...a: unknown[]) => Promise<T>;
export const LINES = 900, OPENED = 700;
export const note = (other: Record<number, string> = {}): string => Array.from({ length: LINES }, (_, i) => other[i + 1] ?? (i % 10 === 4 ? `## Part ${(i + 6) / 10}` : `Row ${i + 1} of the note.`)).join("\n");
export const INKED = Array.from({ length: 45 }, (_, i) => 460 + 8 * i);
export const RIGHT = 1;

export async function opened<T>(text: string, disk: Disk, o: Opens, then: (ask: Ask, is: Opened, page: Page) => Promise<T>): Promise<T> {
	const context = await browser.newContext({ viewport: { width: o.second ? 1880 : 1000, height: 860 }, hasTouch: true });
	try {
		const page = await context.newPage(), wrong: string[] = [];
		page.on("pageerror", (e) => void wrong.push(e.message.slice(0, 300)));
		page.on("console", (m) => void (m.type() === "error" && m.text().includes("[handwriting]") && wrong.push(m.text().slice(0, 300))));
		await page.setContent('<!doctype html><body class="theme-light"></body>');
		await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS + EXTRA_CSS });
		await page.addScriptTag({ content: script });
		const ask: Ask = <T>(what: string, ...a: unknown[]): Promise<T> => page.evaluate(([what, a]) => (window as any).ra[what](...a), [what, a] as const) as Promise<T>;
		const is = await ask<Opened>("open", text, disk, o);
		expect(is.canvas, "premise: Infinite canvas as asked").toBe(o.canvas);
		if (o.how !== "top") expect([is.drawn[0] > 300, is.pane[0] <= o.line && o.line <= is.pane[1]], `premise: the rows far above are not drawn, and the row asked for is in the pane: ${JSON.stringify(is)}`).toEqual([true, true]);
		const out = await then(ask, is, page);
		expect(wrong, "premise: nothing failed in the page").toEqual([]);
		return out;
	} finally { await context.close(); }
}

export type Kind = "no line" | "a line for another width" | "a line for another text size" | "a line, and rows put in above it elsewhere";
export interface Way { name: string; kind: Kind; opens: Partial<Opens>; text?: string; lines?: number[] }
const TOP: Opens = { how: "top", line: 1, canvas: false }, disks = new Map<string, Promise<Disk>>();
export const only = (disk: Disk, keep: (id: string) => boolean): Disk => Object.fromEntries(Object.entries(disk).map(([k, v]) => { const page = JSON.parse(v); return [k, page.strokes ? JSON.stringify({ ...page, strokes: page.strokes.filter((s: { id: string }) => keep(s.id)) }) : v]; }));
export function textOf({ kind, text = note() }: Way): string {
	if (kind !== "a line, and rows put in above it elsewhere") return text;
	const rows = text.split("\n");
	return [...rows.slice(0, 99), ...Array.from({ length: 6 }, (_, i) => `Put in elsewhere, row ${i + 1}.`), ...rows.slice(99)].join("\n");
}
export function inked({ kind, text = note(), lines = INKED }: Way): Promise<Disk> {
	const name = `${kind} ${lines.join()} ${text}`;
	if (!disks.has(name)) disks.set(name, (async () => {
		const there = kind === "a line for another width" ? { width: 600 } : kind === "a line for another text size" ? { font: 12 } : {}, plain = await opened(text, {}, { ...TOP, ...there, rest: 500 }, (ask) => ask<Disk>("make", lines));
		return kind === "no line" ? plain : opened(text, plain, { ...TOP, ...there, rest: 500 }, async (ask) => {
			await ask("through", 400); await ask("mark", "alone", ""); await ask("rest", 1500);
			const kept = await ask<Record<string, Kept>>("kept"), off = lines.filter((n) => kept[`old-${n}`]?.line?.line !== n);
			expect(off, "premise: old ink that has not its own line in the file, from there").toEqual([]);
			return only(await ask<Disk>("disk"), (id) => id.startsWith("old-"));
		});
	})());
	return disks.get(name)!;
}

export interface Made { id: string; where: "across" | "beside" | "alone"; at: Stands; beside: string; lower: number }
export interface Off { row: number[]; beside: number[] }
const r2 = (v: number) => Math.round(v * 100) / 100 + 0;
export async function off(ask: Ask, made: Made[]): Promise<Off> {
	const row: number[] = [], beside: number[] = [];
	for (const m of made) {
		const [is] = await ask<Stands[]>("stands", [m.id]);
		row.push(is!.row === m.at.row ? r2(is!.down - m.at.down) : 1e6);
		if (m.beside) beside.push(r2((await ask<number[]>("apart", m.beside, [m.id]))[0]! - m.lower));
	}
	return { row, beside };
}
export async function writes(ask: Ask, where: Made["where"]): Promise<Made> {
	const beside = where === "alone" ? "" : await ask<string>("nearest");
	if (where !== "alone") expect(beside, "premise: old ink in the pane").not.toBe("");
	const { id, ...at } = await ask<{ id: string } & Stands>("mark", where, beside);
	expect([id !== "", at.row !== null], `premise: the pen made a stroke, over a row, ${where}`).toEqual([true, true]);
	return { id, where, at, beside, lower: beside ? (await ask<number[]>("apart", beside, [id]))[0]! : 0 };
}
const OLDS = [604, 652, 700, 748].map((n) => `old-${n}`);
export async function walk(way: Way) {
	const text = textOf(way), disk = await inked(way), o: Opens = { how: "left", line: OPENED, canvas: false, rest: 4000, ...way.opens };
	const one = await opened(text, disk, o, async (ask, is) => {
		const before = await ask<Record<string, number | null>>("lines"), was = await ask<Record<string, Kept>>("kept"), made: Made[] = is.once.map(({ id, where, row, down, beside, lower }: Once) => ({ id, where, at: { row, down }, beside, lower }));
		if (o.pen !== undefined) expect(made.map((m) => [m.id !== "", m.at.row !== null, m.where === "alone" || m.beside !== ""]), "premise: the pen made each stroke, over a row, the one beside old ink").toEqual(made.map(() => [true, true, true]));
		else for (const where of ["across", "beside", "alone"] as const) made.push(await writes(ask, where));
		await ask("rest", 2000);
		const held = await ask<Record<string, number | null>>("lines"), kept = await ask<Record<string, Kept>>("kept"), left = await ask<Disk>("disk"), rested = await off(ask, made), other: number[] = [];
		if (o.second) for (const m of made) if (m.beside) other.push(r2((await ask<number[]>("apart", m.beside, [m.id], true))[0]! - m.lower));
		await ask("through", 400);
		return { is, before, was, made, held, kept, left, rested, other, through: await off(ask, made), olds: await ask<Stands[]>("stands", OLDS) };
	});
	const anew = await opened(text, one.left, { how: "top", line: 1, canvas: o.canvas, rest: 500 }, async (ask) => { await ask("through", 400); return off(ask, one.made); });
	console.log(`SUM ${way.name}, ${way.kind}, canvas ${o.canvas ? "on" : "off"}, ${o.pen === undefined ? "written after a rest" : `written ${o.pen} ms after the ink had come`} | ${JSON.stringify({ is: one.is, lines: Object.values(one.before).filter((l) => l !== null).length, made: one.made, rested: one.rested, other: one.other, through: one.through, anew, olds: one.olds })}`);
	return { ...one, anew };
}
export interface Hand { kept: Record<string, Kept>; olds: Stands[] }
const controls = new Map<string, Promise<Hand>>();
export function byHand(way: Way): Promise<Hand> {
	const text = textOf(way), canvas = way.opens.canvas === true, name = `${way.kind} ${canvas} ${way.lines?.join()} ${text}`;
	if (!controls.has(name)) controls.set(name, inked(way).then((disk) => opened(text, disk, { how: "top", line: 1, canvas, rest: 500 }, async (ask) => {
		await ask("through", 150, OPENED - 10); await writes(ask, "alone"); await ask("rest", 2000);
		const kept = await ask<Record<string, Kept>>("kept");
		await ask("through", 400);
		return { kept, olds: await ask<Stands[]>("stands", OLDS) };
	})));
	return controls.get(name)!;
}
export const unlike = (kept: Record<string, Kept>, hand: Hand, rows: number[]): string[] => {
	const said = (k: Kept | undefined) => JSON.stringify(k && { rest: k.rest, line: k.line && Object.fromEntries(Object.entries(k.line).map(([key, v]) => [key, key === "top" || key === "y" ? Math.round(v) : v])) });
	return rows.map((n) => `old-${n}`).filter((id) => said(kept[id]) !== said(hand.kept[id]));
};
