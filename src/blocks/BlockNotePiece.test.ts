import { history } from "@codemirror/commands";
import { EditorState, type Extension, type TransactionSpec } from "@codemirror/state";
import { EditorView, type ViewUpdate } from "@codemirror/view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parsePage, serializePage } from "../model/PageData";
import { BlockInkWidget, blockEmbedExtension } from "./BlockEmbedExtension";
import { setBlockSaves } from "./BlockInkSession";
import { blockInsertPoint } from "./BlockPlace";
import { markPlaced } from "./BlockPlaceSave";
import { BlockSvgWriter } from "./BlockSvgWriter";
import { blockEmbedHost, blockSvgHost, writeBlockPicturesOnSaves, type AskedBlockSaves } from "./BlockSvgWiring";
import { noteLanguage } from "./blockEmbedDrawRig.test.util";
import { A, BLOCK_1, BLOCK_2, SHARED, pastEveryTimer, rig, setUpRig, tearDownRig, type Rig } from "./blockDuplicateMoveRig.test.util";

vi.mock("obsidian", async (original) => {
	const { StateField } = await import("@codemirror/state");
	return {
		...(await original<object>()),
		editorEditorField: StateField.define<unknown>({ create: () => null, update: (v) => v }),
		editorInfoField: StateField.define<unknown>({ create: () => null, update: (v) => v }),
		editorLivePreviewField: StateField.define<boolean>({ create: () => true, update: (v) => v }),
	};
});
const { editorEditorField, editorInfoField, editorLivePreviewField, MarkdownView, TFile } = await import("obsidian");

const HEAD = `---\nhandwriting-page-id: ${SHARED}\n---\n`;
const EMBED = "![[Original.block1.svg]]";

type Reader = { update(u: ViewUpdate): void; destroy(): void };
type Owner = InstanceType<typeof MarkdownView>;
type Place = { pageId: string; from: number };

const unload: (() => void)[] = [];
let r: Rig;
let p: Rig["plugin"];
let extension: Extension;

const fileAt = (path: string) => Object.assign(new TFile(), { path, name: path, basename: path.replace(/\.[^.]*$/, ""), extension: path.slice(path.lastIndexOf(".") + 1), parent: null });

beforeEach(() => {
	setUpRig();
	vi.stubGlobal("getComputedStyle", () => ({ paddingLeft: "0px", paddingRight: "0px", lineHeight: "24px", fontSize: "16px", getPropertyValue: () => "" }));
	r = rig([A]);
	p = r.plugin;
	const known = (path: string) => (r.texts.has(path) || (path.endsWith(".svg") && r.fake.files.has(path)) ? fileAt(path) : null);
	p.app.vault.getFileByPath = known;
	p.app.vault.getAbstractFileByPath = known;
	p.app.vault.getResourcePath = (f: { path: string }) => `app://vault/${f.path}`;
	p.app.vault.on = () => ({});
	p.app.vault.offref = () => {};
	p.app.vault.create = async (path: string, text: string) => r.fake.externalWrite(path, text);
	p.app.vault.modify = (f: { path: string }, text: string) => p.app.vault.adapter.write(f.path, text);
	p.app.vault.adapter.list = async (folder: string) => ({
		files: [...r.fake.files.keys()].filter((k) => k.startsWith(folder + "/") && !k.slice(folder.length + 1).includes("/")),
		folders: [],
	});
	p.app.workspace.getLeavesOfType = () => [];
	p.app.metadataCache.resolvedLinks = {};
	p.app.metadataCache.getFirstLinkpathDest = (path: string) => known(path);
	p.app.metadataCache.fileToLinktext = (f: { path: string }) => f.path;
	p.app.loadLocalStorage = () => null;
	p.app.saveLocalStorage = () => {};
	p.register = (run: () => void) => void unload.push(run);
	const asked: AskedBlockSaves = new Map();
	const writer = new BlockSvgWriter(blockSvgHost(p, asked));
	unload.push(() => writer.dispose());
	writeBlockPicturesOnSaves(p.store, writer, asked);
	p.blockPictures = writer;
	setBlockSaves(writer.savesFor);
	extension = blockEmbedExtension(blockEmbedHost(p));
});

afterEach(() => {
	for (const stop of unload.splice(0)) stop();
	setBlockSaves(null);
	tearDownRig();
});

