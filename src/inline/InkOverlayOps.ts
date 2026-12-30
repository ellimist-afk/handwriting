import { pieceParents } from "./InkPieceParents";
import { strokeRev } from "../ink/StrokeRev";
import { changedTies } from "../images/NoteImageAttach";
import { followRecord, hasOwner, packed, textTie, withoutRiders } from "../images/NoteImageFollow";
import { applyImageChange, imageChangeStands, type ImageChange } from "../images/NoteImageStore";
import { isolateHistory } from "@codemirror/commands";
import { BBox, InkStroke, type InkPoint, type InkTool } from "../ink/Stroke";
import { recolourHex, recolourStands } from "../ink/InkRecolour";
import { inkApplied, inkEffect, InkOp, mappedImageTies } from "./InkHistory";
import { applyAttachOp, shownList } from "./AttachFollow";
import { isOpaqueAttachment, refreshTarget, type AttachmentData, type AttachStep } from "./InkAttachments";
import { notifyInkChanged } from "./InkEvents";
import { StrokeIndex } from "../ink/StrokeIndex";
import { scrollProbeSchedule } from "./ScrollProbe";
import { installMethods } from "./InstallMethods";
import { inlineInk, instances, type InkOverlayPlugin } from "./InkOverlay";
import { inkUnderBlocks } from "./EarlyInk";
import { cutSource } from "./InlineInkStoreCommit";
import { applyBlockInkOp, isBlockInkOp } from "../blocks/BlockInkSession";
import { endBlockErasesOn } from "./InkOverlayGestureEnd";
import { nearSaved as near } from "./SavedPlace";
import { surfaceExtents } from "./SurfaceExtent";
import { blockSelection, recolourBlockSelection } from "./InkOverlayBlockLasso";

declare module "./InkOverlay" {
	interface InkOverlayPlugin {
		stampInkIdentity(op: InkOp): InkOp;
		dispatchInk(...ops: InkOp[]): void;
		opPath(op: InkOp): string | null;
		inkOpParked(op: InkOp): boolean;
		applyInkOp(op: InkOp, docChanged?: boolean): boolean;
		inkOpStands(op: InkOp, docChanged?: boolean): boolean;
		repaintPath(path: string, damage?: readonly BBox[]): void;
		currentIndexes(path: string): StrokeIndex[];
		moveLive(path: string, ids: readonly string[], dx: number, dy: number): boolean;
		scheduleRepaint(via?: string): void;
		recolourInk(ids: readonly string[], tool: InkTool, color: string): boolean;
	}
}

type RemovedRecord = WeakMap<readonly InkStroke[], ReadonlyMap<string, number>>;
const REMOVED_KEY = Symbol.for("handwriting.inkHistoryRemoved");
const keptAcrossLoads = (typeof window === "undefined" ? {} : window) as unknown as Record<symbol, RemovedRecord | undefined>;
const removedByHistory: RemovedRecord = (keptAcrossLoads[REMOVED_KEY] ??= new WeakMap());
const removedRides = new WeakMap<readonly InkStroke[], ImageChange>();

interface Carried { readonly dx: number; readonly dy: number }
const NOT_CARRIED: Carried = { dx: 0, dy: 0 };

const carriedOf = new WeakMap<object, Map<string, Carried>>();
const carriedNow = (path: string, id: string): Carried => {
	const rec = inlineInk.byPath.get(path);
	return (rec && carriedOf.get(rec)?.get(id)) ?? NOT_CARRIED;
};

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

type StrokeLook = Readonly<Pick<InkStroke, "tool" | "color" | "width" | "widthMode" | "pressureProfile" | "pressureSensitivity" | "gen" | "device" | "page">> & {
	readonly points: readonly InkPoint[];
	readonly carried: Carried;
};
const lookOf = (path: string, s: InkStroke): StrokeLook => ({ tool: s.tool, color: s.color, width: s.width, widthMode: s.widthMode,
	pressureProfile: s.pressureProfile, pressureSensitivity: s.pressureSensitivity, gen: s.gen, device: s.device, page: s.page,
	points: s.points.map((p) => ({ ...p })), carried: carriedNow(path, s.id) });

