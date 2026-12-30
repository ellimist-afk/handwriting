import { describe, expect, it } from "vitest";

import { installPdfBand, OVERLAY_CLASS } from "./PdfInkBand";
import { PdfInkController } from "./PdfInkController";
import controllerRaw from "./PdfInkController.ts?raw";

const MOVED = [
	"sync",
	"pageWidthPt",
	"isRotated",
	"frameBox",
	"owns",
	"ensureOverlay",
	"pageElement",
	"wetOn",
	"backingFor",
	"bandBoxFor",
	"surfaceBacking",
	"wetGestureLive",
	"syncBand",
	"attachPair",
	"placeBanded",
	"bandTransform",
	"detachPairFrom",
	"dropPair",
	"restoreSelectionOutline",
	"paint",
	"drawCommitted",
] as const;

describe("band, sync and paint methods on the pdf controller prototype", () => {
	it("load with the band file imported first, and a moved method runs on a bare controller", () => {
		expect(typeof installPdfBand).toBe("function");
		expect(OVERLAY_CLASS).toBe("handwriting-pdf-ink");
		const controller = Object.create(PdfInkController.prototype) as PdfInkController;
		controller.rotated = new Set([1]);
		expect(controller.isRotated(1)).toBe(true);
		expect(controller.isRotated(2)).toBe(false);
		controller.pair = null;
		expect(controller.wetOn(1)).toBeNull();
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
