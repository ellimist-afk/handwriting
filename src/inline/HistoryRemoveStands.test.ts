/**
 * A remove from history (Scribble to erase, lasso Delete, Delete all, Cut, and a draw's undo) leaves a stroke in place where
 * the change to it came in from the file (another device, a sync reload): place, shape, look. One already gone is skipped,
 * the rest applies, and the put-back returns only what was taken, where it was. Another pane's change in this session does
 * not spend the step: as today, the remove takes the stroke and the put-back returns it as that pane left it, once. Rig:
 * the production store, the overlay's replay, one CodeMirror history per pane; the other device's write is an adoption
 * through an in-memory host.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EditorState, Transaction, type StateCommand, type TransactionSpec } from "@codemirror/state";
import { history, redo, undo } from "@codemirror/commands";
import { InkOverlayPlugin, inlineInk } from "./InkOverlay";
import { inkApplied, inkEffect, inkHistorySupport, snapHistoryOps, snapReplaceOp } from "./InkHistory";
import type { InlineInkHost } from "./InlineInkStore";
import { removeSelectedInlineStrokes } from "./InlineSelectionDelete";
import { LineAnchors } from "./LineAnchor";
import { SelectionModel } from "../objects/SelectionModel";
import { emptyPage, parsePage, serializePage, type PageData, type ParseResult } from "../model/PageData";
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

type Opt = { x?: number; y?: number; color?: string; width?: number };
function mk(id: string, o: Opt = {}): InkStroke {
	const x = o.x ?? 0, y = o.y ?? 0;
	return { id, tool: "pen", color: o.color ?? "#000000", width: o.width ?? 2, createdAt: 0,
		points: [{ x, y, pressure: 0.5, t: 0 }, { x: x + 10, y: y + 10, pressure: 0.5, t: 8 }],
		bbox: { x, y, width: 10, height: 10 } };
}
const ids = (s: readonly InkStroke[]) => s.map((x) => x.id);
const shown = (s: readonly InkStroke[]) =>
	JSON.stringify(s.map((x) => ({ id: x.id, tool: x.tool, color: x.color, width: x.width, points: x.points })));
const colours = (s: readonly InkStroke[]) => s.map((x) => `${x.id} ${x.color}`);
const inlinePage = (id: string, strokes: InkStroke[]): PageData => {
	const p = emptyPage(id);
	p.surface = "inline";
	p.strokes = strokes;
	return p;
};

/** `storedRef`: the note's file holds this font reference and its read is held open until `land()`. */
async function rig(o: { storedRef?: number } = {}) {
	const path = `history-remove-${++serial}.md`;
	paths.add(path);
	const pageId = `history-remove-id-${serial}`;
	let incoming: PageData | null = null;
	let lastSaved: PageData | null = null;
	let release: (() => void) | null = null;
	inlineInk.attachHost({
		readPageId: (p) => (p === path ? pageId : null),
		claimId: async () => ({ pageId }),
		loadSidecar: async (): Promise<ParseResult> => {
			const data = inlinePage(pageId, []);
			if (o.storedRef === undefined) return { data, recovered: false };
			data.fontRefPx = o.storedRef;
			await new Promise<void>((done) => (release = done));
			return { data, recovered: false };
		},
		scheduleSidecar(_id: string, page: PageData) { lastSaved = structuredClone(page); },
		prepareExternalAdoption: async () => ({ kind: "prepared", prepared: {
			pageId, data: incoming!, reused: false, mtime: 1, stamp: "s" } as never }),
		acceptExternalAdoption() {},
		notify() {},
	});
	const loaded = inlineInk.ensureLoaded(path);
	if (o.storedRef === undefined) await loaded;
	else for (let i = 0; i < 10 && !release; i++) await Promise.resolve();
	const pane = () => {
		let state = EditorState.create({ doc: "note", extensions: [history(), inkHistorySupport()] });
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const overlay = Object.create(InkOverlayPlugin.prototype) as any;
		Object.assign(overlay, { filePath: () => path, selection: new SelectionModel(), lineAnchorState: new LineAnchors(() => null),
			scheduleRepaint() {}, repaintPath() {}, redrawSelectionUI() {}, retakeLineAnchors() {} });
		Object.defineProperty(overlay, "winRef", { value: globalThis });
		const dispatch = (input: Transaction | TransactionSpec) => {
			const tr = input instanceof Transaction ? input : state.update(input);
			state = tr.state;
			for (const e of tr.effects) if (e.is(inkEffect) && !tr.annotation(inkApplied)) overlay.applyInkOp(e.value);
		};
		overlay.view = { get state() { return state; }, dispatch };
		return {
			overlay,
			/** Run undo or redo here; how many store writes (a save, or a remove that changed the note) it made. */
			step(c: StateCommand): number {
				const save = vi.spyOn(inlineInk, "save");
				const rem = vi.spyOn(inlineInk, "applyRemove");
				const before = shown(inlineInk.strokes(path));
				c({ state, dispatch });
				const n = save.mock.calls.length + (shown(inlineInk.strokes(path)) !== before && rem.mock.calls.length > 0 ? rem.mock.calls.length : 0);
				save.mockRestore();
				rem.mockRestore();
				return n;
			},
		};
	};
	const one = pane();
	return {
		one,
		pane,
		path,
		strokes: () => inlineInk.strokes(path),
		/** The pen's lift: the store holds the strokes, then one add step. */
		draw(...s: InkStroke[]) {
			for (const x of s) inlineInk.commit(path, x);
			one.overlay.dispatchInk({ type: "add", path, strokes: s });
		},
		/** Scribble to erase as the pen path records it: the strokes out, then one remove step. */
		scribble(targets: string[]) {
			const op = removeSelectedInlineStrokes(inlineInk, path, targets);
			expect(op, "premise: the scribble took ink").not.toBeNull();
			one.overlay.dispatchInk(op!);
		},
		/** The other device's page is adopted here, whole. */
		async otherDeviceWrote(strokes: InkStroke[], viaFile = false) {
			const page = inlinePage(pageId, strokes);
			incoming = viaFile ? parsePage(serializePage(page), pageId).data : page;
			expect((await inlineInk.adoptExternal(path, () => true)).outcome).toBe("adopted");
		},
		/** This note's own last save, read back from its file and adopted, as the file watcher does. */
		async ownSaveAdopted() {
			inlineInk.save(path);
			for (let i = 0; i < 10 && !lastSaved; i++) await Promise.resolve();
			expect(lastSaved, "premise: the note was saved").not.toBeNull();
			incoming = parsePage(serializePage(lastSaved!), pageId).data;
			expect((await inlineInk.adoptExternal(path, () => true)).outcome).toBe("adopted");
		},
		/** The held read lands. */
		async land() {
			release!();
			await loaded;
			for (let i = 0; i < 10; i++) await Promise.resolve();
		},
	};
}
type Rig = Awaited<ReturnType<typeof rig>>;

