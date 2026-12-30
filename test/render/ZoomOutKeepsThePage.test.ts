import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "esbuild";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";

declare const process: { env: Record<string, string | undefined> };

const EXTRA_CSS = `body { --size-4-8: 32px; --file-margins: 32px 32px; --file-folding-offset: 24px; margin: 0; background: #fff; }
.view-content>.markdown-source-view.mod-cm6>.cm-editor>.cm-scroller{padding:var(--file-margins)}`;
const PANE = { x: 44, y: 40, w: 1397, h: 834 }, DPR = 2;
const PIXEL = 1 / DPR + 0.05;
const OWN: Record<string, number> = { E1: 0.75, F2: 0.75 };
const OUT = process.env.ZOOM_OUT_KEEPS_OUT;
const CURE = "paintedTop - lost - moved(pan.y)", WITHOUT = "paintedTop - moved(pan.y)";

const CLOCK = `(() => {
	const raf = window.requestAnimationFrame.bind(window), STEP = 1000 / 60, base = Date.now(), timers = new Map(), ch = new MessageChannel();
	let now = 1000, next = 1;
	performance.now = () => now; Date.now = () => base + now;
	window.requestAnimationFrame = fn => raf(() => fn(now));
	window.setTimeout = (fn, ms = 0, ...a) => { timers.set(next, { fn, due: now + Math.max(0, ms), a }); return next++; };
	window.clearTimeout = id => { timers.delete(id); };
	window.setInterval = (fn, ms = 0, ...a) => { timers.set(next, { fn, due: now + ms, a, every: Math.max(1, ms) }); return next++; };
	window.clearInterval = id => { timers.delete(id); };
	ch.port1.onmessage = () => { for (const [id, t] of [...timers]) if (t.due <= now && timers.has(id)) { if (t.every) t.due = now + t.every; else timers.delete(id); t.fn(...t.a); } };
	const pump = () => { now += STEP; ch.port2.postMessage(0); raf(pump); };
	raf(pump);
})()`;

const DRIVER = `
import "./zoomCentrePage";
import { overlayForPath, setScrollExpansionEnabled } from "../../src/inline/InkOverlay";
const frame = () => new Promise(r => requestAnimationFrame(() => r()));
const O = () => overlayForPath("notes/zoom-centre.md");
let id = 900, rest = 0;
function textTop() {
	const el = O().view.contentDOM, box = el.getBoundingClientRect();
	let slant = 0;
	for (let at = el; at && at !== O().view.dom; at = at.parentElement) { const form = getComputedStyle(at).transform; if (form !== "none") slant += new DOMMatrix(form).b; }
	return box.top + Math.abs(slant) * box.width / 2 - O().view.scrollDOM.getBoundingClientRect().top;
}
const read = ph => { const o = O(), s = o.view.scrollDOM, k = o.cssScale;
	return { ph, k: o.pinchScaleNow, place: rest - textTop() / k, side: o.view.contentDOM.getBoundingClientRect().left, scroll: s.scrollTop, across: s.scrollLeft, room: s.scrollHeight - s.clientHeight, pan: [o.panX(), o.panY()], canvas: !!o.canvasMode }; };
window.zo = {
	canvas(on) { setScrollExpansionEnabled(on); },
	async scroll(top) { const s = O().view.scrollDOM; s.scrollTop = top; for (let i = 0; i < 20; i++) await frame(); rest = textTop() / O().cssScale + s.scrollTop; return read("start"); },
	async run(ops, x, y, late, frames) {
		const o = O(), s = o.view.scrollDOM, router = o.router, a = id += 2, rows = [read("start")];
		let spread = 440;
		const contacts = () => { router.touchPos.set(a, { x, y: y - spread / 2 }); router.touchPos.set(a + 1, { x, y: y + spread / 2 }); };
		const ev = type => new PointerEvent(type, { pointerId: a + 1, pointerType: "touch" });
		contacts(); router.beginPinch(ev("pointerdown"));
		for (const op of ops) {
			x += op.dx || 0; y += op.dy || 0; spread *= op.r || 1;
			if (op.scroll) s.scrollTop += op.scroll;
			contacts(); router.updatePinch(ev("pointermove"));
			await frame(); rows.push(read("live"));
		}
		if (late) { s.scrollTop += late; rows.push(read("live")); }
		router.endPinch(ev("pointerup"), { x, y }); router.touchPos.clear();
		for (let i = 0; i < frames; i++) { await frame(); rows.push(read("rest")); }
		return rows;
	},
};`;

