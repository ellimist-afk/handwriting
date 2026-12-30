import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { inlineInk } from "../inline/InkOverlay";
import { closeCopySaves, copySavePending } from "../inline/InlineInkStorePersist";
import { parsePage, serializePage } from "../model/PageData";
import { gate } from "../persistence/FakeAdapter";
import { copySaveHold } from "../persistence/PageIdentity";
import { findInkOffPage } from "../recover/FindInk";
import { canRecover } from "../recover/RecoverInk";
import { ListingAdapter } from "../../test/recover/findHarness";
import { A, B, SHARED, pastEveryTimer, rig, setUpRig, tearDownRig, type Rig } from "./blockDuplicateMoveRig.test.util";

const NOTE_FILE = `.handwriting/${SHARED}.json`;
const GONE = "Gone.md";

beforeEach(setUpRig);
afterEach(() => {
	inlineInk.handleDelete(GONE);
	tearDownRig();
});

function attachRealHost(r: Rig): void {
	const { plugin } = r;
	const store = plugin.store;
	inlineInk.attachHost({
		readPageId: (path) => plugin.notePageId(path),
		claimId: (path, proposedId, paste) => paste ? plugin.claimNotePageId(path, proposedId, undefined, paste) : plugin.claimNotePageId(path, proposedId),
		loadSidecar: (pageId) => store.load(pageId),
		copySaveHold: (path, pageId, waiting) => copySaveHold(plugin, path, pageId, waiting),
		scheduleSidecar: (pageId, page) => store.schedule(pageId, page),
		scheduleSidecarNow: (pageId, page) => store.saveNow(pageId, page),
		prepareExternalAdoption: (pageId, outgoing) => store.prepareExternalAdoption(pageId, outgoing),
		acceptExternalAdoption: (prepared) => store.acceptExternalAdoption(prepared),
		sidecarChanged: (pageId) => store.externallyChanged(pageId),
		hasQueuedWrite: (pageId) => store.hasQueuedWrite(pageId),
		sidecarLanded: (page) => store.hasLanded(page),
		watchInlineSave: (page, lifetime) => store.watchInlineSave(page, lifetime),
		panesQuiet: () => true,
		notify: () => undefined,
	});
}

function strokeAt(id: string, at: number): InkStroke {
	const points = [{ x: at, y: 10, pressure: 0.5, t: 0 }, { x: at + 10, y: 20, pressure: 0.5, t: 8 }];
	return { id, color: "#000", width: 2, tool: "pen", points, bbox: computeBBox(points, 4), createdAt: 1 } as InkStroke;
}

let place = 100;

function draw(id: string, path = A): void {
	inlineInk.commitGesture(path, [strokeAt(id, (place += 20))]);
	expect(inlineInk.strokes(path).map((s) => s.id), "precondition: the stroke is on the note").toContain(id);
}

async function beforeCount(paths = [A]): Promise<Rig> {
	const r = rig(paths);
	attachRealHost(r);
	r.plugin.pageIdWatchReady = false;
	for (const path of paths) {
		await inlineInk.ensureLoaded(path);
		expect(inlineInk.pageIdOf(path)).toBe(SHARED);
	}
	return r;
}

function count(r: Rig): void {
	r.plugin.registerEvent = () => {};
	r.plugin.app.metadataCache.on = r.plugin.app.vault.on = () => {};
	r.plugin.app.workspace.layoutReady = true;
	r.plugin.onloadPageIdWatch();
	expect(r.plugin.pageIds.owner(SHARED), "precondition: the count made the note the owner of its id").toBe(A);
}

async function ownerUnread(): Promise<{ r: Rig; read: () => void }> {
	const r = rig([A, GONE]);
	attachRealHost(r);
	r.texts.set(GONE, "Body\n");
	r.plugin.settings.pageOwners[SHARED] = GONE;
	const cache = r.plugin.app.metadataCache;
	const byPath = cache.getCache, byFile = cache.getFileCache;
	cache.getCache = (path: string) => (path === GONE ? null : byPath(path));
	cache.getFileCache = (f: { path: string }) => (f.path === GONE ? null : byFile(f));
	r.plugin.pageIdWatchReady = true;
	r.plugin.buildPageIdIndex();
	await inlineInk.ensureLoaded(A);
	expect(inlineInk.pageIdOf(A)).toBe(SHARED);
	return {
		r,
		read: () => {
			cache.getCache = byPath;
			cache.getFileCache = byFile;
			r.texts.set(GONE, "---\nhandwriting-page-id: other-id\n---\nBody\n");
			r.plugin.checkPageIdentity(GONE);
			expect(r.plugin.pageIds.owner(SHARED), "precondition: the note is known as the owner of its id").toBe(A);
		},
	};
}

