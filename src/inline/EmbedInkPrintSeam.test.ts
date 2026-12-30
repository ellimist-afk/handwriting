import { describe, expect, it } from "vitest";
import { packed } from "../images/NoteImageFollow";
import type { InkStroke, LineAnchor } from "../ink/Stroke";
import { imageCorrections, shownStrokes, splitLines, type BlockLines, type LineSpans } from "./EmbedInkLines";
import { targetAt, type AttachmentData, type AttachmentRecord } from "./InkAttachments";
import { aboveOf, lineKey, newAboveRun } from "./LineAnchor";

const LINE = 24;
const GAP = 16;
const FM = ["---", "handwriting-page-id: 6a670000-0000-4000-8000-0000000000f2", "---"];
const blank = (n: number): string[] => Array.from({ length: n }, () => "");
const NOTE = splitLines(
	[
		...FM,
		...blank(24),
		"Phosphofructokinase (PFK-1) is a key enzyme in glycolysis",
		"Tense - typically means that enzyme activity is reduced",
		...blank(4),
		"check units first",
		"",
		"Relaxed - high affinity at enzyme-substrate reaction sites for substrates to bind",
		...blank(12),
	].join("\n")
);

const editorTop = (n: number): number => (n - 4) * LINE;

function anchored(id: string, n: number, y: number, height = 12): InkStroke {
	const above = aboveOf(newAboveRun(), n, (k) => lineKey(NOTE[k - 1]!));
	const a: LineAnchor = { line: n, top: editorTop(n), y, key: lineKey(NOTE[n - 1]!), width: 668, fontPx: 16, above };
	return { id, tool: "pen", color: "#3165bb", width: 2, createdAt: 0, points: [], bbox: { x: 1105, y, width: 40, height }, lineAnchor: a } as InkStroke;
}

function free(id: string, y: number, height = 12): InkStroke {
	return { id, tool: "pen", color: "#3165bb", width: 2, createdAt: 0, points: [], bbox: { x: 1150, y, width: 40, height } } as InkStroke;
}

const PFK_TOP = editorTop(28);
const CHECK_TOP = PFK_TOP + 2 * LINE + GAP;
const RELAXED_TOP = CHECK_TOP + LINE + GAP;
const block = (from: number, to: number, top: number): BlockLines => ({
	lineStart: from,
	lineEnd: to,
	box: () => ({ top, height: (to - from + 1) * LINE }),
	lineHeight: () => LINE,
});
const SPANS: LineSpans = {
	lines: NOTE,
	blocks: [block(27, 28, PFK_TOP), block(33, 33, CHECK_TOP), block(35, 35, RELAXED_TOP)],
	skip: [{ from: 0, to: 2 }],
	kept: [{ from: 3, to: 26, above: -1, below: 0, lineHeight: LINE }],
};

describe("PDF-EXPORT-SEAM-01: the film 2 note at export", () => {
	it("ink rides its risen block, and ink under the last line stays with the ink just above it", () => {
		expect(NOTE.length, "the note's lines").toBe(48);
		const pfk = anchored("pfk", 28, PFK_TOP + 4);
		const check = anchored("check", 34, editorTop(34) + 4);
		const last = anchored("last", 48, editorTop(48) + 14, 20);
		const under = free("under", editorTop(49) + 4);
		const [p, c, l, u] = shownStrokes([pfk, check, last, under], SPANS);

		expect(p!.bbox.y, "ink on lines 28-29 prints in place").toBe(pfk.bbox.y);
		expect(c!.bbox.y - check.bbox.y, "ink on line 34 rises with its block").toBe(CHECK_TOP - editorTop(34));
		expect(l!.bbox.y - last.bbox.y, "ink on line 48 rises with the block above it").toBe(RELAXED_TOP - editorTop(36));

		expect(u!.bbox.y - l!.bbox.y, "no gap opens across the row at the foot of the last line").toBe(under.bbox.y - last.bbox.y);
	});
});

