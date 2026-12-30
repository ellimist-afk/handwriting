import { history, isolateHistory, redo, undo } from "@codemirror/commands";
import { EditorState, StateEffect, type StateCommand, type TransactionSpec } from "@codemirror/state";
import { EditorView, ViewPlugin, ViewUpdate } from "@codemirror/view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { COPY_PAGE_ATTR, COPY_STAMP_ATTR } from "../ink/SvgExport";
import { inkApplied, inkEffect, inkHistorySupport } from "../inline/InkHistory";
import { inlineInk } from "../inline/InkOverlayRegistry";
import { emptyPage, parsePage, serializePage, type PageData } from "../model/PageData";
import { BlockInkWidget, blockEmbedExtension, PLACE_SAVE_REST_MS, placeDraft } from "./BlockEmbedExtension";
import { applyBlockInkOp, blockStep, changeBlockStrokes, liveBlockPage, setBlockSaves } from "./BlockInkSession";
import { insertHandwritingBlock } from "./BlockInsert";
import { BLOCK_INSERT_SEEN_KEY } from "./BlockInsertAsk";
import { isDraftBlock, newBlockPage } from "./BlockMake";
import { BLOCK_PLACES_KEY, markPlaced } from "./BlockPlaceSave";
import { BlockSvgWriter } from "./BlockSvgWriter";
import { blockEmbedHost, blockSvgHost, writeBlockPicturesOnSaves, type AskedBlockSaves } from "./BlockSvgWiring";
import { noteLanguage } from "./blockEmbedDrawRig.test.util";
import { A, BLOCK_1, BLOCK_2, SHARED, pastEveryTimer, rig, setUpRig, tearDownRig, type Rig } from "./blockDuplicateMoveRig.test.util";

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

const LINE_1 = "![[Original.block1.svg]]";
const LINE_2 = "![[Original.block2.svg]]";
const TEXT = `---\nhandwriting-page-id: ${SHARED}\n---\nFirst paragraph.\n\n${LINE_1}\n\nSecond paragraph.\n\nThird paragraph.\n\nFourth paragraph.\n\n${LINE_2}\n\nLast line.\n`;
const PLACED = `${SHARED}.block5`;
const OTHER = "Other.md";
const OTHER_ID = "other-id";
const OTHER_TEXT = `---\nhandwriting-page-id: ${OTHER_ID}\n---\nFirst paragraph.\n\nSecond paragraph.\n\nThird paragraph.\n\nLast line.\n`;
const OTHER_PLACED = `${OTHER_ID}.block5`;
const TYPED = "A line typed above.\n\n";

const unload: (() => void)[] = [];
const open = new Set<{ take(path: string, text: string): void }>();
let listening = 0;
let r: Rig;
let p: Rig["plugin"];
let extension: ReturnType<typeof blockEmbedExtension>;

beforeEach(() => {
	setUpRig();
	vi.stubGlobal("getComputedStyle", () => ({ paddingLeft: "0px", paddingRight: "0px", lineHeight: "24px", fontSize: "16px", getPropertyValue: () => "" }));
	vi.spyOn(console, "error").mockImplementation(() => undefined);
	r = rig([A]);
	noteWithBlock(A, SHARED, TEXT, PLACED);
	noteWithBlock(OTHER, OTHER_ID, OTHER_TEXT, OTHER_PLACED);
	start();
});

function noteWithBlock(path: string, noteId: string, text: string, blockId: string): void {
	r.texts.set(path, text);
	const note = emptyPage(noteId);
	note.surface = "inline";
	note.unknownTop[BLOCK_PLACES_KEY] = [{ pageId: blockId, from: text.indexOf("Third") }];
	r.fake.externalWrite(`.handwriting/${noteId}.json`, serializePage(note));
	r.fake.externalWrite(`.handwriting/${blockId}.json`, serializePage(markPlaced({ ...newBlockPage(blockId, { width: 640, rowPx: 24 }), strokes: [penStroke("placed-stroke")] })));
}

