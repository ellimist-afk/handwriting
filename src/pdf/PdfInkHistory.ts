import type { PdfLinkData } from "../model/PageData";
import { InkStroke } from "../ink/Stroke";
import { InkOp, invertInkOp } from "../inline/InkHistory";

export const HISTORY_LIMIT = 100;

export function applyOp(strokes: readonly InkStroke[], op: InkOp): InkStroke[] {
	const out = [...strokes];
	switch (op.type) {
		case "add": {
			const seen = new Set(out.map((s) => s.id));
			const order = eraseSlots.get(op.strokes);
			if (order) {
				const missing = new Map(op.strokes.filter(st => !seen.has(st.id)).map(st => [st.id, st]));
				for (const id of [...order.slots.keys()].reverse()) {
					const st = missing.get(id);
					if (st) restoreWhole(out, st, order);
				}
				return out;
			}
			if (!op.indices) {
				for (const s of op.strokes) {
					if (seen.has(s.id)) continue;
					out.push(s);
					seen.add(s.id);
				}
				return out;
			}
			const pairs = op.strokes.map((s, i) => ({ s, at: op.indices![i] ?? out.length }));
			pairs.sort((a, b) => a.at - b.at);
			for (const { s, at } of pairs) {
				if (seen.has(s.id)) continue;
				out.splice(Math.min(at, out.length), 0, s);
				seen.add(s.id);
			}
			return out;
		}
		case "remove": {
			const gone = new Set(op.strokes.map((s) => s.id));
			return out.filter((s) => !gone.has(s.id));
		}
		case "move": {
			const moving = new Set(op.strokeIds);
			return out.map((s) =>
				moving.has(s.id)
					? editedStroke(s, {
							...s,
							points: s.points.map((p) => ({ ...p, x: p.x + op.dx, y: p.y + op.dy })),
							bbox: { ...s.bbox, x: s.bbox.x + op.dx, y: s.bbox.y + op.dy },
						})
					: s
			);
		}
		case "replace": {
			const gone = new Set(op.removed.map((s) => s.id));
			const kept = out.filter((s) => !gone.has(s.id));
			const seen = new Set(kept.map((s) => s.id));
			const pairs = op.inserted.map((s, i) => ({ s, at: op.insertedAt[i] ?? kept.length }));
			pairs.sort((a, b) => a.at - b.at);
			for (const { s, at } of pairs) {
				if (seen.has(s.id)) continue;
				kept.splice(Math.min(at, kept.length), 0, s);
				seen.add(s.id);
			}
			return kept;
		}
		case "attach":
			return out;
		case "transform":
			return out;
		case "recolour": {
			const to = new Map(op.strokeIds.map((id, i) => [id, op.after[i]!] as const));
			return out.map((s) => {
				const color = to.get(s.id);
				return color === undefined || color === s.color ? s : editedStroke(s, { ...s, color });
			});
		}
	}
}

export const splitParents = new WeakMap<readonly InkStroke[], ReadonlyMap<string, string>>();

type Parents = Map<string, string>;
const ancestors = new WeakMap<InkStroke, Parents>();
const byDocument = new WeakMap<object, Parents>();

export function cutFrom(document: object, piece: string): string | undefined {
	return byDocument.get(document)?.get(piece);
}

let cuts = 0;
type FirstCut = { parent: string; order: number };
const firstCuts = new WeakMap<Parents, Map<string, FirstCut>>();

function recordCut(table: Parents, piece: string, parent: string): void {
	table.set(piece, parent);
	let first = firstCuts.get(table);
	if (!first) firstCuts.set(table, first = new Map<string, FirstCut>());
	if (!first.has(piece)) first.set(piece, { parent, order: ++cuts });
}

export function rememberCut(stroke: InkStroke, pieces: readonly InkStroke[], parents?: Parents): void {
	const table = parents ?? ancestors.get(stroke) ?? new Map<string, string>();
	ancestors.set(stroke, table);
	for (const piece of pieces) {
		if (piece.id !== stroke.id) recordCut(table, piece.id, stroke.id);
		ancestors.set(piece, table);
	}
}

