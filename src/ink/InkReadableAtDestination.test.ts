import { beforeEach, describe, expect, it } from "vitest";
import {
	EXPORT_MIN_CONTRAST,
	contrastRatio,
	exportInkColor,
	inkColorFor,
	inkExportReadabilityEnabled,
	readableInkColor,
	relativeLuminance,
	resetInkTheme,
	resolveInkColor,
	setInkExportReadability,
	withInkDestination,
} from "./InkTheme";
import { PEN_COLORS } from "./InkColor";
import { inkSvgLayers, inkToSvg } from "./SvgExport";
import { PDF_PAGE_WHITE, PdfPageAssumption, inkPdfContent, inkToPdf } from "./InkPdf";
import { appendInkToPdf } from "./InkPdfAppend";
import { drawStroke } from "./StrokeRenderer";
import { InkPoint, InkStroke, computeBBox } from "./Stroke";
import { CameraState } from "../camera/coordinates";
import { document as pdfDocumentFixture, streamObject } from "../../test/pdf-fixture";
import { PdfInkController } from "../pdf/PdfInkController";

const WHITE = "#ffffff";
const NEAR_BLACK = "#1e1e1e";
const PEN_WHITE = "#f4f4f2";
const YELLOW = "#ffd60a";
const NAVY = "#004F8B";
const GREEN = "#008C3A";

const CAM: CameraState = { x: 0, y: 0, zoom: 1 };

function rgbOf(hex: string): [number, number, number] {
	const n = Number.parseInt(hex.slice(1), 16);
	return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
}

function lumOf(hex: string): number {
	const [r, g, b] = rgbOf(hex);
	return relativeLuminance(r, g, b);
}

function contrastOn(hex: string, destination: string): number {
	return contrastRatio(lumOf(hex), lumOf(destination));
}

function hueOf(hex: string): number {
	const [r, g, b] = rgbOf(hex).map((v) => v / 255) as [number, number, number];
	const max = Math.max(r, g, b);
	const min = Math.min(r, g, b);
	const d = max - min;
	if (d === 0) return 0;
	const h =
		max === r ? ((g - b) / d + (g < b ? 6 : 0)) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
	return (h * 60 + 360) % 360;
}

function strokeOf(color: string, tool: "pen" | "highlighter" = "pen", page?: number): InkStroke {
	const points: InkPoint[] = [0, 1, 2, 3].map((i) => ({
		x: 100 + i * 10,
		y: 200 + i * 2,
		pressure: 0.5,
		t: i * 8,
	}));
	return {
		id: `s-${tool}-${color}`,
		tool,
		color,
		width: 3,
		points,
		bbox: computeBBox(points, 3),
		createdAt: 0,
		...(page === undefined ? {} : { page }),
	};
}

function fakeCtx(): CanvasRenderingContext2D {
	return {
		fillStyle: "",
		strokeStyle: "",
		lineWidth: 0,
		lineCap: "",
		lineJoin: "",
		globalAlpha: 1,
		beginPath() {},
		moveTo() {},
		lineTo() {},
		quadraticCurveTo() {},
		closePath() {},
		arc() {},
		fill() {},
		stroke() {},
		save() {},
		restore() {},
		setTransform() {},
	} as unknown as CanvasRenderingContext2D;
}

function pdfFills(content: string): string[] {
	const out: string[] = [];
	const re = /(-?[\d.]+) (-?[\d.]+) (-?[\d.]+) rg/g;
	let m: RegExpExecArray | null;
	while ((m = re.exec(content)) !== null) {
		const two = (v: string) =>
			Math.round(Number(v) * 255)
				.toString(16)
				.padStart(2, "0");
		out.push(`#${two(m[1]!)}${two(m[2]!)}${two(m[3]!)}`);
	}
	return out;
}

function latin1(bytes: Uint8Array): string {
	let s = "";
	for (const b of bytes) s += String.fromCharCode(b);
	return s;
}

