import { afterAll, beforeAll, expect, it } from "vitest";
import { build } from "esbuild";
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type CDPSession, type Page } from "playwright";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";

declare const process: { env: Record<string, string | undefined> };

const EXTRA_CSS = `body { --size-4-8: 32px; --file-margins: 32px 32px; --file-folding-offset: 24px; margin: 0; background: #fff; }
.view-content>.markdown-source-view.mod-cm6>.cm-editor>.cm-scroller{padding:var(--file-margins)}`;
const LONG = Array.from({ length: 240 }, (_, i) => i % 6 === 0 ? "" : "line " + (i + 1) + " of a note to write on, long enough that it wraps at a readable width and at a wide one too").join("\n");
const OUT = process.env.THUMB_PINCH_OUT;

let browser: Browser, script: string;
beforeAll(async () => {
	const b = await build({ entryPoints: [fileURLToPath(new URL("./thumbPinchPage.ts", import.meta.url))], bundle: true, write: false, format: "iife", platform: "browser",
		alias: { obsidian: fileURLToPath(new URL("./iphoneObsidianStub.ts", import.meta.url)) } });
	script = b.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true, ignoreDefaultArgs: ["--hide-scrollbars"] });
	if (OUT) mkdirSync(OUT, { recursive: true });
}, 180_000);
afterAll(async () => { await browser?.close(); });

type Touch = { from: [number, number]; to: [number, number]; land: number; lift: number; r: [number, number]; even?: boolean };
type Pair = [Touch, Touch];
type Ink = { bytes: string; points: number[][] };
type Tape = { ink: [Ink, Ink]; penAgo: number; path: { t: number; id: number; x: number; y: number; down: boolean }[]; touches: { t: number; type: string; id: number; w: number; h: number; guard: string; action: string }[]; pinch: { t: number; phase: string; spread: number; k: number }[]; frames: { t: number; k: number; live: boolean; top: number }[]; k: number; top: number; held: number };
type Rig = { page: Page; cdp: CDPSession };

const touch = (from: [number, number], to: [number, number], land: number, lift: number, r: [number, number]): Touch => ({ from, to, land, lift, r });
const FLAT: [string, Pair][] = [
	["1", [touch([502.5, 139.5], [514, 314.5], 0, 240, [22, 21.5]), touch([574.5, 603.5], [475.5, 424.5], 35, 264, [31.5, 42.75])]],
	["2", [touch([514, 190.5], [525, 364], 0, 244, [31.5, 32]), touch([563, 588.5], [487.5, 432], 12, 245, [31.75, 43.25])]],
	["3, both flat", [touch([522.5, 185], [523.5, 343], 0, 216, [42.25, 32]), touch([571.5, 601.5], [474.5, 418], 26, 225, [31.5, 42.5])]],
	["4", [touch([507.5, 172.5], [567.5, 381], 0, 240, [31.5, 32]), touch([572.5, 626], [482.5, 422.5], 0, 182, [31.75, 42.5])]],
	["5", [touch([605, 226.5], [617, 393.5], 0, 224, [32, 32]), touch([610, 639.5], [539.5, 443.5], 25, 182, [31.75, 53.25])]],
	["6, the thumb first", [touch([627, 597.5], [564, 461], 0, 84, [31.75, 43]), touch([639, 235], [634, 412], 1, 133, [31.75, 32])]],
];
const TAKEN: [string, number, Pair][] = [
	["out from 100", 1, [touch([537.5, 623], [530, 487], 0, 220, [21.5, 21.75]), touch([461, 219.5], [507.5, 407], 1, 220, [31.5, 21.25])]],
	["in from 68", 0.68, [touch([464.5, 239.5], [478, 110], 0, 220, [21.25, 21.5]), touch([467, 417], [480, 560], 45, 220, [21.25, 21.25])]],
];

const send = (r: Rig, type: "touchStart" | "touchMove" | "touchEnd", points: { id: number; x: number; y: number; r: [number, number] }[]) =>
	r.cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points.map(p => ({ id: p.id, x: p.x, y: p.y, radiusX: p.r[0], radiusY: p.r[1], force: 0.5 })) } as never);
