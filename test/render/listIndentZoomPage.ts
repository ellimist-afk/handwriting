import { EditorState, StateField } from "@codemirror/state";
import { Decoration, Direction, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import * as Ink from "../../src/inline/InkOverlay";
import { noteCameras } from "../../src/inline/NoteCamera";
import { setPenInk } from "../../src/inline/PenInk";
import { setTipMode } from "../../src/inline/TipMode";
import { installObsidianDom } from "./obsidianDom";
import { editorInfoField, Platform } from "./iphoneObsidianStub";

Object.assign(Platform, { isMobile: false, isDesktop: true, isIosApp: false, isDesktopApp: true, isMobileApp: false, isPhone: false, isWin: true });
installObsidianDom();

export type Mount = { text: string; canvas?: boolean; rtl?: boolean; zoom?: number };
export type Word = { line: number; word: string; row: number; x: number; y: number };
export type Read = { k: number; words: Word[]; indents: Record<number, number>; top: number; left: number; doc: number; scroll: number };

const MARKER = /^[>\s]*(?:(?:[*+-]|\d+[.)])\s(?:\[.\]\s)?)?/;
type Known = { text: string; size: number; dirty: boolean };

class HangingIndents {
	decorations: DecorationSet = Decoration.none;
	indentCache = new Map<number, Known>();
	asked = false;
	passes = 0;
	measured = 0;
	eyes: MutationObserver;
	constructor(readonly view: EditorView) {
		this.eyes = new MutationObserver(seen => this.changed(seen));
		this.watch();
		this.buildDeco();
		this.requestUpdateDom();
	}
	destroy() { this.eyes.disconnect(); }
	watch() { this.eyes.observe(this.view.contentDOM, { subtree: true, childList: true, characterData: true }); }
	changed(seen: MutationRecord[]) {
		let any = false;
		for (const { target } of seen) {
			const line = (target instanceof HTMLElement ? target : target.parentElement)?.closest(".cm-line");
			const known = line && this.view.contentDOM.contains(line) ? this.indentCache.get(this.view.state.doc.lineAt(this.view.posAtDOM(line)).number) : undefined;
			if (known) { known.dirty = true; any = true; }
		}
		if (any) this.requestUpdateDom();
	}
	update(u: ViewUpdate) {
		if (!(u.docChanged || u.viewportChanged || u.geometryChanged || u.selectionSet || u.focusChanged)) return;
		this.buildDeco();
		this.requestUpdateDom();
	}
	buildDeco() {
		const { view } = this, out = [];
		for (const block of view.viewportLineBlocks) {
			const line = view.state.doc.lineAt(block.from), text = MARKER.exec(line.text)?.[0];
			if (!text) { this.indentCache.delete(line.number); continue; }
			const near = [0, -1, 1].map(d => this.indentCache.get(line.number + d)).find(k => k?.text === text);
			const size = near?.size ?? Math.floor(text.length * view.defaultCharacterWidth);
			if (size > 0) out.push(Decoration.line({ attributes: { style: `text-indent:${-size}px;padding-inline-start:${size}px` } }).range(line.from));
		}
		this.decorations = Decoration.set(out);
	}
	requestUpdateDom() {
		if (this.asked) return;
		this.asked = true;
		queueMicrotask(() => { this.asked = false; this.updateDom(); });
	}
	updateDom() {
		this.view.coordsAtPos(0);
		const scroller = this.view.scrollDOM, top = scroller.scrollTop;
		try {
			Object.defineProperty(scroller, "scrollTop", { configurable: true, get: () => top, set: () => {} });
			this.changed(this.eyes.takeRecords());
			this.eyes.disconnect();
			this.updateDomInternal();
		} finally {
			this.watch();
			delete (scroller as { scrollTop?: number }).scrollTop;
		}
	}
	updateDomInternal() {
		const { view, indentCache } = this;
		this.passes++;
		const todo: { el: HTMLElement; pos: number; line: number; text: string }[] = [];
		for (const el of Array.from(view.contentDOM.children) as HTMLElement[]) {
			if (!el.classList.contains("cm-line")) continue;
			const line = view.state.doc.lineAt(view.posAtDOM(el)), text = MARKER.exec(line.text)?.[0], known = indentCache.get(line.number);
			if (text && !(known && known.text === text && !known.dirty)) todo.push({ el, pos: line.from, line: line.number, text });
		}
		if (!todo.length) return;
		for (const { el } of todo) { el.style.textIndent = ""; el.style.paddingInlineStart = ""; }
		const found: [HTMLElement, number][] = [];
		let news = false;
		for (const { el, pos, line, text } of todo) {
			const ltr = view.textDirectionAt(pos) === Direction.LTR, box = el.getBoundingClientRect(), style = getComputedStyle(el);
			const edge = ltr ? box.left + parseFloat(style.borderLeft) : box.right - parseFloat(style.borderRight);
			const width = (side: 1 | -1) => { const at = view.coordsAtPos(pos + text.length, side); return at ? Math.floor(Math.abs((ltr ? at.right : at.left) - edge)) : 0; };
			let size = width(1);
			if (size > el.offsetWidth / 2) size = width(-1);
			if (!size) continue;
			this.measured++;
			if (indentCache.get(line)?.size !== size) news = true;
			indentCache.set(line, { text, size, dirty: false });
			found.push([el, size]);
		}
		for (const [el, size] of found) { el.style.textIndent = `${-size}px`; el.style.paddingInlineStart = `${size}px`; }
		if (news) this.buildDeco();
	}
}
const indents = ViewPlugin.fromClass(HangingIndents, { decorations: p => p.decorations });

