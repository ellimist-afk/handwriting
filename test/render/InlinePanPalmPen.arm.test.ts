// Pen over a native pan: arm. Real touch and pen through the app's listeners; the page under the stroke is judged.
// Asked: in a note, for 1 s after a finger pan lifts the next touch gesture is the browser's own (the open window). Does a
// pan of that gesture, already under way, keep moving the page when the pen lands in the same pane and writes?
// Real Chromium input (CDP touch + CDP pen), the rig and note copies of test/render/PalmScrollArm.arm.test.ts, canvas off,
// a long note so the window opens. Every cell: a finger pan held still, lift; at `at` ms after the lift a contact lands and
// drags; then (pen cells) the pen hovers, lands and writes a level stroke while the contact keeps dragging, lifts; the
// contact lifts last. Read: the note's scroll and pan from pen down to pen lift, the note's scroll and the scroller's top
// in every frame between them, and the stored stroke's points.
// RED = the page moves more than 2 px under the stroke (scroll, pan, the stroke's own y spread, or any one frame's scroll
// or scroller top from pen down, so a move undone a frame later still counts).
// Cells: finger 300 ms no pen (rig control: a finger in the open window must move the note, or the rig shows no native pan);
// finger 300 ms + pen, palm 300 ms + pen, big palm 300 ms + pen (the arm); palm 1300 ms + pen, finger 1300 ms + pen
// (controls: the window shut, the router's own pan, cut at the pen). Then the scrollbar cell and the pen-return cell, each
// with its own head, at the end.
// Run: npx vitest run --config vitest.render.mts test/render/InlinePanPalmPen.arm.test.ts --reporter=default
// Env: HW_PS_COPIES=<dir> holds the copies (unset: every cell is skipped); HW_PS_OUT=<file> writes every cell as JSON.
import { afterAll, beforeAll, expect, it as vitestIt } from "vitest";
import { build } from "esbuild";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { chromium, type Browser, type CDPSession, type Page } from "playwright";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";
import { stylesCss } from "./harness";
import { penMove, penPress, penRelease } from "./cdpPen";

declare const process: { env: Record<string, string | undefined> };
declare module "node:fs" { export function readFileSync(path: string): Uint8Array; export function readdirSync(path: string): string[]; }

// Copies of a real note, its ink file and the plugin settings, kept outside the repo in the folder HW_PS_COPIES names and found
// there by sha256 (the ink file is loaded, its strokes taken out). Unset, every cell below is skipped.
const DIR = process.env.HW_PS_COPIES;
const it = vitestIt.skipIf(!DIR);
const COPIES = { ink: "110a9b8a", note: "abdefd7a", settings: "edef0d04" };
function copy(sha: string): string {
	for (const name of readdirSync(DIR!)) {
		let bytes: Uint8Array;
		try { bytes = readFileSync(`${DIR}/${name}`); } catch { continue; }
		if (createHash("sha256").update(bytes).digest("hex").startsWith(sha)) return new TextDecoder("utf-8").decode(bytes);
	}
	throw new Error(`HW_PS_COPIES: no file there has sha256 ${sha}`);
}
const PAGE_ID = "0355d038-737a-4875-bf38-4a618db72b11";
const PANE = { w: 1184, h: 824 };
const FIRST_TEXT_LINE = 4;
// Contacts: a finger (10 px), a palm (48 x 64 px: past the 16 px swallow line, under the 40 px radius keyboard line).
const FINGER = { rx: 5, ry: 5 };
const PALM = { rx: 24, ry: 32 };
// A big palm (72 x 96 px): radius 48, past the 40 px line where a note contact counts as a palm.
const BIG_PALM = { rx: 36, ry: 48 };
// The control's forced scroll, the finger pan's travel and moves, the palm's drift and moves, the pen's hover moves.
const FORCE_PX = 80;
const PAN_PX = 200;
const PAN_MOVES = 15;
const DRIFT_PX = 30;
const DRIFT_MOVES = 10;
const HOVER_MOVES = 10;
const OFF_PAGE = { x: -40, y: 300 };

// Loaded before the app: window-capture touch rows (first listener), preventDefault watched (called through unchanged).
const RECORDER = `(() => {
	const rows = [], fin = v => Math.round(v * 10) / 10;
	let lastEnd = null, taken = 0;
	const surface = t => {
		const el = t && t.closest ? t : null;
		if (!el) return "none";
		if (el.closest(".pdf-viewer-container")) return "pdf";
		if (el.closest(".cm-content")) return "note text";
		if (el.closest(".cm-scroller")) return "note";
		return el.tagName.toLowerCase();
	};
	const orig = Event.prototype.preventDefault;
	Event.prototype.preventDefault = function () {
		const r = this.__psRow;
		if (r) {
			const at = (new Error().stack || "").split("\\n").slice(2, 5).map(s => s.trim().replace(/\\s*\\(.*\\)$/, "").replace(/^at /, "")).join(" < ").slice(0, 160);
			if (this.cancelable) { r.honoured++; if (!r.askedBy.includes(at)) r.askedBy.push(at); } else { r.refused++; r.callers.push(at); }
		}
		return orig.call(this);
	};
	for (const type of ["touchstart", "touchmove", "touchend", "touchcancel"]) {
		addEventListener(type, e => {
			const ts = Array.from(e.touches), ch = Array.from(e.changedTouches);
			const row = { step: "-", type, t: fin(performance.now()), trusted: e.isTrusted, cancelable: e.cancelable, surface: surface(e.target),
				touches: ts.length, changed: ch.map(c => c.identifier), rmax: fin(Math.max(0, ...ch.map(c => Math.max(c.radiusX, c.radiusY)))),
				honoured: 0, refused: 0, callers: [], askedBy: [], ev: e };
			e.__psRow = row;
			rows.push(row);
			if (type === "touchend" && ts.length === 0) lastEnd = performance.now();
		}, { capture: true, passive: true });
	}
	const downs = [];
	addEventListener("pointerdown", e => {
		if (e.pointerType === "touch") downs.push({ t: fin(performance.now()), id: e.pointerId, w: fin(e.width), h: fin(e.height), radius: fin(Math.max(e.width || 0, e.height || 0) / 2), surface: surface(e.target) });
	}, { capture: true, passive: true });
	const out = r => ({ ...r, ev: undefined, prevented: r.ev.defaultPrevented });
	window.rec = {
		take(s) { const part = rows.slice(taken); part.forEach(r => { r.step = s; }); taken = rows.length; return part.map(out); },
		all() { return rows.map(out); },
		downs() { return downs.slice(); },
		sinceEnd() { return lastEnd === null ? null : fin(performance.now() - lastEnd); },
		waitSinceEnd(ms) { return new Promise(res => { const f = () => (lastEnd !== null && performance.now() - lastEnd >= ms ? res(fin(performance.now() - lastEnd)) : requestAnimationFrame(f)); f(); }); },
		frames(n) { return new Promise(res => { let k = 0; const f = () => (++k >= n ? res(true) : requestAnimationFrame(f)); requestAnimationFrame(f); }); },
		// The PDF content as painted: the viewer's CSS transform and one page's box (the page nearest x, y, or page number want).
		paint(x, y, want) {
			const viewer = document.querySelector(".pdfViewer");
			if (!viewer) return null;
			const cs = getComputedStyle(viewer), pages = Array.from(document.querySelectorAll("div.page[data-page-number]"));
			const away = el => { const b = el.getBoundingClientRect(); return Math.hypot(Math.max(b.left - x, 0, x - b.right), Math.max(b.top - y, 0, y - b.bottom)); };
			let el = null;
			if (want != null) el = pages.find(p => p.getAttribute("data-page-number") === String(want)) || null;
			else for (const p of pages) if (el === null || away(p) < away(el)) el = p;
			const b = el ? el.getBoundingClientRect() : null, m = cs.transform === "none" ? null : new DOMMatrixReadOnly(cs.transform);
			return { page: el ? Number(el.getAttribute("data-page-number")) : null, left: b ? fin(b.left) : null, top: b ? fin(b.top) : null,
				width: b ? fin(b.width) : null, height: b ? fin(b.height) : null, transform: cs.transform, origin: cs.transformOrigin, painted: m ? Math.round(m.a * 1000) / 1000 : 1 };
		},
		env() { return { ua: navigator.userAgent.slice(0, 120), maxTouchPoints: navigator.maxTouchPoints, platform: navigator.platform }; },
	};
})();`;

