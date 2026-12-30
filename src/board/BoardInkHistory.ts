import type { InkStroke } from "../ink/Stroke";
import type { CardAttachment } from "../inline/InkAttachments";
import { boardAlternates, displacedBoardStroke, liveMembers, matchesBoardAlias, sameBoardStroke } from "./BoardStore";

export interface CardChange {
	id: string;
	before: CardAttachment | null;
	after: CardAttachment | null;
}

export interface BoardHistoryLike {
	data: unknown[];
	current: number;
}

export interface BoardUndoHost {
	history?: unknown;
	undo: () => unknown;
	redo: () => unknown;
	requestPushHistory?: { run?: () => void };
	undoButton?: unknown;
	redoButton?: unknown;
	updateHistoryUI?: () => unknown;
	readonly?: unknown;
	setReadonly?: (on: boolean) => unknown;
}

interface BoardArrow {
	setEnabled(on: boolean): unknown;
}

const isArrow = (v: unknown): v is BoardArrow => typeof (v as Partial<BoardArrow> | null | undefined)?.setEnabled === "function";

interface HistoryMethods {
	push?: (entry: unknown) => unknown;
	replace?: (entry: unknown) => unknown;
}

interface InkStep {
	removals?: ReadonlyMap<string, Removal>;
	resolved: Map<InkStroke, InkStroke>;
	before: readonly InkStroke[];
	after: readonly InkStroke[];
	entry: unknown;
	index: number;
	cuts: ReadonlyMap<string, readonly InkStroke[]>;
	activeCuts?: ReadonlyMap<string, readonly InkStroke[]>;
	cards?: readonly CardChange[];
	settled?: { before: readonly InkStroke[]; after: readonly InkStroke[] };
	took?: { list: readonly InkStroke[]; ids: ReadonlySet<string> };
}

export function readBoardHistory(board: BoardUndoHost): BoardHistoryLike | null {
	const h = board.history as Partial<BoardHistoryLike> | null | undefined;
	if (!h || !Array.isArray(h.data) || typeof h.current !== "number" || !Number.isInteger(h.current)) return null;
	if (h.current < 0 || h.current >= Math.max(1, h.data.length)) return null;
	return h as BoardHistoryLike;
}

const cutParents = new WeakMap<readonly InkStroke[], InkStroke>();

export function recordCut(parent: InkStroke, pieces: readonly InkStroke[]): readonly InkStroke[] {
	cutParents.set(pieces, parent);
	return pieces;
}

export function cutParent(pieces: readonly InkStroke[]): InkStroke | undefined {
	return cutParents.get(pieces);
}

function cutPieces(source: InkStroke, cuts: ReadonlyMap<string, readonly InkStroke[]> | undefined, seen = new Set<string>()): InkStroke[] {
	const children = cuts?.get(source.id);
	if (!children) return [];
	const parent = cutParent(children);
	if (!parent || !sameBoardStroke(parent, source) || seen.has(source.id)) return [];
	seen.add(source.id);
	return children.flatMap((p) => cuts?.has(p.id) ? cutPieces(p, cuts, seen) : [p]);
}

export function stepOnto(
	current: readonly InkStroke[],
	from: readonly InkStroke[],
	to: readonly InkStroke[],
	cuts?: ReadonlyMap<string, readonly InkStroke[]>,
	removed?: string[],
	returns?: (placed: InkStroke, source: InkStroke) => boolean
): InkStroke[] {
	const fromIds = new Map(from.map((s) => [s.id, s]));
	const toIds = new Set(to.map((s) => s.id));
	const currentIds = new Set(current.map((s) => s.id));
	const pieces = (source: InkStroke): InkStroke[] => cutPieces(source, cuts);
	const gone = new Map<string, InkStroke>();
	for (const [id, source] of fromIds) {
		if (toIds.has(id)) continue;
		if (currentIds.has(id)) gone.set(id, source);
		else for (const p of pieces(source)) if (!toIds.has(p.id)) gone.set(p.id, p);
	}
	const out = current.filter((s) => {
		const recorded = gone.get(s.id);
		if (!recorded || !sameBoardStroke(recorded, s)) return true;
		removed?.push(s.id);
		return false;
	});
	const here = new Set(out.map((s) => s.id));
	let prev: string | null = null;
	const place = (s: InkStroke): void => {
		const after = prev;
		out.splice(after === null ? 0 : out.findIndex((x) => x.id === after) + 1, 0, s);
		here.add(s.id);
		prev = s.id;
	};
	for (const s of to) {
		if (here.has(s.id)) prev = s.id;
		if (here.has(s.id) || fromIds.has(s.id)) continue;
		const cut = pieces(s);
		if (cut.length > 0 && !cut.some((p) => fromIds.has(p.id))) {
			for (const p of cut) if (!here.has(p.id) && (!returns || returns(p, s))) place(p);
			continue;
		}
		if (!returns || returns(s, s)) place(s);
	}
	return out;
}

