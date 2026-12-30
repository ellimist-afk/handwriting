import type { BBox, InkStroke } from "../ink/Stroke";
import { SAME_PLACE } from "./AttachFollow";
import { strokeRev } from "../ink/StrokeRev";
import { alignShown, attachmentMembership, cellStart, isOpaqueAttachment, resolveTarget, startsUndrawn, tableAround, tableCellIn, type AttachmentData, type AttachmentRecord } from "./InkAttachments";
import { aboveOf, anchorHeight, lineKey, newAboveRun, shiftedStroke, underRatio, type AboveRun, type LineSignature } from "./LineAnchor";

export interface BlockBox {
	top: number;
	height: number;
	roomTop?: number;
	textTop?: number;
	textFoot?: number;
}

function footOf(box: BlockBox): number {
	return box.textFoot ?? box.top + box.height;
}

export interface PlacedPicture {
	top: number;
	height: number;
	gap: number;
	push: number;
	lead: number;
	scale?: number;
}

export interface BlockInEditor {
	column: number;
	row: number;
	pitch: number;
	height: number;
	scale: number;
	left: number;
	right: number;
}

export interface PlacedBlock {
	line: number;
	height(width: number, row: number): number | null;
	inEditor?(width: number): BlockInEditor | null;
	picture(): PlacedPicture | null;
}

export interface BlockLines {
	lineStart: number;
	lineEnd: number;
	box(): BlockBox | null;
	lineHeight(): number;
	node?: HTMLElement;
	lastText?(): LineText | null;
	rows?(): BlockRows | null;
	table?(index: number, count: number, rows: number, ncol: number): BlockTable | null;
}

export interface LineText {
	words: number[][];
	space: number;
	letters: number;
	pitch: number;
	mixed?: boolean;
}

export interface BlockTable {
	text(row: number, col: number): string | null;
	charAt(row: number, col: number, k: number): { left: number; top: number } | null;
}

export interface BlockRows {
	kind: "list" | "code" | "breaks";
	count: number;
	top(k: number): number | null;
}

