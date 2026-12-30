import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fedTimestamps, harness, installFakeWindow, penEvent } from "../../test/routerHarness";
import { captureInlinePenTrace, clearInlinePenTrace } from "./InlinePenRouterTrace";
import { RAW_LIFT_WAIT_MS } from "./InkFeedHeld";
import { setDiagnosticsEnabled } from "../diag/DiagSwitch";

let uninstallWindow: () => void = () => {};
beforeAll(() => {
	uninstallWindow = installFakeWindow();
});
afterAll(() => {
	uninstallWindow();
});

const STALL = Array.from({ length: 32 }, (_, i) => 1003 + 13 * i);

let h: ReturnType<typeof harness>;
let clock = 0;
beforeEach(() => {
	h = harness();
	clock = 0;
	vi.spyOn(performance, "now").mockImplementation(() => clock);
});
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});
const fakeTimers = () => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
const rawLift = (contactTs: number, liftTs: number) =>
	penEvent("pointerrawupdate", liftTs, {
		pressure: 0,
		buttons: 0,
		coalescedSamples: [
			{ t: contactTs, x: 100, y: 100, pressure: 0.4 },
			{ t: liftTs, x: 100, y: 100, pressure: 0 },
		],
	});
const moveLift = (stamps: readonly number[], liftTs: number) => {
	const hover = { pressure: 0, buttons: 0 };
	const ev = penEvent("pointermove", liftTs, hover);
	ev.getCoalescedEvents = () => [
		...stamps.map((t, i) => penEvent("pointermove", t, { x: 100 + i, y: 100 + (i % 2) * 30 })),
		penEvent("pointermove", liftTs, hover),
	];
	return ev;
};
const at = (t: number, ev: PointerEvent) => {
	clock = t;
	h.fire(ev);
};
const downAt = (ts: number, claimedAt: number) => at(claimedAt, penEvent("pointerdown", ts));

