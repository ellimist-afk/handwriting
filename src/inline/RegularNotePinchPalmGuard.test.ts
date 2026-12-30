import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { InlinePenRouter, OWNERSHIP_TAIL_MS } from "./InlinePenRouter";
import { resetPenToolsForTest } from "./PenToolsMode";
import { fakeEl, installFakeWindow, penEvent, recorder } from "../../test/routerHarness";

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
});
afterEach(() => {
	for (const r of routers.splice(0)) r.dispose();
	vi.restoreAllMocks();
});

const START_TOP = 1000;
const FINGER = 24;

type Note = "regular" | "regular, pen only" | "canvas" | "pdf";

function guard(note: Note): object {
	if (note === "pdf") return {};
	if (note === "canvas") return { touchJoinsNoPinch: () => false };
	const penOnly = note === "regular, pen only";
	return { touchJoinsNoPinch: (penWithinTail: boolean) => penWithinTail || penOnly };
}

function pane(note: Note) {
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
			penLeaveEndsHoverHold: () => true,
			onPinch: (phase: string) => pinches.push(phase),
			...guard(note),
		} as never,
		() => 1
	);
	routers.push(router);
	const send = (type: string, pointerType: string, id: number, x: number, y: number, buttons: number, extra: Record<string, unknown> = {}) =>
		el.handlers.get(type)!({
			...penEvent(type, clock, { pointerId: id, pointerType, x, y, pressure: buttons && pointerType === "pen" ? 0.5 : 0, buttons, isPrimary: id === 1 }),
			width: FINGER,
			height: FINGER,
			...extra,
		} as unknown as Event);
	const writeAndLeave = (): number => {
		send("pointerdown", "pen", 9, 600, 200, 1);
		clock += 16;
		send("pointermove", "pen", 9, 620, 210, 1);
		clock += 16;
		send("pointerup", "pen", 9, 620, 210, 0);
		expect(rec.downs, "premise: the pen wrote").toBeGreaterThan(0);
		const lift = clock;
		clock += 4;
		send("pointerleave", "pen", 9, 620, 210, 0, { relatedTarget: null });
		return lift;
	};
	const at = new Map<number, { x: number; y: number }>();
	const down = (id: number, x: number, y: number) => {
		at.set(id, { x, y });
		send("pointerdown", "touch", id, x, y, 1);
	};
	const move = (id: number, x: number, y: number) => {
		clock += 8;
		at.set(id, { x, y });
		send("pointermove", "touch", id, x, y, 1);
	};
	const up = (id: number) => {
		clock += 8;
		const p = at.get(id)!;
		send("pointerup", "touch", id, p.x, p.y, 0);
	};
	const spread = () => {
		for (let i = 1; i <= 10; i++) {
			move(1, 400, 250 - i * 10);
			move(2, 400, 550 + i * 10);
		}
	};
	return { el, router, pinches, writeAndLeave, down, move, up, spread, top: () => el.scrollTop };
}

function pairAfterLift(note: Note, first: number, second: number, penPane: "same" | "other" = "same"): string[] {
	const fingers = pane(note);
	const pen = penPane === "same" ? fingers : pane(note);
	const lift = pen.writeAndLeave();
	clock = lift + first;
	fingers.down(1, 400, 250);
	clock = lift + second;
	fingers.down(2, 400, 550);
	fingers.spread();
	fingers.up(1);
	fingers.up(2);
	return fingers.pinches;
}

describe("a regular note's pinch passes the palm guard", () => {
	it("the tail is the router's ownership tail, 350 ms", () => {
		expect(OWNERSHIP_TAIL_MS).toBe(350);
	});

	const rows: [string, Note, number, number, "same" | "other", boolean][] = [
		["both land 260 ms after the lift, past the 250 ms gate", "regular", 260, 268, "same", false],
		["both land 300 ms after", "regular", 300, 308, "same", false],
		["both land 340 ms after", "regular", 340, 348, "same", false],
		["the first lands 300 ms after, the second 400 ms after: the first stays out of the pinch", "regular", 300, 400, "same", false],
		["the pen wrote in the other pane, both land 300 ms after: one hand", "regular", 300, 308, "other", false],
		["control: both land 350 ms after, the tail's end", "regular", 350, 358, "same", true],
		["control: both land 2 s after", "regular", 2000, 2008, "same", true],
		["control: an Infinite canvas note pinches 300 ms after, as today", "canvas", 300, 308, "same", true],
		["control: a PDF pinches 300 ms after, as today", "pdf", 300, 308, "same", true],
		["pen only on: both land 2 s after", "regular, pen only", 2000, 2008, "same", false],
	];
	it.each(rows)("%s", (_name, note, first, second, penPane, pinches) => {
		const phases = pairAfterLift(note, first, second, penPane);
		if (pinches) expect(phases[0], "the pair pinched").toBe("start");
		else expect(phases, "no pinch phase reached the page").toEqual([]);
	});

	it("pen only on, no pen at all: a pair on a regular note does not pinch", () => {
		const h = pane("regular, pen only");
		h.down(1, 400, 250);
		h.down(2, 400, 550);
		h.spread();
		expect(h.pinches).toEqual([]);
	});

	it("a held finger lifts; the next pair 500 ms after the pen's lift pinches", () => {
		const h = pane("regular");
		const lift = h.writeAndLeave();
		clock = lift + 300;
		h.down(1, 400, 250);
		h.up(1);
		clock = lift + 500;
		h.down(1, 400, 250);
		h.down(2, 400, 550);
		h.spread();
		expect(h.pinches[0]).toBe("start");
	});

	it("pan rules are as before: a finger landing 300 ms after the lift scrolls alone", () => {
		const h = pane("regular");
		const lift = h.writeAndLeave();
		clock = lift + 300;
		h.down(1, 400, 300);
		h.move(1, 400, 330);
		h.move(1, 400, 360);
		expect(h.top(), "the finger scrolled").not.toBe(START_TOP);
		h.up(1);
	});
});
