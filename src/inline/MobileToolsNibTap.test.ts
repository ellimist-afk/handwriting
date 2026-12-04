import { describe, it, expect } from "vitest";
import { codeOnly } from "../CodeOnly";
import noteSrc from "./InkOverlayLifecycle.ts?raw";
import pdfSrc from "../pdf/PdfInkTools.ts?raw";
import slidesSrc from "../slides/SlidesTools.ts?raw";

/** The finger put-down calls the strip host's quiet release; the note, PDF and slides hosts must all wire it to the one that repaints every strip. */
describe("finger put-down on a lit nib: note, PDF and slides strips alike", () => {
	it("each surface wires disarmMouseInkQuietly to releaseMouseInkQuietlyEverywhere", () => {
		const wired = /disarmMouseInkQuietly:\s*(?:\(\)\s*=>\s*)?releaseMouseInkQuietlyEverywhere\b/;
		expect({
			note: wired.test(codeOnly(noteSrc)),
			pdf: wired.test(codeOnly(pdfSrc)),
			slides: wired.test(codeOnly(slidesSrc)),
		}).toEqual({ note: true, pdf: true, slides: true });
	});
});
