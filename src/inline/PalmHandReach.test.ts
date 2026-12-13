/**
 * The hand on a note: a touch within reach of a palm-sized contact that is down is the hand. Alan's report: the hand
 * landed as two contacts in one frame, 343 px apart, a 31.5 x 32 px finger and a 21.5 x 42 px palm (touch radii); the
 * palm was refused by its size and the finger panned. Sizes here are radii; a pointer's width and height are twice that.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { InlinePenRouter } from "./InlinePenRouter";
import { resetPenToolsForTest } from "./PenToolsMode";
import { captureInlinePenTrace, clearInlinePenTrace } from "./InlinePenRouterTrace";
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
const TIP: Size = { rx: 16, ry: 16 };
const START_TOP = 1000;

/** His pair: the finger and the palm where they landed, 343 px apart, and where each closed to. */
const HIS = {
	finger: { x: 396, y: 362.5 },
	palm: { x: 375.5, y: 705 },
	fingerTo: { x: 418, y: 463 },
	palmTo: { x: 372, y: 560 },
};

function rig(more: object = {}) {
	const el = fakeEl();
	Object.assign(el, { scrollWidth: 800, clientWidth: 800, scrollHeight: 6000, clientHeight: 600, scrollTop: START_TOP });
	const pinches: string[] = [];
	const taps: number[] = [];
	const rec = recorder();
	const router = new InlinePenRouter(
		el as unknown as HTMLElement,
		el as unknown as HTMLElement,
		{
			...rec.cb,
			fingerInk: () => false,
			penOff: () => false,
			onPinch: (phase: string) => pinches.push(phase),
			onTapLift: () => void taps.push(1),
			...more,
		} as never,
		() => 1
	);
	routers.push(router);
	const sizes = new Map<number, Size>();
	const at = new Map<number, Spot>();
	const live = new Set<number>();
	/** A contact's native id when it is given one an earlier contact had. */
	const nativeIds = new Map<number, number>();
	/** Native touch events the router prevented, as "type:id,id". */
	const prevented: string[] = [];
	const touch = (id: number) => ({
		identifier: nativeIds.get(id) ?? 500 + id,
		touchType: "direct",
		clientX: at.get(id)!.x,
		clientY: at.get(id)!.y,
		radiusX: sizes.get(id)!.rx,
		radiusY: sizes.get(id)!.ry,
	});
	/** One native touch event carrying every id in `ids`: a frame's worth, aimed at the note unless `target` is given. */
	function native(type: string, ids: number[], target: unknown = el): void {
		if (type === "touchstart") for (const id of ids) live.add(id);
		const changed = ids.map(touch);
		const touches = [...live].map(touch);
		if (type === "touchend" || type === "touchcancel") for (const id of ids) live.delete(id);
		const label = `${type}:${ids.join(",")}`;
		winHandlers.get(type)?.({
			type,
			target,
			cancelable: true,
			changedTouches: changed,
			touches: type === "touchend" || type === "touchcancel" ? [...live].map(touch) : touches,
			preventDefault() {
				prevented.push(label);
			},
			stopPropagation() {},
		} as unknown as Event);
	}
	/** Pointer ids down, and which one is primary: the first contact made while no other touch is down. */
	const pointersDown = new Set<number>();
	let primaryId: number | null = null;
	function pointer(type: string, id: number): void {
		clock += 8;
		if (type === "pointerdown") {
			if (pointersDown.size === 0) primaryId = id;
			pointersDown.add(id);
		}
		const p = at.get(id)!;
		const s = sizes.get(id)!;
		const ev = penEvent(type, clock, { pointerId: id, pointerType: "touch", x: p.x, y: p.y, isPrimary: id === primaryId, pressure: 0, buttons: type === "pointerup" ? 0 : 1 });
		el.handlers.get(type)!({ ...ev, width: s.rx * 2, height: s.ry * 2 } as unknown as Event);
		if (type === "pointerup" || type === "pointercancel") {
			pointersDown.delete(id);
			if (primaryId === id) primaryId = null;
		}
	}
	/** Contacts that land in one frame: each pointerdown, then one touchstart carrying them all. */
	const land = (...contacts: Array<[number, Spot, Size]>) => {
		for (const [id, p, s] of contacts) {
			sizes.set(id, s);
			at.set(id, { ...p });
		}
		for (const [id] of contacts) pointer("pointerdown", id);
		native("touchstart", contacts.map(([id]) => id));
	};
	const move = (id: number, x: number, y: number, s: Size = sizes.get(id)!) => {
		sizes.set(id, s);
		at.set(id, { x, y });
		pointer("pointermove", id);
		native("touchmove", [id]);
	};
	const up = (id: number) => {
		pointer("pointerup", id);
		native("touchend", [id]);
	};
	/** Off the note: a contact's touch events aim at another element; `sent` false, they never reach this window. */
	const OFF = {};
	const landOff = (id: number, p: Spot, s: Size, sent = true) => {
		sizes.set(id, s);
		at.set(id, { ...p });
		if (sent) native("touchstart", [id], OFF);
		else live.add(id);
	};
	const upOff = (id: number, sent = true) => {
		if (sent) native("touchend", [id], OFF);
		else live.delete(id);
	};
	/** The browser gives contact `id` the native id contact `of` had. */
	const reuse = (id: number, of: number) => nativeIds.set(id, nativeIds.get(of) ?? 500 + of);
	/** Each contact walks from where it is to its goal in `n` even steps, the moves interleaved as a hand's are. */
	const walk = (goals: Record<number, Spot>, n = 10) => {
		const from = new Map(Object.keys(goals).map((k) => [Number(k), { ...at.get(Number(k))! }]));
		for (let i = 1; i <= n; i++)
			for (const [id, g] of Object.entries(goals)) {
				const a = from.get(Number(id))!;
				move(Number(id), a.x + ((g.x - a.x) * i) / n, a.y + ((g.y - a.y) * i) / n);
			}
	};
	return { el, pinches, taps, prevented, land, move, up, walk, landOff, upOff, reuse, top: () => el.scrollTop };
}

