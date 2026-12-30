import { history } from "@codemirror/commands";
import { EditorState, StateEffect, type TransactionSpec } from "@codemirror/state";
import { EditorView, type ViewUpdate } from "@codemirror/view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { inlineInk } from "../inline/InkOverlayRegistry";
import { emptyPage, serializePage, type PageData } from "../model/PageData";
import { BlockInkWidget, blockEmbedExtension, PLACE_SAVE_REST_MS } from "./BlockEmbedExtension";
import { changeBlockStrokes, liveBlockPage, setBlockSaves } from "./BlockInkSession";
import { insertHandwritingBlock } from "./BlockInsert";
import { BLOCK_INSERT_SEEN_KEY } from "./BlockInsertAsk";
import { isDraftBlock, newBlockPage } from "./BlockMake";
import { BLOCK_PLACES_KEY, markPlaced } from "./BlockPlaceSave";
import { BlockSvgWriter } from "./BlockSvgWriter";
import { blockEmbedHost, blockSvgHost, writeBlockPicturesOnSaves, type AskedBlockSaves } from "./BlockSvgWiring";
import { noteLanguage } from "./blockEmbedDrawRig.test.util";
import { A, SHARED, pastEveryTimer, rig, setUpRig, tearDownRig, type Rig } from "./blockDuplicateMoveRig.test.util";

const shown = vi.hoisted(() => ({ view: { file: null as { path: string } | null } }));

vi.mock("obsidian", async (original) => {
	const { StateField } = await import("@codemirror/state");
	return {
		...(await original<object>()),
		editorInfoField: StateField.define({ create: () => shown.view, update: (v) => v }),
		editorLivePreviewField: StateField.define({ create: () => true, update: (v) => v }),
	};
});
const { editorInfoField, editorLivePreviewField, MarkdownView, TFile } = await import("obsidian");

const OTHER = "Other.md";
const RENAMED = "Renamed.md";
const NO_ID = "First paragraph.\n\nSecond paragraph.\n\nThird.\n";
const PLAIN = `---\nhandwriting-page-id: ${SHARED}\n---\n${NO_ID}`;
const TYPED = "A line typed above.\n\n";

type Reader = { update(u: ViewUpdate): void; destroy(): void };

const unload: (() => void)[] = [];
const open = new Set<{ view: { file: { path: string } | null }; take(text: string): void }>();
let r: Rig;
let p: Rig["plugin"];
let extension: ReturnType<typeof blockEmbedExtension>;

beforeEach(() => {
	setUpRig();
	vi.stubGlobal("getComputedStyle", () => ({ paddingLeft: "0px", paddingRight: "0px", lineHeight: "24px", fontSize: "16px", getPropertyValue: () => "" }));
	r = rig([A]);
	start();
	vi.spyOn(console, "error").mockImplementation(() => undefined);
});

