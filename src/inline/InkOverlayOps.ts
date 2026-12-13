/**
 * The note surface's ink operations: stamping and dispatching a finished gesture into the editor's history, applying an op
 * from undo or redo, and repainting the other panes that show the same note. They are methods of InkOverlayPlugin,
 * installed on its prototype when InkOverlay.ts loads.
 */
import { isolateHistory } from "@codemirror/commands";
import { BBox, InkStroke, type InkPoint, type InkTool } from "../ink/Stroke";
import { recolourHex, recolourStands } from "../ink/InkRecolour";
import { inkApplied, inkEffect, InkOp } from "./InkHistory";
import { applyAttachOp } from "./AttachFollow";
import { isOpaqueAttachment, type AttachmentData, type AttachStep } from "./InkAttachments";
import { notifyInkChanged } from "./InkEvents";
import { StrokeIndex } from "../ink/StrokeIndex";
import { scrollProbeSchedule } from "./ScrollProbe";
import { installMethods } from "./InstallMethods";
import { inlineInk, instances, type InkOverlayPlugin } from "./InkOverlay";
import { cutSource } from "./InlineInkStoreCommit";

declare module "./InkOverlay" {
	interface InkOverlayPlugin {
		stampInkIdentity(op: InkOp): InkOp;
		dispatchInk(op: InkOp): void;
		opPath(op: InkOp): string | null;
		applyInkOp(op: InkOp, docChanged?: boolean): void;
		inkOpStands(op: InkOp, docChanged?: boolean): boolean;
		repaintPath(path: string, damage?: readonly BBox[]): void;
		currentIndexes(path: string): StrokeIndex[];
		moveLive(path: string, ids: readonly string[], dx: number, dy: number): void;
		scheduleRepaint(via?: string): void;
		recolourInk(ids: readonly string[], tool: InkTool, color: string): boolean;
	}
}

/**
 * What each replayed `remove` actually took, by the op's stroke array. invertInkOp hands
 * the same array to the inverse and back, so the redo of that undo finds it here and puts
 * back only those strokes: a stroke the undo did not take (another pane, or another device
 * through a sync adoption, removed or erased it first) does not come back over what is there.
 * Each id keeps the index it was taken from.
 */
const removedByHistory = new WeakMap<readonly InkStroke[], ReadonlyMap<string, number>>();

/** How far moves that are no edit of a stroke (carryLeftAs) took it, summed. */
interface Carried { readonly dx: number; readonly dy: number }
const NOT_CARRIED: Carried = { dx: 0, dy: 0 };

/** Per note record, each stroke's carried sum. */
const carriedOf = new WeakMap<object, Map<string, Carried>>();
const carriedNow = (path: string, id: string): Carried => {
	const rec = inlineInk.byPath.get(path);
	return (rec && carriedOf.get(rec)?.get(id)) ?? NOT_CARRIED;
};

/** A move of stored points that is no edit (the page id write's hold): the steps that recorded these strokes follow it. */
export function carryLeftAs(path: string, ids: readonly string[], dx: number, dy: number): void {
	const rec = inlineInk.byPath.get(path);
	if (!rec) return;
	let map = carriedOf.get(rec);
	if (!map) carriedOf.set(rec, (map = new Map<string, Carried>()));
	for (const id of ids) {
		const c = map.get(id) ?? NOT_CARRIED;
		map.set(id, { dx: c.dx + dx, dy: c.dy + dy });
	}
}

/** A stroke's place, shape and look as a step left it, with its carried sum then. */
type StrokeLook = Readonly<Pick<InkStroke, "tool" | "color" | "width" | "widthMode" | "pressureProfile" | "pressureSensitivity" | "gen" | "device" | "page">> & {
	readonly points: readonly InkPoint[];
	readonly carried: Carried;
};
const lookOf = (path: string, s: InkStroke): StrokeLook => ({ tool: s.tool, color: s.color, width: s.width, widthMode: s.widthMode,
	pressureProfile: s.pressureProfile, pressureSensitivity: s.pressureSensitivity, gen: s.gen, device: s.device, page: s.page,
	points: s.points.map((p) => ({ ...p })), carried: carriedNow(path, s.id) });

