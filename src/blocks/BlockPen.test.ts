import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Text } from "@codemirror/state";
import { InkOverlayPlugin, inlineInk, instances, setShapeSnap } from "../inline/InkOverlay";
import { StrokeIndex } from "../ink/StrokeIndex";
import { DEFAULT_PEN } from "../ink/PenStyle";
import { computeBBox, type BBox, type InkStroke } from "../ink/Stroke";
import type { CameraState } from "../camera/coordinates";
import { DamageLedger } from "../ink/DamageLedger";
import { FrontierCache } from "../inline/FrontierCache";
import { InsertSpaceRows } from "../inline/InsertSpace";
import { SelectionModel } from "../objects/SelectionModel";
import { clearInkClipboard, clipboardSize, copyInk } from "../inline/InkClipboard";
import { invertInkOp, type InkOp } from "../inline/InkHistory";
import { InlinePenRouter } from "../inline/InlinePenRouter";
import { markToolPicked, toolPickedHere } from "../inline/MouseInk";
import { penInkEnabled, resetPenInkForTest, setPenInk } from "../inline/PenInk";
import { keepCameraBeforePenDown, selectionTouchAfterSettle } from "../inline/InkOverlayPenPath";
import { resetPenOnlyForTest, setPenOnly } from "../inline/PenOnlyTouch";
import type { TransformParams } from "../inline/LassoTransform";
import { LineAnchors, type LineLayout } from "../inline/LineAnchor";
import { emptyPage, serializePage, type PageData } from "../model/PageData";
import { FakeAdapter, gate } from "../persistence/FakeAdapter";
import { PageStore } from "../persistence/PageStore";
import { blockLayout } from "./BlockEmbed";
import { fittedBlockBox } from "./BlockGrow";
import { BlockInkWidget, BlockMarks, BlockPages, blockEmbedsIn } from "./BlockEmbedExtension";
import { BlockSvgWriter } from "./BlockSvgWriter";
import { blockSvgHost, writeBlockPicturesOnSaves, type AskedBlockSaves } from "./BlockSvgWiring";
import { hostOn } from "./blockCopyHost.test.util";
import { blockAt, listBlock } from "./BlockHits";
import { beginBlockContact, bindBlockPermission, blockContactDown, blockPageRead, blockReadStart, changeBlockStrokes, drawBlockChanges, endBlockContact, forgetBlockPage, liveBlockPage, setBlockLock, setBlockSaves } from "./BlockInkSession";
import { fakeEl, installFakeWindow, penEvent, recorder } from "../../test/routerHarness";

const PATH = "block-pen.md";
const NOTE_ID = "11111111-2222-3333-4444-555555555555";
const BLOCK_1 = `${NOTE_ID}.block1`;
const DOC = Text.of(Array.from({ length: 20 }, (_, i) => `line ${i + 1} words`));
const SIG = { width: 892, fontPx: 26, charWidth: 14 };

const LEFT = 100;
const TOP = 200;
const ROW = 24;
const FONT_ZOOM = 2;
const LAYOUT = blockLayout({ width: 300, height: 72 }, 600, ROW, FONT_ZOOM)!;

function stroke(id: string, points: Array<{ x: number; y: number }>): InkStroke {
	const width = 2;
	const pts = points.map((p, i) => ({ x: p.x, y: p.y, pressure: 0.5, t: i * 8 }));
	return { id, color: "#000", width, tool: "pen", points: pts, bbox: computeBBox(pts, width * 2), createdAt: 1 } as InkStroke;
}

function blockPage(strokes: InkStroke[] = []): PageData {
	const page = emptyPage(BLOCK_1);
	page.surface = "block";
	page.blockBox = { width: 300, height: 72 };
	page.strokes = strokes;
	return page;
}

function layoutOf(heights: number[]): LineLayout {
	const tops = [0];
	for (const h of heights) tops.push(tops.at(-1)! + h);
	return { lines: DOC.lines, lineText: (n) => DOC.line(n).text, lineTop: (n) => tops[n - 1]!, pxPerWorld: 1 };
}

let saved: Array<{ pageId: string; data: PageData }>;
let unlist: (() => void) | null;

beforeEach(() => {
	vi.useFakeTimers();
	setShapeSnap(false);
	saved = [];
	unlist = null;
	setBlockSaves({ schedule: (pageId, data) => void saved.push({ pageId, data }) });
	bindBlockPermission(() => true);
	inlineInk.applyRemove(PATH, inlineInk.strokes(PATH).map((s) => s.id));
});

afterEach(() => {
	unlist?.();
	setBlockSaves(null);
	setShapeSnap(true);
	inlineInk.applyRemove(PATH, inlineInk.strokes(PATH).map((s) => s.id));
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

function rig(base: PageData = blockPage()) {
	const v = Object.create(InkOverlayPlugin.prototype) as any;
	const ops: InkOp[] = [];
	const ctx = { beginPath: vi.fn(), moveTo(){}, lineTo(){}, quadraticCurveTo(){}, bezierCurveTo(){}, closePath(){}, arc(){}, ellipse(){}, rect(){}, clip(){},
		fill: vi.fn(), stroke: vi.fn(), fillRect: vi.fn(), clearRect(){}, setTransform(){}, save(){}, restore(){} };
	const wet = { clear(){}, clearStroke(){}, countPainted: () => 0, appendPoint: vi.fn(), beginStroke: vi.fn(), contactHalfWidth: () => 1, head: () => null };
	const tail = { clear: vi.fn(), clearAll(){}, drawHead: vi.fn(), configureInlineBacking(){}, placeInline(){}, restoreFullSurface(){}, prepareLive: vi.fn() };
	const anchors = new LineAnchors(() => layoutOf(Array.from({ length: 20 }, () => 40)));
	anchors.setSignature(SIG);
	anchors.drawn(1, 20);
	anchors.drawn(1, 20, true, true);
	const view = { hasFocus: true, dom: { ownerDocument: { defaultView: { setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms), clearTimeout: (id: number) => clearTimeout(id) } } } };
	Object.assign(v, { mode: "ink", strokePenGesture: true, strokeRawMax: 0, mouseStroke: false, strokeGain: 1,
		builder: null, frameTicking: false, scrollsDuringStroke: 0, scale: 1, cssScale: 1, cssWidth: 800, cssHeight: 900,
		container: { getBoundingClientRect: () => ({ left: 0, top: 0 }) }, wet, penStyle: { ...DEFAULT_PEN }, highlighterStyle: { ...DEFAULT_PEN }, activeStyle: { ...DEFAULT_PEN }, rawLastMoveT: 0, rawLastMoveX: 0, rawLastMoveY: 0,
		strokeIndex: new StrokeIndex(), indexDirty: true, repaintQueued: false, activeWet: wet, highlightWet: wet,
		highlightWetCanvas: { setCssStyles(){} }, tail, committedCtx: ctx, highlightCtx: ctx,
		damage: { addRect(){}, addAll(){} }, eraserEl: null, frame: { end(){}, cancel(){}, begin(){} },
		viewportPan: { x: 0, y: 0 }, previewInkOffset: 0,
		boundReadout: { floorX: 0, floorY: 0, bx: 0, width: 0, rawX: 0, cx: 0, rawY: 0, cy: 0, dragFrame: false, neverZoomed: false, steady: false, next: 0, fromScale: 0, fromScaleValid: false, restCeilX: 0, startX: 0, startY: 0, lastX: 0, lastY: 0, bounded: false, settling: false },
		selection: { clear(){}, prune(){}, isEmpty: true }, selectionDeleteKeys: { reset(){} },
		erased: [], erasePieces: new Set(), eraseFrom: [], eraseWhole: true, predReal: [], predLastTail: [],
		camera: { snapshot: { x: 0, y: 0, zoom: 1 }, screenToWorld: (x: number, y: number) => ({ x, y }) },
		view,
		filePath: () => PATH, updateHandwritingPageClass(){}, repaintPath(){}, updateExtent(){}, recordCommitDiagnostics(){},
		scheduleRepaint(){}, hidePenCursor(){}, hideEraserCursor(){}, showEraserCursor(){}, schedulePresentProbe(){}, drawPredictedTail(){},
		syncCamera(){}, recordPenDownState(){}, ensurePenTools(){}, startFrameTicker(){}, stopFrameTicker(){}, probeSample(){},
		backingNow: () => 1, dispatchInk: (op: InkOp) => ops.push(op),
		lineAnchorState: anchors,
	});
	const wrap = {
		isConnected: true,
		getBoundingClientRect: () => ({ left: LEFT, top: TOP, right: LEFT + LAYOUT.cssWidth, bottom: TOP + LAYOUT.cssHeight }),
	} as unknown as HTMLElement;
	unlist = listBlock(view as never, {
		sourcePath: PATH,
		picturePath: "Original.block1.svg",
		wrap,
		pageId: BLOCK_1,
		layout: () => LAYOUT,
		pen: { page: () => liveBlockPage(BLOCK_1) ?? base, fontZoom: () => FONT_ZOOM, dpr: () => 1, wet: () => null },
	});
	const draw = (points: Array<[number, number]>, buttons = 1, beforeLift?: () => void): void => {
		const [x0, y0] = points[0]!;
		v.penDown({ x: x0, y: y0, pressure: 0.5, timestamp: 0 }, { pointerType: "pen", pointerId: 7, buttons, button: 0, clientX: x0, clientY: y0 });
		points.slice(1).forEach(([x, y], i) => {
			const t = (i + 1) * 8;
			v.penRaw([{ x, y, pressure: 0.5, timestamp: t }], { timeStamp: t, shiftKey: false });
		});
		beforeLift?.();
		v.penUp({ type: "pointerup", pointerType: "pen", pointerId: 7, buttons: 0, pressure: 0 });
	};
	return { v, ops, wet, ctx, draw };
}

const at = (x: number, y: number): [number, number] => [LEFT + x * LAYOUT.cam.zoom, TOP + y * LAYOUT.cam.zoom];

describe("a pen-down in a drawn block writes in the block", () => {
	it("the stroke goes into the block, in block units, and the step names the block page", () => {
		const old = stroke("old", [{ x: 2, y: 2 }, { x: 8, y: 4 }]);
		const { ops, draw } = rig(blockPage([old]));
		draw([at(5, 10), at(15, 20), at(25, 30)]);
		expect(ops.map((op) => [op.type, op.path, op.pageId]), "one step, naming the block page").toEqual([["add", BLOCK_1, BLOCK_1]]);
		const added = (ops[0] as Extract<InkOp, { type: "add" }>).strokes;
		expect(added).toHaveLength(1);
		const pts = added[0]!.points;
		expect([pts[0]!.x, pts[0]!.y], "the first point is not in block units").toEqual([expect.closeTo(5, 3), expect.closeTo(10, 3)]);
		expect([pts.at(-1)!.x, pts.at(-1)!.y], "the last point is not in block units").toEqual([expect.closeTo(25, 3), expect.closeTo(30, 3)]);
		expect(liveBlockPage(BLOCK_1)?.strokes.map((s) => s.id), "the live list of the block").toEqual(["old", added[0]!.id]);
		expect(saved.map((s) => [s.pageId, s.data.surface, s.data.strokes.length]), "one save of the block page").toEqual([[BLOCK_1, "block", 2]]);
	});

	it("the note never sees a block stroke: its store, wet layer and committed layer stay as they were", () => {
		const { wet, ctx, draw } = rig();
		draw([at(5, 10), at(15, 20), at(25, 30)]);
		expect(inlineInk.strokes(PATH), "the note store took the block stroke").toEqual([]);
		expect(wet.beginStroke, "the wet layer of the note began the block stroke").not.toHaveBeenCalled();
		expect(wet.appendPoint, "the wet layer of the note drew the block stroke").not.toHaveBeenCalled();
		expect(ctx.stroke, "the committed layer of the note drew the block stroke").not.toHaveBeenCalled();
		expect(ctx.fill, "the committed layer of the note drew the block stroke").not.toHaveBeenCalled();
		expect(ctx.fillRect, "the committed layer of the note drew the block stroke").not.toHaveBeenCalled();
	});

	it("a pen-down beside the block is a note stroke, as before, and the block is left alone", () => {
		const { ops, draw } = rig();
		draw([[LEFT - 40, TOP + 10], [LEFT - 30, TOP + 20], [LEFT - 20, TOP + 30]]);
		expect(ops.map((op) => [op.type, op.path]), "the note stroke step").toEqual([["add", PATH]]);
		expect(inlineInk.strokes(PATH)).toHaveLength(1);
		expect(saved, "a note stroke saved the block").toEqual([]);
		expect(liveBlockPage(BLOCK_1), "a note stroke made a live block page").toBeUndefined();
	});

	it("a stroke that starts in the block stays a block stroke when it runs out of it", () => {
		const { ops, draw } = rig();
		draw([at(5, 10), at(5, 40), [LEFT + 10, TOP + LAYOUT.cssHeight + 60]]);
		expect(ops.map((op) => op.path)).toEqual([BLOCK_1]);
		expect(inlineInk.strokes(PATH)).toEqual([]);
	});

	it("a tap in the block is a dot in the block, never a note stroke", () => {
		const { ops, draw } = rig();
		draw([at(40, 20)]);
		expect(ops.map((op) => op.path)).toEqual([BLOCK_1]);
		const dot = (ops[0] as Extract<InkOp, { type: "add" }>).strokes[0]!;
		expect(dot.points, "a tap is saved as a two-point dot").toHaveLength(2);
		expect(inlineInk.attachments(PATH), "a block stroke was attached on the note").toEqual([]);
	});
});

describe("undo and redo of a block step change the block, never the note", () => {
	it("undo takes the stroke out of the block and saves it; redo puts it back", () => {
		const old = stroke("old", [{ x: 2, y: 2 }, { x: 8, y: 4 }]);
		const { v, ops, draw } = rig(blockPage([old]));
		draw([at(5, 10), at(15, 20), at(25, 30)]);
		const id = (ops[0] as Extract<InkOp, { type: "add" }>).strokes[0]!.id;
		v.applyInkOp(invertInkOp(ops[0]!));
		expect(liveBlockPage(BLOCK_1)?.strokes.map((s) => s.id), "after the undo").toEqual(["old"]);
		expect(saved.at(-1)?.data.strokes.map((s) => s.id), "the undo was not saved").toEqual(["old"]);
		v.applyInkOp(ops[0]!);
		expect(liveBlockPage(BLOCK_1)?.strokes.map((s) => s.id), "after the redo").toEqual(["old", id]);
		expect(inlineInk.strokes(PATH), "undo or redo touched the note").toEqual([]);
	});

	it("the eraser in the block takes the stroke it touches as one step; undo puts it back", () => {
		const line = stroke("line", [{ x: 20, y: 20 }, { x: 50, y: 40 }]);
		const { v, ops, draw } = rig(blockPage([line]));
		draw([at(35, 30), at(36, 30)], 32);
		expect(ops.map((op) => [op.type, op.path]), "one erase step naming the block").toEqual([["replace", BLOCK_1]]);
		expect(liveBlockPage(BLOCK_1)?.strokes, "the line is still in the block").toEqual([]);
		v.applyInkOp(invertInkOp(ops[0]!));
		expect(liveBlockPage(BLOCK_1)?.strokes.map((s) => s.id), "the undo did not put the line back").toEqual(["line"]);
		expect(inlineInk.strokes(PATH)).toEqual([]);
	});
});

describe("an undo or a redo with the eraser down in a block", () => {
	let pane: unknown = null;
	afterEach(() => {
		if (pane) instances.delete(pane as never);
		pane = null;
	});
	const eraserDown = (v: any, [x, y]: [number, number]) => {
		pane = v;
		instances.add(v);
		v.penDown({ x, y, pressure: 0.5, timestamp: 100 }, { pointerType: "pen", pointerId: 7, buttons: 32, button: 0, clientX: x, clientY: y });
		const router = { abandonActiveStroke: vi.fn(() => true), refreshRect() {}, predictedSamples: () => [], sampleAt: () => null };
		v.router = router;
		return router;
	};
	const finish = (v: any, router: { abandonActiveStroke: { mock: { calls: unknown[] } } }, [x, y]: [number, number]) => {
		if (router.abandonActiveStroke.mock.calls.length > 0) return;
		v.penRaw([{ x, y, pressure: 0.5, timestamp: 108 }], { timeStamp: 108, shiftKey: false });
		v.penUp({ type: "pointerup", pointerType: "pen", pointerId: 7, buttons: 0, pressure: 0 });
	};

	it("redo with the eraser down: after the lift the redone stroke is in the saved page", () => {
		const t = stroke("T", [{ x: 100, y: 20 }, { x: 130, y: 40 }]);
		const { v, ops, draw } = rig(blockPage([t]));
		draw([at(5, 10), at(15, 20), at(25, 30)]);
		const s = (ops[0] as Extract<InkOp, { type: "add" }>).strokes[0]!.id;
		v.applyInkOp(invertInkOp(ops[0]!));
		expect(liveBlockPage(BLOCK_1)?.strokes.map((x) => x.id), "premise: the undo took the stroke out").toEqual(["T"]);
		const router = eraserDown(v, at(115, 30));
		v.applyInkOp(ops[0]!);
		expect(liveBlockPage(BLOCK_1)?.strokes.map((x) => x.id), "premise: the redo put the stroke back").toEqual(["T", s]);
		finish(v, router, at(116, 30));
		expect(liveBlockPage(BLOCK_1)?.strokes.map((x) => x.id), "the lift took the redone stroke out of the block").toContain(s);
		expect(saved.at(-1)?.data.strokes.map((x) => x.id), "the last save of the block lost the redone stroke").toContain(s);
		expect(ops, "the eraser contact the redo ended recorded a step").toHaveLength(1);
	});

	it("undo with the eraser down: after the lift the stroke the undo put back is in the saved page", () => {
		const a = stroke("A", [{ x: 20, y: 20 }, { x: 50, y: 40 }]);
		const b = stroke("B", [{ x: 100, y: 20 }, { x: 130, y: 40 }]);
		const { v, ops, draw } = rig(blockPage([a, b]));
		draw([at(115, 30), at(116, 30)], 32);
		expect(liveBlockPage(BLOCK_1)?.strokes.map((x) => x.id), "premise: the eraser took B").toEqual(["A"]);
		const router = eraserDown(v, at(35, 30));
		v.applyInkOp(invertInkOp(ops[0]!));
		expect(liveBlockPage(BLOCK_1)?.strokes.map((x) => x.id), "premise: the undo put B back").toEqual(["A", "B"]);
		finish(v, router, at(36, 30));
		expect(liveBlockPage(BLOCK_1)?.strokes.map((x) => x.id), "the lift took B out of the block again").toContain("B");
		expect(saved.at(-1)?.data.strokes.map((x) => x.id), "the last save of the block lost B").toContain("B");
	});

	it("a redo in another pane on the block ends the eraser down in this one first", () => {
		const t = stroke("T", [{ x: 100, y: 20 }, { x: 130, y: 40 }]);
		const { v, ops, draw } = rig(blockPage([t]));
		draw([at(5, 10), at(15, 20), at(25, 30)]);
		const s = (ops[0] as Extract<InkOp, { type: "add" }>).strokes[0]!.id;
		v.applyInkOp(invertInkOp(ops[0]!));
		const router = eraserDown(v, at(115, 30));
		const other = Object.create(InkOverlayPlugin.prototype) as any;
		other.applyInkOp(ops[0]!);
		finish(v, router, at(116, 30));
		expect(saved.at(-1)?.data.strokes.map((x) => x.id), "the lift in this pane lost the stroke the other pane put back").toContain(s);
	});
});

describe("a block contact torn down without a lift (a note switch, an unmount, an abandon)", () => {
	it("an eraser switched away mid-erase: every drawn DOM of the block shows the true list again, and nothing is saved", () => {
		const t = stroke("T", [{ x: 100, y: 20 }, { x: 130, y: 40 }]);
		const { v, ops } = rig(blockPage([t]));
		const shown: string[][] = [];
		const undraw = drawBlockChanges(BLOCK_1, (page) => void shown.push(page.strokes.map((x) => x.id)));
		try {
			const [x, y] = at(115, 30);
			v.penDown({ x, y, pressure: 0.5, timestamp: 0 }, { pointerType: "pen", pointerId: 7, buttons: 32, button: 0, clientX: x, clientY: y });
			expect(shown.at(-1), "premise: the other DOMs show the eraser at work").toEqual([]);
			v.resetGestureState();
			expect(shown.at(-1), "the other DOMs of the block still show the erased strokes missing").toEqual(["T"]);
			expect(v.blockContact ?? null, "the block contact outlived the teardown").toBeNull();
			expect(saved, "a contact torn down saved the block").toEqual([]);
			expect(ops, "a contact torn down recorded a step").toEqual([]);
		} finally {
			undraw();
		}
	});
});

describe("finger ink in a block", () => {
	it("a finger-ink stroke over a block lands in the page of the block, never on the note", () => {
		const { v, ops } = rig();
		const pts = [at(5, 10), at(15, 20), at(25, 30)];
		const [x0, y0] = pts[0]!;
		v.penDown({ x: x0, y: y0, pressure: 0.5, timestamp: 0 }, { pointerType: "touch", pointerId: 9, buttons: 1, button: 0, clientX: x0, clientY: y0 });
		pts.slice(1).forEach(([x, y], i) => {
			const t = (i + 1) * 8;
			v.penRaw([{ x, y, pressure: 0.5, timestamp: t }], { timeStamp: t, shiftKey: false });
		});
		v.penUp({ type: "pointerup", pointerType: "touch", pointerId: 9, buttons: 0, pressure: 0 });
		expect(ops.map((op) => [op.type, op.path]), "the finger stroke was not one step naming the block").toEqual([["add", BLOCK_1]]);
		expect(inlineInk.strokes(PATH), "the finger stroke went on the note").toEqual([]);
		expect(liveBlockPage(BLOCK_1)?.strokes, "the finger stroke is not in the block").toHaveLength(1);
	});
});

describe("the page of a block read again from the store", () => {
	it("an outside change between two strokes: after the next stroke the saved page holds both", async () => {
		const { draw } = rig();
		draw([at(5, 10), at(15, 20), at(25, 30)]);
		const mine = liveBlockPage(BLOCK_1)!.strokes[0]!;
		const outside = blockPage([mine, stroke("other-device", [{ x: 100, y: 20 }, { x: 130, y: 40 }])]);
		const pages = new BlockPages({ loadBlock: async () => outside });
		expect(await pages.load(BLOCK_1, "stamp-other-device"), "premise: the page was read").toBe(true);
		draw([at(5, 50), at(15, 55), at(25, 60)]);
		const ids = saved.at(-1)?.data.strokes.map((s) => s.id) ?? [];
		expect(ids, "the next stroke was saved over the page of the other device").toContain("other-device");
		expect(ids, "the first stroke was lost").toContain(mine.id);
		expect(ids, "the saved page does not hold the first stroke, the other device stroke and the next one").toHaveLength(3);
	});

	const heldRead = () => {
		let land: (page: PageData) => void = () => {};
		const loadBlock = vi.fn(() => new Promise<PageData>((done) => (land = done)));
		return { loadBlock, land: (page: PageData) => land(page) };
	};

	it("a stroke lifted while the page is read again: the saved page holds it and the strokes of the other device", async () => {
		const { draw } = rig();
		draw([at(5, 10), at(15, 20), at(25, 30)]);
		const first = liveBlockPage(BLOCK_1)!.strokes[0]!;
		const read = heldRead();
		const reading = new BlockPages({ loadBlock: read.loadBlock }).load(BLOCK_1, "stamp-other-device");
		await vi.advanceTimersByTimeAsync(1);
		expect(read.loadBlock, "premise: the read began").toHaveBeenCalledTimes(1);
		draw([at(5, 50), at(15, 55), at(25, 60)]);
		const second = liveBlockPage(BLOCK_1)!.strokes.at(-1)!;
		read.land(blockPage([first, stroke("other-device", [{ x: 100, y: 20 }, { x: 130, y: 40 }])]));
		await reading;
		const ids = saved.at(-1)?.data.strokes.map((s) => s.id) ?? [];
		expect(ids, "the last save went over the strokes of the other device").toContain("other-device");
		expect(ids, "the stroke lifted during the read was lost").toContain(second.id);
		expect(ids, "the first stroke was lost").toContain(first.id);
		expect(liveBlockPage(BLOCK_1)?.strokes.map((s) => s.id).sort(), "the live list is not the saved page").toEqual([...ids].sort());
	});

	it("the eraser down while the page is read again: the lift keeps the strokes of the other device", async () => {
		const a = stroke("A", [{ x: 20, y: 20 }, { x: 50, y: 40 }]);
		const t = stroke("T", [{ x: 100, y: 20 }, { x: 130, y: 40 }]);
		const { v } = rig(blockPage([a, t]));
		const read = heldRead();
		const reading = new BlockPages({ loadBlock: read.loadBlock }).load(BLOCK_1, "stamp-other-device");
		await vi.advanceTimersByTimeAsync(1);
		expect(read.loadBlock, "premise: the read began").toHaveBeenCalledTimes(1);
		const [x0, y0] = at(115, 30);
		v.penDown({ x: x0, y: y0, pressure: 0.5, timestamp: 0 }, { pointerType: "pen", pointerId: 7, buttons: 32, button: 0, clientX: x0, clientY: y0 });
		read.land(blockPage([a, t, stroke("other-device", [{ x: 200, y: 20 }, { x: 230, y: 40 }])]));
		await vi.advanceTimersByTimeAsync(1);
		expect(liveBlockPage(BLOCK_1)?.strokes.some((s) => s.id === "other-device")).not.toBe(true);
		expect(saved).toHaveLength(0);
		const [x1, y1] = at(116, 30);
		v.penRaw([{ x: x1, y: y1, pressure: 0.5, timestamp: 8 }], { timeStamp: 8, shiftKey: false });
		v.penUp({ type: "pointerup", pointerType: "pen", pointerId: 7, buttons: 0, pressure: 0 });
		expect(await reading).toBe(true);
		expect(saved).toHaveLength(1);
		const ids = saved.at(-1)?.data.strokes.map((s) => s.id) ?? [];
		expect(ids, "the eraser did not take T").not.toContain("T");
		expect(ids, "the lift saved the copy of the eraser over the strokes of the other device").toContain("other-device");
		expect(ids, "A was lost").toContain("A");
	});

	it("a pen down while the page is read again: the lift keeps the strokes of the other device", async () => {
		const { v } = rig();
		const read = heldRead();
		const reading = new BlockPages({ loadBlock: read.loadBlock }).load(BLOCK_1, "stamp-other-device");
		await vi.advanceTimersByTimeAsync(1);
		expect(read.loadBlock, "premise: the read began").toHaveBeenCalledTimes(1);
		const points = [at(5, 10), at(15, 20), at(25, 30)];
		const [x0, y0] = points[0]!;
		v.penDown({ x: x0, y: y0, pressure: 0.5, timestamp: 0 }, { pointerType: "pen", pointerId: 7, buttons: 1, button: 0, clientX: x0, clientY: y0 });
		read.land(blockPage([stroke("other-device", [{ x: 200, y: 20 }, { x: 230, y: 40 }])]));
		await vi.advanceTimersByTimeAsync(1);
		expect(liveBlockPage(BLOCK_1)?.strokes.some((s) => s.id === "other-device")).not.toBe(true);
		expect(saved).toHaveLength(0);
		points.slice(1).forEach(([x, y], i) => v.penRaw([{ x, y, pressure: 0.5, timestamp: (i + 1) * 8 }], { timeStamp: (i + 1) * 8, shiftKey: false }));
		v.penUp({ type: "pointerup", pointerType: "pen", pointerId: 7, buttons: 0, pressure: 0 });
		expect(await reading).toBe(true);
		expect(saved).toHaveLength(1);
		const ids = saved.at(-1)?.data.strokes.map((s) => s.id) ?? [];
		expect(ids, "the lift saved over the strokes of the other device").toContain("other-device");
		expect(ids, "the stroke of the lift was lost").toHaveLength(2);
	});

	it("a block undo while the page is read again: the saved page holds the strokes of the other device, and the undone stroke stays out", async () => {
		const a = stroke("A", [{ x: 20, y: 20 }, { x: 50, y: 40 }]);
		const { v, ops, draw } = rig(blockPage([a]));
		draw([at(5, 10), at(15, 20), at(25, 30)]);
		const s = (ops[0] as Extract<InkOp, { type: "add" }>).strokes[0]!;
		const read = heldRead();
		const reading = new BlockPages({ loadBlock: read.loadBlock }).load(BLOCK_1, "stamp-other-device");
		await vi.advanceTimersByTimeAsync(1);
		expect(read.loadBlock, "premise: the read began").toHaveBeenCalledTimes(1);
		v.applyInkOp(invertInkOp(ops[0]!));
		expect(liveBlockPage(BLOCK_1)?.strokes.map((x) => x.id), "premise: the undo took the stroke out").toEqual(["A"]);
		read.land(blockPage([a, s, stroke("other-device", [{ x: 200, y: 20 }, { x: 230, y: 40 }])]));
		await reading;
		const ids = saved.at(-1)?.data.strokes.map((x) => x.id) ?? [];
		expect(ids, "the last save went over the strokes of the other device").toContain("other-device");
		expect(ids, "the read put back the stroke the undo took out").not.toContain(s.id);
		expect(ids, "A was lost").toContain("A");
	});

	it("a stroke the other device deleted stays deleted when the page read again is joined", async () => {
		const a = stroke("A", [{ x: 20, y: 20 }, { x: 50, y: 40 }]);
		const b = stroke("B", [{ x: 100, y: 20 }, { x: 130, y: 40 }]);
		const { draw } = rig(blockPage([a, b]));
		draw([at(5, 10), at(15, 20), at(25, 30)]);
		const first = liveBlockPage(BLOCK_1)!.strokes.at(-1)!;
		const read = heldRead();
		const reading = new BlockPages({ loadBlock: read.loadBlock }).load(BLOCK_1, "stamp-other-device");
		await vi.advanceTimersByTimeAsync(1);
		expect(read.loadBlock, "premise: the read began").toHaveBeenCalledTimes(1);
		draw([at(5, 50), at(15, 55), at(25, 60)]);
		const second = liveBlockPage(BLOCK_1)!.strokes.at(-1)!;
		read.land(blockPage([a, first, stroke("other-device", [{ x: 200, y: 20 }, { x: 230, y: 40 }])]));
		await reading;
		const ids = saved.at(-1)?.data.strokes.map((s) => s.id) ?? [];
		expect(ids, "the stroke the other device deleted came back").not.toContain("B");
		expect(ids, "the strokes of the other device were lost").toContain("other-device");
		expect(ids, "a stroke of this device was lost").toEqual(expect.arrayContaining(["A", first.id, second.id]));
	});

	it("a newer picture of the block not read yet: the page last read stays drawn, so the block and a wet line on it stay", async () => {
		const page1 = blockPage([stroke("A", [{ x: 20, y: 20 }, { x: 50, y: 40 }])]);
		const read = heldRead();
		const loadBlock = vi.fn().mockResolvedValueOnce(page1).mockImplementationOnce(read.loadBlock);
		const pages = new BlockPages({ loadBlock });
		expect(await pages.load(BLOCK_1, "s1"), "premise: the first picture was read").toBe(true);
		const doc = Text.of(["![[block.svg]]"]);
		let stamp = "s1";
		const find = () =>
			blockEmbedsIn(doc, [{ from: 0, to: doc.length }], PATH, (link) => link, () => ({ pageId: BLOCK_1, stamp }),
				(id, st) => pages.peek(id, st), [], new Set(), new Map(), () => false, (id) => pages.held(id));
		const before = find();
		expect(before.map((f) => f.stamp), "premise: the block is drawn").toEqual(["s1"]);
		stamp = "s2";
		const reading = pages.load(BLOCK_1, "s2");
		await vi.advanceTimersByTimeAsync(1);
		expect(loadBlock, "premise: the newer picture is being read").toHaveBeenCalledTimes(2);
		const mid = find();
		expect(mid.map((f) => [f.stamp, f.page]), "the block went while its newer picture was read").toEqual([["s1", page1]]);
		const host = {} as never;
		const drawn = new BlockInkWidget(BLOCK_1, before[0]!.stamp, before[0]!.page, host);
		expect(new BlockInkWidget(BLOCK_1, mid[0]!.stamp, mid[0]!.page, host).eq(drawn), "the widget on screen, and its wet layer with it, was replaced").toBe(true);
		read.land(blockPage([stroke("A", [{ x: 20, y: 20 }, { x: 50, y: 40 }]), stroke("other-device", [{ x: 200, y: 20 }, { x: 230, y: 40 }])]));
		await reading;
		expect(find().map((f) => f.stamp), "the newer picture is not drawn once read").toEqual(["s2"]);
	});

	it("an outside change while the pen is down in the block: the save keeps it as a conflict copy, with a notice", async () => {
		vi.stubGlobal("window", globalThis);
		const fake = new FakeAdapter();
		fake.dirs.add(".handwriting");
		const file = `.handwriting/${BLOCK_1}.json`;
		const first = stroke("first", [{ x: 2, y: 2 }, { x: 8, y: 4 }]);
		await fake.write(file, serializePage(blockPage([first])));
		const store = new PageStore({ vault: { adapter: fake } } as never);
		const kept: string[] = [];
		store.onConflict = (_pageId, keptAs) => void kept.push(keptAs);
		expect((await store.load(BLOCK_1))?.data.strokes.map((s) => s.id), "premise: the block page was read").toEqual(["first"]);
		setBlockSaves(store);
		bindBlockPermission(() => true);
		const pages = new BlockPages({ loadBlock: async (id) => (await store.load(id))?.data ?? null });
		const { v } = rig(blockPage([first]));
		const [x0, y0] = at(5, 10);
		v.penDown({ x: x0, y: y0, pressure: 0.5, timestamp: 0 }, { pointerType: "pen", pointerId: 7, buttons: 1, button: 0, clientX: x0, clientY: y0 });
		await fake.write(file, serializePage(blockPage([first, stroke("other-device", [{ x: 100, y: 20 }, { x: 130, y: 40 }])])));
		const read = pages.load(BLOCK_1, "stamp-other-device");
		await vi.advanceTimersByTimeAsync(1);
		const [x1, y1] = at(25, 30);
		v.penRaw([{ x: x1, y: y1, pressure: 0.5, timestamp: 8 }], { timeStamp: 8, shiftKey: false });
		v.penUp({ type: "pointerup", pointerType: "pen", pointerId: 7, buttons: 0, pressure: 0 });
		await read;
		const flushed = store.flush();
		await vi.advanceTimersByTimeAsync(1);
		await flushed;
		const others = [...fake.files.entries()].filter(([path]) => path !== file && path.endsWith(".json"));
		expect(others.filter(([, text]) => text.includes("other-device")).length, "the page of the other device was not kept as a copy").toBe(1);
		expect(kept, "no notice said a copy was kept").toHaveLength(1);
		const live = (await new PageStore({ vault: { adapter: fake } } as never).load(BLOCK_1))?.data.strokes.map((s) => s.id);
		expect(live, "the block file does not hold this stroke on the first one").toEqual(["first", expect.any(String)]);
	});
});

describe("a lift whose change the block cannot take", () => {
	it("a save that throws is caught at the lift: one console line, no notice, nothing recorded", () => {
		const notSaved = blockPage();
		delete notSaved.surface;
		const { ops, draw } = rig(notSaved);
		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		expect(() => draw([at(5, 10), at(15, 20), at(25, 30)]), "the throw left the lift").not.toThrow();
		expect(error.mock.calls.filter((c) => String(c[0]).startsWith("[handwriting]")), "not one console line").toHaveLength(1);
		expect(ops, "a change not saved was recorded").toEqual([]);
		expect(saved, "a change not saved was saved").toEqual([]);
	});

	it("no store: the lift drops the change with one console line", () => {
		const { ops, draw } = rig();
		setBlockSaves(null);
		bindBlockPermission((id, path) => id === BLOCK_1 && path === PATH);
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		draw([at(5, 10), at(15, 20), at(25, 30)]);
		expect(warn.mock.calls.filter((c) => String(c[0]).startsWith("[handwriting]")), "not one console line").toHaveLength(1);
		expect(ops).toEqual([]);
	});
});

describe("the history step of a block stroke", () => {
	it("is recorded as it came, with no change to the text; a note step is still stamped with its record", () => {
		const v = Object.create(InkOverlayPlugin.prototype) as any;
		const specs: Array<{ changes?: unknown; effects: { value: InkOp } }> = [];
		v.view = { dispatch: (spec: never) => void specs.push(spec) };
		const s = stroke("b", [{ x: 1, y: 1 }, { x: 4, y: 4 }]);
		const blockOp: InkOp = { type: "add", path: BLOCK_1, pageId: BLOCK_1, strokes: [s] };
		v.dispatchInk(blockOp);
		expect(specs[0]?.changes, "a block step changed the text").toBeUndefined();
		expect(specs[0]?.effects.value, "a block step was stamped as a note step").toEqual(blockOp);
		const noteOp: InkOp = { type: "add", path: PATH, strokes: [s] };
		v.dispatchInk(noteOp);
		expect(specs[1]?.changes).toBeUndefined();
		expect(specs[1]?.effects.value, "a note step lost its stamp").toEqual(v.stampInkIdentity(noteOp));
	});
});

describe("a block stroke is on disk after a hide or a quit inside the save delay", () => {
	const file = `.handwriting/${BLOCK_1}.json`;
	const setUp = () => {
		vi.stubGlobal("window", globalThis);
		const fake = new FakeAdapter();
		fake.dirs.add(".handwriting");
		const store = new PageStore({ vault: { adapter: fake } } as never);
		setBlockSaves(store);
		bindBlockPermission(() => true);
		const s = stroke("kept", [{ x: 10, y: 10 }, { x: 30, y: 20 }]);
		expect(changeBlockStrokes(BLOCK_1, (list) => [...list, s], blockPage(), ROW / FONT_ZOOM), "premise: the stroke was taken").not.toBeNull();
		expect(fake.files.has(file), "premise: nothing written before the delay").toBe(false);
		return { fake, store };
	};
	const reload = async (fake: FakeAdapter) => (await new PageStore({ vault: { adapter: fake } } as never).load(BLOCK_1))?.data.strokes.map((s) => s.id);

	it("a hide sends the queued write at once", async () => {
		const { fake, store } = setUp();
		store.flushDispatch();
		for (let i = 0; i < 10; i++) await vi.advanceTimersByTimeAsync(1);
		expect(await reload(fake), "the block stroke was lost at the hide").toEqual(["kept"]);
	});

	it("a quit writes it", async () => {
		const { fake, store } = setUp();
		const flushed = store.flush();
		await vi.advanceTimersByTimeAsync(1);
		await flushed;
		expect(await reload(fake), "the block stroke was lost at the quit").toEqual(["kept"]);
	});
});

function lassoRig(base: PageData) {
	const r = rig(base);
	const boxes: Array<{ cam: CameraState; box: BBox; handles?: boolean; step?: TransformParams }> = [];
	const loops: Array<{ cam: CameraState; pts: Array<{ x: number; y: number }> }> = [];
	const noop = () => {};
	const tail = new Proxy({}, {
		get: (_t, name) =>
			name === "drawSelectionBox"
				? (cam: CameraState, box: BBox, _color: string, handles?: boolean, step?: TransformParams) =>
						void boxes.push({ cam: { ...cam }, box: { ...box }, handles, step: step ? { ...step } : undefined })
			: name === "drawLasso" ? (cam: CameraState, pts: Array<{ x: number; y: number }>) => void loops.push({ cam: { ...cam }, pts: pts.map((p) => ({ ...p })) })
			: noop,
	});
	Object.defineProperty(r.v, "winRef", { value: { requestAnimationFrame: (cb: () => void) => { cb(); return null; }, cancelAnimationFrame: () => {} } });
	Object.assign(r.v, {
		selection: new SelectionModel(), tail, committedBacking: 1, damage: new DamageLedger(), frontierCache: new FrontierCache(),
		spacePreview: null, spacePlan: null, spaceRowsCache: new InsertSpaceRows(), dragIds: [], dragFrom: null, dragTotal: null,
		lassoActive: false, lassoPts: [], dressTail: noop, showLassoCursor: noop, hideLassoCursor: noop, sayIfPageEmpty: noop, refreshStrip: noop,
	});
	return { ...r, boxes, loops };
}

const loopAround = (x0: number, y0: number, x1: number, y1: number): Array<[number, number]> => [at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1), at(x0, y0 + 1)];

