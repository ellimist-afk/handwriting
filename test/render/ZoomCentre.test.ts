import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";
import { decodePng } from "./pngInk";

const THEME_CSS = readFileSync(fileURLToPath(new URL("./fixtures/minimal-9.0.2-theme.css", import.meta.url)), "utf8");
const STOCK_CSS = `
body { --file-folding-offset: 24px; --font-ui-smaller: 12px; }
.theme-light { --background-primary: #ffffff; --text-normal: #222222; --text-faint: #ababab; --background-modifier-border: #e0e0e0; }
.theme-dark { --background-primary: #1e1e1e; --text-normal: #dadada; --text-faint: #666666; --background-modifier-border: #363636; }
.markdown-source-view.mod-cm6 .cm-gutters{flex:0 0 auto;background-color:transparent;color:var(--text-faint)!important;border-right:none!important;margin-inline-end:var(--file-folding-offset);font-size:var(--font-ui-smaller);z-index:1;font-variant:tabular-nums}
`;
const FILE_MARGINS_CSS = `body { --size-4-2: 8px; --size-4-4: 16px; --size-4-6: 24px; --size-4-8: 32px; --size-4-12: 48px;
--file-margins-x: var(--size-4-8); --file-margins-y: var(--size-4-8); --file-margins: var(--file-margins-y) var(--file-margins-x); }
.view-content>.markdown-source-view.mod-cm6>.cm-editor>.cm-scroller{padding:var(--file-margins)}
`;
const BASE_CSS = `body { margin: 0; background: var(--background-primary); }
.markdown-source-view.mod-cm6 { color: var(--text-normal); }
.markdown-source-view.mod-cm6 .cm-gutters { background-color: transparent; }`;

const TEXT = Array.from({ length: 80 }, (_, i) => i % 6 === 0 ? "" : "line " + (i + 1) + " of a note to write on, long enough that it wraps at a readable width and at a wide one too").join("\n");

let script: string;
let browser: Browser;

beforeAll(async () => {
	const b = await build({ entryPoints: [fileURLToPath(new URL("./zoomCentrePage.ts", import.meta.url))], bundle: true, write: false, format: "iife",
		platform: "browser", alias: { obsidian: fileURLToPath(new URL("./iphoneObsidianStub.ts", import.meta.url)) } });
	script = b.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
}, 180_000);
afterAll(async () => { await browser?.close(); });

type Box = { l: number; r: number; t: number; b: number; w: number; h: number };
type Read = { k: number; scale: number; canvas: boolean; preview: boolean; bounce: boolean; client: { l: number; r: number; t: number; b: number };
	col: Box; line: Box | null; sizer: Box | null; page: Box | null; gutter: Box | null; pane: Box | null;
	scrollLeft: number; scrollWidth: number; clientWidth: number; pan: number[]; strokes: number; inkSame: boolean; errors: string[];
	why: { pad: string; centre: number | null; reserve: number | null; numbersMove: string | null; ownLines: boolean | null } };
type Theme = "stock" | "minimal";
type Mode = { theme: Theme; readable?: boolean; gutter?: boolean; dark?: boolean; paneW?: number; paneH?: number; history?: boolean; lineWidth?: "wide" | "max"; text?: string; blocks?: boolean; paneClass?: string; viewW?: number; pictures?: boolean };

async function open(mode: Mode): Promise<{ page: Page; m: Read }> {
	const page = await (await browser.newContext({ viewport: { width: mode.viewW ?? 1600, height: 960 }, deviceScaleFactor: 1 })).newPage();
	await page.setContent(`<!doctype html><body class="${mode.dark ? "theme-dark" : "theme-light"}"></body>`);
	await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS + FILE_MARGINS_CSS + (mode.theme === "stock" ? STOCK_CSS : "") });
	if (mode.theme === "minimal") await page.addStyleTag({ content: THEME_CSS });
	await page.addStyleTag({ content: BASE_CSS });
	await page.addScriptTag({ content: script });
	const m = await page.evaluate(o => (window as any).zc.mount(o), { text: TEXT, paneX: 60, paneW: 1400, paneH: 820, readable: true, gutter: true, ...mode }) as Read;
	return { page, m };
}
const zc = <T = Read>(p: Page, fn: string, ...args: unknown[]): Promise<T> => p.evaluate(([f, a]) => (window as any).zc[f as string](...(a as unknown[])), [fn, args] as const) as Promise<T>;
const close = (p: Page) => p.context().close();
const centre = (b: { l: number; r: number }) => (b.l + b.r) / 2;
const off = (m: Read) => centre(m.col) - centre(m.client);
const show = (r: unknown) => JSON.stringify(r);

const CONFIGS: Mode[] = [];
for (const theme of ["stock", "minimal"] as const) for (const readable of [true, false]) for (const gutter of [true, false]) CONFIGS.push({ theme, readable, gutter });
const tag = (m: Mode) => `${m.theme}, readable line length ${m.readable ? "on" : "off"}, line numbers ${m.gutter ? "on" : "off"}`;

describe("C1: at 50 percent by the bar's step the text column sits in the middle of the pane", () => {
	for (const mode of CONFIGS) {
		it(`C1 ${tag(mode)}`, async () => {
			const o = await open(mode);
			try {
				const m = o.m;
				expect(m.k, show(m)).toBe(1);
				expect(m.canvas, "premise: Infinite canvas off").toBe(false);
				const z = await zc(o.page, "zoom", 0.5);
				expect(z.k, show(z)).toBeCloseTo(0.5, 6);
				expect(z.page, `a page at 50 percent: ${show(z)}`).not.toBeNull();
				expect(Math.abs(off(z)), `the text column's centre against the pane's at 50 percent: ${show(z)}`).toBeLessThanOrEqual(1);
				expect(Math.abs(centre(z.page!) - centre(z.client)), `the page's centre against the pane's: ${show(z)}`).toBeLessThanOrEqual(1);
				expect(z.scrollWidth, `no sideways room at 50 percent: ${show(z)}`).toBeLessThanOrEqual(z.clientWidth);
				expect(z.scrollLeft, show(z)).toBe(0);
				expect(z.col.w, show({ m, z })).toBeCloseTo(m.col.w * 0.5, 0);
				expect(z.col.l - z.page!.l, `the column's place on the page: ${show({ m, z })}`).toBeCloseTo((m.col.l - m.client.l) * 0.5, 0);
				if (mode.gutter) expect(z.gutter!.l - z.page!.l, `the line numbers' place on the page: ${show({ m, z })}`).toBeCloseTo((m.gutter!.l - m.client.l) * 0.5, 0);
				const back = await zc(o.page, "zoom", 1);
				expect(back.k, show(back)).toBe(1);
				expect(Math.abs(back.col.l - m.col.l), `at 100 percent the column is where it was: ${show({ m, back })}`).toBeLessThanOrEqual(0.5);
				expect(Math.abs(back.col.r - m.col.r), show({ m, back })).toBeLessThanOrEqual(0.5);
				expect(back.inkSame, "the ink bytes").toBe(true);
				expect(back.errors, "page errors").toEqual([]);
			} finally { await close(o.page); }
		}, 180_000);
	}
});

describe("C2: after Fit lands below 100 percent the text column sits in the middle of the pane", () => {
	for (const mode of CONFIGS) {
		it(`C2 ${tag(mode)}`, async () => {
			const o = await open(mode);
			try {
				await zc(o.page, "addStroke", "fit-top", [[40, 60], [160, 90]]);
				await zc(o.page, "addStroke", "fit-low", [[60, 2600], [180, 2630]]);
				await zc(o.page, "quiet");
				const laid = await zc<string>(o.page, "inkGeometry");
				const f = await zc<Read & { fit: string }>(o.page, "fit");
				expect(f.fit, show(f)).toBe("fit");
				expect(f.k, `premise: Fit landed below 100 percent: ${show(f)}`).toBeLessThan(0.9);
				expect(Math.abs(off(f)), `the text column's centre against the pane's after Fit: ${show(f)}`).toBeLessThanOrEqual(1);
				expect(Math.abs(centre(f.page!) - centre(f.client)), `the page's centre: ${show(f)}`).toBeLessThanOrEqual(1);
				expect(f.scrollWidth, `no sideways room: ${show(f)}`).toBeLessThanOrEqual(f.clientWidth);
				expect(await zc<string>(o.page, "inkGeometry"), "the ink's points and look").toBe(laid);
				const bytes = await zc<string>(o.page, "inkBytes");
				const back = await zc(o.page, "zoom", 1);
				expect(back.k, show(back)).toBe(1);
				expect(await zc<string>(o.page, "inkBytes"), "the ink bytes, at 100 percent again").toBe(bytes);
			} finally { await close(o.page); }
		}, 180_000);
	}
});

it("C3: at 50 percent, the pane made narrower: the text column sits in the middle of the new pane", async () => {
	const o = await open({ theme: "stock", readable: true, gutter: true });
	try {
		const z = await zc(o.page, "zoom", 0.5);
		expect(z.k).toBeCloseTo(0.5, 6);
		const r = await zc(o.page, "resize", 1000);
		expect(r.k, show(r)).toBeCloseTo(0.5, 6);
		expect(r.client.r - r.client.l, `premise: the pane is narrower: ${show(r)}`).toBeLessThan(z.client.r - z.client.l - 300);
		expect(Math.abs(off(r)), `the column's centre against the new pane's: ${show(r)}`).toBeLessThanOrEqual(1);
		expect(Math.abs(centre(r.page!) - centre(r.client)), show(r)).toBeLessThanOrEqual(1);
		expect(r.scrollWidth, show(r)).toBeLessThanOrEqual(r.clientWidth);
		const w = await zc(o.page, "resize", 1500);
		expect(Math.abs(off(w)), `wider again: ${show(w)}`).toBeLessThanOrEqual(1);
		expect(w.inkSame).toBe(true);
	} finally { await close(o.page); }
}, 180_000);

