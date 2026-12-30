import { beforeAll, afterAll, it, expect } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { readFileSync, writeFileSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";

declare const process: { env: Record<string, string | undefined> };

const PAGE = `
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { history } from "@codemirror/commands";
import { inlineInk, inkOverlayExtension, overlayForPath, setScrollExpansionEnabled, setInlineTool, setInkSizeMult } from "../../src/inline/InkOverlay";
import { surfaceExtents } from "../../src/inline/SurfaceExtent";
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
const rendered = () => new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));
const settle = async (n = 8) => { for (let i = 0; i < n; i++) await frame(); };
const PANE_W = 1397.5, PANE_H = 800, HOST_LEFT = 300, TEXT_LINE = 6;
let rig = null;

function installSizer(view) {
	const sizer = document.createElement("div"); sizer.className = "cm-sizer";
	const container = document.createElement("div"); container.className = "cm-contentContainer";
	view.contentDOM.parentElement.insertBefore(sizer, view.contentDOM); sizer.appendChild(container); container.appendChild(view.contentDOM);
	void view.scrollDOM.clientWidth; return sizer;
}
const lineEl = view => { const all = view.contentDOM.querySelectorAll(".cm-line"); return all[Math.min(TEXT_LINE, all.length - 1)]; };
const textBox = view => { const range = document.createRange(); range.selectNodeContents(lineEl(view)); const r = range.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, cy: (r.top + r.bottom) / 2 }; };
const MAGENTA = p => p[3] > 200 && p[0] > 200 && p[1] < 60 && p[2] > 200;

function backingInk() {
	const cc = rig.overlay.committedCanvas, w = cc.width, h = cc.height;
	if (!(w > 0 && h > 0)) return null;
	const d = cc.getContext("2d").getImageData(0, 0, w, h).data;
	let minY = Infinity, maxY = -1, minX = Infinity, maxX = -1, n = 0;
	for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = (y * w + x) * 4; if (MAGENTA([d[i], d[i + 1], d[i + 2], d[i + 3]])) { n++; if (y < minY) minY = y; if (y > maxY) maxY = y; if (x < minX) minX = x; if (x > maxX) maxX = x; } }
	if (!n) return { n };
	const r = cc.getBoundingClientRect();
	return { n, cy: r.top + ((minY + maxY + 1) / 2) * r.height / h,
		left: r.left + minX * r.width / w, right: r.left + (maxX + 1) * r.width / w };
}

const r2 = v => Math.round(v * 100) / 100;

function sample(phase) {
	const { view, overlay, pane } = rig, t = textBox(view), ink = backingInk(), k = overlay.pinchScaleNow;
	const lr = lineEl(view).getBoundingClientRect();
	const s = view.scrollDOM, pr = pane.getBoundingClientRect(), sr = s.getBoundingClientRect(), cr = view.contentDOM.getBoundingClientRect();
	const pan = overlay.viewportPan || { x: 0, y: 0 };
	return { phase, k, preview: !!overlay.pinchPreview,
		panX: r2(pan.x), panY: r2(pan.y), rasterPanX: r2(overlay.rasterPan ? overlay.rasterPan.x : 0), rasterPanY: r2(overlay.rasterPan ? overlay.rasterPan.y : 0),
		rangeX: r2(s.scrollWidth - s.clientWidth), rangeY: r2(s.scrollHeight - s.clientHeight), scrollLeft: r2(s.scrollLeft), scrollTop: r2(s.scrollTop),
		paneLeft: r2(pr.left), paneRight: r2(pr.right), textLeft: r2(t.left), textRight: r2(t.right), textCy: r2(t.cy),
		viewLeft: r2(sr.left), viewRight: r2(sr.right), contentLeft: r2(cr.left), contentRight: r2(cr.right),
		fitReadout: typeof overlay.panFitReadout === "function" ? overlay.panFitReadout() : null,
		sizerTransform: rig.sizer.style.transform || "",
		barScreen: r2(sr.width - s.clientWidth * sr.width / s.offsetWidth), overflowX: getComputedStyle(s).overflowX, columnLocal: overlay.viewportLayout ? overlay.viewportLayout.columnLocal : null,
		ownLines: overlay.viewportLayout ? !!overlay.viewportLayout.ownLines : null,
		camX: overlay.camera ? r2(overlay.camera.x) : null, camZoom: overlay.camera ? overlay.camera.zoom : null,
		inkLayerTransform: (rig.overlay.committedCanvas && rig.overlay.committedCanvas.style.transform) || "",
		ownLinesClass: view.dom.classList.contains("handwriting-note-viewport-own-lines"),
		contentLocalW: r2((cr.right - cr.left) / k), scrollerLocalW: r2(s.clientWidth),
		bounce: typeof overlay.overscrollBounceReadout === "function" ? overlay.overscrollBounceReadout() : null,
		lineLeft: r2(lr.left), lineRight: r2(lr.right), lineWidth: r2(lr.width), scrollerLocal: r2(s.clientWidth), scrollerBox: r2(s.offsetWidth), sizerLeft: r2(rig.sizer.offsetLeft), sizerWidth: r2(rig.sizer.offsetWidth), sizerMarginLeft: getComputedStyle(rig.sizer).marginLeft,
		columnPx: overlay.viewportLayout ? r2(overlay.viewportLayout.column) : null,
		columnBoxPx: overlay.viewportLayout && overlay.viewportLayout.columnBox !== undefined ? r2(overlay.viewportLayout.columnBox) : null,
		paneWidthPx: overlay.viewportLayout ? r2(overlay.viewportLayout.paneWidth) : null,
		externalScale: overlay.viewportLayout ? overlay.viewportLayout.externalScale : null,
		extentX: rig.path ? r2(surfaceExtents.get(rig.path).x) : null, fontZoom: overlay.fontZoom,
		gutter: r2(sr.width - s.clientWidth * sr.width / s.offsetWidth),
		inkN: ink ? ink.n : 0, inkLeft: ink && ink.n ? r2(ink.left) : null, inkRight: ink && ink.n ? r2(ink.right) : null,
		modelStrokes: rig.path ? inlineInk.strokes(rig.path).length : null,
		modelStrokeX: rig.path && inlineInk.strokes(rig.path).length ? r2(inlineInk.strokes(rig.path)[0].points[0].x) : null,
		modelStrokeY: rig.path && inlineInk.strokes(rig.path).length ? r2(inlineInk.strokes(rig.path)[0].points[0].y) : null,
		ccLeft: rig.overlay.committedCanvas ? r2(rig.overlay.committedCanvas.getBoundingClientRect().left) : null,
		ccRight: rig.overlay.committedCanvas ? r2(rig.overlay.committedCanvas.getBoundingClientRect().right) : null,
		ccW: rig.overlay.committedCanvas ? rig.overlay.committedCanvas.width : null,
		dyNote: ink && ink.n ? (ink.cy - t.cy) / k : null };
}

window.standingPan = {
	async mount(readable, tag, lines, noInk, title) {
		setPenInk(true); setScrollExpansionEnabled(true);
		setInlineTool("pen"); setInkColorHex("pen", "#ff00ff"); setInkSizeMult("pen", 4);
		const path = "standing-pan-" + readable + "-" + (tag || "gesture") + ".md";
		const pane = document.body.appendChild(document.createElement("div"));
		pane.className = "markdown-source-view mod-cm6" + (readable ? " is-readable-line-width" : "");
		pane.style.cssText = "position:relative;margin-left:" + HOST_LEFT + "px;width:" + PANE_W + "px;height:" + PANE_H + "px;overflow:hidden";
		const doc = lines === 0 ? "" : Array.from({ length: lines || 400 }, (_, i) => "line " + i + " alpha beta gamma delta epsilon zeta").join("\\n");
		const view = new EditorView({ parent: pane, state: EditorState.create({ doc, extensions: [history(), EditorView.lineWrapping,
			editorInfoField.init(() => ({ app: { commands: { executeCommandById: () => false } }, file: { path }, editor: {} })), inkOverlayExtension(),
			EditorView.theme({ "&": { width: PANE_W + "px", height: PANE_H + "px" }, ".cm-scroller": { overflowY: "auto", overflowX: "hidden" }, ".cm-content": { fontFamily: "monospace", fontSize: "16px", lineHeight: "24px" } })] }) });
		const sizer = installSizer(view);
		let titleEl = null;
		if (title) { titleEl = document.createElement("div"); titleEl.className = "inline-title"; titleEl.setAttribute("contenteditable", "true"); titleEl.textContent = "Untitled"; sizer.insertBefore(titleEl, sizer.firstChild); }
		await settle(12);
		const overlay = overlayForPath(path);
		if (!overlay) throw new Error("no overlay for " + path);
		rig = { pane, view, overlay, sizer, path, title: titleEl };
		const t = textBox(view), x = t.left + 80, y = t.cy;
		const pen = (type, px, py, buttons) => document.elementFromPoint(px, py)?.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: "pen", pointerId: 901, isPrimary: true, clientX: px, clientY: py, buttons, pressure: buttons ? 0.5 : 0 }));
		if (!noInk) { pen("pointerdown", x, y, 1); for (let i = 1; i <= 6; i++) pen("pointermove", x + 30 * i, y, 1); pen("pointerup", x + 180, y, 0); }
		await settle(12);
		return { strokes: inlineInk.strokes(path).length, natural: sample("natural"), inkMiddleX: textBox(view).left + 170, pane: pane.getBoundingClientRect().toJSON() };
	},
	async plant(on) { rig.overlay.committedCanvas.style.translate = on ? "0 10px" : ""; await settle(2); return sample(on ? "plant-on" : "plant-off"); },
	async retakeover(tag) {
		rig.overlay.viewportLayout = null;
		rig.overlay.handleResize();
		await settle(16); await new Promise(r => setTimeout(r, 50)); await settle(6);
		return this.insetRead(tag);
	},
	async themeNarrow(px) {
		const st = document.createElement("style");
		st.textContent = ".cm-content, .cm-line { max-width: " + px + "px !important; }";
		document.head.appendChild(st);
		rig.overlay.handleResize();
		await settle(16); await new Promise(r => setTimeout(r, 50)); await settle(6);
		return this.insetRead("narrowed");
	},
	insetRead(tag) {
		const L = rig.overlay.viewportLayout, line = lineEl(rig.view);
		return { tag, k: rig.overlay.pinchScaleNow, externalScale: L ? L.externalScale : null,
			columnInset: L ? L.columnInset : null, sizerColumn: L ? L.sizerColumn : null, columnLocal: L ? L.columnLocal : null,
			lineBox: line instanceof HTMLElement ? line.offsetWidth : 0,
			contentW: rig.view.contentDOM.offsetWidth, clientWidth: rig.view.scrollDOM.clientWidth,
			marginVar: rig.view.dom.style.getPropertyValue("--handwriting-column-margin-left"),
			autoVar: rig.view.dom.style.getPropertyValue("--handwriting-column-auto-left"),
			sizerLeft: rig.sizer.getBoundingClientRect().left, scrollerLeft: rig.view.scrollDOM.getBoundingClientRect().left };
	},
	async setReadable(on) {
		const before = sample(on ? "toggle-on-before" : "toggle-off-before");
		const varBefore = rig.view.dom.style.getPropertyValue("--handwriting-column-margin-left");
		rig.pane.classList.toggle("is-readable-line-width", !!on);
		rig.overlay.handleResize();
		await settle(16); await new Promise(r => setTimeout(r, 50)); await settle(6);
		return { before, after: sample(on ? "toggle-on" : "toggle-off"), varBefore,
			varAfter: rig.view.dom.style.getPropertyValue("--handwriting-column-margin-left") };
	},
	async pinch(to, steps, cx, cy, tag) {
		const { overlay } = rig, router = overlay.router, from = overlay.pinchScaleNow;
		const spread0 = 300, spread1 = 300 * to / from;
		const touch = s => { router.touchPos.set(911, { x: cx - s / 2, y: cy }); router.touchPos.set(912, { x: cx + s / 2, y: cy }); };
		const ev = type => new PointerEvent(type, { pointerId: 912, pointerType: "touch" });
		const rows = [sample(tag + "-before")];
		touch(spread0); router.beginPinch(ev("pointerdown"));
		for (let i = 1; i <= steps; i++) { touch(spread0 + (spread1 - spread0) * i / steps); router.updatePinch(ev("pointermove")); await rendered(); rows.push(sample(tag + "-move-" + i)); }
		router.endPinch(ev("pointerup"), { x: cx, y: cy }); router.touchPos.clear();
		for (let j = 1; j <= 16; j++) { await rendered(); rows.push(sample(tag + "-settle-" + j)); }
		for (let j = 1; j <= 90 && rig.overlay.overscrollBounceReadout && rig.overlay.overscrollBounceReadout().active; j++) { await rendered(); rows.push(sample(tag + "-glide-" + j)); }
		return rows;
	},
	async pinchPath(to, steps, cxStart, cxEnd, cy, tag, slopKick) {
		const { overlay } = rig, router = overlay.router, from = overlay.pinchScaleNow;
		const spread0 = 300, spread1 = 300 * to / from, kick = slopKick || 0;
		const touch = (s, cx) => { router.touchPos.set(911, { x: cx - s / 2, y: cy }); router.touchPos.set(912, { x: cx + s / 2, y: cy }); };
		const ev = type => new PointerEvent(type, { pointerId: 912, pointerType: "touch" });
		const rows = [sample(tag + "-before")];
		touch(spread0, cxStart); router.beginPinch(ev("pointerdown"));
		for (let i = 1; i <= steps; i++) {
			const t = i / steps;
			const spread = kick && i === 1 ? spread0 + kick : kick ? spread0 + kick + (spread1 - spread0 - kick) * (i - 1) / (steps - 1) : spread0 + (spread1 - spread0) * t;
			touch(spread, cxStart + (cxEnd - cxStart) * t);
			router.updatePinch(ev("pointermove")); await rendered(); rows.push(sample(tag + "-move-" + i));
		}
		router.endPinch(ev("pointerup"), { x: cxEnd, y: cy }); router.touchPos.clear();
		for (let j = 1; j <= 16; j++) { await rendered(); rows.push(sample(tag + "-settle-" + j)); }
		for (let j = 1; j <= 90 && rig.overlay.overscrollBounceReadout && rig.overlay.overscrollBounceReadout().active; j++) { await rendered(); rows.push(sample(tag + "-glide-" + j)); }
		return rows;
	},
	async pinchRound(peak, steps, cxStart, cxEnd, cy, tag) {
		const { overlay } = rig, router = overlay.router, from = overlay.pinchScaleNow;
		const spread0 = 300, spreadPeak = 300 * peak / from, total = steps * 2;
		const touch = (s, cx) => { router.touchPos.set(911, { x: cx - s / 2, y: cy }); router.touchPos.set(912, { x: cx + s / 2, y: cy }); };
		const ev = type => new PointerEvent(type, { pointerId: 912, pointerType: "touch" });
		const rows = [sample(tag + "-before")];
		touch(spread0, cxStart); router.beginPinch(ev("pointerdown"));
		for (let i = 1; i <= total; i++) {
			const up = i <= steps ? i / steps : (total - i) / steps;
			touch(spread0 + (spreadPeak - spread0) * up, cxStart + (cxEnd - cxStart) * i / total);
			router.updatePinch(ev("pointermove")); await rendered(); rows.push(sample(tag + "-move-" + i));
		}
		router.endPinch(ev("pointerup"), { x: cxEnd, y: cy }); router.touchPos.clear();
		for (let j = 1; j <= 16; j++) { await rendered(); rows.push(sample(tag + "-settle-" + j)); }
		for (let j = 1; j <= 90 && rig.overlay.overscrollBounceReadout && rig.overlay.overscrollBounceReadout().active; j++) { await rendered(); rows.push(sample(tag + "-glide-" + j)); }
		return rows;
	},
	titleRead(tag) {
		const t = rig.title ? rig.title.getBoundingClientRect() : null;
		const first = rig.view.contentDOM.querySelector(".cm-line");
		const l = first ? first.getBoundingClientRect() : null, s = rig.view.scrollDOM.getBoundingClientRect();
		return { tag, k: rig.overlay.pinchScaleNow,
			ownLines: rig.overlay.viewportLayout ? !!rig.overlay.viewportLayout.ownLines : null,
			ownLinesClass: rig.view.dom.classList.contains("handwriting-note-viewport-own-lines"),
			titleLeft: t ? r2(t.left) : null, titleWidth: t ? r2(t.width) : null,
			lineLeft: l ? r2(l.left) : null, lineWidth: l ? r2(l.width) : null, viewLeft: r2(s.left),
			titleTextLeft: t ? r2(t.left + parseFloat(getComputedStyle(rig.title).paddingLeft || "0")) : null,
			lineTextLeft: l ? r2(l.left + parseFloat(getComputedStyle(first).paddingLeft || "0")) : null,
			titleMarginLeft: rig.title ? getComputedStyle(rig.title).marginLeft : null,
			sizerLeft: r2(rig.sizer.getBoundingClientRect().left), sizerWidth: r2(rig.sizer.getBoundingClientRect().width) };
	},
	sample,
	async zoomBy(factor) { const ok = rig.overlay.zoomNoteBy(factor); await settle(12); await new Promise(r => setTimeout(r, 50)); await settle(4); return { ok, row: sample("zoomBy") }; },
	async tallInk(dx, height, width) {
		const s = inlineInk.strokes(rig.path)[0];
		const n = s.points.length, pts = s.points.map((p, i) => ({ ...p, x: p.x + dx + (width || 0) * i / (n - 1), y: p.y + height * i / (n - 1) }));
		const xs = pts.map(p => p.x), ys = pts.map(p => p.y), pad = s.bbox.x - Math.min(...s.points.map(p => p.x));
		inlineInk.commit(rig.path, { ...s, id: s.id + "-tall-" + dx, points: pts, bbox: { x: Math.min(...xs) + pad, y: Math.min(...ys) + pad, width: Math.max(...xs) - Math.min(...xs) - 2 * pad, height: Math.max(...ys) - Math.min(...ys) - 2 * pad } });
		rig.overlay.scheduleRepaint("tall-ink"); await settle(10);
		return inlineInk.strokes(rig.path).length;
	},
	async update(phase) { rig.view.dispatch({ changes: { from: 0, insert: "x " } }); await settle(12); return sample(phase || "update"); },
	async resizePane(dw) { rig.pane.style.width = (PANE_W + dw) + "px"; await settle(16); await new Promise(r => setTimeout(r, 50)); await settle(6); return sample("resize"); },
	async fit() { const r = rig.overlay.fitHandwriting(); await settle(12); await new Promise(res => setTimeout(res, 50)); await settle(4); return { r, row: sample("fit") }; },
	async canvasOn() {
		setScrollExpansionEnabled(true);
		rig.overlay.handleResize();
		await settle(16);
		await new Promise(r => setTimeout(r, 60));
		await settle(6);
		return sample('canvas-on');
	},
	async later(ms, phase) { await new Promise(r => setTimeout(r, ms));
		for (let i = 0; i < 90 && rig.overlay.overscrollBounceReadout && rig.overlay.overscrollBounceReadout().active; i++) await frame();
		await settle(4); return sample(phase); },
	async screenInk(b64) {
		const img = await createImageBitmap(await (await fetch("data:image/png;base64," + b64)).blob());
		const c = document.createElement("canvas"); c.width = img.width; c.height = img.height; const g = c.getContext("2d"); g.drawImage(img, 0, 0);
		const d = g.getImageData(0, 0, c.width, c.height).data;
		const dpr = c.width / window.innerWidth, pr = rig.pane.getBoundingClientRect();
		const t = textBox(rig.view);
		const x0 = Math.max(0, Math.floor(pr.left * dpr)), x1 = Math.min(c.width, Math.ceil(pr.right * dpr));
		const py0 = Math.max(0, Math.floor(pr.top * dpr)), py1 = Math.min(c.height, Math.ceil(pr.bottom * dpr));
		const y0 = Math.max(py0, Math.floor((t.cy - 120) * dpr)), y1 = Math.min(py1, Math.ceil((t.cy + 120) * dpr));
		let n = 0, minX = Infinity, maxX = -1, minY = Infinity, maxY = -1, whole = 0;
		for (let y = py0; y < py1; y++) for (let x = x0; x < x1; x++) { const i = (y * c.width + x) * 4; if (MAGENTA([d[i], d[i + 1], d[i + 2], d[i + 3]])) {
			whole++;
			if (y >= y0 && y < y1) { n++; if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y; } } }
		if (!n) return { n, dpr, whole };
		return { n, dpr, whole, left: r2(minX / dpr), right: r2((maxX + 1) / dpr), cy: r2((minY + maxY + 1) / 2 / dpr) };
	},
};
`;

let browser: Browser, script: string;
const RLL_INK = /src[\\/]inline[\\/]InkOverlay\.ts$/, RLL_PAN = /src[\\/]inline[\\/]InkOverlayPanSettle\.ts$/, RLL_PAPER = /src[\\/]inline[\\/]InkOverlayPaperPinch\.ts$/, RLL_VIEW = /src[\\/]inline[\\/]InkOverlayViewportBox\.ts$/, RLL_MARGIN = /src[\\/]inline[\\/]InkOverlayColumnMargin\.ts$/, RLL_CAM = /src[\\/]inline[\\/]InkOverlayCamera\.ts$/;
const RLL_FACET_TOKEN = "(overlay.noteViewportOwnLines() ? \" handwriting-note-viewport-own-lines\" : \"\")";
const PLANT: { name: string; file?: RegExp; edits: [string, string, RegExp?][] } | null = process.env.HW_RLL_PLANT_NO_FOLLOW
	? { name: "no-follow", edits: [
		["const rightX = !settling ? Number.POSITIVE_INFINITY", "const rightX = !settling ? (fitsPageX ? nativeLeft * effective : Number.POSITIVE_INFINITY)", RLL_PAN],
		["(!settling || this.canvasMode || naturalInset == null ? visible", "(!settling && fits ? naturalInset * next : !settling || this.canvasMode || naturalInset == null ? visible", RLL_PAPER]] }
	: process.env.HW_RLL_PLANT_CONTENT_COLUMN ? { name: "content-column", file: RLL_VIEW, edits: [["columnBox:columnBoxLocal,", "columnBox:column,"]] }
	: process.env.HW_RLL_PLANT_FREEZE_MINIMAL ? { name: "freeze-minimal", edits: [["host.classList.toggle(\"handwriting-note-viewport-own-lines\",layout.ownLines);", "host.classList.toggle(\"handwriting-note-viewport-own-lines\",false);", RLL_VIEW], [RLL_FACET_TOKEN, "\"\""], ["if (layout.ownLines) return 0;", "if (false) return 0;", RLL_MARGIN]] }
	: process.env.HW_RLL_PLANT_NO_PAGE_BOX_SCROLL ? { name: "no-page-box-scroll", file: /src[\\/]inline[\\/]InkOverlayZoomApi\.ts$/, edits: [["target.left=this.ownLinesPageBoxScrollLeft(next,effective,target.left);", ""]] }
	: process.env.HW_RLL_PLANT_NO_FACET_CLASS ? { name: "no-facet-class", edits: [[RLL_FACET_TOKEN, "\"\""]] }
	: process.env.HW_RLL_PLANT_NO_SETTLE_REMEASURE ? { name: "no-settle-remeasure", file: RLL_CAM, edits: [["\t\tconst layoutColumn = this.ownedColumnLayoutLeft(origin.line);", "\t\tconst layoutColumn = ((v:number|null)=>v===null?null:v+8)(this.ownedColumnLayoutLeft(origin.line));"]] } : null;
const DPR = 2;
const record: unknown[] = [];
const THEME = process.env.HW_RLL_THEME || "default";
const THEME_FILES: Record<string, string> = { Minimal: fileURLToPath(new URL("./fixtures/minimal-9.0.2-theme.css", import.meta.url)) };
const THEME_CSS = THEME === "default" ? "" : readFileSync(THEME_FILES[THEME] ?? THEME, "utf8");

beforeAll(async () => {
	let planted = 0;
	const b = await build({ stdin: { contents: PAGE, resolveDir: fileURLToPath(new URL(".", import.meta.url)), loader: "ts", sourcefile: "rllColumnFocalHoldPage.ts" },
		bundle: true, write: false, format: "iife", platform: "browser", alias: { obsidian: fileURLToPath(new URL("./androidObsidianStub.ts", import.meta.url)) },
		plugins: PLANT ? [{ name: "rll-plant-" + PLANT.name, setup(builder) {
			builder.onLoad({ filter: /src[\\/]inline[\\/](InkOverlay|InkOverlayPanSettle|InkOverlayViewportBox|InkOverlayColumnMargin|InkOverlayCamera|InkOverlayPaperPinch|InkOverlayZoomApi)\.ts$/ }, args => {
				const mine = PLANT.edits.filter(([, , file]) => (file ?? PLANT.file ?? RLL_INK).test(args.path));
				if (!mine.length) return undefined;
				let text = readFileSync(args.path, "utf8").replace(/\r\n/g, "\n");
				for (const [from, to] of mine) {
					if (text.split(from).length !== 2) throw new Error("rll plant " + PLANT.name + ": anchor not found once: " + from);
					text = text.replace(from, to);
					planted++;
				}
				return { loader: "ts", contents: text };
			});
		} }] : [] });
	if (PLANT && planted !== PLANT.edits.length) throw new Error(`rll plant ${PLANT.name}: ${PLANT.edits.length} edits requested, ${planted} applied`);
	script = b.outputFiles[0]!.text;
	// eslint-disable-next-line no-console
	console.log("RLLFOCAL-RUN " + JSON.stringify({ theme: THEME, themeCssBytes: THEME_CSS.length, plant: PLANT ? PLANT.name : null }));
	browser = await chromium.launch({ headless: true });
}, 180_000);
afterAll(async () => {
	await browser?.close();
	if (process.env.HW_RLL_FOCAL_OUT) writeFileSync(process.env.HW_RLL_FOCAL_OUT, JSON.stringify(record, null, 1));
});

const call = (p: Page, method: string, ...args: unknown[]) => p.evaluate(([m, a]) => (window as any).standingPan[m](...a), [method, args] as const);
const r2 = (v: number) => Math.round(v * 100) / 100;
const LIVE_TOL_PX = 1;
const restMiss = (r: any) => r2((r.lineLeft + r.lineRight) / 2 - (r.viewLeft + r.viewRight - r.barScreen) / 2);
const columnAutoLocal = (r: any) => Math.max(0, (r.viewRight - r.viewLeft - r.barScreen - r.lineWidth) / (2 * r.k));
const columnRestLeft = (r: any) => Math.min(columnAutoLocal(r), r.columnLocal ?? Number.POSITIVE_INFINITY) * r.k;
const leftMiss = (r: any) => r2((r.lineLeft - r.viewLeft) - columnRestLeft(r));
const restCarrier = (r: any) => (r.fitReadout?.sizerColumn ? "the column's own margin" : "a resting translate");
const expectRestCarried = (r: any, where: string) => {
	// eslint-disable-next-line no-console
	console.log(`RLLFOCAL-CARRIER ${JSON.stringify({ where, carrier: restCarrier(r), panX: r.panX, rangeX: r.rangeX, scrollLeft: r.scrollLeft })}`);
	expect(Math.abs(r.panX), `${where}: the rest is the column's margin (${restCarrier(r)}), no pan (panX ${r.panX})`).toBeLessThanOrEqual(0.5);
	expect(r.scrollLeft, `${where}: and nothing is scrolled into its room`).toBe(0);
};
const columnPremise = (r: any) => {
	if (THEME !== "default") return;
	expect(Math.abs(r2(r.lineLeft - r.contentLeft)), "premise (default theme): the line box IS the content box, left").toBeLessThanOrEqual(1);
	expect(Math.abs(r2(r.contentRight - r.lineRight)), "premise (default theme): the line box IS the content box, right").toBeLessThanOrEqual(1);
};

async function open(readable: boolean, tag: string, lines?: number, noInk = false, title = false) {
	const page = await browser.newPage({ viewport: { width: 1800, height: 900 }, deviceScaleFactor: DPR, hasTouch: true });
	const errors: string[] = [];
	page.on("pageerror", e => errors.push(String(e.message).slice(0, 200)));
	await page.setContent('<!doctype html><body class="theme-dark" style="margin:0"></body>');
	await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS });
	if (THEME_CSS) await page.addStyleTag({ content: THEME_CSS });
	await page.addScriptTag({ content: script });
	const mounted = await call(page, "mount", readable, tag, lines, noInk, title) as any;
	expect(mounted.strokes, noInk ? "a blank note" : "the stroke committed").toBe(noInk ? 0 : 1);
	if (readable) columnPremise(mounted.natural);
	return { page, errors, mounted, n: mounted.natural };
}

