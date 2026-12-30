import { beforeEach, describe, expect, it } from "vitest";
import { InkStroke, computeBBox } from "./Stroke";
import { appendInkToPdf } from "./InkPdfAppend";
import { inkToPdf, PDF_PAGE_DARK, PdfPageAssumption, normalizePdfPageAssumption } from "./InkPdf";
import { latin1 } from "../pdf/PdfSyntax";
import { document } from "../../test/pdf-fixture";
import {
	EXPORT_MIN_CONTRAST,
	contrastRatio,
	relativeLuminance,
	resetInkTheme,
} from "./InkTheme";

const NEAR_WHITE = "#f4f4f2";
const STORED_RG = "0.96 0.96 0.95 rg";
const ADAPTED_RG = "0 0 0 rg";
const HIGHLIGHTER_RG = "1 0.84 0.04 rg";

function strokeOf(color: string, tool: "pen" | "highlighter"): InkStroke {
	const points = [0, 1, 2, 3].map((i) => ({ x: 100 + i * 10, y: 200 + i, pressure: 0.5, t: i * 8 }));
	return {
		id: `s-${tool}`,
		tool,
		color,
		width: 3,
		points,
		bbox: computeBBox(points, 3),
		createdAt: 0,
		page: 1,
	};
}

function bytes(src: string): Uint8Array {
	const out = new Uint8Array(src.length);
	for (let i = 0; i < src.length; i++) out[i] = src.charCodeAt(i) & 0xff;
	return out;
}

function flattened(strokes: readonly InkStroke[], mode: PdfPageAssumption = "darken"): string {
	const r = appendInkToPdf(bytes(document(1)), strokes, mode);
	if (!r.ok) throw new Error(`unexpected refusal: ${r.reason}`);
	return latin1(r.bytes);
}

function fills(pdfText: string): [number, number, number][] {
	const out: [number, number, number][] = [];
	const re = /(-?[\d.]+) (-?[\d.]+) (-?[\d.]+) rg/g;
	let m: RegExpExecArray | null;
	while ((m = re.exec(pdfText)) !== null) {
		out.push([Number(m[1]) * 255, Number(m[2]) * 255, Number(m[3]) * 255]);
	}
	return out;
}

describe("flattening onto a page whose colour cannot be known", () => {
	beforeEach(() => {
		resetInkTheme();
	});

	it("ADAPTS by default, which is the answer Alan ruled for the common page", () => {
		const text = flattened([strokeOf(NEAR_WHITE, "pen")]);
		expect(text).toContain(ADAPTED_RG);
		expect(text).not.toContain(STORED_RG);
	});

	it("writes the STORED colour on \"keep\"", () => {
		const text = flattened([strokeOf(NEAR_WHITE, "pen")], "keep");
		expect(text).toContain(STORED_RG);
		expect(text).not.toContain(ADAPTED_RG);
	});

	it("on \"keep\", leaves no grey page worse off than 1.4.12 did", () => {
		const written = fills(flattened([strokeOf(NEAR_WHITE, "pen")], "keep"))[0]!;
		const storedLum = relativeLuminance(0xf4, 0xf4, 0xf2);
		const writtenLum = relativeLuminance(written[0], written[1], written[2]);
		const lost: string[] = [];
		for (let v = 0; v <= 255; v += 5) {
			const pageLum = relativeLuminance(v, v, v);
			const before = contrastRatio(storedLum, pageLum);
			const after = contrastRatio(writtenLum, pageLum);
			if (before >= EXPORT_MIN_CONTRAST && after < EXPORT_MIN_CONTRAST) {
				const hex = `#${v.toString(16).padStart(2, "0").repeat(3)}`;
				lost.push(`${hex} ${before.toFixed(2)} -> ${after.toFixed(2)}`);
			}
		}
		expect(lost).toEqual([]);
	});

	it("never touches the highlighter, which is exempt at the rule's first line", () => {
		expect(flattened([strokeOf("#ffd60a", "highlighter")])).toContain(HIGHLIGHTER_RG);
		expect(flattened([strokeOf("#ffd60a", "highlighter")], "keep")).toContain(HIGHLIGHTER_RG);
		expect(flattened([strokeOf("#ffd60a", "highlighter")], "lighten")).toContain(HIGHLIGHTER_RG);
	});

	it("by default gives up readability on the darkest pages, and that band is known", () => {
		const written = fills(flattened([strokeOf(NEAR_WHITE, "pen")]))[0]!;
		const adaptedLum = relativeLuminance(written[0], written[1], written[2]);
		const storedLum = relativeLuminance(0xf4, 0xf4, 0xf2);
		const lost: string[] = [];
		for (let v = 0; v <= 255; v += 15) {
			const pageLum = relativeLuminance(v, v, v);
			if (
				contrastRatio(storedLum, pageLum) >= EXPORT_MIN_CONTRAST &&
				contrastRatio(adaptedLum, pageLum) < EXPORT_MIN_CONTRAST
			) {
				lost.push(`#${v.toString(16).padStart(2, "0").repeat(3)}`);
			}
		}
		expect(lost).toEqual(["#000000", "#0f0f0f", "#1e1e1e", "#2d2d2d", "#3c3c3c", "#4b4b4b"]);
	});
});

