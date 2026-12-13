/**
 * ATTACHED INK THROUGH A ZOOM BY THE ZOOM BAR, 100 TO 800 PERCENT AND BACK: IT STAYS WITH ITS WORD, AS FREE INK STAYS PUT
 * (repro only, test only).
 *
 * What Alan saw, his words: attached ink "teleports" with zoom, "lasso attach does it too". His pictures: at 118 percent
 * a pen word attached over a line of text; at 800 percent the same ink lies over a line further down, across the words
 * there, while the free ink beside it has not moved.
 *
 * The contract: attached ink follows its word; free ink never follows text. A zoom moves no text in the note's own units,
 * so through a zoom neither ink moves: attached minus free stays the same.
 *
 * The page: real CodeMirror with the plugin's overlay and history, Obsidian's readable-width rules and Live Preview's
 * picture (div.internal-embed.media-embed.image-embed.is-loaded > img, inline in its line, 320 by 200, decoded before
 * mount), lines wrapped. The note: a title line, a long paragraph, the picture, two more long paragraphs (each wraps to
 * several rows), the target line, then forty short lines so the note scrolls. Infinite Canvas on. Chromium 1400 by 900,
 * the pane 1000 by 600.
 *
 * Two strokes, real pen input (cdpPen): one zigzag over the target line's word nearest the pane's centre, one over the
 * word two to its right. The first is lassoed with the pen (the tip in lasso mode, a loop round it) and attached by a pen
 * tap on the round Attach button: lasso attach as the user does it. The second stays free.
 *
 * The zoom: the zoom bar's own call, zoomNoteBy(next / current) (NoteZoomControls), at the levels 100, 118, 200, 400, 800
 * and back through 400, 200, 118, 100. The bar's + and - land on its 1.25 grid, which skips 118, 200 and 400, so the
 * call is made with the levels above; each zooms about the pane's centre, as a tap does.
 * Arms, by where the target word stands when the zoom starts at 100 (the zoom then carries it):
 *   word-on-screen     its row's centre at the pane's centre: at 800 the word is still on the pane.
 *   word-above-pane    its row's centre 70 px above the pane's centre: at 800 its row is above the pane.
 *   line-typed-above   as word-above-pane; at 800 a line is typed straight above the target line (one change, the
 *                      editor's own dispatch, no scroll), then the zoom goes back.
 *
 * Recorded at each step, at rest (the zoom at rest at k, then the same read on three frames running): both strokes'
 * shown boxes in world units (the line anchors' shownOne: what the overlay paints), the group's offset, whether this
 * layout read the word (the group's follow is of the current layout epoch) or a kept correction answered (the last read,
 * or a height-map move from a text change), the editor's drawn range and whether the target is in it, and the target
 * line's top in world units by the height map (lineBlockAt) and by its box (coordsAtPos; null when not drawn). For the
 * typed line, each docChanged call's px per world unit and the group's reference before and after it.
 *
 * PREMISES: Infinite Canvas on; the lasso holds the first stroke alone; the tap makes one record holding it alone, on a
 * word of the target line; the second stroke is in no group; every zoom step is taken and comes to rest at its level; in
 * word-on-screen the word's first letter is on the pane at 800; in the two others its row is above the pane at 800; the
 * typed line lands above the target and the record's target keeps its text.
 * THE CLAIM: attached minus free (box left and top) is the same as at the start within 1 world unit at every step and
 * after the return. After the typed line the attached ink has moved with its word, by the word's own move (its box top at
 * 100 after the return less at the start, both drawn): that move is added to the start's difference.
 * Also asserted, the contract's other half: the free stroke's box is where it started within 1 world unit at every step.
 * Logged per arm: ATTACH-ZOOM-JUMP and one JSON line; HW_ATTACH_ZOOM_JUMP_OUT=<path> appends it to that file.
 * HW_ATTACH_ZOOM_UPDATE_PROBE=1 adds, in these three arms, the update probe (updateProbe: every editor update, epoch bump,
 * height pass and group read from the zoom to 800 to that step's read) under updateProbe in the line. Off, nothing changes.
 *
 * Four more arms, by real pinch and by the bar to the pinch's end points, are described above them (PINCH AND BAR ARMS).
 * Two more, Z6 (wrapped paragraphs, margin ink, by pinch and by the bar's +), are described above them (ARM Z6).
 *
 * Plants: none (test only). check:no-sleep runs.
 * Run: npx vitest run --config vitest.render.mts test/render/AttachZoomJump.test.ts
 */
import { afterAll, beforeAll, expect, it } from "vitest";
import { build } from "esbuild";
import { appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type CDPSession, type Page } from "playwright";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";
import { penPress, penRelease, penStroke } from "./cdpPen";

declare const process: { env: Record<string, string | undefined> };

/** The printed record, cut to 4000 characters with its full length named; the out file keeps it whole. */
const PRINT_MAX = 4000;
const printed = (line: string): string => {
	if (line.length <= PRINT_MAX) return line;
	const cut = ` [cut, ${line.length} chars]`;
	return line.slice(0, PRINT_MAX - cut.length) + cut;
};

const P1 = "This first paragraph is long on purpose, so that it wraps to several rows in the readable column of the note, " +
	"the way a real note's prose wraps when it is written in full sentences and never broken by hand into short lines.";
const P2 = "A second paragraph sits under the picture. It is long as well, so its rows wrap too, and the editor has to measure " +
	"every one of them before it knows where the lines under it begin, which is the part a zoom has to get right.";
const P3 = "The third paragraph is the last one above the target line. It wraps again over a few rows of the column, and it " +
	"carries no ink at all, so anything shown over it is ink that has moved from where it was put.";
const TARGET = "Imagine if you could use your notes the way others do, in fact";
const FILLER = Array.from({ length: 40 }, (_, i) => "Line " + (i + 1) + " under the target, so the note scrolls.");
const LINES = ["Notes on attach and zoom", "", P1, "", "![[pic.png]]", "", P2, "", P3, "", TARGET, "", ...FILLER];
const TARGET_LINE = LINES.indexOf(TARGET) + 1;
const TYPED = "A line typed above the target.";
const PANE = { w: 1000, h: 600 };
const LEVELS = [1, 1.18, 2, 4, 8, 4, 2, 1.18, 1];
const TOL = 1;
/** The update probe's switch (updateProbe on the page): off unless HW_ATTACH_ZOOM_UPDATE_PROBE is set. */
const UPDATE_PROBE = !!process.env.HW_ATTACH_ZOOM_UPDATE_PROBE;

