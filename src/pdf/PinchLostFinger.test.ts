/** A pdf pinch keeps following fingers whose elements left the page, and their lift lands the size it showed. */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PdfViewerStub, type StubTimers } from "../testUtils/PdfViewerStub";
import { PinchBridge } from "./PinchBridge";

// Node has neither WheelEvent nor HTMLElement; the bridge builds wheels and the stub's elements need a prototype.
const g = globalThis as unknown as Record<string, unknown>;
g["WheelEvent"] ??= class {
	constructor(type: string, init: Record<string, unknown>) {
		Object.assign(this, { type }, init);
	}
};
g["HTMLElement"] ??= class {};
const timers: StubTimers = {
	setTimeout: (fn, ms) => setTimeout(fn, ms) as unknown as number,
	clearTimeout: (id) => clearTimeout(id),
};

type Listener = (e: unknown) => void;

interface Finger {
	identifier: number;
	clientX: number;
	clientY: number;
	target?: unknown;
}

interface Sent {
	type: string;
	touches: Finger[];
	changedTouches: Finger[];
	stopped: boolean;
	preventDefault(): void;
	stopImmediatePropagation(): void;
}

/** Where touch events arrive: the pane, or an element a finger landed on. It keeps listeners as a browser does. */
class Spot {
	/** false once the viewer has taken this element off the page. */
	onPage = true;
	added = 0;
	removed = 0;
	private listeners = new Map<string, Listener[]>();

	addEventListener = (type: string, fn: Listener): void => {
		const list = this.listeners.get(type) ?? [];
		if (list.includes(fn)) return;
		this.listeners.set(type, [...list, fn]);
		this.added++;
	};

	removeEventListener = (type: string, fn: Listener): void => {
		const list = this.listeners.get(type) ?? [];
		if (!list.includes(fn)) return;
		this.listeners.set(
			type,
			list.filter((x) => x !== fn)
		);
		this.removed++;
	};

	/** Listeners on it now, every type. */
	count(): number {
		let n = 0;
		for (const list of this.listeners.values()) n += list.length;
		return n;
	}

	hear(e: Sent): void {
		for (const fn of this.listeners.get(e.type) ?? []) {
			if (e.stopped) return;
			if (this.listeners.get(e.type)?.includes(fn)) fn(e);
		}
	}
}

const CX = 400;
const CY = 300;

/** Finger 1 sits left of the centre and finger 2 right of it, each `apart` times its starting 50 px away. */
const finger = (id: 1 | 2, apart: number, target?: unknown): Finger => ({
	identifier: id,
	clientX: CX + (id === 1 ? -50 : 50) * apart,
	clientY: CY,
	target,
});

interface Rig {
	v: PdfViewerStub;
	pane: Spot;
	bridge: PinchBridge;
	/** One touch event, sent where a browser sends it: to the pane first while `to` is on the page, then to `to`. */
	send(to: Spot | HTMLElement, type: string, touches: Finger[], changed: Finger[]): void;
	/** The size the preview shows, as a multiple of the size the pinch began at. */
	shown(): number;
	/** Both fingers down 100 px apart, the first on `a` and the second on `b`. */
	down(a: Spot | HTMLElement, b: Spot | HTMLElement): void;
}

function buildRig(swallowed: (id: number) => boolean = () => false): Rig {
	const v = new PdfViewerStub(timers);
	const pane = new Spot();
	Object.assign(v.el, { addEventListener: pane.addEventListener, removeEventListener: pane.removeEventListener });
	const bridge = new PinchBridge(() => true, v.read, swallowed);
	bridge.attach(v.el);
	const send: Rig["send"] = (to, type, touches, changed) => {
		const e: Sent = {
			type,
			touches,
			changedTouches: changed,
			stopped: false,
			preventDefault: () => {},
			stopImmediatePropagation: () => {
				e.stopped = true;
			},
		};
		if (to === v.el) {
			pane.hear(e);
			return;
		}
		const spot = to as Spot;
		if (spot.onPage) pane.hear(e);
		spot.hear(e);
	};
	const shown = (): number => {
		const m = /scale\(([\d.]+)\)/.exec(v.styles["transform"] ?? "");
		return m ? Number(m[1]) : 1;
	};
	const down: Rig["down"] = (a, b) => {
		send(a, "touchstart", [finger(1, 1, a)], [finger(1, 1, a)]);
		send(b, "touchstart", [finger(1, 1, a), finger(2, 1, b)], [finger(2, 1, b)]);
	};
	return { v, pane, bridge, send, shown, down };
}

