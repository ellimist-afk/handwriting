import { Compartment, EditorState, RangeSetBuilder, StateField, type Text as Doc } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, lineNumbers, type DecorationSet } from "@codemirror/view";
import { history, undo } from "@codemirror/commands";
import { Platform } from "obsidian";
import { inlineInk, inkOverlayExtension, overlayForPath, setScrollExpansionEnabled, setInlineTool, setRegularNoteZoomEnabled, setInkSizeMult, pickStripColor } from "../../src/inline/InkOverlay";
import { setNoteZoomControlsMode } from "../../src/inline/NoteZoomControlsMode";
import { setPenInk } from "../../src/inline/PenInk";
import { surfaceExtents } from "../../src/inline/SurfaceExtent";
import { computeBBox, type InkStroke } from "../../src/ink/Stroke";
import { insertNoteImages } from "../../src/images/NoteImageStore";
import { imageFrame } from "../../src/images/NoteImageLayer";
import { PageStore } from "../../src/persistence/PageStore";
import { installObsidianDom } from "./obsidianDom";
import { editorInfoField } from "./iphoneObsidianStub";
import { contentOrigin } from "../../src/inline/ContentOrigin";

Object.assign(Platform, { isMobile: false, isDesktop: true, isIosApp: false, isDesktopApp: true, isMobileApp: false, isPhone: false, isWin: true });
installObsidianDom();
const frame = () => new Promise<void>(r => requestAnimationFrame(() => r()));
const settle = async (n = 8) => { for (let i = 0; i < n; i++) await frame(); };
const PATH = "notes/zoom-centre.md";
type Box = { l: number; r: number; t: number; b: number; w: number; h: number };
type Rig = { pane: HTMLElement; view: EditorView; overlay: any; leaf: HTMLElement; theme: string; openInk: string };
let rig: Rig | null = null, pointer = 40;
const errors: string[] = [];
window.addEventListener("error", e => { if (!String(e.message).includes("ResizeObserver loop")) errors.push(String(e.message)); });

const box = (el: Element | null | undefined): Box | null => {
	if (!el) return null;
	const r = el.getBoundingClientRect();
	return { l: r.left, r: r.right, t: r.top, b: r.bottom, w: r.width, h: r.height };
};
const R = (): Rig => { if (!rig) throw new Error("not mounted"); return rig; };

class CalloutWidget extends WidgetType {
	title: string; text: string;
	constructor(title: string, text: string) { super(); this.title = title; this.text = text; }
	eq(o: CalloutWidget) { return o.title === this.title && o.text === this.text; }
	toDOM() {
		const block = document.createElement("div"); block.className = "cm-embed-block cm-callout";
		const callout = block.appendChild(document.createElement("div")); callout.className = "callout";
		const title = callout.appendChild(document.createElement("div")); title.className = "callout-title"; title.textContent = this.title;
		const content = callout.appendChild(document.createElement("div")); content.className = "callout-content";
		content.appendChild(document.createElement("p")).textContent = this.text;
		return block;
	}
}
class TableWidget extends WidgetType {
	rows: string[][];
	constructor(rows: string[][]) { super(); this.rows = rows; }
	eq(o: TableWidget) { return JSON.stringify(o.rows) === JSON.stringify(this.rows); }
	toDOM() {
		const block = document.createElement("div"); block.className = "cm-embed-block cm-table-widget markdown-rendered";
		const body = block.appendChild(document.createElement("table")).appendChild(document.createElement("tbody"));
		for (const row of this.rows) { const tr = body.appendChild(document.createElement("tr")); for (const cell of row) tr.appendChild(document.createElement("td")).textContent = cell; }
		return block;
	}
}
class PictureWidget extends WidgetType {
	src: string; guess: number;
	constructor(src: string, guess: number) { super(); this.src = src; this.guess = guess; }
	eq(o: PictureWidget) { return o.src === this.src; }
	get estimatedHeight() { return this.guess; }
	toDOM() {
		const d = document.createElement("div"); d.className = "internal-embed media-embed image-embed is-loaded";
		const img = d.appendChild(document.createElement("img")); img.src = this.src; img.style.display = "block";
		return d;
	}
}
function blockField(src: string, guess: number) {
	const build = (doc: Doc): DecorationSet => {
		const b = new RangeSetBuilder<Decoration>();
		for (let n = 1; n <= doc.lines; n++) {
			const line = doc.line(n);
			const run = (prefix: string) => { let last = n; while (last < doc.lines && doc.line(last + 1).text.startsWith(prefix)) last++; return last; };
			if (line.text.startsWith("> [!")) {
				const last = run(">");
				const text = Array.from({ length: last - n }, (_, i) => doc.line(n + 1 + i).text.replace(/^>\s?/, "")).join(" ");
				b.add(line.from, doc.line(last).to, Decoration.replace({ widget: new CalloutWidget(line.text.replace(/^> \[![^\]]*\]\s*/, ""), text), block: true }));
				n = last;
			} else if (line.text.startsWith("|")) {
				const last = run("|"), rows: string[][] = [];
				for (let i = n; i <= last; i++) { const t = doc.line(i).text; if (!/^\|\s*-/.test(t)) rows.push(t.split("|").slice(1, -1).map(c => c.trim())); }
				b.add(line.from, doc.line(last).to, Decoration.replace({ widget: new TableWidget(rows), block: true }));
				n = last;
			} else if (line.text === "![[pic.png]]") b.add(line.from, line.to, Decoration.replace({ widget: new PictureWidget(src, guess) }));
		}
		return b.finish();
	};
	return StateField.define<DecorationSet>({ create: s => build(s.doc), update: (v, tr) => (tr.docChanged ? build(tr.state.doc) : v), provide: f => EditorView.decorations.from(f) });
}
async function pictureSrc(): Promise<string> {
	const c = document.createElement("canvas"); c.width = 1600; c.height = 400;
	const g = c.getContext("2d")!; g.fillStyle = "#507090"; g.fillRect(0, 0, 1600, 400);
	const src = c.toDataURL("image/png"), img = new Image(); img.src = src; await img.decode();
	return src;
}

