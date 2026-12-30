import { TFile } from "obsidian";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { copySavePending } from "../inline/InlineInkStorePersist";
import { inlineInk } from "../inline/InkOverlay";
import { parseMarkdownPage } from "../model/MarkdownPage";
import { parsePage } from "../model/PageData";
import { gate } from "../persistence/FakeAdapter";
import { PageStore } from "../persistence/PageStore";
import { findInkOffPage } from "../recover/FindInk";
import { findInkLookups } from "../recover/FindInkModal";
import { A, B, SHARED, pastEveryTimer, rig, setUpRig, tearDownRig, type Rig } from "./blockDuplicateMoveRig.test.util";

const C = "Original 2.md";
const SHARED_FILE = `.handwriting/${SHARED}.json`;
const SAVES_AGAIN = "Ink on this note saves again";
const ENDS = ["quit", "unload", "hide"] as const;

beforeEach(() => {
	setUpRig();
	vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
	inlineInk.handleDelete(C);
	tearDownRig();
});

interface Copy {
	r: Rig;
	told: string[];
	idWrites: { asked: number; work: boolean };
	draw: (id: string, at: number, path?: string) => InkStroke | false;
	refuse: () => void;
	repair: Promise<unknown>;
	clone: () => string;
}

function vaultOf(paths: string[]): Rig {
	const r = rig(paths);
	const files = new Map<string, TFile>();
	const file = (p: string): TFile | null => {
		if (!r.texts.has(p)) return null;
		if (!files.has(p)) files.set(p, Object.assign(new TFile(), { path: p, name: p, basename: p.slice(0, -3), extension: "md" }));
		return files.get(p)!;
	};
	const vault = r.plugin.app.vault;
	vault.getFileByPath = vault.getAbstractFileByPath = file;
	vault.getFiles = vault.getMarkdownFiles = () => [...r.texts.keys()].map((p) => file(p)!);
	vault.read = vault.cachedRead;
	r.plugin.pendingRecycle = new Map();
	return r;
}

async function copyUnderRepair(paths = [A, B], originalOpen = true): Promise<Copy> {
	const r = vaultOf(paths);
	const vault = r.plugin.app.vault, write = vault.process;
	const told: string[] = [];
	(inlineInk as unknown as { host: { notify: (m: string) => void } }).host.notify = (m) => void told.push(m);
	const sample = parsePage(r.fake.files.get(SHARED_FILE)!, SHARED).data.strokes[0]!;
	const idWrites = { asked: 0, work: false };
	let refuse!: () => void;
	const first = new Promise<void>((_, fail) => { refuse = () => fail(new Error("id write refused")); });
	vault.process = async (f: TFile, change: (data: string) => string) => {
		idWrites.asked++;
		if (idWrites.asked === 1) await first;
		if (!idWrites.work) throw new Error("id write refused");
		return write(f, change);
	};
	r.plugin.pageIds.register(A, SHARED);
	if (originalOpen) await inlineInk.ensureLoaded(A);
	await inlineInk.ensureLoaded(B);
	const cloning = vi.spyOn(r.plugin.store, "clone");
	const repair = r.plugin.resolveDuplicate(B, SHARED, A).then(() => "done", (err: Error) => err.message);
	await vi.advanceTimersByTimeAsync(100);
	expect(idWrites.asked, "precondition: the repair waits for its id write").toBe(1);
	const draw = (id: string, at: number, path = B): InkStroke | false => {
		const points = sample.points.map((p) => ({ ...p, x: p.x + at }));
		const stroke = { ...sample, id, points, bbox: computeBBox(points, sample.width * 2) };
		inlineInk.commitGesture(path, [stroke]);
		return inlineInk.strokes(path).some((s) => s.id === id) ? stroke : false;
	};
	return { r, told, idWrites, draw, refuse, repair, clone: () => String(cloning.mock.calls[0]![1]) };
}

