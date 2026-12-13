/** One box round attached ink, and the page reach covering it, after its pin is dragged far up and dropped. */
import { afterAll, beforeAll, expect, it } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { readFileSync, writeFileSync } from "node:fs";
import { chromium, type Browser, type BrowserContext, type CDPSession, type Page } from "playwright";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";
import { penMove, penPress, penRelease, penStroke } from "./cdpPen";

declare const process: { env: Record<string, string | undefined> };
const MINIMAL_CSS = readFileSync(fileURLToPath(new URL("./fixtures/minimal-9.0.2-theme.css", import.meta.url)), "utf8");
/** ATTACH_BOX_OUT=<folder>: one JSON per cell. */
const OUT = process.env.ATTACH_BOX_OUT;
const PAGE_ID = "attachbox-0001";
const WORDS = ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot", "golf", "hotel", "india", "juliett"];
/** Forty short lines, no blank line between them. */
const TEXT = Array.from({ length: 40 }, (_, i) => `${WORDS[i % WORDS.length]} line ${i + 1} ${WORDS[(i + 3) % WORDS.length]}`).join("\n");
/** The line the ink is written over and attached to, 1-based. */
const INK_LINE = 30;
const PANE = { w: 900, h: 700, top: 40 };
/** Scrolled so line 30 sits in the lower half of the view and the first lines are above it. */
const START_SCROLL = 340;
const SCROLL_AFTER = -150;
/** A desktop settings copy's runtime keys, as the plugin applies them at load. */
const SETTINGS = {
	penTools: "show", noteZoomControls: "show", toolbarCorner: "top-right",
	stripFoldOrder: ["editor:redo", "handwriting:inline-tool-pan", "handwriting:pen-ink-toggle", "handwriting:paste-ink", "handwriting:copy-selected-ink", "handwriting:inline-tool-space"],
	extendCanvasWhileScrolling: false, inkSizes: { pen: 0.3, highlighter: 1 }, pressureSensitivity: true, strokePrediction: true, inkSmoothing: true,
	penReticle: true, inkColors: { pen: "#5f6673", highlighter: "#3bc9db" }, eraserRadiusPx: 19, eraserMode: "stroke", shapeSnap: true, autoAttach: false, mouseInk: false,
};

