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
const FAR = Array.from({ length: 400 }, (_, i) => "line " + (i + 1)).join("\n");
const PANE = { x: 60, y: 40, w: 1235, h: 650 }, DPR = 1.5, GIVE = 96;
const PIXEL = 1 / DPR + 0.05;
const OUT = process.env.ZOOM_NO_JUMP_OUT;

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
	const b = await build({ entryPoints: [fileURLToPath(new URL("./zoomNoJumpPage.ts", import.meta.url))], bundle: true, write: false, format: "iife",
		platform: "browser", alias: { obsidian: fileURLToPath(new URL("./iphoneObsidianStub.ts", import.meta.url)) } });
	script = b.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true, ignoreDefaultArgs: ["--hide-scrollbars"] });
	if (OUT) mkdirSync(OUT, { recursive: true });
}, 180_000);
afterAll(async () => { await browser?.close(); });

type Op = { r?: number; dx?: number; dy?: number };
type Row = { ph: "start" | "live" | "quiet" | "rest"; k: number; f: number[]; p: number[]; line: number | null; page: number[] | null; pane: number[]; scroll: number[]; pan: number[]; drag: boolean; bounce: boolean; lifted?: (number | null)[] };
type Setup = { from: number; text?: string; top?: number; left?: number; down?: number };

const times = (n: number, op: Op): Op[] => Array.from({ length: n }, () => op);
const OUT_FAST = times(30, { r: 0.985 }), DRAG = times(30, { dx: 10 });
const STOP = [0.9876, 0.99, 0.9925, 0.995, 0.9965, 0.9975, 0.998, 0.9988, 0.999, 0.9993, ...Array<number>(14).fill(0.9995)].map(r => ({ r }));
const ENGAGE: Op[] = [{ r: 1.045 }, { r: 1 / 1.045 }];
const MIDDLE = [617, 200] as const, LEFT = [150, 200] as const;
const PAGE_MIDDLE = [610, 200] as const;

async function open(o: Setup): Promise<Page> {
	const page = await (await browser.newContext({ viewport: { width: 1600, height: 960 }, deviceScaleFactor: DPR })).newPage();
	await page.setContent(`<!doctype html><body class="theme-light"></body>`);
	await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS + EXTRA_CSS });
	await page.addScriptTag({ content: CLOCK });
	await page.addScriptTag({ content: script });
	await page.evaluate(m => (window as any).zc.mount(m), { text: o.text ?? LONG, theme: "stock", readable: false, gutter: false, paneX: PANE.x, paneW: PANE.w, paneH: PANE.h });
	if (o.from !== 1) await page.evaluate(k => (window as any).zc.zoom(k), o.from);
	const top = o.down === undefined ? o.top ?? 300 : await page.evaluate(d => { const s = document.querySelector<HTMLElement>(".cm-scroller")!; return (s.scrollHeight - s.clientHeight) * d; }, o.down);
	await page.evaluate(([t, l]) => (window as any).zn.scroll(t, l ?? undefined), [top, o.left ?? null] as const);
	return page;
}
async function run(page: Page, id: string, kind: "wheel" | "touch", ops: Op[], at: readonly [number, number], rest = 60): Promise<Row[]> {
	const rows = await page.evaluate(([k, o, x, y, n]) => (window as any).zn.run(k, o, x, y, n), [kind, ops, PANE.x + at[0], PANE.y + at[1], rest] as const) as Row[];
	if (OUT) writeFileSync(`${OUT}/${id}.json`, JSON.stringify(rows));
	return rows;
}

