import { ChangeSet, Text, type ChangeDesc } from "@codemirror/state";
import type { ViewUpdate } from "@codemirror/view";
import { settleLineAnchors, type InkStroke, type LineAnchor } from "../ink/Stroke";
import type { PageData } from "../model/PageData";
import { beginContentStamp } from "../persistence/PageStore";
import { isRide, pinsOf, tie as imageTie } from "../images/NoteImageFollow";
import { flatText, isOpaqueAttachment, LINK_OR_EMBED, pictureLinkFile, readAttachment, resolveTarget, type AttachmentData, type FlatText } from "./InkAttachments";
import type { InlineInkStore, NoteRecord } from "./InlineInkStore";
import { pathNow } from "./InlineInkStorePersist";
import { aboveOf, lineKey, newAboveRun } from "./LineAnchor";

export const TYPED_REST_MS = 2000;
export const RUNS_MAX = 2000, NOTES_MAX = 200, CHARS_MAX = 300_000;
const SAME_TOP = 0.002, SAME_Y = 0.02, SAME_WIDTH = 1;
const SIGN = /[^\p{L}\p{N}\s.,:;!?'"()]/u;
const PUT_MAX = 1000;
const KEY = "handwriting-moved-lines";

export interface MovedLineStore { load(key: string): unknown; save(key: string, value: unknown): void }
let device: MovedLineStore | null = null;

type Kept = [id: string, file: string, text: string, runs: number[]];
let kept: Map<string, Kept> | null = null;

export function setMovedLineStore(store: MovedLineStore | null): void {
	device = store;
	kept = null;
	due.clear();
	away = false;
}

let shownTexts: (path: string) => readonly Text[] = () => [], composing: (path: string) => boolean = () => false, unfolded: (path: string, at: number) => boolean = () => false;
let growing: (path: string, doc: Text, lines: readonly number[]) => boolean = () => false;
export function setShownTexts(of: (path: string) => readonly Text[], busy: (path: string) => boolean = () => false, open: (path: string, at: number) => boolean = () => false,
	grows: typeof growing = () => false): void {
	shownTexts = of;
	composing = busy;
	unfolded = open;
	growing = grows;
}

const isKept = (v: unknown): v is Kept =>
	Array.isArray(v) && v.length === 4 && typeof v[0] === "string" && typeof v[1] === "string" && typeof v[2] === "string" &&
	Array.isArray(v[3]) && v[3].length % 3 === 0 && v[3].every((n) => typeof n === "number" && Number.isFinite(n));

function records(): Map<string, Kept> | null {
	if (kept) return kept;
	let read: unknown = null;
	try {
		read = device?.load(KEY);
	} catch (err) {
		console.error("[handwriting] reading this device's moved lines failed", err);
		return null;
	}
	return (kept = new Map((Array.isArray(read) ? read : []).filter(isKept).map((k) => [k[0], k])));
}

function writeRecords(byNote: Map<string, Kept>): void {
	const sizes = [...byNote.values()].map((k) => JSON.stringify(k).length + 1);
	let chars = sizes.reduce((a, b) => a + b, 0), over = 0;
	for (const id of [...byNote.keys()]) {
		if (byNote.size <= NOTES_MAX && chars <= CHARS_MAX) break;
		byNote.delete(id);
		chars -= sizes[over++]!;
	}
	try {
		device?.save(KEY, byNote.size > 0 ? [...byNote.values()] : null);
	} catch {
		/* empty */
	}
}

function drop(id: string): void {
	const byNote = records();
	if (byNote?.delete(id)) writeRecords(byNote);
}

function keep(k: Kept): void {
	const byNote = records(), was = byNote?.get(k[0]);
	if (!byNote || (was && JSON.stringify(was) === JSON.stringify(k))) return;
	byNote.delete(k[0]);
	byNote.set(k[0], k);
	writeRecords(byNote);
}

interface Named { line: number; top: number; key: number; above: number | undefined }
interface Tie extends LineAnchor { at: Named }

interface FileSide { stamp: string; mark: string; ids: readonly string[]; ties: Map<string, Tie>; groups: readonly AttachmentData[]; sound: boolean; base: Text | null }

interface Track {
	store: InlineInkStore; rec: NoteRecord; path: string; side: FileSide | null; wrote: { stamp: string; json: string } | null; doc: Text | null; edits: number; timer: number;
	put: ChangeDesc[]; made: { side: FileSide; doc: Text; tops: readonly (number | undefined)[] } | null; waits: boolean; zoomed: boolean; gone: { at: number; edits: number } | null;
}
const tracks = new WeakMap<NoteRecord, Track>();
const due = new Set<Track>();
const handed = new WeakMap<PageData, { track: Track; edits: number; last: ChangeDesc | undefined }>();
let away = false;

function trackOf(store: InlineInkStore, path: string, rec: NoteRecord): Track {
	let t = tracks.get(rec);
	if (!t) tracks.set(rec, (t = { store, rec, path, side: null, wrote: null, doc: null, edits: 0, timer: 0, put: [], made: null, waits: false, zoomed: false, gone: null }));
	return t;
}

type Strokes = readonly { id: string; lineAnchor?: LineAnchor }[];

function sideOf(stamp: string, strokes: Strokes, groups: readonly AttachmentData[] = []): FileSide {
	const ties = new Map<string, Tie>(), lines = beginContentStamp();
	for (const { id, lineAnchor: a } of strokes) {
		lines.push(a ? `${id} ${a.line} ${Math.round(a.top * 1000)} ${Math.round(a.y * 100)} ${a.key} ${a.above}\n` : `${id}\n`);
		if (a) ties.set(id, { ...a, at: { line: a.line, top: a.top, key: a.key, above: a.above } });
	}
	return { stamp, mark: `${stamp}|${lines.end()}`, ids: strokes.map((s) => s.id), ties, groups, sound: false, base: null };
}

function textMark(doc: Text): string {
	const stamp = beginContentStamp();
	for (const part of doc.iter()) stamp.push(part);
	return stamp.end();
}

function hashesOf(doc: Text): { key(n: number): number; above(n: number): number } {
	const run = newAboveRun(), lines = doc.iterLines(), keys = [0];
	const key = (n: number): number => {
		while (keys.length <= n) keys.push(lineKey(lines.next().value));
		return keys[n]!;
	};
	return { key, above: (n) => aboveOf(run, n, key) };
}

function keepSound(side: FileSide): void {
	const base = side.base;
	if (side.sound || !base) return;
	const now = hashesOf(base);
	for (const [id, { at }] of side.ties)
		if (!(at.line >= 1 && at.line <= base.lines && now.key(at.line) === at.key && (at.above === undefined || now.above(at.line) === at.above))) side.ties.delete(id);
	side.sound = true;
	side.base = null;
}

function withoutPoints(json: string): string {
	const points = '"pts":[', parts: string[] = [];
	let from = 0;
	for (let at = json.indexOf(points); at >= 0; at = json.indexOf(points, from)) {
		const end = json.indexOf("]", at);
		if (end < 0) break;
		parts.push(json.slice(from, at + points.length));
		from = end;
	}
	return parts.join("") + json.slice(from);
}

function readWrote(t: Track): void {
	if (!t.wrote) return;
	const { stamp, json } = t.wrote, before = t.side;
	t.wrote = null;
	const page = JSON.parse(withoutPoints(json)) as { strokes: Strokes; attachments?: Record<string, unknown>[] };
	const side = sideOf(stamp, page.strokes, (page.attachments ?? []).flatMap((raw) => readAttachment(raw, (id): id is string => typeof id === "string") ?? []));
	if (before) keepSound(before);
	const knew = new Set(before?.ids);
	for (const sid of side.ties.keys()) if (knew.has(sid) && !before!.ties.has(sid)) side.ties.delete(sid);
	side.sound = true;
	t.side = side;
}

const sameColumn = (a: Pick<LineAnchor, "width" | "fontPx">, b: Pick<LineAnchor, "width" | "fontPx">): boolean => Math.abs((a.width * b.fontPx) / a.fontPx - b.width) <= SAME_WIDTH;

function onWords(path: string, list: readonly AttachmentData[], doc: Text): Map<string, boolean> {
	const stand = new Map<string, boolean>(), pins = pinsOf(list), text = list.length > 0 ? doc.toString() : "";
	let flat: FlatText | null = null;
	for (const a of list) {
		const picture = imageTie(a), ride = picture && isRide(picture) ? picture : undefined, by = isOpaqueAttachment(a) ? ride && pins.get(ride.target.image) : a;
		const at = by ? resolveTarget(by.target, text, () => (flat ??= flatText(text))) : null, there = !!at && unfolded(path, at.from);
		for (const sid of isOpaqueAttachment(a) ? (ride?.strokeIds ?? []) : a.strokeIds) stand.set(sid, there);
	}
	return stand;
}

function linesPutIn(t: Track, doc: Text, last: number): number[] {
	const lines: number[] = [];
	if (t.put.length > 0) t.put.reduce((all, one) => all.composeDesc(one)).iterChangedRanges((_fromA, _toA, from, to) => {
		for (let n = doc.lineAt(from).number; n <= last && n <= doc.lines && doc.line(n).to <= to; n++) if (doc.line(n).from >= from && doc.line(n).length > 0) lines.push(n);
	});
	return lines;
}

function takenOut({ gone, edits }: Track, start: Text, now: Text, changes: ChangeDesc): Track["gone"] {
	const rows = (doc: Text, from: number, to: number): Text => doc.slice(doc.lineAt(from).from, doc.lineAt(to).to);
	let out = gone && { at: changes.mapPos(gone.at), edits: gone.edits };
	changes.iterChangedRanges((from, to, fromNow, toNow) => {
		const was = rows(start, from, to);
		if (!growing("", was, [])) return;
		const text = was.toString(), first = start.lineAt(from).from, signs = text.replace(LINK_OR_EMBED, (e) => "a".repeat(e.length)).slice(from - first, to - first);
		const stays = ({ 0: e, index }: RegExpMatchArray): boolean => {
			const at = first + index!;
			if (!e.startsWith("!") || at >= to || at + e.length <= from) return true;
			if (at > from || pictureLinkFile(e) !== null) return false;
			const there = changes.mapPos(at, 1);
			return there + 2 <= toNow && /^!\[(?:\[[^\][]+\]\]|[^\][]*\]\([^()\s]+\))/.test(now.sliceString(there, now.lineAt(there).to));
		};
		if (growing("", rows(now, fromNow, toNow), []) && !SIGN.test(signs) && [...text.matchAll(LINK_OR_EMBED)].every(stays)) return;
		out = { at: out ? Math.min(out.at, fromNow) : fromNow, edits };
	});
	return out;
}

