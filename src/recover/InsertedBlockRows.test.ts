import { history, redo, undo } from "@codemirror/commands";
import { EditorState, type ChangeSpec, type Transaction, type TransactionSpec } from "@codemirror/state";
import { EditorView, type ViewUpdate } from "@codemirror/view";
import { MarkdownView, TFile, editorInfoField, editorLivePreviewField } from "obsidian";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ListingAdapter, listed, lookups, pageText, runFind, stroke } from "../../test/recover/findHarness";
import { svgEmbedsIn } from "../blocks/BlockEmbed";
import { BlockInkWidget, blockEmbedExtension, placeDraft } from "../blocks/BlockEmbedExtension";
import { changeBlockStrokes, forgetBlockPage, setBlockSaves } from "../blocks/BlockInkSession";
import { insertHandwritingBlock } from "../blocks/BlockInsert";
import { BLOCK_INSERT_SEEN_KEY } from "../blocks/BlockInsertAsk";
import { blockKeepHost } from "../blocks/BlockKeepWiring";
import { isDraftBlock, makeDraft } from "../blocks/BlockMake";
import { BlockSvgWriter } from "../blocks/BlockSvgWriter";
import { blockEmbedHost, blockPicturesFollowNote, blockSvgHost, writeBlockPicturesOnSaves, type AskedBlockSaves } from "../blocks/BlockSvgWiring";
import { A, B, BLOCK_1, MOVED, SHARED, pastEveryTimer, rig, setUpRig, tearDownRig, type Rig } from "../blocks/blockDuplicateMoveRig.test.util";
import { noteLanguage } from "../blocks/blockEmbedDrawRig.test.util";
import { NOTE_INK, deviceSession, markOf, placesIn, rendered } from "../blocks/blockNamesDevice.test.util";
import { inlineInk } from "../inline/InkOverlay";
import { parseMarkdownPage } from "../model/MarkdownPage";
import { emptyPage, serializePage, type PageData } from "../model/PageData";
import { FakeDoc, FakeEl } from "../testUtils/fakeDom";
import { FIND_INK_WORDS, findInkOffPage, type FindInkLookups } from "./FindInk";
import { FindInkModal, findInkLookups } from "./FindInkModal";

const shown = vi.hoisted(() => ({ path: "Original.md" }));
vi.mock("obsidian", async (original) => {
	const { StateField } = await import("@codemirror/state");
	return {
		...(await original<object>()),
		editorInfoField: StateField.define({ create: () => ({ file: { path: shown.path } }), update: (v) => v }),
		editorLivePreviewField: StateField.define({ create: () => true, update: (v) => v }),
	};
});
vi.mock("../blocks/BlockRemoveAsk", () => ({ askBlockRemove: async () => true }));

const C = "Original 2.md";
const RENAMED = "Renamed.md";
const OTHER = "other-id";
const noteText = (id: string): string => `---\nhandwriting-page-id: ${id}\n---\nFirst paragraph.\n\nSecond paragraph.\n`;
const PLAIN = noteText(SHARED);
const NO_ID = "---\ntags: [x\n---\nFirst paragraph.\n\nSecond paragraph.\n";
const BROKEN = PLAIN.replace("\n---\nFirst", "\ntags: [x\n---\nFirst");
const pagePath = (id: string): string => `.handwriting/${id}.json`;

type Files = ReadonlyMap<string, string>;
const unload: (() => void)[] = [];
const seen = new Set<string>();

afterEach(() => {
	for (const stop of unload.splice(0)) stop();
	setBlockSaves(null);
	for (const id of seen) forgetBlockPage(id);
	seen.clear();
	shown.path = A;
	for (const path of [C, RENAMED]) inlineInk.handleDelete(path);
	tearDownRig();
});

async function insertedBlocks(...strokes: string[]): Promise<{ files: Map<string, string>; ids: string[] }> {
	let files = new Map([[NOTE_INK, serializePage({ ...emptyPage(SHARED), surface: "inline", strokes: [stroke("on-the-note")] })]]);
	const ids: string[] = [];
	for (const s of strokes) {
		const session = await deviceSession({ files, text: PLAIN, stroke: s });
		expect(session.errors, "premise: the insert and its save wrote no error").toEqual([]);
		expect(session.text, "premise: the insert left the note's text as it was").toBe(PLAIN);
		files = session.files;
		ids.push(session.made!.pageId);
		seen.add(session.made!.pageId);
	}
	expect(placesIn(files).map((x) => x.pageId), "premise: the note's ink file holds each block's place").toEqual(ids);
	return { files, ids };
}

function inNote(files: Files, id: string, name: string): Map<string, string> {
	return new Map([...files].map(([path, bytes]) => [path.split(SHARED).join(id).replace(/^Original\./, `${name}.`), bytes.split(SHARED).join(id)]));
}

function placeLost(files: Files, noteInk = NOTE_INK): Map<string, string> {
	const { blockPlaces: _places, ...ink } = JSON.parse(files.get(noteInk)!) as Record<string, unknown>;
	const lost = new Map([...files, [noteInk, JSON.stringify(ink)] as const]);
	if (noteInk === NOTE_INK) expect(placesIn(lost), "premise: the note's ink file holds no place").toEqual([]);
	return lost;
}

function undone(files: Files): Map<string, string> {
	const ink = JSON.parse(files.get(NOTE_INK)!) as { blockPlaces: object[] };
	return new Map(files).set(NOTE_INK, JSON.stringify({ ...ink, blockPlaces: ink.blockPlaces.map((place) => ({ ...place, out: true })) }));
}

