import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EditorState } from "@codemirror/state";

import {
	InkOverlayPlugin,
	inlineInk,
	releaseMouseInkQuietlyEverywhere,
	releaseTipModes,
	setPenReticle,
	setShapeSnap,
} from "./InkOverlay";
import { SnapPreviewCanvas } from "./SnapPreview";
import { getInkColorHex, setInkColorHex } from "../ink/InkColor";
import { StrokeIndex } from "../ink/StrokeIndex";
import { DEFAULT_PEN } from "../ink/PenStyle";
import { SelectionModel } from "../objects/SelectionModel";
import { Camera } from "../camera/Camera";
import { StrokeFrame } from "./StrokeFrame";
import { setTipMode } from "./TipMode";
import { armMouseInkQuietly } from "./MouseInk";
import { PAN_DRAG_CLASS, PEN_HOVER_CLASS } from "./PenCursor";
import type { PenSample } from "../input/PointerRouter";
import { reticleShown } from "../testUtils/ReticleShown";

function sample(x: number, y: number): PenSample {
	return { x, y, pressure: 0.5, timestamp: 0, tiltX: 0, tiltY: 0 };
}

function evAt(x: number, y: number, pointerType?: string): PointerEvent {
	return {
		clientX: x,
		clientY: y,
		buttons: 0,
		button: 0,
		pointerType,
	} as unknown as PointerEvent;
}

interface Proto {
	showPenCursor(this: unknown, s: PenSample, pointerType?: string): void;
	penDown(this: unknown, s: PenSample, ev: PointerEvent): void;
	penRaw(this: unknown, s: PenSample[], ev: PointerEvent): void;
	penUp(this: unknown, ev?: PointerEvent): void;
	refreshPenCursor(this: unknown): void;
	hidePenCursor(this: unknown): void;
}

interface Rig {
	inst: Record<string, unknown>;
	cursorStyle: Record<string, unknown>;
	scrollerClasses: Set<string>;
	refreshRectSpy: ReturnType<typeof vi.fn>;
	setTimeoutSpy: ReturnType<typeof vi.fn>;
	armSpy: ReturnType<typeof vi.spyOn>;
	clearTimeoutSpy: ReturnType<typeof vi.fn>;
	proto: Proto;
}

function makeRig(): Rig {
	const noop = (): void => undefined;
	const cursorStyle: Record<string, unknown> = { display: "none" };
	const scrollerClasses = new Set<string>();
	const refreshRectSpy = vi.fn();
	const setTimeoutSpy = vi.fn(() => 1);
	const clearTimeoutSpy = vi.fn();

	const inst = Object.create(InkOverlayPlugin.prototype) as Record<string, unknown>;

	inst.mode = "ink";
	inst.camera = new Camera();
	inst.scale = 1;
	inst.cssScale = 1;
	inst.selection = new SelectionModel();
	inst.lassoPts = [];
	inst.lassoActive = false;
	inst.dragFrom = null;
	inst.dragTotal = null;
	inst.spaceLineY = null;
	inst.spaceIds = [];
	inst.spaceBounds = null;
	inst.spacePlan = null;
	inst.planSpace = () => ({y:100,from:0,lineHeight:20});
	inst.panLast = null;
	inst.spaceFromY = 0;
	inst.spaceTotalDy = 0;
	inst.mobileTools = null;
	inst.hoverWatchdog = null;
	inst.mouseStroke = false;
	inst.frame = new StrokeFrame();
	inst.viewportPan = { x: 0, y: 0 };
	inst.previewInkOffset = 0;
	inst.boundReadout = { floorX: 0, floorY: 0, bx: 0, width: 0, rawX: 0, cx: 0, rawY: 0, cy: 0,
		dragFrame: false, neverZoomed: false, steady: false, next: 0, fromScale: 0, fromScaleValid: false,
		restCeilX: 0, startX: 0, startY: 0, lastX: 0, lastY: 0, bounded: false, settling: false };

	inst.penCursorEl = {
		setAttribute: noop,
		classList: { add: noop, remove: noop },
		setCssStyles: (styles: Record<string, unknown>) => Object.assign(cursorStyle, styles),
	};

	inst.view = {
		state: EditorState.create({doc:"text"}),
		dom: {
			ownerDocument: {
				defaultView: { setTimeout: setTimeoutSpy, clearTimeout: clearTimeoutSpy },
			},
		},
		hasFocus: true,
		focus: noop,
		scrollDOM: {
			classList: {
				add: (c: string) => void scrollerClasses.add(c),
				remove: (c: string) => void scrollerClasses.delete(c),
				contains: (c: string) => scrollerClasses.has(c),
			},
			scrollLeft: 0,
			scrollTop: 0,
		},
	};

	inst.container = { getBoundingClientRect: () => ({ left: 0, top: 0 }) };

	inst.router = { refreshRect: refreshRectSpy, isStroking: false };

	inst.ensurePenTools = noop;
	inst.syncCamera = noop;
	inst.recordPenDownState = noop;
	inst.redrawSelectionUI = noop;
	inst.updateExtent = noop;
	inst.filePath = (): string | null => null;

	const proto = InkOverlayPlugin.prototype as unknown as Proto;
	const armSpy = vi.spyOn(inst as unknown as { armHoverWatchdog(): void }, "armHoverWatchdog");
	return {
		inst,
		armSpy,
		cursorStyle,
		scrollerClasses,
		refreshRectSpy,
		setTimeoutSpy,
		clearTimeoutSpy,
		proto,
	};
}