export function rememberDepth(document: object, live: readonly InkStroke[], op: InkOp, sources?: ReadonlyMap<string, string>): void {
	if (op.type !== "remove" && op.type !== "replace") return;
	let parents = byDocument.get(document);
	if (!parents) byDocument.set(document, parents = new Map<string, string>());
	if (op.type === "replace") {
		for (const stroke of op.removed) ancestors.set(stroke, parents);
		if (sources) {
			for (const [piece, parent] of sources) if (piece !== parent) recordCut(parents, piece, parent);
		}
		return;
	}
	for (const st of op.strokes) ancestors.set(st, parents);
	const take = readTake(live, new Set(op.strokes.map(s => s.id)));
	const present = piecesOnPage(live, op.strokes);
	const before = eraseSlots.get(op.strokes);
	const kept = plainSlots(parents, live, op.strokes, take.slots, before && keepAway(take, before, live, parents, present));
	eraseSlots.set(op.strokes, { ...take, present, kept });
}

type Apart = { pairs: Map<string, Set<string>>; placed: Set<string> };
const apart = new WeakMap<Parents, Apart>();

function differs(far: Apart, parents: Parents, a: string, b: string): boolean {
	if (!far.pairs.size) return false;
	let n = parents.size;
	for (let x: string | undefined = a; x !== undefined && n >= 0; x = far.placed.has(x) ? undefined : parents.get(x), n--) {
		const set = far.pairs.get(x);
		if (!set?.size) continue;
		let m = parents.size;
		for (let y: string | undefined = b; y !== undefined && m >= 0; y = far.placed.has(y) ? undefined : parents.get(y), m--) {
			if (set.has(y)) return true;
		}
	}
	return false;
}

type Paired = { at: Map<string, number>; ids: Set<string>; places: Map<number | undefined, number[]> };
function pairedInk(far: Apart, parents: Parents, live: readonly InkStroke[]): Paired {
	const ink: Paired = { at: new Map<string, number>(), ids: new Set<string>(), places: new Map<number | undefined, number[]>() };
	live.forEach((st, i) => {
		ink.at.set(st.id, i);
		let any = false, n = parents.size;
		for (let x: string | undefined = st.id; x !== undefined && !any && n >= 0; x = far.placed.has(x) ? undefined : parents.get(x), n--) {
			any = !!far.pairs.get(x)?.size;
		}
		if (!any) return;
		ink.ids.add(st.id);
		const places = ink.places.get(st.page);
		if (places) places.push(i);
		else ink.places.set(st.page, [i]);
	});
	return ink;
}

function plainSlot(far: Apart, parents: Parents, live: readonly InkStroke[], stroke: InkStroke, slot: EraseSlot, ink: Paired): EraseSlot {
	const at = ink.at.get(stroke.id);
	if (at === undefined) return slot;
	const own = ink.ids.has(stroke.id);
	let lower = 0;
	for (const place of ink.places.get(stroke.page) ?? []) if (place < at) lower++;
	if (!own && lower < 2) return slot;
	const ids: string[] = [];
	let changed = false;
	if (own) {
		for (let i = live.length - 1; i > at; i--) {
			const st = live[i]!;
			if (st.page === stroke.page && differs(far, parents, stroke.id, st.id)) ids.push(st.id);
		}
	}
	if (ids.length) changed = true;
	for (let next = slot; next; next = next.below) {
		if (own && differs(far, parents, stroke.id, next.id)) changed = true;
		else ids.push(next.id);
	}
	for (let a = 1; a < ids.length; a++) {
		const id = ids[a]!;
		if (!ink.ids.has(id)) continue;
		let b = a;
		for (; b > 0 && differs(far, parents, id, ids[b - 1]!); b--) ids[b] = ids[b - 1]!;
		if (b === a) continue;
		ids[b] = id;
		changed = true;
	}
	if (!changed) return slot;
	let plain: EraseSlot = undefined;
	for (let i = ids.length - 1; i >= 0; i--) plain = { id: ids[i]!, below: plain };
	return plain;
}

