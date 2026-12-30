import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { InlinePenRouter } from "./InlinePenRouter";
import { harness as baseHarness, installFakeWindow, penEvent } from "../../test/routerHarness";

let uninstallWindow: () => void = () => {};
beforeAll(() => {
	uninstallWindow = installFakeWindow();
});
afterAll(() => {
	uninstallWindow();
});

const built: InlinePenRouter[] = [];
function harness(): ReturnType<typeof baseHarness> {
	const h = baseHarness();
	built.push(h.router);
	return h;
}
afterEach(() => {
	for (const r of built.splice(0)) r.dispose();
});

const TAIL_MS = 350;

const snapshot = (r: InlinePenRouter) => {
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	const p = r as any;
	return {
		activePenId: p.activePenId,
		guardApplied: p.guardApplied,
		savedTouchAction: p.savedTouchAction,
		savedTouchActionKnown: p.savedTouchActionKnown,
		ownershipFn: p.ownershipFn,
		ownershipDisarmTimer: p.ownershipDisarmTimer,
		ownershipTailUntil: p.ownershipTailUntil,
		rearmTimer: p.rearmTimer,
		flingRaf: p.flingRaf,
		gesturePanned: p.gesturePanned,
		touchesAtStrokeStart: new Map(p.touchesAtStrokeStart),
		touchPos: new Map(p.touchPos),
		liveTouchIds: new Set(p.liveTouchIds),
		guardTouches: new Set(p.guardTouches),
	};
};

function clickEvent() {
	let prevented = false;
	let stopped = false;
	const ev = {
		type: "click",
		pointerType: undefined,
		preventDefault: () => void (prevented = true),
		stopPropagation: () => void (stopped = true),
	};
	return {
		ev: ev as unknown as PointerEvent,
		get suppressed() {
			return prevented || stopped;
		},
	};
}

describe("InlinePenRouter.abandonActiveStroke", () => {
	it("a stroke stranded mid-note-switch is left active without it (baseline)", () => {
		const h = harness();
		h.fire(penEvent("pointerdown", 100));
		expect(h.router.isStroking).toBe(true);

		const click = clickEvent();
		h.fireWin(click.ev);
		expect(click.suppressed).toBe(true);
		expect(h.router.isStroking).toBe(true);
	});

	it("clears the active stroke and stands the click suppressor down", () => {
		const h = harness();
		h.fire(penEvent("pointerdown", 100));
		expect(h.router.isStroking).toBe(true);

		h.router.abandonActiveStroke();
		expect(h.router.isStroking).toBe(false);

		const click = clickEvent();
		h.fireWin(click.ev);
		expect(click.suppressed).toBe(false);
	});

	it("also stands down the post-stroke tail, not just an active stroke", () => {
		const h = harness();
		h.fire(penEvent("pointerdown", 100));
		h.fire(penEvent("pointerup", 110, { pressure: 0, buttons: 0 }));
		expect(h.router.isStroking).toBe(false);

		const duringTail = clickEvent();
		h.fireWin(duringTail.ev);
		expect(duringTail.suppressed).toBe(true);

		h.router.abandonActiveStroke();

		const afterAbandon = clickEvent();
		h.fireWin(afterAbandon.ev);
		expect(afterAbandon.suppressed).toBe(false);
	});

	it("is idempotent with no active stroke (blur/switch with no pen down)", () => {
		const h = harness();
		expect(() => h.router.abandonActiveStroke()).not.toThrow();
		expect(h.router.isStroking).toBe(false);
	});
});

describe("InlinePenRouter.abandonActiveStroke is a true no-op with nothing live", () => {
	it("leaves guard style, ownership, and touch bookkeeping byte-for-byte unchanged", () => {
		const h = harness();
		const before = snapshot(h.router);

		h.router.abandonActiveStroke();

		expect(snapshot(h.router)).toEqual(before);
		expect(h.router.isStroking).toBe(false);
	});

	it("also does nothing on the window-blur path with no pen ever down", () => {
		const h = harness();
		const before = snapshot(h.router);

		h.fireWin({ type: "blur" } as unknown as PointerEvent);

		expect(snapshot(h.router)).toEqual(before);
		expect(h.rec.abandons).toBe(0);
	});
});

