import { afterEach, describe, expect, it, vi } from "vitest";
import { EditorState, type Extension, type StateEffect } from "@codemirror/state";
import { BlockType, EditorView } from "@codemirror/view";

vi.mock("obsidian", async (importOriginal) => {
	const { StateField } = await import("@codemirror/state");
	const field = <T>(value: T) => StateField.define<T>({ create: () => value, update: (v) => v });
	return { ...(await importOriginal<object>()), editorInfoField: field({ file: { path: "block-ink.md" } }), editorLivePreviewField: field(true) };
});
const { editorInfoField, editorLivePreviewField } = await import("obsidian");

const { LineAnchors } = await import("./LineAnchor");
const { InkOverlayPlugin, inlineInk } = await import("./InkOverlay");
const { computeBBox } = await import("../ink/Stroke");
const { bumpInkRevision } = await import("../ink/StrokeRev");
const { emptyPage, parsePage, serializePage } = await import("../model/PageData");
const { embedInkDy, shownStrokes } = await import("./EmbedInkLines");
const { measureSpans } = await import("./EmbedInkMeasure");
const { blockEmbedField, dropPlaced, placeDraft, removePlaced } = await import("../blocks/BlockEmbedExtension");
const { newBlockPage } = await import("../blocks/BlockMake");
const { BLOCK_PICTURE_ATTR } = await import("../blocks/BlockPlaceRead");
const { FDoc, FEl } = await import("./tableWidgetDom.testutil");
const { paragraphEl, readOnlyView } = await import("./readOnlyTableDom.testutil");
type InkStroke = import("../ink/Stroke").InkStroke;
type LineLayout = import("./LineAnchor").LineLayout;
type LineSpans = import("./EmbedInkLines").LineSpans;
type BlockLines = import("./EmbedInkLines").BlockLines;
type PageData = import("../model/PageData").PageData;
type ParseResult = import("../model/PageData").ParseResult;

const SIG = { width: 892, fontPx: 26, charWidth: 14 };
const PX = 0.5;
const LINE_PX = 20;
const BLOCK_PX = 160;
const ROW_PX = 24;
const NOTE_ID = "6128f6fb-7e34-43f0-8a01-a8b1e74098b9";
const BLOCK_ID = `${NOTE_ID}.block1`;
const LINES = 8;

function strokeAt(id: string, x: number, y: number): InkStroke {
	const points = [0, 1, 2, 3].map((i) => ({ x: x + i * 4, y: y + 4 + (i % 2) * 2, pressure: 0.5, t: i }));
	return { id, tool: "pen", color: "#111", width: 1, points, bbox: computeBBox(points, 2), createdAt: 1 };
}

const onLine = (n: number): number => ((n - 1) * LINE_PX + 2) / PX - 4;

const overlayPaths = new Set<string>();
afterEach(() => {
	for (const p of overlayPaths) inlineInk.handleDelete(p);
	overlayPaths.clear();
});

function placedWidgets(state: EditorState): { pos: number; widget: { pageId: string } }[] {
	const out: { pos: number; widget: { pageId: string } }[] = [];
	for (const src of state.facet(EditorView.decorations)) {
		if (typeof src === "function") continue;
		for (const it = src.iter(); it.value; it.next()) {
			const spec = it.value.spec as { block?: boolean; widget?: { pageId?: string } };
			if (it.from === it.to && spec.block && typeof spec.widget?.pageId === "string") out.push({ pos: it.from, widget: spec.widget as { pageId: string } });
		}
	}
	return out;
}

interface Surface {
	a: InstanceType<typeof LineAnchors>;
	path: string;
	view: { state: EditorState };
	strokes(): readonly InkStroke[];
	ink(id: string): InkStroke;
	dy(id: string): number;
	shownY(id: string): number;
	effect(effects: StateEffect<unknown>[], px?: number): void;
	measure(px?: number): void;
	type(n: number, text: string): void;
	saved(): string;
	draw(id: string, y: number): InkStroke;
}