const A = () => stroke("A", [{ x: 20, y: 10 }, { x: 40, y: 20 }]);
const B = () => stroke("B", [{ x: 200, y: 40 }, { x: 240, y: 50 }]);
const live = (id: string) => liveBlockPage(BLOCK_1)?.strokes.find((s) => s.id === id);

describe("the lasso in a block works as it does in a note", () => {
	it("the side button in a block chooses strokes of the block, and the note is left alone", () => {
		const { v, ops, draw } = lassoRig(blockPage([A(), B()]));
		draw(loopAround(10, 4, 50, 28), 2);
		expect(v.selection.strokeIds, "the loop in the block chose").toEqual(["A"]);
		expect(ops, "a loop recorded a step").toEqual([]);
		expect(saved, "a loop saved the block").toEqual([]);
		expect(inlineInk.strokes(PATH), "a loop in the block wrote on the note").toEqual([]);
	});

	it("the chosen box and the loop are drawn where the block shows its strokes", () => {
		const { draw, boxes, loops } = lassoRig(blockPage([A(), B()]));
		draw(loopAround(10, 4, 50, 28), 2);
		const loop = loops.at(-1);
		expect(loop, "no loop was drawn").toBeDefined();
		const first = loop!.pts[0]!;
		expect([(first.x - loop!.cam.x) * loop!.cam.zoom, (first.y - loop!.cam.y) * loop!.cam.zoom], "the loop is not under the pen").toEqual([
			expect.closeTo(at(10, 4)[0], 3),
			expect.closeTo(at(10, 4)[1], 3),
		]);
		const drawn = boxes.at(-1);
		expect(drawn, "no box was drawn for the block selection").toBeDefined();
		const { cam, box } = drawn!;
		const a = A().bbox;
		expect([(box.x - cam.x) * cam.zoom, (box.y - cam.y) * cam.zoom], "the box is not on the chosen stroke").toEqual([
			expect.closeTo(at(a.x, a.y)[0], 3),
			expect.closeTo(at(a.x, a.y)[1], 3),
		]);
	});

	it("a tip on the chosen box moves the strokes in the block, as one step that names the block page", () => {
		const { v, ops, draw } = lassoRig(blockPage([A(), B()]));
		draw(loopAround(10, 4, 50, 28), 2);
		draw([at(30, 15), at(40, 20), at(50, 25)]);
		expect(ops.map((op) => [op.type, op.path, op.pageId]), "one move step, naming the block page").toEqual([["move", BLOCK_1, BLOCK_1]]);
		const move = ops[0] as Extract<InkOp, { type: "move" }>;
		expect([move.strokeIds, move.dx, move.dy]).toEqual([["A"], expect.closeTo(20, 3), expect.closeTo(10, 3)]);
		expect(live("A")?.points[0], "the stroke did not move in the block").toMatchObject({ x: expect.closeTo(40, 3), y: expect.closeTo(20, 3) });
		expect(live("B")?.points[0], "a stroke left out moved").toMatchObject({ x: 200, y: 40 });
		expect(saved.map((s) => s.pageId), "one save of the block page").toEqual([BLOCK_1]);
		expect(v.selection.strokeIds, "the selection let go after the move").toEqual(["A"]);
		expect(inlineInk.strokes(PATH), "the move wrote on the note").toEqual([]);
	});

	it("the side button on the chosen box moves it too", () => {
		const { ops, draw } = lassoRig(blockPage([A(), B()]));
		draw(loopAround(10, 4, 50, 28), 2);
		draw([at(30, 15), at(30, 35)], 2);
		expect(ops.map((op) => op.type), "the side button on the box did not move it").toEqual(["move"]);
		expect(live("A")?.points[0]).toMatchObject({ x: expect.closeTo(20, 3), y: expect.closeTo(30, 3) });
	});

	it("undo puts the moved strokes back and redo moves them again; a spent step changes nothing", () => {
		const { v, ops, draw } = lassoRig(blockPage([A(), B()]));
		draw(loopAround(10, 4, 50, 28), 2);
		draw([at(30, 15), at(50, 25)]);
		expect(ops.map((op) => op.type)).toEqual(["move"]);
		const undo = invertInkOp(ops[0]!);
		v.applyInkOp(undo);
		expect(live("A")?.points[0], "undo did not put the stroke back").toMatchObject({ x: expect.closeTo(20, 3), y: expect.closeTo(10, 3) });
		v.applyInkOp(undo);
		expect(live("A")?.points[0], "a spent undo moved the stroke again").toMatchObject({ x: expect.closeTo(20, 3), y: expect.closeTo(10, 3) });
		v.applyInkOp(ops[0]!);
		expect(live("A")?.points[0], "redo did not move the stroke again").toMatchObject({ x: expect.closeTo(40, 3), y: expect.closeTo(20, 3) });
		expect(inlineInk.strokes(PATH)).toEqual([]);
	});

	it("a move stops at the left, top and right edges of the block", () => {
		const { draw } = lassoRig(blockPage([A(), B()]));
		draw(loopAround(10, 4, 50, 28), 2);
		draw([at(30, 15), at(-80, -80)]);
		expect([live("A")?.bbox.x, live("A")?.bbox.y], "the box went past the left or top edge").toEqual([expect.closeTo(0, 3), expect.closeTo(0, 3)]);
		const a = live("A")!.bbox;
		draw([at(a.x + 5, a.y + 5), at(a.x + 5 + 900, a.y + 5)]);
		const b = live("A")!.bbox;
		expect(b.x + b.width, "the box went past the right edge").toBeCloseTo(300, 3);
	});

	it("a delete takes the chosen strokes out of the block as one step; undo puts them back where they were", () => {
		const { v, ops, draw } = lassoRig(blockPage([A(), B()]));
		draw(loopAround(10, 4, 50, 28), 2);
		expect(v.deleteSelectedInk(), "the delete took nothing").toEqual({ kind: "deleted", count: 1 });
		expect(ops.map((op) => [op.type, op.path, op.pageId]), "one remove step, naming the block page").toEqual([["remove", BLOCK_1, BLOCK_1]]);
		expect(liveBlockPage(BLOCK_1)?.strokes.map((s) => s.id), "the stroke is still in the block").toEqual(["B"]);
		expect(v.selection.isEmpty, "the selection stayed after the delete").toBe(true);
		v.applyInkOp(invertInkOp(ops[0]!));
		expect(liveBlockPage(BLOCK_1)?.strokes.map((s) => s.id), "undo did not put it back in its place").toEqual(["A", "B"]);
		expect(inlineInk.strokes(PATH)).toEqual([]);
	});

	it("a change to the block drops a chosen stroke that went, and a tip outside lets the selection go", () => {
		const { v, draw } = lassoRig(blockPage([A(), B()]));
		draw(loopAround(10, 4, 260, 60), 2);
		expect(v.selection.strokeIds, "the loop did not choose both").toEqual(["A", "B"]);
		changeBlockStrokes(BLOCK_1, (list) => list.filter((s) => s.id !== "A"), blockPage([A(), B()]), ROW / FONT_ZOOM);
		expect(v.selection.strokeIds, "a stroke gone from the block stayed chosen").toEqual(["B"]);
		draw([[LEFT - 40, TOP + 10], [LEFT - 30, TOP + 20]]);
		expect(v.selection.isEmpty, "a tip on the note kept the block selection").toBe(true);
	});

	it("a finger on the chosen box is the selection, and an undo of the block mid-move ends the move", () => {
		const { v, ops, draw } = lassoRig(blockPage([A(), B()]));
		changeBlockStrokes(BLOCK_1, (list) => list, blockPage([A(), B()]), ROW / FONT_ZOOM);
		draw(loopAround(10, 4, 50, 28), 2);
		const [x, y] = at(30, 15);
		expect(v.selectionTouchClaim({ x, y }), "a finger on the block box is not the selection").toBe(true);
		expect(v.selectionTouchClaim({ x: at(150, 50)[0], y: at(150, 50)[1] }), "a finger off the box is the selection").toBe(false);
		instances.add(v);
		try {
			v.penDown({ x, y, pressure: 0.5, timestamp: 0 }, { pointerType: "pen", pointerId: 7, buttons: 1, button: 0, clientX: x, clientY: y });
			v.penRaw([{ x: at(50, 25)[0], y: at(50, 25)[1], pressure: 0.5, timestamp: 8 }], { timeStamp: 8, shiftKey: false });
			const c = stroke("C", [{ x: 100, y: 30 }, { x: 120, y: 40 }]);
			v.applyInkOp({ type: "add", path: BLOCK_1, pageId: BLOCK_1, strokes: [c], indices: [2] });
			v.penUp({ type: "pointerup", pointerType: "pen", pointerId: 7, buttons: 0, pressure: 0 });
		} finally {
			instances.delete(v);
		}
		expect(ops.map((op) => op.type), "the move went on past the undo").toEqual([]);
		expect(live("A")?.points[0], "the stroke moved after the undo").toMatchObject({ x: 20, y: 10 });
		expect(liveBlockPage(BLOCK_1)?.strokes.map((s) => s.id)).toEqual(["A", "B", "C"]);
	});

	it("a move the block reads back from its own save: undo puts the strokes back, and redo moves them again", async () => {
		vi.stubGlobal("window", globalThis);
		const fake = new FakeAdapter();
		fake.dirs.add(".handwriting");
		await fake.write(`.handwriting/${BLOCK_1}.json`, serializePage(blockPage([A(), B()])));
		const store = new PageStore({ vault: { adapter: fake } } as never);
		expect((await store.load(BLOCK_1))?.data.strokes.map((s) => s.id), "premise: the block page was read").toEqual(["A", "B"]);
		setBlockSaves(store);
		bindBlockPermission(() => true);
		const pages = new BlockPages({ loadBlock: async (id) => (await store.load(id))?.data ?? null });
		const { v, ops, draw } = lassoRig(blockPage([A(), B()]));
		draw(loopAround(10, 4, 50, 28), 2);
		const [x0, y0] = at(30, 15);
		const [x1, y1] = at(50, 25);
		draw([[x0, y0], [x1 + 0.37, y1 + 0.29]]);
		expect(ops.map((op) => op.type), "premise: one move").toEqual(["move"]);
		const moved = live("A")!.points[0]!;
		expect(Math.abs(moved.x - Math.round(moved.x * 100) / 100), "premise: the move is off the file grid").toBeGreaterThan(1e-4);
		const flushed = store.flush();
		await vi.advanceTimersByTimeAsync(1);
		await flushed;
		expect(await pages.load(BLOCK_1, "own-save"), "premise: the block read its own save again").toBe(true);
		const back = live("A")!.points[0]!.x;
		expect(back, "premise: the read holds the moved stroke").toBeCloseTo(moved.x, 1);
		expect(back, "premise: the read put the stroke on the file grid").not.toBe(moved.x);
		v.applyInkOp(invertInkOp(ops[0]!));
		expect(live("A")?.points[0], "undo after the read did not put the stroke back").toMatchObject({ x: expect.closeTo(20, 1), y: expect.closeTo(10, 1) });
		v.applyInkOp(ops[0]!);
		expect(live("A")?.points[0], "redo after the read did not move the stroke again").toMatchObject({ x: expect.closeTo(moved.x, 1), y: expect.closeTo(moved.y, 1) });
	});

	it("a move inside the file grid is no move: no step, nothing saved, the strokes stay", () => {
		const { ops, draw } = lassoRig(blockPage([A(), B()]));
		draw(loopAround(10, 4, 50, 28), 2);
		const [x, y] = at(30, 15);
		draw([[x, y], [x + 0.008, y + 0.006]]);
		expect(ops.map((op) => op.type), "a move the file cannot keep recorded a step").toEqual([]);
		expect(saved, "a move the file cannot keep was saved").toEqual([]);
		expect(live("A")?.points[0] ?? A().points[0], "a move the file cannot keep moved the stroke").toMatchObject({ x: 20, y: 10 });
	});

	it("a finger the selection took as its claim ended a zoom moves the chosen strokes in the block", () => {
		const { v, ops, draw } = lassoRig(blockPage([A(), B()]));
		draw(loopAround(10, 4, 50, 28), 2);
		expect(v.selection.strokeIds, "premise: the loop in the block chose").toEqual(["A"]);
		const [x, y] = at(30, 15);
		v.camera.worldToScreen = (wx: number, wy: number) => ({ x: wx, y: wy });
		const router = Object.create(InlinePenRouter.prototype);
		Object.assign(router, {
			inkFeed: { strokeStart() {} }, scrollEl: { setPointerCapture() {} }, armEndBackstop() {}, refreshRect() {}, penDowns: 0,
			sampleFrom: (e: { clientX: number; clientY: number }) => ({ x: e.clientX, y: e.clientY, pressure: 0.5, timestamp: 0 }),
			cb: { onViewportInput() {}, onBeforePenDown: () => keepCameraBeforePenDown(v), onPenDown: (s: unknown, e: unknown) => v.penDown(s, e) },
		});
		v.router = router;
		try {
			const down = { x, y, pressure: 0.5, timestamp: 0 };
			const e = { pointerType: "touch", pointerId: 9, buttons: 1, button: 0, clientX: x, clientY: y, pressure: 0.5, timeStamp: 0, preventDefault() {}, stopPropagation() {} };
			router.claimFingerInk(e, down, { x, y, settled: true });
		} finally {
			v.router = undefined;
		}
		expect(v.selection.strokeIds, "the claimed finger let the block selection go").toEqual(["A"]);
		v.penRaw([{ x: at(50, 25)[0], y: at(50, 25)[1], pressure: 0.5, timestamp: 8 }], { timeStamp: 8, shiftKey: false });
		v.penUp({ type: "pointerup", pointerType: "touch", pointerId: 9, buttons: 0, pressure: 0 });
		expect(ops.map((op) => [op.type, op.path]), "the claimed finger did not move the block selection").toEqual([["move", BLOCK_1]]);
		expect(live("A")?.points[0], "the stroke did not move in the block").toMatchObject({ x: expect.closeTo(40, 3), y: expect.closeTo(20, 3) });
		expect(inlineInk.strokes(PATH), "the claimed finger wrote on the note").toEqual([]);
	});

	const noteStroke = (draw: (points: Array<[number, number]>) => void): void =>
		draw([[LEFT - 40, TOP + 10], [LEFT - 30, TOP + 20], [LEFT - 20, TOP + 30]]);

	it("a new selection on the note ends the block selection: a delete then takes the note stroke", () => {
		const { v, ops, draw } = lassoRig(blockPage([A(), B()]));
		noteStroke(draw);
		const note = inlineInk.strokes(PATH)[0]!.id;
		draw(loopAround(10, 4, 50, 28), 2);
		expect(v.selection.strokeIds, "premise: the loop in the block chose").toEqual(["A"]);
		v.selection.selectExactly([note]);
		expect(v.deleteSelectedInk(), "the delete did not take the note stroke").toEqual({ kind: "deleted", count: 1 });
		expect(ops.map((op) => [op.type, op.path]), "the delete was not one note step").toEqual([["add", PATH], ["remove", PATH]]);
		expect(inlineInk.strokes(PATH), "the note stroke stayed").toEqual([]);
		expect((liveBlockPage(BLOCK_1)?.strokes ?? [A(), B()]).map((s) => s.id), "the delete took a block stroke").toEqual(["A", "B"]);
	});

	it("an undo of a note step leaves the block selection as it is", () => {
		const { v, ops, draw } = lassoRig(blockPage([A(), B()]));
		noteStroke(draw);
		expect(ops.map((op) => [op.type, op.path]), "premise: one note stroke").toEqual([["add", PATH]]);
		draw(loopAround(10, 4, 50, 28), 2);
		v.applyInkOp(invertInkOp(ops[0]!));
		expect(inlineInk.strokes(PATH), "premise: the undo took the note stroke").toEqual([]);
		expect(v.selection.strokeIds, "the note undo let the block selection go").toEqual(["A"]);
	});

	it("a finger tap on the box of a block selection keeps it", () => {
		const { v, draw } = lassoRig(blockPage([A(), B()]));
		draw(loopAround(10, 4, 50, 28), 2);
		const [x, y] = at(30, 15);
		expect(v.tapReleasesSelection({ x, y, pressure: 0.5, timestamp: 0 }, { target: null }), "the tap was taken as the overlay one").toBe(false);
		expect(v.selection.strokeIds, "a tap on the block box let the selection go").toEqual(["A"]);
	});

	it.each([
		["where the dropped block reads its box", [30 * LAYOUT.cam.zoom, 15 * LAYOUT.cam.zoom]],
		["where the box was drawn", at(30, 15)],
	] as Array<[string, [number, number]]>)("a pen-down %s after the block's DOM is dropped is a note stroke", (_where, [x, y]) => {
		const { v, ops, wet, draw } = lassoRig(blockPage([A(), B()]));
		draw(loopAround(10, 4, 50, 28), 2);
		expect(v.selection.strokeIds, "premise: the loop in the block chose").toEqual(["A"]);
		const wrap = v.blockSelectionTag.hit.wrap;
		v.view.state = { doc: Text.of(["Body", "![[Original.block1.svg]]"]), field: () => ({ file: { path: PATH } }) };
		wrap.isConnected = false;
		wrap.getBoundingClientRect = () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 });
		unlist?.();
		unlist = null;
		draw([[x, y], [x + 20, y + 10], [x + 40, y + 20]]);
		expect.soft(liveBlockPage(BLOCK_1)?.strokes ?? [A(), B()], "a saved stroke of the block moved").toEqual([A(), B()]);
		expect.soft(saved, "the block was saved").toEqual([]);
		expect.soft(ops.map((op) => [op.type, op.path]), "the pen-down was not one note stroke").toEqual([["add", PATH]]);
		expect.soft(inlineInk.strokes(PATH), "the new stroke is not on the note").toHaveLength(1);
		expect(wet.beginStroke, "the new stroke did not draw under the pen").toHaveBeenCalledTimes(1);
	});
});

