import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PenSample } from "../input/PointerRouter";
import { clearToolPicked, markToolPicked, setMouseInk } from "./MouseInk";
import { resetPenInkForTest, setPenInk } from "./PenInk";
import {
	markPenHardwareSeen,
	markPenSeen,
	releaseMouseInkQuietly,
	resetPenToolsForTest,
} from "./PenToolsMode";
import {
	cancelledRafIds,
	fakeEl,
	fedTimestamps,
	harness,
	installFakeWindow,
	penEvent,
	rafCallbacks,
} from "../../test/routerHarness";

let uninstallWindow: () => void = () => {};
beforeAll(() => {
	uninstallWindow = installFakeWindow();
});
afterAll(() => {
	uninstallWindow();
});


describe("move-fed ink through the real router (WebKit stream: no raw ever)", () => {
	let h: ReturnType<typeof harness>;
	beforeEach(() => {
		h = harness();
	});

	it("expands each move's coalesced list into one onPenRaw delivery", () => {
		h.fire(penEvent("pointerdown", 100));
		expect(h.rec.downs).toBe(1);
		h.fire(penEvent("pointermove", 108, { coalesced: [104, 108] }));
		h.fire(penEvent("pointermove", 120, { coalesced: [112, 116, 120] }));
		expect(h.rec.rawCalls.length).toBe(2);
		expect(fedTimestamps(h.rec.rawCalls)).toEqual([104, 108, 112, 116, 120]);
		h.fire(penEvent("pointerup", 124, { pressure: 0, buttons: 0 }));
		expect(h.rec.ups).toBe(1);
	});

	it("a move without getCoalescedEvents feeds itself", () => {
		h.fire(penEvent("pointerdown", 100));
		h.fire(penEvent("pointermove", 110));
		expect(fedTimestamps(h.rec.rawCalls)).toEqual([110]);
	});

	it("keeps the move counter fed alongside the ink", () => {
		h.fire(penEvent("pointerdown", 100));
		h.fire(penEvent("pointermove", 108, { coalesced: [104, 108] }));
		expect(h.rec.moveCounts).toEqual([2]);
	});

	it("drops hover-tail samples stamped at or before the down", () => {
		h.fire(penEvent("pointerdown", 100));
		h.fire(penEvent("pointermove", 108, { coalesced: [92, 96, 100, 104, 108] }));
		expect(fedTimestamps(h.rec.rawCalls)).toEqual([104, 108]);
	});

	it("drops overlap between consecutive coalesced lists", () => {
		h.fire(penEvent("pointerdown", 100));
		h.fire(penEvent("pointermove", 108, { coalesced: [104, 108] }));
		h.fire(penEvent("pointermove", 112, { coalesced: [108, 112] }));
		expect(fedTimestamps(h.rec.rawCalls)).toEqual([104, 108, 112]);
	});

	it("the second stroke feeds again after the first ends", () => {
		h.fire(penEvent("pointerdown", 100));
		h.fire(penEvent("pointermove", 108, { coalesced: [104, 108] }));
		h.fire(penEvent("pointerup", 112, { pressure: 0, buttons: 0 }));
		h.fire(penEvent("pointerdown", 300));
		h.fire(penEvent("pointermove", 308, { coalesced: [304, 308] }));
		expect(fedTimestamps(h.rec.rawCalls)).toEqual([104, 108, 304, 308]);
		expect(h.rec.ups).toBe(1);
		expect(h.rec.downs).toBe(2);
	});
});

