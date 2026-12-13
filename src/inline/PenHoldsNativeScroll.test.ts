/**
 * THE PEN STOPS A NATIVE SCROLL THE HAND STARTED IN THE OPEN WINDOW.
 *
 * For a second after a finger pan lifts, the next touch gesture in the note is the browser's own (the open window). A
 * finger or the writing hand that lands there and drags pans the note natively, and the browser fixed that gesture at
 * contact: the pen arming the guard later does not stop it, so the page slid under the stroke while the hand moved.
 *
 * THE FIX: a pen that comes near or down while the window is open and a touch is down holds the scroller (overflow
 * hidden, the scrollbar's room kept) until the pen is up and no touch is down for a few frames in a row; then the
 * scroller's own inline styles go back as they were. A shut window, no touch down, or nothing to scroll holds nothing.
 * The hold also ends by itself within a second once the pen is neither near nor down, so a touch whose end never
 * reached the router cannot keep the note from scrolling.
 *
 * The browser's half (a hidden overflow stops a pan already under way) is real Chromium's, read by the pen-over-pan
 * arm (test/render/InlinePanPalmPen.arm.test.ts). These cells read the router's half: when the hold starts, what it
 * writes, when it ends, and what it puts back.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { clearInlinePenTrace, InlinePenRouter } from "./InlinePenRouter";
import { resetPenToolsForTest } from "./PenToolsMode";
import { fakeEl, installFakeWindow, penEvent, rafCallbacks, recorder, winHandlers } from "../../test/routerHarness";

let undoWindow: () => void;
const routers: InlinePenRouter[] = [];

beforeAll(() => {
	undoWindow = installFakeWindow();
});

afterAll(() => {
	undoWindow();
});

afterEach(() => {
	for (const r of routers.splice(0)) r.dispose();
	clearInlinePenTrace();
	rafCallbacks.clear();
});

/** An inline style that keeps names, values and priorities, as a browser's does. */
function fakeStyle() {
	const props = new Map<string, { value: string; priority: string }>();
	return {
		touchAction: "",
		props,
		getPropertyValue: (n: string) => props.get(n)?.value ?? "",
		getPropertyPriority: (n: string) => props.get(n)?.priority ?? "",
		setProperty: (n: string, v: string, p = "") => void props.set(n, { value: v, priority: p }),
		removeProperty: (n: string) => {
			const v = props.get(n)?.value ?? "";
			props.delete(n);
			return v;
		},
	};
}

/** Runs every frame callback due now, `n` times over. */
function frames(n: number): void {
	for (let i = 0; i < n; i++) {
		const due = [...rafCallbacks.entries()];
		for (const [id] of due) rafCallbacks.delete(id);
		for (const [, cb] of due) cb(0);
	}
}

