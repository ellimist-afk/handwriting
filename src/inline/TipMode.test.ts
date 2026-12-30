import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearToolPicked, toolPickedHere } from "./MouseInk";
import {
	penContactIntent,
	releaseTipMode,
	resetTipModeForTest,
	setTipMode,
	setSideButtonErases,
	sideButtonErasesEnabled,
	setTipModeListener,
	tipMode,
	tipModeHeld,
	toggleTipMode,
} from "./TipMode";

describe("TipMode", () => {
	beforeEach(() => {
		resetTipModeForTest();
		clearToolPicked();
	});

	it("changing the tip mode is a pick", () => {
		expect(toolPickedHere()).toBe(false);
		toggleTipMode("eraser", true);
		expect(toolPickedHere()).toBe(true);
	});

	it("turning a mode OFF is a pick too - the tip goes back to the nib, which is a tool", () => {
		toggleTipMode("lasso", true);
		clearToolPicked();
		toggleTipMode("lasso", false);
		expect(tipMode()).toBe("nib");
		expect(toolPickedHere()).toBe(true);
	});

	it("a no-op toggle picks nothing - nothing moved", () => {
		toggleTipMode("pan", true);
		clearToolPicked();
		toggleTipMode("pan", true);
		expect(toolPickedHere()).toBe(false);
	});

	it("starts on the nib", () => {
		expect(tipMode()).toBe("nib");
		expect(tipModeHeld()).toBe(false);
	});

	it("only one mode can hold the tip", () => {
		toggleTipMode("lasso", true);
		expect(tipMode()).toBe("lasso");
		toggleTipMode("pan", true);
		expect(tipMode()).toBe("pan");
		toggleTipMode("eraser", true);
		expect(tipMode()).toBe("eraser");
		expect(tipModeHeld()).toBe(true);
	});

	it("turning a mode off returns the tip to the nib", () => {
		toggleTipMode("space", true);
		toggleTipMode("space", false);
		expect(tipMode()).toBe("nib");
	});

	it("turning OFF a mode that is not holding the tip changes nothing", () => {
		toggleTipMode("lasso", true);
		toggleTipMode("eraser", false);
		expect(tipMode()).toBe("lasso");
	});

	it("releasing hands the tip back from whichever mode held it", () => {
		for (const kind of ["eraser", "lasso", "space", "pan"] as const) {
			toggleTipMode(kind, true);
			releaseTipMode();
			expect(tipMode()).toBe("nib");
		}
	});

	it("announces every change, so other panes' strips can catch up", () => {
		const seen = vi.fn();
		setTipModeListener(seen);
		toggleTipMode("pan", true);
		expect(seen).toHaveBeenCalledTimes(1);
		releaseTipMode();
		expect(seen).toHaveBeenCalledTimes(2);
	});

	it("says nothing when the mode did not actually change", () => {
		const seen = vi.fn();
		toggleTipMode("pan", true);
		setTipModeListener(seen);
		setTipMode("pan");
		toggleTipMode("pan", true);
		expect(seen).not.toHaveBeenCalled();
	});

	it("fires on a change to the nib, same as any other mode", () => {
		toggleTipMode("lasso", true);
		const seen = vi.fn();
		setTipModeListener(seen);
		setTipMode("nib");
		expect(seen).toHaveBeenCalledTimes(1);
		expect(tipMode()).toBe("nib");
	});
});

describe("penContactIntent - one arbitration for both ink surfaces", () => {
	it("a bare tip in nib mode inks", () => {
		expect(penContactIntent(0, -1, "nib")).toBe("ink");
		expect(penContactIntent(1, 0, "nib")).toBe("ink");
	});

	it("the eraser end erases whatever the strip is set to", () => {
		for (const m of ["nib", "lasso", "pan", "space"] as const) {
			expect(penContactIntent(32, -1, m)).toBe("erase");
			expect(penContactIntent(0, 5, m)).toBe("erase");
		}
	});

	it("eraser mode erases a bare tip, for hardware with no eraser end", () => {
		expect(penContactIntent(0, -1, "eraser")).toBe("erase");
		expect(penContactIntent(1, 0, "eraser")).toBe("erase");
	});

	it("the side button lassos, and eraser still beats it", () => {
		expect(penContactIntent(2, -1, "nib")).toBe("lasso");
		expect(penContactIntent(34, -1, "nib")).toBe("erase");
		expect(penContactIntent(2, 5, "nib")).toBe("erase");
		expect(penContactIntent(2, -1, "eraser")).toBe("erase");
	});

	it("lasso mode lassos a bare tip - the apple pencil path", () => {
		expect(penContactIntent(0, -1, "lasso")).toBe("lasso");
		expect(penContactIntent(1, 0, "lasso")).toBe("lasso");
	});

	it("pan and space only reach a tip no button has spoken for", () => {
		expect(penContactIntent(0, -1, "pan")).toBe("pan");
		expect(penContactIntent(0, -1, "space")).toBe("space");
		expect(penContactIntent(32, -1, "pan")).toBe("erase");
		expect(penContactIntent(2, -1, "pan")).toBe("lasso");
		expect(penContactIntent(32, -1, "space")).toBe("erase");
		expect(penContactIntent(2, -1, "space")).toBe("lasso");
	});

	it("the pdf's no-event call gives the mode the tip, alone", () => {
		expect(penContactIntent(0, -1, "nib")).toBe("ink");
		expect(penContactIntent(0, -1, "eraser")).toBe("erase");
		expect(penContactIntent(0, -1, "lasso")).toBe("lasso");
	});
});


describe("Device side-button choice", () => {
	beforeEach(resetTipModeForTest);
	afterEach(resetTipModeForTest);

	it("starts off before device initialization and retains flag-off lasso", () => {
		expect(sideButtonErasesEnabled()).toBe(false);
		for (const mode of ["nib", "lasso", "pan", "space"] as const) {
			expect(penContactIntent(3, 0, mode)).toBe("lasso");
		}
	});

	it("Flag-on contact erases without changing the selected toolbar mode", () => {
		setSideButtonErases(true);
		for (const mode of ["nib", "eraser", "lasso", "pan", "space"] as const) {
			setTipMode(mode);
			const changed = vi.fn();
			setTipModeListener(changed);
			expect(penContactIntent(3, 0, mode)).toBe("erase");
			expect(tipMode()).toBe(mode);
			expect(changed).not.toHaveBeenCalled();
		}
	});

	it("policy change alone preserves tool and leaves toolbar lasso usable", () => {
		setTipMode("lasso");
		const changed = vi.fn();
		setTipModeListener(changed);
		setSideButtonErases(true);
		expect(tipMode()).toBe("lasso");
		expect(changed).not.toHaveBeenCalled();
		expect(penContactIntent(1, 0, "lasso")).toBe("lasso");
		expect(penContactIntent(1, 0, "nib")).toBe("ink");
		setSideButtonErases(false);
		expect(penContactIntent(3, 0, "nib")).toBe("lasso");
	});
});