const live = (rows: Row[]) => rows.filter(r => r.ph !== "rest");
const off = (r: Row) => Math.max(Math.abs(r.p[0]! - r.f[0]!), Math.abs(r.p[1]! - r.f[1]!));
const say = (r: Row, n: number) => `frame ${n} at ${(r.k * 100).toFixed(2)}%: point ${(r.p[0]! - r.f[0]!).toFixed(1)},${(r.p[1]! - r.f[1]!).toFixed(1)} off the fingers, pan ${r.pan.map(v => v.toFixed(1))}, scroll ${r.scroll}${r.drag ? ", read as a drag" : ""}`;
function jump(rows: Row[], held = true): { px: number; at: string } {
	let px = 0, at = "none";
	for (let i = 1; i < rows.length; i++) for (const ax of [0, 1]) {
		const a = rows[i - 1]!, b = rows[i]!, move = b.p[ax]! - a.p[ax]!, asked = b.f[ax]! - a.f[ax]!;
		let over = Math.abs(move - Math.max(Math.min(0, asked), Math.min(Math.max(0, asked), move)));
		if (!held && asked === 0 && Math.abs(b.p[ax]! - b.f[ax]!) > Math.abs(a.p[ax]! - a.f[ax]!)) over = 0;
		if (over > px) { px = over; at = `${say(a, i - 1)} -> ${say(b, i)}`; }
	}
	return { px, at };
}
function gliding(rows: Row[], id: string, byLine = false): void {
	const from = rows.findIndex(r => r.ph === "rest");
	expect(from, `${id}: premise: it came to rest`).toBeGreaterThan(0);
	const after = rows.slice(from - 1), lifted = after[0]!.lifted;
	if (byLine) expect(after.every(r => r.line !== null), `${id}: premise: the line under the fingers is drawn`).toBe(true);
	for (const ax of [0, 1]) {
		const path = after.map(r => ax && byLine ? r.line! : r.p[ax]!);
		if (lifted) expect(Math.abs(lifted[ax && byLine ? 2 : ax]! - path[0]!), `${id}: the lift moves the page ${ax ? "down" : "across"} in its own frame`).toBeLessThanOrEqual(PIXEL);
		const whole = Math.abs(path.at(-1)! - path[0]!);
		const most = path.reduce((a, v, i) => i ? Math.max(a, Math.abs(v - path[i - 1]!)) : 0, 0);
		expect(most, `${id}: after the lift the page glides ${whole.toFixed(1)} px ${ax ? "down" : "across"}, its biggest frame ${most.toFixed(1)}`).toBeLessThanOrEqual(whole * 0.12 + PIXEL);
		const way = Math.sign(path.at(-1)! - path[0]!), back = path.reduce((a, v, i) => i ? Math.max(a, (path[i - 1]! - v) * way) : 0, 0);
		expect(back, `${id}: the glide ${ax ? "down" : "across"} turns back`).toBeLessThanOrEqual(PIXEL);
	}
}
function resting(rows: Row[], id: string): void {
	const end = rows.at(-1)!, last = live(rows).at(-1)!, pane = end.pane;
	for (const ax of [0, 1]) {
		const size = end.page![ax + 2]! - end.page![ax]!, span = pane[ax + 2]! - pane[ax]!, gap = Math.min(64, span / 12) * Math.min(1, (end.k - 1) * 4);
		const left = ax && end.line !== null && last.line !== null ? end.page![1]! - (end.line - last.line) : last.page![ax]!;
		const far = Math.min(pane[ax]!, pane[ax + 2]! - size) - gap, want = Math.min(pane[ax]! + gap, Math.max(far, left));
		expect(Math.abs(end.page![ax]! - want), `${id}: at rest the page's ${ax ? "top" : "left"} is at ${end.page![ax]!.toFixed(1)}, its place is ${want.toFixed(1)}, the fingers left it at ${left.toFixed(1)}`).toBeLessThanOrEqual(1);
	}
}

