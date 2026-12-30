import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Text } from "@codemirror/state";
import { DamageLedger } from "../ink/DamageLedger";
import { DEFAULT_PEN } from "../ink/PenStyle";
import { StrokeIndex } from "../ink/StrokeIndex";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { FrontierCache } from "../inline/FrontierCache";
import { clearInkClipboard } from "../inline/InkClipboard";
import { invertInkOp, type InkOp } from "../inline/InkHistory";
import { InkOverlayPlugin, inlineInk, instances, setShapeSnap } from "../inline/InkOverlay";
import { setEraserWholeStrokes } from "../inline/InkOverlayToolState";
import { InsertSpaceRows } from "../inline/InsertSpace";
import { LineAnchors, type LineLayout } from "../inline/LineAnchor";
import { emptyPage, type PageData } from "../model/PageData";
import { SelectionModel } from "../objects/SelectionModel";
import { hostOn } from "./blockCopyHost.test.util";
import { blockLayout } from "./BlockEmbed";
import { listBlock } from "./BlockHits";
import { bindBlockPermission, blockContactDown, blockMoveInto, changeBlockStrokes, liveBlockPage, setBlockSaves } from "./BlockInkSession";

const PATH = "block-pen.md";
const NOTE_ID = "11111111-2222-3333-4444-555555555555";
const BLOCK_1 = `${NOTE_ID}.block1`;
const DOC = Text.of(Array.from({ length: 20 }, (_, i) => `line ${i + 1} words`));

const LEFT = 100;
const TOP = 200;
const FONT_ZOOM = 2;
const LAYOUT = blockLayout({ width: 300, height: 72 }, 600, 24, FONT_ZOOM)!;

function stroke(id: string, points: Array<{ x: number; y: number }>): InkStroke {
	const pts = points.map((p, i) => ({ x: p.x, y: p.y, pressure: 0.5, t: i * 8 }));
	return { id, color: "#000", width: 2, tool: "pen", points: pts, bbox: computeBBox(pts, 4), createdAt: 1 } as InkStroke;
}

const A = () => stroke("A", [{ x: 20, y: 10 }, { x: 40, y: 20 }]);
const C = () => stroke("C", [{ x: 20, y: 20 }, { x: 40, y: 10 }]);
const B = () => stroke("B", [{ x: 200, y: 40 }, { x: 240, y: 50 }]);

function blockPage(strokes: InkStroke[]): PageData {
	const page = emptyPage(BLOCK_1);
	page.surface = "block";
	page.blockBox = { width: 300, height: 72 };
	page.strokes = strokes;
	return page;
}

function layoutOf(): LineLayout {
	return { lines: DOC.lines, lineText: (n) => DOC.line(n).text, lineTop: (n) => (n - 1) * 40, pxPerWorld: 1 };
}

let saved: PageData[];
let unlist: (() => void)[];
const unload: (() => void)[] = [];

beforeEach(() => {
	vi.useFakeTimers();
	setShapeSnap(false);
	saved = [];
	unlist = [];
	setBlockSaves({ schedule: (_pageId, data) => void saved.push(data) });
	bindBlockPermission(() => true);
});

