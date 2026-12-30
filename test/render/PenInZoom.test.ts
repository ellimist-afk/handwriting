import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "esbuild";
import { appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";
import type { Gone, Height } from "./headingsDressedPage";
import type { About, Seen, Stroke } from "./penInZoomPage";

declare const process: { env: Record<string, string | undefined> };
const OUT = process.env.HW_PEN_OUT ?? "";
const dense = (lines: number) => Array.from({ length: lines }, (_, i) => (i % 4 === 3 ? `row ${i + 1} of plain text` : `# Heading ${i + 1} of the note`)).join("\n");
const middle = (n: number, high: number) => { const tall = (m: number) => (m % 4 === 0 ? 24 : high); let top = 0; for (let m = 1; m < n; m++) top += tall(m); return top + tall(n) / 2; };
const EXTRA_CSS = `.cm-content{letter-spacing:calc(8.796875px - 1ch)} body { --size-4-8: 32px; --file-margins: 32px 32px; --file-folding-offset: 24px; margin: 0; background: #fff; }
.view-content>.markdown-source-view.mod-cm6>.cm-editor>.cm-scroller{padding:var(--file-margins)}
.markdown-source-view.mod-cm6 .cm-content>*{margin:0!important;display:block}`;
const ABOUT = 61, NEAR = 66, FAR = 100, DEEP = 400;
const WITHIN = 6000;
const STILL = 3500;

let browser: Browser, script = "";
const here = (f: string) => fileURLToPath(new URL(f, import.meta.url));
beforeAll(async () => {
	script = (await build({ entryPoints: [here("./penInZoomPage.ts")], bundle: true, write: false, format: "iife", platform: "browser", logLevel: "error", alias: { obsidian: here("./iphoneObsidianStub.ts") } })).outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true, ignoreDefaultArgs: ["--hide-scrollbars"] });
}, 180_000);
afterAll(() => browser?.close());

