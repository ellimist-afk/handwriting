/**
 * HELD INK FOLLOWS THE SCROLL IN A ZOOM PREVIEW (INK-TELEPORT-01).
 *
 * The page and its ink as in InkTeleportRoundTrip (Alan's report 74430dd5: 1440x912 at dpr 2, Minimal theme, Readable
 * line length, Infinite Canvas, 320 short lines, eight coloured strokes written at 100%, a ninth at 659.6%), pinched with
 * the router's own two fingers. A zoom preview writes no scroll, but the browser can move it when the box is laid out
 * again; the text and the pane's ink move with it, and the held ink picture beside the scroller must too.
 *
 * Every painted frame of a leg is read after that frame's callbacks, each shown ink layer on its own (the committed
 * canvas, the wet canvas, each canvas of a held picture inside its clip). A stroke's ink must sit within 1 CSS px of
 * where its text line puts it on every frame, and must not move more than 1 px against its line from the last frame
 * before the lift to the first one after it. Each cell first checks that the scroll it is about really moved while held
 * ink was shown. Strokes under 20 px on the pane, or touching a clip edge, are not counted.
 *
 * Cells: the zoom out to 28% (the scroll moves left as the page meets its edge); the zoom out to 10% on the second trip
 * (the scroll moves right); a zoom out to 50% low in the note (the scroll moves up). HW_IT_OUT writes every read as JSON;
 * HW_IT_DRY=1 runs one pinch and checks the readers.
 */
import { beforeAll, afterAll, it, expect } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { readFileSync, writeFileSync } from "node:fs";
import { chromium, type Browser } from "playwright";
import rawCss from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";

declare const process: { env: Record<string, string | undefined> };

