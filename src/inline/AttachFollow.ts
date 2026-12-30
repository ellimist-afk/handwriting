import type { ChangeDesc } from "@codemirror/state";
import type { BBox, InkStroke } from "../ink/Stroke";
import { strokeRev } from "../ink/StrokeRev";
import type { ReachBox } from "./FrontierCache";
import { isRide, tie, pinsOf, rideOffset, followRecord, stampTie, type Ride, type Pin } from "../images/NoteImageFollow";
import { nearSaved } from "./SavedPlace";
import { reshift, shiftedStroke } from "./LineAnchor";
import {
	applyAttachStep,
	ATTACHMENT_CONTEXT,
	followOffset,
	isOpaqueAttachment,
	mapAttachments,
	mapTarget,
	refreshTarget,
	resolveTarget,
	type AttachmentData,
	type AttachmentRecord,
	type AttachmentStatus,
	type AttachmentTarget,
	type AttachStep,
	type LinkSwaps,
} from "./InkAttachments";

export const GROUP_READS_PER_MEASURE = 8;
export const SAME_PLACE = 0.006;

export interface FollowOffset {
	dx: number;
	dy: number;
}

export interface FollowMeasure {
	inView(pos: number): boolean;
	refAt(pos: number): { x: number; y: number } | null;
	blockTop(pos: number): number;
	length?: number;
	changedBlockTop?(pos: number): number;
	px?: number;
	unsearched?: FollowText | null;
}

export interface FollowText {
	readonly length: number;
	sliceString(from: number, to: number): string;
}

const NO_SEARCH = { flat: "", starts: [], ends: [] };

const DOUBT = -2;

interface Doubt {
	epoch: number;
	pos: number;
	top: number;
	ids: string[];
}

interface Follow {
	ref: { x: number; y: number } | null;
	blockTop: number;
	epoch: number;
	offset: FollowOffset | null;
	stale?: boolean;
	told?: boolean;
	kept?: boolean;
}

interface Unread {
	base: number;
	epoch: number;
	offset: FollowOffset;
	from: FollowOffset;
}

const ZERO: FollowOffset = Object.freeze({ dx: 0, dy: 0 });

function carryUnread(u: Unread, top: number, px: number): boolean {
	if (!Number.isFinite(top) || top === u.base) return false;
	const dy = u.offset.dy + (top - u.base) / px;
	u.base = top;
	u.offset = Math.abs(dy) < SAME_PLACE && u.offset.dx === 0 ? ZERO : { dx: u.offset.dx, dy: Math.abs(dy) < SAME_PLACE ? 0 : dy };
	return true;
}

export interface FollowSnapshot {
	readonly members: ReadonlyMap<string, string>;
	readonly offsets: ReadonlyMap<string, FollowOffset | null>;
}

export interface FollowMove {
	old: InkStroke;
	now: InkStroke;
}

export interface FollowGroupMove {
	id: string;
	was: FollowOffset;
	now: FollowOffset;
	ids: readonly string[];
	before: BBox;
	after: BBox;
	shown: readonly InkStroke[];
	boxesBefore: readonly BBox[];
}

const isZero = (o: FollowOffset): boolean => o === ZERO || (o.dx === 0 && o.dy === 0);

function offsetFrom(record: AttachmentRecord, ref: { x: number; y: number } | null): FollowOffset | null {
	const o = followOffset(record, ref);
	if (!o) return null;
	const dx = Math.abs(o.dx) < SAME_PLACE ? 0 : o.dx, dy = Math.abs(o.dy) < SAME_PLACE ? 0 : o.dy;
	return dx === 0 && dy === 0 ? ZERO : { dx, dy };
}

const sameOffset = (a: FollowOffset | null, b: FollowOffset | null): boolean =>
	a === b || (a !== null && b !== null && a.dx === b.dx && a.dy === b.dy);

const collapsed = (r: AttachmentRecord): boolean => r.target.to <= r.target.from;