type Line = { line: number } | null;
type Way = { canvas: boolean; at?: number; first?: "the fingers" | "the pen"; end?: "pointercancel"; twice?: boolean; oneUp?: boolean; allUp?: boolean; eraser?: boolean; itself?: boolean; undo?: boolean; lost?: boolean; deep?: boolean };
type Note = { page: Page; call: <T>(of: string, what: string, ...a: unknown[]) => Promise<T> };
async function mounted<T>(canvas: boolean, lines: number, then: (note: Note) => Promise<T>): Promise<T> {
	const context = await browser.newContext({ viewport: { width: 1440, height: 960 }, deviceScaleFactor: 2, hasTouch: true });
	try {
		const page = await context.newPage(), call = <T>(of: string, what: string, ...a: unknown[]): Promise<T> => page.evaluate(([of, what, a]) => (window as any)[of][what](...a), [of, what, a] as const) as Promise<T>;
		await page.setContent('<!doctype html><body class="theme-light"></body>');
		await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS + EXTRA_CSS });
		await page.addScriptTag({ content: script });
		await call("zc", "mount", { text: dense(lines), theme: "stock", readable: false, gutter: false, blocks: true, history: true, paneX: 60, paneW: 1300, paneH: 840 });
		await call("hd", "dress");
		if (canvas) await call("zc", "canvas", true);
		return await then({ page, call });
	} finally { await context.close(); }
}
const land = (way: Way) => mounted(way.canvas, 600, async ({ page, call }) => {
	const cdp = await page.context().newCDPSession(page);
	const record = async () => (await call<{ heads: Height[] }>("hd", "record")).heads, high = (await record())[0]!.height;
	await call("hd", "old", "near", "pen", 40, middle(NEAR, high));
	await call("hd", "readTo", 1800);
	await page.waitForTimeout(700);
	const aim = await call<{ x: number; y: number }>("zl", "aimOn", "a heading far from any block", ABOUT - 1 - Math.floor((ABOUT - 1) / 4), "middle");
	await call("hd", "old", "far", "pen", 40, middle(FAR, high));
	if (way.deep) await call("hd", "old", "deep", "pen", 40, middle(DEEP, high));
	await page.waitForTimeout(500);
	const old = async () => ({ near: (await call<Line>("hd", "line", "near"))?.line ?? null, far: (await call<Line>("hd", "line", "far"))?.line ?? null }), before = await old();
	if (way.lost ?? true) await call("hd", "lose");
	await call("pz", "watch", way.itself ?? false);
	const pair = (spread: number) => [-1, 1].map((side, i) => ({ id: i + 1, x: aim.x + side * 0.4 * spread, y: aim.y + side * 0.3 * spread, radiusX: 11, radiusY: 11, force: 1 }));
	const touch = (type: "touchStart" | "touchMove" | "touchEnd", touchPoints: ReturnType<typeof pair>) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints });
	await touch("touchStart", pair(520));
	for (let i = 1; i <= 24; i++) { await touch("touchMove", pair(520 - 390 * i / 24)); await page.waitForTimeout(12); }
	await call("pz", "still", 20_000);
	const x = aim.x - 60, y = (way.at ?? 0) > 0 ? Math.min(aim.y + way.at!, await call<number>("pz", "lowest")) : aim.y + 2 + (way.at ?? 0);
	let nearUnder: number | null = null;
	if (way.oneUp) { await touch("touchMove", [pair(130)[1]!]); await page.waitForTimeout(60); }
	if (way.allUp) { const pen = call("pz", "afterFingers", x, y, 24); await page.waitForTimeout(30); await touch("touchEnd", []); await page.waitForTimeout(150); nearUnder = await call("pz", "inkOn", NEAR); await pen; }
	else if (way.first === "the pen") { await call("pz", "pen", x, y, 12); await page.waitForTimeout(200); await touch("touchEnd", []); }
	else { const pen = call("pz", "pen", x, y, 24, way.end ?? "pointerup", way.eraser ? 32 : 1); await page.waitForTimeout(120); await touch("touchEnd", []); await page.waitForTimeout(80); nearUnder = await call("pz", "inkOn", NEAR); await pen; }
	if (way.twice) { await call("pz", "rest", 150); await call("pz", "pen", x, y + 20, 12); }
	await page.waitForTimeout(60);
	const atOnce = await call<Stroke[]>("pz", "made");
	if (way.undo) await call("pz", "undo");
	await page.waitForTimeout(1200);
	await call("pz", "painted", 20, 20_000);
	await call("pz", "inkPassed", 20_000);
	const seen = await call<Seen>("pz", "seen"), wrong = async () => (await record()).filter(h => h.mark > 0 && Math.abs(h.height - high) > 1).length;
	const about = () => call<About>("pz", "about", way.deep ? "deep" : "far"), later = async () => { await call("hd", "still", STILL); return { old: await old(), about: await about() }; };
	const rest = { made: await call<Stroke[]>("pz", "made"), old: await old(), wrong: await wrong(), about: await about() };
	await call("hd", "press", 1);
	await page.waitForTimeout(1000);
	await call("pz", "inkPassed", 20_000);
	const back = { made: await call<Stroke[]>("pz", "made"), old: await old(), wrong: await wrong(), about: await about(), later: await later(), near: await call<number | null>("hd", "inkOff", NEAR) };
	const gone = { ...await call<Gone>("hd", "goneTo", "far", FAR, WITHIN), painted: await call<{ px: number; seen: number | null } | null>("pz", "strayed", "far", FAR) };
	let deep: { about: About; off: { px: number; seen: number | null } | null } | null = null;
	if (way.deep) {
		await call("hd", "readTo", middle(DEEP, high));
		await page.waitForTimeout(1000);
		await call("pz", "inkPassed", 20_000);
		deep = { about: await about(), off: await call("pz", "strayed", "deep", DEEP) };
	}
	const plain = await call<number>("pz", "pen", x, y, 12);
	return { high, before, nearUnder, ...seen, atOnce, rest, back, gone, deep, plain };
});

