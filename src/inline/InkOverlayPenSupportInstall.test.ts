import { describe, expect, it } from "vitest";

import { installPenSupport } from "./InkOverlayPenSupport";
import { InkOverlayPlugin } from "./InkOverlay";
import overlayRaw from "./InkOverlay.ts?raw";

const MOVED = [
	"probeSample",
	"panX",
	"panY",
	"restPanX",
	"restPanY",
	"inkPanX",
	"inkPanY",
	"inkInputPanX",
	"inkInputPanY",
	"cancelOverscrollBounce",
	"resumeStrandedPan",
	"firstSettleConsumer",
	"retirePanSettle",
	"startFrameTicker",
	"stopFrameTicker",
	"sayIfPageEmpty",
	"panMove",
	"applyToolbarCorner",
	"refreshStrip",
	"dressTail",
] as const;

describe("pen probe, pan, settle, frame ticker and strip methods on the overlay prototype", () => {
	it("load with the pen support file imported first, and the tail is dressed on a bare overlay", () => {
		expect(typeof installPenSupport).toBe("function");
		const overlay = Object.create(InkOverlayPlugin.prototype) as InkOverlayPlugin;
		overlay.tailWashed = false;
		expect(() => overlay.dressTail(true)).not.toThrow();
		expect(overlay.tailWashed).toBe(true);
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