async function pdfSnipFill(assumption: PdfPageAssumption, stroke: InkStroke): Promise<string> {
	const page = {
		tagName: "DIV",
		className: "page",
		parentElement: null,
		clientWidth: 600,
		clientHeight: 800,
		offsetTop: 0,
		offsetLeft: 0,
		clientTop: 0,
		clientLeft: 0,
		getAttribute: (n: string) => (n === "data-page-number" ? "1" : null),
		querySelector: () => null,
		querySelectorAll: () => [],
	};
	const scroller = {
		querySelectorAll: (sel: string) => (sel === "div.page[data-page-number]" ? [page] : []),
		querySelector: (sel: string) => (sel === 'div.page[data-page-number="1"]' ? page : null),
	};
	const root = { querySelector: (sel: string) => (sel === ".pdf-viewer-container" ? scroller : null) };
	const win = {
		devicePixelRatio: 1,
		getComputedStyle: () => ({ getPropertyValue: (p: string) => (p === "--scale-factor" ? "2" : "") }),
	};
	const ctx = Object.assign(fakeCtx(), { fillRect() {}, drawImage() {} });
	const g = globalThis as unknown as Record<string, unknown>;
	g.createEl = () => ({
		width: 0,
		height: 0,
		getContext: () => ctx,
		toBlob: (cb: (b: Blob | null) => void) => cb(new Blob([new Uint8Array([0x89])])),
	});
	try {
		const strokes = [{ ...stroke, page: 1 }];
		const controller = new PdfInkController(
			root as unknown as HTMLElement,
			win as unknown as Window,
			() => strokes,
			() => "doc-1",
			() => strokes,
			undefined,
			undefined,
			undefined,
			undefined,
			undefined,
			() => assumption
		);
		const priv = controller as unknown as { selected: string[]; selectionPage: number };
		priv.selected = [stroke.id];
		priv.selectionPage = 1;
		const r = await controller.snipSelection();
		if (!r.ok) throw new Error(`pdf snip refused: ${r.reason}`);
		return String(ctx.fillStyle);
	} finally {
		delete g.createEl;
	}
}

beforeEach(() => {
	resetInkTheme();
});

