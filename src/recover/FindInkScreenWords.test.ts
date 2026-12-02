// Every line the Recover ink list, Restore and New note show on screen, as Alan set them for 1.5.3, character for character.
import { describe, expect, it } from "vitest";
import { codeOnly } from "../CodeOnly";
import { requireFind, type FoundRow } from "../../test/recover/findHarness";
import { requireRecover } from "../../test/recover/recoverHarness";
import { requireReplace } from "../../test/recover/replaceHarness";

const HOST = codeOnly(
	(import.meta.glob("/src/recover/ReplaceInkHost.ts", { query: "?raw", eager: true, import: "default" })["/src/recover/ReplaceInkHost.ts"] as string | undefined) ?? ""
);

type Table = "list" | "replace" | "recover";

const LINES: [label: string, table: Table, key: string, text: string][] = [
	["row name", "list", "unknownNote", "Missing note"],
	["1", "list", "unknownPdf", "Missing PDF"],
	["2", "list", "unfinishedSave", "Unfinished save"],
	["3", "list", "pdfGone", "PDF moved or deleted"],
	["4", "list", "unchecked", "Some ink could not be read. Close and re-open the list to try again."],
	["7", "replace", "pdfGone", "The PDF for this ink was not found. Open the PDF, then run Recover ink again."],
	["8", "replace", "noteNotFound", "No note is open currently."],
	["9", "replace", "presentationOpen", "A presentation is open. Close the presentation and try again."],
	["10", "replace", "pdfOpening", "The PDF is still opening. Try again in a few seconds."],
	["11", "replace", "pdfBusy", "Ink is still being drawn. Try again in a few seconds."],
	["12", "replace", "notFinished", "Restore did not finish. Close and re-open the list to try again."],
	["13", "replace", "slidesNoNote", "The note for this presentation's ink was not found."],
	["15", "replace", "noteHasInk", "This note already has ink. Handwriting can't overwrite your ink."],
	["16", "replace", "pdfHasInk", "This PDF already has ink. Handwriting can't overwrite your ink."],
	["17", "recover", "newNote", "New note"],
	["18", "recover", "ending", ".recover"],
	["19", "recover", "untitled", "Untitled"],
	["21", "recover", "notOpened", "Your ink is in a new note, {name}."],
	["22", "recover", "notFinished", "New note did not finish. Close and re-open the list to try again."],
];

async function word(table: Table, key: string): Promise<string | undefined> {
	if (table === "list") return ((await requireFind()).FIND_INK_RULE_WORDS as Readonly<Record<string, string>>)[key];
	if (table === "replace") return ((await requireReplace()).REPLACE_WORDS as Readonly<Record<string, string>>)[key];
	return ((await requireRecover()).RECOVER_WORDS as Readonly<Record<string, string>>)[key];
}

function row(over: Partial<FoundRow> = {}): FoundRow {
	return {
		path: ".handwriting/trash/X-5000.json",
		where: "trash",
		kind: "trash",
		pageId: "X",
		presentation: false,
		pdf: false,
		notes: [],
		pdfPaths: [],
		olderPdfVersion: false,
		pdfGone: false,
		readStamp: null,
		canPutBack: true,
		strokes: 0,
		textBoxes: 0,
		images: 0,
		readable: true,
		date: new Date(2026, 10, 26, 12).getTime(),
		...over,
	};
}

describe("the 1.5.3 screen words, character for character", () => {
	it.each(LINES)("line %s (%s %s) reads as he set it", async (_label, table, key, text) => {
		expect(await word(table, key)).toBe(text);
	});

	it("line 5: the picture count reads 1 picture and 2 pictures", async () => {
		const mod = await requireFind();
		expect(mod.rowLine(row({ images: 1 }))).toBe("1 picture");
		expect(mod.rowLine(row({ images: 2 }))).toBe("2 pictures");
	});

	it("the list shows Missing note, Missing note slides and Missing PDF where the old note or PDF is gone", async () => {
		const mod = await requireFind();
		expect(mod.rowName(row({ images: 1 }))).toBe("Missing note");
		expect(mod.rowName(row({ images: 1, presentation: true }))).toBe("Missing note slides");
		expect(mod.rowName(row({ images: 1, pdf: true }))).toBe("Missing PDF");
	});

	it("line 6 is gone: Restore asks no question before a fill", async () => {
		const mod = await requireReplace();
		expect(Object.keys(mod.REPLACE_WORDS)).not.toContain("pdfAsk");
	});

	it("line 14: the question's second button reads Cancel", () => {
		expect(HOST.length, "precondition: the host source was read").toBeGreaterThan(0);
		expect(HOST).toContain('row.createEl("button", { text: tl("Cancel") })');
	});
});
