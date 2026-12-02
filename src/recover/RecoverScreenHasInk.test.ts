// The list's has-ink check: a row whose own note or PDF holds ink when the list opens shows no Restore and says so. The check only hides
// the button: a press still runs every refusal and the question it ran, also when the note gains ink after the list opened.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("obsidian", async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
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
import { installFakeWindow } from "../../test/routerHarness";
import { deletedAskText, pageText, pdfBytes, pdfIdOf, rowFor, runFind, snapshot, type FoundRow } from "../../test/recover/findHarness";
import { ReplaceDisk, rig, strokesIn, type Rig, type RigOptions } from "../../test/recover/replaceHarness";
import { PDF_COORD_SPACE } from "../pdf/PdfInkStore";
import { FakeDoc, FakeEl } from "../testUtils/fakeDom";
import { lookRow, type LookSources, type RowLook, type ShowFileHost } from "./FindInk";
import { FindInkModal } from "./FindInkModal";
import { holdsAnything, replaceRow, type ReplaceHost, type ReplaceResult } from "./ReplaceInk";

const F = ".handwriting";
const T = `${F}/trash`;
const FOLDERS = [F, "handwriting"];
const NOW = 9000;
const NOTE_HAS_INK = "This note already has ink. Handwriting can't overwrite your ink.";
const PDF_HAS_INK = "This PDF already has ink. Handwriting can't overwrite your ink.";
const BOX = { id: "t1", x: 1, y: 1, width: 100, z: 1 };
const PICTURE = { id: "i1", x: 1, y: 50, width: 40, height: 40, z: 2 };
const REPORT = pdfBytes("report");
const P = "Papers/Report.pdf";
const WIPE = `${T}/X-5000-wipe.json`;
const PHONE: ShowFileHost = { isDesktopApp: false, getFullPath: (p) => p, reveal: () => {}, show: () => {}, copy: () => Promise.resolve() };

let undoWindow: () => void = () => {};
beforeEach(() => {
	undoWindow = installFakeWindow();
	vi.useFakeTimers();
	vi.spyOn(console, "warn").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	undoWindow();
});

function disk(files: Record<string, string> = {}): ReplaceDisk {
	const d = new ReplaceDisk();
	d.dirs.add(F);
	d.dirs.add(T);
	for (const [p, text] of Object.entries(files)) d.externalWrite(p, text);
	return d;
}

const rigOn = (d: ReplaceDisk, opts: RigOptions = {}): Rig => rig(d, F, () => NOW, opts);
/** The rig's host, built over a real page store, as Replace's own host type. */
const host = (r: Rig): ReplaceHost => r.host as unknown as ReplaceHost;
const pdfPage = (id: string, names: string[], claims: string[]): string => pageText(id, names, { surface: "pdf", coordSpace: PDF_COORD_SPACE, pdfPaths: claims });

/** The list's sources for its check, over the rig: the press's own has-ink rule. */
const sources = (r: Rig): LookSources => ({ lookups: r.look, holdsInk: (id) => holdsAnything(host(r), id), newNoteName: async () => null });

async function listRow(r: Rig, path: string): Promise<FoundRow> {
	return rowFor(await runFind(r.disk, FOLDERS, r.look), path);
}

/** The list drawn on one row with the look it read; Restore's press runs the real Replace on the rig and hands back its result. */
function drawn(row: FoundRow, look: RowLook, r: Rig): { buttons: string[]; stop: string | null; press: () => Promise<ReplaceResult | null> } {
	let pressed: Promise<ReplaceResult> | null = null;
	const replace = (x: FoundRow): Promise<boolean> => {
		const run = replaceRow(x, host(r));
		pressed = run;
		return run.then((res) => res.replaced);
	};
	const modal = new FindInkModal({} as never, { ready: true, rows: [row], unchecked: false }, PHONE, () => Promise.resolve(true), replace, async () => false, new Map([[row, look]]));
	Object.assign(modal, { close: () => {} });
	const content = new FakeEl("div", new FakeDoc());
	(modal as unknown as { contentEl: FakeEl }).contentEl = content;
	modal.onOpen();
	const all = (el: FakeEl): FakeEl[] => [...el.children].flatMap((c) => [c, ...all(c)]);
	const buttons = all(content).filter((e) => e.tagName === "button" && !e.classes.has("handwriting-recover-ink-show"));
	return {
		buttons: buttons.map((b) => b.textContent),
		stop: all(content).find((e) => e.classes.has("handwriting-recover-ink-stop"))?.textContent ?? null,
		press: async () => {
			buttons.find((b) => b.textContent === "Restore")?.fire("click");
			return pressed;
		},
	};
}

