import { describe, expect, it } from "vitest";
import { appendInkToPdf } from "./InkPdfAppend";
import { pageShade } from "./InkPdfPageShade";
import { type InkStroke, computeBBox } from "./Stroke";
import { pdfPages, readPdf } from "../pdf/PdfSyntax";
import { document, streamObject } from "../../test/pdf-fixture";

function bytesOf(src: string): Uint8Array {
	const out = new Uint8Array(src.length);
	for (let i = 0; i < src.length; i++) out[i] = src.charCodeAt(i) & 0xff;
	return out;
}

function stroke(page: number, color: string, at: readonly [number, number][], tool: "pen" | "highlighter" = "pen"): InkStroke {
	const points = at.map(([x, y], i) => ({ x, y, pressure: 0.5, t: i * 8 }));
	const width = tool === "highlighter" ? 18 : 3;
	return { id: `${page}-${color}-${at[0]![0]}-${at[0]![1]}`, tool, color, width, points, bbox: computeBBox(points, width), createdAt: 0, page };
}

const lineAt = (page: number, color: string, x: number, y: number): InkStroke => stroke(page, color, [[x - 20, y], [x, y + 2], [x + 20, y + 4]]);

function pdf(contents: readonly string[], pageExtra: (i: number) => string = () => ""): Uint8Array {
	const n = contents.length;
	const after = contents.filter((c) => c !== "").map((c) => streamObject(c));
	let next = 3 + n;
	const nums = contents.map((c) => (c === "" ? 0 : next++));
	return bytesOf(document(n, (i) => (nums[i] === 0 ? "" : `/Contents ${nums[i]} 0 R `) + pageExtra(i), "", after));
}

function written(original: Uint8Array, strokes: readonly InkStroke[], mode: "auto" | "darken" | "lighten" | "keep" = "auto"): string[][] {
	const r = appendInkToPdf(original, strokes, mode as never);
	if (!r.ok) throw new Error(r.reason);
	const head = r.bytes.slice(0, original.length);
	expect([...head].every((b, i) => b === original[i]), "the original bytes are the copy's start").toBe(true);
	let tail = "";
	for (const b of r.bytes.slice(original.length)) tail += String.fromCharCode(b);
	const out: string[][] = [];
	for (const m of tail.matchAll(/stream\n([\s\S]*?)\nendstream/g)) {
		const colours = [...m[1]!.matchAll(/(-?[\d.]+) (-?[\d.]+) (-?[\d.]+) rg/g)].map((c) => `${c[1]} ${c[2]} ${c[3]}`);
		if (colours.length > 0) out.push(colours);
	}
	return out;
}

const WHITE_PAGE = "";
const BLACK_PAGE = "0 g 0 0 612 792 re f";
const GREY_PAGE = "0.5 g 0 0 612 792 re f";
const DARK_GREY_PAGE = "0.18 g 0 0 612 792 re f";
const HALF_BOX = "0 g 0 0 306 792 re f";

