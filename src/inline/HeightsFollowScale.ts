import { ViewPlugin, type EditorView } from "@codemirror/view";
import { diagnosticsEnabled } from "../diag/DiagSwitch";
import { scrollProbeExtent } from "./ScrollProbe";

interface HeightNode { length: number; height: number; outdated?: boolean; collapsed?: number; widgetHeight?: number; spaceAbove?: number; deco?: { widget?: { estimatedHeight?: number } | null } | null; left?: HeightNode; right?: HeightNode }
type Parts = readonly { from: number; to: number }[];
interface HeightState { scaleY: number; contentDOMWidth: number; viewports: Parts; heightMap: HeightNode; heightOracle?: RowHeight; updateScaler(): unknown; updateViewportLines(): void; getViewport?: (scrolled: number, target: unknown) => unknown; viewportIsAppropriate?: (lines: unknown, scrolled?: number) => boolean }
interface RowHeight { lineHeight: number; lineWrapping?: boolean; refresh: (...now: unknown[]) => unknown }

const isNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const stateOf = (view: EditorView): HeightState | undefined => (view as unknown as { viewState?: HeightState }).viewState;
const watched = new WeakMap<object, PropertyDescriptor>();
const readAt = new WeakMap<HeightNode, { high: number; scale: number; guess: boolean }>();
interface Seen { row: number; width: number; one: number; own: number; low: number; other: boolean; moved: number; left: boolean; drawn: Parts }
interface Known { seen: Seen | undefined; kept: boolean; waits: { was: number; refresh: RowHeight["refresh"] } | undefined; landings: number }
const knownOf = ((heightsOf: WeakMap<HeightState, Known>) => (state: HeightState): Known => {
	let known = heightsOf.get(state);
	if (!known) heightsOf.set(state, known = { seen: undefined, kept: false, waits: undefined, landings: 0 });
	return known;
})(new WeakMap());
export const heightsKept = (view: EditorView): boolean => { const state = stateOf(view); return !!state && knownOf(state).kept; };
const stale = new WeakMap<HeightNode, number>();
const ROW_OFF = 0.02;
const FAR_OFF = 4;
let told = false;
function leftAlone(what: string): void {
	if (told || !diagnosticsEnabled()) return;
	told = true;
	scrollProbeExtent(`the editor's heights do not follow its scale: ${what}`);
}

export function heightsFollowScale(view: EditorView, keeps: () => boolean): void {
	const state = stateOf(view);
	if (state && watched.has(state)) return;
	const field = state && Object.getOwnPropertyDescriptor(state, "scaleY"), was: unknown = field?.value;
	if (!state || !field?.writable || !field.configurable || !isNumber(was) || was <= 0) { leftAlone("its scale is no plain field"); return; }
	watched.set(state, field);
	Object.defineProperty(state, "scaleY", {
		configurable: true, enumerable: true, get: () => was,
		set: (now: number) => {
			watched.delete(state);
			Object.defineProperty(state, "scaleY", { ...field, value: now });
			const known = knownOf(state), by = now / was;
			known.kept = false;
			try {
				if (by === 1) return;
				if (keeps()) { if (multiply(state, by)) keepHeights(view, state, was); return; }
				const row = state.heightOracle, { waits } = known;
				if (row && waits) { known.waits = undefined; row.refresh = waits.refresh; }
				if (Math.abs(by - 1) * view.defaultLineHeight < 1) multiply(state, by);
			} catch (e) { leftAlone(String(e)); }
		},
	});
}