const PAGE = `
import { EditorState, RangeSetBuilder, StateField } from "@codemirror/state";
import { EditorView, Decoration, WidgetType } from "@codemirror/view";
import { history } from "@codemirror/commands";
import { Platform } from "obsidian";
import { inlineInk, inkOverlayExtension, overlayForPath, setInlineTool, setScrollExpansionEnabled, setShapeSnap } from "../../src/inline/InkOverlay";
import { setPenInk } from "../../src/inline/PenInk";
import { setTipMode } from "../../src/inline/TipMode";
import { attachButtonPoint } from "../../src/inline/LassoTransform";
import { noteToVisual, visualToNote } from "../../src/inline/ZoomScale";
import { nextZoomStep } from "../../src/inline/ZoomStep";
import { MAX_PINCH_SCALE, MIN_PINCH_SCALE } from "../../src/inline/PinchScale";
import { installObsidianDom } from "./obsidianDom";
import { editorInfoField } from "./iphoneObsidianStub";
import { emptyPage, parsePage, serializePage } from "../../src/model/PageData";

Object.assign(Platform, { isMobile: false, isDesktop: true, isIosApp: false, isDesktopApp: true, isMobileApp: false, isPhone: false, isWin: true });
installObsidianDom();
const ids = new Map(), sidecars = new Map();
const save = (id, page) => { sidecars.set(id, serializePage(page)); };
inlineInk.attachHost({ readPageId: p => ids.get(p) ?? null, claimId: async (p, id) => { ids.set(p, id); return { pageId: id }; },
	loadSidecar: async id => (sidecars.has(id) ? parsePage(sidecars.get(id), id) : null), scheduleSidecar: save, scheduleSidecarNow: async (id, p) => save(id, p), notify: () => {} });

const frame = () => new Promise(r => requestAnimationFrame(() => r()));
const settle = async (n = 8) => { for (let i = 0; i < n; i++) await frame(); };
let rig = null;
const r2 = v => Math.round(v * 100) / 100;
const rectOf = r => ({ left: r2(r.left), right: r2(r.right), top: r2(r.top), bottom: r2(r.bottom) });
const restOf = (overlay, view) => ({ pinchScaleNow: overlay.pinchScaleNow, cssScale: overlay.cssScale, scaleY: view.scaleY,
	pinchPreview: overlay.pinchPreview, settleHold: overlay.panAnchorHold ? overlay.panAnchorHold.outcome : null, repaintQueued: overlay.repaintQueued,
	scroll: [view.scrollDOM.scrollLeft, view.scrollDOM.scrollTop], cameraScroll: [overlay.lastSyncScrollLeft, overlay.lastSyncScrollTop],
	stroking: overlay.router?.isStroking ?? false, builder: overlay.builder !== null, frameLocked: overlay.frame.locked });
/** Wait for a state, read once a frame: done when it holds on two frames running; at the cap it throws, naming it. */
const until = async (state, ready, read, cap = 240) => {
	let held = 0;
	for (let i = 0; i <= cap; i++) {
		held = ready() ? held + 1 : 0;
		if (held >= 2) return;
		await frame();
	}
	throw new Error("not reached in " + cap + " frames: " + state + " " + JSON.stringify(read()));
};
const near = (a, b) => Math.abs(a - b) < 1e-6;

/** The picture as Live Preview builds it: div.internal-embed.media-embed.image-embed.is-loaded > img, inline in its line. */
class Pic extends WidgetType {
	constructor(src, name) { super(); this.src = src; this.name = name; }
	eq(o) { return o.src === this.src && o.name === this.name; }
	toDOM() {
		const d = document.createElement("div"); d.className = "internal-embed media-embed image-embed is-loaded"; d.setAttribute("src", this.name); d.tabIndex = -1;
		const img = d.appendChild(document.createElement("img")); img.src = this.src; img.style.display = "block";
		return d;
	}
}
const LINK = /^!\\[\\[([^|\\]]+\\.png)\\]\\]$/;
function picField(src) {
	const deco = (state) => {
		const b = new RangeSetBuilder(), doc = state.doc;
		for (let i = 1; i <= doc.lines; i++) {
			const l = doc.line(i), m = LINK.exec(l.text);
			if (m) b.add(l.from, l.to, Decoration.replace({ widget: new Pic(src, m[1]) }));
		}
		return b.finish();
	};
	return StateField.define({ create: deco, update: (v, tr) => (tr.docChanged ? deco(tr.state) : v), provide: f => EditorView.decorations.from(f) });
}
async function pictureSrc(w, h) {
	const c = document.createElement("canvas"); c.width = w; c.height = h; const g = c.getContext("2d"); g.fillStyle = "#c8a165"; g.fillRect(0, 0, w, h);
	const src = c.toDataURL("image/png"), img = new Image(); img.src = src; await img.decode(); return src;
}

/** World point to screen px: the inverse of the pen's mapping (the overlay's rect, its input pan, its scale, the camera). */
function toScreen(w) {
	const { overlay } = rig, edge = overlay.container.getBoundingClientRect(), k = overlay.cssScale, s = overlay.camera.worldToScreen(w.x, w.y);
	return { x: edge.left + overlay.inkInputPanX() + noteToVisual(s.x, k), y: edge.top + overlay.inkInputPanY() + noteToVisual(s.y, k) };
}
/** Screen px to a world point, as the pen maps it. */
function toWorld(p) {
	const { overlay } = rig, edge = overlay.container.getBoundingClientRect(), k = overlay.cssScale;
	return overlay.camera.screenToWorld(visualToNote(p.x - edge.left - overlay.inkInputPanX(), k), visualToNote(p.y - edge.top - overlay.inkInputPanY(), k));
}
const boxOf = s => (s ? { x: r2(s.bbox.x), y: r2(s.bbox.y), w: r2(s.bbox.width), h: r2(s.bbox.height) } : null);

/** The scroll at rest: the scroller at its place, the camera synced to it, no repaint owed, no settle hold. */
async function scrollSettled() {
	const { view, overlay } = rig;
	await until("the scroll at rest", () => overlay.lastSyncScrollLeft === view.scrollDOM.scrollLeft && overlay.lastSyncScrollTop === view.scrollDOM.scrollTop &&
		!overlay.repaintQueued && overlay.panAnchorHold === null, () => restOf(overlay, view));
}

/**
 * One frame's state for the pinch and bar arms, read inside the plugin's own calls (after a follow read, after a paint), so
 * pure reads only: no coordsAtPos (it would run a pending editor measure early) and no shown() (it keeps move books). The
 * word's box is a DOM range over its first letter; the attached box is its stored box plus the group's offset; the free
 * box is its stored box plus its line anchor's correction.
 */
function frameRead(tag, extra) {
	const { overlay, view, path } = rig, o = rig.probe.o, la = overlay.lineAnchors, follow = la.follow;
	const all = inlineInk.strokes(path), sA = all.find(s => s.id === o.attached), sF = all.find(s => s.id === o.free);
	const rec = inlineInk.attachments(path).find(a => a.id === o.group) ?? null;
	const cam = overlay.camera.snapshot, ff = overlay.freshFrame(), cb = overlay.container ? overlay.container.getBoundingClientRect() : null;
	const vp = view.viewport, from = rec ? rec.target.from : null;
	let word = null;
	try {
		if (from != null && from >= vp.from && from <= vp.to) {
			const d = view.domAtPos(from), r = document.createRange(), len = d.node.nodeType === 3 ? d.node.length : d.node.childNodes.length;
			r.setStart(d.node, d.offset); r.setEnd(d.node, Math.min(d.offset + 1, len));
			const b = r.getBoundingClientRect();
			word = b.height > 0 ? rectOf(b) : null;
		}
	} catch (e) { word = null; }
	const f = follow.follows ? follow.follows.get(o.group) : undefined, off = follow.groupOffset(o.group);
	const fdy = sF && typeof la.dyOf === "function" ? la.dyOf(sF) : 0;
	const A = sA && off ? { x: r2(sA.bbox.x + off.dx), y: r2(sA.bbox.y + off.dy) } : null, F = sF ? { x: r2(sF.bbox.x), y: r2(sF.bbox.y + fdy) } : null;
	const ww = word ? toWorld({ x: word.left, y: word.top }) : null;
	return { tag, ...extra, t: r2(performance.now()), k: overlay.pinchScaleNow, cssScale: overlay.cssScale, pinchHeld: overlay.pinchHeld(),
		camera: { x: r2(cam.x), y: r2(cam.y), zoom: cam.zoom }, freshFrame: ff ? { x: r2(ff.x), y: r2(ff.y) } : null,
		cameraMinusFresh: ff ? { x: r2(cam.x - ff.x), y: r2(cam.y - ff.y) } : null,
		container: cb ? rectOf(cb) : null, pan: { x: r2(overlay.panX()), y: r2(overlay.panY()) },
		rasterPan: overlay.rasterPan ? { x: r2(overlay.rasterPan.x), y: r2(overlay.rasterPan.y) } : null,
		scroll: { left: r2(view.scrollDOM.scrollLeft), top: r2(view.scrollDOM.scrollTop) }, drawnRange: { from: vp.from, to: vp.to },
		word, wordWorld: ww ? { x: r2(ww.x), y: r2(ww.y) } : null,
		offset: off ? { dx: r2(off.dx), dy: r2(off.dy) } : null, layoutEpoch: follow.layoutEpoch, followEpoch: f ? f.epoch : null, refY: f && f.ref ? r2(f.ref.y) : null,
		A, F, d: A && F ? { dx: r2(A.x - F.x), dy: r2(A.y - F.y) } : null };
}

window.attachZoomJump = {
	async mount(lines, pane) {
		setPenInk(true); setScrollExpansionEnabled(true); setInlineTool("pen"); setShapeSnap(false); setTipMode("nib");
		const path = "attach-zoom-jump.md", pageId = "attach-zoom-jump-page";
		const page = emptyPage(pageId);
		page.surface = "inline";
		ids.set(path, pageId); sidecars.set(pageId, serializePage(page));
		const src = await pictureSrc(320, 200);
		const host = document.body.appendChild(document.createElement("div"));
		host.className = "markdown-source-view mod-cm6 is-live-preview is-readable-line-width";
		host.style.cssText = "position:relative;margin-left:60px;margin-top:40px;width:" + pane.w + "px;height:" + pane.h + "px;overflow:hidden";
		const view = new EditorView({ parent: host, state: EditorState.create({ doc: lines.join("\\n"), extensions: [history(), EditorView.lineWrapping, picField(src),
			editorInfoField.init(() => ({ app: { commands: { executeCommandById: () => false } }, file: { path }, editor: {} })), inkOverlayExtension(),
			EditorView.theme({ "&": { width: pane.w + "px", height: pane.h + "px" }, ".cm-scroller": { overflowY: "auto" }, ".cm-content": { fontSize: "16px", lineHeight: "1.5" } })] }) });
		const sizer = document.createElement("div"); sizer.className = "cm-sizer";
		const container = document.createElement("div"); container.className = "cm-contentContainer";
		view.contentDOM.parentElement.insertBefore(sizer, view.contentDOM); sizer.appendChild(container); container.appendChild(view.contentDOM);
		await settle(12);
		const overlay = overlayForPath(path);
		if (!overlay) throw new Error("no overlay for " + path);
		for (let i = 0; i < 90 && !overlay.lineAnchors?.sig; i++) await frame();
		await settle(6);
		rig = { host, view, overlay, path, docLog: [] };
		const img = view.contentDOM.querySelector(".image-embed img");
		if (img && !img.complete) await img.decode();
		await settle(6);
		return { canvas: overlay.canvasModeOn(), zoom: overlay.getNoteViewportState().zoom, cssScale: overlay.cssScale, scaleY: view.scaleY, fontZoom: overlay.fontZoom,
			picture: img ? rectOf(img.getBoundingClientRect()) : null, pane: rectOf(view.scrollDOM.getBoundingClientRect()) };
	},
	/** Line n's words on the screen: each word's letters' rect, from the editor as it shows them. */
	words(n) {
		const { view } = rig, line = view.state.doc.line(n), out = [];
		for (const m of line.text.matchAll(/\\S+/g)) {
			const from = line.from + m.index, to = from + m[0].length, a = view.coordsAtPos(from, 1), b = view.coordsAtPos(to, -1);
			if (a && b) out.push({ word: m[0], from, left: a.left, right: b.left, top: a.top, bottom: a.bottom });
		}
		return { words: out, pane: rectOf(view.scrollDOM.getBoundingClientRect()) };
	},
	/** Scroll so line n's first row has its centre \`above\` px over the pane's centre (at 100 percent, screen px = scroll px). */
	async scrollRow(n, above) { return this.scrollAt(rig.view.state.doc.line(n).from, above); },
	/** As scrollRow, for the row holding document position \`from\`. */
	async scrollAt(from, above) {
		const { view } = rig;
		for (let pass = 0; pass < 3; pass++) {
			const r = view.coordsAtPos(from, 1), p = view.scrollDOM.getBoundingClientRect();
			if (!r) { view.dispatch({ effects: EditorView.scrollIntoView(from, { y: "center" }) }); await settle(4); continue; }
			const delta = (r.top + r.bottom) / 2 - (p.top + p.height / 2 - above);
			if (Math.abs(delta) < 0.5) break;
			view.scrollDOM.scrollTop += delta;
			view.scrollDOM.dispatchEvent(new Event("scroll", { bubbles: true }));
			await settle(4);
		}
		await scrollSettled();
		const r = view.coordsAtPos(from, 1), p = view.scrollDOM.getBoundingClientRect();
		return { scrollTop: view.scrollDOM.scrollTop, rowCentreAbovePaneCentre: r ? r2(p.top + p.height / 2 - (r.top + r.bottom) / 2) : null };
	},
	strokeIds() { return inlineInk.strokes(rig.path).map(s => s.id); },
	async strokeLanded(before) {
		const { overlay, view, path } = rig, n = before.length;
		await until("the stroke landed in the store with the pen up", () => inlineInk.strokes(path).length > n &&
			!(overlay.router?.isStroking ?? false) && overlay.builder === null && !overlay.frame.locked && !overlay.repaintQueued,
			() => ({ strokes: inlineInk.strokes(path).length, before: n, ...restOf(overlay, view) }), 120);
	},
	/** A stroke's box on the screen, as shown now. */
	screenBox(id) {
		const { overlay, path } = rig, s = inlineInk.strokes(path).find(x => x.id === id);
		if (!s) return null;
		const sh = overlay.lineAnchors.shownOne(s) ?? s, a = toScreen({ x: sh.bbox.x, y: sh.bbox.y }), c = toScreen({ x: sh.bbox.x + sh.bbox.width, y: sh.bbox.y + sh.bbox.height });
		return { left: a.x, top: a.y, right: c.x, bottom: c.y };
	},
	setTip(m) { setTipMode(m); },
	/** The selection now: its ids and the round Attach button's centre on the screen. */
	selectionNow() {
		const { overlay } = rig, b = overlay.selectionBounds();
		return { ids: overlay.selection.strokeIds.slice(), shown: overlay.attachButtonShownHere(),
			button: b ? toScreen(attachButtonPoint(b, overlay.camera.snapshot.zoom, overlay.cssScale)) : null };
	},
	/** After the tap: the record holding the stroke, waited for; then the selection let go, as a tap away does. */
	async attached(id) {
		const { overlay, path } = rig;
		for (let i = 0; i < 120 && !inlineInk.attachments(path).some(a => (a.strokeIds ?? []).includes(id)); i++) await frame();
		const list = inlineInk.attachments(path), rec = list.find(a => (a.strokeIds ?? []).includes(id)) ?? null;
		overlay.selection.selectExactly([]);
		overlay.redrawSelectionUI();
		await settle(6);
		return { records: list.length, id: rec ? rec.id : null, strokeIds: rec ? rec.strokeIds.slice() : null,
			target: rec ? { kind: rec.target.kind, text: rec.target.text, from: rec.target.from, to: rec.target.to } : null };
	},
	groupOf(id) { return rig.overlay.lineAnchors.follow.groupOf(id) ?? null; },
	/** Every docChanged call on this pane's follow: its px per world unit and the group's reference before and after. */
	spyDocChanged(group) {
		const { overlay, view } = rig, follow = overlay.lineAnchors.follow, orig = follow.docChanged;
		follow.docChanged = function (...args) {
			const f0 = this.follows?.get(group), before = f0 && f0.ref ? { x: r2(f0.ref.x), y: r2(f0.ref.y), blockTop: f0.blockTop, epoch: f0.epoch } : null;
			const out = orig.apply(this, args);
			const f1 = this.follows?.get(group), after = f1 && f1.ref ? { x: r2(f1.ref.x), y: r2(f1.ref.y), blockTop: f1.blockTop, epoch: f1.epoch } : null;
			rig.docLog.push({ pxPerWorld: args[2], k: overlay.pinchScaleNow, scaleY: view.scaleY, fontZoom: overlay.fontZoom, before, after });
			return out;
		};
	},
	/** The zoom bar's call to land at k from where the note is; then the zoom at rest at k. */
	async zoomTo(k) {
		const { overlay, view } = rig, from = overlay.pinchScaleNow;
		const up = rig.up && rig.up.on ? rig.up : null, was = up ? up.ctx : null;
		if (up) up.ctx = "zoom bar";
		let stepped;
		try { stepped = from === k ? true : overlay.zoomNoteBy(k / from); } finally { if (up) up.ctx = was; }
		await until("the zoom at rest at " + k, () => Math.abs(overlay.pinchScaleNow - k) < 1e-9 && overlay.panAnchorHold === null && !overlay.pinchPreview &&
			// The editor's scaleY is measured from its rect over its offset height: 1.99998 at 2, so it is read to 0.1 percent.
			!overlay.repaintQueued && near(overlay.cssScale, k) && Math.abs(view.scaleY / k - 1) < 1e-3, () => restOf(overlay, view));
		return { from, stepped };
	},
	/**
	 * One press of the zoom bar's + (dir 1) or - (dir -1), as its button runs it (NoteZoomControls: the next level on its
	 * grid from the note's zoom, then zoomNoteBy to it); then the zoom at rest there.
	 */
	async zoomStep(dir) {
		const { overlay, view } = rig, zoom = overlay.getNoteViewportState().zoom, from = overlay.pinchScaleNow;
		const next = nextZoomStep(zoom, dir, MIN_PINCH_SCALE, MAX_PINCH_SCALE);
		if (next === zoom) return { from, to: from, next, stepped: false };
		const stepped = overlay.zoomNoteBy(next / zoom), k = from * next / zoom;
		await until("the zoom at rest after a bar step to " + next, () => Math.abs(overlay.pinchScaleNow / k - 1) < 1e-6 && overlay.panAnchorHold === null && !overlay.pinchPreview &&
			!overlay.repaintQueued && Math.abs(overlay.cssScale / overlay.pinchScaleNow - 1) < 1e-6 && Math.abs(view.scaleY / overlay.pinchScaleNow - 1) < 1e-3, () => restOf(overlay, view));
		return { from, to: overlay.pinchScaleNow, next, stepped };
	},
	/** A line typed straight above line n: one change, the editor's own dispatch, no scroll asked. */
	typeAbove(n, text) {
		const { view } = rig, from = view.state.doc.line(n).from;
		view.dispatch({ changes: { from, insert: text + "\\n" }, userEvent: "input.type" });
		return { at: from, length: text.length + 1 };
	},
	/** One step's record, read when the same read holds on three frames running (cap 240: then settled is false). */
	async step(o) {
		let last = null, settled = true;
		const sig = () => JSON.stringify(this.read(o));
		try {
			await until("the step's read the same on three frames", () => { const s = sig(), same = s === last && !rig.overlay.repaintQueued; last = s; return same; }, () => this.read(o));
		} catch (e) { settled = false; }
		return { ...this.read(o), settled, measured: rig.overlay.lineAnchors.follow.counts.groupsMeasured };
	},
	/** The read below; under the update probe, what it runs (a pending editor measure its coordsAtPos runs) is tagged test read. */
	read(o) {
		const up = rig.up && rig.up.on ? rig.up : null, was = up ? up.ctx : null;
		if (up) up.ctx = "test read";
		try { return this.readNow(o); } finally { if (up) up.ctx = was; }
	},
	readNow(o) {
		const { overlay, view, path } = rig, la = overlay.lineAnchors, follow = la.follow;
		const all = inlineInk.strokes(path), sA = all.find(s => s.id === o.attached), sF = all.find(s => s.id === o.free);
		const shA = sA ? la.shownOne(sA) : null, shF = sF ? la.shownOne(sF) : null;
		const rec = inlineInk.attachments(path).find(a => a.id === o.group) ?? null, from = rec ? rec.target.from : null;
		const f = follow.follows ? follow.follows.get(o.group) : undefined, epoch = follow.layoutEpoch, vp = view.viewport;
		const coords = from != null ? view.coordsAtPos(from, 1) : null, block = from != null ? view.lineBlockAt(from) : null;
		const freeAt = o.freeAt != null ? view.coordsAtPos(o.freeAt, 1) : null, freeBlock = o.freeAt != null ? view.lineBlockAt(o.freeAt) : null;
		const cr = view.contentDOM.getBoundingClientRect(), padTop = parseFloat(getComputedStyle(view.contentDOM).paddingTop) || 0;
		const hmScreen = block ? cr.top + (padTop + block.top) * view.scaleY : null;
		// The height map is in drawn pixels (a line's top 608 at 100, 4864.02 at 800, 1719.68 at 283): only the padding scales.
		const freeHmScreen = freeBlock ? cr.top + padTop * view.scaleY + freeBlock.top : null;
		const off = follow.groupOffset(o.group);
		return {
			noteZoom: r2(overlay.getNoteViewportState().zoom * 1000) / 1000, cssScale: overlay.cssScale, scaleY: view.scaleY,
			scroll: { left: r2(view.scrollDOM.scrollLeft), top: r2(view.scrollDOM.scrollTop) },
			A: boxOf(shA), F: boxOf(shF), storedA: boxOf(sA), storedF: boxOf(sF),
			offset: off ? { dx: r2(off.dx), dy: r2(off.dy) } : null,
			source: !f ? "pending" : f.epoch === epoch ? "word read in this layout" : "kept (last read or height-map move)",
			followEpoch: f ? f.epoch : null, layoutEpoch: epoch, followBlockTop: f ? f.blockTop : null, followRef: f && f.ref ? { x: r2(f.ref.x), y: r2(f.ref.y) } : null,
			drawnRange: { from: vp.from, to: vp.to }, targetFrom: from, targetText: rec ? rec.target.text : null, inDrawnRange: from != null && from >= vp.from && from <= vp.to,
			drawn: !!coords,
			targetScreen: coords ? rectOf(coords) : null,
			topByBox: coords ? r2(toWorld({ x: coords.left, y: coords.top }).y) : null,
			leftByBox: coords ? r2(toWorld({ x: coords.left, y: coords.top }).x) : null,
			// The free stroke's line: the row start at o.freeAt (a line typed above lands at that offset: the free ink's row then),
			// read by its document place (the editor's height map), the same way at every step. A box read needs the row drawn,
			// and at 800 with the row above the pane it is not; the free stroke follows its line by the height map anyway.
			freeLineTop: freeHmScreen != null ? r2(toWorld({ x: cr.left, y: freeHmScreen }).y) : null,
			freeLineTopByBox: freeAt ? r2(toWorld({ x: freeAt.left, y: freeAt.top }).y) : null,
			heightMapTopPx: block ? r2(block.top) : null,
			topByHeightMap: hmScreen != null ? r2(toWorld({ x: cr.left, y: hmScreen }).y) : null,
			pane: rectOf(view.scrollDOM.getBoundingClientRect()),
		};
	},
	docLog() { return rig.docLog.slice(); },
	/**
	 * The pinch and bar arms' probe: a frame read after every follow read (tagged pinch end when it ran inside the pinch's
	 * end, else measure) and after the first repaint that follows each read. Kept until probeTake, at most 400.
	 */
	probe(o) {
		const { overlay } = rig, follow = overlay.lineAnchors.follow;
		const pr = rig.probe = { log: [], paintOwed: false, inPinchEnd: false, o };
		const measure = follow.measure;
		follow.measure = function (...a) {
			const r = measure.apply(this, a);
			if (pr.log.length < 400) pr.log.push(frameRead("read", { path: pr.inPinchEnd ? "pinch end" : "measure", changed: r.changed, more: r.more }));
			pr.paintOwed = true;
			return r;
		};
		// Not in every build: an older one has no read at the pinch's end.
		const ended = overlay.followPinchEnded;
		if (typeof ended === "function") overlay.followPinchEnded = function (...a) { pr.inPinchEnd = true; try { return ended.apply(this, a); } finally { pr.inPinchEnd = false; } };
		pr.pinchEndRead = typeof ended === "function";
		const repaint = overlay.repaint;
		overlay.repaint = function (...a) {
			const r = repaint.apply(this, a);
			if (pr.paintOwed) { pr.paintOwed = false; if (pr.log.length < 400) pr.log.push(frameRead("paint", {})); }
			return r;
		};
		return { pinchEndRead: pr.pinchEndRead };
	},
	probeTake() { const l = rig.probe.log; rig.probe.log = []; return l; },
	/**
	 * The update probe (HW_ATTACH_ZOOM_UPDATE_PROBE): from the zoom to 800 to its step's read, every editor update the
	 * overlay takes (its flags, the layout epoch before and after), every follow epoch bump, every height pass of the
	 * editor's measure loop (its flags; the target line's height-map top before and after), every group read (the reference
	 * and block top it read, the target's rect, the scroll as the DOM, the editor and the camera hold it), every follow ask,
	 * scroll event and paint, each with a frame count and what ran it. Pure reads: in an update, height-map and kept values
	 * only; layout only where the editor's measure, a read or a scroll event reads it already. At most 4000 entries.
	 */
	updateProbe(o) {
		const { overlay, view, path } = rig, follow = overlay.lineAnchors.follow, vs = view.viewState;
		const up = rig.up = { log: [], frame: 0, on: true, ctx: "frame", o };
		const tick = () => { if (!up.on) return; up.frame++; requestAnimationFrame(tick); };
		requestAnimationFrame(tick);
		const from = () => { const rec = inlineInk.attachments(path).find(a => a.id === o.group); return rec ? rec.target.from : null; };
		const hm = () => { const p = from(); return p == null ? null : r2(vs.lineBlockAt(p).top); };
		const fol = () => { const f = follow.follows ? follow.follows.get(o.group) : undefined; return f ? { ry: f.ref ? r2(f.ref.y) : null, bt: r2(f.blockTop), ep: f.epoch } : null; };
		const push = e => { if (up.on && up.log.length < 4000) up.log.push({ fr: up.frame, t: r2(performance.now()), ...e }); };
		up.push = push;
		const ctxd = (obj, name, label, after) => {
			const orig = obj[name];
			obj[name] = function (...a) {
				const was = up.ctx;
				up.ctx = label;
				try { return orig.apply(this, a); } finally { up.ctx = was; if (after) after(a, was); }
			};
		};
		// The editor's measure loop: in at its start, out at its end (the scroll as the DOM holds it read only once it is out).
		const loop = view.measure;
		view.measure = function (...a) {
			const was = up.ctx;
			push({ e: "loop>", in: was, vsTop: r2(vs.scrollTop), hm: hm(), ep: follow.layoutEpoch, f: fol() });
			up.ctx = "loop";
			try { return loop.apply(this, a); } finally {
				up.ctx = was;
				push({ e: "loop<", st: r2(view.scrollDOM.scrollTop), vsTop: r2(vs.scrollTop), hm: hm(), ep: follow.layoutEpoch, f: fol() });
			}
		};
		// Each pass of the loop's height read (viewState.measure): its flags (2 height, 4 viewport, 16 geometry).
		const vsm = vs.measure;
		vs.measure = function (...a) {
			const h0 = hm(), st0 = r2(vs.scrollTop);
			const ch = vsm.apply(this, a);
			push({ e: "heights", ch, hm0: h0, hm: hm(), vsTop0: st0, vsTop: r2(vs.scrollTop), hmH: r2(vs.heightMap.height), vp: [vs.viewport.from, vs.viewport.to],
				scaleY: r2(vs.scaleY * 1e4) / 1e4, ep: follow.layoutEpoch });
			return ch;
		};
		// Every update the overlay takes.
		const upd = overlay.update;
		overlay.update = function (u) {
			const ep0 = follow.layoutEpoch, was = up.ctx;
			up.ctx = "update";
			try { return upd.call(this, u); } finally {
				up.ctx = was;
				push({ e: "update", in: was, tr: u.transactions.length, dc: u.docChanged, gc: u.geometryChanged, hc: u.heightChanged, vc: u.viewportChanged, flags: u.flags,
					ep0, ep: follow.layoutEpoch, hm: hm(), vsTop: r2(vs.scrollTop), vp: [vs.viewport.from, vs.viewport.to], f: fol() });
			}
		};
		const lc = follow.layoutChanged;
		follow.layoutChanged = function (...a) { const r = lc.apply(this, a); push({ e: "bump", in: up.ctx, ep: this.layoutEpoch, f: fol() }); return r; };
		// Every group read: what the target's reads returned, the target's rect, the scroll three ways, the container's top.
		const fm = follow.measure;
		follow.measure = function (fv, cap) {
			const p = from(), before = fol(), reads = [];
			const v2 = { ...fv,
				refAt: pos => { const r = fv.refAt(pos); if (pos === p) { const c = view.coordsAtPos(pos, 1); reads.push({ rx: r ? r2(r.x) : null, ry: r ? r2(r.y) : null, rectTop: c ? r2(c.top) : null }); } return r; },
				blockTop: pos => { const b = fv.blockTop(pos); if (pos === p) reads.push({ bt: r2(b) }); return b; } };
			const r = fm.call(this, v2, cap);
			push({ e: "read", in: up.ctx, us: view.updateState, ep: this.layoutEpoch, before, f: fol(), reads, changed: r.changed, more: r.more, inView: p != null && fv.inView(p),
				st: r2(view.scrollDOM.scrollTop), vsTop: r2(vs.scrollTop), cam: r2(overlay.lastSyncScrollTop), contentTop: r2(view.contentDOM.getBoundingClientRect().top),
				ctr: overlay.container ? r2(overlay.container.getBoundingClientRect().top) : null, k: overlay.pinchScaleNow, css: overlay.cssScale });
			return r;
		};
		ctxd(overlay, "requestFollowMeasure", "ask", (a, was) => push({ e: "ask", in: was }));
		ctxd(overlay, "followPinchEnded", "pinch end");
		ctxd(overlay, "followMeasureNow", "measure now");
		view.scrollDOM.addEventListener("scroll", () => push({ e: "scroll", st: r2(view.scrollDOM.scrollTop), vsTop: r2(vs.scrollTop), cam: r2(overlay.lastSyncScrollTop) }), { passive: true });
		const repaint = overlay.repaint;
		overlay.repaint = function (...a) {
			const r = repaint.apply(this, a), off = follow.groupOffset(o.group);
			push({ e: "paint", in: up.ctx, dy: off ? r2(off.dy) : null, cam: r2(overlay.lastSyncScrollTop), f: fol() });
			return r;
		};
		return { cmUpdateState: view.updateState, viewState: !!vs };
	},
	updateProbeMark(label) { if (rig.up) rig.up.push({ e: "mark", label }); },
	updateProbeTake() { const up = rig.up; if (!up) return null; up.on = false; return up.log; },
};
`;

