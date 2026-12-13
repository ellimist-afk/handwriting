import { invertedEffects } from "@codemirror/commands";
import { Annotation, EditorState, Facet, Prec, StateEffect, Transaction } from "@codemirror/state";
import { EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import type { Extension, Text } from "@codemirror/state";
import { InkStroke, type BBox } from "../ink/Stroke";
import { noteToVisual } from "./ZoomScale";
import { invertAttachStep, type AttachStep } from "./InkAttachments";
import type { StrokeShape } from "./LassoTransform";
import { diagnosticsEnabled, diagnosticsEpoch } from "../diag/DiagSwitch";
import { queueUndoPostObservation, recordUndoObservation, undoTraceIdentityForView } from "../diag/UndoHistoryTrace";

/**
 * Ink operations as CodeMirror history citizens.
 *
 * Obsidian's editor undo IS CodeMirror's history, so the way to make normal
 * Ctrl+Z / Redo cover ink, without a separate Handwriting command and without
 * breaking Markdown undo, is to make every ink operation a history entry in
 * the editor it happened in. Each finished gesture (a stroke, an erase, a
 * lasso move) is dispatched as a doc-less transaction carrying one `inkEffect`;
 * the `invertedEffects` facet below tells the history how to invert it, and
 * from there undo/redo re-dispatch the (inverse) effects in true chronological
 * order, interleaved with text edits exactly the way a user expects "normal
 * undo" to behave.
 *
 * Two rules keep this honest:
 *
 * - **Ops capture their operands.** An add/remove carries the full stroke
 *   objects (and original indices, so z-order survives); a move carries the
 *   id list frozen at gesture end. Undo never consults the live selection,
 *   the exact failure the canvas-era move op was rebuilt to prevent.
 * - **Ops capture their note.** The `path` rides in the op, so an undo pressed
 *   after the pane switched files still acts on the note where the ink lives,
 *   never on whatever happens to be on screen.
 *
 * The original gesture applies its change to the store directly (the wet →
 * committed handoff must not wait a frame), so original dispatches carry the
 * `inkApplied` annotation and the applier skips them. Undo/redo dispatches
 * come from the history without the annotation and are applied. Idempotence
 * is therefore by construction, not by guesswork.
 */

/**
 * The note an op belongs to, by IDENTITY rather than by location.
 *
 * `path` is where the note was when the op was recorded, and an op outlives
 * that: the editor keeps its history across a rename, so an undo pressed
 * afterwards named a path nothing lives at any more. The ink was not
 * restored on the real note, and a note later created at the old name
 * inherited it. The page id does not move when the file does.
 *
 * Live inline ops carry a session-only record token, available before the
 * first durable claim. It follows renames and page-id reassignment without
 * retaining the record or its ink arrays. Removing the record invalidates
 * the token; replay must then skip, even if the path or page id is reused.
 *
 * Both fields are optional for legacy and PDF callers: without a token,
 * resolve the page id when supplied, otherwise use the captured path.
 */
export interface InkOpIdentity {
	historyIdentity?: symbol;
	pageId?: string;
}

/**
 * Where each listed stroke sat, by its neighbours, when it was taken out:
 * `next[i]` the first stroke after it that stayed, `prev[i]` the last one
 * before it, null at either end. Putting a stroke back next to the
 * neighbour it had keeps its depth when another pane has changed the list
 * in between, which a recorded position number does not (it counts strokes
 * that may no longer be there).
 */
export interface InkOpNeighbours {
	next?: (string | null)[];
	prev?: (string | null)[];
}

export type InkOp =
	| ({
			type: "add";
			path: string;
			strokes: InkStroke[];
			/** Insert positions for z-order restore; omitted = append. */
			indices?: number[];
	  } & InkOpIdentity &
			InkOpNeighbours)
	| ({ type: "remove"; path: string; strokes: InkStroke[]; indices: number[] } & InkOpIdentity & InkOpNeighbours)
	/**
	 * `from` is the first point of each listed stroke BEFORE this step, so a
	 * move applies only to strokes that still stand where it expects them: a
	 * move another pane has already undone, or one whose strokes another step
	 * shifted, is not applied a second time or to a part.
	 */
	| ({
			type: "move";
			path: string;
			strokeIds: string[];
			dx: number;
			dy: number;
			from?: Array<{ x: number; y: number }>;
	  } & InkOpIdentity)
	/**
	 * Partial erase (v0.13.13): strokes came out and their surviving pieces
	 * went in, as ONE step. Undo has to put the original back and take the
	 * pieces away together, which neither add nor remove can express alone.
	 * Symmetric by construction: the inverse just swaps the two halves.
	 */
	| ({
			type: "replace";
			path: string;
			removed: InkStroke[];
			removedAt: number[];
			inserted: InkStroke[];
			insertedAt: number[];
	  } & InkOpIdentity)
	/**
	 * A lasso resize or rotate (LassoTransform.ts): each listed stroke's shape (points, width, bbox, line anchor) before and
	 * after, as copies, in the order of `strokeIds`. Applied in place, so ids and stroke objects stay; the inverse swaps the two
	 * halves, so an undo writes the before copy back byte for byte, with no float inverse of a turn.
	 */
	| ({ type: "transform"; path: string; strokeIds: string[]; before: StrokeShape[]; after: StrokeShape[] } & InkOpIdentity)
	/** A recolour: each listed stroke's colour before and after, in the order of `strokeIds`. */
	| ({ type: "recolour"; path: string; strokeIds: string[]; before: string[]; after: string[] } & InkOpIdentity)
	/**
	 * Attach, Change attachment and Detach (InkAttachments.ts): the group's record before and after, null for none, and
	 * the members' stored points moved in the same step when it settles them (Attach by each member's own correction,
	 * Detach by the group's), so nothing shown moves. One step each; the inverse swaps the two records and negates the moves.
	 */
	| ({ path: string } & AttachStep & InkOpIdentity);

/**
 * The history a shape snap leaves behind: TWO steps, not one.
 *
 * The snap commits the clean shape straight to the store, so the freehand
 * the pen actually drew never existed there. Publishing only the `replace`
 * (the shipped behaviour through 1.2.0) therefore recorded a swap whose
 * "before" side was never added by anything: the first undo dutifully put
 * the freehand back, and then there was no second step to press, so the
 * stroke sat in the note un-removable by undo (2026-08-27).
 *
 * Two ops fix it by making the history tell the truth about what happened:
 * the stroke landed, then the snap replaced it. Undo peels them off in
 * order - first back to freehand, then gone - and redo re-lays them the
 * same way.
 */
export function snapHistoryOps(
	path: string,
	freehand: InkStroke,
	snapped: InkStroke[],
	at: number
): InkOp[] {
	return [
		{ type: "add", path, strokes: [freehand], indices: [at] },
		snapReplaceOp(path, freehand, snapped, at),
	];
}

/**
 * The swap itself: the freehand out, the fitted figure in, at the same depth.
 *
 * Named once and reached two ways, because a MOUSE takes the same snap by a
 * different route (SnapChip.ts). The pen's dwell replaces the stroke before
 * it is ever committed, so its history has to invent the landing as well as
 * the swap - that is what `snapHistoryOps` above is. A mouse stroke is
 * committed as drawn first and its `add` has already gone into the history by
 * the time the Snap chip is pressed, so the chip publishes THIS op alone and
 * the two undo steps on offer are the same two: back to the freehand, then
 * gone. What must never happen is a second, separately-written replace
 * drifting from this one - the un-snap is the half that has already been got
 * wrong once (2026-08-27).
 */
export function snapReplaceOp(
	path: string,
	freehand: InkStroke,
	snapped: InkStroke[],
	at: number
): InkOp {
	return {
		type: "replace",
		path,
		removed: [freehand],
		removedAt: [at],
		inserted: snapped,
		insertedAt: [at],
	};
}

export const inkEffect = StateEffect.define<InkOp>();

/** Marks a dispatch whose change is already in the store (the live gesture). */
export const inkApplied = Annotation.define<boolean>();

/**
 * Where the strokes an erase gesture removed sat BEFORE it started.
 *
 * The eraser takes strokes out one pointer sample at a time, and each removal
 * reports the position the stroke held in whatever the list contained at that
 * instant. Those numbers do not share a frame of reference: the second stroke
 * a drag crossed was recorded against a list already short by the first, so
 * undoing a multi-stroke erase put the ink back at the wrong depth - and the
 * more a single drag erased, the further out it got.
 *
 * A `replace` op's indices have to name ONE list, and the only one that means
 * anything when the op is applied or inverted is the list as the gesture
 * found it. A stroke missing from that list keeps the index its removal
 * reported, which is what this always used.
 */
export function eraseRemovalIndices(
	before: readonly InkStroke[],
	erased: ReadonlyArray<{ stroke: InkStroke; index: number }>
): number[] {
	return erased.map((e) => {
		const at = before.indexOf(e.stroke);
		return at >= 0 ? at : e.index;
	});
}

export function invertInkOp(op: InkOp): InkOp {
	switch (op.type) {
		// Both identities travel through every inverse, including redo.
		case "add":
			return {
				type: "remove",
				path: op.path,
				historyIdentity: op.historyIdentity,
				pageId: op.pageId,
				strokes: op.strokes,
				indices: op.indices ?? [],
				next: op.next,
				prev: op.prev,
			};
		case "remove":
			return {
				type: "add",
				path: op.path,
				historyIdentity: op.historyIdentity,
				pageId: op.pageId,
				strokes: op.strokes,
				indices: op.indices,
				next: op.next,
				prev: op.prev,
			};
		case "move":
			return {
				type: "move",
				path: op.path,
				historyIdentity: op.historyIdentity,
				pageId: op.pageId,
				strokeIds: op.strokeIds,
				dx: -op.dx,
				dy: -op.dy,
				from: op.from?.map((p) => ({ x: p.x + op.dx, y: p.y + op.dy })),
			};
		case "replace":
			return {
				type: "replace",
				path: op.path,
				historyIdentity: op.historyIdentity,
				pageId: op.pageId,
				removed: op.inserted,
				removedAt: op.insertedAt,
				inserted: op.removed,
				insertedAt: op.removedAt,
			};
		case "attach":
			return { path: op.path, historyIdentity: op.historyIdentity, pageId: op.pageId, ...invertAttachStep(op) };
		case "transform":
			return {
				type: "transform",
				path: op.path,
				historyIdentity: op.historyIdentity,
				pageId: op.pageId,
				strokeIds: op.strokeIds,
				before: op.after,
				after: op.before,
			};
		case "recolour":
			return {
				type: "recolour",
				path: op.path,
				historyIdentity: op.historyIdentity,
				pageId: op.pageId,
				strokeIds: op.strokeIds,
				before: op.after,
				after: op.before,
			};
	}
}

/**
 * Is this an ink step, including one a previous load of the plugin wrote?
 *
 * An update, or switching the plugin off and on with a note open, runs
 * main.js again and defines a new `inkEffect` type, but the editor's history
 * keeps the entries the old one wrote. Their undo and redo are applied as this
 * load's ops (olderLoadOp); what they must not do is
 * move the caret and scroll to where the caret was when that ink was drawn
 * (audit 161). So the viewport guard below also knows an ink op by its shape.
 */
function isInkStep(effect: StateEffect<unknown>): boolean {
	if (effect.is(inkEffect)) return true;
	const op = effect.value as Record<string, unknown> | null;
	if (!op || typeof op !== "object" || typeof op.path !== "string") return false;
	switch (op.type) {
		case "add":
		case "remove":
			return Array.isArray(op.strokes);
		case "move":
			return Array.isArray(op.strokeIds) && typeof op.dx === "number" && typeof op.dy === "number";
		case "replace":
			return Array.isArray(op.removed) && Array.isArray(op.inserted);
		case "attach":
			return typeof op.id === "string" && op.before !== undefined && op.after !== undefined;
		case "transform":
		case "recolour":
			return Array.isArray(op.strokeIds) && Array.isArray(op.before) && Array.isArray(op.after);
		default:
			return false;
	}
}

/** An earlier load's ink step as this load's op, without that load's record token; null for any other effect. */
function olderLoadOp(effect: StateEffect<unknown>): InkOp | null {
	if (effect.is(inkEffect) || !isInkStep(effect)) return null;
	const op = { ...(effect.value as InkOp) };
	delete op.historyIdentity;
	return op;
}

/** A box in screen px. */
interface Box {
	left: number;
	top: number;
	right: number;
	bottom: number;
}

/** Text an undo or redo took out, by the place it was taken from. */
interface RemovedPlace {
	/** The place, in the document after the step. */
	at: number;
	/** Its characters, line breaks left out. */
	chars: number;
	/** Whether it held a line break. */
	breaks: boolean;
	/** Line breaks only: how many rows its box spans from the row at the place, read as textBox reads a line break. */
	rows: number;
	/** Its width in screen px when the editor showed it on one row before the step; else null. */
	width: number | null;
}

/** What an undo or redo changed, kept from its update until the editor's scroll step takes it. */
interface PendingReveal {
	doc: Text;
	text: boolean;
	removed: RemovedPlace[];
	inserted: { from: number; to: number }[];
	/** The changed text's box from the document's top-left corner, read in the measure pass once its rows are drawn; unset until then. */
	textBox?: Box | null;
	ink: InkOp[];
}

const viewOfState = new WeakMap<EditorState, EditorView>();
const pendingReveal = new WeakMap<EditorView, PendingReveal>();
/** The text an undo or redo takes out, by place, read before it applies. */
const removedTextPlaces = Annotation.define<RemovedPlace[]>();
/** Marks the caret restore sent after an ink-only undo or redo. */
const keptAfterInkStep = Annotation.define<boolean>();

function unite(a: Box | null, b: Box | null): Box | null {
	if (!a) return b;
	if (!b) return a;
	return { left: Math.min(a.left, b.left), top: Math.min(a.top, b.top), right: Math.max(a.right, b.right), bottom: Math.max(a.bottom, b.bottom) };
}

function shift(b: Box | null, x: number, y: number): Box | null {
	return b && { left: b.left + x, top: b.top + y, right: b.right + x, bottom: b.bottom + y };
}

/** The document's top-left corner in screen px. */
function docCorner(view: EditorView): { x: number; y: number } {
	return { x: view.contentDOM.getBoundingClientRect().left, y: view.documentTop };
}

/** A row's left and right in screen px: its line element when drawn, else the content's. */
function rowAcross(view: EditorView, pos: number): { left: number; right: number } {
	const at = view.domAtPos(pos).node;
	const line = (at.nodeType === 1 ? (at as Element) : at.parentElement)?.closest(".cm-line");
	const r = (line && view.contentDOM.contains(line) ? line : view.contentDOM).getBoundingClientRect();
	return { left: r.left, right: r.right };
}

/** Screen px per unit of the editor's line heights, read off the last drawn line; the note's zoom may or may not be in them. */
function heightScale(view: EditorView): number {
	const block = view.lineBlockAt(view.viewport.to);
	if (block.top > 0) {
		const at = view.domAtPos(block.from).node;
		const line = (at.nodeType === 1 ? (at as Element) : at.parentElement)?.closest(".cm-line");
		if (line && view.contentDOM.contains(line)) return (line.getBoundingClientRect().top - view.documentTop) / block.top;
	}
	return view.scaleY || 1;
}

/** A row's box in screen px from the editor's line heights. */
function rowBox(view: EditorView, pos: number): Box {
	const b = view.lineBlockAt(pos), sy = heightScale(view), across = rowAcross(view, pos);
	return { left: across.left, right: across.right, top: view.documentTop + b.top * sy, bottom: view.documentTop + b.bottom * sy };
}

/** The box of the text between from and to in screen px: whole rows for lines it holds entire, else its characters. */
function textBox(view: EditorView, from: number, to: number): Box | null {
	const doc = view.state.doc;
	let box: Box | null = null;
	for (let n = doc.lineAt(from).number, last = doc.lineAt(to).number; n <= last; n++) {
		const line = doc.line(n);
		if (from <= line.from && line.to < to) {
			box = unite(box, rowBox(view, line.from));
			continue;
		}
		const a = Math.max(from, line.from), z = Math.min(to, line.to);
		if (a > z || (a === z && from < to)) {
			// A line break with no character of its row: its box is the rows it parts, this one and the next.
			if (from <= line.to && line.to < to && n < doc.lines) box = unite(unite(box, rowBox(view, line.from)), rowBox(view, doc.line(n + 1).from));
			continue;
		}
		const s = view.coordsAtPos(a, 1), e = view.coordsAtPos(z, -1);
		if (!s || !e) {
			box = unite(box, rowBox(view, a));
			continue;
		}
		box = unite(box, { left: Math.min(s.left, e.left), top: Math.min(s.top, e.top), right: Math.max(s.right, e.right), bottom: Math.max(s.bottom, e.bottom) });
		if (Math.abs(s.top - e.top) > 1) box = unite(box, { ...rowAcross(view, a), top: box!.top, bottom: box!.bottom });
	}
	return box;
}

/** The text a pending undo or redo takes out, by place; its width is read while the editor still shows it, where it does. */
function measureRemoved(tr: Transaction): RemovedPlace[] | null {
	if (!tr.docChanged) return null;
	const view = viewOfState.get(tr.startState), shown = view && view.state === tr.startState ? view : null;
	const out: RemovedPlace[] = [];
	tr.changes.iterChanges((fromA, toA, fromB) => {
		if (toA <= fromA) return;
		const text = tr.startState.doc.sliceString(fromA, toA), breaks = text.includes("\n");
		let width: number | null = null;
		if (shown && !breaks) {
			try {
				const s = shown.coordsAtPos(fromA, 1), e = shown.coordsAtPos(toA, -1);
				if (s && e && Math.abs(s.top - e.top) <= 1) width = Math.abs(e.left - s.left);
			} catch {
				width = null;
			}
		}
		const chars = text.replace(/\n/g, "").length;
		out.push({ at: fromB, chars, breaks, rows: chars === 0 ? breakRows(tr.startState.doc, fromA, toA) : 1, width });
	});
	return out.length > 0 ? out : null;
}

/** The rows line breaks between from and to span, from the row at from: rows they hold whole, and a row ending in one with the next. */
function breakRows(doc: Text, from: number, to: number): number {
	const first = doc.lineAt(from).number;
	let last = first;
	for (let n = first, end = doc.lineAt(to).number; n <= end; n++) {
		const line = doc.line(n);
		if (from <= line.from && line.to < to) last = n;
		else if (from <= line.to && line.to < to && n < doc.lines) last = n + 1;
	}
	return last - first + 1;
}

/**
 * Where removed text was, read after the step once the editor draws that row. Only line breaks: the rows they parted, from
 * the row at the place. Else its row at the place it was taken from, as wide as it was where the editor showed it, else
 * the caret point there; never the content's width.
 */
function removedBox(view: EditorView, r: RemovedPlace): Box | null {
	const doc = view.state.doc, line = doc.lineAt(r.at);
	if (r.chars === 0) return unite(rowBox(view, line.from), rowBox(view, doc.line(Math.min(doc.lines, line.number + r.rows - 1)).from));
	const c = view.coordsAtPos(r.at, 1) ?? view.coordsAtPos(r.at, -1);
	if (!c) return null;
	const w = r.width ?? 0;
	return { left: c.left, right: c.left + w, top: c.top, bottom: c.bottom };
}

/**
 * The editor's scroll target for an undo or redo: the change's row, centred, so the editor draws and measures the rows
 * there before the scroll step makes its one write. Text: the middle row of what changed. Ink: the row where its middle shows.
 */
function revealTarget(tr: Transaction): StateEffect<unknown> | null {
	const target = revealTargetAt(tr);
	if (target) revealTargets.add(target);
	return target;
}

/** The scroll targets revealTarget made: an ink-only step carrying one is still ink-only. */
const revealTargets = new WeakSet<StateEffect<unknown>>();
const isInkStepOrTarget = (e: StateEffect<unknown>): boolean => isInkStep(e) || revealTargets.has(e);

function revealTargetAt(tr: Transaction): StateEffect<unknown> | null {
	if (tr.docChanged) {
		let lo = -1, hi = -1;
		tr.changes.iterChangedRanges((_fromA, _toA, fromB, toB) => {
			if (lo < 0 || fromB < lo) lo = fromB;
			if (toB > hi) hi = toB;
		});
		if (lo < 0) return null;
		const doc = tr.newDoc;
		return EditorView.scrollIntoView(doc.line(Math.round((doc.lineAt(lo).number + doc.lineAt(hi).number) / 2)).from, { y: "center" });
	}
	const ops = tr.effects.filter(isInkStep).map((e) => e.value as InkOp);
	const view = ops.length > 0 ? viewOfState.get(tr.startState) : undefined;
	if (!view || view.state !== tr.startState) return null;
	try {
		const box = inkBox(view, ops);
		if (!box) return null;
		const at = view.lineBlockAtHeight(((box.top + box.bottom) / 2 - view.documentTop) / heightScale(view));
		return EditorView.scrollIntoView(Math.min(at.from, tr.newDoc.length), { y: "center" });
	} catch {
		return null;
	}
}

/** Keeps what a single undo or redo changed for the scroll step; any other update drops it. */
function noteReveal(update: ViewUpdate): void {
	if (update.transactions.some((t) => t.annotation(keptAfterInkStep))) return;
	if (update.transactions.length > 0) pendingReveal.delete(update.view);
	const [tr] = update.transactions;
	if (update.transactions.length !== 1 || !tr || !(tr.isUserEvent("undo") || tr.isUserEvent("redo")) || update.view.state !== update.state) return;
	const inserted: { from: number; to: number }[] = [];
	tr.changes.iterChangedRanges((_fromA, _toA, fromB, toB) => {
		if (toB > fromB) inserted.push({ from: fromB, to: toB });
	});
	const ink = tr.docChanged ? [] : tr.effects.filter(isInkStep).map((e) => e.value as InkOp);
	pendingReveal.set(update.view, { doc: update.state.doc, text: tr.docChanged, removed: tr.annotation(removedTextPlaces) ?? [], inserted, ink });
	// The scroll step runs inside the editor's update, where text places cannot be read; the editor runs this read before it,
	// once it has drawn the rows around its target.
	if (tr.docChanged) update.view.requestMeasure({ key: textMeasure, read: measureText });
}

const textMeasure = {};
/** Reads the text a pending undo or redo put in, and the places of the text it took out, from the document's top-left corner. */
function measureText(view: EditorView): void {
	const p = pendingReveal.get(view);
	if (!p || p.doc !== view.state.doc) return;
	try {
		let box: Box | null = null;
		for (const r of p.inserted) box = unite(box, textBox(view, r.from, r.to));
		for (const r of p.removed) box = unite(box, removedBox(view, r));
		const corner = docCorner(view);
		p.textBox = shift(box, -corner.x, -corner.y);
	} catch {
		p.textBox = null;
	}
}

/** The overlay parts an ink step's box is read from: its camera and the note's strokes. */
export interface InkRevealSource {
	surface: { camera: { snapshot: { x: number; y: number; zoom: number } }; lastSyncRectLeft: number; lastSyncRectTop: number; cssScale: number };
	strokes(path: string): readonly InkStroke[];
	/** How far the surface shows a stroke from its stored place, world units: an attached group's correction, or a free stroke's line's. */
	correction?(stroke: InkStroke): { dx: number; dy: number };
}
type InkRevealLookup = (view: EditorView) => InkRevealSource | null;
const inkRevealLookup = Facet.define<InkRevealLookup, InkRevealLookup | null>({ combine: (all) => all[0] ?? null });

/** The ink an ink-only step changed, where the surface shows it, as a box in screen px; null when the overlay is not there to place it. */
function inkBox(view: EditorView, ops: InkOp[]): Box | null {
	const source = view.state.facet(inkRevealLookup)?.(view);
	if (!source) return null;
	const { surface } = source, cam = surface.camera.snapshot;
	const sx = (v: number) => surface.lastSyncRectLeft + noteToVisual((v - cam.x) * cam.zoom, surface.cssScale);
	const sy = (v: number) => surface.lastSyncRectTop + noteToVisual((v - cam.y) * cam.zoom, surface.cssScale);
	let box: Box | null = null;
	const add = (s: InkStroke | StrokeShape, dx = 0, dy = 0): void => {
		const b: BBox | undefined = s.bbox;
		if (!b) return;
		const c = "id" in s ? source.correction?.(s) : undefined;
		if (c) {
			dx += c.dx;
			dy += c.dy;
		}
		box = unite(box, { left: sx(b.x + dx), top: sy(b.y + dy), right: sx(b.x + b.width + dx), bottom: sy(b.y + b.height + dy) });
	};
	const byId = (path: string, ids: readonly string[]): InkStroke[] => {
		const want = new Set(ids);
		return source.strokes(path).filter((s) => want.has(s.id));
	};
	for (const op of ops) {
		switch (op.type) {
			case "add":
			case "remove":
				for (const s of op.strokes) add(s);
				break;
			case "replace":
				for (const s of [...op.removed, ...op.inserted]) add(s);
				break;
			case "transform": {
				// Shapes are in the order of strokeIds; each is read with its stroke's correction where the stroke is still there.
				const live = new Map(source.strokes(op.path).map((s) => [s.id, s] as const));
				op.strokeIds.forEach((id, i) => {
					const s = live.get(id);
					for (const shape of [op.before[i], op.after[i]]) if (shape) add(s ? { ...s, ...shape } : shape);
				});
				break;
			}
			case "move":
				for (const s of byId(op.path, op.strokeIds)) {
					add(s);
					add(s, -op.dx, -op.dy);
				}
				break;
			case "recolour":
				for (const s of byId(op.path, op.strokeIds)) add(s);
				break;
			case "attach":
				for (const s of byId(op.path, op.settle?.strokeIds ?? [])) add(s);
				break;
		}
	}
	return box;
}

/** The pane's inside in screen px. */
function paneBox(view: EditorView): { box: Box; unit: number } {
	const s = view.scrollDOM, r = s.getBoundingClientRect(), unit = s.offsetWidth ? r.width / s.offsetWidth : 1;
	const left = r.left + s.clientLeft * unit, top = r.top + s.clientTop * unit;
	return { box: { left, top, right: left + s.clientWidth * unit, bottom: top + s.clientHeight * unit }, unit };
}

function inPane(b: Box, p: Box): boolean {
	return b.left <= p.right && b.right >= p.left && b.top < p.bottom && b.bottom > p.top;
}

/** Leaves the page where it is if any of the box is in the pane; else, per axis the box does not span, brings its middle to the pane's middle. */
function revealBox(view: EditorView, b: Box): void {
	const { box: p, unit } = paneBox(view);
	if (inPane(b, p)) return;
	const s = view.scrollDOM;
	if (!(b.left <= p.left && b.right >= p.right)) s.scrollLeft += ((b.left + b.right) / 2 - (p.left + p.right) / 2) / unit;
	if (!(b.top <= p.top && b.bottom >= p.bottom)) s.scrollTop += ((b.top + b.bottom) / 2 - (p.top + p.bottom) / 2) / unit;
}

/** Takes the editor's scroll for a pending undo or redo: the step's box decides the page's place. */
function takeRevealScroll(view: EditorView): boolean {
	const p = pendingReveal.get(view);
	if (!p) return false;
	pendingReveal.delete(view);
	if (view.state.doc !== p.doc) return false;
	let box: Box | null;
	if (p.text) {
		if (p.textBox === undefined) return false;
		const corner = docCorner(view);
		box = shift(p.textBox, corner.x, corner.y);
	} else box = inkBox(view, p.ink);
	if (!box) return !p.text && p.ink.length > 0;
	revealBox(view, box);
	return true;
}

/** The facet registration that makes the editor history invert ink ops; the lookup places an ink step's box for undo and redo. */
export function inkHistorySupport(lookup?: InkRevealLookup): Extension {
	return [lookup ? inkRevealLookup.of(lookup) : [], invertedEffects.of((tr) => {
		const inverted: StateEffect<InkOp>[] = [];
		for (const effect of tr.effects) {
			if (effect.is(inkEffect)) inverted.push(inkEffect.of(invertInkOp(effect.value)));
		}
		return inverted;
	}), EditorState.transactionExtender.of((tr) => {
		// Undo or redo of an earlier load's ink step also carries it as this load's op, so it applies and its inverse is kept.
		if (!(tr.isUserEvent("undo") || tr.isUserEvent("redo"))) return null;
		const adopted = tr.effects.map(olderLoadOp).filter((op): op is InkOp => op !== null).map((op) => inkEffect.of(op));
		const removed = measureRemoved(tr), target = revealTarget(tr);
		if (adopted.length === 0 && !removed && !target) return null;
		return { effects: target ? [...adopted, target] : adopted, annotations: removed ? removedTextPlaces.of(removed) : [] };
	}), ViewPlugin.define((view) => {
		viewOfState.set(view.state, view);
		return { update: (u: ViewUpdate) => void viewOfState.set(u.state, u.view) };
	}), Prec.high(EditorView.scrollHandler.of((view) => takeRevealScroll(view))), Prec.highest(EditorView.updateListener.of((update) => {
		noteReveal(update);
		const [tr] = update.transactions;
		const diagnostic = diagnosticsEnabled();
		if (diagnostic) {
			for (const [index, transaction] of update.transactions.entries()) {
				const userEvent = transaction.isUserEvent("undo") ? "undo" : transaction.isUserEvent("redo") ? "redo" : "other";
				const inkEffectCount = transaction.effects.filter((effect) => effect.is(inkEffect)).length;
				recordUndoObservation(undoTraceIdentityForView(update.view.dom), {
					phase: "transaction",
					transaction: {
						sequence: index + 1,
						count: update.transactions.length,
						userEvent,
						docChanged: transaction.docChanged,
						inkEffectCount,
						foreignEffectCount: transaction.effects.length - inkEffectCount,
					},
				});
			}
		}
		if (diagnostic) {
			let reason:
				| "stale-view"
				| "multiple-transactions"
				| "no-transaction"
				| "document-change"
				| "non-history-transaction"
				| "no-effects"
				| "foreign-effects"
				| null = null;
			if (update.view.state !== update.state) reason = "stale-view";
			else if (update.transactions.length !== 1) reason = "multiple-transactions";
			else if (!tr) reason = "no-transaction";
			else if (tr.docChanged) reason = "document-change";
			else if (!(tr.isUserEvent("undo") || tr.isUserEvent("redo"))) reason = "non-history-transaction";
			else if (tr.effects.length === 0) reason = "no-effects";
			else if (!tr.effects.every(isInkStepOrTarget)) reason = "foreign-effects";
			if (reason) {
				recordUndoObservation(undoTraceIdentityForView(update.view.dom), { phase: "transaction", guard: { decision: "skip", stage: "observed", reason } });
				return;
			}
		}
		if (!diagnostic && (update.view.state !== update.state || update.transactions.length !== 1 || !tr ||
			tr.docChanged || !(tr.isUserEvent("undo") || tr.isUserEvent("redo")) ||
			tr.effects.length === 0 || !tr.effects.every(isInkStepOrTarget))) return;
		// An ink-only step puts the caret back; the page keeps its place unless all of the ink is out of the pane.
		if (diagnostic) recordUndoObservation(undoTraceIdentityForView(update.view.dom), {
			phase: "transaction",
			guard: { decision: "restore", stage: "request", reason: "effect-only-history" },
		});
		const box = inkBox(update.view, tr!.effects.filter(isInkStep).map((e) => e.value as InkOp));
		const away = box !== null && !inPane(box, paneBox(update.view).box);
		if (!away) pendingReveal.delete(update.view);
		update.view.dispatch({
			selection: update.startState.selection,
			effects: away ? [] : update.view.scrollSnapshot(),
			annotations: [Transaction.addToHistory.of(false), keptAfterInkStep.of(true)],
		});
		if (diagnostic) {
			const view = update.view;
			const identity = undoTraceIdentityForView(view.dom);
			const epoch = diagnosticsEpoch();
			queueUndoPostObservation(identity, epoch, () => ({
					phase: "post",
					guard: { decision: "restore", stage: "observed", reason: "effect-only-history" },
					selection: {
						from: view.state.selection.main.from,
						to: view.state.selection.main.to,
						anchor: view.state.selection.main.anchor,
						head: view.state.selection.main.head,
						empty: view.state.selection.main.empty,
					},
					scroll: { x: view.scrollDOM.scrollLeft, y: view.scrollDOM.scrollTop, phase: "after", axes: "" },
			}));
		}
	}))];
}