function pictureVault() {
	const files = new Map<string, string | ArrayBuffer>(), dirs = new Set([".handwriting"]);
	const get = (f: string): any => { if (!files.has(f)) throw Object.assign(new Error("missing"), { code: "ENOENT" }); return files.get(f); };
	const adapter = { exists: async (f: string) => files.has(f) || dirs.has(f), read: async (f: string) => get(f), readBinary: async (f: string) => get(f).slice(0),
		write: async (f: string, s: string) => { files.set(f, s); }, appendBinary: async (f: string, s: ArrayBuffer) => { files.set(f, s.slice(0)); },
		rename: async (f: string, to: string) => { files.set(to, get(f)); files.delete(f); }, mkdir: async (f: string) => { dirs.add(f); }, stat: async (f: string) => (files.has(f) || dirs.has(f) ? { mtime: 123 } : null),
		list: async (f: string) => { const child = (s: string) => s.slice(0, s.lastIndexOf("/")) === f; return { files: [...files.keys()].filter(child), folders: [...dirs].filter(child) }; } };
	return { adapter, getFileByPath: () => null, getAbstractFileByPath: () => null };
}
let pictures: PageStore | null = null;

const measureOnce = () => new Promise<string>(r => R().view.requestMeasure({ read: v => [v.scrollDOM.scrollTop, v.contentHeight, v.contentDOM.clientWidth].join(","), write: m => r(m) }));
async function quiet(): Promise<void> {
	await settle(8);
	let prev: string | null = null, same = 0;
	for (let i = 0; i < 40; i++) { await frame(); const m = await measureOnce(); if (m === prev) { if (++same >= 2) break; } else same = 0; prev = m; }
	await settle(16);
}

function column(): Box {
	const { view, theme } = R();
	if (theme === "minimal") return box(contentOrigin(view.contentDOM).line as Element)!;
	const c = box(view.contentDOM)!, g = box(view.scrollDOM.querySelector(".cm-contentContainer > .cm-gutters"));
	if (!g || !(g.w > 0)) return c;
	const l = Math.min(c.l, g.l), r = Math.max(c.r, g.r), t = Math.min(c.t, g.t), b = Math.max(c.b, g.b);
	return { l, r, t, b, w: r - l, h: b - t };
}