describe("the rule: readable at the destination", () => {
	it("rescues the pen the complaint was about", () => {
		const out = readableInkColor(PEN_WHITE, WHITE);
		expect(
			contrastOn(out, WHITE),
			`near-white pen exported as ${out} onto a white page`
		).toBeGreaterThanOrEqual(EXPORT_MIN_CONTRAST);
	});

	it("rescues highlighter yellow when it is a PEN, and leaves the highlighter alone", () => {
		expect(contrastOn(YELLOW, WHITE)).toBeLessThan(EXPORT_MIN_CONTRAST);

		const asPen = readableInkColor(YELLOW, WHITE, "pen");
		expect(contrastOn(asPen, WHITE), `yellow pen exported as ${asPen}`).toBeGreaterThanOrEqual(
			EXPORT_MIN_CONTRAST
		);

		expect(
			readableInkColor(YELLOW, WHITE, "highlighter"),
			"a highlighter is a wash you read THROUGH; darkening it destroys what it is for"
		).toBe(YELLOW);
	});

	it("moves lightness and never hue", () => {
		const asPen = readableInkColor(YELLOW, WHITE, "pen");
		expect(asPen).not.toBe(YELLOW);
		expect(hueOf(asPen), "yellow stayed yellow").toBeCloseTo(hueOf(YELLOW), 0);

		const navyOnDark = readableInkColor(NAVY, NEAR_BLACK);
		expect(navyOnDark).not.toBe(NAVY);
		expect(hueOf(navyOnDark), "navy stayed navy").toBeCloseTo(hueOf(NAVY), 0);
		expect(contrastOn(navyOnDark, NEAR_BLACK)).toBeGreaterThanOrEqual(EXPORT_MIN_CONTRAST);
	});

	it("leaves hues that already read on the destination exactly as they were", () => {
		expect(contrastOn(NAVY, WHITE)).toBeGreaterThanOrEqual(EXPORT_MIN_CONTRAST);
		expect(contrastOn(GREEN, WHITE)).toBeGreaterThanOrEqual(EXPORT_MIN_CONTRAST);
		expect(readableInkColor(NAVY, WHITE)).toBe(NAVY);
		expect(readableInkColor(GREEN, WHITE)).toBe(GREEN);
	});

	it("stops a hued pen at the target instead of crushing it to black", () => {
		const out = readableInkColor(YELLOW, WHITE);
		expect(out, `${YELLOW} was crushed to black`).not.toBe("#000000");
		expect(contrastOn(out, WHITE), `${YELLOW} -> ${out} overshot the target`).toBeLessThan(
			EXPORT_MIN_CONTRAST + 1
		);
	});

	it.each([PEN_WHITE, "#dddddd", "#cccccc"])(
		"a neutral %s pen that fails on a white page exports as the palette's black",
		(c) => {
			expect(contrastOn(c, WHITE), `premise: ${c} fails on white`).toBeLessThan(EXPORT_MIN_CONTRAST);
			expect(readableInkColor(c, WHITE)).toBe("#000000");
		}
	);

	it("the black a neutral pen exports as is the palette's black pen", () => {
		expect(PEN_COLORS.find((c) => c.name === "black")?.hex).toBe("#000000");
	});

	it("a neutral pen keeps its alpha when it goes to black", () => {
		expect(readableInkColor("#f4f4f280", WHITE)).toBe("#00000080");
		expect(readableInkColor("rgba(244, 244, 242, 0.5)", WHITE)).toBe("rgba(0, 0, 0, 0.5)");
	});

	it("a near-black neutral pen on a dark page goes light whole; a lighter grey still takes the smallest move", () => {
		expect(readableInkColor("#111111", NEAR_BLACK)).toBe("#E6E6E6");
		const out = readableInkColor("#606060", NEAR_BLACK);
		expect(out).not.toBe("#E6E6E6");
		expect(contrastOn(out, NEAR_BLACK)).toBeGreaterThanOrEqual(EXPORT_MIN_CONTRAST);
		expect(contrastOn(out, NEAR_BLACK)).toBeLessThan(EXPORT_MIN_CONTRAST + 1);
	});

	it("points both ways: near-black ink lightens on a dark destination", () => {
		const out = readableInkColor("#111111", NEAR_BLACK);
		expect(lumOf(out)).toBeGreaterThan(lumOf("#111111"));
		expect(contrastOn(out, NEAR_BLACK)).toBeGreaterThanOrEqual(EXPORT_MIN_CONTRAST);
	});

	it("hands back anything it cannot read, rather than guessing", () => {
		expect(readableInkColor("currentColor", WHITE)).toBe("currentColor");
		expect(readableInkColor(PEN_WHITE, "var(--background)")).toBe(PEN_WHITE);
		expect(readableInkColor("", WHITE)).toBe("");
	});

	it("carries alpha through the adjustment", () => {
		const out = readableInkColor("#f4f4f280", WHITE);
		expect(out.length, `expected an 8-digit hex, got ${out}`).toBe(9);
		expect(out.slice(7)).toBe("80");
		expect(contrastOn(out.slice(0, 7), WHITE)).toBeGreaterThanOrEqual(EXPORT_MIN_CONTRAST);
	});

	it("cites its threshold rather than inventing one", () => {
		expect(EXPORT_MIN_CONTRAST).toBe(3);
	});
});