/** Each replace step's strokes as recorded, by the op's stroke array; its inverse shares the arrays. */
const leftAs = new WeakMap<readonly InkStroke[], readonly StrokeLook[]>();
/** Each replace step's strokes that were attached groups' members as it left them, by the op's stroke array. */
const membersAs = new WeakMap<readonly InkStroke[], ReadonlySet<string>>();

/** Within half the file's last kept digit. */
const near = (a: number, b: number, places: number): boolean => Math.abs(a - b) <= 0.5 * 10 ** -places + 1e-9;
/** `now` against `was` moved by (dx, dy). */
const sameLook = (now: InkStroke, was: StrokeLook, dx: number, dy: number): boolean =>
	now.tool === was.tool && now.color === was.color && near(now.width, was.width, 3) && now.widthMode === was.widthMode &&
	now.pressureProfile === was.pressureProfile && now.pressureSensitivity === was.pressureSensitivity && now.gen === was.gen &&
	now.device === was.device && now.page === was.page && now.points.length === was.points.length &&
	now.points.every((p, i) => {
		const q = was.points[i]!;
		return near(p.x, q.x + dx, 2) && near(p.y, q.y + dy, 2) && near(p.pressure, q.pressure, 3) && near(p.t, q.t, 0);
	});

/** How far carried moves took `now` since the step, where it stands as the step left it; else null. */
function carriedSince(path: string, now: InkStroke | undefined, was: StrokeLook): Carried | null {
	if (now === undefined) return null;
	const c = carriedNow(path, now.id), dx = c.dx - was.carried.dx, dy = c.dy - was.carried.dy;
	return sameLook(now, was, dx, dy) ? { dx, dy } : null;
}

/** Each id of a replace's strokes to its stroke group's carried move since the step. */
type CarryPlan = ReadonlyMap<string, Carried>;
const sameCarry = (a: Carried, b: Carried): boolean => near(a.dx, b.dx, 2) && near(a.dy, b.dy, 2);

/** A replace's stroke groups: a cut piece with the stroke it was cut from; strokes no cut links share one group (null). */
function strokeGroups(path: string, op: Extract<InkOp, { type: "replace" }>): (id: string) => string | null {
	const rec = inlineInk.byPath.get(path);
	const up = new Map([...op.removed, ...op.inserted].map((s) => [s.id, s.id] as const));
	const top = (id: string): string => {
		let g = id;
		while (up.get(g) !== g) g = up.get(g)!;
		return g;
	};
	for (const id of [...up.keys()]) {
		const src = rec ? cutSource(rec, id) : undefined;
		if (src !== undefined && up.has(src)) up.set(top(id), top(src));
	}
	const size = new Map<string, number>();
	for (const id of up.keys()) size.set(top(id), (size.get(top(id)) ?? 0) + 1);
	return (id) => (size.get(top(id))! > 1 ? top(id) : null);
}

/** Per stroke group, the carried move every stroke the replace takes in it got since the step; null when one is gone, changed, or carried apart. */
function replaceCarry(path: string, op: Extract<InkOp, { type: "replace" }>): CarryPlan | null {
	if (!inlineInk.holdsAll(path, op.removed.map((st) => st.id))) return null;
	const was = leftAs.get(op.removed) ?? op.removed.map((s) => lookOf(path, s));
	const byId = new Map((inlineInk.byPath.get(path)?.strokes ?? []).map((s) => [s.id, s] as const));
	const groupOf = strokeGroups(path, op), carry = new Map<string | null, Carried>();
	for (let i = 0; i < op.removed.length; i++) {
		const c = carriedSince(path, byId.get(op.removed[i]!.id), was[i]!), g = groupOf(op.removed[i]!.id), had = carry.get(g);
		if (!c || (had && !sameCarry(c, had))) return null;
		if (!had) carry.set(g, c);
	}
	// A group the replace takes nothing from: a member as the step left it goes back as recorded, any other the one move every group got, else null.
	const moves = [...carry.values()], members = membersAs.get(op.inserted);
	const common = moves.length === 0 ? NOT_CARRIED : moves.every((c) => sameCarry(c, moves[0]!)) ? moves[0]! : null;
	const plan = new Map<string, Carried>();
	for (const s of [...op.removed, ...op.inserted]) {
		const c = carry.get(groupOf(s.id)) ?? (members?.has(s.id) ? NOT_CARRIED : common);
		if (!c) return null;
		plan.set(s.id, c);
	}
	return plan;
}

