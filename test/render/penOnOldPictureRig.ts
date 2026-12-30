import { afterAll, beforeAll, expect } from "vitest";
import { build } from "esbuild";
import { appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium, type Browser } from "playwright";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";
import type { Aimed, Coming, Seen, Went, Written } from "./penOnOldPicturePage";

declare const process: { env: Record<string, string | undefined> };
const OUT = process.env.HW_PEN_OUT ?? "";
const TEXT = Array.from({ length: 600 }, (_, i) => (i % 4 === 3 ? `row ${i + 1} of plain text` : `# Heading ${i + 1} of the note`)).join("\n");
const TABLE = 30, withTable = (at: number) => TEXT.split("\n").map((l, i) => (i + 1 >= at && i + 1 < at + TABLE ? `| part ${i + 2 - at} | of the table |` : l)).join("\n");
const EXTRA_CSS = `.cm-table-widget table{border-collapse:collapse} .cm-table-widget td{padding:0;line-height:24px} .cm-table-widget tr:nth-child(n+16) td{border-top:1px solid #ccc}
.cm-content{letter-spacing:calc(8.796875px - 1ch)} body { --size-4-8: 32px; --file-margins: 32px 32px; --file-folding-offset: 24px; margin: 0; background: #fff; }
.view-content>.markdown-source-view.mod-cm6>.cm-editor>.cm-scroller{padding:var(--file-margins)}
.markdown-source-view.mod-cm6 .cm-content>*{margin:0!important;display:block}`;

let browser: Browser, script = "";
const here = (f: string) => fileURLToPath(new URL(f, import.meta.url));
export function openBrowser() {
	beforeAll(async () => {
		script = (await build({ entryPoints: [here("./penOnOldPicturePage.ts")], bundle: true, write: false, format: "iife", platform: "browser", logLevel: "error", alias: { obsidian: here("./iphoneObsidianStub.ts") } })).outputFiles[0]!.text;
		browser = await chromium.launch({ headless: true, ignoreDefaultArgs: ["--hide-scrollbars"] });
	}, 180_000);
	afterAll(() => browser?.close());
}