function start(): void {
	p = r.plugin;
	const notes = new Set<InstanceType<typeof TFile>>();
	const noteAt = (path: string) => {
		if (!r.texts.has(path)) return null;
		const file = [...notes].find((f) => f.path === path) ?? Object.assign(new TFile(), { path, name: path, basename: path.slice(0, -3), extension: "md", parent: null, vault: p.app.vault });
		notes.add(file);
		return file;
	};
	const svgAt = (path: string) => (path.endsWith(".svg") && r.fake.files.has(path) ? Object.assign(new TFile(), { path, name: path, basename: path.slice(0, -4), extension: "svg" }) : null);
	const fileAt = (path: string) => noteAt(path) ?? svgAt(path);
	const folderAt = (path: string) => {
		if (path !== "/") return null;
		const names = [...r.fake.files.keys(), ...r.texts.keys()].filter((k) => !k.includes("/"));
		return { path, children: names.map((k) => fileAt(k)!).filter(Boolean) };
	};
	p.app.vault.getFileByPath = fileAt;
	p.app.vault.getAbstractFileByPath = (path: string) => fileAt(path) ?? folderAt(path);
	p.app.vault.getResourcePath = (f: { path: string }) => `app://vault/${f.path}`;
	const process = p.app.vault.process;
	p.app.vault.process = async (file: { path: string }, change: (text: string) => string) => {
		const text = await process(file, change);
		for (const editor of open) if (editor.view.file?.path === file.path) editor.take(text);
		return text;
	};
	p.register = (run: () => void) => void unload.push(run);
	p.app.vault.on = () => ({});
	p.app.vault.offref = () => {};
	p.app.workspace.getLeavesOfType = () => [];
	p.app.metadataCache.resolvedLinks = {};
	p.app.metadataCache.getFirstLinkpathDest = (path: string) => svgAt(path);
	p.app.metadataCache.fileToLinktext = (f: { path: string }) => f.path;
	p.app.vault.create = async (path: string, text: string) => r.fake.externalWrite(path, text);
	p.app.vault.adapter.list = async (folder: string) => ({
		files: [...r.fake.files.keys()].filter((k) => k.startsWith(folder + "/") && !k.slice(folder.length + 1).includes("/")),
		folders: [],
	});
	p.app.fileManager = {
		renameFile: async (f: { path: string }, to: string) => {
			r.fake.files.set(to, r.fake.files.get(f.path)!);
			r.fake.files.delete(f.path);
		},
		trashFile: async (f: { path: string }) => void r.fake.files.delete(f.path),
	};
	p.app.loadLocalStorage = (k: string) => (k === BLOCK_INSERT_SEEN_KEY ? true : null);
	p.app.saveLocalStorage = () => {};
	const host = blockEmbedHost(p);
	const asked: AskedBlockSaves = new Map();
	const writer = new BlockSvgWriter(blockSvgHost(p, asked));
	unload.push(() => writer.dispose());
	writeBlockPicturesOnSaves(p.store, writer, asked);
	p.blockPictures = writer;
	setBlockSaves(writer.savesFor);
	extension = blockEmbedExtension(host);
}

function stop(): void {
	for (const run of unload.splice(0).reverse()) run();
	open.clear();
	for (const path of [A, OTHER, RENAMED]) inlineInk.handleDelete(path);
}

afterEach(() => {
	stop();
	setBlockSaves(null);
	tearDownRig();
});

function note(text: string, path = A): void {
	r.texts.set(path, text);
	p.buildPageIdIndex();
}

async function pane(path = A) {
	const info = { file: p.app.vault.getFileByPath(path) as { path: string } | null };
	shown.view = info;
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
	const editor = {
		view: info,
		take: (text: string) => {
			if (text !== view.state.doc.toString()) view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
		},
	};
	open.add(editor);
	let gone = false;
	const close = (): void => {
		if (gone) return;
		gone = true;
		open.delete(editor);
		reader.destroy();
	};
	const unregister = (): void => {
		if (gone) return;
		view.state = view.state.update({ effects: StateEffect.reconfigure.of([history(), editorInfoField, editorLivePreviewField, noteLanguage()]) }).state;
		close();
	};
	unload.push(unregister);
	await pastEveryTimer();
	const drawn = (): { from: number; id: string; page: PageData; under: string }[] => {
		const out: { from: number; id: string; page: PageData; under: string }[] = [];
		for (const source of view.state.facet(EditorView.decorations)) {
			const set = typeof source === "function" ? source(cm) : source;
			set.between(0, view.state.doc.length, (from, _to, d) => {
				const w = (d as { widget?: unknown }).widget;
				if (w instanceof BlockInkWidget) out.push({ from, id: w.pageId, page: (w as unknown as { page: PageData }).page, under: view.state.doc.sliceString(0, from).trimEnd().split("\n").pop()! });
			});
		}
		return out;
	};
	const insertAt = async (word: string): Promise<{ id: string; page: PageData }> => {
		view.dispatch({ selection: { anchor: view.state.doc.toString().indexOf(word) } });
		class NoteView extends MarkdownView {
			constructor() {
				super(undefined as never);
				(this as unknown as { editor: unknown }).editor = { cm: view };
				(this as unknown as { file: unknown }).file = info.file;
			}
			getMode(): "source" {
				return "source";
			}
		}
		const run = insertHandwritingBlock(p, new NoteView());
		await pastEveryTimer();
		await run;
		await pastEveryTimer();
		const [made] = drawn();
		if (!made) throw new Error("no block is drawn after the insert");
		expect(isDraftBlock(made.id), "precondition: the block is new, not saved yet").toBe(true);
		expect(made.under, "precondition: it stands under the paragraph it was inserted at").toContain(word);
		return made;
	};
	const at = (text: string): number => {
		const from = view.state.doc.toString().indexOf(text);
		if (from < 0) throw new Error(`the note does not hold ${JSON.stringify(text)}`);
		return from;
	};
	const edit = (from: number, to: number, insert: string, userEvent: string): void => {
		view.dispatch({ changes: { from, to, insert }, userEvent });
		r.texts.set(info.file!.path, view.state.doc.toString());
	};
	const type = (above = "First paragraph."): void => edit(at(above), at(above), TYPED, "input.type");
	const cut = (text: string): void => edit(at(text), at(text) + text.length, "", "delete.cut");
	const paste = (text: string, behind: string): void => edit(at(behind) + behind.length, at(behind) + behind.length, text, "input.paste");
	return { info, drawn, insertAt, type, cut, paste, close };
}