function newerFile(r: Rig, id = "peer"): string {
	const page = parsePage(r.fake.files.get(NOTE_FILE)!, SHARED).data;
	const text = serializePage({ ...page, strokes: [...page.strokes, strokeAt(id, (place += 20))] });
	r.fake.externalWrite(NOTE_FILE, text);
	return text;
}

function slowRead(r: Rig, gives: "the file then" | "the file as asked" = "the file then", every = false): { release: () => void } {
	const held = gate();
	const read = r.fake.read.bind(r.fake);
	let asked = false;
	vi.spyOn(r.fake, "read").mockImplementation(async (path: string) => {
		if (path !== NOTE_FILE || (asked && !every)) return read(path);
		asked = true;
		const before = await read(path);
		await held.promise;
		return gives === "the file then" ? read(path) : before;
	});
	return {
		release: () => {
			expect(asked, "precondition: the hide's read of the note's file was out").toBe(true);
			held.release();
		},
	};
}

async function reload(r: Rig): Promise<void> {
	expect(await r.plugin.store.externallyChanged(SHARED), "precondition: the reload finds a changed file").toBe(true);
	const adopted = await inlineInk.adoptExternal(A, () => !r.plugin.store.hasQueuedWrite(SHARED));
	expect(adopted.outcome, "precondition: the reload took the file in").toBe("adopted");
}

function hideThenAdd(r: Rig): void {
	r.plugin.flushOnHide();
	void inlineInk.settle().then(() => closeCopySaves(inlineInk, r.plugin.store)).then(() => r.plugin.store.flushDispatch());
}

async function quit(r: Rig): Promise<{ tasks: number; took: number }> {
	const tasks: Array<() => Promise<void>> = [];
	r.plugin.flushOnQuit({ add: (task: () => Promise<void>) => tasks.push(task) });
	const from = Date.now();
	const done = Promise.all(tasks.map((task) => task())).then(() => Date.now() - from);
	await pastEveryTimer();
	return { tasks: tasks.length, took: await done };
}

function inkFiles(r: Rig): Record<string, string[]> {
	const found: Record<string, string[]> = {};
	for (const [path, text] of r.fake.files) {
		if (!path.startsWith(".handwriting/") || path.includes(".block")) continue;
		let raw: Record<string, unknown>;
		try {
			raw = JSON.parse(text) as Record<string, unknown>;
		} catch {
			continue;
		}
		const page = ("flushBase" in raw ? raw.page : raw) as { pageId?: unknown } | null;
		if (typeof page?.pageId !== "string") continue;
		found[path] = parsePage(JSON.stringify(page), page.pageId).data.strokes.map((s) => s.id);
	}
	return found;
}

const copies = (r: Rig): string[] => [...r.fake.files.keys()].filter((path) => path.includes(".conflict-"));

function allKept(r: Rig, ids: string[]): void {
	const files = inkFiles(r);
	const told = JSON.stringify(files);
	const kept = new Set(Object.values(files).flat());
	expect(ids.filter((id) => !kept.has(id)), `strokes in no file: ${told}`).toEqual([]);
	const note = r.onDisk(SHARED)!;
	expect(note.length, `a stroke stands twice in the note: ${told}`).toBe(new Set(note).size);
}

