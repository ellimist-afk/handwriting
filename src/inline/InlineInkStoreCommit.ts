import { InkStroke, type InkPoint, type InkTool } from "../ink/Stroke";
import { recolourEdits as editsFor, type RecolourEdits } from "../ink/InkRecolour";
import { savedInList, type PageData } from "../model/PageData";
import { scaleStroke, translateStroke } from "../objects/Selection";
import { bumpInkListRevision, bumpInkRevision, bumpStrokeRev } from "../ink/StrokeRev";
import { notifyInkChanged } from "./InkEvents";
import { installMethods } from "./InstallMethods";
import type { NoteRecord, InlineInkStore } from "./InlineInkStore";
import { attachmentMembership, replaceMembers } from "./InkAttachments";
import type { StrokeShape } from "./LassoTransform";
import { nearSaved } from "./SavedPlace";
import { surfaceExtents } from "./SurfaceExtent";

declare module "./InlineInkStore" {
	interface InlineInkStore {
		commit(path: string, stroke: InkStroke): void;
		commitGesture(path: string, strokes: readonly InkStroke[]): void;
		applyAdd(path: string, strokes: readonly InkStroke[], indices?: readonly number[], neighbours?: { next?: readonly (string | null)[]; prev?: readonly (string | null)[] }): void;
		applyAddLive(path: string, strokes: readonly InkStroke[], indices?: readonly number[], rollback?: boolean): void;
		reinsertLive(path: string, groups: ReadonlyArray<{ readonly index: number; readonly pieces: readonly InkStroke[]; readonly parent?: string; readonly fresh?: boolean }>): void;
		insert(rec: NoteRecord, strokes: readonly InkStroke[], indices?: readonly number[], neighbours?: { next?: readonly (string | null)[]; prev?: readonly (string | null)[] }): void;
		applyRemove(path: string, ids: readonly string[]): Array<{ stroke: InkStroke; index: number }>;
		takeLive(path: string, ids: readonly string[], rollback?: boolean): Array<{ stroke: InkStroke; index: number }>;
		standsAt(path: string, ids: readonly string[], from: ReadonlyArray<{ x: number; y: number }>): boolean;
		holdsAll(path: string, ids: readonly string[]): boolean;
		recordIds(path: string): string[];
		take(path: string, ids: readonly string[]): Array<{ stroke: InkStroke; index: number }>;
		moveStrokes(path: string, ids: readonly string[], dx: number, dy: number, rollback?: boolean): boolean;
		rewriteStrokes(path: string, edits: ReadonlyArray<{ readonly id: string; readonly shape: StrokeShape }>): void;
		recolourEdits(path: string, ids: readonly string[], tool: InkTool, color: string): RecolourEdits;
		recolourStrokes(path: string, ids: readonly string[], colors: readonly string[]): void;
	}
}

const cutFrom = new WeakMap<NoteRecord, Map<string, string>>();

export function cutSource(rec: NoteRecord, id: string): string | undefined {
	return cutFrom.get(rec)?.get(id);
}

const changedFrom = new WeakMap<NoteRecord, Map<string, InkStroke | null>>();

export function unsavedChanges(rec: NoteRecord): ReadonlyMap<string, InkStroke | null> | undefined {
	return changedFrom.get(rec);
}

export function changesHanded(rec: NoteRecord): void {
	changedFrom.delete(rec);
}

interface HandedSave {
	readonly page: PageData;
	readonly ids: readonly string[];
	readonly before: ReadonlyArray<readonly [string, InkStroke]>;
	readonly groups: readonly string[];
}

const handedSaves = new WeakMap<NoteRecord, HandedSave[]>();
const HANDED_MAX = 64;

const landedFrom = new WeakMap<NoteRecord, Map<string, InkStroke[]>>();

const savedChanges = new WeakMap<NoteRecord, Set<string>>();