// Note half: the arm's page plus reads of the note's scroll, the router's touch window, the pen's range, and the palm size check.
const NOTE_ENTRY = `
import "./megaJumpArmPage";
import { inlineInk, overlayForPath } from "../../src/inline/InkOverlay";
import { PALM_SIZED_RADIUS_PX } from "../../src/inline/InlinePenRouterInput";
import { palmRadiusTrustworthy } from "../../src/input/PalmShield";
const PATH = "alan-words-2.md";
const fin = (v: number) => (Number.isFinite(v) ? Math.round(v * 10) / 10 : null);
const sc = () => document.querySelector(".cm-scroller") as HTMLElement;
(window as any).ps = {
	state() {
		const o: any = overlayForPath(PATH), r = o?.router, s = sc(), now = performance.now();
		return { noteTop: fin(s.scrollTop), panX: fin(o?.viewportPan?.x ?? 0), panY: fin(o?.viewportPan?.y ?? 0), window: r?.manip?.current ?? null,
			guard: r?.guardApplied ?? null, rearm: r ? r.rearmTimer != null : null, touchAction: s.style.touchAction || "(unset)",
			pdfTop: null, scale: null, assist: r?.assistEngaged ?? null, zoom: fin(o?.camera?.snapshot?.zoom ?? NaN), pinchScale: fin(o?.pinchScaleNow ?? 1),
			penNear: r?.gate ? r.gate.isPenNear(now) : null, touchBlocked: r?.gate ? r.gate.blocksNewTouch(now) : null };
	},
	// Resolves once the note's scroll has not changed for n frames in a row, or at capMs: whether it went still, the wait,
	// the frames seen, and the top at the start and at the end.
	waitStill(n: number, capMs: number) {
		return new Promise(res => {
			const t0 = performance.now(), start = sc().scrollTop;
			let last = start, same = 0, frames = 0;
			const f = () => {
				const v = sc().scrollTop;
				frames++;
				same = v === last ? same + 1 : 0;
				last = v;
				if (same >= n || performance.now() - t0 >= capMs) res({ still: same >= n, ms: fin(performance.now() - t0), frames, startTop: fin(start), top: fin(v) });
				else requestAnimationFrame(f);
			};
			requestAnimationFrame(f);
		});
	},
	// Every frame from watchFrames to stopFrames: the note's scroll and the scroller's top on screen, each as its largest
	// distance from the first read, so a move that is undone a frame later still counts.
	watchFrames() {
		const s = sc();
		const w = { top0: s.scrollTop, y0: s.getBoundingClientRect().top, maxTop: 0, maxY: 0, frames: 0, on: true };
		const read = () => {
			w.maxTop = Math.max(w.maxTop, Math.abs(s.scrollTop - w.top0));
			w.maxY = Math.max(w.maxY, Math.abs(s.getBoundingClientRect().top - w.y0));
		};
		const f = () => { if (!w.on) return; w.frames++; read(); requestAnimationFrame(f); };
		(window as any).ppFrames = { w, read };
		requestAnimationFrame(f);
		return true;
	},
	stopFrames() {
		const p = (window as any).ppFrames;
		if (!p) return null;
		p.read();
		p.w.on = false;
		return { frames: p.w.frames, maxTop: fin(p.w.maxTop), maxY: fin(p.w.maxY) };
	},
	// Records every guard lift decision: the panned value passed in, the state before and after, and any end check or re-arm.
	spyLift() {
		const r: any = overlayForPath(PATH)?.router, m = r?.manip, out: any[] = [];
		if (!r || !m) return false;
		const te = m.touchEnd.bind(m), ra = m.rearm.bind(m), la = r.liftAgainstAnEnd.bind(r);
		m.touchEnd = (p: boolean) => {
			const was = m.current, gp = r.gesturePanned, ae = r.assistEngaged, d = te(p);
			out.push({ at: "touchEnd", panned: p, gesturePanned: gp, assistEngaged: ae, was, now: m.current, scheduleRearm: !!d.scheduleRearm, nativeWindow: m.nativeWindow });
			return d;
		};
		m.rearm = () => { const was = m.current, d = ra(); out.push({ at: "rearm", was, now: m.current }); return d; };
		r.liftAgainstAnEnd = () => {
			const v = la(), s = r.scrollEl;
			out.push({ at: "liftAgainstAnEnd", value: v, allowance: r.cb.overscrollAllowancePx?.() ?? null, top: fin(s.scrollTop), left: fin(s.scrollLeft),
				rangeX: s.scrollWidth - s.clientWidth, rangeY: s.scrollHeight - s.clientHeight });
			return v;
		};
		(window as any).ps.lifts = out;
		return true;
	},
	lifts: [] as any[],
	// Records every start and end of the pen's hold on a native scroll: its why, and whether a hold stood before and after.
	spyHold() {
		const r: any = overlayForPath(PATH)?.router, out: any[] = [];
		if (!r) return false;
		const h = r.holdNativeScroll.bind(r), rl = r.releaseNativeScroll.bind(r);
		r.holdNativeScroll = (why: string) => { const was = !!r.penScrollHold; h(why); out.push({ at: "hold", why, was, now: !!r.penScrollHold, t: fin(performance.now()) }); };
		r.releaseNativeScroll = (why: string) => { const was = !!r.penScrollHold; rl(why); out.push({ at: "release", why, was, now: !!r.penScrollHold, t: fin(performance.now()) }); };
		(window as any).ps.holds = out;
		return true;
	},
	holds: [] as any[],
	// The hold as it stands: whether one is held, the scroller's inline overflow-y, the touches the router counts down, and
	// whether a pen stroke is live.
	hold() {
		const r: any = overlayForPath(PATH)?.router, s = sc();
		return { held: r ? !!r.penScrollHold : null, overflowY: s.style.getPropertyValue("overflow-y"), touches: r?.liveTouchIds?.size ?? null,
			penDown: r ? r.activePenId !== null : null };
	},
	// The note's newest stroke: how many strokes, its point count, ends and y range (world units).
	lastStroke() {
		const all = inlineInk.strokes(PATH) as any[], s = all[all.length - 1];
		if (!s) return { count: all.length, n: 0 };
		const xs = s.points.map((p: any) => p.x), ys = s.points.map((p: any) => p.y);
		return { count: all.length, n: s.points.length, x0: fin(xs[0]), y0: fin(ys[0]), x1: fin(xs[xs.length - 1]), y1: fin(ys[ys.length - 1]),
			minY: fin(Math.min(...ys)), maxY: fin(Math.max(...ys)) };
	},
	env() {
		const o: any = overlayForPath(PATH), r = o?.router, s = sc();
		return { canvasMode: o?.canvasMode ?? null, allowance: r?.cb?.overscrollAllowancePx?.() ?? null, nativeWindow: r?.manip?.nativeWindow ?? null, window: r?.manip?.current ?? null,
			trust: palmRadiusTrustworthy(navigator), palmSizePx: PALM_SIZED_RADIUS_PX, rangeX: s.scrollWidth - s.clientWidth, rangeY: s.scrollHeight - s.clientHeight };
	},
	force(px: number) { const s = sc(), a = s.scrollTop; s.scrollTop = a + px; return { before: fin(a), after: fin(s.scrollTop) }; },
	pane() { const b = sc().getBoundingClientRect(); return { left: fin(b.left), top: fin(b.top), width: fin(b.width), height: fin(b.height) }; },
	// The text's layout: the vertical scrollbar's room, the text column's width and left (from the scroller's left), the
	// scroller's inline overflow-y and scrollbar-gutter, and for every drawn line (keyed by its first 40 characters and
	// how many lines before it start the same) the top of each of its wrapped rows, measured from the text's own top.
	layout() {
		const s = sc(), c = s.querySelector(".cm-content") as HTMLElement, ct = c.getBoundingClientRect();
		const lines: Record<string, number[]> = {}, seen = new Map<string, number>();
		for (const l of Array.from(c.querySelectorAll(".cm-line"))) {
			const head = (l.textContent ?? "").slice(0, 40);
			if (!head.trim()) continue;
			const n = seen.get(head) ?? 0;
			seen.set(head, n + 1);
			const range = document.createRange();
			range.selectNodeContents(l);
			const tops = Array.from(range.getClientRects()).filter(r => r.width > 0 && r.height > 0).map(r => fin(r.top - ct.top));
			lines[head + "#" + n] = [...new Set(tops)].sort((a, b) => a - b);
		}
		return { bar: fin(s.offsetWidth - s.clientWidth - 2 * s.clientLeft), colWidth: fin(ct.width), colLeft: fin(ct.left - s.getBoundingClientRect().left),
			overflowY: s.style.getPropertyValue("overflow-y"), gutter: s.style.getPropertyValue("scrollbar-gutter"), scrollTop: fin(s.scrollTop), lines };
	},
};
`;

