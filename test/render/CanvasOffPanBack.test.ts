/**
 * Canvas off while a zoomed note is panned right: can a finger still bring the title and the line numbers back?
 *
 * Alan, on Helios (2026-12-12): "if you zoom into a note on smooth test vault and turn off infinite canvas with
 * button, if you are panned over to the right, it doesn't allow you to pan back over to the left where the title and
 * the line numbers are". Minutes later: "nvm it started working again" - intermittent, cleared by itself.
 * Product rule: a page pulled past its top or left edge eases back to that edge; right and bottom edges are not
 * corrected at lift.
 *
 * Cell A follows CanvasModeZoom.test.ts (its global toggle cell): line numbers on, canvas on, a two-finger pinch to
 * 200 percent through the real router, one-finger drags to the right end, the canvas turned off through the note's own
 * choice (the path the header button and the command take: the override announces the change and the overlay re-reads
 * its mode; the frontmatter write itself is stood in by a map, as in canvasModePage.ts), then one-finger drags to the
 * left as far as they go.
 *
 * Cell B is the same, but the canvas goes off while the pan right is still in flight, then the finger pans left with no
 * pen contact and no resize. Two routes, both driven as real input:
 *   - mid-glide: the last pan right is a flick released without a hold, and the canvas goes off on the first frame the
 *     router's glide is running (router.flingRaf set) - a tap on the button while the page still glides;
 *   - finger down: the canvas goes off while the finger is still on the glass, half way through the last drag right,
 *     and the drag then goes on and lifts.
 * The switch leaves the page past its left edge for one or two frames (no ease runs; a settle takes the offset off before
 * a finger or pen sent the moment the switch returns lands), so no contact inside that window is driven here; every call
 * that moved or cleared the side offset is traced. Two controls mount a note never zoomed and read where its line
 * numbers sit (not judged): one with the canvas off globally, one with the canvas on globally and the note's own choice
 * off, the way the arms turn it off.
 *
 * The fingers are Input.dispatchTouchEvent: the browser hit-tests, the router sees real pointer events, and where the
 * router hands a drag to the host the native scroller carries it. The pinch is the model file's (router.beginPinch /
 * updatePinch / endPinch with two contacts).
 *
 * Host: Obsidian's editor DOM as the desktop rigs build it (sizer, content container, the line-number gutter moved in
 * beside the content, the inline title first in the sizer), Windows desktop app with touch, 1440 x 960 at device scale
 * 2. Arms: readable line length on (Obsidian's default) and off.
 *
 * Readout per phase: scale, scrollLeft and its range, pan x, canvasOffResetPending, and the gutter's and the title's
 * left edge against the pane's left edge (negative = left of the pane). The reset is traced without changing it: each
 * call of the overlay's retry is recorded (its caller, what it returned, pending before and after), and a frame
 * watcher records every change of pending, scale, canvas and glide. Judge: after the left drags the gutter and the
 * title sit inside the pane within 1 px.
 *
 * Cell D asks whether the switch can leave the side offset standing when something gets in before the settle measure.
 * The switch's zoom reset to 100 percent writes the page's side offset first and a measure on the next frame takes it
 * off; each D arm forces one thing in the same task as the switch, before that frame: D0 nothing, D1 a wheel event on
 * the scroller, D2 the scroller's scrollTop moved 1 px, D3 a second commit at the same scale (the call a pane resize
 * makes), D4 a pen down (the frame locks; the pen lifts four frames later). Every run of the overlay's measure after the
 * switch is logged with its time, so the order is on record: an arm counts only if no run came before its forcing.
 * Judge: pan x within 1 px of 0 on the switch frame and one second after it, and the scale 1 at one second. D4 is not
 * run: its pen down runs the overlay's measure itself before the frame locks, so its forcing never comes first.
 * Recorded, not judged: the gutter's and the title's left edges against a fresh note mounted the arms' way (the canvas
 * on globally, the note's own choice off, never zoomed), an older gap with its own fix to come; scrollTop and pan y on
 * the switch frame and at one second; the settle hold's outcome and every retire with its reason, the bound's floor x,
 * the sideways range.
 *
 * A measure only: it names no cause. Run: npm run test:render -- test/render/CanvasOffPanBack.test.ts
 * HW_CANVAS_OFF_PAN_OUT=<file> also writes every row and trace as JSON.
 */
import { afterAll, beforeAll, expect, it } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { writeFileSync } from "node:fs";
import { chromium, type Browser, type BrowserContext, type CDPSession, type Page } from "playwright";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";

declare const process: { env: Record<string, string | undefined> };

/** Obsidian's gutter rule, verbatim from obsidian-1.15.0.asar as ColumnCapGutter.test.ts carries it. */
const OBSIDIAN_GUTTER_CSS = `
.markdown-source-view.mod-cm6 .cm-gutters{flex:0 0 auto;background-color:transparent;color:var(--text-faint)!important;border-right:none!important;margin-inline-end:var(--file-folding-offset);font-size:var(--font-ui-smaller);z-index:1;font-variant:tabular-nums}
`;
const HOST_CSS = `
body { --font-ui-smaller: 12px; --file-folding-offset: 24px; }
.inline-title { white-space: pre-wrap; font-size: 2em; font-weight: 700; line-height: 1.2; margin-block-end: 0.5em; }
`;

