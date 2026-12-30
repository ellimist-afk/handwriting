import { history } from "@codemirror/commands";
import { EditorState, type TransactionSpec } from "@codemirror/state";
import { EditorView, type ViewUpdate } from "@codemirror/view";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { parsePage } from "../model/PageData";
import { BlockInkWidget, blockEmbedExtension } from "./BlockEmbedExtension";
import { blockAt } from "./BlockHits";
import { changeBlockStrokes, setBlockSaves } from "./BlockInkSession";
import { insertHandwritingBlock } from "./BlockInsert";
import { BLOCK_INSERT_SEEN_KEY } from "./BlockInsertAsk";
import { blockInsertPoint } from "./BlockPlace";
import { isPlacedPage, rawBlockPlaces, readBlockPlaces } from "./BlockPlaceSave";
import { readSvgCopyMarker } from "../ink/SvgExport";
import { BlockSvgWriter } from "./BlockSvgWriter";
import { blockSvgHost, writeBlockPicturesOnSaves, type AskedBlockSaves } from "./BlockSvgWiring";
import { drawn, noteLanguage } from "./blockEmbedDrawRig.test.util";
import { hostOn } from "./blockCopyHost.test.util";
import { A, SHARED, pastEveryTimer, setUpRig, tearDownRig } from "./blockDuplicateMoveRig.test.util";

vi.mock("obsidian", async (original) => {
	const { StateField } = await import("@codemirror/state");
	return {
		...(await original<object>()),
		editorInfoField: StateField.define({ create: () => ({ file: { path: "Original.md" } }), update: (v) => v }),
		editorLivePreviewField: StateField.define({ create: () => true, update: (v) => v }),
	};
});
const { editorInfoField, editorLivePreviewField, MarkdownView, TFile } = await import("obsidian");

interface FakeEl {
	className: string;
	style: Record<string, string>;
	children: FakeEl[];
	clientWidth: number;
	width: number;
	height: number;
	isConnected: boolean;
	createEl(tag: string): FakeEl;
	setCssStyles(styles: Record<string, string>): void;
	getContext(): null;
	getBoundingClientRect(): { left: number; top: number; right: number; bottom: number };
}

function el(className = ""): FakeEl {
	const e: FakeEl = {
		className,
		style: {},
		children: [],
		clientWidth: 0,
		width: 0,
		height: 0,
		isConnected: true,
		createEl() {
			const c = el();
			e.children.push(c);
			return c;
		},
		setCssStyles(styles) {
			Object.assign(e.style, styles);
		},
		getContext: () => null,
		getBoundingClientRect: () => ({ left: 0, top: 0, right: e.clientWidth, bottom: parseFloat(e.style.height ?? "0") || 0 }),
	};
	return e;
}

function penStroke(id: string): InkStroke {
	const points = [{ x: 40, y: 20, pressure: 0.5, t: 0 }, { x: 90, y: 30, pressure: 0.5, t: 8 }];
	return { id, color: "#000", width: 2, tool: "pen", points, bbox: computeBBox(points, 4), createdAt: 1 } as InkStroke;
}