function plainSlots(parents: Parents, live: readonly InkStroke[], taken: readonly InkStroke[], slots: Map<string, EraseSlot>, kept: Map<string, EraseSlot> | undefined) {
	const far = apart.get(parents);
	if (!far?.pairs.size) return kept;
	const ink = pairedInk(far, parents, live);
	if (ink.ids.size < 2) return kept;
	for (const st of taken) {
		if (!slots.has(st.id)) continue;
		const own = slots.get(st.id);
		const plain = plainSlot(far, parents, live, st, own, ink);
		if (plain === own) continue;
		kept ??= new Map<string, EraseSlot>();
		if (!kept.has(st.id)) kept.set(st.id, own);
		slots.set(st.id, plain);
	}
	return kept;
}

function readTake(live: readonly InkStroke[], taken: ReadonlySet<string>) {
	const slots = new Map<string, EraseSlot>(), following = new Map<string, string>();
	const lower = new Map<number | undefined, EraseSlot>();
	const tops = new Map<number | undefined, EraseSlot>();
	const preceding = new Map<string, string>();
	let previous: InkStroke | undefined;
	for (const st of live) {
		const below = lower.get(st.page);
		const node = { id: st.id, below };
		if (taken.has(st.id)) {
			slots.set(st.id, below);
			tops.set(st.page, node);
			if (previous && previous.page !== st.page) preceding.set(st.id, previous.id);
		} else previous = st;
		lower.set(st.page, node);
	}
	let boundary: string | undefined;
	for (let i = live.length - 2; i >= 0; i--) {
		const st = live[i]!, next = live[i + 1]!;
		if (st.page !== next.page) boundary = next.id;
		if (boundary && taken.has(st.id)) following.set(st.id, boundary);
	}
	const read = new Map<number | undefined, EraseSlot>();
	for (const page of tops.keys()) read.set(page, lower.get(page));
	return { slots, following, preceding, tops, read };
}

function readPages(live: readonly InkStroke[], taken: readonly InkStroke[]) {
	const read = new Map<number | undefined, EraseSlot>();
	for (const st of taken) read.set(st.page, undefined);
	for (const st of live) {
		if (read.has(st.page)) read.set(st.page, { id: st.id, below: read.get(st.page) });
	}
	return read;
}

function exactPlace(list: readonly InkStroke[], page: readonly number[], stroke: InkStroke, order: Taken): number | undefined {
	if (!order.slots.has(stroke.id)) return undefined;
	let j = page.length - 1, place: number | undefined;
	for (let next = order.read?.get(stroke.page); next; next = next.below) {
		if (next.id === stroke.id) place = j + 1;
		else if (j >= 0 && list[page[j]!]!.id === next.id) j--;
		else if (!order.slots.has(next.id)) return undefined;
	}
	return j < 0 ? place : undefined;
}

function keepAway(take: ReturnType<typeof readTake>, before: Taken, live: readonly InkStroke[], parents: Parents, present: Set<string> | undefined) {
	const seen = new Set<string>(), split = new Set<string>();
	for (const st of live) {
		if (!take.tops.has(st.page)) continue;
		seen.add(st.id);
		for (let id = parents.get(st.id); id && !split.has(id); id = parents.get(id)) split.add(id);
	}
	const here = (id: string) => split.has(id) || cutFromAny(id, seen, parents);
	for (const id of before.present ?? []) if (!here(id)) present?.add(id);
	let kept: Map<string, EraseSlot> | undefined;
	for (const [page, top] of take.tops) {
		const old: string[] = [], oldAt = new Map<string, number>();
		let away = false;
		for (let next = before.tops?.get(page); next; next = next.below) {
			oldAt.set(next.id, old.length);
			old.push(next.id);
			if (!here(next.id)) away = true;
		}
		if (!away) continue;
		const ids: string[] = [], gone = new Set<string>();
		let j = 0;
		const flush = (to: number) => {
			for (; j < to; j++) {
				if (here(old[j]!)) continue;
				ids.push(old[j]!);
				gone.add(old[j]!);
			}
		};
		for (let next = top; next; next = next.below) {
			const k = oldAt.get(next.id);
			if (k !== undefined && k >= j) {
				flush(k);
				j = k + 1;
			}
			ids.push(next.id);
		}
		flush(old.length);
		kept ??= new Map<string, EraseSlot>();
		let slot: EraseSlot = undefined;
		for (let i = ids.length - 1; i >= 0; i--) {
			const id = ids[i]!;
			if (take.slots.has(id)) kept.set(id, slot);
			slot = gone.has(id) ? { id, below: slot, away: true } : { id, below: slot };
		}
		take.tops.set(page, slot);
	}
	return kept;
}