const notes = (type: string): string[] => captureInlinePenTrace({}).events.filter((r) => r.type === type).map((r) => r.note);

describe("his pair, replayed: two contacts in one frame, 343 px apart, radii 32 and 42", () => {
	it.each([
		["finger first", true],
		["palm first", false],
	] as const)("%s: the pair closes, the page stays, no pinch, no tap", (_name, fingerFirst) => {
		const h = rig();
		const finger: [number, Spot, Size] = [1, HIS.finger, FINGER];
		const palm: [number, Spot, Size] = [2, HIS.palm, PALM];
		h.land(...(fingerFirst ? [finger, palm] : [palm, finger]));
		h.walk({ 1: HIS.fingerTo, 2: HIS.palmTo });
		h.up(1);
		h.up(2);
		expect(h.top(), "the page did not move").toBe(START_TOP);
		expect(h.pinches, "no pinch phase reached the page").toEqual([]);
		expect(h.taps, "no tap").toEqual([]);
	});
});

describe("a touch landing within reach of a palm that is down is the hand", () => {
	it("a 32 px finger 200 px from a resting palm taps: no tap", () => {
		const h = rig();
		h.land([1, { x: 400, y: 300 }, PALM]);
		h.land([2, { x: 600, y: 300 }, FINGER]);
		h.up(2);
		expect(h.taps, "the tap did not reach the surface").toEqual([]);
		h.up(1);
	});

	it("a 32 px finger 200 px from a resting palm drags 100 px: the page stays", () => {
		const h = rig();
		h.land([1, { x: 400, y: 300 }, PALM]);
		h.land([2, { x: 600, y: 300 }, FINGER]);
		h.walk({ 2: { x: 600, y: 400 } }, 5);
		expect(h.top(), "the page did not move").toBe(START_TOP);
		h.up(2);
		h.up(1);
	});
});

