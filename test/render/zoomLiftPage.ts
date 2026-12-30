import { redoDepth, undoDepth } from "@codemirror/commands";
import { StateEffect, StateField, type EditorState } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, type DecorationSet } from "@codemirror/view";
import "./zoomCentrePage";
import { inlineInk, overlayForPath } from "../../src/inline/InkOverlay";

const O = (): any => overlayForPath("notes/zoom-centre.md");
let pos = -1, kind = "", ox = 0, oy = 0, ups = 0, scrollBy = 0, settles: string[] = [];
let taken = 0, takenAtEnd = 0, empty = 0;
let lateBy = 0;
let armed = 0, spinning = false;
type Next = "a wheel step" | "a page down" | "another press of plus" | "the pen down";
let next: Next | null = null, nextIn = 0, stepped = 0, stood = 0;
let writes = 0;
const frame = () => new Promise<void>(r => requestAnimationFrame(() => r()));
const about = () => { const v = O().view; return v.documentTop + v.lineBlockAt(pos).top + oy * O().pinchScaleNow; };
let under: object | null = null;
async function contact(x: number, y: number, tool: "pen" | "eraser") {
	const held = tool === "pen" ? 1 : 32, o = O(), v = o.view, s = v.scrollDOM as HTMLElement;
	const send = (type: string, dx: number, buttons: number) => (document.elementFromPoint(x + dx, y) ?? v.contentDOM as HTMLElement).dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, composed: true, pointerType: "pen", pointerId: 900, isPrimary: true, clientX: x + dx, clientY: y, buttons, pressure: buttons ? 0.5 : 0 }));
	send("pointerdown", 0, held);
	armed = 0;
	const down = o.frame.locked && o.router.isStroking, had = taken, hadEmpty = empty, top = s.scrollTop;
	let behind = true;
	for (let i = 1; i <= 6; i++) { await frame(); send("pointermove", i * 6, held); behind = behind && (window as any).zl.page().behind; }
	const is = { down, behind, asked: taken - had, scrolled: s.scrollTop - top };
	send("pointerup", 36, 0);
	await (window as any).zc.quiet();
	return { ...is, redraws: empty - hadEmpty, inAll: taken - had, strokes: inlineInk.strokes("notes/zoom-centre.md").length };
}
function step(what: Next) {
	const o = O(), v = o.view, s = v.scrollDOM as HTMLElement, was = s.scrollTop, box = s.getBoundingClientRect();
	armed = 0;
	if (what === "another press of plus") { o.zoomNoteBy(1.25); return; }
	if (what === "the pen down") { stood = about(); void contact((box.left + box.right) / 2, start!, "eraser").then(is => { under = is; }); return; }
	const e = what === "a wheel step" ? new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: 200, clientX: box.left + 300, clientY: box.top + 300 }) : new KeyboardEvent("keydown", { key: "PageDown", bubbles: true, cancelable: true });
	(what === "a wheel step" ? s : v.contentDOM as HTMLElement).dispatchEvent(e);
	if (!e.defaultPrevented) s.scrollTop += 200;
	stepped = (s.scrollTop - was) * o.pinchScaleNow; stood = about();
}
const spin = () => { spinning = true; O().view.requestMeasure({ read: () => null, write: () => { if (armed) spin(); else spinning = false; } }); };

class BoxWidget extends WidgetType {
	name: string; height: number;
	constructor(name: string, height: number) { super(); this.name = name; this.height = height; }
	eq(o: BoxWidget) { return o.name === this.name && o.height === this.height; }
	toDOM() {
		const box = document.createElement("div"), inner = box.appendChild(document.createElement("div"));
		box.className = this.name;
		inner.style.cssText = `width:600px;height:${this.height}px;background:#d8dce4`;
		return box;
	}
}
const KINDS: Record<string, [string, string]> = {
	"a table": ["| part", ".cm-table-widget"],
	"a callout": ["> [!note]", ".cm-callout"],
	"a picture": ["![[alone.png]]", ".image-embed"],
	"a handwriting block": ["![[ink.svg]]", ".ink-block-box"],
	"a handwriting block over a line": ["under a block", ".ink-block-box"],
	"the line under a handwriting block": ["under a block", ".cm-line"],
	"a paragraph far from any block": ["paragraph", ".cm-line"],
	"a heading far from any block": ["# Heading", ".cm-line"],
};