describe("A: samples the page received are fed after a late claim", () => {
	it("A0 a down claimed at its own stamp: the first raw feeds at once (no later sample can predate the listener; the fixture clock only, a real page claims after the down's stamp: A8)", () => {
		downAt(100, 100);
		h.fire(penEvent("pointerrawupdate", 108, { coalesced: [104, 108] }));
		expect(fedTimestamps(h.rec.rawCalls)).toEqual([104, 108]);
	});

	it("A1 stroke 489's shape: claimed 426 ms late, the first raw starts 200 ms late, the move after it carries the stall; every sample inks once, in order", () => {
		downAt(1000, 1426);
		h.fire(penEvent("pointerrawupdate", 1406, { coalesced: STALL.filter((t) => t >= 1200) }));
		h.fire(penEvent("pointermove", 1406, { coalesced: STALL }));
		h.fire(penEvent("pointerrawupdate", 1419, { coalesced: [1419] }));
		h.fire(penEvent("pointermove", 1419, { coalesced: [1419] }));
		h.fire(penEvent("pointerrawupdate", 1432, { coalesced: [1432] }));
		h.fire(penEvent("pointermove", 1432, { coalesced: [1432] }));
		h.fire(penEvent("pointerup", 1440, { pressure: 0, buttons: 0 }));
		expect(fedTimestamps(h.rec.rawCalls)).toEqual([...STALL, 1419, 1432]);
		expect(h.rec.ups).toBe(1);
	});

	it("A2 a late claim's first raw that leaves a gap waits for the next move, then raw carries the stroke (the hold costs one move, loses nothing)", () => {
		downAt(100, 106);
		h.fire(penEvent("pointerrawupdate", 108, { coalesced: [104, 108] }));
		expect(fedTimestamps(h.rec.rawCalls), "held until the move").toEqual([]);
		h.fire(penEvent("pointermove", 108, { coalesced: [104, 108] }));
		expect(fedTimestamps(h.rec.rawCalls)).toEqual([104, 108]);
		expect(h.rec.moveCounts, "the move counter counts the move's own list").toEqual([2]);
		h.fire(penEvent("pointerrawupdate", 112, { coalesced: [112] }));
		h.fire(penEvent("pointermove", 116, { coalesced: [112, 116] }));
		expect(fedTimestamps(h.rec.rawCalls), "moves count only, once raw carries").toEqual([104, 108, 112]);
	});

	it("A3 miss: a waiting raw lost at a pen-up with no move between", () => {
		downAt(1000, 1226);
		h.fire(penEvent("pointerrawupdate", 1223, { coalesced: [1210, 1223] }));
		h.fire(penEvent("pointerup", 1230, { pressure: 0, buttons: 0 }));
		expect(fedTimestamps(h.rec.rawCalls)).toEqual([1210, 1223]);
		expect(h.rec.ups).toBe(1);
	});

	it("A4 miss: a waiting raw lost or put after the lift's own samples at a lift on the raw stream, and no move at all: the stroke waits for the move, then ends RAW_LIFT_WAIT_MS after the lift with what it has, in order, one up", () => {
		fakeTimers();
		downAt(1000, 1226);
		at(1228, penEvent("pointerrawupdate", 1223, { coalesced: [1210, 1223] }));
		at(1241, rawLift(1231, 1240));
		expect({ fed: fedTimestamps(h.rec.rawCalls), ups: h.rec.ups }, "the lift waits for the first move").toEqual({ fed: [], ups: 0 });
		vi.advanceTimersByTime(RAW_LIFT_WAIT_MS - 1);
		expect(h.rec.ups, "still waiting 1 ms before the bound").toBe(0);
		vi.advanceTimersByTime(1);
		expect({ fed: fedTimestamps(h.rec.rawCalls), ups: h.rec.ups }).toEqual({ fed: [1210, 1223, 1231], ups: 1 });
		expect(h.router.isStroking).toBe(false);
	});

	it("A5 miss: a waiting raw lost when a window blur commits the stroke", () => {
		downAt(1000, 1226);
		h.fire(penEvent("pointerrawupdate", 1223, { coalesced: [1210, 1223] }));
		expect(h.router.finishActiveStroke()).toBe(true);
		expect(fedTimestamps(h.rec.rawCalls)).toEqual([1210, 1223]);
		expect(h.rec.ups).toBe(1);
	});

	it("A6 raws and no move at all: no count flushes them; every raw inks by the pen-up, in order, each stamp once (a host with no moves inks at pen-up)", () => {
		downAt(1000, 1226);
		const ts = Array.from({ length: 12 }, (_, i) => 1200 + 4 * i);
		for (const t of ts) h.fire(penEvent("pointerrawupdate", t, { coalesced: [t - 2, t] }));
		expect(fedTimestamps(h.rec.rawCalls), "held: no move yet").toEqual([]);
		let fedAtUp: number[] | null = null;
		h.rec.cb.onPenUp = () => {
			fedAtUp = fedTimestamps(h.rec.rawCalls);
		};
		h.fire(penEvent("pointerup", 1250, { pressure: 0, buttons: 0 }));
		expect(fedAtUp).toEqual(ts.flatMap((t) => [t - 2, t]));
	});

	it.each([
		["pointercancel", (t: number) => h.fire(penEvent("pointercancel", t, { pressure: 0, buttons: 0 }))],
		["lostpointercapture", (t: number) => h.fire(penEvent("lostpointercapture", t, { pressure: 0, buttons: 0 }))],
	])("A11 a waiting raw inks when a %s ends the stroke (each stroke end is a cell: pen-up A3, a raw lift and no move A4, commit A5, the lift paths L)", (_name, end) => {
		downAt(1000, 1226);
		h.fire(penEvent("pointerrawupdate", 1223, { coalesced: [1210, 1223] }));
		end(1230);
		expect(fedTimestamps(h.rec.rawCalls)).toEqual([1210, 1223]);
		expect(h.router.isStroking).toBe(false);
	});

	it.each([
		["pen-up", false, "pointerup): 2 raw(s)"],
		["a raw lift, then no move in time", true, `no move ${RAW_LIFT_WAIT_MS} ms after the lift): 3 raw(s)`],
	])("A12 a stroke that ends (%s) with raws held and no move leaves one pen trace line with the count; a stroke whose move released them leaves none", (_name, silent, said) => {
		fakeTimers();
		setDiagnosticsEnabled(true);
		clearInlinePenTrace();
		try {
			const rows = () => captureInlinePenTrace({}).events.filter((ev) => ev.type === "held-raw").map((ev) => ev.note);
			const end = (t: number) => {
				if (silent) {
					h.fire(rawLift(t, t + 9));
					vi.advanceTimersByTime(RAW_LIFT_WAIT_MS);
				} else {
					h.fire(penEvent("pointerup", t, { pressure: 0, buttons: 0 }));
				}
			};
			downAt(1000, 1226);
			h.fire(penEvent("pointerrawupdate", 1219, { coalesced: [1210, 1219] }));
			h.fire(penEvent("pointerrawupdate", 1223, { coalesced: [1223] }));
			end(1231);
			expect(rows()).toEqual([`held raw at stroke end (${said}, no move after them`]);
			expect(h.router.isStroking).toBe(false);
			downAt(2000, 2226);
			h.fire(penEvent("pointerrawupdate", 2223, { coalesced: [2210, 2223] }));
			h.fire(penEvent("pointermove", 2224, { coalesced: [2003, 2224] }));
			end(2231);
			expect(rows(), "a move released the second stroke's raw: no second line").toHaveLength(1);
			expect(h.rec.ups).toBe(2);
		} finally {
			setDiagnosticsEnabled(false);
			clearInlinePenTrace();
		}
	});

	it("A13 a first move that ends in hover releases the held raw: no held-raw line, a move came (the move's own line says it released them)", () => {
		setDiagnosticsEnabled(true);
		clearInlinePenTrace();
		try {
			downAt(1000, 1226);
			at(1228, penEvent("pointerrawupdate", 1223, { coalesced: [1210, 1223] }));
			at(1241, moveLift([1003, 1016, 1223, 1231], 1240));
			expect({ fed: fedTimestamps(h.rec.rawCalls), ups: h.rec.ups }).toEqual({ fed: [1003, 1016, 1210, 1223, 1231], ups: 1 });
			const notes = captureInlinePenTrace({}).events.map((ev) => `${ev.type}: ${ev.note}`);
			expect(notes.filter((n) => n.startsWith("held-raw:")), "a move came after the raw").toEqual([]);
			expect(notes).toContain("pointermove: held raw released by this move: 1 raw(s) merged, the move ends in a lift");
		} finally {
			setDiagnosticsEnabled(false);
			clearInlinePenTrace();
		}
	});

	it("A14 move first, the claim after its newest sample, then a raw: the first raw waits for the next move; every sample once, in order (A9's late twin)", () => {
		downAt(1000, 1226);
		at(1227, penEvent("pointermove", 1016, { coalesced: [1003, 1016] }));
		at(1229, penEvent("pointerrawupdate", 1228, { coalesced: [1223, 1228] }));
		expect(fedTimestamps(h.rec.rawCalls), "held: the move fed to 1016, the claim is 1226").toEqual([1003, 1016]);
		at(1240, penEvent("pointermove", 1235, { coalesced: [1210, 1223, 1228, 1235] }));
		expect(fedTimestamps(h.rec.rawCalls)).toEqual([1003, 1016, 1210, 1223, 1228, 1235]);
	});

	it("A7 miss: the releasing move lacks a held raw's sample; it is merged in stamp order, not lost", () => {
		downAt(1000, 1300);
		h.fire(penEvent("pointerrawupdate", 1223, { coalesced: [1210, 1223] }));
		h.fire(penEvent("pointermove", 1230, { coalesced: [1215, 1230] }));
		expect(fedTimestamps(h.rec.rawCalls)).toEqual([1210, 1215, 1223, 1230]);
	});

	it.each([0.5, 2, 4])(
		"A8 a prompt claim %s ms after the down (a real page always claims after the down's stamp), raw first: the first raw waits for the first move, the same samples ink at it, in order",
		(lag) => {
			downAt(100, 100 + lag);
			h.fire(penEvent("pointerrawupdate", 104, { coalesced: [104] }));
			expect(fedTimestamps(h.rec.rawCalls), "held until the first move").toEqual([]);
			h.fire(penEvent("pointermove", 108, { coalesced: [104, 108] }));
			expect(fedTimestamps(h.rec.rawCalls)).toEqual([104, 108]);
			h.fire(penEvent("pointerrawupdate", 112, { coalesced: [112] }));
			expect(fedTimestamps(h.rec.rawCalls), "raw carries the stroke after that move").toEqual([104, 108, 112]);
		},
	);

	it("A9 move first, then a raw whose list starts above the newest fed sample, the claim before that sample: the raw feeds at once (nothing it lacks can postdate the listener)", () => {
		downAt(100, 101);
		h.fire(penEvent("pointermove", 104, { coalesced: [104] }));
		h.fire(penEvent("pointerrawupdate", 108, { coalesced: [108] }));
		expect(fedTimestamps(h.rec.rawCalls)).toEqual([104, 108]);
	});

	it.each([
		["late claim", 1226, [1210, 1223]],
		["prompt claim 0.5 ms", 1000.5, [1004]],
	])(
		"A10 a dot stroke (one raw, no move, then pen-up), %s: its held samples ink before the pen-up commits the stroke",
		(_name, claimedAt, raw) => {
			downAt(1000, claimedAt);
			let fedAtUp: number[] | null = null;
			h.rec.cb.onPenUp = () => {
				fedAtUp = fedTimestamps(h.rec.rawCalls);
			};
			at(claimedAt + 4, penEvent("pointerrawupdate", raw.at(-1)!, { coalesced: raw }));
			at(claimedAt + 8, penEvent("pointerup", raw.at(-1)! + 2, { pressure: 0, buttons: 0 }));
			expect(fedAtUp, "every held sample is in the stroke when onPenUp runs").toEqual(raw);
		},
	);
});

