// Recover ink rows for the copy a Delete all ink press keeps: a refused press's copy, a deleting press's copy, and older builds' copies.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EditorState, Transaction, type TransactionSpec } from "@codemirror/state";
import { history, undo as undoCommand } from "@codemirror/commands";
import { InkOverlayPlugin, inlineInk } from "../inline/InkOverlay";
import { inkApplied, inkEffect, inkHistorySupport } from "../inline/InkHistory";
import type { InlineInkHost } from "../inline/InlineInkStore";
import { emptyPage, parsePage, serializePage, type PageData } from "../model/PageData";
import type { InkStroke } from "../ink/Stroke";
import { PageStore } from "../persistence/PageStore";
import { PdfInkStore, PDF_COORD_SPACE } from "../pdf/PdfInkStore";
import { resetForks } from "../persistence/ForkResolution";
import { lookups, pageText, rowFor, runFind, deletedAskText } from "../../test/recover/findHarness";
import { ReplaceDisk, rig, requireReplace, strokesIn } from "../../test/recover/replaceHarness";
import { rowLine, showsTime } from "./FindInk";

const notices = vi.hoisted(() => ({ list: [] as string[] }));
vi.mock("obsidian", async (importOriginal) => {
	const actual = (await importOriginal()) as Record<string, unknown>;
	return {
		...actual,
		Notice: class {
			constructor(message: string) {
				notices.list.push(message);
			}
			hide(): void {}
		},
		Modal: class {
			open(): void {}
			close(): void {}
		},
	};
});

import HandwritingPlugin from "../main";

const F = ".handwriting";
const T = `${F}/trash`;
const FOLDERS = [F, "handwriting"];
/** The words a deleted-ink row and its question open with. */
const DELETED = "You deleted this ink";

/** A disk the press, the list and Restore all use; it can hold a trash write open once. */
class PressDisk extends ReplaceDisk {
	pauseTrash = false;
	private release: (() => void) | null = null;
	private arrived: (() => void) | null = null;
	whenHeld(): Promise<void> {
		return new Promise((r) => (this.arrived = r));
	}
	letGo(): void {
		this.release?.();
		this.release = null;
	}
	override async write(path: string, bytes: string): Promise<void> {
		if (path.includes("/trash/") && this.pauseTrash) {
			this.pauseTrash = false;
			const gate = new Promise<void>((r) => (this.release = r));
			this.arrived?.();
			await gate;
		}
		await super.write(path, bytes);
	}
}

const vaultFiles = new Map<string, { path: string; extension: string }>();
function fileFor(path: string): { path: string; extension: string } {
	const made = vaultFiles.get(path) ?? { path, extension: "md" };
	vaultFiles.set(path, made);
	return made;
}

let serial = 0;
const notePaths = new Set<string>();
const teardown: Array<() => void> = [];