const drawn = () => Array.from((O().view.contentDOM as HTMLElement).children) as HTMLElement[];
const aimed = () => drawn().find(b => b.matches(kind) && O().view.posAtDOM(b) === pos);
window.addEventListener("pointerup", e => {
	if (e.pointerType !== "touch") return;
	ups++;
	if (ups === 1 && scrollBy) (O().view.scrollDOM as HTMLElement).scrollTop += scrollBy;
});
let live: { x: number; y: number } | null = null, first = [0, 0];
const painted = (x = ox, y = oy) => { const k = O().pinchScaleNow as number, r = aimed()?.getBoundingClientRect(); return r ? { x: r.left + x * k, y: r.top + y * k } : null; };
const watch = () => { if (pos >= 0 && O()?.pinchPreview) live = painted() ?? live; };
const NEVER = 1e6, beat = document.body.appendChild(document.createElement("div"));
beat.style.cssText = "position:fixed;left:0;top:0;width:1px;height:1px;pointer-events:none";
let start: number | null = null, away = 0;
new ResizeObserver(() => { if (pos >= 0 && start !== null) { const now = painted(); away = Math.max(away, now ? Math.abs(now.y - start) : NEVER); } }).observe(beat);
const pump = () => { requestAnimationFrame(pump); watch(); beat.style.width = beat.style.width === "1px" ? "2px" : "1px"; };
requestAnimationFrame(pump);
window.addEventListener("pointerup", watch, true);
function follow(el: HTMLElement, x: number, y: number) { const k = O().pinchScaleNow as number, r = el.getBoundingClientRect(); ox = (x - r.left) / k; oy = (y - r.top) / k; }
function hold(el: HTMLElement, x: number, y: number, foreign: number) {
	const o = O(), cb = o.router.cb, k = o.pinchScaleNow as number;
	pos = o.view.posAtDOM(el); ups = 0; scrollBy = foreign; settles = []; live = null; start = y; away = 0; writes = 0;
	follow(el, x, y); first = [ox, oy];
	if (!o.zlWatched) {
		const retire = o.retirePanSettle, pinch = cb.onPinch, repaint = o.scheduleRepaint, write = o.setViewportScroll;
		o.zlWatched = true;
		o.setViewportScroll = function (...a: unknown[]) { writes++; return write.apply(this, a); };
		o.scheduleRepaint = function (...a: unknown[]) { const h = this.panAnchorHold; if (lateBy && h?.attempts === 3) { this.view.scrollDOM.scrollTop += lateBy; lateBy = 0; } return repaint.apply(this, a); };
		o.retirePanSettle = function (why: string) { const h = this.panAnchorHold; takenAtEnd = taken; if (h && armed) spin(); if (h) settles.push(`${h.outcome} after ${h.attempts} attempts, ${why}`); const r = retire.call(this, why), what = next; if (h && what) { next = null; queueMicrotask(async () => { for (let i = 0; i < nextIn; i++) await frame(); step(what); }); } return r; };
		cb.onPinch = (phase: string, ratio: number, c: { x: number; y: number }) => { const on = phase === "start" ? aimed() : undefined; if (on) follow(on, c.x, c.y); return pinch.call(cb, phase, ratio, c); };
	}
	return { x, y, k };
}