export class AttachFollow {
	private list: readonly AttachmentData[] = [];
	private records = new Map<string, AttachmentRecord>();
	private members = new Map<string, string>();
	private follows = new Map<string, Follow>();
	private holds = new Set<string>();
	private heldBefore = new Map<string, AttachmentRecord>();
	private lifted = new Map<string, { held: AttachmentRecord; attached: AttachmentRecord }>();
	private letGo = new Map<string, AttachmentRecord>();
	private heldNew = new Set<string>();
	paneText: (() => FollowText | null) | null = null;
	private layoutEpoch = 0;
	private edited = false;
	generation = 0;
	private copies = new WeakMap<InkStroke, { dx: number; dy: number; rev: number; copy: InkStroke }>();
	private released = new Map<string, { record: AttachmentRecord; follow: Follow }>();
	private changedIds = new Set<string>();
	private seen = new Map<string, InkStroke>();
	private asked = new Map<string, InkStroke>();
	private storedBoxes = new WeakMap<object, Map<string, ReachBox>>();
	private doubt: Doubt | null = null;
	private unreadAt = new Map<string, Unread>();
	private unreadSettle: { px: number; epoch: number } | null = null;
	private basePx?: number;
	readonly counts = { groupsMeasured: 0, blocksMeasured: 0 };
	readonly moveCounts = { pairs: 0, groups: 0, copies: 0 };
	onTime: ((part: string, ms: number) => void) | null = null;
	readonly storedCounts = { hits: 0, builds: 0, freeHeld: 0, freeMiss: 0 };
	readonly nullCounts = { members: 0, offsetMissing: 0, firstNotAsked: 0, firstNotShown: 0, copyMismatch: 0, shownMissing: 0, noneSeen: 0, pendingEnd: 0, rebuildSameIds: 0, unseenFirst: 0 };

	takeMembershipChanges(): ReadonlySet<string> {
		const out = this.changedIds;
		this.changedIds = new Set();
		return out;
	}

	get attachments(): readonly AttachmentData[] {
		return this.list;
	}

	setList(list: readonly AttachmentData[], status?: ReadonlyMap<string, AttachmentStatus>): void {
		if (status) {
			const holds = new Set<string>();
			for (const [id, s] of status) if (s === "needs-reattachment") holds.add(id);
			this.holds = holds;
			this.heldNew.clear();
			for (const f of this.follows.values()) if (f.kept) { f.kept = false; f.epoch = -1; }
		}
		if (list === this.list) {
			if (status) {
				for (const id of this.holds) this.unreadAt.delete(id);
				this.recompute();
			}
			return;
		}
		const prev = this.records, records = new Map<string, AttachmentRecord>();
		let rebuild = false;
		this.rides.clear();
		this.pins = pinsOf(list);
		for (const item of list) {
			const t = tie(item);
			if (t && isRide(t)) this.rides.set(t.id, t);
			const a = t ? followRecord(t) : item;
			if (isOpaqueAttachment(a)) continue;
			records.set(a.id, a);
			this.letGo.delete(a.id);
			const p = prev.get(a.id);
			if (!p || p.strokeIds !== a.strokeIds) rebuild = true;
			if (!p && !status && !collapsed(a) && this.paneText?.() && !this.standsHere(a)) {
				this.holds.add(a.id);
				this.heldNew.add(a.id);
			}
			if (p && p !== a) {
				this.heldNew.delete(a.id);
				if (this.holds.has(a.id)) this.heldBefore.set(a.id, p);
				const l = status ? undefined : this.lifted.get(a.id);
				if (l && sameValue(unkept(a), unkept(l.held))) this.holds.add(a.id);
				else if (l && sameValue(unkept(a), unkept(l.attached))) this.holds.delete(a.id);
				if (!status && this.holds.has(a.id) && this.standsHere(a)) {
					this.holds.delete(a.id);
					if (!l) this.lifted.set(a.id, { held: p, attached: a });
					const held = this.follows.get(a.id);
					if (held?.ref) {
						held.ref = { x: held.ref.x + a.ref.x - p.ref.x, y: held.ref.y + a.ref.y - p.ref.y };
						held.epoch = -1;
					}
				}
			}
			const f = this.follows.get(a.id);
			if (f && p && p !== a) f.told = p.ref === a.ref && (f.told || !sameOffset(p.shown ?? ZERO, a.shown ?? ZERO));
			if (f && p && p.target.from !== a.target.from) f.epoch = -1;
			if (p && p !== a && this.unreadAt.has(a.id) && !sameValue(unkept(p), unkept(a))) this.unreadAt.delete(a.id);
		}
		for (const id of this.unreadAt.keys()) if (!records.has(id) || this.holds.has(id)) this.unreadAt.delete(id);
		if (records.size !== prev.size) rebuild = true;
		for (const [id, r] of prev) {
			if (records.has(id)) continue;
			this.letGo.set(id, r);
			this.heldNew.delete(id);
		}
		for (const [id, f] of this.follows) {
			if (records.has(id)) continue;
			const r = prev.get(id);
			if (r) this.released.set(id, { record: r, follow: f });
			this.follows.delete(id);
		}
		this.list = list;
		this.records = records;
		if (rebuild) {
			if (records.size === prev.size) {
				let same = true;
				for (const [id, r] of records) {
					const p = prev.get(id);
					if (!p || p.strokeIds.length !== r.strokeIds.length || p.strokeIds.some((s, i) => s !== r.strokeIds[i])) { same = false; break; }
				}
				if (same) this.nullCounts.rebuildSameIds++;
			}
			const members = new Map<string, string>(), old = this.members, changed = this.changedIds;
			for (const r of records.values()) for (const id of r.strokeIds) members.set(id, r.id);
			for (const [id, g] of old) if (members.get(id) !== g) changed.add(id);
			for (const [id, g] of members) if (old.get(id) !== g) changed.add(id);
			this.members = members;
			this.generation++;
		}
		this.recompute();
	}