function read() {
	const { view, overlay, pane } = R(), s = view.scrollDOM;
	const sr = s.getBoundingClientRect(), scale = sr.width / (s.offsetWidth || 1);
	const page = s.querySelector(".handwriting-regular-page");
	const line = contentOrigin(view.contentDOM).line;
	const left = sr.left + s.clientLeft * scale;
	return {
		k: overlay.pinchScaleNow as number, scale: overlay.cssScale as number, canvas: !!overlay.canvasMode,
		preview: !!overlay.pinchPreview, bounce: !!overlay.bounceState,
		client: { l: left, r: left + s.clientWidth * scale, t: sr.top, b: sr.top + s.clientHeight * scale },
		col: column(), line: box(line as Element), sizer: box(s.querySelector(".cm-sizer")), page: box(page),
		gutter: box(view.dom.querySelector(".cm-gutters")), pane: box(pane),
		scrollLeft: s.scrollLeft, scrollWidth: s.scrollWidth, clientWidth: s.clientWidth, pan: [overlay.panX(), overlay.panY()],
		strokes: inlineInk.strokes(PATH).length, inkSame: JSON.stringify(inlineInk.strokes(PATH)) === R().openInk,
		errors: errors.slice(),
		why: (() => {
			const host = view.dom, layout = overlay.viewportLayout, sizer = s.querySelector(".cm-sizer");
			return { pad: getComputedStyle(s).paddingLeft, centre: overlay.zoomCentre ?? null,
				margin: host.style.getPropertyValue("--handwriting-column-margin-left"), auto: host.style.getPropertyValue("--handwriting-column-auto-left"),
				sizerMargin: sizer ? getComputedStyle(sizer).marginLeft : null, sizerColumn: layout?.sizerColumn ?? null, ownLines: layout?.ownLines ?? null,
				columnLocal: layout?.columnLocal ?? null, columnPad: layout?.columnPad ?? null, columnInner: layout?.columnInner ?? null,
					reserve: overlay.columnGutterReserve ?? null, numbersMove: (view.dom.querySelector(".cm-gutters") as HTMLElement | null)?.style.translate ?? null };
		})(),
	};
}