const HELD: [string, string, Setup, "wheel" | "touch", Op[], readonly [number, number]][] = [
	["H1", "ctrl+wheel out from 93 percent", { from: 0.93 }, "wheel", OUT_FAST, MIDDLE],
	["H2", "ctrl+wheel out from 100 percent", { from: 1 }, "wheel", times(36, { r: 0.985 }), MIDDLE],
	["H3", "ctrl+wheel out from 107 percent through 100", { from: 1.07 }, "wheel", times(34, { r: 0.995 }), LEFT],
	["H4", "ctrl+wheel out from 93 percent, slowing to a stop", { from: 0.93 }, "wheel", [...OUT_FAST, ...STOP], MIDDLE],
	["H5", "ctrl+wheel out from 93 percent, very slowly", { from: 0.93 }, "wheel", times(120, { r: 0.9992 }), MIDDLE],
	["H6", "two fingers from 93 percent, slowing to a stop", { from: 0.93 }, "touch", [...OUT_FAST, ...STOP], MIDDLE],
	["H7", "two fingers from 100 percent", { from: 1 }, "touch", times(36, { r: 0.985 }), MIDDLE],
	["H8", "two fingers from 107 percent through 100", { from: 1.07 }, "touch", times(34, { r: 0.995 }), LEFT],
	["H9", "ctrl+wheel out from 150 percent till the sideways scroll runs out", { from: 1.5 }, "wheel", times(40, { r: 0.9925 }), LEFT],
	["H10", "ctrl+wheel in from 60 percent through 100, left of the middle", { from: 0.6 }, "wheel", times(50, { r: 1.015 }), [300, 200]],
	["H11", "two fingers in from 60 percent through 100 on a short note", { from: 0.6, text: SHORT, top: 0 }, "touch", times(50, { r: 1.015 }), [880, 380]],
	["H12", "two fingers closing from 93 percent while their middle moves", { from: 0.93 }, "touch", times(30, { r: 0.985, dx: 1.5, dy: 1 }), MIDDLE],
	["H13", "two fingers in from 60 percent through 100 on a short note, left of the middle", { from: 0.6, text: SHORT, top: 0 }, "touch", times(50, { r: 1.015 }), [355, 380]],
	["H14", "two fingers in from 60 percent through 100 on a long note", { from: 0.6 }, "touch", times(50, { r: 1.015 }), [880, 380]],
	["H15", "ctrl+wheel out from 93 percent near the pane's right side, slowing to a stop", { from: 0.93 }, "wheel", [...OUT_FAST, ...STOP], [1150, 200]],
	["H16", "two fingers out from 150 percent at the end of a long note", { from: 1.5, top: 100000 }, "touch", times(20, { r: 0.985 }), [617, 500]],
	["H17", "two fingers in from 60 percent to just past 100 on a short note", { from: 0.6, text: SHORT, top: 0 }, "touch", times(38, { r: 1.015 }), [880, 380]],
	["H18", "two fingers out from 50 percent far down a long typed note", { from: 0.5, text: FAR, down: 0.7 }, "touch", times(16, { r: 0.99 }), PAGE_MIDDLE],
	["H19", "ctrl+wheel out from 50 percent far down a long typed note", { from: 0.5, text: FAR, down: 0.7 }, "wheel", times(16, { r: 0.99 }), PAGE_MIDDLE],
];
for (const [id, name, setup, kind, ops, at] of HELD) it(`${id}: ${name}: the note point stays under the fingers on every frame, and the lift is a glide`, async () => {
	const page = await open(setup);
	try {
		if (setup.text === FAR) expect(await page.evaluate(() => (window as any).zc.pageEnd().room), "premise: no room under the text, for nobody wrote on it").toBe(0);
		const rows = await run(page, id, kind, ops, at), on = live(rows), j = jump(on);
		expect(Math.abs(Math.log(on.at(-1)!.k / setup.from)), "premise: it zoomed").toBeGreaterThan(0.05);
		expect(j.px, `the biggest jump in one frame: ${j.at}`).toBeLessThanOrEqual(PIXEL);
		const worst = on.reduce((a, r, n) => off(r) > a.d ? { d: off(r), n } : a, { d: 0, n: 0 });
		expect(worst.d, `the point off the fingers: ${say(on[worst.n]!, worst.n)}`).toBeLessThan(1.5);
		gliding(rows, id, id === "H16" || setup.text === FAR);
		if (rows.at(-1)!.k > 1) resting(rows, id);
	} finally { await page.context().close(); }
}, 180_000);