	private standsHere(r: AttachmentRecord, doc = this.paneText?.()): boolean {
		const t = r.target;
		if (!doc || collapsed(r) || t.to > doc.length) return false;
		const lo = Math.max(0, t.from - ATTACHMENT_CONTEXT), near = { ...t, from: t.from - lo, to: t.to - lo };
		return resolveTarget(near, doc.sliceString(lo, Math.min(doc.length, t.to + ATTACHMENT_CONTEXT)), () => NO_SEARCH) === near;
	}

	groupOf(strokeId: string): string | undefined {
		return this.members.get(strokeId);
	}

	get memberMap(): ReadonlyMap<string, string> {
		return this.members;
	}

	groups(): IterableIterator<AttachmentRecord> {
		return this.records.values();
	}

	get any(): boolean {
		return this.members.size > 0 || this.pins.size > 0;
	}

	get unread(): boolean {
		for (const r of this.records.values()) if (!this.follows.has(r.id) && !this.holds.has(r.id) && !collapsed(r)) return true;
		return false;
	}

	offsetOf(strokeId: string): FollowOffset | null | undefined {
		if (this.members.size === 0) return undefined;
		const id = this.members.get(strokeId);
		return id === undefined ? undefined : this.groupOffset(id);
	}

	moves(strokeId: string): boolean {
		if (this.members.size === 0) return false;
		const o = this.offsetOf(strokeId);
		return o === null || (o !== undefined && o !== ZERO);
	}

	shown(s: InkStroke): InkStroke | null | undefined {
		if (this.members.size === 0) return undefined;
		const o = this.offsetOf(s.id);
		if (o === null) this.asked.set(s.id, s);
		if (o === undefined || o === null) return o;
		this.seen.set(s.id, s);
		if (o === ZERO) return s;
		const rev = strokeRev(s), c = this.copies.get(s);
		if (c && c.dx === o.dx && c.dy === o.dy && c.rev === rev) return c.copy;
		const copy = shiftedStroke(s, o.dy, o.dx);
		this.copies.set(s, { dx: o.dx, dy: o.dy, rev, copy });
		return copy;
	}

	groupOffset(id: string): FollowOffset | null {
		const ride = this.rides.get(id);
		if (ride) {
			const d = rideOffset(ride, this.pins.get(ride.target.image), this);
			return isZero(d) ? ZERO : d;
		}
		const f = this.follows.get(id);
		if (f?.offset) return f.offset;
		const r = this.records.get(id);
		return this.holds.has(id) || (r && collapsed(r)) ? r?.shown ?? ZERO : null;
	}

	exported(s: InkStroke): InkStroke {
		const v = this.shown(s);
		if (v !== null) return v ?? s;
		const id = this.members.get(s.id);
		if (id === undefined) return s;
		const u = this.unreadAt.get(id), kept = this.records.get(id)?.shown;
		return keptShown(s, u && sameOffset(u.from, kept ?? ZERO) ? u.offset : kept);
	}

	shownBoxes(members: ReadonlyMap<string, readonly InkStroke[]>): ReachBox[] {
		let stored = this.storedBoxes.get(members);
		if (!stored) {
			stored = new Map();
			for (const [id, list] of members) {
				let x = Infinity, y = Infinity, right = -Infinity, bottom = -Infinity;
				for (const s of list) {
					const b = s.bbox;
					if (b.x < x) x = b.x;
					if (b.y < y) y = b.y;
					if (b.x + b.width > right) right = b.x + b.width;
					if (b.y + b.height > bottom) bottom = b.y + b.height;
				}
				if (right >= x && bottom >= y) stored.set(id, { x, y, right, bottom });
			}
			this.storedBoxes.set(members, stored);
		}
		const out: ReachBox[] = [];
		for (const [id, b] of stored) {
			const o = this.groupOffset(id);
			if (!o) continue;
			out.push(o.dx === 0 && o.dy === 0 ? b : { x: b.x + o.dx, y: b.y + o.dy, right: b.right + o.dx, bottom: b.bottom + o.dy });
		}
		return out;
	}

	snapshot(): FollowSnapshot {
		const offsets = new Map<string, FollowOffset | null>();
		for (const id of this.records.keys()) offsets.set(id, this.groupOffset(id));
		return { members: this.members, offsets };
	}

	movesSince(before: FollowSnapshot): { moves: FollowMove[][]; groups: FollowGroupMove[] } | null {
		const step = this.movesAndFirsts(before, false);
		return step ? { moves: step.moves, groups: step.groups } : null;
	}

