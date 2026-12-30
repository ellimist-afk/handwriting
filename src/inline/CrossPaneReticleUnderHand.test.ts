import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { InkOverlayPlugin, releaseTipModes, setPenReticle } from "./InkOverlay";
import { InlinePenCallbacks, InlinePenRouter } from "./InlinePenRouter";
import { SelectionModel } from "../objects/SelectionModel";
import { Camera } from "../camera/Camera";
import { StrokeFrame } from "./StrokeFrame";
import { setTipMode } from "./TipMode";
import { setMouseInk } from "./MouseInk";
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

	let disposed = false;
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
		dispose: () => {
			if (disposed) return;
			disposed = true;
			router.dispose();
		},
	};
}

let undoWindow: () => void;

beforeAll(() => {
	undoWindow = installFakeWindow();
});

afterAll(() => {
	undoWindow();
});

describe("a hand on one pane's glass stands the OTHER pane's mouse reticle down", () => {
	let a: Rig;
	let b: Rig;

	beforeEach(() => {
		setPenReticle(true);
		releaseTipModes();
		setMouseInk(true);
		setTipMode("lasso");
		a = makeRig();
		b = makeRig();
	});

	afterEach(() => {
		a.dispose();
		b.dispose();
		setMouseInk(false);
		setPenReticle(true);
		releaseTipModes();
	});

	it("RED-WATCHED: a finger landing in pane A takes down the parked mouse's ring in pane B", () => {
		b.fire(ptr("pointermove", "mouse", 1, 500, 500));
		expect(reticleShown(b.cursorStyle)).toBe(true);
		expect(b.cursorStyle.transform).toBe(ringAt(500, 500));
		expect(b.scrollerClasses.has(PEN_HOVER_CLASS)).toBe(true);

		a.fire(ptr("pointerdown", "touch", 2, 120, 300));

		expect(
			reticleShown(b.cursorStyle),
			"pane B's ring stayed lit while a finger was writing in pane A"
		).toBe(false);
		expect(
			b.scrollerClasses.has(PEN_HOVER_CLASS),
			"`cursor: none` was left over pane B's scroller with no ring under it"
		).toBe(false);
	});

	it("RED-WATCHED: the finger lifting in pane A gives pane B its ring back on the next mouse move", () => {
		b.fire(ptr("pointermove", "mouse", 1, 500, 500));
		a.fire(ptr("pointerdown", "touch", 2, 120, 300));
		expect(
			reticleShown(b.cursorStyle),
			"pane B's ring stayed lit while a finger was writing in pane A"
		).toBe(false);

		a.fire(ptr("pointerup", "touch", 2, 120, 300));
		b.fire(ptr("pointermove", "mouse", 1, 500, 500));

		expect(reticleShown(b.cursorStyle), "pane B never got its reticle back").toBe(true);
		expect(b.cursorStyle.transform).toBe(ringAt(500, 500));
		expect(b.scrollerClasses.has(PEN_HOVER_CLASS)).toBe(true);
	});

	it("a mouse nudged over pane B while the finger is still down in pane A paints nothing", () => {
		b.fire(ptr("pointermove", "mouse", 1, 500, 500));
		a.fire(ptr("pointerdown", "touch", 2, 120, 300));
		expect(reticleShown(b.cursorStyle)).toBe(false);

		b.fire(ptr("pointermove", "mouse", 1, 520, 480));

		expect(
			reticleShown(b.cursorStyle),
			"a mouse nudge repainted pane B's ring under a hand on pane A"
		).toBe(false);
		expect(
			b.scrollerClasses.has(PEN_HOVER_CLASS),
			"a refused sample put `cursor: none` back and left the reader no pointer at all"
		).toBe(false);
		expect(
			b.cursorStyle.transform,
			"the ring moved to the mouse without being painted"
		).toBe(ringAt(500, 500));
	});

	it("closing pane A mid-gesture does not leave pane B's ring suppressed forever", () => {
		b.fire(ptr("pointermove", "mouse", 1, 500, 500));
		a.fire(ptr("pointerdown", "touch", 2, 120, 300));
		expect(reticleShown(b.cursorStyle)).toBe(false);
		expect(
			a.router.handOnGlass(),
			"the finger never registered on pane A's own router"
		).toBe(true);

		a.dispose();

		b.fire(ptr("pointermove", "mouse", 1, 500, 500));

		expect(
			reticleShown(b.cursorStyle),
			"a pane closed with a finger down suppressed the other pane's ring forever"
		).toBe(true);
		expect(b.cursorStyle.transform).toBe(ringAt(500, 500));
		expect(b.scrollerClasses.has(PEN_HOVER_CLASS)).toBe(true);
	});

	it("a hand on pane A does not stop pane A's OWN pen taking the ring", () => {
		a.fire(ptr("pointerdown", "pen", 3, 120, 300));
		expect(a.router.isStroking, "the router did not claim the pen").toBe(true);
		expect(a.cursorStyle.transform, "the pen's contact did not take the ring").toBe(
			ringAt(120, 300)
		);
		expect(reticleShown(a.cursorStyle)).toBe(true);
	});
});

describe("with one pane open the rule is exactly what 1.4.12 shipped", () => {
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
		setPenReticle(true);
		releaseTipModes();
	});

	it("a finger landing takes the parked mouse's ring down, and its lift gives it back", () => {
		rig.fire(ptr("pointermove", "mouse", 1, 500, 500));
		expect(reticleShown(rig.cursorStyle)).toBe(true);
		expect(rig.cursorStyle.transform).toBe(ringAt(500, 500));

		rig.fire(ptr("pointerdown", "touch", 2, 120, 300));
		expect(reticleShown(rig.cursorStyle), "the one-pane stand-down changed").toBe(false);
		expect(rig.scrollerClasses.has(PEN_HOVER_CLASS)).toBe(false);

		rig.fire(ptr("pointerup", "touch", 2, 120, 300));
		rig.fire(ptr("pointermove", "mouse", 1, 500, 500));
		expect(reticleShown(rig.cursorStyle), "the one-pane return changed").toBe(true);
		expect(rig.cursorStyle.transform).toBe(ringAt(500, 500));
		expect(rig.scrollerClasses.has(PEN_HOVER_CLASS)).toBe(true);
	});

	it("an untouched router says no hand is on the glass", () => {
		expect(
			rig.router.handOnGlass(),
			"an untouched router claimed a hand was on it"
		).toBe(false);
	});
});