const held = (from: any, latch: number, c: number, k: number) => c + (from.textLeft - latch) * k / from.k;

function live(rows: any[], from: any, c0: number, c1: number, steps: number) {
	const latch = c0 + (c1 - c0) / steps;
	const frames = rows.slice(1, steps + 1).map((r, i) => {
		const c = c0 + (c1 - c0) * (i + 1) / steps;
		return { k: r.k, preview: r.preview, textLeft: r.textLeft, expected: r2(held(from, latch, c, r.k)), miss: r2(r.textLeft - held(from, latch, c, r.k)), scrollLeft: r.scrollLeft, panX: r.panX };
	}).filter(f => f.preview);
	return { frames, maxMiss: Math.max(...frames.map(f => Math.abs(f.miss))), previewFrames: frames.length,
		scrollMoved: Math.max(...frames.map(f => Math.abs(f.scrollLeft - rows[0].scrollLeft))) };
}

const RLL_ARMS = [
	{ name: "zoom-out to 25% about the pane's centre", to: 0.25, focus: (n: any, pane: any) => pane.left + pane.width / 2, travel: 0 },
	{ name: "zoom-out to 25% 120 px right of the column", to: 0.25, focus: (n: any) => n.contentRight + 120, travel: 0 },
	{ name: "zoom-in to 150% about the text's start", to: 1.5, focus: (n: any) => n.textLeft + 40, travel: 0 },
	{ name: "zoom-out to 85% with the fingers travelling 150 px right", to: 0.85, focus: (n: any, pane: any) => pane.left + pane.width / 2, travel: 150 },
] as const;

