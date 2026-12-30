import { describe, expect, it } from "vitest";

import { installExtent } from "./InkOverlayExtent";
import { InkOverlayPlugin } from "./InkOverlay";
import overlayRaw from "./InkOverlay.ts?raw";

const MOVED = [
	"extentBuildAllowed",
	"armExtentBuild",
	"scheduleExtentPiece",
	"extentPieceAllowed",
	"extentBuildHolds",
	"runExtentPiece",
	"dropExtentBuild",
	"usableExtent",
	"extentHolds",
	"extentToStandIn",
	"takeStandIn",
	"usableStandIn",
	"dropStandIn",
	"retryStandInLater",
	"repaintOverStandIn",
	"copyFromStandIn",
	"standInMarkNow",
	"standInMarkHolds",
	"extentHoldsStore",
	"drawIntoExtent",
	"copyFromExtent",
] as const;

describe("extent raster and stand-in methods on the overlay prototype", () => {
	it("load with the extent file imported first, and the build gate reads its five fields on a bare overlay", () => {
		expect(typeof installExtent).toBe("function");
		const overlay = Object.create(InkOverlayPlugin.prototype) as InkOverlayPlugin;
		Object.assign(overlay, { cssScale: 0.5, repaintScrollOnly: false, frame: { locked: false }, builder: null, bounceState: null });
		expect(overlay.extentBuildAllowed()).toBe(true);
		overlay.cssScale = 1;
		expect(overlay.extentBuildAllowed()).toBe(false);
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
