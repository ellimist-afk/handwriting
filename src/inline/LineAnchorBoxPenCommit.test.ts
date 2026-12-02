/**
 * Ink drawn with the pen on a line with no box read, while another line has one, waits for its line's first box read. Here
 * the take's layout puts that line's box 20 below its map, and a reflow above moves the line before any other read of it:
 * the ink ends on its line's box with its saved top moved by the take's gap once, as at base. Ink pasted onto such a line
 * asks its line's box read at the next frame.
 *
 * The overlay is SnapUndoKeepsLine.test.ts's pen rig (real penDown, penRaw, penUp) on a real LineAnchors, with
 * LineAnchorBoxWait.test.ts's view: the real line box read, the view's window running frames on demand, each frame its
 * animation callbacks first, then the measures asked for. Substituted: the layers that draw, the page write (a recorder).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Text } from "@codemirror/state";
import { InkOverlayPlugin, inlineInk, setShapeSnap } from "./InkOverlay";
import { StrokeIndex } from "../ink/StrokeIndex";
import { DEFAULT_PEN } from "../ink/PenStyle";
import { LineAnchors, type LineLayout } from "./LineAnchor";
import { emptyPage } from "../model/PageData";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { clearInkClipboard, copyInk } from "./InkClipboard";

const PATH = "box-pen-commit.md";
const SIG = { width: 892, fontPx: 19, charWidth: 10 };
const doc = Text.of(Array.from({ length: 20 }, (_, i) => `line ${i + 1} words`));

/** A layout with line 6's top at `l6` and line 9's at `l9`, other lines spaced evenly on either side of line 6. */
function layoutOf(l6: number, l9: number): LineLayout {
	const above = l6 / 5, below = (l9 - l6) / 3;
	return {
		lines: doc.lines,
		lineText: (n) => doc.line(n).text,
		lineTop: (n) => (n <= 6 ? (n - 1) * above : l6 + (n - 6) * below),
		pxPerWorld: 1,
	};
}

function strokeAt(id: string, x: number, y: number): InkStroke {
	const points = [0, 1, 2, 3].map((i) => ({ x: x + i * 4, y: y + 4 + (i % 2) * 2, pressure: 0.5, t: i }));
	return { id, tool: "pen", color: "#111", width: 1, points, bbox: computeBBox(points, 2), createdAt: 1 };
}

type Req = { key: object; read: () => unknown; write: (m: unknown) => void };

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
	vi.restoreAllMocks();
	vi.useRealTimers();
	clearInkClipboard();
	setShapeSnap(true);
	inlineInk.applyRemove(PATH, inlineInk.strokes(PATH).map((s) => s.id));
});

