/**
 * The ink layer takes the hit test only while a claimed pen stroke is live: on after the pen's onPenDown, off at
 * every end. The layer is modelled by the onPenClaim callback; the overlay's own line is in InkLayerClaimOverlay.test.ts.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { InlinePenRouter } from "./InlinePenRouter";
import { setMouseInk } from "./MouseInk";
import { resetPenToolsForTest } from "./PenToolsMode";
import { fakeEl, installFakeWindow, penEvent, recorder, winHandlers, type PenOpts } from "../../test/routerHarness";

let clock = 1000;
let undoWindow: () => void = () => {};
const routers: InlinePenRouter[] = [];
beforeAll(() => {
	undoWindow = installFakeWindow();
});
afterAll(() => undoWindow());
beforeEach(() => {
	clock = 1000;
	vi.spyOn(performance, "now").mockImplementation(() => clock);
	resetPenToolsForTest();
});
afterEach(() => {
	for (const r of routers.splice(0)) {
		try {
			r.dispose();
		} catch {
			// a cell's throwing callback
		}
	}
	setMouseInk(false);
	vi.restoreAllMocks();
});

const PEN = 7;
const FINGER = 21;

interface RigOpts {
	/** false: the callbacks carry no onPenClaim, as before the layer line. */
	claim?: boolean;
	fingerInk?: boolean;
	onPenDown?: (r: InlinePenRouter) => void;
	onPenUp?: () => void;
	onPenClaim?: (live: boolean) => void;
}

function rig(o: RigOpts = {}) {
	const el = fakeEl() as ReturnType<typeof fakeEl> & Record<string, unknown>;
	Object.assign(el, {
		clientWidth: 800,
		clientHeight: 600,
		scrollWidth: 100_000,
		scrollHeight: 100_000,
		scrollTo(p: { left?: number; top?: number }) {
			if (p.left !== undefined) el.scrollLeft = p.left;
			if (p.top !== undefined) el.scrollTop = p.top;
		},
	});
	el.scrollLeft = 5000;
	el.scrollTop = 5000;
	const rec = recorder();
	let layer: "auto" | "none" = "none";
	const claims: boolean[] = [];
	const layerAtDown: string[] = [];
	const pinches: string[] = [];
	let router: InlinePenRouter | null = null;
	const cb: Record<string, unknown> = {
		...rec.cb,
		fingerInk: () => o.fingerInk ?? false,
		penOff: () => false,
		onPinch: (phase: string) => void pinches.push(phase),
		onPenDown: (s: never, e: never) => {
			layerAtDown.push(layer);
			rec.cb.onPenDown(s, e);
			o.onPenDown?.(router!);
		},
		onPenUp: (e?: PointerEvent) => {
			rec.cb.onPenUp(e);
			o.onPenUp?.();
		},
	};
	if (o.claim !== false) {
		cb.onPenClaim = (live: boolean) => {
			claims.push(live);
			layer = live ? "auto" : "none";
			o.onPenClaim?.(live);
		};
	}
	router = new InlinePenRouter(el as unknown as HTMLElement, el as unknown as HTMLElement, cb as never, () => 1);
	routers.push(router);
	router.setCanvasMomentumDisabled(true);
	const send = (type: string, pointerType: string, id: number, x: number, y: number, buttons: number, opts: PenOpts = {}, extra: Record<string, unknown> = {}) => {
		clock += 16;
		const ev = {
			...penEvent(type, clock, { pointerId: id, pointerType, x, y, pressure: buttons ? 0.5 : 0, buttons, ...opts }),
			target: el,
			...extra,
		} as unknown as PointerEvent;
		const h = el.handlers.get(type);
		if (!h) throw new Error(`router registered no handler for ${type}`);
		h(ev);
		return ev;
	};
	const live = new Set<number>();
	const native = (type: string, id: number) => {
		if (type === "touchstart") live.add(id);
		else if (type !== "touchmove") live.delete(id);
		winHandlers.get(type)?.({
			type,
			target: el,
			changedTouches: [{ identifier: id, touchType: "direct", radiusX: 4, radiusY: 4 }],
			touches: [...live].map((identifier) => ({ identifier, touchType: "direct" })),
			preventDefault() {},
			stopPropagation() {},
		} as unknown as Event);
	};
	const penDown = (x = 200, y = 200) => send("pointerdown", "pen", PEN, x, y, 1);
	const penMove = (x: number, y: number) => send("pointermove", "pen", PEN, x, y, 1);
	const penUp = (x = 220, y = 210) => send("pointerup", "pen", PEN, x, y, 0);
	const stroke = () => {
		penDown();
		expect(layer, "premise: the layer takes the hit test mid-stroke").toBe("auto");
		penMove(220, 210);
		penUp();
	};
	const swallowed = (id: number) => (router as unknown as { swallowedTouches: Set<number> }).swallowedTouches.has(id);
	return {
		el,
		router,
		rec,
		claims,
		layerAtDown,
		pinches,
		layer: () => layer,
		send,
		native,
		penDown,
		penMove,
		penUp,
		stroke,
		swallowed,
	};
}

