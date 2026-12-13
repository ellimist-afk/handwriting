/**
 * A draw's undo still takes the stroke after every change that is no edit of it: the page id write's ink hold, text typed
 * above, the 300 ms line anchor pass, a zoom, a pane resize, the canvas switched, an Attach and its undo. Rigs: a mounted
 * overlay with the editor's history (openMixRig); one source-mode editor whose update is the overlay's own (as in
 * PageIdWriteKeepsInk); the lasso Attach rig of InkOverlayAttachLasso.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EditorState, Text, Transaction, type SelectionRange, type StateCommand, type TransactionSpec } from "@codemirror/state";
import { history, redo, undo } from "@codemirror/commands";
import type { EditorView, ViewUpdate } from "@codemirror/view";
import { InkOverlayPlugin, inlineInk, instances, setScrollExpansionEnabled } from "./InkOverlay";
import { inkHistorySupport, invertInkOp, type InkOp } from "./InkHistory";
import * as reload from "./InkOverlayReload";
import type { InlineInkHost } from "./InlineInkStore";
import { claimMarkdown } from "./InlineClaim";
import { LineAnchors, type LineLayout } from "./LineAnchor";
import { targetAt, type AttachmentRecord } from "./InkAttachments";
import { openMixRig, type MixRig } from "./overlayRig.testutil";
import { SelectionModel } from "../objects/SelectionModel";
import { StrokeBuilder } from "../ink/StrokeBuilder";
import { DEFAULT_PEN } from "../ink/PenStyle";
import { emptyPage, type PageData, type ParseResult } from "../model/PageData";
import { computeBBox, type InkStroke } from "../ink/Stroke";

// ---- a mounted overlay with the editor's history

async function drawnOnMix(): Promise<MixRig> {
	const rig = await openMixRig([]);
	const b = new StrokeBuilder("pen", "#123456", DEFAULT_PEN.baseWidth);
	b.start(0);
	[[100.123, 100.456], [140.789, 120.321], [180.654, 110.987]].forEach(([x, y], i) => b.add(x!, y!, 0.5, i * 8));
	rig.mix.lift(b);
	expect(inlineInk.strokes(rig.path), "premise: the stroke landed").toHaveLength(1);
	expect(rig.mix.written, "premise: one ink step").toBe(1);
	return rig;
}

function undoTakesIt(rig: MixRig) {
	expect(rig.mix.undo(), "the undo took a step").toBe(true);
	expect(inlineInk.strokes(rig.path).map((s) => s.id), "the drawn stroke is gone").toEqual([]);
}

describe("a mounted overlay: the draw's undo after a change that is no edit of the stroke", () => {
	afterEach(() => setScrollExpansionEnabled(false));

	it("a zoom in: the undo of the draw takes the stroke", async () => {
		const rig = await drawnOnMix();
		expect(rig.mix.zoomTap(1), "premise: zoomed").toBe(true);
		await rig.mix.wait(400);
		undoTakesIt(rig);
	});

	it("a zoom in and back out: the undo of the draw takes the stroke", async () => {
		const rig = await drawnOnMix();
		expect(rig.mix.zoomTap(1), "premise: zoomed").toBe(true);
		await rig.mix.wait(200);
		expect(rig.mix.zoomTap(-1), "premise: zoomed back").toBe(true);
		await rig.mix.wait(400);
		undoTakesIt(rig);
	});

	it("the line anchor pass 300 ms after the pen: the undo of the draw takes the stroke", async () => {
		const rig = await drawnOnMix();
		await rig.mix.wait(1000);
		undoTakesIt(rig);
	});

	it("a pane resize: the undo of the draw takes the stroke", async () => {
		const rig = await drawnOnMix();
		const dom = (rig.overlay as unknown as { view: { dom: { clientWidth: number; parentElement: { clientWidth: number } } } }).view.dom;
		dom.clientWidth = 500;
		dom.parentElement.clientWidth = 500;
		(rig.overlay as unknown as { handleResize(): void }).handleResize();
		await rig.mix.wait(400);
		undoTakesIt(rig);
	});

	it("a second stroke drawn: the first stays the very stroke its draw step holds, and two undos take both", async () => {
		const rig = await drawnOnMix();
		const first = inlineInk.strokes(rig.path)[0]!;
		const b = new StrokeBuilder("pen", "#123456", DEFAULT_PEN.baseWidth);
		b.start(0);
		[[100.5, 300.5], [140.5, 320.5], [180.5, 310.5]].forEach(([x, y], i) => b.add(x!, y!, 0.5, i * 8));
		rig.mix.lift(b);
		expect(rig.mix.written, "premise: two ink steps").toBe(2);
		const now = inlineInk.strokes(rig.path);
		expect(now.map((s) => s.id), "two strokes, two ids").toHaveLength(2);
		expect(new Set(now.map((s) => s.id)).size, "the second lift's stroke has an id of its own").toBe(2);
		expect(now.find((s) => s.id === first.id), "the second lift left the first stroke's object in place").toBe(first);
		expect(rig.mix.undo(), "the second draw undone").toBe(true);
		undoTakesIt(rig);
	});

	it("the canvas switched on: the undo of the draw takes the stroke", async () => {
		const rig = await drawnOnMix();
		setScrollExpansionEnabled(true);
		(rig.overlay as unknown as { applyCanvasMode(): void }).applyCanvasMode();
		await rig.mix.wait(400);
		undoTakesIt(rig);
	});
});

// ---- one source-mode editor whose update is the overlay's own

const PATH = "history-remove-guard.md";
const ROW = 24.26;
const BOX = 100, VIEW_H = 800, VIEW_W = 1000, LEFT = 40;
const DOC = Array.from({ length: 200 }, (_, i) => `line ${i + 1} of the note`).join("\n");
const LINE = 50;

let claims: string[] = [];

function stroke(id: string, y: number): InkStroke {
	return { id, tool: "pen", color: "#000000", width: 2, createdAt: 0,
		points: [{ x: 60, y, pressure: 0.5, t: 0 }, { x: 120, y, pressure: 0.5, t: 8 }], bbox: { x: 60, y, width: 60, height: 1 } };
}

function editorDom() {
	const doc = {};
	const sourceView = { ownerDocument: doc, querySelector: (sel: string) => (sel === ".cm-editor" ? dom : null) };
	const dom: Record<string, unknown> = {
		ownerDocument: doc,
		parentElement: { closest: () => null },
		closest: (sel: string) => (sel === ".markdown-source-view" ? sourceView : null),
		contains: () => true,
	};
	return dom;
}

/** One open editor of the note, source mode, its history under the overlay: one row per line. */
function pane() {
	let state = EditorState.create({ doc: DOC, extensions: [history(), inkHistorySupport()] });
	const screen = { scrollTop: 40 * ROW, updateState: 0 };
	const measures: { read: () => unknown; write?: (measured: unknown) => void }[] = [];
	const docTop = () => BOX - screen.scrollTop;
	const lineTop = (n: number) => Math.max(n - 1, 0) * ROW;
	const screenTop = (pos: number) => docTop() + lineTop(state.doc.lineAt(pos).number);
	const rect = (pos: number) => { const top = screenTop(pos); return { top, bottom: top + ROW, left: LEFT, right: LEFT + 1, width: 1, height: ROW }; };
	const posAt = (y: number) => state.doc.line(Math.min(Math.max(Math.floor((y - docTop()) / ROW) + 1, 1), state.doc.lines)).from;
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	const overlay = Object.create(InkOverlayPlugin.prototype) as any;
	const view = {
		dom: editorDom(),
		plugin: () => overlay,
		get state() { return state; },
		get updateState() { return screen.updateState; },
		get documentTop() { return docTop(); },
		lineWrapping: true,
		scrollDOM: {
			get scrollTop() { return screen.scrollTop; }, set scrollTop(v: number) { screen.scrollTop = Math.max(0, v); },
			scrollLeft: 0, clientHeight: VIEW_H, clientWidth: VIEW_W, offsetHeight: VIEW_H, offsetWidth: VIEW_W,
			getBoundingClientRect: () => ({ top: BOX, left: 0, width: VIEW_W, height: VIEW_H }),
		},
		contentDOM: { getBoundingClientRect: () => ({ top: docTop(), left: LEFT }), contains: () => true },
		posAtCoords: (c: { x: number; y: number }) => posAt(c.y),
		coordsAtPos: (pos: number) => rect(pos),
		domAtPos: (pos: number) => ({ node: { nodeType: 3, length: 1, nodeValue: "l", ownerDocument: { createRange: () => ({ setStart() {}, setEnd() {}, getClientRects: () => [rect(pos)] }) } }, offset: 0 }),
		requestMeasure: (request?: { read: () => unknown; write?: (measured: unknown) => void }) => { if (request) measures.push(request); },
		dispatch: (input: Transaction | TransactionSpec) => {
			const tr = input instanceof Transaction ? input : state.update(input);
			const startState = state;
			state = tr.state;
			screen.updateState = 2;
			try {
				overlay.update({ view, state, startState, transactions: [tr], docChanged: tr.docChanged, changes: tr.changes, geometryChanged: false, viewportChanged: false, heightChanged: false } as unknown as ViewUpdate);
			} finally { screen.updateState = 0; }
			for (const m of measures.splice(0)) { const measured = m.read(); m.write?.(measured); }
			for (const e of tr.effects) {
				const t = e.value as { range?: SelectionRange; yMargin?: number; isSnapshot?: boolean } | null;
				if (!t || typeof t !== "object" || !t.range || t.yMargin === undefined || !("isSnapshot" in t)) continue;
				if (reload.scrollClaimText(view as unknown as EditorView, t.range, t)) continue;
				view.scrollDOM.scrollTop = lineTop(state.doc.lineAt(t.range.head).number) - t.yMargin;
			}
		},
	};
	Object.assign(overlay, {
		view, container: { getBoundingClientRect: () => ({ top: BOX, left: 0, width: VIEW_W, height: VIEW_H }) } as object | null,
		panAnchorHold: null, bouncedHold: null, lastPath: PATH, lastFile: null, destroyed: false,
		filePath: () => PATH, currentFile: () => null, selection: new SelectionModel(), router: { isStroking: false },
		fontZoom: 1, cssScale: 1, scale: 1,
		scheduleRepaint() {}, redrawSelectionUI() {}, clearSpaceFeedback() {}, updateLineAnchors() {},
		retirePanSettle: vi.fn(),
		mount() { if (!this.container) this.container = {}; },
		unmount() { this.container = null; },
	});
	instances.add(overlay);
	const run = (c: StateCommand) => c({ state, dispatch: (tr: Transaction) => view.dispatch(tr) });
	return {
		overlay,
		lineTop,
		doc: () => state.doc,
		undo: () => run(undo),
		redo: () => run(redo),
		/** The pen's lift: the stroke in the store, then its add step. */
		draw(s: InkStroke) {
			inlineInk.commit(PATH, s);
			overlay.dispatchInk({ type: "add", path: PATH, strokes: [s] });
		},
		/** Obsidian's reload after the page id write, one range replaced from the start; not a step of this editor's history. */
		writeLands(id: string) {
			const old = state.doc.toString();
			view.dispatch({ changes: { from: 0, to: old.length, insert: claimMarkdown(old, id).content }, userEvent: "set",
				annotations: Transaction.addToHistory.of(false) });
		},
		/** A line typed at the top of the note, as one step of this editor's history. */
		typeAbove(text: string) {
			view.dispatch({ changes: { from: 0, insert: text + "\n" }, userEvent: "input.type" });
		},
	};
}