it("N1: mouse wheel notches out from 150 percent through 100: the page stops at its edge and never springs back", async () => {
	const page = await open({ from: 1.5 });
	try {
		const on = live(await run(page, "N1", "wheel", times(5, { r: Math.exp(-0.2) }), LEFT)), j = jump(on, false);
		expect(on.at(-1)!.k, "premise: through 100 percent").toBeLessThan(0.7);
		expect(j.px, `the biggest jump back: ${j.at}`).toBeLessThanOrEqual(PIXEL);
	} finally { await page.context().close(); }
}, 180_000);

const pulled = (r: Row, rest: Row) => r.page![0]! - rest.page![0]!;

it("D1: a two-finger drag at 60 percent stops one give past the page's edge, follows the fingers back, and goes home at the lift", async () => {
	const page = await open({ from: 0.6 });
	try {
		const rows = await run(page, "D1", "touch", [...ENGAGE, ...DRAG, ...times(12, { dx: -10 })], [417, 200]), on = live(rows), start = on[0]!, j = jump(on);
		expect(j.px, `the biggest jump in one frame: ${j.at}`).toBeLessThanOrEqual(PIXEL);
		const far = Math.max(...on.map(r => pulled(r, start)));
		expect(far, "the page stops one give past its edge").toBeLessThanOrEqual(GIVE + 1);
		const turn = on.length - 13;
		expect(pulled(on[turn]!, start) - pulled(on.at(-1)!, start), "120 px back moves the page back 120 px, from the frame the fingers turn").toBeCloseTo(120, 0);
		expect(Math.abs(pulled(rows.at(-1)!, start)), "the page is home at rest").toBeLessThanOrEqual(1);
		gliding(rows, "D1");
	} finally { await page.context().close(); }
}, 180_000);

const HOLD = times(12, {});
it("D2: a zoom out, then a drag at one spread: the page stops, and D3: the zoom goes on with no jump", async () => {
	const page = await open({ from: 0.93 });
	try {
		const rows = await run(page, "D3", "touch", [...OUT_FAST, ...HOLD, ...DRAG, ...times(12, { r: 0.985 })], [617, 200]), on = live(rows);
		const dragged = on[on.length - 13]!, zoomed = on[on.length - 13 - DRAG.length]!;
		expect(dragged.f[0]! - zoomed.f[0]!, "premise: the fingers went 300 px").toBeCloseTo(300, 0);
		const middle = (r: Row) => (r.page![0]! + r.page![2]!) / 2 - (r.pane[0]! + r.pane[2]!) / 2;
		expect(middle(dragged), "the page stops one give right of the middle it rests in").toBeLessThanOrEqual(GIVE + 1);
		const j = jump(on);
		expect(j.px, `the biggest jump in one frame: ${j.at}`).toBeLessThanOrEqual(PIXEL);
		gliding(rows, "D3");
	} finally { await page.context().close(); }
}, 180_000);

it("D4: a drag from the first frame, then a zoom out: no jump when the zoom starts", async () => {
	const page = await open({ from: 0.93 });
	try {
		const on = live(await run(page, "D4", "touch", [...ENGAGE, ...DRAG, ...times(20, { r: 0.985 })], [417, 200])), j = jump(on);
		expect(on.at(-1)!.k, "premise: it zoomed after the drag").toBeLessThan(0.75);
		expect(j.px, `the biggest jump in one frame: ${j.at}`).toBeLessThanOrEqual(PIXEL);
	} finally { await page.context().close(); }
}, 180_000);

