import { history, redo, undo } from "@codemirror/commands";
import { EditorState, RangeSetBuilder, StateEffect, StateField, type Extension, type Text } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { Platform } from "obsidian";
import { inlineInk, inkOverlayExtension, instances, pickStripColor, setEraserWholeStrokes, setInkSizeMult, setInlineEraserMode, setInlineLassoMode, setInlineTool, setScrollExpansionEnabled } from "../../src/inline/InkOverlay";
import { setPenInk } from "../../src/inline/PenInk";
import { computeBBox } from "../../src/ink/Stroke";
import { parsePage } from "../../src/model/PageData";
import { FakeAdapter } from "../../src/persistence/FakeAdapter";
import { PageStore } from "../../src/persistence/PageStore";
import { installObsidianDom } from "./obsidianDom";
import { editorInfoField } from "./iphoneObsidianStub";

Object.assign(Platform, { isMobile: false, isDesktop: true, isIosApp: false, isDesktopApp: true, isMobileApp: false, isPhone: false, isWin: true });
installObsidianDom();

export type Disk = Record<string, string>;
export type How = "top" | "left" | "link" | "jump" | "bar";
export interface Opens {
	how: How;
	line: number;
	canvas: boolean;
	width?: number;
	font?: number;
	fold?: [number, number];
	lookAfter?: number;
	late?: number;
	anew?: number;
	behind?: boolean;
	second?: boolean;
	pen?: number;
	rest?: number;
	atPaint?: boolean;
	before?: () => Promise<void>;
	last?: () => void;
}
export interface Opened { strokes: number; canvas: boolean; drawn: [number, number]; pane: [number, number]; row: number; moved: number; off?: number; offs?: Look[]; pictures: number; empty: number; writes: number; once: Once[] }
export interface Look { ms: number; lower: number; scroll: number; due: boolean; high: number[] }
export interface Once extends Stands { where: "beside" | "alone"; id: string; ms: number; beside: string; lower: number; held: number }
export interface Stands { row: number | null; down: number }
export interface Kept { points: string; rest: string; line: { line: number; top: number; width: number; fontPx: number } | null }

const ID = "0a1b2c3d-0000-4000-8000-0000000000aa";
export const note = { file: { path: "notes/rows-above.md" } };
export const adapter = new FakeAdapter(), store = new PageStore({ vault: { adapter } } as never);
const frame = () => new Promise<void>((r) => requestAnimationFrame(() => r())), frames = async (n: number) => { for (let i = 0; i < n; i++) await frame(); };
const rest = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const r2 = (v: number) => Math.round(v * 100) / 100 + 0;
let view: EditorView, first: EditorView | null = null, writes = 0;

let dressed = true;
const dress = StateEffect.define<null>(), LOOK = Decoration.line({ class: "tall-heading HyperMD-header" }), WORDS = Decoration.mark({ class: "cm-header cm-header-2" });
const looks = ViewPlugin.fromClass(class {
	decorations: DecorationSet;
	constructor(v: EditorView) { this.decorations = this.dress(v); }
	update(u: ViewUpdate) { if (u.docChanged || u.viewportChanged || u.transactions.some((t) => t.effects.some((e) => e.is(dress)))) this.decorations = this.dress(u.view); }
	dress(v: EditorView) {
		const b = new RangeSetBuilder<Decoration>();
		let last = -1;
		for (const { from, to } of dressed ? v.visibleRanges : []) for (let p = from; p <= to;) { const l = v.state.doc.lineAt(p); if (l.from > last && l.text.startsWith("## ")) { b.add(l.from, l.from, LOOK); b.add(l.from, l.to, WORDS); } last = l.from; p = l.to + 1; }
		return b.finish();
	}
}, { decorations: (p) => p.decorations });

