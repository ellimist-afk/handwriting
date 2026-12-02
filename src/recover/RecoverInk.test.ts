// Recover on a found note row: a new note with a new id holds the row's ink, and nothing that exists is written.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PageStore } from "../persistence/PageStore";
import { installFakeWindow } from "../../test/routerHarness";
import { ListingAdapter, pageText, rowFor, runFind, type FoundRow } from "../../test/recover/findHarness";
import { idLineIn, recoverRig, requireRecover, type RecoverRig, type RecoverRigOptions } from "../../test/recover/recoverHarness";

const F = ".handwriting";
const T = `${F}/trash`;
const FOLDERS = [F, "handwriting"];
const NOW = 9000;
const NOTE_A = "---\nhandwriting-page-id: X\n---\nnew words\n";
const CHANGED = "Ink has changed since you opened the list. Close and re-open the list to update.";
const LOADING = "Obsidian is still loading your notes. Try again in a moment.";
const MOVING = "This ink is still being moved. Try again in a moment.";
const NOT_FINISHED = "New note did not finish. Close and re-open the list to try again.";
const NOV_24 = new Date(2026, 10, 24, 12).getTime();

/** The row's day as the name writes it: its local year, month and day. */
function dayName(ms: number): string {
	const d = new Date(ms);
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
const BOX = { id: "t1", x: 1, y: 1, width: 100, z: 1 };
const PICTURE = { id: "i1", x: 1, y: 50, width: 40, height: 40, z: 2 };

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

function disk(files: Record<string, string> = {}): ListingAdapter {
	const d = new ListingAdapter();
	d.dirs.add(F);
	d.dirs.add(T);
	for (const [p, text] of Object.entries(files)) d.externalWrite(p, text);
	return d;
}

const rigOn = (d: ListingAdapter, opts: RecoverRigOptions = {}): RecoverRig => recoverRig(d, F, () => NOW, opts);

/** The list's row for a path, as the list gives it. */
async function listRow(r: RecoverRig, path: string): Promise<FoundRow> {
	return rowFor(await runFind(r.disk, FOLDERS, r.host.lookups), path);
}

/** The stroke ids a fresh store loads for the id, as a restart would. */
async function strokesAfterRestart(d: ListingAdapter, id: string): Promise<string[]> {
	const fresh = new PageStore({ vault: { adapter: d } }, F, () => NOW + 1000);
	const loaded = await fresh.load(id);
	return (loaded?.data.strokes ?? []).map((s) => s.id);
}

/** Every file with its time and bytes. */
const filesOf = (d: ListingAdapter): Map<string, string> => new Map([...d.files].map(([p, t]) => [p, `${d.mtimes.get(p)} ${t}`]));

/** Log lines since `at` that name a path that was there before. */
const touched = (d: ListingAdapter, at: number, before: Map<string, string>): string[] => d.log.slice(at).filter((l) => l.split(" ").some((w) => before.has(w)));

/** A note holding new ink, and a trash copy of the ink it lost. */
function lostInk(extra: Parameters<typeof pageText>[2] = {}): { d: ListingAdapter; src: string } {
	const src = `${T}/X-5000.json`;
	const d = disk({ "A.md": NOTE_A, [`${F}/X.json`]: pageText("X", ["new1"]), [src]: pageText("X", ["a", "b"], extra) });
	return { d, src };
}

/** The cell's checks that no note was made and nothing on the disk changed. */
function nothingMade(r: RecoverRig, before: Map<string, string>, at: number): void {
	expect(r.disk.log.slice(at), "nothing written, renamed or deleted").toEqual([]);
	expect(filesOf(r.disk), "the disk is as it was").toEqual(before);
	expect(r.calls, "no note made").toEqual([]);
}

describe("Recover: a new note holds the row's ink", () => {
	it("R1 a trash copy of ink lost from a note that now holds new ink: one new note with one id line, the row's strokes under its new id after a restart, the old note, its ink file and the row's file byte-same, nothing asked", async () => {
		const mod = await requireRecover();
		const { d, src } = lostInk();
		const r = rigOn(d, { notes: { X: ["A.md"] }, ids: ["page-r1"] });
		const asked = vi.fn(async () => true);
		Object.assign(r.host, { confirm: asked });
		const row = await listRow(r, src);
		expect(row, "precondition: a note row the list can put back").toMatchObject({ kind: "trash", notes: ["A.md"], canPutBack: true, pdf: false, presentation: false });
		const before = filesOf(d);
		const at = d.log.length;
		const result = await mod.recoverRow(row, r.host);
		expect(result).toEqual({ recovered: true, path: "A.recover.md", pageId: "page-r1", line: null });
		const note = d.files.get("A.recover.md") ?? "";
		expect(note.match(/^handwriting-page-id:/gm) ?? [], "exactly one id line").toHaveLength(1);
		expect(idLineIn(note), "the new note's id, never the row's").toBe("page-r1");
		expect(await strokesAfterRestart(d, "page-r1"), "the row's strokes under the new id after a restart").toEqual(["a", "b"]);
		expect(await strokesAfterRestart(d, "X"), "the old note's ink after a restart").toEqual(["new1"]);
		for (const [p, was] of before) expect(filesOf(d).get(p), `${p} byte-same`).toBe(was);
		expect(touched(d, at, before), "no call touched a file that was there").toEqual([]);
		const newInk = await r.store.resolvePath("page-r1");
		expect([...d.files.keys()].filter((p) => !before.has(p)).sort(), "only the new note and its ink file are new").toEqual(["A.recover.md", newInk].sort());
		expect(r.opened, "the new note is opened").toEqual(["A.recover.md"]);
		expect(r.folderAsks, "the folder asked with the old note's path").toEqual(["A.md"]);
		expect(asked, "nothing asked").not.toHaveBeenCalled();
	});

	it("the id line is written before the ink file, and the note opens only after its id reads", async () => {
		const mod = await requireRecover();
		const { d, src } = lostInk();
		const r = rigOn(d, { notes: { X: ["A.md"] }, ids: ["page-r1"] });
		const row = await listRow(r, src);
		await mod.recoverRow(row, r.host);
		expect(r.calls).toEqual(["create A.recover.md", "claim A.recover.md", "save page-r1", "idReads A.recover.md", "open A.recover.md"]);
	});

	it("R2 a row whose note is gone, a live-named file and a trash copy: the same, on a note named Untitled with the row's day", async () => {
		const mod = await requireRecover();
		for (const src of [`${F}/U.json`, `${T}/U-${NOV_24}.json`]) {
			const d = disk({ [src]: pageText("U", ["u1", "u2"]) });
			d.setMtime(src, NOV_24);
			const r = rigOn(d, { ids: ["page-r2"] });
			const row = await listRow(r, src);
			expect(row, `precondition: ${src} has no note`).toMatchObject({ notes: [], canPutBack: true });
			const name = `Untitled ${dayName(row.date)}.recover.md`;
			const before = filesOf(d);
			const at = d.log.length;
			const result = await mod.recoverRow(row, r.host);
			expect(result, src).toEqual({ recovered: true, path: name, pageId: "page-r2", line: null });
			expect(idLineIn(d.files.get(name) ?? ""), src).toBe("page-r2");
			expect(await strokesAfterRestart(d, "page-r2"), src).toEqual(["u1", "u2"]);
			for (const [p, was] of before) expect(filesOf(d).get(p), `${p} byte-same`).toBe(was);
			expect(touched(d, at, before), src).toEqual([]);
			expect(r.folderAsks, `${src}: no old note to ask with`).toEqual([null]);
		}
	});

	it("a row with no old note on the day its line shows: Untitled 2026-11-24.recover", async () => {
		const mod = await requireRecover();
		const src = `${F}/U.json`;
		const d = disk({ [src]: pageText("U", ["u1"]) });
		d.setMtime(src, NOV_24);
		const r = rigOn(d, { ids: ["page-day"] });
		const row = await listRow(r, src);
		expect(row.date, "precondition: the row's day is its file's").toBe(NOV_24);
		expect(await mod.recoverRow(row, r.host)).toEqual({ recovered: true, path: "Untitled 2026-11-24.recover.md", pageId: "page-day", line: null });
	});

	it("R3 the name taken, then taken twice: the name, a dash and the first free number from 2, in the folder Obsidian gives; two presses make two notes with two ids", async () => {
		const mod = await requireRecover();
		const { d, src } = lostInk();
		d.externalWrite("Inbox/A.recover.md", "mine\n");
		const r = rigOn(d, { notes: { X: ["A.md"] }, folder: "Inbox", ids: ["page-r3a", "page-r3b"] });
		const row = await listRow(r, src);
		const first = await mod.recoverRow(row, r.host);
		const second = await mod.recoverRow(row, r.host);
		expect(first).toEqual({ recovered: true, path: "Inbox/A.recover-2.md", pageId: "page-r3a", line: null });
		expect(second).toEqual({ recovered: true, path: "Inbox/A.recover-3.md", pageId: "page-r3b", line: null });
		expect(d.files.get("Inbox/A.recover.md"), "the note that had the name").toBe("mine\n");
		expect(await strokesAfterRestart(d, "page-r3a")).toEqual(["a", "b"]);
		expect(await strokesAfterRestart(d, "page-r3b")).toEqual(["a", "b"]);
		expect(r.folderAsks, "each folder ask with the old note's path").toEqual(["A.md", "A.md"]);
	});

	it("an old note named with a dot, in a folder: its whole name before .md, then .recover", async () => {
		const mod = await requireRecover();
		const src = `${T}/X-5000.json`;
		const d = disk({ "Class/v1.2 notes.md": NOTE_A, [`${F}/X.json`]: pageText("X", ["new1"]), [src]: pageText("X", ["a"]) });
		const r = rigOn(d, { notes: { X: ["Class/v1.2 notes.md"] }, folder: "Class", ids: ["page-dot"] });
		const row = await listRow(r, src);
		expect(await mod.recoverRow(row, r.host)).toEqual({ recovered: true, path: "Class/v1.2 notes.recover.md", pageId: "page-dot", line: null });
		expect(r.folderAsks).toEqual(["Class/v1.2 notes.md"]);
	});

	it("R4 the row's file changed or gone since the list: the changed words, no note made", async () => {
		const mod = await requireRecover();
		for (const change of ["rewritten", "gone"] as const) {
			const { d, src } = lostInk();
			const r = rigOn(d, { notes: { X: ["A.md"] } });
			const row = await listRow(r, src);
			if (change === "rewritten") d.externalWrite(src, pageText("X", ["a", "b", "c"]));
			else d.files.delete(src);
			const before = filesOf(d);
			const at = d.log.length;
			expect(await mod.recoverRow(row, r.host), change).toEqual({ recovered: false, reason: CHANGED });
			nothingMade(r, before, at);
		}
	});

	it("R5 the census not ready, a source in a wait, a live source in a save: their words, no note made; a trash copy whose note is saving is not held", async () => {
		const mod = await requireRecover();
		const cases: Array<[string, string, (r: RecoverRig, pending: Record<string, "busy" | "wait">) => void, string]> = [
			["census", `${T}/X-5000.json`, (r) => (r.host.lookups.censusReady = false), LOADING],
			["wait", `${T}/X-5000.json`, (_r, p) => (p.X = "wait"), MOVING],
			["live save", `${F}/U.json`, (_r, p) => (p.U = "busy"), MOVING],
		];
		for (const [name, src, hold, words] of cases) {
			const d = disk({ "A.md": NOTE_A, [`${F}/X.json`]: pageText("X", ["new1"]), [`${T}/X-5000.json`]: pageText("X", ["a"]), [`${F}/U.json`]: pageText("U", ["u1"]) });
			const pending: Record<string, "busy" | "wait"> = {};
			const r = rigOn(d, { notes: { X: ["A.md"] }, pending });
			const row = await listRow(r, src);
			hold(r, pending);
			const before = filesOf(d);
			const at = d.log.length;
			expect(await mod.recoverRow(row, r.host), name).toEqual({ recovered: false, reason: words });
			nothingMade(r, before, at);
		}
		const { d, src } = lostInk();
		const pending: Record<string, "busy" | "wait"> = {};
		const r = rigOn(d, { notes: { X: ["A.md"] }, pending, ids: ["page-r5"] });
		const row = await listRow(r, src);
		pending.X = "busy";
		expect(await mod.recoverRow(row, r.host), "the control: a save on the note does not hold its trash copy").toMatchObject({ recovered: true, pageId: "page-r5" });
	});

	it("R6 the id line not written as ours, or the ink file's write failing: the did-not-finish line, no ink file, nothing deleted", async () => {
		const mod = await requireRecover();
		const endings: Array<[string, RecoverRigOptions]> = [
			["another id in the file", { claim: async () => ({ pageId: "Z" }) }],
			["a newer format", { claim: async (_p, id) => ({ pageId: id, futureVersion: 9 }) }],
			["the claim throws", { claim: async () => Promise.reject(new Error("vault.process failed")) }],
			["the ink write fails", { failSave: true }],
		];
		for (const [name, opts] of endings) {
			const { d, src } = lostInk();
			const r = rigOn(d, { notes: { X: ["A.md"] }, ids: ["page-r6"], ...opts });
			const row = await listRow(r, src);
			const before = filesOf(d);
			const at = d.log.length;
			expect(await mod.recoverRow(row, r.host), name).toEqual({ recovered: false, reason: NOT_FINISHED });
			const inkFiles = [...d.files.keys()].filter((p) => p.endsWith(".json") && !before.has(p));
			expect(inkFiles, `${name}: no ink file`).toEqual([]);
			expect(d.log.slice(at).filter((l) => l.startsWith("remove")), `${name}: nothing deleted`).toEqual([]);
			expect(d.files.has("A.recover.md"), `${name}: the note made stays`).toBe(true);
			for (const [p, was] of before) expect(filesOf(d).get(p), `${name}: ${p} byte-same`).toBe(was);
			expect(r.opened, `${name}: not opened`).toEqual([]);
		}
		const { d, src } = lostInk();
		const r = rigOn(d, { notes: { X: ["A.md"] } });
		r.host.createNote = async () => Promise.reject(new Error("the folder is gone"));
		const row = await listRow(r, src);
		expect(await mod.recoverRow(row, r.host), "the note not made").toEqual({ recovered: false, reason: NOT_FINISHED });
	});

	it("R7 the id not read within the bound: the ink is on the note, the note is not opened, and the line names it", async () => {
		const mod = await requireRecover();
		const { d, src } = lostInk();
		const r = rigOn(d, { notes: { X: ["A.md"] }, ids: ["page-r7"], idReads: false });
		const row = await listRow(r, src);
		const result = await mod.recoverRow(row, r.host);
		expect(result).toEqual({ recovered: true, path: "A.recover.md", pageId: "page-r7", line: "Your ink is in a new note, A.recover." });
		expect(r.bounds, "the wait's bound").toEqual([5000]);
		expect(r.opened).toEqual([]);
		expect(await strokesAfterRestart(d, "page-r7")).toEqual(["a", "b"]);
	});

	it("R9 text boxes and pictures on the row's page are on the new note's page as written", async () => {
		const mod = await requireRecover();
		const { d, src } = lostInk({ textBoxes: [BOX], images: [PICTURE] });
		const r = rigOn(d, { notes: { X: ["A.md"] }, ids: ["page-r9"] });
		const row = await listRow(r, src);
		await mod.recoverRow(row, r.host);
		const was = JSON.parse(d.files.get(src) ?? "{}") as { textBoxes?: unknown[]; images?: unknown[] };
		const now = JSON.parse(d.files.get(await r.store.resolvePath("page-r9")) ?? "{}") as { textBoxes?: unknown[]; images?: unknown[] };
		expect(now.textBoxes, "the text boxes").toEqual(was.textBoxes);
		expect(now.images, "the pictures").toEqual(was.images);
		expect(now.textBoxes, "precondition: the row had a text box").toHaveLength(1);
	});

	it("R8 the button's test: a note row that can be put back; never PDF or slides ink", async () => {
		const mod = await requireRecover();
		const note = { canPutBack: true, pdf: false, presentation: false } as FoundRow;
		expect(mod.canRecover(note)).toBe(true);
		expect(mod.canRecover({ ...note, pdf: true })).toBe(false);
		expect(mod.canRecover({ ...note, presentation: true })).toBe(false);
		expect(mod.canRecover({ ...note, canPutBack: false })).toBe(false);
	});

	it("New note's words, each as given", async () => {
		const mod = await requireRecover();
		expect({ ...mod.RECOVER_WORDS }).toEqual({
			newNote: "New note",
			ending: ".recover",
			untitled: "Untitled",
			notOpened: "Your ink is in a new note, {name}.",
			notFinished: "New note did not finish. Close and re-open the list to try again.",
		});
		expect(mod.notOpenedLine("Lecture 3.recover-2")).toBe("Your ink is in a new note, Lecture 3.recover-2.");
	});
});
