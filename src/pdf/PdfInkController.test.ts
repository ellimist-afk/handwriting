function cursorChildren(createCursor: () => any): (options?: { cls?: string }) => any {
	return (options) => {
		const cursor = createCursor();
		if (options?.cls !== "handwriting-pdf-cursor-viewport") return cursor;
		const viewport = {
			parentElement: cursor.parentElement,
			classList: { contains: (cls: string) => cls === "handwriting-pdf-cursor-viewport" },
			setCssStyles() {},
			createDiv: () => cursor,
			remove() { cursor.remove(); viewport.parentElement = null; },
		};
		cursor.parentElement = viewport;
		return viewport;
	};
}
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { InkOp } from "../inline/InkHistory";
import { FakeAdapter } from "../persistence/FakeAdapter";
import { PageStore } from "../persistence/PageStore";
import { parsePage } from "../model/PageData";
import { InkStroke, computeBBox } from "../ink/Stroke";
import { PenSample } from "../input/PointerRouter";
import { resetTipModeForTest, setTipMode, setTipModeListener, tipMode } from "../inline/TipMode";
import { DEFAULT_PEN } from "../ink/PenStyle";
import { setInkShaping } from "../ink/InkShape";
import {
	addStripSurface,
	endLiveStrokesEverywhere,
	getEraserRadiusPx,
	getInkSizeMult,
	releaseMouseInkQuietlyEverywhere,
	setEraserWholeStrokes,
	setInlineTool,
	setPenReticle,
} from "../inline/InkOverlay";
import { resetPenInkForTest, setPenInk } from "../inline/PenInk";
import mainSrc from "../main.ts?raw";
import onloadSrc from "../PluginOnload.ts?raw";
import { strokesHitByCircle } from "../ink/Eraser";
import { calibrationStrokes } from "./PdfCalibration";
import { clearInkClipboard, clipboardSize } from "../inline/InkClipboard";
import { setDiagnosticsEnabled } from "../diag/DiagSwitch";
import { captureInlinePenTrace, clearInlinePenTrace } from "../inline/InlinePenRouter";
import { clearToolPicked, setMouseInk } from "../inline/MouseInk";
import { predictionEinkOn } from "../inline/StrokePrediction";
import { fakeEl, installFakeWindow, penEvent, winHandlers } from "../../test/routerHarness";

class NoopObserver {
	observe(): void {}
	unobserve(): void {}
	disconnect(): void {}
}
const g = globalThis as unknown as Record<string, unknown>;
g.ResizeObserver ??= NoopObserver;
g.MutationObserver ??= NoopObserver;

const probe = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("./PdfViewerProbe", () => ({
	probeViewer: () => probe.current,
	viewerCanvasOf: () => null,
	wholePageCanvasOf: () => null,
}));

import {
	PDF_NIB_REFERENCE_SCALE,
	PdfInkController,
	pdfPenWidth,
	pointerScale,
} from "./PdfInkController";
import { applyOp } from "./PdfInkHistory";
import { PdfInkStore } from "./PdfInkStore";
import { emptyPage, ParseResult } from "../model/PageData";

const SCALE = 2;

function sample(x: number, y: number): PenSample {
	return { x, y, pressure: 0.5, timestamp: 0, tiltX: 0, tiltY: 0 };
}

function inkAt(id: string): InkStroke {
	const points = [100, 105, 110].map((v, i) => ({ x: v, y: v, pressure: 0.5, t: i * 8 }));
	return {
		id,
		tool: "pen",
		color: "#000000",
		width: 2,
		points,
		bbox: computeBBox(points, 4),
		createdAt: 0,
		page: 1,
	};
}

describe("PdfInkController lasso", () => {
	let strokes: InkStroke[];
	let s1: InkStroke;
	let ops: InkOp[];
	let controller: PdfInkController;
	let flushFrame: () => void;
	let pen: {
		penDown(s: PenSample): void;
		penRaw(s: PenSample[]): void;
		penUp(): void;
	};

	beforeEach(() => {
		resetTipModeForTest();
		s1 = inkAt("s1");
		strokes = [s1];
		ops = [];
		const scroller = {
			scrollLeft: 0,
			scrollTop: 0,
			classList: { add: () => {}, remove: () => {} },
			querySelector: () => null,
		};
		probe.current = {
			scroller,
			scaleFactor: SCALE,
			scaleSource: "test",
			pages: [
				{
					pageNumber: 1,
					leftPx: 0,
					topPx: 0,
					widthPx: 600,
					heightPx: 800,
					hasCanvas: true,
				},
			],
		};
		const frames = new Map<number, () => void>();
		let frameId = 0;
		flushFrame = () => { const pending = [...frames.values()]; frames.clear(); pending.forEach((fn) => fn()); };
		const win = {
			devicePixelRatio: 1,
			clearTimeout: () => {},
			setTimeout: () => 0,
			cancelAnimationFrame: (id: number) => frames.delete(id),
			requestAnimationFrame: (fn: () => void) => { frames.set(++frameId, fn); return frameId; },
		};
		controller = new PdfInkController(
			{} as HTMLElement,
			win as unknown as Window,
			() => strokes,
			() => "doc-1",
			() => strokes,
			(op) => {
				ops.push(op);
				strokes = applyOp(strokes, op);
			}
		);
		pen = controller as unknown as typeof pen;
	});

	function stored(): string[] {
		return strokes.map((s) => s.id);
	}

	function lasso(corners: [number, number][]): void {
		const first = corners[0]!;
		pen.penDown(sample(first[0], first[1]));
		for (const [x, y] of corners.slice(1)) pen.penRaw([sample(x, y)]);
		pen.penRaw([sample(first[0], first[1])]);
		pen.penUp();
	}

	it("selects the ink the loop encircles", () => {
		setTipMode("lasso");
		lasso([
			[150, 150],
			[250, 150],
			[250, 250],
			[150, 250],
		]);
		expect(controller.deleteSelection()).toBe(true);
		expect(ops).toEqual([{ type: "remove", path: "doc-1", strokes: [s1], indices: [0] }]);
		expect(stored()).toEqual([]);
	});

	it("cutSelection copies to the clipboard, then empties the selection", () => {
		clearInkClipboard();
		setTipMode("lasso");
		lasso([
			[150, 150],
			[250, 150],
			[250, 250],
			[150, 250],
		]);
		expect(controller.cutSelection()).toBe(1);
		expect(clipboardSize()).toBe(1);
		expect(stored()).toEqual([]);
		expect(controller.deleteSelection()).toBe(false);
		expect(ops).toEqual([{ type: "remove", path: "doc-1", strokes: [s1], indices: [0] }]);
	});

	it("cutSelection is a no-op with nothing lassoed", () => {
		clearInkClipboard();
		expect(controller.cutSelection()).toBe(0);
		expect(clipboardSize()).toBe(0);
		expect(ops).toEqual([]);
		expect(stored()).toEqual(["s1"]);
	});

	it("selects nothing when the loop encircles nothing", () => {
		setTipMode("lasso");
		lasso([
			[450, 450],
			[550, 450],
			[550, 550],
			[450, 550],
		]);
		expect(controller.deleteSelection()).toBe(false);
		expect(ops).toEqual([]);
		expect(stored()).toEqual(["s1"]);
	});

	it("a second loop elsewhere drops the first selection", () => {
		setTipMode("lasso");
		lasso([
			[150, 150],
			[250, 150],
			[250, 250],
			[150, 250],
		]);
		lasso([
			[450, 450],
			[550, 450],
			[550, 550],
			[450, 550],
		]);
		expect(controller.deleteSelection()).toBe(false);
		expect(stored()).toEqual(["s1"]);
	});

	it("dragging a selection moves it by the travel", () => {
		setTipMode("lasso");
		lasso([
			[150, 150],
			[250, 150],
			[250, 250],
			[150, 250],
		]);
		ops = [];
		pen.penDown(sample(205, 205));
		pen.penRaw([sample(215, 205)]);
		pen.penRaw([sample(225, 205)]);
		pen.penUp();
		const moves = ops.filter((op) => op.type === "move");
		expect(moves.length).toBeGreaterThan(0);
		const dx = moves.reduce((sum, op) => sum + (op as { dx: number }).dx, 0);
		const dy = moves.reduce((sum, op) => sum + (op as { dy: number }).dy, 0);
		expect(dx).toBeCloseTo(10, 6);
		expect(dy).toBeCloseTo(0, 6);
		for (const op of moves) expect((op as { strokeIds: string[] }).strokeIds).toEqual(["s1"]);
		expect(strokes[0]!.points.map((p) => p.x)).toEqual([110, 115, 120]);
		expect(strokes[0]!.bbox.x).toBeCloseTo(s1.bbox.x + 10, 6);
	});

	it("does not spend history or clear the selection during a live drag", () => {
		setTipMode("lasso");
		lasso([[150, 150], [250, 150], [250, 250], [150, 250]]);
		pen.penDown(sample(205, 205));
		pen.penRaw([sample(225, 205)]);
		pen.penUp();
		pen.penDown(sample(225, 205));
		pen.penRaw([sample(245, 205)]);
		flushFrame();
		const xDuring = strokes[0]!.points[0]!.x;
		const opsBefore = ops.length;
		const step = controller as unknown as { historyStep(redo: boolean): boolean };
		expect(step.historyStep(false)).toBe(false);
		expect(step.historyStep(true)).toBe(false);
		expect(ops).toHaveLength(opsBefore);
		expect(strokes[0]!.points[0]!.x).toBe(xDuring);
		pen.penUp();
		expect(step.historyStep(false)).toBe(true);
		expect(strokes[0]!.points[0]!.x).toBeCloseTo(xDuring - 10);
		expect(step.historyStep(true)).toBe(true);
		expect(strokes[0]!.points[0]!.x).toBeCloseTo(xDuring);
	});

	it("a bare tip inside the selection drags it", () => {
		setTipMode("lasso");
		lasso([
			[150, 150],
			[250, 150],
			[250, 250],
			[150, 250],
		]);
		ops = [];
		setTipMode("nib");
		pen.penDown(sample(205, 205));
		pen.penRaw([sample(225, 205)]);
		pen.penUp();
		const moves = ops.filter((op) => op.type === "move");
		expect(moves.length).toBeGreaterThan(0);
		const dx = moves.reduce((sum, op) => sum + (op as { dx: number }).dx, 0);
		expect(dx).toBeCloseTo(10, 6);
		expect(ops.some((op) => op.type === "add")).toBe(false);
		expect(stored()).toEqual(["s1"]);
	});

	it("the eraser still reaches ink inside a selection", () => {
		setTipMode("lasso");
		lasso([
			[150, 150],
			[250, 150],
			[250, 250],
			[150, 250],
		]);
		ops = [];
		setTipMode("eraser");
		pen.penDown(sample(205, 205));
		pen.penUp();
		expect(ops.some((op) => op.type === "move")).toBe(false);
		expect(stored()).toEqual([]);
	});

	it("a bare tip outside the selection still inks", () => {
		setTipMode("lasso");
		lasso([
			[150, 150],
			[250, 150],
			[250, 250],
			[150, 250],
		]);
		ops = [];
		setTipMode("nib");
		pen.penDown(sample(500, 500));
		pen.penRaw([sample(530, 530), sample(560, 560)]);
		pen.penUp();
		expect(ops.filter((op) => op.type === "add")).toHaveLength(1);
		expect(ops.some((op) => op.type === "move")).toBe(false);
	});

	it("a document switch mid-gesture leaves the pane able to sync again", () => {
		setTipMode("nib");
		pen.penDown(sample(200, 200));
		expect(controller.idle).toBe(false);
		controller.forgetHistory();
		expect(controller.idle).toBe(true);
	});

	it("dissolveSelection empties the selection directly", () => {
		setTipMode("lasso");
		lasso([
			[150, 150],
			[250, 150],
			[250, 250],
			[150, 250],
		]);
		controller.dissolveSelection();
		const priv = controller as unknown as { selected: string[] };
		expect(priv.selected).toEqual([]);
		expect(controller.deleteSelection()).toBe(false);
		expect(stored()).toEqual(["s1"]);
	});

	it("a tip-mode change away from lasso dissolves the selection (listener seam)", () => {
		setTipMode("lasso");
		lasso([
			[150, 150],
			[250, 150],
			[250, 250],
			[150, 250],
		]);
		setTipModeListener(() => {
			if (tipMode() !== "lasso") controller.dissolveSelection();
		});
		setTipMode("nib");
		expect(controller.deleteSelection()).toBe(false);
		expect(stored()).toEqual(["s1"]);
	});

	it("switching to lasso after a fresh lasso does not clear it", () => {
		setTipMode("lasso");
		lasso([
			[150, 150],
			[250, 150],
			[250, 250],
			[150, 250],
		]);
		setTipModeListener(() => {
			if (tipMode() !== "lasso") controller.dissolveSelection();
		});
		setTipMode("lasso");
		expect(controller.deleteSelection()).toBe(true);
		expect(stored()).toEqual([]);
	});
});

describe("PdfInkController, the rest of what went wrong", () => {
	let strokes: InkStroke[];
	let ops: InkOp[];
	let notices: string[];
	let docId: string | null;
	let modes: (string | undefined)[];
	let persists: string[];
	let controller: PdfInkController;
	let pen: { penDown(s: PenSample, ev?: unknown): void; penRaw(s: PenSample[]): void; penUp(): void };

	function probeTwoPages(scroller: unknown) {
		return {
			scroller,
			scaleFactor: SCALE,
			scaleSource: "test",
			pages: [
				{ pageNumber: 1, leftPx: 0, topPx: 0, widthPx: 600, heightPx: 800, hasCanvas: true },
				{ pageNumber: 2, leftPx: 0, topPx: 810, widthPx: 600, heightPx: 800, hasCanvas: true },
			],
		};
	}

	beforeEach(() => {
		resetTipModeForTest();
		strokes = [inkAt("s1")];
		ops = [];
		notices = [];
		modes = [];
		persists = [];
		docId = "doc-1";
		const scroller = {
			scrollLeft: 0,
			scrollTop: 0,
			classList: { add: () => {}, remove: () => {} },
			querySelector: () => null,
		};
		probe.current = probeTwoPages(scroller);
		const win = {
			devicePixelRatio: 1,
			clearTimeout: () => {},
			setTimeout: () => 0,
			cancelAnimationFrame: () => {}, requestAnimationFrame: () => 0,
		};
		controller = new PdfInkController(
			{} as HTMLElement,
			win as unknown as Window,
			(page) => strokes.filter((s) => (s.page ?? 1) === page),
			() => docId,
			() => strokes,
			(op, mode) => {
				ops.push(op);
				modes.push(mode);
				strokes = applyOp(strokes, op);
			},
			() => {},
			(message) => notices.push(message),
			(id) => persists.push(id)
		);
		pen = controller as unknown as typeof pen;
		(controller as unknown as { boundScroller: unknown }).boundScroller = scroller;
	});

	it("refuses to start before the document is identified, and says so once", () => {
		docId = null;
		pen.penDown(sample(200, 200));
		pen.penUp();
		pen.penDown(sample(210, 210));
		pen.penUp();
		expect(ops).toEqual([]);
		expect(notices).toHaveLength(1);
		expect(notices[0]).toContain("identifying");
	});

	it("starts drawing as soon as the document lands", () => {
		docId = null;
		pen.penDown(sample(200, 200));
		pen.penUp();
		docId = "doc-1";
		pen.penDown(sample(200, 200));
		pen.penRaw([sample(230, 230), sample(260, 260)]);
		pen.penUp();
		expect(ops.filter((op) => op.type === "add")).toHaveLength(1);
	});

	it("keeps a stroke on the page it started on when samples cross onto the next", () => {
		pen.penDown(sample(200, 700));
		pen.penRaw([sample(200, 900), sample(200, 1100)]);
		pen.penUp();
		const add = ops.find((op) => op.type === "add") as { strokes: InkStroke[] };
		expect(add).toBeDefined();
		expect(add.strokes[0]!.page).toBe(1);
	});

	it("stores the pen width in page units, at the reference scale", () => {
		pen.penDown(sample(200, 200));
		pen.penRaw([sample(230, 230), sample(260, 260)]);
		pen.penUp();
		const add = ops.find((op) => op.type === "add") as { strokes: InkStroke[] };
		expect(add.strokes[0]!.width).toBeCloseTo(
			DEFAULT_PEN.baseWidth / PDF_NIB_REFERENCE_SCALE,
			6
		);
	});

	it("indexes an erase's undo entry against the document, and its live op against the page", () => {
		strokes = [inkAt("s1"), inkAt("s2"), { ...inkAt("s3"), page: 2 }];
		setTipMode("eraser");
		pen.penDown(sample(200, 1010));
		pen.penUp();
		const replace = ops.find((op) => op.type === "replace") as {
			removed: InkStroke[];
			removedAt: number[];
		};
		expect(replace.removed.map((st) => st.id)).toEqual(["s3"]);
		expect(replace.removedAt, "the live op names the page's position").toEqual([0]);
		expect(modes[ops.indexOf(replace as InkOp)]).toBe("live-page");

		ops.length = 0;
		expect((controller as unknown as { historyStep(redo: boolean): boolean }).historyStep(false)).toBe(true);
		const undo = ops.find((op) => op.type === "replace") as { inserted: InkStroke[]; insertedAt: number[] };
		expect(undo.inserted.map((st) => st.id)).toEqual(["s3"]);
		expect(undo.insertedAt, "the undo entry names the document's position").toEqual([2]);
		expect(strokes.map((st) => st.id)).toContain("s3");
	});

	it("indexes a selection delete against the document too", () => {
		strokes = [inkAt("s1"), inkAt("s2"), { ...inkAt("s3"), page: 2 }];
		const priv = controller as unknown as { selected: string[]; selectionPage: number };
		priv.selected = ["s3"];
		priv.selectionPage = 2;
		expect(controller.deleteSelection()).toBe(true);
		const remove = ops.find((op) => op.type === "remove") as {
			strokes: InkStroke[];
			indices: number[];
		};
		expect(remove.strokes.map((st) => st.id)).toEqual(["s3"]);
		expect(remove.indices).toEqual([2]);
		expect(strokes.map((st) => st.id)).toEqual(["s1", "s2"]);
	});

	it("erases live and writes once, at pen-up", () => {
		setTipMode("eraser");
		pen.penDown(sample(200, 200));
		pen.penRaw([sample(205, 205), sample(210, 210), sample(215, 215)]);
		expect(persists).toEqual([]);
		pen.penUp();

		const replaces = modes.filter((m, i) => ops[i]!.type === "replace");
		expect(replaces.length).toBeGreaterThan(0);
		expect(replaces.every((m) => m === "live-page")).toBe(true);
		expect(persists).toEqual(["doc-1"]);
	});

	it("a finished stroke still writes immediately - it is not a live gesture", () => {
		pen.penDown(sample(200, 200));
		pen.penRaw([sample(230, 230), sample(260, 260)]);
		pen.penUp();
		const addAt = ops.findIndex((op) => op.type === "add");
		expect(addAt).toBeGreaterThanOrEqual(0);
		expect(modes[addAt]).toBe("commit");
	});

	it("an erase gesture that removed nothing writes nothing", () => {
		setTipMode("eraser");
		pen.penDown(sample(20, 20));
		pen.penRaw([sample(25, 25)]);
		pen.penUp();
		expect(ops.filter((op) => op.type === "replace")).toEqual([]);
		expect(persists).toEqual([]);
	});

	it("an interrupted gesture is written by unmount, not lost", () => {
		setTipMode("eraser");
		pen.penDown(sample(200, 200));
		pen.penRaw([sample(205, 205)]);
		expect(persists).toEqual([]);
		controller.unmount();
		expect(persists).toEqual(["doc-1"]);
	});

	it("records one history entry for a whole erase gesture, not one per sample", () => {
		setTipMode("eraser");
		pen.penDown(sample(200, 200));
		pen.penRaw([sample(205, 205), sample(210, 210), sample(215, 215)]);
		pen.penUp();
		const ring = controller as unknown as { history: { depth: { done: number } } };
		expect(ops.filter((op) => op.type === "replace").length).toBeGreaterThan(0);
		expect(ring.history.depth.done).toBe(1);
	});

	it("does not undo a prior action while a live erase is unfinished", () => {
		pen.penDown(sample(400, 400));
		pen.penRaw([sample(430, 430)]);
		pen.penUp();
		const added = strokes.find((s) => s.id !== "s1")!;
		setTipMode("eraser");
		pen.penDown(sample(200, 200));
		const opsBefore = ops.length;
		const step = controller as unknown as { historyStep(redo: boolean): boolean };
		expect(step.historyStep(false)).toBe(false);
		expect(step.historyStep(true)).toBe(false);
		expect(ops).toHaveLength(opsBefore);
		expect(strokes.some((s) => s.id === added.id)).toBe(true);
		pen.penUp();
		expect(step.historyStep(false)).toBe(true);
		expect(strokes.some((s) => s.id === "s1")).toBe(true);
	});

	describe("the wet layer is told the stroke started, and with which tool", () => {
		afterEach(() => {
			setInlineTool("pen");
			setInkShaping(true);
		});

		const wetState = () => controller as unknown as { wetBegun: boolean; wetFlat: boolean };

		it("reads the tool again on every pen-down", () => {
			setInlineTool("highlighter");
			pen.penDown(sample(200, 200));
			pen.penUp();
			expect(wetState().wetFlat).toBe(true);
			setInlineTool("pen");
			pen.penDown(sample(200, 200));
			pen.penUp();
			expect(wetState().wetFlat).toBe(false);
		});

		it("carries the pen's flatness, so the setting reaches the wet line", () => {
			setInkShaping(false);
			pen.penDown(sample(200, 200));
			pen.penRaw([sample(230, 230)]);
			expect(wetState().wetFlat).toBe(false);
			pen.penUp();
		});

		it("carries the highlighter's flatness on the same shared pair", () => {
			setInkShaping(false);
			setInlineTool("highlighter");
			pen.penDown(sample(200, 200));
			pen.penRaw([sample(230, 230)]);
			expect(wetState().wetFlat).toBe(true);
			pen.penUp();
		});
	});
});