function cutFromAny(id: string, set: ReadonlySet<string> | undefined, parents: Parents | undefined): boolean {
	if (!set?.size) return false;
	if (set.has(id)) return true;
	let next = parents?.get(id);
	if (next === undefined) return false;
	const seen = new Set<string>([id]);
	for (; next && !seen.has(next); next = parents?.get(next)) {
		if (set.has(next)) return true;
		seen.add(next);
	}
	return false;
}

function piecesOnPage(live: readonly InkStroke[], taken: readonly InkStroke[]): Set<string> | undefined {
	const parents = taken.map(st => ancestors.get(st)).find(table => table !== undefined);
	if (!parents) return undefined;
	const lines = new Set<string>();
	for (const st of taken) {
		for (let id = parents.get(st.id); id && !lines.has(id); id = parents.get(id)) lines.add(id);
	}
	if (!lines.size) return undefined;
	const present = new Set<string>();
	for (const st of live) if (cutFromAny(st.id, lines, parents)) present.add(st.id);
	return present;
}

function editedStroke(previous: InkStroke, next: InkStroke): InkStroke {
	const from = ancestors.get(previous);
	if (from) ancestors.set(next, from);
	return next;
}

export type EraseSlot = { id: string; below: EraseSlot; away?: true } | undefined;
type Taken = {
	slots: ReadonlyMap<string, EraseSlot>;
	following: ReadonlyMap<string, string>;
	preceding?: ReadonlyMap<string, string>;
	present?: ReadonlySet<string>;
	kept?: ReadonlyMap<string, EraseSlot>;
	seen?: ReadonlySet<string>;
	again?: ReadonlyMap<string, EraseSlot>;
	back?: ReadonlySet<string>;
	tops?: ReadonlyMap<number | undefined, EraseSlot>;
	read?: ReadonlyMap<number | undefined, EraseSlot>;
};
export const eraseSlots = new WeakMap<readonly InkStroke[], Taken>();
type Replacement = Extract<InkOp, { type: "replace" }>;

