import type { BBox, InkStroke } from "../ink/Stroke";
import { inkRevision, sourceOf, strokeRev } from "../ink/StrokeRev";

export interface InkRow {
	top: number;
	bottom: number;
	ids: string[];
}

const splits = new WeakMap<InkRow, {mids: readonly number[]; marks: ReadonlyMap<string, string>}>();

function register(row: InkRow, byId: ReadonlyMap<string, Extent>, marks: ReadonlyMap<string, string>): InkRow {
	const inRow = new Set(row.ids), own = new Map<string, string>();
	for (const id of row.ids) {
		let host = marks.get(id);
		for (let n = marks.size; host !== undefined && marks.has(host) && n > 0; n--) host = marks.get(host);
		if (host !== undefined && !marks.has(host) && inRow.has(host)) own.set(id, host);
	}
	splits.set(row, {mids: row.ids.map((id) => { const e = byId.get(id)!; return (e.top + e.bottom) / 2; }), marks: own});
	return row;
}

function hostOf(mark: Extent, candidates: readonly Extent[]): string | undefined {
	let host: Extent | undefined, best = -Infinity;
	for (const c of candidates) {
		if (c.id === mark.id) continue;
		const overlap = Math.min(mark.right, c.right) - Math.max(mark.left, c.left);
		if (overlap > best) { best = overlap; host = c; }
	}
	return host !== undefined && host.top - mark.bottom <= host.bottom - host.top ? host.id : undefined;
}

function markGroupHost(ids: readonly string[], byId: ReadonlyMap<string, Extent>, letters: readonly Extent[], marks: Map<string, string>): void {
	const own = ids.filter((id) => !marks.has(id)).map((id) => byId.get(id)!);
	if (own.length === 0) return;
	const union: Extent = { id: "", top: Math.min(...own.map((e) => e.top)), bottom: Math.max(...own.map((e) => e.bottom)),
		left: Math.min(...own.map((e) => e.left)), right: Math.max(...own.map((e) => e.right)) };
	const host = hostOf(union, letters);
	if (host !== undefined) for (const e of own) marks.set(e.id, host);
}

type Entry = {id: string; stroke: InkStroke; rev: number; srev: number};
export type RowsMiss = {
	why: string; strokes: number; entries: number; idOff: number; copies: number; revOff: number; srevOff: number;
	deltas: Record<number, number>; offMoved: number; allMoved: number;
	left?: string[];
};
const entryOf = (stroke: InkStroke): Entry => ({id: stroke.id, stroke, rev: strokeRev(stroke), srev: strokeRev(sourceOf(stroke))});
const joins = (g: Group, b: {top: number; bottom: number; left: number; right: number}, h: number): boolean => {
	if (b.top > g.bottom || b.bottom < g.top) return false;
	const lo = Math.min(g.tallest, h), hi = Math.max(g.tallest, h);
	return Math.max(0, g.left - b.right, b.left - g.right) <= Math.max(3 * lo, hi) * (1 + 1e-9) + 1e-9;
};
const pairJoins = (a: Extent, b: Extent): boolean => {
	if (a.bottom <= b.top || b.bottom <= a.top) return false;
	const gap = Math.max(0, a.left - b.right, b.left - a.right), ha = a.bottom - a.top, hb = b.bottom - b.top;
	if (gap <= 3 * Math.min(ha, hb)) return true;
	const mark = (m: Extent, hm: number, o: Extent, ho: number) => hm <= ho / 4 && m.top >= o.top && m.bottom <= o.bottom && m.right - m.left <= ho * .34 && gap <= Math.max(3 * hm, ho);
	return mark(a, ha, b, hb) || mark(b, hb, a, ha);
};
const MARK_LETTER = .5;
const sameExtent = (a: Extent, b: Extent) => a.top === b.top && a.bottom === b.bottom && a.left === b.left && a.right === b.right;

