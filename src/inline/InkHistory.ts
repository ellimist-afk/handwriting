import { blockHitFor } from "../blocks/BlockHits";
import { isBlockPageId } from "../blocks/BlockIdentity";
import { runBlockHistory } from "../blocks/BlockOwnership";
import { packed, textTie } from "../images/NoteImageFollow";
import type { ImageChange } from "../images/NoteImageStore";

function invertPlaces(c: ImageChange, inserting?: readonly InkStroke[]): ImageChange {
	const t = c.ties;
	return {
		...(t && inserting?.length && { restoring: inserting.map(s => s.id) }),
		before: c.after, after: c.before,
		...(t && { ties: { before: t.after, after: t.before, owners: t.owners,
			beforeOrder: t.afterOrder, afterOrder: t.beforeOrder } }),
	};
}
import { invertedEffects, redo, undo } from "@codemirror/commands";
import { Annotation, EditorSelection, EditorState, Facet, Prec, StateEffect, Transaction, type SelectionRange } from "@codemirror/state";
import { EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import type { Extension, Text } from "@codemirror/state";
import { InkStroke, type BBox } from "../ink/Stroke";
import { noteToVisual } from "./ZoomScale";
import { ATTACHMENT_CONTEXT, invertAttachStep, mapTarget, refreshTarget, type AttachmentData, type AttachmentRecord, type AttachmentTarget, type AttachStep } from "./InkAttachments";
import type { StrokeShape } from "./LassoTransform";
import { diagnosticsEnabled, diagnosticsEpoch } from "../diag/DiagSwitch";
import { queueUndoPostObservation, recordUndoObservation, undoTraceIdentityForView } from "../diag/UndoHistoryTrace";

export interface InkOpIdentity {
	historyIdentity?: symbol;
	pageId?: string;
}

export interface InkOpNeighbours {
	next?: (string | null)[];
	prev?: (string | null)[];
}

export type InkOp =
	| ({
			type: "add";
			path: string;
			strokes: InkStroke[];
			indices?: number[];
			redoOfEarlierLoad?: true;
	  } & InkOpIdentity &
			InkOpNeighbours)
	| ({ type: "remove"; path: string; strokes: InkStroke[]; indices: number[] } & InkOpIdentity & InkOpNeighbours)
	| ({
			type: "move";
			path: string;
			images?: ImageChange;
			strokeIds: string[];
			dx: number;
			dy: number;
			from?: Array<{ x: number; y: number }>;
			before?: StrokeShape[];
			after?: StrokeShape[];
	  } & InkOpIdentity)
	| ({
			type: "replace";
			path: string;
			images?: ImageChange;
			removed: InkStroke[];
			removedAt: number[];
			inserted: InkStroke[];
			insertedAt: number[];
	  } & InkOpIdentity)
	| ({ type: "transform"; path: string; images?: ImageChange; strokeIds: string[]; before: StrokeShape[]; after: StrokeShape[] } & InkOpIdentity)
	| ({ type: "recolour"; path: string; strokeIds: string[]; before: string[]; after: string[] } & InkOpIdentity)
	| ({ path: string } & AttachStep & InkOpIdentity);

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

const readOnReplay = new WeakSet<AttachmentRecord>();

const textHistory = new WeakMap<AttachmentTarget, { last?: AttachmentTarget; restored?: boolean }>();

export function rememberPinText(prior: readonly AttachmentData[], next: readonly AttachmentData[]): void {
	if (prior === next) return;
	for (let i = 0; i < prior.length; i++) {
		const a = prior[i]!, b = next[i];
		if (!b || a === b || a.id !== b.id || !("target" in a) || !("target" in b)) continue;
		const history = textHistory.get(a.target);
		if (!history) continue;
		if (b.target.from === b.target.to) history.restored = false;
		else if (a.target.from === a.target.to) history.restored = true;
		history.last = b.target;
		textHistory.set(b.target, history);
	}
}

export const mappedImageTies = new WeakSet<AttachmentData>();

export const inkEffect = StateEffect.define<InkOp>({
	map(op, changes) {
		if ("images" in op && op.images?.ties && !changes.empty) {
			const change = op.images.ties;
			const mapEntry = (entry: AttachmentData): AttachmentData => {
				const a = textTie(entry);
				if (!a || a.target.to > changes.length) return entry;
				const target = mapTarget(a.target, changes);
				const mapped = a.v === 3 ? packed({ ...a, target }) : { ...a, target };
				mappedImageTies.add(mapped);
				return mapped;
			};
			const ties = { ...change, before: change.before.map(mapEntry), after: change.after.map(mapEntry) };
			return { ...op, images: { ...op.images, ties } };
		}
		if (op.type !== "attach" || !op.before || !op.after || !op.settle || changes.empty) return op;
		const map = (record: AttachmentRecord) => {
			const old = record.target, previous = textHistory.get(old);
			const t = old.from === old.to && previous?.restored && previous.last ? previous.last : old;
			const end = changes.length;
			const inside = t.to <= end ? t : { ...t, from: Math.min(t.from, end), to: end };
			const target = mapTarget(inside, changes);
			const touched = changes.touchesRange(Math.max(0, inside.from - ATTACHMENT_CONTEXT), Math.min(end, inside.to + ATTACHMENT_CONTEXT));
			if (target === old && !touched) return record;
			const history = t === old && previous ? previous : {};
			textHistory.set(t, history);
			textHistory.set(target, history);
			const mapped = { ...record, target };
			if (touched || readOnReplay.has(record)) readOnReplay.add(mapped);
			return mapped;
		};
		return { ...op, before: map(op.before), after: map(op.after) };
	},
});

export function refreshMappedPin(step: AttachStep, doc: Text): AttachStep {
	const read = (record: AttachmentRecord) => {
		const t = record.target;
		if (!readOnReplay.has(record) || t.to > doc.length) return record;
		if (t.from === t.to) {
			const history = textHistory.get(t), last = history?.last;
			if (!last || last.to > doc.length) return record;
			if (history.restored) return { ...record, target: last };
			if (last.from !== last.to) return record;
			const target = last.from === t.from ? last : { ...last, from: t.from, to: t.to };
			textHistory.set(target, history);
			return { ...record, target };
		}
		const base = Math.max(0, t.from - ATTACHMENT_CONTEXT);
		const local = { ...t, from: t.from - base, to: t.to - base };
		const next = refreshTarget(local, doc.sliceString(base, Math.min(doc.length, t.to + ATTACHMENT_CONTEXT)));
		if (next === local) return record;
		const target = { ...next, from: t.from, to: t.to };
		const history = textHistory.get(t);
		if (history) textHistory.set(target, history);
		return { ...record, target };
	};
	if (!step.before || !step.after) return step;
	const before = read(step.before), after = read(step.after);
	return before === step.before && after === step.after ? step : { ...step, before, after };
}

export const inkApplied = Annotation.define<boolean>();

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
				...(op.images && { images: invertPlaces(op.images) }),
				historyIdentity: op.historyIdentity,
				pageId: op.pageId,
				strokeIds: op.strokeIds,
				dx: -op.dx,
				dy: -op.dy,
				from: op.from?.map((p) => ({ x: p.x + op.dx, y: p.y + op.dy })),
				...(op.before && op.after ? { before: op.after, after: op.before } : {}),
			};
		case "replace":
			return {
				type: "replace",
				path: op.path,
				historyIdentity: op.historyIdentity,
				pageId: op.pageId,
				...(op.images && { images: invertPlaces(op.images, op.removed) }),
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
				...(op.images && { images: invertPlaces(op.images) }),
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

function olderLoadOp(effect: StateEffect<unknown>, redoing: boolean): InkOp | null {
	if (effect.is(inkEffect) || !isInkStep(effect)) return null;
	const op = { ...(effect.value as InkOp) };
	delete op.historyIdentity;
	if (redoing && op.type === "add") op.redoOfEarlierLoad = true;
	return op;
}

interface Box {
	left: number;
	top: number;
	right: number;
	bottom: number;
}

interface RemovedPlace {
	at: number;
	chars: number;
	breaks: boolean;
	rows: number;
	width: number | null;
}

interface PendingReveal {
	doc: Text;
	text: boolean;
	removed: RemovedPlace[];
	inserted: { from: number; to: number }[];
	textBox?: Box | null;
	ink: InkOp[];
}

const viewOfState = new WeakMap<EditorState, EditorView>();
const pendingReveal = new WeakMap<EditorView, PendingReveal>();
const removedTextPlaces = Annotation.define<RemovedPlace[]>();
const keptAfterInkStep = Annotation.define<boolean>();
const spentSteps = new WeakSet<Transaction>();

export function reportSpentStep(tr: Transaction): void {
	spentSteps.add(tr);
}

const parkedSteps = new WeakSet<Transaction>();
const returningStep = new WeakSet<EditorView>();

export function reportParkedStep(tr: Transaction): void {
	parkedSteps.add(tr);
}

function unite(a: Box | null, b: Box | null): Box | null {
	if (!a) return b;
	if (!b) return a;
	return { left: Math.min(a.left, b.left), top: Math.min(a.top, b.top), right: Math.max(a.right, b.right), bottom: Math.max(a.bottom, b.bottom) };
}

function shift(b: Box | null, x: number, y: number): Box | null {
	return b && { left: b.left + x, top: b.top + y, right: b.right + x, bottom: b.bottom + y };
}

function docCorner(view: EditorView): { x: number; y: number } {
	return { x: view.contentDOM.getBoundingClientRect().left, y: view.documentTop };
}

function rowAcross(view: EditorView, pos: number): { left: number; right: number } {
	const at = view.domAtPos(pos).node;
	const line = (at.nodeType === 1 ? (at as Element) : at.parentElement)?.closest(".cm-line");
	const r = (line && view.contentDOM.contains(line) ? line : view.contentDOM).getBoundingClientRect();
	return { left: r.left, right: r.right };
}

export function heightScale(view: EditorView): number {
	const block = view.lineBlockAt(view.viewport.to);
	if (block.top > 0) {
		const at = view.domAtPos(block.from).node;
		const line = (at.nodeType === 1 ? (at as Element) : at.parentElement)?.closest(".cm-line");
		if (line && view.contentDOM.contains(line)) return (line.getBoundingClientRect().top - view.documentTop) / block.top;
	}
	return view.scaleY || 1;
}

function rowBox(view: EditorView, pos: number): Box {
	const b = view.lineBlockAt(pos), sy = heightScale(view), across = rowAcross(view, pos);
	return { left: across.left, right: across.right, top: view.documentTop + b.top * sy, bottom: view.documentTop + b.bottom * sy };
}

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

function removedBox(view: EditorView, r: RemovedPlace): Box | null {
	const doc = view.state.doc, line = doc.lineAt(r.at);
	if (r.chars === 0) return unite(rowBox(view, line.from), rowBox(view, doc.line(Math.min(doc.lines, line.number + r.rows - 1)).from));
	const c = view.coordsAtPos(r.at, 1) ?? view.coordsAtPos(r.at, -1);
	if (!c) return null;
	const w = r.width ?? 0;
	return { left: c.left, right: c.left + w, top: c.top, bottom: c.bottom };
}

function revealTarget(tr: Transaction): StateEffect<unknown> | null {
	const target = revealTargetAt(tr);
	if (target) revealTargets.add(target);
	return target;
}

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
	const steps = tr.effects.filter((e) => isInkStep(e) || blockPut(e));
	const view = steps.length > 0 ? viewOfState.get(tr.startState) : undefined;
	if (!view || view.state !== tr.startState) return null;
	try {
		const ofBlock = steps.some((e) => blockPut(e) || isBlockOp(e.value as InkOp)), box = stepBox(view, steps) ?? (ofBlock ? paneBox(view).box : null);
		if (!box) return null;
		const at = view.lineBlockAtHeight(((box.top + box.bottom) / 2 - view.documentTop) / heightScale(view));
		const range = EditorSelection.cursor(Math.min(at.from, tr.newDoc.length)), target = EditorView.scrollIntoView(range, { y: "center" });
		if (ofBlock) for (const key of [range, target]) blockReveals.set(key, { steps, before: box });
		return target;
	} catch {
		return null;
	}
}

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
	if (tr.docChanged) update.view.requestMeasure({ key: textMeasure, read: measureText });
}