let browser: Browser, noteScript: string, pdfScript: string, noteText: string, sidecar: string, settings: Record<string, unknown>;
const record: Array<Record<string, unknown>> = [];

beforeAll(async () => {
	if (!DIR) return;
	sidecar = copy(COPIES.ink);
	noteText = copy(COPIES.note);
	settings = JSON.parse(copy(COPIES.settings)) as Record<string, unknown>;
	const here = fileURLToPath(new URL(".", import.meta.url));
	const n = await build({ stdin: { contents: NOTE_ENTRY, resolveDir: here, loader: "ts", sourcefile: "palmScrollNotePage.ts" }, bundle: true, write: false,
		format: "iife", platform: "browser", target: "es2022", keepNames: true, alias: { obsidian: fileURLToPath(new URL("./iphoneObsidianStub.ts", import.meta.url)) } });
	noteScript = n.outputFiles[0]!.text;
	const p = await build({ entryPoints: [fileURLToPath(new URL("./pdfPinchLiftEasePage.ts", import.meta.url))], bundle: true, write: false,
		format: "iife", platform: "browser", target: "es2022", keepNames: true, alias: { obsidian: fileURLToPath(new URL("../obsidian-stub.ts", import.meta.url)) } });
	pdfScript = p.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
}, 180_000);
afterAll(async () => {
	await browser?.close();
	if (process.env.HW_PS_OUT) writeFileSync(process.env.HW_PS_OUT, JSON.stringify(record, null, 1));
});

type Pt = { x: number; y: number };
type Contact = Pt & { rx: number; ry: number };
type Read = { noteTop: number | null; panX: number; panY: number; window: string | null; guard: boolean | null; rearm: boolean | null; touchAction: string;
	pdfTop: number | null; scale: number | null; assist?: boolean | null; penNear?: boolean | null; touchBlocked?: boolean | null; zoom?: number | null; pinchScale?: number | null };
type Paint = { page: number | null; left: number | null; top: number | null; width: number | null; height: number | null; transform: string; origin: string; painted: number };

class Cell {
	steps: Array<{ step: string; sinceLift: number | null; read: Read; touch: any[] }> = [];
	paints: Array<Paint & { where: string; viewerScale: number | null }> = [];
	errors: string[] = [];
	interventions: string[] = [];
	controls: Array<{ what: string; before: number; after: number }> = [];
	live = new Map<number, Contact>();
	constructor(readonly name: string, readonly kind: "note" | "pdf", readonly page: Page, readonly cdp: CDPSession) {}

	read(): Promise<Read> {
		if (this.kind === "note") return this.page.evaluate(() => (window as any).ps.state());
		return this.page.evaluate(() => {
			const r = (window as any).pdfLiftEase.read(), s = document.querySelector(".pdf-viewer-container") as HTMLElement;
			return { noteTop: null, panX: 0, panY: 0, window: null, guard: null, rearm: null, touchAction: getComputedStyle(s).touchAction,
				pdfTop: Math.round(r.top * 10) / 10, scale: r.scale };
		});
	}
	frames(n: number) { return this.page.evaluate(k => (window as any).rec.frames(k), n); }
	async step(step: string) {
		const read = await this.read();
		const sinceLift = await this.page.evaluate(() => (window as any).rec.sinceEnd());
		const touch = await this.page.evaluate(s => (window as any).rec.take(s), step);
		this.steps.push({ step, sinceLift, read, touch });
		if (process.env.HW_PS_PICS) writeFileSync(`${process.env.HW_PS_PICS}/${this.name}-${String(this.steps.length).padStart(2, "0")}-${step}.png`, await this.page.screenshot());
		const nc = touch.filter((r: any) => !r.cancelable).length, refused = touch.reduce((a: number, r: any) => a + r.refused, 0);
		const surf = [...new Set(touch.map((r: any) => r.surface))].join("/") || "-";
		const pos = this.kind === "pdf" ? `pdf top ${read.pdfTop} scale ${read.scale}` : `note top ${read.noteTop} pan ${read.panX},${read.panY}`;
		// eslint-disable-next-line no-console
		console.log(`PSSTEP ${this.name} | ${step} | since lift ${sinceLift ?? "-"} ms | ${pos} | window ${read.window ?? "-"} guard ${read.guard ?? "-"} assist ${read.assist ?? "-"} pen near ${read.penNear ?? "-"} touch-action ${read.touchAction} | touch rows ${touch.length}, not cancelable ${nc}, refused ${refused} | ${surf}`);
	}
	// Send every live contact; a contact left out of a move is released by the browser.
	async send(type: string) {
		const pts = type === "touchEnd" ? [] : [...this.live.entries()].map(([id, c]) => ({ x: c.x, y: c.y, id, radiusX: c.rx, radiusY: c.ry, force: 0.5 }));
		await this.cdp.send("Input.dispatchTouchEvent", { type, touchPoints: pts } as never);
		await this.frames(1);
	}
	async down(id: number, c: Contact) { this.live.set(id, c); await this.send("touchStart"); }
	async move(dx: Record<number, Pt>, moves: number) {
		const from = new Map([...this.live.entries()].map(([id, c]) => [id, { ...c }]));
		for (let i = 1; i <= moves; i++) {
			for (const [id, d] of Object.entries(dx)) { const f = from.get(+id)!; this.live.set(+id, { ...f, x: f.x + (d.x * i) / moves, y: f.y + (d.y * i) / moves }); }
			await this.send("touchMove");
		}
	}
	async liftAll() { this.live.clear(); await this.send("touchEnd"); }
	async penHover(at: Pt) {
		for (let i = 0; i < HOVER_MOVES; i++) await this.penHoverOnce({ x: at.x + i * 3, y: at.y });
	}
	async penHoverOnce(at: Pt) {
		await this.cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: at.x, y: at.y, button: "none", buttons: 0, force: 0, pointerType: "pen", tiltX: 0, tiltY: 0 } as never);
		await this.frames(1);
	}
	async penAway() {
		await this.cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: OFF_PAGE.x, y: OFF_PAGE.y, button: "none", buttons: 0, force: 0, pointerType: "pen", tiltX: 0, tiltY: 0 } as never);
	}
	async control(what: string, fn: string) {
		const r = await this.page.evaluate(([f, px]) => (window as any).ps[f](px), [fn, FORCE_PX] as const) as { before: number; after: number };
		const read = await this.read(), seen = read.noteTop ?? NaN;
		this.controls.push({ what, before: r.before, after: seen });
		await this.page.evaluate(([f, px]) => (window as any).ps[f](px), [fn, -FORCE_PX] as const);
		// eslint-disable-next-line no-console
		console.log(`PSCONTROL ${this.name} | ${what} | forced ${FORCE_PX} px | read ${r.before} -> ${seen} | moved ${Math.round((seen - r.before) * 10) / 10}`);
	}
	async paint(where: string, at: Pt, page: number | null = null): Promise<Paint> {
		const p = await this.page.evaluate(([x, y, w]) => (window as any).rec.paint(x, y, w), [at.x, at.y, page] as const) as Paint;
		const viewerScale = (await this.read()).scale;
		this.paints.push({ where, ...p, viewerScale });
		// eslint-disable-next-line no-console
		console.log(`PSPAINT ${this.name} | ${where} | page ${p.page} at ${p.left},${p.top} size ${p.width} x ${p.height} | painted scale ${p.painted} (${p.transform}, origin ${p.origin}) | viewer scale ${viewerScale}`);
		return p;
	}
	async controlPdf() {
		const before = (await this.read()).pdfTop ?? NaN;
		await this.page.evaluate(px => { const s = document.querySelector(".pdf-viewer-container") as HTMLElement; s.scrollTop += px; }, FORCE_PX);
		const seen = (await this.read()).pdfTop ?? NaN;
		this.controls.push({ what: "pdf", before, after: seen });
		await this.page.evaluate(px => { const s = document.querySelector(".pdf-viewer-container") as HTMLElement; s.scrollTop -= px; }, FORCE_PX);
		// eslint-disable-next-line no-console
		console.log(`PSCONTROL ${this.name} | pdf | forced ${FORCE_PX} px | read ${before} -> ${seen} | moved ${Math.round((seen - before) * 10) / 10}`);
	}
}