it("C4: the bar's minus from 100 percent lands with the text column in the middle on the first frame", async () => {
	const o = await open({ theme: "stock", readable: true, gutter: true });
	try {
		const r = await zc<{ found: boolean; first: Read | null; rest: Read | null; labels?: unknown }>(o.page, "barMinus");
		expect(r.found, show(r)).toBe(true);
		const first = r.first!, rest = r.rest!;
		expect(first.k, `premise: the minus zoomed out: ${show(first)}`).toBeLessThan(1);
		expect(Math.abs(off(first)), `the first frame after the click: ${show(first)}`).toBeLessThanOrEqual(1);
		expect(Math.abs(off(rest)), `at rest: ${show(rest)}`).toBeLessThanOrEqual(1);
		expect(Math.abs(centre(rest.col) - centre(first.col)), `no glide after the first frame: ${show({ first, rest })}`).toBeLessThanOrEqual(0.5);
	} finally { await close(o.page); }
}, 180_000);

type Pinch = { held: { k: number; x: number; y: number; col: number; preview: boolean }[]; after: { k: number; col: number; preview: boolean; bounce: boolean }[]; rest: Read };

it("C5: a pinch to 50 percent holds the point under the fingers, then the note glides to the middle with no frame of jump", async () => {
	const o = await open({ theme: "stock", readable: true, gutter: true });
	try {
		const m = o.m;
		const cx = m.client.l + (m.client.r - m.client.l) * 0.32, cy = m.client.t + 300;
		const p = await zc<Pinch>(o.page, "pinch", 0.5, 24, cx, cy);
		const zoomed = p.held.filter(h => h.preview && h.k < 0.999);
		expect(zoomed.length, `premise: the pinch zoomed out: ${show(p.held)}`).toBeGreaterThan(5);
		const first = p.held.findIndex(h => h.preview && h.k < 0.999);
		for (const h of p.held.slice(first, first + 2)) expect(Math.abs(h.x - cx), `a takeover frame: ${show(h)}`).toBeLessThanOrEqual(25);
		for (const h of p.held.slice(first + 2)) {
			expect(Math.abs(h.x - cx), `the point under the fingers on x: ${show(h)}`).toBeLessThanOrEqual(1.5);
			expect(Math.abs(h.y - cy), `the point under the fingers on y: ${show(h)}`).toBeLessThanOrEqual(1.5);
		}
		const rest = p.rest;
		expect(rest.k, show(rest)).toBeLessThan(0.6);
		expect(Math.abs(off(rest)), `at rest the column sits in the middle: ${show(rest)}`).toBeLessThanOrEqual(1);
		const last = p.held.at(-1)!.col, to = centre(rest.col);
		const path = [last, ...p.after.map(a => a.col)];
		expect(Math.abs(path[1]! - last), `the lift's frame: ${show(p.after.slice(0, 4))}`).toBeLessThanOrEqual(Math.max(1, Math.abs(to - last) * 0.3));
		const dir = Math.sign(to - last);
		for (let i = 1; i < path.length; i++) expect((path[i]! - path[i - 1]!) * dir, `frame ${i} moved back: ${show(path)}`).toBeGreaterThanOrEqual(-0.5);
		const moving = path.slice(1).filter((c, i) => Math.abs(c - path[i]!) > 0.25).length;
		if (Math.abs(to - last) > 4) expect(moving, `a glide, not a jump: ${show(path)}`).toBeGreaterThanOrEqual(3);
		expect(Math.abs(path.at(-1)! - to), show(path)).toBeLessThanOrEqual(0.5);
		expect(rest.inkSame).toBe(true);
	} finally { await close(o.page); }
}, 180_000);

it("C8: a pinch in from 75 to 840 percent holds the point under the fingers on every frame after the takeover", async () => {
	const o = await open({ theme: "stock", readable: true, gutter: true });
	try {
		const z = await zc(o.page, "zoom", 0.75);
		expect(Math.abs(off(z)), `premise: at 75 percent the column sits in the middle: ${show(z)}`).toBeLessThanOrEqual(1);
		const cx = z.line!.l + z.line!.w * 0.3, cy = z.client.t + 300;
		const p = await zc<Pinch>(o.page, "pinch", 8.4, 24, cx, cy);
		const zoomed = p.held.filter(h => h.preview && Math.abs(h.k - z.k) > 1e-3);
		expect(zoomed.at(-1)!.k, `premise: the pinch went past 800 percent: ${show(p.held)}`).toBeGreaterThan(8);
		for (const h of zoomed.slice(0, 2)) expect(Math.abs(h.x - cx), `a takeover frame: ${show(h)}`).toBeLessThanOrEqual(25);
		for (const h of zoomed.slice(2)) {
			expect(Math.abs(h.x - cx), `the point under the fingers on x: ${show(h)}`).toBeLessThanOrEqual(1.5);
			expect(Math.abs(h.y - cy), `the point under the fingers on y: ${show(h)}`).toBeLessThanOrEqual(1.5);
		}
		expect(p.rest.inkSame).toBe(true);
	} finally { await close(o.page); }
}, 180_000);

async function redBox(p: Page, clip: { x: number; y: number; width: number; height: number }) {
	const shot = decodePng(await p.screenshot({ clip }));
	let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
	for (let y = 0; y < shot.height; y++) for (let x = 0; x < shot.width; x++) {
		const i = (y * shot.width + x) * shot.channels, r = shot.px[i]!, g = shot.px[i + 1]!, b = shot.px[i + 2]!;
		if (r > 220 && g < 60 && b < 60) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
	}
	return Number.isFinite(x0) ? { l: clip.x + x0, r: clip.x + x1 + 1, t: clip.y + y0, b: clip.y + y1 + 1 } : null;
}

it("C6: at 50 percent in the middle, the pen draws where it touches", async () => {
	const o = await open({ theme: "stock", readable: true, gutter: true });
	try {
		const z = await zc(o.page, "zoom", 0.5);
		expect(Math.abs(off(z)), `premise: in the middle: ${show(z)}`).toBeLessThanOrEqual(1);
		const y = Math.round(z.client.t + 260), x0 = Math.round(z.col.l + z.col.w * 0.3), x1 = Math.round(z.col.l + z.col.w * 0.7);
		const pts = Array.from({ length: 9 }, (_, i) => [x0 + (x1 - x0) * i / 8, y]);
		const d = await zc<{ built: boolean; count: number; screen: number[][] }>(o.page, "pen", pts);
		expect(d.count, show(d)).toBe(1);
		const xs = d.screen.map(q => q[0]!);
		expect(Math.abs(Math.min(...xs) - x0), `the stroke's first point: ${show(d.screen)}`).toBeLessThanOrEqual(1);
		expect(Math.abs(Math.max(...xs) - x1), `the stroke's last point: ${show(d.screen)}`).toBeLessThanOrEqual(1);
		const ink = await redBox(o.page, { x: x0 - 30, y: y - 15, width: x1 - x0 + 60, height: 30 });
		expect(ink, "red ink painted at the touch").not.toBeNull();
		expect(Math.abs(centre(ink!) - (x0 + x1) / 2), `painted across the touch: ${show({ ink, x0, x1 })}`).toBeLessThanOrEqual(1.5);
		expect(Math.abs((ink!.t + ink!.b) / 2 - y), `painted on the touch's row: ${show({ ink, y })}`).toBeLessThanOrEqual(1.5);
	} finally { await close(o.page); }
}, 180_000);

it("C7: a stroke attached to its word at 100 percent stays on its word at 50 percent in the middle", async () => {
	const o = await open({ theme: "stock", readable: true, gutter: true });
	try {
		const w = (await zc<Box | null>(o.page, "word", 2, "write"))!;
		expect(w, "premise: the word is on the screen").not.toBeNull();
		const y = Math.round((w.t + w.b) / 2);
		const pts = Array.from({ length: 7 }, (_, i) => [Math.round(w.l + 2 + (w.w - 4) * i / 6), y]);
		const d = await zc<{ count: number; ids: string[] }>(o.page, "pen", pts);
		expect(d.count, show(d)).toBe(1);
		const a = await zc<{ attached: boolean }>(o.page, "attach", d.ids);
		expect(a.attached, `premise: the stroke is attached: ${show(a)}`).toBe(true);
		const ink100 = await redBox(o.page, { x: Math.round(w.l - 30), y: Math.round(w.t - 20), width: Math.round(w.w + 60), height: Math.round(w.h + 40) });
		expect(ink100, "premise: the ink is painted on its word").not.toBeNull();
		const z = await zc(o.page, "zoom", 0.5);
		expect(Math.abs(off(z)), `premise: in the middle: ${show(z)}`).toBeLessThanOrEqual(1);
		const w50 = (await zc<Box | null>(o.page, "word", 2, "write"))!;
		const ink50 = await redBox(o.page, { x: Math.round(w50.l - 20), y: Math.round(w50.t - 12), width: Math.round(w50.w + 40), height: Math.round(w50.h + 24) });
		expect(ink50, show({ w50, z })).not.toBeNull();
		expect(Math.abs((centre(ink50!) - centre(w50)) - (centre(ink100!) - centre(w)) * 0.5), `on its word across: ${show({ ink100, w, ink50, w50 })}`).toBeLessThanOrEqual(1);
		expect(Math.abs(((ink50!.t + ink50!.b) / 2 - (w50.t + w50.b) / 2) - ((ink100!.t + ink100!.b) / 2 - (w.t + w.b) / 2) * 0.5), `on its word down: ${show({ ink100, w, ink50, w50 })}`).toBeLessThanOrEqual(1);
	} finally { await close(o.page); }
}, 180_000);

type End = { k: number; canvas: boolean; top: number; pageHeight: number | null; sizerHeight: number | null; room: number; page: Box | null; lastBottom: number | null;
	scrollTop: number; scrollHeight: number; clientHeight: number; strokes: number; errors: string[] };
