import "./zoomTextOutPage";
import * as Ink from "../../src/inline/InkOverlay";
import { settleAnchorLines } from "../../src/inline/InkOverlayPinch";
import type { InkStroke } from "../../src/ink/Stroke";
import type { Look } from "./zoomTextOutPage";

export type Near = { id: string; line: number | null; far: number };
export type Shown = Look & { off: number | null };
export type Back = { turns: number; lines: Record<number, number>; ink: number | "none" | "out of the pane" };
export type Cut = { words: number | null; held: [number | null, number | null]; length: number; settled: boolean; strokes: number };
export type Tied = { line: number | null; words: string | null; under: number | null; file: { from: number; words: string; ref: { x: number; y: number }; shown: { dx: number; dy: number } } | null };

const PATH = "notes/old note.md", room = (window as any).room as Record<string, (...a: any[]) => any>;
const O = (): any => Ink.overlayForPath(PATH), strokes = (): InkStroke[] => Ink.inlineInk.strokes(PATH) as InkStroke[];
let reel: Back[] | null = null, whole: number[] = [];
const heights = (): number[] => { const { view } = O(), { doc } = view.state; return Array.from({ length: doc.lines }, (_, i) => view.lineBlockAt(doc.line(i + 1).from).height / (view.scaleY || 1)); };
const frames = async (n: number) => { for (let i = 0; i < n; i++) await new Promise<void>(r => requestAnimationFrame(() => r())); };
const middle = (): [number, number] => { const r = O().view.scrollDOM.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; };
const start = (s: InkStroke): [number, number] => { const r = room.read!(), p = s.points[0]!; return [r.origin[0] + p.x * r.px, r.origin[1] + (p.y + O().lineAnchorDy(s)) * r.px]; };

function inkAt(x: number, y: number, px: number, c = O().committedCanvas as HTMLCanvasElement): number | null {
	const r = c.getBoundingClientRect(), sx = c.width / r.width, sy = c.height / r.height;
	const l = Math.round((x + 4 * px - r.left) * sx), w = Math.round(20 * px * sx), t = Math.max(0, Math.round((y - 20 * px - r.top) * sy)), h = Math.min(c.height, Math.round((y + 20 * px - r.top) * sy)) - t;
	if (l < 0 || l + w > c.width || h <= 0) return null;
	const d = c.getContext("2d")!.getImageData(l, t, w, h).data;
	const rows = Array.from({ length: h + 1 }, (_, i) => { for (let j = i * w * 4 + 3; j < (i + 1) * w * 4; j += 4) if (d[j]! > 40) return true; return false; });
	let from = -1, off: number | null = null;
	rows.forEach((on, i) => {
		if (on && from < 0) from = i;
		if (on || from < 0) return;
		const by = (t + (from + i) / 2) / sy + r.top - y;
		if (off === null || Math.abs(by) < Math.abs(off)) off = by;
		from = -1;
	});
	return off;
}

const wordsOf = (id: string): number | null => [...O().lineAnchors.follow.groups()].find((g: any) => g.strokeIds.includes(id))?.target.from ?? null;
const cut = (lines: number): void => { const { doc } = O().view.state; O().view.dispatch({ changes: { from: doc.line(lines).to, to: doc.length } }); };