describe("PDF-EXPORT-SEAM-01 bounds: what the fix moves and what it leaves", () => {
	const last = (): InkStroke => anchored("last", 48, editorTop(48) + 14, 20);
	const RISE = RELAXED_TOP - editorTop(36);

	it("3b: free ink in the body, above the foot, keeps its stored place while the ink under the foot rides", () => {
		const body = free("body", editorTop(31) + 4);
		const under = free("under", editorTop(49) + 4);
		const [b, , u] = shownStrokes([body, last(), under], SPANS);
		expect(b, "free ink on the folded lines is drawn as stored, the same object").toBe(body);
		expect(u!.bbox.y - under.bbox.y, "free ink under the foot rides the last line").toBe(RISE);
	});

	it("3c: a stroke under the foot whose anchor fails a guard keeps its stored place", () => {
		const stale = { ...anchored("stale", 48, editorTop(49) + 2), id: "stale" } as InkStroke;
		stale.lineAnchor = { ...stale.lineAnchor!, key: 12345 };
		const [, s] = shownStrokes([last(), stale], SPANS);
		expect(s, "an anchor failing its key guard: drawn as stored").toBe(stale);
	});

	it("3d: with no honoured anchor on the last block or below it, nothing under the foot moves", () => {
		const under = free("under", editorTop(49) + 4);
		const onPfk = anchored("pfk", 28, PFK_TOP + 4);
		const failed = { ...last(), id: "failed" } as InkStroke;
		failed.lineAnchor = { ...failed.lineAnchor!, key: 12345 };
		const [, , u] = shownStrokes([onPfk, failed, under], SPANS);
		expect(u, "no honoured anchor from the last block down: the free stroke is drawn as stored").toBe(under);
	});

	it("3e: nothing stored changes: the stroke under the foot is shown by a copy", () => {
		const under = free("under", editorTop(49) + 4);
		const bbox = { ...under.bbox };
		const [, u] = shownStrokes([last(), under], SPANS);
		expect(u, "a moved stroke is a copy").not.toBe(under);
		expect(under.bbox, "the stored stroke's box is unchanged").toEqual(bbox);
		expect(under.lineAnchor, "the stored stroke gains no anchor").toBeUndefined();
	});
});

describe("PDF-EXPORT-SEAM-01 attached word: attached ink is shown at one correction", () => {
	const TEXT = NOTE.join("\n");
	const at35 = NOTE.slice(0, 35).reduce((n, l) => n + l.length + 1, 0);
	const PANE = 24;
	const member = (id: string, n: number, y: number, height: number): InkStroke => {
		const s = anchored(id, n, y, height);
		s.lineAnchor = { ...s.lineAnchor!, top: editorTop(n) - PANE };
		return s;
	};
	const stems = Array.from({ length: 5 }, (_, k) => member(`stem${k}`, 34, editorTop(34) - PANE + 20, 12));
	const rest = Array.from({ length: 21 }, (_, k) => member(`low${k}`, 35, editorTop(35) - PANE + 2, 6));
	const group = (ids: string[]): AttachmentRecord => ({
		v: 1,
		id: "att-afa62128",
		strokeIds: ids,
		target: targetAt(TEXT, at35, at35 + NOTE[35]!.length, "paragraph"),
		ref: { x: 0, y: 745.33 },
		layout: { width: 668, font: 16 },
		probe: { id: ids[0]!, x: 1105, y: 0 },
		shown: { dx: 0, dy: PANE },
	});
	const ONE = RELAXED_TOP - editorTop(36) + PANE;

	it("h: every member of the group is shown at one dy, the paragraph's", () => {
		const all = [...stems, ...rest];
		const shown = shownStrokes(all, SPANS, 1, null, [group(all.map((s) => s.id))]);
		const dys = [...new Set(shown.map((s, k) => Math.round((s.bbox.y - all[k]!.bbox.y) * 100) / 100))].sort((p, q) => p - q);
		expect(dys, "one dy for the group: the stems on line 34 move with the strokes on line 35").toEqual([ONE]);
	});

	it("i: in the group, a member whose anchor fails a guard and a member with no anchor keep their stored places", () => {
		const stale = member("stale", 35, editorTop(35) - PANE + 2, 6);
		stale.lineAnchor = { ...stale.lineAnchor!, key: 12345 };
		const loose = free("loose", editorTop(31) + 4);
		const all = [...stems, ...rest, stale, loose];
		const shown = shownStrokes(all, SPANS, 1, null, [group(all.map((s) => s.id))]);
		expect(shown[all.length - 2], "a member failing its key guard: drawn as stored").toBe(stale);
		expect(shown[all.length - 1], "a member with no anchor, in the body: drawn as stored").toBe(loose);
		expect(shown[0]!.bbox.y - stems[0]!.bbox.y, "the rest of the group still moves as one").toBe(ONE);
	});
});