describe("resize, turn and colour of a selection in a block work as they do in a note", () => {
	it("a pull on a corner handle doubles the strokes about the far corner, as one step; undo and redo", () => {
		const { v, ops, draw } = lassoRig(blockPage([A(), B()]));
		draw(loopAround(10, 4, 50, 28), 2);
		draw([at(47, 27), at(78, 48)]);
		expect(ops.map((op) => [op.type, op.path, op.pageId]), "one resize step, naming the block page").toEqual([["transform", BLOCK_1, BLOCK_1]]);
		const a = live("A")!;
		expect(a.width, "the width did not double").toBeCloseTo(4, 3);
		expect(a.points.map((p) => [p.x, p.y]), "the stroke did not double about the far corner").toEqual([
			[expect.closeTo(24, 3), expect.closeTo(14, 3)],
			[expect.closeTo(64, 3), expect.closeTo(34, 3)],
		]);
		expect(live("B")?.points[0], "a stroke left out changed").toMatchObject({ x: 200, y: 40 });
		expect(saved.map((s) => s.pageId), "one save of the block page").toEqual([BLOCK_1]);
		expect(v.selection.strokeIds, "the resize let the selection go").toEqual(["A"]);
		const undo = invertInkOp(ops[0]!);
		v.applyInkOp(undo);
		expect([live("A")?.width, live("A")?.points[0]], "undo did not put the stroke back").toEqual([2, expect.objectContaining({ x: 20, y: 10 })]);
		v.applyInkOp(undo);
		expect(live("A")?.points[0], "a spent undo changed the stroke").toMatchObject({ x: 20, y: 10 });
		v.applyInkOp(ops[0]!);
		expect(live("A")?.points[0], "redo did not resize the stroke again").toMatchObject({ x: expect.closeTo(24, 3), y: expect.closeTo(14, 3) });
		expect(inlineInk.strokes(PATH), "the resize wrote on the note").toEqual([]);
	});

	it("a pull on the knob turns the strokes about the middle of their box, as one step; undo", () => {
		const { v, ops, draw } = lassoRig(blockPage([A(), B()]));
		draw(loopAround(10, 4, 50, 28), 2);
		draw([at(30, -9), at(54, 15)]);
		expect(ops.map((op) => [op.type, op.path]), "one turn step, naming the block page").toEqual([["transform", BLOCK_1]]);
		expect(live("A")?.points.map((p) => [p.x, p.y]), "the stroke did not turn a quarter about the middle").toEqual([
			[expect.closeTo(35, 3), expect.closeTo(5, 3)],
			[expect.closeTo(25, 3), expect.closeTo(25, 3)],
		]);
		expect(live("A")?.width, "a turn changed the width").toBe(2);
		v.applyInkOp(invertInkOp(ops[0]!));
		expect(live("A")?.points[0], "undo did not turn the stroke back").toMatchObject({ x: 20, y: 10 });
	});

	it("a resize that would cross the right edge of the block slides back inside it", () => {
		const { ops, draw } = lassoRig(blockPage([A(), B()]));
		draw(loopAround(190, 30, 250, 60), 2);
		draw([at(247, 57), at(349, 99)]);
		expect(ops.map((op) => op.type), "the pull on the handle was not one resize step").toEqual(["transform"]);
		const b = live("B")!;
		expect(b.width, "the resize did not keep its scale").toBeCloseTo(6, 3);
		expect(b.bbox.x + b.bbox.width, "the box went past the right edge").toBeCloseTo(300, 3);
		expect(b.points[0], "the stroke did not slide back by the overshoot").toMatchObject({ x: expect.closeTo(168, 3), y: expect.closeTo(48, 3) });
	});

	const grab = (r: ReturnType<typeof lassoRig>, points: Array<[number, number]>): TransformParams | undefined => {
		const [x0, y0] = points[0]!;
		r.v.penDown({ x: x0, y: y0, pressure: 0.5, timestamp: 0 }, { pointerType: "pen", pointerId: 7, buttons: 1, button: 0, clientX: x0, clientY: y0 });
		points.slice(1).forEach(([x, y], i) => {
			const t = (i + 1) * 8;
			r.v.penRaw([{ x, y, pressure: 0.5, timestamp: t }], { timeStamp: t, shiftKey: false });
		});
		const shown = r.boxes.at(-1)?.step;
		r.v.penUp({ type: "pointerup", pointerType: "pen", pointerId: 7, buttons: 0, pressure: 0 });
		return shown;
	};
	const sidesOfAB = (): { x0: number; x1: number } => {
		const bs = [live("A")!.bbox, live("B")!.bbox];
		return { x0: Math.min(...bs.map((b) => b.x)), x1: Math.max(...bs.map((b) => b.x + b.width)) };
	};
	const pullTo = (s: number): [number, number] => at(16 + 231 * s, 6 + 51 * s);

	it("a corner pull that would make the box wider than the block stops where the box is as wide as the block, inside it", () => {
		const r = lassoRig(blockPage([A(), B()]));
		r.draw(loopAround(10, 4, 250, 60), 2);
		expect([...r.v.selection.strokeIds].sort(), "premise: the loop chose A and B").toEqual(["A", "B"]);
		const shown = grab(r, [at(247, 57), pullTo(1.2), pullTo(1.4), pullTo(1.6)]);
		expect(r.ops.map((op) => op.type), "the pull was not one resize step").toEqual(["transform"]);
		const { x0, x1 } = sidesOfAB();
		expect(x1, "ink past the right edge of the block").toBeLessThanOrEqual(300 + 1e-6);
		expect(x1 - x0, "the box did not stop at the width of the block").toBeCloseTo(300, 3);
		expect(x0, "the box is not on the left edge").toBeCloseTo(0, 3);
		expect(live("B")!.width, "the scale is not the one that fits the block").toBeCloseTo(2 * (300 / 228), 4);
		expect(shown?.scale, "the frame before the lift is not the step the lift saved").toBeCloseTo(300 / 228, 4);
	});

	it("a corner pull that leaves the box narrower than the block keeps its scale and slides back inside the right edge", () => {
		const r = lassoRig(blockPage([A(), B()]));
		r.draw(loopAround(10, 4, 250, 60), 2);
		r.draw([at(247, 57), pullTo(1.3)]);
		expect(r.ops.map((op) => op.type), "the pull was not one resize step").toEqual(["transform"]);
		const { x0, x1 } = sidesOfAB();
		expect(live("B")!.width, "the pull did not keep its scale").toBeCloseTo(2.6, 4);
		expect(x1, "the box did not slide back onto the right edge").toBeCloseTo(300, 3);
		expect(x0, "the box did not slide back by the overshoot alone").toBeCloseTo(300 - 1.3 * 228, 3);
	});

	it("a turn that would make the box wider than the block holds the last turn that fit, and the lift saves that turn", () => {
		const C = stroke("C", [{ x: 6, y: 12 }, { x: 294, y: 12 }, { x: 294, y: 68 }, { x: 6, y: 68 }]);
		const r = lassoRig(blockPage([C]));
		r.draw(loopAround(1, 2, 299, 71), 2);
		expect(r.v.selection.strokeIds, "premise: the loop chose C").toEqual(["C"]);
		const knob = (deg: number): [number, number] => at(150 + 47 * Math.sin((deg * Math.PI) / 180), 40 - 47 * Math.cos((deg * Math.PI) / 180));
		const shown = grab(r, [knob(0), knob(3), knob(10)]);
		expect(r.ops.map((op) => op.type), "the turn was not one step").toEqual(["transform"]);
		const c = live("C")!;
		expect(c.bbox.x + c.bbox.width, "ink past the right edge of the block").toBeLessThanOrEqual(300 + 1e-6);
		expect(c.bbox.x, "ink past the left edge of the block").toBeGreaterThanOrEqual(-1e-6);
		const a = (3 * Math.PI) / 180;
		const turned = C.points.map((p) => [150 + (p.x - 150) * Math.cos(a) - (p.y - 40) * Math.sin(a), 40 + (p.x - 150) * Math.sin(a) + (p.y - 40) * Math.cos(a)]);
		expect(c.points.map((p) => [p.x, p.y]), "the lift did not save the last turn that fit").toEqual(turned.map(([x, y]) => [expect.closeTo(x!, 3), expect.closeTo(y!, 3)]));
		expect(shown?.angle, "the frame before the lift is not the turn the lift saved").toBeCloseTo(a, 6);
	});

	it("the box of a block selection is drawn with its handles, and during a turn its frame turns with the ink", () => {
		const { v, boxes, draw } = lassoRig(blockPage([A(), B()]));
		draw(loopAround(10, 4, 50, 28), 2);
		expect(boxes.at(-1)?.handles, "the box of a block selection was drawn without its handles").toBe(true);
		const [x, y] = at(30, -9);
		const [x1, y1] = at(54, 15);
		v.penDown({ x, y, pressure: 0.5, timestamp: 0 }, { pointerType: "pen", pointerId: 7, buttons: 1, button: 0, clientX: x, clientY: y });
		v.penRaw([{ x: x1, y: y1, pressure: 0.5, timestamp: 8 }], { timeStamp: 8, shiftKey: false });
		const turning = boxes.at(-1);
		v.penUp({ type: "pointerup", pointerType: "pen", pointerId: 7, buttons: 0, pressure: 0 });
		expect(turning?.step?.angle, "the frame during the turn does not turn with the ink").toBeCloseTo(Math.PI / 2, 6);
		expect(turning?.box, "the frame during the turn is not the box at the grab").toEqual(A().bbox);
		expect(turning?.handles, "the handles left the frame during the turn").toBe(true);
	});

	it("a colour on a block selection recolours its strokes in the block, as one step; undo and redo", () => {
		const { v, ops, draw } = lassoRig(blockPage([A(), B()]));
		draw(loopAround(10, 4, 50, 28), 2);
		expect(v.recolourInk(v.selection.strokeIds, "pen", "#FF0000"), "the recolour changed nothing").toBe(true);
		expect(ops.map((op) => [op.type, op.path, op.pageId]), "one recolour step, naming the block page").toEqual([["recolour", BLOCK_1, BLOCK_1]]);
		expect([live("A")?.color, live("B")?.color], "the colour is not on the chosen stroke alone").toEqual(["#ff0000", "#000"]);
		expect(saved.map((s) => s.pageId), "one save of the block page").toEqual([BLOCK_1]);
		expect(v.selection.strokeIds, "the recolour let the selection go").toEqual(["A"]);
		v.applyInkOp(invertInkOp(ops[0]!));
		expect(live("A")?.color, "undo did not put the colour back").toBe("#000");
		v.applyInkOp(ops[0]!);
		expect(live("A")?.color, "redo did not recolour the stroke again").toBe("#ff0000");
		expect(inlineInk.strokes(PATH), "the recolour wrote on the note").toEqual([]);
	});

	it("an undo of a resize after a move took its stroke changes nothing", () => {
		const { v, ops, draw } = lassoRig(blockPage([A(), B()]));
		draw(loopAround(10, 4, 50, 28), 2);
		draw([at(47, 27), at(78, 48)]);
		expect(live("A")?.points[0], "premise: the resize doubled A").toMatchObject({ x: expect.closeTo(24, 3), y: expect.closeTo(14, 3) });
		draw([at(44, 24), at(64, 34)]);
		expect(ops.map((op) => op.type), "premise: a resize, then a move").toEqual(["transform", "move"]);
		expect(live("A")?.points[0], "premise: the move took A").toMatchObject({ x: expect.closeTo(44, 3), y: expect.closeTo(24, 3) });
		v.applyInkOp(invertInkOp(ops[0]!));
		expect(live("A")?.points[0], "the spent resize undo changed a stroke another step moved").toMatchObject({ x: expect.closeTo(44, 3), y: expect.closeTo(24, 3) });
	});

	it("an undo of a colour after a second colour changes nothing", () => {
		const { v, ops, draw } = lassoRig(blockPage([A(), B()]));
		draw(loopAround(10, 4, 50, 28), 2);
		expect(v.recolourInk(v.selection.strokeIds, "pen", "#FF0000"), "premise: the first colour").toBe(true);
		expect(v.recolourInk(v.selection.strokeIds, "pen", "#00FF00"), "premise: the second colour").toBe(true);
		expect(ops.map((op) => op.type), "premise: two colour steps").toEqual(["recolour", "recolour"]);
		v.applyInkOp(invertInkOp(ops[0]!));
		expect(live("A")?.color, "the spent colour undo changed a stroke the second colour took").toBe("#00ff00");
	});

	it("a finger on a corner handle of a block selection, just outside its box, is the selection", () => {
		const { v, draw } = lassoRig(blockPage([A(), B()]));
		draw(loopAround(10, 4, 50, 28), 2);
		const [x, y] = at(53, 33);
		expect(v.selectionTouchClaim({ x, y }), "a finger on the corner handle is not the selection").toBe(true);
	});
});

