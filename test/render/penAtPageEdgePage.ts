import { StateEffect } from "@codemirror/state";
import { Decoration, EditorView, WidgetType } from "@codemirror/view";
import "./marginsInPinchPage";
import { computeBBox, type InkStroke } from "../../src/ink/Stroke";
import { inlineInk, instances, setShapeSnap } from "../../src/inline/InkOverlay";
import { canGrow } from "../../src/inline/PageUnderPen";
import { parsePage, serializePage, type PageData } from "../../src/model/PageData";

export type Edge = "top" | "left" | "right" | "bottom";
type At = [number, number];
export interface Way { left?: number; top?: number; by?: number[]; higher?: number[] }
export type When = "still" | "over";
export interface Painted { points: number; seen: number; painted: number }
export interface Across {
	line: At[];
	lift: At;
	within: At;
	edges: Record<Edge, number> | null;
	landedFoot: number | null;
	scrolled: At;
	went: At;
	grown: number;
	grows: boolean;
	row: { before: number; after: number; went: number };
	long: { line: number; pen: number };
	overflowX: string;
	strokes: number;
	painted: Painted;
}

const frames = async (n: number): Promise<void> => {
	for (let i = 0; i < n; i++) await new Promise<void>((r) => requestAnimationFrame(() => r()));
};
const overlay = () => [...instances][0]!;

let file = "";
function keep(saved: string | null): void {
	const write = (page: PageData): void => { file = serializePage(page); };
	inlineInk.attachHost({
		readPageId: () => "long-note", claimId: async () => ({ pageId: "long-note" }), notify: () => {},
		loadSidecar: async () => (saved === null ? null : parsePage(saved, "long-note")),
		scheduleSidecar: (_id: string, page: PageData) => write(page), scheduleSidecarNow: async (_id: string, page: PageData) => write(page),
	} as never);
	Object.assign(inlineInk, { attachHost: () => {} });
}
const inFile = (): At[][] => (file ? parsePage(file, "long-note").data.strokes.map((s) => s.points.map((p) => [p.x, p.y] as At)) : []);

let box: HTMLElement | null = null;
async function picture(height: number): Promise<void> {
	const { view } = overlay(), inner = document.createElement("div"), s = view.scrollDOM;
	for (let i = 0; i < 3; i++) {
		s.scrollTop += view.contentDOM.getBoundingClientRect().bottom - s.getBoundingClientRect().bottom + 200;
		await frames(20);
	}
	inner.style.height = `${height}px`;
	box = inner;
	class Picture extends WidgetType {
		override get estimatedHeight(): number { return 100; }
		toDOM(): HTMLElement { const wrap = document.createElement("div"); wrap.appendChild(inner); return wrap; }
	}
	const at = view.state.doc.line(view.state.doc.lines).from;
	view.dispatch({ effects: StateEffect.appendConfig.of(EditorView.decorations.of(Decoration.set(Decoration.widget({ widget: new Picture(), block: true, side: -1 }).range(at)))) });
	await frames(20);
}
async function inkPastThePane(): Promise<void> {
	const o = overlay(), path = o.filePath()!;
	const line = (id: string, end: number): InkStroke => {
		const points = Array.from({ length: 9 }, (_, i) => ({ x: end - 64 + i * 8, y: 1000 + i, pressure: 0.5, t: i * 8 }));
		return { id, tool: "pen", color: "#000000", width: 2, points, bbox: computeBBox(points, 2), createdAt: 0 };
	};
	inlineInk.applyAdd(path, [line("past-the-pane", 1296), line("farther", 2100)]);
	o.updateExtent(true);
	await frames(20);
	inlineInk.applyRemove(path, ["farther"]);
	o.updateExtent(true);
	await frames(20);
}