const PAGE = `
import { EditorState } from "@codemirror/state";
import { EditorView, lineNumbers } from "@codemirror/view";
import { history } from "@codemirror/commands";
import { Platform } from "obsidian";
import { inlineInk, inkOverlayExtension, overlayForPath, setScrollExpansionEnabled, setInlineTool, setInkSizeMult } from "../../src/inline/InkOverlay";
import { setInkColorHex } from "../../src/ink/InkColor";
import { setPenInk } from "../../src/inline/PenInk";
import { setCanvasNoteOverrideForTest } from "../../src/inline/CanvasNoteOverride";
import { installObsidianDom } from "./obsidianDom";
import { editorInfoField } from "./iphoneObsidianStub";
import { parsePage, serializePage } from "../../src/model/PageData";

Object.assign(Platform, { isMobile: false, isDesktop: true, isIosApp: false, isAndroidApp: false, isDesktopApp: true, isMobileApp: false, isPhone: false, isTablet: false, isWin: true });
installObsidianDom();
const ids = new Map(), sidecars = new Map();
const calls = [], traj = [];
let switchAt = null, trajOn = false;
const save = (id, page) => { sidecars.set(id, serializePage(page)); };
inlineInk.attachHost({ readPageId: p => ids.get(p) ?? null, claimId: async (p, id) => { ids.set(p, id); return { pageId: id }; },
	loadSidecar: async id => (sidecars.has(id) ? parsePage(sidecars.get(id), id) : null), scheduleSidecar: save, scheduleSidecarNow: async (id, p) => save(id, p), notify: () => {} });

// The note's own choice: a map of path to choice and the two entry points the overlay reads, installed before the mount.
const overrides = new Map(), listeners = new Set();
setCanvasNoteOverrideForTest({
	canvasForNote: (path, globalDefault) => (path !== null && overrides.has(path) ? overrides.get(path) : globalDefault),
	onChanged: l => { listeners.add(l); return () => { listeners.delete(l); }; },
});

const frame = () => new Promise(r => requestAnimationFrame(() => r()));
const settle = async (n = 8) => { for (let i = 0; i < n; i++) await frame(); };
// Counts frames until ms have passed, at most 240 frames; no timer.
const wait = async ms => { const t = performance.now(); for (let n = 0; n < 240 && performance.now() - t < ms; n++) await frame(); };
const quiet = async () => { await settle(8); await wait(900); await settle(8); };
const PANE_W = 1100, PANE_H = 800, HOST_LEFT = 300, HOST_TOP = 60, PATH = "smooth-test.md";
const t0 = performance.now(), now = () => +(performance.now() - t0).toFixed(1);
let rig = null, mark = "mount";
const retries = [], watch = [];
const gliding = () => ((rig.overlay.router && rig.overlay.router.flingRaf) || 0) !== 0;

function read(phase) {
	const { pane, view, overlay } = rig, sd = view.scrollDOM;
	const p = pane.getBoundingClientRect(), g = pane.querySelector(".cm-gutters"), t = pane.querySelector(".inline-title");
	const gr = g ? g.getBoundingClientRect() : null, tr = t ? t.getBoundingClientRect() : null, cr = view.contentDOM.getBoundingClientRect();
	const pan = overlay.viewportPan || { x: Number.NaN, y: Number.NaN }, sizer = view.contentDOM.closest(".cm-sizer");
	return { phase, t: now(), k: overlay.pinchScaleNow, canvas: !!overlay.canvasModeOn(), pending: !!overlay.canvasOffResetPending, gliding: gliding(),
		scrollLeft: sd.scrollLeft, rangeX: sd.scrollWidth - sd.clientWidth, scrollTop: sd.scrollTop, panX: pan.x, panY: pan.y,
		paneLeft: p.left, paneW: p.width, gutterDx: gr ? gr.left - p.left : Number.NaN, gutterW: gr ? gr.width : Number.NaN,
		titleDx: tr ? tr.left - p.left : Number.NaN, contentDx: cr.left - p.left,
		hscrollAxis: sd.classList.contains("handwriting-hscroll-axis"), overflowX: getComputedStyle(sd).overflowX,
		sizerTransform: sizer ? sizer.style.transform || "" : "", hostTransform: view.dom.style.transform || "", hostZoom: view.dom.style.zoom || "",
		preview: !!overlay.pinchPreview, strokes: inlineInk.strokes(PATH).length };
}

/** Observe the reset without changing it: every retry call through the instance, with its caller and its answer. */
function traceRetry(overlay) {
	const real = overlay.retryCanvasOffReset;
	overlay.retryCanvasOffReset = function (...args) {
		const before = !!this.canvasOffResetPending, k = this.pinchScaleNow;
		const result = real.apply(this, args);
		const from = (new Error().stack || "").split("\\n").slice(2, 5).map(s => s.trim().replace(/^at /, "").split(" ")[0]).join(" < ");
		retries.push({ t: now(), mark, from, before, result, after: !!this.canvasOffResetPending, k, kAfter: this.pinchScaleNow,
			inUpdate: !!this.inUpdate, container: !!this.container, locked: !!(this.frame && this.frame.locked), builder: this.builder !== null && this.builder !== undefined, gliding: gliding() });
		return result;
	};
	// After the switch: the calls that move or clear the page's side offset, each with its caller and pan x around it.
	const callerOf = () => (new Error().stack || "").split("\\n").slice(3, 6).map(s => s.trim().replace(/^at /, "").split(" ")[0]).join(" < ");
	for (const name of ["clearViewportPan", "startOverscrollBounce", "cancelOverscrollBounce", "retirePanSettle", "commitCameraScale", "zoomAroundCenter"]) {
		const fn = overlay[name];
		if (typeof fn !== "function") continue;
		overlay[name] = function (...args) {
			const before = this.viewportPan ? this.viewportPan.x : Number.NaN, bxBefore = this.bounceOffset ? this.bounceOffset.x : Number.NaN;
			const result = fn.apply(this, args);
			if (switchAt !== null) calls.push({ t: now(), sinceSwitch: +(performance.now() - switchAt).toFixed(1), mark, name, from: callerOf(),
				panXBefore: before, panXAfter: this.viewportPan ? this.viewportPan.x : Number.NaN, bxBefore, bxAfter: this.bounceOffset ? this.bounceOffset.x : Number.NaN,
				result: typeof result === "boolean" ? result : undefined, arg: typeof args[0] === "string" ? args[0] : undefined });
			return result;
		};
	}
	let prev = "";
	const tick = () => {
		const o = rig.overlay, s = [!!o.canvasOffResetPending, o.pinchScaleNow.toFixed(3), !!o.canvasModeOn(), gliding()].join(",");
		if (s !== prev) { watch.push({ t: now(), mark, pending: !!o.canvasOffResetPending, k: o.pinchScaleNow, canvas: !!o.canvasModeOn(), gliding: gliding() }); prev = s; }
		if (trajOn) {
			const b = typeof o.overscrollBounceReadout === "function" ? o.overscrollBounceReadout() : null, g = rig.pane.querySelector(".cm-gutters");
			traj.push({ since: +(performance.now() - switchAt).toFixed(1), mark, panX: o.viewportPan ? o.viewportPan.x : Number.NaN, bx: o.bounceOffset ? o.bounceOffset.x : Number.NaN,
				easing: b ? !!b.active : null, gutterDx: g ? +(g.getBoundingClientRect().left - rig.pane.getBoundingClientRect().left).toFixed(2) : Number.NaN, scrollLeft: rig.view.scrollDOM.scrollLeft });
		}
		requestAnimationFrame(tick);
	};
	requestAnimationFrame(tick);
}

function off() {
	mark = "switch"; switchAt = performance.now(); trajOn = true;
	overrides.set(PATH, false);
	for (const l of listeners) l(PATH);
	return read("switch-frame");
}

// Cell D: the settle hold the switch made, every run of the overlay's measure after the switch, and the pen point.
const measures = [];
let holdRef = null, penAt = null;
const since = () => (switchAt === null ? null : +(performance.now() - switchAt).toFixed(2));
const holdInfo = h => (h ? { outcome: h.outcome, attempts: h.attempts, ready: !!h.ready, generation: h.generation, columnLocal: h.columnLocal ?? null,
	left: h.left, top: h.top, fromScale: h.fromScale, toScale: h.toScale, current: rig.overlay.panAnchorHold === h } : null);
const panXNow = () => (rig.overlay.viewportPan ? rig.overlay.viewportPan.x : Number.NaN);
const floorXNow = () => (rig.overlay.boundReadout ? rig.overlay.boundReadout.floorX : Number.NaN);
const penEvent = (type, x, y, buttons) => new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: "pen", pointerId: 902, isPrimary: true, clientX: x, clientY: y, buttons, pressure: buttons ? 0.5 : 0 });

window.cop = {
	async mount(readable, canvas = true, noteOff = false) {
		setPenInk(true); setScrollExpansionEnabled(canvas);
		setInlineTool("pen"); setInkColorHex("pen", "#ff00ff"); setInkSizeMult("pen", 4);
		overrides.clear();
		// The note's own choice off before the editor is built: the note opens with its canvas off under a global on.
		if (noteOff) overrides.set(PATH, false);
		const pane = document.body.appendChild(document.createElement("div"));
		pane.className = "markdown-source-view mod-cm6" + (readable ? " is-readable-line-width" : "");
		pane.style.cssText = "position:relative;margin-left:" + HOST_LEFT + "px;margin-top:" + HOST_TOP + "px;width:" + PANE_W + "px;height:" + PANE_H + "px;overflow:hidden";
		const doc = Array.from({ length: 400 }, (_, i) => "line " + i + " alpha beta gamma delta epsilon zeta").join("\\n");
		const view = new EditorView({ parent: pane, state: EditorState.create({ doc, extensions: [history(), EditorView.lineWrapping, lineNumbers(),
			editorInfoField.init(() => ({ app: { commands: { executeCommandById: () => false } }, file: { path: PATH }, editor: {} })), inkOverlayExtension(),
			EditorView.theme({ "&": { width: PANE_W + "px", height: PANE_H + "px" }, ".cm-scroller": { overflowY: "auto", overflowX: "hidden" }, ".cm-content": { fontFamily: "monospace", fontSize: "16px", lineHeight: "24px" } })] }) });
		// Obsidian's editor view: the sizer, the content container with the gutter beside the content (stock CodeMirror
		// re-inserts its gutter on a viewport refresh, so that insertion point is adapted here), the inline title first.
		const sizer = document.createElement("div"); sizer.className = "cm-sizer";
		const container = document.createElement("div"); container.className = "cm-contentContainer";
		view.contentDOM.parentElement.insertBefore(sizer, view.contentDOM); sizer.appendChild(container); container.appendChild(view.contentDOM);
		const gutters = view.scrollDOM.querySelector(":scope > .cm-gutters");
		if (!gutters) throw new Error("no line-number gutter at mount");
		const insert = view.scrollDOM.insertBefore.bind(view.scrollDOM);
		view.scrollDOM.insertBefore = (node, before) => node === gutters
			? container.insertBefore(node, before?.parentNode === container ? before : view.contentDOM)
			: insert(node, before);
		container.insertBefore(gutters, view.contentDOM);
		const title = document.createElement("div"); title.className = "inline-title"; title.setAttribute("contenteditable", "true");
		title.textContent = "Smooth test"; sizer.insertBefore(title, sizer.firstChild);
		await settle(12);
		const overlay = overlayForPath(PATH);
		if (!overlay) throw new Error("no overlay for " + PATH);
		rig = { pane, view, overlay };
		traceRetry(overlay);
		// One pen stroke on a text line: the note is a handwriting page and the device has seen a pen, so a finger pans.
		const line = view.contentDOM.querySelectorAll(".cm-line")[6], lr = line.getBoundingClientRect(), x = lr.left + 80, y = (lr.top + lr.bottom) / 2;
		const pen = (type, px, py, buttons) => document.elementFromPoint(px, py)?.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: "pen", pointerId: 901, isPrimary: true, clientX: px, clientY: py, buttons, pressure: buttons ? 0.5 : 0 }));
		pen("pointerdown", x, y, 1); for (let i = 1; i <= 6; i++) pen("pointermove", x + 30 * i, y, 1); pen("pointerup", x + 180, y, 0);
		await quiet();
		return read("mounted");
	},
	/** The model file's pinch: two contacts about the pane centre, spread over 20 frames, lifted; then the settle. */
	async pinchTo(to) {
		mark = "pinch";
		const { pane, overlay } = rig, router = overlay.router, from = overlay.pinchScaleNow;
		const p = pane.getBoundingClientRect(), cx = p.left + p.width / 2, cy = p.top + p.height / 2;
		const setTouch = s => { router.touchPos.set(861, { x: cx - s / 2, y: cy }); router.touchPos.set(862, { x: cx + s / 2, y: cy }); };
		const ev = type => new PointerEvent(type, { pointerId: 862, pointerType: "touch" });
		const s0 = 300, s1 = 300 * to / from, steps = 20;
		setTouch(s0); router.beginPinch(ev("pointerdown"));
		for (let i = 1; i <= steps; i++) { setTouch(s0 + (s1 - s0) * i / steps); router.updatePinch(ev("pointermove")); await frame(); }
		router.endPinch(ev("pointerup"), { x: cx, y: cy }); router.touchPos.clear();
		for (let j = 0; j < 60 && overlay.pinchPreview; j++) await frame();
		await quiet();
		return read("zoomed");
	},
	/** The note's button: this note's own choice set to off, announced the way the override module announces it. */
	async canvasOff() { const at = off(); mark = "after-switch"; await quiet(); return { at, after: read("canvas-off") }; },
	/** Canvas off now, whatever is in flight; no settle (the caller's finger may still be down). */
	offNow() { off(); mark = "after-switch"; return window.cop.readNow("switch-frame"); },
	/** Canvas off on the first frame the router's glide runs, up to maxFrames; reports whether a glide was caught. */
	async offWhenGliding(maxFrames) {
		let waited = 0;
		while (!gliding() && waited < maxFrames) { await frame(); waited++; }
		const caught = gliding(), vx = rig.overlay.router.flingVx, before = read("in-flight");
		const at = off(); mark = "after-switch";
		return { caught, waited, vx, before, at };
	},
	/** A row read now, with whether the overscroll ease is playing, its offset, and the time since the switch. */
	readNow(phase) {
		const o = rig.overlay, b = typeof o.overscrollBounceReadout === "function" ? o.overscrollBounceReadout() : null;
		return { ...read(phase), easing: b ? !!b.active : null, bx: o.bounceOffset ? o.bounceOffset.x : Number.NaN, sinceSwitch: switchAt === null ? null : +(performance.now() - switchAt).toFixed(1) };
	},
	stopTraj() { trajOn = false; return true; },
	mark(m) { mark = m; return true; },
	async quiet(phase) { await quiet(); return read(phase); },
	/** Observe the overlay's own measure (key = the overlay) without changing it: each request, read and write after the switch. */
	traceMeasures() {
		const { view, overlay } = rig;
		if (view.copMeasures) return true;
		view.copMeasures = true;
		const real = view.requestMeasure.bind(view);
		let seq = 0;
		view.requestMeasure = req => {
			if (!req || req.key !== overlay || switchAt === null) return real(req);
			const id = ++seq, r0 = req.read, w0 = req.write, orig = req;
			measures.push({ id, ev: "request", since: since(), mark, hold: !!overlay.panAnchorHold });
			return real({ key: req.key,
				read: v => { const x = r0.call(orig, v); measures.push({ id, ev: "read", since: since(), mark, valid: x !== null && x !== false, locked: !!(overlay.frame && overlay.frame.locked), hold: holdRef ? holdRef.outcome : null }); return x; },
				write: (x, v) => { const before = panXNow(); w0.call(orig, x, v); measures.push({ id, ev: "write", since: since(), mark, panXBefore: before, panXAfter: panXNow(), hold: holdRef ? holdRef.outcome : null }); } });
		};
		return true;
	},
	/** Canvas off, then one forcing in the same task, before any frame: D0 nothing, D1 wheel, D2 scrollTop + 1, D3 same-scale commit, D4 pen down. */
	offForced(kind) {
		const o = rig.overlay, sd = rig.view.scrollDOM, p = rig.pane.getBoundingClientRect();
		const at = off(); mark = "after-switch";
		holdRef = o.panAnchorHold || null;
		const hold = holdInfo(holdRef), floorX = floorXNow(), runsBefore = measures.filter(m => m.ev !== "request").length;
		const forced = { kind, startSince: since() };
		if (kind === "D1") {
			forced.notCancelled = sd.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: 40, deltaMode: 0, clientX: p.left + p.width / 2, clientY: p.top + p.height / 2 }));
		} else if (kind === "D2") {
			const b = sd.scrollTop; sd.scrollTop = b + 1; forced.scrollTop = [b, sd.scrollTop];
		} else if (kind === "D3") {
			forced.k = o.pinchScaleNow; forced.committed = o.commitCameraScale(o.pinchScaleNow, undefined, undefined, true);
		} else if (kind === "D4") {
			const x = p.left + p.width / 2, y = p.top + p.height / 2, el = document.elementFromPoint(x, y);
			penAt = { x, y }; forced.target = el ? String(el.className) : null;
			if (el) el.dispatchEvent(penEvent("pointerdown", x, y, 1));
			forced.locked = !!(o.frame && o.frame.locked);
		}
		forced.endSince = since(); forced.runsBefore = runsBefore;
		return { at, hold, holdAfterForce: holdInfo(holdRef), panXAfterForce: panXNow(), floorX, forced };
	},
	/** D4: the pen lifts after n frames, with four short moves first. */
	async penUpAfter(n) {
		await settle(n);
		if (!penAt) return null;
		const o = rig.overlay, { x, y } = penAt, el = document.elementFromPoint(x, y) || document.body, lockedBefore = !!(o.frame && o.frame.locked);
		for (let i = 1; i <= 4; i++) el.dispatchEvent(penEvent("pointermove", x + 6 * i, y, 1));
		el.dispatchEvent(penEvent("pointerup", x + 24, y, 0));
		penAt = null;
		return { since: since(), lockedBefore, lockedAfter: !!(o.frame && o.frame.locked) };
	},
	/** A row ms after the switch (frames counted, no timer), with the hold, the floor and the hold now standing. */
	async atSince(ms, phase) {
		const left = ms - (performance.now() - switchAt);
		if (left > 0) await wait(left);
		return { row: window.cop.readNow(phase), hold: holdInfo(holdRef), standing: holdInfo(rig.overlay.panAnchorHold), floorX: floorXNow() };
	},
	trace() { return { retries: retries.slice(), watch: watch.slice(), calls: calls.slice(), traj: traj.slice(), measures: measures.slice() }; },
	geometry() { const p = rig.pane.getBoundingClientRect(); return { left: p.left, top: p.top, width: p.width, height: p.height }; },
};
`;

