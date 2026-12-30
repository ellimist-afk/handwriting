import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { forgetPenForTest } from "./HandReach";
import { InlinePenRouter } from "./InlinePenRouter";
import { resetPenToolsForTest } from "./PenToolsMode";
import { captureInlinePenTrace, clearInlinePenTrace } from "./InlinePenRouterTrace";
import { setDiagnosticsEnabled } from "../diag/DiagSwitch";
import { fakeEl, installFakeWindow, penEvent, rafCallbacks, recorder, winHandlers } from "../../test/routerHarness";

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
	forgetPenForTest();
	setDiagnosticsEnabled(true);
	clearInlinePenTrace();
});
afterEach(() => {
	for (const r of routers.splice(0)) r.dispose();
	setDiagnosticsEnabled(false);
	clearInlinePenTrace();
	vi.restoreAllMocks();
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

type Size = { rx: number; ry: number };
const FINGER: Size = { rx: 31.5, ry: 32 };
const PALM: Size = { rx: 21.5, ry: 42 };
const SMALL: Size = { rx: 16, ry: 16 };
const START_TOP = 1000;

const PIN = { x: 400, y: 300 };
const onSelection = (s: { x: number; y: number }): boolean | "pin" =>
	Math.hypot(s.x - PIN.x, s.y - PIN.y) <= 20 ? "pin" : s.x >= 200 && s.x <= 600 && s.y >= 320 && s.y <= 480;

function rig(claimTouch?: (s: { x: number; y: number }) => boolean | "pin", more: object = {}) {
	const el = fakeEl();
	Object.assign(el, { scrollWidth: 800, clientWidth: 800, scrollHeight: 6000, clientHeight: 600, scrollTop: START_TOP });
	const pinches: string[] = [];
	const rec = recorder();
	const router = new InlinePenRouter(
		el as unknown as HTMLElement,
		el as unknown as HTMLElement,
		{
			...rec.cb,
			fingerInk: () => false,
			penOff: () => false,
			onPinch: (phase: string) => pinches.push(phase),
			...(claimTouch ? { claimTouch } : {}),
			...more,
		} as never,
		() => 1
	);
	routers.push(router);
	const live = new Set<number>();
	const sizes = new Map<number, Size>();
	function native(type: string, id: number, s: Size): void {
		if (type === "touchstart") live.add(id);
		else if (type !== "touchmove") live.delete(id);
		winHandlers.get(type)?.({
			type,
			target: el,
			changedTouches: [{ identifier: 500 + id, touchType: "direct", radiusX: s.rx, radiusY: s.ry }],
			touches: [...live].map((i) => ({ identifier: 500 + i, touchType: "direct" })),
			preventDefault() {},
			stopPropagation() {},
		} as unknown as Event);
	}
	function pointer(type: string, id: number, x: number, y: number, s: Size): void {
		clock += 8;
		const ev = penEvent(type, clock, {
			pointerId: id,
			pointerType: "touch",
			x,
			y,
			isPrimary: id === 1,
			pressure: 0,
			buttons: type === "pointerup" ? 0 : 1,
		});
		el.handlers.get(type)!({ ...ev, width: s.rx * 2, height: s.ry * 2 } as unknown as Event);
	}
	const at = new Map<number, { x: number; y: number }>();
	const down = (id: number, x: number, y: number, s: Size) => {
		sizes.set(id, s);
		at.set(id, { x, y });
		pointer("pointerdown", id, x, y, s);
		native("touchstart", id, s);
	};
	const move = (id: number, x: number, y: number, s: Size = sizes.get(id)!) => {
		sizes.set(id, s);
		at.set(id, { x, y });
		pointer("pointermove", id, x, y, s);
		native("touchmove", id, s);
	};
	const up = (id: number) => {
		const p = at.get(id)!;
		pointer("pointerup", id, p.x, p.y, sizes.get(id)!);
		native("touchend", id, sizes.get(id)!);
	};
	const walk = (goals: Record<number, { x: number; y: number }>, n = 10) => {
		const from = new Map([...Object.keys(goals)].map((k) => [Number(k), { ...at.get(Number(k))! }]));
		for (let i = 1; i <= n; i++)
			for (const [id, g] of Object.entries(goals)) {
				const a = from.get(Number(id))!;
				move(Number(id), a.x + ((g.x - a.x) * i) / n, a.y + ((g.y - a.y) * i) / n);
			}
	};
	const hoverPen = () => {
		const ev = penEvent("pointermove", (clock += 8), { pointerId: 9, pointerType: "pen", x: 600, y: 200, pressure: 0, buttons: 0 });
		el.handlers.get("pointermove")!(ev as unknown as Event);
	};
	const penBefore = (ms: number) => { hoverPen(); clock += ms - 8; };
	return { el, pinches, down, move, up, walk, hoverPen, penBefore, top: () => el.scrollTop, downs: () => rec.downs };
}

const notes = (type: string): string[] => captureInlinePenTrace({}).events.filter((r) => r.type === type).map((r) => r.note);

describe("his rows, replayed: the hand that zoomed his note", () => {
	const first = (h: ReturnType<typeof rig>) => {
		h.down(1, 396, 362.5, FINGER);
		h.down(2, 375.5, 705, PALM);
		h.walk({ 1: { x: 418, y: 463 }, 2: { x: 372, y: 560 } });
		h.up(1);
		h.up(2);
	};
	const second = (h: ReturnType<typeof rig>) => {
		h.down(1, 355.5, 358.5, { rx: 31.75, ry: 31.5 });
		h.walk({ 1: { x: 361.5, y: 363 } }, 3);
		h.down(2, 377.5, 670, { rx: 21.25, ry: 42.5 });
		h.walk({ 1: { x: 374, y: 384.5 }, 2: { x: 365.5, y: 520 } });
		h.up(2);
		h.up(1);
	};
	it("rows 1795-1806, 464 ms after his pen: a 31.5 x 32 finger and a 21.5 x 42 palm land together and close: no pinch, the zoom stays at 74.6%", () => {
		const h = rig();
		h.penBefore(464);
		first(h);
		expect(h.pinches, "no pinch phase reached the page").toEqual([]);
	});

	it("rows 1807-1820, a second after his pen: a 31.75 x 31.5 finger pans, a 21.25 x 42.5 palm lands and the pair closes: no pinch, the zoom stays at 29.8%", () => {
		const h = rig();
		h.penBefore(1000);
		second(h);
		expect(h.pinches, "no pinch phase reached the page").toEqual([]);
	});

	it("the same two with no pen for three seconds: a flat thumb and a finger, and each pair pinches", () => {
		for (const pair of [first, second]) {
			const h = rig();
			h.penBefore(3000);
			pair(h);
			expect([h.pinches[0], h.pinches.at(-1)], "a whole pinch").toEqual(["start", "end"]);
		}
	});
});

describe("controls: fingers behave as today", () => {
	it("a 32 px finger scrolls on its first move", () => {
		const h = rig();
		h.down(1, 400, 300, { rx: 32, ry: 32 });
		h.move(1, 400, 330);
		expect(h.top(), "the first move scrolled").not.toBe(START_TOP);
		h.up(1);
	});

	it("two 32 px fingers pinch", () => {
		const h = rig();
		h.down(1, 400, 200, { rx: 32, ry: 32 });
		h.down(2, 400, 500, { rx: 32, ry: 32 });
		h.walk({ 1: { x: 400, y: 300 }, 2: { x: 400, y: 400 } });
		h.up(1);
		h.up(2);
		expect(h.pinches[0], "the pair pinched").toBe("start");
	});

	it("a 39.5 px finger, just under the line, scrolls on its first move", () => {
		const h = rig();
		h.down(1, 400, 300, { rx: 39.5, ry: 39.5 });
		h.move(1, 400, 330);
		expect(h.top(), "the first move scrolled").not.toBe(START_TOP);
		h.up(1);
	});
});

describe("bound 1: a palm-sized touch starts no pan and joins no pinch, pen near or away, till it moves like a swipe alone", () => {
	it("pen away: a lone 21.5 x 42 palm that rests 400 ms, then is dragged 100 px, does not scroll", () => {
		const h = rig();
		h.down(1, 400, 300, PALM);
		clock += 400;
		h.walk({ 1: { x: 400, y: 400 } }, 5);
		h.up(1);
		expect(h.top(), "the page did not move").toBe(START_TOP);
		expect(h.pinches).toEqual([]);
	});

	it("no pen for three seconds: the palm first, a finger second, the pair closes: a pinch", () => {
		const h = rig();
		h.penBefore(3000);
		h.down(1, 400, 600, PALM);
		h.down(2, 400, 250, SMALL);
		h.walk({ 1: { x: 400, y: 450 }, 2: { x: 400, y: 330 } });
		h.up(2);
		h.up(1);
		expect([h.pinches[0], h.pinches.at(-1)], "a whole pinch").toEqual(["start", "end"]);
	});

	it("a pen seen a second before: the palm first, a finger second, the pair closes: no pinch", () => {
		const h = rig();
		h.penBefore(1000);
		h.down(1, 400, 600, PALM);
		h.down(2, 400, 250, SMALL);
		h.walk({ 1: { x: 400, y: 450 }, 2: { x: 400, y: 330 } });
		h.up(2);
		h.up(1);
		expect(h.pinches, "no pinch phase reached the page").toEqual([]);
	});

	it("pen away: a finger first, a palm lands second and stays still, the finger walks past the pinch's engage spread: no pinch", () => {
		const h = rig();
		h.down(1, 400, 250, SMALL);
		h.down(2, 400, 600, PALM);
		h.walk({ 1: { x: 400, y: 450 } });
		h.up(1);
		h.up(2);
		expect(h.pinches, "no pinch phase reached the page").toEqual([]);
	});

	it("pen near: a lone 21.5 x 42 palm under 18 px of travel at 56 ms, then dragged 100 px, does not scroll", () => {
		const h = rig();
		h.hoverPen();
		h.down(1, 400, 300, PALM);
		h.walk({ 1: { x: 400, y: 314 } }, 7);
		h.walk({ 1: { x: 400, y: 400 } }, 5);
		h.up(1);
		expect(h.top(), "the page did not move").toBe(START_TOP);
		expect(h.pinches).toEqual([]);
	});
});

describe("bound 2: a touch that reaches palm size while down, outside a pinch, is a palm from then on, but a lone pan goes on till a second touch lands", () => {
	it("a 16 px finger pans alone, grows to 45 px: the pan goes on; a second finger lands: the page stays where it was, no glide", () => {
		const h = rig();
		h.down(1, 400, 300, SMALL);
		h.walk({ 1: { x: 400, y: 360 } }, 3);
		expect(h.top(), "premise: the finger panned").not.toBe(START_TOP);
		h.move(1, 400, 380, { rx: 45, ry: 45 });
		const grown = h.top();
		h.walk({ 1: { x: 400, y: 420 } }, 2);
		expect(h.top(), "the lone pan went on at palm size").toBe(grown - 40);
		const panned = h.top();
		h.down(2, 700, 100, SMALL);
		h.walk({ 1: { x: 400, y: 460 } }, 4);
		expect(h.top(), "the pan stopped where it was").toBe(panned);
		h.up(2);
		const frames = rafCallbacks.size;
		h.up(1);
		expect(rafCallbacks.size, "no glide was started at the lift").toBe(frames);
		expect(h.top()).toBe(panned);
	});

	it("pen near: a 20 px finger earns parole and pans, grows to 45 px and moves on: the page stays where the finger left it", () => {
		const h = rig();
		h.hoverPen();
		h.down(1, 400, 300, { rx: 20, ry: 20 });
		h.walk({ 1: { x: 400, y: 360 } }, 3);
		const panned = h.top();
		expect(notes("guard").filter((n) => n.startsWith("palm parole")), "premise: the finger earned parole").toHaveLength(1);
		expect(panned, "premise: the paroled finger panned").not.toBe(START_TOP);
		h.move(1, 400, 380, { rx: 45, ry: 45 });
		h.walk({ 1: { x: 400, y: 460 } }, 4);
		expect(h.top(), "the pan stopped where it was").toBe(panned);
		h.up(1);
		expect(h.top()).toBe(panned);
	});

	it("CONTROL: pen near, a 20 px finger moves 5 px, then 30 px: earns parole and pans", () => {
		const h = rig();
		h.hoverPen();
		h.down(1, 400, 300, { rx: 20, ry: 20 });
		h.move(1, 400, 305);
		expect(h.top(), "premise: no pan before parole").toBe(START_TOP);
		h.move(1, 400, 330);
		h.walk({ 1: { x: 400, y: 400 } }, 4);
		expect(notes("guard").filter((n) => n.startsWith("palm parole")), "the finger earned parole").toHaveLength(1);
		expect(h.top(), "the paroled finger panned").not.toBe(START_TOP);
		h.up(1);
	});

	it("pen near: a 20 px finger grows to 45 px inside 5 px of travel, then travels on to 30 px: no parole, the page stays", () => {
		const h = rig();
		h.hoverPen();
		h.down(1, 400, 300, { rx: 20, ry: 20 });
		h.move(1, 400, 305, { rx: 45, ry: 45 });
		h.move(1, 400, 330);
		expect(h.top(), "the move past the parole travel left the page where it was").toBe(START_TOP);
		h.walk({ 1: { x: 400, y: 400 } }, 4);
		expect(notes("guard").filter((n) => n.startsWith("palm parole")), "no parole").toHaveLength(0);
		expect(h.top(), "the page stays").toBe(START_TOP);
		h.up(1);
	});

	it("pen near: a 20 px finger's first move is 30 px and already 45 px wide: no parole, the page stays", () => {
		const h = rig();
		h.hoverPen();
		h.down(1, 400, 300, { rx: 20, ry: 20 });
		h.move(1, 400, 330, { rx: 45, ry: 45 });
		expect(h.top(), "the move past the parole travel left the page where it was").toBe(START_TOP);
		h.walk({ 1: { x: 400, y: 400 } }, 4);
		expect(notes("guard").filter((n) => n.startsWith("palm parole")), "no parole").toHaveLength(0);
		expect(h.top(), "the page stays").toBe(START_TOP);
		h.up(1);
	});

	it("a finger that grew to a palm joins no pinch with a finger that lands after", () => {
		const h = rig();
		h.down(1, 400, 600, SMALL);
		h.move(1, 400, 602, { rx: 45, ry: 45 });
		h.down(2, 400, 250, SMALL);
		h.walk({ 1: { x: 400, y: 450 }, 2: { x: 400, y: 330 } });
		h.up(2);
		h.up(1);
		expect(h.pinches, "no pinch phase reached the page").toEqual([]);
	});
});

describe("bound 3: a live pinch is not ended by a contact growing", () => {
	it("two 16 px fingers pinch, one grows to 45 px: the pinch keeps its moves and ends only at the lift", () => {
		const h = rig();
		h.down(1, 400, 200, SMALL);
		h.down(2, 400, 500, SMALL);
		h.walk({ 1: { x: 400, y: 250 }, 2: { x: 400, y: 450 } }, 5);
		expect(h.pinches[0], "premise: the pinch is live").toBe("start");
		const before = h.pinches.length;
		h.move(2, 400, 440, { rx: 45, ry: 45 });
		h.walk({ 1: { x: 400, y: 300 }, 2: { x: 400, y: 400 } }, 5);
		expect(h.pinches.slice(before).every((p) => p === "move"), "the pinch moved on, unbroken").toBe(true);
		expect(h.pinches.length, "and took the moves").toBeGreaterThan(before);
		h.up(2);
		expect(h.pinches.at(-1), "the lift ended it").toBe("end");
		h.up(1);
	});
});

describe("bound 4: a finger beside a palm, or after one, behaves as a finger does", () => {
	it("CONTROL: a palm lands and rests; a 32 px finger 400 px from it, past a hand's reach, taps: the tap reaches the surface", () => {
		const taps: number[] = [];
		const h = rig(undefined, { onTapLift: () => void taps.push(1) });
		h.down(1, 300, 300, PALM);
		h.down(2, 700, 300, { rx: 32, ry: 32 });
		h.up(2);
		expect(taps, "the tap reached the surface").toHaveLength(1);
		h.up(1);
	});

	it("a finger pans, grows to 45 px and rests; a 32 px finger 400 px from it, past a hand's reach, taps: the tap reaches the surface", () => {
		const taps: number[] = [];
		const h = rig(undefined, { onTapLift: () => void taps.push(1) });
		h.down(1, 300, 300, SMALL);
		h.walk({ 1: { x: 300, y: 360 } }, 3);
		expect(h.top(), "premise: the finger panned").not.toBe(START_TOP);
		h.move(1, 300, 380, { rx: 45, ry: 45 });
		h.down(2, 700, 380, { rx: 32, ry: 32 });
		h.up(2);
		expect(taps, "the tap past the grown palm's reach reached the surface").toHaveLength(1);
		h.up(1);
	});

	it("a finger pans alone, grows to 45 px, rests and lifts; a second later the next 32 px finger taps, then scrolls on its first move", () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		const taps: number[] = [];
		const h = rig(undefined, { onTapLift: () => void taps.push(1) });
		h.down(1, 400, 300, SMALL);
		h.walk({ 1: { x: 400, y: 360 } }, 3);
		h.move(1, 400, 380, { rx: 45, ry: 45 });
		clock += 200;
		h.move(1, 400, 380, { rx: 45, ry: 45 });
		const frames = rafCallbacks.size;
		h.up(1);
		expect(rafCallbacks.size, "premise: no glide was started at the lift").toBe(frames);
		clock += 1000;
		vi.advanceTimersByTime(1000);
		vi.useRealTimers();
		h.down(1, 400, 300, { rx: 32, ry: 32 });
		h.up(1);
		expect(taps, "the next finger's tap reached the surface").toHaveLength(1);
		const rest = h.top();
		h.down(1, 400, 300, { rx: 32, ry: 32 });
		h.move(1, 400, 330);
		expect(h.top(), "the next finger's first move scrolled").not.toBe(rest);
		h.up(1);
	});
});

describe("bound 5: one recorder row per refused touch, with its size", () => {
	it("a palm landing: one row, radius 42 px", () => {
		const h = rig();
		h.down(1, 400, 300, PALM);
		h.walk({ 1: { x: 400, y: 400 } }, 5);
		h.up(1);
		const rows = [...notes("pointerdown"), ...notes("pointermove")].filter((n) => n.includes("PALM-SIZED"));
		expect(rows).toEqual(["touch PALM-SIZED: no pan, no pinch, radius 42 px"]);
	});

	it("a finger growing to a palm while it pans alone: one row, the pan goes on, radius 45 px", () => {
		const h = rig();
		h.down(1, 400, 300, SMALL);
		h.move(1, 400, 320, { rx: 45, ry: 45 });
		h.walk({ 1: { x: 400, y: 400 } }, 5);
		h.up(1);
		const rows = [...notes("pointerdown"), ...notes("pointermove")].filter((n) => n.includes("PALM-SIZED"));
		expect(rows).toEqual(["touch PALM-SIZED while panning alone: the pan goes on, radius 45 px"]);
	});

	it("pen near: a watched finger growing to a palm before parole: one row, radius 45 px", () => {
		const h = rig();
		h.hoverPen();
		h.down(1, 400, 300, { rx: 20, ry: 20 });
		h.move(1, 400, 305, { rx: 45, ry: 45 });
		h.walk({ 1: { x: 400, y: 400 } }, 5);
		h.up(1);
		const rows = [...notes("pointerdown"), ...notes("pointermove")].filter((n) => n.includes("PALM-SIZED"));
		expect(rows).toEqual(["touch PALM-SIZED before parole: no parole, no pan, radius 45 px"]);
	});
});

describe("where contact sizes are not honest, the size says nothing", () => {
	it("on an iPad a 21.5 x 42 contact scrolls as today", () => {
		vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 (iPad; CPU OS 17_0)", platform: "iPad", maxTouchPoints: 5 });
		const h = rig();
		h.down(1, 400, 300, PALM);
		h.move(1, 400, 330);
		expect(h.top(), "the first move scrolled").not.toBe(START_TOP);
		h.up(1);
	});
});

const WIDE: Size = { rx: 32, ry: 32 };
const PALM_84: Size = { rx: 42, ry: 42 };
const ANDROID = { userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel 8)", platform: "Linux armv8l", maxTouchPoints: 5 };
const claimed = (): number => notes("pointermove").filter((n) => n.endsWith("passed the tap limit: claimed")).length;

describe("bound 6: a full fingertip that lands on the pin is taken as a smaller finger is", () => {
	it("a 64 px finger on the pin, dragged past the tap limit, is the selection's: claimed once, pen-down sent, the page does not scroll", () => {
		const h = rig(onSelection);
		h.down(1, PIN.x, PIN.y, WIDE);
		h.walk({ 1: { x: PIN.x, y: PIN.y + 80 } }, 4);
		expect(h.top(), "the page did not scroll").toBe(START_TOP);
		expect(claimed(), "the selection claimed the finger at the tap limit").toBe(1);
		expect(h.downs(), "the surface got the pen-down").toBe(1);
		h.up(1);
	});

	it("a 64 px finger on the pin grows to 84 px in the wait, then moves past the tap limit: no claim, no scroll, one row", () => {
		const h = rig(onSelection);
		h.down(1, PIN.x, PIN.y, WIDE);
		h.move(1, PIN.x, PIN.y + 2, PALM_84);
		h.walk({ 1: { x: PIN.x, y: PIN.y + 80 } }, 4);
		h.up(1);
		expect(claimed(), "no claim").toBe(0);
		expect(h.downs(), "no pen-down reached the surface").toBe(0);
		expect(h.top(), "the page did not scroll").toBe(START_TOP);
		expect(notes("pointermove").filter((n) => n.includes("PALM-SIZED")), "one row").toEqual(["touch on the selection PALM-SIZED in the wait: no claim, no pan, 84 px across"]);
	});

	it("Android: a 64 px finger on the pin grows to 84 px in the wait, then moves past the tap limit: no claim, no scroll", () => {
		vi.stubGlobal("navigator", ANDROID);
		const h = rig(onSelection);
		h.down(1, PIN.x, PIN.y, WIDE);
		h.move(1, PIN.x, PIN.y + 2, PALM_84);
		h.walk({ 1: { x: PIN.x, y: PIN.y + 80 } }, 4);
		h.up(1);
		expect(claimed(), "no claim").toBe(0);
		expect(h.downs(), "no pen-down reached the surface").toBe(0);
		expect(h.top(), "the page did not scroll").toBe(START_TOP);
	});

	it("a 40 px finger on the selection's box grows to 84 px in the wait, then moves past the tap limit: no claim, no scroll", () => {
		const h = rig(onSelection);
		h.down(1, 400, 400, { rx: 20, ry: 20 });
		h.move(1, 400, 402, PALM_84);
		h.walk({ 1: { x: 400, y: 480 } }, 4);
		h.up(1);
		expect(claimed(), "no claim").toBe(0);
		expect(h.downs(), "no pen-down reached the surface").toBe(0);
		expect(h.top(), "the page did not scroll").toBe(START_TOP);
	});

	it("CONTROL: a 64 px finger on the pin grows to 76 px in the wait, then moves past the tap limit: claimed once, no scroll", () => {
		const h = rig(onSelection);
		h.down(1, PIN.x, PIN.y, WIDE);
		h.move(1, PIN.x, PIN.y + 2, { rx: 38, ry: 38 });
		h.walk({ 1: { x: PIN.x, y: PIN.y + 80 } }, 4);
		expect(claimed(), "claimed once").toBe(1);
		expect(h.downs(), "the surface got the pen-down").toBe(1);
		expect(h.top(), "the page did not scroll").toBe(START_TOP);
		h.up(1);
	});

	it.each([
		["desktop", null],
		["Android", ANDROID],
	] as const)("CONTROL %s: an 84 px touch on the pin is not the selection's: nothing claimed", (_name, nav) => {
		if (nav) vi.stubGlobal("navigator", nav);
		const h = rig(onSelection);
		h.down(1, PIN.x, PIN.y, PALM_84);
		h.walk({ 1: { x: PIN.x, y: PIN.y + 80 } }, 4);
		h.up(1);
		expect(claimed(), "no claim").toBe(0);
		expect(h.downs(), "no pen-down reached the surface").toBe(0);
	});

	it("CONTROL Android: an 84 px touch on the pin is refused at its down, so it never waits on the selection: its walk scrolls the page as today", () => {
		vi.stubGlobal("navigator", ANDROID);
		const h = rig(onSelection);
		h.down(1, PIN.x, PIN.y, PALM_84);
		h.walk({ 1: { x: PIN.x, y: PIN.y + 80 } }, 4);
		expect(h.top(), "the walk scrolled the page").not.toBe(START_TOP);
		h.up(1);
		expect(claimed(), "no claim").toBe(0);
		expect(h.downs(), "no pen-down reached the surface").toBe(0);
	});

	it("CONTROL Android: an 84 px touch on the pin that shrinks to 70 px and walks on is still not the selection's: its size at the down decides", () => {
		vi.stubGlobal("navigator", ANDROID);
		const h = rig(onSelection);
		h.down(1, PIN.x, PIN.y, PALM_84);
		h.move(1, PIN.x, PIN.y + 2, { rx: 35, ry: 35 });
		h.walk({ 1: { x: PIN.x, y: PIN.y + 80 } }, 4);
		h.up(1);
		expect(claimed(), "no claim").toBe(0);
		expect(h.downs(), "no pen-down reached the surface").toBe(0);
	});

	it("CONTROL: a 64 px finger on the selection's box scrolls as today: nothing claimed", () => {
		const h = rig(onSelection);
		h.down(1, 400, 400, WIDE);
		h.move(1, 400, 430);
		expect(h.top(), "the first move scrolled").not.toBe(START_TOP);
		h.up(1);
		expect(claimed(), "no claim").toBe(0);
		expect(h.downs(), "no pen-down reached the surface").toBe(0);
	});

	it("CONTROL: a 64 px finger on the pin, then a second finger inside the tap limit: nothing claimed, the pair pinches", () => {
		const h = rig(onSelection);
		h.down(1, PIN.x, PIN.y, WIDE);
		h.move(1, PIN.x, PIN.y + 4);
		h.down(2, 400, 560, { rx: 32, ry: 32 });
		h.walk({ 1: { x: PIN.x, y: 360 }, 2: { x: 400, y: 460 } });
		h.up(1);
		h.up(2);
		expect(claimed(), "no claim").toBe(0);
		expect(h.downs(), "no pen-down reached the surface").toBe(0);
		expect(h.pinches[0], "the pair pinched").toBe("start");
	});
});

describe("bound 7: a palm-sized touch on the pin takes neither", () => {
	it("pen away: an 84 px touch on the pin that rests 400 ms, then is dragged 80 px: no claim, no scroll", () => {
		const h = rig(onSelection);
		h.down(1, PIN.x, PIN.y, PALM_84);
		clock += 400;
		h.walk({ 1: { x: PIN.x, y: PIN.y + 80 } }, 4);
		h.up(1);
		expect(claimed(), "no claim").toBe(0);
		expect(h.top(), "the page did not move").toBe(START_TOP);
	});
});
