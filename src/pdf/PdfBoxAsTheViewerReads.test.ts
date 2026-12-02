/** Page boxes the viewer sets aside, boxes it accepts, and where the flattened copy puts the ink on each. */
import { describe, expect, it } from "vitest";
import { InkStroke, computeBBox } from "../ink/Stroke";
import { appendInkToPdf } from "../ink/InkPdfAppend";
import { PdfDoc, asRef, bytesOf, dictEntries, objectBody, pdfPages, readPdf } from "./PdfSyntax";
import { document } from "../../test/pdf-fixture";

type Box = { x: number; y: number; w: number; h: number };

const LETTER: Box = { x: 0, y: 0, w: 612, h: 792 };
const A4: Box = { x: 0, y: 0, w: 595, h: 842 };

function read(src: string): PdfDoc {
	const doc = readPdf(bytesOf(src));
	if (!doc.ok) throw new Error(`premise: the source does not read: ${doc.reason}`);
	return doc.value;
}

/** The one page's box and turn, or the refusal's reason. */
function pageOf(src: string): { box: Box; rotate: number } | string {
	const pages = pdfPages(read(src));
	return pages.ok ? { box: pages.value[0]!.box, rotate: pages.value[0]!.rotate } : `refused: ${pages.reason}`;
}

function boxOfPage(src: string): Box | string {
	const p = pageOf(src);
	return typeof p === "string" ? p : p.box;
}

/** A one-page document whose page writes `media` (null: none) and the page keys `extra`. */
function onePage(media: string | null, extra = "", tree = "", after: readonly string[] = []): string {
	return document(1, () => extra, tree, after, media);
}

function stroke(at: readonly [number, number][]): InkStroke {
	const points = at.map(([x, y], i) => ({ x, y, pressure: 0.5, t: i * 8 }));
	return { id: "s-1", tool: "pen", color: "#202020", width: 3, points, bbox: computeBBox(points, 3), createdAt: 0, page: 1 };
}

/** A short stroke centred on (115, 201.5) of the stored frame: the page as the viewer showed it. */
const inked = (): InkStroke =>
	stroke([
		[100, 200],
		[115, 201.5],
		[130, 203],
	]);

/** The page's own ink: the last stream in its content list, as written. */
function inkStream(doc: PdfDoc, pageNum: number): string {
	const contents = dictEntries(objectBody(doc, pageNum)!).get("/Contents")!;
	const refs = contents.match(/\d+ 0 R/g) ?? [];
	const num = asRef(refs[refs.length - 1]!)!;
	const from = doc.text(doc.offsets.get(num)!, doc.bytes.length);
	const start = from.indexOf("stream\n");
	return from.slice(start + "stream\n".length, from.indexOf("\nendstream", start));
}

type M = [number, number, number, number, number, number];

/** Every path point of a content stream, in page space: the stream's own `cm`s applied in order. */
function placedPoints(content: string): Array<[number, number]> {
	const out: Array<[number, number]> = [];
	const stack: M[] = [];
	let ctm: M = [1, 0, 0, 1, 0, 0];
	let nums: number[] = [];
	const map = (x: number, y: number): [number, number] => [ctm[0] * x + ctm[2] * y + ctm[4], ctm[1] * x + ctm[3] * y + ctm[5]];
	for (const t of content.split(/\s+/).filter((s) => s !== "")) {
		const n = Number(t);
		if (/^[-+.\d]/.test(t) && Number.isFinite(n)) {
			nums.push(n);
			continue;
		}
		if (t === "q") stack.push(ctm);
		else if (t === "Q") ctm = stack.pop() ?? [1, 0, 0, 1, 0, 0];
		else if (t === "cm") {
			const [a, b, c, d, e, f] = nums.slice(-6) as M;
			ctm = [
				a * ctm[0] + b * ctm[2],
				a * ctm[1] + b * ctm[3],
				c * ctm[0] + d * ctm[2],
				c * ctm[1] + d * ctm[3],
				e * ctm[0] + f * ctm[2] + ctm[4],
				e * ctm[1] + f * ctm[3] + ctm[5],
			];
		} else if (t === "m" || t === "l" || t === "c" || t === "v" || t === "y") {
			for (let i = 0; i + 1 < nums.length; i += 2) out.push(map(nums[i]!, nums[i + 1]!));
		}
		nums = [];
	}
	return out;
}

