import { StateEffect, StateField } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, type DecorationSet } from "@codemirror/view";
import "./marginsInPinchPage";
import { apart, marks, taken, type At, type Taken } from "./contactRoad";
import type { InkStroke } from "../../src/ink/Stroke";
import { getEraserRadiusPx, inlineInk, instances, setShapeSnap } from "../../src/inline/InkOverlay";
import { setMouseInk } from "../../src/inline/MouseInk";
import { setTipMode } from "../../src/inline/TipMode";

export interface Act { by?: number; left?: number; higher?: number; typed?: number; opens?: boolean; id?: boolean }
export interface Cell {
	k: number; acts: Act[]; tool?: "pen" | "mouse" | "eraser" | "loop" | "drag";
	glide?: boolean;
	long?: boolean;
	first?: boolean;
	later?: boolean;
	box?: boolean;
	fromRight?: number;
	atLeft?: boolean;
}
export interface Got extends Taken {
	scrolled: At; went: At;
	off: number;
	step: number;
	beside: number;
	wet: [seen: number, painted: number]; lifted: [seen: number, painted: number];
	hover: number;
}

const margins = (window as any).margins as { mount(m: object): Promise<unknown>; bar(k: number): Promise<unknown>; wheel(dx: number, n: number): Promise<unknown> };
const frames = async (n: number): Promise<void> => { for (let i = 0; i < n; i++) await new Promise<void>((r) => requestAnimationFrame(() => r())); };
const overlay = (): any => [...instances][0]!;

function painted(places: At[], pane: DOMRect, layer: HTMLElement): [number, number] {
	const seen = places.filter(([x, y]) => x > pane.left + 6 && x < pane.right - 18 && y > pane.top + 6 && y < pane.bottom - 6);
	const ink = ([x, y]: At): boolean => Array.from(layer.querySelectorAll("canvas")).some((c) => {
		const b = c.getBoundingClientRect(), f = c.width / b.width;
		if (!(c.width > 0 && c.height > 0 && b.width > 0) || c.style.visibility === "hidden") return false;
		const side = Math.max(1, Math.round(10 * f)), { data } = c.getContext("2d")!.getImageData(Math.round((x - 5 - b.left) * f), Math.round((y - 5 - b.top) * f), side, side);
		return data.some((v, i) => i % 4 === 3 && v > 60);
	});
	return [seen.length, seen.filter(ink).length];
}

const ROW = 26, FRONT = "---\ntitle: The market\n---\n";
function showProperties(view: EditorView): void {
	const hidden = (text: string): DecorationSet => Decoration.set(Decoration.replace({ block: true }).range(0, text.indexOf("\n---\n") + 4));
	view.dispatch({ changes: { from: 0, insert: FRONT } });
	view.dispatch({ effects: StateEffect.appendConfig.of(StateField.define<DecorationSet>({
		create: (state) => hidden(state.doc.sliceString(0, 200)), update: (d, tr) => (tr.docChanged ? hidden(tr.state.doc.sliceString(0, 200)) : d), provide: (f) => EditorView.decorations.from(f) })) });
	const box = document.createElement("div"), sizer = view.scrollDOM.querySelector(".cm-sizer")!;
	box.className = "metadata-container";
	sizer.insertBefore(box, sizer.firstChild);
	addRow(view, "title");
}
function addRow(view: EditorView, name: string): void {
	const row = view.scrollDOM.querySelector(".metadata-container")!.appendChild(document.createElement("div"));
	row.className = "metadata-property";
	row.dataset.propertyKey = name;
	row.style.cssText = `display:block;height:${ROW}px`;
}

function withoutId(box: boolean): (view: EditorView) => string {
	let id: string | null = null;
	inlineInk.attachHost({ readPageId: () => id, claimId: async (_path: string, want: string) => ({ pageId: (id = want) }), loadSidecar: async () => null, scheduleSidecar: () => {}, scheduleSidecarNow: async () => {}, notify: () => {} } as never);
	Object.assign(inlineInk, { attachHost: () => {} });
	return (view) => {
		if (!id) throw new Error("premise: the note's id was asked for");
		const line = `handwriting-page-id: ${id}\n`, insert = box ? line : `---\n${line}---\n`;
		view.dispatch({ changes: { from: box ? 4 : 0, insert } });
		if (box) addRow(view, "handwriting-page-id");
		return insert;
	};
}

const SAY = "Crates come up the steps two at a time, somebody counts them aloud, and the ice under the fish has already begun to run. ";

