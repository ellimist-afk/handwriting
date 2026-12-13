/**
 * Row 27 L2: after a tinted word's group has its pin moved off the word,
 * what shows tinted and what Backspace, Delete or a cut takes are only the tinted groups still on the word.
 * Harness: Row27L2TintMovedPin.test.ts, with a fourth group g-word2 on the same word for c and e.
 *
 * Run: npx vitest run --config vitest.render.mts test/render/Row27L2TintShown.test.ts
 */
import { beforeAll, afterAll, it, expect } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { chromium, type Browser, type BrowserContext, type CDPSession, type Page } from "playwright";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";
import { targetAt } from "../../src/inline/InkAttachments";

const MINIMAL_CSS = readFileSync(fileURLToPath(new URL("./fixtures/minimal-9.0.2-theme.css", import.meta.url)), "utf8");
const PAGE_ID = "row27-l2-shown-0001";
const P1 = "The chemist wrote benzene here.", P2 = "Then beside the ring she drew more.", P3 = "Paragraph target words.", P4 = "A last line with plain words.";
const TEXT = "A first line of the note.\n\n" + P1 + "\n\n" + P2 + "\n\n" + P3 + "\n\n" + P4;
const at = (w: string) => TEXT.indexOf(w);
const GROUPS = [
	{ id: "g-word", target: targetAt(TEXT, at("benzene"), at("benzene") + 7, "range") },
	{ id: "g-long", target: targetAt(TEXT, at("beside the ring"), at("beside the ring") + 15, "range") },
	{ id: "g-para", target: targetAt(TEXT, at(P3), at(P3) + P3.length, "paragraph") },
	{ id: "g-word2", target: targetAt(TEXT, at("benzene"), at("benzene") + 7, "range") },
];
const WIDE = 900;