describe("the contact draw is floored and the moving draw is not", () => {
	const LIVE_HW = 0.11;
	const CONTACT_HW = 5;

	function harness() {
		const scroller = {
			scrollLeft: 0,
			scrollTop: 0,
			classList: { add: () => {}, remove: () => {} },
			querySelector: () => null,
		};
		probe.current = {
			scroller,
			scaleFactor: SCALE,
			scaleSource: "test",
			pages: [
				{ pageNumber: 1, leftPx: 0, topPx: 0, widthPx: 600, heightPx: 800, hasCanvas: true },
			],
		};
		const win = {
			devicePixelRatio: 1,
			clearTimeout: () => {},
			setTimeout: () => 0,
			cancelAnimationFrame: () => {}, requestAnimationFrame: () => 0,
		};
		let strokes: InkStroke[] = [];
		const controller = new PdfInkController(
			{} as HTMLElement,
			win as unknown as Window,
			() => strokes,
			() => "doc-1",
			() => strokes,
			(op) => {
				strokes = applyOp(strokes, op);
			}
		);
		const asked: string[] = [];
		const widths: number[] = [];
		const pair = {
			wetCanvas: { setCssProps: () => {} },
			headCanvas: { setCssProps: () => {} },
			wet: {
				clear: () => {},
				clearStroke: () => {},
				shape: true,
				beginStroke: () => {},
				appendPoint: () => {},
				finishStroke: () => {},
				head: () => ({ from: { x: 0, y: 0 }, to: { x: 1, y: 1 }, pressure: 0.5 }),
				liveHalfWidth: () => {
					asked.push("live");
					return LIVE_HW;
				},
				contactHalfWidth: () => {
					asked.push("contact");
					return CONTACT_HW;
				},
				liveWidthPx: () => 1,
			},
			tail: {
				clear: () => {},
				clearAll: () => {},
				draw: () => {},
				drawHead: (
					_cam: unknown,
					_style: unknown,
					_from: unknown,
					_to: unknown,
					_pressure: number,
					hw: number
				) => {
					widths.push(hw);
				},
			},
		};
		const priv = controller as unknown as {
			pair: unknown;
			wetHostPage: number;
			pageSize: Map<number, { wPt: number; hPt: number }>;
		};
		priv.pageSize.set(1, { wPt: 300, hPt: 400 });
		priv.pair = pair;
		priv.wetHostPage = 1;
		const pen = controller as unknown as {
			penDown(s: PenSample): void;
			penRaw(s: PenSample[]): void;
			penUp(): void;
		};
		return { pen, asked, widths };
	}

	afterEach(() => {
		resetTipModeForTest();
	});

	it("asks for the floored width on the first sample and the live width after", () => {
		const { pen, asked, widths } = harness();
		pen.penDown(sample(200, 200));
		pen.penRaw([sample(230, 230)]);
		pen.penRaw([sample(260, 260)]);
		pen.penUp();
		expect(asked[0]).toBe("contact");
		expect(asked.slice(1)).not.toContain("contact");
		expect(asked.slice(1)).toContain("live");
		expect(widths[0]).toBe(CONTACT_HW);
		expect(widths.slice(1).every((w) => w === LIVE_HW)).toBe(true);
	});

	it("a tap that never moves is drawn once, at the floored width", () => {
		const { pen, asked, widths } = harness();
		pen.penDown(sample(200, 200));
		pen.penUp();
		expect(asked).toEqual(["contact"]);
		expect(widths).toEqual([CONTACT_HW]);
	});
});

describe("pdfPenWidth — the reticle and the stroke must agree", () => {
	const FIT_WIDTH_SCALE = 1.8692810457516338;
	const SCALES = [1, FIT_WIDTH_SCALE, 3, 5.6];

	it("stores one width in page units, whatever the page is scaled to", () => {
		expect(pdfPenWidth(DEFAULT_PEN.baseWidth, 1)).toBeCloseTo(
			DEFAULT_PEN.baseWidth / PDF_NIB_REFERENCE_SCALE,
			12
		);
		expect(pdfPenWidth).toHaveLength(2);
	});

	it("renders wider as the page is zoomed in, the way the text does", () => {
		for (const scale of SCALES) {
			const stored = pdfPenWidth(DEFAULT_PEN.baseWidth, 1);
			expect(stored * scale).toBeCloseTo(
				(DEFAULT_PEN.baseWidth * scale) / PDF_NIB_REFERENCE_SCALE,
				6
			);
		}
		const one = pdfPenWidth(DEFAULT_PEN.baseWidth, 1) * 1;
		const three = pdfPenWidth(DEFAULT_PEN.baseWidth, 1) * 3;
		expect(three).toBeCloseTo(one * 3, 6);
	});

	it("puts the nib within a tenth of note ink at an ordinary fit-width view", () => {
		const onScreen = pdfPenWidth(DEFAULT_PEN.baseWidth, 1) * FIT_WIDTH_SCALE;
		expect(Math.abs(onScreen - DEFAULT_PEN.baseWidth) / DEFAULT_PEN.baseWidth).toBeLessThan(0.1);
	});

	it("agrees with the reticle at every scale, above the dot's visibility floor", () => {
		for (const scale of SCALES) {
			const line = pdfPenWidth(DEFAULT_PEN.baseWidth, 1) * scale;
			const dot = Math.max(1.5, (pdfPenWidth(DEFAULT_PEN.baseWidth, 1) * scale) / 2) * 2;
			if (line >= 3) expect(dot).toBeCloseTo(line, 12);
			else expect(dot).toBe(3);
		}
	});

	it("carries the nib size multiplier through", () => {
		const stored = pdfPenWidth(DEFAULT_PEN.baseWidth, 2.5);
		expect(stored).toBeCloseTo((DEFAULT_PEN.baseWidth * 2.5) / PDF_NIB_REFERENCE_SCALE, 12);
		expect(stored * 2).toBeCloseTo((DEFAULT_PEN.baseWidth * 2.5 * 2) / PDF_NIB_REFERENCE_SCALE, 6);
	});
});

describe("a stroke weighs the same on the page at any zoom", () => {
	const FIT_WIDTH_SCALE = 1.8692810457516338;

	function strokeDrawnAt(scale: number): InkStroke {
		resetTipModeForTest();
		setInlineTool("pen");
		const ops: InkOp[] = [];
		const scroller = {
			scrollLeft: 0,
			scrollTop: 0,
			classList: { add: () => {}, remove: () => {} },
			querySelector: () => null,
		};
		probe.current = {
			scroller,
			scaleFactor: scale,
			scaleSource: "test",
			pages: [
				{
					pageNumber: 1,
					leftPx: 0,
					topPx: 0,
					widthPx: 320 * scale,
					heightPx: 420 * scale,
					hasCanvas: true,
				},
			],
		};
		const win = {
			devicePixelRatio: 1,
			clearTimeout: () => {},
			setTimeout: () => 0,
			cancelAnimationFrame: () => {}, requestAnimationFrame: () => 0,
		};
		const controller = new PdfInkController(
			{} as HTMLElement,
			win as unknown as Window,
			() => [],
			() => "doc-1",
			() => [],
			(op) => ops.push(op)
		);
		(controller as unknown as { boundScroller: unknown }).boundScroller = scroller;
		const pen = controller as unknown as {
			penDown(s: PenSample): void;
			penRaw(s: PenSample[]): void;
			penUp(): void;
		};
		pen.penDown(sample(100 * scale, 100 * scale));
		pen.penRaw([sample(115 * scale, 115 * scale), sample(130 * scale, 130 * scale)]);
		pen.penUp();
		const add = ops.find((op) => op.type === "add") as { strokes: InkStroke[] };
		expect(add).toBeDefined();
		return add.strokes[0]!;
	}

	it("stores the same width zoomed in as it does at fit-width", () => {
		const atFit = strokeDrawnAt(FIT_WIDTH_SCALE);
		const zoomedIn = strokeDrawnAt(FIT_WIDTH_SCALE * 2);
		expect(zoomedIn.width).toBeCloseTo(atFit.width, 12);
	});

	it("stores the nib width the reticle promised", () => {
		const stored = strokeDrawnAt(FIT_WIDTH_SCALE).width;
		expect(stored).toBeCloseTo(pdfPenWidth(DEFAULT_PEN.baseWidth, getInkSizeMult("pen")), 12);
	});
});

describe("pan and space on a pdf", () => {
	let ops: InkOp[];
	let notices: string[];
	let strokes: InkStroke[];
	let scroller: { scrollLeft: number; scrollTop: number };
	let pen: { penDown(s: PenSample, ev?: unknown): void; penRaw(s: PenSample[]): void; penUp(): void };

	beforeEach(() => {
		resetTipModeForTest();
		ops = [];
		notices = [];
		strokes = [];
		const sc = {
			scrollLeft: 500,
			scrollTop: 500,
			classList: { add: () => {}, remove: () => {} },
			querySelector: () => null,
		};
		scroller = sc;
		probe.current = {
			scroller: sc,
			scaleFactor: SCALE,
			scaleSource: "test",
			pages: [{ pageNumber: 1, leftPx: 0, topPx: 0, widthPx: 600, heightPx: 800, hasCanvas: true }],
		};
		const win = {
			devicePixelRatio: 1,
			clearTimeout: () => {},
			setTimeout: () => 0,
			cancelAnimationFrame: () => {}, requestAnimationFrame: () => 0,
		};
		const controller = new PdfInkController(
			{} as HTMLElement,
			win as unknown as Window,
			(page) => strokes.filter((st) => (st.page ?? 1) === page),
			() => "doc-1",
			() => strokes,
			(op) => ops.push(op),
			() => {},
			(message) => notices.push(message)
		);
		pen = controller as unknown as typeof pen;
		(controller as unknown as { boundScroller: unknown }).boundScroller = sc;
	});

	it("pan drags the scroller and never inks", () => {
		setTipMode("pan");
		pen.penDown(sample(200, 200));
		pen.penRaw([sample(210, 190)]);
		pen.penRaw([sample(230, 170)]);
		pen.penUp();
		expect(scroller.scrollLeft).toBe(470);
		expect(scroller.scrollTop).toBe(530);
		expect(ops).toEqual([]);
	});

	it("space with nothing below the line says so and moves nothing", () => {
		setTipMode("space");
		pen.penDown(sample(200, 200));
		pen.penRaw([sample(200, 260)]);
		pen.penUp();
		expect(ops).toEqual([]);
		expect(notices.some((n) => n.includes("below the line"))).toBe(true);
	});

	it("space shoves the rows below the divider, and only those", () => {
		const pts = [100, 105, 110].map((v, i) => ({ x: v, y: 348 + i * 2, pressure: 0.5, t: i * 8 }));
		strokes = [
			{
				id: "s1",
				tool: "pen",
				color: "#000000",
				width: 2,
				points: pts,
				bbox: computeBBox(pts, 4),
				createdAt: 0,
				page: 1,
			},
		];
		setTipMode("space");
		pen.penDown(sample(200, 100));
		pen.penRaw([sample(200, 140)]);
		pen.penUp();
		const moves = ops.filter((op) => op.type === "move");
		expect(moves.length).toBeGreaterThan(0);
		const dy = moves.reduce((sum, op) => sum + (op as { dy: number }).dy, 0);
		const dx = moves.reduce((sum, op) => sum + (op as { dx: number }).dx, 0);
		expect(dy).toBeCloseTo(20, 6);
		expect(dx).toBe(0);
		for (const op of moves) expect((op as { strokeIds: string[] }).strokeIds).toEqual(["s1"]);
	});

	it("a live space gesture holds the pane against the reload poll", () => {
		const pts = [100, 105, 110].map((v, i) => ({ x: v, y: 348 + i * 2, pressure: 0.5, t: i * 8 }));
		strokes = [
			{
				id: "s1",
				tool: "pen",
				color: "#000000",
				width: 2,
				points: pts,
				bbox: computeBBox(pts, 4),
				createdAt: 0,
				page: 1,
			},
		];
		setTipMode("space");
		const c = pen as unknown as { idle: boolean; forgetHistory(): void };
		pen.penDown(sample(200, 100));
		expect(c.idle).toBe(false);
		c.forgetHistory();
		expect(c.idle).toBe(true);
	});

	it("the nib still inks once pan is left", () => {
		setTipMode("pan");
		pen.penDown(sample(200, 200));
		pen.penUp();
		setTipMode("nib");
		pen.penDown(sample(200, 200));
		pen.penRaw([sample(230, 200)]);
		pen.penUp();
		expect(ops.some((op) => op.type === "add")).toBe(true);
	});

	it("erase with no ink on the page says so and erases nothing", () => {
		setTipMode("eraser");
		pen.penDown(sample(200, 200));
		pen.penRaw([sample(210, 210)]);
		pen.penUp();
		expect(ops).toEqual([]);
		expect(notices).toEqual(["Handwriting: no ink on the page to erase"]);
	});

	it("erase with ink present on the page does not nag, even though this gesture never reaches it", () => {
		strokes = [inkAt("s1")];
		setTipMode("eraser");
		pen.penDown(sample(200, 200));
		pen.penRaw([sample(210, 210)]);
		pen.penUp();
		expect(notices).toEqual([]);
	});

	it("lasso with no ink on the page says so and selects nothing", () => {
		setTipMode("lasso");
		pen.penDown(sample(200, 200));
		pen.penRaw([sample(260, 200)]);
		pen.penRaw([sample(260, 260)]);
		pen.penRaw([sample(200, 260)]);
		pen.penUp();
		expect(notices).toEqual(["Handwriting: no ink on the page to select"]);
	});

	it("lasso with ink present on the page does not nag, even when the loop misses it", () => {
		strokes = [inkAt("s1")];
		setTipMode("lasso");
		pen.penDown(sample(200, 200));
		pen.penRaw([sample(260, 200)]);
		pen.penRaw([sample(260, 260)]);
		pen.penRaw([sample(200, 260)]);
		pen.penUp();
		expect(notices).toEqual([]);
	});
});