async function lockedCopy(paths = [A, B], originalOpen = true): Promise<Copy & { waiting: InkStroke }> {
	const copy = await copyUnderRepair(paths, originalOpen);
	const waiting = copy.draw("waiting", 30) as InkStroke;
	expect(waiting).toBeTruthy();
	copy.refuse();
	expect(await copy.repair).toBe("id write refused");
	await pastEveryTimer();
	expect(inlineInk.isDuplicateLocked(B), "precondition: the copy is locked").toBe(true);
	expect(copy.r.onDisk(copy.clone()), "precondition: the clone holds the stroke").toEqual(["orig", "waiting"]);
	expect(copy.r.onDisk(SHARED)).toEqual(["orig"]);
	return { ...copy, waiting };
}

async function deleteNote(r: Rig, path: string): Promise<void> {
	const old = r.plugin.app.vault.getFileByPath(path);
	r.texts.delete(path);
	await r.plugin.onFileDeleted(old);
	inlineInk.handleDelete(path);
}

async function editIdLine(r: Rig, path: string, to: string | null): Promise<void> {
	const line = `handwriting-page-id: ${SHARED}\n`;
	expect(r.texts.get(path)).toContain(line);
	r.texts.set(path, r.texts.get(path)!.replace(line, to === null ? "" : `handwriting-page-id: ${to}\n`));
	r.plugin.checkPageIdentity(path);
	await pastEveryTimer();
}

async function endSession(r: Rig, end: (typeof ENDS)[number]): Promise<void> {
	if (end === "unload") await r.plugin.finishPersistence();
	else if (end === "quit") {
		const tasks: Array<() => Promise<void>> = [];
		r.plugin.flushOnQuit({ add: (task: () => Promise<void>) => tasks.push(task) });
		await Promise.all(tasks.map((task) => task()));
	} else {
		r.plugin.flushOnHide();
		await vi.advanceTimersByTimeAsync(100);
	}
}

const idOf = (r: Rig, path: string): string | undefined => parseMarkdownPage(r.texts.get(path)!).pageId;

async function reopened(r: Rig, path = B): Promise<InkStroke[]> {
	const read = await new PageStore({ vault: { adapter: r.fake } } as never).load(idOf(r, path)!);
	expect(read?.damaged).toBeFalsy();
	return read!.data.strokes;
}

async function savedInItsOwnFile(r: Rig, strokes: InkStroke[]): Promise<void> {
	expect(idOf(r, B)).toBe(SHARED);
	const found = await reopened(r);
	expect(found.map((s) => s.id)).toEqual(["orig", ...strokes.map((s) => s.id)]);
	expect(found.slice(1).map((s) => s.points)).toEqual(strokes.map((s) => s.points));
	expect(r.plugin.store.hasAnyQueuedWrite()).toBe(false);
	expect(copySavePending(inlineInk)).toBe(false);
}

const inkFiles = (r: Rig, id: string): string[] => [...r.fake.files].filter(([p, t]) => p.endsWith(".json") && t.includes(`"${id}"`)).map(([p]) => p);

const ROADS: Record<string, { notes?: string[]; free: (r: Rig) => Promise<void> }> = {
	"the original is deleted": { free: (r) => deleteNote(r, A) },
	"the original's id line is taken off": { free: (r) => editIdLine(r, A, null) },
	"the original's id line gets another id": { free: (r) => editIdLine(r, A, "own-id") },
	"the original is deleted, then a third note's id line is taken off": {
		notes: [A, B, C],
		free: async (r) => {
			await deleteNote(r, A);
			await pastEveryTimer();
			expect(inlineInk.isDuplicateLocked(B), "two notes still carry the id").toBe(true);
			await editIdLine(r, C, null);
		},
	},
};

