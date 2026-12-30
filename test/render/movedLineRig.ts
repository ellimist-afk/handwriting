import { expect } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";
import type { Disk, Stands } from "./movedLinePage";

const here = (f: string) => fileURLToPath(new URL(f, import.meta.url));
const EXTRA_CSS = `body { --file-margins: 0; --file-folding-offset: 0px; margin: 0; background: #fff; }
.markdown-source-view.mod-cm6 .cm-content>*{margin:0!important;display:block}
.cm-content>.cm-line{padding:0}
.cm-line.tall-heading{font-size:16px;font-weight:600;line-height:20.3px;border-bottom:1px solid #ccc}`;
let script = "", browser: Browser;
export async function start(): Promise<void> {
	script = (await build({ entryPoints: [here("./movedLinePage.ts")], bundle: true, write: false, format: "iife", platform: "browser", target: "es2022", logLevel: "error", alias: { obsidian: here("./iphoneObsidianStub.ts") } })).outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
}
export const stop = (): Promise<void> | undefined => browser?.close();

export const NOTE = "notes/long.md", OTHER = "notes/other.md", MOVED = "notes/renamed.md", ROW = 447, OPENED = 439, TOP = 5;
const long = (wrapped: boolean, properties = false): string => Array.from({ length: 900 }, (_, i) =>
	(properties && i < 3 ? ["---", "tags: long", "---"][i] : i % 10 === 9 ? `## Part ${(i + 1) / 10}` : `Row ${i + 1} of the note${wrapped && i % 3 === 1 ? " with some more words in it".repeat(20 + ((i * 7) % 40)) : ""}`)).join("\n");
const START: Disk = { texts: { [OTHER]: Array.from({ length: 60 }, (_, i) => `Another note ${i + 1}`).join("\n") }, ids: { [NOTE]: "0a1b2c3d-0000-4000-8000-000000000001", [OTHER]: "0a1b2c3d-0000-4000-8000-000000000002" }, ink: {}, local: {} };
export type Call = <T = void>(what: string, ...a: unknown[]) => Promise<T>;
const r1 = (v: number): number => Math.round(v * 10) / 10;

export interface Way {
	name: string;
	canvas?: true;
	wrapped?: true;
	properties?: true;
	tagged?: true;
	fold?: [number, number];
	first?: true;
	noId?: "shown" | "hidden";
	act: (ml: Call) => Promise<unknown>;
	more?: number;
	then?: { act: (ml: Call) => Promise<unknown>; more: number };
	end?: "hide" | "blur" | "gone" | "force";
	away?: "closed" | "another note";
	between?: (disk: Disk) => Disk;
	opens?: string;
	width?: number;
	typedAt?: number;
	keepsNothing?: true;
	onWords?: true;
	writes?: number;
	inFile?: number;
}
export type Walked = Awaited<ReturnType<typeof walk>>;

async function app<T>(disk: Disk, way: Way, path: string, at: number, width: number, then: (ml: Call, page: Page) => Promise<T>): Promise<T> {
	const context = await browser.newContext({ viewport: { width: 1000, height: 860 } });
	try {
		const page = await context.newPage(), wrong: string[] = [];
		page.on("pageerror", (e) => void wrong.push(e.message));
		page.on("console", (m) => void (m.type() === "error" && m.text().includes("[handwriting]") && wrong.push(m.text())));
		await page.setContent('<!doctype html><body class="theme-light"></body>');
		await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS + EXTRA_CSS });
		await page.addScriptTag({ content: script });
		const ml: Call = <T>(what: string, ...a: unknown[]): Promise<T> => page.evaluate(([what, a]) => (window as any).ml[what](...a), [what, a] as const) as Promise<T>;
		const open = await ml<{ strokes: number; canvas: boolean; drawn: [number, number]; pane: number[] }>("open", disk, path, at, way.canvas === true, way.noId === "hidden" || way.properties === true, width, !way.keepsNothing, way.fold ?? null);
		expect([open.canvas, open.drawn[0] > 300, open.drawn[1] > ROW], `premise: Infinite Canvas as asked, the rows far above not drawn, the stroke's row drawn: ${JSON.stringify(open)}`).toEqual([way.canvas === true, true, true]);
		const out = await then(ml, page);
		expect(wrong, "premise: nothing failed in the page").toEqual([]);
		return out;
	} finally { await context.close(); }
}
const kept = (ink: string | null, id: string): { line: number | null; above: boolean } | null => {
	const s = (JSON.parse(ink ?? '{"strokes":[]}').strokes as any[]).find((s) => s.id === id);
	return s ? { line: s.lineAnchor?.line ?? null, above: s.lineAnchor?.above !== undefined } : null;
};