export type Way = { at: number; when: number | "fingers down" | "painted"; beside?: number; about?: number; from?: number; via?: number; to?: number; canvas?: boolean; ink?: boolean; palm?: number; alone?: boolean; long?: number; table?: number; row?: number; in?: boolean; tall?: boolean; far?: boolean; foot?: number; type?: string; over?: number; aside?: boolean; inkAt?: number; finger?: "writes" | "drags"; wheel?: number; home?: boolean };
export const INKED = (about: number) => Array.from({ length: 11 }, (_, i) => about - 25 + i * 5).filter(n => n > 0 && n <= 600);
type High = { heading: number; plain: number; bare: number };
export type Old = { lines: (number | null)[]; first: { inked: number[]; off: (number | null)[] } | null; now: (number | null)[] | null; starts: [x: number, y: number][]; file: string };
const LANDINGS = 3;
async function landAnew(way: Way) {
	const came: (number | null)[] = [];
	for (;;) {
		const r = await land(way), { aimed, atOnce, rest, back } = r, quiet = way.alone || way.finger === "drags";
		came.push(aimed.frames);
		const there = atOnce.line !== null && (way.palm !== undefined || [aimed.line, aimed.laid].includes(atOnce.line)), stays = rest.line === atOnce.line && back.line === atOnce.line;
		const kept = [r.under, r.later, r.last].every(o => o.file === r.old.file), onLine = aimed.line === null || aimed.line < 0 || (there && stays);
		const wrong = r.errors.length > 0 || (quiet ? atOnce.made !== 0 : !aimed.taken || atOnce.made !== 1 || !onLine || !kept);
		if (typeof way.when !== "number" || !aimed.frames || wrong || came.length === LANDINGS) return { ...r, aimed: { ...aimed, came } };
		console.log(`LANDED ANEW, frames between the fingers' lift and the pen ${JSON.stringify(came)}, old ink as it was in the file ${kept}: ${JSON.stringify({ way, ...r }, (key, value) => (key === "file" ? undefined : value))}`);
	}
}
const landings = new Map<Way, ReturnType<typeof landAnew>>();
export const landed = (name: string, way: Way) => {
	if (!landings.has(way)) landings.set(way, landAnew(way).then(r => { if (OUT) appendFileSync(OUT, JSON.stringify({ name, ...r }) + "\n"); return r; }));
	return landings.get(way)!;
};
async function land(way: Way) {
	const context = await browser.newContext({ viewport: { width: 1440, height: 960 }, deviceScaleFactor: 1, hasTouch: true }), about = way.about ?? 201, narrows = (way.to ?? 0.25) / (way.from ?? 1);
	try {
		const page = await context.newPage(), call = <T>(of: string, what: string, ...a: unknown[]): Promise<T> => page.evaluate(([of, what, a]) => (window as any)[of][what](...a), [of, what, a] as const) as Promise<T>;
		await page.setContent('<!doctype html><body class="theme-light"></body>');
		await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS + EXTRA_CSS });
		await page.addScriptTag({ content: script });
		const text = way.table ? withTable(way.table) : TEXT, headings = text.split("\n").slice(0, about - 1).filter(l => l.startsWith("# ")).length;
		await call("zc", "mount", { text, theme: "stock", readable: false, gutter: false, blocks: true, history: true, paneX: 60, paneW: 1300, paneH: 840 });
		await call("po", "dress", way.tall ? 34 : 22);
		if (way.canvas ?? true) await call("zc", "canvas", true);
		if (way.ink) for (const n of INKED(way.inkAt ?? about)) await call("hd", "old", `old-${n}`, "pen", way.aside ? 5200 : 40, (n - 0.5) * 24);
		if (!way.far) await call("hd", "readTo", about * (way.tall ? 33 : 24) + 400);
		if (way.over) await call("po", "over", way.over);
		await page.waitForTimeout(500);
		const before = await call<High>("po", "high");
		if (way.from) { await call("hd", "press", way.from); await page.waitForTimeout(700); }
		const aim = await call<{ x: number; y: number }>("zl", "aimOn", ...(way.in ? ["a table", 0, "top"] : ["a heading far from any block", headings, "middle"]));
		if (way.aside) { await call("po", "aside", 5000); aim.x = 360; }
		const read = { above: headings, drawn: await call<number>("po", "drawnAbove", about) };
		if (way.ink) await page.waitForTimeout(1000);
		await call("po", "watch");
		const selected = way.finger ? await call<number>("po", "finger", way.finger) : 0;
		const old = await call<Old>("po", "old");
		const cdp = await page.context().newCDPSession(page);
		const pair = (spread: number) => [-1, 1].map((side, i) => ({ id: i + 1, x: aim.x + side * 0.4 * spread, y: aim.y + side * 0.3 * spread, radiusX: 11, radiusY: 11, force: 1 }));
		const touch = (type: "touchStart" | "touchMove" | "touchEnd", touchPoints: ReturnType<typeof pair>) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints });
		await touch("touchStart", pair(520));
		const via = way.via ?? (1 + narrows) / 2, spread = (i: number) => 520 * (i <= 12 ? 1 + (via - 1) * i / 12 : via + (narrows - via) * (i - 12) / 12);
		for (let i = 1; i <= 24; i++) { await touch("touchMove", pair(spread(i))); await page.waitForTimeout(12); }
		await call("pz", "still", 20_000);
		const y = way.foot ? await call<number>("po", "underLast", way.foot) : way.row || way.over ? await call<number>("po", "middleOf", way.over ?? -way.row!) : await call<number>("po", "middleAt", aim.y + way.at), pen: Coming = { x: aim.x - 60 + (way.beside ?? 0), y, after: typeof way.when === "number" ? way.when : null, long: way.long ?? 12, palm: way.palm, alone: way.alone, type: way.type, redraws: way.over, finger: way.finger };
		if (way.when === "fingers down") { await call("po", "comes", pen); await touch("touchEnd", []); }
		else if (way.wheel) {
			await touch("touchEnd", []);
			await page.waitForTimeout(1200);
			await page.mouse.move(aim.x, aim.y);
			await page.mouse.wheel(0, way.wheel);
			await page.waitForTimeout(500);
			await call("po", "comes", { ...pen, y: await call<number>("po", "middleAt", aim.y + way.at) });
		}
		else { const comes = call("po", "afterLift", pen); await page.waitForTimeout(50); await touch("touchEnd", []); await comes; }
		const atOnce = await call<Written>("po", "written"), aimed = await call<Aimed>("po", "aimed"), under = await call<Old>("po", "old"), stands = [await call<number[]>("po", "stands")];
		await page.waitForTimeout(1200);
		await call("pz", "inkPassed", 20_000);
		stands.push(await call<number[]>("po", "stands"));
		const seen = await call<Seen>("po", "seen");
		const rest = await call<Written>("po", "written"), after = await call<High>("po", "high"), later = await call<Old>("po", "old");
		const went = way.home ? await call<Went>("po", "went", 10_000) : null;
		if (way.home) { await page.waitForTimeout(1000); stands.push(await call<number[]>("po", "stands")); }
		const left = await call<number>("po", "left");
		await call("hd", "press", 1);
		await page.waitForTimeout(1000);
		return { selected, read, errors: (await call<{ errors: string[] }>("zc", "read")).errors, before, after, stands, went, left, aimed, seen, atOnce, rest, back: await call<Written>("po", "written"), old, under, later, last: await call<Old>("po", "old") };
	} finally { await context.close(); }
}

const premises = (r: Awaited<ReturnType<typeof land>>, way: Way, say: string) => {
	expect([r.before, way.to ? r.aimed.k === 1 : r.after.heading > 29], `premise: a heading's row is as high as a line of plain text at 100 percent, and 5 px or more higher where the zoom ends, if it does not end at 100: ${say}`).toEqual([{ heading: way.tall ? 36 : 24, plain: 24, bare: 0 }, true]);
	expect([(r.aimed.line !== null) !== !!way.foot, r.aimed.taken, r.atOnce.made], `premise: there was a line under the pen, or none if it was put under the last one, the plugin took it, and it made one stroke: ${say}`).toEqual([true, true, 1]);
	if (way.when === "painted") expect(r.aimed.noted, `premise: the frame the pen goes by was painted after the fingers' lift, counted from there: ${say}`).toBeGreaterThan(0);
	if (typeof way.when !== "number") return;
	expect(r.aimed.frames, `premise: no frame came between the fingers' lift and the pen: ${say}`).toBe(0);
	if ((way.at || (way.row && !way.in)) && !way.to) expect(r.aimed.laid, `premise: the line painted under the pen is not the one laid out there: ${say}`).not.toBe(r.aimed.line);
};
export const judged = async (name: string, way: Way) => { const r = await landed(name, way), { old: _, under: __, later: ___, last: ____, ...short } = r, say = JSON.stringify(short); premises(r, way, say); return { ...r, say }; };
