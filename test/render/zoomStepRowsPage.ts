import "./zoomTextOutPage";
import { StateEffect, StateField } from "@codemirror/state";
import { Decoration, EditorView, type DecorationSet } from "@codemirror/view";
import * as Ink from "../../src/inline/InkOverlay";

export type Rows = { k: number; scaleY: number; tops: number[]; heights: number[]; from: number; to: number };
export type Middle = { k: number; line: number; under: number; blocks: Record<number, number> };
export type Reel = { frames: number; most: number; missing: number };
export type Letters = { size: number; wide: number; between: string };

const PATH = "notes/old note.md", room = (window as any).room as Record<string, (...a: any[]) => any>;
const O = (): any => Ink.overlayForPath(PATH), V = (): EditorView => O().view;
const frame = () => new Promise<void>(r => requestAnimationFrame(() => r())), frames = async (n: number) => { for (let i = 0; i < n; i++) await frame(); };
const box = (el: Element): DOMRect => el.getBoundingClientRect();
const lineEl = (n: number): HTMLElement | null => { const v = V(), at = v.state.doc.line(n).from; if (at < v.viewport.from || at > v.viewport.to) return null; const d = v.domAtPos(at).node; return (d instanceof Element ? d : d.parentElement)?.closest<HTMLElement>(".cm-line") ?? null; };
const middle = (): number => { const p = box(V().scrollDOM); return p.top + p.height / 2; };
let thrown: { k: number; scroll: number; was: number; is: number; line: number; text: string }[] = [];
let went: (number | null)[] = [];
const goBy = (): void => { const v = V(), k = O().cssScale as number; for (const el of v.contentDOM.children) if (!el.classList.contains("cm-gap")) went[v.state.doc.lineAt(v.posAtDOM(el)).number - 1] = box(el).height / k; };
let watched: { all: { k: number; live: boolean; top: number | null }[]; line: number; under: number; k0: number } | null = null;

