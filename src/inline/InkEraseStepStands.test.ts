/**
 * An erase step, its undo and its redo apply only where every stroke they would take out stands as the step left it:
 * place, shape and look. Else the step is spent and nothing is written. A page adopted from another device that left those
 * strokes as they were still undoes. Production store, overlay replay and one CodeMirror history per pane; host I/O in
 * memory, no DOM.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EditorState, Transaction, type StateCommand, type TransactionSpec } from "@codemirror/state";
import { history, redo, undo } from "@codemirror/commands";
import { InkOverlayPlugin, inlineInk } from "./InkOverlay";
import { inkApplied, inkEffect, inkHistorySupport } from "./InkHistory";
import type { InlineInkHost } from "./InlineInkStore";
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

/** A two-point stroke from (x, y); `tail` is how far right its second point lies. */
function stroke(id: string, x = 0, y = 0, color = "#000000", tail = 10): InkStroke {
	return { id, tool: "pen", color, width: 2, createdAt: 0,
		points: [{ x, y, pressure: 0.5, t: 0 }, { x: x + tail, y: y + 10, pressure: 0.5, t: 8 }],
		bbox: { x, y, width: tail, height: 10 } };
}
const ids = (s: readonly InkStroke[]) => s.map((x) => x.id);
const shown = (s: readonly InkStroke[]) => JSON.stringify(s.map((x) => ({ id: x.id, color: x.color, width: x.width, points: x.points })));
const inlinePage = (id: string, strokes: InkStroke[]): PageData => {
	const p = emptyPage(id);
	p.surface = "inline";
	p.strokes = strokes;
	return p;
};

async function rig() {
	const path = `erase-stands-${++serial}.md`;
	paths.add(path);
	const pageId = `erase-stands-id-${serial}`;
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
	/** One pane on the note: its own editor state and history, an overlay that replays its ink steps. */
	const pane = () => {
		let state = EditorState.create({ doc: "note", extensions: [history(), inkHistorySupport()] });
		const overlay = Object.create(InkOverlayPlugin.prototype) as any;
		Object.assign(overlay, { filePath: () => path, selection: new SelectionModel(),
			scheduleRepaint() {}, repaintPath() {}, redrawSelectionUI() {}, retakeLineAnchors() {} });
		const dispatch = (input: Transaction | TransactionSpec) => {
			const tr = input instanceof Transaction ? input : state.update(input);
			state = tr.state;
			for (const e of tr.effects) if (e.is(inkEffect) && !tr.annotation(inkApplied)) overlay.applyInkOp(e.value);
		};
		overlay.view = { get state() { return state; }, dispatch };
		return {
			overlay,
			/** Run undo or redo here; how many saves it made. */
			step(c: StateCommand): number {
				const save = vi.spyOn(inlineInk, "save");
				c({ state, dispatch });
				const n = save.mock.calls.length;
				save.mockRestore();
				return n;
			},
			/** A lasso move as the live gesture records it: the store moved first, then one move step. */
			move(id: string, dx: number, dy: number) {
				inlineInk.moveStrokes(path, [id], dx, dy);
				overlay.dispatchInk({ type: "move", path, strokeIds: [id], dx, dy });
			},
		};
	};
	const one = pane();
	return {
		one,
		pane,
		strokes: () => inlineInk.strokes(path),
		draw(s: InkStroke) { inlineInk.commit(path, s); one.overlay.dispatchInk({ type: "add", path, strokes: [s] }); },
		/** A partial erase in pane one as the live gesture records it: the store changed first, then one replace step. */
		erase(s: InkStroke, pieces: InkStroke[]) {
			const at = inlineInk.strokes(path).findIndex((x) => x.id === s.id);
			inlineInk.takeLive(path, [s.id]);
			inlineInk.applyAddLive(path, pieces, pieces.map((_, i) => at + i));
			inlineInk.save(path);
			one.overlay.dispatchInk({ type: "replace", path, removed: [s], removedAt: [at], inserted: pieces, insertedAt: pieces.map((_, i) => at + i) });
		},
		/** The other device's page, adopted by the sync poll; `viaFile` reads it back through the file format first. */
		async otherDeviceWrote(strokes: InkStroke[], viaFile = false) {
			const page = inlinePage(pageId, strokes);
			incoming = viaFile ? parsePage(serializePage(page), pageId).data : page;
			expect((await inlineInk.adoptExternal(path, () => true)).outcome).toBe("adopted");
		},
	};
}

/** Draw S, erase its middle: piece-a and piece-b in, one replace step in pane one. */
async function erased(a = stroke("piece-a", 0, 0), b = stroke("piece-b", 6, 0)) {
	const r = await rig();
	const S = stroke("S", 0, 0);
	r.draw(S);
	r.erase(S, [a, b]);
	expect(ids(r.strokes()), "premise: the erase left two pieces").toEqual(["piece-a", "piece-b"]);
	return r;
}