function takesOut(from: readonly InkStroke[], to: readonly InkStroke[]): boolean {
	const ids = new Set(to.map((s) => s.id));
	return from.some((s) => !ids.has(s.id));
}

function historyMatches(s: InkStroke, pool: ReadonlyMap<string, InkStroke>): InkStroke[] {
	const exact = pool.get(s.id);
	const candidates = boardAlternates(s).map((id) => pool.get(id))
		.filter((other): other is InkStroke => !!other && matchesBoardAlias(s, other));
	if (exact && sameBoardStroke(s, exact)) candidates.push(exact);
	return candidates;
}

function ridingCard(card: CardAttachment, recorded: readonly InkStroke[], current: readonly InkStroke[],
	cuts: ReadonlyMap<string, readonly InkStroke[]> | undefined): CardAttachment[] {
	const live = new Map(current.map((s) => [s.id, s]));
	const sources = new Map(recorded.map((s) => [s.id, s]));
	const parents = new Map<string, InkStroke>();
	for (const [id, pieces] of cuts ?? []) {
		const parent = cutParent(pieces);
		if (parent && parent.id === id) parents.set(id, parent);
	}
	const seen = new Set<string>();
	const members = (source: InkStroke): string[] => {
		const matches = historyMatches(source, live);
		if (matches.length) return matches.length === 1 ? [matches[0]!.id] : [];
		const prior = historyMatches(source, parents);
		if (prior.length !== 1 || seen.has(prior[0]!.id)) return [];
		const id = prior[0]!.id;
		seen.add(id);
		const pieces = cuts?.get(id) ?? [];
		const children = pieces.map(members);
		if (!live.has(id) && pieces.length && children.every((ids, i) => ids.length === 1 && ids[0] === pieces[i]!.id)) return [id];
		return children.flat();
	};
	const strokeIds = card.strokeIds.flatMap((id) => {
		const source = sources.get(id);
		return source ? members(source) : [];
	});
	return strokeIds.length ? [{ ...card, strokeIds }] : [];
}

function leftOnCard(card: CardAttachment, recorded: readonly InkStroke[], next: readonly InkStroke[],
	cuts: ReadonlyMap<string, readonly InkStroke[]> | undefined): CardAttachment | null {
	const listed = new Set(recorded.map((s) => s.id));
	const live = new Set(next.map((s) => s.id));
	const strokeIds = ridingCard(card, recorded, next, cuts)[0]?.strokeIds ?? [];
	const unlisted = card.strokeIds.filter((id) => !listed.has(id) && liveMembers([id], live, cuts ?? new Map()).length > 0);
	return strokeIds.length + unlisted.length ? { ...card, strokeIds: [...strokeIds, ...unlisted] } : null;
}

function retainedCard(card: CardAttachment | null, recorded: readonly InkStroke[], current: readonly InkStroke[]): CardAttachment | null {
	if (!card) return null;
	const pool = new Map(current.map((s) => [s.id, s]));
	const sources = new Map(recorded.map((s) => [s.id, s]));
	const strokeIds = card.strokeIds.flatMap((id) => {
		const source = sources.get(id);
		if (!source) return [id];
		const matches = historyMatches(source, pool);
		if (matches.length === 1) return [matches[0]!.id];
		return pool.has(id) || matches.length ? [] : [id];
	});
	return strokeIds.length ? { ...card, strokeIds } : null;
}