export function changesHandedTo(rec: NoteRecord, page: PageData, landed: ((page: PageData) => boolean) | undefined, groups?: ReadonlySet<string>): void {
	if (!landed) return;
	takeLandedChanges(rec, landed);
	const from = changedFrom.get(rec);
	const ids = [...(from?.keys() ?? [])];
	const before: Array<readonly [string, InkStroke]> = [];
	for (const [id, was] of from ?? []) if (was) before.push([id, was]);
	const saved = savedChanges.get(rec);
	if (saved) for (const id of ids) saved.delete(id);
	let list = handedSaves.get(rec);
	if (!list) handedSaves.set(rec, (list = []));
	list.push({ page, ids, before, groups: [...(groups ?? [])] });
	if (list.length > HANDED_MAX) {
		cutReads.delete(rec);
		const gone = list.shift()!;
		const next = list[0]!;
		list[0] = { ...next, ids: [...gone.ids, ...next.ids], before: [...gone.before, ...next.before], groups: [...gone.groups, ...next.groups] };
	}
}

export function handedBefore(rec: NoteRecord): Array<readonly [string, InkStroke]> {
	return (handedSaves.get(rec) ?? []).flatMap((e) => e.before);
}

export function handedIds(rec: NoteRecord): Set<string> {
	return new Set((handedSaves.get(rec) ?? []).flatMap((e) => e.ids));
}

export function handedGroups(rec: NoteRecord): Set<string> {
	return new Set((handedSaves.get(rec) ?? []).flatMap((e) => e.groups));
}

export function landedVersions(rec: NoteRecord, id: string): readonly InkStroke[] {
	return landedFrom.get(rec)?.get(id) ?? [];
}

type InlineInkHost = NonNullable<InlineInkStore["host"]>;
const observations = new WeakMap<NoteRecord, {
	host: InlineInkHost;
	id: string;
	lifetime: AbortController;
	read: () => string | undefined;
	back?: ReadBack;
}>();

interface ReadBack {
	readonly text: string;
	strokes?: ReadonlyMap<string, number>;
}

interface CutRead {
	host: InlineInkHost;
	id: string;
	request: WeakSet<PageData>;
	members: WeakMap<InkStroke, InkStroke>;
	seen: WeakSet<InkStroke>;
	versions: WeakSet<InkStroke>;
}

const cutReads = new WeakMap<NoteRecord, CutRead>();

const savedWhole = new WeakMap<InkStroke, string>();

function observeCutMembers(rec: NoteRecord, host: InlineInkHost, page: PageData): void {
	const prior = cutReads.get(rec);
	if (host.watchInlineSave || !rec.pageId || rec.pageId !== page.pageId || !host.sidecarLanded || !cutFrom.has(rec)) {
		cutReads.delete(rec);
		return;
	}
	const members = new WeakMap<InkStroke, InkStroke>();
	const ids = new Set<string>();
	for (const s of page.strokes) {
		if (!cutSource(rec, s.id)) continue;
		if (ids.has(s.id)) {
			cutReads.delete(rec);
			return;
		}
		ids.add(s.id);
		members.set(s, { ...s, points: s.points.map(p => ({ ...p })), bbox: { ...s.bbox } });
	}
	const versions = prior?.host === host && prior.id === rec.pageId ? prior.versions : new WeakSet<InkStroke>();
	cutReads.set(rec, { host, id: rec.pageId, request: new WeakSet([page]), members, seen: new WeakSet(), versions });
}

function readBackOf(rec: NoteRecord): ReadBack | undefined {
	const saved = observations.get(rec), last = handedSaves.get(rec)?.at(-1)?.page;
	const text = saved && saved.id === rec.pageId && (!last || saved.host.sidecarLanded?.(last)) ? saved.read() : undefined;
	if (!saved || text === undefined) return undefined;
	return saved.back?.text === text ? saved.back : (saved.back = { text });
}

