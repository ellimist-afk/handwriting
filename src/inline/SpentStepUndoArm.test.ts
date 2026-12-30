import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EditorState, StateEffect, Transaction, type StateCommand, type TransactionSpec } from "@codemirror/state";
import { EditorView, type ViewUpdate } from "@codemirror/view";
import { history, isolateHistory, redo, redoDepth, undo, undoDepth } from "@codemirror/commands";
import { InkOverlayPlugin, inlineInk } from "./InkOverlay";
import { inkApplied, inkEffect, inkHistorySupport, type InkOp, type InkRevealSource } from "./InkHistory";
import type { InlineInkHost } from "./InlineInkStore";
import type { StrokeShape } from "./LassoTransform";
import { removeSelectedInlineStrokes } from "./InlineSelectionDelete";
import { LineAnchors } from "./LineAnchor";
import { SelectionModel } from "../objects/SelectionModel";
import { emptyPage, type PageData, type ParseResult } from "../model/PageData";
import type { InkStroke } from "../ink/Stroke";

let serial = 0;
const paths = new Set<string>();
beforeEach(() => {
	vi.stubGlobal("window", globalThis);
	(inlineInk as unknown as { host: InlineInkHost | null }).host = null;
});
afterEach(() => {
	vi.restoreAllMocks();
	for (const p of paths) inlineInk.handleDelete(p);
	paths.clear();
	(inlineInk as unknown as { host: InlineInkHost | null }).host = null;
	vi.unstubAllGlobals();
});

function mk(id: string, x: number, y = 0): InkStroke {
	return { id, tool: "pen", color: "#000000", width: 2, createdAt: 0,
		points: [{ x, y, pressure: 0.5, t: 0 }, { x: x + 10, y: y + 10, pressure: 0.5, t: 8 }],
		bbox: { x, y, width: 10, height: 10 } };
}
const shown = (s: readonly InkStroke[]) =>
	JSON.stringify(s.map((x) => ({ id: x.id, tool: x.tool, color: x.color, width: x.width, points: x.points })));
const firstPoints = (s: readonly InkStroke[]) => s.map((x) => `${x.id} ${x.points[0]!.x},${x.points[0]!.y}`);
const ids = (s: readonly InkStroke[]) => s.map((x) => x.id);
const inlinePage = (id: string, strokes: InkStroke[]): PageData => {
	const p = emptyPage(id);
	p.surface = "inline";
	p.strokes = strokes;
	return p;
};
function scaled(s: InkStroke, factor: number): StrokeShape {
	const points = s.points.map((p) => ({ ...p, x: factor * p.x, y: factor * p.y }));
	const xs = points.map((p) => p.x), ys = points.map((p) => p.y);
	const x0 = Math.min(...xs), y0 = Math.min(...ys);
	return { points, width: s.width, bbox: { x: x0, y: y0, width: Math.max(...xs) - x0, height: Math.max(...ys) - y0 } };
}