async function foundAgain(r: Rig, ids: string[]): Promise<void> {
	const disk = new ListingAdapter();
	disk.dirs.add(".handwriting");
	for (const [path, text] of r.fake.files) disk.externalWrite(path, text);
	const notesFor = (id: string): string[] => [A, B].filter((path) => r.texts.get(path)?.split("\n").includes(`handwriting-page-id: ${id}`));
	const list = await findInkOffPage(disk, [".handwriting"], { censusReady: true, notesFor, pdfHeadAt: async () => null });
	expect([list.ready, list.unchecked], "the list looked at every file").toEqual([true, false]);
	const files = inkFiles(r);
	const found = new Set([...r.onDisk(SHARED)!, ...list.rows.filter(canRecover).flatMap((row) => files[row.path] ?? [])]);
	expect(ids.filter((id) => !found.has(id)), `on no page the user can get at: ${JSON.stringify(files)}`).toEqual([]);
}

function noCopy(r: Rig, ids: string[]): void {
	expect(copies(r), `a copy was kept: ${JSON.stringify(inkFiles(r))}`).toEqual([]);
	expect(r.onDisk(SHARED)).toEqual(ids);
}

it("a stroke drawn while the hide's read is out, then the count's save: the other device's stroke stays in a file", async () => {
	const r = await beforeCount();
	draw("mine-1");
	newerFile(r);
	const file = slowRead(r);
	hideThenAdd(r);
	await vi.advanceTimersByTimeAsync(100);
	draw("mine-2");
	file.release();
	await pastEveryTimer();
	allKept(r, ["orig", "peer", "mine-1"]);
	count(r);
	await pastEveryTimer();
	allKept(r, ["orig", "peer", "mine-1", "mine-2"]);
	expect(r.onDisk(SHARED)).toEqual(["orig", "mine-1", "mine-2"]);
	draw("mine-3");
	await pastEveryTimer();
	allKept(r, ["orig", "peer", "mine-1", "mine-2", "mine-3"]);
	await foundAgain(r, ["orig", "peer", "mine-1", "mine-2", "mine-3"]);
});

it("a hide whose read takes longer than half a second, then the count's save: the other device's stroke stays in a file", async () => {
	const r = await beforeCount();
	draw("mine-1");
	newerFile(r);
	const file = slowRead(r);
	hideThenAdd(r);
	await vi.advanceTimersByTimeAsync(700);
	file.release();
	await pastEveryTimer();
	allKept(r, ["orig", "peer", "mine-1"]);
	count(r);
	await pastEveryTimer();
	allKept(r, ["orig", "peer", "mine-1"]);
	expect(r.onDisk(SHARED)).toEqual(["orig", "mine-1"]);
	await foundAgain(r, ["orig", "peer", "mine-1"]);
});

it.each(["before", "after"])("a stroke after the hide, %s the count: the other device's stroke stays in a file", async (when) => {
	const r = await beforeCount();
	draw("mine-1");
	newerFile(r);
	hideThenAdd(r);
	await pastEveryTimer();
	expect(r.onDisk(SHARED), "the hide adds the stroke to the newer file").toEqual(["orig", "peer", "mine-1"]);
	expect(copies(r), "the hide's own write keeps no copy").toEqual([]);
	if (when === "before") draw("mine-2");
	count(r);
	await pastEveryTimer();
	if (when === "after") draw("mine-2");
	await pastEveryTimer();
	allKept(r, ["orig", "peer", "mine-1", "mine-2"]);
	draw("mine-3");
	await pastEveryTimer();
	allKept(r, ["orig", "peer", "mine-1", "mine-2", "mine-3"]);
	await foundAgain(r, ["orig", "peer", "mine-1", "mine-2", "mine-3"]);
});

it("the live reload after the hide takes the other device's stroke into the note, and the next save keeps no copy", async () => {
	const r = await beforeCount();
	draw("mine-1");
	newerFile(r);
	hideThenAdd(r);
	await pastEveryTimer();
	await reload(r);
	expect(inlineInk.strokes(A).map((s) => s.id)).toEqual(["orig", "peer", "mine-1"]);
	count(r);
	draw("mine-2");
	await pastEveryTimer();
	noCopy(r, ["orig", "peer", "mine-1", "mine-2"]);
});

it("a quit adds the stroke to the newer file, and a stroke after a quit that was called off keeps both", async () => {
	const r = await beforeCount();
	draw("mine-1");
	newerFile(r);
	await quit(r);
	allKept(r, ["orig", "peer", "mine-1"]);
	expect(copies(r), "the quit's own write keeps no copy").toEqual([]);
	count(r);
	draw("mine-2");
	await pastEveryTimer();
	allKept(r, ["orig", "peer", "mine-1", "mine-2"]);
});