function make(t: Track): void {
	readWrote(t);
	const { store, rec, side, doc } = t, id = rec.pageId;
	if (id === null || !side || !doc) return;
	const waited = t.waits;
	t.waits = t.zoomed;
	if (t.zoomed) return;
	const tops = rec.strokes.map((s) => s.lineAnchor?.top), was = t.made;
	if (was?.side === side && was.doc === doc && was.tops.length === tops.length && tops.every((top, i) => top === was.tops[i])) return;
	t.made = null;
	if (store.host?.sidecarStamp?.(id) !== side.stamp) return drop(id);
	if (!side.sound) side.base ??= doc;
	keepSound(side);
	if (side.ties.size === 0) return drop(id);
	const path = pathNow(store, t.path, rec) ?? t.path, last = rec.strokes.reduce((low, s) => Math.max(low, s.lineAnchor?.line ?? 0), 0), lines = linesPutIn(t, doc, last);
	if (t.gone && doc.lineAt(t.gone.at).number <= last) return drop(id);
	if ((waited && shownTexts(path).length === 0) || growing(path, doc, lines)) {
		t.waits = true;
		return drop(id);
	}
	t.made = { side, doc, tops };
	const now = hashesOf(doc), words = onWords(path, side.groups, doc), held = new Map(rec.strokes.map((s) => [s.id, s]));
	const runs: number[] = [];
	let moved = false, column: Tie | null = null;
	const fits = (l: Named | LineAnchor): boolean => l.line >= 1 && l.line <= doc.lines && now.key(l.line) === l.key && (l.above === undefined || l.above === now.above(l.line));
	const add = (stays: boolean, lines: number, px: number): void => {
		const r = runs.length - 3;
		if (r >= 0 && runs[r]! < 0 === stays && runs[r + 1] === lines && Math.abs(runs[r + 2]! - px) <= SAME_TOP) runs[r]! += stays ? -1 : 1;
		else runs.push(stays ? -1 : 1, lines, px);
	};
	for (const sid of side.ids) {
		const s = held.get(sid), a = s?.lineAnchor, tie = words.has(sid) ? undefined : side.ties.get(sid), free = tie && sameColumn(tie, (column ??= tie)) ? tie : undefined;
		if (free && a && sameColumn(a, free) && Math.abs(a.y - free.y) <= SAME_Y && fits(a)) {
			const px = Math.round((a.top - free.top) * 1000) / 1000;
			if (a.line !== free.line || Math.abs(px) > SAME_TOP || a.key !== free.key || (free.above !== undefined && now.above(a.line) !== free.above)) moved = true;
			add(false, a.line - free.line, px);
		} else if (!s || words.get(sid) || (free && free.above !== undefined && fits(free))) {
			add(true, 0, 0);
		} else return drop(id);
	}
	if (!moved || runs.length > RUNS_MAX * 3) return drop(id);
	keep([id, side.mark, textMark(doc), runs]);
}

