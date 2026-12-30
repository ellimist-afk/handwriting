import { describe, expect, it, vi } from "vitest";

import { installPaperPinch } from "./InkOverlayPaperPinch";
import { InkOverlayPlugin } from "./InkOverlay";

const MOVED = [
	"refreshPinchConstraint",
	"reducePinchConstraint",
	"hideBlankPinchLayers",
	"preparePinchComposite",
	"armPinchLayerRestore",
	"writePaperPan",
	"beginPreviewPaper",
	"writeGridBoxPan",
	"traceSettlePaper",
	"traceSettlePaperFrames",
	"watchPaperKind",
	"syncGridPaperBox",
	"removeGridPaperBox",
	"syncPageGuideBox",
	"followPageGuideInk",
	"writePageGuidePan",
	"removePageGuideBox",
	"markPageGuidesPreview",
	"stopPaperKindWatch",
	"clearScrollerPan",
	"gridBoxPaperStyle",
	"measurePreviewPaperBox",
	"movePreviewPaper",
	"rebasePreviewPaper",
	"previewPaperReadout",
	"startPinchGive",
	"pinchGiveStep",
	"pausePinchGive",
	"resumePinchGive",
	"pinchGiveFrame",
	"finishPinchGive",
	"updatePaperSpacing",
	"writePaperVars",
	"clearOwnPaperVars",
	"putUpHeldRaster",
	"heldRasterSource",
	"placeHeldRasterCanvases",
	"writeHeldRaster",
	"landHeldRaster",
	"takeDownHeldRaster",
] as const;

describe("paper and pinch preview methods on the overlay prototype", () => {
	it("load with the paper file imported first, and a moved method runs on a bare overlay", () => {
		expect(typeof installPaperPinch).toBe("function");
		const overlay = Object.create(InkOverlayPlugin.prototype) as InkOverlayPlugin;
		const disconnect = vi.fn();
		overlay.paperKindWatch = [{ disconnect } as unknown as MutationObserver];
		overlay.paperKindFrame = null;
		overlay.stopPaperKindWatch();
		expect(disconnect).toHaveBeenCalledTimes(1);
		expect(overlay.paperKindWatch).toEqual([]);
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
