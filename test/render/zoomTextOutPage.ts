import "./regularNoteRoomPage";
import { EditorState, StateEffect } from "@codemirror/state";
import { drawSelection, EditorView, ViewPlugin } from "@codemirror/view";
import { history, undo } from "@codemirror/commands";
import * as Ink from "../../src/inline/InkOverlay";
import { setAutoAttach } from "../../src/inline/AutoAttach";
import { setTipMode } from "../../src/inline/TipMode";
import { WHEEL_ZOOM_QUIET_MS } from "../../src/inline/WheelZoom";
import { computeBBox, type InkStroke } from "../../src/ink/Stroke";
import { emptyPage, serializePage } from "../../src/model/PageData";
import type { Mount, Read } from "./regularNoteRoomPage";
import { editorInfoField } from "./iphoneObsidianStub";

export type Way = "two fingers" | "the zoom bar" | "Ctrl and the wheel";
export type Look = {
	k: number; out: string;
	heights: number;
	lines: Record<number, number>; ink: Record<string, number>;
	scroll: [number, number];
};
export type Saved = { id: string; y: number; line: number | null; top: number | null; painted: number; paintedTop: number };

let mounted: Mount;
const PATH = "notes/old note.md", room = (window as any).room as Record<string, (...a: any[]) => any>;
const O = (): any => (window as any).main ?? Ink.overlayForPath(PATH), V = (): EditorView => O().view;
const frame = () => new Promise<void>(r => requestAnimationFrame(() => r())), frames = async (n: number) => { for (let i = 0; i < n; i++) await frame(); };
const r2 = (v: number) => Math.round(v * 100) / 100;
const box = (el: Element): DOMRect => el.getBoundingClientRect(), text = (): DOMRect => box(V().contentDOM), pane = (): DOMRect => box(V().scrollDOM);
const middle = (): [number, number] => { const p = pane(); return [p.left + p.width / 2, p.top + p.height / 2]; };
const typed = (): [number, HTMLElement][] => [...V().contentDOM.querySelectorAll<HTMLElement>(".cm-line")].map(l => [V().state.doc.lineAt(V().posAtDOM(l)).number, l]);
const strokes = (): InkStroke[] => Ink.inlineInk.strokes(PATH) as InkStroke[], byId = (id: string): InkStroke => strokes().find(s => s.id === id)!;
const points = (s: InkStroke): [number, number][] => { const r = room.read!() as Read, dy = O().lineAnchorDy(s); return s.points.map(p => [r.origin[0] + p.x * r.px, r.origin[1] + (p.y + dy) * r.px]); };
const where = (): string => { const t = text(), p = pane(); return [t.right <= p.left ? "left" : t.left >= p.right ? "right" : "", t.bottom <= p.top ? "above" : t.top >= p.bottom ? "below" : ""].filter(Boolean).join(" and ") || "in"; };
const last = (): [number, HTMLElement] => typed().at(-1)!;
const zero = (): number => text().top + parseFloat(getComputedStyle(V().contentDOM).paddingTop) * O().cssScale;

