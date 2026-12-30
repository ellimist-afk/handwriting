import { EditorView } from "@codemirror/view";
import { inlineInk, overlayForPath, setRegularNoteZoomEnabled, setScrollExpansionEnabled } from "../../src/inline/InkOverlay";
import "./strokeBesideOldInkPage";

const PATH = "notes/old-ink-zoomed.md", oi = (window as any).oi;
const O = (): any => overlayForPath(PATH), V = (): EditorView => EditorView.findFromDOM(document.querySelector(".cm-editor")!)!;
const frame = () => new Promise<void>(r => requestAnimationFrame(() => r())), frames = async (n: number) => { for (let i = 0; i < n; i++) await frame(); };
const r2 = (v: number) => Math.round(v * 100) / 100 + 0, r4 = (v: number) => Math.round(v * 1e4) / 1e4;
const hand = () => V().scrollDOM.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: 1 }));
const rows = () => (Array.from(V().contentDOM.children) as HTMLElement[]).filter(b => b.classList.contains("cm-line"));
const numberOf = (el: HTMLElement) => V().state.doc.lineAt(V().posAtDOM(el)).number;
const pane = () => V().scrollDOM.getBoundingClientRect();
const words = (el: HTMLElement) => { const r = document.createRange(); r.selectNodeContents(el); return r.getBoundingClientRect(); };
const zooms = () => { const o = O(); return !!(o.pinchPreview || o.bounceState || o.pinchGive || o.wheelZoomRun?.isLive); };
let down = false;
function mark(x: number, y: number): () => { x: number; y: number } | null {
	const k = O().pinchScaleNow as number, all = rows().map(el => ({ el, b: el.getBoundingClientRect() }));
	const near = all.sort((a, b) => Math.max(a.b.top - y, y - a.b.bottom, 0) - Math.max(b.b.top - y, y - b.b.bottom, 0))[0]!, n = numberOf(near.el);
	const down = (y - near.b.top) / near.b.height, right = (x - words(near.el).left) / k;
	return () => { const el = rows().find(e => numberOf(e) === n); if (!el) return null; const b = el.getBoundingClientRect(); return { x: words(el).left + right * O().pinchScaleNow, y: b.top + down * b.height }; };
}
const across = (y: number) => { const el = rows().find(e => { const b = e.getBoundingClientRect(); return b.top <= y && y < b.bottom; }), w = el && words(el), p = pane(); return w ? [r2(w.left - p.left), r2(w.right - p.left)] : null; };

async function pen(x: number, y: number) {
	const had = new Set(inlineInk.strokes(PATH).map(s => s.id)), el = rows().find(e => { const b = e.getBoundingClientRect(); return b.top <= y && y < b.bottom; });
	const under = el ? [numberOf(el), r2((y - el.getBoundingClientRect().top) / O().pinchScaleNow)] : null;
	const send = (type: string, dx: number, buttons: number) => (document.elementFromPoint(x + dx, y) ?? V().contentDOM).dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, composed: true, pointerType: "pen", pointerId: 79, isPrimary: true, clientX: x + dx, clientY: y, buttons, pressure: buttons ? 0.5 : 0 }));
	send("pointermove", 0, 0); send("pointerdown", 0, 1);
	for (let i = 1; i <= 8; i++) { await frame(); send("pointermove", i * 5, 1); }
	send("pointerup", 40, 0); await frames(4);
	return { under, made: inlineInk.strokes(PATH).filter(s => !had.has(s.id)).map(s => s.id) };
}

