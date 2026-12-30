import { beforeAll, afterAll, it, expect } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { readFileSync, writeFileSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright";
import rawCss from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";
import { frameClock } from "./frameClock";

declare const process: { env: Record<string, string | undefined> };

const PAGE = `
import { EditorState, StateField, RangeSetBuilder, Compartment } from "@codemirror/state";
import { EditorView, Decoration, WidgetType, lineNumbers } from "@codemirror/view";
import { history } from "@codemirror/commands";
import { inlineInk, inkOverlayExtension, overlayForPath, setScrollExpansionEnabled, setInlineTool, setInkSizeMult } from "../../src/inline/InkOverlay";
import * as overlayApi from "../../src/inline/InkOverlay";
import { setInkColorHex } from "../../src/ink/InkColor";
import { setPenInk } from "../../src/inline/PenInk";
import { installObsidianDom } from "./obsidianDom";
import { editorInfoField, setBrowserEditorInfo } from "./iphoneObsidianStub";
import { parsePage, serializePage } from "../../src/model/PageData";

installObsidianDom();
const ids = new Map(), sidecars = new Map();
const save = (id, page) => { sidecars.set(id, serializePage(page)); };
inlineInk.attachHost({ readPageId: p => ids.get(p) ?? null, claimId: async (p, id) => { ids.set(p, id); return { pageId: id }; },
	loadSidecar: async id => (sidecars.has(id) ? parsePage(sidecars.get(id), id) : null), scheduleSidecar: save, scheduleSidecarNow: async (id, p) => save(id, p), notify: () => {} });

const frame = () => new Promise(r => requestAnimationFrame(() => r()));
const rendered = () => new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));
const settle = async (n = 8) => { for (let i = 0; i < n; i++) await frame(); };
const PANE_W = 641, PANE_H = 900, HOST_LEFT = 200;
let rig = null;
const frames = [];
const plantHits = { reserve: 0, travel: 0, sticky: 0, switch: 0, tabkeep: 0, tabask: 0 };
const lineNumbersSlot = new Compartment();

class Pic extends WidgetType {
	constructor(src) { super(); this.src = src; }
	eq(o) { return o.src === this.src; }
	toDOM() {
		const d = document.createElement("div"); d.className = "internal-embed media-embed image-embed is-loaded";
		const img = document.createElement("img"); img.src = this.src; img.style.display = "block"; d.appendChild(img); return d;
	}
}
function picField(srcs) {
	const deco = doc => { const b = new RangeSetBuilder(); for (let i = 1; i <= doc.lines; i++) { const l = doc.line(i), m = /^!\\[\\[pic-(\\d)\\.png\\]\\]$/.exec(l.text); if (m) b.add(l.from, l.to, Decoration.replace({ widget: new Pic(srcs[Number(m[1])]) })); } return b.finish(); };
	return StateField.define({ create: s => deco(s.doc), update: (v, tr) => (tr.docChanged ? deco(tr.state.doc) : v), provide: f => EditorView.decorations.from(f) });
}
class NestedCell extends WidgetType {
	constructor(kind) { super(); this.kind = kind; }
	eq(o) { return o.kind === this.kind; }
	toDOM() {
		const d = document.createElement("div"); d.className = "cm-embed-block";
		const inner = d.appendChild(document.createElement("div")); inner.className = this.kind; inner.style.marginLeft = "40px"; inner.textContent = "cell";
		return d;
	}
}
const nestedField = kind => StateField.define({ create: () => Decoration.set([Decoration.widget({ widget: new NestedCell(kind), block: true, side: -1 }).range(0)]), update: v => v, provide: f => EditorView.decorations.from(f) });
async function picture(w, h, shade) {
	const c = document.createElement("canvas"); c.width = w; c.height = h; const g = c.getContext("2d"); g.fillStyle = shade; g.fillRect(0, 0, w, h);
	const src = c.toDataURL("image/png"), img = new Image(); img.src = src; await img.decode(); return src;
}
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
	view.scrollDOM.insertBefore = (node, before) => node === gutters || node?.classList?.contains("cm-gutters") ? container.insertBefore(node, before?.parentNode === container ? before : view.contentDOM) : insert(node, before);
	container.insertBefore(gutters, view.contentDOM);
}
const lines = () => [...rig.view.contentDOM.querySelectorAll(".cm-line")];
const inkLine = () => { const all = lines(); return all[all.length - 1]; };
const textBox = el => { const range = document.createRange(); range.selectNodeContents(el); const r = range.getBoundingClientRect(); return { top: r.top, cy: (r.top + r.bottom) / 2, left: r.left, right: r.right }; };
const MAGENTA = (d, i) => d[i + 3] > 200 && d[i] > 200 && d[i + 1] < 60 && d[i + 2] > 200;
function backingInk() {
	const cc = rig.overlay.committedCanvas; if (!cc) return null; const w = cc.width, h = cc.height;
	if (!(w > 0 && h > 0)) return null;
	const d = cc.getContext("2d").getImageData(0, 0, w, h).data;
	let minY = Infinity, minX = Infinity, maxX = -1, maxY = -1, n = 0;
	for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = (y * w + x) * 4; if (MAGENTA(d, i)) { n++; if (y < minY) minY = y; if (y > maxY) maxY = y; if (x < minX) minX = x; if (x > maxX) maxX = x; } }
	if (!n) return { n };
	const r = cc.getBoundingClientRect();
	return { n, top: r.top + minY * r.height / h, bottom: r.top + (maxY + 1) * r.height / h, left: r.left + minX * r.width / w, right: r.left + (maxX + 1) * r.width / w, cutLeft: minX === 0, cutRight: maxX === w - 1 };
}
const r2 = v => Math.round(v * 100) / 100;
const cssSweep = () => { const f = overlayApi["column" + "CssChangeAll"]; if (typeof f !== "function") return false; f(); return true; };
const dropTheme = () => { document.querySelectorAll("style[data-theme]").forEach(e => e.remove()); };
const box = r => ({ left: r2(r.left), right: r2(r.right), top: r2(r.top), bottom: r2(r.bottom), w: r2(r.width), h: r2(r.height) });
function sample(phase, ink = false) {
	const { view, overlay, pane } = rig, line = inkLine(), lr = line.getBoundingClientRect(), t = textBox(line);
	const pr = pane.getBoundingClientRect(), sd = view.scrollDOM;
	const rows = lines().filter(l => !l.querySelector(".image-embed") && l.textContent.trim()).map(l => l.getBoundingClientRect()).filter(r => r.bottom > pr.top && r.top < pr.bottom);
	const lineLeft = rows.length ? Math.min(...rows.map(r => r.left)) : null;
	const g = view.dom.querySelector(".cm-gutters"), gr = g ? g.getBoundingClientRect() : null;
	const s = { phase, k: overlay.pinchScaleNow, preview: !!overlay.pinchPreview, heldSizer: pane.classList.contains("handwriting-note-column-held-sizer"), scrollLeft: r2(sd.scrollLeft),
		gutterPosition: g ? getComputedStyle(g).position : null, gutter: gr ? box(gr) : null, rows: rows.length,
		lineLeft: lineLeft === null ? null : r2(lineLeft), line: box(lr), wordText: { left: r2(t.left), right: r2(t.right), cy: r2(t.cy) },
		gap: gr && lineLeft !== null ? r2(lineLeft - gr.right) : null,
		reserve: overlay.columnGutterReserve ?? null, ownLines: overlay.viewportLayout ? !!overlay.viewportLayout.ownLines : null,
		autoLeft: view.dom.style.getPropertyValue("--handwriting-column-auto-left"), marginLeft: view.dom.style.getPropertyValue("--handwriting-column-margin-left"), lineMargin: getComputedStyle(line).marginLeft };
	if (ink) { const i = backingInk(); s.ink = i && i.n ? { n: i.n, left: r2(i.left), right: r2(i.right), top: r2(i.top), bottom: r2(i.bottom), cutLeft: i.cutLeft, cutRight: i.cutRight } : { n: i ? i.n : 0 }; s.pane = { left: r2(pr.left), right: r2(pr.right) }; }
	frames.push(s); return s;
}
function plant(kind) {
	const o = rig.overlay;
	if (kind === "reserve") {
		Object.defineProperty(o, "columnGutterReserve", { configurable: true, get() { plantHits.reserve++; return 0; }, set() {} });
	} else if (kind === "travel") {
		if (typeof o.writeGutterTravel !== "function") throw new Error("plant travel: no writeGutterTravel on the overlay");
		o.writeGutterTravel = function () { plantHits.travel++; };
		rig.view.dom.classList.remove("handwriting-gutter-travel");
	} else if (kind === "sticky") {
		const orig = o.writeGutterTravel;
		if (typeof orig !== "function") throw new Error("plant sticky: no writeGutterTravel on the overlay");
		o.writeGutterTravel = function (next, release) { plantHits.sticky++; return orig.call(this, next, release || Math.abs(next - 1) <= 1e-6); };
		o.writeGutterTravel(1);
	} else if (kind === "switch") {
		const orig = o.restoreViewportLayout;
		if (typeof orig !== "function") throw new Error("plant switch: no restoreViewportLayout on the overlay");
		o.restoreViewportLayout = function (...a) { plantHits.switch++; const r = orig.apply(this, a); this.writeGutterTravel(1, true); return r; };
	} else if (kind === "tabkeep") {
		const orig = o.applyColumnHold;
		o.applyColumnHold = function (...a) { const r = orig.apply(this, a); if (this.columnChromeUnread && this.columnCentredChrome === undefined) { plantHits.tabkeep++; this.columnCentredChrome = null; } return r; };
	} else if (kind === "tabask") {
		const orig = o.handleResize;
		o.handleResize = function (...a) { if (this.columnChromeUnread && rig.view.scrollDOM.clientWidth > 0) { plantHits.tabask++; this.columnChromeUnread = false; } return orig.apply(this, a); };
	}
}

window.l1 = {
	async mount(arm, plantKind, inkAt = 40, nested = "") {
		setPenInk(true); setScrollExpansionEnabled(true);
		setInlineTool("pen"); setInkColorHex("pen", "#ff00ff"); setInkSizeMult("pen", 4);
		const path = "gutter-attach-" + arm + ".md";
		const srcs = [await picture(1280, 400, "#406080"), await picture(1280, 400, "#608040")];
		const para = "Two pictures, then lines to write on. " + Array.from({ length: 6 }, (_, i) => "This sentence is " + (i + 1) + " of a paragraph long enough to wrap at every zoom.").join(" ");
		const doc = [para, "![[pic-0.png]]", "line 2 alpha beta gamma", "![[pic-1.png]]",
			...Array.from({ length: 8 }, (_, i) => "line " + (i + 4) + " alpha beta gamma delta")].join("\\n");
		const parent = arm === "minimal" ? document.body.appendChild(document.createElement("div")) : document.body;
		if (arm === "minimal") parent.className = "workspace-leaf-content";
		const pane = parent.appendChild(document.createElement("div"));
		pane.className = "markdown-source-view mod-cm6 is-readable-line-width";
		pane.style.cssText = "position:relative;margin-left:" + HOST_LEFT + "px;width:" + PANE_W + "px;height:" + PANE_H + "px;overflow:hidden";
		const view = new EditorView({ parent: pane, state: EditorState.create({ doc, extensions: [history(), EditorView.lineWrapping, lineNumbersSlot.of(lineNumbers()), picField(srcs), ...(nested ? [nestedField(nested)] : []),
			editorInfoField.init(() => ({ app: { commands: { executeCommandById: () => false } }, file: { path }, editor: {} })), inkOverlayExtension(),
			EditorView.theme({ "&": { width: PANE_W + "px", height: PANE_H + "px" }, ".cm-scroller": { overflowY: "auto", overflowX: "hidden" }, ".cm-content": { fontSize: "12px" } })] }) });
		const sizer = installSizer(view);
		nestGutters(view);
		for (let i = 0; i < 60 && [...view.contentDOM.querySelectorAll(".image-embed img")].some(i => !(i.complete && i.naturalWidth > 0)); i++) await frame();
		view.requestMeasure(); await settle(12);
		const overlay = overlayForPath(path);
		if (!overlay) throw new Error("no overlay for " + path);
		rig = { pane, view, overlay, sizer, path };
		const t = textBox(inkLine()), x = t.left + inkAt, y = t.cy;
		const pen = (type, px, py, buttons) => document.elementFromPoint(px, py)?.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: "pen", pointerId: 901, isPrimary: true, clientX: px, clientY: py, buttons, pressure: buttons ? 0.5 : 0 }));
		pen("pointerdown", x, y, 1); for (let i = 1; i <= 4; i++) pen("pointermove", x + 20 * i, y, 1); pen("pointerup", x + 80, y, 0);
		await settle(12);
		if (plantKind) { plant(plantKind); await settle(4); }
		return { strokes: inlineInk.strokes(path).length, natural: sample("natural", true), gutterInline: view.dom.querySelector(".cm-gutters")?.style.position ?? null };
	},
	word() {
		const pr = rig.pane.getBoundingClientRect(), i = backingInk(), t = textBox(inkLine());
		const p = i && i.n ? { x: (i.left + i.right) / 2, y: (i.top + i.bottom) / 2 } : { x: t.left + 80, y: t.cy };
		const on = p.x > pr.left + 20 && p.x < pr.right - 20 && p.y > pr.top + 20 && p.y < pr.bottom - 20;
		return on ? { ...p, on } : { x: (pr.left + pr.right) / 2, y: Math.min(pr.bottom - 40, Math.max(pr.top + 40, p.y)), on };
	},
	async pinch(to, steps, tag, themeAt = 0) {
		const { overlay } = rig, router = overlay.router, from = overlay.pinchScaleNow, w = this.word(), cx = w.x, cy = w.y;
		const spread0 = 200, spread1 = 200 * to / from;
		const touch = s => { router.touchPos.set(911, { x: cx - s / 2, y: cy }); router.touchPos.set(912, { x: cx + s / 2, y: cy }); };
		const ev = type => new PointerEvent(type, { pointerId: 912, pointerType: "touch" });
		touch(spread0); router.beginPinch(ev("pointerdown"));
		for (let i = 1; i <= steps; i++) { touch(spread0 + (spread1 - spread0) * i / steps); router.updatePinch(ev("pointermove")); if (i === themeAt) { dropTheme(); cssSweep(); } await rendered(); sample(tag + "-move-" + i); }
		router.endPinch(ev("pointerup"), { x: cx, y: cy }); router.touchPos.clear();
		for (let j = 1; j <= 16; j++) { await rendered(); sample(tag + "-lift-" + j); }
		for (let j = 1; j <= 90 && overlay.overscrollBounceReadout && overlay.overscrollBounceReadout().active; j++) { await rendered(); sample(tag + "-bounce-" + j); }
	},
	async rest(ms, phase) {
		await new Promise(r => setTimeout(r, ms));
		for (let i = 0; i < 90 && rig.overlay.overscrollBounceReadout && rig.overlay.overscrollBounceReadout().active; i++) await frame();
		await settle(4); return sample(phase, true);
	},
	async scrollTo(left) { rig.view.scrollDOM.scrollLeft = left; await settle(4); return sample("scroll-" + left, true); },
	async panRight(px) { rig.view.scrollDOM.scrollLeft += px / rig.overlay.pinchScaleNow; await settle(4); return sample("pan", true); },
	async rebuildGutter() {
		const { view } = rig, before = view.dom.querySelector(".cm-gutters");
		view.dispatch({ effects: lineNumbersSlot.reconfigure([]) }); await settle(2);
		view.dispatch({ effects: lineNumbersSlot.reconfigure(lineNumbers()) }); await settle(2);
		const g = view.scrollDOM.querySelector(":scope > .cm-gutters"); if (g) view.contentDOM.parentElement.insertBefore(g, view.contentDOM);
		await settle(4); const after = view.dom.querySelector(".cm-gutters");
		return { rebuilt: !!after && after !== before, inlineSticky: after ? after.style.position === "sticky" : null, ...sample("rebuilt", true) };
	},
	async switchNote() {
		const { view } = rig, before = rig.overlay, next = rig.path.replace(/\.md$/, "-b.md");
		view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: view.state.doc.toString() },
			effects: setBrowserEditorInfo.of({ app: { commands: { executeCommandById: () => false } }, file: { path: next }, editor: {} }) });
		await settle(12);
		rig.path = next;
		return { sameOverlay: overlayForPath(next) === before, path: before.filePath?.() ?? null, hostClass: view.dom.classList.contains("handwriting-gutter-travel"), ...sample("switched", true) };
	},
	async pinchPan(to, steps, dx, tag) {
		const { overlay } = rig, router = overlay.router, from = overlay.pinchScaleNow, w = this.word(), cx = w.x, cy = w.y;
		const spread0 = 200, spread1 = 200 * to / from;
		const touch = (s, x) => { router.touchPos.set(911, { x: x - s / 2, y: cy }); router.touchPos.set(912, { x: x + s / 2, y: cy }); };
		const ev = type => new PointerEvent(type, { pointerId: 912, pointerType: "touch" });
		touch(spread0, cx); router.beginPinch(ev("pointerdown"));
		for (let i = 1; i <= steps; i++) { touch(spread0 + (spread1 - spread0) * i / steps, cx + dx * i / steps); router.updatePinch(ev("pointermove")); await rendered(); sample(tag + "-move-" + i); }
		router.endPinch(ev("pointerup"), { x: cx + dx, y: cy }); router.touchPos.clear();
		for (let j = 1; j <= 16; j++) { await rendered(); sample(tag + "-lift-" + j); }
		for (let j = 1; j <= 90 && overlay.overscrollBounceReadout && overlay.overscrollBounceReadout().active; j++) { await rendered(); sample(tag + "-bounce-" + j); }
	},
	async drag(steps, dx, tag) {
		const { overlay } = rig, router = overlay.router, w = this.word(), cx = w.x, cy = w.y, sp = 314;
		const touch = (x, s) => { router.touchPos.set(911, { x: x - s / 2, y: cy }); router.touchPos.set(912, { x: x + s / 2, y: cy }); };
		const ev = type => new PointerEvent(type, { pointerId: 912, pointerType: "touch" });
		router.touchPos.set(911, { x: cx - 150, y: cy }); router.touchPos.set(912, { x: cx + 150, y: cy }); router.beginPinch(ev("pointerdown"));
		for (let i = 1; i <= steps; i++) { touch(cx + dx * i / steps, i === 1 ? sp : 300); router.updatePinch(ev("pointermove")); await rendered(); sample(tag + "-move-" + i); }
		router.endPinch(ev("pointerup"), { x: cx + dx, y: cy }); router.touchPos.clear();
		for (let j = 1; j <= 16; j++) { await rendered(); sample(tag + "-lift-" + j); }
		for (let j = 1; j <= 90 && overlay.overscrollBounceReadout && overlay.overscrollBounceReadout().active; j++) { await rendered(); sample(tag + "-bounce-" + j); }
	},
	async widen(w, keep) {
		const { pane, view, overlay } = rig;
		pane.style.width = w + "px"; view.dom.style.width = w + "px";
		if (!keep) { overlay.columnCentredChrome = null; overlay.applyColumnHold(); }
		view.requestMeasure(); await settle(8);
		const sd = view.scrollDOM, sr = sd.getBoundingClientRect(), ss = getComputedStyle(sd), gr = view.dom.querySelector(".cm-gutters").getBoundingClientRect(), zr = rig.sizer.getBoundingClientRect();
		return { heldSizer: pane.classList.contains("handwriting-note-column-held-sizer"), held: pane.classList.contains("handwriting-note-column-held"),
			sizerLeft: r2(zr.left - sr.left), sizerW: r2(zr.width), gutterReach: r2(gr.right - (sr.left + parseFloat(ss.borderLeftWidth) + parseFloat(ss.paddingLeft))), ...sample("widened", true) };
	},
	async panResize(px, dw) {
		const { pane, overlay } = rig, reads = [], own = Object.prototype.hasOwnProperty.call(overlay, "measureNaturalColumn"), orig = overlay.measureNaturalColumn;
		overlay.measureNaturalColumn = function (...a) { const r = orig.apply(this, a); reads.push({ reserve: r2(this.columnGutterReserve), panX: r2(this.panX()), heldSizer: pane.classList.contains("handwriting-note-column-held-sizer"), box: !!a[0] }); return r; };
		try {
			overlay.viewportPan.x = px; overlay.writeViewportPan(); await settle(2);
			pane.style.width = (parseFloat(pane.style.width) + dw) + "px"; await settle(8);
		} finally { if (own) overlay.measureNaturalColumn = orig; else delete overlay.measureNaturalColumn; }
		return { reads, k: overlay.pinchScaleNow, sizerTransform: overlay.panSizer()?.style.transform ?? null };
	},
	async canvas(on) {
		setScrollExpansionEnabled(on); await settle(8);
		return this.column("canvas-" + (on ? "on" : "off"));
	},
	column(tag) {
		const { pane, overlay } = rig;
		const sd = rig.view.scrollDOM, sr = sd.getBoundingClientRect(), zr = rig.sizer.getBoundingClientRect();
		return { canvasMode: overlay.canvasMode, owned: !!overlay.viewportLayout, heldSizer: pane.classList.contains("handwriting-note-column-held-sizer"), held: pane.classList.contains("handwriting-note-column-held"), capped: pane.classList.contains("handwriting-note-column-capped"),
			chrome: overlay.columnCentredChrome === undefined ? "undefined" : overlay.columnCentredChrome, sizerLeft: r2(zr.left - sr.left), sizerW: r2(zr.width), ...sample(tag, true) };
	},
	async cssChange(drop, tag) {
		if (drop) dropTheme();
		const swept = cssSweep(); await settle(8);
		return { swept, ...this.column(tag) };
	},
	async tab(front, tag) {
		rig.pane.parentElement.style.display = front ? "" : "none"; await settle(8);
		return { paneW: rig.view.scrollDOM.clientWidth, ...this.column(tag) };
	},
	async zoomTap(factor, tag) {
		const { overlay } = rig;
		const done = factor === 0 ? overlay.resetNoteZoom() : overlay.zoomNoteBy(factor);
		await new Promise(r => setTimeout(r, 400));
		for (let i = 0; i < 90 && overlay.overscrollBounceReadout && overlay.overscrollBounceReadout().active; i++) await frame();
		await settle(8);
		return { done, ...this.column(tag) };
	},
	async readable(on) { rig.pane.classList.toggle("is-readable-line-width", on); rig.view.requestMeasure(); await settle(8); return this.column("readable-" + (on ? "on" : "off")); },
	async scrollRight(left) {
		const sd = rig.view.scrollDOM;
		for (let i = 0; i < 40 && sd.scrollLeft < left - 0.5; i++) { sd.scrollLeft = Math.min(left, sd.scrollLeft + 300); await settle(4); }
		await settle(8); return { rangeX: r2(sd.scrollWidth - sd.clientWidth), ...this.column("scrolled-" + left) };
	},
	async canvasWatch(on, ms1, ms3, opts = {}) {
		const sd = rig.view.scrollDOM, seen = [], o = rig.overlay;
		const pre = { rangeX: r2(sd.scrollWidth - sd.clientWidth), repaintQueued: null, builder: null };
		let pen = null;
		if (opts.penFrames) {
			const all = lines(), t = textBox(all[all.length - 2]), x = t.left + 40, y = t.cy;
			pen = (type, px, buttons) => document.elementFromPoint(px, y)?.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: "pen", pointerId: 902, isPrimary: true, clientX: px, clientY: y, buttons, pressure: buttons ? 0.5 : 0 }));
			pen("pointerdown", x, 1); pen("pointermove", x + 20, 1); pen("pointermove", x + 40, 1);
			pen.x = x;
			pre.builder = o.builder !== null;
		}
		if (opts.repaintFirst) o.scheduleRepaint("other");
		pre.repaintQueued = !!o.repaintQueued;
		const t = performance.now();
		setScrollExpansionEnabled(on);
		for (let n = 1; performance.now() - t < ms1; n++) {
			await rendered();
			if (pen && n === opts.penFrames) { pen("pointermove", pen.x + 60, 1); pen("pointerup", pen.x + 60, 0); }
			const s = sample("watch");
			seen.push({ t: r2(performance.now() - t), left: s.lineLeft, scrollLeft: s.scrollLeft, rangeX: r2(sd.scrollWidth - sd.clientWidth), owned: !!o.viewportLayout, pen: pen ? o.builder !== null : null });
		}
		const at1 = this.column("watch-1s");
		while (performance.now() - t < ms3) await frame();
		await rendered();
		return { seen, at1, at3: this.column("watch-3s"), pre, strokes: inlineInk.strokes(rig.path).length };
	},
	frames: () => frames,
	plantHits: () => plantHits,
};
`;

const THEME_CSS = readFileSync(fileURLToPath(new URL("./fixtures/minimal-9.0.2-theme.css", import.meta.url)), "utf8");
const css = rawCss.replace(/\r\n/g, "\n");
const PLANT = process.env.HW_L1_PLANT ?? "";
const record: Record<string, unknown> = { plant: PLANT };
let browser: Browser;
let script = "";

beforeAll(async () => {
	const b = await build({ stdin: { contents: PAGE, resolveDir: fileURLToPath(new URL(".", import.meta.url)), loader: "ts", sourcefile: "gutterAttachPage.ts" },
		bundle: true, write: false, format: "iife", platform: "browser", alias: { obsidian: fileURLToPath(new URL("./androidObsidianStub.ts", import.meta.url)) } });
	script = b.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
}, 180_000);
afterAll(async () => {
	await browser?.close();
	if (process.env.HW_L1_OUT) writeFileSync(process.env.HW_L1_OUT, JSON.stringify(record, null, 1));
});

function inkOnLine(natural: any, rest: any, edge: "left" | "right"): number | null {
	if (!natural.ink?.n || !rest.ink?.n) return null;
	return Math.round(((rest.ink[edge] - rest.line.left) - (natural.ink[edge] - natural.line.left) * rest.k) * 100) / 100;
}
const inkEdges = (rest: any): ("left" | "right")[] => (rest.ink?.n ? [...(rest.ink.cutLeft ? [] : ["left" as const]), ...(rest.ink.cutRight ? [] : ["right" as const])] : []);
const STICKY_INK_AT = 380;

for (const arm of ["minimal", "sticky"] as const) {
	const plantHere = (arm === "minimal" && PLANT === "reserve") || (arm === "sticky" && PLANT === "travel") ? PLANT : "";
	it(`arm ${arm}: ${arm === "minimal" ? "absolute gutter (Minimal's rule), pinch to 2.698 then 5.981, scroll sideways 71 to 121" : "sticky gutter (CodeMirror's rule), pinch to 3, pan 300 px right"}: the line numbers stay at or left of every line's left edge on every frame, and the ink stays on its word`, async () => {
		const page = await browser.newPage({ viewport: { width: 1400, height: 1000 }, deviceScaleFactor: 2, hasTouch: true });
		const errors: string[] = [];
		page.on("pageerror", e => errors.push(String(e.message).slice(0, 200)));
		try {
			await page.setContent('<!doctype html><body class="theme-dark" style="margin:0"></body>');
			await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS + "\n.markdown-source-view img:not([width]) { max-width: 100%; }\n" });
			await page.addStyleTag({ content: THEME_CSS });
			await page.addScriptTag({ content: script });
			const m = await page.evaluate(([a, p, at]) => (window as any).l1.mount(a, p, at), [arm, plantHere, arm === "sticky" ? STICKY_INK_AT : 40] as const) as any;
			expect(m.strokes, "the stroke committed").toBe(1);
			const n = m.natural;
			const rests: any[] = [];
			if (arm === "minimal") {
				await page.evaluate(() => (window as any).l1.pinch(2.698, 30, "in1"));
				rests.push(await page.evaluate(() => (window as any).l1.rest(400, "rest-2.698")));
				await page.evaluate(() => (window as any).l1.pinch(5.981, 30, "in2"));
				rests.push(await page.evaluate(() => (window as any).l1.rest(400, "rest-5.981")));
				for (let left = 71; left <= 121; left += 10) rests.push(await page.evaluate(v => (window as any).l1.scrollTo(v), left));
			} else {
				await page.evaluate(() => (window as any).l1.pinch(3, 30, "in"));
				rests.push(await page.evaluate(() => (window as any).l1.rest(400, "rest-3")));
				rests.push(await page.evaluate(() => (window as any).l1.panRight(300)));
			}
			const frames = await page.evaluate(() => (window as any).l1.frames()) as any[];
			const hits = await page.evaluate(() => (window as any).l1.plantHits()) as any;
			const worst = frames.reduce((a, f) => (f.gap !== null && f.gap < a.gap ? f : a), { gap: Infinity, phase: null } as any);
			const inkErr = rests.flatMap(r => inkEdges(r).map(edge => ({ phase: r.phase, k: r.k, edge, err: inkOnLine(n, r, edge) })));
			const lifts = frames.flatMap((f, i) => (i > 0 && frames[i - 1].phase.includes("-move-") && f.phase.includes("-lift-") ? [{ phase: f.phase, line: Math.round((f.line.left - frames[i - 1].line.left) * 100) / 100, gutter: Math.round((f.gutter.right - frames[i - 1].gutter.right) * 100) / 100, word: Math.round((f.wordText.left - frames[i - 1].wordText.left) * 100) / 100 }] : []));
			record[arm] = { natural: n, rests, worst: { gap: worst.gap, phase: worst.phase }, inkErr, lifts, hits, frames };
			// eslint-disable-next-line no-console
			console.log("L1-" + arm + " " + JSON.stringify({ plant: plantHere, hits, gutterPosition: [n.gutterPosition, rests[rests.length - 1].gutterPosition], natural: { gap: n.gap, gutter: n.gutter, lineLeft: n.lineLeft, ink: n.ink, reserve: n.reserve, ownLines: n.ownLines, autoLeft: n.autoLeft, marginLeft: n.marginLeft, lineMargin: n.lineMargin },
				rests: rests.map(r => [r.phase, r.k, r.scrollLeft, r.gap, r.reserve, r.autoLeft, r.lineMargin]), worst: [worst.gap, worst.phase], inkErr, lifts, frames: frames.length }));
			expect(arm === "minimal" ? n.gutterPosition : m.gutterInline, "premise: the gutter rule under test").toBe(arm === "minimal" ? "absolute" : "sticky");
			expect(n.gap, "premise: at 100% the numbers sit left of the text").toBeGreaterThanOrEqual(0);
			if (plantHere) expect(hits[plantHere], `the ${plantHere} plant was reached`).toBeGreaterThan(0);
			if (arm === "minimal") {
				expect(rests[0].k, "premise: pinched to 2.698").toBeCloseTo(2.698, 2);
				expect(rests[1].k, "premise: pinched to 5.981").toBeCloseTo(5.981, 2);
				expect(rests.slice(2).map(r => r.scrollLeft), "premise: scrolled sideways 71 to 121").toEqual([71, 81, 91, 101, 111, 121]);
			} else {
				expect(rests[0].k, "premise: pinched to 3").toBeCloseTo(3, 2);
				expect(rests[0].scrollLeft, "premise: the lift left the page scrolled sideways").toBeGreaterThan(0);
				expect(Math.abs(rests[1].scrollLeft - rests[0].scrollLeft - 300 / rests[1].k), `premise: the pan moved the page 300 px (scrollLeft ${rests[0].scrollLeft} to ${rests[1].scrollLeft})`).toBeLessThanOrEqual(1);
			}
			expect(inkEdges(n), "premise: at 100% the canvas holds the whole stroke").toEqual(["left", "right"]);
			for (const r of rests) expect(inkEdges(r).length, `premise: at ${r.phase} an ink edge the canvas does not cut (canvas cuts left ${r.ink?.cutLeft}, right ${r.ink?.cutRight})`).toBeGreaterThan(0);
			if (arm === "sticky") for (const r of rests) {
				expect(inkEdges(r), `premise: at ${r.phase} the canvas holds the whole stroke`).toEqual(["left", "right"]);
				expect(r.ink.left >= r.pane.left && r.ink.right <= r.pane.right, `premise: at ${r.phase} the word is on the pane (ink ${r.ink.left} to ${r.ink.right}, pane ${r.pane.left} to ${r.pane.right})`).toBe(true);
			}
			expect.soft(worst.gap, `the line numbers never reach a line (worst gap ${worst.gap} px at ${worst.phase})`).toBeGreaterThanOrEqual(0);
			expect(lifts.length, "premise: every pinch has a lift").toBe(arm === "minimal" ? 2 : 1);
			for (const l of lifts) expect.soft(Math.max(Math.abs(l.line), Math.abs(l.gutter), Math.abs(l.word)), `nothing jumps at the lift ${l.phase}: line ${l.line}, gutter ${l.gutter}, word ${l.word} px`).toBeLessThanOrEqual(0.5);
			for (const e of inkErr) expect.soft(e.err === null ? Infinity : Math.abs(e.err), `the ink stays on its word at ${e.phase} (k ${e.k}, ${e.edge} edge): ${e.err} px`).toBeLessThanOrEqual(1.5);
			expect(errors).toEqual([]);
		} finally { await page.close(); }
	}, 240_000);
}