describe("the note surface's reticle stays alive through lasso and space, and stands down through a pan", () => {
	beforeEach(() => {
		setPenReticle(true);
		releaseTipModes();
	});

	afterEach(() => {
		setPenReticle(true);
		releaseTipModes();
	});

	it("lasso: a fresh loop's pen-down and its raw batch each re-arm the watchdog, and pen-up hides it", () => {
		const rig = makeRig();
		rig.proto.showPenCursor.call(rig.inst, sample(10, 10));
		rig.armSpy.mockClear();
		setTipMode("lasso");

		rig.proto.penDown.call(rig.inst, sample(200, 200), evAt(200, 200));
		expect(rig.armSpy, "pen-down did not refresh the reticle").toHaveBeenCalledTimes(1);
		expect(reticleShown(rig.cursorStyle)).toBe(true);

		rig.proto.penRaw.call(rig.inst, [sample(210, 205), sample(215, 208)], evAt(215, 208));
		expect(rig.armSpy, "the raw batch did not refresh the reticle").toHaveBeenCalledTimes(2);
		expect(reticleShown(rig.cursorStyle)).toBe(true);

		rig.proto.penUp.call(rig.inst);
		expect(reticleShown(rig.cursorStyle), "pen-up left the reticle up instead of hiding it").toBe(
			false
		);
	});

	it("pan: pen-down puts the reticle away for the grabbing hand, the raw batch leaves it away, and pen-up brings it back under the pointer", () => {
		const rig = makeRig();
		rig.proto.showPenCursor.call(rig.inst, sample(10, 10));
		expect(reticleShown(rig.cursorStyle)).toBe(true);
		expect(rig.scrollerClasses.has(PEN_HOVER_CLASS)).toBe(true);
		rig.armSpy.mockClear();
		setTipMode("pan");

		rig.proto.penDown.call(rig.inst, sample(200, 200), evAt(200, 200));
		expect(reticleShown(rig.cursorStyle), "the pan kept a ring it cannot position").toBe(false);
		expect(
			rig.scrollerClasses.has(PAN_DRAG_CLASS),
			"the drag hid the reticle and put no cursor in its place"
		).toBe(true);
		expect(
			rig.scrollerClasses.has(PEN_HOVER_CLASS),
			"`cursor: none` was left on the scroller under the grabbing hand"
		).toBe(false);
		expect(
			rig.armSpy,
			"a watchdog was armed for a reticle that is not on screen"
		).not.toHaveBeenCalled();

		rig.proto.penRaw.call(rig.inst, [sample(210, 190)], evAt(210, 190));
		expect(reticleShown(rig.cursorStyle), "the raw batch brought the ring back").toBe(false);
		expect(rig.scrollerClasses.has(PAN_DRAG_CLASS)).toBe(true);

		rig.proto.penUp.call(rig.inst, evAt(215, 185));
		expect(reticleShown(rig.cursorStyle), "the reticle never came back after the pan").toBe(true);
		expect(
			rig.scrollerClasses.has(PAN_DRAG_CLASS),
			"the grabbing hand outlived the drag"
		).toBe(false);
		expect(rig.scrollerClasses.has(PEN_HOVER_CLASS)).toBe(true);
		expect(rig.cursorStyle.transform, "the ring came back somewhere the pen is not").toBe(
			"translate(204px, 174px)"
		);
	});

	it("pan: a pan abandoned with no lift still re-measures the rect it left stale", () => {
		const rig = makeRig();
		setTipMode("pan");
		rig.proto.penDown.call(rig.inst, sample(200, 200), evAt(200, 200));
		rig.proto.penRaw.call(rig.inst, [sample(260, 120)], evAt(260, 120));
		rig.refreshRectSpy.mockClear();

		rig.proto.penUp.call(rig.inst);

		expect(reticleShown(rig.cursorStyle), "a ring was invented for a lift that never happened").toBe(
			false
		);
		expect(
			rig.refreshRectSpy,
			"the abandoned pan left the router mapping through a rect it had scrolled away from"
		).toHaveBeenCalledTimes(1);
	});

	it("pan: nothing can paint the ring mid-drag, not even a direct showPenCursor", () => {
		const rig = makeRig();
		rig.proto.showPenCursor.call(rig.inst, sample(10, 10));
		setTipMode("pan");
		rig.proto.penDown.call(rig.inst, sample(200, 200), evAt(200, 200));
		expect(reticleShown(rig.cursorStyle)).toBe(false);

		rig.proto.showPenCursor.call(rig.inst, sample(300, 300));

		expect(reticleShown(rig.cursorStyle), "a direct call painted a ring mid-pan").toBe(false);
		expect(
			rig.scrollerClasses.has(PAN_DRAG_CLASS),
			"the gate took the grabbing hand away mid-drag"
		).toBe(true);
		expect(
			rig.scrollerClasses.has(PEN_HOVER_CLASS),
			"the gate put `cursor: none` back over a hidden reticle"
		).toBe(false);
	});

	it("space: pen-down and the next raw batch each re-arm the watchdog, and pen-up hides it", () => {
		const rig = makeRig();
		rig.proto.showPenCursor.call(rig.inst, sample(10, 10));
		rig.armSpy.mockClear();
		setTipMode("space");

		rig.proto.penDown.call(rig.inst, sample(200, 100), evAt(200, 100));
		expect(rig.armSpy, "pen-down did not refresh the reticle").toHaveBeenCalledTimes(1);
		expect(reticleShown(rig.cursorStyle)).toBe(true);

		rig.proto.penRaw.call(rig.inst, [sample(200, 140)], evAt(200, 140));
		expect(rig.armSpy, "the raw batch did not refresh the reticle").toHaveBeenCalledTimes(2);
		expect(reticleShown(rig.cursorStyle)).toBe(true);

		rig.proto.penUp.call(rig.inst);
		expect(reticleShown(rig.cursorStyle), "pen-up left the reticle up instead of hiding it").toBe(
			false
		);
	});
});