/** One note pane on a long page. `bar`: the vertical scrollbar's room in px (0: an overlay scrollbar or none). */
function pane(opts: { bar?: number } = {}) {
	resetPenToolsForTest();
	const bar = opts.bar ?? 12;
	const style = fakeStyle();
	const el = fakeEl() as ReturnType<typeof fakeEl> & Record<string, unknown>;
	Object.assign(el, {
		style,
		clientWidth: 800,
		clientHeight: 600,
		clientLeft: 0,
		offsetWidth: 800 + bar,
		scrollWidth: 800,
		scrollHeight: 5000,
		scrollTo(o: { left?: number; top?: number }) {
			if (o.left !== undefined) el.scrollLeft = o.left;
			if (o.top !== undefined) el.scrollTop = o.top;
		},
	});
	el.scrollTop = 1000;
	let clock = 10;
	const router = new InlinePenRouter(
		el as unknown as HTMLElement,
		el as unknown as HTMLElement,
		{ ...recorder().cb, fingerInk: () => false, penOff: () => false } as never,
		() => 1
	);
	routers.push(router);
	const peek = router as unknown as { manip: { current: string }; guardApplied: boolean; penScrollHold: unknown };
	const send = (type: string, pointerType: string, id: number, x: number, y: number, buttons: number) => {
		// Every touch here lands with no other on the glass, so each is the primary one.
		el.handlers.get(type)!(penEvent(type, clock, { pointerId: id, pointerType, x, y, pressure: buttons ? 0.5 : 0, buttons, isPrimary: true }));
	};
	const live = new Set<number>();
	/** The touch stream's own event, as the window hears it. */
	const native = (type: "touchstart" | "touchend", id: number) => {
		if (type === "touchstart") live.add(id);
		else live.delete(id);
		winHandlers.get(type)?.({
			type,
			target: el,
			changedTouches: [{ identifier: 500 + id, touchType: "direct", radiusX: 8, radiusY: 8 }],
			touches: [...live].map((i) => ({ identifier: 500 + i, touchType: "direct" })),
			preventDefault() {},
			stopPropagation() {},
		} as unknown as Event);
	};
	return {
		el,
		style,
		peek,
		guard: () => peek.manip.current,
		held: () => (peek.penScrollHold ?? null) !== null,
		/** A finger pan carried by the router, then its lift: the window opens. */
		panAndLift(id = 31): void {
			send("pointerdown", "touch", id, 400, 300, 1);
			native("touchstart", id);
			for (let i = 1; i <= 3; i++) {
				clock += 16;
				send("pointermove", "touch", id, 400, 300 - i * 10, 1);
			}
			clock += 16;
			send("pointerup", "touch", id, 400, 270, 0);
			native("touchend", id);
		},
		/** A contact in the open window that the browser takes for its own pan: down, then pointercancel; still on the glass. */
		nativePan(id = 32): void {
			clock += 300;
			send("pointerdown", "touch", id, 500, 400, 1);
			native("touchstart", id);
			clock += 16;
			send("pointercancel", "touch", id, 500, 380, 0);
		},
		/** A contact under the standing guard: the router carries it. */
		fingerDown(id = 33): void {
			send("pointerdown", "touch", id, 500, 400, 1);
			native("touchstart", id);
		},
		touchOff(id: number): void {
			native("touchend", id);
		},
		hover(): void {
			clock += 16;
			send("pointermove", "pen", 9, 230, 215, 0);
		},
		penDown(): void {
			clock += 16;
			send("pointerdown", "pen", 9, 240, 220, 1);
		},
		penUp(): void {
			clock += 16;
			send("pointermove", "pen", 9, 260, 220, 1);
			clock += 16;
			send("pointerup", "pen", 9, 260, 220, 0);
		},
		/** The pen goes out of range: its leave, to no element. */
		penLeaves(): void {
			clock += 16;
			const e = penEvent("pointerleave", clock, { pointerId: 9, pointerType: "pen", x: 230, y: 215, pressure: 0, buttons: 0, isPrimary: true });
			el.handlers.get("pointerleave")!({ ...e, relatedTarget: null } as unknown as PointerEvent);
		},
	};
}

