// New ink at 800 percent, finest pen, black on white: a straight 80 device px pen stroke at pressure 0.06 over 300 ms, read on the last frame, after the lift and after a reload.
import { afterAll, beforeAll, expect, it } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Browser, type CDPSession, type Page } from "playwright";
import css from "../../styles.css?raw";
import { decodePng, type Decoded } from "./pngInk";

declare const process: { env: Record<string, string | undefined> };

const EVIDENCE = process.env.HW_NEWINK_EVIDENCE;
const DPR = 2;
const WIN = { w: 1440, h: 912 };
const PANE = { left: 40, top: 40, w: 1360, h: 832 };
const ZOOM = 8;
const FINE = 0.3;
const LOOK = { ink: "#000000", paper: "#ffffff" };
const REACH = 16;
const START_PX = 21;
const SNAP_DWELL_MS = 350;
const WITHIN = 0.5;
// The same stroke without the mark, read on the base build after the lift and after a reload, device px.
const OLDER = { start: 7.75, middle: 3.25 };

const PAGE = `
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { Platform } from "obsidian";
import { inkOverlayExtension } from "../../src/inline/InkOverlay";
import { inlineInk, overlayForPath, setScrollExpansionEnabled } from "../../src/inline/InkOverlayRegistry";
import { setInlineTool, setInkSizeMult } from "../../src/inline/InkOverlayToolState";
import { setInkColorHex } from "../../src/ink/InkColor";
import { setPenInk } from "../../src/inline/PenInk";
import { setPrediction } from "../../src/inline/StrokePrediction";
import { setPressureSensitivity, setLegacyInkPressure } from "../../src/ink/PenStyle";
import { setInkShaping } from "../../src/ink/InkShape";
import { setInkThemeAdaptation, setInkReadableOnScreen } from "../../src/ink/InkTheme";
import { parsePage, serializePage } from "../../src/model/PageData";
import { surfaceExtents } from "../../src/inline/SurfaceExtent";
import { installObsidianDom } from "./obsidianDom";
import { editorInfoField } from "./iphoneObsidianStub";

Object.assign(Platform, { isMobile: false, isDesktop: true, isIosApp: false, isDesktopApp: true, isMobileApp: false, isPhone: false, isWin: true });
installObsidianDom();
const frame = () => new Promise(r => requestAnimationFrame(() => r()));
const frames = async n => { for (let i = 0; i < n; i++) await frame(); };
const PATH = "probe/new-ink.md", PAGE_ID = "5b8e2f1a-7c3d-4e9b-a061-d2f4c8e1b307";
let rig = null, saves = 0, lastSaved = null, seen = { down: 0, moves: 0, trusted: 0, pen: 0, pressures: [] };

function client(o, w) {
	const rt = o.router, rect = rt.rectEl.getBoundingClientRect(), scale = rt.scaleProvider(), pan = rt.originPan?.();
	const px = pan && Number.isFinite(pan.x) ? pan.x : 0, py = pan && Number.isFinite(pan.y) ? pan.y : 0;
	const s = o.camera.worldToScreen(w.x, w.y);
	return { x: rect.left + s.x * scale + px, y: rect.top + s.y * scale + py };
}

window.probe = {
	async mount(o) {
		setPenInk(true); setScrollExpansionEnabled(true); setPrediction(true); setPressureSensitivity(true);
		setLegacyInkPressure(true); setInkShaping(true); setInkThemeAdaptation(false); setInkReadableOnScreen(false);
		setInlineTool("pen"); setInkColorHex("pen", o.hex); setInkSizeMult("pen", o.mult);
		saves = 0; lastSaved = o.sidecar ?? null;
		const ids = new Map([[PATH, PAGE_ID]]);
		inlineInk.attachHost({ readPageId: p => ids.get(p) ?? null, claimId: async (p, id) => ({ pageId: ids.get(p) ?? id }),
			loadSidecar: async () => (lastSaved === null ? null : parsePage(lastSaved, PAGE_ID)),
			scheduleSidecar: (id, page) => { saves++; lastSaved = serializePage(page); },
			scheduleSidecarNow: async (id, page) => { saves++; lastSaved = serializePage(page); }, notify: () => {} });
		surfaceExtents.grow(PATH, { x: 4000, y: 4000 });
		const pane = document.body.appendChild(document.createElement("div"));
		pane.className = "markdown-source-view mod-cm6";
		pane.style.cssText = "position:absolute;left:" + o.pane.left + "px;top:" + o.pane.top + "px;width:" + o.pane.w + "px;height:" + o.pane.h +
			"px;overflow:hidden;background:" + o.paper;
		const view = new EditorView({ parent: pane, state: EditorState.create({ doc: "notes", extensions: [EditorView.lineWrapping,
			editorInfoField.init(() => ({ app: { commands: { executeCommandById: () => false } }, file: { path: PATH }, editor: {} })),
			inkOverlayExtension(),
			EditorView.theme({ "&": { width: o.pane.w + "px", height: o.pane.h + "px", backgroundColor: o.paper, color: "#777777" },
				".cm-content": { fontFamily: "monospace", fontSize: "16px", lineHeight: "24px" } })] }) });
		const sizer = document.createElement("div"); sizer.className = "cm-sizer";
		const container = document.createElement("div"); container.className = "cm-contentContainer";
		view.contentDOM.parentElement.insertBefore(sizer, view.contentDOM); sizer.appendChild(container); container.appendChild(view.contentDOM);
		let overlay = overlayForPath(PATH);
		for (let i = 0; i < 60 && !overlay; i++) { await frame(); overlay = overlayForPath(PATH); }
		if (!overlay) throw new Error("no overlay for " + PATH);
		rig = { pane, view, overlay };
		for (let i = 0; i < 120 && o.sidecar && inlineInk.strokes(PATH).length === 0; i++) await frame();
		await frames(12);
		for (const t of ["pointerdown", "pointermove", "pointerrawupdate"]) pane.addEventListener(t, e => {
			if (t === "pointerdown") seen.down++; else seen.moves++;
			if (e.isTrusted) seen.trusted++;
			if (e.pointerType === "pen") seen.pen++;
			if (seen.pressures.length < 8000) seen.pressures.push(+e.pressure.toFixed(4));
		}, { capture: true });
		const want = overlay.getNoteViewportState().zoom * o.zoom;
		for (let tries = 0; tries < 6 && Math.abs(overlay.getNoteViewportState().zoom - want) > 1e-9; tries++) {
			overlay.zoomNoteBy(want / overlay.getNoteViewportState().zoom);
			await frames(8);
		}
		await frames(8);
		return this.info();
	},
	async frames(n) { await frames(n); return this.info(); },
	info() {
		const o = rig.overlay, st = o.getNoteViewportState(), a = client(o, { x: 0, y: 0 }), b = client(o, { x: 1, y: 0 });
		return { dpr: devicePixelRatio, zoom: st.zoom, canvas: o.canvasModeOn(), cssPerWorld: Math.hypot(b.x - a.x, b.y - a.y),
			strokes: inlineInk.strokes(PATH).length, saves, platformWin: Platform.isWin === true && Platform.isDesktop === true };
	},
	live(p) {
		const o = rig.overlay, s = o.activeStyle, w = o.activeWet;
		return { live: !!o.builder, styled: !!s, contactHw: s && w ? w.contactHalfWidth(s, p) : null };
	},
	seen() { const s = seen; seen = { down: 0, moves: 0, trusted: 0, pen: 0, pressures: [] }; return s; },
	stored() {
		const o = rig.overlay;
		return { sidecar: lastSaved, strokes: inlineInk.strokes(PATH).map(s => ({ gen: s.gen ?? null, widthMode: s.widthMode ?? null,
			n: s.points.length, pts: s.points.map(q => ({ ...client(o, q), p: q.pressure })) })) };
	},
	unmark(text) {
		const { data, recovered } = parsePage(text, PAGE_ID);
		if (recovered) throw new Error("the saved page did not parse");
		for (const s of data.strokes) delete s.gen;
		return serializePage(data);
	},
};
`;