const strokesNow = () => inlineInk.strokes(PATH);
const flush = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); };

describe("one editor, its own update: the draw's undo after a change that is no edit of the stroke", () => {
	beforeEach(() => {
		vi.stubGlobal("window", globalThis);
		vi.stubGlobal("requestAnimationFrame", () => 0);
		claims = [];
		inlineInk.attachHost({
			readPageId: () => null,
			claimId: (_path, id) => {
				claims.push(id);
				return new Promise(() => undefined);
			},
			loadSidecar: async (pageId): Promise<ParseResult> => {
				const page = emptyPage(pageId);
				page.surface = "inline";
				return { data: page, recovered: false };
			},
			scheduleSidecar(_id: string, _page: PageData) {},
			notify() {},
		});
	});
	afterEach(() => {
		instances.clear();
		inlineInk.handleDelete(PATH);
		(inlineInk as unknown as { host: InlineInkHost | null }).host = null;
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});

	it("the first stroke on a new note, held on screen through the page id write: the undo of the draw takes it", async () => {
		const e = pane();
		await inlineInk.ensureLoaded(PATH);
		e.draw(stroke("s1", e.lineTop(LINE) + 23.6));
		const before = strokesNow()[0]!.points[0]!.y;
		expect(claims, "premise: the store claimed the note's id").toHaveLength(1);
		e.writeLands(claims[0]!);
		await flush();
		expect(strokesNow()[0]!.points[0]!.y, "premise: the hold moved the stored stroke").not.toBe(before);
		expect(e.undo(), "the undo took a step").toBe(true);
		expect(strokesNow().map((s) => s.id)).toEqual([]);
	});

	it("the first stroke on a new note, part erased before the page id write lands, held through it: the undo of the erase puts the stroke back where its pieces were held to, and the redo puts the pieces back there, once", async () => {
		const e = pane();
		await inlineInk.ensureLoaded(PATH);
		const s1 = stroke("s1", e.lineTop(LINE) + 23.6);
		e.draw(s1);
		expect(claims, "premise: the store claimed the note's id").toHaveLength(1);
		const y = s1.points[0]!.y;
		const piece = (id: string, x0: number, x1: number): InkStroke => ({ ...s1, id,
			points: [{ x: x0, y, pressure: 0.5, t: 0 }, { x: x1, y, pressure: 0.5, t: 8 }], bbox: { x: x0, y, width: x1 - x0, height: 1 } });
		const pieces = [piece("p1", 60, 80), piece("p2", 100, 120)];
		inlineInk.takeLive(PATH, ["s1"]);
		inlineInk.applyAddLive(PATH, pieces, [0, 1]);
		e.overlay.dispatchInk({ type: "replace", path: PATH, removed: [s1], removedAt: [0], inserted: pieces, insertedAt: [0, 1] });
		e.writeLands(claims[0]!);
		await flush();
		const held = strokesNow()[0]!.points[0]!.y;
		expect(held, "premise: the hold moved the pieces").not.toBe(y);
		expect(e.undo(), "the undo took a step").toBe(true);
		expect(strokesNow().map((s) => s.id)).toEqual(["s1"]);
		expect(strokesNow()[0]!.points.map((p) => p.y), "the stroke stands where its pieces were held to").toEqual([held, held]);
		expect(e.redo(), "the redo took a step").toBe(true);
		expect(strokesNow().map((s) => s.id)).toEqual(["p1", "p2"]);
		expect(strokesNow().flatMap((s) => s.points.map((p) => p.y)), "the pieces stand where the hold put them").toEqual([held, held, held, held]);
	});

	it("text typed above the stroke, that typing undone: the next undo takes the stroke", async () => {
		const e = pane();
		await inlineInk.ensureLoaded(PATH);
		e.draw(stroke("s1", e.lineTop(LINE) + 3.3));
		e.typeAbove("a new first line");
		await flush();
		expect(e.doc().line(1).text, "premise: typed").toBe("a new first line");
		expect(e.undo(), "the typing undone").toBe(true);
		expect(e.undo(), "the draw undone").toBe(true);
		expect(strokesNow().map((s) => s.id)).toEqual([]);
	});
});

