/**
 * A palm whose lift never arrived holds nothing once the browser says a new touch is the only one on the glass: the next
 * finger within reach of where the palm was taps, pans and draws as it would with no palm. A palm that is still down keeps
 * the hand rule. With pen input off a finger near a resting palm is an ordinary touch, and so is one already down when a palm
 * lands or grows beside it, and a live pinch goes on. Sizes are radii; a pointer's width and height are twice that.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { InlinePenRouter } from "./InlinePenRouter";
import { resetPenToolsForTest } from "./PenToolsMode";
import { clearInlinePenTrace } from "./InlinePenRouterTrace";
import { setDiagnosticsEnabled } from "../diag/DiagSwitch";
import { fakeEl, installFakeWindow, penEvent, recorder, winHandlers } from "../../test/routerHarness";

let undoWindow: () => void;
const routers: InlinePenRouter[] = [];
let clock = 1000;
beforeAll(() => {
	undoWindow = installFakeWindow();
});
afterAll(() => undoWindow());
beforeEach(() => {
	clock = 1000;
	vi.spyOn(performance, "now").mockImplementation(() => clock);
	resetPenToolsForTest();
	setDiagnosticsEnabled(true);
	clearInlinePenTrace();
});
afterEach(() => {
	for (const r of routers.splice(0)) r.dispose();
	setDiagnosticsEnabled(false);
	clearInlinePenTrace();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

type Size = { rx: number; ry: number };
type Spot = { x: number; y: number };
const FINGER: Size = { rx: 31.5, ry: 32 };
const PALM: Size = { rx: 21.5, ry: 42 };
const START_TOP = 1000;
const PALM_AT: Spot = { x: 400, y: 300 };
/** 200 px from the palm: inside the 350 px hand reach. */
const NEAR: Spot = { x: 600, y: 300 };

function rig(more: object = {}) {
	const el = fakeEl();
	Object.assign(el, { scrollWidth: 800, clientWidth: 800, scrollHeight: 6000, clientHeight: 600, scrollTop: START_TOP });
	const taps: number[] = [];
	let handEdges = 0;
	const rec = recorder();
	const router = new InlinePenRouter(
		el as unknown as HTMLElement,
		el as unknown as HTMLElement,
		{
			...rec.cb,
			fingerInk: () => false,
			penOff: () => false,
			onTapLift: () => void taps.push(1),
			onHandOnGlass: () => void handEdges++,
			...more,
		} as never,
		() => 1
	);
	routers.push(router);
	const sizes = new Map<number, Size>();
	const at = new Map<number, Spot>();
	const live = new Set<number>();
	const touch = (id: number) => ({
		identifier: 500 + id,
		touchType: "direct",
		clientX: at.get(id)!.x,
		clientY: at.get(id)!.y,
		radiusX: sizes.get(id)!.rx,
		radiusY: sizes.get(id)!.ry,
	});
	function native(type: string, ids: number[]): void {
		if (type === "touchstart") for (const id of ids) live.add(id);
		const changed = ids.map(touch);
		if (type === "touchend" || type === "touchcancel") for (const id of ids) live.delete(id);
		winHandlers.get(type)?.({
			type,
			target: el,
			cancelable: true,
			changedTouches: changed,
			touches: [...live].map(touch),
			preventDefault() {},
			stopPropagation() {},
		} as unknown as Event);
	}
	/** Pointer ids down, and which one is primary: the first contact made while no other touch is down. */
	const pointersDown = new Set<number>();
	let primaryId: number | null = null;
	/** Pointer events the router kept from the browser, as "type id". */
	const prevented = new Set<string>();
	function pointer(type: string, id: number): void {
		clock += 8;
		if (type === "pointerdown") {
			if (pointersDown.size === 0) primaryId = id;
			pointersDown.add(id);
		}
		const p = at.get(id)!;
		const s = sizes.get(id)!;
		const ev = penEvent(type, clock, { pointerId: id, pointerType: "touch", x: p.x, y: p.y, isPrimary: id === primaryId, pressure: 0, buttons: type === "pointerup" ? 0 : 1 });
		el.handlers.get(type)!({ ...ev, width: s.rx * 2, height: s.ry * 2, preventDefault: () => void prevented.add(`${type} ${id}`) } as unknown as Event);
		if (type === "pointerup" || type === "pointercancel") {
			pointersDown.delete(id);
			if (primaryId === id) primaryId = null;
		}
	}
	const land = (id: number, p: Spot, s: Size) => {
		sizes.set(id, s);
		at.set(id, { ...p });
		pointer("pointerdown", id);
		native("touchstart", [id]);
	};
	const move = (id: number, x: number, y: number) => {
		at.set(id, { x, y });
		pointer("pointermove", id);
		native("touchmove", [id]);
	};
	const up = (id: number) => {
		pointer("pointerup", id);
		native("touchend", [id]);
	};
	/** The contact stays where it is and its size changes. */
	const grow = (id: number, s: Size) => {
		sizes.set(id, s);
		pointer("pointermove", id);
		native("touchmove", [id]);
	};
	/** The contact leaves the glass and no event of its lift reaches the page: no pointerup, no touchend. */
	const lose = (id: number) => {
		pointersDown.delete(id);
		if (primaryId === id) primaryId = null;
		live.delete(id);
	};
	const eaten = (type: string, id: number) => prevented.has(`${type} ${id}`);
	return { taps, rec, land, move, up, grow, lose, eaten, top: () => el.scrollTop, handEdges: () => handEdges };
}