function settled(t: Track): void {
	if (due.delete(t)) window.clearTimeout(t.timer);
}

export function keepMovedLines(only?: Track): void {
	if (only === undefined) away = true;
	const now = [...due].filter((t) => only === undefined || t === only);
	if (now.length === 0) return;
	try {
		settleLineAnchors();
	} catch (err) {
		console.error("[handwriting] settling the lines after typing failed", err);
	}
	for (const t of now) {
		settled(t);
		try {
			make(t);
		} catch (err) {
			console.error("[handwriting] keeping the lines after typing failed", err);
		}
	}
}

function restFor(t: Track, ms: number): void {
	window.clearTimeout(t.timer);
	due.add(t);
	t.timer = window.setTimeout(() => {
		const path = pathNow(t.store, t.path, t.rec) ?? t.path;
		if (t.store.host?.panesQuiet?.(path) === false || composing(path)) restFor(t, TYPED_REST_MS);
		else keepMovedLines(t);
	}, ms);
}

export function noteUpdated(store: InlineInkStore, path: string, u: ViewUpdate, opened: boolean, zoomed = false): void {
	if (u.docChanged) noteTextChanged(store, path, u.startState.doc, u.state.doc, opened, u.changes.desc);
	else noteHeightsRead(store, path, u.heightChanged);
	const rec = store.byPath.get(path), t = rec && tracks.get(rec);
	if (t) t.zoomed = zoomed;
}

