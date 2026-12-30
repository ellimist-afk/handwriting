import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Text } from "@codemirror/state";

(globalThis as { window?: unknown }).window = globalThis;

import "./InkOverlay";
import { LineAnchors, type LineLayout } from "./LineAnchor";
import { computeBBox, type InkStroke } from "../ink/Stroke";

const PATH = "note.md", OUT = 0.25, ROWS = 60, INK = 40;
let clock = 1000;
beforeEach(() => {
	clock = 1000;
	vi.spyOn(performance, "now").mockImplementation(() => clock);
	vi.spyOn(console, "error").mockImplementation((...said) => { throw said.find((e) => e instanceof Error) ?? new Error(said.join(" ")); });
});
afterEach(() => { vi.restoreAllMocks(); });

interface Row { words: string; high(out: boolean, caret: boolean): number }
const text = (rows: number, out: boolean): number => rows * (out ? 15.0387 : 15);
const PLAIN: Row = { words: "some words", high: (out) => text(1, out) };
const LINK: Row = { words: "words and a [name](https://an.address/of/many/letters) in it", high: (out, caret) => text(caret ? 2 : 1, out) };
const TASK: Row = { words: "- [ ] a task and a [name](https://an.address/of/many/letters)", high: (out, caret) => text(caret ? 2 : 1, out) };
const BOLD: Row = { words: "many **words and more words** that just fill a row", high: (out, caret) => text(caret ? 2 : 1, out) };
const LONG: Row = { words: "many words ".repeat(12), high: (out) => text(out ? 1 : 2, out) };
const HEADING: Row = { words: "## A heading", high: (out) => (out ? 25.12 : 21.34) };
const HIGHER: [string, Row][] = [["a long link", LINK], ["a task with a long link", TASK], ["bold words", BOLD]];

const stroke = (y: number, id = "old"): InkStroke => {
	const points = [0, 1, 2, 3].map((i) => ({ x: 40 + i * 4, y: y + (i % 2) * 2, pressure: 0.5, t: i }));
	return { id, tool: "pen", color: "#111", width: 1, points, bbox: computeBBox(points, 2), createdAt: 1 };
};
const sum = (heights: number[], line: number): number => heights.slice(0, line - 1).reduce((a, h) => a + h, 0);

function opened(row: Row, inks?: InkStroke[]) {
	const rows = Array.from({ length: ROWS }, (_, i) => (i ? PLAIN : row)), doc = Text.of(rows.map(({ words }) => words)), map = rows.map(() => 15), at = { k: 1, caret: 1 };
	const painted = (line: number): number => rows[line - 1]!.high(at.k !== 1, at.caret === line);
	const own = rows.map((r) => r.high(false, false)), strokes = inks ?? [stroke(sum(own, INK) + 6)];
	const anchors = new LineAnchors((): LineLayout => ({
		lines: ROWS, lineText: (line: number) => doc.line(line).text, lineTop: (line: number) => sum(map, line) * at.k, pxPerWorld: at.k, row: text(1, at.k !== 1) * at.k, text: () => true, hidden: () => false, full: 1,
		selected: (a: number, b: number) => at.caret >= a && at.caret <= b,
	}) as LineLayout, () => false, () => true);
	anchors.setSignature({ width: 700, fontPx: 10, charWidth: 5 });
	anchors.measuredFor(PATH);
	let drawn = [1, 1], landed = 0;
	const note = {
		strokes,
		show(from: number, to: number) {
			clock += 16;
			drawn = [from, to];
			anchors.drawn(from, to);
			for (let line = from; line <= to; line++) map[line - 1] = painted(line);
			anchors.closeWindow(PATH, strokes);
			anchors.drawn(from, to, true, true);
			anchors.layoutChanged(PATH, strokes, "measure");
		},
		zoom(k: number, from: number, to: number) {
			at.k = k;
			landed = clock;
			note.show(from, to);
		},
		tap(line: number) {
			at.caret = line;
			note.show(drawn[0]!, drawn[1]!);
		},
		caret(line: number) { at.caret = line; },
		pass() {
			clock += 400;
			if (at.k === 1 && anchors.guessed) {
				if (anchors.justHome && !anchors.settled && clock - landed >= 800) anchors.settle();
				for (let line = drawn[0]!; line <= drawn[1]!; line++) if (Math.abs(map[line - 1]! - painted(line)) < 0.05) anchors.stand(line, line, true, anchors.justHome ? (anchors.settled ? "rest" : "words") : "");
			}
			anchors.anchorMeasured(PATH, strokes, at.k === 1);
		},
		rest() {
			for (let i = 0; i < 15; i++) note.pass();
		},
		through() {
			if (at.k !== 1) note.zoom(1, 1, 20);
			note.rest();
			for (let line = 1; line <= ROWS; line += 20) note.show(line, Math.min(line + 24, ROWS));
			note.rest();
		},
		line: () => (strokes[0]!.lineAnchor ? [strokes[0]!.lineAnchor.line, Math.round(strokes[0]!.lineAnchor.top)] : null),
		own: [INK, Math.round(sum(own, INK))],
		seen: (inks: { s: InkStroke; line: number; into: number }[]) => inks.map(({ s, line, into }) => [s.lineAnchor?.line ?? null, Math.round((anchors.shownOf(s).bbox.y - s.bbox.y + s.points[0]!.y - sum(map, line) - into) * 10) / 10 + 0]),
	};
	return note;
}
type Note = ReturnType<typeof opened>;

