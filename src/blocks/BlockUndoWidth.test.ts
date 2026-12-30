import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PEN_WIDTH, strokeFrom } from "../ink/ScribbleErase.fixture";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { emptyPage, parsePage, serializePage, type PageData } from "../model/PageData";
import { PageIdIndex } from "../model/PageIdIndex";
import { invertInkOp, type InkOp } from "../inline/InkHistory";
import { deleteBlockSelection, pasteIntoBlock } from "../inline/InkOverlayBlockLasso";
import type { InkOverlayPlugin } from "../inline/InkOverlay";
import { type BlockLayout, blockLayout } from "./BlockEmbed";
import { blockPageWithStrokes } from "./BlockGrow";
import type { BlockHit, BlockPenSurface } from "./BlockHits";
import {
	applyBlockInkOp,
	bindBlockPermission,
	blockChangeCount,
	blockEraseOp,
	blockMoveInto,
	blockPageRead,
	blockReadStart,
	blockRecolourInto,
	blockShapeInto,
	changeBlockStrokes,
	liveBlockPage,
	moveMark,
	setBlockSaves,
} from "./BlockInkSession";
import { BlockLassoContact, blockStrokesBox } from "./BlockLassoContact";
import { handlePoints, transformEdits } from "../inline/LassoTransform";
import type { PenSample } from "../input/PointerRouter";
import { FakeAdapter, gate } from "../persistence/FakeAdapter";
import { PageStore, contentStamp } from "../persistence/PageStore";
import { BlockPages } from "./BlockEmbedExtension";
import { blockEmbedHost } from "./BlockSvgWiring";
import { blockFrame } from "./BlockSvgWriter";

const ROW = 24;
const MADE = 600;
const CAP = 1000;
const NOTE_ID = "11111111-2222-3333-4444-555555555555";
const BLOCK_1 = `${NOTE_ID}.block1`;

const across = (label: string, x0: number, x1: number): InkStroke => strokeFrom(label, [{ x: x0, y: 20 }, { x: x1, y: 30 }]);
const rightOf = (s: InkStroke): number => s.bbox.x + s.bbox.width;

function penStroke(id: string, x0: number, x1: number, width = PEN_WIDTH): InkStroke {
	const stroke = across(id, x0, x1);
	return { ...stroke, width, bbox: computeBBox(stroke.points, width * 2) };
}

function widenedFromFile(strokes: InkStroke[], locked = false, cap = CAP): PageData {
	const made = { ...emptyPage(BLOCK_1), surface: "block" } as PageData;
	made.blockBox = { width: MADE, height: 3 * ROW };
	made.strokes = [];
	const widened = blockPageWithStrokes(made, strokes, ROW, cap);
	if (locked) widened.blockBox = { ...widened.blockBox!, locked: true };
	return parsePage(serializePage(widened), BLOCK_1).data;
}

function allShown(why: string): void {
	const page = liveBlockPage(BLOCK_1);
	expect(page, `${why}: the block has a live page`).toBeDefined();
	const width = page!.blockBox!.width;
	for (const s of page!.strokes) expect(rightOf(s), `${why}: stroke ${s.id} ends inside the box ${width}`).toBeLessThanOrEqual(width);
}

function lift(stroke: InkStroke, base: PageData | undefined, cap: number): InkOp {
	expect(changeBlockStrokes(BLOCK_1, (list) => [...list, stroke], base, ROW, cap), `premise: the lift of ${stroke.id} saved`).not.toBeNull();
	return { type: "add", path: BLOCK_1, pageId: BLOCK_1, strokes: [stroke] };
}

function madeFromFile(): PageData {
	const made = { ...emptyPage(BLOCK_1), surface: "block" } as PageData;
	made.blockBox = { width: MADE, height: 3 * ROW };
	made.strokes = [];
	return parsePage(serializePage(made), BLOCK_1).data;
}

const boxNow = (): number => liveBlockPage(BLOCK_1)!.blockBox!.width;

function moveStep(ids: string[], dx: number, base?: PageData): InkOp {
	const shown = liveBlockPage(BLOCK_1) ?? base!;
	const from = ids.map((id) => moveMark(shown.strokes.find((s) => s.id === id)!));
	expect(changeBlockStrokes(BLOCK_1, (list) => blockMoveInto(list, ids, dx, 0), base, ROW), "premise: the move saved").not.toBeNull();
	return { type: "move", path: BLOCK_1, pageId: BLOCK_1, strokeIds: ids, dx, dy: 0, from };
}

const sample = (x: number, y: number): PenSample => ({ x, y, pressure: 0.5, timestamp: 0, tiltX: 0, tiltY: 0 });

function hitFor(file: PageData): BlockHit {
	const layout = { rowPx: ROW, cap: CAP, reach: CAP, cam: { x: 0, y: 0, zoom: 1 } } as unknown as BlockLayout;
	const pen: BlockPenSurface = {
		page: () => liveBlockPage(BLOCK_1) ?? file,
		fontZoom: () => 1,
		dpr: () => 1,
		wet: () => null,
		span: () => ({ cap: CAP, reach: CAP }),
		cap: () => CAP,
	};
	const wrap = { isConnected: true, getBoundingClientRect: () => ({ left: 0, top: 0, right: CAP, bottom: 300, width: CAP, height: 300 }) } as unknown as HTMLElement;
	return { wrap, pageId: BLOCK_1, layout: () => layout, pen };
}

function overlayOn(hit: BlockHit, ids: string[]): { o: InkOverlayPlugin; steps: InkOp[] } {
	const steps: InkOp[] = [];
	const selection = {
		revision: 1,
		strokeIds: ids,
		get isEmpty() {
			return this.strokeIds.length === 0;
		},
		clear() {
			this.strokeIds = [];
		},
		prune() {},
		selectExactly(next: string[]) {
			this.strokeIds = next;
		},
	};
	const place = { pageId: BLOCK_1, hit, offset: { x: 0, y: 0 }, corner: { left: 0, top: 0 } };
	const o = {
		selection,
		blockContact: null,
		blockSelectionTag: { ...place, revision: 1, unwatch: () => {} },
		penBlock: place,
		redrawSelectionUI: () => {},
		refreshStrip: () => {},
		dispatchInk: (op: InkOp) => void steps.push(op),
		camera: { snapshot: { zoom: 1 }, screenToWorld: (x: number, y: number) => ({ x, y }) },
		cssScale: 1,
		container: { getBoundingClientRect: () => ({ left: 0, top: 0 }) }, inkInputPanX: () => 0, inkInputPanY: () => 0,
		view: null,
	};
	return { o: o as unknown as InkOverlayPlugin, steps };
}

function lassoMove(hit: BlockHit, ids: string[], x: number, y: number, dx: number, dy: number): InkOp {
	const c = BlockLassoContact.grab(hit, sample(x, y), { x: 0, y: 0 }, 1, new Set(ids), false);
	if (!c) throw new Error("premise: the lasso grabbed the strokes");
	c.move([sample(x + dx, y + dy)]);
	const op = c.lift();
	if (!op) throw new Error("premise: the move recorded a step");
	return op;
}