async function surface(path: string, ink: InkStroke[], opts: { places?: { pageId: string; from: number }[]; blockPx?: number } = {}): Promise<Surface> {
	overlayPaths.add(path);
	const pageId = `${path}-id`;
	const blockPage: PageData = newBlockPage(BLOCK_ID, { width: 600, rowPx: 24 });
	inlineInk.attachHost({
		readPageId: (p: string) => (p === path ? pageId : null),
		claimId: async () => ({ pageId }),
		loadSidecar: async (): Promise<ParseResult> => {
			const page = emptyPage(pageId);
			page.surface = "inline";
			page.strokes.push(...ink.map((s) => structuredClone(s)));
			return { data: page, recovered: false };
		},
		scheduleSidecar() {},
		scheduleSidecarNow: async () => {},
		notify() {},
	} as never);
	await inlineInk.ensureLoaded(path);
	const places = opts.places ?? [];
	const host = {
		noteFor: (noteId: string) => (noteId === NOTE_ID ? "block-ink.md" : null),
		resolveSvg: (link: string) => link,
		rowPx: () => 24,
		places: { read: () => ({ places, twice: [], unplaced: [] }), picture: () => null, onChange: () => () => {} },
	};
	const field = blockEmbedField(host as never, { peek: () => null, pageOf: (id: string) => (id === BLOCK_ID ? blockPage : null) });
	const extensions: Extension[] = [editorInfoField as unknown as Extension, editorLivePreviewField as unknown as Extension, field];
	const text = [...Array.from({ length: LINES }, (_, i) => `line ${i + 1} words`), ""].join("\n");
	const view = {
		state: EditorState.create({ doc: text, extensions }),
		viewport: { from: 0, to: text.length },
		defaultLineHeight: LINE_PX,
		defaultCharacterWidth: 9,
		scaleY: PX,
		documentTop: 0,
		inView: true,
		requestMeasure: (m: unknown) => void asked.add(m),
		domAtPos: (pos: number) => ({ node: lineEls[view.state.doc.lineAt(pos).number - 1]!, offset: 0 }),
		lineBlockAt: (pos: number) => lineBlock(pos),
		contentDOM: null as unknown as object,
		dom: { ownerDocument: { visibilityState: "visible", defaultView: { setTimeout: vi.fn(() => 1), clearTimeout: () => undefined, requestAnimationFrame: () => 1 } } },
	};
	const widgetPx = new Map<string, number>([[BLOCK_ID, opts.blockPx ?? BLOCK_PX]]);
	const widgetsOn = (n: number) => {
		const from = view.state.doc.line(n).from;
		return placedWidgets(view.state).filter((w) => w.pos === from);
	};
	const blockOn = (n: number) => widgetsOn(n).reduce((h, w) => h + (widgetPx.get(w.widget.pageId) ?? 0), 0);
	const topOf = (n: number) => {
		let t = 0;
		for (let k = 1; k < n; k++) t += LINE_PX + blockOn(k);
		return t;
	};
	const lineBlock = (pos: number) => {
		const doc = view.state.doc, line = doc.lineAt(pos), n = line.number, top = topOf(n), b = blockOn(n);
		if (b === 0) return { from: line.from, to: line.to, top, height: LINE_PX, bottom: top + LINE_PX, type: BlockType.Text };
		let at = top;
		const parts: object[] = widgetsOn(n).map((w) => {
			const h = widgetPx.get(w.widget.pageId) ?? 0, part = { from: line.from, to: line.from, top: at, height: h, bottom: at + h, type: BlockType.WidgetBefore, widget: w.widget };
			at += h;
			return part;
		});
		parts.push({ from: line.from, to: line.to, top: at, height: LINE_PX, bottom: at + LINE_PX, type: BlockType.Text, widget: null });
		return { from: line.from, to: line.to, top, height: b + LINE_PX, bottom: top + b + LINE_PX, type: parts };
	};
	const content = {
		get childNodes() { return lineEls; },
		getBoundingClientRect: () => ({ top: 0, left: 0, width: 900 * PX, height: 4000 * PX, right: 900 * PX, bottom: 4000 * PX }),
		offsetWidth: 900,
		offsetHeight: 4000,
	};
	view.contentDOM = content;
	const lineEls = Array.from({ length: LINES + 8 }, (_, i) => ({
		nodeType: 1,
		parentNode: content,
		classList: { contains: (c: string) => c === "cm-line" },
		getBoundingClientRect: () => {
			const t = topOf(i + 1) + blockOn(i + 1);
			return { top: t, bottom: t + LINE_PX, left: 0, right: 900 * PX, width: 900 * PX, height: LINE_PX };
		},
	}));
	const asked = new Set<unknown>();
	let windowAsked = false;
	const lineWindowMeasure = { key: {}, read: () => null, write: () => void overlay.lineAnchors.closeWindow(path, inlineInk.strokes(path)) };
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	const overlay = Object.create(InkOverlayPlugin.prototype) as any;
	const a = new LineAnchors(() => overlay.lineLayout() as LineLayout | null);
	Object.assign(overlay, {
		filePath: () => path, view, lineAnchorState: a, lineAnchorPassTimer: 0, lineDrawnAt: 0, lineWindowMeasure, lineAnchorsMoved: () => undefined,
		fontZoom: 1, pinchScaleNow: 1, cssScale: PX, contentStyle: undefined, container: undefined,
	});
	a.setSignature(SIG);
	const src = () => inlineInk.strokes(path);
	a.tracks(path, src());
	a.drawn(1, view.state.doc.lines);
	a.drawn(1, view.state.doc.lines, true, true);
	const byId = (id: string) => src().find((s) => s.id === id)!;
	for (const s of src()) if (!s.lineAnchor) a.anchorNew(path, s);
	bumpInkRevision();
	type Tr = { effects?: unknown[] };
	const update = (flags: { heightChanged?: boolean; geometryChanged?: boolean; docChanged?: boolean; selectionSet?: boolean }, trs: Tr[], extra: object = {}): void =>
		overlay.updateLineAnchors({ docChanged: false, viewportChanged: false, heightChanged: false, geometryChanged: false, selectionSet: false, ...flags,
			transactions: trs.map((t) => ({ docChanged: !!flags.docChanged, effects: t.effects ?? [], reconfigured: false })),
			state: view.state, startState: view.state, ...extra });
	const boxRead = () => {
		const reqs = [...asked];
		asked.clear();
		for (const m of reqs) {
			if (m === lineWindowMeasure) windowAsked = true;
			else (m as { read(): unknown; write(v: unknown): void }).write((m as { read(): unknown }).read());
		}
		if (windowAsked) {
			windowAsked = false;
			lineWindowMeasure.write();
		}
	};
	return {
		a, path, view,
		strokes: src,
		ink: byId,
		dy: (id) => a.dyOf(byId(id)),
		shownY: (id) => a.shownOf(byId(id)).bbox.y,
		effect: (effects, px) => {
			if (px !== undefined) widgetPx.set(BLOCK_ID, px);
			const was = view.state;
			view.state = was.update({ effects }).state;
			update(px !== undefined ? { heightChanged: true, geometryChanged: true } : {}, [{ effects }]);
		},
		measure: (px) => {
			if (px !== undefined) widgetPx.set(BLOCK_ID, px);
			update({ heightChanged: true, geometryChanged: true }, []);
			boxRead();
		},
		type: (n, text) => {
			const startState = view.state, at = startState.doc.line(n).from;
			const tr = startState.update({ changes: { from: at, insert: text }, selection: { anchor: at + text.length } });
			view.state = tr.state;
			view.viewport = { from: 0, to: tr.state.doc.length };
			update({ docChanged: true, geometryChanged: true, selectionSet: true }, [{}], { changes: tr.changes, startState });
		},
		saved: () => {
			a.fold();
			const page = emptyPage(pageId);
			page.surface = "inline";
			page.strokes.push(...src());
			return serializePage(page);
		},
		draw: (id, y) => {
			const s = strokeAt(id, 100, y);
			a.anchorNew(path, s);
			inlineInk.commitGesture(path, [s]);
			return byId(id);
		},
	};
}

