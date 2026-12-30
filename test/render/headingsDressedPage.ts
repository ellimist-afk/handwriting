import { RangeSetBuilder, StateEffect } from "@codemirror/state";
import { Decoration, ViewPlugin, type DecorationSet, type EditorView, type ViewUpdate } from "@codemirror/view";
import "./zoomLiftPage";
import { inlineInk, overlayForPath } from "../../src/inline/InkOverlay";
import { settleAnchorLines } from "../../src/inline/InkOverlayPinch";
import { computeBBox, type InkStroke } from "../../src/ink/Stroke";

const PATH = "notes/zoom-centre.md";
const O = (): any => overlayForPath(PATH), V = (): EditorView => O().view, zl = (): any => (window as any).zl, zc = (): any => (window as any).zc;
const LOOK = Decoration.line({ attributes: { style: "font-size:1.9em;font-weight:700;line-height:1.3" } });
const heading = (text: string | null) => !!text?.startsWith("# ");
const ranges = (v: EditorView) => JSON.stringify(v.visibleRanges);
let told = "";
function dress(v: EditorView): DecorationSet {
	const b = new RangeSetBuilder<Decoration>();
	told = ranges(v);
	let last = -1;
	for (const { from, to } of v.visibleRanges) for (let p = from; p <= to;) {
		const l = v.state.doc.lineAt(p);
		if (l.from > last && heading(l.text)) b.add(l.from, l.from, LOOK);
		last = l.from; p = l.to + 1;
	}
	return b.finish();
}
const dresser = ViewPlugin.fromClass(class {
	decorations: DecorationSet;
	constructor(v: EditorView) { this.decorations = dress(v); }
	update(u: ViewUpdate) { if (u.docChanged || u.viewportChanged) this.decorations = dress(u.view); }
}, { decorations: p => p.decorations });

export type Frame = { t: number; k: number; y: number | null; scroll: number; white: number; heads: number; bare: string[]; drawn: number; drawnBare: number };
export type End = { outcome: string; why: string; from: number; to: number; held: boolean; untold: boolean; behind: boolean; white: number; scroll: number; asked: number; look: number };
export type Seen = { frames: Frame[]; ends: End[]; asked: number; press: number; rest: Frame };
export type Height = { line: number; height: number; mark: number; drawn: boolean };
export type Gone = { line: number | null; ms: number; off: number | null };
const frames: Frame[] = [], ends: End[] = [];
let watching = false, asked = 0, began = 0, press = 0;
let unheld = false, first: "" | "drawn" | "drawn and measured" = "";
const lineOf = (el: Element) => el.classList.contains("cm-line");
function now(): Frame {
	const pane = V().scrollDOM.getBoundingClientRect(), all = (Array.from(V().contentDOM.children) as HTMLElement[]).filter(el => lineOf(el) && heading(el.textContent));
	const heads = all.filter(el => { const r = el.getBoundingClientRect(); return r.bottom > pane.top && r.top < pane.bottom; }), bare = (el: HTMLElement) => el.style.fontWeight !== "700";
	return { t: performance.now() - began, k: O().pinchScaleNow, y: zl().at().y, scroll: V().scrollDOM.scrollTop, white: zl().page().white, heads: heads.length, bare: heads.filter(bare).map(el => el.textContent!), drawn: all.length, drawnBare: all.filter(bare).length };
}
const painted = new MessageChannel();
painted.port1.onmessage = () => { if (watching) frames.push(now()); };
const frame = () => new Promise<void>(r => requestAnimationFrame(() => r()));
const pump = () => { requestAnimationFrame(pump); if (watching) painted.port2.postMessage(0); };
requestAnimationFrame(pump);
function watched() {
	const o = O(), v = V() as any, retire = o.retirePanSettle, update = v.update;
	if (o.hdWatched) return;
	o.hdWatched = true;
	o.retirePanSettle = function (why: string) {
		const h = this.panAnchorHold;
		if (!h || !watching) return retire.call(this, why);
		if (unheld) settleAnchorLines.delete(h);
		let from = 0;
		const page: Partial<End> = { why, from: h.fromScale, to: h.toScale, held: settleAnchorLines.has(h) };
		queueMicrotask(() => {
			const at = zl().page();
			ends.push(Object.assign(page, { outcome: h.outcome, untold: ranges(V()) !== told, behind: at.behind, white: at.white, scroll: V().scrollDOM.scrollTop, asked, look: 0 }) as End);
			if (first) V().dispatch({});
			if (first === "drawn and measured") { V().requestMeasure(); V().elementAtHeight(0); }
			from = performance.now();
		});
		const r = retire.call(this, why);
		queueMicrotask(() => { page.look = performance.now() - from; });
		return r;
	};
	v.update = function (...a: unknown[]) { if (watching) asked += (a[0] as unknown[]).length; return update.apply(this, a); };
}

