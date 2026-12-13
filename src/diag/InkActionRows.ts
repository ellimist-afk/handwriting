import { diagnosticsEnabled } from "./DiagSwitch";
import { tr } from "../inline/InlinePenRouterTrace";

/** Record row types for a lasso step, an ink undo or redo, a zoom and a toolbar press. */
export const LASSO_ROW = "lasso";
export const INK_HISTORY_ROW = "ink-history";
export const ZOOM_ROW = "zoom";
export const TOOLBAR_PRESS_ROW = "toolbar-press";
export const PIN_DROP_ROW = "pin-drop";

/** A rectangle in note px. */
export interface RowBox {
	x: number;
	y: number;
	width: number;
	height: number;
}

/** The overlay parts the count suffix reads. */
export interface InkCountHost {
	filePath(): string | null;
	readonly paintedStrokeCount: number;
	readonly paintedPath: string | null;
}

/** The store part the count suffix reads. */
export interface InkCountStore {
	strokes(path: string): readonly unknown[];
}

/** The selection parts the select and clear rows read. */
export interface SelectionHost extends InkCountHost {
	readonly selection: { readonly revision: number; readonly size: number; readonly strokeIds: string[] };
}

/** A number for a row: one decimal, `?` when not finite. */
export const n1 = (v: number): string => (Number.isFinite(v) ? String(Math.round(v * 10) / 10) : "?");

function row(type: string, note: string): void {
	try {
		tr(type, null, note);
	} catch {
		// A failed row never reaches the caller.
	}
}

/** `box x= y= w= h=` in note px, one decimal; `box none` when there is none. */
export function boxNote(b: RowBox | null | undefined): string {
	return b ? `box x=${n1(b.x)} y=${n1(b.y)} w=${n1(b.width)} h=${n1(b.height)}` : "box none";
}

/** `; store=N painted=M`: strokes in the store for the open note, and in the last whole paint of it (`?` before one). */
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
		// A read that throws leaves "?".
	}
	return `; store=${stored} painted=${painted}`;
}

/** One lasso row: `what`, then the counts. */
export function traceLasso(o: InkCountHost, store: InkCountStore, what: string): void {
	if (!diagnosticsEnabled()) return;
	row(LASSO_ROW, what + countsNote(o, store));
}

const shownSelection = new WeakMap<object, { revision: number; ids: Set<string> }>();

/** A select or clear row when the selected strokes changed since this overlay's last one, with the box drawn. */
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

/** What a resize or rotate changed: size, turn, or both. */
export function transformKind(scale: number, angle: number): "size" | "turn" | "size+turn" {
	return angle !== 0 ? (scale !== 1 ? "size+turn" : "turn") : "size";
}

/** The ops of one history step the record names: their kind and the strokes they name. */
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

/** Whether a transaction is the editor's undo, its redo, or neither. */
export function historyKind(t: { isUserEvent(event: string): boolean }): "undo" | "redo" | "other" {
	return t.isUserEvent("undo") ? "undo" : t.isUserEvent("redo") ? "redo" : "other";
}

/** One undo or redo step reaching the ink: its kind (undo, redo or other), its ops' kinds, the strokes they name, then the counts. */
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

/** Where a zoom came from. */
export type ZoomSource = "bar" | "wheel" | "touchpad" | "pinch";

let zoomVia: ZoomSource | null = null;
const gestureVia = new WeakMap<object, ZoomSource>();

/** Run a zoom with its source named, for the zoom row its commit writes. */
export function withZoomSource<T>(via: ZoomSource, run: () => T): T {
	const before = zoomVia;
	zoomVia = via;
	try {
		return run();
	} finally {
		zoomVia = before;
	}
}

/** A pinch or wheel run starting on this overlay: its settle's zoom row names it. */
export function noteZoomGesture(o: object, via: ZoomSource): void {
	if (!diagnosticsEnabled()) return;
	gestureVia.set(o, via);
}

const pct = (k: number): string => (Number.isFinite(k) ? `${(k * 100).toFixed(1)}%` : "?");

/** A zoom commit that changed the scale: from, to and the source, then the counts. */
export function traceZoom(o: InkCountHost, store: InkCountStore, from: number, to: number, gesture: boolean): void {
	if (!diagnosticsEnabled() || from === to) return;
	const via = zoomVia ?? (gesture ? gestureVia.get(o) ?? "pinch or wheel" : "other");
	row(ZOOM_ROW, `from ${pct(from)} to ${pct(to)}, via ${via}${countsNote(o, store)}`);
}

/** A toolbar or zoom bar press, by the button's name. */
export function traceToolbarPress(name: string): void {
	if (!diagnosticsEnabled()) return;
	row(TOOLBAR_PRESS_ROW, name);
}

/** Every way a pin drop can end, and every way a pin press can end with no drop. */
export type PinDropEnd =
	| "hooked" | "same words" | "no text" | "not asked" | "no place read" | "note changed" | "not written" | "no signature" | "forgotten"
	| "cancelled" | "not moved" | "never lifted" | "reset";

/** One pin drop, once its end is known: held or at rest when dropped, kept for a held zoom's end or not, the end, and the target read if any. */
export function tracePinDrop(held: boolean, kept: boolean, end: PinDropEnd, target?: { kind: string; from: number; to: number }): void {
	if (!diagnosticsEnabled()) return;
	const read = target ? `, ${target.kind} ${target.from}-${target.to}` : "";
	row(PIN_DROP_ROW, `${held ? "held" : "at rest"}, ${kept ? "kept, then " : ""}${end}${read}`);
}