const PAGE = `
import { EditorState } from "@codemirror/state";
import { EditorView, lineNumbers } from "@codemirror/view";
import { history } from "@codemirror/commands";
import { inlineInk, inkOverlayExtension, overlayForPath, setScrollExpansionEnabled, setInlineTool, setInkSizeMult } from "../../src/inline/InkOverlay";
import { setInkColorHex } from "../../src/ink/InkColor";
import { setPenInk } from "../../src/inline/PenInk";
import { installObsidianDom } from "./obsidianDom";
import { editorInfoField } from "./iphoneObsidianStub";
import { parsePage, serializePage } from "../../src/model/PageData";

installObsidianDom();
const ids = new Map(), sidecars = new Map();
const save = (id, page) => { sidecars.set(id, serializePage(page)); };
inlineInk.attachHost({ readPageId: p => ids.get(p) ?? null, claimId: async (p, id) => { ids.set(p, id); return { pageId: id }; },
	loadSidecar: async id => (sidecars.has(id) ? parsePage(sidecars.get(id), id) : null), scheduleSidecar: save, scheduleSidecarNow: async (id, p) => save(id, p), notify: () => {} });

const frame = () => new Promise(r => requestAnimationFrame(() => r()));
// A task after the frame's callbacks (a message, not a timer): a read there sees the frame the overlay synced.
const rendered = () => new Promise(r => requestAnimationFrame(() => { const c = new MessageChannel(); c.port1.onmessage = () => { c.port1.close(); r(); }; c.port2.postMessage(0); }));
const settle = async (n) => { for (let i = 0; i < n; i++) await frame(); };
const r2 = v => Math.round(v * 100) / 100;
const PANE_LEFT = 44, PANE_TOP = 76, PANE_W = 1396, PANE_H = 836, LINES = 320;
const SLINES = [20, 60, 90, 100, 110, 140, 200, 280];
const COLOURS = [
	{ id: "S1", hex: "#ff0000", rgb: [255, 0, 0] }, { id: "S2", hex: "#00ff00", rgb: [0, 255, 0] }, { id: "S3", hex: "#0040ff", rgb: [0, 64, 255] },
	{ id: "S4", hex: "#ffff00", rgb: [255, 255, 0] }, { id: "S5", hex: "#00ffff", rgb: [0, 255, 255] }, { id: "S6", hex: "#ff00ff", rgb: [255, 0, 255] },
	{ id: "S7", hex: "#ff8000", rgb: [255, 128, 0] }, { id: "S8", hex: "#ff80c0", rgb: [255, 128, 192] }, { id: "S9", hex: "#8000ff", rgb: [128, 0, 255] },
];
const GREY = "#808080";
let rig = null, phase = "setup";
const writes = [];

function installSizer(view) {
	const sizer = document.createElement("div"); sizer.className = "cm-sizer";
	const container = document.createElement("div"); container.className = "cm-contentContainer";
	view.contentDOM.parentElement.insertBefore(sizer, view.contentDOM); sizer.appendChild(container); container.appendChild(view.contentDOM);
	void view.scrollDOM.clientWidth; return sizer;
}
function nestGutters(view) {
	const gutters = view.scrollDOM.querySelector(":scope > .cm-gutters");
	if (!gutters) throw new Error("missing stock gutters");
	const container = view.contentDOM.parentElement, insert = view.scrollDOM.insertBefore.bind(view.scrollDOM);
	view.scrollDOM.insertBefore = (node, before) => node === gutters ? container.insertBefore(node, before?.parentNode === container ? before : view.contentDOM) : insert(node, before);
	container.insertBefore(gutters, view.contentDOM);
}
function wrapScrollWrites(sd) {
	for (const prop of ["scrollTop", "scrollLeft"]) {
		const d = Object.getOwnPropertyDescriptor(Element.prototype, prop);
		Object.defineProperty(sd, prop, { configurable: true, get() { return d.get.call(this); },
			set(v) { const before = d.get.call(this); d.set.call(this, v); writes.push({ phase, via: prop, asked: r2(v), before: r2(before), achieved: r2(d.get.call(this)), max: prop === "scrollTop" ? sd.scrollHeight - sd.clientHeight : sd.scrollWidth - sd.clientWidth }); } });
	}
	for (const fn of ["scrollTo", "scrollBy"]) {
		const orig = sd[fn].bind(sd);
		sd[fn] = (a, b) => { const o = typeof a === "object" ? a : { left: a, top: b }; const bl = sd.scrollLeft, bt = sd.scrollTop; orig(a, b);
			writes.push({ phase, via: fn, askedLeft: o.left ?? null, askedTop: o.top ?? null, beforeLeft: r2(bl), beforeTop: r2(bt), achievedLeft: r2(sd.scrollLeft), achievedTop: r2(sd.scrollTop) }); };
	}
}
const textBox = el => { const range = document.createRange(); range.selectNodeContents(el); const r = range.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, cy: (r.top + r.bottom) / 2 }; };
/** The rendered line element of line n, or null when CodeMirror has not drawn it. */
function lineEl(n) {
	const { view } = rig, line = view.state.doc.line(n);
	if (line.from < view.viewport.from || line.from > view.viewport.to) return null;
	let node; try { node = view.domAtPos(line.from).node; } catch { return null; }
	const el = node.nodeType === 1 ? node : node.parentElement;
	return el && el.closest ? el.closest(".cm-line") : null;
}
const pen = (type, px, py, buttons) => document.elementFromPoint(px, py)?.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: "pen", pointerId: 901, isPrimary: true, clientX: px, clientY: py, buttons, pressure: buttons ? 0.5 : 0 }));
/** Every coloured stroke's pixels on the committed canvas: count, centroid and box in client px, and whether the box touches the canvas edge. */
function inkRead() {
	const cc = rig.overlay.committedCanvas;
	if (!cc || !(cc.width > 0 && cc.height > 0)) return { error: "no committed canvas" };
	const w = cc.width, h = cc.height, d = cc.getContext("2d").getImageData(0, 0, w, h).data, r = cc.getBoundingClientRect(), sx = r.width / w, sy = r.height / h;
	const acc = COLOURS.map(() => ({ n: 0, x: 0, y: 0, minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity }));
	for (let i = 0, p = 0; i < d.length; i += 4, p++) {
		if (d[i + 3] < 96) continue;
		const R = d[i], G = d[i + 1], B = d[i + 2];
		let best = -1, bd = 3600;
		for (let c = 0; c < COLOURS.length; c++) { const q = COLOURS[c].rgb, dr = R - q[0], dg = G - q[1], db = B - q[2], dd = dr * dr + dg * dg + db * db; if (dd < bd) { bd = dd; best = c; } }
		if (best < 0) continue;
		const px = p % w, py = (p - px) / w, o = acc[best];
		o.n++; o.x += px; o.y += py; if (px < o.minX) o.minX = px; if (px > o.maxX) o.maxX = px; if (py < o.minY) o.minY = py; if (py > o.maxY) o.maxY = py;
	}
	return { canvas: { left: r2(r.left), top: r2(r.top), width: r2(r.width), height: r2(r.height), w, h }, ink: acc.map(o => o.n ? { n: o.n, cx: r.left + (o.x / o.n + 0.5) * sx, cy: r.top + (o.y / o.n + 0.5) * sy,
		left: r.left + o.minX * sx, right: r.left + (o.maxX + 1) * sx, top: r.top + o.minY * sy, bottom: r.top + (o.maxY + 1) * sy, clipped: o.minX <= 0 || o.minY <= 0 || o.maxX >= w - 1 || o.maxY >= h - 1 } : { n: 0 }) };
}
/** Whether a canvas is on the page and shown (its own computed visibility carries its ancestors'). */
function shown(c) {
	if (!c || !c.isConnected || c.getClientRects().length === 0) return false;
	const s = getComputedStyle(c);
	return s.visibility === "visible" && s.display !== "none";
}
/** Every coloured stroke's pixels on one canvas, in client px, counted only inside clip and outside hole (client boxes). */
function canvasInk(c, clip, hole) {
	const w = c.width, h = c.height;
	if (!(w > 0 && h > 0)) return { error: "no backing" };
	const ctx = c.getContext("2d");
	if (!ctx) return { error: "no 2d context" };
	const d = ctx.getImageData(0, 0, w, h).data, r = c.getBoundingClientRect(), sx = r.width / w, sy = r.height / h;
	const acc = COLOURS.map(() => ({ n: 0, x: 0, y: 0, minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity }));
	for (let i = 0, p = 0; i < d.length; i += 4, p++) {
		if (d[i + 3] < 96) continue;
		const R = d[i], G = d[i + 1], B = d[i + 2];
		let best = -1, bd = 3600;
		for (let c2 = 0; c2 < COLOURS.length; c2++) { const q = COLOURS[c2].rgb, dr = R - q[0], dg = G - q[1], db = B - q[2], dd = dr * dr + dg * dg + db * db; if (dd < bd) { bd = dd; best = c2; } }
		if (best < 0) continue;
		const px = p % w, py = (p - px) / w, X = r.left + (px + 0.5) * sx, Y = r.top + (py + 0.5) * sy;
		if (X < clip.left || X > clip.right || Y < clip.top || Y > clip.bottom) continue;
		if (hole && X >= hole.left && X <= hole.right && Y >= hole.top && Y <= hole.bottom) continue;
		const o = acc[best];
		o.n++; o.x += X; o.y += Y; if (X < o.minX) o.minX = X; if (X > o.maxX) o.maxX = X; if (Y < o.minY) o.minY = Y; if (Y > o.maxY) o.maxY = Y;
	}
	const edge = o => o.minX <= clip.left + 1 || o.maxX >= clip.right - 1 || o.minY <= clip.top + 1 || o.maxY >= clip.bottom - 1;
	return { box: [r2(r.left), r2(r.top), r2(r.width), r2(r.height), w, h], ink: acc.map(o => o.n ? { n: o.n, cx: r2(o.x / o.n), cy: r2(o.y / o.n), left: r2(o.minX), right: r2(o.maxX), top: r2(o.minY), bottom: r2(o.maxY), edge: edge(o) } : null) };
}
/** One painted frame: each shown ink layer read on its own (committed, the wet composite, each held picture canvas), every coloured line's text box, and the camera. */
function frameRead(stage) {
	const at = performance.now();
	const { view, overlay: o, pane } = rig, sd = view.scrollDOM, pr = pane.getBoundingClientRect();
	const paneBox = { left: pr.left, right: pr.right, top: pr.top, bottom: pr.bottom };
	const cc = o.committedCanvas, ccShown = shown(cc), ccr = cc ? cc.getBoundingClientRect() : null;
	const src = [];
	if (ccShown) src.push({ name: "committed", ...canvasInk(cc, paneBox, null) });
	if (shown(o.wetCanvas) && (o.pinchComposite || !ccShown)) src.push({ name: "wet", ...canvasInk(o.wetCanvas, paneBox, null) });
	const h = o.heldRaster, clipEl = o.heldRasterClip;
	let held = null;
	if (h && clipEl && clipEl.isConnected) {
		const cr = clipEl.getBoundingClientRect();
		const box = { left: Math.max(pr.left, cr.left), right: Math.min(pr.right, cr.right), top: Math.max(pr.top, cr.top), bottom: Math.min(pr.bottom, cr.bottom) };
		const ring = !!(h.inner && h.inner.style.clipPath);
		const kind = h.src && h.src.pen === o.extentRaster?.pen ? "extent" : h.src && h.src.pen === o.standIn?.pen ? "standIn" : h.src && h.src.pen === o.overview?.pen ? "overview" : "other";
		const canvases = Array.from(clipEl.querySelectorAll("canvas"));
		held = { kind, ring, canvases: canvases.length, transform: h.inner ? h.inner.style.transform : null };
		canvases.forEach((c, i) => { if (shown(c)) src.push({ name: "held-" + kind + (i ? "-" + i : ""), ...canvasInk(c, box, ring && ccr ? { left: ccr.left, right: ccr.right, top: ccr.top, bottom: ccr.bottom } : null) }); });
	}
	const text = COLOURS.map((c, i) => {
		const line = rig.lines[i];
		if (!line) return null;
		const el = lineEl(line);
		if (!el) return null;
		const t = textBox(el);
		return { left: r2(t.left), top: r2(t.top), cy: r2(t.cy), h: r2(t.bottom - t.top), inside: t.top >= pr.top && t.bottom <= pr.bottom };
	});
	return { stage, at, k: o.pinchScaleNow, preview: !!o.pinchPreview, pending: !!o.pinchPending, composite: !!o.pinchComposite, committedShown: ccShown, held,
		scrollTop: r2(sd.scrollTop), scrollLeft: r2(sd.scrollLeft), scrollHeight: r2(sd.scrollHeight), panX: r2(o.panX()), panY: r2(o.panY()), pane: paneBox, text, src, readMs: r2(performance.now() - at) };
}
/** The settle measure's geometry rows (InkOverlayZoomApi geometry(): pan x, pan y, scrollLeft, scrollTop, scrollWidth, scrollHeight, contentHeight, viewport from, to). */
const geo = [];
let geoSeq = 0;
function geometryNow() {
	const o = rig.overlay, v = rig.view, sd = v.scrollDOM;
	return [o.panX(), o.panY(), sd.scrollLeft, sd.scrollTop, sd.scrollWidth, sd.scrollHeight, v.contentHeight, v.viewport.from, v.viewport.to];
}
/** Each measure the overlay asks for: what its read returned (the settle's "before" row) and the same values right after its write. */
function wrapMeasures(view, overlay) {
	const orig = view.requestMeasure.bind(view);
	view.requestMeasure = req => {
		if (!req || req.key !== overlay) return orig(req);
		const id = ++geoSeq, leg = phase, hold = overlay.panAnchorHold || null;
		return orig({ key: req.key,
			read: v => { const r = req.read(v); geo.push({ id, leg, step: "read", at: performance.now(), before: r, attempts: hold ? hold.attempts : null }); return r; },
			write: (m, v) => { req.write(m, v); geo.push({ id, leg, step: "write", at: performance.now(), after: geometryNow(), attempts: hold ? hold.attempts : null, outcome: hold ? hold.outcome : null, ready: hold ? !!hold.ready : null }); } });
	};
}
function hashStored() {
	const s = JSON.stringify(inlineInk.strokes(rig.path));
	let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
	return { n: inlineInk.strokes(rig.path).length, bytes: s.length, fnv: h.toString(16) };
}
/** One read: zoom, scroll, the stored strokes' hash, and each coloured stroke's ink against its line's text box. */
function read(tag) {
	const { view, overlay, pane } = rig, sd = view.scrollDOM, pr = pane.getBoundingClientRect(), ir = inkRead();
	const strokes = COLOURS.map((c, i) => {
		const line = rig.lines[i];
		if (!line) return { id: c.id, line: null };
		const el = lineEl(line), t = el ? textBox(el) : null, ink = ir.ink ? ir.ink[i] : { n: 0 };
		return { id: c.id, line, lineRendered: !!el, text: t ? { left: r2(t.left), cy: r2(t.cy), top: r2(t.top), bottom: r2(t.bottom), h: r2(t.bottom - t.top) } : null,
			lineInside: !!t && t.top >= pr.top && t.bottom <= pr.bottom, ink: ink.n ? { n: ink.n, cx: r2(ink.cx), cy: r2(ink.cy), left: r2(ink.left), right: r2(ink.right), top: r2(ink.top), bottom: r2(ink.bottom), clipped: ink.clipped } : { n: 0 } };
	});
	return { tag, k: overlay.pinchScaleNow, scrollTop: r2(sd.scrollTop), scrollLeft: r2(sd.scrollLeft), scrollHeight: sd.scrollHeight, clientHeight: sd.clientHeight, scrollWidth: sd.scrollWidth, clientWidth: sd.clientWidth,
		pane: { left: pr.left, top: pr.top, right: pr.right, bottom: pr.bottom }, canvas: ir.canvas ?? null, inkError: ir.error ?? null, stored: hashStored(), strokes, writes: writes.splice(0) };
}
/** Frames until zoom, scroll, preview, pending commit and bounce hold still for need frames in a row; no timers. */
async function waitRest(need = 30, max = 900, each = null) {
	const o = rig.overlay, sd = rig.view.scrollDOM;
	let last = "", same = 0, f = 0;
	for (; f < max && same < need; f++) {
		// With a per-frame reader, wait past the frame's callbacks (rendered) and read there.
		if (each) { await rendered(); each(); } else await frame();
		const bounce = o.overscrollBounceReadout ? !!o.overscrollBounceReadout().active : false, busy = !!o.pinchPreview || !!o.pinchPending || bounce;
		const sig = [o.pinchScaleNow, busy, r2(sd.scrollTop), r2(sd.scrollLeft), sd.scrollHeight, sd.scrollWidth].join(",");
		if (sig === last && !busy) same++; else { same = 0; last = sig; }
	}
	return { rested: same >= need, frames: f };
}
async function scrollLineTo(n, y) {
	const sd = rig.view.scrollDOM;
	sd.scrollTop = Math.max(0, rig.view.lineBlockAt(rig.view.state.doc.line(n).from).top - PANE_H / 2); await settle(6);
	for (let i = 0; i < 4; i++) { const el = lineEl(n); if (!el) { await settle(4); continue; } sd.scrollTop += textBox(el).cy - y; await settle(6); }
}
/** One pen stroke along line n; colour i, or grey when i < 0. Returns where it starts. */
async function draw(n, i, x0off, len) {
	const el = lineEl(n); if (!el) throw new Error("line " + n + " is not drawn, cannot write on it");
	const t = textBox(el), pr = rig.pane.getBoundingClientRect();
	if (!(t.top >= pr.top + 4 && t.bottom <= pr.bottom - 4)) throw new Error("line " + n + " is not on the pane, cannot write on it");
	setInkColorHex("pen", i < 0 ? GREY : COLOURS[i].hex);
	const before = inlineInk.strokes(rig.path).length;
	const x = Math.max(t.left + x0off, pr.left + 120), y = t.cy;
	pen("pointerdown", x, y, 1); for (let s = 1; s <= 6; s++) pen("pointermove", x + len * s / 6, y, 1); pen("pointerup", x + len, y, 0);
	await settle(6);
	const after = inlineInk.strokes(rig.path).length;
	if (after !== before + 1) throw new Error("the stroke on line " + n + " did not commit: " + before + " -> " + after);
	rig.inked.add(n); if (i >= 0) rig.lines[i] = n;
	return { x: r2(x), y: r2(y) };
}

window.inkTeleport = {
	async mount() {
		setPenInk(true); setScrollExpansionEnabled(true);
		setInlineTool("pen"); setInkSizeMult("pen", 4);
		const path = "ink-teleport.md";
		const doc = Array.from({ length: LINES }, (_, i) => { const n = i + 1, s = SLINES.indexOf(n); return (s >= 0 ? "S" + (s + 1) + " " : "") + "line " + n + " alpha beta gamma delta"; }).join("\\n");
		const pane = document.body.appendChild(document.createElement("div"));
		pane.className = "markdown-source-view mod-cm6 is-readable-line-width";
		pane.style.cssText = "position:absolute;left:" + PANE_LEFT + "px;top:" + PANE_TOP + "px;width:" + PANE_W + "px;height:" + PANE_H + "px;overflow:hidden";
		const view = new EditorView({ parent: pane, state: EditorState.create({ doc, extensions: [history(), EditorView.lineWrapping, lineNumbers(),
			editorInfoField.init(() => ({ app: { commands: { executeCommandById: () => false } }, file: { path }, editor: {} })), inkOverlayExtension(),
			EditorView.theme({ "&": { width: PANE_W + "px", height: PANE_H + "px" }, ".cm-scroller": { overflowY: "auto", overflowX: "hidden" }, ".cm-content": { fontSize: "12px" } })] }) });
		installSizer(view);
		nestGutters(view);
		view.requestMeasure(); await settle(12);
		const overlay = overlayForPath(path);
		if (!overlay) throw new Error("no overlay for " + path);
		rig = { pane, view, overlay, path, inked: new Set(), lines: new Array(COLOURS.length).fill(null), refs: new Array(COLOURS.length).fill(null) };
		wrapScrollWrites(view.scrollDOM);
		wrapMeasures(view, overlay);
		const written = [];
		for (let i = 0; i < SLINES.length; i++) {
			const n = SLINES[i];
			await scrollLineTo(n, PANE_TOP + PANE_H / 2);
			const at = await draw(n, i, 40, 100);
			for (const dn of [-4, -2, 2, 4]) { const m = n + dn; if (m >= 1 && m <= LINES && !SLINES.includes(m) && !rig.inked.has(m)) await draw(m, -1, 170, 80); }
			await waitRest(10, 120);
			const r = read("written-" + COLOURS[i].id);
			written.push({ id: COLOURS[i].id, line: n, at, read: r });
		}
		return { dpr: devicePixelRatio, viewport: [innerWidth, innerHeight], stored: hashStored(), written };
	},
	/** Put line n's text at client y, at the current zoom. */
	async place(n, y) { await scrollLineTo(n, y); await waitRest(10, 120); return read("placed"); },
	/** S9: one stroke on the blank line nearest the pane's middle, at the current zoom. */
	async writeAtZoom() {
		const pr = rig.pane.getBoundingClientRect(), mid = (pr.top + pr.bottom) / 2;
		let pick = null;
		for (let n = 1; n <= LINES; n++) {
			if (rig.inked.has(n)) continue;
			const el = lineEl(n); if (!el) continue;
			const t = textBox(el); if (!(t.top >= pr.top + 60 && t.bottom <= pr.bottom - 60)) continue;
			if (!pick || Math.abs(t.cy - mid) < Math.abs(pick.cy - mid)) pick = { n, cy: t.cy };
		}
		if (!pick) throw new Error("no blank line on the pane to write S9 on");
		const at = await draw(pick.n, COLOURS.length - 1, 40, 300);
		await waitRest(10, 120);
		return { line: pick.n, at, read: read("written-S9") };
	},
	/** The router's two-finger pinch, fingers one above the other about (cx, cy), from spread0 to spread0 times to / now; then wait for rest. push: the test moves scrollTop by dy before move step at. */
	async pinch(to, cx, cy, spread0, steps, tag, frames, push) {
		const o = rig.overlay, router = o.router, from = o.pinchScaleNow, spread1 = spread0 * to / from;
		const touch = s => { router.touchPos.set(911, { x: cx, y: cy - s / 2 }); router.touchPos.set(912, { x: cx, y: cy + s / 2 }); };
		const ev = type => new PointerEvent(type, { pointerId: 912, pointerType: "touch" });
		// With frames: one read after every painted frame's callbacks, from the frame before the first move to rest.
		const fr = frames ? [] : null, cap = stage => { if (fr) fr.push(frameRead(stage)); };
		geo.length = 0;
		cap("before");
		phase = tag + "-move";
		touch(spread0); router.beginPinch(ev("pointerdown"));
		let previewSeen = false;
		for (let i = 1; i <= steps; i++) { if (push && i === push.at) rig.view.scrollDOM.scrollTop += push.dy; touch(spread0 + (spread1 - spread0) * i / steps); router.updatePinch(ev("pointermove")); await rendered(); previewSeen = previewSeen || !!o.pinchPreview; cap("move " + i); }
		const kLift = o.pinchScaleNow;
		phase = tag + "-lift";
		const liftAt = performance.now();
		router.endPinch(ev("pointerup"), { x: cx, y: cy }); router.touchPos.clear();
		const rest = await waitRest(30, 900, fr ? () => cap("settle") : null);
		phase = tag + "-rest";
		const first = read(tag);
		await settle(20);
		const again = read(tag + "-again");
		return { tag, from: r2(from), to, kLift, push: push || null, previewSeen, rest, spread0, spread1: r2(spread1), centre: [cx, cy], read: first, again, liftAt, frames: fr, geo: geo.splice(0) };
	},
};
`;

