import { describe, expect, it } from "vitest";
import { silentLift } from "./PointerRouter";

const TIP = 1;
const SIDE_BUTTON = 2;
const ERASER = 32;

describe("silentLift — hover sample while a stroke is still claimed", () => {
	it("fires on the hover signature: no pressure, no contact bits", () => {
		expect(silentLift({ pressure: 0, buttons: 0 })).toBe(true);
	});

	it("fires even with the side button held through the lift", () => {
		expect(silentLift({ pressure: 0, buttons: SIDE_BUTTON })).toBe(true);
	});

	it("never fires while the tip is in contact", () => {
		expect(silentLift({ pressure: 0.4, buttons: TIP })).toBe(false);
		expect(silentLift({ pressure: 0.4, buttons: TIP | SIDE_BUTTON })).toBe(false);
	});

	it("never fires while the eraser is in contact", () => {
		expect(silentLift({ pressure: 0.2, buttons: ERASER })).toBe(false);
	});

	it("a mid-stroke pressure dip still carries the tip bit: no end", () => {
		expect(silentLift({ pressure: 0, buttons: TIP })).toBe(false);
		expect(silentLift({ pressure: 0, buttons: ERASER })).toBe(false);
	});

	it("a buttons glitch mid-contact still carries pressure: no end", () => {
		expect(silentLift({ pressure: 0.3, buttons: 0 })).toBe(false);
	});
});