it("minimal, held column in a pane wider than the note: the gutter reserve under the capped sizer equals the reserve without the cap", async () => {
	const got: Record<string, any> = {};
	for (const keep of [true, false]) {
		const page = await browser.newPage({ viewport: { width: 1400, height: 1000 }, deviceScaleFactor: 2, hasTouch: true });
		const errors: string[] = [];
		page.on("pageerror", e => errors.push(String(e.message).slice(0, 200)));
		try {
			await page.setContent('<!doctype html><body class="theme-dark" style="margin:0"></body>');
			await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS + "\n.markdown-source-view img:not([width]) { max-width: 100%; }\n" });
			await page.addStyleTag({ content: THEME_CSS });
			await page.addScriptTag({ content: script });
			const m = await page.evaluate(() => (window as any).l1.mount("minimal", "", 40)) as any;
			expect(m.strokes, "the stroke committed").toBe(1);
			const wide = await page.evaluate(k => (window as any).l1.widen(1000, k), keep) as any;
			await page.evaluate(() => (window as any).l1.pinch(2, 20, "wide"));
			const rest = await page.evaluate(() => (window as any).l1.rest(400, "wide-rest-2")) as any;
			got[keep ? "capped" : "uncapped"] = { wide, rest };
			expect(errors).toEqual([]);
		} finally { await page.close(); }
	}
	const { capped, uncapped } = got;
	record.widenReserve = got;
	// eslint-disable-next-line no-console
	console.log("L1-widen " + JSON.stringify(Object.fromEntries(Object.entries(got).map(([k, v]) => [k, { heldSizer: v.wide.heldSizer, sizerLeft: v.wide.sizerLeft, sizerW: v.wide.sizerW, gutterReach: v.wide.gutterReach, k: v.rest.k, reserve: v.rest.reserve, ownLines: v.rest.ownLines }]))));
	expect(capped.wide.held && uncapped.wide.held, "premise: the column is held (canvas on) in both").toBe(true);
	expect(capped.wide.heldSizer, "premise: the sizer cap is on").toBe(true);
	expect(capped.wide.sizerLeft, "premise: the capped sizer is centred away from the pane's left").toBeGreaterThan(50);
	expect(uncapped.wide.heldSizer, "premise: the sizer cap is off").toBe(false);
	expect(Math.abs(uncapped.wide.sizerLeft), "premise: the uncapped sizer is at the pane's left").toBeLessThanOrEqual(1);
	expect(capped.rest.k, "premise: pinched to 2").toBeCloseTo(2, 2);
	expect(uncapped.rest.reserve, "premise: the numbers reach past the content's left without the cap").toBeGreaterThan(1);
	expect(capped.rest.ownLines, "the capped column takes the own-lines kind").toBe(true);
	expect(uncapped.rest.ownLines, "the uncapped column takes the own-lines kind").toBe(true);
	expect(Math.abs(capped.rest.reserve - uncapped.rest.reserve), `gutter reserve: capped ${capped.rest.reserve} against uncapped ${uncapped.rest.reserve}`).toBeLessThanOrEqual(1);
}, 240_000);

