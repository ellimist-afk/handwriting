import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { InlinePenRouter } from "./InlinePenRouter";
import { resetPenToolsForTest } from "./PenToolsMode";
import { fakeEl, installFakeWindow, penEvent, rafCallbacks, recorder, winHandlers } from "../../test/routerHarness";

const ALLOWANCE = 96;
const FINGER = 7;

let clock = 1000;
let undoWindow: () => void;
const routers: InlinePenRouter[] = [];

beforeAll(() => {
	undoWindow = installFakeWindow();
});

afterAll(() => {
	undoWindow();
});

beforeEach(() => {
	clock = 1000;
	rafCallbacks.clear();
	vi.spyOn(performance, "now").mockImplementation(() => clock);
});

afterEach(() => {
	for (const r of routers.splice(0)) r.dispose();
	vi.restoreAllMocks();
});

function touch(type: string, y: number, buttons: number): PointerEvent {
	return {
		type, pointerType: "touch", pointerId: FINGER, isPrimary: true,
		clientX: 400, clientY: y, pressure: buttons === 0 ? 0 : 0.5, buttons, button: 0,
		timeStamp: clock, tiltX: 0, tiltY: 0, width: 0, height: 0,
		preventDefault: () => {}, stopPropagation: () => {},
	} as unknown as PointerEvent;
}

function rig(startTop: number, room = 3000) {
	resetPenToolsForTest();
	const el = Object.assign(fakeEl(), { scrollWidth: 800, clientWidth: 800, scrollHeight: 600 + room, clientHeight: 600 });
	el.scrollTop = startTop;
	const pulls: { x: number; y: number }[] = [];
	let releases = 0;
	const router = new InlinePenRouter(
		el as unknown as HTMLElement,
		el as unknown as HTMLElement,
		{
			...recorder().cb,
			fingerInk: () => false,
			penOff: () => false,
			overscrollAllowancePx: () => ALLOWANCE,
			onOverscrollPull: (x: number, y: number) => pulls.push({ x, y }),
			onOverscrollRelease: () => void releases++,
		} as never,
		() => 1,
	);
	routers.push(router);
	const fire = (ev: PointerEvent): void => {
		const h = el.handlers.get(ev.type);
		if (!h) throw new Error(`no handler ${ev.type}`);
		h(ev);
	};
	const native = (type: string, stillDown: boolean): void => {
		const t = { identifier: FINGER, clientX: 400, clientY: 0, target: el };
		const fn = winHandlers.get(type);
		if (!fn) throw new Error(`no window handler ${type}`);
		fn({ type, target: el, cancelable: true, changedTouches: [t], touches: stillDown ? [t] : [], preventDefault() {}, stopPropagation() {} } as unknown as Event);
	};
	return { el, router, fire, native, pulls, releases: () => releases };
}

function swipeDown(h: ReturnType<typeof rig>, steps = 6, stepPx = 40, startY = 200): number {
	let y = startY;
	h.native("touchstart", true);
	h.fire(touch("pointerdown", y, 1));
	y += 10; clock += 16; h.fire(touch("pointermove", y, 1));
	for (let i = 0; i < steps; i++) { y += stepPx; clock += 16; h.native("touchmove", true); h.fire(touch("pointermove", y, 1)); }
	return y;
}

function runFrames(limit = 2000): number {
	let frames = 0;
	while (rafCallbacks.size > 0 && frames < limit) {
		const [id, cb] = rafCallbacks.entries().next().value as [number, FrameRequestCallback];
		rafCallbacks.delete(id);
		clock += 16;
		cb(clock);
		frames++;
	}
	return frames;
}

function travelAfter(h: ReturnType<typeof rig>): { travel: number; frames: number } {
	const at = h.el.scrollTop as number;
	const frames = runFrames();
	return { travel: Math.abs((h.el.scrollTop as number) - at), frames };
}

