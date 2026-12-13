/**
 * A pin dropped, or Attach tapped, right after a pinch past the 800% ceiling, while the zoom still eases back to it.
 * Infinite Canvas on so the note zooms; three attached groups, the drop on g-word's pin.
 *
 * Cells: A, at 100% a mouse drags the pin onto a word. B, four pinches past the ceiling, lift and 1.5 s each, then the
 * same drag with a mouse, a pen and a finger. C, the zoom bar's + to the ceiling, then the mouse drag. D, the fourth
 * pinch lifted and the pin pressed at once, inside the ease (pen, finger, mouse), its ease sampled against a run with no
 * drop; D2 the same drag 1.5 s later, the pin scrolled into the pane first. Attach: a loose stroke selected, Attach tapped at 100% and at once after the fourth
 * lift. PIN_DROP_OUT=<file> appends one JSON line per cell.
 */
import { beforeAll, afterAll, it, expect } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { appendFileSync, readFileSync } from "node:fs";
import { chromium, type Browser, type BrowserContext, type CDPSession, type Page } from "playwright";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";
import { targetAt } from "../../src/inline/InkAttachments";
import { penMove, penPress, penRelease } from "./cdpPen";

const MINIMAL_CSS = readFileSync(fileURLToPath(new URL("./fixtures/minimal-9.0.2-theme.css", import.meta.url)), "utf8");
const PAGE_ID = "pindropheld-0001";
const FILL = ["Kilo lima mike november.", "Oscar papa quebec romeo.", "Sierra tango uniform victor.", "Whiskey xray yankee zulu.", "Golf hotel india juliett."];
const P1 = "Alpha bravo charlie delta. The chemist wrote benzene here.", P2 = "Then beside the ring she drew more.", P3 = "Paragraph target words.", P4 = "A last line with plain words.";
const TEXT = "A first line of the note.\n\n" + FILL.join("\n\n") + "\n\n" + P1 + "\n\n" + P2 + "\n\n" + P3 + "\n\n" + P4;
const at = (w: string) => TEXT.indexOf(w);
const GROUPS = [
	{ id: "g-word", target: targetAt(TEXT, at("benzene"), at("benzene") + 7, "range") },
	{ id: "g-long", target: targetAt(TEXT, at("beside the ring"), at("beside the ring") + 15, "range") },
	{ id: "g-para", target: targetAt(TEXT, at(P3), at(P3) + P3.length, "paragraph") },
];
const WIDE = 900;
/** Words a drop may aim at, first one in view wins; none is g-word's own word. */
const CANDIDATES = ["here", "wrote", "chemist", "note", "line", "first", "Then", "beside"].map((w) => ({ w, from: at(w), to: at(w) + w.length }));

