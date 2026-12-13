/**
 * The keyboard the pen holds down stays held for a touch the palm gate swallows at landing; a finger with no pen near, a
 * mouse, or a blur gives it back, as before. Through a real router and the real hold; stubbed: window, performance.now and
 * the editor's root and content.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { holdKeyboardForEveryPen } from "./InlineFocus";
import { InlinePenRouter } from "./InlinePenRouter";
import { liveRouters } from "./InlinePenRouterTrace";
import { resetPenToolsForTest } from "./PenToolsMode";
import { fakeEl, installFakeWindow, penEvent, recorder } from "../../test/routerHarness";

let clock = 1000;
let undo: () => void;
const routers: InlinePenRouter[] = [];
const unholds: Array<() => void> = [];
beforeAll(() => { undo = installFakeWindow(); });
afterAll(() => undo());
beforeEach(() => { clock = 1000; vi.spyOn(performance, "now").mockImplementation(() => clock); resetPenToolsForTest(); });
afterEach(() => {
	for (const u of unholds.splice(0)) u();
	for (const r of routers.splice(0)) r.dispose();
	vi.restoreAllMocks();
});

const PEN = 9;
const TOUCH = 21;

/** An editor whose root holds the router's scroller (`owned` false: it does not), with the pen keyboard hold on. */
function editor(opts: { fingerInk?: boolean; owned?: boolean } = {}) {
	const scroller = fakeEl() as ReturnType<typeof fakeEl> & Record<string, unknown>;
	Object.assign(scroller, {
		clientWidth: 800, clientHeight: 600, scrollWidth: 100_000, scrollHeight: 100_000,
		scrollTo(o: { left: number; top: number }) { scroller.scrollLeft = o.left; scroller.scrollTop = o.top; },
	});
	scroller.scrollLeft = 5000;
	scroller.scrollTop = 5000;
	const router = new InlinePenRouter(scroller as unknown as HTMLElement, scroller as unknown as HTMLElement,
		{ ...recorder().cb, fingerInk: () => opts.fingerInk ?? false, penOff: () => false } as never, () => 1);
	routers.push(router);
	router.setCanvasMomentumDisabled(true);
	const rootDown = new Set<(e: Event) => void>();
	const root: { contains(n: unknown): boolean; addEventListener(t: string, h: (e: Event) => void): void; removeEventListener(t: string, h: (e: Event) => void): void } = {
		contains: (n) => n === root || (opts.owned !== false && n === scroller),
		addEventListener: (t, h) => { if (t === "pointerdown") rootDown.add(h); },
		removeEventListener: (t, h) => { if (t === "pointerdown") rootDown.delete(h); },
	};
	const attrs = new Map<string, string>();
	const blurs = new Set<() => void>();
	const content = {
		getAttribute: (k: string) => attrs.get(k) ?? null,
		setAttribute: (k: string, v: string) => void attrs.set(k, v),
		removeAttribute: (k: string) => void attrs.delete(k),
		addEventListener: (t: string, h: () => void) => { if (t === "blur") blurs.add(h); },
		removeEventListener: (t: string, h: () => void) => { if (t === "blur") blurs.delete(h); },
	};
	unholds.push(holdKeyboardForEveryPen({ hasFocus: true, contentDOM: content, dom: root, scrollDOM: scroller } as never, () => null));
	/** One event `dt` ms after the last: a pointerdown reaches the root's capture listeners first, then the router. */
	const fire = (type: string, pointerType: string, id: number, x: number, y: number, buttons: number, dt = 16) => {
		clock += dt;
		const ev = penEvent(type, clock, { pointerId: id, pointerType, x, y, pressure: buttons ? 0.5 : 0, buttons });
		if (type === "pointerdown") for (const h of [...rootDown]) h(ev);
		scroller.handlers.get(type)?.(ev);
	};
	/** A quick stroke: its pen-down places the hold. */
	const stroke = (dt = 30) => {
		fire("pointerdown", "pen", PEN, 200, 200, 1, dt);
		fire("pointermove", "pen", PEN, 220, 210, 1);
		fire("pointerup", "pen", PEN, 220, 210, 0);
	};
	/** The pen in hover range, no contact: `n` hover reports 16 ms apart. */
	const hover = (n: number, dt = 30) => {
		for (let i = 0; i < n; i++) fire("pointermove", "pen", PEN, 200 + i, 200, 0, i === 0 ? dt : 16);
	};
	const touchDown = (dt = 16) => fire("pointerdown", "touch", TOUCH, 300, 400, 1, dt);
	const held = () => attrs.get("inputmode") === "none";
	const blur = () => { for (const h of [...blurs]) h(); };
	return { router, fire, stroke, hover, touchDown, held, blur };
}