const THEME_CSS = readFileSync(fileURLToPath(new URL("./fixtures/minimal-9.0.2-theme.css", import.meta.url)), "utf8");
const css = rawCss.replace(/\r\n/g, "\n");
let browser: Browser;
let script = "";

beforeAll(async () => {
	const b = await build({ stdin: { contents: PAGE, resolveDir: fileURLToPath(new URL(".", import.meta.url)), loader: "ts", sourcefile: "inkTeleportPage.ts" },
		bundle: true, write: false, format: "iife", platform: "browser", alias: { obsidian: fileURLToPath(new URL("./iphoneObsidianStub.ts", import.meta.url)) } });
	script = b.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true, args: ["--force-device-scale-factor=2"] });
}, 180_000);
afterAll(async () => { await browser?.close(); });

/** Alan's pinches, from the report's rows: target zoom, finger centre at engage (client px), starting spread. */
const START = { to: 6.596, centre: [487, 543] as const, spread: 100 };
const ALAN: { tag: string; to: number; centre: readonly [number, number]; spread: number }[] = [
	{ tag: "out-312", to: 3.122, centre: [487, 543], spread: 386 },
	{ tag: "out-90", to: 0.902, centre: [485.25, 594.5], spread: 274 },
	{ tag: "out-28", to: 0.278, centre: [465, 631.25], spread: 277 },
	{ tag: "out-10", to: 0.102, centre: [404, 585.75], spread: 228 },
	{ tag: "in-28", to: 0.28, centre: [330.75, 501.5], spread: 155 },
	{ tag: "in-86", to: 0.865, centre: [443.5, 623.75], spread: 139 },
	{ tag: "in-242", to: 2.42, centre: [486.5, 648], spread: 163 },
];
const DRY = process.env.HW_IT_DRY === "1";
const rd = (v: number) => Math.round(v * 100) / 100;