describe("a touch already down within reach when a palm lands is the hand from then on", () => {
	it("a finger pans, a palm lands 250 px away, the finger moves on: the page stays where the finger left it, no jump back", () => {
		const h = rig();
		h.land([1, { x: 400, y: 200 }, TIP]);
		h.walk({ 1: { x: 400, y: 260 } }, 3);
		const panned = h.top();
		expect(panned, "premise: the finger panned").not.toBe(START_TOP);
		h.land([2, { x: 400, y: 510 }, PALM]);
		const atLanding = h.top();
		expect(atLanding, "no jump back at the landing").toBe(panned);
		h.walk({ 1: { x: 400, y: 360 } }, 5);
		h.up(1);
		expect(h.top(), "the page stayed where the finger left it").toBe(atLanding);
		expect(h.taps, "its lift is no tap").toEqual([]);
		h.up(2);
	});

	it("two fingers pinch, a palm lands within reach of both: the pinch ends as a lift would, and the pair moves on with no pinch and no pan", () => {
		const h = rig();
		h.land([1, { x: 400, y: 200 }, TIP]);
		h.land([2, { x: 400, y: 500 }, TIP]);
		h.walk({ 1: { x: 400, y: 250 }, 2: { x: 400, y: 450 } }, 5);
		expect(h.pinches[0], "premise: the pinch is live").toBe("start");
		const top = h.top();
		h.land([3, { x: 600, y: 350 }, PALM]);
		expect(h.pinches.at(-1), "the landing ended the pinch").toBe("end");
		const phases = h.pinches.length;
		h.walk({ 1: { x: 400, y: 300 }, 2: { x: 400, y: 400 } }, 5);
		expect(h.pinches.length, "no pinch phase after the landing").toBe(phases);
		expect(h.top(), "and no pan").toBe(top);
		h.up(1);
		h.up(2);
		h.up(3);
		expect(h.pinches.length, "the lifts add no phase").toBe(phases);
	});

	it("a finger grows to a palm and rests; a 32 px finger 200 px from it taps: no tap", () => {
		const h = rig();
		h.land([1, { x: 400, y: 300 }, TIP]);
		h.move(1, 400, 302, { rx: 45, ry: 45 });
		h.land([2, { x: 600, y: 300 }, FINGER]);
		h.up(2);
		expect(h.taps, "the tap did not reach the surface").toEqual([]);
		h.up(1);
	});

	it("a finger rests, a palm lands 250 px away, the finger lifts in place: no tap", () => {
		const h = rig();
		h.land([1, { x: 400, y: 200 }, FINGER]);
		h.land([2, { x: 400, y: 450 }, PALM]);
		h.up(1);
		expect(h.taps, "its lift is no tap").toEqual([]);
		h.up(2);
	});
});

describe("controls: outside reach, fingers act as today", () => {
	it("a palm rests; a 32 px finger 400 px away scrolls on its first move", () => {
		const h = rig();
		h.land([1, { x: 100, y: 500 }, PALM]);
		h.land([2, { x: 500, y: 500 }, FINGER]);
		h.move(2, 500, 530);
		expect(h.top(), "the first move scrolled").not.toBe(START_TOP);
		h.up(2);
		h.up(1);
	});

	it("a palm rests; two 32 px fingers 400 px and more away pinch", () => {
		const h = rig();
		h.land([1, { x: 50, y: 550 }, PALM]);
		h.land([2, { x: 500, y: 150 }, FINGER]);
		h.land([3, { x: 700, y: 450 }, FINGER]);
		h.walk({ 2: { x: 550, y: 250 }, 3: { x: 650, y: 350 } });
		h.up(2);
		h.up(3);
		expect(h.pinches[0], "the pair pinched").toBe("start");
		h.up(1);
	});

	it("a palm rests; a 32 px finger 400 px away taps: the tap reaches the surface", () => {
		const h = rig();
		h.land([1, { x: 100, y: 500 }, PALM]);
		h.land([2, { x: 500, y: 500 }, FINGER]);
		h.up(2);
		expect(h.taps, "the tap reached the surface").toHaveLength(1);
		h.up(1);
	});

	it("no palm down: a 32 px finger taps and scrolls as today", () => {
		const h = rig();
		h.land([1, { x: 400, y: 300 }, FINGER]);
		h.up(1);
		expect(h.taps).toHaveLength(1);
		h.land([1, { x: 400, y: 300 }, FINGER]);
		h.move(1, 400, 330);
		expect(h.top(), "the first move scrolled").not.toBe(START_TOP);
		h.up(1);
	});
});

describe("the browser's touch stream: the hand's touches are kept from the native scroll", () => {
	it("his pair in one touchstart: the touchstart is prevented, and the finger's moves", () => {
		const h = rig();
		h.land([1, HIS.finger, FINGER], [2, HIS.palm, PALM]);
		h.walk({ 1: HIS.fingerTo }, 3);
		expect(h.prevented, "the pair's touchstart").toContain("touchstart:1,2");
		expect(h.prevented.filter((p) => p === "touchmove:1"), "each finger move").toHaveLength(3);
		h.up(1);
		h.up(2);
	});

	it("a finger rests, a palm lands 250 px away: the finger's later moves are prevented", () => {
		const h = rig();
		h.land([1, { x: 400, y: 200 }, FINGER]);
		expect(h.prevented, "premise: a lone finger's touchstart passes").not.toContain("touchstart:1");
		h.land([2, { x: 400, y: 450 }, PALM]);
		h.walk({ 1: { x: 400, y: 260 } }, 3);
		expect(h.prevented.filter((p) => p === "touchmove:1"), "each finger move").toHaveLength(3);
		h.up(1);
		h.up(2);
	});

	it("CONTROL: a palm rests; a finger 400 px away is not prevented", () => {
		const h = rig();
		h.land([1, { x: 100, y: 500 }, PALM]);
		h.land([2, { x: 500, y: 500 }, FINGER]);
		h.walk({ 2: { x: 500, y: 560 } }, 3);
		expect(h.prevented.filter((p) => p.endsWith(":2")), "nothing of the far finger").toEqual([]);
		h.up(2);
		h.up(1);
	});
});