afterEach(() => {
	for (const stop of unlist) stop();
	for (const stop of unload.splice(0)) stop();
	setBlockSaves(null);
	setShapeSnap(true);
	setEraserWholeStrokes(true);
	clearInkClipboard();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

function pane(base: PageData) {
	const v = Object.create(InkOverlayPlugin.prototype) as any;
	const ops: InkOp[] = [];
	const noop = () => {};
	const ctx = new Proxy({}, { get: () => noop });
	const wet = { clear: noop, clearStroke: noop, countPainted: () => 0, appendPoint: noop, beginStroke: noop, contactHalfWidth: () => 1, head: () => null };
	const anchors = new LineAnchors(layoutOf);
	anchors.setSignature({ width: 892, fontPx: 26, charWidth: 14 });
	anchors.drawn(1, 20);
	anchors.drawn(1, 20, true, true);
	const view = {
		hasFocus: true,
		dom: { ownerDocument: { defaultView: { setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms), clearTimeout: (id: number) => clearTimeout(id) } } },
		scrollDOM: { clientWidth: 800, clientHeight: 900, clientLeft: 0, clientTop: 0, scrollLeft: 0, scrollTop: 0, getBoundingClientRect: () => ({ left: 0, top: 0 }) },
	};
	Object.defineProperty(v, "winRef", { value: { requestAnimationFrame: (cb: () => void) => { cb(); return null; }, cancelAnimationFrame: noop } });
	Object.assign(v, {
		mode: "ink", strokePenGesture: true, strokeRawMax: 0, mouseStroke: false, strokeGain: 1,
		builder: null, frameTicking: false, scrollsDuringStroke: 0, scale: 1, cssScale: 1, cssWidth: 800, cssHeight: 900,
		container: { getBoundingClientRect: () => ({ left: 0, top: 0 }) }, wet,
		penStyle: { ...DEFAULT_PEN }, highlighterStyle: { ...DEFAULT_PEN }, activeStyle: { ...DEFAULT_PEN }, rawLastMoveT: 0, rawLastMoveX: 0, rawLastMoveY: 0,
		strokeIndex: new StrokeIndex(), indexDirty: true, repaintQueued: false, activeWet: wet, highlightWet: wet,
		highlightWetCanvas: { setCssStyles: noop }, tail: new Proxy({}, { get: () => noop }), committedCtx: ctx, highlightCtx: ctx,
		damage: new DamageLedger(), eraserEl: null, frame: { end: noop, cancel: noop, begin: noop },
		viewportPan: { x: 0, y: 0 }, previewInkOffset: 0,
		boundReadout: { floorX: 0, floorY: 0, bx: 0, width: 0, rawX: 0, cx: 0, rawY: 0, cy: 0, dragFrame: false, neverZoomed: false, steady: false, next: 0, fromScale: 0, fromScaleValid: false, restCeilX: 0, startX: 0, startY: 0, lastX: 0, lastY: 0, bounded: false, settling: false },
		selection: new SelectionModel(), selectionDeleteKeys: { reset: noop },
		erased: [], erasePieces: new Set(), eraseFrom: [], eraseWhole: true, predReal: [], predLastTail: [],
		camera: { snapshot: { x: 0, y: 0, zoom: 1 }, screenToWorld: (x: number, y: number) => ({ x, y }) },
		view, filePath: () => PATH, updateHandwritingPageClass: noop, repaintPath: noop, updateExtent: noop, recordCommitDiagnostics: noop,
		scheduleRepaint: noop, hidePenCursor: noop, hideEraserCursor: noop, showEraserCursor: noop, schedulePresentProbe: noop, drawPredictedTail: noop,
		syncCamera: noop, recordPenDownState: noop, ensurePenTools: noop, startFrameTicker: noop, stopFrameTicker: noop, probeSample: noop,
		backingNow: () => 1, dispatchInk: (op: InkOp) => ops.push(op), lineAnchorState: anchors,
		committedBacking: 1, frontierCache: new FrontierCache(), spacePreview: null, spacePlan: null, spaceRowsCache: new InsertSpaceRows(),
		dragIds: [], dragFrom: null, dragTotal: null, lassoActive: false, lassoPts: [],
		dressTail: noop, showLassoCursor: noop, hideLassoCursor: noop, sayIfPageEmpty: noop, refreshStrip: noop,
		ownsMarkdownEditorRoot: () => true, anchorNewInk: noop, mobileTools: null,
	});
	const wrap = {
		isConnected: true,
		getBoundingClientRect: () => ({ left: LEFT, top: TOP, right: LEFT + LAYOUT.cssWidth, bottom: TOP + LAYOUT.cssHeight }),
	} as unknown as HTMLElement;
	unlist.push(listBlock(view as never, {
		sourcePath: PATH,
		picturePath: "Original.block1.svg",
		wrap,
		pageId: BLOCK_1,
		layout: () => LAYOUT,
		pen: { page: () => liveBlockPage(BLOCK_1) ?? base, fontZoom: () => FONT_ZOOM, dpr: () => 1, wet: () => null },
	}));
	instances.add(v);
	unload.push(() => instances.delete(v));
	const draw = (points: Array<[number, number]>, buttons: number, held?: () => void): void => {
		const [x0, y0] = points[0]!;
		v.penDown({ x: x0, y: y0, pressure: 0.5, timestamp: 0 }, { pointerType: "pen", pointerId: 7, buttons, button: 0, clientX: x0, clientY: y0 });
		held?.();
		points.slice(1).forEach(([x, y], i) => {
			const t = (i + 1) * 8;
			v.penRaw([{ x, y, pressure: 0.5, timestamp: t }], { timeStamp: t, shiftKey: false });
		});
		v.penUp({ type: "pointerup", pointerType: "pen", pointerId: 7, buttons: 0, pressure: 0 });
	};
	return { v, ops, draw };
}

const at = (x: number, y: number): [number, number] => [LEFT + x * LAYOUT.cam.zoom, TOP + y * LAYOUT.cam.zoom];

const strokes = (): InkStroke[] => liveBlockPage(BLOCK_1)?.strokes ?? [];
const ids = (list: readonly InkStroke[] = strokes()): string[] => list.map((s) => s.id);
const others = (): InkStroke[] => strokes().filter((s) => s.id !== "B");
const ends = (s: InkStroke) => [s.points[0]!, s.points.at(-1)!].map((p) => ({ x: p.x, y: p.y }));

function twoPanes(whole: boolean) {
	setEraserWholeStrokes(whole);
	vi.stubGlobal("window", globalThis);
	const { r } = hostOn([PATH], unload);
	r.texts.set(PATH, "---\nhandwriting-page-id: " + NOTE_ID + "\n---\nBody");
	r.plugin.pageIds.register(PATH, NOTE_ID);
	const base = blockPage([A(), B()]);
	const one = pane(base);
	const two = pane(base);
	unload.push(() => {
		inlineInk.handleDelete(PATH);
		(inlineInk as unknown as { host: unknown }).host = null;
	});
	Object.assign(one.v.view, { state: { doc: DOC, field: () => undefined }, contentDOM: { getBoundingClientRect: () => ({ left: 0 }) }, posAtCoords: () => 0, coordsAtPos: () => null });
	one.draw([at(10, 4), at(50, 4), at(50, 28), at(10, 28), at(10, 5)], 2);
	expect(one.v.selection.strokeIds, "premise: pane one has A chosen").toEqual(["A"]);
	return { one, two };
}

function eraseAcross(two: ReturnType<typeof pane>, held: () => void = () => {}): void {
	two.draw([at(100, 60), at(30, 15), at(31, 15)], 32, () => {
		expect(blockContactDown(BLOCK_1), "premise: the eraser is down in the block").toBe(true);
		held();
	});
}

function undoIn(p: ReturnType<typeof pane>): void {
	const step = p.ops.at(-1);
	if (step) p.v.applyInkOp(invertInkOp(step));
}

const takeOut = (...gone: string[]) => {
	expect(changeBlockStrokes(BLOCK_1, (list) => list.filter((s) => !gone.includes(s.id)), blockPage([]), 12), "premise: the other pane's delete").not.toBeNull();
};

describe("the other pane changes the stroke while the eraser is held", () => {
	it("part eraser, the stroke deleted: nothing of it comes back at the lift, in the block or in its save", () => {
		const { one, two } = twoPanes(false);
		eraseAcross(two, () => {
			expect(one.v.deleteSelectedInk().kind, "premise: pane one deleted A").toBe("deleted");
			expect(ids(), "premise: A is gone").toEqual(["B"]);
		});
		expect(ids(), "ink deleted in pane one came back at the lift in pane two").toEqual(["B"]);
		expect(ids(saved.at(-1)!.strokes), "the last save holds ink pane one deleted").toEqual(["B"]);
	});

	it("part eraser, the stroke recoloured: it stays whole, in its new colour", () => {
		const { one, two } = twoPanes(false);
		eraseAcross(two, () => expect(one.v.recolourInk(["A"], "pen", "#ff0000"), "premise: pane one recoloured A").toBe(true));
		expect(ids(), "the recoloured stroke was cut from its old copy").toEqual(["A", "B"]);
		expect(strokes()[0]).toEqual({ ...A(), color: "#ff0000" });
		expect(saved.at(-1)!.strokes, "the last save is not the block").toEqual(strokes());
	});

	it("part eraser, the stroke cut and pasted: only the pasted copy is there", () => {
		const { one, two } = twoPanes(false);
		eraseAcross(two, () => {
			expect(one.v.copySelectedInk(), "premise: copy").toBe(1);
			expect(one.v.deleteSelectedInk().kind, "premise: delete").toBe("deleted");
			expect(one.v.pasteInkHere(), "premise: paste").toBe(1);
		});
		expect(strokes(), "the pieces of the cut stroke came back beside its pasted copy").toHaveLength(2);
		expect(others()[0]!.points, "the copy is not whole").toHaveLength(2);
	});

	it("whole-stroke eraser, the stroke deleted: one Undo in the eraser's pane does not bring it back", () => {
		const { one, two } = twoPanes(true);
		eraseAcross(two, () => expect(one.v.deleteSelectedInk().kind, "premise: pane one deleted A").toBe("deleted"));
		undoIn(two);
		expect(ids(), "Undo in pane two brought back the stroke pane one deleted").toEqual(["B"]);
		expect(ids(saved.at(-1)!.strokes)).toEqual(["B"]);
		undoIn(one);
		expect(ids(), "pane one's own Undo no longer brings its stroke back").toEqual(["A", "B"]);
	});

	it.each([["part", false], ["whole-stroke", true]] as const)("%s eraser, the stroke moved: it stays whole where it was put", (_name, whole) => {
		setEraserWholeStrokes(whole);
		const two = pane(blockPage([A(), B()]));
		eraseAcross(two, () => {
			expect(changeBlockStrokes(BLOCK_1, (list) => blockMoveInto(list, ["A"], 60, 5), blockPage([A(), B()]), 12)).not.toBeNull();
		});
		expect(ids()).toEqual(["A", "B"]);
		expect(ends(strokes()[0]!)).toEqual([{ x: 80, y: 15 }, { x: 100, y: 25 }]);
		expect(two.ops, "a lift that erased nothing recorded a step").toEqual([]);
	});

	it("whole-stroke eraser, the stroke recoloured: it stays, in its new colour", () => {
		const { one, two } = twoPanes(true);
		eraseAcross(two, () => expect(one.v.recolourInk(["A"], "pen", "#ff0000"), "premise: pane one recoloured A").toBe(true));
		expect(strokes().map((s) => [s.id, s.color])).toEqual([["A", "#ff0000"], ["B", "#000"]]);
	});
});

describe("two strokes under one eraser, one of them deleted in the other pane", () => {
	it.each([["first", "A", C()], ["second", "C", A()]] as const)("part eraser, the %s deleted: only the other is cut, where it stood", (_name, gone, left) => {
		setEraserWholeStrokes(false);
		const base = blockPage([A(), C(), B()]);
		const two = pane(base);
		expect(changeBlockStrokes(BLOCK_1, (list) => [...list], base, 12), "premise: the block is live").not.toBeNull();
		eraseAcross(two, () => takeOut(gone));
		const pieces = others();
		expect(pieces, "the stroke still there was not cut in two, or the deleted one came back").toHaveLength(2);
		expect([pieces[0]!.points[0], pieces[1]!.points.at(-1)], "the pieces are not those of the stroke still there").toEqual([left.points[0], left.points[1]]);
		expect(ids().at(-1), "the pieces did not stay under the stroke drawn after them").toBe("B");
		undoIn(two);
		expect(ids(), "Undo did not put back just the stroke this eraser cut").toEqual([left.id, "B"]);
		expect(strokes()[0]).toEqual(left);
	});

	it("part eraser, one stroke cut twice beside a deleted one: all three of its pieces stay", () => {
		setEraserWholeStrokes(false);
		const long = (id: string, y0: number, y1: number) => stroke(id, [{ x: 20, y: y0 }, { x: 140, y: y1 }]);
		const base = blockPage([long("A", 10, 40), long("C", 40, 10), B()]);
		const two = pane(base);
		expect(changeBlockStrokes(BLOCK_1, (list) => [...list], base, 12), "premise: the block is live").not.toBeNull();
		two.draw([at(180, 60), at(44, 16), at(44, 34), at(116, 16), at(116, 34)], 32, () => takeOut("A"));
		const pieces = others();
		expect(pieces.map((s) => ends(s).map((p) => Math.round(p.x)))).toEqual([[20, expect.any(Number)], [expect.any(Number), expect.any(Number)], [expect.any(Number), 140]]);
		for (const s of pieces) for (const p of s.points) expect(Math.abs(p.y - (40 - (p.x - 20) / 4)), "a piece of the deleted stroke came back").toBeLessThan(0.01);
	});

	it.each([["lower", "A", "TWIN"], ["upper", "TWIN", "A"]] as const)("part eraser, two strokes on the very same line, the %s deleted: only the pieces of the other are there", (_name, gone, left) => {
		setEraserWholeStrokes(false);
		const base = blockPage([A(), { ...A(), id: "TWIN", color: "#00F" }, B()]);
		const colour = base.strokes.find((s) => s.id === left)!.color;
		const two = pane(base);
		expect(changeBlockStrokes(BLOCK_1, (list) => [...list], base, 12), "premise: the block is live").not.toBeNull();
		eraseAcross(two, () => takeOut(gone));
		expect(others().map((s) => s.color)).toEqual([colour, colour]);
		undoIn(two);
		expect(ids()).toEqual([left, "B"]);
	});

	it.each([["recoloured", (s: InkStroke): InkStroke => ({ ...s, color: "#F00" })], ["moved", (s: InkStroke): InkStroke => stroke(s.id, s.points.map((p) => ({ x: p.x + 60, y: p.y + 5 })))]] as const)("part eraser, one of them %s: it stays whole, the other is cut, and the Undo touches only the other", (_name, change) => {
		setEraserWholeStrokes(false);
		const base = blockPage([A(), C(), B()]);
		const two = pane(base);
		eraseAcross(two, () => {
			expect(changeBlockStrokes(BLOCK_1, (list) => list.map((s) => (s.id === "A" ? change(s) : s)), base, 12), "premise: the other pane's change").not.toBeNull();
		});
		expect(strokes()[0], "the changed stroke is not as the other pane left it").toEqual(change(A()));
		expect(strokes(), "the changed stroke has old pieces beside it, or the other was not cut").toHaveLength(4);
		undoIn(two);
		expect(strokes()).toEqual([change(A()), C(), B()]);
	});

	it("whole-stroke eraser: the Undo brings back the one this eraser took and not the deleted one", () => {
		const base = blockPage([A(), C(), B()]);
		const two = pane(base);
		expect(changeBlockStrokes(BLOCK_1, (list) => [...list], base, 12), "premise: the block is live").not.toBeNull();
		eraseAcross(two, () => takeOut("A"));
		expect(ids()).toEqual(["B"]);
		undoIn(two);
		expect(ids()).toEqual(["C", "B"]);
	});
});

describe("controls: the eraser as before", () => {
	it("whole-stroke eraser, the stroke deleted in the other pane: it stays gone at the lift", () => {
		const { one, two } = twoPanes(true);
		eraseAcross(two, () => expect(one.v.deleteSelectedInk().kind).toBe("deleted"));
		expect(ids()).toEqual(["B"]);
	});

	it("part eraser, nothing done in the other pane: the stroke is cut in two, and the Undo makes it whole", () => {
		const { two } = twoPanes(false);
		eraseAcross(two);
		const pieces = others();
		expect(pieces).toHaveLength(2);
		expect(ids(), "the pieces are not where the stroke stood").toEqual([...ids(pieces), "B"]);
		expect([pieces[0]!.points[0], pieces[1]!.points.at(-1)]).toEqual([A().points[0], A().points[1]]);
		undoIn(two);
		expect(strokes()).toEqual([A(), B()]);
	});

	it("part eraser cuts the stroke before the other pane's Delete: that Delete finds nothing, the stroke stays cut", () => {
		const { one, two } = twoPanes(false);
		two.draw([at(30, 15), at(31, 15)], 32, () => expect(one.v.deleteSelectedInk().kind).toBe("empty"));
		expect(others()).toHaveLength(2);
		expect(ids()).not.toContain("A");
	});

	it.each([["part", false, 2], ["whole-stroke", true, 0]] as const)("one pane alone, %s eraser: the stroke is erased, and Undo and Redo follow", (_name, whole, left) => {
		setEraserWholeStrokes(whole);
		const only = pane(blockPage([A(), B()]));
		eraseAcross(only);
		const erased = ids();
		expect(others()).toHaveLength(left);
		expect(ids(saved.at(-1)!.strokes)).toEqual(erased);
		expect(only.ops).toHaveLength(1);
		undoIn(only);
		expect(strokes()).toEqual([A(), B()]);
		only.v.applyInkOp(only.ops[0]!);
		expect(ids()).toEqual(erased);
	});

	it("one pane alone, part eraser over two crossing strokes: both are cut, in their order", () => {
		setEraserWholeStrokes(false);
		const only = pane(blockPage([A(), C(), B()]));
		eraseAcross(only);
		expect(strokes().slice(0, 4).map((s) => s.points[0]!.y > 15 !== s.points[0]!.x > 30 ? "C" : "A")).toEqual(["A", "A", "C", "C"]);
		expect(ids().at(-1)).toBe("B");
		undoIn(only);
		expect(strokes()).toEqual([A(), C(), B()]);
	});

	it("the same stroke as the file rounds it, put in while the eraser is held, is still erased", () => {
		setEraserWholeStrokes(false);
		const fine = stroke("A", [{ x: 20.0012, y: 10.0013 }, { x: 40.0011, y: 20.0014 }]);
		const base = blockPage([fine, B()]);
		const two = pane(base);
		expect(changeBlockStrokes(BLOCK_1, (list) => [...list], base, 12), "premise: the block is live").not.toBeNull();
		eraseAcross(two, () => {
			expect(changeBlockStrokes(BLOCK_1, (list) => list.map((s) => (s.id === "A" ? A() : s)), base, 12)).not.toBeNull();
		});
		expect(others()).toHaveLength(2);
		expect(ids()).not.toContain("A");
	});
});