const FENCE = /^ {0,3}(`{3,}|~{3,})/;

export function rowTopIn(lines: readonly string[], b: BlockLines, i: number): number | null {
	const rows = b.rows?.() ?? null;
	if (!rows) return null;
	const n = b.lineEnd - b.lineStart + 1;
	let k = i - b.lineStart;
	if (rows.kind === "code") {
		const open = FENCE.test(lines[b.lineStart] ?? "");
		const close = open && n > 1 && FENCE.test(lines[b.lineEnd] ?? "");
		if (rows.count !== n - (open ? 1 : 0) - (close ? 1 : 0)) return null;
		if (open) k -= 1;
	} else if (rows.count !== n) return null;
	if (k < 0 || k >= rows.count) return null;
	const top = rows.top(k);
	return top !== null && Number.isFinite(top) ? top : null;
}

export interface LineSpans {
	lines: readonly string[];
	blocks: readonly BlockLines[];
	skip: readonly { from: number; to: number }[];
	kept?: readonly (KeptRun & { lineHeight: number })[];
	blankHeight?(above: number, below: number): number;
	column?(): ViewColumn | null;
	view?: "own" | "editor";
	editorColumn?: number;
	placed?: readonly PlacedBlock[];
}

export interface ViewColumn {
	width: number;
	fontPx: number;
}

export interface KeptRun {
	from: number;
	to: number;
	above: number;
	below: number;
}

const Y_SLACK = 0.5;
const SAME_DY = 1e-3;
const IN_PLACE = 2.5;

export function splitLines(text: string): string[] {
	const out = text.split("\n");
	for (let i = 0; i < out.length; i++) {
		const l = out[i]!;
		if (l.endsWith("\r")) out[i] = l.slice(0, -1);
	}
	return out;
}

function blankLine(spans: LineSpans, i: number): boolean {
	for (const r of spans.skip) if (i >= r.from && i <= r.to) return true;
	const l = spans.lines[i];
	return l !== undefined && l.trim() === "";
}

function blockAt(blocks: readonly BlockLines[], i: number): number {
	let lo = 0, hi = blocks.length - 1, above = -1;
	while (lo <= hi) {
		const mid = (lo + hi) >> 1;
		const b = blocks[mid]!;
		if (i < b.lineStart) hi = mid - 1;
		else if (i > b.lineEnd) {
			above = mid;
			lo = mid + 1;
		} else return mid;
	}
	return -(above + 2);
}

export function lineTopIn(spans: LineSpans, i: number): number | null {
	if (!Number.isInteger(i) || i < 0 || i >= spans.lines.length) return null;
	const at = blockAt(spans.blocks, i);
	if (at >= 0) {
		const b = spans.blocks[at]!;
		const box = b.box();
		if (!box) return null;
		const text = box.textTop ?? box.top;
		if (i === b.lineStart) return text;
		const row = rowTopIn(spans.lines, b, i);
		if (row !== null) return box.top + row;
		const shared = box.textFoot === undefined ? box.height - (text - box.top) : box.textFoot - text;
		return text + ((i - b.lineStart) * shared) / (b.lineEnd - b.lineStart + 1);
	}
	if (!blankLine(spans, i)) return null;
	const aboveAt = -at - 2;
	const above = aboveAt >= 0 ? spans.blocks[aboveAt]! : null;
	const below = spans.blocks[aboveAt + 1] ?? null;
	const clear = (from: number, to: number): boolean => {
		for (let j = from; j <= to; j++) if (!blankLine(spans, j)) return false;
		return true;
	};
	const up = above && clear(above.lineEnd + 1, i - 1) ? i - above.lineEnd : Infinity;
	const down = below && clear(i + 1, below.lineStart - 1) ? below.lineStart - i : Infinity;
	if (up === Infinity && down === Infinity) return null;
	const kept = spans.kept?.find((r) => i >= r.from && i <= r.to);
	const topUnder = (box: BlockBox): number => (spans.placed ? (box.textTop ?? box.top) - picturesIn(spans, aboveAt + 1, i, false) : box.top);
	const footOver = (box: BlockBox): number => (spans.placed ? footOf(box) + picturesIn(spans, aboveAt + 1, i, true) : box.top + box.height);
	if (down === 1) {
		const box = below!.box();
		return box ? topUnder(box) - (kept?.lineHeight ?? below!.lineHeight()) : null;
	}
	if (kept) {
		const box = (up !== Infinity ? above : below)!.box();
		if (!box) return null;
		return up !== Infinity ? (box.roomTop ?? footOver(box)) + (up - 1) * kept.lineHeight : topUnder(box) - down * kept.lineHeight;
	}
	if (up !== Infinity) {
		const box = above!.box();
		return box ? footOver(box) + (up - 1) * above!.lineHeight() : null;
	}
	let run = 0;
	for (let j = i - 1; j >= 0 && blankLine(spans, j); j--) if (!spans.skip.some((r) => j >= r.from && j <= r.to)) run++;
	const box = below!.box();
	return box ? topUnder(box) + run * below!.lineHeight() : null;
}

function picturesIn(spans: LineSpans, gap: number, i: number, over: boolean): number {
	let h = 0;
	for (const b of spans.placed ?? []) {
		if ((b.line <= i) !== over) continue;
		const p = b.picture();
		if (p && p.gap === gap) h += p.lead + p.push;
	}
	return h;
}

interface Stood {
	line: number;
	height: number;
	picture: PlacedPicture | null;
}

const NONE: readonly Stood[] = [];
const ANY_WIDTH = 1e6;
const stoodOf = new WeakMap<LineSpans, { width: number; zoom: number; out: readonly Stood[] }>();

function editorWidth(spans: LineSpans, zoom: number, sig: { readonly width: number; readonly fontPx: number } | null): number {
	const col = spans.column?.() ?? null;
	if (sig && sig.width > 0 && sig.fontPx > 0) return col && col.fontPx > 0 ? (sig.width * col.fontPx) / (sig.fontPx * zoom) : sig.width;
	return col && col.width > 0 ? col.width / zoom : ANY_WIDTH;
}

function stoodIn(spans: LineSpans, zoom: number, sig: { readonly width: number; readonly fontPx: number } | null): readonly Stood[] {
	const placed = spans.placed;
	if (!placed || placed.length === 0) return NONE;
	const width = editorWidth(spans, zoom, sig), was = stoodOf.get(spans);
	if (was && was.width === width && was.zoom === zoom) return was.out;
	const out = placed.map((b): Stood => {
		const picture = b.picture(), at = blockAt(spans.blocks, b.line), above = at >= 0 ? at - 1 : -at - 2;
		const height = b.height(width, blankOf(spans, above) / zoom);
		return { line: b.line, height: height ?? (picture ? picture.height / zoom : 0), picture };
	});
	stoodOf.set(spans, { width, zoom, out });
	return out;
}

function heightOver(stood: readonly Stood[], i: number): number {
	let h = 0;
	for (const b of stood) if (b.line <= i) h += b.height;
	return h;
}

function blankPx(spans: LineSpans, above: number): number {
	if (spans.blankHeight) return spans.blankHeight(above, above + 1 < spans.blocks.length ? above + 1 : -1);
	return (spans.blocks[above] ?? spans.blocks[above + 1])?.lineHeight() ?? 0;
}

interface Down {
	line: number;
	px: number;
	stuck: boolean;
	at: number[];
}

interface LineReads {
	kept: LineSpans["kept"];
	tops: Map<number, number | null>;
	blanks: Map<number, number>;
	rows: Map<number, number>;
	down: Map<number, Down>;
}

const readsOf = new WeakMap<LineSpans, LineReads>();

function readsIn(spans: LineSpans): LineReads {
	let reads = readsOf.get(spans);
	if (!reads || reads.kept !== spans.kept) readsOf.set(spans, (reads = { kept: spans.kept, tops: new Map(), blanks: new Map(), rows: new Map(), down: new Map() }));
	return reads;
}

function topOf(spans: LineSpans, i: number): number | null {
	const { tops } = readsIn(spans);
	let top = tops.get(i);
	if (top === undefined) tops.set(i, (top = lineTopIn(spans, i)));
	return top;
}

function blankOf(spans: LineSpans, above: number): number {
	const { blanks } = readsIn(spans);
	let px = blanks.get(above);
	if (px === undefined) blanks.set(above, (px = blankPx(spans, above)));
	return px;
}

function rowOf(spans: LineSpans, at: number): number {
	const { rows } = readsIn(spans), b = spans.blocks[at]!;
	let px = rows.get(at);
	if (px === undefined) rows.set(at, (px = b.lineStart === b.lineEnd ? b.lineHeight() : 0));
	return px;
}

export function editorSpan(spans: LineSpans, from: number, to: number, zoom: number): number {
	if (to <= from) return 0;
	const { down } = readsIn(spans);
	let d = down.get(from);
	if (!d) down.set(from, (d = { line: from, px: 0, stuck: false, at: [] }));
	while (!d.stuck && d.line < to) {
		const i = d.line, at = blockAt(spans.blocks, i);
		d.at[i - from] = d.px;
		if (at < 0) {
			d.px += spans.kept?.find((r) => i >= r.from && i <= r.to)?.lineHeight ?? blankOf(spans, -at - 2);
			d.line++;
			continue;
		}
		const b = spans.blocks[at]!, box = b.box(), top = topOf(spans, i);
		if (!box || top === null) d.stuck = true;
		else if (to <= b.lineEnd) break;
		else {
			d.px += Math.max(rowOf(spans, at), footOf(box) - top);
			d.line = b.lineEnd + 1;
		}
	}
	if (to === d.line || (d.stuck && to > d.line)) return d.px / zoom;
	const at = blockAt(spans.blocks, to), start = at < 0 ? to : Math.max(from, spans.blocks[at]!.lineStart), px = d.at[start - from]!;
	const top = start === to ? null : topOf(spans, start);
	return (top === null ? px : px + Math.max(0, (topOf(spans, to) ?? top) - top)) / zoom;
}

function shownTopOf(spans: LineSpans, b: Stood): number | null {
	if (b.picture) return b.picture.top;
	const top = topOf(spans, b.line), last = spans.blocks[spans.blocks.length - 1]?.box();
	return top ?? (last ? footOf(last) : null);
}

function freeDy(spans: LineSpans, stood: readonly Stood[], i: number, view: number, top: number, y: number, foot: number, zoom: number): number {
	const last = spans.blocks[spans.blocks.length - 1], under = y >= top + heightOver(stood, i) - Y_SLACK;
	let dy = view / zoom - top, past = 0;
	for (const b of stood) {
		const over = b.line <= i, p = b.picture;
		if (!over && last && i < last.lineStart) break;
		if (over && under) {
			dy -= b.height;
			past += b.height;
			continue;
		}
		const at = top + past + (over ? -editorSpan(spans, b.line, i, zoom) : editorSpan(spans, i, b.line, zoom));
		past += b.height;
		if (y < at - Y_SLACK) {
			if (over && p && p.top < view) dy -= p.push / zoom;
		} else if (foot > at + b.height + Y_SLACK) {
			dy += (over || !p ? 0 : (p.lead + p.push) / zoom) - b.height;
		} else {
			const shown = shownTopOf(spans, b);
			return shown === null ? dy : shown / zoom - at;
		}
	}
	return dy;
}

const aboveRuns = new WeakMap<readonly string[], AboveRun>();

function aboveIn(lines: readonly string[], i: number): number {
	let run = aboveRuns.get(lines);
	if (!run) aboveRuns.set(lines, (run = newAboveRun()));
	return aboveOf(run, i + 1, (k) => lineKey(lines[k - 1]!));
}

export function embedInkDy(s: InkStroke, spans: LineSpans | null, zoom = 1, sig?: LineSignature | null): number {
	return anchoredDy(s, spans, zoom, sig) ?? 0;
}

function anchoredDy(s: InkStroke, spans: LineSpans | null, zoom: number, sig?: LineSignature | null, attached = false): number | null {
	const i = spans ? anchorLine(s, spans, sig) : null;
	if (i === null) return null;
	const a = s.lineAnchor!, b = s.bbox, stood = attached ? NONE : stoodIn(spans!, zoom, sig ?? a);
	const top = stood.length === 0 ? lineTopIn(spans!, i) : topOf(spans!, i);
	if (top === null) return null;
	const dy = stood.length === 0 ? top / zoom - a.top : freeDy(spans!, stood, i, top, a.top, b.y, b.y + b.height, zoom);
	if (!Number.isFinite(dy)) return null;
	return Math.abs(dy) < SAME_DY ? 0 : dy;
}

function anchorLine(s: InkStroke, spans: LineSpans, sig?: LineSignature | null): number | null {
	const a = s.lineAnchor;
	if (!a) return null;
	if (sig !== undefined && !underRatio(a, sig)) return null;
	if (!Number.isInteger(a.line) || a.line < 1 || a.line > spans.lines.length) return null;
	if (Math.abs(a.y - s.bbox.y) > Y_SLACK) return null;
	const i = a.line - 1;
	if (spans.skip.some((r) => i >= r.from && i <= r.to)) return null;
	if (lineKey(spans.lines[i]!) !== a.key) return null;
	if (a.above !== undefined && a.above !== aboveIn(spans.lines, i)) return null;
	return i;
}

function tailMove(
	strokes: readonly InkStroke[], spans: LineSpans, zoom: number, sig: LineSignature | null, cells: ReadonlyMap<string, unknown> | null,
	inText: ReadonlyMap<string, unknown> | null, records: readonly AttachmentData[] | null | undefined
): ((y: number, foot: number) => number | null) | null {
	const last = spans.blocks[spans.blocks.length - 1];
	if (!last) return null;
	const kept = new Map<string, number>();
	for (const r of records ?? []) if (!isOpaqueAttachment(r) && !r.id.startsWith("att-picture-line-")) for (const id of r.strokeIds) kept.set(id, r.shown?.dy ?? 0);
	let best: { line: number; dy: number; top: number; attached: boolean } | null = null;
	for (const s of strokes) {
		if (!s.lineAnchor || cells?.has(s.id)) continue;
		const i = anchorLine(s, spans, sig);
		if (i === null || i < last.lineStart || (best && i <= best.line)) continue;
		const attached = inText?.has(s.id) === true, dy = anchoredDy(s, spans, zoom, sig, attached), by = kept.get(s.id) ?? 0;
		if (dy !== null) best = { line: i, dy: dy - by, top: s.lineAnchor.top + by, attached };
	}
	if (!best) return null;
	const end = spans.lines.length - 1, from = lineTopIn(spans, best.line);
	const box = end <= last.lineEnd ? last.box() : null, endTop = box ? null : lineTopIn(spans, end);
	const viewFoot = box ? footOf(box) : endTop === null ? null : endTop + last.lineHeight();
	if (from === null || viewFoot === null) return null;
	const stood = stoodIn(spans, zoom, sig);
	if (stood.length === 0) {
		const { dy } = best, foot = best.top + (viewFoot - from) / zoom;
		return (y) => (y >= foot - Y_SLACK ? dy : null);
	}
	const { line } = best, top = best.top - (best.attached ? heightOver(stood, line) : 0);
	let foot = top + (viewFoot - from) / zoom;
	if (!box) for (const b of stood) if (b.line > line && b.line <= end && b.picture) foot -= (b.picture.lead + b.picture.push) / zoom;
	return (y, bottom) => {
		let past = heightOver(stood, line), h = y - past;
		for (const b of stood) {
			if (b.line <= line) continue;
			h -= Math.min(b.height, Math.max(0, y - (top + past + editorSpan(spans, line, b.line, zoom))));
			past += b.height;
		}
		return h >= foot - Y_SLACK ? freeDy(spans, stood, line, from, top, y, bottom, zoom) : null;
	};
}

function bodyStart(spans: LineSpans): number {
	return spans.skip.reduce((t, r) => (r.from <= t ? Math.max(t, r.to + 1) : t), 0);
}

function runAt(spans: LineSpans, i: number, top: number): KeptRun | null {
	const skipped = (j: number) => spans.skip.some((r) => j >= r.from && j <= r.to);
	const at = blockAt(spans.blocks, i);
	if (at >= 0 || skipped(i) || !blankLine(spans, i)) return null;
	const aboveAt = -at - 2, above = aboveAt >= 0 ? spans.blocks[aboveAt]! : null, below = spans.blocks[aboveAt + 1];
	if (!below) return null;
	const from = above ? above.lineEnd + 1 : top, to = below.lineStart - 1;
	if (to - from < 1 || i > to || i < from) return null;
	for (let j = from; j <= to; j++) if (skipped(j) || !blankLine(spans, j)) return null;
	return { from, to, above: above ? aboveAt : -1, below: aboveAt + 1 };
}

export function keptRuns(strokes: readonly InkStroke[], spans: LineSpans, sig: LineSignature | null): KeptRun[] {
	const out: KeptRun[] = [];
	const top = bodyStart(spans);
	for (const s of strokes) {
		const i = s.lineAnchor ? anchorLine(s, spans, sig) : null;
		if (i === null || out.some((r) => i >= r.from && i <= r.to)) continue;
		const run = runAt(spans, i, top);
		if (run && i < run.to) out.push(run);
	}
	return out.sort((a, b) => a.from - b.from);
}

interface EditorMark {
	line: number;
	top: number;
	start?: true;
}

interface EditorStep {
	line: number;
	block: number;
	top: number;
	foot: number;
	hand?: Stood;
}

function editorMarks(strokes: readonly InkStroke[], spans: LineSpans, sig: LineSignature | null, kept: ReadonlyMap<string, number>, cells: ReadonlyMap<string, unknown> | null, stood: readonly Stood[], inText: ReadonlyMap<string, unknown> | null): EditorMark[] {
	const out: EditorMark[] = [];
	for (const s of strokes) {
		if (cells?.has(s.id)) continue;
		const i = s.lineAnchor ? anchorLine(s, spans, sig) : null;
		let top = i === null ? NaN : s.lineAnchor!.top + (kept.get(s.id) ?? 0);
		if (i === null || !Number.isFinite(top)) continue;
		const at = blockAt(spans.blocks, i), b = at >= 0 ? spans.blocks[at]! : null;
		if (b && i > b.lineStart && rowTopIn(spans.lines, b, i) === null) continue;
		if (stood.length > 0 && !inText?.has(s.id)) top += heightOver(stood, i);
		out.push({ line: i, top });
	}
	return out.sort((a, b) => b.top - a.top || b.line - a.line);
}

const COLUMN_SLACK = 1;

function sameColumn(spans: LineSpans, sig: LineSignature | null): boolean {
	if (spans.view === "editor") return atEditorColumn(spans, sig);
	if (!sig || !(sig.width > 0) || !(sig.fontPx > 0)) return spans.view === "own";
	const col = spans.column?.() ?? null;
	if (!col || !(col.width > 0) || !(col.fontPx > 0)) return true;
	const r = col.fontPx / sig.fontPx;
	return Math.abs(col.width - sig.width * r) <= Math.ceil(sig.charWidth * r) + COLUMN_SLACK;
}

function atEditorColumn(spans: LineSpans, sig: LineSignature | null): boolean {
	const col = spans.column?.() ?? null, at = spans.editorColumn ?? 0;
	if (!col || !(col.width > 0) || !(col.fontPx > 0) || !(at > 0)) return false;
	const sized = sig !== null && sig.fontPx > 0;
	const r = sized ? col.fontPx / sig.fontPx : 1;
	const char = sized && sig.charWidth > 0 ? Math.ceil(sig.charWidth * r) : 0;
	return Math.abs(col.width - at * r) <= char + COLUMN_SLACK;
}

const FOOTNOTE = /^ {0,3}\[\^[^\]\s]+\]:/;
const OPENS_BLOCK = /^ {0,3}(#{1,6}(\s|$)|[-*+]\s|\d{1,9}[.)]\s|>|([-*_][ \t]*){3,}$)/;
const neverDrawnRuns = new WeakMap<readonly string[], Uint8Array>();

function neverDrawn(lines: readonly string[], i: number): boolean {
	let marks = neverDrawnRuns.get(lines);
	if (!marks) neverDrawnRuns.set(lines, (marks = neverDrawnOf(lines)));
	return marks[i] === 1;
}

function neverDrawnOf(lines: readonly string[]): Uint8Array {
	const out = new Uint8Array(lines.length);
	let comment = false, footnote = false, fence: string | null = null;
	for (let i = 0; i < lines.length; i++) {
		const l = lines[i]!;
		if (fence !== null) {
			if (FENCE.exec(l)?.[1]?.[0] === fence) fence = null;
			continue;
		}
		if (l.trim() === "") {
			footnote = false;
			continue;
		}
		if (!comment) {
			const open = FENCE.exec(l);
			if (open) {
				fence = open[1]![0]!;
				footnote = false;
				continue;
			}
			if (FOOTNOTE.test(l)) footnote = true;
			else if (OPENS_BLOCK.test(l)) footnote = false;
		}
		const parts = l.replace(/`[^`]*`/g, "``").split("%%");
		let inside: boolean = comment, only = true;
		for (let k = 0; k < parts.length; k++) {
			if (k > 0) inside = !inside;
			if (!inside && parts[k]!.trim() !== "") only = false;
		}
		comment = inside;
		if (only || footnote) out[i] = 1;
	}
	return out;
}