describe("loose ink under the end of the text, beside ink tied to the last paragraph", () => {
	const BODY = ["First words", "", "Middle words", "", "Last words"];
	const typed = (n: number, body: readonly string[] = BODY): string[] => [...Array.from({ length: n }, (_, k) => `Typed row ${k + 1}`), ...body];
	function viewOf(lines: readonly string[], lower = 0, zoom = 1, lastBlock: Partial<BlockLines> = {}): LineSpans {
		const blocks: BlockLines[] = [];
		for (let i = 0; i < lines.length; i++) {
			if (lines[i] === "") continue;
			const from = i, first = blocks.length === 0;
			while (lines[i + 1]) i++;
			const top = (from * LINE + (first ? 0 : lower)) * zoom, height = ((i - from + 1) * LINE + (first ? lower : 0)) * zoom;
			blocks.push({ lineStart: from, lineEnd: i, box: () => ({ top, height }), lineHeight: () => LINE * zoom });
		}
		blocks.push({ ...blocks.pop()!, ...lastBlock });
		return { lines, blocks, skip: [] };
	}
	function on(lines: readonly string[], id: string, n: number, by = 0): InkStroke {
		const top = (n - 1) * LINE - by, y = top + 6, above = aboveOf(newAboveRun(), n, (k) => lineKey(lines[k - 1]!));
		return { ...free(id, y), lineAnchor: { line: n, top, y, key: lineKey(lines[n - 1]!), width: 668, fontPx: 16, above } };
	}
	function tie(lines: readonly string[], words: string, ink: InkStroke, by: number, kind: "paragraph" | "range" = "paragraph"): AttachmentRecord {
		const text = lines.join("\n"), from = text.indexOf(words);
		return {
			v: 1, id: `att-${ink.id}`, strokeIds: [ink.id], target: targetAt(text, from, from + words.length, kind), ref: { x: 0, y: ink.lineAnchor!.top },
			layout: { width: 668, font: 16 }, probe: { id: ink.id, x: 1150, y: ink.bbox.y }, ...(by !== 0 && { shown: { dx: 0, dy: by } }),
		};
	}
	const moves = (ink: InkStroke[], spans: LineSpans, records: AttachmentData[], zoom = 1): number[] =>
		shownStrokes(ink, spans, zoom, null, records).map((s, k) => Math.round((s.bbox.y - ink[k]!.bbox.y) * 100) / 100);
	const footOf = (lines: readonly string[]): number => lines.length * LINE;

	it.each([0, 1, 10])("%i rows typed above after the tie: the ink drawn under the end before them and after them stays", (n) => {
		const lines = typed(n), by = n * LINE, tied = on(lines, "tied", lines.length, by), before = free("before", footOf(BODY) + 30), after = free("after", footOf(lines) + 30);
		expect(moves([tied, before, after], viewOf(lines), [tie(lines, "Last words", tied, by)])).toEqual([by, 0, 0]);
	});

	it.each([[0, 1], [1, 1], [10, 1], [10, 2]])("%i rows typed, a taller block above in a view at zoom %i: the ink goes down with the last line, by that and no more", (n, zoom) => {
		const lines = typed(n), by = n * LINE, tied = on(lines, "tied", lines.length, by), after = free("after", footOf(lines) + 30);
		expect(moves([tied, after], viewOf(lines, 16, zoom), [tie(lines, "Last words", tied, by)], zoom)).toEqual([by + 16, 16]);
	});

	it.each([["the first tied", 10, 1], ["the last tied", 1, 10]])("two groups tied before and between the rows typed, %s older: each has its own move, the loose ink the view's", (_name, a, b) => {
		const lines = typed(10), one = on(lines, "one", lines.length, a * LINE), two = on(lines, "two", lines.length, b * LINE), after = free("after", footOf(lines) + 30);
		const records = [tie(lines, "Last words", one, a * LINE), tie(lines, "Last words", two, b * LINE)];
		expect(moves([one, two, after], viewOf(lines), records)).toEqual([a * LINE, b * LINE, 0]);
		expect(moves([one, two, after], viewOf(lines, 16), records)).toEqual([a * LINE + 16, b * LINE + 16, 16]);
	});

	it.each(["older", "newer"])("a loose stroke with a line of its own on the last row, %s than the tied one", (age) => {
		const lines = typed(1), tied = on(lines, "tied", lines.length, LINE), own = on(lines, "own", lines.length), after = free("after", footOf(lines) + 30);
		const ink = age === "older" ? [own, tied, after] : [tied, own, after];
		expect(moves(ink, viewOf(lines, 16), [tie(lines, "Last words", tied, LINE)])).toEqual(ink.map((s) => (s === tied ? LINE + 16 : 16)));
	});

	it.each([["keeps no move", undefined], ["keeps a move of zero", { dx: 0, dy: 0 }]])("a group tied where it stands %s: the view's own move alone", (_name, shown) => {
		const lines = typed(3), tied = on(lines, "tied", lines.length), after = free("after", footOf(lines) + 30), record = { ...tie(lines, "Last words", tied, 0), ...(shown && { shown }) };
		expect(moves([tied, after], viewOf(lines), [record])).toEqual([0, 0]);
		expect(moves([tied, after], viewOf(lines, 16), [record])).toEqual([16, 16]);
	});

	it("the last block a list, the ink tied to an item over its last", () => {
		const lines = typed(10, ["First words", "", "- one", "- two", "- three"]), by = 10 * LINE, tied = on(lines, "tied", lines.length - 1, by), after = free("after", footOf(lines) + 30);
		const list: Partial<BlockLines> = { rows: () => ({ kind: "list", count: 3, top: (k) => k * LINE }) }, records = [tie(lines, "- two", tied, by)];
		expect(moves([tied, after], viewOf(lines, 0, 1, list), records)).toEqual([by, 0]);
		expect(moves([tied, after], viewOf(lines, 16, 1, list), records)).toEqual([by + 16, 16]);
	});

	it.each(["as its text has it", "in a way the plugin cannot read"])("the last block a table drawn %s, the ink tied to a word in a cell", (drawn) => {
		const lines = typed(10, ["First words", "", "| Word | Tone |", "| --- | --- |", "| soft | loud |"]), by = 10 * LINE, tied = on(lines, "tied", lines.length, by), after = free("after", footOf(lines) + 30);
		const cells = [["Word", "Tone"], ["soft", "loud"]], row = (r: number): number => (lines.length - 3 + 2 * r) * LINE;
		const table: Partial<BlockLines> = { table: () => (drawn === "as its text has it" ? { text: (r, c) => cells[r]![c]!, charAt: (r, c, k) => ({ left: c * 100 + k * 8, top: row(r) }) } : null) };
		expect(moves([tied, after], viewOf(lines, 0, 1, table), [tie(lines, "soft", tied, by, "range")])).toEqual([by, 0]);
	});

	it("ink of a picture on the last row, a tied group on the row over it: the group's move is not taken for the picture's ink", () => {
		const lines = typed(10, ["First words", "", "Last words", "and a row under them"]), by = 10 * LINE, tied = on(lines, "tied", lines.length - 1, by), ridden = on(lines, "ridden", lines.length), after = free("after", footOf(lines) + 30);
		const ride = packed({ v: 3, id: "ride", strokeIds: ["ridden"], ref: { x: 0, y: 0 }, target: { kind: "image", image: "chart" } }), records = [tie(lines, "Last words", tied, by), ride];
		expect(moves([tied, ridden, after], viewOf(lines), records)).toEqual([by, 0, 0]);
		expect(moves([tied, ridden, after], viewOf(lines, 16), records)).toEqual([by + 16, 16, 16]);
	});

	it.each([-80, 0, 30])("ink written on the last row, carried %i px by a picture and then attached to the first words: the loose ink moves with the last line alone", (carried) => {
		const lines = typed(0), ink = on(lines, "carried", lines.length), after = free("after", footOf(lines) + 30), record = { ...tie(lines, "First words", ink, carried), id: "att-picture-line-1" };
		expect(moves([ink, after], viewOf(lines), [record])).toEqual([carried, 0]);
		expect(moves([ink, after], viewOf(lines, 16), [record])).toEqual([carried, 16]);
	});

	it("a free picture in a view narrower than the editor: over the last line it stays, under the end it goes down with it", () => {
		const lines = typed(10), by = 10 * LINE, tied = on(lines, "tied", lines.length, by), spans: LineSpans = { ...viewOf(lines, 16), column: () => ({ width: 300, fontPx: 16 }) };
		const images = [{ id: "over", y: footOf(BODY) + 30 }, { id: "under", y: footOf(lines) + 30 }];
		const got = imageCorrections([tied], spans, 1, null, [tie(lines, "Last words", tied, by)], images, new Map(), new Map([["tied", by]]));
		expect(images.map((i) => got.get(i.id) ?? 0)).toEqual([0, 16]);
	});
});