type P = { x: number; y: number };
type Sample = P & { t: number; p: number; tx: number; ty: number };
type Info = { dpr: number; zoom: number; canvas: boolean; cssPerWorld: number; strokes: number; saves: number; platformWin: boolean };
type Live = { live: boolean; styled: boolean; contactHw: number | null };
type Stored = { sidecar: string | null; strokes: { gen: number | null; widthMode: string | null; n: number; pts: (P & { p: number })[] }[] };
type Seen = { down: number; moves: number; trusted: number; pen: number; pressures: number[] };

let browser: Browser, script: string;

beforeAll(async () => {
	const b = await build({ stdin: { contents: PAGE, resolveDir: fileURLToPath(new URL(".", import.meta.url)), loader: "ts", sourcefile: "newInkProbePage.ts" },
		bundle: true, write: false, format: "iife", platform: "browser", target: "es2022",
		alias: { obsidian: fileURLToPath(new URL("./iphoneObsidianStub.ts", import.meta.url)) } });
	script = b.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true, args: [`--force-device-scale-factor=${DPR}`, `--window-size=${WIN.w},${WIN.h}`] });
}, 180_000);
afterAll(async () => {
	await browser?.close();
});

const call = <T>(p: Page, m: string, ...a: unknown[]): Promise<T> => p.evaluate(([m, a]) => (window as any).probe[m](...a), [m, a] as const) as Promise<T>;