let script: string;
let browser: Browser;

beforeAll(async () => {
	const b = await build({ stdin: { contents: PAGE, resolveDir: fileURLToPath(new URL(".", import.meta.url)), loader: "ts", sourcefile: "canvasOffPanBackPage.ts" },
		bundle: true, write: false, format: "iife", platform: "browser", alias: { obsidian: fileURLToPath(new URL("./iphoneObsidianStub.ts", import.meta.url)) } });
	script = b.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
}, 180_000);
afterAll(async () => { await browser?.close(); });

type Row = { phase: string; t: number; k: number; canvas: boolean; pending: boolean; gliding: boolean; scrollLeft: number; rangeX: number; scrollTop: number;
	panX: number; panY: number; paneLeft: number; paneW: number; gutterDx: number; gutterW: number; titleDx: number; contentDx: number; hscrollAxis: boolean;
	overflowX: string; sizerTransform: string; hostTransform: string; hostZoom: string; preview: boolean; strokes: number };
type Trace = { retries: Array<Record<string, unknown>>; watch: Array<{ t: number; mark: string; pending: boolean; k: number; canvas: boolean; gliding: boolean }>;
	calls?: Array<Record<string, unknown> & { sinceSwitch: number; mark: string; name: string }>;
	traj?: Array<{ since: number; mark: string; panX: number; bx: number; easing: boolean | null; gutterDx: number; scrollLeft: number }>;
	measures?: Array<Record<string, unknown> & { id: number; ev: string; since: number }> };
