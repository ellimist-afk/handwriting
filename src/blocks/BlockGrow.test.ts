import { describe, expect, it } from "vitest";
import { emptyPage, parsePage, serializePage, type PageData } from "../model/PageData";
import { strokeFrom } from "../ink/ScribbleErase.fixture";
import type { InkStroke } from "../ink/Stroke";
import { BLOCK_EMPTY_ROWS, blockPageWithStrokes, fittedBlockBox, saveBlockStrokes } from "./BlockGrow";
import { BLOCK_MIN_ROWS, blockLayout } from "./BlockEmbed";

const ROW = 24;
const NOTE_ID = "11111111-2222-3333-4444-555555555555";
const BLOCK_1 = `${NOTE_ID}.block1`;

const inkTo = (label: string, y: number): InkStroke => strokeFrom(label, [{ x: 20, y: Math.max(0, y - 10) }, { x: 60, y }]);
const bottomOf = (s: InkStroke): number => s.bbox.y + s.bbox.height;

function block(height: number, strokes: InkStroke[] = []): PageData {
	const page = { ...emptyPage(BLOCK_1), surface: "block" } as PageData;
	page.blockBox = { width: 640, height };
	page.strokes = strokes;
	return page;
}

describe("a block read from its file stands with the rows it was saved with", () => {
	const through = (letters: number, line: number, made: number): number[][] => Array.from({ length: 60 }, (_, i) => {
		const rowPx = letters * line, zoom = letters / made, unit = rowPx / zoom;
		const rows = (box: PageData["blockBox"]): number => blockLayout(box!, 700, rowPx, zoom)!.rows;
		const filed = (box: PageData["blockBox"]): PageData["blockBox"] => parsePage(serializePage({ ...block(1), blockBox: box }), BLOCK_1).data.blockBox;
		const box = fittedBlockBox({ width: 640 / zoom, height: 3 * unit }, [{ ...inkTo("low", 10), bbox: { x: 20, y: 0, width: 40, height: (i + 0.5) * unit } }], unit)!;
		const once = filed(box);
		let often = once;
		for (let n = 1; n < 10; n++) often = filed(often);
		return [rows(box), rows(once), rows(often)];
	});
	it.each([
		[17, 1.618, 17], [17, 1.625, 17], [16, 1.618, 16], [17, 1.618, 16], [15, 1.7, 15], [16, 1.6, 16],
		[16, 1.5, 16], [17, 1.5, 17], [17, 1.5, 16],
	])("letters %s px at line height %s, the note made at %s px: 60 heights, no row more", (letters, line, made) => {
		expect(through(letters, line, made)).toEqual(Array.from({ length: 60 }, (_, i) => [i + 4, i + 4, i + 4]));
	});
});

describe("a handwriting block's height follows its ink", () => {
	it("C1: ink near the bottom grows the box to the lowest ink's row plus three empty rows", () => {
		const low = inkTo("low", 3 * ROW + 5);
		const rowOfLowest = Math.floor(bottomOf(low) / ROW);
		const box = fittedBlockBox({ width: 640, height: 3 * ROW }, [inkTo("high", 10), low], ROW);
		expect(box).toEqual({ width: 640, height: (rowOfLowest + 1 + BLOCK_EMPTY_ROWS) * ROW });
		expect(box!.height).toBeGreaterThan(3 * ROW);
	});

	it("C1: ink that ends exactly on a row line belongs to the row above it, not the next", () => {
		const s = inkTo("edge", 10);
		const at = bottomOf(s);
		const moved = { ...s, bbox: { ...s.bbox, y: s.bbox.y + (2 * ROW - at) } };
		expect(fittedBlockBox({ width: 640, height: 3 * ROW }, [moved], ROW)!.height).toBe((2 + BLOCK_EMPTY_ROWS) * ROW);
	});

	it("C2: erasing back up shrinks the box", () => {
		const high = inkTo("high", 10);
		const grown = fittedBlockBox({ width: 640, height: 3 * ROW }, [high, inkTo("low", 9 * ROW)], ROW)!;
		const shrunk = fittedBlockBox(grown, [high], ROW)!;
		expect(shrunk.height).toBeLessThan(grown.height);
		expect(shrunk.height).toBe((1 + BLOCK_EMPTY_ROWS) * ROW);
	});

	it("C2: never under three rows, with no ink or ink above the top", () => {
		expect(fittedBlockBox({ width: 640, height: 12 * ROW }, [], ROW)!.height).toBe(BLOCK_MIN_ROWS * ROW);
		const above = inkTo("above", 10);
		const lifted = { ...above, bbox: { ...above.bbox, y: -40 } };
		expect(fittedBlockBox({ width: 640, height: 12 * ROW }, [lifted], ROW)!.height).toBe(BLOCK_MIN_ROWS * ROW);
	});

	it("C2: no usable box or row height gives no box", () => {
		expect(fittedBlockBox({ width: 0, height: 72 }, [], ROW)).toBeNull();
		expect(fittedBlockBox({ width: 640, height: 72 }, [], 0)).toBeNull();
		expect(fittedBlockBox({ width: 640, height: 72 }, [], Number.NaN)).toBeNull();
	});

	it("C3: only the height changes; the width and every stroke are byte-same", () => {
		const strokes = [inkTo("a", 10), inkTo("b", 7 * ROW)];
		const before = block(3 * ROW, strokes);
		const strokesBytes = JSON.stringify(before.strokes);
		const after = blockPageWithStrokes(before, strokes, ROW);
		expect(after.blockBox!.width).toBe(before.blockBox!.width);
		expect(after.blockBox!.height).not.toBe(before.blockBox!.height);
		expect(JSON.stringify(after.strokes)).toBe(strokesBytes);
		expect(JSON.stringify(before.strokes)).toBe(strokesBytes);
		expect(before.blockBox!.height).toBe(3 * ROW);
		const strip = (p: PageData): string => serializePage({ ...p, blockBox: undefined } as PageData);
		expect(strip(after)).toBe(strip({ ...before, strokes }));
	});

	it("C3: a box that already fits is kept as it is (the same object, no new height)", () => {
		const strokes = [inkTo("a", 10)];
		const fits = block((1 + BLOCK_EMPTY_ROWS) * ROW, strokes);
		expect(blockPageWithStrokes(fits, strokes, ROW).blockBox).toBe(fits.blockBox);
	});

	it("its save: the block's page with the new strokes and the fitted box goes to the store under the block's id", () => {
		const asked: Array<[string, PageData]> = [];
		const store = { schedule: (id: string, data: PageData) => { asked.push([id, data]); } };
		const strokes = [inkTo("a", 6 * ROW)];
		const saved = saveBlockStrokes(store, BLOCK_1, block(3 * ROW), strokes, ROW);
		expect(asked).toHaveLength(1);
		expect(asked[0]![0]).toBe(BLOCK_1);
		expect(asked[0]![1]).toBe(saved);
		expect(saved.strokes).toBe(strokes);
		expect(saved.blockBox!.height).toBe(fittedBlockBox({ width: 640, height: 3 * ROW }, strokes, ROW)!.height);
	});

	it("its save refuses a page that is not a block's, and asks no save", () => {
		const asked: string[] = [];
		const store = { schedule: (id: string) => { asked.push(id); } };
		const note = emptyPage(NOTE_ID);
		expect(() => saveBlockStrokes(store, NOTE_ID, note, [], ROW)).toThrow(/not a handwriting block's page/);
		expect(asked).toEqual([]);
	});
});