const writtenOn = (way: Way): number => ROW + (way.noId ? 3 : 0);

async function sitting(disk: Disk, way: Way, act: Way["act"], row: number, opened: number, known: string | null, width = 900) {
	const last = known !== null || !way.then;
	return app(disk, way, NOTE, opened, width, async (ml) => {
		if (way.first && !known) { await ml("readPast", ROW); await ml("jump", ROW); }
		const id = known ?? (await ml<string>("pen", ROW));
		if (way.noId && known === null) await ml("idLines");
		const written = known === null ? await ml<Stands>("stands", id, writtenOn(way)) : null;
		await act(ml);
		const closed = way.away === "closed";
		let end: Stands | null = null, read: Stands | null = null;
		if (closed) { await ml("jump", row); end = await ml<Stands>("stands", id, row); await ml("close"); await ml("rest", 1500); }
		await ml((last && way.end) || "quit");
		const left = await ml<Disk>("disk"), ink = await ml<string | null>("inkText", NOTE), writes = (await ml<number[][]>("writes")).length, given = await ml<[number, boolean][]>("given");
		if (way.away === "another note") { await ml("another", NOTE, 30, false); await ml("rest", 1200); }
		if (!closed && last) {
			await ml("jump", row); end = await ml<Stands>("stands", id, row);
			await ml("readPast", row); await ml("jump", row); read = await ml<Stands>("stands", id, row);
		}
		return { id, written, end: end!, read, left, writes, file: kept(ink, id), given };
	});
}

async function walk(way: Way) {
	const row = writtenOn(way) + (way.more ?? 0), texts = { ...START.texts, [NOTE]: long(way.wrapped === true, way.tagged === true) };
	const disk: Disk = { ...START, texts, ids: way.noId ? { [OTHER]: START.ids[OTHER]! } : START.ids };
	const one = await sitting(disk, way, way.act, row - (way.then?.more ?? 0), OPENED, null);
	const made = way.then ? await sitting(one.left, way, way.then.act, row, OPENED + 1, one.id, way.typedAt) : one;
	const left = way.between ? way.between(made.left) : made.left, path = way.opens ?? NOTE;
	const again = await app(left, way, path, OPENED + row - ROW, way.width ?? 900, async (ml) => {
		const opened = await ml<Stands>("stands", one.id, row);
		await ml("jump", row);
		const scrolled = await ml<Stands>("stands", one.id, row);
		await ml("readPast", row); await ml("jump", row);
		const read = await ml<Stands>("stands", one.id, row);
		const writes = (await ml<number[][]>("writes")).length, untouched = JSON.stringify((await ml<Disk>("disk")).ink) === JSON.stringify(left.ink);
		await ml("pen", row + 6); await ml("rest", 1500);
		const ink = await ml<string | null>("inkText", path), after = await ml<Disk>("disk");
		return { opened, scrolled, read, writes, untouched, file: kept(ink, one.id), strokes: (JSON.parse(ink ?? '{"strokes":[]}').strokes as unknown[]).length, records: Object.keys(after.local).length };
	});
	const say = (s: Stands | null) => (s ? `${s.under} px, on row ${s.on}, line ${s.line}` : "not seen");
	console.log(`SUM ${way.name} | WRITTEN ${say(one.written)} | ENDED ${say(made.end)}; every row above read ${say(made.read)}; ${made.writes} writes; the file ${JSON.stringify(made.file)}; ${JSON.stringify(made.left.local).length} letters kept here, given [ms after the last letter, by the app's end] ${JSON.stringify(made.given)} | STARTED AGAIN ${say(again.opened)}; scrolled to it ${say(again.scrolled)}; every row above read ${say(again.read)}; ${again.writes} writes | ONE MORE STROKE, the file ${JSON.stringify(again.file)}, ${again.records} records`);
	expect(one.written!.on, "premise: the stroke is written on its row").toBe(writtenOn(way));
	if (way.noId) expect(one.written!.under, "premise: in the middle of its row, 15 px high, as the pen wrote it before the id lines came").toBe(7.5);
	return { row, written: one.written!.under!, end: made.end.under, read: made.read ? made.read.under : made.end.under, writes: made.writes, file: made.file, records: Object.keys(made.left.local).length, given: made.given, again: { ...again, opened: again.opened.under, scrolled: again.scrolled.under, read: again.read.under } };
}