/** What the note's live page holds when the list opens, and whether the press's rule counts it as ink. */
const STATES: [what: string, files: Record<string, string>, opts: RigOptions, hasInk: boolean][] = [
	["strokes", { [`${F}/X.json`]: pageText("X", ["x1"]) }, {}, true],
	["a text box", { [`${F}/X.json`]: pageText("X", [], { textBoxes: [BOX] } as never) }, {}, true],
	["a picture", { [`${F}/X.json`]: pageText("X", [], { images: [PICTURE] } as never) }, {}, true],
	["an unreadable page", { [`${F}/X.json`]: "{not a page" }, {}, true],
	["a queued save", { [`${F}/X.json`]: pageText("X", []) }, { pending: { X: "busy" } }, true],
	["strokes in memory only", { [`${F}/X.json`]: pageText("X", []) }, { memoryInkIds: new Set(["X"]) }, true],
	["an empty page", { [`${F}/X.json`]: pageText("X", []) }, {}, false],
	["no page file yet", {}, {}, false],
];

describe("the list's has-ink check on a row whose own note is found", () => {
	it.each(STATES)("the note holds %s: the list and the press give the same answer", async (what, files, opts, hasInk) => {
		const d = disk({ [WIPE]: pageText("X", ["a", "b"]), ...files });
		const r = rigOn(d, { notes: { X: ["Lecture notes.md"] }, answer: false, ...opts });
		const row = await listRow(r, WIPE);
		const look = await lookRow(row, sources(r));
		expect(look, what).toEqual({ hasInk: hasInk ? "Lecture notes" : null, target: "Lecture notes", newNote: null });
		const screen = drawn(row, look, r);
		expect(screen.buttons, `${what}: the buttons`).toEqual(hasInk ? ["New note"] : ["Restore", "New note"]);
		expect(screen.stop, `${what}: the has-ink line`).toBe(hasInk ? "Lecture notes already has ink." : null);
		const result = await replaceRow(row, host(r));
		expect(result, `${what}: the press`).toEqual({ replaced: false, reason: hasInk ? NOTE_HAS_INK : null });
		expect(r.asked, `${what}: the question only where the press reaches it`).toEqual(hasInk ? [] : [deletedAskText(row.date, "Lecture notes")]);
	});
});

describe("the check only hides the button", () => {
	it("the note gains ink after the list opened: Restore stays drawn, and a press refuses with the has-ink line before any question, writing nothing", async () => {
		for (const gain of ["on disk", "in memory"] as const) {
			const memory = new Set<string>();
			const d = disk({ [WIPE]: pageText("X", ["a", "b"]), [`${F}/X.json`]: pageText("X", []) });
			const r = rigOn(d, { notes: { X: ["Lecture notes.md"] }, memoryInkIds: memory });
			const row = await listRow(r, WIPE);
			const look = await lookRow(row, sources(r));
			const screen = drawn(row, look, r);
			expect(screen.buttons, `${gain}: precondition, Restore drawn on an empty note`).toEqual(["Restore", "New note"]);
			if (gain === "on disk") d.externalWrite(`${F}/X.json`, pageText("X", ["late"]));
			else memory.add("X");
			const before = snapshot(d);
			const logAt = d.log.length;
			expect(await screen.press(), gain).toEqual({ replaced: false, reason: NOTE_HAS_INK });
			expect(r.asked, `${gain}: no question`).toEqual([]);
			expect(d.log.slice(logAt), `${gain}: nothing written, renamed or deleted`).toEqual([]);
			expect(snapshot(d), `${gain}: the disk as it was`).toEqual(before);
		}
	});

	it("the control: nothing changes after the list opened, and the same press asks his question and puts the ink back", async () => {
		const d = disk({ [WIPE]: pageText("X", ["a", "b"]), [`${F}/X.json`]: pageText("X", []) });
		const r = rigOn(d, { notes: { X: ["Lecture notes.md"] } });
		const row = await listRow(r, WIPE);
		const screen = drawn(row, await lookRow(row, sources(r)), r);
		expect(await screen.press()).toMatchObject({ replaced: true, pageId: "X" });
		expect(r.asked).toEqual([deletedAskText(row.date, "Lecture notes")]);
		expect(strokesIn(d, `${F}/X.json`)).toEqual(["a", "b"]);
	});
});