async function openPage(sidecar: string | null): Promise<{ page: Page; info: Info; errors: string[] }> {
	const ctx = await browser.newContext({ viewport: null });
	const page = await ctx.newPage();
	const errors: string[] = [];
	page.on("pageerror", (e) => errors.push(String(e.message).slice(0, 200)));
	await page.setContent(`<!doctype html><html><body style='margin:0;background:${LOOK.paper}'></body></html>`);
	await page.addStyleTag({ content: css });
	await page.addScriptTag({ content: script });
	await call<Info>(page, "mount", { hex: LOOK.ink, paper: LOOK.paper, mult: FINE, zoom: ZOOM, pane: PANE, sidecar });
	await page.waitForTimeout(400);
	const info = await call<Info>(page, "frames", 8);
	expect(info.dpr, "premise: the page runs at device ratio 2").toBe(DPR);
	expect(info.zoom, "premise: the note reached 800 percent").toBeCloseTo(ZOOM, 9);
	expect(info.canvas, "premise: Infinite Canvas on").toBe(true);
	expect(info.platformWin, "premise: the page runs the Windows desktop Platform").toBe(true);
	return { page, info, errors };
}

// Each move goes in at its sample's own time after the first move's start, on the page's wait.
async function until(page: Page, t: number): Promise<void> {
	const d = t - performance.now();
	if (d > 0) await page.waitForTimeout(d);
}
const penOf = (q: Sample) => ({ pointerType: "pen" as const, force: q.p, tiltX: q.tx, tiltY: q.ty });

// Press at the first sample, read with the pen still there, every move at its own time, read again, lift.
async function drive(page: Page, cdp: CDPSession, s: Sample[], first: () => Promise<void>, last: () => Promise<void>): Promise<{ firstHoldMs: number; lastHoldMs: number }> {
	const f = s[0]!, up = s[s.length - 1]!;
	await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: f.x, y: f.y, button: "left", buttons: 1, clickCount: 1, ...penOf(f) });
	let firstHoldMs = 0, lastHoldMs = 0;
	try {
		const h0 = performance.now();
		await first();
		firstHoldMs = performance.now() - h0;
		const t0 = performance.now();
		for (const q of s.slice(1)) {
			await until(page, t0 + (q.t - f.t));
			await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: q.x, y: q.y, button: "left", buttons: 1, ...penOf(q) });
		}
		const l0 = performance.now();
		await last();
		lastHoldMs = performance.now() - l0;
	} finally {
		await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: up.x, y: up.y, button: "left", buttons: 0, clickCount: 1, pointerType: "pen", force: 0 });
	}
	return { firstHoldMs: r2(firstHoldMs), lastHoldMs: r2(lastHoldMs) };
}

type Pic = { d: Decoded; ink: number[]; paper: number[]; clip: { x: number; y: number; width: number; height: number } };
const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
function pix(g: Pic, i: number, j: number): number[] | null {
	const d = g.d;
	if (i < 0 || j < 0 || i >= d.width || j >= d.height) return null;
	const k = (j * d.width + i) * d.channels;
	return [d.px[k]!, d.px[k + 1]!, d.px[k + 2]!];
}
// The pixel's share of the way from paper to ink, 0..1, bilinear; outside reads 0.
function cov(g: Pic, x: number, y: number): number {
	const v = g.ink.map((c, i) => c - g.paper[i]!), vv = v.reduce((a, c) => a + c * c, 0) || 1;
	const at = (i: number, j: number) => {
		const c = pix(g, i, j);
		if (!c) return 0;
		const t = c.reduce((a, ci, k) => a + (ci - g.paper[k]!) * v[k]!, 0) / vv;
		return Math.min(1, Math.max(0, t));
	};
	const x0 = Math.floor(x - 0.5), y0 = Math.floor(y - 0.5), fx = x - 0.5 - x0, fy = y - 0.5 - y0;
	return at(x0, y0) * (1 - fx) * (1 - fy) + at(x0 + 1, y0) * fx * (1 - fy) + at(x0, y0 + 1) * (1 - fx) * fy + at(x0 + 1, y0 + 1) * fx * fy;
}

