// The Recover ink screen's words, old to new, as his page and the words file set them: one cell over the whole table, byte for byte.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { codeOnly } from "../CodeOnly";
import { RELEASE_NOTES } from "../update/WhatsNew";
import { dayHeading, deletedAsk, FIND_INK_RULE_WORDS, FIND_INK_WORDS, hasInkLine, listNotice, newNoteDoes, restoreDoes, rowLine, rowName, showFileLabel, timeOf, type FoundRow, type ShowFileHost } from "./FindInk";
import { RECOVER_WORDS } from "./RecoverInk";
import { REPLACE_WORDS } from "./ReplaceInk";

const SRC = {
	...import.meta.glob("/src/commands/RegisterCommands.ts", { query: "?raw", eager: true, import: "default" }),
	...import.meta.glob("/src/recover/ReplaceInkHost.ts", { query: "?raw", eager: true, import: "default" }),
} as Record<string, string>;
const COMMANDS = codeOnly(SRC["/src/commands/RegisterCommands.ts"] ?? "");
const ASK_MODAL = codeOnly(SRC["/src/recover/ReplaceInkHost.ts"] ?? "");

const at = (y: number, m: number, d: number, h: number, min: number, s = 0): number => new Date(y, m, d, h, min, s).getTime();
const DELETED_AT = at(2026, 11, 1, 11, 16, 42);

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(new Date(2026, 11, 1, 15, 0));
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

const NOTE_ROW: FoundRow = {
	path: ".handwriting/trash/X-1764609402000-wipe.json",
	where: "trash",
	kind: "trash-wipe",
	pageId: "X",
	presentation: false,
	pdf: false,
	notes: ["Lecture notes.md"],
	pdfPaths: [],
	olderPdfVersion: false,
	pdfGone: false,
	readStamp: "ab",
	canPutBack: true,
	strokes: 3,
	textBoxes: 0,
	images: 0,
	readable: true,
	date: DELETED_AT,
};
const PDF_ROW: FoundRow = { ...NOTE_ROW, kind: "trash", pageId: "pdf-6a670000-0000-4000-8000-00000000b001", pdf: true, notes: [], pdfPaths: ["Papers/Kinetics.pdf"] };
const HOST: ShowFileHost = { isDesktopApp: true, getFullPath: (p) => p, reveal: () => {}, show: () => {}, copy: () => Promise.resolve() };

