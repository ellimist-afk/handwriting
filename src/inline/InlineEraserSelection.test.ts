import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { InkOverlayPlugin, setInlineTool } from "./InkOverlay";
import { SelectionModel } from "../objects/SelectionModel";
import { resetTipModeForTest, setTipMode } from "./TipMode";
import { DEFAULT_PEN } from "../ink/PenStyle";

const BOUNDS = { x: 0, y: 0, width: 100, height: 100 };
const INSIDE = { x: 50, y: 50 };
const OUTSIDE = { x: 300, y: 300 };

interface Rig {
	penDown(at: { x: number; y: number }, pointerType?: string): void;
	mode(): string;
	grabbed: ReturnType<typeof vi.fn>;
	erased: ReturnType<typeof vi.fn>;
	wetDown: ReturnType<typeof vi.fn>;
	headDown: ReturnType<typeof vi.fn>;
	pressureState(): { gain: number; observesPen: boolean };
	selectionEmpty(): boolean;
}

function makeRig(): Rig {
	const view = Object.create(InkOverlayPlugin.prototype) as Record<string, unknown>;
	const grabbed = vi.fn();
	const erased = vi.fn();

	view.mode = "ink";
	view.scale = 1;
	view.erased = [];
	view.eraseFrom = [];
	view.eraseWhole = true;
	view.penCursorEl = null;
	view.router = null;
	view.mobileTools = null;
	view.penStyle = { ...DEFAULT_PEN };
	view.highlighterStyle = { ...DEFAULT_PEN };
	const wetDown = vi.fn();
	const headDown = vi.fn();
	const wet = {
		shape: true,
		beginStroke: wetDown,
		contactHalfWidth: () => 1,
	};
	view.wet = wet;
	view.highlightWet = wet;
	view.predReal = [];
	view.predLastTail = [];
	view.tail = {
		clear: () => undefined, drawHead: headDown,
		configureInlineBacking: () => undefined,
		placeInline: () => undefined,
		restoreFullSurface: () => undefined,
		prepareLive: () => undefined,
	};
	view.view = { hasFocus: true, focus: () => undefined };
	view.frame = { locked: false, begin: () => undefined, end: () => undefined, cancel: () => undefined };
	view.camera = { screenToWorld: (x: number, y: number) => ({ x, y }), snapshot: { x: 0, y: 0, zoom: 1 } };

	const selection = new SelectionModel();
	selection.selectExactly(["s1"]);
	view.selection = selection;

	view.syncCamera = () => undefined;
	view.captureProbeGeometry = () => undefined;
	view.recordPenDownState = () => undefined;
	view.redrawSelectionUI = () => undefined;
	view.selectionBounds = () => BOUNDS;
	view.lassoDown = grabbed;
	view.filePath = () => "note.md";
	view.startFrameTicker = () => undefined;
	view.ensurePenTools = () => undefined;
	view.probeSample = () => undefined;
	view.showEraserCursor = () => undefined;
	view.eraseAt = erased;

	const proto = InkOverlayPlugin.prototype as unknown as {
		penDown(this: unknown, sample: unknown, ev: unknown): void;
	};
	return {
		penDown(at, pointerType = "pen") {
			const sample = { ...at, pressure: 0.5, timestamp: 0, tiltX: 0, tiltY: 0 };
			const ev = { buttons: 1, button: 0, clientX: at.x, clientY: at.y, pointerType };
			proto.penDown.call(view, sample, ev);
		},
		mode: () => view.mode as string,
		grabbed,
		erased,
		wetDown,
		headDown,
		pressureState: () => ({
			gain: view.strokeGain as number,
			observesPen: view.strokePenGesture as boolean,
		}),
		selectionEmpty: () => selection.isEmpty,
	};
}