function retainedStep(
	step: InkStep, current: readonly InkStroke[], from: readonly InkStroke[], to: readonly InkStroke[],
	cuts: ReadonlyMap<string, readonly InkStroke[]> | undefined, removed: string[]
): InkStroke[] {
	const pool = new Map(current.map((s) => [s.id, s]));
	for (const [id, pieces] of cuts ?? []) {
		const parent = cutParent(pieces);
		if (parent && !pool.has(id)) pool.set(id, parent);
	}
	const fromIds = new Set(from.map((s) => s.id));
	const toIds = new Set(to.map((s) => s.id));
	const resolve = (s: InkStroke, restore: boolean): InkStroke | undefined => {
		const candidates = historyMatches(s, pool);
		if (candidates.length > 1) return undefined;
		const match = candidates[0];
		if (match) {
			if (!restore) step.resolved.set(s, match);
			return match;
		}
		if (!restore) return s;
		const prior = step.resolved.get(s) ?? s;
		if (!pool.has(prior.id)) return prior;
		const copy = displacedBoardStroke(s);
		if (pool.has(copy.id) || toIds.has(copy.id) || fromIds.has(copy.id)) return undefined;
		step.resolved.set(s, copy);
		return copy;
	};
	const paired = step.cards !== undefined && from.length === to.length;
	const alone = new Map<number, InkStroke[]>();
	if (paired) {
		const live = new Set(current.map((s) => s.id));
		for (const [i, s] of from.entries()) {
			if (toIds.has(s.id)) continue;
			const found = historyMatches(s, pool);
			if (found.some((m) => live.has(m.id))) continue;
			const parent = [...found, ...historyMatches(to[i]!, pool)].find((m) => !live.has(m.id));
			if (parent) alone.set(i, cutPieces(parent, cuts).filter((p) => live.has(p.id)));
		}
	}
	const leaving = new Map<number, string>();
	const before = from.flatMap((s, i) => {
		if (toIds.has(s.id)) return [s];
		const pieces = alone.get(i);
		if (pieces) return pieces;
		const now = resolve(s, false);
		if (now) leaving.set(i, now.id);
		return now ?? [];
	});
	const returning = new Map<InkStroke, { held: string; at: number }>();
	const after = to.flatMap((s, i) => {
		if (fromIds.has(s.id)) return [s];
		const pieces = alone.get(i);
		if (pieces) return pieces;
		const held = (step.resolved.get(s) ?? s).id;
		const now = resolve(s, true);
		if (now) returning.set(now, { held, at: i });
		return now ?? [];
	});
	const took = step.took?.list === to ? step.took.ids : undefined;
	const takes = takesOut(from, to);
	const next = stepOnto(current, before, after, cuts, removed, (placed, source) => {
		if (takes && !removed.length) return false;
		const { held, at } = returning.get(source)!;
		if (paired) return removed.includes(leaving.get(at) ?? "");
		return !took || took.has(placed.id) || took.has(held);
	});
	step.took = { list: from, ids: new Set(removed) };
	return next;
}

interface MemberProof {
	group: string;
	target: CardAttachment["target"];
	ref: CardAttachment["ref"];
	member: string;
	links: readonly (readonly InkStroke[])[];
}

interface Removal {
	stroke: InkStroke;
	owner?: MemberProof | null;
}

function ownership(
	groups: readonly CardAttachment[], strokes: readonly InkStroke[], ids: ReadonlySet<string>,
	cuts: ReadonlyMap<string, readonly InkStroke[]>
): Map<string, Removal> {
	const found = new Map<string, Removal>();
	if (!ids.size) return found;
	const live = new Set<string>();
	for (const stroke of strokes) {
		live.add(stroke.id);
		if (ids.has(stroke.id)) found.set(stroke.id, { stroke });
	}
	for (const group of groups) {
		for (const member of group.strokeIds) {
			const links: (readonly InkStroke[])[] = [];
			const visit = (id: string, parent?: InkStroke, valid = true): void => {
				if (live.has(id)) {
					const entry = found.get(id);
					if (!entry) return;
					entry.owner = entry.owner !== undefined || !valid || (parent && !sameBoardStroke(entry.stroke, parent))
						? null : { group: group.id, target: group.target, ref: group.ref, member, links: links.slice() };
					return;
				}
				const pieces = cuts.get(id);
				if (!pieces || links.includes(pieces)) return;
				const source = cutParent(pieces);
				const verified = valid && source?.id === id && (!parent || sameBoardStroke(source, parent));
				links.push(pieces);
				for (const piece of pieces) visit(piece.id, piece, verified);
				links.pop();
			};
			visit(member);
		}
	}
	return found;
}

