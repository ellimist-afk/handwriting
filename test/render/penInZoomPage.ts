import { undo } from "@codemirror/commands";
import { StateEffect } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import "./headingsDressedPage";
import { inlineInk, overlayForPath } from "../../src/inline/InkOverlay";
import { contentOrigin } from "../../src/inline/ContentOrigin";

const PATH = "notes/zoom-centre.md";
const O = (): any => overlayForPath(PATH), V = (): EditorView => O().view, zl = (): any => (window as any).zl;
const frame = () => new Promise<void>(r => requestAnimationFrame(() => r())), r1 = (v: number) => Math.round(v * 10) / 10;
const ranges = () => JSON.stringify(V().visibleRanges), strokes = () => inlineInk.strokes(PATH) as any[], scale = () => O().cssScale * (O().fontZoom || 1);
const lines = () => (Array.from(V().contentDOM.children) as HTMLElement[]).filter(el => el.classList.contains("cm-line"));
const numberOf = (el: HTMLElement) => V().state.doc.lineAt(V().posAtDOM(el)).number;
const lineAt = (y: number) => lines().find(el => { const r = el.getBoundingClientRect(); return r.top <= y && r.bottom > y; });
const placeOf = (n: number | null) => { const r = lines().find(el => numberOf(el) === n)?.getBoundingClientRect(); return r ? { left: r.left, top: r.top } : null; };

type Contact = { gone: string; t: number; took: number; x: number; y: number; taken: boolean; k: number; line: number | null; top: number | null; then: { left: number; top: number } | null; across: number; up: number };
type Frame = { t: number; pen: boolean; bare: number; white: number; tops: Map<number, number> };
export type Stroke = { on: number | null; rides: number | null; off: number | null; long: number; first: [right: number, down: number] | null };
export type Ended = { t: number; took: number; outcome: string; why: string; pen: boolean; untold: boolean; behind: boolean };
export type Part = { frames: number; bare: number; white: number; moved: number };
export type Seen = { next: Stroke[]; k: number; contacts: Contact[]; ends: Ended[]; under: Part; after: Part; nib: number | null; asked: number };

export type About = { line: number | null; moved: number; k: number; drawn: [first: number, last: number]; read: number; untold: boolean; waits: boolean; timer: boolean };

const frames: Frame[] = [], contacts: Contact[] = [], ends: Ended[] = [], next: Stroke[] = [], known = new Set<string>();
let watching = false, pen = false, told = "", asked = 0;
const painted = new MessageChannel();
painted.port1.onmessage = () => {
	if (!watching) return;
	const pane = V().scrollDOM.getBoundingClientRect(), drawn = lines();
	const bare = drawn.filter(l => { const r = l.getBoundingClientRect(); return l.textContent!.startsWith("# ") && l.style.fontWeight !== "700" && r.bottom > pane.top && r.top < pane.bottom; });
	frames.push({ t: performance.now(), pen, bare: bare.length, white: zl().page().white, tops: new Map(drawn.map(l => [numberOf(l), l.getBoundingClientRect().top])) });
};
const afterPen = () => frames.filter(f => !f.pen && f.t > contacts[0]!.t);
const pump = () => { requestAnimationFrame(pump); if (watching) painted.port2.postMessage(0); };
requestAnimationFrame(pump);

function made(): Stroke[] {
	const o = O(), left = contentOrigin(V().contentDOM).left!, zero = V().contentDOM.getBoundingClientRect().top + parseFloat(getComputedStyle(V().contentDOM).paddingTop) * o.cssScale;
	return strokes().filter(s => !known.has(s.id)).map((s, i) => {
		const c = contacts[i]!, at = placeOf(c.line), k = o.pinchScaleNow, x = left + s.points[0].x * scale(), y = zero + (s.points[0].y + o.lineAnchorDy(s)) * scale();
		return {
			on: c.line, rides: s.lineAnchor?.line ?? null, off: at === null || c.top === null ? null : r1((y - at.top) / k - (c.y - c.top) / c.k), long: r1((s.points.at(-1).x - s.points[0].x) * c.k / c.across),
			first: at && c.then ? [r1((x - at.left) * c.k / k - (c.x - c.then.left)), r1((y - at.top) * c.k / k - (c.y - c.then.top))] : null,
		};
	});
}

