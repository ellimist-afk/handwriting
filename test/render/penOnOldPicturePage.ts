import { RangeSetBuilder, StateEffect, StateField } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import "./penInZoomPage";
import { inlineInk, overlayForPath, setInkSizeMult } from "../../src/inline/InkOverlay";
import { contentOrigin } from "../../src/inline/ContentOrigin";

const PATH = "notes/zoom-centre.md";
const O = (): any => overlayForPath(PATH), V = (): EditorView => O().view;
let HEADING = Decoration.line({});
const drawn = new Set<number>();
function dress(v: EditorView): DecorationSet {
	const b = new RangeSetBuilder<Decoration>();
	let last = -1;
	for (const { from, to } of v.visibleRanges) for (let p = from; p <= to;) { const l = v.state.doc.lineAt(p); if (l.from > last && l.text.startsWith("# ")) { b.add(l.from, l.from, HEADING); drawn.add(l.number); } last = l.from; p = l.to + 1; }
	return b.finish();
}
const dresser = ViewPlugin.fromClass(class {
	decorations: DecorationSet;
	constructor(v: EditorView) { this.decorations = dress(v); }
	update(u: ViewUpdate) { if (u.docChanged || u.viewportChanged) this.decorations = dress(u.view); }
}, { decorations: p => p.decorations });

class Over extends WidgetType { override get estimatedHeight(): number { return 100; } toDOM() { const el = document.createElement("div"); el.style.height = "48px"; return el; } }
const setOver = StateEffect.define<{ line: number; hidden: boolean }>(), overLine = StateField.define<DecorationSet>({
	create: () => Decoration.none,
	update: (was, tr) => tr.effects.reduce((now, e) => {
		if (!e.is(setOver)) return now;
		const { from, to } = tr.state.doc.line(e.value.line), block = Decoration.widget({ widget: new Over(), block: true, side: -1 }).range(from);
		return Decoration.set(e.value.hidden ? [block, Decoration.replace({ block: true }).range(from, to)] : [block], true);
	}, was),
	provide: f => EditorView.decorations.from(f),
});

const r1 = (v: number) => Math.round(v * 10) / 10, frame = () => new Promise<void>(r => requestAnimationFrame(() => r()));
const lines = () => (Array.from(V().contentDOM.children) as HTMLElement[]).filter(el => el.classList.contains("cm-line")), numberOf = (el: HTMLElement) => V().state.doc.lineAt(V().posAtDOM(el)).number;
type Row = { n: number; left: number; top: number; bottom: number };
const rows = (): Row[] => [...lines().map((el): [HTMLElement, number] => [el, numberOf(el)]), ...Array.from(V().contentDOM.querySelectorAll<HTMLElement>(".cm-table-widget tr")).map((el, i): [HTMLElement, number] => [el, -i - 1])]
	.map(([el, n]) => { const { left, top, bottom } = el.getBoundingClientRect(); return { n, left, top, bottom }; });
const strokes = () => inlineInk.strokes(PATH) as any[], olds = () => strokes().filter(s => known.has(s.id));
let known = new Set<string>();
const inkOff = (of: number[]) => of.map(n => {
	const r = lines().find(l => numberOf(l) === n)?.getBoundingClientRect(), k = O().cssScale * (O().fontZoom || 1), x = contentOrigin(V().contentDOM).left! + olds()[0].points[0].x * k;
	const ink = r && (window as any).zc.inkNear({ l: x - 10 * k, r: x + 90 * k, t: r.top, b: r.bottom }, 1);
	return r && ink ? r1(((ink.t + ink.b) / 2 - (r.top + r.bottom) / 2) / k) : null;
});

let picture: Row[] = [], pictured = 0, began = 0, lift = Infinity, first: { inked: number[]; off: (number | null)[] } | null = null;
export type Went = { pans: [ms: number, x: number, y: number][]; strayed: number };
const pans: Went["pans"] = [];
let up = 0, from = 0, strayed = 0;
function keepPan() {
	const { x, y } = O().viewportPan, was = pans.at(-1), left = picture[0]?.left ?? NaN;
	if (!was) from = left;
	if (!was || was[1] !== x || was[2] !== y) pans.push([performance.now(), x, y]);
	if (pans.length === 1) strayed = Math.max(strayed, Math.abs(left - from));
}
const painted = new MessageChannel();
painted.port1.onmessage = e => {
	if (!O() || (lift < Infinity && (e.data as number) <= lift)) return;
	picture = rows();
	pictured = e.data as number;
	if (aimed) keepPan();
	if (aimed && aimed.line !== null) { const r = picture.find(r => r.n === aimed!.line); places.push(r ? r1(r.top + aimed.share * (r.bottom - r.top) - aimed.y) : null); }
	if (aimed && !first) { const pane = V().scrollDOM.getBoundingClientRect(), inked = olds().map(s => Number(s.id.slice(4))).filter(n => picture.some(r => r.n === n && r.top > pane.top + 20 && r.bottom < pane.bottom - 20)); first = { inked, off: inkOff(inked) }; }
};
const pump = () => { began++; requestAnimationFrame(pump); painted.port2.postMessage(began); };
requestAnimationFrame(pump);
window.addEventListener("pointerup", e => { if (e.pointerType === "touch") lift = Math.min(lift, began); }, { capture: true });