function confirmCutMembers(rec: NoteRecord, page: PageData | undefined): void {
	const read = cutReads.get(rec);
	if (!read || !page || !read.request.has(page) || read.id !== rec.pageId || page.pageId !== read.id ||
		!read.host.sidecarLanded?.(page)) return;
	for (const s of page.strokes) {
		const original = read.members.get(s);
		if (original && JSON.stringify(original) === JSON.stringify(s)) read.seen.add(s);
	}
}

const STROKE_HEAD = /"id":[^[\]{}]*(?:"lineAnchor":\{[^[\]{}]*(?:\[(?:\{[^[\]{}]*\},?)*\][^[\]{}]*)?\},)?"pts":\[/y;
const WORD = /"(?:[^"\\]|\\.)*"/y;

function recordAt(text: string, at: number): { id: number; end: number } {
	let id = -1;
	for (let i = at + 1, open = 0, quoted = false; i < text.length; i++) {
		const c = text[i];
		if (quoted) {
			if (c === "\\") i++;
			else if (c === '"') quoted = false;
		} else if (c === '"') {
			quoted = true;
			if (open > 0 || id >= 0 || !text.startsWith('"id":', i)) continue;
			STROKE_HEAD.lastIndex = id = i;
			if (!STROKE_HEAD.test(text)) continue;
			const from = STROKE_HEAD.lastIndex, end = text.indexOf("]}", from), word = text.indexOf('"', from);
			if (end >= 0 && (word < 0 || word > end)) return { id, end: end + 2 };
		} else if (c === "[" || c === "{") open++;
		else if ((c === "]" || c === "}") && --open < 0) return { id, end: i + 1 };
	}
	return { id, end: text.length };
}

function strokesIn(text: string): ReadonlyMap<string, number> {
	const list = '"strokes":[';
	for (let from = text.indexOf(list); from >= 0; from = text.indexOf(list, from + 1)) {
		const found = new Map<string, number>();
		let at = from + list.length - 1;
		while (text[at + 1] === "{") {
			const { id, end } = recordAt(text, at + 1);
			WORD.lastIndex = id + 5;
			const name = id < 0 ? undefined : WORD.exec(text)?.[0];
			if (name !== undefined) found.set(name, found.has(name) || id !== at + 2 ? -1 : at + 1);
			at = end;
		}
		if (at === text.length - 2 && text.endsWith("]}")) return found;
	}
	return new Map();
}

function heldInText(back: ReadBack, s: InkStroke): boolean {
	const at = (back.strokes ??= strokesIn(back.text)).get(JSON.stringify(s.id)) ?? -1;
	if (at < 0) return false;
	let record: Record<string, unknown>;
	try {
		record = JSON.parse(back.text.slice(at, recordAt(back.text, at).end)) as Record<string, unknown>;
	} catch {
		return false;
	}
	delete record.lineAnchor;
	return savedInList(`{"strokes":[${JSON.stringify(record)}]}`, { ...s, points: s.points, lineAnchor: undefined });
}

export function cutReadFor(rec: NoteRecord, host: InlineInkHost): (stroke: InkStroke) => boolean {
	const text = observations.get(rec)?.host === host ? readBackOf(rec) : undefined, id = rec.pageId;
	if (host.watchInlineSave) return stroke => savedWhole.get(stroke) === id || (text !== undefined &&
		rec.strokes.every(s => s === stroke || s.id !== stroke.id) && heldInText(text, stroke));
	const read = cutReads.get(rec);
	if (!read || read.host !== host || read.id !== rec.pageId) return () => false;
	confirmCutMembers(rec, handedSaves.get(rec)?.at(-1)?.page);
	return stroke => read.versions.has(stroke) || (read.seen.has(stroke) &&
		JSON.stringify(read.members.get(stroke)) === JSON.stringify(stroke));
}

export function retireSave(rec: NoteRecord): void {
	cutReads.delete(rec);
	observations.get(rec)?.lifetime.abort();
	observations.delete(rec);
}