const unload: (() => void)[] = [];
const dropped: Array<() => void> = [];
beforeEach(() => {
	setUpRig();
	vi.stubGlobal("getComputedStyle", () => ({ paddingLeft: "0px", paddingRight: "0px", lineHeight: "24px", fontSize: "16px", getPropertyValue: () => "" }));
	vi.stubGlobal("createDiv", (o?: { cls?: string }) => el(o?.cls));
	vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => {
	for (const drop of dropped.splice(0)) drop();
	for (const stop of unload.splice(0)) stop();
	setBlockSaves(null);
	tearDownRig();
});

const BODY = "Body\n\nfasdfasdf\n\n\n\n\nAfter\n";
const CASES = {
	"a blank line with a blank line above": { body: BODY, caret: (head: number) => head + BODY.indexOf("fasdfasdf\n\n\n") + 11 },
	"the last line, blank, with a blank line above": { body: "Body\n\n", caret: (head: number) => head + 6 },
	"a blank line with text above": { body: BODY, caret: (head: number) => head + BODY.indexOf("fasdfasdf\n\n") + 10 },
	"the end of a text line": { body: BODY, caret: (head: number) => head + BODY.indexOf("fasdfasdf") + 9 },
} as const;

it.each(Object.keys(CASES) as (keyof typeof CASES)[])("a block inserted on %s is drawn with no change to the text, and the pen's first stroke saves its page and its place", async (where) => {
	const { r, host } = hostOn([A], unload);
	const p = r.plugin;
	p.app.vault.on = () => ({});
	p.app.vault.offref = () => {};
	p.app.workspace.getLeavesOfType = () => [];
	p.app.metadataCache.resolvedLinks = {};
	const svgFile = (path: string) => Object.assign(new TFile(), { path, name: path, basename: path.slice(0, -4), extension: "svg" });
	p.app.metadataCache.getFirstLinkpathDest = (path: string) => (r.fake.files.has(path) ? svgFile(path) : null);
	p.app.metadataCache.fileToLinktext = (f: { path: string }) => f.path;
	const noteAt = p.app.vault.getFileByPath;
	p.app.vault.getFileByPath = (path: string) => (path.endsWith(".svg") ? (r.fake.files.has(path) ? svgFile(path) : null) : noteAt(path));
	p.app.vault.create = async (path: string, text: string) => r.fake.externalWrite(path, text);
	p.app.vault.adapter.list = async (folder: string) => ({
		files: [...r.fake.files.keys()].filter((k) => k.startsWith(folder + "/") && !k.slice(folder.length + 1).includes("/")),
		folders: [],
	});
	p.app.loadLocalStorage = (k: string) => (k === BLOCK_INSERT_SEEN_KEY ? true : null);
	p.app.saveLocalStorage = () => {};
	const asked: AskedBlockSaves = new Map();
	const writer = new BlockSvgWriter(blockSvgHost(p, asked));
	writeBlockPicturesOnSaves(p.store, writer, asked);
	p.blockPictures = writer;
	setBlockSaves(writer.savesFor);
	const head = `---\nhandwriting-page-id: ${SHARED}\n---\n`;
	const doc = head + CASES[where].body;
	r.texts.set(A, doc);
	p.buildPageIdIndex();
	const notePage = r.fake.files.get(`.handwriting/${SHARED}.json`);

	const extension = blockEmbedExtension(host);
	type Reader = { update(u: ViewUpdate): void; destroy(): void };
	type Measure = { read: () => unknown; write: (v: unknown) => void };
	const measures: Measure[] = [];
	let reader: Reader;
	const caret = CASES[where].caret(head.length);
	const view = {
		state: EditorState.create({ doc, selection: { anchor: caret }, extensions: [history(), editorInfoField, editorLivePreviewField, noteLanguage(), extension] }),
		get viewport() {
			return { from: 0, to: view.state.doc.length };
		},
		contentDOM: { clientWidth: 640 },
		defaultLineHeight: 24,
		dom: { isConnected: true },
		requestMeasure: (m?: Partial<Measure>) => void (m?.write && measures.push(m as Measure)),
		dispatch(spec: TransactionSpec) {
			const tr = view.state.update(spec);
			view.state = tr.state;
			reader.update({ view, startState: tr.startState, state: tr.state, transactions: [tr], docChanged: tr.docChanged } as unknown as ViewUpdate);
		},
	};
	reader = (extension as unknown as { create(view: EditorView): Reader }).create(view as unknown as EditorView);
	unload.push(() => reader.destroy());
	const blocksAt = (): { from: number; to: number }[] => {
		const out: { from: number; to: number }[] = [];
		for (const source of view.state.facet(EditorView.decorations)) {
			const set = typeof source === "function" ? source(view as unknown as EditorView) : source;
			set.between(0, view.state.doc.length, (from, to, d) => {
				if ((d as { widget?: unknown }).widget instanceof BlockInkWidget) out.push({ from, to });
			});
		}
		return out;
	};
	await pastEveryTimer();
	expect(drawn(view.state), "precondition: no block before the insert").toEqual([]);

	const file = Object.assign(new TFile(), { path: A, name: A, basename: A.slice(0, -3), extension: "md" });
	class NoteView extends MarkdownView {
		constructor() {
			super(undefined as never);
			(this as unknown as { editor: unknown }).editor = { cm: view };
			(this as unknown as { file: unknown }).file = file;
		}
		getMode(): "source" {
			return "source";
		}
	}
	const errors: unknown[][] = [];
	vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => void errors.push(args));
	const filesAtStart = [...r.fake.files.keys()].sort();
	const run = insertHandwritingBlock(p, new NoteView());
	await pastEveryTimer();
	await run;
	await pastEveryTimer();
	expect(errors).toEqual([]);

	expect(view.state.doc.toString()).toBe(doc);
	const at = blockInsertPoint(doc, caret);
	expect(view.state.doc.lineAt(at).from === at || at === doc.length, "the block is at a line start, or at the end of the text").toBe(true);
	expect(drawn(view.state), "the block is drawn, over no text").toEqual(["the block "]);
	expect(blocksAt(), "one block of no length where the insert put it").toEqual([{ from: at, to: at }]);
	expect([...r.fake.files.keys()].sort(), "no page and no picture before the first stroke").toEqual(filesAtStart);
	expect(r.fake.files.get(`.handwriting/${SHARED}.json`), "the note's page is not written by the insert").toBe(notePage);

	view.dispatch(view.state.update(view.state.replaceSelection("fasdfasdf"), { userEvent: "input.type" }));
	await pastEveryTimer();
	const typed = view.state.doc.toString();
	expect(typed.length).toBe(doc.length + "fasdfasdf".length);
	const now = blocksAt();
	expect(now).toHaveLength(1);
	expect(view.state.doc.lineAt(now[0]!.from).from === now[0]!.from || now[0]!.from === typed.length, "the block is still at a line start").toBe(true);
	expect(drawn(view.state)).toEqual(["the block "]);

	const widgets: BlockInkWidget[] = [];
	for (const source of view.state.facet(EditorView.decorations)) {
		const set = typeof source === "function" ? source(view as unknown as EditorView) : source;
		set.between(0, view.state.doc.length, (_f, _t, d) => {
			const w = (d as { widget?: unknown }).widget;
			if (w instanceof BlockInkWidget) widgets.push(w);
		});
	}
	expect(widgets).toHaveLength(1);
	const widget = widgets[0]!;
	const wrap = widget.toDOM(view as unknown as EditorView) as unknown as FakeEl;
	dropped.push(() => widget.destroy(wrap as unknown as HTMLElement));
	expect(parseFloat(wrap.style.height ?? ""), "the block has its height before the first measure").toBeGreaterThan(0);
	wrap.clientWidth = 640;
	for (const m of measures.splice(0)) m.write(m.read());
	const hit = blockAt(view as unknown as EditorView, 100, 10);
	expect(hit?.pageId, "the pen route finds the block").toBe(widget.pageId);
	expect(hit?.pageId).toMatch(new RegExp(`^${SHARED}\\.block([3-9]|[1-9][0-9]+)$`));
	expect(hit?.sourcePath).toBe(A);
	const layout = hit!.layout();
	expect(layout, "the block is laid out").not.toBeNull();
	const base = hit!.pen!.page();
	expect(changeBlockStrokes(hit!.pageId, (list) => [...list, penStroke("pen-in-block")], base, layout!.rowPx, undefined, hit!.sourcePath)).not.toBeNull();
	await pastEveryTimer();
	expect(await p.store.flushPage(hit!.pageId)).toBe(true);
	const blockFile = r.fake.files.get(`.handwriting/${hit!.pageId}.json`);
	const saved = parsePage(blockFile!, hit!.pageId).data;
	expect(saved.strokes.map((s) => s.id), "the stroke is in the block's page").toEqual(["pen-in-block"]);
	expect(isPlacedPage(saved), "the page carries the mark of a block made with no line of text").toBe(true);
	const picture = `Original${hit!.pageId.slice(hit!.pageId.lastIndexOf(".block"))}.svg`;
	expect(readSvgCopyMarker(r.fake.files.get(picture) ?? "")?.pageId, "its picture is written beside the note").toBe(hit!.pageId);
	expect(view.state.doc.toString()).toBe(typed);
	expect(r.texts.get(A), "the note's file is not written").toBe(doc);
	expect(await p.store.flushPage(SHARED)).toBe(true);
	const note = parsePage(r.fake.files.get(`.handwriting/${SHARED}.json`)!, SHARED).data;
	expect(readBlockPlaces(rawBlockPlaces(note)).places).toEqual([{ pageId: hit!.pageId, from: blocksAt()[0]!.from }]);
	expect(note.strokes.map((s) => s.id)).toEqual(parsePage(notePage!, SHARED).data.strokes.map((s) => s.id));
	expect(drawn(view.state)).toEqual(["the block "]);
	for (const [path, bytes] of r.blocks) expect(r.fake.files.get(path), `${path} is byte-same`).toBe(bytes);
});
