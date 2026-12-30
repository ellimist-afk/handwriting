import { beforeEach, describe, expect, it, vi } from "vitest";

import HandwritingPlugin from "./main";
import {
	clearToolPicked,
	consumeMousePutDown,
	markMousePutDown,
	mouseInkEnabled,
	setMouseInk,
	toolPickedHere,
} from "./inline/MouseInk";
import {
	clearPenHardwareSeen,
	markPenHardwareSeen,
	markPenSeen,
	penHardwareSeen,
	penSeenThisSession,
	resetPenToolsForTest,
} from "./inline/PenToolsMode";
import { addStripSurface, getInlineTool, setInlineTool } from "./inline/InkOverlay";

const proto = HandwritingPlugin.prototype as unknown as {
	enterTipMode(this: unknown, on: boolean): void;
	applyMouseInkUiFanout(this: unknown, on: boolean): void;
	tipModeOffNotice(this: unknown): string;
};

function fakePlugin(): { settings: { mouseInk: boolean }; saves: number } {
	const plugin = Object.create(HandwritingPlugin.prototype) as Record<string, unknown>;
	plugin.settings = { mouseInk: false };
	plugin.saves = 0;
	plugin.persistSettings = (): Promise<void> => {
		plugin.saves = (plugin.saves as number) + 1;
		return Promise.resolve();
	};
	return plugin as unknown as { settings: { mouseInk: boolean }; saves: number };
}

describe("entering a tip mode from a command", () => {
	beforeEach(() => {
		resetPenToolsForTest();
		setMouseInk(false);
	});

	it("turns the mouse into a tip for a user who has not held a pen", () => {
		const plugin = fakePlugin();

		proto.enterTipMode.call(plugin, true);

		expect(mouseInkEnabled()).toBe(true);
		expect(plugin.settings.mouseInk).toBe(false);
		expect(plugin.saves).toBe(0);
	});

	it("is gone at the next launch - the arm was only for this session", () => {
		const plugin = fakePlugin();

		proto.enterTipMode.call(plugin, true);
		expect(mouseInkEnabled()).toBe(true);

		setMouseInk(plugin.settings.mouseInk);

		expect(mouseInkEnabled()).toBe(false);
	});

	it("leaves a pen user's mouse alone", () => {
		markPenSeen();
		const plugin = fakePlugin();

		proto.enterTipMode.call(plugin, true);

		expect(mouseInkEnabled()).toBe(false);
		expect(plugin.settings.mouseInk).toBe(false);
	});

	it("claims nothing when the command is switching a mode OFF", () => {
		const plugin = fakePlugin();

		proto.enterTipMode.call(plugin, false);

		expect(mouseInkEnabled()).toBe(false);
	});

	it("shows the pen UI either way, on or off", () => {
		proto.enterTipMode.call(fakePlugin(), false);
		expect(penSeenThisSession()).toBe(true);

		resetPenToolsForTest();
		setMouseInk(false);
		proto.enterTipMode.call(fakePlugin(), true);
		expect(penSeenThisSession()).toBe(true);
	});
});

describe("applyMouseInkUiFanout: the light repaints on every open strip, not just the editors", () => {
	beforeEach(() => {
		resetPenToolsForTest();
		setMouseInk(false);
	});

	it("turning mouse ink OFF reaches a registered (PDF-like) strip surface immediately", () => {
		markPenHardwareSeen();
		const refresh = vi.fn();
		const undo = addStripSurface(refresh);
		try {
			refresh.mockClear();

			proto.applyMouseInkUiFanout.call(fakePlugin(), false);

			expect(refresh).toHaveBeenCalledTimes(1);
			expect(penHardwareSeen()).toBe(false);
		} finally {
			undo();
		}
	});

	it("turning mouse ink ON reaches a registered (PDF-like) strip surface immediately too", () => {
		const refresh = vi.fn();
		const undo = addStripSurface(refresh);
		try {
			proto.applyMouseInkUiFanout.call(fakePlugin(), true);

			expect(refresh).toHaveBeenCalledTimes(1);
		} finally {
			undo();
		}
	});

	it("OFF does not take the strip away - penSeen (visibility) is untouched", () => {
		markPenSeen();
		const plugin = fakePlugin();

		proto.applyMouseInkUiFanout.call(plugin, false);

		expect(penSeenThisSession()).toBe(true);
	});
});

describe("tipModeOffNotice: what the OFF toast says", () => {
	beforeEach(() => {
		resetPenToolsForTest();
		setMouseInk(false);
		consumeMousePutDown();
		clearPenHardwareSeen();
	});

	it("ordinarily names the nib the tip fell back to", () => {
		setInlineTool("highlighter");
		const plugin = fakePlugin();

		const text = proto.tipModeOffNotice.call(plugin);

		expect(text).toBe(`Handwriting: ${getInlineTool()}`);
		expect(text).toBe("Handwriting: highlighter");
	});

	it("says cursor for a mouse put-down, not the nib's name", () => {
		setInlineTool("highlighter");
		markMousePutDown();
		const plugin = fakePlugin();

		const text = proto.tipModeOffNotice.call(plugin);

		expect(text).toBe("Handwriting: cursor");
		expect(text).not.toBe("Handwriting: highlighter");
	});

	it("consumes the flag - a second OFF toggle right after gets the ordinary wording", () => {
		setInlineTool("pen");
		markMousePutDown();
		const plugin = fakePlugin();

		const first = proto.tipModeOffNotice.call(plugin);
		const second = proto.tipModeOffNotice.call(plugin);

		expect(first).toBe("Handwriting: cursor");
		expect(second).toBe("Handwriting: pen");
	});
});

describe("picking a nib is a pick", () => {
	beforeEach(() => clearToolPicked());

	it("setInlineTool marks the tool picked", () => {
		expect(toolPickedHere()).toBe(false);
		setInlineTool("highlighter");
		expect(toolPickedHere()).toBe(true);
	});

	it("re-picking the tool already held still counts - no early return to hide behind", () => {
		setInlineTool("pen");
		clearToolPicked();
		setInlineTool("pen");
		expect(toolPickedHere()).toBe(true);
	});
});
