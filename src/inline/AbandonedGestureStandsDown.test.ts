import { beforeEach, describe, expect, it, vi } from "vitest";

import { InkOverlayPlugin, releaseTipModes } from "./InkOverlay";
import { SelectionModel } from "../objects/SelectionModel";
import { Camera } from "../camera/Camera";
import { StrokeFrame } from "./StrokeFrame";
import { reticleShown } from "../testUtils/ReticleShown";

interface Proto {
	strokeAbandoned(this: unknown): void;
	cancelFingerInkForPinch(this: unknown): void;
}

interface Layer {
	cleared: number;
}

function makeRig() {
	const noop = (): void => undefined;
	const cursorStyle: Record<string, unknown> = { display: "block" };
	const eraserStyle: Record<string, unknown> = { display: "block" };
	const highlightWetStyle: Record<string, unknown> = { opacity: "0" };
	const layer = (): Layer & { clear: () => void } => {
		const l = { cleared: 0, clear: () => void l.cleared++ };
		return l;
	};
	const wet = layer();
	const highlightWet = layer();
	const tail = {
		cleared: 0, clearAll: () => void tail.cleared++,
		configureInlineBacking: () => undefined,
		placeInline: () => undefined,
		restoreFullSurface: () => undefined,
		prepareLive: () => undefined,
	};
	const inking: boolean[] = [];

	const inst = Object.create(InkOverlayPlugin.prototype) as Record<string, unknown>;

	inst.mode = "lasso";
	inst.builder = { live: true };
	inst.camera = new Camera();
	inst.cssScale = 1;
	inst.cssWidth = 800;
	inst.cssHeight = 600;
	inst.selection = new SelectionModel();
	inst.erased = [{ id: "s1" }];
	inst.erasePieces = new Set(["piece-a", "piece-b"]);
	inst.eraseFrom = [{ id: "s1" }];
	inst.eraseWhole = true;
	inst.lassoPts = [{ x: 1, y: 1 }];
	inst.lassoActive = true;
	inst.dragFrom = { x: 0, y: 0 };
	inst.dragTotal = { dx: 3, dy: 4 };
	inst.spaceLineY = 120;
	inst.spaceIds = ["s1"];
	inst.spaceBounds = { x: 0, y: 0 };
	inst.spacePlan = { y:120,from:0,lineHeight:20 };
	inst.spaceTotalDy = 9;
	inst.panLast = { x: 5, y: 5 };
	inst.hoverWatchdog = null;
	inst.frameTicking = true;
	inst.strokePenGesture = true;
	inst.selectionDeleteKeys = { reset: noop };

	const frame = new StrokeFrame();
	frame.begin();
	inst.frame = frame;

	inst.wet = wet;
	inst.highlightWet = highlightWet;
	inst.tail = tail;
	inst.highlightWetCanvas = {
		setCssStyles: (styles: Record<string, unknown>) =>
			Object.assign(highlightWetStyle, styles),
	};
	inst.penCursorEl = {
		setCssStyles: (styles: Record<string, unknown>) => Object.assign(cursorStyle, styles),
	};
	inst.eraserEl = {
		setCssStyles: (styles: Record<string, unknown>) => Object.assign(eraserStyle, styles),
	};
	inst.mobileTools = {
		setInking: (on: boolean) => void inking.push(on),
		refresh: noop,
		closeInkSliders: noop,
	};
	inst.view = {
		dom: { ownerDocument: { defaultView: { setTimeout: vi.fn(() => 1), clearTimeout: vi.fn() } } },
		scrollDOM: { classList: { add: noop, remove: noop } },
	};

	const proto = InkOverlayPlugin.prototype as unknown as Proto;
	return { inst, proto, cursorStyle, highlightWetStyle, wet, highlightWet, tail, inking };
}

describe("the note surface stands its own gesture down when a stroke is abandoned", () => {
	beforeEach(() => {
		releaseTipModes();
	});

	it("puts the strip chrome back down", () => {
		const rig = makeRig();

		rig.proto.strokeAbandoned.call(rig.inst);

		expect(rig.inking).toEqual([false]);
	});

	it("resets the gesture state, releasing the stroke frame lock", () => {
		const rig = makeRig();
		expect((rig.inst.frame as StrokeFrame).locked).toBe(true);

		rig.proto.strokeAbandoned.call(rig.inst);

		expect(
			(rig.inst.frame as StrokeFrame).locked,
			"the abandoned stroke kept the frame lock, freezing the next note's camera"
		).toBe(false);
		expect(rig.inst.builder).toBe(null);
		expect(rig.inst.mode).toBe("ink");
		expect(rig.inst.lassoPts).toEqual([]);
		expect(rig.inst.spaceLineY).toBe(null);
		expect(rig.inst.spacePlan).toBe(null);
		expect(rig.inst.dragFrom).toBe(null);
		expect(rig.inst.panLast).toBe(null);
	});

	it("clears the abandoned erase gesture's own bookkeeping, not just `erased`", () => {
		const rig = makeRig();

		rig.proto.strokeAbandoned.call(rig.inst);

		expect((rig.inst.erasePieces as Set<string>).size).toBe(0);
		expect(rig.inst.eraseFrom).toEqual([]);
		expect(rig.inst.eraseWhole).toBe(false);
	});

	it("clears the wet layers, so the abandoned stroke stops being painted", () => {
		const rig = makeRig();

		rig.proto.strokeAbandoned.call(rig.inst);

		expect(rig.wet.cleared).toBe(1);
		expect(rig.highlightWet.cleared).toBe(1);
		expect(rig.tail.cleared).toBe(1);
		expect(rig.highlightWetStyle.opacity).not.toBe("0");
	});

	it("takes the reticle with it", () => {
		const rig = makeRig();

		rig.proto.strokeAbandoned.call(rig.inst);

		expect(reticleShown(rig.cursorStyle)).toBe(false);
	});

	it("uses the same full provisional cleanup when a second finger starts pinch", () => {
		const rig = makeRig();

		rig.proto.cancelFingerInkForPinch.call(rig.inst);

		expect(rig.inking).toEqual([false]);
		expect(rig.inst.builder).toBe(null);
		expect((rig.inst.frame as StrokeFrame).locked).toBe(false);
		expect(rig.wet.cleared).toBe(1);
		expect(rig.highlightWet.cleared).toBe(1);
		expect(rig.tail.cleared).toBe(1);
		expect(rig.inst.frameTicking).toBe(false);
		expect(rig.inst.strokePenGesture).toBe(false);
	});
});