const PAGE = `
import { EditorState } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { history, historyKeymap } from "@codemirror/commands";
import { Platform } from "obsidian";
import { inlineInk, inkOverlayExtension, setScrollExpansionEnabled, setInlineTool } from "../../src/inline/InkOverlay";
import { instances } from "../../src/inline/InkOverlayRegistry";
import { setPenInk } from "../../src/inline/PenInk";
import { markPenHardwareSeen } from "../../src/inline/PenToolsMode";
import { tintOf, tintedIds } from "../../src/inline/AttachSelection";
import { attachPinsOf, pinHead } from "../../src/inline/AttachDecoration";
import { installObsidianDom } from "./obsidianDom";
import { editorInfoField } from "./iphoneObsidianStub";
import { parsePage } from "../../src/model/PageData";

// A Windows touch laptop: a mouse, a finger, a pen seen once (so the mouse is the editor's and a double-click selects a word).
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
const path = "Row27 L2.md";
let p = null;
// The last finger pointer event the page saw, and the tap fallout eater's window listeners, for the steps' waits.
let seen = null;
const eaters = new Set();
for (const type of ["pointerdown", "pointermove", "pointerup"]) window.addEventListener(type, e => { if (e.pointerType === "touch") seen = { type, x: e.clientX, y: e.clientY }; }, { capture: true });
const winAdd = window.addEventListener, winRemove = window.removeEventListener;
window.addEventListener = function (type, fn, o) { if (type === "click" && o && o.capture && o.passive === false) eaters.add(fn); return winAdd.call(this, type, fn, o); };
window.removeEventListener = function (type, fn, o) { if (type === "click") eaters.delete(fn); return winRemove.call(this, type, fn, o); };

function installSizer(view) {
	const sizer = document.createElement("div"); sizer.className = "cm-sizer";
	const container = document.createElement("div"); container.className = "cm-contentContainer";
	view.contentDOM.parentElement.insertBefore(sizer, view.contentDOM); sizer.appendChild(container); container.appendChild(view.contentDOM);
	void view.scrollDOM.clientWidth;
}

async function openPane(text, width, top) {
	const pane = document.body.appendChild(document.createElement("div"));
	pane.className = "markdown-source-view mod-cm6";
	pane.style.cssText = "position:absolute;left:20px;top:" + top + "px;width:" + width + "px;height:700px;overflow:hidden";
	const view = new EditorView({ parent: pane, state: EditorState.create({ doc: text, extensions: [history(), keymap.of(historyKeymap), EditorView.lineWrapping,
		editorInfoField.init(() => ({ app: { commands: { executeCommandById: () => false }, vault: { getConfig: () => undefined } }, file: { path }, editor: {} })), inkOverlayExtension(),
		EditorView.theme({ "&": { width: "100%", height: "700px" }, ".cm-scroller": { overflowY: "auto", overflowX: "hidden" } })] }) });
	installSizer(view);
	for (let i = 0; i < 200 && inlineInk.strokes(path).length === 0; i++) await settle(2);
	await settle(12); await measured(view); await settle(8);
	const overlay = [...instances].find(o => o.view === view);
	if (!overlay) throw new Error("no overlay for the pane");
	return { pane, view, overlay };
}

const readRef = (q, pos) => new Promise(res => q.view.requestMeasure({ read: () => q.overlay.followRefAt(pos), write: res }));
function shownStrokes(idsOf) { const want = new Set(idsOf); return p.overlay.noteStrokes(path).filter(s => want.has(s.id)); }
function shownBox(idsOf) {
	const ms = shownStrokes(idsOf);
	if (ms.length === 0) return null;
	let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
	for (const s of ms) { x0 = Math.min(x0, s.bbox.x); y0 = Math.min(y0, s.bbox.y); x1 = Math.max(x1, s.bbox.x + s.bbox.width); y1 = Math.max(y1, s.bbox.y + s.bbox.height); }
	return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}
/** The tint's sign, as AttachWordCut reads it: translucent pixels near the selection colour in the group's box. */
function tintIn(idsOf) {
	const box = shownBox(idsOf);
	if (!box) return 0;
	const o = p.overlay, cam = o.camera, c = o.committedCanvas, cr = c.getBoundingClientRect(), wrap = o.container.getBoundingClientRect();
	const a = cam.worldToScreen(box.x, box.y), b = cam.worldToScreen(box.x + box.width, box.y + box.height), k = c.width / cr.width;
	const dev = (sx, sy) => ({ x: (wrap.left + sx * o.cssScale - cr.left) * k, y: (wrap.top + sy * o.cssScale - cr.top) * k });
	const p0 = dev(a.x, a.y), p1 = dev(b.x, b.y);
	const raw = getComputedStyle(p.view.dom).getPropertyValue("--text-selection").trim();
	const g0 = document.createElement("canvas").getContext("2d"); g0.fillStyle = "#000000"; g0.fillStyle = raw;
	const s = String(g0.fillStyle), hex = /^#([0-9a-f]{6})$/i.exec(s), rgba = /^rgba?\\((\\d+), (\\d+), (\\d+)(?:, ([\\d.]+))?\\)$/.exec(s);
	const rgb = hex ? [0, 2, 4].map(i => parseInt(hex[1].slice(i, i + 2), 16)) : rgba ? [1, 2, 3].map(i => Number(rgba[i])) : null;
	const x = Math.max(0, Math.floor(p0.x)), y = Math.max(0, Math.floor(p0.y)), w = Math.min(c.width - x, Math.ceil(p1.x) - x), h = Math.min(c.height - y, Math.ceil(p1.y) - y);
	if (w <= 0 || h <= 0 || !rgb) return 0;
	const img = c.getContext("2d").getImageData(x, y, w, h).data;
	let n = 0;
	for (let i = 0; i < img.length; i += 4) {
		const al = img[i + 3];
		if (al < 10 || al > 220) continue;
		if (Math.abs(img[i] - rgb[0]) <= 30 && Math.abs(img[i + 1] - rgb[1]) <= 30 && Math.abs(img[i + 2] - rgb[2]) <= 30) n++;
	}
	return n;
}
function center(pos) {
	const a = p.view.coordsAtPos(pos), b = p.view.coordsAtPos(pos + 1);
	return { x: (a.left + b.right) / 2, y: (a.top + a.bottom) / 2 };
}
/** World to client px, the inverse of the tint read's mapping. */
function worldToClient(w) {
	const o = p.overlay, s = o.camera.worldToScreen(w.x, w.y), wrap = o.container.getBoundingClientRect();
	return { x: wrap.left + s.x * o.cssScale, y: wrap.top + s.y * o.cssScale };
}
/** Client px to world as the router hands a finger to the overlay: its sample, then the camera. */
function clientToWorld(c) {
	const o = p.overlay, r = o.router;
	r.refreshRect();
	const s = r.sampleFrom({ clientX: c.x, clientY: c.y, pressure: 0.5, tiltX: 0, tiltY: 0, timeStamp: performance.now(), pointerType: "touch", width: 8, height: 8 });
	return o.camera.screenToWorld(s.x, s.y);
}
const recsOf = list => list.map(a => ({ id: a.id, strokeIds: a.strokeIds, target: a.target ? [a.target.from, a.target.to] : null }));

window.r27 = {
	async open(sidecar, pageId, text) {
		setPenInk(true); setScrollExpansionEnabled(false); setInlineTool("pen");
		sidecars.set(pageId, sidecar); ids.set(path, pageId);
		p = await openPane(text, ${WIDE}, 40);
		await quiet(p.view);
		p.view.focus();
		await quiet(p.view);
		return true;
	},
	at(pos) { return center(pos); },
	async quiet() { await quiet(p.view); return true; },
	/** The page saw a finger's pointer event of this type at this client point. */
	saw(type, x, y) { return !!seen && seen.type === type && Math.abs(seen.x - x) <= 1 && Math.abs(seen.y - y) <= 1; },
	/** No finger, stroke, fling or ownership tail on the router, and no tap fallout eater on the window. */
	settled() {
		const r = p.overlay.router;
		return eaters.size === 0 && r.activePenId == null && r.ownershipFn == null && r.ownershipDisarmTimer == null && performance.now() >= r.ownershipTailUntil
			&& r.flingRaf === 0 && r.touchPos.size === 0 && r.liveTouchIds.size === 0 && r.guardTouches.size === 0;
	},
	/** The finger lifted at this point and its contact is over. */
	lifted(x, y) { return this.saw("pointerup", x, y) && this.settled(); },
	/** Settled, the guard re-armed after the last lift, and no gate holding a new touch. */
	idle() { const r = p.overlay.router; return this.settled() && r.rearmTimer == null && !r.anyGateBlocksNewTouch(performance.now()); },
	async clip(type) {
		const data = new DataTransfer(), ev = new ClipboardEvent(type, { clipboardData: data, bubbles: true, cancelable: true });
		p.view.contentDOM.dispatchEvent(ev);
		await quiet(p.view);
		return { text: data.getData("text/plain"), prevented: ev.defaultPrevented };
	},
	async caret(pos) { p.view.dispatch({ selection: { anchor: pos }, userEvent: "select.pointer" }); await quiet(p.view); return true; },
	/** A client point on the group's ink: the middle point of its second stroke as shown, and its world round trip. */
	inkPoint(idsOf) {
		const s = shownStrokes(idsOf)[1] ?? shownStrokes(idsOf)[0];
		if (!s) return null;
		const w = s.points[Math.floor(s.points.length / 2)], c = worldToClient(w), back = clientToWorld(c);
		return { x: c.x, y: c.y, world: { x: w.x, y: w.y }, back };
	},
	/** This group's pin as drawn (attachPinsOf), its head in client px, and what a finger there hits (attachPinAt, "touch"). */
	pinPoint(id) {
		const o = p.overlay, pins = attachPinsOf(o, inlineInk.attachments(path), inlineInk.strokes(path), inlineInk.generation(path));
		const pin = pins.find(x => x.id === id);
		if (!pin) return { pins: pins.map(x => x.id), x: null, y: null, at: null, hit: null };
		const c = worldToClient(pinHead(pin.at, o.camera.snapshot.zoom, o.cssScale)), hit = o.attachPinAt(clientToWorld(c), "touch");
		return { pins: pins.map(x => x.id), x: c.x, y: c.y, at: { x: pin.at.x, y: pin.at.y }, hit: hit ? hit.id : null };
	},
	/** Where a contact landing at client c must lift so the pin's point (at) lands on client target t. */
	dragEnd(c, pinAt, t) {
		const cw = clientToWorld(c), tw = clientToWorld(t);
		return worldToClient({ x: cw.x + (tw.x - pinAt.x), y: cw.y + (tw.y - pinAt.y) });
	},
	read(word) {
		const o = p.overlay, list = inlineInk.attachments(path), main = p.view.state.selection.main, t = tintOf(o);
		return {
			sel: [main.from, main.to], doc: p.view.state.doc.toString(), recs: recsOf(list),
			ids: inlineInk.strokes(path).map(s => s.id).sort(), strokes: inlineInk.strokes(path).length,
			tint: tintIn(word), shown: [...tintedIds(o)], tintState: t ? { from: t.from, to: t.to, ids: t.ids } : null,
			inkSel: [...o.selection.strokeIds].sort(), focused: p.view.hasFocus,
			active: document.activeElement ? document.activeElement.className.toString().slice(0, 40) : null,
			follows: list.map(a => o.lineAnchors.follow.followsText(a.id)),
		};
	},
};
`;

