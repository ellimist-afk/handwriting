import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "esbuild";
import { chromium, type Browser, type CDPSession, type Page } from "playwright";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";
import { decodePng, type Decoded } from "./pngInk";
import type { Note } from "./zoomWigglePage";

declare const process: { env: Record<string, string | undefined> };
const env = process.env;
const root = fileURLToPath(new URL("../../", import.meta.url));
const REGULAR = env.HW_WIGGLE_NOTE === "regular", MINIMAL = env.HW_WIGGLE_THEME === "minimal";

type Line = { n: number; top: number; height: number; left: number };
type Form = string;
type State = { repaints: number; live: boolean; k: number; form: "transform" | "zoom"; hint: string; lean: number; out: string; paper: string; line: string; host: string[]; pan: string; ink: string; scroll: number[];
	pane: { top: number; bottom: number; left: number; right: number }; lines: Line[]; read: number; wrapped: (number | null)[]; strokes: number };
type Row = { n: number; box: number; letters: number; ink: number; lettersMass: number; inkMass: number };
type Phase = "at 100" | "before" | "live" | "lift" | "after" | "bar";
type Shot = { phase: Phase; k: number; form: string; good: boolean; why: string; wrapped: (number | null)[]; stands: { scroll: number[]; pan: string; ink: string }; rows: Row[] };
type Gesture = { name: string; by: "pinch" | "wheel"; from: number; to: number; steps: number; note?: Note; regular?: boolean; narrow?: boolean } | { name: string; by: "bar"; stops: number[]; note?: Note; regular?: boolean; narrow?: boolean };
type Peak = { max: number; median: number; at: string };
type Run = { dsf: number; form: Form; gesture: string; canvas: boolean; glyph: number; shots: Shot[]; track: { y: number; pan: number }[]; live: number; read: number; forms: string[]; wrapped: string[]; last: number;
	letters: Peak; apart: Peak; box: Peak; still: { first: number; lift: number }; step: { letters: number; box: number }; leap: number; pan: number; first: { letters: number; box: number }; lift: { letters: number; box: number }; slide: { box: number; ink: number }; inkOff: number;
	strokes: number; blocks: number[]; focal: { cy: number; k: number } | null; errors: string[]; warnings: string[]; seconds: number };

const WHEEL_OUT: Gesture = { name: "wheel out, 100 to 36", by: "wheel", from: 1, to: 0.36, steps: 40 };
const PINCH_IN: Gesture = { name: "pinch in, 34 to 100", by: "pinch", from: 0.34, to: 1, steps: 40, note: "tall" };
const ACROSS: Gesture = { name: "pinch in, 80 to 130", by: "pinch", from: 0.8, to: 1.3, steps: 24 };
const ACROSS_NARROW: Gesture = { ...ACROSS, name: "pinch in, 80 to 130, letters 8 px wide", narrow: true };
const FAR_OUT: Gesture = { name: "wheel out, 40 to 20", by: "wheel", from: 0.4, to: 0.2, steps: 24 }, SHORT: Gesture = { name: "pinch out, 100 to 40, three lines", by: "pinch", from: 1, to: 0.4, steps: 24, note: "short" };
const TO_50: Gesture[] = ([["pinch", true], ["wheel", true], ["pinch", false], ["wheel", false]] as const).map(([by, regular]) =>
	({ name: `${by} out, 100 to 50, canvas ${regular ? "off" : "on"}`, by, from: 1, to: 0.5, steps: 40, note: "tall", regular }));
const GESTURES: Gesture[] = ([
	WHEEL_OUT,
	{ name: "wheel in, 36 to 100", by: "wheel", from: 0.36, to: 1, steps: 40 },
	{ name: "pinch out, 100 to 36", by: "pinch", from: 1, to: 0.36, steps: 40 },
	PINCH_IN,
	ACROSS,
	{ name: "bar, 100 to 36 and back", by: "bar", stops: [0.9, 0.8, 0.7, 0.6, 0.5, 0.4, 0.36, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1] },
	...TO_50,
	FAR_OUT, SHORT,
] as Gesture[]).filter(g => g.name.includes(env.HW_WIGGLE_GESTURES ?? ""));
const isRegular = (g: Gesture) => g.regular ?? REGULAR;

type End = { letters: readonly [number, number]; ink: readonly [number, number]; reach: readonly [number, number] };
const LEFT: End = { letters: [58, 114], ink: [140, 200], reach: [0, 208] }, RIGHT: End = { letters: [1392.4, 1448.4], ink: [1260, 1320], reach: [1250, 1460] };
const ROOM = 40;
const MIN_MASS = 3;

const bundles = new Map<Form, Promise<string>>();
const browsers = new Map<number, Promise<Browser>>(), record: Run[] = [];
const browserAt = (dsf: number): Promise<Browser> => {
	let b = browsers.get(dsf);
	if (!b) { b = chromium.launch({ headless: true, args: [`--force-device-scale-factor=${dsf}`, "--window-size=900,700"] }); browsers.set(dsf, b); }
	return b;
};
const bundleOf = (form: Form): Promise<string> => {
	let b = bundles.get(form);
	if (!b) {
		if (form !== "today" && form !== "rest" && !env.HW_WIGGLE_TREES) throw new Error("HW_WIGGLE_TREES names no folder");
		const from = form === "today" || form === "rest" ? root : resolve(root, env.HW_WIGGLE_TREES!, form) + "/";
		b = build({ entryPoints: [from + "test/render/zoomWigglePage.ts"], bundle: true, write: false, format: "iife", platform: "browser", logLevel: "error",
			alias: { obsidian: from + "test/render/iphoneObsidianStub.ts" } }).then(r => r.outputFiles[0]!.text);
		bundles.set(form, b);
	}
	return b;
};
beforeAll(async () => { await bundleOf(env.HW_WIGGLE_CELLS || "today"); }, 180_000);
afterAll(async () => {
	for (const b of browsers.values()) await (await b).close();
});

const PANE_CSS = `html,body{margin:0;width:100%;height:100%;overflow:hidden;background:#fff!important}body{display:flex}
	.wiggle-host{position:relative;display:flex;flex:1;min-width:0;min-height:0;height:480px;overflow:hidden;margin-left:300px}
	.wiggle-host .cm-editor{display:flex;flex:1;min-width:0;min-height:0;height:480px;background:#fff!important}
	.wiggle-host .cm-scroller{flex:1;min-height:0;overflow:auto}.wiggle-host .cm-content{padding:8px 0!important}.wiggle-host .cm-line{padding:0;color:#000!important}
	.markdown-source-view.mod-cm6{height:100%;display:flex;flex-direction:column}.markdown-source-view.mod-cm6 .cm-editor{flex:1 1;min-height:0}.wiggle-host.markdown-source-view{height:480px}
	.markdown-source-view.mod-cm6 .cm-sizer{display:flex;flex-direction:column;align-items:stretch;width:100%;min-height:100%}
	.markdown-source-view.mod-cm6 .cm-contentContainer{flex:1 1 auto;display:flex;align-items:stretch;overflow-x:visible}
	.markdown-source-view.mod-cm6 .cm-content{flex-basis:unset!important;width:0;min-height:unset}
	.markdown-rendered table{border-collapse:collapse;line-height:1.3}.markdown-rendered td{padding:4px 8px;border:1px solid #ccc;min-width:6ch;vertical-align:top;white-space:break-spaces}
	.cm-cursor,.cm-dropCursor{display:none!important}`;

async function open(dsf: number, form: Form, note: Note = "plain", browser?: Browser, regular = REGULAR, kept?: [string, string], ipad = env.HW_WIGGLE_IPAD === "1", lined = false, narrow = false) {
	const bundle = await bundleOf(form);
	const page = await (await (browser ?? await browserAt(dsf)).newContext({ viewport: null })).newPage();
	const errors: string[] = [], warnings: string[] = [];
	page.on("pageerror", e => errors.push(String(e.message).slice(0, 200)));
	page.on("console", m => { if (m.type() === "warning") warnings.push(m.text().slice(0, 120)); });
	await page.setContent('<!doctype html><body class="theme-light" style="margin:0"></body>');
	await page.addStyleTag({ content: css });
	if (MINIMAL) await page.addStyleTag({ content: REAL_OBSIDIAN_CSS + readFileSync(root + "test/render/fixtures/minimal-9.0.2-theme.css", "utf8") });
	await page.addStyleTag({ content: PANE_CSS });
	if (narrow) await page.evaluate(() => { (window as any).wiggleNarrow = true; });
	await page.addScriptTag({ content: bundle });
	if (ipad) await call(page, "ipad");
	if (lined) await page.evaluate(() => { document.body.classList.add("handwriting-paper-lines"); document.body.style.setProperty("--background-modifier-border", "#777777"); });
	if (note === "short") await page.addStyleTag({ content: ".handwriting-mobile-tools,.handwriting-note-viewport-controls{visibility:hidden!important}" });
	const mounted = await call<{ dpr: number; canvas: boolean; glyph: number; strokes: number; blocks: number[] }>(page, "mount", regular, note, kept);
	if (form === "rest") await call(page, "oneForm");
	if (env.HW_WIGGLE_SLOW) await (await page.context().newCDPSession(page)).send("Emulation.setCPUThrottlingRate", { rate: Number(env.HW_WIGGLE_SLOW) });
	return { page, errors, warnings, mounted };
}
const call = <T>(p: Page, m: string, ...a: unknown[]): Promise<T> => p.evaluate(([m, a]) => (window as any).wiggle[m](...a), [m, a] as const) as Promise<T>;