const tabsIn = (state: EditorState) => Decoration.set(Array.from(state.doc.toString().matchAll(/(?<=^\t*)\t/gm), m => Decoration.mark({ class: "cm-indent" }).range(m.index, m.index + 1)));
const tabs = StateField.define<DecorationSet>({ create: tabsIn, update: (deco, t) => (t.docChanged ? tabsIn(t.state) : deco), provide: f => EditorView.decorations.from(f) });

let cell: EditorView | null = null, pulls = 0;
class Table extends WidgetType {
	override eq() { return true; }
	toDOM() {
		const block = document.createElement("div"), wrap = block.appendChild(document.createElement("div"));
		block.className = "cm-embed-block cm-table-widget markdown-rendered"; block.contentEditable = "false"; wrap.className = "table-cell-wrapper";
		cell = new EditorView({ parent: wrap, state: EditorState.create({ doc: "two crates of herring" }) });
		return block;
	}
	override ignoreEvent() { return true; }
}
const tableIn = (state: EditorState) => { const at = state.doc.toString().search(/^TABLE$/m); return at < 0 ? Decoration.none : Decoration.set([Decoration.replace({ widget: new Table(), block: true }).range(at, at + 5)]); };
const table = [
	StateField.define<DecorationSet>({ create: tableIn, update: (deco, t) => (t.docChanged ? tableIn(t.state) : deco), provide: f => EditorView.decorations.from(f) }),
	EditorView.updateListener.of(u => { if (cell && u.transactions.some(t => t.selection)) { pulls++; cell.focus(); cell.dom.scrollIntoView({ block: "nearest" }); } }),
];

const PATH = "notes/lists.md";
let view: EditorView, pane: HTMLElement;
const O = (): any => Ink.overlayForPath(PATH);
const frame = () => new Promise<void>(r => requestAnimationFrame(() => r()));
const frames = async (n: number) => { for (let i = 0; i < n; i++) await frame(); };
const lines = () => Array.from(view.contentDOM.children).filter((el): el is HTMLElement => el.classList.contains("cm-line"));
const numberOf = (el: HTMLElement) => view.state.doc.lineAt(view.posAtDOM(el)).number;
function wordRects(el: HTMLElement): { word: string; at: DOMRect }[] {
	const out: { word: string; at: DOMRect }[] = [], walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
	for (let node = walk.nextNode(); node; node = walk.nextNode()) for (const m of (node.textContent ?? "").matchAll(/[^\s]+/g)) {
		const range = document.createRange();
		range.setStart(node, m.index); range.setEnd(node, m.index + m[0].length);
		out.push({ word: m[0], at: range.getBoundingClientRect() });
	}
	return out;
}
function read(): Read {
	const k = O().pinchScaleNow as number, words: Word[] = [], sizes: Record<number, number> = {}, left = view.contentDOM.getBoundingClientRect().left;
	for (const el of lines()) {
		const line = numberOf(el), box = el.getBoundingClientRect();
		sizes[line] = parseFloat(getComputedStyle(el).paddingInlineStart);
		let row = 0, last = -Infinity;
		for (const { word, at } of wordRects(el)) {
			if (last !== -Infinity && at.top > last + at.height / 2) row++;
			last = at.top;
			words.push({ line, word, row, x: (at.left - box.left) / k, y: (at.top - box.top) / k });
		}
	}
	return { k, words, indents: sizes, top: view.contentDOM.getBoundingClientRect().top, left, doc: view.contentDOM.getBoundingClientRect().height / k, scroll: view.scrollDOM.scrollTop };
}