let now: string, without: string, cured = 0, browser: Browser;
async function bundle(take: boolean): Promise<string> {
	const b = await build({
		stdin: { contents: DRIVER, resolveDir: fileURLToPath(new URL(".", import.meta.url)), loader: "ts", sourcefile: "zoomOutKeepsDriver.ts" },
		bundle: true, write: false, format: "iife", platform: "browser",
		alias: { obsidian: fileURLToPath(new URL("./iphoneObsidianStub.ts", import.meta.url)) },
		plugins: take ? [{ name: "without-the-cure", setup(b) {
			b.onLoad({ filter: /[\\/]InkOverlayPinch\.ts$/ }, a => {
				const text = readFileSync(a.path, "utf8");
				cured = text.split(CURE).length - 1;
				return { contents: text.replace(CURE, WITHOUT), loader: "ts" };
			});
		} }] : [],
	});
	return b.outputFiles[0]!.text;
}
beforeAll(async () => {
	now = await bundle(false);
	without = await bundle(true);
	browser = await chromium.launch({ headless: true, ignoreDefaultArgs: ["--hide-scrollbars"] });
	if (OUT) mkdirSync(OUT, { recursive: true });
}, 180_000);
afterAll(async () => { await browser?.close(); });

type Op = { r?: number; dx?: number; dy?: number; scroll?: number };
type Row = { ph: "start" | "live" | "rest"; k: number; place: number; side: number; scroll: number; across: number; room: number; pan: number[]; canvas: boolean };
type Arm = { lines: number; ink?: number; from: number; to: number; top?: number; past?: number; at: readonly [number, number]; ops: Op[]; late?: number; canvas?: boolean };

const zoom = (a: number, b: number, n: number, dx = 0, dy = 0): Op[] => Array.from({ length: n }, () => ({ r: (b / a) ** (1 / n), dx: dx / n, dy: dy / n }));

async function run(id: string, arm: Arm, old = false): Promise<Row[]> {
	const page: Page = await (await browser.newContext({ viewport: { width: 1600, height: 960 }, deviceScaleFactor: DPR })).newPage();
	try {
		await page.setContent(`<!doctype html><body class="theme-light"></body>`);
		await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS + EXTRA_CSS });
		await page.addScriptTag({ content: CLOCK });
		await page.addScriptTag({ content: old ? without : now });
		const text = Array.from({ length: arm.lines }, (_, i) => i % 7 === 3 ? "" : `row ${i + 1} of a note`).join("\n");
		await page.evaluate(m => (window as any).zc.mount(m), { text, theme: "stock", readable: false, gutter: false, paneX: PANE.x, paneW: PANE.w, paneH: PANE.h });
		if (arm.canvas) await page.evaluate(() => (window as any).zo.canvas(true));
		if (arm.ink) await page.evaluate(y => (window as any).zc.addStroke("room", [[80, y - 20], [120, y - 10], [160, y - 14], [200, y - 4], [240, y - 8], [280, y]]), arm.ink);
		await page.evaluate(() => (window as any).zc.quiet());
		if (arm.from !== 1) await page.evaluate(k => (window as any).zc.zoom(k), arm.from);
		const s = await page.evaluate(() => (window as any).zo.scroll(0)) as Row;
		const height = s.room + PANE.h / arm.from;
		const top = arm.top ?? (arm.past === undefined ? s.room : height - PANE.h / arm.to + arm.past);
		await page.evaluate(t => (window as any).zo.scroll(t), top);
		const rows = await page.evaluate(([o, x, y, l]) => (window as any).zo.run(o, x, y, l, 60), [arm.ops, PANE.x + arm.at[0], PANE.y + arm.at[1], arm.late ?? 0] as const) as Row[];
		if (OUT) writeFileSync(`${OUT}/${id}${old ? "-without" : ""}.json`, JSON.stringify(rows));
		return rows;
	} finally { await page.context().close(); }
}