async function rig() {
	const path = `spent-step-arm-${++serial}.md`;
	paths.add(path);
	const pageId = `spent-step-arm-id-${serial}`;
	let incoming: PageData | null = null;
	inlineInk.attachHost({
		readPageId: (p) => (p === path ? pageId : null),
		claimId: async () => ({ pageId }),
		loadSidecar: async (): Promise<ParseResult> => ({ data: inlinePage(pageId, []), recovered: false }),
		scheduleSidecar() {},
		prepareExternalAdoption: async () => ({ kind: "prepared", prepared: {
			pageId, data: incoming!, reused: false, mtime: 1, stamp: "s" } as never }),
		acceptExternalAdoption() {},
		notify() {},
	});
	await inlineInk.ensureLoaded(path);
	const scrollDOM = { scrollLeft: 0, scrollTop: 0, offsetWidth: 500, clientLeft: 0, clientTop: 0, clientWidth: 500, clientHeight: 500,
		getBoundingClientRect: () => ({ left: 0, top: 0, width: 500, height: 500 }) };
	const source: InkRevealSource = {
		surface: { camera: { snapshot: { x: 0, y: 0, zoom: 1 } }, lastSyncRectLeft: 0, lastSyncRectTop: 0, cssScale: 1 },
		strokes: (p) => inlineInk.strokes(p),
	};
	const snapshot = StateEffect.define<number>();
	let snapshots = 0;
	let state = EditorState.create({ doc: "note", extensions: [history(), inkHistorySupport(() => source)] });
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	const overlay = Object.create(InkOverlayPlugin.prototype) as any;
	Object.assign(overlay, { filePath: () => path, selection: new SelectionModel(), lineAnchorState: new LineAnchors(() => null),
		scheduleRepaint() {}, repaintPath() {}, redrawSelectionUI() {}, retakeLineAnchors() {}, ownsMarkdownEditorRoot: () => false });
	Object.defineProperty(overlay, "winRef", { value: globalThis });
	function dispatch(input: Transaction | TransactionSpec): void {
		const tr = input instanceof Transaction ? input : state.update(input);
		const startState = state;
		state = tr.state;
		const update = { view, startState, state, transactions: [tr] } as unknown as ViewUpdate;
		overlay.updateInner(update);
		for (const listener of state.facet(EditorView.updateListener)) listener(update);
	}
	const view = { get state() { return state; }, dispatch, scrollDOM, scrollSnapshot: () => snapshot.of(++snapshots), requestMeasure() {} };
	overlay.view = view;
	const strokes = () => inlineInk.strokes(path);
	return {
		path,
		strokes,
		text: () => state.doc.toString(),
		head: () => state.selection.main.head,
		draw(...s: InkStroke[]) {
			for (const x of s) inlineInk.commit(path, x);
			overlay.dispatchInk({ type: "add", path, strokes: s });
		},
		type(text: string) {
			const end = state.doc.length;
			dispatch({ changes: { from: end, insert: text }, selection: { anchor: end + text.length }, userEvent: "input.type",
				annotations: isolateHistory.of("full") });
		},
		caret(at: number) {
			dispatch({ selection: { anchor: at }, userEvent: "select.pointer" });
		},
		move(lists: string[][], dy: number) {
			for (const ids of lists) inlineInk.moveStrokes(path, ids, 0, dy);
			const ops = lists.map((ids) => overlay.stampInkIdentity({ type: "move", path, strokeIds: ids, dx: 0, dy }) as InkOp);
			dispatch({ effects: ops.map((op) => inkEffect.of(op)), annotations: [inkApplied.of(true), isolateHistory.of("full")] });
		},
		resize(id: string, factor: number) {
			const s = strokes().find((x) => x.id === id)!;
			const before = scaled(s, 1), after = scaled(s, factor);
			inlineInk.rewriteStrokes(path, [{ id, shape: after }]);
			overlay.dispatchInk({ type: "transform", path, strokeIds: [id], before: [before], after: [after] });
		},
		scribble(id: string) {
			const op = removeSelectedInlineStrokes(inlineInk, path, [id]);
			expect(op, "premise: the scribble took ink").not.toBeNull();
			overlay.dispatchInk(op!);
		},
		async otherDeviceWrote(page: InkStroke[]) {
			incoming = inlinePage(pageId, page);
			expect((await inlineInk.adoptExternal(path, () => true)).outcome, "premise: the other device's page adopted").toBe("adopted");
		},
		run: (c: StateCommand) => c({ state, dispatch }),
		depth: (side: "undo" | "redo") => (side === "undo" ? undoDepth(state) : redoDepth(state)),
		scrolled() {
			for (const handler of state.facet(EditorView.scrollHandler)) {
				if (handler(view as unknown as EditorView, state.selection.main, {} as never)) break;
			}
			return { top: scrollDOM.scrollTop, left: scrollDOM.scrollLeft };
		},
	};
}
type Rig = Awaited<ReturnType<typeof rig>>;

function pressWhileLit(r: Rig, cell: string, side: "undo" | "redo") {
	const lit = r.depth(side);
	expect(lit, `premise: ${side === "undo" ? "Undo" : "Redo"} lit at the press`).toBeGreaterThan(0);
	const before = shown(r.strokes()) + r.text();
	r.run(side === "undo" ? undo : redo);
	const changed = shown(r.strokes()) + r.text() !== before;
	const after = r.depth(side);
	expect({ changed, litAfter: after > 0 }, "a press while the button is lit never does nothing (the press that empties the history counts)")
		.not.toEqual({ changed: false, litAfter: true });
}

it("draw: a stroke drawn here and moved by the other device, with a step under it: Undo while lit is not a dead press", async () => {
	const r = await rig();
	r.draw(mk("A", 100));
	r.draw(mk("S", 200));
	await r.otherDeviceWrote([mk("A", 100), mk("S", 200, 200)]);
	pressWhileLit(r, "draw", "undo");
	expect(firstPoints(r.strokes()), "the other device's move stays").toContain("S 200,200");
});