const PAGE = `
import { EditorState } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { history, historyKeymap } from "@codemirror/commands";
import { Platform } from "obsidian";
import { inlineInk, inkOverlayExtension, setScrollExpansionEnabled, setInlineTool } from "../../src/inline/InkOverlay";
import { instances } from "../../src/inline/InkOverlayRegistry";
import { setPenInk } from "../../src/inline/PenInk";
import { markPenHardwareSeen } from "../../src/inline/PenToolsMode";
import { setMouseInk, mouseInkEnabled } from "../../src/inline/MouseInk";
import { attachPinsOf, pinHead, toggleAttach } from "../../src/inline/AttachDecoration";
import { nextZoomStep } from "../../src/inline/ZoomStep";
import { MAX_PINCH_SCALE, MIN_PINCH_SCALE } from "../../src/inline/PinchScale";
import { installObsidianDom } from "./obsidianDom";
import { editorInfoField } from "./iphoneObsidianStub";
import { parsePage } from "../../src/model/PageData";

Object.assign(Platform, { isMobile: false, isDesktop: true, isIosApp: false, isAndroidApp: false, isDesktopApp: true, isMobileApp: false, isPhone: false, isTablet: false, isWin: true });
installObsidianDom();
markPenHardwareSeen();
const ids = new Map(), sidecars = new Map();
inlineInk.attachHost({ readPageId: p => ids.get(p) ?? null, claimId: async (p, id) => { ids.set(p, id); return { pageId: id }; },
	loadSidecar: async id => (sidecars.has(id) ? parsePage(sidecars.get(id), id) : null), scheduleSidecar: () => {}, scheduleSidecarNow: async () => {}, notify: () => {} });
const frame = () => new Promise(r => requestAnimationFrame(() => r()));
const settle = async (n = 8) => { for (let i = 0; i < n; i++) await frame(); };
const measured = view => new Promise(res => view.requestMeasure({ read: () => null, write: () => res() }));
const quiet = async view => { await settle(8); await measured(view); await settle(8); };
const path = "PinDropHeld.md";
let p = null;
let lastTouchEnd = null;
window.addEventListener("touchend", e => { if (e.touches.length === 0) lastTouchEnd = e.timeStamp; }, { capture: true });
const drops = [];
let ease = null;

function installSizer(view) {
	const sizer = document.createElement("div"); sizer.className = "cm-sizer";
	const container = document.createElement("div"); container.className = "cm-contentContainer";
	view.contentDOM.parentElement.insertBefore(sizer, view.contentDOM); sizer.appendChild(container); container.appendChild(view.contentDOM);
	void view.scrollDOM.clientWidth;
}

async function openPane(text, width, height, top) {
	const pane = document.body.appendChild(document.createElement("div"));
	pane.className = "markdown-source-view mod-cm6";
	pane.style.cssText = "position:absolute;left:20px;top:" + top + "px;width:" + width + "px;height:" + height + "px;overflow:hidden";
	const view = new EditorView({ parent: pane, state: EditorState.create({ doc: text, extensions: [history(), keymap.of(historyKeymap), EditorView.lineWrapping,
		editorInfoField.init(() => ({ app: { commands: { executeCommandById: () => false }, vault: { getConfig: () => undefined } }, file: { path }, editor: {} })), inkOverlayExtension(),
		EditorView.theme({ "&": { width: "100%", height: height + "px" }, ".cm-scroller": { overflowY: "auto", overflowX: "hidden" } })] }) });
	installSizer(view);
	for (let i = 0; i < 200 && inlineInk.strokes(path).length === 0; i++) await settle(2);
	await settle(12); await measured(view); await settle(8);
	const overlay = [...instances].find(o => o.view === view);
	if (!overlay) throw new Error("no overlay for the pane");
	return { pane, view, overlay };
}

function worldToClient(w) {
	const o = p.overlay, r = o.router, s = o.camera.worldToScreen(w.x, w.y);
	r.refreshRect();
	return r.clientPointForSample({ x: s.x, y: s.y, pressure: 0.5, timestamp: 0, tiltX: 0, tiltY: 0 });
}
function clientToWorld(c) {
	const o = p.overlay, r = o.router;
	r.refreshRect();
	const s = r.sampleFrom({ clientX: c.x, clientY: c.y, pressure: 0.5, tiltX: 0, tiltY: 0, timeStamp: performance.now(), pointerType: "touch", width: 8, height: 8 });
	return o.camera.screenToWorld(s.x, s.y);
}
function targetOf(id) {
	const a = inlineInk.attachments(path).find(x => x.id === id);
	return a && a.target ? [a.target.from, a.target.to] : null;
}
function viewState() {
	const o = p.overlay, g = o.pinchGive, vs = o.getNoteViewportState(), now = performance.now();
	return { sinceLift: lastTouchEnd == null ? null : Math.round((now - lastTouchEnd) * 10) / 10, zoom: vs.zoom, scaleNow: o.pinchScaleNow, busy: vs.busy, held: o.pinchHeld(),
		ease: !!g, paused: !!(g && g.paused), measureHeld: !!o.measureHold, scroll: { left: p.view.scrollDOM.scrollLeft, top: p.view.scrollDOM.scrollTop } };
}
function inPane(c, inset) {
	const r = p.view.scrollDOM.getBoundingClientRect();
	return c.x >= r.left + inset && c.x <= r.right - inset && c.y >= r.top + inset && c.y <= r.bottom - inset;
}
/** Every frame's zoom from now until the zoom has let go the page and five frames more. */
function sampleEase() {
	const o = p.overlay, samples = [];
	let after = 0;
	ease = new Promise(res => {
		const tick = () => {
			samples.push({ scale: o.pinchScaleNow, zoom: o.getNoteViewportState().zoom, held: o.pinchHeld(), paused: !!(o.pinchGive && o.pinchGive.paused) });
			if (!o.pinchHeld() && !o.pinchGive) after++;
			if (after >= 5 || samples.length > 600) res(samples); else requestAnimationFrame(tick);
		};
		tick();
	});
}

window.arm = {
	async open(sidecar, pageId, text, mouseInk) {
		setPenInk(true); setScrollExpansionEnabled(true); setInlineTool("pen");
		setMouseInk(!!mouseInk);
		sidecars.set(pageId, sidecar); ids.set(path, pageId);
		p = await openPane(text, ${WIDE}, 700, 40);
		await quiet(p.view);
		p.view.focus();
		await quiet(p.view);
		const o = p.overlay, drop = o.dropAttachPin;
		o.dropAttachPin = function (id, w) {
			const rec = { id, w: { x: w.x, y: w.y }, state: viewState(), ret: null };
			drops.push(rec);
			rec.ret = drop.call(this, id, w);
			return rec.ret;
		};
		return true;
	},
	async quiet() { await quiet(p.view); return true; },
	async frame() { await frame(); return true; },
	mouseInk() { return mouseInkEnabled(); },
	read0() { return { recs: inlineInk.attachments(path).length, follows: inlineInk.attachments(path).map(a => p.overlay.lineAnchors.follow.followsText(a.id)), strokes: inlineInk.strokes(path).length }; },
	viewState() { return viewState(); },
	idle() { const r = p.overlay.router; return r.activePenId == null && r.touchPos.size === 0 && r.liveTouchIds.size === 0 && r.rearmTimer == null && !r.anyGateBlocksNewTouch(performance.now()); },
	async select(idsOf) { const o = p.overlay; o.selection.selectExactly(idsOf); o.redrawSelectionUI(); if (o.refreshStrip) o.refreshStrip(); await quiet(p.view); return [...o.selection.strokeIds].sort(); },
	pinPoint(id, input) {
		const o = p.overlay, pins = attachPinsOf(o, inlineInk.attachments(path), inlineInk.strokes(path), inlineInk.generation(path));
		const pin = pins.find(x => x.id === id);
		if (!pin) return { pins: pins.map(x => x.id), x: null, y: null, at: null, hit: null };
		const c = worldToClient(pinHead(pin.at, o.camera.snapshot.zoom, o.cssScale)), hit = o.attachPinAt(clientToWorld(c), input);
		return { pins: pins.map(x => x.id), x: c.x, y: c.y, at: { x: pin.at.x, y: pin.at.y }, hit: hit ? hit.id : null, inPane: inPane(c, 10) };
	},
	clientOf(w) { const c = worldToClient(w); return { x: c.x, y: c.y, inPane: inPane(c, 10) }; },
	wordInView(cands, head, exclude) {
		for (const c of cands) {
			if (exclude && c.from === exclude[0]) continue;
			const a = p.view.coordsAtPos(c.from), b = p.view.coordsAtPos(c.to);
			if (!a || !b) continue;
			const pt = { x: (a.left + b.right) / 2, y: (a.top + a.bottom) / 2 };
			if (!inPane(pt, 20)) continue;
			if (head && Math.hypot(pt.x - head.x, pt.y - head.y) < 24) continue;
			return { w: c.w, range: [c.from, c.to], x: pt.x, y: pt.y };
		}
		return null;
	},
	dragEnd(c, pinAt, t) {
		const cw = clientToWorld(c), tw = clientToWorld(t);
		return worldToClient({ x: cw.x + (tw.x - pinAt.x), y: cw.y + (tw.y - pinAt.y) });
	},
	snap(id) {
		return { state: viewState(), target: targetOf(id), ids: inlineInk.strokes(path).map(s => s.id).sort(), notices: (window.__notices || []).slice() };
	},
	attachments() { return inlineInk.attachments(path).map(a => ({ id: a.id, strokeIds: a.strokeIds.slice().sort(), target: a.target ? [a.target.from, a.target.to, a.target.kind] : null })); },
	drops() { return drops.slice(); },
	/** Read in one task right after a lift, no frame waited: the ease's sampling starts, then the pin, a word, the drag's end. */
	pressPlan(id, input, cands, exclude, sample) {
		if (sample) sampleEase();
		const state = viewState(), pin = this.pinPoint(id, input);
		const word = pin.x === null ? null : this.wordInView(cands, { x: pin.x, y: pin.y }, exclude);
		const end = pin.x === null || !word ? null : this.dragEnd({ x: pin.x, y: pin.y }, pin.at, { x: word.x, y: word.y });
		return { state, pin, word, end, target: targetOf(id) };
	},
	/** A pin off the pane's edge brought back in by the reader's own scroll, whole note px, then the overlay's sync waited. */
	async reveal(id, input) {
		const o = p.overlay, s = p.view.scrollDOM, before = this.pinPoint(id, input), from = { left: s.scrollLeft, top: s.scrollTop };
		const by = (v, lo, hi) => v < lo + 10 ? v - (lo + 40) : v > hi - 10 ? v - (hi - 40) : 0;
		let pin = before;
		for (let i = 0; i < 3 && pin.x !== null && !pin.inPane; i++) {
			const r = s.getBoundingClientRect(), k = o.pinchScaleNow, dx = by(pin.x, r.left, r.right), dy = by(pin.y, r.top, r.bottom);
			if (dx) s.scrollLeft = Math.max(0, Math.round(s.scrollLeft + dx / k));
			if (dy) s.scrollTop = Math.max(0, Math.round(s.scrollTop + dy / k));
			await quiet(p.view);
			for (let j = 0; j < 120 && !(o.lastSyncScrollLeft === s.scrollLeft && o.lastSyncScrollTop === s.scrollTop && !o.repaintQueued && o.panAnchorHold === null); j++) await frame();
			await quiet(p.view);
			pin = this.pinPoint(id, input);
		}
		return { before, from, to: { left: s.scrollLeft, top: s.scrollTop }, after: pin, state: viewState() };
	},
	easeStart() { sampleEase(); return viewState(); },
	async easeSamples() { const s = ease ? await ease : null; ease = null; return s; },
	/** The Attach button's tap, in one task: the state it found and what the tap answered. */
	attachTap() { const state = viewState(); return { state, ret: toggleAttach(p.overlay, inlineInk.attachments(path)) }; },
	async zoomBarToCeiling() {
		const o = p.overlay, steps = [];
		for (let i = 0; i < 40; i++) {
			const zoom = o.getNoteViewportState().zoom, next = nextZoomStep(zoom, 1, MIN_PINCH_SCALE, MAX_PINCH_SCALE);
			if (next === zoom) break;
			const ok = o.zoomNoteBy(next / zoom);
			steps.push({ zoom, next, ok });
			await quiet(p.view);
			for (let k = 0; k < 120 && o.getNoteViewportState().busy; k++) await settle(2);
			if (!ok) break;
		}
		return { steps, state: viewState(), max: MAX_PINCH_SCALE };
	},
};
`;