const live = (rows: Row[]) => rows.filter(r => r.ph === "live");
const taken = (rows: Row[]) => rows[0]!.scroll - live(rows).at(-1)!.scroll;
const say = (r: Row) => `place ${r.place.toFixed(1)}, scroll ${r.scroll.toFixed(1)} of ${r.room.toFixed(1)}, pan ${r.pan[1]!.toFixed(1)}, ${(r.k * 100).toFixed(1)}%`;
function landing(rows: Row[], late = 0) {
	const lift = live(rows).at(-1)!, end = rows.at(-1)!, want = Math.min(Math.max(lift.place - late, 0), end.room);
	return { lift, end, want, off: (end.place - want) * end.k };
}
function keeps(rows: Row[], id: string, late = 0, within = PIXEL): void {
	const { lift, end, want, off } = landing(rows, late), told = `taken ${taken(rows).toFixed(1)}; at the lift ${say(lift)}; at rest ${say(end)}`;
	expect(Math.abs(off), `${id}: px off its place at rest (${told})`).toBeLessThanOrEqual(within);
	const low = Math.min(lift.place, want), high = Math.max(lift.place, want);
	const out = rows.filter(r => r.ph === "rest").reduce((a, r) => Math.max(a, (low - r.place) * r.k, (r.place - high) * r.k), 0);
	expect(out, `${id}: the furthest a frame after the lift stood outside the way home, px (${told})`).toBeLessThanOrEqual(within);
}

const E1: Arm = { lines: 44, ink: 1400, from: 1.285, to: 0.597, past: 56.7, at: [939, 405], ops: zoom(1.285, 0.597, 15, -43, 17) };
const P: Arm = { lines: 25, ink: 1400, from: 0.9, to: 0.9, at: [600, 500], ops: [] };
const TAKEN: [string, string, Arm][] = [
	["E1", "from 128.5 to 59.7 percent, near the end", E1],
	["E2", "from 65.9 to 37.3 percent, at the very end", { lines: 18, ink: 1100, from: 0.659, to: 0.373, at: [637, 600], ops: zoom(0.659, 0.373, 16, -29, -19) }],
	["E3", "from 133.3 to 69.2 percent, the text above the pane", { lines: 18, ink: 2000, from: 1.333, to: 0.692, past: 200.8, at: [386, 439], ops: zoom(1.333, 0.692, 10, 24, 42) }],
	["B1", "E1 and back to 128.5 percent in one go", { ...E1, ops: [...E1.ops, ...zoom(0.597, 1.285, 15)] }],
	["B2", "E1 and back to 90 percent in one go", { ...E1, ops: [...E1.ops, ...zoom(0.597, 0.9, 10)] }],
	["F1", "E1 with a finger's own scroll of 5 px in the frames after it", { ...E1, ops: [...E1.ops, ...zoom(0.597, 0.592, 4).map((op, i) => i === 1 ? { ...op, scroll: -5 } : op)] }],
	["F2", "E1 with a finger's own scroll of 5 px after the last frame, which no landing with Infinite canvas off carries", { ...E1, late: -5 }],
	["O1", "from 300 to 150 and back to 260 percent, near the end", { ...E1, from: 3, to: 1.5, past: 160, at: [700, 100], ops: [...zoom(3, 1.5, 15), ...zoom(1.5, 2.6, 12)] }],
];
describe("the browser takes scroll under the fingers", () => {
	for (const [id, name, arm] of TAKEN) it(`${id}: ${name}: the page rests where the fingers left it, or at its edge`, async () => {
		const rows = await run(id, arm);
		expect(taken(rows), "premise: the browser took scroll while the fingers were down").toBeGreaterThan(20);
		expect(landing(rows).lift.place, "premise: the fingers left the page before its end").toBeLessThan(landing(rows).end.room - 20);
		keeps(rows, id, arm.late, OWN[id]);
	}, 180_000);

	it("control: with the cure taken out, E1 lands the taken scroll too far down", async () => {
		const rows = await run("E1", E1, true);
		expect(cured, "the cure stands once in the source").toBe(1);
		expect(Math.abs(landing(rows).off - taken(rows) * rows.at(-1)!.k), "px between the slide and the scroll taken").toBeLessThanOrEqual(1.3);
	}, 180_000);

	it("D1: left past its end, the page eases back to it as before", async () => {
		const arm: Arm = { ...E1, at: [700, 60], ops: zoom(1.285, 0.597, 15, 0, -50) };
		const rows = await run("D1", arm), old = await run("D1", arm, true), { lift, end } = landing(rows);
		expect((lift.place - end.room) * end.k, "premise: the fingers left it past its end").toBeGreaterThan(20);
		keeps(rows, "D1");
		const glide = (all: Row[]) => all.filter(r => r.ph === "rest").map(r => r.place * r.k);
		const apart = glide(rows).reduce((a, v, i) => Math.max(a, Math.abs(v - glide(old)[i]!)), 0);
		expect(apart, "the furthest its glide stands from the one without the cure, px").toBeLessThanOrEqual(0.1);
	}, 180_000);
});

