import { TFile } from "obsidian";
import { afterEach, describe, expect, it, vi } from "vitest";
import { pageText, stroke } from "../../test/recover/findHarness";
import { inlineInk } from "../inline/InkOverlay";
import { instances } from "../inline/InkOverlayRegistry";
import { emptyPage, parsePage, serializePage } from "../model/PageData";
import { findInkLookups } from "../recover/FindInkModal";
import { beginBlockRead, changeBlockStrokes, finishBlockRead, forgetBlockPage, setBlockSaves } from "./BlockInkSession";
import { blockMakeHost } from "./BlockInsert";
import { dropDraft, makeDraft } from "./BlockMake";
import { BlockSvgWriter } from "./BlockSvgWriter";
import { blockEmbedHost, blockSvgHost, writeBlockPicturesOnSaves, type AskedBlockSaves } from "./BlockSvgWiring";
import { pastEveryTimer, rig, setUpRig, tearDownRig } from "./blockDuplicateMoveRig.test.util";

const INK = ".handwriting";
const SYNCED = "handwriting";
const SLOW = 420;
const LIVES = 300;

type Held = "its page id is not known to be its own" | "its page id can not be written" | "its ink file can not be written";

const noteAt = (n: number): string => `Note ${n}.md`;
const idOf = (n: number): string => `id-${n}`;
const blockOf = (n: number): string => `id-${n}.block1`;
const placedBlock = (id: string, s = `in-${id}`): string => pageText(id, [s], { surface: "block", blockBox: { width: 600, height: 120 }, unknownTop: { blockPlaced: true } });

const onTheClock = (ms: number): Promise<void> => new Promise((go) => window.setTimeout(go, ms));

const unload: (() => void)[] = [];
const paths = new Set<string>();

function turnOff(): void {
	for (const stop of unload.splice(0).reverse()) stop();
}

afterEach(() => {
	turnOff();
	setBlockSaves(null);
	for (const path of paths) inlineInk.handleDelete(path);
	for (let n = 1; n <= 12; n++) forgetBlockPage(blockOf(n));
	paths.clear();
	tearDownRig();
});

