import { afterAll, beforeAll, expect, it } from "vitest";
import { build } from "esbuild";
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";

declare const process: { env: Record<string, string | undefined> };

const EXTRA_CSS = `body { --size-4-8: 32px; --file-margins: 32px 32px; --file-folding-offset: 24px; margin: 0; background: #fff; }
.view-content>.markdown-source-view.mod-cm6>.cm-editor>.cm-scroller{padding:var(--file-margins)}`;
const LONG = Array.from({ length: 80 }, (_, i) => i % 6 === 0 ? "" : "line " + (i + 1) + " of a note to write on, long enough that it wraps at a readable width and at a wide one too").join("\n");
const SHORT = "Short\n\nthree lines\nof a note";
const PANE = { x: 60, y: 40, w: 1235, h: 650 }, DPR = 1.5, GIVE = 96;
const PIXEL = 1 / DPR + 0.05;
const OUT = process.env.SCROLL_IN_GLIDE_OUT;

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

let script: string, browser: Browser;
beforeAll(async () => {
	const b = await build({ entryPoints: [fileURLToPath(new URL("./scrollInGlidePage.ts", import.meta.url))], bundle: true, write: false, format: "iife",
		platform: "browser", alias: { obsidian: fileURLToPath(new URL("./iphoneObsidianStub.ts", import.meta.url)) } });
	script = b.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true, ignoreDefaultArgs: ["--hide-scrollbars"] });
	if (OUT) mkdirSync(OUT, { recursive: true });
}, 180_000);
afterAll(async () => { await browser?.close(); });

type Step = { dx: number; dy: number };
type Kind = "wheel" | "finger";
type Row = { ph: "live" | "glide" | "scroll" | "held" | "rest"; k: number; p: number[]; f: number[]; page: number[]; pane: number[]; scroll: number[]; pan: number[]; bounce: boolean };
type Note = { name: string; text: string; top: number; at: readonly [number, number] };

const SHORT_NOTE: Note = { name: "short", text: SHORT, top: 0, at: [980, 300] }, LONG_NOTE: Note = { name: "long", text: LONG, top: 300, at: [100, 200] };
const steps = (dx: number, dy: number, n = 6): Step[] => Array.from({ length: n }, () => ({ dx, dy }));

async function scrolled(id: string, note: Note, kind: Kind, wait: number, ops: Step[]): Promise<Row[]> {
	const page: Page = await (await browser.newContext({ viewport: { width: 1600, height: 960 }, deviceScaleFactor: DPR })).newPage();
	try {
		await page.setContent(`<!doctype html><body class="theme-light"></body>`);
		await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS + EXTRA_CSS });
		await page.addScriptTag({ content: CLOCK });
		await page.addScriptTag({ content: script });
		await page.evaluate(m => (window as any).zc.mount(m), { text: note.text, theme: "stock", readable: false, gutter: false, paneX: PANE.x, paneW: PANE.w, paneH: PANE.h });
		await page.evaluate(k => (window as any).zc.zoom(k), 0.4);
		await page.evaluate(async t => { (document.querySelector(".cm-scroller") as HTMLElement).scrollTop = t; await new Promise<void>(r => { let n = 20; const f = () => --n ? requestAnimationFrame(f) : r(); f(); }); }, note.top);
		const rows = await page.evaluate(([k, x, y, w, s]) => (window as any).sg.run(k, Array(40).fill(1.03), x, y, w, s),
			[kind, PANE.x + note.at[0], PANE.y + note.at[1], wait, ops] as const) as Row[];
		if (OUT) writeFileSync(`${OUT}/${id}.json`, JSON.stringify(rows));
		return rows;
	} finally { await page.context().close(); }
}

function limits(r: Row, ax: number): { far: number; near: number } {
	const size = r.page[ax + 2]! - r.page[ax]!, span = r.pane[ax + 2]! - r.pane[ax]!, gap = Math.min(64, span / 12) * Math.min(1, (r.k - 1) * 4);
	return { far: Math.min(r.pane[ax]!, r.pane[ax + 2]! - size) - gap, near: r.pane[ax]! + gap };
}
const held = (v: number, l: { far: number; near: number }) => Math.min(l.near, Math.max(l.far, v));
const say = (r: Row, n: number) => `row ${n} ${r.ph}: page ${r.page.slice(0, 2).map(v => v.toFixed(1))}, asked ${r.f}, pan ${r.pan.map(v => v.toFixed(1))}, scroll ${r.scroll}${r.bounce ? ", gliding" : ""}`;