describe("window blur COMMITS an in-flight stroke (the 1.4.10 ruling)", () => {
	it("delivers exactly one onPenUp, and never an abandon", () => {
		const h = harness();
		h.fire(penEvent("pointerdown", 100));
		expect(h.router.isStroking).toBe(true);

		h.fireWin({ type: "blur" } as unknown as PointerEvent);

		expect(h.rec.ups, "the partial stroke was dropped instead of committed").toBe(1);
		expect(h.rec.abandons, "a committed stroke must not also report as abandoned").toBe(0);
		expect(h.router.isStroking).toBe(false);
	});

	it("reports the commit, so the caller knows the stroke ended", () => {
		const h = harness();
		h.fire(penEvent("pointerdown", 100));

		expect(h.router.finishActiveStroke()).toBe(true);
		expect(h.router.finishActiveStroke(), "nothing left to finish").toBe(false);
		expect(h.rec.ups).toBe(1);
	});

	it("a blur with nothing live is neither an up nor an abandon", () => {
		const h = harness();

		h.fireWin({ type: "blur" } as unknown as PointerEvent);

		expect(h.rec.ups).toBe(0);
		expect(h.rec.abandons).toBe(0);
	});

	it("a blur inside the post-stroke tail adds no second pen-up", () => {
		const h = harness();
		h.fire(penEvent("pointerdown", 100));
		h.fire(penEvent("pointerup", 110, { pressure: 0, buttons: 0 }));

		h.fireWin({ type: "blur" } as unknown as PointerEvent);

		expect(h.rec.ups, "the tail was committed as a second stroke").toBe(1);
		expect(h.rec.abandons).toBe(0);
	});
});

describe("a blur with a finger down strands no touch bookkeeping", () => {
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date", "performance"] });
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	const fingerDown = (el: unknown, pointerId = 21) =>
		({
			type: "pointerdown",
			pointerType: "touch",
			pointerId,
			isPrimary: true,
			target: el,
			clientX: 300,
			clientY: 400,
			pressure: 0.5,
			buttons: 1,
			button: 0,
			timeStamp: 50,
			tiltX: 0,
			tiltY: 0,
			width: 20,
			height: 20,
			preventDefault: () => {},
			stopPropagation: () => {},
		}) as unknown as PointerEvent;

	const fingerTouchStart = (el: unknown, identifier = 21) =>
		({
			type: "touchstart",
			target: el,
			changedTouches: [{ identifier }],
			preventDefault: () => {},
			stopPropagation: () => {},
		}) as unknown as PointerEvent;

	const fingerTouchEnd = (el: unknown, identifier = 21) => {
		let prevented = false;
		let stopped = false;
		const ev = {
			type: "touchend",
			target: el,
			touches: [],
			changedTouches: [{ identifier }],
			preventDefault: () => void (prevented = true),
			stopPropagation: () => void (stopped = true),
		};
		return {
			ev: ev as unknown as PointerEvent,
			get suppressed() {
				return prevented || stopped;
			},
		};
	};

	it("keeps liveTouchIds live across the blur (browser truth), clearing only touchPos and guardTouches", () => {
		const h = harness();
		h.fire(fingerDown(h.el));
		h.fireWin(fingerTouchStart(h.el));
		h.fire(penEvent("pointerdown", 100));
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const p = h.router as any;
		expect(p.touchPos.size, "harness never registered the finger").toBe(1);
		expect(p.liveTouchIds.size).toBe(1);
		expect(p.guardTouches.size).toBe(1);

		h.fireWin({ type: "blur" } as unknown as PointerEvent);

		expect(h.rec.ups, "the stroke still commits exactly once").toBe(1);
		expect(h.rec.abandons).toBe(0);
		expect(p.touchPos.size, "touchPos survived the blur").toBe(0);
		expect(p.guardTouches.size, "guardTouches survived the blur").toBe(0);
		expect(p.gesturePanned).toBe(false);
		expect(p.liveTouchIds.has(21), "the resting finger fell out of the browser-truth mirror").toBe(
			true
		);

		h.fire(penEvent("pointerup", 110, { pressure: 0, buttons: 0 }));
		h.fire(penEvent("pointerdown", 200));
		expect(
			p.touchesAtStrokeStart.has(21),
			"the resting finger was missing from the new stroke's snapshot"
		).toBe(true);

		const end = fingerTouchEnd(h.el);
		h.fireWin(end.ev);
		expect(end.suppressed, "a touch that predated the stroke was eaten as a fresh one").toBe(
			false
		);
	});

	it("so the next note switch is still the 2e880b4 no-op, guard style included", () => {
		const h = harness();
		h.fire(fingerDown(h.el));
		h.fireWin(fingerTouchStart(h.el));
		h.fire(penEvent("pointerdown", 100));

		h.fireWin({ type: "blur" } as unknown as PointerEvent);
		h.fireWin(fingerTouchEnd(h.el).ev);
		vi.advanceTimersByTime(TAIL_MS + 100);

		const before = snapshot(h.router);
		const touchActionBefore = h.el.style.touchAction;

		expect(
			h.router.abandonActiveStroke(),
			"stranded touch bookkeeping made a routine switch look live"
		).toBe(false);

		expect(snapshot(h.router)).toEqual(before);
		expect(h.el.style.touchAction, "the standing guard was un-armed").toBe(touchActionBefore);
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		expect((h.router as any).guardApplied, "guardApplied was un-armed").toBe(true);
	});
});

