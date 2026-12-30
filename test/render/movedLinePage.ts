import { history, undo } from "@codemirror/commands";
import { EditorState, RangeSetBuilder, StateField, type Text } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { Platform } from "obsidian";
import { inlineInk, inkOverlayExtension, overlayForPath, pickStripColor, setInkSizeMult, setInlineTool, setScrollExpansionEnabled } from "../../src/inline/InkOverlay";
import { linesLanded, setMovedLineStore } from "../../src/inline/MovedLines";
import { setPenInk } from "../../src/inline/PenInk";
import HandwritingPlugin from "../../src/main";
import { FakeAdapter } from "../../src/persistence/FakeAdapter";
import { PageStore } from "../../src/persistence/PageStore";
import { installObsidianDom } from "./obsidianDom";
import { editorInfoField } from "./iphoneObsidianStub";

Object.assign(Platform, { isMobile: false, isDesktop: true, isIosApp: false, isDesktopApp: true, isMobileApp: false, isPhone: false, isWin: true });
installObsidianDom();

export type Disk = { texts: Record<string, string>; ids: Record<string, string>; ink: Record<string, string>; local: Record<string, string> };
export type Stands = { under: number | null; on: number | null; line: number | null; above: boolean; y: number };

const adapter = new FakeAdapter();
const store = new PageStore({ vault: { adapter } } as never);
const texts = new Map<string, string>(), ids = new Map<string, string>(), local = new Map<string, string>(), files = new Map<string, { path: string }>();
const frame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));
const frames = async (n: number) => { for (let i = 0; i < n; i++) await frame(); };
const rest = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const r1 = (v: number) => Math.round(v * 10) / 10;
let view: EditorView, second: EditorView | null = null, width = 900, extensions: any[] = [], path = "", writes: [at: number, bytes: number][] = [];
let typedAt = 0, ending = false;
const given: [ms: number, ending: boolean][] = [];
const ends = <T>(run: () => T): T => { ending = true; try { return run(); } finally { ending = false; } };

const heard = new Map<string, (...said: any[]) => void>();
const plugin = Object.assign(Object.create(HandwritingPlugin.prototype), {
	app: { vault: { adapter }, workspace: { on: (name: string, run: () => void) => (heard.set(name, run), {}), onLayoutReady: () => {}, iterateAllLeaves: () => {} } },
	store, settings: {}, pdfStore: { settle: async () => true, parkedInk: () => false }, saveData: async () => {}, flushSettings: async () => {},
	register: () => {}, registerEvent: () => {}, registerDomEvent: (on: EventTarget, name: string, run: (e: Event) => void) => on.addEventListener(name, run),
}) as { onloadFlushAndForeground(): void };
plugin.onloadFlushAndForeground();

const LOOK = Decoration.line({ class: "tall-heading" });
const looks = ViewPlugin.fromClass(class {
	decorations: DecorationSet;
	constructor(v: EditorView) { this.decorations = this.dress(v); }
	update(u: ViewUpdate) { if (u.docChanged || u.viewportChanged) this.decorations = this.dress(u.view); }
	dress(v: EditorView) {
		const b = new RangeSetBuilder<Decoration>();
		let last = -1;
		for (const { from, to } of v.visibleRanges) for (let p = from; p <= to;) { const l = v.state.doc.lineAt(p); if (l.from > last && l.text.startsWith("## ")) b.add(l.from, l.from, LOOK); last = l.from; p = l.to + 1; }
		return b.finish();
	}
}, { decorations: (p) => p.decorations });
function hiddenProperties(doc: Text): DecorationSet {
	if (doc.line(1).text !== "---") return Decoration.none;
	for (let n = 2; n <= Math.min(doc.lines, 9); n++) if (doc.line(n).text === "---") return Decoration.set(Decoration.replace({ block: true }).range(0, doc.line(n).to));
	return Decoration.none;
}
const hideProperties = StateField.define<DecorationSet>({ create: (s) => hiddenProperties(s.doc), update: (on, tr) => (tr.docChanged ? hiddenProperties(tr.state.doc) : on), provide: (f) => EditorView.decorations.from(f) });

class DividerBlock extends WidgetType {
	eq(): boolean { return true; }
	get estimatedHeight(): number { return 20; }
	toDOM(): HTMLElement { const el = document.createElement("div"); el.className = "hr cm-line"; el.style.cssText = "height:15px;overflow:hidden"; el.appendChild(document.createElement("hr")); return el; }
}
const DIVIDER = Decoration.replace({ widget: new DividerBlock(), block: true });
function dividers({ doc, selection }: EditorState): DecorationSet {
	const blocks = [];
	let n = 0, properties = doc.line(1).text === "---";
	for (const text of doc.iterLines()) {
		n++;
		if (text !== "---") continue;
		const { from, to } = doc.line(n);
		if (!properties && !selection.ranges.some((r) => r.from <= to && r.to >= from)) blocks.push(DIVIDER.range(from, to));
		if (n > 1) properties = false;
	}
	return Decoration.set(blocks);
}
const drawDividers = StateField.define<DecorationSet>({ create: dividers, update: (on, tr) => (tr.docChanged || tr.selection ? dividers(tr.state) : on), provide: (f) => EditorView.decorations.from(f) });