describe("PDF empty-page notice fires once per page, not once per contact", () => {
	let ops: InkOp[];
	let notices: string[];
	let strokes: InkStroke[];
	let documentId: string | null;
	let pen: { penDown(s: PenSample, ev?: unknown): void; penRaw(s: PenSample[]): void; penUp(): void };
	let controller: PdfInkController;

	beforeEach(() => {
		resetTipModeForTest();
		ops = [];
		notices = [];
		strokes = [];
		documentId = "doc-1";
		const sc = { scrollLeft: 0, scrollTop: 0, classList: { add: () => {}, remove: () => {} }, querySelector: () => null };
		probe.current = {
			scroller: sc,
			scaleFactor: SCALE,
			scaleSource: "test",
			pages: [
				{ pageNumber: 3, leftPx: 0, topPx: 0, widthPx: 600, heightPx: 800, hasCanvas: true },
				{ pageNumber: 4, leftPx: 0, topPx: 800, widthPx: 600, heightPx: 800, hasCanvas: true },
			],
		};
		const win = { devicePixelRatio: 1, clearTimeout: () => {}, setTimeout: () => 0, cancelAnimationFrame: () => {}, requestAnimationFrame: () => 0 };
		controller = new PdfInkController(
			{} as HTMLElement,
			win as unknown as Window,
			(page) => strokes.filter((st) => (st.page ?? 1) === page),
			() => documentId,
			() => strokes,
			(op) => ops.push(op),
			() => {},
			(message) => notices.push(message)
		);
		pen = controller as unknown as typeof pen;
		(controller as unknown as { boundScroller: unknown }).boundScroller = sc;
	});

	const eraseAt = (y: number) => { setTipMode("eraser"); pen.penDown(sample(200, y)); pen.penRaw([sample(210, y + 10)]); pen.penUp(); };

	it("three erase gestures on an empty page produce ONE notify, not three", () => {
		eraseAt(200); eraseAt(200); eraseAt(200);
		expect(notices).toEqual(["Handwriting: no ink on the page to erase"]);
	});

	it("a different empty page gets its own notify - per-page, not per-file", () => {
		eraseAt(200);
		eraseAt(1000);
		expect(notices).toEqual(["Handwriting: no ink on the page to erase", "Handwriting: no ink on the page to erase"]);
	});

	it("ink arriving on a claimed page re-arms it; ink leaving again does not re-notify until it is claimed again", () => {
		eraseAt(200);
		strokes = [{ ...inkAt("s1"), page: 3 }];
		eraseAt(200);
		expect(notices).toEqual(["Handwriting: no ink on the page to erase"]);
		strokes = [];
		eraseAt(200);
		expect(notices).toEqual(["Handwriting: no ink on the page to erase", "Handwriting: no ink on the page to erase"]);
	});

	it("refresh() with no claimed pages does no per-page stroke filtering at all", () => {
		let strokesCalls = 0;
		const spiedController = new PdfInkController(
			{} as HTMLElement,
			{ devicePixelRatio: 1, clearTimeout: () => {}, setTimeout: () => 0, cancelAnimationFrame: () => {}, requestAnimationFrame: () => 0 } as unknown as Window,
			(page) => { strokesCalls++; return strokes.filter((st) => (st.page ?? 1) === page); },
			() => documentId,
			() => strokes,
			(op) => ops.push(op),
			() => {},
			(message) => notices.push(message)
		);
		strokesCalls = 0;
		spiedController.refresh();
		expect(strokesCalls).toBe(0);
	});

	it("refresh() (ink changed with no gesture) re-arms a claimed page too, not only a gesture start", () => {
		eraseAt(200);
		strokes = [{ ...inkAt("s1"), page: 3 }];
		controller.refresh();
		strokes = [];
		eraseAt(200);
		expect(notices).toEqual(["Handwriting: no ink on the page to erase", "Handwriting: no ink on the page to erase"]);
	});

	it("unmount (the note surface's file-switch/teardown site) forgets every page", () => {
		eraseAt(200);
		expect(notices).toEqual(["Handwriting: no ink on the page to erase"]);
		controller.unmount();
		eraseAt(200);
		expect(notices).toEqual(["Handwriting: no ink on the page to erase", "Handwriting: no ink on the page to erase"]);
	});

	it("lasso on an empty page also fires once per page, same gate", () => {
		const lassoAt = (y: number) => { setTipMode("lasso"); pen.penDown(sample(200, y)); pen.penRaw([sample(260, y)]); pen.penRaw([sample(260, y + 60)]); pen.penRaw([sample(200, y + 60)]); pen.penUp(); };
		lassoAt(200); lassoAt(200);
		expect(notices).toEqual(["Handwriting: no ink on the page to select"]);
	});

	it("sayIfPageEmpty never speaks or records for a null document id (contract, not gesture-reachable today)", () => {
		documentId = null;
		(controller as unknown as { sayIfPageEmpty(page: number, kind: "erase" | "select"): void }).sayIfPageEmpty(3, "erase");
		(controller as unknown as { sayIfPageEmpty(page: number, kind: "erase" | "select"): void }).sayIfPageEmpty(3, "erase");
		expect(notices).toEqual([]);
		documentId = "doc-1";
		(controller as unknown as { sayIfPageEmpty(page: number, kind: "erase" | "select"): void }).sayIfPageEmpty(3, "erase");
		expect(notices).toEqual(["Handwriting: no ink on the page to erase"]);
	});
});

describe("the scale a pointer sample is converted with", () => {
	it("comes from the box when the page has been measured", () => {
		expect(pointerScale(2145, 612, 1.87)).toBeCloseTo(3.5049, 4);
	});

	it("agrees with the viewer once it has settled", () => {
		expect(pointerScale(612 * 1.87, 612, 1.87)).toBeCloseTo(1.87, 10);
	});

	it("falls back to the viewer for a page nobody has painted", () => {
		expect(pointerScale(2145, 0, 1.87)).toBe(1.87);
	});

	it("falls back rather than dividing by a box with no width", () => {
		expect(pointerScale(0, 612, 1.87)).toBe(1.87);
		expect(Number.isFinite(pointerScale(0, 0, 1.87))).toBe(true);
	});
});

describe("PDF destructive gestures while the sidecar is unknown", () => {
	function rig(read: () => Promise<ParseResult>) {
		resetTipModeForTest();
		const notices: string[] = [];
		const saved: string[][] = [];
		const store = new PdfInkStore();
		store.attachHost({
			load: read,
			schedule: (_id, data) => void saved.push(data.strokes.map((s) => s.id)),
			notice: (message) => notices.push(message),
		});
		const scroller = { scrollLeft: 0, scrollTop: 0, classList: { add: () => {}, remove: () => {} }, querySelector: () => null };
		probe.current = {
			scroller, scaleFactor: SCALE, scaleSource: "test",
			pages: [{ pageNumber: 1, leftPx: 0, topPx: 0, widthPx: 600, heightPx: 800, hasCanvas: true }],
		};
		const win = { devicePixelRatio: 1, clearTimeout: () => {}, setTimeout: () => 0, cancelAnimationFrame: () => {}, requestAnimationFrame: () => 0 };
		const controller = new (PdfInkController as unknown as new (...args: any[]) => PdfInkController)(
			{} as HTMLElement, win as unknown as Window,
			(page: number) => store.strokesOnPage("doc-1", page), () => "doc-1", () => store.strokes("doc-1"),
			(op: InkOp, mode?: string) => {
				if (mode === "live-page") store.applyLivePage("doc-1", op);
				else store.replaceAll("doc-1", applyOp(store.strokes("doc-1"), op));
			},
			() => {}, (message: string) => notices.push(message), (id: string) => store.save(id),
			() => false, () => "darken", () => store.inkReady("doc-1")
		);
		(controller as unknown as { boundScroller: unknown }).boundScroller = scroller;
		const pen = controller as unknown as { penDown(s: PenSample): void; penRaw(s: PenSample[]): void; penUp(): void };
		return { store, controller, pen, notices, saved };
	}

	it("refuses an erase before the first read and makes the later erase undoable", async () => {
		let finish!: (result: ParseResult) => void;
		const pending = new Promise<ParseResult>((resolve) => { finish = resolve; });
		const { store, controller, pen, notices, saved } = rig(() => pending);
		const loading = store.ensureLoaded("doc-1");
		setTipMode("eraser");
		pen.penDown(sample(200, 200));
		pen.penDown(sample(200, 200));
		expect(controller.idle).toBe(true);
		expect(notices).not.toContain("Handwriting: no ink on the page to erase");
		expect(notices.filter((message) => message.includes("not ready"))).toHaveLength(1);
		finish({ data: { ...emptyPage("doc-1"), surface: "pdf", strokes: [inkAt("saved"), { ...inkAt("other-page"), page: 2 }] }, recovered: false });
		await loading;
		pen.penRaw([sample(210, 210)]);
		pen.penUp();
		expect(store.strokes("doc-1").map((s) => s.id)).toEqual(["saved", "other-page"]);
		expect(saved).toEqual([]);
		pen.penDown(sample(200, 200));
		pen.penUp();
		expect(store.strokes("doc-1").map((s) => s.id)).toEqual(["other-page"]);
		const step = controller as unknown as { historyStep(redo: boolean): boolean };
		expect(step.historyStep(false)).toBe(true);
		expect(store.strokes("doc-1").map((s) => s.id)).toEqual(["saved", "other-page"]);
		expect(step.historyStep(true)).toBe(true);
		expect(store.strokes("doc-1").map((s) => s.id)).toEqual(["other-page"]);
	});

	it("keeps a damaged or pending lasso silent and does not spend the later empty-page notice", async () => {
		const bad: ParseResult = { data: emptyPage("doc-1"), recovered: true, damaged: true };
		const answers = [bad, { data: { ...emptyPage("doc-1"), surface: "pdf" as const }, recovered: false }];
		const { store, pen, notices } = rig(async () => answers.shift()!);
		setTipMode("lasso");
		const loading = store.ensureLoaded("doc-1");
		pen.penDown(sample(200, 200));
		pen.penUp();
		await loading;
		pen.penDown(sample(200, 200));
		pen.penUp();
		expect(notices).not.toContain("Handwriting: no ink on the page to select");
		await store.ensureLoaded("doc-1");
		pen.penDown(sample(200, 200));
		pen.penUp();
		expect(notices).toContain("Handwriting: no ink on the page to select");
	});
});

describe("PDF page rotation changes while a pane stays open", () => {
	function rig(widthPx: number, heightPx: number) {
		resetTipModeForTest();
		const notices: string[] = [];
		const ops: InkOp[] = [];
		const scroller = { scrollLeft: 0, scrollTop: 0, classList: { add: () => {}, remove: () => {} }, querySelector: () => null };
		probe.current = {
			scroller, scaleFactor: 1, scaleSource: "test",
			pages: [{ pageNumber: 1, leftPx: 0, topPx: 0, widthPx, heightPx, hasCanvas: true }],
		};
		const win = { devicePixelRatio: 1, clearTimeout: () => {}, setTimeout: () => 0, cancelAnimationFrame: () => {}, requestAnimationFrame: () => 0 };
		const controller = new PdfInkController(
			{} as HTMLElement, win as unknown as Window, () => [], () => "doc-1", () => [],
			(op) => ops.push(op), () => {}, (message) => notices.push(message)
		);
		(controller as unknown as { boundScroller: unknown }).boundScroller = scroller;
		const measure = (page: number, w: number, h: number, scale: number) =>
			(controller as unknown as { pageWidthPt(p: number, w: number, h: number, s: number): number })
				.pageWidthPt(page, w, h, scale);
		const pen = controller as unknown as { penDown(s: PenSample): void; penRaw(s: PenSample[]): void; penUp(): void };
		return { controller, measure, pen, notices, ops };
	}

	it("does not call a near-square page rotated when zoom rounds its sides to a tie", () => {
		const { controller, measure, pen, ops } = rig(301, 300);
		measure(1, 301, 300, 1);
		measure(1, 150, 150, 0.5);
		measure(1, 150, 151, 0.5);
		expect(controller.isRotated(1)).toBe(false);
		pen.penDown(sample(100, 100));
		pen.penRaw([sample(120, 120)]);
		pen.penUp();
		expect(ops.some((op) => op.type === "add")).toBe(true);
	});

	it("refuses a truly rotated page with a notice, then admits it after restoration", () => {
		const { controller, measure, pen, notices, ops } = rig(300, 400);
		measure(1, 300, 400, 1);
		measure(2, 500, 700, 1);
		measure(1, 400, 300, 1);
		expect(controller.isRotated(1)).toBe(true);
		expect(controller.isRotated(2)).toBe(false);
		pen.penDown(sample(100, 100));
		pen.penDown(sample(100, 100));
		expect(ops).toEqual([]);
		expect(notices).toHaveLength(1);
		expect(notices[0]).toContain("rotated");
		measure(1, 300, 400, 1);
		expect(controller.isRotated(1)).toBe(false);
		pen.penDown(sample(100, 100));
		pen.penRaw([sample(120, 120)]);
		pen.penUp();
		expect(ops.some((op) => op.type === "add")).toBe(true);
	});
});

describe("PdfInkController pen reticle", () => {
	let controller: PdfInkController;
	let priv: {
		showCursor(sample: PenSample, pointerType?: string): void;
		hideCursor(): void;
		refreshStrip(): void;
	};
	let cursorEl: {
		setAttribute(): void;
		remove(): void;
		classList: { toggle(): void; add(): void; remove(): void };
		setCssStyles(styles: Record<string, unknown>): void;
		parentElement: unknown;
	} | null;
	let cursorStyle: Record<string, unknown>;
	let setTimeoutSpy: ReturnType<typeof vi.fn>;
	let clearTimeoutSpy: ReturnType<typeof vi.fn>;

	beforeEach(() => {
		resetTipModeForTest();
		cursorEl = null;
		cursorStyle = {};
		const scroller = {
			scrollLeft: 0,
			scrollTop: 0,
			classList: { add: () => {}, remove: () => {} },
			querySelector: () => null,
			setCssStyles: () => {},
			createDiv: cursorChildren(() => {
				cursorEl = {
					setAttribute: () => {},
					remove: () => {},
					classList: { toggle: () => {}, add: () => {}, remove: () => {} },
					setCssStyles: (styles: Record<string, unknown>) => {
						Object.assign(cursorStyle, styles);
					},
					parentElement: scroller,
				};
				return cursorEl;
			}),
		};
		probe.current = {
			scroller,
			scaleFactor: SCALE,
			scaleSource: "test",
			pages: [
				{ pageNumber: 1, leftPx: 0, topPx: 0, widthPx: 600, heightPx: 800, hasCanvas: true },
			],
		};
		setTimeoutSpy = vi.fn(() => 1);
		clearTimeoutSpy = vi.fn();
		const win = {
			devicePixelRatio: 1,
			clearTimeout: clearTimeoutSpy,
			setTimeout: setTimeoutSpy,
			cancelAnimationFrame: () => {}, requestAnimationFrame: () => 0,
			getComputedStyle: () => ({ position: "relative" }),
		};
		controller = new PdfInkController(
			{} as HTMLElement,
			win as unknown as Window,
			() => [],
			() => "doc-1",
			() => [],
			() => {}
		);
		priv = controller as unknown as typeof priv;
	});

	afterEach(() => {
		setPenReticle(true);
	});

	it("flag off: a hover paints no cursor and arms no timer", () => {
		setPenReticle(false);
		priv.showCursor(sample(10, 10), "pen");
		expect(cursorEl).toBeNull();
		expect(setTimeoutSpy).not.toHaveBeenCalled();
	});

	it("flag on: a hover is unchanged - dot painted, hide timer armed", () => {
		setPenReticle(true);
		priv.showCursor(sample(10, 10), "pen");
		expect(cursorEl).not.toBeNull();
		expect(cursorStyle.display).toBe("block");
		expect(setTimeoutSpy).toHaveBeenCalledTimes(1);
	});

	it("flag turned off while a dot is showing: refreshStrip hides it", () => {
		setPenReticle(true);
		priv.showCursor(sample(10, 10), "pen");
		expect(cursorStyle.display).toBe("block");
		setPenReticle(false);
		priv.refreshStrip();
		expect(cursorStyle.display).toBe("none");
		expect(clearTimeoutSpy).toHaveBeenCalledTimes(1);
	});
});

describe("PdfInkController pen reticle - mode-specific looks", () => {
	let controller: PdfInkController;
	let priv: { showCursor(sample: PenSample, pointerType?: string): void };
	let cursorClasses: Set<string>;
	let cursorStyle: Record<string, unknown>;

	beforeEach(() => {
		resetTipModeForTest();
		setPenReticle(true);
		cursorClasses = new Set();
		cursorStyle = {};
		const scroller = {
			scrollLeft: 0,
			scrollTop: 0,
			classList: { add: () => {}, remove: () => {} },
			querySelector: () => null,
			setCssStyles: () => {},
			createDiv: cursorChildren(() => ({
				setAttribute: () => {},
				remove: () => {},
				classList: {
					add: (...cls: string[]) => cls.forEach((c) => cursorClasses.add(c)),
					remove: (...cls: string[]) => cls.forEach((c) => cursorClasses.delete(c)),
					toggle: (cls: string, on?: boolean) => {
						const next = on ?? !cursorClasses.has(cls);
						if (next) cursorClasses.add(cls);
						else cursorClasses.delete(cls);
					},
				},
				setCssStyles: (styles: Record<string, unknown>) => {
					Object.assign(cursorStyle, styles);
				},
				parentElement: scroller,
			})),
		};
		probe.current = {
			scroller,
			scaleFactor: SCALE,
			scaleSource: "test",
			pages: [
				{ pageNumber: 1, leftPx: 0, topPx: 0, widthPx: 600, heightPx: 800, hasCanvas: true },
			],
		};
		const win = {
			devicePixelRatio: 1,
			clearTimeout: () => {},
			setTimeout: () => 1,
			cancelAnimationFrame: () => {}, requestAnimationFrame: () => 0,
			getComputedStyle: () => ({ position: "relative" }),
		};
		controller = new PdfInkController(
			{} as HTMLElement,
			win as unknown as Window,
			() => [],
			() => "doc-1",
			() => [],
			() => {}
		);
		priv = controller as unknown as typeof priv;
	});

	afterEach(() => {
		setPenReticle(true);
	});

	it("nib: no ring, no pan ring, no space rule", () => {
		setTipMode("nib");
		priv.showCursor(sample(10, 10), "pen");
		expect(cursorClasses.has("handwriting-pdf-cursor-ring")).toBe(false);
		expect(cursorClasses.has("handwriting-pdf-cursor-pan")).toBe(false);
		expect(cursorClasses.has("handwriting-pdf-cursor-space")).toBe(false);
	});

	it("lasso: a dashed ring at the fixed 9px radius, not the nib width", () => {
		setTipMode("lasso");
		priv.showCursor(sample(10, 10), "pen");
		expect(cursorClasses.has("handwriting-pdf-cursor-ring")).toBe(true);
		expect(cursorClasses.has("handwriting-pdf-cursor-pan")).toBe(false);
		expect(cursorStyle.width).toBe("18px");
		expect(cursorStyle.height).toBe("18px");
	});

	it("pan: the one solid ring, at the fixed 11px radius", () => {
		setTipMode("pan");
		priv.showCursor(sample(10, 10), "pen");
		expect(cursorClasses.has("handwriting-pdf-cursor-pan")).toBe(true);
		expect(cursorClasses.has("handwriting-pdf-cursor-ring")).toBe(false);
		expect(cursorStyle.width).toBe("22px");
		expect(cursorStyle.height).toBe("22px");
	});

	it("space: a dashed rule, not a ring - zero height, fixed 48px width", () => {
		setTipMode("space");
		priv.showCursor(sample(10, 10), "pen");
		expect(cursorClasses.has("handwriting-pdf-cursor-space")).toBe(true);
		expect(cursorClasses.has("handwriting-pdf-cursor-ring")).toBe(false);
		expect(cursorClasses.has("handwriting-pdf-cursor-pan")).toBe(false);
		expect(cursorStyle.width).toBe("48px");
		expect(cursorStyle.height).toBe("0px");
	});

	it("nib: the dot grows with the zoom, because the ink it promises does", () => {
		setTipMode("nib");
		setInlineTool("pen");
		(probe.current as { scaleFactor: number }).scaleFactor = 4;
		priv.showCursor(sample(10, 10), "pen");
		const ink = pdfPenWidth(DEFAULT_PEN.baseWidth, getInkSizeMult("pen")) * 4;
		expect(parseFloat(String(cursorStyle.width))).toBeCloseTo(ink, 6);
		expect(parseFloat(String(cursorStyle.height))).toBeCloseTo(ink, 6);
	});

	it("eraser still reads its true erase radius, unaffected by the new branches", () => {
		setTipMode("eraser");
		priv.showCursor(sample(10, 10), "pen");
		expect(cursorClasses.has("handwriting-pdf-cursor-ring")).toBe(true);
		const r = getEraserRadiusPx();
		expect(cursorStyle.width).toBe(`${r * 2}px`);
	});
});