const PREP = `
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { inlineInk, inkOverlayExtension, setScrollExpansionEnabled, setInlineTool } from "../../src/inline/InkOverlay";
import { instances } from "../../src/inline/InkOverlayRegistry";
import { setPenInk } from "../../src/inline/PenInk";
import { markPenHardwareSeen } from "../../src/inline/PenToolsMode";
import { installObsidianDom } from "./obsidianDom";
import { editorInfoField } from "./iphoneObsidianStub";
import { Platform } from "obsidian";
Object.assign(Platform, { isMobile: false, isDesktop: true, isIosApp: false, isAndroidApp: false, isDesktopApp: true, isMobileApp: false, isPhone: false, isTablet: false, isWin: true });
installObsidianDom();
markPenHardwareSeen();
inlineInk.attachHost({ readPageId: () => "prep", claimId: async (_p, id) => ({ pageId: id }), loadSidecar: async () => null, scheduleSidecar: () => {}, scheduleSidecarNow: async () => {}, notify: () => {} });
const frame = () => new Promise(r => requestAnimationFrame(() => r()));
const settle = async (n = 8) => { for (let i = 0; i < n; i++) await frame(); };
window.prep = async (text, froms) => {
	setPenInk(true); setScrollExpansionEnabled(true); setInlineTool("pen");
	const pane = document.body.appendChild(document.createElement("div"));
	pane.className = "markdown-source-view mod-cm6";
	pane.style.cssText = "position:absolute;left:20px;top:40px;width:${WIDE}px;height:700px;overflow:hidden";
	const view = new EditorView({ parent: pane, state: EditorState.create({ doc: text, extensions: [EditorView.lineWrapping,
		editorInfoField.init(() => ({ app: { commands: { executeCommandById: () => false } }, file: { path: "PinDropHeld.md" }, editor: {} })), inkOverlayExtension(),
		EditorView.theme({ "&": { width: "100%", height: "700px" }, ".cm-scroller": { overflowY: "auto", overflowX: "hidden" } })] }) });
	const sizer = document.createElement("div"); sizer.className = "cm-sizer";
	const container = document.createElement("div"); container.className = "cm-contentContainer";
	view.contentDOM.parentElement.insertBefore(sizer, view.contentDOM); sizer.appendChild(container); container.appendChild(view.contentDOM);
	await settle(20);
	const overlay = [...instances].find(o => o.view === view);
	const refs = [];
	for (const f of froms) refs.push(await new Promise(res => view.requestMeasure({ read: () => overlay.followRefAt(f), write: res })));
	const sig = overlay.lineAnchors.sig;
	return { refs, sig: sig ? { width: sig.width, fontPx: sig.fontPx } : null };
};
`;

