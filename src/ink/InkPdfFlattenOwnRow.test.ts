import { beforeEach, describe, expect, it } from "vitest";
import { InkStroke, computeBBox } from "./Stroke";
import { appendInkToPdf } from "./InkPdfAppend";
import { PDF_PAGE_DARK, PDF_PAGE_WHITE, PdfPageAssumption } from "./InkPdf";
import { latin1 } from "../pdf/PdfSyntax";
import { document } from "../../test/pdf-fixture";
import { EXPORT_MIN_CONTRAST, contrastRatio, relativeLuminance, resetInkTheme, setInkExportReadability } from "./InkTheme";

/** The palette's light pen and black pen, a hued pen, and the highlighter yellow. */
const NEAR_WHITE = "#f4f4f2";
const BLACK_INK = "#1c1f26";
const NAVY = "#004F8B";
const YELLOW = "#ffd60a";
/** The near-white pen and the yellow highlighter as written untouched. */
const STORED_RG = "0.96 0.96 0.95 rg";
const HIGHLIGHTER_RG = "1 0.84 0.04 rg";

function strokeOf(color: string, tool: "pen" | "highlighter", y = 200): InkStroke {
	const points = [0, 1, 2, 3].map((i) => ({ x: 100 + i * 10, y: y + i, pressure: 0.5, t: i * 8 }));
	return { id: `s-${tool}-${color}`, tool, color, width: 3, points, bbox: computeBBox(points, 3), createdAt: 0, page: 1 };
}

function bytesOf(src: string): Uint8Array {
	const out = new Uint8Array(src.length);
	for (let i = 0; i < src.length; i++) out[i] = src.charCodeAt(i) & 0xff;
	return out;
}

function flattenedBytes(strokes: readonly InkStroke[], mode: PdfPageAssumption): Uint8Array {
	const r = appendInkToPdf(bytesOf(document(1)), strokes, mode);
	if (!r.ok) throw new Error(`unexpected refusal: ${r.reason}`);
	return r.bytes;
}

/** The pen fills written after the page's own content, as #rrggbb. */
function fills(text: string): string[] {
	const out: string[] = [];
	const re = /(-?[\d.]+) (-?[\d.]+) (-?[\d.]+) rg/g;
	let m: RegExpExecArray | null;
	while ((m = re.exec(text)) !== null) {
		const two = (v: string) => Math.round(Number(v) * 255).toString(16).padStart(2, "0");
		out.push(`#${two(m[1]!)}${two(m[2]!)}${two(m[3]!)}`);
	}
	return out;
}

function contrastOn(hex: string, page: string): number {
	const lum = (h: string) => relativeLuminance(parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16));
	return contrastRatio(lum(hex), lum(page));
}

/** FNV-1a over the bytes, with their length. */
function digest(b: Uint8Array): string {
	let h = 0x811c9dc5;
	for (const x of b) h = Math.imul(h ^ x, 0x01000193) >>> 0;
	return `${b.length}:${h.toString(16).padStart(8, "0")}`;
}

describe("a flatten follows Ink color on PDFs, whatever the export row says", () => {
	beforeEach(() => {
		resetInkTheme();
	});

	it("export row on Keep original colors, own row on darken: near-white pen ink reaches 3 to 1 on white", () => {
		setInkExportReadability(false);
		const ink = fills(latin1(flattenedBytes([strokeOf(NEAR_WHITE, "pen")], "darken")));
		expect(ink.length, "premise: the pen set its colour").toBeGreaterThan(0);
		for (const f of ink) expect(contrastOn(f, PDF_PAGE_WHITE), `pen written as ${f}`).toBeGreaterThanOrEqual(EXPORT_MIN_CONTRAST);
	});

	it("export row on Keep original colors, own row on lighten: black pen ink reaches 3 to 1 on the dark page", () => {
		setInkExportReadability(false);
		const ink = fills(latin1(flattenedBytes([strokeOf(BLACK_INK, "pen")], "lighten")));
		expect(ink.length, "premise: the pen set its colour").toBeGreaterThan(0);
		for (const f of ink) expect(contrastOn(f, PDF_PAGE_DARK), `pen written as ${f}`).toBeGreaterThanOrEqual(EXPORT_MIN_CONTRAST);
	});

	it("export row on Keep original colors, own row on keep: the stored colour", () => {
		setInkExportReadability(false);
		const text = latin1(flattenedBytes([strokeOf(NEAR_WHITE, "pen")], "keep"));
		expect(text).toContain(STORED_RG);
		expect(fills(text)).toHaveLength(1);
	});

	it("export row on Keep original colors: a highlighter is written as stored", () => {
		setInkExportReadability(false);
		const text = latin1(flattenedBytes([strokeOf(YELLOW, "highlighter")], "darken"));
		expect(text).toContain(HIGHLIGHTER_RG);
		expect(fills(text).every((f) => f === "#ffd60a")).toBe(true);
	});

	it("export row on Keep original colors, own row on darken, pen ink on a page with highlights: the pen reaches 3 to 1 on white, the highlighter as stored", () => {
		setInkExportReadability(false);
		const text = latin1(flattenedBytes([strokeOf(YELLOW, "highlighter", 200), strokeOf(NEAR_WHITE, "pen", 220)], "darken"));
		expect(text, "premise: the highlights are drawn as one group").toContain("/S /Transparency");
		expect(text).toContain(HIGHLIGHTER_RG);
		const pen = fills(text).filter((f) => f !== "#ffd60a");
		expect(pen.length, "premise: the pen set its colour").toBeGreaterThan(0);
		for (const f of pen) expect(contrastOn(f, PDF_PAGE_WHITE), `pen written as ${f}`).toBeGreaterThanOrEqual(EXPORT_MIN_CONTRAST);
	});

	it("export row on Automatic: the flattened bytes are the ones the build before this change wrote, on all three own rows", () => {
		const strokes = [strokeOf(NEAR_WHITE, "pen", 200), strokeOf(BLACK_INK, "pen", 220), strokeOf(NAVY, "pen", 240), strokeOf(YELLOW, "highlighter", 260)];
		const got = (["darken", "lighten", "keep"] as const).map((mode) => digest(flattenedBytes(strokes, mode)));
		expect(got).toEqual(["3112:59954b39", "3104:088b2a71", "3121:2d0c5f4d"]);
	});
});