export function observeSave(rec: NoteRecord, host: InlineInkHost, page: PageData): void {
	const prior = observations.get(rec);
	if (prior && (prior.host !== host || prior.id !== rec.pageId)) retireSave(rec);
	observeCutMembers(rec, host, page);
	if (!host.watchInlineSave || !rec.pageId || rec.pageId !== page.pageId) return;
	const lifetime = observations.get(rec)?.lifetime ?? new AbortController();
	const read = host.watchInlineSave(page, lifetime.signal);
	observations.set(rec, { host, id: rec.pageId, lifetime, read });
}

export function lastVerifiedText(rec: NoteRecord, host: InlineInkHost): string | undefined {
	const saved = observations.get(rec);
	if (saved && saved.id === rec.pageId && saved.host === host) return saved.read();
	const read = cutReads.get(rec);
	if (!saved && !host.watchInlineSave && read?.host === host && read.id === rec.pageId) return undefined;
	retireSave(rec);
	return undefined;
}

export function forgetHanded(rec: NoteRecord): void {
	retireSave(rec);
	handedSaves.delete(rec);
	savedChanges.delete(rec);
	landedFrom.delete(rec);
	shiftsOf.delete(rec);
}

export function takeLandedChanges(rec: NoteRecord, landed: ((page: PageData) => boolean) | undefined): void {
	const list = handedSaves.get(rec);
	if (!list || !landed) return;
	let last = -1;
	for (let i = list.length - 1; i >= 0 && last < 0; i--) if (landed(list[i]!.page)) last = i;
	if (last < 0) return;
	confirmCutMembers(rec, list[last]!.page);
	const done = list.splice(0, last + 1);
	const later = new Set(list.flatMap((e) => e.ids));
	let saved = savedChanges.get(rec);
	if (!saved) savedChanges.set(rec, (saved = new Set()));
	for (const e of done) for (const id of e.ids) if (!later.has(id)) saved.add(id);
	let versions = landedFrom.get(rec);
	if (!versions) landedFrom.set(rec, (versions = new Map<string, InkStroke[]>()));
	for (const e of done) {
		for (const [id, was] of e.before) {
			const list = versions.get(id);
			if (list) list.push(was);
			else versions.set(id, [was]);
		}
	}
}

export function changeSaved(rec: NoteRecord, id: string): boolean {
	return rec.localStrokeIds.has(id) && (savedChanges.get(rec)?.has(id) ?? false) && !(changedFrom.get(rec)?.has(id) ?? false);
}

function changesOf(rec: NoteRecord): Map<string, InkStroke | null> {
	let map = changedFrom.get(rec);
	if (!map) {
		map = new Map();
		changedFrom.set(rec, map);
	}
	return map;
}

function changing(rec: NoteRecord, stroke: InkStroke): void {
	const map = changesOf(rec);
	if (map.has(stroke.id)) return;
	const was = { ...stroke, points: stroke.points.map((p) => ({ ...p })), bbox: { ...stroke.bbox } };
	const read = cutReads.get(rec);
	if (read && cutSource(rec, stroke.id)) {
		confirmCutMembers(rec, handedSaves.get(rec)?.at(-1)?.page);
		if (read.seen.has(stroke) && JSON.stringify(read.members.get(stroke)) === JSON.stringify(stroke)) read.versions.add(was);
	}
	map.set(stroke.id, was);
}

function arrived(rec: NoteRecord, id: string): void {
	const map = changesOf(rec);
	if (!map.has(id)) map.set(id, null);
}

interface Shift {
	readonly arrays: readonly InkPoint[][];
	readonly k: number;
	dx: number;
	dy: number;
	set: Set<InkPoint[]> | null;
}

const shiftsOf = new WeakMap<NoteRecord, Shift[]>();

export function keptShifts(rec: NoteRecord): number {
	return shiftsOf.get(rec)?.length ?? 0;
}

function shifted(e: Shift, points: InkPoint[]): boolean {
	if (e.arrays.length <= 16) return e.arrays.includes(points);
	return (e.set ??= new Set(e.arrays)).has(points);
}