// Plain lines appended after his text when a cell needs the note to scroll with the canvas off (rig text, no ink). Long
// lines (about 480 characters each) wrap even in the widest text column, for a cell that reads wrapped rows.
const LONG_TAIL = " The words run on past the edge of the text column, so this line wraps.".repeat(6);
const filler = (lines: number, long = false) => lines ? "\n\n" + Array.from({ length: lines }, (_, i) => `Filler line ${i + 1} so the note can scroll.${long ? LONG_TAIL : ""}`).join("\n") : "";
const FILLER_LINES = 200;

async function open(name: string, kind: "note" | "pdf", canvasOff = false, fillerLines = 0, opts: { in?: Browser; readable?: boolean; longLines?: boolean } = {}): Promise<Cell> {
	const context = await (opts.in ?? browser).newContext(kind === "note" ? { viewport: { width: 1600, height: 900 }, deviceScaleFactor: 2, hasTouch: true }
		: { viewport: { width: 1200, height: 900 }, deviceScaleFactor: 1, hasTouch: true });
	const page = await context.newPage();
	const cdp = await context.newCDPSession(page);
	const cell = new Cell(name, kind, page, cdp);
	page.on("pageerror", e => cell.errors.push(String(e.message).slice(0, 200)));
	await cdp.send("Log.enable");
	cdp.on("Log.entryAdded", (e: any) => { const t = String(e.entry?.text ?? ""); if (/cancel/i.test(t)) cell.interventions.push(t.slice(0, 200)); });
	page.on("console", m => { const t = m.text(); if (/Ignored attempt to cancel/i.test(t)) cell.interventions.push(t.slice(0, 200)); });
	await page.setContent('<!doctype html><body style="margin:0"></body>');
	await page.addScriptTag({ content: RECORDER });
	if (kind === "note") {
		await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS });
		await page.addScriptTag({ content: noteScript });
		const m = await page.evaluate(o => (window as any).mj.mount(o), { noteText: noteText + filler(fillerLines, opts.longLines ?? false), sidecar, pageId: PAGE_ID, paneW: PANE.w, paneH: PANE.h, readable: opts.readable ?? true, caretLine: null,
			firstTextLine: FIRST_TEXT_LINE, settings, statusBar: false, inkless: true, canvasOff, recording: false }) as { row: { strokes: number } };
		expect(m.row.strokes, "his ink taken out").toBe(0);
	} else {
		await page.addStyleTag({ content: stylesCss() });
		await page.addScriptTag({ content: pdfScript });
		await page.evaluate(t => (window as any).pdfLiftEase.open(t), 300);
	}
	// eslint-disable-next-line no-console
	console.log(`PSENV ${name} | ${JSON.stringify(await page.evaluate(() => (window as any).rec.env()))}`);
	return cell;
}

async function finish(cell: Cell): Promise<{ refused: number; interventions: number }> {
	const all = await cell.page.evaluate(() => (window as any).rec.all());
	const downs = await cell.page.evaluate(() => (window as any).rec.downs());
	await cell.page.context().close();
	if (all.some((r: any) => !r.trusted)) cell.errors.push("touch: a touch event was not trusted");
	const refused = all.filter((r: any) => r.refused > 0);
	record.push({ cell: cell.name, kind: cell.kind, controls: cell.controls, steps: cell.steps, touch: all, downs, paints: cell.paints, interventions: cell.interventions, errors: cell.errors });
	for (const d of downs) console.log(`PSRADIUS ${cell.name} | pointer ${d.id} down on ${d.surface} at ${d.t} ms | radius ${d.radius} px (${d.w} x ${d.h})`); // eslint-disable-line no-console
	// eslint-disable-next-line no-console
	console.log(`PSCELL ${cell.name} | steps ${cell.steps.length} | touch rows ${all.length} | not cancelable ${all.filter((r: any) => !r.cancelable).length} | refused cancels ${refused.length} | interventions ${cell.interventions.length} | errors ${cell.errors.length}`);
	for (const r of refused) console.log(`PSREFUSED ${cell.name} | ${r.step} | ${r.type} on ${r.surface} | ${r.callers.join(" ; ")}`); // eslint-disable-line no-console
	for (const t of cell.interventions) console.log(`PSINTERVENTION ${cell.name} | ${t}`); // eslint-disable-line no-console
	for (const e of cell.errors) console.log(`PSERROR ${cell.name} | ${e}`); // eslint-disable-line no-console
	for (const c of cell.controls) expect(Math.abs(c.after - c.before - FORCE_PX), `${cell.name} ${c.what}: the forced scroll reads back`).toBeLessThan(0.6);
	expect.soft(cell.errors, `${cell.name}: the rig did what the cell says`).toEqual([]);
	return { refused: refused.length, interventions: cell.interventions.length };
}

