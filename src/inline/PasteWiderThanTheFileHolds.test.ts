import { expect, it } from "vitest";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { emptyPage, parsePage, serializePage } from "../model/PageData";
import { copyInk, pasteInk } from "./InkClipboard";

function pastedAndReopened(width: number): number {
	const points = [100, 150, 200].map((x, i) => ({ x, y: 50, pressure: 0.5, t: i * 8 }));
	const stroke: InkStroke = { id: "thick", tool: "highlighter", color: "#ffee00", width, createdAt: 0, points, bbox: computeBBox(points, width * 2) };
	expect(copyInk([stroke], "small-text.md", 16), "premise: one stroke was copied").toBe(1);
	const page = { ...emptyPage("large-text"), surface: "inline" as const, fontRefPx: 32, strokes: pasteInk("large-text.md", 32) };
	const read = parsePage(serializePage(page), "large-text").data.strokes;
	expect(read, "premise: the pasted stroke is in the file").toHaveLength(1);
	expect(read[0]!.points[0]!.x, "premise: the paste is scaled with the text").toBe(200);
	return read[0]!.width;
}

it("a stroke 600 thick, pasted at twice the text size, is still a thick stroke after the note is opened again", () => {
	expect(pastedAndReopened(600), "no thinner than it was before the paste").toBeGreaterThanOrEqual(600);
});

it("control: a stroke 400 thick comes back 800 thick", () => {
	expect(pastedAndReopened(400)).toBe(800);
});

const reopened = (strokes: InkStroke[], fontPx: number): InkStroke[] =>
	parsePage(serializePage({ ...emptyPage("page"), surface: "inline" as const, fontRefPx: fontPx, strokes }), "page").data.strokes;

it("a stroke 600 thick, pasted at twice the text size and back: 1000 and then 500, and opening the notes again changes neither", () => {
	const points = [100, 150, 200].map((x, i) => ({ x, y: 50, pressure: 0.5, t: i * 8 }));
	const stroke: InkStroke = { id: "thick", tool: "highlighter", color: "#ffee00", width: 600, createdAt: 0, points, bbox: computeBBox(points, 1200) };
	const paste = (strokes: InkStroke[], from: number, to: number): InkStroke[] => {
		copyInk(strokes, `${from}-px.md`, from);
		return pasteInk(`${to}-px.md`, to);
	};
	const width = (strokes: InkStroke[]): number => strokes[0]!.width;
	const large = paste([stroke], 16, 32), largeOpened = reopened(large, 32);
	const back = paste(large, 32, 16), backFromOpened = paste(largeOpened, 32, 16);
	expect({
		large: width(large), largeOpened: width(largeOpened),
		back: width(back), backOpened: width(reopened(back, 16)),
		backFromOpened: width(backFromOpened),
	}).toEqual({ large: 1000, largeOpened: 1000, back: 500, backOpened: 500, backFromOpened: 500 });
});

it.each(["highlighter", "pen"] as const)("a %s stroke 600 thick, pasted at twice the text size, has the same box once the note is opened again", (tool) => {
	const points = [100, 150, 200].map((x, i) => ({ x, y: 50, pressure: 0.5, t: i * 8 }));
	copyInk([{ id: "thick", tool, color: "#ffee00", width: 600, createdAt: 0, points, bbox: computeBBox(points, 1200) }], "small.md", 16);
	const first = pasteInk("large.md", 32), second = pasteInk("large.md", 32);
	expect(first[0]!.bbox, "premise: the second paste stands beside the first").not.toEqual(second[0]!.bbox);
	expect(reopened([...first, ...second], 32).map((s) => s.bbox)).toEqual([first[0]!.bbox, second[0]!.bbox]);
});