const WAYS: [string, (p: Page) => Promise<unknown>][] = [
	["50 percent by the bar's step", p => zc(p, "zoom", 0.5)],
	["Fit", async p => {
		await zc(p, "addStroke", "fit-top", [[40, 60], [160, 90]]);
		await zc(p, "addStroke", "fit-low", [[60, 2600], [180, 2630]]);
		await zc(p, "quiet");
		return zc(p, "fit");
	}],
	["25 percent", p => zc(p, "zoom", 0.25)],
	["75 percent", p => zc(p, "zoom", 0.75)],
	["a pinch to 50 percent", async p => {
		const m = await zc(p, "read");
		return zc(p, "pinch", 0.5, 24, centre(m.client), m.client.t + 300);
	}],
];

describe("C9: below 100 percent the page reaches the end of the note, and the pen writes on its last line", () => {
	for (const theme of ["stock", "minimal"] as const) for (const [way, go] of WAYS) {
		it(`C9 ${theme === "stock" ? "default theme" : "Minimal"}, ${way}`, async () => {
			const o = await open({ theme, readable: true, gutter: true });
			try {
				await go(o.page);
				const e = await zc<End>(o.page, "toNoteEnd");
				expect(e.k, `premise: below 100 percent: ${show(e)}`).toBeLessThan(0.9);
				expect(e.canvas, "premise: Infinite canvas off").toBe(false);
				expect(e.pageHeight, `a page: ${show(e)}`).not.toBeNull();
				if (e.strokes) expect(e.room, `premise: room under the text: ${show(e)}`).toBeGreaterThan(e.sizerHeight!);
				else expect(e.room, "premise: no room on a note without ink").toBe(0);
				expect(Math.abs(e.pageHeight! - (e.top + Math.max(e.sizerHeight!, e.room))), `the page's height against the note's: ${show(e)}`).toBeLessThanOrEqual(1);
				expect(e.page!.b, `the page's bottom against the last line's: ${show(e)}`).toBeGreaterThanOrEqual(e.lastBottom! - 0.5);
				const w = await zc<Box | null>(o.page, "word", 80, "note to write");
				expect(w, "premise: the last line is on the screen").not.toBeNull();
				const y = (w!.t + w!.b) / 2;
				const d = await zc<{ count: number }>(o.page, "pen", Array.from({ length: 5 }, (_, i) => [w!.l + 2 + (w!.w - 4) * i / 4, y]));
				expect(d.count, `a stroke on the last line: ${show({ w, d, e })}`).toBe(1);
				const at = await zc<End>(o.page, "toNoteEnd");
				await zc(o.page, "canvas", true);
				const back = await zc<End>(o.page, "canvas", false);
				expect(back.k, show({ at, back })).toBeCloseTo(at.k, 6);
				expect(back.scrollTop, `the scroll after the mode change: ${show({ at, back })}`).toBeGreaterThanOrEqual(at.scrollTop - 2);
				expect(back.errors, "page errors").toEqual([]);
			} finally { await close(o.page); }
		}, 180_000);
	}
});

type Switch = { first: Read; rest: Read };

describe("C10: below 100 percent, Infinite canvas on and off again: the middle goes and comes back on the next frame", () => {
	for (const theme of ["stock", "minimal"] as const) {
		it(`C10 ${theme === "stock" ? "default theme" : "Minimal"}, at 50 percent`, async () => {
			const o = await open({ theme, readable: true, gutter: true });
			try {
				const z = await zc(o.page, "zoom", 0.5);
				expect(Math.abs(off(z)), `premise: at 50 percent the column sits in the middle: ${show(z)}`).toBeLessThanOrEqual(1);
				const on = await zc<Switch>(o.page, "canvasNow", true);
				expect(on.first.canvas, "premise: Infinite canvas on").toBe(true);
				expect(on.first.k, show(on.first)).toBeCloseTo(0.5, 6);
				expect(on.first.page, `no regular page with Infinite canvas on: ${show(on.first)}`).toBeNull();
				expect(on.first.why.centre ?? 0, `the middle comes off on the next frame: ${show(on.first)}`).toBe(0);
				expect(on.first.why.pad, `the scroller's own padding on the next frame: ${show({ m: o.m.why, first: on.first.why })}`).toBe(o.m.why.pad);
				expect(Math.abs(centre(on.rest.col) - centre(on.first.col)), `no move after the next frame: ${show(on)}`).toBeLessThanOrEqual(0.5);
				const back = await zc<Switch>(o.page, "canvasNow", false);
				expect(back.first.canvas, "premise: Infinite canvas off").toBe(false);
				expect(back.first.k, show(back.first)).toBeCloseTo(0.5, 6);
				expect(Math.abs(off(back.first)), `the text column's centre against the pane's on the next frame: ${show(back.first)}`).toBeLessThanOrEqual(1);
				expect(back.first.page, `a page on the next frame: ${show(back.first)}`).not.toBeNull();
				expect(Math.abs(centre(back.first.page!) - centre(back.first.client)), `the page's centre: ${show(back.first)}`).toBeLessThanOrEqual(1);
				expect(Math.abs(centre(back.rest.col) - centre(back.first.col)), `no glide after the next frame: ${show(back)}`).toBeLessThanOrEqual(0.5);
				expect(back.rest.inkSame, "the ink bytes").toBe(true);
				expect(back.rest.errors, "page errors").toEqual([]);
			} finally { await close(o.page); }
		}, 180_000);
	}
});

it("C11: Minimal, line numbers on: the pane resized at 75 percent, then a pinch in to 200 percent: the text sits on the page where it does with no resize", async () => {
	const mode: Mode = { theme: "minimal", readable: true, gutter: true };
	const pinchIn = async (o: { page: Page }) => {
		const z = await zc(o.page, "read");
		expect(Math.abs(off(z)), `premise: at 75 percent the column sits in the middle: ${show(z)}`).toBeLessThanOrEqual(1);
		const p = await zc<Pinch>(o.page, "pinch", 2, 24, z.line!.l + z.line!.w * 0.3, z.client.t + 300);
		return { z, rest: p.rest };
	};
	const a = await open({ ...mode, paneW: 1400 });
	const b = await open({ ...mode, paneW: 1100 });
	try {
		await zc(a.page, "zoom", 0.75);
		const resized = await zc(a.page, "resize", 1100);
		expect(resized.client.r - resized.client.l, `premise: the pane is narrower: ${show(resized)}`).toBeLessThan(a.m.client.r - a.m.client.l - 200);
		await zc(b.page, "zoom", 0.75);
		const withResize = await pinchIn(a), without = await pinchIn(b);
		expect(withResize.rest.k, `premise: past 100 percent: ${show(withResize.rest)}`).toBeGreaterThan(1.5);
		expect(withResize.rest.k, show({ a: withResize.rest, b: without.rest })).toBeCloseTo(without.rest.k, 3);
		expect(withResize.rest.page && without.rest.page, `a page at 200 percent: ${show({ a: withResize.rest, b: without.rest })}`).toBeTruthy();
		const at = (r: Read) => r.col.l - r.page!.l;
		expect(Math.abs(at(withResize.rest) - at(without.rest)), `the text's left on the page at 200 percent, resized at 75 against not: ${show({
			resized: resized.why, a: { col: withResize.rest.col, page: withResize.rest.page, why: withResize.rest.why },
			b: { col: without.rest.col, page: without.rest.page, why: without.rest.why } })}`).toBeLessThanOrEqual(1);
		expect(withResize.rest.inkSame).toBe(true);
	} finally { await close(a.page); await close(b.page); }
}, 180_000);

type PenSwitch = { built: boolean; switched: boolean; count: number; lines: Box[]; drawn: number[][]; stored: number[][]; rest: Read };
const toSegment = (p: number[], a: number[], b: number[]) => {
	const dx = b[0]! - a[0]!, dy = b[1]! - a[1]!, len = dx * dx + dy * dy;
	const t = len > 0 ? Math.max(0, Math.min(1, ((p[0]! - a[0]!) * dx + (p[1]! - a[1]!) * dy) / len)) : 0;
	return Math.hypot(p[0]! - (a[0]! + t * dx), p[1]! - (a[1]! + t * dy));
};

describe("C12: at 50 percent, Infinite canvas on or the zoom off while the pen is down: the text holds still under the pen, and the stroke stays on the words it was drawn over", () => {
	for (const theme of ["stock", "minimal"] as const) for (const kind of ["canvas", "zoom"] as const) {
		const way = kind === "canvas" ? "Infinite canvas turned on" : "zoom in regular notes turned off";
		it(`C12 ${theme === "stock" ? "default theme" : "Minimal"}, ${way} mid-stroke`, async () => {
			const o = await open({ theme, readable: true, gutter: true });
			try {
				const z = await zc(o.page, "zoom", 0.5);
				expect(Math.abs(off(z)), `premise: at 50 percent the column sits in the middle: ${show(z)}`).toBeLessThanOrEqual(1);
				expect(z.why.centre ?? 0, `premise: the middle is on: ${show(z.why)}`).toBeGreaterThan(0);
				const y0 = Math.round(z.client.t + 200), x0 = Math.round(z.col.l + z.col.w * 0.25), x1 = Math.round(z.col.l + z.col.w * 0.75);
				const pts = Array.from({ length: 12 }, (_, i) => [Math.round(x0 + (x1 - x0) * i / 11), Math.round(y0 + (x1 - x0) * i / 11)]);
				const d = await zc<PenSwitch>(o.page, "penSwitch", pts, 5, kind);
				expect(d.built && d.switched, `premise: a stroke, and the switch made while the pen was down: ${show(d)}`).toBe(true);
				expect(d.count, show(d)).toBe(1);
				const still = d.lines[0]!;
				const moved = Math.max(...d.lines.map(l => Math.abs(l.l - still.l) + Math.abs(l.t - still.t)));
				expect.soft(moved, `the text moved under the pen before the lift (its first line's box): ${show(d.lines)}`).toBeLessThanOrEqual(0.5);
				const strayed = Math.max(...d.drawn.map(p => Math.min(...d.stored.slice(1).map((q, i) => toSegment(p, d.stored[i]!, q)))));
				expect.soft(strayed, `the points drawn after the switch, against the stroke as stored (note px): ${show({ drawn: d.drawn, stored: d.stored })}`).toBeLessThanOrEqual(1.5);
				expect(d.rest.why.centre ?? 0, `the middle is off after the lift: ${show(d.rest)}`).toBe(0);
				expect(d.rest.page, `no regular page after the lift: ${show(d.rest)}`).toBeNull();
				expect(d.rest.errors, "page errors").toEqual([]);
			} finally { await close(o.page); }
		}, 180_000);
	}
});

