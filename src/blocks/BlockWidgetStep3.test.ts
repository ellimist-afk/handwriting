import { EditorState, type Extension, type StateField } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { editorInfoField, editorLivePreviewField } from "obsidian";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SvgCopyMarker } from "../ink/SvgExport";
import { emptyPage, type PageData } from "../model/PageData";
import { blockLayout } from "./BlockEmbed";
import { BlockInkWidget, blockEmbedField, takeBlockPress, type BlockEmbedHost, type HeldBlocks } from "./BlockEmbedExtension";
import { NOTE_ID, noteLanguage } from "./blockEmbedDrawRig.test.util";

vi.mock("obsidian", async (importOriginal) => {
	const { StateField } = await import("@codemirror/state");
	const field = <T>(value: T) => StateField.define<T>({ create: () => value, update: (v) => v });
	return { ...(await importOriginal<object>()), editorInfoField: field({ file: { path: "note.md" } }), editorLivePreviewField: field(true) };
});

interface FakeEl {
	className: string;
	style: Record<string, string>;
	children: FakeEl[];
	clientWidth: number;
	width: number;
	height: number;
	createEl(tag: string): FakeEl;
	setCssStyles(styles: Record<string, string>): void;
	getContext(): null;
}

function el(className = ""): FakeEl {
	const e: FakeEl = {
		className,
		style: {},
		children: [],
		clientWidth: 0,
		width: 0,
		height: 0,
		createEl() {
			const c = el();
			e.children.push(c);
			return c;
		},
		setCssStyles(styles) {
			Object.assign(e.style, styles);
		},
		getContext: () => null,
	};
	return e;
}

interface Measure {
	read: () => unknown;
	write: (m: unknown) => void;
}

let measures: Measure[];
let mainWatches: number;

function observerClass(count: () => void): unknown {
	return class {
		constructor() {
			count();
		}
		observe(): void {}
		unobserve(): void {}
		disconnect(): void {}
	};
}

beforeEach(() => {
	measures = [];
	mainWatches = 0;
	vi.stubGlobal("createDiv", (o?: { cls?: string }) => el(o?.cls));
	vi.stubGlobal("window", { devicePixelRatio: 1 });
	vi.stubGlobal("ResizeObserver", observerClass(() => mainWatches++));
});

afterEach(() => {
	vi.unstubAllGlobals();
});

const view = { requestMeasure: (m: Measure) => void measures.push(m) } as unknown as EditorView;
const hostAt = (rowPx: number, fontZoom?: number): BlockEmbedHost =>
	({ rowPx: () => rowPx, guideColor: () => "#999", ...(fontZoom === undefined ? {} : { fontZoom: () => fontZoom }) }) as unknown as BlockEmbedHost;

function flush(): void {
	for (const m of measures.splice(0)) m.write(m.read());
}

function blockPage(id: string, width: number, height: number): PageData {
	const page = emptyPage(id);
	page.surface = "block";
	page.blockBox = { width, height };
	return page;
}

describe("W2: a block not yet drawn tells the editor its height", () => {
	it("gives its height from its box at the last measured width, and its DOM has that height before any measure", () => {
		const host = hostAt(20);
		const first = new BlockInkWidget("note-id.block1", "s1", blockPage("note-id.block1", 600, 120), host);
		const firstWrap = first.toDOM(view) as unknown as FakeEl;
		firstWrap.clientWidth = 800;
		flush();
		expect(firstWrap.style.height, "precondition: the first block is drawn, six rows of 20").toBe("120px");
		const tall = new BlockInkWidget("note-id.block2", "s1", blockPage("note-id.block2", 600, 240), host);
		expect(tall.estimatedHeight, "twelve rows of 20, before it is drawn").toBe(240);
		const wrap = tall.toDOM(view) as unknown as FakeEl;
		expect(measures.length, "precondition: its measure has not run").toBe(1);
		expect(wrap.style.height, "its DOM has the height at once").toBe("240px");
	});

	it("in two panes of other widths, each guesses at the width last measured in its own pane", () => {
		const host = hostAt(20);
		const wide = { requestMeasure: (m: Measure) => void measures.push(m) } as unknown as EditorView;
		const narrow = { requestMeasure: (m: Measure) => void measures.push(m) } as unknown as EditorView;
		const inWide = new BlockInkWidget("note-id.block1", "s1", blockPage("note-id.block1", 600, 120), host, wide);
		(inWide.toDOM(wide) as unknown as FakeEl).clientWidth = 800;
		flush();
		const inNarrow = new BlockInkWidget("note-id.block1", "s1", blockPage("note-id.block1", 600, 120), host, narrow);
		(inNarrow.toDOM(narrow) as unknown as FakeEl).clientWidth = 300;
		flush();
		const later = new BlockInkWidget("note-id.block2", "s1", blockPage("note-id.block2", 600, 240), host, wide);
		expect(later.estimatedHeight, "the wide pane guessed at the width of the narrow one").toBe(240);
		const laterNarrow = new BlockInkWidget("note-id.block2", "s1", blockPage("note-id.block2", 600, 240), host, narrow);
		expect(laterNarrow.estimatedHeight).toBe(120);
	});

	it("gives no guess before any block was measured", () => {
		const fresh = new BlockInkWidget("note-id.block1", "s1", blockPage("note-id.block1", 600, 120), hostAt(20));
		expect(fresh.estimatedHeight).toBe(-1);
	});

	it("a block with no embed line counted before its pane was read is another widget once it was, so the editor asks its height again", () => {
		const host = hostAt(20);
		const make = (pageId: string, placed: boolean): BlockInkWidget => new BlockInkWidget(pageId, "s1", blockPage(pageId, 600, 240), host, undefined, undefined, undefined, placed);
		const early = make("note-id.block2", true), onLine = make("note-id.block3", false);
		expect(early.eq(make("note-id.block2", true)), "premise: the same block, nothing read between").toBe(true);
		(make("note-id.block1", false).toDOM(view) as unknown as FakeEl).clientWidth = 800;
		flush();
		expect(early.eq(make("note-id.block2", true)), "the editor kept the height it had").toBe(false);
		expect(make("note-id.block2", true).estimatedHeight).toBe(240);
		expect(onLine.eq(make("note-id.block3", false)), "a block drawn over its embed line stays the widget it is").toBe(true);
	});

	it("tells its height in px on the screen, as its editor counts: twice as many at 200 percent", () => {
		const pane = { editor: { cm: { scaleY: 1 } } };
		const make = (pageId: string): BlockInkWidget => new BlockInkWidget(pageId, "s1", blockPage(pageId, 600, 240), hostAt(20), pane, undefined, undefined, true);
		(make("note-id.block1").toDOM(view) as unknown as FakeEl).clientWidth = 800;
		flush();
		const later = make("note-id.block2");
		expect(later.estimatedHeight).toBe(240);
		pane.editor.cm.scaleY = 2;
		expect(later.estimatedHeight).toBe(480);
		expect((later.toDOM(view) as unknown as FakeEl).style.height, "its DOM is laid out in css px").toBe("240px");
	});
});