it("minimal, held column zoomed and panned: the gutter reserve read on a pane resize with a pan equals the read with no pan", async () => {
	const page = await browser.newPage({ viewport: { width: 1400, height: 1000 }, deviceScaleFactor: 2, hasTouch: true });
	const errors: string[] = [];
	page.on("pageerror", e => errors.push(String(e.message).slice(0, 200)));
	try {
		await page.setContent('<!doctype html><body class="theme-dark" style="margin:0"></body>');
		await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS + "\n.markdown-source-view img:not([width]) { max-width: 100%; }\n" });
		await page.addStyleTag({ content: THEME_CSS });
		await page.addScriptTag({ content: script });
		const m = await page.evaluate(() => (window as any).l1.mount("minimal", "", 40)) as any;
		expect(m.strokes, "the stroke committed").toBe(1);
		await page.evaluate(() => (window as any).l1.widen(1000, true));
		await page.evaluate(() => (window as any).l1.pinch(2, 20, "pan"));
		await page.evaluate(() => (window as any).l1.rest(400, "pan-rest-2"));
		const still = await page.evaluate(() => (window as any).l1.panResize(0, 20)) as any;
		const panned = await page.evaluate(() => (window as any).l1.panResize(40, 20)) as any;
		record.panReserve = { still, panned };
		// eslint-disable-next-line no-console
		console.log("L1-pan " + JSON.stringify({ still, panned }));
		const a = still.reads.find((r: any) => r.box), b = panned.reads.find((r: any) => r.box);
		expect(a, "premise: the resize with no pan read the column").toBeTruthy();
		expect(b, "premise: the resize with the pan read the column").toBeTruthy();
		expect(a.heldSizer && b.heldSizer, "premise: the sizer cap is on at both reads").toBe(true);
		expect(still.k, "premise: pinched to 2").toBeCloseTo(2, 2);
		expect(Math.abs(a.panX), "premise: no pan at the first read").toBeLessThanOrEqual(0.5);
		expect(Math.abs(b.panX), "premise: the second read is taken with the pan").toBeGreaterThanOrEqual(20);
		expect(a.reserve, "premise: the numbers reach past the content's left").toBeGreaterThan(1);
		expect(Math.abs(b.reserve - a.reserve), `gutter reserve: panned ${b.reserve} (pan ${b.panX}) against still ${a.reserve}`).toBeLessThanOrEqual(1);
		expect(errors).toEqual([]);
	} finally { await page.close(); }
}, 240_000);