/** How far the landed size is from `times` the 300% every rig starts at. */
const off = (r: Rig, times: number): number => Math.abs(r.v.scale / (3 * times) - 1);

describe("a pdf pinch whose fingers' elements left the page", () => {
	const rigs: Rig[] = [];
	const fresh = (swallowed?: (id: number) => boolean): Rig => {
		const r = buildRig(swallowed);
		rigs.push(r);
		return r;
	};
	beforeEach(() => {
		vi.useFakeTimers();
	});
	afterEach(() => {
		for (const r of rigs.splice(0)) r.bridge.dispose();
		vi.useRealTimers();
	});

	it("one finger's element leaves the page mid-pinch: that finger still moves the preview", () => {
		const r = fresh();
		const [a, b] = [new Spot(), new Spot()];
		r.down(a, b);
		r.send(b, "touchmove", [finger(1, 1, a), finger(2, 2, b)], [finger(2, 2, b)]);
		expect(r.shown(), "precondition: the pinch follows while both elements are on the page").toBe(1.5);
		a.onPage = false;
		r.send(a, "touchmove", [finger(1, 3, a), finger(2, 2, b)], [finger(1, 3, a)]);
		expect(r.shown()).toBe(2.5);
	});

	it("one finger's element leaves the page mid-pinch: that finger's lift lands the size shown, as a lift", () => {
		const r = fresh();
		const [a, b] = [new Spot(), new Spot()];
		r.down(a, b);
		r.send(b, "touchmove", [finger(1, 1, a), finger(2, 2, b)], [finger(2, 2, b)]);
		a.onPage = false;
		r.send(a, "touchend", [finger(2, 2, b)], [finger(1, 1, a)]);
		r.send(b, "touchend", [], [finger(2, 2, b)]);
		vi.advanceTimersByTime(500);
		expect(off(r, 1.5)).toBeLessThanOrEqual(0.01);
		expect(r.bridge.describeEnds()).toBe("lift 1");
		expect(r.v.styles["transform"]).toBe("");
	});

	it("both fingers' elements leave the page: the fingers still move the preview, and the first lift lands the size shown", () => {
		const r = fresh();
		const [a, b] = [new Spot(), new Spot()];
		r.down(a, b);
		a.onPage = false;
		b.onPage = false;
		r.send(a, "touchmove", [finger(1, 2, a), finger(2, 1, b)], [finger(1, 2, a)]);
		expect(r.shown()).toBe(1.5);
		r.send(b, "touchmove", [finger(1, 2, a), finger(2, 2, b)], [finger(2, 2, b)]);
		expect(r.shown()).toBe(2);
		r.send(b, "touchend", [finger(1, 2, a)], [finger(2, 2, b)]);
		const sent = r.v.wheels.length;
		r.send(a, "touchend", [], [finger(1, 2, a)]);
		vi.advanceTimersByTime(500);
		expect(off(r, 2)).toBeLessThanOrEqual(0.01);
		expect(r.v.wheels).toHaveLength(sent);
		expect(r.bridge.describeEnds()).toBe("lift 1");
	});

	it("both fingers on one element that leaves the page: the lift lands the size shown", () => {
		const r = fresh();
		const a = new Spot();
		r.down(a, a);
		a.onPage = false;
		r.send(a, "touchmove", [finger(1, 2, a), finger(2, 2, a)], [finger(1, 2, a), finger(2, 2, a)]);
		expect(r.shown()).toBe(2);
		r.send(a, "touchend", [finger(2, 2, a)], [finger(1, 2, a)]);
		vi.advanceTimersByTime(500);
		expect(off(r, 2)).toBeLessThanOrEqual(0.01);
		expect(r.bridge.describeEnds()).toBe("lift 1");
	});

	it("a second pinch right after a landing, its elements gone from the page: it follows the fingers and its lift lands the size shown", () => {
		const r = fresh();
		const [a, b, c, d] = [new Spot(), new Spot(), new Spot(), new Spot()];
		r.down(a, b);
		r.send(b, "touchmove", [finger(1, 1, a), finger(2, 2, b)], [finger(2, 2, b)]);
		r.send(a, "touchend", [finger(2, 2, b)], [finger(1, 1, a)]);
		r.send(b, "touchend", [], [finger(2, 2, b)]);
		vi.advanceTimersByTime(250);
		expect(off(r, 1.5), "precondition: the first pinch landed").toBeLessThanOrEqual(0.01);
		const first = r.v.scale;
		r.down(c, d);
		c.onPage = false;
		d.onPage = false;
		r.send(c, "touchmove", [finger(1, 1.4, c), finger(2, 1, d)], [finger(1, 1.4, c)]);
		expect(r.shown()).toBe(1.2);
		r.send(d, "touchend", [finger(1, 1.4, c)], [finger(2, 1, d)]);
		r.send(c, "touchend", [], [finger(1, 1.4, c)]);
		vi.advanceTimersByTime(500);
		expect(Math.abs(r.v.scale / (first * 1.2) - 1)).toBeLessThanOrEqual(0.01);
		expect(r.bridge.describeEnds()).toBe("lift 2");
	});
});