beforeEach(() => {
	vi.stubGlobal("window", globalThis);
	notices.list.length = 0;
	vi.spyOn(InkOverlayPlugin.prototype, "mount").mockImplementation(() => {});
	vi.spyOn(console, "warn").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
	for (const undo of teardown.splice(0)) undo();
	for (const p of notePaths) inlineInk.handleDelete(p);
	notePaths.clear();
	vaultFiles.clear();
	inlineInk.byPath.clear();
	inlineInk.firstWrites.clear();
	inlineInk.pendingPersists.clear();
	(inlineInk as unknown as { host: InlineInkHost | null }).host = null;
	resetForks();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

function stroke(id: string, x = 0): InkStroke {
	return {
		id,
		tool: "pen",
		color: "#000000",
		width: 2,
		points: [
			{ x, y: 0, pressure: 0.5, t: 0 },
			{ x: x + 10, y: 10, pressure: 0.5, t: 8 },
		],
		bbox: { x, y: 0, width: 10, height: 10 },
		createdAt: 0,
	};
}

interface Note {
	path: string;
	pageId: string;
	disk: PressDisk;
	store: PageStore;
	strokes: () => string[];
	press: () => Promise<void>;
	/** The trash copies of this note's page. */
	trash: () => string[];
	/** One Undo through the note's real editor history; true when it ran. */
	undo: () => boolean;
}

/** An open note with ink, on a real store over `disk`, with the shipped Delete all ink behind `press`. */
async function noteWithInk(disk: PressDisk, ids: string[]): Promise<Note> {
	const n = ++serial;
	const path = `press-${n}.md`;
	const pageId = `press-id-${n}`;
	notePaths.add(path);
	const store = new PageStore({ vault: { adapter: disk } } as never);
	const page = emptyPage(pageId);
	page.surface = "inline";
	page.strokes = ids.map((id, i) => stroke(id, 20 * i));
	disk.externalWrite(`${F}/${pageId}.json`, serializePage(page));
	inlineInk.attachHost({
		readPageId: () => pageId,
		claimId: async (_p: string, id: string) => ({ pageId: id }),
		loadSidecar: (id: string) => store.load(id),
		scheduleSidecar: (id: string, data: PageData) => store.schedule(id, data),
		notify: (message: string) => notices.list.push(message),
	} as unknown as InlineInkHost);
	await inlineInk.ensureLoaded(path);
	let state = EditorState.create({ doc: "note body", extensions: [history(), inkHistorySupport()] });
	const view = {
		get state() {
			return state;
		},
		dispatch(input: Transaction | TransactionSpec) {
			const tr = input instanceof Transaction ? input : state.update(input);
			state = tr.state;
			for (const effect of tr.effects) {
				if (effect.is(inkEffect) && !tr.annotation(inkApplied)) (overlay as unknown as { applyInkOp(op: unknown): void }).applyInkOp(effect.value);
			}
		},
	};
	const overlay = new InkOverlayPlugin(view as never);
	Object.assign(overlay, { filePath: () => path, selection: { clear() {}, prune() {} }, scheduleRepaint() {}, repaintPath() {}, redrawSelectionUI() {}, unmount() {} });
	teardown.push(() => (overlay as unknown as { destroy(): void }).destroy());
	const plugin = Object.assign(Object.create(HandwritingPlugin.prototype) as object, {
		unloaded: false,
		store,
		app: {
			vault: { adapter: { read: (p: string) => disk.read(p) }, getFileByPath: (p: string) => vaultFiles.get(p) ?? null, getAbstractFileByPath: (p: string) => vaultFiles.get(p) ?? null },
			metadataCache: { getFileCache: () => ({}) },
		},
	});
	const target = { file: fileFor(path), path };
	return {
		path,
		pageId,
		disk,
		store,
		strokes: () => inlineInk.strokes(path).map((s) => s.id),
		press: () => (HandwritingPlugin.prototype as unknown as { deleteAllInk(t: unknown): Promise<void> }).deleteAllInk.call(plugin, target),
		trash: () => [...disk.files.keys()].filter((p) => p.startsWith(`${T}/${pageId}-`)).sort(),
		undo: () => undoCommand({ state, dispatch: (tr) => view.dispatch(tr) }),
	};
}

/** Ways a press is refused after its copy is on disk, each done while the copy is being written. */
const REFUSALS: [string, (note: Note) => void][] = [
	["the note locked while its copy was made", (note) => {
		(inlineInk as unknown as { byPath: Map<string, { futureLocked: boolean }> }).byPath.get(note.path)!.futureLocked = true;
	}],
	["the ink moved while its copy was made", (note) => {
		inlineInk.moveStrokes(note.path, [note.strokes()[0]!], 25, 25);
	}],
];

/** Presses Delete all ink, refused by `refuse`; returns the copy the press left. */
async function refusedPress(note: Note, refuse: (note: Note) => void): Promise<string> {
	const before = note.strokes();
	note.disk.pauseTrash = true;
	const held = note.disk.whenHeld();
	const running = note.press();
	await held;
	refuse(note);
	note.disk.letGo();
	await running;
	await note.store.flush();
	expect(note.strokes(), "precondition: the press was refused and the ink is still on the note").toEqual(before);
	expect(notices.list.join(" ").toLowerCase(), "precondition: nothing was removed").not.toContain("removed");
	const copies = note.trash();
	expect(copies, "precondition: the refused press left one copy").toHaveLength(1);
	return copies[0]!;
}

/** Presses Delete all ink and lets it delete; returns the copy the press left. */
async function deletingPress(note: Note): Promise<string> {
	await note.press();
	await note.store.flush();
	expect(note.strokes(), "precondition: the press deleted the ink").toEqual([]);
	const copies = note.trash();
	expect(copies, "precondition: the press left one copy").toHaveLength(1);
	return copies[0]!;
}

describe("a refused Delete all press's copy does not read as a delete", () => {
	it.each(REFUSALS)("its row, when refused because %s", async (_why, refuse) => {
		const disk = new PressDisk();
		const note = await noteWithInk(disk, ["a-1", "a-2"]);
		const copy = await refusedPress(note, refuse);
		const row = rowFor(await runFind(disk, FOLDERS, lookups({ [note.pageId]: [note.path] })), copy);
		expect(row, "precondition: listed under its note").toMatchObject({ pageId: note.pageId, readable: true });
		expect(rowLine(row)).not.toContain(DELETED);
	});

	it.each(REFUSALS)("its question, when refused because %s, put back onto an empty open note", async (_why, refuse) => {
		const mod = await requireReplace();
		const disk = new PressDisk();
		const note = await noteWithInk(disk, ["a-1", "a-2"]);
		const copy = await refusedPress(note, refuse);
		const r = rig(disk, F, () => Date.now(), { notes: { M: ["M.md"] }, open: { path: "M.md", pageId: "M" }, answer: false });
		const row = rowFor(await runFind(disk, FOLDERS, r.look), copy);
		await mod.replaceRow(row, r.host);
		for (const q of r.asked) expect(q).not.toContain(DELETED);
	});

	it("a press that deletes still reads as a delete, in its row and its question", async () => {
		const mod = await requireReplace();
		const disk = new PressDisk();
		const note = await noteWithInk(disk, ["a-1", "a-2"]);
		const copy = await deletingPress(note);
		const r = rig(disk, F, () => Date.now(), { notes: { M: ["M.md"] }, open: { path: "M.md", pageId: "M" }, answer: false });
		const row = rowFor(await runFind(disk, FOLDERS, r.look), copy);
		expect(rowLine(row)).toContain(DELETED);
		await mod.replaceRow(row, r.host);
		expect(r.asked).toEqual([deletedAskText(row.date, "M")]);
	});
});

/** One file of each kept kind an older build may have left, for a page no note shows. */
function olderCopies(): Record<string, string> {
	const q = (names: string[]) => pageText("Q", names);
	return {
		[`${T}/Q-1000.json`]: q(["t"]),
		[`${T}/Q-1001-wipe.json`]: q(["w"]),
		[`${T}/Q-1002-tmp.json`]: q(["tt"]),
		[`${T}/Q-1003-flush.json`]: q(["tf"]),
		[`${T}/Q-1004-superseded.json`]: q(["ts"]),
		[`${T}/Q-1005-external.json`]: q(["te"]),
		[`${T}/Q-1006-older.json`]: q(["tu"]),
		[`${F}/Q.conflict-1007.json`]: q(["c"]),
		[`${F}/Q.conflict-migration-1008.json`]: q(["m"]),
		[`${F}/Q.flush-conflict-1009.json`]: q(["fc"]),
		[`${F}/Q.conflict-external-tok-outgoing.json`]: q(["ao"]),
		[`${F}/Q.conflict-external-tok-incoming.json`]: q(["ai"]),
		[`${F}/Q.superseded-1010.json`]: q(["s"]),
		[`${F}/Q.damaged-1011.json`]: "{not a page",
		[`${F}/Q.conflict-resolved-1012.json`]: q(["d"]),
	};
}

describe("no kept copy is deleted, renamed or rewritten", () => {
	it.each(REFUSALS)("a press refused because %s leaves its own copy and every older copy as they were", async (_why, refuse) => {
		const disk = new PressDisk();
		const older = olderCopies();
		for (const [p, text] of Object.entries(older)) disk.externalWrite(p, text);
		const note = await noteWithInk(disk, ["a-1", "a-2"]);
		const logAt = disk.log.length;
		const copy = await refusedPress(note, refuse);
		const bytes = disk.files.get(copy);
		const onCopy = disk.log.slice(logAt).filter((l) => l.includes(copy));
		expect(onCopy, "the copy was written once and not moved or removed").toEqual([`write ${copy}`]);
		await runFind(disk, FOLDERS, lookups({ [note.pageId]: [note.path] }));
		expect(disk.files.get(copy), "the copy holds what it was written with").toBe(bytes);
		expect(parsePage(bytes ?? "", note.pageId).data.strokes.map((s) => s.id), "the copy holds the note's ink").toEqual(["a-1", "a-2"]);
		for (const [p, text] of Object.entries(older)) expect(disk.files.get(p), `${p} is as an older build left it`).toBe(text);
		const touched = disk.log.slice(logAt).filter((l) => Object.keys(older).some((p) => l.includes(p)));
		expect(touched, "no older copy was written, moved or removed").toEqual([]);
	});

	it("a copy an older build left on a refused press, its ink still on its note, does not read as a delete", async () => {
		const disk = new PressDisk();
		disk.externalWrite(`${F}/Q.json`, pageText("Q", ["q1", "q2"]));
		disk.externalWrite(`${T}/Q-4000-wipe.json`, pageText("Q", ["q1", "q2"]));
		const row = rowFor(await runFind(disk, FOLDERS, lookups({ Q: ["Q.md"] })), `${T}/Q-4000-wipe.json`);
		expect(rowLine(row)).not.toContain(DELETED);
	});

	it("a copy an older build left on a press that deleted, its note now empty, still reads as a delete", async () => {
		const disk = new PressDisk();
		disk.externalWrite(`${F}/Q.json`, pageText("Q", []));
		disk.externalWrite(`${T}/Q-4000-wipe.json`, pageText("Q", ["q1", "q2"]));
		const row = rowFor(await runFind(disk, FOLDERS, lookups({ Q: ["Q.md"] })), `${T}/Q-4000-wipe.json`);
		expect(rowLine(row)).toContain(DELETED);
	});
});

/** The trash names 1.5.3 lists as a row it can put back, and never opens as a note's own ink: `<id>-<ms>[-n]-<word>.json` in trash/. */
function namedFor153(copy: string, pageId: string): boolean {
	const at = `${T}/${pageId}-`;
	if (!copy.startsWith(at) || !copy.endsWith(".json")) return false;
	return /^\d+(?:-\d+)?-[a-z]+$/.test(copy.slice(at.length, -".json".length));
}

describe("a copy the press makes is listed, and can be put back, by 1.5.3", () => {
	const presses: [string, (note: Note) => Promise<string>][] = [
		["refused", (note) => refusedPress(note, REFUSALS[0]![1])],
		["deleting", (note) => deletingPress(note)],
	];
	it.each(presses)("a %s press's copy", async (_kind, pressed) => {
		const mod = await requireReplace();
		const disk = new PressDisk();
		const note = await noteWithInk(disk, ["a-1", "a-2"]);
		const copy = await pressed(note);
		expect(namedFor153(copy, note.pageId), `${copy} has a name 1.5.3 lists and does not open as live ink`).toBe(true);
		const r = rig(disk, F, () => Date.now(), { notes: { M: ["M.md"] }, open: { path: "M.md", pageId: "M" }, answer: true });
		const row = rowFor(await runFind(disk, FOLDERS, r.look), copy);
		expect(row.canPutBack, "Restore is offered").toBe(true);
		expect(await mod.replaceRow(row, r.host)).toMatchObject({ replaced: true, pageId: "M" });
		expect(strokesIn(disk, `${F}/M.json`)).toEqual(["a-1", "a-2"]);
	});
});

const PDF_ID = "pdf-0123456789abcdef0123456789abcdef";
const PDF_PATH = "Papers/Report.pdf";

interface PdfInk {
	disk: PressDisk;
	store: PageStore;
	pdf: PdfInkStore;
	strokes: () => string[];
	press: () => Promise<void>;
	trash: () => string[];
}

/** A PDF's ink on a real store over `disk`, with the shipped Delete all ink for a PDF behind `press`. */
async function pdfWithInk(disk: PressDisk, ids: string[]): Promise<PdfInk> {
	const store = new PageStore({ vault: { adapter: disk } } as never);
	disk.externalWrite(`${F}/${PDF_ID}.json`, pageText(PDF_ID, ids, { surface: "pdf", coordSpace: PDF_COORD_SPACE, pdfPaths: [PDF_PATH] }));
	const pdf = new PdfInkStore();
	pdf.attachHost({ load: (id) => store.load(id), schedule: (id, data) => store.schedule(id, data), notice: (m) => notices.list.push(m) });
	await pdf.ensureLoaded(PDF_ID);
	const plugin = Object.assign(Object.create(HandwritingPlugin.prototype) as object, { store, pdfStore: pdf, pdfInk: new Map(), pdfIds: new Map() });
	return {
		disk,
		store,
		pdf,
		strokes: () => pdf.strokes(PDF_ID).map((s) => s.id),
		press: () => (plugin as unknown as { deleteAllPdfInk(id: string): Promise<void> }).deleteAllPdfInk(PDF_ID),
		trash: () => [...disk.files.keys()].filter((p) => p.startsWith(`${T}/${PDF_ID}-`)).sort(),
	};
}

/** Presses Delete all ink on the PDF, refused by a stroke landing while its copy is made; returns the copy it left. */
async function refusedPdfPress(ink: PdfInk): Promise<string> {
	const before = ink.strokes();
	ink.disk.pauseTrash = true;
	const held = ink.disk.whenHeld();
	const running = ink.press();
	await held;
	ink.pdf.replaceAll(PDF_ID, [...ink.pdf.strokes(PDF_ID), { ...stroke("late", 90), page: 1 }]);
	ink.disk.letGo();
	await running;
	await ink.store.flush();
	expect(ink.strokes(), "precondition: the press was refused and the ink is still on the PDF").toEqual([...before, "late"]);
	expect(notices.list.join(" ").toLowerCase(), "precondition: nothing was removed").not.toContain("removed");
	const copies = ink.trash();
	expect(copies, "precondition: the refused press left one copy").toHaveLength(1);
	return copies[0]!;
}

describe("a refused Delete all press on a PDF", () => {
	it("its row does not read as a delete", async () => {
		const disk = new PressDisk();
		const ink = await pdfWithInk(disk, ["p1", "p2"]);
		const copy = await refusedPdfPress(ink);
		const row = rowFor(await runFind(disk, FOLDERS, lookups()), copy);
		expect(row, "precondition: listed as the PDF's ink").toMatchObject({ pageId: PDF_ID, pdf: true, readable: true });
		expect(rowLine(row)).not.toContain(DELETED);
	});

	it("a press on a PDF that deletes still reads as a delete", async () => {
		const disk = new PressDisk();
		const ink = await pdfWithInk(disk, ["p1", "p2"]);
		await ink.press();
		await ink.store.flush();
		expect(ink.strokes(), "precondition: the press deleted the ink").toEqual([]);
		const copies = ink.trash();
		expect(copies, "precondition: the press left one copy").toHaveLength(1);
		const row = rowFor(await runFind(disk, FOLDERS, lookups()), copies[0]!);
		expect(rowLine(row)).toContain(DELETED);
		expect(namedFor153(copies[0]!, PDF_ID), "a name 1.5.3 lists and does not open as live ink").toBe(true);
	});

	it("its copy is written once, never moved, and has a name 1.5.3 lists", async () => {
		const disk = new PressDisk();
		const ink = await pdfWithInk(disk, ["p1", "p2"]);
		const logAt = disk.log.length;
		const copy = await refusedPdfPress(ink);
		expect(disk.log.slice(logAt).filter((l) => l.includes(copy)), "the copy was written once and not moved or removed").toEqual([`write ${copy}`]);
		expect(namedFor153(copy, PDF_ID), `${copy} has a name 1.5.3 lists and does not open as live ink`).toBe(true);
		expect(parsePage(disk.files.get(copy) ?? "", PDF_ID).data.strokes.map((s) => s.id), "the copy holds the ink as it was").toEqual(["p1", "p2"]);
	});
});

/** Presses Delete all ink, lets it delete, then Undoes it; returns the copy the press left. */
async function pressThenUndo(note: Note): Promise<string> {
	const before = note.strokes();
	const copy = await deletingPress(note);
	expect(note.undo(), "precondition: a real Undo ran").toBe(true);
	await note.store.flush();
	expect(note.strokes().sort(), "precondition: Undo brought the ink back under the same ids").toEqual([...before].sort());
	expect(strokesIn(note.disk, `${F}/${note.pageId}.json`).sort(), "precondition: the note's ink file holds it again").toEqual([...before].sort());
	expect(note.trash(), "precondition: the copy is still the only one").toEqual([copy]);
	return copy;
}

describe("Delete all ink, then Undo", () => {
	it("the press's copy, its ink all back on the note, does not read as a delete in its row", async () => {
		const disk = new PressDisk();
		const note = await noteWithInk(disk, ["a-1", "a-2"]);
		const copy = await pressThenUndo(note);
		const row = rowFor(await runFind(disk, FOLDERS, lookups({ [note.pageId]: [note.path] })), copy);
		expect(row, "precondition: listed under its note").toMatchObject({ pageId: note.pageId, readable: true });
		expect(rowLine(row)).not.toContain(DELETED);
		expect(showsTime(row), "its time is on the right").toBe(true);
	});

	it("the press's copy, put back onto an empty open note, asks no deleted-ink question", async () => {
		const mod = await requireReplace();
		const disk = new PressDisk();
		const note = await noteWithInk(disk, ["a-1", "a-2"]);
		const copy = await pressThenUndo(note);
		const r = rig(disk, F, () => Date.now(), { notes: { M: ["M.md"] }, open: { path: "M.md", pageId: "M" }, answer: false });
		const row = rowFor(await runFind(disk, FOLDERS, r.look), copy);
		await mod.replaceRow(row, r.host);
		for (const q of r.asked) expect(q).not.toContain(DELETED);
	});
});

const TB = (id: string) => ({ id, x: 1, y: 1, width: 100, z: 1 });
const PIC = (id: string) => ({ id, x: 1, y: 50, width: 40, height: 40, z: 2 });
const COPY = `${T}/Q-4000-wipe.json`;

/** A disk whose calls on one path throw. */
function throwingOn(path: string, call: "read" | "exists"): PressDisk {
	const disk = new PressDisk();
	const real = disk[call].bind(disk) as (p: string) => Promise<never>;
	disk[call] = (async (p: string) => {
		if (p === path) throw new Error(`EIO ${p}`);
		return real(p);
	}) as never;
	return disk;
}

describe("a Delete all copy reads as a delete only when ink in it is gone from its page", () => {
	const gone: [string, Record<string, string>][] = [
		["there is no live file for its page", {}],
		["a stroke in it is not on its page", { [`${F}/Q.json`]: pageText("Q", ["q1"]) }],
		["a text box in it is not on its page", { [`${F}/Q.json`]: pageText("Q", ["q1"]) }],
		["a picture in it is not on its page", { [`${F}/Q.json`]: pageText("Q", ["q1"]) }],
		["its page holds a text box, not a stroke, by that id", { [`${F}/Q.json`]: pageText("Q", ["q1"], { textBoxes: [TB("q2")] }) }],
	];
	const copies: Record<string, string> = {
		"there is no live file for its page": pageText("Q", ["q1"]),
		"a stroke in it is not on its page": pageText("Q", ["q1", "q2"]),
		"a text box in it is not on its page": pageText("Q", ["q1"], { textBoxes: [TB("t1")] }),
		"a picture in it is not on its page": pageText("Q", ["q1"], { images: [PIC("i1")] }),
		"its page holds a text box, not a stroke, by that id": pageText("Q", ["q1", "q2"]),
	};
	it.each(gone)("a delete when %s", async (why, live) => {
		const disk = new PressDisk();
		for (const [p, text] of Object.entries(live)) disk.externalWrite(p, text);
		disk.externalWrite(COPY, copies[why]!);
		const row = rowFor(await runFind(disk, FOLDERS, lookups({ Q: ["Q.md"] })), COPY);
		expect(row, "precondition: listed and read").toMatchObject({ pageId: "Q", readable: true });
		expect(rowLine(row)).toContain(DELETED);
		expect(showsTime(row), "its time is in its line").toBe(false);
	});

	const kept: [string, () => PressDisk, Record<string, string>][] = [
		["every stroke, text box and picture in it is on its page, with more besides", () => new PressDisk(), { [`${F}/Q.json`]: pageText("Q", ["q1", "q9"], { textBoxes: [TB("t1"), TB("t9")], images: [PIC("i1")] }) }],
		["its ink is on its page in the other ink folder", () => new PressDisk(), { [`handwriting/Q.json`]: pageText("Q", ["q1"], { textBoxes: [TB("t1")], images: [PIC("i1")] }) }],
		["its ink is split between its page's live files in both ink folders", () => new PressDisk(), { [`${F}/Q.json`]: pageText("Q", ["q1"], { textBoxes: [TB("t1")] }), [`handwriting/Q.json`]: pageText("Q", [], { images: [PIC("i1")] }) }],
		["the read of its page's live file throws", () => throwingOn(`${F}/Q.json`, "read"), { [`${F}/Q.json`]: pageText("Q", []) }],
		["asking whether its page's live file is there throws", () => throwingOn(`${F}/Q.json`, "exists"), {}],
		["its page's live file is not a whole page", () => new PressDisk(), { [`${F}/Q.json`]: "{not a page" }],
	];
	it.each(kept)("a plain row when %s", async (_why, make, live) => {
		const disk = make();
		for (const [p, text] of Object.entries(live)) disk.externalWrite(p, text);
		disk.externalWrite(COPY, pageText("Q", ["q1"], { textBoxes: [TB("t1")], images: [PIC("i1")] }));
		const row = rowFor(await runFind(disk, FOLDERS, lookups({ Q: ["Q.md"] })), COPY);
		expect(row, "precondition: listed and read").toMatchObject({ pageId: "Q", readable: true });
		expect(rowLine(row)).not.toContain(DELETED);
		expect(showsTime(row), "its time is on the right").toBe(true);
	});

	it("the question follows the row: a read that throws asks nothing, no live file asks his line", async () => {
		const mod = await requireReplace();
		const plain = throwingOn(`${F}/Q.json`, "read");
		plain.externalWrite(`${F}/Q.json`, pageText("Q", []));
		plain.externalWrite(COPY, pageText("Q", ["q1"]));
		const r1 = rig(plain, F, () => Date.now(), { notes: { M: ["M.md"] }, open: { path: "M.md", pageId: "M" }, answer: false });
		await mod.replaceRow(rowFor(await runFind(plain, FOLDERS, r1.look), COPY), r1.host);
		expect(r1.asked).toEqual([]);
		const gone = new PressDisk();
		gone.externalWrite(COPY, pageText("Q", ["q1"]));
		const r2 = rig(gone, F, () => Date.now(), { notes: { M: ["M.md"] }, open: { path: "M.md", pageId: "M" }, answer: false });
		const row = rowFor(await runFind(gone, FOLDERS, r2.look), COPY);
		await mod.replaceRow(row, r2.host);
		expect(r2.asked).toEqual([deletedAskText(row.date, "M")]);
	});
});

describe("a copy that holds nothing", () => {
	it("a Delete all copy with no stroke, text box or picture, its note empty now, is no row", async () => {
		const disk = new PressDisk();
		disk.externalWrite(`${F}/Q.json`, pageText("Q", []));
		disk.externalWrite(`${T}/Q-4000-wipe.json`, pageText("Q", []));
		const result = await runFind(disk, FOLDERS, lookups({ Q: ["Q.md"] }));
		expect(result.rows.map((r) => r.path)).toEqual([]);
	});

	it("a Delete all copy with no stroke, text box or picture, and no live file for its page, is no row", async () => {
		const disk = new PressDisk();
		disk.externalWrite(`${T}/Q-4000-wipe.json`, pageText("Q", []));
		const result = await runFind(disk, FOLDERS, lookups({ Q: ["Q.md"] }));
		expect(result.rows.map((r) => r.path)).toEqual([]);
	});
});