function keepsMembership(prior: Removal | undefined, next: Removal): boolean {
	const now = next.owner;
	if (now === undefined) return true;
	const old = prior?.owner;
	return !!now && !!prior && !!old && sameBoardStroke(prior.stroke, next.stroke)
		&& old.group === now.group && old.target === now.target && old.ref === now.ref && old.member === now.member
		&& old.links.length === now.links.length && old.links.every((link, i) => link === now.links[i]);
}

interface CutExchange {
	outgoing: string[];
	incoming: string[];
}

interface CutHost {
	groups(): readonly CardAttachment[];
	commit(next: InkStroke[], removed: string[], accept: () => CardAttachment[]): boolean;
}

function planMembership(
	groups: readonly CardAttachment[], exchanges: readonly CutExchange[],
	current: readonly InkStroke[], next: readonly InkStroke[],
	cuts: ReadonlyMap<string, readonly InkStroke[]>, planned: ReadonlyMap<string, readonly InkStroke[]>,
	removals: ReadonlyMap<string, Removal> | undefined
): CardAttachment[] | null {
	const live = new Set(current.map((s) => s.id));
	const future = new Set(next.map((s) => s.id));
	const owners = new Map<string, Set<CardAttachment>>();
	for (const group of groups) {
		for (const id of liveMembers(group.strokeIds, live, cuts)) {
			let claims = owners.get(id);
			if (!claims) {
				claims = new Set();
				owners.set(id, claims);
			}
			claims.add(group);
		}
	}
	const changes = new Map<string, CutExchange>();
	const destinations = new Map<string, CardAttachment | undefined>();
	for (const exchange of exchanges) {
		const owner = owners.get(exchange.outgoing[0]!)?.values().next().value;
		for (const id of exchange.outgoing) {
			const claims = owners.get(id);
			if (claims && (claims.size !== 1 || !owner || !claims.has(owner))) return null;
			if (!claims && owner) return null;
			changes.set(id, exchange);
		}
		for (const id of exchange.incoming) destinations.set(id, owner);
	}

	const result: CardAttachment[] = [];
	const assigned = new Set<string>();
	for (const group of groups) {
		const projected = new Set(liveMembers(group.strokeIds, future, planned));
		const replaced = new Set<CutExchange>();
		const ids: string[] = [];
		for (const ref of group.strokeIds) {
			const old = liveMembers([ref], live, cuts);
			const affected = old.filter((id) => {
				const change = changes.get(id);
				return change && !change.incoming.every((key) => projected.has(key));
			});
			if (!affected.length) {
				ids.push(ref);
				continue;
			}
			for (const id of old) {
				const change = changes.get(id);
				if (!change) ids.push(id);
				else if (!replaced.has(change)) {
					ids.push(...change.incoming);
					replaced.add(change);
				}
			}
		}
		for (const id of liveMembers(ids, future, planned)) {
			if (!destinations.has(id)) {
				if (live.has(id) && !owners.get(id)?.has(group)) return null;
				continue;
			}
			if (destinations.get(id) !== group) return null;
			assigned.add(id);
		}
		result.push(replaced.size ? { ...group, strokeIds: ids } : group);
	}
	for (const [id, owner] of destinations) if (owner && !assigned.has(id)) return null;
	const additions = new Set(next.filter((s) => !live.has(s.id) && !destinations.has(s.id)).map((s) => s.id));
	for (const [id, entry] of ownership(result, next, additions, planned)) {
		if (!keepsMembership(removals?.get(id), entry)) return null;
	}
	return result;
}

