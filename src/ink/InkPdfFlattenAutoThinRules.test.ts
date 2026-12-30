import { describe, expect, it } from "vitest";
import { appendInkToPdf } from "./InkPdfAppend";
import { type InkStroke, computeBBox } from "./Stroke";
import { document, streamObject } from "../../test/pdf-fixture";

function bytesOf(src: string): Uint8Array {
	const out = new Uint8Array(src.length);
	for (let i = 0; i < src.length; i++) out[i] = src.charCodeAt(i) & 0xff;
	return out;
}
const one = (content: string): Uint8Array => bytesOf(document(1, () => "/Contents 4 0 R ", "", [streamObject(content)]));

let id = 0;
function stroke(color: string, pts: readonly [number, number][]): InkStroke {
	const points = pts.map(([x, y], i) => ({ x, y, pressure: 0.5, t: i * 8 }));
	return { id: `t${id++}`, tool: "pen", color, width: 1.2, points, bbox: computeBBox(points, 1.2), createdAt: 0, page: 1 };
}
function letter(color: string, x: number, base: number, h = 7): InkStroke {
	const pts: [number, number][] = [];
	for (let i = 0; i <= 5; i++) pts.push([x, base - (h * i) / 5]);
	for (let i = 1; i <= 4; i++) pts.push([x + (5 * i) / 4, base - h + 0.4 * i]);
	for (let i = 1; i <= 5; i++) pts.push([x + 5, base - h + 1.6 + ((h - 1.6) * i) / 5]);
	return stroke(color, pts);
}
const middle = (color: string): InkStroke => stroke(color, [[250, 390], [300, 392], [350, 394]]);

function counts(original: Uint8Array, strokes: readonly InkStroke[]): Record<string, number> {
	const r = appendInkToPdf(original, strokes, "auto");
	if (!r.ok) throw new Error(r.reason);
	let tail = "";
	for (const b of r.bytes.slice(original.length)) tail += String.fromCharCode(b);
	const out: Record<string, number> = {};
	for (const m of tail.matchAll(/stream\n([\s\S]*?)\nendstream/g)) {
		let now = "";
		for (const t of m[1]!.matchAll(/(-?[\d.]+ -?[\d.]+ -?[\d.]+) rg|(?<= )f(?= )/g)) {
			if (t[1] !== undefined) now = t[1];
			else out[now] = (out[now] ?? 0) + 1;
		}
	}
	return out;
}

const BLACK = "0 0 0";
const WHITE = "1 1 1";
const LIGHT = "0.9 0.9 0.9";

function rules(top: number, gap: number): number[] {
	const rows: number[] = [];
	for (let y = top; y > 60; y -= gap) rows.push(y);
	return rows;
}
const lettersOn = (color: string, rows: readonly number[], thick: number): InkStroke[] =>
	rows.flatMap((y) => Array.from({ length: 20 }, (_, i) => letter(color, 80 + i * 22, 792 - y - thick - 0.5)));

function places(count: number, perPage: number, apart: number): number[][] {
	const pages: number[][] = [];
	for (let from = 0; from < count; from += perPage) {
		pages.push(Array.from({ length: Math.min(perPage, count - from) }, (_, a) => 60 + a * apart + (from + a) * 0.1));
	}
	return pages;
}
const APART = 24.75;

describe("Automatic: thin rules are not the paper", () => {
	it.each([
		["24 pt lines, 0.75 pt thick", 720, 24, 0.75],
		["21 pt table rows, 0.48 pt borders", 700, 21, 0.48],
		["28 pt lines, 0.5 pt thick", 715, 28, 0.5],
		["18 pt lines, 1 pt thick", 730, 18, 1],
	])("letters on a white page ruled with %s are all written black", (_name, top, gap, thick) => {
		const rows = rules(top, gap);
		const doc = one(`0 g ${rows.map((y) => `72 ${y} 468 ${thick} re f`).join(" ")}`);
		for (const color of ["#000000", "#ffffff"]) {
			const ink = lettersOn(color, rows, thick);
			expect(counts(doc, ink), color).toEqual({ [BLACK]: ink.length });
		}
	});

	it("a letter standing on one rule is written black wherever the rule sits", () => {
		for (const thick of [0.48, 1, 2]) {
			for (const rows of places(125, 25, APART)) {
				const doc = one(`0 g ${rows.map((y) => `72 ${y.toFixed(2)} 468 ${thick} re f`).join(" ")}`);
				const ink = ["#000000", "#ffffff"].flatMap((color, n) => rows.map((y) => letter(color, 200 + n * 200, 792 - y - thick - 0.5)));
				expect(counts(doc, ink), `${thick} pt, from ${rows[0]!.toFixed(1)}`).toEqual({ [BLACK]: ink.length });
			}
		}
	});

	it("a line drawn along one rule, on it or just over it, is written black wherever the rule sits", () => {
		for (const thick of [0.48, 1, 2, 4]) {
			for (const rows of places(75, 25, APART)) {
				const doc = one(`0 g ${rows.map((y) => `72 ${y.toFixed(2)} 468 ${thick} re f`).join(" ")}`);
				for (const over of [thick / 2, thick + 0.6]) {
					const ink = ["#000000", "#ffffff"].flatMap((color, n) =>
						rows.map((y) => stroke(color, [0, 60, 120].map((x): [number, number] => [100 + n * 200 + x, 792 - y - over])))
					);
					expect(counts(doc, ink), `${thick} pt, from ${rows[0]!.toFixed(1)}, ${over} up`).toEqual({ [BLACK]: ink.length });
				}
			}
		}
	});

	it("letters beside thin upright rules are written black", () => {
		const doc = one(`0 g ${Array.from({ length: 40 }, (_, i) => `${72 + i * 11.7} 72 0.75 640 re f`).join(" ")}`);
		const ink = Array.from({ length: 40 }, (_, i) => letter("#000000", 73.5 + i * 11.7, 300));
		expect(counts(doc, ink)).toEqual({ [BLACK]: ink.length });
	});

	it("a grey that shows on white is written as drawn on a ruled white page, not darkened by the rules", () => {
		const rows = rules(720, 24);
		const doc = one(`0 g ${rows.map((y) => `72 ${y} 468 0.75 re f`).join(" ")}`);
		const ink = lettersOn("#808080", rows, 0.75);
		expect(counts(doc, ink)).toEqual({ "0.5 0.5 0.5": ink.length });
	});
});