describe("W2 through the block field: one note open in two panes", () => {
	const ONE = `${NOTE_ID}.block1`;
	const TWO = `${NOTE_ID}.block2`;
	const marks: Record<string, SvgCopyMarker> = { "one.svg": { pageId: ONE, stamp: "s1" }, "two.svg": { pageId: TWO, stamp: "s1" } };
	const doc = "Text.\n\n![[one.svg]]\n\n![[two.svg]]";
	const fieldFor = (host: BlockEmbedHost): StateField<HeldBlocks> =>
		blockEmbedField(host, { peek: (path) => marks[path] ?? null, pageOf: (pageId) => blockPage(pageId, 600, pageId === TWO ? 240 : 120) });
	const paneOf = (field: StateField<HeldBlocks>, info: Extension[] = [editorInfoField.init(() => ({ file: { path: "note.md" } }) as never)]): EditorState =>
		EditorState.create({ doc, extensions: [...info, editorLivePreviewField, noteLanguage(), field] });
	const widgets = (state: EditorState, field: StateField<HeldBlocks>): BlockInkWidget[] => {
		const out: BlockInkWidget[] = [];
		state.field(field).blocks.between(0, doc.length, (_from, _to, block) => void out.push(block.spec.widget as BlockInkWidget));
		return out;
	};

	it("each pane keeps its own guess: a block not drawn yet guesses at the width last measured in its pane", () => {
		const host = { ...hostAt(20), noteFor: () => "note.md", resolveSvg: (link: string) => link } as unknown as BlockEmbedHost;
		const field = fieldFor(host);
		const [wideFirst, wideLater] = widgets(paneOf(field), field);
		const [narrowFirst, narrowLater] = widgets(paneOf(field), field);
		expect([wideLater, narrowLater].map((w) => w?.pageId), "premise: both blocks are drawn in each pane").toEqual([TWO, TWO]);
		(wideFirst!.toDOM(view) as unknown as FakeEl).clientWidth = 800;
		flush();
		(narrowFirst!.toDOM(view) as unknown as FakeEl).clientWidth = 300;
		flush();
		expect(wideLater!.estimatedHeight, "the wide pane guessed at the width of the narrow one").toBe(240);
		expect(narrowLater!.estimatedHeight).toBe(120);
	});

	it("the note opened again in the same pane: a block not drawn yet guesses at the width measured in that pane", () => {
		const host = { ...hostAt(20), noteFor: () => "note.md", resolveSvg: (link: string) => link } as unknown as BlockEmbedHost;
		const field = fieldFor(host);
		const pane = { file: { path: "note.md" } };
		const [first] = widgets(paneOf(field, [editorInfoField.init(() => pane as never)]), field);
		(first!.toDOM(view) as unknown as FakeEl).clientWidth = 800;
		flush();
		const again = widgets(paneOf(field, [editorInfoField.init(() => pane as never)]), field);
		expect(again.map((w) => w.pageId), "premise: both blocks are drawn").toEqual([ONE, TWO]);
		expect(again[1]!.estimatedHeight, "the same pane lost its guess on a new state").toBe(240);
	});

	it("an editor with no note info (an embedded editor, a hover, a canvas card) draws no block and does not throw", () => {
		const host = { ...hostAt(20), noteFor: () => "note.md", resolveSvg: (link: string) => link } as unknown as BlockEmbedHost;
		const field = fieldFor(host);
		expect(widgets(paneOf(field, []), field), "no note info field").toEqual([]);
		expect(widgets(paneOf(field, [editorInfoField.init(() => null as never)]), field), "note info null").toEqual([]);
	});
});