type Pane = Awaited<ReturnType<typeof pane>>;

function penStroke(id: string): InkStroke {
	const points = [{ x: 40, y: 20, pressure: 0.5, t: 0 }, { x: 90, y: 30, pressure: 0.5, t: 8 }];
	return { id, color: "#000", width: 2, tool: "pen", points, bbox: computeBBox(points, 4), createdAt: 1 } as InkStroke;
}

function draw(block: { id: string; page: PageData }): void {
	const kept = changeBlockStrokes(block.id, (list) => [...list, penStroke("stroke-one")], liveBlockPage(block.id) ?? block.page, 24, undefined, A);
	expect(kept, "precondition: the block takes the stroke").not.toBeNull();
	expect(isDraftBlock(block.id), "precondition: its first save has not landed").toBe(true);
}

async function promisesOnly(): Promise<void> {
	for (let i = 0; i < 3000; i++) await Promise.resolve();
}

const onTheClock = (ms: number): Promise<void> => new Promise((go) => window.setTimeout(go, ms));

function noteWriteTakes(ms: number): void {
	const real = p.app.vault.process;
	p.app.vault.process = async (...a: unknown[]) => {
		await onTheClock(ms);
		return real(...a);
	};
}

interface Left {
	files: Map<string, string>;
	path: string;
	text: string;
}
const vaultNow = (path = A): Left => ({ files: new Map(r.fake.files), path, text: r.texts.get(path)! });

async function nextStart(left: Left): Promise<Pane> {
	stop();
	r = rig([left.path]);
	r.fake.files.clear();
	for (const [path, text] of left.files) r.fake.externalWrite(path, text);
	r.texts.clear();
	r.texts.set(left.path, left.text);
	start();
	p.buildPageIdIndex();
	return pane(left.path);
}

async function otherNoteOpened(e: Pane): Promise<Left> {
	e.info.file = p.app.vault.getFileByPath(OTHER);
	e.close();
	await pastEveryTimer();
	return vaultNow();
}
async function otherNoteOpenedSlowly(e: Pane): Promise<Left> {
	e.info.file = p.app.vault.getFileByPath(OTHER);
	await vi.advanceTimersByTimeAsync(PLACE_SAVE_REST_MS);
	e.close();
	await pastEveryTimer();
	return vaultNow();
}
async function tabClosed(e: Pane): Promise<Left> {
	e.info.file = null;
	e.close();
	await pastEveryTimer();
	return vaultNow();
}
async function turnedOff(): Promise<Left> {
	for (const run of unload.splice(0).reverse()) run();
	void p.finishPersistence();
	await pastEveryTimer();
	return vaultNow();
}
async function hidden(): Promise<Left> {
	p.flushOnHide();
	await promisesOnly();
	return vaultNow();
}
async function quit(): Promise<Left> {
	const tasks: (() => Promise<unknown>)[] = [];
	p.flushOnQuit({ add: (task: () => Promise<unknown>) => void tasks.push(task) });
	const gone: { left: Left | null } = { left: null };
	void Promise.all(tasks.map((run) => run())).then(() => (gone.left = vaultNow()));
	for (let i = 0; i < 200 && gone.left === null; i++) await vi.advanceTimersByTimeAsync(50);
	if (gone.left === null) throw new Error("the quit's tasks never settled");
	return gone.left;
}

