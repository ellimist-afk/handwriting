import { describe, expect, it } from "vitest";

import { installKeys } from "./InkOverlayKeys";
import { InkOverlayPlugin } from "./InkOverlay";

const MOVED = ["handleKeyDown", "handlePaste", "handleKeyUp", "offerSnapChip", "takeSnapOffer"] as const;

describe("keyboard and Snap chip methods on the overlay prototype", () => {
	it("load with the keys file imported first, and a moved method runs on a bare overlay", () => {
		expect(typeof installKeys).toBe("function");
		const overlay = Object.create(InkOverlayPlugin.prototype) as InkOverlayPlugin;
		expect(overlay.handlePaste({ clipboardData: null } as unknown as ClipboardEvent)).toBe(false);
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