type Geo = { left: number; top: number; width: number; height: number };
type Rig = { context: BrowserContext; page: Page; cdp: CDPSession; errors: string[]; g: Geo; y: number };

const call = (page: Page, fn: string, ...args: unknown[]): Promise<any> => page.evaluate(([f, a]) => (window as any).cop[f as string](...(a as unknown[])), [fn, args] as const);
const touch = (cdp: CDPSession, type: "touchStart" | "touchMove" | "touchEnd", x = 0, y = 0) =>
	cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y, id: 1, radiusX: 4, radiusY: 4, force: 0.5 }] } as never);

/** One finger, real input: down, 24 moves 16 ms apart, held still 150 ms (no glide), lifted, then the settle. */
async function drag(r: Rig, x0: number, dx: number, phase: string): Promise<Row> {
	await call(r.page, "mark", phase);
	await touch(r.cdp, "touchStart", x0, r.y);
	for (let i = 1; i <= 24; i++) { await r.page.waitForTimeout(16); await touch(r.cdp, "touchMove", x0 + dx * i / 24, r.y); }
	await r.page.waitForTimeout(150);
	await touch(r.cdp, "touchEnd");
	return call(r.page, "quiet", phase);
}

const moved = (a: Row, b: Row) => Math.abs(a.scrollLeft - b.scrollLeft) >= 1 || Math.abs(a.panX - b.panX) >= 1;
const COLS = ["phase", "k", "canvas", "pending", "gliding", "scrollLeft", "rangeX", "panX", "gutterDx", "titleDx", "contentDx", "hscrollAxis", "overflowX"] as const;
const cell = (r: Row, c: (typeof COLS)[number]) => { const v = r[c]; return typeof v === "number" ? (Number.isInteger(v) ? String(v) : v.toFixed(2)) : String(v); };
const table = (rows: Row[]) => [COLS.join(" | "), ...rows.map(r => COLS.map(c => cell(r, c)).join(" | "))].join("\n");