describe("an assisted finger scroll ended by a cancel does not glide", () => {
	it("GUARD: the same fast swipe ended by a lift glides, as today", () => {
		const h = rig(1500);
		const top0 = h.el.scrollTop as number;
		const y = swipeDown(h);
		expect(top0 - (h.el.scrollTop as number), "premise: the swipe scrolled the page").toBeGreaterThan(100);
		clock += 16;
		h.fire(touch("pointerup", y, 0));
		h.native("touchend", false);
		const t = travelAfter(h);
		expect(t.travel, `a lift glides (frames ${t.frames})`).toBeGreaterThan(50);
	});

	it("pointercancel, then the browser's touchcancel: page travel after the cancel is 0 px", () => {
		const h = rig(1500);
		const top0 = h.el.scrollTop as number;
		const y = swipeDown(h);
		expect(top0 - (h.el.scrollTop as number), "premise: the swipe scrolled the page").toBeGreaterThan(100);
		clock += 16;
		h.fire(touch("pointercancel", y, 0));
		h.native("touchcancel", false);
		const t = travelAfter(h);
		expect(t.travel, `no glide after a cancel (frames ${t.frames})`).toBe(0);
		expect(h.router.assistPointerId, "the assist state cleared").toBeNull();
		expect(h.router.assistEngaged, "the assist is no longer engaged").toBe(false);
	});

	it("GUARD: the browser's touchcancel first, then pointercancel: no glide either", () => {
		const h = rig(1500);
		const y = swipeDown(h);
		clock += 16;
		h.native("touchcancel", false);
		h.fire(touch("pointercancel", y, 0));
		const t = travelAfter(h);
		expect(t.travel, `no glide after a cancel (frames ${t.frames})`).toBe(0);
		expect(h.router.assistPointerId, "the assist state cleared").toBeNull();
	});

	it("a pen landing mid-swipe, the finger then cancelled: no glide", () => {
		const h = rig(1500);
		const y = swipeDown(h);
		clock += 16;
		h.fire(penEvent("pointerdown", clock, { pointerId: 2, isPrimary: true, x: 500, y: 300, buttons: 1 }));
		clock += 16;
		h.fire(touch("pointercancel", y, 0));
		h.native("touchcancel", false);
		const at = h.el.scrollTop as number;
		clock += 16;
		h.fire(penEvent("pointerup", clock, { pointerId: 2, isPrimary: true, x: 500, y: 300, buttons: 0, pressure: 0 }));
		runFrames();
		expect(Math.abs((h.el.scrollTop as number) - at), "the page did not coast after the finger was cancelled").toBe(0);
	});

	it("a cancel still counts the gesture as a scroll, as a lift does", () => {
		const h = rig(1500);
		const y = swipeDown(h);
		expect(h.router.assistEngaged, "premise: the assist pan is engaged").toBe(true);
		clock += 16;
		const wasPan = h.router.endAssist(touch("pointercancel", y, 0));
		expect(wasPan, "endAssist reports the cancelled gesture as an assist pan").toBe(true);
		expect(rafCallbacks.size, "and started no glide").toBe(0);
	});

	it("a cancel against the top still hands the finger's give back", () => {
		const h = rig(40);
		const y = swipeDown(h, 8, 40);
		expect(h.pulls.length, "premise: the drag ran past the top and made a give").toBeGreaterThan(0);
		const before = h.releases();
		clock += 16;
		h.fire(touch("pointercancel", y, 0));
		expect(h.releases(), "the give eased back at the cancel").toBeGreaterThan(before);
		h.native("touchcancel", false);
		const t = travelAfter(h);
		expect(t.travel, "and no glide").toBe(0);
	});

	it("the swipe after a cancelled one scrolls and glides as before", () => {
		const h = rig(2500);
		const y1 = swipeDown(h);
		clock += 16;
		h.fire(touch("pointercancel", y1, 0));
		h.native("touchcancel", false);
		runFrames();
		clock += 200;
		const top1 = h.el.scrollTop as number;
		const y2 = swipeDown(h);
		expect(top1 - (h.el.scrollTop as number), "the next swipe scrolled").toBeGreaterThan(100);
		clock += 16;
		h.fire(touch("pointerup", y2, 0));
		h.native("touchend", false);
		const t = travelAfter(h);
		expect(t.travel, `and glided after its lift (frames ${t.frames})`).toBeGreaterThan(50);
	});
});