/** Where the copy puts the centre of the stroke, to a tenth, or the refusal's reason. */
function copied(src: string): [number, number] | string {
	const r = appendInkToPdf(bytesOf(src), [inked()]);
	if (!r.ok) return `refused: ${r.reason}`;
	const doc = readPdf(r.bytes);
	if (!doc.ok) return `the copy does not read back: ${doc.reason}`;
	const pts = placedPoints(inkStream(doc.value, 3));
	if (pts.length === 0) return "the copy holds no ink";
	const xs = pts.map((p) => p[0]);
	const ys = pts.map((p) => p[1]);
	const tenth = (v: number) => Math.round(v * 10) / 10;
	return [tenth((Math.min(...xs) + Math.max(...xs)) / 2), tenth((Math.min(...ys) + Math.max(...ys)) / 2)];
}

const near = (got: [number, number] | string, want: [number, number]): boolean =>
	typeof got !== "string" && Math.abs(got[0] - want[0]) <= 3 && Math.abs(got[1] - want[1]) <= 3;

// The stored (115, 201.5), flipped into PDF space on the page the viewer showed.
const ON_LETTER: [number, number] = [115, 792 - 201.5];
const ON_A4: [number, number] = [115, 842 - 201.5];

describe("a page box the viewer does not accept is read as the viewer reads it", () => {
	it("a media box of five numbers, or with a name among them, is the viewer's Letter page", () => {
		for (const media of ["[0 0 595 842 0]", "[0 0 595 /X 842]"]) {
			const src = onePage(media);
			expect.soft(boxOfPage(src), `/MediaBox ${media} read as`).toEqual(LETTER);
			const got = copied(src);
			expect.soft(near(got, ON_LETTER), `/MediaBox ${media}: ink centre ${JSON.stringify(got)}, Letter puts it at ${JSON.stringify(ON_LETTER)}`).toBe(true);
		}
	});

	it("a media box with no width or no height is the viewer's Letter page", () => {
		for (const media of ["[0 0 612 0]", "[0 0 0 0]", "[0 0 0 792]", "[10 500 300 500]"]) {
			const src = onePage(media);
			expect.soft(boxOfPage(src), `/MediaBox ${media} read as`).toEqual(LETTER);
			const got = copied(src);
			expect.soft(near(got, ON_LETTER), `/MediaBox ${media}: ink centre ${JSON.stringify(got)}, Letter puts it at ${JSON.stringify(ON_LETTER)}`).toBe(true);
		}
	});

	it("a media box of fewer than four numbers, or not an array, is the viewer's Letter page, not a refusal", () => {
		for (const media of ["[0 0 612]", "[]", "612", "null"]) {
			const src = onePage(media);
			expect.soft(boxOfPage(src), `/MediaBox ${media} read as`).toEqual(LETTER);
			const got = copied(src);
			expect.soft(near(got, ON_LETTER), `/MediaBox ${media}: ink centre ${JSON.stringify(got)}, Letter puts it at ${JSON.stringify(ON_LETTER)}`).toBe(true);
		}
	});

	it("a crop box the viewer does not accept is the media box", () => {
		for (const crop of ["[50 50 400 500 0]", "[50 50 /X 400 500]", "[50 50 400 50]", "[50 50 400]"]) {
			const src = onePage("[0 0 595 842]", `/CropBox ${crop} `);
			expect.soft(boxOfPage(src), `/CropBox ${crop} on an A4 media box read as`).toEqual(A4);
			const got = copied(src);
			expect.soft(near(got, ON_A4), `/CropBox ${crop}: ink centre ${JSON.stringify(got)}, the A4 media box puts it at ${JSON.stringify(ON_A4)}`).toBe(true);
		}
	});

	it("a box item written as a reference reads as the number it points at, one hop, and as nothing when it points at no number", () => {
		const media = onePage("[0 0 595 4 0 R]", "", "", ["842"]);
		expect.soft(boxOfPage(media), "/MediaBox [0 0 595 4 0 R], 4 = 842, read as").toEqual(A4);
		const got = copied(media);
		expect.soft(near(got, ON_A4), `ink centre ${JSON.stringify(got)}, A4 puts it at ${JSON.stringify(ON_A4)}`).toBe(true);
		const crop = onePage("[0 0 612 792]", "/CropBox [36 36 576 4 0 R] ", "", ["756"]);
		expect.soft(boxOfPage(crop), "/CropBox [36 36 576 4 0 R], 4 = 756, read as").toEqual({ x: 36, y: 36, w: 540, h: 720 });
		const notANumber = onePage("[0 0 595 4 0 R]", "", "", ["/Foo"]);
		expect.soft(boxOfPage(notANumber), "/MediaBox [0 0 595 4 0 R], 4 = /Foo, read as").toEqual(LETTER);
		// The viewer fetches an item once: a reference to a reference is not a number.
		const twoHops = onePage("[0 0 595 4 0 R]", "", "", ["5 0 R", "842"]);
		expect.soft(boxOfPage(twoHops), "/MediaBox [0 0 595 4 0 R], 4 = 5 0 R, 5 = 842, read as").toEqual(LETTER);
	});
});