it("move: a stroke lasso-moved here and moved again by the other device, with a step under it: Undo while lit is not a dead press", async () => {
	const r = await rig();
	r.draw(mk("A", 100));
	r.draw(mk("S", 200));
	r.move([["S"]], 50);
	await r.otherDeviceWrote([mk("A", 100), mk("S", 200, 200)]);
	pressWhileLit(r, "move", "undo");
	expect(firstPoints(r.strokes()), "the other device's move stays").toContain("S 200,200");
});

it("transform: a stroke resized here and moved by the other device, with a step under it: Undo while lit is not a dead press", async () => {
	const r = await rig();
	r.draw(mk("A", 100));
	r.draw(mk("S", 200));
	r.resize("S", 2);
	await r.otherDeviceWrote([mk("A", 100), mk("S", 200, 200)]);
	pressWhileLit(r, "transform", "undo");
	expect(firstPoints(r.strokes()), "the other device's move stays").toContain("S 200,200");
});

it("two-op: two strokes moved here as one step of two ops, one moved again by the other device: Undo while lit is not a dead press", async () => {
	const r = await rig();
	r.draw(mk("A", 100));
	r.draw(mk("S", 200));
	r.draw(mk("T", 300));
	r.move([["S"], ["T"]], 50);
	await r.otherDeviceWrote([mk("A", 100), mk("S", 200, 50), mk("T", 300, 300)]);
	pressWhileLit(r, "two-op", "undo");
	expect(firstPoints(r.strokes()), "the other device's move stays").toContain("T 300,300");
});

it("two-op-all: two strokes moved here as one step of two ops, both moved again by the other device: one Undo passes it and takes the one under", async () => {
	const r = await rig();
	r.draw(mk("A", 100));
	r.draw(mk("S", 200));
	r.draw(mk("T", 300));
	r.move([["S"], ["T"]], 50);
	await r.otherDeviceWrote([mk("A", 100), mk("S", 200, 200), mk("T", 300, 300)]);
	pressWhileLit(r, "two-op-all", "undo");
	expect(firstPoints(r.strokes()), "A taken; the other device's moves stay").toEqual(["S 200,200", "T 300,300"]);
	expect([r.depth("undo"), r.depth("redo")], "the four steps crossed to Redo").toEqual([0, 4]);
});

it("redo: a Scribble erase undone, its stroke moved by the other device, with a step over it: Redo while lit is not a dead press", async () => {
	const r = await rig();
	r.draw(mk("S", 200));
	r.draw(mk("A", 100));
	r.scribble("S");
	r.scribble("A");
	r.run(undo);
	r.run(undo);
	expect(firstPoints(r.strokes()).sort(), "premise: both erases undone").toEqual(["A 100,0", "S 200,0"]);
	await r.otherDeviceWrote([mk("S", 200, 200), mk("A", 100)]);
	pressWhileLit(r, "redo", "redo");
	expect(firstPoints(r.strokes()), "the other device's move stays").toContain("S 200,200");
});

it("two-spent: two strokes drawn here, both moved by the other device, with a step under them: one Undo passes both and takes the one under", async () => {
	const r = await rig();
	r.draw(mk("A", 100));
	r.draw(mk("S", 200));
	r.draw(mk("T", 300));
	await r.otherDeviceWrote([mk("A", 100), mk("S", 200, 200), mk("T", 300, 300)]);
	pressWhileLit(r, "two-spent", "undo");
	expect(firstPoints(r.strokes()), "A taken; the other device's moves stay").toEqual(["S 200,200", "T 300,300"]);
	expect([r.depth("undo"), r.depth("redo")], "the three steps crossed to Redo").toEqual([0, 3]);
});

it("text-under: a word typed, then a stroke drawn and moved by the other device: one Undo passes the stroke and takes the word out", async () => {
	const r = await rig();
	r.type(" here");
	r.draw(mk("S", 200));
	await r.otherDeviceWrote([mk("S", 200, 200)]);
	pressWhileLit(r, "text-under", "undo");
	expect(r.text(), "the word is out").toBe("note");
	expect(firstPoints(r.strokes()), "the other device's move stays").toEqual(["S 200,200"]);
});