Object.assign(room, {
	near: (): Near[] => {
		const [x, y] = middle(), r = O().view.scrollDOM.getBoundingClientRect();
		return strokes().map(s => [s, start(s)] as const).filter(([, [a, b]]) => a > r.left && a < r.right && b > r.top && b < r.bottom).map(([s, [a, b]]) => ({ id: s.id, line: s.lineAnchor?.line ?? null, far: Math.round(Math.hypot(a - x, b - y)) })).sort((a, b) => a.far - b.far);
	},
	keepHeights: (): void => { whole = heights(); },
	guessed: (): number => heights().slice(0, -1).filter((h, i) => Math.abs(h - whole[i]!) > whole[i]! / 100).length,
	nextTo: (id: string): number | null => { const all = strokes(), [x, y] = start(all.find(s => s.id === id)!), far = (s: InkStroke): number => { const [a, b] = start(s); return Math.hypot(a - x, b - y); }; return all.filter(s => s.id !== id).sort((a, b) => far(a) - far(b))[0]!.lineAnchor?.line ?? null; },
	hang: async (id: string): Promise<[number, number, boolean]> => {
		const s = strokes().find(s => s.id === id)!, half = O().view.state.doc.lines / 2, own = strokes().filter(s => s.lineAnchor).sort((a, b) => Math.abs(a.lineAnchor!.line - half) - Math.abs(b.lineAnchor!.line - half))[0]!, on = own.lineAnchor!;
		s.lineAnchor = { ...on, top: on.top + O().lineAnchorDy(own), y: s.bbox.y };
		Ink.inlineInk.save(PATH); await frames(10); await room.recover!();
		const now = strokes().find(s => s.id === id)!;
		return [on.line, O().lineAnchorDy(now), O().lineAnchors.anchoredIn(strokes()).includes(now)];
	},
	spread: async (k: number, waits: number[], id: string, under: [number, number]): Promise<Shown[]> => {
		const o = O(), router = o.router, [x, y] = middle(), from = o.pinchScaleNow, outer = o.cssScale / from;
		const shown = (rest: boolean): Shown => { const px = (o.fontZoom || 1) * o.pinchScaleNow * outer; return { ...room.look!(), off: inkAt(rest ? start(strokes().find(s => s.id === id)!)[0] : x + under[0] * px, y + under[1] * px, px) }; }, touch = (type: string) => new PointerEvent(type, { pointerType: "touch", pointerId: 782 });
		const apart = (half: number) => { router.touchPos.set(781, { x: x - half, y }); router.touchPos.set(782, { x: x + half, y }); };
		apart(100); router.beginPinch(touch("pointerdown"));
		for (let i = 1; i <= 16; i++) { apart(100 * (k / from) ** (i / 16)); router.updatePinch(touch("pointermove")); await frames(1); }
		for (let i = 0; i < 30 && Math.abs(o.pinchScaleNow / k - 1) > 1e-9; i++) { apart((router.touchPos.get(782).x - x) * k / o.pinchScaleNow); router.updatePinch(touch("pointermove")); await frames(2); }
		await frames(3);
		const out = [shown(false)];
		router.touchPos.delete(782); router.endPinch(touch("pointerup"), { x, y }); router.touchPos.clear(); router.cb.onAllContactsLifted();
		for (const n of waits) { await frames(n); out.push(shown(true)); }
		return out;
	},
	watchBack: async (id: string): Promise<number> => {
		const o = O(), pane = o.view.scrollDOM as HTMLElement, last = o.view.state.doc.lines as number, all: Back[] = reel = [], mark = document.body.appendChild(document.createElement("i"));
		const [x, y] = start(strokes().find(s => s.id === id)!), under = y - (room.look!() as Look).lines[last]!, px = room.read!().px as number;
		let turns = 0;
		const turn = (): void => { turns++; }, seen = new ResizeObserver(() => {
			const { lines } = room.look!() as Look, r = pane.getBoundingClientRect(), at = lines[last]! + under;
			all.push({ turns, lines, ink: at > r.top + 30 && at < r.bottom - 30 ? inkAt(x, at, px) ?? "none" : "out of the pane" });
		});
		const pump = (): void => {
			if (reel !== all) { seen.disconnect(); mark.remove(); window.removeEventListener("wheel", turn, true); return; }
			mark.style.width = `${1 + all.length % 2}px`; requestAnimationFrame(pump);
		};
		mark.style.cssText = "position:fixed;left:-99px;top:0;width:1px;height:1px;display:block";
		window.addEventListener("wheel", turn, { capture: true, passive: true }); seen.observe(mark); requestAnimationFrame(pump);
		await frames(3);
		return pane.scrollTop * o.cssScale;
	},
	wentBack: (): Back[] => { const all = reel!; reel = null; return all; },
	attach: async (id: string): Promise<number | null> => {
		const o = O(), r = room.read!(), l = [...o.view.contentDOM.querySelectorAll(".cm-line")].at(-1)!.getBoundingClientRect();
		o.attachInBox([id], { x: (l.left - r.origin[0]) / r.px, y: (l.top - r.origin[1]) / r.px, width: 60, height: l.height / r.px }, { now: true, attached: () => {} });
		await frames(40);
		const from = wordsOf(id);
		return from === null ? null : o.view.state.doc.lineAt(from).number;
	},
	tied: (id: string): Tied => {
		const g = [...O().lineAnchors.follow.groups()].find((g: any) => g.strokeIds.includes(id)), doc = O().view.state.doc, line = g && g.target.from <= doc.length ? doc.lineAt(g.target.from).number : null;
		const f = (JSON.parse(room.file!()).attachments ?? []).find((a: any) => a.strokeIds.includes(id)), [x, y] = start(strokes().find(s => s.id === id)!), px = room.read!().px, off = inkAt(x, y, px, O().attachedLayer.pen), top = line === null ? undefined : (room.look!() as Look).lines[line];
		return { line, words: g?.target.text ?? null, under: off === null || top === undefined ? null : Math.round((y + off - top) / px * 100) / 100, file: f ? { from: f.target.from, words: f.target.text, ref: f.ref, shown: f.shown ?? { dx: 0, dy: 0 } } : null };
	},
	cut: async (lines: number) => { cut(lines); await frames(40); },
	under: async (id: string) => { const o = O(); for (let i = 0; i < 4; i++) { o.view.scrollDOM.scrollTop += (start(strokes().find(s => s.id === id)!)[1] - middle()[1]) / o.cssScale; await frames(10); } await frames(30); },
	zoomCut: async (k: number, id: string, lines = 0): Promise<Cut> => {
		const o = O(), router = o.router, [x, y] = middle(), from = o.pinchScaleNow, touch = (type: string) => new PointerEvent(type, { pointerType: "touch", pointerId: 782 });
		const apart = (half: number) => { router.touchPos.set(781, { x: x - half, y }); router.touchPos.set(782, { x: x + half, y }); }, held = () => (o.pinchAnchor && settleAnchorLines.get(o.pinchAnchor)?.pos) ?? null;
		const words = wordsOf(id);
		apart(100); router.beginPinch(touch("pointerdown"));
		const first = held();
		for (let i = 1; i <= 16; i++) { apart(100 * (k / from) ** (i / 16)); router.updatePinch(touch("pointermove")); if (i === 8 && lines) cut(lines); await frames(1); }
		await frames(3);
		const last = held();
		router.touchPos.delete(782); router.endPinch(touch("pointerup"), { x, y }); router.touchPos.clear(); router.cb.onAllContactsLifted();
		await frames(90);
		return { words, held: [first, last], length: o.view.state.doc.length, settled: !o.panAnchorHold && !o.pinchPreview, strokes: strokes().length };
	},
	from: (id: string): [number, number] => { const [a, b] = start(strokes().find(s => s.id === id)!), [x, y] = middle(), px = room.read!().px; return [(a - x) / px, (b - y) / px]; },
});