describe("a palm whose lift was lost, then a lone finger within reach", () => {
	it("CONTROL: the palm lifts as normal; a finger 200 px away taps: the tap reaches the surface", () => {
		const h = rig();
		h.land(1, PALM_AT, PALM);
		h.up(1);
		h.land(2, NEAR, FINGER);
		h.up(2);
		expect(h.taps, "the tap reached the surface").toHaveLength(1);
	});

	it("a finger 200 px away taps: the tap reaches the surface", () => {
		const h = rig();
		h.land(1, PALM_AT, PALM);
		h.lose(1);
		h.land(2, NEAR, FINGER);
		h.up(2);
		expect(h.taps, "the tap reached the surface").toHaveLength(1);
	});

	it("a finger 200 px away drags 100 px: the page moves", () => {
		const h = rig();
		h.land(1, PALM_AT, PALM);
		h.lose(1);
		h.land(2, NEAR, FINGER);
		for (let i = 1; i <= 5; i++) h.move(2, NEAR.x, NEAR.y + i * 20);
		expect(h.top(), "the drag moved the page").not.toBe(START_TOP);
		h.up(2);
	});

	it("finger ink on: a finger 200 px away draws", () => {
		const h = rig({ fingerInk: () => true });
		h.land(1, PALM_AT, PALM);
		h.lose(1);
		h.land(2, NEAR, FINGER);
		for (let i = 1; i <= 5; i++) h.move(2, NEAR.x, NEAR.y + i * 20);
		h.up(2);
		expect(h.rec.downs, "the finger began a stroke").toBe(1);
		expect(h.rec.ups, "and ended it").toBe(1);
	});

	it("the finger's landing is heard as a hand landing on the glass", () => {
		const h = rig();
		h.land(1, PALM_AT, PALM);
		h.lose(1);
		const before = h.handEdges();
		h.land(2, NEAR, FINGER);
		expect(h.handEdges(), "the landing reached the surface").toBe(before + 1);
		h.up(2);
	});
});

describe("a palm that is still down keeps the hand rule", () => {
	it("one palm's lift is lost, a second palm lands and rests; a finger 200 px from it taps: no tap", () => {
		const h = rig();
		h.land(1, PALM_AT, PALM);
		h.lose(1);
		h.land(3, { x: 400, y: 320 }, PALM);
		h.land(2, NEAR, FINGER);
		h.up(2);
		expect(h.taps, "the tap did not reach the surface").toEqual([]);
		h.up(3);
	});

	it("a palm rests; a finger 200 px away drags 100 px: the page stays", () => {
		const h = rig();
		h.land(1, PALM_AT, PALM);
		h.land(2, NEAR, FINGER);
		for (let i = 1; i <= 5; i++) h.move(2, NEAR.x, NEAR.y + i * 20);
		expect(h.top(), "the page did not move").toBe(START_TOP);
		h.up(2);
		h.up(1);
	});
});

describe("Keyboard mode (pen input off): a palm down, a finger within reach", () => {
	it("a finger taps 200 px from a 42 px palm: its pointerdown is left to the browser, so the caret moves to the tap", () => {
		const h = rig({ penOff: () => true });
		h.land(1, PALM_AT, PALM);
		h.land(2, NEAR, FINGER);
		expect(h.eaten("pointerdown", 2), "the tap's pointerdown was not prevented").toBe(false);
		h.up(2);
		h.up(1);
	});

	it("the palm itself is still kept from the browser", () => {
		const h = rig({ penOff: () => true });
		h.land(1, PALM_AT, PALM);
		expect(h.eaten("pointerdown", 1), "the palm's pointerdown was prevented").toBe(true);
		h.up(1);
	});

	it("CONTROL: pen input on, the same finger is the hand", () => {
		const h = rig();
		h.land(1, PALM_AT, PALM);
		h.land(2, NEAR, FINGER);
		expect(h.eaten("pointerdown", 2), "the finger's pointerdown was prevented").toBe(true);
		h.up(2);
		h.up(1);
	});
});