const leftAs = new WeakMap<readonly InkStroke[], readonly StrokeLook[]>();
const membersAs = new WeakMap<readonly InkStroke[], ReadonlySet<string>>();
type Samples = Pick<InkStroke, "id" | "createdAt" | "points">;
type Neighbours = { lower: readonly Samples[]; ambiguous: readonly Samples[] };
const cutNeighbours = new WeakMap<readonly InkStroke[], Neighbours>();
const sampled = new WeakMap<InkStroke, { rev: number; value: Samples }>();

function rememberLower(path: string, taken: readonly InkStroke[], indices: readonly number[], inserted: readonly InkStroke[]) {
	if (!taken.length || cutNeighbours.has(taken) || indices.length !== taken.length) return;
	const end = indices.reduce((max, i) => Math.max(max, i), 0) + 1 - taken.length;
	const added = new Set(inserted.map(s => s.id)), lower: Samples[] = [], ambiguous: Samples[] = [];
	const times = new Set<number>();
	function snapshot(s: InkStroke) {
		const rev = strokeRev(s);
		let entry = sampled.get(s);
		if (!entry || entry.rev !== rev) {
			const points = s.points.map(({ x, y, pressure, t }) => ({ x, y, pressure, t }));
			entry = { rev, value: { id: s.id, createdAt: s.createdAt, points } };
			sampled.set(s, entry);
		}
		return entry.value;
	}
	for (const s of inlineInk.byPath.get(path)?.strokes ?? []) {
		if (added.has(s.id)) continue;
		if (lower.length < end) {
			lower.push(snapshot(s));
			times.add(s.createdAt);
		} else if (times.has(s.createdAt)) ambiguous.push(snapshot(s));
	}
	for (const s of taken) if (times.has(s.createdAt)) ambiguous.push(snapshot(s));
	cutNeighbours.set(taken, { lower, ambiguous });
}

function restoredIndices(path: string, neighbours: Neighbours, live: readonly InkStroke[], at: readonly number[]) {
	const rec = inlineInk.byPath.get(path), pos = new Map<string, number>();
	const { lower, ambiguous } = neighbours;
	const parents = pieceParents([...lower, ...ambiguous], rec?.basePage?.strokes ?? []);
	const eligible = new Set(lower.map(s => s.id));
	for (let i = live.length - 1; i >= 0; i--) {
		let id = live[i]?.id;
		while (id !== undefined && !pos.has(id)) {
			pos.set(id, i);
			const parent = parents.get(id);
			id = (rec && cutSource(rec, id)) ?? (parent && eligible.has(parent) ? parent : undefined);
		}
	}
	let cursor = 0, after = 0;
	const cuts = at.map((index, i) => ({ index, i, slot: index }));
	cuts.sort((a, b) => a.index - b.index).forEach((cut, rank) => {
		while (cursor < cut.index - rank && cursor < lower.length) {
			const index = pos.get(lower[cursor++]!.id);
			if (index !== undefined) after = index + 1;
		}
		cut.slot = after;
	});
	const result = at.slice();
	cuts.sort((a, b) => a.slot - b.slot || a.index - b.index).forEach((cut, rank) => { result[cut.i] = cut.slot + rank; });
	return result;
}

const sameLook = (now: InkStroke, was: StrokeLook, dx: number, dy: number): boolean =>
	now.tool === was.tool && now.color === was.color && near(now.width, was.width, 3) && now.widthMode === was.widthMode &&
	now.pressureProfile === was.pressureProfile && now.pressureSensitivity === was.pressureSensitivity && now.gen === was.gen &&
	now.device === was.device && now.page === was.page && now.points.length === was.points.length &&
	now.points.every((p, i) => {
		const q = was.points[i]!;
		return near(p.x, q.x + dx, 2) && near(p.y, q.y + dy, 2) && near(p.pressure, q.pressure, 3) && near(p.t, q.t, 0);
	});