function stillOut(note: Note): void {
	note.show(1, 20);
	note.rest();
	note.zoom(OUT, 1, 25);
	note.rest();
	expect(note.line(), "premise: the ink's row was not drawn yet").toBeNull();
	note.tap(10);
	note.show(1, ROWS);
	note.rest();
}
function backHome(note: Note): void {
	note.show(1, 20);
	note.rest();
	note.zoom(OUT, 1, 20);
	note.rest();
	note.tap(10);
	note.rest();
	note.zoom(1, 10, 29);
	note.rest();
	expect(note.line(), "premise: the ink's row was not drawn yet").toBeNull();
	note.show(20, 44);
	note.show(31, 55);
	note.rest();
}
function scrolledOut(note: Note): void {
	note.show(1, 20);
	note.rest();
	note.show(15, 34);
	note.caret(20);
	note.show(15, 34);
	note.rest();
	expect(note.line(), "premise: the ink's row was not drawn yet").toBeNull();
	note.zoom(OUT, 1, ROWS);
	note.rest();
}
function asItLands(note: Note): void {
	note.show(1, 20);
	note.rest();
	note.caret(10);
	note.zoom(OUT, 1, 25);
	note.rest();
	expect(note.line(), "premise: the ink's row was not drawn yet").toBeNull();
	note.show(1, ROWS);
	note.rest();
}
const WAYS: [string, (note: Note) => void][] = [
	["zoomed out, and still so", stillOut],
	["zoomed out, then back at 100 percent further down, and scrolled to the ink", backHome],
	["at 100 percent with that row out of the pane, then zoomed out", scrolledOut],
	["just as the note lands zoomed out", asItLands],
];

describe("the caret leaves the first row, where it was as the note opened", () => {
	it.each(WAYS.flatMap(([way, go]) => HIGHER.map(([what, row]) => [what, way, row, go] as const)))("%s in it, one row higher with the caret; %s: old ink below has its own line or none, and its own once the whole note was read at 100", (_what, _way, row, go) => {
		const note = opened(row);
		go(note);
		expect.soft([null, note.own], "its own line or none").toContainEqual(note.line());
		note.through();
		expect.soft(note.line(), "the whole note read at 100").toEqual(note.own);
	});

	it.each(WAYS.flatMap(([way, go]) => [["plain words, two rows at 100 and one zoomed out", LONG], ["a heading", HEADING]].map(([what, row]) => [what as string, way, row as Row, go] as const)))("%s, as high without the caret; %s: old ink below has its own line at once", (_what, _way, row, go) => {
		const note = opened(row);
		go(note);
		expect.soft(note.line(), "at once").toEqual(note.own);
		note.through();
		expect.soft(note.line(), "the whole note read at 100").toEqual(note.own);
	});
});

const LINES = [3, 12, 24, 40, 55];
function written(row: Row, caret: number, tied: boolean) {
	const tops = Array.from({ length: ROWS }, (_, i) => (i ? PLAIN : row).high(false, caret === i + 1)), inks = LINES.map((line) => ({ s: stroke(sum(tops, line) + 6, `${line}`), line, into: 6 }));
	if (tied) {
		const then = opened(row, inks.map(({ s }) => s));
		then.caret(caret);
		then.show(1, ROWS);
		then.rest();
		expect(inks.map(({ s }) => s.lineAnchor?.line), "premise: the lines it got then").toEqual(LINES);
	}
	return inks;
}
const STAYS: [string, (note: Note, look: () => void) => void][] = [
	["the note never zoomed", (note, look) => {
		note.show(1, 25);
		note.rest();
		look();
		note.show(20, 44);
		note.show(36, ROWS);
		note.rest();
		look();
	}],
	["the note zoomed out and back", (note, look) => {
		note.show(1, 20);
		note.rest();
		note.zoom(OUT, 1, ROWS);
		note.rest();
		look();
		note.zoom(1, 1, 25);
		note.rest();
		look();
		note.show(20, 44);
		note.show(36, ROWS);
		note.rest();
		look();
	}],
];

describe("the caret stays in the first row, where it was as the note opened", () => {
	it.each(STAYS.flatMap(([way, go]) => HIGHER.flatMap(([what, row]) => [true, false].map((tied) => [what, way, tied ? "with its line" : "without a line", row, go, tied] as const))))("%s in it, one row higher with the caret, %s: ink written as the text stands now, come in %s, has no other line than its own, and in the end each has it and stands on its words", (_what, _way, _came, row, go, tied) => {
		const inks = written(row, 1, tied), note = opened(row, inks.map(({ s }) => s)), looks: (number | null)[][][] = [], own = LINES.map((line) => [line, 0]);
		go(note, () => looks.push(note.seen(inks)));
		for (const look of looks) expect.soft(look.map(([line], i) => (line === null && !tied ? LINES[i] : line)), "its line, or none yet where it came without").toEqual(LINES);
		expect.soft(looks.at(-1), "six seconds after its rows were drawn").toEqual(own);
		if (tied) expect.soft(looks, "come in with its line: on its words at every look").toEqual(looks.map(() => own));
	});
});