type Pt = { x: number; y: number };
type Prep = { refs: Pt[]; sig: { width: number; fontPx: number } };
type Input = "mouse" | "pen" | "touch";
type Pin = { pins: string[]; x: number | null; y: number | null; at: Pt | null; hit: string | null; inPane?: boolean };
type Word = { w: string; range: number[]; x: number; y: number };
type State = { sinceLift: number | null; zoom: number; scaleNow: number; busy: boolean; held: boolean; ease: boolean; paused: boolean; measureHeld: boolean; scroll: { left: number; top: number } };
type Sample = { scale: number; zoom: number; held: boolean; paused: boolean };

let browser: Browser, script: string, prep: Prep;
declare const process: { env: Record<string, string | undefined> };
const OUT = process.env.PIN_DROP_OUT;

async function bundle(contents: string, name: string): Promise<string> {
	const b = await build({ stdin: { contents, resolveDir: fileURLToPath(new URL(".", import.meta.url)), loader: "ts", sourcefile: name },
		bundle: true, write: false, format: "iife", platform: "browser", alias: { obsidian: fileURLToPath(new URL("./attachOrionObsidian.ts", import.meta.url)) } });
	return b.outputFiles[0]!.text;
}

async function newPage(content: string): Promise<{ context: BrowserContext; page: Page }> {
	const context = await browser.newContext({ viewport: { width: 1200, height: 800 }, deviceScaleFactor: 2, hasTouch: true });
	const page = await context.newPage();
	await page.setContent(`<!doctype html><body class="theme-dark" style="margin:0; --font-text-size:19px; --background-modifier-border:#777777"></body>`);
	await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS });
	await page.addStyleTag({ content: MINIMAL_CSS });
	await page.addScriptTag({ content });
	return { context, page };
}

