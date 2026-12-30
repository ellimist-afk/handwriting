import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { resetTipModeForTest, setTipMode } from "../inline/TipMode";
import { setPenReticle } from "../inline/InkOverlay";
import { setMouseInk } from "../inline/MouseInk";
import { resetPenInkForTest } from "../inline/PenInk";
import { fakeEl, installFakeWindow, penEvent } from "../../test/routerHarness";

class NoopObserver {
	observe(): void {}
	unobserve(): void {}
	disconnect(): void {}
}
const g = globalThis as unknown as Record<string, unknown>;
g.ResizeObserver ??= NoopObserver;
g.MutationObserver ??= NoopObserver;

const probe = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("./PdfViewerProbe", () => ({
	probeViewer: () => probe.current,
	viewerCanvasOf: () => null,
}));

import { PdfInkController } from "./PdfInkController";

const HOVER = "handwriting-pdf-hover";
const PAN = "handwriting-pdf-pan-drag";
const PEN = 7;
const START = { x: 120, y: 300 };
const END = { x: 200, y: 330 };

function cursorChildren(createCursor: () => any): (options?: { cls?: string }) => any {
	return (options) => {
		const cursor = createCursor();
		if (options?.cls !== "handwriting-pdf-cursor-viewport") return cursor;
		const viewport = {
			parentElement: cursor.parentElement,
			classList: { contains: (cls: string) => cls === "handwriting-pdf-cursor-viewport" },
			setCssStyles() {},
			createDiv: () => cursor,
			remove() { cursor.remove(); viewport.parentElement = null; },
		};
		cursor.parentElement = viewport;
		return viewport;
	};
}

interface Router {
	activePenId: number | null;
	activeIsPen: boolean;
	isStroking: boolean;
	dispose(): void;
}