function carriedSince(path: string, now: InkStroke | undefined, was: StrokeLook): Carried | null {
	if (now === undefined) return null;
	const c = carriedNow(path, now.id), dx = c.dx - was.carried.dx, dy = c.dy - was.carried.dy;
	return sameLook(now, was, dx, dy) ? { dx, dy } : null;
}

type CarryPlan = ReadonlyMap<string, Carried>;
const sameCarry = (a: Carried, b: Carried): boolean => near(a.dx, b.dx, 2) && near(a.dy, b.dy, 2);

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

function replaceCarry(path: string, op: Extract<InkOp, { type: "replace" }>): { plan: CarryPlan; indices: number[] } | null {
	if (!inlineInk.holdsAll(path, op.removed.map((st) => st.id))) return null;
	const was = leftAs.get(op.removed) ?? op.removed.map((s) => lookOf(path, s));
	const byId = new Map((inlineInk.byPath.get(path)?.strokes ?? []).map((s) => [s.id, s] as const));
	const groupOf = strokeGroups(path, op), carry = new Map<string | null, Carried>();
	for (let i = 0; i < op.removed.length; i++) {
		const c = carriedSince(path, byId.get(op.removed[i]!.id), was[i]!), g = groupOf(op.removed[i]!.id), had = carry.get(g);
		if (!c || (had && !sameCarry(c, had))) return null;
		if (!had) carry.set(g, c);
	}
	const moves = [...carry.values()], members = membersAs.get(op.inserted);
	const common = moves.length === 0 ? NOT_CARRIED : moves.every((c) => sameCarry(c, moves[0]!)) ? moves[0]! : null;
	const plan = new Map<string, Carried>();
	for (const s of [...op.removed, ...op.inserted]) {
		const c = carry.get(groupOf(s.id)) ?? (members?.has(s.id) ? NOT_CARRIED : common);
		if (!c) return null;
		plan.set(s.id, c);
	}
	const neighbours = cutNeighbours.get(op.inserted);
	const redo = cutNeighbours.has(op.removed);
	if (!neighbours && !redo) return { plan, indices: op.insertedAt };
	const taking = new Set(op.removed.map(s => s.id));
	const live = [...byId.values()].filter(s => !taking.has(s.id));
	if (neighbours) return { plan, indices: restoredIndices(path, neighbours, live, op.insertedAt) };

	const slots = new Map<string, number>();
	let kept = 0;
	for (const id of byId.keys()) {
		if (taking.has(id)) slots.set(id, kept);
		else kept++;
	}
	const cuts = op.insertedAt.map((at, i) => ({ at, i, slot: at }));
	for (const cut of cuts) {
		const parent = groupOf(op.inserted[cut.i]!.id) ?? (op.removed.length === 1 ? op.removed[0]!.id : undefined);
		const slot = parent === undefined ? undefined : slots.get(parent);
		if (slot === undefined) return { plan, indices: op.insertedAt };
		cut.slot = slot;
	}
	const indices = op.insertedAt.slice();
	cuts.sort((a, b) => a.slot - b.slot || a.at - b.at).forEach((cut, rank) => { indices[cut.i] = cut.slot + rank; });
	return { plan, indices };
}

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

function takenIds(path: string, strokes: readonly InkStroke[]): string[] {
	const byId = new Map((inlineInk.byPath.get(path)?.strokes ?? []).map((s) => [s.id, s] as const)), drawn = leftAs.get(strokes);
	return strokes.filter((mine, i) => {
		const now = byId.get(mine.id);
		return now !== undefined && (sameLook(now, lookOf(path, mine), 0, 0) || (drawn !== undefined && carriedSince(path, now, drawn[i]!) !== null));
	}).map((s) => s.id);
}

function keepTaken(path: string, strokes: InkStroke[], taken: readonly InkStroke[]): void {
	const at = new Map(strokes.map((s, i) => [s.id, i] as const));
	for (const s of taken) {
		const i = at.get(s.id)!, mine = strokes[i]!;
		if (mine !== s && !sameLook(s, lookOf(path, mine), 0, 0)) strokes[i] = s;
	}
}