	movesAndFirsts(before: FollowSnapshot, firsts = true, stored?: (id: string) => InkStroke | undefined): { moves: FollowMove[][]; groups: FollowGroupMove[]; firsts: FollowMove[][] } | null {
		if (before.members !== this.members) return this.nul("members");
		const out: FollowMove[][] = [], first: FollowMove[][] = [], groups: FollowGroupMove[] = [];
		for (const r of this.records.values()) {
			if (!before.offsets.has(r.id)) return this.nul("offsetMissing");
			const was = before.offsets.get(r.id)!, now = this.groupOffset(r.id);
			if (sameOffset(was, now)) continue;
			if (firsts && was === null && now !== null) {
				const reads: FollowMove[] = [];
				for (const id of r.strokeIds) {
					const s = this.asked.get(id);
					if (this.members.get(id) !== r.id) continue;
					if (!s) return this.nul("firstNotAsked");
					const shown = this.shown(s);
					if (!shown) return this.nul("firstNotShown");
					reads.push({ old: s, now: shown });
				}
				if (reads.length > 0) first.push(reads);
				continue;
			}
			if (was === null || now === null) return this.nul("pendingEnd");
			const moves: FollowMove[] = [];
			if (!isZero(was) && !isZero(now)) {
				let x = Infinity, y = Infinity, right = -Infinity, bottom = -Infinity;
				const shown: InkStroke[] = [], boxes: BBox[] = [];
				for (const id of r.strokeIds) {
					const s = this.seen.get(id);
					if (!s || this.members.get(id) !== r.id) continue;
					const c = this.copies.get(s);
					if (!c || c.dx !== was.dx || c.dy !== was.dy || c.rev !== strokeRev(s)) return this.nul("copyMismatch");
					const old = c.copy.bbox;
					if (!reshift(c.copy, now.dy, now.dx)) return this.nul("copyMismatch");
					c.dx = now.dx;
					c.dy = now.dy;
					const b = s.bbox;
					if (b.x < x) x = b.x;
					if (b.y < y) y = b.y;
					if (b.x + b.width > right) right = b.x + b.width;
					if (b.y + b.height > bottom) bottom = b.y + b.height;
					shown.push(c.copy);
					boxes.push(old);
				}
				if (shown.length > 0) {
					this.moveCounts.groups++;
					this.moveCounts.copies += shown.length;
					const w = right - x, h = bottom - y;
					groups.push({ id: r.id, was, now, ids: r.strokeIds, before: { x: x + was.dx, y: y + was.dy, width: w, height: h }, after: { x: x + now.dx, y: y + now.dy, width: w, height: h }, shown, boxesBefore: boxes });
					continue;
				}
			} else {
				for (const id of r.strokeIds) {
					const s = this.seen.get(id);
					if (!s || this.members.get(id) !== r.id) continue;
					let old: InkStroke;
					if (isZero(was)) old = s;
					else {
						const c = this.copies.get(s);
						if (!c || c.dx !== was.dx || c.dy !== was.dy || c.rev !== strokeRev(s)) return this.nul("copyMismatch");
						old = c.copy;
					}
					const shown = this.shown(s);
					if (!shown) return this.nul("shownMissing");
					moves.push({ old, now: shown });
				}
				this.moveCounts.pairs += moves.length;
			}
			if (moves.length === 0 && r.strokeIds.length > 0) {
				if (!firsts || !stored) return this.nul("noneSeen");
				const t0 = this.onTime ? performance.now() : 0;
				const ms: InkStroke[] = [];
				for (const id of r.strokeIds) {
					const s = stored(id);
					if (s && this.members.get(id) === r.id) ms.push(s);
				}
				const t1 = this.onTime ? performance.now() : 0;
				if (ms.length === 0) return this.nul("noneSeen");
				const reads: FollowMove[] = [];
				for (const s of ms) {
					const shown = this.shown(s);
					if (!shown) return this.nul("shownMissing");
					reads.push({ old: s, now: shown });
				}
				if (this.onTime) { this.onTime("first.stored", t1 - t0); this.onTime("first.shown", performance.now() - t1); }
				this.nullCounts.unseenFirst++;
				first.push(reads);
				continue;
			}
			if (moves.length > 0) out.push(moves);
		}
		return { moves: out, groups, firsts: first };
	}

	private nul(why: Exclude<keyof AttachFollow["nullCounts"], "rebuildSameIds" | "unseenFirst">): null {
		this.nullCounts[why]++;
		return null;
	}

	heldByStatus(): ReadonlySet<string> {
		const held = new Set<string>();
		for (const id of this.holds) if (!this.heldNew.has(id)) held.add(id);
		return held;
	}

	followsText(id: string): boolean {
		const r = this.records.get(id);
		return !!r && !this.holds.has(id) && !collapsed(r);
	}