function start(): void {
	p = r.plugin;
	const files = new Map<string, InstanceType<typeof TFile>>();
	const fileAt = (path: string) => {
		const ext = path.slice(path.lastIndexOf(".") + 1);
		if (ext === "svg" ? !r.fake.files.has(path) : !r.texts.has(path)) return null;
		const file = files.get(path) ?? Object.assign(new TFile(), { path, name: path, basename: path.slice(0, -ext.length - 1), extension: ext, parent: null, vault: p.app.vault });
		files.set(path, file);
		return file;
	};
	p.app.vault.getFileByPath = fileAt;
	p.app.vault.getAbstractFileByPath = (path: string) => {
		if (path !== "/") return fileAt(path);
		const names = [...r.fake.files.keys(), ...r.texts.keys()].filter((k) => !k.includes("/"));
		return { path, children: names.map(fileAt).filter(Boolean) };
	};
	p.app.vault.getResourcePath = (f: { path: string }) => `app://vault/${f.path}`;
	const process = p.app.vault.process;
	p.app.vault.process = async (file: { path: string }, change: (text: string) => string) => {
		const text = await process(file, change);
		for (const editor of open) editor.take(file.path, text);
		return text;
	};
	const heard = new Set<{ name: string; run: (file: unknown) => void }>();
	p.app.vault.on = (name: string, run: (file: unknown) => void) => {
		const ref = { name, run };
		heard.add(ref);
		return ref;
	};
	p.app.vault.offref = (ref: { name: string; run: (file: unknown) => void }) => void heard.delete(ref);
	const disk = r.fake.files;
	disk.set = (path: string, bytes: string) => {
		const name = disk.has(path) ? "modify" : "create";
		Map.prototype.set.call(disk, path, bytes);
		if (path.endsWith(".svg")) queueMicrotask(() => [...heard].forEach((ref) => ref.name === name && ref.run(fileAt(path))));
		return disk;
	};
	p.register = (run: () => void) => void unload.push(run);
	p.app.workspace.getLeavesOfType = () => [];
	p.app.metadataCache.resolvedLinks = {};
	p.app.metadataCache.getFirstLinkpathDest = (path: string) => (path.endsWith(".svg") ? fileAt(path) : null);
	p.app.metadataCache.fileToLinktext = (f: { path: string }) => f.path;
	p.app.vault.create = async (path: string, text: string) => r.fake.externalWrite(path, text);
	p.app.vault.adapter.list = async (folder: string) => ({
		files: [...disk.keys()].filter((k) => k.startsWith(folder + "/") && !k.slice(folder.length + 1).includes("/")),
		folders: [],
	});
	p.app.fileManager = { trashFile: async (f: { path: string }) => void disk.delete(f.path) };
	p.app.loadLocalStorage = (k: string) => (k === BLOCK_INSERT_SEEN_KEY ? true : null);
	p.app.saveLocalStorage = () => {};
	const host = blockEmbedHost(p);
	const asked: AskedBlockSaves = new Map();
	const writer = new BlockSvgWriter(blockSvgHost(p, asked));
	unload.push(() => writer.dispose());
	writeBlockPicturesOnSaves(p.store, writer, asked);
	p.blockPictures = writer;
	setBlockSaves(writer.savesFor);
	const places = host.places!;
	const watch = places.watch;
	listening = 0;
	places.watch = (run) => {
		const end = watch(run);
		listening++;
		return () => {
			listening--;
			end();
		};
	};
	extension = blockEmbedExtension(host);
	p.buildPageIdIndex();
}

function stop(): void {
	for (const run of unload.splice(0).reverse()) run();
	open.clear();
	for (const path of [A, OTHER]) inlineInk.handleDelete(path);
}

afterEach(() => {
	stop();
	setBlockSaves(null);
	tearDownRig();
});

function penStroke(id: string): InkStroke {
	const points = [{ x: 40, y: 20, pressure: 0.5, t: 0 }, { x: 90, y: 30, pressure: 0.5, t: 8 }];
	return { id, color: "#000", width: 2, tool: "pen", points, bbox: computeBBox(points, 4), createdAt: 1 } as InkStroke;
}

interface Inside {
	updateState: number;
	updatePlugins(update: ViewUpdate): void;
}

