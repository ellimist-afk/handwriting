import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TFile, type Tasks } from "obsidian";
import HandwritingPlugin from "../main";
import { RECYCLE_GRACE_MS } from "../ink/RecycleOnDelete";
import type { InkStroke } from "../ink/Stroke";
import { inlineInk } from "../inline/InkOverlay";
import { claimMarkdown } from "../inline/InlineClaim";
import type { InlineInkHost } from "../inline/InlineInkStore";
import { emptyPage, serializePage } from "../model/PageData";
import { PageIdIndex } from "../model/PageIdIndex";
import { FakeAdapter, gate } from "../persistence/FakeAdapter";
import { scanForForks } from "../persistence/ForkResolution";
import { findSplitInk } from "../persistence/SplitInk";
import { findInkOffPage } from "../recover/FindInk";
import { PageStore } from "../persistence/PageStore";
import { rowFor, runFind } from "../../test/recover/findHarness";
import { ReplaceDisk, rig } from "../../test/recover/replaceHarness";
import { replaceRow } from "../recover/ReplaceInk";
import { replaceHostFor } from "../recover/ReplaceInkHost";

const BOARD = "Boards/Plan.canvas";
const ID = "28863848-6689-4e70-9405-2632b4ab30ad.board";
const NOTE = "Journal.md";
const OWN = "ordinary-page";
const file = (id: string) => `.handwriting/${id}.json`;
const stroke = (id: string): InkStroke => ({
	id, tool: "pen", color: "#111111", width: 2, createdAt: 1,
	points: [{ x: 10, y: 10, pressure: 0.5, t: 0 }, { x: 20, y: 20, pressure: 0.5, t: 8 }],
	bbox: { x: 10, y: 10, width: 10, height: 10 },
});
const original = serializePage({
	...emptyPage(ID), surface: "canvas-board", boardPaths: [BOARD], strokes: [stroke("board-line")],
});
const noteBytes = serializePage({ ...emptyPage(OWN), surface: "inline", strokes: [stroke("note-line")] });
const ids = (strokes: readonly InkStroke[]) => strokes.map(s => s.id);
const snapshot = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
type Owners = Record<string, string>;

function session(fake: FakeAdapter, owners: Owners, noteId?: string) {
	const note = Object.assign(new TFile(), { path: NOTE, extension: "md", basename: "Journal" });
	const board = Object.assign(new TFile(), { path: BOARD, extension: "canvas", basename: "Plan" });
	const state = { listed: !!noteId, cached: !!noteId, noteId };
	const external = { disk: { boardOwners: snapshot(owners) }, gate: null as Promise<void> | null, saving: false };
	const cache = (path: string) => path === NOTE && state.cached
		? { frontmatter: { "handwriting-page-id": state.noteId }, sections: [{ type: "yaml" }, { type: "paragraph" }] }
		: null;
	const byPath = (path: string) => path === BOARD ? board : path === NOTE && state.listed ? note : null;
	const plugin = Object.create(HandwritingPlugin.prototype) as HandwritingPlugin;
	const store = new PageStore({ vault: { adapter: fake } } as never);
	Object.assign(plugin, {
		store, pageIdWatchReady: true, pageIds: new PageIdIndex(), ambiguousIds: new Map(),
		declaimTimers: new Map(), declaimedPaths: new Set(), resolvingDuplicates: new Set(), pendingRecycle: new Map(),
		badPageIds: new Set(),
		settingsDirty: false, settingsWriting: null, settingsTimer: null, settingsWriteAgain: false,
		loadData: async () => snapshot(external.disk),
		saveData: async (data: { boardOwners: Owners }) => {
			external.saving = true;
			const sent = snapshot(data);
			if (external.gate) await external.gate;
			external.disk = sent;
			external.saving = false;
		},
		persistOwners: () => undefined,
		applyRuntimeSettings: () => undefined, refreshSettingSurfaces: () => undefined,
		pdfStore: { parkedInk: () => false, settle: async () => undefined },
		registerEvent: () => undefined,
		app: {
			workspace: { on: () => ({}), onLayoutReady: () => undefined, getLeavesOfType: () => [] },
			vault: {
				adapter: fake, on: () => ({}), getFileByPath: byPath, getAbstractFileByPath: byPath,
				getMarkdownFiles: () => state.listed ? [note] : [],
				getFiles: () => state.listed ? [note, board] : [board],
			},
			metadataCache: { getCache: cache, getFileCache: (f: TFile) => cache(f.path) },
		},
	});
	plugin.settings = plugin.settingsFrom(snapshot(external.disk));
	plugin.settingsBaseline = plugin.settingsSnapshot(plugin.settings);
	plugin.startBoardInk();
	if (noteId) {
		const host: InlineInkHost = {
			readPageId: path => plugin.notePageId(path),
			claimId: (path, id) => plugin.claimNotePageId(path, id),
			loadSidecar: id => store.load(id),
			scheduleSidecar: (id, page) => store.schedule(id, page),
			scheduleSidecarNow: (id, page) => store.saveNow(id, page),
			prepareExternalAdoption: (id, page) => store.prepareExternalAdoption(id, page),
			acceptExternalAdoption: prepared => store.acceptExternalAdoption(prepared),
			sidecarChanged: id => store.externallyChanged(id),
			hasQueuedWrite: id => store.hasQueuedWrite(id),
			sidecarLanded: page => store.hasLanded(page),
			panesQuiet: () => true,
			notify: () => undefined,
		};
		inlineInk.attachHost(host);
		plugin.buildPageIdIndex();
	}
	return { plugin, store, fake, note, state, external, boards: plugin.boardStore! };
}