it("minimal with the gutter in the flow, held column zoomed: the gutter reserve under the capped sizer is 0, with and without a pan", async () => {
	const page = await browser.newPage({ viewport: { width: 1400, height: 1000 }, deviceScaleFactor: 2, hasTouch: true });
	const errors: string[] = [];
	page.on("pageerror", e => errors.push(String(e.message).slice(0, 200)));
	try {
		await page.setContent('<!doctype html><body class="theme-dark" style="margin:0"></body>');
		await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS + "\n.markdown-source-view img:not([width]) { max-width: 100%; }\n" });
		await page.addStyleTag({ content: THEME_CSS });
		await page.addStyleTag({ content: "body .workspace-leaf-content:not(.canvas-node) .markdown-source-view.mod-cm6 .cm-gutters { position: relative !important; }\n" });
		await page.addScriptTag({ content: script });
		const m = await page.evaluate(() => (window as any).l1.mount("minimal", "", 40)) as any;
		expect(m.strokes, "the stroke committed").toBe(1);
		await page.evaluate(() => (window as any).l1.widen(1000, true));
		await page.evaluate(() => (window as any).l1.pinch(2, 20, "flow"));
		await page.evaluate(() => (window as any).l1.rest(400, "flow-rest-2"));
		const still = await page.evaluate(() => (window as any).l1.panResize(0, 20)) as any;
		const panned = await page.evaluate(() => (window as any).l1.panResize(40, 20)) as any;
		const gutter = await page.evaluate(() => {
			const g = document.querySelector<HTMLElement>(".cm-gutters"), c = document.querySelector<HTMLElement>(".cm-content");
			const gr = g?.getBoundingClientRect(), cr = c?.getBoundingClientRect();
			return { position: g ? getComputedStyle(g).position : null, width: gr?.width ?? 0, right: gr?.right ?? null, contentLeft: cr?.left ?? null };
		}) as any;
		record.flowReserve = { still, panned, gutter };
		// eslint-disable-next-line no-console
		console.log("L1-flow " + JSON.stringify({ still, panned, gutter }));
		const a = still.reads.find((r: any) => r.box), b = panned.reads.find((r: any) => r.box);
		expect(a, "premise: the resize with no pan read the column").toBeTruthy();
		expect(b, "premise: the resize with the pan read the column").toBeTruthy();
		expect(a.heldSizer && b.heldSizer, "premise: the sizer cap is on at both reads").toBe(true);
		expect(still.k, "premise: pinched to 2").toBeCloseTo(2, 2);
		expect(Math.abs(b.panX), "premise: the second read is taken with the pan").toBeGreaterThanOrEqual(20);
		expect(gutter.position, "premise: the gutter is in the flow").not.toBe("absolute");
		expect(gutter.width, "premise: the line numbers are shown").toBeGreaterThan(1);
		expect(Math.abs(gutter.right - gutter.contentLeft), "premise: the gutter ends where the content starts").toBeLessThanOrEqual(1);
		expect(Math.max(a.reserve, b.reserve), `gutter reserve in the flow: still ${a.reserve}, panned ${b.reserve}`).toBeLessThanOrEqual(1);
		expect(errors).toEqual([]);
	} finally { await page.close(); }
}, 240_000);

