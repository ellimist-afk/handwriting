import { beforeEach, describe, expect, it } from "vitest";

import { InkOverlayPlugin } from "./InkOverlay";
import { setMouseInk } from "./MouseInk";
import {
	penHardwareSeen,
	penSeenThisSession,
	penToolsVisible,
	pointerRaisesPenTools,
	resetPenToolsForTest,
} from "./PenToolsMode";
import { PenSample } from "../input/PointerRouter";

const sample = (): PenSample => ({ x: 10, y: 10, pressure: 0, timestamp: 0, tiltX: 0, tiltY: 0 });

function noteHover(): (pointerType?: string) => void {
	const view = Object.create(InkOverlayPlugin.prototype) as Record<string, unknown>;
	view.ensurePenTools = (): void => undefined;
	view.penCursorEl = null;
	const show = (
		view as unknown as { showPenCursor(s: PenSample, pt?: string): void }
	).showPenCursor.bind(view);
	return (pointerType?: string) => show(sample(), pointerType);
}

describe("the shared predicate: which pointers may raise the pen toolbar", () => {
	beforeEach(() => {
		resetPenToolsForTest();
		setMouseInk(false);
	});

	it("a pen always may", () => {
		expect(pointerRaisesPenTools("pen")).toBe(true);
		setMouseInk(true);
		expect(pointerRaisesPenTools("pen")).toBe(true);
	});

	it("a mouse may only while mouse ink is armed", () => {
		expect(pointerRaisesPenTools("mouse")).toBe(false);
		setMouseInk(true);
		expect(pointerRaisesPenTools("mouse")).toBe(true);
	});

	it("touch never does, armed or not", () => {
		expect(pointerRaisesPenTools("touch")).toBe(false);
		setMouseInk(true);
		expect(pointerRaisesPenTools("touch")).toBe(false);
	});

	it("an absent pointer type never does", () => {
		setMouseInk(true);
		expect(pointerRaisesPenTools(undefined)).toBe(false);
	});
});

describe("the note surface raises the toolbar for a hovering pointer that can ink", () => {
	beforeEach(() => {
		resetPenToolsForTest();
		setMouseInk(false);
	});

	it("a mouse with ink armed raises it, and claims no hardware", () => {
		setMouseInk(true);
		noteHover()("mouse");
		expect(penSeenThisSession()).toBe(true);
		expect(penToolsVisible("auto", false, penSeenThisSession())).toBe(true);
		expect(penHardwareSeen()).toBe(false);
	});

	it("a mouse with ink off raises nothing", () => {
		noteHover()("mouse");
		expect(penSeenThisSession()).toBe(false);
		expect(penHardwareSeen()).toBe(false);
	});

	it("a real pen raises it and claims the hardware", () => {
		noteHover()("pen");
		expect(penHardwareSeen()).toBe(true);
		expect(penSeenThisSession()).toBe(true);
	});

	it("touch raises nothing even with mouse ink armed", () => {
		setMouseInk(true);
		noteHover()("touch");
		expect(penSeenThisSession()).toBe(false);
		expect(penHardwareSeen()).toBe(false);
	});
});