for (const arm of RLL_ARMS) {
	it(`RLL on, ${arm.name}: the text stays under the fingers on every preview frame, and the scroll is not written`, async () => {
		const { page, errors, mounted, n } = await open(true, "hold-" + arm.to + "-" + arm.travel);
		try {
			const c0 = arm.focus(n, mounted.pane), c1 = c0 + arm.travel, cy = n.textCy as number;
			const rows = await call(page, "pinchPath", arm.to, 30, c0, c1, cy, "hold", arm.travel ? -20 : 0) as any[];
			const later = await call(page, "later", 400, "later") as any;
			const l = live(rows, n, c0, c1, 30), settled = rows.at(-1);
			record.push({ arm: arm.name, c0, c1, natural: n, rows, later, errors });
			// eslint-disable-next-line no-console
			console.log("RLLFOCAL " + JSON.stringify({ arm: arm.name, c0: r2(c0), c1: r2(c1), naturalTextLeft: n.textLeft, maxMiss: r2(l.maxMiss), previewFrames: l.previewFrames, scrollMoved: l.scrollMoved,
				last: l.frames.at(-1), settledTextLeft: settled.textLeft, settledPanX: settled.panX, settledScrollLeft: settled.scrollLeft, laterTextLeft: later.textLeft, naturalRestMiss: restMiss(n), laterRestMiss: restMiss(later), columnLocal: settled.columnLocal,
				viewLeft: settled.viewLeft, viewRight: settled.viewRight, contentLeft: settled.contentLeft, contentRight: settled.contentRight }));
			expect(errors).toEqual([]);
			expect(settled.k, "the gesture reached its scale").toBeCloseTo(arm.to, 2);
			expect(l.previewFrames, "preview frames staged").toBeGreaterThanOrEqual(27);
			expect(Math.max(...rows.map((r: any) => Math.abs(r.textLeft - n.textLeft))), "the gesture moved the text").toBeGreaterThan(10);
			for (const f of l.frames) {
				const width = (n.lineRight - n.lineLeft) * f.k, left = f.expected - (n.textLeft - n.lineLeft) * f.k;
				expect(left >= settled.viewLeft - 0.5 && left + width <= settled.viewRight + 0.5, `premise: the held column fits the pane at k ${f.k}`).toBe(true);
			}
			expect(l.maxMiss, "the text line against the focal hold on the worst preview frame, px").toBeLessThanOrEqual(LIVE_TOL_PX);
			expect(l.scrollMoved, "no preview frame wrote the scroll, px").toBe(0);
			expect(Math.abs(restMiss(n)), "premise: the natural 100% frame is at rest, px").toBeLessThanOrEqual(0.5);
			expect(settled.columnLocal, "premise: the column has an inset to centre in").toBeGreaterThan(0);
			expect(later.bounce?.active ?? false, "the bounce has ended").toBe(false);
			expect(Math.abs(leftMiss(later)), "the column is back on its own margin once the bounce ends, px").toBeLessThanOrEqual(LIVE_TOL_PX);
			expect(later.scrollLeft, "with no sideways scroll").toBe(0);
			expectRestCarried(later, "the rest");
		} finally { await page.close(); }
	}, 180_000);
}