function look(): Look {
	const [n, l] = last(), map = V().lineBlockAt(V().state.doc.line(n).from).top;
	return { k: O().pinchScaleNow, out: where(), heights: map > 0 ? Math.round((box(l).top - zero()) / map * 1000) / 1000 : 0,
		lines: Object.fromEntries(typed().map(([n, l]) => [n, box(l).top])), ink: Object.fromEntries(strokes().map(s => [s.id, points(s)[0]![1]])), scroll: [V().scrollDOM.scrollLeft, V().scrollDOM.scrollTop] };
}
async function drag(x: number, y: number): Promise<number> {
	const s = V().scrollDOM, k = O().cssScale as number, from = look(), [l0, t0] = [s.scrollLeft, s.scrollTop];
	x = Math.max(x, -l0 * k); y = Math.max(y, -t0 * k);
	let most = 0;
	for (let i = 1; i <= 40; i++) {
		if (i <= 10) { if (x) s.scrollLeft = l0 + x / k * i / 10; if (y) s.scrollTop = t0 + y / k * i / 10; }
		await frame();
		const now = look(), by = Math.max(0, Math.min(i, 10)) / 10 * y;
		for (const [a, b] of [[from.lines, now.lines], [i > 12 ? from.ink : {}, now.ink]] as [Record<string, number>, Record<string, number>][]) for (const n of Object.keys(a)) if (n in b) most = Math.max(most, Math.abs(b[n]! - a[n]! + by));
	}
	return r2(most);
}
const pointer = (type: string, x: number, y: number, down: boolean): void => {
	const el = pane().right < 0 ? V().scrollDOM : document.elementFromPoint(x, y);
	if (!el || !V().scrollDOM.contains(el)) throw new Error(`the pen misses the note at ${x}, ${y}`);
	el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: "pen", pointerId: 901, isPrimary: true, clientX: x, clientY: y, buttons: down ? 1 : 0, button: type === "pointermove" ? -1 : 0, pressure: down ? .5 : 0 }));
};
async function hand(path: [number, number][]): Promise<void> {
	pointer("pointermove", ...path[0]!, false); await frame(); pointer("pointerdown", ...path[0]!, true);
	for (const p of path.slice(1)) { await frame(); pointer("pointermove", ...p, true); }
	await frame(); pointer("pointerup", ...path.at(-1)!, false); await frames(30);
}
const fileStroke = (id: string): any => JSON.parse(room.file!()).strokes.find((s: any) => s.id === id);
function saved(id: string): Saved {
	const f = fileStroke(id), y = (f.pts ? f.pts[1] : f.points[0].y) as number, px = (room.read!() as Read).px, tops = typed().map(([n, l]) => [n, (box(l).top - zero()) / px] as const), edge = byId(id).bbox.y, at = tops.filter(([, t]) => t <= edge + .1).at(-1) ?? tops[0]!;
	return { id, y: r2(y), line: f.lineAnchor?.line ?? null, top: f.lineAnchor ? r2(f.lineAnchor.top) : null, painted: at[0], paintedTop: r2(at[1]) };
}
let writes: { by: string; to: number }[] = [], events: [number, number, number][] = [], reads: string[] = [], moved: MutationRecord[] = [], times: number[] = [], touched: string[] = [], seen: MutationObserver | null = null;
let lands: number[] = [], turns: number[] = [];
let framed = 0, ended: { turn: number; ms: number; frame: boolean } | null = null;
const elsewhere = (): number => { moved.push(...(seen?.takeRecords() ?? [])); return moved.filter(m => /translate:/.test(m.oldValue ?? "")).length; };

let reel: { live: boolean; k: number; at: [number, number]; wide: number }[] | null = null;

function besides([x, y]: [number, number], as?: { line: number; ink: string }): { line: number; ink: string; underLine: number; underInk: number } {
	const px = (room.read!() as Read).px, at = (s: string): [number, number] => points(byId(s))[0]!;
	const line = as?.line ?? (typed().filter(([, l]) => box(l).top <= y + .1).at(-1) ?? typed()[0]!)[0];
	const ink = as?.ink ?? strokes().filter(s => s.id.startsWith("put-")).map(s => [s.id, Math.hypot(at(s.id)[0] - x, at(s.id)[1] - y)] as const).sort((a, b) => a[1] - b[1])[0]![0];
	return { line, ink, underLine: r2((y - box(typed().find(([n]) => n === line)![1]).top) / px), underInk: r2((y - at(ink)[1]) / px) };
}
async function penDown(k: number): Promise<void> {
	const o = O(), router = o.router, [x, y] = middle(), from = o.pinchScaleNow, touch = (type: string) => new PointerEvent(type, { pointerType: "touch", pointerId: 782 });
	const spread = (half: number) => { router.touchPos.set(781, { x: x - half, y }); router.touchPos.set(782, { x: x + half, y }); };
	spread(100); router.beginPinch(touch("pointerdown"));
	for (let i = 1; i <= 16; i++) { spread(100 * (k / from) ** (i / 16)); router.updatePinch(touch("pointermove")); await frame(); }
	setTipMode("nib"); Ink.setInlineTool("pen");
	pointer("pointerdown", x, y, true); moved.push(...(seen?.takeRecords() ?? [])); moved = [];
	for (let i = 1; i <= 8; i++) { pointer("pointermove", x + 5 * i, y, true); await frame(); }
}