for (const end of ENDS) {
	describe(`a copy whose lock lifts, then ${end}`, () => {
		it.each(Object.keys(ROADS))("saves the stroke that waited and the next one when %s", async (road) => {
			const { r, told, draw, waiting } = await lockedCopy(ROADS[road]!.notes);
			await ROADS[road]!.free(r);
			await pastEveryTimer();
			expect(inlineInk.isDuplicateLocked(B)).toBe(false);
			expect(told.filter((m) => m.includes(SAVES_AGAIN))).toHaveLength(1);
			const later = draw("later", 60) as InkStroke;
			expect(later).toBeTruthy();
			await endSession(r, end);
			await savedInItsOwnFile(r, [waiting, later]);
		});

		it.each(Object.keys(ROADS))("saves the stroke that waited with no stroke after it when %s", async (road) => {
			const { r, waiting } = await lockedCopy(ROADS[road]!.notes);
			await ROADS[road]!.free(r);
			await pastEveryTimer();
			await endSession(r, end);
			await savedInItsOwnFile(r, [waiting]);
			expect(inkFiles(r, "waiting"), "the note's file and the clone").toHaveLength(2);
		});

		it.each(["after the write", "during the write", "never"])("saves every stroke when the original is deleted while the clone is being written, the next stroke drawn %s", async (when) => {
			const { r, told, draw, refuse, repair } = await copyUnderRepair();
			const strokes = [draw("waiting", 30) as InkStroke];
			const held = gate(), attempts = r.fake.writeAttempts;
			r.fake.writeGate = held.promise;
			refuse();
			await vi.advanceTimersByTimeAsync(50);
			expect(r.fake.writeAttempts, "precondition: the clone is being written").toBeGreaterThan(attempts);
			expect(inlineInk.isDuplicateLocked(B)).toBe(true);
			await deleteNote(r, A);
			await vi.advanceTimersByTimeAsync(50);
			if (when === "during the write") strokes.push(draw("later", 60) as InkStroke);
			r.fake.writeGate = null;
			held.release();
			expect(await repair).toBe("id write refused");
			await pastEveryTimer();
			expect(inlineInk.isDuplicateLocked(B)).toBe(false);
			expect(told.filter((m) => m.includes(SAVES_AGAIN))).toHaveLength(1);
			if (when === "after the write") strokes.push(draw("later", 60) as InkStroke);
			await endSession(r, end);
			await savedInItsOwnFile(r, strokes);
		});

		it("saves both strokes when the note was opened again before, and its id write failed again", async () => {
			const { r, idWrites, draw, waiting } = await lockedCopy();
			await inlineInk.ensureLoaded(B, true);
			await pastEveryTimer();
			expect(idWrites.asked, "precondition: the id write was tried again").toBe(2);
			expect(inlineInk.isDuplicateLocked(B)).toBe(true);
			await deleteNote(r, A);
			await pastEveryTimer();
			const later = draw("later", 60) as InkStroke;
			await endSession(r, end);
			await savedInItsOwnFile(r, [waiting, later]);
		});

		it("saves both strokes when the note was locked again while its file was read, then freed", async () => {
			const { r, draw, waiting } = await lockedCopy();
			const read = gate();
			r.fake.readGate = read.promise;
			await deleteNote(r, A);
			await vi.advanceTimersByTimeAsync(50);
			inlineInk.markDuplicateLocked(B, "Another copy.md");
			expect(inlineInk.isDuplicateLocked(B)).toBe(true);
			inlineInk.clearDuplicateLock(B);
			r.fake.readGate = null;
			read.release();
			await pastEveryTimer();
			expect(inlineInk.isDuplicateLocked(B)).toBe(false);
			const later = draw("later", 60) as InkStroke;
			await endSession(r, end);
			await savedInItsOwnFile(r, [waiting, later]);
		});

		it("keeps both strokes in a file when the shared ink file no longer reads as the lock lifts", async () => {
			const { r, draw } = await lockedCopy();
			r.fake.externalWrite(SHARED_FILE, "{broken");
			await deleteNote(r, A);
			await pastEveryTimer();
			expect(draw("later", 60)).toBeTruthy();
			await endSession(r, end);
			expect(r.fake.files.get(SHARED_FILE), "a file that does not read is not written over").toBe("{broken");
			expect(inkFiles(r, "later"), "a page of its own that Recover ink lists").toHaveLength(1);
			expect(r.fake.files.get(inkFiles(r, "later")[0]!)).toContain('"waiting"');
		});
	});

	describe(`as before, then ${end}`, () => {
		it("a copy whose id write works when the note is opened again keeps its ink under its own id, also once the original goes", async () => {
			const { r, idWrites, draw, waiting, clone } = await lockedCopy();
			idWrites.work = true;
			await inlineInk.ensureLoaded(B, true);
			await pastEveryTimer();
			expect(idOf(r, B)).toBe(clone());
			expect(inlineInk.isDuplicateLocked(B)).toBe(false);
			await deleteNote(r, A);
			const later = draw("later", 60) as InkStroke;
			await endSession(r, end);
			expect((await reopened(r)).map((s) => s.id)).toEqual(["orig", waiting.id, later.id]);
		});

		it("a copy whose original stays is still locked, and its stroke stays in the clone", async () => {
			const { r, told, draw, clone } = await lockedCopy();
			const original = r.fake.files.get(SHARED_FILE);
			expect(draw("later", 60)).toBe(false);
			await endSession(r, end);
			await pastEveryTimer();
			expect(inlineInk.isDuplicateLocked(B)).toBe(true);
			expect(told.filter((m) => m.includes(SAVES_AGAIN))).toEqual([]);
			expect(r.onDisk(clone())).toEqual(["orig", "waiting"]);
			expect(r.fake.files.get(SHARED_FILE)).toBe(original);
			expect(inkFiles(r, "waiting")).toHaveLength(1);
		});

		it("a copy whose own id line is taken off gets a new id with its own strokes", async () => {
			const { r, idWrites, draw, waiting } = await lockedCopy();
			const original = r.fake.files.get(SHARED_FILE);
			idWrites.work = true;
			await editIdLine(r, B, null);
			const later = draw("later", 60) as InkStroke;
			await endSession(r, end);
			expect(idOf(r, B)).toBeTruthy();
			expect(idOf(r, B)).not.toBe(SHARED);
			expect((await reopened(r)).map((s) => s.id)).toEqual([waiting.id, later.id]);
			expect(r.fake.files.get(SHARED_FILE)).toBe(original);
		});

		it("a copy with no stroke before its id write failed saves the next one once the original goes", async () => {
			const { r, draw, refuse, repair } = await copyUnderRepair();
			refuse();
			expect(await repair).toBe("id write refused");
			await pastEveryTimer();
			expect(inlineInk.isDuplicateLocked(B)).toBe(true);
			await deleteNote(r, A);
			await pastEveryTimer();
			const later = draw("later", 60) as InkStroke;
			await endSession(r, end);
			await savedInItsOwnFile(r, [later]);
		});
	});
}