beforeEach(() => {
	vi.stubGlobal("window", globalThis);
	setBlockSaves({ schedule: () => {} });
	bindBlockPermission(() => true);
});
afterEach(() => {
	setBlockSaves(null);
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe("a widened block after a reopen keeps every stroke inside its box", () => {
	it("U1: a lasso delete of the wide stroke, then Undo: every stroke is inside the box", () => {
		const keep = across("keep", 50, 200);
		const wide = across("wide", 700, 828);
		const file = widenedFromFile([keep, wide]);
		expect(file.blockBox!.width, "premise: the file's box is widened").toBeGreaterThan(MADE);
		expect(liveBlockPage(BLOCK_1), "premise: a reopen, no live page").toBeUndefined();
		const { o, steps } = overlayOn(hitFor(file), ["wide"]);
		expect(deleteBlockSelection(o)).toEqual({ kind: "deleted", count: 1 });
		expect(liveBlockPage(BLOCK_1)!.strokes.map((s) => s.id)).toEqual(["keep"]);
		expect(applyBlockInkOp(invertInkOp(steps[0]!)), "the Undo").toBe(true);
		expect(liveBlockPage(BLOCK_1)!.strokes.map((s) => s.id)).toEqual(["keep", "wide"]);
		allShown("after the Undo");
		expect(liveBlockPage(BLOCK_1)!.blockBox!.width, "the Undo gives back the box the file had").toBe(file.blockBox!.width);
	});

	it("U2: a wide stroke widened with Infinite canvas on, erased after it went off, then Undo, Redo and Undo again: the stroke is inside the box each time it is back", () => {
		const keep = across("keep", 50, 200);
		const far = across("far", 700, 1328);
		const file = widenedFromFile([keep, far], false, Number.POSITIVE_INFINITY);
		expect(file.blockBox!.width, "premise: widened past the pane edge").toBeGreaterThan(CAP);
		const erased = changeBlockStrokes(BLOCK_1, (list) => list.filter((s) => s.id !== "far"), file, ROW, CAP);
		const op = blockEraseOp(BLOCK_1, file.strokes, erased!.strokes);
		if (!op) throw new Error("premise: the erase recorded a step");
		expect(applyBlockInkOp(invertInkOp(op)), "the Undo").toBe(true);
		expect(liveBlockPage(BLOCK_1)!.strokes.map((s) => s.id)).toEqual(["keep", "far"]);
		allShown("after the Undo");
		expect(liveBlockPage(BLOCK_1)!.blockBox!.width, "the Undo gives back the box the file had").toBe(file.blockBox!.width);
		expect(applyBlockInkOp(op), "the Redo").toBe(true);
		expect(liveBlockPage(BLOCK_1)!.strokes.map((s) => s.id)).toEqual(["keep"]);
		expect(applyBlockInkOp(invertInkOp(op)), "the Undo again").toBe(true);
		allShown("after the Undo again");
	});

	it("U3: a lasso move of the wide stroke to the left, then Undo; and a paste of a wide stroke: every stroke is inside the box", () => {
		const keep = across("keep", 50, 200);
		const wide = across("wide", 700, 828);
		const file = widenedFromFile([keep, wide]);
		const hit = hitFor(file);
		const move = lassoMove(hit, ["wide"], 760, 25, -400, 0);
		expect(rightOf(liveBlockPage(BLOCK_1)!.strokes[1]!), "premise: the wide stroke moved left").toBeLessThan(MADE);
		expect(applyBlockInkOp(invertInkOp(move)), "the Undo of the move").toBe(true);
		const xs = (s: InkStroke) => s.points.map((p) => p.x);
		expect(xs(liveBlockPage(BLOCK_1)!.strokes[1]!), "premise: the wide stroke is back where it was").toEqual(xs(wide));
		allShown("after the Undo of the move");
		expect(liveBlockPage(BLOCK_1)!.blockBox!.width, "the Undo gives back the box the file had").toBe(file.blockBox!.width);
		const copy = { ...across("copy", 700, 828), id: "copy" };
		const { o } = overlayOn(hit, []);
		expect(pasteIntoBlock(o, () => [copy]), "the paste").toBe(1);
		allShown("after the paste");
	});

	it("U5: a lasso resize of the wide stroke smaller, then Undo: every stroke is inside the box", () => {
		const keep = across("keep", 50, 200);
		const wide = across("wide", 700, 828);
		const file = widenedFromFile([keep, wide]);
		const hit = hitFor(file);
		const se = handlePoints(blockStrokesBox(file.strokes, new Set(["wide"]))!, 1).se;
		const c = BlockLassoContact.grab(hit, sample(se.x, se.y), { x: 0, y: 0 }, 1, new Set(["wide"]), false, { at: se, input: "pen", backing: 1 });
		expect(c?.isTransform, "premise: the pen-down took the corner handle").toBe(true);
		c!.move([sample(se.x - 100, se.y - 5)]);
		const op = c!.lift();
		expect(op?.type, "premise: the resize recorded a step").toBe("transform");
		const shown = liveBlockPage(BLOCK_1)!.strokes.find((s) => s.id === "wide")!;
		expect(rightOf(shown), "premise: the wide stroke got smaller").toBeLessThan(rightOf(wide) - 20);
		const wideInFile = file.strokes.find((s) => s.id === "wide")!;
		expect(boxNow(), "premise: the box shrank past where the wide stroke ended").toBeLessThan(rightOf(wideInFile));
		expect(applyBlockInkOp(invertInkOp(op!)), "the Undo of the resize").toBe(true);
		allShown("after the Undo of the resize");
		expect(boxNow(), "the Undo gives back the box the file had").toBe(file.blockBox!.width);
	});

	it("U6: an Undo as the first change after a reopen changes nothing: the block stays as its file has it and nothing is saved", () => {
		const keep = across("keep", 50, 200);
		const wide = across("wide", 700, 828);
		const file = widenedFromFile([keep, wide]);
		const { o, steps } = overlayOn(hitFor(file), ["wide"]);
		expect(deleteBlockSelection(o)).toEqual({ kind: "deleted", count: 1 });
		const saved: PageData[] = [];
		setBlockSaves(null);
		setBlockSaves({ schedule: (_id, data) => void saved.push(data) });
		bindBlockPermission(() => true);
		vi.spyOn(console, "warn").mockImplementation(() => {});
		expect(applyBlockInkOp(invertInkOp(steps[0]!)), "the Undo").toBe(true);
		expect(liveBlockPage(BLOCK_1), "the Undo made a live page").toBeUndefined();
		expect(saved, "the Undo saved the block").toEqual([]);
	});
});

describe("a locked block keeps its box through the same actions", () => {
	it("U4: a delete, Undo, Redo, a move and a paste leave a locked box the same size", () => {
		const keep = across("keep", 50, 200);
		const wide = across("wide", 700, 828);
		const file = widenedFromFile([keep, wide], true);
		const box = { ...file.blockBox! };
		expect(box.locked, "premise: locked").toBe(true);
		const hit = hitFor(file);
		const { o, steps } = overlayOn(hit, ["wide"]);
		expect(deleteBlockSelection(o)).toEqual({ kind: "deleted", count: 1 });
		expect(liveBlockPage(BLOCK_1)!.blockBox, "after the delete").toEqual(box);
		expect(applyBlockInkOp(invertInkOp(steps[0]!)), "the Undo").toBe(true);
		expect(liveBlockPage(BLOCK_1)!.blockBox, "after the Undo").toEqual(box);
		expect(applyBlockInkOp(steps[0]!), "the Redo").toBe(true);
		expect(liveBlockPage(BLOCK_1)!.blockBox, "after the Redo").toEqual(box);
		lassoMove(hit, ["keep"], 120, 25, 100, 0);
		expect(liveBlockPage(BLOCK_1)!.blockBox, "after the move").toEqual(box);
		const { o: o2 } = overlayOn(hit, []);
		expect(pasteIntoBlock(o2, () => [{ ...across("copy", 300, 400), id: "copy" }])).toBe(1);
		expect(liveBlockPage(BLOCK_1)!.blockBox, "after the paste").toEqual(box);
	});
});

describe("two steps back past a step at the pane edge", () => {
	it("U7: widened with Infinite canvas on, two erases at the pane edge, then Undo, Undo: every stroke is inside the box", () => {
		const keep = across("keep", 50, 200);
		const mid = across("mid", 300, 400);
		const far = across("far", 700, 1328);
		const file = widenedFromFile([keep, mid, far], false, Number.POSITIVE_INFINITY);
		expect(file.blockBox!.width, "premise: widened past the pane edge").toBeGreaterThan(CAP);
		const e1 = changeBlockStrokes(BLOCK_1, (list) => list.filter((s) => s.id !== "far"), file, ROW, CAP);
		const op1 = blockEraseOp(BLOCK_1, file.strokes, e1!.strokes)!;
		const e2 = changeBlockStrokes(BLOCK_1, (list) => list.filter((s) => s.id !== "mid"), file, ROW, CAP);
		const op2 = blockEraseOp(BLOCK_1, e1!.strokes, e2!.strokes)!;
		expect(applyBlockInkOp(invertInkOp(op2)), "the first Undo").toBe(true);
		allShown("after the first Undo");
		expect(applyBlockInkOp(invertInkOp(op1)), "the second Undo").toBe(true);
		expect(liveBlockPage(BLOCK_1)!.strokes.map((s) => s.id)).toEqual(["keep", "mid", "far"]);
		allShown("after the second Undo");
	});

	it("U8: widened with Infinite canvas on, a lasso delete of the far stroke, a pen stroke at the pane edge, then Undo, Undo: every stroke is inside the box", () => {
		const keep = across("keep", 50, 200);
		const far = across("far", 700, 1328);
		const file = widenedFromFile([keep, far], false, Number.POSITIVE_INFINITY);
		expect(file.blockBox!.width, "premise: widened past the pane edge").toBeGreaterThan(CAP);
		const { o, steps } = overlayOn(hitFor(file), ["far"]);
		expect(deleteBlockSelection(o)).toEqual({ kind: "deleted", count: 1 });
		const addOp = lift(across("new", 250, 300), file, CAP);
		expect(applyBlockInkOp(invertInkOp(addOp)), "the first Undo").toBe(true);
		allShown("after the first Undo");
		expect(applyBlockInkOp(invertInkOp(steps[0]!)), "the second Undo").toBe(true);
		expect(liveBlockPage(BLOCK_1)!.strokes.map((s) => s.id)).toEqual(["keep", "far"]);
		allShown("after the second Undo");
	});

	it("U9 control: widened with Infinite canvas on, two lasso deletes (no cap given), then Undo, Undo: every stroke is inside the box", () => {
		const keep = across("keep", 50, 200);
		const mid = across("mid", 300, 400);
		const far = across("far", 700, 1328);
		const file = widenedFromFile([keep, mid, far], false, Number.POSITIVE_INFINITY);
		const hit = hitFor(file);
		const first = overlayOn(hit, ["far"]);
		expect(deleteBlockSelection(first.o)).toEqual({ kind: "deleted", count: 1 });
		const second = overlayOn(hit, ["mid"]);
		expect(deleteBlockSelection(second.o)).toEqual({ kind: "deleted", count: 1 });
		expect(applyBlockInkOp(invertInkOp(second.steps[0]!)), "the first Undo").toBe(true);
		allShown("after the first Undo");
		expect(applyBlockInkOp(invertInkOp(first.steps[0]!)), "the second Undo").toBe(true);
		allShown("after the second Undo");
	});

	it("U10: widened at a wider pane with Infinite canvas off, the pane narrowed, an erase and a pen stroke at the new pane edge, then Undo, Undo: every stroke is inside the box", () => {
		const keep = across("keep", 50, 200);
		const far = across("far", 700, 1328);
		const file = widenedFromFile([keep, far], false, 1400);
		expect(file.blockBox!.width, "premise: widened past the narrower pane's edge").toBeGreaterThan(CAP);
		const e1 = changeBlockStrokes(BLOCK_1, (list) => list.filter((s) => s.id !== "far"), file, ROW, CAP);
		const op1 = blockEraseOp(BLOCK_1, file.strokes, e1!.strokes)!;
		const addOp = lift(across("dot", 300, 340), file, CAP);
		expect(applyBlockInkOp(invertInkOp(addOp)), "the first Undo").toBe(true);
		allShown("after the first Undo");
		expect(applyBlockInkOp(invertInkOp(op1)), "the second Undo").toBe(true);
		expect(liveBlockPage(BLOCK_1)!.strokes.map((s) => s.id)).toEqual(["keep", "far"]);
		allShown("after the second Undo");
	});

	it("U11: widened inside the pane edge, two erases at that same edge, then Undo, Undo: the box keeps its room past the ink", () => {
		const keep = across("keep", 50, 200);
		const wide = across("wide", 700, 828);
		const file = widenedFromFile([keep, wide]);
		expect(file.blockBox!.width, "premise: widened past the made width").toBeGreaterThan(MADE);
		expect(file.blockBox!.width, "premise: inside the pane edge").toBeLessThan(CAP);
		const e1 = changeBlockStrokes(BLOCK_1, (list) => list.filter((s) => s.id !== "wide"), file, ROW, CAP);
		const op1 = blockEraseOp(BLOCK_1, file.strokes, e1!.strokes)!;
		const e2 = changeBlockStrokes(BLOCK_1, (list) => list.filter((s) => s.id !== "keep"), file, ROW, CAP);
		const op2 = blockEraseOp(BLOCK_1, e1!.strokes, e2!.strokes)!;
		expect(applyBlockInkOp(invertInkOp(op2)), "the first Undo").toBe(true);
		expect(applyBlockInkOp(invertInkOp(op1)), "the second Undo").toBe(true);
		expect(liveBlockPage(BLOCK_1)!.strokes.map((s) => s.id)).toEqual(["keep", "wide"]);
		allShown("after the second Undo");
		const back = liveBlockPage(BLOCK_1)!;
		const far = Math.max(...back.strokes.map(rightOf));
		expect(back.blockBox!.width, "the room past the ink is back").toBeCloseTo(far + 3 * ROW, 6);
	});
});

describe("an Undo or a Redo widens the box only for the strokes it brings back", () => {
	it("U12 control: Infinite canvas on, a stroke written far right, Undo, Redo: the box is the one the pen gave it", () => {
		lift(across("keep", 50, 200), madeFromFile(), Number.POSITIVE_INFINITY);
		const far = lift(across("far", 500, 1300), undefined, Number.POSITIVE_INFINITY);
		const atLift = boxNow();
		expect(atLift, "premise: widened past the pane edge").toBeGreaterThan(CAP);
		expect(applyBlockInkOp(invertInkOp(far)), "the Undo").toBe(true);
		expect(applyBlockInkOp(far), "the Redo").toBe(true);
		expect(boxNow(), "after the Redo").toBe(atLift);
		allShown("after the Redo");
	});

	it("U13: Infinite canvas off, a stroke written past the pane edge, Undo, Redo: the box stays at the pane edge, as the pen left it", () => {
		lift(across("keep", 50, 200), madeFromFile(), CAP);
		const far = lift(across("far", 500, 1300), undefined, CAP);
		const atLift = boxNow();
		expect(atLift, "premise: the box stopped at the pane edge").toBe(CAP);
		expect(rightOf(liveBlockPage(BLOCK_1)!.strokes[1]!), "premise: the stroke runs past it").toBeGreaterThan(CAP);
		expect(applyBlockInkOp(invertInkOp(far)), "the Undo").toBe(true);
		expect(applyBlockInkOp(far), "the Redo").toBe(true);
		expect(boxNow(), "after the Redo").toBe(atLift);
	});

	it("U14: Infinite canvas off, a stroke written past the pane edge, then a dot, Undo the dot: the box stays at the pane edge", () => {
		lift(across("far", 500, 1300), madeFromFile(), CAP);
		const atFar = boxNow();
		expect(atFar, "premise: the box stopped at the pane edge").toBe(CAP);
		const dot = lift(across("dot", 300, 340), undefined, CAP);
		expect(applyBlockInkOp(invertInkOp(dot)), "the Undo of the dot").toBe(true);
		expect(boxNow(), "after the Undo of the dot").toBe(atFar);
	});

	it("U15: Infinite canvas off, a stroke written past the pane edge, recoloured, Undo the recolour: the box stays at the pane edge", () => {
		lift(across("far", 500, 1300), madeFromFile(), CAP);
		const atFar = boxNow();
		expect(atFar, "premise: the box stopped at the pane edge").toBe(CAP);
		const was = liveBlockPage(BLOCK_1)!.strokes[0]!.color;
		expect(changeBlockStrokes(BLOCK_1, (list) => blockRecolourInto(list, ["far"], [was], ["#d33"]))).not.toBeNull();
		const recolour: InkOp = { type: "recolour", path: BLOCK_1, pageId: BLOCK_1, strokeIds: ["far"], before: [was], after: ["#d33"] };
		expect(applyBlockInkOp(invertInkOp(recolour)), "the Undo of the recolour").toBe(true);
		expect(liveBlockPage(BLOCK_1)!.strokes[0]!.color, "premise: the colour is back").toBe(was);
		expect(boxNow(), "after the Undo of the recolour").toBe(atFar);
	});

	it("U16: widened with Infinite canvas on, its far stroke erased at the pane edge, a stroke written past the edge, then a dot, Undo the dot: the box stays at the pane edge", () => {
		const keep = across("keep", 50, 200);
		const far = across("far", 700, 1328);
		const file = widenedFromFile([keep, far], false, Number.POSITIVE_INFINITY);
		expect(file.blockBox!.width, "premise: widened past the pane edge").toBeGreaterThan(CAP);
		expect(changeBlockStrokes(BLOCK_1, (list) => list.filter((s) => s.id !== "far"), file, ROW, CAP)).not.toBeNull();
		lift(across("cut", 500, 1300), undefined, CAP);
		const atCut = boxNow();
		expect(atCut, "premise: the box stopped at the pane edge").toBe(CAP);
		const dot = lift(across("dot", 300, 340), undefined, CAP);
		expect(applyBlockInkOp(invertInkOp(dot)), "the Undo of the dot").toBe(true);
		expect(boxNow(), "after the Undo of the dot").toBe(atCut);
	});

	it("U17: U7's two erases and two Undos, then a read of the block's own save after the first erase is joined: every stroke is inside the box", () => {
		const keep = across("keep", 50, 200);
		const far = across("far", 700, 1328);
		const file = widenedFromFile([keep, far], false, Number.POSITIVE_INFINITY);
		const e1 = changeBlockStrokes(BLOCK_1, (list) => list.filter((s) => s.id !== "far"), file, ROW, CAP);
		const op1 = blockEraseOp(BLOCK_1, file.strokes, e1!.strokes)!;
		const read = { count: blockChangeCount(BLOCK_1), base: liveBlockPage(BLOCK_1) };
		const savedE1 = parsePage(serializePage(e1!), BLOCK_1).data;
		const e2 = changeBlockStrokes(BLOCK_1, (list) => list.filter((s) => s.id !== "keep"), file, ROW, CAP);
		const op2 = blockEraseOp(BLOCK_1, e1!.strokes, e2!.strokes)!;
		expect(applyBlockInkOp(invertInkOp(op2)), "the first Undo").toBe(true);
		expect(applyBlockInkOp(invertInkOp(op1)), "the second Undo").toBe(true);
		allShown("premise: after the second Undo");
		blockPageRead(BLOCK_1, savedE1, read);
		expect(liveBlockPage(BLOCK_1)!.strokes.map((s) => s.id).sort(), "the join keeps both strokes").toEqual(["far", "keep"]);
		allShown("after the read is joined");
	});

	it("U18: U7's two erases with a dot written before them, then three Undos, the third taking the dot out: every stroke is inside the box", () => {
		const keep = across("keep", 50, 200);
		const far = across("far", 700, 1328);
		const file = widenedFromFile([keep, far], false, Number.POSITIVE_INFINITY);
		const dot = lift(across("dot", 300, 340), file, CAP);
		const start = liveBlockPage(BLOCK_1)!.strokes;
		const e1 = changeBlockStrokes(BLOCK_1, (list) => list.filter((s) => s.id !== "far"), file, ROW, CAP);
		const op1 = blockEraseOp(BLOCK_1, start, e1!.strokes)!;
		const e2 = changeBlockStrokes(BLOCK_1, (list) => list.filter((s) => s.id !== "keep"), file, ROW, CAP);
		const op2 = blockEraseOp(BLOCK_1, e1!.strokes, e2!.strokes)!;
		expect(applyBlockInkOp(invertInkOp(op2)), "the first Undo").toBe(true);
		expect(applyBlockInkOp(invertInkOp(op1)), "the second Undo").toBe(true);
		allShown("after the second Undo");
		expect(applyBlockInkOp(invertInkOp(dot)), "the third Undo").toBe(true);
		expect(liveBlockPage(BLOCK_1)!.strokes.map((s) => s.id).sort()).toEqual(["far", "keep"]);
		allShown("after the third Undo");
	});

	it("U23: Redo of a clipped stroke after Undo and Redo of an erase stops at the pane edge", () => {
		const file = widenedFromFile([penStroke("keep", 50, 200), penStroke("far", 700, 1328)], false, Number.POSITIVE_INFINITY);
		expect(file.blockBox!.width).toBeCloseTo(1404.4, 6);
		const erased = changeBlockStrokes(BLOCK_1, (list) => list.filter((s) => s.id !== "far"), file, ROW, CAP);
		const erase = blockEraseOp(BLOCK_1, file.strokes, erased!.strokes)!;
		const cut = penStroke("cut", 500, 1300);
		const add = lift(cut, undefined, CAP);
		expect(rightOf(cut)).toBeGreaterThan(CAP);
		expect(boxNow()).toBe(CAP);

		expect(applyBlockInkOp(invertInkOp(add))).toBe(true);
		expect(applyBlockInkOp(invertInkOp(erase))).toBe(true);
		expect(liveBlockPage(BLOCK_1)!.strokes).toEqual(file.strokes);
		allShown("after Undo brings the far stroke back");
		expect(applyBlockInkOp(erase)).toBe(true);
		expect(boxNow()).toBe(MADE);
		expect(applyBlockInkOp(add)).toBe(true);
		expect(liveBlockPage(BLOCK_1)!.strokes).toEqual([file.strokes[0], cut]);
		expect(boxNow(), "Redo keeps the whole stroke but only shows what was visible at lift").toBe(CAP);
	});
});

describe("an Undo puts a moved, resized or turned stroke back inside the box", () => {
	it("U19: widened, the far stroke moved left, a dot at the pane edge, Undo the dot, Undo the move: every stroke is inside the box", () => {
		const file = widenedFromFile([across("keep", 50, 200), across("far", 700, 1328)], false, Number.POSITIVE_INFINITY);
		const move = moveStep(["far"], -600, file);
		expect(boxNow(), "premise: the box shrank with the move").toBeLessThan(CAP);
		const dot = lift(across("dot", 300, 340), undefined, CAP);
		expect(applyBlockInkOp(invertInkOp(dot)), "the Undo of the dot").toBe(true);
		expect(applyBlockInkOp(invertInkOp(move)), "the Undo of the move").toBe(true);
		allShown("after the Undo of the move");
	});

	it("U20: widened, the far stroke moved left, an erase at the pane edge, Undo the erase, Undo the move: every stroke is inside the box", () => {
		const file = widenedFromFile([across("keep", 50, 200), across("far", 700, 1328)], false, Number.POSITIVE_INFINITY);
		const move = moveStep(["far"], -600, file);
		const before = liveBlockPage(BLOCK_1)!.strokes;
		const erased = changeBlockStrokes(BLOCK_1, (list) => list.filter((s) => s.id !== "keep"), undefined, ROW, CAP);
		const erase = blockEraseOp(BLOCK_1, before, erased!.strokes)!;
		expect(applyBlockInkOp(invertInkOp(erase)), "the Undo of the erase").toBe(true);
		expect(applyBlockInkOp(invertInkOp(move)), "the Undo of the move").toBe(true);
		allShown("after the Undo of the move");
	});

	it("U21: widened, the far stroke moved left twice, a dot at the pane edge, then three Undos: every stroke is inside the box each time", () => {
		const file = widenedFromFile([across("keep", 50, 200), across("far", 700, 1328)], false, Number.POSITIVE_INFINITY);
		const first = moveStep(["far"], -300, file);
		const second = moveStep(["far"], -300);
		const dot = lift(across("dot", 300, 340), undefined, CAP);
		expect(applyBlockInkOp(invertInkOp(dot)), "the Undo of the dot").toBe(true);
		expect(applyBlockInkOp(invertInkOp(second)), "the Undo of the second move").toBe(true);
		allShown("after the Undo of the second move");
		expect(applyBlockInkOp(invertInkOp(first)), "the Undo of the first move").toBe(true);
		allShown("after the Undo of the first move");
	});

	it("U22: widened, the far stroke resized smaller with the lasso, a dot at the pane edge, Undo the dot, Undo the resize: every stroke is inside the box", () => {
		const file = widenedFromFile([across("keep", 50, 200), across("far", 700, 1328)], false, Number.POSITIVE_INFINITY);
		const far = file.strokes.find((s) => s.id === "far")!;
		const edits = transformEdits(file.strokes, ["far"], { pivot: { x: far.bbox.x, y: far.bbox.y }, scale: 0.3, angle: 0 }, () => 0);
		const strokeIds = [...edits.strokeIds];
		const before = [...edits.before];
		const after = [...edits.after];
		expect(changeBlockStrokes(BLOCK_1, (list) => blockShapeInto(list, strokeIds, before, after), file, ROW), "premise: the resize saved").not.toBeNull();
		const resize: InkOp = { type: "transform", path: BLOCK_1, pageId: BLOCK_1, strokeIds, before, after };
		expect(boxNow(), "premise: the box shrank past where the stroke ended").toBeLessThan(rightOf(far));
		const dot = lift(across("dot", 300, 340), undefined, CAP);
		expect(applyBlockInkOp(invertInkOp(dot)), "the Undo of the dot").toBe(true);
		expect(applyBlockInkOp(invertInkOp(resize)), "the Undo of the resize").toBe(true);
		allShown("after the Undo of the resize");
	});

	it("U24: Undo of a move finds the original stroke after reading the rounded save", () => {
		const far = penStroke("far", 700.005, 1328.005, 2.2005);
		lift(far, madeFromFile(), Number.POSITIVE_INFINITY);
		const move = moveStep(["far"], -600);
		const moved = liveBlockPage(BLOCK_1)!;
		const read = blockReadStart(BLOCK_1, moved);
		const saved = parsePage(serializePage(moved), BLOCK_1).data;
		blockPageRead(BLOCK_1, saved, read);
		expect(rightOf(saved.strokes[0]!) - rightOf(moved.strokes[0]!)).toBeCloseTo(0.006, 9);
		const dot = lift(across("dot", 300, 340), undefined, CAP);
		expect(applyBlockInkOp(invertInkOp(dot))).toBe(true);
		expect(boxNow()).toBeLessThan(CAP);
		expect(applyBlockInkOp(invertInkOp(move))).toBe(true);
		const restored = liveBlockPage(BLOCK_1)!.strokes[0]!;
		expect(rightOf(restored)).toBeCloseTo(rightOf(far) + 0.006, 9);
		allShown("after Undo of the move across a save and read");
	});

	it("U25: Undo of a quarter turn after a dot at the pane edge shows the original stroke", () => {
		const far = strokeFrom("far", [{ x: 700, y: 240 }, { x: 1120, y: 250 }]);
		const file = widenedFromFile([far], false, Number.POSITIVE_INFINITY);
		const ids = new Set(["far"]);
		const box = blockStrokesBox(file.strokes, ids)!;
		const knob = handlePoints(box, 1).rotate;
		const contact = BlockLassoContact.grab(hitFor(file), sample(knob.x, knob.y), { x: 0, y: 0 }, 1, ids, false, {
			at: knob, input: "pen", backing: 1,
		})!;
		const centerY = box.y + box.height / 2;
		contact.move([sample(knob.x + centerY - knob.y, centerY)]);
		expect(contact.frame?.step?.angle).toBeCloseTo(Math.PI / 2, 6);
		const turn = contact.lift()!;
		expect(turn.type).toBe("transform");
		expect(boxNow()).toBeLessThan(CAP);
		const dot = lift(across("dot", 300, 340), undefined, CAP);
		expect(applyBlockInkOp(invertInkOp(dot))).toBe(true);
		expect(applyBlockInkOp(invertInkOp(turn))).toBe(true);
		expect(liveBlockPage(BLOCK_1)!.strokes).toEqual(file.strokes);
		allShown("after Undo of the turn");
	});
});

describe("Width diagnostic", () => {
	const page = () => liveBlockPage(BLOCK_1)!;
	const x = (p: PageData) => p.strokes.find((s) => s.id === "far")!.points.map((pt) => pt.x);

	async function open(initial: PageData) {
		const adapter = new FakeAdapter();
		const app = { vault: { adapter } };
		const store = new PageStore(app, ".handwriting");
		const host = blockEmbedHost({ app, store, pageIds: new PageIdIndex(), register() {} } as unknown as Parameters<typeof blockEmbedHost>[0]);
		const pages = new BlockPages(host);
		const key = ".handwriting/" + BLOCK_1 + ".json";
		const bytes = () => adapter.files.get(key)!;
		adapter.externalWrite(key, serializePage(initial));
		let scheduled = 0;
		setBlockSaves({
			schedule(id, p) {
				expect(id).toBe(BLOCK_1);
				scheduled++;
				store.schedule(id, p);
			},
		});
		bindBlockPermission(() => true);
		let reads = 0;
		let hold: { entered: ReturnType<typeof gate>; release: ReturnType<typeof gate> } | undefined;
		const original = adapter.read.bind(adapter);
		adapter.read = async (path) => {
			if (path === key) {
				reads++;
				if (hold) {
					const current = hold;
					hold = undefined;
					current.entered.release();
					await current.release.promise;
				}
			}
			return original(path);
		};
		const start = async (defer = false) => {
			const stamp = contentStamp(bytes());
			expect(store.hasQueuedWrite(BLOCK_1)).toBe(false);
			expect(store.latestUnlanded(BLOCK_1)).toBeNull();
			expect(pages.peek(BLOCK_1, stamp)).toBeUndefined();
			const before = reads;
			const wait = { entered: gate(), release: gate() };
			if (defer) hold = wait;
			const reading = pages.load(BLOCK_1, stamp);
			if (defer) await Promise.race([wait.entered.promise, reading.then(() => { throw Error("Read did not reach adapter"); })]);
			return async () => {
				wait.release.release();
				expect(await reading).toBe(true);
				expect(reads).toBeGreaterThan(before);
				const loaded = pages.peek(BLOCK_1, stamp)!;
				expect(loaded).toBeTruthy();
				expect(store.knownHash.get(BLOCK_1)).toBe(stamp);
				return loaded;
			};
		};
		const read = async () => (await start())();
		const flush = async () => {
			expect(store.latestUnlanded(BLOCK_1)).not.toBeNull();
			expect(await store.flushPage(BLOCK_1)).toBe(true);
			expect(store.hasQueuedWrite(BLOCK_1)).toBe(false);
			expect(store.latestUnlanded(BLOCK_1)).toBeNull();
			expect(store.knownHash.get(BLOCK_1)).toBe(contentStamp(bytes()));
			expect([...adapter.files.keys()]).toEqual([key]);
			return parsePage(bytes(), BLOCK_1).data;
		};
		expect(liveBlockPage(BLOCK_1)).toBeUndefined();
		const first = await read();
		return { start, read, flush, first, count: () => scheduled };
	}

	function seed(made: number, left: number, right: number) {
		const p = madeFromFile();
		p.blockBox!.width = made;
		const stroke = strokeFrom("far", [{ x: left, y: 100 }, { x: right, y: 120 }]);
		const far = { ...stroke, width: 2.2, bbox: computeBBox(stroke.points, 4.4) };
		return blockPageWithStrokes(p, [far], ROW, 1500);
	}

	function grabbed(dx: number) {
		const current = page();
		const hit = hitFor(current);
		const layout = blockLayout(current.blockBox!, 800, ROW, 1, { room: 1500, infinite: false })!;
		expect(layout.cam.zoom).toBe(1);
		expect(layout.cap).toBe(1500);
		const { cssWidth: width, cssHeight: height } = layout;
		hit.layout = () => layout;
		hit.pen!.span = () => ({ cap: layout.cap, reach: layout.reach });
		hit.pen!.cap = () => layout.cap;
		const wrap = { isConnected: true, getBoundingClientRect: () => ({ left: 0, top: 0, right: width, bottom: height, width, height }) } as unknown as HTMLElement;
		const op = lassoMove({ ...hit, wrap }, ["far"], 800, 110, dx, 0);
		expect(op).toMatchObject({ type: "move", dx, dy: 0 });
		return op;
	}

	for (const c of [
		{ id: "W1 two fractional lasso moves", made: 800, a: 700.08, b: 1328.06, steps: [-300.0625, -300.125] },
		{ id: "W2 independent fractional steps", made: 600, a: 550, b: 1327.99, steps: [-249.995, -199.996] },
		{ id: "W3 control with one read", made: 800, a: 700.08, b: 1328.06, steps: [-300.0625, -300.125], skipLast: true },
		{ id: "W4 control with integer moves", made: 800, a: 700.08, b: 1328.06, steps: [-300, -300] },
		{ id: "W1 ten fractional lasso moves", made: 800, a: 700.08, b: 1328.06, steps: Array.from({ length: 10 }, (_, i) => i % 2 ? -60.125 : -60.0625) },
		{ id: "W2 ten independent fractional steps", made: 600, a: 550, b: 1327.99, steps: [-249.995, -199.996, ...Array.from({ length: 8 }, () => -9.996)] },
		{ id: "Ten moves that round to the left", made: 600, a: 700, b: 1328, steps: Array.from({ length: 10 }, () => -60.006) },
	]) {
		it(c.id + " keep the original width through saves and Undo", async () => {
			const vault = await open(seed(c.made, c.a, c.b));
			expect(x(vault.first)).toEqual([c.a, c.b]);
			const initial = boxNow();
			expect(initial).toBeCloseTo(c.b + 76.4, 9);
			const moves: InkOp[] = [];
			for (const dx of c.steps) {
				moves.push(c.made === 800 ? grabbed(dx) : moveStep(["far"], dx));
				await vault.flush();
				if (!c.skipLast || moves.length < c.steps.length) await vault.read();
			}
			const lasso = c.made === 800;
			const last = x(page());
			const distance = c.steps.reduce((total, dx) => total + dx, 0);
			const back = lasso ? x(vault.first) : last.map((value) => value - distance);
			for (const move of [...moves].reverse()) {
				expect(applyBlockInkOp(invertInkOp(move))).toBe(true);
				for (const s of page().strokes) expect.soft(rightOf(s), "live stroke after Undo").toBeLessThanOrEqual(boxNow());
			}
			const restored = await vault.flush();
			expect(vault.count()).toBe(2 * c.steps.length);
			expect(restored.strokes.map((s) => s.id)).toEqual(["far"]);
			x(page()).forEach((value, i) => expect(value).toBeCloseTo(back[i]!, 9));
			expect(x(restored)).toEqual(x(page()).map((value) => Math.round(value * 100) / 100));
			expect(blockFrame(restored)!.width).toBeGreaterThanOrEqual(rightOf(restored.strokes[0]!));
			expect(blockFrame(restored)!.width).toBeGreaterThanOrEqual(initial);
			expect(boxNow()).toBeGreaterThanOrEqual(initial);
			if (c.steps.length === 10) {
				await vault.read();
				const settled = x(page());
				expect(applyBlockInkOp(invertInkOp(moves[0]!))).toBe(true);
				expect(x(page())).toEqual(settled);
				for (const move of moves) expect(applyBlockInkOp(move)).toBe(true);
				const final = moves[moves.length - 1]!;
				if (lasso && (final.type !== "move" || !final.after)) throw new Error("premise: the lasso move kept its shapes");
				const ahead = final.type === "move" && final.after ? final.after[0]!.points.map((pt) => pt.x) : x(restored).map((value) => value + distance);
				x(page()).forEach((value, i) => expect(value).toBeCloseTo(ahead[i]!, 9));
				await vault.flush();
			}
		});
	}

	it("A joined read keeps the ink from the file visible without borrowing its empty margin", () => {
		const file = madeFromFile();
		const read = blockReadStart(BLOCK_1, file);
		lift(penStroke("local", 50, 200), file, CAP);
		const other = widenedFromFile([penStroke("remote", 700, 1328)], false, Number.POSITIVE_INFINITY);
		blockPageRead(BLOCK_1, other, read);
		expect(page().strokes.map((s) => s.id)).toEqual(["remote", "local"]);
		expect(boxNow()).toBe(rightOf(other.strokes[0]!));
		allShown("after a remote stroke joins");
	});

	for (const late of [false, true]) {
		it(late ? "W8 U23 older wide file returns after redo" : "W7 control U23 file returns before erase", async () => {
			const vault = await open(widenedFromFile([penStroke("keep", 50, 200), penStroke("far", 701, 1329)], false, Number.POSITIVE_INFINITY));
			moveStep(["far"], -1);
			const file = await vault.flush();
			expect(x(file)).toEqual([700, 1328]);
			expect(file.blockBox!.width).toBe(1404.4);
			const finish = await vault.start(true);
			if (!late) await finish();
			const erased = changeBlockStrokes(BLOCK_1, (list) => list.filter((s) => s.id !== "far"), file, ROW, CAP)!;
			const erase = blockEraseOp(BLOCK_1, file.strokes, erased.strokes)!;
			const cut = penStroke("cut", 500, 1300);
			const add = lift(cut, undefined, CAP);
			expect(boxNow()).toBe(CAP);
			expect(applyBlockInkOp(invertInkOp(add))).toBe(true);
			expect(applyBlockInkOp(invertInkOp(erase))).toBe(true);
			expect(applyBlockInkOp(erase)).toBe(true);
			expect(applyBlockInkOp(add)).toBe(true);
			const before = boxNow();
			expect(page().strokes.map((s) => s.id)).toEqual(["keep", "cut"]);
			if (late) {
				const beforeRead = vault.count();
				await finish();
				expect(vault.count(), "the join replaces the pending save").toBe(beforeRead + 1);
			}
			const after = boxNow();
			const stored = await vault.flush();
			expect(stored.strokes.map((s) => s.id)).toEqual(["keep", "cut"]);
			expect(stored.strokes[1]!.points.map((pt) => pt.x)).toEqual([500, 1300]);
			expect.soft(before, "U23 guard before any delayed read").toBe(CAP);
			expect.soft(after, "the read keeps the clipped width").toBe(CAP);
			expect(stored.blockBox!.width, "the file keeps the clipped width").toBe(CAP);
		});
	}

	function reader(initial: PageData) {
		const adapter = new FakeAdapter();
		const app = { vault: { adapter } };
		const store = new PageStore(app, ".handwriting");
		const host = blockEmbedHost({ app, store, pageIds: new PageIdIndex(), register() {} } as unknown as Parameters<typeof blockEmbedHost>[0]);
		const pages = new BlockPages(host);
		const key = ".handwriting/" + BLOCK_1 + ".json";
		const bytes = () => adapter.files.get(key)!;
		const replace = (p: PageData) => adapter.externalWrite(key, serializePage(p));
		replace(initial);
		const pending = () => store.latestUnlanded(BLOCK_1);
		const saves: string[] = [];
		setBlockSaves({
			schedule(id, p) {
				expect(id).toBe(BLOCK_1);
				saves.push(serializePage(p));
				store.schedule(id, p);
			},
		});
		bindBlockPermission(() => true);
		const read = () => pages.load(BLOCK_1, contentStamp(bytes()));
		async function capture() {
			const stamp = contentStamp(bytes());
			const enter = gate(), release = gate();
			expect(pending()).toBeNull();
			expect(pages.peek(BLOCK_1, stamp)).toBeUndefined();
			const original = adapter.read.bind(adapter);
			adapter.read = async (path) => {
				const text = await original(path);
				if (path === key) {
					adapter.read = original;
					expect(contentStamp(text)).toBe(stamp);
					enter.release();
					await release.promise;
				}
				return text;
			};
			const result = read();
			await Promise.race([enter.promise, result.then(() => { throw Error("The read missed the block file"); })]);
			return () => {
				release.release();
				return result;
			};
		}
		async function drain() {
			expect(pending()).not.toBeNull();
			expect(await store.flushPage(BLOCK_1)).toBe(true);
			expect(pending()).toBeNull();
			expect(store.hasQueuedWrite(BLOCK_1)).toBe(false);
			const saved = parsePage(bytes(), BLOCK_1);
			expect(saved.damaged).toBeFalsy();
			const reopened = await new PageStore(app, ".handwriting").load(BLOCK_1);
			expect(reopened?.data).toEqual(saved.data);
			return saved.data;
		}
		return { adapter, store, pages, key, bytes, replace, pending, saves, read, capture, drain };
	}

	const decoded = (p: PageData) => parsePage(serializePage(p), BLOCK_1).data;
	const far = (p: PageData) => p.strokes.find((s) => s.id === "far")!;
	const state = (p: PageData) => ({
		ink: p.strokes, box: p.blockBox, frame: blockFrame(p), extra: p.unknownTop, fields: p.unknownByObject,
	});

	describe("When a saved block finishes loading", () => {
		for (const late of [false, true]) {
			const order = late ? " after the edit" : " before the edit";
			for (const action of ["move again", "Redo", "change color", "Undo beside another pen", "Undo a fractional move", "Undo"] as const) {
				it(action + order, async () => {
					const fractional = action === "Undo a fractional move";
					const peer = action === "Undo beside another pen";
					const first = fractional ? seed(600, 550, 1327.99) : seed(800, 700, 1328);
					if (peer) first.strokes.unshift(penStroke("keep", 55, 190));
					const v = reader(first);
					expect(await v.read()).toBe(true);
					if (fractional) {
						moveStep(["far"], -249.995);
						await v.drain();
						expect(await v.read()).toBe(true);
					}
					const moved = fractional ? moveStep(["far"], -199.996) : grabbed(-600);
					let incoming = await v.drain();
					if (action === "Redo") {
						expect(applyBlockInkOp(invertInkOp(moved))).toBe(true);
						incoming = await v.drain();
						incoming.unknownTop.caseRevision = "wide";
					}
					if (peer) incoming.strokes[0]!.color = "#56801f";
					if (peer || action === "Redo") v.replace(incoming);
					const finish = await v.capture();
					if (!late) expect(await finish()).toBe(true);
					let next: InkOp;
					if (action === "move again") next = invertInkOp(moveStep(["far"], 244));
					else if (action === "change color") {
						const before = [far(page()).color];
						expect(changeBlockStrokes(BLOCK_1, (list) => blockRecolourInto(list, ["far"], before, ["#d33"]))).not.toBeNull();
						next = invertInkOp({ type: "recolour", path: BLOCK_1, pageId: BLOCK_1, strokeIds: ["far"], before, after: ["#d33"] });
					} else {
						next = action === "Redo" ? invertInkOp(moved) : moved;
						expect(applyBlockInkOp(invertInkOp(next))).toBe(true);
					}
					const local = page();
					if (late) expect.soft(v.pending()).toBeNull();
					else expect(v.pending()).toEqual(local);
					const expected = { ...incoming, blockBox: local.blockBox, strokes: [...incoming.strokes.slice(0, -1), far(local)] };
					const onDisk = decoded(expected);
					const narrow = action === "Redo" || action === "change color";
					expect(x(onDisk)).toEqual(fractional ? [300.01, 1077.99] : narrow ? [100, 728] : action === "move again" ? [344, 972] : [700, 1328]);
					expect(onDisk.blockBox!.width).toBe(fractional ? 1154.39 : narrow || action === "move again" ? 804.4 : 1404.4);
					expect(onDisk.blockBox!.madeWidth).toBe(fractional ? 600 : 800);
					if (action === "change color") expect(far(local).color).toBe("#d33");
					const count = v.saves.length;
					if (late) expect(await finish()).toBe(true);
					expect(v.pages.held(BLOCK_1)?.page).toEqual(incoming);
					expect(v.saves.length).toBe(count + Number(late));
					expect.soft(state(page()), "shown after loading").toEqual(state(expected));
					expect.soft(state(v.pending()!), "next save").toEqual(state(expected));
					expect.soft(state(await v.drain()), "cold reopen").toEqual(state(onDisk));
					const applied = applyBlockInkOp(next);
					expect.soft(applied, "the next history step is still available").toBe(true);
					if (applied) {
						const again = await v.drain();
						expect.soft(x(again)).toEqual(x(incoming));
						expect.soft(far(again).color).toBe(far(incoming).color);
						expect.soft(again.blockBox).toEqual(incoming.blockBox);
						if (peer) expect(again.strokes[0]!.color).toBe("#56801f");
					}
				});
			}

			it("the newer color survives " + (late ? "the older reply arriving last" : "both replies in order"), async () => {
				const blue = seed(800, 700, 1328);
				far(blue).color = "#1100dd";
				const v = reader(blue);
				const older = contentStamp(v.bytes());
				const finish = await v.capture();
				if (!late) expect(await finish()).toBe(true);
				const green = seed(800, 700, 1328);
				far(green).color = "#22aa22";
				v.replace(green);
				const newer = contentStamp(v.bytes());
				expect(await v.read()).toBe(true);
				expect(far(page()).color).toBe("#22aa22");
				if (late) {
					await finish();
					expect.soft(v.pages.peek(BLOCK_1, older)).toBeUndefined();
				}
				expect.soft(v.pages.held(BLOCK_1)).toEqual({ stamp: newer, page: decoded(green) });
				expect.soft(state(page())).toEqual(state(decoded(green)));
				expect(v.pending()).toBeNull();
				expect(v.saves).toHaveLength(0);
				expect(parsePage(v.bytes(), BLOCK_1).data).toEqual(decoded(green));
				const local = penStroke("local", 50, 80);
				lift(local, undefined, 1500);
				const expected = blockPageWithStrokes(decoded(green), [...decoded(green).strokes, local], ROW, 1500);
				expect.soft(state(v.pending()!)).toEqual(state(expected));
				const reopened = await v.drain();
				expect.soft(state(reopened)).toEqual(state(decoded(expected)));
				expect(reopened.blockBox!.width).toBe(1404.4);
				expect(reopened.blockBox!.madeWidth).toBe(800);
				const versions = [...v.adapter.files.values()].map((s) => parsePage(s, BLOCK_1).data);
				expect(versions.some((p) => p.strokes.some((s) => s.id === "far" && s.color === "#22aa22"))).toBe(true);
			});
		}
	});

	function line(id: string, a: number, b: number, color: string) {
		const s = penStroke(id, a, b, 2.2);
		s.color = color;
		s.points[0]!.pressure = 0.35;
		s.points[1]!.pressure = 0.85;
		return s;
	}

	function bluePage() {
		const p = madeFromFile();
		p.blockBox = { width: 800, height: 96 };
		p.strokes = [line("blue", 100, 200, "#1100dd")];
		p.unknownTop.paper = "cream";
		p.unknownByObject.blue = { nib: "fine" };
		return p;
	}

	type Reader = ReturnType<typeof reader>;
	const ids = (p: PageData) => p.strokes.map((s) => s.id);
	const mark = () => lift(line("local", 50, 80, "#222222"), undefined, CAP);

	async function pauseStat(v: Reader, earlier: boolean) {
		const stat = v.adapter.stat.bind(v.adapter);
		const entered = gate(), release = gate();
		v.adapter.stat = async (path) => {
			if (path !== v.key) return stat(path);
			v.adapter.stat = stat;
			const before = earlier ? await stat(path) : null;
			entered.release();
			await release.promise;
			return before ?? stat(path);
		};
		const reading = v.pages.load(BLOCK_1, "first");
		await Promise.race([entered.promise, reading.then(() => { throw Error("No stat of the live file"); })]);
		return () => {
			release.release();
			return reading;
		};
	}

	function keptInk(v: Reader, latest: PageData, local: string[]) {
		const main = parsePage(v.bytes(), BLOCK_1).data;
		expect(ids(main).filter((id) => local.includes(id))).toEqual(local);
		expect(main.unknownTop.paper).toBe("cream");
		expect(main.unknownByObject.blue).toEqual({ nib: "fine" });
		const copies = [...v.adapter.files].filter(([path]) => path !== v.key && path.includes("conflict"));
		const kept = copies.map(([, text]) => {
			const result = parsePage(text, BLOCK_1);
			expect(result.damaged).toBeFalsy();
			return result.data;
		});
		for (const stroke of decoded(latest).strokes) {
			expect([main, ...kept].some((p) => p.strokes.some((s) => s.id === stroke.id && s.color === stroke.color &&
				JSON.stringify(s.points) === JSON.stringify(stroke.points) && s.width === stroke.width)), stroke.id + " survived").toBe(true);
		}
		return copies.map(([, text]) => text);
	}

	describe("Newer ink survives the next save", () => {
		for (const earlier of [false, true]) {
			const when = earlier ? " after the file time was read" : " before the file time was read";
			it("red arrives" + when, async () => {
				const blue = bluePage();
				const v = reader(blue);
				const prior = v.adapter.mtimes.get(v.key);
				const resume = await pauseStat(v, earlier);
				expect(await v.read()).toBe(true);
				expect(ids(page())).toEqual(["blue"]);
				const latest = { ...blue, strokes: [...blue.strokes, line("red", 350, 400, "#ff0000")] };
				v.replace(latest);
				const red = v.bytes();
				const mtime = v.adapter.mtimes.get(v.key);
				expect(mtime).not.toBe(prior);
				await resume();
				expect(v.store.knownMtime.get(BLOCK_1)).toBe(earlier ? prior : mtime);
				expect(v.store.knownHash.get(BLOCK_1)).toBe(contentStamp(red));
				mark();
				const saved = await v.drain();
				keptInk(v, latest, ["local"]);
				expect(ids(saved)).toEqual(["blue", "red", "local"]);
			});

		}
	});

	async function pauseLookup(v: Reader, target: string) {
		const reached = gate(), release = gate();
		const exists = v.adapter.exists.bind(v.adapter);
		v.adapter.exists = async (path) => {
			if (path === target) {
				v.adapter.exists = exists;
				reached.release();
				await release.promise;
			}
			return exists(path);
		};
		const read = v.read();
		await Promise.race([reached.promise, read.then(() => { throw Error("Missing lookup of " + target); })]);
		return () => {
			release.release();
			return read;
		};
	}

	describe("A save overlaps a file read", () => {
		it("a delayed file read cannot replace a newer baseline or leave a needless copy", async () => {
			const first = bluePage();
			const v = reader(first);
			await v.read();
			const middle = { ...first, strokes: [...first.strokes, line("green", 260, 320, "#22aa22")] };
			v.replace(middle);
			expect(v.bytes()).toBe(serializePage(middle));
			const second = await pauseLookup(v, v.store.saveTmpFor(v.key));
			const last = { ...middle, strokes: [...middle.strokes, line("red", 350, 400, "#ff0000")] };
			v.replace(last);
			const newest = v.bytes();
			const third = await pauseLookup(v, v.store.carrierFor(v.key));
			expect(v.store.knownHash.get(BLOCK_1)).toBe(contentStamp(newest));
			await second();
			expect.soft(v.store.knownHash.get(BLOCK_1)).toBe(contentStamp(newest));
			await third();
			expect(v.pages.held(BLOCK_1)?.page).toEqual(decoded(last));
			expect(page()).toEqual(decoded(last));
			mark();
			expect(ids(await v.drain())).toEqual(["blue", "green", "red", "local"]);
			expect(keptInk(v, last, ["local"])).toEqual([]);
		});
	});

	for (const width of [950, 1200]) {
		it("the saved original width " + width + " sets the same scale on either side of the lift", async () => {
			async function run(late: boolean) {
				setBlockSaves(null);
				const start = bluePage();
				start.strokes = [];
				const v = reader(start);
				expect(await v.read()).toBe(true);
				const incoming = decoded(start);
				incoming.unknownTop.revision = 2;
				incoming.blockBox!.width = width;
				expect(incoming.blockBox!.madeWidth).toBeUndefined();
				incoming.strokes.push(line("remote", 100, 200, "#22aa22"));
				v.replace(incoming);
				const resume = await v.capture();
				if (!late) await resume();
				lift(line("local", 50, 200, "#222222"), undefined, CAP);
				if (late) await resume();
				expect(v.pending()).toEqual(page());
				const cold = await v.drain();
				expect(cold).toEqual(decoded(page()));
				expect.soft(cold.blockBox).toEqual({ width, height: 120 });
				const layout = blockLayout(cold.blockBox!, 600, ROW, 1, { room: 600, margin: 0, infinite: false })!;
				expect.soft(layout.cam.zoom).toBe(600 / width);
				return { saved: state(cold), bytes: v.bytes(), scale: layout.cam.zoom,
					drawing: cold.strokes.map((s) => s.points.map((p) => [p.x * layout.cam.zoom, p.y * layout.cam.zoom])) };
			}
			const first = await run(false);
			expect(await run(true)).toEqual(first);
		});
	}

	describe("Retained ink has the same visible endpoints in either read order", () => {
		for (const action of ["two size taps", "erase to 800", "erase to 1200"]) {
			for (const late of [false, true]) {
				it(action + (late ? " during the read" : " after the read"), async () => {
					const { drawBlockChanges, setBlockLock } = await import("./BlockInkSession");
					const { blockPictureFrame } = await import("./BlockSvgWriter");
					const { inkToSvgSliced } = await import("../ink/SvgExport");
					const taps = action === "two size taps";
					const madeWidth = action === "erase to 1200" ? 1200 : 800;
					const start = bluePage();
					if (taps) {
						start.strokes = [];
						start.unknownByObject = {};
					} else {
						start.strokes.push(line("far", 700, 1180, "#22aa22"));
						start.blockBox = { width: 1200, height: 120, madeWidth: 800 };
					}
					const v = reader(start);
					expect(await v.read()).toBe(true);
					const incoming = decoded(start);
					incoming.unknownTop.revision = 2;
					if (taps) incoming.strokes = [line("remote", 700, 1328, "#22aa22")];
					incoming.blockBox = { width: taps ? 1404.4 : 1256.4, height: 120, madeWidth };
					v.replace(incoming);
					const resume = await v.capture();
					const paint = vi.fn();
					const stop = drawBlockChanges(BLOCK_1, paint);
					try {
						if (!late) expect(await resume()).toBe(true);
						if (taps) {
							expect(setBlockLock(BLOCK_1, "toggle", undefined, ROW, CAP)).toBe(true);
							expect(page().blockBox?.locked).toBe(true);
							expect(setBlockLock(BLOCK_1, "toggle", undefined, ROW, CAP)).toBe(true);
						} else {
							expect(changeBlockStrokes(BLOCK_1, (list) => list.filter((s) => s.id !== "far"), undefined, ROW, 1200)).not.toBeNull();
						}
						if (late) {
							expect(v.pending()).toBeNull();
							expect(await resume()).toBe(true);
						}
						expect(paint).toHaveBeenLastCalledWith(page());
					} finally { stop(); }
					const width = taps ? 1404.4 : madeWidth;
					const expected = decoded({ ...incoming, strokes: incoming.strokes.slice(0, 1),
						blockBox: taps ? incoming.blockBox : { width, height: 120 } });
					expect(v.pending()).toEqual(page());
					expect(decoded(page())).toEqual(expected);
					const cold = await v.drain();
					expect(cold).toEqual(expected);
					expect(v.bytes()).toBe(serializePage(expected));
					const pane = taps ? 1000 : 600;
					const layout = blockLayout(cold.blockBox!, pane, ROW, 1, { room: pane, margin: 0, infinite: false })!;
					expect(layout.cam.zoom).toBe(pane / width);
					const s = cold.strokes[0]!, tip = s.points.at(-1)!;
					expect(rightOf(s)).toBeCloseTo(taps ? 1332.4 : 204.4, 8);
					expect(rightOf(s) * layout.cam.zoom).toBeLessThanOrEqual(layout.cssWidth);
					expect([tip.x * layout.cam.zoom, tip.y * layout.cam.zoom]).toEqual([(taps ? 1328 : 200) * (pane / width), 30 * (pane / width)]);
					const marker = { pageId: BLOCK_1, stamp: contentStamp(v.bytes()) };
					const svg = await inkToSvgSliced(cold.strokes, marker, async () => true, 4, undefined, blockPictureFrame(cold)!);
					expect(svg).toBe(await inkToSvgSliced(expected.strokes, marker, async () => true, 4, undefined, { x: 0, y: 0, width, height: 120 }));
				});
			}
		}
	});

	describe("The same box in either read order", () => {
		for (const action of [
			"unlock and relock", "erase and lock", "erase and toggle", "two toggles", "lock then unlock",
			"room beyond a long line", "missing original width", "explicit original width",
			"one hundredth past the edge", "narrow pane", "supplied narrow cap",
		]) {
			it(action, async () => {
				const { setBlockLock } = await import("./BlockInkSession");
				async function run(late: boolean) {
					setBlockSaves(null);
					const erase = action.startsWith("erase");
					const toggle = action === "two toggles" || action === "lock then unlock";
					const relock = action === "unlock and relock";
					const pane = action === "narrow pane" || action === "supplied narrow cap";
					const start = bluePage();
					if (erase) {
						start.strokes = [line("far", 700, 1328, "#222222")];
						start.blockBox = { width: 1400, madeWidth: 800, height: 96 };
					} else if (!pane) {
						start.strokes = [];
						if (relock) start.blockBox!.locked = true;
						if (action === "room beyond a long line") start.blockBox!.height = 100;
					}
					const v = reader(start);
					if (pane) {
						const empty = { ...start, strokes: [] };
						lift(start.strokes[0]!, empty, 1400);
						await v.drain();
					} else await v.read();
					const incoming = decoded(start);
					incoming.unknownTop.revision = 2;
					if (erase || toggle) incoming.blockBox!.locked = true;
					if (action === "room beyond a long line" || action === "one hundredth past the edge" || pane) {
						const end = pane ? 1100 : action === "one hundredth past the edge" ? 923.606 : 1328;
						incoming.strokes.push(line("remote", pane ? 500 : 700, end, "#22aa22"));
						incoming.blockBox = { width: end + 76.4, madeWidth: 800, height: 96 };
					} else if (action.endsWith("original width")) {
						incoming.blockBox!.width = 950;
						if (action.startsWith("explicit")) incoming.blockBox!.madeWidth = 800;
						incoming.strokes.push(line("remote", 100, 200, "#22aa22"));
					}
					v.replace(incoming);
					const resume = await v.capture();
					if (!late) await resume();
					const lock = (on: boolean | "toggle") => expect(setBlockLock(BLOCK_1, on, undefined, ROW, CAP)).toBe(true);
					if (erase) {
						expect(changeBlockStrokes(BLOCK_1, () => [], undefined, ROW, CAP)).not.toBeNull();
						lock(action === "erase and lock" ? true : "toggle");
					} else if (toggle || relock) {
						if (relock) lock(false);
						lift(line("cut", 50, 1300, "#222222"), undefined, CAP);
						if (relock) lock(true);
						else if (action === "two toggles") { lock("toggle"); lock("toggle"); }
						else { lock(true); lock(false); }
					} else {
						const narrow = blockLayout(page().blockBox!, 600, ROW, 1, { room: 600, infinite: false })!;
						const cap = action === "supplied narrow cap" ? 600 : pane ? narrow.cap : CAP;
						if (pane && late) {
							expect(narrow.cam.zoom).toBe(0.75);
							expect(narrow.cap).toBe(800);
						}
						lift(line("local", 50, pane ? 60 : 200, "#222222"), undefined, cap);
					}
					if (late) await resume();
					const live = page();
					expect(v.pending()).toEqual(live);
					const saved = await v.drain();
					expect(saved).toEqual(decoded(live));
					if (relock || toggle) expect(saved.strokes.at(-1)!.points.at(-1)!.x).toBe(1300);
					if (pane || action === "one hundredth past the edge") {
						const width = pane ? 600 : 1000;
						const layout = blockLayout(saved.blockBox!, width, ROW, 1, { room: width, infinite: false })!;
						expect(layout.cam.zoom).toBeCloseTo(Math.min(1, width / saved.blockBox!.width), 10);
					}
					return { box: live.blockBox, saved: state(saved) };
				}
				const before = await run(false);
				const after = await run(true);
				expect.soft(after.box).toEqual(before.box);
				expect.soft(after.saved).toEqual(before.saved);
			});
		}
	});

	type Edit = "move" | "resize" | "resize from the first point" | "turn" | "color" | "stretch" | "translate";

	function editBlue(edit: Edit): InkOp {
		const s = page().strokes.find((s) => s.id === "blue")!;
		const strokeIds = [s.id], path = BLOCK_1, pageId = BLOCK_1;
		const change = (f: (list: InkStroke[]) => InkStroke[] | null) =>
			expect(changeBlockStrokes(path, f, undefined, ROW, 1500)).not.toBeNull();
		if (edit === "move" || edit === "translate") {
			const dx = edit === "move" ? 50 : 600;
			change((list) => blockMoveInto(list, strokeIds, dx, 0));
			return { type: "move", path, pageId, strokeIds, dx, dy: 0, from: [moveMark(s)] };
		}
		if (edit === "color") {
			const before = [s.color], after = ["#0000ff"];
			change((list) => blockRecolourInto(list, strokeIds, before, after));
			return { type: "recolour", path, pageId, strokeIds, before, after };
		}
		const a = s.points[0]!, b = s.points.at(-1)!;
		const pivot = edit === "resize from the first point" ? a : { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
		const transform = transformEdits([s], strokeIds, {
			pivot, scale: edit === "turn" ? 1 : 0.5, angle: edit === "turn" ? Math.PI / 2 : 0,
		}, () => 0);
		const before = [...transform.before], after = [...transform.after];
		if (edit === "stretch") {
			const points = s.points.map((p, i) => ({ ...p, x: i ? 1300 : 700 }));
			after[0] = { points, width: s.width, bbox: computeBBox(points, 2 * s.width) };
		}
		change((list) => blockShapeInto(list, strokeIds, before, after));
		return { type: "transform", path, pageId, strokeIds, before, after };
	}

	describe("The last change to a line survives loading", () => {
		for (const edit of ["stretch", "translate", "color"] as const) {
			for (const order of ["read first", "edit first", "retry after loading"]) {
				it(edit + " with the " + order, async () => {
					const initial = bluePage();
					if (edit === "translate") initial.strokes = [line("blue", 100, 700, "#1100dd")];
					const v = reader(initial);
					await v.read();
					initial.unknownTop.revision = "fresh";
					v.replace(initial);
					const resume = await pauseLookup(v, v.store.carrierFor(v.key));
					if (order === "read first") await resume();
					const op = editBlue(edit);
					if (order !== "read first") {
						expect.soft(v.pending()).toBeNull();
						await resume();
					}
					if (order === "retry after loading") {
						v.adapter.failWriteTimes = 1;
						expect(await v.store.flushPage(BLOCK_1)).toBe(false);
						expect(v.pending()).not.toBeNull();
					}
					const first = await v.drain();
					if (edit !== "color") {
						expect(first.strokes[0]!.points.map((p) => p.x)).toEqual([700, 1300]);
						expect(first.blockBox!.width).toBe(1376.4);
					}
					expect.soft(parsePage(v.bytes(), BLOCK_1).data.strokes).toEqual(first.strokes);
					const undone = applyBlockInkOp(invertInkOp(op));
					expect.soft(undone, "Undo still finds this change").toBe(true);
					if (!undone) return;
					expect.soft((await v.drain()).strokes).toEqual(decoded(initial).strokes);
					expect(applyBlockInkOp(op)).toBe(true);
					expect.soft((await v.drain()).strokes).toEqual(first.strokes);
				});
			}
		}

		for (const kind of ["locked", "locked with peer", "unlocked with peer", "long line"]) {
			const long = kind === "long line", locked = kind.startsWith("locked");
			const actions: Edit[] = long ? ["resize", "resize from the first point", "turn"] : ["move", "resize", "turn", "color"];
			for (const edit of actions) {
				it(edit + " on a " + kind + " block through Undo and Redo", async () => {
					const initial = bluePage();
					const s = initial.strokes[0]!;
					s.color = "#222222";
					s.points.forEach((p, i) => { p.y = long ? 300 + 20 * i : 120 + 10 * i; });
					if (long) s.points[1]!.x = 500;
					s.bbox = computeBBox(s.points, 2 * s.width);
					initial.blockBox!.height = long ? 720 : 480;
					if (locked) initial.blockBox!.locked = true;
					const v = reader(initial);
					await v.read();
					const incoming = decoded(initial);
					incoming.unknownTop.revision = 2;
					if (kind.includes("peer")) incoming.strokes.push(line("peer", 260, 320, "#22aa22"));
					v.replace(incoming);
					const resume = await v.capture();
					const op = editBlue(edit);
					const changed = page().strokes[0]!;
					expect(changed).not.toEqual(s);
					const expected = decoded({ ...incoming, strokes: [changed, ...incoming.strokes.slice(1)] });
					await resume();
					expect.soft(page().strokes[0]).toEqual(changed);
					expect.soft(v.pending()!.strokes[0]).toEqual(changed);
					const saved = await v.drain();
					expect.soft(saved.strokes).toEqual(expected.strokes);
					if (locked) expect(saved.blockBox).toEqual(initial.blockBox);
					const undo = applyBlockInkOp(invertInkOp(op));
					expect.soft(undo, "Undo this exact edit").toBe(true);
					if (!undo) return;
					expect.soft((await v.drain()).strokes).toEqual(incoming.strokes);
					expect(applyBlockInkOp(op)).toBe(true);
					expect.soft((await v.drain()).strokes).toEqual(expected.strokes);
				});
			}
		}

		for (const edit of ["color", "move", "resize", "turn", "stretch", "Undo move", "Undo erase", "no edit"] as const) {
			for (const remove of [true, false]) {
				if (!remove && edit !== "color" && edit !== "move") continue;
				it(edit + (remove ? " during removal by another pen" : " while another pen changes the same line"), async () => {
					const first = bluePage();
					first.strokes.push(line("peer", 260, 320, "#22aa22"));
					const v = reader(first);
					await v.read();
					const move = edit === "Undo move" ? editBlue("move") : null;
					if (move) await v.drain();
					const incoming = decoded(first);
					if (remove) incoming.strokes.shift();
					else incoming.strokes[0] = edit === "move" ? line("blue", 700, 1328, "#1100dd") : line("blue", 100, 200, "#ff0000");
					if (!remove && edit === "move") incoming.blockBox = { width: 1404.4, height: 120, madeWidth: 800 };
					v.replace(incoming);
					const peerBytes = v.bytes();
					const resume = await v.capture();
					if (edit === "no edit") {
						await resume();
						expect(ids(page())).toEqual(["peer"]);
						expect(v.pending()).toBeNull();
						return;
					}
					let next: InkOp;
					if (edit === "Undo erase") {
						const before = page().strokes;
						const gone = changeBlockStrokes(BLOCK_1, (list) => list.slice(1), undefined, ROW, CAP)!;
						next = blockEraseOp(BLOCK_1, before, gone.strokes)!;
						expect(applyBlockInkOp(invertInkOp(next))).toBe(true);
					} else if (edit === "Undo move") {
						next = move!;
						expect(applyBlockInkOp(invertInkOp(next))).toBe(true);
					} else next = invertInkOp(editBlue(edit));
					const local = page();
					await resume();
					const landed = await v.drain();
					expect.soft(landed.strokes).toEqual(decoded(local).strokes);
					expect.soft(landed.blockBox).toEqual(decoded(local).blockBox);
					if (!remove) expect.soft([...v.adapter.files.values()], "recoverable peer revision").toContain(peerBytes);
					const applied = applyBlockInkOp(next);
					expect.soft(applied, "the next step was not spent").toBe(true);
					if (applied) {
						const changed = await v.drain();
						expect.soft(changed.strokes.at(-1)).toEqual(decoded(first).strokes.at(-1));
					}
				});
			}
		}
	});

	describe("A late read preserves the order of crossing lines", () => {
		for (const action of ["cut", "two cuts", "Undo erase"]) {
			for (const late of [false, true]) {
				it(action + (late ? " before the read returns" : " after the read returns"), async () => {
					const { splitStrokeByCircle } = await import("../ink/Eraser");
					const { inkToSvg } = await import("../ink/SvgExport");
					const p = bluePage();
					const middle = line("middle", 100, 500, "#dd3311");
					middle.points = Array.from({ length: 41 }, (_, i) => ({ x: 100 + 10 * i, y: 100, pressure: 0.5, t: i * 4 }));
					middle.bbox = computeBBox(middle.points, 4.4);
					const top = line("top", 180, 180, "#22aa22");
					top.points[0]!.y = 50;
					top.points[1]!.y = 150;
					top.bbox = computeBBox(top.points, 4.4);
					p.blockBox!.height = 240;
					p.strokes = action === "two cuts" ? [middle] : action === "cut" ? [...p.strokes, middle, top] : [middle, top];
					const v = reader(p);
					await v.read();
					let serial = 0;
					const split = (s: InkStroke, x: number) => splitStrokeByCircle(s, x, 100, 20, () => "piece" + ++serial);
					const incoming = decoded(p);
					incoming.unknownTop.revision = 3;
					let undo: InkOp | undefined;
					if (action === "Undo erase") {
						const before = page().strokes;
						const gone = changeBlockStrokes(BLOCK_1, (list) => list.slice(1), undefined, ROW, CAP)!;
						undo = blockEraseOp(BLOCK_1, before, gone.strokes)!;
						await v.drain();
						incoming.strokes.shift();
					} else if (action === "two cuts") {
						incoming.strokes = split(middle, 340);
						expect(incoming.strokes).toHaveLength(2);
					}
					v.replace(incoming);
					const resume = await v.capture();
					if (!late) await resume();
					let next: InkOp;
					if (undo) {
						expect(applyBlockInkOp(invertInkOp(undo))).toBe(true);
						next = undo;
					} else {
						const before = page().strokes;
						const cut = changeBlockStrokes(BLOCK_1, (list) => list.flatMap((s) =>
							s.id === "middle" || s.id.startsWith("piece") ? split(s, 300) : [s]), undefined, ROW, CAP)!;
						next = invertInkOp(blockEraseOp(BLOCK_1, before, cut.strokes)!);
					}
					const expected = page();
					if (late) await resume();
					expect.soft(ids(page()), "paint order").toEqual(ids(expected));
					const saved = await v.drain();
					expect.soft(ids(saved), "file order").toEqual(ids(expected));
					expect.soft(inkToSvg(saved.strokes), "SVG order").toBe(inkToSvg(decoded(expected).strokes));
					expect(applyBlockInkOp(next)).toBe(true);
					const back = await v.drain();
					if (action === "two cuts" && late) expect.soft(ids(back)).toEqual(["middle"]);
					else expect.soft(ids(back)).toEqual(ids(incoming));
				});
			}
		}
	});
});