function clipFor(st: State, end: End) {
	const even = (v: number) => 2 * Math.floor(v / 2), s = st.k;
	const x = Math.max(0, even(Math.min(...st.lines.map(l => l.left)) + end.reach[0] * s - 4)), y = Math.max(0, even(Math.max(st.pane.top + 1, Math.min(...st.lines.map(l => l.top)) - ROOM)));
	const right = Math.min(st.pane.right, Math.max(...st.lines.map(l => l.left)) + end.reach[1] * s), bottom = Math.min(700, st.pane.bottom, Math.max(...st.lines.map(l => l.top + l.height)) + ROOM);
	return { x, y, width: even(right - x), height: even(bottom - y) };
}
function centroid(d: Decoded, x0: number, x1: number, y0: number, y1: number, weight: (r: number, g: number, b: number) => number) {
	let mass = 0, moment = 0;
	const xa = Math.max(0, Math.floor(x0)), xb = Math.min(d.width, Math.ceil(x1)), ya = Math.max(0, Math.floor(y0)), yb = Math.min(d.height, Math.ceil(y1));
	for (let y = ya; y < yb; y++) for (let x = xa; x < xb; x++) {
		const i = (y * d.width + x) * d.channels, w = weight(d.px[i] ?? 255, d.px[i + 1] ?? 255, d.px[i + 2] ?? 255);
		if (w > 0) { mass += w; moment += w * (y + 0.5); }
	}
	return { y: mass > 0 ? moment / mass : NaN, mass: mass / 255 };
}
const darkness = (r: number, g: number, b: number) => (b - Math.max(r, g) >= 30 ? 0 : 255 - (r + g + b) / 3);
const blueness = (r: number, g: number, b: number) => Math.max(0, b - Math.max(r, g));

function strokesIn(d: Decoded, x0: number, x1: number) {
	const rows = Array.from({ length: d.height }, (_, y) => centroid(d, x0, x1, y, y + 1, blueness).mass), full = Math.max(...rows), bands: { from: number; to: number }[] = [];
	if (!(full > 0)) return [];
	rows.forEach((m, y) => { if (m < full / 4) return; const last = bands.at(-1); if (last && last.to === y) last.to = y + 1; else bands.push({ from: y, to: y + 1 }); });
	return bands.map((b, i) => centroid(d, x0, x1, Math.max(b.from - 3, i ? Math.ceil((bands[i - 1]!.to + b.from) / 2) : 0), Math.min(b.to + 3, i + 1 < bands.length ? Math.floor((b.to + bands[i + 1]!.from) / 2) : d.height), blueness));
}

async function shoot(page: Page, dsf: number, phase: Phase, st: State, held: boolean, end = LEFT): Promise<Shot> {
	const clip = clipFor(st, end), d = decodePng(await page.screenshot({ clip }));
	const after = held ? await call<State>(page, "hold") : st;
	const x = (l: Line, v: number) => (l.left - clip.x + v * st.k) * dsf, one = st.lines[0], strokes = one ? strokesIn(d, x(one, end.ink[0]), x(one, end.ink[1])) : [];
	const rows = st.lines.map((l, i): Row => {
		const letters = centroid(d, x(l, end.letters[0]), x(l, end.letters[1]), (l.top - clip.y) * dsf, (l.top + l.height - clip.y) * dsf, darkness), ink = strokes[i] ?? { y: NaN, mass: 0 };
		return { n: l.n, box: l.top + l.height / 2, letters: clip.y + letters.y / dsf, ink: clip.y + ink.y / dsf, lettersMass: letters.mass, inkMass: ink.mass };
	});
	const why = [
		JSON.stringify(st) === JSON.stringify(after) ? "" : "the frame changed under the screenshot",
		Math.abs(d.width / clip.width - dsf) < 1e-6 ? "" : `the picture is not in device px (${d.width} for ${clip.width})`,
		st.lines.length === st.read ? "" : `${st.lines.length} of ${st.read} lines drawn`,
		strokes.length === st.read ? "" : `${strokes.length} of ${st.read} strokes seen`,
		st.lines.every(l => l.top >= st.pane.top && l.top + l.height <= st.pane.bottom) ? "" : "a line is cut by the pane",
		rows.every(r => r.lettersMass >= MIN_MASS && r.inkMass >= MIN_MASS) ? "" : "a window without letters or ink",
	].filter(Boolean).join("; ");
	return { phase, k: st.k, form: st.form, good: !why, why, wrapped: st.wrapped, stands: { scroll: st.scroll, pan: st.pan, ink: st.ink }, rows };
}

const most = (v: number[]) => (v.length ? Math.max(...v) : NaN);
const middle = (v: number[]) => [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)] ?? NaN;
const r3 = (v: number) => Math.round(v * 1000) / 1000;
function own(shot: Shot, base: Shot, what: "letters" | "box"): Map<number, number> {
	const out = new Map<number, number>();
	for (const r of shot.rows) { const b = base.rows.find(x => x.n === r.n); if (b) out.set(r.n, r[what] - r.ink - (b[what] - b.ink) * shot.k); }
	return out;
}
function hop(a: Shot | undefined, b: Shot | undefined, base: Shot, what: "letters" | "box"): { n: number; px: number }[] {
	if (!a?.good || !b?.good) return [];
	const was = own(a, base, what);
	return [...own(b, base, what)].flatMap(([n, v]) => { const w = was.get(n); return w === undefined ? [] : [{ n, px: Math.abs(v - w) }]; });
}
function still(live: Shot | undefined, rest: Shot | undefined, base: Shot): number {
	if (!live?.good || !rest?.good) return NaN;
	const at = own(rest, base, "box");
	return r3(most([...own(live, base, "letters")].map(([n, v]) => Math.abs(v - (at.get(n) ?? NaN)))));
}
function peak(pairs: (readonly [Shot, Shot])[], base: Shot, what: "letters" | "box" | "apart"): Peak {
	const all = pairs.flatMap(([a, b]) => (what === "apart" ? apart(a, b, base) : hop(a, b, base, what)).map(h => ({ ...h, k: b.k }))), top = [...all].sort((x, y) => y.px - x.px)[0];
	return { max: r3(top?.px ?? NaN), median: r3(middle(all.map(h => h.px))), at: top ? `line ${top.n} at ${top.k.toFixed(3)}` : "nothing read" };
}
function apart(a: Shot, b: Shot, base: Shot): { n: number; px: number }[] {
	const off = (s: Shot) => { const v = s.rows.map(r => ({ n: r.n, y: r.letters - s.k * (base.rows.find(b => b.n === r.n)?.letters ?? NaN) })), all = v.reduce((t, r) => t + r.y, 0); return new Map(v.map(r => [r.n, r.y - (all - r.y) / (v.length - 1)])); };
	if (!a.good || !b.good) return [];
	const was = off(a);
	return [...off(b)].map(([n, y]) => ({ n, px: Math.abs(y - (was.get(n) ?? NaN)) }));
}
function inkOff(shot: Shot): number {
	const xs = shot.rows.map(r => r.n), ys = shot.rows.map(r => r.ink), mx = xs.reduce((a, b) => a + b, 0) / xs.length, my = ys.reduce((a, b) => a + b, 0) / ys.length;
	const slope = xs.reduce((s, x, i) => s + (x - mx) * (ys[i]! - my), 0) / xs.reduce((s, x) => s + (x - mx) ** 2, 0);
	return most(ys.map((y, i) => Math.abs(y - my - slope * (xs[i]! - mx))));
}

