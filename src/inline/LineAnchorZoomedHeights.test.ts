import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChangeSet, Text } from "@codemirror/state";

(globalThis as { window?: unknown }).window = globalThis;

import { InkOverlayPlugin } from "./InkOverlay";
import { tieDrawnInk } from "./InkOverlayLineAnchors";
import { LineAnchors, type LineLayout } from "./LineAnchor";
import { rowsCanGrow } from "./PageUnderPen";
import { computeBBox, type InkStroke } from "../ink/Stroke";

const SIG = { width: 700, fontPx: 10, charWidth: 5 }, PATH = "note.md", OUT = 0.25;
let clock = 1000;
beforeEach(() => { clock = 1000; vi.spyOn(performance, "now").mockImplementation(() => clock); });
beforeEach(() => { vi.spyOn(console, "error").mockImplementation((...said) => { throw said.find((e) => e instanceof Error) ?? new Error(said.join(" ")); }); });
afterEach(() => { vi.restoreAllMocks(); });
type Row = readonly [words: string, high: number, out: number, text?: boolean];
const PLAIN: Row = ["some words", 15, 15.0387], HEADING: Row = ["## A heading", 21.34, 25.12], WRAPPED: Row = ["## A heading over two rows", 42.68, 50.24];
const TABLE: Row = ["| a | b |", 100, 104.3, false], many = (rows: number, out = rows): Row => ["many words ".repeat(rows), 15 * rows, 15.0387 * out];
const times = (n: number, ...rows: Row[]): Row[] => Array.from({ length: n }, () => rows).flat();
const tops = (heights: readonly number[]): number[] => heights.reduce((t, h) => [...t, t.at(-1)! + h], [0]);
const stroke = (id: string, y: number): InkStroke => {
	const points = [0, 1, 2, 3].map((i) => ({ x: 40 + i * 4, y: y + (i % 2) * 2, pressure: 0.5, t: i }));
	return { id, tool: "pen", color: "#111", width: 1, points, bbox: computeBBox(points, 2), createdAt: 1 };
};

const heightAt = (k: number, high: number, out: number): number => (k === 1 ? high : k === OUT ? out : high + (out - high) / 3);

function editor(rows: Row[], inked: number[]) {
	const at = { rows, k: 1, doc: Text.of(rows.map(([words]) => words)), map: rows.map(() => 15), untold: false, dressing: false, own: 15, row: 15.0387, caret: 1, fold: null as null | { from: number; to: number } };
	const high = tops(rows.map((r) => r[1])), strokes = inked.map((n) => stroke(`${n}`, high[n - 1]! + 6));
	const hides = (n: number): boolean => !!at.fold && n >= at.fold.from && n <= at.fold.to;
	const layout = (): LineLayout => {
		const held = tops(at.map.map((h, i) => (hides(i + 2) ? 0 : at.fold?.to === i + 1 ? at.map[at.fold.from - 2]! : h)));
		return {
			lines: at.doc.lines, lineText: (n: number) => at.doc.line(n).text, lineTop: (n: number) => held[n - 1]! * at.k, pxPerWorld: at.k,
			row: heightAt(at.k, at.own, at.row) * at.k, text: (n: number) => at.rows[n - 1]![3] !== false, hidden: hides, full: 1, selected: (a: number, b: number) => at.caret >= a && at.caret <= b, ...(at.untold && { untold: true }), ...(at.dressing && { dressing: true }),
		} as LineLayout;
	};
	let seen = [1, 1], landed = 0;
	const stands = (): void => {
		if (at.k !== 1 || !anchors.guessed) return;
		if (anchors.justHome && !anchors.settled && clock - landed >= 800) anchors.settle();
		const soon = anchors.justHome ? (anchors.settled ? "rest" : "words") : "";
		if (soon && at.untold) return;
		for (let n = seen[0]!; n <= Math.min(seen[1]!, at.rows.length); n++) if (!hides(n) && Math.abs(at.map[n - 1]! - note.painted(n)) < 0.05) anchors.stand(n, n, true, soon);
	};
	const anchors = new LineAnchors(layout, () => false, () => true);
	anchors.setSignature(SIG);
	anchors.measuredFor(PATH);
	const note = {
		at, anchors, strokes,
		painted: (n: number): number => (at.untold ? heightAt(at.k, 15, PLAIN[2]) : heightAt(at.k, at.rows[n - 1]![1], at.rows[n - 1]![2])),
		show: (from: number, to: number) => {
			clock += 16;
			seen = [from, to];
			anchors.drawn(from, to);
			for (let n = from; n <= to; n++) at.map[n - 1] = note.painted(n);
			anchors.closeWindow(PATH, strokes);
			anchors.drawn(from, to, true, true);
			anchors.layoutChanged(PATH, strokes, "measure");
		},
		zoom: (k: number, from: number, to: number) => {
			at.k = k;
			landed = clock;
			note.show(from, to);
		},
		change: (spec: { from: number; to?: number; insert?: string }, rows: Row[], from: number, to: number) => {
			const before = at.doc, changes = ChangeSet.of(spec, before.length), first = before.lineAt(spec.from).number, last = before.lineAt(spec.to ?? spec.from).number, more = rows.length - at.rows.length;
			const map = [...at.map.slice(0, first - 1), ...rows.slice(first - 1, last + more).map(() => 15), ...at.map.slice(last)];
			Object.assign(at, { doc: changes.apply(before), rows, map });
			anchors.docChanged(PATH, strokes, before, changes, at.doc);
			anchors.drawn(anchors.changedLines.from, anchors.changedLines.to, false);
			note.show(from, to);
		},
		once: () => anchors.anchorMeasured(PATH, strokes, at.k === 1),
		quiet: () => {
			for (let i = 0; i < 9; i++) {
				clock += 400;
				stands();
				note.once();
			}
		},
		through: () => {
			const end = at.rows.length;
			if (at.k !== 1) note.zoom(1, 1, Math.min(30, end));
			note.quiet();
			for (let n = 1; n <= end; n += 20) note.show(n, Math.min(n + 29, end));
			note.quiet();
		},
		line: (n: number) => strokes.find((s) => s.id === `${n}`)!.lineAnchor?.line,
		off: () => {
			const now = tops(at.map), was = tops(at.rows.map((r) => r[1]));
			return Object.fromEntries(strokes.filter((s) => s.lineAnchor).map((s) => [s.id, round(anchors.shownOf(s).bbox.y - s.bbox.y - (now[+s.id - 1]! - was[+s.id - 1]!))]));
		},
	};
	return note;
}
const round = (v: number): number => Math.round(v * 10) / 10 + 0;
const each = <T>(lines: number[], v: (n: number) => T) => Object.fromEntries(lines.map((n) => [n, v(n)]));
const linesOf = (note: ReturnType<typeof editor>) => Object.fromEntries(note.strokes.map((s) => [s.id, s.lineAnchor?.line]));
const none = (lines: number[]) => each(lines, () => undefined);
const ends = (note: ReturnType<typeof editor>, by = 0): void => {
	const lines = note.strokes.map((s) => +s.id);
	note.through();
	expect.soft(linesOf(note), "gone through at 100: the lines it was written by").toEqual(each(lines, (n) => n));
	expect.soft(note.off(), "gone through at 100: px off its words").toEqual(each(lines, () => by));
};

const NOTE = times(17, HEADING, PLAIN, PLAIN, WRAPPED, PLAIN, PLAIN, PLAIN, many(3), PLAIN, PLAIN).map((r, i): Row => (i % 20 ? r : ["## Another heading", r[1], r[2]])), INKED = [5, 11, 44, 78, 95, 131, 159, 168];
const FIRST = (n: number): number | undefined => (n <= 20 ? n : undefined);