type Q = P & { tx: number; ty: number; s: number };
function resample(poly: P[], step: number, ext: number): Q[] {
	const pts = poly.filter((p, i) => i === 0 || Math.hypot(p.x - poly[i - 1]!.x, p.y - poly[i - 1]!.y) > 1e-6);
	if (pts.length < 2) return [];
	const segs = pts.slice(1).map((b, i) => { const a = pts[i]!, l = Math.hypot(b.x - a.x, b.y - a.y); return { a, l, ux: (b.x - a.x) / l, uy: (b.y - a.y) / l }; });
	const total = segs.reduce((v, g) => v + g.l, 0), out: Q[] = [];
	const first = segs[0]!, last = segs[segs.length - 1]!;
	for (let s = -ext; s <= total + ext + 1e-9; s += step) {
		if (s < 0) { out.push({ x: first.a.x + first.ux * s, y: first.a.y + first.uy * s, tx: first.ux, ty: first.uy, s }); continue; }
		let rest = s, g = segs[0]!;
		for (const h of segs) { g = h; if (rest <= h.l) break; rest -= h.l; }
		if (s > total) { const e = pts[pts.length - 1]!; out.push({ x: e.x + last.ux * (s - total), y: e.y + last.uy * (s - total), tx: last.ux, ty: last.uy, s }); continue; }
		out.push({ x: g.a.x + g.ux * rest, y: g.a.y + g.uy * rest, tx: g.ux, ty: g.uy, s });
	}
	const w = Math.max(1, Math.round(3 / step));
	return out.map((q, i) => {
		const a = out[Math.max(0, i - w)]!, b = out[Math.min(out.length - 1, i + w)]!, l = Math.hypot(b.x - a.x, b.y - a.y) || 1;
		return { ...q, tx: (b.x - a.x) / l || q.tx, ty: (b.y - a.y) / l || q.ty };
	});
}

// Across the line at q: the 0.5 crossings either side of the strongest point within 3 px of q, out to lim.
function across(g: Pic, q: Q, lim: number) {
	const nx = -q.ty, ny = q.tx, at = (t: number) => cov(g, q.x + nx * t, q.y + ny * t);
	let best = -1, peak = 0;
	for (let t = -3; t <= 3; t += 0.25) { const c = at(t); if (c > peak) { peak = c; best = t; } }
	if (peak < 0.5) return { span: 0, peak, capped: false };
	let hi = best, lo = best;
	while (hi < lim && at(hi + 0.25) >= 0.5) hi += 0.25;
	while (lo > -lim && at(lo - 0.25) >= 0.5) lo -= 0.25;
	return { span: hi - lo + 0.25, peak, capped: hi >= lim || lo <= -lim };
}
// Point i is void when a point more than twice `clear` away along the path comes within `clear` of it.
function voidMarks(q: Q[], clear: number): boolean[] {
	return q.map((a) => q.some((b) => Math.abs(a.s - b.s) > 2 * clear && Math.hypot(a.x - b.x, a.y - b.y) < clear));
}

const median = (v: number[]) => { const s = [...v].sort((a, b) => a - b); return s.length ? s[(s.length - 1) >> 1]! : NaN; };
const r2 = (v: number) => Math.round(v * 100) / 100;

