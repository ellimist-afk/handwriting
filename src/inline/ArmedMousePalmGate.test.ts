import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { setMouseInk } from "./MouseInk";
import { InlinePenRouter } from "./InlinePenRouter";
import { harness, installFakeWindow } from "../../test/routerHarness";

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

const finger = (id: number): PointerEvent => ptr("pointerdown", "touch", id, 120, 300, 1);
const fingerUp = (id: number): PointerEvent => ptr("pointerup", "touch", id, 120, 300, 0);

let undoWindow: () => void;
let h: ReturnType<typeof harness>;
let router: InlinePenRouter;

beforeAll(() => {
	undoWindow = installFakeWindow();
});

afterAll(() => {
	undoWindow();
});

beforeEach(() => {
	h = harness();
	router = h.router;
});

afterEach(() => {
	router.dispose();
	setMouseInk(false);
});

describe("mouse ink armed, no pen has ever been seen: a moving mouse does not warm the palm gate", () => {
	beforeEach(() => {
		setMouseInk(true);
	});

	it("a finger landing after a mouse hover is not swallowed", () => {
		h.fire(ptr("pointermove", "mouse", 1, 500, 500));
		h.fire(finger(2));

		expect(
			router.palmsBlocked,
			"a mouse moving with mouse ink armed warmed the palm gate, and the next finger was swallowed as a palm with no pen in the room"
		).toBe(0);
	});

	it("the raw stream's half: a finger landing after a mouse pointerrawupdate is not swallowed", () => {
		h.fire(ptr("pointerrawupdate", "mouse", 1, 500, 500));
		h.fire(finger(2));

		expect(
			router.palmsBlocked,
			"a mouse pointerrawupdate with mouse ink armed warmed the palm gate, and the next finger was swallowed"
		).toBe(0);
	});

	it("and it behaves exactly as it does with mouse ink off", () => {
		setMouseInk(false);
		h.fire(ptr("pointermove", "mouse", 1, 500, 500));
		h.fire(finger(2));
		const off = router.palmsBlocked;
		h.fire(fingerUp(2));
		router.dispose();

		setMouseInk(true);
		h = harness();
		router = h.router;
		h.fire(ptr("pointermove", "mouse", 1, 500, 500));
		h.fire(finger(3));

		expect(off).toBe(0);
		expect(router.palmsBlocked, "mouse ink armed swallowed a finger that mouse ink off let through").toBe(off);
	});

	it("a mouse that draws still draws - this takes nothing away from mouse ink", () => {
		h.fire(ptr("pointerdown", "mouse", 1, 500, 500, 1));
		h.fire(ptr("pointermove", "mouse", 1, 520, 510, 1));
		h.fire(ptr("pointerup", "mouse", 1, 520, 510, 0));

		expect(h.rec.downs, "the armed mouse's stroke was not claimed").toBe(1);
		expect(h.rec.ups).toBe(1);
	});
});

describe("negative control: a real pen still warms the gate, and the palm is still swallowed", () => {
	it("a pen hovering, then a palm landing: the palm is swallowed", () => {
		h.fire(ptr("pointermove", "pen", 7, 300, 300, 0));
		h.fire(finger(2));

		expect(
			router.palmsBlocked,
			"PALM REJECTION BROKEN: a palm landing beside a hovering pen was let through"
		).toBe(1);
	});

	it("the raw stream's half: a pen pointerrawupdate, then a palm landing: swallowed", () => {
		h.router.bindRawListener();
		h.fire(ptr("pointerrawupdate", "pen", 7, 300, 300, 0));
		h.fire(finger(2));

		expect(
			router.palmsBlocked,
			"PALM REJECTION BROKEN: a palm landing beside a pen seen on the raw stream was let through"
		).toBe(1);
	});

	it("a pen hovering with mouse ink ALSO armed: still swallowed - the switch does not disarm the gate", () => {
		setMouseInk(true);
		h.fire(ptr("pointermove", "mouse", 1, 500, 500));
		h.fire(ptr("pointermove", "pen", 7, 300, 300, 0));
		h.fire(finger(2));

		expect(router.palmsBlocked, "PALM REJECTION BROKEN with mouse ink armed").toBe(1);
	});

	it("a pen DOWN with a palm landing beside it: swallowed, as today", () => {
		h.fire(ptr("pointerdown", "pen", 7, 300, 300, 1));
		expect(h.rec.downs, "the pen's contact was not claimed").toBe(1);

		h.fire(finger(2));

		expect(
			router.palmsBlocked,
			"PALM REJECTION BROKEN: a palm landing mid-stroke was let through"
		).toBe(1);

		h.fire(ptr("pointerup", "pen", 7, 300, 300, 0));
		expect(h.rec.ups).toBe(1);
	});
});
