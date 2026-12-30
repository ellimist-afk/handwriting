import { describe, expect, it } from "vitest";

import { installGestureEnd } from "./InkOverlayGestureEnd";
import { InkOverlayPlugin } from "./InkOverlay";
import overlayRaw from "./InkOverlay.ts?raw";

const MOVED = [
	"strokeAbandoned",
	"contactEndedWithoutLift",
	"endLiveGestureForHistory",
	"rollbackLiveGesture",
	"restoredByRollback",
	"cancelFingerInkForPinch",
	"resetGestureState",
	"clearAllInk",
] as const;

describe("gesture end and history methods on the overlay prototype", () => {
	it("load with the gesture end file imported first, and Delete all ink refuses a note the overlay is not showing", () => {
		expect(typeof installGestureEnd).toBe("function");
		const overlay = Object.create(InkOverlayPlugin.prototype) as InkOverlayPlugin;
		overlay.filePath = () => "shown.md";
		expect(overlay.clearAllInk("other.md")).toBeNull();
	});

	it("every moved name is a prototype method with a class method's descriptor, and none is left in the class body", () => {
		const text = overlayRaw.replace(/\r\n/g, "\n");
		for (const name of MOVED) {
			const d = Object.getOwnPropertyDescriptor(InkOverlayPlugin.prototype, name);
			expect(d, `${name} is not on the prototype`).toBeDefined();
			expect(typeof d!.value, name).toBe("function");
			expect(
				{ writable: d!.writable, enumerable: d!.enumerable, configurable: d!.configurable },
				name
			).toEqual({ writable: true, enumerable: false, configurable: true });
			expect(new RegExp(`^\\t(private )?${name}\\(`, "m").test(text), `${name} is still declared in the class body`).toBe(false);
		}
	});
});