describe("W1: a new picture of the same block redraws in place", () => {
	it("takes the DOM it had, at the new height at once, and another block's widget does not", () => {
		const host = hostAt(20);
		const before = new BlockInkWidget("note-id.block1", "s1", blockPage("note-id.block1", 600, 120), host);
		const wrap = before.toDOM(view) as unknown as FakeEl;
		wrap.clientWidth = 800;
		flush();
		expect(wrap.style.height, "precondition: six rows").toBe("120px");
		const grown = new BlockInkWidget("note-id.block1", "s2", blockPage("note-id.block1", 600, 200), host);
		expect(grown.updateDOM(wrap as unknown as HTMLElement, view), "the same block keeps its DOM").toBe(true);
		expect(wrap.style.height, "the new height at once, never none").toBe("200px");
		flush();
		expect(wrap.style.height, "and after its measure").toBe("200px");
		expect(wrap.children.map((c) => c.style.height), "every layer is drawn at the new height").toEqual(["200px", "200px", "200px"]);
		const other = new BlockInkWidget("note-id.block2", "s1", blockPage("note-id.block2", 600, 200), host);
		expect(other.updateDOM(wrap as unknown as HTMLElement, view), "another block's widget builds its own").toBe(false);
	});
});

describe("W5: a block in a popout uses its own window", () => {
	it("draws at the popout's pixel ratio and watches its size with the popout's observer", () => {
		let popWatches = 0;
		const pop = { devicePixelRatio: 3, ResizeObserver: observerClass(() => popWatches++) };
		const popView = { requestMeasure: (m: Measure) => void measures.push(m), dom: { ownerDocument: { defaultView: pop } } } as unknown as EditorView;
		const widget = new BlockInkWidget("note-id.block1", "s1", blockPage("note-id.block1", 600, 120), hostAt(20));
		const wrap = widget.toDOM(popView) as unknown as FakeEl;
		wrap.clientWidth = 800;
		flush();
		expect(wrap.children.map((c) => c.width), "backing at the popout's ratio of 3").toEqual([2400, 2400, 2400]);
		expect(popWatches, "the popout's observer").toBe(1);
		expect(mainWatches, "not the main window's").toBe(0);
	});
});

describe("F1: a block follows the note's font zoom", () => {
	it("shows a 7-row block as 7 rows at font zoom 1.2, its ink scaled by 1.2", () => {
		const layout = blockLayout({ width: 640, height: 168 }, 900, 28.8, 1.2)!;
		expect(layout.rows).toBe(7);
		expect(layout.cam.zoom).toBeCloseTo(1.2, 9);
		expect(layout.cssHeight).toBeCloseTo(201.6, 9);
		const widget = new BlockInkWidget("note-id.block1", "s1", blockPage("note-id.block1", 640, 168), hostAt(28.8, 1.2));
		const wrap = widget.toDOM(view) as unknown as FakeEl;
		wrap.clientWidth = 900;
		flush();
		expect(Number.parseFloat(wrap.style.height!)).toBeCloseTo(201.6, 9);
	});

	it("fits a block wider than the text at that zoom, and is as before at zoom 1", () => {
		expect(blockLayout({ width: 800, height: 168 }, 900, 28.8, 1.2)!.cam.zoom, "fit to the text").toBeCloseTo(900 / 800, 9);
		expect(blockLayout({ width: 600, height: 120 }, 800, 20, 1)).toEqual(blockLayout({ width: 600, height: 120 }, 800, 20));
		expect(blockLayout({ width: 900, height: 120 }, 800, 20)!.cam.zoom).toBeCloseTo(800 / 900, 9);
	});
});

describe("W4: a mouse press on a block is taken", () => {
	it("stops the press on a block, so the caret, the focus and the scroll stay, and leaves any other press alone", () => {
		let stopped = 0;
		const press = (inBlock: boolean): MouseEvent =>
			({ target: { closest: (s: string) => (inBlock && s === ".handwriting-block" ? {} : null) }, preventDefault: () => void stopped++ }) as unknown as MouseEvent;
		expect(takeBlockPress(press(true)), "a press on a block").toBe(true);
		expect(stopped).toBe(1);
		expect(takeBlockPress(press(false)), "a press on the text").toBe(false);
		expect(stopped, "nothing stopped off the block").toBe(1);
		expect(takeBlockPress({ target: null, preventDefault: () => void stopped++ } as unknown as MouseEvent), "no target").toBe(false);
	});
});