function realView(doc: string, seen: { to: number }): EditorView {
	const quiet = () => undefined;
	const view = Object.create(EditorView.prototype) as EditorView;
	const quietState = (state: EditorState) => {
		const own = {
			state,
			scrollTarget: null,
			get viewport() {
				return { from: 0, to: Math.min(seen.to, own.state.doc.length) };
			},
			update: (u: ViewUpdate) => void (own.state = u.state),
		};
		return own;
	};
	let viewState = quietState(EditorState.create({ doc }));
	const docView = { update: () => false, updateSelection: quiet, destroy: quiet };
	Object.defineProperty(view, "viewState", { get: () => viewState, set: (made: typeof viewState) => void (viewState = made) });
	Object.defineProperty(view, "docView", { get: () => docView, set: () => void (viewState = quietState(viewState.state)) });
	const own: Record<string, unknown> = {
		plugins: [], pluginMap: new Map(), bidiCache: [], destroyed: false, updateState: 0, measureScheduled: -1,
		_root: { activeElement: null },
		dom: { isConnected: true, remove: quiet },
		contentDOM: { clientWidth: 640 },
		scrollDOM: { scrollTop: 0, scrollLeft: 0 },
		scrollSnapshot: () => EditorView.scrollIntoView(0),
		observer: { delayedAndroidKey: null, clear: quiet, ignore: quiet, updateGaps: quiet, destroy: quiet },
		inputState: { notifiedFocused: false, composing: -1, update: quiet, ensureHandlers: quiet, destroy: quiet },
		hasFocus: false, defaultLineHeight: 24,
		requestMeasure: quiet, mountStyles: quiet, updateAttrs: () => false, showAnnouncements: quiet,
		dispatchTransactions: (trs: Parameters<EditorView["update"]>[0]) => view.update(trs),
		dispatch: EditorView.prototype.dispatch.bind(view),
	};
	for (const [key, value] of Object.entries(own)) Object.defineProperty(view, key, { value, writable: true });
	return view;
}

async function pane(to = Infinity, path = A) {
	const info = { file: p.app.vault.getFileByPath(path) as { path: string } };
	shown.view = info;
	const seen = { to };
	const view = realView(r.texts.get(path)!, seen);
	const thrown: string[] = [];
	const take = (of: string, text: string): void => {
		if (of === info.file.path && text !== view.state.doc.toString()) view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
	};
	const frame = ViewPlugin.define(() => ({
		update(u: ViewUpdate) {
			for (const tr of u.transactions) for (const e of tr.effects) if (e.is(inkEffect) && !tr.annotation(inkApplied)) applyBlockInkOp(e.value);
			if (!u.docChanged) return;
			const text = u.state.doc.toString();
			r.texts.set(info.file.path, text);
			for (const editor of open) if (editor !== mine) editor.take(info.file.path, text);
		},
	}));
	const mine = { take };
	open.add(mine);
	const extensions = [
		EditorView.exceptionSink.of((err) => void thrown.push(String(err))),
		history(), inkHistorySupport(), editorInfoField, editorLivePreviewField, noteLanguage(), frame, extension,
	];
	view.dispatch({ effects: StateEffect.appendConfig.of(extensions) });
	const close = (): void => {
		if (open.delete(mine)) view.destroy();
	};
	unload.push(close);
	await pastEveryTimer();

	const drawn = (): { id: string; page: PageData; under: string }[] => {
		const out: { id: string; page: PageData; under: string }[] = [];
		for (const source of view.state.facet(EditorView.decorations)) {
			const set = typeof source === "function" ? source(view) : source;
			set.between(0, view.state.doc.length, (from, _to, d) => {
				const w = (d as { widget?: unknown }).widget;
				if (w instanceof BlockInkWidget) out.push({ id: w.pageId, page: (w as unknown as { page: PageData }).page, under: view.state.doc.sliceString(0, from).trimEnd().split("\n").pop()! });
			});
		}
		return out;
	};
	const block = (id: string): { under: string; ink: string[] } | null => {
		const found = drawn().filter((b) => b.id === id);
		expect(found.length, `${id} is drawn once at most`).toBeLessThan(2);
		return found[0] ? { under: found[0].under, ink: (liveBlockPage(id) ?? found[0].page).strokes.map((s) => s.id) } : null;
	};
	const at = (text: string): number => {
		const from = view.state.doc.toString().indexOf(text);
		if (from < 0) throw new Error(`the note does not hold ${JSON.stringify(text)}`);
		return from;
	};
	const typeWithInsert = (above: string): void => {
		const send = view.dispatch;
		view.dispatch = ((spec: TransactionSpec) => {
			const insert = ([spec.effects ?? []].flat() as StateEffect<unknown>[]).find((e) => e.is(placeDraft));
			if (insert === undefined) return send(spec);
			view.dispatch = send;
			const typed = view.state.changes({ from: at(above), insert: TYPED });
			send({ ...spec, changes: typed, effects: insert.map(typed)! });
		}) as typeof view.dispatch;
	};
	const insertAt = async (word: string, above?: string): Promise<string> => {
		view.dispatch({ selection: { anchor: at(word) } });
		if (above !== undefined) typeWithInsert(above);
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
		const made = drawn().filter((b) => isDraftBlock(b.id));
		expect(made.map((b) => b.under), "precondition: a new block stands under the paragraph it was inserted at").toEqual([expect.stringContaining(word)]);
		return made[0]!.id;
	};
	const draw = (id: string, name: string): boolean => {
		const strokes = [penStroke(name)];
		const page = liveBlockPage(id) ?? drawn().find((b) => b.id === id)!.page;
		if (changeBlockStrokes(id, (list) => [...list, ...strokes], page, 24, undefined, info.file.path) === null) return false;
		view.dispatch({ effects: inkEffect.of(blockStep({ type: "add", path: id, pageId: id, strokes }, info.file.path)), annotations: [inkApplied.of(true), isolateHistory.of("full")] });
		return true;
	};
	const press = (key: StateCommand): boolean => key({ state: view.state, dispatch: (tr) => view.dispatch(tr) });
	const edit = (from: number, till: number, insert: string, userEvent: string): void => view.dispatch({ changes: { from, to: till, insert }, userEvent });
	return {
		drawn, block, insertAt, draw, press, close,
		show: async (next: string): Promise<void> => {
			info.file = p.app.vault.getFileByPath(next);
			await vi.advanceTimersByTimeAsync(5);
			shown.view = info;
			view.setState(EditorState.create({ doc: r.texts.get(next)!, extensions }));
		},
		empty: (): void => {
			shown.view = info;
			view.setState(EditorState.create({ doc: "", extensions }));
		},
		typeAbove: (text: string): void => edit(at(text), at(text), TYPED, "input.type"),
		cutLine: (line: string): void => edit(at(line), at(line) + line.length + 1, "", "delete.cut"),
		pasteAbove: (text: string, pasted: string): void => edit(at(text), at(text), pasted, "input.paste"),
		state: () => ({ thrown, runs: view.plugin(extension as ViewPlugin<{ destroyed: boolean }>)?.destroyed === false }),
		scrollDown: (): void => {
			seen.to = Infinity;
			const update = (ViewUpdate as unknown as { create(v: EditorView, s: EditorState, t: []): ViewUpdate & { flags: number } }).create(view, view.state, []);
			update.flags |= 4;
			const inside = view as unknown as Inside;
			inside.updateState = 2;
			try {
				inside.updatePlugins(update);
			} finally {
				inside.updateState = 0;
			}
		},
	};
}