const SAME: [string, string, Arm][] = [
	["U1", "in the middle of the note", { ...E1, past: undefined, top: 500 }],
	["U2", "at the top", { ...E1, past: undefined, top: 0, at: [700, 60] }],
	["U3", "near the end, 5 px short of any scroll taken", { ...E1, past: -5 }],
	["U4", "a zoom in to 90 percent at the end", { ...P, from: 0.6, ops: zoom(0.6, 0.9, 15) }],
	["U5", "a zoom in through 100 percent at the end", { ...P, from: 0.6, ops: zoom(0.6, 1.4, 15) }],
	["U6", "a drag up with a small zoom out", { ...P, top: 200, ops: zoom(0.9, 0.84, 20, 0, -160) }],
	["U7", "a drag down with a small zoom out", { ...P, top: 300, ops: zoom(0.9, 0.84, 20, 0, 160) }],
	["U8", "a page shorter than the pane", { lines: 5, from: 0.9, to: 0.5, top: 0, at: [600, 500], ops: zoom(0.9, 0.5, 15) }],
	["U9", "E1 with Infinite canvas on", { ...E1, canvas: true }],
	["U10", "from 300 to 150 percent near the end", { ...E1, from: 3, to: 1.5, past: 200, at: [700, 700], ops: zoom(3, 1.5, 15) }],
	["U11", "in the middle, with a finger's own scroll of 5 px after the last frame", { ...E1, past: undefined, top: 500, late: -5 }],
];
describe("every other landing is as it was", () => {
	for (const [id, name, arm] of SAME) it(`${id}: ${name}: scroll and pan at rest as without the cure`, async () => {
		const rows = await run(id, arm), old = await run(id, arm, true), a = rows.at(-1)!, b = old.at(-1)!;
		if (arm.canvas) expect([rows[0]!.canvas, taken(rows) > 20], "premise: Infinite canvas on, and scroll taken").toEqual([true, true]);
		else expect(Math.abs(taken(rows) + (arm.late ?? 0)), "premise: no scroll taken").toBeLessThanOrEqual(0.5);
		const apart = [a.scroll - b.scroll, a.across - b.across, a.pan[0]! - b.pan[0]!, a.pan[1]! - b.pan[1]!, a.place - b.place, a.side - b.side].map(Math.abs);
		expect(Math.max(...apart), `scroll, sideways scroll, pan across, pan down, place and left edge apart: ${apart.map(v => v.toFixed(3))} (${say(a)}, without ${say(b)})`).toBeLessThanOrEqual(0.1);
	}, 180_000);
});