async function mount(m: Mount): Promise<Read> {
	setPenInk(true); Ink.setScrollExpansionEnabled(!!m.canvas); (Ink as any).setRegularNoteZoomEnabled?.(true); Ink.setInlineTool("pen");
	Ink.inlineInk.attachHost({ readPageId: () => "lists", claimId: async () => ({ pageId: "lists" }), loadSidecar: async () => null, scheduleSidecar: () => {}, scheduleSidecarNow: async () => {}, notify: () => {} } as any);
	if (m.zoom) noteCameras.save(PATH, { zoom: m.zoom, left: 0, top: 0 });
	const content = document.body.appendChild(document.createElement("div")); content.className = "view-content";
	pane = content.appendChild(document.createElement("div"));
	pane.className = "markdown-source-view mod-cm6 is-readable-line-width";
	pane.style.cssText = "position:absolute;left:300px;top:40px;width:900px;height:800px;overflow:hidden";
	const app = { commands: { executeCommandById: () => false }, vault: { getConfig: (k: string) => (k === "readableLineLength" ? true : undefined) } };
	view = new EditorView({ parent: pane, state: EditorState.create({ doc: m.text, extensions: [EditorView.lineWrapping, editorInfoField.init(() => ({ app, file: { path: PATH }, editor: {} }) as any), Ink.inkOverlayExtension(), indents, tabs, table,
		EditorView.theme({ "&": { width: "100%", height: "800px" }, ".cm-scroller": { overflowY: "auto", overflowX: "hidden" }, ".cm-line": { padding: "0" }, ".cm-content": { fontSize: "16px", lineHeight: "1.5", ...(m.rtl ? { direction: "rtl" } : {}) } })] }) });
	const sizer = document.createElement("div"), container = document.createElement("div");
	sizer.className = "cm-sizer"; container.className = "cm-contentContainer";
	view.scrollDOM.insertBefore(sizer, view.contentDOM); sizer.appendChild(container); container.appendChild(view.contentDOM);
	for (let i = 0; i < 60 && !O(); i++) await frame();
	if (!O()) throw new Error("no overlay");
	await frames(30);
	return read();
}