beforeAll(async () => {
	script = await bundle(PAGE, "pinDropHeldPage.ts");
	const prepScript = await bundle(PREP, "pinDropHeldPrep.ts");
	browser = await chromium.launch({ headless: true });
	const { context, page } = await newPage(prepScript);
	try {
		prep = (await page.evaluate(([t, f]) => (window as any).prep(t, f), [TEXT, [...GROUPS.map((g) => g.target.from), at("wrote")]] as const)) as Prep;
	} finally { await context.close(); }
}, 180_000);
afterAll(async () => { await browser?.close(); });

const call = (p: Page, method: string, ...args: unknown[]) => p.evaluate(([m, a]) => (window as any).arm[m](...a), [method, args] as const);
const nextFrame = (p: Page) => call(p, "frame");

/** Four strokes of group `gi` just right of its word's start. */
function strokesOf(gi: number) {
	const ref = prep.refs[gi]!, out: Array<{ id: string; tool: string; color: string; width: number; createdAt: number; pts: number[] }> = [];
	for (let k = 0; k < 4; k++) {
		const x0 = ref.x + 30 + 22 * k, y0 = ref.y + 8 + (k % 2) * 4, pts: number[] = [];
		for (let i = 0; i <= 8; i++) pts.push(x0 + 2 * i, y0 + Math.sin(i) * 3, 0.5, i * 8);
		out.push({ id: `${GROUPS[gi]!.id}-s${k}`, tool: "pen", color: "#ffffff", width: 3, createdAt: 1, pts });
	}
	return out;
}
/** Two loose strokes over "wrote", attached to nothing. */
function looseStrokes() {
	const ref = prep.refs[3]!, out: Array<{ id: string; tool: string; color: string; width: number; createdAt: number; pts: number[] }> = [];
	for (let k = 0; k < 2; k++) {
		const x0 = ref.x + 4 + 16 * k, y0 = ref.y + 8, pts: number[] = [];
		for (let i = 0; i <= 6; i++) pts.push(x0 + 2 * i, y0 + Math.sin(i) * 2, 0.5, i * 8);
		out.push({ id: `loose-s${k}`, tool: "pen", color: "#ffffff", width: 3, createdAt: 1, pts });
	}
	return out;
}
function sidecarText(loose = false) {
	const strokes = [...GROUPS.flatMap((_, gi) => strokesOf(gi)), ...(loose ? looseStrokes() : [])];
	const attachments = GROUPS.map((g, gi) => {
		const s = strokesOf(gi), first = s[0]!;
		return { v: 1, id: g.id, strokeIds: s.map((x) => x.id), target: g.target, ref: { ...prep.refs[gi]! }, layout: { width: prep.sig.width, font: prep.sig.fontPx }, probe: { id: first.id, x: first.pts[0]!, y: first.pts[1]! } };
	});
	return JSON.stringify({ schemaVersion: 1, pageId: PAGE_ID, surface: "inline", strokes, textBoxes: [], images: [], attachments });
}

const WORD_IDS = () => strokesOf(0).map((s) => s.id);
const ALL_IDS = () => GROUPS.flatMap((_, gi) => strokesOf(gi).map((s) => s.id)).sort();

/** One two-finger pinch in, centred on c: spread s0 to s1 in 24 moves, a frame between, then the lift. */
async function pinchIn(page: Page, cdp: CDPSession, c: Pt) {
	const half = Math.max(20, Math.min(c.x - 25, 1200 - 25 - c.x, 280));
	const s1 = 2 * half, s0 = s1 / 10;
	const pts = (s: number) => [
		{ x: c.x - s / 2, y: c.y, id: 1, radiusX: 12, radiusY: 12, force: 1 },
		{ x: c.x + s / 2, y: c.y, id: 2, radiusX: 12, radiusY: 12, force: 1 },
	];
	await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: pts(s0) } as never);
	await nextFrame(page);
	for (let i = 1; i <= 24; i++) {
		await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: pts(s0 + ((s1 - s0) * i) / 24) } as never);
		await nextFrame(page);
	}
	await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] } as never);
}