const insertAt = (o: Surface, n: number): StateEffect<unknown> =>
	placeDraft.of({ pageId: BLOCK_ID, from: o.view.state.doc.line(n).from, page: newBlockPage(BLOCK_ID, { width: 600, rowPx: 24 }), draft: true });

function strokeBytes(saved: string): string {
	const page = parsePage(saved, "x").data;
	return JSON.stringify(page.strokes.map((s) => ({ id: s.id, points: s.points, bbox: s.bbox, lineAnchor: s.lineAnchor })));
}

describe("free note ink below a handwriting block, in the editor", () => {
	it("control (green): the block's widget joins the line it is placed before, and the text below moves down by its height", async () => {
		const o = await surface("stays-premise.md", [strokeAt("ink", 100, onLine(7))]);
		expect({ line: o.ink("ink").lineAnchor?.line, dy: o.dy("ink") }, "premise: the stroke anchors on line 7 and shows no correction").toEqual({ line: 7, dy: 0 });
		o.effect([insertAt(o, 3)], BLOCK_PX);
		const lb = o.view as unknown as { lineBlockAt(pos: number): { top: number } };
		expect(placedWidgets(o.view.state).map((w) => w.widget.pageId), "the field draws the block as a widget of no length").toEqual([BLOCK_ID]);
		expect(lb.lineBlockAt(o.view.state.doc.line(7).from).top, "line 7's text moved down by the block's height").toBe(6 * LINE_PX + BLOCK_PX);
	});

	it("block put in above the ink, its height laid out in the insert's own update: the free stroke on line 7 moves 0, at the insert and at the next measure", async () => {
		const o = await surface("stays-insert.md", [strokeAt("ink", 100, onLine(7))]);
		o.effect([insertAt(o, 3)], BLOCK_PX);
		const atInsert = o.dy("ink");
		o.measure();
		expect([atInsert, o.dy("ink")], `the free stroke on line 7 stays (dy 0); it rode the text down by ${BLOCK_PX / PX}`).toEqual([0, 0]);
	});

	it("block put in above the ink, its height read at the next measure: the free stroke on line 7 moves 0", async () => {
		const o = await surface("stays-insert-late.md", [strokeAt("ink", 100, onLine(7))], { blockPx: 0 });
		o.effect([insertAt(o, 3)]);
		const atInsert = o.dy("ink");
		o.measure(BLOCK_PX);
		expect([atInsert, o.dy("ink")], `the free stroke on line 7 stays (dy 0); it rode the text down by ${BLOCK_PX / PX}`).toEqual([0, 0]);
	});

	it("a block above the ink grows one row as the pen writes near its bottom: the free stroke below moves 0", async () => {
		const o = await surface("stays-grow.md", [strokeAt("ink", 100, onLine(7))]);
		o.effect([insertAt(o, 3)], BLOCK_PX);
		o.measure();
		const before = o.shownY("ink");
		o.measure(BLOCK_PX + ROW_PX);
		expect(o.shownY("ink") - before, `the block grew one row: the free stroke below stays where it was shown; it moved ${ROW_PX / PX}`).toBe(0);
		expect(o.dy("ink")).toBe(0);
	});

	it("a block above the ink shrinks one row as ink in it is erased: the free stroke below moves 0", async () => {
		const o = await surface("stays-shrink.md", [strokeAt("ink", 100, onLine(7))]);
		o.effect([insertAt(o, 3)], BLOCK_PX + ROW_PX);
		o.measure();
		const before = o.shownY("ink");
		o.measure(BLOCK_PX);
		expect(o.shownY("ink") - before, `the block shrank one row: the free stroke below stays; it moved ${-ROW_PX / PX}`).toBe(0);
		expect(o.dy("ink")).toBe(0);
	});

	it("Undo of the insert takes the block out: the free stroke below moves 0", async () => {
		const o = await surface("stays-undo.md", [strokeAt("ink", 100, onLine(7))]);
		const drawnAt = o.shownY("ink");
		o.effect([insertAt(o, 3)], BLOCK_PX);
		o.measure();
		const shown = o.shownY("ink");
		o.effect([dropPlaced.of(BLOCK_ID)]);
		o.measure();
		expect(placedWidgets(o.view.state), "premise: the undo took the block out").toEqual([]);
		expect([shown - drawnAt, o.shownY("ink") - shown], "[move at the insert, move at its undo]: the stroke stays where it was drawn").toEqual([0, 0]);
		expect(o.dy("ink")).toBe(0);
	});

	it("binning the block takes it out: the free stroke below moves 0", async () => {
		const o = await surface("stays-bin.md", [strokeAt("ink", 100, onLine(7))]);
		const drawnAt = o.shownY("ink");
		o.effect([insertAt(o, 3)], BLOCK_PX);
		o.measure();
		const shown = o.shownY("ink");
		o.effect([removePlaced.of(BLOCK_ID)]);
		o.measure();
		expect(placedWidgets(o.view.state), "premise: the bin took the block out").toEqual([]);
		expect([shown - drawnAt, o.shownY("ink") - shown], "[move at the insert, move at the bin]: the stroke stays where it was drawn").toEqual([0, 0]);
	});

	it("after a reopen, the ink shows where it was before the block went in", async () => {
		const o = await surface("stays-reopen.md", [strokeAt("ink", 100, onLine(7))]);
		const drawnAt = o.shownY("ink");
		o.effect([insertAt(o, 3)], BLOCK_PX);
		o.measure();
		o.measure(BLOCK_PX + ROW_PX);
		const saved = parsePage(o.saved(), "x").data.strokes;
		const r = await surface("stays-reopened.md", saved, { places: [{ pageId: BLOCK_ID, from: o.view.state.doc.line(3).from }], blockPx: BLOCK_PX + ROW_PX });
		expect(placedWidgets(r.view.state).map((w) => w.widget.pageId), "premise: the reopened note draws the block from its saved place").toEqual([BLOCK_ID]);
		r.measure();
		expect([r.dy("ink"), r.shownY("ink") - drawnAt], "the reopened stroke shows where it was drawn, the block above it").toEqual([0, 0]);
	});

	it("the ink on the block's own line and the ink below it keep their distance, through the insert, the measure and the line box read", async () => {
		const o = await surface("stays-own-line.md", [strokeAt("own", 100, onLine(3)), strokeAt("below", 300, onLine(7))]);
		const gap = o.shownY("below") - o.shownY("own");
		const seen: number[][] = [];
		o.effect([insertAt(o, 3)], BLOCK_PX);
		seen.push([o.dy("own"), o.dy("below"), o.shownY("below") - o.shownY("own") - gap]);
		o.measure();
		seen.push([o.dy("own"), o.dy("below"), o.shownY("below") - o.shownY("own") - gap]);
		o.measure(BLOCK_PX + ROW_PX);
		seen.push([o.dy("own"), o.dy("below"), o.shownY("below") - o.shownY("own") - gap]);
		expect(seen, "[own line dy, line 7 dy, change in their distance] at the insert, its measure and a growth: all 0").toEqual([[0, 0, 0], [0, 0, 0], [0, 0, 0]]);
	});

	it("ink drawn on line 7's words after the block went in above anchors on line 7, and stays put when the block grows", async () => {
		const o = await surface("stays-drawn-after.md", [strokeAt("ink", 100, onLine(7))]);
		o.effect([insertAt(o, 3)], BLOCK_PX);
		o.measure();
		const s = o.draw("late", onLine(7) + BLOCK_PX / PX);
		expect(s.lineAnchor?.line, "the stroke drawn on line 7's words below the block names line 7").toBe(7);
		const before = o.shownY("late");
		o.measure(BLOCK_PX + ROW_PX);
		expect(o.shownY("late") - before, "the block grew: the stroke drawn below it stays").toBe(0);
	});

	it("control (green): a line typed above the ink moves no ink, and its anchor keeps its words", async () => {
		const o = await surface("stays-typed-above.md", [strokeAt("ink", 100, onLine(7))]);
		o.type(3, "a new line\n");
		o.measure();
		o.saved();
		expect([o.dy("ink"), o.ink("ink").lineAnchor?.line], "typing above: the stroke stays where it was drawn, its anchor on its words' line, now 8").toEqual([0, 8]);
	});

	it("with the block in, lines typed above it, under it and on the line of ink drawn below it: the ink keeps its place, and its anchor its line as with no block", async () => {
		const seen: { line?: number; moved: number }[][] = [];
		for (const block of [false, true]) {
			const s = await surface(`stays-typed-${block ? "block" : "plain"}.md`, []);
			if (block) s.effect([insertAt(s, 3)], BLOCK_PX);
			s.measure();
			s.draw("ink", onLine(7) + (block ? BLOCK_PX / PX : 0));
			const before = s.shownY("ink"), out: { line?: number; moved: number }[] = [];
			for (const [n, text] of [[2, "above\n"], [6, "under\n"], [9, "on its line\n"]] as const) {
				s.type(n, text);
				s.measure();
				s.saved();
				out.push({ line: s.ink("ink").lineAnchor?.line, moved: s.shownY("ink") - before });
			}
			seen.push(out);
		}
		expect(seen[0]!.map((r) => r.line), "premise: with no block the anchor keeps its words' line").toEqual([8, 9, 10]);
		expect(seen[1], "[its line, its move] after each line typed, the block above, as with none").toEqual(seen[0]);
		expect(seen[1]!.map((r) => r.moved), "no move").toEqual([0, 0, 0]);
	});

	it("saved points and bbox unchanged: the note's page bytes are the same through insert, measure, growth, shrink, undo and bin", async () => {
		const o = await surface("stays-bytes.md", [strokeAt("own", 100, onLine(3)), strokeAt("below", 300, onLine(7))]);
		const before = strokeBytes(o.saved());
		const after: string[] = [];
		o.effect([insertAt(o, 3)], BLOCK_PX);
		o.measure();
		after.push(strokeBytes(o.saved()));
		o.measure(BLOCK_PX + ROW_PX);
		after.push(strokeBytes(o.saved()));
		o.measure(BLOCK_PX);
		after.push(strokeBytes(o.saved()));
		o.effect([dropPlaced.of(BLOCK_ID)]);
		o.measure();
		after.push(strokeBytes(o.saved()));
		o.effect([insertAt(o, 3)], BLOCK_PX);
		o.measure();
		o.effect([removePlaced.of(BLOCK_ID)]);
		o.measure();
		after.push(strokeBytes(o.saved()));
		expect(after.every((b) => b === before), "every save writes the strokes as before the block went in").toBe(true);
	});
});