async function typeWord(r: Rig, path = B): Promise<void> {
	r.texts.set(path, r.texts.get(path)! + "word\n");
	r.plugin.checkPageIdentity(path);
	await pastEveryTimer();
}

async function wordWhileNothingReads(): Promise<Copy & { waiting: InkStroke }> {
	const copy = await lockedCopy(), { r, idWrites } = copy;
	const read = r.fake.read, files = new Map(r.fake.files), text = r.texts.get(B)!, asked = idWrites.asked;
	r.fake.read = async (p) => Promise.reject(new Error(`EBUSY ${p}`));
	idWrites.work = true;
	await typeWord(r);
	r.fake.read = read;
	await pastEveryTimer();
	expect(inlineInk.isDuplicateLocked(B), "the copy is still locked").toBe(true);
	expect(r.texts.get(B), "the copy's text").toBe(`${text}word\n`);
	expect(idWrites.asked, "no id was asked for").toBe(asked);
	expect(r.fake.files, "every file").toEqual(files);
	return copy;
}

const fileOf = (id: string): string => `.handwriting/${id}.json`;
const shown = (path: string): string[] => inlineInk.strokes(path).map((s) => s.id);

async function startAgain(r: Rig): Promise<Rig> {
	const paths = [...r.texts.keys()], owners = r.plugin.pageIds.snapshot();
	vi.clearAllTimers();
	for (const p of paths) inlineInk.handleDelete(p);
	const again = vaultOf(paths);
	Object.assign(again.fake, { files: new Map(r.fake.files), mtimes: new Map(r.fake.mtimes) });
	for (const p of paths) again.texts.set(p, r.texts.get(p)!);
	again.plugin.settings.pageOwners = owners;
	again.plugin.buildPageIdIndex();
	await pastEveryTimer();
	return again;
}