function rig() {
	setShapeSnap(false);
	const rec = inlineInk.record(PATH);
	rec.pageId = `page-${PATH}`;
	rec.basePage = { ...emptyPage(rec.pageId), attachments: [] };
	rec.strokes = [];
	const written: Array<Map<string, number | undefined>> = [];
	Object.defineProperty(inlineInk, "persist", {
		value: (_p: string, r: { strokes: readonly InkStroke[] }) => { written.push(new Map(r.strokes.map((s) => [s.id, s.lineAnchor?.top]))); },
		configurable: true,
	});
	const state = { layout: layoutOf(168.967, 313.264) };
	/** Each line's box top where it is not on the map. */
	const boxes = new Map<number, number>();
	const anchors = new LineAnchors(() => state.layout);
	anchors.setSignature(SIG);
	anchors.drawn(1, doc.lines);
	const frames: Array<() => void> = [];
	const measures = new Map<object, Req>();
	let handles = 0;
	const win = {
		requestAnimationFrame: (f: () => void) => { frames.push(f); return ++handles; },
		cancelAnimationFrame: () => undefined,
		setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
		clearTimeout: (id: number) => clearTimeout(id),
	};
	const height = 2000;
	const content = {
		offsetWidth: 800,
		offsetHeight: height,
		getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height }),
		childNodes: [] as unknown[],
	};
	content.childNodes = Array.from({ length: doc.lines }, (_, i) => ({
		parentNode: content,
		nodeType: 1,
		classList: { contains: (c: string) => c === "cm-line" },
		getBoundingClientRect: () => ({ top: boxes.get(i + 1) ?? state.layout.lineTop(i + 1) }),
	}));
	const view = {
		scaleY: 1,
		state: { doc },
		viewport: { from: 0, to: doc.length },
		inView: true,
		hasFocus: true,
		documentTop: 0,
		contentDOM: content,
		dom: { isConnected: true, ownerDocument: { visibilityState: "visible", defaultView: win } },
		domAtPos: (pos: number) => ({ node: content, offset: doc.lineAt(pos).number - 1 }),
		requestMeasure: (req: Req) => { measures.set(req.key, req); },
	};
	const v = Object.create(InkOverlayPlugin.prototype) as any;
	const ctx = { beginPath(){}, moveTo(){}, lineTo(){}, closePath(){}, arc(){}, fill(){}, stroke(){}, save(){}, restore(){} };
	const wet = { clear(){}, clearStroke(){}, countPainted: () => 0, appendPoint: vi.fn(), beginStroke(){}, contactHalfWidth: () => 1, head: () => null };
	const tail = { clear: vi.fn(), clearAll(){}, drawHead: vi.fn(), configureInlineBacking(){}, placeInline(){}, restoreFullSurface(){}, prepareLive: vi.fn() };
	Object.assign(v, { mode: "ink", strokePenGesture: true, strokeRawMax: 0, mouseStroke: false, strokeGain: 1,
		builder: null, frameTicking: false, scrollsDuringStroke: 0, scale: 1, cssWidth: 800, cssHeight: 900,
		container: {}, wet, penStyle: { ...DEFAULT_PEN }, highlighterStyle: { ...DEFAULT_PEN }, activeStyle: { ...DEFAULT_PEN }, rawLastMoveT: 0, rawLastMoveX: 0, rawLastMoveY: 0,
		strokeIndex: new StrokeIndex(), indexDirty: true, repaintQueued: false, activeWet: wet, highlightWet: wet,
		highlightWetCanvas: { setCssStyles(){} }, tail, committedCtx: ctx, highlightCtx: ctx,
		damage: { addRect(){}, addAll(){} }, eraserEl: null, frame: { end(){}, cancel(){}, begin(){} },
		viewportPan: { x: 0, y: 0 }, previewInkOffset: 0,
		boundReadout: { floorX: 0, floorY: 0, bx: 0, width: 0, rawX: 0, cx: 0, rawY: 0, cy: 0, dragFrame: false, neverZoomed: false, steady: false, next: 0, fromScale: 0, fromScaleValid: false, restCeilX: 0, startX: 0, startY: 0, lastX: 0, lastY: 0, bounded: false, settling: false },
		selection: { clear(){}, prune(){}, isEmpty: true }, selectionDeleteKeys: { reset(){} },
		erased: [], erasePieces: new Set(), eraseFrom: [], eraseWhole: false, predReal: [], predLastTail: [],
		camera: { snapshot: { x: 0, y: 0, zoom: 1 }, screenToWorld: (x: number, y: number) => ({ x, y }) },
		view, cssScale: 1, fontZoom: 1, destroyed: false,
		filePath: () => PATH, updateHandwritingPageClass(){}, repaintPath(){}, updateExtent(){}, recordCommitDiagnostics(){},
		scheduleRepaint(){}, hidePenCursor(){}, hideEraserCursor(){}, schedulePresentProbe(){}, drawPredictedTail(){},
		syncCamera(){}, recordPenDownState(){}, ensurePenTools(){}, startFrameTicker(){}, probeSample(){},
		backingNow: () => 1, dispatchInk: () => {}, lineAnchorsMoved: () => {},
		lineAnchorState: anchors,
	});
	/** One frame: the animation callbacks asked so far, then the measures asked so far, reads before writes. */
	const frame = () => {
		for (const f of frames.splice(0)) f();
		const reqs = [...measures.values()];
		measures.clear();
		const read = reqs.map((r) => r.read());
		reqs.forEach((r, i) => r.write(read[i]));
	};
	/** A pen stroke drawn across at height `y`, lifted: the commit. Answers the stroke committed. */
	let pointer = 7;
	const draw = (y: number): InkStroke => {
		const id = pointer++;
		v.penDown({ x: 20, y, pressure: 0.5, timestamp: 0 }, { pointerType: "pen", pointerId: id, buttons: 1, button: 0 });
		for (let i = 1; i < 8; i++) v.penRaw([{ x: 20 + i * 8, y, pressure: 0.5, timestamp: i * 8 }], { timeStamp: i * 8 });
		v.penUp({ type: "pointerup", pointerType: "pen", pointerId: id, buttons: 0, pressure: 0 });
		return inlineInk.strokes(PATH).at(-1)!;
	};
	return { v, anchors, state, boxes, frame, draw, written };
}

