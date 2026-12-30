import { afterEach, beforeEach, expect, it, vi } from "vitest";
import HandwritingPlugin from "./main";
import { computeBBox, type InkStroke } from "./ink/Stroke";
import { inlineInk } from "./inline/InkOverlay";
import type { InlineInkHost } from "./inline/InlineInkStore";
import { parseMarkdownPage } from "./model/MarkdownPage";
import { emptyPage, parsePage, serializePage, type PageData } from "./model/PageData";
import { PageIdIndex } from "./model/PageIdIndex";
import { changeFolder, migrateInkFolder } from "./persistence/InkFolder";
import { copySaveHold } from "./persistence/PageIdentity";
import { newPageWriter, PageStore, WRITE_RETRY_MS } from "./persistence/PageStore";
import { findInkOffPage } from "./recover/FindInk";
import { canRecover } from "./recover/RecoverInk";
import { activeSlidesActions, sectionHash, setSlidesInk, slidesSidecarId, type SlidesDeck, type SlidesInkHost } from "./slides/SlidesInkSurface";
import { pageOfSlide } from "./slides/SlidesSections";
import { FakeDoc, FakeEl } from "./testUtils/fakeDom";
import { ListingAdapter } from "../test/recover/findHarness";

const A = "Note.md";
const SHARED = "shared-id";
const OLD = "Ink";
const NEW = "New";
const NOTE_FILE = `${OLD}/${SHARED}.json`;

class MovingDisk extends ListingAdapter {
	afterList: Promise<void> | null = null;
	listed = 0;
	async list(path: string): Promise<{ files: string[]; folders: string[] }> {
		const listing = await super.list(path);
		this.listed++;
		if (this.afterList) await this.afterList;
		return listing;
	}
}

function stroke(id: string, x: number): InkStroke {
	const width = 2;
	const points = [{ x, y: 10, pressure: 0.5, t: 0 }, { x: x + 10, y: 20, pressure: 0.5, t: 8 }];
	return { id, color: "#000", width, tool: "pen", points, bbox: computeBBox(points, width * 2), createdAt: 1 } as InkStroke;
}

function cache(text: string) {
	const page = parseMarkdownPage(text).pageId;
	return { frontmatter: page ? { "handwriting-page-id": page } : {}, sections: [{ type: "yaml" }, { type: "paragraph" }] };
}

function rig(newer: boolean, folder = OLD) {
	const fake = new MovingDisk();
	fake.dirs.add(folder);
	const store = new PageStore({ vault: { adapter: fake } } as never);
	store.useInkFolder(folder);
	const note = emptyPage(SHARED);
	note.surface = "inline";
	note.strokes = [stroke("orig", 5)];
	const text = serializePage(note);
	fake.externalWrite(`${folder}/${SHARED}.json`, newer ? JSON.stringify({ ...JSON.parse(text), schemaVersion: 99 }) : text);
	const texts = new Map<string, string>([[A, `---\nhandwriting-page-id: ${SHARED}\n---\nBody\n`]]);
	const file = (p: string) => (texts.has(p) ? { path: p, extension: "md", basename: p.slice(0, -3) } : null);
	const plugin: any = Object.assign(Object.create(HandwritingPlugin.prototype) as object, {
		store,
		pdfStore: { settle: async () => true, parkedInk: () => false },
		settings: { paperStyle: "lined", cameras: {}, pageOwners: {}, inkFolder: folder },
		settingsDirty: false, settingsTimer: null, settingsWriting: null, settingsWriteAgain: false,
		settingsReadFailed: false, inkFolderMoveInFlight: false, persistSettings: async () => {},
		saveData: async () => {}, flushSettings: async () => {}, persistOwners: () => {},
		manifest: { version: "hide-during-ink-folder-move-test" },
		pageIdWatchReady: true,
		pageIds: new PageIdIndex(),
		ambiguousIds: new Map<string, string[]>(),
		declaimTimers: new Map<string, number>(),
		declaimedPaths: new Set<string>(),
		resolvingDuplicates: new Set<string>(),
		app: {
			vault: {
				adapter: fake,
				getFileByPath: (p: string) => file(p),
				getAbstractFileByPath: (p: string) => file(p),
				getMarkdownFiles: () => [...texts.keys()].map((p) => file(p)!),
				cachedRead: async (f: { path: string }) => texts.get(f.path) ?? "",
				process: async (f: { path: string }, fn: (data: string) => string) => {
					await Promise.resolve();
					const after = fn(texts.get(f.path)!);
					texts.set(f.path, after);
					return after;
				},
			},
			metadataCache: {
				getCache: (p: string) => (texts.has(p) ? cache(texts.get(p)!) : null),
				getFileCache: (f: { path: string }) => (texts.has(f.path) ? cache(texts.get(f.path)!) : null),
			},
			workspace: { getActiveFile: () => null, iterateAllLeaves: () => {} },
		},
	});
	const host: InlineInkHost = {
		readPageId: (path) => plugin.notePageId(path),
		claimId: (path, proposedId, paste) => paste ? plugin.claimNotePageId(path, proposedId, undefined, paste) : plugin.claimNotePageId(path, proposedId),
		loadSidecar: (pageId) => store.load(pageId),
		copySaveHold: (path, pageId, waiting) => copySaveHold(plugin, path, pageId, waiting),
		scheduleSidecar: (pageId, page) => store.schedule(pageId, page),
		scheduleSidecarNow: (pageId, page) => store.saveNow(pageId, page),
		notify: () => undefined,
	};
	inlineInk.attachHost(host);
	vi.spyOn(console, "info").mockImplementation(() => undefined);
	return { plugin, store, fake, texts };
}