let browser: Browser | null = null;
let script = "";

beforeAll(async () => {
	const b = await build({ stdin: { contents: PAGE, resolveDir: fileURLToPath(new URL(".", import.meta.url)), loader: "ts", sourcefile: "attachZoomJumpPage.ts" },
		bundle: true, write: false, format: "iife", platform: "browser", alias: { obsidian: fileURLToPath(new URL("./iphoneObsidianStub.ts", import.meta.url)) } });
	script = b.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
}, 180_000);
afterAll(async () => {
	if (browser) await browser.close();
});

const call = (p: Page, method: string, ...args: unknown[]) => p.evaluate(([n, a]) => (window as any).attachZoomJump[n](...a), [method, args] as const) as Promise<any>;
const nextFrame = (p: Page) => p.evaluate(() => new Promise(r => requestAnimationFrame(() => r(null))));
const frames = async (p: Page, n: number) => { for (let i = 0; i < n; i++) await nextFrame(p); };

type Word = { word: string; from: number; left: number; right: number; top: number; bottom: number };

/** A zigzag across a word's letters: 13 points, inside its rect by 2 px each side. */
const zigzag = (w: Word) => Array.from({ length: 13 }, (_, i) => ({ x: w.left + 2 + (w.right - w.left - 4) * i / 12, y: i % 2 ? w.bottom - 3 : w.top + 3 }));
/** A closed pen loop round a screen box, `m` px outside it, 37 points. */
const loopRound = (b: { left: number; right: number; top: number; bottom: number }, m: number) => {
	const cx = (b.left + b.right) / 2, cy = (b.top + b.bottom) / 2, rx = (b.right - b.left) / 2 + m, ry = (b.bottom - b.top) / 2 + m;
	return Array.from({ length: 37 }, (_, i) => ({ x: cx + rx * Math.cos(2 * Math.PI * i / 36), y: cy + ry * Math.sin(2 * Math.PI * i / 36) }));
};