	docChanged(changes: ChangeDesc, blockTop: (pos: number) => number, pxPerWorld: number, below?: number, swaps?: LinkSwaps | null, keep?: ReadonlySet<string>): readonly AttachmentData[] {
		const end = changes.length, inside = (a: AttachmentData) => isOpaqueAttachment(a) || a.target.to <= end || !!keep?.has(a.id);
		const list = this.list.every(inside) ? this.list : this.list.map((a) => inside(a) || isOpaqueAttachment(a) ? a : { ...a, target: { ...a.target, from: Math.min(a.target.from, end), to: end } });
		const mapped = mapAttachments(list as AttachmentData[], changes, swaps ?? undefined, keep);
		this.rereadOnChangedLine(mapped, changes, blockTop);
		if (mapped === this.list) return mapped;
		this.dropDoubt();
		const current = below === undefined ? null : new Set<string>();
		if (current) for (const [id, f] of this.follows) if (f.epoch === this.layoutEpoch) current.add(id);
		const unread = this.unreadAt.size > 0 ? new Map(this.unreadAt) : null;
		this.setList(mapped);
		if (unread) for (const [id, u] of unread) if (this.followsText(id) && !this.follows.has(id)) this.unreadAt.set(id, u);
		let moved = false;
		const kept = new Map<string, FollowOffset>();
		const doubt: Doubt = { epoch: this.layoutEpoch, pos: Infinity, top: 0, ids: [] };
		for (const r of this.records.values()) {
			const f = this.follows.get(r.id);
			if (!f?.ref || this.holds.has(r.id) || collapsed(r) || !(pxPerWorld > 0)) continue;
			const top = blockTop(r.target.from);
			if (current && top === f.blockTop && current.has(r.id) && r.target.from > below!) {
				f.epoch = DOUBT;
				doubt.ids.push(r.id);
				if (r.target.from < doubt.pos) { doubt.pos = r.target.from; doubt.top = top; }
			}
			if (!Number.isFinite(top) || top === f.blockTop) continue;
			f.ref = { x: f.ref.x, y: f.ref.y + (top - f.blockTop) / pxPerWorld };
			f.blockTop = top;
			const offset = offsetFrom(r, f.ref);
			if (sameOffset(offset, f.offset)) continue;
			f.offset = offset;
			if (offset) kept.set(r.id, offset);
			moved = true;
		}
		let movedUnread = false;
		if (pxPerWorld > 0) for (const [id, u] of this.unreadAt) {
			const r = this.records.get(id);
			if (!r) continue;
			const was = r.shown ?? ZERO;
			if (!sameOffset(u.from, was)) { u.offset = was; u.from = was; }
			if (carryUnread(u, blockTop(r.target.from), pxPerWorld)) movedUnread = true;
			if (!sameOffset(u.offset, r.shown ?? ZERO)) kept.set(id, u.offset);
		}
		this.unreadSettle = pxPerWorld > 0 ? { px: pxPerWorld, epoch: this.layoutEpoch } : null;
		if (moved || movedUnread) this.edited = true;
		if (moved) this.generation++;
		if (doubt.ids.length > 0) this.doubt = doubt;
		for (const r of this.records.values()) {
			if (kept.has(r.id)) continue;
			const offset = this.groupOffset(r.id);
			if (offset && !sameOffset(offset, r.shown ?? ZERO)) kept.set(r.id, offset);
		}
		for (const [id, ride] of this.rides) {
			const pin = this.pins.get(ride.target.image);
			if (pin && kept.has(pin.id)) kept.set(id, rideOffset(ride, pin, { groupOffset: key => kept.get(key) ?? null }));
		}
		if (kept.size === 0) return mapped;
		for (const [id, u] of this.unreadAt) if (kept.has(id)) u.from = u.offset;
		const stamped = mapped.map((a) => isOpaqueAttachment(a) ? stampTie(a, kept.get(a.id)) : !kept.has(a.id) ? a : withShown(a, kept.get(a.id)!));
		this.setList(stamped);
		return stamped;
	}

	private rereadOnChangedLine(mapped: readonly AttachmentData[], changes: ChangeDesc, blockTop: (pos: number) => number): void {
		if (this.follows.size === 0) return;
		for (const a of mapped) {
			if (isOpaqueAttachment(a) || a.target.kind !== "range") continue;
			const f = this.follows.get(a.id), from = a.target.from;
			if (!f || f.epoch === -1) continue;
			let top: number | undefined, hit = false;
			changes.iterChangedRanges((_fa, _ta, fb, tb) => {
				if (hit || tb > from) return;
				top ??= blockTop(from);
				if (blockTop(tb) === top) hit = true;
			});
			if (hit) f.epoch = -1;
		}
	}

	private dropDoubt(): void {
		const d = this.doubt;
		if (!d) return;
		this.doubt = null;
		for (const id of d.ids) { const f = this.follows.get(id); if (f && f.epoch === DOUBT) f.epoch = -1; }
	}