const PAGE = `
import { EditorState } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { history, historyKeymap } from "@codemirror/commands";
import { Platform } from "obsidian";
import { inlineInk, inkOverlayExtension, setScrollExpansionEnabled, setInlineTool } from "../../src/inline/InkOverlay";
import { instances } from "../../src/inline/InkOverlayRegistry";
import { setPenInk } from "../../src/inline/PenInk";
import { markPenHardwareSeen, setPenToolsMode } from "../../src/inline/PenToolsMode";
import { setMouseInk } from "../../src/inline/MouseInk";
import { setAutoAttach } from "../../src/inline/AutoAttach";
import { setPressureSensitivity } from "../../src/ink/PenStyle";
import { setInkShaping } from "../../src/ink/InkShape";
import { setInkColorHex } from "../../src/ink/InkColor";
import { setPrediction } from "../../src/inline/StrokePrediction";
import { setNoteZoomControlsMode, setZoomBarCanvasEnabled } from "../../src/inline/NoteZoomControlsMode";
import { setInkSizeMult, setEraserRadiusPx, setToolbarCorner, setShapeSnap, setPenReticle, setEraserWholeStrokes } from "../../src/inline/InkOverlayToolState";
import { setStripFoldOrder } from "../../src/inline/MobileTools";
import { attachPinsOf, pinHead, toggleAttach } from "../../src/inline/AttachDecoration";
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
const path = "AttachBox.md";
let p = null;
/** Every drawSelectionBox call of the last selection redraw: the outline's carry three arguments, the selection box's more. */
let calls = [], lastCalls = [];

function applySettings(st) {
	setPenToolsMode(st.penTools); setNoteZoomControlsMode(st.noteZoomControls); setToolbarCorner(st.toolbarCorner); setStripFoldOrder(st.stripFoldOrder);
	setScrollExpansionEnabled(st.extendCanvasWhileScrolling); setZoomBarCanvasEnabled(st.extendCanvasWhileScrolling);
	setInkSizeMult("pen", st.inkSizes.pen); setInkSizeMult("highlighter", st.inkSizes.highlighter);
	setPressureSensitivity(st.pressureSensitivity); setPrediction(st.strokePrediction); setInkShaping(st.inkSmoothing); setPenReticle(st.penReticle);
	setInkColorHex("pen", st.inkColors.pen); setInkColorHex("highlighter", st.inkColors.highlighter);
	setEraserRadiusPx(st.eraserRadiusPx); setEraserWholeStrokes(st.eraserMode === "stroke"); setShapeSnap(st.shapeSnap); setAutoAttach(st.autoAttach); setMouseInk(st.mouseInk);
	setPenInk(true); setInlineTool("pen");
}

/** The sizer and content container. */
function installSizer(view) {
	const sizer = document.createElement("div"); sizer.className = "cm-sizer";
	const container = document.createElement("div"); container.className = "cm-contentContainer";
	view.contentDOM.parentElement.insertBefore(sizer, view.contentDOM); sizer.appendChild(container); container.appendChild(view.contentDOM);
	void view.scrollDOM.clientWidth;
}

/** The tail's box calls, wrapped once per tail object. */
function wrapTail(o) {
	const t = o.tail;
	if (!t || t.__boxWrapped) return;
	const own = t.drawSelectionBox;
	t.drawSelectionBox = function (...a) { calls.push({ box: { ...a[1] }, selection: a.length > 3 }); return own.apply(this, a); };
	t.__boxWrapped = true;
}

/** A world rect as a client rect, css px. */
function clientRect(b) {
	const o = p.overlay, cam = o.camera, box = o.container.getBoundingClientRect();
	const a = cam.worldToScreen(b.x, b.y), c = cam.worldToScreen(b.x + b.width, b.y + b.height);
	const l = box.left + a.x * o.cssScale, t = box.top + a.y * o.cssScale, r = box.left + c.x * o.cssScale, btm = box.top + c.y * o.cssScale;
	return { l, t, r, b: btm };
}
function worldToClient(w) {
	const o = p.overlay, r = o.router, s = o.camera.worldToScreen(w.x, w.y);
	r.refreshRect();
	return r.clientPointForSample({ x: s.x, y: s.y, pressure: 0.5, timestamp: 0, tiltX: 0, tiltY: 0 });
}
function clientToWorld(c) {
	const o = p.overlay, r = o.router;
	r.refreshRect();
	const s = r.sampleFrom({ clientX: c.x, clientY: c.y, pressure: 0.5, tiltX: 0, tiltY: 0, timeStamp: performance.now(), pointerType: "pen", width: 1, height: 1 });
	return o.camera.screenToWorld(s.x, s.y);
}
/** The painted pixels' bounds (alpha over 40) on a canvas inside a client rect, as a client rect; null when none. */
function paintedIn(c, cr0) {
	if (!c || !c.width || !c.height) return null;
	const g = c.getContext("2d"), cr = c.getBoundingClientRect();
	if (!g || !cr.width || !cr.height) return null;
	const k = c.width / cr.width;
	const x = Math.max(0, Math.floor((cr0.l - cr.left) * k)), y = Math.max(0, Math.floor((cr0.t - cr.top) * k));
	const w = Math.min(c.width, Math.ceil((cr0.r - cr.left) * k)) - x, h = Math.min(c.height, Math.ceil((cr0.b - cr.top) * k)) - y;
	if (w <= 0 || h <= 0) return null;
	const img = g.getImageData(x, y, w, h).data;
	let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
	for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
		if (img[(j * w + i) * 4 + 3] <= 40) continue;
		if (i < x0) x0 = i; if (i > x1) x1 = i; if (j < y0) y0 = j; if (j > y1) y1 = j;
	}
	if (x1 < x0) return null;
	return { l: cr.left + (x + x0) / k, t: cr.top + (y + y0) / k, r: cr.left + (x + x1 + 1) / k, b: cr.top + (y + y1 + 1) / k };
}
function lineMid(n) {
	const v = p.view;
	if (n < 1 || n > v.state.doc.lines) return null;
	const line = v.state.doc.line(n), a = v.coordsAtPos(line.from), b = v.coordsAtPos(Math.min(line.to, line.from + 5));
	return a && b ? { x: (a.left + b.right) / 2, y: (a.top + a.bottom) / 2, left: a.left, top: a.top, bottom: a.bottom } : null;
}
async function synced() {
	const o = p.overlay, s = p.view.scrollDOM;
	await quiet(p.view);
	for (let j = 0; j < 120 && !(o.lastSyncScrollLeft === s.scrollLeft && o.lastSyncScrollTop === s.scrollTop && !o.repaintQueued && o.panAnchorHold === null); j++) await frame();
	await quiet(p.view);
}

window.arm = {
	async open(text, pageId, st, pane, scroll, inkLine) {
		applySettings(st);
		sidecars.set(pageId, JSON.stringify({ schemaVersion: 1, pageId, surface: "inline", strokes: [], textBoxes: [], images: [], attachments: [] }));
		ids.set(path, pageId);
		const el = document.body.appendChild(document.createElement("div"));
		el.className = "markdown-source-view mod-cm6";
		el.style.cssText = "position:absolute;left:20px;top:" + pane.top + "px;width:" + pane.w + "px;height:" + pane.h + "px;overflow:hidden";
		const view = new EditorView({ parent: el, state: EditorState.create({ doc: text, extensions: [history(), keymap.of(historyKeymap), EditorView.lineWrapping,
			editorInfoField.init(() => ({ app: { commands: { executeCommandById: () => false }, vault: { getConfig: () => undefined } }, file: { path }, editor: {} })), inkOverlayExtension(),
			EditorView.theme({ "&": { width: "100%", height: pane.h + "px" }, ".cm-scroller": { overflowY: "auto", overflowX: "hidden" } })] }) });
		installSizer(view);
		await settle(12); await measured(view); await settle(8);
		const overlay = [...instances].find(o => o.view === view);
		if (!overlay) throw new Error("no overlay for the pane");
		p = { pane: el, view, overlay };
		const own = overlay.redrawSelectionUI;
		overlay.redrawSelectionUI = function (...a) { wrapTail(this); calls = []; const r = own.apply(this, a); lastCalls = calls; return r; };
		view.scrollDOM.scrollTop = scroll;
		await synced();
		view.focus();
		await synced();
		const m = lineMid(inkLine), above = lineMid(inkLine - 1);
		return { scrollTop: view.scrollDOM.scrollTop, ink: m, lineH: m && above ? m.y - above.y : 0, pane: el.getBoundingClientRect().toJSON() };
	},
	async synced() { await synced(); return true; },
	async frame() { await frame(); return true; },
	strokeIds() { return inlineInk.strokes(path).map(s => s.id); },
	async selectAndAttach() {
		const o = p.overlay, all = inlineInk.strokes(path).map(s => s.id);
		o.selection.selectExactly(all); o.redrawSelectionUI(); if (o.refreshStrip) o.refreshStrip();
		await synced();
		const ret = toggleAttach(o, inlineInk.attachments(path));
		await synced();
		o.redrawSelectionUI();
		await synced();
		return { ret, strokes: all.length, selected: [...o.selection.strokeIds].length, records: inlineInk.attachments(path).map(a => ({ id: a.id, target: a.target ? [a.target.from, a.target.to] : null })) };
	},
	pin(id) {
		const o = p.overlay, pins = attachPinsOf(o, inlineInk.attachments(path), inlineInk.strokes(path), inlineInk.generation(path)), pin = pins.find(x => x.id === id);
		if (!pin) return null;
		const c = worldToClient(pinHead(pin.at, o.camera.snapshot.zoom, o.cssScale));
		return { x: c.x, y: c.y, at: { x: pin.at.x, y: pin.at.y }, hit: o.attachPinAt(clientToWorld(c), "pen")?.id ?? null };
	},
	/** Where the pen lifts so the pin's point lands on the target point. */
	dragEnd(head, at, target) {
		const hw = clientToWorld(head), tw = clientToWorld(target);
		const c = worldToClient({ x: hw.x + (tw.x - at.x), y: hw.y + (tw.y - at.y) });
		return { x: c.x, y: c.y };
	},
	lineMid(n) { return lineMid(n); },
	target(id) { const a = inlineInk.attachments(path).find(x => x.id === id); return a && a.target ? [a.target.from, a.target.to] : null; },
	lineOf(pos) { return p.view.state.doc.lineAt(pos).number; },
	async scrollBy(dy) { p.view.scrollDOM.scrollTop += dy; await synced(); return p.view.scrollDOM.scrollTop; },
	/** Two lines added at line n's start, or the two lines above line n removed. */
	async edit(kind, n) {
		const v = p.view, doc = v.state.doc;
		if (kind === "add") v.dispatch({ changes: { from: doc.line(n).from, insert: "added line one\\nadded line two\\n" } });
		else v.dispatch({ changes: { from: doc.line(n - 2).from, to: doc.line(n).from } });
		await synced();
		return { kind, at: n, lines: v.state.doc.lines, selected: [...p.overlay.selection.strokeIds].length };
	},
	/** Deselects as a tool change does (dissolveSelection), or as Escape does when that is missing. */
	async deselect() {
		const o = p.overlay;
		let how = "dissolve";
		if (typeof o.dissolveSelection === "function") o.dissolveSelection();
		else { how = "clear"; o.selection.clear(); o.redrawSelectionUI(); if (o.refreshStrip) o.refreshStrip(); }
		await synced();
		return { how, selected: [...o.selection.strokeIds].length };
	},
	async reselect() {
		const o = p.overlay, all = inlineInk.strokes(path).map(s => s.id);
		o.selection.selectExactly(all); o.redrawSelectionUI(); if (o.refreshStrip) o.refreshStrip();
		await synced();
		return [...o.selection.strokeIds].length;
	},
	/** The last redraw's boxes, the painted ink round them, the selection, the scroll, line refLine's top and the page reach. */
	async read(refLine) {
		const o = p.overlay;
		o.redrawSelectionUI();
		await synced();
		const boxes = lastCalls.map(c => ({ selection: c.selection, rect: clientRect(c.box) }));
		const outline = boxes.find(b => !b.selection)?.rect ?? null, sel = boxes.find(b => b.selection)?.rect ?? null;
		const u = [outline, sel].filter(Boolean), pad = 80;
		const region = u.length ? { l: Math.min(...u.map(r => r.l)) - pad, t: Math.min(...u.map(r => r.t)) - pad, r: Math.max(...u.map(r => r.r)) + pad, b: Math.max(...u.map(r => r.b)) + pad } : null;
		const layer = o.attachedLayer ? o.attachedLayer.pen : null, ref = lineMid(refLine);
		// For the record, not asserted: each group's follow offset and its members' stored top and bottom, in note px.
		let groups;
		try {
			const all = inlineInk.strokes(path), follow = o.lineAnchors ? o.lineAnchors.follow : null;
			groups = inlineInk.attachments(path).map(a => {
				const ids = new Set(Array.isArray(a.strokeIds) ? a.strokeIds : []), ms = all.filter(s => ids.has(s.id));
				const top = ms.length ? Math.min(...ms.map(s => s.bbox.y)) : null, bottom = ms.length ? Math.max(...ms.map(s => s.bbox.y + s.bbox.height)) : null;
				const line = a.target && typeof a.target.from === "number" ? p.view.state.doc.lineAt(a.target.from).number : null;
				return { id: a.id, line, off: follow ? follow.groupOffset(a.id) : null, follows: follow ? follow.followsText(a.id) : null, storedTop: top, storedBottom: bottom };
			});
		} catch (e) { groups = String(e); }
		// The page reach as the surface extent reads it: the frontier's right and bottom, from the left reach, as a client rect.
		let reach;
		try {
			const r = o.inkReach(path), f = r.frontier;
			reach = { frontier: { x: f.x, y: f.y }, left: r.left, client: clientRect({ x: -r.left, y: 0, width: f.x + r.left, height: f.y }) };
		} catch (e) { reach = String(e); }
		return { boxes, outline, sel, ink: region ? paintedIn(layer, region) : null, inkCommitted: region ? paintedIn(o.committedCanvas, region) : null,
			selected: [...o.selection.strokeIds].length, scrollTop: p.view.scrollDOM.scrollTop, ref: ref ? ref.top : null, groups, reach };
	},
};
`;

