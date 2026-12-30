import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { InkOverlayPlugin, releaseTipModes, setPenReticle } from "./InkOverlay";
import { InlinePenCallbacks, InlinePenRouter } from "./InlinePenRouter";
import { SelectionModel } from "../objects/SelectionModel";
import { Camera } from "../camera/Camera";
import { StrokeFrame } from "./StrokeFrame";
import { setTipMode } from "./TipMode";
import { setMouseInk } from "./MouseInk";
import { resetPenInkForTest, setPenInk } from "./PenInk";
import { PEN_HOVER_CLASS } from "./PenCursor";
import { fakeEl, installFakeWindow } from "../../test/routerHarness";
import type { PenSample } from "../input/PointerRouter";
import { reticleShown } from "../testUtils/ReticleShown";

function ptr(
	type: string,
	pointerType: string,
	pointerId: number,
	x: number,
	y: number,
	buttons = 0
): PointerEvent {
	return {
		type,
		pointerType,
		pointerId,
		isPrimary: true,
		clientX: x,
		clientY: y,
		pressure: buttons === 0 ? 0 : 0.5,
		buttons,
		button: 0,
		timeStamp: 0,
		tiltX: 0,
		tiltY: 0,
		width: 0,
		height: 0,
		preventDefault: () => {},
		stopPropagation: () => {},
	} as unknown as PointerEvent;
}

function ringAt(x: number, y: number): string {
	return `translate(${x - 9}px, ${y - 9}px)`;
}

interface Proto {
	showPenCursor(this: unknown, s: PenSample, pointerType?: string): void;
	hidePenCursor(this: unknown): void;
	penDown(this: unknown, s: PenSample, ev: PointerEvent): void;
	penUp(this: unknown, ev?: PointerEvent): void;
}

interface Rig {
	router: InlinePenRouter;
	proto: Proto;
	inst: Record<string, unknown>;
	cursorStyle: Record<string, unknown>;
	scrollerClasses: Set<string>;
	fire(ev: PointerEvent): void;
	dispose(): void;
}