const folded = ([from, to]: [number, number]) => StateField.define<DecorationSet>({ create: (s) => Decoration.set(Decoration.replace({}).range(s.doc.line(from).to, s.doc.line(to).to)), update: (on, tr) => on.map(tr.changes), provide: (f) => EditorView.decorations.from(f) });

const O = (): any => overlayForPath(path);
const rows = () => (Array.from(view.contentDOM.children) as HTMLElement[]).filter((b) => b.classList.contains("cm-line"));
const numberOf = (el: HTMLElement) => view.state.doc.lineAt(view.posAtDOM(el)).number;
const rowOf = (n: number) => rows().find((b) => numberOf(b) === n)?.getBoundingClientRect() ?? null;
const listTop = (n: number) => view.documentTop + view.lineBlockAt(view.state.doc.line(n).from).top * (view as any).scaleY;
const file = (p: string) => { if (!files.has(p)) files.set(p, { path: p }); return files.get(p)!; };
const inkFile = (p: string) => [...adapter.files.keys()].find((k) => k.endsWith(`/${ids.get(p)}.json`)) ?? "";
const put = (n: number, letters: string, userEvent: string) => {
	const at = view.state.doc.line(n).to;
	view.dispatch({ changes: { from: at, insert: letters }, userEvent, ...(userEvent === "set" ? {} : { selection: { anchor: at + letters.length } }) });
	second?.dispatch({ changes: { from: at, insert: letters }, userEvent: "set" });
	texts.set(path, view.state.doc.toString());
};
function pane(text: string, from: number): EditorView {
	const leaf = document.body.appendChild(document.createElement("div")), content = leaf.appendChild(document.createElement("div")), el = content.appendChild(document.createElement("div"));
	leaf.className = "workspace-leaf-content"; leaf.setAttribute("data-type", "markdown"); content.className = "view-content"; el.className = "markdown-source-view mod-cm6";
	el.style.cssText = `position:relative;margin:20px;width:${width}px;height:800px;overflow:hidden`;
	const v = new EditorView({ parent: el, scrollTo: EditorView.scrollIntoView(from, { y: "center" }), state: EditorState.create({ doc: text, extensions }) });
	const sizer = document.createElement("div"), container = document.createElement("div");
	sizer.className = "cm-sizer"; container.className = "cm-contentContainer";
	v.contentDOM.parentElement!.insertBefore(sizer, v.contentDOM); sizer.appendChild(container); container.appendChild(v.contentDOM);
	v.requestMeasure();
	return v;
}
const letterOf = (text: string, line: number): number => text.split("\n").slice(0, line - 1).join("\n").length + 1;