describe("PdfInkController pen reticle - stays alive through lasso and space, and stands down for a pan", () => {
	let controller: PdfInkController;
	let pen: {
		showCursor(s: PenSample, pointerType?: string): void;
		penDown(s: PenSample, ev?: unknown): void;
		penRaw(s: PenSample[]): void;
		penUp(): void;
	};
	let strokes: InkStroke[];
	let cursorStyle: Record<string, unknown>;
	let setTimeoutSpy: ReturnType<typeof vi.fn>;
	let clearTimeoutSpy: ReturnType<typeof vi.fn>;
	let scrollerClasses: Set<string>;

	beforeEach(() => {
		resetTipModeForTest();
		setPenReticle(true);
		strokes = [];
		cursorStyle = { display: "none" };
		scrollerClasses = new Set<string>();
		const scroller = {
			scrollLeft: 0,
			scrollTop: 0,
			classList: {
				add: (c: string) => scrollerClasses.add(c),
				remove: (c: string) => scrollerClasses.delete(c),
			},
			querySelector: () => null,
			setCssStyles: () => {},
			createDiv: cursorChildren(() => ({
				setAttribute: () => {},
				remove: () => {},
				classList: { add: () => {}, remove: () => {}, toggle: () => {} },
				setCssStyles: (styles: Record<string, unknown>) => {
					Object.assign(cursorStyle, styles);
				},
				parentElement: scroller,
			})),
		};
		probe.current = {
			scroller,
			scaleFactor: SCALE,
			scaleSource: "test",
			pages: [
				{ pageNumber: 1, leftPx: 0, topPx: 0, widthPx: 600, heightPx: 800, hasCanvas: true },
			],
		};
		setTimeoutSpy = vi.fn(() => 1);
		clearTimeoutSpy = vi.fn();
		const win = {
			devicePixelRatio: 1,
			clearTimeout: clearTimeoutSpy,
			setTimeout: setTimeoutSpy,
			cancelAnimationFrame: () => {}, requestAnimationFrame: () => 0,
			getComputedStyle: () => ({ position: "relative" }),
		};
		controller = new PdfInkController(
			{} as HTMLElement,
			win as unknown as Window,
			(page) => strokes.filter((st) => (st.page ?? 1) === page),
			() => "doc-1",
			() => strokes,
			() => {}
		);
		pen = controller as unknown as typeof pen;
		(controller as unknown as { boundScroller: unknown }).boundScroller = scroller;
	});

	afterEach(() => {
		setPenReticle(true);
	});

	it("pan: pen-down puts the reticle away for the grabbing hand, and every batch leaves it away", () => {
		pen.showCursor(sample(10, 10), "pen");
		expect(cursorStyle.display).toBe("block");
		expect(scrollerClasses.has("handwriting-pdf-hover")).toBe(true);
		setTimeoutSpy.mockClear();
		setTipMode("pan");

		pen.penDown(sample(200, 200));
		expect(cursorStyle.display, "the pan kept a ring for a tip that is not marking").toBe(
			"none"
		);
		expect(
			scrollerClasses.has("handwriting-pdf-pan-drag"),
			"the drag hid the reticle and put no cursor in its place"
		).toBe(true);
		expect(
			scrollerClasses.has("handwriting-pdf-hover"),
			"`cursor: none` was left on the viewer under the grabbing hand"
		).toBe(false);
		expect(
			setTimeoutSpy,
			"a watchdog was armed for a reticle that is not on screen"
		).not.toHaveBeenCalled();

		pen.penRaw([sample(210, 190)]);
		pen.penRaw([sample(230, 170)]);
		expect(cursorStyle.display, "a raw batch brought the ring back").toBe("none");
		expect(scrollerClasses.has("handwriting-pdf-pan-drag")).toBe(true);
		expect(setTimeoutSpy, "a raw batch re-armed the reticle watchdog").not.toHaveBeenCalled();

		pen.penUp();
		expect(
			scrollerClasses.has("handwriting-pdf-pan-drag"),
			"the grabbing hand outlived the drag"
		).toBe(false);
		expect(cursorStyle.display).toBe("none");
	});

	it("pan: nothing can paint the ring mid-drag, not even a direct showCursor", () => {
		pen.showCursor(sample(10, 10), "pen");
		setTipMode("pan");
		pen.penDown(sample(200, 200));
		expect(cursorStyle.display).toBe("none");

		pen.showCursor(sample(300, 300), "pen");

		expect(cursorStyle.display, "a direct call painted a ring mid-pan").toBe("none");
		expect(
			scrollerClasses.has("handwriting-pdf-pan-drag"),
			"the gate took the grabbing hand away mid-drag"
		).toBe(true);
		expect(
			scrollerClasses.has("handwriting-pdf-hover"),
			"the gate put `cursor: none` back over a hidden reticle"
		).toBe(false);
	});

	it("pan: the ring comes back on the next hover once the drag is over", () => {
		pen.showCursor(sample(10, 10), "pen");
		setTipMode("pan");
		pen.penDown(sample(200, 200));
		pen.penRaw([sample(210, 190)]);
		pen.penUp();

		pen.showCursor(sample(40, 40), "pen");

		expect(cursorStyle.display, "the pan tip lost its hover ring for good").toBe("block");
		expect(scrollerClasses.has("handwriting-pdf-pan-drag")).toBe(false);
		expect(scrollerClasses.has("handwriting-pdf-hover")).toBe(true);
	});

	it("lasso: a fresh loop's pen-down and its raw batch each re-arm the watchdog", () => {
		pen.showCursor(sample(10, 10), "pen");
		setTimeoutSpy.mockClear();
		setTipMode("lasso");
		pen.penDown(sample(200, 200));
		expect(setTimeoutSpy, "pen-down did not refresh the reticle").toHaveBeenCalledTimes(1);
		pen.penRaw([sample(210, 210)]);
		expect(setTimeoutSpy, "the raw batch did not refresh the reticle").toHaveBeenCalledTimes(2);
		expect(cursorStyle.display).toBe("block");
		pen.penUp();
		expect(cursorStyle.display, "pen-up left the reticle up instead of hiding it").toBe("none");
	});

	it("space: pen-down and the next raw batch each re-arm the watchdog", () => {
		const pts = [100, 105, 110].map((v, i) => ({ x: v, y: 200 + i * 2, pressure: 0.5, t: i * 8 }));
		strokes = [
			{
				id: "s1",
				tool: "pen",
				color: "#000000",
				width: 2,
				points: pts,
				bbox: computeBBox(pts, 4),
				createdAt: 0,
				page: 1,
			},
		];
		pen.showCursor(sample(10, 10), "pen");
		setTimeoutSpy.mockClear();
		setTipMode("space");
		pen.penDown(sample(200, 100));
		expect(setTimeoutSpy, "pen-down did not refresh the reticle").toHaveBeenCalledTimes(1);
		expect(cursorStyle.display).toBe("block");
		pen.penRaw([sample(200, 140)]);
		expect(setTimeoutSpy, "the raw batch did not refresh the reticle").toHaveBeenCalledTimes(2);
		expect(cursorStyle.display).toBe("block");
		pen.penUp();
		expect(cursorStyle.display, "pen-up left the reticle up instead of hiding it").toBe("none");
	});
});

describe("PdfInkController strip dispatch", () => {
	let strokes: InkStroke[];
	let ops: InkOp[];
	let notices: string[];
	let execs: string[];
	let docId: string | null;
	let controller: PdfInkController;
	let pen: { penDown(s: PenSample): void; penRaw(s: PenSample[]): void; penUp(): void };
	let priv: { stripExec(id: string): void };

	beforeEach(() => {
		resetTipModeForTest();
		clearInkClipboard();
		strokes = [inkAt("s1")];
		ops = [];
		notices = [];
		execs = [];
		docId = "doc-1";
		const scroller = {
			scrollLeft: 0,
			scrollTop: 0,
			classList: { add: () => {}, remove: () => {} },
			querySelector: () => null,
		};
		probe.current = {
			scroller,
			scaleFactor: SCALE,
			scaleSource: "test",
			pages: [
				{ pageNumber: 1, leftPx: 0, topPx: 0, widthPx: 600, heightPx: 800, hasCanvas: true },
			],
		};
		const win = {
			devicePixelRatio: 1,
			clearTimeout: () => {},
			setTimeout: () => 0,
			cancelAnimationFrame: () => {}, requestAnimationFrame: () => 0,
		};
		controller = new PdfInkController(
			{} as HTMLElement,
			win as unknown as Window,
			() => strokes,
			() => docId,
			() => strokes,
			(op) => ops.push(op),
			(id) => execs.push(id),
			(message) => notices.push(message)
		);
		pen = controller as unknown as typeof pen;
		priv = controller as unknown as typeof priv;
	});

	afterEach(() => {
		clearInkClipboard();
	});

	function select(): void {
		setTipMode("lasso");
		const corners: [number, number][] = [
			[150, 150],
			[250, 150],
			[250, 250],
			[150, 250],
		];
		pen.penDown(sample(corners[0]![0], corners[0]![1]));
		for (const [x, y] of corners.slice(1)) pen.penRaw([sample(x, y)]);
		pen.penRaw([sample(corners[0]![0], corners[0]![1])]);
		pen.penUp();
	}

	it("the trash button deletes THIS controller's selection and calls no command", () => {
		select();
		priv.stripExec("handwriting:delete-selected-ink");
		expect(ops).toEqual([
			{ type: "remove", path: "doc-1", strokes: [strokes[0]], indices: [0] },
		]);
		expect(execs).toEqual([]);
	});

	it("the copy button copies THIS controller's selection and calls no command", () => {
		select();
		priv.stripExec("handwriting:copy-selected-ink");
		expect(clipboardSize()).toBe(1);
		expect(notices).toEqual(["Handwriting: copied 1 stroke(s)"]);
		expect(execs).toEqual([]);
	});

	it("the paste button pastes into THIS controller and calls no command", () => {
		select();
		controller.copySelection();
		notices.length = 0;
		priv.stripExec("handwriting:paste-ink");
		expect(ops.map((o) => o.type)).toEqual(["add"]);
		expect(notices).toEqual(["Handwriting: pasted 1 stroke"]);
		expect(execs).toEqual([]);
	});

	it("cut is routed here too, in the wording the note command uses", () => {
		select();
		priv.stripExec("handwriting:cut-selected-ink");
		expect(clipboardSize()).toBe(1);
		expect(ops.map((o) => o.type)).toEqual(["remove"]);
		expect(notices).toEqual(["Handwriting: cut 1 stroke(s)"]);
		expect(execs).toEqual([]);
	});

	it("every other command id still reaches the host's exec", () => {
		priv.stripExec("handwriting:inline-tool-pen");
		expect(execs).toEqual(["handwriting:inline-tool-pen"]);
	});

	it("undo stays on this view's own ring, not the editor's", () => {
		select();
		controller.deleteSelection();
		strokes = applyOp(strokes, ops[0]!);
		expect(strokes).toHaveLength(0);
		priv.stripExec("editor:undo");
		expect(ops.map((o) => o.type)).toEqual(["remove", "add"]);
		expect(execs).toEqual([]);
	});

	it("copy with nothing lassoed says lasso first and leaves the clipboard alone", () => {
		select();
		controller.copySelection();
		notices.length = 0;
		controller.dissolveSelection();
		priv.stripExec("handwriting:copy-selected-ink");
		expect(notices).toEqual(["Handwriting: lasso some ink first"]);
		expect(clipboardSize()).toBe(1);
	});

	it("paste before the document is identified says so and changes nothing", () => {
		select();
		controller.copySelection();
		notices.length = 0;
		ops.length = 0;
		docId = null;
		priv.stripExec("handwriting:paste-ink");
		expect(notices).toEqual(["Handwriting: still identifying this PDF - try again in a moment"]);
		expect(ops).toEqual([]);
	});

	it("delete before the document is identified names the id, not the lasso", () => {
		docId = null;
		priv.stripExec("handwriting:delete-selected-ink");
		expect(notices).toEqual(["Handwriting: still identifying this PDF - try again in a moment"]);
		expect(ops).toEqual([]);
	});

	it("cut refreshes the strip itself, not only through deleteSelection", () => {
		const refreshStrip = vi.spyOn(controller, "refreshStrip");
		expect(controller.cutSelection()).toBe(0);
		expect(refreshStrip).toHaveBeenCalled();
	});

	it("a selection whose strokes are gone says lasso first and is not a selection", () => {
		select();
		strokes.length = 0;
		expect(controller.hasSelection).toBe(false);
		priv.stripExec("handwriting:delete-selected-ink");
		expect(notices).toEqual(["Handwriting: lasso some ink first"]);
		expect(ops).toEqual([]);
	});
});

describe("PdfInkController deleteSelectionCommand (what the strip, palette and a live-selection Delete/Backspace all call)", () => {
	let strokes: InkStroke[];
	let ops: InkOp[];
	let notices: string[];
	let docId: string | null;
	let controller: PdfInkController;
	let pen: { penDown(s: PenSample): void; penRaw(s: PenSample[]): void; penUp(): void };

	beforeEach(() => {
		resetTipModeForTest();
		strokes = [inkAt("s1")];
		ops = [];
		notices = [];
		docId = "doc-1";
		const scroller = {
			scrollLeft: 0,
			scrollTop: 0,
			classList: { add: () => {}, remove: () => {} },
			querySelector: () => null,
		};
		probe.current = {
			scroller,
			scaleFactor: SCALE,
			scaleSource: "test",
			pages: [
				{ pageNumber: 1, leftPx: 0, topPx: 0, widthPx: 600, heightPx: 800, hasCanvas: true },
			],
		};
		const win = {
			devicePixelRatio: 1,
			clearTimeout: () => {},
			setTimeout: () => 0,
			cancelAnimationFrame: () => {}, requestAnimationFrame: () => 0,
		};
		controller = new PdfInkController(
			{} as HTMLElement,
			win as unknown as Window,
			() => strokes,
			() => docId,
			() => strokes,
			(op) => {
				ops.push(op);
				strokes = applyOp(strokes, op);
			},
			() => {},
			(message) => notices.push(message)
		);
		pen = controller as unknown as typeof pen;
	});

	function select(): void {
		setTipMode("lasso");
		const corners: [number, number][] = [
			[150, 150],
			[250, 150],
			[250, 250],
			[150, 250],
		];
		pen.penDown(sample(corners[0]![0], corners[0]![1]));
		for (const [x, y] of corners.slice(1)) pen.penRaw([sample(x, y)]);
		pen.penRaw([sample(corners[0]![0], corners[0]![1])]);
		pen.penUp();
	}

	it("no document id: notifies, removes nothing, and returns false (§5s/AM-A)", () => {
		docId = null;
		expect(controller.deleteSelectionCommand()).toBe(false);
		expect(notices).toEqual(["Handwriting: still identifying this PDF - try again in a moment"]);
		expect(ops).toEqual([]);
		expect(strokes.map((s) => s.id)).toEqual(["s1"]);
	});

	it("identified, empty selection: notifies, removes nothing, and returns false", () => {
		expect(controller.deleteSelectionCommand()).toBe(false);
		expect(notices).toEqual(["Handwriting: lasso some ink first"]);
		expect(ops).toEqual([]);
		expect(strokes.map((s) => s.id)).toEqual(["s1"]);
	});

	it("identified, live selection: removes the strokes from the store and returns true, not merely a true return with nothing removed", () => {
		select();
		expect(controller.deleteSelectionCommand()).toBe(true);
		expect(strokes.map((s) => s.id)).toEqual([]);
		expect(ops).toEqual([
			expect.objectContaining({
				type: "remove",
				path: "doc-1",
				indices: [0],
				strokes: [expect.objectContaining({ id: "s1" })],
			}),
		]);
		expect(notices).toEqual([]);
	});

	it("selected ids resolve to no live stroke (deleted on another device, §5u): hasSelection reads false, the same wrapper removes nothing and returns false", () => {
		select();
		strokes = [];
		expect(controller.hasSelection).toBe(false);
		expect(controller.deleteSelectionCommand()).toBe(false);
		expect(ops).toEqual([]);
		expect(strokes).toEqual([]);
	});
});

describe("PdfInkController: the button's list and the delete's list resolve alike (C13)", () => {
	const SELECTION_PAGE = 3;
	let strokes: InkStroke[];
	let ops: InkOp[];
	let controller: PdfInkController;
	let pen: { penDown(s: PenSample): void; penRaw(s: PenSample[]): void; penUp(): void };

	function inkOn(id: string, page: number, dx = 0): InkStroke {
		const base = inkAt(id);
		const points = base.points.map((p) => ({ ...p, x: p.x + dx }));
		return { ...base, points, bbox: computeBBox(points, 4), page };
	}

	function onPage(page: number): InkStroke[] {
		return strokes.filter((s) => (s.page ?? 1) === page);
	}

	beforeEach(() => {
		resetTipModeForTest();
		strokes = [
			inkOn("p1-a", 1),
			inkOn("p1-b", 1),
			inkOn("p3-in-1", SELECTION_PAGE),
			inkOn("p2-a", 2),
			inkOn("p3-in-2", SELECTION_PAGE),
			inkOn("p3-out", SELECTION_PAGE, 200),
		];
		ops = [];
		const scroller = {
			scrollLeft: 0,
			scrollTop: 0,
			classList: { add: () => {}, remove: () => {} },
			querySelector: () => null,
		};
		probe.current = {
			scroller,
			scaleFactor: SCALE,
			scaleSource: "test",
			pages: [
				{ pageNumber: 1, leftPx: 0, topPx: 0, widthPx: 600, heightPx: 800, hasCanvas: true },
				{ pageNumber: 2, leftPx: 0, topPx: 810, widthPx: 600, heightPx: 800, hasCanvas: true },
				{ pageNumber: 3, leftPx: 0, topPx: 1620, widthPx: 600, heightPx: 800, hasCanvas: true },
			],
		};
		const win = {
			devicePixelRatio: 1,
			clearTimeout: () => {},
			setTimeout: () => 0,
			cancelAnimationFrame: () => {}, requestAnimationFrame: () => 0,
		};
		controller = new PdfInkController(
			{} as HTMLElement,
			win as unknown as Window,
			(page) => onPage(page),
			() => "doc-1",
			() => strokes,
			(op) => {
				ops.push(op);
				strokes = applyOp(strokes, op);
			}
		);
		pen = controller as unknown as typeof pen;
	});

	function lassoPageThree(): void {
		setTipMode("lasso");
		const corners: [number, number][] = [
			[150, 1770],
			[250, 1770],
			[250, 1870],
			[150, 1870],
		];
		pen.penDown(sample(corners[0]![0], corners[0]![1]));
		for (const [x, y] of corners.slice(1)) pen.penRaw([sample(x, y)]);
		pen.penRaw([sample(corners[0]![0], corners[0]![1])]);
		pen.penUp();
	}

	it("a selection on page three: the delete takes exactly the strokes the button lit for", () => {
		lassoPageThree();
		const documentList = strokes;
		const pageList = onPage(SELECTION_PAGE);

		expect(documentList.length).toBeGreaterThan(pageList.length);
		expect(pageList.map((s) => s.id)).toEqual(["p3-in-1", "p3-in-2", "p3-out"]);

		const picked = new Set((controller as unknown as { selected: string[] }).selected);
		expect([...picked]).toEqual(["p3-in-1", "p3-in-2"]);
		const viaPageSource = pageList.filter((s) => picked.has(s.id));
		const viaDocumentSource = documentList.filter((s) => picked.has(s.id));

		expect(controller.hasSelection).toBe(true);

		const documentIndices = viaPageSource.map((s) => documentList.indexOf(s));
		expect(documentIndices).toEqual([2, 4]);
		expect(viaPageSource.map((s) => pageList.indexOf(s))).toEqual([0, 1]);
		expect(controller.deleteSelection()).toBe(true);
		expect(ops).toEqual([
			{ type: "remove", path: "doc-1", strokes: viaPageSource, indices: documentIndices },
		]);
		expect(strokes.map((s) => s.id)).toEqual(["p1-a", "p1-b", "p2-a", "p3-out"]);

		expect(viaDocumentSource).toEqual(viaPageSource);
	});
});

