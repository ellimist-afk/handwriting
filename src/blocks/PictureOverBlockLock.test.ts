import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Text } from "@codemirror/state";
import { InkOverlayPlugin, inlineInk, setShapeSnap } from "../inline/InkOverlay";
import { StrokeIndex } from "../ink/StrokeIndex";
import { DEFAULT_PEN } from "../ink/PenStyle";
import { DamageLedger } from "../ink/DamageLedger";
import { FrontierCache } from "../inline/FrontierCache";
import { InsertSpaceRows } from "../inline/InsertSpace";
import { SelectionModel } from "../objects/SelectionModel";
import type { InkOp } from "../inline/InkHistory";
import { LineAnchors, type LineLayout } from "../inline/LineAnchor";
import { emptyPage, type ImageData, type PageData } from "../model/PageData";
import { blockLayout } from "./BlockEmbed";
import { BlockLockPress, listBlock } from "./BlockHits";
import { bindBlockPermission, liveBlockPage, setBlockSaves } from "./BlockInkSession";

const PATH = "picture-over-block-lock.md";
const NOTE_ID = "33333333-4444-5555-6666-777777777777";
const BLOCK_1 = `${NOTE_ID}.block1`;
const DOC = Text.of(Array.from({ length: 20 }, (_, i) => `line ${i + 1} words`));
const SIG = { width: 892, fontPx: 26, charWidth: 14 };
const LEFT = 100;
const TOP = 200;
const ROW = 24;
const FONT_ZOOM = 2;
const LAYOUT = blockLayout({ width: 300, height: 72 }, 600, ROW, FONT_ZOOM)!;
const LOCK = { left: LEFT + LAYOUT.cssWidth - 40, top: TOP, right: LEFT + LAYOUT.cssWidth, bottom: TOP + 40 };
const BIN = { left: LOCK.left - 36, top: TOP, right: LOCK.right - 36, bottom: TOP + 40 };
const FRONT: ImageData = { id: "front", x: 60, y: 160, width: 720, height: 260, z: 0 };
const BEHIND: ImageData = { ...FRONT, id: "behind", z: -1 };
const LEFT_ONLY: ImageData = { id: "left", x: 60, y: 160, width: 300, height: 260, z: 0 };

function blockPage(): PageData {
	const page = emptyPage(BLOCK_1);
	page.surface = "block";
	page.blockBox = { width: 300, height: 72 };
	page.strokes = [];
	return page;
}

function layoutOf(heights: number[]): LineLayout {
	const tops = [0];
	for (const h of heights) tops.push(tops.at(-1)! + h);
	return { lines: DOC.lines, lineText: (n) => DOC.line(n).text, lineTop: (n) => tops[n - 1]!, pxPerWorld: 1 };
}

let saved: Array<{ pageId: string; data: PageData }>;
let unlists: Array<() => void>;

const clearNote = () => {
	inlineInk.applyRemove(PATH, inlineInk.strokes(PATH).map((s) => s.id));
	inlineInk.record(PATH).images = [];
};

beforeEach(() => {
	vi.useFakeTimers();
	setShapeSnap(false);
	saved = [];
	unlists = [];
	setBlockSaves({ schedule: (pageId, data) => void saved.push({ pageId, data }) });
	bindBlockPermission(() => true);
	clearNote();
});

afterEach(() => {
	for (const off of unlists) off();
	setBlockSaves(null);
	setShapeSnap(true);
	clearNote();
	vi.restoreAllMocks();
	vi.useRealTimers();
});

type Input = "pen" | "mouse" | "touch";

