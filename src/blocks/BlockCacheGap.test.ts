import { history } from "@codemirror/commands";
import { EditorState, type TransactionSpec } from "@codemirror/state";
import { EditorView, type ViewUpdate } from "@codemirror/view";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { inlineInk } from "../inline/InkOverlayRegistry";
import { emptyPage, parsePage, serializePage } from "../model/PageData";
import { BlockInkWidget, blockEmbedExtension, PLACE_SAVE_REST_MS } from "./BlockEmbedExtension";
import { setBlockSaves } from "./BlockInkSession";
import { blockOwnerUnread, mayWriteBlock } from "./BlockOwnership";
import { BLOCK_PLACES_KEY, markPlaced } from "./BlockPlaceSave";
import { BlockSvgWriter } from "./BlockSvgWriter";
import { blockEmbedHost, blockSvgHost, writeBlockPicturesOnSaves, type AskedBlockSaves } from "./BlockSvgWiring";
import { noteLanguage } from "./blockEmbedDrawRig.test.util";
import { A, B, BLOCK_1, BLOCK_2, SHARED, pastEveryTimer, rig, setUpRig, tearDownRig, type Rig } from "./blockDuplicateMoveRig.test.util";

const shown = vi.hoisted(() => ({ view: { file: null as { path: string } | null } }));

vi.mock("obsidian", async (original) => {
	const { StateField } = await import("@codemirror/state");
	return {
		...(await original<object>()),
		editorInfoField: StateField.define({ create: () => shown.view, update: (v) => v }),
		editorLivePreviewField: StateField.define({ create: () => true, update: (v) => v }),
	};
});
const { editorInfoField, editorLivePreviewField, TFile } = await import("obsidian");

const KEY = "handwriting-page-id";
const PLACED = `${SHARED}.block9`;
const PLACED_FILE = `.handwriting/${PLACED}.json`;
const ROW = "The row over the block.";
const BODY = `${ROW}\n\nThe row under it.\n\n![[Original.block1.svg]]\n\n![[Original.block2.svg]]\n\nLast.\n`;
const NOTE = `---\n${KEY}: ${SHARED}\n---\n${BODY}`;
const WORD = " typed word";
const KEY_MS = 100;

type Reader = { update(u: ViewUpdate): void; destroy(): void };
type Entry = { frontmatter?: Record<string, unknown>; sections: { type: string }[] } | null;

const unload: (() => void)[] = [];
let r: Rig;
let p: Rig["plugin"];
let extension: ReturnType<typeof blockEmbedExtension>;
let answers: Map<string, Entry>;
let heard: Set<(file: unknown) => void>;