async function bar(k: number): Promise<Read> {
	const o = O();
	if (Math.abs(k / o.pinchScaleNow - 1) > 1e-6 && !o.zoomNoteBy(k / o.pinchScaleNow)) throw new Error(`the zoom bar refused ${k}`);
	await frames(40);
	return read();
}
async function home(n: number): Promise<{ top: number; left: number; doc: number }[]> {
	if (!O().resetNoteZoom()) throw new Error("the zoom bar refused 100 percent");
	const out = [];
	for (let i = 0; i < n; i++) { await frame(); await new Promise(r => setTimeout(r)); const { top, left, doc } = read(); out.push({ top, left, doc }); }
	return out;
}
async function pinch(to: number, steps = 20): Promise<Read> {
	const { router } = O(), r = pane.getBoundingClientRect(), x = (r.left + r.right) / 2, y = (r.top + r.bottom) / 2;
	const put = (spread: number) => { router.touchPos.set(861, { x: x - spread / 2, y }); router.touchPos.set(862, { x: x + spread / 2, y }); };
	const event = (type: string) => new PointerEvent(type, { pointerId: 862, pointerType: "touch" });
	put(300); router.beginPinch(event("pointerdown"));
	for (let i = 1; i <= steps; i++) { put(300 + 300 * (to - 1) * i / steps); router.updatePinch(event("pointermove")); await frame(); }
	router.endPinch(event("pointerup"), { x, y });
	router.touchPos.clear();
	await frames(60);
	return read();
}
function pick(line: number, row: number): string {
	const all = read().words.filter(w => w.line === line), box = pane.getBoundingClientRect(), rects = wordRects(lines().find(el => numberOf(el) === line)!);
	const found = rects.find(({ word, at }, i) => all[i]!.row === row && all.filter(w => w.word === word).length === 1 && at.left > box.left + 20 && at.right < box.right - 40 && at.top > box.top && at.bottom < box.bottom);
	if (!found) throw new Error(`no word to write under: ${JSON.stringify({ all: all.filter(w => w.row === row), rects: rects.map(r => [r.word, r.at.left, r.at.top]), box })}`);
	return found.word;
}
async function underline(line: number, word: string): Promise<void> {
	const { at } = wordRects(lines().find(el => numberOf(el) === line)!).find(w => w.word === word)!;
	setTipMode("nib");
	const y = at.bottom - 2, send = (type: string, x: number, buttons: number) => (document.elementFromPoint(x, y) ?? view.contentDOM).dispatchEvent(new PointerEvent(type, {
		bubbles: true, cancelable: true, pointerType: "pen", pointerId: 901, isPrimary: true, clientX: x, clientY: y, buttons, pressure: buttons ? 0.5 : 0 }));
	send("pointermove", at.left, 0); await frame();
	send("pointerdown", at.left, 1);
	for (let i = 1; i <= 10; i++) { send("pointermove", at.left + at.width * i / 10, 1); await frame(); }
	send("pointerup", at.right, 0);
	await frames(30);
}
function inkFrom(line: number, word: string): { x: number; y: number } {
	const o = O(), k = o.pinchScaleNow as number, { at } = wordRects(lines().find(el => numberOf(el) === line)!).find(w => w.word === word)!;
	const c = o.committedCanvas as HTMLCanvasElement, d = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data, r = c.getBoundingClientRect();
	let x0 = Infinity, x1 = -1, y0 = Infinity, y1 = -1;
	for (let i = 3; i < d.length; i += 4) if (d[i]! > 40) { const at = (i - 3) / 4, x = at % c.width, y = (at - x) / c.width; x0 = Math.min(x0, x); x1 = Math.max(x1, x + 1); y0 = Math.min(y0, y); y1 = Math.max(y1, y + 1); }
	if (x1 < 0) throw new Error(`no ink is painted: ${JSON.stringify({ k, strokes: Ink.inlineInk.strokes(PATH).map(s => s.bbox), word: at, canvas: r, size: [c.width, c.height], scroll: view.scrollDOM.scrollTop })}`);
	return { x: (r.left + (x0 + x1) / 2 * r.width / c.width - (at.left + at.right) / 2) / k, y: (r.top + (y0 + y1) / 2 * r.height / c.height - (at.top + at.bottom) / 2) / k };
}

(window as any).lists = {
	mount, read, bar, home, pinch, pick, underline, inkFrom,
	rest: async (n = 20) => { await frames(n); return read(); },
	again: async () => { const p = view.plugin(indents)!; p.indentCache.clear(); p.requestUpdateDom(); await frames(20); return read(); },
	caretAtEnd: () => { view.focus(); view.dispatch({ selection: { anchor: view.state.doc.length } }); },
	caretAt: (line: number) => { view.focus(); view.dispatch({ selection: { anchor: view.state.doc.line(line).from } }); },
	openCell: async () => { cell!.focus(); cell!.dispatch({ selection: { anchor: 5 } }); await frames(5); pulls = 0; },
	cell: () => ({ focus: cell!.hasFocus, at: cell!.state.selection.main.head, pulls, top: cell!.dom.getBoundingClientRect().top - pane.getBoundingClientRect().top }),
	show: async (line: number) => { view.dispatch({ effects: EditorView.scrollIntoView(view.state.doc.line(line).from, { y: "start" }) }); await frames(30); return read(); },
	standIn: () => { const p = view.plugin(indents)!; return { passes: p.passes, measured: p.measured, own: Object.keys(p).filter(name => typeof (p as any)[name] === "function"), viewOwn: Object.hasOwn(view, "coordsAtPos") }; },
	unload: async () => { O().destroy(); await frames(5); return Object.keys(view.plugin(indents)!).filter(name => typeof (view.plugin(indents) as any)[name] === "function"); },
};
