// The Recover ink list's words, verbatim: a red on a word Alan typed goes back to him; a written word changes only by a recorded decision.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { codeOnly } from "../CodeOnly";
import { requireFind, timeText, type FindInkRuleKey, type FindInkTypedKey, type FoundRow } from "../../test/recover/findHarness";

const ALL_TS = import.meta.glob("/src/**/*.ts", {
	query: "?raw",
	eager: true,
	import: "default",
});

const COMMANDS = codeOnly(ALL_TS["/src/commands/RegisterCommands.ts"] ?? "");

const TYPED: [key: FindInkTypedKey, text: string][] = [
	["command", "Ink recovery window (recover lost ink)"],
	["title", "Recover ink"],
	["tagline", "Orphaned ink: ink that is not on a note or PDF right now."],
	["empty", "There is no ink to recover."],
	["restore", "Restore"],
	["showFile", "Show file in explorer"],
	["deletedAsk", "You deleted this ink on {date} at {time}. Restore it to {name}?"],
	["deletedLine", "You deleted this ink at {time}"],
	["hasInk", "{name} already has ink."],
	["changed", "Ink has changed since you opened the list. Close and re-open the list to update."],
];

const WRITTEN: [key: FindInkRuleKey, text: string][] = [
	["unknownNote", "Missing note"],
	["unknownPdf", "Missing PDF"],
	["unreadable", "can't be read"],
	["olderPdf", "older version of this PDF"],
	["twoNotes", "two notes share this ink"],
	["unfinishedSave", "Unfinished save"],
	["slides", "slides"],
	["loading", "Obsidian is still loading your notes. Try again in a moment."],
	["moving", "This ink is still being moved. Try again in a moment."],
	["pdfGone", "PDF moved or deleted"],
	["unchecked", "Some ink could not be read. Close and re-open the list to try again."],
	["showFileMac", "Show file in Finder"],
	["copyPath", "Copy file path"],
	["restoreDoes", "Puts this ink back on {name}."],
	["restorePdfFirst", "Open the PDF first. Then this puts the ink back on it."],
	["restoreNoteFirst", "Open a note first. Then this puts the ink on it."],
	["newNoteDoes", "Opens this ink in a new note, {name}."],
	["newNoteDoesUnnamed", "Opens this ink in a new note."],
	["today", "Today"],
	["yesterday", "Yesterday"],
];

// Local noon, so the day is Nov 26 in any time zone the run uses; the clock is held the next day so "this year" is 2026.
const NOV_26 = new Date(2026, 10, 26, 12).getTime();
const TODAY = new Date(2026, 10, 27, 12);
const COUNTS = "3 strokes, 1 text box";

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(TODAY);
});
afterEach(() => {
	vi.useRealTimers();
});

function row(over: Partial<FoundRow> = {}): FoundRow {
	return {
		path: ".handwriting/trash/X-5000.json",
		where: "trash",
		kind: "trash",
		pageId: "X",
		presentation: false,
		pdf: false,
		notes: ["Meeting.md"],
		pdfPaths: [],
		olderPdfVersion: false,
		pdfGone: false,
		readStamp: null,
		canPutBack: true,
		strokes: 3,
		textBoxes: 1,
		images: 0,
		readable: true,
		date: NOV_26,
		...over,
	};
}

function idThenName(name: string): RegExp {
	return new RegExp(`addCommand\\(\\{\\s*id:\\s*"find-orphaned-ink"\\s*,\\s*name:\\s*(?:${name})\\s*,`);
}

describe("the list ships the words Alan typed, verbatim", () => {
	it.each(TYPED)("%s is his, verbatim", async (key, text) => {
		const mod = await requireFind();
		expect(mod.FIND_INK_WORDS[key]).toBe(text);
	});

	it("the table covers every key, so a word cannot be added unpinned", async () => {
		const mod = await requireFind();
		expect(Object.keys(mod.FIND_INK_WORDS).sort()).toEqual(TYPED.map(([k]) => k).sort());
	});
});