type Pane = Awaited<ReturnType<typeof pane>>;
const RUNS = { thrown: [], runs: true };

async function savedInsert(e: Pane, above?: string): Promise<string> {
	const id = await e.insertAt("Third", above);
	expect(e.draw(id, "first-ink"), "precondition: the new block takes the stroke").toBe(true);
	await pastEveryTimer();
	expect(isDraftBlock(id), "precondition: the block is saved").toBe(false);
	expect(inkFiles("first-ink"), "precondition: its ink is in its file").toEqual([`.handwriting/${id}.json`]);
	expect(e.state().runs, "precondition: the block plugin runs").toBe(true);
	return id;
}

async function undoInsert(e: Pane, id: string, landed = true): Promise<void> {
	for (let i = 0; i < 5 && e.block(id) !== null; i++) {
		expect(e.press(undo), "precondition: there is a step to undo").toBe(true);
		if (landed) await pastEveryTimer();
	}
	expect(e.block(id), "precondition: the Undo took the block out").toBeNull();
	await pastEveryTimer();
}

async function redoInsert(e: Pane): Promise<void> {
	for (let i = 0; i < 2; i++) {
		expect(e.press(redo), "precondition: there is a step to redo").toBe(true);
		await pastEveryTimer();
	}
}

async function afterUndo(to?: number): Promise<{ e: Pane; id: string }> {
	const e = await pane(to);
	const id = await savedInsert(e);
	await undoInsert(e, id);
	return { e, id };
}
async function afterRedo(): Promise<{ e: Pane; id: string }> {
	const both = await afterUndo();
	await redoInsert(both.e);
	return both;
}