const ROOM = 250;
export function drawBothSides(view: EditorView): void {
	const state = stateOf(view), win = view.dom?.ownerDocument?.defaultView;
	if (!state || !win) return;
	const known = knownOf(state);
	if (!known.landings) {
		const choose = state.getViewport, fits = state.viewportIsAppropriate;
		if (typeof choose !== "function" || typeof fits !== "function" || Object.prototype.hasOwnProperty.call(state, "getViewport") || Object.prototype.hasOwnProperty.call(state, "viewportIsAppropriate")) { leftAlone("no way to choose the lines it draws"); return; }
		state.getViewport = (_, target) => choose.call(state, 0, target);
		state.viewportIsAppropriate = (lines) => fits.call(state, lines, ROOM) && fits.call(state, lines, -ROOM);
	}
	known.landings++;
	win.requestAnimationFrame(() => { win.requestAnimationFrame(() => {
		if (--known.landings) return;
		delete state.getViewport;
		delete state.viewportIsAppropriate;
	}); });
}

export function leaveHeights(view: EditorView): void {
	const state = stateOf(view), field = state && watched.get(state);
	if (!field) return;
	watched.delete(state);
	Object.defineProperty(state, "scaleY", { ...field, value: state.scaleY });
}

function walk(n: HeightNode, from: number, parts: Parts, everyone: boolean, each: (n: HeightNode, inside: boolean) => void): void {
	const inside = parts.some((p) => p.from <= from + n.length && p.to >= from);
	if (!inside && !everyone) return;
	if (n.left && n.right) { walk(n.left, from, parts, everyone, each); walk(n.right, from + n.length - n.right.length, parts, everyone, each); } else each(n, inside);
}
const STILL = 200;
function see(view: EditorView, state: HeightState, now?: "typed" | "stepped"): void {
	const row = state.heightOracle, width = state.contentDOMWidth;
	if (!row) return;
	const known = knownOf(state);
	let was = known.seen;
	const anew = !!was?.row && now !== "stepped" && Math.abs(row.lineHeight - was.row) >= 1;
	if (!was) known.seen = was = { row: 0, width: 0, one: 0, own: 0, low: Infinity, other: width > 0, moved: 0, left: false, drawn: state.viewports };
	if (width > 0 && (width !== was.width || row.lineHeight !== was.row)) {
		const own = view.contentDOM.offsetWidth, scale = width / own, one = row.lineHeight === was.row ? was.one : row.lineHeight / scale;
		if (was.own && now !== "stepped" && Math.abs(one - was.one) > ROW_OFF * (1 + 2 / scale)) was.other = true;
		if (was.own && Math.abs(own - was.own) > 1) { was.moved = performance.now(); was.drawn = state.viewports; }
		Object.assign(was, { row: row.lineHeight, width, one, own, low: Math.min(was.low, row.lineHeight) });
		if (anew) Object.assign(was, { other: false, left: false, low: row.lineHeight });
	}
	if (was.moved && (now || performance.now() - was.moved >= STILL)) {
		walk(state.heightMap, 0, now === "typed" ? state.viewports : [...was.drawn, ...state.viewports], true, (n, read) => { readAt.delete(n); if (read) stale.delete(n); else stale.set(n, n.height / state.scaleY); });
		Object.assign(was, { moved: 0, left: true, drawn: state.viewports });
	} else if (was.left && !was.moved && was.drawn !== state.viewports) {
		walk(state.heightMap, 0, was.drawn = state.viewports, false, (n) => { stale.delete(n); });
	}
}
export const heightsKnown = ViewPlugin.define((view) => {
	const look = (now?: "typed"): void => { const state = stateOf(view); try { if (state) see(view, state, now); } catch (e) { leftAlone(String(e)); } };
	look();
	return { update: (u) => { look(u.docChanged ? "typed" : undefined); } };
});

function nodesOf(state: HeightState): HeightNode[] | string {
	const nodes = [state.heightMap];
	for (let i = 0; i < nodes.length; i++) {
		const n = nodes[i]!;
		if (!isNumber(n?.height) || !isNumber(n.widgetHeight ?? 0) || !isNumber(n.spaceAbove ?? 0)) return "a height is no number";
		if (n.left || n.right) nodes.push(n.left!, n.right!);
	}
	return typeof state.updateScaler === "function" && typeof state.updateViewportLines === "function" ? nodes : "no way to renew the lines it draws";
}
function renew(state: HeightState, nodes: readonly HeightNode[]): void {
	for (let i = nodes.length - 1; i >= 0; i--) {
		const n = nodes[i]!;
		if (n.left && n.right) n.height = n.left.height + n.right.height;
	}
	state.updateScaler();
	state.updateViewportLines();
}