function restoreWhole(list: InkStroke[], stroke: InkStroke, order: Taken): void {
	const slot = order.slots.get(stroke.id);
	const kept = order.kept?.has(stroke.id) ? order.kept.get(stroke.id) : slot;
	const following = order.following.get(stroke.id), preceding = order.preceding?.get(stroke.id);
	const present = order.present;
	const parents = ancestors.get(stroke);
	const first = parents && firstCuts.get(parents);
	let far = parents && apart.get(parents);
	const moved = (a: string, b: string) => !!far && differs(far, parents!, a, b);
	const mine = new Map<string, number>();
	for (let piece = stroke.id, cut = first?.get(piece); cut && !mine.has(cut.parent); piece = cut.parent, cut = first?.get(piece)) {
		mine.set(cut.parent, cut.order);
	}
	const page: number[] = [];
	const positions = new Map<string, number>(), reached = new Map<string, number>();
	const above = new Set<string>();
	let boundary = list.length;
	list.forEach((s, i) => {
		if (s.id === following) boundary = i;
		if (s.page !== stroke.page) return;
		page.push(i);
		positions.set(s.id, i);
		for (let from = parents?.get(s.id); from && reached.get(from) !== i; from = parents?.get(from)) {
			reached.set(from, i);
			const top = positions.get(from);
			if (top === undefined || !moved(s.id, list[top]!.id)) positions.set(from, i);
		}
		if (!first || !mine.size || mine.has(s.id)) return;
		let cut = first.get(s.id);
		const walked = new Set<string>();
		while (cut && !mine.has(cut.parent) && !walked.has(cut.parent)) {
			walked.add(cut.parent);
			cut = first.get(cut.parent);
		}
		const ours = cut && mine.get(cut.parent);
		if (cut && ours !== undefined && cut.order > ours) above.add(s.id);
	});
	let anchor: number | undefined;
	for (let next = slot; next && anchor === undefined; next = next.below) {
		anchor = positions.get(next.id);
		const visited = new Set<string>();
		for (let parent = parents?.get(next.id); anchor === undefined && parent && !visited.has(parent); parent = parents?.get(parent)) {
			visited.add(parent);
			anchor = positions.get(parent);
		}
	}
	const rest = anchor === undefined ? undefined : list[anchor]!.id;
	const part = mine.size > 0;
	const redone = part && order.again?.has(stroke.id) === true;
	const latest = redone ? order.again!.get(stroke.id) : kept;
	const there = redone ? order.back : present;
	const lower = new Set<string>(), away = new Set<string>(), before = new Set<string>();
	for (let next = latest; next; next = next.below) (next.away ? away : lower).add(next.id);
	if (redone) for (let next = kept; next; next = next.below) before.add(next.id);
	const exact = exactPlace(list, page, stroke, order);
	const higher = new Set<string>();
	if (!part && exact === undefined) {
		let next = order.read?.get(stroke.page);
		for (; next && next.id !== stroke.id; next = next.below) higher.add(next.id);
		if (!next) higher.clear();
	}
	const under: boolean[] = [], hold: number[] = [];
	const count = [0, 0, 0];
	let off = 0;
	page.forEach((i, j) => {
		const s = list[i]!;
		under[j] = rest !== undefined && (i === anchor || (i < anchor!) !== moved(s.id, rest));
		const lay = away.has(s.id) || cutFromAny(s.id, lower, parents);
		const low = redone && cutFromAny(s.id, before, parents);
		const down = lay && !above.has(s.id) && !(redone && !low && cutFromAny(s.id, order.seen, parents));
		const up = !lay && (part ? above.has(s.id) && !low && cutFromAny(s.id, there, parents) : cutFromAny(s.id, higher, parents));
		hold[j] = (under[j] ? down : up) ? 2 : part && (under[j] ? up : down) ? 0 : 1;
		if (!under[j]) return;
		off++;
		count[hold[j]]!++;
	});
	let best = 0, held = anchor === undefined;
	let least = [...count], fewest = off;
	page.forEach((i, j) => {
		count[hold[j]!]! += under[j] ? -1 : 1;
		off += under[j] ? -1 : 1;
		const over = anchor === undefined || i >= anchor;
		const better = count[2] !== least[2] ? count[2]! < least[2]!
			: count[1] !== least[1] ? count[1]! < least[1]!
			: count[0] !== least[0] ? count[0]! > least[0]!
			: over !== held ? over
			: off < fewest;
		if (!better) return;
		best = j + 1;
		held = over;
		least = [...count];
		fewest = off;
	});
	if (exact !== undefined) best = exact;
	let at = best === 0 ? 0 : page[best - 1]! + 1;
	if (parents) {
		const crossed = page.filter((_, j) => (j < best) !== under[j]).map(i => list[i]!.id);
		if (far || crossed.length) {
			if (!far) apart.set(parents, far = { pairs: new Map<string, Set<string>>(), placed: new Set<string>() });
			const pairs = far.pairs;
			for (const id of pairs.get(stroke.id) ?? []) {
				const other = pairs.get(id);
				other?.delete(stroke.id);
				if (other && !other.size) pairs.delete(id);
			}
			if (crossed.length) pairs.set(stroke.id, new Set(crossed));
			else pairs.delete(stroke.id);
			for (const id of crossed) {
				let other = pairs.get(id);
				if (!other) pairs.set(id, other = new Set<string>());
				other.add(stroke.id);
			}
			if (parents.has(stroke.id)) far.placed.add(stroke.id);
		}
	}
	if (preceding !== undefined) {
		for (let i = at; i < boundary && list[i]!.page !== stroke.page; i++) {
			if (list[i]!.id === preceding) {
				at = i + 1;
				break;
			}
		}
	} else if (following || at === 0) {
		while (at < boundary && list[at]!.page !== stroke.page) at++;
	}
	list.splice(at, 0, stroke);
}