const LEAVES = [
	["another note is opened in the tab", otherNoteOpened],
	["another note is opened in the tab and is slow to load", otherNoteOpenedSlowly],
	["the tab is closed", tabClosed],
	["the plugin is turned off", turnedOff],
] as const;
const APP_ENDS = [
	["a hide, and the system ends the app", hidden],
	["the desktop app is closed", quit],
] as const;

async function expectUnder(left: Left, word: string): Promise<void> {
	const e = await nextStart(left);
	expect(e.drawn().map((b) => b.under), "the next start draws the block under the paragraph it stood under").toEqual([expect.stringContaining(word)]);
}

async function movedJustNow(other = "Another note.\n"): Promise<Pane> {
	r.texts.set(OTHER, other);
	note(PLAIN);
	const e = await pane();
	const block = await e.insertAt("Second");
	draw(block);
	await pastEveryTimer();
	expect(isDraftBlock(block.id), "precondition: the block is saved").toBe(false);
	e.type();
	expect(e.drawn().map((b) => b.under), "precondition: the block moved with the text").toEqual(["Second paragraph."]);
	await vi.advanceTimersByTimeAsync(PLACE_SAVE_REST_MS / 2);
	return e;
}

function renamed(e: Pane): void {
	r.texts.set(RENAMED, r.texts.get(A)!);
	r.texts.delete(A);
	Object.assign(e.info.file!, { path: RENAMED, name: RENAMED, basename: RENAMED.slice(0, -3) });
	inlineInk.handleRename(A, RENAMED);
	p.pageIds.handleRename(A, RENAMED);
}

describe("a line typed above a block, and the note left within a second: the block still stands under its paragraph", () => {
	it.fails.each([...LEAVES, ...APP_ENDS])("%s", async (_how, leave) => {
		const e = await movedJustNow();
		await expectUnder(await leave(e), "Second");
	});

	it.fails("the note is renamed within that second, then its tab is closed", async () => {
		const e = await movedJustNow();
		renamed(e);
		e.info.file = null;
		e.close();
		await pastEveryTimer();
		await expectUnder(vaultNow(RENAMED), "Second");
	});
});

describe("controls: a line typed above a block", () => {
	it("the text rests for a second: the block stands under its paragraph at the next start", async () => {
		await movedJustNow();
		await vi.advanceTimersByTimeAsync(PLACE_SAVE_REST_MS);
		await pastEveryTimer();
		await expectUnder(vaultNow(), "Second");
	});

	it("the tab goes while its view still names the note, as when the typing was not saved yet", async () => {
		const e = await movedJustNow();
		e.close();
		await pastEveryTimer();
		await expectUnder(vaultNow(), "Second");
	});

	it.each([
		["stays open for the rest of it", (): void => undefined],
		["its tab goes while its view still names the note", (e: Pane): void => e.close()],
	] as const)("the note is renamed within that second and %s: it is the same note, and the place is saved under its new name", async (_how, then) => {
		const e = await movedJustNow();
		renamed(e);
		then(e);
		await pastEveryTimer();
		await expectUnder(vaultNow(RENAMED), "Second");
	});

	it("a hide with nothing waiting writes no place, and one after a rest changes none", async () => {
		await movedJustNow();
		await pastEveryTimer();
		const before = r.fake.files.get(`.handwriting/${SHARED}.json`);
		await hidden();
		expect(r.fake.files.get(`.handwriting/${SHARED}.json`)).toBe(before);
	});

	it.each(LEAVES.slice(0, 2))("%s: the ink file of that note is not written", async (_how, leave) => {
		otherNoteWithBlock();
		const e = await movedJustNow(OTHER_TEXT);
		const before = r.fake.files.get(`.handwriting/${OTHER_ID}.json`);
		await leave(e);
		expect(r.fake.files.get(`.handwriting/${OTHER_ID}.json`)).toBe(before);
	});

	it("the note is deleted within that second: no file of it is written after", async () => {
		const e = await movedJustNow();
		r.texts.delete(A);
		inlineInk.handleDelete(A);
		for (const path of [...r.fake.files.keys()]) if (path.includes(SHARED)) r.fake.files.delete(path);
		const before = [...r.fake.files.keys()].sort();
		e.info.file = null;
		e.close();
		await pastEveryTimer();
		expect([...r.fake.files.keys()].sort()).toEqual(before);
	});
});