describe("ink without a line, in a note whose rows were read zoomed out", () => {
	it("the first screen read at 100 percent and the rest at 25: the ink waits at 25, and is on its own words once the whole note was read at 100, and in the note opened again", () => {
		const note = editor(NOTE, INKED);
		note.show(1, 20);
		note.zoom(OUT, 1, 170);
		note.quiet();
		expect.soft(linesOf(note), "at 25").toEqual(none(INKED));
		expect.soft(note.off(), "at 25").toEqual({});
		note.zoom(1, 1, 170);
		note.quiet();
		expect.soft(note.off(), "back at 100, the rest read only as the zoom landed").toEqual({ 5: 0, 11: 0 });
		ends(note);
		const again = editor(NOTE, []);
		again.strokes.push(...note.strokes.map((s) => ({ ...s, lineAnchor: { ...s.lineAnchor! } })));
		again.show(1, 170);
		expect.soft(again.strokes.map((s) => round(again.anchors.shownOf(s).bbox.y - s.bbox.y)), "opened again").toEqual(INKED.map(() => 0));
	});

	it("read at 25 first and at 100 after: the rows seen at both tell nothing of those seen at 25 alone, and the ink waits until those are read at 100", () => {
		const note = editor(NOTE, INKED);
		note.zoom(OUT, 1, 170);
		note.zoom(1, 1, 20);
		note.quiet();
		expect.soft(linesOf(note), "the first screen at 100").toEqual(none(INKED));
		ends(note);
	});

	it("two panes on one note, at 25 percent and at 100: one line for both, the right one", () => {
		const out = editor(NOTE, INKED), home = editor(NOTE, []);
		for (const s of out.strokes) home.strokes.push(s);
		out.anchors.strokesFor(PATH, out.strokes);
		out.show(1, 20);
		out.zoom(OUT, 1, 170);
		out.quiet();
		home.show(1, 20);
		home.quiet();
		expect.soft(linesOf(out)).toEqual(each(INKED, FIRST));
		expect.soft(out.off(), "at 25").toEqual({ 5: 0, 11: 0 });
		home.show(1, 170);
		home.quiet();
		expect.soft(home.off(), "at 100").toEqual(each(INKED, () => 0));
		expect.soft(linesOf(out), "the same lines in the pane at 25").toEqual(each(INKED, (n) => n));
		out.show(1, 170);
		out.quiet();
		expect.soft(out.off(), "and on their words there").toEqual(each(INKED, () => 0));
	});

	it.each([[400, 15.0387], [800, 15.0387], [400, 14.953], [800, 14.953]])("%i plain rows and no heading, each %d px high zoomed out", (rows, out) => {
		const inked = [30, rows / 2, rows - 10], note = editor(times(rows, [PLAIN[0], 15, out] as Row), inked);
		note.at.row = out;
		note.show(1, 60);
		note.zoom(OUT, 1, rows);
		note.quiet();
		expect.soft(linesOf(note)).toEqual(each(inked, (n) => n));
		expect.soft(note.strokes.map((s) => round(s.lineAnchor!.top))).toEqual(inked.map((n) => (n - 1) * 15));
		note.zoom(1, 1, rows);
		expect.soft(note.off()).toEqual(each(inked, () => 0));
	});

	const bothWays = (rows: Row[], n: number, own = 15, row = 15, ks = [OUT]) => [false, true].map((first) => {
		const note = editor(rows, [n]), has = () => [note.line(n), round(note.strokes[0]!.lineAnchor?.top ?? NaN)];
		Object.assign(note.at, { own, row });
		if (!first) for (let i = 0; i < 50; i++) note.show(i ? 20 : 1, 20);
		for (const k of ks) note.zoom(k, 1, rows.length);
		if (first) note.zoom(1, 1, 20);
		note.quiet();
		const took = has();
		note.through();
		return [took[0] === undefined || `${took}` === `${[n, topOf(rows, n)]}` ? "its own or none" : took, ...has(), note.off()[n]];
	});
	const topOf = (rows: Row[], n: number): number => round(tops(rows.map((r) => r[1]))[n - 1]!);
	const right = (rows: Row[], n: number) => Array.from({ length: 2 }, () => ["its own or none", n, topOf(rows, n), 0]);
	const spread = (n: number, row: (i: number) => Row): Row[] => Array.from({ length: n }, (_, i) => row(i + 1)), HAIR: Row = [PLAIN[0], 15.125, 15.125], EVEN: Row = [PLAIN[0], 15, 15];
	const linesAfter = (rows: Row[], k: number) => {
		const note = editor(rows, [90, 300]);
		note.at.row = 15;
		note.show(1, 20);
		note.zoom(k, 1, rows.length);
		note.quiet();
		note.zoom(1, 1, 60);
		note.quiet();
		return linesOf(note);
	};

	it.each([
		["the last one read at 100", (n: number) => n === 20], ["the first", (n: number) => n === 1], ["one in the middle", (n: number) => n === 7], ["the first half of those read at 100", (n: number) => n <= 10],
		["all but one of those read at 100", (n: number) => n < 20 && n !== 7], ["every tenth", (n: number) => n % 10 === 0], ["every one that is not empty", (n: number) => n % 2 === 0], ["every one read at 100", (n: number) => n <= 20], ["every one not read at 100", (n: number) => n > 20],
	] as const)("540 rows of text, %s a hair higher than the others, as inline code or a theme can make it: the ink far below has its own line or none, and its own to the px once the whole note was read at 100", (_, higher) => {
		const rows = spread(540, (n) => (higher(n) ? HAIR : n % 2 ? ["", 15, 15] : EVEN));
		expect.soft(bothWays(rows, 501), "the editor's own row is the lower one").toEqual(right(rows, 501));
		expect.soft(bothWays(rows, 501, 15.125, 15.125), "it is the higher one").toEqual(right(rows, 501));
	});

	it("at 10 percent, and at two zooms one after the other: a row that looks like a plain one at the zoom further out is not taken for one, and the ink far below has its own line once the whole note was read at 100", () => {
		const one = spread(540, (n) => (n === 20 ? HAIR : EVEN)), many = spread(540, (n) => (n % 10 ? EVEN : HAIR)), late = spread(540, (n) => (n > 20 && n % 10 === 0 ? HAIR : EVEN));
		expect.soft(bothWays(one, 501, 15, 15, [0.1]), "one row, at 10").toEqual(right(one, 501));
		expect.soft(bothWays(many, 501, 15, 15, [0.1, OUT]), "every tenth, at 10 and then at 25").toEqual(right(many, 501));
		expect.soft(bothWays(late, 501, 15, 15, [OUT, 0.1]), "every tenth of those not read at 100, at 25 and then at 10").toEqual(right(late, 501));
	});

	it("the editor's own row a fiftieth of a px off, left over from the zoom before, and one with the zoom's own rounding in it, at 245 percent: the ink below has its own line, to the px, or none until the whole note was read at 100", () => {
		const low = spread(540, () => [PLAIN[0], 15, 14.8]), note = editor(low, [501]);
		note.at.row = 14.8;
		note.show(1, 20);
		note.zoom(0.1, 1, 540);
		note.at.row = 14.217;
		note.zoom(0.103, 1, 540);
		note.quiet();
		expect.soft([note.line(501), round(note.strokes[0]!.lineAnchor?.top ?? NaN)]).toEqual([501, 7500]);
		const long = spread(540, (n) => (n > 20 && n % 5 === 0 ? many(3) : PLAIN));
		expect.soft(bothWays(long, 501, 15, PLAIN[2], [2.45])).toEqual(right(long, 501));
	});

	it.each([[22.375], [22.4]])("500 paragraphs of one to eight rows of 22.4 px, each row %d px high at 25 percent, and one row read at 100 among headings: no rounding adds up", (out) => {
		const some = (k: number): Row => [`${"many words ".repeat(k)}`, 22.4 * k, out * k], long = spread(500, (n) => some(1 + (n % 8))), few = spread(500, (n) => (n > 20 || n === 9 ? ["some words", 22.4, out] : HEADING));
		for (const rows of [long, few]) expect.soft(bothWays(rows, 500, 22.4, out)).toEqual(right(rows, 500));
	});

	it.each([
		["as high as a plain one at 100, 1 px higher at 25", OUT, 15, 16], ["as high at 100, 7.2 px higher at 10", 0.1, 15, 36.6], ["0.19 px higher at 100, 1.2 px at 25", OUT, 15.19, 16.2],
	])("rows with inline code far down, %s: the ink below them waits while none was read at 100, and has its own line once they were", (_, k, high, out) => {
		const code: Row = ["some `code` words", high, out], rows = (seen: Row) => spread(400, (n) => (n === 20 ? seen : n > 100 && n <= 200 ? code : EVEN));
		expect.soft(linesAfter(rows(EVEN), k), "none was read there").toEqual({ 90: 90, 300: undefined });
		expect.soft(bothWays(rows(code), 300, 15, 15, [k]), "one was, and then all of them").toEqual(right(rows(code), 300));
	});

	it.each([
		["with inline code and without, 16 px text, 0.5 px apart", 0.1, ["## A heading", 30.06, 32.88], ["## A `code` heading", 30.56, 31.88]], ["with inline code and without, 20 px text, 1.6 px apart", OUT, ["## A heading", 37.08, 37.5], ["## A `code` heading", 38.69, 37.5]],
	] as [string, number, Row, Row][])("headings of one level %s at 100 percent and as high as each other zoomed out: none is told by another, and the ink below has its own line once they were read at 100", (_, k, plain, code) => {
		for (const [one, rest] of [[plain, code], [code, plain]] as const) {
			const rows = (seen: Row) => spread(400, (n) => (n === 2 ? one : n === 9 ? seen : n > 100 && n <= 146 && n % 2 ? rest : EVEN));
			expect.soft(linesAfter(rows(EVEN), k), `${rest[0]}, none read at 100`).toEqual({ 90: 90, 300: undefined });
			expect.soft(bothWays(rows(rest), 300, 15, 15, [k]), `${rest[0]}, one read there, and then all of them`).toEqual(right(rows(rest), 300));
		}
	});

	it("headings a theme makes 0.3 px higher in places, with nothing in their words that says so: once two were read at 100, none tells a third", () => {
		const other: Row = [HEADING[0], 21.64, HEADING[2]];
		expect.soft(linesAfter(spread(400, (n) => (n === 2 ? HEADING : n === 9 ? other : n > 100 && n <= 146 && n % 2 ? other : EVEN)), OUT)).toEqual({ 90: 90, 300: undefined });
	});

	it("the editor's own row is still that of another zoom, or that of a short heading: it lays no height and tells none, the ink far below has its own line or none", () => {
		const rows = spread(540, (n) => (n === 20 ? HAIR : EVEN));
		for (const stale of [60, 25.12, 21.34, 15.1, 14.9, 3.75]) for (const home of [true, false]) {
			const note = editor(rows, [501]);
			Object.assign(note.at, home ? { own: stale, row: 15 } : { row: stale });
			note.show(1, 20);
			note.zoom(OUT, 1, 540);
			note.quiet();
			expect.soft([[501, 0], [undefined, undefined]], `its row is ${stale} ${home ? "at 100" : "at 25"}`).toContainEqual([note.line(501), note.off()[501]]);
			Object.assign(note.at, { own: 15, row: 15 });
			note.zoom(1, 1, 20);
			note.zoom(OUT, 1, 540);
			note.through();
			expect.soft([note.line(501), note.off()[501]], `its row was ${stale} ${home ? "at 100" : "at 25"}, and is right now`).toEqual([501, 0]);
		}
	});

	it("the editor's own row a twentieth of a px off, at 100 percent and at 25: the ink below paragraphs not read at 100 has its own line or none, and its own once they were", () => {
		const rows = spread(540, (n) => (n > 20 && n % 2 ? many(3) : PLAIN));
		expect.soft(bothWays(rows, 501, 15.05, 15.0887)).toEqual(right(rows, 501));
	});

	it.each([[6, "10 percent"], [15.2, "25.3"], [22.6, "38"], [60, "100"]])("as 25 percent lands the editor still has the row of the zoom before, %d px of the note high (%s): the ink below paragraphs not read at 100 waits, once it has the one of now too, and has its own line when they are read there", (before) => {
		const rows = spread(400, (n) => (n > 100 && n < 200 ? many(3) : PLAIN));
		for (const first of [false, true]) {
			const note = editor(rows, [300]);
			if (!first) note.show(1, 20);
			note.at.row = before;
			note.zoom(OUT, 1, 400);
			note.quiet();
			expect.soft([300, undefined], "as it has the row before").toContainEqual(note.line(300));
			note.at.row = PLAIN[2];
			note.show(1, 60);
			if (first) note.zoom(1, 1, 20);
			note.quiet();
			expect.soft(note.line(300), first ? "100 percent after it" : "100 percent before it").toBe(undefined);
			ends(note);
			expect.soft(round(note.strokes[0]!.lineAnchor?.top ?? NaN)).toBe(topOf(rows, 300));
		}
	});

	it("a paragraph of a length not seen before tells nothing zoomed out, and the ink below waits until it is read at 100", () => {
		const rows = [...times(30, PLAIN), ...times(20, many(7), many(4)), PLAIN], note = editor(rows, [31, 50, 71]);
		note.show(1, 20);
		note.zoom(OUT, 1, 71);
		note.quiet();
		expect.soft(linesOf(note), "at 25").toEqual(none([31, 50, 71]));
		ends(note);
		expect.soft(note.strokes.map((s) => round(s.lineAnchor?.top ?? NaN)), "tops at 100").toEqual([450, 450 + 9 * 165 + 105, 450 + 20 * 165]);
	});

	it("a paragraph the browser breaks a row later at 25: its height at 100 stays the one read there", () => {
		const rows = [...times(3, many(5, 6)), ...times(20, PLAIN)], note = editor(rows, [4, 20]);
		note.show(1, 10);
		note.zoom(OUT, 1, 23);
		note.quiet();
		expect.soft(note.strokes.map((s) => round(s.lineAnchor!.top))).toEqual([225, 225 + 240]);
		expect.soft(note.off()).toEqual({ 4: 0, 20: 0 });
	});

	it("two headings of one height at 25 and two at 100 tell nothing: the ink under a third waits, until that one is read at 100", () => {
		const other: Row = [HEADING[0], 24, HEADING[2]], rows = [HEADING, other, ...times(30, PLAIN), HEADING, ...times(5, PLAIN)], note = editor(rows, [20, 36]);
		note.show(1, 10);
		note.zoom(OUT, 1, 38);
		note.quiet();
		expect.soft(linesOf(note), "at 25").toEqual({ 20: undefined, 36: undefined });
		note.zoom(1, 25, 38);
		note.quiet();
		expect.soft(linesOf(note), "drawn at 100 only as the zoom landed").toEqual({ 20: 20, 36: undefined });
		ends(note);
	});

	it("a quote as high as a heading at 25 is no heading: ink under one seen there alone waits, and under a heading that became one", () => {
		const quote: Row = ["> a quote", 25, HEADING[2]], rows = [HEADING, HEADING, ...times(30, PLAIN), quote, ...times(5, PLAIN)];
		const note = editor(rows, [20, 37]);
		note.show(1, 10);
		note.zoom(OUT, 1, 38);
		note.quiet();
		expect.soft(linesOf(note), "under a quote").toEqual({ 20: undefined, 37: undefined });
		note.zoom(1, 1, 10);
		note.quiet();
		expect.soft(linesOf(note), "back at 100, the quote not read").toEqual({ 20: 20, 37: undefined });
		const became = editor(rows, []), line = became.at.doc.line(2);
		became.show(1, 10);
		became.zoom(OUT, 1, 38);
		became.change({ from: line.from, to: line.to, insert: quote[0] }, rows.map((r, i) => (i === 1 ? quote : r)), 1, 38);
		became.strokes.push(stroke("20", 21.34 + 25 + 17 * 15 + 6));
		became.quiet();
		expect.soft(linesOf(became), "under a heading that became one").toEqual({ 20: undefined });
	});

	it("words put into a row read at 100, at 25, until it has three, and a new row with them: it is no more as high as it was there, and the ink below waits until it is read at 100 again", () => {
		const rows = times(40, PLAIN), note = editor(rows, []), line = note.at.doc.line(5), now = [...rows.slice(0, 4), many(3), PLAIN, ...rows.slice(5)];
		note.show(1, 20);
		note.zoom(OUT, 1, 40);
		note.change({ from: line.from, to: line.to, insert: `${many(3)[0]}\n${PLAIN[0]}` }, now, 1, 41);
		note.strokes.push(stroke("30", 27 * 15 + 45 + 15 + 6));
		note.quiet();
		expect.soft(linesOf(note)).toEqual(none([30]));
		ends(note);
		expect.soft(round(note.strokes[0]!.lineAnchor?.top ?? NaN)).toBe(31 * 15);
	});

	it("the editor has the row of another zoom: ink under a paragraph of a length not seen before waits", () => {
		const note = editor([...times(30, PLAIN), many(4), many(4), ...times(5, PLAIN)], [20, 34]);
		note.show(1, 10);
		note.at.row = 60;
		note.zoom(OUT, 1, 37);
		note.quiet();
		expect(linesOf(note)).toEqual({ 20: undefined, 34: undefined });
	});

	it("a table tells its own height alone: ink under another as high at 25 waits", () => {
		const other: Row = [TABLE[0], 101.5, TABLE[2], false], rows = [TABLE, ...times(30, PLAIN), other, ...times(5, PLAIN)], note = editor(rows, [20, 35]);
		note.show(1, 10);
		note.zoom(OUT, 1, 37);
		note.quiet();
		expect.soft(linesOf(note)).toEqual({ 20: undefined, 35: undefined });
		note.zoom(1, 1, 10);
		note.quiet();
		expect.soft(linesOf(note), "back at 100, the other table not read").toEqual({ 20: 20, 35: undefined });
		expect.soft(round(note.strokes[0]!.lineAnchor!.top)).toBe(100 + 18 * 15);
	});

	it("a table of 30 rows never seen at 100: the ink under it has no line at 25, stands at its place back at 100, and gets its own line when the table is read", () => {
		const rows = [...times(30, PLAIN), ["| a | long | table |", 500, 593, false] as Row, ...times(30, PLAIN)], note = editor(rows, [10, 40, 55]);
		note.show(1, 20);
		note.zoom(OUT, 1, 61);
		note.quiet();
		expect.soft(linesOf(note), "at 25").toEqual({ 10: undefined, 40: undefined, 55: undefined });
		note.zoom(1, 40, 61);
		note.quiet();
		expect.soft(linesOf(note), "back at 100, the table not drawn").toEqual({ 10: 10, 40: undefined, 55: undefined });
		expect.soft(note.strokes.slice(1).map((s) => note.anchors.shownOf(s).bbox.y - s.bbox.y), "at their place").toEqual([0, 0]);
		note.show(1, 61);
		note.quiet();
		expect.soft(linesOf(note), "the table read").toEqual({ 10: 10, 40: 40, 55: 55 });
		expect.soft(note.off()).toEqual({ 10: 0, 40: 0, 55: 0 });
	});

	it("a drawing across a table never seen at 100, headings above: it stays whole at 25 and after, and has its lines once the table was read there", () => {
		const rows = [...times(4, HEADING, PLAIN, PLAIN), TABLE, ...times(20, PLAIN)], high = tops(rows.map((r) => r[1]))[12]!, note = editor(rows, []);
		note.strokes.push(stroke("above", high - 6), stroke("below", high + TABLE[1] + 6));
		const parts = () => note.strokes.map((s) => round(note.anchors.shownOf(s).bbox.y - s.bbox.y));
		note.show(1, 6);
		note.zoom(OUT, 1, 33);
		note.quiet();
		expect.soft(parts(), "at 25").toEqual([0, 0]);
		expect.soft(note.strokes.map((s) => s.lineAnchor)).toEqual([undefined, undefined]);
		note.zoom(1, 1, 33);
		note.quiet();
		expect.soft(parts(), "back at 100").toEqual([0, 0]);
		note.through();
		expect.soft(parts(), "gone through at 100").toEqual([0, 0]);
		expect.soft(note.strokes.map((s) => s.lineAnchor?.line)).toEqual([12, 14]);
	});

	it.each([["plain rows under it", PLAIN], ["a table never seen at 100 in it", TABLE]] as [string, Row][])("a drawing over the end of what is drawn at 25, headings above, %s: it stays whole at 25 and after, and it and the ink above it have their lines once the whole note was read at 100", (_, row) => {
		const rows = [...times(14, HEADING, PLAIN, PLAIN, PLAIN), HEADING, PLAIN, row, ...times(42, PLAIN)], high = tops(rows.map((r) => r[1])), note = editor(rows, [30]);
		note.strokes.push(stroke("a", high[56]! + 12), stroke("b", high[57]! + 6), stroke("c", high[58]! + 6), stroke("d", high[59]! + 6), stroke("e", high[61]! + 6));
		const drawing = note.strokes.slice(1), parts = () => drawing.map((s) => round(note.anchors.shownOf(s).bbox.y - s.bbox.y)), lines = () => note.strokes.map((s) => s.lineAnchor?.line);
		const whole = (what: string) => expect.soft(Math.max(...parts().slice(0, 4)) - Math.min(...parts().slice(0, 4)), `${what}: ${parts()}`).toBeLessThan(5);
		note.show(1, 10);
		note.zoom(OUT, 1, 58);
		note.quiet();
		whole("at 25, half of it on drawn rows");
		expect.soft(lines(), "all of it waits").toEqual(Array(6).fill(undefined));
		expect.soft(note.off()).toEqual({});
		note.show(20, 101);
		note.quiet();
		whole("more rows in");
		expect.soft(lines()).toEqual(Array(6).fill(undefined));
		note.zoom(1, 1, 101);
		note.quiet();
		expect.soft(parts(), "at 100").toEqual([0, 0, 0, 0, 0]);
		note.through();
		expect.soft(parts(), "gone through at 100").toEqual([0, 0, 0, 0, 0]);
		expect.soft(lines()).toEqual([30, 57, 58, 59, 60, 62]);
	});

	it("rows drawn for a moment only while the zoom lands: they tell nothing, as the ones that stay, and the ink waits until the whole note was read at 100", () => {
		const note = editor(NOTE, INKED), { at: a, anchors } = note;
		note.show(1, 20);
		a.k = OUT;
		anchors.drawn(1, 120);
		for (let n = 1; n <= 120; n++) a.map[n - 1] = note.painted(n);
		anchors.drawn(100, 170, true, true);
		anchors.layoutChanged(PATH, note.strokes, "measure");
		note.show(100, 170);
		note.quiet();
		expect.soft(linesOf(note)).toEqual(none(INKED));
		ends(note);
	});

	it.each([["whole rows of plain text each", 0], ["a row and a share for each letter", 0.4]] as [string, number][])("rows the editor only guesses as the zoom lands, %s: they count for nothing, and the ink waits", (_, letter) => {
		const note = editor(NOTE, INKED), { at: a, anchors } = note;
		note.show(1, 20);
		a.k = OUT;
		anchors.drawn(1, 120);
		for (let n = 1; n <= 120; n++) a.map[n - 1] = n > 99 ? note.painted(n) : PLAIN[2] * (a.rows[n - 1]![1] > 40 ? 2 : 1) + letter * a.rows[n - 1]![0].length;
		anchors.drawn(100, 170, true, true);
		anchors.layoutChanged(PATH, note.strokes, "measure");
		note.show(100, 170);
		note.quiet();
		expect.soft(linesOf(note), "at 25").toEqual(each(INKED, () => undefined));
		note.zoom(1, 1, 170);
		note.quiet();
		expect.soft(linesOf(note), "drawn at 100 as the zoom landed").toEqual(each(INKED, FIRST));
		expect.soft(note.off()).toEqual({ 5: 0, 11: 0 });
		ends(note);
	});

	it.each([["words in Latin letters", "a few words, and more: \u00e9t\u00e9", 10], ["wide letters", "\u4e00".repeat(60), undefined], ["a formula", "as $a$", undefined]] as [string, string, number | undefined][])("%s in a row drawn only while the zoom lands, no heading near", (_, words, line) => {
		const rows = [...times(6, PLAIN), [words, 15, PLAIN[2]] as Row, ...times(80, PLAIN)], note = editor(rows, [10]), { at: a, anchors } = note;
		note.show(1, 5);
		a.k = OUT;
		anchors.drawn(1, 40);
		for (let n = 1; n <= 40; n++) a.map[n - 1] = note.painted(n);
		anchors.drawn(30, 87, true, true);
		anchors.layoutChanged(PATH, note.strokes, "measure");
		note.show(30, 87);
		note.quiet();
		expect(linesOf(note)).toEqual({ 10: line });
	});

	it.each([["rows of code", "```", "return x;", "```"], ["rows set in", "some words", "\tset in", "some words"], ["a heading by the line under it", "some words", "A heading", "------"]])("%s drawn only while the zoom lands, as high as a plain row by the guess: the ink under them waits", (_, above, words, under) => {
		const rows = [...times(4, PLAIN), [above, 15, PLAIN[2]] as Row, [words, 13.1, 13.2] as Row, [under, 15, PLAIN[2]] as Row, ...times(80, PLAIN)], note = editor(rows, [12]), { at: a, anchors } = note;
		note.show(1, 5);
		a.k = OUT;
		anchors.drawn(1, 40);
		for (let n = 1; n <= 40; n++) a.map[n - 1] = n > 6 ? note.painted(n) : PLAIN[2];
		anchors.drawn(7, 87, true, true);
		anchors.layoutChanged(PATH, note.strokes, "measure");
		note.show(7, 87);
		note.quiet();
		expect.soft(linesOf(note), "at 25").toEqual({ 12: undefined });
		note.through();
		expect.soft(linesOf(note), "read at 100").toEqual({ 12: 12 });
		expect.soft(round(note.strokes[0]!.lineAnchor?.top ?? NaN)).toBe(round(10 * 15 + 13.1));
	});

	it("a picture that comes in at 25, over a row read at 100 before: the row's height at 100 is no longer that one, and the ink waits", () => {
		const rows = [["![[picture]]", 21, 21.1, false] as Row, ...times(30, PLAIN)], note = editor(rows, [20]);
		note.show(1, 10);
		note.zoom(OUT, 1, 31);
		at(note, 1, ["![[picture]]", 200, 200.4, false]);
		note.show(1, 31);
		note.quiet();
		expect.soft(linesOf(note), "at 25").toEqual({ 20: undefined });
		note.through();
		expect.soft(linesOf(note), "the text went down, the ink is where it was written").toEqual({ 20: 20 - 12 });
		expect.soft(note.anchors.shownOf(note.strokes[0]!).bbox.y).toBeCloseTo(note.strokes[0]!.bbox.y, 6);
	});

	it("a picture read at 100, drawn again at 25 and low until it is in: its height at 100 counts again then, and the ink below has its line", () => {
		const picture: Row = ["![[picture]]", 300, 301.5, false], note = editor([...times(5, PLAIN), picture, ...times(60, PLAIN)], [30, 60]);
		note.show(1, 20);
		note.quiet();
		at(note, 6, [picture[0], 21, 21.5, false]);
		note.zoom(OUT, 1, 66);
		note.show(1, 66);
		note.quiet();
		expect.soft(linesOf(note), "not in yet").toEqual({ 30: undefined, 60: undefined });
		at(note, 6, picture);
		note.show(1, 66);
		note.quiet();
		expect.soft(linesOf(note), "in").toEqual({ 30: 30, 60: 60 });
		expect.soft(note.off()).toEqual({ 30: 0, 60: 0 });
	});

	it.each([6, 13.5, 21.3])("a row of text with a picture in it, %d rows high at 100, and one row at 25 while the note is at rest, by the editor's guess or until the picture is in: no wrong line below it, and the right one once it is read", (high) => {
		const picture: Row = ["![[picture]] and words", 15 * high, 15.0387 * high], note = editor([...times(5, PLAIN), picture, ...times(90, PLAIN)], [30, 60]);
		note.show(1, 20);
		note.quiet();
		at(note, 6, [picture[0], 15, 15.0387]);
		note.zoom(OUT, 1, 96);
		note.quiet();
		expect.soft(linesOf(note), "not in").toEqual(high === 6 ? { 30: 30, 60: 60 } : { 30: undefined, 60: undefined });
		at(note, 6, picture);
		note.show(1, 96);
		note.quiet();
		expect.soft(linesOf(note), "in").toEqual({ 30: 30, 60: 60 });
		expect.soft(note.off()).toEqual({ 30: 0, 60: 0 });
	});

	it("a row of text with a picture in it, never read at 100, no higher than its words long after the note came to rest: the ink waits until it is read there", () => {
		const picture: Row = ["words and ![[picture]]", 200, 200.5], note = editor([...times(40, PLAIN), picture, ...times(40, PLAIN)], [30, 60]);
		note.show(1, 20);
		at(note, 41, [picture[0], 15, 15.0387]);
		note.zoom(OUT, 1, 81);
		note.quiet();
		note.quiet();
		expect.soft(linesOf(note), "not in").toEqual({ 30: undefined, 60: undefined });
		at(note, 41, picture);
		note.show(1, 81);
		note.quiet();
		expect.soft(linesOf(note), "in").toEqual({ 30: undefined, 60: undefined });
		note.through();
		expect.soft(linesOf(note), "read at 100").toEqual({ 30: 30, 60: 60 });
		expect.soft(note.off()).toEqual({ 30: 0, 60: 0 });
	});

	const HEADS = [1, 26, 51, 76], UNREAD: Row = [HEADING[0], 15, 15.0387];
	const looks = (note: ReturnType<typeof editor>, row: Row): void => HEADS.forEach((n) => at(note, n, row));
	const headed = () => editor(times(4, HEADING, ...times(24, PLAIN)), [10, 40, 60, 90]), NONE = { 10: undefined, 40: undefined, 60: undefined, 90: undefined };

	it("headings as low as their words after a zoom: the ink waits, in their look too, and has its own line once they were read so at 100", () => {
		const note = headed();
		note.show(1, 20);
		looks(note, UNREAD);
		note.at.dressing = true;
		note.zoom(OUT, 1, 100);
		note.show(1, 100);
		note.quiet();
		expect.soft(linesOf(note), "no look yet").toEqual(NONE);
		looks(note, HEADING);
		note.show(1, 100);
		note.quiet();
		expect.soft(linesOf(note), "in their look").toEqual(NONE);
		ends(note);
	});

	it.each([["zoomed out", OUT], ["back at 100", 1]] as const)("a heading read at 100 before it had its look, as low still %s: no line by it while the app can still be reading marks, however often it is asked, nor in the first pass after", (_, k) => {
		const note = headed();
		looks(note, UNREAD);
		note.show(1, 20);
		note.at.dressing = true;
		note.zoom(OUT, 1, 100);
		if (k === 1) note.zoom(1, 1, 100);
		for (const pass of [1, 2, 3]) {
			note.once();
			expect.soft(linesOf(note), `pass ${pass}`).toEqual(NONE);
			expect.soft(note.anchors.waitsForRest, `pass ${pass} asks for another`).toBe(true);
		}
		looks(note, HEADING);
		note.show(1, 100);
		note.through();
		expect.soft(linesOf(note), "in their look, at 100").toEqual({ 10: 10, 40: 40, 60: 60, 90: 90 });
		expect.soft(note.off()).toEqual({ 10: 0, 40: 0, 60: 0, 90: 0 });
	});

	it("a heading read at 100 before it had its look, which comes far zoomed out, where 6 px more are the browser's rounding: no line by the height it had without it", () => {
		const note = headed();
		looks(note, UNREAD);
		note.show(1, 20);
		note.zoom(0.1, 1, 100);
		looks(note, HEADING);
		note.show(1, 100);
		for (const pass of [1, 2, 3]) {
			note.quiet();
			expect.soft(linesOf(note), `pass ${pass}`).toEqual(NONE);
		}
		note.through();
		expect.soft(linesOf(note), "read at 100").toEqual({ 10: 10, 40: 40, 60: 60, 90: 90 });
		expect.soft(note.off()).toEqual({ 10: 0, 40: 0, 60: 0, 90: 0 });
	});

	it("a pane says of its text that headings can still grow by themselves, in the three seconds after a zoom and in that note alone", () => {
		let now = 1000;
		const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
		const p = { lastPath: PATH, fontZoom: 1, cssScale: 1, pinchScaleNow: 1, view: { state: { doc: Text.of(["## A heading", "some words"]) }, scaleY: 1, visibleRanges: [] } }, pane = p as unknown as InkOverlayPlugin;
		const says = () => InkOverlayPlugin.prototype.lineLayout.call(pane)?.dressing;
		const said = [says()];
		rowsCanGrow(pane, 3000);
		now += 2900;
		said.push(says());
		p.lastPath = "other.md";
		said.push(says());
		p.lastPath = PATH;
		now += 200;
		said.push(says());
		clock.mockRestore();
		expect(said, "before, 2.9 s after, in another note, 3.1 s after").toEqual([undefined, true, undefined, undefined]);
	});

	it("headings that never are higher than their words: the ink has its own line in the second pass, once the app has read all marks", () => {
		const note = editor([...times(4, PLAIN), UNREAD, ...times(60, PLAIN)], [30, 50]);
		note.show(1, 20);
		note.zoom(OUT, 1, 65);
		note.once();
		expect.soft(linesOf(note), "the first pass").toEqual({ 30: undefined, 50: undefined });
		note.once();
		expect.soft(linesOf(note), "the second").toEqual({ 30: 30, 50: 50 });
		expect.soft(note.off()).toEqual({ 30: 0, 50: 0 });
	});

	it("words that can grow, in a row never read at 100: no line in any pass zoomed out, and none asks for one more; the right line once the whole note was read there, grown or not", () => {
		const still = editor([...times(30, PLAIN), ["as $a$", 15, 15.0387], ...times(60, PLAIN)], [60]), grows = editor([...times(30, PLAIN), ["as $a$", 40, 40.4], ...times(60, PLAIN)], [60]);
		at(grows, 31, ["as $a$", 15, 15.0387]);
		for (const note of [still, grows]) {
			note.show(1, 20);
			note.zoom(OUT, 1, 91);
			for (const pass of [1, 2, 3]) {
				note.once();
				expect.soft(linesOf(note), `pass ${pass}`).toEqual({ 60: undefined });
				expect.soft(note.anchors.waitsForRest, `pass ${pass} asks for one more`).toBe(false);
			}
		}
		at(grows, 31, ["as $a$", 40, 40.4]);
		grows.show(1, 91);
		grows.quiet();
		expect.soft(linesOf(grows), "grown, and never read so at 100").toEqual({ 60: undefined });
		expect.soft(grows.anchors.waitsForRest).toBe(false);
		for (const note of [still, grows]) ends(note);
	});

	it("a pass that cannot be made, a change of the text not read yet: it asks for no other", () => {
		const note = headed();
		looks(note, UNREAD);
		note.show(1, 20);
		note.at.dressing = true;
		note.zoom(OUT, 1, 100);
		note.once();
		expect(note.anchors.waitsForRest, "premise: the pass before asked for one").toBe(true);
		const before = note.at.doc, changes = ChangeSet.of({ from: before.line(80).from, insert: "x" }, before.length);
		note.at.doc = changes.apply(before);
		note.anchors.docChanged(PATH, note.strokes, before, changes, note.at.doc);
		note.once();
		expect(note.anchors.windowOpen, "premise: the changed line is not read").toBe(true);
		expect.soft(note.anchors.waitsForRest).toBe(false);
	});

	it("a block that got the rest of its content between 100 and 25: it is no more the one read at 100, and the ink waits", () => {
		for (const [high, out] of [[200, 270], [300, 340]]) {
			const rows = [["![[a note]]", high, out, false] as Row, ...times(30, PLAIN)], note = editor(rows, [20]);
			note.show(1, 10);
			note.zoom(OUT, 1, 31);
			note.quiet();
			expect.soft(linesOf(note), `${high} and ${out}`).toEqual({ 20: undefined });
		}
		const table = editor([["| a | long | table |", 500, 593, false] as Row, ...times(30, PLAIN)], [20]);
		table.show(1, 10);
		table.zoom(OUT, 1, 31);
		table.quiet();
		expect.soft(linesOf(table), "a table's borders alone").toEqual({ 20: 20 });
	});

	const CALLOUT = [["> [!note]- A callout", 0, 0, false], ["> with words", 30, 31, false], ["> with words", 130, 131.5, false]] as const, DETAILS = [["<details><summary>Words</summary>", 0, 0, false], ["</details>", 30, 31, false], ["</details>", 130, 131.5, false]] as const;
	it.each([CALLOUT, DETAILS].flatMap(([head, shut, open]) => ([["at 25, never read at 100", OUT, false], ["at 25, closed at 100 before", OUT, true], ["at 100 as the note is back there", 1, false], ["at 100 as the note is back there, closed there before", 1, true]] as [string, number, boolean][]).map((w) => [open[0], ...w, head, shut, open] as const)))("%s above opened %s, before the ink under it has a line: by the height it had closed, or none until that is read at 100, the zoom's landing over", (_, what, k, seen, head, shut, open) => {
		const rows = [...times(5, HEADING, PLAIN), head, shut, ...times(40, PLAIN)], note = editor(rows, [30, 45]), own = { 30: 30, 45: 45 }, block = head === DETAILS[0];
		const is = (when: string, has: boolean) => {
			expect.soft(linesOf(note), `${what}: ${when}`).toEqual(has ? own : { 30: undefined, 45: undefined });
			expect.soft(note.off(), `${what}: ${when}`).toEqual(has ? { 30: 100, 45: 100 } : {});
			if (!has) expect.soft(note.strokes.map((s) => round(note.anchors.shownOf(s).bbox.y - s.bbox.y)), `${what}: ${when}`).toEqual([0, 0]);
		};
		note.show(1, seen ? 14 : 8);
		if (seen) note.quiet();
		note.zoom(OUT, 1, 52);
		if (!seen) note.quiet();
		if (k === 1) note.zoom(1, 11, 52);
		at(note, 12, open);
		note.show(k === 1 ? 11 : 1, 52);
		note.quiet();
		is("opened", seen && k !== 1 && block);
		note.zoom(1, 1, 52);
		note.quiet();
		is("read open at 100", seen && (k === 1 || block));
		if (seen) {
			note.through();
			is("gone through at 100, still open", true);
		}
		at(note, 12, shut);
		note.show(1, 52);
		note.quiet();
		expect.soft(linesOf(note), "closed again").toEqual(own);
		expect.soft(note.off(), "closed again").toEqual({ 30: 0, 45: 0 });
	});

	const BLOCKS: [string, string[]][] = [["a callout", ["> [!note] A callout", "> with words"]], ["a formula", ["$$", "a + b", "$$"]], ["a diagram", ["```mermaid", "graph TD", "```"]], ["HTML", ["", "<div>", "words", "</div>", ""]], ["a plugin's code", ["```chart", "words", "```"]]];
	const drawnAs = (words: string[], high: number): Row[] => { const last = words.findLastIndex((w) => w !== ""); return words.map((w, i) => (w === "" ? ["", 15, 15.0387] : i < last ? [w, 0, 0, false] : [w, high, high + 6, false])); };
	const asText = (words: string[]): Row[] => words.map((w) => [w, 15, 15.0387]);
	const caretTo = (note: ReturnType<typeof editor>, line: number, rows: Row[]) => { note.at.caret = line; rows.forEach((r, i) => at(note, 11 + i, r)); note.show(1, note.at.rows.length); };
	const under = (rows: Row[]): Row[] => [HEADING, ...times(9, PLAIN), ...rows, ...times(40, PLAIN)], OWN = { 30: 30, 45: 45 }, WAITS = { 30: undefined, 45: undefined };

	it.each(BLOCKS.flatMap(([what, words]) => [48, 45].flatMap((high) => [true, false].map((seen) => [what, high, seen ? "read at 100 before" : "not read at 100", words, seen] as const))))("%s %i high above old ink, %s, and the caret goes into it zoomed out, where it stands as its lines: by the height it has as a block, or no line until that is read at 100", (what, high, _seen, words, seen) => {
		const block = drawnAs(words, high), note = editor(under(block), [30, 45]), end = note.at.rows.length, known = seen && what !== "a callout";
		note.show(1, seen ? 20 : 8);
		note.zoom(OUT, 1, end);
		if (!seen) {
			note.quiet();
			expect(linesOf(note), "premise: it waits").toEqual(WAITS);
		}
		caretTo(note, 12, asText(words));
		note.quiet();
		expect.soft(linesOf(note), "the caret in it").toEqual(known ? OWN : WAITS);
		note.zoom(1, 1, end);
		note.quiet();
		expect.soft(linesOf(note), "back at 100, the caret in it").toEqual(known ? OWN : WAITS);
		caretTo(note, 1, block);
		note.quiet();
		expect.soft(linesOf(note), "the caret gone, at 100").toEqual(OWN);
		expect.soft(note.off(), "the caret gone, at 100").toEqual({ 30: 0, 45: 0 });
	});

	it.each(BLOCKS.slice(0, 4))("%s the caret is in from the first look at it on, zoomed out and back at 100: no line under it until it was read as a block there", (_, words) => {
		const block = drawnAs(words, 48), note = editor(under(block), [30, 45]), end = note.at.rows.length;
		note.show(1, 8);
		note.at.caret = 12;
		asText(words).forEach((r, i) => at(note, 11 + i, r));
		note.zoom(OUT, 1, end);
		note.quiet();
		expect.soft(linesOf(note), "zoomed out").toEqual(WAITS);
		note.zoom(1, 1, end);
		note.quiet();
		expect.soft(linesOf(note), "back at 100").toEqual(WAITS);
		caretTo(note, 1, block);
		note.quiet();
		expect.soft(linesOf(note), "the caret gone, at 100").toEqual(OWN);
		expect.soft(note.off(), "the caret gone, at 100").toEqual({ 30: 0, 45: 0 });
	});

	it("a closed callout of twenty lines the caret goes into zoomed out: no line by its twenty rows, and its own once it was read closed at 100", () => {
		const words = ["> [!note]- A callout", ...Array.from({ length: 19 }, (_, i) => `> row ${i} of its words`)], shut = drawnAs(words, 30), note = editor(under(shut), [35, 60]), end = note.at.rows.length;
		note.show(1, 8);
		note.zoom(OUT, 1, end);
		note.quiet();
		caretTo(note, 20, asText(words));
		note.quiet();
		expect.soft(linesOf(note), "the caret in it").toEqual({ 35: undefined, 60: undefined });
		caretTo(note, 1, shut);
		note.through();
		expect.soft(linesOf(note), "closed, at 100").toEqual({ 35: 35, 60: 60 });
		expect.soft(note.off(), "closed, at 100").toEqual({ 35: 0, 60: 0 });
	});

	it.each([["a paragraph", [many(2)], 11], ["a heading", [HEADING], 11], ["a list", asText(["- one", "- two"]), 12], ["a quote", asText(["> one", "> two"]), 12], ["code that stands there as text", asText(["```js", "words", "```"]), 13], ["words with a tag", asText(["", "<b>words</b> and words", ""]), 12],
		["a callout that is text without the caret in it too, the caret elsewhere", asText(["> [!note] A callout", "> with words"]), 1]] as [string, Row[], number][])("the caret in %s, zoomed out: the ink below waits as without it, and has its own line once the whole note was read at 100, the caret still there", (_, rows, caret) => {
		const note = editor(under(rows), [30, 45]);
		note.show(1, 8);
		note.at.caret = caret;
		note.zoom(OUT, 1, note.at.rows.length);
		note.quiet();
		expect.soft(linesOf(note)).toEqual(WAITS);
		ends(note);
	});

	it("a pane says whether the caret or a selection is among lines", () => {
		const doc = Text.of(["one", "two", "three", "four"]), says = (from: number, to = from) => {
			const pane = { lastPath: PATH, fontZoom: 1, cssScale: 1, pinchScaleNow: 1, view: { state: { doc, selection: { ranges: [{ from, to }] } }, scaleY: 1, visibleRanges: [] } } as unknown as InkOverlayPlugin, layout = InkOverlayPlugin.prototype.lineLayout.call(pane)!;
			return [[1, 1], [2, 2], [3, 3], [2, 4], [4, 4]].map(([a, b]) => layout.selected!(a!, b!));
		};
		expect([says(4), says(7), says(2, 8)]).toEqual([[false, true, false, true, false], [false, true, false, true, false], [true, true, true, true, false]]);
	});

	it("the editor takes a short heading for its row of text, zoomed out: the ink the first screen did not show waits, and has its own line once the whole note was read at 100", () => {
		const note = editor(NOTE, INKED);
		note.show(1, 20);
		note.quiet();
		note.at.row = HEADING[2];
		note.zoom(OUT, 1, 170);
		note.quiet();
		expect.soft(linesOf(note)).toEqual(each(INKED, FIRST));
		ends(note);
	});

	const LINK = "words and a [name](https://an.address/of/many/letters) in it";
	const READ_LATE: [string, Row[], Row[]][] = [
		["a callout", asText(["> [!note] A callout", "> with words", "> and more"]), drawnAs(["> [!note] A callout", "> with words", "> and more"], 63)],
		["a callout in a quote", asText(["> > [!note] A callout", "> > with words"]), drawnAs(["> > [!note] A callout", "> > with words"], 48)],
		["a table with no bar in front", asText(["a | b", "--- | ---", "c | d"]), drawnAs(["a | b", "--- | ---", "c | d"], 70)],
		["a heading by the line under it", asText(["A heading", "==="]), [["A heading", 21.34, 25.12], ["===", 15, 15.0387]]],
		["two paragraphs with a long address in a link", times(2, [LINK, 45, 45.1161]), times(2, [LINK, 15, 15.0387])],
		["a paragraph with bold words", [["**words** and words", 30, 30.0774]], [["**words** and words", 15, 15.0387]]],
		["a list item that is set in then", [["- many words in it", 15, 15.0387]], [["- many words in it", 30, 30.0774]]],
		["a mark nobody knows", [["{{many words}} and words", 30, 30.0774]], [["{{many words}} and words", 15, 15.0387]]],
	];
	it.each(READ_LATE.flatMap(([what, typed, looks]) => [false, true].map((heading) => [what, heading ? "with a heading under it that gets its look then too" : "and plain rows alone under it", typed, looks, heading] as const)))("%s met zoomed out, %s, drawn as it is typed until the app has read it: no line by the rows it takes till then, nor by those it has then, and its own once the whole note was read at 100", (_, _under, typed, looks, heading) => {
		const below = (seen: boolean): Row[] => (heading ? [seen ? HEADING : UNREAD, ...times(39, PLAIN)] : times(40, PLAIN)), note = editor([HEADING, ...times(9, PLAIN), ...looks, ...below(true)], [30, 45]), end = note.at.rows.length;
		const stands = (rows: Row[], seen: boolean) => { [...rows, ...below(seen)].forEach((r, i) => at(note, 11 + i, r)); note.show(1, end); };
		note.show(1, 8);
		note.zoom(OUT, 1, 9);
		note.quiet();
		stands(typed, false);
		note.anchors.anchorMeasured(PATH, note.strokes, false, true);
		expect.soft(linesOf(note), "as it is typed, in the first still frame").toEqual(WAITS);
		stands(looks, true);
		note.quiet();
		expect.soft(linesOf(note), "read").toEqual(WAITS);
		ends(note);
	});

	it.each([
		["with commas, straight quotes, brackets, a hyphen and figures", 'Words, more: "quoted" (or not) - 10 12.'], ["with a year in front", "2026 was a year"], ["empty", ""],
	])("a short row of words %s among plain ones under the first screen: the ink below has its line in the first still frame", (_, words) => {
		const note = editor([...times(10, PLAIN), [words, 15, 15.0387], ...times(40, PLAIN)], [30, 45]);
		note.show(1, 8);
		note.zoom(OUT, 1, 9);
		note.quiet();
		note.show(1, note.at.rows.length);
		note.anchors.anchorMeasured(PATH, note.strokes, false, true);
		expect.soft(linesOf(note)).toEqual(OWN);
		ends(note);
	});

	it.each([
		["with curly quotes, a dash and a slash", "Words, more: \u201cquoted\u201d (or not) \u2013 10/12."], ["in Cyrillic letters", "\u0421\u043b\u043e\u0432\u0430 \u0438 \u0441\u043b\u043e\u0432\u0430."], ["in Chinese", "\u6587\u5b57\u3001\u6587\u5b57\u3002"],
	])("a short row of words %s among plain ones under the first screen: it does not count as short zoomed out, so the ink below waits there, at once and at rest, and has its own line once the whole note was read at 100", (_, words) => {
		const note = editor([...times(10, PLAIN), [words, 15, 15.0387], ...times(40, PLAIN)], [30, 45]);
		note.show(1, 8);
		note.zoom(OUT, 1, 9);
		note.quiet();
		note.show(1, note.at.rows.length);
		note.anchors.anchorMeasured(PATH, note.strokes, false, true);
		expect.soft(linesOf(note), "in the first still frame").toEqual(WAITS);
		note.quiet();
		expect.soft(linesOf(note), "at rest").toEqual(WAITS);
		ends(note);
	});

	it("two paragraphs with a long address in a link, read at 100 as they are typed and zoomed out at once: the ink below waits, and has its own line once they were read there as they are then", () => {
		const looks = times(2, [LINK, 15, 15.0387]), note = editor(under(looks), [30, 45]);
		for (const n of [11, 12]) at(note, n, [LINK, 45, 45.1161]);
		note.show(1, 20);
		for (const n of [11, 12]) at(note, n, looks[0]!);
		note.zoom(OUT, 1, note.at.rows.length);
		note.quiet();
		expect.soft(linesOf(note)).toEqual(WAITS);
		ends(note);
	});

	it("two paragraphs with a long address in a link, met at 50 percent as they are typed and zoomed on at once: the ink below waits, and has its own line once they were read at 100", () => {
		const looks = times(2, [LINK, 15, 15.0387]), note = editor(under(looks), [30, 45]), end = note.at.rows.length;
		note.show(1, 8);
		for (const n of [11, 12]) at(note, n, [LINK, 45, 45.1161]);
		note.zoom(0.5, 1, end);
		for (const n of [11, 12]) at(note, n, looks[0]!);
		note.zoom(OUT, 1, end);
		note.quiet();
		expect.soft(linesOf(note)).toEqual(WAITS);
		ends(note);
	});

	it.each([[1, "the first screen read to its end"], [60, "far down, the rows above it never drawn"]])("two paragraphs with a link the note was at rest with at 100, a row shorter at 25, line %i on, %s: their height stays the one read there", (from) => {
		const rows = [HEADING, ...times(from + 8, PLAIN), ...times(2, [LINK, 45, 30.0774] as Row), ...times(40, PLAIN)], inked = [from + 29, from + 44], note = editor(rows, inked);
		note.show(1, 20);
		note.quiet();
		note.show(from, from + 19);
		note.quiet();
		note.zoom(OUT, 1, rows.length);
		note.quiet();
		expect.soft(linesOf(note)).toEqual(each(inked, (n) => n));
	});

	it("a little scroll, and zoomed out at once: rows the note was at rest with at 100 keep the height read there", () => {
		const note = editor(under(times(2, [LINK, 45, 30.0774])), [30, 45]);
		note.show(1, 20);
		note.quiet();
		note.show(5, 24);
		note.zoom(OUT, 1, note.at.rows.length);
		note.quiet();
		expect.soft(linesOf(note)).toEqual(OWN);
	});

	it("a little scroll, and zoomed in at once, the rows with marks above the pane then: the ink below goes by the height they were read at", () => {
		const note = editor(under([["- many words in it", 30, 30.0774], ["> a quote", 15, 15.0387], [LINK, 45, 45.1161]]), [30, 45]);
		note.show(1, 50);
		note.zoom(2, 20, 50);
		note.quiet();
		expect.soft(linesOf(note)).toEqual(OWN);
	});

	it("two paragraphs with a link flung past at 100 as they are typed, the note at rest further down, zoomed out: the ink below waits, and has its own line once they were read there as they are then", () => {
		const looks = times(2, [LINK, 15, 15.0387]), note = editor(under(looks), [45]);
		for (const n of [11, 12]) at(note, n, [LINK, 45, 45.1161]);
		note.show(1, 20);
		note.show(21, 40);
		note.quiet();
		for (const n of [11, 12]) at(note, n, looks[0]!);
		note.zoom(OUT, 1, note.at.rows.length);
		note.quiet();
		expect.soft(linesOf(note)).toEqual(none([45]));
		ends(note);
	});

	it("flung through at 100 again, rows the note was at rest with before, and at rest further down: they keep the height read there, and the ink on and near them has its line zoomed out and zoomed in; the ink below rows only flung past has its own once the whole note was read there", () => {
		for (const [k, from, to] of [[OUT, 1, 72], [2, 30, 72]] as const) {
			const note = editor([...under([...times(2, [LINK, 45, 30.0774] as Row), ["- many words in it", 30, 15.0387]]), ...times(19, PLAIN)], [30, 45, 65]);
			note.show(1, 20);
			note.quiet();
			note.show(21, 45);
			note.quiet();
			for (const n of [40, 25, 10, 1, 15, 30]) note.show(n, n + 20);
			note.quiet();
			note.zoom(k, from, to);
			note.quiet();
			expect.soft(linesOf(note), `at ${k}`).toEqual({ 30: 30, 45: 45, 65: undefined });
			ends(note);
		}
	});

	it("back at 100 and at once out again, two paragraphs read there as they are typed that time: as many rows as they are read with after it", () => {
		const looks = times(2, [LINK, 15, 15.0387]), note = editor(under(looks), [45]);
		note.show(1, 20);
		note.quiet();
		note.zoom(OUT, 1, 25);
		note.quiet();
		for (const n of [11, 12]) at(note, n, [LINK, 45, 45.1161]);
		note.zoom(1, 1, 20);
		for (const n of [11, 12]) at(note, n, looks[0]!);
		note.zoom(OUT, 1, note.at.rows.length);
		note.quiet();
		expect.soft(linesOf(note)).toEqual({ 45: 45 });
	});

	it("rows with marks far down at 100, the rows above never drawn: they ask for no pass of their own", () => {
		const note = editor([...times(70, PLAIN), [LINK, 15, 15.0387], ...times(20, PLAIN)], [80]);
		note.show(1, 20);
		note.quiet();
		note.anchors.drawn(60, 79);
		for (let n = 60; n < 80; n++) note.at.map[n - 1] = note.painted(n);
		expect(note.anchors.drawn(60, 79, true, true)).toBe(false);
	});

	it.each([["a heading no higher than a row of words", ["## A heading", 15, 15.0387]], ["a row with code in it, a little higher", ["`code` and words", 18, 18.1]]] as [string, Row][])("%s, read at 100 and zoomed out at once: the ink below has its line as soon as the note is at rest", (_, row) => {
		const note = editor(under([row]), [30, 45]);
		note.show(1, 20);
		note.zoom(OUT, 1, note.at.rows.length);
		note.quiet();
		expect.soft(linesOf(note)).toEqual(OWN);
	});

	it("a callout three rows high at 100, zoomed out at once and lower for a moment: the ink below waits, and has its own line once the callout was read at 100 and at rest", () => {
		const block = drawnAs(["> [!note] A callout", "> with words"], 45), note = editor(under(block), [30, 45]), end = note.at.rows.length;
		note.show(1, 20);
		at(note, 12, [block[1]![0], 45, 20, false]);
		note.zoom(OUT, 1, end);
		note.quiet();
		expect.soft(linesOf(note), "lower").toEqual(WAITS);
		at(note, 12, block[1]!);
		note.show(1, end);
		note.quiet();
		expect.soft(linesOf(note), "as high again").toEqual(WAITS);
		ends(note);
	});

	it("two paragraphs with a long address in a link, at rest zoomed out as they are typed and read later: ink met after that waits, and has its own line once they were read at 100", () => {
		const looks = times(2, [LINK, 15, 15.0387]), note = editor(under(looks), [45]);
		note.show(1, 8);
		for (const n of [11, 12]) at(note, n, [LINK, 45, 45.1161]);
		note.zoom(OUT, 1, 25);
		note.quiet();
		for (const n of [11, 12]) at(note, n, looks[0]!);
		note.show(1, note.at.rows.length);
		note.quiet();
		expect.soft(linesOf(note)).toEqual(none([45]));
		ends(note);
	});

	it("the row that kept the ink back is read at 100, where the whole note was measured before: it asks for no pass of its own there; the next letter typed brings one, and the ink has its line", () => {
		const note = editor(under(drawnAs(["> [!note] A callout", "> with words"], 48)), [30, 45]), end = note.at.rows.length;
		note.show(1, 8);
		note.zoom(OUT, 1, end);
		note.quiet();
		note.zoom(1, 1, 8);
		note.quiet();
		expect(linesOf(note), "premise: it waits").toEqual(WAITS);
		note.anchors.drawn(1, end);
		for (let n = 1; n <= end; n++) note.at.map[n - 1] = note.painted(n);
		expect.soft([note.anchors.drawn(1, end, true, true), note.anchors.markable], "asked for").toEqual([false, false]);
		const drawn = note.anchors.drawn.bind(note.anchors), asked: boolean[] = [], asks = vi.spyOn(note.anchors, "drawn").mockImplementation((...lines) => {
			asked.push(drawn(...lines) || note.anchors.markable);
			return false;
		});
		note.change({ from: note.at.doc.line(3).to, insert: "x" }, note.at.rows, 1, end);
		asks.mockRestore();
		expect.soft(asked, "asked for by the letter").toContain(true);
		note.quiet();
		expect.soft(linesOf(note)).toEqual(OWN);
	});

	it("at 25, at 100 and at 25 again at once, nothing drawn that was not before: the row that kept the ink back told nothing in the first moment at 100, no pass is asked for, and the ink has its own line once the whole note was read there", () => {
		const block = drawnAs(["> [!note] A callout", "> with words"], 48), note = editor(under(block), [30, 45]), end = note.at.rows.length;
		note.show(1, 8);
		note.zoom(OUT, 1, end);
		note.quiet();
		note.zoom(1, 1, end);
		expect(linesOf(note), "premise: it waits").toEqual(WAITS);
		note.zoom(OUT, 1, end);
		expect.soft([note.anchors.drawn(1, end, true, true), note.anchors.alone, note.anchors.markable], "asked for").toEqual([false, false, false]);
		note.quiet();
		expect.soft(linesOf(note)).toEqual(WAITS);
		expect.soft(note.anchors.drawn(1, end, true, true), "asked for again").toBe(false);
		ends(note);
	});

	it("a callout opened at 100 before the first zoom, old ink further down read zoomed out: it waits, and has the line it was written by once the whole note was read at 100", () => {
		const [head, shut, open] = CALLOUT, note = editor([...times(5, HEADING, PLAIN), head, shut, ...times(80, PLAIN)], [80]);
		note.show(1, 20);
		note.quiet();
		at(note, 12, open);
		note.show(1, 20);
		note.quiet();
		note.zoom(OUT, 1, 92);
		note.quiet();
		expect.soft(linesOf(note)).toEqual(none([80]));
		ends(note, 100);
	});

	it("a callout whose words come in a moment after it is drawn, and one a line is put into: the ink below waits zoomed out, and has its own line once it was read at 100 as high as it is then", () => {
		const [head, shut] = CALLOUT, rows = [...times(5, HEADING, PLAIN), head, shut, ...times(40, PLAIN)], late = editor(rows, [30]);
		at(late, 12, [shut[0], 18, 18.5, false]);
		late.show(1, 14);
		at(late, 12, shut);
		late.show(1, 14);
		late.zoom(OUT, 1, 52);
		late.quiet();
		expect.soft(linesOf(late), "its words came late").toEqual(none([30]));
		ends(late);
		const more = [...rows.slice(0, 11), ["> one line more", 0, 0, false] as Row, [shut[0], 45, 46.5, false] as Row, ...rows.slice(12)], typed = editor(rows, []);
		typed.show(1, 14);
		typed.quiet();
		typed.change({ from: typed.at.doc.line(12).from, insert: "> one line more\n" }, more, 1, 15);
		typed.quiet();
		typed.strokes.push(stroke("31", tops(more.map((r) => r[1]))[30]! + 6));
		typed.zoom(OUT, 1, 53);
		typed.quiet();
		expect.soft(linesOf(typed), "a line put into it").toEqual(none([31]));
		ends(typed);
	});

	it("a callout that does not fold, as high at 100 as at 25, with words that break otherwise there, or with a picture in it that comes late, and a quote: the ink below has its line once they are read at 100", () => {
		const STANDS = "> [!note] Words", FOLDS = "> [!note]+ Words";
		for (const [what, early, high, head] of [["> with words", 31, 30, STANDS], ["> words that break otherwise", 76, 60, STANDS], ["> ![[picture]]", 41, 140, STANDS], ["> ![[picture]]", 41, 140, FOLDS], ["> a quote", 15.0387, 15, "> of two rows"]] as [string, number, number, string][]) {
			const rows = [...times(5, HEADING, PLAIN), [head, 0, 0, false] as Row, [what, high, high * 1.01, what === "> a quote"] as Row, ...times(40, PLAIN)], note = editor(rows, [30, 45]);
			at(note, 12, [what, early, early, what === "> a quote"]);
			note.show(1, 8);
			note.zoom(OUT, 1, 52);
			note.quiet();
			at(note, 12, rows[11]!);
			note.show(1, 52);
			note.through();
			expect.soft(linesOf(note), what).toEqual({ 30: 30, 45: 45 });
			expect.soft(note.off(), what).toEqual({ 30: 0, 45: 0 });
		}
	});

	it("a row with a formula that is not drawn yet at 25, as high as plain text there: the plain rows stay as high as plain rows", () => {
		const late: Row = ["words and $a$", 20, PLAIN[2]], rows = [late, ...times(40, PLAIN)], inked = [10, 35], note = editor(rows, inked);
		note.show(1, 20);
		note.zoom(OUT, 1, 41);
		note.quiet();
		expect.soft(linesOf(note)).toEqual({ 10: 10, 35: 35 });
		expect.soft(note.strokes.map((s) => round(s.lineAnchor!.top))).toEqual(inked.map((n) => 20 + (n - 2) * 15));
		const alone = editor(rows, [35]);
		alone.show(1, 1);
		alone.zoom(OUT, 1, 41);
		alone.quiet();
		expect.soft(linesOf(alone), "no plain row read at 100").toEqual({ 35: undefined });
	});

	it("at 100, at 50 further down, then at 25 there: neither tells the height at 100, and the ink has its own line once the whole note was read there", () => {
		const note = editor(NOTE, INKED);
		note.show(1, 20);
		note.zoom(0.5, 1, 100);
		note.show(60, 100);
		note.zoom(OUT, 60, 170);
		note.quiet();
		expect.soft(linesOf(note)).toEqual(none(INKED));
		note.zoom(1, 1, 170);
		note.quiet();
		expect.soft(note.off()).toEqual({ 5: 0, 11: 0 });
		ends(note);
	});

	it("at 100, at 110 further down, then at 25: a height read over 100 percent is not the one of 100", () => {
		const note = editor(NOTE, INKED);
		note.show(1, 20);
		note.zoom(1.1, 1, 60);
		note.zoom(OUT, 1, 170);
		note.quiet();
		expect.soft(linesOf(note)).toEqual(none(INKED));
		ends(note);
		expect.soft(note.strokes.map((s) => round(s.lineAnchor?.top ?? NaN)), "by the heights of 100").toEqual(INKED.map((n) => round(tops(NOTE.map((r) => r[1]))[n - 1]!)));
	});

	it("a note only read over 100 percent: under a heading and a table the ink waits, as zoomed out", () => {
		const rows = [HEADING, TABLE, ...times(30, PLAIN)], note = editor(rows, [20]);
		note.zoom(1.1, 1, 32);
		note.quiet();
		expect.soft(linesOf(note)).toEqual({ 20: undefined });
		note.through();
		expect.soft(linesOf(note)).toEqual({ 20: 20 });
		expect.soft(note.off()).toEqual({ 20: 0 });
	});

	const CODE: Row = ["words and `code`", 15.62, 16.46], TAG: Row = ["words and #tag", 15, 15.37];
	it.each([["inline code", CODE], ["a tag", TAG]] as [string, Row][])("a row with %s is no plain row: its like tells nothing of it zoomed out, nor of a longer paragraph with it, and the ink below has its own line once both were read at 100", (_, row) => {
		const long = (rows: number): Row => [`${row[0]} ${"many words ".repeat(rows)}`, row[1] + 15 * rows, row[2] + PLAIN[2] * rows];
		const rows = [row, long(2), ...times(20, PLAIN), row, long(2), ...times(20, PLAIN), long(9), ...times(10, PLAIN)], note = editor(rows, [40, 54]);
		note.show(1, 10);
		note.zoom(OUT, 1, 55);
		note.quiet();
		expect.soft(linesOf(note)).toEqual({ 40: undefined, 54: undefined });
		note.strokes.pop();
		note.quiet();
		expect.soft(linesOf(note), "with no ink under the longer one").toEqual(none([40]));
		ends(note);
		expect.soft(round(note.strokes[0]!.lineAnchor?.top ?? NaN)).toBe(round(2 * (row[1] + row[1] + 30) + 35 * 15));
	});

	it("rows drawn without their look: the ink below waits, and gets its line once they are read as they are", () => {
		const rows = times(10, HEADING, PLAIN, PLAIN, PLAIN), note = editor(rows, [3, 30]);
		note.show(1, 4);
		note.at.untold = true;
		note.show(5, 24);
		note.at.untold = false;
		note.show(25, 40);
		note.quiet();
		expect.soft(linesOf(note), "read without").toEqual({ 3: 3, 30: undefined });
		expect.soft(note.at.k, "at 100 the ink above has its line all the same").toBe(1);
		note.show(5, 24);
		note.quiet();
		expect.soft(linesOf(note), "read with it").toEqual({ 3: 3, 30: 30 });
		expect.soft(note.off()).toEqual({ 3: 0, 30: 0 });
	});

	it("rows drawn first without their look at 25, plain ones as high as with it: the ink below waits, and has its own line once the whole note was read at 100", () => {
		const rows = times(10, HEADING, PLAIN, PLAIN, PLAIN), note = editor(rows, [3, 30]);
		note.show(1, 8);
		note.at.untold = true;
		note.zoom(OUT, 1, 40);
		note.at.untold = false;
		note.show(1, 40);
		note.quiet();
		expect.soft(linesOf(note)).toEqual(none([3, 30]));
		ends(note);
	});

	it("a row read at 100 and drawn without its look since keeps its height", () => {
		const rows = times(10, HEADING, PLAIN, PLAIN, PLAIN), note = editor(rows, [30]);
		note.show(1, 40);
		note.at.untold = true;
		note.show(5, 24);
		note.at.untold = false;
		note.show(25, 40);
		note.quiet();
		expect.soft(note.line(30)).toBe(30);
		expect.soft(round(note.strokes[0]!.lineAnchor!.top)).toBe(round(8 * 21.34 + 21 * 15));
	});

	it("lines put in and taken out above at 25: the ink below waits, and has its own line once the whole note was read at 100", () => {
		const note = editor(NOTE, []), { at: a, change } = note;
		note.show(1, 20);
		note.zoom(OUT, 1, 170);
		change({ from: a.doc.line(3).from, insert: `${PLAIN[0]}\n${HEADING[0]}\n` }, [...NOTE.slice(0, 2), PLAIN, HEADING, ...NOTE.slice(2)], 1, 40);
		change({ from: a.doc.line(51).from, to: a.doc.line(54).from }, [...a.rows.slice(0, 50), ...a.rows.slice(53)], 40, 80);
		const high = tops(a.rows.map((r) => r[1])), ink = [30, 120, 160].map((n) => stroke(`${n}`, high[n - 1]! + 6));
		note.strokes.push(...ink);
		note.quiet();
		expect.soft(linesOf(note)).toEqual(none([30, 120, 160]));
		ends(note);
	});
});

