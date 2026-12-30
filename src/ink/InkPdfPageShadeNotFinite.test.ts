import { describe, expect, it } from "vitest";
import { pageShade } from "./InkPdfPageShade";
import { PdfDoc, pdfPages, readPdf } from "../pdf/PdfSyntax";
import { document, streamObject } from "../../test/pdf-fixture";

const BIG = `1${"0".repeat(300)}`;

const TRIANGLE_WORK = 64 * 64 * 3;
const WORK_CAP = 4_000_000;

const TRIANGLE = "0 0 m 1224 0 l 0 1584 l f";
const triangles = (n: number): string => Array.from({ length: n }, () => TRIANGLE).join("\n");

const NO_NUMBER_FILL = `q ${BIG} ${BIG} -${BIG} -${BIG} 0 0 cm ${BIG} ${BIG} m 0 0 l 0 ${BIG} l f Q`;

const INFINITE_MATRIX = `q ${BIG} 0 0 ${BIG} 0 0 cm ${BIG} 0 0 ${BIG} 0 0 cm Q`;

const EDGE = `1${"0".repeat(308)}`;

const NO_NUMBER_RECT = `${EDGE} 0 ${EDGE} 10 re f`;

const HUGE = `1${"0".repeat(200)}`;

const BLACK = "0 g 0 0 612 792 re f";

function read(src: string): PdfDoc {
	const doc = readPdf(src);
	if (!doc.ok) throw new Error(`does not read back: ${doc.reason}`);
	return doc.value;
}

function pageOf(content: string, box = "[0 0 612 792]"): { doc: PdfDoc; page: ReturnType<typeof pageOne> } {
	const doc = read(document(1, () => "/Contents 4 0 R ", "", [streamObject(content)], box));
	return { doc, page: pageOne(doc) };
}

function pageOne(doc: PdfDoc) {
	const pages = pdfPages(doc);
	if (!pages.ok) throw new Error(pages.reason);
	return pages.value[0]!;
}

function shadeOf(content: string, box?: string): string {
	const { doc, page } = pageOf(content, box);
	return pageShade(doc, page);
}

describe("page shade: a page whose drawing math is not a finite number", () => {
	it("control: the work cap counts point tests, 325 full-page triangles are under it and read dark, 326 are past it and read unknown", () => {
		expect(TRIANGLE_WORK * 325, "premise: 325 triangles are under the cap").toBeLessThanOrEqual(WORK_CAP);
		expect(TRIANGLE_WORK * 326, "premise: 326 triangles are past the cap").toBeGreaterThan(WORK_CAP);
		expect(shadeOf(`0 g\n${triangles(325)}`)).toBe("dark");
		expect(shadeOf(`0 g\n${triangles(326)}`)).toBe("unknown");
	});

	it("control: a large matrix that stays finite is read as any other, a black page under it reads dark", () => {
		expect(shadeOf(`q ${BIG} 0 0 ${BIG} 0 0 cm 0 g 0 0 1 1 re f Q`)).toBe("dark");
	});

	it("a fill with a point that is no number, then 326 full-page triangles: reads unknown, as the triangles alone read, never dark", () => {
		expect(shadeOf(`0 g\n${triangles(326)}`), "premise: the same page without that fill is past the cap").toBe("unknown");
		expect(shadeOf(`0 g\n${NO_NUMBER_FILL}\n${triangles(326)}`)).toBe("unknown");
	});

	it("a fill with a point that is no number, on a page that is white otherwise: reads unknown, not light", () => {
		expect(shadeOf("1 g 0 0 612 792 re f"), "premise: a white page reads light").toBe("light");
		expect(shadeOf(`0 g\n${NO_NUMBER_FILL}`)).toBe("unknown");
	});

	it("a matrix that is not finite, then a black page: reads unknown", () => {
		expect(shadeOf(BLACK), "premise: the black page alone reads dark").toBe("dark");
		expect(shadeOf(`${INFINITE_MATRIX}\n${BLACK}`)).toBe("unknown");
	});

	it("a stroke whose width is no number, on a white page: the mean is no number, the page reads unknown, not light", () => {
		expect(shadeOf(`0 G q ${BIG} ${BIG} -${BIG} -${BIG} 0 0 cm 0 0 m 1 0 l S Q`)).toBe("unknown");
	});

	it("a rectangle whose far corner is no number, with no cm, on a page that is white otherwise: reads unknown, not light", () => {
		expect(shadeOf("0 g"), "premise: a page with nothing drawn reads light").toBe("light");
		expect(shadeOf(`0 g\n${NO_NUMBER_RECT}`)).toBe("unknown");
	});

	it("a rectangle whose far corner is no number, with no cm, then 326 full-page triangles: reads unknown, as the triangles alone read", () => {
		expect(shadeOf(`0 g\n${triangles(326)}`), "premise: the same page without that rectangle is past the cap").toBe("unknown");
		expect(shadeOf(`0 g\n${NO_NUMBER_RECT}\n${triangles(326)}`)).toBe("unknown");
	});

	it("a black page, then a stroke whose width is no number under a finite matrix: reads unknown, never light", () => {
		expect(shadeOf(BLACK), "premise: the black page alone reads dark").toBe("dark");
		expect(shadeOf(`${BLACK}\nq ${HUGE} ${HUGE} ${HUGE} ${HUGE} 0 0 cm 0 0 m 1 0 l S Q`)).toBe("unknown");
	});

	it("a page box wider than any number, a black fill over all of it with finite points: reads unknown, not light", () => {
		const blackOver = (e: string): [string, string] => [`0 g -${e} 0 m ${e} 0 l ${e} 792 l -${e} 792 l h f`, `[-${e} 0 ${e} 792]`];
		const near = `1${"0".repeat(307)}`;
		expect(pageOf(...blackOver(near)).page.box.w, "premise: at 10^307 the page box's width is finite").toBeLessThan(Infinity);
		expect(shadeOf(...blackOver(near)), "control: the same black fill over a page box of finite width reads dark").toBe("dark");
		expect(pageOf(...blackOver(EDGE)).page.box.w, "premise: at 10^308 the page box's width is not finite").toBe(Infinity);
		expect(shadeOf(...blackOver(EDGE))).toBe("unknown");
	});

	it("a page box wider than any number, a black five-sided fill over all of it with finite points: reads unknown, not light", () => {
		const blackOver = (e: string): [string, string] => [`0 g -${e} 0 m ${e} 0 l ${e} 792 l 0 800 l -${e} 792 l h f`, `[-${e} 0 ${e} 792]`];
		const near = `1${"0".repeat(307)}`;
		expect(shadeOf(...blackOver(near)), "control: the same black fill over a page box of finite width reads dark").toBe("dark");
		expect(shadeOf(...blackOver(EDGE))).toBe("unknown");
	});
});
