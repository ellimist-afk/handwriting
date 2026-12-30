import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Text } from "@codemirror/state";
import { InkOverlayPlugin, inlineInk, setShapeSnap } from "../inline/InkOverlay";
import { StrokeIndex } from "../ink/StrokeIndex";
import { DEFAULT_PEN } from "../ink/PenStyle";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import type { InkOp } from "../inline/InkHistory";
import { LineAnchors, type LineLayout } from "../inline/LineAnchor";
import { DamageLedger } from "../ink/DamageLedger";
import { FrontierCache } from "../inline/FrontierCache";
import { InsertSpaceRows } from "../inline/InsertSpace";
import { SelectionModel } from "../objects/SelectionModel";
import { emptyPage, type PageData } from "../model/PageData";
import { blockLayout } from "./BlockEmbed";
import { setTipMode } from "../inline/TipMode";
import { takeBlockPress } from "./BlockEmbedExtension";
import { listBlock, type BlockHit } from "./BlockHits";
import { liveBlockPage, bindBlockPermission, setBlockSaves } from "./BlockInkSession";

const PATH = "block-lock-pen.md";
const NOTE_ID = "11111111-2222-3333-4444-555555555556";
const BLOCK_1 = `${NOTE_ID}.block1`;
const DOC = Text.of(Array.from({ length: 20 }, (_, i) => `line ${i + 1} words`));
const SIG = { width: 892, fontPx: 26, charWidth: 14 };

const LEFT = 100;
const TOP = 200;
const ROW = 24;
const FONT_ZOOM = 2;
const LAYOUT = blockLayout({ width: 300, height: 72 }, 600, ROW, FONT_ZOOM)!;
const LOCK = { left: LEFT + LAYOUT.cssWidth - 40, top: TOP, right: LEFT + LAYOUT.cssWidth, bottom: TOP + 40 };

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
	vi.useRealTimers();
});

function rig(base: PageData = blockPage(), withLock = true) {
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
	const press = vi.fn();
	const hit = {
		wrap,
		pageId: BLOCK_1,
		layout: () => LAYOUT,
		...(withLock ? { lock: { rect: () => LOCK, press } } : {}),
		pen: { page: () => liveBlockPage(BLOCK_1) ?? base, fontZoom: () => FONT_ZOOM, dpr: () => 1, wet: () => null },
	} as BlockHit;
	unlist = listBlock(view as never, hit);
	const draw = (points: Array<[number, number]>, buttons = 1, pointerType = "pen", ms?: number, end = "pointerup"): void => {
		const [x0, y0] = points[0]!;
		v.penDown({ x: x0, y: y0, pressure: 0.5, timestamp: 0 }, { pointerType, pointerId: 7, buttons, button: 0, clientX: x0, clientY: y0 });
		points.slice(1).forEach(([x, y], i) => {
			const t = (i + 1) * 8;
			v.penRaw([{ x, y, pressure: 0.5, timestamp: t }], { timeStamp: t, shiftKey: false });
		});
		v.penUp({ type: end, pointerType, pointerId: 7, buttons: 0, pressure: 0, timeStamp: ms ?? points.length * 8 });
	};
	return { v, ops, wet, draw, press };
}

function lassoRig(base: PageData = blockPage()) {
	const r = rig(base);
	const loops: Array<Array<{ x: number; y: number }>> = [];
	const noop = () => {};
	const tail = new Proxy({}, { get: (_t, name) => (name === "drawLasso" ? (_cam: unknown, pts: Array<{ x: number; y: number }>) => void loops.push(pts.map((p) => ({ ...p }))) : noop) });
	Object.defineProperty(r.v, "winRef", { value: { requestAnimationFrame: (cb: () => void) => { cb(); return null; }, cancelAnimationFrame: () => {} } });
	Object.assign(r.v, {
		selection: new SelectionModel(), tail, committedBacking: 1, damage: new DamageLedger(), frontierCache: new FrontierCache(),
		spacePreview: null, spacePlan: null, spaceRowsCache: new InsertSpaceRows(), dragIds: [], dragFrom: null, dragTotal: null,
		lassoActive: false, lassoPts: [], dressTail: noop, showLassoCursor: noop, hideLassoCursor: noop, sayIfPageEmpty: noop, refreshStrip: noop,
	});
	return { ...r, loops };
}