function markFor(marks: readonly EditorMark[], spans: LineSpans, y: number): EditorMark | null {
	const above = marks.find((m) => m.top <= y + Y_SLACK);
	if (above) return above;
	const first = bodyStart(spans);
	return first < spans.lines.length ? { line: first, top: 0, start: true } : null;
}

function walkEditor(spans: LineSpans, mark: EditorMark, zoom: number, stood: readonly Stood[], visit: (step: EditorStep) => boolean): boolean {
	const n = spans.lines.length;
	let i = mark.line, cur = mark.top, k = 0;
	while (k < stood.length && (mark.start ? stood[k]!.line < i : stood[k]!.line <= i)) k++;
	const hands = (to: number): boolean => {
		for (; k < stood.length && stood[k]!.line <= to; k++) {
			const hand = stood[k]!, top = cur;
			cur += hand.height;
			if (!visit({ line: hand.line, block: -1, top, foot: cur, hand })) return false;
		}
		return true;
	};
	while (i < n) {
		if (!hands(i)) return true;
		const at = blockAt(spans.blocks, i);
		if (at >= 0) {
			const b = spans.blocks[at]!, box = b.box();
			if (!box || !Number.isFinite(box.top) || !(box.height >= 0)) return false;
			const text = box.textTop ?? box.top;
			const px = box.textTop === undefined && box.textFoot === undefined ? box.height : footOf(box) - text;
			if (i > b.lineStart) {
				const row = rowTopIn(spans.lines, b, i);
				if (row === null) return false;
				cur -= (row - (text - box.top)) / zoom;
			}
			const top = cur;
			cur += px / zoom;
			if (!visit({ line: b.lineStart, block: at, top, foot: cur }) || !hands(b.lineEnd)) return true;
			i = b.lineEnd + 1;
			continue;
		}
		const aboveAt = -at - 2, end = (spans.blocks[aboveAt + 1]?.lineStart ?? n) - 1;
		const kept = spans.kept?.find((r) => i >= r.from && i <= r.to);
		const px = kept ? kept.lineHeight : blankPx(spans, aboveAt);
		const h = px / zoom;
		if (!(h > 0) || !Number.isFinite(h)) return false;
		for (; i <= end; i++) {
			if (!hands(i)) return true;
			if (!blankLine(spans, i) && !neverDrawn(spans.lines, i)) return false;
			const top = cur;
			cur += h;
			if (!visit({ line: i, block: -1, top, foot: cur })) return true;
		}
	}
	hands(n);
	return true;
}