async function play(r: Rig, touches: Touch[]): Promise<void> {
	const down = new Set<number>(), lifted = new Set<number>();
	const points = (at: number) => [...down].map(i => {
		const t = touches[i]!, u = Math.min(1, Math.max(0, (at - t.land) / (t.lift - t.land))), f = t.even ? u : u * u * (3 - 2 * u);
		return { id: i + 1, x: t.from[0] + (t.to[0] - t.from[0]) * f, y: t.from[1] + (t.to[1] - t.from[1]) * f, r: t.r };
	});
	for (let at = 0, real = performance.now(); ;) {
		for (const [i, t] of touches.entries()) if (at >= t.land && !down.has(i) && !lifted.has(i)) { down.add(i); await send(r, "touchStart", points(at)); }
		if (down.size > 0) await send(r, "touchMove", points(at));
		for (const [i, t] of touches.entries()) if (at >= t.lift && down.delete(i)) { lifted.add(i); await send(r, down.size > 0 ? "touchMove" : "touchEnd", points(at)); }
		if (lifted.size === touches.length) return;
		await r.page.waitForTimeout(Math.max(1, 8 - (performance.now() - real)));
		const next = Math.min(...touches.flatMap((t, i) => lifted.has(i) ? [] : [down.has(i) ? t.lift : t.land])), then = performance.now();
		at = Math.min(next, at + then - real);
		real = then;
	}
}
const scroll = (r: Rig) => play(r, [{ ...touch([900, 520], [900, 370], 0, 200, [12, 12]), even: true }]);

async function open(canvas = false): Promise<Rig> {
	const context = await browser.newContext({ viewport: { width: 1440, height: 912 }, deviceScaleFactor: 2, hasTouch: true });
	const page = await context.newPage(), cdp = await context.newCDPSession(page);
	await page.setContent(`<!doctype html><body class="theme-light"></body>`);
	await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS + EXTRA_CSS });
	await page.addScriptTag({ content: script });
	await page.evaluate(m => (window as any).zc.mount(m), { text: LONG, theme: "stock", readable: false, gutter: false, paneX: 60, paneW: 1235, paneH: 760 });
	if (canvas) await page.evaluate(() => (window as any).zc.canvas(true));
	await page.evaluate(() => (window as any).tp.hook());
	return { page, cdp };
}
async function taped(id: string, k: number, touches: Touch[], o: { window?: boolean; canvas?: boolean; pen?: boolean; select?: [number, number] } = {}): Promise<Tape> {
	const r = await open(o.canvas);
	try {
		const placed = await r.page.evaluate(v => (window as any).tp.place(v), k) as { k: number; guard: string };
		expect(placed.guard, "premise: the touch guard is up at rest").toBe("armed");
		if (o.select) expect(await r.page.evaluate(p => (window as any).tp.select(...p), o.select), "premise: one stroke, and a finger on it is the selection's").toEqual({ count: 1, takes: true });
		const ink = await r.page.evaluate(() => (window as any).tp.ink()) as Ink;
		if (o.pen) {
			for (const x of [900, 906]) await r.cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y: 300, button: "none", buttons: 0, pointerType: "pen", force: 0 } as never);
			await r.page.waitForTimeout(400);
		}
		if (o.window) { await scroll(r); await r.page.waitForTimeout(300); }
		await r.page.evaluate(() => (window as any).tp.start());
		await play(r, touches);
		await r.page.waitForTimeout(900);
		const tape = { ...await r.page.evaluate(() => (window as any).tp.read()) as Tape, ink: [ink, await r.page.evaluate(() => (window as any).tp.ink()) as Ink] as [Ink, Ink] };
		if (OUT) writeFileSync(`${OUT}/${id}.json`, JSON.stringify(tape));
		return tape;
	} finally { await r.page.context().close(); }
}