describe("PdfInkController with a synthetic stroke source", () => {
	let real: InkStroke[];
	let ops: InkOp[];
	let persists: string[];
	let controller: PdfInkController;
	let pen: { penDown(s: PenSample, ev?: unknown): void; penRaw(s: PenSample[]): void; penUp(): void };

	const MARK_X = 100;
	const MARK_Y = 100;

	beforeEach(() => {
		resetTipModeForTest();
		real = [inkAt("real-1")];
		ops = [];
		persists = [];
		const scroller = {
			scrollLeft: 0,
			scrollTop: 0,
			classList: { add: () => {}, remove: () => {} },
			querySelector: () => null,
		};
		probe.current = {
			scroller,
			scaleFactor: SCALE,
			scaleSource: "test",
			pages: [
				{ pageNumber: 1, leftPx: 0, topPx: 0, widthPx: 600, heightPx: 800, hasCanvas: true },
			],
		};
		const win = {
			devicePixelRatio: 1,
			clearTimeout: () => {},
			setTimeout: () => 0,
			cancelAnimationFrame: () => {}, requestAnimationFrame: () => 0,
		};
		controller = new PdfInkController(
			{} as HTMLElement,
			win as unknown as Window,
			(page) => calibrationStrokes(page),
			() => "doc-1",
			() => [],
			(op) => {
				ops.push(op);
				real = applyOp(real, op);
			},
			() => {},
			() => {},
			(id) => persists.push(id),
			() => true
		);
		pen = controller as unknown as typeof pen;
		(controller as unknown as { boundScroller: unknown }).boundScroller = scroller;
	});

	it("the nib is genuinely on synthetic ink - precondition", () => {
		const page = calibrationStrokes(1);
		expect(page.length).toBeGreaterThan(0);
		const hit = strokesHitByCircle(page, MARK_X, MARK_Y, getEraserRadiusPx() / SCALE);
		expect(hit.length).toBeGreaterThan(0);
		for (const id of hit) expect(id.startsWith("cal-")).toBe(true);
	});

	afterEach(() => setEraserWholeStrokes(true));

	it("erasing a calibration cross writes nothing to the document", () => {
		setEraserWholeStrokes(false);
		setTipMode("eraser");
		pen.penDown(sample(MARK_X * SCALE, MARK_Y * SCALE));
		pen.penRaw([sample(MARK_X * SCALE + 2, MARK_Y * SCALE)]);
		pen.penUp();
		expect(real.map((s) => s.id)).toEqual(["real-1"]);
		expect(ops).toEqual([]);
		expect(persists).toEqual([]);
	});

	it("lasso-deleting a calibration cross writes nothing, and leaves no undo to write later", () => {
		setTipMode("lasso");
		pen.penDown(sample(150, 150));
		const corners: [number, number][] = [
			[250, 150],
			[250, 250],
			[150, 250],
			[150, 150],
		];
		for (const [x, y] of corners) pen.penRaw([sample(x, y)]);
		pen.penUp();
		expect(controller.hasSelection).toBe(true);
		expect(controller.deleteSelection()).toBe(false);
		expect(ops).toEqual([]);
		clearInkClipboard();
		expect(controller.cutSelection()).toBe(0);
		expect(clipboardSize()).toBe(0);
		expect((controller as unknown as { historyStep(r: boolean): boolean }).historyStep(false)).toBe(
			false
		);
		expect(ops).toEqual([]);
		expect(real.map((s) => s.id)).toEqual(["real-1"]);
	});

	it("insert-space over calibration ink writes nothing", () => {
		setTipMode("space");
		pen.penDown(sample(MARK_X * SCALE, 60 * SCALE));
		pen.penRaw([sample(MARK_X * SCALE, 90 * SCALE), sample(MARK_X * SCALE, 120 * SCALE)]);
		pen.penUp();
		expect(ops).toEqual([]);
		expect(persists).toEqual([]);
		expect(real.map((s) => s.id)).toEqual(["real-1"]);
	});
});

describe("PdfInkController keyboard: Escape hands the tip back, Ctrl/Cmd+C and +X act on a lasso", () => {
	let strokes: InkStroke[];
	let ops: InkOp[];
	let notices: string[];
	let execs: string[];
	let controller: PdfInkController;
	let pen: { penDown(s: PenSample): void; penRaw(s: PenSample[]): void; penUp(): void };
	let keys: { handleKeyDown(ev: KeyboardEvent): void };
	let textSel: { isCollapsed: boolean; anchorNode: unknown } | null;
	const inPane = {};
	const otherPane = {};

	beforeEach(() => {
		resetTipModeForTest();
		clearInkClipboard();
		strokes = [inkAt("s1")];
		ops = [];
		notices = [];
		execs = [];
		textSel = null;
		setMouseInk(false);
		clearToolPicked();
		const scroller = {
			scrollLeft: 0,
			scrollTop: 0,
			classList: { add: () => {}, remove: () => {} },
			querySelector: () => null,
		};
		probe.current = {
			scroller,
			scaleFactor: SCALE,
			scaleSource: "test",
			pages: [
				{ pageNumber: 1, leftPx: 0, topPx: 0, widthPx: 600, heightPx: 800, hasCanvas: true },
			],
		};
		const root = { contains: (n: unknown) => n === inPane } as unknown as HTMLElement;
		const win = {
			devicePixelRatio: 1,
			clearTimeout: () => {},
			setTimeout: () => 0,
			cancelAnimationFrame: () => {}, requestAnimationFrame: () => 0,
			getSelection: () => textSel,
		};
		controller = new PdfInkController(
			root,
			win as unknown as Window,
			() => strokes,
			() => "doc-1",
			() => strokes,
			(op) => {
				ops.push(op);
				strokes = applyOp(strokes, op);
			},
			(id) => execs.push(id),
			(message) => notices.push(message)
		);
		pen = controller as unknown as typeof pen;
		keys = controller as unknown as typeof keys;
	});

	afterEach(() => {
		clearInkClipboard();
	});

	function press(
		key: string,
		mods: {
			ctrl?: boolean;
			meta?: boolean;
			alt?: boolean;
			shift?: boolean;
			target?: unknown;
			code?: string;
		} = {}
	): boolean {
		let prevented = false;
		const ev = {
			key,
			code: mods.code ?? "",
			ctrlKey: mods.ctrl ?? false,
			metaKey: mods.meta ?? false,
			altKey: mods.alt ?? false,
			shiftKey: mods.shift ?? false,
			target: mods.target ?? null,
			preventDefault: () => {
				prevented = true;
			},
			stopPropagation: () => {},
		};
		keys.handleKeyDown(ev as unknown as KeyboardEvent);
		return prevented;
	}

	function select(): void {
		setTipMode("lasso");
		const corners: [number, number][] = [
			[150, 150],
			[250, 150],
			[250, 250],
			[150, 250],
		];
		pen.penDown(sample(corners[0]![0], corners[0]![1]));
		for (const [x, y] of corners.slice(1)) pen.penRaw([sample(x, y)]);
		pen.penRaw([sample(corners[0]![0], corners[0]![1])]);
		pen.penUp();
	}

	it("Escape puts the selection away first, and leaves the mode holding the tip", () => {
		select();
		expect(controller.hasSelection).toBe(true);
		expect(press("Escape")).toBe(true);
		expect(controller.hasSelection).toBe(false);
		expect(tipMode()).toBe("lasso");
	});

	it("a second Escape, with nothing selected, hands the tip back to the nib", () => {
		select();
		press("Escape");
		expect(press("Escape")).toBe(true);
		expect(tipMode()).toBe("nib");
	});

	it("Escape releases a held mode that never had a selection - the stranding this fixes", () => {
		setTipMode("pan");
		expect(press("Escape")).toBe(true);
		expect(tipMode()).toBe("nib");
	});

	it("Escape with no selection, held mode or mouse tool is left alone", () => {
		expect(press("Escape")).toBe(false);
		expect(tipMode()).toBe("nib");
	});

	it("Escape inside the viewer's find bar belongs to the find bar", () => {
		setTipMode("pan");
		expect(press("Escape", { target: { tagName: "INPUT" } })).toBe(false);
		expect(tipMode()).toBe("pan");
	});

	it("Ctrl+C copies the lassoed ink and consumes the key", () => {
		select();
		expect(press("c", { ctrl: true })).toBe(true);
		expect(clipboardSize()).toBe(1);
		expect(notices).toEqual(["Handwriting: copied 1 stroke(s)"]);
		expect(execs).toEqual([]);
	});

	it("Cmd+X cuts the lassoed ink, and the ink is gone from the store", () => {
		select();
		expect(press("x", { meta: true })).toBe(true);
		expect(clipboardSize()).toBe(1);
		expect(notices).toEqual(["Handwriting: cut 1 stroke(s)"]);
		expect(ops.map((o) => o.type)).toEqual(["remove"]);
		expect(strokes.map((s) => s.id)).toEqual([]);
	});

	it("Ctrl+C with nothing lassoed reaches the viewer, so a PDF's own text still copies", () => {
		expect(press("c", { ctrl: true })).toBe(false);
		expect(clipboardSize()).toBe(0);
		expect(notices).toEqual([]);
	});

	it("Ctrl+C with text selected in this pane is the text's, not the lasso's", () => {
		select();
		textSel = { isCollapsed: false, anchorNode: inPane };
		expect(press("c", { ctrl: true })).toBe(false);
		expect(clipboardSize()).toBe(0);
		expect(notices).toEqual([]);
	});

	it("text selected in ANOTHER pane does not block this pane's lasso copy", () => {
		select();
		textSel = { isCollapsed: false, anchorNode: otherPane };
		expect(press("c", { ctrl: true })).toBe(true);
		expect(clipboardSize()).toBe(1);
	});

	it("a collapsed caret is not a text selection", () => {
		select();
		textSel = { isCollapsed: true, anchorNode: inPane };
		expect(press("c", { ctrl: true })).toBe(true);
		expect(clipboardSize()).toBe(1);
	});

	it("Ctrl+Alt+C is not ours", () => {
		select();
		expect(press("c", { ctrl: true, alt: true })).toBe(false);
		expect(clipboardSize()).toBe(0);
	});

	it("Ctrl+Z still undoes while a selection is live - the new branch must not eat it", () => {
		select();
		controller.deleteSelection();
		expect(ops.map((o) => o.type)).toEqual(["remove"]);
		select();
		expect(press("z", { ctrl: true })).toBe(true);
		expect(ops.map((o) => o.type)).toEqual(["remove", "add"]);
		expect(clipboardSize()).toBe(0);
	});

	describe("undo and redo under a layout whose letters are not Latin", () => {
		function deleted(): void {
			select();
			controller.deleteSelection();
			expect(ops.map((o) => o.type), "premise: the delete is in history").toEqual(["remove"]);
		}

		it("the control: Latin Ctrl+Z undoes, Ctrl+Shift+Z and Ctrl+Y redo", () => {
			deleted();
			expect(press("z", { ctrl: true, code: "KeyZ" })).toBe(true);
			expect(ops.map((o) => o.type)).toEqual(["remove", "add"]);
			expect(press("Z", { ctrl: true, shift: true, code: "KeyZ" })).toBe(true);
			expect(ops.map((o) => o.type)).toEqual(["remove", "add", "remove"]);
		});

		it("a Latin layout that moves Z and Y keeps what the key types: QWERTZ Ctrl+Z undoes, Ctrl+Y redoes", () => {
			deleted();
			expect(press("z", { ctrl: true, code: "KeyY" })).toBe(true);
			expect(ops.map((o) => o.type)).toEqual(["remove", "add"]);
			expect(press("y", { ctrl: true, code: "KeyZ" })).toBe(true);
			expect(ops.map((o) => o.type)).toEqual(["remove", "add", "remove"]);
		});

		it("Ctrl+Z with a Russian layout letter on the Z key undoes and is consumed", () => {
			deleted();
			expect(press("я", { ctrl: true, code: "KeyZ" }), "the key press is consumed").toBe(true);
			expect(ops.map((o) => o.type)).toEqual(["remove", "add"]);
		});

		it("Cmd+Z with a Greek layout letter on the Z key undoes and is consumed", () => {
			deleted();
			expect(press("ζ", { meta: true, code: "KeyZ" })).toBe(true);
			expect(ops.map((o) => o.type)).toEqual(["remove", "add"]);
		});

		it("Ctrl+Y with a Russian layout letter on the Y key redoes and is consumed", () => {
			deleted();
			expect(press("z", { ctrl: true, code: "KeyZ" })).toBe(true);
			expect(press("н", { ctrl: true, code: "KeyY" }), "the key press is consumed").toBe(true);
			expect(ops.map((o) => o.type)).toEqual(["remove", "add", "remove"]);
		});

		it("Ctrl+Shift+Z with a Russian layout letter on the Z key redoes", () => {
			deleted();
			expect(press("z", { ctrl: true, code: "KeyZ" })).toBe(true);
			expect(press("Я", { ctrl: true, shift: true, code: "KeyZ" })).toBe(true);
			expect(ops.map((o) => o.type)).toEqual(["remove", "add", "remove"]);
		});
	});

	it("Delete with a live selection still deletes, and a bare Backspace still says nothing", () => {
		expect(press("Backspace")).toBe(false);
		expect(notices).toEqual([]);
		select();
		expect(press("Delete")).toBe(true);
		expect(ops.map((o) => o.type)).toEqual(["remove"]);
	});
});

describe("PdfInkController pdf trace (pdf-pendown / pdf-raw / pdf-penup)", () => {
	let controller: PdfInkController;
	let pen: {
		showCursor(s: PenSample, pointerType?: string): void;
		penDown(s: PenSample, ev?: unknown): void;
		penRaw(s: PenSample[]): void;
		penUp(): void;
	};
	let privTrace: { pdfTrace: { batchIndex: number } };

	beforeEach(() => {
		resetTipModeForTest();
		setPenReticle(true);
		clearInlinePenTrace();
		const scroller = {
			scrollLeft: 0,
			scrollTop: 0,
			classList: { add: () => {}, remove: () => {} },
			querySelector: () => null,
			setCssStyles: () => {},
			createDiv: cursorChildren(() => ({
				setAttribute: () => {},
				remove: () => {},
				classList: { add: () => {}, remove: () => {}, toggle: () => {} },
				setCssStyles: () => {},
				parentElement: scroller,
			})),
		};
		probe.current = {
			scroller,
			scaleFactor: SCALE,
			scaleSource: "test",
			pages: [
				{ pageNumber: 1, leftPx: 0, topPx: 0, widthPx: 600, heightPx: 800, hasCanvas: true },
			],
		};
		const win = {
			devicePixelRatio: 1,
			clearTimeout: () => {},
			setTimeout: () => 1,
			cancelAnimationFrame: () => {}, requestAnimationFrame: () => 0,
			getComputedStyle: () => ({ position: "relative" }),
		};
		controller = new PdfInkController(
			{} as HTMLElement,
			win as unknown as Window,
			() => [],
			() => "doc-1",
			() => [],
			() => {}
		);
		pen = controller as unknown as typeof pen;
		privTrace = controller as unknown as typeof privTrace;
		(controller as unknown as { boundScroller: unknown }).boundScroller = scroller;
	});

	afterEach(() => {
		setPenReticle(true);
		setDiagnosticsEnabled(false);
		clearInlinePenTrace();
	});

	it("diagnostics on: an erase gesture emits pdf-pendown, rate-limited pdf-raw, and pdf-penup", () => {
		setDiagnosticsEnabled(true);
		pen.showCursor(sample(10, 10), "pen");
		setTipMode("eraser");
		pen.penDown(sample(200, 200));
		for (let i = 0; i < 7; i++) pen.penRaw([sample(200 + i, 200 + i)]);
		pen.penUp();

		const events = captureInlinePenTrace({}).events;

		const pendown = events.filter((e) => e.type === "pdf-pendown");
		expect(pendown.length).toBe(1);
		expect(pendown[0]!.note).toContain("intent=erase");
		expect(pendown[0]!.note).toContain("erasing=true");
		expect(pendown[0]!.note).toContain("tip=eraser");

		const raw = events.filter((e) => e.type === "pdf-raw");
		expect(raw.length).toBe(6);
		expect(raw.every((e) => e.note.includes("branch=erase"))).toBe(true);
		expect(raw.every((e) => e.note.includes("reticle=wrote transform=translate("))).toBe(true);
		expect(raw.map((e) => e.note.match(/batch=(\d+)/)?.[1])).toEqual(["1", "2", "3", "4", "5", "7"]);
		expect(raw[5]!.note).toContain("forced at pen-up");

		const penup = events.filter((e) => e.type === "pdf-penup");
		expect(penup.length).toBe(1);
		expect(penup[0]!.note).toContain("wasErasing=true");
		expect(penup[0]!.note).toContain("cursorHidden=true");
		expect(penup[0]!.note).toContain("batches=7");
		expect(penup[0]!.note).toContain("reticleSkipped=0/7");
	});

	it("diagnostics off: the same gesture writes no pdf- lines and does not even count batches", () => {
		setDiagnosticsEnabled(false);
		pen.showCursor(sample(10, 10), "pen");
		setTipMode("eraser");
		pen.penDown(sample(200, 200));
		for (let i = 0; i < 7; i++) pen.penRaw([sample(200 + i, 200 + i)]);
		pen.penUp();

		expect(captureInlinePenTrace({}).events.length).toBe(0);
		expect(privTrace.pdfTrace.batchIndex).toBe(0);
	});

	it("showCursor early-return reason reaches the report: reticle off -> the erase pdf-raw line says why", () => {
		setDiagnosticsEnabled(true);
		pen.showCursor(sample(10, 10), "pen");
		setPenReticle(false);
		setTipMode("eraser");
		pen.penDown(sample(200, 200));
		pen.penRaw([sample(205, 205)]);
		pen.penUp();

		const raw = captureInlinePenTrace({}).events.filter((e) => e.type === "pdf-raw");
		expect(raw.length).toBeGreaterThan(0);
		expect(raw[0]!.note).toContain("branch=erase");
		expect(raw[0]!.note).toContain("reticle=skipped reason=off");
	});
});