async function savedUnderItsOwnId(r: Rig, clone: string, strokes: InkStroke[], path = B): Promise<void> {
	const id = idOf(r, path)!;
	expect(id).toBeTruthy();
	expect(id).not.toBe(SHARED);
	const found = await reopened(r, path);
	expect(found.map((s) => s.id)).toEqual(["orig", ...strokes.map((s) => s.id)]);
	expect(found.slice(1).map((s) => s.points)).toEqual(strokes.map((s) => s.points));
	const holders = strokes.map((s) => inkFiles(r, s.id).filter((p) => p !== fileOf(id)));
	expect(holders.flat().filter((p) => p !== fileOf(clone)), "no third file").toEqual([]);
	expect(inkFiles(r, "later").filter((p) => p !== fileOf(id)), "the stroke after, in no other file").toEqual([]);
	expect(r.plugin.store.hasAnyQueuedWrite()).toBe(false);
	expect(copySavePending(inlineInk)).toBe(false);
	const bytes = r.fake.files.get(fileOf(id));
	const again = await startAgain(r);
	await inlineInk.ensureLoaded(path);
	expect(idOf(again, path)).toBe(id);
	expect(shown(path), "the copy after a new start").toEqual(["orig", ...strokes.map((s) => s.id)]);
	expect(again.fake.files.get(fileOf(id)), "its file after a new start").toBe(bytes);
}

describe("a locked copy whose word came while no ink file could be read, and the app ended by force", () => {
	it("the next start gives the copy the original's ink; the stroke that waited is in the first clone alone, which Ink recovery lists", async () => {
		const { r, waiting, clone } = await wordWhileNothingReads(), first = fileOf(clone());
		const firstBytes = r.fake.files.get(first), before = r.fake.files.get(SHARED_FILE);
		const again = await startAgain(r);
		await inlineInk.ensureLoaded(A);
		await inlineInk.ensureLoaded(B);
		expect(new Set([SHARED, clone(), idOf(again, B)]).size, "a new id").toBe(3);
		expect(inlineInk.isDuplicateLocked(B)).toBe(false);
		expect(shown(B), "the copy").toEqual(["orig"]);
		expect(shown(A), "the original").toEqual(["orig"]);
		expect(again.fake.files.get(SHARED_FILE), "the original's file").toBe(before);
		expect(again.fake.files.get(first), "the first clone").toBe(firstBytes);
		expect(inkFiles(again, waiting.id), "the stroke that waited, in one file").toEqual([first]);
		Object.assign(again.plugin.settings, { boardOwners: {}, boardReleased: {}, partDoneFollows: {} });
		again.plugin.app.loadLocalStorage = () => null;
		Object.assign(again.fake, { list: async (folder: string) => ({ files: [...again.fake.files.keys()].filter((p) => p.slice(0, p.lastIndexOf("/")) === folder), folders: [] }) });
		const list = await findInkOffPage(again.fake as never, again.plugin.store.inkFolders(), findInkLookups(again.plugin));
		expect(list.rows.map((row) => row.path), "Ink recovery").toEqual([first]);
	});
});

