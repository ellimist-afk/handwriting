/**
 * A finger after a pen lift whose pen then left hover range: it pans on its first move, and every palm rule around
 * that holds. Times follow a recorded tablet: lift, a hover sample 36 ms later, the leave 45 ms after the lift, the
 * finger 251 ms after it. Real routers. Stubbed: callbacks, window, performance.now.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { InlinePenRouter } from "./InlinePenRouter";
import { resetPenToolsForTest } from "./PenToolsMode";
import { captureInlinePenTrace, clearInlinePenTrace } from "./InlinePenRouterTrace";
import { setDiagnosticsEnabled } from "../diag/DiagSwitch";
import * as GateModule from "../input/PalmGate";
import { PalmGate, paroleEarned } from "../input/PalmGate";
import { fakeEl, installFakeWindow, penEvent, recorder } from "../../test/routerHarness";

let clock = 1000;
let undo: () => void;
const routers: InlinePenRouter[] = [];
beforeAll(() => { undo = installFakeWindow(); });
afterAll(() => undo());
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
});

const FINGER = 20;
/** Another part of the app: an element the pane does not hold. */
const ELSEWHERE = { nodeType: 1 };

/** A note pane's router; `leaveEntry` false builds it with no leave entry in its callbacks, as the PDF's is. */
function pane(leaveEntry = true) {
	const el = fakeEl() as ReturnType<typeof fakeEl> & Record<string, unknown>;
	Object.assign(el, {
		clientWidth: 800, clientHeight: 600, scrollWidth: 100_000, scrollHeight: 100_000,
		scrollTo(o: { left: number; top: number }) { el.scrollLeft = o.left; el.scrollTop = o.top; },
	});
	el.scrollLeft = 5000;
	el.scrollTop = 5000;
	const rec = recorder();
	const router = new InlinePenRouter(el as unknown as HTMLElement, el as unknown as HTMLElement,
		{ ...rec.cb, fingerInk: () => false, penOff: () => false, ...(leaveEntry ? { penLeaveEndsHoverHold: () => true } : {}) } as never, () => 1);
	routers.push(router);
	router.setCanvasMomentumDisabled(true);
	const send = (type: string, pointerType: string, id: number, x: number, y: number, buttons: number, extra: Record<string, unknown> = {}) => {
		el.handlers.get(type)!({
			...penEvent(type, clock, { pointerId: id, pointerType, x, y, pressure: buttons ? 0.5 : 0, buttons }),
			...extra,
		} as unknown as PointerEvent);
	};
	/** One pen stroke; returns the lift time. */
	const write = (): number => {
		send("pointerdown", "pen", 9, 200, 200, 1);
		clock += 16;
		send("pointermove", "pen", 9, 220, 210, 1);
		clock += 16;
		send("pointerup", "pen", 9, 220, 210, 0);
		expect(rec.downs, "premise: the pen wrote").toBeGreaterThan(0);
		return clock;
	};
	const hover = () => send("pointermove", "pen", 9, 230, 215, 0);
	const leave = (to: unknown) => send("pointerleave", "pen", 9, 240, 220, 0, { relatedTarget: to });
	const size = (w: number, h = w) => ({ width: w, height: h });
	let fy = 400;
	const fingerDown = (w = FINGER, h = w) => {
		fy = 400;
		send("pointerdown", "touch", 21, 300, fy, 1, size(w, h));
	};
	const fingerMove = (dy: number, w = FINGER, h = w) => {
		fy -= dy;
		send("pointermove", "touch", 21, 300, fy, 1, size(w, h));
	};
	const fingerUp = (w = FINGER, h = w) => send("pointerup", "touch", 21, 300, fy, 0, size(w, h));
	const top = () => el.scrollTop as number;
	const swallowed = (id: number) => (router as unknown as { swallowedTouches: Set<number> }).swallowedTouches.has(id);
	return { el, router, rec, send, write, hover, leave, fingerDown, fingerMove, fingerUp, top, swallowed };
}

/** The record's rows: pen lift, hover +36, leave +45 (to `to`), then the clock at lift + `fingerAt`. */
function liftHoverLeave(p: ReturnType<typeof pane>, fingerAt: number, to: unknown = null): number {
	const lift = p.write();
	clock = lift + 36;
	p.hover();
	clock = lift + 45;
	p.leave(to);
	clock = lift + fingerAt;
	return lift;
}