describe("red first: a touch the palm gate swallows at landing keeps the pen's keyboard held", () => {
	it("gate hot: the pen hovers after writing and a touch lands", () => {
		const e = editor();
		e.stroke();
		e.hover(3);
		expect(e.held(), "premise: the pen-down placed the hold").toBe(true);
		e.touchDown();
		expect(e.router.palmsBlocked, "premise: the gate swallowed the touch").toBe(1);
		expect(e.held(), "the keyboard stays held for the swallowed touch").toBe(true);
	});

	it("two panes: the pen hovers over the other pane and a touch lands in this one", () => {
		const a = editor();
		const b = editor();
		b.stroke();
		expect(b.held(), "premise: the pen-down placed the hold here").toBe(true);
		a.hover(3, 300);
		const at = clock + 16;
		expect(b.router.gate.blocksNewTouch(at), "premise: this pane's own gate is cold at the touch").toBe(false);
		expect(a.router.gate.blocksNewTouch(at), "premise: the other pane's gate is hot at the touch").toBe(true);
		b.touchDown();
		expect(b.router.palmsBlocked, "premise: the gate swallowed the touch").toBe(1);
		expect(b.held(), "the keyboard stays held for the swallowed touch").toBe(true);
	});

	it("two panes, this pane's own lift tail still hot: the pen hovers over the other pane and a touch lands in this one", () => {
		const a = editor();
		const b = editor();
		b.stroke();
		expect(b.held(), "premise: the pen-down placed the hold here").toBe(true);
		a.hover(3);
		expect(b.router.gate.blocksNewTouch(clock + 16), "premise: this pane's own gate is hot at the touch").toBe(true);
		b.touchDown();
		expect(b.router.palmsBlocked, "premise: the gate swallowed the touch").toBe(1);
		expect(b.held(), "the keyboard stays held for the swallowed touch").toBe(true);
	});
});

describe("green, unedited: the keyboard comes back as before", () => {
	it("no pen near: a finger long after the pen left", () => {
		const e = editor();
		e.stroke();
		e.touchDown(5000);
		expect(e.router.palmsBlocked, "premise: the gate let the finger through").toBe(0);
		expect(e.held(), "a finger with no pen near gives the keyboard back").toBe(false);
	});

	it("a mouse with the gate hot", () => {
		const e = editor();
		e.stroke();
		e.hover(3);
		e.fire("pointerdown", "mouse", 1, 300, 400, 1);
		expect(e.held(), "a mouse gives the keyboard back").toBe(false);
	});

	it("a blur with the gate hot", () => {
		const e = editor();
		e.stroke();
		e.hover(3);
		e.blur();
		expect(e.held(), "a blur gives the keyboard back").toBe(false);
	});

	it("no live router owns the root: a touch with the gate hot", () => {
		const e = editor({ owned: false });
		e.stroke();
		e.hover(3);
		e.touchDown();
		expect(e.held(), "with no owner the release is as today").toBe(false);
	});

	it("no router live: a touch after the only router is gone", () => {
		const e = editor();
		e.stroke();
		e.hover(3);
		for (const r of routers.splice(0)) r.dispose();
		expect(liveRouters.size, "premise: no router live").toBe(0);
		expect(e.held(), "premise: the hold outlives the router").toBe(true);
		e.touchDown();
		expect(e.held(), "with no router live a touch gives the keyboard back").toBe(false);
	});
});

describe("record: what the hold does beside the router's own choices", () => {
	it("finger ink on, gate hot: the landing claims ink before the gate asks, and the keyboard stays held", () => {
		const e = editor({ fingerInk: true });
		e.stroke();
		e.hover(3);
		e.touchDown();
		expect(e.router.palmsBlocked, "premise: the router took the finger as ink, not as a palm").toBe(0);
		expect(e.held(), "the keyboard read asks the gate, which is hot").toBe(true);
	});

	it("a swallowed touch that earns parole: the keyboard stays held, as decided at landing", () => {
		const e = editor();
		e.stroke();
		e.hover(3);
		e.touchDown();
		expect(e.router.hasActiveNavigation, "premise: swallowed, not yet a pan").toBe(false);
		e.fire("pointermove", "touch", TOUCH, 330, 400, 1);
		expect(e.router.hasActiveNavigation, "premise: the swipe earned parole and became the assist pan").toBe(true);
		expect(e.held(), "parole does not give the keyboard back").toBe(true);
	});
});