function pictureDy(spans: LineSpans, marks: readonly EditorMark[], zoom: number, stood: readonly Stood[], y: number): number | null {
	const mark = markFor(marks, spans, y);
	if (!mark) return null;
	let hit: EditorStep | null = null;
	const walked = walkEditor(spans, mark, zoom, stood, (step) => {
		hit = step;
		return !(step.foot > y + Y_SLACK);
	});
	const at = hit as EditorStep | null;
	if (!walked || !at) return null;
	const box = at.block >= 0 ? spans.blocks[at.block]!.box() : null;
	const view = at.hand ? shownTopOf(spans, at.hand) : at.block >= 0 ? box?.textTop ?? box?.top ?? null : lineTopIn(spans, at.line);
	if (view === null) return null;
	const below = at.hand && y > at.foot + Y_SLACK;
	const dy = below ? (view + (at.hand!.picture?.height ?? 0)) / zoom - at.foot : view / zoom - at.top;
	if (!Number.isFinite(dy)) return null;
	return Math.abs(dy) < SAME_DY ? 0 : dy;
}

export function pictureRuns(
	strokes: readonly InkStroke[], spans: LineSpans, zoom: number, sig: LineSignature | null, images: readonly { y: number; height: number }[],
	kept: ReadonlyMap<string, number>, records: readonly AttachmentData[]
): KeptRun[] {
	const out: KeptRun[] = [];
	if (images.length === 0 || !sameColumn(spans, sig)) return out;
	const stood = stoodIn(spans, zoom, sig);
	const marks = editorMarks(strokes, spans, sig, kept, tableMoves(records, spans, zoom, sig), stood, stood.length > 0 ? attachmentMembership(records) : null);
	const top = bodyStart(spans);
	for (const image of images) {
		const from = image.y, to = image.y + image.height;
		if (!Number.isFinite(from) || !(to - from > Y_SLACK)) continue;
		const mark = markFor(marks, spans, from);
		if (!mark) continue;
		const found: KeptRun[] = [];
		const walked = walkEditor(spans, mark, zoom, stood, (step) => {
			if (step.top >= to - Y_SLACK) return false;
			const across = Math.min(step.foot, to) - Math.max(step.top, from);
			if (step.block < 0 && !step.hand && across > Y_SLACK && !found.some((r) => step.line >= r.from && step.line <= r.to)) {
				const run = runAt(spans, step.line, top);
				if (run) found.push(run);
			}
			return true;
		});
		if (!walked) continue;
		for (const r of found) if (!out.some((k) => k.from === r.from)) out.push(r);
	}
	return out.sort((a, b) => a.from - b.from);
}