const inkFiles = (stroke: string): string[] =>
	[...r.fake.files].filter(([path, bytes]) => path.endsWith(".json") && parsePage(bytes, path).data.strokes.some((s) => s.id === stroke)).map(([path]) => path);
const filesOf = (id: string): (string | undefined)[] => [r.fake.files.get(`.handwriting/${id}.json`), r.fake.files.get(`Original${id.slice(id.lastIndexOf(".block"))}.svg`)];

const savedPlace = (id: string): number | undefined =>
	(parsePage(r.fake.files.get(`.handwriting/${SHARED}.json`)!, SHARED).data.unknownTop[BLOCK_PLACES_KEY] as { pageId: string; from: number }[]).find((b) => b.pageId === id)?.from;

async function nextStart(path = A): Promise<Pane> {
	const files = new Map(r.fake.files);
	const texts = new Map(r.texts);
	stop();
	r = rig([A]);
	r.fake.files.clear();
	for (const [path, bytes] of files) r.fake.externalWrite(path, bytes);
	for (const [note, text] of texts) r.texts.set(note, text);
	start();
	return pane(Infinity, path);
}

describe("Undo of a saved block's insert: another block's embed line is deleted and comes back", () => {
	it("by Undo: its page, picture and ink are as before, and it is drawn at its line, at the next start too", async () => {
		const { e } = await afterUndo();
		const before = filesOf(BLOCK_1);
		e.cutLine(LINE_1);
		await pastEveryTimer();
		expect(e.block(BLOCK_1), "precondition: the block went with its line").toBeNull();
		e.press(undo);
		await pastEveryTimer();
		expect(r.texts.get(A), "precondition: the line is back").toBe(TEXT);
		expect(filesOf(BLOCK_1)).toEqual(before);
		const stands = { under: "First paragraph.", ink: ["block-one"] };
		expect(e.block(BLOCK_1)).toEqual(stands);
		expect((await nextStart()).block(BLOCK_1), "at the next start").toEqual(stands);
	});

	it("by a paste, the note closed in between: its page, picture and ink are as before, and it is drawn at its line", async () => {
		const { e } = await afterUndo();
		const before = filesOf(BLOCK_1);
		e.cutLine(LINE_1);
		await pastEveryTimer();
		e.close();
		await pastEveryTimer();
		const again = await pane();
		again.pasteAbove("\nSecond", `${LINE_1}\n`);
		await pastEveryTimer();
		expect(filesOf(BLOCK_1)).toEqual(before);
		expect(again.block(BLOCK_1)).toEqual({ under: "First paragraph.", ink: ["block-one"] });
	});

	it("pasted a second time: the second line is a copy with ink of its own", async () => {
		const { e } = await afterUndo();
		e.pasteAbove("Last line.", `${LINE_1}\n\n`);
		await pastEveryTimer();
		expect(inkFiles("block-one"), "a page of its own holds the copy's ink").toHaveLength(2);
		expect(e.drawn().filter((b) => b.page.strokes.some((s) => s.id === "block-one")).map((b) => b.under)).toEqual(["First paragraph.", LINE_2]);
	});
});

describe.each([
	["Undo of a saved block's insert", afterUndo],
	["Undo of a saved block's insert, and Redo", afterRedo],
] as const)("%s", (_what, done) => {
	it("a new block after it: every stroke drawn in it is in its file", async () => {
		const { e } = await done();
		const id = await e.insertAt("Second");
		expect(e.draw(id, "ink-one"), "the new block takes a stroke").toBe(true);
		await pastEveryTimer();
		const now = e.drawn().find((b) => b.under === "Second paragraph." && b.id !== PLACED)!.id;
		expect(e.draw(now, "ink-two"), "and one after its first save").toBe(true);
		await pastEveryTimer();
		expect(inkFiles("ink-one")).toEqual([`.handwriting/${now}.json`]);
		expect(inkFiles("ink-two")).toEqual([`.handwriting/${now}.json`]);
	});

	it("a new block after it stands at its line at the next start, with its ink", async () => {
		const { e } = await done();
		const id = await e.insertAt("Second");
		e.draw(id, "ink-one");
		await pastEveryTimer();
		expect((await nextStart()).block(id)).toEqual({ under: "Second paragraph.", ink: ["ink-one"] });
	});

	it("text typed above another block after it: that block stands at its line at the next start", async () => {
		const { e } = await done();
		e.typeAbove("First");
		await pastEveryTimer();
		expect(e.block(PLACED)?.under, "on the screen").toBe("Second paragraph.");
		expect((await nextStart()).block(PLACED)).toEqual({ under: "Second paragraph.", ink: ["placed-stroke"] });
	});

	it("the block plugin of that editor still runs, and nothing was thrown", async () => {
		const { e } = await done();
		expect(e.state()).toEqual(RUNS);
	});
});

