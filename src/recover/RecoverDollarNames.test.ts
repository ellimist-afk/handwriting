// A note or PDF name with a dollar pair in it ($$, $&, $`, $') shows as typed in every Recover ink line that names it.
import { describe, expect, it } from "vitest";
import { deletedAsk, hasInkLine, newNoteDoes, restoreDoes, type FoundRow, type RowLook } from "./FindInk";
import { notOpenedLine } from "./RecoverInk";

const ROW: FoundRow = {
	path: ".handwriting/trash/X-5000.json",
	where: "trash",
	kind: "trash",
	pageId: "X",
	presentation: false,
	pdf: false,
	notes: ["Lecture notes.md"],
	pdfPaths: [],
	olderPdfVersion: false,
	pdfGone: false,
	readStamp: "ab",
	canPutBack: true,
	strokes: 2,
	textBoxes: 0,
	images: 0,
	readable: true,
	date: new Date(2026, 11, 1, 11, 12, 5).getTime(),
};

const look = (name: string): RowLook => ({ hasInk: name, target: name, newNote: name });

/** Each line that puts a name in, by the function that draws it. */
const LINES: [string, (name: string) => string | null][] = [
	["the question before Restore on deleted ink", (name) => deletedAsk(ROW.date, name)],
	["the has-ink line in place of Restore", (name) => hasInkLine(name)],
	["the line beside Restore", (name) => restoreDoes(ROW, look(name))],
	["the line beside New note", (name) => newNoteDoes(look(name))],
	["the line when the new note was made but not opened", (name) => notOpenedLine(name)],
];

const NAMES = ["Budget $$100", "Tom $& Jerry", "Price $`tag", "Quote $'s note"];

describe("Recover ink lines show a name with a dollar pair as typed", () => {
	it.each(LINES)("%s", (_where, line) => {
		const shown = NAMES.map((name) => ({ name, shown: line(name) }));
		expect(shown.filter(({ name, shown: text }) => !(text ?? "").includes(name))).toEqual([]);
	});
});