type Read = { startMax: number; midMedian: number; startN: number; midN: number; midUnpainted: number; capped: number; length: number };
// Start = the widest crossing over the first START_PX of the line; middle = the median crossing over its middle third.
function reads(g: Pic, line: P[], contactPx: number): Read {
	const clear = REACH + contactPx / 2;
	const q = resample(line, 0.5, contactPx / 2), vd = voidMarks(q, clear);
	const total = q[q.length - 1]!.s - contactPx / 2;
	const startI = q.map((p, i) => (p.s <= START_PX ? i : -1)).filter((i) => i >= 0 && !vd[i]);
	const midI = q.map((p, i) => (p.s >= total / 3 && p.s <= (2 * total) / 3 ? i : -1)).filter((i) => i >= 0 && !vd[i]);
	const start = startI.map((i) => across(g, q[i]!, REACH)), mid = midI.map((i) => across(g, q[i]!, REACH));
	return { startMax: start.length ? r2(Math.max(...start.map((a) => a.span))) : NaN, midMedian: mid.length ? r2(median(mid.map((a) => a.span))) : NaN,
		startN: start.length, midN: mid.length, midUnpainted: mid.filter((a) => a.peak < 0.5).length,
		capped: [...start, ...mid].filter((a) => a.capped).length, length: r2(total) };
}

const paneClip = () => ({ x: PANE.left, y: PANE.top, width: PANE.w, height: PANE.h });
type Shot = Awaited<ReturnType<Page["screenshot"]>>;
const grab = (page: Page): Promise<Shot> => page.screenshot({ clip: paneClip() });
function toPic(png: Shot, name: string): Pic {
	if (EVIDENCE) writeFileSync(join(EVIDENCE, `${name}.png`), png);
	return { d: decodePng(png), ink: rgb(LOOK.ink), paper: rgb(LOOK.paper), clip: paneClip() };
}
const toDevice = (g: Pic, pts: P[]) => pts.map((p) => ({ x: (p.x - g.clip.x) * DPR, y: (p.y - g.clip.y) * DPR }));
function readOn(g: Pic, line: P[], contactPx: number): Read {
	const r = reads(g, toDevice(g, line), contactPx);
	expect(r.startN, "premise: the start was read").toBeGreaterThan(0);
	expect(r.midN, "premise: the middle third was read").toBeGreaterThan(0);
	expect(r.midUnpainted, "premise: no unpainted point in the middle third").toBe(0);
	expect(r.capped, "premise: no crossing reached the read's reach").toBe(0);
	return r;
}

// The probe: 41 samples along a level line 40 css px long (80 device px), pressure 0.06, over 300 ms, centred in the pane.
function probe(): Sample[] {
	const c = { x: PANE.left + PANE.w / 2, y: PANE.top + PANE.h / 2 }, n = 40, len = 80 / DPR;
	return Array.from({ length: n + 1 }, (_, i) => ({ x: c.x - len / 2 + (len * i) / n, y: c.y, t: (300 * i) / n, p: 0.06, tx: 38, ty: -4 }));
}

type Drawn = { last: Read; lift: Read; stored: Stored; unmarked: string; contactPx: number; holds: { firstHoldMs: number; lastHoldMs: number }; errors: string[] };
// Draw the probe on a fresh page; read the last frame before the lift and the page after it; keep what the host saved.
async function drawProbe(tag: string): Promise<Drawn> {
	const s = probe();
	const { page, info, errors } = await openPage(null);
	try {
		const cdp = await page.context().newCDPSession(page);
		const twoFrames = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
		let liveDown: Live | null = null, lastShot: Shot | null = null;
		const holds = await drive(page, cdp, s, async () => {
			await twoFrames();
			liveDown = await call<Live>(page, "live", s[0]!.p);
			await grab(page);
		}, async () => {
			await twoFrames();
			lastShot = await grab(page);
		});
		expect(holds.lastHoldMs, "premise: the last read held the pen still under the 350 ms snap dwell").toBeLessThan(SNAP_DWELL_MS);
		const live = liveDown as Live | null;
		expect(live?.live && live.styled && live.contactHw !== null, "premise: the stroke was live with a style at pen-down").toBe(true);
		const contactPx = live!.contactHw! * 2 * info.cssPerWorld * DPR;
		const last = readOn(toPic(lastShot!, `${tag}-last`), s, contactPx);
		const seen = await call<Seen>(page, "seen");
		expect(seen.down, "premise: one pen-down reached the pane").toBe(1);
		expect(seen.pen, "premise: every event was a pen's").toBe(seen.down + seen.moves);
		expect(seen.trusted, "premise: every event was trusted").toBe(seen.down + seen.moves);
		const gotP = median(seen.pressures.filter((v) => v > 0));
		expect(Math.abs(gotP - 0.06), `premise: the page saw the pen's pressure (median ${gotP})`).toBeLessThan(0.02);
		await call<Info>(page, "frames", 6);
		await page.waitForTimeout(900);
		await call<Info>(page, "frames", 6);
		const stored = await call<Stored>(page, "stored");
		expect(stored.strokes.length, "premise: the lift stored one stroke").toBe(1);
		expect(stored.sidecar, "premise: the host saved the page").not.toBeNull();
		expect(stored.strokes[0]!.widthMode, "premise: the stroke stored as a line, not a tap").not.toBe("uniform");
		const lift = readOn(toPic(await grab(page), `${tag}-lift`), stored.strokes[0]!.pts, contactPx);
		const unmarked = await call<string>(page, "unmark", stored.sidecar);
		return { last, lift, stored, unmarked, contactPx, holds, errors };
	} finally {
		await page.context().close();
	}
}