/** Four pinches past the ceiling centred on g-word's reference; the first three each left 1.5 s, the fourth just lifted. */
async function fourPinches(page: Page, cdp: CDPSession) {
	for (let i = 0; i < 4; i++) {
		const ref = (await call(page, "clientOf", prep.refs[0])) as Pt & { inPane: boolean };
		await pinchIn(page, cdp, ref.inPane ? { x: ref.x, y: ref.y } : { x: 20 + WIDE / 2, y: 40 + 350 });
		if (i < 3) await page.waitForTimeout(1500);
	}
}

const touchAt = (q: Pt) => [{ x: q.x, y: q.y, id: 1, radiusX: 4, radiusY: 4, force: 0.5 }];
async function drag(page: Page, cdp: CDPSession, input: Input, a: Pt, b: Pt) {
	const n = 20, pt = (i: number) => ({ x: a.x + ((b.x - a.x) * i) / n, y: a.y + ((b.y - a.y) * i) / n });
	if (input === "mouse") { await page.mouse.move(a.x, a.y); await page.mouse.down(); }
	else if (input === "pen") await penPress(cdp, a.x, a.y);
	else await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: touchAt(a) } as never);
	for (let i = 1; i <= n; i++) {
		const q = pt(i);
		if (input === "mouse") await page.mouse.move(q.x, q.y);
		else if (input === "pen") await penMove(cdp, q.x, q.y);
		else await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: touchAt(q) } as never);
		await nextFrame(page);
	}
	if (input === "mouse") await page.mouse.up();
	else if (input === "pen") await penRelease(cdp, b.x, b.y);
	else await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] } as never);
}

/** g-word's target holds the word dropped on ("here." takes its period). */
const hooks = (target: number[] | null, word: Word) => !!target && target[0] === word.range[0] && target[1]! >= word.range[1]! && target[1]! <= word.range[1]! + 1;

function record(rec: Record<string, unknown>) {
	console.log(`[PINDROPHELD ${String(rec.cell)}] ${JSON.stringify(rec).slice(0, 4000)}`);
	if (OUT) appendFileSync(OUT, JSON.stringify(rec) + "\n");
}

/** One page: opened, errors and warnings kept, the cell run, its record written, the page closed. */
async function onPage(name: string, input: Input, loose: boolean, run: (page: Page, cdp: CDPSession, rec: Record<string, unknown>) => Promise<void>) {
	const { context, page } = await newPage(script);
	const errors: string[] = [], warns: string[] = [];
	page.on("pageerror", (e) => errors.push(String(e.message).slice(0, 200)));
	page.on("console", (m) => { if (m.type() === "warning" || m.type() === "error") warns.push(m.text().slice(0, 200)); });
	const cdp = await context.newCDPSession(page);
	const rec: Record<string, unknown> = { cell: name, input };
	try {
		await call(page, "open", sidecarText(loose), PAGE_ID, TEXT, input === "mouse");
		rec.r0 = await call(page, "read0");
		await run(page, cdp, rec);
	} catch (e) {
		rec.failed = String((e as Error).message).slice(0, 400);
	} finally {
		rec.errors = errors; rec.warns = warns;
		record(rec);
		await context.close();
	}
	expect(rec.failed ?? null, `${name}: the cell ran`).toBeNull();
	expect(errors, `${name}: no page error`).toEqual([]);
	return rec;
}

/** A, B, C: the zoom made (none, four pinches, the zoom bar), the pin dragged at rest onto a word in view. */
async function cellAtRest(name: string, zoom: "none" | "pinch4" | "bar", input: Input) {
	const rec = await onPage(name, input, false, async (page, cdp, rec) => {
		if (zoom === "pinch4") { await fourPinches(page, cdp); await page.waitForTimeout(1500); }
		else if (zoom === "bar") rec.bar = await call(page, "zoomBarToCeiling");
		rec.selected = await call(page, "select", WORD_IDS());
		const pin = (await call(page, "pinPoint", "g-word", input)) as Pin;
		const word = (await call(page, "wordInView", CANDIDATES, pin.x !== null ? { x: pin.x, y: pin.y } : null)) as Word | null;
		rec.pin = pin; rec.word = word;
		if (pin.x === null || pin.y === null || pin.at === null || !word) throw new Error(`no pin or no word in view: ${JSON.stringify({ pin, word })}`);
		if (pin.hit !== "g-word") throw new Error(`cell geometry: the press is not on the pin ${JSON.stringify(pin)}`);
		if (pin.inPane !== true) throw new Error(`cell geometry: the pin is not in the pane ${JSON.stringify(pin)}`);
		const end = (await call(page, "dragEnd", { x: pin.x, y: pin.y }, pin.at, { x: word.x, y: word.y })) as Pt;
		rec.idle = await page.waitForFunction(() => (window as any).arm.idle(), undefined, { timeout: 8000 }).then(() => "idle", () => "timed out 8 s");
		await drag(page, cdp, input, { x: pin.x, y: pin.y }, end);
		await call(page, "quiet"); await page.waitForTimeout(300); await call(page, "quiet");
		rec.after = await call(page, "snap", "g-word");
	});
	const after = rec.after as { target: number[] | null; ids: string[]; notices: string[] };
	expect(rec.r0, "premise: three groups following their text, twelve strokes").toEqual({ recs: 3, follows: [true, true, true], strokes: 12 });
	expect.soft(after.ids, "no stroke lost or added").toEqual(ALL_IDS());
	expect.soft(after.notices, "no notice").toEqual([]);
	expect(hooks(after.target, rec.word as Word), `${name}: g-word's target ${JSON.stringify(after.target)} is the word its pin was dropped on`).toBe(true);
}