describe("a palm or hand ends with its contact, wherever it landed or lifted: a new contact with its id is not eaten", () => {
	it("a palm off the note lifts unread; a finger with its id lands on the note, a second finger 200 px away: the pair is not eaten", () => {
		const h = rig();
		h.land([1, { x: 500, y: 500 }, FINGER]);
		h.landOff(2, { x: 500, y: 800 }, PALM, false);
		h.move(1, 500, 520);
		expect(h.prevented, "premise: the palm off the note is a palm, and the finger 280 px from it the hand").toContain("touchmove:1");
		h.up(1);
		h.upOff(2, false);
		h.reuse(3, 2);
		h.reuse(4, 1);
		const before = h.prevented.length;
		h.land([3, { x: 300, y: 300 }, FINGER]);
		h.land([4, { x: 500, y: 300 }, FINGER]);
		h.walk({ 3: { x: 280, y: 320 }, 4: { x: 520, y: 280 } }, 3);
		h.up(4);
		h.up(3);
		expect(h.prevented.slice(before), "nothing of the new pair").toEqual([]);
	});

	it("a finger off the note, the hand of a palm on the note, lifts unread; a lone finger with its id is not eaten", () => {
		const h = rig();
		h.landOff(1, { x: 400, y: 600 }, FINGER, false);
		h.land([2, { x: 400, y: 400 }, PALM]);
		h.up(2);
		h.upOff(1, false);
		h.reuse(3, 1);
		const before = h.prevented.length;
		h.land([3, { x: 300, y: 200 }, FINGER]);
		h.walk({ 3: { x: 300, y: 260 } }, 3);
		h.up(3);
		expect(h.prevented.slice(before), "nothing of the lone finger").toEqual([]);
	});

	it("a palm off the note lifts unread, a touch with its id lands off the note, a finger lands on the note 200 px from it: the finger is not eaten", () => {
		const h = rig();
		h.land([1, { x: 500, y: 500 }, FINGER]);
		h.landOff(2, { x: 500, y: 800 }, PALM, false);
		h.move(1, 500, 520);
		expect(h.prevented, "premise: the palm off the note is a palm").toContain("touchmove:1");
		h.up(1);
		h.upOff(2, false);
		h.reuse(3, 2);
		h.landOff(3, { x: 300, y: 500 }, FINGER);
		const before = h.prevented.length;
		h.land([4, { x: 300, y: 300 }, FINGER]);
		h.walk({ 4: { x: 300, y: 360 } }, 3);
		h.up(4);
		h.upOff(3);
		expect(h.prevented.slice(before), "nothing of the finger on the note").toEqual([]);
	});

	it("a palm lifts off the note, a touch with its id lands unseen, a finger lands on the note 200 px from it: the finger is not eaten", () => {
		const h = rig();
		h.land([1, { x: 500, y: 500 }, FINGER]);
		h.landOff(2, { x: 500, y: 800 }, PALM);
		h.move(1, 500, 520);
		expect(h.prevented, "premise: the palm off the note is a palm").toContain("touchmove:1");
		h.up(1);
		h.upOff(2);
		h.reuse(3, 2);
		h.landOff(3, { x: 300, y: 500 }, FINGER, false);
		const before = h.prevented.length;
		h.land([4, { x: 300, y: 300 }, FINGER]);
		h.walk({ 4: { x: 300, y: 360 } }, 3);
		h.up(4);
		h.upOff(3, false);
		expect(h.prevented.slice(before), "nothing of the finger on the note").toEqual([]);
	});
});

describe("one recorder row per touch the hand takes", () => {
	it("a finger landing in reach: one row with its distance to the palm", () => {
		const h = rig();
		h.land([1, { x: 400, y: 300 }, PALM]);
		h.land([2, { x: 600, y: 300 }, FINGER]);
		h.up(2);
		h.up(1);
		expect(notes("pointerdown").filter((n) => n.includes("HAND"))).toHaveLength(1);
	});
});