const moveStands = (path: string, op: Extract<InkOp, { type: "move" }>): boolean =>
	inlineInk.holdsAll(path, op.strokeIds) && (!op.from || inlineInk.standsAt(path, op.strokeIds, op.from));
const replaceStands = (path: string, op: Extract<InkOp, { type: "replace" }>): boolean => replaceCarry(path, op) !== null;
const transformStands = (path: string, op: Extract<InkOp, { type: "transform" }>): boolean =>
	inlineInk.holdsAll(path, op.strokeIds) && inlineInk.standsAt(path, op.strokeIds, op.before.map((s) => s.points[0]!));

export function attachStands(op: AttachStep & { path: string }, docChanged = false): AttachmentData[] | null {
	const list = applyAttachOp(inlineInk.attachments(op.path), op, docChanged);
	if (!list) return null;
	if (op.settle && !inlineInk.holdsAll(op.path, op.settle.strokeIds)) return null;
	return list;
}

export function takesHeldInk(o: InkOverlayPlugin, ops: readonly InkOp[]): boolean {
	const attaches = ops.filter((op): op is Extract<InkOp, { type: "attach" }> => op.type === "attach"), own = new Set(attaches.map((op) => op.id));
	return attaches.some((op) => {
		const path = o.opPath(op);
		if (path === null || !op.after) return false;
		const had = new Set(op.before?.strokeIds), live = new Set(inlineInk.recordIds(path));
		const joining = op.after.strokeIds.filter((id) => !had.has(id) && live.has(id));
		return joining.length > 0 && hasOwner(inlineInk.attachments(path).filter((a) => !own.has(a.id)), joining);
	});
}

	function stampInkIdentity(this: InkOverlayPlugin, op: InkOp): InkOp {
		if (op.historyIdentity === undefined) {
			op = { ...op, historyIdentity: inlineInk.captureHistoryIdentity(op.path) };
		}
		if (op.pageId === undefined) {
			const id = inlineInk.pageIdOf(op.path);
			if (id) op = { ...op, pageId: id };
		}
		if (op.type === "add" && !leftAs.has(op.strokes)) leftAs.set(op.strokes, op.strokes.map((s) => lookOf(op.path, s)));
		if (op.type === "replace") {
			const path = op.path, members = new Set<string>();
			for (const a of inlineInk.attachments(path)) if (!isOpaqueAttachment(a)) for (const id of a.strokeIds) members.add(id);
			rememberLower(path, op.removed, op.removedAt, op.inserted);
			for (const list of [op.removed, op.inserted]) {
				if (!leftAs.has(list)) leftAs.set(list, list.map((s) => lookOf(path, s)));
				if (!membersAs.has(list)) membersAs.set(list, new Set(list.filter((s) => members.has(s.id)).map((s) => s.id)));
			}
		}
		if (op.type === "move" && op.from === undefined) {
			const byId = new Map(inlineInk.strokes(op.path).map((s) => [s.id, s] as const));
			const at = op.strokeIds.map((id) => byId.get(id)?.points[0]);
			if (at.every((p) => p !== undefined)) {
				const { dx, dy } = op;
				op = { ...op, from: at.map((p) => ({ x: p.x - dx, y: p.y - dy })) };
			}
		} else if (op.type === "remove" && op.next === undefined && Array.isArray(op.indices) && op.indices.length === op.strokes.length) {
			rememberLower(op.path, op.strokes, op.indices, []);
			const before: string[] = inlineInk.recordIds(op.path);
			const indices = op.indices;
			const order = op.strokes.map((s, i) => ({ id: s.id, at: indices[i]! })).sort((a, b) => a.at - b.at);
			for (const { id, at } of order) before.splice(Math.min(Math.max(at, 0), before.length), 0, id);
			const pos = new Map(before.map((id, i) => [id, i] as const));
			const next = op.strokes.map((s) => before[pos.get(s.id)! + 1] ?? null);
			const prev = op.strokes.map((s) => before[pos.get(s.id)! - 1] ?? null);
			op = { ...op, next, prev };
		}
		return op;
	}

	function dispatchInk(this: InkOverlayPlugin, ...ops: InkOp[]): void {
		const effects = ops.map((op) => inkEffect.of(isBlockInkOp(op) ? op : this.stampInkIdentity(op)));
		try {
			this.view.dispatch({
				effects: effects.length === 1 ? effects[0]! : effects,
				annotations: [inkApplied.of(true), isolateHistory.of("full")],
			});
		} catch (err) {
			console.error("[handwriting] ink history dispatch failed", err);
		}
	}

	function opPath(this: InkOverlayPlugin, op: InkOp): string | null {
		if (op.historyIdentity !== undefined) {
			return inlineInk.pathForHistoryIdentity(op.historyIdentity);
		}
		if (op.pageId === undefined) return op.path;
		return inlineInk.pathForPageId(op.pageId);
	}

