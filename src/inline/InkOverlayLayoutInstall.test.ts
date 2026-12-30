import { describe, expect, it } from "vitest";

import { installLayout } from "./InkOverlayLayout";
import { InkOverlayPlugin } from "./InkOverlay";

const MOVED = [
	"watchResolution",
	"unwatchResolution",
	"replayDeferredResize",
	"handleResize",
	"resolveColumnLeft",
	"columnLeft",
	"originLineResized",
	"watchOriginLine",
	"originStyle",
	"ownedColumnLayoutLeft",
	"canonicalCameraY",
	"gateAnchorParity",
	"anchorTopExactOnZoomHost",
	"zoomRectExactLimit",
] as const;

describe("resize and column layout methods on the overlay prototype", () => {
	it("load with the layout file imported first, and a moved method runs on a bare overlay", () => {
		expect(typeof installLayout).toBe("function");
		const overlay = Object.create(InkOverlayPlugin.prototype) as InkOverlayPlugin;
		expect(overlay.zoomRectExactLimit()).toBe(2 ** 18);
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
