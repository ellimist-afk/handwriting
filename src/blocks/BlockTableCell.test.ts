import { history } from "@codemirror/commands";
import { EditorState, type Extension, type TransactionSpec } from "@codemirror/state";
import { EditorView, type ViewUpdate } from "@codemirror/view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { emptyPage, parsePage, serializePage, type PageData } from "../model/PageData";
import { BlockInkWidget, blockEmbedExtension } from "./BlockEmbedExtension";
import { changeBlockStrokes, setBlockSaves } from "./BlockInkSession";
import { insertHandwritingBlock } from "./BlockInsert";
import { BLOCK_INSERT_SEEN_KEY } from "./BlockInsertAsk";
import { markPlaced } from "./BlockPlaceSave";
import { BlockSvgWriter } from "./BlockSvgWriter";
import { blockEmbedHost, blockSvgHost, writeBlockPicturesOnSaves, type AskedBlockSaves } from "./BlockSvgWiring";
import { noteLanguage } from "./blockEmbedDrawRig.test.util";
import { A, B, BLOCK_1, BLOCK_2, SHARED, pastEveryTimer, rig, setUpRig, tearDownRig, type Rig } from "./blockDuplicateMoveRig.test.util";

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
const CELL = "beta";
const TEXT = `${HEAD}First paragraph.\n\n| one | two |\n| --- | --- |\n| ${CELL} | gamma |\n\nLast paragraph.\n`;
const OVER = TEXT.indexOf("First");
const UNDER = TEXT.indexOf("Last");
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
	p.app.loadLocalStorage = (k: string) => (k === BLOCK_INSERT_SEEN_KEY ? true : null);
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

const BOTH: readonly Place[] = [{ pageId: BLOCK_1, from: OVER }, { pageId: BLOCK_2, from: UNDER }];

function view(path = A): Owner {
	class NoteView extends MarkdownView {
		getMode(): "source" {
			return "source";
		}
	}
	return Object.assign(new NoteView(undefined as never), { file: fileAt(path), editor: undefined }) as unknown as Owner;
}