describe("free note ink below a placed block's picture, in Reading view, print and export", () => {
	const ROW = 40, PIC = 200;
	const lines = Array.from({ length: 12 }, (_, i) => `line ${i + 1} words`);
	function drawnOn(n: number, id = "s"): InkStroke {
		const doc = { lines: lines.length, line: (k: number) => ({ text: lines[k - 1]! }) };
		const layout: LineLayout = { lines: doc.lines, lineText: (k) => doc.line(k).text, lineTop: (k) => (k - 1) * ROW, pxPerWorld: 1 };
		const a = new LineAnchors(() => layout);
		a.setSignature(SIG);
		const s = strokeAt(id, 10, ROW * (n - 1) + 3);
		a.anchorNew("rv.md", s);
		a.tracks("rv.md", [s]);
		a.fold();
		expect(s.lineAnchor?.line, `premise: anchored on line ${n}`).toBe(n);
		a.detached();
		return s;
	}
	const spans = (picOnLine: number | null): LineSpans => {
		const tops: number[] = [];
		let t = 0;
		for (let i = 0; i < lines.length; i++) {
			tops.push(t);
			t += ROW + (picOnLine !== null && i === picOnLine - 1 ? PIC : 0);
		}
		const blocks: BlockLines[] = lines.map((_, i) => ({ lineStart: i, lineEnd: i, box: () => ({ top: tops[i]!, height: ROW + (picOnLine !== null && i === picOnLine - 1 ? PIC : 0), ...(picOnLine !== null && i === picOnLine - 1 ? { textTop: tops[i]! + PIC } : {}) }), lineHeight: () => ROW }));
		const out: LineSpans = { lines, blocks, skip: [] };
		if (picOnLine !== null) {
			const at = tops[picOnLine - 1]!;
			out.placed = [{ line: picOnLine - 1, height: () => PIC, picture: () => ({ top: at, height: PIC, gap: picOnLine - 1, push: PIC, lead: 0 }) }];
		}
		return out;
	};
	it("control (green): no block, the stroke is drawn where it was drawn", () => {
		expect(embedInkDy(drawnOn(7), spans(null), 1, SIG)).toBe(0);
	});
	it("a block placed in line 3's section: the free stroke on line 7 is drawn where it was drawn", () => {
		expect(embedInkDy(drawnOn(7), spans(3), 1, SIG), `the picture in section 3 moved the stroke on line 7 down by ${PIC}`).toBe(0);
	});

	function viewWithPicture(kind: "reading" | "embed" | "print", picOnLine: number | null) {
		const doc = new FDoc();
		const sections = lines.map((text, i) => {
			const own = picOnLine !== null && i === picOnLine - 1 ? PIC : 0, under = picOnLine !== null && i > picOnLine - 1 ? PIC : 0;
			const top = i * ROW + under;
			return { lineStart: i, lineEnd: i, type: "paragraph", el: paragraphEl(doc, text, 0, top + own, ROW, 10, 20), top, height: ROW + own };
		});
		const v = readOnlyView(doc, kind, lines, sections);
		if (picOnLine !== null) {
			const block = v.blocks[picOnLine - 1]!, s = sections[picOnLine - 1]!;
			const holder = new FEl("div", "handwriting-block-picture", doc);
			holder.attrs[BLOCK_PICTURE_ATTR] = BLOCK_ID;
			holder.rect = { left: 0, top: s.top, right: 600, bottom: s.top + PIC, width: 600, height: PIC, x: 0, y: s.top };
			holder.parentNode = block;
			block.childNodes.unshift(holder);
		}
		return v;
	}
	for (const kind of ["reading", "embed", "print"] as const) {
		it(`${kind}: control (green): no block, the free strokes on lines 3 and 7 are drawn where they were drawn`, () => {
			const v = viewWithPicture(kind, null);
			const s = [drawnOn(3, "own"), drawnOn(7, "below")];
			const shown = shownStrokes(s, measureSpans(v.root, v.held), 1, SIG);
			expect(shown.map((t) => t.bbox.y - s.find((u) => u.id === t.id)!.bbox.y)).toEqual([0, 0]);
		});
		it(`${kind}: the block's picture in line 3's section: the free strokes on lines 3 and 7 are drawn where they were drawn`, () => {
			const v = viewWithPicture(kind, 3);
			const s = [drawnOn(3, "own"), drawnOn(7, "below")];
			const shown = shownStrokes(s, measureSpans(v.root, v.held), 1, SIG);
			expect(shown.map((t) => t.bbox.y - s.find((u) => u.id === t.id)!.bbox.y), `[line 3, line 7] moved by the picture's ${PIC} px`).toEqual([0, 0]);
		});
	}
});

describe("premise: the block field draws a placed block as a block widget of no length, before its line", () => {
	it("one widget, at the line start, with the block's page id", async () => {
		const o = await surface("stays-field.md", []);
		o.effect([insertAt(o, 3)], BLOCK_PX);
		expect(placedWidgets(o.view.state)).toEqual([{ pos: o.view.state.doc.line(3).from, widget: expect.objectContaining({ pageId: BLOCK_ID }) }]);
	});
});