function clipRig(base: PageData) {
	const r = lassoRig(base);
	r.v.view.scrollDOM = { clientWidth: 800, clientHeight: 900, clientLeft: 0, clientTop: 0, scrollLeft: 0, scrollTop: 0, getBoundingClientRect: () => ({ left: 0, top: 0 }) };
	Object.assign(r.v, { container: { getBoundingClientRect: () => ({ left: 0, top: 0 }) }, ownsMarkdownEditorRoot: () => true, anchorNewInk: () => {}, mobileTools: null });
	return r;
}

describe("copy, cut and paste of a selection in a block work as they do in a note", () => {
	beforeEach(() => clearInkClipboard());
	afterEach(() => clearInkClipboard());

	const pasted = (ops: InkOp[]) => (ops.at(-1) as Extract<InkOp, { type: "add" }>).strokes;
	const pointsOf = (s: InkStroke | undefined) => s?.points.map((q) => [q.x, q.y]);
	const near = (pts: Array<[number, number]>) => pts.map(([x, y]) => [expect.closeTo(x, 6), expect.closeTo(y, 6)]);

	const copyNoteStroke = (v: any, draw: (points: Array<[number, number]>) => void, points: Array<[number, number]>): InkStroke => {
		draw(points);
		const id = inlineInk.strokes(PATH)[0]!.id;
		v.selection.selectExactly([id]);
		expect(v.copySelectedInk(), "premise: the copy of the note stroke").toBe(1);
		const shown = v.strokesHere().find((s: InkStroke) => s.id === id)!;
		v.selection.clear();
		return shown;
	};

	it("a copy of a block selection holds its strokes, records no step and changes nothing", () => {
		const { v, ops, draw } = clipRig(blockPage([A(), B()]));
		draw(loopAround(10, 4, 50, 28), 2);
		expect(v.copySelectedInk(), "the copy took nothing from the block selection").toBe(1);
		expect(clipboardSize(), "the clipboard does not hold the chosen stroke").toBe(1);
		expect(ops, "a copy recorded a step").toEqual([]);
		expect(saved, "a copy saved the block").toEqual([]);
		expect(inlineInk.strokes(PATH), "a copy wrote on the note").toEqual([]);
		expect(v.selection.strokeIds, "a copy let the selection go").toEqual(["A"]);
	});

	it("a paste with the block selection up goes into that block as one step, beside the copy, and is chosen; undo and redo", () => {
		const { v, ops, draw, boxes } = clipRig(blockPage([A(), B()]));
		draw(loopAround(10, 4, 50, 28), 2);
		expect(v.copySelectedInk(), "premise: the copy").toBe(1);
		expect(v.pasteInkHere(), "the paste landed nothing").toBe(1);
		expect(ops.map((op) => [op.type, op.path, op.pageId]), "one add step, naming the block page").toEqual([["add", BLOCK_1, BLOCK_1]]);
		const [p] = pasted(ops);
		expect(p!.id, "the paste kept the id of the copied stroke").not.toBe("A");
		expect(pointsOf(p), "the paste is not 8 block units down and right of the copy").toEqual(near([[28, 18], [48, 28]]));
		expect(p!.width, "the paste changed the width").toBeCloseTo(2, 6);
		expect(live(p!.id), "the paste is not in the block").toBeDefined();
		expect(inlineInk.strokes(PATH), "the paste wrote on the note").toEqual([]);
		expect(v.selection.strokeIds, "the paste is not the selection").toEqual([p!.id]);
		const drawn = boxes.at(-1)!;
		expect([(drawn.box.x - drawn.cam.x) * drawn.cam.zoom, (drawn.box.y - drawn.cam.y) * drawn.cam.zoom, drawn.handles], "the box of the paste is not drawn on it with its handles").toEqual([
			expect.closeTo(at(p!.bbox.x, p!.bbox.y)[0], 3),
			expect.closeTo(at(p!.bbox.x, p!.bbox.y)[1], 3),
			true,
		]);
		v.applyInkOp(invertInkOp(ops[0]!));
		expect(live(p!.id), "undo did not take the paste out").toBeUndefined();
		v.applyInkOp(ops[0]!);
		expect(live(p!.id), "redo did not put the paste back").toBeDefined();
	});

	it("a cut of a block selection takes its strokes out of the block as one step and holds them", () => {
		const { v, ops, draw } = clipRig(blockPage([A(), B()]));
		draw(loopAround(10, 4, 50, 28), 2);
		expect(v.cutSelectedInk(), "the cut took nothing from the block selection").toEqual({ kind: "cut", count: 1 });
		expect(ops.map((op) => [op.type, op.path, op.pageId]), "one remove step, naming the block page").toEqual([["remove", BLOCK_1, BLOCK_1]]);
		expect(live("A"), "the cut left the stroke in the block").toBeUndefined();
		expect(clipboardSize(), "the clipboard does not hold the cut stroke").toBe(1);
		expect(v.selection.isEmpty, "the cut kept the selection").toBe(true);
		expect(inlineInk.strokes(PATH), "the cut wrote on the note").toEqual([]);
	});

	it("a block selection copied, then pasted after a click in the text, lands on the note where the block showed it, 16 off", () => {
		const { v, ops, draw } = clipRig(blockPage([A(), B()]));
		draw(loopAround(10, 4, 50, 28), 2);
		expect(v.copySelectedInk(), "premise: the copy").toBe(1);
		v.selection.clear();
		v.handleEditorPointerDown({ pointerType: "mouse" });
		v.handleEditorMouseDown({ clientX: LEFT - 50, clientY: TOP - 50, detail: 1 });
		expect(v.pasteInkHere(), "the paste landed nothing").toBe(1);
		expect(ops.map((op) => [op.type, op.path]), "one add step on the note").toEqual([["add", PATH]]);
		const [n] = inlineInk.strokes(PATH);
		expect(pointsOf(n), "the paste is not where the block showed the copy, 16 off").toEqual(near([[156, 236], [196, 256]]));
		expect(n?.width, "the paste is not at the size the block showed").toBeCloseTo(4, 6);
		expect((liveBlockPage(BLOCK_1)?.strokes ?? [A(), B()]).map((s) => s.id), "the paste went into the block").toEqual(["A", "B"]);
	});

	it("a note stroke pasted with a block selection up goes into that block, mapped into it and inside its edges", () => {
		const { v, ops, draw } = clipRig(blockPage([A(), B()]));
		const shown = copyNoteStroke(v, draw, [[LEFT - 40, TOP + 10], [LEFT - 30, TOP + 20], [LEFT - 20, TOP + 30]]);
		draw(loopAround(10, 4, 50, 28), 2);
		expect(v.selection.strokeIds, "premise: the loop in the block chose").toEqual(["A"]);
		expect(v.pasteInkHere(), "the paste landed nothing").toBe(1);
		expect(ops.slice(1).map((op) => [op.type, op.path, op.pageId]), "one add step, naming the block page").toEqual([["add", BLOCK_1, BLOCK_1]]);
		const [p] = pasted(ops);
		const bx = (shown.bbox.x - LEFT) / 2, by = (shown.bbox.y - TOP) / 2;
		const dx = Math.max(0, -bx), dy = Math.max(0, -by);
		expect(pointsOf(p), "the paste is not the note stroke in block units, at the nearest place inside").toEqual(
			near(shown.points.map((q) => [(q.x - LEFT) / 2 + dx, (q.y - TOP) / 2 + dy] as [number, number]))
		);
		expect(p!.width, "the paste is not at the size the note showed").toBeCloseTo(shown.width / 2, 6);
		expect(p!.bbox.x, "the paste is left of the block").toBeCloseTo(0, 6);
		expect(live(p!.id), "the paste is not in the block").toBeDefined();
		expect(inlineInk.strokes(PATH).length, "the paste wrote on the note").toBe(1);
	});

	it("a paste that would cross the right edge of the block slides back inside it", () => {
		const C = () => stroke("C", [{ x: 260, y: 40 }, { x: 292, y: 50 }]);
		const { v, ops, draw } = clipRig(blockPage([A(), C()]));
		draw(loopAround(250, 30, 299, 60), 2);
		expect(v.selection.strokeIds, "premise: the loop chose C").toEqual(["C"]);
		expect(v.copySelectedInk(), "premise: the copy").toBe(1);
		expect(v.pasteInkHere(), "the paste landed nothing").toBe(1);
		const [p] = pasted(ops);
		expect(p!.bbox.x + p!.bbox.width, "the paste is not inside the right edge, against it").toBeCloseTo(300, 6);
		expect(pointsOf(p), "the paste did not slide left by the overshoot alone").toEqual(near([[264, 48], [296, 58]]));
	});

	it("a paste wider than the block shrinks to the block width, inside it", () => {
		const { v, ops, draw } = clipRig(blockPage([A(), B()]));
		copyNoteStroke(v, draw, [[20, 150], [400, 152], [780, 155]]);
		draw(loopAround(10, 4, 50, 28), 2);
		expect(v.selection.strokeIds, "premise: the loop in the block chose").toEqual(["A"]);
		expect(v.pasteInkHere(), "the paste landed nothing").toBe(1);
		const [p] = pasted(ops);
		expect([p!.bbox.x, p!.bbox.width], "the paste is not as wide as the block, at its left edge").toEqual([expect.closeTo(0, 6), expect.closeTo(300, 6)]);
		expect(p!.bbox.y, "the paste is above the top of the block").toBeGreaterThanOrEqual(-1e-6);
		expect(live(p!.id), "the paste is not in the block").toBeDefined();
	});

	it("a note stroke pasted from below the block lands at its bottom, inside it", () => {
		const { v, ops, draw } = clipRig(blockPage([A(), B()]));
		copyNoteStroke(v, draw, [[300, 500], [330, 510], [360, 520]]);
		draw(loopAround(10, 4, 50, 28), 2);
		expect(v.selection.strokeIds, "premise: the loop in the block chose").toEqual(["A"]);
		expect(v.pasteInkHere(), "the paste landed nothing").toBe(1);
		const [p] = pasted(ops);
		expect(p!.bbox.y + p!.bbox.height, "the paste is not at the bottom of the block, inside it").toBeCloseTo(72, 6);
	});

	const beside: Array<[number, number]> = [[LEFT - 40, TOP + 10], [LEFT - 30, TOP + 20], [LEFT - 20, TOP + 30]];

	it("a paste after a loop in an empty block goes into that block", () => {
		const { v, ops, draw } = clipRig(blockPage([]));
		copyNoteStroke(v, draw, beside);
		draw(loopAround(10, 4, 50, 28), 2);
		expect(v.selection.isEmpty, "premise: the loop in the empty block chose nothing").toBe(true);
		expect(v.pasteInkHere(), "the paste landed nothing").toBe(1);
		expect(ops.slice(1).map((op) => [op.type, op.path, op.pageId]), "the paste is not one step in the block").toEqual([["add", BLOCK_1, BLOCK_1]]);
		expect(liveBlockPage(BLOCK_1)?.strokes.length, "the paste is not in the block").toBe(1);
		expect(inlineInk.strokes(PATH).length, "the paste wrote on the note").toBe(1);
	});

	it("after a stroke in a block a paste goes into it; after a click in the text, to the note", () => {
		const { v, ops, draw } = clipRig(blockPage([A(), B()]));
		copyNoteStroke(v, draw, beside);
		draw([at(100, 30), at(120, 40)]);
		expect(ops.map((op) => op.path), "premise: a note stroke, then a block stroke").toEqual([PATH, BLOCK_1]);
		expect(v.pasteInkHere(), "the first paste landed nothing").toBe(1);
		expect(ops.at(-1)?.path, "a paste after a stroke in the block is not in the block").toBe(BLOCK_1);
		v.handleEditorPointerDown({ pointerType: "mouse" });
		v.handleEditorMouseDown({ clientX: LEFT - 50, clientY: TOP - 50, detail: 1 });
		expect(v.pasteInkHere(), "the second paste landed nothing").toBe(1);
		expect(ops.at(-1)?.path, "a paste after a click in the text is not on the note").toBe(PATH);
		expect(inlineInk.strokes(PATH).length, "the paste after the click is not on the note").toBe(2);
	});

	const penTapInText = (v: ReturnType<typeof clipRig>["v"]): void => {
		v.handleEditorPointerDown({ pointerType: "pen" });
		v.handleEditorMouseDown({ clientX: LEFT - 50, clientY: TOP - 50, detail: 1 });
	};

	const withPenOff = (go: () => void): void => {
		const picked = toolPickedHere();
		setPenInk(false);
		try {
			go();
		} finally {
			resetPenInkForTest();
			if (picked) markToolPicked();
		}
	};

	it("with Pen off, after a stroke in a block, a pen tap in the text sends a paste to the note", () => {
		const { v, ops, draw } = clipRig(blockPage([A(), B()]));
		copyNoteStroke(v, draw, beside);
		draw([at(100, 30), at(120, 40)]);
		expect(ops.map((op) => op.path), "premise: a note stroke, then a block stroke").toEqual([PATH, BLOCK_1]);
		withPenOff(() => penTapInText(v));
		expect(v.pasteInkHere(), "the paste landed nothing").toBe(1);
		expect(ops.at(-1)?.path, "a paste after a pen tap in the text with Pen off is not on the note").toBe(PATH);
	});

	it("with Pen on, the compatibility mousedown of a pen alone (pointerdown pen, then mousedown, no pen-down) leaves a paste in the block", () => {
		const { v, ops, draw } = clipRig(blockPage([A(), B()]));
		copyNoteStroke(v, draw, beside);
		draw([at(100, 30), at(120, 40)]);
		expect(penInkEnabled(), "premise: Pen on").toBe(true);
		penTapInText(v);
		expect(v.pasteInkHere(), "the paste landed nothing").toBe(1);
		expect(ops.at(-1)?.path, "with Pen on, the compatibility mousedown of a pen took the paste out of the block").toBe(BLOCK_1);
	});

	it("with Pen on but the scale geometry not valid, a pen tap in the text sends a paste to the note", () => {
		const { v, ops, draw } = clipRig(blockPage([A(), B()]));
		copyNoteStroke(v, draw, beside);
		draw([at(100, 30), at(120, 40)]);
		expect(penInkEnabled(), "premise: Pen on").toBe(true);
		const was = (v as any).scaleGeometryValid;
		(v as any).scaleGeometryValid = false;
		try {
			penTapInText(v);
		} finally {
			(v as any).scaleGeometryValid = was;
		}
		expect(v.pasteInkHere(), "the paste landed nothing").toBe(1);
		expect(ops.at(-1)?.path, "with the scale geometry not valid, a pen tap in the text left the paste in the block").toBe(PATH);
	});

	it("a finger tap on the block keeps a paste there; a finger tap in the text sends it to the note", () => {
		const { v, ops, draw } = clipRig(blockPage([A(), B()]));
		copyNoteStroke(v, draw, beside);
		draw([at(100, 30), at(120, 40)]);
		const tap = ([x, y]: [number, number]) => v.tapReleasesSelection({ x, y, pressure: 0.5, timestamp: 0 }, { target: null, clientX: x, clientY: y });
		tap(at(150, 50));
		expect(v.pasteInkHere(), "the first paste landed nothing").toBe(1);
		expect(ops.at(-1)?.path, "a paste after a tap on the block is not in the block").toBe(BLOCK_1);
		tap([LEFT - 50, TOP - 50]);
		expect(v.pasteInkHere(), "the second paste landed nothing").toBe(1);
		expect(ops.at(-1)?.path, "a paste after a tap in the text is not on the note").toBe(PATH);
	});

	it("after a stroke in a block, a stroke on the note sends a paste to the note", () => {
		const { v, ops, draw } = clipRig(blockPage([A(), B()]));
		copyNoteStroke(v, draw, beside);
		draw([at(100, 30), at(120, 40)]);
		draw([[LEFT - 40, TOP + 60], [LEFT - 30, TOP + 70], [LEFT - 20, TOP + 80]]);
		expect(ops.map((op) => op.path), "premise: a note stroke, a block stroke, a note stroke").toEqual([PATH, BLOCK_1, PATH]);
		expect(v.pasteInkHere(), "the paste landed nothing").toBe(1);
		expect(ops.at(-1)?.path, "a paste after a stroke on the note is not on the note").toBe(PATH);
	});
});

function scrollRig(base: PageData) {
	const r = clipRig(base);
	const { v } = r;
	const page = { text: { x: 0, y: 0 }, over: { x: 0, y: 0 }, pan: v.viewportPan as { x: number; y: number }, k: 1, above: 0 };
	const Z = LAYOUT.cam.zoom;
	v.container.getBoundingClientRect = () => ({ left: page.over.x, top: page.over.y });
	const cam = () => ({ x: (page.over.x + page.pan.x - page.text.x) / page.k, y: (page.over.y + page.pan.y - page.text.y) / page.k, zoom: 1 });
	v.camera = {
		get snapshot() { return cam(); },
		screenToWorld: (x: number, y: number) => ({ x: x + cam().x, y: y + cam().y }),
		worldToScreen: (x: number, y: number) => ({ x: x - cam().x, y: y - cam().y }),
	};
	const rectOf = (top: number) => {
		const left = page.text.x + LEFT * page.k, y = page.text.y + (top + page.above) * page.k;
		return { left, top: y, right: left + LAYOUT.cssWidth * page.k, bottom: y + LAYOUT.cssHeight * page.k };
	};
	(blockAt(v.view, LEFT + 1, TOP + 1)!.wrap as { getBoundingClientRect: () => unknown }).getBoundingClientRect = () => rectOf(TOP);
	const on = (x: number, y: number, top = TOP): [number, number] => [rectOf(top).left + x * Z * page.k, rectOf(top).top + y * Z * page.k];
	const sample = ([x, y]: [number, number], t = 0) => ({ x: (x - page.over.x - page.pan.x) / page.k, y: (y - page.over.y - page.pan.y) / page.k, pressure: 0.5, timestamp: t });
	const contact = (points: Array<[number, number]>, pointerType: "pen" | "touch", buttons = 1): void => {
		v.penDown(sample(points[0]!), { pointerType, pointerId: 7, buttons, button: 0, clientX: points[0]![0], clientY: points[0]![1] });
		points.slice(1).forEach((p, i) => v.penRaw([sample(p, (i + 1) * 8)], { timeStamp: (i + 1) * 8, shiftKey: false }));
		v.penUp({ type: "pointerup", pointerType, pointerId: 7, buttons: 0, pressure: 0 });
	};
	const claims = (p: [number, number]): boolean => v.selectionTouchClaim(sample(p));
	return {
		...r, page, on, rectOf, contact, claims,
		finger: (points: Array<[number, number]>): void => { if (claims(points[0]!)) contact(points, "touch"); },
		loop: (top = TOP): void => contact([on(10, 4, top), on(50, 4, top), on(50, 28, top), on(10, 28, top), on(10, 5, top)], "pen", 2),
		scroll: (dy: number): void => { page.text.y -= dy; page.over.y -= dy; v.redrawSelectionUI(); },
		box: (): [number, number] => {
			const { cam: c, box } = r.boxes.at(-1)!;
			return [page.over.x + page.pan.x + (box.x - c.x) * c.zoom * page.k, page.over.y + page.pan.y + (box.y - c.y) * c.zoom * page.k];
		},
	};
}