async function run(dsf: number, form: Form, g: Gesture): Promise<Run> {
	const started = Date.now(), { page, errors, warnings, mounted } = await open(dsf, form, g.note, undefined, isRegular(g), undefined, undefined, undefined, g.narrow);
	try {
		const shots: Shot[] = [await shoot(page, dsf, "at 100", await call<State>(page, "rest"), false)];
		let focal: { cy: number; k: number } | null = null, track: { y: number; pan: number }[] = [];
		if (g.by === "bar") for (const to of g.stops) shots.push(await shoot(page, dsf, "bar", await call<State>(page, "bar", to), false));
		else {
			if (g.from !== 1) await call(page, "bar", g.from);
			shots.push(await shoot(page, dsf, "before", await call<State>(page, "rest"), false));
			const b = await call<State & { cy: number }>(page, "begin", g.by, g.to, g.steps);
			focal = { cy: b.cy, k: b.k };
			for (let i = 1; i <= g.steps; i++) {
				const st = await call<State>(page, "step", i);
				if (!st.live) continue;
				shots.push(await shoot(page, dsf, "live", st, true));
				if (env.HW_WIGGLE_PICS && g === WHEEL_OUT && Math.abs(st.k - 0.6) < 0.007) await page.screenshot({ path: `${env.HW_WIGGLE_PICS}/live-60-scale-${dsf}-${form}.png`, clip: { x: 300, y: 140, width: 320, height: 200 } });
			}
			shots.push(await shoot(page, dsf, "lift", await call<State>(page, "lift"), false));
			shots.push(await shoot(page, dsf, "after", await call<State>(page, "rest"), false));
			track = await call(page, "followed");
		}
		const base = shots[0]!, live = shots.filter(s => s.phase === "live"), before = shots.find(s => s.phase === "before"), after = shots.find(s => s.phase === "after");
		const moving = g.by === "bar" ? shots : live;
		const pairs = moving.slice(1).map((s, i) => [moving[i]!, s] as const);
		const jump = (a: Shot | undefined, b: Shot | undefined) => ({ letters: r3(most(hop(a, b, base, "letters").map(h => h.px))), box: r3(most(hop(a, b, base, "box").map(h => h.px))) });
		const step = (what: "letters" | "box") => { const at = (s: Shot | undefined) => (s?.good ? s.rows.find(r => r.n === 200)?.[what] ?? NaN : NaN); return r3(Math.abs(at(after) - at(live.at(-1)))); };
		const drift = (what: "box" | "ink") => {
			const from = before?.rows.find(r => r.n === 200)?.[what];
			if (!focal || from === undefined) return NaN;
			return r3(most([...live, ...(after ? [after] : [])].filter(s => s.good).map(s => Math.abs((s.rows.find(r => r.n === 200)?.[what] ?? NaN) - (focal!.cy + (from - focal!.cy) * s.k / focal!.k)))));
		};
		const out: Run = { dsf, form, gesture: g.name, canvas: mounted.canvas, glyph: r3(mounted.glyph), shots, track, live: live.length, read: moving.filter(s => s.good).length, forms: [...new Set(moving.map(s => s.form))], last: moving.at(-1)?.k ?? NaN,
			wrapped: [0, 1].map(i => [...new Set(shots.map(s => s.wrapped[i]).filter(v => v !== null && v !== undefined))].join("/")),
			letters: peak(pairs, base, "letters"), apart: peak(pairs, base, "apart"), still: { first: still(live[0], before, base), lift: still(live.at(-1), after, base) }, step: { letters: step("letters"), box: step("box") }, leap: r3(most(track.map(t => Math.abs(t.y - (live.at(-1)?.rows.find(r => r.n === 200)?.box ?? NaN))))), pan: r3(track.at(-1)?.pan ?? NaN), box: peak(pairs, base, "box"), first: jump(before, live[0]), lift: jump(live.at(-1), after),
			slide: { box: drift("box"), ink: drift("ink") }, inkOff: r3(most(moving.filter(s => s.good).map(inkOff))),
			strokes: mounted.strokes, blocks: mounted.blocks, focal, errors, warnings, seconds: (Date.now() - started) / 1000 };
		record.push(out);
		if (env.HW_WIGGLE_OUT) { mkdirSync(resolve(env.HW_WIGGLE_OUT, ".."), { recursive: true }); writeFileSync(env.HW_WIGGLE_OUT, JSON.stringify(record)); }
		const { shots: _all, track: _track, ...line } = out;
		// eslint-disable-next-line no-console
		console.log("WIGGLE " + JSON.stringify(line));
		return out;
	} finally { await page.context().close(); }
}
function premises(r: Run, g: Gesture) {
	expect(r.errors).toEqual([]);
	expect(r.strokes, "a stroke on each of the lines that are read").toBe(g.note === "short" ? 3 : 7);
	expect(r.canvas, "Infinite canvas").toBe(!isRegular(g));
	expect(r.blocks.map(h => h > 100), "a table and a picture above the held line").toEqual(g.note === "tall" ? [true, true] : [false, false]);
	const of = g.by === "bar" ? g.stops.length + 1 : r.live;
	if (g.by !== "bar") expect(r.live, "live frames").toBeGreaterThanOrEqual(g.steps * 0.75);
	expect(r.shots[0]?.why, "100 percent read").toBe("");
	expect(r.read, `frames read of ${of}: ${[...new Set(r.shots.map(s => s.why).filter(Boolean))].join(" | ")}`).toBeGreaterThanOrEqual(of * 0.8);
	if (g.by !== "bar" && !isRegular(g)) expect(Math.abs(r.last - g.to), "the zoom got there").toBeLessThanOrEqual(0.02);
}
const once = new Map<string, Promise<Run>>();
const shared = (dsf: number, form: Form, g: Gesture) => { const key = `${dsf} ${form} ${g.name}`; let r = once.get(key); if (!r) { r = run(dsf, form, g); once.set(key, r); } return r; };

const list = (v: string | undefined, or: string) => (v || or).split(",").map(s => s.trim()).filter(Boolean);
for (const dsf of list(env.HW_WIGGLE_SCALES, "1,1.5,2").map(Number)) for (const form of list(env.HW_WIGGLE_FORMS, "today")) for (const g of GESTURES)
	it.runIf(env.HW_ZOOM_WIGGLE === "1")(`MATRIX scale ${dsf}, ${form}: ${g.name}`, async () => {
		const r = await run(dsf, form, g);
		premises(r, g);
	}, 120_000);

