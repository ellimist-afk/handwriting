import { StateEffect } from "@codemirror/state";
import { Decoration, EditorView, WidgetType } from "@codemirror/view";
import "./blockColumnWidthPage";
import { blockAt } from "../../src/blocks/BlockHits";
import { changeBlockStrokes } from "../../src/blocks/BlockInkSession";
import { getEraserRadiusPx, inlineInk, instances } from "../../src/inline/InkOverlay";
import { setTipMode } from "../../src/inline/TipMode";
import { parsePage } from "../../src/model/PageData";
import type { BlockColumnApi } from "./blockColumnWidthPage";
import { apart, layerOf, marks, taken, type At, type Layer, type Taken } from "./contactRoad";

export interface Act { by?: number; higher?: number; pen?: number }
export type Tool = "pen" | "eraser" | "loop" | "drag";
export interface Through extends Taken {
	strokes: At[][];
	onNote: number;
	box: { width: number; height: number };
	high: number;
	road: At[];
	unit: number;
	off: number;
	drawn: number;
	behind: number;
	scrolled: number;
	went: number;
	layer: Record<"landing" | "down" | "lift", Layer>;
	hover: number;
}

const api = (): BlockColumnApi => (window as unknown as { blockColumn: BlockColumnApi }).blockColumn;
const frames = async (n: number): Promise<void> => {
	for (let i = 0; i < n; i++) await new Promise<void>((r) => requestAnimationFrame(() => r()));
};
const overlay = (): any => [...instances][0]!;
const saved = () => parsePage(api().bytes(), "block").data;

async function bring(y: number, line?: number): Promise<void> {
	const view = overlay().view as EditorView, s = view.scrollDOM;
	if (line) {
		view.dispatch({ effects: EditorView.scrollIntoView(view.state.doc.line(line).from, { y: "center" }) });
		await frames(20);
	}
	for (let i = 0; i < 3; i++) {
		const l = api().look();
		s.scrollTop += (l.frame!.t - y) / l.k;
		await frames(12);
	}
}

let picture: HTMLElement | null = null;
async function pictureOver(line: number): Promise<void> {
	const view = overlay().view as EditorView, inner = (picture = document.createElement("div"));
	inner.style.height = "400px";
	class Picture extends WidgetType { override get estimatedHeight(): number { return 100; } toDOM(): HTMLElement { const wrap = document.createElement("div"); wrap.appendChild(inner); return wrap; } }
	view.dispatch({ effects: StateEffect.appendConfig.of(EditorView.decorations.of(Decoration.set(Decoration.widget({ widget: new Picture(), block: true, side: -1 }).range(view.state.doc.line(line).from)))) });
	await frames(20);
}

async function fill(): Promise<void> {
	const f = api().look().frame!, hit = blockAt(overlay().view, f.l + 20, f.t + 10)!;
	if (!changeBlockStrokes(hit.pageId, (list) => [...list, ...marks(15, 15, 26, 23, 25)], hit.pen!.page(), 24)) throw new Error("the block took no marks");
	await frames(24);
}

type Sides = [left: number, top: number, right: number, bottom: number];
function shown(): Sides {
	const c = overlay().tail.canvas as HTMLCanvasElement, b = c.getBoundingClientRect(), f = c.width / b.width, { data } = c.getContext("2d")!.getImageData(0, 0, c.width, c.height);
	let [l, t, r, m] = [Infinity, Infinity, -Infinity, -Infinity];
	for (let i = 3; i < data.length; i += 4) if (data[i]! > 60) {
		const x = ((i - 3) / 4) % c.width, y = Math.floor(i / 4 / c.width);
		l = Math.min(l, x); r = Math.max(r, x + 1); t = Math.min(t, y); m = Math.max(m, y + 1);
	}
	return [b.left + l / f, b.top + t / f, b.left + r / f, b.top + m / f];
}
const worst = (a: Sides, b: Sides): number => Math.max(...a.map((v, i) => Math.abs(v - b[i]!)));