const MID = "premise: the layer takes the hit test mid-stroke";

describe("the layer is on only between the pen's onPenDown and the stroke's end", () => {
	it("pen down: off while onPenDown runs, on after; moves keep it; the lift turns it off", () => {
		const h = rig();
		expect(h.layer()).toBe("none");
		h.penDown();
		expect(h.layerAtDown, "the layer was on while onPenDown ran").toEqual(["none"]);
		expect(h.layer(), MID).toBe("auto");
		h.penMove(210, 205);
		h.penMove(220, 210);
		expect(h.layer()).toBe("auto");
		h.penUp();
		expect(h.layer()).toBe("none");
		expect(h.claims.filter(Boolean), "one on edge per stroke").toEqual([true]);
	});

	it("pointercancel turns it off", () => {
		const h = rig();
		h.penDown();
		expect(h.layer(), MID).toBe("auto");
		h.send("pointercancel", "pen", PEN, 220, 210, 0);
		expect(h.layer()).toBe("none");
	});

	it("lost pointer capture turns it off", () => {
		const h = rig();
		h.penDown();
		expect(h.layer(), MID).toBe("auto");
		h.send("lostpointercapture", "pen", PEN, 220, 210, 0);
		expect(h.router.activePenId, "premise: the capture loss ended the stroke").toBeNull();
		expect(h.layer()).toBe("none");
	});

	it("a silent lift (a move with no pressure and no button) turns it off", () => {
		const h = rig();
		h.penDown();
		expect(h.layer(), MID).toBe("auto");
		h.send("pointermove", "pen", PEN, 220, 210, 0);
		expect(h.router.activePenId, "premise: the silent lift ended the stroke").toBeNull();
		expect(h.layer()).toBe("none");
	});

	it("the window end backstop turns it off", () => {
		const h = rig();
		h.penDown();
		expect(h.layer(), MID).toBe("auto");
		const end = (h.router as unknown as { winEndFn: ((e: Event) => void) | null }).winEndFn;
		expect(end, "premise: the backstop is armed mid-stroke").toBeTypeOf("function");
		clock += 16;
		end!(penEvent("pointerup", clock, { pointerId: PEN, pressure: 0, buttons: 0 }) as unknown as Event);
		expect(h.router.activePenId).toBeNull();
		expect(h.layer()).toBe("none");
	});

	it("a blur commit turns it off", () => {
		const h = rig();
		h.penDown();
		expect(h.layer(), MID).toBe("auto");
		expect(h.router.finishActiveStroke()).toBe(true);
		expect(h.layer()).toBe("none");
	});

	it("a note switch (abandon) turns it off", () => {
		const h = rig();
		h.penDown();
		expect(h.layer(), MID).toBe("auto");
		expect(h.router.abandonActiveStroke(), "premise: a live stroke was abandoned").toBe(true);
		expect(h.layer()).toBe("none");
	});

	it("a finger stroke never turns it on; a pen pre-empting it does, after its onPenDown, until its lift", () => {
		const h = rig({ fingerInk: true });
		h.send("pointerdown", "touch", FINGER, 300, 400, 1, { isPrimary: true });
		expect(h.rec.downs, "premise: the finger inked").toBe(1);
		expect(h.layer()).toBe("none");
		h.send("pointermove", "touch", FINGER, 300, 380, 1, { isPrimary: true });
		expect(h.layer()).toBe("none");
		h.penDown(500, 200);
		expect(h.rec.downs, "premise: the pen claimed").toBe(2);
		expect(h.layerAtDown).toEqual(["none", "none"]);
		expect(h.layer(), MID).toBe("auto");
		h.penUp(520, 210);
		expect(h.layer()).toBe("none");
		expect(h.claims.filter(Boolean)).toEqual([true]);
	});

	it("dispose mid-stroke turns it off", () => {
		const h = rig();
		h.penDown();
		expect(h.layer(), MID).toBe("auto");
		h.router.dispose();
		expect(h.layer()).toBe("none");
	});

	it("an onPenUp that throws still leaves it off", () => {
		const h = rig({
			onPenUp: () => {
				throw new Error("onPenUp threw");
			},
		});
		h.penDown();
		expect(h.layer(), MID).toBe("auto");
		try {
			h.penUp();
		} catch {
			// the callback's own throw
		}
		expect(h.layer()).toBe("none");
	});

	it("an onPenDown that throws never turns it on; the lift leaves it off", () => {
		const h = rig({
			onPenDown: () => {
				throw new Error("onPenDown threw");
			},
		});
		try {
			h.penDown();
		} catch {
			// the callback's own throw
		}
		expect(h.layer()).toBe("none");
		try {
			h.penUp();
		} catch {
			// nothing expected
		}
		expect(h.layer()).toBe("none");
		expect(h.claims.includes(true)).toBe(false);
		expect(h.claims.length, "premise: the claim was passed at all").toBeGreaterThan(0);
	});

	it("an onPenClaim that throws never aborts the stroke's start or its end", () => {
		const err = vi.spyOn(console, "error").mockImplementation(() => {});
		const h = rig({
			onPenClaim: () => {
				throw new Error("onPenClaim threw");
			},
		});
		expect(() => h.penDown()).not.toThrow();
		expect(h.layer(), MID).toBe("auto");
		expect(h.el.handlers.has("pointerrawupdate"), "premise: raw bound at the claim").toBe(true);
		expect(() => h.penUp()).not.toThrow();
		expect(h.router.activePenId).toBeNull();
		expect(h.rec.ups).toBe(1);
		expect(h.el.handlers.has("pointerrawupdate"), "raw listener left bound").toBe(false);
		expect(h.layer()).toBe("none");
		expect(err).toHaveBeenCalled();
	});

	it("a stroke abandoned inside its own onPenDown leaves it off", () => {
		const h = rig({ onPenDown: (r) => r.abandonActiveStroke() });
		h.penDown();
		expect(h.router.activePenId, "premise: the abandon ran").toBeNull();
		expect(h.claims.length, "premise: the claim was passed at all").toBeGreaterThan(0);
		expect(h.claims.includes(true)).toBe(false);
		expect(h.layer()).toBe("none");
	});

	it("an armed mouse inks but never turns it on", () => {
		setMouseInk(true);
		const h = rig();
		h.send("pointerdown", "mouse", 1, 200, 200, 1);
		expect(h.rec.downs, "premise: the mouse inked").toBe(1);
		expect(h.layer()).toBe("none");
		h.send("pointermove", "mouse", 1, 220, 210, 1);
		expect(h.layer()).toBe("none");
		h.send("pointerup", "mouse", 1, 220, 210, 0);
		expect(h.claims.length, "premise: the claim was passed at all").toBeGreaterThan(0);
		expect(h.claims.includes(true)).toBe(false);
		expect(h.layer()).toBe("none");
	});

	it("a finger stroke after a pen stroke never passes the claim on", () => {
		const h = rig({ fingerInk: true });
		h.stroke();
		expect(h.layer()).toBe("none");
		clock += 5000;
		const mark = h.claims.length;
		h.send("pointerdown", "touch", FINGER, 300, 400, 1, { isPrimary: true });
		expect(h.rec.downs, "premise: the finger inked").toBe(2);
		h.send("pointermove", "touch", FINGER, 300, 380, 1, { isPrimary: true });
		expect(h.layer()).toBe("none");
		h.send("pointerup", "touch", FINGER, 300, 380, 0, { isPrimary: true });
		expect(h.claims.slice(mark).includes(true), "the finger's claim read the pen's stale flag").toBe(false);
		expect(h.layerAtDown).toEqual(["none", "none"]);
		expect(h.layer()).toBe("none");
	});
});