(window as any).ml = {
	async open(disk: Disk, p: string, at: number, canvas: boolean, hidden: boolean, wide: number, keeps: boolean, fold: [number, number] | null) {
		for (const [k, v] of Object.entries(disk.texts)) texts.set(k, v);
		for (const [k, v] of Object.entries(disk.ids)) ids.set(k, v);
		for (const [k, v] of Object.entries(disk.local)) local.set(k, v);
		if (keeps) setMovedLineStore({ load: (k) => JSON.parse(local.get(k) ?? "null"), save: (k, v) => { given.push([Math.round(performance.now() - typedAt), ending]); if (v === null) local.delete(k); else local.set(k, JSON.stringify(v)); } });
		store.onLanded = linesLanded;
		for (const [k, v] of Object.entries(disk.ink)) adapter.externalWrite(k, v);
		const write = adapter.write.bind(adapter);
		adapter.write = async (k: string, d: string) => { writes.push([Math.round(performance.now()), d.length]); return write(k, d); };
		setPenInk(true); setScrollExpansionEnabled(canvas); setInlineTool("pen"); pickStripColor("Red", "#ff0000"); setInkSizeMult("pen", 1);
		inlineInk.attachHost({ readPageId: (n: string) => ids.get(n) ?? null, loadSidecar: (id: string) => store.load(id),
			claimId: async (n: string, id: string) => {
				ids.set(n, id);
				setTimeout(() => { if (n !== path) return; view.dispatch({ changes: { from: 0, insert: `---\nhandwriting-page-id: ${id}\n---\n` }, userEvent: "set" }); texts.set(n, view.state.doc.toString()); }, 60);
				return { pageId: id };
			},
			scheduleSidecar: (id: string, page: any) => store.schedule(id, page), scheduleSidecarNow: (id: string, page: any) => store.saveNow(id, page), hasQueuedWrite: (id: string) => store.hasQueuedWrite(id), sidecarStamp: (id: string) => store.knownHash.get(id), noteText: async (n: string) => texts.get(n) ?? null, notify: () => {} } as any);
		path = p; width = wide;
		const app = { commands: { executeCommandById: () => false }, vault: { getConfig: () => false } };
		extensions = [history(), EditorView.lineWrapping, editorInfoField.init(() => ({ app, file: file(path), editor: {} }) as any), inkOverlayExtension(), looks, drawDividers, ...(hidden ? [hideProperties] : []), ...(fold ? [folded(fold)] : []),
			EditorView.theme({ "&": { width: "100%", height: "800px" }, ".cm-scroller": { overflowY: "auto", overflowX: "hidden" }, ".cm-content": { fontSize: "10px", lineHeight: "15px" } })];
		view = pane(texts.get(p)!, letterOf(texts.get(p)!, at));
		await rest(2500);
		const { doc } = view.state, s = view.scrollDOM;
		return { strokes: inlineInk.strokes(path).length, canvas: !!O()?.canvasMode, drawn: [doc.lineAt(view.viewport.from).number, doc.lineAt(view.viewport.to).number], pane: [s.clientHeight, s.scrollTop, s.scrollHeight, view.defaultLineHeight, rows().length] };
	},
	rest,
	async idLines() { for (let i = 0; i < 600 && view.state.doc.line(2).text !== `handwriting-page-id: ${ids.get(path)}`; i++) await frame(); await frames(2); },
	async beside(at: number) { second = pane(view.state.doc.toString(), letterOf(view.state.doc.toString(), at)); await rest(1500); },
	async wide(px: number) { view.dom.parentElement!.style.width = `${px}px`; await rest(1500); },
	async jump(n: number) {
		const s = view.scrollDOM, pane = s.getBoundingClientRect();
		for (let i = 0; i < 5; i++) { s.scrollTop += (rowOf(n)?.top ?? listTop(n)) - (pane.top + pane.bottom) / 2; await frames(4); }
		await rest(1200);
	},
	async readPast(n: number) {
		const s = view.scrollDOM;
		s.scrollTop = 0; await frames(4);
		for (let i = 1; numberOf(rows().at(-1)!) < Math.min(n + 60, view.state.doc.lines) && i < 200; i++) { s.scrollTop += 400; await frames(i % 10 ? 3 : 30); }
		await rest(1200);
	},
	async pen(n: number) {
		const had = new Set(inlineInk.strokes(path).map((s) => s.id)), r = rowOf(n)!, x = view.contentDOM.getBoundingClientRect().left + 400, y = (r.top + r.bottom) / 2;
		const send = (type: string, dx: number, buttons: number) => (document.elementFromPoint(x + dx, y) ?? view.contentDOM).dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, composed: true, pointerType: "pen", pointerId: 77, isPrimary: true, clientX: x + dx, clientY: y, buttons, pressure: buttons ? 0.5 : 0 }));
		send("pointermove", 0, 0); await frame();
		send("pointerdown", 0, 1);
		for (let i = 1; i <= 8; i++) { await frame(); send("pointermove", i * 5, 1); }
		send("pointerup", 40, 0);
		return inlineInk.strokes(path).find((s) => !had.has(s.id))?.id ?? "";
	},
	type(n: number, letters: string) { put(n, letters, "input.type"); typedAt = performance.now(); },
	undo() { undo(view); texts.set(path, view.state.doc.toString()); },
	async another(next: string, ms: number, fresh: boolean) {
		const info = view.state.field(editorInfoField) as any;
		info.file = file(next); path = next;
		await rest(ms);
		const text = texts.get(next)!;
		if (fresh) view.setState(EditorState.create({ doc: text, extensions }));
		else view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text }, userEvent: "set" });
		await frames(4);
	},
	async close() { view.destroy(); await frames(4); },
	async quit() {
		const tasks: (() => Promise<void>)[] = [];
		ends(() => heard.get("quit")!({ add: (task: () => Promise<void>) => tasks.push(task) }));
		await Promise.all(tasks.map((task) => task()));
		return tasks.length;
	},
	async hide() {
		Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
		ends(() => document.dispatchEvent(new Event("visibilitychange")));
		await rest(100);
	},
	async blur() { ends(() => window.dispatchEvent(new Event("blur"))); await rest(1000); },
	async gone() { ends(() => window.dispatchEvent(new Event("pagehide"))); await rest(100); },
	force() {},
	stands(id: string, n: number): Stands {
		const s = (inlineInk.strokes(path) as any[]).find((s) => s.id === id), o = O(), c = view.contentDOM, k = (o.cssScale || 1) * (o.fontZoom || 1), zero = c.getBoundingClientRect().top + parseFloat(getComputedStyle(c).paddingTop);
		const y = zero + (s.points[0].y + o.lineAnchorDy(s)) * k, row = rowOf(n), on = rows().find((b) => { const r = b.getBoundingClientRect(); return r.top <= y && r.bottom > y; });
		return { under: row ? r1((y - row.top) / k) : null, on: on ? numberOf(on) : null, line: s.lineAnchor?.line ?? null, above: s.lineAnchor?.above !== undefined, y: r1(s.points[0].y) };
	},
	disk(): Disk { return { texts: Object.fromEntries(texts), ids: Object.fromEntries(ids), ink: Object.fromEntries(adapter.files), local: Object.fromEntries(local) }; },
	inkText(p: string) { return adapter.files.get(inkFile(p)) ?? null; },
	given() { return given; },
	writes() { return writes; },
};
