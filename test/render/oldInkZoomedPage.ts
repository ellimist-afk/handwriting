import { EditorState, RangeSetBuilder, StateField, type Text as Doc } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { history } from "@codemirror/commands";
import { Platform } from "obsidian";
import { inlineInk, inkOverlayExtension, overlayForPath, pickStripColor, setInkSizeMult, setInlineTool, setScrollExpansionEnabled } from "../../src/inline/InkOverlay";
import { setPenInk } from "../../src/inline/PenInk";
import { computeBBox } from "../../src/ink/Stroke";
import { parsePage, serializePage } from "../../src/model/PageData";
import { installObsidianDom } from "./obsidianDom";
import { editorInfoField } from "./iphoneObsidianStub";

Object.assign(Platform, { isMobile: false, isDesktop: true, isIosApp: false, isDesktopApp: true, isMobileApp: false, isPhone: false, isWin: true });
installObsidianDom();

export type Truth = { tops: number[]; high: number[]; at25: number[] };
export type Off = Record<string, number | null>;
export type Tie = { line: number; top: number } | null;
export type Look = { ms: number; ink: Record<string, { off: number | null; tie: Tie; paper: number }> };

const PATH = "notes/old-ink-zoomed.md", ID = "old-ink-zoomed-0001", PANE = { width: 1000, height: 800 };
const O = (): any => overlayForPath(PATH);
const frame = () => new Promise<void>(r => requestAnimationFrame(() => r())), frames = async (n: number) => { for (let i = 0; i < n; i++) await frame(); };
const r2 = (v: number) => Math.round(v * 100) / 100 + 0, scale = () => (O().cssScale || 1) * (O().fontZoom || 1);

class Block extends WidgetType {
	kind: string; rows: string[];
	constructor(kind: string, rows: string[]) { super(); this.kind = kind; this.rows = rows; }
	override eq(o: Block): boolean { return o.kind === this.kind && o.rows.join() === this.rows.join(); }
	override get estimatedHeight(): number { return this.kind === "a-picture" ? 100 : -1; }
	toDOM(): HTMLElement {
		const el = (tag: string, cls: string, into: HTMLElement) => { const e = into.appendChild(document.createElement(tag)); if (cls) e.className = cls; return e; };
		const block = document.createElement("div");
		block.className = `cm-embed-block ${this.kind}`;
		if (this.kind === "a-table") { const body = el("tbody", "", el("table", "", block)); for (const r of this.rows) { const tr = el("tr", "", body); for (const c of r.split("|").slice(1, -1)) el("td", "", tr).textContent = c.trim(); } }
		else for (const r of this.rows) el("p", "", block).textContent = r;
		return block;
	}
}
let grown = false;
class Formula extends WidgetType {
	override eq(): boolean { return true; }
	toDOM(): HTMLElement {
		const el = document.createElement("span");
		el.style.cssText = `display:inline-block;width:20px;height:${grown ? 60 : 5}px`;
		if (!grown) setTimeout(() => { grown = true; el.style.height = "60px"; view.requestMeasure(); }, 100);
		return el;
	}
}
let picturesIn = true;
const low = new Set<HTMLElement>();
class Late extends WidgetType {
	override eq(): boolean { return true; }
	override get estimatedHeight(): number { return 100; }
	toDOM(): HTMLElement {
		const el = document.createElement("span");
		el.style.cssText = `display:inline-block;width:20px;height:${picturesIn ? 200 : 5}px`;
		if (!picturesIn) low.add(el);
		return el;
	}
}
const FORMULA = Decoration.replace({ widget: new Formula() }), LATE = Decoration.replace({ widget: new Late() });
const HEADING = Decoration.line({ class: "real-heading HyperMD-header" }), WORDS = Decoration.mark({ class: "cm-header cm-header-2" }), MARK = Decoration.replace({}), BOLD = Decoration.mark({ class: "cm-strong" });
let opens = false;
const blocksOf = (doc: Doc, carets: readonly { from: number; to: number }[]): DecorationSet => {
	const b = new RangeSetBuilder<Decoration>();
	for (let n = 1; n <= doc.lines; n++) {
		const l = doc.line(n), kind = l.text.startsWith("|") ? "a-table" : l.text.startsWith("> [!") ? (l.text.includes("]-") ? "a-callout folds" : "a-callout") : l.text === "![[picture]]" ? "a-picture" : "";
		if (!kind) continue;
		const rows = [l.text];
		while (kind !== "a-picture" && n < doc.lines && doc.line(n + 1).text.startsWith(l.text[0]!)) rows.push(doc.line(++n).text);
		if (!opens || !carets.some(r => r.to >= l.from && r.from <= doc.line(n).to)) b.add(l.from, doc.line(n).to, Decoration.replace({ widget: new Block(kind, rows), block: true }));
	}
	return b.finish();
};
const blocks = StateField.define<DecorationSet>({ create: s => blocksOf(s.doc, s.selection.ranges), update: (v, tr) => (tr.docChanged || (opens && tr.selection) ? blocksOf(tr.state.doc, tr.state.selection.ranges) : v), provide: f => EditorView.decorations.from(f) });
function look(b: RangeSetBuilder<Decoration>, l: { from: number; text: string }): void {
	if (l.text.startsWith("## ")) { b.add(l.from, l.from, HEADING); b.add(l.from, l.from + l.text.length, WORDS); }
	for (const m of l.text.matchAll(/\*\*(.+?)\*\*/g)) { const at = l.from + m.index!, end = at + m[0].length; b.add(at, at + 2, MARK); b.add(at + 2, end - 2, BOLD); b.add(end - 2, end, MARK); }
}
function formulas(b: RangeSetBuilder<Decoration>, l: { from: number; text: string }): void { for (const m of l.text.matchAll(/\$[^$]+\$|!\[\[late\]\]/g)) b.add(l.from + m.index!, l.from + m.index! + m[0].length, m[0][0] === "$" ? FORMULA : LATE); }
function dress(v: EditorView): DecorationSet {
	const b = new RangeSetBuilder<Decoration>();
	let last = -1;
	for (const { from, to } of v.visibleRanges) for (let p = from; p <= to;) { const l = v.state.doc.lineAt(p); if (l.from > last) { look(b, l); formulas(b, l); } last = l.from; p = l.to + 1; }
	return b.finish();
}
const dresser = ViewPlugin.fromClass(class {
	decorations: DecorationSet;
	constructor(v: EditorView) { this.decorations = dress(v); }
	update(u: ViewUpdate) { if (u.docChanged || u.viewportChanged) this.decorations = dress(u.view); }
}, { decorations: p => p.decorations });