describe("old ink whose rows come into the pane while the note is scrolled zoomed out", () => {
	const soon = (note: ReturnType<typeof editor>) => note.anchors.anchorMeasured(PATH, note.strokes, false, true);
	const out = (rows: Row[], inked: number[]) => {
		const note = editor(rows, inked);
		note.show(1, 20);
		note.zoom(OUT, 1, 60);
		return note;
	};
	const PLAINS = times(170, PLAIN);

	it("short rows of plain words, as high at 100 as others read there: its line at once, the one it was written by, and the same at rest", () => {
		const note = out(PLAINS, INKED);
		note.show(41, 100);
		expect.soft(note.anchors.tieWaits(note.strokes), "there is ink to ask for").toBe(true);
		expect.soft(soon(note)).toBe(5);
		const at = INKED.slice(0, 5);
		expect.soft(linesOf(note)).toEqual(each(INKED, (n) => (at.includes(n) ? n : undefined)));
		expect.soft(note.off()).toEqual(each(at, () => 0));
		expect.soft(note.anchors.tieWaits(note.strokes), "none is left over the drawn rows").toBe(false);
		note.show(81, 170);
		soon(note);
		const had = note.strokes.map((s) => s.lineAnchor);
		note.quiet();
		expect.soft(linesOf(note)).toEqual(each(INKED, (n) => n));
		expect.soft(note.strokes.every((s, i) => s.lineAnchor === had[i]), "at rest nothing more").toBe(true);
		note.zoom(1, 1, 170);
		expect.soft(note.off(), "back at 100").toEqual(each(INKED, () => 0));
	});

	it("headings and longer paragraphs among the rows, not read at 100: no line at once nor at rest, and its own once the whole note was read there", () => {
		const note = out(NOTE, INKED);
		for (const [from, to] of [[41, 100], [81, 170]] as const) {
			note.show(from, to);
			expect.soft(soon(note), `rows ${from} to ${to}`).toBe(0);
		}
		expect.soft(linesOf(note), "at once").toEqual(none(INKED));
		note.quiet();
		expect.soft(linesOf(note), "at rest").toEqual(none(INKED));
		ends(note);
	});

	it("a row of a look never read at 100, read for the first time now: it tells no height, and the ink waits until it is read there", () => {
		const rows = [...times(80, PLAIN), ["### Another look", 19, 22] as Row, ...times(39, PLAIN)], note = out(rows, [70, 100]);
		note.show(41, 120);
		expect.soft(soon(note)).toBe(0);
		expect.soft(linesOf(note)).toEqual({ 70: undefined, 100: undefined });
		note.show(41, 120);
		expect.soft(note.anchors.tieWaits(note.strokes), "nothing to ask for while that row is as it is").toBe(false);
		note.quiet();
		expect.soft(linesOf(note), "nor at rest").toEqual({ 70: undefined, 100: undefined });
		note.through();
		expect.soft(linesOf(note), "read at 100").toEqual({ 70: 70, 100: 100 });
		expect.soft(note.off()).toEqual({ 70: 0, 100: 0 });
	});

	it.each([["a formula", "as $a$"], ["a picture", "![[picture]] and words"], ["a query", "`= 1 + 1` and words"], ["a tag", "<b>words</b> and more"], ["code", "```"]])("%s in a row above it, as high as plain text at first: no line at once nor at rest zoomed out, and the right one once the whole note was read at 100", (_, words) => {
		const late: Row = [words, 60, 61], note = out([late, ...times(79, PLAIN), late, ...times(39, PLAIN)], [70, 100]);
		note.at.rows = note.at.rows.map((r, i) => (i === 80 ? [words, 15, 15.0387] : r));
		note.show(41, 120);
		expect.soft(soon(note), "its row can still grow").toBe(0);
		expect.soft(linesOf(note)).toEqual({ 70: undefined, 100: undefined });
		at(note, 81, late);
		note.show(41, 120);
		note.quiet();
		expect.soft(linesOf(note), "at rest").toEqual(none([70, 100]));
		ends(note);
	});

	it("words that can grow, in a row not read at 100, the pass at rest over: ink further down waits, and has its own line once the whole note was read there", () => {
		const formula: Row = ["as $a$", 15, 15.0387], note = out([...times(30, PLAIN), formula, ...times(89, PLAIN)], [100]);
		note.quiet();
		note.show(41, 120);
		expect.soft(soon(note)).toBe(0);
		note.quiet();
		expect.soft(linesOf(note)).toEqual(none([100]));
		ends(note);
	});

	it("a zoom that lands: nothing at once", () => {
		const note = out(NOTE, INKED);
		expect(note.anchors.standsStill, "rows were read at this zoom").toBe(true);
		note.at.k = 0.5;
		expect.soft(note.anchors.standsStill).toBe(false);
		expect.soft(soon(note)).toBe(0);
		expect.soft(linesOf(note)).toEqual(each(INKED, () => undefined));
	});

	it("never zoomed: nothing at once, and everything as it was at rest", () => {
		const note = editor(NOTE, INKED);
		note.show(1, 60);
		expect.soft(soon(note)).toBe(0);
		expect.soft(linesOf(note)).toEqual(each(INKED, () => undefined));
	});

	it("a look that comes with a transaction, other heights by the editor's guess: no line by it nor by the measure after it, and the right one once the whole note was read at 100", () => {
		const note = out([...times(60, PLAIN), ...times(20, many(3), PLAIN), ...times(40, PLAIN)], [90, 100]);
		for (let n = 61; n <= 120; n++) note.at.map[n - 1] = PLAIN[2];
		note.anchors.drawn(41, 120);
		expect.soft(soon(note)).toBe(0);
		expect.soft(linesOf(note)).toEqual({ 90: undefined, 100: undefined });
		note.show(41, 120);
		expect.soft(soon(note), "read").toBe(0);
		expect.soft(linesOf(note)).toEqual(none([90, 100]));
		ends(note);
	});

	it("a picture read at 100 in its first moment and scrolled off, drawn at 25 as low again: no line before the note is at rest", () => {
		const picture: Row = ["![[picture]] and words", 300, 301, false], note = editor([...times(15, PLAIN), picture, ...times(104, PLAIN)], [70, 100]);
		at(note, 16, [picture[0], 21, 21.5, false]);
		note.show(1, 20);
		note.zoom(OUT, 1, 60);
		note.show(5, 120);
		expect.soft(soon(note)).toBe(0);
		at(note, 16, picture);
		note.show(5, 120);
		note.quiet();
		expect.soft(linesOf(note), "it has grown, and was never read at 100 so").toEqual({ 70: undefined, 100: undefined });
		note.through();
		expect.soft(linesOf(note)).toEqual({ 70: 70, 100: 100 });
	});

	it("ink that has a line, and one of another width: the first keeps it, the other gets one with the ink that has none", () => {
		const note = out(PLAINS, INKED), far = { line: 3, top: 36.34, y: note.strokes[2]!.bbox.y, key: 1, width: 300, fontPx: 10 };
		note.strokes[2]!.lineAnchor = far;
		soon(note);
		const had = note.strokes[0]!.lineAnchor;
		expect.soft(had?.line).toBe(5);
		delete had!.above;
		note.show(41, 100);
		soon(note);
		expect.soft(note.strokes[0]!.lineAnchor === had, "its line is the same").toBe(true);
		expect.soft(had!.above, "and not looked at before the note is at rest").toBe(undefined);
		expect.soft([note.strokes[2]!.lineAnchor?.line, note.strokes[3]!.lineAnchor?.line], "the one of another width, and the one below it").toEqual([44, 78]);
	});

	it("ink that all has its line in a column of another width: it is asked for, and has its own line at once", () => {
		const note = out(PLAINS, INKED), at = INKED.slice(0, 5);
		for (const s of note.strokes) s.lineAnchor = { line: 3, top: 36.34, y: s.bbox.y, key: 1, width: 300, fontPx: 10 };
		note.show(41, 100);
		expect.soft(note.anchors.tieWaits(note.strokes)).toBe(true);
		expect.soft(soon(note)).toBe(5);
		expect.soft(linesOf(note), "the others' rows are not drawn").toEqual(each(INKED, (n) => (at.includes(n) ? n : 3)));
		note.show(41, 100);
		expect.soft(note.anchors.tieWaits(note.strokes), "none is left over the drawn rows").toBe(false);
	});

	it("ink shown elsewhere with no line taken anew, one it had for this width before: it is painted there", () => {
		let now = 1000;
		const clock = vi.spyOn(performance, "now").mockImplementation(() => now), painted: string[] = [];
		const p = {
			view: { viewState: { editorWidth: 700 }, dom: { ownerDocument: {} } }, container: {}, frame: { locked: false }, pinchScaleNow: OUT, pinchRefScale: null, path: "",
			filePath() { return this.path; }, lineOnScreen: () => true, lineAnchorsMoved: (path: string) => void painted.push(path), lineAnchors: { generation: 1, anchorMeasured() { this.generation++; return 0; } },
		}, pane = p as unknown as InkOverlayPlugin;
		InkOverlayPlugin.prototype.updateLineAnchors.call(pane, {} as never);
		p.path = PATH;
		now += 1000;
		tieDrawnInk(pane);
		clock.mockRestore();
		expect(painted).toEqual([PATH]);
	});

	it("a pass that asks for one more: that comes 1.2 s after it, once, for the note it was asked for, and not beside one that is on its way; not once there has been another zoom, and no pass for lines that were read is lost by it", () => {
		let now = 0;
		const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
		const pane = (zoom = OUT) => {
			const timers: { at: number; run: () => void }[] = [], passes: [string, number][] = [], arms: string[] = [], asked = new Set<string>(), began = now, doc = Text.of(["x"]);
			const p = {
				path: "a", container: {}, view: { viewport: { from: 0, to: 1 }, state: { doc } }, frame: { locked: false }, builder: null, router: null, pinchRefScale: null as number | null, pinchScaleNow: zoom, zoomedText: false, lineAnchorPassTimer: 0, lineAnchorPassWaits: false, lineDrawnAt: -1e9,
				winRef: { setTimeout: (run: () => void, ms: number) => timers.push({ at: now + ms, run }) },
				filePath() { return this.path; }, lineOnScreen: () => true, requestLineBoxes() {}, applyColumnHold() {}, lineAnchorsMoved() {},
				armLineAnchorPass(path: string, ms: number, own = false) { arms.push(path); InkOverlayPlugin.prototype.armLineAnchorPass.call(p as unknown as InkOverlayPlugin, path, ms, own); },
				lineAnchors: { generation: 1, booked: [], follow: { any: false }, waitsForRest: false, markable: false, alone: false, zooms: 0, drawn: (): boolean => false, measuredFor: (): number => doc.lineAt(p.view.viewport.to).number, anchorMeasured(path: string) { passes.push([path, now - began]); this.waitsForRest = !asked.has(path); asked.add(path); return 0; } },
			};
			const go = (ms: number) => {
				for (const end = now + ms; ;) {
					const due = timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
					if (!due) { now = end; return; }
					timers.splice(timers.indexOf(due), 1);
					now = Math.max(now, due.at);
					due.run();
				}
			};
			const to = (k: number, read = true) => {
				p.pinchScaleNow = k;
				if (read) p.lineAnchors.zooms++;
			};
			const drawn = (asked: boolean, alone = false) => {
				Object.assign(p.lineAnchors, { alone, drawn: () => asked });
				InkOverlayPlugin.prototype.lineAnchorsDrawn.call(p as unknown as InkOverlayPlugin, "a", doc, [stroke("1", 6)], true);
			};
			p.armLineAnchorPass("a", 300);
			return { p, go, passes, arms, to, drawn, times: () => passes.length };
		};
		const still = pane();
		still.go(10_000);
		expect.soft(still.passes, "nobody does anything").toEqual([["a", 300], ["a", 1500]]);
		const other = pane();
		other.go(500);
		other.p.path = "b";
		other.p.armLineAnchorPass("b", 300);
		other.go(10_000);
		expect.soft(other.passes, "another note in the pane").toEqual([["a", 300], ["b", 800], ["b", 2000]]);
		expect.soft(other.arms, "none asked for the note before").toEqual(["a", "b", "b"]);
		const scrolled = pane();
		scrolled.go(1400);
		scrolled.p.lineDrawnAt = now;
		scrolled.p.armLineAnchorPass("a", 300);
		scrolled.go(10_000);
		expect.soft(scrolled.passes, "lines drawn since: one for both").toEqual([["a", 300], ["a", 1700]]);
		const here = pane(1);
		here.go(10_000);
		expect.soft(here.passes, "asked for at 100, and never at another zoom").toEqual([["a", 300], ["a", 1500]]);
		const back = pane();
		back.go(500);
		back.to(1);
		back.go(10_000);
		expect.soft(back.passes, "asked for at 25, back at 100 before it comes").toEqual([["a", 300]]);
		const unread = pane();
		unread.go(1400);
		unread.to(1, false);
		unread.go(10_000);
		expect.soft(unread.passes, "back at 100, and no measure yet").toEqual([["a", 300]]);
		const there = pane(1);
		there.go(500);
		there.to(2.45);
		there.go(200);
		there.to(1);
		there.go(10_000);
		expect.soft(there.passes, "asked for at 100, out and back before it comes").toEqual([["a", 300]]);
		const fingers = pane();
		fingers.go(1400);
		fingers.p.pinchRefScale = OUT;
		fingers.go(200);
		fingers.to(1);
		fingers.p.pinchRefScale = null;
		fingers.go(10_000);
		expect.soft(fingers.passes, "put off by two fingers that let go at 100").toEqual([["a", 300]]);
		const bare = pane();
		bare.go(10_000);
		bare.drawn(true, true);
		bare.p.armLineAnchorPass("a", 300);
		bare.to(1);
		bare.go(10_000);
		expect.soft(bare.times(), "asked for by somebody who says nothing: an ordinary one").toBeGreaterThan(2);
		const landed = pane();
		landed.go(1400);
		landed.p.pinchRefScale = OUT;
		landed.go(200);
		landed.to(0.3);
		landed.p.pinchRefScale = null;
		landed.drawn(true, true);
		landed.go(10_000);
		expect.soft(landed.times(), "put off by two fingers that let go at 30, where the ink asks anew").toBe(2);
		const twice = pane(), start = now;
		twice.p.lineAnchors.anchorMeasured = (path: string) => {
			twice.passes.push([path, now - start]);
			twice.p.lineAnchors.waitsForRest = twice.passes.length < 3;
			return 0;
		};
		twice.go(400);
		twice.to(0.2);
		twice.drawn(true);
		twice.go(1050);
		twice.p.builder = {} as never;
		twice.go(550);
		twice.p.builder = null;
		twice.go(10_000);
		expect.soft(twice.passes, "asked for at two zooms, the pen down as both come: the one for the zoom of now, after the pen").toEqual([["a", 300], ["a", 700], ["a", 2200]]);
		const held = pane();
		held.go(1400);
		held.p.zoomedText = true;
		held.go(200);
		expect(held.p.lineAnchorPassWaits, "premise: held off").toBe(true);
		held.to(1);
		held.p.zoomedText = false;
		held.drawn(false);
		held.go(10_000);
		expect.soft(held.passes, "held off, and back at 100").toEqual([["a", 300]]);
		const known = pane();
		known.go(10_000);
		known.drawn(true, true);
		known.go(200);
		known.to(1);
		known.go(10_000);
		expect.soft(known.times(), "asked for by the ink alone at 25, and back at 100").toBe(2);
		known.to(OUT);
		known.drawn(true, true);
		known.go(10_000);
		expect.soft(known.times(), "asked for by the ink alone, and still at 25").toBe(3);
		const read = pane();
		read.go(1400);
		read.p.pinchRefScale = OUT;
		read.go(200);
		read.drawn(true);
		read.to(1);
		read.p.pinchRefScale = null;
		read.go(10_000);
		expect.soft(read.times(), "lines were read while it was put off: a pass comes").toBe(2);
		const both = pane();
		both.go(10_000);
		both.p.armLineAnchorPass("a", 300);
		both.drawn(true, true);
		both.to(1);
		both.go(10_000);
		expect.soft(both.times(), "lines were read, then the ink asks as well: a pass comes").toBe(3);
		clock.mockRestore();
	});

	it("a drawing over the end of the drawn rows: it waits whole, and has its lines whole with the next rows", () => {
		const rows = times(118, PLAIN), high = tops(rows.map((r) => r[1])), note = editor(rows, [30]);
		note.strokes.push(...[57, 58, 59, 60, 61].map((n) => stroke(`${n}`, high[n - 1]! + 6)));
		note.show(1, 10);
		note.zoom(OUT, 1, 40);
		note.show(5, 58);
		soon(note);
		expect.soft(linesOf(note)).toEqual({ 30: 30, 57: undefined, 58: undefined, 59: undefined, 60: undefined, 61: undefined });
		note.show(20, 101);
		soon(note);
		expect.soft(linesOf(note)).toEqual({ 30: 30, 57: 57, 58: 58, 59: 59, 60: 60, 61: 61 });
		expect.soft(note.off()).toEqual({ 30: 0, 57: 0, 58: 0, 59: 0, 60: 0, 61: 0 });
	});
});