/** The step takes nothing and writes nothing. */
function spent(r: Rig, c: StateCommand) {
	const before = shown(r.strokes());
	const writes = r.one.step(c);
	expect(shown(r.strokes()), "the note as it was").toBe(before);
	expect(writes, "nothing written").toBe(0);
}

/** A remove step taken, then undone, so the next redo is the remove again. */
async function removedAndBack(r: Rig, remove: () => void, want: string[]) {
	remove();
	expect(ids(r.strokes()), "premise: the remove took the ink").toEqual([]);
	r.one.step(undo);
	expect(ids(r.strokes()), "premise: the undo put it back").toEqual(want);
}

// ---- Scribble to erase, redo side

it("Scribble to erase, undone, then the other device recoloured and moved the stroke: the redo is spent, the stroke stays red", async () => {
	const r = await rig();
	r.draw(mk("S"));
	await removedAndBack(r, () => r.scribble(["S"]), ["S"]);
	await r.otherDeviceWrote([mk("S", { color: "#ff0000", y: 200 })]);
	expect(colours(r.strokes()), "premise: the other device's stroke is here").toEqual(["S #ff0000"]);
	spent(r, redo);
	expect(colours(r.strokes())).toEqual(["S #ff0000"]);
});

it("guard: Scribble to erase, undone, then another pane recoloured the stroke: the redo takes it, and its undo puts it back red, once", async () => {
	const r = await rig();
	r.draw(mk("S"));
	await removedAndBack(r, () => r.scribble(["S"]), ["S"]);
	expect(r.pane().overlay.recolourInk(["S"], "pen", "#ff0000"), "premise: the other pane recoloured").toBe(true);
	r.one.step(redo);
	expect(ids(r.strokes())).toEqual([]);
	r.one.step(undo);
	expect(colours(r.strokes())).toEqual(["S #ff0000"]);
});

it("Scribble to erase, undone, then the other device moved the stroke only: the redo is spent, the stroke stays where it was moved", async () => {
	const r = await rig();
	r.draw(mk("S"));
	await removedAndBack(r, () => r.scribble(["S"]), ["S"]);
	await r.otherDeviceWrote([mk("S", { y: 200 })]);
	spent(r, redo);
	expect(r.strokes().map((s) => s.points[0]!.y)).toEqual([200]);
});