describe("control: a pdf pinch that ends with a finger gone and no lift seen lands nothing, as before", () => {
	const rigs: Rig[] = [];
	const fresh = (): Rig => {
		const r = buildRig();
		rigs.push(r);
		return r;
	};
	/** A pinch held at x1.5 on two elements still on the page. */
	const held = (r: Rig): [Spot, Spot] => {
		const [a, b] = [new Spot(), new Spot()];
		r.down(a, b);
		r.send(b, "touchmove", [finger(1, 1, a), finger(2, 2, b)], [finger(2, 2, b)]);
		expect(r.shown(), "precondition: held at x1.5").toBe(1.5);
		return [a, b];
	};
	beforeEach(() => {
		vi.useFakeTimers();
	});
	afterEach(() => {
		for (const r of rigs.splice(0)) r.bridge.dispose();
		vi.useRealTimers();
	});

	it("one finger's lift never reaches the pinch, as when the palm shield eats it: the other finger's lift lands nothing", () => {
		const r = fresh();
		const [, b] = held(r);
		r.send(b, "touchend", [], [finger(2, 2, b)]);
		vi.advanceTimersByTime(500);
		expect(r.bridge.describeEnds()).toBe("a finger gone, no lift seen 1");
		expect(r.v.wheels).toHaveLength(0);
		expect(r.v.scale).toBe(3);
		expect(r.v.styles["transform"]).toBe("");
	});

	it("the other finger moves on alone: nothing lands", () => {
		const r = fresh();
		const [, b] = held(r);
		r.send(b, "touchmove", [finger(2, 2.2, b)], [finger(2, 2.2, b)]);
		vi.advanceTimersByTime(500);
		expect(r.bridge.describeEnds()).toBe("a finger gone, no lift seen 1");
		expect(r.v.wheels).toHaveLength(0);
		expect(r.v.scale).toBe(3);
		expect(r.v.styles["transform"]).toBe("");
	});

	it("a new finger comes down beside the one left: nothing lands, and the two now down pinch from the size the page had", () => {
		const r = fresh();
		const [, b] = held(r);
		const c = new Spot();
		const left = finger(2, 2, b);
		const fresh3: Finger = { identifier: 3, clientX: CX - 100, clientY: CY, target: c };
		r.send(c, "touchstart", [left, fresh3], [fresh3]);
		vi.advanceTimersByTime(250);
		expect(r.bridge.describeEnds()).toBe("a finger gone, no lift seen 1");
		expect(r.v.wheels).toHaveLength(0);
		expect(r.v.scale).toBe(3);
		expect(r.bridge.bridged).toBe(2);
		const wide: Finger = { ...fresh3, clientX: CX - 140 };
		r.send(c, "touchmove", [left, wide], [wide]);
		expect(r.shown()).toBe(1.2);
		r.send(c, "touchend", [left], [wide]);
		vi.advanceTimersByTime(500);
		expect(off(r, 1.2)).toBeLessThanOrEqual(0.01);
		expect(r.bridge.describeEnds()).toBe("lift 1, a finger gone, no lift seen 1");
		expect([b.count(), c.count()]).toEqual([0, 0]);
	});

	it("both fingers gone and a new finger comes down alone: nothing lands, and one finger starts no pinch", () => {
		const r = fresh();
		const [a, b] = held(r);
		const c = new Spot();
		const fresh3: Finger = { identifier: 3, clientX: CX, clientY: CY, target: c };
		r.send(c, "touchstart", [fresh3], [fresh3]);
		vi.advanceTimersByTime(500);
		expect(r.bridge.describeEnds()).toBe("a finger gone, no lift seen 1");
		expect(r.v.wheels).toHaveLength(0);
		expect(r.v.scale).toBe(3);
		expect(r.bridge.bridged).toBe(1);
		expect(r.v.styles["transform"]).toBe("");
		expect([a.count(), b.count(), c.count()]).toEqual([0, 0, 0]);
	});
});

