import { describe, expect, it } from "vitest";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { emptyPage, parsePage, serializePage, type PageData } from "../model/PageData";
import { unionPages } from "./BoardStore";

const points = [
	{ x: 10.12345, y: -4.67891, pressure: 0.51234, t: 16.7 },
	{ x: 17.98765, y: 3.33333, pressure: 0.74999, t: 33.4 },
];
const raw: InkStroke = { id: "s1", points, tool: "pen", width: 2.00049, color: "#123456", createdAt: 100, bbox: computeBBox(points, 2) };
const page = (id: string, s: InkStroke): PageData => ({ ...emptyPage(id), surface: "canvas-board", boardPaths: ["Ideas.canvas"], strokes: [s] });
const fromFile = (id: string): InkStroke => parsePage(serializePage(page(id, raw)), id).data.strokes[0]!;

describe("D10: one stroke id, the same stroke once rounded by its file", () => {
	it("a pane's raw copy and the copy read from a file are one stroke, in either order", () => {
		expect(fromFile("z.board").points[0]!.x).not.toBe(raw.points[0]!.x);
		expect(unionPages([page("a.board", raw), page("z.board", fromFile("z.board"))]).strokes).toHaveLength(1);
		expect(unionPages([page("a.board", fromFile("a.board")), page("z.board", raw)]).strokes).toHaveLength(1);
	});

	it("on a match the copy this device holds is kept, raw, so no pane redraws its ink from a rounded copy", () => {
		const { strokes } = unionPages([page("a.board", fromFile("a.board")), page("z.board", fromFile("z.board"))], [raw]);
		expect(strokes).toHaveLength(1);
		expect(strokes[0]).toBe(raw);
		expect(strokes[0]!.points).toEqual(points);
	});
});