function note(text: string, places: readonly Place[], made: readonly string[] = places.map((s) => s.pageId)): void {
	r.texts.set(A, text);
	const ink = parsePage(r.fake.files.get(`.handwriting/${SHARED}.json`)!, SHARED).data;
	if (places.length > 0) ink.unknownTop.blockPlaces = places;
	r.fake.externalWrite(`.handwriting/${SHARED}.json`, serializePage(ink));
	for (const id of made) {
		const page = markPlaced(parsePage(r.fake.files.get(`.handwriting/${id}.json`)!, id).data);
		r.fake.externalWrite(`.handwriting/${id}.json`, serializePage(page));
	}
	p.buildPageIdIndex();
}

function view(path = A): Owner {
	class NoteView extends MarkdownView {
		getMode(): "source" {
			return "source";
		}
	}
	return Object.assign(new NoteView(undefined as never), { file: fileAt(path), editor: undefined }) as unknown as Owner;
}

function editor(owner: Owner) {
	let reader: Reader | null = null;
	const cm = {
		state: EditorState.create({}),
		get viewport() {
			return { from: 0, to: cm.state.doc.length };
		},
		contentDOM: { clientWidth: 640 },
		defaultLineHeight: 24,
		dom: { isConnected: true },
		requestMeasure: () => {},
		dispatch(spec: TransactionSpec) {
			const tr = cm.state.update(spec);
			cm.state = tr.state;
			reader?.update({ view: cm, startState: tr.startState, state: tr.state, transactions: [tr], docChanged: tr.docChanged } as unknown as ViewUpdate);
		},
	};
	const asView = cm as unknown as EditorView;
	const close = (): void => {
		reader?.destroy();
		reader = null;
	};
	unload.push(close);
	return {
		cm,
		close,
		set(text: string): void {
			close();
			const own = [editorEditorField.init(() => asView), editorInfoField.init(() => owner)];
			cm.state = EditorState.create({ doc: text, extensions: [history(), ...own, editorLivePreviewField, noteLanguage(), extension] });
			reader = (extension as unknown as { create(v: EditorView): Reader }).create(asView);
		},
		blocks(): { from: number; to: number; id: string }[] {
			const out: { from: number; to: number; id: string }[] = [];
			for (const source of cm.state.facet(EditorView.decorations)) {
				const set = typeof source === "function" ? source(asView) : source;
				set.between(0, cm.state.doc.length, (from, to, d) => {
					const w = (d as { widget?: unknown }).widget;
					if (w instanceof BlockInkWidget) out.push({ from, to, id: w.pageId });
				});
			}
			return out;
		},
		type(at: number, insert: string): void {
			cm.dispatch({ changes: { from: at, insert }, userEvent: "input.type" });
		},
	};
}
type Editor = ReturnType<typeof editor>;

async function open(more: object = {}): Promise<Editor> {
	const owner = Object.assign(view(), more);
	const own = editor(owner);
	(owner as unknown as { editor: unknown }).editor = { cm: own.cm };
	own.set(r.texts.get(A)!);
	await pastEveryTimer();
	return own;
}

async function settle(): Promise<void> {
	await pastEveryTimer();
	await p.store.flushPage(SHARED);
	await pastEveryTimer();
}

const saved = (): Place[] => {
	const raw = JSON.parse(r.fake.files.get(`.handwriting/${SHARED}.json`)!) as { blockPlaces?: (Place & { out?: boolean })[] };
	return (raw.blockPlaces ?? []).filter((s) => !s.out).map((s) => ({ pageId: s.pageId, from: s.from }));
};
const at = (places: readonly Place[]) => places.map((s) => ({ from: s.from, to: s.from, id: s.pageId }));

async function openPiece(subpath: string | undefined, text: string): Promise<Editor> {
	const owner = { file: fileAt(A), subpath, editor: undefined } as unknown as Owner;
	const piece = editor(owner);
	(owner as unknown as { editor: unknown }).editor = { cm: piece.cm };
	piece.set(text);
	await pastEveryTimer();
	return piece;
}