it.each(["before", "after"])("a hide, a stroke, then a quit, with the count %s the stroke: both devices' strokes stay", async (when) => {
	const r = await beforeCount();
	draw("mine-1");
	newerFile(r);
	r.plugin.flushOnHide();
	await pastEveryTimer();
	if (when === "before") count(r);
	draw("mine-2");
	if (when === "after") count(r);
	await quit(r);
	allKept(r, ["orig", "peer", "mine-1", "mine-2"]);
});

it("a hide whose read is still out at the quit: both devices' strokes stay", async () => {
	const r = await beforeCount();
	draw("mine-1");
	newerFile(r);
	const file = slowRead(r);
	r.plugin.flushOnHide();
	await vi.advanceTimersByTimeAsync(700);
	draw("mine-2");
	const closing = quit(r);
	await vi.advanceTimersByTimeAsync(700);
	file.release();
	await closing;
	allKept(r, ["orig", "peer", "mine-1"]);
	count(r);
	await pastEveryTimer();
	allKept(r, ["orig", "peer", "mine-1", "mine-2"]);
});

it.each(["the file then", "the file as asked"] as const)("the late read ends after the count's save, with %s: one copy, and none of this device's own save", async (gives) => {
	const r = await beforeCount();
	draw("mine-1");
	newerFile(r);
	const file = slowRead(r, gives);
	r.plugin.flushOnHide();
	await vi.advanceTimersByTimeAsync(700);
	count(r);
	await pastEveryTimer();
	expect(r.onDisk(SHARED), "precondition: the count's save landed").toEqual(["orig", "mine-1"]);
	const kept = copies(r);
	expect(kept).toHaveLength(1);
	file.release();
	await pastEveryTimer();
	draw("mine-2");
	await pastEveryTimer();
	allKept(r, ["orig", "peer", "mine-1", "mine-2"]);
	expect(copies(r), "this device's own save is no other version").toEqual(kept);
});

it("a newer file lands after the count's save, and the late read finds it: the other device's stroke stays in a file", async () => {
	const r = await beforeCount();
	draw("mine-1");
	const file = slowRead(r);
	hideThenAdd(r);
	await vi.advanceTimersByTimeAsync(700);
	count(r);
	draw("mine-2");
	await pastEveryTimer();
	noCopy(r, ["orig", "mine-1", "mine-2"]);
	newerFile(r);
	file.release();
	await pastEveryTimer();
	expect(await r.plugin.store.externallyChanged(SHARED), "the live reload still finds the newer file").toBe(true);
	draw("mine-3");
	await pastEveryTimer();
	allKept(r, ["orig", "peer", "mine-1", "mine-2", "mine-3"]);
	expect(copies(r)).toHaveLength(1);
	await foundAgain(r, ["orig", "peer", "mine-1", "mine-2", "mine-3"]);
});

it.each([false, true])("the late read ends after the live reload took the file in (a still newer file landed since: %s)", async (again) => {
	const r = await beforeCount();
	draw("mine-1");
	newerFile(r);
	const file = slowRead(r);
	hideThenAdd(r);
	await vi.advanceTimersByTimeAsync(700);
	await reload(r);
	const kept = copies(r);
	if (again) newerFile(r, "peer-2");
	file.release();
	await pastEveryTimer();
	expect(await r.plugin.store.externallyChanged(SHARED), "the live reload finds a still newer file, and no other").toBe(again);
	count(r);
	draw("mine-2");
	await pastEveryTimer();
	allKept(r, ["orig", "peer", "mine-1", "mine-2", ...(again ? ["peer-2"] : [])]);
	if (!again) expect(copies(r), "the file the note took in is no other version").toEqual(kept);
	await foundAgain(r, ["orig", "peer", "mine-1", "mine-2", ...(again ? ["peer-2"] : [])]);
});