describe("a pen over a native scroll in the open window holds the scroller until the pen is up and the hand is off", () => {
	it("the pen comes near: overflow hidden both ways, the scrollbar's room kept; down and up with the hand still on: held", () => {
		const p = pane();
		p.panAndLift();
		expect(p.guard(), "premise: the pan's lift opened the window").toBe("touch-linger");
		p.nativePan();
		expect(p.peek.guardApplied, "premise: the window is open").toBe(false);
		expect(p.held(), "premise: no hold before the pen").toBe(false);
		p.hover();
		expect(p.held()).toBe(true);
		expect(p.style.props.get("overflow-y")).toEqual({ value: "hidden", priority: "important" });
		expect(p.style.props.get("overflow-x")).toEqual({ value: "hidden", priority: "important" });
		expect(p.style.props.get("scrollbar-gutter")).toEqual({ value: "stable", priority: "important" });
		p.penDown();
		p.penUp();
		frames(20);
		expect(p.held(), "the hand is still on the glass").toBe(true);
	});

	it("the hand lifts, then six quiet frames: the hold ends and the scroller's own inline styles are back", () => {
		const p = pane();
		p.style.setProperty("overflow-y", "scroll");
		p.panAndLift();
		p.nativePan();
		p.penDown();
		expect(p.held(), "the pen down alone starts the hold").toBe(true);
		p.penUp();
		p.touchOff(32);
		frames(5);
		expect(p.held(), "five quiet frames: still held").toBe(true);
		frames(1);
		expect(p.held()).toBe(false);
		expect(p.style.props.get("overflow-y"), "its own value, back").toEqual({ value: "scroll", priority: "" });
		expect(p.style.props.has("overflow-x"), "nothing of its own: removed").toBe(false);
		expect(p.style.props.has("scrollbar-gutter")).toBe(false);
	});

	it("the hand lifts while the pen is still down: the hold waits for the pen's lift", () => {
		const p = pane();
		p.panAndLift();
		p.nativePan();
		p.penDown();
		p.touchOff(32);
		frames(20);
		expect(p.held(), "the pen is down").toBe(true);
		p.penUp();
		frames(5);
		expect(p.held()).toBe(true);
		frames(1);
		expect(p.held()).toBe(false);
	});

	it("a touch that lands in the quiet frames starts the count again", () => {
		const p = pane();
		p.panAndLift();
		p.nativePan();
		p.penDown();
		p.penUp();
		p.touchOff(32);
		frames(4);
		p.fingerDown(34);
		frames(4);
		p.touchOff(34);
		frames(5);
		expect(p.held(), "five quiet frames since the second lift").toBe(true);
		frames(1);
		expect(p.held()).toBe(false);
	});

	it("a scrollbar that takes no room (overlay, or none): overflow hidden, the gutter left as it was", () => {
		const p = pane({ bar: 0 });
		p.panAndLift();
		p.nativePan();
		p.hover();
		expect(p.held()).toBe(true);
		expect(p.style.props.get("overflow-y")?.value).toBe("hidden");
		expect(p.style.props.has("scrollbar-gutter")).toBe(false);
	});

	it("disposed mid-hold: the scroller's styles are back", () => {
		const p = pane();
		p.panAndLift();
		p.nativePan();
		p.hover();
		expect(p.held(), "premise").toBe(true);
		routers.splice(0).forEach((r) => r.dispose());
		expect(p.held()).toBe(false);
		expect(p.style.props.has("overflow-y")).toBe(false);
		expect(p.style.props.has("overflow-x")).toBe(false);
		expect(p.style.props.has("scrollbar-gutter")).toBe(false);
	});

	it("a touch whose end never came: the hold stands while the pen hovers, and ends within a second of the pen leaving", () => {
		const p = pane();
		p.style.setProperty("overflow-y", "scroll");
		p.panAndLift();
		// Its start comes; its end never reaches the router (a touch whose target left the page while it was down).
		p.nativePan();
		let now = performance.now();
		const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
		try {
			p.hover();
			expect(p.held(), "premise: the pen's hover holds the scroller").toBe(true);
			const hold = p.peek.penScrollHold;
			// Near for a second and a half, a hover sample every frame: the one hold stands on every frame, past the
			// bound. A hold that ended and was taken again by the next sample is not the same hold.
			for (let ms = 0; ms < 1500; ms += 16) {
				now += 16;
				p.hover();
				frames(1);
				expect(p.peek.penScrollHold, `the pen is near, ${ms} ms in: the first hold still stands`).toBe(hold);
			}
			expect(p.held(), "the pen is near").toBe(true);
			p.penLeaves();
			const left = now;
			while (p.held() && now - left < 1000) {
				now += 16;
				frames(1);
			}
			expect(p.held(), `still held ${now - left} ms after the pen left`).toBe(false);
			expect(p.style.props.get("overflow-y"), "its own value, back").toEqual({ value: "scroll", priority: "" });
			expect(p.style.props.has("overflow-x")).toBe(false);
			expect(p.style.props.has("scrollbar-gutter")).toBe(false);
		} finally {
			clock.mockRestore();
		}
	});
});

/** A clock that only moves when a cell moves it: the gate's hover tail and the hold's away count both read it. */
function stillClock() {
	const t = { now: performance.now() };
	const spy = vi.spyOn(performance, "now").mockImplementation(() => t.now);
	return { t, restore: () => spy.mockRestore() };
}

/** Frames pass with the pen away until the hold ends or a second is up; returns how long the hold stood. */
function untilReleased(p: { held(): boolean }, t: { now: number }): number {
	const left = t.now;
	while (p.held() && t.now - left < 1000) {
		t.now += 16;
		frames(1);
	}
	return t.now - left;
}