describe("the setting gates the rule, and nothing else does", () => {
	it("is on unless something turns it off", () => {
		expect(inkExportReadabilityEnabled()).toBe(true);
	});

	it("off means the stored colour leaves, on every path", () => {
		setInkExportReadability(false);
		expect(exportInkColor(PEN_WHITE, WHITE)).toBe(PEN_WHITE);
		expect(inkSvgLayers([strokeOf(PEN_WHITE)], WHITE).pen[0]!.color).toBe(PEN_WHITE);
		const off = pdfFills(inkToPdf([strokeOf(PEN_WHITE)]));
		expect(off.length).toBe(1);
		expect(contrastOn(off[0]!, WHITE)).toBeLessThan(EXPORT_MIN_CONTRAST);
	});

	it("a null destination means the caller does not know, so nothing moves", () => {
		expect(exportInkColor(PEN_WHITE, null)).toBe(PEN_WHITE);
		expect(exportInkColor(PEN_WHITE, undefined)).toBe(PEN_WHITE);
	});
});

describe("the five paint paths, each asserted on its own", () => {
	it("PATH 2, Flatten: ink appended to an existing PDF page adapts", () => {
		const src = pdfDocumentFixture(1, () => "/Contents 4 0 R ", "", [
			streamObject("BT /F1 12 Tf (hello) Tj ET"),
		]);
		const bytes = new Uint8Array(src.length);
		for (let i = 0; i < src.length; i++) bytes[i] = src.charCodeAt(i) & 0xff;

		const r = appendInkToPdf(bytes, [strokeOf(PEN_WHITE, "pen", 1)]);
		expect(r.ok, r.ok ? "" : `flatten refused: ${r.reason}`).toBe(true);
		if (!r.ok) return;

		const fills = pdfFills(latin1(r.bytes));
		expect(fills.length).toBeGreaterThan(0);
		for (const f of fills) {
			expect(contrastOn(f, WHITE), `flattened ink written as ${f}`).toBeGreaterThanOrEqual(
				EXPORT_MIN_CONTRAST
			);
		}
	});

	it("PATH 2 on \"keep\": the stored colour is written through", () => {
		const src = pdfDocumentFixture(1, () => "/Contents 4 0 R ", "", [
			streamObject("BT /F1 12 Tf (hello) Tj ET"),
		]);
		const bytes = new Uint8Array(src.length);
		for (let i = 0; i < src.length; i++) bytes[i] = src.charCodeAt(i) & 0xff;

		const r = appendInkToPdf(bytes, [strokeOf(PEN_WHITE, "pen", 1)], "keep");
		expect(r.ok, r.ok ? "" : `flatten refused: ${r.reason}`).toBe(true);
		if (!r.ok) return;

		const fills = pdfFills(latin1(r.bytes));
		expect(fills.length).toBeGreaterThan(0);
		for (const f of fills) {
			expect(contrastOn(f, WHITE), `flattened ink written as ${f}`).toBeLessThan(
				EXPORT_MIN_CONTRAST
			);
		}
	});

	it("PATH 3, export-ink-pdf: a created page is white and the ink knows it", () => {
		const fills = pdfFills(inkToPdf([strokeOf(PEN_WHITE)]));
		expect(fills.length).toBe(1);
		expect(
			contrastOn(fills[0]!, WHITE),
			`exported PDF wrote ${fills[0]}`
		).toBeGreaterThanOrEqual(EXPORT_MIN_CONTRAST);
		expect(PDF_PAGE_WHITE).toBe(WHITE);
	});

	it.each([PEN_WHITE, "#cccccc"])("PATH 3: the PDF writer fills a neutral %s pen with black", (c) => {
		const text = inkToPdf([strokeOf(c)]);
		expect(pdfFills(text)).toEqual(["#000000"]);
		expect(text).toContain("0 0 0 rg");
	});

	it("PATH 1, the print/export vector layer: adapts when handed the page", () => {
		const adapted = inkSvgLayers([strokeOf(PEN_WHITE)], WHITE);
		expect(
			contrastOn(adapted.pen[0]!.color, WHITE),
			`print vector emitted ${adapted.pen[0]!.color}`
		).toBeGreaterThanOrEqual(EXPORT_MIN_CONTRAST);

		expect(inkSvgLayers([strokeOf(PEN_WHITE)]).pen[0]!.color).toBe(PEN_WHITE);
	});

	it("PATH 4, the note snip: ink is readable on the white page the snip paints", () => {
		const ctx = fakeCtx();
		withInkDestination(WHITE, () => {
			drawStroke(ctx, CAM, strokeOf(PEN_WHITE), undefined, true);
		});
		const painted = String(ctx.fillStyle);
		expect(contrastOn(painted, WHITE), `snip painted ${painted}`).toBeGreaterThanOrEqual(
			EXPORT_MIN_CONTRAST
		);
	});

	it("PATH 5, the PDF snip: ink is readable on the page the setting declares", async () => {
		const painted = await pdfSnipFill("darken", strokeOf(PEN_WHITE));
		expect(contrastOn(painted, WHITE), `pdf snip painted ${painted}`).toBeGreaterThanOrEqual(
			EXPORT_MIN_CONTRAST
		);
	});

	it("PATH 5 on \"keep\": the stored colour is painted through", async () => {
		expect(await pdfSnipFill("keep", strokeOf(PEN_WHITE))).toBe(PEN_WHITE);
	});

	it("PATH 4: a highlighter in the same snip comes through untouched", () => {
		const ctx = fakeCtx();
		withInkDestination(WHITE, () => {
			drawStroke(ctx, CAM, strokeOf(YELLOW, "highlighter"), undefined, true);
		});
		expect(String(ctx.fillStyle)).toBe(YELLOW);
	});

	it("the highlighter exemption holds on the vector paths too", () => {
		expect(inkSvgLayers([strokeOf(YELLOW, "highlighter")], WHITE).highlighter[0]!.color).toBe(
			YELLOW
		);
		expect(pdfFills(inkPdfContent([strokeOf(YELLOW, "highlighter")], 100, "GSa", WHITE))).toEqual(
			[YELLOW]
		);
	});
});