const copies = new WeakMap<InkStroke, { dx: number; dy: number; rev: number; copy: InkStroke }>();

export function attachedDx(records: readonly AttachmentData[] | null | undefined): ReadonlyMap<string, number> | null {
	if (!records) return null;
	let out: Map<string, number> | null = null;
	for (const r of records) {
		if (isOpaqueAttachment(r)) continue;
		const dx = r.shown?.dx ?? 0;
		if (!Number.isFinite(dx) || Math.abs(dx) < SAME_DY) continue;
		for (const id of r.strokeIds) (out ??= new Map()).set(id, dx);
	}
	return out;
}

export function mayLinkInTable(records: readonly AttachmentData[] | null | undefined): boolean {
	return !!records?.some((r) => !isOpaqueAttachment(r) && r.target.kind === "range" && r.target.to > r.target.from);
}

const joined = new WeakMap<readonly string[], string>();

function drawnAt(map: Int32Array, from: number, to: number, whole: boolean): number {
	let all = true;
	for (let i = from; i < to && all; i++) all = map[i]! >= 0;
	if (all) return map[from]!;
	if (!whole) return -1;
	for (let i = from; i < map.length; i++) if (map[i]! >= 0) return map[i]!;
	return -1;
}

function sourceTables(text: string, lines: readonly string[], a: number, b: number): readonly number[] {
	const out: number[] = [];
	let at = 0;
	for (let i = 0; i < a && i < lines.length; i++) at += lines[i]!.length + 1;
	for (let i = a; i <= b && i < lines.length; ) {
		const t = lines[i]!.includes("|") ? tableAround(text, at) : null;
		if (!t) {
			at += lines[i]!.length + 1;
			i++;
			continue;
		}
		if (out[out.length - 1] !== t.from) out.push(t.from);
		while (i <= b && i < lines.length && at <= t.to) {
			at += lines[i]!.length + 1;
			i++;
		}
	}
	return out;
}

export function tableMoves(records: readonly AttachmentData[] | null | undefined, spans: LineSpans | null, zoom: number, sig: LineSignature | null): ReadonlyMap<string, { dx: number; dy: number }> | null {
	if (!spans || !mayLinkInTable(records)) return null;
	let text = joined.get(spans.lines);
	let out: Map<string, { dx: number; dy: number }> | null = null;
	const inBlock = new Map<number, readonly number[]>();
	for (const r of records!) {
		if (isOpaqueAttachment(r) || r.target.kind !== "range" || r.target.to <= r.target.from) continue;
		if (!r.layout || !underRatio({ width: r.layout.width, fontPx: r.layout.font }, sig)) continue;
		if (text === undefined) joined.set(spans.lines, (text = spans.lines.join("\n")));
		const target = resolveTarget(r.target, text);
		const t = target && tableAround(text, target.from), cell = t && tableCellIn(t, target.from, target.to);
		if (!target || !t || !cell || startsUndrawn(text, cell, target.from)) continue;
		let line = 0;
		for (let i = text.indexOf("\n"); i !== -1 && i < target.from; i = text.indexOf("\n", i + 1)) line++;
		const at = blockAt(spans.blocks, line), b = at >= 0 ? spans.blocks[at]! : null;
		let own = b ? inBlock.get(at) : undefined;
		if (b && !own) inBlock.set(at, (own = sourceTables(text, spans.lines, b.lineStart, b.lineEnd)));
		const index = own ? own.indexOf(t.from) : -1;
		const table = b && own && index >= 0 ? b.table?.(index, own.length, t.rows.length, t.ncol) ?? null : null;
		const shown = table?.text(cell.row, cell.col) ?? null;
		if (!table || shown === null) continue;
		const k = drawnAt(alignShown(text.slice(cell.from, cell.to), shown), target.from - cell.from, target.to - cell.from, target.from === cellStart(text, cell) && target.to === cell.to);
		const p = k >= 0 ? table.charAt(cell.row, cell.col, k) : null;
		if (!p) continue;
		const dx = p.left / zoom - r.ref.x, dy = p.top / zoom - r.ref.y;
		if (!Number.isFinite(dx) || !Number.isFinite(dy)) continue;
		for (const id of r.strokeIds) (out ??= new Map()).set(id, { dx: Math.abs(dx) < SAME_DY ? 0 : dx, dy: Math.abs(dy) < SAME_DY ? 0 : dy });
	}
	return out;
}

