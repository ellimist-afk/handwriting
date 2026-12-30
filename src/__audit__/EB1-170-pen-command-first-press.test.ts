import { beforeEach, describe, expect, it } from "vitest";
import { type PenCommandHost, penOnOff } from "../inline/PenCommand";
import { penInkEnabled, resetPenInkForTest, setPenInk } from "../inline/PenInk";
import { clearToolPicked, markToolPicked } from "../inline/MouseInk";
import { markPenHardwareSeen, resetPenToolsForTest } from "../inline/PenToolsMode";

function host(): PenCommandHost & { picks: number; flips: boolean[] } {
	const h = {
		picks: 0,
		flips: [] as boolean[],
		tool: () => "pen",
		tipMode: () => false,
		pickPen: () => {
			h.picks++;
			markToolPicked();
		},
		afterFlip: (on: boolean) => void h.flips.push(on),
	};
	return h;
}

beforeEach(() => {
	resetPenInkForTest();
	resetPenToolsForTest();
	clearToolPicked();
});

describe("audit 170 controls: the pick-up branch where the pen is not inking", () => {
	it("a device that has never seen a pen: the first press picks the pen up, as before", () => {
		const h = host();
		expect(penInkEnabled()).toBe(true);
		expect(penOnOff(h)).toBe(true);
		expect([penInkEnabled(), h.picks, h.flips]).toEqual([true, 1, [true]]);
	});

	it("a pen device in keyboard mode: the press turns the pen back on", () => {
		markPenHardwareSeen();
		setPenInk(false);
		const h = host();
		expect(penOnOff(h)).toBe(true);
		expect([penInkEnabled(), h.picks, h.flips]).toEqual([true, 1, [true]]);
	});
});

describe("audit 170 probe: the pen has written, so it is lit", () => {
	it("the first 'Pen on / off' after a pen contact turns pen input off", () => {
		markPenHardwareSeen();
		const h = host();
		const after = penOnOff(h);
		expect({ after, penInk: penInkEnabled(), picks: h.picks, flips: h.flips }).toEqual({
			after: false,
			penInk: false,
			picks: 0,
			flips: [false],
		});
	});
});
