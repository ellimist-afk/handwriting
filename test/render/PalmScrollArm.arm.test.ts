// Palm and second-contact arm at the tip: real touch through the app's listeners, page position recorded, nothing asserted about holding.
// Cells: (a) note: finger pan, lift, a palm lands at 300 ms (and at 1300 ms, past the 1000 ms window), the pen hovers.
// (a) window open: the same with the touch window read open after the pan's lift; every guard lift decision is recorded.
//     Its twins: a 10 px finger in place of the palm (the note must move), and a big palm (radius 48, past the palm size line).
// (a) hover first: pan, lift, the pen hovers in range, then the palm lands and drifts under the hover.
// (a) big palm cold: a radius 48 palm with no pan first and no pen.
// The hand: his two contacts (radii 32 and 42, 343 px apart) land in one frame, both orders, and close; canvas off with the touch
//     window open and shut, canvas on (its window does not open after a pan). The page, the pan and the zoom must not move. With a
//     palm resting, a 32 px finger 343 px from it drags: the page stays (window open and shut, canvas off; shut, canvas on).
//     The window-open cells hold at red too, so only the window-shut cells tell red from green.
// (b) PDF view: a finger scroll (or a pinch) under way, a second contact lands; the pinch also runs alone as its twin.
//     Each must ask no cancel the browser refuses; the painted page with fingers down and after the lift is recorded.
// Every touch event row keeps cancelable, whether a cancel was asked and refused, the caller, and its surface; every touch pointer down keeps its radius.
// Run: npx vitest run --config vitest.render.mts test/render/PalmScrollArm.arm.test.ts --reporter=default
// Env: HW_PS_COPIES=<dir> holds the copies the cells load (unset: every cell is skipped); HW_PS_OUT=<file> writes every cell as JSON;
// HW_PS_PICS=<dir> keeps a picture after every step.
import { afterAll, beforeAll, expect, it as vitestIt } from "vitest";
import { build } from "esbuild";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { chromium, type Browser, type CDPSession, type Page } from "playwright";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";
import { stylesCss } from "./harness";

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
import { overlayForPath } from "../../src/inline/InkOverlay";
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
	env() {
		const o: any = overlayForPath(PATH), r = o?.router, s = sc();
		return { canvasMode: o?.canvasMode ?? null, allowance: r?.cb?.overscrollAllowancePx?.() ?? null, nativeWindow: r?.manip?.nativeWindow ?? null, window: r?.manip?.current ?? null,
			trust: palmRadiusTrustworthy(navigator), palmSizePx: PALM_SIZED_RADIUS_PX, rangeX: s.scrollWidth - s.clientWidth, rangeY: s.scrollHeight - s.clientHeight };
	},
	force(px: number) { const s = sc(), a = s.scrollTop; s.scrollTop = a + px; return { before: fin(a), after: fin(s.scrollTop) }; },
	pane() { const b = sc().getBoundingClientRect(); return { left: fin(b.left), top: fin(b.top), width: fin(b.width), height: fin(b.height) }; },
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

// Plain lines appended after his text when a cell needs the note to scroll with the canvas off (rig text, no ink).
const filler = (lines: number) => lines ? "\n\n" + Array.from({ length: lines }, (_, i) => `Filler line ${i + 1} so the note can scroll.`).join("\n") : "";
const FILLER_LINES = 200;

