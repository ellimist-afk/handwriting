/**
 * A touch is a tap only if the palm gate is open when it lands, open when it lifts, and no pen hovered or went down in
 * any pane in between. Through real routers; stubbed: callbacks, window, performance.now. onTapLift is where a tap drops a
 * selection or toggles Attach, so a palm that never reaches it does neither.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { InlinePenRouter } from "./InlinePenRouter";
import { resetPenToolsForTest } from "./PenToolsMode";
import { fakeEl, installFakeWindow, penEvent, recorder } from "../../test/routerHarness";

let clock = 1000;
let undo: () => void;
const routers: InlinePenRouter[] = [];
beforeAll(() => { undo = installFakeWindow(); });
afterAll(() => undo());
beforeEach(() => { clock = 1000; vi.spyOn(performance, "now").mockImplementation(() => clock); resetPenToolsForTest(); });
afterEach(() => {
	for (const r of routers.splice(0)) r.dispose();
	vi.restoreAllMocks();
});

const PEN = 9;
const PALM = 21;

/** `leaveEntry`: the note's callback that lets a pen leaving range end the hover hold. */
function pane(opts: { leaveEntry?: boolean } = {}) {
	const el = fakeEl() as ReturnType<typeof fakeEl> & Record<string, unknown>;
	Object.assign(el, {
		clientWidth: 800, clientHeight: 600, scrollWidth: 100_000, scrollHeight: 100_000,
		scrollTo(o: { left: number; top: number }) { el.scrollLeft = o.left; el.scrollTop = o.top; },
	});
	el.scrollLeft = 5000;
	el.scrollTop = 5000;
	const rec = recorder();
	let taps = 0;
	const router = new InlinePenRouter(el as unknown as HTMLElement, el as unknown as HTMLElement,
		{ ...rec.cb, fingerInk: () => false, penOff: () => false, onTapLift: () => { taps++; return true; },
			...(opts.leaveEntry ? { penLeaveEndsHoverHold: () => true } : {}) } as never, () => 1);
	routers.push(router);
	router.setCanvasMomentumDisabled(true);
	/** One event `dt` ms after the last one, on any pane. */
	const fire = (type: string, pointerType: string, id: number, x: number, y: number, buttons: number, dt = 16) => {
		clock += dt;
		el.handlers.get(type)!(penEvent(type, clock, { pointerId: id, pointerType, x, y, pressure: buttons ? 0.5 : 0, buttons }));
	};
	const palmDown = (dt = 16) => fire("pointerdown", "touch", PALM, 300, 400, 1, dt);
	const palmUp = (dt: number) => fire("pointerup", "touch", PALM, 302, 401, 0, dt);
	/** A quick stroke; the lift is the pen's last event, no hover after it. */
	const stroke = (dt = 30) => {
		fire("pointerdown", "pen", PEN, 200, 200, 1, dt);
		fire("pointermove", "pen", PEN, 220, 210, 1);
		fire("pointerup", "pen", PEN, 220, 210, 0);
	};
	/** The pen in hover range, no contact: `n` hover reports 16 ms apart. */
	const hover = (n: number, dt = 30) => {
		for (let i = 0; i < n; i++) fire("pointermove", "pen", PEN, 200 + i, 200, 0, i === 0 ? dt : 16);
	};
	/** The pen goes out of range: a leave to no element, `dt` ms after the last event. */
	const leave = (dt = 16) => {
		clock += dt;
		el.handlers.get("pointerleave")!({
			...penEvent("pointerleave", clock, { pointerId: PEN, pointerType: "pen", x: 210, y: 200, pressure: 0, buttons: 0 }),
			relatedTarget: null,
		} as unknown as PointerEvent);
	};
	return { router, rec, fire, palmDown, palmUp, stroke, hover, leave, taps: () => taps };
}