type Pt = { x: number; y: number };
type Rect = { l: number; t: number; r: number; b: number };
type Read = { boxes: Array<{ selection: boolean; rect: Rect }>; outline: Rect | null; sel: Rect | null; ink: Rect | null; inkCommitted: Rect | null; selected: number; scrollTop: number; ref: number | null; groups?: unknown; reach?: { frontier: Pt; left: number; client: Rect } | string };
type LineAt = { left: number; top: number; bottom: number; x: number; y: number };
type Opened = { scrollTop: number; ink: LineAt | null; lineH: number; pane: { top: number } };
/** The follow offset: two lines added above the pinned text before the drag, or removed or added after the drop. */
type Edit = "add-before" | "remove-after" | "add-after";
type Cell = { name: string; up: number | "top"; edit: Edit | null };

const OFFSET: Array<{ name: string; edit: Edit }> = [
	{ name: "two lines added above the pinned text, then the pin up 14 lines", edit: "add-before" },
	{ name: "the pin up 14 lines, then two lines above it removed", edit: "remove-after" },
	{ name: "the pin up 14 lines, then two lines added above it", edit: "add-after" },
];
const CELLS: Cell[] = [
	{ name: "pin up 2 lines", up: 2, edit: null },
	{ name: "pin up 6 lines", up: 6, edit: null },
	{ name: "pin up 14 lines", up: 14, edit: null },
	{ name: "pin past the top of the view", up: "top", edit: null },
	...OFFSET.map((o) => ({ name: o.name, up: 14, edit: o.edit })),
];

