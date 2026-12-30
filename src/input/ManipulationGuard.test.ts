import { describe, expect, it } from "vitest";
import { ManipulationGuard } from "./ManipulationGuard";
import { PAROLE_DIST_PX, PAROLE_MAX_CONTACT_PX, paroleEarned } from "./PalmGate";

describe("ManipulationGuard — standing guard for cold pen contacts", () => {
	it("rests ARMED: touch-action none before any pen has ever been seen", () => {
		const g = new ManipulationGuard();
		expect(g.current).toBe("armed");
		expect(g.penSignal().touchAction).toBe("none");
	});

	it("a cold pen contact after long idle meets an armed guard", () => {
		const g = new ManipulationGuard();
		const d = g.penSignal();
		expect(d.touchAction).toBe("none");
		expect(g.current).toBe("armed");
	});

	it("first finger while armed gets the assist but does NOT drop the guard (v0.12.12)", () => {
		const g = new ManipulationGuard();
		const d = g.touchStart();
		expect(d.touchAction).toBe("none");
		expect(d.assistThisGesture).toBe(true);
		expect(g.current).toBe("armed-assist");
	});

	it("THE COLD-SLAM FIX: palm grazes first, pen strikes mid-gesture — guard never dropped", () => {
		const g = new ManipulationGuard();
		const palm = g.touchStart();
		expect(palm.touchAction).toBe("none");
		const pen = g.penSignal();
		expect(pen.touchAction).toBe("none");
		expect(g.current).toBe("armed");
		const lift = g.touchEnd(false);
		expect(lift.touchAction).toBe("none");
		expect(lift.scheduleRearm).toBe(false);
		expect(g.current).toBe("armed");
	});

	it("a tap (or resting palm) that lifts without panning never opens the window", () => {
		const g = new ManipulationGuard();
		g.touchStart();
		const d = g.touchEnd(false);
		expect(d.touchAction).toBe("none");
		expect(d.scheduleRearm).toBe(false);
		expect(g.current).toBe("armed");
	});

	it("a real finger pan opens the window only when the last finger LIFTS", () => {
		const g = new ManipulationGuard();
		const start = g.touchStart();
		expect(start.touchAction).toBe("none");
		const d = g.touchEnd(true);
		expect(d.touchAction).toBe("");
		expect(d.scheduleRearm).toBe(true);
		expect(g.current).toBe("touch-linger");
	});

	it("subsequent finger gestures inside the window are native (no assist)", () => {
		const g = new ManipulationGuard();
		g.touchStart();
		g.touchEnd(true);
		const d = g.touchStart();
		expect(d.assistThisGesture).toBe(false);
		expect(d.touchAction).toBe("");
		expect(d.cancelRearm).toBe(true);
		expect(g.current).toBe("touch-open");
	});

	it("a second simultaneous finger never gets its own assist", () => {
		const g = new ManipulationGuard();
		expect(g.touchStart().assistThisGesture).toBe(true);
		expect(g.touchStart().assistThisGesture).toBe(false);
	});

	it("multi-finger: nothing changes until the LAST finger lifts", () => {
		const g = new ManipulationGuard();
		g.touchStart();
		g.touchStart();
		const first = g.touchEnd(true);
		expect(first.scheduleRearm).toBe(false);
		expect(first.touchAction).toBe("none");
		const last = g.touchEnd(true);
		expect(last.scheduleRearm).toBe(true);
		expect(last.touchAction).toBe("");
		expect(g.current).toBe("touch-linger");
	});

	it("the re-arm timer restores none", () => {
		const g = new ManipulationGuard();
		g.touchStart();
		g.touchEnd(true);
		const d = g.rearm();
		expect(d.touchAction).toBe("none");
		expect(g.current).toBe("armed");
	});

	it("a stale re-arm fire is a no-op outside the linger state", () => {
		const g = new ManipulationGuard();
		g.touchStart();
		const d = g.rearm();
		expect(g.current).toBe("armed-assist");
		expect(d.touchAction).toBe("none");
	});

	it("pen hover during the linger re-arms instantly and cancels the timer", () => {
		const g = new ManipulationGuard();
		g.touchStart();
		g.touchEnd(true);
		const d = g.penSignal();
		expect(d.touchAction).toBe("none");
		expect(d.cancelRearm).toBe(true);
		expect(g.current).toBe("armed");
	});

	it("pen signal inside the native window arms (palm gate owns the touches by then)", () => {
		const g = new ManipulationGuard();
		g.touchStart();
		g.touchEnd(true);
		g.touchStart();
		const d = g.penSignal();
		expect(d.touchAction).toBe("none");
		expect(g.current).toBe("armed");
	});

	it("native-window gesture opens the linger again on lift even without assist", () => {
		const g = new ManipulationGuard();
		g.touchStart();
		g.touchEnd(true);
		g.touchStart();
		const d = g.touchEnd(false);
		expect(d.touchAction).toBe("");
		expect(d.scheduleRearm).toBe(true);
		expect(g.current).toBe("touch-linger");
	});

	it("hover-first flow stays armed end to end", () => {
		const g = new ManipulationGuard();
		g.penSignal();
		g.penSignal();
		const down = g.penSignal();
		expect(down.touchAction).toBe("none");
	});
});