function planCut(step: InkStep, undo: boolean, current: readonly InkStroke[], cuts: ReadonlyMap<string, readonly InkStroke[]> | undefined) {
	const live = new Map(current.map((s) => [s.id, s]));
	const owned = step.activeCuts ?? step.cuts;
	const parents = new Map<string, InkStroke>();
	for (const [id, pieces] of cuts ?? []) {
		if (undo && owned.get(id) === pieces) continue;
		const parent = cutParent(pieces);
		if (parent?.id === id) parents.set(id, parent);
	}
	const resolved = new Map(step.resolved);
	const before = new Map(step.before.map((s) => [s.id, s]));
	const after = new Map(step.after.map((s) => [s.id, s]));
	const reserved = new Set<string>();
	for (const id of before.keys()) if (after.has(id)) reserved.add(id);
	const linked = new Set<string>();
	for (const [id, pieces] of step.cuts) {
		const source = before.get(id);
		const parent = cutParent(pieces);
		if (after.has(id) || !source || !parent || !sameBoardStroke(source, parent) || !pieces.length) return null;
		linked.add(id);
		for (const piece of pieces) {
			const recorded = after.get(piece.id);
			if (before.has(piece.id) || linked.has(piece.id) || !recorded || !sameBoardStroke(recorded, piece)) return null;
			linked.add(piece.id);
		}
	}

	const visit = (s: InkStroke, restore: boolean, required: boolean): InkStroke[] | null => {
		const matches = historyMatches(s, live);
		const branches = historyMatches(s, parents);
		if (matches.length + branches.length > 1) return null;
		const branch = branches[0];
		let actual = branch ?? matches[0];
		if (!actual) {
			if (!restore) return required ? null : [];
			actual = resolved.get(s) ?? s;
			if (live.has(actual.id)) actual = displacedBoardStroke(s);
			if (live.has(actual.id)) return null;
		}
		const id = actual.id;
		if (reserved.has(id)) return null;
		reserved.add(id);
		resolved.set(s, actual);
		const children = cuts?.get(id);
		if (!branch) {
			if (children && !(undo && owned.get(id) === children)) return null;
			return [actual];
		}
		if (!children?.length || live.has(id)) return null;
		const leaves: InkStroke[] = [];
		for (const child of children) {
			const found = visit(child, restore, true);
			if (!found) return null;
			leaves.push(...found);
		}
		return leaves;
	};
	const expanded = new Map<string, string[]>();
	const took = step.took?.list === (undo ? step.before : step.after) ? step.took.ids : undefined;
	const expand = (list: readonly InkStroke[], other: ReadonlyMap<string, InkStroke>, restore: boolean) => {
		const out: InkStroke[] = [];
		for (const s of list) {
			if (other.has(s.id)) out.push(s);
			else {
				const held = (resolved.get(s) ?? s).id;
				const group = visit(s, restore, linked.has(s.id));
				if (!group) return null;
				if (linked.has(s.id)) expanded.set(s.id, group.map((leaf) => leaf.id));
				else if (restore && took && !took.has(held)) {
					out.push(...group.filter((leaf) => took.has(leaf.id)));
					continue;
				}
				out.push(...group);
			}
		}
		return out;
	};
	const from = undo ? expand(step.after, before, false) : expand(step.before, after, false);
	if (!from) return null;
	const to = undo ? expand(step.before, after, true) : expand(step.after, before, true);
	if (!to) return null;

	const links = new Map<InkStroke, InkStroke[]>();
	if (!undo) {
		for (const [id, pieces] of step.cuts) {
			const parent = resolved.get(before.get(id)!)!;
			if (cuts?.has(parent.id)) return null;
			const children = pieces.map((p) => resolved.get(after.get(p.id)!)!);
			links.set(parent, children);
		}
	}
	const removed: string[] = [];
	const next = stepOnto(current, from, to, undefined, removed);
	const exchanges: CutExchange[] = [];
	for (const [id, pieces] of step.cuts) {
		const parent = expanded.get(id)!;
		const leaves = pieces.flatMap((piece) => expanded.get(piece.id)!);
		exchanges.push(undo ? { outgoing: leaves, incoming: parent } : { outgoing: parent, incoming: leaves });
	}
	return { next, removed, resolved, links, owned, exchanges };
}

function patch<T extends object>(obj: T, key: string, fn: unknown): () => void {
	const rec = obj as Record<string, unknown>;
	const own = Object.prototype.hasOwnProperty.call(obj, key);
	const was = rec[key];
	rec[key] = fn;
	return () => {
		if (own) rec[key] = was;
		else delete rec[key];
	};
}

export class BoardInkHistory {
	private done: InkStep[] = [];
	private undone: InkStep[] = [];
	private restore: (() => void)[] | null = null;
	private arrows = false;
	private cut: { entry: unknown } | null = null;

	constructor(
		private readonly board: BoardUndoHost,
		private readonly apply: (strokes: readonly InkStroke[], removed: readonly string[]) => void,
		private readonly current: () => readonly InkStroke[],
		private readonly cuts?: () => Map<string, readonly InkStroke[]> | undefined,
		private readonly changed?: () => void,
		private readonly setCards?: (changes: ReadonlyArray<{ id: string; after: CardAttachment | null }>) => void,
		private readonly settleRide?: (records: readonly CardAttachment[]) => InkStroke[] | null,
		private readonly cutHost?: CutHost
	) {}