export function noteHeightsRead(store: InlineInkStore, path: string, read = true): void {
	const rec = store.byPath.get(path), t = rec && tracks.get(rec);
	if (!t || t.put.length === 0 || !(read || t.waits)) return;
	if (read) {
		t.edits++;
		away = false;
	}
	if ((t.side || t.wrote) && !due.has(t)) restFor(t, TYPED_REST_MS);
}

export function noteTextChanged(store: InlineInkStore, path: string, start: Text, now: Text, opened: boolean, changes: ChangeDesc = ChangeSet.of({ from: 0, to: start.length, insert: now }, start.length).desc): void {
	const rec = store.byPath.get(path);
	if (!rec) return;
	const t = trackOf(store, path, rec), last = t.doc;
	if (last !== null && (now === last || (!opened && start.length !== last.length && shownTexts(path).includes(last)) || now.eq(last))) return;
	if (opened || (last !== null && start !== last && !start.eq(last))) {
		if (!opened && last !== null && shownTexts(path).includes(last)) return;
		if (last !== null) t.side?.ties.clear();
		t.doc = now;
		t.put = [];
		t.gone = null;
		return;
	}
	if (t.side && !t.side.sound) t.side.base ??= start;
	if (t.put.at(-1)?.newLength !== start.length) t.put = [];
	else if (t.put.length === PUT_MAX) t.put = [t.put.reduce((all, one) => all.composeDesc(one))];
	t.put.push(changes);
	t.doc = now;
	t.edits++;
	try {
		t.gone = takenOut(t, start, now, changes);
	} catch (err) {
		console.error("[handwriting] asking what was taken out above the ink failed", err);
		t.gone = { at: 0, edits: t.edits };
	}
	away = false;
	if (t.side || t.wrote) restFor(t, TYPED_REST_MS);
}

export function noteLeft(store: InlineInkStore, path: string | null): void {
	const rec = path === null ? undefined : store.byPath.get(path), t = rec && tracks.get(rec);
	if (t && due.has(t)) restFor(t, 0);
}

export const linesWait = (id: string): boolean => records()?.has(id) ?? false;