/** Lands the finger, makes one move of `dy` px 16 ms later; whether it was held and whether that move panned. */
function landAndMove(p: ReturnType<typeof pane>, dy: number, w = FINGER) {
	const blockedBefore = p.router.palmsBlocked;
	p.fingerDown(w);
	const held = p.router.palmsBlocked > blockedBefore;
	const before = p.top();
	clock += 16;
	p.fingerMove(dy, w);
	return { held, pannedOnFirstMove: p.top() !== before };
}

const notes = (type: string): string[] =>
	captureInlinePenTrace({}).events.filter((r) => r.type === type).map((r) => r.note);

describe("a finger 251 ms after a pen lift, the pen out of range since +45 ms", () => {
	it("premise: a finger 600 ms after a lift with no hover pans on its first move", () => {
		const p = pane();
		const lift = p.write();
		clock = lift + 600;
		const got = landAndMove(p, 12);
		expect(got.held).toBe(false);
		expect(got.pannedOnFirstMove).toBe(true);
	});

	it("fast start: kept at landing, pans on its first move", () => {
		const p = pane();
		liftHoverLeave(p, 251);
		const got = landAndMove(p, 12);
		expect.soft(got.held, "the finger was held as a palm at landing").toBe(false);
		expect.soft(got.pannedOnFirstMove, "the page did not move on the first move").toBe(true);
	});

	it("slow start, under 18 px in 400 ms: kept at landing, pans on its first move", () => {
		const p = pane();
		liftHoverLeave(p, 251);
		const got = landAndMove(p, 10);
		const at = p.top();
		for (let i = 0; i < 7; i++) {
			clock += 50;
			p.fingerMove(1);
		}
		expect.soft(got.held, "the finger was held as a palm at landing").toBe(false);
		expect.soft(got.pannedOnFirstMove, "the page did not move on the first move").toBe(true);
		expect.soft(p.top(), "the page did not follow the slow moves").not.toBe(at);
	});

	it("a 64 px contact: kept at landing, pans on its first move", () => {
		const p = pane();
		liftHoverLeave(p, 251);
		const got = landAndMove(p, 12, 64);
		expect.soft(got.held, "the contact was held as a palm at landing").toBe(false);
		expect.soft(got.pannedOnFirstMove, "the page did not move on the first move").toBe(true);
	});
});