const at = (x: number, y: number): [number, number] => [LEFT + x * LAYOUT.cam.zoom, TOP + y * LAYOUT.cam.zoom];
const onLock: [number, number] = [(LOCK.left + LOCK.right) / 2, (LOCK.top + LOCK.bottom) / 2];

const ends = (ops: InkOp[]): Array<[number, number]> => {
	const pts = (ops[0] as Extract<InkOp, { type: "add" }>).strokes[0]!.points;
	return [pts[0]!, pts.at(-1)!].map((p) => [Math.round(LEFT + p.x * LAYOUT.cam.zoom), Math.round(TOP + p.y * LAYOUT.cam.zoom)]);
};

describe("a pen that taps a block's size lock button presses it; one that moves on or stays inks", () => {
	it("P1: a tap with the tip presses the button once and writes no dot, in the block or on the note", () => {
		const { v, ops, wet, draw, press } = rig();
		draw([onLock]);
		expect(press, "the button was not pressed once").toHaveBeenCalledTimes(1);
		expect(ops, "a step was recorded for the tap").toEqual([]);
		expect(saved, "the block was saved for the tap").toEqual([]);
		expect(liveBlockPage(BLOCK_1), "the tap made a live block page").toBeUndefined();
		expect(inlineInk.strokes(PATH), "the tap went to the note").toEqual([]);
		expect(wet.beginStroke, "the note's wet layer began a stroke").not.toHaveBeenCalled();
		expect(v.blockContact ?? null, "the press outlived its lift").toBeNull();
	});

	it("P1b: a tap whose hand moves 8 px in half a second is still a press; 9 px, or a longer stay, is ink from the first point", () => {
		const rows: Array<[string, Array<[number, number]>, number, number]> = [
			["8 px and 500 ms", [onLock, [onLock[0] - 8, onLock[1]]], 500, 1],
			["9 px", [onLock, [onLock[0] - 9, onLock[1]]], 40, 0],
			["501 ms, not moved", [onLock], 501, 0],
		];
		for (const [name, points, ms, presses] of rows) {
			const { ops, draw, press } = rig();
			draw(points, 1, "pen", ms);
			expect(press, name).toHaveBeenCalledTimes(presses);
			expect(ops.length, `${name}: strokes`).toBe(1 - presses);
			if (!presses) expect(ends(ops)[0], `${name}: the first point`).toEqual(onLock.map(Math.round));
			unlist?.();
		}
	});

	it("P1c: a pen taken away before its lift presses nothing", () => {
		const { ops, draw, press } = rig();
		draw([onLock], 1, "pen", 20, "pointercancel");
		expect(press).not.toHaveBeenCalled();
		expect(ops).toEqual([]);
	});

	it("P2: a stroke that starts on the button and runs into the block is ink from its first point to its last", () => {
		const { ops, draw, press } = rig();
		draw([onLock, [onLock[0] - 4, onLock[1] + 2], [onLock[0] - 60, onLock[1] + 20], at(20, 30)]);
		expect(press).not.toHaveBeenCalled();
		expect(ops.map((op) => [op.type, op.path])).toEqual([["add", BLOCK_1]]);
		expect(ends(ops)).toEqual([onLock, at(20, 30)].map((p) => p.map(Math.round)));
		expect(inlineInk.strokes(PATH)).toEqual([]);
	});

	it.each([["the eraser end", 32, false], ["the eraser tool", 1, true]] as const)("P3: %s on the button erases what is under it and presses nothing", (_, buttons, tool) => {
		const under = stroke("under", [{ x: 290, y: 4 }, { x: 296, y: 10 }]);
		const { ops, draw, press } = rig(blockPage([under]));
		setTipMode(tool ? "eraser" : "nib");
		draw([onLock, [onLock[0] + 2, onLock[1] + 2]], buttons);
		setTipMode("nib");
		expect(press).not.toHaveBeenCalled();
		expect(ops.map((op) => op.path), "the step of the erase").toEqual([BLOCK_1]);
		expect(liveBlockPage(BLOCK_1)!.strokes, "the ink under the button is still there").toEqual([]);
	});

	it("P4: the side button on the button that moves on draws its loop from there; a tap of it presses", () => {
		const { draw, press, loops, ops } = lassoRig();
		draw([onLock, [onLock[0] - 40, onLock[1] + 30], [onLock[0] - 80, onLock[1]]], 2);
		expect(press, "the loop pressed the button").not.toHaveBeenCalled();
		expect(loops.at(-1)!.length, "the loop's points").toBe(3);
		expect(ops).toEqual([]);
		draw([onLock], 2);
		expect(press).toHaveBeenCalledTimes(1);
	});

	it("P4b: premise, the side button off the button lassos in the block (control)", () => {
		const { draw, press, loops } = lassoRig();
		draw([at(10, 4), at(50, 4), at(50, 28), at(10, 28), at(10, 5)], 2);
		expect(press).not.toHaveBeenCalled();
		expect(loops.length, "the side button drew no loop").toBeGreaterThan(0);
	});

	it("P5: an inking finger on the button presses it and writes nothing", () => {
		const { ops, draw, press } = rig();
		draw([onLock], 1, "touch");
		expect(press).toHaveBeenCalledTimes(1);
		expect(ops).toEqual([]);
		expect(inlineInk.strokes(PATH)).toEqual([]);
	});

	it("P6: a pen-down in the block off the button writes there as before, and does not press it (control)", () => {
		const { ops, draw, press } = rig();
		draw([at(5, 10), at(15, 20), at(25, 30)]);
		expect(press, "a stroke off the button pressed it").not.toHaveBeenCalled();
		expect(ops.map((op) => [op.type, op.path]), "the block stroke step").toEqual([["add", BLOCK_1]]);
	});

	it("P7: a pen-down 1 px outside the touch area inks as before: the same stroke as a block with no button", () => {
		const path: Array<[number, number]> = [[LOCK.left - 1, LOCK.top + 10], [LOCK.left - 20, LOCK.top + 30], [LOCK.left - 60, LOCK.top + 50]];
		const withLock = rig();
		withLock.draw(path);
		expect(withLock.press, "a pen-down 1 px outside pressed the button").not.toHaveBeenCalled();
		const mine = (withLock.ops[0] as Extract<InkOp, { type: "add" }> | undefined)?.strokes;
		unlist?.();
		setBlockSaves(null);
		setBlockSaves({ schedule: (pageId, data) => void saved.push({ pageId, data }) });
		bindBlockPermission(() => true);
		const plain = rig(blockPage(), false);
		plain.draw(path);
		const theirs = (plain.ops[0] as Extract<InkOp, { type: "add" }> | undefined)?.strokes;
		expect(mine, "no stroke beside the button").toHaveLength(1);
		const shape = (s: InkStroke) => ({ points: s.points, bbox: s.bbox, width: s.width, tool: s.tool, color: s.color });
		expect(shape(mine![0]!), "the stroke beside the button is not the stroke of a block with no button").toEqual(shape(theirs![0]!));
	});

	it("P8: a stroke that starts off the button and runs through its touch area inks every point, as before", () => {
		const { ops, draw, press } = rig();
		draw([at(240, 10), onLock, [LOCK.right - 2, LOCK.top + 2], at(250, 30)]);
		expect(press, "a stroke passing through pressed the button").not.toHaveBeenCalled();
		expect(ops.map((op) => [op.type, op.path])).toEqual([["add", BLOCK_1]]);
		const pts = (ops[0] as Extract<InkOp, { type: "add" }>).strokes[0]!.points;
		const z = LAYOUT.cam.zoom;
		const inside = pts.filter((p) => LEFT + p.x * z >= LOCK.left && LEFT + p.x * z < LOCK.right && TOP + p.y * z >= LOCK.top && TOP + p.y * z < LOCK.bottom);
		expect(inside.length, "no point of the stroke was inked inside the touch area").toBeGreaterThan(0);
	});

	it("P9: a mouse that draws presses the button with a click, and inks when it moves on, as an inking finger does", () => {
		for (const pointerType of ["mouse", "touch"]) {
			const { ops, draw, press } = rig();
			draw([onLock], 1, pointerType);
			expect(press, pointerType).toHaveBeenCalledTimes(1);
			expect(ops).toEqual([]);
			draw([onLock, [onLock[0] - 30, onLock[1] + 10]], 1, pointerType);
			expect(press, pointerType).toHaveBeenCalledTimes(1);
			expect(ops.map((op) => [op.type, op.path]), pointerType).toEqual([["add", BLOCK_1]]);
			expect(inlineInk.strokes(PATH)).toEqual([]);
			unlist?.();
		}
	});
});