let browser: Browser, script: string;
let prep: { refs: Array<{ x: number; y: number }>; sig: { width: number; fontPx: number } };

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
	setPenInk(true); setScrollExpansionEnabled(false); setInlineTool("pen");
	const pane = document.body.appendChild(document.createElement("div"));
	pane.className = "markdown-source-view mod-cm6";
	pane.style.cssText = "position:absolute;left:20px;top:40px;width:${WIDE}px;height:700px;overflow:hidden";
	const view = new EditorView({ parent: pane, state: EditorState.create({ doc: text, extensions: [EditorView.lineWrapping,
		editorInfoField.init(() => ({ app: { commands: { executeCommandById: () => false } }, file: { path: "Row27 L2.md" }, editor: {} })), inkOverlayExtension(),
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

async function bundle(contents: string, name: string): Promise<string> {
	const b = await build({ stdin: { contents, resolveDir: fileURLToPath(new URL(".", import.meta.url)), loader: "ts", sourcefile: name },
		bundle: true, write: false, format: "iife", platform: "browser", alias: { obsidian: fileURLToPath(new URL("./iphoneObsidianStub.ts", import.meta.url)) } });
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
	script = await bundle(PAGE, "row27L2Page.ts");
	const prepScript = await bundle(PREP, "row27L2Prep.ts");
	browser = await chromium.launch({ headless: true });
	const { context, page } = await newPage(prepScript);
	try {
		prep = (await page.evaluate(([t, f]) => (window as any).prep(t, f), [TEXT, GROUPS.map((g) => g.target.from)] as const)) as typeof prep;
	} finally { await context.close(); }
}, 180_000);
afterAll(async () => { await browser?.close(); });

const call = (p: Page, method: string, ...args: unknown[]) => p.evaluate(([m, a]) => (window as any).r27[m](...a), [method, args] as const);
/** Waits until the page's r27[name](...args) reads true: the state the next step needs. */
const until = (p: Page, name: string, ...args: unknown[]) => p.waitForFunction(([m, a]) => (window as any).r27[m](...a), [name, args] as const);
const touch = (cdp: CDPSession, type: string, x: number, y: number) =>
	cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y, id: 1, radiusX: 4, radiusY: 4, force: 0.5 }] } as never);