(window as any).zl = {
	async drawBlocks() {
		const build = (s: EditorState): DecorationSet => {
			const all = [];
			for (let n = 1; n <= s.doc.lines; n++) {
				const l = s.doc.line(n);
				if (l.text === "![[alone.png]]") all.push(Decoration.replace({ widget: new BoxWidget("internal-embed media-embed image-embed is-loaded", 300), block: true }).range(l.from, l.to));
				else if (l.text === "![[ink.svg]]") all.push(Decoration.replace({ widget: new BoxWidget("ink-block-box", 220), block: true }).range(l.from, l.to));
				else if (l.text.startsWith("# ")) all.push(Decoration.line({ attributes: { style: "font-size:1.9em;font-weight:700;line-height:1.3" } }).range(l.from));
				else if (l.text.startsWith("under a block")) all.push(Decoration.widget({ widget: new BoxWidget("ink-block-box", 260), block: true, side: -1 }).range(l.from));
			}
			return Decoration.set(all);
		};
		const field = StateField.define<DecorationSet>({ create: build, update: (v, tr) => (tr.docChanged ? build(tr.state) : v), provide: f => EditorView.decorations.from(f) });
		O().view.dispatch({ effects: StateEffect.appendConfig.of([field, EditorView.updateListener.of(u => { taken += u.transactions.length; empty += u.transactions.filter(t => !t.docChanged && !t.selection && !t.effects.length).length; })]) });
		await (window as any).zc.quiet();
	},
	async aim(share: number, foreign = 0, off = 0) {
		const s = O().view.scrollDOM as HTMLElement;
		for (let i = 0; i < 3; i++) { s.scrollTop = (s.scrollHeight - s.clientHeight) * share; await (window as any).zc.quiet(); }
		const pane = s.getBoundingClientRect(), middle = (pane.top + pane.bottom) / 2;
		let best: HTMLElement | null = null, far = Infinity;
		for (const l of drawn()) {
			const r = l.getBoundingClientRect(), d = Math.abs((r.top + r.bottom) / 2 - middle);
			if (l.classList.contains("cm-line") && l.textContent && r.height > 4 && d < far) { far = d; best = l; }
		}
		if (!best) throw new Error("no line to put the fingers on");
		const r = best.getBoundingClientRect();
		kind = ".cm-line";
		return hold(best, (pane.left + pane.right) / 2 + off, Math.min((r.top + r.bottom) / 2 + off, r.bottom - 1), foreign);
	},
	again(x: number, y: number) {
		const el = drawn().filter(b => !b.classList.contains("cm-gap")).map(b => ({ b, r: b.getBoundingClientRect() })).sort((p, q) => Math.max(p.r.top - y, y - p.r.bottom, 0) - Math.max(q.r.top - y, y - q.r.bottom, 0))[0];
		if (!el) throw new Error("nothing is drawn there");
		kind = el.b.classList.contains("cm-line") ? ".cm-line" : "." + el.b.classList[0];
		return hold(el.b, x, y, 0);
	},
	async aimOn(on: string, nth: number, row: "top" | "middle" | "last") {
		const o = O(), v = o.view, s = v.scrollDOM as HTMLElement, [source, drawnAs] = KINDS[on]!;
		pos = -1; kind = drawnAs;
		for (let n = 1, seen = 0; n <= v.state.doc.lines && pos < 0; n++) { const l = v.state.doc.line(n); if (l.text.startsWith(source) && seen++ === nth) pos = l.from; }
		if (pos < 0) throw new Error(`the note has no ${on} number ${nth}`);
		const pane = s.getBoundingClientRect(), middle = (pane.top + pane.bottom) / 2, k = o.pinchScaleNow as number;
		const point = (r: DOMRect) => (row === "top" ? r.top + 8 * k : row === "last" ? r.bottom - 8 * k : (r.top + r.bottom) / 2);
		for (let i = 0; i < 6; i++) {
			const el = aimed();
			s.scrollTop += ((el ? point(el.getBoundingClientRect()) : v.documentTop + v.lineBlockAt(pos).top) - middle) / k;
			await (window as any).zc.quiet();
		}
		const el = aimed();
		if (!el) throw new Error(`${on} is not drawn`);
		return hold(el, (pane.left + pane.right) / 2, point(el.getBoundingClientRect()), 0);
	},
	at() {
		const o = O(), now = painted();
		return { x: now?.x ?? null, y: now?.y ?? null, about: about(), live, away, stepped, stood, under, writes, aimed: painted(first[0], first[1]), k: o.pinchScaleNow as number, scroll: (o.view.scrollDOM as HTMLElement).scrollTop, ups, settles: settles.slice() };
	},
	page() {
		const v = O().view, pane = v.scrollDOM.getBoundingClientRect(), top = Math.max(pane.top, v.documentTop), foot = Math.min(pane.bottom, v.documentTop + v.lineBlockAt(v.state.doc.length).bottom);
		const shows = drawn().filter(b => !b.classList.contains("cm-gap")).map(b => b.getBoundingClientRect()).reduce((sum, r) => sum + Math.max(0, Math.min(r.bottom, foot) - Math.max(r.top, top)), 0);
		const all = drawn(), behind = all.some((b, i) => b.classList.contains("cm-gap") && v.posAtDOM(b) <= v.viewport.to && (all[i + 1] ? v.posAtDOM(all[i + 1]!) - 1 : v.state.doc.length) >= v.viewport.from);
		return { white: Math.round(Math.max(0, foot - top - shows)), behind, since: taken - takenAtEnd, late: lateBy, armed: armed > 0 };
	},
	between(what: Next, frames: number) { next = what; nextIn = frames; },
	zoomUnderPen(k: number, tool: "pen" | "eraser") {
		const at = painted()!;
		O().zoomNoteBy(k / O().pinchScaleNow);
		return contact(at.x, at.y, tool);
	},
	late(px: number) { lateBy = px; },
	runOut(times: number) {
		const v = O().view, choice = v.viewState, measure = v.measure, choose = choice.measure;
		let turn = 0;
		armed = times;
		v.measure = function (...a: unknown[]) { turn = 0; return measure.apply(this, a); };
		choice.measure = function (...a: unknown[]) { if (++turn === 7 && armed && spinning) { armed--; v.scrollDOM.scrollTop += (drawn().filter(b => !b.classList.contains("cm-gap")).at(-1)!.getBoundingClientRect().bottom - v.scrollDOM.getBoundingClientRect().bottom - 5) / O().pinchScaleNow; } return choose.apply(this, a); };
	},
	restless(loops: number) {
		const v = O().view, choice = v.viewState, measure = v.measure, choose = choice.measure;
		let left = loops, on = false;
		v.measure = function (...a: unknown[]) { on = left > 0 && !!O().panAnchorHold; if (on) left--; try { return measure.apply(this, a); } finally { on = false; } };
		choice.measure = function (...a: unknown[]) { const changed = choose.apply(this, a) as number; return on ? changed | 4 : changed; };
	},
	async scrollOn(px: number, steps: number) {
		let most = 0;
		for (let i = 0; i < steps; i++) { O().view.scrollDOM.scrollTop += px; await frame(); await frame(); most = Math.max(most, this.page().white); }
		return most;
	},
	type(n: number) { const v = O().view; v.focus(); v.dispatch({ changes: { from: n, insert: "x" }, selection: { anchor: n + 1 }, userEvent: "input.type" }); if (pos >= n) pos++; },
	state() { const v = O().view; return { text: v.state.doc.toString(), selection: JSON.stringify(v.state.selection), focus: document.activeElement === v.contentDOM, undo: [undoDepth(v.state), redoDepth(v.state)] }; },
};