function makeRig(): Rig {
	const noop = (): void => undefined;
	const cursorStyle: Record<string, unknown> = { display: "none" };
	const scrollerClasses = new Set<string>();
	const el = fakeEl();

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
	inst.spaceClient = null;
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
		dom: {
			ownerDocument: {
				defaultView: { setTimeout: () => 1, clearTimeout: noop },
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

	inst.ensurePenTools = noop;
	inst.syncCamera = noop;
	inst.recordPenDownState = noop;
	inst.redrawSelectionUI = noop;
	inst.updateExtent = noop;
	inst.filePath = (): string | null => null;

	const proto = InkOverlayPlugin.prototype as unknown as Proto;

	const cb: InlinePenCallbacks = {
		onPenDown: (s, ev) => proto.penDown.call(inst, s, ev),
		onPenHover: (s, pt) => proto.showPenCursor.call(inst, s, pt),
		onPenLeave: () => proto.hidePenCursor.call(inst),
		onPinch: () => {},
		onPenRaw: () => {},
		onPenMove: () => {},
		onPenUp: (ev) => proto.penUp.call(inst, ev),
		onHandOnGlass: () => proto.hidePenCursor.call(inst),
	};

	const router = new InlinePenRouter(
		el as unknown as HTMLElement,
		el as unknown as HTMLElement,
		cb
	);
	inst.router = router;

	return {
		router,
		proto,
		inst,
		cursorStyle,
		scrollerClasses,
		fire: (ev: PointerEvent) => {
			const h = el.handlers.get(ev.type);
			if (!h) throw new Error(`router registered no handler for ${ev.type}`);
			h(ev);
		},
		dispose: () => router.dispose(),
	};
}

let undoWindow: () => void;

beforeAll(() => {
	undoWindow = installFakeWindow();
});

afterAll(() => {
	undoWindow();
});

describe("the mouse's hover reticle stands down while a hand is on the glass", () => {
	let rig: Rig;

	beforeEach(() => {
		setPenReticle(true);
		releaseTipModes();
		setMouseInk(true);
		setTipMode("lasso");
		rig = makeRig();
	});

	afterEach(() => {
		rig.dispose();
		setMouseInk(false);
		resetPenInkForTest();
		setPenReticle(true);
		releaseTipModes();
	});

	it("a finger landing takes the parked mouse's ring down, and its lift gives it back", () => {
		rig.fire(ptr("pointermove", "mouse", 1, 500, 500));
		expect(reticleShown(rig.cursorStyle)).toBe(true);
		expect(rig.cursorStyle.transform).toBe(ringAt(500, 500));
		expect(rig.scrollerClasses.has(PEN_HOVER_CLASS)).toBe(true);

		rig.fire(ptr("pointerdown", "touch", 2, 120, 300));

		expect(
			reticleShown(rig.cursorStyle),
			"the mouse's ring was left floating on the page under the writing hand"
		).toBe(false);
		expect(
			rig.scrollerClasses.has(PEN_HOVER_CLASS),
			"`cursor: none` was left over the scroller with no ring under it"
		).toBe(false);

		rig.fire(ptr("pointerup", "touch", 2, 120, 300));
		rig.fire(ptr("pointermove", "mouse", 1, 500, 500));

		expect(reticleShown(rig.cursorStyle), "the mouse never got its reticle back").toBe(true);
		expect(rig.cursorStyle.transform).toBe(ringAt(500, 500));
		expect(rig.scrollerClasses.has(PEN_HOVER_CLASS)).toBe(true);
	});

	it("and a mouse nudged while that finger is still down paints nothing at all", () => {
		rig.fire(ptr("pointermove", "mouse", 1, 500, 500));
		rig.fire(ptr("pointerdown", "touch", 2, 120, 300));
		expect(reticleShown(rig.cursorStyle)).toBe(false);

		rig.fire(ptr("pointermove", "mouse", 1, 520, 480));

		expect(reticleShown(rig.cursorStyle), "a mouse nudge repainted the ring under the hand").toBe(
			false
		);
		expect(
			rig.scrollerClasses.has(PEN_HOVER_CLASS),
			"a refused sample put `cursor: none` back and left the reader no pointer at all"
		).toBe(false);
		expect(
			rig.cursorStyle.transform,
			"the ring moved to the mouse without being painted"
		).toBe(ringAt(500, 500));
	});

	it("a hovering pen owns the ring, and a mouse moving under it cannot take it back", () => {
		rig.fire(ptr("pointermove", "mouse", 1, 500, 500));
		expect(rig.cursorStyle.transform).toBe(ringAt(500, 500));

		rig.fire(ptr("pointermove", "pen", 3, 120, 300));
		expect(reticleShown(rig.cursorStyle)).toBe(true);
		expect(rig.cursorStyle.transform, "the pen's hover did not take the ring").toBe(
			ringAt(120, 300)
		);

		rig.fire(ptr("pointermove", "mouse", 1, 500, 500));

		expect(
			rig.cursorStyle.transform,
			"the mouse stole the ring back from a pen that is on its way to the page"
		).toBe(ringAt(120, 300));
		expect(reticleShown(rig.cursorStyle)).toBe(true);
	});

	it("a pen on the glass keeps it: nothing can paint a mouse ring mid-contact, not even a direct call", () => {
		rig.fire(ptr("pointermove", "mouse", 1, 500, 500));
		expect(rig.cursorStyle.transform).toBe(ringAt(500, 500));

		rig.fire(ptr("pointerdown", "pen", 3, 120, 300));
		expect(rig.router.isStroking, "the router did not claim the pen").toBe(true);
		expect(rig.cursorStyle.transform, "the contact did not take the ring").toBe(
			ringAt(120, 300)
		);

		rig.proto.showPenCursor.call(rig.inst, { x: 500, y: 500, pressure: 0.5, timestamp: 0, tiltX: 0, tiltY: 0 }, "mouse");

		expect(
			rig.cursorStyle.transform,
			"a mouse painted its ring in the middle of a pen stroke"
		).toBe(ringAt(120, 300));

		rig.fire(ptr("pointerup", "pen", 3, 120, 300));
		expect(rig.router.isStroking).toBe(false);
		rig.fire(ptr("pointermove", "mouse", 1, 500, 500));
		expect(rig.cursorStyle.transform, "the mouse never got its reticle back").toBe(
			ringAt(500, 500)
		);
	});

	it("NEGATIVE CONTROL: with no touch and no pen anywhere, mouse hover is what it always was", () => {
		expect(rig.router.handOnGlass(), "an untouched router claimed a hand was on it").toBe(
			false
		);

		rig.fire(ptr("pointermove", "mouse", 1, 500, 500));

		expect(reticleShown(rig.cursorStyle)).toBe(true);
		expect(rig.cursorStyle.transform).toBe(ringAt(500, 500));
		expect(rig.cursorStyle.width).toBe("18px");
		expect(rig.cursorStyle.height).toBe("18px");
		expect(rig.cursorStyle.backgroundColor).toBe("transparent");
		expect(rig.cursorStyle.opacity).toBe("1");
		expect(rig.scrollerClasses.has(PEN_HOVER_CLASS)).toBe(true);
		expect(rig.inst.hoverWatchdog, "a mouse was given the pen's hover watchdog").toBe(null);
	});

	it("NEGATIVE CONTROL: an armed mouse's own gesture is untouched - it claims, and it keeps its ring", () => {
		rig.fire(ptr("pointermove", "mouse", 1, 500, 500));
		rig.fire(ptr("pointerdown", "mouse", 1, 500, 500, 1));

		expect(rig.router.isStroking, "mouse ink stopped claiming the left button").toBe(true);
		expect(
			rig.router.handOnGlass(),
			"a mouse gesture was mistaken for a hand and would hide its own ring"
		).toBe(false);
		expect(reticleShown(rig.cursorStyle), "the mouse lost the ring of its own gesture").toBe(true);
		expect(rig.cursorStyle.transform).toBe(ringAt(500, 500));
		expect(rig.inst.mouseStroke, "the gesture was not recorded as a mouse's").toBe(true);
	});

	it("Keyboard mode cannot repaint a claimed mouse cursor after the hide fanout", () => {
		rig.fire(ptr("pointermove", "mouse", 1, 500, 500));
		expect(reticleShown(rig.cursorStyle)).toBe(true);
		setPenInk(false);
		rig.proto.hidePenCursor.call(rig.inst);
		rig.inst.mouseStroke = true;
		rig.proto.showPenCursor.call(
			rig.inst,
			{ x: 520, y: 480, pressure: 0.5, timestamp: 0, tiltX: 0, tiltY: 0 },
			"mouse"
		);
		expect(reticleShown(rig.cursorStyle)).toBe(false);
		expect(rig.scrollerClasses.has(PEN_HOVER_CLASS)).toBe(false);
		rig.proto.showPenCursor.call(
			rig.inst,
			{ x: 530, y: 470, pressure: 0.5, timestamp: 0, tiltX: 0, tiltY: 0 }
		);
		expect(reticleShown(rig.cursorStyle)).toBe(false);
		expect(rig.scrollerClasses.has(PEN_HOVER_CLASS)).toBe(false);
	});
});