for (const arm of ["no gesture", "after a pinch to 2 and back"] as const) it(`minimal, held column's sizer capped, ${arm}: canvas off then on keeps the cap and the text where it was`, async () => {
	const page = await browser.newPage({ viewport: { width: 1400, height: 1000 }, deviceScaleFactor: 2, hasTouch: true });
	const errors: string[] = [];
	page.on("pageerror", e => errors.push(String(e.message).slice(0, 200)));
	try {
		await page.setContent('<!doctype html><body class="theme-dark" style="margin:0"></body>');
		await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS + "\n.markdown-source-view img:not([width]) { max-width: 100%; }\n" });
		await page.addStyleTag({ content: THEME_CSS });
		await page.addScriptTag({ content: script });
		const m = await page.evaluate(() => (window as any).l1.mount("minimal", "", 40)) as any;
		expect(m.strokes, "the stroke committed").toBe(1);
		const first = await page.evaluate(() => (window as any).l1.widen(1000, true)) as any;
		let back: any = null;
		if (arm !== "no gesture") {
			await page.evaluate(() => (window as any).l1.pinch(2, 20, "z-in"));
			await page.evaluate(() => (window as any).l1.rest(400, "z-rest-2"));
			await page.evaluate(() => (window as any).l1.pinch(1, 20, "z-out"));
			back = await page.evaluate(() => (window as any).l1.rest(400, "z-rest-1"));
		}
		const off = await page.evaluate(() => (window as any).l1.canvas(false)) as any;
		const on = await page.evaluate(() => (window as any).l1.canvas(true)) as any;
		const row = (r: any) => r && { canvasMode: r.canvasMode, owned: r.owned, heldSizer: r.heldSizer, held: r.held, capped: r.capped, chrome: r.chrome, k: r.k, scrollLeft: r.scrollLeft, sizerLeft: r.sizerLeft, sizerW: r.sizerW, lineLeft: r.lineLeft, gutter: r.gutter, gap: r.gap, ownLines: r.ownLines };
		// eslint-disable-next-line no-console
		console.log("canvas-toggle " + arm + " " + JSON.stringify({ first: { heldSizer: first.heldSizer, scrollLeft: first.scrollLeft, sizerLeft: first.sizerLeft, sizerW: first.sizerW, lineLeft: first.lineLeft, gutter: first.gutter, gap: first.gap }, back: back && { k: back.k, scrollLeft: back.scrollLeft, lineLeft: back.lineLeft, gap: back.gap, ownLines: back.ownLines }, off: row(off), on: row(on) }));
		expect(first.heldSizer, "premise: the sizer cap is on at the first rest").toBe(true);
		expect(first.sizerLeft, "premise: the capped sizer is centred away from the pane's left").toBeGreaterThan(50);
		if (arm !== "no gesture") expect(back.k, "premise: back at 100%").toBeCloseTo(1, 2);
		expect(off.canvasMode, "premise: the canvas went off").toBe(false);
		expect(on.canvasMode, "premise: the canvas came back on").toBe(true);
		expect.soft(on.heldSizer, "canvas on again: the sizer cap is on").toBe(true);
		expect.soft(Math.abs((on.lineLeft + on.scrollLeft) - (first.lineLeft + first.scrollLeft)), `canvas on again: first line ${on.lineLeft} (scroll ${on.scrollLeft}) against the first rest ${first.lineLeft} (scroll ${first.scrollLeft})`).toBeLessThanOrEqual(1);
		expect.soft(on.gap, `canvas on again: the numbers clear of the text, gap ${on.gap} (first rest ${first.gap})`).toBeGreaterThanOrEqual(0);
		expect(errors).toEqual([]);
	} finally { await page.close(); }
}, 240_000);

for (const arm of ["no gesture", "after a pinch to 2 and back"] as const) it(`minimal, held column's sizer capped, ${arm}: readable line length off while the canvas is off, canvas on leaves the sizer uncapped`, async () => {
	const page = await browser.newPage({ viewport: { width: 1400, height: 1000 }, deviceScaleFactor: 2, hasTouch: true });
	const errors: string[] = [];
	page.on("pageerror", e => errors.push(String(e.message).slice(0, 200)));
	try {
		await page.setContent('<!doctype html><body class="theme-dark" style="margin:0"></body>');
		await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS + "\n.markdown-source-view img:not([width]) { max-width: 100%; }\n" });
		await page.addStyleTag({ content: THEME_CSS });
		await page.addScriptTag({ content: script });
		const m = await page.evaluate(() => (window as any).l1.mount("minimal", "", 40)) as any;
		expect(m.strokes, "the stroke committed").toBe(1);
		const first = await page.evaluate(() => (window as any).l1.widen(1000, true)) as any;
		let back: any = null;
		if (arm !== "no gesture") {
			await page.evaluate(() => (window as any).l1.pinch(2, 20, "z-in"));
			await page.evaluate(() => (window as any).l1.rest(400, "z-rest-2"));
			await page.evaluate(() => (window as any).l1.pinch(1, 20, "z-out"));
			back = await page.evaluate(() => (window as any).l1.rest(400, "z-rest-1"));
		}
		const off = await page.evaluate(() => (window as any).l1.canvas(false)) as any;
		const readable = await page.evaluate(() => { const p = document.querySelector(".markdown-source-view"); p?.classList.remove("is-readable-line-width"); return !!p && !p.classList.contains("is-readable-line-width"); });
		const on = await page.evaluate(() => (window as any).l1.canvas(true)) as any;
		const row = (r: any) => r && { canvasMode: r.canvasMode, owned: r.owned, heldSizer: r.heldSizer, held: r.held, capped: r.capped, chrome: r.chrome, k: r.k, sizerLeft: r.sizerLeft, sizerW: r.sizerW };
		// eslint-disable-next-line no-console
		console.log("canvas-toggle-unreadable " + arm + " " + JSON.stringify({ first: { heldSizer: first.heldSizer, sizerLeft: first.sizerLeft, sizerW: first.sizerW }, back: back && { k: back.k }, off: row(off), on: row(on) }));
		expect(first.heldSizer, "premise: the sizer cap is on at the first rest").toBe(true);
		if (arm !== "no gesture") expect(back.k, "premise: back at 100%").toBeCloseTo(1, 2);
		expect(off.canvasMode, "premise: the canvas went off").toBe(false);
		expect(readable, "premise: readable line length is off").toBe(true);
		expect(on.canvasMode, "premise: the canvas came back on").toBe(true);
		expect.soft(on.heldSizer, `canvas on with readable line length off: no sizer cap (chrome ${on.chrome})`).toBe(false);
		expect(errors).toEqual([]);
	} finally { await page.close(); }
}, 240_000);

const addTheme = async (page: Page) => (await page.addStyleTag({ content: THEME_CSS })).evaluate(e => (e as HTMLElement).setAttribute("data-theme", "minimal"));
const l1 = (page: Page, f: string, ...a: unknown[]): Promise<any> => page.evaluate(({ f, a }) => (window as any).l1[f](...a), { f, a });
async function themedPage(minimal: boolean, byFrames = false): Promise<{ page: Page; errors: string[] }> {
	const page = await browser.newPage({ viewport: { width: 1400, height: 1000 }, deviceScaleFactor: 2, hasTouch: true });
	const errors: string[] = [];
	page.on("pageerror", e => errors.push(String(e.message).slice(0, 200)));
	await page.setContent('<!doctype html><body class="theme-dark" style="margin:0"></body>');
	await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS + "\n.markdown-source-view img:not([width]) { max-width: 100%; }\n" });
	if (minimal) await addTheme(page);
	if (byFrames) await page.evaluate(frameClock);
	await page.addScriptTag({ content: script });
	return { page, errors };
}