let come = true, late = 0, anew = 0;
class Late extends WidgetType {
	high: number;
	constructor(high: number) { super(); this.high = high; }
	override eq(o: Late): boolean { return o.high === this.high; }
	override get estimatedHeight(): number { return this.high === 200 ? 100 : -1; }
	toDOM(): HTMLElement {
		const picture = this.high === 200, el = document.createElement(picture ? "div" : "span"), box = el.appendChild(document.createElement("span")), wait = picture && anew ? anew : come ? 0 : late;
		el.className = picture ? "internal-embed image-embed" : "math"; box.style.cssText = `display:${picture ? "block" : "inline-block"};width:20px;height:${wait ? 5 : this.high}px`;
		if (wait) setTimeout(() => { come = true; box.style.height = `${this.high}px`; view.requestMeasure(); }, wait);
		return el;
	}
}
const PICTURE = Decoration.replace({ widget: new Late(200), block: true }), FORMULA = Decoration.replace({ widget: new Late(60) });
const picturesOf = (doc: Text): DecorationSet => { const b = new RangeSetBuilder<Decoration>(); for (let n = 1; n <= doc.lines; n++) { const l = doc.line(n), at = l.text.indexOf("$x$"); if (l.text === "![[picture.png]]") b.add(l.from, l.to, PICTURE); else if (at >= 0) b.add(l.from + at, l.from + at + 3, FORMULA); } return b.finish(); };
const pictures = StateField.define<DecorationSet>({ create: (s) => picturesOf(s.doc), update: (v, tr) => (tr.docChanged ? picturesOf(tr.state.doc) : v), provide: (f) => EditorView.decorations.from(f) });
const folded = ([from, to]: [number, number]) => StateField.define<DecorationSet>({ create: (s) => Decoration.set(Decoration.replace({}).range(s.doc.line(from).to, s.doc.line(to).to)), update: (on, tr) => on.map(tr.changes), provide: (f) => EditorView.decorations.from(f) });

function pane(text: string, o: Opens, at: number | null): EditorView {
	const leaf = document.body.appendChild(document.createElement("div")), content = leaf.appendChild(document.createElement("div")), el = content.appendChild(document.createElement("div")), font = o.font ?? 10;
	leaf.className = "workspace-leaf-content"; leaf.setAttribute("data-type", "markdown"); content.className = "view-content"; el.className = "markdown-source-view mod-cm6 is-live-preview";
	el.style.cssText = `position:absolute;top:20px;left:${first ? 940 : 20}px;width:${o.width ?? 900}px;height:800px;overflow:hidden`;
	if (o.behind) leaf.style.display = "none";
	const app = { commands: { executeCommandById: () => false }, vault: { getConfig: (k: string) => (k === "readableLineLength" ? false : undefined) } };
	const extensions: Extension[] = [history(), EditorView.lineWrapping, editorInfoField.init(() => ({ app, file: note.file, editor: {} }) as any), inkOverlayExtension() as any, looks, pictures, ...(o.fold ? [folded(o.fold)] : []),
		EditorView.theme({ "&": { width: "100%", height: "800px" }, ".cm-scroller": { overflowY: "auto", overflowX: "hidden" }, ".cm-content": { fontSize: `${font}px`, lineHeight: `${font * 1.5}px` } })];
	const state = EditorState.create({ doc: text, extensions }), v = new EditorView({ parent: el, state, ...(at === null ? {} : { scrollTo: EditorView.scrollIntoView(state.doc.line(at).from, { y: "start" }) }) });
	const sizer = document.createElement("div"), container = document.createElement("div");
	sizer.className = "cm-sizer"; container.className = "cm-contentContainer";
	v.contentDOM.parentElement!.insertBefore(sizer, v.contentDOM); sizer.appendChild(container); container.appendChild(v.contentDOM);
	v.requestMeasure();
	return v;
}