	get depth(): { done: number; undone: number } {
		return { done: this.done.length, undone: this.undone.length };
	}

	wrap(): boolean {
		if (this.restore) return true;
		if (!readBoardHistory(this.board)) return false;
		const board = this.board;
		const ownUndo = board.undo;
		const ownRedo = board.redo;
		if (typeof ownUndo !== "function" || typeof ownRedo !== "function") return false;
		const step = (kind: "undo" | "redo") => this.step(kind);
		const redoCut = (): boolean => this.redoCut();
		const boardChanged = (): void => {
			this.undone = [];
			this.cut = null;
		};
		const told = (): void => this.tell();
		const restamp = (was: unknown, now: unknown): void => this.restamp(was, now);
		const restore = [
			patch(board, "undo", function (this: unknown, ...args: unknown[]) {
				const owned = step("undo");
				if (owned === null) return;
				try {
					return owned ? undefined : ownUndo.apply(this, args as []);
				} finally {
					told();
				}
			}),
			patch(board, "redo", function (this: unknown, ...args: unknown[]) {
				const owned = step("redo");
				if (owned === null) return;
				try {
					return owned || redoCut() ? undefined : ownRedo.apply(this, args as []);
				} finally {
					told();
				}
			}),
		];
		const hist = board.history as HistoryMethods & BoardHistoryLike;
		const ownPush = hist.push;
		if (typeof ownPush === "function") {
			restore.push(
				patch(hist, "push", function (this: unknown, ...args: unknown[]) {
					boardChanged();
					try {
						return ownPush.apply(this, args as [unknown]);
					} finally {
						told();
					}
				})
			);
		}
		const ownReplace = hist.replace;
		if (typeof ownReplace === "function") {
			restore.push(
				patch(hist, "replace", function (this: unknown, ...args: unknown[]) {
					const was = hist.data[hist.current];
					const out = ownReplace.apply(this, args as [unknown]);
					const now = hist.data[hist.current];
					if (was !== undefined && now !== was) restamp(was, now);
					return out;
				})
			);
		}
		restore.push(...this.wrapArrows());
		this.restore = restore;
		return true;
	}

	unwrap(): void {
		if (!this.restore) return;
		for (const undo of this.restore.reverse()) undo();
		this.restore = null;
		if (this.arrows) this.drawBoardArrows();
		this.arrows = false;
	}

	private wrapArrows(): (() => void)[] {
		const board = this.board;
		const ownUpdate = board.updateHistoryUI;
		if (typeof ownUpdate !== "function" || !isArrow(board.undoButton) || !isArrow(board.redoButton)) return [];
		this.arrows = true;
		const light = (): void => this.lightArrows();
		const wraps = [
			patch(board, "updateHistoryUI", function (this: unknown, ...args: unknown[]) {
				const out = ownUpdate.apply(this, args as []);
				light();
				return out;
			}),
		];
		const ownReadonly = board.setReadonly;
		if (typeof ownReadonly === "function") {
			const redraw = (): void => this.drawBoardArrows();
			wraps.push(
				patch(board, "setReadonly", function (this: unknown, ...args: unknown[]) {
					const out = ownReadonly.apply(this, args as [boolean]);
					redraw();
					return out;
				})
			);
		}
		return wraps;
	}

	private lightArrows(): void {
		const { undoButton, redoButton, readonly } = this.board;
		if (!this.arrows || readonly || !isArrow(undoButton) || !isArrow(redoButton)) return;
		undoButton.setEnabled(this.canStep("undo"));
		redoButton.setEnabled(this.canStep("redo"));
	}

	private drawBoardArrows(): void {
		try {
			this.board.updateHistoryUI?.();
		} catch {
			/* empty */
		}
	}

	private tell(): void {
		this.lightArrows();
		this.changed?.();
	}

	canStep(kind: "undo" | "redo"): boolean {
		if ((kind === "undo" ? this.done : this.undone).length > 0) return true;
		const h = this.restore ? readBoardHistory(this.board) : null;
		if (!h) return false;
		if (kind === "undo") return h.current > 0;
		return h.current < h.data.length - 1 && !this.redoCut();
	}