export type LinkStep = {
	type: "pdf-link";
	path: string;
	before: readonly PdfLinkData[];
	after: readonly PdfLinkData[];
};
type Step = InkOp | LinkStep;
export type LinkStepResult = boolean | "stale";
type ApplyLink = (entry: LinkStep, redo: boolean) => LinkStepResult;

function withOnly(op: InkOp, back: InkStroke[]): InkOp {
	if (op.type !== "add" && op.type !== "replace") return op;
	const all = op.type === "add" ? op.strokes : op.inserted, order = eraseSlots.get(all), kept = new Set(back);
	if (order) eraseSlots.set(back, order);
	const places = (at: number[]) => at.filter((_, i) => kept.has(all[i]!));
	if (op.type === "replace") return { ...op, inserted: back, insertedAt: places(op.insertedAt) };
	return { ...op, strokes: back, ...(op.indices && { indices: places(op.indices) }) };
}

export class PdfInkHistory {
	private done: Step[] = [];
	private undone: Step[] = [];
	private readonly releases = new Map<Step, (reason?: "refused") => void>();

	private retire(op: Step, reason?: "refused"): void {
		this.releases.get(op)?.(reason);
		this.releases.delete(op);
	}

	record(op: Step, release?: (reason?: "refused") => void, before?: readonly InkStroke[] | null): void {
		if (op.type === "replace" && before) {
			const order = eraseSlots.get(op.removed);
			if (order?.slots.size) {
				const preceding = new Map<string, string>();
				const taken = new Set(op.removed.map(st => st.id));
				let previous: InkStroke | undefined;
				for (const st of before) {
					if (!taken.has(st.id)) previous = st;
					else if (order.slots.has(st.id) && previous && previous.page !== st.page) preceding.set(st.id, previous.id);
				}
				order.preceding = preceding;
				order.read = readPages(before, op.removed.filter(st => order.slots.has(st.id)));
				order.present = piecesOnPage(before, op.removed);
				const parents = op.removed.map(st => ancestors.get(st)).find(table => table !== undefined);
				const pages = new Set(op.removed.filter(st => order.slots.has(st.id) && parents?.has(st.id)).map(st => st.page));
				if (pages.size) order.seen = new Set(before.filter(st => pages.has(st.page)).map(st => st.id));
				if (parents && apart.get(parents)?.pairs.size) {
					const slots = new Map(order.slots);
					const kept = plainSlots(parents, before, op.removed, slots, undefined);
					if (kept) {
						order.slots = slots;
						order.kept = kept;
					}
				}
			}
		}
		if (release) this.releases.set(op, release);
		this.done.push(op);
		if (this.done.length > HISTORY_LIMIT) this.retire(this.done.shift()!);
		for (const step of this.undone) this.retire(step);
		this.undone = [];
	}

	private applyLink?: ApplyLink;

	step(redo: boolean, guarded: (redo: boolean) => boolean, apply: ApplyLink, refresh: () => void): boolean {
		const top = redo ? this.undone.at(-1) : this.done.at(-1);
		if (top?.type !== "pdf-link") return guarded(redo);
		let done = false;
		this.applyLink = (entry, forward) => {
			const result = apply(entry, forward);
			done = result !== false;
			return result;
		};
		try {
			guarded(redo);
			if (done) refresh();
			return done;
		} finally {
			this.applyLink = undefined;
		}
	}

