// Replace's own words, verbatim: a written word changes only by a recorded decision.
import { describe, expect, it } from "vitest";
import { requireReplace, type ReplaceWordKey } from "../../test/recover/replaceHarness";

const WRITTEN: [key: ReplaceWordKey, text: string][] = [
	["slidesNoNote", "The note for this presentation's ink was not found."],
	["noteHasInk", "This note already has ink. Handwriting can't overwrite your ink."],
	["pdfHasInk", "This PDF already has ink. Handwriting can't overwrite your ink."],
	["pdfGone", "The PDF for this ink was not found. Open the PDF, then run Recover ink again."],
	["noteNotFound", "No note is open currently."],
	["presentationOpen", "A presentation is open. Close the presentation and try again."],
	["pdfOpening", "The PDF is still opening. Try again in a few seconds."],
	["pdfBusy", "Ink is still being drawn. Try again in a few seconds."],
	["notFinished", "Restore did not finish. Close and re-open the list to try again."],
];

describe("Replace ships the words written to his rules, verbatim", () => {
	it.each(WRITTEN)("%s is the written word, verbatim", async (key, text) => {
		const mod = await requireReplace();
		expect(mod.REPLACE_WORDS[key]).toBe(text);
	});

	it("the table covers every key, so a word cannot be added unpinned", async () => {
		const mod = await requireReplace();
		expect(Object.keys(mod.REPLACE_WORDS).sort()).toEqual(WRITTEN.map(([k]) => k).sort());
	});
});