	heightsFound(blockTop: (pos: number) => number): void {
		for (const [id, u] of this.unreadAt) {
			const top = blockTop(this.records.get(id)?.target.from ?? NaN);
			if (Number.isFinite(top)) u.base = top;
		}
	}

	layoutChanged(): void {
		this.dropDoubt();
		this.layoutEpoch++;
		this.released.clear();
	}

	sizeTaken(k: number, list: readonly AttachmentData[]): boolean {
		if (!list.some((a) => this.follows.has(a.id))) return false;
		const at = (p: { x: number; y: number }) => ({ x: p.x * k, y: p.y * k });
		for (const f of this.follows.values()) {
			if (f.ref) f.ref = at(f.ref);
			if (f.offset && f.offset !== ZERO) f.offset = { dx: f.offset.dx * k, dy: f.offset.dy * k };
		}
		if (list === this.list) this.recompute();
		else for (const [id, r] of this.records) this.records.set(id, { ...r, ref: at(r.ref) });
		this.generation++;
		this.layoutChanged();
		return true;
	}

	measure(view: FollowMeasure, cap = GROUP_READS_PER_MEASURE): { changed: boolean; more: boolean } {
		const d = this.doubt;
		if (d) {
			this.doubt = null;
			let same = false;
			if (d.epoch === this.layoutEpoch) {
				this.counts.blocksMeasured++;
				same = (view.changedBlockTop ?? view.blockTop)(d.pos) === d.top;
			}
			for (const id of d.ids) { const f = this.follows.get(id); if (f && f.epoch === DOUBT) f.epoch = same ? this.layoutEpoch : -1; }
		}
		const settle = this.unreadSettle, carry = settle && this.layoutEpoch - settle.epoch <= 1 && (view.px === undefined || (view.px === settle.px && view.px === this.basePx)) ? settle.px : 0;
		if (view.px! > 0 && view.px !== this.basePx) for (const f of this.follows.values()) f.stale = true;
		this.basePx = view.px;
		let changed = false;
		for (const r of this.records.values()) {
			const f = this.follows.get(r.id);
			if (this.holds.has(r.id) || collapsed(r) || (f && !f.stale)) continue;
			if (r.target.from > (view.length ?? Infinity)) continue;
			const u = this.unreadAt.get(r.id), kept = r.shown ?? ZERO, top = view.blockTop(r.target.from);
			if (f) {
				const o = f.offset ?? ZERO, newer = f.told && !view.inView(r.target.from), at = newer ? kept : o, dy = at.dy + (carry > 0 ? (top - f.blockTop) / carry : 0);
				if (newer) f.told = false;
				f.blockTop = top;
				if (Math.abs(at.dx - o.dx) < SAME_PLACE && Math.abs(dy - o.dy) < SAME_PLACE) continue;
				f.ref = { x: r.ref.x + at.dx, y: r.ref.y + dy };
				f.offset = offsetFrom(r, f.ref);
				changed = true;
				if (carry > 0) this.edited = true;
			} else if (!u) this.unreadAt.set(r.id, { base: top, epoch: this.layoutEpoch, offset: kept, from: kept });
			else {
				if (carry > 0) carryUnread(u, top, carry);
				else if (u.epoch !== this.layoutEpoch && Number.isFinite(top)) u.base = top;
				u.epoch = this.layoutEpoch;
			}
		}
		if (settle) this.unreadSettle = null;
		let reads = 0, more = false;
		for (const r of this.records.values()) {
			if (this.holds.has(r.id) || collapsed(r)) continue;
			const f = this.follows.get(r.id);
			if (f && f.epoch === this.layoutEpoch) continue;
			if (!view.inView(r.target.from)) continue;
			if (reads === cap) {
				more = true;
				break;
			}
			reads++;
			this.counts.groupsMeasured++;
			const stray = !!view.unsearched && !this.standsHere(r, view.unsearched), was = r.shown ?? ZERO;
			const ref = !stray ? view.refAt(r.target.from) : f?.ref ?? { x: r.ref.x + was.dx, y: r.ref.y + was.dy };
			if (!ref || !Number.isFinite(ref.x) || !Number.isFinite(ref.y)) continue;
			const offset = offsetFrom(r, ref), blockTop = view.blockTop(r.target.from);
			if (f) {
				if (!sameOffset(offset, f.offset)) changed = true;
				f.ref = ref;
				f.blockTop = blockTop;
				f.epoch = this.layoutEpoch;
				f.offset = offset;
				f.stale = f.told = false;
				f.kept = stray;
			} else {
				this.follows.set(r.id, { ref, blockTop, epoch: this.layoutEpoch, offset, kept: stray });
				this.unreadAt.delete(r.id);
				changed = true;
			}
		}
		if (changed) this.generation++;
		return { changed, more };
	}