type OnWord = { word: Box | null; ink: Box | null; all?: Box | null };
type EndWithoutLift = { contact: boolean; switched: boolean; held: boolean; ended: boolean; lines: Box[]; cut: Read; cutWord: OnWord; rest: Read; restWord: OnWord };
const inkOnWord = (s: OnWord) => s.word && s.ink ? [s.ink.l - s.word.l, s.ink.t - s.word.t, s.ink.r - s.word.r, s.ink.b - s.word.b] : null;

describe("C13: at 50 percent, Infinite canvas turned on while a contact is down that then ends with no lift: the middle comes off at that end", () => {
	for (const theme of ["stock", "minimal"] as const) for (const how of ["finger", "undo"] as const) {
		const way = how === "finger" ? "finger ink cut by a second finger" : "an undo with the eraser down";
		it(`C13 ${theme === "stock" ? "default theme" : "Minimal"}, ${way}`, async () => {
			const o = await open({ theme, readable: true, gutter: true, history: true });
			try {
				const z = await zc(o.page, "zoom", 0.5);
				expect(Math.abs(off(z)), `premise: at 50 percent the column sits in the middle: ${show(z)}`).toBeLessThanOrEqual(1);
				expect(z.why.centre ?? 0, `premise: the middle is on: ${show(z.why)}`).toBeGreaterThan(0);
				for (const line of [2, 5]) {
					const w = (await zc<Box | null>(o.page, "word", line, "write"))!;
					const y = Math.round((w.t + w.b) / 2);
					const s = await zc<{ count: number }>(o.page, "pen", Array.from({ length: 6 }, (_, i) => [Math.round(w.l + 2 + (w.w - 4) * i / 5), y]));
					expect(s.count, `premise: the stroke on line ${line}: ${show(s)}`).toBe(1);
				}
				const word = (await zc<Box | null>(o.page, "word", 2, "write"))!;
				const before = { word, ink: await zc<Box | null>(o.page, "inkNear", word) };
				expect(before.ink, `premise: the ink on line 2's word is painted: ${show(before)}`).not.toBeNull();
				const y0 = Math.round(z.client.t + 200), x0 = Math.round(z.col.l + z.col.w * 0.25), x1 = Math.round(z.col.l + z.col.w * 0.75);
				const pts = Array.from({ length: 12 }, (_, i) => [Math.round(x0 + (x1 - x0) * i / 11), Math.round(y0 + (x1 - x0) * i / 11)]);
				const d = await zc<EndWithoutLift>(o.page, "endWithoutLift", pts, 5, how, [2, "write"]);
				const brief = { contact: d.contact, switched: d.switched, held: d.held, ended: d.ended, lines: d.lines, cut: d.cut.why, rest: d.rest.why };
				expect(d.contact && d.switched && d.held, `premise: the contact, held, and the switch made while it was down: ${show(brief)}`).toBe(true);
				expect(d.ended, `premise: the contact ended with nothing lifted: ${show(brief)}`).toBe(true);
				const still = d.lines[0]!;
				const moved = Math.max(...d.lines.map(l => Math.abs(l.l - still.l) + Math.abs(l.t - still.t)));
				expect.soft(moved, `the text moved before the contact ended (its first line's box): ${show(d.lines)}`).toBeLessThanOrEqual(0.5);
				expect.soft(d.cut.why.centre ?? 0, `the middle is off once the contact has ended, nothing lifted: ${show(d.cut)}`).toBe(0);
				expect.soft(d.cut.page, `no regular page once the contact has ended: ${show(d.cut)}`).toBeNull();
				expect(d.cut.strokes, `the cut finger stroke is not kept; the undo takes line 5's stroke: ${show(brief)}`).toBe(how === "finger" ? 2 : 1);
				const ref = inkOnWord(before)!;
				for (const [when, s] of [["once the contact has ended", d.cutWord], ["after the lift", d.restWord]] as const) {
					const now = inkOnWord(s);
					expect.soft(now, `line 2's ink painted on its word ${when}: ${show({ before, now: s })}`).not.toBeNull();
					const strayed = now ? Math.max(...now.map((v, i) => Math.abs(v - ref[i]!))) : Infinity;
					if (now) expect.soft(strayed, `line 2's ink against its word ${when}, against before the switch: ${show({ before, now: s })}`).toBeLessThanOrEqual(1.5);
				}
				expect(d.rest.why.centre ?? 0, `the middle stays off after the lift: ${show(d.rest)}`).toBe(0);
				expect(d.rest.errors, "page errors").toEqual([]);
			} finally { await close(o.page); }
		}, 180_000);
	}
});

const EVERYWHERE: Box = { l: -1e6, r: 1e6, t: -1e6, b: 1e6, w: 2e6, h: 2e6 };
const SECOND_ROW = "width and at";
const LAST_WORDS = ["wide one too", "one too", "too"];
const strokeAcross = (p: Page, b: Box) => {
	const y = Math.round((b.t + b.b) / 2);
	return zc<{ count: number; built: boolean }>(p, "pen", Array.from({ length: 9 }, (_, i) => [Math.round(b.l + 2 + (b.w - 4) * i / 8), y]));
};
const inkAgainst = (ink: Box, w: Box, k: number) => [(ink.l - w.l) / k, (ink.r - w.r) / k, ((ink.t + ink.b) / 2 - (w.t + w.b) / 2) / k];

type OnRow = { o: Awaited<ReturnType<typeof open>>; line: number; text: string; words: Box; ink: Box; bytes: string };

async function strokeOnLaterRow(mode: Mode, first: number, ...texts: string[]): Promise<OnRow> {
	const o = await open({ ...mode, gutter: true, paneW: first });
	await zc(o.page, "colour", "Blue", "#0000ff");
	const lead = (await zc<Box | null>(o.page, "word", 4, "note to write"))!;
	const under = await zc<string[]>(o.page, "hit", Math.round(lead.l + 2), Math.round((lead.t + lead.b) / 2));
	const blue = await strokeAcross(o.page, lead);
	expect(blue.count, `premise: the stroke where the note opened: ${show({ lead, under, blue, m: o.m })}`).toBe(1);
	if (first !== 600) await zc(o.page, "resize", 600);
	await zc(o.page, "colour", "Red", "#ff0000");
	let text = "", rows: Box[] = [];
	for (text of texts) if ((rows = (await zc<Box[] | null>(o.page, "spanRows", 2, text))!).length === 1) break;
	const first2 = (await zc<Box | null>(o.page, "word", 2, "note to write"))!;
	expect(rows.length === 1 && rows[0]!.t > first2.b - 1, `premise: the words on one row, below line 2's first: ${show({ rows, first2 })}`).toBe(true);
	const underRed = await zc<string[]>(o.page, "hit", Math.round(rows[0]!.l + 2), Math.round((rows[0]!.t + rows[0]!.b) / 2));
	const red = await strokeAcross(o.page, rows[0]!);
	expect(red.count, `premise: the stroke across the words: ${show({ rows, underRed, red })}`).toBe(1);
	const ink = await zc<Box | null>(o.page, "inkNear", EVERYWHERE, 0);
	expect(ink, "premise: the red stroke is painted").not.toBeNull();
	return { o, line: 2, text, words: rows[0]!, ink: ink!, bytes: await zc<string>(o.page, "inkBytes") };
}

async function expectOnItsWords(s: OnRow, k: number, tag: string) {
	const p = s.o.page;
	const rows = await zc<Box[] | null>(p, "spanRows", s.line, s.text), ink = await zc<Box | null>(p, "inkNear", EVERYWHERE, 0), r = await zc(p, "read");
	expect.soft(await zc<string>(p, "inkBytes"), `${tag}: the ink bytes`).toBe(s.bytes);
	expect.soft(r.k, `${tag}: premise: the zoom`).toBeCloseTo(k, 6);
	const ref = inkAgainst(s.ink, s.words, 1);
	const now = rows && rows.length === 1 && ink ? inkAgainst(ink, rows[0]!, k) : null;
	const drift = now ? Math.max(...now.map((v, i) => Math.abs(v - ref[i]!))) : Infinity;
	expect.soft(drift, `${tag}: the words against the stroke, note px from 100 percent: ${show({ words: s.words, ink: s.ink, rows, inkNow: ink, now, ref, why: r.why })}`).toBeLessThanOrEqual(2);
	expect.soft(r.errors, `${tag}: page errors`).toEqual([]);
}

describe("C14: a stroke on line 2's second row at 100 percent stays on its words below 100 percent, the note opened wide and the pane made narrow", () => {
	const minimal: Mode = { theme: "minimal", readable: true };
	for (const k of [0.95, 0.8, 0.7, 0.5]) {
		it(`C14 Minimal, readable line length on, opened at 1400 px and narrowed to 600 px: at ${Math.round(k * 100)} percent`, async () => {
			const s = await strokeOnLaterRow(minimal, 1400, SECOND_ROW);
			try {
				await zc(s.o.page, "zoom", k);
				await expectOnItsWords(s, k, `${Math.round(k * 100)} percent`);
			} finally { await close(s.o.page); }
		}, 180_000);
	}
	const controls: [Mode, number, string][] = [
		[{ theme: "stock", readable: true }, 1400, "default theme, opened at 1400 px and narrowed to 600 px"],
		[minimal, 600, "Minimal, opened at 600 px"],
	];
	for (const [mode, first, what] of controls) {
		it(`C14 control: ${what}, readable line length on: at 95, 80, 70 and 50 percent`, async () => {
			const s = await strokeOnLaterRow(mode, first, SECOND_ROW);
			try {
				for (const k of [0.95, 0.8, 0.7, 0.5]) {
					await zc(s.o.page, "zoom", k);
					await expectOnItsWords(s, k, `${Math.round(k * 100)} percent`);
				}
			} finally { await close(s.o.page); }
		}, 180_000);
	}
});