function sameArrays(a: readonly InkPoint[][], b: readonly InkPoint[][]): boolean {
	if (a.length !== b.length) return false;
	for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
	return true;
}

class MovedVersion implements InkStroke {
	id: string;
	tool: InkStroke["tool"];
	color: string;
	width: number;
	bbox: InkStroke["bbox"];
	createdAt: number;
	widthMode: InkStroke["widthMode"];
	pressureProfile: InkStroke["pressureProfile"];
	pressureSensitivity: InkStroke["pressureSensitivity"];
	gen: InkStroke["gen"];
	device: InkStroke["device"];
	page: InkStroke["page"];
	lineAnchor: InkStroke["lineAnchor"];
	#from: InkPoint[] | null;
	#shifts: readonly Shift[] | null;
	readonly #at: number;
	#points: InkPoint[] | null = null;

	constructor(s: InkStroke, shifts: readonly Shift[], at: number) {
		this.id = s.id;
		this.tool = s.tool;
		this.color = s.color;
		this.width = s.width;
		this.bbox = s.bbox;
		this.createdAt = s.createdAt;
		this.widthMode = s.widthMode;
		this.pressureProfile = s.pressureProfile;
		this.pressureSensitivity = s.pressureSensitivity;
		this.gen = s.gen;
		this.device = s.device;
		this.page = s.page;
		this.lineAnchor = s.lineAnchor;
		this.#from = s.points;
		this.#shifts = shifts;
		this.#at = at;
	}

	get points(): InkPoint[] {
		if (this.#points) return this.#points;
		const from = this.#from!;
		const shifts = this.#shifts!;
		let k = 1, ox = 0, oy = 0;
		for (let i = this.#at; i < shifts.length; i++) {
			const e = shifts[i]!;
			if (!shifted(e, from)) continue;
			k *= e.k;
			ox = ox * e.k + e.dx;
			oy = oy * e.k + e.dy;
		}
		const points = k === 1
			? from.map((p) => ({ ...p, x: p.x - ox, y: p.y - oy }))
			: from.map((p) => ({ ...p, x: (p.x - ox) / k, y: (p.y - oy) / k }));
		this.#points = points;
		this.#from = null;
		this.#shifts = null;
		return points;
	}

	set points(points: InkPoint[]) {
		this.#points = points;
		this.#from = null;
		this.#shifts = null;
	}
}

export function scaleKept(rec: NoteRecord, strokes: readonly InkStroke[], k: number): void {
	for (const stroke of strokes) scaleStroke(stroke, k);
	const shifts = shiftsOf.get(rec);
	if (shifts && strokes.length > 0) shifts.push({ arrays: strokes.map((s) => s.points), k, dx: 0, dy: 0, set: null });
}

function noteCuts(rec: NoteRecord, groups: ReadonlyArray<{ readonly pieces: readonly InkStroke[]; readonly parent?: string; readonly fresh?: boolean }>): void {
	let handed: Set<string> | undefined;
	for (const g of groups) {
		if (g.parent === undefined || (g.pieces.length === 1 && g.pieces[0]!.id === g.parent)) continue;
		let map = cutFrom.get(rec);
		const parent = g.parent, was = changedFrom.get(rec)?.get(parent);
		const text = was && (map?.has(parent) || savedChanges.get(rec)?.has(parent) || (handed ??= handedIds(rec)).has(parent) ||
			!rec.basePage?.strokes.some((s) => s.id === parent)) ? readBackOf(rec) : undefined;
		if (was && text && rec.pageId && heldInText(text, was)) savedWhole.set(was, rec.pageId);
		if (!map) {
			map = new Map();
			cutFrom.set(rec, map);
		}
		const source = (g.fresh ? map.get(g.parent) : undefined) ?? g.parent;
		if (g.fresh) map.delete(g.parent);
		for (const piece of g.pieces) map.set(piece.id, source);
	}
}