describe("pen ink waiting on its line's first box read, with a gap at the take and a reflow before the line is read again", () => {
	it("the ink ends on its line's box after the reflow and two agreeing reads, its saved top moved by the take's gap once", () => {
		// Defect: the take's gap is never read in the take's layout; after the reflow the map sits off the take's, the two
		// agreeing reads do not end the wait, and the ink is held under line 9's map, 20 above its box.
		const { v, anchors, state, boxes, frame, draw, written } = rig();
		const s6 = draw(180);
		expect(s6.lineAnchor?.line, "premise: the first stroke anchors on line 6").toBe(6);
		v.requestLineBoxes();
		frame();
		expect(anchors.dyOf(s6), "premise: line 6 read, its box on its map").toBe(0);
		// The take's layout puts line 9's box 20 below its map.
		boxes.set(9, 333.264);
		const s = draw(330);
		expect(s.lineAnchor?.line, "premise: the stroke anchors on line 9").toBe(9);
		expect(s.lineAnchor!.top, "premise: taken under line 9's map").toBeCloseTo(313.264, 3);
		// The frame after the commit.
		frame();
		// A reflow above moves line 9's map and box 12 lower together, then its line is read twice.
		state.layout = layoutOf(180.967, 325.264);
		boxes.set(6, 180.967);
		boxes.set(9, 345.264);
		anchors.layoutChanged(PATH, inlineInk.strokes(PATH), "transaction");
		v.requestLineBoxes(true);
		frame();
		v.requestLineBoxes();
		frame();
		expect(s.lineAnchor!.top + anchors.dyOf(s), "the ink's shown top against line 9's box after the reflow").toBeCloseTo(345.264, 3);
		expect(s.lineAnchor!.top, "the anchor top: moved by the take's gap once").toBeCloseTo(333.264, 3);
		expect(written.at(-1)?.get(s.id), "the saved top").toBeCloseTo(333.264, 3);
		anchors.detached();
	});
});

describe("pasted ink waiting on its line's first box read", () => {
	it("the paste asks one line box read at the next frame", () => {
		const path = "box-paste.md";
		const rec = inlineInk.record(path);
		rec.pageId = `page-${path}`;
		rec.basePage = { ...emptyPage(rec.pageId), attachments: [] };
		rec.strokes = [];
		Object.defineProperty(inlineInk, "persist", { value: () => {}, configurable: true });
		const anchors = new LineAnchors(() => layoutOf(168.967, 313.264));
		anchors.setSignature(SIG);
		const s6 = strokeAt("s6", 10, 180);
		anchors.tracks(path, [s6]);
		anchors.drawn(1, doc.lines);
		anchors.anchorNew(path, s6);
		anchors.boxesRead(path, [s6], new Map([[6, 168.967]]), 3);
		const frames: Array<() => void> = [];
		const win = { requestAnimationFrame: (f: () => void) => frames.push(f) };
		const v = Object.create(InkOverlayPlugin.prototype) as any;
		Object.assign(v, {
			filePath: () => path, ownsMarkdownEditorRoot: () => true, lineAnchorState: anchors, destroyed: false, cssScale: 1,
			container: { getBoundingClientRect: () => ({ left: 0, top: 0 }) },
			dispatchInk(){}, scheduleRepaint(){}, repaintPath(){}, redrawSelectionUI(){}, updateExtent(){}, syncCamera(){},
			selection: { selectExactly(){} }, camera: { snapshot: { x: 0, y: 0, zoom: 1 } },
			view: {
				scrollDOM: { clientWidth: 800, clientHeight: 900, clientLeft: 0, clientTop: 0, getBoundingClientRect: () => ({ left: 0, top: 0 }) },
				dom: { ownerDocument: { defaultView: win } },
			},
		});
		copyInk([strokeAt("copied", 10, 325)], "box-paste-source.md");
		expect(v.pasteInkHere(), "premise: one stroke pasted").toBe(1);
		const pasted = inlineInk.strokes(path).at(-1)!;
		expect(pasted.lineAnchor?.line, "premise: the pasted ink anchors on line 9").toBe(9);
		expect(frames.length, "line box reads asked at the next frame").toBe(1);
		inlineInk.applyRemove(path, inlineInk.strokes(path).map((s) => s.id));
		anchors.detached();
	});
});