it("the lift SLIDES the 111.25 px hold home, no jump (Alan 2026-09-21, the slide is in 1.4.20; supersedes the ruling): RLL on, zoom-in to 600% about the text's start: the held column stays under the fingers while it fits the pane, reaches the real ceiling, and lands on its margin at the lift on a finite scroll", async () => {
	const { page, errors, mounted, n } = await open(true, "hold-600");
	try {
		const c0 = n.textLeft + 40, cy = n.textCy as number;
		const rows = await call(page, "pinchPath", 6, 30, c0, c0, cy, "hold600", 0) as any[];
		const later = await call(page, "later", 400, "later") as any;
		const l = live(rows, n, c0, c0, 30), settled = rows.at(-1), lastPreview = rows[30], firstSettle = rows[31];
		const fits = (f: (typeof l.frames)[number]) => {
			const width = (n.lineRight - n.lineLeft) * f.k, left = f.expected - (n.textLeft - n.lineLeft) * f.k;
			return left >= settled.viewLeft - 0.5 && left + width <= settled.viewRight + 0.5;
		};
		const fitting = l.frames.filter(fits);
		const maxMissFitting = fitting.length ? Math.max(...fitting.map(f => Math.abs(f.miss))) : Number.NaN;
		record.push({ arm: "zoom-in to 600% about the text's start", c0, natural: n, rows, later, errors });
		// eslint-disable-next-line no-console
		console.log("RLLFOCAL-600 " + JSON.stringify({ c0: r2(c0), naturalTextLeft: n.textLeft, previewFrames: l.previewFrames, fittingFrames: fitting.length, maxMissFitting: r2(maxMissFitting),
			scrollMoved: l.scrollMoved, last: l.frames.at(-1), firstSettleTextLeft: firstSettle.textLeft, lastPreviewTextLeft: lastPreview.textLeft, settledTextLeft: settled.textLeft, settledPanX: settled.panX, easeStartedAt: firstSettle.bounce?.active ?? null, settledScrollLeft: settled.scrollLeft, settledScrollTop: settled.scrollTop,
			laterScrollLeft: later.scrollLeft, laterScrollTop: later.scrollTop, laterBounceActive: later.bounce?.active ?? null }));
		expect(errors).toEqual([]);
		expect(settled.k, "the gesture reached the new ceiling, not the old one").toBeCloseTo(6, 2);
		expect(l.previewFrames, "preview frames staged").toBeGreaterThanOrEqual(27);
		expect(fitting.length, "premise: the ramp's early frames still fit the pane").toBeGreaterThan(0);
		expect(maxMissFitting, "the text line against the focal hold, on the frames that still fit the pane, px").toBeLessThanOrEqual(LIVE_TOL_PX);
		expect(l.scrollMoved, "no preview frame wrote the scroll, px").toBe(0);
		expect(Math.abs(lastPreview.panX), "premise: the hold really was carrying a pan to give back, px").toBeGreaterThan(LIVE_TOL_PX);
		expect(Math.abs(firstSettle.textLeft - lastPreview.textLeft), "no jump between the last preview frame and the first frame after the lift, px").toBeLessThanOrEqual(1);
		expect(Math.abs(settled.textLeft - (lastPreview.textLeft - lastPreview.panX)), "the rest gives back exactly the pan the hold carried, px").toBeLessThanOrEqual(LIVE_TOL_PX);
		expect(firstSettle.bounce?.active ?? false, "the correction is handed to the ease at the lift").toBe(true);
		expect(settled.panX, "the page comes to rest on the bound: pan 0, the column's edge at the pane's").toBe(0);
		expect(Number.isFinite(settled.scrollLeft) && Number.isFinite(settled.scrollTop), "scrollLeft/scrollTop are both finite at the settle").toBe(true);
		expect(Number.isFinite(later.scrollLeft) && Number.isFinite(later.scrollTop), "scrollLeft/scrollTop stay finite once the bounce (if any) ends").toBe(true);
		expect(later.bounce?.active ?? false, "the bounce has ended").toBe(false);
	} finally { await page.close(); }
}, 180_000);

it("a round trip about one focal point does NOT come back, and that is the design: it lands 2096.25 px left, parked in the room the canvas granted: RLL on, zoom-out to 25% and back to 100% about the pane's centre, held both ways", async () => {
	const { page, errors, mounted, n } = await open(true, "round");
	try {
		const c = mounted.pane.left + mounted.pane.width / 2, cy = n.textCy as number;
		const out = await call(page, "pinch", 0.25, 30, c, cy, "out") as any[];
		const outSettled = out.at(-1);
		const back = await call(page, "pinch", 1, 30, c, cy, "in") as any[];
		const later = await call(page, "later", 400, "later") as any;
		const lo = live(out, n, c, c, 30), li = live(back, outSettled, c, c, 30), settled = back.at(-1), lastPreview = back[30], firstSettle = back[31];
		record.push({ arm: "round", c, natural: n, out, back, later, errors });
		// eslint-disable-next-line no-console
		console.log("RLLFOCAL-ROUND " + JSON.stringify({ c: r2(c), naturalTextLeft: n.textLeft, outMaxMiss: r2(lo.maxMiss), outSettledTextLeft: outSettled.textLeft, inMaxMiss: r2(li.maxMiss),
			lastPreviewTextLeft: lastPreview.textLeft, settledTextLeft: settled.textLeft, liftMoved: r2(settled.textLeft - lastPreview.textLeft), laterTextLeft: later.textLeft,
			settledScrollLeft: settled.scrollLeft, rangeX: settled.rangeX, panX: settled.panX, laterScrollLeft: later.scrollLeft, laterRangeX: later.rangeX, laterPanX: later.panX, lastPreviewRestMiss: restMiss(lastPreview),
			firstSettleTextLeft: firstSettle?.textLeft ?? null, firstSettleBounce: firstSettle?.bounce?.active ?? null, firstSettlePanX: firstSettle?.panX ?? null }));
		expect(errors).toEqual([]);
		expect(outSettled.k, "out to 25%").toBeCloseTo(0.25, 3);
		expect(settled.k, "back to 100%").toBeCloseTo(1, 3);
		expect(lo.maxMiss, "zoom-out held, px").toBeLessThanOrEqual(LIVE_TOL_PX);
		for (const r of back.slice(1, 31)) {
			if (!r.preview) continue;
			const miss = Math.abs(r.textLeft - held(outSettled, c, c, r.k)), pinned = Math.abs(r.lineRight - r.viewLeft - 24);
			expect(Math.min(miss, pinned), `zoom-in frame at k ${r2(r.k)}: neither held under the fingers (miss ${r2(miss)} px) nor pinned at the pane's visibility floor (${r2(pinned)} px off it)`).toBeLessThanOrEqual(LIVE_TOL_PX);
		}
		expect(Math.abs(settled.textLeft - lastPreview.textLeft), "the lift moves the column by no more than the rest's correction, px").toBeLessThanOrEqual(Math.abs(restMiss(lastPreview)) + LIVE_TOL_PX);
		expect(Math.abs(firstSettle.textLeft - lastPreview.textLeft), "no jump between the last preview frame and the first frame after the lift, px").toBeLessThanOrEqual(1);
		const owedTravel = Math.abs(later.textLeft - lastPreview.textLeft);
		if (owedTravel > 1) expect(firstSettle.bounce?.active ?? false, `the ${r2(owedTravel)} px correction is handed to the ease at the lift`).toBe(true);
		else expect(firstSettle.bounce?.active ?? false, "nothing is owed at the lift, so no ease starts").toBe(false);
		expect(later.bounce?.active ?? false, "the bounce has ended").toBe(false);
		expect(later.scrollLeft, "the settle parked a sideways scroll in the granted room").toBeGreaterThan(0);
		expect(later.rangeX, "and the room it parked in is the canvas's own grant").toBeGreaterThanOrEqual(later.scrollLeft);
		expect(Math.abs(later.textLeft - (n.textLeft - later.scrollLeft + later.panX)), "the displacement is the parked scroll plus the standing pan, and nothing else, px").toBeLessThanOrEqual(LIVE_TOL_PX);
		expect(Math.abs(later.textLeft - n.textLeft), "and it does NOT return: it lands left of where it stood, px").toBeGreaterThan(LIVE_TOL_PX);
		expect(Math.abs(later.panX), `back at 100%: the rest is the column's margin (${restCarrier(later)}), no pan (panX ${later.panX})`).toBeLessThanOrEqual(0.5);
		expect(later.scrollLeft, "the parked scroll is inside the room, not past its end").toBeLessThanOrEqual(later.rangeX);
	} finally { await page.close(); }
}, 180_000);