(window as any).hd = {
	async dress() {
		V().dispatch({ effects: StateEffect.appendConfig.of(dresser) });
		await zc().quiet();
	},
	async cursor(n: number) {
		V().dispatch({ selection: { anchor: V().state.doc.line(n).from } });
		await zc().quiet();
	},
	async readTo(to: number) {
		const s = V().scrollDOM;
		for (let at = 0; at < to; at += 400) { s.scrollTop = at; await frame(); await frame(); }
		await zc().quiet();
	},
	async press(k: number, next: { unheld?: boolean; first?: typeof first; hurry?: boolean } = {}) {
		watched();
		frames.length = ends.length = 0; asked = 0; watching = true; unheld = !!next.unheld; first = next.first ?? "";
		began = performance.now();
		if (!O().zoomNoteBy(k / O().pinchScaleNow)) throw new Error("zoom refused " + k);
		press = performance.now() - began;
		if (next.hurry) for (let i = 0; i < 4; i++) await frame(); else await zc().quiet();
	},
	async pressUnder(k: number) {
		watched();
		frames.length = ends.length = 0; asked = 0; watching = true; began = performance.now();
		return await zl().zoomUnderPen(k, "eraser") as { down: boolean; behind: boolean; asked: number; scrolled: number };
	},
	seen(): Seen { watching = unheld = false; first = ""; return { frames: frames.slice(), ends: ends.slice(), asked, press, rest: now() }; },
	lose() {
		const v = V() as any, choice = v.viewState, fits = choice.viewportIsAppropriate, measure = v.measure, choose = choice.measure;
		let turn = 0, open = true;
		const spin = () => v.requestMeasure({ read: () => null, write: () => { if (open) spin(); } });
		choice.viewportIsAppropriate = function (...a: unknown[]) { return open || fits.apply(this, a); };
		v.measure = function (...a: unknown[]) { turn = 0; if (open && O().panAnchorHold) spin(); return measure.apply(this, a); };
		choice.measure = function (...a: unknown[]) { if (++turn === 7) open = false; return choose.apply(this, a); };
	},
	record(): { through: number; passed: number; heads: Height[] } {
		const a = O().lineAnchors, v = V(), d = v.state.doc, heads: Height[] = [];
		for (let n = 1; n <= d.lines; n++) { const l = d.line(n); if (heading(l.text)) heads.push({ line: n, height: a.heights[n] ?? 0, mark: a.marked[n] ?? 0, drawn: l.from >= v.viewport.from && l.from <= v.viewport.to }); }
		return { through: a.measured, passed: a.passed, heads };
	},
	old(id: string, tool: "pen" | "highlighter", x: number, y: number) {
		const points = Array.from({ length: 11 }, (_, i) => ({ x: x + i * 8, y, pressure: 0.5, t: i * 8 })), width = tool === "pen" ? 3 : 12;
		inlineInk.applyAdd(PATH, [{ id, tool, color: "#ff0000", width, createdAt: 1, points, bbox: computeBBox(points, width) } as InkStroke]);
		O().updateExtent(true); O().scheduleRepaint();
	},
	line(id: string) {
		const a = inlineInk.strokes(PATH).find(s => s.id === id)?.lineAnchor;
		return a ? { line: a.line, top: a.top, y: a.y } : null;
	},
	async inkOff(n: number) {
		const v = V(), s = v.scrollDOM, pane = s.getBoundingClientRect(), from = v.state.doc.line(n).from;
		const el = () => (Array.from(v.contentDOM.children) as HTMLElement[]).find(b => lineOf(b) && v.posAtDOM(b) === from)?.getBoundingClientRect();
		for (let i = 0; i < 4; i++) { s.scrollTop += ((el()?.top ?? v.documentTop + v.lineBlockAt(from).top) - (pane.top + pane.bottom) / 2) / O().pinchScaleNow; await zc().quiet(); }
		const r = el();
		if (!r) return null;
		const ink = zc().inkNear({ l: r.left, r: r.right, t: r.top, b: r.bottom }, 60);
		return ink ? ((ink.t + ink.b) / 2 - (r.top + r.bottom) / 2) / O().pinchScaleNow : null;
	},
	async still(ms: number) {
		const from = performance.now(), o = O();
		while (performance.now() - from < ms || ((o.lineAnchorPassTimer > 0 || o.lineAnchorPassWaits) && performance.now() - from < ms + 20_000)) await frame();
	},
	async goneTo(id: string, n: number, ms: number): Promise<Gone> {
		const v = V(), s = v.scrollDOM, o = O(), pane = s.getBoundingClientRect(), from = v.state.doc.line(n).from, stroke = () => inlineInk.strokes(PATH).find(q => q.id === id)!;
		const row = () => (Array.from(v.contentDOM.children) as HTMLElement[]).find(b => lineOf(b) && v.posAtDOM(b) === from)?.getBoundingClientRect();
		for (let i = 0; i < 100 && (row()?.top ?? Infinity) > (pane.top + pane.bottom) / 2; i++) { s.scrollTop += 60; await frame(); await frame(); }
		const there = performance.now();
		while (!stroke().lineAnchor && performance.now() - there < ms) await frame();
		const took = Math.round(performance.now() - there), r = row(), ys = stroke().points.map(p => p.y), zero = v.contentDOM.getBoundingClientRect().top + parseFloat(getComputedStyle(v.contentDOM).paddingTop) * o.cssScale;
		const middle = (Math.min(...ys) + Math.max(...ys)) / 2 + o.lineAnchorDy(stroke());
		return { line: stroke().lineAnchor?.line ?? null, ms: took, off: r ? Math.round((middle - ((r.top + r.bottom) / 2 - zero) / (o.cssScale * (o.fontZoom || 1))) * 10) / 10 : null };
	},
	async type(n: number) {
		const v = V(), at = v.state.doc.line(n).to;
		v.focus(); v.dispatch({ changes: { from: at, insert: "x" }, selection: { anchor: at + 1 }, userEvent: "input.type" });
		await zc().quiet();
	},
};