function multiply(state: HeightState, by: number): boolean {
	const nodes = nodesOf(state);
	if (typeof nodes === "string") { leftAlone(nodes); return false; }
	for (const n of nodes) {
		if (n.left) continue;
		n.height *= by;
		if (n.widgetHeight) n.widgetHeight *= by;
		if (n.spaceAbove) n.spaceAbove *= by;
	}
	renew(state, nodes);
	return true;
}

function keepHeights(view: EditorView, state: HeightState, was: number): void {
	const row = state.heightOracle, refresh = row?.refresh;
	if (!row || typeof refresh !== "function" || !isNumber(row.lineHeight) || row.lineHeight <= 0 || !isNumber(state.contentDOMWidth) || !Array.isArray(state.viewports) || !("outdated" in state.heightMap)) { leftAlone("no row of text to go by"); return; }
	const known = knownOf(state);
	if (known.waits) return;
	known.waits = { was, refresh };
	row.refresh = (...now) => {
		const { was } = known.waits!, one = row.lineHeight, wraps = row.lineWrapping, to = state.scaleY, high = one * to / was;
		known.waits = undefined;
		row.refresh = refresh;
		const anew = refresh.apply(row, now);
		const { seen } = known;
		if (!seen) return anew;
		const { other, low } = seen;
		try { see(view, state, "stepped"); } catch (e) { leftAlone(String(e)); return anew; }
		if (anew) Object.assign(seen, { other: false, left: false, low: row.lineHeight });
		if (!anew || other || row.lineWrapping !== wraps || !(Math.abs(row.lineHeight - high) < Math.max(0.1, high / 20))) return anew;
		try {
			const nodes = nodesOf(state);
			if (typeof nodes === "string") return anew;
			for (const n of nodes) if (!n.left && ((n.deco === null && n.length - (n.collapsed ?? 0) >= (wraps ? 20_000 : 4_000)) || !follow(n, was, to, one, row.lineHeight, low))) return anew;
			renew(state, nodes);
		} catch (e) { leftAlone(String(e)); return anew; }
		known.kept = true;
		drawBothSides(view);
		const { docView } = view as unknown as { docView?: { minWidth?: number } };
		if (docView?.minWidth) docView.minWidth = 0;
		queueMicrotask(() => { if (!view.compositionStarted) (view as unknown as { docViewUpdate?(): void }).docViewUpdate?.(); });
		return false;
	};
}
function follow(n: HeightNode, was: number, to: number, one: number, row: number, low: number): boolean {
	if (n.deco === undefined) return n.outdated = true;
	const high = n.height * was / to, old = readAt.get(n), off = old ? Math.abs(high - old.high * was) : Infinity, left = stale.get(n);
	const rows = Math.round(high / one), whole = rows > 0 && Math.abs(high - rows * one) < ROW_OFF * Math.max(1, one / low) * rows;
	const guess = n.height === n.widgetHeight || Math.abs(high - (n.deco?.widget?.estimatedHeight ?? -1)) < 1e-6;
	stale.delete(n);
	if (left !== undefined && !guess && Math.abs(high / was - left) < 1e-6 * (1 + left)) return n.outdated = n.deco === null && (!n.widgetHeight || (whole && n.widgetHeight < n.height));
	if (old && (off < 1e-6 || (!old.guess && old.scale > was && off < Math.max(FAR_OFF, n.deco ? high / one : 0)))) n.height = old.high * to;
	else if (whole) { readAt.delete(n); n.height = rows * row; }
	else readAt.set(n, { high: high / was, scale: Math.min(was, 1), guess });
	return true;
}