describe("a press on a block's size lock button leaves the editor's focus and selection as they were", () => {
	const SEL = { main: { anchor: 13, head: 13 } };
	const offLock: [number, number] = [LOCK.left - 1, LOCK.top + 10];
	const rows = [
		{ row: "F1", who: "a pen tip on the button, the editor not focused", at: onLock, buttons: 1, pointerType: "pen", focused: false, presses: 1, focuses: 0 },
		{ row: "F2", who: "an inking mouse on the button, the editor not focused", at: onLock, buttons: 1, pointerType: "mouse", focused: false, presses: 1, focuses: 0 },
		{ row: "F3", who: "the eraser end on the button, the editor not focused: it erases, so focus as anywhere in the block", at: onLock, buttons: 32, pointerType: "pen", focused: false, presses: 0, focuses: 1 },
		{ row: "F4", who: "an inking finger on the button, the editor not focused", at: onLock, buttons: 1, pointerType: "touch", focused: false, presses: 1, focuses: 0 },
		{ row: "F5", who: "a pen tip on the button, the editor focused", at: onLock, buttons: 1, pointerType: "pen", focused: true, presses: 1, focuses: 0 },
		{ row: "F6", who: "a pen tip 1 px off the touch area, the editor not focused", at: offLock, buttons: 1, pointerType: "pen", focused: false, presses: 0, focuses: 1 },
	];

	for (const { row, who, at: point, buttons, pointerType, focused, presses, focuses } of rows) {
		it(`${row}: ${who}`, () => {
			const { v, draw, press } = rig();
			const view = v.view;
			view.hasFocus = focused;
			view.focus = vi.fn(() => {
				view.hasFocus = true;
			});
			view.state = { selection: SEL };
			view.dispatch = vi.fn();
			draw([point], buttons, pointerType);
			expect(press, "the button's presses").toHaveBeenCalledTimes(presses);
			expect(view.focus, "the times the editor was given focus").toHaveBeenCalledTimes(focuses);
			expect(view.hasFocus, "the editor's focus after the press").toBe(focused || focuses > 0);
			expect(view.state.selection, "the editor's selection after the press").toBe(SEL);
			expect(view.dispatch, "a transaction moved the selection").not.toHaveBeenCalled();
		});
	}

	const mousedown = (onButton: boolean, x: number, y: number) => ({
		target: { closest: (s: string) => (onButton && s === ".handwriting-block" ? {} : null) },
		clientX: x,
		clientY: y,
		preventDefault: vi.fn(),
	});

	it("F7: a plain mouse press on the button is taken by the block with its default cancelled: no caret, no focus to the button", () => {
		const { v } = rig();
		const e = mousedown(true, onLock[0], onLock[1]);
		expect(takeBlockPress(e as never, v.view), "the editor would place the caret").toBe(true);
		expect(e.preventDefault, "the button would take focus").toHaveBeenCalledTimes(1);
	});

	it("F9: a finger tap (no ink) on the button leaves a note selection as it was and goes on to the button", () => {
		const { v, draw, press } = lassoRig();
		draw([[20, 600], [60, 620]]);
		const id = inlineInk.strokes(PATH)[0]?.id;
		expect(id, "premise: a note stroke").toBeDefined();
		v.selection.selectExactly([id!]);
		const taken = v.tapReleasesSelection({ x: onLock[0], y: onLock[1], pressure: 0.5, timestamp: 0 }, { target: null, clientX: onLock[0], clientY: onLock[1] });
		expect(taken, "the tap was kept from the button, so its click never presses it").toBe(false);
		expect(v.selection.strokeIds, "the tap on the button let the note selection go").toEqual([id]);
		expect(press, "the tap itself pressed the button: its click would press it twice").not.toHaveBeenCalled();
	});

	it("F10: a finger tap (no ink) 1 px off the touch area lets the note selection go as before (control)", () => {
		const { v, draw } = lassoRig();
		draw([[20, 600], [60, 620]]);
		const id = inlineInk.strokes(PATH)[0]!.id;
		v.selection.selectExactly([id]);
		const [x, y] = offLock;
		expect(v.tapReleasesSelection({ x, y, pressure: 0.5, timestamp: 0 }, { target: null, clientX: x, clientY: y })).toBe(false);
		expect(v.selection.strokeIds, "a tap off the button kept the note selection").toEqual([]);
	});

	it("F8: a plain mouse press on the text just above the block is not taken: the editor places the caret as before", () => {
		const { v } = rig();
		const e = mousedown(false, onLock[0], TOP - 5);
		expect(takeBlockPress(e as never, v.view), "the block took a press in the text").toBe(false);
		expect(e.preventDefault, "the press in the text lost its default").not.toHaveBeenCalled();
	});
});