// Load a saved page on a fresh page at 800 percent and read its one stroke.
async function reload(sidecar: string, tag: string, contactPx: number): Promise<{ read: Read; gen: number | null; errors: string[] }> {
	const { page, errors } = await openPage(sidecar);
	try {
		const back = await call<Stored>(page, "stored");
		expect(back.strokes.length, "premise: the reload loaded the stroke").toBe(1);
		const read = readOn(toPic(await grab(page), `${tag}-reload`), back.strokes[0]!.pts, contactPx);
		return { read, gen: back.strokes[0]!.gen, errors };
	} finally {
		await page.context().close();
	}
}

const log = (row: Record<string, unknown>) => {
	// eslint-disable-next-line no-console
	console.log(`NEWINK ${JSON.stringify(row)}`);
	if (EVIDENCE) writeFileSync(join(EVIDENCE, `${row.cell}.json`), JSON.stringify(row, null, 1));
};

it("new ink at 800 percent, finest pen: a straight 80 device px stroke at 0.06 has its start within 0.5 device px of its middle after the lift and after a reload, and its last frame's middle within 0.5 of the lift's", async () => {
	const d = await drawProbe("new");
	const back = await reload(d.stored.sidecar!, "new", d.contactPx);
	log({ cell: "new", last: d.last, lift: d.lift, reload: back.read, gen: d.stored.strokes[0]!.gen, reloadGen: back.gen, holds: d.holds, errors: [...d.errors, ...back.errors] });
	expect(Math.abs(d.lift.startMax - d.lift.midMedian), `after the lift: start ${d.lift.startMax} against middle ${d.lift.midMedian}`).toBeLessThanOrEqual(WITHIN);
	expect(Math.abs(back.read.startMax - back.read.midMedian), `after a reload: start ${back.read.startMax} against middle ${back.read.midMedian}`).toBeLessThanOrEqual(WITHIN);
	expect(Math.abs(d.last.midMedian - d.lift.midMedian), `last frame's middle ${d.last.midMedian} against the lift's ${d.lift.midMedian}`).toBeLessThanOrEqual(WITHIN);
	expect(d.stored.strokes[0]!.gen, "the stroke saved as new ink").toBe(1);
	expect(back.gen, "the reload kept it new ink").toBe(1);
	expect([...d.errors, ...back.errors], "no page errors").toEqual([]);
}, 120_000);

it("older ink at 800 percent, finest pen: the same stroke saved without its ink generation mark reloads with its start at 7.75 and its middle at 3.25 device px, each within 0.5", async () => {
	const d = await drawProbe("older");
	expect(d.unmarked.includes("\"gen\""), "premise: the page saved without the mark has no generation key").toBe(false);
	const back = await reload(d.unmarked, "older", d.contactPx);
	log({ cell: "older", reload: back.read, reloadGen: back.gen, errors: [...d.errors, ...back.errors] });
	expect(back.gen, "premise: the reloaded stroke has no generation mark").toBeNull();
	expect(Math.abs(back.read.startMax - OLDER.start), `start ${back.read.startMax} against ${OLDER.start}`).toBeLessThanOrEqual(WITHIN);
	expect(Math.abs(back.read.midMedian - OLDER.middle), `middle ${back.read.midMedian} against ${OLDER.middle}`).toBeLessThanOrEqual(WITHIN);
	expect([...d.errors, ...back.errors], "no page errors").toEqual([]);
}, 120_000);