export class InsertSpaceRows {
	private entries: Entry[] = [];
	readonly counts = {rebuilds: 0, fullRegroups: 0, touchedRows: 0, replaces: 0,
		candidates: 0, replacePool: 0, unchanged: 0, shiftPool: 0};
	private groupOf = new Map<string, Group>();
	private indexOf = new Map<string, number>();
	private seen: {list: readonly InkStroke[]; ink: number} | null = null;
	private rows: InkRow[] = [];
	private spans: {left: number; right: number}[] = [];
	private groups: Group[] = [];
	private extents: Extent[] = [];
	private markJoins = new Map<string, string>();
	private queued: {rows: readonly InkRow[]; ids: readonly string[]; steps: readonly number[]; textIds: readonly string[]} | null = null;
	onMiss: ((miss: RowsMiss) => void) | null = null;
	onTime: ((part: string, ms: number) => void) | null = null;
	private part = "";
	letterPx: number | undefined = undefined;
	private builtLetterPx: number | undefined = undefined;
	get primed(): boolean {
		return this.entries.length > 0;
	}
	get(strokes: readonly InkStroke[]): readonly InkRow[] {
		if (this.queued) this.runQueued(strokes);
		const was = this.builtLetterPx, now = this.letterPx;
		if (was !== now && (was === undefined || now === undefined || !(Math.abs(now - was) <= was * .1))) {
			this.builtLetterPx = this.letterPx;
			this.entries = [];
			this.seen = null;
		}
		const ink = inkRevision(), seen = this.seen;
		if (seen && seen.list === strokes && seen.ink === ink && strokes.length === this.entries.length) return this.rows;
		if (!this.confirm(strokes)) {
			if (this.onMiss) this.onMiss(this.missOf("confirm", strokes, null, 0));
			this.full(strokes);
		}
		this.seen = {list: strokes, ink};
		return this.rows;
	}

	private missOf(why: string, strokes: readonly InkStroke[], moved: ReadonlySet<string> | null, step: number): RowsMiss {
		const m: RowsMiss = {why, strokes: strokes.length, entries: this.entries.length, idOff: 0, copies: 0, revOff: 0, srevOff: 0, deltas: {}, offMoved: 0, allMoved: 0};
		const n = Math.min(strokes.length, this.entries.length);
		for (let i = 0; i < n; i++) {
			const e = this.entries[i]!, s = strokes[i]!, x = this.extents[i];
			const k = moved?.has(s.id) ? step : 0, shifted = x && !sameExtent({id: s.id, ...extentOf(s)}, x);
			if (shifted) m.allMoved++;
			if (e.id !== s.id) { m.idOff++; continue; }
			let off = false;
			if (e.stroke === s) {
				off = strokeRev(s) !== e.rev + k;
				if (off) m.revOff++;
			} else {
				m.copies++;
				const d = strokeRev(sourceOf(s)) - (e.srev + k);
				if (d !== 0) { off = true; m.srevOff++; m.deltas[d] = (m.deltas[d] ?? 0) + 1; }
			}
			if (off && shifted) m.offMoved++;
		}
		return m;
	}

	private no(why: string, strokes: readonly InkStroke[], moved: ReadonlySet<string> | null, step: number, left?: readonly string[]): false {
		if (this.onMiss) this.onMiss({...this.missOf(why, strokes, moved, step), ...(left ? {left: [...left]} : {})});
		return false;
	}

	private full(strokes: readonly InkStroke[]): void {
		this.entries = strokes.map(entryOf);
		({extents:this.extents,groups:this.groups,markJoins:this.markJoins,rows:this.rows,spans:this.spans} = localRowsOf(strokes, this.letterPx));
		this.groupOf.clear();
		this.indexOf.clear();
		for (const g of this.groups) for (const id of g.ids) this.groupOf.set(id, g);
		strokes.forEach((s, i) => this.indexOf.set(s.id, i));
		this.counts.rebuilds++;
		this.counts.fullRegroups++;
	}

	private confirm(strokes: readonly InkStroke[]): boolean {
		if (strokes.length !== this.entries.length) return false;
		const changed: number[] = [];
		for (let i = 0; i < strokes.length; i++) {
			const e = this.entries[i]!, s = strokes[i]!;
			if (e.stroke === s) {
				if (strokeRev(s) === e.rev) continue;
				const src = sourceOf(s);
				if (src === s || strokeRev(src) !== e.srev) return false;
				changed.push(i);
				continue;
			}
			if (e.id !== s.id || strokeRev(sourceOf(s)) !== e.srev) return false;
			changed.push(i);
		}
		return changed.length === 0 || this.replace(strokes, changed);
	}

