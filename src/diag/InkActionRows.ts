import { diagnosticsEnabled } from "./DiagSwitch";
import { tr } from "../inline/InlinePenRouterTrace";

export const PEN_CONTACT_ROW = "pen-contact";
export const LASSO_ROW = "lasso";
export const INK_HISTORY_ROW = "ink-history";
export const ZOOM_ROW = "zoom";
export const TOOLBAR_PRESS_ROW = "toolbar-press";
export const PIN_DROP_ROW = "pin-drop";

export interface RowBox {
	x: number;
	y: number;
	width: number;
	height: number;
}

export interface InkCountHost {
	filePath(): string | null;
	readonly paintedStrokeCount: number;
	readonly paintedPath: string | null;
}

export interface InkCountStore {
	strokes(path: string): readonly unknown[];
}

export interface SelectionHost extends InkCountHost {
	readonly selection: { readonly revision: number; readonly size: number; readonly strokeIds: string[] };
}

export const n1 = (v: number): string => (Number.isFinite(v) ? String(Math.round(v * 10) / 10) : "?");

function row(type: string, note: string): void {
	try {
		tr(type, null, note);
	} catch {
		/* empty */
	}
}

export function boxNote(b: RowBox | null | undefined): string {
	return b ? `box x=${n1(b.x)} y=${n1(b.y)} w=${n1(b.width)} h=${n1(b.height)}` : "box none";
}

export function countsNote(o: InkCountHost, store: InkCountStore): string {
	let stored = "?";
	let painted = "?";
	try {
		const path = o.filePath();
		if (path) {
			stored = String(store.strokes(path).length);
			if (o.paintedPath === path && o.paintedStrokeCount >= 0) painted = String(o.paintedStrokeCount);
		}
	} catch {
		/* empty */
	}
	return `; store=${stored} painted=${painted}`;
}

export function traceLasso(o: InkCountHost, store: InkCountStore, what: string): void {
	if (!diagnosticsEnabled()) return;
	row(LASSO_ROW, what + countsNote(o, store));
}

const shownSelection = new WeakMap<object, { revision: number; ids: Set<string> }>();

export function traceSelectionChange(o: SelectionHost, store: InkCountStore, box: RowBox | null): void {
	if (!diagnosticsEnabled()) return;
	const sel = o.selection;
	const last = shownSelection.get(o);
	if (last && last.revision === sel.revision) return;
	const ids = sel.strokeIds;
	const same = last ? last.ids.size === ids.length && ids.every((id) => last.ids.has(id)) && sel.size === ids.length : sel.size === 0;
	shownSelection.set(o, { revision: sel.revision, ids: new Set(ids) });
	if (same) return;
	if (sel.size === 0) {
		traceLasso(o, store, `clear: was ${last ? last.ids.size : 0} strokes`);
		return;
	}
	const other = sel.size - ids.length;
	traceLasso(o, store, `select: ${ids.length} strokes${other > 0 ? ` and ${other} other` : ""}, ${boxNote(box)}`);
}

export function transformKind(scale: number, angle: number): "size" | "turn" | "size+turn" {
	return angle !== 0 ? (scale !== 1 ? "size+turn" : "turn") : "size";
}

export interface HistoryOpLike {
	type: string;
	strokes?: readonly unknown[];
	strokeIds?: readonly unknown[];
	removed?: readonly unknown[];
	inserted?: readonly unknown[];
}

function opStrokes(op: HistoryOpLike): number {
	if (op.strokeIds) return op.strokeIds.length;
	if (op.strokes) return op.strokes.length;
	return (op.removed?.length ?? 0) + (op.inserted?.length ?? 0);
}

export function historyKind(t: { isUserEvent(event: string): boolean }): "undo" | "redo" | "other" {
	return t.isUserEvent("undo") ? "undo" : t.isUserEvent("redo") ? "redo" : "other";
}

export function traceHistoryStep(
	o: InkCountHost,
	store: InkCountStore,
	kind: "undo" | "redo" | "other",
	ops: readonly HistoryOpLike[],
	spent = false
): void {
	if (!diagnosticsEnabled() || ops.length === 0) return;
	const kinds = [...new Set(ops.map((op) => op.type))].join("+");
	const strokes = ops.reduce((sum, op) => sum + opStrokes(op), 0);
	row(INK_HISTORY_ROW, `${kind}: ${kinds}, ${strokes} strokes${spent ? ", spent (none applied)" : ""}${countsNote(o, store)}`);
}

export type ZoomSource = "bar" | "wheel" | "touchpad" | "pinch";

let zoomVia: ZoomSource | null = null;
const gestureVia = new WeakMap<object, ZoomSource>();

export function withZoomSource<T>(via: ZoomSource, run: () => T): T {
	const before = zoomVia;
	zoomVia = via;
	try {
		return run();
	} finally {
		zoomVia = before;
	}
}

export function noteZoomGesture(o: object, via: ZoomSource): void {
	if (!diagnosticsEnabled()) return;
	gestureVia.set(o, via);
}

const pct = (k: number): string => (Number.isFinite(k) ? `${(k * 100).toFixed(1)}%` : "?");

export function traceZoom(o: InkCountHost, store: InkCountStore, from: number, to: number, gesture: boolean): void {
	if (!diagnosticsEnabled() || from === to) return;
	const via = zoomVia ?? (gesture ? gestureVia.get(o) ?? "pinch or wheel" : "other");
	row(ZOOM_ROW, `from ${pct(from)} to ${pct(to)}, via ${via}${countsNote(o, store)}`);
}

export function traceToolbarPress(name: string): void {
	if (!diagnosticsEnabled()) return;
	row(TOOLBAR_PRESS_ROW, name);
}

export type BlockFrame = { left: number; top: number; right: number; bottom: number; locked: boolean };

export function tracePenContact(took: string, button: string, infinite: boolean, x: number, y: number, frames: readonly BlockFrame[]): void {
	const drawn = frames.map((f) => ` [block l=${n1(f.left)} t=${n1(f.top)} r=${n1(f.right)} b=${n1(f.bottom)} ${f.locked ? "locked" : "open"}]`);
	row(PEN_CONTACT_ROW, `took=${took} button=${button} infinite=${infinite ? "on" : "off"} x=${n1(x)} y=${n1(y)}${drawn.join("")}`);
}

export type PinDropEnd =
	| "hooked" | "same words" | "no text" | "not asked" | "no place read" | "note changed" | "not written" | "no signature" | "forgotten"
	| "cancelled" | "not moved" | "never lifted" | "reset";

export function tracePinDrop(held: boolean, kept: boolean, end: PinDropEnd, target?: { kind: string; from: number; to: number }): void {
	if (!diagnosticsEnabled()) return;
	const read = target ? `, ${target.kind} ${target.from}-${target.to}` : "";
	row(PIN_DROP_ROW, `${held ? "held" : "at rest"}, ${kept ? "kept, then " : ""}${end}${read}`);
}