const THEME_ARMS = ["minimal to default, taken over, canvas on", "minimal to default, taken over, switched with the canvas off", "default to minimal, not taken over", "minimal, no theme change", "minimal to default during a pinch"] as const;
for (const arm of THEME_ARMS) it(`theme switch, ${arm}: the held column's sizer cap follows the theme on screen`, async () => {
	const fromMinimal = arm !== "default to minimal, not taken over";
	const takeover = arm.includes("taken over,");
	const withRef = arm.includes("taken over");
	const pages = [await themedPage(fromMinimal), ...(withRef ? [await themedPage(false)] : [])];
	try {
		const s = pages[0]!.page, r = pages[1]?.page ?? null;
		const steps = async (page: Page) => {
			const m = await l1(page, "mount", "minimal", "", 40);
			expect(m.strokes, "the stroke committed").toBe(1);
			await l1(page, "widen", 1000, true);
			if (!takeover) return;
			await l1(page, "pinch", 2, 20, "z-in"); await l1(page, "rest", 400, "z-rest-2");
			await l1(page, "pinch", 1, 20, "z-out"); await l1(page, "rest", 400, "z-rest-1");
		};
		await steps(s);
		const before = await l1(s, "column", "before");
		let after: any, ref: any = null, gesture: any[] = [];
		if (arm === "minimal to default, taken over, canvas on") after = await l1(s, "cssChange", true, "after");
		else if (arm === "minimal to default, taken over, switched with the canvas off") {
			await l1(s, "canvas", false); await l1(s, "cssChange", true, "switched"); after = await l1(s, "canvas", true);
		} else if (arm === "default to minimal, not taken over") { await addTheme(s); after = await l1(s, "cssChange", false, "after"); }
		else if (arm === "minimal, no theme change") after = await l1(s, "cssChange", false, "after");
		else {
			await l1(s, "pinch", 2, 20, "z-in", 10); await l1(s, "rest", 400, "z-rest-2");
			after = await l1(s, "column", "after");
			gesture = ((await l1(s, "frames")) as any[]).filter(f => /^z-in-(move-(1\d|20)|lift-\d+)$/.test(f.phase)).map(f => ({ phase: f.phase, heldSizer: f.heldSizer, preview: f.preview }));
		}
		if (r) {
			await steps(r);
			if (arm === "default to minimal, not taken over") { await addTheme(r); await l1(r, "canvas", false); ref = await l1(r, "canvas", true); }
			else if (arm.includes("canvas off")) { await l1(r, "canvas", false); ref = await l1(r, "canvas", true); } else ref = await l1(r, "column", "ref");
		}
		const row = (x: any) => x && { swept: x.swept, canvasMode: x.canvasMode, owned: x.owned, heldSizer: x.heldSizer, chrome: x.chrome, k: x.k, scrollLeft: x.scrollLeft, sizerLeft: x.sizerLeft, sizerW: x.sizerW, lineLeft: x.lineLeft, gap: x.gap };
		// eslint-disable-next-line no-console
		console.log("theme-switch " + arm + " " + JSON.stringify({ before: row(before), after: row(after), ref: row(ref), gesture }));
		expect(before.heldSizer, `premise: the sizer cap ${fromMinimal ? "on" : "off"} before the switch`).toBe(fromMinimal);
		expect(before.owned, `premise: the view ${takeover ? "taken over" : "not taken over"} before the switch`).toBe(takeover);
		const toMinimal = arm === "default to minimal, not taken over" || arm === "minimal, no theme change";
		expect.soft(after.heldSizer, `after the switch: the sizer cap ${toMinimal ? "on" : "off"} (chrome ${after.chrome})`).toBe(toMinimal);
		if (arm === "minimal to default, taken over, switched with the canvas off") {
			expect.soft(after.owned, "canvas off then on: the view is not taken over any more, as the reference page").toBe(false);
			expect.soft(after.chrome, "canvas off then on: the chrome read as a view not taken over, as the reference page").toBe(null);
		} else if (!toMinimal) expect.soft(after.chrome, "the default theme: the chrome stays unknown").toBe("undefined");
		const same = (a: any, b: any, what: string) => {
			expect.soft(Math.abs((a.sizerLeft + a.scrollLeft) - (b.sizerLeft + b.scrollLeft)), `${what}: sizer left ${a.sizerLeft} (scroll ${a.scrollLeft}) against ${b.sizerLeft} (scroll ${b.scrollLeft})`).toBeLessThanOrEqual(0.5);
			expect.soft(Math.abs(a.sizerW - b.sizerW), `${what}: sizer width ${a.sizerW} against ${b.sizerW}`).toBeLessThanOrEqual(0.5);
			expect.soft(Math.abs((a.lineLeft + a.scrollLeft) - (b.lineLeft + b.scrollLeft)), `${what}: first line ${a.lineLeft} (scroll ${a.scrollLeft}) against ${b.lineLeft} (scroll ${b.scrollLeft})`).toBeLessThanOrEqual(0.5);
		};
		if (ref) { expect(ref.k, "premise: the reference at 100%").toBeCloseTo(1, 2); expect(ref.heldSizer, "premise: the reference's cap").toBe(toMinimal); same(after, ref, "against the reference"); }
		if (arm === "minimal, no theme change") same(after, before, "against before the css-change");
		if (arm === "minimal to default during a pinch") {
			const moves = gesture.filter(f => f.phase.includes("-move-")), lifts = gesture.filter(f => f.phase.includes("-lift-"));
			expect(moves.length, "premise: moves 10 to 20 sampled").toBe(11);
			expect(moves.every(f => f.preview), "premise: every move a gesture frame").toBe(true);
			expect.soft(moves.filter(f => !f.heldSizer).map(f => f.phase), "no gesture frame takes the cap off").toEqual([]);
			expect.soft(lifts.filter(f => f.heldSizer).map(f => f.phase), "the cap is off from the lift").toEqual([]);
		}
		for (const p of pages) expect(p.errors).toEqual([]);
	} finally { for (const p of pages) await p.page.close(); }
}, 240_000);

const KEEP_ARMS = ["light/dark switch, zoomed to 2", "snippet toggle, zoomed to 2", "light/dark switch, zoomed to 2 and back to 100%"] as const;
for (const arm of KEEP_ARMS) it(`minimal, held column, ${arm}: the sizer cap stays on and the first line stays where it was`, async () => {
	const { page, errors } = await themedPage(true);
	try {
		const k = arm.includes("back to 100%") ? 1 : 2;
		const m = await l1(page, "mount", "minimal", "", 40);
		expect(m.strokes, "the stroke committed").toBe(1);
		await l1(page, "widen", 1000, true);
		await l1(page, "pinch", 2, 20, "k-in"); await l1(page, "rest", 400, "k-rest-2");
		if (k === 1) { await l1(page, "pinch", 1, 20, "k-out"); await l1(page, "rest", 400, "k-rest-1"); }
		const before = await l1(page, "column", "before");
		const got = await page.evaluate(async (kind) => {
			const w = window as any;
			let first: any = null;
			requestAnimationFrame(() => setTimeout(() => { first = w.l1.column("first-frame"); }, 0));
			if (kind === "snippet") { const s = document.createElement("style"); s.textContent = ".row9-snippet-unused { color: red; }"; document.head.appendChild(s); }
			else document.body.classList.replace("theme-dark", "theme-light");
			const after = await w.l1.cssChange(false, "after");
			return { first, after, light: document.body.classList.contains("theme-light") };
		}, arm.startsWith("snippet") ? "snippet" : "light");
		const { first, after } = got;
		const row = (x: any) => x && { owned: x.owned, heldSizer: x.heldSizer, chrome: x.chrome, k: x.k, scrollLeft: x.scrollLeft, sizerLeft: x.sizerLeft, sizerW: x.sizerW, lineLeft: x.lineLeft, line: x.line?.left };
		// eslint-disable-next-line no-console
		console.log("theme-keep " + arm + " " + JSON.stringify({ before: row(before), first: row(first), after: row(after), light: got.light }));
		expect(before.canvasMode, "premise: the canvas is on").toBe(true);
		expect(before.owned, "premise: the view taken over by the pinch").toBe(true);
		expect(before.k, `premise: at rest at ${k * 100}%`).toBeCloseTo(k, 2);
		expect(before.heldSizer, "premise: the sizer cap on before the switch").toBe(true);
		expect(typeof before.chrome, "premise: the chrome kept before the switch").toBe("number");
		expect(before.lineLeft, "premise: a text line on the pane").not.toBeNull();
		if (!arm.startsWith("snippet")) expect(got.light, "premise: the body took the light theme class").toBe(true);
		expect(after.swept, "premise: the css-change reached the overlay").toBe(true);
		expect(first, "premise: the first frame after the switch was read").not.toBeNull();
		for (const [what, x] of [["the first frame painted after the switch", first], ["at rest after the switch", after]] as const) {
			expect.soft(x.heldSizer, `${what}: the sizer cap on (chrome ${x.chrome})`).toBe(true);
			expect.soft(Math.abs(x.lineLeft - before.lineLeft), `${what}: the first line's left ${x.lineLeft} against ${before.lineLeft}`).toBeLessThanOrEqual(0.5);
			expect.soft(Math.abs(x.line.left - before.line.left), `${what}: the ink's line left ${x.line.left} against ${before.line.left}`).toBeLessThanOrEqual(0.5);
			expect.soft(Math.abs(x.sizerLeft - before.sizerLeft), `${what}: sizer left ${x.sizerLeft} against ${before.sizerLeft}`).toBeLessThanOrEqual(0.5);
			expect.soft(Math.abs(x.scrollLeft - before.scrollLeft), `${what}: scroll ${x.scrollLeft} against ${before.scrollLeft}`).toBeLessThanOrEqual(0.5);
		}
		expect.soft(Math.abs(Number(after.chrome) - before.chrome), `at rest after the switch: the chrome ${after.chrome} against ${before.chrome}`).toBeLessThanOrEqual(0.5);
		expect(errors).toEqual([]);
	} finally { await page.close(); }
}, 240_000);

for (const first of [0.8, 1.25] as const) it(`minimal, held column, the first zoom tap from rest (to ${first * 100}%): it lands where the same tap lands once the view is taken over`, async () => {
	const { page, errors } = await themedPage(true);
	try {
		const m = await l1(page, "mount", "minimal", "", 40);
		expect(m.strokes, "the stroke committed").toBe(1);
		await l1(page, "widen", 1000, true);
		const rest = await l1(page, "column", "tap-rest");
		const a = await l1(page, "zoomTap", first, "tap-first");
		const back = await l1(page, "zoomTap", 0, "tap-back");
		const b = await l1(page, "zoomTap", first, "tap-again");
		const row = (x: any) => ({ done: x.done, owned: x.owned, heldSizer: x.heldSizer, k: x.k, scrollLeft: x.scrollLeft, sizerLeft: x.sizerLeft, lineLeft: x.line.left, lineMargin: x.lineMargin });
		// eslint-disable-next-line no-console
		console.log("first-tap " + first + " " + JSON.stringify({ rest: row(rest), first: row(a), back: row(back), again: row(b) }));
		expect(rest.canvasMode, "premise: the canvas is on").toBe(true);
		expect(rest.heldSizer, "premise: the sizer cap is on at rest").toBe(true);
		expect(rest.owned, "premise: the view is not taken over at rest").toBe(false);
		expect(rest.sizerLeft, "premise: the capped sizer is centred away from the pane's left").toBeGreaterThan(50);
		expect(a.done && back.done && b.done, "premise: every tap was taken").toBe(true);
		expect(a.owned, "premise: the first tap took the view over").toBe(true);
		expect(a.k, "premise: the first tap's zoom").toBeCloseTo(first, 3);
		expect(back.k, "premise: back at 100%").toBeCloseTo(1, 3);
		expect(back.owned, "premise: back at 100% the view is still taken over").toBe(true);
		expect(b.k, "premise: the second tap's zoom").toBeCloseTo(first, 3);
		expect.soft(Math.abs(back.line.left - rest.line.left), `back at 100% the line is where it rested: ${back.line.left} against ${rest.line.left}`).toBeLessThanOrEqual(1);
		expect.soft(Math.abs(a.line.left - b.line.left), `the first tap's line ${a.line.left} (scroll ${a.scrollLeft}) against the same tap's once taken over ${b.line.left} (scroll ${b.scrollLeft})`).toBeLessThanOrEqual(1);
		expect.soft(Math.abs(a.scrollLeft - b.scrollLeft), `the first tap's scroll ${a.scrollLeft} against the same tap's once taken over ${b.scrollLeft}`).toBeLessThanOrEqual(1);
		expect(errors).toEqual([]);
	} finally { await page.close(); }
}, 240_000);