/** What the screen shows now, keyed by the words file's rows. */
function screen(): Record<string, string | null> {
	return {
		"command name": FIND_INK_WORDS.command,
		"command registered under the old id with that name": /addCommand\(\{\s*id:\s*"find-orphaned-ink"\s*,\s*name:\s*FIND_INK_WORDS\.command\s*,/.test(COMMANDS) ? FIND_INK_WORDS.command : null,
		"empty list": listNotice({ ready: true, rows: [], unchecked: false }),
		"put-back button": FIND_INK_WORDS.restore,
		"the question's yes button": /createEl\("button", \{ text: FIND_INK_WORDS\.restore\b/.test(ASK_MODAL) ? FIND_INK_WORDS.restore : null,
		"the question's no button": /createEl\("button", \{ text: tl\("Cancel"\) \}\)/.test(ASK_MODAL) ? "Cancel" : null,
		"new-note button": RECOVER_WORDS.newNote,
		"the question, note row": deletedAsk(DELETED_AT, "Lecture notes"),
		"the question, PDF row": deletedAsk(DELETED_AT, "Kinetics.pdf"),
		"row line for ink he deleted": rowLine(NOTE_ROW),
		"has-ink line, note": hasInkLine("Lecture notes"),
		"has-ink line, PDF": hasInkLine("Kinetics.pdf"),
		"new note's ending": RECOVER_WORDS.ending,
		"Show file, Windows": showFileLabel({ ...HOST, isMacOS: false }),
		"Show file, Mac": showFileLabel({ ...HOST, isMacOS: true }),
		"Show file, phone or tablet": showFileLabel({ ...HOST, isDesktopApp: false }),
		"What's New line 1": RELEASE_NOTES["1.5.3"]?.[0] ?? null,
		"line under the title": FIND_INK_WORDS.tagline,
		"Restore's PDF not found": REPLACE_WORDS.pdfGone,
		"Restore did not finish": REPLACE_WORDS.notFinished,
		"New note did not finish": RECOVER_WORDS.notFinished,
		"beside Restore, note": restoreDoes(NOTE_ROW, { hasInk: null, target: "Lecture notes", newNote: null }),
		"beside Restore, PDF not open": restoreDoes(PDF_ROW, { hasInk: null, target: null, newNote: null }),
		"beside Restore, no note": restoreDoes({ ...NOTE_ROW, notes: [] }, { hasInk: null, target: null, newNote: null }),
		"beside New note, named": newNoteDoes({ hasInk: null, target: null, newNote: "Lecture notes.recover" }),
		"beside New note, no old note": newNoteDoes({ hasInk: null, target: null, newNote: null }),
		"day heading, today": Object.values(dayHeading(at(2026, 11, 1, 11, 16))).join(" | "),
		"day heading, yesterday": Object.values(dayHeading(at(2026, 10, 30, 13, 34))).join(" | "),
		"day heading, older": Object.values(dayHeading(at(2026, 10, 24, 19, 27))).join(" | "),
		"day heading, another year": Object.values(dayHeading(at(2025, 11, 1, 9, 5))).join(" | "),
		"a row's time on the right": timeOf(at(2026, 11, 1, 11, 16, 42)),
		"PDF row name": rowName(PDF_ROW),
		"note row name": rowName(NOTE_ROW),
		"stays: Missing note": FIND_INK_RULE_WORDS.unknownNote,
		"stays: PDF moved or deleted": FIND_INK_RULE_WORDS.pdfGone,
		"stays: Unfinished save": FIND_INK_RULE_WORDS.unfinishedSave,
		"stays: note has-ink refusal": REPLACE_WORDS.noteHasInk,
		"stays: not opened line": RECOVER_WORDS.notOpened,
	};
}

const WANTED: Record<string, string | null> = {
	"command name": "Ink recovery window (recover lost ink)",
	"command registered under the old id with that name": "Ink recovery window (recover lost ink)",
	"empty list": "There is no ink to recover.",
	"put-back button": "Restore",
	"the question's yes button": "Restore",
	"the question's no button": "Cancel",
	"new-note button": "New note",
	"the question, note row": "You deleted this ink on Dec 1 at 11:16:42 AM. Restore it to Lecture notes?",
	"the question, PDF row": "You deleted this ink on Dec 1 at 11:16:42 AM. Restore it to Kinetics.pdf?",
	"row line for ink he deleted": "3 strokes · You deleted this ink at 11:16:42 AM",
	"has-ink line, note": "Lecture notes already has ink.",
	"has-ink line, PDF": "Kinetics.pdf already has ink.",
	"new note's ending": ".recover",
	"Show file, Windows": "Show file in explorer",
	"Show file, Mac": "Show file in Finder",
	"Show file, phone or tablet": "Copy file path",
	"What's New line 1": "ink restore ui added",
	"line under the title": "Orphaned ink: ink that is not on a note or PDF right now.",
	"Restore's PDF not found": "The PDF for this ink was not found. Open the PDF, then run Recover ink again.",
	"Restore did not finish": "Restore did not finish. Close and re-open the list to try again.",
	"New note did not finish": "New note did not finish. Close and re-open the list to try again.",
	"beside Restore, note": "Puts this ink back on Lecture notes.",
	"beside Restore, PDF not open": "Open the PDF first. Then this puts the ink back on it.",
	"beside Restore, no note": "Open a note first. Then this puts the ink on it.",
	"beside New note, named": "Opens this ink in a new note, Lecture notes.recover.",
	"beside New note, no old note": "Opens this ink in a new note.",
	"day heading, today": "Today | Tue, Dec 1",
	"day heading, yesterday": "Yesterday | Mon, Nov 30",
	"day heading, older": "Nov 24 | ",
	"day heading, another year": "Dec 1, 2025 | ",
	"a row's time on the right": "11:16 AM",
	"PDF row name": "Kinetics.pdf",
	"note row name": "Lecture notes",
	"stays: Missing note": "Missing note",
	"stays: PDF moved or deleted": "PDF moved or deleted",
	"stays: Unfinished save": "Unfinished save",
	"stays: note has-ink refusal": "This note already has ink. Handwriting can't overwrite your ink.",
	"stays: not opened line": "Your ink is in a new note, {name}.",
};

describe("the Recover ink screen's words", () => {
	it("every word on the screen is the words file's, byte for byte: one cell over the whole table", () => {
		expect(screen()).toEqual(WANTED);
	});

	it("with Obsidian's own moment there, times are its LT and LTS formats, not the plain fallback", () => {
		const asked: string[] = [];
		vi.stubGlobal("window", {
			moment: (ms: number) => ({
				format: (spec: string) => {
					asked.push(spec);
					return `<${spec} ${ms}>`;
				},
			}),
		});
		expect(timeOf(DELETED_AT)).toBe(`<LT ${DELETED_AT}>`);
		expect(rowLine(NOTE_ROW)).toBe(`3 strokes · You deleted this ink at <LTS ${DELETED_AT}>`);
		expect(deletedAsk(DELETED_AT, "Lecture notes")).toBe(`You deleted this ink on Dec 1 at <LTS ${DELETED_AT}>. Restore it to Lecture notes?`);
		expect(asked).toEqual(["LT", "LTS", "LTS"]);
	});
});