/** Undo or redo in pane one is spent: the note as it was, no save. */
function spent(r: Awaited<ReturnType<typeof rig>>, c: StateCommand) {
	const before = shown(r.strokes());
	const saves = r.one.step(c);
	expect(shown(r.strokes()), "the note as it was").toBe(before);
	expect(saves, "nothing written").toBe(0);
}

it("undo of a partial erase after the other device moved and recoloured a piece: the step is spent, nothing written", async () => {
	const r = await erased();
	await r.otherDeviceWrote([stroke("piece-a", 0, 200, "#ff0000"), stroke("piece-b", 6, 0), stroke("L1", 30, 200)]);
	spent(r, undo);
	expect(r.strokes().find((x) => x.id === "piece-a")?.color).toBe("#ff0000");
});

it("control: the other device's page equal to this one's: the undo puts S back", async () => {
	const r = await erased();
	await r.otherDeviceWrote([stroke("piece-a", 0, 0), stroke("piece-b", 6, 0)]);
	expect(r.one.step(undo)).toBeGreaterThan(0);
	expect(ids(r.strokes())).toEqual(["S"]);
});

it("control: the other device only drew a new stroke: the undo puts S back and the new stroke stays", async () => {
	const r = await erased();
	await r.otherDeviceWrote([stroke("piece-a", 0, 0), stroke("piece-b", 6, 0), stroke("L1", 30, 200)]);
	r.one.step(undo);
	expect(ids(r.strokes()).sort()).toEqual(["L1", "S"]);
});

it("moved only: the other device moved a piece, same colour and shape: the undo is spent", async () => {
	const r = await erased();
	await r.otherDeviceWrote([stroke("piece-a", 0, 200), stroke("piece-b", 6, 0)]);
	spent(r, undo);
});

it("recoloured only: the other device turned a piece red where it was: the undo is spent", async () => {
	const r = await erased();
	await r.otherDeviceWrote([stroke("piece-a", 0, 0, "#ff0000"), stroke("piece-b", 6, 0)]);
	spent(r, undo);
});

it("reshaped only: the other device changed a piece's tail, its first point where it was: the undo is spent", async () => {
	const r = await erased();
	await r.otherDeviceWrote([stroke("piece-a", 0, 0, "#000000", 40), stroke("piece-b", 6, 0)]);
	spent(r, undo);
});

it("redo side: S put back by the undo, then turned red by the other device: the redo is spent, S stays red", async () => {
	const r = await erased();
	r.one.step(undo);
	expect(ids(r.strokes()), "premise: the undo put S back").toEqual(["S"]);
	await r.otherDeviceWrote([stroke("S", 0, 0, "#ff0000")]);
	spent(r, redo);
	expect(r.strokes().map((x) => x.color)).toEqual(["#ff0000"]);
});

it("another pane on the same note recoloured a piece through its own history: the undo here is spent", async () => {
	const r = await erased();
	const two = r.pane();
	expect(two.overlay.recolourInk(["piece-a"], "pen", "#ff0000"), "premise: the other pane recoloured").toBe(true);
	spent(r, undo);
	expect(r.strokes().find((x) => x.id === "piece-a")?.color).toBe("#ff0000");
});

it("another pane on the same note moved a piece through its own history: the undo here is spent", async () => {
	const r = await erased();
	r.pane().move("piece-a", 0, 200);
	spent(r, undo);
	expect(r.strokes().find((x) => x.id === "piece-a")?.points[0]!.y).toBe(200);
});

it("guard: the other device's page leaves the pieces as they were, read back through the file's rounding: the undo puts S back", async () => {
	const a = stroke("piece-a", 0.123456, 0.987654), b = stroke("piece-b", 6.004999, 0.333333);
	const r = await erased(a, b);
	await r.otherDeviceWrote([stroke("piece-a", 0.123456, 0.987654), stroke("piece-b", 6.004999, 0.333333)], true);
	expect(r.strokes()[0]!.points[0]!.x, "premise: the adopted piece holds the file's rounded place").toBe(0.12);
	r.one.step(undo);
	expect(ids(r.strokes())).toEqual(["S"]);
});

it("guard: this pane moved a piece and undid the move first: the erase still undoes", async () => {
	const r = await erased(stroke("piece-a", 0.3, 0.3), stroke("piece-b", 6, 0));
	r.one.move("piece-a", 0.1, 0.1);
	r.one.step(undo);
	expect(r.strokes()[0]!.points[0]!.x, "premise: the move's undo left float noise").not.toBe(0.3);
	r.one.step(undo);
	expect(ids(r.strokes())).toEqual(["S"]);
});