type Ref = { k: number; dx: number; dy: number; hw: number; hh: number };
/** A stroke's offset from its line's text (left edge, middle), per unit of zoom, and its half box, from the read right after it was written. */
function refOf(r: any, i: number): Ref | null {
	const s = r.strokes[i];
	if (!s?.text || !s.ink?.n) return null;
	return { k: r.k, dx: (s.ink.cx - s.text.left) / r.k, dy: (s.ink.cy - s.text.cy) / r.k, hw: (s.ink.right - s.ink.left) / 2 / r.k, hh: (s.ink.bottom - s.ink.top) / 2 / r.k };
}
/** Judge one read: per stroke, where its line puts it, whether that place is on the pane, and how far its ink is from it. */
function judge(r: any, refs: (Ref | null)[]) {
	return r.strokes.map((s: any, i: number) => {
		const ref = refs[i];
		if (!ref || !s.line) return { id: s.id, status: "no reference" };
		if (!s.lineRendered || !s.text) return { id: s.id, line: s.line, status: "line not drawn" };
		const ex = s.text.left + ref.dx * r.k, ey = s.text.cy + ref.dy * r.k, hw = ref.hw * r.k, hh = ref.hh * r.k;
		const placeOnPane = s.lineInside && ex - hw >= r.pane.left + 2 && ex + hw <= r.pane.right - 2 && ey - hh >= r.pane.top + 2 && ey + hh <= r.pane.bottom - 2;
		if (!placeOnPane) return { id: s.id, line: s.line, status: "place off the pane", want: [rd(ex), rd(ey)], ink: s.ink.n ? [s.ink.cx, s.ink.cy] : null };
		if (!s.ink.n) return { id: s.id, line: s.line, status: "ink missing", want: [rd(ex), rd(ey)] };
		const offX = rd(s.ink.cx - ex), offY = rd(s.ink.cy - ey), off = rd(Math.max(Math.abs(offX), Math.abs(offY)));
		const tol = restTolerance(r.k);
		return { id: s.id, line: s.line, status: off > tol ? "off its line" : "on its line", off, tol, offX, offY, want: [rd(ex), rd(ey)], ink: [s.ink.cx, s.ink.cy], clipped: s.ink.clipped };
	});
}
/** The rest limit: 1 px; above 100%, 1 px + 0.25 px x zoom, the 100% reference read's own error carried up by the zoom. */
const restTolerance = (k: number) => rd(k > 1 ? 1 + 0.25 * k : 1);