(window as any).zc = {
	async mount(o: { text: string; theme: "stock" | "minimal"; readable: boolean; gutter: boolean; paneW: number; paneH: number; paneX: number; history?: boolean; lineWidth?: "wide" | "max"; blocks?: boolean; guess?: number; paneClass?: string; pictures?: boolean }) {
		setPenInk(true); setScrollExpansionEnabled(false); setInlineTool("pen"); setRegularNoteZoomEnabled(true);
		pickStripColor("Red", "#ff0000");
		setInkSizeMult("pen", 4);
		inlineInk.attachHost({ readPageId: () => "zoom-centre-page", claimId: async () => ({ pageId: "zoom-centre-page" }), loadSidecar: async () => null,
			scheduleSidecar: () => {}, scheduleSidecarNow: async () => {}, notify: () => {} } as any);
		const leaf = document.body.appendChild(document.createElement("div"));
		leaf.className = "workspace-leaf-content";
		leaf.setAttribute("data-type", "markdown");
		const viewContent = leaf.appendChild(document.createElement("div"));
		viewContent.className = "view-content";
		const pane = viewContent.appendChild(document.createElement("div"));
		pane.className = "markdown-source-view mod-cm6" + (o.readable ? " is-readable-line-width" : "") + (o.lineWidth ? " " + o.lineWidth : "") + (o.paneClass ? " " + o.paneClass : "");
		pane.style.cssText = `position:relative;margin-left:${o.paneX}px;margin-top:40px;width:${o.paneW}px;height:${o.paneH}px;overflow:hidden`;
		const app = { commands: { executeCommandById: () => false }, vault: { getConfig: (k: string) => k === "readableLineLength" ? o.readable : undefined } };
		if (o.pictures) {
			Object.assign(window, { activeWindow: window, activeDocument: document });
			Object.assign(app.vault, pictureVault());
			Object.assign(app, { workspace: { on: () => ({}) }, metadataCache: { on() {} } });
			pictures = new PageStore(app as any);
		}
		const blocks = o.blocks ? blockField(await pictureSrc(), o.guess ?? -1) : [];
		const view = new EditorView({ parent: pane, state: EditorState.create({ doc: o.text, extensions: [EditorView.lineWrapping, o.gutter ? lineNumbers() : [], o.history ? history() : [], blocks,
			editorInfoField.init(() => ({ app, file: { path: PATH }, editor: {} }) as any), inkOverlayExtension(),
			EditorView.theme({ "&": { width: "100%", height: o.paneH + "px" }, ".cm-scroller": { overflowY: "auto", overflowX: "hidden" }, ".cm-content": { fontSize: "16px", lineHeight: "1.5" } })] }) });
		const sizer = document.createElement("div"); sizer.className = "cm-sizer";
		const container = document.createElement("div"); container.className = "cm-contentContainer";
		view.contentDOM.parentElement!.insertBefore(sizer, view.contentDOM); sizer.appendChild(container); container.appendChild(view.contentDOM);
		const g = view.scrollDOM.querySelector(":scope > .cm-gutters"), insert = view.scrollDOM.insertBefore.bind(view.scrollDOM);
		(view.scrollDOM as any).insertBefore = (node: Node, before: Node | null) => node === g || (node as HTMLElement)?.classList?.contains("cm-gutters")
			? container.insertBefore(node, before?.parentNode === container ? before : view.contentDOM) : insert(node, before);
		if (g) container.insertBefore(g, view.contentDOM);
		for (let i = 0; i < 60 && Array.from(view.contentDOM.querySelectorAll<HTMLImageElement>(".image-embed img")).some(i => !(i.complete && i.naturalWidth > 0)); i++) await frame();
		if (o.blocks) view.requestMeasure();
		let overlay = overlayForPath(PATH) as any;
		for (let i = 0; i < 60 && !overlay; i++) { await frame(); overlay = overlayForPath(PATH); }
		if (!overlay) throw new Error("no overlay");
		rig = { pane, view, overlay, leaf, theme: o.theme, openInk: "" };
		await quiet();
		rig.openInk = JSON.stringify(inlineInk.strokes(PATH));
		return read();
	},
	read,
	async quiet() { await quiet(); return read(); },
	async zoom(k: number) {
		const o = R().overlay;
		if (!o.zoomNoteBy(k / o.pinchScaleNow)) throw new Error("zoom refused " + k);
		await quiet();
		return read();
	},
	async fit() {
		const r = R().overlay.fitHandwriting();
		await quiet();
		return { fit: r, ...read() };
	},
	async barMinus() {
		setNoteZoomControlsMode("show");
		const o = R().overlay;
		o.noteZoomControls?.refresh();
		await settle(4);
		const el = o.noteZoomControls?.element as HTMLElement | undefined;
		const buttons = el ? Array.from(el.querySelectorAll("button")) : [];
		const minus = buttons.find(b => /out|minus/i.test(b.getAttribute("aria-label") ?? "") || b.textContent?.trim() === "−" || b.textContent?.trim() === "-");
		if (!minus) return { found: false, labels: buttons.map(b => [b.getAttribute("aria-label"), b.textContent]), first: null, rest: null };
		minus.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, pointerType: "mouse", isPrimary: true, buttons: 1 }));
		minus.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, cancelable: true, pointerType: "mouse", isPrimary: true, buttons: 0 }));
		minus.click();
		await frame();
		const first = read();
		await quiet();
		return { found: true, first, rest: read() };
	},
	async resize(w: number) {
		R().pane.style.width = w + "px";
		await quiet();
		return read();
	},
	async pinch(to: number, steps: number, cx: number, cy: number, late = false) {
		const o = R().overlay, router = o.router, from = o.pinchScaleNow as number;
		const setTouch = (spread: number) => { router.touchPos.set(861, { x: cx - spread / 2, y: cy }); router.touchPos.set(862, { x: cx + spread / 2, y: cy }); };
		const ev = (type: string) => new PointerEvent(type, { pointerId: 862, pointerType: "touch" });
		const startSpread = 300, endSpread = startSpread * to / from;
		const start = read();
		const lineAt = (r: ReturnType<typeof read>) => r.line!;
		const u = (cx - lineAt(start).l) / lineAt(start).w, v = (cy - lineAt(start).t) / lineAt(start).w;
		const at = (r: ReturnType<typeof read>) => ({ x: lineAt(r).l + u * lineAt(r).w, y: lineAt(r).t + v * lineAt(r).w });
		const held: { k: number; x: number; y: number; col: number; preview: boolean }[] = [];
		setTouch(startSpread); router.beginPinch(ev("pointerdown"));
		for (let i = 1; i <= steps; i++) {
			setTouch(startSpread + (endSpread - startSpread) * i / steps);
			router.updatePinch(ev("pointermove"));
			await frame();
			if (late) await new Promise(r => setTimeout(r, 0));
			const r = read(), p = at(r);
			held.push({ k: r.k, x: p.x, y: p.y, col: (r.col.l + r.col.r) / 2, preview: r.preview });
		}
		router.endPinch(ev("pointerup"), { x: cx, y: cy });
		router.touchPos.clear();
		const after: { k: number; col: number; preview: boolean; bounce: boolean }[] = [];
		for (let j = 0; j < 90; j++) {
			await frame();
			const r = read();
			after.push({ k: r.k, col: (r.col.l + r.col.r) / 2, preview: r.preview, bounce: r.bounce });
		}
		await quiet();
		return { held, after, rest: read() };
	},
	async pen(points: number[][]) {
		const { overlay, view } = R(), before = inlineInk.strokes(PATH).length, id = ++pointer;
		const target = document.elementFromPoint(points[0]![0]!, points[0]![1]!)!;
		const send = (type: string, p: number[], buttons: number) => (document.elementFromPoint(p[0]!, p[1]!) ?? target).dispatchEvent(new PointerEvent(type, {
			bubbles: true, cancelable: true, pointerType: "pen", pointerId: id, isPrimary: true, clientX: p[0], clientY: p[1], buttons, pressure: buttons ? 0.5 : 0 }));
		send("pointermove", points[0]!, 0); await frame();
		send("pointerdown", points[0]!, 1);
		const built = !!overlay.builder;
		for (const p of points.slice(1)) { send("pointermove", p, 1); await frame(); }
		send("pointerup", points.at(-1)!, 0);
		await quiet();
		const added = inlineInk.strokes(PATH).slice(before);
		const origin = contentOrigin(view.contentDOM), k = overlay.cssScale || 1, z = overlay.fontZoom || 1;
		const top = view.documentTop;
		return { built, count: added.length, ids: added.map(s => s.id), origin: origin.left, k, z, pan: [overlay.panX(), overlay.panY()],
			screen: added.flatMap(s => s.points.map(p => [origin.left! + p.x * z * k, top + p.y * z * k])) };
	},
	async penSwitch(points: number[][], at: number, kind: "canvas" | "zoom") {
		const { overlay, view } = R(), before = inlineInk.strokes(PATH).length, id = ++pointer;
		const target = document.elementFromPoint(points[0]![0]!, points[0]![1]!)!;
		const send = (type: string, p: number[], buttons: number) => (document.elementFromPoint(p[0]!, p[1]!) ?? target).dispatchEvent(new PointerEvent(type, {
			bubbles: true, cancelable: true, pointerType: "pen", pointerId: id, isPrimary: true, clientX: p[0], clientY: p[1], buttons, pressure: buttons ? 0.5 : 0 }));
		const lineNow = () => box(contentOrigin(view.contentDOM).line as Element)!;
		const scale = () => (overlay.cssScale || 1) * (overlay.fontZoom || 1);
		const onText = (p: number[]) => [(p[0]! - contentOrigin(view.contentDOM).left!) / scale(), (p[1]! - view.documentTop) / scale()];
		send("pointermove", points[0]!, 0); await frame();
		send("pointerdown", points[0]!, 1);
		const built = !!overlay.builder;
		const lines: Box[] = [], drawn: number[][] = [];
		for (let i = 1; i < points.length; i++) {
			if (i === at) {
				lines.push(lineNow());
				if (kind === "canvas") setScrollExpansionEnabled(true); else setRegularNoteZoomEnabled(false);
			}
			send("pointermove", points[i]!, 1);
			await frame();
			if (i >= at) { lines.push(lineNow()); drawn.push(onText(points[i]!)); }
		}
		const switched = kind === "canvas" ? !!overlay.canvasMode : !overlay.noteZoomOn();
		send("pointerup", points.at(-1)!, 0);
		await quiet();
		const added = inlineInk.strokes(PATH).slice(before);
		return { built, switched, count: added.length, lines, drawn, stored: added.flatMap(s => s.points.map(p => [p.x, p.y])), rest: read() };
	},
	async endWithoutLift(points: number[][], at: number, how: "finger" | "undo", keep: [number, string]) {
		const { overlay, view } = R(), router = overlay.router, id = ++pointer, second = id + 1000, finger = how === "finger";
		const target = document.elementFromPoint(points[0]![0]!, points[0]![1]!)!;
		const send = (type: string, p: number[], buttons: number, pointerId = id) => (document.elementFromPoint(p[0]!, p[1]!) ?? target).dispatchEvent(new PointerEvent(type, {
			bubbles: true, cancelable: true, pointerType: finger ? "touch" : "pen", pointerId, isPrimary: pointerId === id, clientX: p[0], clientY: p[1],
			button: type === "pointermove" ? -1 : finger ? 0 : 5, buttons, pressure: buttons ? 0.5 : 0 }));
		const lineNow = () => box(contentOrigin(view.contentDOM).line as Element)!;
		const fingerInk = router.cb.fingerInk, down = finger ? 1 : 32, last = points.at(-1)!, beside = [last[0]! + 160, last[1]!];
		if (finger) router.cb.fingerInk = () => true;
		else { send("pointermove", points[0]!, 0); await frame(); }
		send("pointerdown", points[0]!, down);
		const lines: Box[] = [];
		let contact = false;
		for (let i = 1; i < points.length; i++) {
			if (i === at) {
				contact = finger ? !!overlay.builder : overlay.mode === "erase";
				lines.push(lineNow());
				setScrollExpansionEnabled(true);
			}
			send("pointermove", points[i]!, down);
			await frame();
			if (i >= at) lines.push(lineNow());
		}
		const switched = !!overlay.canvasMode, held = !!overlay.frame?.locked;
		const ended = finger ? (send("pointerdown", beside, 1, second), !overlay.builder && !overlay.frame.locked) : undo(view) && !overlay.frame.locked;
		await quiet();
		const zc = (window as any).zc, everywhere = { l: -1e6, r: 1e6, t: -1e6, b: 1e6, w: 2e6, h: 2e6 };
		const onWord = () => { const word = zc.word(keep[0], keep[1]); return { word, ink: word ? zc.inkNear(word) : null, all: zc.inkNear(everywhere, 0) }; };
		const cut = read(), cutWord = onWord();
		if (finger) send("pointerup", beside, 0, second);
		send("pointerup", last, 0);
		router.cb.fingerInk = fingerInk;
		await quiet();
		return { contact, switched, held, ended, lines, cut, cutWord, rest: read(), restWord: onWord() };
	},
	inkNear(around: Box, pad = 12) {
		const canvas = R().overlay.committedCanvas as HTMLCanvasElement, r = canvas.getBoundingClientRect();
		if (!(canvas.width > 0 && canvas.height > 0 && r.width > 0 && r.height > 0)) return null;
		const sx = canvas.width / r.width, sy = canvas.height / r.height;
		const x0 = Math.max(0, Math.floor((around.l - pad - r.left) * sx)), y0 = Math.max(0, Math.floor((around.t - pad - r.top) * sy));
		const x1 = Math.min(canvas.width, Math.ceil((around.r + pad - r.left) * sx)), y1 = Math.min(canvas.height, Math.ceil((around.b + pad - r.top) * sy));
		if (!(x1 > x0 && y1 > y0)) return null;
		const data = canvas.getContext("2d")!.getImageData(x0, y0, x1 - x0, y1 - y0).data, w = x1 - x0;
		let l = Infinity, t = Infinity, rr = -Infinity, b = -Infinity;
		for (let i = 0; i < data.length; i += 4) {
			if (!(data[i + 3]! > 20 && data[i]! > 180 && data[i + 1]! < 60 && data[i + 2]! < 60)) continue;
			const px = (i / 4) % w, py = Math.floor(i / 4 / w);
			l = Math.min(l, px); rr = Math.max(rr, px + 1); t = Math.min(t, py); b = Math.max(b, py + 1);
		}
		if (!(rr > l)) return null;
		const L = r.left + (x0 + l) / sx, T = r.top + (y0 + t) / sy, Rt = r.left + (x0 + rr) / sx, B = r.top + (y0 + b) / sy;
		return { l: L, r: Rt, t: T, b: B, w: Rt - L, h: B - T };
	},
	addStroke(id: string, pts: number[][]) {
		const points = pts.map(([x, y], i) => ({ x: x!, y: y!, pressure: 0.5, t: i * 8 }));
		const stroke = { id, tool: "pen", color: "#ff0000", width: 2, createdAt: 1, points, bbox: computeBBox(points, 4) } as InkStroke;
		inlineInk.applyAdd(PATH, [stroke]);
		R().overlay.updateExtent(true);
		R().overlay.scheduleRepaint();
		return stroke.bbox;
	},
	async attach(ids: string[]) {
		const o = R().overlay, all = inlineInk.strokes(PATH).filter(s => ids.includes(s.id));
		let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
		for (const s of all) { x0 = Math.min(x0, s.bbox.x); y0 = Math.min(y0, s.bbox.y); x1 = Math.max(x1, s.bbox.x + s.bbox.width); y1 = Math.max(y1, s.bbox.y + s.bbox.height); }
		const asked = o.attachInBox(ids, { x: x0, y: y0, width: x1 - x0, height: y1 - y0 });
		for (let i = 0; i < 60 && !inlineInk.attachments(PATH).some(a => ids.every(id => (((a as { strokeIds?: string[] }).strokeIds) ?? []).includes(id))); i++) await frame();
		await quiet();
		const rec = inlineInk.attachments(PATH).find(a => ids.every(id => (((a as { strokeIds?: string[] }).strokeIds) ?? []).includes(id))) ?? null;
		return { asked, attached: !!rec, target: rec ? (rec as any).target : null };
	},
	async putPicture(id: string, line: number, text: string, dx: number, dy: number, w: number, h: number, tied: boolean) {
		const { view, overlay } = R(), at = (window as any).zc.word(line, text) as Box, px = (overlay.cssScale || 1) * (overlay.fontZoom || 1);
		const c = document.createElement("canvas"); c.width = w; c.height = h;
		const g = c.getContext("2d")!; g.fillStyle = tied ? "#2020c0" : "#20a020"; g.fillRect(0, 0, w, h);
		const bytes = await (await new Promise<Blob>(r => c.toBlob(b => r(b!), "image/png"))).arrayBuffer();
		const image = { id, x: (at.l + dx - contentOrigin(view.contentDOM).left!) / px, y: (at.t + dy - view.documentTop) / px, width: w, height: h, z: 0 };
		const put = insertNoteImages(inlineInk, inlineInk.record(PATH)!.historyIdentity, pictures!, [{ image, bytes }] as any, true);
		overlay.updateExtent(true); overlay.scheduleRepaint(); overlay.repaintPath(PATH);
		const drawn = () => !!imageFrame(overlay, id)?.querySelector("canvas, img");
		for (let i = 0; i < 120 && !drawn(); i++) await frame();
		const before = inlineInk.attachments(PATH).length;
		const pick = (ids: string[]) => { overlay.selection.selectExactly([], ids); overlay.redrawSelectionUI(); overlay.refreshStrip(); };
		if (tied) { pick([id]); overlay.attachSelected(); await settle(12); pick([]); }
		await quiet();
		return { put: !!put, drawn: drawn(), tied: inlineInk.attachments(PATH).length - before };
	},
	pictureBox(id: string) { return box(imageFrame(R().overlay, id)); },
	word(line: number, text: string) {
		const { view } = R(), l = view.state.doc.line(line), at = l.text.indexOf(text);
		if (at < 0) return null;
		const a = view.domAtPos(l.from + at), b = view.domAtPos(l.from + at + text.length);
		const range = document.createRange();
		range.setStart(a.node, a.offset); range.setEnd(b.node, b.offset);
		const r = range.getBoundingClientRect();
		return { l: r.left, r: r.right, t: r.top, b: r.bottom, w: r.width, h: r.height };
	},
	hit(x: number, y: number) {
		const chain: string[] = [];
		for (let el = document.elementFromPoint(x, y); el && chain.length < 10; el = el.parentElement) chain.push(el.tagName.toLowerCase() + (typeof el.className === "string" && el.className.trim() ? "." + el.className.trim().split(/\s+/).join(".") : ""));
		return chain;
	},
	colour(name: string, hex: string) { pickStripColor(name, hex); setInlineTool("pen"); return true; },
	spanRows(line: number, text: string) {
		const { view } = R(), l = view.state.doc.line(line), at = l.text.indexOf(text);
		if (at < 0) return null;
		const a = view.domAtPos(l.from + at), b = view.domAtPos(l.from + at + text.length), range = document.createRange();
		range.setStart(a.node, a.offset); range.setEnd(b.node, b.offset);
		const rows: Box[] = [];
		for (const r of Array.from(range.getClientRects())) {
			if (!(r.width > 0.5)) continue;
			const same = rows.find(q => Math.abs(q.t - r.top) < 1);
			if (same) { same.l = Math.min(same.l, r.left); same.r = Math.max(same.r, r.right); same.w = same.r - same.l; }
			else rows.push({ l: r.left, r: r.right, t: r.top, b: r.bottom, w: r.width, h: r.height });
		}
		return rows;
	},
	breaks(lines: number[]) {
		const { view } = R();
		return lines.map(n => {
			const line = view.state.doc.line(n), starts: number[] = [];
			let top: number | null = null;
			for (let pos = line.from; pos < line.to; pos++) {
				const c = view.coordsAtPos(pos, 1);
				if (!c) continue;
				if (top !== null && c.top > top + 1) starts.push(pos - line.from);
				top = c.top;
			}
			return starts;
		});
	},
	async scrollToLine(line: number) {
		const { view } = R();
		view.scrollDOM.scrollTop = Math.max(0, view.lineBlockAt(view.state.doc.line(line).from).top - 40);
		await quiet();
		return read();
	},
	pageEnd() {
		const { view, overlay } = R(), s = view.scrollDOM, page = overlay.regularPage;
		const sizer = s.querySelector(".cm-sizer") as HTMLElement | null, last = view.coordsAtPos(view.state.doc.length);
		return { k: overlay.pinchScaleNow as number, canvas: !!overlay.canvasMode, top: (overlay.paperOriginLayout ?? 0) as number,
			pageHeight: (page?.height ?? null) as number | null, sizerHeight: sizer?.offsetHeight ?? null, room: surfaceExtents.get(PATH).y * overlay.fontZoom, page: page ? box(page.el) : null,
			lastBottom: last?.bottom ?? null, scrollTop: s.scrollTop, scrollHeight: s.scrollHeight, clientHeight: s.clientHeight,
			strokes: inlineInk.strokes(PATH).length, errors: errors.slice() };
	},
	async toNoteEnd() {
		const s = R().view.scrollDOM, sizer = s.querySelector(".cm-sizer") as HTMLElement;
		for (let i = 0; i < 2; i++) { s.scrollTop = sizer.offsetTop + sizer.offsetHeight - s.clientHeight; await quiet(); }
		return (window as any).zc.pageEnd();
	},
	async canvas(on: boolean) {
		setScrollExpansionEnabled(on);
		await quiet();
		return (window as any).zc.pageEnd();
	},
	async canvasNow(on: boolean) {
		setScrollExpansionEnabled(on);
		await frame();
		const first = read();
		await quiet();
		return { first, rest: read() };
	},
	blockRows(selector: string) {
		const { view } = R(), range = document.createRange();
		return Array.from(view.contentDOM.querySelectorAll(selector)).map(el => {
			const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), starts: number[] = [];
			let top: number | null = null, at = 0;
			for (let n = walk.nextNode() as Text | null; n; n = walk.nextNode() as Text | null) {
				for (let i = 0; i < n.length; i++, at++) {
					range.setStart(n, i); range.setEnd(n, i + 1);
					const r = range.getClientRects()[0];
					if (!r || !(r.width > 0)) continue;
					if (top !== null && r.top > top + 1) starts.push(at);
					top = r.top;
				}
			}
			return { box: box(el), starts };
		});
	},
	picture() {
		const { view, overlay } = R(), img = view.contentDOM.querySelector(".image-embed img");
		return { img: box(img), line: box(img?.closest(".cm-line")), k: overlay.pinchScaleNow as number, canvas: !!overlay.canvasMode, owned: !!overlay.viewportLayout };
	},
	edges(line: number) {
		const { view, overlay } = R(), c = view.contentDOM, img = c.querySelector(".image-embed img");
		const at = view.domAtPos(view.state.doc.line(line).from).node;
		const text = (at instanceof Element ? at : at.parentElement)?.closest(".cm-line") ?? null;
		const everywhere = { l: -1e6, r: 1e6, t: -1e6, b: 1e6, w: 2e6, h: 2e6 };
		return { cell: box(c.querySelector(".cm-table-widget td")), table: box(c.querySelector(".cm-table-widget")), img: box(img), picLine: box(img?.closest(".cm-line")),
			line: box(text), ink: (window as any).zc.inkNear(everywhere, 0) as Box | null, k: overlay.pinchScaleNow as number, canvas: !!overlay.canvasMode,
			owned: !!overlay.viewportLayout, ownLines: overlay.viewportLayout?.ownLines ?? null, classes: view.dom.className,
			shift: view.dom.style.getPropertyValue("--handwriting-note-block-shift"), gutter: box(view.dom.querySelector(".cm-gutters")) };
	},
	inkBytes() { return JSON.stringify(inlineInk.strokes(PATH)); },
	inkGeometry() { return JSON.stringify(inlineInk.strokes(PATH).map(s => ({ id: s.id, tool: s.tool, color: s.color, width: s.width, points: s.points, bbox: s.bbox }))); },
	errors() { return errors.slice(); },
};