describe("the selection in a block stays on its ink when the page moves", () => {
	beforeEach(() => clearInkClipboard());
	afterEach(() => clearInkClipboard());
	const px = ([x, y]: [number, number]) => [expect.closeTo(x, 3), expect.closeTo(y, 3)];

	it.each<{ name: string; move: (r: ReturnType<typeof scrollRig>) => void; drift: [number, number] | null }>([
		{ name: "scrolled", move: (r) => r.scroll(100), drift: [0, -100] },
		{ name: "scrolled, with the ink layer placed anew", move: (r) => { r.page.over.y += 300; r.scroll(150); }, drift: [0, 150] },
		{ name: "zoomed, then scrolled", move: (r) => { r.page.k = 1.5; r.v.cssScale = 1.5; r.scroll(250); }, drift: [50, -150] },
		{ name: "an Infinite canvas with a pan, then scrolled", move: (r) => { for (const p of [r.page.text, r.page.pan]) { p.x -= 60; p.y -= 30; } r.scroll(100); }, drift: [-60, -130] },
		{ name: "text put in over the block (green before too)", move: (r) => { r.page.above = 48; r.scroll(0); }, drift: null },
	])("the box is drawn on the ink, a finger on the ink and on a handle is the selection's, and none beside them: $name", ({ move, drift }) => {
		const r = scrollRig(blockPage([A(), B()]));
		r.loop();
		expect(r.v.selection.strokeIds, "premise: the loop chose").toEqual(["A"]);
		move(r);
		const a = A().bbox, ink = r.on(30, 15);
		expect.soft(r.box(), "the box is not drawn on the chosen ink").toEqual(px(r.on(a.x, a.y)));
		expect.soft(r.claims(ink), "a finger on the chosen ink is not the selection's").toBe(true);
		expect.soft(r.claims(r.on(50, 30)), "a finger on the corner handle is not the selection's").toBe(true);
		if (drift) expect.soft(r.claims([ink[0] + drift[0], ink[1] + drift[1]]), "a finger off the ink is the selection's").toBe(false);
	});

	it("after a scroll a finger beside the ink writes nothing, and a finger on the ink moves it", () => {
		const r = scrollRig(blockPage([A(), B()]));
		r.loop();
		r.scroll(100);
		const [x, y] = r.on(30, 15);
		r.finger([[x, y - 100], [x + 20, y - 90], [x + 40, y - 80]]);
		expect.soft(inlineInk.strokes(PATH), "a finger where nothing is wrote on the note").toEqual([]);
		expect.soft(r.ops, "a finger where nothing is recorded a step").toEqual([]);
		r.finger([r.on(30, 15), r.on(40, 20), r.on(50, 25)]);
		expect(r.ops.map((op) => [op.type, op.path]), "a finger on the ink did not move it").toEqual([["move", BLOCK_1]]);
		expect(live("A")?.points[0]).toMatchObject({ x: expect.closeTo(40, 3), y: expect.closeTo(20, 3) });
		expect(r.v.selection.strokeIds).toEqual(["A"]);
	});

	const steps = { scroll: (r: ReturnType<typeof scrollRig>) => r.scroll(100), copy: (r: ReturnType<typeof scrollRig>) => expect(r.v.copySelectedInk(), "premise: the copy").toBe(1) };

	it.each<{ name: string; order: Array<keyof typeof steps>; where: "block" | "note" }>([
		{ name: "copied, scrolled, then pasted into the block", order: ["copy", "scroll"], where: "block" },
		{ name: "scrolled, copied, scrolled, then pasted into the block", order: ["scroll", "copy", "scroll"], where: "block" },
		{ name: "scrolled, copied, then pasted on the note", order: ["scroll", "copy"], where: "note" },
		{ name: "copied, scrolled, then pasted on the note (green before too)", order: ["copy", "scroll"], where: "note" },
	])("a paste lands where it does without a scroll: $name", ({ order, where }) => {
		const r = scrollRig(blockPage([A(), B()]));
		r.loop();
		for (const step of order) steps[step](r);
		if (where === "note") {
			r.v.selection.clear();
			r.v.handleEditorPointerDown({ pointerType: "mouse" });
			r.v.handleEditorMouseDown({ clientX: LEFT - 50, clientY: TOP - 50, detail: 1 });
		}
		expect(r.v.pasteInkHere(), "the paste landed nothing").toBe(1);
		const [s] = (r.ops.at(-1) as Extract<InkOp, { type: "add" }>).strokes;
		expect(r.ops.at(-1)!.path).toBe(where === "note" ? PATH : BLOCK_1);
		expect(s!.points.map((q) => [q.x, q.y])).toEqual((where === "note" ? [[156, 236], [196, 256]] : [[28, 18], [48, 28]]).map((q) => px(q as [number, number])));
	});

	it("a paste into another block after a scroll lands at the place in it nearest to the copy", () => {
		const r = scrollRig(blockPage([A(), B()]));
		const under = `${NOTE_ID}.block2`, top = 500;
		const empty = { ...blockPage(), pageId: under };
		const first = unlist, wrap = { isConnected: true, getBoundingClientRect: () => r.rectOf(top) } as unknown as HTMLElement;
		const second = listBlock(r.v.view as never, {
			sourcePath: PATH, picturePath: "Original.block2.svg", wrap, pageId: under, layout: () => LAYOUT,
			pen: { page: () => liveBlockPage(under) ?? empty, fontZoom: () => FONT_ZOOM, dpr: () => 1, wet: () => null },
		});
		unlist = () => { first?.(); second(); };
		r.loop();
		steps.copy(r);
		r.loop(top);
		expect(r.v.penBlock?.pageId, "premise: the pen is in the block below").toBe(under);
		r.scroll(300);
		expect(r.v.pasteInkHere(), "the paste landed nothing").toBe(1);
		expect(r.ops.map((op) => [op.type, op.path])).toEqual([["add", under]]);
		const [s] = (r.ops[0] as Extract<InkOp, { type: "add" }>).strokes;
		expect([s!.bbox.x, s!.bbox.y]).toEqual(px([A().bbox.x, 0]));
	});

	it("in two panes on the note, one of them scrolled, each box is on the ink after a move in the other", () => {
		const base = blockPage([A(), B()]);
		const one = scrollRig(base), first = unlist;
		const two = scrollRig(base), second = unlist;
		unlist = () => { first?.(); second?.(); };
		one.loop();
		two.loop();
		one.scroll(100);
		two.contact([two.on(30, 15), two.on(40, 20), two.on(50, 25)], "pen");
		const a = live("A")!.bbox;
		expect(a.x, "premise: moved in the second pane").toBeCloseTo(A().bbox.x + 20, 3);
		expect.soft(one.box(), "the scrolled pane").toEqual(px(one.on(a.x, a.y)));
		expect.soft(two.box(), "the pane of the move").toEqual(px(two.on(a.x, a.y)));
	});

	it("while the note has no overlay there is no box and no finger on it", () => {
		const r = scrollRig(blockPage([A(), B()]));
		r.loop();
		const p = r.on(30, 15), drawn = r.boxes.length;
		r.v.container = null;
		r.v.redrawSelectionUI();
		expect(r.boxes.length, "a box was drawn").toBe(drawn);
		expect(r.claims(p)).toBe(false);
	});
});

describe("a finger that lands on the box of a block selection and goes outward has the selection", () => {
	let gone: () => void;
	beforeAll(() => void (gone = installFakeWindow()));
	afterAll(() => gone());

	const M = () => stroke("M", [{ x: 137, y: 31 }, { x: 163, y: 41 }]);
	const near = ([x, y]: [number, number]) => ({ x: expect.closeTo(x, 3), y: expect.closeTo(y, 3) });
	type Rig = ReturnType<typeof scrollRig>;
	type Way = "move" | "resize" | "turn";
	type Spot = { spot: string; at: [number, number]; out: [number, number]; way: Way };
	const SPOTS: Spot[] = [
		{ spot: "the left edge", at: [131, 36], out: [-1, 0], way: "move" },
		{ spot: "the right edge", at: [169, 36], out: [1, 0], way: "move" },
		{ spot: "the top edge", at: [138.5, 25.5], out: [0, -1], way: "move" },
		{ spot: "the bottom edge", at: [150, 47], out: [0, 1], way: "move" },
		{ spot: "a corner handle", at: [172, 50], out: [1, 1], way: "resize" },
		{ spot: "the knob", at: [150, 12], out: [1, -0.3], way: "turn" },
	];
	const zoomTo = (r: Rig, k: number): void => void (r.page.k = r.v.cssScale = k);
	const PAGES: Array<{ page: string; go: (r: Rig) => void }> = [
		{ page: "at rest", go: () => {} },
		{ page: "scrolled", go: (r) => r.scroll(100) },
		{ page: "scrolled, the ink layer placed anew", go: (r) => { r.page.over.y += 300; r.scroll(150); } },
		{ page: "zoomed", go: (r) => { zoomTo(r, 1.5); r.scroll(0); } },
		{ page: "zoomed, then scrolled", go: (r) => { zoomTo(r, 1.5); r.scroll(150); } },
		{ page: "an Infinite canvas with a pan", go: (r) => { for (const p of [r.page.text, r.page.pan]) { p.x -= 60; p.y -= 30; } r.scroll(100); } },
	];
	const SLOW = [3, 6, 9, 12, 15], FAST = [30, 42];

	function chosen(go: (r: Rig) => void): Rig {
		const r = scrollRig(blockPage([M(), B()]));
		r.contact([r.on(120, 18), r.on(180, 18), r.on(180, 56), r.on(120, 56), r.on(120, 20)], "pen", 2);
		expect(r.v.selection.strokeIds, "premise: the loop chose").toEqual(["M"]);
		go(r);
		return r;
	}

	function finger(r: Rig, points: Array<[number, number]>, o: { ink?: boolean; hook?: () => void; rested?: () => void; from?: number } = {}): void {
		const { v, page } = r;
		const win = {
			devicePixelRatio: 1, addEventListener() {}, removeEventListener() {}, requestAnimationFrame: () => 1, cancelAnimationFrame() {},
			setTimeout: (fn: () => void, ms?: number) => setTimeout(fn, ms), clearTimeout: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
		};
		const el = Object.assign(fakeEl(), { scrollWidth: 800, clientWidth: 800, scrollHeight: 3600, clientHeight: 900, ownerDocument: { defaultView: win } });
		const router = new InlinePenRouter(el as never, v.container, {
			...recorder().cb,
			fingerInk: () => o.ink === true,
			penOff: () => false,
			claimTouch: (s: { x: number; y: number }) => v.selectionTouchClaim(s),
			onBeforePenDown: () => { keepCameraBeforePenDown(v); o.hook?.(); },
			onPenDown: (s: unknown, e: unknown) => v.penDown(s, e),
			onPenRaw: (s: unknown, e: unknown) => v.penRaw(s, e),
			onPenUp: (e: unknown) => v.penUp(e),
		} as never, () => page.k, "none", () => page.pan);
		v.router = router;
		let t = o.from ?? 10;
		const send = (type: string, [x, y]: [number, number]): void =>
			el.handlers.get(type)!(penEvent(type, (t += 16), { pointerId: 31, pointerType: "touch", x, y, pressure: 0, buttons: type === "pointerup" ? 0 : 1 }));
		try {
			send("pointerdown", points[0]!);
			o.rested?.();
			for (const p of points.slice(1)) send("pointermove", p);
			send("pointerup", points.at(-1)!);
		} finally {
			router.dispose();
			v.router = undefined;
		}
	}

	const wayOut = (r: Rig, { at: from, out }: Pick<Spot, "at" | "out">, travel: number[]): Array<[number, number]> => {
		const [x, y] = r.on(...from);
		return [[x, y], ...travel.map((d): [number, number] => [x + out[0] * d, y + out[1] * d])];
	};

	function wanted(way: Way, [x, y]: [number, number], by: [number, number]): [number, number] {
		const p = M().points[0]!, b = M().bbox;
		if (way === "move") return [p.x + by[0], p.y + by[1]];
		if (way === "resize") {
			const dx = x - b.x, dy = y - b.y, s = 1 + (by[0] * dx + by[1] * dy) / (dx * dx + dy * dy);
			return [b.x + (p.x - b.x) * s, b.y + (p.y - b.y) * s];
		}
		const cx = b.x + b.width / 2, cy = b.y + b.height / 2;
		const a = Math.atan2(y + by[1] - cy, x + by[0] - cx) - Math.atan2(y - cy, x - cx), c = Math.cos(a), s = Math.sin(a);
		return [cx + (p.x - cx) * c - (p.y - cy) * s, cy + (p.x - cx) * s + (p.y - cy) * c];
	}

	function taken(r: Rig, way: Way, to: [number, number], what: string): void {
		expect.soft(inlineInk.strokes(PATH), `${what}: a line was written on the note`).toEqual([]);
		expect.soft((liveBlockPage(BLOCK_1)?.strokes ?? []).map((s) => s.id), `${what}: the strokes of the block`).toEqual(["M", "B"]);
		expect.soft(r.ops.map((op) => [op.type, op.path]), `${what}: the steps`).toEqual([[way === "move" ? "move" : "transform", BLOCK_1]]);
		expect.soft(live("M")?.points[0], `${what}: the ink did not go the finger's whole way`).toMatchObject(near(to));
		expect.soft(r.v.selection.strokeIds, `${what}: the selection went`).toEqual(["M"]);
		if (r.ops.length > 0) r.v.applyInkOp(invertInkOp(r.ops[0]!));
		expect.soft(live("M")?.points[0], `${what}: one Undo did not put the ink back`).toMatchObject(near([137, 31]));
	}

	const units = (r: Rig, { out }: Pick<Spot, "out">, travel: number[]): [number, number] => {
		const d = travel.at(-1)! / (LAYOUT.cam.zoom * r.page.k);
		return [out[0] * d, out[1] * d];
	};

	it.each(PAGES.flatMap((p) => SPOTS.map((s) => ({ ...p, ...s }))))("from $spot, slowly and fast, the ink goes the finger's whole way: $page", ({ go, way, ...s }) => {
		for (const [speed, travel] of [["slowly", SLOW], ["fast", FAST]] as const) {
			forgetBlockPage(BLOCK_1);
			const r = chosen(go);
			finger(r, wayOut(r, s, travel));
			taken(r, way, wanted(way, s.at, units(r, s, travel)), speed);
			unlist?.();
		}
	});

	const EDGE = SPOTS[0]!, ON_INK: Spot = { spot: "the ink", at: [150, 36], out: [0, 1], way: "move" };
	const OUTSIDE: Spot = { spot: "just outside the box", at: [127, 36], out: [-1, 0], way: "move" };
	const INK = [{ inks: "off", ink: false }, { inks: "on", ink: true }];

	it.each(PAGES.flatMap((p) => INK.flatMap((i) => [EDGE, ON_INK].map((s) => ({ ...p, ...i, ...s })))))("from $spot with finger ink $inks the ink goes with the finger and no line is written: $page", ({ go, way, ink, ...s }) => {
		const r = chosen(go), travel = [45, 60];
		finger(r, wayOut(r, s, travel), { ink });
		taken(r, way, wanted(way, s.at, units(r, s, travel)), s.spot);
	});

	it.each(PAGES)("from just outside the box a finger writes nothing with finger ink off, and with it on a line from where it landed (green before too): $page", ({ go }) => {
		const off = chosen(go);
		finger(off, wayOut(off, OUTSIDE, FAST));
		expect.soft([off.ops, inlineInk.strokes(PATH), off.v.selection.strokeIds], "finger ink off").toEqual([[], [], ["M"]]);
		unlist?.();
		forgetBlockPage(BLOCK_1);
		const on = chosen(go);
		finger(on, wayOut(on, OUTSIDE, FAST), { ink: true });
		expect(on.ops.map((op) => [op.type, op.path]), "finger ink on").toEqual([["add", BLOCK_1]]);
		expect((on.ops[0] as Extract<InkOp, { type: "add" }>).strokes[0]!.points[0], "the line does not start where the finger landed").toMatchObject(near(OUTSIDE.at));
		expect(inlineInk.strokes(PATH), "the line went on the note").toEqual([]);
	});

	it.each(PAGES.slice(0, 3).flatMap((p) => SPOTS.map((s) => ({ ...p, ...s }))))("a pen from $spot is as it was (green before too): $page", ({ go, way, ...s }) => {
		const r = chosen(go);
		const at: [number, number] = s.spot === "a corner handle" ? [170, 48] : s.at;
		r.contact(wayOut(r, { ...s, at }, FAST), "pen");
		taken(r, way, wanted(way, at, units(r, s, FAST)), s.spot);
	});

	it.each([EDGE, ON_INK])("the page scrolls 20 px under a finger that waits on $spot, with no zoom: the ink goes with the page's scroll and the finger's way, so it stays under the finger", (s) => {
		const r = chosen(() => {});
		finger(r, wayOut(r, s, FAST), { rested: () => r.scroll(20) });
		const [x, y] = units(r, s, FAST);
		taken(r, "move", wanted("move", s.at, [x, y + 20 / LAYOUT.cam.zoom]), s.spot);
	});

	const ZOOMED: Array<{ page: string; go: (r: Rig) => void }> = [
		{ page: "only zoomed", go: () => {} },
		{ page: "only scrolled", go: (r) => r.scroll(150) },
		{ page: "only panned", go: (r) => { for (const p of [r.page.text, r.page.pan]) { p.x -= 60; p.y -= 30; } r.scroll(0); } },
	];
	it.each(ZOOMED.flatMap((p) => [...SPOTS, ON_INK].map((s) => ({ ...p, ...s }))))("in a zoomed note whose camera reads a hair off at the claim, from $spot, slowly and fast, the ink goes the finger's whole way: $page", ({ go, way, ...s }) => {
		for (const [speed, travel] of [["slowly", SLOW], ["fast", FAST]] as const) {
			forgetBlockPage(BLOCK_1);
			const r = chosen((q) => { zoomTo(q, 1.5); go(q); });
			finger(r, wayOut(r, s, travel), { hook: () => { r.page.text.x -= 1e-4; r.page.text.y += 1e-4; } });
			taken(r, way, wanted(way, s.at, units(r, s, travel)), speed);
			unlist?.();
		}
	});

	it("in a zoomed note a finger on an attach pin inside the box, after a tap elsewhere on the box, takes the ink from where it is claimed: no jump by the way from the tap", () => {
		const r = chosen((q) => zoomTo(q, 1.5));
		finger(r, [r.on(...EDGE.at)]);
		expect([r.ops, r.v.selection.strokeIds], "premise: the tap did nothing").toEqual([[], ["M"]]);
		r.v.selectionContactAt = () => "pin";
		finger(r, wayOut(r, ON_INK, FAST), { from: 1000, hook: () => { r.page.text.x -= 1e-4; r.page.text.y += 1e-4; } });
		taken(r, "move", wanted("move", ON_INK.at, units(r, ON_INK, [FAST[1]! - FAST[0]!])), "the pin");
	});

	const zoomEnds = (r: Rig): void => {
		zoomTo(r, 1.5);
		r.page.text.x -= 60;
		r.page.text.y -= 140;
		r.page.over.y -= 90;
	};
	it.each([
		{ ends: "ended by the claim", settles: false },
		{ ends: "ended while the finger waited", settles: true },
	].flatMap((e) => [{ ...e, speed: "slowly", travel: SLOW }, { ...e, speed: "fast", travel: FAST }]))("a zoom $ends, the finger goes $speed: no line and no jump, the ink goes the finger's whole way", ({ settles, travel }) => {
		for (const s of [EDGE, ON_INK]) {
			forgetBlockPage(BLOCK_1);
			const r = chosen(() => {});
			const rested = (): void => {
				const before = r.v.camera.snapshot;
				zoomEnds(r);
				selectionTouchAfterSettle(r.v, before);
			};
			finger(r, wayOut(r, s, travel), settles ? { rested } : { hook: () => zoomEnds(r) });
			taken(r, "move", wanted("move", s.at, units(r, s, travel)), s.spot);
			unlist?.();
		}
	});
});

describe("a block widens to the right as the pen writes past it", () => {
	const PANE = { room: 1000, infinite: false };
	function widenRig(box: { width: number; height: number; madeWidth?: number }) {
		const r = rig(blockPage());
		unlist?.();
		const layout = blockLayout(box, 600, ROW, FONT_ZOOM, PANE)!;
		const wrap = { isConnected: true, getBoundingClientRect: () => ({ left: LEFT, top: TOP, right: LEFT + 600, bottom: TOP + layout.cssHeight }) } as unknown as HTMLElement;
		const page = { ...blockPage(), blockBox: { ...box } };
		unlist = listBlock(r.v.view as never, { wrap, pageId: BLOCK_1, layout: () => layout, pen: { page: () => liveBlockPage(BLOCK_1) ?? page, fontZoom: () => FONT_ZOOM, dpr: () => 1, wet: () => null } });
		r.v.view.contentDOM = { children: [], getBoundingClientRect: () => ({ left: LEFT, right: LEFT + 600, top: 0, bottom: 900 }) };
		return r;
	}

	afterEach(() => resetPenOnlyForTest());

	const rows: Array<[string, () => void]> = [
		["a stroke from inside the block out past its right side widens the box to the ink plus three rows", () => {
			const { draw } = widenRig({ width: 300, height: 72 });
			draw([[LEFT + 500, TOP + 20], [LEFT + 600, TOP + 25], [LEFT + 700, TOP + 30]]);
			const box = saved.at(-1)?.data.blockBox;
			const strokes = liveBlockPage(BLOCK_1)!.strokes;
			const s = strokes.at(-1)!;
			const rowUnits = ROW / FONT_ZOOM;
			expect(saved.at(-1)?.pageId, "premise: a block stroke").toBe(BLOCK_1);
			expect(box?.width, "the box widened").toBeCloseTo(s.bbox.x + s.bbox.width + 3 * rowUnits, 6);
			expect(box?.madeWidth, "the made width is kept").toBe(300);
			expect(box?.height, "the height is the height rule's alone").toBe(fittedBlockBox({ width: 1e6, height: 72 }, strokes, rowUnits)!.height);
		}],
		["a stroke out past the pane edge widens the box only to the pane edge", () => {
			const { draw } = widenRig({ width: 300, height: 72 });
			draw([[LEFT + 500, TOP + 20], [LEFT + 800, TOP + 25], [LEFT + 1100, TOP + 30]]);
			expect(saved.at(-1)?.data.blockBox).toMatchObject({ width: 500, madeWidth: 300 });
			expect(liveBlockPage(BLOCK_1)!.strokes.at(-1)!.points.at(-1)!.x, "the ink past the edge is kept").toBeGreaterThan(500);
		}],
		["pen only with canvas off, a tip on the widened part beside the text inks in the block, not a pan", () => {
			const { v, draw } = widenRig({ width: 400, height: 72, madeWidth: 300 });
			v.canvasMode = false;
			setPenOnly(true);
			draw([[LEFT + 650, TOP + 20], [LEFT + 680, TOP + 25], [LEFT + 700, TOP + 30]]);
			expect(saved.at(-1)?.pageId, "the stroke went into the block").toBe(BLOCK_1);
			expect(liveBlockPage(BLOCK_1)?.strokes, "one block stroke").toHaveLength(1);
		}],
	];
	it.each(rows)("%s", (_name, run) => {
		run();
	});
});