const OTHER_ID = "other-id";
const OTHER_TEXT = `---\nhandwriting-page-id: ${OTHER_ID}\n---\nAnother note.\n\nIts last line.\n`;
function otherNoteWithBlock(from = OTHER_TEXT.indexOf("Its last")): void {
	const id = `${OTHER_ID}.block5`;
	const page = emptyPage(OTHER_ID);
	page.surface = "inline";
	page.unknownTop[BLOCK_PLACES_KEY] = [{ pageId: id, from }];
	r.fake.externalWrite(`.handwriting/${OTHER_ID}.json`, serializePage(page));
	r.fake.externalWrite(`.handwriting/${id}.json`, serializePage(markPlaced({ ...newBlockPage(id, { width: 640, rowPx: 24 }), strokes: [penStroke("other-stroke")] })));
}

const otherInk = (): string | undefined => r.fake.files.get(`.handwriting/${OTHER_ID}.json`);

describe("a line typed above a block, and another note opened within a second: the blocks of that note stay where they are", () => {
	it.each([
		["its text comes before the second is up", 5],
		["its text comes after the second is up", PLACE_SAVE_REST_MS],
	] as const)("the plugin reads that note's ink while its text is on the way, and %s", async (_when, gap) => {
		otherNoteWithBlock();
		const e = await movedJustNow(OTHER_TEXT);
		e.info.file = p.app.vault.getFileByPath(OTHER);
		await inlineInk.ensureLoaded(OTHER);
		await vi.advanceTimersByTimeAsync(gap);
		e.close();
		await pastEveryTimer();
		const next = await nextStart(vaultNow(OTHER));
		expect(next.drawn().map((b) => b.under), "that note draws its block under the paragraph it stood under").toEqual(["Another note."]);
	});

	it("that note is open in a second pane too, and a line typed there is saved while its text is on the way to the first", async () => {
		otherNoteWithBlock();
		note(OTHER_TEXT, OTHER);
		const second = await pane(OTHER);
		const e = await movedJustNow(OTHER_TEXT);
		second.type("Another note.");
		expect(second.drawn().map((b) => b.under), "precondition: the second pane has the block under its paragraph").toEqual(["Another note."]);
		const typedAt = Date.now();
		await vi.advanceTimersByTimeAsync(PLACE_SAVE_REST_MS - 200);
		e.type();
		await vi.advanceTimersByTimeAsync(100);
		const before = otherInk();
		e.info.file = p.app.vault.getFileByPath(OTHER);
		await vi.advanceTimersByTimeAsync(typedAt + PLACE_SAVE_REST_MS + 100 - Date.now());
		e.close();
		await pastEveryTimer();
		expect(otherInk(), "precondition: the second pane saved the place its own text gives").not.toBe(before);
		expect(second.drawn().map((b) => b.under), "the second pane still has it there").toEqual(["Another note."]);
		const next = await nextStart(vaultNow(OTHER));
		expect(next.drawn().map((b) => b.under), "that note draws its block under the paragraph it stood under").toEqual(["Another note."]);
	});

	it("a new block of the left note is saved while that note's text is on the way: the ink file of that note is not written", async () => {
		otherNoteWithBlock();
		r.texts.set(OTHER, OTHER_TEXT);
		note(PLAIN);
		const e = await pane();
		const block = await e.insertAt("Second");
		draw(block);
		const before = otherInk();
		await otherNoteOpenedSlowly(e);
		expect(isDraftBlock(block.id), "precondition: the block is saved").toBe(false);
		expect(otherInk()).toBe(before);
	});
});

