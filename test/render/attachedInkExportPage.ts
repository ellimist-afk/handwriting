import { EditorState, StateEffect, RangeSetBuilder, StateField } from "@codemirror/state";
import { codeFolding, foldEffect, forceParsing, Language, StreamLanguage, syntaxTree, syntaxTreeAvailable } from "@codemirror/language";
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { Platform } from "obsidian";
import { inlineInk, inkOverlayExtension, instances, overlayForPath, pickStripColor, setInkSizeMult, setInlineTool, setScrollExpansionEnabled } from "../../src/inline/InkOverlay";
import { targetAt } from "../../src/inline/InkAttachments";
import { setPenInk } from "../../src/inline/PenInk";
import { inkToSvg } from "../../src/ink/SvgExport";
import { parsePage, serializePage } from "../../src/model/PageData";
import { installObsidianDom } from "./obsidianDom";
import { registerExports } from "./attachedInkExportCommands";
import { editorInfoField } from "./iphoneObsidianStub";

Object.assign(Platform, { isMobile: false, isDesktop: true, isIosApp: false, isDesktopApp: true, isMobileApp: false, isPhone: false, isWin: true });
installObsidianDom();
const PATH = "notes/attached-export.md", PAGE_ID = "attached-export-0001", PANE = 1000;
const O = (): any => overlayForPath(PATH);
const frame = () => new Promise<void>(r => requestAnimationFrame(() => r())), frames = async (n: number) => { for (let i = 0; i < n; i++) await frame(); };
const r2 = (v: number) => Math.round(v * 100) / 100, scale = () => (O().cssScale || 1) * (O().fontZoom || 1);
const LOOK = Decoration.line({ class: "part-heading HyperMD-header" }), CODE = Decoration.line({ class: "code-row HyperMD-codeblock" }), WORDS = Decoration.mark({ class: "look" });
const INNER = Decoration.line({ class: "part-heading" }), INNER_WORDS = Decoration.mark({ class: "look cm-header cm-header-2" });
const BOX = Decoration.line({ class: "box-row HyperMD-list-line HyperMD-task-line" }), HIDDEN = Decoration.replace({}), PATHS = /\]\(a-made-up-path[^)]*\)/;
const lookOf = (row: string) => (/^- \[ \] /.test(row) ? BOX : /^(?:> |- )## /.test(row) ? INNER : null);
const titleOf = (doc: EditorState["doc"], n: number) => { const [, ones, twos] = (n > 3 && n < doc.lines && /^[A-Za-z]/.test(doc.line(n).text) && /^(?:(=+)|(-{2,}))$/.exec(doc.line(n + 1).text)) || []; return ones ? 1 : twos ? 2 : 0; };
const TITLES = [1, 2].map((k) => ({ row: Decoration.line({ class: `part-heading HyperMD-header HyperMD-header-${k}` }), words: Decoration.mark({ class: `look cm-header cm-header-${k}` }), signs: Decoration.line({ class: `HyperMD-header-line HyperMD-header-line-${k}` }) }));
const codeRows = (doc: string) => new Set([...doc.matchAll(/^```[^\n]*\n[\s\S]*?\n```$/gm)].flatMap(m => { let from = m.index; return m[0].split("\n").map(l => { const at = from; from += l.length + 1; return at; }); }));
let codeLook = true;
let codeWaits = false;
let deaf = false;
let wholeOnly = false;
let parsed = true;
const known = new Set<number>();
let byParse = false;
let rowTakes = 0;
const passedOver = (s: EditorState): { from: number; to: number }[] => (byParse ? s.field((Language as any).state as StateField<any>).context.skipped : []);
const parsedThere = (s: EditorState, { from, to }: { from: number; to: number }) => !byParse || (syntaxTree(s).length >= to && syntaxTreeAvailable(s, to) && !passedOver(s).some(p => p.from < to && p.to > from));
const idle = window.requestIdleCallback.bind(window), waiting: IdleRequestCallback[] = [];
const language = StreamLanguage.define({ token(s) { for (const until = performance.now() + rowTakes; performance.now() < until;); s.skipToEnd(); return s.string.startsWith("## ") ? "heading" : null; } });
function dress(v: EditorView, sent = true): DecorationSet {
	const b = new RangeSetBuilder<Decoration>();
	const code = codeRows(v.state.doc.toString());
	let last = -1;
	for (const { from, to } of v.visibleRanges) for (let p = from; p <= to;) {
		const l = v.state.doc.lineAt(p), heading = (parsed || known.has(l.from)) && l.text.startsWith("## ");
		if (l.from > last && l.length > 0 && (heading || (codeLook && code.has(l.from) && (sent || known.has(l.from)))) && (!byParse || syntaxTree(v.state).length >= l.to)) { b.add(l.from, l.from, heading ? LOOK : CODE); b.add(l.from, l.to, WORDS); if (heading || codeWaits) known.add(l.from); }
		else if (l.from > last && (!byParse || syntaxTree(v.state).length >= l.to)) {
			const look = lookOf(l.text), title = TITLES[titleOf(v.state.doc, l.number) - 1], over = TITLES[titleOf(v.state.doc, l.number - 1) - 1], path = PATHS.exec(l.text);
			if (look) { b.add(l.from, l.from, look); b.add(l.from, l.to, look === INNER ? INNER_WORDS : WORDS); }
			else if (title) { b.add(l.from, l.from, title.row); b.add(l.from, l.to, title.words); }
			else if (over) b.add(l.from, l.from, over.signs);
			if (path) b.add(l.from + path.index + 1, l.from + path.index + path[0].length, HIDDEN);
		}
		last = l.from; p = l.to + 1;
	}
	return b.finish();
}
const dresser = ViewPlugin.fromClass(class {
	decorations: DecorationSet;
	constructor(v: EditorView) { this.decorations = dress(v); }
	update(u: ViewUpdate) {
		const sent = !codeWaits || u.transactions.length > 0;
		if (wholeOnly && !parsedThere(u.state, u.view.viewport)) this.decorations = this.decorations.map(u.changes);
		else if (u.docChanged || u.viewportChanged || (codeWaits && sent) || (!deaf && syntaxTree(u.startState) !== syntaxTree(u.state))) this.decorations = dress(u.view, sent);
		if (!sent && u.viewportChanged) setTimeout(() => u.view.dispatch({}));
	}
}, { decorations: p => p.decorations });

let coming: "at once" | "late" | "loaded" = "at once";
let pictureUrl = "";
class Tall extends WidgetType {
	constructor(readonly block: boolean) { super(); }
	eq(other: Tall) { return other.block === this.block; }
	get estimatedHeight() { return 100; }
	toDOM() {
		const d = document.createElement("div");
		d.className = "internal-embed media-embed image-embed is-loaded tall-picture";
		d.style.cssText = `display:${this.block ? "block" : "inline-block"};vertical-align:top;width:300px`;
		if (coming === "at once") d.appendChild(document.createElement("div")).style.height = "380px";
		if (coming === "loaded") { const img = d.appendChild(document.createElement("img")); img.src = pictureUrl; img.style.cssText = "display:block;width:300px"; }
		if (coming === "late") { d.classList.remove("is-loaded"); setTimeout(() => { d.classList.add("is-loaded"); d.appendChild(document.createElement("div")).style.height = "380px"; }, 200); }
		return d;
	}
}
class Foreign extends WidgetType {
	eq() { return true; }
	toDOM() { const d = document.createElement("div"); d.style.height = "120px"; return d; }
}
class Embed extends WidgetType {
	eq() { return true; }
	toDOM() { const d = document.createElement("div"); d.className = "internal-embed markdown-embed"; setTimeout(() => { d.appendChild(document.createElement("div")).style.height = "240px"; }, 200); return d; }
}
class Words extends WidgetType {
	constructor(readonly px: number, readonly kind = "") { super(); }
	eq(other: Words) { return other.px === this.px && other.kind === this.kind; }
	toDOM() {
		const d = document.createElement("div"), inner = d.appendChild(document.createElement("div"));
		d.className = "word-box";
		inner.style.height = `${this.kind === "Filled" ? 40 : this.px}px`;
		if (this.kind === "Spaced") inner.style.margin = "16px 0";
		if (this.kind === "Filled") setTimeout(() => { inner.style.height = "120px"; }, 200);
		return d;
	}
}
class Divider extends WidgetType {
	eq() { return true; }
	get estimatedHeight() { return 20; }
	toDOM() { const d = document.createElement("div"); d.className = "hr cm-line"; d.style.height = "9px"; return d; }
}
const dividers = (state: EditorState) => [...state.doc.toString().matchAll(/\n\n---(?=\n\n)/g)].map(m => Decoration.replace({ widget: new Divider(), block: true }).range(m.index + 2, m.index + 5));
const wordBlocks = (state: EditorState) => [...state.doc.toString().matchAll(/^> \[!note\] (Drawn|Spaced|Filled)\.(?:\n> .*)+$|^<div>\nDrawn\.\n<\/div>$/gm)].filter(m => !byParse || m[0].startsWith(">") || syntaxTree(state).length >= m.index + m[0].length).map(m => Decoration.replace({ widget: new Words(m[1] ? 24.6 + 24 * m[0].split("\n").length : 52.5, m[1]), block: true }).range(m.index, m.index + m[0].length));
const blocks = (state: EditorState) => [...state.doc.toString().matchAll(/A foreign block\.|```\w+\n(Made up|Parsed later)\.\n```|!\[\[Other note\]\]/g)]
	.filter(m => m[1] !== "Parsed later" || syntaxTree(state).length >= m.index + m[0].length).map(m => Decoration.replace({ widget: m[0].startsWith("!") ? new Embed() : new Foreign(), block: true }).range(m.index, m.index + m[0].length));
const topBlock = (state: EditorState) => { const end = state.doc.lines > 2 && state.doc.line(1).text === "---" ? state.doc.toString().indexOf("\n---", 3) : -1; return end < 0 ? [] : [Decoration.replace({ block: true }).range(0, end + 4)]; };
const pictures = (state: EditorState): DecorationSet => Decoration.set([...topBlock(state), ...dividers(state), ...blocks(state), ...wordBlocks(state), ...[...state.doc.toString().matchAll(/!\[\[tall\.png\]\]/g)].map(m => Decoration.replace(state.doc.lineAt(m.index).number % 40 ? { widget: new Tall(false) } : { widget: new Tall(true), block: true }).range(m.index, m.index + m[0].length))], true);
const drawnPictures = StateField.define<DecorationSet>({ create: pictures, update: (v, tr) => (tr.docChanged || syntaxTree(tr.startState) !== syntaxTree(tr.state) ? pictures(tr.state) : v), provide: f => EditorView.decorations.from(f) });

class Table extends WidgetType {
	constructor(readonly rows: number) { super(); }
	eq(other: Table) { return other.rows === this.rows; }
	toDOM() { const d = document.createElement("div"); d.className = "cm-embed-block cm-table-widget"; d.style.height = `${this.rows * 24 + 10}px`; return d; }
}
let tablesCome = true;
const come = StateEffect.define<null>(), TABLES = /^\| Made .*\|\n\|[ |-]+\|(?:\n\|.*\|)*$/gm;
const tablesOf = (state: EditorState): DecorationSet => Decoration.set([...state.doc.toString().matchAll(TABLES)].filter(m => tablesCome && (!byParse || syntaxTree(state).length >= m.index + m[0].length)).map(m => Decoration.replace({ widget: new Table(m[0].split("\n").length), block: true }).range(m.index, m.index + m[0].length)));
const drawnTables = StateField.define<DecorationSet>({ create: tablesOf, update: (v, tr) => (tr.docChanged || tr.effects.some(e => e.is(come)) || (!deaf && syntaxTree(tr.startState) !== syntaxTree(tr.state)) ? tablesOf(tr.state) : v), provide: f => EditorView.decorations.from(f) });
const tableMaker = ViewPlugin.fromClass(class { update(u: ViewUpdate) { if (u.viewportChanged && u.state.field(drawnTables).size < tablesOf(u.state).size) requestAnimationFrame(() => u.view.dispatch({ effects: come.of(null) })); } });

const middles = (list: readonly any[], ids: string[]) => ids.map(id => { const b = list.find(s => s.id === id)?.bbox; return b ? r2(b.y + b.height / 2) : null; });
const memoryNow = () => JSON.stringify([inlineInk.strokes(PATH), inlineInk.attachments(PATH)]);
const inkNow = () => new Map(inlineInk.strokes(PATH).map(({ lineAnchor, ...s }) => [s.id, { stroke: JSON.stringify(s), line: lineAnchor?.line }]));
const heldNow = () => (Array.from(view.contentDOM.querySelectorAll(".tall-picture, .word-box")) as HTMLElement[]).map(p => p.style.minHeight);
let view: EditorView, other: EditorView | null = null, text = "", file: string | null = null, writes = 0, pane: HTMLElement;
const EDITOR = {}, FILE = { path: PATH, extension: "md" }, commands = registerExports(PATH, () => ({ editor: EDITOR, file: FILE }));
const save = (page: any) => { file = serializePage(page); writes++; };
const rows = () => (Array.from(view.contentDOM.children) as HTMLElement[]).filter(b => b.classList.contains("cm-line"));
const numberOf = (el: HTMLElement) => view.state.doc.lineAt(view.posAtDOM(el)).number;
const rowOf = (n: number) => rows().find(b => numberOf(b) === n)?.getBoundingClientRect() ?? null;
const listTop = (n: number) => view.documentTop + view.lineBlockAt(view.state.doc.line(n).from).top * (view as any).scaleY;
const topOf = (n: number) => rowOf(n)?.top ?? listTop(n);
const glass = (ids: string[]) => middles(O().noteStrokes(PATH), ids).map(y => (y === null ? null : r2(view.documentTop + y * scale())));
function evenLetters() {
	const copy = view.scrollDOM.appendChild(view.contentDOM.cloneNode(false)), row = copy.appendChild(document.createElement("div")), run = row.appendChild(document.createElement("span")), style = document.head.appendChild(document.createElement("style"));
	row.className = "cm-line"; run.textContent = "abcdefghij".repeat(20); run.style.whiteSpace = "pre";
	const own = run.getBoundingClientRect().width / 200 / parseFloat(getComputedStyle(row).fontSize);
	view.scrollDOM.removeChild(copy);
	style.textContent = `.cm-content .cm-line { letter-spacing: ${(0.55 - own).toFixed(3)}em; }`;
}
async function jump(n: number) {
	const s = view.scrollDOM;
	for (let i = 0; i < 4; i++) { const pane = s.getBoundingClientRect(); s.scrollTop += (topOf(n) - (pane.top + pane.bottom) / 2) / O().pinchScaleNow; await frames(3); }
	await frames(30);
}

const APP = { commands: { executeCommandById: () => false }, vault: { getConfig: (k: string) => (k === "readableLineLength" ? false : undefined) } };
let box = true;
const dressed = (v: EditorView) => {
	const sizer = document.createElement("div"), container = document.createElement("div");
	sizer.className = "cm-sizer"; container.className = "cm-contentContainer";
	v.contentDOM.parentElement!.insertBefore(sizer, v.contentDOM);
	if (box) { const over = sizer.appendChild(document.createElement("div")); over.className = "metadata-container"; over.style.cssText = "height:113.97px;margin:0;padding:0;box-sizing:border-box"; }
	sizer.appendChild(container); container.appendChild(v.contentDOM);
	v.requestMeasure();
};
const stateOf = (doc: string, file: object, editor: object) => EditorState.create({ doc, extensions: [EditorView.lineWrapping, editorInfoField.init(() => ({ app: APP, file, editor }) as any), inkOverlayExtension(), dresser, drawnPictures, drawnTables, tableMaker, codeFolding(), byParse ? language : [],
	EditorView.theme({ "&": { width: "100%", height: PANE + "px" }, ".cm-scroller": { overflowY: "auto", overflowX: "hidden" }, ".cm-content": { fontSize: "10px", lineHeight: "15px" } })] });

export type Page_ = { row: number; y: number; left: number; selection: number[]; focus: boolean; k: number; scrolls: string; paper: number; text: number; drawnTo: number; onRecord: number };
const stands = (): Page_ => {
	const p = view.scrollDOM.getBoundingClientRect(), first = rows().find(el => { const r = el.getBoundingClientRect(); return r.bottom > p.top && r.top < p.bottom && r.right > p.left && r.left < p.right; }), { anchor, head } = view.state.selection.main;
	return { row: first ? numberOf(first) : 0, y: r2((first ?? view.contentDOM).getBoundingClientRect().top), left: view.scrollDOM.scrollLeft, selection: [anchor, head], focus: document.activeElement === view.contentDOM, k: r2(O().pinchScaleNow), scrolls: view.scrollDOM.style.scrollBehavior, paper: view.scrollDOM.scrollHeight, text: r2(view.contentHeight), drawnTo: numberOf(rows().at(-1)!), onRecord: O().lineAnchors.measuredFor(PATH) };
};
export type Exported = { file: string; plain: boolean; ms: number; before: Page_; after: Page_; later: Page_; ink: (number | null)[][]; moved: number; scrolls: number[][]; writes: number; same: boolean; today: (number | null)[]; said: string[]; sent: number; memory: [boolean, boolean] };

const putIn = () => view.dispatch({ changes: { from: view.state.doc.line(150).from, insert: "Put in meanwhile.\n" } });
(window as any).ax = {
	putIn,
	async set(what: { parsed?: boolean; code?: boolean | "late"; whole?: boolean; coming?: typeof coming; smooth?: boolean; hidden?: boolean; breaks?: number | "held"; slow?: number; foul?: boolean; types?: number; tables?: boolean }) {
		if (what.tables !== undefined) { tablesCome = what.tables; view.dispatch({ effects: come.of(null) }); await frames(10); }
		if (what.parsed !== undefined) parsed = what.parsed;
		if (what.code !== undefined) [codeLook, codeWaits] = [!!what.code, what.code === "late"];
		if (what.whole !== undefined) wholeOnly = what.whole;
		if (what.coming) coming = what.coming;
		if (coming === "loaded" && !pictureUrl) {
			const c = document.createElement("canvas"), img = new Image();
			[c.width, c.height] = [300, 380]; c.getContext("2d")!.fillRect(0, 0, 300, 380); img.src = pictureUrl = c.toDataURL();
			await img.decode();
		}
		if (what.smooth !== undefined) view.scrollDOM.style.scrollBehavior = what.smooth ? "smooth" : "";
		if (what.hidden !== undefined) { pane.style.display = what.hidden ? "none" : ""; await frames(10); }
		if (what.slow) { const ms = what.slow, real = view.elementAtHeight.bind(view); (view as any).elementAtHeight = (h: number) => { for (const until = performance.now() + ms; performance.now() < until;); return real(h); }; }
		if (what.types) { let left = what.types; const real = view.elementAtHeight.bind(view); (view as any).elementAtHeight = (h: number) => { const block = real(h); if (--left === 0) putIn(); return block; }; }
		if (what.foul) { const o = O(), real = o.requestLineBoxes; o.requestLineBoxes = (fresh?: boolean) => { if (!fresh || o.inUpdate) return real.call(o, fresh); o.requestLineBoxes = real; throw new Error("the clean-up failed, on purpose"); }; }
		if (what.breaks) { let left = what.breaks === "held" ? Infinity : what.breaks; const real = view.elementAtHeight.bind(view); (view as any).elementAtHeight = (h: number) => { if (left === Infinity ? heldNow().some(Boolean) && ((left = -1), true) : left-- === 0) throw new Error("the measure failed, on purpose"); return real(h); }; }
	},
	async export(what: "svg" | "pdf", ids: string[]): Promise<Exported> {
		const memory = memoryNow(), ink = inkNow(), strokes = O().exportStrokes(PATH), today = middles(strokes, ids), plain = inkToSvg(strokes);
		const visible = pane.style.display !== "none", none = {} as Page_, had = file, count = writes, before = visible ? stands() : none, marks = !visible ? [] : rows().filter(el => { const r = el.getBoundingClientRect(), p = view.scrollDOM.getBoundingClientRect(); return before.row > 0 && r.bottom > p.top && r.top < p.bottom; }).map(el => [numberOf(el), el.getBoundingClientRect().top] as const).filter((_, i, all) => i === 0 || i === all.length - 1), inkBefore = visible ? glass(ids) : [];
		const s = view.scrollDOM, scroll = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop")!, scrolls: number[][] = [];
		Object.defineProperty(s, "scrollTop", { configurable: true, get: () => scroll.get!.call(s), set: (v: number) => { scroll.set!.call(s, v); scrolls.push([v, scroll.get!.call(s), view.contentHeight].map(r2)); } });
		const debug = console.debug, said: string[] = [];
		console.debug = (...words: unknown[]) => { said.push(words.join(" ")); };
		let sent = 0;
		const dispatch = view.dispatch;
		view.dispatch = ((...specs: any[]) => { sent++; (dispatch as any).apply(view, specs); }) as typeof view.dispatch;
		const start = performance.now(), written = commands.run(what), ms = Math.round(performance.now() - start), asBefore = memoryNow() === memory, after = visible ? stands() : none, inkAfter = visible ? glass(ids) : [];
		Reflect.deleteProperty(s, "scrollTop"); Reflect.deleteProperty(view, "dispatch"); console.debug = debug;
		let moved = 0;
		const text = await written, away = () => { for (const [n, y] of marks) moved = Math.max(moved, Math.abs((rowOf(n)?.top ?? Infinity) - y)); };
		away();
		for (let i = 0; i < 80; i++) { await frame(); away(); }
		const inkLater = inkNow(), stays = [...ink].every(([id, was]) => { const is = inkLater.get(id); return is?.stroke === was.stroke && (was.line === undefined || is.line === was.line); });
		return { file: text, plain: text === plain, ms, before, after, later: visible ? stands() : none, ink: [inkBefore, inkAfter, visible ? glass(ids) : []], moved: r2(moved), scrolls, writes: writes - count, same: file === had, today, said, sent, memory: [asBefore, stays] };
	},
	async leave() {
		const written = commands.run("svg"), drawn = Array.from(view.contentDOM.querySelectorAll(".tall-picture")) as HTMLElement[], before = heldNow();
		await (window as any).ax.awayAndBack(); await written; await frames(80);
		return { before, after: drawn.map(p => p.style.minHeight), now: heldNow() };
	},
	async awayAndBack() {
		view.setState(stateOf(Array.from({ length: 300 }, (_, i) => `Other ${i + 1}.`).join("\n"), { path: "notes/other.md", extension: "md" }, {}));
		await frames(30);
		view.setState(stateOf(text, FILE, EDITOR));
		await frames(90);
	},
	stands,
	async paper(px: number | "aside") {
		const s = view.scrollDOM;
		if (px !== "aside") s.scrollTop = s.scrollHeight - s.clientHeight - px;
		else for (let i = 0; i < 12 && stands().row > 0; i++) { s.scrollLeft = s.scrollWidth; await frames(10); }
		await frames(60);
		return stands().row === 0;
	},
	async copied(ids: string[], svg = true) {
		const s = view.scrollDOM, real = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop")!;
		let scrolls = 0;
		Object.defineProperty(s, "scrollTop", { configurable: true, get: () => real.get!.call(s), set: (v: number) => { scrolls++; real.set!.call(s, v); } });
		const today = middles(O().exportStrokes(PATH), ids), copy = middles(commands.copied(), ids), forCopy = scrolls;
		if (svg) await commands.run("svg");
		return { today, copy, forCopy, forSvg: scrolls - forCopy };
	},
	rowTop(n: number) { return r2(view.lineBlockAt(view.state.doc.line(n).from).top); },
	offList(n: number) { return r2(rowOf(n)!.top - listTop(n)); },
	parsedTo() { return syntaxTree(view.state).length; },
	parsesOn(row = 0) { rowTakes = row; window.requestIdleCallback = idle; for (const then of waiting.splice(0)) idle(then); },
	passedOver() { const [first] = passedOver(view.state).map(p => p.from).sort((a, b) => a - b); return first === undefined ? 0 : view.state.doc.lineAt(first).number; },
	async leap(n: number) { view.scrollDOM.scrollTop += topOf(n) - view.scrollDOM.getBoundingClientRect().top; for (let i = 0; i < 120; i++) { await frame(); if (rowOf(n) && parsedThere(view.state, view.viewport)) return i; } return -1; },
	high(n: number) { return r2(view.lineBlockAt(view.state.doc.line(n).from).height); },
	parseTo(n: number) { forceParsing(view, view.state.doc.line(n).to, 5000); },
	parseAll(unheard = false) { deaf = unheard; forceParsing(view, view.state.doc.length, 5000); deaf = false; },
	async open(note: string, json: string, parse = false, width = 1400, canvas = true, over = true) {
		box = over; text = note; file = json || null; byParse = parse;
		if (parse) window.requestIdleCallback = (then) => { waiting.push(then); return 0; };
		const leaf = document.body.appendChild(document.createElement("div")), content = leaf.appendChild(document.createElement("div")), el = content.appendChild(document.createElement("div"));
		leaf.className = "workspace-leaf-content"; leaf.setAttribute("data-type", "markdown"); content.className = "view-content"; el.className = "markdown-source-view mod-cm6 is-live-preview";
		el.style.cssText = `position:relative;margin-left:40px;margin-top:40px;width:${width}px;height:${PANE}px;overflow:hidden`;
		setPenInk(true); setScrollExpansionEnabled(canvas); setInlineTool("pen"); pickStripColor("Black", "#1a1a1a"); setInkSizeMult("pen", 1);
		inlineInk.attachHost({ readPageId: () => PAGE_ID, claimId: async () => ({ pageId: PAGE_ID }), loadSidecar: async (id: string) => (file ? parsePage(file, id) : null),
			scheduleSidecar: (_id: string, page: any) => save(page), scheduleSidecarNow: async (_id: string, page: any) => save(page), notify: () => {} } as any);
		pane = el;
		view = new EditorView({ parent: el, state: stateOf(text, FILE, EDITOR) });
		evenLetters();
		dressed(view);
		const wanted = json ? JSON.parse(json).strokes.length as number : 0;
		for (let i = 0; i < 120 && !(O() && inlineInk.strokes(PATH).length >= wanted); i++) await frame();
		await frames(60);
		return { strokes: inlineInk.strokes(PATH).length, canvas: !!O().canvasMode };
	},
	jump,
	async readPast(n: number) {
		const s = view.scrollDOM;
		s.scrollTop = 0; await frames(3);
		for (let i = 1; numberOf(rows().at(-1)!) < Math.min(n + 80, view.state.doc.lines) && i < 100; i++) { s.scrollTop += 400; await frames(i % 10 ? 3 : 30); }
		await frames(60);
	},
	plain() {
		const p = view.scrollDOM.getBoundingClientRect();
		return rows().filter(r => view.state.doc.line(numberOf(r)).text.startsWith("## ") && !r.classList.contains("part-heading")).map(r => { const { top, bottom } = r.getBoundingClientRect(); return [numberOf(r), bottom > p.top && top < p.bottom]; });
	},
	async fold(a: number, b: number) { view.dispatch({ effects: foldEffect.of({ from: view.state.doc.line(a).to, to: view.state.doc.line(b).to }) }); await frames(30); },
	async enter() { const { from } = view.state.doc.line(4); view.focus(); view.dispatch({ changes: { from, insert: "\n" }, selection: { anchor: from + 1 }, userEvent: "input.type" }); await frames(60); },
	async replace(a: number, b: number, insert: string) { const { doc } = view.state; view.dispatch({ changes: { from: doc.line(a).from, to: doc.line(b).to, insert } }); await new Promise(r => setTimeout(r, 3000)); return O().lineAnchors.windowOpen as boolean; },
	async creep(n: number) {
		const s = view.scrollDOM, was = JSON.stringify(view.viewport);
		for (let i = 0; i < 40 && !((rowOf(n)?.bottom ?? Infinity) < s.getBoundingClientRect().bottom - 5); i++) { s.scrollTop += 40; await frames(3); }
		await frames(30);
		return JSON.stringify(view.viewport) === was;
	},
	async letter(n: number) { const { to } = view.state.doc.line(n); view.focus(); view.dispatch({ changes: { from: to, insert: "x" }, selection: { anchor: to + 1 }, userEvent: "input.type" }); await frames(60); },
	async hundred(rest = 90) { const taken = O().resetNoteZoom() as boolean; await frames(rest); view.scrollDOM.scrollLeft = 0; await frames(30); return taken; },
	async pen(n: number, dx: number, dy = 0) {
		const at = n > 0 ? rowOf(n)! : view.scrollDOM.getBoundingClientRect(), x = n > 0 ? view.contentDOM.getBoundingClientRect().left + dx * scale() : at.left + dx, y = (at.top + at.bottom) / 2 - dy, had = new Set(inlineInk.strokes(PATH).map(s => s.id));
		const send = (type: string, by: number, buttons: number) => (document.elementFromPoint(x + by, y) ?? view.contentDOM).dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, composed: true, pointerType: "pen", pointerId: 77, isPrimary: true, clientX: x + by, clientY: y, buttons, pressure: buttons ? 0.5 : 0 }));
		send("pointermove", 0, 0); await frame();
		send("pointerdown", 0, 1);
		for (let i = 1; i <= 8; i++) { await frame(); send("pointermove", i * 5, 1); }
		send("pointerup", 40, 0);
		await frames(6);
		return inlineInk.strokes(PATH).filter(s => !had.has(s.id)).map(s => s.id);
	},
	async penAfter(n: number, dx: number) {
		const debug = console.debug, said: string[] = [];
		console.debug = (...words: unknown[]) => { said.push(words.join(" ")); };
		const written = commands.run("svg"), { top, bottom } = rowOf(n)!;
		console.debug = debug;
		const [id] = await (window as any).ax.pen(n, dx) as string[], off = () => r2(glass([id!])[0]! - (top + bottom) / 2), now = off();
		await frames(60); await written;
		return { id: id!, off: [now, off()], said };
	},
	record(group: string, word: string, id: string) {
		const at = text.indexOf(word), pts = JSON.parse(file!).strokes.find((s: any) => s.id === id).pts as number[];
		return { v: 1, id: group, strokeIds: [id], target: targetAt(text, at, at + word.length, "range"), ref: O().followRefAt(at), layout: { width: view.contentDOM.clientWidth, font: 10 }, probe: { id, x: pts[0], y: pts[1] } };
	},
	lines(ids: string[]) { return ids.map(id => inlineInk.strokes(PATH).find(s => s.id === id)?.lineAnchor?.line ?? null); },
	screen(ids: string[]) { return middles(O().noteStrokes(PATH), ids); },
	heights() { return { headings: [...new Set(rows().filter(r => view.state.doc.lineAt(view.posAtDOM(r)).text.startsWith("## ")).map(r => r2(r.getBoundingClientRect().height)))], picture: r2(view.contentDOM.querySelector(".tall-picture")?.getBoundingClientRect().height ?? 0), held: heldNow() }; },
	async second(n: number) {
		const leaf = pane.closest(".workspace-leaf-content")!.cloneNode(false) as HTMLElement, content = leaf.appendChild(document.createElement("div")), el = content.appendChild(document.createElement("div")), first = view;
		content.className = "view-content"; el.className = "markdown-source-view mod-cm6"; el.style.cssText = `position:absolute;left:1500px;top:40px;width:1400px;height:${PANE}px;overflow:hidden`;
		document.body.appendChild(leaf);
		other = new EditorView({ parent: el, state: stateOf(text, FILE, {}) });
		dressed(other);
		await frames(60); view = other; await jump(n); view = first;
	},
	secondStands(ids: string[]) {
		const overlay = [...instances].find(p => p.view === other)!, top = other!.scrollDOM.getBoundingClientRect().top, row = (Array.from(other!.contentDOM.children) as HTMLElement[]).find(r => r.classList.contains("cm-line") && r.getBoundingClientRect().bottom > top)!;
		return { scroll: other!.scrollDOM.scrollTop, row: other!.state.doc.lineAt(other!.posAtDOM(row)).number, y: r2(row.getBoundingClientRect().top), ink: middles(overlay.noteStrokes(PATH), ids) };
	},
	async close() { window.dispatchEvent(new Event("pagehide")); view.destroy(); await frames(30); return file; },
	file() { return file; },
};