describe("Keyboard mode (pen input off): a finger already down when a palm lands within reach", () => {
	/** A finger lands 200 px from where the palm will land and drags 60 px; the palm lands; the finger drags 60 px more. */
	function panThenPalm(h: ReturnType<typeof rig>): { beforePalm: number; afterPalm: number } {
		h.land(2, NEAR, FINGER);
		for (let i = 1; i <= 3; i++) h.move(2, NEAR.x, NEAR.y + i * 20);
		expect(h.top(), "the drag moved the page before the palm").not.toBe(START_TOP);
		h.land(1, PALM_AT, PALM);
		const beforePalm = h.top();
		for (let i = 4; i <= 6; i++) h.move(2, NEAR.x, NEAR.y + i * 20);
		return { beforePalm, afterPalm: h.top() };
	}

	it("the finger keeps panning: the page keeps moving after the palm lands", () => {
		const h = rig({ penOff: () => true });
		const { beforePalm, afterPalm } = panThenPalm(h);
		expect(afterPalm, "the page moved after the palm landed").not.toBe(beforePalm);
		h.up(2);
		h.up(1);
	});

	it("CONTROL: pen input on, the finger is the hand from the palm on: the page stops", () => {
		const h = rig();
		const { beforePalm, afterPalm } = panThenPalm(h);
		expect(afterPalm, "the page did not move after the palm landed").toBe(beforePalm);
		h.up(2);
		h.up(1);
	});

	it("the finger is not the hand: its lift is left to the browser", () => {
		const h = rig({ penOff: () => true });
		h.land(2, NEAR, FINGER);
		h.land(1, PALM_AT, PALM);
		h.up(2);
		expect(h.eaten("pointerup", 2), "the finger's pointerup was not prevented").toBe(false);
		h.up(1);
	});

	it("the palm is still an anchor: pen input comes on, a new finger 200 px away is the hand", () => {
		let off = true;
		const h = rig({ penOff: () => off });
		h.land(1, PALM_AT, PALM);
		off = false;
		h.land(2, NEAR, FINGER);
		expect(h.eaten("pointerdown", 2), "the finger's pointerdown was prevented").toBe(true);
		h.up(2);
		h.up(1);
	});
});

describe("Keyboard mode (pen input off): a finger already down when a contact beside it grows to palm size", () => {
	/** A finger lands; a second contact lands finger-sized 200 px away and grows to palm size where it is; the finger drags 60 px. */
	function fingerThenGrownPalm(h: ReturnType<typeof rig>): void {
		h.land(2, NEAR, FINGER);
		h.land(3, PALM_AT, FINGER);
		h.grow(3, PALM);
		for (let i = 1; i <= 3; i++) h.move(2, NEAR.x, NEAR.y + i * 20);
	}

	it("the finger is not the hand: its moves and its lift are left to the browser", () => {
		const h = rig({ penOff: () => true });
		fingerThenGrownPalm(h);
		expect(h.eaten("pointermove", 2), "the finger's pointermoves were not prevented").toBe(false);
		h.up(2);
		expect(h.eaten("pointerup", 2), "the finger's pointerup was not prevented").toBe(false);
		h.up(3);
	});

	it("CONTROL: pen input on, the finger is the hand from the grown palm on: its moves are kept from the browser", () => {
		const h = rig();
		fingerThenGrownPalm(h);
		expect(h.eaten("pointermove", 2), "the finger's pointermoves were prevented").toBe(true);
		h.up(2);
		h.up(3);
	});
});

describe("Keyboard mode (pen input off): a pinch already live when a palm lands within reach", () => {
	/** Two fingers 120 px apart spread 40 px; a palm lands 200 px from the first; the fingers spread 60 px more. Phases after the palm. */
	function pinchThenPalm(h: ReturnType<typeof rig>, phases: string[]): string[] {
		h.land(2, NEAR, FINGER);
		h.land(4, { x: NEAR.x, y: NEAR.y + 120 }, FINGER);
		for (let i = 1; i <= 2; i++) h.move(4, NEAR.x, NEAR.y + 120 + i * 20);
		expect(phases, "the pinch was live before the palm").toContain("start");
		const before = phases.length;
		h.land(1, PALM_AT, PALM);
		for (let i = 3; i <= 5; i++) h.move(4, NEAR.x, NEAR.y + 120 + i * 20);
		return phases.slice(before);
	}

	it("the pinch goes on: it zooms on after the palm lands and does not end", () => {
		const phases: string[] = [];
		const h = rig({ penOff: () => true, onPinch: (phase: string) => void phases.push(phase) });
		const after = pinchThenPalm(h, phases);
		expect(after, "the pinch only zoomed on after the palm landed").toEqual(["move", "move", "move"]);
		h.up(4);
		h.up(2);
		h.up(1);
	});

	it("CONTROL: pen input on, the fingers are the hand from the palm on: the pinch ends", () => {
		const phases: string[] = [];
		const h = rig({ onPinch: (phase: string) => void phases.push(phase) });
		const after = pinchThenPalm(h, phases);
		expect(after[0], "the pinch ended when the palm landed").toBe("end");
		expect(after, "and zoomed no more").not.toContain("move");
		h.up(4);
		h.up(2);
		h.up(1);
	});
});