beforeEach(() => {
	setUpRig();
	vi.stubGlobal("getComputedStyle", () => ({ paddingLeft: "0px", paddingRight: "0px", lineHeight: "24px", fontSize: "16px", getPropertyValue: () => "" }));
	r = rig([A]);
	p = r.plugin;
	answers = new Map();
	heard = new Set();
	const notes = new Map<string, InstanceType<typeof TFile>>();
	const fileAt = (path: string) => {
		const note = r.texts.has(path);
		if (!note && !(path.endsWith(".svg") && r.fake.files.has(path))) return null;
		const file = notes.get(path) ?? Object.assign(new TFile(), { path, name: path, basename: path.slice(0, path.lastIndexOf(".")), extension: note ? "md" : "svg", parent: null });
		notes.set(path, file);
		return file;
	};
	const { vault, metadataCache } = p.app;
	vault.getFileByPath = vault.getAbstractFileByPath = fileAt;
	vault.getResourcePath = (f: { path: string }) => `app://vault/${f.path}`;
	vault.on = () => ({});
	vault.offref = () => {};
	vault.create = async (path: string, text: string) => r.fake.externalWrite(path, text);
	vault.adapter.list = async (folder: string) => ({
		files: [...r.fake.files.keys()].filter((k) => k.startsWith(folder + "/") && !k.slice(folder.length + 1).includes("/")),
		folders: [],
	});
	p.app.workspace.getLeavesOfType = () => [];
	const entryOf = metadataCache.getCache;
	metadataCache.getCache = (path: string) => (answers.has(path) ? answers.get(path) : entryOf(path));
	metadataCache.getFileCache = (f: { path: string }) => metadataCache.getCache(f.path);
	metadataCache.on = (name: string, run: (file: unknown) => void) => {
		if (name === "changed") heard.add(run);
		return run;
	};
	metadataCache.offref = (run: (file: unknown) => void) => void heard.delete(run);
	metadataCache.resolvedLinks = {};
	metadataCache.getFirstLinkpathDest = (path: string) => (path.endsWith(".svg") ? fileAt(path) : null);
	metadataCache.fileToLinktext = (f: { path: string }) => f.path;
	p.register = (run: () => void) => void unload.push(run);
	p.app.loadLocalStorage = () => null;
	p.app.saveLocalStorage = () => {};

	r.texts.set(A, NOTE);
	const ink = emptyPage(SHARED);
	ink.surface = "inline";
	ink.unknownTop[BLOCK_PLACES_KEY] = [{ pageId: PLACED, from: overIt(NOTE) }];
	r.fake.externalWrite(`.handwriting/${SHARED}.json`, serializePage(ink));
	const page = (id: string) => parsePage(r.fake.files.get(`.handwriting/${id}.json`)!, id).data;
	r.fake.externalWrite(PLACED_FILE, serializePage(markPlaced({ ...page(BLOCK_1), pageId: PLACED })));
	r.fake.externalWrite(`.handwriting/${BLOCK_2}.json`, serializePage(markPlaced(page(BLOCK_2))));
	p.buildPageIdIndex();

	const host = blockEmbedHost(p);
	const asked: AskedBlockSaves = new Map();
	const writer = new BlockSvgWriter(blockSvgHost(p, asked));
	unload.push(() => writer.dispose());
	writeBlockPicturesOnSaves(p.store, writer, asked);
	p.blockPictures = writer;
	setBlockSaves(writer.savesFor);
	extension = blockEmbedExtension(host);
	vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
	for (const stop of unload.splice(0).reverse()) stop();
	setBlockSaves(null);
	tearDownRig();
});

const overIt = (text: string): number => text.indexOf("\n", text.indexOf("The row over the block.")) + 1;

async function pane(path = A) {
	shown.view = { file: p.app.vault.getFileByPath(path) };
	let reader: Reader;
	const view = {
		state: EditorState.create({ doc: r.texts.get(path)!, extensions: [history(), editorInfoField, editorLivePreviewField, noteLanguage(), extension] }),
		get viewport() {
			return { from: 0, to: view.state.doc.length };
		},
		contentDOM: { clientWidth: 640 },
		defaultLineHeight: 24,
		dom: { isConnected: true },
		requestMeasure: () => undefined,
		dispatch(spec: TransactionSpec) {
			const tr = view.state.update(spec);
			view.state = tr.state;
			reader.update({ view, startState: tr.startState, state: tr.state, transactions: [tr], docChanged: tr.docChanged } as unknown as ViewUpdate);
		},
	};
	const cm = view as unknown as EditorView;
	reader = (extension as unknown as { create(view: EditorView): Reader }).create(cm);
	unload.push(() => reader.destroy());
	await pastEveryTimer();
	const text = () => view.state.doc.toString();
	const drawn = (): { id: string; from: number }[] => {
		const out: { id: string; from: number }[] = [];
		for (const source of view.state.facet(EditorView.decorations)) {
			const set = typeof source === "function" ? source(cm) : source;
			set.between(0, view.state.doc.length, (from, _to, d) => {
				const w = (d as { widget?: unknown }).widget;
				if (w instanceof BlockInkWidget) out.push({ id: w.pageId, from });
			});
		}
		return out.sort((a, b) => a.from - b.from);
	};
	let caret = 0;
	const moveCaret = (): void => view.dispatch({ selection: { anchor: ++caret } });
	return { view, text, drawn, moveCaret };
}
type Pane = Awaited<ReturnType<typeof pane>>;

