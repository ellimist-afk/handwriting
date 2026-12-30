import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Text } from "@codemirror/state";
import { InkOverlayPlugin, inlineInk, setShapeSnap } from "../inline/InkOverlay";
import { StrokeIndex } from "../ink/StrokeIndex";
import { DEFAULT_PEN } from "../ink/PenStyle";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { DamageLedger } from "../ink/DamageLedger";
import { FrontierCache } from "../inline/FrontierCache";
import { InsertSpaceRows } from "../inline/InsertSpace";
import { SelectionModel } from "../objects/SelectionModel";
import type { InkOp } from "../inline/InkHistory";
import { LineAnchors, type LineLayout } from "../inline/LineAnchor";
import { emptyPage, type ImageData, type PageData } from "../model/PageData";
import { blockLayout } from "../blocks/BlockEmbed";
import { listBlock } from "../blocks/BlockHits";
import { bindBlockPermission, liveBlockPage, setBlockSaves } from "../blocks/BlockInkSession";
import * as blockLasso from "../inline/InkOverlayBlockLasso";
import * as hits from "../blocks/BlockHits";
import * as margin from "../inline/PenOnlyTouch";
import * as focus from "../inline/InlineFocus";
import * as tools from "../inline/TipMode";

const PATH = "behind-block.md";
const NOTE_ID = "22222222-3333-4444-5555-666666666666";
const BLOCK_1 = `${NOTE_ID}.block1`;
const DOC = Text.of(Array.from({ length: 20 }, (_, i) => `line ${i + 1} words`));
const SIG = { width: 892, fontPx: 26, charWidth: 14 };

const LEFT = 100;
const ROW = 24;
const FONT_ZOOM = 2;
const LAYOUT = blockLayout({ width: 300, height: 72 }, 600, ROW, FONT_ZOOM)!;
let top = 200;

const BEHIND: ImageData = { id: "behind", x: 60, y: 160, width: 720, height: 260, z: -1 };
const FRONT: ImageData = { ...BEHIND, id: "front", z: 0 };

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

const clearNote = () => {
	inlineInk.applyRemove(PATH, inlineInk.strokes(PATH).map((s) => s.id));
	inlineInk.record(PATH).images = [];
};

beforeEach(() => {
	vi.useFakeTimers();
	setShapeSnap(false);
	saved = [];
	unlist = null;
	top = 200;
	setBlockSaves({ schedule: (pageId, data) => void saved.push({ pageId, data }) });
	bindBlockPermission(() => true);
	clearNote();
});