describe("palm, pan, pinch and saved ink are as before", () => {
	it("a palm landing mid-stroke is swallowed and leaves the layer on; the lift turns it off; the palm's lift changes nothing", () => {
		const h = rig();
		h.penDown();
		expect(h.layer(), MID).toBe("auto");
		const pd = vi.fn();
		h.send("pointerdown", "touch", 31, 500, 450, 1, { isPrimary: true }, { preventDefault: pd, width: 40, height: 40 });
		expect(h.swallowed(31), "the palm was not swallowed").toBe(true);
		expect(pd).toHaveBeenCalled();
		expect(h.layer()).toBe("auto");
		h.penMove(230, 215);
		h.penUp(230, 215);
		expect(h.layer()).toBe("none");
		const n = h.claims.length;
		h.send("pointerup", "touch", 31, 500, 450, 0, { isPrimary: true }, { width: 40, height: 40 });
		expect(h.claims.length).toBe(n);
		expect(h.layer()).toBe("none");
		expect(h.claims.filter(Boolean)).toEqual([true]);
	});

	it("a finger pan after a pen stroke scrolls with the layer off throughout", () => {
		const h = rig();
		h.stroke();
		clock += 5000;
		const top0 = h.el.scrollTop;
		const seen: string[] = [];
		h.send("pointerdown", "touch", FINGER, 300, 400, 1, { isPrimary: true });
		seen.push(h.layer());
		for (let i = 1; i <= 6; i++) {
			h.send("pointermove", "touch", FINGER, 300, 400 - i * 20, 1, { isPrimary: true });
			seen.push(h.layer());
		}
		h.send("pointerup", "touch", FINGER, 300, 280, 0, { isPrimary: true });
		seen.push(h.layer());
		expect(h.el.scrollTop, "the finger did not pan").not.toBe(top0);
		expect(seen.every((s) => s === "none")).toBe(true);
		expect(h.rec.downs).toBe(1);
	});

	it("a pinch after a pen stroke starts and ends with the layer off throughout", () => {
		const h = rig();
		h.stroke();
		clock += 5000;
		const seen: string[] = [];
		h.send("pointerdown", "touch", 1, 100, 100, 1, { isPrimary: true });
		h.native("touchstart", 501);
		h.send("pointerdown", "touch", 2, 200, 100, 1, { isPrimary: false });
		h.native("touchstart", 502);
		seen.push(h.layer());
		h.send("pointermove", "touch", 2, 230, 100, 1, { isPrimary: false });
		seen.push(h.layer());
		h.send("pointermove", "touch", 2, 260, 100, 1, { isPrimary: false });
		seen.push(h.layer());
		h.send("pointerup", "touch", 2, 260, 100, 0, { isPrimary: false });
		h.native("touchend", 502);
		h.send("pointerup", "touch", 1, 100, 100, 0, { isPrimary: true });
		h.native("touchend", 501);
		seen.push(h.layer());
		expect(h.pinches[0]).toBe("start");
		expect(h.pinches.at(-1)).toBe("end");
		expect(seen.every((s) => s === "none")).toBe(true);
	});

	it("the same stroke feeds the same samples with the layer line and without it", () => {
		const script = (h: ReturnType<typeof rig>) => {
			h.penDown(200, 200);
			h.send("pointermove", "pen", PEN, 210, 205, 1, { coalesced: [clock + 8, clock + 16] });
			h.send("pointerrawupdate", "pen", PEN, 215, 207, 1, { coalesced: [clock + 12, clock + 16] });
			h.send("pointerrawupdate", "pen", PEN, 220, 210, 1, { coalesced: [clock + 16] });
			h.penUp(220, 210);
		};
		clock = 1000;
		const withLine = rig();
		script(withLine);
		expect(withLine.claims.filter(Boolean), "premise: the layer line ran").toEqual([true]);
		withLine.router.dispose();
		resetPenToolsForTest();
		clock = 1000;
		const without = rig({ claim: false });
		script(without);
		expect(without.rec.rawCalls).toEqual(withLine.rec.rawCalls);
		expect(without.rec.rawCalls.flat().length).toBeGreaterThan(0);
		expect([without.rec.downs, without.rec.ups]).toEqual([withLine.rec.downs, withLine.rec.ups]);
	});
});