it("default theme, a nested editor's line above the note's first line: no sizer cap, the column where the theme puts it", async () => {
	const pages = [await themedPage(false), await themedPage(false)];
	try {
		const got: any[] = [];
		for (const [i, kind] of (["cm-line", "cell-line"] as const).entries()) {
			const page = pages[i]!.page;
			const m = await l1(page, "mount", "minimal", "", 40, kind);
			expect(m.strokes, "the stroke committed").toBe(1);
			await l1(page, "widen", 690, true);
			const c = await l1(page, "column", "nested-" + kind);
			const first = await page.evaluate(() => { const l = document.querySelector(".cm-content .cm-line"); return { nested: !!l && l.parentElement?.classList.contains("cm-embed-block") === true, inset: l ? l.getBoundingClientRect().left - document.querySelector(".cm-content")!.getBoundingClientRect().left : null }; });
			got.push({ ...c, first });
		}
		const [s, r] = got;
		const row = (x: any) => ({ first: x.first, canvasMode: x.canvasMode, owned: x.owned, heldSizer: x.heldSizer, held: x.held, chrome: x.chrome, sizerLeft: x.sizerLeft, sizerW: x.sizerW, lineLeft: x.line.left, gap: x.gap });
		// eslint-disable-next-line no-console
		console.log("nested-first " + JSON.stringify({ nested: row(s), ref: row(r) }));
		expect(s.first.nested, "premise: the first editor line in the note is the nested one").toBe(true);
		expect(s.first.inset, "premise: that line starts inside the content").toBeGreaterThan(1);
		expect(r.first.nested, "premise: the reference's first editor line is the note's own").toBe(false);
		for (const x of got) { expect(x.canvasMode, "premise: the canvas is on").toBe(true); expect(x.owned, "premise: the view is not taken over").toBe(false); expect(x.held, "premise: the column is held").toBe(true); }
		expect(r.heldSizer, "premise: the reference carries no sizer cap").toBe(false);
		expect(r.sizerW, "premise: the theme's sizer fills the pane, under its own 700").toBeLessThan(700);
		expect.soft(s.heldSizer, `no sizer cap on the default theme (chrome ${s.chrome})`).toBe(false);
		expect.soft(Math.abs(s.sizerLeft - r.sizerLeft), `sizer left ${s.sizerLeft} against ${r.sizerLeft}`).toBeLessThanOrEqual(0.5);
		expect.soft(Math.abs(s.sizerW - r.sizerW), `sizer width ${s.sizerW} against ${r.sizerW}`).toBeLessThanOrEqual(0.5);
		expect.soft(Math.abs(s.line.left - r.line.left), `the line ${s.line.left} against ${r.line.left}`).toBeLessThanOrEqual(0.5);
		for (const p of pages) expect(p.errors).toEqual([]);
	} finally { for (const p of pages) await p.page.close(); }
}, 240_000);

for (const arm of ["a css-change", "the canvas off then on"] as const) {
	const plantHere = PLANT === "tabkeep" || PLANT === "tabask" ? PLANT : "";
	it(`minimal, held column, ${arm} while the note's tab is at the back: the sizer cap is on when the tab comes to the front`, async () => {
		const { page, errors } = await themedPage(true);
		try {
			const m = await l1(page, "mount", "minimal", plantHere, 40);
			expect(m.strokes, "the stroke committed").toBe(1);
			await l1(page, "widen", 1000, true);
			const rest = await l1(page, "column", "tab-rest");
			const back = await l1(page, "tab", false, "tab-back");
			let asked: any;
			if (arm === "a css-change") asked = await l1(page, "cssChange", false, "tab-asked");
			else { await l1(page, "canvas", false); asked = await l1(page, "canvas", true); }
			const front = await l1(page, "tab", true, "tab-front");
			const hits = await l1(page, "plantHits");
			const row = (x: any) => ({ paneW: x.paneW, canvasMode: x.canvasMode, owned: x.owned, heldSizer: x.heldSizer, chrome: x.chrome, sizerLeft: x.sizerLeft, sizerW: x.sizerW, lineLeft: x.line.left, gap: x.gap });
			// eslint-disable-next-line no-console
			console.log("tab-back " + arm + " " + JSON.stringify({ plant: plantHere, hits, rest: row(rest), back: row(back), asked: row(asked), front: row(front) }));
			expect(rest.canvasMode, "premise: the canvas is on").toBe(true);
			expect(rest.heldSizer, "premise: the sizer cap is on at rest").toBe(true);
			expect(rest.owned, "premise: the view is not taken over").toBe(false);
			expect(rest.gap, "premise: at rest the numbers sit left of the text").toBeGreaterThanOrEqual(0);
			expect(back.paneW, "premise: at the back the pane has no box").toBe(0);
			if (arm === "a css-change") expect(asked.swept, "premise: the css-change reached the overlay").toBe(true);
			expect(asked.canvasMode, "premise: the canvas is on after the ask").toBe(true);
			expect(front.paneW, "premise: at the front the pane has its box").toBeGreaterThan(0);
			expect(front.owned, "premise: the view is not taken over at the front").toBe(false);
			if (plantHere) expect(hits[plantHere], `the ${plantHere} plant was reached`).toBeGreaterThan(0);
			expect.soft(front.heldSizer, `at the front: the sizer cap on (chrome ${front.chrome})`).toBe(true);
			expect.soft(Math.abs(front.line.left - rest.line.left), `at the front the line is where it rested: ${front.line.left} against ${rest.line.left}`).toBeLessThanOrEqual(1);
			expect.soft(Math.abs((front.gap ?? Infinity) - rest.gap), `at the front the gap from the numbers to the text: ${front.gap} against ${rest.gap}`).toBeLessThanOrEqual(1);
			expect(errors).toEqual([]);
		} finally { await page.close(); }
	}, 240_000);
}

for (const shape of ["k1-pinch", "k1-drag", "k1-native", "k1-rebuild", "k1-switch"] as const) for (const rule of ["minimal", "sticky"] as const) {
	const plantHere = rule === "sticky" && (PLANT === "sticky" || (PLANT === "switch" && shape === "k1-switch")) ? PLANT : "";
	it(`${shape}, ${rule} gutter: at 100% the line numbers stay with the text across every lift, and the text stays put`, async () => {
		const page = await browser.newPage({ viewport: { width: 1400, height: 1000 }, deviceScaleFactor: 2, hasTouch: true });
		const errors: string[] = [];
		page.on("pageerror", e => errors.push(String(e.message).slice(0, 200)));
		try {
			await page.setContent('<!doctype html><body class="theme-dark" style="margin:0"></body>');
			await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS + "\n.markdown-source-view img:not([width]) { max-width: 100%; }\n" });
			await page.addStyleTag({ content: THEME_CSS });
			await page.addScriptTag({ content: script });
			const m = await page.evaluate(([a, p]) => (window as any).l1.mount(a, p), [rule, plantHere]) as any;
			expect(m.strokes, "the stroke committed").toBe(1);
			const n = m.natural, rests: any[] = [];
			if (shape === "k1-pinch") {
				await page.evaluate(() => (window as any).l1.pinch(2, 30, "a-in"));
				rests.push(await page.evaluate(() => (window as any).l1.rest(400, "rest-2")));
				await page.evaluate(() => (window as any).l1.pinchPan(1, 30, -120, "a-out"));
				rests.push(await page.evaluate(() => (window as any).l1.rest(400, "rest-1")));
				await page.evaluate(() => (window as any).l1.drag(30, -120, "a-pan"));
				rests.push(await page.evaluate(() => (window as any).l1.rest(400, "rest-1-pan")));
			} else if (shape === "k1-drag") {
				await page.evaluate(() => (window as any).l1.drag(30, -120, "b-d1"));
				rests.push(await page.evaluate(() => (window as any).l1.rest(400, "rest-d1")));
				await page.evaluate(() => (window as any).l1.drag(30, 60, "b-d2"));
				rests.push(await page.evaluate(() => (window as any).l1.rest(400, "rest-d2")));
			} else if (shape === "k1-native") {
				rests.push(await page.evaluate(() => (window as any).l1.scrollTo(40)));
				rests.push(await page.evaluate(() => (window as any).l1.scrollTo(80)));
			} else if (shape === "k1-switch") {
				rests.push(await page.evaluate(() => (window as any).l1.switchNote()));
				rests.push(await page.evaluate(() => (window as any).l1.scrollTo(80)));
				await page.evaluate(() => (window as any).l1.drag(30, -120, "s-d1"));
				rests.push(await page.evaluate(() => (window as any).l1.rest(400, "rest-s-d1")));
			} else {
				rests.push(await page.evaluate(() => (window as any).l1.rebuildGutter()));
				rests.push(await page.evaluate(() => (window as any).l1.scrollTo(80)));
				await page.evaluate(() => (window as any).l1.drag(30, -120, "r-d1"));
				rests.push(await page.evaluate(() => (window as any).l1.rest(400, "rest-r-d1")));
			}
			const frames = await page.evaluate(() => (window as any).l1.frames()) as any[];
			const hits = await page.evaluate(() => (window as any).l1.plantHits()) as any;
			const worst = frames.reduce((a, f) => (f.gap !== null && f.gap < a.gap ? f : a), { gap: Infinity, phase: null } as any);
			const d = (a: number, b: number) => Math.round((a - b) * 100) / 100;
			const lifts = frames.flatMap((f, i) => (i > 0 && frames[i - 1].phase.includes("-move-") && f.phase.includes("-lift-") ? [{ phase: f.phase, k: f.k, scrollLeft: f.scrollLeft, line: d(f.line.left, frames[i - 1].line.left), word: d(f.wordText.left, frames[i - 1].wordText.left), gap: f.gap === null || frames[i - 1].gap === null ? null : d(f.gap, frames[i - 1].gap), gutterPosition: f.gutterPosition }] : []));
			record[shape + "-" + rule] = { natural: n, rests, worst: { gap: worst.gap, phase: worst.phase }, lifts, hits, frames };
			// eslint-disable-next-line no-console
			console.log("K1-" + shape + "-" + rule + " " + JSON.stringify({ plant: plantHere, hits, rests: rests.map(r => [r.phase, r.k, r.scrollLeft, r.gap, r.gutterPosition]), worst: [worst.gap, worst.phase], lifts, frames: frames.length }));
			expect(rule === "minimal" ? n.gutterPosition : m.gutterInline, "premise: the gutter rule under test").toBe(rule === "minimal" ? "absolute" : "sticky");
			if (plantHere) expect(hits[plantHere], `the ${plantHere} plant was reached`).toBeGreaterThan(0);
			if (shape === "k1-pinch") {
				expect(rests[0].k, "premise: pinched to 2").toBeCloseTo(2, 2);
				expect(rests[1].k, "premise: the gesture out ended at 100%").toBeCloseTo(1, 6);
			}
			expect(rests[shape === "k1-drag" ? 0 : 1].scrollLeft, "premise: the sideways move scrolled the page").toBeGreaterThanOrEqual(60);
			if (shape === "k1-rebuild") { expect(rests[0].rebuilt, "premise: CodeMirror built a new .cm-gutters").toBe(true); if (rule === "sticky") expect(rests[0].inlineSticky, "premise: CodeMirror wrote sticky inline on the new gutter").toBe(true); }
			if (shape === "k1-switch") {
				expect(rests[0].sameOverlay, "premise: the switch kept the overlay (no remount)").toBe(true);
				expect(rests[0].path, "premise: the overlay now holds note B").toMatch(/-b\.md$/);
				expect.soft(rests[0].hostClass, "after the note switch the editor host carries the travel class").toBe(true);
				expect.soft(Math.abs(rests[1].gap - n.gap), `the numbers travel with a native scroll on note B at ${rests[1].phase} (scrollLeft ${rests[1].scrollLeft}, ${rests[1].gutterPosition}): gap ${rests[1].gap} against ${n.gap} px`).toBeLessThanOrEqual(0.5);
			}
			expect(lifts.length, "premise: every gesture has a lift").toBe(shape === "k1-pinch" ? 3 : shape === "k1-drag" ? 2 : shape === "k1-rebuild" || shape === "k1-switch" ? 1 : 0);
			if (shape === "k1-rebuild") expect.soft(Math.abs(rests[1].gap - n.gap), `the rebuilt gutter travels with a native scroll at ${rests[1].phase} (scrollLeft ${rests[1].scrollLeft}, ${rests[1].gutterPosition}): gap ${rests[1].gap} against ${n.gap} px`).toBeLessThanOrEqual(0.5);
			if (shape === "k1-native") for (const r of rests) expect.soft(Math.abs(r.gap - n.gap), `the numbers travel with a native scroll at ${r.phase} (scrollLeft ${r.scrollLeft}, ${r.gutterPosition}): gap ${r.gap} against ${n.gap} px`).toBeLessThanOrEqual(0.5);
			expect.soft(worst.gap, `the line numbers never reach a line (worst gap ${worst.gap} px at ${worst.phase})`).toBeGreaterThanOrEqual(0);
			for (const l of lifts) {
				expect.soft(Math.max(Math.abs(l.line), Math.abs(l.word)), `the text stays put at the lift ${l.phase} (k ${l.k}): line ${l.line}, word ${l.word} px`).toBeLessThanOrEqual(0.5);
				expect.soft(l.gap === null ? Infinity : Math.abs(l.gap), `the numbers stay with the text at the lift ${l.phase} (k ${l.k}, scrollLeft ${l.scrollLeft}, ${l.gutterPosition}): gap change ${l.gap} px`).toBeLessThanOrEqual(0.5);
			}
			expect(errors).toEqual([]);
		} finally { await page.close(); }
	}, 240_000);
}