it("RLL off, zoom-out to 25% about the pane's centre: unchanged, no pan and the page anchored at its origin edge", async () => {
	const { page, errors, mounted, n } = await open(false, "control");
	try {
		const c = mounted.pane.left + mounted.pane.width / 2, cy = n.textCy as number;
		const rows = await call(page, "pinch", 0.25, 30, c, cy, "control") as any[];
		const later = await call(page, "later", 400, "later") as any;
		const frames = rows.slice(1, 31), settled = rows.at(-1);
		const anchored = (r: any) => r2(r.textLeft - (n.viewLeft + (n.textLeft - n.viewLeft) * r.k));
		record.push({ arm: "control", c, natural: n, rows, later, errors });
		// eslint-disable-next-line no-console
		console.log("RLLFOCAL-CONTROL " + JSON.stringify({ columnLocal: settled.columnLocal, naturalTextLeft: n.textLeft, viewLeft: n.viewLeft, maxPanX: Math.max(...frames.map((r: any) => Math.abs(r.panX))),
			maxAnchorMiss: Math.max(...frames.map((r: any) => Math.abs(anchored(r)))), settledTextLeft: settled.textLeft, settledAnchorMiss: anchored(settled), laterTextLeft: later.textLeft }));
		expect(errors).toEqual([]);
		expect(settled.k).toBeCloseTo(0.25, 3);
		expect(settled.columnLocal, "premise: no column inset with the setting off").toBe(0);
		const heldAtFocal = (r: any) => r2(r.textLeft - (c + (n.textLeft - c) * r.k));
		expect(Math.max(...frames.map((r: any) => Math.abs(heldAtFocal(r)))), "the text holds under the fingers with the setting off, px").toBeLessThanOrEqual(0.5);
		expect(Math.abs(settled.panX), "and the settle gives the pan back, px").toBeLessThanOrEqual(0.5);
		expect(Math.abs(anchored(settled)), "the settle scales the text toward the origin edge, px").toBeLessThanOrEqual(0.5);
		expect(Math.abs(anchored(later)), "and stays there, px").toBeLessThanOrEqual(0.5);
	} finally { await page.close(); }
}, 180_000);

it("RLL off, zoom-in to 600% about the text's start: no column materialises, and the gesture reaches the real ceiling and settles with no jump on a finite scroll", async () => {
	const { page, errors, mounted, n } = await open(false, "hold-600-off");
	try {
		const c0 = n.textLeft + 40, cy = n.textCy as number;
		const rows = await call(page, "pinchPath", 6, 30, c0, c0, cy, "hold600off", 0) as any[];
		const later = await call(page, "later", 400, "later") as any;
		const l = live(rows, n, c0, c0, 30), settled = rows.at(-1), lastPreview = rows[30];
		record.push({ arm: "RLL off, zoom-in to 600%", c0, natural: n, rows, later, errors });
		// eslint-disable-next-line no-console
		console.log("RLLFOCAL-600-OFF " + JSON.stringify({ c0: r2(c0), naturalTextLeft: n.textLeft, previewFrames: l.previewFrames, scrollMoved: l.scrollMoved, last: l.frames.at(-1),
			settledTextLeft: settled.textLeft, lastPreviewTextLeft: lastPreview.textLeft, settledScrollLeft: settled.scrollLeft, settledScrollTop: settled.scrollTop,
			laterScrollLeft: later.scrollLeft, laterScrollTop: later.scrollTop, laterBounceActive: later.bounce?.active ?? null, columnLocal: settled.columnLocal }));
		expect(errors).toEqual([]);
		expect(settled.k, "the gesture reached the new ceiling, not the old one").toBeCloseTo(6, 2);
		expect(l.previewFrames, "preview frames staged").toBeGreaterThanOrEqual(27);
		expect(settled.columnLocal, "premise: no column inset materialises with the setting off").toBe(0);
		expect(l.scrollMoved, "no preview frame wrote the scroll, px").toBe(0);
		expect(Math.abs(settled.textLeft - lastPreview.textLeft), "no jump between the last preview frame and the settle, px").toBeLessThanOrEqual(5);
		expect(Number.isFinite(settled.scrollLeft) && Number.isFinite(settled.scrollTop), "scrollLeft/scrollTop are both finite at the settle").toBe(true);
		expect(Number.isFinite(later.scrollLeft) && Number.isFinite(later.scrollTop), "scrollLeft/scrollTop stay finite once the bounce (if any) ends").toBe(true);
		expect(later.bounce?.active ?? false, "the bounce has ended").toBe(false);
	} finally { await page.close(); }
}, 180_000);

const Y_SHAPES = [
	{ lines: 1, noInk: true, to: 0.5 }, { lines: 1, noInk: true, to: 0.1 },
	{ lines: 12, noInk: true, to: 0.5 }, { lines: 12, noInk: true, to: 0.1 },
	{ lines: 12, noInk: false, to: 0.5 }, { lines: 12, noInk: false, to: 0.1 },
] as const;
for (const readable of [true, false]) {
	it(`Y, RLL ${readable ? "on" : "off"}, KNOWN (pinned as-is): the vertical preview hold is capped at scroll 0 on fitting blank notes, and nothing jumps at the lift`, async () => {
		const readouts: any[] = [];
		for (const shape of Y_SHAPES) {
			const { page, errors, mounted, n } = await open(readable, `y-${shape.lines}-${shape.noInk ? "blank" : "ink"}-${shape.to}`, shape.lines, shape.noInk);
			try {
				const c = mounted.pane.left + mounted.pane.width / 2, fy = (n.textCy as number) + 120;
				const rows = await call(page, "pinch", shape.to, 30, c, fy, "y") as any[];
				const preview = rows.slice(1, 31).filter((r: any) => r.preview), lastPreview = preview.at(-1), settled = rows.at(-1);
				const missY = (r: any) => r2(r.textCy - (fy + (n.textCy - fy) * r.k));
				const fitting = preview.filter((r: any) => r.fitReadout?.fitsY === true);
				const line = { ...shape, previewFrames: preview.length, fittingFrames: fitting.length, worstFittingMissY: r2(Math.max(0, ...fitting.map((r: any) => Math.abs(missY(r))))),
					lastPreviewContentY: lastPreview?.fitReadout?.contentY, settledContentY: settled.fitReadout?.contentY, viewportY: settled.fitReadout?.viewportY, settledFitsY: settled.fitReadout?.fitsY,
					maxPanY: Math.max(...rows.map((r: any) => Math.abs(r.panY))), liftMovedY: r2(settled.textCy - lastPreview.textCy), errors };
				readouts.push(line);
				record.push({ arm: "y-" + readable, shape, fy, natural: n, rows });
				expect(errors).toEqual([]);
				expect(settled.k, "the zoom reached its scale").toBeCloseTo(shape.to, 3);
				expect(preview.length, `premise, ${shape.lines} line(s) to ${shape.to}: the gesture previewed`).toBeGreaterThan(20);
				if (fitting.length && THEME === "default") expect(settled.fitReadout?.fitsY, `${shape.lines} line(s) to ${shape.to}: the settle's writing room stops the fit`).toBe(false);
				const worstPreviewMissY = r2(Math.max(0, ...preview.map((r: any) => Math.abs(missY(r)))));
				expect(worstPreviewMissY, `${shape.lines} line(s) to ${shape.to}: the text holds under the fingers on every preview frame, px`).toBeLessThanOrEqual(LIVE_TOL_PX);
				expect(Math.abs(line.liftMovedY + (lastPreview?.panY ?? 0)), `${shape.lines} line(s) to ${shape.to}: the lift gives back exactly the hold that stood (pan ${r2(lastPreview?.panY ?? 0)}, moved ${line.liftMovedY})`).toBeLessThanOrEqual(LIVE_TOL_PX);
			} finally { await page.close(); }
		}
		// eslint-disable-next-line no-console
		console.log("RLLFOCAL-Y " + JSON.stringify({ readable, readouts }));
	}, 360_000);
}

it("NO GESTURE, RLL on: the zoom button to 50% lands the column on its margin, and the touch after it leaves the column where it left it", async () => {
	const { page, errors, mounted, n } = await open(true, "button");
	try {
		const z = await call(page, "zoomBy", 0.5) as any;
		const c = mounted.pane.left + mounted.pane.width / 2, cy = n.textCy as number;
		const touch = await call(page, "pinchPath", z.row.k * 1.02, 6, c, c, cy, "touch", 20) as any[];
		const later = await call(page, "later", 400, "later") as any;
		const bounced = touch.some((r: any) => r.bounce && r.bounce.active);
		record.push({ arm: "button", natural: n, zoomed: z, touch, later, errors });
		// eslint-disable-next-line no-console
		console.log("RLLFOCAL-BUTTON " + JSON.stringify({ ownLines: z.row.ownLines, ownLinesClass: z.row.ownLinesClass, contentLocalW: z.row.contentLocalW, scrollerLocalW: z.row.scrollerLocalW, ok: z.ok, k: z.row.k, restMiss: restMiss(z.row), panX: z.row.panX, scrollLeft: z.row.scrollLeft, bounced, laterRestMiss: restMiss(later), laterK: later.k }));
		expect(errors).toEqual([]);
		expect(z.ok, "the button zoomed").toBe(true);
		expect(z.row.k, "to 50%").toBeCloseTo(0.5, 3);
		expect(Math.abs(leftMiss(z.row)), `the column lands on Obsidian's own margin, scaled, with no gesture, px (read ${leftMiss(z.row)})`).toBeLessThanOrEqual(LIVE_TOL_PX);
		expectRestCarried(z.row, "the button's rest");
		record.push({ arm: "button-bounced", bounced });
		expect(later.bounce?.active ?? false, "the return has ended").toBe(false);
		const touchPreview = touch.filter((r: any) => r.preview).at(-1) ?? touch.at(-1);
		expect(Math.abs(leftMiss(later) - leftMiss(touchPreview)), "the lift leaves the column where the touch left it, px").toBeLessThanOrEqual(LIVE_TOL_PX);
	} finally { await page.close(); }
}, 180_000);

it("NO GESTURE, RLL off: the zoom button to 50% is unchanged, no pan and the page at its origin edge", async () => {
	const { page, errors, n } = await open(false, "button-off");
	try {
		const z = await call(page, "zoomBy", 0.5) as any;
		record.push({ arm: "button-off", natural: n, zoomed: z, errors });
		expect(errors).toEqual([]);
		expect(z.row.k).toBeCloseTo(0.5, 3);
		expect(Math.abs(z.row.panX), "no pan with the setting off, px").toBeLessThanOrEqual(0.5);
		expect(Math.abs(z.row.textLeft - (n.viewLeft + (n.textLeft - n.viewLeft) * z.row.k)), "the text scales toward the origin edge, px").toBeLessThanOrEqual(0.5);
	} finally { await page.close(); }
}, 180_000);