export type Aimed = { focused: boolean; line: number | null; share: number; laid: number | null; left: number; slid: number; out: number; frames: number | null; noted: number | null; k: number; x: number; y: number; taken: boolean; scrolled: number; panned: number; later: number; took: number; foot: number };
export type Written = { bent: number; made: number; line: number | null; inLine: number | null; across: number | null; onScreen: number; foot: number };
export type Coming = { x: number; y: number; after: number | null; long: number; palm?: number; alone?: boolean; type?: string; redraws?: number; finger?: "writes" | "drags" };
let aimed: Aimed | null = null;
const places: (number | null)[] = [];
export type Seen = { first: number | null; moved: number; frames: number };
const send = (type: string, x: number, y: number, more: PointerEventInit) => (document.elementFromPoint(x, y) ?? V().contentDOM).dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, composed: true, isPrimary: true, clientX: x, clientY: y, ...more }));
let finger = false;
const pen = (type: string, x: number, y: number, buttons: number) => send(type, x, y, { ...(finger ? { pointerType: "touch", pointerId: 960, width: 8, height: 8 } : { pointerType: "pen", pointerId: 900 }), buttons, pressure: buttons ? 0.5 : 0 });
const palm = (type: string, x: number, y: number) => send(type, x, y, { pointerType: "touch", pointerId: 950, buttons: type === "pointerup" ? 0 : 1, width: 70, height: 70 });

function middleAt(y: number) {
	const pane = V().scrollDOM.getBoundingClientRect(), all = picture.filter(r => r.top > pane.top && r.bottom < pane.bottom).map(r => (r.top + r.bottom) / 2);
	return all.reduce((best, m) => (Math.abs(m - y) < Math.abs(best - y) ? m : best));
}
const foot = (all: Row[]) => Math.max(...all.map(r => r.bottom));
async function comes(c: Coming) {
	const o = O(), s = V().scrollDOM, under = (all: Row[]) => all.find(r => r.top <= c.y && r.bottom > c.y), r = under(picture), now = rows(), laid = under(now)?.n ?? null, left = picture[0]?.left ?? 0, slid = r1((now[0]?.left ?? 0) - left), frames = lift === Infinity ? null : began - lift, noted = lift === Infinity ? null : pictured - lift;
	const top = s.scrollTop, pan = o.viewportPan.y, focused = V().hasFocus;
	finger = !!c.finger;
	if (finger) o.router.cb.fingerInk = () => true;
	if (c.palm !== undefined) palm("pointerdown", c.x - 200, c.y + 60);
	const edge = performance.now();
	while (performance.now() - edge < (c.palm ?? 0));
	const from = performance.now();
	if (!c.alone) pen("pointerdown", c.x, c.y, 1);
	const at = s.scrollTop;
	aimed = { focused, line: r?.n ?? null, share: r ? (c.y - r.top) / (r.bottom - r.top) : 0, laid, left, slid, out: r1(V().contentDOM.getBoundingClientRect().right - s.getBoundingClientRect().left), frames, noted, k: o.cssScale * (o.fontZoom || 1), x: c.x, y: c.y, taken: !!o.frame.locked && !!o.router.isStroking, scrolled: r1(at - top), panned: r1(o.viewportPan.y - pan), later: 0, took: r1(performance.now() - from), foot: r1(c.y - foot(picture)) };
	if (!c.alone) {
		for (let i = 1; i <= (c.long || 8); i++) { if (c.long) await frame(); pen("pointermove", c.x + i * 3, c.y, 1); }
		pen("pointerup", c.x + (c.long || 8) * 3, c.y, 0);
	}
	if (c.palm !== undefined) palm("pointerup", c.x - 200, c.y + 60);
	up = performance.now();
	for (let i = 0; i < 3; i++) await frame();
	aimed.later = r1(s.scrollTop - at);
}