const rr = (v: number) => Math.round(v * 100) / 100;
async function pictureDrive(page: Page, readable = true): Promise<{ at2: any; before: any }> {
	const m = await l1(page, "mount", "minimal", "", 40);
	expect(m.strokes, "the stroke committed").toBe(1);
	if (!readable) await l1(page, "readable", false);
	await l1(page, "widen", 1000, true);
	await l1(page, "pinch", 2, 20, "z-in"); const at2 = await l1(page, "rest", 400, "z-rest-2");
	await l1(page, "pinch", 1, 20, "z-out"); await l1(page, "rest", 400, "z-rest-1");
	return { at2, before: await l1(page, "column", "before") };
}
function placeRow(before: any, w: any) {
	const off = (left: number | null) => (left === null ? null : rr(left - before.lineLeft));
	const worst = w.seen.reduce((a: number, f: any) => Math.max(a, f.left === null ? Infinity : Math.abs(f.left - before.lineLeft)), 0);
	return { before: { left: before.lineLeft, scrollLeft: before.scrollLeft, owned: before.owned, k: before.k }, frames: w.seen.length, worstFrame: rr(worst),
		at1: { off: off(w.at1.lineLeft), scrollLeft: w.at1.scrollLeft, owned: w.at1.owned, canvasMode: w.at1.canvasMode },
		at3: { off: off(w.at3.lineLeft), scrollLeft: w.at3.scrollLeft, owned: w.at3.owned }, pre: w.pre,
		firstFrames: w.seen.slice(0, 6).map((f: any) => ({ t: f.t, off: off(f.left), scrollLeft: f.scrollLeft, rangeX: f.rangeX, owned: f.owned, pen: f.pen })) };
}
function expectStill(name: string, before: any, w: any, row: unknown) {
	expect(w.seen.length, `[${name}] premise: frames read to one second`).toBeGreaterThan(10);
	expect(w.at1.canvasMode, `[${name}] premise: the canvas off at one second`).toBe(false);
	const worst = (row as { worstFrame: number }).worstFrame;
	expect.soft(worst, `[${name}] the first text line on every frame from the switch to one second, worst against just before: ${JSON.stringify(row)}`).toBeLessThanOrEqual(1);
	expect.soft(Math.abs(w.at1.lineLeft - before.lineLeft), `[${name}] the first text line one second after the switch: ${JSON.stringify(row)}`).toBeLessThanOrEqual(1);
	expect.soft(Math.abs(w.at3.lineLeft - before.lineLeft), `[${name}] the first text line three seconds after the switch: ${JSON.stringify(row)}`).toBeLessThanOrEqual(1);
	expect.soft(w.at1.owned, `[${name}] one second after the switch the layout is given back: ${JSON.stringify(row)}`).toBe(false);
}
const PLACE_ARMS = [["default", false, true], ["default", false, false], ["minimal", true, true], ["minimal", true, false]] as const;
for (const [theme, minimal, readable] of PLACE_ARMS) it(`canvas off place, ${theme} theme, readable ${readable ? "on" : "off"}: at 100 percent after a pinch to 200 percent and back, canvas off moves no text on any frame to one second, nor at one and three seconds`, async () => {
	const name = `${theme}, readable ${readable ? "on" : "off"}`;
	const { page, errors } = await themedPage(minimal, true);
	try {
		const { at2, before } = await pictureDrive(page, readable);
		const w = await l1(page, "canvasWatch", false, 1000, 3000);
		const row = placeRow(before, w);
		// eslint-disable-next-line no-console
		console.log("canvas-off-place " + name + " " + JSON.stringify(row));
		expect(at2.k, "premise: pinched to 2").toBeCloseTo(2, 2);
		expect(before.k, "premise: back at 100%").toBeCloseTo(1, 2);
		expect(before.canvasMode, "premise: the canvas on before the switch").toBe(true);
		expect(before.owned, "premise: the view taken over at 100 percent before the switch").toBe(true);
		expect(before.lineLeft, "premise: a text line on the pane before the switch").not.toBeNull();
		expectStill(name, before, w, row);
		expect(errors).toEqual([]);
	} finally { await page.close(); }
}, 240_000);

const ORDER_ARMS = [["a repaint queued before the switch", { repaintFirst: true }], ["the land busy on its first frames (a pen stroke held across the switch)", { penFrames: 3 }]] as const;
for (const [order, opts] of ORDER_ARMS) it(`canvas off place, frame order, ${order}: default theme, at 100 percent after a pinch to 200 percent and back, canvas off moves no text on any frame to one second, nor at one and three seconds`, async () => {
	const name = `frame order, ${order}`;
	const { page, errors } = await themedPage(false, true);
	try {
		const { before } = await pictureDrive(page);
		const w = await l1(page, "canvasWatch", false, 1000, 3000, opts);
		const row = { ...placeRow(before, w), strokes: w.strokes };
		// eslint-disable-next-line no-console
		console.log("canvas-off-place " + name + " " + JSON.stringify(row));
		expect(before.k, "premise: back at 100%").toBeCloseTo(1, 2);
		expect(before.owned, "premise: the view taken over at 100 percent before the switch").toBe(true);
		expect(before.lineLeft, "premise: a text line on the pane before the switch").not.toBeNull();
		if ("repaintFirst" in opts) expect(w.pre.repaintQueued, `premise: a repaint queued before the switch: ${JSON.stringify(row)}`).toBe(true);
		if ("penFrames" in opts) {
			expect(w.pre.builder, `premise: the pen stroke down before the switch: ${JSON.stringify(row)}`).toBe(true);
			expect(w.seen[0]?.pen, `premise: the pen still down on the first frame after the switch: ${JSON.stringify(row)}`).toBe(true);
			expect(w.seen[0]?.owned, `premise: the land had not run on the first frame (busy): ${JSON.stringify(row)}`).toBe(true);
			expect(w.strokes, `premise: the held stroke committed at the pen-up: ${JSON.stringify(row)}`).toBe(2);
		}
		expectStill(name, before, w, row);
		expect(errors).toEqual([]);
	} finally { await page.close(); }
}, 240_000);

it("canvas off place, far right: default theme, at 100 percent after a pinch to 200 percent and back, scrolled 2000 px right; canvas off moves nothing", async () => {
	const name = "far right";
	const { page, errors } = await themedPage(false, true);
	try {
		await pictureDrive(page);
		const before = await l1(page, "scrollRight", 2000);
		// eslint-disable-next-line no-console
		console.log("canvas-off-place " + name + " before " + JSON.stringify({ scrollLeft: before.scrollLeft, rangeX: before.rangeX, left: before.lineLeft, owned: before.owned, k: before.k }));
		const w = await l1(page, "canvasWatch", false, 1000, 3000);
		const row = { ...placeRow(before, w), rangeXBefore: before.rangeX, scrollGrew: rr(w.at1.scrollLeft - before.scrollLeft) };
		// eslint-disable-next-line no-console
		console.log("canvas-off-place " + name + " " + JSON.stringify(row));
		expect(before.scrollLeft, `premise: scrolled far right (2000 asked): ${JSON.stringify(row)}`).toBeGreaterThanOrEqual(1000);
		expect(before.k, "premise: at 100%").toBeCloseTo(1, 2);
		expect(before.owned, "premise: the view taken over at 100 percent before the switch").toBe(true);
		expect(before.lineLeft, "premise: a text line's row on the pane before the switch").not.toBeNull();
		expectStill(name, before, w, row);
		expect(errors).toEqual([]);
	} finally { await page.close(); }
}, 240_000);