it("Scribble to erase, undone, then the other device recoloured the stroke only: the redo is spent", async () => {
	const r = await rig();
	r.draw(mk("S"));
	await removedAndBack(r, () => r.scribble(["S"]), ["S"]);
	await r.otherDeviceWrote([mk("S", { color: "#00aa00" })]);
	spent(r, redo);
	expect(colours(r.strokes())).toEqual(["S #00aa00"]);
});

it("Scribble to erase of three, undone, then the other device recoloured one: the redo takes the other two, and its undo puts back only those", async () => {
	const r = await rig();
	r.draw(mk("A"), mk("B", { x: 20 }), mk("C", { x: 40 }));
	await removedAndBack(r, () => r.scribble(["A", "B", "C"]), ["A", "B", "C"]);
	await r.otherDeviceWrote([mk("A"), mk("B", { x: 20, color: "#ff0000" }), mk("C", { x: 40 })]);
	r.one.step(redo);
	expect(colours(r.strokes()), "the changed one stays").toEqual(["B #ff0000"]);
	r.one.step(undo);
	expect(colours(r.strokes()), "each once, the changed one as it was changed").toEqual(["A #000000", "B #ff0000", "C #000000"]);
});

it("Scribble to erase of two, undone, then the other device erased one: the redo takes the other, and its undo puts back only that one", async () => {
	const r = await rig();
	r.draw(mk("A"), mk("B", { x: 20 }));
	await removedAndBack(r, () => r.scribble(["A", "B"]), ["A", "B"]);
	await r.otherDeviceWrote([mk("B", { x: 20 })]);
	r.one.step(redo);
	expect(ids(r.strokes())).toEqual([]);
	r.one.step(undo);
	expect(ids(r.strokes())).toEqual(["B"]);
});

// ---- lasso Delete, Delete all and Cut, redo side

it("lasso Delete, undone, then the other device recoloured the stroke: the redo is spent", async () => {
	const r = await rig();
	r.draw(mk("S"));
	await removedAndBack(r, () => {
		r.one.overlay.selection.selectExactly(["S"]);
		expect(r.one.overlay.deleteSelectedInk().kind, "premise: deleted").toBe("deleted");
	}, ["S"]);
	await r.otherDeviceWrote([mk("S", { color: "#ff0000" })]);
	spent(r, redo);
	expect(colours(r.strokes())).toEqual(["S #ff0000"]);
});

it("Delete all, undone, then the other device moved one of two: the redo takes the other only", async () => {
	const r = await rig();
	r.draw(mk("A"), mk("B", { x: 20 }));
	await removedAndBack(r, () => expect(r.one.overlay.clearAllInk(r.path), "premise: wiped").toBe(2), ["A", "B"]);
	await r.otherDeviceWrote([mk("A"), mk("B", { x: 20, y: 300 })]);
	r.one.step(redo);
	expect(ids(r.strokes())).toEqual(["B"]);
	expect(r.strokes()[0]!.points[0]!.y).toBe(300);
});

it("Cut, undone, then the other device recoloured the stroke: the redo is spent", async () => {
	const r = await rig();
	r.draw(mk("S"));
	await removedAndBack(r, () => {
		r.one.overlay.selection.selectExactly(["S"]);
		expect(r.one.overlay.cutSelectedInk().kind, "premise: cut").toBe("cut");
	}, ["S"]);
	await r.otherDeviceWrote([mk("S", { color: "#ff0000" })]);
	spent(r, redo);
	expect(colours(r.strokes())).toEqual(["S #ff0000"]);
});

// ---- a draw's undo

it("a drawn stroke moved and recoloured by the other device: this pane's undo of the draw is spent", async () => {
	const r = await rig();
	r.draw(mk("S"));
	await r.otherDeviceWrote([mk("S", { color: "#ff0000", y: 200 })]);
	expect(colours(r.strokes()), "premise: the other device's stroke is here").toEqual(["S #ff0000"]);
	spent(r, undo);
	expect(colours(r.strokes())).toEqual(["S #ff0000"]);
});

it("a drawn stroke moved only by the other device: the undo of the draw is spent", async () => {
	const r = await rig();
	r.draw(mk("S"));
	await r.otherDeviceWrote([mk("S", { y: 200 })]);
	spent(r, undo);
	expect(r.strokes().map((s) => s.points[0]!.y)).toEqual([200]);
});