(window as any).po = {
	async dress(high: number) { HEADING = Decoration.line({ attributes: { style: `font-weight:700;line-height:${high}px;border-top:1px solid #ccc;border-bottom:1px solid #ccc` } }); setInkSizeMult("pen", 1); V().dispatch({ effects: StateEffect.appendConfig.of(dresser) }); await (window as any).zc.quiet(); },
	high() {
		const k = O().cssScale, pane = V().scrollDOM.getBoundingClientRect(), shown = lines().filter(el => { const r = el.getBoundingClientRect(); return r.top > pane.top && r.bottom < pane.bottom; });
		const of = (n: number) => r1(shown.find(el => numberOf(el) % 4 === n)!.getBoundingClientRect().height / k);
		return { heading: of(1), plain: of(0), bare: shown.filter(el => numberOf(el) % 4 && el.style.fontWeight !== "700").length };
	},
	async over(n: number) { V().dispatch({ effects: StateEffect.appendConfig.of(overLine) }); V().dispatch({ effects: setOver.of({ line: n, hidden: false }) }); await (window as any).zc.quiet(); },
	async aside(px: number) { V().scrollDOM.scrollLeft = px; await (window as any).zc.quiet(); },
	finger(does: "writes" | "drags") { const o = O(); if (does === "writes") o.router.cb.fingerInk = () => true; else o.selection.selectExactly(olds().map(s => s.id)); return o.selection.size; },
	watch() { known = new Set(strokes().map(s => s.id)); },
	drawnAbove(n: number) { return Array.from(drawn).filter(l => l < n).length; },
	middleOf(n: number) { const r = picture.find(r => r.n === n)!; return (r.top + r.bottom) / 2; },
	underLast(px: number) { return foot(picture) + px; },
	middleAt, comes,
	async afterLift(c: Coming) {
		await new Promise<void>(done => {
			const last = (e: TouchEvent) => {
				if (e.touches.length) return;
				window.removeEventListener("touchend", last, { capture: true });
				if (c.after === null) { void frame().then(async () => { while (pictured <= lift || pictured < began) await new Promise(r => setTimeout(r)); }).then(() => comes({ ...c, y: middleAt(c.y) })).then(done); return; }
				const from = performance.now();
				while (performance.now() - from < c.after);
				if (c.type !== undefined) V().dispatch({ changes: { from: V().state.doc.line(1).to, insert: c.type } });
				if (c.redraws !== undefined) for (const hidden of [true, false]) V().dispatch({ effects: setOver.of({ line: c.redraws, hidden }) });
				void comes(c).then(done);
				while (performance.now() - from < 450);
			};
			window.addEventListener("touchend", last, { capture: true });
		});
	},
	aimed() { return aimed; },
	async went(ms: number): Promise<Went> { const t = performance.now(); while (pans.length < 2 && performance.now() - t < ms) await frame(); return { pans: pans.map(([t, x, y]) => [Math.round(t - up), x, y]), strayed: r1(strayed) }; },
	left() { return r1(rows()[0]!.left); },
	seen(): Seen { const first = places[0] ?? null; return { first, moved: r1(Math.max(0, ...places.map(p => (p === null || first === null ? 1e6 : Math.abs(p - first))))), frames: places.length }; },
	stands() { const s = V().scrollDOM, pan = O().viewportPan; return [s.scrollLeft, s.scrollTop, pan.x, pan.y]; },
	old() { return { lines: olds().map(s => s.lineAnchor?.line ?? null), first, now: first && inkOff(first.inked), starts: olds().map(s => [s.points[0].x, s.points[0].y]), file: JSON.stringify(olds()) }; },
	written(): Written {
		const o = O(), v = V(), all = strokes().filter(s => !known.has(s.id)), s = all[0], r = rows().find(r => r.n === aimed!.line);
		if (!s) return { bent: 0, made: all.length, line: null, inLine: null, across: null, onScreen: 1e6, foot: 1e6 };
		const y = v.contentDOM.getBoundingClientRect().top + parseFloat(getComputedStyle(v.contentDOM).paddingTop) * o.cssScale + (s.points[0].y + o.lineAnchorDy(s)) * o.cssScale * (o.fontZoom || 1);
		const k = o.cssScale * (o.fontZoom || 1), x = contentOrigin(v.contentDOM).left! + s.points[0].x * k;
		return { bent: r1(Math.max(...s.points.map((p: any) => Math.abs(p.y - s.points[0].y))) * k), made: all.length, line: s.lineAnchor?.line ?? null, across: r ? r1((x - r.left) / k - (aimed!.x - aimed!.left) / aimed!.k) : null, inLine: r ? r1(y - r.top - aimed!.share * (r.bottom - r.top)) : null, onScreen: r1(y - aimed!.y), foot: r1(y - foot(rows())) };
	},
};