	captureMixed(removed: readonly string[]): Map<string, Removal> | undefined {
		if (!removed.length || !this.cutHost) return;
		const cuts = this.cuts?.() ?? new Map<string, readonly InkStroke[]>();
		const ordinary = new Set(removed.filter((id) => !cuts.has(id)));
		if (ordinary.size) return ownership(this.cutHost.groups(), this.current(), ordinary, cuts);
	}

	record(before: readonly InkStroke[], after: readonly InkStroke[], removals?: ReadonlyMap<string, Removal>): void {
		this.push(before.slice(), after.slice(), this.cutsMade(before, after), undefined, removals);
	}

	recordCards(changes: readonly CardChange[], strokes?: { before: readonly InkStroke[]; after: readonly InkStroke[] }): void {
		const now = strokes ? null : this.current().slice();
		this.push(strokes?.before.slice() ?? now!, strokes?.after.slice() ?? now!, new Map(), changes.slice());
	}

	private push(before: readonly InkStroke[], after: readonly InkStroke[], cuts: ReadonlyMap<string, readonly InkStroke[]>, cards?: readonly CardChange[], removals?: ReadonlyMap<string, Removal>): void {
		this.flushBoard();
		const h = readBoardHistory(this.board);
		this.done.push({ resolved: new Map(), before, after, entry: h ? h.data[h.current] : null, index: h ? h.current : -1, cuts, ...(cards ? { cards } : {}), ...(removals ? { removals } : {}) });
		this.undone = [];
		if (h && h.current < h.data.length - 1) this.cut = { entry: h.data[h.current] };
		this.tell();
	}

	toolbar(kind: "undo" | "redo"): void {
		if (this.restore) {
			if (kind === "undo") this.board.undo();
			else this.board.redo();
			return;
		}
		const from = kind === "undo" ? this.done : this.undone;
		const top = from[from.length - 1];
		if (top && this.transfer(kind, top)) this.changed?.();
	}

	private transfer(kind: "undo" | "redo", step: InkStep, history?: BoardHistoryLike): boolean {
		const undo = kind === "undo";
		const transfer = () => {
			(undo ? this.done : this.undone).pop();
			if (history) {
				step.entry = history.data[history.current];
				step.index = history.current;
			}
			(undo ? this.undone : this.done).push(step);
		};
		if (!step.cuts.size) {
			const current = this.current();
			const cuts = this.cuts?.() ?? new Map<string, readonly InkStroke[]>();
			const [from, to] = undo ? [step.after, step.before] : [step.before, step.after];
			const removed: string[] = [];
			const trial = { ...step, resolved: new Map(step.resolved) };
			const next = retainedStep(trial, current, from, to, cuts, removed);
			if (!removed.length && takesOut(from, to)) {
				(undo ? this.done : this.undone).pop();
				return true;
			}
			if (!step.cards && this.cutHost) {
				const prior = this.cutHost.groups();
				const groups = planMembership(prior, [], current, next, cuts, cuts, step.removals);
				if (!groups) return false;
				const removals = ownership(prior, current, new Set(removed), cuts);
				return this.cutHost.commit(next, removed, () => {
					transfer();
					step.resolved = trial.resolved;
					step.took = trial.took;
					step.removals = removals;
					return groups;
				});
			}
			transfer();
			this.applyStep(kind, step);
			return true;
		}
		const current = this.current();
		const cuts = this.cuts?.();
		const plan = planCut(step, undo, current, cuts);
		if (!plan) return false;
		const planned = new Map(cuts);
		const active = new Map<string, readonly InkStroke[]>();
		if (undo) {
			for (const [id, pieces] of plan.owned) {
				if (planned.get(id) === pieces) planned.delete(id);
			}
		} else {
			for (const [parent, children] of plan.links) {
				const pieces = recordCut(parent, children);
				active.set(parent.id, pieces);
				planned.set(parent.id, pieces);
			}
		}
		const prior = this.cutHost?.groups() ?? [];
		const groups = planMembership(prior, plan.exchanges, current, plan.next, cuts ?? new Map(), planned, step.removals);
		if (!groups) return false;
		const exchanged = new Set(plan.exchanges.flatMap((change) => change.outgoing));
		const ordinary = new Set(plan.removed.filter((id) => !exchanged.has(id)));
		const removals = ownership(prior, current, ordinary, cuts ?? new Map());
		const accept = () => {
			transfer();
			step.resolved = plan.resolved;
			step.took = { list: undo ? step.after : step.before, ids: new Set(plan.removed) };
			step.removals = removals;
			if (undo) {
				for (const [id, pieces] of plan.owned) if (cuts?.get(id) === pieces) cuts.delete(id);
			} else {
				for (const [id, pieces] of active) cuts?.set(id, pieces);
				step.activeCuts = active;
			}
			return groups;
		};
		if (this.cutHost) return this.cutHost.commit(plan.next, plan.removed, accept);
		accept();
		this.apply(plan.next, plan.removed);
		return true;
	}