for (const after of [{ name: "a keystroke", call: ["update", "after-update"] }, { name: "a pane resize", call: ["resizePane", -120] }] as const) {
	it(`NO GESTURE, RLL on: ${after.name} after the button commit leaves the column on its rest`, async () => {
		const { page, errors, n } = await open(true, "button-" + after.call[0]);
		try {
			const z = await call(page, "zoomBy", 0.5) as any;
			const u = await call(page, after.call[0] as string, after.call[1]) as any;
			record.push({ arm: "button-" + after.call[0], zoomed: z, after: u, errors });
			// eslint-disable-next-line no-console
			console.log("RLLFOCAL-AFTER " + JSON.stringify({ after: after.name, k: u.k,
				commit: { restMiss: restMiss(z.row), cls: z.row.ownLinesClass, own: z.row.ownLines, contentLocalW: z.row.contentLocalW, scrollerLocalW: z.row.scrollerLocalW },
				later: { restMiss: restMiss(u), cls: u.ownLinesClass, own: u.ownLines, contentLocalW: u.contentLocalW, scrollerLocalW: u.scrollerLocalW, panX: u.panX, scrollLeft: u.scrollLeft } }));
			expect(errors).toEqual([]);
			expect(z.ok, "premise: the button zoomed").toBe(true);
			expect(z.row.ownLinesClass, "the commit's own frame carries the token its measurement asked for").toBe(z.row.ownLines);
			expect(u.ownLinesClass, `and ${after.name} does not take it off`).toBe(u.ownLines);
			if (u.ownLines) {
				expect(Math.abs(z.row.contentLocalW - z.row.scrollerLocalW), "the commit leaves the page its full width, local px").toBeLessThanOrEqual(2);
				expect(Math.abs(u.contentLocalW - u.scrollerLocalW), `and ${after.name} leaves it, local px`).toBeLessThanOrEqual(2);
			}
			expect(Math.abs(leftMiss(z.row)), `the commit lands the column on Obsidian's own margin, scaled, px (read ${leftMiss(z.row)})`).toBeLessThanOrEqual(LIVE_TOL_PX);
			expect(Math.abs(leftMiss(u)), `and it is still there after ${after.name}, px`).toBeLessThanOrEqual(LIVE_TOL_PX);
			expectRestCarried(u, `after ${after.name}`);
		} finally { await page.close(); }
	}, 180_000);
}

const FIT_ARMS = [
	{ name: "ink inside the column lands it centred", dx: 0, height: 3000, width: 0, expect: "centred" },
	{ name: "ink past the column that still fits keeps the page and its ink inside the pane", dx: 3000, height: 3000, width: 0, expect: "inside" },
	{ name: "ink wider than the page frames the page, with the ink overhanging", dx: 0, height: 200, width: 6000, expect: "unchanged" },
] as const;
for (const arm of FIT_ARMS) {
	it(`NO GESTURE, RLL on: Fit with ${arm.name}`, async () => {
		const { page, errors, n } = await open(true, "fit-" + arm.expect);
		try {
			const strokes = await call(page, "tallInk", arm.dx, arm.height, arm.width) as number;
			const f = await call(page, "fit") as any;
			record.push({ arm: "fit-" + arm.expect, natural: n, strokes, fit: f, errors });
			// eslint-disable-next-line no-console
			console.log("RLLFOCAL-FIT " + JSON.stringify({ inkPastPane: r2(f.row.inkRight - f.row.viewRight), rangeX: f.row.rangeX, ownLines: f.row.ownLines, ownLinesClass: f.row.ownLinesClass, contentLocalW: f.row.contentLocalW, scrollerLocalW: f.row.scrollerLocalW, arm: arm.expect, strokes, result: f.r, k: f.row.k, restMiss: restMiss(f.row), panX: f.row.panX, fitsX: f.row.fitReadout?.fitsX,
				contentX: f.row.fitReadout?.contentX, scrollLeft: f.row.scrollLeft, inkLeft: f.row.inkLeft, inkRight: f.row.inkRight, viewLeft: f.row.viewLeft, viewRight: f.row.viewRight, contentLeft: f.row.contentLeft }));
			expect(errors).toEqual([]);
			expect(strokes, "the synthetic stroke committed").toBe(2);
			expect(f.r, "Fit ran").toBe("fit");
			expect(f.row.k, "premise: Fit zoomed out").toBeLessThan(0.9);
			if (arm.expect === "unchanged") {
				expect(f.row.fitReadout?.fitsX, "premise: the PAGE box fits the pane at Fit's scale, whatever the ink does").toBe(true);
				expect(f.row.fitReadout?.contentX, "the page box lands inside the pane at Fit's scale")
					.toBeLessThanOrEqual((f.row.fitReadout?.viewportX ?? 0) + 0.5);
				expect(f.row.lineLeft, "and the column inside its left edge").toBeGreaterThanOrEqual(f.row.viewLeft - 0.5);
				expect(Math.abs(f.row.panX), "and Fit frames by scale, not by pan, px").toBeLessThanOrEqual(0.5);
			} else {
				expect(f.row.fitReadout?.fitsX, "premise: the page fits the pane at Fit's scale").toBe(true);
				if (arm.expect === "centred") expect(Math.abs(leftMiss(f.row)), `Fit lands the column on Obsidian's own margin, scaled, px (read ${leftMiss(f.row)})`).toBeLessThanOrEqual(LIVE_TOL_PX);
				else if (f.row.ownLines) {
					expect(f.row.inkRight, "the ink stays inside the pane's right edge").toBeLessThanOrEqual(f.row.viewRight + 0.5);
					expect(f.row.lineLeft, "and the column inside its left edge").toBeGreaterThanOrEqual(f.row.viewLeft - 0.5);

				} else {
					expect(restMiss(f.row), "premise: centring the column alone would have carried the page past the pane, so the rest stops short of centre").toBeLessThan(-LIVE_TOL_PX);
					expect(f.row.inkRight, "the ink stays inside the pane's right edge").toBeLessThanOrEqual(f.row.viewRight + 0.5);
					expect(f.row.contentLeft, "and the column inside its left edge").toBeGreaterThanOrEqual(f.row.viewLeft - 0.5);
				}
			}
		} finally { await page.close(); }
	}, 180_000);
}

(THEME === "default" ? it : it.skip)("under the canvas the zoom button grants sideways room and scrolls nothing into it", async () => {
	const { page, errors, mounted, n } = await open(true, "surface");
	try {
		const z = await call(page, "zoomBy", 0.25) as any;
		const later = await call(page, "later", 400, "later") as any;
		record.push({ arm: "surface", natural: n, zoomed: z, later, errors });
		// eslint-disable-next-line no-console
		console.log("RLLFOCAL-SURFACE " + JSON.stringify({ k: later.k, naturalRangeX: n.rangeX, laterRangeX: later.rangeX,
			restMiss: restMiss(later), scrollLeft: later.scrollLeft, overflowX: later.overflowX, panX: later.panX }));
		expect(errors).toEqual([]);
		expect(later.k, "the button zoomed out").toBeCloseTo(0.25, 3);
		expect(Math.abs(leftMiss(later)), "premise: the column is on Obsidian's own margin, scaled").toBeLessThanOrEqual(LIVE_TOL_PX);
		expect(n.rangeX, "premise: the canvas grants the note sideways room").toBeGreaterThan(0);
		expect(later.rangeX, "the zoom-out grants more room, never less").toBeGreaterThanOrEqual(n.rangeX);
		expect(later.scrollLeft, "with nothing scrolled into it").toBe(0);
	} finally { await page.close(); }
}, 180_000);

const INK_REST_CSS_PX = 1 / DPR;
const INK_LIVE_NOTE_PX = 2;
const INK_KNOWN_Y_CSS_PX = 0.75;
const inkOff = (r: any) => (r.inkN > 0 && r.inkLeft !== null ? { x: r.inkLeft - r.textLeft, y: r.dyNote === null ? null : r.dyNote * r.k } : null);
const inkPremise = (pane: any, r: any, where: string) => {
	expect(r.textCy > pane.top && r.textCy < pane.bottom, `premise, ${where}: the text line is inside the pane (cy ${r.textCy})`).toBe(true);
	expect(r.inkN, `premise, ${where}: the stroke is on the committed canvas`).toBeGreaterThan(0);
	expect(r.inkLeft >= pane.left - 0.5 && r.inkRight <= pane.right + 0.5, `premise, ${where}: and the stroke is inside the pane (x ${r.inkLeft}-${r.inkRight})`).toBe(true);
};
const expectInkOnLine = (n: any, r: any, where: string, pane?: any) => {
	if (pane) { inkPremise(pane, n, "at 100%"); inkPremise(pane, r, where); }
	const a = inkOff(n), b = inkOff(r);
	expect(a, `premise, ${where}: the stroke reads at 100%`).not.toBeNull();
	expect(b, `${where}: the stroke is still on the committed canvas`).not.toBeNull();
	const dx = r2(b!.x - a!.x * r.k), dy = b!.y === null || a!.y === null ? null : r2(b!.y - a!.y * r.k);
	expect(Math.abs(dx), `${where}: the ink sits on its line within 1 device px, horizontally (off ${dx} px at k ${r2(r.k)})`).toBeLessThanOrEqual(INK_REST_CSS_PX);
	if (dy !== null) expect(Math.abs(dy), `${where}: Y against the known pre-existing ${INK_KNOWN_Y_CSS_PX} px offset plus 1 device px (off ${dy} px)`).toBeLessThanOrEqual(INK_KNOWN_Y_CSS_PX + INK_REST_CSS_PX);
	return { dx, dy };
};
const worstLiveInk = (n: any, rows: any[]) => {
	const a = inkOff(n);
	let worst = 0, frames = 0;
	for (const r of rows) {
		if (!r.preview) continue;
		const b = inkOff(r);
		if (!a || !b) continue;
		frames++;
		worst = Math.max(worst, Math.abs(b.x - a.x * r.k) / r.k);
	}
	return { worstNote: r2(worst), frames };
};

