import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("obsidian", () => ({
	FuzzySuggestModal: class {},
	Modal: class {
		title = "";
		constructor(_app: unknown) {}
		setTitle(text: string): this {
			this.title = text;
			return this;
		}
	},
	Notice: class {
		constructor(_text: string) {}
	},
	Platform: { isDesktopApp: false },
}));
import { FakeDoc, FakeEl } from "../testUtils/fakeDom";
import type { FindInkResult, FoundRow, RowLook, ShowFileHost } from "./FindInk";
import { FindInkModal } from "./FindInkModal";

const PHONE: ShowFileHost = { isDesktopApp: false, getFullPath: (p) => p, reveal: () => {}, show: () => {}, copy: () => Promise.resolve() };
const WINDOWS: ShowFileHost = { ...PHONE, isDesktopApp: true, isMacOS: false };
const MAC: ShowFileHost = { ...PHONE, isDesktopApp: true, isMacOS: true };

const at = (y: number, m: number, d: number, h: number, min: number, s = 0): number => new Date(y, m, d, h, min, s).getTime();

const NOW = new Date(2026, 11, 1, 15, 0);

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(NOW);
});
afterEach(() => {
	vi.useRealTimers();
});

const NOTE: FoundRow = {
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
	date: at(2026, 11, 1, 11, 12, 5),
};
const DELETED: FoundRow = { ...NOTE, path: ".handwriting/trash/X-6000-wipe.json", kind: "trash-wipe", strokes: 3, date: at(2026, 11, 1, 11, 16, 42) };
const GONE: FoundRow = {
	...NOTE,
	path: ".handwriting/pdf-6a670000-0000-4000-8000-00000000b001.json",
	where: "none-found",
	kind: "live",
	pageId: "pdf-6a670000-0000-4000-8000-00000000b001",
	pdf: true,
	notes: [],
	pdfPaths: ["Papers/Kinetics.pdf"],
	pdfGone: true,
	strokes: 12,
	date: at(2026, 10, 30, 13, 34),
};
const MISSING: FoundRow = { ...NOTE, path: ".handwriting/U.json", where: "none-found", kind: "live", pageId: "U", notes: [], strokes: 41, textBoxes: 1, date: at(2026, 10, 24, 19, 27) };
const SLIDES: FoundRow = { ...NOTE, path: ".handwriting/trash/X.slides-5000.json", pageId: "X.slides", presentation: true };
const SHARED: FoundRow = { ...NOTE, notes: ["A.md", "B.md"], canPutBack: false };

interface DrawnRow {
	name: string;
	time: string | null;
	line: string | null;
	stop: string | null;
	buttons: string[];
	does: string[];
	bold: string[];
	show: string;
}

interface Drawn {
	title: string;
	top: string[];
	days: { day: string; date: string | null; rows: DrawnRow[] }[];
	click(row: number, text: string): void;
	closed(): number;
	replaced: FoundRow[];
}

const all = (el: FakeEl): FakeEl[] => [...el.children].flatMap((c) => [c, ...all(c)]);
const byClass = (el: FakeEl, cls: string): FakeEl[] => all(el).filter((e) => e.classes.has(`handwriting-recover-ink-${cls}`));
const said = (el: FakeEl): string => el.textContent + el.children.map(said).join("");
const textOf = (el: FakeEl, cls: string): string | null => byClass(el, cls)[0]?.textContent ?? null;

function draw(rows: FoundRow[], opts: { host?: ShowFileHost; looks?: Map<FoundRow, RowLook>; unchecked?: boolean; recover?: (row: FoundRow) => Promise<boolean>; noButtons?: boolean } = {}): Drawn {
	const replaced: FoundRow[] = [];
	const replace = async (row: FoundRow): Promise<boolean> => {
		replaced.push(row);
		return false;
	};
	const result: FindInkResult = { ready: true, rows, unchecked: opts.unchecked ?? false };
	const recover = opts.recover ?? (async () => false);
	const modal = opts.noButtons
		? new FindInkModal({} as never, result, opts.host ?? PHONE, () => Promise.resolve(true))
		: new FindInkModal({} as never, result, opts.host ?? PHONE, () => Promise.resolve(true), replace, recover, opts.looks);
	let closes = 0;
	Object.assign(modal, { close: () => void closes++ });
	const content = new FakeEl("div", new FakeDoc());
	(modal as unknown as { contentEl: FakeEl }).contentEl = content;
	modal.onOpen();
	const top: string[] = [];
	const days: Drawn["days"] = [];
	const boxes: FakeEl[] = [];
	for (const el of content.children) {
		if (el.classes.has("handwriting-recover-ink-day")) {
			days.push({ day: el.textContent, date: textOf(el, "date"), rows: [] });
		} else if (el.classes.has("handwriting-recover-ink-row")) {
			boxes.push(el);
			const buttons = all(el).filter((e) => e.tagName === "button");
			days[days.length - 1]?.rows.push({
				name: textOf(el, "name") ?? "",
				time: textOf(el, "time"),
				line: textOf(el, "line"),
				stop: textOf(el, "stop"),
				buttons: buttons.filter((b) => !b.classes.has("handwriting-recover-ink-show")).map((b) => b.textContent),
				does: byClass(el, "does").map(said),
				bold: all(el).filter((e) => e.tagName === "strong").map((e) => e.textContent),
				show: buttons.find((b) => b.classes.has("handwriting-recover-ink-show"))?.textContent ?? "",
			});
		} else if (el.tagName === "p") top.push(el.textContent);
	}
	return {
		title: (modal as unknown as { title: string }).title,
		top,
		days,
		click: (row, text) =>
			all(boxes[row] as FakeEl)
				.find((e) => e.tagName === "button" && e.textContent === text)
				?.fire("click"),
		closed: () => closes,
		replaced,
	};
}

