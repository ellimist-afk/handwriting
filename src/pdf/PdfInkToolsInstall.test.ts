import { describe, expect, it } from "vitest";

import { installPdfTools } from "./PdfInkTools";
import { PdfInkController } from "./PdfInkController";

const MOVED = [
	"ensureTools",
	"ensureToolsInner",
	"buildTools",
	"stripExec",
	"refreshStrip",
	"mount",
	"unmount",
	"forgetHistory",
] as const;

describe("tools and lifecycle methods on the pdf controller prototype", () => {
	it("load with the tools file imported first, and a moved method runs on a bare controller", () => {
		expect(typeof installPdfTools).toBe("function");
		const controller = Object.create(PdfInkController.prototype) as PdfInkController;
		controller.mounted = false;
		controller.tools = null;
		expect(() => controller.ensureToolsInner()).not.toThrow();
		expect(controller.tools).toBeNull();
	});

	it("every moved name is a prototype method with a class method's descriptor", () => {
		for (const name of MOVED) {
			const d = Object.getOwnPropertyDescriptor(PdfInkController.prototype, name);
			expect(d, `${name} is not on the prototype`).toBeDefined();
			expect(typeof d!.value, name).toBe("function");
			expect(
				{ writable: d!.writable, enumerable: d!.enumerable, configurable: d!.configurable },
				name
			).toEqual({ writable: true, enumerable: false, configurable: true });
		}
	});
});