describe("control: every other end of a pdf pinch stays as it was", () => {
	const rigs: Rig[] = [];
	const fresh = (swallowed?: (id: number) => boolean): Rig => {
		const r = buildRig(swallowed);
		rigs.push(r);
		return r;
	};
	/** A pinch held at x1.5 on two elements still on the page. */
	const held = (r: Rig): [Spot, Spot] => {
		const [a, b] = [new Spot(), new Spot()];
		r.down(a, b);
		r.send(b, "touchmove", [finger(1, 1, a), finger(2, 2, b)], [finger(2, 2, b)]);
		expect(r.shown(), "precondition: held at x1.5").toBe(1.5);
		return [a, b];
	};
	/** Nothing landed: no wheel went out, the size is the 300% it began at, and the preview is off. */
	const nothingLanded = (r: Rig): void => {
		vi.advanceTimersByTime(500);
		expect(r.v.wheels).toHaveLength(0);
		expect(r.v.scale).toBe(3);
		expect(r.v.styles["transform"]).toBe("");
	};
	beforeEach(() => {
		vi.useFakeTimers();
	});
	afterEach(() => {
		for (const r of rigs.splice(0)) r.bridge.dispose();
		vi.useRealTimers();
	});

	it("a third contact lands nothing", () => {
		const r = fresh();
		const [a, b] = held(r);
		const c = new Spot();
		const third: Finger = { identifier: 3, clientX: CX, clientY: CY + 120, target: c };
		r.send(c, "touchstart", [finger(1, 1, a), finger(2, 2, b), third], [third]);
		expect(r.bridge.describeEnds()).toBe("another contact down 1");
		nothingLanded(r);
	});

	it("a swallowed finger lands nothing, on its move or at the other finger's lift", () => {
		const eaten = new Set<number>();
		const r = fresh((id) => eaten.has(id));
		const [a, b] = held(r);
		eaten.add(1);
		r.send(a, "touchmove", [finger(1, 1.2, a), finger(2, 2, b)], [finger(1, 1.2, a)]);
		expect(r.bridge.describeEnds()).toBe("a finger swallowed 1");
		r.send(b, "touchend", [finger(1, 1.2, a)], [finger(2, 2, b)]);
		nothingLanded(r);
	});

	it("a cancel that carries a held finger lands the size shown, as a lift does", () => {
		const r = fresh();
		const [a, b] = held(r);
		r.send(a, "touchcancel", [finger(2, 2, b)], [finger(1, 1, a)]);
		vi.advanceTimersByTime(500);
		expect(r.bridge.describeEnds()).toBe("touch cancelled 1");
		expect(off(r, 1.5)).toBeLessThanOrEqual(0.01);
	});

	it("a cancel with a held finger missing from it lands nothing", () => {
		const r = fresh();
		const [, b] = held(r);
		r.send(b, "touchcancel", [], [finger(2, 2, b)]);
		expect(r.bridge.describeEnds()).toBe("touch cancelled 1");
		nothingLanded(r);
	});

	it("the pen landing lands nothing, and the fingers' lifts after it land nothing", () => {
		const r = fresh();
		const [a, b] = held(r);
		r.bridge.cancel();
		expect(r.bridge.describeEnds()).toBe("pen landed 1");
		r.send(a, "touchend", [finger(2, 2, b)], [finger(1, 1, a)]);
		r.send(b, "touchend", [], [finger(2, 2, b)]);
		nothingLanded(r);
	});

	it("elements still on the page: each move and the lift are acted on once, with the wheels of a pinch whose touches name no element", () => {
		const plain = new PdfViewerStub(timers);
		const other = new PinchBridge(() => true, plain.read);
		other.attach(plain.el);
		plain.pinch(1.5);
		other.dispose();
		const r = fresh();
		const [a, b] = held(r);
		r.send(a, "touchend", [finger(2, 2, b)], [finger(1, 1, a)]);
		r.send(b, "touchend", [], [finger(2, 2, b)]);
		vi.advanceTimersByTime(500);
		expect(r.v.wheels.map((w) => w.deltaY)).toEqual(plain.wheels.map((w) => w.deltaY));
		expect(r.v.scale).toBe(plain.scale);
		expect(r.bridge.describeEnds()).toBe("lift 1");
		expect(r.bridge.bridged).toBe(1);
	});

	it("a swallowed palm on the same element as a finger lifts mid-pinch: the pinch goes on, and lands once at the fingers' lift", () => {
		const r = fresh((id) => id === 9);
		const [a, b] = [new Spot(), new Spot()];
		const palm: Finger = { identifier: 9, clientX: CX, clientY: CY + 150, target: a };
		r.send(a, "touchstart", [palm], [palm]);
		r.send(a, "touchstart", [palm, finger(1, 1, a)], [finger(1, 1, a)]);
		r.send(b, "touchstart", [palm, finger(1, 1, a), finger(2, 1, b)], [finger(2, 1, b)]);
		r.send(b, "touchmove", [palm, finger(1, 1, a), finger(2, 2, b)], [finger(2, 2, b)]);
		expect(r.shown(), "precondition: held at x1.5").toBe(1.5);
		r.send(a, "touchend", [finger(1, 1, a), finger(2, 2, b)], [palm]);
		expect(r.shown(), "the pinch goes on").toBe(1.5);
		expect(r.v.wheels).toHaveLength(0);
		r.send(b, "touchmove", [finger(1, 1, a), finger(2, 3, b)], [finger(2, 3, b)]);
		expect(r.shown()).toBe(2);
		r.send(a, "touchend", [finger(2, 3, b)], [finger(1, 1, a)]);
		const sent = r.v.wheels.length;
		r.send(b, "touchend", [], [finger(2, 3, b)]);
		vi.advanceTimersByTime(500);
		expect(off(r, 2)).toBeLessThanOrEqual(0.01);
		expect(r.v.wheels).toHaveLength(sent);
		expect(r.bridge.describeEnds()).toBe("lift 1");
		expect(r.bridge.bridged).toBe(1);
	});

	it("both fingers land on the pane itself: the pinch lands, the pane keeps its own four listeners, and the next pinch on the pane lands too", () => {
		const r = fresh();
		const pane = r.v.el;
		expect(r.pane.count(), "precondition: start, move, end and cancel on the pane").toBe(4);
		for (const [apart, want] of [
			[2, 1.5],
			[1.4, 1.5 * 1.2],
		] as const) {
			r.down(pane, pane);
			r.send(pane, "touchmove", [finger(1, 1, pane), finger(2, apart, pane)], [finger(2, apart, pane)]);
			r.send(pane, "touchend", [finger(2, apart, pane)], [finger(1, 1, pane)]);
			r.send(pane, "touchend", [], [finger(2, apart, pane)]);
			vi.advanceTimersByTime(500);
			expect(off(r, want)).toBeLessThanOrEqual(0.02);
			expect([r.pane.count(), r.pane.removed]).toEqual([4, 0]);
		}
		expect(r.bridge.describeEnds()).toBe("lift 2");
		expect(r.bridge.bridged).toBe(2);
	});

	it.each(["lift", "cancel", "third contact", "finger gone", "pen", "pane closed"])("after a pinch ends by %s, nothing of it is left listening on the fingers' elements", (end) => {
		const r = fresh();
		const [a, b] = held(r);
		const c = new Spot();
		const third: Finger = { identifier: 3, clientX: CX, clientY: CY + 120, target: c };
		if (end === "lift") r.send(a, "touchend", [finger(2, 2, b)], [finger(1, 1, a)]);
		else if (end === "cancel") r.send(b, "touchcancel", [], [finger(2, 2, b)]);
		else if (end === "third contact") r.send(c, "touchstart", [finger(1, 1, a), finger(2, 2, b), third], [third]);
		else if (end === "finger gone") r.send(b, "touchend", [], [finger(2, 2, b)]);
		else if (end === "pen") r.bridge.cancel();
		else r.bridge.dispose();
		vi.advanceTimersByTime(500);
		expect([a.count(), b.count(), c.count()]).toEqual([0, 0, 0]);
		expect([a.added - a.removed, b.added - b.removed]).toEqual([0, 0]);
	});
});