describe("Redo of a saved block's insert", () => {
	it("puts the block back at its line with its ink, at the next start too", async () => {
		const { e, id } = await afterRedo();
		const stands = { under: "Third paragraph.", ink: ["first-ink"] };
		expect(e.block(id)).toEqual(stands);
		expect((await nextStart()).block(id), "at the next start").toEqual(stands);
	});
});

describe("one step holds a block's insert and a line typed above another block", () => {
	it.each(["First", "Second"])("typed above the paragraph %s: Undo takes both out, Redo puts both back, and each block stands at its line, at the next start too", async (above) => {
		const e = await pane();
		const id = await savedInsert(e, above);
		expect(r.texts.get(A), "precondition: the line is in the note").toContain(TYPED);
		const placed = { under: "Second paragraph.", ink: ["placed-stroke"] };
		await undoInsert(e, id);
		expect(r.texts.get(A), "the text after the Undo").toBe(TEXT);
		expect(e.block(PLACED), "the other block after the Undo").toEqual(placed);
		expect(savedPlace(PLACED), "the other block's place in the note's ink file after the Undo").toBe(TEXT.indexOf("Third"));
		await redoInsert(e);
		expect(r.texts.get(A), "the text after the Redo").toContain(TYPED);
		const both = [{ under: "Third paragraph.", ink: ["first-ink"] }, placed];
		expect([e.block(id), e.block(PLACED)], "after the Redo").toEqual(both);
		expect(e.state()).toEqual(RUNS);
		const next = await nextStart();
		expect([next.block(id), next.block(PLACED)], "at the next start").toEqual(both);
	});
});

describe("the note is open in two panes", () => {
	it.each([
		["opened first", 0],
		["opened last", 1],
	] as const)("Undo and Redo of the insert in the pane %s: the other pane is told at once, and both go on", async (_which, i) => {
		const panes = [await pane(), await pane()];
		const here = panes[i]!, there = panes[1 - i]!;
		const id = await savedInsert(here);
		const stands = { under: "Third paragraph.", ink: ["first-ink"] };
		expect(there.block(id), "precondition: the other pane draws the block").toEqual(stands);
		here.press(undo);
		await pastEveryTimer();
		here.press(undo);
		expect(there.block(id)?.under, "the other pane, right after the Undo").not.toBe("Third paragraph.");
		await pastEveryTimer();
		expect([here.block(id), there.block(id)], "after the Undo").toEqual([null, null]);
		here.press(redo);
		expect(there.block(id)?.under, "the other pane, right after the Redo").toBe("Third paragraph.");
		here.press(redo);
		await pastEveryTimer();
		expect([here.block(id), there.block(id)], "after the Redo").toEqual([stands, stands]);
		expect([here.state(), there.state()]).toEqual([RUNS, RUNS]);
	});

	it("ink the other pane drew in the block stays when the insert is undone: both panes draw it at the note's end", async () => {
		const here = await pane(), there = await pane();
		const id = await savedInsert(here);
		expect(there.draw(id, "their-ink"), "precondition: the other pane draws in the block").toBe(true);
		await pastEveryTimer();
		here.press(undo);
		await pastEveryTimer();
		here.press(undo);
		await pastEveryTimer();
		expect(inkFiles("their-ink")).toEqual([`.handwriting/${id}.json`]);
		const end = { under: "Last line.", ink: ["their-ink"] };
		expect([here.block(id), there.block(id)]).toEqual([end, end]);
	});
});