/** What the trace says about the reset: did it stand pending, and what cleared it. */
function pendingStory(trace: Trace): string {
	const w = trace.watch, firstOn = w.findIndex(e => e.pending);
	if (firstOn < 0) return "the reset never stood pending (applied at the switch, or nothing owed)";
	const on = w[firstOn]!, offAt = w.slice(firstOn + 1).find(e => !e.pending);
	if (!offAt) return `pending from t=${on.t} (${on.mark}) and STILL PENDING at the end, scale ${w[w.length - 1]!.k}`;
	const by = [...trace.retries].reverse().find(c => (c.t as number) <= offAt.t + 0.5 && c.before === true && c.after === false);
	return `pending from t=${on.t} (${on.mark}) to t=${offAt.t} (${offAt.mark}); cleared by ${by ? `retry from ${by.from} (returned ${by.result}, scale ${by.k} -> ${by.kAfter})` : "no traced retry (another writer)"}`;
}

const all: Record<string, unknown> = {};
const out = () => { if (process.env.HW_CANVAS_OFF_PAN_OUT) writeFileSync(process.env.HW_CANVAS_OFF_PAN_OUT, JSON.stringify(all, null, 2)); };

async function open(readable: boolean, canvas = true, noteOff = false): Promise<{ r: Rig; mounted: Row }> {
	const context = await browser.newContext({ viewport: { width: 1440, height: 960 }, deviceScaleFactor: 2, hasTouch: true });
	const page = await context.newPage();
	const cdp = await context.newCDPSession(page);
	const errors: string[] = [];
	page.on("pageerror", e => errors.push(String(e)));
	await page.setContent('<!doctype html><body class="theme-light" style="margin:0"></body>');
	await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS + OBSIDIAN_GUTTER_CSS + HOST_CSS });
	await page.addScriptTag({ content: script });
	const mounted = await call(page, "mount", readable, canvas, noteOff) as Row;
	const g = await call(page, "geometry") as Geo;
	return { r: { context, page, cdp, errors, g, y: g.top + g.height / 2 }, mounted };
}