describe("abandonActiveStroke with touch contacts but no pen stroke (deferral 2, §17)", () => {
	const fingerDown = (el: unknown, pointerId: number, x = 300, y = 400, isPrimary = true) =>
		({
			type: "pointerdown",
			pointerType: "touch",
			pointerId,
			isPrimary,
			target: el,
			clientX: x,
			clientY: y,
			pressure: 0.5,
			buttons: 1,
			button: 0,
			timeStamp: 50,
			tiltX: 0,
			tiltY: 0,
			width: 20,
			height: 20,
			preventDefault: () => {},
			stopPropagation: () => {},
		}) as unknown as PointerEvent;

	const fingerTouchStart = (el: unknown, identifier: number) =>
		({
			type: "touchstart",
			target: el,
			changedTouches: [{ identifier }],
			preventDefault: () => {},
			stopPropagation: () => {},
		}) as unknown as PointerEvent;

	it("two contacts down, no stroke: abandon returns false and both contacts are still known", () => {
		const h = harness();
		h.fire(fingerDown(h.el, 21, 300, 400));
		h.fireWin(fingerTouchStart(h.el, 21));
		h.fire(fingerDown(h.el, 22, 340, 420, false));
		h.fireWin(fingerTouchStart(h.el, 22));

		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const p = h.router as any;
		expect(p.touchPos.size, "harness never registered both fingers").toBe(2);
		expect(p.liveTouchIds.size).toBe(2);
		expect(p.guardTouches.size).toBe(2);
		expect(h.router.isStroking, "no pen stroke was ever claimed").toBe(false);

		expect(
			h.router.abandonActiveStroke(),
			"a touch-only abandon must report no stroke was torn down"
		).toBe(false);

		expect(p.touchPos.size, "the pinch's contacts were forgotten").toBe(2);
		expect(p.touchPos.has(21), "the first contact's position was forgotten").toBe(true);
		expect(p.touchPos.has(22), "the second contact's position was forgotten").toBe(true);
		expect(p.liveTouchIds.has(21)).toBe(true);
		expect(p.liveTouchIds.has(22)).toBe(true);
		expect(p.guardTouches.has(21)).toBe(true);
		expect(p.guardTouches.has(22)).toBe(true);

		const move = {
			type: "pointermove",
			pointerType: "touch",
			pointerId: 22,
			isPrimary: true,
			target: h.el,
			clientX: 360,
			clientY: 440,
			pressure: 0.5,
			buttons: 1,
			button: 0,
			timeStamp: 60,
			tiltX: 0,
			tiltY: 0,
			width: 20,
			height: 20,
			preventDefault: () => {},
			stopPropagation: () => {},
		} as unknown as PointerEvent;
		expect(() => h.fire(move)).not.toThrow();
		expect(p.touchPos.get(22)).toEqual({ x: 360, y: 440 });
	});
	it("a stale touch contact with no stroke leaves the standing guard armed", () => {
		const h = harness();
		h.fire(fingerDown(h.el, 21, 300, 400));
		h.fireWin(fingerTouchStart(h.el, 21));

		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const p = h.router as any;
		expect(p.guardApplied, "the finger never armed the standing guard").toBe(true);
		expect(h.el.style.touchAction).toBe("none");

		expect(h.router.abandonActiveStroke(), "no stroke was torn down").toBe(false);
		expect(
			h.el.style.touchAction,
			"the standing guard was pulled out from under the next pen"
		).toBe("none");
		expect(p.guardApplied).toBe(true);

		h.router.abandonActiveStroke();
		h.router.abandonActiveStroke();
		expect(h.el.style.touchAction).toBe("none");
		expect(p.guardApplied).toBe(true);
	});

	it("a live stroke still releases the guard on abandon", () => {
		const h = harness();
		h.fire(penEvent("pointerdown", 100));
		expect(h.router.isStroking).toBe(true);
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const p = h.router as any;
		expect(p.guardApplied, "a claimed stroke arms the guard").toBe(true);

		expect(h.router.abandonActiveStroke(), "a stroke WAS torn down").toBe(true);

		expect(p.guardApplied, "a torn-down stroke must still release the guard").toBe(false);
		expect(h.el.style.touchAction).toBe("");
	});
});