describe("C15: below 100 percent each line breaks where it breaks at 100 percent in the same pane, and ink stays on its words", () => {
	const rows: [string, Mode][] = [
		["default theme, readable line length on", { theme: "stock", readable: true }],
		["default theme, readable line length off", { theme: "stock", readable: false }],
		["Minimal, readable line length on", { theme: "minimal", readable: true }],
		["Minimal, readable line length off", { theme: "minimal", readable: false }],
		["Minimal wide, readable line length on", { theme: "minimal", readable: true, lineWidth: "wide" }],
		["Minimal max, readable line length on", { theme: "minimal", readable: true, lineWidth: "max" }],
	];
	for (const [what, mode] of rows) for (const first of [600, 1400]) {
		it(`C15 ${what}, ${first === 600 ? "opened at 600 px" : "opened at 1400 px and narrowed to 600 px"}`, async () => {
			const s = await strokeOnLaterRow(mode, first, ...LAST_WORDS);
			try {
				const lines = [2, 3, 4, 5];
				const at100 = await zc<number[][]>(s.o.page, "breaks", lines);
				expect(at100.every(b => b.length > 0), `premise: each line breaks at 100 percent: ${show(at100)}`).toBe(true);
				for (const k of [0.95, 0.8, 0.7, 0.5]) {
					const r = await zc(s.o.page, "zoom", k);
					const now = await zc<number[][]>(s.o.page, "breaks", lines);
					expect.soft(now, `lines 2 to 5 at ${Math.round(k * 100)} percent against 100 percent ${show(at100)}: ${show(r.why)}`).toEqual(at100);
					await expectOnItsWords(s, k, `${Math.round(k * 100)} percent`);
				}
			} finally { await close(s.o.page); }
		}, 180_000);
	}
});

const PLAIN = (n: number) => `line ${n} of a note to write on, long enough that it wraps at a readable width and at a wide one too`;
const CALLOUT_TEXT = "a callout holds a few plain sentences, long enough to run over many rows in a narrow pane; each row has to break at the same word below one hundred percent as it does at one hundred, so the callout keeps its height and the line under it stays where its ink was drawn, at every step the bar takes and at every zoom a pinch can reach, with the words in it long and short in turn to give the row ends some room";
const CELL_A = "one";
const CELL_B = "the second cell of the table holds a few plain sentences, long enough to run over many rows in its column; each row has to break at the same word below one hundred percent as it does at one hundred, so the table keeps its height and the line under it stays where its ink was drawn, with the words in it long and short in turn";
const AFTER_WORDS = "after the block";
type BlockKind = "callout" | "table" | "picture";
const BLOCK_LINES: Record<BlockKind, string[]> = {
	callout: ["> [!note] A callout", `> ${CALLOUT_TEXT}`],
	table: ["| item | note |", "| --- | --- |", `| ${CELL_A} | ${CELL_B} |`],
	picture: ["![[pic.png]]"],
};
const BLOCK_NAME: Record<BlockKind, string> = { callout: "a callout", table: "a table", picture: "a wide picture (img-wide)" };
const BLOCK_TEXT: Record<BlockKind, string | null> = { callout: ".cm-callout", table: ".cm-table-widget td", picture: null };
const blockDoc = (kind: BlockKind) => [PLAIN(1), PLAIN(2), ...BLOCK_LINES[kind], `${AFTER_WORDS}, words to write on, long enough that it wraps at a readable width and at a wide one too`,
	...Array.from({ length: 60 }, (_, i) => (i % 6 === 0 ? "" : PLAIN(i + 10)))].join("\n");
type Rows = { box: Box | null; starts: number[] }[];
type Pic = { img: Box | null; line: Box | null; k: number; canvas: boolean; owned: boolean };

async function strokeAfterBlock(kind: BlockKind, canvas = false, then = 600, words = AFTER_WORDS, cls = kind === "picture" ? "img-wide" : ""): Promise<OnRow> {
	const after = 3 + BLOCK_LINES[kind].length;
	const o = await open({ theme: "minimal", readable: true, gutter: true, paneW: 1400, text: blockDoc(kind), blocks: true, paneClass: cls });
	if (canvas) await zc(o.page, "canvas", true);
	await zc(o.page, "colour", "Blue", "#0000ff");
	const lead = (await zc<Box | null>(o.page, "word", after + 2, "note to write"))!;
	const blue = await strokeAcross(o.page, lead);
	expect(blue.count, `premise: the stroke where the note opened: ${show({ lead, blue })}`).toBe(1);
	if (then !== 1400) await zc(o.page, "resize", then);
	await zc(o.page, "colour", "Red", "#ff0000");
	const rows = await zc<Box[] | null>(o.page, "spanRows", after, words);
	expect(rows?.length, `premise: the words below the block on one row: ${show(rows)}`).toBe(1);
	const underRed = await zc<string[]>(o.page, "hit", Math.round(rows![0]!.l + 2), Math.round((rows![0]!.t + rows![0]!.b) / 2));
	const red = await strokeAcross(o.page, rows![0]!);
	expect(red.count, `premise: the stroke across the words: ${show({ rows, underRed, red })}`).toBe(1);
	const ink = await zc<Box | null>(o.page, "inkNear", EVERYWHERE, 0);
	expect(ink, "premise: the red stroke is painted").not.toBeNull();
	return { o, line: after, text: words, words: rows![0]!, ink: ink!, bytes: await zc<string>(o.page, "inkBytes") };
}

describe("C16: below 100 percent a callout, a table and a wide picture break where they break at 100 percent, and the line below keeps its ink", () => {
	for (const kind of ["callout", "table", "picture"] as const) for (const k of [0.95, 0.8, 0.7, 0.5]) {
		const pct = `${Math.round(k * 100)} percent`;
		it(`C16 Minimal, readable line length on, opened at 1400 px and narrowed to 600 px, ${BLOCK_NAME[kind]}: at ${pct}`, async () => {
			const s = await strokeAfterBlock(kind);
			try {
				const p = s.o.page, sel = BLOCK_TEXT[kind];
				const rows100 = sel ? await zc<Rows>(p, "blockRows", sel) : null, pic100 = sel ? null : await zc<Pic>(p, "picture");
				if (rows100) expect(rows100.some(e => e.starts.length > 1), `premise: the block's text runs over rows at 100 percent: ${show(rows100)}`).toBe(true);
				if (pic100) expect((pic100.img?.w ?? 0) > 0, `premise: the picture is drawn: ${show(pic100)}`).toBe(true);
				const r = await zc(p, "zoom", k);
				if (rows100) {
					const now = await zc<Rows>(p, "blockRows", sel!);
					expect.soft(now.map(e => e.starts), `the block's rows at ${pct} against 100 percent: ${show({ rows100, now, why: r.why })}`).toEqual(rows100.map(e => e.starts));
				}
				if (pic100) {
					const now = await zc<Pic>(p, "picture"), was = pic100.img!;
					const w = now.img ? now.img.w / k : NaN, h = now.img ? now.img.h / k : NaN;
					expect.soft(Math.abs(w - was.w), `the picture's width at ${pct}, note px, against 100 percent: ${show({ pic100, now })}`).toBeLessThanOrEqual(0.5);
					expect.soft(Math.abs(h - was.h), `the picture's height at ${pct}, note px, against 100 percent: ${show({ pic100, now })}`).toBeLessThanOrEqual(0.5);
				}
				await expectOnItsWords(s, k, pct);
			} finally { await close(s.o.page); }
		}, 180_000);
	}
	it(`C16 control: Minimal, readable line length on, opened at 1400 px and narrowed to 600 px, ${BLOCK_NAME.picture}, Infinite canvas on: back at 100 percent after a zoom to 70 percent, the picture is as wide as before the zoom`, async () => {
		const s = await strokeAfterBlock("picture", true);
		try {
			const p = s.o.page;
			const first = await zc<Pic>(p, "picture"), r = await zc(p, "read");
			expect(first.canvas, `premise: Infinite canvas on: ${show(first)}`).toBe(true);
			expect(first.line?.w ?? 0, `premise: the picture's line wider than a text line: ${show({ first, text: r.line })}`).toBeGreaterThan((r.line?.w ?? Infinity) + 20);
			await zc(p, "zoom", 0.7);
			await zc(p, "zoom", 1);
			const back = await zc<Pic>(p, "picture");
			expect(back.k, "premise: back at 100 percent").toBeCloseTo(1, 6);
			expect(back.owned, "premise: with Infinite canvas on the viewport is still held at 100 percent").toBe(true);
			expect.soft(Math.abs(back.img!.w - first.img!.w), `the picture's width at 100 percent after the zoom against before it: ${show({ first, back })}`).toBeLessThanOrEqual(0.5);
			expect.soft(Math.abs(back.line!.w - first.line!.w), `the picture's line at 100 percent after the zoom against before it: ${show({ first, back })}`).toBeLessThanOrEqual(0.5);
			await expectOnItsWords(s, 1, "100 percent after the zoom");
		} finally { await close(s.o.page); }
	}, 180_000);
	it(`C16 Minimal, readable line length on, opened at 1400 px and kept there, ${BLOCK_NAME.picture}, Infinite canvas on: at 70 percent and back at 100 percent after it, the picture is as wide as before the zoom`, async () => {
		const s = await strokeAfterBlock("picture", true, 1400);
		try {
			const p = s.o.page;
			const first = await zc<Pic>(p, "picture"), r = await zc(p, "read");
			expect(first.canvas, `premise: Infinite canvas on: ${show(first)}`).toBe(true);
			expect(first.line?.w ?? 0, `premise: the picture's line wider than a text line: ${show({ first, text: r.line })}`).toBeGreaterThan((r.line?.w ?? Infinity) + 20);
			await zc(p, "zoom", 0.7);
			const at70 = await zc<Pic>(p, "picture"), r70 = await zc(p, "read");
			expect(at70.owned, "premise: the viewport held at 70 percent").toBe(true);
			expect(r70.why.ownLines, `premise: the theme's own lines engaged: ${show(r70.why)}`).toBe(true);
			expect.soft(Math.abs(at70.img!.w / 0.7 - first.img!.w), `the picture's width at 70 percent, note px, against before the zoom: ${show({ first, at70 })}`).toBeLessThanOrEqual(0.5);
			await expectOnItsWords(s, 0.7, "70 percent");
			await zc(p, "zoom", 1);
			const back = await zc<Pic>(p, "picture");
			expect(back.k, "premise: back at 100 percent").toBeCloseTo(1, 6);
			expect(back.owned, "premise: with Infinite canvas on the viewport is still held at 100 percent").toBe(true);
			expect.soft(Math.abs(back.img!.w - first.img!.w), `the picture's width at 100 percent after the zoom against before it: ${show({ first, back })}`).toBeLessThanOrEqual(0.5);
			expect.soft(Math.abs(back.line!.w - first.line!.w), `the picture's line at 100 percent after the zoom against before it: ${show({ first, back })}`).toBeLessThanOrEqual(0.5);
			await expectOnItsWords(s, 1, "100 percent after the zoom");
		} finally { await close(s.o.page); }
	}, 180_000);
	it(`C16 Minimal, readable line length on, opened at 1400 px and narrowed to 600 px, ${BLOCK_NAME.callout}: the pane made 500 px wide at 70 percent, the callout and the lines around it break where they break at 100 percent in that pane`, async () => {
		const s = await strokeAfterBlock("callout");
		try {
			const p = s.o.page, lines = [1, 2, s.line];
			await zc(p, "zoom", 0.7);
			const r = await zc(p, "resize", 500);
			expect(r.k, "premise: still at 70 percent").toBeCloseTo(0.7, 6);
			const at70 = { rows: await zc<Rows>(p, "blockRows", ".cm-callout"), lines: await zc<number[][]>(p, "breaks", lines) };
			expect.soft(await zc<string>(p, "inkBytes"), "the ink bytes at 70 percent").toBe(s.bytes);
			const b = await zc(p, "zoom", 1);
			expect(b.k, "premise: back at 100 percent").toBeCloseTo(1, 6);
			const at100 = { rows: await zc<Rows>(p, "blockRows", ".cm-callout"), lines: await zc<number[][]>(p, "breaks", lines) };
			expect(at100.rows.some(e => e.starts.length > 1), `premise: the callout's text runs over rows at 100 percent: ${show(at100)}`).toBe(true);
			expect.soft(at70.rows.map(e => e.starts), `the callout's rows at 70 percent against 100 percent in the 500 px pane: ${show({ at70, at100, why: r.why })}`).toEqual(at100.rows.map(e => e.starts));
			expect.soft(at70.lines, `lines 1, 2 and the line below the callout at 70 percent against 100 percent in the 500 px pane: ${show({ at70, at100 })}`).toEqual(at100.lines);
			expect.soft(b.errors, "page errors").toEqual([]);
		} finally { await close(s.o.page); }
	}, 180_000);
});