describe("a pen contact and its lift keep the system pointer hidden on a PDF", () => {
	let uninstallWindow: () => void = () => {};
	beforeAll(() => {
		uninstallWindow = installFakeWindow();
	});
	afterAll(() => {
		uninstallWindow();
	});

	let priv: { router: Router | null; strokeAbandoned(): void; hideCursor(): void };
	let cursorStyle: Record<string, unknown>;
	let scroller: ReturnType<typeof fakeEl>;
	let writes: string[];

	const has = (c: string): boolean => scroller.classList.contains(c);
	const dotShown = (): boolean => cursorStyle.display === "block";

	function fire(ev: PointerEvent): void {
		const h = scroller.handlers.get(ev.type);
		if (!h) throw new Error(`the router registered no handler for ${ev.type}`);
		h(ev as unknown as Event);
	}
	function hover(x: number, y: number, pointerType = "pen"): void {
		fire(penEvent("pointermove", performance.now(), { pointerType, pointerId: pointerType === "pen" ? PEN : 1, x, y, pressure: 0, buttons: 0 }));
	}
	function down(x: number, y: number, pointerType = "pen"): void {
		fire(penEvent("pointerdown", performance.now(), { pointerType, pointerId: pointerType === "pen" ? PEN : 1, x, y }));
		expect(priv.router?.isStroking, "precondition: the contact was not claimed").toBe(true);
	}
	function drag(x: number, y: number, pointerType = "pen"): void {
		fire(penEvent("pointermove", performance.now(), { pointerType, pointerId: pointerType === "pen" ? PEN : 1, x, y }));
	}
	function lift(x: number, y: number, type = "pointerup", pointerType = "pen"): void {
		fire(penEvent(type, performance.now(), { pointerType, pointerId: pointerType === "pen" ? PEN : 1, x, y, pressure: 0, buttons: 0 }));
	}
	function leave(): void {
		const ev = penEvent("pointerleave", performance.now(), { pointerId: PEN, x: END.x, y: END.y, pressure: 0, buttons: 0 });
		(ev as unknown as { relatedTarget: null }).relatedTarget = null;
		fire(ev);
	}
	function contactToEnd(liftType: string | null = "pointerup"): void {
		hover(START.x, START.y);
		expect(has(HOVER), "precondition: the pen hover hid the system pointer").toBe(true);
		expect(dotShown(), "precondition: the pen hover lit the ring").toBe(true);
		vi.advanceTimersByTime(10);
		down(START.x, START.y);
		for (let i = 1; i <= 10; i++) {
			vi.advanceTimersByTime(30);
			drag(START.x + ((END.x - START.x) * i) / 10, START.y + ((END.y - START.y) * i) / 10);
		}
		if (liftType === null) return;
		vi.advanceTimersByTime(5);
		lift(END.x, END.y, liftType);
	}

	beforeEach(() => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance", "Date"] });
		resetTipModeForTest();
		setPenReticle(true);
		setMouseInk(false);
		resetPenInkForTest();
		cursorStyle = { display: "none" };
		writes = [];
		const el = fakeEl() as ReturnType<typeof fakeEl> & Record<string, unknown>;
		const classes = el.classList;
		const add = classes.add, remove = classes.remove;
		classes.add = (c: string) => {
			if (!classes.contains(c)) writes.push(`add ${c}`);
			add(c);
		};
		classes.remove = (c: string) => {
			if (classes.contains(c)) writes.push(`remove ${c}`);
			remove(c);
		};
		el.querySelector = () => null;
		el.createDiv = cursorChildren(() => ({
			setAttribute: () => {},
			remove: () => {},
			classList: { add: () => {}, remove: () => {}, toggle: () => {} },
			setCssStyles: (styles: Record<string, unknown>) => {
				Object.assign(cursorStyle, styles);
			},
			parentElement: el,
		}));
		scroller = el;
		probe.current = {
			scroller: el,
			scaleFactor: 2,
			scaleSource: "test",
			pages: [{ pageNumber: 1, leftPx: 0, topPx: 0, widthPx: 600, heightPx: 800, hasCanvas: true }],
		};
		const win = {
			devicePixelRatio: 1,
			navigator: { userAgent: "", platform: "", maxTouchPoints: 0 },
			setTimeout: (fn: () => void, ms?: number) => setTimeout(fn, ms),
			clearTimeout: (id: unknown) => clearTimeout(id as ReturnType<typeof setTimeout>),
			requestAnimationFrame: () => 0,
			cancelAnimationFrame: () => {},
			getComputedStyle: () => ({ position: "relative" }),
		};
		const controller = new PdfInkController(
			{} as HTMLElement,
			win as unknown as Window,
			() => [],
			() => "doc-1",
			() => [],
			() => {}
		);
		priv = controller as unknown as typeof priv;
		(controller as unknown as { bindTo(el: unknown): void }).bindTo(el);
	});

	afterEach(() => {
		if (priv.router) {
			priv.router.activePenId = null;
			priv.router.activeIsPen = false;
		}
		priv.router?.dispose();
		vi.useRealTimers();
		resetTipModeForTest();
		setMouseInk(false);
		resetPenInkForTest();
		setPenReticle(true);
	});

	it("P1 pen-down takes the dot off and keeps the system pointer hidden", () => {
		contactToEnd(null);
		expect(dotShown(), "the dot stayed under the hand at contact").toBe(false);
		expect(has(HOVER), "pen-down handed the native pointer back").toBe(true);
	});

	it("P2 hover, write, lift, hover again: the class is never written between the two hovers", () => {
		hover(START.x, START.y);
		const before = writes.length;
		contactToEnd();
		expect(has(HOVER), "the lift left the native pointer showing").toBe(true);
		vi.advanceTimersByTime(16);
		hover(END.x + 1, END.y + 1);
		expect(dotShown(), "the hover after the lift lit no ring").toBe(true);
		expect(writes.slice(before), "the contact or its lift wrote the cursor class").toEqual([]);
	});

	it("P3 a cancelled contact keeps the system pointer hidden too", () => {
		contactToEnd("pointercancel");
		expect(has(HOVER), "a cancelled contact handed the native pointer back").toBe(true);
	});

	it("P4 short repeated marks: no class write across five contacts", () => {
		hover(START.x, START.y);
		const before = writes.length;
		for (let i = 0; i < 5; i++) {
			vi.advanceTimersByTime(20);
			down(START.x + i * 9, START.y);
			vi.advanceTimersByTime(20);
			drag(START.x + i * 9 + 5, START.y + 5);
			vi.advanceTimersByTime(20);
			lift(START.x + i * 9 + 5, START.y + 5);
			vi.advanceTimersByTime(20);
			hover(START.x + i * 9 + 6, START.y + 6);
		}
		expect(writes.slice(before), "a short mark wrote the cursor class").toEqual([]);
	});

	it("P5 an eraser lift keeps the system pointer hidden", () => {
		setTipMode("eraser");
		contactToEnd();
		expect(has(HOVER), "the eraser's lift handed the native pointer back").toBe(true);
	});

	it("P6 a lasso lift keeps the system pointer hidden", () => {
		setTipMode("lasso");
		contactToEnd();
		expect(has(HOVER), "the lasso's lift handed the native pointer back").toBe(true);
	});

	it("P7 a pen's pan lift takes the grabbing hand off and hides the system pointer again", () => {
		setTipMode("pan");
		contactToEnd(null);
		expect(has(PAN), "precondition: the pan drag put the grabbing hand on").toBe(true);
		expect(has(HOVER), "precondition: the pan drag wears one cursor rule").toBe(false);
		vi.advanceTimersByTime(5);
		lift(END.x, END.y);
		expect(has(PAN), "the pan lift left the grabbing hand on").toBe(false);
		expect(has(HOVER), "the pan lift handed the native pointer back").toBe(true);
	});

	it("P8 the pen's own mouse-typed move at the lift point keeps the system pointer hidden", () => {
		contactToEnd();
		vi.advanceTimersByTime(4);
		hover(END.x, END.y, "mouse");
		expect(has(HOVER), "the pen's own move at the lift point handed the native pointer back").toBe(true);
	});

	describe("the pointer always comes back", () => {
		it("P9 a pen that lifts and goes out of range: the pointer is back within the pen-gone time", () => {
			contactToEnd();
			vi.advanceTimersByTime(1100);
			expect(has(HOVER), "a pen gone after its lift left the viewer with no pointer").toBe(false);
		});

		it("P10 the pen-gone time does not run out under a long contact", () => {
			contactToEnd(null);
			vi.advanceTimersByTime(3000);
			expect(has(HOVER), "the pen-gone timer fired while the pen was down").toBe(true);
			lift(END.x, END.y);
			vi.advanceTimersByTime(1100);
			expect(has(HOVER), "a pen gone after a long contact left the viewer with no pointer").toBe(false);
		});

		it("P11 a pen leaving the pane after its lift: the pointer is back at once", () => {
			contactToEnd();
			leave();
			expect(has(HOVER), "a pen that left the pane left it with no pointer").toBe(false);
		});

		it("P12 a real mouse moving elsewhere after the lift: the pointer is back by its first row", () => {
			contactToEnd();
			vi.advanceTimersByTime(4);
			hover(END.x + 200, END.y + 150, "mouse");
			expect(has(HOVER), "a real mouse was left with no pointer").toBe(false);
		});

		it("P13 a contact abandoned with no lift (a file switch, a lost window): the pointer is back", () => {
			contactToEnd(null);
			priv.strokeAbandoned();
			expect(has(HOVER), "an abandoned contact left the viewer with no pointer").toBe(false);
			expect(has(PAN)).toBe(false);
		});

		it("P14 a pen's pan lift, then out of range: the pointer is back within the pen-gone time", () => {
			setTipMode("pan");
			contactToEnd();
			vi.advanceTimersByTime(1100);
			expect(has(HOVER), "a pen gone after a pan left the viewer with no pointer").toBe(false);
			expect(has(PAN)).toBe(false);
		});

		it("P15 a contact with no hover before it hides nothing", () => {
			down(START.x, START.y);
			expect(has(HOVER), "a cold contact hid the system pointer").toBe(false);
			lift(START.x, START.y);
			expect(has(HOVER), "a cold contact's lift hid the system pointer").toBe(false);
		});

		it("P16 the reticle setting off: no class at hover, contact or lift", () => {
			setPenReticle(false);
			hover(START.x, START.y);
			down(START.x, START.y);
			lift(START.x, START.y);
			hover(START.x, START.y);
			expect(writes.filter((w) => w.includes(HOVER)), "the reticle is off and the pointer was hidden").toEqual([]);
		});
	});

	describe("a mouse is as it was", () => {
		it("P17 a mouse pan's lift gives the native pointer back and hides nothing", () => {
			setMouseInk(true);
			setTipMode("pan");
			hover(START.x, START.y, "mouse");
			down(START.x, START.y, "mouse");
			drag(END.x, END.y, "mouse");
			expect(has(PAN), "precondition: the mouse pan put the grabbing hand on").toBe(true);
			lift(END.x, END.y, "pointerup", "mouse");
			expect(has(PAN)).toBe(false);
			expect(has(HOVER), "a mouse pan's lift left the mouse with no pointer and no ring").toBe(false);
		});

		it("P19 a mouse's eraser lift gives the native pointer back, as before", () => {
			setMouseInk(true);
			setTipMode("eraser");
			hover(START.x, START.y, "mouse");
			expect(has(HOVER), "precondition: the armed mouse's ring hid the pointer").toBe(true);
			down(START.x, START.y, "mouse");
			drag(END.x, END.y, "mouse");
			lift(END.x, END.y, "pointerup", "mouse");
			expect(dotShown(), "the eraser's ring stayed after the mouse's lift").toBe(false);
			expect(has(HOVER), "a mouse's eraser lift left the mouse with no pointer and no ring").toBe(false);
		});

		it("P18 a mouse stroke keeps its dot and the class through the contact", () => {
			setMouseInk(true);
			hover(START.x, START.y, "mouse");
			down(START.x, START.y, "mouse");
			expect(dotShown(), "the mouse's dot went at contact").toBe(true);
			expect(has(HOVER)).toBe(true);
			lift(START.x, START.y, "pointerup", "mouse");
		});
	});
});
