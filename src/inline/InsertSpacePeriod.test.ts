import { describe, expect, it } from "vitest";
import { InsertSpaceRows, strokeIdsBelow, rowsOf as pdfRowsOf } from "./InsertSpace";
import { computeBBox, type InkPoint, type InkStroke } from "../ink/Stroke";

const pt = (x: number, y: number): InkPoint => ({ x, y, pressure: 0.5, t: 0 });
const stroke = (id: string, points: InkPoint[]): InkStroke => ({
	id,
	tool: "pen",
	color: "#000",
	width: 2,
	points,
	bbox: computeBBox(points, 2),
	createdAt: 0,
});
const letter = (id: string, x: number): InkStroke => stroke(id, [pt(x, 92), pt(x + 2, 100), pt(x + 6, 96)]);
const tap = (id: string, x: number, y: number): InkStroke => stroke(id, [pt(x, y), pt(x + 0.01, y)]);

describe("insert space keeps a tapped full stop with its word", () => {
	const word = [letter("e", 0), letter("n", 10), letter("d", 20)];
	const strokes = [...word, tap("dot", 30, 99)];

	it("puts the full stop in the same row as the word", () => {
		const rows = new InsertSpaceRows().get(strokes);
		const row = rows.find((r) => r.ids.includes("dot"))!;
		expect([...row.ids].sort()).toEqual(["d", "dot", "e", "n"]);
	});

	it("a divider through the lower half of the word moves neither the word nor its full stop", () => {
		const moved = strokeIdsBelow(strokes, 98, new InsertSpaceRows().get(strokes));
		expect(moved, "the full stop must not drop away from the word").toEqual([]);
	});

	it("control: the PDF grouping keeps the full stop with its word", () => {
		expect(strokeIdsBelow(strokes, 98, pdfRowsOf(strokes))).toEqual([]);
	});

	it("control: the word alone is not moved by the same divider", () => {
		expect(strokeIdsBelow(word, 98, new InsertSpaceRows().get(word))).toEqual([]);
	});

	it("control: a full stop far from any word still stands alone", () => {
		const far = [...word, tap("far", 400, 99)];
		const rows = new InsertSpaceRows().get(far);
		const withFar = rows.find((r) => r.ids.includes("far"))!;
		expect(withFar.ids, "a distant mark must not be pulled into the word's row").toEqual(["far"]);
	});
});

const drawing = (id: string, x: number): InkStroke => stroke(id, [pt(x, 50), pt(x + 3, 150), pt(x + 6, 100)]);
const rowOf = (rows: readonly { readonly ids: readonly string[] }[], id: string): string[] => [...rows.find((r) => r.ids.includes(id))!.ids].sort();

describe("insert space: a mark joins one neighbour only", () => {
	const word = [letter("e", 0), letter("n", 10), letter("d", 20)];

	it("a full stop between its word and a tall drawing joins the word, not the drawing", () => {
		const strokes = [...word, tap("dot", 30, 99), drawing("tall", 128)];
		const rows = new InsertSpaceRows().get(strokes);
		expect(rowOf(rows, "dot")).toEqual(["d", "dot", "e", "n"]);
		expect(rowOf(rows, "tall"), "the drawing must stay alone").toEqual(["tall"]);
	});

	it("a full stop between its word and a nearer tall drawing: the word keeps its full stop and the drawing stays alone", () => {
		const strokes = [...word, tap("dot", 30, 99), drawing("tall", 60)];
		const rows = new InsertSpaceRows().get(strokes);
		expect(rowOf(rows, "dot")).toEqual(["d", "dot", "e", "n"]);
		expect(rowOf(rows, "tall"), "the drawing must stay alone").toEqual(["tall"]);
	});

	it("a lone mark beside one tall stroke joins it", () => {
		const strokes = [stroke("I", [pt(0, 88), pt(0.5, 100)]), tap("dot", 4, 99.5)];
		const rows = new InsertSpaceRows().get(strokes);
		expect(rowOf(rows, "dot")).toEqual(["I", "dot"]);
		expect(strokeIdsBelow(strokes, 98, rows), "the full stop must not drop away from the I").toEqual([]);
	});

	it("named limit, pinned: a comma whose tail drops below its word stays its own row and moves alone", () => {
		const strokes = [...word, stroke("comma", [pt(32, 99), pt(31.8, 100.5)])];
		const rows = new InsertSpaceRows().get(strokes);
		expect(rowOf(rows, "comma")).toEqual(["comma"]);
		expect(strokeIdsBelow(strokes, 98, rows)).toEqual(["comma"]);
	});
});

describe("insert space: named limits of the mark rule, pinned", () => {
	it("named limit: a one-letter word with no ordinary neighbour, beside a tall drawing, joins it", () => {
		const strokes = [letter("a", 0), drawing("tall", 40)];
		const rows = new InsertSpaceRows().get(strokes);
		expect(rowOf(rows, "a")).toEqual(["a", "tall"]);
	});

	it("named limit: dots of an ellipsis that join each other are not marks and stay apart from the word, as today", () => {
		const dot = (id: string, x: number): InkStroke => stroke(id, [pt(x, 98.5), pt(x + 0.5, 99.5)]);
		const word = [letter("e", 0), letter("n", 10), letter("d", 20)];
		const strokes = [...word, dot("e1", 30), dot("e2", 33), dot("e3", 36)];
		const rows = new InsertSpaceRows().get(strokes);
		expect(rowOf(rows, "e1")).toEqual(["e1", "e2", "e3"]);
		expect(strokeIdsBelow(strokes, 98, rows)).toEqual(["e1", "e2", "e3"]);
	});
});