describe("the list ships the words written to his rules, verbatim", () => {
	it.each(WRITTEN)("%s is the written word, verbatim", async (key, text) => {
		const mod = await requireFind();
		expect(mod.FIND_INK_RULE_WORDS[key]).toBe(text);
	});

	it("the table covers every key, so a word cannot be added unpinned", async () => {
		const mod = await requireFind();
		expect(Object.keys(mod.FIND_INK_RULE_WORDS).sort()).toEqual(WRITTEN.map(([k]) => k).sort());
	});
});

describe("the command palette", () => {
	it("the matcher reads the command file: the fork command's block matches it", () => {
		expect(COMMANDS).toMatch(/addCommand\(\{\s*id:\s*"[^"]+"\s*,\s*name:\s*FORK_COPY_PLACEHOLDER\.commandName\s*,/);
	});

	it("registers his command name under the old id, so a hotkey bound to it keeps working", () => {
		expect(COMMANDS).toMatch(idThenName(`FIND_INK_WORDS\\.command|"Ink recovery window \\(recover lost ink\\)"`));
	});
});

describe("a row's name and the line under it", () => {
	it("a note's row is its note's name; under it the counts, and no day (the heading has it)", async () => {
		const mod = await requireFind();
		expect(mod.rowName(row())).toBe("Meeting");
		expect(mod.rowLine(row())).toBe(COUNTS);
	});

	it("ink with no note is named Missing note", async () => {
		const mod = await requireFind();
		expect(mod.rowName(row({ where: "none-found", kind: "live", notes: [] }))).toBe("Missing note");
	});

	it("a PDF row is named for the PDF its file claims, with its ending; a note's name has no .md", async () => {
		const mod = await requireFind();
		expect(mod.rowName(row({ pdf: true, notes: [], pdfPaths: ["Papers/Report.pdf"] }))).toBe("Report.pdf");
		expect(mod.rowName(row({ notes: ["Class/v1.2 notes.md"] })), "the note control").toBe("v1.2 notes");
	});

	it("a PDF row whose file claims no PDF is named Missing PDF", async () => {
		const mod = await requireFind();
		expect(mod.rowName(row({ pdf: true, notes: [], pdfPaths: [] }))).toBe("Missing PDF");
	});

	it("presentation ink says slides after the name; the same row not marked as slides does not", async () => {
		const mod = await requireFind();
		expect(mod.rowName(row({ presentation: true, notes: ["Deck.md"] }))).toBe("Deck slides");
		expect(mod.rowName(row({ notes: ["Deck.md"] })), "the control").toBe("Deck");
	});

	it("a count of zero is left out, one is singular, and the words are stroke, text box, picture", async () => {
		const mod = await requireFind();
		expect(mod.rowLine(row({ strokes: 1, textBoxes: 2, images: 1 }))).toBe("1 stroke, 2 text boxes, 1 picture");
		expect(mod.rowLine(row({ strokes: 0, textBoxes: 1, images: 0 })), "no strokes").toBe("1 text box");
	});

	it("a row that cannot be read shows no counts: only its reason", async () => {
		const mod = await requireFind();
		expect(mod.rowLine(row({ readable: false, strokes: null, textBoxes: 0, images: 0, canPutBack: false }))).toBe("can't be read");
	});

	it("ink he deleted: the counts, then his line with the time to the second it was deleted", async () => {
		const mod = await requireFind();
		const at = new Date(2026, 10, 26, 11, 16, 42).getTime();
		expect(mod.rowLine(row({ kind: "trash-wipe", strokes: 3, textBoxes: 0, date: at }))).toBe("3 strokes · You deleted this ink at 11:16:42 AM");
		expect(mod.rowLine(row({ kind: "trash", strokes: 3, textBoxes: 0, date: at })), "a plain trash copy: no such line").toBe("3 strokes");
		expect(timeText(at, true), "the hand-made time agrees").toBe("11:16:42 AM");
	});

	it("a row two notes share names both notes, and says so under it", async () => {
		const mod = await requireFind();
		expect(mod.rowName(row({ notes: ["One.md", "Two.md"], canPutBack: false }))).toBe("One, Two");
		expect(mod.rowLine(row({ notes: ["One.md", "Two.md"], canPutBack: false }))).toBe(`${COUNTS} · two notes share this ink`);
	});
});

describe("a row with no Restore says why", () => {
	const CASES: [what: string, over: Partial<FoundRow>, reason: string][] = [
		["a file that cannot be read", { readable: false, strokes: null, canPutBack: false }, "can't be read"],
		["PDF ink whose PDF now has other contents", { pdf: true, notes: [], pdfPaths: ["Report.pdf"], olderPdfVersion: true, canPutBack: false }, "older version of this PDF"],
		["ink two notes carry", { notes: ["One.md", "Two.md"], canPutBack: false }, "two notes share this ink"],
		["a save's scratch file beside a page", { where: "kept", kind: "tmp", canPutBack: false }, "Unfinished save"],
		["a save's carrier beside a page", { where: "kept", kind: "flush", canPutBack: false }, "Unfinished save"],
	];

	it.each(CASES)("%s", async (_what, over, reason) => {
		const mod = await requireFind();
		expect(mod.rowReason(row(over))).toBe(reason);
	});

	const KEEP: [what: string, over: Partial<FoundRow>][] = [
		["a trash copy", {}],
		["a trash copy of a half-done save", { kind: "trash-tmp" }],
		["a trash copy of a save's carrier", { kind: "trash-flush" }],
	];

	it.each(KEEP)("%s has Restore and gives no reason", async (_what, over) => {
		const mod = await requireFind();
		expect(mod.rowReason(row(over))).toBeNull();
	});
});

describe("the reason on a row's line", () => {
	const gone: Partial<FoundRow> = { where: "none-found", kind: "live", pdf: true, notes: [], pdfPaths: ["Papers/Report.pdf"], pdfGone: true };

	it("PDF ink whose PDF is not at any path it claims says PDF moved or deleted; the same row without the mark says nothing", async () => {
		const mod = await requireFind();
		expect(mod.rowHint(row(gone))).toBe("PDF moved or deleted");
		expect(mod.rowHint(row({ ...gone, pdfGone: false }))).toBeNull();
	});

	it("the mark leaves the name as it was and adds its line after the counts", async () => {
		const mod = await requireFind();
		expect(mod.rowName(row(gone))).toBe(mod.rowName(row({ ...gone, pdfGone: false })));
		expect(mod.rowLine(row(gone))).toBe(`${COUNTS} · PDF moved or deleted`);
		expect(mod.rowLine(row({ ...gone, pdfGone: false })), "the control").toBe(COUNTS);
	});

	it("a row with no Restore gives its reason there, as before", async () => {
		const mod = await requireFind();
		expect(mod.rowHint(row({ readable: false, strokes: null, canPutBack: false }))).toBe("can't be read");
		expect(mod.rowHint(row({ notes: ["One.md", "Two.md"], canPutBack: false }))).toBe("two notes share this ink");
	});

	it("a trash copy with Restore has no reason", async () => {
		const mod = await requireFind();
		expect(mod.rowHint(row())).toBeNull();
	});
});

describe("the line above the rows", () => {
	const one = [row()];

	it("a list that could not check every folder says so above the rows it found", async () => {
		const mod = await requireFind();
		expect(mod.listNotice({ ready: true, rows: one, unchecked: true })).toBe("Some ink could not be read. Close and re-open the list to try again.");
	});

	it("with no row found and a folder not checked, it never says there is no ink to recover", async () => {
		const mod = await requireFind();
		expect(mod.listNotice({ ready: true, rows: [], unchecked: true })).toBe("Some ink could not be read. Close and re-open the list to try again.");
	});

	it("the controls: every folder checked and no row says There is no ink to recover.; rows and every folder checked say nothing above them", async () => {
		const mod = await requireFind();
		expect(mod.listNotice({ ready: true, rows: [], unchecked: false })).toBe("There is no ink to recover.");
		expect(mod.listNotice({ ready: true, rows: one, unchecked: false })).toBeNull();
	});
});