type Drag = { plan: { state: State; pin: Pin; word: Word | null; end: Pt | null }; after: { state: State; target: number[] | null; ids: string[]; notices: string[] } };

/** One D drag: planned in one task (the ease's sampling started first when `sample`), pressed at once, lifted, settled. */
async function dDrag(page: Page, cdp: CDPSession, input: Input, exclude: number[] | null, sample: boolean): Promise<Drag> {
	const plan = (await call(page, "pressPlan", "g-word", input, [...CANDIDATES, { w: "benzene", from: at("benzene"), to: at("benzene") + 7 }], exclude, sample)) as Drag["plan"];
	if (plan.pin.x === null || plan.pin.y === null || !plan.word || !plan.end) throw new Error(`no pin or no word in view: ${JSON.stringify(plan)}`);
	if (plan.pin.hit !== "g-word") throw new Error(`cell geometry: the press is not on the pin ${JSON.stringify(plan.pin)}`);
	await drag(page, cdp, input, { x: plan.pin.x, y: plan.pin.y }, plan.end);
	await call(page, "quiet"); await page.waitForTimeout(300); await call(page, "quiet");
	return { plan, after: (await call(page, "snap", "g-word")) as Drag["after"] };
}

/** The ease after the fourth lift with nothing pressed: its samples and where the page came to rest. Run once. */
let noDrop: Promise<{ samples: Sample[]; rest: State; notices: string[] }> | null = null;
function noDropEase() {
	noDrop ??= (async () => {
		let out: { samples: Sample[]; rest: State; notices: string[] } | null = null;
		await onPage("ease-no-drop", "touch", false, async (page, cdp, rec) => {
			rec.selected = await call(page, "select", WORD_IDS());
			await fourPinches(page, cdp);
			rec.lift = await call(page, "easeStart");
			const samples = (await call(page, "easeSamples")) as Sample[];
			await call(page, "quiet"); await page.waitForTimeout(300); await call(page, "quiet");
			const snap = (await call(page, "snap", "g-word")) as Drag["after"];
			rec.samples = samples; rec.rest = snap.state;
			out = { samples, rest: snap.state, notices: snap.notices };
		});
		return out!;
	})();
	return noDrop;
}

/** The ease's samples as a path from the lift onto the ceiling: never up, never under the ceiling or over the lift. */
function easePath(samples: Sample[], cap: number, lift: number) {
	const scales = samples.map((s) => s.scale);
	const up = scales.findIndex((s, i) => i > 0 && s > scales[i - 1]! + 1e-9);
	const out = scales.findIndex((s) => s < cap - 1e-9 || s > lift + 1e-9);
	return { up, out, last: scales[scales.length - 1] ?? null };
}

/** D: the fourth pinch lifted and the pin pressed at once, inside the ease; D2 the same drag 1.5 s later, the pin scrolled into the pane first. */
async function cellD(name: string, input: Input) {
	const none = await noDropEase();
	const rec = await onPage(name, input, false, async (page, cdp, rec) => {
		rec.selected = await call(page, "select", WORD_IDS());
		await fourPinches(page, cdp);
		const d = await dDrag(page, cdp, input, null, true);
		rec.D = d;
		rec.samples = await call(page, "easeSamples");
		await page.waitForTimeout(1500);
		rec.reveal = await call(page, "reveal", "g-word", input);
		rec.D2 = await dDrag(page, cdp, input, d.after.target, false);
		rec.drops = await call(page, "drops");
	});
	const D = rec.D as Drag, D2 = rec.D2 as Drag, samples = rec.samples as Sample[];
	expect(rec.r0, "premise: three groups following their text, twelve strokes").toEqual({ recs: 3, follows: [true, true, true], strokes: 12 });
	expect(D.plan.state.held, `${name} premise: the press came while the zoom held the page`).toBe(true);
	expect.soft(D2.after.ids, "no stroke lost or added").toEqual(ALL_IDS());
	expect.soft([...D.after.notices, ...D2.after.notices], "no notice").toEqual([]);
	const top = (s: Sample[]) => Math.max(...s.map((x) => x.scale));
	const cap = none.rest.zoom, lift = top(none.samples), path = easePath(samples, cap, lift);
	expect.soft(top(samples), `${name}: the ease starts from the lift's zoom the run with no drop starts from`).toBeCloseTo(lift, 3);
	expect.soft(path.up, `${name}: no ease sample goes back up (index)`).toBe(-1);
	expect.soft(path.out, `${name}: no ease sample under the ceiling or over the lift (index)`).toBe(-1);
	expect.soft(D.after.state.zoom, `${name}: the page rests at the zoom the run with no drop rests at`).toBe(cap);
	expect.soft(D.after.state.scroll.left, `${name}: the page rests at the run with no drop's scroll x`).toBeCloseTo(none.rest.scroll.left, 0);
	expect.soft(D.after.state.scroll.top, `${name}: the page rests at the run with no drop's scroll y`).toBeCloseTo(none.rest.scroll.top, 0);
	expect.soft(hooks(D2.after.target, D2.plan.word!), `${name} D2 (1.5 s later): the pin hooks the word it was dropped on`).toBe(true);
	expect(hooks(D.after.target, D.plan.word!), `${name} D (pressed inside the ease): after the ease g-word's target ${JSON.stringify(D.after.target)} is the word dropped on`).toBe(true);
	expect(D2.plan.pin.inPane, `${name} D2 premise: the pin it pressed is in the pane ${JSON.stringify(D2.plan.pin)}`).toBe(true);
}