const say = (t: Tape) => `touches ${t.touches.map(e => `${e.t.toFixed(0)} ms ${e.type} ${(e.w / 2).toFixed(0)}x${(e.h / 2).toFixed(0)} guard ${e.guard} touch-action ${e.action}`).join("; ")} | pinch ${t.pinch.map(p => `${p.t.toFixed(0)} ms ${p.phase} at spread ${p.spread.toFixed(0)}`).join("; ") || "none"} | scale at rest ${(t.k * 100).toFixed(1)}`;
function apart(t: Tape): { landed: number; shown: number } {
	const at = new Map<number, { x: number; y: number }>(), second = t.path.findIndex((p, i) => p.down && t.path.slice(0, i).some(q => q.down));
	let was: Map<number, { x: number; y: number }> | null = null, shown = Number.NaN;
	const spread = (m: typeof at) => { const [a, b] = [...m.values()]; return Math.hypot(a!.x - b!.x, a!.y - b!.y); };
	for (const [i, p] of t.path.entries()) {
		at.set(p.id, p);
		if (i === second) was = new Map(at);
		if (!was || p.down) continue;
		if (Number.isNaN(shown) && [...at].every(([id, q]) => Math.hypot(q.x - was!.get(id)!.x, q.y - was!.get(id)!.y) >= 8) && Math.abs(spread(at) - spread(was)) >= 24) shown = spread(at);
	}
	return { landed: was ? spread(was) : Number.NaN, shown };
}
function pinched(t: Tape, k: number, flat = true): void {
	const start = t.pinch.find(p => p.phase === "start"), last = t.pinch.filter(p => p.phase === "move").at(-1);
	expect(start, `the pinch began: ${say(t)}`).toBeTruthy();
	expect(t.touches.filter(e => e.type === "pointercancel"), `the browser took no touch: ${say(t)}`).toEqual([]);
	const pair = apart(t), from = flat ? start!.spread : pair.landed;
	if (flat) expect(start!.spread, "it began on the first move that showed it").toBeCloseTo(pair.shown, 1);
	const first = t.frames.find(f => f.live && f.t > start!.t)!, asked = Math.max(0.1, k * last!.spread / from);
	expect(Math.abs(first.k / k - 1), `the first painted frame starts from the scale on screen, ${(k * 100).toFixed(0)}: it is at ${(first.k * 100).toFixed(1)}`).toBeLessThan(0.2);
	const held = Math.abs(k - 1) < 1e-6 ? asked / (asked < 1 ? 0.92 : 1.08) : asked;
	expect(t.k, `the scale at rest, asked ${(asked * 100).toFixed(1)}: ${say(t)}`).toBeGreaterThan(Math.min(asked, held) * 0.93);
	expect(t.k, `the scale at rest, asked ${(asked * 100).toFixed(1)}: ${say(t)}`).toBeLessThan(Math.max(asked, held) * 1.07);
	expect(t.held, "no touch is left held after the lift").toBe(0);
}

for (const [name, pair] of FLAT) it(`flat thumb, pair ${name}: it zooms out from 187 percent, right after a scroll`, async () => {
	pinched(await taped(`flat-${name[0]}`, 1.87, pair, { window: true }), 1.87);
}, 120_000);
for (const [name, k, pair] of TAKEN) it(`right after a scroll, two fingertips ${name} percent: the browser does not take them`, async () => {
	pinched(await taped(`taken-${name.replace(/ /g, "-")}`, k, pair, { window: true }), k, false);
}, 120_000);

const [TIP, THUMB] = FLAT[1]![1];
const OPENING: Pair = [{ ...TIP, to: [500, 90] }, { ...THUMB, to: [575, 690] }];
for (const k of [0.34, 1, 1.87]) for (const [way, pair] of [["out", FLAT[1]![1]], ["in", OPENING]] as const) for (const first of ["finger", "thumb"] as const)
	it(`flat thumb, the ${first} first, at rest before: it zooms ${way} from ${(k * 100).toFixed(0)} percent`, async () => {
		const [tip, thumb] = pair, touches: Pair = first === "finger" ? [tip, thumb] : [{ ...thumb, land: 0 }, { ...tip, land: 12 }];
		pinched(await taped(`rest-${way}-${k * 100}-${first}`, k, touches), k);
	}, 120_000);