/** Finger moving right pans the view left, as far as it goes: stop when a drag moves nothing (20 at most). */
async function panLeft(r: Rig, from: Row, rows: Row[]): Promise<Row> {
	let last = from;
	for (let i = 1; i <= 20; i++) {
		const row = await drag(r, r.g.left + r.g.width * 0.2, r.g.width * 0.6, "left-" + i); rows.push(row);
		const go = moved(last, row); last = row; if (!go) break;
	}
	return { ...last, phase: "panned-left" };
}

/** After the switch: where the side offset went, frame by frame, and every call that moved or cleared it. */
function panStory(trace: Trace): string {
	const t = trace.traj ?? [], c = trace.calls ?? [];
	const rest = t.find((e, i) => i > 0 && Math.abs(e.panX) < 1 && Math.abs(e.bx) < 1 && t.slice(i).every(f => Math.abs(f.panX) < 1 && Math.abs(f.bx) < 1));
	const lines = c.map(e => `  +${e.sinceSwitch} ms [${e.mark}] ${e.name}${e.arg ? "(" + e.arg + ")" : ""}${e.result !== undefined ? " -> " + e.result : ""}: pan x ${(e.panXBefore as number).toFixed(1)} -> ${(e.panXAfter as number).toFixed(1)}, ease x ${(e.bxBefore as number).toFixed(1)} -> ${(e.bxAfter as number).toFixed(1)}; from ${e.from}`);
	return `page at its rest (pan x and ease x under 1 px, and staying) from +${rest ? rest.since : "NEVER"} ms after the switch (${rest ? rest.mark : "-"}); ${t.length} frames traced\n${lines.join("\n")}`;
}

/** Run one arm: the drive returns its last row with the canvas off; the judge reads the row after the shared left drags. */
async function arm(name: string, readable: boolean, drive: (r: Rig, rows: Row[], summary: Row[]) => Promise<Row>): Promise<void> {
	const { r, mounted } = await open(readable);
	const rows: Row[] = [mounted], summary: Row[] = [mounted];
	try {
		const zoomed = await call(r.page, "pinchTo", 2) as Row; rows.push(zoomed); summary.push(zoomed);
		// Premises: a premise that fails makes the arm invalid, not red.
		if (Math.abs(zoomed.k - 2) > 0.02) throw new Error("premise: the pinch did not settle at 200 percent: " + JSON.stringify(zoomed));
		const after = await drive(r, rows, summary);
		if (after.canvas) throw new Error("premise: the note still reads canvas on after its button: " + JSON.stringify(after));
		await call(r.page, "stopTraj");
		const final = await panLeft(r, after, rows); summary.push(final);
		const judged = final, where = "after the left drags";
		const trace = await call(r.page, "trace") as Trace, story = pendingStory(trace), pans = panStory(trace);
		console.log(`\n[${name}] summary (judged row: ${judged.phase})\n${table(summary)}\n[${name}] reset: ${story}\n[${name}] side offset: ${pans}\n[${name}] every row\n${table(rows)}\n[${name}] page errors: ${r.errors.length ? r.errors.join(" ; ") : "none"}`);
		all[name] = { summary, rows, trace, story, pans, judged: judged.phase, errors: r.errors };
		// The judge: the line numbers and the title sit inside the pane within 1 px.
		expect.soft(judged.gutterDx, `[${name}] the line-number gutter is left of the pane ${where}: ${table(summary)}`).toBeGreaterThanOrEqual(-1);
		expect.soft(judged.gutterDx, `[${name}] the line-number gutter is right of the pane ${where}`).toBeLessThan(judged.paneW);
		expect.soft(judged.titleDx, `[${name}] the title is left of the pane ${where}: ${table(summary)}`).toBeGreaterThanOrEqual(-1);
		expect.soft(judged.titleDx, `[${name}] the title is right of the pane ${where}`).toBeLessThan(judged.paneW);
	} catch (error) {
		const trace = await call(r.page, "trace").catch(() => null);
		all[name] = { invalid: String(error), rows, trace, errors: r.errors };
		console.log(`\n[${name}] INVALID: ${String(error)}\n${table(rows)}`);
		throw error;
	} finally {
		out();
		await r.cdp.detach().catch(() => {});
		await r.context.close();
	}
}

/** Finger moving left pans the view right; `max` drags at most, stopping when one moves nothing (the right end). */
async function panRight(r: Rig, from: Row, rows: Row[], max: number): Promise<Row> {
	let last = from;
	for (let i = 1; i <= max; i++) {
		const row = await drag(r, r.g.left + r.g.width * 0.8, -r.g.width * 0.6, "right-" + i); rows.push(row);
		const go = moved(last, row); last = row; if (!go) break;
	}
	if (Math.abs(last.scrollLeft - from.scrollLeft) + Math.abs(last.panX - from.panX) < 100) throw new Error("premise: the drags did not pan right: " + JSON.stringify(last));
	return last;
}

for (const readable of [true, false]) {
	const name = `A, readable ${readable ? "on" : "off"}`;
	it(`${name}: zoomed 200 percent and panned to the right end, the canvas turned off by the note's button, then finger drags left bring the line numbers and the title back inside the pane`, async () => {
		await arm(name, readable, async (r, rows, summary) => {
			const right = await panRight(r, rows[rows.length - 1]!, rows, 6); summary.push({ ...right, phase: "panned-right" });
			const off = await call(r.page, "canvasOff") as { at: Row; after: Row }; rows.push(off.at, off.after); summary.push(off.at, off.after);
			return off.after;
		});
	}, 240_000);
}