async function settle(): Promise<void> {
	for (let i = 0; i < 5; i++) await Promise.resolve();
}

describe("the list's top and its day headings", () => {
	it("the title is Recover ink with his line under it; rows sit under Today, Yesterday and the date, newest on top", () => {
		const d = draw([DELETED, NOTE, GONE, MISSING]);
		expect(d.title).toBe("Recover ink");
		expect(d.top).toEqual(["Orphaned ink: ink that is not on a note or PDF right now."]);
		expect(d.days.map((g) => [g.day, g.date, g.rows.map((r) => r.name)])).toEqual([
			["Today", "Tue, Dec 1", ["Lecture notes", "Lecture notes"]],
			["Yesterday", "Mon, Nov 30", ["Kinetics.pdf"]],
			["Nov 24", null, ["Missing note"]],
		]);
	});

	it("rows handed over out of order still draw newest on top, each under its own day", () => {
		const d = draw([MISSING, NOTE, GONE, DELETED]);
		expect(d.days.map((g) => [g.day, g.rows.map((r) => r.time ?? r.line)])).toEqual([
			["Today", ["3 strokes · You deleted this ink at 11:16:42 AM", "11:12 AM"]],
			["Yesterday", ["1:34 PM"]],
			["Nov 24", ["7:27 PM"]],
		]);
	});

	it("a day in another year carries its year; today's date in grey carries none", () => {
		const old = { ...NOTE, date: at(2025, 11, 1, 9, 5) };
		const d = draw([NOTE, old]);
		expect(d.days.map((g) => [g.day, g.date])).toEqual([
			["Today", "Tue, Dec 1"],
			["Dec 1, 2025", null],
		]);
	});

	it("an empty list: the empty line alone, no line under the title; a list that could not check shows that line, after his line when there are rows", () => {
		expect(draw([]).top).toEqual(["There is no ink to recover."]);
		expect(draw([], { unchecked: true }).top).toEqual(["Some ink could not be read. Close and re-open the list to try again."]);
		expect(draw([NOTE], { unchecked: true }).top).toEqual(["Orphaned ink: ink that is not on a note or PDF right now.", "Some ink could not be read. Close and re-open the list to try again."]);
	});
});