describe("the standalone PDF, which does know its page", () => {
	beforeEach(() => {
		resetInkTheme();
	});

	it("still adapts near-white ink, which is the complaint the slice fixed", () => {
		const text = inkToPdf([strokeOf(NEAR_WHITE, "pen")]);
		expect(text).toContain(ADAPTED_RG);
		expect(text).not.toContain(STORED_RG);
	});

	it("still leaves the highlighter alone", () => {
		expect(inkToPdf([strokeOf("#ffd60a", "highlighter")])).toContain(HIGHLIGHTER_RG);
	});
});

describe("why the flatten path cannot have both", () => {
	it("no luminance reaches 3.08 on white and still matches 1.4.12 on black", () => {
		const storedLum = relativeLuminance(0xf4, 0xf4, 0xf2);
		const blackLum = relativeLuminance(0, 0, 0);
		const whiteLum = relativeLuminance(255, 255, 255);
		const floor = contrastRatio(storedLum, blackLum) * (blackLum + 0.05) - 0.05;
		const ceiling = (whiteLum + 0.05) / 3.08 - 0.05;
		expect(floor).toBeGreaterThan(ceiling);
	});
});

describe("the dark page, which nothing reached before the dropdown", () => {
	beforeEach(() => {
		resetInkTheme();
	});

	const BLACK_INK = "#1c1f26";
	const DARK_PAGE = "#1a1a1a";

	const lumOf = (hex: string): number =>
		relativeLuminance(
			parseInt(hex.slice(1, 3), 16),
			parseInt(hex.slice(3, 5), 16),
			parseInt(hex.slice(5, 7), 16)
		);
	const writtenLum = (mode: PdfPageAssumption): number => {
		const w = fills(flattened([strokeOf(BLACK_INK, "pen")], mode))[0]!;
		return relativeLuminance(w[0], w[1], w[2]);
	};

	it("darken and keep are IDENTICAL for dark ink, and both are unreadable on a dark page", () => {
		const dark = flattened([strokeOf(BLACK_INK, "pen")], "darken");
		const kept = flattened([strokeOf(BLACK_INK, "pen")], "keep");
		expect(fills(dark)[0]).toEqual(fills(kept)[0]);
		const page = lumOf(DARK_PAGE);
		expect(contrastRatio(writtenLum("darken"), page)).toBeLessThan(EXPORT_MIN_CONTRAST);
		expect(contrastRatio(writtenLum("keep"), page)).toBeLessThan(EXPORT_MIN_CONTRAST);
	});

	it("lighten makes that same ink readable on a dark page", () => {
		const page = lumOf(DARK_PAGE);
		const before = contrastRatio(writtenLum("keep"), page);
		const after = contrastRatio(writtenLum("lighten"), page);
		expect(before, "the case this option exists for").toBeLessThan(EXPORT_MIN_CONTRAST);
		expect(after, "and what it is worth").toBeGreaterThanOrEqual(EXPORT_MIN_CONTRAST);
	});

	it("serves the whole plausible dark range, both ends", () => {
		const l = writtenLum("lighten");
		for (const page of ["#000000", "#121212", "#1a1a1a", "#1e1e1e", PDF_PAGE_DARK]) {
			expect(
				contrastRatio(l, lumOf(page)),
				`a dark page at ${page} must be able to carry this ink`
			).toBeGreaterThanOrEqual(EXPORT_MIN_CONTRAST);
		}
	});

	it("gives up mid-grey to white pages in return, and that band is known too", () => {
		const l = writtenLum("lighten");
		const stored = lumOf(BLACK_INK);
		const lost: string[] = [];
		for (let v = 0; v <= 255; v += 15) {
			const page = relativeLuminance(v, v, v);
			if (
				contrastRatio(stored, page) >= EXPORT_MIN_CONTRAST &&
				contrastRatio(l, page) < EXPORT_MIN_CONTRAST
			) {
				lost.push(`#${v.toString(16).padStart(2, "0").repeat(3)}`);
			}
		}
		expect(lost).toEqual([
			"#878787", "#969696", "#a5a5a5", "#b4b4b4",
			"#c3c3c3", "#d2d2d2", "#e1e1e1", "#f0f0f0", "#ffffff",
		]);
	});
});

describe("what an unrecognised stored value means", () => {
	it("falls back to auto for absent, unknown, and wrong-typed values", () => {
		expect(normalizePdfPageAssumption(undefined)).toBe("auto");
		expect(normalizePdfPageAssumption(null)).toBe("auto");
		expect(normalizePdfPageAssumption("")).toBe("auto");
		expect(normalizePdfPageAssumption("DARKEN")).toBe("auto");
		expect(normalizePdfPageAssumption("AUTO")).toBe("auto");
		expect(normalizePdfPageAssumption("invert")).toBe("auto");
		expect(normalizePdfPageAssumption(true)).toBe("auto");
		expect(normalizePdfPageAssumption(0)).toBe("auto");
	});

	it("keeps the two values the row offers", () => {
		expect(normalizePdfPageAssumption("auto")).toBe("auto");
		expect(normalizePdfPageAssumption("keep")).toBe("keep");
	});

	it("reads the two recolor values older builds saved as auto", () => {
		expect(normalizePdfPageAssumption("darken")).toBe("auto");
		expect(normalizePdfPageAssumption("lighten")).toBe("auto");
	});
});