const textMeasure = {};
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

export interface InkRevealSource {
	surface: { camera: { snapshot: { x: number; y: number; zoom: number } }; lastSyncRectLeft: number; lastSyncRectTop: number; cssScale: number };
	strokes(path: string): readonly InkStroke[];
	correction?(stroke: InkStroke): { dx: number; dy: number };
}
type InkRevealLookup = (view: EditorView) => InkRevealSource | null;
const inkRevealLookup = Facet.define<InkRevealLookup, InkRevealLookup | null>({ combine: (all) => all[0] ?? null });

const isBlockOp = (op: InkOp): boolean => op.path === op.pageId && isBlockPageId(op.path);

function blockPut(e: StateEffect<unknown>): { id: string; from?: number } | null {
	const v = e.value as { pageId?: unknown; from?: unknown; page?: unknown } | string | null;
	if (typeof v === "string") return isBlockPageId(v) ? { id: v } : null;
	return v?.page && isBlockPageId(v.pageId) && typeof v.from === "number" ? { id: v.pageId, from: v.from } : null;
}

const blockReveals = new WeakMap<object, { steps: StateEffect<unknown>[]; before: Box }>();

function stepBox(view: EditorView, steps: readonly StateEffect<unknown>[], at?: number): Box | null {
	const put = steps.map(blockPut).find((p) => p), from = put?.from ?? at;
	if (!put) return inkBox(view, steps.map((e) => e.value as InkOp));
	return blockBox(view, put.id) ?? (from === undefined ? null : rowBox(view, from));
}