/** Legs whose every painted frame is read, from the frame before the first move to rest (out-28 and out-10, both trips). */
const FRAME_LEGS = new Set(["out-28", "out-10"]);
const IDS = ["S1", "S2", "S3", "S4", "S5", "S6", "S7", "S8", "S9"];
/** Per painted frame, per stroke, per shown ink layer: ink minus where its line puts it at the frame's zoom (numbers only, no limit). */
function frameGaps(p: any, refs: (Ref | null)[]) {
	const rows: any[] = [];
	(p.frames ?? []).forEach((f: any, fi: number) => {
		for (let i = 0; i < IDS.length; i++) {
			const ref = refs[i], t = f.text?.[i];
			if (!ref || !t) continue;
			const ex = t.left + ref.dx * f.k, ey = t.cy + ref.dy * f.k;
			for (const s of f.src ?? []) {
				const ink = s.ink?.[i];
				if (!ink) continue;
				const offX = rd(ink.cx - ex), offY = rd(ink.cy - ey);
				rows.push({ fi, stage: f.stage, ms: rd(f.at - p.liftAt), id: IDS[i], src: s.name, offX, offY, gap: rd(Math.max(Math.abs(offX), Math.abs(offY))), n: ink.n, edge: !!ink.edge, k: rd(f.k), textLeft: t.left, textTop: t.top });
			}
		}
	});
	return rows;
}
/** First frame after the lift where the text, or a layer's ink, moved more than 0.5 px from the frame before (same stroke, same layer). */
function firstMoves(p: any) {
	const fs: any[] = p.frames ?? [];
	let text: any = null;
	const ink: Record<string, any> = {};
	for (let fi = 1; fi < fs.length; fi++) {
		const f = fs[fi], g = fs[fi - 1];
		if (f.at < p.liftAt) continue;
		const ms = rd(f.at - p.liftAt);
		for (let i = 0; i < IDS.length; i++) {
			const a = f.text?.[i], b = g.text?.[i];
			if (!text && a && b) { const d = rd(Math.max(Math.abs(a.left - b.left), Math.abs(a.top - b.top))); if (d > 0.5) text = { fi, ms, id: IDS[i], by: d }; }
			for (const s of f.src ?? []) {
				if (ink[s.name]) continue;
				const prev = (g.src ?? []).find((x: any) => x.name === s.name), x1 = s.ink?.[i], x0 = prev?.ink?.[i];
				if (x1 && x0 && !x1.edge && !x0.edge) { const d = rd(Math.max(Math.abs(x1.cx - x0.cx), Math.abs(x1.cy - x0.cy))); if (d > 0.5) ink[s.name] = { fi, ms, id: IDS[i], by: d }; }
			}
		}
	}
	return { text, ink };
}
/** One leg's frame summary line and its settle geometry rows. */
function frameSummary(p: any, refs: (Ref | null)[]) {
	const rows = frameGaps(p, refs), ok = rows.filter(r => !r.edge && r.n >= 20), post = ok.filter(r => r.ms >= 0);
	const top = (xs: any[]) => xs.reduce((a, r) => (!a || r.gap > a.gap ? r : a), null);
	const mx = top(ok), mp = top(post), mv = firstMoves(p), fs: any[] = p.frames ?? [];
	const ms = fs.map(f => f.readMs).sort((a, b) => a - b), med = ms.length ? ms[Math.floor(ms.length / 2)] : null;
	const srcCount: Record<string, number> = {};
	for (const f of fs) for (const s of f.src ?? []) srcCount[s.name] = (srcCount[s.name] ?? 0) + 1;
	const at = (r: any) => r ? `${r.gap} px ${r.id} ${r.src} frame ${r.fi} (${r.stage}, ${r.ms} ms from lift, offX ${r.offX} offY ${r.offY}, k ${r.k})` : "none measured";
	const lines = [
		`FRAMES ${p.tag}: ${fs.length} frames, ${post.length ? new Set(post.map(r => r.fi)).size : 0} measured after lift; read ${med} ms median per frame; layers ${JSON.stringify(srcCount)}; held ${JSON.stringify([...new Set(fs.map(f => f.held ? f.held.kind + (f.held.ring ? "+ring" : "") : "none"))])}`,
		`  max gap ${at(mx)}`,
		`  max gap after lift ${at(mp)}`,
		`  after lift, first text move ${mv.text ? `frame ${mv.text.fi} (${mv.text.ms} ms) ${mv.text.id} by ${mv.text.by} px` : "none"}; first ink move ${Object.keys(mv.ink).length ? Object.entries(mv.ink).map(([n, v]: any) => `${n} frame ${v.fi} (${v.ms} ms) ${v.id} by ${v.by} px`).join("; ") : "none"}`,
	];
	const names = ["panX", "panY", "scrollLeft", "scrollTop", "scrollWidth", "scrollHeight", "contentHeight", "viewportFrom", "viewportTo"];
	const reads = new Map<number, any>();
	for (const g of p.geo ?? []) {
		if (g.step === "read") { reads.set(g.id, g); continue; }
		const r = reads.get(g.id), b = Array.isArray(r?.before) ? r.before : null;
		const diff = b && Array.isArray(g.after) ? names.filter((_, i) => b[i] !== g.after[i]).map(n => `${n} ${rd(b[names.indexOf(n)])}->${rd(g.after[names.indexOf(n)])}`) : null;
		const what = diff ? (diff.length ? "differs " + diff.join(", ") : "same") : "read " + JSON.stringify(r?.before ?? null);
		lines.push(`  GEO ${p.tag} measure ${g.id} (${g.leg}) attempts ${g.attempts} ready ${g.ready} outcome ${g.outcome}: ${what}`);
	}
	return { rows, lines };
}