describe("Ink color in flattened PDFs, Automatic", () => {
	it("writes white and near-white ink on a white page as black, and black and near-black ink on a black page as the light ink", () => {
		const doc = pdf([WHITE_PAGE, WHITE_PAGE, WHITE_PAGE, BLACK_PAGE, BLACK_PAGE]);
		const ink = [
			lineAt(1, "#ffffff", 300, 300),
			lineAt(2, "#f4f4f2", 300, 300),
			lineAt(3, "#dddddd", 300, 300),
			lineAt(4, "#000000", 300, 300),
			lineAt(5, "#1c1f26", 300, 300),
		];
		expect(written(doc, ink)).toEqual([["0 0 0"], ["0 0 0"], ["0 0 0"], ["0.9 0.9 0.9"], ["0.9 0.9 0.9"]]);
	});

	it("writes red as drawn on a white page and on a black page", () => {
		const doc = pdf([WHITE_PAGE, BLACK_PAGE]);
		expect(written(doc, [lineAt(1, "#ff0000", 300, 300), lineAt(2, "#ff0000", 300, 300)])).toEqual([["1 0 0"], ["1 0 0"]]);
	});

	it("writes white and black ink as drawn on a mid grey page", () => {
		const doc = pdf([GREY_PAGE, GREY_PAGE, GREY_PAGE]);
		expect(written(doc, [lineAt(1, "#ffffff", 300, 300), lineAt(2, "#000000", 300, 300), lineAt(3, "#1c1f26", 300, 300)])).toEqual([
			["1 1 1"],
			["0 0 0"],
			["0.11 0.12 0.15"],
		]);
	});

	it("writes graphite, a grey that is not near-black, as drawn on a dark grey page it does not stand out on", () => {
		expect(written(pdf([DARK_GREY_PAGE]), [lineAt(1, "#5f6673", 300, 300), lineAt(1, "#000000", 300, 330)])).toEqual([["0.37 0.4 0.45", "0.9 0.9 0.9"]]);
	});

	it("reads the page where each stroke sits: white ink in a black box stays white, white ink beside it goes black", () => {
		const doc = pdf([HALF_BOX]);
		expect(written(doc, [lineAt(1, "#ffffff", 100, 300), lineAt(1, "#fffffe", 500, 300)])).toEqual([["1 1 1", "0 0 0"]]);
	});

	it("reads the page where each stroke sits on a turned page, as the page is shown", () => {
		const doc = pdf([HALF_BOX], () => "/Rotate 90 ");
		expect(written(doc, [lineAt(1, "#ffffff", 400, 100), lineAt(1, "#fffffe", 400, 500)])).toEqual([["1 1 1", "0 0 0"]]);
	});

	it("writes white ink as black on a page this reader cannot judge, as the shipped default did", () => {
		const image = "q 612 0 0 792 0 0 cm /Im0 Do Q";
		const doc = bytesOf(
			document(1, () => "/Contents 4 0 R /Resources << /XObject << /Im0 5 0 R >> >> ", "", [
				streamObject(image),
				"<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8 /Length 1 >>\nstream\n\u0000\nendstream",
			])
		);
		expect(written(doc, [lineAt(1, "#ffffff", 300, 300)])).toEqual([["0 0 0"]]);
	});

	describe("a page-size black fill inside marked content", () => {
		const layered = (content: string): Uint8Array =>
			bytesOf(
				document(1, () => "/Contents 4 0 R /Resources << /Properties << /MC0 5 0 R >> >> ", "", [
					streamObject(content),
					"<< /Type /OCG /Name (Night) >>",
				])
			);
		const ink = [lineAt(1, "#000000", 300, 300), lineAt(1, "#ffffff", 300, 400)];

		it.each([
			["the fill in a layer", "/OC /MC0 BDC 0 g 0 0 612 792 re f EMC"],
			["the fill in a layer inside other marked content", "/Artifact BMC /OC /MC0 BDC 0 g 0 0 612 792 re f EMC EMC"],
		])("%s, which may be off: black ink stays black and white ink goes black", (_name, content) => {
			expect(written(layered(content), ink)).toEqual([["0 0 0"]]);
		});

		it.each([
			["a tag with properties in line", "/Span << /MCID 0 >> BDC 0 g 0 0 612 792 re f EMC"],
			["a tag with named properties", "/Artifact /MC0 BDC 0 g 0 0 612 792 re f EMC"],
			["a tag alone", "/Artifact BMC 0 g 0 0 612 792 re f EMC"],
		])("%s is read as the page: black ink goes light and white ink stays white", (_name, content) => {
			expect(written(layered(content), ink)).toEqual([["0.9 0.9 0.9", "1 1 1"]]);
		});

		it("the page's shade, which decides how highlights are laid on, reads a layer as if it showed", () => {
			const doc = readPdf(layered("/OC /MC0 BDC 0 g 0 0 612 792 re f EMC"));
			if (!doc.ok) throw new Error(doc.reason);
			const pages = pdfPages(doc.value);
			if (!pages.ok) throw new Error(pages.reason);
			expect(pageShade(doc.value, pages.value[0]!)).toBe("dark");
		});
	});

	it("leaves highlighter as drawn on a white page and on a black page", () => {
		const doc = pdf([WHITE_PAGE, BLACK_PAGE]);
		const hl = (page: number): InkStroke => stroke(page, "#ffd60a", [[100, 200], [300, 204]], "highlighter");
		expect(written(doc, [hl(1), hl(2)])).toEqual([["1 0.84 0.04"], ["1 0.84 0.04"]]);
	});

	it("changes nothing in the strokes it is handed", () => {
		const strokes = [lineAt(1, "#ffffff", 300, 300), lineAt(2, "#000000", 300, 300)];
		const before = JSON.stringify(strokes);
		written(pdf([WHITE_PAGE, BLACK_PAGE]), strokes);
		expect(JSON.stringify(strokes)).toBe(before);
	});

	it("leaves the three other choices writing what they wrote: white ink on a black page", () => {
		const doc = pdf([BLACK_PAGE]);
		const ink = [lineAt(1, "#ffffff", 300, 300)];
		expect([written(doc, ink, "darken"), written(doc, ink, "lighten"), written(doc, ink, "keep")]).toEqual([[["0 0 0"]], [["1 1 1"]], [["1 1 1"]]]);
	});
});