async function open(name: string, kind: "note" | "pdf", canvasOff = false, fillerLines = 0): Promise<Cell> {
	const context = await browser.newContext(kind === "note" ? { viewport: { width: 1600, height: 900 }, deviceScaleFactor: 2, hasTouch: true }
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
		const m = await page.evaluate(o => (window as any).mj.mount(o), { noteText: noteText + filler(fillerLines), sidecar, pageId: PAGE_ID, paneW: PANE.w, paneH: PANE.h, readable: true, caretLine: null,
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

// (a) Note: finger pan up, lift, palm lands at `at` ms after the lift and drifts, pen hovers, palm lifts.
async function noteCell(name: string, at: number) {
	const cell = await open(name, "note");
	const pane = await cell.page.evaluate(() => (window as any).ps.pane()) as { left: number; top: number; width: number; height: number };
	await cell.control("note", "force");
	await cell.step("start");
	await cell.down(1, { x: pane.left + 600, y: pane.top + 620, ...FINGER });
	await cell.move({ 1: { x: 0, y: -PAN_PX } }, PAN_MOVES);
	await cell.step("pan-moved");
	await cell.liftAll();
	await cell.step("pan-lift");
	const waited = await cell.page.evaluate(ms => (window as any).rec.waitSinceEnd(ms), at);
	await cell.down(2, { x: pane.left + 760, y: pane.top + 660, ...PALM });
	await cell.step(`palm-down-${Math.round(waited)}ms`);
	await cell.move({ 2: { x: 0, y: DRIFT_PX } }, DRIFT_MOVES);
	await cell.step("palm-drift");
	await cell.penHover({ x: pane.left + 400, y: pane.top + 300 });
	await cell.step("pen-hover");
	await cell.liftAll();
	await cell.penAway();
	await cell.step("palm-up");
	await cell.frames(30);
	await cell.step("settled");
	await finish(cell);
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

// (a) window open, canvas off: as noteCell with the canvas off, on his note with plain filler lines after his text so it can scroll.
// Hard checks first: the note's range (rangeY 1000 or more, rangeX 0), the forced scroll reads back 80, canvas mode false and
// allowance 0 at open, the lift's end check false and the guard touch-linger at the pan's lift, touch-linger again before the
// contact lands. The contact: the palm, a 10 px finger (the control: the note moves, the guard is touch-open, assist off), or a big
// palm. Canvas on (canvasOff false, his note as it is): the same pan; the guard must re-arm at the pan's lift, and the cell ends there.
async function windowOpenCell(name: string, at: number, contact: { rx: number; ry: number } = PALM, canvasOff = true) {
	const what = contact === FINGER ? "finger" : "palm";
	const cell = await open(name, "note", canvasOff, canvasOff ? FILLER_LINES : 0);
	const pane = await cell.page.evaluate(() => (window as any).ps.pane()) as { left: number; top: number; width: number; height: number };
	// A failed hard check records the cell first, then fails.
	const hard = async (where: string, label: string, got: unknown, want: unknown, ok = JSON.stringify(got) === JSON.stringify(want)) => {
		if (ok) return false;
		console.log(`PSHARD ${name} | ${where}: ${label} ${JSON.stringify(got)}, wanted ${JSON.stringify(want)}`); // eslint-disable-line no-console
		await finish(cell);
		expect(got, `${name}: ${label} at ${where}`).toEqual(want);
		return true;
	};
	const env = await cell.page.evaluate(() => (window as any).ps.env()) as { canvasMode: boolean | null; allowance: number | null; rangeX: number; rangeY: number };
	if (canvasOff && await hard("open", "the note's scroll range", { rangeY: env.rangeY, rangeX: env.rangeX }, { rangeY: ">= 1000", rangeX: 0 },
		env.rangeY >= 1000 && env.rangeX === 0)) return;
	await cell.control("note", "force");
	const forced = cell.controls[cell.controls.length - 1]!;
	if (canvasOff && await hard("open", "the forced scroll", Math.round((forced.after - forced.before) * 10) / 10, FORCE_PX)) return;
	const lifts = await watch(cell, name, contact === BIG_PALM);
	const guard = () => cell.steps[cell.steps.length - 1]!.read.window;
	if (await hard("open", "canvas mode", env.canvasMode, !canvasOff)) return;
	if (canvasOff && await hard("open", "overscroll allowance", env.allowance, 0)) return;
	await cell.step("start");
	await cell.down(1, { x: pane.left + 600, y: pane.top + 620, ...FINGER });
	await cell.move({ 1: { x: 0, y: -PAN_PX } }, PAN_MOVES);
	await cell.step("pan-moved");
	await cell.liftAll();
	await cell.step("pan-lift");
	const ends = (await lifts("pan-lift")).filter(l => l.at === "liftAgainstAnEnd").map(l => l.value);
	if (!canvasOff) {
		if (await hard("pan-lift", "the guard", guard(), "armed")) return;
		await finish(cell);
		return;
	}
	if (await hard("pan-lift", "the lift's end check", ends, [false])) return;
	if (await hard("pan-lift", "the guard", guard(), "touch-linger")) return;
	await cell.page.evaluate(ms => (window as any).rec.waitSinceEnd(ms), at);
	await cell.step(`before-${what}`);
	if (await hard(`before-${what}`, "the guard", guard(), "touch-linger")) return;
	await cell.down(2, { x: pane.left + 760, y: pane.top + 660, ...contact });
	await cell.step(`${what}-down`);
	await cell.move({ 2: { x: 0, y: DRIFT_PX } }, DRIFT_MOVES);
	await cell.step(`${what}-drift`);
	await cell.penHover({ x: pane.left + 400, y: pane.top + 300 });
	await cell.step("pen-hover");
	await cell.liftAll();
	await cell.penAway();
	await cell.step(`${what}-up`);
	await lifts(`${what}-up`);
	await cell.frames(30);
	await cell.step("settled");
	// Every contact: how far the note and the pan went under it (a palm records only). Printed before finish, so a red keeps the row.
	const r = (s: string) => cell.steps.find(x => x.step === s)!.read;
	const b = r(`before-${what}`), d = r(`${what}-down`), m = r(`${what}-drift`), u = r(`${what}-up`);
	const moved = Math.round(((m.noteTop ?? NaN) - (b.noteTop ?? NaN)) * 10) / 10;
	// eslint-disable-next-line no-console
	console.log(`PSTWIN ${name} | ${what} | note top ${b.noteTop} -> ${m.noteTop} -> up ${u.noteTop}, moved ${moved} | pan y ${b.panY} -> ${m.panY} -> up ${u.panY} | window at down ${d.window}, at drift ${m.window} | assist at down ${d.assist}, at drift ${m.assist}`);
	const from = cell.steps.findIndex(x => x.step === "pan-lift");
	// eslint-disable-next-line no-console
	console.log(`PSTOPS ${name} | ${cell.steps.slice(from).map(x => `${x.step} top ${x.read.noteTop} ${x.read.window}`).join(" ; ")}`);
	await finish(cell);
	if (contact !== FINGER) return;
	// The control: a finger in the open window must scroll the note natively, or the rig cannot show a browser scroll at all.
	expect.soft(Math.abs(moved), `${name}: the finger moves the note`).toBeGreaterThanOrEqual(1);
	expect.soft([d.window, m.window], `${name}: the guard is touch-open under the finger`).toEqual(["touch-open", "touch-open"]);
	expect.soft([d.assist, m.assist], `${name}: assist is off under the finger`).toEqual([false, false]);
}

// (a) hover first: finger pan, lift, the pen hovers in range, then the palm lands and drifts with the pen still hovering. Records only.
async function hoverFirstCell(name: string) {
	const cell = await open(name, "note");
	const pane = await cell.page.evaluate(() => (window as any).ps.pane()) as { left: number; top: number; width: number; height: number };
	await cell.control("note", "force");
	const lifts = await watch(cell, name, false);
	const pen = { x: pane.left + 400, y: pane.top + 300 };
	await cell.step("start");
	await cell.down(1, { x: pane.left + 600, y: pane.top + 620, ...FINGER });
	await cell.move({ 1: { x: 0, y: -PAN_PX } }, PAN_MOVES);
	await cell.step("pan-moved");
	await cell.liftAll();
	await cell.step("pan-lift");
	await lifts("pan-lift");
	await cell.penHover(pen);
	await cell.step("pen-hover");
	// A hover sample right before the palm, so the pen is still in range when it lands; one more after every drift move.
	await cell.penHoverOnce({ x: pen.x + HOVER_MOVES * 3, y: pen.y });
	await cell.down(2, { x: pane.left + 760, y: pane.top + 660, ...PALM });
	await cell.step("palm-down");
	for (let i = 1; i <= DRIFT_MOVES; i++) {
		await cell.move({ 2: { x: 0, y: DRIFT_PX / DRIFT_MOVES } }, 1);
		await cell.penHoverOnce({ x: pen.x + (HOVER_MOVES + i) * 3, y: pen.y });
	}
	await cell.step("palm-drift");
	await cell.liftAll();
	await cell.penAway();
	await cell.step("palm-up");
	await lifts("palm-up");
	await cell.frames(30);
	await cell.step("settled");
	await finish(cell);
}

// (a) big palm cold: no pan first, the guard armed, no pen; a big palm lands and drifts up (the note may start at its top). Records only.
async function bigPalmColdCell(name: string) {
	const cell = await open(name, "note");
	const pane = await cell.page.evaluate(() => (window as any).ps.pane()) as { left: number; top: number; width: number; height: number };
	await cell.control("note", "force");
	const lifts = await watch(cell, name, true);
	await cell.step("start");
	await cell.down(2, { x: pane.left + 760, y: pane.top + 660, ...BIG_PALM });
	await cell.step("palm-down");
	await cell.move({ 2: { x: 0, y: -DRIFT_PX } }, DRIFT_MOVES);
	await cell.step("palm-drift");
	await cell.liftAll();
	await cell.step("palm-up");
	await lifts("palm-up");
	await cell.frames(30);
	await cell.step("settled");
	await finish(cell);
}

// (b): finger 1 scrolls up (or fingers 1 + 2 pinch in); the next contact lands mid-gesture and drifts; all lift.
// His hand: the finger and the palm where they landed in his report (pane px), radii 32 and 42, 343 px apart, and how far each closed.
const HIS_FINGER = { x: 396, y: 362.5, rx: 31.5, ry: 32 };
const HIS_PALM = { x: 375.5, y: 705, rx: 21.5, ry: 42 };
const HIS_CLOSE = { finger: { x: 22, y: 100.5 }, palm: { x: -3.5, y: -145 } };
const WINDOW_WAIT_MS = 300;
// The pan's glide is over once the note's scroll holds for STILL_FRAMES frames; the lift's re-arm (1000 ms) must not come first.
const STILL_FRAMES = 6;
const STILL_CAP_MS = 550;
// The window-open pan ends with the finger held still this many frames before it lifts, so the lift leaves no glide.
const HAND_HOLD_FRAMES = 12;
// Inside a hand's reach: a palm rests, a 32 px finger lands 343 px from it and drags 100 px up.
const REACH_GAP_PX = 343;
// Window shut, his pair: the note starts scrolled down, so his finger's 100.5 px drag down has room to move it.
const SHUT_START_PX = 600;
const ROOM_ABOVE_MIN_PX = 150;

// The hand on the note. Window open (canvas off, long note): a finger pan, held still before it lifts, leaves the touch window
// open; 300 ms after the lift, once the note is still and the window still open, the hand lands. Window shut: no pan first,
// the guard armed; for his pair the note starts 600 px down (at least 150 px of room above is checked first). The pair lands
// in one frame, in `order`, closes, and lifts. Checked: the page, the pan and the zoom do not move; no cancel the browser
// refused; no intervention line. With the window open the palm-size rule also keeps the pair still, so those two hold at red.
// `reach`: a palm lands and rests at the pane's lower left, a 32 px finger lands 343 px from it and drags 100 px up; the page,
// the pan and the zoom do not move. Window open: the finger lands first, alone, then the palm; before the drag the window must
// still be open and the finger's start must be cancelable and not prevented. In this rig no finger drag moves the note with the
// window open, so the window-open `reach` cell holds at red too.
// For `reach` the refused cancels and intervention lines are a record (older calls in the same listener).
async function handCell(name: string, order: "finger first" | "palm first" | "reach", windowOpen: boolean, canvasOff: boolean) {
	const cell = await open(name, "note", canvasOff, canvasOff ? FILLER_LINES : 0);
	const pane = await cell.page.evaluate(() => (window as any).ps.pane()) as { left: number; top: number; width: number; height: number };
	const hard = async (where: string, label: string, got: unknown, want: unknown, ok = JSON.stringify(got) === JSON.stringify(want)) => {
		if (ok) return false;
		console.log(`PSHARD ${name} | ${where}: ${label} ${JSON.stringify(got)}, wanted ${JSON.stringify(want)}`); // eslint-disable-line no-console
		await finish(cell);
		expect(got, `${name}: ${label} at ${where}`).toEqual(want);
		return true;
	};
	const env = await cell.page.evaluate(() => (window as any).ps.env()) as { canvasMode: boolean | null; rangeX: number; rangeY: number };
	if (canvasOff && await hard("open", "the note's scroll range", { rangeY: env.rangeY, rangeX: env.rangeX }, { rangeY: ">= 1000", rangeX: 0 },
		env.rangeY >= 1000 && env.rangeX === 0)) return;
	await cell.control("note", "force");
	if (await hard("open", "canvas mode", env.canvasMode, !canvasOff)) return;
	await watch(cell, name, true);
	const guard = () => cell.steps[cell.steps.length - 1]!.read.window;
	if (!windowOpen && (order === "finger first" || order === "palm first")) {
		const f = await cell.page.evaluate(px => (window as any).ps.force(px), SHUT_START_PX) as { before: number; after: number };
		await cell.frames(5);
		const top = (await cell.read()).noteTop ?? NaN;
		console.log(`PSSTART ${name} | forced ${SHUT_START_PX} px | read ${f.before} -> ${top}`); // eslint-disable-line no-console
		if (await hard("start", "room above the note for his finger's drag", top >= ROOM_ABOVE_MIN_PX, true)) return;
	}
	await cell.step("start");
	if (windowOpen) {
		await cell.down(9, { x: pane.left + 600, y: pane.top + 620, rx: 5, ry: 5 });
		await cell.move({ 9: { x: 0, y: -PAN_PX } }, PAN_MOVES);
		for (let i = 0; i < HAND_HOLD_FRAMES; i++) await cell.send("touchMove");
		await cell.step("pan-held");
		await cell.liftAll();
		await cell.step("pan-lift");
		if (await hard("pan-lift", "the guard", guard(), "touch-linger")) return;
		await cell.page.evaluate(ms => (window as any).rec.waitSinceEnd(ms), WINDOW_WAIT_MS);
		const still = await cell.page.evaluate(([n, cap]) => (window as any).ps.waitStill(n, cap), [STILL_FRAMES, STILL_CAP_MS]) as { still: boolean; ms: number; frames: number; startTop: number; top: number };
		console.log(`PSSTILL ${name} | still ${still.still} after ${still.ms} ms more, ${still.frames} frames | note top ${still.startTop} -> ${still.top} | since lift ${await cell.page.evaluate(() => (window as any).rec.sinceEnd())} ms`); // eslint-disable-line no-console
		if (await hard("before-hand", "the note still before the hand", still.still, true)) return;
	}
	await cell.step("before-hand");
	if (windowOpen) {
		const since = cell.steps[cell.steps.length - 1]!.sinceLift;
		if (await hard("before-hand", `the touch window still open (${since} ms since lift)`, guard(), "touch-linger")) return;
	} else if (await hard("before-hand", "the guard", guard(), "armed")) return;
	const finger = { x: pane.left + HIS_FINGER.x, y: pane.top + HIS_FINGER.y, rx: HIS_FINGER.rx, ry: HIS_FINGER.ry };
	const palm = { x: pane.left + HIS_PALM.x, y: pane.top + HIS_PALM.y, rx: HIS_PALM.rx, ry: HIS_PALM.ry };
	const palmRest = { ...palm, x: pane.left + 100, y: pane.top + 700 };
	const fingerAt = { ...finger, x: pane.left + 100 + REACH_GAP_PX, y: pane.top + 700 };
	if (order === "reach" && windowOpen) {
		// Window open: the finger lands first, alone; then the palm lands and rests; then the finger drags.
		await cell.down(1, fingerAt);
		await cell.step("finger-down");
		const start = cell.steps[cell.steps.length - 1]!.touch.filter((t: any) => t.type === "touchstart");
		await cell.down(2, palmRest);
		await cell.step("hand-down");
		const since = cell.steps[cell.steps.length - 1]!.sinceLift, w = guard();
		if (await hard("hand-down", `the touch window still open (${w}, ${since} ms since lift)`, w === "touch-open" || w === "touch-linger", true)) return;
		if (await hard("finger-down", "the finger's start row: one, cancelable, not prevented", start.map((t: any) => ({ cancelable: t.cancelable, prevented: t.prevented })),
			[{ cancelable: true, prevented: false }])) return;
		await cell.move({ 1: { x: 0, y: -100 } }, DRIFT_MOVES);
	} else if (order === "reach") {
		await cell.down(2, palmRest);
		await cell.down(1, fingerAt);
		await cell.step("hand-down");
		await cell.move({ 1: { x: 0, y: -100 } }, DRIFT_MOVES);
	} else {
		// One frame: both contacts in one touchStart, in this order.
		for (const [id, c] of order === "finger first" ? [[1, finger], [2, palm]] as const : [[2, palm], [1, finger]] as const) cell.live.set(id, c);
		await cell.send("touchStart");
		await cell.step("hand-down");
		await cell.move({ 1: HIS_CLOSE.finger, 2: HIS_CLOSE.palm }, DRIFT_MOVES);
	}
	await cell.step("hand-closed");
	await cell.liftAll();
	await cell.step("hand-up");
	await cell.frames(30);
	await cell.step("settled");
	const r = (s: string) => cell.steps.find(x => x.step === s)!.read;
	const b = r("before-hand"), d = r("hand-down"), c = r("hand-closed"), s = r("settled");
	// eslint-disable-next-line no-console
	console.log(`PSHAND ${name} | ${order} | window ${windowOpen ? "open" : "shut"}, canvas ${canvasOff ? "off" : "on"} | note top ${b.noteTop} -> down ${d.noteTop} -> closed ${c.noteTop} -> settled ${s.noteTop} | pan ${b.panX},${b.panY} -> ${s.panX},${s.panY} | zoom ${b.zoom} -> ${s.zoom}, pinch scale ${b.pinchScale} -> ${s.pinchScale} | window at down ${d.window}, closed ${c.window} | assist at down ${d.assist}, closed ${c.assist}`);
	const { refused, interventions } = await finish(cell);
	if (order === "reach") {
		console.log(`PSRECORD ${name} | refused cancels ${refused} | intervention lines ${interventions}`); // eslint-disable-line no-console
	} else {
		expect.soft(refused, `${name}: no cancel the browser refused`).toBe(0);
		expect.soft(interventions, `${name}: no intervention line`).toBe(0);
	}
	expect.soft([c.noteTop, s.noteTop], `${name}: the page did not move, closed and settled`).toEqual([b.noteTop, b.noteTop]);
	expect.soft([s.panX, s.panY], `${name}: the pan did not move`).toEqual([b.panX, b.panY]);
	expect.soft([s.zoom, s.pinchScale], `${name}: the zoom did not change`).toEqual([b.zoom, b.pinchScale]);
}

// alone: the pinch with no further contact, the twin of the palm-during-pinch row.
// Checked: no cancel asked of a touch that cannot be cancelled, and no browser refusal line. The painted page is recorded, not checked.
async function secondContactCell(name: string, where: "pdf", second: { rx: number; ry: number }, opts: { pinch?: boolean; alone?: boolean } = {}) {
	const cell = await open(name, where);
	const box = { left: 100, top: 20, width: 1000, height: 860 };
	await cell.controlPdf();
	const c = { x: box.left + box.width / 2, y: box.top + box.height * 0.7 };
	await cell.step("start");
	await cell.down(1, { x: c.x - 100, y: c.y, ...FINGER });
	if (opts.pinch) {
		await cell.down(2, { x: c.x + 100, y: c.y, ...FINGER });
		await cell.move({ 1: { x: 40, y: 0 }, 2: { x: -40, y: 0 } }, 10);
		await cell.step("pinch-under-way");
	} else {
		await cell.move({ 1: { x: 0, y: -100 } }, 10);
		await cell.step("scroll-under-way");
	}
	const id = opts.pinch ? 3 : 2;
	if (!opts.alone) {
		await cell.down(id, { x: c.x + 120, y: c.y + 60, ...second });
		await cell.step(opts.pinch ? "third-down" : "second-down");
	}
	const third: Record<number, Pt> = opts.alone ? {} : { 3: { x: 0, y: DRIFT_PX } };
	await cell.move(opts.pinch ? { 1: { x: 30, y: 0 }, 2: { x: -30, y: 0 }, ...third } : { 1: { x: 0, y: -100 }, 2: { x: 0, y: DRIFT_PX } }, 10);
	await cell.step("all-moved");
	// The painted page with the fingers still down, against where it lands: settled, and 30 frames later (past the lift's ease).
	const down = await cell.paint("all-moved", c);
	await cell.liftAll();
	await cell.step("lift");
	await cell.frames(30);
	await cell.step("settled");
	const settled = await cell.paint("settled", c, down.page);
	await cell.frames(30);
	const later = await cell.paint("settled+30", c, down.page);
	const counts = await finish(cell);
	for (const [to, p] of [["settled", settled], ["settled+30", later]] as const) {
		const w = down.width && p.width ? Math.round(((p.width - down.width) / down.width) * 1000) / 10 : NaN;
		const dx = Math.round(((p.left ?? NaN) - (down.left ?? NaN)) * 10) / 10, dy = Math.round(((p.top ?? NaN) - (down.top ?? NaN)) * 10) / 10;
		const over = !(Math.abs(w) <= 1 && Math.abs(dx) <= 1 && Math.abs(dy) <= 1);
		console.log(`PSJUMP ${name} | page ${down.page}, fingers down -> ${to} | width ${w}% | left ${dx} px | top ${dy} px | over 1 px or 1%: ${over ? "yes" : "no"}`); // eslint-disable-line no-console
	}
	expect.soft(counts.refused, `${name}: no cancel is asked of a touch that cannot be cancelled`).toBe(0);
	expect.soft(counts.interventions, `${name}: no browser refusal line`).toBe(0);
}

it("(a) note: palm lands 300 ms after a finger pan lifts, pen hovers", async () => { await noteCell("a-palm-300ms", 300); }, 300_000);
it("(a) note: palm lands 1300 ms after a finger pan lifts, pen hovers", async () => { await noteCell("a-palm-1300ms", 1300); }, 300_000);
it("(b) PDF: a second finger lands while a finger scroll is under way", async () => { await secondContactCell("b-pdf-finger", "pdf", FINGER); }, 300_000);
it("(b) PDF: a palm lands while a finger scroll is under way", async () => { await secondContactCell("b-pdf-palm", "pdf", PALM); }, 300_000);
it("(b) PDF: a palm lands while a two-finger pinch is under way", async () => { await secondContactCell("b-pdf-pinch-palm", "pdf", PALM, { pinch: true }); }, 300_000);
it("(b) PDF: the same two-finger pinch alone, no third contact", async () => { await secondContactCell("b-pdf-pinch-alone", "pdf", PALM, { pinch: true, alone: true }); }, 300_000);
it("(a) note, canvas on, window: the guard re-arms at a finger pan's lift", async () => { await windowOpenCell("a-on-window-armed-300ms", 300, PALM, false); }, 300_000);
it("(a) note, canvas off, long note, window open: palm lands 300 ms after a finger pan lifts, pen hovers", async () => { await windowOpenCell("a-off-long-window-palm-300ms", 300); }, 300_000);
// Expected fail: red at this tip and at its base.
it.fails("(a) note, canvas off, long note, window open: a 10 px finger lands 300 ms after a finger pan lifts and moves the note", async () => { await windowOpenCell("a-off-long-window-finger-300ms", 300, FINGER); }, 300_000);
it("(a) note, canvas off, long note, window open: a big palm (radius 48) lands 300 ms after a finger pan lifts, pen hovers", async () => { await windowOpenCell("a-off-long-window-bigpalm-300ms", 300, BIG_PALM); }, 300_000);
it("(a) note, hover first: finger pan, lift, the pen hovers, a palm lands and drifts under the hover", async () => { await hoverFirstCell("a-hover-first"); }, 300_000);
it("(a) note, big palm cold: a big palm (radius 48) lands with no pan first and no pen", async () => { await bigPalmColdCell("a-bigpalm-cold"); }, 300_000);
it("hand: canvas off, window open, his pair lands finger first and closes: page, pan and zoom stay (still at red too, by the palm-size rule)", async () => { await handCell("hand-off-open-finger-first", "finger first", true, true); }, 300_000);
it("hand: canvas off, window open, his pair lands palm first and closes: page, pan and zoom stay (still at red too, by the palm-size rule)", async () => { await handCell("hand-off-open-palm-first", "palm first", true, true); }, 300_000);
it("hand: canvas off, window shut, his pair lands finger first and closes: page, pan and zoom stay", async () => { await handCell("hand-off-shut-finger-first", "finger first", false, true); }, 300_000);
it("hand: canvas off, window shut, his pair lands palm first and closes: page, pan and zoom stay", async () => { await handCell("hand-off-shut-palm-first", "palm first", false, true); }, 300_000);
it("hand: canvas on, window shut, his pair lands finger first and closes: page, pan and zoom stay", async () => { await handCell("hand-on-shut-finger-first", "finger first", false, false); }, 300_000);
it("hand: canvas on, window shut, his pair lands palm first and closes: page, pan and zoom stay", async () => { await handCell("hand-on-shut-palm-first", "palm first", false, false); }, 300_000);
it("hand: canvas off, window open, a 32 px finger lands, a palm lands 343 px from it and rests, the finger drags: page, pan and zoom stay (still at red too, no finger drag moves the note in the open window here)", async () => { await handCell("hand-off-open-reach-finger", "reach", true, true); }, 300_000);
it("hand: canvas off, window shut, a palm rests and a 32 px finger 343 px from it drags: page, pan and zoom stay", async () => { await handCell("hand-off-shut-reach-finger", "reach", false, true); }, 300_000);
it("hand: canvas on, window shut, a palm rests and a 32 px finger 343 px from it drags: page, pan and zoom stay", async () => { await handCell("hand-on-shut-reach-finger", "reach", false, false); }, 300_000);
