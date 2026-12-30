import { describe, expect, it } from "vitest";

import { inkToSvg, inkToSvgSliced, readSvgCopyMarker } from "../ink/SvgExport";
import { strokeFrom } from "../ink/ScribbleErase.fixture";

const strokes = [
	strokeFrom("s1", [{ x: 10, y: 12 }, { x: 40, y: 18 }, { x: 70, y: 14 }]),
	strokeFrom("s2", [{ x: 12, y: 40 }, { x: 55, y: 44 }]),
];
const marker = { pageId: "11111111-2222-3333-4444-555555555555.block1", stamp: "abc" };
const go = async (): Promise<boolean> => true;
const viewBoxOf = (svg: string): string | undefined => /viewBox="([^"]*)"/.exec(svg)?.[1];
const bodyOf = (svg: string): string => svg.replace(/^<svg[^>]*>/, "");

describe("the block picture's frame", () => {
	it("C1: with no box, the sliced copy writes the export's text and the ink's bounds plus the margin", async () => {
		const sliced = await inkToSvgSliced(strokes, marker, go);
		expect(sliced).toBe(inkToSvg(strokes, undefined, marker));
		const [x, y] = (viewBoxOf(sliced ?? "") ?? "").split(" ").map(Number);
		expect(x).toBeCloseTo(Math.min(...strokes.map((s) => s.bbox.x)) - 12, 6);
		expect(y).toBeCloseTo(Math.min(...strokes.map((s) => s.bbox.y)) - 12, 6);
	});

	it("C2: with a box, the viewBox is the block's box and the strokes are the same", async () => {
		const box = { x: 0, y: 0, width: 600, height: 120 };
		const framed = await inkToSvgSliced(strokes, marker, go, undefined, undefined, box);
		const plain = await inkToSvgSliced(strokes, marker, go);
		expect(viewBoxOf(framed ?? "")).toBe("0 0 600 120");
		expect(framed).toContain(`data-handwriting-copy="${marker.pageId}"`);
		expect(bodyOf(framed ?? "")).toBe(bodyOf(plain ?? ""));
	});

	it("C2: an empty block keeps its picture, with the block's box and its mark and no stroke", async () => {
		const box = { x: 0, y: 0, width: 600, height: 120 };
		const empty = await inkToSvgSliced([], marker, go, undefined, undefined, box);
		expect(viewBoxOf(empty ?? "")).toBe("0 0 600 120");
		expect(readSvgCopyMarker(empty ?? "")).toEqual(marker);
		expect(empty).not.toContain("<path");
		expect(await inkToSvgSliced([], marker, go), "with no box, no ink is still no picture").toBe("");
	});
});