describe("the ownership tail expires honestly (residual b)", () => {
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date", "performance"] });
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	it("a completed stroke's tail leaves nothing live once it has expired", () => {
		const h = harness();
		h.fire(penEvent("pointerdown", 100));
		h.fire(penEvent("pointerup", 110, { pressure: 0, buttons: 0 }));

		vi.advanceTimersByTime(TAIL_MS + 100);
		const before = snapshot(h.router);
		const touchActionBefore = h.el.style.touchAction;

		expect(h.router.abandonActiveStroke()).toBe(false);

		expect(snapshot(h.router)).toEqual(before);
		expect(h.el.style.touchAction).toBe(touchActionBefore);
	});

	it("and a blur after it is the same no-op, with no chrome call", () => {
		const h = harness();
		h.fire(penEvent("pointerdown", 100));
		h.fire(penEvent("pointerup", 110, { pressure: 0, buttons: 0 }));
		vi.advanceTimersByTime(TAIL_MS + 100);
		const before = snapshot(h.router);

		h.fireWin({ type: "blur" } as unknown as PointerEvent);

		expect(snapshot(h.router)).toEqual(before);
		expect(h.rec.abandons).toBe(0);
	});

	it("a click INSIDE the tail is still suppressed - the tail's semantics are untouched", () => {
		const h = harness();
		h.fire(penEvent("pointerdown", 100));
		h.fire(penEvent("pointerup", 110, { pressure: 0, buttons: 0 }));

		vi.advanceTimersByTime(TAIL_MS - 100);
		const click = clickEvent();
		h.fireWin(click.ev);

		expect(click.suppressed).toBe(true);
	});

	it("and a click after the tail is not", () => {
		const h = harness();
		h.fire(penEvent("pointerdown", 100));
		h.fire(penEvent("pointerup", 110, { pressure: 0, buttons: 0 }));

		vi.advanceTimersByTime(TAIL_MS + 100);
		const click = clickEvent();
		h.fireWin(click.ev);

		expect(click.suppressed).toBe(false);
	});

	it("a stroke live INSIDE the tail window still abandons true - f5f2333 stands", () => {
		const h = harness();
		h.fire(penEvent("pointerdown", 100));
		h.fire(penEvent("pointerup", 110, { pressure: 0, buttons: 0 }));
		vi.advanceTimersByTime(TAIL_MS + 100);
		h.fire(penEvent("pointerdown", 500));

		expect(h.router.abandonActiveStroke()).toBe(true);
	});
});

describe("window blur ends an in-flight stroke (Slice 2)", () => {
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date", "performance"] });
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	it("clears the active stroke and arms the ownership tail, exactly as a lift does", () => {
		const h = harness();
		h.fire(penEvent("pointerdown", 100));
		expect(h.router.isStroking).toBe(true);

		h.fireWin({ type: "blur" } as unknown as PointerEvent);
		expect(h.router.isStroking).toBe(false);

		vi.advanceTimersByTime(TAIL_MS - 100);
		const click = clickEvent();
		h.fireWin(click.ev);
		expect(click.suppressed, "the blur-ended stroke left no tail to eat its fallout").toBe(
			true
		);
	});

	it("and the suppressor comes down when that tail expires, not before", () => {
		const h = harness();
		h.fire(penEvent("pointerdown", 100));

		h.fireWin({ type: "blur" } as unknown as PointerEvent);

		vi.advanceTimersByTime(TAIL_MS + 100);
		const click = clickEvent();
		h.fireWin(click.ev);
		expect(click.suppressed, "the suppressor stayed armed past the tail").toBe(false);
	});
});