export const ODD = ROW + 2;
export type Both = { sound: number | null; odd: number | null };
export interface Two { spoil?: (disk: Disk, odd: string) => Disk; keepsNothing?: true; first?: true; at?: number; letters?: string; fold?: [number, number] }
export async function twoStrokes(name: string, { spoil = (d) => d, keepsNothing, first, at = TOP, letters = "\nA line more", fold }: Two) {
	const more = letters.startsWith("\n") ? 1 : 0;
	const way: Way = { name, properties: true, act: async () => {}, ...(keepsNothing && { keepsNothing }), ...(fold && { fold }) };
	const both = async (ml: Call, ids: { sound: string; odd: string }, more: number): Promise<Both> =>
		({ sound: (await ml<Stands>("stands", ids.sound, ROW + more)).under, odd: (await ml<Stands>("stands", ids.odd, ODD + more)).under });
	const made = await app({ ...START, texts: { ...START.texts, [NOTE]: long(false, true) } }, way, NOTE, OPENED, 900, async (ml) => {
		if (first) { await ml("readPast", ROW + 1); await ml("jump", ROW + 1); }
		const sound = await ml<string>("pen", ROW), odd = await ml<string>("pen", ODD);
		await ml("rest", 1500); await ml("quit");
		return { sound, odd, left: await ml<Disk>("disk") };
	});
	const typed = await app(spoil(made.left, made.odd), way, NOTE, OPENED, 900, async (ml) => {
		const opened = await both(ml, made, 0);
		if (first) await ml("readPast", ROW + 1);
		await ml("jump", Math.max(at, TOP)); await ml("type", at, letters); await ml("rest", 3000);
		await ml("jump", ROW + 1);
		const end = await both(ml, made, more);
		await ml("quit");
		const left = await ml<Disk>("disk");
		await ml("readPast", ROW + 1); await ml("jump", ROW + 1);
		return { opened, end, read: await both(ml, made, more), left, records: Object.keys(left.local).length, wrote: (await ml<number[][]>("writes")).length };
	});
	const started = (left: Disk) => app(left, way, NOTE, OPENED + more, 900, async (ml) => {
		const opened = await both(ml, made, more);
		await ml("jump", ROW + 1);
		const scrolled = await both(ml, made, more);
		await ml("readPast", ROW + 1); await ml("jump", ROW + 1);
		const read = await both(ml, made, more);
		await ml("quit");
		return { looks: [opened, scrolled, read], writes: (await ml<number[][]>("writes")).length, left: await ml<Disk>("disk") };
	});
	const again = await started(typed.left), second = await started(again.left);
	const say = (b: Both): string => `${b.sound} and ${b.odd}`, three = ({ looks: [o, s, r], writes }: typeof again): string => `${say(o!)}; scrolled to ${say(s!)}; every row above read ${say(r!)}; ${writes} writes`;
	console.log(`SUM ${name}${keepsNothing ? ", nothing kept" : ""} | the upper stroke and the lower one, px under the top of their rows | OPENED ${say(typed.opened)} | ENDED ${say(typed.end)}; every row above read ${say(typed.read)}; ${typed.records} records, ${typed.wrote} writes | STARTED AGAIN ${three(again)} | AND ONCE MORE ${three(second)}`);
	return { end: typed.end, records: typed.records, wrote: typed.wrote, looks: [...again.looks, ...second.looks], writes: again.writes + second.writes };
}

export function walked(ways: readonly Way[]): (way: Way) => Promise<Walked> {
	const runs = new Map<Way, Promise<Walked>>();
	return (way) => {
		if (runs.size === 0) {
			const last: Promise<unknown>[] = [];
			ways.forEach((w, i) => {
				const run = (last[i - 4] ?? Promise.resolve()).then(() => walk(w));
				runs.set(w, run);
				last.push(run.catch(() => undefined));
			});
		}
		return runs.get(way)!;
	};
}

export function asItStood(w: Walked, way: Way): void {
	const off = (px: number | null) => (px === null || w.end === null ? null : Math.abs(px - w.end) <= 1 ? 0 : r1(px - w.end));
	expect.soft(off(w.read), "every row above read in the same opening").toBe(0);
	if (way.onWords) expect.soft(r1(w.end! - w.written), "on its words as the app ends").toBe(0);
	expect.soft([off(w.again.opened), off(w.again.scrolled), off(w.again.read)], "as the app is started again, scrolled to its row, and with every row above it read").toEqual([0, 0, 0]);
	expect.soft(w.file?.line, "in the file as the app ends").toBe(way.inFile ?? ROW);
	if (way.writes !== undefined) expect.soft(w.writes, "writes of the ink file").toBe(way.writes);
	expect.soft([w.again.writes, w.again.untouched], "the ink file while the note is open and read").toEqual([0, true]);
	expect.soft([w.again.file, w.again.records], "in the file after one more stroke").toEqual([{ line: w.row, above: true }, 0]);
}