function inkAt(layer: HTMLElement, [x, y]: At): boolean {
	return Array.from(layer.querySelectorAll("canvas")).some((c) => {
		const b = c.getBoundingClientRect(), f = c.width / b.width;
		if (!(c.width > 0 && c.height > 0 && b.width > 0) || c.style.visibility === "hidden") return false;
		const side = Math.max(1, Math.round(10 * f)), { data } = c.getContext("2d")!.getImageData(Math.round((x - 5 - b.left) * f), Math.round((y - 5 - b.top) * f), side, side);
		return data.some((v, i) => i % 4 === 3 && v > 60);
	});
}
async function painted(bring: boolean): Promise<Painted> {
	const o = overlay() as any, s = o.view.scrollDOM as HTMLElement, line = inlineInk.strokes(o.filePath()).at(-1)!, pane = s.getBoundingClientRect();
	const places = (): At[] => {
		const r = o.container.getBoundingClientRect(), dy = Number(o.lineAnchors.dyOf(line)) || 0;
		return line.points.map((p) => {
			const at = o.camera.worldToScreen(p.x, p.y + dy);
			return [r.left + at.x * o.cssScale + o.inkInputPanX(), r.top + at.y * o.cssScale + o.inkInputPanY()];
		});
	};
	for (let i = 0; bring && i < 3; i++) {
		const ys = places().map((p) => p[1]);
		s.scrollTop += ((Math.min(...ys) + Math.max(...ys)) / 2 - (pane.top + pane.bottom) / 2) / o.cssScale;
		await frames(40);
	}
	const seen = places().filter(([x, y]) => x > pane.left + 6 && x < pane.right - 18 && y > pane.top + 6 && y < pane.bottom - 6);
	return { points: line.points.length, seen: seen.length, painted: seen.filter((p) => inkAt(o.container, p)).length };
}

function pen(type: string, [x, y]: At, buttons: number, el: Element = overlay().view.scrollDOM): void {
	el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: "pen", pointerId: 83, isPrimary: true, clientX: x, clientY: y, buttons, pressure: buttons ? 0.5 : 0 }));
}
async function down(at: At): Promise<void> {
	const el = document.elementFromPoint(...at) ?? overlay().view.contentDOM;
	pen("pointermove", at, 0, el);
	await frames(1);
	pen("pointerdown", at, 1, el);
}

