import { holdLineAnchors, KEPT_ANCHORS_MAX, keptBefore, ownAnchor, pieceAnchor, releaseLineAnchors, type InkPoint, type InkStroke, type KeptAnchor, type LineAnchor } from "../ink/Stroke";
import { bumpCopyRev, inkListRevision, inkRevision, strokeRev, markCopy } from "../ink/StrokeRev";
import { AttachFollow, type FollowOffset, type FollowSnapshot } from "./AttachFollow";
import { attachmentMembership, type AttachmentData } from "./InkAttachments";

interface IdPlaces {
	readonly at: Map<string, number>;
	readonly rev: number;
	readonly len: number;
}

const byIdOfList = new WeakMap<readonly InkStroke[], IdPlaces>();
export function strokeById(list: readonly InkStroke[], id: string, counts?: { hits: number; builds: number }): InkStroke | undefined {
	const p = byIdOfList.get(list);
	if (p) {
		const i = p.at.get(id), s = i === undefined ? undefined : list[i];
		if (s && s.id === id) {
			if (counts) counts.hits++;
			return s;
		}
	}
	if (counts) counts.builds++;
	const i = idPlaces(list).at.get(id);
	return i === undefined ? undefined : list[i];
}

function idPlaces(list: readonly InkStroke[]): IdPlaces {
	const at = new Map<string, number>();
	for (let i = 0; i < list.length; i++) at.set(list[i]!.id, i);
	const p = { at, rev: inkListRevision(), len: list.length };
	byIdOfList.set(list, p);
	return p;
}

function freshIdPlaces(list: readonly InkStroke[]): IdPlaces | null {
	let p = byIdOfList.get(list);
	if (!p || p.rev !== inkListRevision() || p.len !== list.length) p = idPlaces(list);
	return p.at.size === list.length ? p : null;
}

export interface LineLayout {
	readonly lines: number;
	lineText(n: number): string;
	lineTop(n: number): number;
	readonly pxPerWorld: number;
	readonly bodyFrom?: number;
	hidden?(n: number): boolean;
	readonly blockLift?: (h: number) => number;
	blocksOver?(n: number): number;
	readonly old?: boolean;
	readonly full?: number;
	readonly untold?: boolean;
	readonly dressing?: boolean;
	readonly row?: number;
	text?(n: number): boolean;
	selected?(from: number, to: number): boolean;
}

export interface PlacedBlockBox {
	readonly top: number;
	readonly height: number;
	readonly pageId?: string;
}

export function blockLiftOf(blocks: readonly PlacedBlockBox[]): (h: number) => number {
	return (h) => {
		let lift = 0;
		for (const b of blocks) {
			if (!(b.top < h)) break;
			lift += Math.min(b.height, h - b.top);
		}
		return lift;
	};
}

export function shownPx(layout: Pick<LineLayout, "blockLift">, h: number): number {
	const lift = layout.blockLift?.(h) ?? 0;
	return lift === 0 ? h : h - lift;
}

function shownWorld(layout: Pick<LineLayout, "pxPerWorld" | "blockLift">, y: number): number {
	const px = layout.pxPerWorld, lift = layout.blockLift?.(y * px) ?? 0;
	return lift === 0 ? y : y - lift / px;
}

const bodyFromOfDoc = new WeakMap<object, number>();

export function bodyFromOf(doc: { readonly lines: number; line(n: number): { text: string } }): number {
	const known = bodyFromOfDoc.get(doc);
	if (known !== undefined) return known;
	let from = 1;
	if (doc.lines > 2 && doc.line(1).text === "---") {
		for (let n = 2; n < doc.lines; n++) {
			if (doc.line(n).text === "---") {
				from = n + 1;
				break;
			}
		}
	}
	bodyFromOfDoc.set(doc, from);
	return from;
}

export type LayoutUpdate = "transaction" | "measure" | "selection" | "signature" | "box";

export function lineUnder(h: number, lines: number, top: (n: number) => number, from = 1): number {
	let lo = from, hi = lines;
	while (lo < hi) {
		const mid = (lo + hi + 1) >> 1;
		if (top(mid) <= h) lo = mid;
		else hi = mid - 1;
	}
	if (lo === from) return lo;
	const t = top(lo);
	if (top(lo - 1) < t) return lo;
	let a = from;
	hi = lo - 1;
	while (a < hi) {
		const mid = (a + hi) >> 1;
		if (top(mid) < t) a = mid + 1;
		else hi = mid;
	}
	return a;
}

export const oldHeights = new WeakSet<object>();

export interface LineView {
	readonly state: { readonly doc: { readonly lines: number; readonly length: number; line(n: number): { from: number; text: string } } };
	lineBlockAt(pos: number): { from?: number; to?: number; top: number; bottom: number; type?: unknown };
	readonly inView?: boolean;
	readonly defaultLineHeight?: number;
}

const TEXT = 0, WIDGET_BEFORE = 1;

function textTopOf(block: { top: number; type?: unknown }): number {
	if (!Array.isArray(block.type)) return block.top;
	const text = (block.type as { top: number; type?: unknown }[]).find((p) => p.type !== WIDGET_BEFORE);
	return text ? text.top : block.top;
}

export function editorLineLayout(view: LineView, pxPerWorld: number, blocks: readonly PlacedBlockBox[] = []): LineLayout {
	const doc = view.state.doc;
	const top = (n: number): number => (n > doc.lines ? view.lineBlockAt(doc.length).bottom : view.lineBlockAt(doc.line(n).from).top);
	const partsAt = (b: ReturnType<LineView["lineBlockAt"]>) => (Array.isArray(b.type) ? b.type : [b]) as { from: number; to: number; type?: unknown }[];
	const hidden = (n: number, at = doc.line(n).from): boolean => partsAt(view.lineBlockAt(at)).some((p) => p.type === TEXT && p.from < at && p.to >= at);
	const layout: LineLayout = { lines: doc.lines, lineText: (n) => doc.line(n).text, lineTop: top, pxPerWorld, bodyFrom: bodyFromOf(doc), hidden, row: view.defaultLineHeight, text: (n) => view.lineBlockAt(doc.line(n).from).type === TEXT, ...(oldHeights.has(view) && !view.inView && { old: true }) };
	if (blocks.length === 0) return layout;
	const blockLift = blockLiftOf(blocks);
	const blocksOver = (n: number): number => blockLift(n > doc.lines ? top(n) : textTopOf(view.lineBlockAt(doc.line(n).from)));
	return { ...layout, lineTop: (n) => shownPx({ blockLift }, top(n)), blockLift, blocksOver };
}

export interface LineSignature {
	readonly width: number;
	readonly fontPx: number;
	readonly charWidth: number;
}

export function underSignature(o: { readonly width: number; readonly fontPx: number }, sig: LineSignature | null): boolean {
	return sig !== null && Math.abs(o.fontPx - sig.fontPx) <= FONT_SLACK && Math.abs(o.width - sig.width) <= Math.ceil(sig.charWidth);
}

export function underRatio(a: { readonly width: number; readonly fontPx: number }, sig: LineSignature | null): boolean {
	if (sig === null) return false;
	if (Math.abs(a.fontPx - sig.fontPx) <= FONT_SLACK) return underSignature(a, sig);
	if (!(a.fontPx > 0) || !(sig.fontPx > 0)) return false;
	const r = sig.fontPx / a.fontPx;
	return Math.abs(a.width * r - sig.width) <= Math.ceil(sig.charWidth) + 0.5 + 0.5 * r;
}

export interface LineRange {
	from: number;
	to: number;
}

const Y_SLACK = 0.5;
const NO_MEMBERS: ReadonlyMap<string, readonly InkStroke[]> = new Map();
const SAME_DY = 1e-3;
const asRead = (h: number, held: number): boolean => Math.abs(h - held) <= held / 100;
const BOX_AGREE_PX = 1 / 64;
const BOX_HELD = -1;
const FONT_SLACK = 1e-3;
export const MAX_LINE_CORRECTION = 100_000;
export const SHIFT_LOG_CAP = 64;
export const LANDED_MS = 3000;
export const GONE_CAP = 4096;

export function lineKey(text: string): number {
	let h = 0x811c9dc5;
	for (let i = 0; i < text.length; i++) {
		h ^= text.charCodeAt(i);
		h = Math.imul(h, 0x01000193);
	}
	return h >>> 0;
}

export const ABOVE_SEED = 0x811c9dc5;
const ABOVE_BASE = 0x9e3779b1;

export function aboveMix(h: number, key: number): number {
	return (Math.imul(h, ABOVE_BASE) + key) >>> 0;
}

let abovePows = new Uint32Array([1]);
function abovePow(d: number): number {
	if (d >= abovePows.length) {
		const was = abovePows, next = new Uint32Array(Math.max(d + 1, was.length * 2));
		next.set(was);
		for (let k = was.length; k < next.length; k++) next[k] = Math.imul(next[k - 1]!, ABOVE_BASE) >>> 0;
		abovePows = next;
	}
	return abovePows[d]!;
}

export interface AboveRun {
	at: Uint32Array;
	good: number;
}

export function newAboveRun(): AboveRun {
	const at = new Uint32Array(64);
	at[1] = ABOVE_SEED;
	return { at, good: 1 };
}

export function aboveOf(run: AboveRun, n: number, key: (k: number) => number): number {
	if (n > run.good) {
		if (n >= run.at.length) {
			const at = new Uint32Array(Math.max(n + 1, run.at.length * 2));
			at.set(run.at.subarray(0, run.good + 1));
			run.at = at;
		}
		const at = run.at;
		for (let k = run.good; k < n; k++) at[k + 1] = aboveMix(at[k]!, key(k));
		run.good = n;
	}
	return run.at[n]!;
}

export function anchorHeight(s: InkStroke): number {
	return s.tool === "highlighter" ? s.bbox.y + s.bbox.height / 2 : s.bbox.y;
}

export function takeAnchor(stroke: InkStroke, layout: LineLayout, sig: LineSignature): LineAnchor | null {
	const px = layout.pxPerWorld, h = anchorHeight(stroke);
	if (!(px > 0) || layout.lines < 1 || !Number.isFinite(stroke.bbox.y) || !Number.isFinite(h)) return null;
	const line = lineUnder(shownPx(layout, h * px), layout.lines, (n) => layout.lineTop(n), layout.bodyFrom);
	return {
		line,
		top: layout.lineTop(line) / px,
		y: stroke.bbox.y,
		key: lineKey(layout.lineText(line)),
		width: sig.width,
		fontPx: sig.fontPx,
		above: aboveOf(newAboveRun(), line, (k) => lineKey(layout.lineText(k))),
	};
}

export function anchorHolds(a: LineAnchor, stroke: InkStroke, layout: LineLayout, sig: LineSignature | null): boolean {
	return (
		underRatio(a, sig) &&
		Number.isInteger(a.line) &&
		a.line >= 1 &&
		a.line <= layout.lines &&
		Math.abs(a.y - stroke.bbox.y) <= Y_SLACK &&
		lineKey(layout.lineText(a.line)) === a.key
	);
}

export const shownPointCounts = { built: 0, recovered: 0 };

export function shiftedStroke(s: InkStroke, dy: number, dx = 0): InkStroke {
	const st: CopyPlace = { rev: strokeRev(s), was: s.bbox, dx, dy, points: null };
	const was = st.was;
	const copy: InkStroke = {
		...s,
		get points(): InkPoint[] {
			return (st.points ??= shownPoints(s, st.rev, st.was, st.dx, st.dy));
		},
		set points(v: InkPoint[]) {
			st.points = v;
		},
		bbox: { x: was.x + dx, y: was.y + dy, width: was.width, height: was.height },
	};
	markCopy(copy, s);
	shifts.set(copy, st);
	return copy;
}

interface CopyPlace {
	rev: number;
	was: InkStroke["bbox"];
	dx: number;
	dy: number;
	points: InkPoint[] | null;
}
const shifts = new WeakMap<InkStroke, CopyPlace>();

export function reshift(copy: InkStroke, dy: number, dx = 0): boolean {
	const st = shifts.get(copy);
	if (!st) return false;
	st.dx = dx;
	st.dy = dy;
	st.points = null;
	const w = st.was;
	copy.bbox = { x: w.x + dx, y: w.y + dy, width: w.width, height: w.height };
	bumpCopyRev(copy);
	return true;
}

function shownPoints(s: InkStroke, rev: number, was: InkStroke["bbox"], dx: number, dy: number): InkPoint[] {
	shownPointCounts.built++;
	const now = s.bbox;
	if (strokeRev(s) === rev || now === was) return s.points.map((p) => ({ ...p, x: p.x + dx, y: p.y + dy }));
	shownPointCounts.recovered++;
	const kx = now.width > 0 ? was.width / now.width : 1, ky = now.height > 0 ? was.height / now.height : 1;
	return s.points.map((p) => ({ ...p, x: was.x + (p.x - now.x) * kx + dx, y: was.y + (p.y - now.y) * ky + dy }));
}

export function changedSpanAbove(ranges: readonly LineRange[], n: number, layout: Pick<LineLayout, "lineTop">): number {
	let span = 0;
	for (const r of ranges) {
		if (r.from >= n) continue;
		const end = Math.min(r.to + 1, n);
		span += layout.lineTop(end) - layout.lineTop(r.from);
	}
	return span;
}

function measuredSpanAbove(e: MeasureShift, n: number, placed: number): number {
	let gained = 0;
	for (let j = 0; j < e.ranges.length; j++) {
		const r = e.ranges[j]!;
		if (r.from >= n) break;
		if (e.since && !(placed < e.since[j]!)) continue;
		const k = Math.min(r.to + 1, n) - r.from, g = e.guess[j]!, m = e.measured[j]!;
		gained += m[k]! - m[0]! - (g[k]! - g[0]!);
	}
	return gained;
}

function movedRange(r: LineRange, first: number, last: number, shift: number): void {
	if (r.from > last) {
		r.from += shift;
		r.to += shift;
	} else if (r.to >= first) r.to = r.to > last ? r.to + shift : first - 1;
}

function gained(held: number, guess: number, row: number, was: number, now: number): number {
	if (was === 0 || now === 0 || !(row > 0)) return guess - held;
	const more = ((now - was) * (now > was || Number.isNaN(held) ? guess / now : held / was)) / row, rows = Math.trunc(more > 0 ? more + 0.5 : more) * row;
	return Number.isNaN(held) ? Math.min(rows, guess - row) : rows !== 0 && held < 1.5 * row ? guess - held : rows;
}

const BLOCK_LINE = /^\s*(?:\$\$|\||>|<[a-zA-Z!/])|\$\$\s*$|^\s*!\[(?:\[[^\]]*\]\]|[^\]]*\]\([^)]*\))\s*$/;

function openEnd(at: LineLayout, n: number): number {
	const marks = (k: number): number => at.lineText(k).split("$$").length - 1;
	for (let k = Math.max(n, 1); k <= Math.min(at.lines, n + 50); k++) {
		if (at.text?.(k) !== false || drawnAsOne(at, k) || drawnAsOne(at, k - 1) || marks(k) !== 1) continue;
		for (let m = n + 1; m < k; m++) if (marks(m) > 0) return 0;
		return k;
	}
	return 0;
}

function joined(at: LineLayout, n: number): boolean {
	return n > 0 && n < at.lines && !!at.hidden?.(n + 1) && at.lineTop(n + 1) === at.lineTop(n);
}

function drawnAsOne(at: LineLayout, n: number): boolean {
	return n >= (at.bodyFrom ?? 1) && n > 0 && n < at.lines && at.text?.(n) === false && !at.hidden?.(n + 1) && at.lineTop(n + 1) === at.lineTop(n);
}

function foot(at: LineLayout, n: number, joins = joined): number {
	if (!joins(at, n - 1)) return n;
	const top = at.lineTop(n);
	let lo = n, hi = at.lines + 1;
	while (hi - lo > 1) {
		const mid = (lo + hi) >> 1;
		if (at.lineTop(mid) === top) lo = mid;
		else hi = mid;
	}
	while (lo > n && !joins(at, lo - 1)) lo--;
	return lo + 1;
}

function head(at: LineLayout, n: number, joins = joined): number {
	if (!joins(at, n - 1)) return n;
	const top = at.lineTop(n);
	let lo = 0, hi = n - 1;
	while (hi - lo > 1) {
		const mid = (lo + hi) >> 1;
		if (at.lineTop(mid) === top) hi = mid;
		else lo = mid;
	}
	while (!joins(at, hi)) hi++;
	return hi;
}

function ownHeight(h: (n: number) => number, n: number, lines: number): number {
	if (n > 1 && h(n - 1) === 0) return 0;
	let own = h(n);
	while (own === 0 && n < lines) own = h(++n);
	return own;
}

export function mergeRanges(ranges: readonly LineRange[]): LineRange[] {
	const sorted = [...ranges].sort((a, b) => a.from - b.from);
	const out: LineRange[] = [];
	for (const r of sorted) {
		const last = out.at(-1);
		if (last && r.from <= last.to + 1) last.to = Math.max(last.to, r.to);
		else out.push({ from: r.from, to: r.to });
	}
	return out;
}

function lastFrom(runs: readonly LineRange[], n: number): number {
	let lo = -1, hi = runs.length - 1;
	while (lo < hi) {
		const mid = (lo + hi + 1) >> 1;
		if (runs[mid]!.from <= n) lo = mid;
		else hi = mid - 1;
	}
	return lo;
}

function runOf(runs: readonly LineRange[], n: number): number {
	const j = lastFrom(runs, n);
	return j >= 0 && n <= runs[j]!.to ? j : -1;
}

export function mapRising(changes: DocChange): (pos: number, assoc: number) => number {
	const all: number[][] = [];
	changes.iterChangedRanges((...r) => void all.push(r));
	let i = -1;
	return (pos, assoc) => {
		while (i + 1 < all.length && all[i + 1]![0]! <= pos) i++;
		if (i < 0) return pos;
		const [fromA, toA, fromB, toB] = all[i] as [number, number, number, number];
		if (pos > toA) return pos - toA + toB;
		if (assoc === 0 && pos < toA) return NaN;
		return pos === toA && (assoc > 0 || toA > fromA) ? toB : pos === fromA || assoc < 0 ? fromB : toB;
	};
}

export function sameLines(was: readonly number[], now: readonly number[], own: number[]): void {
	const places = (keys: readonly number[]): Map<number, number> => {
		const at = new Map<number, number>();
		keys.forEach((key, i) => at.set(key, at.has(key) ? -1 : i + 1));
		return at;
	};
	const once = places(was), here = places(now), taken = new Set(own), ends: number[] = [], before = new Int32Array(now.length);
	const next = new Int32Array(now.length + 1).fill(was.length + 1), line = own.slice();
	for (let k = now.length - 1; k >= 0; k--) next[k] = own[k] || next[k + 1]!;
	for (let k = 0, low = 0; k < now.length; k++) {
		low = own[k] || low;
		const n = own[k] ? 0 : (once.get(now[k]!) ?? -1);
		if (n <= low || n >= next[k]! || taken.has(n) || here.get(now[k]!) !== k + 1) continue;
		line[k] = n;
		let lo = 0, hi = ends.length;
		while (lo < hi) {
			const mid = (lo + hi) >> 1;
			if (line[ends[mid]!]! < n) lo = mid + 1;
			else hi = mid;
		}
		before[k] = lo > 0 ? ends[lo - 1]! : -1;
		ends[lo] = k;
	}
	for (let k = ends.at(-1) ?? -1; k >= 0; k = before[k]!) taken.add((own[k] = line[k]!));
	const grow = (k: number, n: number): void => {
		if (own[k] || n < 1 || n > was.length || taken.has(n) || was[n - 1] !== now[k]) return;
		taken.add((own[k] = n));
	};
	for (let k = 1; k < now.length; k++) if (own[k - 1]) grow(k, own[k - 1]! + 1);
	for (let k = now.length - 2; k >= 0; k--) if (own[k + 1]) grow(k, own[k + 1]! - 1);
	for (let k = 0, low = 0; k < now.length; k++) {
		if (own[k]) low = own[k]!;
		else {
			let to = k;
			while (to < now.length && !own[to]) to++;
			const high = own[to] ?? was.length + 1;
			if (high - low - 1 === to - k) for (let i = k; i < to; i++) own[i] = low + 1 + i - k;
			k = to - 1;
		}
	}
}

export interface DocChange {
	iterChangedRanges(f: (fromA: number, toA: number, fromB: number, toB: number) => void): void;
	mapPos(pos: number, assoc: number): number;
}

export interface DocBefore {
	readonly lines: number;
	line(n: number): { from: number; to: number; text: string };
	lineAt(pos: number): { number: number };
}

export interface DocAfter {
	readonly lines: number;
	line(n: number): { text: string };
	lineAt(pos: number): { number: number };
}

interface EditShift {
	readonly kind: "edit";
	readonly first: number;
	readonly last: number;
	readonly shift: number;
	readonly grew: number;
	readonly before: DocBefore;
	readonly after: DocAfter;
	readonly tops: Float64Array;
	readonly sig: LineSignature;
	readonly shown: Pick<LineLayout, "pxPerWorld" | "blockLift">;
	readonly overs: Float64Array | null;
	readonly hid: readonly boolean[];
	readonly own: readonly number[];
	readonly block?: true;
	readonly gained: Float64Array;
	readonly lifts: Float64Array;
	readonly was: Float64Array;
	homes: Map<number, number> | null;
	keys: Map<number, number> | null;
	readonly above: number;
	gain: number | null;
}

interface MeasureShift {
	readonly kind: "measure";
	readonly ranges: readonly LineRange[];
	readonly guess: readonly Float64Array[];
	readonly measured: readonly Float64Array[];
	readonly since?: readonly number[];
}

type Shift = EditShift | MeasureShift;

const BARE = -1;

interface LineWindow {
	ranges: LineRange[];
	guess: Float64Array[];
	same: boolean[];
	epoch: number[];
	still: { from: number; by: number; px?: number }[];
}

interface Regrown {
	own: number[];
	gain: Float64Array;
	tops: Float64Array;
	lifts: Float64Array;
	was: Float64Array;
	held: number;
	window: LineWindow | null;
}

const holdersOf = new WeakMap<readonly InkStroke[], LineAnchors[]>();

const carriedOf = new WeakMap<InkStroke, LineAnchor>();

function shownByGroup(s: InkStroke, members: ReadonlyMap<string, string>): boolean {
	const a = s.lineAnchor;
	return a !== undefined && carriedOf.get(s) === a && members.has(s.id);
}

const liftOf = new WeakMap<LineAnchor, number>();

const byPlace = new WeakMap<InkStroke, number>();

let changeCount = 0;

const placedAt = new WeakMap<InkStroke, number>();

const oneLine = new WeakMap<readonly KeptAnchor[], KeptAnchor[]>();

export interface StepLine { readonly ends: readonly (LineAnchor & { above: number })[]; readonly laid: boolean; readonly lines: number; readonly bare?: { on: boolean } }

export const leftBare = new WeakSet<InkStroke>();

const undoneSteps = new WeakSet<ReadonlyMap<string, StepLine>>();

const STEP_INK_CAP = 1024;

interface RowKind {
	readonly px: number;
	readonly h: number;
	readonly row: number;
	high: number;
}
const NO_KIND: RowKind = { px: NaN, h: NaN, row: NaN, high: NaN };
const UNTOLD = -1;
const ONE_KIND = 1 / 16;
const ROW_GAIN = 1.5;
const WHOLE_ROWS = 0.05;
const ROW_STEP = 1 / 64;