describe("the palm rules around it hold", () => {
	it("a finger 200 ms after the lift, the pen out of range: held, still after its first move", () => {
		const p = pane();
		liftHoverLeave(p, 200);
		const got = landAndMove(p, 12);
		expect(got.held).toBe(true);
		expect(got.pannedOnFirstMove).toBe(false);
	});

	it("no leave: a finger 251 ms after the lift is held", () => {
		const p = pane();
		const lift = p.write();
		clock = lift + 36;
		p.hover();
		clock = lift + 251;
		const got = landAndMove(p, 12);
		expect(got.held).toBe(true);
		expect(got.pannedOnFirstMove).toBe(false);
	});

	it("a router with no leave entry: the leave changes nothing, a finger 251 ms after the lift is held", () => {
		const p = pane(false);
		liftHoverLeave(p, 251);
		const got = landAndMove(p, 12);
		expect(got.held).toBe(true);
		expect(got.pannedOnFirstMove).toBe(false);
		expect(notes("pointerleave").join(" | "), "the leave row names no hold ended").not.toMatch(/hover hold ended/);
	});

	it("the pen back in range after the leave, before the finger: held", () => {
		const p = pane();
		const lift = liftHoverLeave(p, 150);
		p.hover();
		clock = lift + 251;
		const got = landAndMove(p, 12);
		expect(got.held).toBe(true);
		expect(got.pannedOnFirstMove).toBe(false);
	});

	it("a leave onto another part of the app, or onto the pane's own element: held", () => {
		for (const to of [ELSEWHERE, "pane"]) {
			const p = pane();
			liftHoverLeave(p, 251, to === "pane" ? p.el : to);
			const got = landAndMove(p, 12);
			expect(got.held, `leave onto ${to === "pane" ? "the pane" : "another element"}`).toBe(true);
			expect(got.pannedOnFirstMove).toBe(false);
		}
	});

	it("a leave during a stroke: the hover hold from before the stroke still holds a finger after the lift", () => {
		const p = pane();
		const t0 = clock;
		p.hover();
		clock = t0 + 10;
		p.send("pointerdown", "pen", 9, 200, 200, 1);
		clock = t0 + 15;
		p.send("pointermove", "pen", 9, 220, 210, 1);
		clock = t0 + 20;
		p.send("pointerleave", "pen", 9, 220, 210, 1, { relatedTarget: null });
		clock = t0 + 30;
		p.send("pointerup", "pen", 9, 220, 210, 0);
		clock = t0 + 30 + 252;
		const got = landAndMove(p, 12);
		expect(got.held, "past the lift tail, inside the hover hold").toBe(true);
		expect(got.pannedOnFirstMove).toBe(false);
	});

	it("a resting touch under hover never pans", () => {
		const p = pane();
		p.hover();
		clock += 50;
		p.fingerDown();
		expect(p.router.palmsBlocked).toBe(1);
		const at = p.top();
		for (let i = 0; i < 20; i++) {
			clock += 50;
			p.fingerMove(1);
		}
		p.fingerUp();
		expect(p.top()).toBe(at);
	});

	it("a leave never frees a blocked touch: a fingertip stays swallowed, a 64 px contact never pans", () => {
		for (const w of [FINGER, 64]) {
			const p = pane();
			p.hover();
			clock += 50;
			p.fingerDown(w);
			expect(p.swallowed(21), `${w} px: premise: held under hover`).toBe(true);
			clock += 30;
			p.leave(null);
			expect(p.swallowed(21), `${w} px: still held after the leave`).toBe(true);
			const at = p.top();
			const step = w === 64 ? 12 : 2;
			for (let i = 0; i < 6; i++) {
				clock += 16;
				p.fingerMove(step, w);
			}
			expect(p.top(), `${w} px: the page stayed`).toBe(at);
		}
	});

	it("a pen landing ends the pan", () => {
		const p = pane();
		liftHoverLeave(p, 251);
		p.fingerDown();
		for (let i = 0; i < 3; i++) {
			clock += 16;
			p.fingerMove(12);
		}
		clock += 16;
		p.send("pointerdown", "pen", 9, 500, 300, 1);
		const at = p.top();
		for (let i = 0; i < 3; i++) {
			clock += 16;
			p.fingerMove(12);
		}
		expect(p.top(), "the page stopped when the pen landed").toBe(at);
	});

	it("a leave from one pane ends that pane's hold only: a hover in another pane still holds a finger", () => {
		const a = pane();
		const b = pane();
		b.hover();
		clock += 10;
		a.leave(null);
		clock += 90;
		const got = landAndMove(a, 12);
		expect(got.held).toBe(true);
		expect(got.pannedOnFirstMove).toBe(false);
	});
});

describe("the record rows", () => {
	it("a held touch's row carries its contact size", () => {
		const p = pane();
		p.hover();
		clock += 50;
		p.fingerDown(64, 40);
		const row = notes("pointerdown").find((n) => n.includes("PALM-BLOCKED")) ?? "(no PALM-BLOCKED row)";
		expect(row).toMatch(/contact 64x40 px/);
	});

	it("a held touch's end row: its travel and why parole was refused", () => {
		const p = pane();
		p.hover();
		clock += 50;
		p.fingerDown();
		for (let i = 0; i < 5; i++) {
			clock += 100;
			p.fingerMove(2);
		}
		p.fingerUp();
		const big = pane();
		big.hover();
		clock += 50;
		big.send("pointerdown", "touch", 31, 300, 400, 1, { width: 64, height: 64 });
		// A wide touch landing alone that travels within 50 ms earns its pan; this one travels later and stays held.
		clock += 80;
		big.send("pointermove", "touch", 31, 300, 370, 1, { width: 64, height: 64 });
		clock += 16;
		big.send("pointerup", "touch", 31, 300, 370, 0, { width: 64, height: 64 });
		const ends = notes("pointerup").filter((n) => n.includes("PALM-BLOCKED"));
		expect(ends.find((n) => /travel 10 px/.test(n)) ?? ends.join(" | "), "the fingertip's end row").toMatch(/parole refused: .*travel 10 px under 18/);
		expect(ends.find((n) => /travel 30 px/.test(n)) ?? ends.join(" | "), "the 64 px contact's end row").toMatch(/parole refused: .*contact 64 px over 50/);
	});

	it("the leave row says where the pen went", () => {
		const p = pane();
		p.hover();
		p.leave(null);
		p.hover();
		p.leave(ELSEWHERE);
		p.hover();
		// A real pane element is a node; the harness fake has no nodeType until given one.
		Object.assign(p.el, { nodeType: 1 });
		p.leave(p.el);
		const rows = notes("pointerleave");
		expect(rows[0]).toMatch(/went: no element \(out of range\)/);
		expect(rows[1]).toMatch(/went: another part of the app/);
		expect(rows[2]).toMatch(/went: inside the pane/);
	});
});