async function draw(cdp: CDPSession, page: Page, points: { x: number; y: number }[]): Promise<string> {
	const before = await call(page, "strokeIds") as string[];
	await penStroke(cdp, points, { pressure: 0.5, between: async (i) => { if (i % 3 === 0) await nextFrame(page); } });
	await call(page, "strokeLanded", before);
	const fresh = (await call(page, "strokeIds") as string[]).filter(id => !before.includes(id));
	expect(fresh.length, "premise: the pen made one stroke").toBe(1);
	return fresh[0]!;
}

/**
 * The note mounted, the two strokes drawn with the target row at the pane's centre, the first lasso-attached (pen loop, pen
 * tap on the round Attach button), the premises on the record checked. Every arm starts here.
 */
async function attachSetup(page: Page, cdp: CDPSession, rows: Record<string, unknown>) {
	const m = await call(page, "mount", LINES, PANE);
	rows.mount = m;
	expect(m.canvas, "premise: Infinite Canvas on").toBe(true);
	rows.drawAt = await call(page, "scrollRow", TARGET_LINE, 0);
	const g = await call(page, "words", TARGET_LINE) as { words: Word[]; pane: { left: number; right: number } };
	const mid = (g.pane.left + g.pane.right) / 2;
	const ti = g.words.reduce((best, w, i) => (Math.abs(w.left - mid) < Math.abs(g.words[best]!.left - mid) ? i : best), 0);
	const tw = g.words[ti]!, fw = g.words[ti + 2] ?? g.words[ti - 2]!;
	rows.words = { target: tw, free: fw };
	const attached = await draw(cdp, page, zigzag(tw));
	const free = await draw(cdp, page, zigzag(fw));
	const rec = await lassoAttach(page, cdp, attached, free, rows);
	expect(rec.target && TARGET.includes(rec.target.text), `premise: the record's target is on the target line (${JSON.stringify(rec.target)})`).toBe(true);
	// The free stroke's row: its first word's offset (the target line is one row; a line typed above lands at this offset).
	const freeAt = Math.min(...g.words.filter(w => Math.abs(w.top - fw.top) < 2).map(w => w.from));
	return { attached, free, rec, freeAt };
}