	function commit(this: InlineInkStore, path: string, stroke: InkStroke): void {
		this.commitGesture(path, [stroke]);
	}

	function commitGesture(this: InlineInkStore, path: string, strokes: readonly InkStroke[]): void {
		if (strokes.length === 0) return;
		const rec = this.record(path);
		if (this.isDuplicateLocked(path)) return;
		for (const stroke of strokes) {
			const at = rec.strokes.findIndex((saved) => saved.id === stroke.id);
			if (at < 0) {
				arrived(rec, stroke.id);
				rec.strokes.push(stroke);
			} else {
				changing(rec, rec.strokes[at]!);
				rec.strokes[at] = stroke;
			}
			rec.localStrokeIds.add(stroke.id);
		}
		surfaceExtents.drewInk(path, strokes);
		bumpInkRevision();
		bumpInkListRevision();
		rec.mutationGeneration++;
		this.persist(path, rec);
		notifyInkChanged(path);
	}

	function applyAdd(this: InlineInkStore,
		path: string,
		strokes: readonly InkStroke[],
		indices?: readonly number[],
		neighbours?: { next?: readonly (string | null)[]; prev?: readonly (string | null)[] }
	): void {
		const rec = this.record(path);
		if (rec.duplicateLocked) return;
		this.insert(rec, strokes, indices, neighbours);
		this.persist(path, rec);
	}

	function applyAddLive(this: InlineInkStore, path: string, strokes: readonly InkStroke[], indices?: readonly number[], rollback = false): void {
		if (rollback || !this.byPath.get(path)?.duplicateLocked) this.insert(this.record(path), strokes, indices);
	}

	function reinsertLive(this: InlineInkStore,
		path: string,
		groups: ReadonlyArray<{ readonly index: number; readonly pieces: readonly InkStroke[]; readonly parent?: string; readonly fresh?: boolean }>
	): void {
		if (this.byPath.get(path)?.duplicateLocked) return;
		const sorted = [...groups].sort((a, b) => a.index - b.index);
		const strokes: InkStroke[] = [];
		const at: number[] = [];
		let placed = 0;
		sorted.forEach((group, taken) => {
			group.pieces.forEach((piece, i) => {
				strokes.push(piece);
				at.push(group.index - taken + placed + i);
			});
			placed += group.pieces.length;
		});
		if (strokes.length > 0) {
			const rec = this.record(path);
			this.insert(rec, strokes, at);
			noteCuts(rec, groups);
			for (const g of groups) if (g.parent !== undefined) surfaceExtents.cutInk(path, g.parent, g.pieces);
		}
		const list = this.attachments(path);
		if (list.length === 0) return;
		const family = new Map<string, string[]>();
		for (const g of groups) {
			if (g.parent === undefined || (g.pieces.length === 1 && g.pieces[0]!.id === g.parent)) continue;
			const ids = g.pieces.map((p) => p.id);
			family.set(g.parent, g.fresh ? ids : [g.parent, ...ids]);
		}
		if (family.size === 0) return;
		const next = replaceMembers(list, family);
		if (next.some((a, i) => a !== list[i])) this.setAttachments(path, next, false, true);
	}