function noJump(rows: Row[], id: string, kind: Kind): void {
	const from = rows.findIndex(r => r.ph === "scroll"), lift = rows[0]!, end = rows.at(-1)!;
	for (const ax of [0, 1]) {
		const way = (r: Row) => held(r.page[ax]!, limits(end, ax)) - r.page[ax]!, home = way(lift), left = way(rows.filter(r => r.ph === "held").at(-1) ?? lift);
		for (let i = from; i < rows.length; i++) {
			const a = rows[i - 1]!, b = rows[i]!, move = b.p[ax]! - a.p[ax]!, asked = b.f[ax]! - a.f[ax]!;
			const glide = kind === "finger" && b.ph !== "rest" ? 0 : (Math.abs(left) > Math.abs(home) ? left : home) * 0.12;
			const over = Math.max(Math.min(0, asked) + Math.min(0, glide) - move, move - Math.max(0, asked) - Math.max(0, glide));
			expect(over, `${id}: ${ax ? "down" : "across"} the page moves ${move.toFixed(1)} px in one frame for a scroll of ${asked}, the glide's own step is ${Math.abs(glide).toFixed(1)} at most: ${say(a, i - 1)} -> ${say(b, i)}`).toBeLessThanOrEqual(PIXEL);
		}
	}
}
function settled(rows: Row[], id: string, kind: Kind): void {
	const end = rows.at(-1)!, caught = rows[rows.findIndex(r => r.ph === "scroll") - 1]!;
	expect(end.bounce, `${id}: premise: it came to rest`).toBe(false);
	for (const ax of [0, 1]) {
		const l = limits(end, ax);
		let want = kind === "wheel" ? held(rows[0]!.page[ax]!, l) : caught.page[ax]!, last = 0;
		if (kind === "wheel") for (const r of rows) { want = held(want + r.f[ax]! - last, l); last = r.f[ax]!; }
		else want = held(want + end.f[ax]!, l);
		expect(Math.abs(end.page[ax]! - want), `${id}: at rest the page's ${ax ? "top" : "left"} is at ${end.page[ax]!.toFixed(1)}, its place is ${want.toFixed(1)}`).toBeLessThanOrEqual(1);
	}
}

const CASES: [Note, string, Step[]][] = [
	[SHORT_NOTE, "back across", steps(12, 0)], [SHORT_NOTE, "down", steps(0, -12)], [SHORT_NOTE, "back up", steps(0, 12)],
	[LONG_NOTE, "back across", steps(-12, 0)], [LONG_NOTE, "down", steps(0, -12)],
];
for (const kind of ["wheel", "finger"] as const) for (const [note, way, ops] of CASES) for (const wait of [3, 10])
	it(`${kind}, ${note.name} note, ${way}, ${wait} frames into the glide: no jump, and the page ends inside its limits`, async () => {
		const id = `${kind}-${note.name}-${way.replace(" ", "-")}-${wait}`, rows = await scrolled(id, note, kind, wait, ops), at = rows.findIndex(r => r.ph === "scroll") - 1;
		expect(rows[at]!.bounce, "premise: the glide home is on").toBe(true);
		const l = limits(rows[at]!, 0), left = rows[at]!.page[0]!;
		expect(Math.max(l.far - left, left - l.near), "premise: the page still stands further out than one give").toBeGreaterThan(GIVE + 10);
		noJump(rows, id, kind);
		settled(rows, id, kind);
	}, 180_000);

it("control: with the glide over, a wheel moves the page by its own step and stops it at its limit", async () => {
	const rows = await scrolled("control-wheel", LONG_NOTE, "wheel", 45, [...steps(-12, -12), ...steps(60, 0)]);
	expect(rows[rows.findIndex(r => r.ph === "scroll") - 1]!.bounce, "premise: the glide is over").toBe(false);
	noJump(rows, "control-wheel", "finger");
	settled(rows, "control-wheel", "wheel");
}, 180_000);

it("control: with the glide over, a finger pulls the page one give past its edge and no further, and it goes home at the lift", async () => {
	const rows = await scrolled("control-finger", LONG_NOTE, "finger", 45, steps(20, 0, 12)), out = rows.filter(r => r.ph === "held").at(-1)!;
	expect(rows[rows.findIndex(r => r.ph === "scroll") - 1]!.bounce, "premise: the glide is over").toBe(false);
	expect(out.page[0]! - limits(out, 0).near, "the page past its limit under the finger").toBeCloseTo(GIVE, 0);
	noJump(rows, "control-finger", "finger");
	settled(rows, "control-finger", "finger");
}, 180_000);

it("a page caught far out is not pulled further out, and what came in stays in", async () => {
	const rows = await scrolled("finger-out", LONG_NOTE, "finger", 3, [...steps(20, 0), ...steps(-20, 0, 10), ...steps(20, 0, 12)]), from = rows.findIndex(r => r.ph === "scroll");
	const caught = rows[from - 1]!.page[0]!, under = rows.slice(from).filter(r => r.ph !== "rest");
	expect(Math.max(...under.map(r => r.page[0]!)) - caught, "further out than it was caught").toBeLessThanOrEqual(PIXEL);
	const inward = Math.min(...under.map(r => r.page[0]!));
	expect(caught - inward, "the way back in is followed from the frame the finger turns").toBeCloseTo(200, 0);
	noJump(rows, "finger-out", "finger");
}, 180_000);