function rig(pictures: ImageData[]) {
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
		container: {}, wet, penStyle: { ...DEFAULT_PEN }, highlighterStyle: { ...DEFAULT_PEN }, activeStyle: { ...DEFAULT_PEN }, rawLastMoveT: 0, rawLastMoveX: 0, rawLastMoveY: 0,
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
		getBoundingClientRect: () => ({ left: LEFT, top: TOP, right: LEFT + LAYOUT.cssWidth, bottom: TOP + LAYOUT.cssHeight }),
	} as unknown as HTMLElement;
	const base = blockPage();
	const lockPress = vi.fn();
	const binPress = vi.fn();
	unlists.push(listBlock(view as never, {
		sourcePath: PATH, picturePath: "Picture.block1.svg", wrap, pageId: BLOCK_1, layout: () => LAYOUT,
		lock: { rect: () => LOCK, press: lockPress },
		pen: { page: () => liveBlockPage(BLOCK_1) ?? base, fontZoom: () => FONT_ZOOM, dpr: () => 1, wet: () => null },
	}));
	unlists.push(listBlock(view as never, {
		sourcePath: PATH, picturePath: "Picture.block1.svg", wrap, pageId: BLOCK_1, layout: () => LAYOUT,
		lock: { rect: () => BIN, press: binPress },
	}));
	const draw = (points: Array<[number, number]>, buttons = 1, input: Input = "pen"): void => {
		const [x0, y0] = points[0]!;
		v.penDown({ x: x0, y: y0, pressure: 0.5, timestamp: 0 }, { pointerType: input, pointerId: 7, buttons, button: 0, clientX: x0, clientY: y0 });
		points.slice(1).forEach(([x, y], i) => {
			const t = (i + 1) * 8;
			v.penRaw([{ x, y, pressure: 0.5, timestamp: t }], { timeStamp: t, shiftKey: false });
		});
		v.penUp({ type: "pointerup", pointerType: input, pointerId: 7, buttons: 0, pressure: 0 });
	};
	return { v, ops, draw, lockPress, binPress };
}

const mid = (r: { left: number; top: number; right: number; bottom: number }): [number, number] => [(r.left + r.right) / 2, (r.top + r.bottom) / 2];
const stroke = (from: [number, number]): Array<[number, number]> => [from, [from[0] - 30, from[1] + 15], [from[0] - 60, from[1] + 30]];
const steps = (ops: InkOp[]) => ops.map((op) => [op.type, op.path]);

describe("a contact on a picture in front of a block's top right corner works the picture, not the hidden button", () => {
	it("the pen tip over the hidden size lock inks on the note like the rest of the picture and presses nothing", () => {
		const { ops, draw, lockPress, binPress } = rig([FRONT]);
		draw(stroke(mid(LOCK)));
		expect(lockPress, "the tip on the picture pressed the hidden size lock").not.toHaveBeenCalled();
		expect(binPress, "the tip on the picture pressed the hidden bin").not.toHaveBeenCalled();
		expect(steps(ops), "the tip on the picture inked nothing").toEqual([["add", PATH]]);
		expect(inlineInk.strokes(PATH)).toHaveLength(1);
		expect(saved, "the block was saved").toEqual([]);
	});

	it("the pen tip over the hidden bin inks on the note and opens no Remove box", () => {
		const { ops, draw, lockPress, binPress } = rig([FRONT]);
		draw(stroke(mid(BIN)));
		expect(binPress, "the tip on the picture pressed the hidden bin (its Remove box opens)").not.toHaveBeenCalled();
		expect(lockPress).not.toHaveBeenCalled();
		expect(steps(ops), "the tip on the picture inked nothing").toEqual([["add", PATH]]);
	});

	it("the eraser over the hidden size lock erases the note's ink there and presses nothing", () => {
		const { v, ops, draw, lockPress, binPress } = rig([FRONT]);
		const corner = mid(LOCK);
		draw([[LOCK.left - 80, TOP + 60], corner, [corner[0] + 5, corner[1] - 5]]);
		expect(inlineInk.strokes(PATH), "premise: the line is on the note").toHaveLength(1);
		draw([corner, [corner[0] + 1, corner[1]]], 32);
		expect(lockPress, "the eraser on the picture pressed the hidden size lock").not.toHaveBeenCalled();
		expect(binPress).not.toHaveBeenCalled();
		expect(v.blockContact instanceof BlockLockPress, "the eraser held a button press").toBe(false);
		expect(inlineInk.strokes(PATH), "the eraser on the picture left the note's line").toEqual([]);
		expect(ops.slice(1).every((op) => op.path === PATH), "the erase is not the note's").toBe(true);
	});

	it("the side button over the hidden size lock lassos on the note and presses nothing", () => {
		const { v, draw, lockPress, binPress } = rig([FRONT]);
		draw([[LOCK.left - 20, TOP + 50], [LOCK.left - 15, TOP + 52], [LOCK.left - 10, TOP + 55]]);
		const id = inlineInk.strokes(PATH)[0]!.id;
		const start = mid(LOCK);
		draw([start, [start[0], TOP + 80], [LOCK.left - 40, TOP + 80], [LOCK.left - 40, start[1]], [start[0] - 1, start[1] + 1]], 2);
		expect(lockPress, "the side button on the picture pressed the hidden size lock").not.toHaveBeenCalled();
		expect(binPress).not.toHaveBeenCalled();
		expect(v.selection.strokeIds, "the loop on the picture did not take the note's line").toEqual([id]);
	});

	it("mouse ink over the hidden bin inks on the note and opens no Remove box", () => {
		const { ops, draw, lockPress, binPress } = rig([FRONT]);
		draw(stroke(mid(BIN)), 1, "mouse");
		expect(binPress, "mouse ink on the picture pressed the hidden bin").not.toHaveBeenCalled();
		expect(lockPress).not.toHaveBeenCalled();
		expect(steps(ops), "mouse ink on the picture inked nothing").toEqual([["add", PATH]]);
	});

	it("an inking finger over the hidden size lock inks on the note and presses nothing", () => {
		const { ops, draw, lockPress, binPress } = rig([FRONT]);
		draw(stroke(mid(LOCK)), 1, "touch");
		expect(lockPress, "the finger on the picture pressed the hidden size lock").not.toHaveBeenCalled();
		expect(binPress).not.toHaveBeenCalled();
		expect(steps(ops), "the finger on the picture inked nothing").toEqual([["add", PATH]]);
	});
});