	private replace(strokes: readonly InkStroke[], idx: readonly number[]): boolean {
		const moved: Extent[] = [];
		for (const i of idx) {
			const s = strokes[i]!, x = {id: s.id, ...extentOf(s)};
			this.entries[i] = entryOf(s);
			if (sameExtent(x, this.extents[i]!)) continue;
			this.extents[i] = x;
			moved.push(x);
		}
		if (moved.length === 0) return true;
		const hit = new Set<Group>();
		for (const x of moved) {
			const g = this.groupOf.get(x.id);
			if (!g) {
				this.entries = [];
				return false;
			}
			hit.add(g);
		}
		const t0 = this.onTime ? performance.now() : 0;
		const vacated = [...hit], groups = this.groups;
		let tallest = 0;
		for (const g of groups) tallest = Math.max(tallest, g.bottom - g.top);
		const from = (y: number) => {
			let lo = 0, hi = groups.length;
			while (lo < hi) { const mid = (lo + hi) >> 1; if (groups[mid]!.top < y) lo = mid + 1; else hi = mid; }
			return lo;
		};
		const visit = (top: number, bottom: number, test: (g: Group) => boolean) => {
			for (let i = from(top - tallest); i < groups.length && groups[i]!.top <= bottom; i++) {
				const g = groups[i]!;
				if (hit.has(g) || g.bottom < top) continue;
				this.counts.candidates++;
				if (test(g)) hit.add(g);
			}
		};
		for (const x of moved) visit(x.top, x.bottom, g => g.ids.some(id => pairJoins(x, this.extents[this.indexOf.get(id)!]!)));
		for (const v of vacated) visit(v.top, v.bottom, g => joins(g, v, v.tallest));
		const pool: Extent[] = [];
		for (const g of hit) for (const id of g.ids) pool.push(this.extents[this.indexOf.get(id)!]!);
		pool.sort((a, b) => this.indexOf.get(a.id)! - this.indexOf.get(b.id)!);
		this.counts.replacePool += pool.length;
		const t1 = this.onTime ? performance.now() : 0;
		const markJoins = new Map(this.markJoins);
		for (const x of pool) markJoins.delete(x.id);
		const again = groupsOf(pool, markJoins);
		if (this.onTime) {
			this.onTime(this.part + "search", t1 - t0); this.onTime(this.part + "groupsOf", performance.now() - t1);
			const key = (ids: readonly string[]) => [...ids].sort().join(" ");
			const was = new Set([...hit].map(g => key(g.ids)));
			for (const g of again) if (was.has(key(g.ids))) this.counts.unchanged++;
		}
		const next: (Group & {src?: Group})[] = [];
		for (const g of this.groups) if (!hit.has(g)) next.push({...g, src: g});
		for (const g of again) next.push(g);
		next.sort((a, b) => a.top - b.top || a.left - b.left);
		for (let i = 1; i < next.length; i++) {
			const a = next[i - 1]!, b = next[i]!;
			if (a.top === b.top && a.left === b.left && !(a.src && b.src)) {
				this.entries = [];
				return false;
			}
		}
		const nextGroups = next.map(n => n.src ?? n);
		for (const g of again) for (const id of g.ids) this.groupOf.set(id, g);
		this.groups = nextGroups;
		this.markJoins = markJoins;
		const t2 = this.onTime ? performance.now() : 0;
		({ rows: this.rows, spans: this.spans } = withMarks(nextGroups, this.extents, markJoins, this.letterPx));
		if (this.onTime) this.onTime(this.part + "withMarks", performance.now() - t2);
		this.counts.touchedRows += hit.size;
		this.counts.replaces++;
		return true;
	}

	queueShift(rows: readonly InkRow[], ids: readonly string[], steps: readonly number[], textIds: readonly string[] = []): void {
		this.queued = {rows, ids, steps, textIds};
	}

	runQueued(strokes: readonly InkStroke[]): boolean {
		const q = this.queued;
		if (!q) return false;
		this.queued = null;
		return this.shift(strokes, q.rows, q.ids, q.steps, q.textIds);
	}