describe("the note surface's reticle is exempt from the watchdog under a mouse", () => {
	beforeEach(() => {
		setPenReticle(true);
		releaseTipModes();
	});

	afterEach(() => {
		setPenReticle(true);
		releaseTipModes();
	});

	it("a hovering mouse gets the ring and no timer", () => {
		const rig = makeRig();

		rig.proto.showPenCursor.call(rig.inst, sample(10, 10), "mouse");

		expect(reticleShown(rig.cursorStyle)).toBe(true);
		expect(rig.armSpy, "a mouse was given the pen's hover watchdog").not.toHaveBeenCalled();
	});

	it("and neither does it get one mid-lasso, where the wrapper passes no pointerType", () => {
		const rig = makeRig();
		rig.proto.showPenCursor.call(rig.inst, sample(10, 10), "mouse");
		rig.armSpy.mockClear();
		setTipMode("lasso");

		rig.proto.penDown.call(rig.inst, sample(200, 200), evAt(200, 200, "mouse"));
		rig.proto.penRaw.call(rig.inst, [sample(210, 205), sample(215, 208)], evAt(215, 208, "mouse"));

		expect(reticleShown(rig.cursorStyle), "the ring went out under a mouse mid-drag").toBe(true);
		expect(
			rig.armSpy,
			"a mouse mid-lasso was armed with a watchdog that will hide its ring"
		).not.toHaveBeenCalled();
	});

	it("a stale watchdog from an earlier pen hover is taken down, not left to fire", () => {
		const rig = makeRig();
		rig.proto.showPenCursor.call(rig.inst, sample(10, 10), "pen");
		expect(rig.armSpy).toHaveBeenCalledTimes(1);

		rig.proto.showPenCursor.call(rig.inst, sample(12, 12), "mouse");

		expect(rig.clearTimeoutSpy, "the pen's watchdog was left running under a mouse").toHaveBeenCalled();
		expect(rig.inst.hoverWatchdog).toBe(null);
	});

	it("but an explicit pen is still believed, after a mouse stroke and during its own", () => {
		const rig = makeRig();
		setTipMode("lasso");
		rig.proto.penDown.call(rig.inst, sample(200, 200), evAt(200, 200, "mouse"));
		rig.proto.penUp.call(rig.inst);
		rig.armSpy.mockClear();

		rig.proto.showPenCursor.call(rig.inst, sample(10, 10), "pen");
		expect(rig.armSpy, "the pen inherited the mouse's exemption").toHaveBeenCalledTimes(1);

		rig.proto.penDown.call(rig.inst, sample(200, 200), evAt(200, 200, "pen"));
		rig.proto.penRaw.call(rig.inst, [sample(210, 205)], evAt(210, 205, "pen"));
		expect(rig.armSpy).toHaveBeenCalledTimes(3);
	});
});