	function insert(this: InlineInkStore,
		rec: NoteRecord,
		strokes: readonly InkStroke[],
		indices?: readonly number[],
		neighbours?: { next?: readonly (string | null)[]; prev?: readonly (string | null)[] }
	): void {
		const incoming = new Set<string>();
		for (const s of strokes) incoming.add(s.id);
		const present = new Set<string>();
		for (const s of rec.strokes) if (incoming.has(s.id)) present.add(s.id);
		const insertions: Array<{
			stroke: InkStroke;
			at: number | undefined;
			next: string | null | undefined;
			prev: string | null | undefined;
		}> = [];
		strokes.forEach((stroke, i) => {
			if (present.has(stroke.id)) return;
			present.add(stroke.id);
			insertions.push({ stroke, at: indices?.[i], next: neighbours?.next?.[i], prev: neighbours?.prev?.[i] });
		});
		if (insertions.length > 1 && indices?.length === strokes.length &&
			strokes.every((_, i) => Number.isInteger(indices[i]) && indices[i]! >= 0)) {
			insertions.sort((a, b) => a.at! - b.at!);
		}
		insertions.forEach(({ stroke, at, next, prev }) => {
			arrived(rec, stroke.id);
			rec.localStrokeIds.add(stroke.id);
			const before = next ? rec.strokes.findIndex((s) => s.id === next) : -1;
			const after = before < 0 && prev ? rec.strokes.findIndex((s) => s.id === prev) : -1;
			if (before >= 0) {
				rec.strokes.splice(before, 0, stroke);
			} else if (after >= 0) {
				rec.strokes.splice(after + 1, 0, stroke);
			} else if (at !== undefined && at >= 0 && at <= rec.strokes.length) {
				rec.strokes.splice(at, 0, stroke);
			} else {
				rec.strokes.push(stroke);
			}
		});
		if (insertions.length > 0) {
			bumpInkRevision();
			bumpInkListRevision();
			rec.mutationGeneration++;
		}
	}

	function applyRemove(this: InlineInkStore,
		path: string,
		ids: readonly string[]
	): Array<{ stroke: InkStroke; index: number }> {
		if (this.byPath.get(path)?.duplicateLocked) return [];
		const removed = this.take(path, ids);
		if (removed.length > 0) {
			this.persist(path, this.record(path));
			notifyInkChanged(path);
		}
		return removed;
	}

	function takeLive(this: InlineInkStore,
		path: string,
		ids: readonly string[]
	, rollback = false): Array<{ stroke: InkStroke; index: number }> {
		return !rollback && this.byPath.get(path)?.duplicateLocked ? [] : this.take(path, ids);
	}

	function standsAt(this: InlineInkStore, path: string, ids: readonly string[], from: ReadonlyArray<{ x: number; y: number }>): boolean {
		const rec = this.byPath.get(path);
		if (!rec || from.length !== ids.length) return false;
		const byId = new Map(rec.strokes.map((s) => [s.id, s] as const));
		return ids.every((id, i) => {
			const p = byId.get(id)?.points[0];
			const want = from[i]!;
			return p !== undefined && nearSaved(p.x, want.x) && nearSaved(p.y, want.y);
		});
	}

	function holdsAll(this: InlineInkStore, path: string, ids: readonly string[]): boolean {
		const rec = this.byPath.get(path);
		if (!rec) return ids.length === 0;
		const held = new Set(rec.strokes.map((s) => s.id));
		return ids.every((id) => held.has(id));
	}

	function recordIds(this: InlineInkStore, path: string): string[] {
		return this.byPath.get(path)?.strokes.map((s) => s.id) ?? [];
	}

	function take(this: InlineInkStore,
		path: string,
		ids: readonly string[]
	): Array<{ stroke: InkStroke; index: number }> {
		const rec = this.record(path);
		if (rec.pageId && ids.length > 0) this.host?.inkTaken?.(rec.pageId);
		const wanted = new Set(ids);
		const removed: Array<{ stroke: InkStroke; index: number }> = [];
		for (let i = rec.strokes.length - 1; i >= 0; i--) {
			const s = rec.strokes[i]!;
			if (!wanted.has(s.id)) continue;
			removed.push({ stroke: s, index: i });
			changing(rec, s);
			rec.localStrokeIds.add(s.id);
			rec.strokes.splice(i, 1);
		}
		if (removed.length > 0) {
			bumpInkRevision();
			bumpInkListRevision();
			rec.mutationGeneration++;
		}
		removed.reverse();
		return removed;
	}