/** Four short strokes per group, 30 world units right of its line's start and 8 below its top (AttachWordCut's). */
function strokesOf(gi: number) {
	const ref = prep?.refs[gi] ?? { x: 100, y: 100 + 60 * gi }, out: Array<{ id: string; tool: string; color: string; width: number; createdAt: number; pts: number[] }> = [];
	for (let k = 0; k < 4; k++) {
		const x0 = ref.x + (gi === 3 ? 150 : 30) + 22 * k, y0 = ref.y + 8 + (k % 2) * 4, pts: number[] = [];
		for (let i = 0; i <= 8; i++) pts.push(x0 + 2 * i, y0 + Math.sin(i) * 3, 0.5, i * 8);
		out.push({ id: `${GROUPS[gi]!.id}-s${k}`, tool: "pen", color: "#ffffff", width: 3, createdAt: 1, pts });
	}
	return out;
}
function sidecarText(n: number) {
	const gs = GROUPS.slice(0, n);
	const strokes = gs.flatMap((_, gi) => strokesOf(gi));
	const attachments = gs.map((g, gi) => {
		const s = strokesOf(gi), first = s[0]!;
		return { v: 1, id: g.id, strokeIds: s.map((x) => x.id), target: g.target, ref: { ...prep.refs[gi]! }, layout: { width: prep.sig.width, font: prep.sig.fontPx }, probe: { id: first.id, x: first.pts[0]!, y: first.pts[1]! } };
	});
	return JSON.stringify({ schemaVersion: 1, pageId: PAGE_ID, surface: "inline", strokes, textBoxes: [], images: [], attachments });
}