it("D5: grabbed again mid-spring and dragged out again, eight times: never further than one give past the page's edge", async () => {
	const page = await open({ from: 0.6 });
	try {
		let rest: Row | null = null, far = 0;
		for (let i = 0; i < 8; i++) {
			const rows = await run(page, `D5-${i}`, "touch", [...ENGAGE, ...times(15, { dx: 12 })], [417, 200], 6), on = live(rows);
			rest ??= on[0]!;
			if (i) expect(pulled(on[0]!, rest), "premise: grabbed before the page was home").toBeGreaterThan(4);
			far = Math.max(far, ...rows.map(r => pulled(r, rest!)));
			expect(jump(on).px, `grab ${i + 1}: ${jump(on).at}`).toBeLessThanOrEqual(PIXEL);
		}
		expect(far, "the furthest the page went").toBeLessThanOrEqual(GIVE + 1);
	} finally { await page.context().close(); }
}, 180_000);

for (const kind of ["wheel", "touch"] as const) it(`D8: a pinch in through 100 left of the page, taken up again by ${kind} three frames into the glide home and zoomed out: the page stays where it was taken`, async () => {
	const page = await open({ from: 0.6 }), at = [100, 200] as const;
	try {
		const ops = [{ r: kind === "touch" ? 0.955 : 0.99 }, ...times(kind === "touch" ? 9 : 13, { r: 0.99 })];
		const [first, rows] = await page.evaluate(async ([k, inward, out, x, y]) => {
			const zn = (window as any).zn;
			return [await zn.run("touch", inward, x, y, 3), await zn.run(k, out, x, y, 60)];
		}, [kind, times(60, { r: 1.015 }), ops, PANE.x + at[0], PANE.y + at[1]] as const) as [Row[], Row[]];
		if (OUT) writeFileSync(`${OUT}/D8-${kind}.json`, JSON.stringify(rows));
		expect(first.at(-1)!.bounce, "premise: the glide home is on").toBe(true);
		const j = jump(live(rows)), start = rows[0]!;
		expect(start.page![0]! - start.pane[0]!, "premise: taken up further out than the gap and one give").toBeGreaterThan(64 + GIVE + 10);
		expect(rows.at(-1)!.k, "premise: the gap is whole").toBeGreaterThan(1.25);
		expect(j.px, `the biggest jump in one frame: ${j.at}`).toBeLessThanOrEqual(PIXEL);
		gliding(rows, `D8-${kind}`);
		resting(rows, `D8-${kind}`);
	} finally { await page.context().close(); }
}, 180_000);

it("D6: at 150 percent a drag right at the page's left edge stops at the gap and one give, then a zoom out through 100 has no jump", async () => {
	const page = await open({ from: 1.5, left: 0 });
	try {
		const on = live(await run(page, "D6", "touch", [...ENGAGE, ...DRAG, ...times(40, { r: 0.985 })], [417, 200])), stop = on[on.length - 41]!;
		expect(stop.page![0]! - stop.pane[0]!, "the page's left edge past the pane's").toBeCloseTo(64 + GIVE, 0);
		expect(on.at(-1)!.k, "premise: through 100 percent").toBeLessThan(0.95);
		const j = jump(on, false);
		expect(j.px, `the biggest jump in one frame: ${j.at}`).toBeLessThanOrEqual(PIXEL);
	} finally { await page.context().close(); }
}, 180_000);

it("D7: scrolled down at 93 percent, a drag down and back up inside the page goes with the fingers, and the lift leaves it there", async () => {
	const page = await open({ from: 0.93, top: 500 });
	try {
		const rows = await run(page, "D7", "touch", [...ENGAGE, ...times(20, { dy: 12 }), ...times(10, { dy: -12 })], [617, 200]), on = live(rows), worst = Math.max(...on.map(off));
		expect(worst, "the point off the fingers").toBeLessThan(1.5);
		const end = rows.at(-1)!;
		expect(Math.abs(end.p[1]! - end.f[1]!), "at rest the page is where the fingers left it").toBeLessThan(1.5);
	} finally { await page.context().close(); }
}, 180_000);