const O = (v = view): any => [...instances].find((o: any) => o.view === v), scale = (v = view): number => (O(v).cssScale || 1) * (O(v).fontZoom || 1);
const zero = (v = view) => v.contentDOM.getBoundingClientRect().top + parseFloat(getComputedStyle(v.contentDOM).paddingTop) * (O(v).cssScale || 1);
const stroke = (id: string): any => inlineInk.strokes(note.file.path).find((s) => s.id === id);
const shown = (id: string, v = view) => { const s = stroke(id), k = scale(v), { x, y, width, height } = s.bbox; return { y: zero(v) + (y + height / 2 + O(v).lineAnchorDy(s)) * k, right: v.contentDOM.getBoundingClientRect().left + (x + width) * k }; };
const rows = () => (Array.from(view.contentDOM.children) as HTMLElement[]).filter((b) => b.classList.contains("cm-line")), numberOf = (el: HTMLElement) => view.state.doc.lineAt(view.posAtDOM(el)).number;
const box = () => view.scrollDOM.getBoundingClientRect(), inPane = () => rows().filter((el) => { const r = el.getBoundingClientRect(), p = box(); return r.bottom > p.top && r.top < p.bottom; });
const under = (y: number): Stands => { const el = rows().find((b) => { const r = b.getBoundingClientRect(); return r.top <= y && y < r.bottom; }); return { row: el ? numberOf(el) : null, down: el ? r2(y - el.getBoundingClientRect().top) : 0 }; };
const hand = () => view.scrollDOM.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: 1 }));
const old = () => inlineInk.strokes(note.file.path).filter((s) => s.id.startsWith("old-")).map((s) => s.id);
function watch(atPaint = false) {
	let row = 0, top = 0;
	const begins = () => { row = numberOf(inPane()[0]!); top = inPane()[0]!.getBoundingClientRect().top; }, channel = new MessageChannel(), probe = atPaint ? document.body.appendChild(document.createElement("div")) : null;
	if (!probe) begins();
	const there = () => (Array.from(view.contentDOM.querySelectorAll(".image-embed")) as HTMLElement[]).filter((el) => { const r = el.getBoundingClientRect(), p = box(); return r.height > 100 && r.bottom > p.top && r.top < p.bottom; }).length;
	let on = true, moved = 0, seen = 0, empty = 0, most = 0, off = 0, wide = 1, since = 0, before: Look | null = null;
	const offs: Look[] = [], look = () => { if (!on) return; const el = rows().find((b) => numberOf(b) === row), now = there(), lower = el ? el.getBoundingClientRect().top - top : 1e6; seen++; moved = Math.max(moved, Math.abs(lower)); most = Math.max(most, now); if (now < most) empty++; if (probe) keeps(lower); };
	const keeps = (lower: number) => {
		const is: Look = { ms: Math.round(performance.now() - since), lower: r2(lower), scroll: r2(view.scrollDOM.scrollTop), due: (view as any).measureScheduled > -1, high: Array.from(view.contentDOM.querySelectorAll(".image-embed"), (el) => r2(el.getBoundingClientRect().height)) }, away = Math.abs(lower) > 0.5, was = before !== null && Math.abs(before.lower) > 0.5;
		if (away) off++;
		if ((away || was) && offs.length < 12) offs.push(...(away && !was && before ? [before] : []), is);
		before = is;
	};
	channel.port1.onmessage = look;
	if (probe) { probe.style.cssText = "position:fixed;left:0;top:0;width:1px;height:1px;visibility:hidden;pointer-events:none"; new ResizeObserver(() => { if (on && seen === 0) { begins(); since = performance.now(); } look(); }).observe(probe); }
	const next = () => { if (!on) return; if (probe) probe.style.width = `${(wide = 3 - wide)}px`; else channel.port2.postMessage(0); requestAnimationFrame(next); };
	requestAnimationFrame(next);
	return () => { on = false; probe?.remove(); return { row, moved: r2(moved), pictures: seen, empty, ...(probe ? { off, offs } : {}) }; };
}
async function draws(x: number, y: number, dx: number, dy: number): Promise<void> {
	const send = (type: string, i: number, buttons: number) => { const at = { x: x + dx * i / 8, y: y + dy * i / 8 }; (document.elementFromPoint(at.x, at.y) ?? view.contentDOM).dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, composed: true, pointerType: "pen", pointerId: 77, isPrimary: true, clientX: at.x, clientY: at.y, buttons, pressure: buttons ? 0.5 : 0 })); };
	send("pointermove", 0, 0); await frame();
	send("pointerdown", 0, 1);
	for (let i = 1; i <= 8; i++) { await frame(); send("pointermove", i, 1); }
	send("pointerup", 8, 0);
	await frames(2);
}
async function pen(x: number, y: number): Promise<string> {
	const had = new Set(inlineInk.strokes(note.file.path).map((s) => s.id));
	await draws(x, y, 40, 0);
	return inlineInk.strokes(note.file.path).find((s) => !had.has(s.id))?.id ?? "";
}