describe("PdfInkController reticle - a mouse mid-gesture is exempt from the pen's hide watchdog", () => {
	let controller: PdfInkController;
	let priv: {
		showCursor(s: PenSample, pointerType?: string): void;
		hideCursor(): void;
		penDown(s: PenSample, ev?: unknown): void;
		penRaw(s: PenSample[], ev?: unknown): void;
		penUp(ev?: unknown): void;
	};
	let cursorStyle: Record<string, unknown>;
	let cursorClasses: Set<string>;
	let scrollerClasses: Set<string>;
	let scroller: Record<string, unknown>;

	function down(pointerType: string) {
		return { pointerType, buttons: 1, button: 0 };
	}

	beforeEach(() => {
		vi.useFakeTimers();
		resetTipModeForTest();
		setPenReticle(true);
		cursorStyle = { display: "none" };
		cursorClasses = new Set<string>();
		scrollerClasses = new Set<string>();
		scroller = {
			scrollLeft: 0,
			scrollTop: 0,
			classList: {
				add: (c: string) => void scrollerClasses.add(c),
				remove: (c: string) => void scrollerClasses.delete(c),
			},
			querySelector: () => null,
			setCssStyles: () => {},
			createDiv: cursorChildren(() => ({
				setAttribute: () => {},
				remove: () => {},
				classList: {
					add: (...cls: string[]) => cls.forEach((c) => cursorClasses.add(c)),
					remove: (...cls: string[]) => cls.forEach((c) => cursorClasses.delete(c)),
					toggle: (cls: string, on?: boolean) => {
						const next = on ?? !cursorClasses.has(cls);
						if (next) cursorClasses.add(cls);
						else cursorClasses.delete(cls);
					},
				},
				setCssStyles: (styles: Record<string, unknown>) => {
					Object.assign(cursorStyle, styles);
				},
				parentElement: scroller,
			})),
		};
		probe.current = {
			scroller,
			scaleFactor: SCALE,
			scaleSource: "test",
			pages: [
				{ pageNumber: 1, leftPx: 0, topPx: 0, widthPx: 600, heightPx: 800, hasCanvas: true },
			],
		};
		const win = {
			devicePixelRatio: 1,
			setTimeout: (fn: () => void, ms?: number) => setTimeout(fn, ms),
			clearTimeout: (id: unknown) => clearTimeout(id as ReturnType<typeof setTimeout>),
			cancelAnimationFrame: () => {}, requestAnimationFrame: () => 0,
			getComputedStyle: () => ({ position: "relative" }),
		};
		controller = new PdfInkController(
			{} as HTMLElement,
			win as unknown as Window,
			() => [],
			() => "doc-1",
			() => [],
			() => {}
		);
		priv = controller as unknown as typeof priv;
		(controller as unknown as { boundScroller: unknown }).boundScroller = scroller;
	});

	afterEach(() => {
		vi.useRealTimers();
		setPenReticle(true);
	});

	it("a mouse erase drag arms no hide watchdog: a 1500ms stall leaves the ring up", () => {
		setTipMode("eraser");
		priv.showCursor(sample(10, 10), "mouse");
		expect(cursorStyle.display).toBe("block");
		priv.penDown(sample(200, 200), down("mouse"));
		priv.penRaw([sample(210, 210)]);
		expect(cursorStyle.display).toBe("block");
		vi.advanceTimersByTime(1500);
		expect(
			cursorStyle.display,
			"the pen's 1000ms hide watchdog took the mouse's eraser ring away mid-drag"
		).toBe("block");
	});

	it("the mouse's locator ring survives its own erase drag", () => {
		setTipMode("eraser");
		priv.showCursor(sample(10, 10), "mouse");
		expect(cursorClasses.has("handwriting-pdf-cursor-mouse")).toBe(true);
		priv.penDown(sample(200, 200), down("mouse"));
		priv.penRaw([sample(210, 210)]);
		expect(
			cursorClasses.has("handwriting-pdf-cursor-mouse"),
			"the in-stroke refresh stripped the locator ring a mouse steers by"
		).toBe(true);
	});

	it("a pen erase drag still arms it: 1500ms with no samples hides the ring", () => {
		setTipMode("eraser");
		priv.showCursor(sample(10, 10), "pen");
		priv.penDown(sample(200, 200), down("pen"));
		priv.penRaw([sample(210, 210)]);
		expect(cursorStyle.display).toBe("block");
		vi.advanceTimersByTime(1500);
		expect(cursorStyle.display, "the pen lost its stranded-reticle watchdog").toBe("none");
	});

	it("a pen hover after a mouse stroke still arms the watchdog", () => {
		setTipMode("nib");
		priv.showCursor(sample(10, 10), "mouse");
		priv.penDown(sample(200, 200), down("mouse"));
		priv.penRaw([sample(210, 210)]);
		priv.penUp();
		priv.showCursor(sample(20, 20), "pen");
		expect(cursorStyle.display).toBe("block");
		vi.advanceTimersByTime(1500);
		expect(cursorStyle.display, "a stale mouseStroke disarmed the pen's watchdog").toBe("none");
	});

	it("hideCursor takes the hover class off the bound scroller even when the probe is gone", () => {
		priv.showCursor(sample(10, 10), "mouse");
		expect(scrollerClasses.has("handwriting-pdf-hover")).toBe(true);
		probe.current = null;
		(controller as unknown as { invalidateProbe(): void }).invalidateProbe();
		priv.hideCursor();
		expect(
			scrollerClasses.has("handwriting-pdf-hover"),
			"cursor:none was stranded on the scroller the class was added to"
		).toBe(false);
	});
});

describe("PdfInkController reticle - an armed mouse leaving the pane puts the reticle away", () => {
	let uninstallWindow: () => void = () => {};
	beforeAll(() => {
		uninstallWindow = installFakeWindow();
	});
	afterAll(() => {
		uninstallWindow();
	});

	let controller: PdfInkController;
	let priv: { showCursor(s: PenSample, pointerType?: string): void };
	let cursorStyle: Record<string, unknown>;
	let scroller: ReturnType<typeof fakeEl>;

	function leaveEvent(pointerType: string): PointerEvent {
		return {
			type: "pointerleave",
			pointerType,
			pointerId: 9,
			isPrimary: true,
			clientX: 10,
			clientY: 10,
			pressure: 0,
			buttons: 0,
			button: -1,
			timeStamp: 0,
			tiltX: 0,
			tiltY: 0,
			width: 0,
			height: 0,
			relatedTarget: null,
			preventDefault: () => {},
			stopPropagation: () => {},
		} as unknown as PointerEvent;
	}

	function fire(ev: PointerEvent): void {
		const h = scroller.handlers.get(ev.type);
		if (!h) throw new Error(`the router registered no handler for ${ev.type}`);
		h(ev as unknown as Event);
	}

	beforeEach(() => {
		resetTipModeForTest();
		setPenReticle(true);
		setMouseInk(false);
		cursorStyle = { display: "none" };
		const el = fakeEl() as ReturnType<typeof fakeEl> & Record<string, unknown>;
		el.querySelector = () => null;
		el.createDiv = cursorChildren(() => ({
			setAttribute: () => {},
			remove: () => {},
			classList: { add: () => {}, remove: () => {}, toggle: () => {} },
			setCssStyles: (styles: Record<string, unknown>) => {
				Object.assign(cursorStyle, styles);
			},
			parentElement: el,
		}));
		scroller = el;
		probe.current = {
			scroller: el,
			scaleFactor: SCALE,
			scaleSource: "test",
			pages: [
				{ pageNumber: 1, leftPx: 0, topPx: 0, widthPx: 600, heightPx: 800, hasCanvas: true },
			],
		};
		const win = {
			devicePixelRatio: 1,
			navigator: { userAgent: "", platform: "", maxTouchPoints: 0 },
			setTimeout: (fn: () => void, ms?: number) => setTimeout(fn, ms),
			clearTimeout: (id: unknown) => clearTimeout(id as ReturnType<typeof setTimeout>),
			cancelAnimationFrame: () => {}, requestAnimationFrame: () => 0,
			getComputedStyle: () => ({ position: "relative" }),
		};
		controller = new PdfInkController(
			{} as HTMLElement,
			win as unknown as Window,
			() => [],
			() => "doc-1",
			() => [],
			() => {}
		);
		priv = controller as unknown as typeof priv;
		(controller as unknown as { bindTo(el: unknown): void }).bindTo(el);
	});

	afterEach(() => {
		(controller as unknown as { router: { dispose(): void } | null }).router?.dispose();
		setMouseInk(false);
		setPenReticle(true);
	});

	it("mouse ink ON: the reticle is hidden and the hover class comes off", () => {
		setMouseInk(true);
		priv.showCursor(sample(10, 10), "mouse");
		expect(cursorStyle.display).toBe("block");
		expect(scroller.classList.contains("handwriting-pdf-hover")).toBe(true);
		fire(leaveEvent("mouse"));
		expect(cursorStyle.display, "the reticle was stranded on screen").toBe("none");
		expect(
			scroller.classList.contains("handwriting-pdf-hover"),
			"cursor:none was left on the whole viewer after the mouse left"
		).toBe(false);
	});

	it("mouse ink OFF: a mouse leave still changes nothing", () => {
		priv.showCursor(sample(10, 10), "mouse");
		expect(cursorStyle.display).toBe("block");
		fire(leaveEvent("mouse"));
		expect(cursorStyle.display).toBe("block");
		expect(scroller.classList.contains("handwriting-pdf-hover")).toBe(true);
	});

	it("a pen leave is unchanged", () => {
		priv.showCursor(sample(10, 10), "pen");
		expect(cursorStyle.display).toBe("block");
		fire(leaveEvent("pen"));
		expect(cursorStyle.display).toBe("none");
		expect(scroller.classList.contains("handwriting-pdf-hover")).toBe(false);
	});

	it("mouse ink turned OFF under a still pointer puts the reticle away", () => {
		setMouseInk(true);
		priv.showCursor(sample(10, 10), "mouse");
		expect(cursorStyle.display).toBe("block");
		expect(scroller.classList.contains("handwriting-pdf-hover")).toBe(true);

		const undo = addStripSurface(
			() => {},
			undefined,
			undefined,
			() => controller.hideCursor()
		);
		try {
			releaseMouseInkQuietlyEverywhere();
		} finally {
			undo();
		}

		expect(cursorStyle.display, "the reticle outlived the mode that raised it").toBe("none");
		expect(
			scroller.classList.contains("handwriting-pdf-hover"),
			"cursor:none was left on the whole viewer after mouse ink went off"
		).toBe(false);
	});
});

describe("PdfInkController: a stroke torn down with no pointerup stands the surface down", () => {
	let uninstallWindow: () => void = () => {};
	beforeAll(() => {
		uninstallWindow = installFakeWindow();
	});
	afterAll(() => {
		uninstallWindow();
	});

	interface ToolsStub {
		inking: boolean[];
		refreshes: number;
		setInking(on: boolean): void;
		refresh(): void;
		closeInkSliders(): void;
	}
	function toolsStub(): ToolsStub {
		const stub: ToolsStub = {
			inking: [],
			refreshes: 0,
			setInking: (on: boolean) => void stub.inking.push(on),
			refresh: () => void stub.refreshes++,
			closeInkSliders: () => {},
		};
		return stub;
	}

	function wetStub() {
		const wetCleared: number[][] = [];
		const tailCleared: number[][] = [];
		const dressed: string[] = [];
		const wetCalls: string[] = [];
		const tailCalls: string[] = [];
		const pair = {
			wetCanvas: {
				setCssProps: (css: Record<string, string>) => void dressed.push(css.opacity ?? ""),
			},
			headCanvas: { setCssProps: () => {} },
			wet: {
				clear: (w: number, h: number) => {
					wetCalls.push("clear");
					wetCleared.push([w, h]);
				},
				clearStroke: (w: number, h: number) => {
					wetCalls.push("clearStroke");
					wetCleared.push([w, h]);
				},
			},
			tail: {
				clear: (w?: number, h?: number) => {
					tailCalls.push("clear");
					tailCleared.push(w === undefined || h === undefined ? [] : [w, h]);
				},
				clearAll: (w: number, h: number) => {
					tailCalls.push("clearAll");
					tailCleared.push([w, h]);
				},
			},
		};
		return { pair, wetCleared, tailCleared, wetCalls, tailCalls, dressed };
	}

	let controller: PdfInkController;
	let priv: {
		tools: unknown;
		erasing: boolean;
		pair: unknown;
		wetHostPage: number;
		strokePageNumber: number;
		wetHighlighter: boolean;
		showCursor(s: PenSample, pointerType?: string): void;
	};
	let ops: InkOp[];
	let scroller: ReturnType<typeof fakeEl>;
	let cursorStyle: Record<string, unknown>;
	let boundRouter: { dispose(): void } | null = null;

	function blur(): void {
		const h = winHandlers.get("blur");
		if (!h) throw new Error("the router registered no window blur handler");
		h({ type: "blur" } as unknown as Event);
	}

	beforeEach(() => {
		resetTipModeForTest();
		setPenReticle(true);
		setMouseInk(false);
		cursorStyle = { display: "none" };
		const el = fakeEl() as ReturnType<typeof fakeEl> & Record<string, unknown>;
		el.querySelector = () => null;
		el.createDiv = cursorChildren(() => ({
			setAttribute: () => {},
			remove: () => {},
			classList: { add: () => {}, remove: () => {}, toggle: () => {} },
			setCssStyles: (styles: Record<string, unknown>) => {
				Object.assign(cursorStyle, styles);
			},
			parentElement: el,
		}));
		scroller = el;
		probe.current = {
			scroller: el,
			scaleFactor: SCALE,
			scaleSource: "test",
			pages: [
				{ pageNumber: 1, leftPx: 0, topPx: 0, widthPx: 600, heightPx: 800, hasCanvas: true },
			],
		};
		const win = {
			devicePixelRatio: 1,
			navigator: { userAgent: "", platform: "", maxTouchPoints: 0 },
			setTimeout: (fn: () => void, ms?: number) => setTimeout(fn, ms),
			clearTimeout: (id: unknown) => clearTimeout(id as ReturnType<typeof setTimeout>),
			cancelAnimationFrame: () => {}, requestAnimationFrame: () => 0,
			getComputedStyle: () => ({ position: "relative" }),
		};
		ops = [];
		controller = new PdfInkController(
			{} as HTMLElement,
			win as unknown as Window,
			() => [],
			() => "doc-1",
			() => [],
			(op) => void ops.push(op)
		);
		priv = controller as unknown as typeof priv;
		(controller as unknown as { bindTo(el: unknown): void }).bindTo(el);
		boundRouter = (controller as unknown as { router: { dispose(): void } | null }).router;
	});

	function teardownSurface(): void {
		const current = (controller as unknown as { router: { dispose(): void } | null }).router;
		if (current && current !== boundRouter) current.dispose();
		boundRouter?.dispose();
		boundRouter = null;
		resetTipModeForTest();
		setPenReticle(true);
	}

	afterEach(() => {
		teardownSurface();
	});

	function eraseContact(pointerType = "pen"): void {
		setTipMode("eraser");
		if (pointerType === "mouse") setMouseInk(true);
		const h = scroller.handlers.get("pointerdown");
		if (!h) throw new Error("the router registered no pointerdown handler");
		h(penEvent("pointerdown", 100, { pointerType }) as unknown as Event);
	}

	function inkContact(pointerType = "pen"): void {
		setTipMode("nib");
		if (pointerType === "mouse") setMouseInk(true);
		const h = scroller.handlers.get("pointerdown");
		if (!h) throw new Error("the router registered no pointerdown handler");
		h(penEvent("pointerdown", 100, { pointerType }) as unknown as Event);
	}

	it("a blur mid-erase puts the strip chrome back down", async () => {
		eraseContact();
		const tools = toolsStub();
		priv.tools = tools;

		blur();
		await new Promise<void>((r) => queueMicrotask(() => r()));

		expect(tools.inking, "the blur left `is-inking` on the strip").toEqual([false]);
		expect(tools.refreshes).toBe(1);
	});

	it.each(["pan", "lasso", "space"] as const)(
		"cancel class: a viewer rebuilt under a %s contact puts the strip chrome back down",
		(mode) => {
			setTipMode(mode);
			const h = scroller.handlers.get("pointerdown");
			if (!h) throw new Error("the router registered no pointerdown handler");
			h(penEvent("pointerdown", 100) as unknown as Event);
			expect(
				(controller as unknown as { router: { isStroking: boolean } }).router.isStroking,
				"the contact never took"
			).toBe(true);
			const tools = toolsStub();
			Object.assign(tools, { stale: () => false, destroy: () => {} });
			priv.tools = tools;
			const rebuilt = fakeEl() as ReturnType<typeof fakeEl> & Record<string, unknown>;
			rebuilt.querySelector = () => null;
			rebuilt.createDiv = (scroller as unknown as Record<string, unknown>).createDiv;
			probe.current = { ...(probe.current as Record<string, unknown>), scroller: rebuilt };
			(controller as unknown as { mounted: boolean }).mounted = true;
			(controller as unknown as { invalidateProbe(): void }).invalidateProbe();
			(controller as unknown as { sync(): void }).sync();
			expect(
				(controller as unknown as { boundScroller: unknown }).boundScroller,
				"the rebuild branch never ran"
			).toBe(rebuilt);
			expect(tools.inking, "the rebuild left `is-inking` on the strip").toEqual([false]);
		}
	);

	it.each(["pan", "lasso", "space"] as const)(
		"cancel class: the rest of a %s contact after a rebuild is dead: no new gesture, no ink, strip stays up",
		(mode) => {
			setTipMode(mode);
			const h = scroller.handlers.get("pointerdown");
			if (!h) throw new Error("the router registered no pointerdown handler");
			h(penEvent("pointerdown", 100) as unknown as Event);
			const tools = toolsStub();
			Object.assign(tools, { stale: () => false, destroy: () => {} });
			priv.tools = tools;
			const rebuilt = fakeEl() as ReturnType<typeof fakeEl> & Record<string, unknown>;
			rebuilt.querySelector = () => null;
			rebuilt.createDiv = (scroller as unknown as Record<string, unknown>).createDiv;
			probe.current = { ...(probe.current as Record<string, unknown>), scroller: rebuilt };
			(controller as unknown as { mounted: boolean }).mounted = true;
			(controller as unknown as { invalidateProbe(): void }).invalidateProbe();
			(controller as unknown as { sync(): void }).sync();
			const opsAtRebuild = ops.length;
			const move = rebuilt.handlers.get("pointermove");
			const up = rebuilt.handlers.get("pointerup");
			if (!move || !up) throw new Error("the new router registered no move or up handler");
			move(penEvent("pointermove", 110, { x: 140, y: 160 }) as unknown as Event);
			move(penEvent("pointermove", 120, { x: 180, y: 220 }) as unknown as Event);
			const router = (controller as unknown as { router: { isStroking: boolean } }).router;
			expect(router.isStroking, "the new router took the old contact as a new gesture").toBe(false);
			up(penEvent("pointerup", 130, { x: 180, y: 220, pressure: 0, buttons: 0 }) as unknown as Event);
			expect(tools.inking, "the rest of the contact hid the strip again").toEqual([false]);
			expect(ops.length, "the rest of the contact committed something").toBe(opsAtRebuild);
			expect((controller as unknown as { idle: boolean }).idle, "the pane is left holding a gesture").toBe(true);
		}
	);

	it("and a blur stands the gesture down, so the pane can still be reloaded", () => {
		eraseContact();
		priv.tools = toolsStub();
		expect(priv.erasing, "the eraser contact never took").toBe(true);
		expect(controller.idle).toBe(false);

		blur();

		expect(priv.erasing).toBe(false);
		expect(controller.idle, "the pane can never be reloaded again").toBe(true);
	});

	it("and takes the reticle with it", () => {
		setMouseInk(true);
		priv.showCursor(sample(10, 10), "mouse");
		eraseContact("mouse");
		priv.tools = toolsStub();
		expect(cursorStyle.display).toBe("block");

		blur();

		expect(cursorStyle.display).toBe("none");
		expect(scroller.classList.contains("handwriting-pdf-hover")).toBe(false);
	});

	it("and COMMITS the stroke drawn so far, handing the wet trail off", () => {
		inkContact();
		priv.tools = toolsStub();
		const wet = wetStub();
		priv.pair = wet.pair;
		priv.wetHostPage = 1;
		priv.wetHighlighter = true;
		expect(priv.strokePageNumber, "the ink contact never took").toBe(1);

		blur();

		expect(wet.wetCleared, "the wet ink stayed on the page after the handoff").toEqual([
			[600, 800],
		]);
		expect(wet.tailCleared, "the predicted tail stayed on the page").toEqual([[600, 800]]);
		expect(priv.wetHighlighter, "the wash stayed dressed for the next gesture").toBe(false);
		expect(ops.length, "the partial stroke vanished instead of committing").toBe(1);
		const op = ops[0] as Extract<InkOp, { type: "add" }>;
		expect(op.type).toBe("add");
		expect(op.path).toBe("doc-1");
		expect(op.strokes.length).toBe(1);
		expect(op.strokes[0]?.page, "the commit lost the page the stroke was drawn on").toBe(1);
		expect(controller.idle).toBe(true);
	});

	it("and a pane closed mid-stroke (unmount) COMMITS the stroke drawn so far, as the blur does", () => {
		inkContact();
		priv.tools = Object.assign(toolsStub(), { destroy: () => {} });
		const wet = wetStub();
		Object.assign(wet.pair.wetCanvas, { remove: () => {} });
		Object.assign(wet.pair.headCanvas, { remove: () => {} });
		priv.pair = wet.pair;
		priv.wetHostPage = 1;
		expect(priv.strokePageNumber, "the ink contact never took").toBe(1);

		controller.unmount();

		expect(ops.length, "the stroke in flight at the close vanished instead of committing").toBe(1);
		const op = ops[0] as Extract<InkOp, { type: "add" }>;
		expect(op.type).toBe("add");
		expect(op.path).toBe("doc-1");
		expect(op.strokes.length).toBe(1);
		expect(op.strokes[0]?.page, "the commit lost the page the stroke was drawn on").toBe(1);
	});

	it("and the stroke committed at the close reaches the PDF store's sidecar write", async () => {
		const id = "doc-1";
		const sidecar = `.handwriting/${id}.json`;
		const adapter = new FakeAdapter();
		const store = new PageStore({ vault: { adapter } });
		const pdf = new PdfInkStore();
		pdf.attachHost({ load: (key) => store.load(key), schedule: (key, data) => store.schedule(key, data), notice() {} });
		await pdf.ensureLoaded(id);
		Object.assign(controller, {
			allStrokes: () => pdf.strokes(id),
			onOp: (op: InkOp, mode: string) => {
				ops.push(op);
				const next = applyOp(pdf.strokes(id), op);
				if (mode === "live") pdf.replaceAllLive(id, next); else pdf.replaceAll(id, next);
			},
		});
		inkContact();
		priv.tools = Object.assign(toolsStub(), { destroy: () => {} });
		const wet = wetStub();
		Object.assign(wet.pair.wetCanvas, { remove: () => {} });
		Object.assign(wet.pair.headCanvas, { remove: () => {} });
		priv.pair = wet.pair;
		priv.wetHostPage = 1;

		controller.unmount();
		await store.flush();

		const written = adapter.files.get(sidecar);
		expect(written, "nothing was written for the document after the close").toBeDefined();
		const persisted = parsePage(written!, id).data.strokes;
		expect(persisted.length, "the written page does not hold the stroke drawn before the close").toBe(1);
		expect(persisted[0]?.page).toBe(1);
	});

	it("and a pane closed mid-stroke leaves no ownership timer running once the test is torn down", () => {
		const router = (controller as unknown as { router: { ownershipDisarmTimer: unknown } | null }).router;
		expect(router, "the bind built no router").not.toBeNull();
		inkContact();
		priv.tools = Object.assign(toolsStub(), { destroy: () => {} });
		const wet = wetStub();
		Object.assign(wet.pair.wetCanvas, { remove: () => {} });
		Object.assign(wet.pair.headCanvas, { remove: () => {} });
		priv.pair = wet.pair;
		priv.wetHostPage = 1;

		controller.unmount();
		expect(router!.ownershipDisarmTimer, "the close did not end the stroke through the router").not.toBeNull();

		teardownSurface();
		expect(router!.ownershipDisarmTimer, "the router's ownership timer outlives the test's teardown").toBeNull();
	});

	it("clears the wet layer's own box on both pen-up exits, with Boox OFF", () => {
		expect(predictionEinkOn(), "the e-ink toggle was on, so this proves nothing").toBe(false);

		inkContact();
		priv.tools = toolsStub();
		const committed = wetStub();
		priv.pair = committed.pair;
		priv.wetHostPage = 1;
		blur();
		expect(
			committed.wetCalls,
			"the commit handoff took the whole-canvas clear, damaging the whole canvas"
		).toEqual(["clearStroke"]);
		expect(committed.tailCalls, "the tail stayed on the whole-canvas clear").toEqual([
			"clear",
		]);
		expect(
			committed.tailCleared,
			"the tail's clear was not handed the size, so the fallback is disarmed"
		).toEqual([[600, 800]]);

		inkContact();
		const abandoned = wetStub();
		priv.pair = abandoned.pair;
		priv.wetHostPage = 1;
		controller.forgetHistory();
		expect(
			abandoned.wetCalls,
			"clearWetTrail took the whole-canvas clear"
		).toEqual(["clearStroke"]);
		expect(abandoned.tailCalls).toEqual(["clear"]);
		expect(abandoned.tailCleared).toEqual([[600, 800]]);
	});

	it("and the in-place document switch stands down exactly the same things", () => {
		setMouseInk(true);
		priv.showCursor(sample(10, 10), "mouse");
		inkContact("mouse");
		const tools = toolsStub();
		priv.tools = tools;
		const wet = wetStub();
		priv.pair = wet.pair;
		priv.wetHostPage = 1;
		expect(cursorStyle.display).toBe("block");

		controller.forgetHistory();

		expect(tools.inking).toEqual([false]);
		expect(cursorStyle.display, "the switch carried the reticle onto the new file").toBe(
			"none"
		);
		expect(scroller.classList.contains("handwriting-pdf-hover")).toBe(false);
		expect(wet.wetCleared, "the old file's wet trail stayed over the new one").toEqual([
			[600, 800],
		]);
		expect(controller.idle).toBe(true);
		expect(ops).toEqual([]);
	});

	it("a blur with nothing live is still byte-for-byte a no-op on the strip", async () => {
		const tools = toolsStub();
		priv.tools = tools;

		blur();
		await new Promise<void>((r) => queueMicrotask(() => r()));

		expect(tools.inking).toEqual([]);
		expect(tools.refreshes).toBe(0);
	});
});