// Watches every guard lift decision; logs the setting, the window, and whether the page counts contact sizes. Returns the lift printer,
// which also hands back the rows it printed.
async function watch(cell: Cell, name: string, sizeMatters: boolean) {
	const spied = await cell.page.evaluate(() => (window as any).ps.spyLift());
	const env = await cell.page.evaluate(() => (window as any).ps.env()) as { trust: boolean; palmSizePx: number };
	// eslint-disable-next-line no-console
	console.log(`PSWINENV ${name} | spied ${spied} | setting extendCanvasWhileScrolling ${String(settings.extendCanvasWhileScrolling)} | ${JSON.stringify(env)}`);
	console.log(`PSTRUST ${name} | palmRadiusTrustworthy ${env.trust} | palm size line ${env.palmSizePx} px`); // eslint-disable-line no-console
	if (!spied) cell.errors.push("rig: no router to watch");
	if (sizeMatters && env.trust !== true) cell.errors.push("rig: palmRadiusTrustworthy is false in the page, so no contact counts as a palm");
	return async (where: string) => {
		const l = await cell.page.evaluate(() => (window as any).ps.lifts.splice(0)) as { at: string; value?: boolean }[];
		console.log(`PSLIFT ${name} | ${where} | ${JSON.stringify(l)}`); // eslint-disable-line no-console
		return l;
	};
}

// ---- Pen over a native pan: the cells ----
const WINDOW_WAIT_MS = 300;
const SHUT_WAIT_MS = 1300;
// The pan's glide is over once the note's scroll holds for STILL_FRAMES frames (cap STILL_CAP_MS); the pan is held still
// HAND_HOLD_FRAMES frames before it lifts, so the lift leaves no glide (as PalmScrollArm's hand cells).
const STILL_FRAMES = 6;
const STILL_CAP_MS = 550;
const HAND_HOLD_FRAMES = 12;
// The contact drags this far before the pen lands (past the browser's touch slop), and keeps dragging while the pen writes.
const PRE_DRAG_PX = 40;
const PRE_DRAG_MOVES = 10;
const STROKE_MOVES = 24;
const STROKE_DX = 8;
const WRITE_DRAG_PX = 72;
const RED_PX = 2;
const round1 = (v: number) => (Number.isFinite(v) ? Math.round(v * 10) / 10 : null);

type StrokeRead = { count: number; n: number; x0?: number; y0?: number; x1?: number; y1?: number; minY?: number; maxY?: number };

// One cell: see the file head. `at`: ms after the pan's lift the contact lands (under 1000: window open, else shut).
async function penOverContactCell(name: string, at: number, contact: { rx: number; ry: number }, withPen: boolean) {
	const what = contact === FINGER ? "finger" : contact === BIG_PALM ? "big palm" : "palm";
	const windowOpen = at < 1000;
	const cell = await open(name, "note", true, FILLER_LINES);
	const pane = await cell.page.evaluate(() => (window as any).ps.pane()) as { left: number; top: number; width: number; height: number };
	// A failed hard check records the cell first, then fails.
	const hard = async (where: string, label: string, got: unknown, want: unknown, ok = JSON.stringify(got) === JSON.stringify(want)) => {
		if (ok) return false;
		console.log(`PPHARD ${name} | ${where}: ${label} ${JSON.stringify(got)}, wanted ${JSON.stringify(want)}`); // eslint-disable-line no-console
		await finish(cell);
		expect(got, `${name}: ${label} at ${where}`).toEqual(want);
		return true;
	};
	const env = await cell.page.evaluate(() => (window as any).ps.env()) as { canvasMode: boolean | null; allowance: number | null; rangeX: number; rangeY: number };
	if (await hard("open", "the note's scroll range", { rangeY: env.rangeY, rangeX: env.rangeX }, { rangeY: ">= 1000", rangeX: 0 },
		env.rangeY >= 1000 && env.rangeX === 0)) return;
	await cell.control("note", "force");
	const forced = cell.controls[cell.controls.length - 1]!;
	if (await hard("open", "the forced scroll", Math.round((forced.after - forced.before) * 10) / 10, FORCE_PX)) return;
	if (await hard("open", "canvas mode", env.canvasMode, false)) return;
	if (await hard("open", "overscroll allowance", env.allowance, 0)) return;
	await watch(cell, name, contact === BIG_PALM);
	const guard = () => cell.steps[cell.steps.length - 1]!.read.window;
	await cell.step("start");
	await cell.down(1, { x: pane.left + 600, y: pane.top + 620, ...FINGER });
	await cell.move({ 1: { x: 0, y: -PAN_PX } }, PAN_MOVES);
	for (let i = 0; i < HAND_HOLD_FRAMES; i++) await cell.send("touchMove");
	await cell.step("pan-held");
	await cell.liftAll();
	await cell.step("pan-lift");
	if (await hard("pan-lift", "the guard", guard(), "touch-linger")) return;
	await cell.page.evaluate(ms => (window as any).rec.waitSinceEnd(ms), at);
	const still = await cell.page.evaluate(([n, cap]) => (window as any).ps.waitStill(n, cap), [STILL_FRAMES, STILL_CAP_MS]) as { still: boolean; ms: number; startTop: number; top: number };
	console.log(`PPSTILL ${name} | still ${still.still} after ${still.ms} ms more | note top ${still.startTop} -> ${still.top}`); // eslint-disable-line no-console
	if (await hard("before-contact", "the note still before the contact", still.still, true)) return;
	await cell.step("before-contact");
	const since = cell.steps[cell.steps.length - 1]!.sinceLift;
	if (windowOpen) { if (await hard("before-contact", `the touch window still open (${since} ms since lift)`, guard(), "touch-linger")) return; }
	else if (await hard("before-contact", `the guard re-armed (${since} ms since lift)`, guard(), "armed")) return;
	await cell.down(2, { x: pane.left + 760, y: pane.top + 660, ...contact });
	await cell.step("contact-down");
	await cell.move({ 2: { x: 0, y: -PRE_DRAG_PX } }, PRE_DRAG_MOVES);
	await cell.step("contact-drag");
	const p0 = { x: pane.left + 300, y: pane.top + 300 };
	const lastStroke = () => cell.page.evaluate(() => (window as any).ps.lastStroke()) as Promise<StrokeRead>;
	// The contact's next drag step: every move it takes while the pen is near or down.
	const dragStep = async () => { const c = cell.live.get(2)!; cell.live.set(2, { ...c, y: c.y - WRITE_DRAG_PX / STROKE_MOVES }); await cell.send("touchMove"); };
	let stroke: StrokeRead | null = null;
	let frames: { frames: number; maxTop: number | null; maxY: number | null } | null = null;
	if (withPen) {
		const before = await lastStroke();
		await dragStep();
		await cell.penHoverOnce({ x: p0.x - 6, y: p0.y });
		await dragStep();
		await cell.penHoverOnce({ x: p0.x - 3, y: p0.y });
		await penPress(cell.cdp, p0.x, p0.y);
		await cell.frames(1);
		await cell.step("pen-down");
		await cell.page.evaluate(() => (window as any).ps.watchFrames());
		for (let i = 1; i <= STROKE_MOVES; i++) {
			await dragStep();
			await penMove(cell.cdp, p0.x + i * STROKE_DX, p0.y);
			await cell.frames(1);
		}
		await cell.step("pen-wrote");
		await penRelease(cell.cdp, p0.x + STROKE_MOVES * STROKE_DX, p0.y);
		await cell.frames(2);
		await cell.step("pen-up");
		frames = await cell.page.evaluate(() => (window as any).ps.stopFrames()) as { frames: number; maxTop: number | null; maxY: number | null };
		stroke = await lastStroke();
		if (stroke.count !== before.count + 1) cell.errors.push(`pen: stroke count ${before.count} -> ${stroke.count}, wanted one more`);
	} else {
		for (let i = 1; i <= STROKE_MOVES + 2; i++) await dragStep();
		await cell.step("drag-end");
	}
	await cell.liftAll();
	await cell.penAway();
	await cell.step("contact-up");
	await cell.frames(30);
	await cell.step("settled");
	const r = (s: string) => cell.steps.find(x => x.step === s)!.read;
	const a = r(withPen ? "pen-down" : "contact-drag"), b = r(withPen ? "pen-up" : "drag-end");
	const bc = r("before-contact"), cd = r("contact-drag");
	const travel = round1((b.noteTop ?? NaN) - (a.noteTop ?? NaN)) ?? NaN;
	const panTravel = round1(Math.hypot(b.panX - a.panX, b.panY - a.panY)) ?? NaN;
	const preTravel = round1((cd.noteTop ?? NaN) - (bc.noteTop ?? NaN)) ?? NaN;
	const spread = stroke && stroke.n > 0 ? round1((stroke.maxY ?? NaN) - (stroke.minY ?? NaN)) : null;
	const frameRed = frames !== null && (!((frames.maxTop ?? NaN) <= RED_PX) || !((frames.maxY ?? NaN) <= RED_PX));
	const red = !(Math.abs(travel) <= RED_PX) || !(panTravel <= RED_PX) || (spread !== null && !(spread <= RED_PX)) || frameRed;
	const glide = round1((r("settled").noteTop ?? NaN) - (b.noteTop ?? NaN));
	// eslint-disable-next-line no-console
	console.log(`PPFRAMES ${name} | pen down to pen up: ${frames ? `${frames.frames} frames, note scroll at most ${frames.maxTop} px from pen down, scroller top at most ${frames.maxY} px` : "no pen"} | after: the note moved ${glide} px from ${withPen ? "pen up" : "drag end"} to settled (record only)`);
	// eslint-disable-next-line no-console
	console.log(`PPRESULT ${name} | ${what} lands ${since} ms after the pan's lift | pen ${withPen} | contact's own drag moved the note ${preTravel} (window ${cd.window}, assist ${cd.assist}) | ${withPen ? "pen down" : "drag on"} top ${a.noteTop} pan ${a.panX},${a.panY} window ${a.window} -> ${withPen ? "pen up" : "drag end"} top ${b.noteTop} pan ${b.panX},${b.panY} window ${b.window} | travel ${travel}, pan ${panTravel}, stroke y spread ${spread} (points ${stroke?.n ?? "-"}: ${stroke?.x0},${stroke?.y0} -> ${stroke?.x1},${stroke?.y1}) | ${withPen ? (red ? "RED" : "GREEN") : "record"}`);
	console.log(`PPTOPS ${name} | ${cell.steps.map(x => `${x.step} ${x.read.noteTop} ${x.read.window}`).join(" ; ")}`); // eslint-disable-line no-console
	await finish(cell);
	if (!withPen) {
		expect.soft(Math.abs(travel) + Math.abs(preTravel), `${name}: the finger moves the note in the open window (the rig shows a native pan)`).toBeGreaterThanOrEqual(1);
		return;
	}
	expect.soft(red, `${name}: the page moves ${RED_PX} px or less under the stroke (travel ${travel}, pan ${panTravel}, stroke y spread ${spread}, frames ${JSON.stringify(frames)})`).toBe(false);
}