describe("InlinePenRouter.abandonActiveStroke's return value (the strip-chrome fix)", () => {
	it("true: a claimed pen stroke was live and just got torn down", () => {
		const h = harness();
		h.fire(penEvent("pointerdown", 100));
		expect(h.router.isStroking).toBe(true);

		expect(h.router.abandonActiveStroke()).toBe(true);
		expect(h.router.isStroking).toBe(false);
	});

	it("false: a fresh router with nothing live at all", () => {
		const h = harness();
		expect(h.router.abandonActiveStroke()).toBe(false);
	});

	it("false the second time: nothing left to abandon once the first call already did", () => {
		const h = harness();
		h.fire(penEvent("pointerdown", 100));

		expect(h.router.abandonActiveStroke()).toBe(true);
		expect(h.router.abandonActiveStroke()).toBe(false);
	});

	it("never calls the overlay's onPenUp itself", () => {
		const h = harness();
		h.fire(penEvent("pointerdown", 100));

		h.router.abandonActiveStroke();

		expect(h.rec.ups).toBe(0);
	});

	it("true with a touch contact present: the touch maps are still cleared", () => {
		const h = harness();
		const fingerDown = {
			type: "pointerdown",
			pointerType: "touch",
			pointerId: 21,
			isPrimary: true,
			target: h.el,
			clientX: 300,
			clientY: 400,
			pressure: 0.5,
			buttons: 1,
			button: 0,
			timeStamp: 50,
			tiltX: 0,
			tiltY: 0,
			width: 20,
			height: 20,
			preventDefault: () => {},
			stopPropagation: () => {},
		} as unknown as PointerEvent;
		const fingerTouchStart = {
			type: "touchstart",
			target: h.el,
			changedTouches: [{ identifier: 21 }],
			preventDefault: () => {},
			stopPropagation: () => {},
		} as unknown as PointerEvent;

		h.fire(fingerDown);
		h.fireWin(fingerTouchStart);
		h.fire(penEvent("pointerdown", 100));

		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const p = h.router as any;
		expect(p.touchPos.size, "harness never registered the finger").toBe(1);
		expect(p.liveTouchIds.size).toBe(1);
		expect(p.guardTouches.size).toBe(1);
		expect(h.router.isStroking).toBe(true);

		expect(h.router.abandonActiveStroke()).toBe(true);

		expect(h.router.isStroking).toBe(false);
		expect(p.touchesAtStrokeStart.size, "touchesAtStrokeStart survived a real abandon").toBe(0);
		expect(p.touchPos.size, "touchPos survived a real abandon").toBe(0);
		expect(p.liveTouchIds.size, "liveTouchIds survived a real abandon").toBe(0);
		expect(p.guardTouches.size, "guardTouches survived a real abandon").toBe(0);
	});
});

describe("releasing capture cannot re-enter the commit path", () => {
	const dispatchLostCaptureSynchronously = (h: ReturnType<typeof harness>) => {
		h.el.releasePointerCapture = () => h.fire(penEvent("lostpointercapture", 120));
	};

	it("a blur commit stays exactly one pen-up and one strokeEnd", () => {
		const h = harness();
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const feed = (h.router as any).inkFeed;
		const realStrokeEnd = feed.strokeEnd.bind(feed);
		let strokeEnds = 0;
		feed.strokeEnd = () => {
			strokeEnds++;
			realStrokeEnd();
		};

		h.fire(penEvent("pointerdown", 100));
		dispatchLostCaptureSynchronously(h);

		h.fireWin({ type: "blur" } as unknown as PointerEvent);

		expect(h.rec.ups, "the stroke committed twice").toBe(1);
		expect(strokeEnds, "the feed was ended twice").toBe(1);
		expect(h.rec.abandons).toBe(0);
		expect(h.router.isStroking).toBe(false);
	});

	it("an abandon still never reaches onPenUp, even re-entered", () => {
		const h = harness();
		h.fire(penEvent("pointerdown", 100));
		dispatchLostCaptureSynchronously(h);

		expect(h.router.abandonActiveStroke()).toBe(true);

		expect(h.rec.ups, "the abandoned stroke was committed by the re-entry").toBe(0);
		expect(h.router.isStroking).toBe(false);
	});
});