it("guard: a drawn stroke recoloured in another pane: the undo of the draw here takes it, and its redo puts it back red, once", async () => {
	const r = await rig();
	r.draw(mk("S"));
	expect(r.pane().overlay.recolourInk(["S"], "pen", "#ff0000"), "premise: the other pane recoloured").toBe(true);
	r.one.step(undo);
	expect(ids(r.strokes())).toEqual([]);
	r.one.step(redo);
	expect(colours(r.strokes())).toEqual(["S #ff0000"]);
});

it("guard: a drawn stroke dragged in another pane (its lasso move): the undo of the draw here takes it, and its redo puts it back moved, once", async () => {
	const r = await rig();
	r.draw(mk("S"));
	const p2 = r.pane();
	p2.overlay.moveLive(r.path, ["S"], 0, 50);
	p2.overlay.dispatchInk({ type: "move", path: r.path, strokeIds: ["S"], dx: 0, dy: 50 });
	expect(r.strokes()[0]!.points[0]!.y, "premise: moved").toBe(50);
	r.one.step(undo);
	expect(ids(r.strokes())).toEqual([]);
	r.one.step(redo);
	expect(r.strokes().map((s) => s.points[0]!.y)).toEqual([50]);
});

it("guard: a drawn stroke resized in another pane (its lasso transform): the undo of the draw here takes it, and its redo puts it back resized, once", async () => {
	const r = await rig();
	r.draw(mk("S"));
	const big = mk("S", { width: 4 });
	big.points = big.points.map((p) => ({ ...p, x: p.x * 2, y: p.y * 2 }));
	inlineInk.rewriteStrokes(r.path, [{ id: "S", shape: { points: big.points, width: 4, bbox: { x: 0, y: 0, width: 20, height: 20 } } }]);
	expect(r.strokes()[0]!.width, "premise: resized").toBe(4);
	r.one.step(undo);
	expect(ids(r.strokes())).toEqual([]);
	r.one.step(redo);
	expect(r.strokes().map((s) => s.width)).toEqual([4]);
});

it("two strokes drawn as one step, one recoloured by the other device: the undo of the draw takes the other only, and its redo puts it back in its place", async () => {
	const r = await rig();
	r.draw(mk("A"), mk("B", { x: 20 }));
	await r.otherDeviceWrote([mk("A"), mk("B", { x: 20, color: "#ff0000" })]);
	r.one.step(undo);
	expect(colours(r.strokes())).toEqual(["B #ff0000"]);
	r.one.step(redo);
	expect(colours(r.strokes())).toEqual(["A #000000", "B #ff0000"]);
});

// ---- as today: an unchanged stroke still goes

it("as today: Scribble to erase, undone, redone with nothing changed: the redo takes the stroke", async () => {
	const r = await rig();
	r.draw(mk("S"));
	await removedAndBack(r, () => r.scribble(["S"]), ["S"]);
	r.one.step(redo);
	expect(ids(r.strokes())).toEqual([]);
});

it("as today: a drawn stroke, the note saved and that save read back from the file: the undo of the draw takes it", async () => {
	const r = await rig();
	r.draw(mk("S", { x: 1.234567, y: 7.654321 }));
	await r.otherDeviceWrote(r.strokes().map((s) => structuredClone(s)), true);
	r.one.step(undo);
	expect(ids(r.strokes())).toEqual([]);
});

it("as today: two strokes drawn as one step, one erased by the other device: the undo of the draw takes the other", async () => {
	const r = await rig();
	r.draw(mk("S"), mk("T", { x: 20 }));
	await r.otherDeviceWrote([mk("T", { x: 20 })]);
	r.one.step(undo);
	expect(ids(r.strokes())).toEqual([]);
});

// ---- guard: a draw's undo still takes the stroke after a change that is no edit of it

it("guard: the note's own save adopted back from its file: the undo of the draw takes the stroke", async () => {
	const r = await rig();
	r.draw(mk("S", { x: 3.14159265, y: 2.71828182 }));
	await r.ownSaveAdopted();
	expect(r.strokes()[0], "premise: the adopted stroke is the file's copy").not.toBe(undefined);
	r.one.step(undo);
	expect(ids(r.strokes())).toEqual([]);
});

it("guard: a drawn stroke recoloured in another pane, then the note's own save read back from its file: the undo of the draw here takes it", async () => {
	const r = await rig();
	const drawn = mk("S", { x: 3.14159265, y: 2.71828182 });
	r.draw(drawn);
	expect(r.pane().overlay.recolourInk(["S"], "pen", "#ff0000"), "premise: the other pane recoloured").toBe(true);
	await r.ownSaveAdopted();
	expect(r.strokes()[0], "premise: the note holds the file's copy, not the drawn stroke").not.toBe(drawn);
	expect(colours(r.strokes()), "premise: the copy is red").toEqual(["S #ff0000"]);
	r.one.step(undo);
	expect(ids(r.strokes())).toEqual([]);
});

