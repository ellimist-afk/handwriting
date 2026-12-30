import { describe, expect, it } from "vitest";

import { installLifecycle } from "./InkOverlayLifecycle";
import { InkOverlayPlugin } from "./InkOverlay";

const MOVED = [
	"mount",
	"loadInk",
	"adoptStoredFontRef",
	"releaseHeldFontRef",
	"updateHandwritingPageClass",
	"ensurePenTools",
	"prepareFingerInk",
	"ensurePenToolsInner",
	"releaseBackings",
	"watchBackingRestore",
	"askRestorePass",
	"unwatchBackingRestore",
	"dropRestoredPictures",
	"unmount",
	"destroy",
	"saveNoteCamera",
	"armNoteCameraRestore",
	"restoreNoteCamera",
] as const;

describe("lifecycle methods on the overlay prototype", () => {
	it("load with the lifecycle file imported first, and a moved method runs on a bare overlay", () => {
		expect(typeof installLifecycle).toBe("function");
		const overlay = Object.create(InkOverlayPlugin.prototype) as InkOverlayPlugin;
		expect(overlay.releaseHeldFontRef()).toBe(1);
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