function editor(owner: Owner, dom: object = { isConnected: true }) {
	let reader: Reader | null = null;
	const cm = {
		state: EditorState.create({}),
		get viewport() {
			return { from: 0, to: cm.state.doc.length };
		},
		contentDOM: { clientWidth: 640 },
		defaultLineHeight: 24,
		dom,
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
		set(text: string, caret = 0, names = true): void {
			close();
			const own = [...(names ? [editorEditorField.init(() => asView)] : []), editorInfoField.init(() => owner)];
			cm.state = EditorState.create({ doc: text, selection: { anchor: caret }, extensions: [history(), ...own, editorLivePreviewField, noteLanguage(), extension] });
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

async function open(caret = 0, dom?: object): Promise<{ owner: Owner; own: Editor }> {
	const owner = view();
	const own = editor(owner, dom);
	(owner as unknown as { editor: unknown }).editor = { cm: own.cm };
	own.set(r.texts.get(A)!, caret);
	await pastEveryTimer();
	return { owner, own };
}

async function clickCell(owner: Owner, text = CELL): Promise<Editor> {
	const cell = editor(owner);
	cell.set(text);
	await pastEveryTimer();
	return cell;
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

describe("a table cell being edited: the note's blocks stay in the note", () => {
	it("a click in a cell shows no block in the cell", async () => {
		note(TEXT, BOTH);
		const { owner, own } = await open();
		expect(own.blocks(), "premise: the note shows both blocks").toEqual(at(BOTH));
		expect(BOTH.every((s) => s.from > CELL.length), "premise: both places are past the cell's end").toBe(true);
		const cell = await clickCell(owner);
		expect(cell.cm.state.field(editorInfoField)?.file?.path, "premise: the cell's editor names the note").toBe(A);
		expect(cell.blocks(), "no block in the cell").toEqual([]);
		expect(own.blocks(), "the note still shows both").toEqual(at(BOTH));
	});

	it("one letter in a cell and out of it leaves every saved place as it was", async () => {
		note(TEXT, BOTH);
		const { owner } = await open();
		const cell = await clickCell(owner);
		expect(saved(), "premise: the places on disk").toEqual(BOTH);
		cell.type(CELL.length, "x");
		cell.close();
		await settle();
		expect(saved(), "the places on disk").toEqual(BOTH);
	});

	it("one letter in a cell that stays open leaves every saved place as it was", async () => {
		note(TEXT, BOTH);
		const { owner } = await open();
		const cell = await clickCell(owner);
		cell.type(CELL.length, "x");
		await settle();
		expect(saved(), "the places on disk").toEqual(BOTH);
	});

	it("a letter in a cell, then another note at once: back in the note its block is where it was", async () => {
		const over = [{ pageId: BLOCK_1, from: TEXT.indexOf("| one") - 1 }];
		note(TEXT, over);
		r.texts.set(B, "Another note.\n");
		const { owner, own } = await open();
		expect(own.blocks(), "premise: drawn between the two").toEqual(at(over));
		const cell = await clickCell(owner);
		cell.type(CELL.length, "x");
		own.type(TEXT.indexOf(CELL) + CELL.length, "x");
		const typed = own.cm.state.doc.toString();
		expect(typed, "premise: the letter is in the note").toBe(TEXT.replace(CELL, `${CELL}x`));
		cell.close();
		r.texts.set(A, typed);
		(owner as unknown as { file: unknown }).file = fileAt(B);
		own.set(r.texts.get(B)!);
		await settle();
		(owner as unknown as { file: unknown }).file = fileAt(A);
		own.set(r.texts.get(A)!);
		await settle();
		expect(own.blocks(), "between the first paragraph and the table").toEqual(at(over));
		expect(saved(), "the place on disk").toEqual(over);
	});

	it("a block whose place is lost shows at the note's end, not in the cell", async () => {
		note(TEXT, [], [BLOCK_1]);
		const { owner, own } = await open();
		expect(own.blocks(), "premise: at the note's end").toEqual(at([{ pageId: BLOCK_1, from: TEXT.length }]));
		const cell = await clickCell(owner);
		expect(cell.blocks(), "no block in the cell").toEqual([]);
	});

	it("a place that is read or changed while a cell is open brings no block into the cell", async () => {
		note(TEXT, BOTH);
		const owner = view();
		const own = editor(owner);
		(owner as unknown as { editor: unknown }).editor = { cm: own.cm };
		own.set(TEXT);
		const cell = editor(owner);
		cell.set(CELL);
		expect([own.blocks(), cell.blocks()], "premise: nothing is read yet").toEqual([[], []]);
		await pastEveryTimer();
		expect(own.blocks(), "premise: the places are read").toEqual(at(BOTH));
		expect(cell.blocks(), "no block in the cell once they are read").toEqual([]);
		const moved = [{ pageId: BLOCK_1, from: UNDER }, { pageId: BLOCK_2, from: UNDER }];
		p.blockPlaced.move(A, new Map([[BLOCK_1, UNDER]]));
		await settle();
		expect(saved(), "premise: a place changed").toEqual(moved);
		expect(cell.blocks(), "nor when one changes").toEqual([]);
		cell.type(CELL.length, "x");
		await settle();
		expect(saved(), "a letter in the cell after that leaves them as they are").toEqual(moved);
	});
});

describe("the note's own editor keeps drawing and saving its blocks", () => {
	it("in its first state, before anything is drawn again", async () => {
		note(TEXT, BOTH);
		await open();
		const owner = view();
		const own = editor(owner);
		(owner as unknown as { editor: unknown }).editor = { cm: own.cm };
		own.set(TEXT);
		expect(own.blocks()).toEqual(at(BOTH));
	});

	it.each<[string, boolean, boolean]>([
		["its view does not hold it yet", false, true],
		["its state does not say which editor it is in", true, false],
		["neither is known", false, false],
	])("when it cannot be told apart: %s", async (_name, held, names) => {
		note(TEXT, BOTH);
		const owner = view();
		const own = editor(owner);
		if (held) (owner as unknown as { editor: unknown }).editor = { cm: own.cm };
		own.set(TEXT, 0, names);
		await pastEveryTimer();
		expect(own.blocks(), "drawn").toEqual(at(BOTH));
		(owner as unknown as { editor: unknown }).editor = { cm: own.cm };
		own.type(OVER, "New line.\n");
		await settle();
		const down = BOTH.map((s) => ({ pageId: s.pageId, from: s.from === OVER ? OVER : s.from + 10 }));
		expect(own.blocks(), "drawn after an edit").toEqual(at(down));
		expect(saved(), "and saved").toEqual(down);
	});

	it("after another note in the same tab and back", async () => {
		note(TEXT, BOTH);
		r.texts.set(B, "Another note.\n");
		const { owner, own } = await open();
		(owner as unknown as { file: unknown }).file = fileAt(B);
		own.set(r.texts.get(B)!);
		await settle();
		expect(own.blocks(), "the other note has none").toEqual([]);
		(owner as unknown as { file: unknown }).file = fileAt(A);
		own.set(TEXT);
		expect(own.blocks(), "back in the note, in its first state").toEqual(at(BOTH));
		await settle();
		expect(own.blocks()).toEqual(at(BOTH));
		expect(saved()).toEqual(BOTH);
	});

	it.each<[string, object | undefined]>([
		["in a second pane", undefined],
		["in a window of its own", { isConnected: true, ownerDocument: { defaultView: {} } }],
	])("%s, with a cell open in the first", async (_name, dom) => {
		note(TEXT, BOTH);
		const first = await open();
		await clickCell(first.owner);
		const second = await open(0, dom);
		expect(second.owner, "premise: a view of its own").not.toBe(first.owner);
		expect(second.own.blocks()).toEqual(at(BOTH));
		expect(first.own.blocks()).toEqual(at(BOTH));
	});

	it("back from Reading view, where a tick changed the text", async () => {
		note(TEXT, BOTH);
		const { own } = await open();
		own.cm.dispatch({ changes: { from: OVER, to: OVER + 5, insert: "- [x] First" }, userEvent: "set" });
		await settle();
		const now = [{ pageId: BLOCK_1, from: OVER }, { pageId: BLOCK_2, from: UNDER + 6 }];
		expect(own.blocks()).toEqual(at(now));
		expect(saved()).toEqual(now);
	});

	it("a letter in a cell moves the block under the table in the note, and its new place is saved", async () => {
		note(TEXT, BOTH);
		const { owner, own } = await open();
		const cell = await clickCell(owner);
		cell.type(CELL.length, "x");
		own.type(TEXT.indexOf(CELL) + CELL.length, "x");
		await settle();
		const now = [{ pageId: BLOCK_1, from: OVER }, { pageId: BLOCK_2, from: UNDER + 1 }];
		expect(own.blocks()).toEqual(at(now));
		expect(saved()).toEqual(now);
	});

	it("Insert with the caret in a cell puts the block under the table, and its first stroke saves it there with the cell open", async () => {
		note(TEXT, []);
		const { owner, own } = await open(TEXT.indexOf(CELL));
		await clickCell(owner);
		const run = insertHandwritingBlock(p, owner);
		await pastEveryTimer();
		await run;
		await pastEveryTimer();
		const drafts = own.blocks();
		expect(drafts, "one new block").toHaveLength(1);
		const from = drafts[0]!.from;
		expect(from, "under the table").toBeGreaterThanOrEqual(TEXT.indexOf("gamma |") + "gamma |".length);
		expect(from, "over the last paragraph").toBeLessThanOrEqual(UNDER);
		expect(saved(), "premise: a new block has no place on disk").toEqual([]);
		const points = [{ x: 40, y: 20, pressure: 0.5, t: 0 }, { x: 90, y: 30, pressure: 0.5, t: 8 }];
		const stroke = { id: "first", color: "#000", width: 2, tool: "pen", points, bbox: computeBBox(points, 4), createdAt: 1 } as InkStroke;
		const page: PageData = Object.assign(markPlaced(emptyPage(drafts[0]!.id)), { surface: "block", blockBox: { width: 640, height: 72 } });
		changeBlockStrokes(drafts[0]!.id, (list) => [...list, stroke], page, 24, undefined, A);
		await pastEveryTimer();
		for (const b of own.blocks()) await p.store.flushPage(b.id);
		await settle();
		const now = own.blocks();
		expect(now, "drawn once, where it was put").toEqual([{ from, to: from, id: now[0]!.id }]);
		expect(saved(), "its place is the note's").toEqual([{ pageId: now[0]!.id, from }]);
		expect(parsePage(r.fake.files.get(`.handwriting/${now[0]!.id}.json`)!, now[0]!.id).data.strokes.map((s) => s.id)).toEqual(["first"]);
	});
});

describe("an embed line inside a cell draws as it did", () => {
	const row = `${CELL}<br>${EMBED}`;
	const inCell = `${CELL}\n${EMBED}`;
	const embedAt = inCell.indexOf(EMBED);
	const onLines = (e: Editor) => e.blocks().filter((b) => b.to > b.from);

	it("a block that only the line shows: drawn on it", async () => {
		note(TEXT.replace(CELL, row), []);
		const { owner } = await open();
		const cell = await clickCell(owner, inCell);
		expect(cell.blocks()).toEqual([{ from: embedAt, to: embedAt + EMBED.length, id: BLOCK_1 }]);
	});

	it("a block with a place in the note: its line keeps Obsidian's picture", async () => {
		note(TEXT.replace(CELL, row), [{ pageId: BLOCK_1, from: OVER }]);
		const { owner, own } = await open();
		expect(own.blocks(), "premise: drawn at its place").toEqual(at([{ pageId: BLOCK_1, from: OVER }]));
		const cell = await clickCell(owner, inCell);
		expect(onLines(cell)).toEqual([]);
	});

	it("a block whose place is lost: drawn on the first of its lines alone", async () => {
		note(TEXT.replace(CELL, `${row}<br>${EMBED}`), [], [BLOCK_1]);
		const { owner } = await open();
		const cell = await clickCell(owner, `${inCell}\n${EMBED}`);
		expect(cell.blocks()).toEqual([{ from: embedAt, to: embedAt + EMBED.length, id: BLOCK_1 }]);
	});
});