describe("the note surface's reticle goes away when mouse ink is switched off under it", () => {
	const noop = (): void => undefined;

	interface Live {
		overlay: { hidePenCursor(): void; destroy(): void };
		cursorStyle: Record<string, unknown>;
		scrollerClasses: Set<string>;
	}

	function liveOverlay(): Live {
		const cursorStyle: Record<string, unknown> = { display: "none" };
		const scrollerClasses = new Set<string>();
		const dom = {
			parentElement: { setCssStyles: noop },
			ownerDocument: {
				defaultView: {
					setTimeout: () => 1,
					clearTimeout: noop,
					getComputedStyle: () => ({ position: "relative" }),
					cancelAnimationFrame: noop,
				},
			},
			style: { removeProperty: noop },
			setCssStyles: noop,
		};
		const view = {
			dom,
			hasFocus: true,
			focus: noop,
			scrollDOM: {
				addEventListener: noop,
				removeEventListener: noop,
				classList: {
					add: (c: string) => void scrollerClasses.add(c),
					remove: (c: string) => void scrollerClasses.delete(c),
					contains: (c: string) => scrollerClasses.has(c),
				},
				setCssStyles: noop,
				style: { removeProperty: noop },
				scrollLeft: 0,
				scrollTop: 0,
			},
			state: { field: () => undefined },
		};
		const overlay = new InkOverlayPlugin(view as never) as unknown as Record<string, unknown>;
		overlay.container = null;
		overlay.mobileTools = null;
		overlay.penCursorEl = {
			setAttribute: noop,
			classList: { add: noop, remove: noop },
			setCssStyles: (styles: Record<string, unknown>) => Object.assign(cursorStyle, styles),
		};
		return { overlay: overlay as unknown as Live["overlay"], cursorStyle, scrollerClasses };
	}

	beforeEach(() => {
		setPenReticle(true);
		releaseTipModes();
	});

	afterEach(() => {
		setPenReticle(true);
		releaseTipModes();
	});

	it("the ring goes out and the hover class comes off, with the pointer never moving", () => {
		const live = liveOverlay();
		try {
			armMouseInkQuietly();
			(live.overlay as unknown as Proto).showPenCursor.call(
				live.overlay,
				sample(10, 10),
				"mouse"
			);
			expect(reticleShown(live.cursorStyle)).toBe(true);
			expect(live.scrollerClasses.has(PEN_HOVER_CLASS)).toBe(true);

			releaseMouseInkQuietlyEverywhere();

			expect(reticleShown(live.cursorStyle), "the reticle was stranded on screen").toBe(false);
			expect(
				live.scrollerClasses.has(PEN_HOVER_CLASS),
				"cursor:none was left on the scroller after mouse ink went off"
			).toBe(false);
		} finally {
			live.overlay.destroy();
		}
	});
});