it("the missing owner is read after the hide, with an id of its own: the next stroke keeps the other device's", async () => {
	const { r, read } = await ownerUnread();
	draw("mine-1");
	newerFile(r);
	r.plugin.flushOnHide();
	await pastEveryTimer();
	read();
	await pastEveryTimer();
	draw("mine-2");
	await pastEveryTimer();
	allKept(r, ["orig", "peer", "mine-1", "mine-2"]);
});

it("a note with only an erase is let go when the missing owner is read: the next stroke keeps the other device's", async () => {
	const { r, read } = await ownerUnread();
	inlineInk.applyRemove(A, ["orig"]);
	expect(copySavePending(inlineInk), "precondition: the erase is held").toBe(true);
	newerFile(r);
	read();
	await pastEveryTimer();
	draw("mine-1");
	await pastEveryTimer();
	allKept(r, ["peer", "mine-1"]);
});

it.each([false, true])("control: the note takes the read page in when the missing owner is read, and no copy is kept (a newer file: %s)", async (newer) => {
	const { r, read } = await ownerUnread();
	draw("mine-1");
	if (newer) newerFile(r);
	read();
	await pastEveryTimer();
	draw("mine-2");
	await pastEveryTimer();
	noCopy(r, ["orig", ...(newer ? ["peer"] : []), "mine-1", "mine-2"]);
	expect(inlineInk.strokes(A).map((s) => s.id)).toEqual(r.onDisk(SHARED));
});

it.each(["at once", "late"])("two notes on one page id, the hide's read ends %s: every stroke stays in a file", async (ends) => {
	const r = await beforeCount([A, B]);
	draw("on-a");
	draw("on-b", B);
	newerFile(r);
	const file = ends === "late" ? slowRead(r) : null;
	hideThenAdd(r);
	await vi.advanceTimersByTimeAsync(700);
	file?.release();
	await pastEveryTimer();
	allKept(r, ["orig", "peer", "on-a", "on-b"]);
	r.texts.set(B, "Different note");
	count(r);
	draw("on-a-2");
	await pastEveryTimer();
	allKept(r, ["orig", "peer", "on-a", "on-b", "on-a-2"]);
	await foundAgain(r, ["orig", "peer", "on-a", "on-b", "on-a-2"]);
});

it("a read that never ends keeps no later add off the note's file, and the other device's stroke stays", async () => {
	const r = await beforeCount([A, B]);
	draw("on-a");
	slowRead(r);
	hideThenAdd(r);
	await vi.advanceTimersByTimeAsync(700);
	newerFile(r);
	draw("on-b", B);
	hideThenAdd(r);
	await pastEveryTimer();
	expect(r.onDisk(SHARED), "the second note's stroke is added to the newer file").toEqual(["orig", "peer", "on-b"]);
	r.texts.set(B, "Different note");
	count(r);
	draw("on-a-2");
	await pastEveryTimer();
	allKept(r, ["orig", "peer", "on-a", "on-b", "on-a-2"]);
	await foundAgain(r, ["orig", "peer", "on-a", "on-b", "on-a-2"]);
});

const apart = (r: Rig, id: string): string[] =>
	Object.entries(inkFiles(r)).filter(([path, ids]) => path !== NOTE_FILE && !path.includes(".conflict-") && ids.includes(id)).map(([path]) => path);

async function slowHide(every: boolean): Promise<{ r: Rig; release: () => void }> {
	const r = await beforeCount();
	draw("mine-1");
	const file = slowRead(r, "the file then", every);
	hideThenAdd(r);
	await vi.advanceTimersByTimeAsync(700);
	return { r, release: file.release };
}

it.each(["a quit", "the plugin turned off"])("one more stroke, then %s that reads the note's file in time: the note's file has both strokes", async (end) => {
	const { r, release } = await slowHide(false);
	release();
	draw("mine-2");
	if (end === "a quit") await quit(r);
	else {
		const closing = r.plugin.finishPersistence();
		await pastEveryTimer();
		await closing;
	}
	noCopy(r, ["orig", "mine-1", "mine-2"]);
	expect(apart(r, "mine-1").length).toBeLessThanOrEqual(1);
});