describe("PdfInkController: the pen off on a pdf claims nothing", () => {
	let uninstallWindow: () => void = () => {};
	beforeAll(() => {
		uninstallWindow = installFakeWindow();
	});
	afterAll(() => {
		uninstallWindow();
	});

	let controller: PdfInkController;
	let priv: { tools: unknown; builder: unknown; pair: unknown; wetHostPage: number };
	let ops: InkOp[];
	let scroller: ReturnType<typeof fakeEl>;
	let prevented: number;

	function toolsStub(): { inking: boolean[]; setInking(on: boolean): void; refresh(): void; closeInkSliders(): void } {
		const stub = {
			inking: [] as boolean[],
			setInking: (on: boolean) => void stub.inking.push(on),
			refresh: () => {},
			closeInkSliders: () => {},
		};
		return stub;
	}

	beforeEach(() => {
		resetTipModeForTest();
		resetPenInkForTest();
		setPenReticle(true);
		setMouseInk(false);
		prevented = 0;
		const el = fakeEl() as ReturnType<typeof fakeEl> & Record<string, unknown>;
		el.querySelector = () => null;
		el.createDiv = cursorChildren(() => ({
			setAttribute: () => {},
			remove: () => {},
			classList: { add: () => {}, remove: () => {}, toggle: () => {} },
			setCssStyles: () => {},
			parentElement: el,
		}));
		scroller = el;
		probe.current = {
			scroller: el,
			scaleFactor: SCALE,
			scaleSource: "test",
			pages: [
				{ pageNumber: 1, leftPx: 0, topPx: 0, widthPx: 600, heightPx: 800, hasCanvas: true },
			],
		};
		const win = {
			devicePixelRatio: 1,
			navigator: { userAgent: "", platform: "", maxTouchPoints: 0 },
			setTimeout: (fn: () => void, ms?: number) => setTimeout(fn, ms),
			clearTimeout: (id: unknown) => clearTimeout(id as ReturnType<typeof setTimeout>),
			cancelAnimationFrame: () => {}, requestAnimationFrame: () => 0,
			getComputedStyle: () => ({ position: "relative" }),
		};
		ops = [];
		controller = new PdfInkController(
			{} as HTMLElement,
			win as unknown as Window,
			() => [],
			() => "doc-1",
			() => [],
			(op) => void ops.push(op)
		);
		priv = controller as unknown as typeof priv;
		(controller as unknown as { bindTo(el: unknown): void }).bindTo(el);
		priv.tools = toolsStub();
	});

	afterEach(() => {
		(controller as unknown as { router: { dispose(): void } | null }).router?.dispose();
		resetPenInkForTest();
		resetTipModeForTest();
		setPenReticle(true);
	});

	function penDown(): void {
		setTipMode("nib");
		const h = scroller.handlers.get("pointerdown");
		if (!h) throw new Error("the router registered no pointerdown handler");
		const ev = penEvent("pointerdown", 100) as unknown as Record<string, unknown>;
		ev.preventDefault = () => void prevented++;
		h(ev as unknown as Event);
	}

	function mouseEvent(type: string, timestamp: number, pointerId: number, buttons: number): PointerEvent {
		const ev = penEvent(type, timestamp, {
			pointerType: "mouse",
			pointerId,
			buttons,
		}) as unknown as PointerEvent & { defaultPrevented: boolean };
		let wasPrevented = false;
		Object.defineProperty(ev, "defaultPrevented", { configurable: true, get: () => wasPrevented });
		ev.preventDefault = () => {
			wasPrevented = true;
			prevented++;
		};
		return ev;
	}

	it("hands a pen contact back to the viewer while the pen is off", () => {
		setPenInk(false);

		penDown();

		expect(priv.builder, "the pdf built a stroke with the pen off").toBe(null);
		expect(controller.idle, "the pdf claimed a gesture with the pen off").toBe(true);
		expect(prevented, "the contact was eaten instead of handed to the viewer").toBe(0);
		expect(ops).toEqual([]);
	});

	it("and inks again the moment the pen comes back on", () => {
		setPenInk(false);
		penDown();
		expect(controller.idle).toBe(true);

		setPenInk(true);
		penDown();

		expect(priv.builder, "the pdf refused the pen after it was turned back on").not.toBe(null);
		expect(controller.idle).toBe(false);
		expect(prevented, "a claimed contact was left to the viewer").toBeGreaterThan(0);
	});

	it("preserves a claimed pdf mouse through the registered Keyboard pause fanout", () => {
		setTipMode("nib");
		setMouseInk(true);
		setPenInk(true);
		priv.pair = {
			wetCanvas: { setCssProps: () => {} },
			headCanvas: { setCssProps: () => {} },
			wet: { clear: () => {}, clearStroke: () => {} },
			tail: { clear: () => {}, clearAll: () => {} },
		};
		priv.wetHostPage = 1;
		priv.tools = toolsStub();
		const fire = (ev: PointerEvent) => scroller.handlers.get(ev.type)!(ev);
		const down = mouseEvent("pointerdown", 100, 41, 1);
		fire(down);
		expect(controller.idle).toBe(false);
		const undo = addStripSurface(() => {}, undefined, undefined, undefined, (preserveMouse) =>
			controller.endLiveStroke(preserveMouse)
		);
		try {
			setPenInk(false);
			endLiveStrokesEverywhere(true);
			expect(controller.idle, "Keyboard pause force-finished the PDF mouse").toBe(false);
			expect(ops).toEqual([]);
			fire(mouseEvent("pointermove", 108, 41, 1));
			fire(mouseEvent("pointerrawupdate", 112, 41, 1));
			const up = mouseEvent("pointerup", 120, 41, 0);
			fire(up);
			expect(ops.length, "the owned mouse did not commit at its own lift").toBe(1);
			expect(controller.idle).toBe(true);
			expect(up.defaultPrevented).toBe(true);
			const fresh = mouseEvent("pointerdown", 128, 42, 1);
			fire(fresh);
			expect(fresh.defaultPrevented, "a paused fresh mouse was claimed").toBe(false);
			expect(ops.length).toBe(1);
		} finally {
			undo();
		}
	});

	it("commits a live pdf stroke when the pen goes off under it", () => {
		setTipMode("nib");
		penDown();
		const wetCleared: number[][] = [];
		priv.pair = {
			wetCanvas: { setCssProps: () => {} },
			headCanvas: { setCssProps: () => {} },
			wet: {
				clear: (w: number, h: number) => void wetCleared.push([w, h]),
				clearStroke: (w: number, h: number) => void wetCleared.push([w, h]),
			},
			tail: { clear: () => {}, clearAll: () => {} },
		};
		priv.wetHostPage = 1;
		const tools = toolsStub();
		priv.tools = tools;
		expect(controller.idle, "the ink contact never took").toBe(false);

		const undo = addStripSurface(
			() => {},
			undefined,
			undefined,
			undefined,
			() => controller.endLiveStroke()
		);
		try {
			setPenInk(false);
			endLiveStrokesEverywhere();
		} finally {
			undo();
		}

		expect(ops.length, "the live pdf stroke vanished when the pen went off").toBe(1);
		const op = ops[0] as Extract<InkOp, { type: "add" }>;
		expect(op.type).toBe("add");
		expect(op.path).toBe("doc-1");
		expect(op.strokes[0]?.page).toBe(1);
		expect(controller.idle).toBe(true);
		expect(tools.inking).toEqual([false]);
	});

	it("and main.ts really registers that fan-out for every open pdf pane", () => {
		const src = [mainSrc, onloadSrc].join("\n");
		const from = src.indexOf("addStripSurface(");
		expect(from, "main.ts no longer registers a strip surface at all").toBeGreaterThan(-1);
		const to = src.indexOf('this.app.workspace.on("file-open"', from);
		expect(to, "the anchor after the registration moved").toBeGreaterThan(from);
		expect(
			src.slice(from, to),
			"main.ts registers no end-live-stroke callback, so a pdf stroke survives the pen going off"
		).toContain("c.endLiveStroke(preserveMouse)");
	});
});