interface GroupRead {
	target: number;
	late: boolean;
	ref: number;
	loose: boolean;
	strokes: { id: string; line: number; top: number; dy: number; by: number; box: BBox }[];
	best: GroupRead["strokes"][number];
	head: number;
	foot: number;
	left: number;
	right: number;
	high: number;
	low: number;
	from: number;
	to: number;
}

function asOne(pieces: readonly Pick<GroupRead, "target" | "late" | "ref" | "loose" | "strokes">[]): GroupRead {
	const strokes = pieces.flatMap((g) => g.strokes), target = Math.min(...pieces.map((g) => g.target)), gap = (line: number): number => Math.abs(line - target);
	const best = strokes.reduce((o, s) => (gap(s.line) < gap(o.line) || (gap(s.line) === gap(o.line) && s.line < o.line) ? s : o)), mids = strokes.map(({ box }) => box.y + box.height / 2), across = strokes.map(({ box }) => box.x + box.width / 2);
	return {
		target, late: pieces.some((g) => g.late), ref: Math.min(...pieces.map((g) => g.ref)), loose: pieces.some((g) => g.loose), strokes, best,
		head: Math.min(...strokes.map(({ box }) => box.y)), foot: Math.max(...strokes.map(({ box }) => box.y + box.height)), left: Math.min(...strokes.map(({ box }) => box.x)), right: Math.max(...strokes.map(({ box }) => box.x + box.width)),
		high: Math.min(...mids), low: Math.max(...mids), from: Math.min(...across), to: Math.max(...across),
	};
}

function together(spans: LineSpans, zoom: number, p: GroupRead, q: GroupRead): boolean {
	const near = blankOf(spans, blockAt(spans.blocks, p.target)) / zoom / 2;
	return Math.max(p.head, q.head) - Math.min(p.foot, q.foot) <= near && Math.max(p.left, q.left) - Math.min(p.right, q.right) <= near
		&& Math.abs(p.best.dy - p.best.by - q.best.dy + q.best.by) <= near / 4 && spans.placed!.every((b) => b.line > p.target === b.line > q.target);
}