const OUT: Record<string, any> = { dry: DRY };
afterAll(() => { if (process.env.HW_IT_OUT) writeFileSync(process.env.HW_IT_OUT, JSON.stringify(OUT, null, 1)); });

/** A fresh page with the note written and read; `leg` pinches and keeps what it read. */
async function openNote(cell: string) {
	const page = await browser.newPage({ viewport: { width: 1440, height: 912 }, deviceScaleFactor: 2, hasTouch: true });
	const errors: string[] = [];
	page.on("pageerror", e => errors.push(String(e.message).slice(0, 300)));
	await page.setContent('<!doctype html><body class="theme-dark" style="margin:0"></body>');
	await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS });
	await page.addStyleTag({ content: THEME_CSS });
	await page.addScriptTag({ content: script });
	const m = await page.evaluate(() => (window as any).inkTeleport.mount()) as any;
	expect(m.dpr, "premise: device pixel ratio 2, as his").toBe(2);
	expect(m.viewport, "premise: his window, 1440 by 912").toEqual([1440, 912]);
	const refs: (Ref | null)[] = Array(9).fill(null);
	m.written.forEach((w: any, i: number) => { refs[i] = refOf(w.read, i); });
	for (let i = 0; i < 8; i++) expect(refs[i], `premise: ${m.written[i].id} (line ${m.written[i].line}) is read right after it is written`).not.toBeNull();
	const legs: any[] = [];
	OUT[cell] = { mount: m, legs, errors };
	const leg = async (to: number, c: readonly [number, number], spread: number, tag: string, frames = false, push: { at: number; dy: number } | null = null) => {
		const p = await page.evaluate(([a, x, y, s, t, f, u]) => (window as any).inkTeleport.pinch(a, x, y, s, 20, t, f, u), [to, c[0], c[1], spread, tag, frames, push] as [number, number, number, number, string, boolean, { at: number; dy: number } | null]) as any;
		legs.push(p);
		return p;
	};
	const writeAtZoom = async () => {
		const s9 = await page.evaluate(() => (window as any).inkTeleport.writeAtZoom()) as any;
		refs[8] = refOf(s9.read, 8);
		expect(refs[8], "premise: S9 is read right after it is written at 659.6%").not.toBeNull();
	};
	const place = (n: number, y: number) => page.evaluate(([a, b]) => (window as any).inkTeleport.place(a, b), [n, y] as [number, number]);
	return { page, errors, refs, leg, writeAtZoom, place };
}

