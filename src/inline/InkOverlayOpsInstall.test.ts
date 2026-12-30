import { describe, expect, it } from "vitest";

import { installInkOps } from "./InkOverlayOps";
import { InkOverlayPlugin } from "./InkOverlay";
import type { InkOp } from "./InkHistory";
import overlayRaw from "./InkOverlay.ts?raw";

const MOVED = [
	"stampInkIdentity",
	"dispatchInk",
	"opPath",
	"applyInkOp",
	"repaintPath",
	"currentIndexes",
	"moveLive",
	"scheduleRepaint",
] as const;

describe("ink operations on the overlay prototype", () => {
	it("load with the ink ops file imported first, and an op with no record identity and no page id lands at its own path", () => {
		expect(typeof installInkOps).toBe("function");
		const overlay = Object.create(InkOverlayPlugin.prototype) as InkOverlayPlugin;
		const op: InkOp = { type: "add", path: "ops-plain.md", strokes: [] };
		expect(overlay.opPath(op)).toBe("ops-plain.md");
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

	it("hasSelection is still an accessor on the prototype, not a method", () => {
		const d = Object.getOwnPropertyDescriptor(InkOverlayPlugin.prototype, "hasSelection");
		expect(d, "hasSelection is not on the prototype").toBeDefined();
		expect(typeof d!.get, "hasSelection has no getter").toBe("function");
		expect(d!.value, "hasSelection is a data property").toBeUndefined();
	});
});