for (const readable of [true, false]) {
	const tag = `RLL ${readable ? "on" : "off"}`;

	it(`INK ON ITS LINE, ${tag}: a pinch out to 25% about the pane's centre keeps the stroke on its words, live and at rest`, async () => {
		const { page, errors, mounted, n } = await open(readable, `ink-pinch-${readable}`);
		try {
			const c = mounted.pane.left + mounted.pane.width / 2, cy = n.textCy as number;
			const rows = await call(page, "pinch", 0.25, 30, c, cy, "inkout") as any[];
			const later = await call(page, "later", 400, "later") as any;
			const live = worstLiveInk(n, rows);
			record.push({ arm: "ink-pinch", readable, natural: n, rows, later, errors });
			expect(errors).toEqual([]);
			expect(later.k, "out to 25%").toBeCloseTo(0.25, 3);
			const rest = expectInkOnLine(n, later, "at rest", mounted.pane);
			// eslint-disable-next-line no-console
			console.log("RLLINK " + JSON.stringify({ theme: THEME, arm: "pinch-25", readable, rest, live, panX: later.panX, lineLeft: later.lineLeft, restMiss: readable ? restMiss(later) : null }));
			expect(live.frames, "preview frames carried the stroke").toBeGreaterThan(20);
			expect(live.worstNote, "mid-gesture the ink stays within 2 note px of its words").toBeLessThanOrEqual(INK_LIVE_NOTE_PX);
		} finally { await page.close(); }
	}, 180_000);

	it(`INK ON ITS LINE, ${tag}: the zoom button to 25% keeps the stroke on its words`, async () => {
		const { page, errors, mounted, n } = await open(readable, `ink-button-${readable}`);
		try {
			const z = await call(page, "zoomBy", 0.25) as any;
			const later = await call(page, "later", 400, "later") as any;
			record.push({ arm: "ink-button", readable, natural: n, zoomed: z, later, errors });
			expect(errors).toEqual([]);
			expect(later.k, "the button zoomed to 25%").toBeCloseTo(0.25, 3);
			const rest = expectInkOnLine(n, later, "at rest", mounted.pane);
			// eslint-disable-next-line no-console
			console.log("RLLINK " + JSON.stringify({ theme: THEME, arm: "button-25", readable, rest, panX: later.panX, lineLeft: later.lineLeft, restMiss: readable ? restMiss(later) : null }));
		} finally { await page.close(); }
	}, 180_000);

	it(`INK ON ITS LINE, ${tag}: a pinch in to 150% at the text's start keeps the stroke on its words, live and at rest`, async () => {
		const { page, errors, mounted, n } = await open(readable, `ink-in-${readable}`);
		try {
			const cx = (n.textLeft as number) + 40, cy = n.textCy as number;
			const rows = await call(page, "pinch", 1.5, 30, cx, cy, "inkin") as any[];
			const later = await call(page, "later", 400, "later") as any;
			const live = worstLiveInk(n, rows);
			record.push({ arm: "ink-in", readable, natural: n, rows, later, errors });
			expect(errors).toEqual([]);
			expect(later.k, "in to 150%").toBeCloseTo(1.5, 3);
			const rest = expectInkOnLine(n, later, "at rest", mounted.pane);
			// eslint-disable-next-line no-console
			console.log("RLLINK " + JSON.stringify({ theme: THEME, arm: "pinch-150", readable, rest, live, panX: later.panX, lineLeft: later.lineLeft, restMiss: readable ? restMiss(later) : null }));
			expect(live.worstNote, "mid-gesture the ink stays within 2 note px of its words").toBeLessThanOrEqual(INK_LIVE_NOTE_PX);
		} finally { await page.close(); }
	}, 180_000);

	it(`the blank canvas after the trip is finding 2's consequence, not lost ink: the stroke survives in the note and never moves, the words simply leave the pane with the page, ${tag}`, async () => {
		const { page, errors, mounted, n } = await open(readable, `ink-round-${readable}`);
		try {
			const c = mounted.pane.left + mounted.pane.width / 2, cy = n.textCy as number;
			const out = await call(page, "pinch", 0.25, 30, c, cy, "inkrout") as any[];
			const atQuarter = out.at(-1);
			const back = await call(page, "pinch", 1, 30, c, atQuarter.textCy, "inkrin") as any[];
			const later = await call(page, "later", 400, "later") as any;
			const live = worstLiveInk(n, [...out, ...back]);
			record.push({ arm: "ink-round", readable, natural: n, out, back, later, errors });
			expect(errors).toEqual([]);
			expect(later.k, "back to 100%").toBeCloseTo(1, 3);
			inkPremise(mounted.pane, atQuarter, "at 25% before the return");
			inkPremise(mounted.pane, n, "at 100% before the trip");
			expect(later.modelStrokes, "the note still holds every stroke it held at 100%").toBe(n.modelStrokes);
			expect(later.modelStrokeX, "and the stroke has not moved in note space, x").toBeCloseTo(n.modelStrokeX, 2);
			expect(later.modelStrokeY, "and the stroke has not moved in note space, y").toBeCloseTo(n.modelStrokeY, 2);
			expect(Math.abs(later.textLeft - (n.textLeft - later.scrollLeft + later.panX)), "the words moved by the parked scroll plus the standing pan, and nothing else, px").toBeLessThanOrEqual(LIVE_TOL_PX);
			expect(later.textLeft, "and that displacement carried the words off the left of the pane, which is why the canvas is blank").toBeLessThan(mounted.pane.left);
			const rest = { intact: later.modelStrokes, noteX: later.modelStrokeX, inkN: later.inkN, ccLeft: later.ccLeft, ccRight: later.ccRight };
			// eslint-disable-next-line no-console
			console.log("RLLINK " + JSON.stringify({ theme: THEME, arm: "round-25-100", readable, rest, live, panX: later.panX, textMoved: r2(later.textLeft - n.textLeft) }));
			expect(later.textCy, "premise: the words are back on screen to read").toBeGreaterThan(0);
			const painted = (row: any) => ({ x: row.panX + (row.bounce ? row.bounce.x : 0), y: row.panY + (row.bounce ? row.bounce.y : 0) });
			const lastPreviewRow = back.filter((r: any) => r.phase === "inkrin-move-30").at(-1);
			const lastPreview = painted(lastPreviewRow);
			const commitRow = back.find((r: any) => r.phase === "inkrin-settle-1");
			expect(commitRow, "premise: the commit frame was sampled").toBeTruthy();
			const commitFrame = painted(commitRow);
			expect(Math.abs(commitRow.textLeft - lastPreviewRow.textLeft), "zero snap x: the commit frame paints the text where the last preview frame painted it, px").toBeLessThanOrEqual(LIVE_TOL_PX);
			// eslint-disable-next-line no-console
			console.log("RLLINK-LIFT " + JSON.stringify({ readable, lastPreviewTextLeft: lastPreviewRow.textLeft, commitTextLeft: commitRow.textLeft, lastPreviewPanX: lastPreview.x, commitPanX: commitFrame.x, lastPreviewScrollLeft: lastPreviewRow.scrollLeft, commitScrollLeft: commitRow.scrollLeft }));
			const PAN_MIN_VISIBLE_PX = 24;
			const effective = later.k * later.externalScale;
			const room = Math.max(0, later.paneWidthPx * later.externalScale - PAN_MIN_VISIBLE_PX);
			const extent = Math.max(later.columnBoxPx ?? 0, later.extentX * later.fontZoom) * effective;
			const restOffsetPx = Math.abs(later.textLeft - n.textLeft);
			const restTargetPx = readable ? 0 : Math.abs(Math.min(0, room - extent));
			// eslint-disable-next-line no-console
			console.log("RLLINK-REST " + JSON.stringify({ readable, restOffsetPx, restTargetPx, room: r2(room), extent: r2(extent), effective, panMinVisiblePx: PAN_MIN_VISIBLE_PX, laterScrollLeft: later.scrollLeft, laterPanX: later.panX }));
			expect(live.worstNote, "mid-gesture the ink stays within 2 note px of its words").toBeLessThanOrEqual(INK_LIVE_NOTE_PX);
		} finally { await page.close(); }
	}, 180_000);
}

it("RLL turned off in session: the page is at the pane's left edge after a pinch out to 10%", async () => {
	const { page, errors, mounted } = await open(true, "toggle");
	try {
		const centre = mounted.pane.left + mounted.pane.width / 2, cy = mounted.natural.textCy as number;
		const on = await call(page, "pinch", 0.5, 8, centre, cy, "rll-on") as any[];
		const settledOn = on.at(-1);
		expect(settledOn.columnLocal, "premise: the setting is on and a column was measured").not.toBe(null);
		const toggled = await call(page, "setReadable", false) as any;
		const out = await call(page, "pinch", 0.1, 12, centre, cy, "rll-off-out") as any[];
		expect(errors).toEqual([]);
		const rest = out.at(-1);
		// eslint-disable-next-line no-console
		console.log("RLL-OFF " + JSON.stringify({
			onColumnLocal: settledOn.columnLocal, onLeftEdge: r2(settledOn.contentLeft - settledOn.viewLeft),
			toggledColumnLocal: toggled.after.columnLocal, toggledLeftEdge: r2(toggled.after.contentLeft - toggled.after.viewLeft),
			toggledSizerTransform: toggled.after.sizerTransform, toggledPanX: toggled.after.panX,
			restK: rest.k, restColumnLocal: rest.columnLocal, restLeftEdge: r2(rest.contentLeft - rest.viewLeft),
			restPanX: rest.panX, restScrollLeft: rest.scrollLeft, restSizerTransform: rest.sizerTransform,
		}));
		expect(rest.k, "premise: the pinch really reached 10%").toBeCloseTo(0.1, 2);
		expect(Math.abs(rest.contentLeft - rest.viewLeft),
			`the page is at the pane's left edge with the setting off (content ${rest.contentLeft}, pane ${rest.viewLeft})`).toBeLessThanOrEqual(1);
		expect(Math.abs(rest.panX), `no pan stands at the rest (panX ${rest.panX})`).toBeLessThanOrEqual(0.5);
		expect(rest.scrollLeft, "and nothing is scrolled into its room").toBe(0);
	} finally { await page.close(); }
}, 180_000);