describe("Undo of a saved block's insert: what the editor reads after it", () => {
	it("a block further down that was never in view is drawn when the user scrolls to it", async () => {
		const { e } = await afterUndo(TEXT.indexOf("Fourth"));
		expect(e.block(BLOCK_2), "precondition: it was not in view yet").toBeNull();
		e.scrollDown();
		await pastEveryTimer();
		expect(e.block(BLOCK_2)).toEqual({ under: "Fourth paragraph.", ink: ["block-two"] });
	});

	it("a block another device drew in is shown as that device left it", async () => {
		const { e } = await afterUndo();
		const page = parsePage(r.fake.files.get(`.handwriting/${BLOCK_1}.json`)!, BLOCK_1).data;
		r.fake.externalWrite(`.handwriting/${BLOCK_1}.json`, serializePage({ ...page, strokes: [...page.strokes, penStroke("from-afar")] }));
		r.fake.externalWrite("Original.block1.svg", `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 120" width="600" height="120" ${COPY_PAGE_ATTR}="${BLOCK_1}" ${COPY_STAMP_ATTR}="stamp-later"></svg>`);
		await pastEveryTimer();
		expect(e.drawn().find((b) => b.id === BLOCK_1)?.page.strokes.map((s) => s.id)).toEqual(["block-one", "from-afar"]);
	});
});

async function moveWaiting(): Promise<Pane> {
	const e = await pane();
	e.typeAbove("First");
	await vi.advanceTimersByTimeAsync(PLACE_SAVE_REST_MS / 2);
	return e;
}

const LEFT = [
	["another note is opened in the tab", OTHER, async (e: Pane) => (await e.show(OTHER), e)],
	["another note is opened in the tab, and the first one again", A, async (e: Pane) => (await e.show(OTHER), await e.show(A), e)],
	["the pane is closed, and the note is opened in a new one", A, async (e: Pane) => (e.close(), pane())],
] as const;

describe.each(LEFT)("text typed above a block, and within a second %s", (_how, path, leave) => {
	it("the new editor: Undo of a saved block's insert leaves the block plugin running, and places are saved after it", async () => {
		const e = await leave(await moveWaiting());
		await pastEveryTimer();
		await undoInsert(e, await savedInsert(e));
		expect(e.state().runs, "the block plugin runs").toBe(true);
		const id = await e.insertAt("Third");
		e.draw(id, "ink-one");
		await pastEveryTimer();
		e.typeAbove("First");
		await pastEveryTimer();
		expect((await nextStart(path)).block(id), "a new block, moved by text typed above it, at the next start").toEqual({ under: "Third paragraph.", ink: ["ink-one"] });
	});

	it("the editor that was left listens no more, and nothing was thrown", async () => {
		const left = await moveWaiting();
		expect(listening, "precondition: one editor listens").toBe(1);
		const e = await leave(left);
		expect(listening).toBe(1);
		expect([left.state().thrown, e.state().thrown]).toEqual([[], []]);
	});
});

describe("text typed above a block, and within a second another note is opened in the tab, the text not saved before that", () => {
	it("the editor is emptied while its view still names the left note: where the block is now is saved, that editor listens no more, and nothing was thrown", async () => {
		const e = await moveWaiting();
		expect(listening, "precondition: one editor listens").toBe(1);
		e.empty();
		await e.show(OTHER);
		await pastEveryTimer();
		expect({ listening, ...e.state() }).toEqual({ listening: 1, ...RUNS });
		expect((await nextStart()).block(PLACED), "at the next start").toEqual({ under: "Second paragraph.", ink: ["placed-stroke"] });
	});
});

describe("control: text typed above a block", () => {
	it("and the pane goes within a second while its view still names the note: where the block is now is saved", async () => {
		(await moveWaiting()).close();
		await pastEveryTimer();
		expect((await nextStart()).block(PLACED)).toEqual({ under: "Second paragraph.", ink: ["placed-stroke"] });
	});
});

describe("controls: the undone block itself", () => {
	it.each([
		["with each save landed", true],
		["before the last save landed", false],
	] as const)("stays gone once the note's blocks are listed again, Undo pressed %s", async (_when, landed) => {
		const e = await pane();
		const id = await savedInsert(e);
		await undoInsert(e, id, landed);
		expect(e.block(id)).toBeNull();
		expect((await nextStart()).block(id), "at the next start").toBeNull();
	});

	it("an insert not drawn in yet: Undo takes it out, Redo puts it back, and the block plugin runs", async () => {
		const e = await pane();
		const id = await e.insertAt("Third");
		e.press(undo);
		await pastEveryTimer();
		expect(e.block(id), "after the Undo").toBeNull();
		e.press(redo);
		await pastEveryTimer();
		expect(e.block(id)?.under, "after the Redo").toBe("Third paragraph.");
		expect(e.state()).toEqual(RUNS);
	});
});