/** A replace's strokes, just put back, each moved by its group's carried move in `plan`, and that move carried for it. */
function carryPutBack(path: string, strokes: readonly InkStroke[], plan: CarryPlan): void {
	const was = leftAs.get(strokes);
	if (!was) return;
	const byId = new Map(inlineInk.strokes(path).map((s) => [s.id, s] as const));
	strokes.forEach((s, i) => {
		const w = was[i]!, d = plan.get(s.id) ?? NOT_CARRIED, now = byId.get(s.id), p = now?.points[0], q = w.points[0];
		if (!p || !q) return;
		const mx = q.x + d.dx - p.x, my = q.y + d.dy - p.y;
		if (Math.abs(mx) > 1e-9 || Math.abs(my) > 1e-9) inlineInk.moveStrokes(path, [s.id], mx, my);
		const c = carriedNow(path, s.id), cx = d.dx - (c.dx - w.carried.dx), cy = d.dy - (c.dy - w.carried.dy);
		if (cx !== 0 || cy !== 0) carryLeftAs(path, [s.id], cx, cy);
	});
}

/** The ids a remove from history takes: each stroke the note holds that stands as the step's own stroke does now. */
function takenIds(path: string, strokes: readonly InkStroke[]): string[] {
	const byId = new Map((inlineInk.byPath.get(path)?.strokes ?? []).map((s) => [s.id, s] as const));
	return strokes.filter((mine) => {
		const now = byId.get(mine.id);
		return now !== undefined && sameLook(now, lookOf(path, mine), 0, 0);
	}).map((s) => s.id);
}

/**
 * Whether a history op would apply now, op by op: the checks each case of applyInkOp makes before it writes, and nothing
 * else. Pure: no store write, no anchor taken, no save. An add or a remove always applies: an add puts back what its remove
 * took, a remove takes what takenIds names and leaves the rest.
 */
const moveStands = (path: string, op: Extract<InkOp, { type: "move" }>): boolean =>
	inlineInk.holdsAll(path, op.strokeIds) && (!op.from || inlineInk.standsAt(path, op.strokeIds, op.from));
const replaceStands = (path: string, op: Extract<InkOp, { type: "replace" }>): boolean => replaceCarry(path, op) !== null;
const transformStands = (path: string, op: Extract<InkOp, { type: "transform" }>): boolean =>
	inlineInk.holdsAll(path, op.strokeIds) && inlineInk.standsAt(path, op.strokeIds, op.before.map((s) => s.points[0]!));

/**
 * An attach step's checks, as applyAttachSettle makes them before its first write: the list the step makes where the step
 * left the record (Q9), and, when it settles, the note holding every member; null when either fails.
 */