type Attached = { id: string; strokeIds: string[]; target: [number, number, string] | null };

/** Attach: the loose strokes selected; tapped at 100%, or at once after the fourth lift, inside the ease. */
async function cellAttach(name: string, held: boolean) {
	const LOOSE = looseStrokes().map((s) => s.id).sort();
	const rec = await onPage(name, "mouse", true, async (page, cdp, rec) => {
		rec.selected = await call(page, "select", LOOSE);
		if (held) await fourPinches(page, cdp);
		rec.tap = await call(page, "attachTap");
		await call(page, "quiet"); await page.waitForTimeout(300); await call(page, "quiet");
		rec.after = await call(page, "attachments");
		rec.snap = await call(page, "snap", "g-word");
	});
	const tap = rec.tap as { state: State; ret: string | null }, made = (rec.after as Attached[]).filter((a) => a.strokeIds.some((s) => LOOSE.includes(s)));
	const p1 = [at(P1), at(P1) + P1.length], wrote = at("wrote");
	expect(rec.r0, "premise: three groups following their text, fourteen strokes").toEqual({ recs: 3, follows: [true, true, true], strokes: 14 });
	if (held) expect(tap.state.held, `${name} premise: the tap came while the zoom held the page`).toBe(true);
	expect(tap.ret, `${name}: the tap is taken`).toBe("attached");
	expect.soft((rec.snap as { notices: string[] }).notices, "no notice").toEqual([]);
	expect(made.map((a) => a.strokeIds), `${name}: one group holds the loose strokes`).toEqual([LOOSE]);
	const t = made[0]!.target;
	expect(!!t && t[2] === "range" && t[0] <= wrote + 1 && t[1] >= wrote + 1 && t[0] >= p1[0]! && t[1] <= p1[1]!, `${name}: its target ${JSON.stringify(t)} is the words under it, "wrote"`).toBe(true);
}

it("A: at 100% a mouse drags g-word's pin onto a word in view", async () => { await cellAtRest("A-mouse-100", "none", "mouse"); }, 120_000);
it("B: four pinches past the ceiling, then a mouse drags the pin onto a word in view", async () => { await cellAtRest("B-mouse", "pinch4", "mouse"); }, 120_000);
it("B: four pinches past the ceiling, then a pen drags the pin onto a word in view", async () => { await cellAtRest("B-pen", "pinch4", "pen"); }, 120_000);
it("B: four pinches past the ceiling, then a finger drags the pin onto a word in view", async () => { await cellAtRest("B-finger", "pinch4", "touch"); }, 120_000);
it("C: the zoom bar's + to the ceiling, then a mouse drags the pin onto a word in view", async () => { await cellAtRest("C-mouse-bar", "bar", "mouse"); }, 120_000);
it("D pen: the pin pressed at once after the fourth lift hooks its word after the ease; the ease as with no drop; D2 1.5 s later hooks", async () => { await cellD("D-pen", "pen"); }, 150_000);
it("D finger: the pin pressed at once after the fourth lift hooks its word after the ease; the ease as with no drop; D2 1.5 s later hooks", async () => { await cellD("D-finger", "touch"); }, 150_000);
it("D mouse: the pin pressed at once after the fourth lift hooks its word after the ease; the ease as with no drop; D2 1.5 s later hooks", async () => { await cellD("D-mouse", "mouse"); }, 150_000);
it("Attach at 100%: the loose strokes attach to the words under them", async () => { await cellAttach("attach-100", false); }, 120_000);
it("Attach tapped at once after the fourth lift: after the ease the loose strokes attach to the words under them", async () => { await cellAttach("attach-held", true); }, 120_000);