it("RLL turned off with no prior gesture: the page is at the pane's left edge after a pinch out to 10%", async () => {
	const { page, errors, mounted } = await open(true, "nogesture");
	try {
		const centre = mounted.pane.left + mounted.pane.width / 2, cy = mounted.natural.textCy as number;
		const toggled = await call(page, "setReadable", false) as any;
		const out = await call(page, "pinch", 0.1, 12, centre, cy, "nogesture-out") as any[];
		expect(errors).toEqual([]);
		const rest = out.at(-1);
		// eslint-disable-next-line no-console
		console.log("S115B " + JSON.stringify({
			varBefore: toggled.varBefore, varAfter: toggled.varAfter,
			toggledLeftEdge: r2(toggled.after.contentLeft - toggled.after.viewLeft), toggledColumnLocal: toggled.after.columnLocal,
			restK: rest.k, restLeftEdge: r2(rest.contentLeft - rest.viewLeft), restColumnLocal: rest.columnLocal,
			restPanX: rest.panX, restScrollLeft: rest.scrollLeft,
		}));
		expect(rest.k, "premise: the pinch really reached 10%").toBeCloseTo(0.1, 2);
		expect(Math.abs(rest.contentLeft - rest.viewLeft),
			`the page is at the pane's left edge with the setting off (content ${rest.contentLeft}, pane ${rest.viewLeft})`).toBeLessThanOrEqual(1);
		expect(Math.abs(rest.panX), `no pan stands at the rest (panX ${rest.panX})`).toBeLessThanOrEqual(0.5);
		expect(rest.scrollLeft, "and nothing is scrolled into its room").toBe(0);
	} finally { await page.close(); }
}, 180_000);

it("fresh empty note with RLL off from the start: the page is at the pane's left edge after a pinch out to 10%", async () => {
	const { page, errors, mounted } = await open(false, "empty", 0, true);
	try {
		const centre = mounted.pane.left + mounted.pane.width / 2, cy = mounted.natural.textCy as number;
		const out = await call(page, "pinch", 0.1, 12, centre, cy, "empty-out") as any[];
		expect(errors).toEqual([]);
		const rest = out.at(-1), start = mounted.natural;
		// eslint-disable-next-line no-console
		console.log("S115C " + JSON.stringify({
			startColumnLocal: start.columnLocal, startLeftEdge: r2(start.contentLeft - start.viewLeft),
			restK: rest.k, restColumnLocal: rest.columnLocal, restLeftEdge: r2(rest.contentLeft - rest.viewLeft),
			restPanX: rest.panX, restScrollLeft: rest.scrollLeft, restSizerTransform: rest.sizerTransform,
		}));
		expect(rest.k, "premise: the pinch really reached 10%").toBeCloseTo(0.1, 2);
		expect(Math.abs(rest.contentLeft - rest.viewLeft),
			`the page is at the pane's left edge with the setting off (content ${rest.contentLeft}, pane ${rest.viewLeft})`).toBeLessThanOrEqual(1);
		expect(Math.abs(rest.panX), `no pan stands at the rest (panX ${rest.panX})`).toBeLessThanOrEqual(0.5);
		expect(rest.scrollLeft, "and nothing is scrolled into its room").toBe(0);
	} finally { await page.close(); }
}, 180_000);

it("fresh empty note with RLL off from the start, repeat arm: the page is at the pane's left edge after a pinch out to 10%", async () => {
	const { page, errors, mounted } = await open(false, "empty", 0, true);
	try {
		const centre = mounted.pane.left + mounted.pane.width / 2, cy = mounted.natural.textCy as number;
		const out = await call(page, "pinch", 0.1, 12, centre, cy, "empty-out") as any[];
		expect(errors).toEqual([]);
		const rest = out.at(-1), start = mounted.natural;
		// eslint-disable-next-line no-console
		console.log("S115C " + JSON.stringify({
			startColumnLocal: start.columnLocal, startLeftEdge: r2(start.contentLeft - start.viewLeft),
			restK: rest.k, restColumnLocal: rest.columnLocal, restLeftEdge: r2(rest.contentLeft - rest.viewLeft),
			restPanX: rest.panX, restScrollLeft: rest.scrollLeft, restSizerTransform: rest.sizerTransform,
		}));
		expect(rest.k, "premise: the pinch really reached 10%").toBeCloseTo(0.1, 2);
		expect(Math.abs(rest.contentLeft - rest.viewLeft),
			`the page is at the pane's left edge with the setting off (content ${rest.contentLeft}, pane ${rest.viewLeft})`).toBeLessThanOrEqual(1);
		expect(Math.abs(rest.panX), `no pan stands at the rest (panX ${rest.panX})`).toBeLessThanOrEqual(0.5);
		expect(rest.scrollLeft, "and nothing is scrolled into its room").toBe(0);
	} finally { await page.close(); }
}, 180_000);

it("RLL off: the page is never inset, at any zoom", async () => {
	const { page, errors, mounted } = await open(false, "zoom");
	try {
		const centre = mounted.pane.left + mounted.pane.width / 2, cy = mounted.natural.textCy as number;
		const reads: any[] = [await call(page, "insetRead", "start-100") as any];
		for (const to of [0.5, 0.25, 0.1]) {
			await call(page, "pinch", to, 10, centre, cy, "z-" + to);
			reads.push(await call(page, "insetRead", "at-" + to) as any);
			await call(page, "resizePane", 0);
			reads.push(await call(page, "insetRead", "after-refresh-" + to) as any);
		}
		expect(errors).toEqual([]);
		// eslint-disable-next-line no-console
		console.log("INSET " + JSON.stringify(reads));
		const start = reads[0];
		expect(start.contentW, "premise: the page fills its scroller with the setting off").toBeGreaterThanOrEqual(start.clientWidth - 2);
		expect(start.columnInset === null || start.columnInset === false, "premise: not inset at 100%").toBe(true);
		for (const r of reads) {
			expect(r.columnInset === null || r.columnInset === false,
				`${r.tag}: the page became inset by zooming out (line ${r.lineBox}, scroller ${r.clientWidth}, k ${r.k})`).toBe(true);
			expect(r.marginVar === "" || Number.parseFloat(r.marginVar) <= 0.5,
				`${r.tag}: a centring margin was written with the setting off (${r.marginVar})`).toBe(true);
			expect(Math.abs(r.sizerLeft - r.scrollerLeft),
				`${r.tag}: the page sits right of the pane's left edge by ${r2(r.sizerLeft - r.scrollerLeft)} px`).toBeLessThanOrEqual(1);
		}
	} finally { await page.close(); }
}, 180_000);

it("RLL off: a takeover while zoomed out does not make the page inset", async () => {
	const { page, errors, mounted } = await open(false, "takeover");
	try {
		const centre = mounted.pane.left + mounted.pane.width / 2, cy = mounted.natural.textCy as number;
		const reads: any[] = [];
		for (const to of [0.25, 0.1]) {
			await call(page, "pinch", to, 10, centre, cy, "tk-" + to);
			reads.push(await call(page, "insetRead", "before-takeover-" + to) as any);
			reads.push(await call(page, "retakeover", "after-takeover-" + to) as any);
		}
		expect(errors).toEqual([]);
		// eslint-disable-next-line no-console
		console.log("S119T " + JSON.stringify(reads));
		for (const r of reads) {
			expect(r.marginVar === "" || Number.parseFloat(r.marginVar) <= 0.5,
				`${r.tag}: a centring margin was written with the setting off (${r.marginVar})`).toBe(true);
			expect(Math.abs(r.sizerLeft - r.scrollerLeft),
				`${r.tag}: the page sits right of the pane's left edge by ${r2(r.sizerLeft - r.scrollerLeft)} px`).toBeLessThanOrEqual(1);
		}
	} finally { await page.close(); }
}, 180_000);

it("a theme that centres its own lines keeps the column at its 100% inset after every zoom-out under the canvas", async () => {
	const { page, errors, mounted, n } = await open(true, "own-lines", undefined, true);
	try {
		const on = await call(page, "canvasOn") as any;
		expect(on.k, "premise: 100% at the start").toBeCloseTo(1, 3);
		const home = on.lineLeft - on.viewLeft;
		expect(home, "premise: the column is inset from the pane's left edge").toBeGreaterThan(8);
		const c = mounted.pane.left + mounted.pane.width / 2, cy = on.textCy as number;
		const rows: any[] = [];
		for (const to of [0.5, 0.3]) {
			await call(page, "pinch", to, 30, c, cy, "pinch-" + to);
			const later = await call(page, "later", 400, "later-" + to) as any;
			const left = later.lineLeft - later.viewLeft, expected = home * later.k;
			rows.push({ to, k: later.k, ownLines: later.ownLines, left: r2(left), expected: r2(expected), panX: later.panX, scrollLeft: later.scrollLeft });
			expect(later.k, "premise: the pinch landed near its target").toBeCloseTo(to, 1);
			expect(Math.abs(left - expected), `after the lift at ${to}: the column's left edge is its 100% inset scaled (${r2(expected)}), not the centre of the widened box (read ${r2(left)})`).toBeLessThanOrEqual(1);
		}
		console.log("RLLFOCAL-OWNLINES " + JSON.stringify({ home: r2(home), rows }));
		record.push({ arm: "own-lines", home: r2(home), rows });
		expect(errors).toEqual([]);
	} finally { await page.close(); }
}, 300_000);

it("the inline title takes the same frozen inset as the lines after every zoom-out", async () => {
	const { page, errors, mounted } = await open(true, "title-freeze", undefined, true, true);
	try {
		await call(page, "canvasOn");
		const at100 = await call(page, "titleRead", "pinch-100") as any;
		expect(at100.k, "premise: 100% at the start").toBeCloseTo(1, 3);
		expect(at100.titleLeft, "premise: the rig mounted an inline title as a sizer child").not.toBeNull();
		const rows: any[] = [at100];
		expect(Math.abs(at100.titleLeft - at100.lineLeft), `premise at 100%: title and line start together within the theme's own padding (title ${at100.titleLeft}, line ${at100.lineLeft})`).toBeLessThanOrEqual(8);
		const c = mounted.pane.left + mounted.pane.width / 2, cy = (await call(page, "sample", "cy") as any).textCy as number;
		for (const to of [0.25, 0.15]) {
			await call(page, "pinch", to, 30, c, cy, "pinch-" + to);
			await call(page, "later", 400, "later-" + to);
			const r = await call(page, "titleRead", "read-" + to) as any;
			rows.push(r);
			expect(r.k, "premise: the pinch landed near its target").toBeCloseTo(to, 1);
			if (THEME !== "default") expect(r.ownLinesClass, "premise: the own-lines freeze is in force under this theme").toBe(true);
			expect(Math.abs(r.titleLeft - r.lineLeft), `after the lift at ${to}: the title's left edge is the first line's (title ${r.titleLeft}, line ${r.lineLeft})`).toBeLessThanOrEqual(1);
		}
		// eslint-disable-next-line no-console
		console.log("RLLFOCAL-TITLE " + JSON.stringify(rows));
		record.push({ arm: "title-freeze", rows });
		expect(errors).toEqual([]);
	} finally { await page.close(); }
}, 300_000);