type Rig = ReturnType<typeof rig>;

beforeEach(() => {
	vi.stubGlobal("window", globalThis);
	vi.useFakeTimers();
});

afterEach(() => {
	setSlidesInk(false);
	vi.useRealTimers();
	inlineInk.handleDelete(A);
	(inlineInk as unknown as { host: InlineInkHost | null }).host = null;
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

async function pastEveryTimer(): Promise<void> {
	for (let i = 0; i < 8; i++) await vi.advanceTimersByTimeAsync(2000);
}

async function turns(): Promise<void> {
	for (let i = 0; i < 200; i++) await Promise.resolve();
}

function draw(id: string, at: number): InkStroke {
	const s = stroke(id, at);
	inlineInk.commitGesture(A, [s]);
	expect(inlineInk.strokes(A), "precondition: the stroke is on the note").toContainEqual(s);
	return s;
}

async function unwritable(name: string, folder = OLD): Promise<{ r: Rig; s: InkStroke }> {
	const r = rig(true, folder);
	await inlineInk.ensureLoaded(A);
	expect(inlineInk.strokes(A).map((t) => t.id), "precondition: the note shows its ink").toEqual(["orig"]);
	const s = draw(name, 30);
	await pastEveryTimer();
	expect(r.store.hasAnyQueuedWrite(), "precondition: the fresh stroke is in no queue").toBe(false);
	expect(held(r, [s]), "precondition: no file holds the fresh stroke").toEqual([]);
	return { r, s };
}

async function heldNote(name: string, folder = OLD): Promise<{ r: Rig; s: InkStroke }> {
	const r = rig(false, folder);
	r.plugin.pageIdWatchReady = false;
	await inlineInk.ensureLoaded(A);
	expect(inlineInk.pageIdOf(A)).toBe(SHARED);
	const s = draw(name, 30);
	expect(r.store.hasAnyQueuedWrite(), "precondition: the held stroke is in no queue").toBe(false);
	expect(held(r, [s]), "precondition: no file holds the held stroke").toEqual([]);
	return { r, s };
}

function held(r: Rig, strokes: InkStroke[], folder?: string): string[] {
	return [...r.fake.files]
		.filter(([path, text]) => (folder === undefined || path.startsWith(`${folder}/`)) && strokes.some((s) => text.includes(`"${s.id}"`)))
		.map(([path]) => path)
		.sort();
}

function pages(r: Rig, strokes: InkStroke[], folder: string): string[] {
	return held(r, strokes, folder).filter((path) => !path.endsWith(".flush"));
}

async function startMove(r: Rig): Promise<{ resume: () => void; done: Promise<unknown> }> {
	let go!: () => void;
	r.fake.afterList = new Promise<void>((resolve) => (go = resolve));
	const before = r.fake.listed;
	const done = changeFolder({
		settle: async () => {
			if (!(await inlineInk.settle())) return false;
			await r.store.flush();
			return !r.store.busy;
		},
		holdWrites: () => r.store.holdWrites(),
		releaseWrites: () => r.store.releaseWrites(),
		migrate: (from, to) => migrateInkFolder(r.fake, from, to),
		repoint: (to) => r.store.useInkFolder(to),
		persist: async () => undefined,
	}, OLD, NEW);
	for (let i = 0; i < 50 && r.fake.listed === before; i++) await vi.advanceTimersByTimeAsync(1);
	expect(r.fake.listed, "precondition: the move has listed the old folder").toBeGreaterThan(before);
	expect(r.store.movingFolder, "precondition: the move holds writes").toBe(true);
	return {
		resume: () => {
			r.fake.afterList = null;
			go();
		},
		done,
	};
}

async function finishMove(r: Rig, move: { resume: () => void; done: Promise<unknown> }): Promise<void> {
	move.resume();
	await turns();
	await vi.advanceTimersByTimeAsync(10);
	expect(await move.done, "the move ran to its end").toMatchObject({ kind: "moved" });
	expect(r.store.inkFolder(), "the store now points at the new folder").toBe(NEW);
	await pastEveryTimer();
}

async function opensInNew(r: Rig, id: string, strokes: InkStroke[]): Promise<void> {
	const cold = new PageStore({ vault: { adapter: r.fake } } as never);
	cold.useInkFolder(NEW);
	const loaded = await cold.load(id);
	expect(loaded?.damaged, "the page in the new folder reads").toBeFalsy();
	for (const s of strokes) {
		expect(loaded?.data.strokes.find((t) => t.id === s.id), `the open shows ${s.id} as drawn`).toEqual(s);
	}
}

async function keptPageInNew(r: Rig, strokes: InkStroke[]): Promise<string> {
	const own = pages(r, strokes, NEW).filter((path) => path !== `${NEW}/${SHARED}.json`);
	expect(own.length, "one page of its own in the new folder holds the strokes").toBe(1);
	const path = own[0]!;
	expect(path.endsWith(".json") && !path.includes(".conflict") && !path.endsWith(".tmp"), "a page, not a copy").toBe(true);
	const id = (JSON.parse(r.fake.files.get(path)!) as { pageId: string }).pageId;
	expect(id, "under an id of its own").not.toBe(SHARED);
	await opensInNew(r, id, strokes);
	const found = await findInkOffPage(r.fake, r.store.inkFolders(), { censusReady: true, notesFor: (pid) => (pid === SHARED ? [A] : []), pdfHeadAt: async () => null });
	expect(found.ready).toBe(true);
	const row = found.rows.find((x) => x.pageId === id);
	expect(row, "Find Ink lists the page").toMatchObject({ kind: "live", notes: [], readable: true });
	expect(canRecover(row!), "with New note").toBe(true);
	return id;
}

it("a note whose ink file a newer build wrote: a hide during a move from a custom folder leaves its fresh strokes in the new folder, and the open shows them", async () => {
	const { r, s } = await unwritable("newer-moved");
	const move = await startMove(r);
	r.plugin.flushOnHide();
	await turns();
	expect(pages(r, [s], OLD), "the hide wrote no page into the folder being moved").toEqual([]);
	await finishMove(r, move);
	console.log("after the move", JSON.stringify(held(r, [s])));
	expect(pages(r, [s], OLD), "no page in the old folder holds the fresh stroke").toEqual([]);
	await keptPageInNew(r, [s]);
	expect(parsePage(r.fake.files.get(`${NEW}/${SHARED}.json`)!, SHARED).futureVersion, "the note's own file moved, as written").toBe(99);
});

it("a held note: a hide during a move from a custom folder leaves the held strokes on a page of their own in the new folder, and the close puts them on the note there", async () => {
	const { r, s } = await heldNote("held-moved");
	const move = await startMove(r);
	r.plugin.flushOnHide();
	await turns();
	expect(pages(r, [s], OLD), "the hide wrote no page into the folder being moved").toEqual([]);
	await finishMove(r, move);
	console.log("after the move", JSON.stringify(held(r, [s])));
	expect(pages(r, [s], OLD), "no page in the old folder holds the held stroke").toEqual([]);
	expect(pages(r, [s], NEW).length, "a page in the new folder holds the held stroke").toBeGreaterThan(0);
	await keptPageInNew(r, [s]);
	const onNote = (): string[] => parsePage(r.fake.files.get(`${NEW}/${SHARED}.json`)!, SHARED).data.strokes.map((t) => t.id);
	expect(onNote(), "not on the note yet").toEqual(["orig"]);
	const tasks: Array<() => Promise<void>> = [];
	r.plugin.flushOnQuit({ add: (run: () => Promise<void>) => tasks.push(run) });
	const quit = Promise.all(tasks.map((run) => run()));
	await pastEveryTimer();
	await quit;
	expect(onNote(), "once on the note").toEqual(["orig", s.id]);
	await opensInNew(r, SHARED, [stroke("orig", 5), s]);
});

it("a quit right after a hide during a move: once the quit's work is done, the fresh strokes are in the new folder and none in the old", async () => {
	const { r, s } = await unwritable("newer-quit");
	const move = await startMove(r);
	r.plugin.flushOnHide();
	await turns();
	expect(pages(r, [s], OLD), "the hide wrote no page into the folder being moved").toEqual([]);
	const tasks: Array<() => Promise<void>> = [];
	r.plugin.flushOnQuit({ add: (run: () => Promise<void>) => tasks.push(run) });
	expect(tasks.length, "precondition: the quit holds the window for unsaved ink").toBeGreaterThan(0);
	let quitDone = false;
	const quit = Promise.all(tasks.map((run) => run())).then(() => (quitDone = true));
	await turns();
	move.resume();
	for (let ms = 0; ms < WRITE_RETRY_MS - 200 && !quitDone; ms += 50) await vi.advanceTimersByTimeAsync(50);
	expect(quitDone, "the quit's work is done inside its bound").toBe(true);
	await quit;
	console.log("when the quit's work was done", JSON.stringify(held(r, [s])));
	expect(pages(r, [s], OLD), "no page in the old folder holds the fresh stroke").toEqual([]);
	expect(pages(r, [s], NEW).length, "the quit's own save put the fresh stroke in the new folder").toBe(1);
	await pastEveryTimer();
	expect(await move.done).toMatchObject({ kind: "moved" });
	await keptPageInNew(r, [s]);
});

it("a move that holds writes after the hide sent its page, before the page's check: the page still reaches the new folder", async () => {
	const { r, s } = await unwritable("newer-window");
	let land!: () => void;
	const landed = new Promise<void>((resolve) => (land = resolve));
	let waiting = true;
	const write = r.fake.write.bind(r.fake);
	r.fake.write = async (path: string, data: string) => {
		if (waiting && path.startsWith(`${OLD}/`) && !path.startsWith(NOTE_FILE)) {
			waiting = false;
			await landed;
		}
		return write(path, data);
	};
	r.plugin.flushOnHide();
	await turns();
	expect(waiting, "precondition: the hide sent its page").toBe(false);
	r.store.holdWrites();
	let go!: () => void;
	r.fake.afterList = new Promise<void>((resolve) => (go = resolve));
	const before = r.fake.listed;
	const migrated = migrateInkFolder(r.fake, OLD, NEW);
	await turns();
	expect(r.fake.listed, "precondition: the move listed the old folder").toBeGreaterThan(before);
	land();
	await turns();
	r.fake.afterList = null;
	go();
	await migrated;
	r.store.useInkFolder(NEW);
	r.store.releaseWrites();
	await pastEveryTimer();
	console.log("after the move", JSON.stringify(held(r, [s])));
	await keptPageInNew(r, [s]);
});

it("control: a hide with no move writes the page of its own at once, before anything is awaited, as before", async () => {
	const { r, s } = await unwritable("newer-still");
	const writes = r.fake.log.length;
	r.plugin.flushOnHide();
	const handed = r.fake.log.slice(writes).filter((l) => l.startsWith(`write ${OLD}/`) && !l.includes(SHARED));
	expect(handed.length, "the page went to the adapter in the hide itself").toBe(1);
	expect(held(r, [s]), "the page of its own in the configured folder holds the stroke").toEqual([handed[0]!.slice("write ".length)]);
	expect(r.store.hasAnyQueuedWrite(), "and not through the store's queue").toBe(false);
	await pastEveryTimer();
	const pages = held(r, [s]);
	expect(pages.length).toBe(1);
	expect(pages[0]!.startsWith(`${OLD}/`)).toBe(true);
	const id = (JSON.parse(r.fake.files.get(pages[0]!)!) as { pageId: string }).pageId;
	const cold = new PageStore({ vault: { adapter: r.fake } } as never);
	cold.useInkFolder(OLD);
	const loaded = await cold.load(id);
	expect(loaded?.data.strokes.find((t) => t.id === s.id), "the page opens with the stroke").toEqual(s);
});

async function hideWithSendOut(r: Rig, from: string, to: string, where: "settle" | "hold"): Promise<{ listedWhileOut: boolean }> {
	const { plugin, store, fake } = r;
	let saved = from;
	plugin.persistSettings = async () => {
		saved = plugin.settings.inkFolder;
	};
	let land!: () => void;
	const landed = new Promise<void>((resolve) => (land = resolve));
	let out = false;
	const write = fake.write.bind(fake);
	fake.write = async (path: string, data: string) => {
		const own = path.startsWith(`${from}/`) && path.endsWith(".json") && !path.startsWith(`${from}/${SHARED}`) && !path.includes(".conflict");
		if (own && !out) {
			out = true;
			await landed;
		}
		return write(path, data);
	};
	let hidden = false;
	const hide = (): void => {
		if (hidden) return;
		hidden = true;
		plugin.flushOnHide();
	};
	if (where === "settle") {
		const flush = store.flush.bind(store);
		store.flush = async () => {
			await flush();
			hide();
		};
	} else {
		const hold = store.holdWrites.bind(store);
		store.holdWrites = () => {
			hide();
			hold();
		};
	}
	const before = fake.listed;
	const done = plugin.changeInkFolder(to) as Promise<void>;
	for (let i = 0; i < 50 && !hidden; i++) await vi.advanceTimersByTimeAsync(1);
	expect(hidden, "precondition: the hide came inside the move").toBe(true);
	expect(out, "precondition: the hide's page is on its way to the disk").toBe(true);
	await turns();
	const listedWhileOut = fake.listed > before;
	land();
	await turns();
	await done;
	await turns();
	expect(saved, "precondition: the move ran to its end and saved the new folder").toBe(to);
	expect(r.store.inkFolder()).toBe(to);
	return { listedWhileOut };
}

async function foundAfterMove(r: Rig, strokes: InkStroke[], from: string, to: string): Promise<void> {
	console.log("as the move ends", JSON.stringify(held(r, strokes)));
	expect(pages(r, strokes, from), "no page in the old folder holds the fresh strokes").toEqual([]);
	const own = pages(r, strokes, to).filter((path) => path !== `${to}/${SHARED}.json`);
	expect(own.length, "a page of its own in the new folder holds the fresh strokes as the move ends").toBe(1);
	const disk = new ListingAdapter();
	for (const dir of r.fake.dirs) disk.dirs.add(dir);
	for (const [path, text] of r.fake.files) disk.externalWrite(path, text);
	const id = (JSON.parse(disk.files.get(own[0]!)!) as { pageId: string }).pageId;
	const cold = new PageStore({ vault: { adapter: disk } } as never);
	cold.useInkFolder(to);
	const loaded = await cold.load(id);
	expect(loaded?.damaged, "the page reads").toBeFalsy();
	for (const s of strokes) expect(loaded?.data.strokes.find((t) => t.id === s.id), `a cold open shows ${s.id}`).toEqual(s);
	const found = await findInkOffPage(disk, cold.inkFolders(), { censusReady: true, notesFor: (pid) => (pid === SHARED ? [A] : []), pdfHeadAt: async () => null });
	expect(found.ready).toBe(true);
	const row = found.rows.find((x) => x.pageId === id && x.path.startsWith(`${to}/`));
	expect(row, "Find Ink lists the page in the new folder").toMatchObject({ kind: "live", notes: [], readable: true });
	expect(canRecover(row!), "with New note").toBe(true);
}

const MOVES: Array<[string, string]> = [[OLD, NEW], [".handwriting", "handwriting"], ["handwriting", ".handwriting"]];

for (const [from, to] of MOVES) {
	for (const where of ["settle", "hold"] as const) {
		it(`a newer-format note, ${from} to ${to}: a hide ${where === "settle" ? "just after the move's settle" : "as the move takes the hold"}, its page still on its way: the move waits for it, and its strokes are in ${to} as the move ends`, async () => {
			const { r, s } = await unwritable(`late-${where}`, from);
			const { listedWhileOut } = await hideWithSendOut(r, from, to, where);
			await foundAfterMove(r, [s], from, to);
			expect(listedWhileOut, "the move did not list the old folder while the hide's page was on its way").toBe(false);
		});
	}
}

it("a held note, Ink to New: a hide as the move takes the hold, its page still on its way: the move waits for it, and the held strokes are in New as the move ends", async () => {
	const { r, s } = await heldNote("late-held");
	const { listedWhileOut } = await hideWithSendOut(r, OLD, NEW, "hold");
	await foundAfterMove(r, [s], OLD, NEW);
	expect(listedWhileOut, "the move did not list the old folder while the hide's page was on its way").toBe(false);
});

it("a hide while the move's settle waits on another page's save, its page landed and its check still writing it: the move waits for the check, and the page is in New only, with its later saves", async () => {
	const { r, s } = await unwritable("late-check");
	const { plugin, store, fake } = r;
	let other!: () => void;
	const slow = new Promise<void>((resolve) => (other = resolve));
	void store.chain("another-page", () => slow);
	let land!: () => void;
	const landed = new Promise<void>((resolve) => (land = resolve));
	let own: string | null = null;
	let checking = false;
	const write = fake.write.bind(fake);
	fake.write = async (path: string, data: string) => {
		const kept = path.startsWith(`${OLD}/`) && path.endsWith(".json") && !path.startsWith(NOTE_FILE) && !path.includes(".conflict");
		if (kept && own === null) own = path;
		else if (path === own && !checking) {
			checking = true;
			await landed;
		}
		return write(path, data);
	};
	const before = fake.listed;
	const done = plugin.changeInkFolder(NEW) as Promise<void>;
	await turns();
	expect(store.movingFolder, "precondition: the move is still settling").toBe(false);
	plugin.flushOnHide();
	await turns();
	expect(checking, "precondition: the page landed and its check is writing it again").toBe(true);
	other();
	await turns();
	const listedWhileOut = fake.listed > before;
	land();
	await turns();
	await done;
	expect(store.inkFolder(), "precondition: the move ran to its end").toBe(NEW);
	await pastEveryTimer();
	console.log("after the move and every timer", JSON.stringify(held(r, [s])));
	expect(pages(r, [s], OLD), "no page in the old folder holds the fresh stroke").toEqual([]);
	const id = await keptPageInNew(r, [s]);
	expect(store.pinnedPath(id), "a later save of the page goes to the new folder").toBe(`${NEW}/${id}.json`);
	expect(listedWhileOut, "the move did not list the old folder while the check was still writing").toBe(false);
});

it("a quit after a hide during a move that outlasts the quit's cap: the quit's flush and settings save still run before the window goes", async () => {
	const { r } = await unwritable("quit-long-move");
	const move = await startMove(r);
	r.plugin.flushOnHide();
	await turns();
	let settingsSaves = 0;
	r.plugin.flushSettings = async () => {
		settingsSaves++;
	};
	const tasks: Array<() => Promise<void>> = [];
	r.plugin.flushOnQuit({ add: (run: () => Promise<void>) => tasks.push(run) });
	expect(tasks.length, "precondition: the quit holds the window for unsaved ink").toBeGreaterThan(0);
	let quitDone = false;
	let savesWhenDone = -1;
	const quit = Promise.all(tasks.map((run) => run())).then(() => {
		quitDone = true;
		savesWhenDone = settingsSaves;
	});
	for (let ms = 0; ms < 3500 && !quitDone; ms += 50) await vi.advanceTimersByTimeAsync(50);
	expect(quitDone, "precondition: the quit's work ended").toBe(true);
	expect(r.store.movingFolder, "precondition: the move is still running").toBe(true);
	expect(savesWhenDone, "the quit's settings save ran before the window went").toBeGreaterThan(0);
	await quit;
	await finishMove(r, move);
});

function quitting(r: Rig): { ended: () => Promise<void> } {
	const tasks: Array<() => Promise<void>> = [];
	r.plugin.flushOnQuit({ add: (run: () => Promise<void>) => tasks.push(run) });
	expect(tasks.length, "precondition: the quit holds the window for unsaved ink").toBeGreaterThan(0);
	let done = false;
	void Promise.all(tasks.map((run) => run())).then(() => (done = true));
	return {
		ended: async () => {
			for (let ms = 0; ms < 3500 && !done; ms += 50) await vi.advanceTimersByTimeAsync(50);
			expect(done, "precondition: the quit's work ended").toBe(true);
		},
	};
}

async function strokeOnSlowRead(r: Rig, name: string): Promise<{ s: InkStroke; land: () => Promise<void> }> {
	r.plugin.pageIds.register(A, SHARED);
	let go!: () => void;
	const landed = new Promise<void>((resolve) => (go = resolve));
	let asked = false;
	const read = r.fake.read.bind(r.fake);
	r.fake.read = async (path: string) => {
		if (path === NOTE_FILE && !asked) {
			asked = true;
			await landed;
		}
		return read(path);
	};
	void inlineInk.ensureLoaded(A);
	await turns();
	expect(asked, "precondition: the note's ink file is being read").toBe(true);
	const s = draw(name, 30);
	await turns();
	expect(r.store.scheduled.has(SHARED), "precondition: the stroke waits on the read, and no save of the page was asked").toBe(false);
	expect(held(r, [s]), "precondition: no file holds the stroke").toEqual([]);
	return {
		s,
		land: async () => {
			go();
			await vi.advanceTimersByTimeAsync(10);
			expect(r.store.scheduled.has(SHARED), "precondition: the stroke reached the queue after the quit began").toBe(true);
		},
	};
}

async function startLongMove(r: Rig): Promise<{ resume: () => void; done: Promise<unknown> }> {
	const move = await startMove(r);
	r.fake.afterList = null;
	return move;
}

function pageAhead(r: Rig, path: string, id: string): InkStroke[] {
	const page = (JSON.parse(r.fake.files.get(path)!) as { page: unknown }).page;
	return parsePage(JSON.stringify(page), id).data.strokes;
}

async function opensAtNextStart(r: Rig, s: InkStroke): Promise<void> {
	const disk = new ListingAdapter();
	for (const dir of r.fake.dirs) disk.dirs.add(dir);
	for (const [path, text] of r.fake.files) disk.externalWrite(path, text);
	const cold = new PageStore({ vault: { adapter: disk } } as never);
	cold.useInkFolder(OLD);
	const loaded = await cold.load(SHARED);
	expect(loaded?.data.strokes.find((t) => t.id === s.id), "the next start shows the stroke as drawn").toEqual(s);
	expect(loaded?.data.strokes.some((t) => t.id === "orig"), "beside the note's older ink").toBe(true);
}

it("a quit during a move that never ends, the note's ink file read only after the quit began: the stroke that waited on it is in one file beside the page", async () => {
	const r = rig(false);
	const move = await startLongMove(r);
	const { s, land } = await strokeOnSlowRead(r, "late-read");
	const quit = quitting(r);
	await land();
	await quit.ended();
	expect(r.store.movingFolder, "precondition: the move is still running").toBe(true);
	console.log("as the window goes", JSON.stringify(held(r, [s])));
	expect(held(r, [s]), "one file beside the page holds the stroke").toEqual([`${NOTE_FILE}.flush`]);
	expect(pageAhead(r, `${NOTE_FILE}.flush`, SHARED)).toContainEqual(s);
	await opensAtNextStart(r, s);
	await finishMove(r, move);
	await opensInNew(r, SHARED, [s]);
});

it("a quit during a move that never ends, a held note's stroke queued by the quit's own close saves: the stroke is in one file beside the page", async () => {
	const { r, s } = await heldNote("late-held-quit");
	const move = await startLongMove(r);
	vi.spyOn(console, "error").mockImplementation(() => undefined);
	const quit = quitting(r);
	expect(r.store.hasAnyQueuedWrite(), "precondition: the stroke is in no queue as the quit begins").toBe(false);
	await quit.ended();
	expect(r.store.movingFolder, "precondition: the move is still running").toBe(true);
	console.log("as the window goes", JSON.stringify(held(r, [s])));
	expect(held(r, [s]), "one file beside the page holds the stroke").toEqual([`${NOTE_FILE}.flush`]);
	expect(pageAhead(r, `${NOTE_FILE}.flush`, SHARED)).toContainEqual(s);
	await opensAtNextStart(r, s);
	await finishMove(r, move);
	await opensInNew(r, SHARED, [s]);
});

it("a quit during a move that never ends, a stroke on a newer-format note queued by the quit's own close saves: the stroke is in one file, under an id of its own", async () => {
	const { r, s } = await unwritable("late-newer-quit");
	const move = await startLongMove(r);
	const quit = quitting(r);
	expect(r.store.hasAnyQueuedWrite(), "precondition: the stroke is in no queue as the quit begins").toBe(false);
	await quit.ended();
	expect(r.store.movingFolder, "precondition: the move is still running").toBe(true);
	const files = held(r, [s]);
	console.log("as the window goes", JSON.stringify(files));
	expect(files.length, "one file holds the stroke").toBe(1);
	const name = new RegExp(`^${OLD}/([^/]+)\\.json\\.flush$`).exec(files[0]!);
	expect(name, "written ahead of its save, in the folder the settings still name").not.toBeNull();
	expect(name![1], "under an id of its own").not.toBe(SHARED);
	expect(pageAhead(r, files[0]!, name![1]!)).toContainEqual(s);
	await finishMove(r, move);
	await keptPageInNew(r, [s]);
});

it("control: a quit during a move that ends inside the quit's wait: the stroke is saved in the page in the new folder, and no file is written beside it", async () => {
	const r = rig(false);
	const move = await startLongMove(r);
	const { s, land } = await strokeOnSlowRead(r, "move-ends");
	const quit = quitting(r);
	await land();
	await vi.advanceTimersByTimeAsync(300);
	move.resume();
	await quit.ended();
	expect(await move.done, "precondition: the move ended").toMatchObject({ kind: "moved" });
	console.log("as the window goes", JSON.stringify(held(r, [s])));
	expect(held(r, [s]), "the page in the new folder holds the stroke, and no other file").toEqual([`${NEW}/${SHARED}.json`]);
	expect(r.fake.log.filter((l) => l.includes(".flush")), "no file was written ahead of the save").toEqual([]);
	await opensInNew(r, SHARED, [s]);
});

it("control, no move: a quit dispatches the store's queue once, as it begins, and saves the stroke in its page", async () => {
	const r = rig(false);
	const { s, land } = await strokeOnSlowRead(r, "no-move");
	const dispatched = vi.spyOn(r.store, "flushDispatch");
	const quit = quitting(r);
	await land();
	await quit.ended();
	expect(dispatched, "the quit's one dispatch").toHaveBeenCalledTimes(1);
	expect(held(r, [s])).toEqual([NOTE_FILE]);
});

const DECK_FILE = `${slidesSidecarId("deck-note")}.json`;
const KEPT = slidesSidecarId("kept");
async function heldPresentation(r: Rig): Promise<{ s: InkStroke; bytes: string }> {
	const id = slidesSidecarId("deck-note");
	const page: PageData = { ...emptyPage(id), surface: "slides", coordSpace: "slide-logical", deck: { width: 960, height: 700 },
		slides: [{ index: 0, hash: sectionHash("slide 0") }], strokes: [{ ...stroke("shown", 40), page: pageOfSlide(0) }] };
	const bytes = serializePage(page, 3);
	r.fake.externalWrite(`${OLD}/${DECK_FILE}`, bytes);
	const writer = newPageWriter("slides");
	const doc = new FakeDoc();
	const scans: Array<() => void> = [];
	vi.stubGlobal("MutationObserver", class {
		constructor(cb: () => void) { scans.push(cb); }
		observe(): void {}
		disconnect(): void {}
	});
	vi.stubGlobal("activeDocument", doc);
	const host: SlidesInkHost = {
		documents: () => [doc as unknown as Document],
		activeFilePath: () => "Deck.md",
		readSource: async () => "slide 0",
		readPageId: () => "deck-note",
		claimId: async () => ({ pageId: "deck-note" }),
		newPageId: () => "kept",
		loadSidecar: (pageId, options) => r.store.load(pageId, options),
		scheduleSidecar: (pageId, data) => r.store.schedule(pageId, data, writer),
		hasQueuedSidecar: (pageId) => r.store.hasQueuedWrite(pageId),
		sidecarThere: async (pageId) => (await r.store.resolveFor(pageId)).found,
		saveSidecarNow: (pageId, data) => r.store.saveNow(pageId, data, writer),
		duplicateLockedWith: () => null,
		nib: () => ({ tool: "pen", color: "#123456", width: 2 }),
		eraserRadiusPx: () => 12,
		eraseWholeStrokes: () => true,
		notify: () => undefined,
		buildId: "hide-during-ink-folder-move-test",
	};
	setSlidesInk(true, host);
	const container = new FakeEl("div", doc);
	const reveal = new FakeEl("div", doc);
	const slides = new FakeEl("div", doc);
	reveal.rect = { left: 0, top: 0, width: 1000, height: 800 };
	reveal.clientWidth = 1000;
	reveal.clientHeight = 800;
	slides.rect = { left: 20, top: 25, width: 480, height: 350 };
	slides.clientWidth = 960;
	slides.clientHeight = 700;
	const section = new FakeEl("section", doc);
	section.textContent = "slide 0";
	section.classes.add("present");
	slides.children.push(section);
	(container as unknown as { querySelector: (s: string) => FakeEl | null }).querySelector = (s) => (s === ".reveal" ? reveal : null);
	(reveal as unknown as { querySelector: (s: string) => FakeEl | null }).querySelector = (s) => (s === ".slides" ? slides : null);
	doc.container = container;
	for (const scan of scans) scan();
	const deck = activeSlidesActions(doc as unknown as Document) as unknown as SlidesDeck;
	expect(deck, "precondition: the presentation is open").not.toBeNull();
	for (let i = 0; i < 12; i++) await vi.advanceTimersByTimeAsync(0);
	doc.flushFrames();
	expect(deck.futureLocked, "precondition: a newer build wrote its ink file").toBe(true);
	const drawn = (): InkStroke[] => [...deck.strokes.values()].flat().filter((s) => s.id !== "shown");
	let time = 0;
	const pen = (type: string, at: number, buttons: number): void => {
		reveal.dispatch({ type, pointerId: 1, pointerType: "pen", isPrimary: true, buttons, button: 0, clientX: at, clientY: at,
			pressure: 0.5, timeStamp: (time += 20), preventDefault: () => undefined, stopPropagation: () => undefined });
	};
	pen("pointerdown", 200, 1);
	pen("pointermove", 250, 1);
	pen("pointermove", 300, 1);
	doc.flushFrames();
	pen("pointerup", 300, 0);
	doc.flushFrames();
	expect(drawn(), "precondition: one stroke is drawn on the presentation").toHaveLength(1);
	const s = drawn()[0]!;
	await pastEveryTimer();
	expect(r.store.hasAnyQueuedWrite(), "precondition: the stroke is in no queue").toBe(false);
	expect(held(r, [s]), "precondition: no file holds the stroke").toEqual([]);
	return { s, bytes };
}

it("a quit during a move that never ends, a presentation held on a newer file: its stroke is in one file, and the settings are saved", async () => {
	const r = rig(false);
	const { s, bytes } = await heldPresentation(r);
	const move = await startLongMove(r);
	let settingsSaves = 0;
	r.plugin.flushSettings = async () => {
		settingsSaves++;
	};
	const quit = quitting(r);
	await quit.ended();
	expect(r.store.movingFolder, "precondition: the move is still running").toBe(true);
	console.log("as the window goes", JSON.stringify(held(r, [s])));
	expect(held(r, [s]), "one file holds the stroke, in the folder the settings still name").toEqual([`${OLD}/${KEPT}.json.flush`]);
	expect(pageAhead(r, `${OLD}/${KEPT}.json.flush`, KEPT).map((t) => t.id), "the ink drawn here, and not the file's own").toEqual([s.id]);
	expect(settingsSaves, "the quit's settings save ran before the window went").toBeGreaterThan(0);
	expect(r.fake.files.get(`${OLD}/${DECK_FILE}`), "the presentation's own file keeps its bytes").toBe(bytes);
	await finishMove(r, move);
	expect(pages(r, [s], NEW), "the page is saved in the new folder once the move has ended").toEqual([`${NEW}/${KEPT}.json`]);
});

it("a quit during a move that ends inside the quit's wait, a presentation held on a newer file: its page of its own is in the new folder", async () => {
	const r = rig(false);
	const { s, bytes } = await heldPresentation(r);
	const move = await startLongMove(r);
	const quit = quitting(r);
	await vi.advanceTimersByTimeAsync(300);
	expect(r.store.movingFolder, "precondition: the quit waits for the move").toBe(true);
	move.resume();
	await quit.ended();
	expect(await move.done, "precondition: the move ended").toMatchObject({ kind: "moved" });
	console.log("as the window goes", JSON.stringify(held(r, [s])));
	expect(held(r, [s]), "one page in the new folder holds the stroke, and no other file").toEqual([`${NEW}/${KEPT}.json`]);
	expect(r.fake.log.filter((l) => l.includes(".flush")), "no file was written ahead of the save").toEqual([]);
	expect(r.fake.files.get(`${NEW}/${DECK_FILE}`), "the presentation's own file moved, as written").toBe(bytes);
	const cold = new PageStore({ vault: { adapter: r.fake } } as never);
	cold.useInkFolder(NEW);
	expect((await cold.load(KEPT))?.data.strokes.map((t) => t.id), "a cold open of the page shows the ink drawn here").toEqual([s.id]);
});