describe("R: more delivery orders after a late claim", () => {
	const CONTACT = [1003, 1016, 1210, 1223, 1231];
	const lift = () => at(1250, penEvent("pointerup", 1250, { pressure: 0, buttons: 0 }));
	const fedOnce = (want: number[]) => {
		expect({ fed: fedTimestamps(h.rec.rawCalls), downs: h.rec.downs, ups: h.rec.ups }).toEqual({ fed: want, downs: 1, ups: 1 });
	};

	it("R1 control: a held raw, then a normal first move with the stall prefix, the overlap and a newer sample: all five ink", () => {
		downAt(1000, 1226);
		at(1228, penEvent("pointerrawupdate", 1223, { coalesced: [1210, 1223] }));
		at(1241, penEvent("pointermove", 1231, { coalesced: [1003, 1016, 1223, 1231] }));
		lift();
		fedOnce(CONTACT);
	});

	it("R2 miss: the same first move ending in hover (a silent lift) lost 1003 and 1016: the held raw fed first and lifted the floor", () => {
		downAt(1000, 1226);
		const evStamps: number[] = [];
		const onPenRaw = h.rec.cb.onPenRaw;
		h.rec.cb.onPenRaw = (samples, ev) => {
			evStamps.push(ev.timeStamp);
			onPenRaw(samples, ev);
		};
		at(1228, penEvent("pointerrawupdate", 1223, { coalesced: [1210, 1223] }));
		const hover = { pressure: 0, buttons: 0 };
		const ev = penEvent("pointermove", 1240, hover);
		ev.getCoalescedEvents = () => [
			...[1003, 1016, 1223, 1231].map((t, i) => penEvent("pointermove", t, { x: 100 + i, y: 100 + (i % 2) * 30 })),
			penEvent("pointermove", 1240, hover),
		];
		at(1241, ev);
		fedOnce(CONTACT);
		expect(evStamps.at(-1), "pan reads the last contact sample's event, 1231, never the hover row").toBe(1231);
	});

	it("R3 miss: a first raw that reaches back to the down's stamp but skips samples fed at once and lost the move's 1003 and 1016", () => {
		downAt(1000, 1226);
		at(1228, penEvent("pointerrawupdate", 1223, { coalesced: [1000, 1210, 1223] }));
		at(1241, penEvent("pointermove", 1223, { coalesced: [1003, 1016, 1210, 1223] }));
		lift();
		fedOnce([1003, 1016, 1210, 1223]);
	});

	it("R5 miss: two samples at one stamp in a held raw, the move lacking that stamp: the second was dropped as a duplicate", () => {
		downAt(1000, 1226);
		at(1230, penEvent("pointerrawupdate", 1223, {
			coalescedSamples: [
				{ t: 1223, x: 10, y: 11, pressure: 0.4 },
				{ t: 1223, x: 13, y: 20, pressure: 0.5 },
			],
		}));
		at(1241, penEvent("pointermove", 1231, { coalesced: [1003, 1231] }));
		lift();
		fedOnce([1003, 1223, 1223, 1231]);
		const xs = h.rec.rawCalls.flat().filter((s) => s.timestamp === 1223).map((s) => s.x);
		expect(xs, "both positions, in list order").toHaveLength(2);
		expect(xs[0]).toBeLessThan(xs[1]!);
	});

	it("R14 miss: two samples at one stamp in a held raw, the move repeating only the second: the first was lost (each stamp comes whole from the list that holds the most samples at it)", () => {
		downAt(1000, 1226);
		const a = { t: 1223, x: 10, y: 11, pressure: 0.4 };
		const b = { t: 1223, x: 13, y: 20, pressure: 0.5 };
		at(1230, penEvent("pointerrawupdate", 1223, { coalescedSamples: [a, b] }));
		at(1241, penEvent("pointermove", 1231, { coalescedSamples: [{ ...a, t: 1003 }, b, { ...b, t: 1231 }] }));
		lift();
		fedOnce([1003, 1223, 1223, 1231]);
		const xs = h.rec.rawCalls.flat().filter((s) => s.timestamp === 1223).map((s) => s.x);
		expect(xs, "both positions at 1223, in the raw's order, none twice").toEqual([10, 13]);
	});

	it("R6 control: a pressed row seen while the pen is off never joins the stroke after it comes back on", () => {
		let off = true;
		h.rec.cb.penOff = () => off;
		at(1100, penEvent("pointermove", 1003, { coalesced: [1003] }));
		off = false;
		downAt(1000, 1226);
		at(1241, penEvent("pointermove", 1231, { coalesced: [1231] }));
		lift();
		fedOnce([1231]);
	});

	it("R11 miss: eight raws, then the first move carrying the stall prefix: the eighth raw flushed the hold and the move's 1003 and 1016 were lost", () => {
		downAt(1000, 1226);
		const stamps = Array.from({ length: 8 }, (_, i) => 1227 + 4 * i);
		for (const t of stamps) at(t + 1, penEvent("pointerrawupdate", t, { coalesced: [t] }));
		at(1258, penEvent("pointermove", stamps.at(-1)!, { coalesced: [1003, 1016, ...stamps] }));
		at(1261, penEvent("pointerup", 1260, { pressure: 0, buttons: 0 }));
		fedOnce([1003, 1016, ...stamps]);
	});

	it.each([
		["an unpressed row", { pressure: 0, buttons: 0 }, [1120]],
		["a pressed row (a hole in the joined run)", {}, [1050]],
	])("R7 miss: a pressed run, then %s while the pen is off, then the pen back on and the down: the old sample joined", (_name, row, stamps) => {
		let off = false;
		h.rec.cb.penOff = () => off;
		at(1100, penEvent("pointermove", 1003, { coalesced: [1003] }));
		off = true;
		at(1150, penEvent("pointermove", stamps[0]!, { ...row, coalesced: stamps }));
		off = false;
		downAt(1000, 1226);
		at(1241, penEvent("pointermove", 1231, { coalesced: [1231] }));
		lift();
		fedOnce([1231]);
	});
});