async function across(edge: Edge, to: Way, past: boolean, atFoot = false, when?: When): Promise<Across> {
	setShapeSnap(false);
	const o = overlay(), s = o.view.scrollDOM, k = o.scale, up = edge === "top" || edge === "bottom", axis = up ? 1 : 0;
	const text = (): At => { const r = o.view.contentDOM.getBoundingClientRect(); return [r.left, r.top]; };
	const lastRow = (): number => Array.from(o.view.contentDOM.querySelectorAll(".cm-line")).at(-1)!.getBoundingClientRect().bottom;
	const sheet = () => s.querySelector(".handwriting-regular-page")?.getBoundingClientRect() ?? null;
	const r = s.getBoundingClientRect(), pane = { left: r.left, right: r.left + (s.clientWidth * r.width) / s.offsetWidth, top: r.top, bottom: r.top + (s.clientHeight * r.height) / s.offsetHeight };
	const strokes = inFile().length, rest: At = [(pane.left + pane.right) / 2 - 100, pane.top + 300], textThen = text();
	const written = async (n: number): Promise<void> => { for (let i = 0; i < 120 && inFile().length < n; i++) await frames(1); };
	await down(rest);
	for (let i = 1; i <= 3; i++) {
		pen("pointermove", [rest[0] + 6 * i, rest[1]], 1);
		await frames(1);
	}
	pen("pointerup", [rest[0] + 18, rest[1]], 0);
	await written(strokes + 1);
	await frames(when === "still" ? 10 : 30);
	if (when === "over") {
		for (let i = 0; i < 900 && canGrow(o); i++) await frames(1);
		await frames(6);
	}
	const known = inFile().at(-1)![0]!;
	const before = sheet(), text0 = text(), from: At = [(pane.left + pane.right) / 2, atFoot ? before!.bottom - 60 : pane.top + 420];
	const at = (i: number, v: number): At => (up ? [from[0] + i, v] : [v, from[1] + i]);
	const across0 = from[axis], high = o.view.contentDOM.getBoundingClientRect().height;

	await down(from);
	const grows = canGrow(o), under = (from[1] - lastRow()) / k;
	for (let i = 1; i <= 3; i++) {
		pen("pointermove", at(3 * i, across0), 1);
		await frames(1);
	}
	let scrolled: At = [Infinity, Infinity], went: At = [0, 0], grown = 0, rowWent = 0, byHand = 0;
	const acts: [grow: number, by: number][] = [...(to.higher ?? []).map((v): [number, number] => [v, 0]), ...(to.by ?? []).map((v): [number, number] => [0, v])];
	for (const [grow, by] of acts.length ? acts : [[0, 0] as const]) {
		const was: At = [s.scrollLeft, s.scrollTop], layer: At = [o.band!.left, o.band!.top], row = lastRow(), corner = text()[1];
		if (grow) {
			box!.style.height = `${Number.parseFloat(box!.style.height) + grow}px`;
			o.view.requestMeasure();
		} else if (up) s.scrollTop += by; else s.scrollLeft += by;
		if (to.left !== undefined) s.scrollLeft = to.left;
		if (to.top !== undefined) s.scrollTop = to.top;
		await frames(6);
		if (grow) rowWent += (lastRow() - row) / k; else byHand += (text()[1] - corner) / k;
		const step: At = [s.scrollLeft - was[0], s.scrollTop - was[1]], higher = (o.view.contentDOM.getBoundingClientRect().height - high) / k;
		if (Math.abs(higher) > Math.abs(grown)) grown = higher;
		if (Math.abs(step[axis]) >= Math.abs(scrolled[axis])) continue;
		scrolled = step;
		went = [o.band!.left - layer[0], o.band!.top - layer[1]];
	}
	const overflowX = getComputedStyle(s).overflowX, now = sheet(), text1 = text(), sign = edge === "right" || edge === "bottom" ? 1 : -1;
	const end = atFoot ? before!.bottom + 60 : past ? now![edge] + 60 * sign : pane[edge] - 20 * sign, steps = Math.ceil(Math.abs(end - across0) / 8);
	let last = from, within = from;
	for (let i = 1; i <= steps; i++) {
		last = at(9 + 3 * i, across0 + ((end - across0) * i) / steps);
		if (!now || (now[edge] - last[axis]) * sign >= 8) within = last;
		pen("pointermove", last, 1);
		await frames(1);
	}
	pen("pointerup", last, 0);
	await frames(30);
	const lifted = await painted(false);
	await written(strokes + 2);

	const all = inFile(), line = all.at(-1) ?? [], first = line[0]?.[1] ?? NaN;
	const px = (p: At, corner: At): At => [0, 1].map((a) => known[a]! + (p[a]! - corner[a]! - rest[a]! + textThen[a]!) / k) as At;
	const near = before && px([before.left, before.top], text0), far = before && px([before.right, before.bottom], text0);
	return {
		line, lift: px(last, text1), within: px(within, text1),
		edges: near && far ? { left: near[0], top: near[1], right: far[0], bottom: far[1] } : null,
		landedFoot: before && px([before.left, before.bottom], text1)[1],
		grows, row: { before: under, after: first - px([0, lastRow()], text())[1], went: rowWent }, long: { line: (line.at(-1)?.[1] ?? NaN) - first, pen: (last[1] - from[1]) / k - byHand },
		scrolled, went, grown, overflowX, strokes: all.length, painted: lifted,
	};
}

const pageEdge = { keep, saved: () => file, picture, inkPastThePane, across, painted };
export type PageEdgeApi = typeof pageEdge;
(window as unknown as { pageEdge: PageEdgeApi }).pageEdge = pageEdge;