function blockBox(view: EditorView, pageId: string): Box | null {
	const r = blockHitFor(view, pageId)?.wrap.getBoundingClientRect();
	if (r) return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
	for (const set of view.state.facet(EditorView.decorations)) {
		if (typeof set === "function") continue;
		for (const at = set.iter(); at.value; at.next()) {
			if ((at.value.spec as { widget?: { pageId?: unknown } }).widget?.pageId === pageId) return rowBox(view, at.from);
		}
	}
	return null;
}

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
		if (isBlockOp(op)) {
			box = unite(box, blockBox(view, op.path));
			continue;
		}
		switch (op.type) {
			case "add":
			case "remove":
				for (const s of op.strokes) add(s);
				break;
			case "replace":
				if (op.images) for (const i of op.images.after.length ? op.images.after : op.images.before) {
					box = unite(box, { left: sx(i.x), top: sy(i.y), right: sx(i.x + i.width), bottom: sy(i.y + i.height) });
				}
				for (const s of [...op.removed, ...op.inserted]) add(s);
				break;
			case "transform": {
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

export function paneBox(view: EditorView): { box: Box; unit: number } {
	const s = view.scrollDOM, r = s.getBoundingClientRect(), unit = s.offsetWidth ? r.width / s.offsetWidth : 1;
	const left = r.left + s.clientLeft * unit, top = r.top + s.clientTop * unit;
	return { box: { left, top, right: left + s.clientWidth * unit, bottom: top + s.clientHeight * unit }, unit };
}

function inPane(b: Box, p: Box): boolean {
	return b.left <= p.right && b.right >= p.left && b.top < p.bottom && b.bottom > p.top;
}

function revealBox(view: EditorView, b: Box): void {
	const { box: p, unit } = paneBox(view);
	if (inPane(b, p)) return;
	const s = view.scrollDOM;
	if (!(b.left <= p.left && b.right >= p.right)) s.scrollLeft += ((b.left + b.right) / 2 - (p.left + p.right) / 2) / unit;
	if (!(b.top <= p.top && b.bottom >= p.bottom)) s.scrollTop += ((b.top + b.bottom) / 2 - (p.top + p.bottom) / 2) / unit;
}

function takeRevealScroll(view: EditorView, range: SelectionRange): boolean {
	const p = pendingReveal.get(view), b = blockReveals.get(range);
	pendingReveal.delete(view);
	if (b) {
		const place = inPane(b.before, paneBox(view).box) ? null : stepBox(view, b.steps, range.head);
		if (place) revealBox(view, place);
		return true;
	}
	if (!p) return false;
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

export function inkHistorySupport(lookup?: InkRevealLookup): Extension {
	return [lookup ? inkRevealLookup.of(lookup) : [], invertedEffects.of((tr) => {
		const inverted: StateEffect<InkOp>[] = [];
		for (const effect of tr.effects) {
			if (effect.is(inkEffect)) inverted.push(inkEffect.of(invertInkOp(effect.value)));
		}
		return inverted;
	}), EditorState.transactionExtender.of((tr) => {
		if (!(tr.isUserEvent("undo") || tr.isUserEvent("redo"))) return null;
		const redoing = tr.isUserEvent("redo");
		const adopted = tr.effects.map((e) => olderLoadOp(e, redoing)).filter((op): op is InkOp => op !== null).map((op) => inkEffect.of(op));
		const removed = measureRemoved(tr), target = revealTarget(tr);
		if (adopted.length === 0 && !removed && !target) return null;
		return { effects: target ? [...adopted, target] : adopted, annotations: removed ? removedTextPlaces.of(removed) : [] };
	}), ViewPlugin.define((view) => {
		viewOfState.set(view.state, view);
		return { update: (u: ViewUpdate) => void viewOfState.set(u.state, u.view) };
	}), Prec.high(EditorView.scrollHandler.of(takeRevealScroll)), Prec.highest(EditorView.updateListener.of((update) => {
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
		if (parkedSteps.has(tr!)) {
			pendingReveal.delete(update.view);
			if (returningStep.has(update.view)) return;
			returningStep.add(update.view);
			try {
				(tr!.isUserEvent("undo") ? redo : undo)(update.view);
			} finally {
				returningStep.delete(update.view);
			}
			update.view.dispatch({
				selection: update.startState.selection,
				effects: update.view.scrollSnapshot(),
				annotations: [Transaction.addToHistory.of(false), keptAfterInkStep.of(true)],
			});
			return;
		}
		if (spentSteps.has(tr!)) {
			pendingReveal.delete(update.view);
			update.view.dispatch({
				selection: update.startState.selection,
				effects: update.view.scrollSnapshot(),
				annotations: [Transaction.addToHistory.of(false), keptAfterInkStep.of(true)],
			});
			runBlockHistory(update.view, tr!.isUserEvent("undo") ? undo : redo, inkEffect);
			return;
		}
		if (diagnostic) recordUndoObservation(undoTraceIdentityForView(update.view.dom), {
			phase: "transaction",
			guard: { decision: "restore", stage: "request", reason: "effect-only-history" },
		});
		const box = inkBox(update.view, tr!.effects.filter(isInkStep).map((e) => e.value as InkOp));
		const away = tr!.effects.some((e) => blockReveals.has(e)) || (box !== null && !inPane(box, paneBox(update.view).box));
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
