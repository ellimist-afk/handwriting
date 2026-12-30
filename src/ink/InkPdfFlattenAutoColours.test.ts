import { describe, expect, it } from "vitest";
import { pdfNum } from "./InkPdf";
import { appendInkToPdf } from "./InkPdfAppend";
import { pageShade } from "./InkPdfPageShade";
import { EXPORT_MIN_CONTRAST, contrastRatio, flattenAutoInkColor, relativeLuminance } from "./InkTheme";
import { type InkStroke, computeBBox } from "./Stroke";
import { pdfPages, readPdf } from "../pdf/PdfSyntax";
import { document, streamObject } from "../../test/pdf-fixture";

type Rgb = readonly [number, number, number];
const rgb = (hex: string): Rgb => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as unknown as Rgb;
const fill = ([r, g, b]: Rgb, box = "0 0 612 792"): string => `${[r, g, b].map((v) => (v / 255).toFixed(4)).join(" ")} rg ${box} re f`;

function pdf(contents: readonly string[]): Uint8Array {
	const src = document(contents.length, (i) => `/Contents ${3 + contents.length + i} 0 R `, "", contents.map(streamObject));
	const out = new Uint8Array(src.length);
	for (let i = 0; i < src.length; i++) out[i] = src.charCodeAt(i) & 0xff;
	return out;
}

let id = 0;
function line(page: number, color: string, x = 300, y = 300): InkStroke {
	const points = [0, 20, 40].map((d, i) => ({ x: x + d, y: y + i, pressure: 0.5, t: i * 8 }));
	return { id: `c${id++}`, tool: "pen", color, width: 2, points, bbox: computeBBox(points, 2), createdAt: 0, page };
}

function written(original: Uint8Array, strokes: readonly InkStroke[]): string[][] {
	const r = appendInkToPdf(original, strokes, "auto");
	if (!r.ok) throw new Error(r.reason);
	const tail = new TextDecoder("latin1").decode(r.bytes.subarray(original.length));
	const out: string[][] = [];
	for (const m of tail.matchAll(/stream\n([\s\S]*?)\nendstream/g)) {
		const page: string[] = [];
		let now = "";
		for (const t of m[1]!.matchAll(/(-?[\d.]+ -?[\d.]+ -?[\d.]+) rg|(?<= )f(?= )/g)) {
			if (t[1] !== undefined) now = t[1];
			else page.push(now);
		}
		if (page.length > 0) out.push(page);
	}
	return out;
}
const asWritten = (hex: string): string => rgb(hex).map((v) => pdfNum(v / 255)).join(" ");
const BLACK = asWritten("#000000");
const WHITE = asWritten("#ffffff");
const LIGHT = asWritten("#e6e6e6");

const STEPS = Array.from({ length: 17 }, (_, i) => Math.round((i * 255) / 16));
const LOTS: Rgb[][] = STEPS.map((r) => STEPS.flatMap((g) => STEPS.map((b): Rgb => [r, g, b])));