describe("every box the viewer accepts reads as before", () => {
	it("media boxes read exactly as written, normalized", () => {
		const cases: Array<[string, Box]> = [
			["[0 0 612 792]", LETTER],
			["[0 0 595.28 841.89]", { x: 0, y: 0, w: 595.28, h: 841.89 }],
			["[100 200 712 992]", { x: 100, y: 200, w: 612, h: 792 }],
			["[-50 -50 562 742]", { x: -50, y: -50, w: 612, h: 792 }],
			["[612 792 0 0]", LETTER],
			["[595 842 0 0]", A4],
			["[712 992 100 200]", { x: 100, y: 200, w: 612, h: 792 }],
			["[-.5 -.5 611.5 791.5]", { x: -0.5, y: -0.5, w: 612, h: 792 }],
			["[ 0 0\n612 792 ]", LETTER],
			["[0.0 0.0 612.0 792.0]", LETTER],
			["[+0 +0 612. 792.]", LETTER],
		];
		for (const [media, want] of cases) expect.soft(boxOfPage(onePage(media)), `/MediaBox ${JSON.stringify(media)} read as`).toEqual(want);
	});

	it("a crop box reads as its overlap with the media box, and as the media box where they do not meet", () => {
		const cases: Array<[string, Box]> = [
			["[36 36 576 756]", { x: 36, y: 36, w: 540, h: 720 }],
			["[576 756 36 36]", { x: 36, y: 36, w: 540, h: 720 }],
			["[-10 -10 700 900]", LETTER],
			["[300 400 900 1000]", { x: 300, y: 400, w: 312, h: 392 }],
			["[700 900 800 1000]", LETTER],
		];
		for (const [crop, want] of cases) expect.soft(boxOfPage(onePage("[0 0 612 792]", `/CropBox ${crop} `)), `/CropBox ${crop} read as`).toEqual(want);
	});

	it("turned pages keep their box and turn", () => {
		for (const r of [90, 180, 270]) {
			expect.soft(pageOf(onePage("[0 0 612 792]", `/Rotate ${r} `)), `/Rotate ${r}`).toEqual({ box: LETTER, rotate: r });
			expect.soft(pageOf(onePage("[100 200 712 992]", `/Rotate ${r} `)), `/Rotate ${r}, offset origin`).toEqual({ box: { x: 100, y: 200, w: 612, h: 792 }, rotate: r });
		}
	});

	it("an inherited box and a box written as a reference read as before", () => {
		expect.soft(boxOfPage(onePage(null, "", "/MediaBox [0 0 300 400] ")), "media box on the tree").toEqual({ x: 0, y: 0, w: 300, h: 400 });
		expect.soft(boxOfPage(onePage(null, "", "/MediaBox [0 0 300 400] /CropBox [10 10 290 390] ")), "media and crop on the tree").toEqual({ x: 10, y: 10, w: 280, h: 380 });
		expect.soft(boxOfPage(onePage("4 0 R", "", "", ["[0 0 595 842]"])), "/MediaBox 4 0 R").toEqual(A4);
	});

	it("the copy puts the ink of a sound page where it did", () => {
		const cases: Array<[string, string, [number, number]]> = [
			["[0 0 612 792]", "", ON_LETTER],
			["[0 0 595 842]", "", ON_A4],
			["[100 200 712 992]", "", [215, 200 + 792 - 201.5]],
			["[0 0 612 792]", "/CropBox [36 36 576 756] ", [36 + 115, 36 + 720 - 201.5]],
			["[0 0 612 792]", "/Rotate 90 ", [201.5, 115]],
		];
		for (const [media, extra, want] of cases) {
			const got = copied(onePage(media, extra));
			expect.soft(near(got, want), `/MediaBox ${media} ${extra}: ink centre ${JSON.stringify(got)}, was ${JSON.stringify(want)}`).toBe(true);
		}
	});

	it("a page with no box anywhere is still refused, and so is its copy", () => {
		const src = onePage(null);
		expect(boxOfPage(src)).toBe("refused: page 1 declares no box");
		expect(copied(src)).toBe("refused: page 1 declares no box");
	});
});