/**
 * The bound at one rest, against the first: the group's reference on its word's box within 1 world unit
 * (when the word is drawn), and the free stroke's top less its line's top the same within 1. The line's top is its box
 * where the row is drawn at this rest and at the first; where it is not drawn at either, both are read by the line's
 * document place (the height map), so the two rests are always read the same way. freeBy names which.
 */
function restChecks(s: any, s0: any) {
	const round2 = (v: number) => Math.round(v * 100) / 100;
	const refErr = s.drawn && s.followRef && s.leftByBox != null && s.topByBox != null
		? { x: round2(s.followRef.x - s.leftByBox), y: round2(s.followRef.y - s.topByBox) } : null;
	const freeBy = s.freeLineTopByBox != null && s0.freeLineTopByBox != null ? "box" : "height map";
	const lineTop = (x: any): number | null => (freeBy === "box" ? x.freeLineTopByBox : x.freeLineTop);
	const rel = (x: any): number | null => { const top = lineTop(x); return x.F && top != null ? x.F.y - top : null; };
	const freeRel = rel(s), freeRel0 = rel(s0);
	const freeErr = freeRel != null && freeRel0 != null ? round2(freeRel - freeRel0) : null;
	return { refErr, refOk: !refErr || (Math.abs(refErr.x) <= TOL && Math.abs(refErr.y) <= TOL),
		freeBy, freeRel: freeRel == null ? null : round2(freeRel), freeErr, freeOk: freeErr != null && Math.abs(freeErr) <= TOL };
}

/**
 * The first stroke lassoed with the pen (the tip in lasso mode, a loop round it) and attached by a pen tap on the round
 * Attach button; the record waited for; premises: the lasso holds it alone, one record holds it alone, the other stroke is
 * in no group.
 */
async function lassoAttach(page: Page, cdp: CDPSession, attached: string, free: string, rows: Record<string, unknown>) {
	await call(page, "setTip", "lasso");
	const sb = await call(page, "screenBox", attached);
	await penStroke(cdp, loopRound(sb, 8), { pressure: 0.5, between: async (i) => { if (i % 3 === 0) await nextFrame(page); } });
	await frames(page, 8);
	const sel = await call(page, "selectionNow");
	rows.lassoed = sel;
	expect(sel.ids, "premise: the lasso holds the attached stroke alone").toEqual([attached]);
	expect(sel.button, "premise: the selection has an Attach button to tap").not.toBeNull();
	await penPress(cdp, sel.button.x, sel.button.y, { pressure: 0.5 });
	await frames(page, 1);
	await penRelease(cdp, sel.button.x, sel.button.y);
	const rec = await call(page, "attached", attached);
	await call(page, "setTip", "nib");
	rows.record = rec;
	expect(rec.strokeIds, "premise: one record holds the attached stroke alone").toEqual([attached]);
	expect(rec.records, "premise: one record").toBe(1);
	expect(await call(page, "groupOf", free), "premise: the free stroke is in no group").toBeNull();
	return rec;
}

type Arm = { name: string; above: number; typed: boolean };
const ARMS: Arm[] = [
	{ name: "word-on-screen", above: 0, typed: false },
	{ name: "word-above-pane", above: 70, typed: false },
	{ name: "line-typed-above", above: 70, typed: true },
];