async function session(o: { notes: number; listMs?: number; folders?: string[]; blocks?: string[]; places?: Record<number, string>; second?: Held; readMs?: number }) {
	setUpRig();
	const doc = { visibilityState: "visible", addEventListener() {}, removeEventListener() {} };
	vi.stubGlobal("document", doc);
	vi.spyOn(console, "error").mockImplementation(() => undefined);
	const r = rig([]);
	const p = r.plugin, disk = r.fake as typeof r.fake & Record<string, any>;
	disk.files.clear();
	const folders = new Set(o.folders ?? [INK]);
	for (const folder of folders) disk.dirs.add(folder);
	for (let n = 1; n <= o.notes; n++) {
		const place = o.places?.[n];
		r.texts.set(noteAt(n), `---\nhandwriting-page-id: ${idOf(n)}\n---\nText\n`);
		paths.add(noteAt(n));
		const page = emptyPage(idOf(n));
		disk.externalWrite(`${INK}/${idOf(n)}.json`, serializePage({ ...page, surface: "inline", strokes: [stroke(`old-${n}`)], unknownTop: place ? { blockPlaces: [{ pageId: place, from: 0 }] } : {} }));
	}
	for (const id of o.blocks ?? []) disk.externalWrite(`${INK}/${id}.json`, placedBlock(id));
	if (o.second === "its page id can not be written") {
		r.texts.set(noteAt(2), "Text\n");
		disk.files.delete(`${INK}/${idOf(2)}.json`);
	}

	const lists: { folder: string; hidden: boolean; waits: boolean }[] = [];
	let listing = (): void => {};
	let refused = false, ended = false;
	let queue: Promise<unknown> = Promise.resolve();
	const step = <T>(ms: number, run: () => Promise<T>, begun?: () => void): Promise<T> => {
		const mine = queue.then(async () => {
			begun?.();
			await onTheClock(ms);
			return ended ? new Promise<never>(() => undefined) : run();
		});
		queue = mine.catch(() => undefined);
		return mine;
	};
	const nothing = (code: string): Error => Object.assign(new Error(code), { code });
	for (const name of ["exists", "read", "write", "rename", "remove", "mkdir", "stat"]) {
		const own = disk[name].bind(disk) as (...args: unknown[]) => Promise<unknown>;
		disk[name] = (...args: unknown[]) =>
			step(name === "read" && String(args[0]).endsWith(`/${idOf(2)}.json`) ? (o.readMs ?? 1) : 1, async () => {
				if (name === "stat" && folders.has(String(args[0]))) return { type: "folder", ctime: 0, mtime: 0, size: 0 };
				if (name === "write" && o.second === "its ink file can not be written" && String(args[0]).includes(idOf(2))) throw nothing("EBUSY");
				return own(...args);
			});
	}
	disk.list = (folder: string) => {
		lists.push({ folder, hidden: doc.visibilityState === "hidden", waits: p.store.busy || inlineInk.parkedInk() || p.store.pensDown.size > 0 });
		return step(folders.has(folder) ? (o.listMs ?? 1) : 1, async () => {
			if (refused) throw nothing("EACCES");
			if (!folders.has(folder)) throw nothing("ENOENT");
			return { files: [...disk.files.keys()].filter((k) => k.startsWith(`${folder}/`) && !k.slice(folder.length + 1).includes("/")), folders: [] };
		}, () => listing());
	};

	const files = new Map<string, TFile>();
	const fileAt = (path: string): TFile | null => {
		if (!r.texts.has(path) && !(path.endsWith(".svg") && disk.files.has(path))) return null;
		const dot = path.lastIndexOf(".");
		const file = files.get(path) ?? Object.assign(new TFile(), { path, name: path, basename: path.slice(0, dot), extension: path.slice(dot + 1) });
		files.set(path, file);
		return file;
	};
	const heard: { name: string; run: (...args: any[]) => void }[] = [];
	const on = (name: string, run: (...args: any[]) => void) => (heard.push({ name, run }), {});
	const text = p.app.vault.cachedRead as (f: { path: string }) => Promise<string>;
	Object.assign(p.app.metadataCache, { getFirstLinkpathDest: (link: string) => fileAt(link), fileToLinktext: (f: { path: string }) => f.path, resolvedLinks: {} });
	Object.assign(p.app.vault, {
		getFileByPath: fileAt,
		getAbstractFileByPath: (path: string) => (path === "/" ? { children: [] } : fileAt(path)),
		getMarkdownFiles: () => [...r.texts.keys()].map((path) => fileAt(path)!),
		getFiles: () => [...r.texts.keys()].map((path) => fileAt(path)!),
		cachedRead: (f: { path: string }) => step(1, () => text(f)),
		create: async (path: string, bytes: string) => {
			await disk.write(path, bytes);
			for (const h of heard) if (h.name === "create") h.run({ path });
		},
		on,
		offref: () => {},
	});
	if (o.second === "its page id can not be written") p.app.vault.process = () => step(1, () => Promise.reject(nothing("EBUSY")));
	p.app.workspace.on = on;
	p.app.workspace.getLeavesOfType = () => [];
	p.app.loadLocalStorage = () => null;
	p.app.saveLocalStorage = () => {};
	p.register = (run: () => void) => void unload.push(run);
	p.registerEvent = () => {};
	Object.assign(p.settings, { partDoneFollows: {}, boardOwners: {}, boardReleased: {} });
	p.pendingRecycle = new Map();
	p.pdfPathById = new Map();
	p.pdfStore.waitingDeletions = () => new Map();
	blockEmbedHost(p);
	const asked: AskedBlockSaves = new Map();
	const writer = new BlockSvgWriter(blockSvgHost(p, asked));
	unload.push(() => writer.dispose());
	writeBlockPicturesOnSaves(p.store, writer, asked);
	p.blockPictures = writer;
	setBlockSaves(writer.savesFor);
	p.buildPageIdIndex();
	if (o.second === "its page id is not known to be its own") p.pageIdWatchReady = false;

	const warm = p.store.otherSaveTmps(idOf(1), `${INK}/${idOf(1)}.json`) as Promise<unknown>;
	await vi.advanceTimersByTimeAsync(1000);
	await warm;
	expect(lists.length, "premise: the store's own listing").toBe(1);
	lists.length = 0;

	const shown = new Set<string>();
	unload.push(p.blockPlaced.watch((path: string) => void (shown.has(path) && p.blockPlaced.read(path))));
	const open = (n: number): void => {
		shown.add(noteAt(n));
		void p.app.vault.cachedRead(fileAt(noteAt(n)));
		p.blockPlaced.read(noteAt(n));
	};
	const draw = (n: number, id: string): void => inlineInk.commitGesture(noteAt(n), [stroke(id, 50)]);
	const hide = (): void => {
		doc.visibilityState = "hidden";
		p.flushOnHide();
	};
	const endedWithout = async (ids: string[]): Promise<string[]> => {
		await vi.advanceTimersByTimeAsync(LIVES);
		ended = true;
		const all = [...disk.files].filter(([path]) => path.startsWith(`${INK}/`)).map(([, bytes]) => bytes).join("\n");
		return ids.filter((id) => !all.includes(`"${id}"`));
	};
	const drawn = (n: number): string[] => {
		const saved = p.blockPlaced.read(noteAt(n));
		return saved ? [...saved.places.map((x: { pageId: string }) => x.pageId), ...saved.twice, ...saved.unplaced] : [];
	};
	const inRecoverInk = async (id: string): Promise<boolean> => {
		const look = findInkLookups(p);
		const embedded = look.blockEmbedded!(id);
		await pastEveryTimer();
		return !(await embedded) && !look.blockDrawn!(id, parsePage(disk.files.get(`${INK}/${id}.json`)!, id).data);
	};
	return {
		p, r, disk, lists, open, draw, hide, endedWithout, drawn, inRecoverInk,
		show: () => void (doc.visibilityState = "visible"),
		refuse: (yes: boolean) => void (refused = yes),
		onListing: (run: () => void) => void (listing = run),
		tell: (name: string, ...args: unknown[]) => heard.filter((h) => h.name === name).forEach((h) => h.run(...args)),
	};
}

