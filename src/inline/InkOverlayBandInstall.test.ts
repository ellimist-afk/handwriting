import { describe, expect, it } from "vitest";

import { installBand } from "./InkOverlayBand";
import { InkOverlayPlugin } from "./InkOverlay";
import overlayRaw from "./InkOverlay.ts?raw";

const MOVED = [
	"syncBand",
	"carryBakedPan",
	"slideCommittedPixels",
	"carryBandUnderLock",
	"updateExtent",
	"shrinkSideways",
	"shrinkWhenScrollIsQuiet",
	"bandPlacement",
	"releaseBandMargin",
	"measureBandFreeHeight",
	"holdLeftReserve",
	"dropLeftReserve",
	"ensureScrollableAxis",
	"restoreScrollableAxis",
	"measureReach",
] as const;

describe("scroll band and surface extent methods on the overlay prototype", () => {
	it("load with the band file imported first, and the band placement splits whole px from the fraction on a bare overlay", () => {
		expect(typeof installBand).toBe("function");
		const overlay = Object.create(InkOverlayPlugin.prototype) as InkOverlayPlugin;
		expect(overlay.bandPlacement(3.25, 4.5)).toEqual({ left: "3px", top: "4px", transform: "translate(0.25px, 0.5px)" });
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