Object.assign(oi, {
	async canvas(on: boolean) { setRegularNoteZoomEnabled(true); setScrollExpansionEnabled(on); await frames(30); return !!O().canvasMode; },
	async wide(px: number) { (document.querySelector(".markdown-source-view") as HTMLElement).style.width = `${px}px`; V().requestMeasure(); await frames(40); return pane().width; },
	async wheelTo(n: number) {
		const s = V().scrollDOM;
		for (let i = 0; i < 300; i++) {
			const p = pane(), by = V().documentTop + V().lineBlockAt(V().state.doc.line(n).from).top - (p.top + p.bottom) / 2;
			if (Math.abs(by) < 20) break;
			hand(); const had = s.scrollTop; s.scrollTop += Math.max(-700, Math.min(700, by)) / O().pinchScaleNow; await frame();
			if (s.scrollTop === had) break;
		}
		await frames(20);
	},
	async lifts(to: number, x: number | "left" | "right", y: number, ms = 600, writes = false) {
		const o = O(), router = o.router, p = pane(), from = o.pinchScaleNow as number, cy = p.top + y;
		const q = to / from * (from === 1 && !o.canvasMode ? (to < 1 ? 0.92 : 1.08) : 1);
		const now = across(cy) ?? [0, 0], at = x === "left" ? (now[1]! * q - 30) / (q - 1) : x === "right" ? (now[0]! * q - (p.width - 30)) / (q - 1) : x, cx = p.left + at;
		const touch = (spread: number) => { router.touchPos.set(861, { x: cx - spread / 2, y: cy }); router.touchPos.set(862, { x: cx + spread / 2, y: cy }); };
		const ev = (type: string) => new PointerEvent(type, { pointerId: 862, pointerType: "touch" });
		const wide = Math.abs(q - 1) < 0.1 ? 500 : 200, via = wide === 500 ? q + (q < 1 ? -0.1 : 0.1) : (1 + q) / 2;
		touch(wide); router.beginPinch(ev("pointerdown")); down = true; await frames(2);
		for (let i = 1; i <= 24; i++) { touch(wide * (i <= 12 ? 1 + (via - 1) * i / 12 : via + (q - via) * (i - 12) / 12)); router.updatePinch(ev("pointermove")); await frame(); }
		await frames(3);
		const held = o.pinchScaleNow as number, before = across(cy);
		const places: Record<string, [number, number]> = { fingers: [cx, cy], left300: [cx - 300, cy], right300: [cx + 300, cy], up300: [cx, cy - 300], down300: [cx, cy + 300], leftEdge: [p.left + 2, cy], rightEdge: [p.right - 2, cy], top: [cx, p.top + 2], foot: [cx, p.bottom - 2] };
		const marks = Object.entries(places).map(([name, [mx, my]]) => ({ name, mx, my, now: mark(mx, my) }));
		const moved = () => Object.fromEntries(marks.map(m => { const is = m.now(); return [m.name, is ? [r2(is.x - m.mx), r2(is.y - m.my)] : null]; }));
		router.endPinch(ev("pointerup"), { x: cx, y: cy }); router.touchPos.clear(); down = false;
		await frames(2);
		const first = moved(), firstK = r4(o.pinchScaleNow), wrote = writes ? await pen(p.left + 560, cy) : null;
		for (let i = 0; i < 240 && zooms(); i++) await frame();
		await new Promise(r => setTimeout(r, ms)); await frames(3);
		return { at: Math.round(at), held: r4(held), first: { k: firstK, moved: first }, rest: { k: o.pinchScaleNow as number, moved: moved() }, words: [before, across(cy)], pane: p.width, wrote };
	},
	across(y: number) { return across(pane().top + y); },
	async notches(n: number, px = 100, atOnce = false) {
		const o = O(), p = pane(), x = p.left + 400, y = (p.top + p.bottom) / 2;
		for (let i = 0; i < Math.abs(n); i++) { (document.elementFromPoint(x, y) ?? V().contentDOM).dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, ctrlKey: true, deltaY: Math.sign(n) * px, deltaMode: 0, clientX: x, clientY: y })); if (!atOnce) await frame(); }
		await new Promise(r => setTimeout(r, 300));
		for (let i = 0; i < 240 && zooms(); i++) await frame();
		await frames(20);
		return o.pinchScaleNow as number;
	},
	zoomNow() { return O().pinchScaleNow as number; },
	fingersDown() { return down; },
});