	attached(record: AttachmentRecord, blockTop: number): void {
		const held = this.holds.delete(record.id) ? this.heldBefore.get(record.id) : undefined;
		if (held) this.lifted.set(record.id, { held, attached: record });
		this.place(record, blockTop);
	}

	private place(record: AttachmentRecord, blockTop: number): void {
		const f: Follow = { ref: { ...record.ref }, blockTop, epoch: this.layoutEpoch, offset: ZERO };
		this.follows.set(record.id, f);
		this.unreadAt.delete(record.id);
	}

	carryLifted(changes: ChangeDesc, swaps?: LinkSwaps | null): void {
		if (changes.empty || (this.lifted.size === 0 && this.letGo.size === 0)) return;
		const end = changes.length;
		const map = (r: AttachmentRecord): AttachmentRecord => {
			const t = r.target.to <= end ? r.target : { ...r.target, from: Math.min(r.target.from, end), to: end };
			const target = mapTarget(t, changes, swaps ?? undefined);
			return target === r.target ? r : { ...r, target };
		};
		for (const [id, l] of this.lifted) this.lifted.set(id, { held: map(l.held), attached: map(l.attached) });
		for (const [id, r] of this.letGo) this.letGo.set(id, map(r));
	}

	recheckNew(): void {
		if (this.heldNew.size === 0) return;
		let freed = false;
		for (const id of this.heldNew) {
			const r = this.records.get(id);
			if (!r || !this.holds.has(id)) this.heldNew.delete(id);
			else if (this.standsHere(r)) {
				this.holds.delete(id);
				this.heldNew.delete(id);
				freed = true;
			}
		}
		if (freed) this.recompute();
	}

	endHolds(ids: ReadonlySet<string>): void {
		let freed = false;
		for (const id of ids) {
			if (!this.holds.delete(id)) continue;
			this.heldNew.delete(id);
			const f = this.follows.get(id);
			if (f) f.epoch = -1;
			freed = true;
		}
		if (freed) this.recompute();
	}

	putBack(record: AttachmentRecord, doc: string): AttachmentTarget | null {
		const k = this.letGo.get(record.id), t = record.target;
		if (k && sameBesideOffsets(k, record) && k.target.to > k.target.from && k.target.to <= doc.length) {
			const at = refreshTarget({ ...t, from: k.target.from, to: k.target.to }, doc);
			if (at.text === t.text) return at.from === t.from && at.to === t.to && at.before === t.before && at.after === t.after ? t : at;
		}
		return resolveTarget(t, doc);
	}

	carried(step: AttachStep, now: AttachmentData | undefined, doc?: () => string): AttachStep {
		const l = this.lifted.get(step.id);
		if (!l || !step.before || !step.after || !now || isOpaqueAttachment(now)) return step;
		const undo = sameBesideOffsets(step.before, l.attached) && sameBesideOffsets(step.after, l.held);
		if (!undo && !(sameBesideOffsets(step.before, l.held) && sameBesideOffsets(step.after, l.attached))) return step;
		const left = undo ? l.attached : l.held, put = undo ? l.held : l.attached;
		if (!sameAt(now, left)) return step;
		const t = step.after.target, at = put.target;
		let target = t.from === at.from && t.to === at.to ? t : { ...t, from: at.from, to: at.to };
		if (!undo && doc && target.from < target.to) target = refreshTarget(target, doc());
		const after = target === t ? step.after : { ...step.after, target };
		return { ...step, before: now, after };
	}

	seeded(record: AttachmentRecord, blockTop: number, carry?: FollowOffset): boolean {
		const held = this.released.get(record.id), live = this.follows.get(record.id);
		this.released.delete(record.id);
		if (live?.ref && live.epoch === this.layoutEpoch) {
			live.offset = offsetFrom(record, live.ref);
		} else if (held?.follow.ref && held.follow.epoch === this.layoutEpoch && held.follow.blockTop === blockTop && sameValue(unkept(held.record), unkept(record))) {
			this.follows.set(record.id, { ...held.follow, offset: offsetFrom(record, held.follow.ref) });
			this.unreadAt.delete(record.id);
		} else {
			this.place(record, blockTop);
			const f = this.follows.get(record.id)!;
			f.epoch = -1;
			if (carry) {
				const ref = { x: record.ref.x + carry.dx, y: record.ref.y + carry.dy }, offset = offsetFrom(record, ref);
				if (offset) {
					f.ref = ref;
					f.offset = offset;
				}
			}
			this.generation++;
			return true;
		}
		this.generation++;
		return false;
	}

	takeEdited(): boolean {
		const e = this.edited;
		this.edited = false;
		return e;
	}

	private rides = new Map<string, Ride>();
	private pins = new Map<string, Pin>();