type Edges = { cell: Box | null; table: Box | null; img: Box | null; picLine: Box | null; line: Box | null; ink: Box | null; k: number; canvas: boolean;
	owned: boolean; ownLines: boolean | null; classes: string; shift: string; gutter: Box | null };
const blockLeft = (kind: "table" | "picture", e: Edges) => (kind === "table" ? e.cell : e.img)?.l ?? NaN;
const fromInk = (left: number, e: Edges, k: number) => (e.ink ? (left - e.ink.l) / k : NaN);

describe("C17: a table or a wide picture keeps its 100 percent left edge against the ink while the plugin holds the view", () => {
	for (const pane of [600, 1400]) for (const kind of ["table", "picture"] as const) {
		const where = pane === 600 ? "opened at 1400 px and narrowed to 600 px" : "opened at 1400 px and kept there";
		const zoomControl = pane === 600 && kind === "picture";
		for (const k of [0.95, 0.8, 0.7, 0.5]) {
			const pct = `${Math.round(k * 100)} percent`;
			it(`C17 ${zoomControl ? "control: " : ""}Minimal, readable line length on, ${where}, ${BLOCK_NAME[kind]}: at ${pct} its left edge against the ink is where it is at 100 percent`, async () => {
				const s = await strokeAfterBlock(kind, false, pane);
				try {
					const p = s.o.page, at100 = await zc<Edges>(p, "edges", s.line);
					expect(Number.isFinite(fromInk(blockLeft(kind, at100), at100, 1)), `premise: the block and the ink at 100 percent: ${show(at100)}`).toBe(true);
					await zc(p, "zoom", k);
					const now = await zc<Edges>(p, "edges", s.line);
					expect(now.owned && now.ownLines === true, `premise: the view held, the theme's own lines engaged: ${show(now)}`).toBe(true);
					const was = fromInk(blockLeft(kind, at100), at100, 1), is = fromInk(blockLeft(kind, now), now, k);
					expect.soft(Math.abs(is - was), `the block's left edge against the ink at ${pct}, note px, against 100 percent: ${show({ was, is, at100, now })}`).toBeLessThanOrEqual(2);
					await expectOnItsWords(s, k, pct);
				} finally { await close(s.o.page); }
			}, 180_000);
		}
		const canvasControl = pane === 600;
		it(`C17 ${canvasControl ? "control: " : ""}Minimal, readable line length on, ${where}, ${BLOCK_NAME[kind]}, Infinite canvas on: back at 100 percent after a zoom to 70 percent, its left edge against the ink is where it was before the zoom`, async () => {
			const s = await strokeAfterBlock(kind, true, pane);
			try {
				const p = s.o.page, first = await zc<Edges>(p, "edges", s.line);
				expect(first.canvas, `premise: Infinite canvas on: ${show(first)}`).toBe(true);
				expect(Number.isFinite(fromInk(blockLeft(kind, first), first, 1)), `premise: the block and the ink before the zoom: ${show(first)}`).toBe(true);
				await zc(p, "zoom", 0.7);
				await zc(p, "zoom", 1);
				const back = await zc<Edges>(p, "edges", s.line);
				expect(back.k, "premise: back at 100 percent").toBeCloseTo(1, 6);
				expect(back.owned, `premise: with Infinite canvas on the view is still held at 100 percent: ${show(back)}`).toBe(true);
				if (!canvasControl) expect(back.ownLines, `premise: the theme's own lines engaged: ${show(back)}`).toBe(true);
				const was = fromInk(blockLeft(kind, first), first, 1), is = fromInk(blockLeft(kind, back), back, 1);
				expect.soft(Math.abs(is - was), `the block's left edge against the ink at 100 percent after the zoom, against before it: ${show({ was, is, first, back })}`).toBeLessThanOrEqual(2);
				await expectOnItsWords(s, 1, "100 percent after the zoom");
			} finally { await close(s.o.page); }
		}, 180_000);
	}
	for (const pane of [600, 1400]) {
		const where = pane === 600 ? "opened at 1400 px and narrowed to 600 px" : "opened at 1400 px and kept there";
		it(`C17 control: Minimal, readable line length on, ${where}, ${BLOCK_NAME.table}: the text line below it keeps its left edge against the ink at 95, 80, 70 and 50 percent`, async () => {
			const s = await strokeAfterBlock("table", false, pane);
			try {
				const p = s.o.page, at100 = await zc<Edges>(p, "edges", s.line);
				const was = fromInk(at100.line?.l ?? NaN, at100, 1);
				expect(Number.isFinite(was), `premise: the text line and the ink at 100 percent: ${show(at100)}`).toBe(true);
				for (const k of [0.95, 0.8, 0.7, 0.5]) {
					const pct = `${Math.round(k * 100)} percent`;
					await zc(p, "zoom", k);
					const now = await zc<Edges>(p, "edges", s.line), is = fromInk(now.line?.l ?? NaN, now, k);
					expect.soft(now.owned && now.ownLines === true, `${pct}: premise: the view held, the theme's own lines engaged: ${show(now)}`).toBe(true);
					expect.soft(Math.abs(is - was), `the text line's left edge against the ink at ${pct}, note px, against 100 percent: ${show({ was, is, at100, now })}`).toBeLessThanOrEqual(2);
					await expectOnItsWords(s, k, pct);
				}
			} finally { await close(s.o.page); }
		}, 180_000);
	}
});

const MID_WORDS = "words to write on";
const expectInkWhole = (now: Edges, at100: Edges, k: number, tag: string) =>
	expect(Math.abs((now.ink?.w ?? NaN) / k - (at100.ink?.w ?? NaN)), `${tag}: premise: the ink painted whole: ${show({ at100: at100.ink, now: now.ink })}`).toBeLessThanOrEqual(2);