describe("L: a lift on the raw stream before the stroke's first move", () => {
	const CONTACT = [1003, 1016, 1210, 1223, 1231];

	it("L1 miss: a held raw, the lift's raw copy, then its move copy with the stall prefix: 1003 and 1016 were lost (the raw lift ended the stroke)", () => {
		fakeTimers();
		downAt(1000, 1226);
		at(1228, penEvent("pointerrawupdate", 1223, { coalesced: [1210, 1223] }));
		at(1241, rawLift(1231, 1240));
		expect({ fed: fedTimestamps(h.rec.rawCalls), ups: h.rec.ups }, "waits for the move").toEqual({ fed: [], ups: 0 });
		at(1242, moveLift(CONTACT, 1240));
		expect({ fed: fedTimestamps(h.rec.rawCalls), downs: h.rec.downs, ups: h.rec.ups }).toEqual({ fed: CONTACT, downs: 1, ups: 1 });
		vi.advanceTimersByTime(RAW_LIFT_WAIT_MS);
		expect(h.rec.ups, "the wait's bound is gone with the lift: one up").toBe(1);
	});

	it("L2 miss: the same, the move copy lacking the held raw's 1210: every sample once, in order", () => {
		fakeTimers();
		downAt(1000, 1226);
		at(1228, penEvent("pointerrawupdate", 1223, { coalesced: [1210, 1223] }));
		at(1240.5, rawLift(1231, 1240));
		at(1241, moveLift([1003, 1016, 1223, 1231], 1240));
		expect({ fed: fedTimestamps(h.rec.rawCalls), ups: h.rec.ups }).toEqual({ fed: CONTACT, ups: 1 });
	});

	it("L3 miss: the stroke's first raw is already the lift, nothing held: the move copy's stall prefix was lost", () => {
		fakeTimers();
		downAt(1000, 1226);
		at(1241, rawLift(1231, 1240));
		expect(fedTimestamps(h.rec.rawCalls), "the lift's 1231 waits for the move").toEqual([]);
		at(1242, moveLift(CONTACT, 1240));
		expect({ fed: fedTimestamps(h.rec.rawCalls), ups: h.rec.ups }).toEqual({ fed: CONTACT, ups: 1 });
	});

	it("L4 a pen-up before the move ends the stroke with what it has, pan reading the last contact sample, never the hover lift; the move copy after it feeds nothing", () => {
		fakeTimers();
		const evStamps: number[] = [];
		const onPenRaw = h.rec.cb.onPenRaw;
		h.rec.cb.onPenRaw = (samples, ev) => {
			evStamps.push(ev.timeStamp);
			onPenRaw(samples, ev);
		};
		downAt(1000, 1226);
		at(1228, penEvent("pointerrawupdate", 1223, { coalesced: [1210, 1223] }));
		at(1241, rawLift(1231, 1240));
		at(1242, penEvent("pointerup", 1241, { pressure: 0, buttons: 0 }));
		expect({ fed: fedTimestamps(h.rec.rawCalls), ups: h.rec.ups }).toEqual({ fed: [1210, 1223, 1231], ups: 1 });
		expect(evStamps.at(-1), "pan reads the lift's last contact sample, 1231").toBe(1231);
		at(1243, moveLift(CONTACT, 1240));
		vi.advanceTimersByTime(RAW_LIFT_WAIT_MS);
		expect({ fed: fedTimestamps(h.rec.rawCalls), downs: h.rec.downs, ups: h.rec.ups }).toEqual({ fed: [1210, 1223, 1231], downs: 1, ups: 1 });
	});

	it.each([
		["L5 a pointerdown before the move ends the stroke with what it has, then claims its own stroke", "pen"],
		[
			"L5 a touch pointerdown before the move ends the pen stroke once with what it has (any pointer ends the wait); the touch is handled as a touch and claims no stroke, and the pen's late move copy feeds nothing (miss: a wait ended by a pen down only stayed open through the touch)",
			"touch",
		],
	])("%s", (_name, kind) => {
		fakeTimers();
		const touch = kind === "touch";
		downAt(1000, 1226);
		at(1228, penEvent("pointerrawupdate", 1223, { coalesced: [1210, 1223] }));
		at(1241, rawLift(1231, 1240));
		at(1300, penEvent("pointerdown", 1300, touch ? { pointerType: "touch", pointerId: 21, pressure: 0.5 } : {}));
		expect({ fed: fedTimestamps(h.rec.rawCalls), downs: h.rec.downs, ups: h.rec.ups }).toEqual({ fed: [1210, 1223, 1231], downs: touch ? 1 : 2, ups: 1 });
		expect(h.router.isStroking, touch ? "a touch claims no pen stroke" : "the new down holds the pen").toBe(!touch);
		if (touch) {
			expect(h.router.lastTouchAt, "the touch went on to the touch branch").toBe(1300);
			at(1301, moveLift(CONTACT, 1240));
			expect({ fed: fedTimestamps(h.rec.rawCalls), downs: h.rec.downs, ups: h.rec.ups }, "the pen's late move feeds nothing").toEqual({ fed: [1210, 1223, 1231], downs: 1, ups: 1 });
		}
		vi.advanceTimersByTime(RAW_LIFT_WAIT_MS);
		expect(h.rec.ups, "the first stroke's wait is gone: no second up").toBe(1);
	});

	it("L6 no sample stamped after the lift joins: not a raw after it, not the move copy's later samples", () => {
		fakeTimers();
		downAt(1000, 1226);
		at(1228, penEvent("pointerrawupdate", 1223, { coalesced: [1210, 1223] }));
		at(1241, rawLift(1231, 1240));
		at(1241.5, penEvent("pointerrawupdate", 1245, { coalesced: [1245] }));
		at(1242, penEvent("pointermove", 1245, { coalesced: [1003, 1016, 1238, 1245] }));
		at(1243, penEvent("pointermove", 1250, { coalesced: [1250] }));
		expect({ fed: fedTimestamps(h.rec.rawCalls), downs: h.rec.downs, ups: h.rec.ups }).toEqual({ fed: [1003, 1016, 1210, 1223, 1231, 1238], downs: 1, ups: 1 });
	});

	it("L7 control: after the stroke's first move a lift on the raw stream ends the stroke at once, as before", () => {
		fakeTimers();
		downAt(1000, 1226);
		at(1228, penEvent("pointerrawupdate", 1223, { coalesced: [1210, 1223] }));
		at(1229, penEvent("pointermove", 1223, { coalesced: [1003, 1016, 1210, 1223] }));
		at(1241, rawLift(1231, 1240));
		expect({ fed: fedTimestamps(h.rec.rawCalls), ups: h.rec.ups }).toEqual({ fed: CONTACT, ups: 1 });
	});

	it("L8 hover raws after the lift neither restart nor move its wait: the stroke ends RAW_LIFT_WAIT_MS after the lift", () => {
		fakeTimers();
		downAt(1000, 1226);
		at(1228, penEvent("pointerrawupdate", 1223, { coalesced: [1210, 1223] }));
		at(1241, rawLift(1231, 1240));
		for (let k = 1; k <= 9; k++) {
			vi.advanceTimersByTime(10);
			at(1241 + 10 * k, penEvent("pointerrawupdate", 1240 + 10 * k, { pressure: 0, buttons: 0 }));
		}
		expect(h.rec.ups, "90 ms of hover raws: still waiting").toBe(0);
		vi.advanceTimersByTime(10);
		expect({ fed: fedTimestamps(h.rec.rawCalls), ups: h.rec.ups }).toEqual({ fed: [1210, 1223, 1231], ups: 1 });
	});

	it.each([
		["L9 a pointercancel in the wait", "cancel"],
		["L9 a lost capture in the wait", "lost"],
		["L9 a commit (a window blur) in the wait", "commit"],
	])("%s ends the stroke once: every contact sample in order, then the one up, and the wait's timer does nothing after", (_name, exit) => {
		fakeTimers();
		const order: string[] = [];
		const { onPenRaw, onPenUp } = h.rec.cb;
		h.rec.cb.onPenRaw = (samples, ev) => {
			order.push(...samples.map((s) => String(s.timestamp)));
			onPenRaw(samples, ev);
		};
		h.rec.cb.onPenUp = (ev) => {
			order.push("up");
			onPenUp(ev);
		};
		downAt(1000, 1226);
		at(1228, penEvent("pointerrawupdate", 1223, { coalesced: [1210, 1223] }));
		at(1241, rawLift(1231, 1240));
		expect(order, "premise: the lift waits").toEqual([]);
		if (exit === "cancel") at(1250, penEvent("pointercancel", 1250, { pressure: 0, buttons: 0 }));
		else if (exit === "lost") at(1250, penEvent("lostpointercapture", 1250, { pressure: 0, buttons: 0 }));
		else h.router.finishActiveStroke();
		expect(order).toEqual(["1210", "1223", "1231", "up"]);
		vi.advanceTimersByTime(200);
		expect({ order, ups: h.rec.ups, abandons: h.rec.abandons }, "the wait's timer acted after the end").toEqual({ order: ["1210", "1223", "1231", "up"], ups: 1, abandons: 0 });
	});

	it("L10 a first raw that is hover only (no contact sample) ends nothing before the move; the move's older contacts all ink, then the one up", () => {
		fakeTimers();
		downAt(1000, 1226);
		at(1241, penEvent("pointerrawupdate", 1240, { pressure: 0, buttons: 0, coalesced: [1240] }));
		expect({ fed: fedTimestamps(h.rec.rawCalls), ups: h.rec.ups }, "a hover raw ended the stroke before its move").toEqual({ fed: [], ups: 0 });
		at(1242, moveLift(CONTACT, 1240));
		expect({ fed: fedTimestamps(h.rec.rawCalls), ups: h.rec.ups }).toEqual({ fed: CONTACT, ups: 1 });
	});

	it("L11 no move at all: still waiting 99 ms after the lift, ended at 100 ms", () => {
		fakeTimers();
		downAt(1000, 1226);
		at(1228, penEvent("pointerrawupdate", 1223, { coalesced: [1210, 1223] }));
		at(1241, rawLift(1231, 1240));
		vi.advanceTimersByTime(99);
		expect({ fed: fedTimestamps(h.rec.rawCalls), ups: h.rec.ups }, "ended before 100 ms").toEqual({ fed: [], ups: 0 });
		vi.advanceTimersByTime(1);
		expect({ fed: fedTimestamps(h.rec.rawCalls), ups: h.rec.ups }, "not ended at 100 ms").toEqual({ fed: [1210, 1223, 1231], ups: 1 });
	});
});

