import { describe, expect, it, vi } from "vitest";

import { installErase } from "./InkOverlayErase";
import { InkOverlayPlugin } from "./InkOverlay";
import type { InkStroke } from "../ink/Stroke";
import overlayRaw from "./InkOverlay.ts?raw";

const MOVED = [
	"eraseCandidates",
	"eraseAt",
] as const;

describe("eraser methods on the overlay prototype", () => {
	it("load with the eraser file imported first, and a clean index answers the query without a rebuild", () => {
		expect(typeof installErase).toBe("function");
		const overlay = Object.create(InkOverlayPlugin.prototype) as InkOverlayPlugin;
		const known = [{ id: "erase-known" }] as unknown as readonly InkStroke[];
		const query = vi.fn(() => known);
		const rebuild = vi.fn();
		overlay.indexDirty = false;
		overlay.strokeIndex = { query, rebuild } as unknown as InkOverlayPlugin["strokeIndex"];
		expect(overlay.eraseCandidates({ x: 10, y: 20 }, 5)).toBe(known);
		expect(query).toHaveBeenCalledTimes(1);
		expect(rebuild).not.toHaveBeenCalled();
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
