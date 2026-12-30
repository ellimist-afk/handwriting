import { beforeEach, describe, expect, it } from "vitest";

import { InkOverlayPlugin } from "./InkOverlay";
import { InkOp } from "./InkHistory";
import { StrokeBuilder } from "../ink/StrokeBuilder";
import { StrokeIndex } from "../ink/StrokeIndex";
import { DEFAULT_PEN } from "../ink/PenStyle";
import { predictionEinkOn, setPredictionEink } from "./StrokePrediction";

const PATH = "note.md";
const PANE = { width: 800, height: 600 };

function fakeCtx(): CanvasRenderingContext2D {
	return new Proxy(
		{},
		{
			get: () => () => undefined,
			set: () => true,
		}
	) as unknown as CanvasRenderingContext2D;
}

interface Calls {
	wet: string[];
	tail: string[];
	wetSizes: number[][];
	tailSizes: number[][];
}

interface Rig {
	calls: Calls;
	penUp(points: Array<[number, number]>): void;
	ops: InkOp[];
}

function makeRig(): Rig {
	const view = Object.create(InkOverlayPlugin.prototype) as Record<string, unknown>;
	const ops: InkOp[] = [];
	const calls: Calls = { wet: [], tail: [], wetSizes: [], tailSizes: [] };
	const wet = {
		clear: (w: number, h: number) => {
			calls.wet.push("clear");
			calls.wetSizes.push([w, h]);
		},
		clearStroke: (w: number, h: number) => {
			calls.wet.push("clearStroke");
			calls.wetSizes.push([w, h]);
		},
		countPainted: () => 0,
	};

	view.mode = "ink";
	view.builder = null;
	view.container = { find: () => null };
	view.cssWidth = PANE.width;
	view.cssHeight = PANE.height;
	view.strokePenGesture = false;
	view.strokeRawMax = 0;
	view.mouseStroke = false;
	view.rawLastMoveT = 0;
	view.rawLastMoveX = 0;
	view.rawLastMoveY = 0;
	view.frameTicking = false;
	view.scrollsDuringStroke = 0;
	view.scale = 1;
	view.erased = [];
	view.erasePieces = new Set<string>();
	view.eraseFrom = [];
	view.eraseWhole = false;
	view.strokeIndex = new StrokeIndex();
	view.indexDirty = true;
	view.repaintQueued = false;
	view.activeWet = wet;
	view.highlightWet = { ...wet };
	view.highlightWetCanvas = { setCssStyles: () => undefined };
	view.tail = {
		configureInlineBacking: () => undefined,
		placeInline: () => undefined,
		restoreFullSurface: () => undefined,
		prepareLive: () => undefined,
		clear: (w?: number, h?: number) => {
			calls.tail.push("clear");
			calls.tailSizes.push(w === undefined || h === undefined ? [] : [w, h]);
		},
		clearAll: (w: number, h: number) => {
			calls.tail.push("clearAll");
			calls.tailSizes.push([w, h]);
		},
	};
	view.committedCtx = fakeCtx();
	view.highlightCtx = fakeCtx();
	view.damage = { addRect: () => undefined, addAll: () => undefined };
	view.eraserEl = null;
	view.frame = { locked: false, end: () => undefined, cancel: () => undefined };
	view.viewportPan = { x: 0, y: 0 };
	view.previewInkOffset = 0;
	view.boundReadout = { floorX: 0, floorY: 0, bx: 0, width: 0, rawX: 0, cx: 0, rawY: 0, cy: 0,
		dragFrame: false, neverZoomed: false, steady: false, next: 0, fromScale: 0, fromScaleValid: false,
		restCeilX: 0, startX: 0, startY: 0, lastX: 0, lastY: 0, bounded: false, settling: false };
	view.selection = { clear: () => undefined, prune: () => undefined, isEmpty: true };
	view.selectionDeleteKeys = { reset: () => undefined };
	view.lassoPts = [];
	view.camera = {
		snapshot: { x: 0, y: 0, zoom: 1 },
		screenToWorld: (x: number, y: number) => ({ x, y }),
	};
	view.filePath = () => PATH;
	view.view = {};
	view.updateHandwritingPageClass = () => undefined;
	view.repaintPath = () => undefined;
	view.updateExtent = () => undefined;
	view.recordCommitDiagnostics = () => undefined;
	view.scheduleRepaint = () => undefined;
	view.hidePenCursor = () => undefined;
	view.hideEraserCursor = () => undefined;
	view.committedCtxFor = () => fakeCtx();
	view.backingNow = () => 1;
	view.dispatchInk = (op: InkOp) => void ops.push(op);

	const proto = InkOverlayPlugin.prototype as unknown as { penUp(this: unknown): void };

	return {
		calls,
		ops,
		penUp(points) {
			if (points.length > 0) {
				const builder = new StrokeBuilder(
					"pen",
					DEFAULT_PEN.color,
					DEFAULT_PEN.baseWidth
				);
				builder.start(0);
				points.forEach(([x, y], i) => builder.add(x, y, 0.5, i * 8));
				view.builder = builder;
			} else {
				view.builder = null;
			}
			view.mode = "ink";
			view.rawLastMoveT = performance.now();
			proto.penUp.call(view);
		},
	};
}

describe("the note surface's pen-up clears the wet layer's own box, Boox or not", () => {
	beforeEach(() => {
		setPredictionEink(false);
	});

	it("takes clearStroke, not the whole-canvas clear, on the committed handoff", () => {
		const rig = makeRig();
		expect(predictionEinkOn(), "the e-ink toggle was on, so this proves nothing").toBe(false);

		rig.penUp([
			[100, 100],
			[140, 130],
			[180, 100],
			[220, 150],
		]);

		expect(rig.ops.length, "the stroke never committed, so no handoff ran").toBe(1);
		expect(
			rig.calls.wet,
			"pen-up took the whole-canvas clear, which damages the whole canvas on e-ink"
		).toEqual(["clearStroke"]);
		expect(rig.calls.wetSizes, "the clear was not handed the pane's own size").toEqual([
			[PANE.width, PANE.height],
		]);
		expect(rig.calls.tail, "the tail stayed on the whole-canvas clear").toEqual(["clear"]);
		expect(
			rig.calls.tailSizes,
			"the tail's clear was not handed the size, so the fallback is disarmed"
		).toEqual([[PANE.width, PANE.height]]);
	});

	it("takes clearStroke on a contact that finished with nothing to commit", () => {
		const rig = makeRig();
		expect(predictionEinkOn()).toBe(false);

		rig.penUp([]);

		expect(rig.ops, "an empty contact published an op").toEqual([]);
		expect(
			rig.calls.wet,
			"the empty-stroke branch still took the whole-canvas clear"
		).toEqual(["clearStroke"]);
		expect(rig.calls.wetSizes).toEqual([[PANE.width, PANE.height]]);
		expect(rig.calls.tail).toEqual(["clear"]);
		expect(rig.calls.tailSizes).toEqual([[PANE.width, PANE.height]]);
	});

	it("still takes clearStroke with the e-ink toggle ON, which is where it shipped", () => {
		setPredictionEink(true);
		const rig = makeRig();

		rig.penUp([
			[10, 10],
			[60, 40],
		]);

		expect(rig.calls.wet).toEqual(["clearStroke"]);
		expect(rig.calls.tail).toEqual(["clear"]);
		expect(rig.calls.tailSizes).toEqual([[PANE.width, PANE.height]]);
		setPredictionEink(false);
	});
});