describe("controls: a button that shows is pressed as before, and the picture elsewhere inks", () => {
	it("the same picture away from the corner: the tip inks on the note, nothing is pressed", () => {
		const { ops, draw, lockPress, binPress } = rig([FRONT]);
		draw(stroke([LEFT + 200, TOP + 60]));
		expect(lockPress).not.toHaveBeenCalled();
		expect(binPress).not.toHaveBeenCalled();
		expect(steps(ops)).toEqual([["add", PATH]]);
		expect(saved, "the block was saved").toEqual([]);
	});

	it("no picture: a tap of the tip on the lock presses it and inks nothing", () => {
		const { ops, draw, lockPress } = rig([]);
		draw([mid(LOCK)]);
		expect(lockPress).toHaveBeenCalledTimes(1);
		expect(ops).toEqual([]);
	});

	it("no picture: a tap of the tip on the bin presses the bin alone", () => {
		const { ops, draw, lockPress, binPress } = rig([]);
		draw([mid(BIN), [mid(BIN)[0] + 1, mid(BIN)[1]]]);
		expect(binPress).toHaveBeenCalledTimes(1);
		expect(lockPress).not.toHaveBeenCalled();
		expect(ops).toEqual([]);
	});

	it("a picture behind the text over the corner: the lock shows over it, and a tap of the tip presses it", () => {
		const { ops, draw, lockPress } = rig([BEHIND]);
		draw([mid(LOCK)]);
		expect(lockPress, "the lock over a picture behind the text was not pressed").toHaveBeenCalledTimes(1);
		expect(ops).toEqual([]);
	});

	it("a picture in front over the block's left part only: the lock beside it shows, and a tap of the tip presses it", () => {
		const { ops, draw, lockPress, binPress } = rig([LEFT_ONLY]);
		draw([mid(LOCK)]);
		expect(lockPress, "the lock beside the picture was not pressed").toHaveBeenCalledTimes(1);
		expect(binPress).not.toHaveBeenCalled();
		expect(ops).toEqual([]);
	});
});
