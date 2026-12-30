export const BEHIND_PAGE = String.raw`
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { history, undo as historyUndo } from "@codemirror/commands";
import { Platform, TFile } from "obsidian";
import { inlineInk, inkOverlayExtension, overlayForPath, overlayForActiveEditor, setInlineTool, setInlineLassoMode, setScrollExpansionEnabled, setShapeSnap, setInkSizeMult } from "../../src/inline/InkOverlay";
import { setInkColorHex } from "../../src/ink/InkColor";
import { setPenInk } from "../../src/inline/PenInk";
import { setAutoAttach } from "../../src/inline/AutoAttach";
import { noteToVisual, visualToNote } from "../../src/inline/ZoomScale";
import { PageStore } from "../../src/persistence/PageStore";
import { insertNoteImages, applyImageChange } from "../../src/images/NoteImageStore";
import { registerPictureEvents } from "../../src/images/NoteImageInsert";
import { tie, isRide } from "../../src/images/NoteImageFollow";
import { attachEmbedInkOnceReady, embedInkChanged, initEmbedImages, initEmbedInkFontRef, initEmbedInkRefresh } from "../../src/inline/EmbedInk";
import { armPrintSwap, embedInkPrintSwaps, initEmbedInkPrintPaper } from "../../src/inline/EmbedInkPrint";
import { armMobileExport } from "../../src/inline/EmbedInkMobileExport";
import { onInkChanged } from "../../src/inline/InkEvents";
import { AutoSvgCopy } from "../../src/export/AutoSvgCopy";
import { svgCopyHost } from "../../src/export/AutoSvgCopyHost";
import HandwritingPlugin from "../../src/main";
import { parsePage, serializePage, emptyPage } from "../../src/model/PageData";
import { installObsidianDom } from "./obsidianDom";
import { editorInfoField } from "./iphoneObsidianStub";

Object.assign(Platform, { isMobile: false, isDesktop: true, isIosApp: false, isDesktopApp: true, isMobileApp: false, isPhone: false, isWin: true });
installObsidianDom();
SVGElement.prototype.setCssStyles ??= HTMLElement.prototype.setCssStyles;

const HOME = ".handwriting";
const ids = new Map(), sidecars = new Map();
const save = (id, page) => { sidecars.set(id, serializePage(page)); };
inlineInk.attachHost({ readPageId: p => ids.get(p) ?? null, claimId: async (p, id) => { ids.set(p, id); return { pageId: id }; },
	loadSidecar: async id => (sidecars.has(id) ? parsePage(sidecars.get(id), id) : null), scheduleSidecar: save, scheduleSidecarNow: async (id, p) => save(id, p), notify: () => {} });

const dirs = new Set([HOME]), files = new Map();
const get = (p) => { const v = files.get(p); if (v === undefined) throw Object.assign(new Error("missing"), { code: "ENOENT" }); return v; };
const adapter = {
	async exists(p) { return files.has(p) || dirs.has(p); },
	async read(p) { const v = get(p); if (typeof v !== "string") throw Error("binary"); return v; },
	async readBinary(p) { const v = get(p); if (typeof v === "string") throw Error("text"); return v.slice(0); },
	async write(p, s) { files.set(p, s); },
	async appendBinary(p, s) { files.set(p, s.slice(0)); },
	async rename(p, q) { files.set(q, get(p)); files.delete(p); },
	async remove(p) { files.delete(p); },
	async mkdir(p) { dirs.add(p); },
	async stat(p) { return files.has(p) || dirs.has(p) ? { mtime: 123 } : null; },
	async list(p) { const child = (s) => s.slice(0, s.lastIndexOf("/")) === p; return { files: [...files.keys()].filter(child), folders: [...dirs].filter(child) }; },
};
const events = new Map(), commands = new Map();
const noteFile = Object.assign(new TFile(), { path: "behind.md", extension: "md", basename: "behind", name: "behind.md" });
const created = [];
const app = { vault: { adapter, getFileByPath: p => (p === noteFile.path ? noteFile : null), getAbstractFileByPath: p => (p === noteFile.path ? noteFile : null),
		async create(p, text) { files.set(p, text); created.push({ path: p, text }); return { path: p }; } },
	workspace: { on(name, cb) { events.set(name, [...(events.get(name) ?? []), cb]); return {}; }, getActiveFile: () => noteFile, get activeEditor() { return rig ? { editor: rig.editor, file: noteFile } : null; } },
	metadataCache: { on() {} }, commands: { executeCommandById: () => false } };
const store = new PageStore(app);
const plugin = Object.assign(Object.create(HandwritingPlugin.prototype), { app, settings: { colorSizeCommands: false, devDiagnostics: false }, gatedCommandDefs: new Map(),
	registerEvent() {}, register() {}, addCommand(c) { commands.set(c.id, c); return c; } });
registerPictureEvents(plugin, inlineInk, overlayForActiveEditor);
plugin.registerCommands({});
initEmbedInkRefresh(p => inlineInk.strokes(p));
initEmbedInkFontRef(p => inlineInk.fontRefPx(p));
initEmbedInkPrintPaper(() => undefined);
initEmbedImages(plugin, inlineInk);
onInkChanged(p => embedInkChanged(p));
armPrintSwap(window);

const frame = () => new Promise(r => requestAnimationFrame(() => r()));
const settle = async (n = 8) => { for (let i = 0; i < n; i++) await frame(); };
const round3 = (v) => Math.round(v * 1000) / 1000;
const rectOf = (r) => ({ left: round3(r.left), top: round3(r.top), right: round3(r.right), bottom: round3(r.bottom), width: round3(r.width), height: round3(r.height) });
let rig = null;

function toScreen(w) {
	const { overlay } = rig, edge = overlay.container.getBoundingClientRect(), k = overlay.cssScale, s = overlay.camera.worldToScreen(w.x, w.y);
	return { x: edge.left + overlay.inkInputPanX() + noteToVisual(s.x, k), y: edge.top + overlay.inkInputPanY() + noteToVisual(s.y, k) };
}
function toWorld(p) {
	const { overlay } = rig, edge = overlay.container.getBoundingClientRect(), k = overlay.cssScale;
	return overlay.camera.screenToWorld(visualToNote(p.x - edge.left - overlay.inkInputPanX(), k), visualToNote(p.y - edge.top - overlay.inkInputPanY(), k));
}
async function pngBytes(color, w = 16, h = 16) {
	const c = document.createElement("canvas"); c.width = w; c.height = h; const g = c.getContext("2d"); g.fillStyle = color; g.fillRect(0, 0, w, h);
	const blob = await new Promise(r => c.toBlob(r, "image/png"));
	return blob.arrayBuffer();
}
const info = () => rig.view.state.field(editorInfoField);
function frames() {
	const { overlay, view } = rig, out = [];
	for (const el of view.dom.querySelectorAll(".handwriting-note-image")) {
		const under = el.closest(".handwriting-picture-behind");
		out.push({ behind: !!under && under.parentElement === view.scrollDOM, inInkLayer: !!overlay.inkLayer && overlay.inkLayer.contains(el), drawn: !!el.querySelector("canvas, img"),
			canvas: !!el.querySelector("canvas"), img: !!el.querySelector("img"),
			missing: el.classList.contains("is-missing"), rect: rectOf(el.getBoundingClientRect()) });
	}
	return out;
}
function frameOf(id) {
	const image = inlineInk.images(rig.path).find(i => i.id === id);
	if (!image) return null;
	const a = toScreen({ x: image.x, y: image.y }), all = frames();
	let best = null, d = 1e9;
	for (const f of all) { const e = Math.abs(f.rect.left - a.x) + Math.abs(f.rect.top - a.y); if (e < d) { d = e; best = f; } }
	return best ? { ...best, off: round3(d), image } : null;
}

window.activeWindow = window;
window.activeDocument = document;

window.B = {
	async mount(o) {
		setPenInk(true); setScrollExpansionEnabled(o.canvas !== false); setInlineTool("pen"); setInlineLassoMode(false); setShapeSnap(false); setAutoAttach(false);
		setInkColorHex("pen", "#2f6de0"); setInkSizeMult("pen", 3);
		const path = noteFile.path, pageId = "5c1d2a47-0b6e-4f39-9a83-2e7f6c1b9d04";
		ids.set(path, pageId);
		if (!sidecars.has(pageId)) { const page = emptyPage(pageId); page.surface = "inline"; sidecars.set(pageId, serializePage(page)); }
		const pane = document.body.appendChild(document.createElement("div"));
		pane.className = "markdown-source-view mod-cm6 is-live-preview";
		pane.style.cssText = "position:relative;width:" + o.paneW + "px;height:" + o.paneH + "px;overflow:hidden;background:" + o.background + ";color:" + o.color;
		const editor = {};
		const view = new EditorView({ parent: pane, state: EditorState.create({ doc: o.text, extensions: [history(), EditorView.lineWrapping,
			editorInfoField.init(() => ({ app, file: noteFile, editor })), inkOverlayExtension(),
			EditorView.theme({ "&": { width: o.paneW + "px", height: o.paneH + "px" }, ".cm-scroller": { overflowY: "auto" },
				".cm-content": o.content ?? { fontFamily: "monospace", fontSize: "16px", lineHeight: "24px", fontWeight: "700", padding: "0 0 0 20px", caretColor: "transparent" } })] }) });
		await settle(12);
		const overlay = overlayForPath(path);
		if (!overlay) throw new Error("no overlay for " + path);
		for (let i = 0; i < 90 && !inlineInk.isLoaded(path); i++) await frame();
		for (let i = 0; i < 90 && !overlay.lineAnchors?.sig; i++) await frame();
		await settle(6);
		rig = { pane, view, overlay, path, pageId, editor };
		return { canvas: overlay.canvasModeOn(), loaded: inlineInk.isLoaded(path), commands: [...commands.keys()].filter(k => /picture|text/.test(k)) };
	},
	async picture(p) {
		const { overlay, path } = rig, rec = inlineInk.record(path);
		const bytes = await pngBytes(p.color);
		const op = insertNoteImages(inlineInk, rec.historyIdentity, store, [{ image: { id: p.id, x: p.x, y: p.y, width: p.w, height: p.h, z: 0 }, bytes }], true);
		if (!op) throw new Error("picture refused " + p.id);
		if (typeof p.z === "number") {
			const now = inlineInk.images(path).find(i => i.id === p.id);
			if (now.z !== p.z && !applyImageChange(rec, { before: [now], after: [{ ...now, z: p.z }] })) throw new Error("depth refused " + p.id);
			inlineInk.save(path);
		}
		overlay.updateExtent(true); overlay.scheduleRepaint(); overlay.repaintPath(path);
		for (let i = 0; i < 120; i++) { await frame(); const f = frameOf(p.id); if (f && f.drawn && f.off < 1) break; }
		await settle(4);
		return frameOf(p.id);
	},
	frames, frameOf,
	images() { return inlineInk.images(rig.path).map(i => ({ ...i })); },
	screen(w) { return toScreen(w); },
	world(p) { return toWorld(p); },
	settle,
	stack() {
		const { overlay, view } = rig, sc = view.scrollDOM, box = sc.querySelector(":scope > .handwriting-picture-behind");
		const kids = [...sc.children], content = sc.querySelector(":scope > .cm-content");
		const band = box?.firstElementChild ?? null, root = band?.firstElementChild ?? null;
		const cs = box ? getComputedStyle(box) : null;
		return { box: !!box, index: box ? kids.indexOf(box) : -1, contentIndex: kids.indexOf(content), overlayIndex: kids.indexOf(overlay.container),
			zIndex: cs?.zIndex ?? null, opacity: cs?.opacity ?? null, position: cs?.position ?? null, pointerEvents: cs?.pointerEvents ?? null,
			band: band ? band.getAttribute("style") : null, root: root ? root.style.transform : null,
			inkBand: overlay.container.getAttribute("style"), inkLayer: overlay.inkLayer.style.transform,
			inkLayerRect: rectOf(overlay.inkLayer.getBoundingClientRect()), rootRect: root ? rectOf(root.getBoundingClientRect()) : null,
			scroll: { left: sc.scrollLeft, top: sc.scrollTop, width: sc.scrollWidth, height: sc.scrollHeight, clientW: sc.clientWidth, clientH: sc.clientHeight },
			previewing: !!overlay.pinchPreview, scale: overlay.cssScale, pinch: overlay.pinchScaleNow };
	},
	sample() {
		const s = this.stack();
		return { frames: frames(), inkLayer: s.inkLayer, root: s.root, inkBand: s.inkBand, band: s.band, inkLayerRect: s.inkLayerRect, rootRect: s.rootRect, previewing: s.previewing, scale: s.scale, pinch: s.pinch };
	},
	record() {
		const { overlay, view } = rig, rows = [];
		rig.recording = rows;
		const step = () => {
			if (rig.recording !== rows) return;
			const box = view.scrollDOM.querySelector(":scope > .handwriting-picture-behind"), band = box?.firstElementChild ?? null, root = band?.firstElementChild ?? null;
			const c = overlay.container.style, b = band?.style;
			const fs = frames();
			rows.push({ inkLayer: overlay.inkLayer.style.transform, root: root ? root.style.transform : null,
				inkBand: [c.left, c.top, c.width, c.height, c.transform].join(" "), band: b ? [b.left, b.top, b.width, b.height, b.transform].join(" ") : null,
				inkLayerRect: rectOf(overlay.inkLayer.getBoundingClientRect()), rootRect: root ? rectOf(root.getBoundingClientRect()) : null,
				behind: fs.find(f => f.behind)?.rect ?? null, front: fs.find(f => f.inInkLayer)?.rect ?? null,
				previewing: !!overlay.pinchPreview, scale: overlay.cssScale, pinch: overlay.pinchScaleNow });
			requestAnimationFrame(step);
		};
		requestAnimationFrame(step);
	},
	recorded() { const rows = rig.recording ?? []; rig.recording = null; return rows; },
	touch(type, id, x, y, isPrimary) {
		const target = document.elementFromPoint(x, y);
		target?.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: "touch", pointerId: id, isPrimary, clientX: x, clientY: y, buttons: type === "pointerup" ? 0 : 1, width: 8, height: 8 }));
	},
	frame,
	strokes() { return inlineInk.strokes(rig.path).map(s => ({ id: s.id, bbox: s.bbox, n: s.points.length, first: s.points[0], anchor: s.lineAnchor ?? null, shown: rig.overlay.lineAnchors.shownOne(s)?.bbox ?? null, screen: toScreen({ x: s.points[0].x, y: s.points[0].y }) })); },
	strokesJson() { return JSON.stringify(inlineInk.strokes(rig.path).map(s => ({ ...s, lineAnchor: undefined }))); },
	scales() { const o = rig.overlay; return { fontZoom: o.fontZoom, fontRef: inlineInk.fontRefPx(rig.path), scale: o.scale, cssScale: o.cssScale, sig: o.lineAnchors?.sig ?? null, cam: o.camera.snapshot, docTop: rig.view.documentTop, lb: [1, 2, 3, 4].map(n => rig.view.lineBlockAt(rig.view.state.doc.line(n).from).top), scaleY: rig.view.scaleY }; },
	selection() { const s = rig.overlay.selection; return { strokes: [...(s.strokeIds ?? [])], images: [...(s.imageIds ?? [])] }; },
	bounds() { const b = rig.overlay.selection.isEmpty ? null : rig.overlay.selectionBounds(); return b ? { box: b, from: toScreen({ x: b.x, y: b.y }), to: toScreen({ x: b.x + b.width, y: b.y + b.height }) } : null; },
	contact(x, y) { return rig.overlay.selectionContactAt(toWorld({ x, y }), "pen"); },
	async exportSvg() {
		const c = commands.get("export-ink-svg"), from = created.length;
		if (!c || !c.checkCallback(true)) return { offered: false, made: [] };
		c.checkCallback(false);
		for (let i = 0; i < 60 && created.length === from; i++) await frame();
		return { offered: true, made: created.slice(from) };
	},
	async autoSvg() {
		const from = created.length, pageId = rig.pageId;
		const host = { ...svgCopyHost(plugin, () => true), pageIdForPath: p => ids.get(p) ?? null, landedStamp: () => "stamp-1", hasQueuedWrite: () => false,
			watchPens() {}, pensDown: () => false, untilPensUp: async () => {}, loadOwed: () => null, saveOwed() {},
			stat: async p => (files.has(p) ? { mtime: 123, size: String(files.get(p)).length } : null) };
		const copier = new AutoSvgCopy(host);
		copier.markOwed(pageId);
		await copier.quit();
		const owed = copier.isOwed(pageId);
		copier.dispose();
		return { owed, made: created.slice(from) };
	},
	caret() { return rig.view.state.selection.main.head; },
	doc() { return rig.view.state.doc.toString(); },
	posAt(x, y) { return rig.view.posAtCoords({ x, y }); },
	coords(pos) { const c = rig.view.coordsAtPos(pos); return c ? rectOf(c) : null; },
	lineRect(n) { const el = rig.view.contentDOM.querySelectorAll(".cm-line")[n]; return el ? rectOf(el.getBoundingClientRect()) : null; },
	async type(pos, text) { rig.view.dispatch({ changes: { from: pos, insert: text }, userEvent: "input.type" }); await settle(10); return rig.view.state.doc.toString(); },
	tool(name) { setInlineLassoMode(name === "lasso"); if (name !== "lasso") setInlineTool(name); },
	pick(strokeIds, imageIds) { rig.overlay.selection.selectExactly(strokeIds, imageIds); rig.overlay.redrawSelectionUI(); rig.overlay.refreshStrip(); return this.selection(); },
	autoAttach(on) { setAutoAttach(on); },
	menu(run) {
		const rows = new Map(), i = info();
		const menu = { addItem(add) { let title = ""; add({ setTitle(v) { title = v; return this; }, setIcon() { return this; }, setSection() { return this; }, onClick(fn) { rows.set(title, fn); return this; } }); return this; } };
		for (const cb of events.get("editor-menu") ?? []) cb(menu, i.editor, i);
		if (run !== undefined) { const fn = rows.get(run); if (!fn) return { rows: [...rows.keys()], ran: false }; fn(); return { rows: [...rows.keys()], ran: true }; }
		return { rows: [...rows.keys()], ran: false };
	},
	command(id, run) {
		const c = commands.get(id), i = info();
		if (!c) return { registered: false, name: null, offered: false };
		const offered = !!c.editorCheckCallback?.(true, i.editor, i);
		if (run && offered) c.editorCheckCallback(false, i.editor, i);
		return { registered: true, name: c.name, offered };
	},
	commandNames() { return [...commands.values()].map(c => ({ id: c.id, name: c.name })); },
	async undo() { const done = historyUndo(rig.view); await settle(8); return done; },
	undoEditor() { return historyUndo(rig.view); },
	attach() { return rig.overlay.attachSelected(); },
	ties() {
		return inlineInk.attachments(rig.path).map(a => { const t = tie(a); return t ? (isRide(t) ? { kind: "ride", id: t.id, image: t.target.image, strokes: t.strokeIds } : { kind: "pin", id: t.id, image: t.image }) : { kind: "line", id: a.id, strokes: a.strokeIds ?? [] }; });
	},
	async saved() {
		inlineInk.save(rig.path);
		for (let i = 0; i < 40; i++) await frame();
		const raw = sidecars.get(rig.pageId) ?? null, page = raw ? JSON.parse(raw) : null;
		return { raw, images: page?.images ?? null, strokes: page ? JSON.stringify(page.strokes) : null, files: [...files.keys()] };
	},
	async snip() {
		const r = await rig.overlay.snipSelection();
		if (!r.ok) return { ok: false, reason: r.reason };
		let s = ""; for (const b of r.bytes) s += String.fromCharCode(b);
		return { ok: true, png: btoa(s), bounds: rig.overlay.selectionBounds() };
	},
	async render(kind, o) {
		const path = rig.path, text = rig.view.state.doc.toString(), lines = text.split("\n");
		const host = document.body.appendChild(document.createElement("div"));
		host.className = kind === "pdf" ? "print" + (o.cls ? " " + o.cls : "") : "rendered-host";
		host.style.cssText = (kind === "pdf" ? "width:" + o.width + "px;" : "position:absolute;left:" + o.left + "px;top:" + o.top + "px;width:" + o.width + "px;height:" + o.height + "px;overflow:hidden;") + "background:" + o.background + ";color:" + o.color;
		let root;
		if (kind === "embed") {
			const outer = host.appendChild(document.createElement("div")); outer.className = "markdown-preview-view markdown-rendered";
			outer.appendChild(document.createElement("p")).textContent = "The note that embeds it.";
			const span = outer.appendChild(document.createElement("div")); span.className = "internal-embed markdown-embed inline-embed is-loaded";
			const content = span.appendChild(document.createElement("div")); content.className = "markdown-embed-content";
			root = content.appendChild(document.createElement("div")); root.className = "markdown-preview-view markdown-rendered";
		} else {
			root = host.appendChild(document.createElement("div")); root.className = "markdown-preview-view markdown-rendered";
		}
		root.style.font = "700 16px/24px monospace";
		if (kind === "reading" || kind === "print") root.style.cssText += ";height:" + o.height + "px;overflow:auto";
		const sizer = kind === "reading" || kind === "print" ? root.appendChild(document.createElement("div")) : root;
		if (sizer !== root) sizer.className = "markdown-preview-sizer markdown-preview-section";
		const els = [];
		lines.forEach((line, n) => {
			const el = sizer.appendChild(document.createElement("div")); el.className = "el-p";
			const p = el.appendChild(document.createElement("p")); p.textContent = line || "\u00a0"; p.style.margin = "0";
			els.push({ el, n });
		});
		const ctxOf = (n) => ({ sourcePath: path, getSectionInfo: () => ({ lineStart: n, lineEnd: n, text }) });
		for (const { el, n } of els) attachEmbedInkOnceReady(el, root, path, () => inlineInk.strokes(path), ctxOf(n));
		for (let i = 0; i < 90; i++) { await frame(); if (root.querySelector(":scope > canvas.handwriting-embed-ink, :scope > svg.handwriting-embed-ink")) break; }
		await settle(30);
		rig.rendered = { kind, host, root };
		return this.rendered();
	},
	async printOn() { window.dispatchEvent(new Event("beforeprint")); await settle(6); return this.rendered(); },
	async printOff() { window.dispatchEvent(new Event("afterprint")); await settle(6); return this.rendered(); },
	rendered() {
		const { root, host } = rig.rendered;
		const shown = (e) => { const r = e.getBoundingClientRect(); return getComputedStyle(e).display !== "none" && r.width > 0 && r.height > 0; };
		const under = [...host.querySelectorAll(".handwriting-picture-behind")].map(e => { const cs = getComputedStyle(e), layer = e.previousElementSibling; return { tag: e.tagName.toLowerCase(), rect: rectOf(e.getBoundingClientRect()), shown: shown(e),
			zIndex: cs.zIndex, opacity: cs.opacity, position: cs.position, pointerEvents: cs.pointerEvents, images: e.querySelectorAll("image").length, canvases: e.querySelectorAll("canvas").length,
			in: e.parentElement === root ? "root" : e.parentElement.className, isolation: getComputedStyle(e.parentElement).isolation,
			after: layer ? layer.tagName.toLowerCase() + "." + (layer.getAttribute("class") ?? "") : null, layerRect: layer ? rectOf(layer.getBoundingClientRect()) : null }; });
		const ink = [...host.querySelectorAll("canvas.handwriting-embed-ink, svg.handwriting-embed-ink, svg.handwriting-embed-ink-strip")].map(e => ({ tag: e.tagName.toLowerCase(), cls: e.getAttribute("class"), rect: rectOf(e.getBoundingClientRect()),
			shown: shown(e), images: e.querySelectorAll("image").length, paths: e.querySelectorAll("path").length }));
		const first = root.querySelector("p");
		return { host: rectOf(host.getBoundingClientRect()), root: rectOf(root.getBoundingClientRect()), under, ink, firstLine: first ? rectOf(first.getBoundingClientRect()) : null };
	},
	armMobile() { Object.assign(Platform, { isMobile: true, isMobileApp: true, isDesktop: false, isDesktopApp: false }); return !!armMobileExport(window); },
	async zoomExport(z) { rig.rendered.host.style.zoom = String(z); await settle(30); return this.rendered(); },
	swaps() { return embedInkPrintSwaps(); },
	phoneString() {
		const { host } = rig.rendered;
		return "<!doctype html><html><head>" + [...document.head.querySelectorAll("style")].map(s => s.outerHTML).join("") + "</head><body class='" + document.body.className + "' style='" + document.body.getAttribute("style") + "'>" + host.outerHTML + "</body></html>";
	},
	platform(o) { Object.assign(Platform, o); },
};
`;