	private recompute(): void {
		let changed = false;
		for (const [id, f] of this.follows) {
			const r = this.records.get(id);
			if (!r || !f.ref || this.holds.has(id) || collapsed(r)) continue;
			const offset = offsetFrom(r, f.ref);
			if (sameOffset(offset, f.offset)) continue;
			f.offset = offset;
			changed = true;
		}
		if (changed) this.generation++;
	}
}

export function settledRecord(record: AttachmentRecord, offset: FollowOffset, layout: { width: number; font: number }): AttachmentRecord {
	if (offset.dx === 0 && offset.dy === 0 && record.layout.width === layout.width && record.layout.font === layout.font) return record;
	return {
		...record,
		ref: { x: record.ref.x + offset.dx, y: record.ref.y + offset.dy },
		layout: { width: layout.width, font: layout.font },
		probe: { ...record.probe, x: record.probe.x + offset.dx, y: record.probe.y + offset.dy },
	};
}

function keptShown(s: InkStroke, shown: FollowOffset | undefined): InkStroke {
	return shown && !isZero(shown) ? shiftedStroke(s, shown.dy, shown.dx) : s;
}

export function keptShownStrokes(strokes: readonly InkStroke[], list: readonly AttachmentData[]): readonly InkStroke[] {
	const by = new Map<string, FollowOffset>();
	for (const a of list) {
		if (isOpaqueAttachment(a) || !a.shown || isZero(a.shown)) continue;
		for (const id of a.strokeIds) by.set(id, a.shown);
	}
	return by.size === 0 ? strokes : strokes.map((s) => keptShown(s, by.get(s.id)));
}

export function shownList(follow: AttachFollow, list: readonly AttachmentData[]): readonly AttachmentData[] {
	let out: AttachmentData[] | null = null;
	for (let i = 0; i < list.length; i++) {
		const a = list[i]!;
		if (isOpaqueAttachment(a)) {
			const next = stampTie(a, follow.groupOffset(a.id));
			if (next !== a) (out ??= list.slice())[i] = next;
			continue;
		}
		const offset = follow.groupOffset(a.id);
		if (!offset || sameOffset(offset, a.shown ?? ZERO)) continue;
		(out ??= list.slice())[i] = withShown(a, offset);
	}
	return out ?? list;
}

function withShown(r: AttachmentRecord, offset: FollowOffset): AttachmentRecord {
	if (isZero(offset)) {
		if (!r.shown) return r;
		const rest = { ...r };
		delete rest.shown;
		return rest;
	}
	if (r.shown && r.shown.dx === offset.dx && r.shown.dy === offset.dy) return r;
	return { ...r, shown: { dx: offset.dx, dy: offset.dy } };
}

function unkept(r: AttachmentRecord | null): AttachmentRecord | null {
	if (!r?.shown) return r;
	const rest = { ...r };
	delete rest.shown;
	return rest;
}

function sameBesideOffsets(a: AttachmentRecord, b: AttachmentRecord): boolean {
	const bare = (r: AttachmentRecord) => ({ ...unkept(r), target: { ...r.target, from: 0, to: 0 } });
	return sameValue(bare(a), bare(b));
}

function sameAt(now: AttachmentRecord, r: AttachmentRecord): boolean {
	const placed = (x: AttachmentRecord) => ({ ...unkept(x), target: { kind: x.target.kind, from: x.target.from, to: x.target.to } });
	return sameValue(placed(now), placed(r));
}

function sameValue(a: unknown, b: unknown): boolean {
	if (a === b) return true;
	if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
	if (Array.isArray(a) !== Array.isArray(b)) return false;
	const ka = Object.keys(a), kb = Object.keys(b);
	if (ka.length !== kb.length) return false;
	for (const k of ka) if (!sameValue((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k])) return false;
	return true;
}

export function applyAttachOp(list: readonly AttachmentData[], step: AttachStep, docChanged = false): AttachmentData[] | null {
	const now = list.find((a) => a.id === step.id);
	if (now && isOpaqueAttachment(now)) return null;
	if (!docChanged) return sameSaved(unkept(now ?? null), unkept(step.before)) ? applyAttachStep(list, step) : null;
	const bare = (r: AttachmentRecord | null) => (r ? { ...unkept(r), target: null } : null);
	if (!sameSaved(bare(now ?? null), bare(step.before))) return null;
	return applyAttachStep(list, now && step.after ? { ...step, after: { ...step.after, target: now.target } } : step);
}

function sameSaved(a: unknown, b: unknown): boolean {
	if (typeof a === "number" && typeof b === "number") return nearSaved(a, b);
	if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return a === b;
	if (Array.isArray(a) !== Array.isArray(b)) return false;
	const ka = Object.keys(a), kb = Object.keys(b);
	return ka.length === kb.length && ka.every((k) => sameSaved((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}