describe("the note surface's reticle is shown and hidden by one flag, not by a style read", () => {
	beforeEach(() => {
		setPenReticle(true);
		releaseTipModes();
	});

	afterEach(() => {
		setPenReticle(true);
		releaseTipModes();
	});

	it("the reticle repaints on a refresh only while it is showing", () => {
		const rig = makeRig();
		rig.inst.penCursorPinned = true;
		(rig.inst.router as Record<string, unknown>).clientPointForSample = (p: PenSample) => ({ ...p });
		const setCssStyles = vi.spyOn(rig.inst.penCursorEl as { setCssStyles(s: Record<string, unknown>): void }, "setCssStyles");
		rig.proto.showPenCursor.call(rig.inst, sample(10, 10));
		setCssStyles.mockClear();

		rig.inst.cssScale = 4;
		rig.proto.refreshPenCursor.call(rig.inst);
		expect(setCssStyles, "a refresh of a showing ring did not repaint it").toHaveBeenCalled();

		rig.proto.hidePenCursor.call(rig.inst);
		setCssStyles.mockClear();
		rig.proto.refreshPenCursor.call(rig.inst);
		expect(setCssStyles, "a refresh brought a hidden ring back").not.toHaveBeenCalled();
		expect(reticleShown(rig.cursorStyle)).toBe(false);
	});
});