it("redo-chain: Redo after a chained Undo passes the step Undo passed and puts back the one over it", async () => {
	const r = await rig();
	r.draw(mk("A", 100));
	r.draw(mk("S", 200));
	r.draw(mk("B", 300));
	r.run(undo);
	expect(ids(r.strokes()), "premise: B taken").toEqual(["A", "S"]);
	await r.otherDeviceWrote([mk("A", 100), mk("S", 200, 200)]);
	pressWhileLit(r, "redo-chain-undo", "undo");
	expect(firstPoints(r.strokes()), "A taken; the other device's move stays").toEqual(["S 200,200"]);
	r.run(redo);
	expect(ids(r.strokes()).sort(), "premise: Redo put A back").toEqual(["A", "S"]);
	pressWhileLit(r, "redo-chain", "redo");
	expect(ids(r.strokes()).sort(), "B back").toEqual(["A", "B", "S"]);
	expect(firstPoints(r.strokes()), "the other device's move stays").toContain("S 200,200");
	expect(r.depth("redo"), "Redo dim").toBe(0);
});

it("remove-part: two strokes drawn as one step, one moved by the other device, with a step under: Undo takes the other and stops", async () => {
	const r = await rig();
	r.draw(mk("A", 100));
	r.draw(mk("S", 200), mk("T", 300));
	await r.otherDeviceWrote([mk("A", 100), mk("S", 200, 200), mk("T", 300)]);
	pressWhileLit(r, "remove-part", "undo");
	expect(firstPoints(r.strokes()), "T taken; A and the other device's S stay").toEqual(["A 100,0", "S 200,200"]);
	expect(r.depth("undo"), "the step under stays").toBe(1);
});

it("caret: a spent step the press passes leaves the caret where it was", async () => {
	const r = await rig();
	r.draw(mk("A", 100));
	r.draw(mk("S", 200));
	await r.otherDeviceWrote([mk("A", 100), mk("S", 200, 200)]);
	r.caret(4);
	pressWhileLit(r, "caret", "undo");
	expect(ids(r.strokes()), "premise: A taken").toEqual(["S"]);
	expect(r.head(), "the caret stays").toBe(4);
});

it("page: a spent step whose ink is below the pane, the last in the history: the press moves no page", async () => {
	const r = await rig();
	r.draw(mk("S", 200, 2000));
	await r.otherDeviceWrote([mk("S", 200, 2200)]);
	pressWhileLit(r, "page", "undo");
	expect(r.scrolled(), "the page stays").toEqual({ top: 0, left: 0 });
});

it("reveal: a spent step in the pane over a step below it: the press reveals the step it changed", async () => {
	const r = await rig();
	r.draw(mk("A", 100, 2000));
	r.draw(mk("S", 200));
	await r.otherDeviceWrote([mk("A", 100, 2000), mk("S", 200, 200)]);
	pressWhileLit(r, "reveal", "undo");
	expect(ids(r.strokes()), "premise: A taken").toEqual(["S"]);
	expect(r.scrolled().top, "the page goes to where A was").toBeGreaterThan(0);
});

it("control: two strokes drawn, nothing else changed: Undo while lit takes the last", async () => {
	const r = await rig();
	r.draw(mk("A", 100));
	r.draw(mk("S", 200));
	pressWhileLit(r, "control-standing", "undo");
	expect(r.strokes().map((s) => s.id)).toEqual(["A"]);
});

it("control: one stroke drawn and moved by the other device: the press that empties the history counts", async () => {
	const r = await rig();
	r.draw(mk("S", 200));
	await r.otherDeviceWrote([mk("S", 200, 200)]);
	pressWhileLit(r, "control-emptying", "undo");
	expect(r.depth("undo"), "Undo dim after the press").toBe(0);
	expect(firstPoints(r.strokes())).toEqual(["S 200,200"]);
});

it("long-run: as many spent steps as the history holds, one Undo: every step passes, nothing throws, Undo goes dim", async () => {
	const r = await rig();
	const held = 120;
	const drawn = Array.from({ length: held }, (_, i) => mk(`S${i}`, i * 4));
	for (const s of drawn) r.draw(s);
	expect(r.depth("undo"), "premise: the history holds every draw, its most").toBe(held);
	await r.otherDeviceWrote(drawn.map((s, i) => mk(s.id, i * 4, 200)));
	pressWhileLit(r, "long-run", "undo");
	expect([r.depth("undo"), r.depth("redo")], "every step crossed to Redo").toEqual([0, held]);
	expect(r.strokes().every((s) => s.points[0]!.y === 200), "the other device's moves stay").toBe(true);
});