const pictureOf = (id: string, note = A): string => `${note.slice(0, -3)}${id.slice(id.lastIndexOf(".block"))}.svg`;

async function keptPage(id: string): Promise<[path: string, bytes: string]> {
	const { files, ids } = await insertedBlocks("one");
	seen.add(id);
	return [pagePath(id), files.get(pagePath(ids[0]!))!.split(ids[0]!).join(id)];
}

function open(files: Files, notes: Record<string, string>) {
	setUpRig();
	vi.stubGlobal("getComputedStyle", () => ({ paddingLeft: "0px", paddingRight: "0px", lineHeight: "24px", fontSize: "16px", getPropertyValue: () => "" }));
	vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
	vi.spyOn(console, "error").mockImplementation(() => undefined);
	const r: Rig = rig([]);
	const p = r.plugin;
	r.fake.files.clear();
	for (const [path, bytes] of files) r.fake.externalWrite(path, bytes);
	for (const [path, text] of Object.entries(notes)) r.texts.set(path, text);
	const heard: { name: string; run: (file: { path: string }) => void }[] = [];
	const tell = (name: "create" | "modify" | "delete" | "rename", path: string): void => {
		for (const h of heard) if (h.name === name) h.run({ path });
	};
	const vaultFiles = new Map<string, TFile>();
	const fileAt = (path: string): TFile | null => {
		if (!r.texts.has(path) && !(path.endsWith(".svg") && r.fake.files.has(path))) return null;
		const dot = path.lastIndexOf(".");
		const file = vaultFiles.get(path) ?? Object.assign(new TFile(), { path, name: path, basename: path.slice(0, dot), extension: path.slice(dot + 1) });
		vaultFiles.set(path, file);
		return file;
	};
	const cacheOf = p.app.metadataCache.getCache as (path: string) => object | null;
	const cacheAt = (path: string): object | null => {
		const text = r.texts.get(path);
		if (text === undefined) return null;
		if (/^tags: \[x$/m.test(text)) return { sections: [{ type: "yaml" }, { type: "paragraph" }] };
		return { ...cacheOf(path), embeds: svgEmbedsIn(text).map((e) => ({ link: e.link })) };
	};
	Object.assign(p.app.metadataCache, {
		getCache: cacheAt,
		getFileCache: (f: { path: string }) => cacheAt(f.path),
		getFirstLinkpathDest: (link: string) => (link.endsWith(".svg") ? fileAt(link) : null),
		fileToLinktext: (f: { path: string }) => f.path,
		resolvedLinks: {},
	});
	Object.assign(p.app.vault, {
		getFileByPath: fileAt,
		getAbstractFileByPath: (path: string) => (path === "/" ? { children: [...r.fake.files.keys()].filter((k) => k.endsWith(".svg")).map(fileAt) } : fileAt(path)),
		getMarkdownFiles: () => [...r.texts.keys()].map((path) => fileAt(path)!),
		getFiles: () => [...r.texts.keys()].map((path) => fileAt(path)!),
		getResourcePath: (f: { path: string }) => `app://vault/${f.path}`,
		on: (name: string, run: (file: { path: string }) => void) => (heard.push({ name, run }), {}),
		offref: () => {},
		create: async (path: string, bytes: string) => {
			r.fake.externalWrite(path, bytes);
			tell("create", path);
		},
		modify: async (f: { path: string }, bytes: string) => {
			await r.fake.write(f.path, bytes);
			tell("modify", f.path);
		},
	});
	let looks: Promise<void> | null = null;
	let waiting = 0;
	const holdLooks = () => {
		let go = (): void => {};
		looks = new Promise((run) => (go = run));
		return { waiting: () => waiting, end: () => ((looks = null), go()) };
	};
	p.app.vault.adapter.list = async (folder: string) => {
		waiting++;
		await looks;
		waiting--;
		return list(folder);
	};
	const list = async (folder: string) => ({
		files: [...r.fake.files.keys()].filter((k) => k.startsWith(`${folder}/`) && !k.slice(folder.length + 1).includes("/")),
		folders: [],
	});
	p.app.fileManager = {
		trashFile: async (f: { path: string }) => {
			r.fake.files.delete(f.path);
			tell("delete", f.path);
		},
		renameFile: async (f: { path: string }, to: string) => {
			r.fake.externalWrite(to, r.fake.files.get(f.path)!);
			r.fake.files.delete(f.path);
			tell("rename", to);
		},
	};
	p.app.workspace.getLeavesOfType = () => [];
	p.app.loadLocalStorage = (key: string) => (key === BLOCK_INSERT_SEEN_KEY ? true : null);
	p.app.saveLocalStorage = () => {};
	p.register = (run: () => void) => void unload.push(run);
	p.registerEvent = () => {};
	Object.assign(p.settings, { partDoneFollows: {}, boardOwners: {}, boardReleased: {} });
	p.pendingRecycle = new Map();
	p.pdfPathById = new Map();
	p.pdfStore.waitingDeletions = () => new Map();
	const extension = blockEmbedExtension(blockEmbedHost(p));
	const asked: AskedBlockSaves = new Map();
	const writer = new BlockSvgWriter(blockSvgHost(p, asked));
	unload.push(() => writer.dispose());
	writeBlockPicturesOnSaves(p.store, writer, asked);
	p.blockPictures = writer;
	setBlockSaves(writer.savesFor);
	p.buildPageIdIndex();

	const trash = async (path: string): Promise<void> => {
		const file = fileAt(path)!;
		r.texts.delete(path);
		const heard = p.onFileDeleted(file) as Promise<void>;
		inlineInk.handleDelete(path);
		await heard;
	};

	const rename = async (from: string, to: string): Promise<void> => {
		r.texts.set(to, r.texts.get(from)!);
		r.texts.delete(from);
		inlineInk.handleRename(from, to);
		blockPicturesFollowNote(p, from, to);
		p.pageIds.handleRename(from, to);
		await pastEveryTimer();
	};

	const arrive = async (path: string, bytes: string): Promise<void> => {
		const known = r.fake.files.has(path);
		r.fake.externalWrite(path, bytes);
		if (!path.startsWith(".")) tell(known ? "modify" : "create", path);
		await pastEveryTimer();
	};

	const openNote = async (path: string) => {
		shown.path = path;
		void inlineInk.ensureLoaded(path);
		type Reader = { update(u: ViewUpdate): void; destroy(): void };
		let reader: Reader | undefined;
		const drafts: { pageId: string; page: PageData }[] = [];
		const take = (tr: Transaction): void => {
			for (const e of tr.effects) if (e.is(placeDraft)) drafts.push(e.value);
			view.state = tr.state;
			reader?.update({ view, startState: tr.startState, state: tr.state, transactions: [tr], docChanged: tr.docChanged } as unknown as ViewUpdate);
		};
		const doc = r.texts.get(path)!;
		const view = {
			state: EditorState.create({ doc, selection: { anchor: doc.length }, extensions: [history(), editorInfoField, editorLivePreviewField, noteLanguage(), extension] }),
			get viewport() {
				return { from: 0, to: view.state.doc.length };
			},
			contentDOM: { clientWidth: 640 },
			defaultLineHeight: 24,
			dom: { isConnected: true },
			requestMeasure: () => {},
			dispatch: (spec: TransactionSpec) => take(view.state.update(spec)),
		};
		const cm = view as unknown as EditorView;
		reader = (extension as unknown as { create(view: EditorView): Reader }).create(cm);
		await pastEveryTimer();
		const step = async (run: () => unknown): Promise<void> => {
			run();
			r.texts.set(path, view.state.doc.toString());
			await pastEveryTimer();
		};
		const at = () => ({ state: view.state, dispatch: take });
		return {
			blocks: (): string[] => {
				const out: string[] = [];
				for (const source of view.state.facet(EditorView.decorations)) {
					(typeof source === "function" ? source(cm) : source).between(0, view.state.doc.length, (_from, _to, d) => {
						const widget = (d as { widget?: unknown }).widget;
						if (widget instanceof BlockInkWidget) out.push(widget.pageId);
					});
				}
				return out;
			},
			text: () => view.state.doc.toString(),
			edit: (changes: ChangeSpec, userEvent: string) => step(() => view.dispatch({ changes, userEvent })),
			undo: () => step(() => expect(undo(at()), "premise: one undo").toBe(true)),
			redo: () => step(() => expect(redo(at()), "premise: one redo").toBe(true)),
			insert: async (strokeId: string): Promise<string> => {
				const before = new Set(r.fake.files.keys());
				class NoteView extends MarkdownView {
					constructor() {
						super(undefined as never);
						Object.assign(this, { editor: { cm }, file: fileAt(path) });
					}
					getMode(): "source" {
						return "source";
					}
				}
				const run = insertHandwritingBlock(p, new NoteView());
				await pastEveryTimer();
				await run;
				changeBlockStrokes(drafts[0]!.pageId, (strokes) => [...strokes, stroke(strokeId)], drafts[0]!.page, 24, undefined, path);
				await pastEveryTimer();
				const made = [...r.fake.files.keys()].filter((k) => !before.has(k) && /\.block[0-9]+\.json$/.test(k));
				expect(made.length, "premise: the insert saved one block page").toBe(1);
				const id = made[0]!.slice(".handwriting/".length, -".json".length);
				seen.add(id);
				return id;
			},
			close: () => reader!.destroy(),
		};
	};

	const drawn = async (path: string): Promise<string[]> => {
		const note = await openNote(path);
		note.close();
		return note.blocks();
	};

	const inReadingView = async (path: string) => {
		await rendered(r, path);
		await pastEveryTimer();
		const pictures = await rendered(r, path);
		const { places, twice, unplaced } = p.blockPlaced.read(path) as { places: { pageId: string }[]; twice: string[]; unplaced: string[] };
		return { named: [...places.map((x) => x.pageId), ...twice, ...unplaced], pictures: pictures.map((picture) => markOf(r.fake.files, picture)) };
	};

	const recoverInk = async () => {
		const reads: string[] = [];
		const before = new Map(r.fake.files);
		const adapter = {
			exists: (path: string) => r.fake.exists(path),
			list,
			stat: (path: string) => r.fake.stat(path),
			read: (path: string) => (reads.push(path), r.fake.read(path)),
		};
		const result = await findInkOffPage(adapter, p.store.inkFolders(), findInkLookups(p));
		expect(result.ready && !result.unchecked, "premise: the list looked at every folder").toBe(true);
		expect(new Map(r.fake.files), "the list wrote nothing").toEqual(before);
		const host = { isDesktopApp: true, getFullPath: (path: string) => path, reveal() {}, show() {}, async copy() {} };
		const modal = new FindInkModal({} as never, result, host, async () => true);
		const contentEl = new FakeEl("div", new FakeDoc());
		Object.assign(modal, { contentEl, setTitle: () => modal });
		modal.onOpen();
		const words = contentEl.querySelectorAll(".handwriting-recover-ink-notice, .handwriting-recover-ink-name, .handwriting-recover-ink-line").map((e) => e.textContent);
		return { rows: result.rows.map((row) => row.path).sort(), reads, words };
	};
	return { r, p, trash, rename, arrive, holdLooks, openNote, drawn, inReadingView, recoverInk };
}

const ONE_ROW = ["Original", "1 stroke · from a handwriting block in the note \"Original\""];

describe("a block its own note draws is no row", () => {
	it("one block, its note closed and then open: the window says there is no ink to recover", async () => {
		const { files, ids } = await insertedBlocks("one");
		const s = open(files, { [A]: PLAIN });
		expect((await s.recoverInk()).words, "the note not opened yet").toEqual([FIND_INK_WORDS.empty]);
		expect(await s.drawn(A), "premise: the note draws the block").toEqual(ids);
		expect((await s.recoverInk()).words, "the note open").toEqual([FIND_INK_WORDS.empty]);
	});

	it("two blocks in one note: no row for either", async () => {
		const { files, ids } = await insertedBlocks("one", "two");
		const s = open(files, { [A]: PLAIN });
		expect((await s.drawn(A)).sort(), "premise: the note draws both").toEqual([...ids].sort());
		expect((await s.recoverInk()).words).toEqual([FIND_INK_WORDS.empty]);
	});

	it("a block whose place is lost stands at the note's end: no row", async () => {
		const { files, ids } = await insertedBlocks("one");
		const s = open(placeLost(files), { [A]: PLAIN });
		expect(await s.drawn(A), "premise: the note draws the block").toEqual(ids);
		expect((await s.recoverInk()).words).toEqual([FIND_INK_WORDS.empty]);
	});

	it("beside a block whose embed line was taken out: that one is the only row", async () => {
		const { files, ids } = await insertedBlocks("one");
		const lost = serializePage({ ...emptyPage(BLOCK_1), surface: "block", blockBox: { width: 600, height: 120 }, strokes: [stroke("lost")] });
		files.set(pagePath(BLOCK_1), lost);
		seen.add(BLOCK_1);
		const s = open(files, { [A]: PLAIN });
		expect((await s.recoverInk()).rows, "the note not opened yet").toEqual([pagePath(BLOCK_1)]);
		expect(await s.drawn(A), "premise: the note draws the inserted block alone").toEqual(ids);
		const list = await s.recoverInk();
		expect(list.words).toEqual(ONE_ROW);
		expect(list.rows).toEqual([pagePath(BLOCK_1)]);
	});
});

describe("a block no note draws keeps its row", () => {
	async function listedAndNotDrawn(s: ReturnType<typeof open>, id: string, ...notes: string[]): Promise<void> {
		for (const path of notes) expect(await s.drawn(path), `premise: ${path} does not draw the block`).toEqual([]);
		expect((await s.recoverInk()).rows).toContain(pagePath(id));
	}

	it("the note is gone, before and after the plugin starts", async () => {
		const { files, ids } = await insertedBlocks("one");
		const s = open(files, { [A]: PLAIN });
		s.r.texts.delete(A);
		expect(s.p.pageIds.owner(SHARED), "premise: the ledger still names the note").toBe(A);
		await listedAndNotDrawn(s, ids[0]!);
		s.p.buildPageIdIndex();
		expect(s.p.pageIds.owner(SHARED), "premise: after a start it names none").toBeUndefined();
		await listedAndNotDrawn(s, ids[0]!);
	});

	it("the note's page id line changed, at once and after the plugin followed it", async () => {
		const { files, ids } = await insertedBlocks("one");
		const s = open(files, { [A]: PLAIN });
		s.r.texts.set(A, noteText(MOVED));
		expect(s.p.pageIds.owner(SHARED), "premise: the ledger still has the note under its old id").toBe(A);
		await listedAndNotDrawn(s, ids[0]!, A);
		s.p.checkPageIdentity(A);
		await pastEveryTimer();
		expect(s.p.pageIds.owner(MOVED), "premise: the plugin followed the new id").toBe(A);
		await listedAndNotDrawn(s, ids[0]!, A);
	});

	it("two copies of a note whose original is gone, none known to be the note", async () => {
		const { files, ids } = await insertedBlocks("one");
		const s = open(files, { [B]: PLAIN, [C]: PLAIN });
		await listedAndNotDrawn(s, ids[0]!, B, C);
	});

	it("a copy held read-only whose original is gone", async () => {
		const { files, ids } = await insertedBlocks("one");
		const s = open(files, { [B]: PLAIN });
		inlineInk.markDuplicateLocked(B, A);
		await listedAndNotDrawn(s, ids[0]!, B);
	});

	it("a block the bin took out, its page back on the disk from another device", async () => {
		const { files, ids } = await insertedBlocks("one");
		const id = ids[0]!;
		const s = open(files, { [A]: PLAIN });
		expect(await s.drawn(A), "premise: the note draws the block").toEqual([id]);
		const removed = s.p.blockPlaced.remove(A, id, null) as Promise<boolean>;
		await pastEveryTimer();
		expect(await removed, "premise: the bin took it out").toBe(true);
		expect(s.r.fake.files.has(pagePath(id)), "premise: its page went to the ink trash").toBe(false);
		s.r.fake.externalWrite(pagePath(id), files.get(pagePath(id))!);
		await listedAndNotDrawn(s, id, A);
	});

	it("a block page with no box to draw it in", async () => {
		const { files, ids } = await insertedBlocks("one");
		const { blockBox: _box, ...page } = JSON.parse(files.get(pagePath(ids[0]!))!) as Record<string, unknown>;
		files.set(pagePath(ids[0]!), JSON.stringify(page));
		await listedAndNotDrawn(open(files, { [A]: PLAIN }), ids[0]!, A);
	});
});

describe("a block an open note draws is no row, whatever the plugin still looks up", () => {
	it("the note's blocks are being looked up for the first time", async () => {
		const { files, ids } = await insertedBlocks("one");
		const s = open(placeLost(files), { [A]: PLAIN });
		await inlineInk.ensureLoaded(A);
		const looks = s.holdLooks();
		const note = await s.openNote(A);
		expect(looks.waiting(), "premise: the look has not ended").toBeGreaterThan(0);
		expect(s.p.blockPlaced.read(A), "premise: the note's ink file is read, its block not found yet").toEqual({ places: [], twice: [], unplaced: [] });
		const list = s.recoverInk();
		await pastEveryTimer();
		looks.end();
		await pastEveryTimer();
		expect((await list).words, "asked while it ran").toEqual([FIND_INK_WORDS.empty]);
		expect(note.blocks(), "the note draws it once the look ended").toEqual(ids);
		expect((await s.recoverInk()).words).toEqual([FIND_INK_WORDS.empty]);
		note.close();
	});

	it("they are looked up again after the block's picture came in anew", async () => {
		const { files, ids } = await insertedBlocks("one");
		const s = open(placeLost(files), { [A]: PLAIN });
		const note = await s.openNote(A);
		const looks = s.holdLooks();
		await s.arrive(pictureOf(ids[0]!), files.get(pictureOf(ids[0]!))!);
		expect(looks.waiting(), "premise: the look has not ended").toBeGreaterThan(0);
		expect(note.blocks(), "premise: the note draws the block").toEqual(ids);
		const list = s.recoverInk();
		await pastEveryTimer();
		looks.end();
		await pastEveryTimer();
		expect((await list).words, "asked while it ran").toEqual([FIND_INK_WORDS.empty]);
		expect((await s.recoverInk()).words).toEqual([FIND_INK_WORDS.empty]);
		note.close();
	});

	it("the note's properties were half typed while a picture came in", async () => {
		const { files, ids } = await insertedBlocks("one");
		const s = open(undone(files), { [A]: PLAIN });
		expect((await s.inReadingView(A)).named, "premise: an undone insert with ink stands at the note's end").toEqual(ids);
		s.r.texts.set(A, BROKEN);
		await s.arrive(pictureOf(ids[0]!), files.get(pictureOf(ids[0]!))!);
		s.r.texts.set(A, PLAIN);
		expect((await s.inReadingView(A)).named, "it still does").toEqual(ids);
		expect((await s.recoverInk()).words).toEqual([FIND_INK_WORDS.empty]);
	});

	it("the block was inserted just now", async () => {
		const s = open(new Map(), { [A]: PLAIN });
		const note = await s.openNote(A);
		const id = await note.insert("one");
		expect(note.blocks(), "premise: the note draws the block").toEqual([id]);
		expect((await s.recoverInk()).words).toEqual([FIND_INK_WORDS.empty]);
		note.close();
	});
});

describe("a note not opened yet: a block the window leaves out is drawn when the note opens", () => {
	type State = { s: ReturnType<typeof open>; path: string; noPicture?: true };
	const states: [string, (files: Map<string, string>) => Promise<State>][] = [
		["the block has its place", async (files) => ({ s: open(files, { [A]: PLAIN }), path: A })],
		["its place is lost", async (files) => ({ s: open(placeLost(files), { [A]: PLAIN }), path: A })],
		["the note's ink file is damaged", async (files) => ({ s: open(files.set(NOTE_INK, files.get(NOTE_INK)!.slice(0, -40)), { [A]: PLAIN }), path: A })],
		["the note's ink file is from a newer version", async (files) => ({ s: open(files.set(NOTE_INK, JSON.stringify({ ...(JSON.parse(files.get(NOTE_INK)!) as object), schemaVersion: 99 })), { [A]: PLAIN }), path: A })],
		["the note's ink file is gone", async (files) => {
			files.delete(NOTE_INK);
			return { s: open(files, { [A]: PLAIN }), path: A };
		}],
		["the insert was undone, and there is ink in its page", async (files) => ({ s: open(undone(files), { [A]: PLAIN }), path: A })],
		["the note was renamed", async (files) => {
			const s = open(files, { [A]: PLAIN });
			await s.rename(A, RENAMED);
			return { s, path: RENAMED };
		}],
		["the note was renamed and the block's place is lost", async (files) => {
			const s = open(placeLost(files), { [A]: PLAIN });
			await s.rename(A, RENAMED);
			return { s, path: RENAMED };
		}],
		["the note was renamed while Obsidian was closed", async (files) => ({ s: open(files, { [RENAMED]: PLAIN }), path: RENAMED, noPicture: true })],
		["the block's picture is gone", async (files) => {
			for (const path of [...files.keys()]) if (path.endsWith(".svg")) files.delete(path);
			return { s: open(files, { [A]: PLAIN }), path: A, noPicture: true };
		}],
	];

	it.each(states)("%s: the editor", async (_state, make) => {
		const { files, ids } = await insertedBlocks("one");
		const { s, path } = await make(files);
		expect((await s.recoverInk()).words, "the window leaves it out").toEqual([FIND_INK_WORDS.empty]);
		expect(await s.drawn(path), "the note draws it").toEqual(ids);
		expect((await s.recoverInk()).words, "still no row").toEqual([FIND_INK_WORDS.empty]);
	});

	it.each(states)("%s: Reading view", async (_state, make) => {
		const { files, ids } = await insertedBlocks("one");
		const { s, path, noPicture } = await make(files);
		expect((await s.recoverInk()).words, "the window leaves it out").toEqual([FIND_INK_WORDS.empty]);
		expect(await s.inReadingView(path), "the note draws it").toEqual({ named: ids, pictures: noPicture ? [] : ids });
		expect((await s.recoverInk()).words, "still no row").toEqual([FIND_INK_WORDS.empty]);
	});
});

async function drawnOrListed(s: ReturnType<typeof open>, id: string, path: string): Promise<void> {
	const before = (await s.recoverInk()).rows.includes(pagePath(id));
	const drawn = (await s.drawn(path)).includes(id);
	const after = (await s.recoverInk()).rows.includes(pagePath(id));
	expect({ "left out, then not drawn": !before && !drawn, "not drawn and no row": !drawn && !after }).toEqual({ "left out, then not drawn": false, "not drawn and no row": false });
}

describe("a block missing from the note it belongs to is a row", () => {
	const lineOf = (id: string): string => `![[${pictureOf(id)}]]`;

	async function bin(s: ReturnType<typeof open>, id: string): Promise<void> {
		const removed = s.p.blockPlaced.remove(A, id, null) as Promise<boolean>;
		await pastEveryTimer();
		expect(await removed, "premise: the bin took it out").toBe(true);
		expect(s.r.fake.files.has(pagePath(id)), "premise: its page went to the ink trash").toBe(false);
	}

	it("the bin took it out, a line of its picture brought it back, and the line is gone again", async () => {
		const { files, ids } = await insertedBlocks("one");
		const s = open(files, { [A]: PLAIN });
		const note = await s.openNote(A);
		await bin(s, ids[0]!);
		await note.edit({ from: PLAIN.length, insert: `\n${lineOf(ids[0]!)}\n` }, "input.paste");
		expect(note.blocks(), "premise: the line draws it").toEqual(ids);
		expect((await s.recoverInk()).rows, "the line shows it").toEqual([]);
		await note.edit({ from: PLAIN.length, to: note.text().length }, "delete.selection");
		expect(note.blocks(), "premise: the open note does not draw it").toEqual([]);
		expect((await s.recoverInk()).rows).toEqual([pagePath(ids[0]!)]);
		note.close();
		await drawnOrListed(s, ids[0]!, A);
		await s.rename(A, RENAMED);
		await drawnOrListed(s, ids[0]!, RENAMED);
	});

	it("the bin took it out while a line of its picture stood in the note; the line was deleted, undone and deleted again by redo", async () => {
		const { files, ids } = await insertedBlocks("one");
		const line = `\n${lineOf(ids[0]!)}\n`;
		const s = open(files, { [A]: PLAIN + line });
		const note = await s.openNote(A);
		await bin(s, ids[0]!);
		await note.edit({ from: PLAIN.length, to: PLAIN.length + line.length }, "delete.selection");
		await note.undo();
		expect([note.text(), note.blocks()], "premise: the undo brought the line and the block back").toEqual([PLAIN + line, ids]);
		await note.redo();
		expect([note.text(), note.blocks()], "premise: both are gone again").toEqual([PLAIN, []]);
		expect((await s.recoverInk()).rows).toEqual([pagePath(ids[0]!)]);
		note.close();
		await drawnOrListed(s, ids[0]!, A);
	});

	it.each([["after its picture", true], ["with no picture", false]])("its page came from another device %s while the note was open, its place lost: the window has the note draw it", async (_when, picture) => {
		const { files, ids } = await insertedBlocks("one");
		const id = ids[0]!;
		const s = open(new Map([[NOTE_INK, placeLost(files).get(NOTE_INK)!]]), { [A]: PLAIN });
		const note = await s.openNote(A);
		if (picture) await s.arrive(pictureOf(id), files.get(pictureOf(id))!);
		await s.arrive(pagePath(id), files.get(pagePath(id))!);
		expect(note.blocks(), "premise: the open note does not draw it").toEqual([]);
		const { rows } = await s.recoverInk();
		await pastEveryTimer();
		expect({ rows, drawn: note.blocks() }).toEqual({ rows: [], drawn: [id] });
		note.close();
		await drawnOrListed(s, id, A);
	});

	it("its page was the last of its files to come, its place kept: a row until the note is opened again", async () => {
		const { files, ids } = await insertedBlocks("one");
		const id = ids[0]!;
		const page = files.get(pagePath(id))!;
		files.delete(pagePath(id));
		const s = open(files, { [A]: PLAIN });
		const note = await s.openNote(A);
		await s.arrive(pagePath(id), page);
		expect(note.blocks(), "premise: the open note does not draw it").toEqual([]);
		expect((await s.recoverInk()).rows).toEqual([pagePath(id)]);
		note.close();
		expect(await s.drawn(A), "opened again the note draws it").toEqual(ids);
		expect((await s.recoverInk()).words).toEqual([FIND_INK_WORDS.empty]);
	});

	it("the note was open before it had a page id; the id and the block then came from another device, its place lost", async () => {
		const { files, ids } = await insertedBlocks("one");
		const s = open(new Map(), { [A]: "First paragraph.\n\nSecond paragraph.\n" });
		expect(await s.drawn(A), "premise: the note has no block").toEqual([]);
		for (const [path, bytes] of placeLost(files)) await s.arrive(path, bytes);
		s.r.texts.set(A, PLAIN);
		s.p.checkPageIdentity(A);
		await pastEveryTimer();
		await drawnOrListed(s, ids[0]!, A);
	});

	it("its insert was undone on another device before any ink; the ink came after the note was open", async () => {
		const { files, ids } = await insertedBlocks("one");
		const id = ids[0]!;
		const inked = files.get(pagePath(id))!;
		const s = open(undone(files).set(pagePath(id), JSON.stringify({ ...(JSON.parse(inked) as object), strokes: [] })), { [A]: PLAIN });
		expect(await s.drawn(A), "premise: an undone insert with no ink is not drawn").toEqual([]);
		await s.arrive(pagePath(id), inked);
		await drawnOrListed(s, id, A);
	});

	it("its note took the name of a note that was open, its place lost", async () => {
		const mine = await insertedBlocks("mine");
		const other = await insertedBlocks("other");
		const id = other.ids[0]!.replace(SHARED, OTHER);
		seen.add(id);
		const s = open(placeLost(new Map([...mine.files, ...inNote(other.files, OTHER, B.slice(0, -3))]), pagePath(OTHER)), { [A]: PLAIN, [B]: noteText(OTHER) });
		expect(await s.drawn(A), "premise: the first note was open").toEqual(mine.ids);
		await s.rename(A, RENAMED);
		await s.rename(B, A);
		await drawnOrListed(s, id, A);
		expect(await s.drawn(RENAMED), "the first note draws its own block under its new name").toEqual(mine.ids);
		expect((await s.recoverInk()).rows).not.toContain(pagePath(mine.ids[0]!));
	});
});

describe("two notes merged into one, a block in each", () => {
	async function merge(heardFirst: "the kept note's change" | "the other note's delete", before: { open?: boolean; otherPlaceLost?: boolean } = {}) {
		const kept = await insertedBlocks("kept");
		const other = await insertedBlocks("other");
		const keptBlock = kept.ids[0]!;
		const otherBlock = other.ids[0]!.replace(SHARED, OTHER);
		seen.add(otherBlock);
		const files = new Map([...kept.files, ...inNote(other.files, OTHER, B.slice(0, -3))]);
		const s = open(before.otherPlaceLost ? placeLost(files, pagePath(OTHER)) : files, { [A]: PLAIN, [B]: noteText(OTHER) });
		expect([s.p.pageIds.owner(SHARED), s.p.pageIds.owner(OTHER)], "premise: each note holds its own page id").toEqual([A, B]);
		if (before.open) expect([await s.drawn(A), await s.drawn(B)], "premise: each note was open and drew its block").toEqual([[keptBlock], [otherBlock]]);
		s.r.texts.set(A, `${noteText(OTHER)}\nThe other note's text.\n`);
		const rows: string[][] = [(await s.recoverInk()).rows];
		if (heardFirst === "the other note's delete") await s.trash(B);
		s.p.checkPageIdentity(A);
		await vi.advanceTimersByTimeAsync(50);
		if (heardFirst === "the kept note's change") await s.trash(B);
		rows.push((await s.recoverInk()).rows);
		await pastEveryTimer();
		rows.push((await s.recoverInk()).rows);
		return { s, rows, id: parseMarkdownPage(s.r.texts.get(A)!).pageId, keptBlock, otherBlock };
	}

	it.each(["the kept note's change", "the other note's delete"] as const)("the kept note's block is listed from the merge on, %s heard first", async (first) => {
		const m = await merge(first);
		expect(m.s.r.texts.has(A), "premise: the note the block was made in still stands at its path").toBe(true);
		expect(m.id, "premise: it holds another page id now").not.toBe(SHARED);
		expect(await m.s.drawn(A), "premise: it does not draw its old block").not.toContain(m.keptBlock);
		for (const [i, when] of ["the merge not heard yet", "the merge heard", "the old page id let go"].entries()) expect(m.rows[i], when).toContain(pagePath(m.keptBlock));
	});

	it("the other note's block is listed though the kept note draws a copy of it", async () => {
		const m = await merge("the kept note's change");
		expect(m.id, "premise: the kept note got a page id of its own").not.toBe(OTHER);
		const drawn = await m.s.drawn(A);
		expect(drawn, "premise: it does not draw the other note's block").not.toContain(m.otherBlock);
		expect(drawn.map((id) => id.split(".")[0]), "it draws one block, a copy of its own").toEqual([m.id]);
		expect(m.rows[2]).toContain(pagePath(m.otherBlock));
	});

	const places = [["its place kept", false], ["its place lost", true]] as const;

	it.each(places)("neither note was open before: the other note's block, %s, is no row, and the kept note draws it when it opens", async (_place, otherPlaceLost) => {
		const m = await merge("the other note's delete", { otherPlaceLost });
		expect(m.id, "premise: the kept note ends on the other note's page id").toBe(OTHER);
		expect(m.rows[2], "the window leaves it out").not.toContain(pagePath(m.otherBlock));
		expect(await m.s.drawn(A), "the note draws it").toEqual([m.otherBlock]);
		expect((await m.s.recoverInk()).rows, "still no row").not.toContain(pagePath(m.otherBlock));
	});

	it.each(places)("neither note was open before: the other note's block, %s, is on the list Reading view draws from", async (_place, otherPlaceLost) => {
		const m = await merge("the other note's delete", { otherPlaceLost });
		expect(m.rows[2], "the window leaves it out").not.toContain(pagePath(m.otherBlock));
		expect(await m.s.inReadingView(A)).toEqual({ named: [m.otherBlock], pictures: [] });
	});

	it.each(places.flatMap((place) => (["the kept note's change", "the other note's delete"] as const).map((first) => [place[0], first, place[1]] as const)))("both notes were open before: each block is drawn or listed, the other's with %s, %s heard first", async (_place, first, otherPlaceLost) => {
		const m = await merge(first, { open: true, otherPlaceLost });
		await drawnOrListed(m.s, m.keptBlock, A);
		await drawnOrListed(m.s, m.otherBlock, A);
	});
});

describe("a new block's page kept while its note could not be written keeps its row", () => {
	const KEPT = "kept-id.block200001";

	it.each([
		["under the block's own id, in a note that never took a page id", NO_ID],
		["under an id no note names, beside a note with a page id of its own", PLAIN],
	])("kept %s", async (_where, text) => {
		const note: [string, string] = [NOTE_INK, serializePage({ ...emptyPage(SHARED), surface: "inline", strokes: [stroke("on-the-note")] })];
		const s = open(new Map([await keptPage(KEPT), ...(text === PLAIN ? [note] : [])]), { [A]: text });
		expect(s.p.pageIds.owner("kept-id"), "premise: no note holds the page's note id").toBeUndefined();
		expect(findInkLookups(s.p).notesFor("kept-id"), "premise: no note is found for it").toEqual([]);
		expect(await blockKeepHost(s.p).placed?.(KEPT), "premise: the block counts as placed all the same").toBe(true);
		expect(await s.drawn(A), "premise: the note does not draw the block").toEqual([]);
		expect((await s.recoverInk()).rows).toContain(pagePath(KEPT));
	});

	it("the block has its saved place, but the ledger alone has the note under the id", async () => {
		const s = open(new Map([await keptPage(KEPT)]), { [A]: NO_ID });
		s.p.pageIds.register(A, "kept-id", true);
		await placedAndNotDrawn(s, KEPT);
	});

	it("the block has its saved place, but Obsidian cannot read the properties that hold the note's id line", async () => {
		const { files, ids } = await insertedBlocks("one");
		const s = open(files, { [A]: PLAIN });
		s.r.texts.set(A, BROKEN);
		await placedAndNotDrawn(s, ids[0]!);
	});

	async function placedAndNotDrawn(s: ReturnType<typeof open>, id: string): Promise<void> {
		inlineInk.record(A).blockPlaces = [{ pageId: id, from: 0 }];
		expect(await blockKeepHost(s.p).placed?.(id), "premise: the block counts as placed").toBe(true);
		expect(findInkLookups(s.p).notesFor(id.slice(0, id.lastIndexOf(".block"))), "premise: the note is found for the page").toEqual([A]);
		expect(await s.drawn(A), "premise: the note does not draw the block").toEqual([]);
		expect((await s.recoverInk()).rows).toContain(pagePath(id));
	}

	it("the note holds the id by now, but the block's first save is still owed", async () => {
		const page = await keptPage(KEPT);
		const s = open(new Map(), { [A]: PLAIN });
		const draft = await makeDraft({ readPageId: () => SHARED, newPageId: () => "unused", inkFileNames: async () => [], namesBesideNote: async () => [] }, () => A, { width: 600, rowPx: 24 });
		seen.add(draft.pageId);
		s.r.fake.externalWrite(pagePath(draft.pageId), page[1].split(KEPT).join(draft.pageId));
		expect(isDraftBlock(draft.pageId), "premise: the block was never saved in the note").toBe(true);
		expect((await s.recoverInk()).rows).toContain(pagePath(draft.pageId));
	});
});

it("a block's page in two ink folders, the one its note draws not known: both files are listed", async () => {
	const at = [".handwriting", "assets/ink"].map((folder) => `${folder}/${BLOCK_1}.json`);
	const disk = new ListingAdapter();
	for (const [i, path] of at.entries()) disk.externalWrite(path, pageText(BLOCK_1, [`in-${i}`], { surface: "block", blockBox: { width: 600, height: 120 } }));
	const look = (shownPath: () => Promise<string>) => ({ ...lookups({ [SHARED]: [A] }), blockEmbedded: async () => false, blockDrawn: () => true, shownPath }) as FindInkLookups;
	const unknown = await runFind(disk, [".handwriting", "assets/ink"], look(async () => Promise.reject(new Error("the folder could not be asked"))));
	expect(listed(unknown)).toEqual(at);
});

it("the window reads each block's page once", async () => {
	const { files, ids } = await insertedBlocks("one", "two");
	const list = await open(files, { [A]: PLAIN }).recoverInk();
	expect(list.reads.filter((path) => ids.some((id) => path === pagePath(id))).sort()).toEqual(ids.map(pagePath).sort());
});