	shift(strokes: readonly InkStroke[], rows: readonly InkRow[], ids: readonly string[], steps: readonly number[], textIds: readonly string[] = []): boolean {
		if (rows !== this.rows || steps.length === 0 || strokes.length !== this.entries.length) return this.no("shift:rows-or-length", strokes, null, steps.length);
		const stored = new Set(ids), text = new Set(textIds), moved = new Set([...ids, ...textIds]);
		if (stored.size !== ids.length || text.size !== textIds.length || moved.size !== ids.length + textIds.length) return this.no("shift:dup-ids", strokes, stored, steps.length);
		let found = 0;
		for (let i = 0; i < strokes.length; i++) {
			const e = this.entries[i]!, s = strokes[i]!;
			const m = moved.has(s.id);
			if (m) found++;
			const step = stored.has(s.id) ? steps.length : 0, src = sourceOf(s);
			if (e.stroke === s && src === s ? strokeRev(s) !== e.rev + step : (e.id !== s.id || strokeRev(src) !== e.srev + step)) return this.no("shift:rev", strokes, stored, steps.length);
		}
		if (found !== moved.size) return this.no("shift:not-found", strokes, stored, steps.length);
		const f = (y: number) => { for (const d of steps) y += d; return y; };
		const box = (ids: string[]): Group => {
			const g: Group = {top: Infinity, bottom: -Infinity, left: Infinity, right: -Infinity, tallest: 0, ids};
			for (const id of ids) {
				const x = this.extents[this.indexOf.get(id)!]!;
				g.top = Math.min(g.top, x.top); g.bottom = Math.max(g.bottom, x.bottom);
				g.left = Math.min(g.left, x.left); g.right = Math.max(g.right, x.right);
				g.tallest = Math.max(g.tallest, x.bottom - x.top);
			}
			return g;
		};
		const groups: Group[] = [], halves: {whole: Group; moved: Group; stay: Group}[] = [];
		let inGroups = 0;
		const isMoved: boolean[] = [];
		for (const g of this.groups) {
			let n = 0;
			for (const id of g.ids) if (moved.has(id)) n++;
			inGroups += n;
			const mv = n !== 0 && n !== g.ids.length ? g.ids.filter(id => moved.has(id)) : null;
			if (mv && mv.length > 0 && mv.length < g.ids.length) {
				const h = {whole: g, moved: box(mv), stay: box(g.ids.filter(id => !moved.has(id)))};
				if (!(f(h.moved.top) > h.moved.top)) return this.no("shift:not-lower", strokes, stored, steps.length);
				halves.push(h);
				groups.push(h.moved, h.stay);
				isMoved.push(true, false);
				continue;
			}
			if (n > 0 && !(f(g.top) > g.top)) return this.no("shift:not-lower", strokes, stored, steps.length);
			groups.push(g);
			isMoved.push(n > 0);
		}
		if (inGroups !== moved.size) return this.no("shift:in-groups", strokes, stored, steps.length);
		if (halves.length) {
			const order = groups.map((_, i) => i).sort((a, b) => groups[a]!.top - groups[b]!.top || groups[a]!.left - groups[b]!.left);
			const g2 = order.map(i => groups[i]!), m2 = order.map(i => isMoved[i]!);
			groups.splice(0, groups.length, ...g2);
			isMoved.splice(0, isMoved.length, ...m2);
		}
		const movedAt: number[] = [], stayAt: number[] = [];
		groups.forEach((_, i) => (isMoved[i] ? movedAt : stayAt).push(i));
		const ts0 = this.onTime ? performance.now() : 0;
		const newTop = movedAt.map(i => f(groups[i]!.top)), touched = new Set<number>();
		if (halves.length) {
			const at = (g: Group, m: boolean): Group => m ? {...g, top: f(g.top), bottom: f(g.bottom)} : g;
			const split = new Set<Group>();
			for (const h of halves) split.add(h.moved).add(h.stay);
			groups.forEach((g, i) => { if (split.has(g)) touched.add(i); });
			const probes: {b: Group; h: number}[] = [];
			for (const h of halves) probes.push({b: h.stay, h: h.stay.tallest}, {b: at(h.moved, true), h: h.moved.tallest}, {b: h.whole, h: h.whole.tallest}, {b: at(h.whole, true), h: h.whole.tallest});
			groups.forEach((g, i) => {
				if (touched.has(i)) return;
				const p = at(g, isMoved[i]!);
				if (probes.some(({b, h}) => joins(p, b, h))) touched.add(i);
			});
		}
		for (const si of stayAt) {
			const st = groups[si]!;
			for (let k = 0; k < movedAt.length && newTop[k]! <= st.bottom; k++) {
				const mv = groups[movedAt[k]!]!;
				if (f(mv.bottom) < st.top) continue;
				const apart = Math.max(0, st.left - mv.right, mv.left - st.right);
				const lo = Math.min(st.tallest, mv.tallest), hi = Math.max(st.tallest, mv.tallest);
				if (apart <= Math.max(3 * lo, hi) * (1 + 1e-9) + 1e-9) { touched.add(si); touched.add(movedAt[k]!); }
			}
		}
		const next: (Group & {kept: boolean; src?: Group})[] = [];
		groups.forEach((g, i) => {
			if (touched.has(i)) return;
			next.push(isMoved[i] ? { top: f(g.top), bottom: f(g.bottom), left: g.left, right: g.right, tallest: g.tallest, ids: g.ids, kept: false } : { ...g, kept: true, src: g });
		});
		const extents = this.extents.map(e => moved.has(e.id) ? { ...e, top: f(e.top), bottom: f(e.bottom) } : e);
		const markJoins = new Map(this.markJoins);
		const ts1 = this.onTime ? performance.now() : 0;
		if (touched.size) {
			const again = new Set<string>();
			for (const i of touched) for (const id of groups[i]!.ids) again.add(id);
			this.counts.shiftPool += again.size;
			for (const id of again) markJoins.delete(id);
			for (const g of groupsOf(extents.filter(e => again.has(e.id)), markJoins)) next.push({ ...g, kept: false });
		}
		if (this.onTime) { this.onTime("shift.search", ts1 - ts0); this.onTime("shift.groupsOf", performance.now() - ts1); }
		next.sort((a, b) => a.top - b.top || a.left - b.left);
		for (let i = 1; i < next.length; i++) {
			const a = next[i - 1]!, b = next[i]!;
			if (a.top === b.top && a.left === b.left && !(a.kept && b.kept)) return this.no("shift:tie", strokes, stored, steps.length);
		}
		const nextGroups: Group[] = next.map(({ top, bottom, left, right, tallest, ids, src }) => src ?? ({ top, bottom, left, right, tallest, ids }));
		const copies: number[] = [];
		for (let i = 0; i < strokes.length; i++) {
			const s = strokes[i]!;
			if (!moved.has(s.id)) continue;
			this.entries[i] = entryOf(s);
			if (sourceOf(s) !== s || text.has(s.id)) copies.push(i);
		}
		this.extents = extents;
		this.groups = nextGroups;
		this.markJoins = markJoins;
		nextGroups.forEach((g, i) => { if (!next[i]!.src) for (const id of g.ids) this.groupOf.set(id, g); });
		const ts2 = this.onTime ? performance.now() : 0;
		({ rows: this.rows, spans: this.spans } = withMarks(nextGroups, extents, markJoins, this.letterPx));
		if (this.onTime) this.onTime("shift.withMarks", performance.now() - ts2);
		this.counts.touchedRows += touched.size;
		if (copies.length > 0) {
			this.part = "copies.";
			let ok: boolean;
			try { ok = this.replace(strokes, copies); } finally { this.part = ""; }
			if (!ok) return this.no("shift:copy-replace", strokes, stored, steps.length);
		}
		this.seen = { list: strokes, ink: inkRevision() };
		return true;
	}
}

