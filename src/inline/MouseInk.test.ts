import { beforeEach, describe, expect, it } from "vitest";
import {
	clearToolPicked,
	markToolPicked,
	mouseActsAsPen,
	mouseDrawsFromLitTool,
	mouseInkEnabled,
	setMouseInk,
	toolIsLit,
	toolPickedHere,
} from "./MouseInk";
import { penInkEnabled, resetPenInkForTest, setPenInk } from "./PenInk";
import {
	deviceHasNeverSeenAPen,
	markPenHardwareSeen,
	releaseMouseInkQuietly,
	resetPenToolsForTest,
} from "./PenToolsMode";

beforeEach(() => {
	setMouseInk(false);
	resetPenToolsForTest();
	resetPenInkForTest();
	clearToolPicked();
});

describe("mouseDrawsFromLitTool: the four cases, pure", () => {
	it("a device that has seen a pen: false, tool lit or not - this predicate never grants it", () => {
		expect(mouseDrawsFromLitTool(false, false)).toBe(false);
		expect(mouseDrawsFromLitTool(false, true)).toBe(false);
	});

	it("pen-less, nothing lit: false - nothing for the mouse to draw with", () => {
		expect(mouseDrawsFromLitTool(true, false)).toBe(false);
	});

	it("pen-less, a tool lit: true - the lit tool IS what the mouse now draws with", () => {
		expect(mouseDrawsFromLitTool(true, true)).toBe(true);
	});
});

describe("mouseActsAsPen: widened without disturbing the explicit switch", () => {
	it("a plain mouse with the persisted/armed switch off and no new grant: false, as ever", () => {
		expect(mouseActsAsPen("mouse")).toBe(false);
		expect(mouseActsAsPen("mouse", false, false)).toBe(false);
	});

	it("the explicit switch alone still wins, exactly as before this rule existed", () => {
		setMouseInk(true);
		expect(mouseActsAsPen("mouse")).toBe(true);
		expect(mouseActsAsPen("mouse", false, false)).toBe(true);
	});

	it("pen-less with a tool lit grants the mouse the tip, with the persisted switch untouched", () => {
		expect(mouseActsAsPen("mouse", true, true)).toBe(true);
		expect(mouseInkEnabled()).toBe(false);
	});

	it("a device that has seen a pen gets no grant from a lit tool alone", () => {
		expect(mouseActsAsPen("mouse", true, false)).toBe(false);
	});

	it("pen-less with nothing lit: still false - text selection, not a stray grant", () => {
		expect(mouseActsAsPen("mouse", false, true)).toBe(false);
	});

	it("never fires for a real pen or touch pointer, regardless of the new grant", () => {
		expect(mouseActsAsPen("pen", true, true)).toBe(false);
		expect(mouseActsAsPen("touch", true, true)).toBe(false);
		expect(mouseActsAsPen(undefined, true, true)).toBe(false);
	});
});

describe("the addendum's own case: pen-less at reset, a tool already lit, answers 'draws'", () => {
	it("needs no arm step - the answer falls out of the device flag and the lit tool alone", () => {
		expect(deviceHasNeverSeenAPen()).toBe(true);
		const toolLit = true;
		expect(mouseDrawsFromLitTool(deviceHasNeverSeenAPen(), toolLit)).toBe(true);
		expect(mouseActsAsPen("mouse", toolLit, deviceHasNeverSeenAPen())).toBe(true);
	});
});

describe("toolIsLit: pen ink enabled AND a tool picked, both halves required", () => {
	it("launch: pen ink on by default, nothing picked - not lit", () => {
		expect(penInkEnabled()).toBe(true);
		expect(toolPickedHere()).toBe(false);
		expect(toolIsLit(penInkEnabled())).toBe(false);
	});

	it("a pick with pen ink on: lit", () => {
		markToolPicked();
		expect(toolIsLit(true)).toBe(true);
	});

	it("a pick in keyboard mode: not lit - the caller's own pen-ink read still gates it", () => {
		markToolPicked();
		expect(toolIsLit(false)).toBe(false);
	});

	it("no pick, pen ink off: not lit, for both reasons at once", () => {
		expect(toolIsLit(false)).toBe(false);
	});
});

describe("the whole cross: pen-seen x picked x pen-ink, mouse-ink switch off", () => {
	const draws = (): boolean =>
		mouseActsAsPen("mouse", toolIsLit(penInkEnabled()), deviceHasNeverSeenAPen());

	const set = (penSeen: boolean, picked: boolean, penInk: boolean): void => {
		if (penSeen) markPenHardwareSeen();
		if (picked) markToolPicked();
		setPenInk(penInk);
	};

	it("pen-less, nothing picked, pen ink on: SELECTS TEXT - the defect, straight from launch", () => {
		set(false, false, true);
		expect(draws()).toBe(false);
	});

	it("pen-less, picked, pen ink on: DRAWS - the ruling's own case", () => {
		set(false, true, true);
		expect(draws()).toBe(true);
	});

	it("pen-less, nothing picked, pen ink off: selects text", () => {
		set(false, false, false);
		expect(draws()).toBe(false);
	});

	it("pen-less, picked, then pen ink off: selects text - keyboard mode unpicks", () => {
		set(false, true, false);
		expect(toolPickedHere()).toBe(false);
		expect(draws()).toBe(false);
	});

	it("pen seen, nothing picked, pen ink on: no grant - the explicit switch is their only way in", () => {
		set(true, false, true);
		expect(draws()).toBe(false);
	});

	it("pen seen, picked, pen ink on: still no grant - a pen device's mouse is left alone", () => {
		set(true, true, true);
		expect(draws()).toBe(false);
	});

	it("pen seen, nothing picked, pen ink off: no grant", () => {
		set(true, false, false);
		expect(draws()).toBe(false);
	});

	it("pen seen, picked, pen ink off: no grant", () => {
		set(true, true, false);
		expect(draws()).toBe(false);
	});
});

describe("the unpick edges", () => {
	it("the mouse put-down unpicks, so the mouse goes back to selecting text", () => {
		markToolPicked();
		expect(mouseActsAsPen("mouse", toolIsLit(true), deviceHasNeverSeenAPen())).toBe(true);
		releaseMouseInkQuietly();
		expect(toolPickedHere()).toBe(false);
		expect(mouseActsAsPen("mouse", toolIsLit(true), deviceHasNeverSeenAPen())).toBe(false);
	});

	it("pen-off unpicks rather than masking: coming back to pen ink lights nothing", () => {
		markToolPicked();
		setPenInk(false);
		setPenInk(true);
		expect(penInkEnabled()).toBe(true);
		expect(toolPickedHere()).toBe(false);
		expect(mouseActsAsPen("mouse", toolIsLit(true), deviceHasNeverSeenAPen())).toBe(false);
	});

	it("neither edge touches the explicit mouse-ink switch's own answer", () => {
		setMouseInk(true);
		markToolPicked();
		releaseMouseInkQuietly();
		setMouseInk(true);
		setPenInk(false);
		expect(mouseInkEnabled()).toBe(true);
	});
});