/** The measured rows: a stroke 20 px or more on the pane and not at a clip edge. */
const counted = (rows: any[]) => rows.filter(g => !g.edge && g.n >= 20);
const isHeld = (src: string) => src.startsWith("held");
/** The zoom from which every stroke is judged on the axis the leg does not scroll. */
const OTHER_ALL_FROM_K = 0.2;

/** The leg's frames against the bound, after its premise: the named scroll moved minMove layout px or more while held ink was shown. */
function expectOnLineEveryFrame(p: any, refs: (Ref | null)[], scroll: "scrollLeft" | "scrollTop", minMove = 2) {
	// eslint-disable-next-line no-console
	console.log(`HELD-SCROLL ${p.tag}\n` + frameSummary(p, refs).lines.join("\n"));
	const held = (p.frames ?? []).filter((f: any) => (f.src ?? []).some((s: any) => isHeld(s.name)));
	const seen = held.map((f: any) => f[scroll]);
	expect(seen.some((v: number) => Math.abs(v - seen[0]) >= minMove), `premise: ${p.tag}: ${scroll} moves ${minMove} px or more while held ink is shown (${seen.join(", ")})`).toBe(true);
	const rows = counted(frameGaps(p, refs));
	expect(rows.some(g => isHeld(g.src)), `premise: ${p.tag}: held ink is measured`).toBe(true);
	expect(rows.some(g => g.ms > 0), `premise: ${p.tag}: a frame after the lift is measured`).toBe(true);
	const own = scroll === "scrollLeft" ? "offX" : "offY", other = own === "offX" ? "offY" : "offX";
	const ownWay = own === "offX" ? "across" : "down", otherWay = own === "offX" ? "down" : "across";
	const worstOn = (xs: any[], key: string) => xs.reduce((a, g) => (Math.abs(g[key]) > Math.abs(a[key]) ? g : a), xs[0]);
	const where = (g: any) => `${g.id} ${g.src} frame ${g.fi}, ${g.ms} ms from the lift, off ${g.offX},${g.offY} at k ${g.k}`;
	const wOwn = worstOn(rows, own);
	expect.soft(rd(Math.abs(wOwn[own])), `${p.tag}: every painted frame's ink is within 1 px of its line ${ownWay}, the way the leg scrolls, every stroke (worst ${where(wOwn)})`).toBeLessThanOrEqual(1);
	// The other way: every stroke at zoom OTHER_ALL_FROM_K or more; under it, each frame's topmost measured stroke per layer, the rest logged.
	const top = new Map<string, any>();
	for (const g of rows) { const key = `${g.fi} ${g.src}`, t = top.get(key); if (!t || g.textTop < t.textTop) top.set(key, g); }
	const judged = rows.filter(g => p.frames[g.fi].k >= OTHER_ALL_FROM_K || top.get(`${g.fi} ${g.src}`) === g);
	const logged = rows.filter(g => !judged.includes(g));
	const wOther = worstOn(judged, other);
	// eslint-disable-next-line no-console
	console.log(`OTHER-WAY ${p.tag} (${otherWay}): judged ${judged.length} rows, worst ${where(wOther)}; logged ${logged.length} rows, worst ${logged.length ? where(worstOn(logged, other)) : "none"}`);
	expect.soft(rd(Math.abs(wOther[other])), `${p.tag}: every painted frame's ink is within 1 px of its line ${otherWay}, every stroke at k ${OTHER_ALL_FROM_K} or more, the topmost measured stroke under it (worst ${where(wOther)})`).toBeLessThanOrEqual(1);
	for (const id of IDS) {
		const mine = rows.filter(g => g.id === id);
		const last = mine.filter(g => g.ms <= 0).at(-1), first = mine.find(g => g.ms > 0);
		if (!last || !first) continue;
		const jump = rd(Math.max(Math.abs(first.offX - last.offX), Math.abs(first.offY - last.offY)));
		expect.soft(jump, `${p.tag}: ${id} moves at most 1 px against its line at the lift (frame ${last.fi} ${last.src} to frame ${first.fi} ${first.src})`).toBeLessThanOrEqual(1);
	}
	const rest = judge(p.again, refs).filter((j: any) => j.status === "off its line");
	expect.soft(rest.map((j: any) => `${j.id} ${j.off}px`), `${p.tag}: every measured stroke is on its line at rest`).toEqual([]);
}