describe("notes whose page names no block share one listing of the ink folders", () => {
	it("ten notes opened one after another: each ink folder is listed once, and not again for an eleventh", async () => {
		const s = await session({ notes: 11, folders: [INK, SYNCED] });
		for (let n = 1; n <= 10; n++) {
			s.open(n);
			await vi.advanceTimersByTimeAsync(300);
		}
		await pastEveryTimer();
		expect(s.lists.map((l) => l.folder)).toEqual([INK, SYNCED]);
		s.open(11);
		await pastEveryTimer();
		expect(s.lists.map((l) => l.folder), "the eleventh").toEqual([INK, SYNCED]);
	});

	it("a note opened while the listing runs starts no second one", async () => {
		const s = await session({ notes: 2, listMs: SLOW, blocks: [blockOf(2)] });
		s.onListing(() => s.open(2));
		s.open(1);
		await pastEveryTimer();
		expect(s.lists.map((l) => l.folder)).toEqual([INK, SYNCED]);
		expect(s.drawn(2)).toEqual([blockOf(2)]);
	});

	it("a note's own file read again starts none", async () => {
		const s = await session({ notes: 1 });
		s.open(1);
		await pastEveryTimer();
		s.lists.length = 0;
		inlineInk.emitBlockPlaces(noteAt(1));
		await pastEveryTimer();
		expect(s.lists).toEqual([]);
	});

	it("a note that names a block lists at once, as before, and draws the block at its place", async () => {
		const s = await session({ notes: 1, blocks: [blockOf(1)], places: { 1: blockOf(1) } });
		s.open(1);
		await vi.advanceTimersByTimeAsync(100);
		expect(s.lists.length, "asked with its file's read").toBeGreaterThan(0);
		await pastEveryTimer();
		expect(s.drawn(1)).toEqual([blockOf(1)]);
		expect(s.p.blockPlaced.read(noteAt(1)).unplaced).toEqual([]);
	});
});

describe("a stroke on a note just opened, the app put away and ended 0.3 s later", () => {
	it("one note: the stroke is in a file", async () => {
		const s = await session({ notes: 1, listMs: SLOW });
		s.open(1);
		await vi.advanceTimersByTimeAsync(40);
		s.draw(1, "new-1");
		s.hide();
		expect(await s.endedWithout(["new-1"])).toEqual([]);
	});

	it("three notes opened at once: every stroke is in a file", async () => {
		const s = await session({ notes: 3, listMs: SLOW / 2 });
		for (const n of [1, 2, 3]) s.open(n);
		await vi.advanceTimersByTimeAsync(60);
		for (const n of [1, 2, 3]) s.draw(n, `new-${n}`);
		s.hide();
		expect(await s.endedWithout(["new-1", "new-2", "new-3"])).toEqual([]);
	});
});