/** Box numbers with an exponent, read as pdf.js reads them (Lexer.getNumber, pdf.js 5.3.34). */
describe("a box written with exponent numbers reads as the viewer reads it", () => {
	it("media boxes with exponent numbers read as the numbers they are", () => {
		const cases: Array<[string, Box]> = [
			["[0 0 5.95e2 8.42e2]", A4],
			["[0 0 5.95E2 8.42E2]", A4],
			["[0 0 5.95e+2 8.42e+2]", A4],
			["[0 0 595e0 842e0]", A4],
			["[0 0 .5e3 1e3]", { x: 0, y: 0, w: 500, h: 1000 }],
			["[0 0 5.e2 1.E3]", { x: 0, y: 0, w: 500, h: 1000 }],
			["[-5e1 -5e1 5.45e2 7.92e2]", { x: -50, y: -50, w: 595, h: 842 }],
			["[+0e0 0 595 8.42e2]", A4],
			// A sign with no digits after it: no exponent.
			["[0 0 595e+ 842e-]", A4],
		];
		for (const [media, want] of cases) expect.soft(boxOfPage(onePage(media)), `/MediaBox ${media} read as`).toEqual(want);
	});

	it("the copy puts the ink of a page whose box is written with exponents on that page", () => {
		const got = copied(onePage("[0 0 5.95e2 8.42e2]"));
		expect(near(got, ON_A4), `/MediaBox [0 0 5.95e2 8.42e2]: ink centre ${JSON.stringify(got)}, A4 puts it at ${JSON.stringify(ON_A4)}`).toBe(true);
	});

	it("a crop box with exponents, and a box item that points at an exponent number", () => {
		const crop = onePage("[0 0 612 792]", "/CropBox [3.6e1 3.6e1 5.76e2 7.56e2] ");
		expect.soft(boxOfPage(crop), "/CropBox [3.6e1 3.6e1 5.76e2 7.56e2] read as").toEqual({ x: 36, y: 36, w: 540, h: 720 });
		const item = onePage("[0 0 595 4 0 R]", "", "", ["8.42e2"]);
		expect.soft(boxOfPage(item), "/MediaBox [0 0 595 4 0 R], 4 = 8.42e2, read as").toEqual(A4);
	});

	it("the value is pdf.js's: the mantissa times ten to the exponent", () => {
		// 5.95 * 10 ** -2 is 0.059500000000000004; the token's own number is 0.0595.
		const x = 5.95 * 10 ** -2;
		expect(x, "premise: the two differ").not.toBe(0.0595);
		expect(boxOfPage(onePage("[5.95e-2 0 595 842]")), "/MediaBox [5.95e-2 0 595 842] read as").toEqual({ x, y: 0, w: 595 - x, h: 842 });
	});

	it("pins: what pdf.js does not read as four numbers is set aside, as before", () => {
		// Each box here is not four numbers to pdf.js, or has no width.
		for (const media of ["[0 0 595e 842]", "[0 0 5.95e2.5 842]", "[0 0 e5 842]", "[0e400 0 595 842]"]) {
			expect.soft(boxOfPage(onePage(media)), `/MediaBox ${media} read as`).toEqual(LETTER);
		}
	});

	it("a box item too large to be a number is set aside, Letter, where the viewer takes an endless page", () => {
		// An item of 1e400, or a plain run of 310 digits, is Infinity; the box is set aside.
		const digits = `1${"0".repeat(309)}`;
		for (const media of ["[0 0 1e400 842]", "[0 0 595 1e400]", "[-1e400 0 595 842]", `[0 0 ${digits} 842]`]) {
			const src = onePage(media);
			const shown = media.length > 40 ? "[0 0 1 and 309 zeros 842]" : media;
			expect.soft(boxOfPage(src), `/MediaBox ${shown} read as`).toEqual(LETTER);
			const got = copied(src);
			expect.soft(near(got, ON_LETTER), `/MediaBox ${shown}: ink centre ${JSON.stringify(got)}, Letter puts it at ${JSON.stringify(ON_LETTER)}`).toBe(true);
		}
	});
});