export async function textForLines(store: InlineInkStore, rec: NoteRecord): Promise<Text | null> {
	const path = pathNow(store, "", rec);
	if (path === null) return null;
	try {
		const text = await store.host?.noteText?.(path);
		return typeof text === "string" ? Text.of(text.split(/\r\n?|\n/)) : null;
	} catch {
		return null;
	}
}

export function linesRead(store: InlineInkStore, path: string, rec: NoteRecord, id: string, page: PageData, text: Text | null): void {
	try {
		read(store, path, rec, id, page, text);
	} catch (err) {
		console.error("[handwriting] reading the lines kept on this device failed", err);
	}
}

function read(store: InlineInkStore, path: string, rec: NoteRecord, id: string, page: PageData, text: Text | null): void {
	const stamp = store.host?.sidecarStamp?.(id), t = trackOf(store, path, rec);
	t.side = stamp === undefined ? null : sideOf(stamp, page.strokes, page.attachments);
	t.wrote = null;
	t.doc = null;
	t.gone = null;
	const k = records()?.get(id);
	if (!k || !t.side) return;
	if (k[1] !== t.side.mark) return drop(id);
	const now = shownTexts(path)[0] ?? text;
	if (now && k[2] === textMark(now)) takeLines(page.strokes, k[3], now, t.side.ties);
}

function takeLines(strokes: readonly InkStroke[], runs: readonly number[], text: Text, ties: ReadonlyMap<string, Tie>): void {
	const now = hashesOf(text), to: [LineAnchor, Pick<LineAnchor, "line" | "top" | "key"> & { above: number }, Tie][] = [];
	let n = 0;
	for (let r = 0; r < runs.length; r += 3) {
		const end = n + Math.abs(runs[r]!);
		for (; n < end; n++) {
			const s = strokes[n];
			if (!s) return;
			if (runs[r]! < 0) continue;
			const a = s.lineAnchor, tie = ties.get(s.id), line = a ? a.line + runs[r + 1]! : 0;
			if (!a || !tie || !Number.isInteger(line) || line < 1 || line > text.lines) return;
			to.push([a, { line, top: a.top + runs[r + 2]!, key: now.key(line), above: now.above(line) }, tie]);
		}
	}
	if (n !== strokes.length) return;
	for (const [a, said, tie] of to) {
		Object.assign(a, said);
		tie.at = { line: said.line, top: said.top, key: said.key, above: said.above };
	}
}

export function linesAsFiled(rec: NoteRecord, page: PageData): PageData {
	const ties = tracks.get(rec)?.side?.ties, stands = (a: LineAnchor): string => `${Math.round(a.y * 100)} ${a.width} ${Math.round(a.fontPx * 1000)}`;
	if (!ties) return page;
	return { ...page, strokes: page.strokes.map((s) => {
		const a = s.lineAnchor, tie = ties.get(s.id);
		if (!a || !tie || stands(a) !== stands(tie)) return s;
		const { at: _at, ...lineAnchor } = tie;
		return { ...s, lineAnchor };
	}) };
}

export function linesHanded(store: InlineInkStore, rec: NoteRecord, page: PageData): void {
	const track = trackOf(store, pathNow(store, "", rec) ?? "", rec);
	handed.set(page, { track, edits: track.edits, last: track.put.at(-1) });
}

export function linesLanded(id: string, page: PageData, json: string): void {
	const h = handed.get(page);
	if (!h) return;
	const t = h.track, store = t.store, stamp = store.host?.sidecarStamp?.(id);
	if (t.rec.pageId !== id || tracks.get(t.rec) !== t) return;
	if (stamp === undefined) {
		t.side = t.wrote = null;
		return drop(id);
	}
	const filed = h.last ? t.put.lastIndexOf(h.last) : -1;
	if (filed >= 0) t.put = [ChangeSet.empty(h.last!.newLength).desc, ...t.put.slice(filed + 1)];
	if (t.gone && t.gone.edits <= h.edits) t.gone = null;
	if (t.edits === h.edits) {
		settleLineAnchors();
		t.side = sideOf(stamp, page.strokes, page.attachments);
		t.wrote = null;
		settled(t);
		return drop(id);
	}
	t.wrote = { stamp, json };
	if (!due.has(t)) restFor(t, TYPED_REST_MS);
	if (away) keepMovedLines(t);
}

export function linesGone(rec: NoteRecord): void {
	const t = tracks.get(rec);
	if (t) {
		settled(t);
		tracks.delete(rec);
	}
	if (rec.pageId !== null) drop(rec.pageId);
}