describe("C18: zoomed in past 100 percent, at rest, a table or a wide picture keeps its 100 percent left edge against the ink", () => {
	const ZOOM_IN = [1.25, 1.5, 2];
	for (const pane of [600, 1400]) for (const kind of ["table", "picture"] as const) {
		const where = pane === 600 ? "opened at 1400 px and narrowed to 600 px" : "opened at 1400 px and kept there";
		const zoomControl = pane === 600 && kind === "picture";
		for (const k of ZOOM_IN) {
			const pct = `${Math.round(k * 100)} percent`;
			it(`C18 ${zoomControl ? "control: " : ""}Minimal, readable line length on, ${where}, ${BLOCK_NAME[kind]}: zoomed in to ${pct}, at rest, its left edge against the ink is where it is at 100 percent`, async () => {
				const s = await strokeAfterBlock(kind, false, pane, MID_WORDS);
				try {
					const p = s.o.page, at100 = await zc<Edges>(p, "edges", s.line);
					expect(Number.isFinite(fromInk(blockLeft(kind, at100), at100, 1)), `premise: the block and the ink at 100 percent: ${show(at100)}`).toBe(true);
					const r = await zc(p, "zoom", k);
					const now = await zc<Edges>(p, "edges", s.line);
					expect(now.owned && now.ownLines === true, `premise: the view held, the theme's own lines engaged: ${show(now)}`).toBe(true);
					expectInkWhole(now, at100, k, pct);
					const was = fromInk(blockLeft(kind, at100), at100, 1), is = fromInk(blockLeft(kind, now), now, k);
					expect.soft(Math.abs(is - was), `the block's left edge against the ink at ${pct}, note px, against 100 percent: ${show({ was, is, at100, now, why: r.why })}`).toBeLessThanOrEqual(2);
					await expectOnItsWords(s, k, pct);
				} finally { await close(s.o.page); }
			}, 180_000);
		}
	}
	for (const pane of [600, 1400]) {
		const where = pane === 600 ? "opened at 1400 px and narrowed to 600 px" : "opened at 1400 px and kept there";
		it(`C18 control: Minimal, readable line length on, ${where}, ${BLOCK_NAME.table}: the text line below it keeps its left edge against the ink at 125, 150 and 200 percent`, async () => {
			const s = await strokeAfterBlock("table", false, pane, MID_WORDS);
			try {
				const p = s.o.page, at100 = await zc<Edges>(p, "edges", s.line);
				const was = fromInk(at100.line?.l ?? NaN, at100, 1);
				expect(Number.isFinite(was), `premise: the text line and the ink at 100 percent: ${show(at100)}`).toBe(true);
				for (const k of ZOOM_IN) {
					const pct = `${Math.round(k * 100)} percent`;
					await zc(p, "zoom", k);
					const now = await zc<Edges>(p, "edges", s.line), is = fromInk(now.line?.l ?? NaN, now, k);
					expect.soft(now.owned && now.ownLines === true, `${pct}: premise: the view held, the theme's own lines engaged: ${show(now)}`).toBe(true);
					expectInkWhole(now, at100, k, pct);
					expect.soft(Math.abs(is - was), `the text line's left edge against the ink at ${pct}, note px, against 100 percent: ${show({ was, is, at100, now })}`).toBeLessThanOrEqual(2);
					await expectOnItsWords(s, k, pct);
				}
			} finally { await close(s.o.page); }
		}, 180_000);
	}
});

const pageLeft = (r: Read) => (r.page ?? r.sizer)?.l ?? NaN;

async function sidewaysToEnd(p: Page, dir: -1 | 1): Promise<Read> {
	let r = await zc(p, "read");
	await p.mouse.move(centre(r.client), (r.client.t + r.client.b) / 2);
	for (let i = 0; i < 6; i++) {
		const was = pageLeft(r);
		await p.mouse.wheel(dir * 4000, 0);
		r = await zc(p, "quiet");
		if (Math.abs(pageLeft(r) - was) < 0.01) break;
	}
	return r;
}

const DEFAULT_BLOCKS_DOC = [PLAIN(1), PLAIN(2), ...BLOCK_LINES.table, PLAIN(3), ...BLOCK_LINES.picture, PLAIN(4),
	...Array.from({ length: 60 }, (_, i) => (i % 6 === 0 ? "" : PLAIN(i + 10)))].join("\n");
const NO_BLOCKS_DOC = [PLAIN(1), PLAIN(2), PLAIN(5), PLAIN(6), PLAIN(3), PLAIN(7), PLAIN(4),
	...Array.from({ length: 60 }, (_, i) => (i % 6 === 0 ? "" : PLAIN(i + 10)))].join("\n");

describe("C19: zoomed in past 100 percent, a block the theme sets well left of the text can be scrolled to sideways", () => {
	const rows: ["table" | "picture", string, number, string][] = [
		["picture", "img-100", 1.5, "a picture set to img-100"],
		["table", "table-max", 2, "a table set to table-max"],
	];
	for (const [kind, cls, k, what] of rows) {
		const pct = `${Math.round(k * 100)} percent`;
		it(`C19 Minimal, readable line length on, opened at 1400 px and kept there, ${what}: zoomed in to ${pct}, a sideways scroll to the far left brings its left edge onto the pane, against the ink where it is at 100 percent`, async () => {
			const s = await strokeAfterBlock(kind, false, 1400, MID_WORDS, cls);
			try {
				const p = s.o.page, at100 = await zc<Edges>(p, "edges", s.line);
				const was = fromInk(blockLeft(kind, at100), at100, 1);
				expect(Number.isFinite(was), `premise: the block and the ink at 100 percent: ${show(at100)}`).toBe(true);
				await zc(p, "zoom", k);
				const rest = await zc<Edges>(p, "edges", s.line), r = await zc(p, "read");
				expect(rest.owned && rest.ownLines === true && rest.classes.includes("handwriting-note-viewport-held-box"), `premise: the view held, the theme's own lines engaged, the box held: ${show(rest)}`).toBe(true);
				expect(blockLeft(kind, rest) - (r.page?.l ?? NaN), `premise: the block's left edge, ${blockLeft(kind, rest) - (r.page?.l ?? NaN)} screen px right of the page's left edge: ${show({ rest, page: r.page })}`).toBeGreaterThanOrEqual(-0.5);
				const end = await sidewaysToEnd(p, -1), e = await zc<Edges>(p, "edges", s.line);
				expect.soft(blockLeft(kind, e) - end.client.l, `the block's left edge against the pane's left edge after the scroll, screen px: ${show({ block: blockLeft(kind, e), client: end.client, page: end.page, gutter: e.gutter, scrollLeft: end.scrollLeft, pan: end.pan, shift: e.shift })}`).toBeGreaterThanOrEqual(-1);
				expectInkWhole(e, at100, k, `${pct}, scrolled to the far left`);
				const is = fromInk(blockLeft(kind, e), e, k);
				expect.soft(Math.abs(is - was), `the block's left edge against the ink after the scroll, note px, against 100 percent: ${show({ was, is, at100, e })}`).toBeLessThanOrEqual(2);
				await expectOnItsWords(s, k, `${pct}, scrolled to the far left`);
			} finally { await close(s.o.page); }
		}, 180_000);
	}
	it("C19 control: Minimal, readable line length on, default widths, opened at 1400 px and kept there, a table and a picture, line numbers on and off: at 125, 150 and 200 percent a sideways scroll reaches the same far ends as on a note with no blocks", async () => {
		for (const gutter of [true, false]) {
			const blocks = await open({ theme: "minimal", readable: true, gutter, paneW: 1400, text: DEFAULT_BLOCKS_DOC, blocks: true });
			const plain = await open({ theme: "minimal", readable: true, gutter, paneW: 1400, text: NO_BLOCKS_DOC, blocks: true });
			try {
				for (const k of [1.25, 1.5, 2]) {
					const tag = `line numbers ${gutter ? "on" : "off"}, ${Math.round(k * 100)} percent`;
					const ends: { left: number; right: number; inkSame: boolean; errors: string[] }[] = [];
					for (const o of [blocks, plain]) {
						await zc(o.page, "zoom", k);
						const left = await sidewaysToEnd(o.page, -1), right = await sidewaysToEnd(o.page, 1);
						ends.push({ left: (left.page?.l ?? NaN) - left.client.l, right: (right.page?.r ?? NaN) - right.client.r, inkSame: right.inkSame, errors: right.errors });
					}
					const e = await zc<Edges>(blocks.page, "edges", 1);
					expect(e.k, `${tag}: premise: the zoom`).toBeCloseTo(k, 6);
					expect(e.cell && e.img && e.owned && e.ownLines === true && e.classes.includes("handwriting-note-viewport-held-box") && e.shift !== "",
						`${tag}: premise: the table and the picture drawn, the box held and the blocks moved with the text: ${show(e)}`).toBe(true);
					expect.soft(Math.abs(ends[0]!.left - ends[1]!.left), `${tag}: the page's left edge against the pane's at the far left, with the blocks against without: ${show(ends)}`).toBeLessThanOrEqual(1);
					expect.soft(Math.abs(ends[0]!.right - ends[1]!.right), `${tag}: the page's right edge against the pane's at the far right, with the blocks against without: ${show(ends)}`).toBeLessThanOrEqual(1);
					expect.soft(ends.map(x => x.inkSame), `${tag}: the ink bytes`).toEqual([true, true]);
					expect.soft(ends.flatMap(x => x.errors), `${tag}: page errors`).toEqual([]);
				}
			} finally { await close(blocks.page); await close(plain.page); }
		}
	}, 180_000);
});