describe("Automatic on a coloured page", () => {
	it.each(["#ff00ff", "#ff1493", "#ff0000"])("black ink on %s stays black", (page) => {
		expect(written(pdf([fill(rgb(page))]), [line(1, "#000000")])).toEqual([[BLACK]]);
	});

	it("black ink in a magenta box on a white page, and beside it, stays black", () => {
		const doc = pdf([fill(rgb("#ff00ff"), "0 0 306 792")]);
		expect(written(doc, [line(1, "#000000", 100), line(1, "#000000", 450)])).toEqual([[BLACK, BLACK]]);
	});

	it("ink that has 3:1 on the page by a hair is written as drawn", () => {
		const pages = ["#aa0a73", "#ff28ff"];
		const [onFirst, onSecond] = pages.map((p) => relativeLuminance(...rgb(p)));
		expect(contrastRatio(0, onFirst!)).toBeGreaterThanOrEqual(EXPORT_MIN_CONTRAST);
		expect(contrastRatio(0, onFirst!)).toBeLessThan(EXPORT_MIN_CONTRAST + 0.001);
		expect(contrastRatio(1, onSecond!)).toBeGreaterThanOrEqual(EXPORT_MIN_CONTRAST);
		expect(contrastRatio(1, onSecond!)).toBeLessThan(EXPORT_MIN_CONTRAST + 0.001);
		expect(written(pdf(pages.map((p) => fill(rgb(p)))), [line(1, "#000000"), line(2, "#ffffff")])).toEqual([[BLACK], [WHITE]]);
	});

	it("white ink on yellow is still written black, and black ink on navy light", () => {
		const doc = pdf([fill(rgb("#ffff00")), fill(rgb("#00004d"))]);
		expect(written(doc, [line(1, "#ffffff"), line(2, "#000000")])).toEqual([[BLACK], [LIGHT]]);
	});

	it("on every page colour, black and white ink that has 3:1 is written as drawn, and none is written with less contrast", () => {
		const wrong: string[] = [];
		const moved = { black: 0, white: 0 };
		for (const pages of LOTS) {
			const got = written(pdf(pages.map((p) => fill(p))), pages.flatMap((_, i) => [line(i + 1, "#000000"), line(i + 1, "#ffffff", 300, 400)]));
			expect(got.map((p) => p.length)).toEqual(pages.map(() => 2));
			pages.forEach((page, i) => {
				const paper = relativeLuminance(...page);
				([["black", BLACK, 0], ["white", WHITE, 1]] as const).forEach(([name, own, lum], k) => {
					const now = got[i]![k]!;
					if (now === own) return;
					moved[name]++;
					const drawn = contrastRatio(lum, paper);
					const after = contrastRatio(relativeLuminance(...(now.split(" ").map((v) => Number(v) * 255) as unknown as Rgb)), paper);
					if (drawn >= EXPORT_MIN_CONTRAST || after < drawn) wrong.push(`${name} on ${page.join(",")}: ${drawn.toFixed(2)} to ${after.toFixed(2)}`);
				});
			});
		}
		expect(wrong.length, wrong.slice(0, 5).join("; ")).toBe(0);
		expect(moved.black).toBeGreaterThan(100);
		expect(moved.white).toBeGreaterThan(1000);
	}, 300_000);
});

describe("What a coloured page does not change", () => {
	it("on every grey page each grey ink is written as the readable-ink rule says of that grey", () => {
		const inks = ["#000000", "#1c1f26", "#5f6673", "#dddddd", "#f4f4f2", "#ffffff"];
		const greys = Array.from({ length: 256 }, (_, v) => v);
		const strokes = greys.flatMap((v) => inks.map((c, k) => line(v + 1, c, 300, 100 + k * 60)));
		const want = greys.map((v) => {
			const two = v.toString(16).padStart(2, "0");
			return inks.map((c) => asWritten(flattenAutoInkColor(c, `#${two}${two}${two}`)));
		});
		expect(written(pdf(greys.map((v) => fill([v, v, v]))), strokes)).toEqual(want);
		expect(written(pdf(greys.map((v) => `${(v / 255).toFixed(4)} g 0 0 612 792 re f`)), strokes)).toEqual(want);
	}, 300_000);

	it("the page's shade keeps the screen's rule on every page colour", () => {
		const wrong: string[] = [];
		const seen = { light: 0, dark: 0, unknown: 0 };
		for (const pages of LOTS) {
			const doc = readPdf(pdf(pages.map((p) => fill(p))));
			if (!doc.ok) throw new Error(doc.reason);
			const list = pdfPages(doc.value);
			if (!list.ok) throw new Error(list.reason);
			pages.forEach(([r, g, b], i) => {
				const shade = pageShade(doc.value, list.value[i]!);
				seen[shade]++;
				if (shade !== (0.2126 * r + 0.7152 * g + 0.0722 * b < 127.5 ? "dark" : "light")) wrong.push(`${r},${g},${b}: ${shade}`);
			});
		}
		expect(wrong).toEqual([]);
		expect(seen.light).toBeGreaterThan(1000);
		expect(seen.dark).toBeGreaterThan(1000);
	}, 300_000);
});