// ---- known limit, recorded as built: a file read's copy, then another pane's edit

it("known limit: a drawn stroke read back unchanged from its file, then recoloured in another pane: the undo of the draw here is spent, the stroke stays red", async () => {
	const r = await rig();
	const drawn = mk("S", { x: 3.14159265, y: 2.71828182 });
	r.draw(drawn);
	await r.ownSaveAdopted();
	expect(r.strokes()[0], "premise: the note holds the file's copy, not the drawn stroke").not.toBe(drawn);
	expect(r.pane().overlay.recolourInk(["S"], "pen", "#ff0000"), "premise: the other pane recoloured").toBe(true);
	spent(r, undo);
	expect(colours(r.strokes())).toEqual(["S #ff0000"]);
});

it("guard: a pen shape snapped at the dwell: two undos take it back to the freehand, then away; two redos put it back", async () => {
	const r = await rig();
	const freehand = mk("F"), shape = mk("Q", { x: 1, width: 3 });
	inlineInk.commit(r.path, shape);
	for (const op of snapHistoryOps(r.path, freehand, [shape], 0)) r.one.overlay.dispatchInk(op);
	r.one.step(undo);
	expect(ids(r.strokes()), "first undo: the freehand").toEqual(["F"]);
	r.one.step(undo);
	expect(ids(r.strokes()), "second undo: gone").toEqual([]);
	r.one.step(redo);
	r.one.step(redo);
	expect(ids(r.strokes())).toEqual(["Q"]);
});

it("guard: a mouse stroke snapped by its chip: two undos take it back to the freehand, then away", async () => {
	const r = await rig();
	const freehand = mk("F");
	r.draw(freehand);
	const shape = mk("Q", { x: 1, width: 3 });
	inlineInk.takeLive(r.path, ["F"]);
	inlineInk.applyAddLive(r.path, [shape], [0]);
	r.one.overlay.dispatchInk(snapReplaceOp(r.path, freehand, [shape], 0));
	r.one.step(undo);
	expect(ids(r.strokes()), "first undo: the freehand").toEqual(["F"]);
	r.one.step(undo);
	expect(ids(r.strokes()), "second undo: gone").toEqual([]);
});

it("guard: a stroke drawn while the note's file was read, moved into the file's font size when the read landed: the undo of the draw takes it", async () => {
	const r = await rig({ storedRef: 20 });
	expect(inlineInk.setFontRefPx(r.path, 16), "premise: the editor's size latched during the read").toBe(true);
	r.draw(mk("S", { x: 100, y: 50 }));
	await r.land();
	expect(inlineInk.fontRefPx(r.path), "premise: the file's size won").toBe(20);
	expect(r.strokes()[0]!.points[0]!.x, "premise: the stroke moved into the file's size").toBeCloseTo(125, 6);
	r.one.step(undo);
	expect(ids(r.strokes())).toEqual([]);
});

it("guard: a stroke moved and moved back with no step (a drag let go, an Insert Space whose step failed): the undo of the draw takes it", async () => {
	const r = await rig();
	r.draw(mk("S", { x: 0.1, y: 0.2 }));
	inlineInk.moveStrokes(r.path, ["S"], 33.3, -17.7);
	inlineInk.moveStrokes(r.path, ["S"], -33.3, 17.7);
	r.one.step(undo);
	expect(ids(r.strokes())).toEqual([]);
});

it("guard: a stroke lasso-moved here and that move undone: the next undo takes the drawn stroke", async () => {
	const r = await rig();
	r.draw(mk("S", { x: 0.3, y: 0.7 }));
	r.one.overlay.moveLive(r.path, ["S"], 12.34, 56.78);
	r.one.overlay.dispatchInk({ type: "move", path: r.path, strokeIds: ["S"], dx: 12.34, dy: 56.78 });
	r.one.step(undo);
	r.one.step(undo);
	expect(ids(r.strokes())).toEqual([]);
});

it("guard: a stroke recoloured here and that recolour undone: the next undo takes the drawn stroke", async () => {
	const r = await rig();
	r.draw(mk("S"));
	expect(r.one.overlay.recolourInk(["S"], "pen", "#ff0000"), "premise: recoloured").toBe(true);
	r.one.step(undo);
	r.one.step(undo);
	expect(ids(r.strokes())).toEqual([]);
});