describe("C20: with Infinite canvas on, zoomed in past 100 percent, a block the theme sets well left of the text can be scrolled to sideways", () => {
	const rows: ["table" | "picture", string, number, string][] = [
		["picture", "img-100", 1.5, "a picture set to img-100"],
		["table", "table-max", 2, "a table set to table-max"],
	];
	for (const [kind, cls, k, what] of rows) {
		const pct = `${Math.round(k * 100)} percent`;
		it(`C20 Minimal, readable line length on, Infinite canvas on, opened at 1400 px and kept there, ${what}: zoomed in to ${pct}, a sideways scroll to the far left brings its left edge onto the pane, against the ink where it is at 100 percent`, async () => {
			const s = await strokeAfterBlock(kind, true, 1400, MID_WORDS, cls);
			try {
				const p = s.o.page, at100 = await zc<Edges>(p, "edges", s.line);
				const was = fromInk(blockLeft(kind, at100), at100, 1);
				expect(at100.canvas && Number.isFinite(was), `premise: Infinite canvas on, the block and the ink at 100 percent: ${show(at100)}`).toBe(true);
				await zc(p, "zoom", k);
				const rest = await zc<Edges>(p, "edges", s.line), r = await zc(p, "read");
				expect(rest.canvas && rest.owned && rest.ownLines === true && rest.classes.includes("handwriting-note-viewport-held-box"), `premise: Infinite canvas on, the view held, the theme's own lines engaged, the box held: ${show(rest)}`).toBe(true);
				expect(blockLeft(kind, rest) - pageLeft(r), `premise: the block's left edge against the page's left edge, screen px: ${show({ rest, sizer: r.sizer, scrollLeft: r.scrollLeft, pan: r.pan })}`).toBeLessThan(-64);
				const end = await sidewaysToEnd(p, -1), e = await zc<Edges>(p, "edges", s.line);
				expect.soft(blockLeft(kind, e) - end.client.l, `the block's left edge against the pane's left edge after the scroll, screen px: ${show({ block: blockLeft(kind, e), client: end.client, sizer: end.sizer, gutter: e.gutter, scrollLeft: end.scrollLeft, pan: end.pan, shift: e.shift })}`).toBeGreaterThanOrEqual(-1);
				expectInkWhole(e, at100, k, `${pct}, scrolled to the far left`);
				const is = fromInk(blockLeft(kind, e), e, k);
				expect.soft(Math.abs(is - was), `the block's left edge against the ink after the scroll, note px, against 100 percent: ${show({ was, is, at100, e })}`).toBeLessThanOrEqual(2);
				await expectOnItsWords(s, k, `${pct}, scrolled to the far left`);
			} finally { await close(s.o.page); }
		}, 180_000);
	}
	it("C20 control: Minimal, readable line length on, Infinite canvas on, default widths, opened at 1400 px and kept there, a table and a picture, line numbers on and off: at 125, 150 and 200 percent a sideways scroll reaches the same far ends as on a note with no blocks", async () => {
		for (const gutter of [true, false]) {
			const blocks = await open({ theme: "minimal", readable: true, gutter, paneW: 1400, text: DEFAULT_BLOCKS_DOC, blocks: true });
			const plain = await open({ theme: "minimal", readable: true, gutter, paneW: 1400, text: NO_BLOCKS_DOC, blocks: true });
			try {
				for (const o of [blocks, plain]) await zc(o.page, "canvas", true);
				for (const k of [1.25, 1.5, 2]) {
					const tag = `line numbers ${gutter ? "on" : "off"}, ${Math.round(k * 100)} percent`;
					const ends: { left: number; panX: number; right: number; inkSame: boolean; errors: string[] }[] = [];
					for (const o of [blocks, plain]) {
						await zc(o.page, "zoom", k);
						const left = await sidewaysToEnd(o.page, -1), right = await sidewaysToEnd(o.page, 1);
						ends.push({ left: pageLeft(left) - left.client.l, panX: left.pan[0]!, right: right.scrollLeft, inkSame: right.inkSame, errors: right.errors });
					}
					const e = await zc<Edges>(blocks.page, "edges", 1);
					expect(e.k, `${tag}: premise: the zoom`).toBeCloseTo(k, 6);
					expect(e.canvas && e.cell && e.img && e.owned && e.ownLines === true && e.classes.includes("handwriting-note-viewport-held-box") && e.shift !== "",
						`${tag}: premise: Infinite canvas on, the table and the picture drawn, the box held and the blocks moved with the text: ${show(e)}`).toBe(true);
					expect.soft(Math.abs(ends[0]!.left - ends[1]!.left), `${tag}: the page's left edge against the pane's at the far left, with the blocks against without: ${show(ends)}`).toBeLessThanOrEqual(1);
					expect.soft(Math.abs(ends[0]!.panX - ends[1]!.panX), `${tag}: the pan at the far left, with the blocks against without: ${show(ends)}`).toBeLessThanOrEqual(1);
					expect.soft(Math.abs(ends[0]!.right - ends[1]!.right), `${tag}: the scroll at the far right, with the blocks against without: ${show(ends)}`).toBeLessThanOrEqual(1);
					expect.soft(ends.map(x => x.inkSame), `${tag}: the ink bytes`).toEqual([true, true]);
					expect.soft(ends.flatMap(x => x.errors), `${tag}: page errors`).toEqual([]);
				}
			} finally { await close(blocks.page); await close(plain.page); }
		}
	}, 180_000);
});

describe("C21: a note whose text keeps the width its ink was drawn at, line numbers on, in a wider pane: zoomed, the text column stays where it is on the page", () => {
	const WORDS = "note to write";
	const onWords = async (p: Page, line: number, k: number) => {
		const w = await zc<Box | null>(p, "word", line, WORDS), ink = w && await zc<Box | null>(p, "inkNear", w, 8 * k);
		return w && ink ? inkAgainst(ink, w, k) : null;
	};
	const byWords = async (p: Page, id: string, line: number, k: number) => {
		const w = await zc<Box | null>(p, "word", line, WORDS), b = await zc<Box | null>(p, "pictureBox", id);
		return w && b && b.w > 0 ? [(b.l - w.l) / k, (b.t - w.t) / k] : null;
	};
	const apart = (a: number[] | null, b: number[] | null) => a && b ? Math.max(...a.map((v, i) => Math.abs(v - b[i]!))) : Infinity;
	for (const theme of ["minimal", "stock"] as const) for (const paneW of [2140, 718]) {
		it(`C21 ${theme === "stock" ? "default theme" : "Minimal"}, inked at 640 px, the pane made ${paneW} px wide`, async () => {
			const o = await open({ theme, readable: true, gutter: true, paneW: 640, viewW: 2300, pictures: true }), p = o.page;
			try {
				expect((await strokeAcross(p, (await zc<Box | null>(p, "word", 4, WORDS))!)).count, "premise: the stroke in the narrow pane").toBe(1);
				const m = await zc(p, "resize", paneW), pane = m.client.r - m.client.l, place = m.col.l - m.client.l, numbers = m.gutter!.l - m.client.l;
				if (theme === "minimal") expect(m.sizer!.w, `premise: the text keeps its width, narrower than the pane: ${show(m)}`).toBeLessThan(pane - 20);
				for (const [id, line, tied] of [["loose", 9, false], ["tied", 8, true]] as const)
					expect(await zc(p, "putPicture", id, line, WORDS, 120, 4, 60, 30, tied), `premise: the ${id} picture is on the page`).toEqual({ put: true, drawn: true, tied: tied ? 1 : 0 });
				const near = async (k: number) => ({ ink: await onWords(p, 4, k), tied: await byWords(p, "tied", 8, k), loose: await byWords(p, "loose", 9, k) });
				const was = await near(1);
				expect(was.ink && was.tied && was.loose, `premise: the ink and the pictures by their words at 100 percent: ${show(was)}`).toBeTruthy();
				const atRest = async (r: Read, tag: string, most = 1) => {
					const note = 1 / Math.min(1, r.k), said = () => show({ place, numbers, k: r.k, col: r.col, page: r.page, client: r.client, sizer: r.sizer, gutter: r.gutter, scrollLeft: r.scrollLeft, pan: r.pan, why: r.why });
					const left = r.page ? r.page.l : r.client.l;
					expect.soft(Math.abs((r.col.l - left) / r.k - place), `${tag}: the column's place on the page, note px, against 100 percent: ${said()}`).toBeLessThanOrEqual(note);
					if (r.col.w <= r.client.r - r.client.l) expect.soft(Math.abs(off(r)), `${tag}: the column's middle against the pane's: ${said()}`).toBeLessThanOrEqual(most);
					const at = theme === "minimal" && r.k > 1 ? r.gutter!.l - (r.client.l + r.pan[0]! - r.scrollLeft * r.k) : r.gutter!.l - left - numbers * r.k;
					expect.soft(Math.abs(at), `${tag}: the line numbers' place: ${said()}`).toBeLessThanOrEqual(1.5);
					expect.soft(r.errors, `${tag}: page errors`).toEqual([]);
					await zc(p, "scrollToLine", 4);
					const now = await near(r.k);
					for (const what of ["ink", "tied", "loose"] as const) expect.soft(apart(now[what], was[what]), `${tag}: ${what} against its words, note px from 100 percent: ${show({ was, now })}`).toBeLessThanOrEqual(3);
				};
				for (const k of [0.82, 0.4, 0.25]) await atRest(await zc(p, "zoom", k), `${k * 100} percent`);
				await zc(p, "zoom", 0.4);
				await zc(p, "scrollToLine", 4);
				expect((await strokeAcross(p, (await zc<Box | null>(p, "word", 11, WORDS))!)).count, "premise: the stroke at 40 percent").toBe(1);
				const written = await onWords(p, 11, 0.4), laid = await zc<string>(p, "inkGeometry");
				expect(written, "premise: the stroke is painted on its words at 40 percent").not.toBeNull();
				await atRest(await zc(p, "zoom", 1), "back at 100 percent");
				expect.soft(apart(await onWords(p, 11, 1), written), "the stroke written at 40 percent against its words at 100, note px").toBeLessThanOrEqual(3);
				expect.soft(await zc<string>(p, "inkGeometry"), "the ink's points and look").toBe(laid);
				for (const k of [1.5, 2.2]) await atRest(await zc(p, "zoom", k), `${k * 100} percent`);
				for (const to of paneW === 2140 ? [0.4, 1.5] : [0.4]) {
					const back = await zc(p, "zoom", 1);
					expect.soft(Math.abs(back.col.l - m.col.l), `back at 100 percent the column is where it was: ${show({ was: m.col, is: back.col })}`).toBeLessThanOrEqual(0.5);
					const q = await zc<Pinch>(p, "pinch", to, 24, centre(back.client), back.client.t + 300), mid = centre(back.client), tag = `a pinch to ${to * 100} percent`;
					const zoomed = q.held.filter(h => h.preview && Math.abs(h.k - 1) > 1e-3).slice(2);
					expect(zoomed.length, `premise: ${tag} zoomed: ${show(q.held)}`).toBeGreaterThan(5);
					expect.soft(Math.max(...zoomed.map(h => Math.abs(h.col - mid))), `${tag}: the column's middle against where it was, under the fingers: ${show({ mid, zoomed })}`).toBeLessThanOrEqual(1.5);
					expect.soft(Math.max(...q.after.map(a => Math.abs(a.col - mid))), `${tag}: the column's middle against where it was, at the lift and after it: ${show({ mid, after: q.after.slice(0, 40).map(a => a.col) })}`).toBeLessThanOrEqual(1.5);
					await atRest(q.rest, `at rest after ${tag}`, to > 1 ? 4 : 1);
				}
			} finally { await close(p); }
		}, 180_000);
	}
});