type Rec = { id: string; strokeIds: string[]; target: number[] | null };
type Read = { sel: number[]; doc: string; recs: Rec[]; ids: string[]; strokes: number; tint: number; shown: string[]; tintState: { from: number; to: number; ids: string[] } | null; inkSel: string[]; focused: boolean; active: string | null; follows: boolean[] };
type Pt = { x: number; y: number };

const WORD_IDS = strokesOf(0).map((s) => s.id);
const range = (w: string) => [at(w), at(w) + w.length];
const CUT_DOC = TEXT.replace("benzene", "");
/** "plain" in the note after "benzene" is cut: seven places earlier. */
const PLAIN_AFTER_CUT = [at("plain") - 7, at("plain") - 7 + 5];

/** Open, double-click "benzene", finger-tap g-word, drag its pin onto "plain"; every read on the way. */
async function stepsToMovedPin(n = 3) {
	const { context, page } = await newPage(script);
	const errors: string[] = [];
	page.on("pageerror", (e) => errors.push(String(e.message).slice(0, 200)));
	const cdp = await context.newCDPSession(page);
	const read = async () => (await call(page, "read", WORD_IDS)) as Read;
	const quiet = () => call(page, "quiet");
	const dbl = async () => { const c = (await call(page, "at", at("benzene") + 1)) as Pt; await page.mouse.dblclick(c.x, c.y); await quiet(); };
	await call(page, "open", sidecarText(n), PAGE_ID, TEXT);
	const r0 = await read();
	expect([r0.recs.length, r0.follows, r0.strokes], `premise: three groups each following its text, twelve strokes\n${JSON.stringify(r0)}`).toEqual([n, Array(n).fill(true), 4 * n]);
	await dbl();
	const afterDbl = await read();
	// The finger tap on g-word's ink: down and up at one point, well inside the tap limits.
	const ink = (await call(page, "inkPoint", WORD_IDS)) as { x: number; y: number; world: Pt; back: Pt } | null;
	if (!ink) throw new Error("no ink point for g-word");
	await until(page, "idle"); // past any palm or pen window
	await touch(cdp, "touchStart", ink.x, ink.y);
	await until(page, "saw", "pointerdown", ink.x, ink.y);
	await touch(cdp, "touchEnd", ink.x, ink.y);
	await until(page, "lifted", ink.x, ink.y); // past the tap fallout window
	await quiet();
	const afterTap = await read();
	// The pin drag: the finger lands on the selected group's pin and moves so the pin's point lands on "plain".
	const pin = (await call(page, "pinPoint", "g-word")) as { pins: string[]; x: number | null; y: number | null; at: Pt | null; hit: string | null };
	const target = (await call(page, "at", at("plain") + 2)) as Pt;
	let end: Pt | null = null;
	if (pin.x !== null && pin.y !== null && pin.at !== null && pin.hit === "g-word") {
		end = (await call(page, "dragEnd", { x: pin.x, y: pin.y }, pin.at, target)) as Pt;
		await until(page, "idle");
		await touch(cdp, "touchStart", pin.x, pin.y);
		const steps = 20;
		for (let i = 1; i <= steps; i++) {
			await until(page, "saw", i === 1 ? "pointerdown" : "pointermove", pin.x + ((end.x - pin.x) * (i - 1)) / steps, pin.y + ((end.y - pin.y) * (i - 1)) / steps);
			await touch(cdp, "touchMove", pin.x + ((end.x - pin.x) * i) / steps, pin.y + ((end.y - pin.y) * i) / steps);
		}
		await until(page, "saw", "pointermove", end.x, end.y);
		await touch(cdp, "touchEnd", end.x, end.y);
		await until(page, "lifted", end.x, end.y);
		await quiet();
	}
	const afterDrag = await read();
	const gwordAfterDrag = afterDrag.recs.find((r) => r.id === "g-word");
	console.log(`[R27-L2 steps] ${JSON.stringify({ ink, pin, target, end, afterDbl, afterTap, afterDrag, errors })}`);
	// The steps' premises, each read before the key.
	expect([afterDbl.sel, afterDbl.tintState?.ids ?? null, afterDbl.tint > 20], "premise: the double-click selects benzene and tints g-word").toEqual([range("benzene"), n === 4 ? ["g-word", "g-word2"] : ["g-word"], true]);
	expect([afterTap.inkSel, pin.hit], "premise: the tap selects g-word's four strokes, and a finger on its pin's head hits the pin").toEqual([WORD_IDS.slice().sort(), "g-word"]);
	expect(gwordAfterDrag?.target, "premise: the pin drag moved g-word onto plain").toEqual(range("plain"));
	return { context, page, cdp, errors, read, quiet, dbl, afterTap, afterDrag };
}