let browser: Browser, script: string;
beforeAll(async () => {
	const b = await build({ stdin: { contents: PAGE, resolveDir: fileURLToPath(new URL(".", import.meta.url)), loader: "ts", sourcefile: "attachBoxPage.ts" },
		bundle: true, write: false, format: "iife", platform: "browser", alias: { obsidian: fileURLToPath(new URL("./attachOrionObsidian.ts", import.meta.url)) } });
	script = b.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
}, 180_000);
afterAll(async () => { await browser?.close(); });

async function newPage(): Promise<{ context: BrowserContext; page: Page }> {
	const context = await browser.newContext({ viewport: { width: 1200, height: 800 }, deviceScaleFactor: 2, hasTouch: true });
	const page = await context.newPage();
	await page.setContent(`<!doctype html><body class="theme-dark" style="margin:0; --font-text-size:19px; --background-modifier-border:#777777"></body>`);
	await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS });
	await page.addStyleTag({ content: MINIMAL_CSS });
	await page.addScriptTag({ content: script });
	return { context, page };
}

const call = <T>(p: Page, method: string, ...args: unknown[]): Promise<T> => p.evaluate(([m, a]) => (window as any).arm[m](...a), [method, args] as const) as Promise<T>;

/** A pen drag from a to b in 20 moves, a frame after each. */
async function penDrag(page: Page, cdp: CDPSession, a: Pt, b: Pt): Promise<void> {
	await penPress(cdp, a.x, a.y);
	for (let i = 1; i <= 20; i++) {
		await penMove(cdp, a.x + ((b.x - a.x) * i) / 20, a.y + ((b.y - a.y) * i) / 20);
		await call(page, "frame");
	}
	await penRelease(cdp, b.x, b.y);
}