it("one more stroke, then a quit that cannot read the note's file in time either: one page of its own holds both strokes", async () => {
	const { r } = await slowHide(true);
	draw("mine-2");
	const { took } = await quit(r);
	expect(took, "the quit's cap stands").toBeLessThanOrEqual(3000);
	allKept(r, ["orig", "mine-1", "mine-2"]);
	noCopy(r, ["orig"]);
	expect(apart(r, "mine-2"), JSON.stringify(inkFiles(r))).toHaveLength(1);
	expect(apart(r, "mine-1"), JSON.stringify(inkFiles(r))).toEqual(apart(r, "mine-2"));
	await foundAgain(r, ["orig", "mine-1", "mine-2"]);
});

it("a hide whose read takes too long: its strokes are in one page of their own", async () => {
	const { r } = await slowHide(true);
	expect(apart(r, "mine-1"), JSON.stringify(inkFiles(r))).toHaveLength(1);
	await foundAgain(r, ["orig", "mine-1"]);
});

it("a page put back into the note after two such hides: the next hide leaves the page of its own with the strokes drawn before", async () => {
	const { r, release } = await slowHide(true);
	draw("mine-2");
	r.plugin.flushOnHide();
	await vi.advanceTimersByTimeAsync(700);
	expect(apart(r, "mine-2"), "precondition: the second hide wrote the stroke").not.toEqual([]);
	release();
	await pastEveryTimer();
	const page = parsePage(r.fake.files.get(NOTE_FILE)!, SHARED).data;
	await inlineInk.restoreRevision(SHARED, { ...page, strokes: [strokeAt("orig", 5), strokeAt("kept", 500)] });
	draw("mine-3");
	r.plugin.flushOnHide();
	await pastEveryTimer();
	allKept(r, ["orig", "kept", "mine-1", "mine-2", "mine-3"]);
	await foundAgain(r, ["orig", "kept", "mine-1", "mine-2", "mine-3"]);
});

it("control, nothing drawn since such a hide: a quit writes nothing and waits for nothing", async () => {
	const { r } = await slowHide(true);
	const files = new Map(r.fake.files);
	const { took } = await quit(r);
	expect(took).toBeLessThan(100);
	expect(new Map(r.fake.files)).toEqual(files);
	await foundAgain(r, ["orig", "mine-1"]);
});

it("control, nothing held: a quit adds no task and writes nothing", async () => {
	const r = await beforeCount();
	count(r);
	draw("mine-1");
	await pastEveryTimer();
	noCopy(r, ["orig", "mine-1"]);
	const files = new Map(r.fake.files), log = r.fake.log.length;
	expect((await quit(r)).tasks).toBe(0);
	expect(r.fake.log.length, "a file was written").toBe(log);
	expect(new Map(r.fake.files)).toEqual(files);
});

it.each(["a newer format", "damaged"])("the newer file is %s: the count's save keeps its bytes in a copy", async (kind) => {
	const r = await beforeCount();
	draw("mine-1");
	const text = newerFile(r);
	const bytes = kind === "damaged" ? text.slice(0, -20) : JSON.stringify({ ...(JSON.parse(text) as object), schemaVersion: 999 });
	r.fake.externalWrite(NOTE_FILE, bytes);
	r.plugin.flushOnHide();
	await pastEveryTimer();
	expect(r.fake.files.get(NOTE_FILE), "the hide does not write over it").toBe(bytes);
	count(r);
	draw("mine-2");
	await pastEveryTimer();
	expect([...r.fake.files.values()].includes(bytes), `the newer file's bytes are gone: ${JSON.stringify(inkFiles(r))}`).toBe(true);
	allKept(r, ["orig", "mine-1", "mine-2"]);
});

it.each(["one hide", "three hides", "a slow read", "a quit", "a hide and a quit"])("control, no newer file, %s: no copy, and each stroke once in the note", async (how) => {
	const r = await beforeCount();
	const drawn = ["orig", "mine-1"];
	draw("mine-1");
	const file = how === "a slow read" ? slowRead(r) : null;
	const hides = how === "three hides" ? 3 : how === "a quit" ? 0 : 1;
	for (let n = 0; n < hides; n++) {
		hideThenAdd(r);
		await vi.advanceTimersByTimeAsync(700);
		file?.release();
		await pastEveryTimer();
		draw(`between-${n}`);
		drawn.push(`between-${n}`);
	}
	if (how.endsWith("a quit")) await quit(r);
	count(r);
	await pastEveryTimer();
	noCopy(r, drawn);
	draw("last");
	await pastEveryTimer();
	noCopy(r, [...drawn, "last"]);
});