const WORD2_IDS = strokesOf(3).map((s) => s.id);
const recOf = (r: Read, id: string) => r.recs.find((x) => x.id === id)?.target ?? null;
const has = (r: Read, want: string[]) => want.filter((id) => r.ids.includes(id));

/** Drags g-word's pin from where it shows so its point lands on the word at pos. */
async function dragPin(t: { page: Page; cdp: CDPSession; quiet: () => Promise<unknown> }, pos: number) {
	const pin = (await call(t.page, "pinPoint", "g-word")) as { x: number | null; y: number | null; at: Pt | null; hit: string | null };
	if (pin.x === null || pin.y === null || pin.at === null || pin.hit !== "g-word") throw new Error(`no g-word pin: ${JSON.stringify(pin)}`);
	const target = (await call(t.page, "at", pos)) as Pt, end = (await call(t.page, "dragEnd", { x: pin.x, y: pin.y }, pin.at, target)) as Pt;
	await until(t.page, "idle");
	await touch(t.cdp, "touchStart", pin.x, pin.y);
	for (let i = 1; i <= 20; i++) {
		await until(t.page, "saw", i === 1 ? "pointerdown" : "pointermove", pin.x + ((end.x - pin.x) * (i - 1)) / 20, pin.y + ((end.y - pin.y) * (i - 1)) / 20);
		await touch(t.cdp, "touchMove", pin.x + ((end.x - pin.x) * i) / 20, pin.y + ((end.y - pin.y) * i) / 20);
	}
	await until(t.page, "saw", "pointermove", end.x, end.y);
	await touch(t.cdp, "touchEnd", end.x, end.y);
	await until(t.page, "lifted", end.x, end.y);
	await t.quiet();
}

it("row 27 L2 b: after the pin drag, before any key, g-word is not painted tinted and the shown set leaves it out", async () => {
	const t = await stepsToMovedPin();
	try {
		const r = t.afterDrag;
		console.log(`[R27-L2 b] ${JSON.stringify({ tapTint: t.afterTap.tint, dragTint: r.tint, shown: r.shown, tintState: r.tintState })}`);
		expect(t.afterTap.tint, "premise: g-word painted tinted before the drag").toBeGreaterThan(20);
		expect([r.tint <= 20, r.shown], "after the drag nothing is painted tinted and tintedIds leaves g-word out").toEqual([true, []]);
		expect(r.tintState?.ids ?? null, "the tint record keeps the picked id").toEqual(["g-word"]);
		expect(t.errors, "page errors").toEqual([]);
	} finally { await t.context.close(); }
}, 120_000);

it("row 27 L2 c: two groups on the word, one pin moved: Backspace takes the word and the group still on it", async () => {
	const t = await stepsToMovedPin(4);
	try {
		const word2Tint = ((await call(t.page, "read", WORD2_IDS)) as Read).tint;
		console.log(`[R27-L2 c drag] ${JSON.stringify({ shown: t.afterDrag.shown, wordTint: t.afterDrag.tint, word2Tint })}`);
		expect([t.afterDrag.shown, t.afterDrag.tint <= 20, word2Tint > 20], "after the drag only g-word2 shows tinted").toEqual([["g-word2"], true, true]);
		await t.page.keyboard.press("Backspace");
		await t.quiet();
		const del = await t.read();
		console.log(`[R27-L2 c Backspace] ${JSON.stringify({ del, errors: t.errors })}`);
		expect(del.doc === CUT_DOC, "Backspace takes benzene").toBe(true);
		expect.soft([has(del, WORD_IDS), recOf(del, "g-word")], "g-word's strokes and record stay, on plain").toEqual([WORD_IDS, PLAIN_AFTER_CUT]);
		expect.soft([has(del, WORD2_IDS), recOf(del, "g-word2")], "g-word2 goes with the word").toEqual([[], null]);
		expect(t.errors, "page errors").toEqual([]);
	} finally { await t.context.close(); }
}, 120_000);