const all = (text: string) => [
	{ id: PLACED, from: overIt(text) },
	{ id: BLOCK_1, from: text.indexOf("![[Original.block1.svg]]") },
	{ id: BLOCK_2, from: text.indexOf("![[Original.block2.svg]]") },
];

function written(e: Pane): void {
	r.texts.set(A, e.text());
	answers.set(A, null);
}

function noteRead(entry?: Entry): void {
	if (entry === undefined) answers.delete(A);
	else answers.set(A, entry);
	p.checkPageIdentity(A);
	for (const run of [...heard]) run(p.app.vault.getFileByPath(A));
}

const NO_ID: Entry = { frontmatter: {}, sections: [{ type: "yaml" }] };
const UNREADABLE: Entry = { sections: [{ type: "yaml" }] };

const savedPlaces = () => (JSON.parse(r.fake.files.get(`.handwriting/${SHARED}.json`)!) as { blockPlaces: { pageId: string; from: number }[] }).blockPlaces.map(({ pageId, from }) => ({ pageId, from }));

it("a word typed over a block in one second, its place saved while Obsidian writes the note: every block stays in the editor", async () => {
	const e = await pane();
	expect(e.drawn(), "premise: the note draws its blocks").toEqual(all(NOTE));
	const page = r.fake.files.get(PLACED_FILE);
	for (const [i, key] of [...WORD].entries()) {
		if (i > 0) await vi.advanceTimersByTimeAsync(KEY_MS);
		e.view.dispatch({ changes: { from: e.text().indexOf(ROW) + ROW.length + i, insert: key }, userEvent: "input.type" });
	}
	await vi.advanceTimersByTimeAsync(PLACE_SAVE_REST_MS - 10);
	expect(e.drawn(), "premise: drawn till the write").toEqual(all(e.text()));
	written(e);
	await vi.advanceTimersByTimeAsync(20);
	const during = e.drawn();
	noteRead();
	await pastEveryTimer();
	expect(e.text()).toBe(NOTE.replace(ROW, ROW + WORD));
	expect(savedPlaces(), "premise: the place was saved, moved by the word").toEqual([{ pageId: PLACED, from: overIt(NOTE) + WORD.length }]);
	expect(r.fake.files.get(PLACED_FILE), "the block's page is not touched").toBe(page);
	expect({ during, after: e.drawn() }).toEqual({ during: all(e.text()), after: all(e.text()) });
});

it("a caret move while the cache has no entry keeps every block, and the right to write in one waits for the entry", async () => {
	const e = await pane();
	const rights = () => [PLACED, BLOCK_1].map((id) => ({ may: mayWriteBlock(id, A), unread: blockOwnerUnread(id, A) }));
	const [open, shut] = [{ may: true, unread: false }, { may: false, unread: true }];
	expect(rights()).toEqual([open, open]);
	written(e);
	e.moveCaret();
	expect(rights(), "no entry: nothing may write").toEqual([shut, shut]);
	expect(e.drawn()).toEqual(all(NOTE));
	noteRead();
	await pastEveryTimer();
	expect(rights()).toEqual([open, open]);
	expect(e.drawn()).toEqual(all(NOTE));
});

it.each<[string, Entry]>([
	["no id line", { frontmatter: {}, sections: [{ type: "yaml" }] }],
	["another id", { frontmatter: { [KEY]: "other-id" }, sections: [{ type: "yaml" }] }],
])("the blocks kept while there was no entry go out by themselves when the note is read and shows %s", async (_what, entry) => {
	const e = await pane();
	written(e);
	e.moveCaret();
	expect(e.drawn(), "premise: kept while there is no entry").toEqual(all(NOTE));
	noteRead(entry);
	await Promise.resolve();
	expect(e.drawn(), "with no key and no caret move").toEqual([]);
});