describe("raw-fed ink through the real router (Chromium stream)", () => {
	let h: ReturnType<typeof harness>;
	beforeEach(() => {
		h = harness();
	});
	afterEach(() => {
		vi.restoreAllMocks();
	});
	const claimAtDown = (ts: number) => vi.spyOn(performance, "now").mockReturnValue(ts);

	it("raw feeds the ink and the move handler only counts", () => {
		h.fire(penEvent("pointerrawupdate", 90, { pressure: 0, buttons: 0 }));
		h.fire(penEvent("pointerdown", 100));
		h.fire(penEvent("pointerrawupdate", 104, { coalesced: [102, 104] }));
		h.fire(penEvent("pointermove", 104, { coalesced: [102, 104] }));
		h.fire(penEvent("pointerrawupdate", 112, { coalesced: [108, 112] }));
		expect(fedTimestamps(h.rec.rawCalls)).toEqual([102, 104, 108, 112]);
		expect(h.rec.moveCounts.length).toBe(1);
	});

	it("cold strike: a flushed move ahead of the first raw never double-inks", () => {
		claimAtDown(100);
		h.fire(penEvent("pointerdown", 100));
		h.fire(penEvent("pointermove", 108, { coalesced: [104, 108] }));
		expect(fedTimestamps(h.rec.rawCalls)).toEqual([104, 108]);
		h.fire(penEvent("pointerrawupdate", 112, { coalesced: [104, 108, 112] }));
		expect(fedTimestamps(h.rec.rawCalls)).toEqual([104, 108, 112]);
		h.fire(penEvent("pointermove", 120, { coalesced: [116, 120] }));
		expect(fedTimestamps(h.rec.rawCalls)).toEqual([104, 108, 112]);
	});

	it("stylus-typed touches are eaten before the editor sees them", () => {
		let prevented = 0;
		let stopped = 0;
		const touch = (touchType?: string, target: unknown = h.el) =>
			({
				type: "touchstart",
				target,
				changedTouches: touchType === undefined ? [{}] : [{ touchType }],
				preventDefault: () => void prevented++,
				stopPropagation: () => void stopped++,
			}) as unknown as PointerEvent;
		h.fireWin(touch("stylus"));
		expect(prevented).toBe(1);
		expect(stopped).toBe(1);
		h.fireWin(touch("direct"));
		h.fireWin(touch(undefined));
		expect(prevented).toBe(1);
		expect(stopped).toBe(1);
	});

	it("leaves touches outside its own scroller entirely alone", () => {
		let prevented = 0;
		const elsewhere = fakeEl();
		h.fireWin({
			type: "touchstart",
			target: elsewhere,
			changedTouches: [{ touchType: "stylus" }],
			preventDefault: () => void prevented++,
			stopPropagation: () => {},
		} as unknown as PointerEvent);
		expect(prevented).toBe(0);
	});

	it("a raw in one stroke does not keep the next stroke's moves out: each stroke is move-fed until its own first raw", () => {
		claimAtDown(100);
		h.fire(penEvent("pointerdown", 100));
		h.fire(penEvent("pointerrawupdate", 104, { coalesced: [104] }));
		h.fire(penEvent("pointerup", 108, { pressure: 0, buttons: 0 }));
		claimAtDown(200);
		h.fire(penEvent("pointerdown", 200));
		h.fire(penEvent("pointermove", 208, { coalesced: [204, 208] }));
		h.fire(penEvent("pointerrawupdate", 212, { coalesced: [204, 208, 212] }));
		h.fire(penEvent("pointermove", 216, { coalesced: [212, 216] }));
		expect(fedTimestamps(h.rec.rawCalls)).toEqual([104, 204, 208, 212]);
	});
});

function mouseEvent(type: string, ts: number, buttons: number, coalesced?: number[]) {
	const ev = penEvent(type, ts, { buttons, pressure: buttons & 1 ? 0.5 : 0, coalesced });
	(ev as unknown as Record<string, unknown>).pointerType = "mouse";
	return ev;
}