it("rig control: canvas off, window open: a finger lands 300 ms after a finger pan lifts and drags, no pen: the note moves", async () => { await penOverContactCell("pp-finger-300-nopen", WINDOW_WAIT_MS, FINGER, false); }, 300_000);
it("window open: a finger lands 300 ms after a finger pan lifts and drags, the pen writes in the same pane: the page holds under the stroke", async () => { await penOverContactCell("pp-finger-300-pen", WINDOW_WAIT_MS, FINGER, true); }, 300_000);
it("window open: a palm lands 300 ms after a finger pan lifts and drags, the pen writes in the same pane: the page holds under the stroke", async () => { await penOverContactCell("pp-palm-300-pen", WINDOW_WAIT_MS, PALM, true); }, 300_000);
it("window open: a big palm (radius 48) lands 300 ms after a finger pan lifts and drags, the pen writes in the same pane: the page holds under the stroke", async () => { await penOverContactCell("pp-bigpalm-300-pen", WINDOW_WAIT_MS, BIG_PALM, true); }, 300_000);
it("control, window shut: a palm lands 1300 ms after a finger pan lifts and drags, the pen writes in the same pane: the page holds under the stroke", async () => { await penOverContactCell("pp-palm-1300-pen", SHUT_WAIT_MS, PALM, true); }, 300_000);
it("control, window shut: a finger lands 1300 ms after a finger pan lifts and drags, the pen writes in the same pane: the page holds under the stroke", async () => { await penOverContactCell("pp-finger-1300-pen", SHUT_WAIT_MS, FINGER, true); }, 300_000);

// ---- The hold with a scrollbar that takes room ----
// Headless Chromium hides scrollbars (Playwright passes --hide-scrollbars), so the cells above never see a bar take room and
// never read the hold's kept gutter. This cell runs in a browser launched without that switch, and counts only when the note's
// scrollbar takes room: else INVALID, never green. Readable line width off, so the text column is as wide as the scroller lets
// it be, and any change in the bar's room changes the column and the wrap. The filler lines are long, so drawn lines wrap and
// there are rows to read. Steps: a finger pan, its lift, a finger 300 ms later
// drags (a native pan in the open window), the pen hovers (the hold), the finger lifts and the pen goes (the hold ends).
// Read: the text column's width and the top of every wrapped row of every drawn line, from the text's own top, before the pen,
// while the hold stands, and once it has ended.
// RED = the column's width or any row's top moves GUTTER_PX or more: a finding, not fixed here.
const GUTTER_PX = 0.5;
const RELEASE_CAP_FRAMES = 120;
type Layout = { bar: number; colWidth: number; colLeft: number; overflowY: string; gutter: string; scrollTop: number; lines: Record<string, number[]> };