describe("a block whose place is lost is still found", () => {
	it("in the first and the ninth note, opened before the listing stood, and in the tenth after it: drawn once at the note's end", async () => {
		const s = await session({ notes: 10, blocks: [blockOf(1), blockOf(9), blockOf(10)] });
		for (let n = 1; n <= 9; n++) s.open(n);
		await vi.advanceTimersByTimeAsync(200);
		const told: string[] = [];
		unload.push(s.p.blockPlaced.watch((path: string) => void told.push(path)));
		await pastEveryTimer();
		expect([told.includes(noteAt(1)), told.includes(noteAt(9))], "their open views are told").toEqual([true, true]);
		expect([s.drawn(1), s.drawn(9)]).toEqual([[blockOf(1)], [blockOf(9)]]);
		s.lists.length = 0;
		s.open(10);
		await vi.advanceTimersByTimeAsync(200);
		expect(s.drawn(10)).toEqual([blockOf(10)]);
		expect(s.drawn(2), "a note with none").toEqual([]);
		expect(s.lists, "no listing for the tenth").toEqual([]);
	});

	it("a block made in this session is known without a listing", async () => {
		const s = await session({ notes: 1 });
		s.open(1);
		await pastEveryTimer();
		s.refuse(true);
		await Promise.all([s.p.store.saveNow(blockOf(1), parsePage(placedBlock(blockOf(1)), blockOf(1)).data), pastEveryTimer()]);
		s.p.blockPlaced.set(noteAt(1), { pageId: blockOf(1), from: 0 });
		await pastEveryTimer();
		expect(s.drawn(1), "premise: at its place").toEqual([blockOf(1)]);
		void inlineInk.setBlockPlaces(noteAt(1), () => []);
		await pastEveryTimer();
		expect(s.p.blockPlaced.read(noteAt(1))).toEqual({ places: [], twice: [], unplaced: [blockOf(1)] });
	});

	it("one that comes from another device into an open note is drawn once its picture came", async () => {
		const s = await session({ notes: 1 });
		s.open(1);
		await pastEveryTimer();
		s.disk.externalWrite(`${INK}/${blockOf(1)}.json`, placedBlock(blockOf(1)));
		s.disk.externalWrite("Note 1.block1.svg", "<svg></svg>");
		s.tell("create", { path: "Note 1.block1.svg" });
		await pastEveryTimer();
		expect(s.drawn(1)).toEqual([blockOf(1)]);
	});

	it("a listing that fails says nothing of the notes, and the next note opened has them looked at again", async () => {
		const s = await session({ notes: 2, blocks: [blockOf(1)] });
		s.refuse(true);
		s.open(1);
		await pastEveryTimer();
		expect(s.lists.length, "premise: it was asked").toBeGreaterThan(0);
		expect(s.p.blockPlaced.shows(noteAt(1), blockOf(1)), "not known, and not no").toBeNull();
		s.refuse(false);
		s.open(2);
		await pastEveryTimer();
		expect(s.p.blockPlaced.shows(noteAt(1), blockOf(1))).toBe(true);
		expect(s.drawn(1)).toEqual([blockOf(1)]);
	});
});

async function drawnAfter(s: Awaited<ReturnType<typeof session>>, n: number, most = 60_000): Promise<number> {
	for (let ms = 0; ms <= most; ms += 20) {
		if (s.drawn(n).length > 0) return ms;
		await vi.advanceTimersByTimeAsync(20);
	}
	return Infinity;
}

describe("a new block made before the listing ended", () => {
	it("it never takes the number of the note's block whose place is lost", async () => {
		const lost = `${idOf(12)}.block654321`;
		const s = await session({ notes: 12, blocks: [lost] });
		s.open(12);
		await vi.advanceTimersByTimeAsync(300);
		const numbers = [654321, 765432];
		vi.spyOn(globalThis.crypto, "getRandomValues").mockImplementation((into) => {
			(into as unknown as Uint32Array)[0] = numbers.shift()! - 100000;
			return into;
		});
		const made = makeDraft(blockMakeHost(s.p, {} as never, s.p.blockPictures), () => noteAt(12), { width: 600, rowPx: 24 });
		await vi.advanceTimersByTimeAsync(100);
		const id = (await made).pageId;
		dropDraft(id);
		expect(id).toBe(`${idOf(12)}.block765432`);
		await pastEveryTimer();
		expect(s.drawn(12), "the lost block").toEqual([lost]);
		forgetBlockPage(lost);
	});
});