const ra = (window as any).ra = {
	async open(text: string, disk: Disk, o: Opens): Promise<Opened> {
		for (const [k, v] of Object.entries(disk)) adapter.externalWrite(k, v);
		const write = adapter.write.bind(adapter);
		adapter.write = async (k: string, d: string) => { writes++; return write(k, d); };
		setPenInk(true); setScrollExpansionEnabled(o.canvas); setInlineTool("pen"); pickStripColor("Red", "#ff0000"); setInkSizeMult("pen", 1);
		inlineInk.attachHost({ readPageId: () => ID, claimId: async () => ({ pageId: ID }), loadSidecar: (id: string) => store.load(id), scheduleSidecar: (id: string, page: any) => store.schedule(id, page), scheduleSidecarNow: (id: string, page: any) => store.saveNow(id, page),
			hasQueuedWrite: (id: string) => store.hasQueuedWrite(id), sidecarStamp: (id: string) => store.knownHash.get(id), noteText: async () => text, notify: () => {} } as any);
		dressed = o.lookAfter === undefined; late = o.late ?? 0; anew = o.anew ?? 0; come = !late;
		if (o.second) { view = pane(text, { ...o, behind: false }, null); await rest(1000); first = view; }
		view = pane(text, o, o.how === "left" && !o.behind ? o.line : null);
		const v = view, at = v.state.doc.line(o.line), goes = () => v.dispatch({ selection: { anchor: at.to }, effects: EditorView.scrollIntoView(at.from, { y: "center" }) });
		if (o.lookAfter !== undefined) setTimeout(() => { dressed = true; v.dispatch({ effects: dress.of(null) }); }, o.lookAfter);
		if (o.behind) { await rest(1000); (v.dom.closest(".workspace-leaf-content") as HTMLElement).style.display = ""; v.requestMeasure(); v.dispatch({ effects: EditorView.scrollIntoView(at.from, { y: "start" }) }); }
		if (o.how === "link") { await frames(2); goes(); }
		if (o.how === "jump" || o.how === "bar") await rest(1500);
		if (o.how === "jump") goes();
		if (o.how === "bar") { hand(); v.scrollDOM.scrollTop = v.lineBlockAt(at.from).top; }
		const want = Object.values(disk).reduce((n, page) => n + (JSON.parse(page).strokes?.length ?? 0), 0);
		for (let i = 0; i < 300 && !(O() && inlineInk.strokes(note.file.path).length >= want); i++) await frame();
		await o.before?.();
		await frames((o.how === "left" && !o.behind ? 2 : 10) - (o.last ? 1 : 0));
		if (o.last) { await new Promise<void>((ok) => { const after = new MessageChannel(); after.port1.onmessage = () => ok(); after.port2.postMessage(0); }); const begins = frame(); o.last(); await begins; }
		const seen = watch(o.atPaint), had = writes, since = performance.now(), once: Once[] = [];
		if (o.pen !== undefined) {
			await rest(o.pen);
			for (const where of ["beside", "alone"] as const) {
				const beside: string = where === "beside" ? ra.nearest() : "", ms = Math.round(performance.now() - since), made: { id: string } & Stands = await ra.mark(where, beside), top = numberOf(inPane()[0]!);
				once.push({ where, ...made, ms, beside, lower: beside ? ra.apart(beside, [made.id])[0]! : 0, held: old().filter((id) => (stroke(id).lineAnchor?.line ?? Infinity) < top).length });
			}
		}
		await rest(o.rest ?? 2000);
		const { doc } = v.state, p = inPane();
		return { strokes: inlineInk.strokes(note.file.path).length, canvas: !!O()?.canvasMode, drawn: [doc.lineAt(v.viewport.from).number, doc.lineAt(v.viewport.to).number], pane: [numberOf(p[0]!), numberOf(p.at(-1)!)], ...seen(), writes: writes - had, once };
	},
	rest,
	async make(lines: number[]): Promise<Disk> {
		const s = view.scrollDOM, { doc } = view.state, high: number[] = Array(doc.lines).fill(NaN), top = (n: number) => (n > doc.lines ? view.lineBlockAt(doc.length).bottom : view.lineBlockAt(doc.line(n).from).top), k = scale();
		for (let at = 0; at <= top(doc.lines + 1); at += 300) {
			s.scrollTop = at; await frames(4);
			for (let n = doc.lineAt(view.viewport.from).number; n <= doc.lineAt(view.viewport.to).number; n++) high[n - 1] = top(n + 1) - top(n);
		}
		if (high.some(Number.isNaN)) throw new Error(`line ${high.findIndex(Number.isNaN) + 1} was not drawn`);
		const page = parsePage(JSON.stringify({ schemaVersion: 1, pageId: ID, surface: "inline", strokes: [], textBoxes: [], images: [], attachments: [] }), ID).data;
		for (const n of lines) {
			const y = (high.slice(0, n - 1).reduce((a, h) => a + h, 0) + high[n - 1]! / 2) / k, points = Array.from({ length: 11 }, (_, i) => ({ x: 240 + i * 6, y, pressure: 0.5, t: i * 8 }));
			page.strokes.push({ id: `old-${n}`, tool: "pen", color: "#de6b12", width: 2, createdAt: 1, points, bbox: computeBBox(points, 2) } as any);
		}
		view.destroy(); await frames(4);
		await store.saveNow(ID, page as any);
		return Object.fromEntries(adapter.files);
	},
	nearest(): string {
		const p = box(), mid = (p.top + p.bottom) / 2, far = (id: string) => Math.abs(shown(id).y - mid), [id] = old().sort((a, b) => far(a) - far(b));
		return id && far(id) < p.height / 2 - 40 ? id : "";
	},
	async mark(where: "across" | "beside" | "alone", id: string): Promise<{ id: string } & Stands> {
		const p = box(), mid = (p.top + p.bottom) / 2, ink = inlineInk.strokes(note.file.path).map((s) => shown(s.id).y), old = where === "alone" ? null : shown(id);
		const middles = inPane().filter((el) => !el.classList.contains("tall-heading")).map((el) => { const r = el.getBoundingClientRect(); return (r.top + r.bottom) / 2; }).filter((y) => Math.abs(y - mid) < p.height / 2 - 60 && ink.every((i) => Math.abs(i - y) > 37)).sort((a, b) => Math.abs(a - mid) - Math.abs(b - mid));
		const y = old ? old.y : middles[0] ?? mid, x = old ? old.right + (where === "across" ? -10 : 60) : p.left + 420, made = await pen(x, y);
		return { id: made, ...(made ? under(shown(made).y) : { row: null, down: 0 }) };
	},
	apart(id: string, others: string[], other = false): number[] { const v = other ? first! : view; return others.map((o) => (stroke(o) ? r2(shown(o, v).y - shown(id, v).y) : 1e6)); },
	async stands(ids: string[]): Promise<Stands[]> {
		const out: Stands[] = [];
		for (const id of ids) {
			const p = box(), mid = (p.top + p.bottom) / 2;
			for (let i = 0; i < 8 && stroke(id) && Math.abs(shown(id).y - mid) > p.height / 2 - 80; i++) { hand(); view.scrollDOM.scrollTop += shown(id).y - mid; await frames(6); }
			out.push(stroke(id) ? under(shown(id).y) : { row: null, down: 0 });
		}
		return out;
	},
	async through(step: number, to?: number) {
		const s = view.scrollDOM;
		s.scrollTop = 0; await frames(4);
		for (let i = 1; i < 400; i++) {
			const by = to === undefined ? step : view.documentTop + view.lineBlockAt(view.state.doc.line(to).from).top - box().top, had = s.scrollTop;
			hand(); s.scrollTop += Math.min(step, by);
			if (Math.abs(s.scrollTop - had) < 0.5) break;
			await frames(i % 10 ? 4 : 30);
		}
		await rest(1200);
	},
	async down(to: number, at: number): Promise<{ rests: number[]; steps: number; said: string }> {
		const w = window as any, own = w.setTimeout, s = view.scrollDOM, rests: number[] = [];
		let timers: number[] = [];
		w.setTimeout = (f: (...a: unknown[]) => void, ms?: number, ...a: unknown[]) => own(() => { const from = performance.now(); f(...a); timers.push(performance.now() - from); }, ms);
		for (let i = 1; i <= 8; i++) {
			const line = view.state.doc.line(Math.round(to * i / 8)).from;
			for (let k = 0; k < 2000; k++) { const by = view.documentTop + view.lineBlockAt(line).top - box().top; if (by < 1) break; hand(); s.scrollTop += Math.min(700, by); await frames(2); }
			timers = []; await rest(1200); rests.push(r2(Math.max(0, ...timers)));
		}
		const { steps, said } = w.cost;
		Object.assign(w.cost, { ink: 0, done: 0, steps: [], long: [], said: "" });
		hand(); s.scrollTop = view.lineBlockAt(view.state.doc.line(at).from).top;
		return { rests, steps: steps.length, said };
	},
	lines(): Record<string, number | null> { return Object.fromEntries(old().map((id) => [id, stroke(id).lineAnchor?.line ?? null])); },
	kept(): Record<string, Kept> {
		const text = [...adapter.files].find(([k]) => k.endsWith(`/${ID}.json`))?.[1] ?? '{"strokes":[]}';
		return Object.fromEntries((JSON.parse(text).strokes as any[]).map(({ lineAnchor, pts, ptsd, points, ...s }) => [s.id, { points: JSON.stringify([pts, ptsd, points]), rest: JSON.stringify(s), line: lineAnchor ?? null }]));
	},
	disk(): Disk { return Object.fromEntries(adapter.files); },
	async undo() { view.focus(); const did = undo(view); await frames(10); return did; },
	async redo() { view.focus(); const did = redo(view); await frames(10); return did; },
	async carry(ids: string[], dy: number) {
		O().selection.selectExactly(ids); setInlineLassoMode(true); await frames(4);
		const { y, right } = shown(ids[0]!);
		await draws(right - 20, y, 0, dy); await frames(6);
		setInlineLassoMode(false); O().selection.selectExactly([]); await frames(4);
	},
	async erase(id: string) {
		const had = inlineInk.strokes(note.file.path).map((s) => s.id), { y, right } = shown(id);
		setEraserWholeStrokes(true); setInlineEraserMode(true); await frames(4);
		await draws(right - 4, y - 6, 0, 12); await frames(6);
		setInlineEraserMode(false); setInlineTool("pen"); await frames(4);
		return had.filter((q) => !stroke(q));
	},
};
