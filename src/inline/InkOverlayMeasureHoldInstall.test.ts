import { describe, expect, it } from "vitest";

import { installMeasureHold } from "./InkOverlayMeasureHold";
import { InkOverlayPlugin } from "./InkOverlay";

const MOVED = [
	"armDeferredRepaint",
	"clearDeferredRepaint",
	"holdMeasures",
	"resizeOutOfUpdate",
	"releaseMeasures",
	"rebasePinch",
	"deferPinchRaster",
	"measureOutOfPane",
] as const;

describe("measure hold methods on the overlay prototype", () => {
	it("load with the measure hold file imported first, and a moved method runs on a bare overlay", () => {
		expect(typeof installMeasureHold).toBe("function");
		const overlay = Object.create(InkOverlayPlugin.prototype) as InkOverlayPlugin;
		overlay.repaintDeferredByPinch = true;
		overlay.clearDeferredRepaint();
		expect(overlay.repaintDeferredByPinch).toBe(false);
	});

	it("every moved name is a prototype method with a class method's descriptor", () => {
		for (const name of MOVED) {
			const d = Object.getOwnPropertyDescriptor(InkOverlayPlugin.prototype, name);
			expect(d, `${name} is not on the prototype`).toBeDefined();
			expect(typeof d!.value, name).toBe("function");
			expect(
				{ writable: d!.writable, enumerable: d!.enumerable, configurable: d!.configurable },
				name
			).toEqual({ writable: true, enumerable: false, configurable: true });
		}
	});
});