function sameLine(h: number, high: number, px: number, full: number, row: number, text: boolean, ruled = false): boolean {
	const own = row > 0 ? row : high, rows = Math.max(1, high / own), gain = (ROW_GAIN * full) / px;
	return Math.abs(h - high) <= high * 0.01 + (text ? Math.min(gain * rows, 0.8 * own) : gain + (ruled ? Math.abs(full / px - 1) * rows : 0));
}

function rowsIn(h: number, row: number, px: number): number {
	const n = Math.round(h / row);
	return n > 0 && Math.abs(h - n * row) * px < WHOLE_ROWS ? n : NaN;
}

const ROW_WORDS = /^[\w\s.,;:!?'"()\-\u00c0-\u024f]*$/;

const COMES_LATE = /!\[|\$|`=|```|~~~|<|^\s*\|/;

const PLAIN_ROW = /^(?![\s-]|\d+[.)](\s|$))[\p{L}\p{M}\p{N}\s.,;:!?\u00a1\u00bf'"()/\-\u2013\u2014\u2026\u2018-\u201f\u00ab\u00bb\u3000-\u303f\uff00-\uffef]*$/u;

const GROWS_ALONE = /!\[|\$|```|~~~/;

const ROWS_OF_THEIR_OWN = /^\s*(```|~~~|\$\$)/;

const HTML_BLOCK = /^ {0,3}<(?!(a|abbr|b|br|cite|code|em|i|kbd|mark|q|s|small|span|strong|sub|sup|u)\b)[a-z]/i;

function blockFrom(at: LineLayout, n: number): number {
	const words = (k: number): string => (k > 0 && k <= at.lines ? at.lineText(k) : ""), text = words(n), next = words(n + 1);
	const up = (on: RegExp): number => { let k = n; while (on.test(words(k - 1))) k--; return k; };
	const above = (on: RegExp): number => { let k = n - 1; while (k > 0 && !on.test(words(k))) k--; return k; };
	if (/^\s*>/.test(text)) {
		const a = /^\s*>/.test(next) ? 0 : up(/^\s*>/);
		return /^[\s>]*\[!/.test(words(a)) ? a : 0;
	}
	if (/\$\$\s*$/.test(text)) return /\$\$.*\$\$/.test(text) ? n : above(/\$\$/);
	if (/^\s*(```+|~~~+)\s*$/.test(text)) {
		const a = above(/^\s*(```|~~~)/);
		return /^\s*(```+|~~~+)\s*(mermaid|query|base)\b/i.test(words(a)) ? a : 0;
	}
	if (text.trim() === "" || next.trim() !== "") return 0;
	const a = up(/\S/);
	return HTML_BLOCK.test(words(a)) ? a : 0;
}

function plainRows(at: LineLayout): (n: number) => boolean {
	let read = 0, code = "", goesOn = false;
	return (n) => {
		if (n <= read) [read, code, goesOn] = [0, "", false];
		while (read < n - 1) {
			const text = at.lineText(++read), mark = ROWS_OF_THEIR_OWN.exec(text)?.[1] ?? "";
			if (mark && (code === "" || code === mark) && !(mark === "$$" && text.split("$$").length % 2 === 1)) code = code ? "" : mark;
			goesOn = !/^\s*$|^#{1,6}\s/.test(text) && (goesOn || /^\s*(?:>|(?:[-*+]|\d+[.)])(?:\s|$))/.test(text));
		}
		return code === "" && !goesOn && PLAIN_ROW.test(at.lineText(n)) && !(n < at.lines && /^\s*(?:=+|-+)\s*$/.test(at.lineText(n + 1)));
	};
}

function lookOf(text: string): string {
	const mark = /^\s*(#{1,6} |[>|*+-]|\d)/.exec(text)?.[1] ?? "";
	return mark[0] === "#" && text.includes("`") ? `${mark}code` : mark >= "0" && mark <= "9" ? "1" : mark;
}

export const SETTLE_CAP = 4096;

interface Settling {
	line: number;
	height: number;
	since: number;
	settled: boolean;
}

export class LineAnchors {
	sig: LineSignature | null = null;
	generation = 0;
	private stepBound = 0;
	private stepUnknown = false;
	private stepSeen = false;
	readonly follow = new AttachFollow();
	private epoch = 0;
	private byGuess = false;
	private layoutEpoch = 0;
	private path: string | null = null;
	private peers: LineAnchors[] | null = null;
	private heldSrc: readonly InkStroke[] | null = null;
	private readonly dys = new WeakMap<InkStroke, { epoch: number; dy: number }>();
	private readonly corrected = new Set<InkStroke>();
	private readonly unsure = new Set<InkStroke>();
	private wholeAt = -1;
	private readonly correctedAt = new Map<InkStroke, number>();
	private readonly copies = new WeakMap<InkStroke, { dy: number; rev: number; copy: InkStroke }>();
	private anchored: {
		src: readonly InkStroke[];
		len: number;
		ink: number;
		list: InkStroke[];
		at: number[];
		top: InkStroke | null;
		bottom: InkStroke | null;
		probeTop: InkStroke | null;
		probeBottom: InkStroke | null;
		carried: InkStroke[];
		stale: boolean;
	} | null = null;
	private free: { path: string; src: readonly InkStroke[]; len: number; ink: number; gen: number; map: ReadonlyMap<string, string>; anchored: boolean; out: { free: readonly InkStroke[]; members: ReadonlyMap<string, readonly InkStroke[]> }; base: InkStroke[]; listRev: number; freeSrc: InkStroke[]; copies: Map<InkStroke, number>; memberRevs: Map<InkStroke, number> } | null = null;
	readonly freeCounts = { calls: 0, held: 0, kept: 0, builds: 0, patched: 0, patchVisited: 0, whole: 0, wholeCold: 0, wholeMapOutside: 0, wholeWindowHalf: 0, absentSkipped: 0, baseReads: 0 };
	readonly strokesForCounts = { calls: 0, held: 0, missPath: 0, missList: 0, missInk: 0, missGen: 0, missFollow: 0, store: 0, refilled: 0, built: 0, remade: 0, shownOf: 0, visited: 0, lookups: 0, fullReads: 0, byIdBuilds: 0 };
	private readonly memberAt = new Map<string, number>();
	private shown: { path: string; src: readonly InkStroke[]; len: number; ink: number; gen: number; fgen: number; out: readonly InkStroke[]; own: InkStroke[] | null; depths: number[] | null; pending: Map<InkStroke, number> | null } | null = null;
	private readonly tops = new Map<number, number>();
	private topsEpoch = -1;
	private readonly overs = new Map<number, number>();
	private oversEpoch = -1;
	private inText: { map: ReadonlyMap<string, string>; ids: ReadonlyMap<string, string> } | null = null;
	private readonly boxTops = new Map<number, number>();
	private readonly boxMaps = new Map<number, number>();
	private readonly boxDrawn = new Set<number>();
	private readonly boxAnswered = new Set<number>();
	private answeredDropped = false;
	private readonly boxLater = new WeakMap<LineAnchor, number>();
	private readonly boxLaterHeld = new WeakMap<LineAnchor, number>();
	private readonly newWaits = new Map<InkStroke, LineAnchor>();
	private readonly boxReadEpoch = new Map<number, number>();
	private layoutUpdates = 0;
	private readonly boxReadLayout = new Map<number, number>();
	private readonly boxSettled = new Set<number>();
	private readonly boxHeld = new Set<InkStroke>();
	private boxTopMoved = false;
	readonly boxCounts = { measures: 0, reads: 0 };
	private readonly keys = new Map<number, number>();
	private heights = new Float64Array(0);
	private valid = new Uint8Array(0);
	private validCount = 0;
	private readPx = NaN;
	private hiLine = 0;
	private base = NaN;
	private heightsZoom = 1;
	private trueTops = new Float64Array(0);
	private topsGood = 0;
	private measured = 0;
	private passed = 0;
	private readonly opened = new Map<string, { px: number; h: number; line: number; sure: boolean }>();
	private calm = 0;
	private rested = 0;
	unread = false;
	private stuck = 0;
	waitsForRest = false;
	private marked = new Float64Array(0);
	private readHeights = new Float64Array(0);
	private atFull = new Float64Array(0);
	private kinds: RowKind[] = [NO_KIND, NO_KIND];
	private readonly kindAt = new Map<string, number>();
	private rowAtFull = NaN;
	private rowSure = false;
	private readonly rowsTold = new Map<number, number[]>();
	private mixed = false;
	private codeFrom = 1;
	private bare = false;
	private measuredPx = NaN;
	private readonly pending: LineRange = { from: 1, to: 0 };
	private readonly fresh: LineRange = { from: 1, to: 0 };
	private readonly log: Shift[] = [];
	private floor = 0;
	private readonly gens = new WeakMap<InkStroke, number>();
	private vouched = new WeakSet<InkStroke>();
	private readonly aboveRun = newAboveRun();
	private later: InkStroke[] = [];
	private laterSet = new WeakSet<InkStroke>();
	private readonly gone = new Map<string, InkStroke>();
	private readonly steps = new Map<ReadonlyMap<string, StepLine>, Map<string, InkStroke[]>>();
	goneScanned = 0;
	readonly changedLines: LineRange = { from: 0, to: 0 };
	private window: LineWindow | null = null;
	private settling: Settling[] = [];
	private retieFrom = Infinity;
	private selection: LineRange[] = [];
	private readonly atScratch: InkStroke[] = [];
	private readonly mappedScratch: InkStroke[] = [];
	private readonly underScratch: InkStroke[] = [];
	private readonly movedScratch: number[] = [];
	private readonly dyScratch: number[] = [];
	readonly changePaths = { lazy: 0, eager: 0, why: "" };

	constructor(
		private readonly editor: () => LineLayout | null,
		private readonly focused: () => boolean = () => false,
		private readonly onScreen: () => boolean = () => true
	) {}

	private layout(): LineLayout | null {
		const at = this.editor(), px = at?.pxPerWorld ?? 1;
		if (!at || !this.window || this.onScreen()) return at;
		const lift = this.lifted(at, (e) => e !== BARE), by = (n: number): number => (this.window?.still ?? []).reduce((t, s) => (n > s.from && (!s.px || (at.old && s.px === px)) ? t + s.by : t), lift(n));
		return { ...at, lineTop: (n) => at.lineTop(n) + by(n) * px };
	}

	private lifted(at: LineLayout, holds: (epoch: number) => boolean = () => true): (n: number) => number {
		let of: LineWindow | null = null, sums: number[] = [], ends: number[] = [], from = 0, to = 0, by = 0;
		const px = this.heightPx(at), span = (j: number, to: number): number => {
			const { from } = of!.ranges[j]!, g = of!.guess[j]!, bare = of!.epoch[j] === BARE;
			return holds(of!.epoch[j]!) ? g[to - from]! - g[0]! - (at.lineTop(to > from && !bare ? foot(at, to) : to) - at.lineTop(from)) / px : 0;
		};
		return (n) => {
			const w = this.window;
			if (!w) return 0;
			if (w !== of) {
				of = w;
				sums = [0];
				ends = [];
				from = to = 0;
			}
			if (n >= from && n < to) return by;
			let j = lastFrom(w.ranges, n);
			if (j < 0) return 0;
			for (let i = ends.length; i <= j; i++) {
				const end = w.ranges[i]!.to + 1;
				ends.push(foot(at, end));
				sums.push(sums[i]! + span(i, end));
			}
			if (n >= ends[j]!) return sums[j + 1]!;
			if (!joined(at, n - 1)) return sums[j]! + span(j, Math.min(w.ranges[j]!.to + 1, n));
			to = foot(at, n);
			from = head(at, n);
			j = lastFrom(w.ranges, from);
			return (by = j < 0 ? 0 : sums[j]! + span(j, Math.min(w.ranges[j]!.to + 1, from)));
		};
	}

	private heightPx(at: LineLayout): number {
		return at.old && this.readPx > 0 ? this.readPx : at.pxPerWorld;
	}

	private own(path: string): void {
		if (this.path === path) return;
		this.foldLog();
		this.dropLater();
		this.unhold();
		this.path = path;
		this.boxTopMoved = false;
		this.gone.clear();
		this.steps.clear();
		this.window = null;
		this.settling = [];
		this.retieFrom = Infinity;
		this.anchored = null;
		this.wholeAt = -1;
		this.corrected.clear();
		this.unsure.clear();
		this.correctedAt.clear();
		this.shown = null;
		this.keys.clear();
		this.unvouch();
		this.forgetHeights();
		this.epoch++;
		this.layoutEpoch++;
		this.generation++;
		this.stepUnknown = true;
	}

	private hold(src: readonly InkStroke[]): void {
		this.unhold();
		let list = holdersOf.get(src);
		if (!list) holdersOf.set(src, (list = []));
		list.push(this);
		this.peers = list;
		this.heldSrc = src;
		for (const h of list) for (const [step, stood] of h.steps) this.steps.set(step, stood);
	}

	private unhold(): void {
		const list = this.peers;
		if (!list) return;
		this.peers = null;
		const i = list.indexOf(this);
		if (i >= 0) list.splice(i, 1);
		const src = this.heldSrc;
		this.heldSrc = null;
		if (list.length === 0 && src && holdersOf.get(src) === list) holdersOf.delete(src);
	}

	private writer(): LineAnchors {
		const list = this.peers;
		if (!list || list.length < 2) return this;
		for (const h of list) if (h.focused()) return h;
		return list[0]!;
	}

	get writesAttachments(): boolean {
		return this.writer() === this;
	}

	shareAttachments(list: readonly AttachmentData[]): void {
		const peers = this.peers;
		if (peers && peers.length > 1) for (const h of peers) if (h !== this) h.follow.setList(list);
	}

	private foldPeers(): void {
		const list = this.peers;
		if (list && list.length > 1) for (const h of list) if (h !== this) h.foldLog();
	}

	private stamp(s: InkStroke): void {
		this.gens.set(s, this.head);
		const list = this.peers;
		if (list && list.length > 1) for (const h of list) if (h !== this) h.gens.set(s, h.head);
	}

	private current(s: InkStroke): void {
		this.resolve(s);
		const list = this.peers;
		if (list && list.length > 1) for (const h of list) if (h !== this && h.log.length > 0) h.resolve(s);
	}

	tracks(path: string, src: readonly InkStroke[]): boolean {
		this.own(path);
		const anchored = this.anchoredIn(src).length;
		return this.window !== null || anchored > 0;
	}

	get goneCount(): number {
		return this.gone.size;
	}

	get pendingShifts(): number {
		return this.log.length;
	}

	detached(): void {
		this.fold();
		this.dropLater();
		this.unhold();
		this.window = null;
		this.keys.clear();
		this.unvouch();
		this.forgetHeights();
		this.epoch++;
		this.layoutEpoch++;
		this.generation++;
		this.stepUnknown = true;
	}

	private unvouch(): void {
		this.vouched = new WeakSet();
		this.aboveRun.good = 1;
	}

	private above(n: number, layout: LineLayout): number {
		const run = this.aboveRun;
		return n <= run.good ? run.at[n]! : aboveOf(run, n, (k) => lineKey(layout.lineText(k)));
	}

	private vouch(s: InkStroke): void {
		this.vouched.add(s);
		const list = this.peers;
		if (list && list.length > 1) for (const h of list) if (h !== this) h.vouched.add(s);
	}

	private hashLater(s: InkStroke): void {
		this.vouch(s);
		delete s.lineAnchor!.above;
		if (this.laterSet.has(s)) return;
		this.laterSet.add(s);
		this.later.push(s);
		holdLineAnchors(this);
	}

	private settleLater(): void {
		const later = this.later;
		if (later.length === 0) return;
		const layout = this.layout();
		for (const s of later) {
			const a = s.lineAnchor;
			if (!a) continue;
			if (layout && Number.isInteger(a.line) && a.line >= 1 && a.line <= layout.lines) a.above = this.above(a.line, layout);
			else delete a.above;
		}
		this.dropLater();
	}

	private dropLater(): void {
		this.later = [];
		this.laterSet = new WeakSet();
		if (this.log.length === 0) releaseLineAnchors(this);
	}

	private aboveFrom(first: number): void {
		this.aboveRun.good = Math.min(this.aboveRun.good, Math.max(first, 1));
	}

	private vouchedAnywhere(s: InkStroke): boolean {
		return this.vouched.has(s) || this.peerVouched(s);
	}

	private wrongBy(s: InkStroke, above: () => number): number {
		const named = s.lineAnchor!.above;
		return named === undefined || this.vouchedAnywhere(s) ? 0 : (named - above()) | 0;
	}

	private stayWrong(a: LineAnchor, wrong: number, first: number, home: number | undefined, gained: Float64Array, key: (n: number) => number, above: (n: number) => number): void {
		if (home !== undefined && Number.isFinite(gained[home])) a.top += gained[home]!;
		a.line = first + (home ?? Math.min(a.line - first, gained.length - 2));
		a.key = key(a.line);
		a.above = (above(a.line) + wrong) >>> 0;
	}

	private peerVouched(s: InkStroke): boolean {
		const list = this.peers;
		if (list && list.length > 1) for (const h of list) if (h !== this && h.vouched.has(s)) return true;
		return false;
	}

	get windowOpen(): boolean {
		return this.window !== null;
	}

	selected(lines: readonly LineRange[]): void {
		this.selection = lines.map((r) => ({ from: r.from, to: r.to }));
	}

	transactionRead(): void {
		this.settling = [];
	}

	get settlingCount(): number {
		return this.settling.length;
	}

	skipped(before?: DocBefore, changes?: DocChange, after?: DocAfter): void {
		this.foldLog();
		this.epoch++;
		this.layoutEpoch++;
		this.settling = [];
		if (!before || !changes || !after) return;
		let firstA = Infinity, lastA = -1;
		changes.iterChangedRanges((fromA, toA) => {
			firstA = Math.min(firstA, fromA);
			lastA = Math.max(lastA, toA);
		});
		if (firstA !== Infinity) this.rekey(before.lineAt(firstA).number, before.lineAt(lastA).number, after.lines - before.lines, true);
	}

	private edited(first: number, last = Infinity): void {
		this.aboveFrom(first);
		this.dropBoxes(first);
		if (last - first < this.keys.size) for (let n = first; n <= last; n++) this.keys.delete(n);
		else for (const n of this.keys.keys()) if (n >= first && n <= last) this.keys.delete(n);
		this.dropHeights(first, last);
		this.changedLines.from = first;
		this.changedLines.to = last;
	}

	private dropBoxes(first: number): void {
		if (this.boxTops.size > 0)
			for (const n of this.boxTops.keys())
				if (n >= first) {
					this.boxTops.delete(n);
					this.boxMaps.delete(n);
					this.boxReadEpoch.delete(n);
					this.boxReadLayout.delete(n);
					this.boxSettled.delete(n);
					if (this.boxAnswered.delete(n)) this.answeredDropped = true;
				}
	}

	boxLines(path: string, src: readonly InkStroke[], from: number, to: number): number[] {
		this.own(path);
		const out = new Set<number>();
		for (const s of this.anchoredIn(src)) {
			this.current(s);
			const n = s.lineAnchor?.line;
			if (n !== undefined && n >= from && n <= to) out.add(n);
		}
		return [...out];
	}

	boxesRead(path: string, src: readonly InkStroke[], tops: ReadonlyMap<number, number>, reads: number): boolean {
		this.own(path);
		if (reads > 0) {
			this.boxCounts.measures++;
			this.boxCounts.reads += reads;
		}
		const layout = this.layout();
		const arrived = this.layoutEpoch;
		const held = this.boxHeld.size > 0;
		let moved = false, settled = false;
		for (const [n, top] of tops) {
			const old = this.boxTops.get(n);
			if (old === undefined) {
				this.boxReadEpoch.set(n, arrived);
				this.boxReadLayout.set(n, this.layoutUpdates);
			}
			const inLayout = layout !== null && n >= 1 && n <= layout.lines;
			if (old !== undefined && Math.abs(top - old) < SAME_DY) {
				if (inLayout) {
					const px = layout.pxPerWorld, map = layout.lineTop(n);
					if (!this.boxDrawn.has(n) && Math.abs(this.boxTop(n, old, map, px, true) - this.top(n, layout)) >= SAME_DY * px) moved = true;
					this.boxMaps.set(n, map / px);
				}
				if (held && !this.boxSettled.has(n)) {
					this.boxSettled.add(n);
					settled = true;
				}
				continue;
			}
			const answers = inLayout && Math.abs(top * layout.pxPerWorld - layout.lineTop(n)) > BOX_AGREE_PX;
			const mapAt = inLayout ? layout.lineTop(n) / layout.pxPerWorld : NaN;
			if (old === undefined && !this.answeredDropped && inLayout) {
				const was = this.top(n, layout), map = layout.lineTop(n), px = layout.pxPerWorld, box = top * px;
				const now = answers ? box : map;
				this.recordBox(n, top, answers, mapAt);
				if (Math.abs(now - was) < SAME_DY * px) continue;
			} else this.recordBox(n, top, answers, mapAt);
			moved = true;
		}
		if (tops.size > 0 || reads === 0) {
			if (layout)
				for (const n of this.boxDrawn) {
					const box = this.boxTops.get(n);
					if (tops.has(n) || box === undefined || n < 1 || n > layout.lines) continue;
					const px = layout.pxPerWorld;
					if (Math.abs(this.boxTop(n, box, layout.lineTop(n), px, false) - this.top(n, layout)) >= SAME_DY * px) moved = true;
				}
			this.boxDrawn.clear();
			for (const n of tops.keys()) this.boxDrawn.add(n);
		}
		let shown = false;
		if (moved || settled) {
			this.answeredDropped = false;
			this.boxHeld.clear();
			shown = this.layoutChanged(path, src, "box");
		}
		if (layout) for (const [s, a] of this.newWaits) {
			if (!this.boxTops.has(a.line) && this.boxLater.has(a)) continue;
			this.newWaits.delete(s);
			if (s.lineAnchor === a) this.honoured(s, a, layout);
		}
		return shown;
	}

	takeBoxTopMoved(): boolean {
		const moved = this.boxTopMoved;
		this.boxTopMoved = false;
		return moved;
	}

	private recordBox(n: number, top: number, answers: boolean, map: number): void {
		this.boxTops.set(n, top);
		if (Number.isFinite(map)) this.boxMaps.set(n, map);
		else this.boxMaps.delete(n);
		if (this.boxSettled.size > 0) this.boxSettled.delete(n);
		if (answers) this.boxAnswered.add(n);
		else this.boxAnswered.delete(n);
	}

	private roomFor(n: number): void {
		if (n + 2 <= this.heights.length) return;
		const size = Math.max(n + 2, this.heights.length * 2, 64);
		const heights = new Float64Array(size), valid = new Uint8Array(size), marked = new Float64Array(size), readHeights = new Float64Array(size), tops = new Float64Array(size), atFull = new Float64Array(size).fill(NaN);
		atFull.set(this.atFull);
		this.atFull = atFull;
		heights.set(this.heights);
		valid.set(this.valid);
		marked.set(this.marked);
		readHeights.set(this.readHeights);
		tops.set(this.trueTops);
		this.heights = heights;
		this.valid = valid;
		this.marked = marked;
		this.readHeights = readHeights;
		this.trueTops = tops;
	}

	private forgetHeights(): void {
		this.boxTops.clear();
		this.boxMaps.clear();
		this.boxDrawn.clear();
		this.boxReadEpoch.clear();
		this.boxReadLayout.clear();
		this.boxSettled.clear();
		this.boxHeld.clear();
		this.newWaits.clear();
		this.boxAnswered.clear();
		this.answeredDropped = false;
		this.valid.fill(0);
		this.marked.fill(0);
		this.atFull.fill(NaN);
		this.kinds = [NO_KIND, NO_KIND];
		this.kindAt.clear();
		this.opened.clear();
		this.rowAtFull = NaN;
		this.mixed = this.bare = this.rowSure = false;
		this.rowsTold.clear();
		this.validCount = 0;
		this.hiLine = this.halt = this.rested = 0;
		this.base = NaN;
		this.topsGood = 0;
		this.stopAbove(1);
		this.booked = [];
		this.doubt = Infinity;
		this.fresh.from = 1;
		this.fresh.to = 0;
		this.pending.from = 1;
		this.pending.to = 0;
		this.measuredPx = NaN;
		if (this.forgotAt < 0) this.turns = 0;
		else this.forgotAt = this.out || this.justHome ? this.turns - 1 : this.turns;
	}

	dropHeights(first: number, last: number, mark = false): void {
		const to = Math.min(last, this.hiLine);
		for (let n = Math.max(first, 1); n <= to; n++) {
			if (!mark) this.atFull[n] = NaN;
			if (this.valid[n]) {
				if (!mark) this.valid[n] = 0;
				this.marked[n] = 0;
				if (!mark) this.validCount--;
			}
		}
		this.stopAbove(first);
		this.unbook(first, last);
		this.topsGood = Math.min(this.topsGood, first);
	}

	turns = 0;
	private out = false;
	private outSince = -Infinity;
	private forgotAt = -1;
	private homeSince = -Infinity;
	get justHome(): boolean {
		return performance.now() - this.homeSince < LANDED_MS;
	}
	private settledAt = -1;
	get settled(): boolean {
		return this.settledAt === this.turns;
	}
	settle(): void {
		this.settledAt = this.turns;
	}
	private wentOut(): void {
		if (this.out) return;
		if (!this.justHome) this.rested = Math.min(this.rested, this.calm);
		this.out = true;
		this.turns++;
		this.outSince = performance.now();
	}
	private cameHome(): void {
		this.out = false;
		this.turns++;
		this.homeSince = performance.now();
	}
	watchZooms(): void {
		if (this.forgotAt < 0) this.forgotAt = Math.max(this.turns - 1, 0);
	}
	trustZoomed(): void {
		this.trusted = this.turns;
	}
	private trusted = -1;
	private get strict(): boolean {
		return this.forgotAt >= 0 && this.turns > 0 && this.trusted !== this.turns;
	}
	get forgotten(): number {
		return this.forgotAt;
	}

	forgetZoomed(): void {
		const layout = this.editor();
		if (!layout) return;
		this.forgotAt = this.turns;
		this.trusted = -1;
		this.out = false;
		this.mixed = true;
		if (this.homeSince < this.outSince) this.homeSince = performance.now();
		this.stuck = 0;
		this.waitsForRest = false;
		this.opened.clear();
		this.readBefore(1, Math.min(this.hiLine, layout.lines), layout);
		this.wordsAgain = true;
	}
	private wordsAgain = false;
	private get asksWords(): boolean {
		return this.wordsAgain && !this.booking;
	}
	private readBefore(first: number, last: number, layout: LineLayout, gone = false): void {
		const px = layout.pxPerWorld, p = this.pending, now = this.fresh;
		let under = Math.abs(this.marked[last + 1]! / px - 1) <= 0.005;
		for (let n = last; n >= first; n--) {
			const m = this.marked[n]!, h = this.heights[n]!, block = under, near = Math.abs(Math.abs(m) / px - 1) <= 0.005, shut = !!layout.hidden?.(n) || (n < layout.lines && !!layout.hidden?.(n + 1));
			under = false;
			if ((n >= p.from && n <= p.to) || (n >= now.from && n <= now.to)) {
				if (shut && !asRead(h, this.atFull[n]!) && !this.shutHere(n, layout)) this.atFull[n] = NaN;
				if (this.valid[n] && m !== Infinity) {
					this.marked[n] = -px;
					this.readHeights[n] = h;
				}
				continue;
			}
			if (!m) {
				if (shut) this.atFull[n] = NaN;
				continue;
			}
			if (gone && m > 0 && m < Infinity) {
				under = near;
				continue;
			}
			const f = this.atFull[n]!, here = m > 0 && near, text = layout.lineText(n);
			const plain = (high: number): boolean => this.undressed(n, high, layout) || (rowsIn(high, this.rowAtFull, px) > 0 && (/!\[/.test(text) || (n > this.calm && COMES_LATE.test(text))));
			if (here && f < 0 && f !== UNTOLD && !shut && Math.abs(this.kinds[-f]!.px / px - 1) <= 0.005 && !plain(h)) {
				under = true;
				continue;
			}
			const none = f === 0 && (shut || n < (layout.bodyFrom ?? 1) || (block && Object.is(f, -0) && !/!\[|\$\$|<[a-z!/]/i.test(text))), high = f > 0 || none || this.passing(n, px) ? this.full(n) : NaN;
			const low = plain(high);
			if (!(high >= 0) || low || (here ? !asRead(h, high) : shut && !this.shutHere(n, layout))) {
				if (low || here || shut) this.atFull[n] = NaN;
				this.dropHeights(n, n, true);
				continue;
			}
			under = true;
			this.heights[n] = this.readHeights[n] = high;
			this.marked[n] = px;
			this.topsGood = Math.min(this.topsGood, n);
		}
	}

	private shutHere(n: number, layout: LineLayout): boolean {
		const f = this.atFull[n]!, last = !(n < layout.lines && layout.hidden?.(n + 1));
		if (n > this.rested || (last ? !(f > 0) || this.atFull[n - 1] !== 0 : f !== 0)) return false;
		let on = n;
		while (last && on > 1 && layout.hidden?.(on)) on--;
		return !last || !(rowsIn(f, this.rowAtFull, layout.pxPerWorld) > 0 || COMES_LATE.test(layout.lineText(on)));
	}

	private settleHome(layout: LineLayout): void {
		if (this.forgotAt !== this.turns) this.forgetZoomed();
		if (layout.untold !== true) this.bare = false;
		const p = this.pending, now = this.fresh;
		if (now.from > now.to) return;
		if (p.from > p.to) [p.from, p.to] = [now.from, now.to];
		else [p.from, p.to] = [Math.min(p.from, now.from), Math.max(p.to, now.to)];
		this.markPending();
	}

	lineless(src: readonly InkStroke[]): boolean {
		return src.some((s) => s.lineAnchor?.width !== this.sig?.width && this.follow.offsetOf(s.id) === undefined);
	}

	get guessed(): boolean {
		if (this.forgotAt !== this.turns) return false;
		for (let n = this.fresh.from; n <= Math.min(this.fresh.to, this.hiLine); n++) if (this.marked[n]! < 0) return true;
		return false;
	}
	stand(from: number, to: number, painted = true, soon: "" | "words" | "rest" = ""): void {
		const layout = this.editor();
		for (let n = Math.max(from, 1); layout && n <= Math.min(to, this.hiLine, layout.lines); n++) if (this.marked[n]! < 0 && Math.abs(-this.marked[n]! / layout.pxPerWorld - 1) <= 0.005) {
			const h = this.heights[n]!, f = this.atFull[n]!, kind = f < UNTOLD ? this.kinds[-f]! : null, was = kind && Math.abs(kind.px / layout.pxPerWorld - 1) <= 0.005 ? kind.h : this.full(n);
			if (was > 0 && !asRead(h, was) && (!painted || this.undressed(n, h, layout))) continue;
			if (!painted && rowsIn(h, this.rowAtFull, layout.pxPerWorld) > 0 && /!\[/.test(layout.lineText(n))) continue;
			if (soon && this.undressed(n, h, layout)) continue;
			if (soon && !(was >= 0 && asRead(h, was))) {
				const text = layout.lineText(n);
				if (!this.wordsAlone(n, layout) || (soon === "words" && (was > 0 || !(PLAIN_ROW.test(text) || (lookOf(text)[0] === "#" && this.rowAtFull > 0))))) continue;
			}
			this.marked[n] = -this.marked[n]!;
			this.learn(n, h, layout, false, false, false);
			this.unbook(n, n);
		}
	}

	private readHome(through: number, layout: LineLayout): boolean {
		const px = layout.pxPerWorld, here = (scale: number): boolean => scale > 0 && Math.abs(scale / px - 1) <= 0.005;
		if (this.bare || layout.old || layout.dressing || !here(layout.full ?? px)) return false;
		for (let n = 1; n <= through; n++) {
			const f = this.atFull[n]!, high = this.full(n);
			if (!here(this.marked[n]!) || Number.isNaN(f) || f === UNTOLD || !(high >= 0 ? asRead(this.heights[n]!, high) : f < 0 && here(this.kinds[-f]!.px))) return false;
		}
		for (let n = through + 1; n <= Math.min(this.hiLine, layout.lines); n++) if (this.marked[n] && !here(this.marked[n]!) && !layout.hidden?.(n)) return false;
		return true;
	}

	private dropOpened(layout: LineLayout): void {
		for (let n = this.valid.indexOf(2), last = n; n > 0; n = last = this.valid.indexOf(2, last + 1)) {
			while (this.valid[last + 1] === 2) last++;
			if (last > layout.lines) return;
			if (layout.hidden?.(n) && layout.lineTop(n) === layout.lineTop(last)) continue;
			const first = this.heights[n - 1] === 0 ? n - 1 : n, was = this.atFull.slice(first, last);
			this.dropHeights(first, last);
			was.forEach((high, i) => { if (!Object.is(high, 0)) this.atFull[first + i] = high; });
		}
	}

	private spliceHeights(first: number, last: number, shift: number): void {
		const hi = this.hiLine, end = last + shift;
		let removed = 0;
		for (let n = first; n <= Math.min(last, hi); n++) if (this.valid[n]) removed++;
		if (hi > last) {
			this.roomFor(hi + shift);
			this.heights.copyWithin(end + 1, last + 1, hi + 1);
			this.valid.copyWithin(end + 1, last + 1, hi + 1);
			this.marked.copyWithin(end + 1, last + 1, hi + 1);
			this.readHeights.copyWithin(end + 1, last + 1, hi + 1);
			this.atFull.copyWithin(end + 1, last + 1, hi + 1);
			if (shift < 0) {
				this.atFull.fill(NaN, hi + shift + 1, hi + 1);
				this.valid.fill(0, hi + shift + 1, hi + 1);
				this.marked.fill(0, hi + shift + 1, hi + 1);
			}
			this.hiLine = hi + shift;
		} else this.hiLine = Math.min(hi, first - 1);
		this.roomFor(end);
		this.valid.fill(0, first, end + 1);
		this.marked.fill(0, first, end + 1);
		this.atFull.fill(NaN, first, (hi <= last ? Math.max(hi, end) : end) + 1);
		if (hi <= last) {
			this.valid.fill(0, first, Math.max(hi, end) + 1);
			this.marked.fill(0, first, Math.max(hi, end) + 1);
		}
		this.validCount -= removed;
		this.stopAbove(first);
		this.rested = Math.min(this.rested, first - 1);
		if (this.halt >= first) this.halt = this.halt > last ? this.halt + shift : first;
		this.topsGood = Math.min(this.topsGood, first);
		this.changedLines.from = first;
		this.changedLines.to = end;
		movedRange(this.fresh, first, last, shift);
		movedRange(this.pending, first, last, shift);
		for (const r of this.booked) {
			if (r.from <= last && r.to > last) r.from = Math.min(r.from, end + 1);
			movedRange(r, first, last, shift);
		}
		this.unbook(1, 0);
	}

	drawn(from: number, to: number, whole = true, measure = false): boolean {
		const layout = this.editor();
		if (!layout) return false;
		this.dropOpened(layout);
		this.alone = false;
		if (this.window && this.onScreen()) this.window.still = [];
		if (layout.old) measure = false;
		else this.readPx = layout.pxPerWorld;
		this.unread = !measure;
		if (whole) {
			this.landing(from, to, layout.pxPerWorld, measure);
			this.fresh.from = 1;
			this.fresh.to = 0;
		}
		from = Math.max(from, 1);
		to = Math.min(to, layout.lines);
		const p = this.pending, was = this.measured, first = this.booked[0]?.from, px = layout.pxPerWorld, home = Math.abs(px / (layout.full ?? px) - 1) <= 0.005;
		if (!home || layout.old) this.wentOut();
		const markFrom = measure ? p.from : 1, markTo = measure ? Math.min(p.to, layout.lines) : 0;
		const back = measure && home && (this.out || this.landed(px)), known = back ? this.atFull.slice(from, to + 1) : null;
		if (markFrom < from) this.record(markFrom, Math.min(markTo, from - 1), layout, markFrom, markTo, true);
		if (markTo > to) this.record(Math.max(markFrom, to + 1), markTo, layout, markFrom, markTo, true);
		if (this.record(from, to, layout, markFrom, markTo) && whole) {
			this.fresh.from = from;
			this.fresh.to = to;
		}
		if (known) for (let n = from; n <= to; n++) if (this.marked[n]! < 0 || this.forgotAt >= 0) this.atFull[n] = known[n - from] ?? NaN;
		if (measure && !layout.old) {
			if (this.landed(layout.pxPerWorld)) this.zooms++;
			if (back) this.cameHome();
			this.measuredPx = layout.pxPerWorld;
		}
		if (from > to) return this.grow() > was;
		this.bare = layout.untold === true || (this.bare && !whole && p.from <= p.to);
		if (whole || p.from > p.to) {
			p.from = from;
			p.to = to;
		} else {
			p.from = Math.min(p.from, from);
			p.to = Math.max(p.to, to);
		}
		if (measure && home && this.strict && this.forgotAt === this.turns) {
			this.readBefore(markFrom, Math.min(markTo, from - 1, this.hiLine), layout, true);
			this.readBefore(Math.max(markFrom, to + 1), Math.min(markTo, this.hiLine), layout, true);
		}
		const left = this.booked[0]?.from ?? 0, gone = left !== (first ?? 0) || (left >= p.from && left <= p.to);
		const grew = this.grow() > was;
		this.alone = !grew && !home && this.stuck > 0 && this.stuck <= layout.lines && !this.holdsBack(this.stuck, layout);
		return grew || this.alone || gone;
	}

	alone = false;
	zooms = 0;

	private markPending(): void {
		if (!this.onScreen()) return;
		const layout = this.editor(), p = this.pending;
		if (!layout) return;
		this.dropOpened(layout);
		const to = Math.min(p.to, layout.lines), home = Math.abs(layout.pxPerWorld / (layout.full ?? layout.pxPerWorld) - 1) <= 0.005, some = p.from <= to;
		if (some && !home) this.wentOut();
		if (this.record(p.from, to, layout, p.from, to) || p.from > to) {
			p.from = 1;
			p.to = 0;
		}
		if (some && home && this.out && !layout.old) this.cameHome();
		this.grow();
	}

	private passing(n: number, full: number): boolean {
		const kind = this.kinds[-this.atFull[n]!];
		return !!kind && Math.abs(kind.px / full - 1) <= 0.005 && this.full(n) > 0;
	}

	private landed(px: number): boolean {
		return Math.abs(px / this.measuredPx - 1) >= 0.005;
	}

	private landing(from: number, to: number, px: number, measure: boolean): void {
		const p = this.pending, had = this.fresh, a = Math.max(had.from, from), b = Math.min(had.to, to);
		if (measure && a <= b && this.landed(px)) {
			p.from = p.from > p.to ? a : Math.min(p.from, a);
			p.to = Math.max(p.to, b);
		}
		for (let n = from; n <= to; n++) if ((n < had.from || n > had.to) && this.marked[n] === -px) this.marked[n] = Infinity;
	}

	private record(from: number, to: number, layout: LineLayout, markFrom: number, markTo: number, away = false): boolean {
		const px = layout.pxPerWorld;
		if (!(px > 0) || to < from) return false;
		this.roomFor(to);
		const home = Math.abs(px / (layout.full ?? px) - 1) <= 0.005, landed = this.landed(px) || (home && this.out && this.forgotAt >= 0), sure = away && landed ? this.surelyRead(markFrom, markTo, layout) : null;
		const early = home && this.strict && (landed || (this.justHome && !this.settled));
		const told = this.rowsTold.get(px) ?? [], own = (layout.row ?? NaN) / px;
		if (!told.includes(own)) this.rowsTold.set(px, [...told, own]);
		if (sure) for (this.codeFrom = 1; this.codeFrom <= markTo && !ROWS_OF_THEIR_OWN.test(layout.lineText(this.codeFrom));) this.codeFrom++;
		let top = layout.lineTop(from), read = true;
		if (from === 1 && Number.isFinite(top) && top / px !== this.base) {
			this.base = top / px;
			this.topsGood = 0;
		}
		for (let n = from; n <= to; n++) {
			const next = layout.lineTop(n + 1), h = next === top && drawnAsOne(layout, n) ? -0 : (next - top) / px;
			top = next;
			if (!(h >= 0) || !Number.isFinite(h)) {
				read = false;
				continue;
			}
			const mark = n >= markFrom && n <= markTo, m = this.marked[n]!;
			if (away && (early || (m === -px && home && this.strict))) continue;
			const known = m > 0 && m < Infinity, kept = known && asRead(h, this.readHeights[n]!);
			const had = known || !m ? this.heights[n]! : this.readHeights[n]!;
			const unsure = early || (m === -px && home && this.strict && Math.abs(h - had) < SAME_DY);
			if (mark && !unsure) {
				if (home && this.turns > 0 && (landed || (this.justHome && !this.settled))) {
					if (!landed && !asRead(h, this.full(n))) this.atFull[n] = NaN;
				} else this.learn(n, h, layout, landed, away, !!sure && (n < sure.from || n > sure.to));
			}
			if (mark && !early && n <= this.asked && this.valid[n] && Math.abs(h - this.heights[n]!) >= SAME_DY) this.doubt = Math.min(this.doubt, n);
			if (mark && !landed && !unsure && this.booked.length > 0 && (home || h === 0 || (layout.text?.(n) !== false && !layout.hidden?.(n) && this.highOf(this.kinds[this.kindOf(n, h, own, layout)]!) > 0))) this.unbook(n, n);
			if (mark) {
				this.marked[n] = (early ? !landed && kept && Math.abs(m / px - 1) <= 0.005 : landed ? (known ? kept : m >= 0 && this.valid[n] && asRead(h, had)) : !unsure && (m !== -px || Math.abs(h - had) >= SAME_DY)) ? px : -px;
				if (!landed || !kept) this.readHeights[n] = h;
			}
			if (!this.valid[n]) {
				this.validCount++;
				if (n > this.hiLine) this.hiLine = n;
			} else if (had !== h && !mark && m && !kept) {
				if (!early) {
					this.marked[n] = 0;
					if (n <= this.measured) this.stopAbove(n);
				} else if (m < Infinity) {
					this.marked[n] = -px;
					this.readHeights[n] = h;
				}
			}
			this.valid[n] = (h === 0 || this.heights[n - 1] === 0) && layout.hidden?.(n) ? 2 : 1;
			if (away && landed && known && !kept && n <= this.passed) continue;
			if (this.heights[n] !== h && n < this.topsGood) this.topsGood = n;
			this.heights[n] = h;
		}
		return read;
	}

	private surelyRead(from: number, to: number, layout: LineLayout): LineRange {
		const px = layout.pxPerWorld, full = layout.full ?? px, row = (layout.row ?? NaN) / px, r: LineRange = { from: 1, to: 0 }, told = new Map<string, { known: boolean; letters: Set<number> }>(), heads: [number, string][] = [];
		for (let n = from, top = layout.lineTop(from); n <= to; n++) {
			const next = layout.lineTop(n + 1), h = (next - top) / px, text = h > 1.2 * row ? layout.lineText(n) : "", look = lookOf(text);
			top = next;
			if (look[0] !== "#" || rowsIn(h, row, px) > 0) continue;
			const key = `${Math.round(h * px * 64)} ${look}`, high = this.atFull[n]!, of = told.get(key) ?? { known: false, letters: new Set() };
			heads.push([n, key]);
			told.set(key, of);
			of.letters.add(text.length);
			of.known ||= high > 0 && sameLine(h, high, px, full, row, true);
		}
		for (const [n, key] of heads) {
			const of = told.get(key)!;
			if (!of.known || of.letters.size < 2) continue;
			if (r.to < r.from) r.from = n;
			r.to = n;
		}
		return r;
	}

	private learn(n: number, h: number, layout: LineLayout, landed: boolean, away: boolean, guess: boolean): void {
		const px = layout.pxPerWorld, full = layout.full ?? px, was = this.atFull[n]!, home = Math.abs(px / full - 1) <= 0.005;
		if (this.bare || (guess && !home && !this.oneRow(n, h, layout))) {
			this.mixed = true;
			if (Number.isNaN(was)) this.atFull[n] = UNTOLD;
			return;
		}
		if (!Number.isNaN(was) && !(home && was === UNTOLD) && (layout.hidden?.(n) || (h === 0 && layout.hidden?.(n + 1)))) return;
		if ((away && landed && home) || (!home && !Number.isNaN(was) && was !== UNTOLD && this.marked[n] === px && asRead(h, this.readHeights[n]!))) return;
		const text = h > 0 && layout.text?.(n) !== false && !layout.hidden?.(n), row = (layout.row ?? NaN) / px;
		if (text && this.caretIn(n, layout)) {
			this.mixed ||= !home;
			if (Number.isNaN(was)) this.atFull[n] = UNTOLD;
			return;
		}
		const first = text || !(h > 0) || layout.hidden?.(n) ? null : this.firstHigh(n, h, layout, landed, home ? full : px);
		if (first) {
			this.mixed ||= !home;
			this.atFull[n] = Math.abs(first.px / full - 1) <= 0.005 ? first.h : UNTOLD;
			return;
		}
		if (home) {
			const apart = text && lookOf(layout.lineText(n)) === "" ? Math.abs(h - row) : NaN, sure = apart * px < ROW_STEP;
			if (sure || (apart < 0.01 * row && !this.rowSure)) {
				this.rowAtFull = h;
				this.rowSure = sure;
			}
			const from = was < 0 ? this.kinds[-was]! : null;
			if (from && text && sameLine(from.h, h, from.px, full, row, text)) this.teach(from, h);
			const plain = this.rowAtFull || row, words = text && !(was > 0 && asRead(h, was)) && rowsIn(h, plain, full) > 0 ? layout.lineText(n) : "";
			this.atFull[n] = PLAIN_ROW.test(words) || lookOf(words)[0] === "#" ? h : -this.kindOf(n, h, plain, layout);
			return;
		}
		this.mixed = true;
		const waits = was < UNTOLD && this.kinds[-was]!.row === 0 ? this.kinds[-was]!.h : 0, table = !text && /^\s*\|/.test(layout.lineText(n));
		if (waits > 0) {
			if (sameLine(h, waits, px, full, row, text, table)) this.atFull[n] = waits;
			return;
		}
		const from = was < 0 ? this.kinds[-was]! : NO_KIND, again = text && !this.passing(n, full) && rowsIn(h, row, px) === rowsIn(from.h, this.rowThere(from), from.px), nearer = again && px >= from.px;
		const kind = text ? this.kindOf(n, h, row, layout) : 0, high = was < 0 ? (nearer ? NaN : this.highOf(from)) : was, bare = text && this.undressed(n, h, layout, px);
		if (high > 0) {
			if (text && bare !== this.undressed(n, high, layout)) {
				if (!bare) this.atFull[n] = -kind;
				return;
			}
			const lines = table || (!text && /^ {0,3}(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/.test(layout.lineText(n)));
			const had = this.readHeights[n]!, ruled = lines && n <= this.rested && h > had && Math.abs(had - high) * px < ROW_GAIN * full && this.wordsAlone(n, layout);
			const other = !landed && Math.abs(this.marked[n]!) === px && !asRead(h, had) && !(text && rowsIn(had, row, px) > 0) && !ruled;
			if (!other && sameLine(h, high, px, full, row, text, table)) {
				if (text) this.teach(this.kinds[kind]!, high);
				return;
			}
			const typed = was < 0 && (n > this.calm || this.kinds[-was]!.px === px || this.passing(n, full)) && !PLAIN_ROW.test(layout.lineText(n));
			if (landed || (!typed && !other && text && rowsIn(h, row, px) > 0 && rowsIn(high, this.rowAtFull, full) > 0)) return;
		}
		if (again && !nearer) return;
		const own = was > 0 && !(text && rowsIn(was, this.rowAtFull, full) > 0), out = text && rowsIn(h, row, px) > 0 && /!\[/.test(layout.lineText(n));
		this.atFull[n] = h > 0 ? (own ? 1 - this.kinds.push({ px: full, h: was, row: 0, high: NaN }) : text && !out ? -kind : UNTOLD) : h;
	}

	private wordsAlone(n: number, layout: LineLayout): boolean {
		for (let k = n; k === n || (k > 0 && Object.is(this.atFull[k], -0)); k--) if (/!\[|\$|`=|```|~~~|</.test(layout.lineText(k))) return false;
		return true;
	}

	private caretIn(n: number, layout: LineLayout): boolean {
		const inside = (k: number): boolean => Object.is(this.atFull[k], -0), words = layout.selected ? blockFrom(layout, n) : 0;
		let a = words || n, b = n;
		while (inside(a - 1)) a--;
		while (inside(b)) b++;
		return (words > 0 || a < b) && !!layout.selected?.(a, b);
	}

	private undressed(n: number, h: number, layout: LineLayout, px = layout.full ?? layout.pxPerWorld): boolean {
		const rows = rowsIn(h, this.rowAtFull, px), text = rows > 0 ? layout.lineText(n) : "", sig = this.sig;
		return !!sig && lookOf(text)[0] === "#" && text.length * sig.charWidth > 0.7 * (rows - 1) * sig.width;
	}

	private oneRow(n: number, h: number, layout: LineLayout): boolean {
		const px = layout.pxPerWorld, text = layout.lineText(n);
		return n < this.codeFrom && rowsIn(h, (layout.row ?? NaN) / px, px) === 1 && lookOf(text) === "" && layout.text?.(n) !== false && this.shortRow(text)
			&& (text === "" || (text[0]! > " " && !(n < layout.lines && /^\s*(=+|-+)\s*$/.test(layout.lineText(n + 1)))));
	}

	private shortRow(text: string): boolean {
		const sig = this.sig, wide = (): number => text.match(/[^a-z\d .,;:!?'"()-]/g)?.length ?? 0;
		return !!sig && sig.charWidth > 0 && ROW_WORDS.test(text) && !text.includes("\t") && (text.length + 2 * wide()) * Math.max(sig.charWidth, sig.fontPx / 2) < 0.7 * Math.min(sig.width, 40 * Math.min(sig.fontPx, 16));
	}

	private firstHigh(n: number, h: number, layout: LineLayout, landed: boolean, px: number): { px: number; h: number } | null {
		const key = this.opensAt(n, layout), had = key ? this.opened.get(key) : undefined;
		if (!key || (landed && !had)) return null;
		const first = had ?? { px, h, line: n, sure: false }, full = layout.full ?? px;
		if (!had) this.opened.set(key, first);
		first.line = n;
		const lined = Math.abs(first.px / full - 1) <= 0.005 && px !== full && n <= this.rested && h > first.h && (h - first.h) * px < (ROW_GAIN + 2) * full;
		if (sameLine(h, first.h, Math.min(px, first.px), full, NaN, false) ? px === full : !landed && !first.sure && !lined) Object.assign(first, { px, h });
		return first;
	}

	private opensAt(n: number, layout: LineLayout): string {
		const callout = /^\s*>/.test(layout.lineText(n));
		if (!callout && !/<\/details>\s*$/i.test(layout.lineText(n))) return "";
		let all = "";
		for (let k = n; k > 0; k--) {
			const text = layout.lineText(k);
			if (callout ? !/^\s*>/.test(text) : text.trim() === "") break;
			all = `${text}\n${all}`;
		}
		return (callout ? /^[\s>]*\[![^\]]*\][+-]/m : /<details/i).test(all) && !GROWS_ALONE.test(all) ? all : "";
	}

	private teach(kind: RowKind, high: number): void {
		if (Number.isNaN(kind.high)) kind.high = high;
		else if (Math.abs(kind.high - high) > ONE_KIND) kind.high = -1;
	}

	private kindOf(n: number, h: number, row: number, layout: LineLayout): number {
		const px = layout.pxPerWorld, look = lookOf(layout.lineText(n)), q = Math.round(h * px * 128), key = (k: number): string => `${px} ${k} ${look}`;
		const known = this.kindAt.get(key(q)) ?? this.kindAt.get(key(q - 1)) ?? this.kindAt.get(key(q + 1));
		if (known !== undefined) return known;
		const at = this.kinds.push({ px, h, row: look[0] === "#" ? NaN : row, high: NaN }) - 1;
		this.kindAt.set(key(q), at);
		return at;
	}

	private rowThere(kind: RowKind): number {
		const right = (row: number): boolean => Math.abs(row - this.rowAtFull) < 0.02 * this.rowAtFull && rowsIn(kind.h, row, kind.px) > 0;
		return (kind.row > 0 ? this.rowsTold.get(kind.px)?.find(right) : undefined) ?? kind.row;
	}

	private highOf(kind: RowKind): number {
		const own = this.rowThere(kind), rows = rowsIn(kind.h, own, kind.px), row = this.rowAtFull, as = (one: number): boolean => Math.abs(kind.h / rows - one) * kind.px < ROW_STEP;
		return rows > 0 ? (Math.abs(own - row) < 0.02 * row ? (as(row) || (this.rowSure && as(own)) ? rows * row : kind.high) : NaN) : kind.high;
	}

	private topsAtFull(n: number, layout: LineLayout, soon: boolean): Float64Array {
		const tops = new Float64Array(n + 1), plain = plainRows(layout);
		tops[1] = this.base;
		for (let k = 1; k < n; k++) {
			if (this.holdsBack(k, layout, soon, plain)) return tops.slice(0, k + 1);
			tops[k + 1] = tops[k]! + this.full(k);
		}
		return tops;
	}

	private full(n: number): number {
		const f = this.atFull[n]!;
		if (!(f < 0)) return f;
		const kind = this.kinds[-f]!, high = this.highOf(kind), own = this.rowThere(kind);
		return !(high > 0) && rowsIn(kind.h, own, kind.px) > 0 && Math.abs(own - this.rowAtFull) < 0.02 * this.rowAtFull ? kind.h : high;
	}

	private holdsBack(n: number, layout: LineLayout, soon = false, plain = plainRows(layout)): boolean {
		const high = this.full(n), fresh = this.asksWords || n > this.calm, text = fresh ? layout.lineText(n) : "";
		return !(high >= 0) || this.reckoned(n, layout, plain) || COMES_LATE.test(text) || (soon && !PLAIN_ROW.test(text) && lookOf(text)[0] !== "#") || ((fresh || !!layout.dressing) && this.undressed(n, high, layout));
	}

	private reckoned(n: number, layout: LineLayout, plain = plainRows(layout)): boolean {
		const kind = this.kinds[-this.atFull[n]!];
		if (!kind || kind.row === 0 || !(Math.abs(kind.px / (layout.full ?? layout.pxPerWorld) - 1) > 0.005)) return false;
		return !(this.highOf(kind) > 0 && rowsIn(kind.h, this.rowThere(kind), kind.px) === 1 && this.shortRow(layout.lineText(n)) && plain(n));
	}

	tieWaits(src: readonly InkStroke[]): boolean {
		const layout = this.editor();
		if (!layout || layout.old || this.window || (this.stuck > 0 && this.stuck <= layout.lines && this.holdsBack(this.stuck, layout, true))) return false;
		const end = layout.lineTop(Math.min(this.pending.to, layout.lines) + 1) / layout.pxPerWorld;
		return src.some((s) => s.lineAnchor?.width !== this.sig?.width && s.bbox.y < end && this.follow.offsetOf(s.id) === undefined);
	}

	waitsBelow(path: string, src: readonly InkStroke[], stop = 0): boolean {
		this.own(path);
		const layout = this.layout();
		if (!layout) return false;
		const read = Math.min(this.asked, layout.lines), end = read > 0 ? this.trueTop(read + 1) : -Infinity, to = stop > 0 ? layout.lineTop(stop) / layout.pxPerWorld : Infinity;
		const free = src.filter((s) => this.follow.offsetOf(s.id) === undefined);
		return free.some((s) => !s.lineAnchor && s.bbox.y < to && shownWorld(layout, s.bbox.y + s.bbox.height) > end) && free.every((s) => !s.lineAnchor || this.honoured(s, s.lineAnchor, layout) !== null);
	}

	private waitsFrom(src: readonly InkStroke[], layout: LineLayout, end: number, untold: boolean): number {
		const free = src.filter((s) => this.follow.offsetOf(s.id) === undefined && (!s.lineAnchor || this.honoured(s, s.lineAnchor, layout) === null));
		let from = free.reduce((y, s) => (shownWorld(layout, anchorHeight(s)) < end ? y : Math.min(y, s.bbox.y)), Infinity);
		if (from === Infinity) return from;
		if (untold) return -Infinity;
		const foot = (s: InkStroke): number => s.bbox.y + s.bbox.height, apart = 1.5 * this.sig!.fontPx;
		for (const s of free.sort((a, b) => foot(b) - foot(a))) {
			if (foot(s) < from - apart) break;
			from = Math.min(from, s.bbox.y);
		}
		return from;
	}

	asked = 0;
	doubt = Infinity;
	booked: LineRange[] = [];
	booking = false;
	book(from: number, to: number): void {
		for (let n = from; n <= to; n++) if (!this.marked[n]) {
			const r = this.booked.at(-1);
			if (r?.to === n - 1) r.to = n;
			else this.booked.push({ from: n, to: n });
		}
		this.booked.sort((a, b) => a.from - b.from);
	}
	private unbook(from: number, to: number): void {
		if (this.booked.length === 0) return;
		this.booked = this.booked.flatMap((r) => [{ from: r.from, to: Math.min(r.to, from - 1) }, { from: Math.max(r.from, to + 1), to: r.to }]).filter((r) => r.from <= r.to);
		if (this.booked.length === 0) this.halt = 0;
	}
	heightOn(n: number): number {
		return this.marked[n] ? this.heights[n]! : NaN;
	}
	topOn(n: number): number {
		return this.trueTop(n);
	}
	plainOn(from: number, to: number): boolean {
		const layout = this.editor();
		for (let n = from; layout && n <= Math.min(to, this.measured); n++) if (this.undressed(n, this.heights[n]!, layout)) return true;
		return false;
	}

	private stopAbove(n: number): void {
		this.asked = Math.min(this.asked, n - 1);
		this.measured = Math.min(this.measured, n - 1);
		this.passed = Math.min(this.passed, n - 1);
		this.calm = Math.min(this.calm, n - 1);
	}

	halt = 0;
	haltAt(n: number): void {
		this.halt = n;
		if (n > 0) this.stopAbove(n);
	}

	private grow(): number {
		if (Number.isFinite(this.base)) {
			let m = this.measured;
			while (m < this.hiLine && this.marked[m + 1] && m + 1 !== this.halt) m++;
			this.measured = m;
		}
		return this.measured;
	}

	get markable(): boolean {
		return (this.pending.from <= this.measured + 1 && this.pending.to > this.measured && this.measured + 1 !== this.halt) || this.booked.some((r) => r.from <= this.pending.to && r.to >= this.pending.from);
	}

	private trueTop(n: number): number {
		const tops = this.trueTops;
		if (this.topsGood < 1) {
			tops[1] = this.base;
			this.topsGood = 1;
		}
		for (let k = this.topsGood; k < n; k++) tops[k + 1] = tops[k]! + this.heights[k]!;
		if (n > this.topsGood) this.topsGood = n;
		return tops[n]!;
	}

	get measuredThrough(): number {
		return this.measured;
	}

	measuredFor(path: string): number {
		this.own(path);
		return this.measured;
	}

	get standsStill(): boolean {
		const layout = this.editor();
		return !!layout && !this.landed(layout.pxPerWorld);
	}

	get unseeded(): boolean {
		return this.validCount === 0;
	}

	retake(path: string, strokes: readonly InkStroke[], dys: readonly number[] | undefined, src: readonly InkStroke[],
		step?: Map<string, StepLine>, was?: (s: InkStroke, i: number) => number, zoomed = false): void {
		if (step && !was && !undoneSteps.delete(step)) undoneSteps.add(step);
		this.own(path);
		const sig = this.sig, layout = this.layout();
		if (!sig || !layout) return;
		if (dys) this.oversEpoch = -1;
		const drop = was && zoomed ? this.dropRides(strokes, was, layout, sig) : null;
		const moved = was ? strokes.filter((s) => this.follow.offsetOf(s.id) === undefined) : [], shown = moved.map((s) => this.shownOf(s)), px = layout.pxPerWorld;
		const under = (shownPx(layout, shown.reduce((y, s) => Math.min(y, s.bbox.y), Infinity) * px) - layout.lineTop(layout.lines + 1)) / px;
		const byText = !!was && (under < 0 || ((under < 1.5 * sig.fontPx || moved.every((s) => leftBare.has(s))) && !this.besideUntied(path, shown, src, true))) &&
			moved.every((s) => !s.lineAnchor || this.honoured(s, s.lineAnchor, layout) !== null);
		let took = false, given = false;
		const stood = was && step ? new Map<string, InkStroke[]>() : null;
		for (const [i, s] of strokes.entries()) {
			const old = s.lineAnchor, free = !dys && this.follow.offsetOf(s.id) === undefined, off = free && !!old && !underRatio(old, sig);
			const lone = byText && free && !old;
			const end = free && !was ? step?.get(s.id) : undefined, laid = free && drop;
			const back = end && (end.laid || (zoomed && off)) ? end.ends.find((e) => this.keptHolds(s, e, layout, end.lines !== layout.lines)) : undefined;
			if (end?.bare && (end.bare.on || !back)) {
				end.bare.on = false;
				delete s.lineAnchor;
				for (const h of new Set([this, ...(this.peers ?? []), ...(holdersOf.get(src) ?? [])])) h.dropDy(s);
				took = given = true;
				continue;
			}
			if (end?.bare) end.bare.on = true;
			const held = !dys && old ? this.honoured(s, old, layout) : null, memo = this.dys.get(s);
			const dy = dys ? dys[i]! : (held !== null && free && memo?.epoch === this.epoch ? memo.dy : held) ?? (back || laid || lone ? 0 : null);
			if (dy === null) continue;
			if (end && !back && this.standsAgain(s, step!, layout)) {
				took = given = true;
				continue;
			}
			const line = laid ? laid.line || (old && !off && oneLine.has(keptBefore(old)) ? old.line : 0) : 0;
			let a: LineAnchor | null = back ? { ...back } : this.take(s, layout, sig, dy, line);
			if (!a) continue;
			a.above = this.above(a.line, layout);
			this.alike(a);
			if (laid) {
				const rides = laid.rides(s, i, dy);
				const at = off && (!laid.line || this.peers?.some((h) => h !== this && underRatio(old, h.sig))) ? rides.findIndex((r) => underRatio(old, { ...r, charWidth: sig.charWidth })) : -1;
				if (at >= 0) a = { ...rides.splice(at, 1, this.whole(a, layout))[0]! };
				a.kept = rides;
				if (line) oneLine.set(rides, rides);
			}
			if (was && old && free) {
				const y = was(s, i), had = keptBefore(old), kept = had.every((e) => Math.abs(e.y - y) <= Y_SLACK) ? had : [];
				step?.set(s.id, { ends: [{ ...this.whole(old, layout), y, ...(kept.length > 0 && { kept }) }, { ...a, above: a.above! }], laid: !!laid, lines: layout.lines });
				if (!laid) stood?.set(s.id, [this.stands(s, y, layout)]);
			}
			if (lone) step?.set(s.id, { ends: [{ ...a, above: a.above! }], laid: true, lines: layout.lines, bare: { on: true } });
			s.lineAnchor = a;
			this.vouch(s);
			this.stamp(s);
			placedAt.set(s, changeCount);
			this.setDy(s, this.epoch, back ? this.read(s, a, layout) : dy);
			if (dys || back || laid || lone) {
				for (const h of this.peers ?? []) if (h !== this) h.dropDy(s);
				const listed = holdersOf.get(src);
				if (listed && listed !== this.peers) for (const h of listed) if (h !== this) h.dropDy(s);
			}
			took = true;
			given ||= !!(back || laid || lone);
		}
		if (stood?.size) this.keepStep(step!, stood, strokes, layout);
		if (took && this.anchored) this.anchored.stale = true;
		const peers = this.peers;
		if (took && peers && peers.length > 1) for (const h of peers) if (h !== this && h.anchored) h.anchored.stale = true;
		const held = holdersOf.get(src);
		if (took && held && held !== peers) for (const h of held) if (h !== this && h.anchored) h.anchored.stale = true;
		if (given) for (const h of new Set([this, ...(peers ?? []), ...(held ?? [])])) h.free = null;
	}

	private get panes(): Iterable<LineAnchors> {
		return new Set([this, ...(this.peers ?? [])]);
	}

	private *away(): Iterable<InkStroke> {
		yield* this.gone.values();
		yield* this.stoodIns();
	}

	private *stoodIns(): Iterable<InkStroke> {
		for (const stood of this.steps.values()) for (const both of stood.values()) yield* both;
	}

	private stands(s: InkStroke, y: number, layout: LineLayout): InkStroke {
		const t: InkStroke = { ...s, id: `${s.id} stood`, points: [], bbox: { ...s.bbox, y } };
		this.tieAs(t, s, layout);
		return t;
	}

	private keepStep(step: ReadonlyMap<string, StepLine>, stood: Map<string, InkStroke[]>, strokes: readonly InkStroke[], layout: LineLayout): void {
		for (const s of strokes) stood.get(s.id)?.push(this.stands(s, s.bbox.y, layout));
		for (const h of this.panes) {
			h.steps.set(step, stood);
			let ink = 0;
			for (const e of h.steps.values()) ink += e.size;
			for (const [old, e] of h.steps) {
				if (ink <= STEP_INK_CAP || old === step) break;
				ink -= e.size;
				h.steps.delete(old);
			}
		}
	}

	private standsAgain(s: InkStroke, step: ReadonlyMap<string, StepLine>, layout: LineLayout): boolean {
		const t = this.steps.get(step)?.get(s.id)?.[undoneSteps.has(step) ? 0 : 1];
		if (!t || Math.abs(s.bbox.y - t.bbox.y) > Y_SLACK || this.honoured(t, t.lineAnchor!, layout) === null) return false;
		this.tieAs(s, t, layout);
		return true;
	}

	private tieAs(s: InkStroke, from: InkStroke, layout: LineLayout): void {
		const of = from.lineAnchor!, a: LineAnchor = { ...ownAnchor(of), y: s.bbox.y, above: this.above(of.line, layout) }, wait = this.boxLater.get(of), held = this.boxLaterHeld.get(of);
		if (wait !== undefined) this.boxLater.set(a, wait);
		if (held !== undefined) this.boxLaterHeld.set(a, held);
		s.lineAnchor = a;
		this.vouch(s);
		this.stamp(s);
		byPlace.set(s, byPlace.get(from) ?? NaN);
		const placed = placedAt.get(from);
		if (placed === undefined) placedAt.delete(s);
		else placedAt.set(s, placed);
		for (const h of this.panes) {
			const memo = h.dys.get(from);
			if (memo) h.setDy(s, memo.epoch, memo.dy);
			else h.dropDy(s);
		}
	}

	private whole(a: LineAnchor, layout: LineLayout): KeptAnchor {
		return { ...ownAnchor(a), above: a.above ?? (a.line >= 1 && a.line <= layout.lines ? this.above(a.line, layout) : 0) };
	}

	private alike(a: LineAnchor): void {
		(a.kept && oneLine.get(a.kept))?.forEach((k, i, all) => void (all[i] = { ...ownAnchor(a), above: a.above ?? k.above, width: k.width, fontPx: k.fontPx }));
	}

	private dropRides(strokes: readonly InkStroke[], was: (s: InkStroke, i: number) => number, layout: LineLayout,
		sig: LineSignature): { line: number; rides: (s: InkStroke, i: number, dy: number) => KeptAnchor[] } | null {
		const same = (a: KeptAnchor, b: KeptAnchor): boolean => underRatio(a, { ...b, charWidth: sig.charWidth });
		const had: KeptAnchor[][] = [], rides: KeptAnchor[] = [], tops: number[] = [];
		let top = Infinity, low = -Infinity, by = 0, home: readonly KeptAnchor[] = [];
		for (const [i, s] of strokes.entries()) {
			const own: KeptAnchor[] = [], a = s.lineAnchor, y = was(s, i);
			had.push(own);
			if (this.follow.offsetOf(s.id) !== undefined) continue;
			const h = anchorHeight(s) + ((a && this.honoured(s, a, layout)) ?? 0);
			tops.push(h);
			low = Math.max(low, h, h - s.bbox.y + y);
			if (h < top) {
				top = h;
				by = s.bbox.y - y;
				home = own;
			}
			if (a) own.push(...[{ ...this.whole(a, layout), y }, ...keptBefore(a)].filter((e) => !underRatio(e, sig) && Math.abs(e.y - y) <= Y_SLACK));
			for (const e of own) if (!rides.some((r) => same(r, e))) rides.push(e);
		}
		if (rides.length === 0) return null;
		if (rides.length > KEPT_ANCHORS_MAX) rides.splice(1, rides.length - KEPT_ANCHORS_MAX);
		const px = layout.pxPerWorld, over = (h: number): number => this.lineAt(shownPx(layout, h * px), layout), line = over(top), from = over(top - by);
		const row = (): boolean => tops.every((h) => h - top < sig.fontPx) && 2 * tops.filter((h) => over(h) === line).length > tops.length;
		const slip = line !== from && Math.abs(by) <= sig.fontPx && home.length > 0 && home.every((e) => e.line !== from && e.line !== line);
		const on = slip || (line === from && (Math.abs(by) <= 2 * sig.fontPx || (line !== over(low) && !row()))) ? null : { line, top: this.top(line, layout) / px, key: this.key(line, layout), above: this.above(line, layout) };
		return { line: on ? line : 0, rides: (s, i, dy) => rides.map((r) => {
			const own = on ? undefined : had[i]!.find((e) => same(e, r));
			return { ...(own ?? { ...r, ...on, top: (on ?? r).top - dy }), y: s.bbox.y };
		}) };
	}

	anchorMeasured(path: string, src: readonly InkStroke[], home = true, soon = false): number {
		this.own(path);
		this.waitsForRest = false;
		const sig = this.sig, layout = this.layout();
		if (!sig || !layout) return 0;
		if (soon && (home || this.window || this.unread || layout.old || !this.mixed || this.landed(layout.pxPerWorld))) return 0;
		this.markPending();
		if (this.window) {
			if (this.closeRead(layout)) this.readAgain(this.anchoredIn(src), layout);
			if (this.window) return 0;
		}
		const back = home && !soon && this.turns > 0 && this.forgotAt >= 0 && (this.mixed || this.forgotAt !== this.turns) && this.lineless(src);
		if (back) this.settleHome(layout);
		if (this.measured < 1) return 0;
		if (!soon) for (const b of this.opened.values()) b.sure ||= b.line >= this.fresh.from && b.line <= this.fresh.to;
		if (home) for (let n = this.fresh.from; n <= this.fresh.to; n++) if (this.passing(n, layout.full ?? layout.pxPerWorld) && !layout.selected?.(n, n)) this.atFull[n] = this.full(n);
		this.passed = this.measured;
		this.anchoredIn(src);
		let through = Math.min(this.measured, layout.lines);
		if (back) for (let n = 1; n <= through; n++) if (this.marked[n]! < 0) through = n - 1;
		const from = layout.bodyFrom ?? 1;
		const below = this.trueTop(through + 1);
		let took = 0, moved = false, most = 0, onRow = 0, unjudged = Infinity;
		if (home && !soon && this.mixed && !this.asksWords && this.calm >= through && this.readHome(through, layout)) this.mixed = false;
		const atFull = this.mixed ? this.topsAtFull(through + 1, layout, soon) : null, stop = atFull && atFull.length - 2 < through ? atFull.at(-1)! : Infinity;
		this.calm = soon ? Math.max(this.calm, atFull!.length - 2) : through;
		if (!soon && !this.booking) this.wordsAgain = false;
		if (home && !soon) this.rested = through;
		this.stuck = stop < Infinity ? atFull!.length - 1 : 0;
		this.waitsForRest = this.stuck > 0 && ((this.full(this.stuck) >= 0 && !this.reckoned(this.stuck, layout)) || (home && this.readHome(through, layout)));
		const waits = home || !atFull ? Infinity : this.waitsFrom(src, layout, atFull.at(-1)!, stop < Infinity);
		let end = home && atFull && through === layout.lines ? below : Infinity, unfolded = false;
		const underText = (y: number): boolean => {
			for (let n = from; !unfolded && n <= through; n++) if (layout.hidden?.(n) && this.full(n) > 0) end += this.full(n);
			unfolded = true;
			return !(y < end);
		};
		for (const s of src) {
			const old = s.lineAnchor;
			if (soon && this.follow.offsetOf(s.id) !== undefined) continue;
			const held = old ? this.honoured(s, old, layout) : null;
			if (soon && held !== null) continue;
			if (old && held === null && !underRatio(old, this.sig) && this.peers && this.peers.length > 1 && this.peers.some((h) => underRatio(old, h.sig))) continue;
			if (old && held !== null && carriedOf.get(s) !== old) {
				if (old.above === undefined && !this.laterSet.has(s)) old.above = this.above(old.line, layout);
				const onto = home || old.line >= this.retieFrom ? this.ontoRow(s, old, held, layout, through, below) : false;
				if (onto) onRow++;
				else if (onto === null && old.line >= this.retieFrom) unjudged = Math.min(unjudged, old.line);
				continue;
			}
			const g = this.follow.offsetOf(s.id);
			if (g === null) continue;
			if (old && held === null && g === undefined && this.restore(s, layout)) {
				const dy = this.read(s, s.lineAnchor!, layout);
				this.setDy(s, this.epoch, dy);
				if (dy !== 0) moved = true;
				most = Math.max(most, Math.abs(dy));
				continue;
			}
			const gdy = g?.dy ?? 0, shownY = shownWorld(layout, anchorHeight(s) + gdy);
			if (g === undefined && (s.bbox.y >= waits || (!(shownY < end) && underText(shownY)))) continue;
			const tops = g === undefined ? atFull : null, last = tops ? tops.length - 2 : through;
			const topOf = (n: number): number => (tops ? tops[n]! : this.trueTop(n));
			if (!(shownY < topOf(last + 1)) || last < from) continue;
			const line = lineUnder(shownY, last, topOf, from);
			if (held === null && g === undefined && (old || !this.booking) && (this.booked[0]?.from ?? Infinity) <= line) continue;
			const a: LineAnchor = { line, top: topOf(line) + this.over(s, line, layout) - gdy, y: s.bbox.y, key: this.key(line, layout), width: sig.width, fontPx: sig.fontPx };
			a.above = this.above(line, layout);
			const kept = old && g === undefined ? this.keptAfter(s, old, layout) : undefined;
			if (kept) a.kept = kept;
			s.lineAnchor = a;
			this.vouch(s);
			this.stamp(s);
			took++;
			if (g !== undefined) continue;
			const dy = this.read(s, a, layout);
			this.setDy(s, this.epoch, dy);
			if (dy !== 0) moved = true;
			most = Math.max(most, Math.abs(dy));
		}
		if (home && this.retieFrom <= through) this.retieFrom = Math.max(this.retieFrom, Math.min(through + 1, unjudged));
		const changed = took + onRow > 0;
		if (changed && this.anchored) this.anchored.stale = true;
		const peers = this.peers;
		if (changed && peers && peers.length > 1) for (const h of peers) if (h !== this && h.anchored) h.anchored.stale = true;
		if (moved) {
			this.generation++;
			this.stepBound += most;
			this.stepSeen = true;
		}
		return took;
	}

	retakeMembers(path: string, src: readonly InkStroke[], before: FollowSnapshot): number {
		const follow = this.follow, members = follow.memberMap;
		if (members.size === 0) return 0;
		let moved: Set<string> | null = null;
		for (const [id, was] of before.offsets) {
			const now = follow.groupOffset(id);
			if (now && (!was || was.dy !== now.dy)) (moved ??= new Set()).add(id);
		}
		if (!moved) return 0;
		this.own(path);
		const sig = this.sig, layout = this.layout();
		if (!sig || !layout) return 0;
		const through = this.window ? 0 : Math.min(this.measured, layout.lines), from = layout.bodyFrom ?? 1;
		const below = through >= from ? this.trueTop(through + 1) : -Infinity;
		let changed = false, cleared = 0;
		const retake = (s: InkStroke, old: LineAnchor, id: string): void => {
			const gdy = follow.groupOffset(id)!.dy, shownY = shownWorld(layout, anchorHeight(s) + gdy);
			if (carriedOf.get(s) === old && !(shownY < below)) {
				this.current(s);
				if (this.vouched.has(s) && !this.boxLater.has(old) && old.line >= from) return;
			}
			const dy = this.honoured(s, old, layout);
			if (dy === null || Math.abs(dy - gdy) < SAME_DY) return;
			changed = true;
			if (!(shownY < below)) {
				const a: LineAnchor = { ...ownAnchor(old), top: old.top - (liftOf.get(old) ?? 0) };
				const box = this.boxLater.get(old);
				if (box !== undefined) this.boxLater.set(a, box);
				const atTake = this.boxLaterHeld.get(old);
				if (atTake !== undefined) this.boxLaterHeld.set(a, atTake + (liftOf.get(old) ?? 0));
				s.lineAnchor = a;
				carriedOf.set(s, a);
				this.stamp(s);
				cleared++;
				return;
			}
			const line = lineUnder(shownY, through, (n) => this.trueTop(n), from);
			const a: LineAnchor = { line, top: this.trueTop(line) + this.over(s, line, layout) - gdy, y: s.bbox.y, key: this.key(line, layout), width: sig.width, fontPx: sig.fontPx };
			a.above = this.above(line, layout);
			s.lineAnchor = a;
			this.vouch(s);
			this.stamp(s);
		};
		const movedIds = moved;
		const byId = (p: IdPlaces): [InkStroke, string][] | null => {
			const found: [InkStroke, string][] = [];
			for (const r of follow.groups()) {
				if (!movedIds.has(r.id)) continue;
				for (const sid of r.strokeIds) {
					if (members.get(sid) !== r.id) continue;
					const i = p.at.get(sid), s = i === undefined ? undefined : src[i];
					if (!s) continue;
					if (s.id !== sid) return null;
					found.push([s, r.id]);
				}
			}
			return found;
		};
		let places = freshIdPlaces(src), found = places ? byId(places) : null;
		if (places && !found) {
			places = idPlaces(src);
			found = places.at.size === src.length ? byId(places) : null;
		}
		if (found) {
			for (const [s, id] of found) {
				const old = s.lineAnchor;
				if (old) retake(s, old, id);
			}
		} else {
			for (const s of src) {
				const old = s.lineAnchor, id = old ? members.get(s.id) : undefined;
				if (old && id !== undefined && moved.has(id)) retake(s, old, id);
			}
		}
		const rec = this.anchored;
		if (changed && rec) {
			if (!rec.stale && rec.src === src && rec.len === src.length && rec.ink === inkRevision() && this.heldSrc === src) {
				const list: InkStroke[] = [], at: number[] = [], carried: InkStroke[] = [];
				let top: InkStroke | null = null, bottom: InkStroke | null = null;
				let probeTop: InkStroke | null = null, probeBottom: InkStroke | null = null;
				for (let i = 0; i < rec.list.length; i++) {
					const s = rec.list[i]!, l = s.lineAnchor;
					if (!l) continue;
					list.push(s);
					at.push(rec.at[i]!);
					if (!top || l.line < top.lineAnchor!.line) top = s;
					if (!bottom || l.line > bottom.lineAnchor!.line) bottom = s;
					if (shownByGroup(s, members)) carried.push(s);
					else {
						if (!probeTop || l.line < probeTop.lineAnchor!.line) probeTop = s;
						if (!probeBottom || l.line > probeBottom.lineAnchor!.line) probeBottom = s;
					}
				}
				this.anchored = { src, len: rec.len, ink: rec.ink, list, at, top, bottom, probeTop, probeBottom, carried, stale: false };
			} else rec.stale = true;
		}
		const peers = this.peers;
		if (changed && peers && peers.length > 1) for (const h of peers) if (h !== this && h.anchored) h.anchored.stale = true;
		const held = holdersOf.get(src);
		if (changed && held && held !== peers) for (const h of held) if (h !== this && h.anchored) h.anchored.stale = true;
		return cleared;
	}

	dyOf(s: InkStroke): number {
		const g = this.follow.offsetOf(s.id);
		if (g !== undefined) return g?.dy ?? 0;
		const a = s.lineAnchor;
		if (!a) return 0;
		const memo = this.dys.get(s);
		if (memo && memo.epoch === this.epoch) return memo.dy;
		const layout = this.layout();
		const dy = layout ? this.read(s, a, layout) : 0;
		this.setDy(s, this.epoch, dy);
		return dy;
	}

	private setDy(s: InkStroke, epoch: number, dy: number): void {
		this.dys.set(s, { epoch, dy });
		if (dy !== 0 && epoch === this.epoch) this.corrected.add(s);
		else if (dy === 0 && epoch === this.epoch) this.corrected.delete(s);
		else this.unsure.add(s);
	}

	private dropDy(s: InkStroke): void {
		this.dys.delete(s);
		this.corrected.delete(s);
		this.unsure.add(s);
	}

	private read(s: InkStroke, a: LineAnchor, layout: LineLayout): number {
		if (a === s.lineAnchor && a.kept && this.restore(s, layout)) a = s.lineAnchor!;
		return this.honoured(s, a, layout) ?? 0;
	}

	private keptAfter(s: InkStroke, old: LineAnchor, layout: LineLayout): readonly KeptAnchor[] | undefined {
		const sig = this.sig;
		if (!sig || underRatio(old, sig) || this.follow.offsetOf(s.id) !== undefined || this.boxLater.has(old)) return undefined;
		if (!Number.isInteger(old.line) || old.line < 1 || old.line > layout.lines) return undefined;
		const above = old.above ?? (this.laterSet.has(s) ? this.above(old.line, layout) : undefined);
		if (above === undefined) return undefined;
		const list = [{ ...ownAnchor(old), above }, ...(old.kept ?? [])].filter((e) => !underRatio(e, sig));
		return list.length > KEPT_ANCHORS_MAX ? [...list.slice(0, KEPT_ANCHORS_MAX - 1), list[list.length - 1]!] : list;
	}

	private restore(s: InkStroke, layout: LineLayout): boolean {
		const sig = this.sig;
		if (!sig || this.window || this.follow.offsetOf(s.id) !== undefined) return false;
		this.current(s);
		const live = s.lineAnchor;
		if (!live?.kept || underRatio(live, sig)) return false;
		const at = live.kept.find((e) => underRatio(e, sig));
		if (!at) return false;
		const peers = this.peers;
		if (peers && peers.length > 1 && peers.some((h) => h !== this && underRatio(live, h.sig))) return false;
		const rest = live.kept.filter((e) => !underRatio(e, sig));
		if (!this.keptHolds(s, at, layout)) {
			if (rest.length > 0) live.kept = rest;
			else delete live.kept;
			return false;
		}
		const back = this.keptAfter(s, live, layout);
		const a: LineAnchor = ownAnchor(at);
		const list = back ?? rest;
		if (list.length > 0) a.kept = list;
		s.lineAnchor = a;
		this.vouch(s);
		this.stamp(s);
		if (this.anchored) this.anchored.stale = true;
		if (peers && peers.length > 1) for (const h of peers) if (h !== this && h.anchored) h.anchored.stale = true;
		return true;
	}

	private keptHolds(s: InkStroke, e: KeptAnchor, layout: LineLayout, above = true): boolean {
		if (!Number.isInteger(e.line) || e.line < (layout.bodyFrom ?? 1) || e.line > layout.lines || Math.abs(e.y - s.bbox.y) > Y_SLACK) return false;
		if (this.key(e.line, layout) !== e.key || (above && this.above(e.line, layout) !== e.above)) return false;
		const dy = this.top(e.line, layout) / layout.pxPerWorld - e.top;
		return Number.isFinite(dy) && Math.abs(dy) <= MAX_LINE_CORRECTION;
	}

	private honoured(s: InkStroke, a: LineAnchor, layout: LineLayout): number | null {
		this.current(s);
		if (!underRatio(a, this.sig) || !Number.isInteger(a.line) || a.line < 1 || a.line > layout.lines ||
			Math.abs(a.y - s.bbox.y) > Y_SLACK) return null;
		if (this.key(a.line, layout) !== a.key) return null;
		if (!this.vouched.has(s)) {
			if (a.above !== undefined && !this.peerVouched(s) && a.above !== this.above(a.line, layout)) return null;
			this.vouch(s);
		}
		if (a.line < (layout.bodyFrom ?? 1)) this.ontoBody(s, a, layout);
		const over = this.over(s, a.line, layout);
		const takenIn = this.boxLater.get(a);
		if (takenIn !== undefined && this.boxTops.has(a.line)) {
			const same = takenIn !== BOX_HELD && this.boxReadEpoch.get(a.line) === takenIn &&
				this.boxReadLayout.get(a.line) === this.layoutUpdates;
			const map = layout.lineTop(a.line) / layout.pxPerWorld, held = map + over - a.top, atTake = this.boxLaterHeld.get(a);
			const offTake = atTake !== undefined &&
				!(Math.abs(held - atTake) < SAME_DY && Math.abs((this.boxMaps.get(a.line) ?? NaN) - map) < SAME_DY);
			if (!same && (!this.boxSettled.has(a.line) || offTake)) {
				if (takenIn !== BOX_HELD) this.boxLater.set(a, BOX_HELD);
				this.boxHeld.add(s);
				if (!Number.isFinite(held) || Math.abs(held) > MAX_LINE_CORRECTION) return null;
				return Math.abs(held) < SAME_DY ? 0 : held;
			}
			this.boxLater.delete(a);
			const move = (this.top(a.line, layout) - layout.lineTop(a.line)) / layout.pxPerWorld;
			a.top += move;
			this.alike(a);
			if (Math.abs(move) >= SAME_DY) this.boxTopMoved = true;
		}
		const dy = this.top(a.line, layout) / layout.pxPerWorld + over - a.top;
		if (!Number.isFinite(dy) || Math.abs(dy) > MAX_LINE_CORRECTION) return null;
		return Math.abs(dy) < SAME_DY ? 0 : dy;
	}

	private ontoBody(s: InkStroke, a: LineAnchor, layout: LineLayout): void {
		const from = layout.bodyFrom ?? 1;
		a.line = from;
		a.key = this.key(from, layout);
		this.hashLater(s);
		if (this.anchored) this.anchored.stale = true;
	}

	private top(n: number, layout: LineLayout): number {
		if (this.topsEpoch !== this.layoutEpoch) {
			this.tops.clear();
			this.topsEpoch = this.layoutEpoch;
		}
		let top = this.tops.get(n);
		if (top === undefined) {
			const map = layout.lineTop(n), box = this.boxTops.get(n);
			if (box === undefined) top = map;
			else {
				top = this.boxTop(n, box, map, layout.pxPerWorld, this.boxDrawn.has(n));
				if (top !== map) this.boxAnswered.add(n);
			}
			this.tops.set(n, top);
		}
		return top;
	}

	private boxTop(n: number, box: number, map: number, px: number, drawn: boolean): number {
		if (Math.abs(box * px - map) <= BOX_AGREE_PX) return map;
		if (!drawn) {
			const at = this.boxMaps.get(n);
			if (at === undefined || !(Math.abs(at * px - map) <= BOX_AGREE_PX)) return map;
		}
		return box * px;
	}

	private over(s: InkStroke, n: number, layout: LineLayout): number {
		return layout.blocksOver && this.attached(s) ? this.blocksOver(n, layout) / layout.pxPerWorld : 0;
	}

	private attached(s: InkStroke): boolean {
		const map = this.follow.memberMap;
		if (!map.has(s.id)) return false;
		if (this.inText?.map !== map) this.inText = { map, ids: attachmentMembership(this.follow.attachments) };
		return this.inText.ids.has(s.id);
	}

	private blocksOver(n: number, layout: LineLayout): number {
		if (this.oversEpoch !== this.layoutEpoch) {
			this.overs.clear();
			this.oversEpoch = this.layoutEpoch;
		}
		let h = this.overs.get(n);
		if (h === undefined) this.overs.set(n, (h = layout.blocksOver?.(n) ?? 0));
		return h;
	}

	private key(n: number, layout: LineLayout): number {
		let key = this.keys.get(n);
		if (key === undefined) {
			key = lineKey(layout.lineText(n));
			this.keys.set(n, key);
		}
		return key;
	}

	private lineAt(h: number, layout: LineLayout): number {
		return lineUnder(h, layout.lines, (n) => this.top(n, layout), layout.bodyFrom);
	}

	private take(s: InkStroke, layout: LineLayout, sig: LineSignature, dy: number, at = 0): LineAnchor | null {
		const px = layout.pxPerWorld, h = anchorHeight(s);
		if (!(px > 0) || layout.lines < 1 || !Number.isFinite(s.bbox.y) || !Number.isFinite(h)) return null;
		const line = at || this.lineAt(shownPx(layout, (h + dy) * px), layout);
		const over = this.over(s, line, layout);
		const a: LineAnchor = { line, top: this.top(line, layout) / px + over - dy, y: s.bbox.y, key: this.key(line, layout), width: sig.width, fontPx: sig.fontPx };
		if (this.boxTops.size > 0 && !this.boxTops.has(line)) {
			this.boxLater.set(a, this.layoutEpoch);
			this.boxLaterHeld.set(a, layout.lineTop(line) / px + over - a.top);
		}
		return a;
	}

	private ontoRow(s: InkStroke, a: LineAnchor, dy: number, layout: LineLayout, through: number, below: number): boolean | null {
		const px = layout.pxPerWorld, h = anchorHeight(s) + dy;
		if (s.tool !== "highlighter" || !(px > 0) || !Number.isFinite(h) || a.line > through) return false;
		if (this.boxLater.has(a)) return null;
		const off = (n: number): number => this.top(n, layout) / px - this.trueTop(n), at = shownWorld(layout, h) - off(a.line);
		const line = lineUnder(at, through, (n) => this.trueTop(n), layout.bodyFrom);
		if (!(at < below)) return through < layout.lines ? null : false;
		if (line === a.line) return false;
		if (!(Math.abs(off(line) - off(a.line)) < SAME_DY) || (layout.hidden?.(a.line) && byPlace.get(s) !== a.key)) return null;
		a.line = line;
		a.top = this.top(line, layout) / px + this.over(s, line, layout) - dy;
		a.key = this.key(line, layout);
		a.above = this.above(line, layout);
		return true;
	}

	shownOf(s: InkStroke): InkStroke {
		const g = this.follow.shown(s);
		if (g !== undefined) return g ?? s;
		const dy = this.dyOf(s);
		if (dy === 0) return s;
		const rev = strokeRev(s), c = this.copies.get(s);
		if (c && c.dy === dy && c.rev === rev) return c.copy;
		const copy = shiftedStroke(s, dy);
		this.copies.set(s, { dy, rev, copy });
		return copy;
	}

	strokesFor(path: string, src: readonly InkStroke[]): readonly InkStroke[] {
		this.own(path);
		const ink = inkRevision(), v = this.shown, fgen = this.follow.generation, n = this.strokesForCounts;
		n.calls++;
		if (v && v.path === path && v.src === src && v.len === src.length && v.ink === ink && v.gen === this.generation && v.fgen === fgen) {
			n.held++;
			return v.out;
		}
		if (!v || v.path !== path) n.missPath++;
		else if (v.src !== src || v.len !== src.length) n.missList++;
		else if (v.ink !== ink) n.missInk++;
		else if (v.gen !== this.generation) n.missGen++;
		else n.missFollow++;
		const anchored = this.anchoredIn(src), at = this.anchored!.at;
		let own = v && v.path === path && v.src === src && v.gen === this.generation && v.fgen === fgen && v.out === v.own ? v.own : null;
		const map = this.follow.memberMap, len = src.length, idx: number[] = [], obj: (InkStroke | null)[] = [];
		let byId: Map<string, number> | null = null, pends = false;
		if (this.wholeAt !== this.epoch) {
			n.fullReads++;
			for (let k = 0; k < anchored.length; k++) {
				const s = anchored[k]!;
				n.visited++;
				if (map.has(s.id) || this.dyOf(s) === 0) continue;
				n.shownOf++;
				idx.push(at[k]!);
				obj.push(this.shownOf(s));
			}
			this.unsure.clear();
			this.wholeAt = this.epoch;
		} else {
			for (const s of this.unsure) {
				n.visited++;
				if (s.lineAnchor && !map.has(s.id)) this.dyOf(s);
			}
			this.unsure.clear();
			let atOf: Map<InkStroke, number> | null = null;
			for (const s of this.corrected) {
				n.visited++;
				if (map.has(s.id)) continue;
				let i = this.correctedAt.get(s);
				if (i === undefined || src[i] !== s) {
					n.lookups++;
					if (!atOf) {
						atOf = new Map();
						for (let k = 0; k < anchored.length; k++) atOf.set(anchored[k]!, at[k]!);
					}
					i = atOf.get(s);
					if (i === undefined) {
						this.corrected.delete(s);
						this.correctedAt.delete(s);
						continue;
					}
					this.correctedAt.set(s, i);
				}
				if (this.dyOf(s) === 0) continue;
				n.shownOf++;
				idx.push(i);
				obj.push(this.shownOf(s));
			}
		}
		for (const id of map.keys()) {
			n.visited++;
			let i = this.memberAt.get(id);
			if (i === undefined || src[i]?.id !== id) {
				n.lookups++;
				if (!byId) {
					n.byIdBuilds++;
					byId = new Map();
					for (let j = 0; j < len; j++) byId.set(src[j]!.id, j);
				}
				i = byId.get(id);
				if (i === undefined) {
					this.memberAt.delete(id);
					continue;
				}
				this.memberAt.set(id, i);
			}
			const s = src[i]!, g = this.follow.shown(s);
			if (g === undefined || g === s) continue;
			if (g === null) pends = true;
			idx.push(i);
			obj.push(g);
		}
		if (idx.length === 0) {
			this.shown = { path, src, len: src.length, ink, gen: this.generation, fgen, out: src, own, depths: null, pending: null };
			n.store++;
			return src;
		}
		if (own) n.refilled++;
		else n.built++;
		own ??= [];
		n.remade += idx.length;
		let depths: number[] | null = null, pending: Map<InkStroke, number> | null = null;
		if (!pends) {
			own.length = len;
			for (let i = 0; i < len; i++) own[i] = src[i]!;
			for (let k = 0; k < idx.length; k++) own[idx[k]!] = obj[k]!;
		} else {
			const put = new Map<number, InkStroke | null>();
			for (let k = 0; k < idx.length; k++) put.set(idx[k]!, obj[k]!);
			own.length = 0;
			depths = [];
			pending = new Map();
			for (let i = 0; i < len; i++) {
				const s = src[i]!, o = put.has(i) ? put.get(i)! : s;
				if (o === null) {
					pending.set(s, i);
					continue;
				}
				own.push(o);
				depths.push(i);
			}
		}
		this.shown = { path, src, len: src.length, ink, gen: this.generation, fgen, out: own, own, depths, pending };
		return own;
	}

	storeOrder(list: readonly InkStroke[]): { depths: readonly number[] | null; pending: ReadonlyMap<InkStroke, number> | null } | null {
		const v = this.shown;
		return v && v.out === list ? { depths: v.depths, pending: v.pending } : null;
	}

	shownOne(s: InkStroke): InkStroke | null {
		const g = this.follow.shown(s);
		if (g === null) return null;
		return g ?? (s.lineAnchor ? this.shownOf(s) : s);
	}

	lastShown(s: InkStroke): FollowOffset | null {
		const g = this.follow.offsetOf(s.id);
		return g === undefined ? { dx: 0, dy: s.lineAnchor ? this.dys.get(s)?.dy ?? 0 : 0 } : g;
	}

	freeHeld(path: string, src: readonly InkStroke[]): boolean {
		const v = this.free;
		return this.follow.memberMap.size === 0 || (!!v && v.path === path && v.src === src && v.len === src.length && v.ink === inkRevision() && v.map === this.follow.memberMap);
	}

	freeFor(path: string, src: readonly InkStroke[]): { free: readonly InkStroke[]; members: ReadonlyMap<string, readonly InkStroke[]> } {
		const follow = this.follow, map = follow.memberMap;
		if (map.size === 0) return { free: this.strokesFor(path, src), members: NO_MEMBERS };
		this.own(path);
		const ink = inkRevision(), v = this.free, fc = this.freeCounts;
		fc.calls++;
		if (v && v.path === path && v.src === src && v.len === src.length && v.ink === ink && v.map === map) {
			if (v.gen === this.generation) {
				fc.held++;
				return v.out;
			}
			if (!v.anchored) {
				v.gen = this.generation;
				fc.held++;
				return v.out;
			}
		}
		if (v && v.path === path && v.src === src && v.len === src.length && v.map === map && (v.gen === this.generation || !v.anchored)) {
			let same = true;
			const base = v.base, listRev = inkListRevision();
			if (v.listRev !== listRev) {
				let i = 0;
				for (; i < base.length; i++) if (src[i] !== base[i]) { same = false; break; }
				fc.baseReads += i;
				if (same) v.listRev = listRev;
			}
			if (same) for (const [s, rev] of v.copies) if (strokeRev(s) !== rev) { same = false; break; }
			if (same) {
				v.ink = ink;
				v.gen = this.generation;
				fc.kept++;
				let movedMember = false;
				for (const [s, rev] of v.memberRevs) if (strokeRev(s) !== rev) { movedMember = true; v.memberRevs.set(s, strokeRev(s)); }
				if (movedMember) v.out = { free: v.out.free, members: new Map(v.out.members) };
				return v.out;
			}
		}
		fc.builds++;
		const changed = follow.takeMembershipChanges();
		if (v && v.path === path && v.gen === this.generation) {
			const patched = this.patchFree(v, src, ink, map, changed);
			if (patched) return patched;
		} else {
			fc.whole++;
			fc.wholeCold++;
		}
		this.anchoredIn(src);
		const keep = v && v.path === path && v.src === src && v.gen === this.generation && v.map === map ? v.out : null;
		const free: InkStroke[] = keep ? (keep.free as InkStroke[]) : [];
		free.length = 0;
		const members = new Map<string, InkStroke[]>(), copies = new Map<InkStroke, number>(), memberRevs = new Map<InkStroke, number>();
		const freeSrc: InkStroke[] = [];
		let anchored = false;
		for (const s of src) {
			const g = map.get(s.id);
			if (g === undefined) {
				freeSrc.push(s);
				if (s.lineAnchor) {
					anchored = true;
					const o = this.shownOf(s);
					if (o !== s) copies.set(s, strokeRev(s));
					free.push(o);
				} else free.push(s);
				continue;
			}
			memberRevs.set(s, strokeRev(s));
			const list = members.get(g);
			if (list) list.push(s);
			else members.set(g, [s]);
		}
		const out = { free, members };
		this.free = { path, src, len: src.length, ink, gen: this.generation, map, anchored, out, base: src.slice(), listRev: inkListRevision(), freeSrc, copies, memberRevs };
		return out;
	}

	private patchFree(v: NonNullable<LineAnchors["free"]>, src: readonly InkStroke[], ink: number, map: ReadonlyMap<string, string>, changed: ReadonlySet<string>): { free: readonly InkStroke[]; members: ReadonlyMap<string, readonly InkStroke[]> } | null {
		this.anchoredIn(src);
		const base = v.base, fsrc = v.freeSrc, was = v.map, fc = this.freeCounts, bl = base.length, sl = src.length, m = Math.min(bl, sl);
		const whole = (why: "wholeMapOutside" | "wholeWindowHalf"): null => {
			fc.whole++;
			fc[why]++;
			return null;
		};
		let p = 0;
		while (p < m && src[p] === base[p]) p++;
		let q = 0;
		while (q < m - p && src[sl - 1 - q] === base[bl - 1 - q]) q++;
		const be = bl - q, se = sl - q;
		if (2 * (be - p + se - p) > sl) return whole("wholeWindowHalf");
		let visited = 0;
		if (changed.size > 0) {
			const inWindow = new Set<string>();
			for (let i = p; i < be; i++) inWindow.add(base[i]!.id);
			for (let i = p; i < se; i++) inWindow.add(src[i]!.id);
			for (const id of changed) {
				if (inWindow.has(id)) continue;
				const g = was.get(id), held = g === undefined ? undefined : v.out.members.get(g);
				if (g === undefined) return whole("wholeMapOutside");
				if (held) for (const x of held) { visited++; if (x.id === id) return whole("wholeMapOutside"); }
				fc.absentSkipped++;
			}
		}
		let fs = 0;
		for (let i = 0; i < p && fs < fsrc.length; i++) if (fsrc[fs] === base[i]) fs++;
		let fe = fs;
		const leftMembers: InkStroke[] = [];
		for (let i = p; i < be; i++) {
			const s = base[i]!;
			if (fe < fsrc.length && fsrc[fe] === s) fe++;
			else leftMembers.push(s);
		}
		const joinFree: InkStroke[] = [], joinSrc: InkStroke[] = [], joinCopies: [InkStroke, number][] = [];
		const joinMembers = new Map<string, InkStroke[]>();
		let anchored = v.anchored;
		for (let i = p; i < se; i++) {
			const s = src[i]!, g = map.get(s.id);
			visited++;
			if (g !== undefined) {
				const js = joinMembers.get(g);
				if (js) js.push(s);
				else joinMembers.set(g, [s]);
				continue;
			}
			joinSrc.push(s);
			if (s.lineAnchor) {
				anchored = true;
				const o = this.shownOf(s);
				if (o !== s) joinCopies.push([s, strokeRev(s)]);
				joinFree.push(o);
			} else joinFree.push(s);
		}
		let members = v.out.members;
		if (leftMembers.length > 0 || joinMembers.size > 0) {
			const next = new Map(members);
			const at = new Map<string, number>();
			for (const s of leftMembers) {
				visited++;
				const g = was.get(s.id), list = g === undefined ? undefined : next.get(g);
				if (g === undefined || !list) continue;
				const k = list.indexOf(s);
				if (k < 0) continue;
				if (!at.has(g)) at.set(g, k);
				next.set(g, list.filter((x) => x !== s));
			}
			for (const [g, js] of joinMembers) {
				const list = next.get(g) ?? [];
				let k = at.get(g);
				if (k === undefined) {
					k = list.length;
					for (let j = 0; j < list.length; j++) {
						visited++;
						const x = list[j]!, i = this.memberAt.get(x.id);
						if (i === undefined) return whole("wholeMapOutside");
						if (i < p && src[i] === x) continue;
						if (i >= be && src[i - (bl - sl)] === x) {
							k = j;
							break;
						}
						return whole("wholeMapOutside");
					}
				}
				next.set(g, [...list.slice(0, k), ...js, ...list.slice(k)]);
			}
			for (const [g, list] of next) if (list.length === 0) next.delete(g);
			members = next;
		}
		for (let k = fs; k < fe; k++) v.copies.delete(fsrc[k]!);
		for (const [s, rev] of joinCopies) v.copies.set(s, rev);
		for (const s of leftMembers) v.memberRevs.delete(s);
		for (const js of joinMembers.values()) for (const s of js) v.memberRevs.set(s, strokeRev(s));
		let movedMember = false;
		for (const [s, rev] of v.memberRevs) if (strokeRev(s) !== rev) { movedMember = true; v.memberRevs.set(s, strokeRev(s)); }
		if (movedMember && members === v.out.members) members = new Map(members);
		const free = v.src === src && v.map === map ? (v.out.free as InkStroke[]) : v.out.free.slice();
		free.splice(fs, fe - fs, ...joinFree);
		fsrc.splice(fs, fe - fs, ...joinSrc);
		const out = { free, members };
		fc.patched++;
		fc.patchVisited += visited;
		Object.assign(v, { src, len: sl, ink, map, anchored, out, base: src.slice(), listRev: inkListRevision() });
		return out;
	}

	get moved(): boolean {
		const v = this.shown;
		return v !== null && v.out !== v.src;
	}

	private anchoredIn(src: readonly InkStroke[]): InkStroke[] {
		const ink = inkRevision(), a = this.anchored;
		if (a && !a.stale && a.src === src && a.len === src.length && a.ink === ink && this.heldSrc === src) return a.list;
		this.foldLog();
		if (this.heldSrc !== src) this.hold(src);
		this.foldPeers();
		const list: InkStroke[] = [], at: number[] = [], carried: InkStroke[] = [];
		let top: InkStroke | null = null, bottom: InkStroke | null = null;
		let probeTop: InkStroke | null = null, probeBottom: InkStroke | null = null;
		const members = this.follow.memberMap, withMembers = members.size > 0 && this.memberAt.size < members.size;
		for (let i = 0; i < src.length; i++) {
			const s = src[i]!, l = s.lineAnchor;
			if (withMembers && members.has(s.id)) this.memberAt.set(s.id, i);
			if (!l) continue;
			list.push(s);
			at.push(i);
			if (!top || l.line < top.lineAnchor!.line) top = s;
			if (!bottom || l.line > bottom.lineAnchor!.line) bottom = s;
			if (shownByGroup(s, members)) carried.push(s);
			else {
				if (!probeTop || l.line < probeTop.lineAnchor!.line) probeTop = s;
				if (!probeBottom || l.line > probeBottom.lineAnchor!.line) probeBottom = s;
			}
		}
		if (a) {
			if (!this.readFirst(a.list, list)) this.newIn(a.list, list);
			this.left(a.list, list);
		} else this.wholeAt = -1;
		this.anchored = { src, len: src.length, ink, list, at, top, bottom, probeTop, probeBottom, carried, stale: false };
		return list;
	}

	private readFirst(was: readonly InkStroke[], now: readonly InkStroke[]): boolean {
		if (now.length === 0 || (was.length > 0 && (was[0] === now[0] || was[was.length - 1] === now[now.length - 1]))) return false;
		if (!this.layout()) return false;
		for (const s of now) {
			this.dyOf(s);
			this.unsure.delete(s);
		}
		if (this.unsure.size === 0) this.wholeAt = this.epoch;
		return true;
	}

	private newIn(was: readonly InkStroke[], now: readonly InkStroke[]): void {
		const n = Math.min(was.length, now.length);
		let i = 0;
		while (i < n && was[i] === now[i]) i++;
		let j = was.length - 1, k = now.length - 1;
		while (j >= i && k >= i && was[j] === now[k]) {
			j--;
			k--;
		}
		for (let m = i; m <= k; m++) this.unsure.add(now[m]!);
	}

	private left(was: readonly InkStroke[], now: readonly InkStroke[]): void {
		const n = Math.min(was.length, now.length);
		let i = 0;
		while (i < n && was[i] === now[i]) i++;
		let j = was.length - 1, k = now.length - 1;
		while (j >= i && k >= i && was[j] === now[k]) {
			j--;
			k--;
		}
		if (j < i && this.gone.size === 0) return;
		const ids = new Set<string>();
		for (let m = i; m <= k; m++) {
			ids.add(now[m]!.id);
			if (this.gone.size > 0) this.gone.delete(now[m]!.id);
		}
		for (let m = i; m <= j; m++) {
			const s = was[m]!;
			if (!ids.has(s.id)) this.gone.set(s.id, s);
		}
		this.goneScanned += Math.max(0, k - i + 1) + Math.max(0, j - i + 1);
		for (const id of this.gone.keys()) {
			if (this.gone.size <= GONE_CAP) break;
			this.gone.delete(id);
		}
	}

	layoutChanged(path: string, src: readonly InkStroke[], from: LayoutUpdate = "transaction"): boolean {
		this.own(path);
		const layout = this.layout();
		if (!layout) return false;
		this.layoutEpoch++;
		if (from !== "box") this.layoutUpdates++;
		const list = this.anchoredIn(src);
		if (from === "signature") this.window = null;
		const read = (from === "measure" || from === "transaction") && this.window ? this.closeRead(layout, from === "transaction") : null, closed = read !== null && !this.window;
		const late = this.settleRead(layout, from, list.length > 0);
		if (closed && !late && !this.byGuess && !(read && this.boxAnswered.size > 0)) {
			const rec = this.anchored, first = rec?.probeTop ?? null, last = rec?.probeBottom ?? null;
			if (rec && first && last && this.stillCarried(rec.carried) && this.steady(first, layout) && this.steady(last, layout)) {
				this.carriedShown(rec.carried);
				return false;
			}
		}
		return this.readAgain(list, layout);
	}

	private stillCarried(carried: readonly InkStroke[]): boolean {
		const members = this.follow.memberMap;
		for (const s of carried) if (!shownByGroup(s, members)) return false;
		return true;
	}

	private carriedShown(carried: readonly InkStroke[]): void {
		for (const s of carried) {
			const shown = this.follow.offsetOf(s.id)?.dy ?? 0, old = this.lastDy(s);
			this.setDy(s, this.epoch, Math.abs(shown - old) < SAME_DY ? old : shown);
		}
	}

	windowViewed(path: string, src: readonly InkStroke[]): boolean {
		this.own(path);
		const layout = this.layout();
		if (!layout || !this.window || !this.closeRead(layout)) return false;
		return this.readAgain(this.anchoredIn(src), layout);
	}

	private readAgain(list: readonly InkStroke[], layout: LineLayout): boolean {
		this.epoch++;
		this.byGuess = this.window !== null;
		let changed = false, most = 0;
		for (const s of list) {
			const old = this.lastDy(s);
			const g = carriedOf.get(s) === s.lineAnchor ? this.follow.offsetOf(s.id) : undefined;
			if (g !== undefined) {
				const shown = g?.dy ?? 0;
				this.setDy(s, this.epoch, Math.abs(shown - old) < SAME_DY ? old : shown);
				continue;
			}
			const dy = this.read(s, s.lineAnchor!, layout);
			if (Math.abs(dy - old) < SAME_DY) this.setDy(s, this.epoch, old);
			else {
				this.setDy(s, this.epoch, dy);
				changed = true;
				most = Math.max(most, Math.abs(dy - old));
			}
		}
		for (const s of this.stoodIns()) if (this.boxLater.has(s.lineAnchor!)) this.dys.set(s, { epoch: this.epoch, dy: this.read(s, s.lineAnchor!, layout) });
		if (list === this.anchored?.list) {
			this.unsure.clear();
			this.wholeAt = this.epoch;
		}
		if (changed) {
			this.generation++;
			this.stepBound += most;
			this.stepSeen = true;
		}
		return changed;
	}

	takeStep(): number | null {
		const bound = this.stepSeen && !this.stepUnknown ? this.stepBound : null;
		this.stepBound = 0;
		this.stepUnknown = false;
		this.stepSeen = false;
		return bound;
	}

	private closeRead(layout: LineLayout, folded = false): boolean | null {
		const w = this.window;
		if (!w) return null;
		const marked = this.marked, gone = (n: number, j: number): boolean => folded && w.epoch[j] !== BARE && !!layout.hidden?.(n);
		if (!w.ranges.some((r, j) => {
			for (let n = r.from; n <= r.to; n++) if (marked[n] || gone(n, j)) return true;
			return false;
		})) return null;
		const read: LineRange[] = [], closed = { ranges: [] as LineRange[], guess: [] as Float64Array[], bare: [] as boolean[] };
		const open: LineWindow = { ranges: [], guess: [], same: [], epoch: [], still: [] };
		for (let j = 0; j < w.ranges.length; j++) {
			const r = w.ranges[j]!, g = w.guess[j]!, same = w.same[j]!;
			for (let from = r.from; from <= r.to; ) {
				const seen = !!marked[from], hid = !seen && gone(from, j);
				let to = from;
				while (to < r.to && !!marked[to + 1] === seen && (seen || gone(to + 1, j) === hid)) to++;
				if (seen) {
					read.push({ from, to });
					if (!same) closed.bare.push(w.epoch[j] === BARE);
				}
				else if (!hid) {
					open.same.push(same);
					open.epoch.push(w.epoch[j]!);
				}
				if (seen ? !same : !hid) {
					const part = seen ? closed : open;
					part.ranges.push({ from, to });
					part.guess.push(g.subarray(from - r.from, to - r.from + 2));
				}
				from = to + 1;
			}
		}
		this.window = open.ranges.length > 0 ? open : null;
		this.layoutEpoch++;
		this.settleClosed(read, layout);
		return this.measureWindow(closed, layout) || w.still.length > 0 || !this.onScreen();
	}

	private heightOf(n: number, layout: LineLayout): number {
		return n >= 1 && n <= layout.lines ? (layout.lineTop(n + 1) - layout.lineTop(n)) / layout.pxPerWorld : NaN;
	}

	private guessedFrom(from: number, to: number, layout: LineLayout, halt = this.halt): number {
		if (layout.old) return from;
		for (let n = from; n <= to; n++) {
			const at = this.marked[n]!;
			if (n === halt || !(at > 0 && at < Infinity) || !asRead(this.heightOf(n, layout), this.readHeights[n]!)) return n;
		}
		return Infinity;
	}

	guesses(lines: readonly number[]): boolean {
		const layout = this.editor();
		return lines.length > 0 && (!layout || lines.some((n) => this.guessedFrom(n, n, layout, 0) === n));
	}

	private settleChanged(before: DocBefore, changes: DocChange, after: DocAfter, there: ((n: number) => boolean) | null): void {
		const since = ++changeCount;
		const old = this.settling;
		const was = new Map<number, number>();
		for (const t of old) was.set(t.line, t.since);
		const touched = new Set<number>();
		const armed = new Map<number, Settling>();
		changes.iterChangedRanges((fromA, toA, fromB, toB) => {
			const fa = before.lineAt(fromA).number, ta = before.lineAt(toA).number;
			let all = true, first = Infinity;
			for (let n = fa; n <= ta; n++) {
				touched.add(n);
				const at = was.get(n);
				if (at === undefined) all = false;
				else first = Math.min(first, at);
			}
			const fb = after.lineAt(fromB).number, tb = after.lineAt(toB).number;
			const starts = before.line(fa).from === fromA, ends = before.line(ta).to === toA;
			for (let n = fb; n <= tb; n++) {
				const whole = !there?.(n) && (n > fb && n < tb ? true : n === fb ? starts && (tb > fb || ends) : ends);
				if (all || whole) armed.set(n, { line: n, height: NaN, since: whole ? since : first, settled: false });
			}
		});
		for (const t of old) {
			if (touched.has(t.line) || t.line > before.lines) continue;
			const n = after.lineAt(changes.mapPos(before.line(t.line).from, 1)).number;
			const w = there && this.window, j = w ? runOf(w.ranges, n) : -1;
			if (!armed.has(n)) armed.set(n, { line: n, height: j >= 0 && !w!.same[j] ? NaN : t.height, since: t.since, settled: t.settled });
		}
		this.settling = armed.size > SETTLE_CAP ? [] : [...armed.values()].sort((a, b) => a.line - b.line);
	}

	private settleClosed(ranges: readonly LineRange[], layout: LineLayout): void {
		for (const t of this.settling) {
			if (Number.isNaN(t.height) && ranges.some((r) => t.line >= r.from && t.line <= r.to)) t.height = this.heightOf(t.line, layout);
		}
	}

	private settleRead(layout: LineLayout, from: LayoutUpdate, anchored: boolean): boolean {
		const all = this.settling;
		if (all.length === 0 || from === "box") return false;
		if (from !== "measure" && from !== "selection") {
			this.settling = [];
			return false;
		}
		const sel = this.selection;
		const on = (n: number) => sel.some((r) => n >= r.from && n <= r.to);
		let keep = all;
		if (sel.length > 0 && all.some((t) => t.settled && on(t.line))) {
			const drop = new Set<Settling>();
			for (let i = 0; i < all.length; i++) {
				const t = all[i]!;
				if (!t.settled || !on(t.line)) continue;
				let lo = i, hi = i;
				while (lo > 0 && all[lo - 1]!.settled && all[lo - 1]!.line === all[lo]!.line - 1) lo--;
				while (hi < all.length - 1 && all[hi + 1]!.settled && all[hi + 1]!.line === all[hi]!.line + 1) hi++;
				for (let k = lo; k <= hi; k++) drop.add(all[k]!);
			}
			keep = all.filter((t) => !drop.has(t));
			this.settling = keep;
		}
		if (!(layout.pxPerWorld > 0)) return false;
		const now = keep.map((t) => this.heightOf(t.line, layout));
		const known = (i: number) => !Number.isNaN(keep[i]!.height) && !Number.isNaN(now[i]!);
		const ranges: LineRange[] = [], guess: Float64Array[] = [], measured: Float64Array[] = [], since: number[] = [];
		for (let i = 0; i < keep.length; ) {
			if (!known(i)) {
				i++;
				continue;
			}
			const t = keep[i]!;
			let j = i;
			while (j + 1 < keep.length && known(j + 1) && keep[j + 1]!.line === keep[j]!.line + 1 && keep[j + 1]!.since === t.since) j++;
			const g = new Float64Array(j - i + 2), m = new Float64Array(j - i + 2);
			let moved = false;
			for (let k = i; k <= j; k++) {
				g[k - i + 1] = g[k - i]! + keep[k]!.height;
				m[k - i + 1] = m[k - i]! + now[k]!;
				if (Math.abs(now[k]! - keep[k]!.height) >= SAME_DY) moved = true;
			}
			if (moved) {
				ranges.push({ from: t.line, to: keep[j]!.line });
				guess.push(g);
				measured.push(m);
				since.push(t.since);
			}
			i = j + 1;
		}
		for (let i = 0; i < keep.length; i++) {
			const t = keep[i]!;
			if (!known(i) || Math.abs(now[i]! - t.height) < SAME_DY) continue;
			t.height = now[i]!;
			if (!on(t.line)) t.settled = true;
		}
		if (ranges.length === 0 || !anchored) return false;
		this.append({ kind: "measure", ranges, guess, measured, since });
		return true;
	}

	private steady(s: InkStroke, layout: LineLayout): boolean {
		const a = s.lineAnchor, memo = this.dys.get(s);
		if (!a || !memo || memo.epoch !== this.epoch) return false;
		const dy = this.honoured(s, a, layout);
		return dy !== null && Math.abs(dy - memo.dy) < SAME_DY;
	}

	docChanged(path: string, src: readonly InkStroke[], before: DocBefore, changes: DocChange, after: DocAfter): void {
		this.own(path);
		changes.iterChangedRanges((fromA) => void (this.retieFrom = Math.min(this.retieFrom, before.lineAt(fromA).number)));
		const list = this.anchoredIn(src);
		if (this.writer() !== this) {
			this.window = null;
			this.skipped(before, changes, after);
			return;
		}
		this.foldPeers();
		const layout = this.layout();
		this.layoutEpoch++;
		if (!layout) {
			this.changePaths.eager++;
			this.changePaths.why = "no layout";
			this.foldLog();
			this.epoch++;
			this.window = null;
			this.settling = [];
			this.edited(1);
			return;
		}
		let firstA = Infinity, lastA = -1;
		const ranges: LineRange[] = [];
		changes.iterChangedRanges((fromA, toA, fromB, toB) => {
			firstA = Math.min(firstA, fromA);
			lastA = Math.max(lastA, toA);
			ranges.push({ from: after.lineAt(fromB).number, to: after.lineAt(toB).number });
		});
		if (firstA === Infinity) return;
		let firstBefore = before.lineAt(firstA).number, lastBefore = before.lineAt(lastA).number;
		if (this.atBlock(before, after, firstBefore, lastBefore)) {
			this.blockChanged(list, before, changes, after, ranges, firstBefore, lastBefore);
			return;
		}
		while (this.drawnOn(firstBefore - 1)) firstBefore--;
		while (this.drawnOn(lastBefore)) lastBefore++;
		const at = this.editor()!, shift = after.lines - before.lines, sig = this.sig, px = layout.pxPerWorld;
		firstBefore = head(at, firstBefore, drawnAsOne);
		lastBefore = foot(at, lastBefore + shift + 1, drawnAsOne) - 1 - shift;
		const now = this.regrow(mergeRanges(ranges), firstBefore, lastBefore, shift, before, changes, after), grew = now.gain[now.gain.length - 1]!;
		if (sig && this.onRecord(firstBefore, lastBefore) && Number.isFinite(grew)) {
			this.changePaths.lazy++;
			if (list.length > 0) {
				const above = this.above(firstBefore, layout), from = layout.lineTop(firstBefore) / px + this.lifted(layout)(firstBefore), top = from + (now.lifts[0] === 0 ? now.was[0]! : 0), tops = now.tops.map((t) => top + t);
				const shown = layout.blockLift ? { pxPerWorld: px, blockLift: layout.blockLift } : { pxPerWorld: px };
				const overs = layout.blocksOver && this.follow.memberMap.size > 0 ? tops.map((_, k) => this.blocksOver(firstBefore + k, layout) / px) : null;
				const hid = Array.from(tops.subarray(1), (_, k) => layout.hidden?.(firstBefore + k) ?? false);
				this.append({ kind: "edit", first: firstBefore, last: lastBefore, shift, grew, before, after, tops, sig, shown, overs, hid, own: now.own, gained: now.gain, lifts: now.lifts, was: now.was.map((t) => from + t), homes: null, keys: null, above, gain: null });
			}
			this.window = now.window;
			const map = this.editor()!, lift = this.lifted(map), below = foot(map, lastBefore + shift + 1);
			this.keepPut(lastBefore + shift, now.held + grew - (map.lineTop(below) - map.lineTop(firstBefore)) / px - (lift(below) - lift(firstBefore)), layout);
			this.rekey(firstBefore, lastBefore, shift, false);
			this.settleChanged(before, changes, after, (n) => now.own[n - firstBefore] !== 0);
		} else {
			this.changePaths.eager++;
			this.changePaths.why = this.staleWhy(firstBefore, lastBefore);
			this.window = now.window;
			this.moveNow(list, before, firstBefore, lastBefore, shift, now);
			this.settling = [];
		}
		this.layoutEpoch++;
	}

	private atBlock(before: DocBefore, after: DocAfter, first: number, last: number): boolean {
		const at = this.editor()!, end = last + after.lines - before.lines;
		const near = (doc: { readonly lines: number; line(n: number): { text: string } }, to: number): boolean => {
			for (let n = Math.max(first - 1, 1); n <= Math.min(to + 1, doc.lines); n++) if (BLOCK_LINE.test(doc.line(n).text)) return true;
			return false;
		};
		if (near(before, last) || near(after, end) || this.drawnOn(first - 1) || this.drawnOn(last) || drawnAsOne(at, first - 1) || drawnAsOne(at, end) || openEnd(at, end) > 0) return true;
		for (let n = Math.max(first - 1, 1); n <= Math.min(end + 1, at.lines); n++) if (at.text?.(n) === false) return true;
		return false;
	}

	private blockChanged(list: readonly InkStroke[], before: DocBefore, changes: DocChange, after: DocAfter, ranges: LineRange[], firstBefore: number, lastBefore: number): void {
		const map = this.editor()!, shift = after.lines - before.lines, sig = this.sig;
		const kept: { range: LineRange; guess: Float64Array }[] = [], open: { range: LineRange; guess: Float64Array; same: boolean; epoch: number }[] = [];
		const w = this.window;
		if (w) {
			const changed = mergeRanges(ranges);
			for (let j = 0; j < w.ranges.length; j++) {
				const r = w.ranges[j]!, g = w.guess[j]!, epoch = w.epoch[j]!;
				if (r.from > before.lines || r.to > before.lines) continue;
				if (epoch !== BARE) {
					for (let n = r.from; n <= r.to; n++) {
						const k = after.lineAt(changes.mapPos(before.line(n).from, 1)).number;
						if (runOf(changed, k) < 0) open.push({ range: { from: k, to: k }, guess: Float64Array.of(0, g[n - r.from + 1]! - g[n - r.from]!), same: w.same[j]!, epoch });
					}
					continue;
				}
				const m = {
					from: after.lineAt(changes.mapPos(before.line(r.from).from, -1)).number,
					to: after.lineAt(changes.mapPos(before.line(r.to).to, 1)).number,
				};
				if (m.to - m.from === r.to - r.from && changed.every((c) => c.from > m.to + 1 || c.to < m.from - 1)) kept.push({ range: m, guess: g });
				else ranges.push(m);
			}
		}
		for (const r of mergeRanges(kept.length > 0 ? ranges.concat(kept.map((k) => k.range)) : ranges)) {
			const k = kept.find((k) => k.range.from === r.from && k.range.to === r.to);
			open.push({ range: r, guess: k ? k.guess : this.topsOf(r.from, r.to + 1, map), same: false, epoch: BARE });
		}
		open.sort((p, q) => p.range.from - q.range.from);
		const still = (w?.still ?? []).map((s) => ({ ...s, from: s.from >= lastBefore ? s.from + shift : Math.min(s.from, lastBefore + shift) }));
		this.window = { ranges: open.map((o) => o.range), guess: open.map((o) => o.guess), same: open.map((o) => o.same), epoch: open.map((o) => o.epoch), still };
		this.layoutEpoch++;
		const now = this.layout()!, lift = this.lifted(now, (e) => e === this.epoch);
		const layout = open.some((o) => o.epoch === this.epoch) ? { ...now, lineTop: (n: number) => now.lineTop(n) + lift(n) * now.pxPerWorld } : now;
		const tops = this.topsOf(firstBefore, lastBefore + shift + 1, layout);
		const grew = sig ? this.grewOf(firstBefore, lastBefore, tops) : NaN;
		if (sig && Number.isFinite(grew)) {
			this.changePaths.lazy++;
			if (list.length > 0) {
				const above = this.above(firstBefore, layout);
				const shown = layout.blockLift ? { pxPerWorld: layout.pxPerWorld, blockLift: layout.blockLift } : { pxPerWorld: layout.pxPerWorld };
				const overs = layout.blocksOver && this.follow.memberMap.size > 0 ? tops.map((_, k) => this.blocksOver(firstBefore + k, layout) / layout.pxPerWorld) : null;
				const hid = Array.from(tops.subarray(1), (_, k) => layout.hidden?.(firstBefore + k) ?? false);
				this.append({ kind: "edit", first: firstBefore, last: lastBefore, shift, grew, before, after, tops, sig, shown, overs, hid, block: true, own: [], gained: tops, lifts: tops, was: tops, homes: null, keys: null, above, gain: null });
			}
			this.rekey(firstBefore, lastBefore, shift, false);
			this.settleChanged(before, changes, after, null);
		} else {
			this.changePaths.eager++;
			this.changePaths.why = this.staleWhy(firstBefore, lastBefore);
			this.retakeNow(list, before, firstBefore, lastBefore, shift, layout);
			this.settling = [];
		}
		this.layoutEpoch++;
	}

	private retakeNow(list: readonly InkStroke[], before: DocBefore, firstBefore: number, lastBefore: number, shift: number, layout: LineLayout): void {
		this.foldLog();
		const at = this.atScratch, under = this.underScratch;
		at.length = 0;
		under.length = 0;
		let top: InkStroke | null = null, bottom: InkStroke | null = null, first: InkStroke | null = null, last: InkStroke | null = null;
		let probeTop: InkStroke | null = null, probeBottom: InkStroke | null = null;
		const members = this.follow.memberMap, carried: InkStroke[] = [];
		for (const s of list) {
			const a = s.lineAnchor!;
			if (!top || a.line < top.lineAnchor!.line) top = s;
			if (!bottom || a.line > bottom.lineAnchor!.line) bottom = s;
			if (shownByGroup(s, members)) carried.push(s);
			else {
				if (!probeTop || a.line < probeTop.lineAnchor!.line) probeTop = s;
				if (!probeBottom || a.line > probeBottom.lineAnchor!.line) probeBottom = s;
			}
			if (a.line < firstBefore) continue;
			if (a.line > lastBefore) {
				if (!first || a.line < first.lineAnchor!.line) first = s;
				if (!last || a.line > last.lineAnchor!.line) last = s;
				continue;
			}
			if (this.heldBefore(s, a, before)) at.push(s);
			else this.dropDy(s);
		}
		for (const s of this.away()) {
			const a = s.lineAnchor;
			if (!a || a.line < firstBefore || a.line > lastBefore) continue;
			if (this.heldBefore(s, a, before)) at.push(s);
			else this.dropDy(s);
		}
		const still = shift === 0 && (first === null ||
			(this.heldBefore(first, first.lineAnchor!, before) && this.heldBefore(last!, last!.lineAnchor!, before) &&
				this.shownAgainst(first, layout) && this.shownAgainst(last!, layout)));
		const mapped = this.mappedScratch;
		mapped.length = 0;
		if (!still) {
			for (const s of list) {
				const a = s.lineAnchor!;
				if (a.line <= lastBefore) continue;
				if (!this.heldBefore(s, a, before)) this.dropDy(s);
				else if (this.follow.memberMap.has(s.id)) mapped.push(s);
				else under.push(s);
			}
			for (const s of this.away()) {
				const a = s.lineAnchor;
				if (!a || a.line <= lastBefore) continue;
				if (this.heldBefore(s, a, before)) under.push(s);
				else this.dropDy(s);
			}
		}
		let was = 0;
		if (still) for (let n = firstBefore; n <= lastBefore; n++) was = aboveMix(was, this.keyBefore(n, before));
		const from = mapped.length > 0 ? this.above(firstBefore, layout) : 0;
		let wasM = from;
		if (mapped.length > 0) for (let n = firstBefore; n <= lastBefore; n++) wasM = aboveMix(wasM, this.keyBefore(n, before));
		this.rekey(firstBefore, lastBefore, shift, true);
		if (mapped.length > 0) {
			let nowM = from;
			for (let n = firstBefore; n <= lastBefore + shift; n++) nowM = aboveMix(nowM, this.key(n, layout));
			const gain = (nowM - wasM) >>> 0;
			for (const s of mapped) {
				const a = s.lineAnchor!;
				if (!this.laterSet.has(s) && a.above !== undefined) a.above = (a.above + Math.imul(gain, abovePow(a.line - 1 - lastBefore))) >>> 0;
				a.line += shift;
				this.vouch(s);
			}
			mapped.length = 0;
		}
		if (still) {
			let now = 0;
			for (let n = firstBefore; n <= lastBefore; n++) now = aboveMix(now, this.key(n, layout));
			const gain = (now - was) >>> 0;
			for (const s of list) if (s.lineAnchor!.line > lastBefore) this.aboveBelow(s, gain, lastBefore);
			for (const s of this.away()) if (s.lineAnchor && s.lineAnchor.line > lastBefore) this.aboveBelow(s, gain, lastBefore);
		}
		const sig = this.sig!;
		this.retakeShown(at, layout, sig);
		this.retakeShown(under, layout, sig);
		if (this.anchored) {
			this.anchored.top = top;
			this.anchored.bottom = bottom;
			this.anchored.probeTop = probeTop;
			this.anchored.probeBottom = probeBottom;
			this.anchored.carried = carried;
		}
		at.length = 0;
		under.length = 0;
	}

	private retakeShown(strokes: InkStroke[], layout: LineLayout, sig: LineSignature): void {
		const px = layout.pxPerWorld;
		if (!(px > 0) || layout.lines < 1 || strokes.length === 0) return;
		strokes.sort((p, q) => p.lineAnchor!.line - q.lineAnchor!.line);
		const dys = this.dyScratch;
		dys.length = strokes.length;
		let offset = NaN;
		for (let i = 0; i < strokes.length; ) {
			const line = strokes[i]!.lineAnchor!.line;
			let j = i, lo = Infinity, hi = -Infinity;
			for (; j < strokes.length && strokes[j]!.lineAnchor!.line === line; j++) {
				const s = strokes[j]!, dy = this.retakeDy(s), h = shownPx(layout, (anchorHeight(s) + dy) * px);
				dys[j] = dy;
				if (h < lo) lo = h;
				if (h > hi) hi = h;
			}
			let n = line + offset, m = n;
			if (!(n >= 1 && n <= layout.lines && this.covers(n, lo, hi, layout, (l) => this.top(l, layout)))) {
				n = this.lineAt(lo, layout);
				m = hi === lo ? n : this.lineAt(hi, layout);
			}
			offset = m === n ? n - line : NaN;
			const top = this.top(n, layout) / px, key = this.key(n, layout);
			const split = m === n + 1 ? this.top(m, layout) : NaN;
			for (let k = i; k < j; k++) {
				const s = strokes[k]!, dy = dys[k]!;
				if (!Number.isFinite(s.bbox.y) || !Number.isFinite(anchorHeight(s))) continue;
				const h = shownPx(layout, (anchorHeight(s) + dy) * px);
				if (m === n || h < split) this.place(s, n, top + this.over(s, n, layout), key, dy, sig);
				else {
					const l = m === n + 1 ? m : this.lineAt(h, layout);
					this.place(s, l, this.top(l, layout) / px + this.over(s, l, layout), this.key(l, layout), dy, sig);
				}
			}
			i = j;
		}
	}

	private topsOf(from: number, to: number, layout: LineLayout): Float64Array {
		const px = layout.pxPerWorld, out = new Float64Array(Math.max(to - from + 1, 0));
		for (let n = from; n <= to; n++) out[n - from] = this.top(n, layout) / px;
		return out;
	}

	private grewOf(first: number, last: number, tops: Float64Array): number {
		const f = this.fresh;
		if (first < f.from || last > f.to || tops.length < 2) return NaN;
		let was = 0;
		for (let n = first; n <= last; n++) {
			if (!this.valid[n]) return NaN;
			was += this.heights[n]!;
		}
		return tops[tops.length - 1]! - tops[0]! - was;
	}

	private shownAgainst(s: InkStroke, layout: LineLayout): boolean {
		const a = s.lineAnchor!;
		return Math.abs(this.top(a.line, layout) / layout.pxPerWorld + this.over(s, a.line, layout) - a.top - this.lastDy(s)) < SAME_DY;
	}

	private regrow(ranges: readonly LineRange[], first: number, last: number, shift: number, before: DocBefore, changes: DocChange, after: DocAfter): Regrown {
		const at = this.editor()!, px = this.heightPx(at), row = (at.row ?? 0) / px, end = last + shift, w = this.window;
		const own = new Array<number>(end - first + 1).fill(0), same = (n: number, k: number): boolean => this.keyBefore(n, before) === lineKey(after.line(k).text);
		let lo = first, hi = last;
		for (; lo <= Math.min(last, end) && same(lo, lo); lo++) own[lo - first] = lo;
		for (; hi >= lo && hi + shift >= lo && same(hi, hi + shift); hi--) own[hi + shift - first] = hi;
		const map = mapRising(changes);
		for (let n = lo; n <= hi; n++) {
			const l = before.line(n), from = map(l.from, 1), to = map(l.to, -1), k = after.lineAt(from).number;
			if (k >= lo && k <= hi + shift && k === after.lineAt(to).number && (to > from || (l.from === l.to && !Number.isNaN(map(l.from, 0))))) own[k - first] ||= n;
		}
		const come = hi + shift - lo + 1, left = own.slice(lo - first, lo - first + Math.max(0, come)).map((n) => n && n - lo + 1);
		if (left.includes(0) && left.filter(Boolean).length <= hi - lo) {
			sameLines(Array.from({ length: hi - lo + 1 }, (_, i) => this.keyBefore(lo + i, before)), left.map((_, i) => lineKey(after.line(lo + i).text)), left);
			left.forEach((n, i) => (own[lo - first + i] = n && n + lo - 1));
		}
		const steps = (w?.still ?? []).map((s) => ({ ...s, from: s.from >= last ? s.from + shift : Math.min(s.from, end) }));
		const open: LineWindow = { ranges: [], guess: [], same: [], epoch: [], still: steps }, tops: number[][] = [];
		const put = (n: number, h: number, still: boolean, epoch = this.epoch): void => {
			const r = open.ranges.at(-1), g = tops.at(-1);
			if (r?.to === n - 1 && open.same.at(-1) === still && open.epoch.at(-1) === epoch) {
				r.to = n;
				g!.push(g!.at(-1)! + h);
			} else {
				open.ranges.push({ from: n, to: n });
				open.same.push(still);
				open.epoch.push(epoch);
				tops.push([0, h]);
			}
		};
		const wait = (from: number, to: number, by: number): void => w?.ranges.forEach((r, j) => {
			for (let n = Math.max(r.from, from); n <= Math.min(r.to, to); n++) put(n + by, this.heldHeight(n), w.same[j]!, w.epoch[j]);
		});
		wait(1, first - 1, 0);
		const gain = new Float64Array(own.length + 1), shown = new Float64Array(own.length + 1), lifts = new Float64Array(own.length);
		const body = bodyFromOf(before), bodyAt = body > last ? body + shift : own.indexOf(body) + first;
		const split = body > 1 && this.valid[body] === 1 && this.marked[body]! > 0 && this.heights[body]! > 0 && !(bodyAt >= first && at.hidden?.(bodyAt + 1));
		const standing = (n: number): number => ownHeight((k) => (split && k < body && n >= body ? NaN : this.heldHeight(k)), n, split && n < body ? body - 1 : before.lines), ofOne = (n: number): boolean => this.drawnOn(n) || this.drawnOn(n - 1);
		const heldOf = (n: number): number => (ofOne(n) ? this.heldHeight(n) : standing(n));
		const was = new Float64Array(last - first + 2);
		let stood = 0;
		for (let n = first; n <= last; n++) {
			was[n - first + 1] = was[n - first]! + this.heldHeight(n);
			stood += heldOf(n);
		}
		let sum = 0, next = first, top = at.lineTop(first), folds = joined(at, first - 1), hides = NaN;
		let past = 0, start = 0, whole = true, near = false, had = NaN;
		own.forEach((n, i) => {
			const k = first + i, below = at.lineTop(k + 1), down = (below - top) / px, one = below === top && drawnAsOne(at, k), join = one || (below === top && joined(at, k)), tall = folds ? 0 : join ? (at.lineTop(foot(at, k + 1, one ? drawnAsOne : joined)) - top) / px : down, rows = row > 0 ? Math.max(1, Math.round(tall / row)) * row : tall;
			const text = at.text?.(k), guess = tall > 0 && (Math.abs(rows - tall) < SAME_DY || text) ? rows : tall;
			const j = n && w ? runOf(w.ranges, n) : -1;
			const inside = folds;
			top = below;
			folds = join;
			for (; next < n; next++) sum -= heldOf(next);
			gain[i] = sum;
			if (!inside && (one || (text === false && down > 0 && this.heldHeight(n) === 0))) {
				past = foot(at, k + 1, drawnAsOne);
				start = shown[i]!;
				whole = n > 0 && this.heldHeight(n + past - 1 - k) !== 0;
				for (let m = k; whole && m < past; m++) whole = own[m - first] === n + m - k && same(n + m - k, m) && (m === past - 1 || !(this.heldHeight(n + m - k) > 0));
			}
			const block = k < past;
			if (block && !inside) {
				had = NaN;
				for (let m = i; !whole && m < past - first && Number.isNaN(had); m++) {
					let l = own[m]!;
					if (l && (this.heldHeight(l) === 0 || (l > 1 && this.heldHeight(l - 1) === 0))) while (this.heldHeight(l) === 0) l++;
					else continue;
					had = this.heldHeight(l);
				}
			}
			const size = block && !inside && !Number.isNaN(had) ? had : guess, apart = n > 0 && !block && ofOne(n);
			if (block && inside && Number.isFinite(was[n - first])) gain[i] = start - was[n - first]!;
			if (text === false) lifts[i] = this.boxTops.get(n)! - this.boxMaps.get(n)!;
			let h = size, still = false;
			const stays = n > 0 && same(n, k), under = near || n !== (i > 0 ? own[i - 1]! : first - 1) + 1, fed = under && text === false && !!this.marked[n];
			near = !stays || (under && after.line(k).text.trim() !== "");
			if (n) {
				next = n + 1;
				const held = heldOf(n);
				still = stays && (block ? whole : !apart);
				const more = still ? 0 : text === false || apart ? size - held : gained(held, guess, row, before.line(n).text.length, after.line(k).text.length);
				if (still || !Number.isNaN(held)) h = (still && one ? standing(n) : held) + more;
				sum += more;
			} else sum += h;
			const full = inside ? hides : Number.isNaN(h) ? guess : h;
			if (join) hides = full;
			shown[i + 1] = shown[i]! + (join ? 0 : Number.isNaN(full) ? this.heldHeight(n) || down : full);
			if (block) {
				if ((j >= 0 || !whole || runOf(ranges, k) >= 0) && !Number.isNaN(full)) put(k, join ? 0 : full, still && (j < 0 || w!.same[j]!));
			} else if (j >= 0) put(k, h, still && !fed && w!.same[j]!);
			else if (!Number.isNaN(h) && !inside && (down > 0 || join) && !at.hidden?.(k) && (apart || runOf(ranges, k) >= 0)) put(k, h, still && !fed);
		});
		for (; next <= last; next++) sum -= heldOf(next);
		gain[own.length] = sum;
		wait(last + 1, before.lines, shift);
		open.guess = tops.map((t) => Float64Array.from(t));
		if (!own.some((_, i) => at.hidden?.(first + i))) for (let n = first + 1, front = first; n <= last; n++) {
			if ((split && n === body) || this.heldHeight(n - 1) !== 0 || this.drawnOn(n - 1)) front = n;
			else was[n - first] = was[front - first]! + standing(front) + (n - front - 1) * row;
		}
		for (const n of this.boxAnswered) if (n >= first && n <= last) was[n - first]! += this.boxTops.get(n)! - this.boxMaps.get(n)!;
		return { own, gain, tops: shown, lifts, was, held: stood, window: open.ranges.length > 0 ? open : null };
	}

	private drawnOn(n: number): boolean {
		const h = n > 0 ? this.heldHeight(n) : NaN;
		return Object.is(h, -0) || (h === 0 && !!this.window && runOf(this.window.ranges, n) >= 0);
	}

	private heldHeight(n: number): number {
		const w = this.window, j = w ? runOf(w.ranges, n) : -1;
		if (j >= 0) return w!.guess[j]![n - w!.ranges[j]!.from + 1]! - w!.guess[j]![n - w!.ranges[j]!.from]!;
		return this.valid[n] && (this.marked[n] || (n >= this.fresh.from && n <= this.fresh.to)) ? this.heights[n]! : NaN;
	}

	private keepPut(from: number, by: number, layout: LineLayout): void {
		if (this.window && !this.onScreen() && Math.abs(by) >= SAME_DY) this.window.still.push({ from, by, ...(layout.old && { px: layout.pxPerWorld }) });
	}

	private moveNow(list: readonly InkStroke[], before: DocBefore, firstBefore: number, lastBefore: number, shift: number, now: Regrown): void {
		this.foldLog();
		const at = this.atScratch, moves = this.underScratch, members = this.follow.memberMap, carried: InkStroke[] = [], wrongs: [LineAnchor, number][] = [];
		at.length = 0;
		moves.length = 0;
		let top: InkStroke | null = null, bottom: InkStroke | null = null, probeTop: InkStroke | null = null, probeBottom: InkStroke | null = null;
		let probe: InkStroke | null = null;
		const homes = new Map(now.own.map((n, i) => [n, i])), hashes = [this.above(firstBefore, this.layout()!)];
		for (let n = firstBefore; n <= lastBefore; n++) hashes.push(aboveMix(hashes.at(-1)!, this.keyBefore(n, before)));
		const place = (s: InkStroke, stood = false): void => {
			const a = s.lineAnchor;
			if (!a || a.line < firstBefore) return;
			if (!this.heldBefore(s, a, before)) this.dropDy(s);
			else if (a.line > lastBefore) {
				moves.push(s);
				if (this.vouchedAnywhere(s) && this.dys.has(s) && !members.has(s.id) && !stood && !(probe && probe.lineAnchor!.line <= a.line)) probe = s;
			} else {
				const wrong = this.wrongBy(s, () => hashes[a.line - firstBefore]!);
				if (wrong !== 0 && !members.has(s.id)) wrongs.push([a, wrong]);
				else (wrong === 0 && byPlace.get(s) !== a.key && Number.isFinite(now.gain[homes.get(a.line) ?? -1]) ? moves : at).push(s);
			}
		};
		for (const s of list) {
			const a = s.lineAnchor!;
			if (!top || a.line < top.lineAnchor!.line) top = s;
			if (!bottom || a.line > bottom.lineAnchor!.line) bottom = s;
			if (shownByGroup(s, members)) carried.push(s);
			else {
				if (!probeTop || a.line < probeTop.lineAnchor!.line) probeTop = s;
				if (!probeBottom || a.line > probeBottom.lineAnchor!.line) probeBottom = s;
			}
			place(s);
		}
		for (const s of this.gone.values()) place(s);
		for (const s of this.stoodIns()) place(s, true);
		this.layoutEpoch++;
		const layout = this.layout()!, px = layout.pxPerWorld;
		let all = now.gain[now.gain.length - 1]!;
		const p = probe as InkStroke | null, lift = this.lifted(layout), was = p ? (this.boxAnswered.has(p.lineAnchor!.line) ? this.boxMaps.get(p.lineAnchor!.line)! : p.lineAnchor!.top + this.lastDy(p)) : 0;
		const by = p ? layout.lineTop(p.lineAnchor!.line + shift) / px + lift(foot(layout, lastBefore + shift + 1)) - lift(firstBefore) - was : 0;
		if (Number.isNaN(all)) all = by;
		else if (p) this.keepPut(lastBefore + shift, all - by, layout);
		this.layoutEpoch++;
		this.rekey(firstBefore, lastBefore, shift, true);
		const after = [hashes[0]!];
		for (let n = firstBefore; n <= lastBefore + shift; n++) after.push(aboveMix(after.at(-1)!, this.key(n, layout)));
		const more = (after.at(-1)! - hashes.at(-1)!) >>> 0;
		for (const [a, wrong] of wrongs) {
			this.stayWrong(a, wrong, firstBefore, homes.get(a.line), now.gain, (n) => this.key(n, layout), (n) => after[n - firstBefore]!);
			this.alike(a);
		}
		for (const s of moves) {
			const a = s.lineAnchor!, i = homes.get(a.line), below = a.line > lastBefore;
			if (below) this.aboveBelow(s, more, lastBefore);
			a.line = below ? a.line + shift : firstBefore + i!;
			if (!members.has(s.id)) a.top += below ? all : now.gain[i!]!;
			if (!below) {
				a.key = this.key(a.line, layout);
				this.hashLater(s);
			}
			this.alike(a);
		}
		const from = layout.lineTop(firstBefore) / px + lift(firstBefore);
		this.retakeByLine(at, layout, this.sig!, now.was.map((t) => from + t), firstBefore, now.own);
		if (this.anchored) {
			this.anchored.top = top;
			this.anchored.bottom = bottom;
			this.anchored.probeTop = probeTop;
			this.anchored.probeBottom = probeBottom;
			this.anchored.carried = carried;
		}
		at.length = 0;
		moves.length = 0;
	}

	private aboveBelow(s: InkStroke, gain: number, last: number): void {
		if (this.laterSet.has(s)) return;
		const a = s.lineAnchor!;
		if (a.above !== undefined) a.above = (a.above + Math.imul(gain, abovePow(a.line - 1 - last))) >>> 0;
	}

	private onRecord(first: number, last: number): boolean {
		if (first < this.fresh.from || last > this.fresh.to) return false;
		for (let n = first; n <= last; n++) if (!this.valid[n]) return false;
		return true;
	}

	private staleWhy(first: number, last: number): string {
		const f = this.fresh;
		if (!this.sig) return "no signature";
		if (f.from > f.to) return "no lines read whole since the record last changed";
		if (first < f.from || last > f.to) return `lines ${first}-${last} outside the lines drawn ${f.from}-${f.to}`;
		for (let n = first; n <= last; n++) if (!this.valid[n]) return `line ${n} has no height on record`;
		return "a top that is not a number";
	}

	private rekey(first: number, last: number, shift: number, move: boolean): void {
		this.aboveFrom(first);
		this.dropBoxes(first);
		if (shift === 0) this.edited(first, last);
		else if (!move) {
			this.keys.clear();
			this.spliceHeights(first, last, shift);
		} else {
			const moved = this.movedScratch;
			moved.length = 0;
			for (const [n, key] of this.keys) {
				if (n < first) continue;
				if (n > last) moved.push(n + shift, key);
				this.keys.delete(n);
			}
			for (let i = 0; i < moved.length; i += 2) this.keys.set(moved[i]!, moved[i + 1]!);
			this.spliceHeights(first, last, shift);
		}
	}

	private retakeDy(s: InkStroke): number {
		const g = this.follow.offsetOf(s.id);
		if (g !== undefined) return g?.dy ?? 0;
		const memo = this.dys.get(s), dy = memo ? memo.dy : 0;
		if (!memo || memo.epoch !== this.epoch) this.setDy(s, this.epoch, dy);
		return dy;
	}

	private retakeByLine(strokes: InkStroke[], layout: LineLayout, sig: LineSignature, was: Float64Array, first: number, own: readonly number[]): void {
		const px = layout.pxPerWorld;
		if (!(px > 0) || layout.lines < 1 || strokes.length === 0) return;
		strokes.sort((p, q) => p.lineAnchor!.line - q.lineAnchor!.line);
		const lift = this.lifted(layout), stands = (n: number): number => this.top(n, layout) + lift(n) * px;
		const lineAt = (h: number): number => lineUnder(h, layout.lines, stands, layout.bodyFrom);
		const dys = this.dyScratch;
		dys.length = strokes.length;
		let offset = NaN, next = 0, there = 0;
		for (let i = 0; i < strokes.length; ) {
			const line = strokes[i]!.lineAnchor!.line;
			for (; next < own.length && own[next]! <= line; next++) there = own[next]! || there;
			const gap = first + next, end = there !== line && gap <= layout.lines && !layout.hidden?.(gap) && Number.isNaN(this.heldHeight(gap)) ? gap : Infinity;
			let j = i, lo = Infinity, hi = -Infinity;
			for (; j < strokes.length && strokes[j]!.lineAnchor!.line === line; j++) {
				const s = strokes[j]!, dy = this.owed(s, was[line - first]!), h = shownPx(layout, (anchorHeight(s) + dy) * px);
				dys[j] = dy;
				if (h < lo) lo = h;
				if (h > hi) hi = h;
			}
			let n = line + offset, m = n;
			if (!(n >= 1 && n <= layout.lines && this.covers(n, lo, hi, layout, stands))) {
				n = lineAt(lo);
				m = hi === lo ? n : lineAt(hi);
			}
			if (m > end) n = Math.min(n, (m = end));
			offset = m === n ? n - line : NaN;
			const top = stands(n) / px, key = this.key(n, layout);
			const split = m === n + 1 ? stands(m) : NaN;
			for (let k = i; k < j; k++) {
				const s = strokes[k]!, dy = dys[k]!;
				if (!Number.isFinite(s.bbox.y) || !Number.isFinite(anchorHeight(s))) continue;
				const h = shownPx(layout, (anchorHeight(s) + dy) * px);
				if (m === n || h < split) this.place(s, n, top + this.over(s, n, layout), key, dy, sig);
				else {
					const l = m === n + 1 ? m : Math.min(lineAt(h), end);
					this.place(s, l, stands(l) / px + this.over(s, l, layout), this.key(l, layout), dy, sig);
				}
				const at = s.lineAnchor!;
				if (layout.text?.(at.line) === false && !this.boxTops.has(at.line)) this.awaitBox(at, dy);
			}
			i = j;
		}
	}

	private covers(n: number, lo: number, hi: number, layout: LineLayout, stands: (n: number) => number): boolean {
		const from = layout.bodyFrom ?? 1;
		if (n < from) return false;
		if (n === from) return n === layout.lines || hi < stands(n + 1);
		const t = stands(n);
		return t <= lo && stands(n - 1) < t && (n === layout.lines || hi < stands(n + 1));
	}

	private owed(s: InkStroke, top: number): number {
		const shown = this.retakeDy(s), a = s.lineAnchor!, dy = top - a.top;
		return this.follow.offsetOf(s.id) !== undefined || !this.vouchedAnywhere(s) || this.boxLater.has(a) || !(Math.abs(dy) <= MAX_LINE_CORRECTION) ? shown : Math.abs(dy) < SAME_DY ? 0 : dy;
	}

	private awaitBox(a: LineAnchor, dy: number): void {
		this.boxLater.set(a, this.layoutEpoch);
		this.boxLaterHeld.set(a, dy);
	}

	private place(s: InkStroke, n: number, top: number, key: number, dy: number, sig: LineSignature): void {
		const a = s.lineAnchor!;
		a.line = n;
		a.top = top - dy;
		a.y = s.bbox.y;
		a.key = key;
		a.width = sig.width;
		a.fontPx = sig.fontPx;
		this.hashLater(s);
	}

	private heldBefore(s: InkStroke, a: LineAnchor, before: DocBefore): boolean {
		if (!underRatio(a, this.sig) || !Number.isInteger(a.line) || a.line < 1 ||
			a.line > before.lines || Math.abs(a.y - s.bbox.y) > Y_SLACK) return false;
		return this.keyBefore(a.line, before) === a.key;
	}

	private keyBefore(n: number, before: DocBefore): number {
		let key = this.keys.get(n);
		if (key === undefined) {
			key = lineKey(before.line(n).text);
			this.keys.set(n, key);
		}
		return key;
	}

	private lastDy(s: InkStroke): number {
		return this.dys.get(s)?.dy ?? 0;
	}

	inherit(piece: InkStroke, parent: InkStroke): void {
		this.current(parent);
		if (parent.lineAnchor) piece.lineAnchor = pieceAnchor(parent, piece);
		byPlace.set(piece, byPlace.get(parent) ?? NaN);
		if (piece.lineAnchor && this.laterSet.has(parent)) this.hashLater(piece);
		else if (piece.lineAnchor && this.vouchedAnywhere(parent)) this.vouch(piece);
		this.stamp(piece);
		const placed = placedAt.get(parent);
		if (placed !== undefined) placedAt.set(piece, placed);
		const memo = this.dys.get(parent);
		if (memo && piece.lineAnchor) this.setDy(piece, memo.epoch, memo.dy);
	}

	closeWindow(path: string, src: readonly InkStroke[]): boolean {
		this.own(path);
		this.markPending();
		const layout = this.layout();
		if (!layout || !this.window || !this.closeRead(layout)) return false;
		return this.readAgain(this.anchoredIn(src), layout);
	}

	besideUntied(path: string, ink: readonly InkStroke[], src: readonly InkStroke[], moved = false): boolean {
		this.own(path);
		const layout = this.sig ? this.layout() : null;
		if (!layout || layout.old) return false;
		let left = Infinity, right = -Infinity, top = Infinity, low = -Infinity;
		for (const { bbox: b } of ink) {
			left = Math.min(left, b.x);
			right = Math.max(right, b.x + b.width);
			top = Math.min(top, b.y);
			low = Math.max(low, b.y + b.height);
		}
		const px = layout.pxPerWorld, own = new Set(ink.map((s) => s.id));
		let near = (shownPx(layout, top * px) - layout.lineTop(layout.lines + 1)) / px, untied = false;
		if (!(near >= 0 && near < Infinity)) return false;
		for (const s of src) {
			if (own.has(s.id)) continue;
			const b = s.bbox, y = b.y + this.dyOf(s);
			const gap = Math.hypot(Math.max(0, b.x - right, left - b.x - b.width), Math.max(0, y - low, top - y - b.height));
			if (!(gap <= near)) continue;
			const free = this.follow.offsetOf(s.id) === undefined && !(s.lineAnchor && this.honoured(s, s.lineAnchor, layout) !== null);
			if (gap < near || !free) untied = free;
			near = gap;
		}
		return untied && (moved || this.guessedFrom(1, layout.lines - 1, layout) !== Infinity);
	}

	anchorNew(path: string, s: InkStroke): boolean {
		this.own(path);
		const sig = this.sig;
		if (!sig) return false;
		const layout = this.layout();
		if (!layout || layout.old) return false;
		const a = this.take(s, layout, sig, 0);
		if (!a) return false;
		s.lineAnchor = a;
		this.hashLater(s);
		this.stamp(s);
		placedAt.set(s, changeCount);
		this.setDy(s, this.epoch, 0);
		if (!this.boxLater.has(a)) return false;
		this.newWaits.set(s, a);
		return true;
	}

	relist(src: readonly InkStroke[]): void {
		for (const h of new Set([this, ...(this.peers ?? []), ...(holdersOf.get(src) ?? [])])) {
			if (h.anchored) h.anchored.stale = true;
			if (h.free) h.free.anchored = true;
		}
	}

	private get head(): number {
		return this.floor + this.log.length;
	}

	private append(e: Shift): void {
		if (this.log.length >= SHIFT_LOG_CAP) this.foldLog();
		if (this.log.length === 0) holdLineAnchors(this);
		this.log.push(e);
	}

	fold(): void {
		this.foldLog();
		this.settleLater();
	}

	private foldLog(): void {
		if (this.log.length === 0) return;
		const list = this.anchored?.list;
		if (list) for (const s of list) this.resolve(s);
		for (const s of this.gone.values()) this.resolve(s);
		for (const s of this.stoodIns()) this.resolve(s);
		this.floor += this.log.length;
		this.log.length = 0;
		if (this.later.length === 0) releaseLineAnchors(this);
	}

	private resolve(s: InkStroke): void {
		const log = this.log;
		if (log.length === 0) return;
		const head = this.head, g = this.gens.get(s) ?? this.floor;
		if (g >= head) return;
		this.gens.set(s, head);
		const a = s.lineAnchor;
		if (!a) return;
		const track = !this.laterSet.has(s);
		const carry = track && a.above !== undefined;
		let held = 0;
		for (let i = Math.max(0, g - this.floor); i < log.length; i++) {
			const e = log[i]!;
			let d: number;
			if (e.kind === "measure") {
				d = measuredSpanAbove(e, a.line, placedAt.get(s) ?? -1);
			} else if (a.line < e.first) {
				continue;
			} else if (a.line > e.last) {
				if (carry) a.above = (a.above! + Math.imul(this.gainOf(e), abovePow(a.line - 1 - e.last))) >>> 0;
				a.line += e.shift;
				d = e.grew;
			} else {
				if (!this.heldIn(s, a, e) || !Number.isFinite(s.bbox.y) || !Number.isFinite(anchorHeight(s))) {
					this.dropDy(s);
					return;
				}
				if (this.retakeIn(s, a, e)) this.vouch(s);
				liftOf.delete(a);
				continue;
			}
			if (d === 0 && !(a.top === 0 && Object.is(a.top, -0))) continue;
			if (held === 0) held = carriedOf.get(s) === a ? 1 : this.follow.memberMap.has(s.id) ? 2 : 3;
			if (held === 1) continue;
			a.top += d;
			if (held === 2 && d !== 0) liftOf.set(a, (liftOf.get(a) ?? 0) + d);
		}
		this.alike(a);
	}

	private gainOf(e: EditShift): number {
		if (e.gain !== null) return e.gain;
		let was = e.above, now = e.above;
		for (let n = e.first; n <= e.last; n++) was = aboveMix(was, this.shiftKey(e, n, true));
		for (let n = e.first; n <= e.last + e.shift; n++) now = aboveMix(now, this.shiftKey(e, n, false));
		e.gain = (now - was) >>> 0;
		return e.gain;
	}

	private heldIn(s: InkStroke, a: LineAnchor, e: EditShift): boolean {
		if (!underRatio(a, e.sig) || !Number.isInteger(a.line) || a.line < 1 || a.line > e.before.lines ||
			Math.abs(a.y - s.bbox.y) > Y_SLACK) return false;
		return a.key === this.shiftKey(e, a.line, true);
	}

	private retakeIn(s: InkStroke, a: LineAnchor, e: EditShift): boolean {
		if (e.block) {
			this.retakeShownIn(s, a, e);
			return true;
		}
		const hash = (line: number, before: boolean): number => {
			let above = e.above;
			for (let k = e.first; k < line; k++) above = aboveMix(above, this.shiftKey(e, k, before));
			return above;
		};
		const free = this.follow.offsetOf(s.id) === undefined, homes = (e.homes ??= new Map(e.own.map((l, i) => [l, i]))), wrong = free ? this.wrongBy(s, () => hash(a.line, true)) : 0;
		if (wrong !== 0) {
			this.stayWrong(a, wrong, e.first, homes.get(a.line), e.gained, (n) => this.shiftKey(e, n, false), (n) => hash(n, false));
			return false;
		}
		const dy = this.owed(s, e.was[a.line - e.first]!);
		const t = e.tops, y = shownWorld(e.shown, anchorHeight(s) + dy);
		let lo = 0, hi = t.length - 2;
		while (lo < hi) {
			const mid = (lo + hi + 1) >> 1;
			if (t[mid]! <= y) lo = mid;
			else hi = mid - 1;
		}
		const home = free && byPlace.get(s) !== a.key ? (homes.get(a.line) ?? -1) : -1;
		if (home >= 0 && e.first + home === a.line && e.gained[home] === 0 && this.untouched(a, e)) return true;
		if (home >= 0) a.top += e.gained[(lo = home)]!;
		else {
			a.top = t[lo]! + (e.lifts[lo] || 0) + (e.overs && this.attached(s) ? e.overs[lo]! : 0) - dy;
			if (Number.isNaN(e.lifts[lo])) this.awaitBox(a, dy);
		}
		const n = e.first + lo;
		a.line = n;
		a.y = s.bbox.y;
		a.key = this.shiftKey(e, n, false);
		byPlace.set(s, e.hid[lo] && home < 0 ? a.key : NaN);
		a.width = e.sig.width;
		a.fontPx = e.sig.fontPx;
		a.above = hash(n, false);
		if (a.kept && !oneLine.has(a.kept)) delete a.kept;
		return true;
	}

	private retakeShownIn(s: InkStroke, a: LineAnchor, e: EditShift): void {
		const dy = this.retakeDy(s);
		const t = e.tops, y = shownWorld(e.shown, anchorHeight(s) + dy);
		let lo = 0, hi = t.length - 2;
		while (lo < hi) {
			const mid = (lo + hi + 1) >> 1;
			if (t[mid]! <= y) lo = mid;
			else hi = mid - 1;
		}
		const n = e.first + lo;
		a.line = n;
		a.top = t[lo]! + (e.overs && this.attached(s) ? e.overs[lo]! : 0) - dy;
		a.y = s.bbox.y;
		a.key = this.shiftKey(e, n, false);
		byPlace.set(s, e.hid[lo] ? a.key : NaN);
		a.width = e.sig.width;
		a.fontPx = e.sig.fontPx;
		let above = e.above;
		for (let k = e.first; k < n; k++) above = aboveMix(above, this.shiftKey(e, k, false));
		a.above = above;
		if (a.kept && !oneLine.has(a.kept)) delete a.kept;
	}

	private untouched(a: LineAnchor, e: EditShift): boolean {
		for (let n = e.first; n <= a.line; n++) if (this.shiftKey(e, n, false) !== this.shiftKey(e, n, true)) return false;
		return true;
	}

	private shiftKey(e: EditShift, n: number, before: boolean): number {
		const keys = (e.keys ??= new Map<number, number>());
		const at = before ? n : -n;
		let key = keys.get(at);
		if (key === undefined) {
			key = lineKey((before ? e.before : e.after).line(n).text);
			keys.set(at, key);
		}
		return key;
	}

	private measureWindow(w: { ranges: LineRange[]; guess: Float64Array[]; bare: boolean[] }, layout: LineLayout): boolean {
		const px = layout.pxPerWorld;
		let moved = false;
		const measured = w.ranges.map((r, j) => {
			const g = w.guess[j]!, m = new Float64Array(g.length);
			for (let k = g.length - 1, below = foot(layout, r.to + 1); k >= 0; k--) {
				if (k < g.length - 1 && (k === 0 || !joined(layout, r.from + k - 1))) below = r.from + k;
				m[k] = (w.bare[j] ? this.top(r.from + k, layout) : layout.lineTop(below)) / px;
			}
			if (m.some((t, k) => t - m[0]! !== g[k]! - g[0]!)) moved = true;
			return m;
		});
		if (!moved || (this.anchored?.list.length ?? 0) === 0) return false;
		this.append({ kind: "measure", ranges: w.ranges, guess: w.guess, measured });
		return true;
	}

	setSignature(sig: LineSignature, anew = false, fontZoom = this.heightsZoom): boolean {
		const old = this.sig;
		if (old && !anew && underSignature(old, sig)) {
			if (old.charWidth !== sig.charWidth) this.sig = { ...old, charWidth: sig.charWidth };
			if (fontZoom === this.heightsZoom) return false;
		} else this.sig = sig;
		this.heightsZoom = fontZoom;
		this.keys.clear();
		this.forgetHeights();
		this.settling = [];
		return true;
	}
}