export function attachStands(op: AttachStep & { path: string }, docChanged = false): AttachmentData[] | null {
	const list = applyAttachOp(inlineInk.attachments(op.path), op, docChanged);
	if (!list) return null;
	if (op.settle && !inlineInk.holdsAll(op.path, op.settle.strokeIds)) return null;
	return list;
}

	/** Bind every live publication to its record before asynchronous claims settle. */
	function stampInkIdentity(this: InkOverlayPlugin, op: InkOp): InkOp {
		if (op.historyIdentity === undefined) {
			op = { ...op, historyIdentity: inlineInk.captureHistoryIdentity(op.path) };
		}
		if (op.pageId === undefined) {
			const id = inlineInk.pageIdOf(op.path);
			if (id) op = { ...op, pageId: id };
		}
		// A replace's strokes as it left them, and which were members, read before anything else can change them in place.
		if (op.type === "replace") {
			const path = op.path, members = new Set<string>();
			for (const a of inlineInk.attachments(path)) if (!isOpaqueAttachment(a)) for (const id of a.strokeIds) members.add(id);
			for (const list of [op.removed, op.inserted]) {
				if (!leftAs.has(list)) leftAs.set(list, list.map((s) => lookOf(path, s)));
				if (!membersAs.has(list)) membersAs.set(list, new Set(list.filter((s) => members.has(s.id)).map((s) => s.id)));
			}
		}
		// Where the strokes stood, read now: both recorders publish after the
		// store already holds the gesture's result.
		if (op.type === "move" && op.from === undefined) {
			const byId = new Map(inlineInk.strokes(op.path).map((s) => [s.id, s] as const));
			const at = op.strokeIds.map((id) => byId.get(id)?.points[0]);
			if (at.every((p) => p !== undefined)) {
				const { dx, dy } = op;
				op = { ...op, from: at.map((p) => ({ x: p.x - dx, y: p.y - dy })) };
			}
		} else if (op.type === "remove" && op.next === undefined && Array.isArray(op.indices) && op.indices.length === op.strokes.length) {
			// A remove with no index list (an earlier shape) is left unstamped.
			// The list before the removal, rebuilt from what stayed and where
			// each removed stroke was; each stroke's neighbours are read from it.
			const before: string[] = inlineInk.recordIds(op.path);
			const indices = op.indices;
			const order = op.strokes.map((s, i) => ({ id: s.id, at: indices[i]! })).sort((a, b) => a.at - b.at);
			for (const { id, at } of order) before.splice(Math.min(Math.max(at, 0), before.length), 0, id);
			// One pass for the positions: Delete all removes every stroke here.
			const pos = new Map(before.map((id, i) => [id, i] as const));
			const next = op.strokes.map((s) => before[pos.get(s.id)! + 1] ?? null);
			const prev = op.strokes.map((s) => before[pos.get(s.id)! - 1] ?? null);
			op = { ...op, next, prev };
		}
		return op;
	}

	/**
	 * Record a finished gesture in the EDITOR's history, so unmodified Ctrl+Z /
	 * Redo covers ink in chronological order with text edits. The store
	 * already reflects the gesture (inkApplied), and isolateHistory keeps
	 * each gesture its own undo step; strokes never merge into one entry.
	 */
	function dispatchInk(this: InkOverlayPlugin, op: InkOp): void {
		op = this.stampInkIdentity(op);
		try {
			this.view.dispatch({
				effects: inkEffect.of(op),
				annotations: [inkApplied.of(true), isolateHistory.of("full")],
			});
		} catch (err) {
			console.error("[handwriting] ink history dispatch failed", err);
		}
	}

	/**
	 * Where an op from the editor's history should land now.
	 *
	 * The session token follows the record through renames and page-id
	 * reassignment, including before the first claim. A missing token target
	 * means the record was removed: skip without guessing by page id or path.
	 * Older ops without a token retain their page-id/path resolution.
	 */
	function opPath(this: InkOverlayPlugin, op: InkOp): string | null {
		if (op.historyIdentity !== undefined) {
			return inlineInk.pathForHistoryIdentity(op.historyIdentity);
		}
		if (op.pageId === undefined) return op.path;
		return inlineInk.pathForPageId(op.pageId);
	}

	/**
	 * Undo/redo handed us an op: apply it to the store and persist. `docChanged` when the same step changes the text (an insert
	 * space's undo or redo), whose document change then moves the line anchors.
	 */
	function applyInkOp(this: InkOverlayPlugin, op: InkOp, docChanged = false): void {
		this.endLiveGestureForHistory();
		const path = this.opPath(op);
		if (path === null) return;
		if (path !== op.path) op = { ...op, path };
		switch (op.type) {
			case "add": {
				const strokes = op.strokes, took = removedByHistory.get(strokes);
				const pick = (_: unknown, i: number): boolean => !took || took.has(strokes[i]!.id);
				const back = strokes.filter(pick);
				// Part of a draw taken (its index list is empty): it goes back where it was taken from, not over the rest that stayed.
				const part = took !== undefined && took.size < strokes.length && op.indices?.length !== strokes.length;
				inlineInk.applyAdd(op.path, back, part ? back.map((s) => took.get(s.id)!) : op.indices?.filter(pick), {
					next: op.next?.filter(pick),
					prev: op.prev?.filter(pick),
				});
				// applyAdd is silent by design (erase hot path); an undone
				// remove is a gesture boundary, so the embeds hear it here.
				notifyInkChanged(op.path);
				break;
			}
			case "remove": {
				// Stroke by stroke: one the other device changed since, read in from the file, stays.
				const take = takenIds(op.path, op.strokes);
				const gone = take.length > 0 ? inlineInk.applyRemove(op.path, take) : [];
				removedByHistory.set(op.strokes, new Map(gone.map((g) => [g.stroke.id, g.index])));
				break;
			}
			case "move":
				// Whole or not at all, and only where the step left them. Another
				// pane may have taken a stroke out (its undo of the stroke) or
				// already moved these strokes (its redo of a split puts back the
				// same, already moved, pieces): applying anyway moves a part, or
				// moves the same ink twice. The step is spent either way.
				if (!moveStands(op.path, op)) return;
				inlineInk.moveStrokes(op.path, op.strokeIds, op.dx, op.dy);
				// A lasso move's strokes ride the lines they land on. An insert space's ride their own lines, which the step's
				// document change moves, as at the gesture: a re-take here would put them on the moved lines, and the change
				// would then move them a second time.
				if (!docChanged) this.retakeLineAnchors(op.path, op.strokeIds);
				inlineInk.save(op.path);
				break;
			case "replace": {
				// Whole or not at all. A stroke this replace would take out is
				// gone (another device erased or split it, and the sync poll
				// adopted that): taking only the rest loses them, and putting
				// the inserted strokes back lays them over what is there now.
				// One moved, reshaped or recoloured since leaves the step spent too.
				const carried = replaceCarry(op.path, op);
				if (!carried) return;
				// Order matters: take the old ones out before putting the new
				// ones back at their recorded positions, or the indices the op
				// carries describe a list that no longer exists.
				inlineInk.takeLive(op.path, op.removed.map((st) => st.id));
				inlineInk.applyAddLive(op.path, op.inserted, op.insertedAt);
				// The ones put back go where the ones taken from their stroke group were carried to.
				carryPutBack(op.path, op.inserted, carried);
				// Persist and notify only the complete replacement, never its removal half.
				inlineInk.save(op.path);
				break;
			}
			case "attach": {
				// Only where the step left the group and its members (applyAttachSettle); else the step is spent. Nothing
				// shown moves: the points settle and each own anchor is taken again at the place shown before the step.
				if (!this.applyAttachSettle(op, docChanged)) return;
				break;
			}
			case "transform":
				// Whole or not at all, as a move: a stroke another pane or device took out since leaves the step spent. Each
				// stroke takes its shape from this direction's copies in place (rewriteStrokes copies them again, so the step's
				// copies never become a live stroke's), then rides the line it now sits on, as a moved stroke does. And only
				// where the strokes still stand at the shape this step leaves them in (op.before, the inverse's after):
				// another pane moved them since, and rewriting would write over that move. The step is spent.
				if (!transformStands(op.path, op)) return;
				inlineInk.rewriteStrokes(op.path, op.strokeIds.map((id, i) => ({ id, shape: op.after[i]! })));
				if (!docChanged) this.retakeLineAnchors(op.path, op.strokeIds);
				inlineInk.save(op.path);
				break;
			case "recolour":
				// Whole or not at all, as a move: a stroke gone or recoloured since leaves the step spent.
				if (!recolourStands(inlineInk.strokes(op.path), op.strokeIds, op.before)) return;
				inlineInk.recolourStrokes(op.path, op.strokeIds, op.after);
				inlineInk.save(op.path);
				break;
		}
		const current = this.filePath();
		if (current === op.path) {
			const before = this.selection.size;
			this.selection.prune(
				new Set(inlineInk.strokes(current).map((s) => s.id)),
				new Set(),
				new Set()
			);
			// The repaint draws selection chrome only over a selection that is
			// still there; a box whose ink an undo just took stays drawn unless
			// the chrome is redrawn here.
			if (this.selection.size !== before) this.redrawSelectionUI();
		}
		this.scheduleRepaint();
		this.repaintPath(op.path);
	}



	/**
	 * Repaint every OTHER pane showing this note (ink belongs to the note).
	 *
	 * `damage` is for the per-sample gestures (live erase, lasso and space
	 * drags): those panes redraw only the rects that changed, where they
	 * used to re-rasterize the whole note every frame. Their stroke indexes
	 * are kept exact by the gesture through `currentIndexes`, so a partial
	 * repaint there finds the strokes where they now are. Without it, the
	 * whole note repaints, as for every boundary change.
	 */
	function repaintPath(this: InkOverlayPlugin, path: string, damage?: readonly BBox[]): void {
		for (const p of instances) {
			if (p === this || p.filePath() !== path) continue;
			// Rects in this pane's places mean nothing to a pane that shows the ink elsewhere: it repaints whole.
			if (damage && !this.lineAnchors.moved && !p.lineAnchors.moved) {
				for (const rect of damage) p.damage.addRect(rect);
				p.scheduleRepaint("partial");
			} else {
				p.scheduleRepaint();
			}
		}
	}

	/**
	 * The stroke index of every pane showing this note, this one included,
	 * that is current. A dirty one is left out: it rebuilds from the store at
	 * its next repaint, which reads the strokes as they are by then.
	 */
	function currentIndexes(this: InkOverlayPlugin, path: string): StrokeIndex[] {
		const out: StrokeIndex[] = [];
		for (const p of instances) {
			if (p.indexDirty || (p !== this && p.filePath() !== path)) continue;
			// Another pane showing ink moved to its lines holds its own copies, at its own corrections: it rebuilds from the store
			// at its next repaint instead.
			if (p !== this && (this.lineAnchors.moved || p.lineAnchors.moved)) {
				p.indexDirty = true;
				continue;
			}
			out.push(p.strokeIndex);
		}
		return out;
	}

	/**
	 * A live drag's translation, with every current index kept exact: each
	 * moved stroke leaves its old cells and enters its new ones. The drags
	 * used to mark the index dirty on every sample, and the repaint that
	 * followed rebuilt the whole note's index once per frame.
	 *
	 * Moving a stroke through the index costs about seven times what
	 * rebuilding it does (measured on 6000 strokes), so a drag that moves
	 * more than an eighth of the note (an insert-space drag near the top)
	 * marks the indexes dirty instead, and each pane rebuilds once at its
	 * next repaint.
	 */
	function moveLive(this: InkOverlayPlugin, path: string, ids: readonly string[], dx: number, dy: number): void {
		const indexes = this.currentIndexes(path);
		const all = inlineInk.strokes(path);
		if (indexes.length === 0 || ids.length * 8 > all.length) {
			inlineInk.moveStrokes(path, ids, dx, dy);
			for (const p of instances) {
				if (p === this || p.filePath() === path) p.indexDirty = true;
			}
			return;
		}
		const wanted = new Set(ids);
		const moving = all.filter((s) => wanted.has(s.id));
		// The index holds each stroke as shown; a moved stroke keeps its correction, and its copy is made again at the new
		// place, at the old copy's depth.
		const seen = moving.map((s) => this.lineAnchors.shownOf(s));
		for (const idx of indexes) for (const s of seen) idx.remove(s);
		inlineInk.moveStrokes(path, ids, dx, dy);
		for (const idx of indexes) moving.forEach((s, i) => idx.insertLike(this.lineAnchors.shownOf(s), seen[i]!));
	}

	function scheduleRepaint(this: InkOverlayPlugin, via = "other"): void {
		// Meaning is unchanged for every caller except the two hot paths:
		// "scroll" means only the camera moved (repaint blits and renders
		// the exposed bands), "partial" means the caller already added its
		// own damage rects. Everything else still repaints the world.
		if (via !== "scroll" && via !== "partial") {
			this.damage.addAll();
			this.indexDirty = true;
		}
		if (via === "scroll") this.lastScrollAskAt = performance.now();
		if (this.repaintQueued) {
			// A second request folded into the frame already queued. The
			// purged-canvas probe only fires on a frame that NOTHING but
			// scrolling asked for, so any other caller joining takes that
			// away - the frame is now doing work on somebody's behalf.
			if (via !== "scroll") this.repaintScrollOnly = false;
			return;
		}
		if (!this.container) return;
		this.repaintScrollOnly = via === "scroll";
		this.repaintQueued = true;
		scrollProbeSchedule(via);
		this.winRef.requestAnimationFrame(() => {
			// The first paint of arrived ink: the editor measures first, in this frame, so the ink is placed against the heights
			// the text has now (the column held for the ink re-wraps it), not the height map's estimate from before; the frame
			// would show the ink off its line until the measure the content's resize asks for, a frame later. A measure with
			// nothing changed stops at once; a move it makes folds into this paint (still queued). Once per arrival.
			if (this.inkPaintAwaitsMeasure) {
				this.inkPaintAwaitsMeasure = false;
				const v = this.view as unknown as { measure?: () => void } | null;
				if (v && typeof v.measure === "function") v.measure();
			}
			this.repaintQueued = false;
			this.inQueuedFrame = true;
			try {
				this.repaint();
			} finally {
				this.inQueuedFrame = false;
			}
		});
	}

	/** Whether `op` would apply now (the predicates above); an op whose note is gone (no path) is refused. */
	function inkOpStands(this: InkOverlayPlugin, op: InkOp, docChanged = false): boolean {
		const path = this.opPath(op);
		if (path === null) return false;
		switch (op.type) {
			case "add":
			case "remove":
				return true;
			case "move":
				return moveStands(path, op);
			case "replace":
				return replaceStands(path, op);
			case "attach":
				return attachStands({ ...op, path }, docChanged) !== null;
			case "transform":
				return transformStands(path, op);
			case "recolour":
				return recolourStands(inlineInk.strokes(path), op.strokeIds, op.before);
		}
	}

	/** Give the listed strokes of one kind a colour, as one history step; false when none of them changes. */
	function recolourInk(this: InkOverlayPlugin, ids: readonly string[], tool: InkTool, color: string): boolean {
		const hex = recolourHex(color);
		if (hex === null) return false;
		this.commitLiveDrag();
		const path = this.filePath();
		if (!path) return false;
		const edits = inlineInk.recolourEdits(path, ids, tool, hex);
		if (edits.strokeIds.length === 0) return false;
		inlineInk.recolourStrokes(path, edits.strokeIds, edits.after);
		inlineInk.save(path);
		this.dispatchInk({ type: "recolour", path, ...edits });
		this.scheduleRepaint();
		this.repaintPath(path);
		return true;
	}

export function installInkOps(proto: InkOverlayPlugin): void {
	installMethods(proto, {
		stampInkIdentity,
		dispatchInk,
		opPath,
		applyInkOp,
		inkOpStands,
		repaintPath,
		currentIndexes,
		moveLive,
		scheduleRepaint,
		recolourInk,
	});
}