function fixture(id: string) {
	const fake = new FakeAdapter();
	fake.externalWrite(file(ID), original);
	fake.externalWrite(file(OWN), noteBytes);
	Object.assign(fake, {
		list: async (root: string) => ({
			files: [...fake.files.keys()].filter(p => p.slice(0, p.lastIndexOf("/")) === root), folders: [],
		}),
	});
	return session(fake, { [ID]: BOARD }, id);
}

beforeEach(() => {
	vi.stubGlobal("window", globalThis);
	vi.useFakeTimers();
});

afterEach(() => {
	inlineInk.handleDelete(NOTE);
	(inlineInk as unknown as { host: InlineInkHost | null }).host = null;
	vi.restoreAllMocks();
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe("a note whose handwriting-page-id names a board", () => {
	it("I2: opening the note never reads the board, even if the note renderer would ignore its surface", async () => {
		const r = fixture(ID);
		const read = vi.spyOn(r.fake, "read");
		await inlineInk.ensureLoaded(NOTE);
		expect(ids(inlineInk.strokes(NOTE))).toEqual([]);
		expect(r.fake.files.get(file(ID))).toBe(original);
		expect(read.mock.calls.map(([path]) => path), "physical reads caused by the note").not.toContain(file(ID));
	});

	for (const cached of [true, false]) {
		it(`I3 and I4: deleting the note leaves the live board intact when the metadata cache is ${cached ? "present" : "gone"}`, async () => {
			const r = fixture(ID);
			r.state.listed = false;
			r.state.cached = cached;
			await r.plugin.onFileDeleted(r.note);
			r.state.cached = false;
			inlineInk.handleDelete(NOTE);
			await vi.advanceTimersByTimeAsync(RECYCLE_GRACE_MS - 1);
			expect(r.fake.files.get(file(ID)), "before grace").toBe(original);
			await vi.advanceTimersByTimeAsync(1);
			await r.store.flush();
			const locations = [...r.fake.files].filter(([, bytes]) => bytes === original).map(([path]) => path);
			const visible = ids(await r.boards.open(BOARD));
			expect.soft(locations, "board ink locations").toEqual([file(ID)]);
			expect.soft(visible, "the board after note deletion").toEqual(["board-line"]);
		});
	}

	it("I5: correcting the copied property on a closed note cannot move the board ink beside the note", async () => {
		const r = fixture(ID);
		r.state.noteId = OWN;
		r.plugin.checkPageIdentity(NOTE);
		await vi.advanceTimersByTimeAsync(2 * RECYCLE_GRACE_MS);
		await r.store.flush();
		expect(r.plugin.pageIds.owner(OWN), "the metadata change was processed").toBe(NOTE);
		expect.soft([...r.fake.files].filter(([, text]) => text.includes("board-line")).map(([path]) => path)).toEqual([file(ID)]);
		expect.soft(ids(await r.boards.open(BOARD))).toEqual(["board-line"]);
	});

	it("I2, first stroke: the note's first claim never adopts the board's id; the note's own id replaces it", () => {
		for (const named of [ID, ID.toUpperCase()]) {
			const claim = claimMarkdown(`---\nhandwriting-page-id: ${named}\n---\nJournal\n`, OWN);
			expect(claim.pageId).toBe(OWN);
			expect(claim.changed).toBe(true);
			expect(claim.content).toContain(`handwriting-page-id: ${OWN}`);
			expect(claim.content).not.toContain(named);
		}
	});

	it("I3 and I4, ledger read: the note ledger never names the board's id", () => {
		const r = fixture(ID);
		expect(r.plugin.recentPageIdFor(r.note)).toBeUndefined();
		expect(r.plugin.pageIds.owner(ID)).toBeUndefined();
	});

	it("I3 and I4, earlier ledger: a ledger that names the board's id for the note still leaves the board's ink at the note's delete", async () => {
		const r = fixture(ID);
		r.plugin.pageIds.register(NOTE, ID);
		r.state.listed = false;
		r.state.cached = false;
		await r.plugin.onFileDeleted(r.note);
		inlineInk.handleDelete(NOTE);
		await vi.advanceTimersByTimeAsync(RECYCLE_GRACE_MS);
		await r.store.flush();
		expect([...r.fake.files].filter(([, bytes]) => bytes === original).map(([path]) => path), "board ink locations").toEqual([file(ID)]);
		expect(ids(await r.boards.open(BOARD))).toEqual(["board-line"]);
	});

	it("I5, earlier ledger: correcting the property on a note whose ledger names the board's id cannot move the board ink", async () => {
		const r = fixture(ID);
		r.plugin.pageIds.register(NOTE, ID);
		r.state.noteId = OWN;
		r.plugin.checkPageIdentity(NOTE);
		await vi.advanceTimersByTimeAsync(2 * RECYCLE_GRACE_MS);
		await r.store.flush();
		expect(r.plugin.pageIds.owner(OWN), "the metadata change was processed").toBe(NOTE);
		expect([...r.fake.files].filter(([, text]) => text.includes("board-line")).map(([path]) => path)).toEqual([file(ID)]);
		expect(ids(await r.boards.open(BOARD))).toEqual(["board-line"]);
	});
});

describe("quit and a first stroke's owners row", () => {
	it("I7: quit waits for the first stroke's owner to land even after the ink file finished", async () => {
		const r = session(new FakeAdapter(), {});
		const hold = gate();
		r.external.gate = hold.promise;
		try {
			await r.boards.open(BOARD);
			r.boards.commit(BOARD, [stroke("first")]);
			await r.boards.flush(BOARD);
			await r.store.flush();
			await vi.advanceTimersByTimeAsync(0);
			const id = r.boards.idForPath(BOARD)!;
			expect(r.fake.files.has(file(id)), "the ink file already landed").toBe(true);
			expect(r.store.hasAnyQueuedWrite()).toBe(false);
			expect(r.external.saving, "settings write still in flight").toBe(true);
			const tasks: Array<() => Promise<unknown>> = [];
			r.plugin.flushOnQuit({ add: (task: () => Promise<unknown>) => tasks.push(task) } as unknown as Tasks);
			const atExit = Promise.all(tasks.map(task => task())).then(() => snapshot(r.external.disk.boardOwners));
			setTimeout(hold.release, 20);
			await vi.advanceTimersByTimeAsync(3001);
			const atQuit = await atExit;
			expect(Object.keys(atQuit), "the owners row saved when quit returned").toContain(id);
			await r.plugin.settingsWriting;
			const cold = async (owners: Owners) => {
				const copy = new FakeAdapter();
				for (const [path, text] of r.fake.files) copy.externalWrite(path, text);
				return ids(await session(copy, owners).boards.open(BOARD));
			};
			expect(await cold(r.external.disk.boardOwners), "same files when the delayed owner lands").toEqual(["first"]);
			expect(await cold(atQuit), "next launch with only the owners saved when quit returned").toEqual(["first"]);
		} finally {
			hold.release();
			await r.plugin.settingsWriting;
		}
	});
});

describe("physical reads made by note folder scans", () => {
	function scanDisk() {
		const fake = new FakeAdapter();
		for (const folder of [".handwriting", "handwriting"]) {
			fake.dirs.add(folder);
			fake.externalWrite(`${folder}/${OWN}.json`, noteBytes);
			fake.externalWrite(`${folder}/${ID}.json`, original);
		}
		const read = vi.spyOn(fake, "read");
		const list = async (root: string) => [...fake.files.keys()].filter(path => path.slice(0, path.lastIndexOf("/")) === root);
		const adapter = {
			list: async (root: string) => ({ files: await list(root), folders: [] }),
			read: (path: string) => fake.read(path),
			stat: (path: string) => fake.stat(path),
			exists: (path: string) => fake.exists(path),
		};
		return { fake, list, adapter, reads: () => read.mock.calls.map(([path]) => path) };
	}

	it("recovery and split scans read ordinary note bytes but never the named board files", async () => {
		const r = scanDisk();
		await findInkOffPage(r.adapter, [".handwriting"], { censusReady: true, notesFor: () => [], pdfHeadAt: async () => null });
		expect(r.reads()).toContain(file(OWN));
		const before = r.reads().length;
		await findSplitInk(r.adapter, ".handwriting");
		expect(r.reads().slice(before)).toContain(`handwriting/${OWN}.json`);
		expect(r.reads().filter(p => p.includes(ID))).toEqual([]);
	});

	for (const kind of ["recovery", "conflict"] as const) {
		it(`I9 and I10: ${kind} scan never opens a OneDrive copy of a board to decide whether to list it`, async () => {
			const r = scanDisk();
			const copy = file(ID + "-DESKTOP");
			r.fake.externalWrite(copy, original);
			r.fake.externalWrite(file(OWN + "-DESKTOP"), noteBytes);
			if (kind === "recovery") {
				await findInkOffPage(r.adapter, [".handwriting"], { censusReady: true, notesFor: () => [], pdfHeadAt: async () => null });
			} else {
				await scanForForks({
					read: r.adapter.read, stat: r.adapter.stat, list: r.list, noteFor: () => null,
					saveNow: async () => { throw new Error("scan tried to write"); },
				}, ".handwriting");
			}
			expect(r.reads(), "the ordinary note copy was checked").toContain(file(OWN + "-DESKTOP"));
			expect(r.reads(), "the board copy was read before filtering").not.toContain(copy);
		});
	}
});

it("I13: a duplicate note repair with a disappearing property cannot clone board ink to a note id", async () => {
	const r = fixture(ID);
	const copy = Object.assign(new TFile(), { path: "Copy.md", extension: "md", basename: "Copy" });
	let reached = false;
	const vault = r.plugin.app.vault;
	const byPath = vault.getFileByPath.bind(vault);
	Object.assign(vault, {
		getFileByPath: (path: string) => path === copy.path ? copy : byPath(path),
		process: async (_file: TFile, transform: (s: string) => string) => {
			reached = true;
			return transform("The copied ID was removed before the rewrite.");
		},
	});
	const read = vi.spyOn(r.fake, "read");
	await r.plugin.resolveDuplicate(copy.path, ID, NOTE);
	await r.store.flush();
	const copies = [...r.fake.files].filter(([, raw]) => raw.includes("board-line")).map(([path]) => path);
	expect(r.fake.files.get(file(ID))).toBe(original);
	expect({ copies, boardRead: read.mock.calls.some(([p]) => p === file(ID)) })
		.toEqual({ copies: [file(ID)], boardRead: false });
});