describe("a palm that lands with no pen near, then the pen comes: never a tap", () => {
	it("cell 1: the pen makes a quick stroke and the palm lifts inside the lift tail", () => {
		const p = pane();
		p.palmDown();
		p.stroke();
		expect(p.rec.downs, "premise: the pen drew").toBe(1);
		p.palmUp(100);
		expect(p.taps(), "the palm is no tap").toBe(0);
	});

	it("cell 2: the pen hovers, no stroke, and the palm lifts while it hovers", () => {
		const p = pane();
		p.palmDown();
		p.hover(5);
		p.palmUp(16);
		expect(p.taps(), "the palm is no tap").toBe(0);
	});

	it("cell 3: the pen makes a quick stroke and the palm lifts after the lift tail, inside the tap time", () => {
		const p = pane();
		p.palmDown();
		p.stroke();
		expect(p.rec.downs, "premise: the pen drew").toBe(1);
		p.palmUp(260);
		expect(p.taps(), "the palm is no tap").toBe(0);
	});

	it("cell 3, two panes: the palm in one pane, the stroke in the other", () => {
		const a = pane();
		const b = pane();
		b.palmDown();
		a.stroke();
		expect(a.rec.downs, "premise: the pen drew in the other pane").toBe(1);
		b.palmUp(260);
		expect(b.taps(), "the palm is no tap").toBe(0);
	});

	it("cell 2, two panes: the palm in one pane lifts while the pen hovers over the other", () => {
		const a = pane();
		const b = pane();
		b.palmDown();
		a.hover(5);
		b.palmUp(16);
		expect(b.taps(), "the palm is no tap").toBe(0);
	});
});

describe("a pen hover between landing and lift, in any pane, is no tap", () => {
	it("the pen hovers, leaves range, and the palm lifts 16 ms later", () => {
		const p = pane({ leaveEntry: true });
		p.palmDown();
		p.hover(5);
		p.leave();
		p.palmUp(16);
		expect(p.taps(), "the palm is no tap").toBe(0);
	});

	it("one short hover, the palm lifts after the hover tail, inside the tap time", () => {
		const p = pane();
		p.palmDown();
		p.hover(1);
		p.palmUp(320);
		expect({ downs: p.rec.downs, taps: p.taps() }, "the palm is no tap").toEqual({ downs: 0, taps: 0 });
	});

	it("two panes, the hover pane made first, one short hover over it, the palm lifts after the hover tail", () => {
		const a = pane();
		const b = pane();
		b.palmDown();
		a.hover(1);
		b.palmUp(320);
		expect(b.taps(), "the palm is no tap").toBe(0);
	});

	it("two panes, the palm pane made first, one short hover over the other pane, the palm lifts after the hover tail", () => {
		const b = pane();
		const a = pane();
		b.palmDown();
		a.hover(1);
		b.palmUp(320);
		expect(b.taps(), "the palm is no tap").toBe(0);
	});
});

describe("a finger with no pen near is still a tap", () => {
	it("control: the pen hovered and left range before the finger landed", () => {
		const p = pane({ leaveEntry: true });
		p.hover(5);
		p.leave();
		p.palmDown(16);
		p.palmUp(16);
		expect(p.taps(), "no pen signal between landing and lift: a tap").toBe(1);
	});

	it("cell 4: a lone finger tap", () => {
		const p = pane();
		p.palmDown();
		p.palmUp(80);
		expect(p.taps(), "the tap called onTapLift").toBe(1);
	});

	it("cell 4: a finger tap that lands and lifts after both tails ran out", () => {
		const p = pane();
		p.hover(3);
		p.stroke(16);
		p.palmDown(400);
		p.palmUp(80);
		expect(p.taps(), "the tap called onTapLift").toBe(1);
	});
});

describe("cell 5: a touch that lands while the gate is shut stays no tap", () => {
	it("lands during a stroke and lifts after it", () => {
		const p = pane();
		p.fire("pointerdown", "pen", PEN, 200, 200, 1, 30);
		p.palmDown();
		p.fire("pointermove", "pen", PEN, 220, 210, 1);
		p.fire("pointerup", "pen", PEN, 220, 210, 0);
		p.palmUp(50);
		expect(p.taps()).toBe(0);
	});

	it("lands inside the lift tail", () => {
		const p = pane();
		p.stroke();
		p.palmDown(100);
		p.palmUp(80);
		expect(p.taps()).toBe(0);
	});

	it("lands inside the hover tail", () => {
		const p = pane();
		p.hover(3);
		p.palmDown(100);
		p.palmUp(80);
		expect(p.taps()).toBe(0);
	});
});