describe("Automatic: a page dark behind the ink still reads dark", () => {
	it("a dark page painted as touching 1 pt strips: white ink stays, black ink goes light", () => {
		const doc = one(`0.1 g ${Array.from({ length: 792 }, (_, i) => `0 ${i} 612 1 re f`).join(" ")}`);
		expect(counts(doc, [middle("#ffffff")])).toEqual({ [WHITE]: 1 });
		expect(counts(doc, [middle("#000000")])).toEqual({ [LIGHT]: 1 });
	});

	it.each([
		["filled", (y: number) => `72 ${y} 468 0.75 re f`],
		["drawn", (y: number) => `72 ${y + 0.375} m 540 ${y + 0.375} l S`],
	])("a dark page ruled with thin white lines, %s: white letters stay, black letters go light", (_name, rule) => {
		const rows = rules(720, 24);
		const doc = one(`0.1 g 0 0 612 792 re f 1 g 1 G 0.75 w ${rows.map(rule).join(" ")}`);
		const white = lettersOn("#ffffff", rows, 0.75);
		const black = lettersOn("#000000", rows, 0.75);
		expect(counts(doc, white)).toEqual({ [WHITE]: white.length });
		expect(counts(doc, black)).toEqual({ [LIGHT]: black.length });
	});

	it("a 16 pt dark band on a white page, wherever it sits: white letters in it stay, black letters in it go light", () => {
		for (const rows of places(65, 13, 2 * APART)) {
			const doc = one(`0.1 g ${rows.map((y) => `72 ${y.toFixed(2)} 468 16 re f`).join(" ")}`);
			const ink = ["#ffffff", "#000000"].flatMap((color, n) => rows.map((y) => letter(color, 200 + n * 200, 792 - y - 4)));
			expect(counts(doc, ink), `from ${rows[0]!.toFixed(1)}`).toEqual({ [WHITE]: rows.length, [LIGHT]: rows.length });
		}
	});
});

describe("Automatic: a light patch on a dark page", () => {
	it("ink on a white band drawn as one wide line is written black, and beside it black ink goes light", () => {
		const doc = one("0.1 g 0 0 612 792 re f 1 G 40 w 100 400 m 512 400 l S");
		expect([counts(doc, [middle("#000000")]), counts(doc, [middle("#ffffff")])]).toEqual([{ [BLACK]: 1 }, { [BLACK]: 1 }]);
		expect(counts(doc, [letter("#000000", 300, 200)])).toEqual({ [LIGHT]: 1 });
	});
});

describe("Automatic: a clip that is not one rectangle", () => {
	it("ink on a white card filled under a rounded clip, on a dark page, is written black", () => {
		const round = "110 200 m 502 200 l 512 200 512 210 512 210 c 512 590 l 512 600 502 600 502 600 c 110 600 l 100 600 100 590 100 590 c 100 210 l 100 200 110 200 110 200 c h W n";
		const doc = one(`0.1 g 0 0 612 792 re f q ${round} 1 g 100 200 412 400 re f Q`);
		expect([counts(doc, [middle("#000000")]), counts(doc, [middle("#ffffff")])]).toEqual([{ [BLACK]: 1 }, { [BLACK]: 1 }]);
	});

	it("black ink beside a small round badge, filled page-size under its clip, is written black", () => {
		const circle = "60 700 m 60 716 46 730 30 730 c 14 730 0 716 0 700 c 0 684 14 670 30 670 c 46 670 60 684 60 700 c h W n";
		const doc = one(`1 g 0 0 612 792 re f q ${circle} 0 g 0 0 612 792 re f Q`);
		expect(counts(doc, [middle("#000000")])).toEqual({ [BLACK]: 1 });
	});
});