describe("paroleEarned — blocked contacts that move like a swipe (v0.13.3)", () => {
	it("a swallowed contact that travels fast earns parole", () => {
		expect(paroleEarned({ travelPx: 30, sinceDownMs: 120, penStrokeActive: false })).toBe(true);
	});

	it("a resting palm never earns parole", () => {
		expect(paroleEarned({ travelPx: 6, sinceDownMs: 350, penStrokeActive: false })).toBe(false);
	});

	it("slow later drift stays palm — the window closes", () => {
		expect(paroleEarned({ travelPx: 40, sinceDownMs: 800, penStrokeActive: false })).toBe(false);
	});

	it("nothing earns parole while a stroke is active", () => {
		expect(paroleEarned({ travelPx: 100, sinceDownMs: 50, penStrokeActive: true })).toBe(false);
	});

	it("threshold is exact", () => {
		expect(paroleEarned({ travelPx: PAROLE_DIST_PX, sinceDownMs: 100, penStrokeActive: false })).toBe(true);
		expect(paroleEarned({ travelPx: PAROLE_DIST_PX - 1, sinceDownMs: 100, penStrokeActive: false })).toBe(false);
	});

	it("a palm-sized contact never earns parole, however it moves (geometry veto)", () => {
		expect(
			paroleEarned({
				travelPx: 200,
				sinceDownMs: 100,
				penStrokeActive: false,
				contactPx: PAROLE_MAX_CONTACT_PX + 1,
			})
		).toBe(false);
	});

	it("a contact that landed mid-stroke stays palm after the nib lifts (eraser scrub)", () => {
		expect(
			paroleEarned({
				travelPx: 60,
				sinceDownMs: 90,
				penStrokeActive: false,
				contactPx: 12,
				penContactOverlapped: true,
			})
		).toBe(false);
	});

	it("a contact the pen landed ON TOP OF stays palm after the nib lifts", () => {
		expect(
			paroleEarned({ travelPx: 100, sinceDownMs: 50, penStrokeActive: false, penContactOverlapped: true })
		).toBe(false);
	});

	it("a contact the pen never overlapped is still judged by motion (pen→scroll feel unchanged)", () => {
		expect(
			paroleEarned({ travelPx: 30, sinceDownMs: 120, penStrokeActive: false, penContactOverlapped: false })
		).toBe(true);
	});

	it("a fingertip-sized or size-unknown contact is judged by motion", () => {
		expect(
			paroleEarned({ travelPx: 30, sinceDownMs: 100, penStrokeActive: false, contactPx: 32 })
		).toBe(true);
		expect(
			paroleEarned({ travelPx: 30, sinceDownMs: 100, penStrokeActive: false, contactPx: 1 })
		).toBe(true);
	});
});

describe("a surface built without the native window (the PDF viewer)", () => {
	it("a finger pan's last lift leaves the guard armed: no linger, no re-arm", () => {
		const g = new ManipulationGuard(false);
		g.touchStart();
		const d = g.touchEnd(true);
		expect(d.touchAction).toBe("none");
		expect(d.scheduleRearm).toBe(false);
		expect(g.current).toBe("armed");
	});

	it("the next finger straight after a pan is carried by the assist again", () => {
		const g = new ManipulationGuard(false);
		g.touchStart();
		g.touchEnd(true);
		const d = g.touchStart();
		expect(d.assistThisGesture).toBe(true);
		expect(d.touchAction).toBe("none");
		expect(d.cancelRearm).toBe(false);
		expect(g.current).toBe("armed-assist");
	});

	it("multi-finger: the last lift of a pan still leaves the guard armed", () => {
		const g = new ManipulationGuard(false);
		g.touchStart();
		g.touchStart();
		expect(g.touchEnd(true).touchAction).toBe("none");
		const last = g.touchEnd(true);
		expect(last.touchAction).toBe("none");
		expect(last.scheduleRearm).toBe(false);
		expect(g.current).toBe("armed");
	});

	it("a tap still leaves the guard armed, as on a note", () => {
		const g = new ManipulationGuard(false);
		g.touchStart();
		const d = g.touchEnd(false);
		expect(d.touchAction).toBe("none");
		expect(d.scheduleRearm).toBe(false);
		expect(g.current).toBe("armed");
	});
});

describe("pinchStart", () => {
	it("takes the surface back when the native window is open", () => {
		const g = new ManipulationGuard();
		g.touchStart();
		g.touchEnd(true);
		g.touchStart();
		expect(g.pinchStart().touchAction).toBe("none");
	});

	it("cancels a pending re-arm so the timer cannot reopen mid-pinch", () => {
		const g = new ManipulationGuard();
		g.touchStart();
		g.touchEnd(true);
		expect(g.pinchStart().cancelRearm).toBe(true);
	});

	it("leaves the guard armed once both fingers lift", () => {
		const g = new ManipulationGuard();
		g.touchStart();
		g.touchStart();
		g.pinchStart();
		g.touchEnd(false);
		expect(g.touchEnd(false).touchAction).toBe("none");
	});
});