const landings = new Map<Way, ReturnType<typeof land>>();
const once = (name: string, way: Way) => {
	if (!landings.has(way)) landings.set(way, land(way).then(r => { if (OUT) appendFileSync(OUT, JSON.stringify({ name, ...r }) + "\n"); return r; }));
	return landings.get(way)!;
};
const landed = async (name: string, way: Way) => {
	const r = await once(name, way), { drawn } = r.rest.about, say = `at rest ${JSON.stringify(r.rest.about)}, back at 100 percent ${JSON.stringify(r.back.about)}, all of it ${JSON.stringify(r)}`;
	expect([r.k < 0.3, r.before], `premise: zoomed out; the near stroke has its line and the far one none: ${say}`).toEqual([true, { near: NEAR, far: null }]);
	expect(r.contacts.map(c => [c.taken, c.line !== null]), `premise: the plugin took the pen, on a line of text: ${say}`).toEqual(r.contacts.map(() => [true, true]));
	expect(drawn[0] <= FAR && drawn[1] >= FAR, `premise: the far stroke's line is drawn at rest: ${say}`).toBe(true);
	if (way.lost ?? true) expect(r.ends.some(e => e.untold && e.behind), `premise: the editor had chosen lines, drawn none and told nobody: ${say}`).toBe(true);
	return { ...r, say };
};
const WAYS: [name: string, way: Way][] = [
	["the fingers lift under the pen, Infinite canvas on", { canvas: true }],
	["the fingers lift under the pen, Infinite canvas off", { canvas: false }],
	["far above the fingers' line", { canvas: true, at: -250 }],
	["far above it, the editor had told of its lines", { canvas: true, at: -250, lost: false }],
	["far under the fingers' line", { canvas: true, at: 250 }],
	["far under it, the editor had told of its lines", { canvas: true, at: 250, lost: false }],
	["one of them up already", { canvas: true, oneUp: true }],
	["the pen in the first frame after both fingers are up, far above their line", { canvas: true, at: -250, allUp: true }],
	["the settle has ended by itself just before the pen", { canvas: true, itself: true }],
	["the eraser for the pen", { canvas: true, eraser: true }],
	["the pen lifts first", { canvas: true, first: "the pen" }],
	["the browser takes the pen away", { canvas: true, end: "pointercancel" }],
	["a second stroke right after the first", { canvas: true, twice: true }],
	["the stroke is undone", { canvas: true, undo: true }],
	["the editor had told of its lines", { canvas: true, lost: false }],
];
describe.each(WAYS)("the pen comes down while two fingers zoom out, %s", (name, way) => {
	const look = () => landed(name, way);
	it("what the pen wrote stays whole, once, by the words it was written by", async () => {
		const { contacts, next, atOnce, rest, back, under, say } = await look();
		expect(under.moved, `how far the line under the pen moved while it was down, px: ${say}`).toBeLessThanOrEqual(1);
		if (way.end) expect(atOnce.length, say).toBeLessThanOrEqual(1);
		else expect([next.length, atOnce.length], say).toEqual(way.eraser ? [0, 0] : [contacts.length, contacts.length]);
		expect([rest.made.length, back.made.length], `none more and none less later: ${say}`).toEqual(way.undo ? [0, 0] : [atOnce.length, atOnce.length]);
		for (const s of atOnce) expect(s.first?.map(px => Math.abs(px) <= 1), `its first point stands where the pen came down, px on the screen: ${say}`).toEqual([true, true]);
		for (const s of [...next, ...atOnce, ...rest.made, ...back.made]) {
			expect(s.rides, say).toBe(s.on);
			if (!way.at || !back.made.includes(s)) expect(Math.abs(s.off ?? 1e6), `px of the note off its words: ${say}`).toBeLessThanOrEqual(3);
			expect(s.long, `its length by the pen's way: ${say}`).toBeGreaterThan(0.8);
		}
	}, 120_000);
	it("the headings have their look under the pen and after it, no strip is white, and old ink is on its own line, or waits for it until its row is drawn at 100 percent", async () => {
		const { under, after, rest, back, gone, say } = await look();
		expect([under.frames > 5, after.frames > 20], `premise: painted frames under the pen and after it: ${say}`).toEqual([true, true]);
		expect([under.bare, after.bare], `headings in the pane as plain text in a painted frame, under the pen and after it: ${say}`).toEqual([0, 0]);
		expect([under.white, after.white], `px of the pane that are white in one: ${say}`).toEqual([0, 0]);
		expect(after.moved, `how far the line under the pen moved after it, px: ${say}`).toBeLessThanOrEqual(1);
		expect(back.later.about.drawn[1], `premise: the far stroke's row has not been drawn since the page is back at 100 percent: ${say}`).toBeLessThan(FAR);
		expect([rest.old, back.old, back.later.old], `the lines old ink rides, at rest, back at 100 percent and ${STILL} ms later with nobody there, the far one none yet: ${say}`).toEqual(Array(3).fill({ near: NEAR, far: null }));
		expect([rest.about.moved, back.about.moved, back.later.about.moved], `how far the far one has moved from where it was written, each time: ${say}`).toEqual([0, 0, 0]);
		expect([rest.wrong, back.wrong], `headings on record with another height than their own: ${say}`).toEqual([0, 0]);
		expect(gone.line, `the far one's line within ${WITHIN} ms once somebody has gone down to its row: ${say}`).toBe(FAR);
		expect(Math.abs(gone.off ?? 1e6), `px of the note it stands off its row's middle then: ${say}`).toBeLessThanOrEqual(1);
		if (way.twice) return;
		expect(Math.abs(back.near ?? 1e6), `how far the near stroke is painted off its line's middle, px: ${say}`).toBeLessThanOrEqual(1.5);
		expect(Math.abs(gone.painted?.seen ?? 1e6), `and the far one off that place, px of the note: ${say}`).toBeLessThanOrEqual(1);
	}, 120_000);
});

