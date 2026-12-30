import { describe, expect, it } from "vitest";

import { installPdfTrace } from "./PdfInkTrace";
import { PdfInkController } from "./PdfInkController";
import controllerRaw from "./PdfInkController.ts?raw";

const MOVED = [
	"recordDown",
	"recordDownUnsafe",
	"describe",
	"tracePenDown",
	"traceRawBatch",
	"describeReticleOutcome",
	"recordReticleOutcome",
	"startFrameTicker",
	"stopFrameTicker",
	"endMetrics",
	"tracePenUp",
] as const;

describe("trace and metrics methods on the pdf controller prototype", () => {
	it("load with the trace file imported first, and a moved method runs on a bare controller", () => {
		expect(typeof installPdfTrace).toBe("function");
		const controller = Object.create(PdfInkController.prototype) as PdfInkController;
		expect(controller.describeReticleOutcome(null)).toBe("reticle=not-attempted");
		expect(controller.describeReticleOutcome("off")).toBe("reticle=skipped reason=off");
		controller.frameTicking = true;
		controller.stopFrameTicker();
		expect(controller.frameTicking).toBe(false);
	});

	it("every moved name is a prototype method with a class method's descriptor, and none is left in the class body", () => {
		const text = controllerRaw.replace(/\r\n/g, "\n");
		for (const name of MOVED) {
			const d = Object.getOwnPropertyDescriptor(PdfInkController.prototype, name);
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
