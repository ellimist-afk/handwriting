import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { InlinePenRouter } from "./InlinePenRouter";
import { releaseTipModes, setPenReticle } from "./InkOverlay";
import { PEN_HOVER_CLASS } from "./PenCursor";
import { setMouseInk } from "./MouseInk";
import { setPenInk } from "./PenInk";
import { fakeEl, installFakeWindow, penEvent, recorder } from "../../test/routerHarness";
import { type MountedOverlay, mountOverlay } from "./mountRig.test.util";

let restore: () => void;
beforeAll(() => {
	restore = installFakeWindow();
});
afterAll(() => restore());

function reset(): void {
	setPenReticle(true);
	releaseTipModes();
	setMouseInk(false);
	setPenInk(true);
}
beforeEach(() => {
	reset();
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance", "Date"] });
});
afterEach(() => {
	vi.useRealTimers();
	reset();
});

const PEN = 7;
const START = { x: 100, y: 100 };
const END = { x: 180, y: 130 };

function hover(x: number, y: number): PointerEvent {
	return penEvent("pointermove", performance.now(), { pointerId: PEN, x, y, pressure: 0, buttons: 0 });
}
function down(x: number, y: number): PointerEvent {
	return penEvent("pointerdown", performance.now(), { pointerId: PEN, x, y });
}
function drag(x: number, y: number): PointerEvent {
	return penEvent("pointermove", performance.now(), { pointerId: PEN, x, y });
}
function lift(x: number, y: number, type = "pointerup"): PointerEvent {
	return penEvent(type, performance.now(), { pointerId: PEN, x, y, pressure: 0, buttons: 0 });
}
function mouse(x: number, y: number): PointerEvent {
	return penEvent("pointermove", performance.now(), { pointerType: "mouse", pointerId: 1, x, y, pressure: 0, buttons: 0 });
}

function routerRig() {
	const el = fakeEl();
	const rec = recorder();
	const seen = { foreign: 0, leaves: 0 };
	const router = new InlinePenRouter(el as unknown as HTMLElement, el as unknown as HTMLElement, {
		...rec.cb,
		onPenLeave: () => void seen.leaves++,
		onForeignPointer: () => void seen.foreign++,
	});
	const fire = (ev: PointerEvent) => {
		const h = el.handlers.get(ev.type);
		if (!h) throw new Error(`router registered no handler for ${ev.type}`);
		h(ev);
	};
	return { router, rec, seen, fire };
}

function strokeTo(fire: (ev: PointerEvent) => void, end = END, liftType: string | null = "pointerup"): void {
	fire(hover(START.x, START.y));
	vi.advanceTimersByTime(10);
	fire(down(START.x, START.y));
	for (let i = 1; i <= 10; i++) {
		vi.advanceTimersByTime(30);
		fire(drag(START.x + ((end.x - START.x) * i) / 10, START.y + ((end.y - START.y) * i) / 10));
	}
	if (liftType === null) return;
	vi.advanceTimersByTime(5);
	fire(lift(end.x, end.y, liftType));
}

describe("a move typed mouse at the pen's own point is the pen", () => {
	it("N1 at the lift point right after the lift: not a foreign pointer", () => {
		const r = routerRig();
		strokeTo(r.fire);
		expect(r.rec.ups, "precondition: the stroke ended").toBe(1);
		vi.advanceTimersByTime(4);
		r.fire(mouse(END.x, END.y));
		expect(r.seen.foreign + r.seen.leaves, "the pen's own move at its lift point was read as a real mouse").toBe(0);
		r.router.dispose();
	});

	it("N2 at the lift point after a cancelled stroke: not a foreign pointer", () => {
		const r = routerRig();
		strokeTo(r.fire, END, "pointercancel");
		vi.advanceTimersByTime(4);
		r.fire(mouse(END.x, END.y));
		expect(r.seen.foreign + r.seen.leaves, "the pen's own move after a cancel was read as a real mouse").toBe(0);
		r.router.dispose();
	});

	it("N3 under the nib while the pen is still down: not a foreign pointer", () => {
		const r = routerRig();
		strokeTo(r.fire, END, null);
		vi.advanceTimersByTime(4);
		r.fire(mouse(END.x, END.y));
		expect(r.seen.foreign + r.seen.leaves, "the pen's own move during the stroke was read as a real mouse").toBe(0);
		r.router.dispose();
	});

	it("N11 a pen that rests at the end of its stroke, then lifts: the lift point still counts", () => {
		const r = routerRig();
		strokeTo(r.fire, END, null);
		vi.advanceTimersByTime(400);
		r.fire(lift(END.x + 6, END.y + 6));
		vi.advanceTimersByTime(4);
		r.fire(mouse(END.x + 6, END.y + 6));
		expect(r.seen.foreign + r.seen.leaves, "the pen's own move after a rested lift was read as a real mouse").toBe(0);
		r.router.dispose();
	});

	it("N12 a pen that lands away from its last hover: the landing point counts before its first move", () => {
		const r = routerRig();
		r.fire(hover(START.x, START.y));
		vi.advanceTimersByTime(300);
		r.fire(down(END.x, END.y));
		vi.advanceTimersByTime(4);
		r.fire(mouse(END.x, END.y));
		expect(r.seen.foreign + r.seen.leaves, "the pen's own move at its landing was read as a real mouse").toBe(0);
		r.router.dispose();
	});

	it("N4 short repeated marks: no lift reads as a real mouse", () => {
		const r = routerRig();
		for (let i = 0; i < 5; i++) {
			const end = { x: START.x + 12 * (i + 1), y: START.y + 9 * (i + 1) };
			strokeTo(r.fire, end);
			vi.advanceTimersByTime(3);
			r.fire(mouse(end.x, end.y));
			vi.advanceTimersByTime(140);
		}
		expect(r.rec.ups, "precondition: five strokes ended").toBe(5);
		expect(r.seen.foreign + r.seen.leaves, "a lift in a run of short marks was read as a real mouse").toBe(0);
		r.router.dispose();
	});
});