describe("a block that was saved at the wrong line: the user can put it right with the text beside it", () => {
	const BODY = "Another note.\n\nThe middle.\n\nIts last line.\n";
	const HEAD = `---\nhandwriting-page-id: ${OTHER_ID}\n---`;
	const TEXT = `${HEAD}\n${BODY}`;
	const MOVED = "The middle.\n\nIts last line.\n";

	async function standing(above: string | null, under: string): Promise<Pane> {
		otherNoteWithBlock(above === null ? TEXT.length : TEXT.indexOf(above));
		note(TEXT, OTHER);
		const e = await pane(OTHER);
		expect(e.drawn().map((b) => b.under), "precondition: where the block stands").toEqual([under]);
		return e;
	}
	async function expectStands(e: Pane, under: string): Promise<void> {
		expect(e.drawn().map((b) => b.under), "on the screen").toEqual([under]);
		await pastEveryTimer();
		const left = vaultNow(OTHER);
		expect(left.text.split("\n").filter(Boolean), "the note reads as before").toEqual(TEXT.split("\n").filter(Boolean));
		const next = await nextStart(left);
		expect(next.drawn().map((b) => b.under), "after a restart").toEqual([under]);
	}

	it("it stands too high: the text under it is cut and pasted on the blank line above it", async () => {
		const e = await standing("The middle.", "Another note.");
		e.cut(MOVED);
		e.paste(MOVED, "Another note.\n");
		await expectStands(e, "Its last line.");
	});

	it("it stands too low: the text above it is cut and pasted on the line under it", async () => {
		const e = await standing(null, "Its last line.");
		e.cut(MOVED);
		e.paste(MOVED, "Another note.\n\n");
		await expectStands(e, "Another note.");
	});

	it("text pasted on the line the block stands on goes under it, so a block that stands too high stays too high", async () => {
		const e = await standing("The middle.", "Another note.");
		e.cut(MOVED);
		e.paste(MOVED, "Another note.\n\n");
		await expectStands(e, "Another note.");
	});

	it("it stands above the note's first line: the text is pasted behind the closing line of the properties", async () => {
		const e = await standing("Another note.", "---");
		e.cut("Another note.\n\n");
		e.paste("\nAnother note.\n", HEAD);
		await expectStands(e, "Another note.");
	});
});

describe("a new block with its first stroke, and the note left before its first save has landed: it stands where it was inserted", () => {
	describe.each([
		["a note with no page id", NO_ID],
		["a note that holds a page id", PLAIN],
	] as const)("%s", (_what, text) => {
		it.fails.each(LEAVES)("%s", async (_how, leave) => {
			r.texts.set(OTHER, "Another note.\n");
			note(text);
			const e = await pane();
			draw(await e.insertAt("Second"));
			await expectUnder(await leave(e), "Second");
		});

		it.each(APP_ENDS)("control, the editor stays open: %s", async (_how, end) => {
			note(text);
			const e = await pane();
			draw(await e.insertAt("Second"));
			await expectUnder(await end(), "Second");
		});

		it("control, the first save lands before the tab is closed", async () => {
			note(text);
			const e = await pane();
			draw(await e.insertAt("Second"));
			await pastEveryTimer();
			await expectUnder(await tabClosed(e), "Second");
		});
	});

	it.fails("the note is opened again before the save lands: the block is there at once, where it was inserted", async () => {
		r.texts.set(OTHER, "Another note.\n");
		note(PLAIN);
		const e = await pane();
		const block = await e.insertAt("Second");
		p.app.vault.adapter.list = () => new Promise(() => undefined);
		draw(block);
		e.info.file = p.app.vault.getFileByPath(OTHER);
		e.close();
		const back = await pane();
		expect(back.drawn().map((b) => b.under), "the note draws the block").toEqual(["Second paragraph."]);
	});

	it.fails("the note's write is slow, and the note is opened again and typed in before it lands: the block stands under its paragraph", async () => {
		r.texts.set(OTHER, "Another note.\n");
		note(NO_ID);
		const e = await pane();
		const block = await e.insertAt("Second");
		noteWriteTakes(60_000);
		draw(block);
		e.info.file = p.app.vault.getFileByPath(OTHER);
		e.close();
		const back = await pane();
		back.type();
		await vi.advanceTimersByTimeAsync(60_000);
		await pastEveryTimer();
		await expectUnder(vaultNow(), "Second");
	});
});