let view: EditorView, leaf: HTMLElement, file = "", hosted = false, live = true;
const save = (page: any) => { file = serializePage(page); };
const inWindow = (n: number) => { const l = view.state.doc.line(n); return view.viewport.from <= l.from && l.to <= view.viewport.to; };
const lineTop = (n: number) => { const d = view.state.doc; return n > d.lines ? view.lineBlockAt(d.length).bottom : view.lineBlockAt(d.line(n).from).top; };
const elOf = (n: number) => (Array.from(view.contentDOM.children) as HTMLElement[]).find(b => b.classList.contains("cm-line") && view.state.doc.lineAt(view.posAtDOM(b)).number === n) ?? null;
const zero = () => view.contentDOM.getBoundingClientRect().top + parseFloat(getComputedStyle(view.contentDOM).paddingTop) * (O().cssScale || 1);
function toTheText(): void {
	const s = view.scrollDOM, pane = s.getBoundingClientRect(), text = view.contentDOM.getBoundingClientRect();
	if (Math.min(text.right, pane.right) - Math.max(text.left, pane.left) < 100) s.scrollLeft += (text.left - pane.left) / (O().pinchScaleNow || 1);
}

(window as any).oi = {
	source() { live = false; },
	late() { picturesIn = false; },
	comes() { return new Promise<number>(done => setTimeout(() => { picturesIn = true; const drawn = low.size; for (const el of low) el.style.height = "200px"; low.clear(); view.requestMeasure(); done(drawn); })); },
	async caret(n: number) { opens = true; view.dispatch({ selection: { anchor: view.state.doc.line(n).from }, userEvent: "select.pointer" }); await frames(40); return view.contentDOM.querySelectorAll(".a-callout").length; },
	async open(text: string, json: string | null) {
		if (json !== null) file = json;
		if (!hosted || json !== null) {
			hosted = true;
			setPenInk(true); setScrollExpansionEnabled(true); setInlineTool("pen"); pickStripColor("Orange", "#de6b12"); setInkSizeMult("pen", 1);
			inlineInk.attachHost({ readPageId: () => ID, claimId: async () => ({ pageId: ID }), loadSidecar: async (id: string) => (file ? parsePage(file, id) : null),
				scheduleSidecar: (_id: string, page: any) => save(page), scheduleSidecarNow: async (_id: string, page: any) => save(page), notify: () => {} } as any);
		}
		leaf = document.body.appendChild(document.createElement("div"));
		const content = leaf.appendChild(document.createElement("div")), el = content.appendChild(document.createElement("div"));
		leaf.className = "workspace-leaf-content"; leaf.setAttribute("data-type", "markdown"); content.className = "view-content"; el.className = `markdown-source-view mod-cm6${live ? " is-live-preview" : ""}`;
		el.style.cssText = `position:relative;margin-left:40px;margin-top:40px;width:${PANE.width}px;height:${PANE.height}px;overflow:hidden`;
		const app = { commands: { executeCommandById: () => false }, vault: { getConfig: (k: string) => (k === "readableLineLength" ? false : undefined) } };
		view = new EditorView({ parent: el, state: EditorState.create({ doc: text, extensions: [EditorView.lineWrapping, editorInfoField.init(() => ({ app, file: { path: PATH }, editor: {} }) as any), inkOverlayExtension() as any, blocks, dresser,
			history(), EditorView.theme({ "&": { width: "100%", height: `${PANE.height}px` }, ".cm-scroller": { overflowY: "auto", overflowX: "hidden" }, ".cm-content": { fontSize: "10px", lineHeight: "15px" } })] }) });
		const sizer = document.createElement("div"), container = document.createElement("div");
		sizer.className = "cm-sizer"; container.className = "cm-contentContainer";
		view.contentDOM.parentElement!.insertBefore(sizer, view.contentDOM); sizer.appendChild(container); container.appendChild(view.contentDOM);
		view.requestMeasure();
		const want = file ? (JSON.parse(file).strokes as unknown[]).length : 0;
		for (let i = 0; i < 120 && !(O() && inlineInk.strokes(PATH).length >= want); i++) await frame();
		await frames(40);
		return inlineInk.strokes(PATH).length;
	},
	async close() { view.destroy(); leaf.remove(); await frames(10); },
	async truth(): Promise<Truth> {
		const s = view.scrollDOM, d = view.state.doc, walk = async (k: number) => {
			const high: number[] = Array(d.lines).fill(NaN);
			for (let at = 0; at <= lineTop(d.lines + 1) / (O().pinchScaleNow || 1); at += 300) {
				s.scrollTop = at; await frames(4);
				for (let n = d.lineAt(view.viewport.from).number; n <= d.lineAt(view.viewport.to).number; n++) high[n - 1] = (lineTop(n + 1) - lineTop(n)) / k;
			}
			if (high.some(Number.isNaN)) throw new Error(`line ${high.findIndex(Number.isNaN) + 1} was not drawn`);
			return high;
		};
		const at100 = await walk(1), tops = [lineTop(1)];
		for (const h of at100.slice(0, -1)) tops.push(tops.at(-1)! + h);
		await (window as any).oi.zoom(0.25);
		return { tops, high: at100.map(r2), at25: (await walk(scale())).map(r2) };
	},
	old(strokes: { id: string; y: number }[]): string {
		const page = parsePage(JSON.stringify({ schemaVersion: 1, pageId: ID, surface: "inline", strokes: [], textBoxes: [], images: [], attachments: [] }), ID).data;
		for (const { id, y } of strokes) {
			const points = Array.from({ length: 11 }, (_, i) => ({ x: 240 + i * 4, y, pressure: 0.5, t: i * 8 }));
			page.strokes.push({ id, tool: "pen", color: "#de6b12", width: 2, createdAt: 1, points, bbox: computeBBox(points, 2) } as any);
		}
		return serializePage(page);
	},
	async jump(n: number): Promise<number> { toTheText(); let i = 0; for (; i < 4 || (!inWindow(n) && i < 20); i++) { view.scrollDOM.scrollTop = lineTop(n) / (O().pinchScaleNow || 1); await frames(12); } return i; },
	async zoom(k: number, ms = 1200) {
		if (!O().zoomNoteBy(k / O().pinchScaleNow)) throw new Error("zoom refused " + k);
		await new Promise(r => setTimeout(r, ms)); await frames(10);
		return O().pinchScaleNow as number;
	},
	at() { return O().pinchScaleNow as number; },
	paper(): Record<string, number> { return Object.fromEntries((inlineInk.strokes(PATH) as any[]).map(s => [s.id, r2(s.bbox.y + s.bbox.height / 2 + O().lineAnchorDy(s))])); },
	async watch(ink: Record<string, { line: number; from: number }>, ms: number): Promise<Look[]> {
		toTheText();
		const oi = (window as any).oi, start = performance.now(), looks: Look[] = [];
		for (let last = ""; ;) {
			const off = await oi.off(ink, true) as Off, paper = oi.paper() as Record<string, number>, at = performance.now() - start;
			const lines = new Map((inlineInk.strokes(PATH) as any[]).map(s => [s.id as string, s.lineAnchor ? { line: s.lineAnchor.line as number, top: r2(s.lineAnchor.top) } : null]));
			const is: Look["ink"] = Object.fromEntries(Object.keys(ink).map(id => [id, { off: off[id]!, tie: lines.get(id) ?? null, paper: paper[id]! }])), said = JSON.stringify(is);
			if (said !== last) looks.push({ ms: Math.round(at), ink: is });
			last = said;
			if (at >= ms) return looks;
			await new Promise(r => setTimeout(r, 100));
		}
	},
	async off(ink: Record<string, { line: number; from: number }>, still = false): Promise<Off> {
		const out: Off = {};
		if (!still) toTheText();
		for (const [id, { line, from }] of Object.entries(ink)) {
			const s = view.scrollDOM, pane = s.getBoundingClientRect();
			for (let i = 0; !still && i < 40; i++) {
				const el = elOf(line)?.getBoundingClientRect(), by = (el ? el.top : view.documentTop + lineTop(line)) - (pane.top + pane.bottom) / 2, had = s.scrollTop;
				if (el && Math.abs(by) < pane.height / 2 - 60) break;
				s.scrollTop += by / O().pinchScaleNow; await frames(10);
				if (el && s.scrollTop === had) break;
			}
			const stroke = inlineInk.strokes(PATH).find(q => q.id === id) as any, el = elOf(line)?.getBoundingClientRect(), k = scale();
			out[id] = stroke && el ? r2((zero() + (stroke.bbox.y + stroke.bbox.height / 2 + O().lineAnchorDy(stroke)) * k - el.top) / k - from) : null;
		}
		return out;
	},
	async pen() {
		const had = inlineInk.strokes(PATH).length, pane = view.scrollDOM.getBoundingClientRect(), x = pane.left + 560, y = (pane.top + pane.bottom) / 2;
		const send = (type: string, dx: number, buttons: number) => (document.elementFromPoint(x + dx, y) ?? view.contentDOM).dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, composed: true, pointerType: "pen", pointerId: 77, isPrimary: true, clientX: x + dx, clientY: y, buttons, pressure: buttons ? 0.5 : 0 }));
		send("pointermove", 0, 0); await frame();
		send("pointerdown", 0, 1);
		for (let i = 1; i <= 8; i++) { await frame(); send("pointermove", i * 5, 1); }
		send("pointerup", 40, 0);
		await frames(30);
		return inlineInk.strokes(PATH).length - had;
	},
	async type(n: number, text: string) { const at = view.state.doc.line(n).from; view.dispatch({ changes: { from: at, insert: text }, userEvent: "input.type" }); await frames(60); },
	async caretAtEnd() { view.dispatch({ selection: { anchor: view.state.doc.length } }); await frames(5); },
	async rest(ms = 700) { await new Promise(r => setTimeout(r, ms)); await frames(5); },
	async pictures(px: number) { document.body.style.setProperty("--picture", `${px}px`); view.requestMeasure(); await frames(60); },
	async callouts(open: boolean) { document.body.classList.toggle("callouts-open", open); view.requestMeasure(); await frames(60); },
	file() { return file; },
	ties(): Record<string, Tie> { return Object.fromEntries((JSON.parse(file).strokes as any[]).map(s => [s.id, s.lineAnchor ? { line: s.lineAnchor.line, top: r2(s.lineAnchor.top) } : null])); },
};