type Session = Awaited<ReturnType<typeof session>>;

function strokeInBlock(refused: boolean): void {
	const id = blockOf(2), keep = (): Promise<boolean> => Promise.resolve(true);
	finishBlockRead(id, beginBlockRead(id, undefined, undefined, keep), parsePage(placedBlock(id), id).data);
	const read = beginBlockRead(id, undefined, undefined, keep);
	expect(changeBlockStrokes(id, (list) => [...list, stroke("in-block", 50)], undefined, 24, 600, noteAt(2)), "premise: the stroke is in the block").not.toBeNull();
	if (refused) finishBlockRead(id, read, null);
}

async function strokeInNewBlock(s: Session): Promise<void> {
	const made = makeDraft(blockMakeHost(s.p, {} as never, s.p.blockPictures), () => noteAt(2), { width: 600, rowPx: 24 });
	await vi.advanceTimersByTimeAsync(100);
	const { pageId, page } = await made;
	expect(changeBlockStrokes(pageId, (list) => [...list, stroke("in-new-block", 50)], page, 24, 600, noteAt(2)), "premise: the stroke is in the block").not.toBeNull();
	await vi.advanceTimersByTimeAsync(100);
	expect(s.p.blockDraftsOwed(), "premise: its first save failed").toBe(true);
}

describe("the listing waits for a quiet moment", () => {
	it("none begins in front of a stroke that waits for its save, however long the writing goes on, and one once it rests", async () => {
		const s = await session({ notes: 1 });
		s.open(1);
		for (let i = 0; i < 30; i++) {
			s.draw(1, `new-${i}`);
			await vi.advanceTimersByTimeAsync(500);
		}
		expect(s.lists, "15 s of strokes, the pen up between them").toEqual([]);
		await pastEveryTimer();
		expect(s.lists.map((l) => l.folder)).toEqual([INK, SYNCED]);
		expect(s.lists.filter((l) => l.waits || l.hidden)).toEqual([]);
	});

	it.each(["the page store", "a pane"])("none begins while %s has a pen down, however long it is", async (seenBy) => {
		const s = await session({ notes: 1, blocks: [blockOf(1)] });
		s.open(1);
		await vi.advanceTimersByTimeAsync(500);
		const pane = { router: { anyPenDown: () => true } } as never;
		if (seenBy === "a pane") instances.add(pane);
		else s.p.store.pensDown.add(7);
		await pastEveryTimer();
		await pastEveryTimer();
		instances.delete(pane);
		s.p.store.pensDown.delete(7);
		expect(s.lists, "32 s with the pen on the glass").toEqual([]);
		expect(await drawnAfter(s, 1)).toBeLessThan(2500);
	});

	it("none begins while another note's ink is being read, however long that takes", async () => {
		const s = await session({ notes: 2, blocks: [blockOf(1)], readMs: 15_000 });
		s.open(1);
		await vi.advanceTimersByTimeAsync(100);
		s.open(2);
		await vi.advanceTimersByTimeAsync(14_000);
		expect(s.lists).toEqual([]);
		await pastEveryTimer();
		expect(s.drawn(1)).toEqual([blockOf(1)]);
	});

	it("nothing touched and no ink held: a lost block is drawn about 2 s after its note was opened", async () => {
		const s = await session({ notes: 1, listMs: SLOW, blocks: [blockOf(1)] });
		s.open(1);
		expect(await drawnAfter(s, 1)).toBeLessThan(2600);
	});

	it.each<Held>(["its page id is not known to be its own", "its page id can not be written", "its ink file can not be written"])("ink held in another note, as %s: a lost block is drawn about 10 s after its note was opened", async (second) => {
		const s = await session({ notes: 2, listMs: SLOW, blocks: [blockOf(1)], second });
		s.open(2);
		await vi.advanceTimersByTimeAsync(100);
		s.draw(2, "held");
		s.open(1);
		await vi.advanceTimersByTimeAsync(9000);
		expect(s.lists, "the held ink puts it off").toEqual([]);
		expect([...s.disk.files.values()].join("\n"), "premise: the ink is held").not.toContain('"held"');
		expect(await drawnAfter(s, 1)).toBeLessThan(1600);
	});

	it.each<[string, Held | undefined, (s: Session) => void | Promise<void>]>([
		["a block whose file is still being read", undefined, () => strokeInBlock(false)],
		["a block whose file could not be read", undefined, () => strokeInBlock(true)],
		["a new block whose first save failed", "its page id can not be written", strokeInNewBlock],
		["a PDF whose ink is still being read", undefined, (s) => void (s.p.pdfStore.parkedInk = () => true)],
	])("a stroke only memory holds, in %s: none begins for 9 s after a note was opened, and one by 12 s", async (_where, second, draw) => {
		const s = await session({ notes: 2, second });
		await draw(s);
		s.open(1);
		await vi.advanceTimersByTimeAsync(9000);
		expect([s.p.store.busy, inlineInk.parkedInk()], "premise: no other ink waits").toEqual([false, false]);
		expect(s.lists, "the stroke puts it off").toEqual([]);
		await vi.advanceTimersByTimeAsync(3000);
		expect(s.lists.map((l) => l.folder), "not for good").toEqual([INK, SYNCED]);
	});

	it("ink held in another note, and more notes opened 5 s and 9 s after the first: the 10 s are counted from the first", async () => {
		const s = await session({ notes: 4, blocks: [blockOf(1)], second: "its page id is not known to be its own" });
		s.open(2);
		await vi.advanceTimersByTimeAsync(100);
		s.draw(2, "held");
		s.open(1);
		await vi.advanceTimersByTimeAsync(5000);
		s.open(3);
		await vi.advanceTimersByTimeAsync(4000);
		s.open(4);
		expect(s.lists, "the held ink puts it off").toEqual([]);
		expect(await drawnAfter(s, 1), "2 s after the last note, not 10").toBeLessThan(2600);
	});

	it("none begins once the plugin is turned off", async () => {
		const s = await session({ notes: 1 });
		s.open(1);
		await vi.advanceTimersByTimeAsync(1000);
		turnOff();
		await pastEveryTimer();
		expect(s.lists).toEqual([]);
	});

	it("none begins after a hide, and it comes once the app is back", async () => {
		const s = await session({ notes: 1, blocks: [blockOf(1)] });
		s.open(1);
		await vi.advanceTimersByTimeAsync(500);
		const before = s.lists.length;
		s.hide();
		await pastEveryTimer();
		expect(s.lists.length, "hidden").toBe(before);
		expect(before, "none before it either").toBe(0);
		s.show();
		await pastEveryTimer();
		expect(s.drawn(1)).toEqual([blockOf(1)]);
	});

	it("none begins once Obsidian closes", async () => {
		const s = await session({ notes: 1 });
		s.open(1);
		await vi.advanceTimersByTimeAsync(500);
		s.tell("quit", { add() {} });
		await pastEveryTimer();
		expect(s.lists).toEqual([]);
	});
});