describe("what the rule is not allowed to change", () => {
	it("ACCEPTANCE 7: the SVG still paints no background of its own", () => {
		const svg = inkToSvg([strokeOf(PEN_WHITE)], WHITE);
		expect(svg).toContain("<svg");
		expect(svg, "a background rect would stop the export being transparent").not.toContain(
			"<rect"
		);
		expect(svg).not.toContain("fillRect");
	});

	it("ACCEPTANCE 5: the light theme still has no rule at all", () => {
		expect(resolveInkColor(PEN_WHITE, false)).toBe(PEN_WHITE);
		expect(resolveInkColor("#000000", false)).toBe("#000000");
	});

	it("ACCEPTANCE 5: the dark rule is untouched by any of this", () => {
		expect(resolveInkColor("#000000", true)).toBe("#E6E6E6");
		expect(resolveInkColor(NAVY, true)).toBe(NAVY);
	});

	it("draw time is unchanged: no destination, no adjustment", () => {
		expect(inkColorFor(strokeOf(PEN_WHITE))).toBe(PEN_WHITE);
		expect(inkColorFor(YELLOW)).toBe(YELLOW);
	});

	it("the scope restores what it found, including when it is nested", () => {
		expect(inkColorFor(strokeOf(PEN_WHITE))).toBe(PEN_WHITE);
		withInkDestination(WHITE, () => {
			const outer = inkColorFor(strokeOf(PEN_WHITE));
			expect(outer).not.toBe(PEN_WHITE);
			withInkDestination(NEAR_BLACK, () => {
				expect(inkColorFor(strokeOf(PEN_WHITE))).toBe(PEN_WHITE);
			});
			expect(inkColorFor(strokeOf(PEN_WHITE))).toBe(outer);
		});
		expect(inkColorFor(strokeOf(PEN_WHITE))).toBe(PEN_WHITE);
	});

	it("the scope is restored even when the painter throws", () => {
		expect(() =>
			withInkDestination(WHITE, () => {
				throw new Error("painter blew up");
			})
		).toThrow("painter blew up");
		expect(inkColorFor(strokeOf(PEN_WHITE))).toBe(PEN_WHITE);
	});
});