describe("a block changes to a picture during an edit", () => {
	const other = "Other.md";
	const unload: (() => void)[] = [];
	afterEach(() => {
		for (const stop of unload.splice(0)) stop();
		inlineInk.handleDelete(PATH);
		(inlineInk as unknown as { host: unknown }).host = null;
	});

	function open() {
		vi.stubGlobal("window", globalThis);
		const { r, host } = hostOn([PATH, other], unload);
		for (const path of [PATH, other]) r.texts.set(path, "---\nhandwriting-page-id: " + NOTE_ID + "\n---\nBody");
		r.plugin.pageIds.register(PATH, NOTE_ID);
		const joins: PageData[] = [];
		setBlockSaves((_source, joined) => ({
			schedule: (pageId, data) => {
				if (joined) joins.push(data);
				else saved.push({ pageId, data });
			},
		}));
		const base = blockPage([A(), B()]);
		const input = clipRig(base);
		Object.assign(input.v.view, {
			state: { doc: DOC, field: () => undefined },
			contentDOM: { getBoundingClientRect: () => ({ left: 0 }) },
			posAtCoords: () => 0,
			coordsAtPos: () => null,
		});
		instances.add(input.v);
		unload.push(() => instances.delete(input.v));
		const away = () => r.plugin.pageIds.claimOwnership(NOTE_ID, other);
		return { ...input, base, r, away, host, joins };
	}

	it.each(["delete", "recolour", "paste", "move"])("the holder can %s selected block ink and undo and redo", (action) => {
		const { v, draw, ops } = open();
		draw(loopAround(10, 4, 50, 28), 2);
		expect(v.selection.strokeIds).toEqual(["A"]);
		if (action === "delete") expect(v.deleteSelectedInk()).toEqual({ kind: "deleted", count: 1 });
		if (action === "recolour") expect(v.recolourInk(["A"], "pen", "#FF0000")).toBe(true);
		if (action === "move") draw([at(30, 15), at(50, 25)]);
		if (action === "paste") {
			expect(v.copySelectedInk()).toBe(1);
			expect(v.pasteInkHere()).toBe(1);
			clearInkClipboard();
		}
		expect(ops).toHaveLength(1);
		expect(ops[0]!.path).toBe(BLOCK_1);
		expect(ops[0]!.historyIdentity).toBeDefined();
		const changed = saved[0]!.data.strokes;
		expect(v.applyInkOp(invertInkOp(ops[0]!))).toBe(true);
		expect(saved[1]!.data.strokes.map((s) => s.id)).toEqual(["A", "B"]);
		expect(v.applyInkOp(ops[0]!)).toBe(true);
		expect(saved[2]!.data.strokes).toEqual(changed);
	});

	it.each(["selection", "contact", "paste"])("an id clash releases the block immediately for %s", (action) => {
		const { v, r, draw, ops } = open();
		const occupied = "occupied-id";
		r.texts.set(other, r.texts.get(other)!.replace(NOTE_ID, occupied));
		r.plugin.pageIds.register(other, occupied);
		vi.spyOn(r.plugin, "resolveDuplicate").mockResolvedValue(undefined);
		const clash = () => {
			r.texts.set(PATH, r.texts.get(PATH)!.replace(NOTE_ID, occupied));
			r.plugin.checkPageIdentity(PATH);
			expect(r.plugin.pageIds.owner(NOTE_ID)).toBe(PATH);
		};
		if (action === "contact") {
			draw([at(30, 15), at(35, 15)], 32, () => {
				expect(blockContactDown(BLOCK_1)).toBe(true);
				clash();
				expect.soft(blockContactDown(BLOCK_1)).toBe(false);
			});
		} else {
			draw(loopAround(10, 4, 50, 28), 2);
			expect(v.selection.strokeIds).toEqual(["A"]);
			expect(v.penBlock?.pageId).toBe(BLOCK_1);
			if (action === "selection") {
				clash();
				expect.soft(v.penBlock).toBeNull();
				expect.soft(v.selection.isEmpty).toBe(true);
			} else {
				try {
					expect(v.copySelectedInk()).toBe(1);
					clash();
					expect(v.pasteInkHere()).toBe(1);
					expect(inlineInk.strokes(PATH)).toHaveLength(1);
					expect(ops.map(op => op.path)).toEqual([PATH]);
				} finally {
					clearInkClipboard();
				}
			}
		}
		expect(saved).toEqual([]);
	});

	it("the holder can grow and lock its block", () => {
		const { draw, base } = open();
		draw([at(50, 15), at(60, 180)]);
		expect(saved[0]!.data.blockBox!.height).toBeGreaterThan(72);
		expect(setBlockLock(BLOCK_1, true, base, ROW, undefined, PATH)).toBe(true);
		expect(saved[1]!.data.blockBox?.locked).toBe(true);
	});

	it("a refused undo leaves another pane's erase in progress", () => {
		const { v, draw, ops, away } = open();
		draw([at(60, 12), at(100, 12)]);
		away();
		const end = vi.fn();
		const pane = { blockContact: { holdsCopy: true, pageId: BLOCK_1 }, endLiveGestureForHistory: end } as unknown as InkOverlayPlugin;
		instances.add(pane);
		unload.push(() => instances.delete(pane));
		expect(v.applyInkOp(invertInkOp(ops[0]!))).toBe(false);
		expect(end).not.toHaveBeenCalled();
	});

	it.each([0, 6000])("an id change refuses a pending lift after %i ms", async (delay) => {
		const { v, r } = open();
		r.texts.delete(other);
		r.plugin.buildPageIdIndex();
		const [x, y] = at(30, 15);
		v.penDown({ x, y, pressure: 0.5, timestamp: 0 }, { pointerType: "pen", pointerId: 7, buttons: 1, button: 0, clientX: x, clientY: y });
		expect(v.blockContact).toBeTruthy();
		r.texts.set(PATH, "---\nhandwriting-page-id: moved-id\n---\nBody");
		r.plugin.checkPageIdentity(PATH);
		if (delay) await vi.advanceTimersByTimeAsync(delay);
		v.penUp({ type: "pointerup", pointerType: "pen", pointerId: 7, buttons: 0, pressure: 0 });
		expect(saved).toEqual([]);
		expect(blockAt(v.view, x, y)).toBeNull();
	});

	it.each(["picture", "holder"])("a temporary %s change releases the selection and keeps the pending stroke on the note once", async (reason) => {
		const { v, draw, ops, r, host, away, base } = open();
		const picture = "Original.block1.svg";
		const own = r.fake.files.get(picture)!.replace("shared-id.block1", BLOCK_1);
		const marks = new BlockMarks(host);
		const change = async (text: string) => {
			r.fake.externalWrite(picture, text);
			marks.invalidate(picture);
			expect(await marks.refresh(picture)).toBe(true);
		};
		await change(own);
		const interrupt = async () => {
			if (reason === "holder") {
				away();
				r.plugin.pageIds.claimOwnership(NOTE_ID, PATH);
			} else {
				await change(own.replace(BLOCK_1, NOTE_ID + ".block2"));
				await change(own);
			}
		};
		instances.delete(v);
		await inlineInk.ensureLoaded(PATH);
		instances.add(v);
		const blockFile = ".handwriting/" + BLOCK_1 + ".json";
		r.fake.externalWrite(blockFile, serializePage(base));
		setBlockSaves(r.plugin.store);
		draw(loopAround(10, 4, 50, 28), 2);
		expect(v.selection.strokeIds).toEqual(["A"]);
		await interrupt();
		expect.soft(v.selection.isEmpty).toBe(true);
		v.selection.clear();
		const [x, y] = at(90, 15);
		v.penDown({ x, y, pressure: 0.5, timestamp: 0 }, { pointerType: "pen", pointerId: 7, buttons: 1, button: 0, clientX: x, clientY: y });
		const contact = v.blockContact;
		expect(contact).toBeTruthy();
		v.penRaw([{ x: x + 30, y: y + 10, pressure: 0.5, timestamp: 8 }], { timeStamp: 8, shiftKey: false });
		await interrupt();
		v.penUp({ type: "pointerup", pointerType: "pen", pointerId: 7, buttons: 0, pressure: 0 });
		expect(contact.lift()).toBeNull();
		expect.soft(ops.map((op) => op.path)).toEqual([PATH]);
		instances.delete(v);
		await vi.advanceTimersByTimeAsync(16000);
		const reopened = new PageStore({ vault: { adapter: r.fake } } as never);
		expect((await reopened.load(BLOCK_1))?.data.strokes.map((s) => s.id)).toEqual(["A", "B"]);
		const note = (await reopened.load(NOTE_ID))!.data.strokes;
		expect(note).toHaveLength(1);
		expect(note[0]!.points[0]).toMatchObject({ x, y });
		expect(note[0]!.points.at(-1)).toMatchObject({ x: x + 30, y: y + 10 });
	});

	it.each(["eraser", "lasso loop", "lasso move"])("a rename while the %s is down keeps the gesture in the block", async tool => {
		const { r, v, base, draw, ops } = open();
		const file = { path: PATH };
		const renamed = "Renamed.md";
		v.filePath = () => file.path;
		v.view.state = { doc: DOC, field: () => ({ file }) };
		instances.delete(v);
		await inlineInk.ensureLoaded(PATH);
		instances.add(v);
		r.fake.externalWrite(".handwriting/" + BLOCK_1 + ".json", serializePage(base));
		setBlockSaves(r.plugin.store);
		const rename = () => {
			expect(blockContactDown(BLOCK_1)).toBe(true);
			file.path = renamed;
			r.texts.set(renamed, r.texts.get(PATH)!);
			r.texts.delete(PATH);
			inlineInk.handleRename(PATH, renamed);
			r.plugin.pageIds.handleRename(PATH, renamed);
			expect.soft(blockContactDown(BLOCK_1)).toBe(true);
		};
		try {
			if (tool === "eraser") draw([at(30, 15), at(35, 15)], 32, rename);
			else {
				draw(loopAround(10, 4, 50, 28), 2, tool === "lasso loop" ? rename : undefined);
				expect(v.selection.strokeIds).toEqual(["A"]);
				if (tool === "lasso move") draw([at(30, 15), at(50, 25)], 1, rename);
			}
			instances.delete(v);
			await vi.advanceTimersByTimeAsync(16000);
			const reopened = await new PageStore({ vault: { adapter: r.fake } } as never).load(BLOCK_1);
			expect(inlineInk.strokes(renamed)).toHaveLength(0);
			expect(ops.map(op => op.path)).toEqual(tool === "lasso loop" ? [] : [BLOCK_1]);
			expect(reopened?.data.strokes.map(s => s.id)).toEqual(tool === "eraser" ? ["B"] : ["A", "B"]);
			if (tool === "lasso move") expect(reopened!.data.strokes[0]!.points[0]!.x).toBeCloseTo(base.strokes[0]!.points[0]!.x + 20);
		} finally {
			inlineInk.handleDelete(renamed);
		}
	});

	it.each(["pen", "eraser", "lasso move"])("a rename while using the %s keeps the edit and picture while the cache catches up", async tool => {
		const { r, v, base, draw, ops } = open();
		const file = { path: PATH };
		const renamed = "Renamed.md";
		v.filePath = () => file.path;
		v.view.state = { doc: DOC, field: () => ({ file }) };
		instances.delete(v);
		await inlineInk.ensureLoaded(PATH);
		instances.add(v);
		r.fake.externalWrite(".handwriting/" + BLOCK_1 + ".json", serializePage(base));
		const asked: AskedBlockSaves = new Map();
		const writer = new BlockSvgWriter(blockSvgHost(r.plugin, asked));
		writeBlockPicturesOnSaves(r.plugin.store, writer, asked);
		setBlockSaves(writer.savesFor);
		r.plugin.app.vault.create = async (path: string, text: string) => r.fake.externalWrite(path, text);
		const cache = r.plugin.app.metadataCache.getFileCache;
		const rename = () => {
			file.path = renamed;
			r.texts.set(renamed, r.texts.get(PATH)!);
			r.texts.delete(PATH);
			inlineInk.handleRename(PATH, renamed);
			r.plugin.pageIds.handleRename(PATH, renamed);
			r.plugin.app.metadataCache.getFileCache = () => null;
		};
		try {
			if (tool === "pen") draw([at(90, 15), at(110, 15)], 1, rename);
			if (tool === "eraser") draw([at(30, 15), at(35, 15)], 32, rename);
			if (tool === "lasso move") {
				draw(loopAround(10, 4, 50, 28), 2);
				expect(v.selection.strokeIds).toEqual(["A"]);
				draw([at(30, 15), at(50, 25)], 1, rename);
			}
			instances.delete(v);
			await vi.advanceTimersByTimeAsync(1600);
			r.plugin.app.metadataCache.getFileCache = cache;
			await vi.advanceTimersByTimeAsync(16000);
			const reopened = await new PageStore({ vault: { adapter: r.fake } } as never).load(BLOCK_1);
			expect(inlineInk.strokes(renamed)).toHaveLength(0);
			expect(ops.map(op => op.path)).toEqual([BLOCK_1]);
			expect(reopened?.data.strokes).toHaveLength(tool === "eraser" ? 1 : tool === "pen" ? 3 : 2);
			if (tool === "lasso move") expect(reopened!.data.strokes[0]!.points[0]!.x).toBeCloseTo(base.strokes[0]!.points[0]!.x + 20);
			expect(r.fake.files.has("Renamed.block1.svg")).toBe(true);
		} finally {
			inlineInk.handleDelete(renamed);
		}
	});

	it("pastes into the note when the block becomes a picture before the selection clears", () => {
		const { v, draw, r, ops } = open();
		draw(loopAround(10, 4, 50, 28), 2);
		try {
			expect(v.copySelectedInk()).toBe(1);
			r.texts.set(PATH, r.texts.get(PATH)!.replace(NOTE_ID, "different-id"));
			expect(v.penBlock?.pageId).toBe(BLOCK_1);
			expect(v.pasteInkHere()).toBe(1);
			expect(ops.map(op => op.path)).toEqual([PATH]);
			expect(inlineInk.strokes(PATH)).toHaveLength(1);
			expect(saved).toEqual([]);
		} finally {
			clearInkClipboard();
		}
	});

	it("a rename while the pen is down keeps the stroke in the block", async () => {
		const { r, v, base, draw, ops } = open();
		const file = { path: PATH };
		const renamed = "Renamed.md";
		v.filePath = () => file.path;
		v.view.state = { doc: DOC, field: () => ({ file }) };
		instances.delete(v);
		await inlineInk.ensureLoaded(PATH);
		instances.add(v);
		r.fake.externalWrite(".handwriting/" + BLOCK_1 + ".json", serializePage(base));
		setBlockSaves(r.plugin.store);
		try {
			draw([at(60, 15), at(90, 25)], 1, () => {
				expect(blockContactDown(BLOCK_1)).toBe(true);
				file.path = renamed;
				r.texts.set(renamed, r.texts.get(PATH)!);
				r.texts.delete(PATH);
				inlineInk.handleRename(PATH, renamed);
				r.plugin.pageIds.handleRename(PATH, renamed);
			});
			instances.delete(v);
			await vi.advanceTimersByTimeAsync(16000);
			const reopened = new PageStore({ vault: { adapter: r.fake } } as never);
			expect.soft(ops.map(op => op.path)).toEqual([BLOCK_1]);
			expect.soft(inlineInk.strokes(renamed)).toHaveLength(0);
			expect((await reopened.load(BLOCK_1))?.data.strokes.map(s => s.id)).toEqual(["A", "B", expect.any(String)]);
		} finally {
			inlineInk.handleDelete(renamed);
		}
	});

	it("the holder can write and erase its own block", () => {
		const { draw } = open();
		draw([at(100, 30), at(130, 30)]);
		draw([at(115, 30), at(116, 30)], 32);
		expect(saved.map((s) => s.data.strokes.map((p) => p.id))).toEqual([["A", "B", expect.any(String)], ["A", "B"]]);
	});

	it.each([1, 32])("a stale widget no longer catches button %i in the copy", (buttons) => {
		const { v, draw, away } = open();
		away();
		expect.soft(blockAt(v.view, ...at(30, 15))).toBeNull();
		draw([at(30, 15), at(35, 15)], buttons);
		expect(saved).toEqual([]);
		if (buttons === 1) expect(inlineInk.strokes(PATH)).toHaveLength(1);
	});

	it("a pen already down lands once in the note at the drawn position without growing the block", () => {
		const { v, draw, away, ops } = open();
		draw([at(30, 15), at(50, 35), at(80, 120)], 1, away);
		expect.soft(saved).toEqual([]);
		expect(ops.map((op) => op.path)).toEqual([PATH]);
		const strokes = inlineInk.strokes(PATH);
		expect(strokes).toHaveLength(1);
		expect(strokes[0]!.points[0]).toMatchObject({ x: at(30, 15)[0], y: at(30, 15)[1] });
		expect(strokes[0]!.points.at(-1)!.y).toBeGreaterThan(at(80, 72)[1]);
		expect(v.blockContact).toBeNull();
	});

	it.each([false, true])("an id edit during the stroke keeps only the same file eligible (replaced: %s)", async (replaced) => {
		const { v, draw, away, r, ops } = open();
		let file = { path: PATH };
		instances.delete(v);
		await inlineInk.ensureLoaded(PATH);
		instances.add(v);
		v.view.state = { doc: DOC, field: () => ({ file }) };
		expect(inlineInk.pageIdOf(PATH)).toBeTruthy();
		draw([at(30, 15), at(50, 35)], 1, () => {
			away();
			r.texts.set(PATH, "---\nhandwriting-page-id: fresh-page\n---\nBody");
			inlineInk.handleDeclaimed(PATH);
			if (replaced) file = { path: PATH };
		});
		expect(saved).toEqual([]);
		expect(ops.map((op) => op.path)).toEqual(replaced ? [] : [PATH]);
		expect(inlineInk.strokes(PATH)).toHaveLength(replaced ? 0 : 1);
	});

	it("a lost erase ends in every pane before lift and ignores the remaining samples", () => {
		const { draw, away, v, ops } = open();
		const views: string[][][] = [[], []];
		const stops = views.map(shown => drawBlockChanges(BLOCK_1, page => shown.push(page.strokes.map(s => s.id))));
		try {
			draw([at(30, 15), at(35, 15)], 32, () => {
				expect(blockContactDown(BLOCK_1)).toBe(true);
				expect(views.map(shown => shown.at(-1))).toEqual([["B"], ["B"]]);
				away();
				expect.soft(blockContactDown(BLOCK_1)).toBe(false);
				expect.soft(views.map(shown => shown.at(-1))).toEqual([["A", "B"], ["A", "B"]]);
				const [x, y] = at(115, 30);
				v.penRaw([{ x, y, pressure: 0.5, timestamp: 16 }], { timeStamp: 16, shiftKey: false });
				expect.soft(views.map(shown => shown.at(-1))).toEqual([["A", "B"], ["A", "B"]]);
			});
			expect(ops).toEqual([]);
			expect(saved).toEqual([]);
		} finally {
			for (const stop of stops) stop();
		}
	});

	it("the eraser rolls its preview back when the original takes the id before lift", () => {
		const { draw, away } = open();
		const shown: string[][] = [];
		const stop = drawBlockChanges(BLOCK_1, (p) => shown.push(p.strokes.map((s) => s.id)));
		try {
			draw([at(30, 15), at(35, 15)], 32, away);
			expect(shown[0]).toEqual(["B"]);
			expect.soft(shown.at(-1)).toEqual(["A", "B"]);
			expect(saved).toEqual([]);
		} finally {
			stop();
		}
	});

	it.each(["move", "delete", "recolour", "idle"])("lets go of a selection before a foreign %s", async (action) => {
		const { v, draw, away } = open();
		draw(loopAround(10, 4, 50, 28), 2);
		expect(v.selection.strokeIds).toEqual(["A"]);
		if (action === "move") draw([at(30, 15), at(50, 25)], 1, away);
		else away();
		if (action === "delete") v.deleteSelectedInk();
		if (action === "recolour") v.recolourInk(["A"], "pen", "#FF0000");
		await Promise.resolve();
		expect.soft(saved).toEqual([]);
		expect(v.selection.isEmpty).toBe(true);
	});

	it.each(["undo", "redo", "unbound"])("spends a refused %s without editing the original", (action) => {
		const { v, draw, ops, away } = open();
		draw([at(60, 12), at(100, 12)]);
		const step = ops[0]!;
		const undo = invertInkOp(step);
		if (action === "redo") expect(v.applyInkOp(undo)).toBe(true);
		const count = saved.length;
		if (action !== "unbound") away();
		const op = action === "unbound" ? JSON.parse(JSON.stringify(undo)) as InkOp : action === "redo" ? step : undo;
		expect.soft(v.applyInkOp(op)).toBe(false);
		expect(saved).toHaveLength(count);
	});

	it.each(["lock", "queue", "cap", "unknown"])("checks the requester when a size change saves (%s)", (action) => {
		const { base, away } = open();
		if (action === "queue") beginBlockContact(BLOCK_1);
		if (action === "lock") away();
		setBlockLock(BLOCK_1, true, base, ROW, () => {
			if (action === "cap") away();
			return 300;
		}, action === "unknown" ? undefined : PATH);
		if (action === "queue") {
			away();
			endBlockContact(BLOCK_1);
		}
		expect(saved).toEqual([]);
	});


	it.each([
		{ change: "lift", transfer: true },
		{ change: "lock", transfer: true },
		{ change: "lift", transfer: false },
		{ change: "lock", transfer: false },
	])("a held block read keeps the disk revision and the $change after reopen (transfer: $transfer)", async ({ change, transfer }) => {
		vi.stubGlobal("window", globalThis);
		const { r, host } = hostOn([PATH, other], unload);
		const store: PageStore = r.plugin.store;
		const file = `.handwriting/${BLOCK_1}.json`;
		for (const path of [PATH, other]) r.texts.set(path, `---\nhandwriting-page-id: ${NOTE_ID}\n---\nBody`);
		r.plugin.pageIds.register(PATH, NOTE_ID);
		setBlockSaves(store);
		const base = blockPage([A(), B()]);
		const { draw } = lassoRig(base);
		const pages = new BlockPages(host);
		r.fake.externalWrite(file, serializePage(base));
		expect(await pages.load(BLOCK_1, "first")).toBe(true);
		expect(liveBlockPage(BLOCK_1)?.strokes.map((s) => s.id)).toEqual(["A", "B"]);
		expect(store.busy).toBe(false);

		const remote = blockPage([A(), B(), stroke("remote", [{ x: 22, y: 12 }, { x: 60, y: 16 }])]);
		remote.unknownTop = { laterPageField: { version: 6 } };
		remote.unknownByObject.remote = { laterStrokeField: [2, 4] };
		r.fake.externalWrite(file, serializePage(remote));
		const held = gate();
		const reads = vi.spyOn(r.fake, "read");
		r.fake.readGate = held.promise;
		const reading = pages.load(BLOCK_1, "newer");
		await vi.advanceTimersByTimeAsync(1);
		expect(reads).toHaveBeenCalledWith(file);
		expect(store.latestUnlanded(BLOCK_1)).toBeNull();
		if (change === "lift") draw([at(70, 15), at(90, 15)]);
		else expect(setBlockLock(BLOCK_1, true, base, ROW, undefined, PATH)).toBe(true);
		if (transfer) r.plugin.pageIds.claimOwnership(NOTE_ID, other);
		expect(host.noteFor!(NOTE_ID)).toBe(transfer ? other : PATH);
		held.release();
		r.fake.readGate = null;
		expect(await reading).toBe(true);
		const queued = store.latestUnlanded(BLOCK_1)!;
		expect(queued.strokes.map((s) => s.id)).toEqual(change === "lift" ? ["A", "B", "remote", expect.any(String)] : ["A", "B", "remote"]);
		expect(queued.blockBox?.locked === true).toBe(change === "lock");
		expect(pages.peek(BLOCK_1, "newer")?.unknownTop).toEqual(remote.unknownTop);
		await vi.runAllTimersAsync();
		expect(store.busy).toBe(false);

		const lifted = queued.strokes.slice(3);
		const expected = [...remote.strokes, ...lifted];
		const disk = JSON.parse(r.fake.files.get(file)!);
		const reopened = await new PageStore({ vault: { adapter: r.fake } } as never).load(BLOCK_1);
		expect(reopened?.damaged).toBeFalsy();
		expect(reopened?.data.pageId).toBe(BLOCK_1);
		expect(reopened?.data.blockBox?.locked === true).toBe(change === "lock");
		expect.soft(reopened?.data.strokes.map((s) => s.id)).toEqual(expected.map((s) => s.id));
		expect.soft(reopened?.data.unknownTop).toEqual(remote.unknownTop);
		expect.soft(reopened?.data.unknownByObject.remote).toEqual(remote.unknownByObject.remote);
		expect(disk.strokes).toEqual(JSON.parse(serializePage({ ...remote, strokes: expected })).strokes);
	});

	it("a late join retains remote ink for the new holder without saving for the previous holder", () => {
		const { base, draw, away, joins } = open();
		const read = blockReadStart(BLOCK_1, base);
		draw([at(70, 15), at(90, 15)]);
		const local = saved[0]!.data.strokes.at(-1)!;
		away();
		const remote = stroke("remote", [{ x: 40, y: 10 }]);
		blockPageRead(BLOCK_1, blockPage([A(), B(), remote]), read);
		expect(joins.map((p) => p.strokes.map((s) => s.id))).toEqual([["A", "B", "remote", local.id]]);
		expect(saved).toHaveLength(1);
		changeBlockStrokes(BLOCK_1, (list) => [...list, stroke("next", [{ x: 1, y: 2 }])], base, ROW, undefined, other);
		expect(saved[1]!.data.strokes.map((s) => s.id)).toEqual(["A", "B", "remote", local.id, "next"]);
	});

	it("a grow and a late join cannot write under the previous holder", () => {
		const { base, draw, away, joins } = open();
		const read = blockReadStart(BLOCK_1, base);
		draw([at(70, 15), at(90, 15)]);
		away();
		changeBlockStrokes(BLOCK_1, (list) => [...list, stroke("low", [{ x: 10, y: 500 }])], base, ROW, undefined, PATH);
		blockPageRead(BLOCK_1, base, read);
		expect(joins.map((p) => p.strokes.map((s) => s.id))).toEqual([["A", "B", saved[0]!.data.strokes.at(-1)!.id]]);
		expect(saved).toHaveLength(1);
	});

	it.each(["visible", "gap", "no ID", "pen target", "old record", "stale cache", "deleted", "recreated", "write error", "locked"])(
		"pastes only into the current writable note when the block changes (%s)", async state => {
			const { r, v, base, draw, ops } = open();
			const target = "different-id", file = ".handwriting/" + BLOCK_1 + ".json";
			const original = serializePage(base);
			r.fake.externalWrite(file, original);
			const asked: AskedBlockSaves = new Map();
			const writer = new BlockSvgWriter(blockSvgHost(r.plugin, asked));
			writeBlockPicturesOnSaves(r.plugin.store, writer, asked);
			setBlockSaves(writer.savesFor);
			unload.push(() => writer.dispose());
			const vault = r.plugin.app.vault, cache = r.plugin.app.metadataCache;
			vault.create = async (p: string, text: string) => r.fake.externalWrite(p, text);
			const read = cache.getFileCache, old = read({ path: PATH });
			const claim = vi.spyOn(r.plugin, "claimNotePageId");
			const process = vi.spyOn(vault, "process");
			const next = r.texts.get(PATH)!.replace(NOTE_ID, target);
			if (state === "old record") {
				instances.delete(v);
				await inlineInk.ensureLoaded(PATH);
				instances.add(v);
				expect(inlineInk.pageIdOf(PATH)).toBe(NOTE_ID);
			}
			draw(loopAround(10, 4, 50, 28), 2);
			try {
				expect(v.copySelectedInk()).toBe(1);
				expect(v.penBlock?.pageId).toBe(BLOCK_1);
				if (state === "pen target") v.selection.clear();
				if (state === "deleted" || state === "recreated" || state === "write error") {
					r.texts.delete(PATH);
					inlineInk.handleDelete(PATH);
					r.plugin.pageIds.handleDelete(PATH);
				}
				if (state === "locked") inlineInk.markDuplicateLocked(PATH, other);
				else if (state !== "deleted") r.texts.set(PATH, state === "no ID" ? "---\ntitle: Note\n---\nBody" : next);
				if (state === "gap" || state === "pen target" || state === "recreated") cache.getFileCache = () => null;
				if (state === "stale cache") cache.getFileCache = () => old;
				if (state === "write error") process.mockRejectedValueOnce(new Error("File busy"));
				if (state === "old record") r.plugin.checkPageIdentity(PATH);
				const current = r.plugin.notePageId(PATH), record = inlineInk.pageIdOf(PATH);
				const accepted = v.pasteInkHere();
				const live = inlineInk.strokes(PATH).map(s => s.id);
				const selected = [...v.selection.strokeIds];
				instances.delete(v);
				await vi.advanceTimersByTimeAsync(1600);
				const pending = inlineInk.parkedInk(), first = claim.mock.calls.length;
				cache.getFileCache = read;
				if (state === "deleted") {
					await vi.advanceTimersByTimeAsync(10000);
					r.texts.set(PATH, next);
				}
				if (state === "recreated" || state === "gap" || state === "pen target") r.plugin.checkPageIdentity(PATH);
				await vi.advanceTimersByTimeAsync(31000);
				await r.plugin.store.flush();
				const fresh = new PageStore({ vault: { adapter: r.fake } } as never);
				const block = await fresh.load(BLOCK_1);
				const id = r.plugin.notePageId(PATH);
				const note = id ? await fresh.load(id) : null;
				const oldPage = await fresh.load(NOTE_ID);
				const paths = ops.map(op => op.path);
				console.log("paste", JSON.stringify({ state, current, record, accepted, live, selected, paths, first, pending,
					claims: claim.mock.calls.length, errors: await Promise.all(process.mock.results.map(e => Promise.resolve(e.value).then(() => null, err => err.name))),
					id, block: block?.data.strokes.map(s => s.id), old: oldPage?.data.strokes.map(s => s.id), note: note?.data.strokes.map(s => s.id) }));
				const refused = state === "deleted" || state === "locked";
				expect.soft(accepted).toBe(refused ? 0 : 1);
				expect.soft(paths).toEqual(refused ? [] : [PATH]);
				expect.soft(live).toHaveLength(refused ? 0 : 1);
				expect.soft(block?.data.strokes.map(s => s.id)).toEqual(["A", "B"]);
				expect.soft(r.fake.files.get(file)).toBe(original);
				if (refused) {
					expect.soft(claim).not.toHaveBeenCalled();
					expect.soft(note?.data.strokes ?? []).toEqual([]);
				} else {
					expect.soft(oldPage?.data.strokes ?? []).toEqual([]);
					expect.soft(note?.data.strokes.map(s => s.id)).toEqual(live);
					expect.soft(note?.data.strokes).toHaveLength(1);
				}
			} finally { clearInkClipboard(); }
		});

	describe.each(["keys", "strip"])("%s", route => {
	it.each(["undo", "redo", "renamed undo", "renamed redo", "writable undo", "writable redo", "replaced undo", "replaced redo", "declaimed undo", "declaimed redo"])(
		"keeps block history at the same depth until ownership is known (%s)", async action => {
			const { EditorState } = await import("@codemirror/state");
			const { history, undo, redo, undoDepth, redoDepth } = await import("@codemirror/commands");
			const { inkEffect, inkApplied, inkHistorySupport } = await import("../inline/InkHistory");
			const { r, v, draw, ops } = open();
			const redoFirst = action.endsWith("redo");
			const rename = action.startsWith("renamed");
			const replaced = action.startsWith("replaced") || action.startsWith("declaimed");
			const gap = !rename && !replaced && !action.startsWith("writable");
			let state = EditorState.create({ doc: "body", extensions: [history(), inkHistorySupport()] });
			const dispatch = (tr: import("@codemirror/state").Transaction) => {
				state = tr.state;
				for (const effect of tr.effects) if (effect.is(inkEffect) && !tr.annotation(inkApplied)) v.applyInkOp(effect.value);
			};
			const depths = () => [undoDepth(state), redoDepth(state)];
			const file = { path: PATH };
			v.filePath = () => file.path;
			v.view.state = { doc: DOC, field: () => ({ file }) };
			if (action.startsWith("declaimed")) {
				instances.delete(v);
				await inlineInk.ensureLoaded(PATH);
				instances.add(v);
			}
			dispatch(state.update({ changes: { from: 4, insert: " word" }, userEvent: "input.type" }));
			const earlier = stroke("earlier", [{ x: 0, y: 0 }, { x: 10, y: 10 }]);
			inlineInk.applyAddLive(PATH, [earlier]);
			dispatch(state.update({ effects: inkEffect.of({ type: "add", path: PATH, strokes: [earlier] }), annotations: inkApplied.of(true) }));
			draw([at(60, 12), at(100, 12)]);
			expect(ops).toHaveLength(1);
			dispatch(state.update({ effects: inkEffect.of(ops[0]!), annotations: inkApplied.of(true) }));
			expect(depths()).toEqual([3, 0]);
			if (redoFirst) expect(undo({ state, dispatch })).toBe(true);
			const before = depths(), prior = liveBlockPage(BLOCK_1)?.strokes.map(s => s.id);
			const doc = r.texts.get(PATH)!;
			if (rename) {
				file.path = "Renamed.md";
				r.texts.delete(PATH);
				inlineInk.handleRename(PATH, file.path);
			}
			if (gap || rename) r.texts.set(file.path, "---\ntitle: Note\n---\nBody");
			if (rename) r.plugin.pageIds.handleRename(PATH, file.path);
			if (replaced) {
				if (action.startsWith("replaced")) {
					r.texts.delete(PATH);
					r.plugin.pageIds.handleDelete(PATH);
					inlineInk.handleDelete(PATH);
					r.texts.set(PATH, doc);
					r.plugin.pageIds.register(PATH, NOTE_ID);
				} else {
					r.texts.set(PATH, "---\ntitle: Note\n---\nBody");
					inlineInk.handleDeclaimed(PATH);
					r.texts.set(PATH, doc);
				}
				inlineInk.captureHistoryIdentity(PATH);
			}
			const command = redoFirst ? redo : undo;
			if (gap) {
				let raw = state;
				command({ state, dispatch: tr => { raw = tr.state; } });
				expect([undoDepth(raw), redoDepth(raw)]).not.toEqual(before);
			}
			let tap: ((id: string) => void) | undefined;
			const fallback = vi.fn();
			if (route === "strip") {
				const mobile = await import("../inline/MobileTools");
				vi.spyOn(mobile, "ensureNoteZoomControls").mockReturnValue(null);
				vi.spyOn(mobile, "MobileTools").mockImplementation(class {
					constructor(_node: unknown, host: { exec(id: string): void }) {
						tap = id => host.exec(id);
					}
				} as never);
				v.view.state = { field: () => ({ app: { commands: { executeCommandById: fallback } } }) };
				Object.assign(v, { mobileTools: null, penToolsWanted: () => true, chromeHost: () => ({}), applyToolbarCorner() {} });
				v.ensurePenToolsInner();
				expect(tap).toBeDefined();
			}
			const key = () => {
				const preventDefault = vi.fn();
				v.retirePanSettle = () => {};
				v.selectionDeleteKeys.keydown = () => false;
				v.view.state = state;
				v.view.dispatch = dispatch;
				if (tap) return tap(redoFirst ? "editor:redo" : "editor:undo");
				const event = { key: "z", ctrlKey: true, shiftKey: redoFirst, preventDefault };
				if (!v.handleKeyDown(event)) command({ state, dispatch });
				else expect(preventDefault).toHaveBeenCalledOnce();
			};
			try {
				key();
				const during = depths(), visible = liveBlockPage(BLOCK_1)?.strokes.map(s => s.id);
				if (gap) {
					expect.soft(during).toEqual(before);
					expect.soft(visible).toEqual(prior);
					key();
					expect(depths()).toEqual(before);
					r.texts.set(PATH, doc);
					key();
				}
				if (replaced) {
					expect(visible).toEqual(prior);
					return;
				}
				expect(fallback).not.toHaveBeenCalled();
			expect(state.doc.toString()).toBe("body word");
			expect.soft(depths()).toEqual(redoFirst ? [3, 0] : [2, 1]);
				expect.soft(liveBlockPage(BLOCK_1)?.strokes).toHaveLength(redoFirst ? 3 : 2);
				expect.soft(inlineInk.strokes(file.path).map(s => s.id)).toEqual(["earlier"]);
			} finally {
				if (rename) inlineInk.handleDelete(file.path);
			}
		});
	});

	it.each(["current", "missing ID", "locked at lift", "locked at down", "cache missing", "renamed"])(
		"checks the writable destination again for a pen stroke (%s)", async state => {
			const { r, base, draw, v, ops } = open();
			const file = { path: PATH };
			const cache = r.plugin.app.metadataCache, read = cache.getFileCache;
			const path = ".handwriting/" + BLOCK_1 + ".json";
			r.fake.externalWrite(path, serializePage(base));
			const asked: AskedBlockSaves = new Map();
			const writer = new BlockSvgWriter(blockSvgHost(r.plugin, asked));
			writeBlockPicturesOnSaves(r.plugin.store, writer, asked);
			setBlockSaves(writer.savesFor);
			unload.push(() => writer.dispose());
			r.plugin.app.vault.create = async (p: string, text: string) => r.fake.externalWrite(p, text);
			v.filePath = () => file.path;
			v.view.state = { doc: DOC, field: () => ({ file }) };
			if (state === "locked at down") inlineInk.markDuplicateLocked(PATH, other);
			if (state === "renamed") {
				r.plugin.pageIdWatchReady = false;
				r.plugin.pageIds.register(PATH, NOTE_ID, true);
			}
			try {
				draw([at(80, 16), at(110, 20)], 1, () => {
					if (state === "locked at lift") inlineInk.markDuplicateLocked(PATH, other);
					if (state === "missing ID") r.texts.set(PATH, "---\ntitle: Note\n---\nBody");
					if (state === "cache missing" || state === "renamed") cache.getFileCache = () => null;
					if (state === "renamed") {
						file.path = "New.md";
						r.texts.set(file.path, r.texts.get(PATH)!);
						r.texts.delete(PATH);
						inlineInk.handleRename(PATH, file.path);
						r.plugin.pageIds.handleRename(PATH, file.path);
					}
				});
				instances.delete(v);
				await vi.advanceTimersByTimeAsync(1600);
				cache.getFileCache = read;
				await vi.advanceTimersByTimeAsync(16000);
				const cold = new PageStore({ vault: { adapter: r.fake } } as never);
				const block = (await cold.load(BLOCK_1))!.data.strokes;
				const id = r.plugin.notePageId(file.path);
				const loose = id ? (await cold.load(id))?.data.strokes ?? [] : [];
				const keep = state === "current" || state === "renamed";
				expect.soft(block).toHaveLength(keep ? 3 : 2);
				if (state.startsWith("locked")) {
					expect.soft(ops).toHaveLength(0);
					expect.soft(inlineInk.strokes(PATH)).toHaveLength(0);
					expect.soft(loose).toHaveLength(0);
				} else if (state !== "cache missing") {
					expect.soft(ops.map(op => op.path)).toEqual([keep ? BLOCK_1 : PATH]);
					expect.soft(loose).toHaveLength(keep ? 0 : 1);
				}
			} finally { if (file.path !== PATH) inlineInk.handleDelete(file.path); }
		});

	it.each(["no edit", "accepted", "refused later"])("joins only an accepted edit when a block changes hands (%s)", async state => {
		const { r, host, base, draw, away } = open();
		const file = ".handwriting/" + BLOCK_1 + ".json";
		const store: PageStore = r.plugin.store;
		const asked: AskedBlockSaves = new Map();
		const writer = new BlockSvgWriter(blockSvgHost(r.plugin, asked));
		writeBlockPicturesOnSaves(store, writer, asked);
		const saves = vi.fn(writer.savesFor);
		setBlockSaves(saves);
		unload.push(() => writer.dispose());
		r.fake.externalWrite(file, serializePage(base));
		const pages = new BlockPages(host);
		expect(await pages.load(BLOCK_1, "first")).toBe(true);
		const peer = blockPage([A(), B(), stroke("peer", [{ x: 2, y: 3 }, { x: 50, y: 20 }])]);
		peer.unknownTop = { peer: { future: 17 } };
		peer.unknownByObject.peer = { field: [1, 2] };
		r.fake.externalWrite(file, serializePage(peer));
		const hold = gate();
		r.fake.readGate = hold.promise;
		const read = pages.load(BLOCK_1, "peer");
		await vi.advanceTimersByTimeAsync(1);
		if (state !== "no edit") draw([at(70, 15), at(90, 15)]);
		away();
		if (state === "refused later") {
			expect(changeBlockStrokes(BLOCK_1, list => [...list, stroke("late", [{ x: 10, y: 10 }])], base, ROW, undefined, PATH)).toBeNull();
		}
		r.fake.readGate = null;
		hold.release();
		expect(await read).toBe(true);
		const lifted = store.latestUnlanded(BLOCK_1)?.strokes.slice(peer.strokes.length) ?? [];
		expect(lifted).toHaveLength(state === "no edit" ? 0 : 1);
		await vi.advanceTimersByTimeAsync(16000);
		const landed = await new PageStore({ vault: { adapter: r.fake } } as never).load(BLOCK_1);
		const expected = [...peer.strokes, ...lifted];
		expect.soft(saves.mock.calls.filter(([, joined]) => joined)).toHaveLength(lifted.length);
		expect.soft(landed?.data.unknownTop).toEqual(peer.unknownTop);
		expect.soft(landed?.data.unknownByObject.peer).toEqual(peer.unknownByObject.peer);
		expect.soft(JSON.parse(r.fake.files.get(file)!).strokes).toEqual(JSON.parse(serializePage({ ...peer, strokes: expected })).strokes);
		expect(r.fake.files.has("block-pen.block1.svg")).toBe(false);
	});

	it.each(["visible", "offscreen", "removed", "renamed", "switched"])("keeps only the same block as a paste target (%s)", async state => {
		const { r, draw, v, ops } = open();
		const file = { path: PATH };
		v.filePath = () => file.path;
		v.view.state = { doc: DOC, field: () => ({ file }) };
		draw(loopAround(10, 4, 50, 28), 2);
		try {
			expect(v.copySelectedInk()).toBe(1);
			if (state === "offscreen" || state === "removed") {
				const link = "![[Original.block1.svg]]";
				v.view.state = { doc: Text.of([state === "offscreen" ? link : "Body"]), field: () => ({ file }) };
				v.penBlock.hit.wrap.isConnected = false;
				unlist?.();
				unlist = null;
			}
			if (state === "renamed") {
				file.path = "New.md";
				r.texts.set(file.path, r.texts.get(PATH)!);
				r.texts.delete(PATH);
				inlineInk.handleRename(PATH, file.path);
				r.plugin.pageIds.handleRename(PATH, file.path);
			} else if (state === "switched") {
				r.texts.set(other, "---\nhandwriting-page-id: fresh-note\n---\nBody");
				v.filePath = () => other;
				v.view.state = { doc: DOC, field: () => ({ file: { path: other } }) };
			}
			const copied = v.copySelectedInk();
			const pasted = v.pasteInkHere();
			const gone = state === "removed" || state === "offscreen";
			if (gone) expect.soft(copied).toBe(0);
			expect.soft(pasted).toBe(1);
			expect.soft(ops.map(o => o.path)).toEqual([gone ? PATH : state === "switched" ? other : BLOCK_1]);
		} finally {
			clearInkClipboard();
			instances.delete(v);
			await vi.advanceTimersByTimeAsync(1600);
			inlineInk.handleDelete(other);
			inlineInk.handleDelete("New.md");
		}
	});

	it.each(["paste", "delete", "recolour"])("a second pane's eraser preserves a concurrent %s", action => {
		const one = open();
		one.draw(loopAround(185, 32, 250, 60), 2);
		expect(one.v.selection.strokeIds).toEqual(["B"]);
		const first = unlist;
		const two = clipRig(one.base);
		instances.add(two.v);
		unload.push(() => { instances.delete(two.v); first?.(); });
		try {
			let during: InkStroke[] = [];
			two.draw([at(30, 15), at(35, 15)], 32, () => {
				expect(blockContactDown(BLOCK_1)).toBe(true);
				if (action === "paste") {
					expect(one.v.copySelectedInk()).toBe(1);
					expect(one.v.pasteInkHere()).toBe(1);
				}
				if (action === "delete") expect(one.v.deleteSelectedInk().kind).toBe("deleted");
				if (action === "recolour") expect(one.v.recolourInk(["B"], "pen", "#FF0000")).toBe(true);
				during = structuredClone(liveBlockPage(BLOCK_1)!.strokes);
			});
			const final = liveBlockPage(BLOCK_1)!.strokes;
			expect(final).toEqual(during.filter(s => s.id !== "A"));
			expect(saved.at(-1)?.data.strokes).toEqual(final);
		} finally { clearInkClipboard(); }
	});

	for (const end of ["quit", "unload"]) {
		it.each(["early", "late", "before clone", "writable"])(
			`${end} refuses a pen stroke in a locked note opened %s`, async state => {
				const { v, draw, r, ops } = open();
				const original = emptyPage(NOTE_ID);
				original.surface = "inline";
				original.strokes = [A()];
				const path = ".handwriting/" + NOTE_ID + ".json";
				const bytes = serializePage(original);
				r.fake.externalWrite(path, bytes);
				const host = (inlineInk as unknown as { host: { notify: (message: string) => void } }).host;
				const notice = vi.spyOn(host, "notify");
				const attempts = vi.spyOn(r.plugin, "resolveDuplicate");
				Object.assign(v, { adoptStoredFontRef() {}, applyColumnHold() {}, restoreNoteCamera() {}, lineAnchorInkLoaded() {} });
				instances.delete(v);
				if (state === "early") {
					v.loadInk(PATH);
					await vi.advanceTimersByTimeAsync(100);
					expect(inlineInk.pageIdOf(PATH)).toBe(NOTE_ID);
				}
				if (state !== "writable") {
					r.plugin.pageIds.claimOwnership(NOTE_ID, other);
					if (state === "before clone") {
						vi.spyOn(r.plugin.store, "clone").mockResolvedValue("exists");
						await r.plugin.resolveDuplicate(PATH, NOTE_ID, other);
					} else {
						r.plugin.app.vault.process = async () => { throw new Error("Rewrite refused"); };
						await expect(r.plugin.resolveDuplicate(PATH, NOTE_ID, other)).rejects.toThrow("Rewrite refused");
					}
					expect(inlineInk.isDuplicateLocked(PATH)).toBe(true);
				}
				if (state !== "early") v.loadInk(PATH);
				await vi.advanceTimersByTimeAsync(10100);
				expect(inlineInk.pageIdOf(PATH)).toBe(NOTE_ID);
				const loaded = inlineInk.strokes(PATH).map(s => s.id);
				instances.add(v);
				notice.mockClear();
				const press = () => draw([[40, 40], [60, 50], [80, 60]]);
				press();
				const first = notice.mock.calls.length;
				if (state !== "writable") {
					await vi.advanceTimersByTimeAsync(9999);
					press();
					await vi.advanceTimersByTimeAsync(1);
					press();
				}
				const live = inlineInk.strokes(PATH).map(s => s.id);
				instances.delete(v);
				if (end === "quit") {
					const tasks: (() => Promise<void>)[] = [];
					r.plugin.flushOnQuit({ add: (task: () => Promise<void>) => tasks.push(task) });
					await Promise.all(tasks.map(run => run()));
				} else await r.plugin.finishPersistence();
				const id = r.plugin.notePageId(PATH);
				const fresh = new PageStore({ vault: { adapter: r.fake } } as never);
				const saved = (await fresh.load(id))?.data.strokes.map(s => s.id);
				const files = [...r.fake.files].filter(([name]) => name.endsWith(".json") && !name.includes(".block"));
				if (state === "writable") {
					expect(live).toHaveLength(2);
					expect(saved).toEqual(live);
					expect(ops).toHaveLength(1);
				} else {
					expect.soft(live).toEqual(loaded);
					expect.soft(ops).toHaveLength(0);
					expect.soft(first).toBe(1);
					expect.soft(notice).toHaveBeenCalledTimes(2);
					if (state !== "early") expect.soft(attempts).toHaveBeenCalledTimes(2);
					expect.soft(saved).toEqual(["A"]);
					expect(r.fake.files.get(path)).toBe(bytes);
				}
			});

		it.each(["cache missing", "write failed"])(
			`${end} keeps an interrupted paste tied to the replacement file (%s)`, async reason => {
				const { v, r, draw, ops } = open();
				draw(loopAround(10, 4, 50, 28), 2);
				expect(v.copySelectedInk()).toBe(1);
				r.texts.delete(PATH);
				inlineInk.handleDelete(PATH);
				r.plugin.pageIds.handleDelete(PATH);
				const replacement = "---\nhandwriting-page-id: replacement-id\n---\nBody";
				r.texts.set(PATH, replacement);
				const vault = r.plugin.app.vault;
				const lookup = vault.getFileByPath;
				const current = lookup(PATH);
				const prior = emptyPage("replacement-id");
				prior.surface = "inline";
				prior.strokes = [stroke("already-saved", [{ x: 12, y: 3 }, { x: 39, y: 24 }])];
				const oldBlock = serializePage(blockPage([A(), B()]));
				r.fake.externalWrite(".handwriting/" + BLOCK_1 + ".json", oldBlock);
				if (reason === "cache missing") {
					vault.getFileByPath = (p: string) => p === PATH && r.texts.has(p) ? current : lookup(p);
					vault.getAbstractFileByPath = vault.getFileByPath;
					r.fake.externalWrite(".handwriting/replacement-id.json", serializePage(prior));
				}
				if (reason === "cache missing") r.plugin.app.metadataCache.getFileCache = () => null;
				else r.plugin.app.vault.process = async () => { throw new Error("File busy"); };
				const claim = vi.spyOn(r.plugin, "claimNotePageId");
				const notify = vi.spyOn((inlineInk as unknown as { host: { notify: (s: string) => void } }).host, "notify");
				try {
					expect(v.penBlock).toBeNull();
					expect(v.blockSelectionTag).toBeNull();
					expect(v.selection.isEmpty).toBe(true);
					const accepted = v.pasteInkHere();
					const pasted = structuredClone(inlineInk.strokes(PATH));
					instances.delete(v);
					await vi.advanceTimersByTimeAsync(50);
					const initial = claim.mock.calls.length;
					const parked = inlineInk.parkedInk();
					const before = notify.mock.calls.length;
					const tasks: (() => Promise<void>)[] = [];
					if (end === "quit") r.plugin.flushOnQuit({ add: (task: () => Promise<void>) => tasks.push(task) });
					const finish = end === "quit" ? Promise.all(tasks.map(run => run())) : r.plugin.finishPersistence();
					await vi.advanceTimersByTimeAsync(6000);
					await finish;
					const disk = await new PageStore({ vault: { adapter: r.fake } } as never).load("replacement-id");
					expect(r.texts.get(PATH)).toBe(replacement);
					expect.soft(r.onDisk(NOTE_ID)).toBeNull();
					expect.soft(ops.every(op => op.path === PATH)).toBe(true);
					expect(r.fake.files.get(".handwriting/" + BLOCK_1 + ".json")).toBe(oldBlock);
					if (reason === "cache missing") {
						expect(accepted).toBe(1);
						expect(ops).toHaveLength(1);
						expect(pasted).toHaveLength(1);
						expect(disk?.data.strokes).toEqual([...prior.strokes, ...pasted]);
						expect(r.plugin.pageIds.owner("replacement-id")).toBe(PATH);
						expect(r.plugin.store.scheduled.get("replacement-id")).toBe(1);
					}
					if (accepted && !disk?.data.strokes.length) {
						expect.soft(parked).toBe(true);
						if (end === "quit") expect.soft(tasks.length).toBeGreaterThan(0);
					}
				} finally { clearInkClipboard(); }
			});
	}


	for (const prefix of ["", "\uFEFF"]) for (const concurrent of [false, true]) {
		it.each(["direct", "Slides", "ordinary inline", "Pictures", "Pictures veto"])(
			`preserves the shared claim for %s (BOM ${!!prefix}, concurrent ${concurrent})`, async caller => {
				const { r, v } = open();
				instances.delete(v);
				const { vault, metadataCache } = r.plugin.app;
				inlineInk.handleDelete(PATH);
				r.plugin.pageIds.handleDelete(PATH);
				const bytes = prefix + "---\nhandwriting-page-id: replacement-id\n---\nBody";
				r.texts.set(PATH, bytes);
				const lookup = vault.getFileByPath, file = lookup(PATH);
				vault.getFileByPath = (p: string) => p === PATH ? file : lookup(p);
				vault.getAbstractFileByPath = vault.getFileByPath;
				metadataCache.getFileCache = () => null;
				if (concurrent) inlineInk.applyAddLive(PATH, [A()]);
				const slides = (path: string, proposal: string) => r.plugin.claimNotePageId(path, proposal);
				const current = vi.fn(() => caller !== "Pictures veto");
				const result = caller === "ordinary inline" ? inlineInk.host!.claimId(PATH, "proposal") :
					caller === "Slides" ? slides(PATH, "proposal") :
					caller === "direct" ? r.plugin.claimNotePageId(PATH, "proposal") :
						r.plugin.claimNotePageId(PATH, "proposal", { file, markdown: bytes, current });
				if (caller === "Pictures veto") await expect(result).rejects.toThrow(/canvas changed/);
				else if (prefix) await expect(result).resolves.toMatchObject({
					pageId: "replacement-id", written: false, content: bytes,
				});
				else await expect(result).rejects.toThrow();
				if (caller.startsWith("Pictures")) expect(current).toHaveBeenCalledOnce();
				expect(r.texts.get(PATH)).toBe(bytes);
				expect(r.onDisk("proposal")).toBeNull();
				expect(r.plugin.store.hasAnyQueuedWrite()).toBe(false);
			});
	}

	it.each(["plain", "BOM and mixed endings", "no second cache", "alias", "duplicate", "list", "number", "board", "future",
		"unclear version", "wrong owner", "ambiguous", "missing end", "stale", "file changed", "record changed", "unstable wrappers",
		"locked", "guard veto", "callback skipped", "failed process", "generation", "history", "substitution", "late replacement", "late edit", "non-reuse"])("checks the replacement ID in the processing callback (%s)", async state => {
		const { r, v, draw } = open();
		draw(loopAround(10, 4, 50, 28), 2);
		expect(v.copySelectedInk()).toBe(1);
		const { vault, metadataCache } = r.plugin.app;
		expect(v.blockSelectionTag?.hit.sourcePath).toBe(PATH);
		expect(v.blockSelectionTag?.pageId).toBe(BLOCK_1);
		if (state === "wrong owner") r.plugin.pageIds.register(other, "replacement-id");
		r.texts.delete(PATH);
		inlineInk.handleDelete(PATH);
		r.plugin.pageIds.handleDelete(PATH);
		const key = "handwriting-page-id: ", id = "replacement-id";
		let header = key + id;
		if (state === "alias") header += "\n'handwriting-page-id': other";
		if (state === "duplicate") header += "\n" + key + id;
		if (state === "list") header = key + "[replacement-id]";
		if (state === "number") header = key + "123";
		if (state === "board") header = key + "test.BOARD";
		if (state === "future") header += "\nhandwriting-version: 999";
		if (state === "unclear version") header += "\nhandwriting-version: [1]";
		const bytes = (state === "BOM and mixed endings" ? "\uFEFF---\r\n" : "---\n") + header +
			(state === "missing end" ? "\nBody" : "\n---\nBody\r\n");
		r.texts.set(PATH, bytes);
		const lookup = vault.getFileByPath, first = lookup(PATH);
		let current = first;
		if (state !== "unstable wrappers") {
			vault.getFileByPath = (path: string) => path === PATH ? current : lookup(path);
			vault.getAbstractFileByPath = vault.getFileByPath;
		}
		metadataCache.getFileCache = () => null;
		if (state === "no second cache") metadataCache.getCache = () => null;
		if (state === "stale") metadataCache.getCache = () => ({ frontmatter: { "handwriting-page-id": "other" } });
		if (state === "ambiguous") r.plugin.ambiguousIds.set(id, [PATH, other]);
		const capture = vi.spyOn(r.plugin, "claimNotePageId");
		const process = vault.process;
		vault.process = async (file: unknown, fn: (text: string) => string) => {
			if (state === "file changed") current = lookup(PATH);
			if (state === "locked") inlineInk.markDuplicateLocked(PATH, other);
			if (state === "generation") inlineInk.applyAddLive(PATH, [A()]);
			if (state === "history") inlineInk.byPath.get(PATH)!.historyIdentity = Symbol();
			if (state === "substitution") inlineInk.byPath.get(PATH)!.strokes[0] = A();
			if (state === "record changed") { inlineInk.handleDelete(PATH); inlineInk.applyAddLive(PATH, [A()]); }
			if (state === "callback skipped") return bytes;
			const result = await process(file, fn);
			if (state === "late replacement") current = lookup(PATH);
			if (state === "late edit") inlineInk.applyAddLive(PATH, [A()]);
			if (state === "failed process") throw Error("Write refused");
			return result;
		};
		if (state === "guard veto") {
			inlineInk.applyAddLive(PATH, [A()]);
			await expect(r.plugin.claimNotePageId(PATH, "proposal", { file: first, markdown: bytes, current: () => false })).rejects.toThrow();
		} else {
			expect(v.blockSelectionTag).toBeNull();
			expect(v.penBlock).toBeNull();
			expect(inlineInk.byPath.has(PATH)).toBe(false);
			expect(v.pasteInkHere()).toBe(1);
			instances.delete(v);
			expect(capture).toHaveBeenCalledOnce();
			const claim = capture.mock.results[0]!.value;
			const proof = capture.mock.calls[0]![3];
			expect(proof).toBeDefined();
			if (state === "plain" || state === "BOM and mixed endings" || state === "non-reuse") {
				await expect(claim).resolves.toMatchObject({ pageId: id, written: false, content: bytes });
				if (state === "non-reuse") await expect(r.plugin.claimNotePageId(PATH, "proposal", undefined, proof)).rejects.toThrow();
				expect(r.plugin.pageIds.owner(id)).toBe(PATH);
			} else await expect(claim).rejects.toThrow();
		}
		clearInkClipboard();
		expect(r.texts.get(PATH)).toBe(bytes);
		expect(r.onDisk("proposal")).toBeNull();
		await vi.advanceTimersByTimeAsync(100);
		expect(r.plugin.store.hasAnyQueuedWrite()).toBe(false);
	});

	it("a promise queued before deletion first invokes paste on the replacement", async () => {
		const { r, v, draw, ops } = open();
		draw(loopAround(10, 4, 50, 28), 2);
		expect(v.copySelectedInk()).toBe(1);
		const claim = vi.spyOn(r.plugin, "claimNotePageId");
		const original = r.texts.get(PATH);
		expect(original).toEqual(r.texts.get(other));
		const paste = Promise.resolve().then(() => v.pasteInkHere());
		r.texts.delete(PATH);
		inlineInk.handleDelete(PATH);
		r.plugin.pageIds.handleDelete(PATH);
		expect(v.penBlock).toBeNull();
		expect(v.blockSelectionTag).toBeNull();
		const bytes = "---\nhandwriting-page-id: replacement-id\n---\nBody";
		r.texts.set(PATH, bytes);
		const vault = r.plugin.app.vault, lookup = vault.getFileByPath, file = lookup(PATH);
		vault.getFileByPath = (p: string) => p === PATH ? file : lookup(p);
		vault.getAbstractFileByPath = vault.getFileByPath;
		r.plugin.app.metadataCache.getFileCache = () => null;
		const accepted = await paste;
		const ink = structuredClone(inlineInk.strokes(PATH));
		expect(accepted).toBe(1);
		expect(claim).toHaveBeenCalledOnce();
		const args = claim.mock.calls[0]!;
		expect(args).toHaveLength(4);
		expect(args[0]).toBe(PATH);
		expect(args[2]).toBeUndefined();
		expect(args[3]).toBeDefined();
		const consumed = args[3] as import("../inline/InlineInkStore").ReplacementPaste;
		expect(consumed.take(PATH)).toBeUndefined();
		await expect(claim.mock.results[0]!.value).resolves.toMatchObject({ pageId: "replacement-id", written: false, content: bytes });
		instances.delete(v);
		await vi.advanceTimersByTimeAsync(100);
		await r.plugin.finishPersistence();
		const cold = await new PageStore({ vault: { adapter: r.fake } } as never).load("replacement-id");
		expect(ops).toHaveLength(accepted);
		expect(ink).toHaveLength(accepted);
		expect(cold?.data.strokes).toEqual(ink);
		expect(claim).toHaveBeenCalledOnce();
		expect(r.texts.get(other)).toBe(original);
		expect(r.texts.get(PATH)).toBe(bytes);
		clearInkClipboard();
	});

	it.each(["other pane", "clipboard", "revision", "later turn", "second paste", "ownership", "teardown", "document"])(
		"expires a released paste target on %s", async reason => {
			const { r, v, draw } = open();
			draw(loopAround(10, 4, 50, 28), 2);
			expect(v.copySelectedInk()).toBe(1);
			r.texts.delete(PATH);
			inlineInk.handleDelete(PATH);
			r.plugin.pageIds.handleDelete(PATH);
			expect(v.penBlock).toBeNull();
			expect(v.blockSelectionTag).toBeNull();
			const pane = reason === "other pane" ? clipRig(blockPage([A()])).v : v;
			if (pane !== v) {
				pane.view.state = v.view.state;
				instances.add(pane);
			}
			if (reason === "clipboard") copyInk([B()], other);
			if (reason === "revision") { v.selection.selectExactly(["A"]); v.selection.clear(); }
			if (reason === "document") v.view.state.doc = Text.of(["another"]);
			if (reason === "ownership") r.plugin.pageIds.refreshHolders();
			if (reason === "later turn") await Promise.resolve();
			if (reason === "second paste") expect(v.pasteInkHere()).toBe(0);
			if (reason === "teardown") instances.delete(v);
			const bytes = "---\nhandwriting-page-id: replacement-id\n---\nBody";
			r.texts.set(PATH, bytes);
			const vault = r.plugin.app.vault, lookup = vault.getFileByPath, file = lookup(PATH);
			vault.getFileByPath = (p: string) => p === PATH ? file : lookup(p);
			vault.getAbstractFileByPath = vault.getFileByPath;
			r.plugin.app.metadataCache.getFileCache = () => null;
			const claim = vi.spyOn(r.plugin, "claimNotePageId");
			try {
				expect(pane.pasteInkHere()).toBe(1);
				expect(claim.mock.calls[0]).toHaveLength(2);
				await expect(claim.mock.results[0]!.value).rejects.toThrow();
				expect(r.texts.get(PATH)).toBe(bytes);
				expect(r.onDisk("replacement-id")).toBeNull();
			} finally {
				instances.delete(pane);
				clearInkClipboard();
			}
		});

	it.each(["silent", "notified", "lock before lift"])("retains an accepted pen gesture through a read (%s)", async mode => {
		const { r, v, ops, wet, draw } = open();
		const file = ".handwriting/" + NOTE_ID + ".json";
		const prior = { ...emptyPage(NOTE_ID), strokes: [A()], surface: "inline" as const };
		const transient = mode !== "lock before lift";
		const bytes = transient ? serializePage(prior) : "{broken";
		r.fake.externalWrite(file, bytes);
		const read = r.fake.read.bind(r.fake);
		const notice = vi.spyOn(inlineInk.host!, "notify");
		if (transient) {
			r.fake.read = async (path: string) => {
				if (path === file) throw new Error("EBUSY");
				return read(path);
			};
			instances.delete(v);
			await inlineInk.ensureLoaded(PATH);
			expect(inlineInk.byPath.get(PATH)?.damageSilent).toBe(true);
			if (mode === "notified") {
				await vi.advanceTimersByTimeAsync(65_000);
				await inlineInk.ensureLoaded(PATH);
				expect(inlineInk.byPath.get(PATH)?.transientNoticed).toBe(true);
			}
			instances.add(v);
			draw([[40, 40], [60, 50], [80, 60]]);
		} else {
			v.penDown({ x: 40, y: 40, pressure: 0.5, timestamp: 0 },
				{ pointerType: "pen", pointerId: 7, buttons: 1, button: 0, clientX: 40, clientY: 40 });
			v.penRaw([{ x: 60, y: 50, pressure: 0.5, timestamp: 8 }, { x: 80, y: 60, pressure: 0.5, timestamp: 16 }],
				{ timeStamp: 16, shiftKey: false });
			expect(v.builder).toBeTruthy();
			expect(wet.beginStroke).toHaveBeenCalled();
			instances.delete(v);
			await inlineInk.ensureLoaded(PATH);
			expect(inlineInk.isDamagedLocked(PATH)).toBe(true);
			instances.add(v);
			v.penUp({ type: "pointerup", pointerType: "pen", pointerId: 7, buttons: 0, pressure: 0 });
		}
		instances.delete(v);
		const accepted = structuredClone(inlineInk.strokes(PATH));
		expect(accepted).toHaveLength(1);
		expect(ops).toHaveLength(1);
		expect(r.plugin.store.hasAnyQueuedWrite()).toBe(false);
		expect(r.fake.files.get(file)).toBe(bytes);
		if (!transient) return;
		expect(notice).toHaveBeenCalledOnce();
		r.fake.read = read;
		await inlineInk.ensureLoaded(PATH);
		await vi.advanceTimersByTimeAsync(3_000);
		await r.plugin.finishPersistence();
		const reopened = await new PageStore({ vault: { adapter: r.fake } } as never).load(NOTE_ID);
		expect(reopened!.data.strokes.map(s => s.id)).toEqual(["A", accepted[0]!.id]);
		expect(reopened!.data.strokes[0]).toEqual(A());
	});

	it.each(["legacy", "future", "damaged", "writable"])("only shows a pen stroke that can reopen on a %s note", async mode => {
		const { r, v, draw, ops, wet } = open();
		const page = emptyPage(NOTE_ID);
		if (mode !== "legacy") page.surface = "inline";
		page.strokes = [A()];
		const path = ".handwriting/" + NOTE_ID + ".json";
		const raw = JSON.parse(serializePage(page));
		if (mode === "future") raw.schemaVersion = 999;
		const bytes = mode === "damaged" ? "{broken" : JSON.stringify(raw);
		r.fake.externalWrite(path, bytes);
		instances.delete(v);
		await inlineInk.ensureLoaded(PATH);
		if (mode === "damaged") expect(inlineInk.isDamagedLocked(PATH)).toBe(true);
		if (mode === "legacy" || mode === "future") expect(inlineInk.deleteAllReadiness(PATH)).toMatchObject({ kind: "blocked", lock: mode });
		instances.add(v);
		const before = inlineInk.strokes(PATH).map(s => s.id);
		if (mode === "future") expect(before).toEqual(["A"]);
		draw([[40, 40], [60, 50], [80, 60]]);
		expect(wet.beginStroke).toHaveBeenCalledOnce();
		if (mode !== "writable") expect(r.plugin.store.hasAnyQueuedWrite()).toBe(false);
		const added = inlineInk.strokes(PATH).map(s => s.id).filter(id => !before.includes(id));
		instances.delete(v);
		await r.plugin.finishPersistence();
		const fresh = new PageStore({ vault: { adapter: r.fake } } as never);
		const disk: string[] = [];
		for (const name of [...r.fake.files.keys()].filter(f => f.startsWith(".handwriting/") && f.endsWith(".json"))) {
			disk.push(...((await fresh.load(name.slice(".handwriting/".length, -".json".length)))?.data.strokes.map(s => s.id) ?? []));
		}
		expect.soft(added).toHaveLength(1);
		expect.soft(disk.filter(id => added.includes(id)), "a shown stroke does not reopen once").toEqual(added);
		expect.soft(ops).toHaveLength(1);
		if (mode !== "writable") expect(r.fake.files.get(path)).toBe(bytes);
	});

	it.each(["erase", "move", "resize", "turn"])("ends a block %s and clears the other pane when duplicate repair locks the note", async action => {
		const first = open();
		first.draw(loopAround(185, 32, 250, 60), 2);
		expect(first.v.selection.strokeIds).toEqual(["B"]);
		const stop = unlist;
		const second = clipRig(first.base);
		instances.add(second.v);
		unload.push(() => { instances.delete(second.v); stop?.(); });
		if (action !== "erase") second.draw(loopAround(10, 4, 50, 28), 2);
		const samples = action === "resize" ? [at(47, 27), at(78, 48)] : action === "turn" ? [at(30, -9), at(54, 15)] :
			action === "move" ? [at(30, 15), at(50, 25)] : [at(30, 15), at(35, 15)];
		const { r } = first;
		vi.spyOn(r.plugin.store, "clone").mockResolvedValue("exists");
		const [x, y] = samples[0]!, [mx, my] = samples[1]!;
		second.v.penDown({ x, y, pressure: 0.5, timestamp: 0 }, { pointerType: "pen", pointerId: 7, buttons: action === "erase" ? 32 : 1, button: 0, clientX: x, clientY: y });
		second.v.penRaw([{ x: mx, y: my, pressure: 0.5, timestamp: 8 }], { timeStamp: 8, shiftKey: false });
		expect(blockContactDown(BLOCK_1)).toBe(true);
		await r.plugin.resolveDuplicate(PATH, NOTE_ID, other);
		expect(inlineInk.isDuplicateLocked(PATH)).toBe(true);
		const down = blockContactDown(BLOCK_1), selected = [...first.v.selection.strokeIds], target = first.v.penBlock?.pageId;
		second.v.penRaw([{ x: mx + 2, y: my, pressure: 0.5, timestamp: 16 }], { timeStamp: 16, shiftKey: false });
		second.v.penUp({ type: "pointerup", pointerType: "pen", pointerId: 7, buttons: 0, pressure: 0 });
		expect.soft(down).toBe(false);
		expect.soft(selected).toEqual([]);
		expect.soft(target).toBeUndefined();
		expect.soft(second.ops).toEqual([]);
		expect.soft(saved).toEqual([]);
		expect.soft(liveBlockPage(BLOCK_1)?.strokes ?? first.base.strokes).toEqual([A(), B()]);
	});
});