it("control, no hide: the count's save keeps the newer file in one copy, as any save does", async () => {
	const r = await beforeCount();
	draw("mine-1");
	newerFile(r);
	count(r);
	await pastEveryTimer();
	allKept(r, ["orig", "peer", "mine-1"]);
	expect(copies(r)).toHaveLength(1);
});

it.each(["before", "after"])("put away with a newer file there, then a stroke %s the count: that file keeps its bytes at the hide, and both devices' strokes stay", async (when) => {
	const r = await beforeCount();
	draw("mine-1");
	const bytes = newerFile(r);
	r.plugin.flushOnHide();
	await pastEveryTimer();
	expect(r.fake.files.get(NOTE_FILE), "not written at the hide").toBe(bytes);
	expect(copies(r)).toEqual([]);
	expect(apart(r, "mine-1"), "on one page of its own").toHaveLength(1);
	await foundAgain(r, ["orig", "peer", "mine-1"]);
	if (when === "before") draw("mine-2");
	count(r);
	await pastEveryTimer();
	if (when === "after") draw("mine-2");
	await pastEveryTimer();
	allKept(r, ["orig", "peer", "mine-1", "mine-2"]);
	draw("mine-3");
	await pastEveryTimer();
	allKept(r, ["orig", "peer", "mine-1", "mine-2", "mine-3"]);
	expect(r.onDisk(SHARED)).toEqual(["orig", "mine-1", "mine-2", "mine-3"]);
	expect(copies(r).map((path) => inkFiles(r)[path])).toEqual([["orig", "peer"]]);
	await foundAgain(r, ["orig", "peer", "mine-1", "mine-2", "mine-3"]);
});

it.each([true, false])("a newer file, then the live reload while the note waits (put away in between: %s): the note shows that file, and this device's stroke is in the kept pair, and after a hide on one page of its own too", async (hide) => {
	const r = await beforeCount();
	draw("mine-1");
	newerFile(r);
	if (hide) r.plugin.flushOnHide();
	await pastEveryTimer();
	await reload(r);
	const pages = (): string[][] => {
		const found = Object.entries(inkFiles(r)).filter(([path]) => path !== NOTE_FILE);
		return [...found.filter(([path]) => path.includes(".conflict-")), ...found.filter(([path]) => !path.includes(".conflict-"))].map(([, ids]) => ids);
	};
	const beside = pages();
	expect(inlineInk.strokes(A).map((s) => s.id), "on the screen").toEqual(["orig", "peer"]);
	expect(r.onDisk(SHARED)).toEqual(["orig", "peer"]);
	expect(beside.slice(0, 2).sort(), "the kept pair, both devices' versions").toEqual([["orig", "mine-1"], ["orig", "peer"]]);
	expect(beside.slice(2), "a page of its own").toEqual(hide ? [["mine-1"]] : []);
	await foundAgain(r, ["orig", "peer", "mine-1"]);
	count(r);
	draw("mine-2");
	await pastEveryTimer();
	expect(r.onDisk(SHARED)).toEqual(["orig", "peer", "mine-2"]);
	expect(pages(), "no page more").toEqual(beside);
	await foundAgain(r, ["orig", "peer", "mine-1", "mine-2"]);
});

it("put away, nothing drawn since, and the note's file cannot be read in time: the quit ends within its cap, and no stroke stands twice", async () => {
	const r = await beforeCount();
	draw("mine-1");
	slowRead(r, "the file then", true);
	r.plugin.flushOnHide();
	await vi.advanceTimersByTimeAsync(700);
	const { took } = await quit(r);
	expect(took, "the quit's cap stands").toBeLessThanOrEqual(3000);
	allKept(r, ["orig", "mine-1"]);
	noCopy(r, ["orig"]);
	expect(apart(r, "mine-1"), JSON.stringify(inkFiles(r))).toHaveLength(1);
	await foundAgain(r, ["orig", "mine-1"]);
});