export interface SpaceBoundary { y: number; from: number; lineHeight: number; text?: boolean; blockFallback?: boolean }

export interface SpaceProtectedBlock { from: number; to: number; frontmatter?: boolean }

export function spaceProtectedBlocks(textAt:(line:number)=>string,count:number):SpaceProtectedBlock[] {
	const blocks:SpaceProtectedBlock[]=[];
	let paragraph=0,open:{from:number;mark:string;length:number;frontmatter?:boolean}|null=null;
	for(let n=1;n<=count;n++){
		const text=textAt(n);
		if(open){
			const close=open.frontmatter?/^(?:---|\.\.\.)\s*$/.test(text):
				new RegExp(`^ {0,3}${open.mark}{${open.length},}\\s*$`).test(text);
			if(close){blocks.push({from:open.from,to:n,frontmatter:open.frontmatter});open=null;}
			continue;
		}
		if(n===1&&/^\uFEFF?---\s*$/.test(text)){open={from:n,mark:"",length:0,frontmatter:true};paragraph=0;continue;}
		const fence=/^ {0,3}(`{3,}|~{3,})/.exec(text);
		if(fence){open={from:n,mark:fence[1]![0]!,length:fence[1]!.length};paragraph=0;continue;}
		if(!text.trim()){paragraph=0;continue;}
		if(paragraph&&/^ {0,3}(?:=+|-+)\s*$/.test(text)){
			blocks.push({from:paragraph,to:n});paragraph=0;continue;
		}
		if(!paragraph)paragraph=n;
	}
	if(open)blocks.push({from:open.from,to:count,frontmatter:open.frontmatter});
	return blocks;
}

export function canSplitParagraph(text: string, offset: number): boolean {
	if(offset<=0||offset>=text.length)return false;
	if(!/\s/.test(text[offset-1]!)&&!/\s/.test(text[offset]!))return false;
	if(/^(?: {4}|\t| {0,3}(?:#{1,6}\s|>|[-+*]\s|\d+[.)]\s|~{3}))/.test(text))return false;
	return !/[`*_\\[\]<>|$]/.test(text);
}

export function nearestSpaceBoundary(
	y: number,
	at: (y: number, direction: -1 | 1) => SpaceBoundary | null
): SpaceBoundary | null {
	const candidates: SpaceBoundary[] = [];
	for (const direction of [-1,1] as const) {
		const boundary=at(y,direction);
		if (boundary && Number.isFinite(boundary.y)) candidates.push(boundary);
	}
	return candidates.sort((a,b)=>Math.abs(a.y-y)-Math.abs(b.y-y)||b.y-a.y)[0]??null;
}

function extentOf(stroke: InkStroke): { top: number; bottom: number; left:number; right:number } {
	const pts = stroke.points;
	if (pts.length === 0) return { top: stroke.bbox.y, bottom: stroke.bbox.y + stroke.bbox.height, left:stroke.bbox.x, right:stroke.bbox.x+stroke.bbox.width };
	let top = Infinity;
	let bottom = -Infinity;
	let left = Infinity, right = -Infinity;
	for (const p of pts) {
		if (p.y < top) top = p.y;
		if (p.y > bottom) bottom = p.y;
		if (p.x < left) left = p.x;
		if (p.x > right) right = p.x;
	}
	return { top, bottom, left, right };
}

export function rowsOf(strokes: readonly InkStroke[]): InkRow[] {
	const spans = new Map<string, { left: number; right: number }>();
	for (const s of strokes) spans.set(s.id, { left: s.bbox.x, right: s.bbox.x + s.bbox.width });
	const items = strokes
		.map((s) => ({ id: s.id, ...extentOf(s) }))
		.sort((a, b) => a.top - b.top);

	const rows: InkRow[] = [];
	for (const it of items) {
		const cur = rows[rows.length - 1];
		if (cur && it.top < cur.bottom) {
			cur.ids.push(it.id);
			if (it.bottom > cur.bottom) cur.bottom = it.bottom;
			continue;
		}
		rows.push({ top: it.top, bottom: it.bottom, ids: [it.id] });
	}

	const first = new Map(rows.map((r) => [r, { top: r.top, bottom: r.bottom, span: xSpan(r.ids, spans), ids: [...r.ids] }]));
	const byId = new Map(items.map((it) => [it.id, it]));
	const marks = new Map<string, string>();
	groupsOf(items, marks);
	for (let i = rows.length - 2; i >= 0; i--) {
		const mark = rows[i]!;
		const host = rows[i + 1]!;
		const base = first.get(host)!;
		const gap = base.top - mark.bottom;
		if (gap < 0 || gap > base.bottom - base.top) continue;
		const m = first.get(mark)!.span;
		const h = base.span;
		if (m === null || h === null) continue;
		const narrow = m.right - m.left <= (h.right - h.left) * 0.34;
		const over = m.left >= h.left - 1 && m.right <= h.right + 1;
		if (!narrow || !over) continue;
		const letters = base.ids.filter((id) => !marks.has(id)).map((id) => byId.get(id)!);
		markGroupHost(mark.ids, byId, letters, marks);
		host.ids.push(...mark.ids);
		host.top = Math.min(host.top, mark.top);
		rows.splice(i, 1);
	}
	for (const r of rows) register(r, byId, marks);
	return rows;
}

function xSpan(
	ids: readonly string[],
	spans: ReadonlyMap<string, { left: number; right: number }>
): { left: number; right: number } | null {
	let left = Infinity;
	let right = -Infinity;
	for (const id of ids) {
		const s = spans.get(id);
		if (!s) continue;
		if (s.left < left) left = s.left;
		if (s.right > right) right = s.right;
	}
	return left === Infinity ? null : { left, right };
}

function localRowsOf(strokes: readonly InkStroke[], letterPx?: number): {extents: Extent[]; groups: Group[]; markJoins: Map<string, string>; rows: InkRow[]; spans: {left: number; right: number}[]} {
	const extents = strokes.map((s) => ({ id: s.id, ...extentOf(s) }));
	const markJoins = new Map<string, string>();
	const groups = groupsOf(extents, markJoins);
	return {extents, groups, markJoins, ...withMarks(groups, extents, markJoins, letterPx)};
}

type Extent = {id: string; top: number; bottom: number; left: number; right: number};

type Group = InkRow & {left: number; right: number; tallest: number};

function groupsOf(extents: readonly Extent[], joins?: Map<string, string>): Group[] {
	const items = [...extents].sort((a, b) => a.top - b.top || a.left-b.left);
	const parents=items.map((_,i)=>i);
	const root=(i:number):number=>{
		while(parents[i]!==i){parents[i]=parents[parents[i]!]!;i=parents[i]!;}
		return i;
	};
	const markTo=items.map(()=>-1),markGap=items.map(()=>Infinity),joined=items.map(()=>false);
	const markJoin=(m:number,o:number,gap:number)=>{
		const mk=items[m]!,ot=items[o]!,hm=mk.bottom-mk.top,ho=ot.bottom-ot.top;
		if(!(hm<=ho/4&&mk.top>=ot.top&&mk.bottom<=ot.bottom&&mk.right-mk.left<=ho*.34&&gap<=Math.max(3*hm,ho)))return;
		if(gap<markGap[m]!||(gap===markGap[m]!&&o<markTo[m]!)){markGap[m]=gap;markTo[m]=o;}
	};
	let active:number[]=[];
	for(let i=0;i<items.length;i++){
		const a=items[i]!;
		active=active.filter(j=>items[j]!.bottom>a.top);
		for(const j of active){
			const b=items[j]!;
			if(a.bottom<=b.top)continue;
			const gap=Math.max(0,a.left-b.right,b.left-a.right);
			if(gap<=3*Math.min(a.bottom-a.top,b.bottom-b.top)){parents[root(i)]=root(j);joined[i]=joined[j]=true;}
			markJoin(i,j,gap);markJoin(j,i,gap);
		}
		active.push(i);
	}
	markTo.forEach((o,m)=>{if(o>=0&&!joined[m]){parents[root(m)]=root(o);joins?.set(items[m]!.id,items[o]!.id);}});
	const grouped=new Map<number,Group>();
	items.forEach((s,i)=>{
		const key=root(i),row=grouped.get(key);
		if(row){row.ids.push(s.id);row.top=Math.min(row.top,s.top);row.bottom=Math.max(row.bottom,s.bottom);row.left=Math.min(row.left,s.left);row.right=Math.max(row.right,s.right);row.tallest=Math.max(row.tallest,s.bottom-s.top);}
		else grouped.set(key,{top:s.top,bottom:s.bottom,left:s.left,right:s.right,tallest:s.bottom-s.top,ids:[s.id]});
	});
	return [...grouped.values()].sort((a,b)=>a.top-b.top||a.left-b.left);
}

function withMarks(groups: readonly Group[], extents: readonly Extent[], joins: ReadonlyMap<string, string>, letterPx?: number): {rows: InkRow[]; spans: {left: number; right: number}[]} {
	const byId=new Map(extents.map(e=>[e.id,e]));
	const marks=new Map(joins);
	const rows=groups.map((g,ord)=>({g,ord,top:g.top,left:g.left,right:g.right,ids:[...g.ids]}));
	const byTop=[...rows];
	const firstFrom=(y:number)=>{
		let lo=0,hi=byTop.length;
		while(lo<hi){const mid=(lo+hi)>>1;if(byTop[mid]!.g.top<y)lo=mid+1;else hi=mid;}
		return lo;
	};
	let tallest=0;
	for(const {g} of rows)tallest=Math.max(tallest,g.bottom-g.top);
	for(const mark of [...rows].reverse()){
		const m=mark.g;
		if(letterPx!==undefined && m.bottom-m.top>=letterPx*MARK_LETTER)continue;
		let host:(typeof rows)[number]|null=null;
		for(let i=firstFrom(m.bottom);i<byTop.length;i++){
			const cand=byTop[i]!,c=cand.g;
			if(c.top-m.bottom>tallest)break;
			if(cand===mark)continue;
			const height=c.bottom-c.top,gap=c.top-m.bottom;
			if(!(height>0 && gap>=0 && gap<=height && m.bottom-m.top<=height*.34 &&
				m.right-m.left<=Math.max(c.right-c.left,height*.25)*.34 &&
				m.left>=c.left-height*.1 && m.right<=c.right+height*.1))continue;
			if(host){
				const h=host.g;
				const order=(c.top-m.bottom)-(h.top-m.bottom)||
					Math.abs(c.left+c.right-m.left-m.right)-Math.abs(h.left+h.right-m.left-m.right)||
					c.left-h.left||cand.ord-host.ord;
				if(!(order<0))continue;
			}
			host=cand;
		}
		if(!host)continue;
		const letters=host.g.ids.filter(id=>!marks.has(id)).map(id=>byId.get(id)!);
		markGroupHost(mark.ids,byId,letters,marks);
		host.ids.push(...mark.ids);host.top=mark.top;
		host.left=Math.min(host.left,mark.left);host.right=Math.max(host.right,mark.right);
		byTop.splice(byTop.indexOf(mark),1);
	}
	byTop.sort((a,b)=>a.top-b.top||a.left-b.left||a.ord-b.ord);
	return {rows:byTop.map(({top,g,ids})=>register({top,bottom:g.bottom,ids},byId,marks)),spans:byTop.map(({left,right})=>({left,right}))};
}

export function snapLine(rows: readonly InkRow[], lineY: number): number {
	return rows.filter(row=>lineY>row.top&&lineY<row.bottom).flatMap(row=>[row.top,row.bottom])
		.sort((a,b)=>Math.abs(a-lineY)-Math.abs(b-lineY)||b-a)[0]??lineY;
}

export function strokeIdsBelow(strokes: readonly InkStroke[], lineY: number, rows: readonly InkRow[] = rowsOf(strokes), groups?: { move: ReadonlySet<string>; hold: ReadonlySet<string> }): string[] {
	const moving = new Set<string>();
	let own: Map<string, number> | null = null;
	for (const row of rows) {
		const side = sideOf(row, lineY);
		if (side === "under") for (const id of row.ids) moving.add(id);
		if (side !== "crossed") continue;
		const split = splits.get(row);
		let mids = split?.mids;
		if (mids === undefined || mids.length !== row.ids.length) {
			own ??= new Map(strokes.map((s) => { const e = extentOf(s); return [s.id, (e.top + e.bottom) / 2]; }));
			const at = own;
			mids = row.ids.map((id) => at.get(id) ?? NaN);
		}
		for (const id of crossedMoving(row, mids, split?.marks, lineY)) moving.add(id);
	}
	if (groups) {
		for (const id of groups.hold) moving.delete(id);
		for (const id of groups.move) moving.add(id);
	}
	return strokes.filter((s) => moving.has(s.id)).map((s) => s.id);
}

function sideOf(row: InkRow, lineY: number): "under" | "crossed" | "over" {
	return row.top >= lineY ? "under" : lineY < row.bottom ? "crossed" : "over";
}

function crossedMoving(row: InkRow, mids: readonly number[], marks: ReadonlyMap<string, string> | undefined, lineY: number): string[] {
	const at = new Map(row.ids.map((id, i) => [id, mids[i]!]));
	return row.ids.filter((id) => at.get(marks?.get(id) ?? id)! > lineY);
}

export function sameRowSides(rows: readonly InkRow[], a: number, b: number): boolean {
	if (a === b) return true;
	for (const row of rows) {
		const side = sideOf(row, a);
		if (side !== sideOf(row, b)) return false;
		if (side !== "crossed") continue;
		const split = splits.get(row);
		if (split === undefined || split.mids.length !== row.ids.length) return false;
		const mids = split.mids;
		for (let i = 0; i < mids.length; i++) {
			if (split.marks.has(row.ids[i]!)) continue;
			if ((mids[i]! > a) !== (mids[i]! > b)) return false;
		}
	}
	return true;
}

export function boundsOf(strokes: readonly InkStroke[], ids: readonly string[]): BBox | null {
	const wanted = new Set(ids);
	let minX = Infinity;
	let minY = Infinity;
	let maxX = -Infinity;
	let maxY = -Infinity;
	let found = false;
	for (const s of strokes) {
		if (!wanted.has(s.id)) continue;
		found = true;
		const b = s.bbox;
		if (b.x < minX) minX = b.x;
		if (b.y < minY) minY = b.y;
		if (b.x + b.width > maxX) maxX = b.x + b.width;
		if (b.y + b.height > maxY) maxY = b.y + b.height;
	}
	if (!found) return null;
	return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

export function sweptRect(bounds: BBox, dy: number): BBox {
	return {
		x: bounds.x,
		y: dy < 0 ? bounds.y + dy : bounds.y,
		width: bounds.width,
		height: bounds.height + Math.abs(dy),
	};
}

export function lineSteps(dyNote: number, lineHeightNote: number): number {
	if (!(lineHeightNote > 0)) return 0;
	return Math.round(dyNote / lineHeightNote);
}

export function blankLinesAbove(
	textAt: (lineNumber: number) => string,
	lineNumber: number,
	want: number,
	blockOver: (lineNumber: number) => boolean = () => false
): number {
	let n = 0;
	let i = lineNumber - 1;
	while (n < want && i >= 1 && textAt(i).trim() === "" && !blockOver(i + 1)) {
		n++;
		i--;
	}
	return n;
}