async function run(c: Cell): Promise<Got> {
	const tool = c.tool ?? "pen", picks = tool === "eraser" || tool === "loop";
	setShapeSnap(false); setMouseInk(tool === "mouse"); setTipMode("nib");
	const writeId = c.acts.some((a) => a.id) ? withoutId(!!c.box) : null;
	await margins.mount({ readable: false, canvas: false, paneX: 300, paneW: 1300, paneH: 840 });
	const o = overlay(), view = o.view as EditorView, s = view.scrollDOM, path = o.filePath() as string;
	if (c.long) {
		s.scrollTop = 0;
		view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: Array.from({ length: 300 }, (_, i) => (i % 2 ? "" : SAY.repeat(1 + ((i * 7) % 11)))).join("\n") } });
		await frames(20);
	}
	if (c.box) { showProperties(view); await frames(20); }
	if (c.k !== 1) await margins.bar(c.k);
	for (const zoomed = performance.now(); c.later && performance.now() - zoomed < 3200;) await frames(1);
	s.scrollTop = c.long ? 6000 : 1800;
	await frames(30);
	if (c.fromRight) await margins.wheel(5000, 2);
	if (c.atLeft) await margins.wheel(-5000, 2);
	const pane = s.getBoundingClientRect(), k = o.pinchScaleNow as number, from: At = [pane.left + (c.fromRight ?? 420), pane.top + 420];
	let line = view.lineBlockAtHeight(from[1] - view.documentTop).from, top = 0;
	const corner = (): At => [view.contentDOM.getBoundingClientRect().left, view.documentTop + view.lineBlockAt(line).top];
	const onPage = (p: At): At => { const [x, y] = corner(); return [(p[0] - x) / k, (p[1] - y + top) / k]; };
	top = view.lineBlockAt(line).top;
	if (picks || tool === "drag") {
		inlineInk.applyAdd(path, marks(30, onPage(from)[1] - 510, 34, 26));
		o.updateExtent(true); o.scheduleRepaint();
		await frames(20);
	}
	const upAt = (px: number): number => view.lineBlockAtHeight(pane.top - view.documentTop - px * k).from;
	let box: HTMLElement | null = null;
	if (c.acts.some((a) => a.higher)) {
		const inner = (box = document.createElement("div"));
		inner.style.height = "400px";
		class Picture extends WidgetType { override get estimatedHeight(): number { return 100; } toDOM(): HTMLElement { const wrap = document.createElement("div"); wrap.appendChild(inner); return wrap; } }
		view.dispatch({ effects: StateEffect.appendConfig.of(EditorView.decorations.of(Decoration.set(Decoration.widget({ widget: new Picture(), block: true, side: -1 }).range(upAt(200))))) });
		await frames(30);
	}
	const open = StateEffect.define<null>();
	if (c.acts.some((a) => a.opens)) {
		const doc = view.state.doc, last = doc.lineAt(upAt(60)).number, folded = Decoration.set(Decoration.replace({ block: true }).range(doc.line(last - 6).from, doc.line(last - 1).to));
		view.dispatch({ effects: StateEffect.appendConfig.of(StateField.define<DecorationSet>({
			create: () => folded, update: (d, tr) => (tr.effects.some((e) => e.is(open)) ? Decoration.none : d.map(tr.changes)), provide: (f) => EditorView.decorations.from(f) })) });
		await frames(30);
	}

	const type = tool === "mouse" ? "mouse" : "pen";
	const send = (el: Element, name: string, [x, y]: At, buttons: number): void => void el.dispatchEvent(new PointerEvent(name, {
		bubbles: true, cancelable: true, pointerType: type, pointerId: 83, isPrimary: true, clientX: x, clientY: y, buttons, button: name === "pointermove" ? -1 : 0, pressure: buttons ? 0.5 : 0 }));
	const down = async (at: At): Promise<void> => {
		const el = document.elementFromPoint(...at) ?? view.contentDOM;
		send(el, "pointermove", at, 0);
		await frames(1);
		send(el, "pointerdown", at, 1);
	};
	const screen = (q: InkStroke): At[] => {
		const r = o.container.getBoundingClientRect(), dy = Number(o.lineAnchors.dyOf(q)) || 0;
		return q.points.map((p) => { const at = o.camera.worldToScreen(p.x, p.y + dy); return [r.left + at.x * o.cssScale + o.inkInputPanX(), r.top + at.y * o.cssScale + o.inkInputPanY()]; });
	};
	if (tool !== "pen" && tool !== "mouse") setTipMode(tool === "eraser" ? "eraser" : "lasso");
	if (tool === "drag") {
		const far = (q: InkStroke): number => { const [x, y] = screen(q)[1]!; return Math.hypot(x - from[0], y - from[1]); };
		const [x, y] = screen(inlineInk.strokes(path).reduce((a, b) => (far(b) < far(a) ? b : a)))[1]!, loop = [[-14, -14], [14, -14], [14, 14], [-14, 14], [-14, -10]].map(([dx, dy]) => [x + dx! * k, y + dy! * k] as At);
		await down(loop[0]!);
		for (const p of loop) { send(s, "pointermove", p, 1); await frames(1); }
		send(s, "pointerup", loop.at(-1)!, 0);
		await frames(20);
		from[0] = x; from[1] = y;
		if (o.selection.strokeIds.length !== 1) throw new Error(`premise: the loop took ${o.selection.strokeIds.length} marks`);
	}
	if (writeId && !c.first) {
		const at: At = [from[0], from[1] - 60];
		await down(at);
		for (let i = 1; i <= 4; i++) { send(s, "pointermove", [at[0] + 8 * i, at[1]], 1); await frames(1); }
		send(s, "pointerup", [at[0] + 32, at[1]], 0);
		await frames(10);
	}
	const was = new Map(inlineInk.strokes(path).map((q) => [q.id, { q: structuredClone(q), dy: Number(o.lineAnchors.dyOf(q)) || 0 }])), chosen = [...o.selection.strokeIds] as string[];

	const road: At[] = [], glass: { p: At; at: At }[] = [];
	let now = from;
	const note = (p: At): void => { road.push(onPage(p)); glass.push({ p, at: corner() }); };
	const move = async (dx: number, dy = 0): Promise<void> => { now = [now[0] + dx, now[1] + dy]; send(s, "pointermove", now, 1); note(now); await frames(1); };
	await down(from);
	top = view.lineBlockAt(line).top;
	note(from);
	const wide = tool === "loop" ? 20 : 12;
	for (let i = 0; i < 5; i++) await move(wide);
	const before: At = [s.scrollLeft, s.scrollTop], stood: At = [o.band.left, o.band.top];
	for (const a of c.acts) {
		if (a.by) s.scrollTop += a.by;
		if (a.left) s.scrollLeft += a.left;
		if (a.higher) { box!.style.height = `${Number.parseFloat(box!.style.height) + a.higher}px`; view.requestMeasure(); }
		if (a.typed) { const insert = "a line of a sync\n".repeat(a.typed); view.dispatch({ changes: { from: 0, insert } }); line += insert.length; }
		if (a.opens) view.dispatch({ effects: open.of(null) });
		if (a.id) {
			if (c.first) void inlineInk.claimNoteId(path);
			line += writeId!(view).length;
		}
		await frames(c.glide ? 1 : 4);
		if (c.glide) await move(wide);
	}
	const scrolled: At = [s.scrollLeft - before[0], s.scrollTop - before[1]], went: At = [o.band.left - stood[0], o.band.top - stood[1]];
	if (tool === "loop") {
		const back = Math.round((now[0] - from[0]) / 20) + 4;
		for (let i = 0; i < 4; i++) await move(20);
		for (let i = 0; i < 8; i++) await move(0, 20);
		for (let i = 0; i < back; i++) await move(-20);
		for (let i = 0; i < 4; i++) await move(0, -20);
	} else for (let i = 0; i < 15; i++) await move(wide);

	const roadNow = (): At[] => { const c1 = corner(); return glass.map(({ p, at }) => [p[0] + c1[0] - at[0], p[1] + c1[1] - at[1]]); };
	const wet = painted(roadNow(), pane, o.container), loop = tool === "loop" ? o.lassoPts.map((p: { x: number; y: number }) => [p.x, p.y] as At) : null;
	send(s, "pointerup", now, 0);
	await frames(30);
	send(s, "pointermove", now, 0);
	const lie = o.container.getBoundingClientRect(), all = inlineInk.strokes(path), made = all.filter((q) => !was.has(q.id));
	const got: Got = {
		scrolled, went, off: 0, step: 0, beside: 0, wet, lifted: [0, 0], under: 0, missed: 0, others: 0, hover: Math.hypot(o.router.rect.left - lie.left, o.router.rect.top - lie.top),
	};
	if (tool === "pen" || tool === "mouse") {
		if (made.length !== 1) throw new Error(`premise: one line saved, ${made.length}`);
		got.step = made[0]!.points.at(-1)!.y - made[0]!.points[0]!.y;
		got.off = apart(made[0]!.points.map((p) => [p.x, p.y] as At), road);
		got.beside = apart(screen(made[0]!), roadNow()) / k;
		got.lifted = painted(screen(made[0]!), pane, o.container);
	} else if (tool === "drag") {
		const a = was.get(chosen[0]!)!.q.points[0]!, b = all.find((q) => q.id === chosen[0])!.points[0]!, end = road.at(-1)!;
		got.off = Math.hypot(b.x - a.x - end[0] + road[0]![0], b.y - a.y - end[1] + road[0]![1]);
	} else {
		if (loop) got.off = apart(loop, road);
		const left = new Set(all.map((q) => q.id)), picked = new Set<string>(o.selection.strokeIds);
		const places = Array.from(was, ([id, { q, dy }]): [string, At] => [id, [q.points[1]!.x, q.points[1]!.y + dy]]);
		Object.assign(got, taken(places, road, loop ? "loop" : { radius: getEraserRadiusPx() / k }, (id) => (loop ? picked.has(id) : !left.has(id))));
	}
	return got;
}

const pageUnderPen = { run };
export type PageUnderPenApi = typeof pageUnderPen;
(window as unknown as { pageUnderPen: PageUnderPenApi }).pageUnderPen = pageUnderPen;