describe("the pen comes back while a touch that was down when a hold started is still down: held again, guard up or not", () => {
	it("the hold ended pen-gone with the touch still dragging; the pen comes near again: held; down again: held; the touch lifts: it ends", () => {
		const p = pane();
		p.style.setProperty("overflow-y", "scroll");
		p.panAndLift();
		p.nativePan();
		const { t, restore } = stillClock();
		try {
			p.hover();
			expect(p.held(), "premise: the pen's hover holds the scroller").toBe(true);
			p.penLeaves();
			const first = untilReleased(p, t);
			expect(p.held(), `premise: the hold ended once the pen was away (${first} ms)`).toBe(false);
			expect(p.peek.guardApplied, "premise: the pen put the guard up").toBe(true);
			t.now += 400;
			p.hover();
			expect(p.held(), "the pen is near again and the touch is still down").toBe(true);
			expect(p.style.props.get("overflow-y")).toEqual({ value: "hidden", priority: "important" });
			expect(p.style.props.get("overflow-x")).toEqual({ value: "hidden", priority: "important" });
			p.penLeaves();
			const second = untilReleased(p, t);
			expect(p.held(), `still held ${second} ms after the pen left`).toBe(false);
			t.now += 400;
			p.penDown();
			expect(p.held(), "the pen comes straight down, the touch still down").toBe(true);
			p.penUp();
			p.touchOff(32);
			frames(10);
			expect(p.held(), "the pen is up and the hand is off").toBe(false);
			expect(p.style.props.get("overflow-y"), "its own value, back").toEqual({ value: "scroll", priority: "" });
			expect(p.style.props.has("overflow-x")).toBe(false);
			expect(p.style.props.has("scrollbar-gutter")).toBe(false);
			p.hover();
			expect(p.held(), "no touch down now: nothing held").toBe(false);
		} finally {
			restore();
		}
	});

	it("a touch that landed with the guard up never starts a hold while the guard is up, though it was down as one started", () => {
		const p = pane();
		p.panAndLift();
		p.nativePan();
		const { t, restore } = stillClock();
		try {
			p.hover();
			expect(p.held(), "premise: the pen's hover holds the scroller").toBe(true);
			expect(p.peek.guardApplied, "premise: the pen put the guard up").toBe(true);
			// The writing hand comes down under the standing guard.
			p.fingerDown(33);
			p.penLeaves();
			untilReleased(p, t);
			expect(p.held(), "premise: the hold ended once the pen was away").toBe(false);
			t.now += 400;
			p.hover();
			expect(p.held(), "premise: the open window's touch is still down, so the pen holds again").toBe(true);
			p.penLeaves();
			untilReleased(p, t);
			expect(p.held(), "premise: that hold ended too").toBe(false);
			p.touchOff(32);
			expect(p.peek.guardApplied, "premise: the guard is still up").toBe(true);
			t.now += 400;
			p.hover();
			p.penDown();
			expect(p.held(), "only the hand that landed under the guard is down").toBe(false);
			expect(p.style.props.has("overflow-y")).toBe(false);
			expect(p.style.props.has("overflow-x")).toBe(false);
			expect(p.style.props.has("scrollbar-gutter")).toBe(false);
		} finally {
			restore();
		}
	});

	it("a touch whose end never came: the pen comes back and holds again, and each hold ends within a second of it leaving", () => {
		const p = pane();
		p.style.setProperty("overflow-y", "scroll");
		p.panAndLift();
		// Its start comes; its end never reaches the router.
		p.nativePan();
		const { t, restore } = stillClock();
		try {
			for (let round = 1; round <= 4; round++) {
				if (round % 2 === 1) {
					for (let ms = 0; ms < 200; ms += 16) {
						t.now += 16;
						p.hover();
						frames(1);
					}
				} else {
					p.hover();
					p.penDown();
					p.penUp();
				}
				expect(p.held(), `round ${round}: the pen is back and the touch is still down: held`).toBe(true);
				p.penLeaves();
				const stood = untilReleased(p, t);
				expect(p.held(), `round ${round}: still held ${stood} ms after the pen left`).toBe(false);
				expect(p.style.props.get("overflow-y"), `round ${round}: its own value, back`).toEqual({ value: "scroll", priority: "" });
				expect(p.style.props.has("overflow-x")).toBe(false);
				expect(p.style.props.has("scrollbar-gutter")).toBe(false);
				t.now += 400;
			}
		} finally {
			restore();
		}
	});
});

describe("nothing is held where the browser has no pan of its own", () => {
	it("the window shut (the guard up): a finger the router carries, then the pen: nothing held", () => {
		const p = pane();
		p.fingerDown();
		expect(p.peek.guardApplied, "premise: the standing guard is up").toBe(true);
		p.hover();
		p.penDown();
		expect(p.held()).toBe(false);
		expect(p.style.props.has("overflow-y")).toBe(false);
	});

	it("the window open, no touch down: the pen holds nothing", () => {
		const p = pane();
		p.panAndLift();
		expect(p.peek.guardApplied, "premise: the window is open").toBe(false);
		p.hover();
		p.penDown();
		expect(p.held()).toBe(false);
		expect(p.style.props.has("overflow-y")).toBe(false);
	});

	it("a page with nothing to scroll: nothing held", () => {
		const p = pane();
		p.panAndLift();
		p.nativePan();
		// The page fits by the time the pen comes (the note was cut short); the window and the touch are as before.
		Object.assign(p.el, { scrollHeight: 600 });
		expect(p.peek.guardApplied, "premise: the window is open").toBe(false);
		p.hover();
		expect(p.held()).toBe(false);
		expect(p.style.props.has("overflow-y")).toBe(false);
	});
});