// ---- the lasso Attach rig: an Attach that settles the drawn stroke, and the Attach's undo

const ALINES = 40;
const adoc = Text.of(Array.from({ length: ALINES }, (_, i) => `line ${i + 1} words`));
const SIG = { width: 892, fontPx: 26, charWidth: 14 };

function strokeAt(id: string, x: number, y: number): InkStroke {
	const points = [0, 1, 2, 3].map((i) => ({ x: x + i * 4, y: y + 4 + (i % 2) * 2, pressure: 0.5, t: i }));
	return { id, tool: "pen", color: "#111", width: 1, points, bbox: computeBBox(points, 2), createdAt: 1 };
}

function attachRig(path: string) {
	const ADOC = adoc.toString(), word = "line 3 words", from = ADOC.indexOf(word);
	const record: AttachmentRecord = { v: 1, id: "att-1", strokeIds: ["s1", "s2"], target: targetAt(ADOC, from, from + word.length, "range"),
		ref: { x: 0, y: 80 }, layout: { width: 892, font: 26 }, probe: { id: "s1", x: 10, y: 89 } };
	const rec = inlineInk.record(path);
	rec.pageId = `page-${path}`;
	rec.basePage = { ...emptyPage(rec.pageId), attachments: [record] };
	rec.strokes = [strokeAt("s1", 10, 85), strokeAt("s2", 40, 90), strokeAt("free", 10, 205)];
	Object.defineProperty(inlineInk, "persist", { value: () => {}, configurable: true });
	const layout = (): LineLayout => ({ lines: adoc.lines, lineText: (n) => adoc.line(n).text, lineTop: (n) => (n - 1) * 40, pxPerWorld: 1 });
	const anchors = new LineAnchors(layout);
	anchors.setSignature(SIG);
	anchors.drawn(1, ALINES);
	anchors.drawn(1, ALINES, true, true);
	anchors.follow.setList(inlineInk.attachments(path));
	anchors.follow.measure({ inView: () => true, refAt: () => ({ x: 6, y: 92 }), blockTop: () => 80 });
	const sent: TransactionSpec[] = [];
	const selection = new SelectionModel();
	const overlay = Object.create(InkOverlayPlugin.prototype) as InkOverlayPlugin;
	Object.assign(overlay, {
		pinchRefScale: null, pinchPreview: false,
		lineAnchorState: anchors,
		view: {
			scaleY: 1,
			state: { doc: adoc },
			viewport: { from: 0, to: adoc.length },
			// The line-anchor pass timer is never let fire here.
			dom: { ownerDocument: { defaultView: { setTimeout: () => 1, clearTimeout() {}, requestAnimationFrame: () => 1, cancelAnimationFrame() {} } } },
			lineBlockAt: () => ({ top: 80, bottom: 120 }),
			lineBlockAtHeight: (h: number) => {
				const line = adoc.line(Math.min(ALINES, Math.floor(h / 40) + 1));
				return { from: line.from, to: line.to, top: (line.number - 1) * 40, bottom: line.number * 40 };
			},
			requestMeasure: (req: { read: () => unknown; write: (m: unknown) => void }) => req.write(req.read()),
			dispatch: (spec: TransactionSpec) => sent.push(spec),
		},
		fontZoom: 1,
		followRefAt: () => ({ x: 3, y: 200 }),
		filePath: () => path,
		strokesHere: () => anchors.strokesFor(path, inlineInk.strokes(path)),
		endLiveGestureForHistory: () => {},
		scheduleRepaint: () => {},
		repaintPath: () => {},
		redrawSelectionUI: () => {},
		lineAnchorsMoved: () => {},
		currentIndexes: () => [],
		frontierCache: { invalidate: () => {} },
		spaceSnapshot: null,
		selection,
	});
	const ops = (spec: TransactionSpec): InkOp[] => [spec.effects ?? []].flat().map((e) => (e as { value: InkOp }).value);
	/** Undo of the step `sent[i]`: its ops inverted, last first, as the history's inverse applies them. */
	const undoStep = (i: number) => { for (const op of ops(sent[i]!).map(invertInkOp).reverse()) overlay.applyInkOp(op, false); };
	return { overlay, sent, selection, undoStep, path };
}

describe("an Attach that settles the drawn stroke, and its undo", () => {
	beforeEach(() => vi.stubGlobal("window", globalThis));
	afterEach(() => vi.unstubAllGlobals());

	it("a group member drawn here, then Attach of free ink with its group (the members settle), that Attach undone: the undo of the draw takes the member", async () => {
		const { overlay, sent, selection, undoStep, path } = attachRig("history-remove-attach.md");
		const s2 = inlineInk.strokes(path).find((s) => s.id === "s2")!;
		overlay.dispatchInk({ type: "add", path, strokes: [s2] });
		const drawnAt = s2.points[0]!.x;
		selection.selectExactly(["s1", "free"]);
		expect(overlay.attachSelected(), "premise: attached").toBe(true);
		await Promise.resolve();
		expect(sent, "premise: the draw's step and the Attach's").toHaveLength(2);
		expect(inlineInk.strokes(path).find((s) => s.id === "s2")!.points[0]!.x, "premise: the Attach settled the member").not.toBe(drawnAt);
		undoStep(1);
		undoStep(0);
		expect(inlineInk.strokes(path).map((s) => s.id).sort()).toEqual(["free", "s1"]);
		inlineInk.handleDelete(path);
	});
});