for (const readable of [true, false]) {
	const name = `B mid-glide, readable ${readable ? "on" : "off"}`;
	it(`${name}: zoomed 200 percent, panned right, and the canvas turned off while the last pan right still glides; no pen, no resize; finger drags left bring the line numbers and the title back inside the pane`, async () => {
		await arm(name, readable, async (r, rows, summary) => {
			const right = await panRight(r, rows[rows.length - 1]!, rows, 2); summary.push({ ...right, phase: "panned-right" });
			// The flick: six quick moves left and a lift with no hold, so the router's glide starts at the lift.
			await call(r.page, "mark", "flick");
			const x0 = r.g.left + r.g.width * 0.8;
			await touch(r.cdp, "touchStart", x0, r.y);
			for (let i = 1; i <= 6; i++) { await r.page.waitForTimeout(16); await touch(r.cdp, "touchMove", x0 - 70 * i, r.y); }
			await touch(r.cdp, "touchEnd");
			const flight = await call(r.page, "offWhenGliding", 4) as { caught: boolean; waited: number; vx: number; before: Row; at: Row };
			rows.push(flight.before, flight.at); summary.push(flight.before, flight.at);
			if (!flight.caught) throw new Error("premise: no glide was running after the flick, so the canvas did not go off in flight: " + JSON.stringify(flight));
			const after = await call(r.page, "quiet", "canvas-off") as Row; rows.push(after); summary.push(after);
			return after;
		});
	}, 240_000);
}

it("B finger down, readable on: zoomed 200 percent, panned right, and the canvas turned off with the finger still on the glass mid-drag; no pen, no resize; finger drags left bring the line numbers and the title back inside the pane", async () => {
	const name = "B finger down, readable on";
	await arm(name, true, async (r, rows, summary) => {
		const right = await panRight(r, rows[rows.length - 1]!, rows, 2); summary.push({ ...right, phase: "panned-right" });
		await call(r.page, "mark", "held-drag");
		const x0 = r.g.left + r.g.width * 0.8, dx = -r.g.width * 0.6;
		await touch(r.cdp, "touchStart", x0, r.y);
		for (let i = 1; i <= 12; i++) { await r.page.waitForTimeout(16); await touch(r.cdp, "touchMove", x0 + dx * i / 24, r.y); }
		const at = await call(r.page, "offNow") as Row; rows.push(at); summary.push(at);
		for (let i = 13; i <= 24; i++) { await r.page.waitForTimeout(16); await touch(r.cdp, "touchMove", x0 + dx * i / 24, r.y); }
		await r.page.waitForTimeout(150);
		await touch(r.cdp, "touchEnd");
		const after = await call(r.page, "quiet", "canvas-off") as Row; rows.push(after); summary.push(after);
		return after;
	});
}, 240_000);

/** Control, not judged: where the line numbers sit in a note mounted with the canvas off and never zoomed. */
for (const readable of [true, false]) {
	const name = `control, readable ${readable ? "on" : "off"}`;
	it(`${name}, not judged: a note mounted with the canvas off and never zoomed - where the line numbers and the title sit`, async () => {
		const { r, mounted } = await open(readable, false);
		try {
			console.log(`\n[${name}] canvas ${mounted.canvas} at mount, never zoomed: gutter dx ${mounted.gutterDx}, title dx ${mounted.titleDx}, content dx ${mounted.contentDx}, scrollLeft ${mounted.scrollLeft}, range ${mounted.rangeX}\n[${name}] page errors: ${r.errors.length ? r.errors.join(" ; ") : "none"}`);
			all[name] = { mounted, errors: r.errors };
			if (mounted.canvas) throw new Error("premise: the control note reads canvas on");
		} finally {
			out();
			await r.cdp.detach().catch(() => {});
			await r.context.close();
		}
	}, 120_000);
}

type Hold = { outcome: string; attempts: number; ready: boolean; generation: number; columnLocal: number | null; left: number; top: number; fromScale: number; toScale: number; current: boolean } | null;
type Forced = { at: Row; hold: Hold; holdAfterForce: Hold; panXAfterForce: number; floorX: number;
	forced: { kind: string; startSince: number; endSince: number; runsBefore: number; notCancelled?: boolean; scrollTop?: number[]; k?: number; committed?: boolean; target?: string | null; locked?: boolean } };
type AtSince = { row: Row & { sinceSwitch: number }; hold: Hold; standing: Hold; floorX: number };

/** Where a fresh note mounted the arms' way (the canvas on globally, the note's own choice off, never zoomed) puts its
 * line numbers and its title: one mount per readable setting. */
const fresh = new Map<boolean, Row>();
async function freshOff(readable: boolean): Promise<Row> {
	const have = fresh.get(readable);
	if (have) return have;
	const { r, mounted } = await open(readable, true, true);
	try {
		if (mounted.canvas) throw new Error("premise: the fresh note reads canvas on");
		if (r.errors.length) throw new Error("premise: page errors on the fresh note: " + r.errors.join(" ; "));
	} finally {
		await r.cdp.detach().catch(() => {});
		await r.context.close();
	}
	fresh.set(readable, mounted);
	return mounted;
}

/** Control, not judged: the same, read on its own so its numbers are on record before the arms use them. */
for (const readable of [true, false]) {
	const name = `control, note off, readable ${readable ? "on" : "off"}`;
	it(`${name}, not judged: a note mounted with the canvas on globally and its own choice off, never zoomed - where the line numbers and the title sit`, async () => {
		const mounted = await freshOff(readable);
		console.log(`\n[${name}] canvas ${mounted.canvas} at mount, never zoomed: gutter dx ${mounted.gutterDx}, title dx ${mounted.titleDx}, content dx ${mounted.contentDx}, scrollLeft ${mounted.scrollLeft}, range ${mounted.rangeX}, pan x ${mounted.panX}`);
		all[name] = { mounted };
		out();
	}, 120_000);
}

const FORCING = {
	D0: "nothing forced",
	D1: "a wheel event on the scroller",
	D2: "the scroller's scrollTop moved 1 px",
	D3: "a second commit at the same scale",
	D4: "a pen down (frame locked)",
} as const;

