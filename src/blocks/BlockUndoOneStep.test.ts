import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EditorState, StateEffect, Transaction, type StateCommand, type TransactionSpec } from "@codemirror/state";
import { EditorView, type ViewUpdate } from "@codemirror/view";
import { history, isolateHistory, redo, redoDepth, undo, undoDepth } from "@codemirror/commands";
import { InkOverlayPlugin, inlineInk } from "../inline/InkOverlay";
import { inkHistorySupport, type InkOp, type InkRevealSource } from "../inline/InkHistory";
import type { InlineInkHost } from "../inline/InlineInkStore";
import type { StrokeShape } from "../inline/LassoTransform";
import { LineAnchors } from "../inline/LineAnchor";
import { SelectionModel } from "../objects/SelectionModel";
import { emptyPage, type PageData, type ParseResult } from "../model/PageData";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { listBlock } from "./BlockHits";
import {
	blockEraseOp,
	blockMoveInto,
	blockRecolourInto,
	blockShapeInto,
	changeBlockStrokes,
	forgetBlockPage,
	liveBlockPage,
	moveMark,
	setBlockLock,
	bindBlockPermission,
	setBlockSaves,
} from "./BlockInkSession";
import { draftSaved, isMovedDraftId, makeDraft, openDrafts } from "./BlockMake";

const NOTE_ID = "11111111-2222-3333-4444-555555555555";
const BLOCK = `${NOTE_ID}.block1`;
const ROWS = 12;