describe("mouse ink through the real router (a device that has seen a pen)", () => {
	let h: ReturnType<typeof harness>;
	beforeEach(() => {
		setMouseInk(false);
		clearToolPicked();
		markPenHardwareSeen();
		h = harness();
	});
	afterEach(() => {
		setMouseInk(false);
		clearToolPicked();
		resetPenToolsForTest();
	});

	it("off: the mouse is never touched", () => {
		h.fire(mouseEvent("pointerdown", 100, 1));
		expect(h.rec.downs).toBe(0);
		h.fire(mouseEvent("pointermove", 108, 1, [104, 108]));
		expect(h.rec.rawCalls.length).toBe(0);
	});

	it("off, with a tool picked: STILL never touched - a pen device's mouse is left alone", () => {
		markToolPicked();
		h.fire(mouseEvent("pointerdown", 100, 1));
		expect(h.rec.downs).toBe(0);
	});

	it("on: the left button inks like a pen tip", () => {
		setMouseInk(true);
		h.fire(mouseEvent("pointerdown", 100, 1));
		expect(h.rec.downs).toBe(1);
		h.fire(mouseEvent("pointermove", 108, 1, [104, 108]));
		expect(fedTimestamps(h.rec.rawCalls)).toEqual([104, 108]);
		h.fire(mouseEvent("pointerup", 112, 0));
		expect(h.rec.ups).toBe(1);
	});

	it("on: the right button stays native", () => {
		setMouseInk(true);
		h.fire(mouseEvent("pointerdown", 100, 2));
		expect(h.rec.downs).toBe(0);
	});
});

describe("mouse ink through the real router (a device that has never seen a pen)", () => {
	let h: ReturnType<typeof harness>;
	beforeEach(() => {
		setMouseInk(false);
		resetPenToolsForTest();
		resetPenInkForTest();
		clearToolPicked();
		h = harness();
	});
	afterEach(() => {
		setMouseInk(false);
		resetPenToolsForTest();
		resetPenInkForTest();
		clearToolPicked();
	});

	it("at launch the mouse is never touched - a plain drag is the editor's, and selects text", () => {
		h.fire(mouseEvent("pointerdown", 100, 1));
		expect(h.rec.downs).toBe(0);
		h.fire(mouseEvent("pointermove", 108, 1, [104, 108]));
		expect(h.rec.rawCalls.length).toBe(0);
	});

	it("after a pick the mouse IS claimed - the lit tool is what it draws with", () => {
		markToolPicked();
		h.fire(mouseEvent("pointerdown", 100, 1));
		expect(h.rec.downs).toBe(1);
		h.fire(mouseEvent("pointermove", 108, 1, [104, 108]));
		expect(fedTimestamps(h.rec.rawCalls)).toEqual([104, 108]);
	});

	it("after a put-down it is not claimed again", () => {
		markToolPicked();
		releaseMouseInkQuietly();
		h.fire(mouseEvent("pointerdown", 100, 1));
		expect(h.rec.downs).toBe(0);
	});

	it("pen-off unpicks: keyboard mode, then back, does not resume drawing", () => {
		markToolPicked();
		setPenInk(false);
		setPenInk(true);
		h.fire(mouseEvent("pointerdown", 100, 1));
		expect(h.rec.downs).toBe(0);
	});

	it("a restart with a tool restored claims; a restart with nothing restored does not", () => {
		h.fire(mouseEvent("pointerdown", 100, 1));
		expect(h.rec.downs).toBe(0);
		markToolPicked();
		h.fire(mouseEvent("pointerdown", 200, 1));
		expect(h.rec.downs).toBe(1);
	});

	it("the explicit switch still wins on its own, with nothing picked", () => {
		setMouseInk(true);
		h.fire(mouseEvent("pointerdown", 100, 1));
		expect(h.rec.downs).toBe(1);
	});
});

describe("stabilizing-hand contextmenu", () => {
	let h: ReturnType<typeof harness>;
	beforeEach(() => {
		resetPenToolsForTest();
		h = harness();
	});
	afterEach(resetPenToolsForTest);

	function touchMenu() {
		let prevented = 0;
		const ev = {
			type: "contextmenu",
			pointerType: "touch",
			preventDefault: () => void prevented++,
			stopPropagation: () => {},
		} as unknown as PointerEvent;
		h.fire(ev);
		return prevented;
	}

	it("suppressed once a pen has been seen this session", () => {
		markPenHardwareSeen();
		markPenSeen();
		expect(touchMenu()).toBe(1);
	});

	it("kept for sessions that never see a pen", () => {
		expect(touchMenu()).toBe(0);
	});
});