it("row 27 L2 d: the tapped ink stays selected and Backspace on the word does not delete it", async () => {
	const t = await stepsToMovedPin();
	try {
		expect([t.afterDrag.inkSel, t.afterDrag.sel], "premise: g-word's strokes ink-selected and benzene text-selected at the key").toEqual([WORD_IDS.slice().sort(), range("benzene")]);
		await t.page.keyboard.press("Backspace");
		await t.quiet();
		const del = await t.read();
		console.log(`[R27-L2 d Backspace] ${JSON.stringify({ del, errors: t.errors })}`);
		expect(del.doc === CUT_DOC, "Backspace takes benzene").toBe(true);
		expect.soft(has(del, WORD_IDS), "the selected ink is not deleted by the key").toEqual(WORD_IDS);
		expect(t.errors, "page errors").toEqual([]);
	} finally { await t.context.close(); }
}, 120_000);

for (const how of ["Delete", "cut"] as const) {
	it(`row 27 L2 e: ${how} as Backspace, and one undo puts the word and g-word2 back`, async () => {
		const t = await stepsToMovedPin(4);
		try {
			if (how === "cut") {
				const c = (await call(t.page, "clip", "cut")) as { text: string; prevented: boolean };
				expect(c.text, "the cut's text").toBe("benzene");
			} else {
				await t.page.keyboard.press("Delete");
				await t.quiet();
			}
			const del = await t.read();
			console.log(`[R27-L2 e ${how}] ${JSON.stringify({ del, errors: t.errors })}`);
			expect(del.doc === CUT_DOC, `${how} takes benzene`).toBe(true);
			expect.soft([has(del, WORD_IDS), recOf(del, "g-word"), has(del, WORD2_IDS), recOf(del, "g-word2")], "g-word stays on plain, g-word2 goes").toEqual([WORD_IDS, PLAIN_AFTER_CUT, [], null]);
			await t.page.keyboard.press("Control+z");
			await t.quiet();
			const undo = await t.read();
			console.log(`[R27-L2 e ${how} undo] ${JSON.stringify({ undo })}`);
			expect(undo.doc === TEXT, "one undo puts benzene back").toBe(true);
			expect.soft([has(undo, WORD_IDS), recOf(undo, "g-word"), has(undo, WORD2_IDS), recOf(undo, "g-word2")], "and g-word2 with it; g-word still on plain").toEqual([WORD_IDS, range("plain"), WORD2_IDS, range("benzene")]);
			expect(t.errors, "page errors").toEqual([]);
		} finally { await t.context.close(); }
	}, 120_000);
}

it("row 27 L2 g: the pin dragged back onto the word: tinted again, and Backspace takes it", async () => {
	const t = await stepsToMovedPin();
	try {
		await dragPin(t, at("benzene") + 2);
		const back = await t.read();
		console.log(`[R27-L2 g back] ${JSON.stringify({ back, errors: t.errors })}`);
		expect([recOf(back, "g-word"), back.sel, back.shown, back.tint > 20], "g-word back on benzene, benzene still selected, tinted again").toEqual([range("benzene"), range("benzene"), ["g-word"], true]);
		await t.page.keyboard.press("Backspace");
		await t.quiet();
		const del = await t.read();
		console.log(`[R27-L2 g Backspace] ${JSON.stringify({ del, errors: t.errors })}`);
		expect(del.doc === CUT_DOC, "Backspace takes benzene").toBe(true);
		expect.soft([has(del, WORD_IDS), recOf(del, "g-word")], "Backspace takes g-word with the word").toEqual([[], null]);
		expect(t.errors, "page errors").toEqual([]);
	} finally { await t.context.close(); }
}, 120_000);