	take(redo: boolean, admit?: (op: InkOp, recorded: InkOp) => boolean | InkStroke[]): InkOp | null {
		const from = redo ? this.undone : this.done;
		const op = from.at(-1);
		if (!op) return null;
		const to = redo ? this.done : this.undone;
		if (op.type === "pdf-link") {
			const result = this.applyLink?.(op, redo);
			if (!result) return null;
			from.pop();
			if (result !== "stale") to.push(op);
			else this.retire(op);
			return null;
		}
		from.pop();
		const whole = redo ? op : invertInkOp(op);
		const admitted = admit ? admit(whole, op) : true;
		if (!admitted) {
			this.retire(op, "refused");
			return null;
		}
		if (admitted === true) {
			to.push(op);
			return whole;
		}
		const next = withOnly(whole, admitted), step = redo ? next : invertInkOp(next);
		const release = this.releases.get(op);
		this.releases.delete(op);
		if (release) this.releases.set(step, release);
		to.push(step);
		return next;
	}

	placeErase(op: Replacement, live: readonly InkStroke[], redo: boolean): Replacement {
		const originals = redo ? op.removed : op.inserted;
		const order = eraseSlots.get(originals);
		if (!order) {
			if (!op.removed.length || !op.inserted.length) return op;
			const outgoing = new Set(op.removed.map(st => st.id));
			const slots = live.flatMap((st, i) => outgoing.has(st.id) ? [i] : []);
			if (!slots.length) return op;
			const last = slots.at(-1)!;
			return { ...op, insertedAt: op.inserted.map((_, i) => slots[i] ?? last + i - slots.length + 1) };
		}
		const pieces = redo ? op.inserted : op.removed;
		const parents = splitParents.get(pieces)!;
		const placed: InkStroke[] = [];
		if (redo) {
			const again = readTake(live, new Set(originals.map(s => s.id))).slots;
			const table = originals.map(st => ancestors.get(st)).find(known => known !== undefined);
			const seen = new Set<string>(), split = new Set<string>();
			for (const st of live) {
				seen.add(st.id);
				for (let id = table?.get(st.id); id && !split.has(id); id = table?.get(id)) split.add(id);
			}
			const lists = new Map<string, EraseSlot>();
			for (const id of order.slots.keys()) {
				if (!again.has(id) || !table?.has(id)) continue;
				let list = again.get(id);
				for (let next = order.kept?.has(id) ? order.kept.get(id) : order.slots.get(id); next; next = next.below) {
					if (!split.has(next.id) && !cutFromAny(next.id, seen, table)) list = { id: next.id, below: list, away: true };
				}
				lists.set(id, list);
			}
			order.again = lists;
			order.back = piecesOnPage(live, originals);
			const groups = new Map(originals.map(s => [s.id, [] as InkStroke[]]));
			for (const piece of pieces) groups.get(parents.get(piece.id)!)!.push(piece);
			for (const stroke of live) {
				const group = groups.get(stroke.id);
				if (group) placed.push(...group);
				else placed.push(stroke);
			}
		} else {
			const pending = new Map(originals.map(s => [s.id, s]));
			for (const stroke of live) {
				const parent = parents.get(stroke.id);
				if (parent === undefined) placed.push(stroke);
				else if (pending.has(parent)) {
					placed.push(pending.get(parent)!);
					pending.delete(parent);
				}
			}
			for (const stroke of [...pending.values()].reverse()) restoreWhole(placed, stroke, order);
		}
		const at = new Map(placed.map((s, i) => [s.id, i]));
		return { ...op, insertedAt: op.inserted.map(s => at.get(s.id)!) };
	}

	undo(): InkOp | null {
		return this.take(false);
	}

	redo(): InkOp | null {
		return this.take(true);
	}

	get depth(): { done: number; undone: number } {
		return { done: this.done.length, undone: this.undone.length };
	}

	clear(): void {
		for (const release of this.releases.values()) release();
		this.releases.clear();
		this.done = [];
		this.undone = [];
	}
}
