import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { InlinePenRouter } from "./InlinePenRouter";
import { forgetPenForTest } from "./HandReach";
import { setMouseInk } from "./MouseInk";
import { resetPenToolsForTest } from "./PenToolsMode";
import { clearInlinePenTrace } from "./InlinePenRouterTrace";
import { setDiagnosticsEnabled } from "../diag/DiagSwitch";
import { fakeEl, installFakeWindow, penEvent, rafCallbacks, recorder, winHandlers } from "../../test/routerHarness";

let undoWindow: () => void;
const routers: InlinePenRouter[] = [];
let clock = 1000;
beforeAll(() => { undoWindow = installFakeWindow(); });
afterAll(() => undoWindow());
beforeEach(() => {
	clock = 1000;
	vi.spyOn(performance, "now").mockImplementation(() => clock);
	resetPenToolsForTest();
	forgetPenForTest();
	setDiagnosticsEnabled(true);
	clearInlinePenTrace();
});
afterEach(() => {
	for (const r of routers.splice(0)) r.dispose();
	setMouseInk(false);
	setDiagnosticsEnabled(false);
	clearInlinePenTrace();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

type Spot = { x: number; y: number };
type Size = { rx: number; ry: number };
const START_TOP = 1000;
const TIP: Size = { rx: 31.5, ry: 32 }, THUMB: Size = { rx: 31.75, ry: 43.25 }, PALM: Size = { rx: 21.5, ry: 42 }, F: Size = { rx: 12, ry: 12 };

function rig(more: object = {}, nativeWindow = true) {
	const el = fakeEl();
	Object.assign(el, { scrollWidth: 800, clientWidth: 800, scrollHeight: 6000, clientHeight: 600, scrollTop: START_TOP });
	const pinches: { phase: string; ratio: number; x: number; y: number }[] = [], prevented: string[] = [], rec = recorder();
	const router = new InlinePenRouter(el as unknown as HTMLElement, el as unknown as HTMLElement, {
		...rec.cb, fingerInk: () => false, penOff: () => false, pinchZoom: () => true,
		onPinch: (phase: string, ratio: number, c: Spot) => pinches.push({ phase, ratio, ...c }), ...more,
	} as never, () => 1, ...((nativeWindow ? [] : ["none", undefined, false]) as []));
	routers.push(router);
	const at = new Map<number, Spot>(), sizes = new Map<number, Size>(), live = new Set<number>();
	let primary: number | null = null;
	const native = (type: string, id: number, target: unknown = el) => {
		if (type === "touchstart") live.add(id);
		if (type === "touchend") live.delete(id);
		let said = false;
		const one = (i: number) => ({ identifier: 500 + i, touchType: "direct", clientX: at.get(i)!.x, clientY: at.get(i)!.y, radiusX: sizes.get(i)!.rx, radiusY: sizes.get(i)!.ry });
		winHandlers.get(type)?.({ type, target, cancelable: true, changedTouches: [one(id)], touches: [...live].map(one), preventDefault() { if (!said) prevented.push(`${type}:${id}`); said = true; }, stopPropagation() {} } as unknown as Event);
	};
	const pointer = (type: string, id: number, ms = 8) => {
		clock += ms;
		if (type === "pointerdown" && at.size === 1) primary = id;
		const p = at.get(id)!, s = sizes.get(id)!;
		el.handlers.get(type)!({ ...penEvent(type, clock, { pointerId: id, pointerType: "touch", x: p.x, y: p.y, isPrimary: id === primary, pressure: 0, buttons: type === "pointerup" ? 0 : 1 }), width: s.rx * 2, height: s.ry * 2 } as unknown as Event);
	};
	const land = (id: number, p: Spot, s: Size, ms = 8) => { at.set(id, p); sizes.set(id, s); pointer("pointerdown", id, ms); native("touchstart", id); };
	const move = (id: number, p: Spot, s: Size = sizes.get(id)!, ms = 4) => { at.set(id, p); sizes.set(id, s); pointer("pointermove", id, ms); native("touchmove", id); };
	const up = (id: number) => { pointer("pointerup", id); native("touchend", id); at.delete(id); if (primary === id) primary = null; };
	const landOff = (id: number, p: Spot, s: Size) => { at.set(id, p); sizes.set(id, s); native("touchstart", id, {}); };
	const walk = (goals: Record<number, Spot>, n = 20, ms = 4) => {
		const from = new Map(Object.keys(goals).map(k => [Number(k), at.get(Number(k))!]));
		for (let i = 1; i <= n; i++) for (const [k, g] of Object.entries(goals)) {
			const a = from.get(Number(k))!;
			move(Number(k), { x: a.x + (g.x - a.x) * i / n, y: a.y + (g.y - a.y) * i / n }, undefined, ms);
		}
	};
	const pen = (type: string, buttons: number, pointerType = "pen") => el.handlers.get(type)!(penEvent(type, (clock += 8), { pointerId: 90, pointerType, x: 700, y: 300, pressure: buttons ? 0.5 : 0, buttons }) as unknown as Event);
	const openWindow = () => {
		land(9, { x: 700, y: 500 }, F);
		walk({ 9: { x: 700, y: 420 } }, 5);
		up(9);
		expect(router.manip.current, "premise: the browser's window is open").toBe("touch-linger");
		prevented.length = 0;
		return el.scrollTop;
	};
	return { router, rec, pinches, prevented, land, landOff, move, up, walk, pen, openWindow, top: () => el.scrollTop, phases: () => pinches.map(p => p.phase).filter((p, i, a) => p !== a[i - 1]), distance: (a: number, b: number) => Math.hypot(at.get(a)!.x - at.get(b)!.x, at.get(a)!.y - at.get(b)!.y) };
}

const PAIRS: [string, Spot, Size, Spot, Spot, Size, Spot][] = [
	["1", { x: 502.5, y: 139.5 }, { rx: 22, ry: 21.5 }, { x: 514, y: 314.5 }, { x: 574.5, y: 603.5 }, { rx: 31.5, ry: 42.75 }, { x: 475.5, y: 424.5 }],
	["2", { x: 514, y: 190.5 }, { rx: 31.5, ry: 32 }, { x: 525, y: 364 }, { x: 563, y: 588.5 }, { rx: 31.75, ry: 43.25 }, { x: 487.5, y: 432 }],
	["3", { x: 522.5, y: 185 }, { rx: 42.25, ry: 32 }, { x: 523.5, y: 343 }, { x: 571.5, y: 601.5 }, { rx: 31.5, ry: 42.5 }, { x: 474.5, y: 418 }],
	["4", { x: 507.5, y: 172.5 }, { rx: 31.5, ry: 32 }, { x: 567.5, y: 381 }, { x: 572.5, y: 626 }, { rx: 31.75, ry: 42.5 }, { x: 482.5, y: 422.5 }],
	["5", { x: 605, y: 226.5 }, { rx: 32, ry: 32 }, { x: 617, y: 393.5 }, { x: 610, y: 639.5 }, { rx: 31.75, ry: 53.25 }, { x: 539.5, y: 443.5 }],
	["6", { x: 639, y: 235 }, { rx: 31.75, ry: 32 }, { x: 634, y: 412 }, { x: 627, y: 597.5 }, { rx: 31.75, ry: 43 }, { x: 564, y: 461 }],
];
describe("the six pairs that did nothing", () => {
	for (const [name, a, ra, a2, b, rb, b2] of PAIRS) for (const thumbFirst of [false, true])
		it(`pair ${name}, the ${thumbFirst ? "thumb" : "finger"} landing first: one pinch, from the distance the two have as it starts`, () => {
			const h = rig();
			if (thumbFirst) { h.land(2, b, rb); h.land(1, a, ra); } else { h.land(1, a, ra); h.land(2, b, rb); }
			const landed = h.distance(1, 2);
			h.walk({ 1: a2, 2: b2 });
			const end = h.distance(1, 2);
			h.up(1); h.up(2);
			expect(h.phases(), "one pinch, whole").toEqual(["start", "move", "end"]);
			const last = h.pinches.filter(p => p.phase === "move").at(-1)!, startedAt = end / last.ratio;
			expect(landed - startedAt, "it started once the two had closed by 24 px and little more").toBeGreaterThanOrEqual(24);
			expect(landed - startedAt).toBeLessThan(60);
			expect(h.pinches[1]!.ratio, "its first move goes on from there").toBeGreaterThan(0.93);
			expect(h.router.touchPos.size + h.router.guardTouches.size + h.router.swallowedTouches.size, "nothing is held after the lifts").toBe(0);
		});

	it("the thumb's size wanders under the pinch, past a palm's: the pinch goes on to the lift", () => {
		const h = rig();
		h.land(1, { x: 514, y: 190 }, TIP); h.land(2, { x: 563, y: 588 }, THUMB);
		h.walk({ 1: { x: 520, y: 250 }, 2: { x: 540, y: 520 } }, 10);
		expect(h.phases()[0], "premise: it pinches").toBe("start");
		h.move(2, { x: 538, y: 510 }, { rx: 45, ry: 70 });
		h.walk({ 1: { x: 520, y: 300 }, 2: { x: 530, y: 450 } }, 5);
		expect(h.phases()).toEqual(["start", "move"]);
		h.up(2); h.up(1);
		expect(h.phases()).toEqual(["start", "move", "end"]);
	});

	for (const [px, where] of [[401, "out of a hand's reach"], [250, "within it, no pen"]] as const) it(`a thumb lands 36 px long and grows to 43 before the two are a pinch, ${where}: one pinch`, () => {
		const h = rig(), low = 190 + Math.sqrt(px * px - 49 * 49);
		h.land(1, { x: 514, y: 190 }, TIP); h.land(2, { x: 563, y: low }, { rx: 31.75, ry: 36 });
		h.move(2, { x: 562, y: low - 3 }, { rx: 32, ry: 43 });
		expect([...h.router.swallowedTouches], "premise: it grew to a palm first").toContain(2);
		h.walk({ 1: { x: 520, y: 260 }, 2: { x: 540, y: low - 70 } });
		h.up(1); h.up(2);
		expect(h.phases()).toEqual(["start", "move", "end"]);
	});

	it("a finger's own pan before it is a pinch stops where it is: no jump back, no glide", () => {
		const h = rig();
		h.land(1, { x: 514, y: 190 }, TIP); h.land(2, { x: 563, y: 588 }, THUMB);
		h.walk({ 1: { x: 520, y: 260 }, 2: { x: 540, y: 520 } }, 20);
		expect(h.phases(), "premise: it pinches").toEqual(["start", "move"]);
		const panned = h.top(), frames = rafCallbacks.size;
		expect(Math.abs(panned - START_TOP), "the page followed the finger only till then").toBeLessThan(30);
		h.walk({ 1: { x: 520, y: 320 }, 2: { x: 530, y: 450 } }, 10);
		h.up(1); h.up(2);
		expect(h.top()).toBe(panned);
		expect(rafCallbacks.size, "no glide").toBe(frames);
	});
});

const dead = (h: ReturnType<typeof rig>) => { h.up(1); h.up(2); expect(h.pinches, "no pinch phase reached the page").toEqual([]); };
const pinched = (h: ReturnType<typeof rig>) => { h.up(1); h.up(2); expect(h.phases(), "one pinch, whole").toEqual(["start", "move", "end"]); };
const hand = (h: ReturnType<typeof rig>) => {
	h.land(1, { x: 396, y: 362.5 }, TIP); h.land(2, { x: 375.5, y: 705 }, PALM);
	h.walk({ 1: { x: 418, y: 463 }, 2: { x: 372, y: 560 } });
};

describe("within a hand's reach, the pen says whose pair it is", () => {
	for (const ms of [464, 1000, 2800]) it(`a pen hovered ${ms} ms before the hand lands: it stays a hand, and the page stays`, () => {
		const h = rig();
		h.pen("pointermove", 0);
		clock += ms - 8;
		hand(h);
		expect(h.top()).toBe(START_TOP);
		dead(h);
	});
	it("a pen wrote and lifted a second before: it stays a hand", () => {
		const h = rig();
		h.pen("pointerdown", 1); h.pen("pointermove", 1); h.pen("pointerup", 0);
		clock += 1000;
		hand(h);
		dead(h);
	});
	it("a pen hovered a second before in another pane, open or closed since: it stays a hand", () => {
		for (const closed of [false, true]) {
			const other = rig(), h = rig();
			other.pen("pointermove", 0);
			if (closed) other.router.dispose();
			clock += 1000;
			hand(h);
			dead(h);
		}
	});
	for (const type of ["pointerover", "pointerdown"]) it(`a pen seen a second before off every note, by its ${type} in the window: it stays a hand; a mouse there says nothing`, () => {
		const h = rig();
		winHandlers.get(type)!({ type, pointerType: "pen" } as unknown as Event);
		clock += 1000;
		hand(h);
		dead(h);
		clock += 3000;
		const m = rig();
		winHandlers.get(type)!({ type, pointerType: "mouse" } as unknown as Event);
		clock += 1000;
		hand(m);
		pinched(m);
	});
	it("the last pen three seconds before, or none ever: the same pair is a pinch", () => {
		for (const seen of [true, false]) {
			const h = rig();
			if (seen) h.pen("pointermove", 0);
			clock += 3000;
			hand(h);
			pinched(h);
		}
	});
	it("a mouse that draws, moving just before, is no pen: a pinch", () => {
		setMouseInk(true);
		const h = rig();
		h.pen("pointermove", 0, "mouse");
		expect(h.router.lastPenHoverAt, "premise: the mouse hovers as the pen does").toBe(clock);
		hand(h);
		pinched(h);
	});
	for (const px of [330, 250, 180]) for (const thumbFirst of [false, true]) it(`no pen: a flat thumb lands ${px} px from the finger, the ${thumbFirst ? "thumb" : "finger"} first, and they close: a pinch`, () => {
		const h = rig(), a = { x: 514, y: 190 }, b = { x: 563, y: 190 + Math.sqrt(px * px - 49 * 49) };
		if (thumbFirst) { h.land(2, b, THUMB); h.land(1, a, TIP); } else { h.land(1, a, TIP); h.land(2, b, THUMB); }
		h.walk({ 1: { x: 520, y: 250 }, 2: { x: 540, y: b.y - 60 } });
		pinched(h);
		expect(h.top(), "neither scrolled the page").toBe(START_TOP);
	});
	it("no pen: a pair in reach that rests 400 ms and closes then stays a hand", () => {
		const h = rig();
		h.land(1, { x: 514, y: 190 }, TIP); h.land(2, { x: 563, y: 435 }, THUMB);
		clock += 400;
		h.walk({ 1: { x: 520, y: 250 }, 2: { x: 540, y: 375 } });
		expect(h.top()).toBe(START_TOP);
		dead(h);
	});
});

describe("what stays a hand", () => {
	it("a palm at rest and a finger 400 px away that scrolls: the page scrolls from its first move, as before", () => {
		const h = rig();
		h.land(1, { x: 100, y: 500 }, PALM); h.land(2, { x: 500, y: 500 }, TIP);
		h.move(2, { x: 500, y: 530 });
		expect(h.top(), "the first move scrolled").not.toBe(START_TOP);
		h.walk({ 1: { x: 104, y: 503 }, 2: { x: 500, y: 620 } });
		dead(h);
	});
	it("a palm that slides along with a finger", () => {
		const h = rig();
		h.land(1, { x: 100, y: 500 }, PALM); h.land(2, { x: 500, y: 500 }, TIP);
		h.walk({ 1: { x: 104, y: 400 }, 2: { x: 500, y: 390 } });
		expect(h.top(), "the finger scrolls").not.toBe(START_TOP);
		dead(h);
	});
	it("a pair that rests 400 ms and closes then", () => {
		const h = rig();
		h.land(1, { x: 514, y: 190 }, THUMB); h.land(2, { x: 563, y: 588 }, THUMB);
		clock += 400;
		h.walk({ 1: { x: 525, y: 364 }, 2: { x: 487, y: 432 } });
		dead(h);
	});
	it("a touch 65 px wide, or 40 px across its narrow side", () => {
		for (const s of [{ rx: 32, ry: 65 }, { rx: 40, ry: 45 }]) {
			const h = rig();
			h.land(1, { x: 514, y: 190 }, TIP); h.land(2, { x: 563, y: 588 }, s);
			h.walk({ 1: { x: 525, y: 364 }, 2: { x: 487, y: 432 } });
			dead(h);
		}
	});
	it("one that shows 66 px, or 41 px across its narrow side, on a single move, and a thumb's size before and after", () => {
		for (const s of [{ rx: 32, ry: 66 }, { rx: 41, ry: 43 }]) {
			const h = rig();
			h.land(1, { x: 514, y: 190 }, TIP); h.land(2, { x: 563, y: 588 }, THUMB);
			h.move(2, { x: 563, y: 587 }, s); h.move(2, { x: 563, y: 586 }, THUMB);
			h.walk({ 1: { x: 525, y: 364 }, 2: { x: 487, y: 432 } });
			dead(h);
		}
	});
	for (const px of [400, 250]) it(`a palm that lay there over 400 ms, no pen: a finger lands ${px} px away and they close`, () => {
		const h = rig(), low = 190 + Math.sqrt(px * px - 49 * 49);
		h.land(2, { x: 563, y: low }, THUMB);
		clock += 401;
		h.land(1, { x: 514, y: 190 }, TIP);
		h.walk({ 1: { x: 520, y: 260 }, 2: { x: 540, y: low - 70 } });
		dead(h);
	});
	for (const px of [200, 400]) for (const ms of [100, 2000]) it(`a palm and a finger lie there, the palm lifts and lands again ${ms} ms later, ${px} px from the finger, no pen ever, and they close`, () => {
		const taps: number[] = [], h = rig({ onTapLift: () => void taps.push(1) }), low = 190 + Math.sqrt(px * px - 49 * 49);
		h.land(3, { x: 563, y: 384 }, PALM); h.land(1, { x: 514, y: 190 }, TIP);
		expect([...h.router.swallowedTouches], "premise: the finger is held as the hand's").toEqual([3, 1]);
		h.up(3);
		clock += ms;
		h.land(2, { x: 563, y: low }, PALM);
		h.walk({ 1: { x: 520, y: 240 }, 2: { x: 540, y: low - 60 } });
		dead(h);
		expect([h.top(), taps], "no scroll, no tap").toEqual([START_TOP, []]);
	});
	it("CONTROL: a finger that lay there a second, and a thumb lands beside it: a pinch", () => {
		const h = rig();
		h.land(1, { x: 514, y: 190 }, TIP);
		clock += 1000;
		h.land(2, { x: 563, y: 588 }, THUMB);
		h.walk({ 1: { x: 525, y: 364 }, 2: { x: 487, y: 432 } });
		pinched(h);
	});
	it("a palm that rocks 6 px to and fro where it lies, while the finger goes 150 px", () => {
		const h = rig();
		h.land(1, { x: 514, y: 190 }, TIP); h.land(2, { x: 563, y: 588 }, THUMB);
		for (let i = 1; i <= 20; i++) { h.move(1, { x: 514, y: 190 + i * 7.5 }); h.move(2, { x: 563, y: 588 - (i % 2) * 6 }); }
		dead(h);
	});
	it("a third touch is down off the note, before the two or after", () => {
		for (const before of [true, false]) {
			const h = rig();
			if (before) h.landOff(3, { x: 60, y: 900 }, PALM);
			h.land(1, { x: 514, y: 190 }, TIP); h.land(2, { x: 563, y: 588 }, THUMB);
			if (!before) h.landOff(3, { x: 60, y: 900 }, PALM);
			h.walk({ 1: { x: 525, y: 364 }, 2: { x: 487, y: 432 } });
			dead(h);
		}
	});
	it("both flat, and a pen taps beside them and is gone before they close", () => {
		const h = rig();
		h.land(1, { x: 514, y: 190 }, THUMB); h.land(2, { x: 563, y: 588 }, THUMB);
		h.pen("pointerdown", 1); h.pen("pointerup", 0);
		clock += 310;
		h.walk({ 1: { x: 525, y: 364 }, 2: { x: 487, y: 432 } }, 10, 2);
		dead(h);
	});
	it("a pen comes near once they have landed", () => {
		const h = rig();
		h.land(1, { x: 514, y: 190 }, TIP); h.land(2, { x: 563, y: 588 }, THUMB);
		h.pen("pointermove", 0);
		h.walk({ 1: { x: 525, y: 364 }, 2: { x: 487, y: 432 } });
		dead(h);
	});
	it("only one of the two moves", () => {
		const h = rig();
		h.land(1, { x: 514, y: 190 }, TIP); h.land(2, { x: 563, y: 588 }, THUMB);
		h.walk({ 1: { x: 525, y: 364 } });
		dead(h);
	});
	it("a third touch is down", () => {
		const h = rig();
		h.land(3, { x: 60, y: 60 }, PALM); h.land(1, { x: 514, y: 190 }, THUMB); h.land(2, { x: 563, y: 588 }, THUMB);
		h.walk({ 1: { x: 525, y: 364 }, 2: { x: 487, y: 432 } });
		h.up(3);
		dead(h);
	});
	it("a third touch that lifts leaves a hand", () => {
		const h = rig();
		h.land(3, { x: 60, y: 60 }, PALM); h.land(1, { x: 514, y: 190 }, THUMB); h.land(2, { x: 563, y: 588 }, THUMB);
		h.up(3);
		h.walk({ 1: { x: 525, y: 364 }, 2: { x: 487, y: 432 } });
		dead(h);
	});
	it("a pen hovers near as they land", () => {
		const h = rig();
		h.pen("pointermove", 0);
		h.land(1, { x: 514, y: 190 }, THUMB); h.land(2, { x: 563, y: 588 }, THUMB);
		h.walk({ 1: { x: 525, y: 364 }, 2: { x: 487, y: 432 } });
		dead(h);
	});
	it("the note takes no pinch now (pen only on, or the pen just lifted)", () => {
		const h = rig({ touchJoinsNoPinch: () => true });
		h.land(1, { x: 514, y: 190 }, THUMB); h.land(2, { x: 563, y: 588 }, THUMB);
		h.walk({ 1: { x: 525, y: 364 }, 2: { x: 487, y: 432 } });
		dead(h);
	});
	it("the note does not zoom", () => {
		const h = rig({ pinchZoom: () => false });
		h.land(1, { x: 514, y: 190 }, THUMB); h.land(2, { x: 563, y: 588 }, THUMB);
		h.walk({ 1: { x: 525, y: 364 }, 2: { x: 487, y: 432 } });
		dead(h);
	});
	it("a PDF", () => {
		const h = rig({ pinchZoom: undefined }, false);
		h.land(1, { x: 514, y: 190 }, THUMB); h.land(2, { x: 563, y: 588 }, THUMB);
		h.walk({ 1: { x: 525, y: 364 }, 2: { x: 487, y: 432 } });
		dead(h);
	});
});

describe("the finger beside a flat touch lands on selected ink", () => {
	const on = (p: Spot) => rig({ claimTouch: (s: Spot) => Math.abs(s.x - p.x) <= 60 && Math.abs(s.y - p.y) <= 60 });
	it("the thumb first, and the two close: a pinch, and the ink is not taken", () => {
		const h = on({ x: 514, y: 190 });
		h.land(2, { x: 563, y: 588 }, THUMB); h.land(1, { x: 514, y: 190 }, F);
		h.walk({ 1: { x: 525, y: 364 }, 2: { x: 487, y: 432 } });
		pinched(h);
		expect([h.rec.downs, h.rec.rawCalls.length], "nothing reached the selection").toEqual([0, 0]);
	});
	it("a palm first, that rests: the finger waits 400 ms, then takes the ink from where it landed", () => {
		const h = on({ x: 700, y: 500 });
		h.land(1, { x: 300, y: 560 }, PALM); h.land(2, { x: 700, y: 500 }, F);
		h.walk({ 2: { x: 700, y: 440 } }, 10);
		expect(h.rec.downs, "it may still be a pinch").toBe(0);
		clock += 400;
		h.move(2, { x: 700, y: 430 });
		expect(h.rec.downs).toBe(1);
		expect(h.router.activePenId, "the selection has the finger").toBe(2);
		expect(h.top(), "no scroll").toBe(START_TOP);
		h.up(2);
		expect(h.rec.ups).toBe(1);
		h.up(1);
		expect(h.pinches).toEqual([]);
	});
	it("CONTROL: the finger first, a palm second: the ink is not taken, then or later", () => {
		const h = on({ x: 700, y: 500 });
		h.land(2, { x: 700, y: 500 }, F); h.land(1, { x: 300, y: 560 }, PALM);
		h.walk({ 2: { x: 700, y: 440 } }, 10);
		clock += 400;
		h.walk({ 2: { x: 700, y: 400 } }, 10);
		h.up(1);
		h.walk({ 2: { x: 700, y: 360 } }, 10);
		h.up(2);
		expect([h.rec.downs, h.rec.rawCalls.length]).toEqual([0, 0]);
		expect(h.pinches).toEqual([]);
	});
	it("a palm that lay there over 400 ms, or that lifts: the finger takes the ink as it passes the tap limit", () => {
		for (const lifts of [false, true]) {
			const h = on({ x: 700, y: 500 });
			h.land(1, { x: 300, y: 560 }, PALM);
			if (!lifts) clock += 401;
			h.land(2, { x: 700, y: 500 }, F);
			if (lifts) h.up(1);
			h.move(2, { x: 700, y: 470 });
			expect(h.rec.downs).toBe(1);
			h.up(2);
			if (!lifts) h.up(1);
			expect(h.pinches).toEqual([]);
		}
	});
});

it("a pen lands in the middle of a pinch with a flat thumb: the pinch ends, and the two do nothing more", () => {
	const h = rig();
	h.land(1, { x: 514, y: 190 }, TIP); h.land(2, { x: 563, y: 588 }, THUMB);
	h.walk({ 1: { x: 520, y: 250 }, 2: { x: 540, y: 520 } }, 10);
	expect(h.phases(), "premise: it pinches").toEqual(["start", "move"]);
	h.move(2, { x: 540, y: 519 }, TIP);
	h.pen("pointerdown", 1);
	const phases = h.pinches.length;
	h.walk({ 1: { x: 520, y: 300 }, 2: { x: 530, y: 450 } }, 5);
	expect(h.pinches.slice(phases).filter(p => p.phase !== "end"), "no pinch under the pen").toEqual([]);
	h.pen("pointerup", 0);
	clock += 3000;
	const moves = h.pinches.length;
	h.walk({ 1: { x: 520, y: 200 }, 2: { x: 560, y: 580 } }, 10);
	expect(h.pinches.length, "nor three seconds after it, till they lift").toBe(moves);
	h.up(1); h.up(2);
	expect(h.phases()).toEqual(["start", "move", "end"]);
	h.land(1, { x: 514, y: 190 }, TIP); h.land(2, { x: 563, y: 588 }, THUMB);
	h.walk({ 1: { x: 525, y: 364 }, 2: { x: 487, y: 432 } });
	h.up(1); h.up(2);
	expect(h.phases(), "landed again, they pinch").toEqual(["start", "move", "end", "start", "move", "end"]);
});

describe("one touch of a pinch with a flat thumb lifts", () => {
	const begun = () => {
		const h = rig();
		h.land(1, { x: 514, y: 190 }, TIP); h.land(2, { x: 563, y: 588 }, THUMB);
		h.walk({ 1: { x: 520, y: 250 }, 2: { x: 540, y: 520 } }, 10);
		expect(h.phases(), "premise: it pinches").toEqual(["start", "move"]);
		return h;
	};
	it("the finger: the thumb left is a hand to its lift, and the finger set down again does not zoom", () => {
		const h = begun();
		h.up(1);
		expect(h.phases()).toEqual(["start", "move", "end"]);
		expect([...h.router.swallowedTouches], "a hand at once").toEqual([2]);
		const top = h.top(), said = h.pinches.length;
		h.move(2, { x: 540, y: 500 }, TIP);
		expect(h.top(), "it does not scroll").toBe(top);
		h.land(1, { x: 520, y: 120 }, TIP);
		h.walk({ 1: { x: 520, y: 200 }, 2: { x: 540, y: 420 } }, 10);
		expect(h.pinches.length).toBe(said);
		h.up(1); h.up(2);
		expect(h.router.touchPos.size + h.router.guardTouches.size + h.router.swallowedTouches.size, "nothing is held after the lifts").toBe(0);
	});
	it("the thumb: the finger left does what it did before, and a thumb set down again zooms", () => {
		const h = begun();
		h.up(2);
		const top = h.top();
		h.move(1, { x: 520, y: 300 });
		expect(h.top(), "it does not scroll").toBe(top);
		h.land(2, { x: 563, y: 700 }, THUMB);
		h.walk({ 1: { x: 520, y: 360 }, 2: { x: 540, y: 630 } }, 10);
		h.up(1); h.up(2);
		expect(h.phases()).toEqual(["start", "move", "end", "start", "move", "end"]);
	});
});

describe("a flat touch and a finger in the second after a scroll, when the browser may pan", () => {
	it("a palm rests, a finger 400 px away scrolls on its first move, by the router, and goes on so to its lift", () => {
		const h = rig(), top = h.openWindow();
		h.land(1, { x: 100, y: 500 }, PALM);
		clock += 600;
		h.land(2, { x: 500, y: 500 }, TIP);
		h.move(2, { x: 500, y: 530 });
		expect(h.top(), "its first move scrolled").toBe(top - 30);
		clock += 500;
		h.move(2, { x: 500, y: 560 });
		expect(h.top(), "past the time a pair has to be a pinch").toBe(top - 60);
		expect(h.prevented.filter(p => p.endsWith(":2")), "the browser got none of it").toEqual(["touchstart:2", "touchmove:2", "touchmove:2"]);
		dead(h);
		h.prevented.length = 0;
		h.land(3, { x: 500, y: 300 }, F); h.move(3, { x: 500, y: 340 }); h.up(3);
		expect(h.prevented, "the next lone finger is the browser's").toEqual([]);
	});
	it("a finger moves 6 px under the browser, a palm lands, the finger goes on: the router scrolls from where the finger is", () => {
		const h = rig(), top = h.openWindow();
		h.land(1, { x: 500, y: 300 }, TIP); h.move(1, { x: 500, y: 306 });
		expect([h.top(), h.prevented], "a lone finger is the browser's").toEqual([top, []]);
		h.land(2, { x: 100, y: 560 }, PALM);
		h.move(1, { x: 500, y: 336 });
		expect(h.top()).toBe(top - 30);
		expect(h.prevented).toContain("touchmove:1");
		dead(h);
	});
	for (const thumbFirst of [false, true]) it(`a pair, the ${thumbFirst ? "thumb" : "finger"} first, is a pinch, and the browser gets nothing from the second landing on`, () => {
		const h = rig();
		h.openWindow();
		const a = { x: 514, y: 190 }, b = { x: 563, y: 588 };
		if (thumbFirst) { h.land(2, b, THUMB); h.land(1, a, TIP); } else { h.land(1, a, TIP); h.land(2, b, THUMB); }
		h.prevented.length = 0;
		h.walk({ 1: { x: 525, y: 364 }, 2: { x: 487, y: 432 } }, 10);
		expect(h.prevented, "every move of both").toHaveLength(20);
		pinched(h);
	});
	it("a note that does not zoom: the finger stays the browser's", () => {
		const h = rig({ pinchZoom: () => false }), top = h.openWindow();
		h.land(1, { x: 100, y: 500 }, PALM); h.land(2, { x: 500, y: 500 }, TIP);
		h.move(2, { x: 500, y: 530 });
		expect(h.top()).toBe(top);
		expect(h.prevented.filter(p => p.endsWith(":2"))).toEqual([]);
		dead(h);
	});
});

describe("the browser keeps a single finger, and loses the pair", () => {
	it("in the second after a scroll, two fingertips: the second landing and every move after it are kept from the browser", () => {
		const h = rig();
		h.openWindow();
		h.land(1, { x: 464, y: 239 }, F); h.move(1, { x: 464, y: 236 });
		expect(h.prevented, "the first finger alone is the browser's").toEqual([]);
		h.land(2, { x: 467, y: 417 }, F); h.move(1, { x: 464, y: 230 }); h.move(2, { x: 467, y: 425 });
		expect(h.prevented).toEqual(["touchstart:2", "touchmove:1", "touchmove:2"]);
		h.up(2); h.move(1, { x: 464, y: 200 });
		expect(h.prevented, "one finger left: the browser's again").toHaveLength(3);
		h.up(1);
	});
	it("in that second, two fingertips that join no pinch (pen only on, or a pen just lifted): nothing is prevented", () => {
		const h = rig({ touchJoinsNoPinch: () => true });
		h.openWindow();
		h.land(1, { x: 464, y: 239 }, F); h.land(2, { x: 467, y: 417 }, F);
		h.walk({ 1: { x: 464, y: 200 }, 2: { x: 467, y: 460 } }, 5);
		h.up(2); h.up(1);
		expect(h.prevented).toEqual([]);
		expect(h.pinches).toEqual([]);
	});
	it("a third fingertip comes and goes in a pinch that began in that second: the two are still kept from the browser", () => {
		const h = rig();
		h.openWindow();
		h.land(1, { x: 464, y: 239 }, F); h.land(2, { x: 467, y: 417 }, F); h.land(3, { x: 700, y: 300 }, F); h.up(3);
		h.prevented.length = 0;
		h.move(1, { x: 464, y: 230 }); h.move(2, { x: 467, y: 425 });
		expect(h.prevented).toEqual(["touchmove:1", "touchmove:2"]);
		h.up(2); h.up(1);
	});
	it("the window shut: nothing of two fingertips is prevented, nor of the finger beside a flat thumb, though both pinch", () => {
		const h = rig();
		h.land(1, { x: 464, y: 239 }, F); h.land(2, { x: 467, y: 417 }, F);
		h.walk({ 1: { x: 464, y: 200 }, 2: { x: 467, y: 460 } }, 5);
		expect(h.prevented).toEqual([]);
		h.up(2); h.up(1);
		h.land(1, { x: 514, y: 190 }, TIP); h.land(2, { x: 563, y: 588 }, THUMB);
		h.walk({ 1: { x: 525, y: 364 }, 2: { x: 487, y: 432 } });
		h.up(1); h.up(2);
		expect(h.prevented.filter(p => p.endsWith(":1"))).toEqual([]);
		expect(h.phases()).toEqual(["start", "move", "end", "start", "move", "end"]);
	});
	it("a note that does not zoom, and a surface that says nothing of zoom: nothing is prevented", () => {
		for (const pinchZoom of [() => false, undefined]) {
			const h = rig({ pinchZoom });
			h.openWindow();
			h.land(1, { x: 464, y: 239 }, F); h.land(2, { x: 467, y: 417 }, F); h.move(1, { x: 464, y: 200 }); h.move(2, { x: 467, y: 460 });
			h.up(2); h.up(1);
			expect(h.prevented).toEqual([]);
		}
	});
});
