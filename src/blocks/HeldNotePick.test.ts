import { transformSync } from "esbuild";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import commandsSource from "../commands/RegisterCommands.ts?raw";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { inlineInk } from "../inline/InkOverlay";
import { copySavePending } from "../inline/InlineInkStorePersist";
import { parsePage, serializePage } from "../model/PageData";
import { gate } from "../persistence/FakeAdapter";
import {
	applyForkDecision, describeFork, forkHostFor, listForks, refreshForks, resetForks,
	type ForkAccount, type ForkDecision, type ForkHost, type ForkOutcome, type ForkRecord,
} from "../persistence/ForkResolution";
import { copySaveHold } from "../persistence/PageIdentity";
import { ADOPTED_BY_KEY } from "../persistence/PageStore";
import { replaceHostFor } from "../recover/ReplaceInkHost";
import { A, SHARED, pastEveryTimer, rig, setUpRig, tearDownRig, type Rig } from "./blockDuplicateMoveRig.test.util";

const NOTE_FILE = `.handwriting/${SHARED}.json`;
const OLD_PAIR = `.handwriting/${SHARED}.conflict-external-before-start`;
const DEVICE = "this-device";
const GONE = "Gone.md";

beforeEach(() => {
	setUpRig();
	resetForks();
	vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
	resetForks();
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

function draw(id: string): void {
	inlineInk.commitGesture(A, [strokeAt(id, (place += 20))]);
	expect(shown(), "precondition: the stroke is on the note").toContain(id);
}

const shown = (): string[] => inlineInk.strokes(A).map((s) => s.id);

function fileWith(r: Rig, ids: string[]): string {
	const page = parsePage(r.fake.files.get(NOTE_FILE)!, SHARED).data;
	return serializePage({ ...page, strokes: [...page.strokes, ...ids.map((id) => strokeAt(id, (place += 20)))] });
}

async function beforeCount(first?: (r: Rig) => void): Promise<Rig> {
	const r = rig([A]);
	attachRealHost(r);
	first?.(r);
	r.plugin.pageIdWatchReady = false;
	await inlineInk.ensureLoaded(A);
	expect(inlineInk.pageIdOf(A)).toBe(SHARED);
	return r;
}

async function count(r: Rig): Promise<void> {
	r.plugin.registerEvent = () => {};
	r.plugin.app.metadataCache.on = r.plugin.app.vault.on = () => {};
	r.plugin.app.workspace.layoutReady = true;
	r.plugin.onloadPageIdWatch();
	expect(r.plugin.pageIds.owner(SHARED), "precondition: the count made the note the owner of its id").toBe(A);
	await pastEveryTimer();
}

async function ownerUnread(): Promise<Rig> {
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
	return r;
}

async function hide(r: Rig, slow: boolean): Promise<void> {
	const held = gate();
	const read = r.fake.read.bind(r.fake);
	let late = slow;
	r.fake.read = async (path: string) => {
		if (late && path === NOTE_FILE) await held.promise;
		return read(path);
	};
	r.plugin.flushOnHide();
	await vi.advanceTimersByTimeAsync(700);
	late = false;
	held.release();
	await pastEveryTimer();
}

async function reloadMakesPair(r: Rig, slow: boolean): Promise<void> {
	draw("mine-1");
	r.fake.externalWrite(NOTE_FILE, fileWith(r, ["peer"]));
	await hide(r, slow);
	draw("mine-2");
	expect(await r.plugin.store.externallyChanged(SHARED), "precondition: the reload finds a changed file").toBe(true);
	const adopted = await inlineInk.adoptExternal(A, () => !r.plugin.store.hasQueuedWrite(SHARED));
	expect(adopted.outcome, "precondition: the reload took the file in").toBe("adopted");
}

function pairFromBefore(r: Rig): void {
	const mine = fileWith(r, ["mine-old"]), theirs = fileWith(r, ["peer"]);
	r.fake.externalWrite(`${OLD_PAIR}-outgoing.json`, JSON.stringify({ ...(JSON.parse(mine) as object), [ADOPTED_BY_KEY]: DEVICE }));
	r.fake.externalWrite(`${OLD_PAIR}-incoming.json`, theirs);
	r.fake.externalWrite(NOTE_FILE, theirs);
}

const RELOAD = "the live reload made the pair", RELOAD_SLOW = `${RELOAD} after a slow hide`, OLD = "the pair stood there before the start, no hide";

async function heldWithPair(road: string): Promise<Rig> {
	const r = await beforeCount(road === OLD ? pairFromBefore : undefined);
	if (road !== OLD) await reloadMakesPair(r, road === RELOAD_SLOW);
	draw("held");
	expect(copySavePending(inlineInk), "precondition: the note's save is held").toBe(true);
	expect(filesWith(r, "held"), "precondition: the stroke is in no file").toEqual([]);
	return r;
}

function windowHost(r: Rig): ForkHost {
	const from = "const host: ForkHost = forkHostFor({";
	const to = "runDetached(\n\t\t\t\t\t(async () => {\n\t\t\t\t\t\tfor (const folder of this.store.inkFolders()) await refreshForks(host, folder);";
	const source = commandsSource.replace(/\r\n/g, "\n");
	const at = source.indexOf(from), end = source.indexOf(to, at);
	expect(at >= 0 && end > at, "the window's host is built in RegisterCommands.ts").toBe(true);
	const js = transformSync(`${source.slice(at, end)}\nreturn host;`, { loader: "ts" }).code;
	r.plugin.installId = () => DEVICE;
	r.plugin.pdfInk = new Map();
	r.plugin.pdfIds = new Map();
	r.plugin.pdfStore.generation = () => null;
	const host = new Function("self", "forkHostFor", "inlineInk", "inkExternallyReloaded", "slidesDeckHolds", js.replace(/\bthis\b/g, "self"))(
		r.plugin, forkHostFor, inlineInk, () => {}, () => false,
	) as ForkHost;
	host.list = async (folder) => [...r.fake.files.keys()].filter((path) => path.startsWith(`${folder}/`) && !path.slice(folder.length + 1).includes("/"));
	return host;
}

interface Row { host: ForkHost; rec: ForkRecord; account: ForkAccount }

async function openWindow(r: Rig): Promise<Row> {
	const host = windowHost(r);
	for (const folder of r.plugin.store.inkFolders()) await refreshForks(host, folder);
	for (const rec of listForks()) {
		const account = await describeFork(host, rec);
		if (!rec.kept && account.needsDecision) return { host, rec, account };
	}
	throw new Error(`precondition: the window lists the pair. ${told(r)}`);
}

async function pick({ host, rec, account }: Row, side: ForkDecision): Promise<ForkOutcome> {
	let out: ForkOutcome | undefined;
	void applyForkDecision(host, rec, side, account).then((got) => (out = got));
	for (let n = 0; n < 50 && !out; n++) await vi.advanceTimersByTimeAsync(10);
	expect(out, "the pick ended").toBeDefined();
	return out!;
}

async function quit(r: Rig): Promise<void> {
	const tasks: Array<() => Promise<void>> = [];
	r.plugin.flushOnQuit({ add: (task: () => Promise<void>) => tasks.push(task) });
	const done = Promise.all(tasks.map((task) => task()));
	await pastEveryTimer();
	await done;
}

function inkFiles(r: Rig): Record<string, string[]> {
	const found: Record<string, string[]> = {};
	for (const [path, text] of r.fake.files) {
		if (!path.startsWith(".handwriting/") || path.includes(".block")) continue;
		const raw = JSON.parse(text) as Record<string, unknown>;
		const page = ("flushBase" in raw ? raw.page : raw) as { pageId?: unknown } | null;
		if (typeof page?.pageId === "string") found[path] = parsePage(JSON.stringify(page), page.pageId).data.strokes.map((s) => s.id);
	}
	return found;
}

const told = (r: Rig): string => `on the note: ${JSON.stringify(shown())}, files: ${JSON.stringify(inkFiles(r))}`;
const filesWith = (r: Rig, id: string): string[] => Object.entries(inkFiles(r)).filter(([, ids]) => ids.includes(id)).map(([path]) => path);

function refused(r: Rig, row: Row, out: ForkOutcome): void {
	expect(shown(), `the pick took the stroke off the note. ${told(r)}`).toContain("held");
	expect(out).toEqual({ kind: "refused", wrote: false, stillListed: true, why: "not saved" });
	expect(listForks(), "the pair stays in the window").toContain(row.rec);
}

const sides = ["keep-mine", "take-theirs"] as const;

it.each([RELOAD, RELOAD_SLOW, OLD].flatMap((road) => sides.map((side) => [road, side] as const)))("%s, %s on a held note is refused; once the count is done the same pick works, and the stroke is in a file", async (road, side) => {
	const r = await heldWithPair(road);
	const row = await openWindow(r);
	const before = inkFiles(r);
	refused(r, row, await pick(row, side));
	expect(inkFiles(r), "a refused pick writes nothing").toEqual(before);
	await count(r);
	expect(r.onDisk(SHARED), "the count's save has the stroke").toContain("held");
	expect(await pick(row, side), told(r)).toEqual({ kind: "applied", wrote: true, stillListed: false });
	await pastEveryTimer();
	const picked = before[side === "keep-mine" ? row.rec.outgoingPath : row.rec.incomingPath];
	expect([r.onDisk(SHARED), shown()], "the note and its file are the side picked").toEqual([picked, picked]);
	expect(filesWith(r, "held"), told(r)).not.toEqual([]);
});

it.each([RELOAD, OLD].flatMap((road) => sides.map((side) => [road, side] as const)))("%s, %s on a held note, then a quit right after: the stroke is in the note's file", async (road, side) => {
	const r = await heldWithPair(road);
	const row = await openWindow(r);
	const out = await pick(row, side);
	await quit(r);
	expect(filesWith(r, "held"), told(r)).toEqual([NOTE_FILE]);
	refused(r, row, out);
});

it.each([RELOAD, OLD])("%s, keep both on a held note: nothing is written, the pair stays, and a quit right after has the stroke in the note's file", async (road) => {
	const r = await heldWithPair(road);
	const row = await openWindow(r);
	const before = inkFiles(r);
	expect(await pick(row, "keep-both")).toEqual({ kind: "applied", wrote: false, stillListed: true });
	expect(inkFiles(r)).toEqual(before);
	expect(shown()).toContain("held");
	expect(listForks()).toContain(row.rec);
	await quit(r);
	expect(filesWith(r, "held"), told(r)).toEqual([NOTE_FILE]);
});

it("a note held for the whole session: the pick is refused each time, and a quit has every stroke in a file", async () => {
	const r = await ownerUnread();
	await reloadMakesPair(r, false);
	draw("held");
	const row = await openWindow(r);
	for (const side of [...sides, ...sides]) {
		refused(r, row, await pick(row, side));
		await pastEveryTimer();
	}
	await quit(r);
	for (const id of ["orig", "peer", "mine-1", "mine-2", "held"]) expect(filesWith(r, id), `${id}: ${told(r)}`).not.toEqual([]);
	expect(r.onDisk(SHARED)).toContain("held");
});

it.each([["before the count, with nothing drawn", false], ["after the count, with a stroke drawn and saved", true]] as const)("control, a note that holds no save back, %s: the pick goes through at once", async (_when, counted) => {
	const r = await beforeCount(pairFromBefore);
	if (counted) {
		await count(r);
		draw("saved");
		await pastEveryTimer();
	}
	expect(copySavePending(inlineInk), "precondition: no save is held").toBe(false);
	const row = await openWindow(r);
	expect(await pick(row, "keep-mine")).toEqual({ kind: "applied", wrote: true, stillListed: false });
	await pastEveryTimer();
	expect(r.onDisk(SHARED)).toEqual(["orig", "mine-old"]);
	expect(shown()).toEqual(["orig", "mine-old"]);
	if (counted) expect(filesWith(r, "saved"), told(r)).not.toEqual([]);
});

it("Replace in the list of ink off the page is refused on a held note too, on that note's page only, until the count is done", async () => {
	const r = await beforeCount();
	draw("held");
	const page = parsePage(r.fake.files.get(NOTE_FILE)!, SHARED).data;
	const host = replaceHostFor(r.plugin, { notesFor: () => [A] } as never);
	expect(() => host.checkNoteRestore?.(SHARED)).toThrow("claiming");
	await expect(host.restoreOpen?.(SHARED, page)).rejects.toThrow("claiming");
	expect(shown(), told(r)).toContain("held");
	expect(() => host.checkNoteRestore?.("another-page")).not.toThrow();
	expect(inlineInk.noteRestoreBlock(null, []), "a note with no id yet can take a page").toBeNull();
	await count(r);
	expect(() => host.checkNoteRestore?.(SHARED)).not.toThrow();
	expect(filesWith(r, "held"), told(r)).toEqual([NOTE_FILE]);
});