async function scrollbarHoldCell(name: string) {
	const shown = await chromium.launch({ headless: true, ignoreDefaultArgs: ["--hide-scrollbars"] });
	try {
		const cell = await open(name, "note", true, FILLER_LINES, { in: shown, readable: false, longLines: true });
		const layout = () => cell.page.evaluate(() => (window as any).ps.layout()) as Promise<Layout>;
		const pane = await cell.page.evaluate(() => (window as any).ps.pane()) as { left: number; top: number; width: number; height: number };
		const env = await cell.page.evaluate(() => (window as any).ps.env()) as { rangeY: number; rangeX: number };
		const opened = await layout();
		const invalid = async (why: string) => {
			console.log(`PPGUTTER ${name} | INVALID: ${why}`); // eslint-disable-line no-console
			await finish(cell);
			expect.fail(`${name}: INVALID, the cell does not count: ${why}`);
		};
		if (!(opened.bar > 0)) return await invalid(`the scrollbar takes no room (bar ${opened.bar} px)`);
		if (!(env.rangeY >= 1000)) return await invalid(`the note's scroll range ${env.rangeY} px, under 1000`);
		await cell.step("start");
		await cell.down(1, { x: pane.left + 600, y: pane.top + 620, ...FINGER });
		await cell.move({ 1: { x: 0, y: -PAN_PX } }, PAN_MOVES);
		for (let i = 0; i < HAND_HOLD_FRAMES; i++) await cell.send("touchMove");
		await cell.liftAll();
		await cell.step("pan-lift");
		await cell.page.evaluate(ms => (window as any).rec.waitSinceEnd(ms), WINDOW_WAIT_MS);
		await cell.page.evaluate(([n, cap]) => (window as any).ps.waitStill(n, cap), [STILL_FRAMES, STILL_CAP_MS]);
		await cell.step("before-contact");
		const bc = cell.steps[cell.steps.length - 1]!.read;
		if (bc.window !== "touch-linger") return await invalid(`the touch window is not open at the contact (${bc.window})`);
		await cell.down(2, { x: pane.left + 760, y: pane.top + 660, ...FINGER });
		await cell.move({ 2: { x: 0, y: -PRE_DRAG_PX } }, PRE_DRAG_MOVES);
		await cell.step("contact-drag");
		const before = await layout();
		await cell.penHoverOnce({ x: pane.left + 300, y: pane.top + 300 });
		await cell.penHoverOnce({ x: pane.left + 303, y: pane.top + 300 });
		await cell.frames(2);
		await cell.step("pen-near");
		const held = await layout();
		if (held.overflowY !== "hidden") return await invalid(`no hold seen at the pen (overflow-y "${held.overflowY}")`);
		await cell.liftAll();
		await cell.penAway();
		let after = await layout(), waited = 0;
		while (after.overflowY !== "" && waited < RELEASE_CAP_FRAMES) {
			await cell.frames(1);
			waited++;
			after = await layout();
		}
		await cell.step("released");
		const keys = Object.keys(before.lines).filter(k => k in held.lines && k in after.lines);
		let rows = 0, worst = 0, worstAt = "-";
		for (const k of keys) {
			const a = before.lines[k]!, h = held.lines[k]!, z = after.lines[k]!;
			for (let i = 0; i < Math.max(a.length, h.length, z.length); i++) {
				rows++;
				const d = Math.max(Math.abs((h[i] ?? NaN) - (a[i] ?? NaN)), Math.abs((z[i] ?? NaN) - (a[i] ?? NaN)));
				const move = Number.isNaN(d) ? Infinity : d;
				if (move > worst) { worst = move; worstAt = `${k} row ${i}: ${a[i]} / ${h[i]} / ${z[i]}`; }
			}
		}
		const wrapped = keys.filter(k => before.lines[k]!.length > 1).length;
		const widthMove = Math.max(Math.abs(held.colWidth - before.colWidth), Math.abs(after.colWidth - before.colWidth));
		const red = !(widthMove < GUTTER_PX) || !(worst < GUTTER_PX) || after.overflowY !== "";
		// eslint-disable-next-line no-console
		console.log(`PPGUTTER ${name} | bar ${before.bar} / ${held.bar} / ${after.bar} px (before / held / ended) | column width ${before.colWidth} / ${held.colWidth} / ${after.colWidth}, left ${before.colLeft} / ${held.colLeft} / ${after.colLeft} | overflow-y "${before.overflowY}" / "${held.overflowY}" / "${after.overflowY}" (ended after ${waited} frames), gutter "${before.gutter}" / "${held.gutter}" / "${after.gutter}" | scroll ${before.scrollTop} / ${held.scrollTop} / ${after.scrollTop} | lines ${keys.length} (wrapped ${wrapped}), rows ${rows}, worst row move ${worst} at ${worstAt} | ${wrapped === 0 ? "INVALID" : red ? "RED" : "GREEN"}`);
		await finish(cell);
		if (wrapped === 0) expect.fail(`${name}: INVALID, the cell does not count: no drawn line wraps, so no row can move`);
		expect(after.overflowY, `${name}: the hold ended within ${RELEASE_CAP_FRAMES} frames of the finger's lift and the pen's leave`).toBe("");
		expect.soft(widthMove, `${name}: the text column's width holds across the hold and its end (${before.colWidth} / ${held.colWidth} / ${after.colWidth})`).toBeLessThan(GUTTER_PX);
		expect.soft(worst, `${name}: every wrapped row's top holds across the hold and its end (worst ${worstAt})`).toBeLessThan(GUTTER_PX);
	} finally {
		await shown.close();
	}
}

it("a scrollbar that takes room: the text column's width and every wrapped row's top hold across the pen's hold and its end", async () => { await scrollbarHoldCell("pp-scrollbar-hold"); }, 300_000);

// ---- A pen that comes back while the hand is still down ----
// The hold starts only when the pen comes while the touch window is open (the guard not yet applied) and a touch is down; the
// first pen applies the guard, and the hold ends once the pen has been away for its bound ("pen-gone"), touch down or not. So
// a pen that comes back while the same touch still drags gets no new hold. This cell asks whether the page then moves under
// its stroke. Steps: a finger pan, its lift; a finger lands 300 ms later in the open window, drags, and keeps dragging to the
// end; stroke 1 (the hold seen); the pen goes away until the hold ends "pen-gone"; stroke 2; the finger lifts last.
// INVALID unless: the page can scroll; stroke 1's hold was seen; "pen-gone" came before stroke 2; the touch was down and
// moving through stroke 2.
// Judge: the page moves RED_PX or less under stroke 2, by the measure of the pen cells above (scroll, pan, the stroke's own
// y spread, and every frame's scroll and scroller top from pen down).
// Recorded, not judged: the page's move while the pen is away, and the guard's state at the pen's return.
// RED = a finding, not fixed here.
const AWAY_CAP_FRAMES = 150;
const AWAY_DRAG_PX = 2;
type HoldRead = { held: boolean | null; overflowY: string; touches: number | null; penDown: boolean | null };
type HoldRow = { at: string; why: string; was: boolean; now: boolean; t: number | null };