Object.assign(room, {
	look, where, drag, saved,
	mountWith: async (m: Mount, ink: [number, number][] = [], over = 0) => {
		const wavy = (id: string, x: number, y: number, n: number, step: number): InkStroke => { const p = Array.from({ length: n }, (_, i) => ({ x: x + i * step, y: y + (n > 9 ? 9 * Math.sin(i * 1.3 + y) : 0), pressure: .5, t: i * 8 })); return { id, tool: "pen", color: "#1a1a1a", width: 2, createdAt: 1, points: p, bbox: computeBBox(p, 4) } as InkStroke; };
		const own = Array.from({ length: Math.floor(m.inkTo / 40) }, (_, i) => wavy(`line-${i}`, 40, (i + 1) * 40, 46, ((m.wide ?? 500) - 40) / 45)).concat(ink.map(([x, y], i) => wavy(`put-${i}`, x, y, 5, 8)));
		await room.mount!(mounted = { ...m, again: { file: serializePage({ ...emptyPage("page-0"), surface: "inline", strokes: own, images: [] }), laid: [] } });
		if (over) document.querySelector<HTMLElement>(".metadata-container")!.style.height = `${over}px`;
		await frames(90);
		return look();
	},
	walk: async (): Promise<number> => {
		const s = V().scrollDOM;
		for (let i = 0; i < 5000 && last()[0] < V().state.doc.lines; i++) { s.scrollTop += s.clientHeight * .8; await frames(2); }
		await frames(20);
		return room.high!();
	},
	high: (): number => r2(V().lineBlockAt(V().state.doc.length).bottom / (V().scaleY || 1)),
	openAgain: async (lines?: number, from = 0) => { mounted.text = V().state.doc.toString().split("\n").slice(from, lines).join("\n"); return room.reopen!(); },
	jump: async (left: number, top: number): Promise<boolean> => {
		const s = V().scrollDOM; s.scrollLeft = left; s.scrollTop = top; await frames(20);
		const y = middle()[1]; return [...V().contentDOM.children].some(c => c.classList.contains("cm-gap") && box(c).top <= y && box(c).bottom > y);
	},
	putOut: async (side: "left" | "above" | "below", px = 40) => {
		const t = text(), p = pane();
		await drag(side === "left" ? t.right - p.left + px : 0, side === "above" ? t.bottom - p.top + px : side === "below" ? t.top - p.bottom - px : 0);
		await frames(20);
		return where();
	},
	putIn: async (side: "left" | "above" | "below") => {
		const t = text(), p = pane(), end = box(last()[1]).bottom;
		return drag(side === "left" ? Math.min(0, t.left - p.left - 60) : 0, side === "above" ? end - p.top - p.height / 2 : side === "below" ? t.top - p.top - 60 : 0);
	},
	zoom: async (k: number, way: Way) => { await (way === "two fingers" ? room.pinch!(k) : way === "the zoom bar" ? room.bar!(k) : room.ctrlWheel!(k, "touchpad")); return look(); },
	toTop: async () => { const s = V().scrollDOM; s.scrollLeft = 0; s.scrollTop = 0; const y = box(typed()[0]![1]).top; await frames(30); const l = typed()[0]![1]; return [s.scrollTop, r2(box(l).top - y)]; },
	write: async (dx = 0, dy = 0) => {
		setTipMode("nib"); Ink.setInlineTool("pen");
		const ids = new Set(strokes().map(s => s.id)), [x, y0] = middle(), y = y0 + dy, l = typed().find(([, l]) => { const b = box(l); return y >= b.top && y < b.bottom; })?.[1], at = l ? Math.min(y, box(l).bottom - 2) : y;
		await hand(Array.from({ length: 9 }, (_, i) => [x + dx + i * 5, at] as [number, number])); await frames(30);
		return strokes().filter(s => !ids.has(s.id)).map(s => s.id).join();
	},
	old: (): string => { const [x, y] = middle(), far = (s: InkStroke) => { const [a, b] = points(s)[0]!; return Math.hypot(a - x, b - y); }; return strokes().filter(s => s.id.startsWith("put-")).sort((a, b) => far(a) - far(b))[0]!.id; },
	lasso: async (id: string, dy: number) => {
		const p = points(byId(id)), xs = p.map(q => q[0]), ys = p.map(q => q[1]), [x0, x1, y0, y1] = [Math.min(...xs) - 8, Math.max(...xs) + 8, Math.min(...ys) - 8, Math.max(...ys) + 8], grip = p[p.length >> 1]!, loop: [number, number][] = [];
		Ink.setInlineLassoMode(true); await frames(4);
		for (const [a, b, c, d] of [[x0, y0, x1, y0], [x1, y0, x1, y1], [x1, y1, x0, y1], [x0, y1, x0, y0]] as const) for (let i = 0; i < 8; i++) loop.push([a + (c - a) * i / 8, b + (d - b) * i / 8]);
		await hand(loop);
		const took = [...O().selection.strokeIds].length;
		await hand(Array.from({ length: 13 }, (_, i) => [grip[0], grip[1] + dy * i / 12] as [number, number]));
		Ink.setInlineLassoMode(false); await frames(60);
		const now = points(byId(id));
		return { took, off: r2(now[0]![1] - p[0]![1] - dy), ink: room.painted!(x0, y0 + dy, x1, y1 + dy) };
	},
	stood: (): Record<string, number> => { const px = (room.read!() as Read).px, y = zero(); return Object.fromEntries(strokes().map(s => [s.id, r2((points(s)[0]![1] - y) / px)])); },
	beside: async (id: string, as?: { line: number; ink: string }) => {
		if (as) await room.bring!(as.line, 200);
		return besides(points(byId(id))[0]!, as);
	},
	ties: (): Record<string, [number, number] | null> => Object.fromEntries(JSON.parse(room.file!()).strokes.map((s: any) => [s.id, s.lineAnchor ? [s.lineAnchor.line, r2(s.lineAnchor.top)] : null])),
	canUndo: () => V().dispatch({ effects: StateEffect.appendConfig.of(history()) }),
	undo: async () => { undo(V()); await frames(40); return look(); },
	fromOutside: async (line: number) => { V().dispatch({ changes: { from: V().state.doc.line(line).from, insert: "A line more\n" } }); await frames(40); return look(); },
	typeAbove: async (line: number) => { V().dispatch({ changes: { from: V().state.doc.line(line).from, insert: "A line more\n" }, userEvent: "input.type" }); await frames(40); return look(); },
	autoAttach: (on: boolean) => setAutoAttach(on),
	besideText: (): number => pane().left + 12 - middle()[0],
	attached: (): number[] => (Ink.inlineInk.attachments(PATH) as any[]).map(a => V().state.doc.lineAt(a.target.from).number),
	caret: async (line: number) => {
		const theirs = ViewPlugin.fromClass(class { constructor(public v: EditorView) {} update() { this.v.requestMeasure({ key: theirs, read: () => { reads.push(where()); return null; } }); } });
		V().dispatch({ effects: StateEffect.appendConfig.of([drawSelection(), theirs, EditorView.updateListener.of(() => { reads.push(where()); })]) });
		V().focus(); V().dispatch({ selection: { anchor: V().state.doc.line(line).from + 6 } }); await frames(20);
	},
	lineText: (line: number): string => V().state.doc.line(line).text,
	composing: (): boolean => V().composing,
	letter: async (line: number) => { V().dispatch({ changes: { from: V().state.doc.line(line).to, insert: "x" }, userEvent: "input.type" }); await frames(20); },
	select: async (from: number, to = from) => { const at = (n: number): number => V().state.doc.line(n).from + 3; V().dispatch({ selection: { anchor: at(from), head: at(to) } }); await frames(20); },
	caretOff: () => { const head = V().state.selection.main.head, at = V().domAtPos(head), r = document.createRange(); r.setStart(at.node, at.offset); r.setEnd(at.node, at.offset); const c = box(document.querySelector(".cm-cursor-primary")!), t = r.getBoundingClientRect(); return [r2(c.left - t.left), r2(c.top + c.height / 2 - t.top - t.height / 2)]; },
	watch: () => {
		writes = []; events = []; reads = []; moved = []; times = []; touched = []; lands = []; turns = []; framed = 0; ended = null;
		const s = V().scrollDOM, o = O(), own = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop")!;
		if (!(window as any).watching) {
			(window as any).watching = true;
			Object.defineProperty(Element.prototype, "scrollTop", { ...own, set(v: number) { if (this === V().scrollDOM) writes.push({ by: (new Error().stack ?? "").split("\n")[2]?.trim().split(" ")[1] ?? "", to: v }); own.set!.call(this, v); } });
			s.addEventListener("scroll", () => events.push([s.scrollLeft, s.scrollTop, times.length]));
			for (const type of ["blur", "focus"]) V().contentDOM.addEventListener(type, () => touched.push(type));
			seen = new MutationObserver(l => moved.push(...l)); seen.observe(o.panSizer(), { attributes: true, attributeOldValue: true, attributeFilter: ["style"] });
			const real = o.measureOutOfPane; if (real) o.measureOutOfPane = function (...a: unknown[]) { const t = performance.now(); try { return real.apply(this, a); } finally { times.push(r2(performance.now() - t)); } };
			const land = o.commitCameraScale, turn = o.wheelZoom;
			o.commitCameraScale = function (...a: unknown[]) {
				lands.push(elsewhere());
				if (turns.length > (ended?.turn ?? 0)) ended = { turn: turns.length, ms: r2(performance.now() - turns.at(-1)!), frame: framed === turns.length };
				return land.apply(this, a);
			};
			o.wheelZoom = function (...a: unknown[]) { const n = turns.push(performance.now()), done = turn.apply(this, a); requestAnimationFrame(() => { framed = n; }); return done; };
		}
		V().requestMeasure({ read: () => { reads.push(where()); return null; } });
	},
	watched: () => {
		const moments = elsewhere();
		return { writes: writes.map(w => ({ ...w })), events, reads, touched, times, moments, ended, before: lands[0] ?? moments, landings: lands.map((n, i) => (lands[i + 1] ?? moments) - n), stops: turns.slice(1).filter((t, i) => t - turns[i]! >= WHEEL_ZOOM_QUIET_MS).length };
	},
	watchPaint: async () => {
		const o = O(), text = V().contentDOM, all: NonNullable<typeof reel> = reel = [], mark = document.body.appendChild(document.createElement("i"));
		const each = new ResizeObserver(() => { const b = box(text); all.push({ live: !!o.pinchPreview, k: o.pinchScaleNow, at: [b.left, b.top], wide: b.width }); });
		const pump = (): void => {
			if (reel !== all) { each.disconnect(); mark.remove(); return; }
			mark.style.width = `${1 + all.length % 2}px`; requestAnimationFrame(pump);
		};
		mark.style.cssText = "position:fixed;left:-99px;top:0;width:1px;height:1px;display:block";
		each.observe(mark); requestAnimationFrame(pump);
		await frames(3);
	},
	paintedToRest: () => {
		const all = reel!, end = all.at(-1)!, live = all.map(f => f.live).lastIndexOf(true), first = live < 0 ? all.findIndex(f => f.k !== all[0]!.k) : live + 1, by = (f: { at: [number, number] }): [number, number] => [r2(f.at[0] - end.at[0]), r2(f.at[1] - end.at[1])];
		reel = null;
		const shown = first < 0 ? [] : all.slice(first), offs = shown.map(by), most = (i: 0 | 1): number => Math.max(...offs.map(o => Math.abs(o[i])));
		return { still: Math.max(0, all.findIndex(f => f.live || f.k !== all[0]!.k)), frames: offs.length, most: [most(0), most(1)], off: offs.map((o, i) => [i, ...o]).filter(([, x, y]) => Math.abs(x!) > 1 || Math.abs(y!) > 1).slice(0, 4), otherZoom: shown.filter(f => Math.abs(f.k - end.k) >= 1e-9).length, before: first > 0 ? by(all[first - 1]!) : null, lastLive: live < 0 ? null : Math.round(end.k * all[live]!.wide / end.wide * 1e5) / 1e5 };
	},
	rest0: () => { const o = O(), s = V().scrollDOM; return { style: o.panSizer().style.cssText.replace(/transform: [^;]*;/, "").trim(), own: ["scrollTop", "scrollLeft"].filter(n => Object.getOwnPropertyDescriptor(s, n)), hold: !!o.measureHold, entries: ["measure", "requestMeasure"].filter(n => Object.getOwnPropertyDescriptor(V(), n)), selection: V().state.selection.main.head, focus: V().hasFocus }; },
	breakMeasure: () => { const vs = (V() as any).viewState, real = vs.measure, home = where(); vs.measure = function (v: unknown) { if (where() !== home) { (window as any).broke = ((window as any).broke ?? 0) + 1; throw new Error("planted"); } return real.call(this, v); }; return () => {}; },
	mendMeasure: () => { delete (V() as any).viewState.measure; return (window as any).broke ?? 0; },
	askInUpdate: async () => {
		let said: unknown = "not asked";
		V().dispatch({ effects: StateEffect.appendConfig.of(ViewPlugin.fromClass(class { update() { if (said === "not asked") said = O().measureOutOfPane?.(); } })) });
		V().dispatch({}); await frame();
		return { said, heights: look().heights };
	},
	away: async (on: boolean) => { document.querySelector<HTMLElement>(".view-content")!.style.cssText = on ? "position:absolute;left:-4000px;top:0" : ""; await frames(10); },
	penInZoom: async (k: number) => {
		const o = O(), router = o.router, [x, y] = middle(), ids = new Set(strokes().map(s => s.id));
		await penDown(k);
		const said = o.measureOutOfPane?.(), down = (moved.push(...(seen?.takeRecords() ?? [])), moved.filter(m => /translate:/.test(m.oldValue ?? "")).length);
		pointer("pointerup", x + 40, y, false); router.touchPos.clear(); router.cb.onAllContactsLifted(); await frames(60);
		return { id: strokes().filter(s => !ids.has(s.id)).map(s => s.id).join(), down, said };
	},
	penThenClose: async (k: number) => {
		const ids = new Set(strokes().map(s => s.id));
		await penDown(k);
		const now = besides(middle()), heights = look().heights;
		await room.openAgain!();
		return { id: strokes().filter(s => !ids.has(s.id)).map(s => s.id).join(), now, heights };
	},
	second: async () => {
		(window as any).main = O();
		const el = document.body.appendChild(document.createElement("div")); el.className = "markdown-source-view mod-cm6"; el.style.cssText = "position:absolute;left:20px;top:760px;width:900px;height:180px;overflow:hidden";
		const v = new EditorView({ parent: el, state: EditorState.create({ doc: V().state.doc, extensions: [EditorView.lineWrapping, editorInfoField.init(() => ({ app: { commands: { executeCommandById: () => false }, vault: { getConfig: () => false } }, file: { path: PATH }, editor: {} }) as any), Ink.inkOverlayExtension()] }) });
		(window as any).secondView = v; await frames(60);
	},
	secondLook: () => { const v = (window as any).secondView as EditorView, c = box(v.contentDOM); return JSON.stringify([c.left, c.top, c.width, c.height, v.scrollDOM.scrollLeft, v.scrollDOM.scrollTop, [...v.contentDOM.querySelectorAll(".cm-line")].map(l => box(l).top)]); },
});
