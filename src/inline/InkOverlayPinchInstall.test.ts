import { describe, expect, it } from "vitest";

import { installPinch } from "./InkOverlayPinch";
import { InkOverlayPlugin } from "./InkOverlay";

const MOVED = [
	"pinch",
	"flushPinch",
	"applyPinchScale",
	"columnLocalAt",
	"contentTopLocalAt",
	"rasterPanTarget",
	"bakeCanCarry",
	"rasterPanNeedsBake",
	"restorePinchLayers",
	"markCommittedPaint",
	"unpanX",
	"documentTopUnpanned",
	"captureRasterColumn",
	"applyPreviewInkOffset",
	"writeInkLayerTransform",
	"onContentResize",
	"endPreviewPaper",
	"panSizer",
	"clearPreviewInkOffset",
	"pageContentWidth",
] as const;

describe("pinch core methods on the overlay prototype", () => {
	it("load with the pinch file imported first, and a moved method runs on a bare overlay", () => {
		expect(typeof installPinch).toBe("function");
		const overlay = Object.create(InkOverlayPlugin.prototype) as InkOverlayPlugin;
		expect(overlay.unpanX(null)).toBeNull();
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