/** Three wavy pen strokes across a line's height, quick, no hold at the end. */
async function writeInk(page: Page, cdp: CDPSession, at: { left: number; top: number; bottom: number }): Promise<void> {
	const y = (at.top + at.bottom) / 2;
	for (let k = 0; k < 3; k++) {
		const x0 = at.left + 12 + 44 * k, pts: Pt[] = [];
		for (let i = 0; i <= 12; i++) pts.push({ x: x0 + 3 * i, y: y + 7 * Math.sin(i / 1.7) });
		await penStroke(cdp, pts, { between: async () => { await call(page, "frame"); } });
		await call(page, "synced");
	}
}

/** Each edge's distance between two rects, css px; Infinity when either is missing. */
function apart(a: Rect | null, b: Rect | null): number {
	if (!a || !b) return Infinity;
	return Math.max(Math.abs(a.l - b.l), Math.abs(a.t - b.t), Math.abs(a.r - b.r), Math.abs(a.b - b.b));
}
/** How many boxes differ from the first by more than 1 css px on any edge, plus one. */
function distinct(r: Read): number {
	const out: Rect[] = [];
	for (const b of r.boxes) if (!out.some((o) => apart(o, b.rect) <= 1)) out.push(b.rect);
	return out.length;
}
/** The painted ink's place inside the selection box: each edge's offset from the box's. */
function inside(r: Read): Rect | null {
	return r.ink && r.sel ? { l: r.ink.l - r.sel.l, t: r.ink.t - r.sel.t, r: r.ink.r - r.sel.r, b: r.ink.b - r.sel.b } : null;
}
/** How far the painted ink moved between two reads, each edge, after the scroll between them (the reference line's move). */
function inkMoved(a: Read, b: Read): number {
	if (!a.ink || !b.ink || a.ref === null || b.ref === null) return Infinity;
	const dy = b.ref - a.ref;
	return Math.max(Math.abs(b.ink.l - a.ink.l), Math.abs(b.ink.r - a.ink.r), Math.abs(b.ink.t - a.ink.t - dy), Math.abs(b.ink.b - a.ink.b - dy));
}
/** How far the painted ink reaches past the page reach, right or bottom edge, css px: 0 or less when the reach covers it. */
function pastReach(r: Read): number {
	const c = r.reach && typeof r.reach === "object" ? r.reach.client : null;
	if (!r.ink || !c) return Infinity;
	return Math.max(r.ink.r - c.r, r.ink.b - c.b);
}
const round = (r: Read) => JSON.stringify({ boxes: r.boxes.map((b) => [b.selection ? "sel" : "outline", ...[b.rect.l, b.rect.t, b.rect.r, b.rect.b].map((v) => Math.round(v * 10) / 10)]), ink: r.ink && [r.ink.l, r.ink.t, r.ink.r, r.ink.b].map((v) => Math.round(v * 10) / 10), sel: r.selected, scroll: r.scrollTop, reach: r.reach && typeof r.reach === "object" ? [r.reach.client.r, r.reach.client.b].map((v) => Math.round(v * 10) / 10) : r.reach ?? null });