afterEach(() => {
	unlist?.();
	setBlockSaves(null);
	setShapeSnap(true);
	clearNote();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

function rig(pictures: ImageData[], base: PageData = blockPage(), block = true) {
	inlineInk.record(PATH).images = pictures.map((p) => ({ ...p }));
	const v = Object.create(InkOverlayPlugin.prototype) as any;
	const ops: InkOp[] = [];
	const ctx = { beginPath: vi.fn(), moveTo(){}, lineTo(){}, quadraticCurveTo(){}, bezierCurveTo(){}, closePath(){}, arc(){}, ellipse(){}, rect(){}, clip(){},
		fill: vi.fn(), stroke: vi.fn(), fillRect: vi.fn(), clearRect(){}, setTransform(){}, save(){}, restore(){} };
	const wet = { clear(){}, clearStroke(){}, countPainted: () => 0, appendPoint: vi.fn(), beginStroke: vi.fn(), contactHalfWidth: () => 1, head: () => null };
	const noop = () => {};
	const tail = new Proxy({}, { get: () => noop });
	const anchors = new LineAnchors(() => layoutOf(Array.from({ length: 20 }, () => 40)));
	anchors.setSignature(SIG);
	anchors.drawn(1, 20);
	anchors.drawn(1, 20, true, true);
	const view = { hasFocus: true, dom: { ownerDocument: { defaultView: { setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms), clearTimeout: (id: number) => clearTimeout(id) } } } };
	Object.defineProperty(v, "winRef", { value: { requestAnimationFrame: (cb: () => void) => { cb(); return null; }, cancelAnimationFrame: () => {} } });
	Object.assign(v, { mode: "ink", strokePenGesture: true, strokeRawMax: 0, mouseStroke: false, strokeGain: 1,
		builder: null, frameTicking: false, scrollsDuringStroke: 0, scale: 1, cssScale: 1, cssWidth: 800, cssHeight: 900,
		container: { getBoundingClientRect: () => ({ left: 0, top: 0 }) }, wet, penStyle: { ...DEFAULT_PEN }, highlighterStyle: { ...DEFAULT_PEN }, activeStyle: { ...DEFAULT_PEN }, rawLastMoveT: 0, rawLastMoveX: 0, rawLastMoveY: 0,
		strokeIndex: new StrokeIndex(), indexDirty: true, repaintQueued: false, activeWet: wet, highlightWet: wet,
		highlightWetCanvas: { setCssStyles(){} }, tail, committedCtx: ctx, highlightCtx: ctx, committedBacking: 1,
		damage: new DamageLedger(), frontierCache: new FrontierCache(), eraserEl: null, frame: { end(){}, cancel(){}, begin(){} },
		viewportPan: { x: 0, y: 0 }, previewInkOffset: 0,
		boundReadout: { floorX: 0, floorY: 0, bx: 0, width: 0, rawX: 0, cx: 0, rawY: 0, cy: 0, dragFrame: false, neverZoomed: false, steady: false, next: 0, fromScale: 0, fromScaleValid: false, restCeilX: 0, startX: 0, startY: 0, lastX: 0, lastY: 0, bounded: false, settling: false },
		selection: new SelectionModel(), selectionDeleteKeys: { reset(){} },
		spacePreview: null, spacePlan: null, spaceRowsCache: new InsertSpaceRows(), dragIds: [], dragFrom: null, dragTotal: null,
		lassoActive: false, lassoPts: [], dressTail: noop, showLassoCursor: noop, hideLassoCursor: noop, sayIfPageEmpty: noop, refreshStrip: noop,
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
		getBoundingClientRect: () => ({ left: LEFT, top, right: LEFT + LAYOUT.cssWidth, bottom: top + LAYOUT.cssHeight }),
	} as unknown as HTMLElement;
	if (block) {
		unlist = listBlock(view as never, {
			sourcePath: PATH,
			picturePath: "Original.block1.svg",
			wrap,
			pageId: BLOCK_1,
			layout: () => LAYOUT,
			pen: { page: () => liveBlockPage(BLOCK_1) ?? base, fontZoom: () => FONT_ZOOM, dpr: () => 1, wet: () => null },
		});
	}
	const draw = (points: Array<[number, number]>, buttons = 1): void => {
		const [x0, y0] = points[0]!;
		v.penDown({ x: x0, y: y0, pressure: 0.5, timestamp: 0 }, { pointerType: "pen", pointerId: 7, buttons, button: 0, clientX: x0, clientY: y0 });
		points.slice(1).forEach(([x, y], i) => {
			const t = (i + 1) * 8;
			v.penRaw([{ x, y, pressure: 0.5, timestamp: t }], { timeStamp: t, shiftKey: false });
		});
		v.penUp({ type: "pointerup", pointerType: "pen", pointerId: 7, buttons: 0, pressure: 0 });
	};
	return { v, ops, draw };
}

const at = (x: number, y: number): [number, number] => [LEFT + x * LAYOUT.cam.zoom, top + y * LAYOUT.cam.zoom];
const loopAround = (x0: number, y0: number, x1: number, y1: number): Array<[number, number]> => [at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1), at(x0, y0 + 1)];
const ids = () => liveBlockPage(BLOCK_1)?.strokes.map((s) => s.id);
const A = () => stroke("A", [{ x: 20, y: 10 }, { x: 40, y: 20 }]);
const B = () => stroke("B", [{ x: 200, y: 40 }, { x: 240, y: 50 }]);

describe("a handwriting block over a picture behind the text takes the pen", () => {
	it("pen ink on the block lands on the block's page, in the block's units, and the note gets none", () => {
		const { ops, draw } = rig([BEHIND]);
		draw([at(5, 10), at(15, 20), at(25, 30)]);
		expect(ops.map((op) => [op.type, op.path, op.pageId]), "the stroke is not one step naming the block page").toEqual([["add", BLOCK_1, BLOCK_1]]);
		const added = (ops[0] as Extract<InkOp, { type: "add" }>).strokes;
		expect(added).toHaveLength(1);
		expect([added[0]!.points[0]!.x, added[0]!.points[0]!.y], "the first point is not in block units").toEqual([expect.closeTo(5, 3), expect.closeTo(10, 3)]);
		expect(ids(), "the stroke is not in the block's live page").toEqual([added[0]!.id]);
		expect(saved.map((s) => s.pageId), "the block page was not saved").toEqual([BLOCK_1]);
		expect(inlineInk.strokes(PATH), "the stroke went on the note").toEqual([]);
		expect(inlineInk.images(PATH).map((i) => [i.id, i.z]), "the picture changed").toEqual([["behind", -1]]);
	});

	it("the ink moves with the block: once the block moves down, the eraser finds it at its new place and not at the old one", () => {
		const { ops, draw } = rig([BEHIND]);
		draw([at(20, 20), at(40, 30), at(60, 40)]);
		expect(ids(), "premise: the stroke is in the block").toHaveLength(1);
		const old = at(40, 30);
		top += 5 * ROW;
		draw([old, [old[0] + 1, old[1]]], 32);
		expect(ids(), "the eraser at the stroke's old place on screen took it: it stayed there").toHaveLength(1);
		draw([at(40, 30), at(41, 30)], 32);
		expect(ids(), "the eraser at the stroke's place in the moved block missed it").toEqual([]);
		expect(ops.map((op) => [op.type, op.path]), "the steps are not the block's").toEqual([["add", BLOCK_1], ["replace", BLOCK_1]]);
		expect(inlineInk.strokes(PATH), "the note took ink").toEqual([]);
	});

	it("the eraser on the block erases the block's ink there", () => {
		const line = stroke("line", [{ x: 20, y: 20 }, { x: 50, y: 40 }]);
		const { ops, draw } = rig([BEHIND], blockPage([line]));
		draw([at(35, 30), at(36, 30)], 32);
		expect(ops.map((op) => [op.type, op.path]), "the erase is not one step naming the block").toEqual([["replace", BLOCK_1]]);
		expect(ids(), "the block's line is still there").toEqual([]);
		expect(inlineInk.strokes(PATH)).toEqual([]);
	});

	it("the side button on the block lassos the block's ink", () => {
		const { v, ops, draw } = rig([BEHIND], blockPage([A(), B()]));
		draw(loopAround(10, 4, 50, 28), 2);
		expect(v.blockSelectionTag?.hit?.pageId ?? null, "the loop did not choose in the block").toBe(BLOCK_1);
		expect(v.selection.strokeIds, "the loop in the block did not take the block's stroke").toEqual(["A"]);
		expect(v.selection.imageIds ?? [], "the loop took the picture").toEqual([]);
		expect(ops, "a loop recorded a step").toEqual([]);
		expect(inlineInk.strokes(PATH)).toEqual([]);
	});
});

describe("the pen over a picture behind the text with no block there, and over a picture in front of a block", () => {
	it("control: with no block there, pen ink over a picture behind the text lands on the note", () => {
		const { ops, draw } = rig([BEHIND], blockPage(), false);
		draw([at(5, 10), at(15, 20), at(25, 30)]);
		expect(ops.map((op) => [op.type, op.path]), "the stroke is not a note step").toEqual([["add", PATH]]);
		expect(inlineInk.strokes(PATH)).toHaveLength(1);
		expect(liveBlockPage(BLOCK_1), "a note stroke made a block page").toBeUndefined();
	});

	it("control: a picture in front of a block covers it, so pen ink there lands on the note, as before", () => {
		const { ops, draw } = rig([FRONT]);
		draw([at(5, 10), at(15, 20), at(25, 30)]);
		expect(ops.map((op) => [op.type, op.path]), "the stroke is not a note step").toEqual([["add", PATH]]);
		expect(inlineInk.strokes(PATH)).toHaveLength(1);
		expect(saved, "the block was saved").toEqual([]);
	});

	it("control: a picture in front of a block covers it, so the eraser there leaves the block's ink, as before", () => {
		const line = stroke("line", [{ x: 20, y: 20 }, { x: 50, y: 40 }]);
		const { ops, draw } = rig([FRONT], blockPage([line]));
		draw([at(35, 30), at(36, 30)], 32);
		expect(ops.filter((op) => op.path === BLOCK_1), "the eraser worked the block").toEqual([]);
		expect(saved, "the block was saved").toEqual([]);
	});

	it("control: a picture in front of a block covers it, so the side button there lassos the note, as before", () => {
		const { v, draw } = rig([FRONT], blockPage([A(), B()]));
		draw(loopAround(10, 4, 50, 28), 2);
		expect(v.blockSelectionTag ?? null, "the loop chose in the block").toBeNull();
		expect(v.selection.strokeIds ?? [], "the loop took the block's stroke").toEqual([]);
	});
});

describe("with Infinite canvas off, a pen tip in the margin on a widened block", () => {
	for (const [name, picture, owner] of [
		["over a picture behind the text inks the block", BEHIND, "block"],
		["over a picture in front scrolls the note, as before", FRONT, "page"],
	] as const) {
		it(name, () => {
			inlineInk.record(PATH).images = [{ ...picture }];
			const page = () => { throw Error("page"); }, take = () => { throw Error("block"); };
			vi.spyOn(focus, "focusClaimedPenEditor").mockImplementation(vi.fn());
			vi.spyOn(margin, "penOnlyMarginPan").mockReturnValue(true);
			vi.spyOn(tools, "penContactIntent").mockReturnValue("ink");
			const hit = vi.spyOn(hits, "blockAt").mockImplementation(take);
			const lasso = vi.spyOn(blockLasso, "blockLassoDown").mockImplementation(() => false);
			vi.spyOn(blockLasso, "penOnNote").mockImplementation(page);
			const o: InkOverlayPlugin = Object.assign(Object.create(InkOverlayPlugin.prototype), {
				selection: new SelectionModel(), filePath: () => PATH, viewportGeneration: 0, view: {}, canvasMode: false,
				camera: { screenToWorld: (a: number, b: number) => ({ x: a, y: b }) }, frame: { begin: vi.fn(), end: vi.fn() },
				clearSnapPreview: vi.fn(), syncCamera: vi.fn(), recordPenDownState: vi.fn(), concealPenCursor: vi.fn(),
				selectionContactAt: page, router: { refreshRect: vi.fn() },
			});
			const press = () => o.penDown({ x: 120, y: 240 } as Parameters<typeof o.penDown>[0],
				{ pointerType: "pen", clientX: 120, clientY: 240 } as PointerEvent);
			expect(press).toThrow(owner);
			expect(hit, owner === "block" ? "the block under the tip was not asked" : "the block was asked under a picture in front").toHaveBeenCalledTimes(owner === "block" ? 1 : 0);
			if (owner === "page") expect(lasso).not.toHaveBeenCalled();
		});
	}
});