describe("the gate", () => {
	type Gate = PalmGate & { penLeftRange?: () => void };
	it("a leave ends the hover hold; the lift tail stays; a hover sample arms it again", () => {
		const g = new PalmGate() as Gate;
		g.penHoverSeen(1000);
		g.penLeftRange?.();
		expect.soft(g.blocksNewTouch(1100), "hover hold ended by the leave").toBe(false);
		g.penHoverSeen(1200);
		expect(g.blocksNewTouch(1300), "a hover sample arms it again").toBe(true);
		g.penStrokeStarted();
		g.penStrokeEnded(2000);
		g.penLeftRange?.();
		expect(g.blocksNewTouch(2200), "the lift tail stays after a leave").toBe(true);
		expect(g.blocksNewTouch(2251), "the tail ends at 250 ms").toBe(false);
	});

	it("why parole was refused: no reason exactly when parole is earned", () => {
		const refusals = (GateModule as unknown as { paroleRefusals?: (g: Parameters<typeof paroleEarned>[0]) => string[] }).paroleRefusals;
		expect(typeof refusals, "paroleRefusals is exported").toBe("function");
		for (const travelPx of [0, 17, 18, 40])
			for (const sinceDownMs of [0, 400, 401])
				for (const penStrokeActive of [false, true])
					for (const contactPx of [0, 50, 51])
						for (const penContactOverlapped of [false, true]) {
							const g = { travelPx, sinceDownMs, penStrokeActive, contactPx, penContactOverlapped };
							expect(refusals!(g).length === 0, JSON.stringify(g)).toBe(paroleEarned(g));
						}
	});
});

describe("a note and a PDF side by side: a leave on the note changes nothing on the PDF pane", () => {
	it("hover only: a finger on the PDF pane 100 ms after the hover is held, as at base", () => {
		const note = pane();
		const pdf = pane(false);
		note.hover();
		clock += 10;
		note.leave(null);
		clock += 90;
		const got = landAndMove(pdf, 12);
		expect(got.held, "held by the note's hover hold, as at base").toBe(true);
		expect(got.pannedOnFirstMove).toBe(false);
	});

	it("record times: a finger on the PDF pane 251 ms after the note's lift is held, as at base", () => {
		const note = pane();
		const pdf = pane(false);
		liftHoverLeave(note, 251);
		const got = landAndMove(pdf, 12);
		expect(got.held, "held by the note's hover hold, as at base").toBe(true);
		expect(got.pannedOnFirstMove).toBe(false);
	});

	it("a second note pane follows the row: the same finger there pans on its first move", () => {
		const note = pane();
		const other = pane();
		liftHoverLeave(note, 251);
		const got = landAndMove(other, 12);
		expect.soft(got.held, "the finger was held as a palm at landing").toBe(false);
		expect.soft(got.pannedOnFirstMove, "the page did not move on the first move").toBe(true);
	});

	it("the PDF pane's hold ends 300 ms after the note's last hover, as at base", () => {
		const note = pane();
		const pdf = pane(false);
		liftHoverLeave(note, 36 + 300);
		const got = landAndMove(pdf, 12);
		expect(got.held).toBe(false);
		expect(got.pannedOnFirstMove).toBe(true);
	});
});