(window as any).pz = {
	watch(itself = false) {
		const o = O(), retire = o.retirePanSettle;
		V().dispatch({ effects: StateEffect.appendConfig.of(EditorView.updateListener.of(u => { asked += u.transactions.length; if (u.viewportChanged || u.docChanged) told = ranges(); })) });
		told = ranges(); asked = 0;
		strokes().forEach(s => known.add(s.id));
		o.retirePanSettle = function (why: string) {
			const h = this.panAnchorHold;
			if (!h) return retire.call(this, why);
			const end: Ended = { t: r1(performance.now() - (contacts[0]?.t ?? 0)), took: 0, outcome: "", why, pen, untold: ranges() !== told, behind: zl().page().behind }, from = performance.now();
			ends.push(end);
			if (itself && why === "viewport input") { h.outcome = "converged"; retire.call(this, "consumed"); }
			const r = retire.call(this, why);
			end.took = Math.round((performance.now() - from) * 100) / 100; end.outcome = h.outcome;
			return r;
		};
		watching = true;
	},
	async pen(x: number, y: number, long: number, end: "pointerup" | "pointercancel" = "pointerup", held = 1) {
		const o = O(), el = lineAt(y), id = 900 + contacts.length, under = document.elementFromPoint(x, y) as HTMLElement;
		const send = (type: string, dx: number, buttons: number) => (document.elementFromPoint(x + dx, y) ?? V().contentDOM).dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, composed: true, pointerType: "pen", pointerId: id, isPrimary: true, clientX: x + dx, clientY: y, buttons, pressure: buttons ? 0.5 : 0 }));
		const c: Contact = { gone: "", t: performance.now(), took: 0, x, y, taken: false, k: o.pinchScaleNow, line: el ? numberOf(el) : null, top: el?.getBoundingClientRect().top ?? null, then: null, across: long * 3, up: Infinity };
		contacts.push(c); pen = true;
		send("pointerdown", 0, held);
		c.took = r1(performance.now() - c.t);
		c.taken = !!o.frame.locked && !!o.router.isStroking;
		if (!under.isConnected) c.gone = `${under.tagName} ${under.className}`;
		c.then = placeOf(c.line); c.k = o.pinchScaleNow;
		for (let i = 1; i <= long; i++) { await frame(); send("pointermove", i * 3, held); }
		send(end, long * 3, 0);
		pen = false; c.up = performance.now();
		await frame();
		if (made().length > next.length) next.push(made().at(-1)!);
		return c.took;
	},
	async afterFingers(x: number, y: number, long: number) {
		await new Promise<void>(r => window.addEventListener("touchend", e => { if (!e.touches.length) r(); }, { capture: true }));
		await frame();
		return (window as any).pz.pen(x, y, long);
	},
	lowest() {
		const pane = V().scrollDOM.getBoundingClientRect(), r = lines().map(l => l.getBoundingClientRect()).filter(r => r.bottom < pane.bottom).at(-1)!;
		return (r.top + r.bottom) / 2;
	},
	opens(text: string, y: number) {
		const v = V();
		(window as any).hd.old("opened", "pen", 40, y);
		v.setState(v.state.update({ changes: { from: 0, to: v.state.doc.length, insert: text } }).state);
	},
	inkOn(n: number) {
		const r = lines().find(l => numberOf(l) === n)?.getBoundingClientRect(), k = scale(), ink = r && (window as any).zc.inkNear({ l: r.left, r: r.left + 200 * k, t: r.top, b: r.bottom }, 1);
		return r && ink ? r1(((ink.t + ink.b) / 2 - (r.top + r.bottom) / 2) / k) : null;
	},
	async rest(ms: number) { for (const from = performance.now(); performance.now() - from < ms;) await frame(); },
	async painted(n: number, ms: number) { for (const from = performance.now(); afterPen().length <= n && performance.now() - from < ms;) await frame(); },
	async inkPassed(ms: number) { for (const from = performance.now(); (O().lineAnchorPassTimer > 0 || O().lineAnchorPassWaits) && performance.now() - from < ms;) await frame(); },
	async still(ms: number) {
		const width = () => V().contentDOM.getBoundingClientRect().width;
		for (let from = performance.now(), was = width(), same = 0; same < 5 && performance.now() - from < ms;) { await frame(); const is = width(); same = is === was ? same + 1 : 0; was = is; }
	},
	about(id: string): About {
		const o = O(), v = V(), d = v.state.doc, stroke = strokes().find(s => s.id === id);
		return { line: stroke.lineAnchor?.line ?? null, moved: r1(o.lineAnchorDy(stroke)), k: o.pinchScaleNow, drawn: [d.lineAt(v.viewport.from).number, d.lineAt(v.viewport.to).number], read: o.lineAnchors.measured, untold: ranges() !== told, waits: o.lineAnchorPassWaits, timer: o.lineAnchorPassTimer > 0 };
	},
	undo: () => undo(V()),
	async strayed(id: string, n: number) {
		const v = V(), s = v.scrollDOM, o = O(), pane = s.getBoundingClientRect(), from = v.state.doc.line(n).from, stroke = strokes().find(s => s.id === id);
		const zero = () => v.contentDOM.getBoundingClientRect().top + parseFloat(getComputedStyle(v.contentDOM).paddingTop) * o.cssScale, centre = (pane.top + pane.bottom) / 2;
		const line = () => { const r = lines().find(l => v.posAtDOM(l) === from)?.getBoundingClientRect(); return r ? (r.top + r.bottom) / 2 : null; };
		for (let i = 0; i < 5; i++) { s.scrollTop += ((line() ?? v.documentTop + v.lineBlockAt(from).top) - centre) / o.pinchScaleNow; await (window as any).zc.quiet(); }
		const at = line();
		if (at === null || !stroke) return null;
		const place = (at - zero()) / scale(), ink = () => (Math.min(...stroke.points.map((p: any) => p.y)) + Math.max(...stroke.points.map((p: any) => p.y))) / 2 + o.lineAnchorDy(stroke), px = r1(ink() - place);
		for (let i = 0; i < 5; i++) { s.scrollTop += (zero() + ink() * scale() - centre) / o.pinchScaleNow; await (window as any).zc.quiet(); }
		const y = zero() + ink() * scale(), red = (window as any).zc.inkNear({ l: pane.left, r: pane.right, t: y - 2, b: y + 2 }, 8);
		return { px, seen: red ? r1(((red.t + red.b) / 2 - y) / o.pinchScaleNow) : null };
	},
	made,
	seen(): Seen {
		const { t, line, top: from } = contacts[0]!, top = (f?: Frame) => f?.tops.get(line ?? 0) ?? null, before = top(frames.filter(f => f.t <= t).at(-1)), later = top(frames.find(f => f.t > t));
		const part = (of: Frame[]): Part => ({ frames: of.length, bare: Math.max(0, ...of.map(f => f.bare)), white: Math.max(0, ...of.map(f => f.white)), moved: r1(Math.max(0, ...of.map(f => (from === null ? 0 : Math.abs((top(f) ?? 1e6) - from))))) });
		watching = false;
		return { next, k: O().pinchScaleNow, contacts, ends, under: part(frames.filter(f => f.pen)), after: part(afterPen()), nib: before === null || later === null ? null : r1(later - before), asked };
	},
};