Object.assign(room, {
	headings: async (bare = false) => {
		const deco = (doc: any): DecorationSet => Decoration.set(Array.from({ length: doc.lines }, (_, i) => doc.line(i + 1)).filter((l: any) => l.text.startsWith("# ")).flatMap((l: any) => [Decoration.line({ class: "heading" }).range(l.from), ...(bare ? [] : [Decoration.mark({ class: "cm-header" }).range(l.from, l.to)])]));
		V().dispatch({ effects: StateEffect.appendConfig.of(StateField.define<DecorationSet>({ create: s => deco(s.doc), update: v => v, provide: f => EditorView.decorations.from(f) })) });
		const v = V(), oracle = (v as any).viewState.heightOracle, real = oracle.refresh;
		oracle.refresh = function (...a: any[]) {
			const was = this.lineHeight as number, done = real.apply(this, a) as boolean;
			const short = [...v.contentDOM.querySelectorAll<HTMLElement>(".cm-line")].find(l => l.textContent!.length > 0 && l.textContent!.length <= 20 && [...l.childNodes].every(n => n.nodeType === 3));
			if (done) thrown.push({ k: O().pinchScaleNow, scroll: Math.round(v.scrollDOM.scrollTop), was, is: a[1], line: short ? v.state.doc.lineAt(v.posAtDOM(short)).number : 0, text: short?.textContent ?? "" });
			return done;
		};
		await frames(10);
	},
	letters: (): Letters => {
		const l = [...V().contentDOM.querySelectorAll<HTMLElement>(".cm-line:not(.heading)")].find(l => /^Typed line \d+$/.test(l.textContent!))!, s = getComputedStyle(l), g = document.createRange();
		g.selectNodeContents(l);
		return { size: parseFloat(s.fontSize), wide: g.getBoundingClientRect().width / (O().cssScale as number) / l.textContent!.length, between: s.letterSpacing };
	},
	thrown: () => thrown,
	rows: (): Rows => {
		const v = V(), s = v.scaleY || 1, doc = v.state.doc, all = Array.from({ length: doc.lines }, (_, i) => v.lineBlockAt(doc.line(i + 1).from));
		return { k: O().pinchScaleNow, scaleY: s, tops: all.map(b => b.top / s), heights: all.map(b => b.height / s), from: doc.lineAt(v.viewport.from).number, to: doc.lineAt(v.viewport.to).number };
	},
	paintedRows: (): number => {
		const v = V(), k = O().cssScale as number, s = v.scaleY || 1; let most = 0;
		for (const l of v.contentDOM.querySelectorAll<HTMLElement>(".cm-line, .cm-table-widget")) most = Math.max(most, Math.abs(box(l).height / k - v.lineBlockAt(v.posAtDOM(l)).height / s));
		return most;
	},
	atMiddle: (): Middle => {
		const v = V(), k = O().cssScale as number, y = middle(), p = box(v.scrollDOM), l = [...v.contentDOM.querySelectorAll<HTMLElement>(".cm-line")].filter(l => box(l).top <= y).at(-1)!;
		const blocks = [...v.contentDOM.querySelectorAll<HTMLElement>(".cm-embed-block, .image-embed")].filter(b => box(b).bottom > p.top && box(b).top < p.bottom);
		return { k: O().pinchScaleNow, line: v.state.doc.lineAt(v.posAtDOM(l)).number, under: (y - box(l).top) / k, blocks: Object.fromEntries(blocks.map(b => [v.state.doc.lineAt(v.posAtDOM(b)).number, ((box(b).bottom < y ? box(b).bottom : box(b).top) - y) / k])) };
	},
	watchMiddle: async () => {
		const o = O(), m = room.atMiddle!() as Middle, now = watched = { all: [], line: m.line, under: m.under, k0: m.k } as NonNullable<typeof watched>, mark = document.body.appendChild(document.createElement("i"));
		const each = new ResizeObserver(() => { const el = lineEl(now.line); now.all.push({ k: o.pinchScaleNow, live: !!o.pinchPreview, top: el ? box(el).top : null }); });
		const pump = (): void => { if (watched !== now) { each.disconnect(); mark.remove(); return; } mark.style.width = `${1 + now.all.length % 2}px`; requestAnimationFrame(pump); };
		mark.style.cssText = "position:fixed;left:-99px;top:0;width:1px;height:1px;display:block";
		each.observe(mark); requestAnimationFrame(pump);
		await frames(3);
	},
	middleSeen: (): Reel => {
		const { all, line: _, under, k0 } = watched!, k = O().pinchScaleNow as number, live = all.map(f => f.live).lastIndexOf(true), y = middle();
		watched = null;
		const from = live >= 0 ? live + 1 : k === k0 ? 0 : all.findIndex(f => Math.abs(f.k - k) < 1e-9), shown = from < 0 ? [] : all.slice(from), px = O().cssScale as number;
		return { frames: shown.length, most: Math.max(0, ...shown.filter(f => f.top !== null).map(f => Math.abs(y - f.top! - under * px))), missing: shown.filter(f => f.top === null).length };
	},
	zoomOff: async () => { Ink.setRegularNoteZoomEnabled(false); await frames(60); },
	toMiddle: async (line: number) => { await room.bring!(line, box(V().scrollDOM).height / 2 - 6); await frames(20); },
	readThrough: async (line: number) => {
		const s = V().scrollDOM;
		went = Array.from({ length: V().state.doc.lines }, () => null);
		s.scrollLeft = 0; s.scrollTop = 0; await frames(6); goBy();
		for (let i = 0; i < 400 && V().viewport.to < V().state.doc.length; i++) { s.scrollTop += s.clientHeight * .8; await frames(2); goBy(); }
		await frames(6); goBy();
		await room.toMiddle!(line);
	},
	paintedHeights: (): (number | null)[] => went,
});