for (const readable of [true, false]) {
	for (const kind of Object.keys(FORCING) as Array<keyof typeof FORCING>) {
		const name = `${kind}, readable ${readable ? "on" : "off"}`;
		// D4 is not run: its pen down runs the overlay's measure itself before the frame locks (the order premise).
		const arm = kind === "D4" ? it.skip : it;
		arm(`${name}: zoomed 200 percent, panned to the right end, the canvas turned off by the note's button with ${FORCING[kind]} before the settle measure; no side offset on the switch frame or one second later, at 100 percent`, async () => {
			const control = await freshOff(readable);
			const { r, mounted } = await open(readable);
			const rows: Row[] = [mounted];
			try {
				const zoomed = await call(r.page, "pinchTo", 2) as Row; rows.push(zoomed);
				// Premises: a premise that fails makes the arm invalid, not red.
				if (Math.abs(zoomed.k - 2) > 0.02) throw new Error("premise: the pinch did not settle at 200 percent: " + JSON.stringify(zoomed));
				const right = await panRight(r, zoomed, rows, 6);
				await call(r.page, "traceMeasures");
				const sw = await call(r.page, "offForced", kind) as Forced; rows.push(sw.at);
				const lift = kind === "D4" ? await call(r.page, "penUpAfter", 4) as { since: number; lockedBefore: boolean; lockedAfter: boolean } | null : null;
				const plus = await call(r.page, "atSince", 1000, "plus-1s") as AtSince; rows.push(plus.row);
				await call(r.page, "stopTraj");
				const trace = await call(r.page, "trace") as Trace;
				const runs = (trace.measures ?? []).filter(m => m.ev !== "request");
				const retires = (trace.calls ?? []).filter(c => c.name === "retirePanSettle").map(c => `+${c.sinceSwitch} ms ${String(c.arg)} (pan x ${(c.panXBefore as number).toFixed(1)} -> ${(c.panXAfter as number).toFixed(1)})`);
				const f = sw.forced;
				const record = {
					panX: { switchFrame: sw.at.panX, afterForce: sw.panXAfterForce, plus1s: plus.row.panX },
					hold: { atSwitch: sw.hold, afterForce: sw.holdAfterForce, plus1s: plus.hold, standingAt1s: plus.standing },
					retires, floorX: { switchFrame: sw.floorX, plus1s: plus.floorX }, rangeX: { panned: right.rangeX, switchFrame: sw.at.rangeX, plus1s: plus.row.rangeX },
					order: { forcingStart: f.startSince, forcingEnd: f.endSince, runsBeforeForcing: f.runsBefore, firstRun: runs[0] ?? null }, forced: f, lift,
					judged: { sinceSwitch: plus.row.sinceSwitch, k: plus.row.k, panXSwitchFrame: sw.at.panX, panX: plus.row.panX },
					vertical: { scrollTop: { panned: right.scrollTop, switchFrame: sw.at.scrollTop, plus1s: plus.row.scrollTop }, panY: { panned: right.panY, switchFrame: sw.at.panY, plus1s: plus.row.panY } },
					edges: { gutterDx: plus.row.gutterDx, titleDx: plus.row.titleDx, freshGutterDx: control.gutterDx, freshTitleDx: control.titleDx,
						gutterGap: +(plus.row.gutterDx - control.gutterDx).toFixed(2), titleGap: +(plus.row.titleDx - control.titleDx).toFixed(2) },
				};
				const pans = panStory(trace);
				console.log(`\n[${name}] ${FORCING[kind]}\n${table([right, sw.at, plus.row])}\n[${name}] fresh note-off note: gutter dx ${control.gutterDx}, title dx ${control.titleDx}; at one second gutter gap ${record.edges.gutterGap}, title gap ${record.edges.titleGap} (recorded, not judged)\n[${name}] record ${JSON.stringify(record)}\n[${name}] measure runs after the switch ${JSON.stringify(trace.measures ?? [])}\n[${name}] side offset: ${pans}\n[${name}] every row\n${table(rows)}\n[${name}] page errors: ${r.errors.length ? r.errors.join(" ; ") : "none"}`);
				all[name] = { record, rows, trace, pans, control, errors: r.errors };
				if (sw.at.canvas) throw new Error("premise: the note still reads canvas on after its button: " + JSON.stringify(sw.at));
				// The order: an arm counts only if its forcing ran before the overlay's measure did.
				if (f.runsBefore !== 0) throw new Error(`premise: the overlay's measure ran ${f.runsBefore} time(s) before the forcing`);
				if (kind === "D1" && !retires.some(s => s.includes(" wheel "))) throw new Error("premise: the wheel event did not reach the overlay's wheel listener");
				if (kind === "D2" && (!f.scrollTop || f.scrollTop[1] === f.scrollTop[0])) throw new Error("premise: scrollTop did not move: " + JSON.stringify(f));
				if (kind === "D3" && f.committed !== true) throw new Error("premise: the same-scale commit was refused: " + JSON.stringify(f));
				if (kind === "D4" && f.locked !== true) throw new Error("premise: the pen down did not lock the frame: " + JSON.stringify(f));
				// The judge: no side offset on the switch frame and one second after it, the scale back at 100 percent.
				expect.soft(Math.abs(sw.at.panX), `[${name}] the side offset on the switch frame: ${JSON.stringify(record.panX)}`).toBeLessThanOrEqual(1);
				expect.soft(plus.row.k, `[${name}] the scale one second after the switch`).toBeCloseTo(1, 6);
				expect.soft(Math.abs(plus.row.panX), `[${name}] the side offset one second after the switch: ${JSON.stringify(record.panX)}`).toBeLessThanOrEqual(1);
			} catch (error) {
				const trace = await call(r.page, "trace").catch(() => null);
				all[name] = { ...((all[name] as object | undefined) ?? {}), invalid: String(error), rows, trace, errors: r.errors };
				console.log(`\n[${name}] INVALID: ${String(error)}\n${table(rows)}`);
				throw error;
			} finally {
				out();
				await r.cdp.detach().catch(() => {});
				await r.context.close();
			}
		}, 240_000);
	}
}