async function penReturnCell(name: string) {
	const cell = await open(name, "note", true, FILLER_LINES);
	const pane = await cell.page.evaluate(() => (window as any).ps.pane()) as { left: number; top: number; width: number; height: number };
	const invalid = async (why: string) => {
		console.log(`PPRETURN ${name} | INVALID: ${why}`); // eslint-disable-line no-console
		await finish(cell);
		expect.fail(`${name}: INVALID, the cell does not count: ${why}`);
	};
	const env = await cell.page.evaluate(() => (window as any).ps.env()) as { canvasMode: boolean | null; allowance: number | null; rangeX: number; rangeY: number };
	if (!(env.rangeY >= 1000 && env.rangeX === 0)) return await invalid(`the note's scroll range ${env.rangeY} x ${env.rangeX}, wanted 1000 or more by 0`);
	const forced = await cell.page.evaluate(px => (window as any).ps.force(px), FORCE_PX) as { before: number; after: number };
	if (!(Math.abs(forced.after - forced.before - FORCE_PX) < 0.6)) return await invalid(`a forced scroll of ${FORCE_PX} px moved the note ${forced.after - forced.before} px`);
	if (env.canvasMode !== false) return await invalid(`canvas mode ${env.canvasMode}`);
	if (env.allowance !== 0) return await invalid(`overscroll allowance ${env.allowance}`);
	if (!(await cell.page.evaluate(() => (window as any).ps.spyHold()))) return await invalid("no router to watch");
	const hold = () => cell.page.evaluate(() => (window as any).ps.hold()) as Promise<HoldRead>;
	const holds = () => cell.page.evaluate(() => (window as any).ps.holds.slice()) as Promise<HoldRow[]>;
	const last = () => cell.steps[cell.steps.length - 1]!.read;
	const lastStroke = () => cell.page.evaluate(() => (window as any).ps.lastStroke()) as Promise<StrokeRead>;
	await cell.step("start");
	await cell.down(1, { x: pane.left + 600, y: pane.top + 620, ...FINGER });
	await cell.move({ 1: { x: 0, y: -PAN_PX } }, PAN_MOVES);
	for (let i = 0; i < HAND_HOLD_FRAMES; i++) await cell.send("touchMove");
	await cell.liftAll();
	await cell.step("pan-lift");
	await cell.page.evaluate(ms => (window as any).rec.waitSinceEnd(ms), WINDOW_WAIT_MS);
	await cell.page.evaluate(([n, cap]) => (window as any).ps.waitStill(n, cap), [STILL_FRAMES, STILL_CAP_MS]);
	await cell.step("before-contact");
	if (last().window !== "touch-linger") return await invalid(`the touch window is not open at the contact (${last().window})`);
	await cell.down(2, { x: pane.left + 760, y: pane.top + 660, ...FINGER });
	await cell.move({ 2: { x: 0, y: -PRE_DRAG_PX } }, PRE_DRAG_MOVES);
	await cell.step("contact-drag");
	// The contact's next drag step; it takes one with every frame the pen is near, down or away, so it never stops.
	const dragStep = async (px = WRITE_DRAG_PX / STROKE_MOVES) => { const c = cell.live.get(2)!; cell.live.set(2, { ...c, y: c.y - px }); await cell.send("touchMove"); };
	// One stroke as in the pen cells above, the contact dragging all through: hover twice, land, write level, lift.
	const stroke = async (tag: string, p0: Pt) => {
		const before = await lastStroke();
		await dragStep();
		await cell.penHoverOnce({ x: p0.x - 6, y: p0.y });
		await dragStep();
		await cell.penHoverOnce({ x: p0.x - 3, y: p0.y });
		await cell.step(`${tag}-pen-near`);
		const near = await hold();
		await penPress(cell.cdp, p0.x, p0.y);
		await cell.frames(1);
		await cell.step(`${tag}-pen-down`);
		const down = await hold();
		await cell.page.evaluate(() => (window as any).ps.watchFrames());
		for (let i = 1; i <= STROKE_MOVES; i++) {
			await dragStep();
			await penMove(cell.cdp, p0.x + i * STROKE_DX, p0.y);
			await cell.frames(1);
		}
		await cell.step(`${tag}-pen-wrote`);
		const wrote = await hold();
		await penRelease(cell.cdp, p0.x + STROKE_MOVES * STROKE_DX, p0.y);
		await cell.frames(2);
		await cell.step(`${tag}-pen-up`);
		const frames = await cell.page.evaluate(() => (window as any).ps.stopFrames()) as { frames: number; maxTop: number | null; maxY: number | null };
		const s = await lastStroke();
		return { near, down, wrote, frames, stroke: s, added: s.count - before.count };
	};
	const s1 = await stroke("s1", { x: pane.left + 300, y: pane.top + 300 });
	const s1Held = (await holds()).some(h => h.at === "hold" && h.now) && (s1.near.held === true || s1.down.held === true);
	// The pen goes off the page; the contact keeps dragging a frame at a time until the hold ends as "pen-gone".
	await cell.penAway();
	await cell.step("pen-away");
	let away = 0, gone: HoldRow | undefined;
	while (away < AWAY_CAP_FRAMES && !gone) {
		await dragStep(AWAY_DRAG_PX);
		away++;
		gone = (await holds()).find(h => h.at === "release" && h.was && h.why === "pen-gone");
	}
	await cell.step("pen-gone");
	const afterGone = await hold();
	const s2 = await stroke("s2", { x: pane.left + 300, y: pane.top + 360 });
	const rows = await holds();
	const movesInS2 = cell.steps.filter(x => x.step === "s2-pen-down" || x.step === "s2-pen-wrote").flatMap(x => x.touch).filter((t: any) => t.type === "touchmove").length;
	await cell.liftAll();
	await cell.penAway();
	await cell.step("contact-up");
	await cell.frames(30);
	await cell.step("settled");
	const r = (s: string) => cell.steps.find(x => x.step === s)!.read;
	const a = r("s2-pen-down"), b = r("s2-pen-up"), ret = r("s2-pen-near");
	const travel = round1((b.noteTop ?? NaN) - (a.noteTop ?? NaN)) ?? NaN;
	const panTravel = round1(Math.hypot(b.panX - a.panX, b.panY - a.panY)) ?? NaN;
	const spread = s2.stroke.n > 0 && s2.added === 1 ? round1((s2.stroke.maxY ?? NaN) - (s2.stroke.minY ?? NaN)) : null;
	const frameRed = !((s2.frames.maxTop ?? NaN) <= RED_PX) || !((s2.frames.maxY ?? NaN) <= RED_PX);
	const red = !(Math.abs(travel) <= RED_PX) || !(panTravel <= RED_PX) || (spread !== null && !(spread <= RED_PX)) || frameRed;
	const awayMove = round1((r("pen-gone").noteTop ?? NaN) - (r("s1-pen-up").noteTop ?? NaN));
	const gapMove = round1((ret.noteTop ?? NaN) - (r("pen-gone").noteTop ?? NaN));
	const s1Travel = round1((r("s1-pen-up").noteTop ?? NaN) - (r("s1-pen-down").noteTop ?? NaN));
	const premise = !s1Held ? `stroke 1's hold was not seen (near ${JSON.stringify(s1.near)}, down ${JSON.stringify(s1.down)})`
		: !gone ? `no "pen-gone" within ${AWAY_CAP_FRAMES} frames of the pen leaving`
		: !(s2.down.touches !== null && s2.down.touches > 0 && s2.wrote.touches !== null && s2.wrote.touches > 0) ? `the touch was not down through stroke 2 (router touches ${s2.down.touches} / ${s2.wrote.touches})`
		: !(movesInS2 >= STROKE_MOVES) ? `the touch did not move through stroke 2 (${movesInS2} touchmove rows, wanted ${STROKE_MOVES} or more)`
		: null;
	// eslint-disable-next-line no-console
	console.log(`PPRETURN ${name} | stroke 1: hold ${s1Held} (near ${s1.near.held}, down ${s1.down.held}, overflow-y "${s1.down.overflowY}"), note moved ${s1Travel}, strokes +${s1.added} | pen away: "pen-gone" after ${away} frames${gone ? ` at ${gone.t} ms` : " (none)"}, note moved ${awayMove} while away (record) and ${gapMove} more till the pen came back (record), hold after ${JSON.stringify(afterGone)} | pen back: window ${ret.window} guard ${ret.guard} touch-action ${ret.touchAction}, hold ${JSON.stringify(s2.near)} (record) | stroke 2: touches ${s2.down.touches} / ${s2.wrote.touches}, touchmove rows ${movesInS2}, top ${a.noteTop} -> ${b.noteTop}, travel ${travel}, pan ${panTravel}, stroke y spread ${spread} (strokes +${s2.added}, points ${s2.stroke.n}), frames ${JSON.stringify(s2.frames)} | holds ${JSON.stringify(rows.map(h => `${h.at} ${h.why} ${h.was}->${h.now} @${h.t}`))} | ${premise ? `INVALID: ${premise}` : red ? "RED" : "GREEN"}`);
	console.log(`PPTOPS ${name} | ${cell.steps.map(x => `${x.step} ${x.read.noteTop} ${x.read.window}`).join(" ; ")}`); // eslint-disable-line no-console
	if (premise) return await invalid(premise);
	await finish(cell);
	expect.soft(red, `${name}: the page moves ${RED_PX} px or less under stroke 2 (travel ${travel}, pan ${panTravel}, stroke y spread ${spread}, frames ${JSON.stringify(s2.frames)})`).toBe(false);
}

it("the pen comes back after its hold ended while the same touch still drags: the page holds under the second stroke", async () => { await penReturnCell("pp-pen-return"); }, 300_000);