describe("a pen landing inside a live selection", () => {
	beforeEach(() => resetTipModeForTest());
	afterEach(() => resetTipModeForTest());

	it("erases when the eraser owns the tip, instead of dragging the selection", () => {
		setTipMode("eraser");
		const rig = makeRig();

		rig.penDown(INSIDE);

		expect(rig.mode()).toBe("erase");
		expect(rig.grabbed).not.toHaveBeenCalled();
		expect(rig.erased).toHaveBeenCalledTimes(1);
	});

	it("still drags the selection under a bare nib", () => {
		setTipMode("nib");
		const rig = makeRig();

		rig.penDown(INSIDE);

		expect(rig.mode()).toBe("lasso");
		expect(rig.grabbed).toHaveBeenCalledTimes(1);
	});

	it("a finger the router claimed inside the box takes the selection: a lasso contact, no ink, the selection kept", () => {
		setTipMode("nib");
		setInlineTool("pen");
		const rig = makeRig();

		rig.penDown(INSIDE, "touch");

		expect(rig.mode()).toBe("lasso");
		expect(rig.grabbed).toHaveBeenCalledTimes(1);
		expect(rig.wetDown).not.toHaveBeenCalled();
		expect(rig.headDown).not.toHaveBeenCalled();
		expect(rig.selectionEmpty(), "the selection kept").toBe(false);
	});

	it("clears a stale selection and inks when the eligible contact is a finger outside the padded box", () => {
		setTipMode("nib");
		setInlineTool("pen");
		const rig = makeRig();

		rig.penDown(OUTSIDE, "touch");

		expect(rig.selectionEmpty(), "the selection cleared").toBe(true);
		expect(rig.mode()).toBe("ink");
		expect(rig.grabbed).not.toHaveBeenCalled();
		expect(rig.wetDown).toHaveBeenCalledTimes(1);
		expect(rig.headDown).toHaveBeenCalledTimes(1);
		expect(rig.pressureState()).toEqual({ gain: 1, observesPen: false });
	});
});

describe("ERASER-FINGER: with the eraser lit a finger never erases", () => {
	beforeEach(() => resetTipModeForTest());
	afterEach(() => resetTipModeForTest());

	it("BR-1: a claimed finger that misses the selection at pen-down: nothing erased, the selection kept, no grab, no ink", () => {
		setTipMode("eraser");
		const rig = makeRig();

		rig.penDown(OUTSIDE, "touch");

		expect(rig.erased, "BR-1: nothing erased (a stroke at OUTSIDE kept)").not.toHaveBeenCalled();
		expect(rig.mode(), "BR-1: not the eraser's gesture").not.toBe("erase");
		expect(rig.selectionEmpty(), "BR-1: the selection kept").toBe(false);
		expect(rig.grabbed, "BR-1: nothing under it to grab").not.toHaveBeenCalled();
		expect(rig.wetDown, "BR-1: no ink").not.toHaveBeenCalled();
	});

	it("a claimed finger inside the box takes the selection as with the nib: a lasso contact, nothing erased, the selection kept", () => {
		setTipMode("eraser");
		const rig = makeRig();

		rig.penDown(INSIDE, "touch");

		expect(rig.erased, "nothing erased").not.toHaveBeenCalled();
		expect(rig.mode()).toBe("lasso");
		expect(rig.grabbed).toHaveBeenCalledTimes(1);
		expect(rig.selectionEmpty(), "the selection kept").toBe(false);
	});

	for (const pointerType of ["pen", "mouse"]) {
		it(`PIN: a ${pointerType} with the eraser lit inside the box erases and dissolves the selection, as today`, () => {
			setTipMode("eraser");
			const rig = makeRig();

			rig.penDown(INSIDE, pointerType);

			expect(rig.mode()).toBe("erase");
			expect(rig.erased).toHaveBeenCalledTimes(1);
			expect(rig.grabbed).not.toHaveBeenCalled();
			expect(rig.selectionEmpty(), "the selection dissolved").toBe(true);
		});
	}
});
