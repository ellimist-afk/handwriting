import { beforeEach, describe, expect, it } from "vitest";

import { InkOverlayPlugin, inlineInk } from "./InkOverlay";
import { InkStroke } from "../ink/Stroke";
import { StrokeBuilder } from "../ink/StrokeBuilder";
import { StrokeIndex } from "../ink/StrokeIndex";
import { DEFAULT_PEN } from "../ink/PenStyle";

const PATH = "note.md";
const OLD_AT = { x: 20, y: 20 };
const FRESH_AT = { x: 400, y: 400 };
const R = 14;

function fakeCtx(): CanvasRenderingContext2D {
	return {
		fillStyle: "",
		strokeStyle: "",
		lineWidth: 0,
		lineCap: "",
		lineJoin: "",
		beginPath() {},
		moveTo() {},
		lineTo() {},
		closePath() {},
		arc() {},
		fill() {},
		stroke() {},
		save() {},
		restore() {},
	} as unknown as CanvasRenderingContext2D;
}

function openedWith(id: string, at: { x: number; y: number }): InkStroke {
	return {
		id,
		tool: "pen",
		color: DEFAULT_PEN.color,
		width: DEFAULT_PEN.baseWidth,
		points: [
			{ x: at.x, y: at.y, pressure: 0.5, t: 0 },
			{ x: at.x + 10, y: at.y, pressure: 0.5, t: 8 },
		],
		bbox: { x: at.x, y: at.y, width: 10, height: 0 },
		createdAt: 0,
	};
}

function contactAt(at: { x: number; y: number }): StrokeBuilder {
	const builder = new StrokeBuilder("pen", DEFAULT_PEN.color, DEFAULT_PEN.baseWidth);
	builder.start(0);
	for (let i = 0; i < 6; i++) {
		builder.add(at.x + i * 2, at.y, 0.5, i * 8);
	}
	return builder;
}

interface Rig {
	draw(at: { x: number; y: number }): readonly InkStroke[];
	eraseAt(at: { x: number; y: number }): void;
	candidatesAt(at: { x: number; y: number }): readonly InkStroke[];
}

function makeRig(): Rig {
	const view = Object.create(InkOverlayPlugin.prototype) as Record<string, unknown>;
	const wet = {
		clear: () => undefined,
		clearStroke: () => undefined,
		countPainted: () => 0,
	};
	view.mode = "ink";
	view.builder = null;
	view.strokePenGesture = false;
	view.strokeRawMax = 0;
	view.rawLastMoveT = 0;
	view.frameTicking = false;
	view.scrollsDuringStroke = 0;
	view.scale = 1;
	view.cssWidth = 800;
	view.cssHeight = 600;
	view.eraseWhole = true;
	view.erased = [];
	view.erasePieces = new Set<string>();
	view.eraseFrom = [];
	view.strokeIndex = new StrokeIndex();
	view.indexDirty = true;
	view.repaintQueued = false;
	view.activeWet = wet;
	view.highlightWet = { ...wet };
	view.highlightWetCanvas = { setCssStyles: () => undefined };
	view.tail = {
		clear: () => undefined, clearAll: () => undefined,
		configureInlineBacking: () => undefined,
		placeInline: () => undefined,
		restoreFullSurface: () => undefined,
		prepareLive: () => undefined,
	};
	view.committedCtx = fakeCtx();
	view.highlightCtx = fakeCtx();
	view.damage = { addRect: () => undefined, addAll: () => undefined };
	view.eraserEl = null;
	view.frame = { locked: false, end: () => undefined };
	view.viewportPan = { x: 0, y: 0 };
	view.boundReadout = { floorX: 0, floorY: 0, bx: 0, width: 0, rawX: 0, cx: 0, rawY: 0, cy: 0,
		dragFrame: false, neverZoomed: false, steady: false, next: 0, fromScale: 0, fromScaleValid: false,
		restCeilX: 0, startX: 0, startY: 0, lastX: 0, lastY: 0, bounded: false, settling: false };
	view.camera = {
		snapshot: { x: 0, y: 0, zoom: 1 },
		screenToWorld: (x: number, y: number) => ({ x, y }),
	};
	view.filePath = () => PATH;
	view.view = {};
	view.updateHandwritingPageClass = () => undefined;
	view.dispatchInk = () => undefined;
	view.repaintPath = () => undefined;
	view.updateExtent = () => undefined;
	view.recordCommitDiagnostics = () => undefined;
	view.scheduleRepaint = () => undefined;

	const proto = InkOverlayPlugin.prototype as unknown as {
		penUp(this: unknown): void;
		eraseAt(this: unknown, sample: unknown): void;
		eraseCandidates(this: unknown, w: { x: number; y: number }, r: number): readonly InkStroke[];
	};
	return {
		draw(at) {
			const before = new Set(inlineInk.strokes(PATH).map((s) => s.id));
			view.builder = contactAt(at);
			view.mode = "ink";
			proto.penUp.call(view);
			return inlineInk.strokes(PATH).filter((s) => !before.has(s.id));
		},
		eraseAt(at) {
			view.mode = "erase";
			proto.eraseAt.call(view, { ...at, pressure: 0.5, timestamp: 0, tiltX: 0, tiltY: 0 });
			view.mode = "ink";
		},
		candidatesAt(at) {
			return proto.eraseCandidates.call(view, at, R);
		},
	};
}

function idsInStore(): string[] {
	return inlineInk.strokes(PATH).map((s) => s.id);
}

describe("erasing a stroke drawn since the file was opened", () => {
	beforeEach(() => {
		inlineInk.applyRemove(PATH, idsInStore());
	});

	it("erases ink present at open, and ink committed after it", () => {
		inlineInk.applyAdd(PATH, [openedWith("old", OLD_AT)]);
		const rig = makeRig();

		expect(rig.candidatesAt(OLD_AT).map((s) => s.id)).toEqual(["old"]);
		rig.eraseAt(OLD_AT);
		expect(idsInStore()).toEqual([]);

		const fresh = rig.draw(FRESH_AT);
		expect(fresh).toHaveLength(1);
		const freshId = fresh[0]!.id;
		expect(idsInStore()).toEqual([freshId]);

		expect(rig.candidatesAt(FRESH_AT).map((s) => s.id)).toEqual([freshId]);
		rig.eraseAt(FRESH_AT);
		expect(idsInStore()).toEqual([]);
	});

	it("erases a fresh stroke with older ink still on the note", () => {
		inlineInk.applyAdd(PATH, [openedWith("old", OLD_AT)]);
		const rig = makeRig();
		rig.candidatesAt(OLD_AT);

		const freshId = rig.draw(FRESH_AT)[0]!.id;
		expect(idsInStore()).toEqual(["old", freshId]);

		rig.eraseAt(FRESH_AT);
		expect(idsInStore()).toEqual(["old"]);
		expect(rig.candidatesAt(OLD_AT).map((s) => s.id)).toEqual(["old"]);
		rig.eraseAt(OLD_AT);
		expect(idsInStore()).toEqual([]);
	});
});