it("flat thumb on an Infinite canvas note: it zooms out from 187 percent", async () => {
	pinched(await taped("canvas", 1.87, FLAT[1]![1], { canvas: true }), 1.87);
}, 120_000);
for (const [px, closes, window] of [[330, 65, false], [250, 50, true], [180, 30, false]] as const) it(`no pen: the thumb lands flat ${px} px from the finger${window ? ", right after a scroll" : ""}: it zooms out from 187 percent`, async () => {
	const low = 190.5 + Math.sqrt(px * px - 49 * 49);
	pinched(await taped(`near-${px}`, 1.87, [{ ...TIP, to: [520, 235] }, { ...THUMB, from: [563, low], to: [545, low - closes] }], { window }), 1.87);
}, 120_000);

it("the thumb first, the finger on selected ink, and they close: it zooms out from 187 percent, and the ink stands where it stood", async () => {
	const t = await taped("selected-pinch", 1.87, [{ ...THUMB, land: 0 }, { ...TIP, land: 12, r: [20, 20] }], { select: TIP.from });
	pinched(t, 1.87);
	expect(t.ink[1].bytes === t.ink[0].bytes, "the note's ink to the byte").toBe(true);
}, 120_000);
it("control: a palm rests, a finger drags selected ink 160 px: the ink goes all of the way from the landing, no zoom, no scroll", async () => {
	const t = await taped("selected-drag", 1.87, [touch([300, 620], [300, 620], 0, 760, [21.5, 42]), touch([700, 560], [700, 400], 8, 700, [16, 16])], { select: [700, 560] });
	expect(t.pinch, say(t)).toEqual([]);
	expect(Math.abs(t.top - t.frames[0]!.top), "the page stays").toBeLessThan(1);
	const [was, is] = t.ink.map(i => i.points) as [number[][], number[][]];
	expect(is.length, "the same stroke").toBe(was.length);
	for (const [i, p] of is.entries()) {
		expect(p[1]! - was[i]![1]!, "down the page, note px").toBeCloseTo(-160 / 1.87, 0);
		expect(p[0]! - was[i]![0]!, "across it").toBeCloseTo(0, 0);
	}
}, 120_000);

const HAND: Pair = [touch([396, 362.5], [418, 463], 0, 240, [31.5, 32]), touch([375.5, 705], [372, 560], 0, 240, [21.5, 42])];
for (const window of [false, true]) it(`control: the writing hand, its pen just away, 343 px apart and closing, zooms nothing and scrolls nothing${window ? ", right after a scroll" : ""}`, async () => {
	const t = await taped(`hand${window ? "-window" : ""}`, 1.87, HAND, { window, pen: true });
	expect(t.penAgo, "premise: the note saw the pen").toBeLessThan(2500);
	expect(t.pinch, say(t)).toEqual([]);
	expect(t.k).toBeCloseTo(1.87, 3);
	if (!window) expect(Math.abs(t.top - t.frames[0]!.top), "the page stays").toBeLessThan(1);
}, 120_000);
it("the same two touches with no pen near for three seconds are a thumb and a finger: it zooms out from 187 percent", async () => {
	pinched(await taped("hand-no-pen", 1.87, HAND), 1.87);
}, 120_000);
const REST = touch([300, 620], [300, 620], 0, 320, [21.5, 42]), SWIPE = touch([700, 560], [700, 400], 8, 300, [16, 16]);
for (const [name, touches, window] of [["control: a palm at rest", [REST, SWIPE], false], ["right after a scroll, a palm at rest", [REST, SWIPE], true],
	["right after a scroll, a palm that lands second", [{ ...SWIPE, land: 0 }, { ...REST, land: 12 }], true]] as [string, Pair, boolean][])
	it(`${name} and a finger 400 px from it that scrolls: the page scrolls with it, no zoom`, async () => {
		const t = await taped(`palm-${name.replace(/[^a-z]+/g, "-")}`, 1.87, touches, { window });
		expect(t.pinch, say(t)).toEqual([]);
		expect(t.touches.filter(e => e.type === "pointercancel"), `the browser took no touch: ${say(t)}`).toEqual([]);
		const from = t.frames.filter(f => f.t <= t.path[0]!.t + 17).at(-1)!.top, to = t.frames.filter(f => f.t <= t.path.at(-1)!.t + 34).at(-1)!.top;
		expect(to - from, "the page scrolled with the finger, note px at 187 percent").toBeGreaterThan(60);
		expect(to - from).toBeLessThan(200);
	}, 120_000);