async function contact(dsf: number, form: Form, by: "wheel" | "pinch" | "none", from: number, to: number, drift = 0, wait = 0, note: Note = "plain", regular = REGULAR) {
	const { page, errors } = await open(dsf, form, note, undefined, regular);
	try {
		const cdp = await page.context().newCDPSession(page);
		if (from !== 1) await call(page, "bar", from);
		await call(page, "watchPen");
		const at = await call<{ live: boolean; k: number; at: number[]; x: number; y: number; strokes: number }>(page, "run", by, to, 16, drift, regular ? 200 : null);
		if (wait) await call(page, "up", wait);
		const send = (type: string, x: number, buttons: number) => cdp.send("Input.dispatchMouseEvent", { type, x, y: at.y, button: "left", buttons, clickCount: 1, pointerType: "pen", force: buttons ? 0.5 : 0 } as any);
		await send("mousePressed", at.x, 1);
		for (let i = 1; i <= 6; i++) await send("mouseMoved", at.x + i * 6, 1);
		await send("mouseReleased", at.x + 36, 0);
		return { ...(await call<any>(page, "penSaid", at.strokes)), k: at.k, frameMs: middle(at.at.slice(1).map((t, i) => t - at.at[i]!)), errors };
	} finally { await page.context().close(); }
}
async function aimedAt(form: Form, by: "wheel" | "pinch", regular: boolean, aim: number | [number, number]) {
	const { page, errors } = await open(1, form, "between", undefined, regular), plant = env.HW_WIGGLE_PLANT === "half" ? 0.5 : 0;
	try {
		await page.addStyleTag({ content: ".handwriting-mobile-tools{display:none!important}" });
		const cdp = await page.context().newCDPSession(page);
		const write = async (at: { x: number; y: number }) => {
			const send = (type: string, x: number, buttons: number) => cdp.send("Input.dispatchMouseEvent", { type, x, y: at.y, button: "left", buttons, clickCount: 1, pointerType: "pen", force: buttons ? 0.5 : 0 } as any);
			await send("mousePressed", at.x, 1);
			for (let i = 1; i <= 6; i++) await send("mouseMoved", at.x + i * 6, 1);
			await send("mouseReleased", at.x + 36, 0);
		};
		const nib = await call<{ x: number; y: number }>(page, "run", by, 0.55, 16, 0, aim);
		await write({ x: nib.x, y: nib.y + plant });
		if (by === "pinch") await call(page, "up", 1);
		await call(page, "rest");
		const at = await call<{ x: number; y: number }>(page, "aimAt", aim);
		await write({ x: at.x + 60, y: at.y });
		await call(page, "rest");
		const clip = { x: Math.round(at.x) + 6, y: Math.round(at.y) - 10, width: 84, height: 20 }, d = decodePng(await page.screenshot({ clip }));
		const r = await call<{ aims: { live: boolean; form: string; k: number; off: number }[]; strokes: number; file: number }>(page, "aimed");
		const off = (i: 0 | 1) => { const ink = centroid(d, 60 * i, 60 * i + 24, 0, d.height, blueness); return ink.mass < MIN_MASS ? NaN : clip.y + ink.y - at.y - r.aims[i]!.off * r.aims[1]!.k; }, floor = off(1);
		const out = { form, by, regular, aim, contact: r.aims[0]!, strokes: r.strokes, file: r3(r.file), screen: r3(off(0) + plant * r.aims[1]!.k / r.aims[0]!.k - floor), floor: r3(floor), errors };
		// eslint-disable-next-line no-console
		console.log("AIMED " + JSON.stringify(out));
		return out;
	} finally { await page.context().close(); }
}
async function quietThenPen(form: Form, by: "touchpad" | "click" | "clicks" | "bar", from: number, to: number, regular: boolean, wait: number, narrow = false) {
	const { page, errors, mounted } = await open(1, form, "far", undefined, regular, undefined, undefined, undefined, narrow), pages = [page];
	const inkUnder = async (p: Page, x: number, y: number) => {
		const clip = { x: Math.round(x) + 6, y: Math.max(0, Math.round(y) - 60), width: 24, height: 120 }, d = decodePng(await p.screenshot({ clip })), ink = centroid(d, 0, d.width, 0, d.height, blueness);
		return ink.mass < MIN_MASS ? NaN : clip.y + ink.y - y;
	};
	const lastInk = async (p: Page, y: number, k: number) => {
		const clip = { x: 300, y: Math.max(0, Math.round(y) - 60), width: 600, height: 120 }, d = decodePng(await p.screenshot({ clip })), strong = (r: number, g: number, b: number) => (blueness(r, g, b) >= 160 ? blueness(r, g, b) : 0), inked = (x: number) => centroid(d, x, x + 1, 0, d.height, strong).mass >= 0.5;
		const before = (to: number) => { while (to > 0 && !inked(to - 1)) to--; let from = to; while (from > 0 && inked(from - 1)) from--; return { from, to }; };
		const pen = before(d.width), own = before(pen.from), wide = pen.to - pen.from, ink = centroid(d, pen.from + 6, pen.from + 30, 0, d.height, strong);
		return wide > 40 + 13 * k || ink.mass < MIN_MASS ? { y: NaN, gap: NaN, wide: NaN } : { y: clip.y + ink.y - y, gap: own.to > 0 ? pen.from - own.to : NaN, wide };
	};
	type Place = { x: number; y: number; k: number };
	try {
		const cdp = await page.context().newCDPSession(page);
		const write = async (x: number, y: number) => {
			const send = (type: string, dx: number, buttons: number) => cdp.send("Input.dispatchMouseEvent", { type, x: x + dx, y, button: "left", buttons, clickCount: 1, pointerType: "pen", force: buttons ? 0.5 : 0 } as any);
			await send("mousePressed", 0, 1);
			for (let i = 1; i <= 6; i++) await send("mouseMoved", i * 6, 1);
			await send("mouseReleased", 36, 0);
		};
		if (from !== 1) await call(page, "bar", from);
		const at = await call<{ x: number; y: number }>(page, "quiet", by, to, wait);
		await write(at.x, at.y);
		const now = await call<Place>(page, "line"), once = await lastInk(page, now.y, now.k);
		await call(page, "rest");
		const step = await call<{ most: number; frames: number }>(page, "moved"), rest = await call<Place>(page, "line"), screen = await inkUnder(page, rest.x + at.x - now.x, rest.y), still = await lastInk(page, rest.y, rest.k);
		const again = await call<{ x: number; y: number }>(page, "aimAt", 200);
		await write(again.x + 60, again.y);
		await call(page, "rest");
		const r = await call<{ aims: { live: boolean; k: number; off: number; after: number }[]; strokes: number; file: number }>(page, "aimed"), c = r.aims[0]!;
		const anew = await open(1, form, "far", undefined, regular, await call<[string, string]>(page, "kept"), undefined, undefined, narrow);
		pages.push(anew.page);
		const l = await call<Place>(anew.page, "line"), opened = await inkUnder(anew.page, l.x + 300 * l.k, l.y);
		const out = { form, by, from, to, regular, wait, glyph: r3(mounted.glyph), after: r3(c.after), live: c.live, k: r3(c.k), strokes: [r.strokes, anew.mounted.strokes], once: r3(once.y - c.off * c.k), aside: once.gap - still.gap, longer: once.wide - still.wide, screen: r3(screen - c.off * c.k),
			file: r3(r.file), opened: r3(opened - c.off * l.k), moved: r3(step.most), frames: step.frames, errors: [...errors, ...anew.errors] };
		// eslint-disable-next-line no-console
		console.log("QUIET " + JSON.stringify(out));
		return out;
	} finally { for (const p of pages) await p.context().close(); }
}
async function quietAlone(form: Form, by: "touchpad" | "click" | "clicks" | "bar", from: number, to: number, regular: boolean, narrow = false) {
	const { page, errors } = await open(1, form, "far", undefined, regular, undefined, undefined, undefined, narrow);
	try {
		if (from !== 1) await call(page, "bar", from);
		await call(page, "quiet", by, to, null);
		await call(page, "rest");
		const out = { form, by, from, to, regular, alone: r3((await call<{ most: number }>(page, "moved")).most), errors };
		// eslint-disable-next-line no-console
		console.log("QUIET " + JSON.stringify(out));
		return out;
	} finally { await page.context().close(); }
}
type Seven = { off: number[]; pane: boolean[] };
async function pastTheEnd(form: Form, back: "pinch" | "bar") {
	const { page, errors } = await open(1, form, "end", undefined, true), pages = [page], on: (number | [number, number])[] = [200, [0, 7]];
	try {
		await page.addStyleTag({ content: ".handwriting-mobile-tools{display:none!important}" });
		const cdp = await page.context().newCDPSession(page), was = await call<number[]>(page, "offLines"), far = (v: number[]) => r3(most(v.filter(x => !Number.isNaN(x)).map(x => Math.abs(x - was[0]!))));
		const before = await shoot(page, 1, "at 100", await call<State>(page, "state"), false), went = await call<{ k: number; ends: number[]; tops: number[] }>(page, "pastEnd", back);
		const rest = await call<Seven>(page, "seven"), slow = await call<Seven[]>(page, "slowlyUp", env.HW_WIGGLE_PLANT), after = await shoot(page, 1, "after", await call<State>(page, "state"), false);
		const box = own(before, before, "box"), boxes = [...own(after, before, "box")].map(([n, v]) => v - box.get(n)! + was[0]!), screen = far(boxes), read = (v: number[]) => v.filter(x => !Number.isNaN(x)).length;
		const got = (s: Seven) => s.off.map((v, i) => s.pane[i]! && !Number.isNaN(v)), many = (v: boolean[]) => v.filter(Boolean).length, unread = (s: Seven) => many(s.pane) - many(got(s));
		for (const aim of on) {
			const at = await call<{ x: number; y: number }>(page, "aimAt", aim), send = (type: string, dx: number, buttons: number) => cdp.send("Input.dispatchMouseEvent", { type, x: at.x + dx, y: at.y, button: "left", buttons, clickCount: 1, pointerType: "pen", force: buttons ? 0.5 : 0 } as any);
			await send("mousePressed", 0, 1); for (let i = 1; i <= 6; i++) await send("mouseMoved", i * 6, 1); await send("mouseReleased", 36, 0);
			await call(page, "rest");
		}
		const strokes = (await call<State>(page, "rest")).strokes, once = await call<number[]>(page, "offLines", on);
		for (const to of [0.6, 1]) { await call(page, "run", "pinch", to, 24); await call(page, "up", 60); }
		const next = await call<number[]>(page, "offLines", on), anew = await open(1, form, "end", undefined, true, await call<[string, string]>(page, "kept"));
		pages.push(anew.page);
		const opened = await call<number[]>(anew.page, "offLines", on);
		const out = { form, back, was: was.map(r3), k: r3(went.k), ends: went.ends.map(r3), tops: went.tops.map(r3), good: [before.why, after.why], strokes: [strokes, anew.mounted.strokes], read: { was: read(was), last: many(got(slow.at(-1)!)), screen: read(boxes), once: read(once.slice(7)), next: read(next), opened: read(opened) },
			drawn: read(rest.off), unread: { rest: unread(rest), slow: slow.reduce((n, s) => n + unread(s), 0) }, had: Array.from({ length: 8 }, (_, n) => slow.filter(s => many(got(s)) === n).length), each: was.map((_, i) => slow.slice(0, -1).filter(s => got(s)[i]).length),
			rest: read(rest.off) ? far(rest.off) : 0, slow: far(slow.flatMap(s => s.off)), frames: slow.length, screen,
			once: far(once.slice(7)), next: far(next.slice(7)), opened: far(opened.slice(7)), old: [far(next.slice(0, 7)), far(opened.slice(0, 7))], errors: [...errors, ...anew.errors] };
		// eslint-disable-next-line no-console
		console.log("END " + JSON.stringify(out));
		return out;
	} finally { for (const p of pages) await p.context().close(); }
}
async function memory(all: CDPSession): Promise<Record<string, unknown>> {
	const events: any[] = [], take = (e: any) => events.push(...e.value);
	all.on("Tracing.dataCollected", take);
	const done = new Promise<void>(r => all.once("Tracing.tracingComplete", () => r()));
	await all.send("Tracing.start", { transferMode: "ReportEvents", traceConfig: { includedCategories: ["disabled-by-default-memory-infra"], memoryDumpConfig: { triggers: [] } } } as any);
	await all.send("Tracing.requestMemoryDump", { levelOfDetail: "detailed" } as any);
	await all.send("Tracing.end");
	await done;
	all.off("Tracing.dataCollected", take);
	let tiles = 0, canvas = 0, own = 0;
	const names = new Map<string, number>();
	for (const e of events) {
		const d = e.args?.dumps;
		if (!d) continue;
		if (d.process_totals?.private_footprint_bytes) own += parseInt(d.process_totals.private_footprint_bytes, 16);
		for (const [name, v] of Object.entries<any>(d.allocators ?? {})) {
			const size = parseInt(v.attrs?.size?.value ?? "0", 16);
			if (!(size > 0)) continue;
			if (/^cc\/tile_memory\/provider_\w+\/resource_\w+$/.test(name)) tiles += size;
			else if (/^canvas\//.test(name)) canvas += size;
			const top = name.split("/").slice(0, 2).join("/");
			names.set(top, Math.max(names.get(top) ?? 0, size));
		}
	}
	const mb = (v: number) => Math.round(v / 1e5) / 10;
	return { tilesMB: mb(tiles), canvasMB: mb(canvas), ownMB: mb(own), names: [...names].filter(([, v]) => v > 4e6).map(([n, v]) => `${n} ${mb(v)}`) };
}

const COST = list(env.HW_WIGGLE_COST, "none"), costs: Record<string, unknown>[] = [];
function keep(row: Record<string, unknown>) {
	costs.push(row);
	if (env.HW_WIGGLE_COST_OUT) writeFileSync(env.HW_WIGGLE_COST_OUT, JSON.stringify(costs));
	// eslint-disable-next-line no-console
	console.log("COST " + JSON.stringify(row));
}
async function alone(dsf: number, form: Form, ...flags: string[]) {
	const browser = await chromium.launch({ headless: true, args: [`--force-device-scale-factor=${dsf}`, "--window-size=1500,1000", ...flags] });
	const arm = await open(dsf, form, "long", browser);
	await arm.page.addStyleTag({ content: ".wiggle-host,.wiggle-host .cm-editor,.wiggle-host.markdown-source-view{height:960px!important}.wiggle-host{margin-left:40px!important}" });
	await arm.page.waitForTimeout(500);
	return { ...arm, browser };
}
for (const dsf of list(env.HW_WIGGLE_SCALES, "1").map(Number)) {
	const FORMS = list(env.HW_WIGGLE_FORMS, "today");
	for (const [name, by, from, to, drift, wait] of [["on a live wheel zoom", "wheel", 1, 0.5, 0, 0], ["on a live pinch", "pinch", 1, 0.5, 0, 0], ["on the glide after a lift", "pinch", 1, 0.6, 260, 2], ["on the ease back from past the cap", "pinch", 5, 6.8, 0, 2]] as const)
		it.runIf(COST.includes("pen"))(`COST pen, scale ${dsf}: ${name}`, async () => {
			const rows = new Map<Form, any[]>(FORMS.map(f => [f, []]));
			for (let n = 0; n < 5; n++) for (const form of FORMS) rows.get(form)!.push(await contact(dsf, form, by, from, to, drift, wait));
			for (const [form, all] of rows) {
				const seen = all.filter(r => r.first);
				keep({ part: "pen", dsf, form, name, seen: seen.length, live: all.filter(r => r.live).length, glide: all.filter(r => r.glide).length, saved: all.map(r => r.saved), off: seen.map(r => [r3(r.off?.x ?? NaN), r3(r.off?.y ?? NaN)]),
					inDown: r3(middle(seen.map(r => r.done - r.down))), toDraw: r3(middle(seen.map(r => r.first.at - r.down))), draws: [...new Set(seen.map(r => r.first.call))], toTail: r3(middle(all.filter(r => r.tail).map(r => r.tail - r.down))), eachDraw: seen.map(r => r3(r.first.at - r.down)), frames: seen.map(r => r.first.frame - r.frame), toShown: middle(seen.filter(r => r.entry).map(r => r.entry.shown - r.entry.start)),
					forms: [...new Set(all.map(r => `${r.form} ${r.hint} > ${r.formAfter} ${r.hintAfter}`))], errors: all.flatMap(r => r.errors) });
				expect(all.flatMap(r => r.errors)).toEqual([]);
				expect(seen.length, `${form}: contacts that drew`).toBeGreaterThanOrEqual(4);
			}
		}, 300_000);

	for (const by of ["none", "wheel", "pinch"] as const) for (const note of ["plain", "long"] as const) for (const regular of [false, true])
		it.runIf(COST.includes("first"))(`COST first ink, scale ${dsf}: ${by === "none" ? "no zoom" : by}, ${note === "long" ? "long" : "short"} note, canvas ${regular ? "off" : "on"}`, async () => {
			const rows = new Map<Form, any[]>(FORMS.map(f => [f, []]));
			for (let n = 0; n < Number(env.HW_WIGGLE_CONTACTS ?? 9); n++) for (const form of n % 2 ? [...FORMS].reverse() : FORMS) rows.get(form)!.push(await contact(dsf, form, by, 1, 0.5, 0, 0, note, regular));
			const read = FORMS.map(form => {
				const each = rows.get(form)!.map(r => ({ toDraw: r3((r.first?.at ?? NaN) - r.down), into: r3(r.into), frames: r.first ? r.first.frame - r.frame : NaN, on: r.first?.call ?? "", toTail: r3((r.tail ?? NaN) - r.down), inDown: r3(r.done - r.down), shown: r.entry ? r3(r.entry.shown - r.entry.start) : null, live: r.live, form: r.form, saved: r.saved, frameMs: r3(r.frameMs) }));
				const row = { part: "first", dsf, form, by, note, regular, toDraw: middle(each.map(e => e.toDraw)), latest: most(each.map(e => e.toDraw)), frameMs: middle(each.map(e => e.frameMs)), each, errors: rows.get(form)!.flatMap(r => r.errors) };
				keep(row);
				return row;
			}), other = read.at(-1)!;
			for (const r of read) {
				expect(r.errors).toEqual([]);
				expect(r.each.map(e => [e.live, e.saved, e.toDraw >= 0]), `premise, ${r.form}: every pen landed on a live zoom, or on none in the control, was kept and was seen drawing`).toEqual(r.each.map(() => [by !== "none", 1, true]));
			}
			for (const r of read.slice(0, -1)) expect.soft(r.toDraw - other.toDraw, `${r.form}: the middle first ink after ${other.form}'s, ms`).toBeLessThanOrEqual(2);
		}, 300_000);

	for (const form of FORMS) it.runIf(COST.includes("memory"))(`COST memory, scale ${dsf}, ${form}`, async () => {
		const { browser, page, errors } = await alone(dsf, form);
		try {
			const cdp = await page.context().newCDPSession(page), all = await browser.newBrowserCDPSession();
			let layers: any[] = [];
			cdp.on("LayerTree.layerTreeDidChange", (e: any) => { if (e.layers) layers = e.layers; });
			await cdp.send("DOM.enable"); await cdp.send("LayerTree.enable");
			const at = async (what: string) => {
				await page.waitForTimeout(500);
				const st = await call<State>(page, "state"), dump = await memory(all), drawn = layers.filter(l => l.drawsContent);
				keep({ part: "memory", dsf, form, what, k: r3(st.k), stands: `${st.form} ${st.hint}`, ...dump, layers: drawn.length, biggest: [...drawn].sort((a, b) => b.width * b.height - a.width * a.height).slice(0, 5).map(l => `${Math.round(l.width)}x${Math.round(l.height)}`) });
			};
			await at("at 100");
			await call(page, "begin", "wheel", 0.15, 34);
			for (let i = 1; i <= 34; i++) { await call(page, "step", i); if ([16, 26, 30, 34].includes(i)) await at("live"); }
			await call(page, "lift");
			await at("rest");
			expect(errors).toEqual([]);
		} finally { await browser.close(); }
	}, 240_000);

	for (const form of FORMS) for (const arm of ["plain", "lined", "fit"] as const) it.runIf(COST.includes("layers"))(`COST layers, scale ${dsf}, ${form}: ${arm}`, async () => {
		const { page, errors } = await open(dsf, form, "between", undefined, REGULAR, undefined, false, arm === "lined");
		try {
			const cdp = await page.context().newCDPSession(page);
			let layers: any[] = [];
			cdp.on("LayerTree.layerTreeDidChange", (e: any) => { if (e.layers) layers = e.layers; });
			await cdp.send("DOM.enable"); await cdp.send("LayerTree.enable");
			if (arm === "fit") await call(page, "stand", 0.3);
			await call(page, "begin", "pinch", 0.25, 1);
			const st = [await call<State>(page, "to", 0.4), await call<State>(page, "to", 0.25)][1]!;
			await page.waitForTimeout(300);
			const names = await Promise.all(layers.filter(l => l.drawsContent).map(async l => {
				const node = l.backendNodeId ? (await cdp.send("DOM.describeNode", { backendNodeId: l.backendNodeId })).node : null, at = node?.attributes ?? [], i = at.indexOf("class");
				return `${node ? node.nodeName.toLowerCase() : "none"}${i < 0 ? "" : "." + at[i + 1]!.split(" ").join(".")} ${Math.round(l.width)}x${Math.round(l.height)}`;
			}));
			keep({ part: "layers", dsf, form, arm, k: r3(st.k), stands: `${st.form} ${st.hint} ${st.lean}`, names });
			expect(errors).toEqual([]);
		} finally { await page.context().close(); }
	}, 120_000);

	it.runIf(COST.includes("pace"))(`COST pace, scale ${dsf}`, async () => {
		const rows = new Map<string, { frame: number[]; layout: number[]; style: number[]; script: number[]; task: number[] }>();
		for (let n = 0; n < 3; n++) for (const form of FORMS) {
			const { browser, page, errors } = await alone(dsf, form, "--disable-frame-rate-limit", "--disable-gpu-vsync");
			try {
				const cdp = await page.context().newCDPSession(page);
				await cdp.send("Performance.enable");
				const metrics = async () => new Map((await cdp.send("Performance.getMetrics")).metrics.map(m => [m.name, m.value]));
				for (const [name, from, to] of [["out, 100 to 36", 1, 0.36], ["in, 36 to 100", 0.36, 1], ["about 50", 0.55, 0.45], ["about 25", 0.28, 0.22], ["about 10", 0.12, 0.1]] as const) for (const by of ["wheel", "pinch"] as const) {
					await call(page, "bar", from).catch(() => null);
					await call(page, "rest");
					const was = await metrics(), r = await call<{ at: number[]; k: number; form: string }>(page, "run", by, to, 40), now = await metrics();
					const key = `${form}: ${by} ${name}`, row = rows.get(key) ?? { frame: [], layout: [], style: [], script: [], task: [] }, ms = (m: string) => ((now.get(m) ?? NaN) - (was.get(m) ?? NaN)) * 1000 / 40;
					row.frame.push(...r.at.slice(1).map((t, i) => t - r.at[i]!)); row.layout.push(ms("LayoutDuration")); row.style.push(ms("RecalcStyleDuration")); row.script.push(ms("ScriptDuration")); row.task.push(ms("TaskDuration"));
					rows.set(key, row);
					await call(page, "up", 40);
				}
				expect(errors).toEqual([]);
			} finally { await browser.close(); }
		}
		for (const [arm, r] of [...rows].sort()) {
			const f = [...r.frame].sort((a, b) => a - b);
			keep({ part: "pace", dsf, arm, frames: f.length, middle: r3(middle(f)), p95: r3(f[Math.floor(f.length * 0.95)] ?? NaN), worst: r3(f.at(-1) ?? NaN), task: r3(middle(r.task)), layout: r3(middle(r.layout)), style: r3(middle(r.style)), script: r3(middle(r.script)) });
		}
	}, 600_000);
}

const LIMIT = 0.5, CELLS: Form = env.HW_WIGGLE_CELLS || "today";
const OFTEN = 5;
function often(r: Run, what: "letters" | "apart"): number {
	const live = r.shots.filter(s => s.phase === "live"), px = live.slice(1).flatMap((s, i) => (what === "apart" ? apart(live[i]!, s, r.shots[0]!) : hop(live[i], s, r.shots[0]!, "letters")).map(h => h.px * r.dsf));
	return r3(100 * px.filter(v => v > 0.5).length / px.length);
}
async function calm(g: Gesture): Promise<Run> {
	const r = await shared(1, CELLS, g), rest = await shared(1, "rest", g), [now, was] = [r, rest].map(v => ({ apart: often(v, "apart"), ink: often(v, "letters") })) as [{ apart: number; ink: number }, { apart: number; ink: number }];
	premises(r, g);
	premises(rest, g);
	// eslint-disable-next-line no-console
	console.log("OFTEN " + JSON.stringify({ gesture: g.name, now, was, apart: [r.apart, rest.apart], letters: [r.letters, rest.letters], first: [r.first.letters, rest.first.letters], lift: [r.lift.letters, rest.lift.letters] }));
	expect.soft(now.apart, "in 100 of the lines' steps, those over half a px against the other lines").toBeLessThanOrEqual(OFTEN);
	expect.soft(now.apart, `the same against a fifth of the ${was.apart} in the form of rest`).toBeLessThanOrEqual(was.apart / 5);
	expect.soft(r.apart.max, `the most a line moved against the others, ${r.apart.at}`).toBeLessThanOrEqual(1);
	expect.soft(now.ink, `in 100 of the lines' steps, those over half a px against the ink, ${was.ink} in the form of rest`).toBeLessThanOrEqual(was.ink);
	expect.soft(r.letters.max, `the most a line hopped against its ink, ${r.letters.at}, ${rest.letters.max} in the form of rest`).toBeLessThanOrEqual(rest.letters.max);
	if (g === FAR_OUT) expect.soft(r.still.first, `the first live frame against the line at rest, ${rest.still.first} in the form of rest`).toBeLessThanOrEqual(LIMIT);
	else expect.soft(r.first.letters, `the first live frame, ${rest.first.letters} in the form of rest`).toBeLessThanOrEqual(1);
	return r;
}
describe("a typed line while the note zooms, at screen scale 1", () => {
	it("reads a line that was moved down by one px, and nothing else", async () => {
		const { page, errors } = await open(1, CELLS);
		try {
			const still = await shoot(page, 1, "at 100", await call<State>(page, "rest"), false), moved = await shoot(page, 1, "at 100", await call<State>(page, "plant", 1), false);
			expect(errors).toEqual([]);
			expect([still.why, moved.why]).toEqual(["", ""]);
			for (const what of ["box", "letters"] as const) for (const { n, px } of hop(still, moved, still, what)) expect(Math.abs(px - (n === 200 ? 1 : 0)), `line ${n}, ${what}: ${r3(px)}`).toBeLessThanOrEqual(0.15);
		} finally { await page.context().close(); }
	}, 120_000);

	it("letters do not hop against their ink, wheel out from 100 to 36", async () => {
		const r = await calm(WHEEL_OUT);
		expect(r.inkOff, "the ink is one picture: the reader's floor").toBeLessThanOrEqual(0.6);
	}, 120_000);

	for (const g of [FAR_OUT, SHORT]) it(`letters do not hop against their ink, ${g.name}`, async () => { await calm(g); }, 120_000);

	it("on lines 1,450 px wide the words at both ends stay on their ink while the note zooms out, and the lift moves neither", async () => {
		const browser = await chromium.launch({ headless: true, args: ["--force-device-scale-factor=1", "--window-size=2000,700"] });
		try {
			const read = async (form: Form) => {
				const { page, errors, mounted } = await open(1, form, "wide", browser, false), ends = [LEFT, RIGHT];
				const both = async (phase: Phase, st: State, held: boolean) => { const out: Shot[] = []; for (const end of ends) out.push(await shoot(page, 1, phase, st, held, end)); return out; };
				const base = await both("at 100", await call<State>(page, "rest"), false), live: Shot[][] = [];
				await call(page, "begin", "wheel", 0.36, 24);
				for (let i = 1; i <= 24; i++) { const st = await call<State>(page, "step", i); if (st.live) live.push(await both("live", st, true)); }
				if (env.HW_WIGGLE_PICS) { mkdirSync(env.HW_WIGGLE_PICS, { recursive: true }); await page.screenshot({ path: `${env.HW_WIGGLE_PICS}/wide-36-${form}.png` }); }
				await call(page, "lift");
				const after = await both("after", await call<State>(page, "rest"), false);
				expect([errors, mounted.strokes]).toEqual([[], 14]);
				const seen = ends.map((_, e) => live.map(s => s[e]!)), off = (s: Shot, e: number) => own(s, base[e]!, "letters");
				const px = ["left", "right"].map((name, e) => {
					const good = seen[e]!.filter(s => s.good), last = seen[e]!.at(-1)!;
					// eslint-disable-next-line no-console
					if (env.HW_WIGGLE_PICS) console.log("WIDE READ " + JSON.stringify({ form, name, base: base[e]!.why, after: after[e]!.why, live: seen[e]!.map(s => [r3(s.k), s.why]) }));
					expect.soft([base[e]!.why, after[e]!.why, last.why], `premise, ${form}, ${name}`).toEqual(["", "", ""]);
					expect.soft(good.length, `premise, ${form}, ${name}: frames read, ${[...new Set(seen[e]!.map(s => s.why))].join(" | ")}`).toBeGreaterThanOrEqual(18);
					return { off: r3(most(good.flatMap(s => [...off(s, e).values()].map(Math.abs)))), rest: r3(most([...off(after[e]!, e).values()].map(Math.abs))), hop: peak(seen[e]!.slice(1).map((s, i) => [seen[e]![i]!, s] as const), base[e]!, "letters"),
						first: r3(most(hop(base[e], seen[e]![0], base[e]!, "letters").map(h => h.px))), lift: r3(most(hop(last, after[e], base[e]!, "letters").map(h => h.px))) };
				});
				const tilt = r3(middle(live.flatMap(([l, r]) => (l!.good && r!.good ? [...off(r!, 1)].map(([n, v]) => v - off(l!, 0).get(n)!) : []))));
				await page.context().close();
				return { left: px[0]!, right: px[1]!, tilt };
			};
			const now = await read(CELLS), was = await read("rest");
			// eslint-disable-next-line no-console
			console.log("WIDE " + JSON.stringify({ now, was }));
			for (const name of ["left", "right"] as const) for (const [what, most] of [["off", 1.5], ["first", 1.5], ["lift", 2]] as const) expect.soft(now[name][what], `${name}, ${what}, device px, ${was[name][what]} in the form of rest`).toBeLessThanOrEqual(most);
			for (const name of ["left", "right"] as const) expect.soft(now[name].hop.max, `${name}: the most a word hopped in a frame, ${now[name].hop.at}, ${was[name].hop.max} in the form of rest`).toBeLessThanOrEqual(1);
			expect.soft(now.tilt, `tilt: how far down the right words stand off the left ones, ${was.tilt} in the form of rest`).toBeLessThanOrEqual(1.2);
		} finally { await browser.close(); }
	}, 240_000);

	it("the held line stays under the fingers and its letters do not hop, pinch in from 34 to 100", async () => {
		const r = await calm(PINCH_IN);
		expect.soft(r.slide.box, "the held line, px from the fingers' point").toBeLessThanOrEqual(LIMIT);
		expect.soft(r.slide.ink, "the held line's ink, px from the fingers' point").toBeLessThanOrEqual(1.1);
		expect.soft(r.letters.max, `the most a line hopped in a frame, ${r.letters.at}`).toBeLessThanOrEqual(1.25);
	}, 120_000);

	it("a zoom that passes 100 percent keeps one form from its first frame to its last", async () => {
		const r = await shared(1, CELLS, ACROSS);
		premises(r, ACROSS);
		expect(r.forms).toHaveLength(1);
	}, 120_000);

	it("the lift moves no line, and none against its ink", async () => {
		for (const [g, ink, line] of [[WHEEL_OUT, LIMIT, LIMIT], [PINCH_IN, 0.72, LIMIT], [ACROSS, 0.9, 0.9], [ACROSS_NARROW, 0.9, 0.9]] as const) {
			const r = await shared(1, CELLS, g);
			premises(r, g);
			if (g === ACROSS_NARROW) expect([r.glyph, r.wrapped[0]], "premise: the width of a letter, and the rows of the paragraph above the line").toEqual([8, "5"]);
			expect.soft(g === WHEEL_OUT ? r.still.lift : r.lift.letters, `${g.name}, against the ink`).toBeLessThanOrEqual((g === ACROSS || g === ACROSS_NARROW) && r.glyph < 8.2 ? 1.4 : ink);
			expect.soft(r.step.box, `${g.name}, the held line at rest`).toBeLessThanOrEqual(line);
			expect.soft(r.leap, `${g.name}, the held line on any frame after the lift`).toBeLessThanOrEqual(line);
			expect.soft(Math.abs(r.pan), `${g.name}, the pan at rest`).toBeLessThan(1);
		}
	}, 240_000);

	it("the lift of a zoom that ends at 50 percent moves the held line on no frame and leaves no pan, Infinite canvas off and on", async () => {
		for (const g of TO_50) {
			const r = await shared(1, CELLS, g);
			premises(r, g);
			expect.soft(r.leap, `${g.name}, the held line on any frame after the lift`).toBeLessThanOrEqual(LIMIT);
			expect.soft(r.step.box, `${g.name}, the held line at rest`).toBeLessThanOrEqual(LIMIT);
			expect.soft(Math.abs(r.pan), `${g.name}, the pan at rest: what the whole px of the scroll leave, under one px`).toBeLessThan(1);
		}
	}, 240_000);

	it("ten slow clicks of a mouse wheel do not change the form, and a quick run of them does", async () => {
		const { page, errors } = await open(1, CELLS);
		try {
			const run = (quick: boolean) => call<{ seen: string[]; zoomed: number; rests: boolean }>(page, "clicks", 10, quick), slow = await run(false);
			expect([slow.zoomed, slow.rests], "premise: every slow click zoomed the note, and it rests").toEqual([10, true]);
			expect(slow.seen, "ten slow clicks").toEqual(["zoom"]);
			const quick = await run(true);
			expect([quick.zoomed, quick.rests], "premise: every click of the quick run zoomed the note, and it rests").toEqual([10, true]);
			expect(quick.seen, "a quick run, from rest to rest").toEqual(["zoom", "transform", "zoom"]);
			expect(errors).toEqual([]);
		} finally { await page.context().close(); }
	}, 120_000);

	it("a pen that lands on a live zoom finds the form of rest and its stroke is kept", async () => {
		for (const by of ["wheel", "pinch"] as const) {
			const r = await contact(1, CELLS, by, 1, 0.5);
			expect(r.errors).toEqual([]);
			expect([r.live, r.form], `premise, ${by}: the pen landed on a live zoom`).toEqual([true, "transform"]);
			expect([r.formAfter, r.saved], by).toEqual(["zoom", 1]);
		}
	}, 120_000);

	it("a pen that lands on a live zoom writes on the line it was aimed at, between two tables, beyond them and on their last rows, Infinite canvas off and on", async () => {
		for (const by of ["wheel", "pinch"] as const) for (const regular of [true, false]) for (const aim of [195, 200, 205, [0, 7], [1, 7]] as (number | [number, number])[]) {
			const r = await aimedAt(CELLS, by, regular, aim), arm = `${by}, canvas ${regular ? "off" : "on"}, ${typeof aim === "number" ? `line ${aim}` : `row ${aim[1]} of table ${aim[0]}`}`;
			expect(r.errors).toEqual([]);
			expect.soft([r.contact.live, r.contact.form, r.strokes], `premise, ${arm}: the pen landed on a live zoom, and both its strokes were kept`).toEqual([true, "transform", 9]);
			expect.soft(Math.abs(r.file), `${arm}: the stroke off its line in the file, px`).toBeLessThanOrEqual(0.3);
			expect.soft(Math.abs(r.floor), `${arm}: a stroke written at rest off its line on screen, px`).toBeLessThanOrEqual(!regular && (aim === 205 || (typeof aim !== "number" && aim[0] === 1)) ? 0.6 : 0.55);
			expect.soft(Math.abs(r.screen), `${arm}: the stroke off its line on screen against the one written at rest, px`).toBeLessThanOrEqual(0.3);
		}
	}, 360_000);

	for (const [name, by, from, to, narrow] of [["a touchpad's zoom out", "touchpad", 1, 0.6, false], ["a touchpad's zoom in", "touchpad", 0.5, 0.9, false], ["one click of a mouse wheel", "click", 1, 0, false],
		["one click of a mouse wheel, letters 8 px wide,", "click", 1, 0, true], ["three clicks of a mouse wheel", "clicks", 1, 0, false], ["a step of the zoom bar", "bar", 1, 0.6, false]] as const)
		it(`a pen 0, 50, 100 and 200 ms after ${name} writes on its line and the page does not move, Infinite canvas off and on`, async () => {
			for (const regular of [true, false]) {
				const own = await quietAlone(CELLS, by, from, to, regular, narrow);
				expect(own.errors).toEqual([]);
				expect.soft(own.alone, `canvas ${regular ? "off" : "on"}: the line's own step with no pen, px`).toBeLessThanOrEqual(by === "click" ? 1.6 : 1);
			}
			for (const regular of [true, false]) for (const wait of [0, 50, 100, 200]) {
				const r = await quietThenPen(CELLS, by, from, to, regular, wait, narrow), arm = `canvas ${regular ? "off" : "on"}, ${wait} ms`;
				expect(r.errors).toEqual([]);
				expect.soft(r.strokes, `premise, ${arm}: both strokes kept, and in the note opened anew`).toEqual([9, 9]);
				expect.soft(Math.abs(r.k - from), `premise, ${arm}: the zoom ran`).toBeGreaterThan(0.1);
				if (wait < 200 && by !== "bar") expect.soft(r.live, `premise, ${arm}: the pen ends the zoom`).toBe(true);
				const click = by === "click" && r.live;
				for (const what of ["once", "screen", "file", "opened"] as const) expect.soft(Math.abs(r[what]), `${arm}: the stroke off its line, ${what}, px`).toBeLessThanOrEqual(!click ? 1 : what === "once" || what === "screen" ? 2.2 : 2);
				expect.soft(Math.abs(r.aside), `${arm}: the stroke to the side of where it stands at rest, once, px`).toBeLessThanOrEqual(2);
				expect.soft(Math.abs(r.longer), `${arm}: the stroke longer or shorter than at rest, once, px`).toBeLessThanOrEqual(2);
				expect.soft(r.moved, `${arm}: the line moved under the pen, px`).toBeLessThanOrEqual(!click ? 1 : r.glyph < 8.2 ? 2.1 : 1.6);
			}
		}, 360_000);

	for (const [name, back] of [["two fingers", "pinch"], ["the zoom bar", "bar"]] as const)
		it(`past the end of a note a zoom to 60 percent and straight back with ${name} leaves the ink on its lines, and a stroke written then on its own`, async () => {
			const r = await pastTheEnd(CELLS, back);
			expect(r.errors).toEqual([]);
			expect(r.good, "premise: the lines and their ink were read on screen").toEqual(["", ""]);
			expect(r.k, "premise: back at 100 percent").toBe(1);
			expect(Math.max(...r.ends), "premise: the text stands over the pane at both rests").toBeLessThan(0);
			expect(Math.abs(r.tops[1]! - r.tops[0]!), "premise: the editor puts line 200 elsewhere at the two rests, note px").toBeGreaterThan(2);
			expect(r.strokes, "premise: both strokes were kept").toEqual([9, 9]);
			expect(r.unread, "premise: no line stands in the pane without a reading of its stroke, in no frame of the slow scroll either").toEqual({ rest: 0, slow: 0 });
			expect(Math.min(...r.each), `premise: each line was read in the pane in a frame before the last; frames with 0 to 7 lines: ${r.had.join(", ")}`).toBeGreaterThan(0);
			expect(r.read, "premise: no stroke is missing from a reading, `last`: in the last frame of the slow scroll").toEqual({ was: 7, last: 7, screen: 7, once: 2, next: 9, opened: 9 });
			for (const what of ["rest", "slow", "screen"] as const) expect.soft(r[what], `the old ink off its lines, ${what}, px`).toBeLessThanOrEqual(0.3);
			for (const what of ["once", "next", "opened"] as const) expect.soft(r[what], `a new stroke off its line or row, ${what}, px`).toBeLessThanOrEqual(0.3);
			expect.soft(most(r.old), "the old ink after the next zoom and in the note opened anew, px").toBeLessThanOrEqual(0.3);
		}, 240_000);

	it("at rest the editor stands in the same form after a pinch as after a step of the bar", async () => {
		const host = async (how: "pinch" | "bar") => {
			const { page, errors } = await open(1, CELLS);
			try {
				if (how === "bar") await call(page, "bar", 0.5);
				else { await call(page, "begin", "pinch", 0.5, 20); for (let i = 1; i <= 20; i++) await call(page, "step", i); await call(page, "lift"); }
				const st = await call<State>(page, "rest");
				expect(errors).toEqual([]);
				return { k: st.k, form: st.form, hint: st.hint, lean: st.lean, host: st.host };
			} finally { await page.context().close(); }
		};
		const bar = await host("bar");
		expect(bar.form, "premise: the zoom form at rest").toBe("zoom");
		expect(await host("pinch")).toEqual(bar);
	}, 120_000);

	it("the browser puts a note together from no more pictures in a running zoom than in the same zoom in the form of rest", async () => {
		const seen: Record<string, number[]> = { rest: [], live: [] };
		for (const how of ["rest", "live"] as const) {
			const { page, errors } = await open(1, CELLS, "plain", undefined, REGULAR, undefined, how === "rest");
			try {
				await page.addStyleTag({ content: ".wiggle-host .cm-line{visibility:hidden!important}" });
				await call(page, "begin", "pinch", 0.5, 1);
				expect((await call<State>(page, "to", 0.6)).form, `premise, ${how}`).toBe(how === "rest" ? "zoom" : "transform");
				const cdp = await page.context().browser()!.newBrowserCDPSession(), done = new Promise<void>(r => cdp.once("Tracing.tracingComplete", () => r()));
				const count = (v: any) => Object.entries(v.args ?? {}).find(([name]) => /^render_surface_list.size\(\)$/.test(name))?.[1];
				cdp.on("Tracing.dataCollected", e => { for (const v of e.value as any[]) if (String(v.name).endsWith("CalculateRenderPasses") && count(v) !== undefined) seen[how]!.push(Number(count(v))); });
				await cdp.send("Tracing.start", { transferMode: "ReportEvents", traceConfig: { includedCategories: ["cc", "benchmark", "viz"], excludedCategories: ["*"] } } as any);
				for (const k of [0.55, 0.5, 0.3, 0.2]) await call(page, "to", k);
				await cdp.send("Tracing.end"); await done; await cdp.detach();
				expect(errors).toEqual([]);
			} finally { await page.context().close(); }
		}
		// eslint-disable-next-line no-console
		console.log("WIGGLE PICTURES " + JSON.stringify(seen));
		expect([seen.rest!.length > 0, seen.live!.length > 0], "premise: the browser counted").toEqual([true, true]);
		expect(most(seen.live!)).toBeLessThanOrEqual(most(seen.rest!));
	}, 120_000);

	it("nothing a zoom writes for its own time is left after a lift under or over 100 percent, a second quick zoom, a zoom broken off, another note or a closed pane in the middle of it", async () => {
		const LIVE = { out: "translate(0.001px, 0px)", hint: "", lean: 0.00065, paper: "auto", line: "1.016" }, NONE = { out: "", hint: "", lean: 0, paper: "none", line: "" }, of = (s: { out: string; hint: string; lean: number; paper: string; line: string }) => ({ out: s.out, hint: s.hint, lean: s.lean, paper: s.paper, line: s.line });
		for (const how of ["lift", "corner", "above", "twice", "cancel", "file", "state", "close"] as const) {
			const { page, errors } = await open(1, CELLS, "plain", undefined, REGULAR, undefined, undefined, true);
			try {
				if (how === "corner") await call(page, "top");
				await call(page, "begin", "pinch", 0.5, 1, how === "corner");
				expect.soft(of(await call<State>(page, "to", 0.7)), `${how}: while the zoom runs`).toEqual(LIVE);
				if (how === "lift" || how === "corner") {
					expect.soft(of(await call<State>(page, "to", 1.2)), "over 100 percent, where the paper is one picture again").toEqual({ ...NONE, paper: "transform", line: "1.200" });
					expect.soft(of(await call<State>(page, "to", 0.5)), "under it again").toEqual(LIVE);
				}
				if (how === "twice") {
					await call(page, "up", 1); await call(page, "begin", "pinch", 0.3, 1);
					expect.soft(of(await call<State>(page, "to", 0.4)), "the second zoom").toEqual(LIVE);
				}
				if (how === "above") await call(page, "to", 1.4);
				if (how === "lift" || how === "corner" || how === "above" || how === "twice") {
					expect.soft((await call<State>(page, "lift")).paper, `${how}: the paper three frames after it`).not.toBe("auto");
					const s = await call<State>(page, "rest");
					expect.soft([of(s), s.form], how).toEqual([NONE, how === "above" ? "transform" : "zoom"]);
					if (how === "corner") expect.soft(s.pan, "what stands on the text at the note's top left corner").toBe("");
				} else if (how === "cancel") expect.soft(of(await call<State>(page, "cancel")), how).toEqual(NONE);
				else expect.soft(await call(page, "leave", how), how).toEqual({ ...NONE, scaled: false });
				expect.soft(errors, how).toEqual([]);
			} finally { await page.context().close(); }
		}
	}, 240_000);

	it("on an iPad a zoom keeps the form of rest below 100 percent, out and back in and at the lift", async () => {
		const { page, errors } = await open(1, CELLS, "plain", undefined, REGULAR, undefined, true);
		try {
			await call(page, "begin", "pinch", 0.5, 1);
			const seen: unknown[] = [];
			for (const k of [0.5, 0.25, 0.1, 1.4, 2, 0.5]) { const s = await call<State>(page, "to", k); seen.push([r3(s.k), s.live, s.form, s.hint, s.lean, s.out]); }
			expect(errors).toEqual([]);
			expect(seen).toEqual([[0.5, true, "zoom", "", 0, ""], [0.25, true, "zoom", "", 0, ""], [0.1, true, "zoom", "", 0, ""], [1.4, true, "transform", "", 0, ""], [2, true, "transform", "", 0, ""], [0.5, true, "zoom", "", 0, ""]]);
			await call(page, "lift");
			expect((await call<State>(page, "rest")).form).toBe("zoom");
		} finally { await page.context().close(); }
	}, 120_000);

	it("a zoom that is broken off leaves the form of rest", async () => {
		const { page, errors } = await open(1, CELLS);
		try {
			await call(page, "begin", "pinch", 0.5, 20);
			let live = false;
			for (let i = 1; i <= 10; i++) live = (await call<State>(page, "step", i)).live;
			expect(live, "premise: the zoom ran").toBe(true);
			const st = await call<State>(page, "cancel");
			expect(errors).toEqual([]);
			expect(st.live).toBe(false);
			expect([st.form, st.hint, st.lean]).toEqual(["zoom", "", 0]);
		} finally { await page.context().close(); }
	}, 120_000);
});