it.each(CELLS)("$name", async (c) => {
	const { context, page } = await newPage();
	const errors: string[] = [];
	page.on("pageerror", (e) => errors.push(String(e.message).slice(0, 200)));
	try {
		const cdp = await context.newCDPSession(page);
		const opened = await call<Opened>(page, "open", TEXT, PAGE_ID, SETTINGS, PANE, START_SCROLL, INK_LINE);
		expect(opened.ink, "premise: the ink line is laid out").not.toBeNull();
		await writeInk(page, cdp, opened.ink!);
		const attached = await call<{ ret: string | null; strokes: number; selected: number; records: Array<{ id: string; target: number[] | null }> }>(page, "selectAndAttach");
		expect(attached.strokes, "premise: three strokes drawn").toBe(3);
		expect(attached.ret, "premise: the Attach tap attached").toBe("attached");
		expect(attached.records.length, "premise: one group").toBe(1);
		const id = attached.records[0]!.id;
		const firstLine = await call<number>(page, "lineOf", attached.records[0]!.target![0]);
		let fromLine = firstLine;
		let follow: { pre: Read; post: Read; edit: unknown; deselect: unknown; reselect: number } | null = null;
		if (c.edit === "add-before") {
			// Two lines added above the pinned text: the ink follows it down, so the group's offset is no longer 0.
			const refLine = firstLine - 3;
			const pre = await call<Read>(page, "read", refLine);
			const edit = await call(page, "edit", "add", firstLine);
			const deselect = await call(page, "deselect");
			const reselect = await call<number>(page, "reselect");
			const post = await call<Read>(page, "read", refLine);
			follow = { pre, post, edit, deselect, reselect };
			const t = await call<number[] | null>(page, "target", id);
			fromLine = t ? await call<number>(page, "lineOf", t[0]) : firstLine;
		}
		const before = await call<Read>(page, "read", fromLine);
		const pin = await call<{ x: number; y: number; at: Pt; hit: string | null } | null>(page, "pin", id);
		expect(pin?.hit, "premise: the pen finds the group's pin").toBe(id);
		const aim = c.up === "top" ? { x: pin!.x, y: opened.pane.top - 30 } : await call<Pt | null>(page, "lineMid", fromLine - c.up);
		expect(aim, "premise: the target line is laid out").not.toBeNull();
		const end = c.up === "top" ? aim! : await call<Pt>(page, "dragEnd", { x: pin!.x, y: pin!.y }, pin!.at, aim);
		await penDrag(page, cdp, { x: pin!.x, y: pin!.y }, end);
		await call(page, "synced");
		const dropped = await call<Read>(page, "read", fromLine);
		const target = await call<number[] | null>(page, "target", id);
		const toLine = target ? await call<number>(page, "lineOf", target[0]) : null;
		let edited: { edit: unknown; read: Read } | null = null;
		if ((c.edit === "remove-after" || c.edit === "add-after") && toLine !== null) {
			// Still selected: two lines removed or added above the pinned text, so the ink follows it.
			const edit = await call(page, "edit", c.edit === "remove-after" ? "remove" : "add", toLine);
			edited = { edit, read: await call<Read>(page, "read", toLine) };
		}
		await call(page, "scrollBy", SCROLL_AFTER);
		const scrolled = await call<Read>(page, "read", fromLine);
		const deselected = await call<{ how: string; selected: number }>(page, "deselect");
		const reselected = await call<number>(page, "reselect");
		const again = await call<Read>(page, "read", fromLine);

		const rec = { cell: c.name, lineH: opened.lineH, firstLine, fromLine, toLine, follow, pin, end, before, dropped, edited, scrolled, deselected, reselected, again, errors };
		console.log(`[attach-box] ${c.name}: line ${firstLine} -> ${fromLine} -> ${toLine} | before ${round(before)} | dropped ${round(dropped)}${edited ? ` | edited ${round(edited.read)}` : ""} | scrolled ${round(scrolled)} | again ${round(again)}`);
		if (OUT) writeFileSync(`${OUT}/${c.name.replace(/[^a-z0-9]+/gi, "-")}.json`, JSON.stringify(rec, null, 1));

		expect(errors, "no page errors").toEqual([]);
		expect(before.selected, "premise: the group stays selected").toBe(3);
		expect(distinct(before), "premise: one dashed box at rest").toBe(1);
		expect(apart(before.outline, before.sel), "premise: the outline on the selection box at rest").toBeLessThanOrEqual(1);
		expect(before.ink, "premise: the ink is painted").not.toBeNull();
		if (c.up !== "top") expect(toLine, "premise: the drop hooked the target line").toBe(fromLine - c.up);
		if (follow) {
			// The ink's move against the line above the edit: two lines' pitch down.
			const moved = follow.pre.ink && follow.post.ink && follow.pre.ref !== null && follow.post.ref !== null ? follow.post.ink.t - follow.pre.ink.t - (follow.post.ref - follow.pre.ref) : null;
			expect(moved, "premise: the ink is painted before and after the lines are added").not.toBeNull();
			expect(Math.abs(moved! - 2 * opened.lineH), "premise: the ink followed its text two lines down").toBeLessThanOrEqual(opened.lineH / 4);
		}
		if (edited) expect(edited.read.ink, "premise: the ink is painted after the edit").not.toBeNull();
		const home = inside(before)!;
		const reads: Array<[string, Read]> = [["after the drop", dropped], ...(edited ? [["after the edit", edited.read] as [string, Read]] : []), ["after the scroll", scrolled], ["after the reselect", again]];
		for (const [when, r] of reads) {
			expect.soft(r.selected, `${when}: the group is selected`).toBe(3);
			expect.soft(distinct(r), `${when}: one dashed box for the group`).toBe(1);
			expect.soft(apart(r.outline, r.sel), `${when}: the outline sits on the selection box`).toBeLessThanOrEqual(1);
			expect.soft(apart(inside(r), home), `${when}: the painted ink sits where it sat in the box`).toBeLessThanOrEqual(1);
		}
		expect.soft(inkMoved(before, dropped), "the painted ink stays put at the drop").toBeLessThanOrEqual(1);
		expect.soft(pastReach(dropped), "after the drop: the page reach covers the painted ink").toBeLessThanOrEqual(1);
	} finally {
		await context.close();
	}
}, 120_000);