describe("a real mouse still gets its pointer at once", () => {
	it("N5 guard: a mouse moving somewhere else right after the lift is foreign", () => {
		const r = routerRig();
		strokeTo(r.fire);
		vi.advanceTimersByTime(4);
		r.fire(mouse(END.x + 200, END.y + 150));
		expect(r.seen.foreign, "a real mouse away from the pen was not stood down").toBe(1);
		r.router.dispose();
	});

	it("N6 guard: a mouse at the lift point after the time limit is foreign", () => {
		const r = routerRig();
		strokeTo(r.fire);
		vi.advanceTimersByTime(400);
		r.fire(mouse(END.x, END.y));
		expect(r.seen.foreign, "a mouse at the old lift point long after the lift was not stood down").toBe(1);
		r.router.dispose();
	});

	it("N7 a mouse somewhere else while the pen is down waits for the lift: its first move after it is foreign", () => {
		const r = routerRig();
		strokeTo(r.fire, END, null);
		r.fire(mouse(END.x + 200, END.y + 150));
		expect(r.seen.foreign + r.seen.leaves, "a mouse move took the pointer's cover off a pen that writes").toBe(0);
		vi.advanceTimersByTime(4);
		r.fire(lift(END.x, END.y));
		vi.advanceTimersByTime(4);
		r.fire(mouse(END.x + 201, END.y + 150));
		expect(r.seen.foreign, "a real mouse away from the pen was not stood down at its first move after the lift").toBe(1);
		r.router.dispose();
	});

	it("N8 guard: the move a pen hover is followed by stays the pen, as before", () => {
		const r = routerRig();
		r.fire(hover(START.x, START.y));
		vi.advanceTimersByTime(4);
		r.fire(mouse(START.x, START.y));
		expect(r.seen.foreign + r.seen.leaves).toBe(0);
		r.router.dispose();
	});
});

describe("the note keeps the system pointer hidden through a lift", () => {
	interface Pane {
		m: MountedOverlay;
		router: Record<string, any>;
		has(c: string): boolean;
	}
	function withPane(body: (p: Pane) => void): void {
		const m = mountOverlay("pen-lift-pointer.md");
		const p: Pane = { m, router: m.o.router as Record<string, any>, has: (c) => m.scrollDOM.classes.has(c) };
		try {
			body(p);
		} finally {
			p.router.activePenId = null;
			m.destroy();
		}
	}
	function fireOn(p: Pane): (ev: PointerEvent) => void {
		return (ev) => {
			if (ev.type === "pointerdown") p.router.pointerDown(ev);
			else if (ev.type === "pointermove") p.router.pointerMove(ev);
			else p.router.pointerUpOrCancel(ev);
		};
	}

	it("N9 hover, stroke, lift, the pen's own mouse-typed move: the class never comes off", () => {
		withPane((p) => {
			const fire = fireOn(p);
			fire(hover(START.x, START.y));
			expect(p.has(PEN_HOVER_CLASS), "precondition: the pen hover hid the system pointer").toBe(true);
			strokeTo(fire);
			expect(p.has(PEN_HOVER_CLASS), "the lift itself gave the system pointer back").toBe(true);
			vi.advanceTimersByTime(4);
			fire(mouse(END.x, END.y));
			expect(p.has(PEN_HOVER_CLASS), "the pen's own move at the lift point gave the text cursor back").toBe(true);
		});
	});

	it("N10 guard: a real mouse moving elsewhere after the lift gets its pointer by its first row", () => {
		withPane((p) => {
			const fire = fireOn(p);
			strokeTo(fire);
			vi.advanceTimersByTime(4);
			fire(mouse(END.x + 200, END.y + 150));
			expect(p.has(PEN_HOVER_CLASS), "a real mouse was left with no pointer").toBe(false);
		});
	});
});
