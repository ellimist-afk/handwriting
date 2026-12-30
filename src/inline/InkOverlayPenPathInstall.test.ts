import { describe, expect, it } from "vitest";

import { installPenPath } from "./InkOverlayPenPath";
import { InkOverlayPlugin } from "./InkOverlay";
import overlayRaw from "./InkOverlay.ts?raw";

const MOVED = [
	"penDown",
	"beginSnapPreview",
	"clearSnapPreview",
	"penRaw",
	"planPredictedTail",
	"schedulePresentProbe",
	"freshFrame",
	"anchorCameraY",
	"recordPenDownState",
	"gainedPressure",
	"penUp",
	"endPenGesture",
	"visibleBandArea",
] as const;

describe("pen path methods on the overlay prototype", () => {
	it("load with the pen path file imported first, and a bare overlay reads no frame and gains the pressure", () => {
		expect(typeof installPenPath).toBe("function");
		const overlay = Object.create(InkOverlayPlugin.prototype) as InkOverlayPlugin;
		expect(overlay.freshFrame()).toBeNull();
		overlay.strokeRawMax = 0;
		overlay.strokeGain = 2;
		expect(overlay.gainedPressure(0.4)).toBe(0.8);
		expect(overlay.strokeRawMax).toBe(0.4);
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