async function through(acts: Act[], tool: Tool = "pen"): Promise<Through> {
	const o = overlay(), s = o.view.scrollDOM as HTMLElement, layer = (): number => o.band!.top;
	const rest = s.scrollTop;
	s.scrollTop = 0;
	await frames(12);
	s.scrollTop = rest;
	await frames(12);
	const close = s.scrollTop - layer();
	s.scrollTop += 40;
	await frames(4);
	const behind = s.scrollTop - layer() - close;

	const { frame: box, layout, k } = api().look(), px = layout!.zoom * k;
	const inBlock = ([x, y]: At): At => { const f = api().look().frame!; return [(x - f.l) / px, (y - f.t) / px]; };
	const send = (el: Element, type: string, [x, y]: At, buttons: number): void => void el.dispatchEvent(
		new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: "pen", pointerId: 71, isPrimary: true, clientX: x, clientY: y, buttons, button: type === "pointermove" ? -1 : 0, pressure: buttons ? 0.5 : 0 })
	);
	const down = async (at: At): Promise<void> => {
		const under = document.elementFromPoint(...at) ?? s;
		send(under, "pointermove", at, 0);
		await frames(1);
		send(under, "pointerdown", at, 1);
	};
	const pane = s.getBoundingClientRect(), goes = acts.reduce((n, a) => n + (a.by ?? 0) * k + (a.pen ?? 0), 0), round = tool === "loop" ? 160 : 0;
	const least = Math.max(box!.t + 20 - Math.min(0, goes), pane.top + 40), most = Math.min(box!.b - 20 - round - Math.max(0, goes), pane.bottom - 40 - round);
	const from: At = [box!.l + 60, least < most ? (least + most) / 2 : (box!.t + box!.b) / 2];
	setTipMode(tool === "pen" ? "nib" : tool === "eraser" ? "eraser" : "lasso");
	if (tool === "drag" || tool === "eraser") {
		const [x, y] = inBlock(from), near = saved().strokes.map((q) => q.points[1]!).reduce((a, b) => (Math.hypot(b.x - x, b.y - y) < Math.hypot(a.x - x, a.y - y) ? b : a));
		from[0] += (near.x - x) * px; from[1] += (near.y - y) * px;
	}
	if (tool === "drag") {
		const loop = [[-14, -14], [14, -14], [14, 14], [-14, 14], [-14, -10]].map(([dx, dy]) => [from[0] + dx! * px, from[1] + dy! * px] as At);
		await down(loop[0]!);
		for (const p of loop) { send(s, "pointermove", p, 1); await frames(1); }
		send(s, "pointerup", loop.at(-1)!, 0);
		await frames(20);
		if (o.selection.strokeIds.length !== 1) throw new Error(`premise: the loop took ${o.selection.strokeIds.length} marks`);
	}
	const was = new Map(saved().strokes.map((q) => [q.id, q])), chosen = [...o.selection.strokeIds] as string[], road: At[] = [], wide = tool === "loop" ? 20 : 12;
	let now = from;
	const move = async (dx: number, dy = 0): Promise<void> => { now = [now[0] + dx, now[1] + dy]; send(s, "pointermove", now, 1); road.push(inBlock(now)); await frames(1); };
	await down(from);
	road.push(inBlock(from));
	for (let i = 0; i < 5; i++) await move(wide);
	const at = s.scrollTop, stood = layer(), landing = layerOf(o);
	for (const a of acts) {
		if (a.by) s.scrollTop += a.by;
		if (a.higher) { picture!.style.height = `${Number.parseFloat(picture!.style.height) + a.higher}px`; o.view.requestMeasure(); }
		if (a.pen) now = [now[0], now[1] + a.pen];
		await frames(4);
	}
	const scrolled = s.scrollTop - at, went = layer() - stood, held = layerOf(o);
	if (tool === "loop") {
		const back = Math.round((now[0] - from[0]) / 20) + 4;
		for (let i = 0; i < 4; i++) await move(20);
		for (let i = 0; i < 8; i++) await move(0, 20);
		for (let i = 0; i < back; i++) await move(-20);
		for (let i = 0; i < 4; i++) await move(0, -20);
	} else for (let i = 0; i < 5; i++) await move(wide);
	const f = api().look().frame!, at1 = road.map(([x, y]) => [f.l + x * px, f.t + y * px] as At), xs = at1.map((p) => p[0]), ys = at1.map((p) => p[1]), pressed = tool === "loop" || tool === "drag" ? shown() : null;
	send(s, "pointerup", now, 0);
	await frames(24);
	send(s, "pointermove", now, 0);
	const lie = o.container.getBoundingClientRect(), page = saved(), all = page.strokes, strokes = all.filter((q) => !was.has(q.id)).map((q) => q.points.map((p) => [p.x, p.y] as At));
	const got: Through = {
		strokes, onNote: inlineInk.strokes(o.filePath()!).length, box: page.blockBox!, high: (box!.b - box!.t) / px, road, unit: 1 / layout!.zoom, off: 0,
		drawn: pressed ? worst(pressed, tool === "drag" ? shown() : [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]) : 0, under: 0, missed: 0, others: 0, behind, scrolled, went, layer: { landing, down: held, lift: layerOf(o) },
		hover: Math.hypot(o.router.rect.left - lie.left, o.router.rect.top - lie.top),
	};
	if (tool === "pen") got.off = apart(strokes.flat(), road);
	else if (tool === "drag") {
		const a = was.get(chosen[0]!)!.points[0]!, b = all.find((q) => q.id === chosen[0])!.points[0]!, end = road.at(-1)!;
		got.off = Math.hypot(b.x - a.x - end[0] + road[0]![0], b.y - a.y - end[1] + road[0]![1]);
	} else {
		const left = new Set(all.map((q) => q.id)), picked = new Set<string>(o.selection.strokeIds);
		Object.assign(got, taken(Array.from(was, ([id, q]): [string, At] => [id, [q.points[1]!.x, q.points[1]!.y]]), road, tool === "loop" ? "loop" : { radius: getEraserRadiusPx() / px }, (id) => (tool === "loop" ? picked.has(id) : !left.has(id))));
	}
	setTipMode("nib");
	return got;
}

const penInBlock = { bring, pictureOver, fill, through };
export type PenInBlockApi = typeof penInBlock;
(window as unknown as { penInBlock: PenInBlockApi }).penInBlock = penInBlock;