describe("one piece of the note edited in a view of its own: the note's blocks stay in the note", () => {
	const NOTE = `${HEAD}First paragraph.\n\n## Later\n\nA line under it.\n\nOne more. ^spot\n\nLast paragraph.[^1]\n\n[^1]: Footnote text.\n`;
	const PLACES: readonly Place[] = [{ pageId: BLOCK_1, from: NOTE.indexOf("First") }, { pageId: BLOCK_2, from: NOTE.indexOf("Last") }];
	const PIECES = [
		["a heading's section", "#Later", NOTE.slice(NOTE.indexOf("\nA line under it."))],
		["one paragraph", "#^spot", "One more. ^spot"],
		["a footnote", "#[^1]", "Footnote text."],
	] as const;

	it.each(PIECES)("%s: no block is drawn in it", async (_what, subpath, text) => {
		note(NOTE, PLACES);
		const piece = await openPiece(subpath, text);
		expect(piece.cm.state.field(editorInfoField)?.file?.path, "premise: the editor names the note").toBe(A);
		expect(piece.blocks()).toEqual([]);
	});

	it.each(PIECES)("%s, the note open in no pane: a letter typed in it, and the note opened after shows its blocks where they were", async (_what, subpath, text) => {
		note(NOTE, PLACES);
		const piece = await openPiece(subpath, text);
		piece.type(3, "x");
		await settle();
		piece.close();
		await settle();
		const at3 = NOTE.indexOf(text) + 3;
		r.texts.set(A, `${NOTE.slice(0, at3)}x${NOTE.slice(at3)}`);
		const own = await open();
		const above = own.blocks().map((b) => [b.id, own.cm.state.doc.sliceString(b.from).trimStart().slice(0, 5)]);
		expect(above).toEqual([[BLOCK_1, "First"], [BLOCK_2, "Last "]]);
	});

	it("known gap: a whole line typed in it above a block, the note open in no pane: the note opened after shows that block above the line, not above its paragraph", async () => {
		note(NOTE, PLACES);
		const piece = await openPiece("#^spot", "One more. ^spot");
		const line = "A longer line, typed in the card.\n\n";
		piece.type(0, line);
		await settle();
		piece.close();
		await settle();
		r.texts.set(A, NOTE.replace("One more.", `${line}One more.`));
		const own = await open();
		expect(own.blocks().map((b) => [b.id, own.cm.state.doc.sliceString(b.from).trimStart().slice(0, 5)])).toEqual([[BLOCK_1, "First"], [BLOCK_2, line.slice(0, 5)]]);
	});

	it("known gap: one letter typed in it above a block that stands where the insert puts it, the note open in no pane: the note opened after shows that block above its paragraph, not under it", async () => {
		const from = blockInsertPoint(NOTE, NOTE.indexOf("One more."));
		expect(NOTE.slice(0, from).trimEnd().split("\n").pop(), "premise: the block stands under this paragraph").toBe("One more. ^spot");
		note(NOTE, [PLACES[0]!, { pageId: BLOCK_2, from }]);
		const piece = await openPiece("#Later", NOTE.slice(NOTE.indexOf("\nA line under it.")));
		piece.type(3, "x");
		await settle();
		piece.close();
		await settle();
		expect(saved().find((s) => s.pageId === BLOCK_2)?.from, "premise: typing in the piece saved no place").toBe(from);
		r.texts.set(A, NOTE.replace("A line under it.", "A xline under it."));
		const own = await open();
		expect(own.blocks().map((b) => [b.id, own.cm.state.doc.sliceString(b.from).trimStart().slice(0, 5)])).toEqual([[BLOCK_1, "First"], [BLOCK_2, "One m"]]);
	});

	it.each([["open in no pane", 0], ["open in one pane beside it", 1], ["open in two panes", 2]] as const)("a paragraph typed in, emptied and closed, the note %s: the note's list of places stays whole, and no block counts as one without a place", async (_where, panes) => {
		note(NOTE, PLACES);
		const own: Editor[] = [];
		for (let i = 0; i < panes; i++) own.push(await open());
		await settle();
		const file = () => r.fake.files.get(`.handwriting/${SHARED}.json`)!, was = file(), text = "One more. ^spot", from = NOTE.indexOf(text);
		expect(saved(), "premise: the note keeps two places").toEqual(PLACES);
		const piece = await openPiece("#^spot", text);
		piece.type(3, "x");
		await settle();
		piece.cm.dispatch({ changes: { from: 0, to: piece.cm.state.doc.length } });
		await settle();
		expect(piece.cm.state.doc.length, "premise: the piece is empty").toBe(0);
		expect(piece.blocks()).toEqual([]);
		expect(file(), "the note's ink file after the piece alone").toBe(was);
		for (const e of own) e.cm.dispatch({ changes: { from, to: from + text.length } });
		await settle();
		piece.close();
		await settle();
		const now = panes === 0 ? PLACES : [PLACES[0]!, { pageId: BLOCK_2, from: PLACES[1]!.from - text.length }];
		expect(saved()).toEqual(now);
		expect(p.blockPlaced.read(A), "none twice, none without a place").toMatchObject({ places: now, twice: [], unplaced: [] });
		for (const e of own) expect(e.blocks(), "each block once, at its place").toEqual(at(now));
		r.texts.set(A, NOTE.replace(text, ""));
		expect((await open()).blocks().map((b) => b.id), "opened again").toEqual([BLOCK_1, BLOCK_2]);
	});

	it("the note in Reading view, which draws its blocks from the saved places: a letter typed in a footnote's window moves none", async () => {
		note(NOTE, PLACES);
		await open();
		const piece = await openPiece("#[^1]", "Footnote text.");
		piece.type(3, "x");
		await settle();
		expect(p.blockPlaced.read(A)!.places.map((s: Place) => ({ pageId: s.pageId, from: s.from }))).toEqual(PLACES);
	});

	it("opened before the note's places are read: none is drawn in it once they are", async () => {
		note(NOTE, PLACES);
		const owner = { file: fileAt(A), subpath: "#Later", editor: undefined } as unknown as Owner;
		const piece = editor(owner);
		(owner as unknown as { editor: unknown }).editor = { cm: piece.cm };
		piece.set("A line under it.\n");
		expect(piece.blocks(), "premise: nothing is read yet").toEqual([]);
		await pastEveryTimer();
		expect(p.blockPlaced.read(A)?.places, "premise: the places are read").toHaveLength(2);
		expect(piece.blocks()).toEqual([]);
	});

	it("a block whose place is lost is not drawn at the piece's end", async () => {
		note(NOTE, [], [BLOCK_1]);
		expect((await openPiece("#Later", "A line under it.\n")).blocks()).toEqual([]);
	});

	it("control: the note open in a pane that takes the letter too: every saved place is right in the end", async () => {
		note(NOTE, PLACES);
		const own = await open();
		const piece = await openPiece("#[^1]", "Footnote text.");
		piece.type(3, "x");
		own.type(NOTE.indexOf("Footnote") + 3, "x");
		await settle();
		expect(own.blocks()).toEqual(at(PLACES));
		expect(saved()).toEqual(PLACES);
	});

	it.each<[string, string | undefined]>([["a canvas card", ""], ["a hover", undefined]])("control: the whole note in a view of its own, %s, draws its blocks, and a line typed there saves where they are", async (_what, subpath) => {
		note(NOTE, PLACES);
		const whole = await openPiece(subpath, NOTE);
		expect(whole.blocks()).toEqual(at(PLACES));
		whole.type(NOTE.indexOf("First"), "New line.\n");
		await settle();
		const down = PLACES.map((s) => ({ pageId: s.pageId, from: s.from === PLACES[0]!.from ? s.from : s.from + 10 }));
		expect(whole.blocks()).toEqual(at(down));
		expect(saved()).toEqual(down);
	});

	it("the note's own pane, its view with a `subpath`: it holds the whole note, so it draws every block, and a line typed there saves where they are", async () => {
		note(NOTE, PLACES);
		const own = await open({ subpath: "#Later" });
		expect(own.cm.state.field(editorInfoField), "premise: the view carries it").toMatchObject({ subpath: "#Later" });
		expect(own.blocks()).toEqual(at(PLACES));
		own.type(NOTE.indexOf("## Later"), "New line.\n");
		await settle();
		const down = [PLACES[0]!, { pageId: BLOCK_2, from: PLACES[1]!.from + 10 }];
		expect(own.blocks()).toEqual(at(down));
		expect(saved()).toEqual(down);
	});

	it("control: an embed line in the piece draws the block that only the line shows, and leaves one with a place to the note", async () => {
		const text = `A line.\n${EMBED}\n`;
		note(`${NOTE}\n${text}`, []);
		const piece = await openPiece("#Later", text);
		expect(piece.blocks()).toEqual([{ from: text.indexOf(EMBED), to: text.indexOf(EMBED) + EMBED.length, id: BLOCK_1 }]);
	});

	it("control: the same line of a block with a place in the note keeps Obsidian's picture", async () => {
		const text = `A line.\n${EMBED}\n`;
		note(`${NOTE}\n${text}`, [PLACES[0]!]);
		const piece = await openPiece("#Later", text);
		expect(piece.blocks().filter((b) => b.to > b.from)).toEqual([]);
	});
});