for (const end of ENDS) {
	describe(`a locked copy gets an id of its own when a word is typed in it, then ${end}`, () => {
		const ORIGINALS = ["open", "not open", "open and just drawn on"] as const;
		it.each(ORIGINALS.flatMap((original) => ["a stroke after it", "no stroke after it"].map((after) => [original, after] as const)))("the original %s, %s: every stroke is in the copy's file, the first clone and the original's file are as they were", async (original, after) => {
			const { r, idWrites, draw, waiting, clone } = await lockedCopy([A, B], original !== "not open");
			const first = clone(), firstBytes = r.fake.files.get(fileOf(first)), before = r.fake.files.get(SHARED_FILE);
			if (original === "open and just drawn on") expect(draw("own", 90, A)).toBeTruthy();
			idWrites.work = true;
			await typeWord(r);
			expect(inlineInk.isDuplicateLocked(B)).toBe(false);
			expect(idOf(r, B), "another id than the first clone's").not.toBe(first);
			const strokes = [waiting];
			if (after === "a stroke after it") strokes.push(draw("later", 60) as InkStroke);
			await endSession(r, end);
			expect(r.fake.files.get(fileOf(first)), "the first clone").toBe(firstBytes);
			if (original === "open and just drawn on") expect(r.onDisk(SHARED), "the original's file").toEqual(["orig", "own"]);
			else expect(r.fake.files.get(SHARED_FILE), "the original's file").toBe(before);
			if (original !== "not open") expect(shown(A), "the original as shown").toEqual(r.onDisk(SHARED));
			await savedUnderItsOwnId(r, first, strokes);
			await inlineInk.ensureLoaded(A);
			expect(shown(A), "the original after a new start").toEqual(r.onDisk(SHARED));
		});

		it("the id write refused at the first word, and made at the second", async () => {
			const { r, idWrites, draw, waiting, clone } = await lockedCopy();
			await typeWord(r);
			expect(inlineInk.isDuplicateLocked(B), "precondition: refused again").toBe(true);
			idWrites.work = true;
			await typeWord(r);
			const later = draw("later", 60) as InkStroke;
			await endSession(r, end);
			await savedUnderItsOwnId(r, clone(), [waiting, later]);
		});

		it("the word typed while the first clone is being written, and another after it", async () => {
			const { r, idWrites, draw, refuse, repair, clone } = await copyUnderRepair();
			const waiting = draw("waiting", 30) as InkStroke;
			const held = gate(), attempts = r.fake.writeAttempts;
			r.fake.writeGate = held.promise;
			refuse();
			await vi.advanceTimersByTimeAsync(50);
			expect(r.fake.writeAttempts, "precondition: the clone is being written").toBeGreaterThan(attempts);
			idWrites.work = true;
			r.texts.set(B, r.texts.get(B)! + "word\n");
			r.plugin.checkPageIdentity(B);
			await vi.advanceTimersByTimeAsync(50);
			expect(idWrites.asked, "the repair under way is the only one").toBe(1);
			r.fake.writeGate = null;
			held.release();
			await repair;
			await pastEveryTimer();
			await typeWord(r);
			expect(inlineInk.isDuplicateLocked(B)).toBe(false);
			const later = draw("later", 60) as InkStroke;
			await endSession(r, end);
			await savedUnderItsOwnId(r, clone(), [waiting, later]);
		});

		it.each(["the shared file is broken", "the file made for the new id is broken"])("%s at that moment: every stroke is in the copy's file", async (what) => {
			const { r, idWrites, draw, waiting, clone } = await lockedCopy();
			const vault = r.plugin.app.vault, write = vault.process;
			if (what === "the shared file is broken") r.fake.externalWrite(SHARED_FILE, "{broken");
			if (what === "the file made for the new id is broken") {
				const known = new Set(r.fake.files.keys());
				vault.process = async (f: TFile, change: (data: string) => string) => {
					const made = [...r.fake.files.keys()].filter((p) => !known.has(p));
					expect(made, "precondition: one file was made for the new id").toHaveLength(1);
					r.fake.externalWrite(made[0]!, "{broken");
					vault.process = write;
					return write(f, change);
				};
			}
			idWrites.work = true;
			r.texts.set(B, r.texts.get(B)! + "word\n");
			r.plugin.checkPageIdentity(B);
			await vi.advanceTimersByTimeAsync(500);
			await pastEveryTimer();
			expect(inlineInk.isDuplicateLocked(B)).toBe(false);
			const later = draw("later", 60) as InkStroke;
			await endSession(r, end);
			await savedUnderItsOwnId(r, clone(), [waiting, later]);
		});

		it("no ink file can be read at that moment, and a word after it: every stroke is in the copy's file", async () => {
			const { r, draw, waiting, clone } = await wordWhileNothingReads();
			await typeWord(r);
			expect(inlineInk.isDuplicateLocked(B)).toBe(false);
			const later = draw("later", 60) as InkStroke;
			await endSession(r, end);
			await savedUnderItsOwnId(r, clone(), [waiting, later]);
		});

		it("no ink file can be read at that moment, and no word after it: the end gives the copy the first clone, which has every stroke", async () => {
			const { r, waiting, clone } = await wordWhileNothingReads(), before = r.fake.files.get(SHARED_FILE);
			await endSession(r, end);
			await pastEveryTimer();
			expect(idOf(r, B), "the first clone is the copy's file").toBe(clone());
			await savedUnderItsOwnId(r, clone(), [waiting]);
			await inlineInk.ensureLoaded(A);
			expect(shown(A), "the original after a new start").toEqual(["orig"]);
			expect(r.fake.files.get(SHARED_FILE), "the original's file").toBe(before);
			expect(inkFiles(r, waiting.id), "the stroke that waited, in one file").toEqual([fileOf(clone())]);
		});

		it("a third copy is locked with a stroke of its own: it stays so, and gets its own file with its own word", async () => {
			const { r, idWrites, draw, waiting, clone } = await lockedCopy([A, B, C]);
			const before = r.fake.files.get(SHARED_FILE);
			await inlineInk.ensureLoaded(C);
			const made = new Set(r.fake.files.keys());
			const repair = r.plugin.resolveDuplicate(C, SHARED, A).then(() => "done", (err: Error) => err.message);
			const onC = draw("on-c", 45, C) as InkStroke;
			expect(await repair).toBe("id write refused");
			await pastEveryTimer();
			expect(inlineInk.isDuplicateLocked(C), "precondition: the third copy is locked").toBe(true);
			const cloneOfC = [...r.fake.files.keys()].find((p) => !made.has(p))!.slice(".handwriting/".length, -".json".length);
			idWrites.work = true;
			await typeWord(r);
			const later = draw("later", 60) as InkStroke;
			expect(inlineInk.isDuplicateLocked(C), "the third copy is still locked").toBe(true);
			await typeWord(r, C);
			const laterOnC = draw("later-c", 75, C) as InkStroke;
			await endSession(r, end);
			expect(new Set([SHARED, idOf(r, B), idOf(r, C)]).size, "three notes, three ids").toBe(3);
			expect(r.fake.files.get(SHARED_FILE), "the original's file").toBe(before);
			expect((await reopened(r, C)).map((s) => s.id)).toEqual(["orig", onC.id, laterOnC.id]);
			expect(inkFiles(r, laterOnC.id)).toEqual([fileOf(idOf(r, C)!)]);
			expect(inkFiles(r, onC.id).sort()).toEqual([fileOf(cloneOfC), fileOf(idOf(r, C)!)].sort());
			await savedUnderItsOwnId(r, clone(), [waiting, later]);
			await inlineInk.ensureLoaded(C);
			expect(shown(C), "the third copy after a new start").toEqual(["orig", onC.id, laterOnC.id]);
		});

		const WRITES = ["before the clone is written, while it is read", "while the clone is written", "after the clone is written"] as const;
		it.each(WRITES.flatMap((when) => ["the id the copy waited for", "another id"].map((which) => [when, which] as const)))("the id lands %s, and is %s: every stroke is in the copy's file", async (when, which) => {
			const { r, draw, refuse, repair, clone } = await copyUnderRepair();
			const waiting = draw("waiting", 30) as InkStroke;
			await r.plugin.store.clone(SHARED, "another-id");
			const id = which === "another id" ? "another-id" : clone();
			const held = gate(), attempts = r.fake.writeAttempts;
			if (when === WRITES[0]) r.fake.readGate = held.promise;
			if (when === WRITES[1]) r.fake.writeGate = held.promise;
			refuse();
			await vi.advanceTimersByTimeAsync(50);
			expect(inlineInk.isDuplicateLocked(B), "precondition: the copy is locked").toBe(true);
			if (when === WRITES[0]) expect(r.fake.writeAttempts, "precondition: nothing is written yet").toBe(attempts);
			else expect(r.fake.writeAttempts, "precondition: the clone's write has begun").toBeGreaterThan(attempts);
			if (when === WRITES[2]) await pastEveryTimer();
			r.texts.set(B, r.texts.get(B)!.replace(SHARED, id));
			r.plugin.pageIds.register(B, id);
			inlineInk.reassignPage(B, id, A, SHARED);
			await vi.advanceTimersByTimeAsync(50);
			r.fake.readGate = r.fake.writeGate = null;
			held.release();
			await repair;
			await pastEveryTimer();
			expect(inlineInk.isDuplicateLocked(B)).toBe(false);
			const later = draw("later", 60) as InkStroke;
			await endSession(r, end);
			expect(idOf(r, B)).toBe(id);
			await savedUnderItsOwnId(r, clone(), [waiting, later]);
		});

		it("as before, no stroke before the first repair: the next one is in the copy's file", async () => {
			const { r, idWrites, draw, refuse, repair, clone } = await copyUnderRepair();
			refuse();
			expect(await repair).toBe("id write refused");
			await pastEveryTimer();
			expect(inlineInk.isDuplicateLocked(B), "precondition: the copy is locked").toBe(true);
			idWrites.work = true;
			await typeWord(r);
			const later = draw("later", 60) as InkStroke;
			await endSession(r, end);
			await savedUnderItsOwnId(r, clone(), [later]);
		});

		it("as before, the id write refused again: the copy stays locked, and its stroke in the first clone alone", async () => {
			const { r, idWrites, draw, clone } = await lockedCopy();
			const firstBytes = r.fake.files.get(fileOf(clone())), before = r.fake.files.get(SHARED_FILE);
			const asked = idWrites.asked;
			await typeWord(r);
			expect(idWrites.asked, "precondition: the id write was tried again").toBeGreaterThan(asked);
			expect(inlineInk.isDuplicateLocked(B)).toBe(true);
			expect(draw("later", 60)).toBe(false);
			await endSession(r, end);
			expect(idOf(r, B)).toBe(SHARED);
			expect(inkFiles(r, "waiting")).toEqual([fileOf(clone())]);
			expect(r.fake.files.get(fileOf(clone()))).toBe(firstBytes);
			expect(r.fake.files.get(SHARED_FILE)).toBe(before);
		});
	});
}

describe("as before, at a close", () => {
	it.each(["quit", "unload"] as const)("%s writes the copy's own id at the second try, with the stroke that waited", async (end) => {
		const { r, idWrites, waiting, clone } = await lockedCopy();
		const original = r.fake.files.get(SHARED_FILE);
		idWrites.work = true;
		await endSession(r, end);
		await pastEveryTimer();
		expect(idOf(r, B)).toBe(clone());
		expect(await reopened(r)).toEqual([parsePage(original!, SHARED).data.strokes[0], waiting]);
		expect(r.fake.files.get(SHARED_FILE)).toBe(original);
	});
});
