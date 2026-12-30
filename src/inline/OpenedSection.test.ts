import { ChangeSet, Text } from "@codemirror/state";
import { expect, it } from "vitest";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { LineAnchors, type LineLayout, type LineSignature } from "./LineAnchor";

const PATH = "note.md", LINES = 60, ROW = 15, HEAD = 40, WIDE = { fontPx: 10, width: 800, charWidth: 5 } as LineSignature;
type Run = [from: number, to: number];
function note(shut: Run[], table: Run | null = null, none: number[] = []) {
	const is = { shut, none }, own = (n: number): number => (is.none.includes(n) ? 0 : n === 20 || n === 25 ? HEAD : ROW);
	const block = (n: number): { from: number; to: number; high: number } => {
		const run = is.shut.filter(([a, b]) => n >= a && n <= b).sort((a, b) => a[0] - b[0])[0];
		if (run) return { from: run[0], to: run[1], high: own(run[0]) };
		return table && n >= table[0] && n <= table[1] ? { from: table[0], to: table[1], high: 90 } : { from: n, to: n, high: own(n) };
	};
	const lineTop = (n: number): number => { let top = 0; for (let k = 1; k <= LINES; k = block(k).to + 1) { if (n <= block(k).to) return top; top += block(k).high; } return top; };
	const words = (n: number): string => (n === 20 || n === 25 ? "## Part" : `Row ${n} of the note.`), inTable = (n: number): boolean => !!table && n >= table[0] && n <= table[1];
	const layout: LineLayout = { lines: LINES, lineText: words, lineTop, pxPerWorld: 1, bodyFrom: 1, row: ROW, hidden: (n) => n > block(n).from && !inTable(n), text: (n) => !inTable(n) };
	const anchors = new LineAnchors(() => layout, () => false, () => true), inside = anchors as unknown as { atFull: Float64Array };
	anchors.setSignature(WIDE);
	anchors.measuredFor(PATH);
	const draws = (from: number, to: number): number => { anchors.drawn(from, to); anchors.drawn(from, to, true, true); return anchors.measuredThrough; };
	return { is, anchors, draws, words, atFull: (n: number): number => inside.atFull[n]! };
}

it("closed as it was gone past, the rows count to the note's end; opened far above the pane, down to the heading alone, and once they are drawn to the end again", () => {
	const { is, anchors, draws } = note([[20, 29]]);
	expect(draws(1, LINES), "closed").toBe(LINES);
	expect([20, 21, 28, 29].map((n) => anchors.heightOn(n)), "closed").toEqual([0, 0, 0, HEAD]);
	is.shut = [];
	expect(draws(45, LINES), "open, the hand far under it").toBe(19);
	expect(draws(1, 12), "open, the hand far above it").toBe(19);
	expect(draws(18, 40), "gone past").toBe(LINES);
	expect([20, 21, 28, 29].map((n) => anchors.heightOn(n))).toEqual([HEAD, ROW, ROW, ROW]);
});

it.each([[24, "some of them"], [28, "all but the last one, which held the height of all"]])("opened, and drawn down to row %i, %s: the count ends there", (to) => {
	const { is, draws } = note([[20, 29]]);
	draws(1, LINES);
	is.shut = [];
	expect(draws(5, to)).toBe(to);
	expect(draws(5, 32)).toBe(LINES);
});

it("a section of forty rows: opened, the rows under the drawn ones do not count", () => {
	const { is, draws } = note([[10, 50]]);
	draws(1, LINES);
	is.shut = [];
	expect(draws(1, 35)).toBe(35);
	expect(draws(30, LINES)).toBe(LINES);
});

it("a section in it that is closed still and ends on the same row: none of its rows counts either, nor the last, until they are drawn", () => {
	const { is, anchors, draws } = note([[20, 40], [25, 40]]);
	draws(1, LINES);
	is.shut = [[25, 40]];
	expect(draws(1, 12), "the outer one open").toBe(19);
	expect(draws(5, 24)).toBe(24);
	expect(draws(5, 40)).toBe(LINES);
	expect([25, 39, 40].map((n) => anchors.heightOn(n))).toEqual([0, 0, HEAD]);
});

it("closed in a bigger one that is closed over it: no opening, the rows count on", () => {
	const { is, draws } = note([[25, 40]]);
	draws(1, LINES);
	is.shut = [[20, 44], [25, 40]];
	expect(draws(1, 12)).toBe(LINES);
});

it("a letter typed at the end of the closed heading, its section seen open before: the rows stay as they stand, and are at 100 percent what they were open", () => {
	const { is, anchors, draws, words, atFull } = note([]);
	draws(1, LINES);
	is.shut = [[20, 29]];
	draws(1, LINES);
	const before = Text.of(Array.from({ length: LINES }, (_, i) => words(i + 1))), changes = ChangeSet.of({ from: before.line(20).to, insert: "x" }, before.length);
	anchors.docChanged(PATH, [], before, changes, changes.apply(before));
	expect(draws(1, LINES)).toBe(LINES);
	expect([21, 28, 29].map((n) => [anchors.heightOn(n), atFull(n)])).toEqual([[0, ROW], [0, ROW], [HEAD, ROW]]);
});

it("opened: a row seen open before keeps its height at 100 percent, the last one and one never seen open have none", () => {
	const { is, draws, atFull } = note([]);
	draws(1, 24);
	is.shut = [[20, 29]];
	draws(1, LINES);
	is.shut = [];
	draws(1, 12);
	expect([20, 21, 24, 25, 28, 29].map(atFull)).toEqual([HEAD, ROW, ROW, NaN, NaN, NaN]);
});

it("closed again before they were drawn: they count again once the heading is drawn", () => {
	const { is, draws } = note([[20, 29]]);
	draws(1, LINES);
	is.shut = [];
	expect(draws(1, 12)).toBe(19);
	is.shut = [[20, 29]];
	expect(draws(1, 12)).toBe(19);
	expect(draws(15, 40)).toBe(LINES);
});

it("a table above, and rows with no height that no section hides, which the editor guesses higher later: all count on", () => {
	const { is, draws } = note([[20, 29]], [5, 8], [12, 13]);
	expect(draws(1, LINES)).toBe(LINES);
	is.none = [];
	expect(draws(40, LINES)).toBe(LINES);
	is.shut = [];
	expect(draws(40, LINES)).toBe(19);
});

it("opened with no row drawn since: the pass over old ink alone gives the ink under it no line, and its own one once the rows are drawn", () => {
	const { is, anchors, draws } = note([[20, 29]]);
	const y = 37 * ROW + 2 * HEAD + ROW / 2, points = [0, 1, 2, 3].map((i) => ({ x: 40 + i * 4, y, pressure: 0.5, t: i })), old: InkStroke = { id: "old", tool: "pen", color: "#111", width: 1, points, bbox: computeBBox(points, 1), createdAt: 1 };
	const passes = (): number | undefined => { anchors.anchorMeasured(PATH, [old], true); if (anchors.waitsForRest) anchors.anchorMeasured(PATH, [old], true); return old.lineAnchor?.line; };
	draws(1, LINES); draws(45, LINES);
	is.shut = [];
	expect(passes(), "open, nothing drawn").toBeUndefined();
	expect(anchors.measuredThrough).toBe(19);
	draws(5, 45);
	expect(passes(), "drawn").toBe(40);
});