describe("the check on a PDF row whose own PDF is found", () => {
	it("its ink file holds ink: no Restore, the has-ink line with the PDF's file name; empty: Restore names the PDF; the press answers the same", async () => {
		const family = await pdfIdOf(REPORT);
		const src = `${T}/${family}-5000-wipe.json`;
		for (const [names, hasInk] of [[["p9"], true], [[], false]] as const) {
			const d = disk({ [src]: pdfPage(family, ["p1"], [P]), [`${F}/${family}.json`]: pdfPage(family, [...names], [P]) });
			const r = rigOn(d, { pdfs: { [P]: REPORT }, answer: false });
			const row = await listRow(r, src);
			expect(row, "precondition: a PDF row the list can put back").toMatchObject({ pdf: true, pdfPaths: [P], canPutBack: true });
			const look = await lookRow(row, sources(r));
			expect(look).toEqual({ hasInk: hasInk ? "Report.pdf" : null, target: "Report.pdf", newNote: null });
			const screen = drawn(row, look, r);
			expect([screen.buttons, screen.stop]).toEqual(hasInk ? [[], "Report.pdf already has ink."] : [["Restore"], null]);
			expect(await replaceRow(row, host(r))).toEqual({ replaced: false, reason: hasInk ? PDF_HAS_INK : null });
		}
	});
});

describe("no check where the row's own note or PDF is not found", () => {
	it("a Missing note row keeps Restore with the open-a-note line, though the open note is full; the press refuses as it did", async () => {
		const d = disk({ [`${F}/U.json`]: pageText("U", ["u1"]), [`${F}/M.json`]: pageText("M", ["m1"]) });
		const r = rigOn(d, { notes: { M: ["M.md"] }, open: { path: "M.md", pageId: "M" } });
		const row = await listRow(r, `${F}/U.json`);
		expect(row, "precondition: a row with no note").toMatchObject({ notes: [], canPutBack: true });
		const look = await lookRow(row, sources(r));
		expect(look).toEqual({ hasInk: null, target: null, newNote: null });
		expect(drawn(row, look, r).buttons).toEqual(["Restore", "New note"]);
		expect(await replaceRow(row, host(r))).toEqual({ replaced: false, reason: NOTE_HAS_INK });
	});

	it("a slides row whose slides page holds ink keeps Restore; the press refuses as it did", async () => {
		const src = `${T}/X.slides-5000.json`;
		const d = disk({ [src]: pageText("X.slides", ["s1"]), [`${F}/X.slides.json`]: pageText("X.slides", ["s9"]) });
		const r = rigOn(d, { notes: { X: ["Deck.md"] } });
		const row = await listRow(r, src);
		expect(row, "precondition: a slides row the list can put back").toMatchObject({ presentation: true, canPutBack: true });
		const look = await lookRow(row, sources(r));
		expect(look.hasInk).toBeNull();
		expect(drawn(row, look, r).buttons).toEqual(["Restore"]);
		expect(await replaceRow(row, host(r))).toEqual({ replaced: false, reason: NOTE_HAS_INK });
	});

	it("a PDF row whose PDF is at none of its paths keeps Restore with the open-the-PDF line; the press refuses as it did", async () => {
		const family = await pdfIdOf(REPORT);
		const rowId = `${family}-2`;
		const src = `${T}/${rowId}-5000.json`;
		const moved = "Moved/Report.pdf";
		const d = disk({ [src]: pdfPage(rowId, ["p1"], [P]), [`${F}/${family}.json`]: pdfPage(family, ["p9"], [moved]) });
		const r = rigOn(d, { pdfs: { [moved]: REPORT }, openPdf: { path: moved, pageId: family } });
		const row = await listRow(r, src);
		const look = await lookRow(row, sources(r));
		expect(look).toEqual({ hasInk: null, target: null, newNote: null });
		expect(drawn(row, look, r).buttons).toEqual(["Restore"]);
		expect(await replaceRow(row, host(r))).toEqual({ replaced: false, reason: PDF_HAS_INK });
	});
});

describe("the check reads and never writes", () => {
	it("looking at every row of a vault writes, renames and deletes nothing", async () => {
		const family = await pdfIdOf(REPORT);
		const d = disk({
			[WIPE]: pageText("X", ["a"]),
			[`${F}/X.json`]: pageText("X", ["x1"]),
			[`${F}/U.json`]: pageText("U", ["u1"]),
			[`${T}/${family}-5000.json`]: pdfPage(family, ["p1"], [P]),
			[`${F}/${family}.json`]: pdfPage(family, [], [P]),
		});
		const r = rigOn(d, { notes: { X: ["Lecture notes.md"] }, pdfs: { [P]: REPORT } });
		const rows = (await runFind(d, FOLDERS, r.look)).rows;
		expect(rows.length, "precondition: rows to look at").toBeGreaterThanOrEqual(3);
		const before = snapshot(d);
		const logAt = d.log.length;
		for (const row of rows) await lookRow(row, sources(r));
		expect(d.log.slice(logAt)).toEqual([]);
		expect(snapshot(d)).toEqual(before);
	});
});
