import { describe, expect, it } from "vitest";

import { installZoomApi } from "./InkOverlayZoomApi";
import { InkOverlayPlugin } from "./InkOverlay";

const MOVED = [
	"hostZoomSupported",
	"zoomFormAt",
	"noteScrollbarUnscaled",
	"capturePaperOrigin",
	"ownsNoteViewport",
	"noteViewportOwnLines",
	"getNoteViewportState",
	"applyCanvasMode",
	"endZoomGestureInFlight",
	"retryCanvasOffReset",
	"canvasModeOn",
	"zoomNoteBy",
	"resetNoteZoom",
	"zoomAroundCenter",
	"fitHandwriting",
	"commitCameraScale",
] as const;

describe("viewport and zoom methods on the overlay prototype", () => {
	it("load with the zoom file imported first, and a moved method runs on a bare overlay", () => {
		expect(typeof installZoomApi).toBe("function");
		const overlay = Object.create(InkOverlayPlugin.prototype) as InkOverlayPlugin;
		expect(overlay.retryCanvasOffReset()).toBe(false);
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
