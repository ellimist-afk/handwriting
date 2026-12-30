import { describe, expect, it } from "vitest";

import { installPanSettle } from "./InkOverlayPanSettle";
import { InkOverlayPlugin } from "./InkOverlay";

const MOVED = [
	"panFloor",
	"writeTextPan",
	"writeViewportPan",
	"observeAboveContent",
	"anchorPanTo",
	"settleBlank",
	"panAxisWindow",
	"paintedColumnMargin",
	"appliedColumnMargin",
	"restColumnAgainstCurrentGrant",
	"columnMarginDebtScrollLeft",
	"columnRestPan",
	"ownLinesPageBoxScrollLeft",
	"columnFitsPane",
	"columnRestCentred",
	"holdOverscrollGive",
	"releaseOverscrollGive",
	"startOverscrollBounce",
	"overscrollBounceReadout",
	"notePanBound",
	"dragGateReadout",
	"panFitReadout",
	"reanchorPan",
	"ownScrollRange",
	"consumeViewportScroll",
	"ownsPanSettle",
	"clearViewportPan",
	"columnMarginLocal",
	"restoreViewportLayout",
	"prepareViewportLayout",
	"scheduleViewportStyleRefresh",
	"refreshViewportColumn",
	"measureNaturalColumn",
	"measureColumnAuto",
	"setViewportScroll",
	"setScrollResidual",
	"hostTransform",
	"scrollbarUnscaleAt",
	"scrollbarLocalAt",
	"placeCanvasLayers",
	"applyViewportBox",
] as const;

describe("pan, overscroll and settle methods on the overlay prototype", () => {
	it("load with the pan file imported first, and a moved method runs on a bare overlay", () => {
		expect(typeof installPanSettle).toBe("function");
		const overlay = Object.create(InkOverlayPlugin.prototype) as InkOverlayPlugin;
		overlay.panBoundHits = 0;
		overlay.panBoundMaxPx = 0;
		overlay.notePanBound(true, 10, 7);
		overlay.notePanBound(true, 4, 5);
		overlay.notePanBound(false, 10, 0);
		expect(overlay.panBoundHits).toBe(2);
		expect(overlay.panBoundMaxPx).toBe(3);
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