describe("the note surface's reticle rides the shape-snap drag", () => {
	const path = "snap-reticle-note.md";

	beforeEach(() => {
		vi.useFakeTimers();
		setPenReticle(true);
		releaseTipModes();
		setShapeSnap(true);
		inlineInk.applyRemove(path, inlineInk.strokes(path).map(stroke => stroke.id));
		vi.spyOn(SnapPreviewCanvas.prototype, "show").mockImplementation(() => true);
		vi.spyOn(SnapPreviewCanvas.prototype, "clear").mockImplementation(() => {});
	});

	afterEach(() => {
		inlineInk.applyRemove(path, inlineInk.strokes(path).map(stroke => stroke.id));
		vi.restoreAllMocks();
		vi.useRealTimers();
		setPenReticle(true);
		setShapeSnap(true);
		releaseTipModes();
	});

	function snapRig() {
		const rig = makeRig();
		const v = rig.inst as Record<string, unknown> & {
			snapPreview: { holding: boolean } | null;
		};
		const noop = (): void => undefined;
		const ctx = { beginPath: noop, moveTo: noop, lineTo: noop, closePath: noop, arc: noop, fill: noop, stroke: noop, save: noop, restore: noop };
		const wet = { clear: noop, clearStroke: noop, countPainted: () => 0, appendPoint: noop, beginStroke: noop, contactHalfWidth: () => 1, head: () => null };
		const setCssStyles = vi.fn((styles: Record<string, unknown>) => Object.assign(rig.cursorStyle, styles));
		(v.penCursorEl as { setCssStyles: unknown }).setCssStyles = setCssStyles;
		const view = v.view as { dom: { ownerDocument: { defaultView: unknown } } };
		view.dom.ownerDocument.defaultView = {
			setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
			clearTimeout: (id: number) => clearTimeout(id),
		};
		Object.assign(v, {
			strokePenGesture: true, strokeRawMax: 0, strokeGain: 1, builder: null, frameTicking: false, scrollsDuringStroke: 0,
			cssWidth: 800, cssHeight: 600, container: {}, wet, penStyle: { ...DEFAULT_PEN }, highlighterStyle: { ...DEFAULT_PEN },
			activeStyle: { ...DEFAULT_PEN }, rawLastMoveT: 0, rawLastMoveX: 0, rawLastMoveY: 0,
			strokeIndex: new StrokeIndex(), indexDirty: true, repaintQueued: false, activeWet: wet, highlightWet: wet,
			highlightWetCanvas: { setCssStyles: noop },
			tail: { clear: noop, clearAll: noop, drawHead: noop, configureInlineBacking: noop, placeInline: noop, restoreFullSurface: noop, prepareLive: noop },
			committedCtx: ctx, highlightCtx: ctx, damage: { addRect: noop, addAll: noop }, eraserEl: null,
			frame: { end: noop, cancel: noop, begin: noop }, selectionDeleteKeys: { reset: noop },
			erased: [], erasePieces: new Set(), eraseFrom: [], eraseWhole: false, predReal: [], predLastTail: [],
			filePath: () => path, updateHandwritingPageClass: noop, repaintPath: noop, recordCommitDiagnostics: noop,
			scheduleRepaint: noop, schedulePresentProbe: noop, drawPredictedTail: noop, startFrameTicker: noop, probeSample: noop,
			backingNow: () => 1, dispatchInk: noop,
		});
		const raw = (x: number, y: number, t: number): void =>
			rig.proto.penRaw.call(v, [{ ...sample(x - 1, y), timestamp: t }, { ...sample(x, y), timestamp: t }], { timeStamp: t } as PointerEvent);
		const down = (): void =>
			rig.proto.penDown.call(v, sample(20, 30), { pointerType: "pen", pointerId: 7, buttons: 1, button: 0 } as unknown as PointerEvent);
		const up = (): void =>
			rig.proto.penUp.call(v, { type: "pointerup", pointerType: "pen", pointerId: 7, buttons: 0, pressure: 0 } as unknown as PointerEvent);
		const ringTouch = (): { writes: number; arms: number; classes: string[] } => ({
			writes: setCssStyles.mock.calls.length,
			arms: rig.armSpy.mock.calls.length,
			classes: [...rig.scrollerClasses].sort(),
		});
		return { ...rig, v, raw, down, up, setCssStyles, ringTouch };
	}

	function strokeUnderway(r: ReturnType<typeof snapRig>): void {
		r.proto.showPenCursor.call(r.v, sample(10, 10), "pen");
		expect(reticleShown(r.cursorStyle)).toBe(true);
		r.down();
		expect(reticleShown(r.cursorStyle), "pen-down did not conceal the ring").toBe(false);
		for (let i = 1; i < 16; i++) r.raw(20 + i * 8, 30 + (i % 2), i * 8);
	}

	it("before the shape shows, the stroke's raw batches leave the ring concealed (unchanged)", () => {
		const r = snapRig();
		strokeUnderway(r);
		r.armSpy.mockClear();
		r.raw(150, 31, 200);
		expect(r.v.snapPreview?.holding, "the control reached a held shape").toBe(false);
		expect(reticleShown(r.cursorStyle), "a plain stroke batch brought the ring back").toBe(false);
		expect(r.armSpy, "a plain stroke batch re-armed the watchdog").not.toHaveBeenCalled();
	});

	it("once the shape shows, a raw batch shows the ring at the newest sample and re-arms the watchdog", () => {
		const r = snapRig();
		strokeUnderway(r);
		vi.advanceTimersByTime(350);
		expect(r.v.snapPreview?.holding, "the dwell did not raise the shape").toBe(true);
		expect(reticleShown(r.cursorStyle), "the shape's arrival painted the ring before any move").toBe(false);
		r.armSpy.mockClear();

		r.raw(170, 60, 400);
		expect(reticleShown(r.cursorStyle), "the snap drag left the ring concealed").toBe(true);
		expect(r.armSpy, "the snap drag batch did not re-arm the watchdog").toHaveBeenCalledTimes(1);
		const ringAt170 = r.cursorStyle.transform;
		r.raw(190, 80, 420);
		expect(r.cursorStyle.transform, "the ring did not follow the newest sample").not.toBe(ringAt170);
		expect(r.armSpy).toHaveBeenCalledTimes(2);
		const control = snapRig();
		control.proto.showPenCursor.call(control.v, sample(190, 80));
		expect(r.cursorStyle.transform, "the ring sits somewhere other than the newest sample").toBe(control.cursorStyle.transform);
	});

	it("after a colour change seals the stroke mid-hold, the ring keeps following the pen's newest sample on every batch until the lift", () => {
		const color = getInkColorHex("pen");
		try {
			const r = snapRig();
			strokeUnderway(r);
			vi.advanceTimersByTime(350);
			r.raw(170, 60, 400);
			expect(reticleShown(r.cursorStyle), "the snap drag left the ring concealed (control)").toBe(true);
			const ringAt170 = r.cursorStyle.transform;
			r.armSpy.mockClear();

			setInkColorHex("pen", "#abcdef");
			r.raw(190, 80, 420);
			expect(r.v.snapSealed, "the colour change did not seal the stroke (premise)").toBe(true);
			expect(r.v.snapPreview?.holding ?? false, "the shape is still held after the colour change (premise)").toBe(false);
			const at190 = snapRig();
			at190.proto.showPenCursor.call(at190.v, sample(190, 80));
			expect(r.cursorStyle.transform, `the ring froze where the seal found it (${ringAt170})`).toBe(at190.cursorStyle.transform);

			r.raw(230, 120, 440);
			const at230 = snapRig();
			at230.proto.showPenCursor.call(at230.v, sample(230, 120));
			expect(reticleShown(r.cursorStyle), "the sealed stroke's batch hid the ring").toBe(true);
			expect(r.cursorStyle.transform, "a later sealed batch left the ring behind the pen").toBe(at230.cursorStyle.transform);
			expect(r.armSpy, "a sealed batch did not re-arm the watchdog").toHaveBeenCalledTimes(2);
		} finally { setInkColorHex("pen", color); }
	});

	it("pen-up after a snap drag touches the ring no more than a plain stroke's lift does", () => {
		const plain = snapRig();
		strokeUnderway(plain);
		const plainBefore = plain.ringTouch();
		plain.up();
		const plainAfter = plain.ringTouch();

		const snap = snapRig();
		strokeUnderway(snap);
		vi.advanceTimersByTime(350);
		snap.raw(170, 60, 400);
		const snapBefore = snap.ringTouch();
		const shownBefore = reticleShown(snap.cursorStyle);
		snap.up();
		const snapAfter = snap.ringTouch();

		expect(plainAfter.writes - plainBefore.writes, "a plain lift wrote the ring (control)").toBe(0);
		expect(snapAfter.writes - snapBefore.writes, "the snap lift wrote the ring").toBe(plainAfter.writes - plainBefore.writes);
		expect(snapAfter.arms - snapBefore.arms, "the snap lift re-armed the watchdog").toBe(plainAfter.arms - plainBefore.arms);
		expect(snapAfter.classes, "the snap lift changed the scroller's cursor").toEqual(snapBefore.classes);
		expect(plainAfter.classes).toEqual(plainBefore.classes);
		expect(reticleShown(snap.cursorStyle), "the lift moved the ring; the next hover sample does that").toBe(shownBefore);
	});
});