describe("an old stroke further down than the zoom draws", () => {
	it("takes no line there and stays where it was written, and has its own once the note is read down to it", async () => {
		const { rest, deep, say } = await landed("an old stroke further down than the zoom draws", { canvas: true, deep: true });
		expect([rest.about.drawn[1] < DEEP, rest.about.read < DEEP], `premise: at rest the editor has not drawn its line, nor before: ${say}`).toEqual([true, true]);
		expect([rest.about.waits, rest.about.timer], `the pass over old ink has gone by: ${say}`).toEqual([false, false]);
		expect([rest.about.line, rest.about.moved], `its line and how far it has moved, at rest: ${say}`).toEqual([null, 0]);
		expect(deep!.about.line, `its line once the note is read down to it: ${say}`).toBe(DEEP);
		expect([Math.abs(deep!.off?.px ?? 1e6), Math.abs(deep!.off?.seen ?? 1e6)].map(px => px <= 1), `within 1 px of its line's middle, and painted there: ${say}`).toEqual([true, true]);
	}, 120_000);
});

describe("another note opened in the same pane", () => {
	it.each([["a short one after a long one", 600, 8], ["a long one after a short one", 8, 600]])("%s: old ink in it is on its line, untouched", async (_, first, then) => {
		await mounted(true, first, async ({ page, call }) => {
			const high = (await call<{ heads: Height[] }>("hd", "record")).heads[0]!.height;
			await call("pz", "opens", dense(then), middle(6, high));
			expect(await call("hd", "line", "opened"), "premise: it has no line as the note opens").toBeNull();
			await page.waitForTimeout(1000);
			await call("pz", "inkPassed", 20_000);
			expect((await call<Line>("hd", "line", "opened"))?.line).toBe(6);
		});
	}, 120_000);
});

describe("the word under the pen, from the last painted frame before it to the first one after", () => {
	it.each(WAYS.filter(([, w]) => w.at && w.lost === undefined))("%s: it stands within 1 px of its place, or as near as where the editor had told of its lines", async (name, way) => {
		const [toldName, told] = WAYS.find(([, w]) => w.at === way.at && w.lost === false)!, lost = await once(name, way), whole = await once(toldName, told), say = JSON.stringify([lost.nib, whole.nib]);
		expect(whole.nib, `premise: painted before and after: ${say}`).not.toBeNull();
		expect(Math.abs(lost.nib ?? 1e6), `px on the screen it went down, then without the loss: ${say}`).toBeLessThanOrEqual(Math.max(1, Math.abs(whole.nib!) + 0.3));
	}, 120_000);
});