for (const arm of ARMS) it(`${arm.name}: lasso-attached ink and free ink beside it, zoomed 100 to 800 percent and back by the zoom bar: attached minus free holds within 1 world unit`, async () => {
	const page = await browser!.newPage({ viewport: { width: 1400, height: 900 } });
	const errors: string[] = [];
	page.on("pageerror", e => errors.push(String(e.message).slice(0, 200)));
	page.on("console", msg => { const t = msg.text(); if (/plugin crashed|isn't allowed during an update/.test(t)) errors.push(("console: " + t).slice(0, 200)); });
	const rows: Record<string, unknown> = { arm: arm.name };
	const out = (extra: Record<string, unknown>) => {
		const line = `ATTACH-ZOOM-JUMP ${JSON.stringify({ ...rows, ...extra, errors })}`;
		// eslint-disable-next-line no-console
		console.log(printed(line));
		if (process.env.HW_ATTACH_ZOOM_JUMP_OUT) appendFileSync(process.env.HW_ATTACH_ZOOM_JUMP_OUT, line + "\n");
	};
	try {
		await page.setContent('<!doctype html><body class="theme-dark" style="margin:0"></body>');
		await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS });
		await page.addScriptTag({ content: script });
		const cdp = await page.context().newCDPSession(page);
		const { attached, free, rec, freeAt } = await attachSetup(page, cdp, rows);
		await call(page, "spyDocChanged", rec.id);
		// Where the zoom starts: the target row's centre at the pane's centre, or 70 px above it.
		rows.start = await call(page, "scrollRow", TARGET_LINE, arm.above);
		const ids = { attached, free, group: rec.id, freeAt };
		const steps: Record<string, unknown>[] = [];
		const s0 = await call(page, "step", ids);
		steps.push({ label: "100 start", k: 1, ...s0 });
		let typed: Record<string, unknown> | null = null;
		for (let i = 1; i < LEVELS.length; i++) {
			const k = LEVELS[i]!;
			// The update probe, on its switch only: from the zoom to 800 to that step's read (and the typed line's, in that arm).
			const probing = UPDATE_PROBE && k === 8;
			if (probing) {
				rows.updateProbeArmed = await call(page, "updateProbe", ids);
				await call(page, "updateProbeMark", "zoom to 800");
			}
			const z = await call(page, "zoomTo", k);
			expect(z.stepped, `premise: the zoom step to ${k * 100} percent was taken`).toBe(true);
			if (probing) await call(page, "updateProbeMark", "800 at rest: the step's read");
			const s = await call(page, "step", ids);
			steps.push({ label: `${Math.round(k * 100)} ${i < 4 ? "in" : i === 4 ? "top" : "back"}`, k, ...s });
			if (k === 8) {
				if (arm.above === 0) expect(s.targetScreen && s.targetScreen.left >= s.pane.left && s.targetScreen.right <= s.pane.right && s.targetScreen.top >= s.pane.top &&
					s.targetScreen.bottom <= s.pane.bottom, `premise: the word's first letter is on the pane at 800 (${JSON.stringify(s.targetScreen)} in ${JSON.stringify(s.pane)})`).toBe(true);
				else expect(!s.targetScreen || s.targetScreen.bottom < s.pane.top, `premise: the target row is above the pane at 800 (${JSON.stringify(s.targetScreen)} over ${JSON.stringify(s.pane)})`).toBe(true);
				if (arm.typed) {
					if (probing) await call(page, "updateProbeMark", "the line typed above");
					const ty = await call(page, "typeAbove", lineOf(s.targetFrom ?? rec.target.from), TYPED) as { at: number; length: number };
					typed = ty;
					const t = await call(page, "step", ids);
					steps.push({ label: "800 typed", k, ...t });
					expect(t.targetFrom, "premise: the typed line landed above the target").toBe(s.targetFrom + ty.length);
					expect(t.targetText, "premise: the target keeps its text").toBe(s.targetText);
				}
			}
			if (probing) rows.updateProbe = await call(page, "updateProbeTake");
		}
		const first = steps[0] as any, last = steps[steps.length - 1] as any;
		// The word's own move, world units: its box top at 100 after the return less at the start, both drawn.
		const move = arm.typed && first.topByBox != null && last.topByBox != null ? last.topByBox - first.topByBox : 0;
		const d0 = first.A && first.F ? { dx: first.A.x - first.F.x, dy: first.A.y - first.F.y } : null;
		const typedAt = steps.findIndex((x: any) => x.label === "800 typed");
		const judged = steps.map((s: any, i) => {
			const after = typedAt >= 0 && i >= typedAt;
			const want = d0 ? { dx: d0.dx, dy: d0.dy + (after ? move : 0) } : null;
			const d = s.A && s.F ? { dx: s.A.x - s.F.x, dy: s.A.y - s.F.y } : null;
			const err = d && want ? { x: Math.round((d.dx - want.dx) * 100) / 100, y: Math.round((d.dy - want.dy) * 100) / 100 } : null;
			const freeDrift = s.F && first.F ? { x: Math.round((s.F.x - first.F.x) * 100) / 100, y: Math.round((s.F.y - first.F.y) * 100) / 100 } : null;
			return { label: s.label, d, want, err, ok: !!err && Math.abs(err.x) <= TOL && Math.abs(err.y) <= TOL, freeDrift,
				...restChecks(s, first), settled: s.settled, source: s.source, drawn: s.drawn };
		});
		const docLog = await call(page, "docLog");
		out({ typed, move, d0, judged, docLog, steps });
		expect(errors, "page errors").toEqual([]);
		expect(steps.every((s: any) => s.settled), "premise: every step's read came to rest").toBe(true);
		// THE CLAIM: attached minus free the same within 1 world unit at every step and after the return.
		expect.soft(judged.filter(j => !j.ok).map(j => ({ step: j.label, err: j.err, source: j.source, drawn: j.drawn })), "attached minus free off by more than 1 world unit").toEqual([]);
		// AT REST: the group's reference on its word's box within 1 world unit.
		expect.soft(judged.filter(j => !j.refOk).map(j => ({ step: j.label, refErr: j.refErr, source: j.source })), "the group's reference off its word's box by more than 1 world unit").toEqual([]);
		// FREE INK UNTOUCHED: its top less its line's top the same at every step.
		expect.soft(judged.filter(j => !j.freeOk).map(j => ({ step: j.label, freeBy: j.freeBy, freeRel: j.freeRel, freeErr: j.freeErr })), "the free stroke's top less its line's top changed by more than 1 world unit").toEqual([]);
	} catch (e) {
		out({ failedAt: String(e).slice(0, 600) });
		throw e;
	} finally {
		await page.close();
	}
}, 240_000);

/*
 * PINCH AND BAR ARMS. The zoom bar never reaches the read at a pinch's end (it reads inside the editor's measure), so the
 * on-screen and above-pane arms are run again with a real two-finger pinch: four pinches in, each spreading the fingers
 * ten times (the first lands at the ceiling, 800 percent, the next three at it), then two pinches out, each closing them by
 * 2.83 (to about 283 and 100 percent), the pinch centred on the pane's centre, 1.5 s at rest after each lift (Chromium's
 * touch input through the protocol, a frame between moves, as the pin-drop cells pinch). The bar arms go to the same end
 * points through the bar's call: the levels the pinch arm with the same start landed at, or 8, 8, 8, 8, 2.83, 1 when it did
 * not run. Judged at rest after each lift as above: attached minus free within 1 world unit of the start. Logged per lift:
 * the read at rest, and a frame read after every follow read and after the first paint after each (frameRead).
 */
const PINCH_IN = 10, PINCH_OUT = 1 / (2 * Math.SQRT2);
const PINCH_PLAN = [PINCH_IN, PINCH_IN, PINCH_IN, PINCH_IN, PINCH_OUT, PINCH_OUT];
const BAR_FALLBACK = [8, 8, 8, 8, 8 * PINCH_OUT, 1];
const pinchEnds: Record<number, number[]> = {};

/**
 * One two-finger pinch centred on c: the spread multiplied by `ratio` in 24 moves, a frame between, then the lift. The
 * fingers side by side (axis x), or one above the other (axis y: both kept on the pane, for a pinch over the margin).
 * `halfAt` sets the wide spread's half (the start of a pinch out, the end of a pinch in) instead of the largest that fits.
 */
async function pinch(page: Page, cdp: CDPSession, c: { x: number; y: number }, ratio: number, axis: "x" | "y" = "x", halfAt?: number) {
	const half = halfAt ?? (axis === "x" ? Math.max(20, Math.min(c.x - 25, 1400 - 25 - c.x, 280)) : Math.max(20, Math.min(c.y - 40 - 15, 40 + PANE.h - 15 - c.y, 280))), big = 2 * half;
	const s0 = ratio >= 1 ? big / ratio : big, s1 = ratio >= 1 ? big : big * ratio;
	const pts = (s: number) => axis === "x" ? [
		{ x: c.x - s / 2, y: c.y, id: 1, radiusX: 12, radiusY: 12, force: 1 },
		{ x: c.x + s / 2, y: c.y, id: 2, radiusX: 12, radiusY: 12, force: 1 },
	] : [
		{ x: c.x, y: c.y - s / 2, id: 1, radiusX: 12, radiusY: 12, force: 1 },
		{ x: c.x, y: c.y + s / 2, id: 2, radiusX: 12, radiusY: 12, force: 1 },
	];
	await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: pts(s0) } as never);
	await nextFrame(page);
	for (let i = 1; i <= 24; i++) {
		await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: pts(s0 + ((s1 - s0) * i) / 24) } as never);
		await nextFrame(page);
	}
	await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] } as never);
}