describe("Recover ink and a block whose place is lost, in an open note", () => {
	it("asked before the listing: the note draws the block from then on, and it is no row", async () => {
		const s = await session({ notes: 1, blocks: [blockOf(1)] });
		s.open(1);
		await vi.advanceTimersByTimeAsync(200);
		s.p.store.pensDown.add(7);
		expect(await s.inRecoverInk(blockOf(1)), "a row").toBe(false);
		expect(s.drawn(1), "no row only because the note draws it").toEqual([blockOf(1)]);
	});

	it("asked before it: its own listing is the one, and none comes after it", async () => {
		const s = await session({ notes: 1, blocks: [blockOf(1)] });
		s.open(1);
		await vi.advanceTimersByTimeAsync(500);
		expect(await s.inRecoverInk(blockOf(1)), "a row").toBe(false);
		expect(s.drawn(1)).toEqual([blockOf(1)]);
		expect(s.lists.map((l) => l.folder)).toEqual([INK, SYNCED]);
	});

	it("asked after it: no row, and one the note does not draw is a row", async () => {
		const s = await session({ notes: 1, blocks: [blockOf(1)] });
		s.open(1);
		await pastEveryTimer();
		expect(await s.inRecoverInk(blockOf(1)), "drawn").toBe(false);
		s.disk.externalWrite(`${INK}/id-9.block1.json`, placedBlock("id-9.block1"));
		expect(await s.inRecoverInk("id-9.block1"), "no note holds its id").toBe(true);
	});
});