describe("C1: pressed pen moves that arrive before the pointerdown", () => {
	it("C1a stroke 502's shape: a pressed move stamped after the down, seen 218 ms before it, joins the stroke", () => {
		at(1230, penEvent("pointermove", 1003, { coalesced: [1003] }));
		at(1241, penEvent("pointermove", 997, { pressure: 0, buttons: 0 }));
		at(1448, penEvent("pointerdown", 1000));
		at(1460, penEvent("pointermove", 1460, { coalesced: [1452, 1460] }));
		at(1470, penEvent("pointerup", 1470, { pressure: 0, buttons: 0 }));
		expect(h.rec.downs).toBe(1);
		expect(fedTimestamps(h.rec.rawCalls)).toEqual([1003, 1452, 1460]);
	});

	it("C1j a pressed row held when the note switches (the hold dropped with the stroke): the same pen's late down takes nothing of it", () => {
		at(1100, penEvent("pointermove", 1003, { coalesced: [1003] }));
		h.router.abandonActiveStroke();
		h.router.dropPressedRun();
		downAt(1000, 1300);
		expect({ fed: fedTimestamps(h.rec.rawCalls), downs: h.rec.downs }).toEqual({ fed: [], downs: 1 });
	});

	it("C1k guard: a pressed row held, a note switch, then a new contact's down: nothing old joins, the new stroke claims as today", () => {
		at(1100, penEvent("pointermove", 1003, { coalesced: [1003] }));
		h.router.abandonActiveStroke();
		downAt(1010, 1300);
		at(1310, penEvent("pointermove", 1310, { coalesced: [1305, 1310] }));
		expect({ fed: fedTimestamps(h.rec.rawCalls), downs: h.rec.downs }).toEqual({ fed: [1305, 1310], downs: 1 });
	});

	it("C1l two pressed rows that overlap, [104, 108] then [108, 112], before the down: each sample joins once", () => {
		at(150, penEvent("pointermove", 108, { coalesced: [104, 108] }));
		at(151, penEvent("pointermove", 112, { coalesced: [108, 112] }));
		downAt(100, 152);
		expect(fedTimestamps(h.rec.rawCalls)).toEqual([104, 108, 112]);
	});

	it("C1m one pressed row delivered twice before the down (the iPad trace): it joins once", () => {
		at(150, penEvent("pointermove", 108, { coalesced: [104, 108] }));
		at(151, penEvent("pointermove", 108, { coalesced: [104, 108] }));
		downAt(100, 152);
		expect(fedTimestamps(h.rec.rawCalls)).toEqual([104, 108]);
	});

	it("C1n guard: one pressed row with two samples at one stamp (WebKit quantizes stamps): both join", () => {
		at(150, penEvent("pointermove", 108, { coalescedSamples: [{ t: 104, x: 100, y: 100, pressure: 0.4 }, { t: 108, x: 101, y: 102, pressure: 0.4 }, { t: 108, x: 102, y: 104, pressure: 0.4 }] }));
		downAt(100, 152);
		expect(fedTimestamps(h.rec.rawCalls)).toEqual([104, 108, 108]);
	});

	it("C1b control: a pressed move stamped before the down never joins (pressed is not proof of contact)", () => {
		at(1000, penEvent("pointermove", 995, { coalesced: [995] }));
		at(1010, penEvent("pointerdown", 1000));
		at(1020, penEvent("pointermove", 1020, { coalesced: [1012, 1020] }));
		expect(fedTimestamps(h.rec.rawCalls)).toEqual([1012, 1020]);
	});

	it("C1c a run broken by an unpressed sample stamped after the down is dropped, as before", () => {
		at(1222, penEvent("pointermove", 1003, { coalesced: [1003] }));
		at(1233, penEvent("pointermove", 1208, { pressure: 0, buttons: 0 }));
		at(1420, penEvent("pointerdown", 1000));
		at(1430, penEvent("pointermove", 1430, { coalesced: [1425, 1430] }));
		expect(fedTimestamps(h.rec.rawCalls)).toEqual([1425, 1430]);
	});

	it("C1i a break delivered late: an unpressed sample stamped after the down but before the run's newest pressed one still drops the run at the down", () => {
		at(1222, penEvent("pointermove", 1003, { coalesced: [1003] }));
		at(1230, penEvent("pointermove", 1300, { coalesced: [1300] }));
		at(1233, penEvent("pointermove", 1208, { pressure: 0, buttons: 0 }));
		at(1420, penEvent("pointerdown", 1000));
		at(1430, penEvent("pointermove", 1430, { coalesced: [1425, 1430] }));
		expect(fedTimestamps(h.rec.rawCalls)).toEqual([1425, 1430]);
	});

	it.each([
		["waited 400 ms: joins", 400, [1003, 1425, 1430]],
		["waited 401 ms, older than the stall the rig forces: dropped", 401, [1425, 1430]],
	])("C1d age bound, %s", (_name, waited, fed) => {
		at(1000, penEvent("pointermove", 1003, { coalesced: [1003] }));
		at(1000 + waited, penEvent("pointerdown", 1000));
		at(1430, penEvent("pointermove", 1430, { coalesced: [1425, 1430] }));
		expect(fedTimestamps(h.rec.rawCalls)).toEqual(fed);
	});

	it("C1e another pointer's down takes nothing from the held run", () => {
		at(1230, penEvent("pointermove", 1003, { coalesced: [1003], pointerId: 8 }));
		at(1448, penEvent("pointerdown", 1000));
		at(1460, penEvent("pointermove", 1460, { coalesced: [1452, 1460] }));
		expect(fedTimestamps(h.rec.rawCalls)).toEqual([1452, 1460]);
	});

	it("C1f an eraser down (buttons 32) takes no tip rows (no button identity is inferred)", () => {
		at(1230, penEvent("pointermove", 1003, { coalesced: [1003] }));
		at(1448, penEvent("pointerdown", 1000, { buttons: 32 }));
		at(1460, penEvent("pointermove", 1460, { coalesced: [1452, 1460], buttons: 32 }));
		expect(fedTimestamps(h.rec.rawCalls)).toEqual([1452, 1460]);
	});

	it("C1g PIN: pressed rows with no pointerdown start no stroke, and a pen-up drops them before the next contact", () => {
		at(1000, penEvent("pointermove", 1003, { coalesced: [1003] }));
		at(1016, penEvent("pointermove", 1016, { coalesced: [1010, 1016] }));
		at(1032, penEvent("pointermove", 1032, { coalesced: [1024, 1032] }));
		expect(h.rec.downs).toBe(0);
		expect(h.rec.rawCalls).toEqual([]);
		expect(h.router.isStroking).toBe(false);
		at(1040, penEvent("pointerup", 1040, { pressure: 0, buttons: 0 }));
		expect(h.rec.downs).toBe(0);
		expect(h.rec.ups).toBe(0);
		expect(h.rec.rawCalls).toEqual([]);
		at(1100, penEvent("pointerdown", 1001));
		at(1110, penEvent("pointermove", 1110, { coalesced: [1105, 1110] }));
		expect(h.rec.downs).toBe(1);
		expect(fedTimestamps(h.rec.rawCalls)).toEqual([1105, 1110]);
	});

	const pressedRows = (n: number, spacing: number, wait: number): number[] => {
		const stamps = Array.from({ length: n }, (_, i) => 1003 + i * spacing);
		stamps.forEach((t, i) => at(1010 + i * spacing, penEvent("pointermove", t, { x: 50 + i, y: 70 + (i % 3), coalesced: [t] })));
		expect(h.rec.downs).toBe(0);
		const claim = 1010 + wait;
		at(claim, penEvent("pointerdown", 1000));
		at(claim + 3, penEvent("pointermove", claim + 2, { coalesced: [claim + 2] }));
		at(claim + 6, penEvent("pointerup", claim + 5, { pressure: 0, buttons: 0 }));
		expect({ downs: h.rec.downs, ups: h.rec.ups }).toEqual({ downs: 1, ups: 1 });
		return stamps;
	};

	it.each([
		["R15 64 rows", 64],
		["R16 65 rows", 65],
		["R17 66 rows", 66],
	])("%s 5 ms apart, the down 330 ms after the first: every row joins (miss: a row count cut the run and lost its points)", (_name, n) => {
		const stamps = pressedRows(n, 5, 330);
		expect(fedTimestamps(h.rec.rawCalls)).toEqual([...stamps, 1342]);
	});

	it.each([
		["R18 64 rows", 64],
		["R19 66 rows", 66],
	])("%s 8 ms apart, the down 530 ms after the first: none joins, the age is from the first row and never starts again inside the run (miss: the row after a count cut started a fresh age)", (_name, n) => {
		pressedRows(n, 8, 530);
		expect(fedTimestamps(h.rec.rawCalls)).toEqual([1542]);
	});

	it("R20 control: 66 samples in one row, the down 5 ms after it: all join", () => {
		const ts = Array.from({ length: 66 }, (_, i) => 1003 + 5 * i);
		at(1335, penEvent("pointermove", ts.at(-1)!, { coalesced: ts }));
		at(1340, penEvent("pointerdown", 1000));
		at(1343, penEvent("pointermove", 1342, { coalesced: [1342] }));
		at(1346, penEvent("pointerup", 1345, { pressure: 0, buttons: 0 }));
		expect(fedTimestamps(h.rec.rawCalls)).toEqual([...ts, 1342]);
	});

	it.each([
		["the pen leaves the glass (an unpressed sample after the run's newest pressed one): the run ends, a new run starts and joins", "before", [1465, 1475, 1605, 1610]],
		["no break: the run stays expired, the later rows keep nothing, none joins", "none", [1605, 1610]],
		[
			"a pressed sample is seen, then an unpressed sample stamped before it lands: the run stays expired, none joins (miss: a newest pressed stamp moved only by kept samples let that older break end the run, and the next row joined)",
			"after",
			[1605, 1610],
		],
	])("C1h a run expires, then %s", (_name, brk, fed) => {
		for (let i = 0; i < 46; i++) at(1000 + 10 * i, penEvent("pointermove", 993 + 10 * i, { coalesced: [993 + 10 * i] }));
		const lift = (t: number) => at(t, penEvent("pointermove", 1455, { pressure: 0, buttons: 0 }));
		if (brk === "before") lift(1458);
		at(1470, penEvent("pointermove", 1465, { coalesced: [1465] }));
		if (brk === "after") lift(1472);
		at(1480, penEvent("pointermove", 1475, { coalesced: [1475] }));
		at(1600, penEvent("pointerdown", 1460));
		at(1610, penEvent("pointermove", 1610, { coalesced: [1605, 1610] }));
		expect({ fed: fedTimestamps(h.rec.rawCalls), downs: h.rec.downs }).toEqual({ fed, downs: 1 });
	});
});