describe("a row on screen", () => {
	it("the name on top with the time on the right; under it the counts and its line; a deleted-ink row shows its time in its line to the second, not on the right", () => {
		const d = draw([DELETED, NOTE, GONE, MISSING]);
		const rows = d.days.flatMap((g) => g.rows);
		expect(rows.map((r) => [r.name, r.time, r.line])).toEqual([
			["Lecture notes", null, "3 strokes · You deleted this ink at 11:16:42 AM"],
			["Lecture notes", "11:12 AM", "2 strokes"],
			["Kinetics.pdf", "1:34 PM", "12 strokes · PDF moved or deleted"],
			["Missing note", "7:27 PM", "41 strokes, 1 text box"],
		]);
	});

	it("the buttons: a note row has Restore and New note; PDF and slides rows have Restore; a row with no Restore has its reason and Show file only", () => {
		const d = draw([NOTE, GONE, SLIDES, SHARED].map((r, i) => ({ ...r, date: NOTE.date - i })));
		const rows = d.days.flatMap((g) => g.rows);
		expect(rows.map((r) => r.buttons)).toEqual([["Restore", "New note"], ["Restore"], ["Restore"], []]);
		expect(rows[3]?.line, "the reason on the row with no Restore").toBe("2 strokes · two notes share this ink");
		expect(draw([NOTE], { noButtons: true }).days[0]?.rows[0]?.buttons, "with no Restore or New note function given, neither").toEqual([]);
	});

	it("a handwriting block's page in the ink trash: New note alone, its count as its line, and the press hands the row to the new-note function", async () => {
		const block: FoundRow = { ...NOTE, path: ".handwriting/trash/X.block3-5000.json", pageId: "X.block3", canPutBack: false, strokes: 1, blockPage: true };
		const got: FoundRow[] = [];
		const looks = new Map<FoundRow, RowLook>([[block, { hasInk: null, target: "Lecture notes", newNote: "Lecture notes.recover" }]]);
		const d = draw([block], {
			looks,
			recover: async (row) => {
				got.push(row);
				return true;
			},
		});
		const row = d.days[0]?.rows[0];
		expect([row?.line, row?.stop, row?.buttons, row?.does]).toEqual(['1 stroke · from a handwriting block in the note "Lecture notes"', null, ["New note"], ["Opens this ink in a new note: Lecture notes.recover"]]);
		d.click(0, "New note");
		await settle();
		expect(got).toEqual([block]);
		expect(d.replaced, "Restore never ran").toEqual([]);
		expect(d.closed()).toBe(1);
		const others = [{ ...block, kind: "trash-tmp" as const }, { ...block, readable: false, strokes: null }, { ...block, where: "kept" as const, kind: "conflict" as const }];
		for (const other of others) expect(draw([other]).days[0]?.rows[0]?.buttons, other.kind).toEqual([]);
		expect(draw([block], { noButtons: true }).days[0]?.rows[0]?.buttons, "with no New note function given, none").toEqual([]);
	});

	it("the line beside each button: Restore names the note or PDF it goes back to, or says what to open first; New note names the new note, or says a new note", () => {
		const looks = new Map<FoundRow, RowLook>([
			[NOTE, { hasInk: null, target: "Lecture notes", newNote: "Lecture notes.recover-2" }],
			[GONE, { hasInk: null, target: null, newNote: null }],
			[MISSING, { hasInk: null, target: null, newNote: null }],
		]);
		const rows = draw([NOTE, GONE, MISSING], { looks }).days.flatMap((g) => g.rows);
		expect(rows.map((r) => r.does)).toEqual([
			["Puts this ink back on Lecture notes.", "Opens this ink in a new note: Lecture notes.recover-2"],
			["Open the PDF first. Then this puts the ink back on it."],
			["Open a note first. Then this puts the ink on it.", "Opens this ink in a new note."],
		]);
		expect(rows.map((r) => r.bold), "the new note's name alone is in bold").toEqual([["Lecture notes.recover-2"], [], []]);
	});

	it("a row whose own note or PDF has ink now: no Restore, the has-ink line, New note under it on a note row", () => {
		const pdfRow = { ...GONE, pdfGone: false, kind: "trash" as const };
		const looks = new Map<FoundRow, RowLook>([
			[NOTE, { hasInk: "Lecture notes", target: "Lecture notes", newNote: "Lecture notes.recover" }],
			[pdfRow, { hasInk: "Kinetics.pdf", target: "Kinetics.pdf", newNote: null }],
		]);
		const rows = draw([NOTE, pdfRow], { looks }).days.flatMap((g) => g.rows);
		expect(rows.map((r) => [r.stop, r.buttons, r.does])).toEqual([
			["Lecture notes already has ink.", ["New note"], ["Opens this ink in a new note: Lecture notes.recover"]],
			["Kinetics.pdf already has ink.", [], []],
		]);
		const control = draw([NOTE]).days[0]?.rows[0];
		expect([control?.stop, control?.buttons], "the control: no look given, Restore shows").toEqual([null, ["Restore", "New note"]]);
	});

	it("Show file says what it does where it runs: Copy file path on a phone or tablet, Show file in explorer on Windows, Show file in Finder on a Mac", () => {
		expect(draw([NOTE], { host: PHONE }).days[0]?.rows[0]?.show).toBe("Copy file path");
		expect(draw([NOTE], { host: WINDOWS }).days[0]?.rows[0]?.show).toBe("Show file in explorer");
		expect(draw([NOTE], { host: MAC }).days[0]?.rows[0]?.show).toBe("Show file in Finder");
	});
});

describe("the list's buttons run what they ran", () => {
	it("Restore hands its own row to the restore function; New note hands its own row to the new-note function, never to Restore, and closes the list when a note was made", async () => {
		const got: FoundRow[] = [];
		const made = draw([NOTE, GONE], {
			recover: async (row) => {
				got.push(row);
				return true;
			},
		});
		made.click(1, "Restore");
		await settle();
		expect(made.replaced, "Restore on the PDF row").toEqual([GONE]);
		made.click(0, "New note");
		await settle();
		expect(got).toEqual([NOTE]);
		expect(made.replaced, "New note did not run Restore").toEqual([GONE]);
		expect(made.closed(), "the list closes once, on the note made").toBe(1);
		const refused = draw([NOTE], { recover: async () => false });
		refused.click(0, "New note");
		await settle();
		expect(refused.closed(), "a refusal leaves the list open").toBe(0);
	});
});