it.each<[string, () => void]>([
	["the note's entry shows no id for a moment", () => answers.set(A, NO_ID)],
	["the properties cannot be read for one save", () => noteRead(UNREADABLE)],
	["the plugin just gave the note this id, the cache still shows the one before", () => {
		vi.spyOn(p, "notePageId").mockReturnValue(SHARED);
		answers.set(A, { frontmatter: { [KEY]: "id-before" }, sections: [{ type: "yaml" }] });
	}],
])("%s and the blocks are drawn anew then: they are back by themselves when the note is read with its id", async (_what, change) => {
	const e = await pane();
	change();
	e.moveCaret();
	expect(e.drawn(), "premise: out, as before").toEqual([]);
	noteRead();
	await Promise.resolve();
	expect(e.drawn(), "with no key and no caret move").toEqual(all(NOTE));
});

it("the properties cannot be read for one save, and nothing draws the blocks anew meanwhile: they stand all along", async () => {
	const e = await pane();
	const seen: unknown[] = [];
	for (const entry of [UNREADABLE, undefined]) {
		noteRead(entry);
		await Promise.resolve();
		seen.push(e.drawn());
	}
	expect(seen).toEqual([all(NOTE), all(NOTE)]);
});

it.each<[string, Entry | undefined]>([
	["its id", undefined],
	["no id line", NO_ID],
])("Obsidian reads the note at every write while a word is typed, and shows %s as at the last look: no read redraws the blocks", async (_what, entry) => {
	const e = await pane();
	noteRead(entry);
	await Promise.resolve();
	const asked = vi.spyOn(e.view, "dispatch");
	for (const [i, key] of [...WORD].entries()) {
		e.view.dispatch({ changes: { from: e.text().indexOf(ROW) + ROW.length + i, insert: key }, userEvent: "input.type" });
		r.texts.set(A, e.text());
		noteRead(entry);
		await Promise.resolve();
	}
	expect(asked, "the keys alone").toHaveBeenCalledTimes(WORD.length);
});

it.each<[string, () => void]>([
	["an entry with no id line", () => answers.set(A, { frontmatter: {}, sections: [{ type: "yaml" }] })],
	["an entry with another id", () => answers.set(A, { frontmatter: { [KEY]: "other-id" }, sections: [{ type: "yaml" }] })],
	["no entry, and the note has the duplicate lock", () => {
		answers.set(A, null);
		vi.spyOn(inlineInk, "isDuplicateLocked").mockReturnValue(true);
	}],
	["no entry before the census, the saved memory naming the note", () => {
		answers.set(A, null);
		p.pageIdWatchReady = false;
		p.settings.pageOwners[SHARED] = A;
	}],
	["no entry, and the ledger names another note", () => {
		r.texts.set(B, NOTE);
		answers.set(A, null);
		p.pageIds.claimOwnership(SHARED, B);
	}],
	["no entry, and the entry before it showed no id line", () => {
		noteRead({ frontmatter: {}, sections: [{ type: "yaml" }] });
		answers.set(A, null);
		expect(p.pageIds.owner(SHARED), "premise: the ledger still names the note for a while").toBe(A);
	}],
])("as before, no block is drawn: %s", async (_state, change) => {
	const e = await pane();
	expect(e.drawn(), "premise: the note draws its blocks").toEqual(all(NOTE));
	change();
	e.moveCaret();
	expect(e.drawn()).toEqual([]);
});

it("as before, a copy of the note with no entry draws none of the original's blocks", async () => {
	r.texts.set(B, NOTE);
	answers.set(B, null);
	const e = await pane(B);
	expect(e.drawn()).toEqual([]);
	e.moveCaret();
	expect(e.drawn()).toEqual([]);
});
