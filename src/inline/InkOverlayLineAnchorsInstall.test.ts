import { describe, expect, it } from "vitest";

import { installLineAnchors } from "./InkOverlayLineAnchors";
import { InkOverlayPlugin } from "./InkOverlay";

const MOVED = [
	"lineWindowMeasured",
	"readLineSignature",
	"lineSignatureMeasured",
	"requestLineSignature",
	"updateLineAnchors",
	"lineAnchorsDrawn",
	"lineAnchorInkLoaded",
	"armLineAnchorPass",
	"lineAnchorsMoved",
	"lineOnScreen",
	"lineLayout",
	"noteStrokes",
	"lineAnchorDy",
	"retakeLineAnchors",
	"followDocChanged",
	"followRefAt",
	"requestFollowMeasure",
] as const;

describe("line anchor methods on the overlay prototype", () => {
	it("load with the line anchor file imported first, and a moved method runs on a bare overlay", () => {
		expect(typeof installLineAnchors).toBe("function");
		const overlay = Object.create(InkOverlayPlugin.prototype) as InkOverlayPlugin;
		expect(overlay.lineLayout()).toBeNull();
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