describe("PdfInkController band", () => {
	const VIEW_W = 1200;
	const VIEW_H = 800;
	const MARGIN = 200;
	const PAGE_W = 6000;
	const PAGE_H = 8000;

	interface Rec {
		transforms: number[][];
		clears: number[][];
		strokeRects: number[][];
	}

	function fakeCtx(): { ctx: CanvasRenderingContext2D; rec: Rec } {
		const rec: Rec = { transforms: [], clears: [], strokeRects: [] };
		const target: Record<string, unknown> = {
			setTransform: (a: number, b: number, c: number, d: number, e: number, f: number) =>
				void rec.transforms.push([a, b, c, d, e, f]),
			clearRect: (x: number, y: number, w: number, h: number) => void rec.clears.push([x, y, w, h]),
			strokeRect: (x: number, y: number, w: number, h: number) => void rec.strokeRects.push([x, y, w, h]),
		};
		const ctx = new Proxy(target, {
			get: (t, p) => (p in t ? t[p as string] : () => undefined),
			set: (t, p, v) => {
				t[p as string] = v;
				return true;
			},
		});
		return { ctx: ctx as unknown as CanvasRenderingContext2D, rec };
	}

	interface FakeCanvas {
		width: number;
		height: number;
		css: Record<string, string>;
		rec: Rec;
		parentElement: unknown;
	}

	function makeCanvas(parent: unknown): FakeCanvas & Record<string, unknown> {
		const { ctx, rec } = fakeCtx();
		const c: FakeCanvas & Record<string, unknown> = {
			width: 300,
			height: 150,
			css: {},
			rec,
			parentElement: parent,
			setAttribute: () => {},
			remove() {
				c.parentElement = null;
			},
			getContext: () => ctx,
			setCssStyles: (s: Record<string, string>) => Object.assign(c.css, s),
			setCssProps: () => {},
			toggleClass: () => {},
			classList: { add: () => {}, remove: () => {} },
			addEventListener: () => {},
		};
		return c;
	}

	let scroller: Record<string, unknown> & {
		scrollTop: number;
		scrollLeft: number;
		handlers: Map<string, (e: unknown) => void>;
	};
	type FakePage = Record<string, unknown> & { children: FakeCanvas[] };
	let pages: Map<number, FakePage>;
	let pageEl: FakePage;
	let controller: PdfInkController;
	let priv: {
		mounted: boolean;
		frame: unknown;
		band: { left: number; top: number; width: number; height: number } | null;
		sync(): void;
		syncBand(el: unknown): boolean;
		attachPair(el: unknown, box: unknown): unknown;
		bindTo(el: unknown): void;
		penDown(s: PenSample): void;
		penUp(): void;
		selected: string[];
		selectionPage: number;
	};
	let strokes: InkStroke[];
	let win: { devicePixelRatio: number } & Record<string, unknown>;
	let layoutReads = 0;
	let uninstallWindow: (() => void) | null = null;

	function committed(): FakeCanvas {
		const c = pageEl.children[0];
		if (!c) throw new Error("no committed canvas was ever created");
		return c;
	}

	function attachedOn(pageNumber: number): FakeCanvas[] {
		const p = pages.get(pageNumber);
		return p ? p.children.filter((c) => c.parentElement !== null) : [];
	}

	function lastTransform(c: FakeCanvas): number[] {
		const t = c.rec.transforms[c.rec.transforms.length - 1];
		if (!t) throw new Error("nothing was ever drawn on this canvas");
		return [t[0]!, t[4]!, t[5]!];
	}

	function paints(c: FakeCanvas): number {
		return c.rec.transforms.length;
	}

	function scrollTo(top: number): void {
		scroller.scrollTop = top;
		const h = scroller.handlers.get("scroll");
		if (!h) throw new Error("bindTo registered no scroll listener");
		h({});
	}

	beforeEach(() => {
		resetTipModeForTest();
		uninstallWindow = installFakeWindow();
		strokes = [inkAt("b1"), { ...inkAt("b2"), page: 2 }];
		function makePage(): FakePage {
			const children: FakeCanvas[] = [];
			const p: FakePage = {
				children,
				clientWidth: PAGE_W,
				clientHeight: PAGE_H,
				createEl: () => {
					const c = makeCanvas(p);
					children.push(c);
					return c;
				},
				appendChild: () => {},
				get lastElementChild() {
					return children[children.length - 1];
				},
				setCssStyles: () => {},
				querySelectorAll: () => [],
			};
			return p;
		}
		pages = new Map([
			[1, makePage()],
			[2, makePage()],
		]);
		pageEl = pages.get(1)!;
		const handlers = new Map<string, (e: unknown) => void>();
		scroller = {
			handlers,
			scrollTop: 0,
			scrollLeft: 0,
			clientWidth: VIEW_W,
			clientHeight: VIEW_H,
			scrollWidth: PAGE_W,
			scrollHeight: PAGE_H * 2,
			style: { touchAction: "" },
			contains: () => false,
			setPointerCapture: () => {},
			releasePointerCapture: () => {},
			classList: { add: () => {}, remove: () => {}, contains: () => false },
			querySelector: (sel: string) => {
				const n = Number(/data-page-number="(\d+)"/.exec(sel)?.[1] ?? 0);
				return pages.get(n) ?? null;
			},
			addEventListener: (t: string, h: (e: unknown) => void) => void handlers.set(t, h),
			removeEventListener: () => {},
			getBoundingClientRect: () => ({ left: 0, top: 0, width: VIEW_W, height: VIEW_H }),
			setCssStyles: () => {},
		};
		layoutReads = 0;
		for (const k of ["clientWidth", "clientHeight", "scrollWidth", "scrollHeight"] as const) {
			let v = scroller[k] as number;
			Object.defineProperty(scroller, k, {
				configurable: true,
				get: () => {
					layoutReads++;
					return v;
				},
				set: (n: number) => {
					v = n;
				},
			});
		}
		probe.current = {
			scroller,
			scaleFactor: SCALE,
			scaleSource: "test",
			pages: [
				{
					pageNumber: 1,
					leftPx: 0,
					topPx: 0,
					widthPx: PAGE_W,
					heightPx: PAGE_H,
					hasCanvas: true,
				},
				{
					pageNumber: 2,
					leftPx: 0,
					topPx: PAGE_H,
					widthPx: PAGE_W,
					heightPx: PAGE_H,
					hasCanvas: true,
				},
			],
		};
		let rafDepth = 0;
		win = {
			devicePixelRatio: 2,
			navigator: { userAgent: "", platform: "", maxTouchPoints: 0 },
			setTimeout: () => 0,
			clearTimeout: () => {},
			requestAnimationFrame: (fn: (t: number) => void) => {
				if (rafDepth > 0) return 0;
				rafDepth++;
				try {
					fn(0);
				} finally {
					rafDepth--;
				}
				return 0;
			},
			getComputedStyle: () => ({ position: "relative" }),
		};
		controller = new PdfInkController(
			{} as HTMLElement,
			win as unknown as Window,
			() => strokes,
			() => "doc-1",
			() => strokes,
			() => {}
		);
		priv = controller as unknown as typeof priv;
		priv.mounted = true;
		priv.bindTo(scroller);
		priv.sync();
	});

	afterEach(() => {
		(controller as unknown as { router: { dispose(): void } | null }).router?.dispose();
		uninstallWindow?.();
		uninstallWindow = null;
	});

	it("at a zoom that dwarfs the cap, the band still gets a full device pixel", () => {
		const [backing] = lastTransform(committed());
		expect(backing, "the committed canvas was rasterised below screen resolution at high zoom").toBe(2);
		expect(committed().width).toBe((VIEW_W + MARGIN) * 2);
		expect(committed().height).toBe((VIEW_H + MARGIN) * 2);
	});

	it("the wet pair and the committed canvas agree on band and backing", () => {
		const box = { pageNumber: 1, leftPx: 0, topPx: 0, widthPx: PAGE_W, heightPx: PAGE_H };
		priv.attachPair(pageEl, box);
		const wet = pageEl.children[1]!;
		const head = pageEl.children[2]!;
		const c = committed();
		for (const [name, other] of [
			["wet", wet],
			["head", head],
		] as const) {
			expect(other.css, `the ${name} canvas sits somewhere else than the committed ink`).toEqual(c.css);
			expect(other.width, `the ${name} canvas has a different backing`).toBe(c.width);
			expect(other.height, `the ${name} canvas has a different backing`).toBe(c.height);
			expect(lastTransform(other), `the ${name} canvas draws page units elsewhere`).toEqual(
				lastTransform(c)
			);
		}
	});

	it("attachPair clears the pair when the band translates without changing size", () => {
		const box = { pageNumber: 1, leftPx: 0, topPx: 0, widthPx: PAGE_W, heightPx: PAGE_H };
		scrollTo(1000);
		priv.attachPair(pageEl, box);
		const wet = pageEl.children[1]!;
		const clearsBefore = wet.rec.clears.length;
		const sizeBefore = [wet.width, wet.height];

		scrollTo(4000);
		priv.attachPair(pageEl, box);

		expect(
			[wet.width, wet.height],
			"the band's size changed too - this test needs a pure translation"
		).toEqual(sizeBefore);
		expect(
			wet.rec.clears.length,
			"a same-sized band translation rewrote the transform without clearing standing pixels"
		).toBeGreaterThan(clearsBefore);
	});

	it("a scroll inside the band repositions nothing, and one past it repaints once", () => {
		const before = paints(committed());
		const box0 = { ...committed().css };
		const reads = layoutReads;
		scrollTo(40);
		expect(layoutReads - reads, "the scroll listener read the scroller's size").toBe(0);
		expect(paints(committed()), "an ordinary scroll re-rasterised the page").toBe(before);
		expect(committed().css, "an ordinary scroll moved the canvas").toEqual(box0);

		scrollTo(1500);
		expect(paints(committed()), "a scroll past the margin did not repaint - or repainted twice").toBe(
			before + 1
		);
		expect(committed().css.top, "the band did not follow the viewport").not.toBe(box0.top);
	});

	it("a page point lands in the same place before and after a band move", () => {
		const pagePoint = 300;
		const screenOf = (): number => {
			const c = committed();
			const [backing, offY] = [lastTransform(c)[0]!, lastTransform(c)[2]!];
			const cssTop = (parseFloat(c.css.top ?? "0") / 100) * PAGE_H;
			return cssTop + (pagePoint * SCALE * backing + offY) / backing;
		};
		const at0 = screenOf();
		expect(at0).toBeCloseTo(pagePoint * SCALE, 6);
		scrollTo(3000);
		expect(screenOf(), "the ink moved on the page when the band moved under it").toBeCloseTo(at0, 6);
	});

	it("a live gesture freezes the band until pen-up", () => {
		setTipMode("nib");
		priv.penDown(sample(150, 150));
		const box0 = { ...committed().css };
		const before = paints(committed());
		expect(priv.syncBand(scroller), "syncBand moved the band during a stroke").toBe(false);
		scrollTo(4000);
		expect(committed().css, "the canvas moved under a live stroke").toEqual(box0);
		expect(paints(committed())).toBe(before);
		priv.penUp();
		scrollTo(4000);
		expect(committed().css.top, "the band stayed frozen after the gesture ended").not.toBe(box0.top);
	});

	it("the band follows a pan while the pan is still happening", () => {
		setTipMode("pan");
		priv.penDown(sample(150, 150));
		const box0 = { ...committed().css };
		scrollTo(3000);
		expect(committed().css.top, "the band froze under the one gesture that scrolls").not.toBe(box0.top);
		priv.penUp();
	});

	for (const mode of ["pan", "space"] as const) {
		it(`a ${mode} gesture releases the band when it ends`, () => {
			expect(attachedOn(2), "page 2 was in the band before the scroll").toEqual([]);
			setTipMode(mode);
			priv.penDown(sample(150, 150));
			priv.penUp();
			expect(priv.frame, `a ${mode} gesture left its frozen frame behind`).toBeNull();
			scrollTo(9000);
			expect(priv.band?.top, `the band never moved again after a ${mode}`).toBeGreaterThan(1000);
			expect(
				attachedOn(2).length,
				`the page scrolled to after a ${mode} was given no ink canvas`
			).toBeGreaterThan(0);
		});
	}

	it("a page resized before the repaint keeps its canvas over the same part of it", () => {
		const boxOf = (w: number, h: number): Record<string, number> => {
			const css = committed().css;
			const frac = (v: string | undefined, of: number): number => {
				const n = parseFloat(v ?? "0");
				return (v ?? "").trim().endsWith("%") ? n / 100 : n / of;
			};
			return {
				left: frac(css.left, w),
				top: frac(css.top, h),
				width: frac(css.width, w),
				height: frac(css.height, h),
			};
		};
		scroller.scrollLeft = 2000;
		scrollTo(3000);
		const before = boxOf(PAGE_W, PAGE_H);
		expect(before.top, "the band sat at the page's top edge, where this cannot fail").toBeGreaterThan(0);
		expect(before.left, "the band sat at the page's left edge, where this cannot fail").toBeGreaterThan(0);
		pageEl.clientWidth = PAGE_W * 1.25;
		pageEl.clientHeight = PAGE_H * 1.25;
		expect(boxOf(PAGE_W * 1.25, PAGE_H * 1.25), "the canvas came off the page when the page resized").toEqual(
			before
		);
	});

	it("every page in one band is rasterised at one backing, inside one budget", () => {
		win.devicePixelRatio = 3;
		scrollTo(7900);
		const top = attachedOn(1);
		const bottom = attachedOn(2);
		expect(top.length, "page 1 left the band at the seam").toBeGreaterThan(0);
		expect(bottom.length, "page 2 never entered the band at the seam").toBeGreaterThan(0);
		const backing = lastTransform(top[0]!)[0]!;
		expect(lastTransform(bottom[0]!)[0], "the two pages sharing a band drew at different resolutions").toBe(
			backing
		);
		const held = [...top, ...bottom].reduce((n, c) => n + c.width * c.height, 0);
		const budget = (VIEW_W + MARGIN * 2) * (VIEW_H + MARGIN * 2) * backing * backing;
		expect(held, "the canvases in one band held more pixels than the band's own budget").toBeLessThanOrEqual(
			Math.ceil(budget)
		);
		expect(held, "the cap bounded each canvas instead of the band").toBeLessThanOrEqual(10_000_000);
	});

	it("a selection's outline comes back when its page re-enters the band", () => {
		priv.selected = ["b2"];
		priv.selectionPage = 2;
		expect(attachedOn(2), "page 2 was already in the band").toEqual([]);
		scrollTo(9000);
		const drew = pages.get(2)!.children.some((c) => c.rec.strokeRects.length > 0);
		expect(drew, "the selection outline never came back with the page").toBe(true);
	});

	it("a scroller with no size releases every page canvas", () => {
		expect(attachedOn(1).length, "page 1 had no canvas to release").toBeGreaterThan(0);
		scroller.clientWidth = 0;
		scroller.clientHeight = 0;
		(controller as unknown as { invalidateProbe(): void }).invalidateProbe();
		priv.sync();
		expect(attachedOn(1), "a background tab kept a full-page backing store").toEqual([]);
		expect(attachedOn(2)).toEqual([]);
		expect(committed().width * committed().height, "the backing store outlived the canvas").toBe(0);
	});

	it("a controller that has not measured yet still covers whole pages", () => {
		const unmeasured = priv as unknown as {
			band: unknown;
			bandBoxFor(p: { leftPx: number; topPx: number; widthPx: number; heightPx: number }): unknown;
		};
		unmeasured.band = null;
		expect(
			unmeasured.bandBoxFor({ leftPx: 0, topPx: 0, widthPx: PAGE_W, heightPx: PAGE_H }),
			"an unmeasured surface stopped drawing instead of degrading to the whole page"
		).toEqual({ left: 0, top: 0, width: PAGE_W, height: PAGE_H });
	});

	it("a snip is capped at its own 4M, not at the overlay's", () => {
		const pts = [0, 1500, 2900].map((v, i) => ({ x: v, y: v, pressure: 0.5, t: i * 8 }));
		strokes = [{ ...inkAt("big"), points: pts, bbox: computeBBox(pts, 4) }];
		priv.selected = ["big"];
		priv.selectionPage = 1;
		const peak = { w: 0, h: 0 };
		const g2 = globalThis as unknown as Record<string, unknown>;
		const hadCreateEl = "createEl" in g2;
		g2.createEl = (): unknown => ({
			set width(v: number) {
				peak.w = Math.max(peak.w, v);
			},
			get width() {
				return peak.w;
			},
			set height(v: number) {
				peak.h = Math.max(peak.h, v);
			},
			get height() {
				return peak.h;
			},
			getContext: () => fakeCtx().ctx,
			toBlob: (cb: (b: unknown) => void) => cb(null),
		});
		try {
			return controller.snipSelection().then(() => {
				expect(peak.w * peak.h, "the snip never got as far as sizing a canvas").toBeGreaterThan(0);
				expect(
					peak.w * peak.h,
					"the snip was still sharing the overlay's raised cap"
				).toBeLessThanOrEqual(4_000_000);
				expect(peak.w * peak.h, "the crop was too small to be capped by anything").toBeGreaterThan(
					3_000_000
				);
			});
		} finally {
			if (!hadCreateEl) delete g2.createEl;
		}
	});

	it("a page outside the band is never given a canvas to take away", () => {
		expect(pages.get(2)!.children, "an off-band page had a canvas built and then removed").toEqual([]);
	});

	it("a page outside the band drops its canvas", () => {
		expect(committed().parentElement).not.toBeNull();
		probe.current = {
			...(probe.current as Record<string, unknown>),
			pages: [
				{
					pageNumber: 1,
					leftPx: 0,
					topPx: 40000,
					widthPx: PAGE_W,
					heightPx: PAGE_H,
					hasCanvas: true,
				},
			],
		};
		(controller as unknown as { invalidateProbe(): void }).invalidateProbe();
		priv.sync();
		expect(committed().parentElement, "an off-screen page kept its backing store").toBeNull();
	});
});

describe("PdfInkController: a viewer rebuilt under a space move or a lasso drag saves the move as a lift does", () => {
	let uninstallWindow: () => void = () => {};
	beforeAll(() => {
		uninstallWindow = installFakeWindow();
	});
	afterAll(() => uninstallWindow());
	afterEach(() => resetTipModeForTest());

	const at = (x: number, y: number): PenSample => ({ x, y, pressure: 0.5, timestamp: 0, tiltX: 0, tiltY: 0 });

	function rig() {
		resetTipModeForTest();
		const points = Array.from({ length: 50 }, (_, i) => ({ x: 100 + (i % 11), y: 100 + (i % 11), pressure: 0.5, t: i }));
		const original: InkStroke = { id: "picked", points, bbox: computeBBox(points, 2), tool: "pen", color: "#000000", width: 2, createdAt: 0, page: 1 };
		let ink: InkStroke[] = [original];
		const el = fakeEl() as ReturnType<typeof fakeEl> & Record<string, unknown>;
		el.querySelector = () => null;
		el.createDiv = () => ({ setAttribute() {}, remove() {}, classList: { add() {}, remove() {}, toggle() {} }, setCssStyles() {}, parentElement: el });
		probe.current = { scroller: el, scaleFactor: 2, scaleSource: "test", pages: [{ pageNumber: 1, leftPx: 0, topPx: 0, widthPx: 600, heightPx: 800, hasCanvas: true }] };
		const frames = new Map<number, () => void>();
		let next = 0;
		const win = {
			devicePixelRatio: 1, navigator: { userAgent: "", platform: "", maxTouchPoints: 0 },
			setTimeout: (fn: () => void, ms?: number) => setTimeout(fn, ms),
			clearTimeout: (id: unknown) => clearTimeout(id as ReturnType<typeof setTimeout>),
			requestAnimationFrame: (fn: () => void) => { frames.set(++next, fn); return next; },
			cancelAnimationFrame: (id: number) => frames.delete(id),
			getComputedStyle: () => ({ position: "relative" }),
		};
		const persist = vi.fn();
		const controller = new PdfInkController({} as HTMLElement, win as unknown as Window,
			(page) => ink.filter((s) => s.page === page), () => "doc-1", () => ink,
			(op) => { ink = applyOp(ink, op); }, () => {}, () => {}, persist);
		const pen = controller as unknown as {
			bindTo(el: unknown): void; wetOn(page: number): unknown; cameraFor(box: unknown): unknown;
			penDown(s: PenSample, ev?: PointerEvent): void; penRaw(s: PenSample[]): void; penUp(ev?: PointerEvent): void;
			historyStep(redo: boolean): boolean; history: { depth: { done: number; undone: number } };
			mounted: boolean; invalidateProbe(): void; sync(): void; boundScroller: unknown;
		};
		pen.bindTo(el);
		const context = { clearRect() {}, save() {}, restore() {}, setLineDash() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {}, strokeRect() {} };
		pen.wetOn = () => ({ wetCanvas: { getContext: () => context }, wet: { clear() {} }, tail: { clear() {} } });
		pen.cameraFor = () => ({ x: 0, y: 0, zoom: 2 });
		const flush = () => { const pending = [...frames.values()]; frames.clear(); pending.forEach((fn) => fn()); };
		const rebuild = () => {
			const rebuilt = fakeEl() as ReturnType<typeof fakeEl> & Record<string, unknown>;
			rebuilt.querySelector = () => null;
			rebuilt.createDiv = el.createDiv;
			probe.current = { ...(probe.current as Record<string, unknown>), scroller: rebuilt };
			pen.mounted = true;
			pen.invalidateProbe();
			pen.sync();
			expect(pen.boundScroller, "the rebuild branch never ran").toBe(rebuilt);
		};
		const picked = () => ink.find((s) => s.id === "picked")!;
		return { controller, pen, persist, flush, rebuild, picked, original };
	}

	function expectMovedThenUndone(r: ReturnType<typeof rig>, dx: number, dy: number, writesBefore: number): void {
		expect(r.pen.history.depth, "the rebuild recorded no move, or more than one").toEqual({ done: 1, undone: 0 });
		expect(r.picked().points[0], "the saved move is not the whole delta").toEqual({ ...r.original.points[0]!, x: r.original.points[0]!.x + dx, y: r.original.points[0]!.y + dy });
		expect(r.persist.mock.calls.length - writesBefore, "the move was not written once").toBe(1);
		expect(r.pen.historyStep(false), "undo found nothing to undo").toBe(true);
		expect(r.picked().points, "undo did not put the ink back").toEqual(r.original.points);
	}

	it("a space move: one move op of the whole delta, one write, and undo puts the ink back", () => {
		const r = rig();
		setTipMode("space");
		const writesBefore = r.persist.mock.calls.length;
		r.pen.penDown(at(300, 100));
		r.pen.penRaw([at(300, 120), at(300, 140)]);
		r.flush();
		r.rebuild();
		expectMovedThenUndone(r, 0, 20, writesBefore);
	});

	it("a lasso drag: one move op of the whole delta, one write, and undo puts the ink back", () => {
		const r = rig();
		r.pen.penDown(at(150, 150), { buttons: 2, button: 2, pointerType: "pen" } as PointerEvent);
		r.pen.penRaw([at(250, 150), at(250, 250), at(150, 250), at(150, 150)]);
		r.pen.penUp();
		expect(r.controller.hasSelection, "precondition: the lasso selected the stroke").toBe(true);
		const writesBefore = r.persist.mock.calls.length;
		r.pen.penDown(at(205, 205));
		r.pen.penRaw([at(225, 235)]);
		r.flush();
		r.rebuild();
		expectMovedThenUndone(r, 10, 15, writesBefore);
	});
});