	function moveStrokes(this: InlineInkStore, path: string, ids: readonly string[], dx: number, dy: number, rollback = false): boolean {
		if (dx === 0 && dy === 0) return false;
		const rec = this.record(path);
		if (!rollback && rec.duplicateLocked) return false;
		const wanted = new Set(ids);
		let moved = 0;
		let changes: Map<string, InkStroke | null> | null = null;
		let shifts = shiftsOf.get(rec);
		let kept = false;
		const arrays: InkPoint[][] = [];
		for (const s of rec.strokes) {
			if (wanted.has(s.id)) {
				changes ??= changesOf(rec);
				if (!changes.has(s.id)) {
					if (!shifts) shiftsOf.set(rec, (shifts = []));
					changes.set(s.id, new MovedVersion(s, shifts, shifts.length));
					kept = true;
				}
				translateStroke(s, dx, dy);
				arrays.push(s.points);
				rec.localStrokeIds.add(s.id);
				moved++;
			}
		}
		if (shifts && arrays.length > 0) {
			const last = shifts[shifts.length - 1];
			if (!kept && last && sameArrays(last.arrays, arrays)) {
				last.dx += dx;
				last.dy += dy;
			} else {
				shifts.push({ arrays, k: 1, dx, dy, set: null });
			}
		}
		if (moved > 0) rec.mutationGeneration++;
		return moved > 0;
	}

	function rewriteStrokes(this: InlineInkStore, path: string, edits: ReadonlyArray<{ readonly id: string; readonly shape: StrokeShape }>): void {
		if (edits.length === 0) return;
		const rec = this.record(path);
		if (rec.duplicateLocked) return;
		const byId = new Map(edits.map((e) => [e.id, e.shape]));
		let members: ReadonlyMap<string, string> | null = null;
		let changed = 0;
		for (const s of rec.strokes) {
			const shape = byId.get(s.id);
			if (!shape) continue;
			changing(rec, s);
			s.points = shape.points.map((p) => ({ ...p }));
			s.width = shape.width;
			s.bbox = { ...shape.bbox };
			if (shape.lineAnchor) s.lineAnchor = s.lineAnchor ? { ...s.lineAnchor, y: shape.lineAnchor.y } : { ...shape.lineAnchor };
			else if (s.lineAnchor && (members ??= attachmentMembership(this.attachments(path))).has(s.id)) s.lineAnchor = { ...s.lineAnchor, y: shape.bbox.y };
			else delete s.lineAnchor;
			bumpStrokeRev(s);
			rec.localStrokeIds.add(s.id);
			changed++;
		}
		if (changed > 0) rec.mutationGeneration++;
	}

	function recolourEdits(this: InlineInkStore, path: string, ids: readonly string[], tool: InkTool, color: string): RecolourEdits {
		const rec = this.record(path);
		return editsFor(rec.strokes, ids, tool, color, (id) => rec.basePage?.unknownByObject?.[id]?.tool !== undefined);
	}

	function recolourStrokes(this: InlineInkStore, path: string, ids: readonly string[], colors: readonly string[]): void {
		if (ids.length === 0) return;
		const rec = this.record(path);
		if (rec.duplicateLocked) return;
		const byId = new Map(ids.map((id, i) => [id, colors[i]!] as const));
		let changed = 0;
		for (const s of rec.strokes) {
			const color = byId.get(s.id);
			if (color === undefined || s.color === color) continue;
			changing(rec, s);
			s.color = color;
			bumpStrokeRev(s);
			rec.localStrokeIds.add(s.id);
			changed++;
		}
		if (changed > 0) rec.mutationGeneration++;
	}

export function installInlineInkStoreCommit(proto: InlineInkStore): void {
	installMethods(proto, {
		commit,
		commitGesture,
		applyAdd,
		applyAddLive,
		reinsertLive,
		insert,
		applyRemove,
		takeLive,
		standsAt,
		holdsAll,
		recordIds,
		take,
		moveStrokes,
		rewriteStrokes,
		recolourEdits,
		recolourStrokes,
	});
}