describe("ink that waits for its line, under a table never seen at 100 percent, and the text above it changes", () => {
	const rows = [...times(30, PLAIN), ["| a | long | table |", 500, 593, false] as Row, ...times(30, PLAIN)], NEW: Row = ["a line put in", 15, 15.0387];
	const more = [...rows.slice(0, 4), NEW, ...rows.slice(4)], fewer = [...rows.slice(0, 4), ...rows.slice(5)];
	const waiting = (back: boolean) => {
		const note = editor(rows, [10, 40, 55]), points = JSON.stringify(note.strokes.map((s) => s.points));
		note.show(1, 20);
		note.zoom(OUT, 1, 61);
		if (back) note.zoom(1, 40, 61);
		note.quiet();
		expect(linesOf(note), "premise: it waits").toEqual({ 10: back ? 10 : undefined, 40: undefined, 55: undefined });
		return {
			note, line: (n: number) => note.at.doc.line(n), shown: (by = 0): [number, number] => (back ? [40 + by, 61 + by] : [1, 61 + by]),
			stands: (what: string) => {
				expect.soft(note.strokes.map((s) => round(note.anchors.shownOf(s).bbox.y - s.bbox.y)).slice(1), `${what}: where it was written`).toEqual([0, 0]);
				expect.soft(JSON.stringify(note.strokes.map((s) => s.points)), what).toBe(points);
				expect.soft(note.strokes.slice(1).map((s) => s.lineAnchor), `${what}: no line by a guess`).toEqual([undefined, undefined]);
			},
		};
	};

	it.each([["at 25 percent", false], ["back at 100, the table not read", true]] as [string, boolean][])("a line typed above, letter by letter, taken back and typed again, %s", (_, back) => {
		const { note, line, shown, stands } = waiting(back), typed = "a line";
		note.change({ from: line(5).from, insert: "\n" }, [...rows.slice(0, 4), ["", 15, 15.0387], ...rows.slice(4)], ...shown(1));
		for (let i = 0; i < typed.length; i++) note.change({ from: line(5).from + i, insert: typed[i]! }, more, ...shown(1));
		stands("typed");
		note.change({ from: line(5).from, to: line(6).from }, rows, ...shown());
		stands("taken back");
		note.change({ from: line(5).from, insert: `${typed}\n` }, more, ...shown(1));
		note.quiet();
		stands("typed again");
		note.through();
		expect.soft(linesOf(note), "the table read at 100: the lines it lies over now").toEqual({ 10: back ? 11 : 10, 40: 40, 55: 55 });
		expect.soft(note.strokes.slice(1).map((s) => round(note.anchors.shownOf(s).bbox.y - s.bbox.y)), "at 100").toEqual([0, 0]);
	});

	it("a line taken away above it, and new text for the lines down to the table from outside", () => {
		const gone = waiting(false);
		gone.note.change({ from: gone.line(5).from, to: gone.line(6).from }, fewer, 1, 60);
		gone.stands("taken away");
		const synced = waiting(false), now = [...rows.slice(0, 1), NEW, ...rows.slice(1)];
		synced.note.change({ from: synced.line(2).from, to: synced.line(30).to, insert: now.slice(1, 31).map(([words]) => words).join("\n") }, now, 1, 62);
		synced.stands("from outside");
	});

	it.each([["at 25 percent", OUT], ["at 100", 1]] as [string, number][])("a section above it folded and opened again, %s: no line while the table was never read at 100, the right one after", (_, k) => {
		for (const [what, from, to] of [["without the table", 5, 20], ["with the table in it", 25, 35]] as [string, number, number][]) {
			const { note, stands } = waiting(false);
			if (k === 1) {
				note.zoom(1, 1, 24);
				note.quiet();
			}
			note.at.fold = { from, to };
			note.show(1, 61);
			note.quiet();
			if (k === OUT || what !== "without the table") stands(`${what}, folded`);
			else expect.soft(linesOf(note), "folded, the table read: the lines it was written on").toEqual({ 10: 10, 40: 40, 55: 55 });
			note.at.fold = null;
			note.show(1, 61);
			note.quiet();
			if (k === OUT) stands(`${what}, opened`);
			note.through();
			expect.soft(linesOf(note), `${what}, at 100`).toEqual({ 10: 10, 40: 40, 55: 55 });
			expect.soft(note.off(), `${what}, at 100`).toEqual({ 10: 0, 40: 0, 55: 0 });
		}
	});

	it("two panes on the note, at 25 and at 100, a line typed in the one at 25: one line for both or none, and the ink where it was", () => {
		const { note, line, stands } = waiting(false), home = editor(rows, []);
		home.strokes.push(...note.strokes);
		home.show(1, 20);
		note.change({ from: line(5).from, insert: `${NEW[0]}\n` }, more, 1, 62);
		home.change({ from: home.at.doc.line(5).from, insert: `${NEW[0]}\n` }, more, 1, 21);
		stands("typed");
		home.show(1, 62);
		home.quiet();
		expect.soft(home.strokes.slice(1).map((s) => round(home.anchors.shownOf(s).bbox.y - s.bbox.y)), "at 100").toEqual([0, 0]);
	});
});

function at(note: ReturnType<typeof editor>, n: number, row: Row): void {
	note.at.rows = note.at.rows.map((r, i) => (i === n - 1 ? row : r));
}