type ZoomArm = { name: string; above: number; by: "pinch" | "bar" };
const ZOOM_ARMS: ZoomArm[] = [
	{ name: "pinch-word-on-screen", above: 0, by: "pinch" },
	{ name: "pinch-word-above-pane", above: 70, by: "pinch" },
	{ name: "bar-word-on-screen", above: 0, by: "bar" },
	{ name: "bar-word-above-pane", above: 70, by: "bar" },
];

for (const arm of ZOOM_ARMS) it(`${arm.name}: lasso-attached ink and free ink beside it, ${arm.by === "pinch" ? "pinched" : "zoomed by the bar"} in to the ceiling and back, 1.5 s at rest per lift: attached minus free holds within 1 world unit`, async () => {
	const context = await browser!.newContext({ viewport: { width: 1400, height: 900 }, hasTouch: true });
	const page = await context.newPage();
	const errors: string[] = [];
	page.on("pageerror", e => errors.push(String(e.message).slice(0, 200)));
	page.on("console", msg => { const t = msg.text(); if (/plugin crashed|isn't allowed during an update/.test(t)) errors.push(("console: " + t).slice(0, 200)); });
	const rows: Record<string, unknown> = { arm: arm.name };
	const out = (extra: Record<string, unknown>) => {
		const line = `ATTACH-ZOOM-JUMP ${JSON.stringify({ ...rows, ...extra, errors })}`;
		// eslint-disable-next-line no-console
		console.log(printed(line));
		if (process.env.HW_ATTACH_ZOOM_JUMP_OUT) appendFileSync(process.env.HW_ATTACH_ZOOM_JUMP_OUT, line + "\n");
	};
	try {
		await page.setContent('<!doctype html><body class="theme-dark" style="margin:0"></body>');
		await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS });
		await page.addScriptTag({ content: script });
		const cdp = await context.newCDPSession(page);
		const { attached, free, rec, freeAt } = await attachSetup(page, cdp, rows);
		rows.start = await call(page, "scrollRow", TARGET_LINE, arm.above);
		const ids = { attached, free, group: rec.id, freeAt };
		const lifts: Record<string, any>[] = [{ label: "100 start", k: 1, rest: await call(page, "step", ids), frames: [] }];
		rows.probe = await call(page, "probe", ids);
		const centre = { x: PANE.w / 2 + 60, y: PANE.h / 2 + 40 };
		const levels = arm.by === "bar" ? (pinchEnds[arm.above] ?? BAR_FALLBACK) : null;
		rows.barLevels = levels;
		for (let i = 0; i < PINCH_PLAN.length; i++) {
			if (arm.by === "pinch") await pinch(page, cdp, centre, PINCH_PLAN[i]!);
			else rows[`bar${i + 1}`] = await call(page, "zoomTo", levels![i]!);
			await page.waitForTimeout(1500);
			const rest = await call(page, "step", ids);
			lifts.push({ label: `lift ${i + 1} ${i < 4 ? "in" : "out"}`, k: rest.cssScale, rest, frames: await call(page, "probeTake") });
		}
		if (arm.by === "pinch") pinchEnds[arm.above] = lifts.slice(1).map(l => l.k as number);
		const s0 = lifts[0]!.rest, d0 = { dx: s0.A.x - s0.F.x, dy: s0.A.y - s0.F.y };
		const judged = lifts.map(l => {
			const s = l.rest, d = s.A && s.F ? { dx: s.A.x - s.F.x, dy: s.A.y - s.F.y } : null;
			const err = d ? { x: Math.round((d.dx - d0.dx) * 100) / 100, y: Math.round((d.dy - d0.dy) * 100) / 100 } : null;
			return { label: l.label, k: l.k, err, ok: !!err && Math.abs(err.x) <= TOL && Math.abs(err.y) <= TOL, ...restChecks(s, s0), settled: s.settled, source: s.source, drawn: s.drawn,
				wordTop: s.topByBox, offset: s.offset, reads: l.frames.filter((f: { tag: string }) => f.tag === "read").length };
		});
		out({ d0, judged, lifts });
		expect(errors, "page errors").toEqual([]);
		expect(lifts.every(l => l.rest.settled), "premise: every lift's read came to rest").toBe(true);
		const top = lifts[4]!.rest;
		expect(top.cssScale, "premise: the fourth lift in is at the ceiling, 800 percent").toBeCloseTo(8, 3);
		if (arm.above === 0) expect(top.targetScreen && top.targetScreen.left >= top.pane.left && top.targetScreen.right <= top.pane.right && top.targetScreen.top >= top.pane.top &&
			top.targetScreen.bottom <= top.pane.bottom, `premise: the word's first letter is on the pane at the ceiling (${JSON.stringify(top.targetScreen)} in ${JSON.stringify(top.pane)})`).toBe(true);
		else expect(!top.targetScreen || top.targetScreen.bottom < top.pane.top, `premise: the target row is above the pane at the ceiling (${JSON.stringify(top.targetScreen)} over ${JSON.stringify(top.pane)})`).toBe(true);
		// THE CLAIM: attached minus free the same within 1 world unit after every lift and after the return.
		expect.soft(judged.filter(j => !j.ok).map(j => ({ step: j.label, k: j.k, err: j.err, source: j.source, drawn: j.drawn })), "attached minus free off by more than 1 world unit").toEqual([]);
		// AT REST, AND FREE INK UNTOUCHED: the group's reference on its word's box; the free stroke's top less its line's top held.
		expect.soft(judged.filter(j => !j.refOk).map(j => ({ step: j.label, k: j.k, refErr: j.refErr, source: j.source })), "the group's reference off its word's box by more than 1 world unit").toEqual([]);
		expect.soft(judged.filter(j => !j.freeOk).map(j => ({ step: j.label, k: j.k, freeBy: j.freeBy, freeRel: j.freeRel, freeErr: j.freeErr })), "the free stroke's top less its line's top changed by more than 1 world unit").toEqual([]);
	} catch (e) {
		out({ failedAt: String(e).slice(0, 600) });
		throw e;
	} finally {
		await context.close();
	}
}, 240_000);

/*
 * ARM Z6, the way in from the user's shots. A note of wrapped paragraphs only, about 900 words. At 100
 * percent, two strokes in the margin right of the column: one beside the fourth row of the fifth paragraph, lasso-attached
 * (to the word Attach picks), one beside its sixth row, free. The bar's call to 118 percent, the attached word's row put
 * 70 px above the pane's centre; then to the ceiling and back by one of two entries:
 *   pinch  one pinch in over the ink (the fingers one above the other in the margin, the ink between them, centred at the
 *          pane's centre height), to the ceiling, 1.5 s at rest; then one pinch out to about 118, 1.5 s at rest.
 *   plus   the bar's + pressed to the ceiling, at rest after each press; then - to 125 and the bar's call to 118.
 * At the ceiling the word's row is above the pane (premise). Judged as the other arms: attached minus free within 1
 * world unit of the start at every rest and after the return; at rest, the group's reference equals its word's box (the
 * word's first letter as the editor lays it out) within 1 world unit wherever the word is drawn. Green before a fix is
 * reported as green. Logged as the arms above (ATTACH-ZOOM-JUMP, one JSON line).
 */
const Z6_SENTENCES = [
	"Handwriting sits beside the typed words and has to stay exactly where it was put while the note moves.",
	"A zoom changes how big everything looks on the screen, but it never changes where the words sit.",
	"The editor guesses the height of every line it has not drawn yet and fixes each guess later on.",
	"Long paragraphs wrap to many rows, and how many rows they take depends on the column and the font.",
	"Ink in the margin is attached to a word so it can follow that word when lines above it change.",
	"Free ink is never attached to anything, so it stays with its own line and never follows the text.",
	"When the view sits far down a long note, the lines above are only guessed until they are measured.",
	"This sentence is only here to make the paragraph longer, so it wraps the way a real note does.",
];
const Z6_PARAS = Array.from({ length: 7 }, (_, p) => Array.from({ length: 7 }, (_, i) => Z6_SENTENCES[(p + i) % Z6_SENTENCES.length]!).join(" "));
const Z6_LINES = Z6_PARAS.flatMap((t, i) => (i === 0 ? [t] : ["", t]));
/** The fifth paragraph's line, 1-based; the attached ink beside its fourth row, the free ink beside its sixth. */
const Z6_TARGET_LINE = 2 * 4 + 1;
const Z6_ROW = 3, Z6_FREE_ROW = 5;
const Z6_START = 1.18;

/** A line's words grouped into its screen rows, top to bottom. */
function rowsOf(words: Word[]): Word[][] {
	const rows: Word[][] = [];
	for (const w of [...words].sort((a, b) => a.top - b.top || a.left - b.left)) {
		const r = rows.find(x => Math.abs(x[0]!.top - w.top) < 3);
		if (r) r.push(w);
		else rows.push([w]);
	}
	return rows;
}

type Z6Arm = { name: string; by: "pinch" | "plus" };
const Z6_ARMS: Z6Arm[] = [
	{ name: "z6-pinch-margin-ink", by: "pinch" },
	{ name: "z6-plus-margin-ink", by: "plus" },
];

for (const arm of Z6_ARMS) it(`${arm.name}: wrapped paragraphs, ink in the right margin lasso-attached, ${arm.by === "pinch" ? "pinched over the ink" : "the bar's + pressed"} from 118 percent to the ceiling and back: attached minus free holds and the group's read equals its word's box`, async () => {
	const context = await browser!.newContext({ viewport: { width: 1400, height: 900 }, hasTouch: true });
	const page = await context.newPage();
	const errors: string[] = [];
	page.on("pageerror", e => errors.push(String(e.message).slice(0, 200)));
	page.on("console", msg => { const t = msg.text(); if (/plugin crashed|isn't allowed during an update/.test(t)) errors.push(("console: " + t).slice(0, 200)); });
	const rows: Record<string, unknown> = { arm: arm.name };
	const out = (extra: Record<string, unknown>) => {
		const line = `ATTACH-ZOOM-JUMP ${JSON.stringify({ ...rows, ...extra, errors })}`;
		// eslint-disable-next-line no-console
		console.log(printed(line));
		if (process.env.HW_ATTACH_ZOOM_JUMP_OUT) appendFileSync(process.env.HW_ATTACH_ZOOM_JUMP_OUT, line + "\n");
	};
	try {
		await page.setContent('<!doctype html><body class="theme-dark" style="margin:0"></body>');
		await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS });
		await page.addScriptTag({ content: script });
		const cdp = await context.newCDPSession(page);
		const m = await call(page, "mount", Z6_LINES, PANE);
		rows.mount = m;
		rows.wordCount = Z6_LINES.join(" ").split(/\s+/).filter(Boolean).length;
		expect(m.canvas, "premise: Infinite Canvas on").toBe(true);
		// The fourth row at the pane's centre, its words read again where they now show; the margin right of the column.
		let g = await call(page, "words", Z6_TARGET_LINE) as { words: Word[]; pane: { left: number; right: number; top: number; bottom: number } };
		let lines = rowsOf(g.words);
		expect(lines.length, "premise: the fifth paragraph wraps to at least seven rows").toBeGreaterThanOrEqual(7);
		rows.drawAt = await call(page, "scrollAt", lines[Z6_ROW]![0]!.from, 0);
		g = await call(page, "words", Z6_TARGET_LINE);
		lines = rowsOf(g.words);
		const colRight = Math.max(...g.words.map(w => w.right));
		const margin = (r: Word[]): Word => ({ word: "margin", from: -1, left: colRight + 16, right: colRight + 56, top: r[0]!.top, bottom: r[0]!.bottom });
		const aBox = margin(lines[Z6_ROW]!), fBox = margin(lines[Z6_FREE_ROW]!);
		rows.margin = { colRight, aBox, fBox, pane: g.pane, rows: lines.length };
		expect(aBox.right, "premise: the margin ink is on the pane").toBeLessThan(g.pane.right - 20);
		const attached = await draw(cdp, page, zigzag(aBox));
		const free = await draw(cdp, page, zigzag(fBox));
		const rec = await lassoAttach(page, cdp, attached, free, rows);
		const t0 = Z6_LINES.slice(0, Z6_TARGET_LINE - 1).reduce((n, l) => n + l.length + 1, 0), t1 = t0 + Z6_LINES[Z6_TARGET_LINE - 1]!.length;
		expect(rec.target && rec.target.from >= t0 && rec.target.to <= t1, `premise: the record's target is a word of the fifth paragraph (${JSON.stringify(rec.target)})`).toBe(true);
		const z = await call(page, "zoomTo", Z6_START);
		expect(z.stepped, "premise: the bar's call to 118 percent was taken").toBe(true);
		// The word's row 70 px above the pane's centre: at the ceiling it is above the pane.
		rows.start = await call(page, "scrollAt", rec.target.from, 70);
		const ids = { attached, free, group: rec.id, freeAt: lines[Z6_FREE_ROW]![0]!.from };
		const rests: Record<string, any>[] = [{ label: "118 start", k: Z6_START, rest: await call(page, "step", ids), frames: [] }];
		rows.probe = await call(page, "probe", ids);
		const rest = async (label: string) => {
			const r = await call(page, "step", ids);
			rests.push({ label, k: r.cssScale, rest: r, frames: await call(page, "probeTake") });
			return r;
		};
		if (arm.by === "pinch") {
			const s = await call(page, "screenBox", attached);
			const c = { x: (s.left + s.right) / 2, y: PANE.h / 2 + 40 };
			rows.pinchCentre = c;
			await pinch(page, cdp, c, PINCH_IN, "y");
			await page.waitForTimeout(1500);
			let k = (await rest("pinch in")).cssScale as number;
			// Back to 118 by pinches no narrower than the cells' own (one pinch by 1.18 / 8 did not take), judged after each.
			// The fingers start 150 px either side of the centre: at the widest spread (280) the top one starts at y 60, on the
			// corner tool bar's button, outside the scroller, so only the bottom finger reaches the page and pans by one finger.
			for (let i = 1; i <= 4 && k > Z6_START * 1.02; i++) {
				await pinch(page, cdp, c, Math.max(PINCH_OUT, Z6_START / k), "y", 150);
				await page.waitForTimeout(1500);
				k = (await rest(`pinch out ${i}`)).cssScale as number;
			}
			rows.pinchBack = k;
		} else {
			for (let i = 0; i < 20; i++) {
				const z1 = await call(page, "zoomStep", 1);
				if (!z1.stepped) break;
				await rest(`+ to ${Math.round(z1.to * 1000) / 10}`);
			}
			for (let i = 0; i < 20 && (rests[rests.length - 1]!.k as number) > 1.25 + 1e-6; i++) {
				const z1 = await call(page, "zoomStep", -1);
				if (!z1.stepped) break;
				await rest(`- to ${Math.round(z1.to * 1000) / 10}`);
			}
			await call(page, "zoomTo", Z6_START);
			await rest("118 back");
		}
		const s0 = rests[0]!.rest, d0 = { dx: s0.A.x - s0.F.x, dy: s0.A.y - s0.F.y };
		const judged = rests.map(l => {
			const s = l.rest, d = s.A && s.F ? { dx: s.A.x - s.F.x, dy: s.A.y - s.F.y } : null;
			const err = d ? { x: Math.round((d.dx - d0.dx) * 100) / 100, y: Math.round((d.dy - d0.dy) * 100) / 100 } : null;
			return { label: l.label, k: l.k, err, ok: !!err && Math.abs(err.x) <= TOL && Math.abs(err.y) <= TOL,
				...restChecks(s, s0), settled: s.settled, source: s.source, drawn: s.drawn,
				wordTop: s.topByBox, offset: s.offset, reads: l.frames.filter((f: { tag: string }) => f.tag === "read").length };
		});
		out({ d0, judged, rests });
		expect(errors, "page errors").toEqual([]);
		expect(rests.every(l => l.rest.settled), "premise: every rest's read came to rest").toBe(true);
		const top = rests.reduce((a, b) => ((b.k as number) > (a.k as number) ? b : a)).rest;
		expect(top.cssScale, "premise: the zoom reached the ceiling, 800 percent").toBeCloseTo(8, 3);
		if (arm.by === "pinch") expect(rows.pinchBack, "premise: the pinches came back to about 118 percent").toBeLessThan(Z6_START * 1.1);
		expect(!top.targetScreen || top.targetScreen.bottom < top.pane.top, `premise: the word's row is above the pane at the ceiling (${JSON.stringify(top.targetScreen)} over ${JSON.stringify(top.pane)})`).toBe(true);
		// THE CLAIM: attached minus free the same within 1 world unit at every rest and after the return; at rest the
		// group's reference on its word's box within 1 world unit.
		expect.soft(judged.filter(j => !j.ok).map(j => ({ step: j.label, k: j.k, err: j.err, source: j.source, drawn: j.drawn })), "attached minus free off by more than 1 world unit").toEqual([]);
		expect.soft(judged.filter(j => !j.refOk).map(j => ({ step: j.label, k: j.k, refErr: j.refErr, source: j.source })), "the group's reference off its word's box by more than 1 world unit").toEqual([]);
		expect.soft(judged.filter(j => !j.freeOk).map(j => ({ step: j.label, k: j.k, freeBy: j.freeBy, freeRel: j.freeRel, freeErr: j.freeErr })), "the free stroke's top less its line's top changed by more than 1 world unit").toEqual([]);
	} catch (e) {
		out({ failedAt: String(e).slice(0, 600) });
		throw e;
	} finally {
		await context.close();
	}
}, 240_000);

/** The 1-based line holding document offset `pos` in the note as first mounted (the typed arm types before any other edit). */
function lineOf(pos: number): number {
	let at = 0;
	for (let i = 0; i < LINES.length; i++) {
		const end = at + LINES[i]!.length;
		if (pos <= end) return i + 1;
		at = end + 1;
	}
	return LINES.length;
}