function replayImages(o: InkOverlayPlugin, path: string, images: ImageChange, apply = false): boolean {
	const rec = inlineInk.record(path), change = images.ties;
	const run = apply ? applyImageChange : imageChangeStands;
	if (!change || ![...change.before, ...change.after].some(textTie)) return run(rec, images);
	const live = new Map(inlineInk.attachments(path).map(a => [a.id, a]));
	let doc: string | undefined;
	const resolve = (entry: AttachmentData, checking: boolean): AttachmentData => {
		const a = textTie(entry);
		if (!a) return entry;
		const current = live.get(a.id), now = current && textTie(current);
		if (checking && current === entry) return entry;
		const t = a.target;
		doc ??= o.view.state.doc.toString();
		const mapped = mappedImageTies.has(entry) && t.from < t.to && t.to <= doc.length;
		const target = mapped ? refreshTarget(t, doc)
			: o.lineAnchors.follow.putBack(a.v === 3 ? followRecord(a) : a, doc);
		if (!target) return entry;
		if (checking && now && now.v === a.v && now.target.kind === target.kind &&
			now.target.from === target.from && now.target.to === target.to && now.target.text === target.text) {
			return a.v === 3 ? packed({ ...a, target: now.target }) : { ...a, target: now.target, shown: now.shown };
		}
		if (target === t) return entry;
		return a.v === 3 ? packed({ ...a, target: { ...t, ...target } }) : { ...a, target };
	};
	const before = change.before.map(entry => resolve(entry, true));
	const after = change.after.map(entry => resolve(entry, false));
	if (!run(rec, { ...images, ties: { ...change, before, after } })) return false;
	if (apply) before.forEach((entry, i) => { change.before[i] = entry; });
	return true;
}

	function inkOpParked(this: InkOverlayPlugin, op: InkOp): boolean {
		if (isBlockInkOp(op) || op.historyIdentity === undefined) return false;
		return inlineInk.pathForHistoryIdentity(op.historyIdentity) === null && !inlineInk.historyIdentityRetired(op.historyIdentity);
	}

	function applyInkOp(this: InkOverlayPlugin, op: InkOp, docChanged = false): boolean {
		if (isBlockInkOp(op)) {
			return applyBlockInkOp(op, endBlockErasesOn);
		}
		this.endLiveGestureForHistory();
		const path = this.opPath(op);
		if (path === null) return false;
		if (path !== op.path) op = { ...op, path };
		switch (op.type) {
			case "add": {
				const strokes = op.strokes, took = removedByHistory.get(strokes);
				if (!took && op.redoOfEarlierLoad) return false;
				const pick = (_: unknown, i: number): boolean => !took || took.has(strokes[i]!.id);
				const back = strokes.filter(pick);
				if (back.length === 0) return false;
				const rides = removedRides.get(strokes);
				if (rides && !applyImageChange(inlineInk.record(path), rides)) return false;
				const part = took !== undefined && took.size < strokes.length && op.indices?.length !== strokes.length;
				const neighbours = cutNeighbours.get(strokes);
				const at = part ? back.map(s => took.get(s.id)!) : op.indices?.filter(pick);
				const live = inlineInk.byPath.get(path)?.strokes ?? [];
				const here = neighbours && new Set(live.map(s => s.id));
				const prior = new Set(op.prev);
				const gap = here && neighbours?.lower.some(s => prior.has(s.id) && !here.has(s.id));
				if (neighbours && gap && at && back.length === strokes.length) {
					inlineInk.applyAdd(op.path, back, restoredIndices(path, neighbours, live, at));
				} else inlineInk.applyAdd(op.path, back, at, {
					next: op.next?.filter(pick),
					prev: op.prev?.filter(pick),
				});
				notifyInkChanged(op.path);
				break;
			}
			case "remove": {
				const take = takenIds(op.path, op.strokes);
				removedRides.delete(op.strokes);
				const prior = inlineInk.attachments(path);
				if (take.length && prior.length) {
					const next = withoutRiders(prior, take);
					const ties = changedTies(next, prior, inlineInk.images(path));
					if (ties) {
						removedRides.set(op.strokes, { before: [], after: [], ties, restoring: take });
						inlineInk.setAttachments(path, next, false, true);
					}
				}
				const gone = take.length > 0 ? inlineInk.applyRemove(op.path, take) : [];
				keepTaken(path, op.strokes, gone.map((g) => g.stroke));
				removedByHistory.set(op.strokes, new Map(gone.map((g) => [g.stroke.id, g.index])));
				if (gone.length === 0) return false;
				break;
			}
			case "move":
				if (!moveStands(op.path, op)) return false;
				if (op.images && !replayImages(this, op.path, op.images, true)) return false;
				if (!docChanged) surfaceExtents.movingInk(op.path, op.strokeIds, inlineInk.record(op.path).strokes);
				inlineInk.moveStrokes(op.path, op.strokeIds, op.dx, op.dy);
				if (!docChanged) this.retakeLineAnchors(op.path, op.strokeIds);
				inlineInk.save(op.path);
				break;
			case "replace": {
				const carried = replaceCarry(op.path, op);
				if (!carried) return false;
				if (op.images && !replayImages(this, op.path, op.images, true)) return false;
				if (op.images && !op.removed.length && !op.inserted.length) { inlineInk.save(op.path); break; }
				inlineInk.takeLive(op.path, op.removed.map((st) => st.id));
				inlineInk.applyAddLive(op.path, op.inserted, carried.indices);
				carryPutBack(op.path, op.inserted, carried.plan);
				inlineInk.save(op.path);
				break;
			}
			case "attach": {
				if (!this.applyAttachSettle(op, docChanged)) return false;
				const follow = this.lineAnchors.follow, list = follow.attachments;
				if (!docChanged && !follow.followsText(op.id)) {
					const kept = list.map((a) => a.id === op.id ? shownList(follow, [a])[0]! : a);
					if (kept.some((a, i) => a !== list[i])) { follow.setList(kept); inlineInk.setAttachments(op.path, kept, true); }
				}
				break;
			}
			case "transform":
				if (!transformStands(op.path, op)) return false;
				if (op.images && !replayImages(this, op.path, op.images, true)) return false;
				surfaceExtents.movingInk(op.path, op.strokeIds, inlineInk.record(op.path).strokes);
				inlineInk.rewriteStrokes(op.path, op.strokeIds.map((id, i) => ({ id, shape: op.after[i]! })));
				if (!docChanged) this.retakeLineAnchors(op.path, op.strokeIds);
				inlineInk.save(op.path);
				break;
			case "recolour":
				if (!recolourStands(inlineInk.strokes(op.path), op.strokeIds, op.before)) return false;
				inlineInk.recolourStrokes(op.path, op.strokeIds, op.after);
				inlineInk.save(op.path);
				break;
		}
		const current = this.filePath();
		if (current === op.path && !blockSelection(this)) {
			const before = this.selection.size;
			this.selection.prune(
				new Set(inlineInk.strokes(current).map((s) => s.id)),
				new Set(),
				new Set(inlineInk.images(current).map(i => i.id))
			);
			if (this.selection.size !== before) this.redrawSelectionUI();
		}
		inkUnderBlocks(this);
		this.scheduleRepaint();
		this.repaintPath(op.path);
		return true;
	}



	function repaintPath(this: InkOverlayPlugin, path: string, damage?: readonly BBox[]): void {
		for (const p of instances) {
			if (p === this || p.filePath() !== path) continue;
			if (damage && !this.lineAnchors.moved && !p.lineAnchors.moved) {
				for (const rect of damage) p.damage.addRect(rect);
				p.scheduleRepaint("partial");
			} else {
				p.scheduleRepaint();
			}
		}
	}

	function currentIndexes(this: InkOverlayPlugin, path: string): StrokeIndex[] {
		const out: StrokeIndex[] = [];
		for (const p of instances) {
			if (p.indexDirty || (p !== this && p.filePath() !== path)) continue;
			if (p !== this && (this.lineAnchors.moved || p.lineAnchors.moved)) {
				p.indexDirty = true;
				continue;
			}
			out.push(p.strokeIndex);
		}
		return out;
	}

	function moveLive(this: InkOverlayPlugin, path: string, ids: readonly string[], dx: number, dy: number): boolean {
		const indexes = this.currentIndexes(path);
		const all = inlineInk.strokes(path);
		if (indexes.length === 0 || ids.length * 8 > all.length) {
			const moved = inlineInk.moveStrokes(path, ids, dx, dy);
			for (const p of instances) {
				if (p === this || p.filePath() === path) p.indexDirty = true;
			}
			return moved;
		}
		const wanted = new Set(ids);
		const moving = all.filter((s) => wanted.has(s.id));
		const seen = moving.map((s) => this.lineAnchors.shownOf(s));
		for (const idx of indexes) for (const s of seen) idx.remove(s);
		const moved = inlineInk.moveStrokes(path, ids, dx, dy);
		for (const idx of indexes) moving.forEach((s, i) => idx.insertLike(this.lineAnchors.shownOf(s), seen[i]!));
		return moved;
	}

	function scheduleRepaint(this: InkOverlayPlugin, via = "other"): void {
		if (via !== "scroll" && via !== "partial") {
			this.damage.addAll();
			this.indexDirty = true;
		}
		if (via === "scroll") this.lastScrollAskAt = performance.now();
		if (this.repaintQueued) {
			if (via !== "scroll") this.repaintScrollOnly = false;
			return;
		}
		if (!this.container) return;
		this.repaintScrollOnly = via === "scroll";
		this.repaintQueued = true;
		scrollProbeSchedule(via);
		this.winRef.requestAnimationFrame(() => {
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

	function inkOpStands(this: InkOverlayPlugin, op: InkOp, docChanged = false): boolean {
		const path = this.opPath(op);
		if (path === null) return false;
		switch (op.type) {
			case "add":
			case "remove":
				return true;
			case "move":
				return (!op.images || replayImages(this, path, op.images)) && moveStands(path, op);
			case "replace":
				if (op.images && !replayImages(this, path, op.images)) return false;
				return replaceStands(path, op);
			case "attach":
				return attachStands({ ...op, path }, docChanged) !== null;
			case "transform":
				return (!op.images || replayImages(this, path, op.images)) && transformStands(path, op);
			case "recolour":
				return recolourStands(inlineInk.strokes(path), op.strokeIds, op.before);
		}
	}

	function recolourInk(this: InkOverlayPlugin, ids: readonly string[], tool: InkTool, color: string): boolean {
		const hex = recolourHex(color);
		if (hex === null) return false;
		const inBlock = recolourBlockSelection(this, ids, tool, hex);
		if (inBlock !== null) return inBlock;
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
		inkOpParked,
		applyInkOp,
		inkOpStands,
		repaintPath,
		currentIndexes,
		moveLive,
		scheduleRepaint,
		recolourInk,
	});
}