let serial = 0;
const paths = new Set<string>();
beforeEach(() => {
	vi.stubGlobal("window", globalThis);
	(inlineInk as unknown as { host: InlineInkHost | null }).host = null;
	setBlockSaves({ schedule() {} });
	bindBlockPermission(() => true);
	openDrafts();
});
afterEach(() => {
	setBlockSaves(null);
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
const ids = (s: readonly InkStroke[]) => s.map((x) => x.id);
const inlinePage = (id: string, strokes: InkStroke[]): PageData => {
	const p = emptyPage(id);
	p.surface = "inline";
	p.strokes = strokes;
	return p;
};
const blockPage = (): PageData => {
	const p = emptyPage(BLOCK);
	p.surface = "block";
	p.blockBox = { width: 300, height: 72 };
	return p;
};

async function rig(at: { scroll?: number; block?: number } = {}) {
	const path = `block-undo-one-step-${++serial}.md`;
	paths.add(path);
	const pageId = `block-undo-one-step-id-${serial}`;
	inlineInk.attachHost({
		readPageId: (p) => (p === path ? pageId : null),
		claimId: async () => ({ pageId }),
		loadSidecar: async (): Promise<ParseResult> => ({ data: inlinePage(pageId, []), recovered: false }),
		scheduleSidecar() {},
		prepareExternalAdoption: async () => ({ kind: "failed" }) as never,
		acceptExternalAdoption() {},
		notify() {},
	});
	await inlineInk.ensureLoaded(path);
	const scrollDOM = { scrollLeft: 0, scrollTop: at.scroll ?? 0, offsetWidth: 500, clientLeft: 0, clientTop: 0, clientWidth: 500, clientHeight: 500,
		getBoundingClientRect: () => ({ left: 0, top: 0, width: 500, height: 500 }) };
	const source: InkRevealSource = {
		surface: { camera: { snapshot: { x: 0, y: 0, zoom: 1 } }, lastSyncRectLeft: 0, get lastSyncRectTop() { return -scrollDOM.scrollTop; }, cssScale: 1 },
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
	let asked: "caret" | "keep" | null = null;
	function dispatch(input: Transaction | TransactionSpec): void {
		const tr = input instanceof Transaction ? input : state.update(input);
		if (tr.scrollIntoView) asked = "caret";
		if (tr.effects.some((e) => e.is(snapshot))) asked = "keep";
		const startState = state;
		state = tr.state;
		const update = { view, startState, state, transactions: [tr] } as unknown as ViewUpdate;
		overlay.updateInner(update);
		for (const listener of state.facet(EditorView.updateListener)) listener(update);
	}
	const view = { get state() { return state; }, dispatch, scrollDOM, scrollSnapshot: () => snapshot.of(++snapshots), requestMeasure() {} };
	overlay.view = view;
	if (at.block !== undefined) {
		const top = at.block;
		const rect = () => ({ left: 0, right: 300, top: top - scrollDOM.scrollTop, bottom: top + 72 - scrollDOM.scrollTop, width: 300, height: 72 });
		listBlock(view as unknown as EditorView, { wrap: { isConnected: true, clientWidth: 300, getBoundingClientRect: rect } as unknown as HTMLElement, pageId: BLOCK, layout: () => null });
	}
	const block = () => liveBlockPage(BLOCK)?.strokes ?? [];
	function scrollStep(): void {
		const want = asked;
		asked = null;
		if (want !== "caret") return;
		const how = { x: "nearest", y: "nearest", xMargin: 5, yMargin: 5 } as const;
		if (!state.facet(EditorView.scrollHandler).some((h) => h(view as unknown as EditorView, state.selection.main, how))) scrollDOM.scrollTop = 0;
	}
	return {
		top: () => scrollDOM.scrollTop,
		scrollTo: (y: number) => void (scrollDOM.scrollTop = y),
		note: () => inlineInk.strokes(path),
		block,
		text: () => state.doc.toString(),
		draw(...s: InkStroke[]) {
			for (const x of s) inlineInk.commit(path, x);
			overlay.dispatchInk({ type: "add", path, strokes: s });
		},
		type(text: string) {
			const end = state.doc.length;
			dispatch({ changes: { from: end, insert: text }, selection: { anchor: end + text.length }, userEvent: "input.type",
				annotations: isolateHistory.of("full") });
		},
		seed(...s: InkStroke[]) {
			expect(changeBlockStrokes(BLOCK, () => s, blockPage(), ROWS), "premise: the block holds its first strokes").not.toBeNull();
		},
		blockStep(change: (list: InkStroke[]) => InkStroke[] | null, op: InkOp) {
			expect(changeBlockStrokes(BLOCK, change, blockPage(), ROWS), "premise: the block took the change").not.toBeNull();
			overlay.dispatchInk(op);
		},
		otherPane(change: (list: InkStroke[]) => InkStroke[] | null) {
			expect(changeBlockStrokes(BLOCK, change), "premise: the other pane changed the block").not.toBeNull();
		},
		run(c: StateCommand) {
			c({ state, dispatch });
			scrollStep();
		},
		depth: () => ({ undo: undoDepth(state), redo: redoDepth(state) }),
	};
}

it("draw: one Undo takes the block stroke alone and one Redo puts it back; the note stroke under it stays", async () => {
	const r = await rig();
	const A = mk("A", 10), B = mk("B", 20);
	r.draw(A);
	r.blockStep((list) => [...list, B], { type: "add", path: BLOCK, pageId: BLOCK, strokes: [B] });
	const note = shown(r.note());
	expect({ block: ids(r.block()), note: ids(r.note()), ...r.depth() }, "premise: two steps").toEqual({ block: ["B"], note: ["A"], undo: 2, redo: 0 });
	r.run(undo);
	expect({ block: ids(r.block()), note: shown(r.note()), ...r.depth() }, "after Undo").toEqual({ block: [], note, undo: 1, redo: 1 });
	r.run(redo);
	expect({ block: shown(r.block()), note: shown(r.note()), ...r.depth() }, "after Redo").toEqual({ block: shown([B]), note, undo: 2, redo: 0 });
});

it("text-under: one Undo takes the block stroke alone and one Redo puts it back; the typed word stays", async () => {
	const r = await rig();
	const B = mk("B", 20);
	r.type(" word");
	r.blockStep((list) => [...list, B], { type: "add", path: BLOCK, pageId: BLOCK, strokes: [B] });
	expect({ block: ids(r.block()), text: r.text(), ...r.depth() }, "premise: two steps").toEqual({ block: ["B"], text: "note word", undo: 2, redo: 0 });
	r.run(undo);
	expect({ block: ids(r.block()), text: r.text(), ...r.depth() }, "after Undo").toEqual({ block: [], text: "note word", undo: 1, redo: 1 });
	r.run(redo);
	expect({ block: ids(r.block()), text: r.text(), ...r.depth() }, "after Redo").toEqual({ block: ["B"], text: "note word", undo: 2, redo: 0 });
});

const B0 = mk("B", 20);
const B1 = mk("B1", 24, 3);
const CHANGES: Array<{ name: string; change: (list: InkStroke[]) => InkStroke[] | null; op: () => InkOp }> = [
	{
		name: "move",
		change: (list) => blockMoveInto(list, ["B"], 5, 7),
		op: () => ({ type: "move", path: BLOCK, pageId: BLOCK, strokeIds: ["B"], dx: 5, dy: 7, from: [moveMark(B0)] }),
	},
	{
		name: "recolour",
		change: (list) => blockRecolourInto(list, ["B"], ["#000000"], ["#ff0000"]),
		op: () => ({ type: "recolour", path: BLOCK, pageId: BLOCK, strokeIds: ["B"], before: ["#000000"], after: ["#ff0000"] }),
	},
	{
		name: "delete",
		change: (list) => list.filter((s) => s.id !== "B"),
		op: () => ({ type: "remove", path: BLOCK, pageId: BLOCK, strokes: [B0], indices: [0] }),
	},
	{
		name: "erase",
		change: () => [B1],
		op: () => blockEraseOp(BLOCK, [B0], [B1])!,
	},
];

it.each(CHANGES)("$name: one Undo puts the block back and one Redo makes the change again; the note stroke under it stays", async ({ change, op }) => {
	const r = await rig();
	const A = mk("A", 10);
	r.seed(B0);
	r.draw(A);
	const before = shown(r.block());
	r.blockStep(change, op());
	const after = shown(r.block()), note = shown(r.note());
	expect({ changed: after !== before, note: ids(r.note()), ...r.depth() }, "premise: two steps, the block changed").toEqual({ changed: true, note: ["A"], undo: 2, redo: 0 });
	r.run(undo);
	expect({ block: shown(r.block()), note: shown(r.note()), ...r.depth() }, "after Undo").toEqual({ block: before, note, undo: 1, redo: 1 });
	r.run(redo);
	expect({ block: shown(r.block()), note: shown(r.note()), ...r.depth() }, "after Redo").toEqual({ block: after, note, undo: 2, redo: 0 });
});

it("spent: a block step another pane changed since changes nothing, and the same Undo stops there: the note stroke stays", async () => {
	const r = await rig();
	const A = mk("A", 10), B = mk("B", 20);
	r.draw(A);
	r.blockStep((list) => [...list, B], { type: "add", path: BLOCK, pageId: BLOCK, strokes: [B] });
	r.otherPane((list) => list.filter((s) => s.id !== "B"));
	expect({ block: ids(r.block()), note: ids(r.note()), ...r.depth() }, "premise: two steps, B gone from the block").toEqual({ block: [], note: ["A"], undo: 2, redo: 0 });
	r.run(undo);
	expect({ block: ids(r.block()), note: ids(r.note()), ...r.depth() }, "after Undo").toEqual({ block: [], note: ["A"], undo: 1, redo: 1 });
	r.run(undo);
	expect({ block: ids(r.block()), note: ids(r.note()), ...r.depth() }, "after the next Undo").toEqual({ block: [], note: [], undo: 0, redo: 2 });
});

it("id left: a new block's first save took another id, and the step still names the one before: Undo and Redo of it change nothing and stop there; the next Undo takes the note stroke", async () => {
	const r = await rig();
	const A = mk("A", 10), B = mk("B", 20);
	const host = { readPageId: () => null, newPageId: () => NOTE_ID, inkFileNames: async () => [], namesBesideNote: async () => [] };
	expect((await makeDraft(host, () => "note.md", { width: 300, rowPx: ROWS })).pageId, "premise: the new block's first id").toBe(BLOCK);
	r.draw(A);
	r.blockStep((list) => [...list, B], { type: "add", path: BLOCK, pageId: BLOCK, strokes: [B] });
	const saved = "99999999-2222-3333-4444-555555555555.block2", page = { ...liveBlockPage(BLOCK)!, pageId: saved };
	draftSaved(BLOCK, saved, page);
	forgetBlockPage(BLOCK);
	expect(changeBlockStrokes(saved, () => [B], page, ROWS), "premise: the block holds B under its new id").not.toBeNull();
	bindBlockPermission((id) => !isMovedDraftId(id));
	const now = () => ({ block: shown(liveBlockPage(saved)!.strokes), old: liveBlockPage(BLOCK), note: ids(r.note()), ...r.depth() });
	const block = shown([B]), old = undefined;
	expect(now(), "premise: two steps").toEqual({ block, old, note: ["A"], undo: 2, redo: 0 });
	r.run(undo);
	expect(now(), "after Undo").toEqual({ block, old, note: ["A"], undo: 1, redo: 1 });
	r.run(redo);
	expect(now(), "after Redo").toEqual({ block, old, note: ["A"], undo: 2, redo: 0 });
	r.run(undo);
	r.run(undo);
	expect(now(), "after two Undos").toEqual({ block, old, note: [], undo: 0, redo: 2 });
});

it("a spent step cannot take a block step while its note is unknown", async () => {
	const r = await rig();
	r.type(" word");
	r.draw(mk("A", 0));
	const keep = mk("kept", 20), spent = mk("spent", 60);
	for (const stroke of [keep, spent]) {
		r.blockStep(list => [...list, stroke], { type: "add", path: BLOCK, pageId: BLOCK, strokes: [stroke] });
	}
	r.otherPane(list => list.filter(s => s.id !== spent.id));
	let known = false;
	const wait = vi.fn(() => !known);
	bindBlockPermission(() => known, wait);
	r.run(undo);
	expect(wait).toHaveBeenCalledOnce();
	expect(r.depth()).toEqual({ undo: 3, redo: 1 });
	expect(ids(r.block())).toEqual(["kept"]);
	known = true;
	r.run(undo);
	expect(r.depth()).toEqual({ undo: 2, redo: 2 });
	expect(ids(r.block())).toEqual([]);
	expect(ids(r.note())).toEqual(["A"]);
	expect(r.text()).toBe("note word");
});

it("locked: a stroke drawn, then the lock; one Undo takes the stroke alone, one Redo puts it back, and the box stays locked as it was", async () => {
	const r = await rig();
	const B = mk("B", 20, 200);
	r.blockStep((list) => [...list, B], { type: "add", path: BLOCK, pageId: BLOCK, strokes: [B] });
	const box = liveBlockPage(BLOCK)!.blockBox!;
	expect(box.height, "premise: the box grew for the stroke").toBeGreaterThan(72);
	expect(setBlockLock(BLOCK, true), "premise: the lock was set").toBe(true);
	const locked = { ...box, locked: true };
	expect({ box: liveBlockPage(BLOCK)?.blockBox, ...r.depth() }, "the lock made a history step or changed the box").toEqual({ box: locked, undo: 1, redo: 0 });
	r.run(undo);
	expect({ block: ids(r.block()), box: liveBlockPage(BLOCK)?.blockBox, ...r.depth() }, "after Undo").toEqual({ block: [], box: locked, undo: 0, redo: 1 });
	r.run(redo);
	expect({ block: shown(r.block()), box: liveBlockPage(BLOCK)?.blockBox, ...r.depth() }, "after Redo").toEqual({ block: shown([B]), box: locked, undo: 1, redo: 0 });
});

it("a refused block step between valid steps is spent in both directions", async () => {
	const r = await rig();
	const B = mk("B", 20);
	r.draw(mk("A", 10));
	r.blockStep((list) => [...list, B], { type: "add", path: BLOCK, pageId: BLOCK, strokes: [B] });
	r.draw(mk("C", 30));
	bindBlockPermission(() => false);
	const check = (note: string[], undo: number, redo: number) =>
		expect({ block: ids(r.block()), note: ids(r.note()), ...r.depth() }).toEqual({ block: ["B"], note, undo, redo });
	check(["A", "C"], 3, 0);
	r.run(undo);
	check(["A"], 2, 1);
	r.run(undo);
	check([], 0, 3);
	r.run(redo);
	check(["A"], 1, 2);
	r.run(redo);
	check(["A", "C"], 3, 0);
});

const shaped = (at: (p: { x: number; y: number }) => { x: number; y: number }): StrokeShape => {
	const points = B0.points.map((p) => ({ ...p, ...at(p) }));
	return { points, width: B0.width, bbox: computeBBox(points, 0) };
};
const shapeStep = (name: string, to: StrokeShape): (typeof CHANGES)[number] => {
	const from = shaped((p) => p);
	return {
		name,
		change: (list) => blockShapeInto(list, ["B"], [from], [to]),
		op: () => ({ type: "transform", path: BLOCK, pageId: BLOCK, strokeIds: ["B"], before: [from], after: [to] }),
	};
};
const P1 = mk("P1", 40), P2 = mk("P2", 60, 12);
const STEPS: typeof CHANGES = [
	{ name: "draw", change: (list) => [...list, P1], op: () => ({ type: "add", path: BLOCK, pageId: BLOCK, strokes: [P1] }) },
	{ name: "paste", change: (list) => [...list, P1, P2], op: () => ({ type: "add", path: BLOCK, pageId: BLOCK, strokes: [P1, P2] }) },
	...CHANGES,
	shapeStep("resize", shaped((p) => ({ x: p.x * 2, y: p.y * 2 }))),
	shapeStep("turn", shaped((p) => ({ x: 25 - (p.y - 5), y: 5 + (p.x - 25) }))),
];

async function pressBoth(r: Awaited<ReturnType<typeof rig>>, { change, op }: (typeof CHANGES)[number], between = () => {}) {
	r.seed(B0);
	const before = shown(r.block());
	r.blockStep(change, op());
	const after = shown(r.block());
	expect(after, "premise: the step changed the block").not.toBe(before);
	r.run(undo);
	expect(shown(r.block()), "premise: Undo put the block back").toBe(before);
	const undone = r.top();
	between();
	r.run(redo);
	expect(shown(r.block()), "premise: Redo made the change again").toBe(after);
	return { undone, redone: r.top() };
}

it.each(STEPS)("page stays, $name: with the block on the screen, Undo and Redo leave the page where it is", async (step) => {
	const r = await rig({ scroll: 600, block: 700 });
	expect(await pressBoth(r, step)).toEqual({ undone: 600, redone: 600 });
	expect(r.depth(), "one step, and no other beside it").toEqual({ undo: 1, redo: 0 });
});

it.each(STEPS)("page goes to the block, $name: with the block scrolled off, Undo and Redo bring its middle to the pane's middle", async (step) => {
	const r = await rig({ scroll: 600, block: 1500 });
	expect(await pressBoth(r, step, () => r.scrollTo(3000))).toEqual({ undone: 1286, redone: 1286 });
});

it("page stays: a block this editor does not show has no place, so the page is kept", async () => {
	const r = await rig({ scroll: 600 });
	expect(await pressBoth(r, STEPS[0]!)).toEqual({ undone: 600, redone: 600 });
});

it("note ink off the screen still brings the page to it, with a block on the screen", async () => {
	const r = await rig({ scroll: 2000, block: 2100 });
	r.draw(mk("A", 10, 600));
	r.run(undo);
	expect({ note: ids(r.note()), top: r.top() }, "after Undo").toEqual({ note: [], top: 355 });
	r.scrollTo(2000);
	r.run(redo);
	expect({ note: ids(r.note()), top: r.top() }, "after Redo").toEqual({ note: ["A"], top: 355 });
});