	private applyStep(kind: "undo" | "redo", step: InkStep): void {
		if (step.cards) {
			if (step.before === step.after) {
				this.applyAttach(kind, step, step.cards);
				return;
			}
		}
		const cuts = this.cuts?.();
		const removed: string[] = [];
		const [from, to] = kind === "undo" ? [step.after, step.before] : [step.before, step.after];
		const next = retainedStep(step, this.current(), from, to, cuts, removed);
		if (step.cards) this.setCards?.(step.cards.map((c) => {
			const card = kind === "undo" ? c.before : c.after;
			return { id: c.id, after: card || !c.before ? retainedCard(card, to, next) : leftOnCard(c.before, step.before, next, cuts) };
		}));
		this.apply(next, removed);
	}

	private applyAttach(kind: "undo" | "redo", step: InkStep, cards: readonly CardChange[]): void {
		const records = cards.map((c) => ({ id: c.id, after: kind === "undo" ? c.before : c.after }));
		if (kind === "undo") {
			const was = this.current().slice();
			const settled = this.restore ? null : (this.settleRide?.(cards.flatMap((c) => (c.after && !c.before ? ridingCard(c.after, step.after, was, this.cuts?.()) : []))) ?? null);
			this.setCards?.(records);
			if (!settled) return;
			step.settled = { before: was, after: settled };
			this.applySettled(step, was, settled);
			return;
		}
		const settled = step.settled;
		delete step.settled;
		if (settled) this.applySettled(step, settled.after, settled.before);
		const current = this.current();
		this.setCards?.(records.map(({ id, after }) => ({
			id,
			after: after ? ridingCard(after, step.after, current, this.cuts?.())[0] ?? null : null,
		})));
	}

	private applySettled(step: InkStep, from: readonly InkStroke[], to: readonly InkStroke[]): void {
		const removed: string[] = [];
		const next = retainedStep(step, this.current(), from, to, this.cuts?.(), removed);
		this.apply(next, removed);
	}

	private cutsMade(before: readonly InkStroke[], after: readonly InkStroke[]): ReadonlyMap<string, readonly InkStroke[]> {
		const made = new Map<string, readonly InkStroke[]>();
		const cuts = this.cuts?.();
		if (!cuts) return made;
		const afterIds = new Set(after.map((s) => s.id));
		for (const s of before) {
			const pieces = cuts.get(s.id);
			const parent = pieces && cutParent(pieces);
			if (pieces && parent && sameBoardStroke(parent, s) && !afterIds.has(s.id) && pieces.every((p) => afterIds.has(p.id))) made.set(s.id, pieces);
		}
		return made;
	}

	clear(): void {
		this.done = [];
		this.undone = [];
		this.cut = null;
	}

	redoCut(): boolean {
		const h = readBoardHistory(this.board);
		return this.cut !== null && h !== null && h.data[h.current] === this.cut.entry;
	}

	private owns(kind: "undo" | "redo", top: InkStep, h: BoardHistoryLike): boolean {
		if (top.entry === h.data[h.current]) return true;
		if (kind === "redo" || h.data.includes(top.entry)) return false;
		return h.current === 0;
	}

	private step(kind: "undo" | "redo"): boolean | null {
		this.flushBoard();
		const from = kind === "undo" ? this.done : this.undone;
		const top = from[from.length - 1];
		const h = readBoardHistory(this.board);
		if (!top || !h || !this.owns(kind, top, h)) return false;
		return this.transfer(kind, top, h) ? true : null;
	}

	private flushBoard(): void {
		try {
			this.board.requestPushHistory?.run?.();
		} catch {
			/* empty */
		}
	}

	private restamp(was: unknown, now: unknown): void {
		for (const s of this.done) if (s.entry === was) s.entry = now;
		for (const s of this.undone) if (s.entry === was) s.entry = now;
		if (this.cut?.entry === was) this.cut = { entry: now };
	}
}
