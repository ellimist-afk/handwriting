import { describe, expect, it } from "vitest";

import * as buttons from "./MobileToolsButtons";
import * as strip from "./MobileTools";
import { markPenHardwareSeen } from "./PenToolsMode";

const MOVED = [
	"PEN_INK_TOGGLE",
	"DEFAULT_FOLD_ORDER",
	"normalizeFoldOrder",
	"stripButtonFace",
	"stripBuildsButton",
	"NEVER_FOLDING_FACES",
	"nibIsLit",
	"nibInkColor",
] as const;

const fakeHost = (over: Record<string, unknown> = {}): strip.MobileToolsHost =>
	({
		eraserOn: () => false,
		lassoOn: () => false,
		spaceOn: () => false,
		panOn: () => false,
		activeTool: () => "pen",
		penInksHere: () => true,
		mouseInkOn: () => false,
		...over,
	}) as unknown as strip.MobileToolsHost;

describe("MobileTools.ts re-exports the strip's button table from MobileToolsButtons.ts", () => {
	it("loads with the new file imported first", () => {
		expect(buttons.BUTTONS).toBeDefined();
		expect(strip.DEFAULT_FOLD_ORDER).toBe(buttons.DEFAULT_FOLD_ORDER);
	});

	it.each(MOVED)("%s is one copy, the same from both files", (name) => {
		const fromButtons = (buttons as Record<string, unknown>)[name];
		const fromStrip = (strip as Record<string, unknown>)[name];
		expect(fromButtons).toBeDefined();
		expect(fromStrip).toBe(fromButtons);
	});

	it("the table has its fourteen buttons", () => {
		expect(buttons.BUTTONS.length).toBe(14);
	});

	it("normalizeFoldOrder repairs a bad list to every default id once", () => {
		const fixed = strip.normalizeFoldOrder(["no-such-id", 7, null]);
		expect(fixed).toEqual([...buttons.DEFAULT_FOLD_ORDER]);
		expect(strip.normalizeFoldOrder("not a list")).toEqual([...buttons.DEFAULT_FOLD_ORDER]);
	});

	it("stripButtonFace answers the pen button and nothing for an unknown id", () => {
		const face = strip.stripButtonFace("handwriting:inline-tool-pen");
		expect(face?.commandId).toBe("handwriting:inline-tool-pen");
		expect(face?.inkTool).toBe("pen");
		expect(strip.stripButtonFace("handwriting:no-such-button")).toBeNull();
	});

	it("nibIsLit reads the host: lit once a pen was seen, dark when another mode owns the tip", () => {
		markPenHardwareSeen();
		expect(strip.nibIsLit(fakeHost(), "pen")).toBe(true);
		expect(strip.nibIsLit(fakeHost({ eraserOn: () => true }), "pen")).toBe(false);
		expect(strip.nibIsLit(fakeHost({ activeTool: () => "highlighter" }), "pen")).toBe(false);
	});
});