const LINE_MARKS = /^\s*(#{1,6}|[-*+]|\d{1,9}[.)])\s+(\[.\]\s+)?/;

const SAME_PITCH = 0.003;
const MIXED_ROWS = 1;

function textRoom(spans: LineSpans, w: number, late: boolean, zoom: number, blank: number, { column, row, pitch }: BlockInEditor): [least: number, most: number] | null {
	const at = blockAt(spans.blocks, w), b = at < 0 ? null : spans.blocks[at]!, text = b?.lineEnd === w ? b.lastText?.() ?? null : null;
	if (!b || !text || !(Math.abs(text.pitch / pitch - 1) <= SAME_PITCH)) return null;
	const line = spans.lines[w]!, own = b.lineHeight() / blank / zoom, heading = /^\s*#/.test(line) && LINE_MARKS.test(line), list = !heading && LINE_MARKS.test(line);
	const marks = Math.max(0, line.replace(LINE_MARKS, "").trimEnd().length - text.letters) * 0.5 * own * blank * zoom, last = text.words.length - 1;
	const whole = text.words.map((parts, k) => [parts.reduce((sum, px) => sum + px, k < last ? text.space : 0)]);
	const most = rowsIn([...whole, [marks]], 0, (column - (list ? 2 * row : 0)) * zoom * (1 - SAME_PITCH));
	if (most === 1) return heading ? [own * row, own * row] : [row, row];
	return heading || late || (text.mixed && most > MIXED_ROWS) ? null : [rowsIn(text.words, text.space, column * zoom * (1 + SAME_PITCH)) * row, (most + (marks > 0 ? 1 : 0)) * row];
}

function rowsIn(words: readonly (readonly number[])[], space: number, column: number): number {
	let rows = 1, at = 0;
	for (const parts of words) for (const [k, px] of parts.entries()) {
		const gap = at > 0 && k === 0 ? space : 0;
		if (at > 0 && at + gap + px > column) [rows, at] = [rows + 1, px];
		else at += gap + px;
		for (; at > column && column > 1 && at < Infinity; at -= column) rows++;
	}
	return rows;
}

const BLOCK_ROWS = 3;
const LEAST_ROW = 0.62;

const between = (g: GroupRead, b: BlockInEditor): boolean => g.from >= b.left && g.to <= b.right;

function groupStep(g: GroupRead, dy: number, at: (y: number) => number): number | null {
	const mid = at((g.head + g.foot) / 2), high = at(g.high), low = at(g.low);
	const to = mid > dy ? Math.min(mid, 2 * Math.min(high, low) - dy) : Math.max(mid, 2 * Math.max(high, low) - dy);
	return (to - dy) * (mid - dy) > 0 && Math.abs(to - dy) > Y_SLACK ? to : null;
}

function putInDy(spans: LineSpans, b: PlacedBlock, zoom: number, width: number, g: GroupRead): number | null {
	const blanks = g.best.line - b.line, p = b.picture(), own = b.inEditor?.(width), size = p?.scale ? p.scale / zoom / (own?.scale ?? 1) : 0, y = g.best.top - blanks * (own?.row ?? 0);
	if (!p || !size || !blankLine(spans, g.best.line) || (own ? !between(g, own) : blanks > 0 || g.late) || g.head < y - SAME_DY || g.foot > y + (own?.height ?? p.height / zoom / size)) return null;
	return groupStep(g, g.best.dy - g.best.by, (h) => p.top / zoom - y - (h - y) * (1 - size));
}

function overBlockDy(spans: LineSpans, zoom: number, sig: LineSignature | null, g: GroupRead): number | null {
	const { line: i, top, by } = g.best, dy = g.best.dy - by, w = g.target, blank = blankOf(spans, blockAt(spans.blocks, w)) / zoom;
	const over = spans.placed!.filter((b) => b.line > w && b.line <= i), width = editorWidth(spans, zoom, sig);
	if (over.length === 0 || g.loose) return null;
	const told = over[0]!.inEditor?.(width);
	if (g.strokes.some((t) => Math.abs(t.top - top - (t.line - i) * (told?.row ?? 0)) > blank / 8 || !spans.lines.slice(i + 1, t.line).every((l) => l.trim() === ""))) return null;
	for (let k = w + 1; k < i; k++) if (!blankLine(spans, k)) return null;
	if (top - g.ref < (told ? (i - w + BLOCK_ROWS - 1) * told.row : (i - w + BLOCK_ROWS) * LEAST_ROW * Math.min(blank, 1.5 * ((spans.column?.()?.fontPx ?? Infinity) / zoom)))) return putInDy(spans, over[0]!, zoom, width, g);
	const laid: BlockInEditor[] = [];
	for (const b of over) {
		const own = b.inEditor?.(width);
		if (!own) return null;
		laid.push(own);
	}
	const { row } = laid[0]!, room = textRoom(spans, w, g.late, zoom, blank, laid[0]!);
	if (!room) return null;
	const free = (top - g.ref - room[0]) / row;
	if (free > -0.5 && free < i - w) return putInDy(spans, over[0]!, zoom, width, g);
	if (g.head >= top - IN_PLACE) return null;
	const tops: number[] = [];
	for (let k = over.length - 1, y = top, under = i; k >= 0; under = over[k--]!.line) tops[k] = y -= (under - over[k]!.line) * row + laid[k]!.height;
	const on = tops.reduce((held, y, k) => (g.head >= y - SAME_DY ? k : held), -1);
	if (on < 0 || g.foot > tops[on]! + laid[on]!.height || !between(g, laid[on]!)) return null;
	const left = (i - w - 1) * row + laid.reduce((h, b) => h + b.height, 0) - (top - g.ref), y = tops[on]!, p = over[on]!.picture();
	if (!p?.scale || room.some((h) => Math.floor((h + left) / row + 0.1) !== 0)) return null;
	const size = p.scale / zoom / laid[on]!.scale;
	return groupStep(g, dy, (h) => p.top / zoom - y - (h - y) * (1 - size));
}

function groupMoves(strokes: readonly InkStroke[], spans: LineSpans, zoom: number, sig: LineSignature | null, records: readonly AttachmentData[] | null | undefined, cells: ReadonlyMap<string, unknown> | null, blocks = false): ReadonlyMap<string, number> | null {
	if (!records || records.length === 0) return null;
	const placed = (blocks && spans.placed) || [], least = placed.length > 0 ? 1 : 2;
	let groupOf: Map<string, AttachmentRecord> | null = null;
	for (const r of records) {
		if (isOpaqueAttachment(r) || r.strokeIds.length < least) continue;
		for (const id of r.strokeIds) (groupOf ??= new Map()).set(id, r);
	}
	if (!groupOf) return null;
	let text: string | undefined;
	const targetLine = (r: AttachmentRecord): Pick<GroupRead, "target" | "late"> | null => {
		if (text === undefined) {
			text = joined.get(spans.lines);
			if (text === undefined) joined.set(spans.lines, (text = spans.lines.join("\n")));
		}
		const target = resolveTarget(r.target, text);
		if (!target || tableAround(text, target.from)) return null;
		let line = 0;
		for (let i = text.indexOf("\n"); i !== -1 && i < target.from; i = text.indexOf("\n", i + 1)) line++;
		return { target: line, late: text.slice(text.lastIndexOf("\n", target.from - 1) + 1, target.from).replace(LINE_MARKS, "").trim() !== "" };
	};
	const reads = new Map<AttachmentRecord, Parameters<typeof asOne>[0][number] | null>();
	for (const s of strokes) {
		const r = groupOf.get(s.id), a = s.lineAnchor;
		if (!r || cells?.has(s.id)) continue;
		const { dx = 0, dy: by = 0 } = r.shown ?? {};
		let read = reads.get(r);
		if (read === undefined) {
			const target = targetLine(r);
			reads.set(r, (read = target && { ...target, ref: r.ref.y + by, loose: false, strokes: [] }));
		}
		if (!read) continue;
		const i = anchorLine(s, spans, sig), dy = i === null ? null : anchoredDy(s, spans, zoom, sig, true);
		if (a && i !== null && dy !== null) read.strokes.push({ id: s.id, line: i, top: a.top + by, dy, by, box: { ...s.bbox, x: s.bbox.x + dx, y: s.bbox.y + by } });
		else read.loose = true;
	}
	let out: Map<string, number> | null = null;
	const all = [...reads.values()].flatMap((g) => (g && g.strokes.length >= least ? [asOne([g])] : [])), left = new Set(all);
	const over = (g: GroupRead): boolean => placed.some((b) => b.line > g.target && b.line <= g.best.line);
	for (const first of [...all.filter(over), ...all]) {
		if (!left.delete(first)) continue;
		const pieces = [first], on = over(first);
		if (on) for (const p of pieces) for (const q of left) if (together(spans, zoom, p, q) && left.delete(q)) pieces.push(q);
		const to = on ? overBlockDy(spans, zoom, sig, pieces.length > 1 ? asOne(pieces) : first) : null;
		for (const g of pieces) for (const s of g.strokes) (out ??= new Map()).set(s.id, to === null ? g.best.dy : to + s.by);
	}
	return out;
}

export function newestAnchorSignature(strokes: readonly InkStroke[]): LineSignature | null {
	let newest: InkStroke | null = null;
	for (const s of strokes) if (s.lineAnchor && (!newest || s.createdAt >= newest.createdAt)) newest = s;
	const a = newest?.lineAnchor;
	return a ? { width: a.width, fontPx: a.fontPx, charWidth: 0 } : null;
}

export function otherLines(strokes: readonly InkStroke[], sig: LineSignature): boolean {
	return strokes.some((s) => !!s.lineAnchor && !underRatio(s.lineAnchor, sig));
}

export function shownStrokes(strokes: readonly InkStroke[], spans: LineSpans | null, zoom = 1, live: LineSignature | null = null, records?: readonly AttachmentData[] | null): readonly InkStroke[] {
	let handed: Map<string, { dx: number; dy: number }> | undefined;
	for (const r of records ?? []) {
		if (isOpaqueAttachment(r) || !r.id.startsWith("att-picture-line-")) continue;
		const { dx = 0, dy = 0 } = r.shown ?? {};
		const offset = { dx: Math.abs(dx) < SAME_PLACE ? 0 : dx, dy: Math.abs(dy) < SAME_PLACE ? 0 : dy };
		for (const id of r.strokeIds) (handed ??= new Map()).set(id, offset);
	}
	if (!spans && !handed) return strokes;
	const sig = live ?? newestAnchorSignature(strokes);
	const dxs = attachedDx(records), cells = spans && tableMoves(records, spans, zoom, sig);
	const groups = spans && groupMoves(strokes, spans, zoom, sig, records, cells, true);
	const inText = spans?.placed && records ? attachmentMembership(records) : null;
	let tail: ReturnType<typeof tailMove> | undefined;
	let out: InkStroke[] | null = null;
	for (let k = 0; k < strokes.length; k++) {
		const s = strokes[k]!, cell = s.lineAnchor ? cells?.get(s.id) : undefined;
		const fixed = handed?.get(s.id) ?? cell;
		const a = fixed ? null : anchoredDy(s, spans, zoom, sig, inText?.has(s.id));
		let dy = fixed ? fixed.dy : a === null ? 0 : groups?.get(s.id) ?? a;
		const dx = fixed ? fixed.dx : a === null ? 0 : dxs?.get(s.id) ?? 0;
		if (!fixed && !s.lineAnchor && spans) {
			if (tail === undefined) tail = tailMove(strokes, spans, zoom, sig, cells, inText, records);
			dy = tail?.(anchorHeight(s), s.bbox.y + s.bbox.height) ?? dy;
		}
		if (dy === 0 && dx === 0) {
			if (out) out.push(s);
			continue;
		}
		out ??= strokes.slice(0, k);
		const rev = strokeRev(s), held = copies.get(s);
		if (held && held.dy === dy && held.dx === dx && held.rev === rev) {
			out.push(held.copy);
			continue;
		}
		const copy = shiftedStroke(s, dy, dx);
		copies.set(s, { dx, dy, rev, copy });
		out.push(copy);
	}
	return out ?? strokes;
}

export interface CachedSection {
	type: string;
	lineStart: number;
	lineEnd: number;
}

export const UNRENDERED = new Set(["yaml", "comment", "footnoteDefinition", "definition"]);

const RENDERED_AS: Record<string, RegExp> = {
	heading: /^H[1-6]$/,
	list: /^(UL|OL)$/,
	code: /^(PRE|DIV)$/,
	table: /^TABLE$/,
	thematicBreak: /^HR$/,
};

export function mapCachedSections(
	sections: readonly CachedSection[],
	tags: readonly (readonly [string, string | null])[]
): CachedSection[] | null {
	const rendered = sections.filter((s) => !UNRENDERED.has(s.type));
	if (rendered.length !== tags.length) return null;
	const bare = rendered.every((s, k) => s.type === "code" || (s.type === "paragraph" ? /^P$/ : (RENDERED_AS[s.type] ?? /^/)).test(tags[k]![0].toUpperCase()));
	for (let k = 0; k < rendered.length; k++) {
		const want = RENDERED_AS[rendered[k]!.type];
		if (!want) continue;
		const [own, child] = tags[k]!;
		const shown = bare || own.toUpperCase() !== "DIV" ? [own, child] : [child];
		if (!shown.some((tag) => tag !== null && want.test(tag.toUpperCase()))) return null;
	}
	return rendered;
}

export function frontmatterOf(lines: readonly string[]): { from: number; to: number } | null {
	if (lines[0] !== "---") return null;
	for (let i = 1; i < lines.length; i++) if (lines[i] === "---" || lines[i] === "...") return { from: 0, to: i };
	return null;
}

export function spansFromCache<B>(
	cache: { sections: readonly CachedSection[]; text: string } | null,
	blocks: readonly B[],
	tagsOf: (block: B) => readonly [string, string | null],
	linesOf: (block: B, lineStart: number, lineEnd: number) => BlockLines
): LineSpans | null {
	if (!cache) return null;
	const mapped = mapCachedSections(cache.sections, blocks.map(tagsOf));
	if (!mapped) return null;
	const lines = splitLines(cache.text);
	const skip = frontmatterOf(lines);
	return { lines, blocks: mapped.map((s, k) => linesOf(blocks[k]!, s.lineStart, s.lineEnd)), skip: skip ? [skip] : [] };
}

export function imageCorrections(
	strokes: readonly InkStroke[], spans: LineSpans | null, zoom: number, live: LineSignature | null,
	records: readonly AttachmentData[], images: readonly { id: string; y: number }[],
	pins: ReadonlyMap<string, import("../images/NoteImageFollow").Pin>,
	kept: ReadonlyMap<string, number>
): Map<string, number> {
	const moves = new Map<string, number>();
	if (!spans || !images.length) return moves;
	const sig = live ?? newestAnchorSignature(strokes);
	const cells = tableMoves(records, spans, zoom, sig);
	const groups = groupMoves(strokes, spans, zoom, sig, records, cells);
	const stood = stoodIn(spans, zoom, sig), inText = stood.length > 0 ? attachmentMembership(records) : null;
	const tail = tailMove(strokes, spans, zoom, sig, cells, inText, records);
	const lines: { top: number; dy: number }[] = [];
	for (const s of strokes) {
		if (!s.lineAnchor || cells?.has(s.id)) continue;
		const dy = anchoredDy(s, spans, zoom, sig, true);
		if (dy === null) continue;
		const by = (kept.get(s.id) ?? 0) + (stood.length > 0 && !inText?.has(s.id) ? heightOver(stood, s.lineAnchor.line - 1) : 0);
		lines.push({ top: s.lineAnchor.top + by, dy: (groups?.get(s.id) ?? dy) - by });
	}
	lines.sort((a, b) => b.top - a.top);
	const text = pins.size ? spans.lines.join("\n") : "";
	const marks = sameColumn(spans, sig) ? editorMarks(strokes, spans, sig, kept, cells, stood, inText) : null;
	for (const image of images) {
		const pin = pins.get(image.id);
		if (pin) {
			const target = resolveTarget(pin.target, text);
			if (!target || tableAround(text, target.from)) continue;
			const line = text.slice(0, target.from).split("\n").length - 1;
			const top = lineTopIn(spans, line);
			if (top !== null) moves.set(image.id, top / zoom - pin.ref.y - (pin.shown?.dy ?? 0));
			continue;
		}
		const own = marks ? pictureDy(spans, marks, zoom, stood, image.y) : null;
		if (own !== null) {
			moves.set(image.id, own);
			continue;
		}
		const above = lines.find(a => a.top <= image.y + Y_SLACK), under = above ? null : tail?.(image.y, image.y) ?? null;
		if (above) moves.set(image.id, above.dy);
		else if (under !== null) moves.set(image.id, under);
	}
	return moves;
}