it.runIf(DRY)("dry: the note is written, the readers see every frame of one pinch, which comes to rest", async () => {
	const n = await openNote("dry");
	try {
		const p = await n.leg(2, START.centre, 150, "dry-200", true);
		expect(p.rest.rested, "dry: the pinch comes to rest").toBe(true);
		expect(p.frames.length, "dry: frames were read from before the move to rest").toBeGreaterThan(21);
		expect(counted(frameGaps(p, n.refs)).length, "dry: the frame reader measured ink against its line").toBeGreaterThan(0);
		expect(n.errors, "no page errors").toEqual([]);
	} finally { await n.page.close(); }
}, 600_000);

it.skipIf(DRY)("the zoom out to 28% moves the scroll left: held ink stays on its line on every painted frame and at the lift", async () => {
	const n = await openNote("out-28");
	try {
		await n.place(100, START.centre[1]);
		await n.leg(START.to, START.centre, START.spread, "p1-start-660");
		await n.writeAtZoom();
		for (const st of ALAN.slice(0, 2)) await n.leg(st.to, st.centre, st.spread, `p1-${st.tag}`);
		const p = await n.leg(ALAN[2]!.to, ALAN[2]!.centre, ALAN[2]!.spread, "p1-out-28", true);
		expectOnLineEveryFrame(p, n.refs, "scrollLeft");
		expect.soft(n.errors, "no page errors").toEqual([]);
	} finally { await n.page.close(); }
}, 600_000);

it.skipIf(DRY)("the zoom out to 10% on the second trip moves the scroll right: held ink stays on its line on every painted frame and at the lift", async () => {
	const n = await openNote("out-10");
	try {
		await n.place(100, START.centre[1]);
		await n.leg(START.to, START.centre, START.spread, "p1-start-660");
		await n.writeAtZoom();
		for (const st of ALAN) await n.leg(st.to, st.centre, st.spread, `p1-${st.tag}`);
		await n.leg(START.to, START.centre, START.spread, "p2-start-660");
		for (const st of ALAN.slice(0, 3)) await n.leg(st.to, st.centre, st.spread, `p2-${st.tag}`);
		const p = await n.leg(ALAN[3]!.to, ALAN[3]!.centre, ALAN[3]!.spread, "p2-out-10", true);
		expectOnLineEveryFrame(p, n.refs, "scrollLeft");
		expect.soft(n.errors, "no page errors").toEqual([]);
	} finally { await n.page.close(); }
}, 600_000);

it.skipIf(DRY)("a zoom out from 90% to 50% low in the note, the test moving the scroll up 40 px mid-pinch: held ink stays on its line on every painted frame and at the lift", async () => {
	const n = await openNote("up-50");
	try {
		// A held picture goes up only on a pinch that starts below 100%: his zoom out to 90% first.
		await n.leg(ALAN[1]!.to, ALAN[1]!.centre, ALAN[1]!.spread, "up-start-90");
		await n.place(280, 300);
		// The browser moves scrollTop about 3 px on its own during this hold: the test writes 40 px up before move step 10 (forced).
		const p = await n.leg(0.5, [487, 300], 277, "up-50", true, { at: 10, dy: -40 });
		const sh = (p.frames ?? []).map((f: any) => f.scrollHeight);
		// eslint-disable-next-line no-console
		console.log(`SCROLL-HEIGHT up-50 (logged, not judged): first ${sh[0]}, first after lift ${sh[21]}, last ${sh.at(-1)}; values ${[...new Set(sh)].join(", ")}`);
		expectOnLineEveryFrame(p, n.refs, "scrollTop", 20);
		expect.soft(n.errors, "no page errors").toEqual([]);
	} finally { await n.page.close(); }
}, 600_000);
