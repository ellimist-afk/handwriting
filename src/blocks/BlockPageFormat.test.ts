import { describe, expect, it } from "vitest";

import { emptyPage, parsePage, serializePage, type PageData } from "../model/PageData";
import { isNotePageId } from "../export/AutoSvgCopyHost";
import { strokeFrom } from "../ink/ScribbleErase.fixture";

const NOTE_ID = "11111111-2222-3333-4444-555555555555";
const BLOCK_ID = `${NOTE_ID}.block1`;

function blockPage(id: string): PageData {
	const page = { ...emptyPage(id), surface: "block" } as PageData;
	page.strokes = [
		strokeFrom("s1", [{ x: 10, y: 12 }, { x: 40, y: 18 }, { x: 70, y: 14 }]),
		strokeFrom("s2", [{ x: 12, y: 40 }, { x: 55, y: 44 }]),
	];
	return page;
}

describe("an ink block's page in the page format", () => {
	it("B1: a block page saves and loads back byte-same, its surface kept", () => {
		const saved = serializePage(blockPage(BLOCK_ID));
		const back = parsePage(saved, "fallback").data;
		expect(back.surface).toBe("block");
		expect(back.pageId).toBe(BLOCK_ID);
		expect(serializePage(back)).toBe(saved);
	});

	it("a block page's box saves and loads back byte-same", () => {
		const page = { ...blockPage(BLOCK_ID), blockBox: { width: 612.5, height: 96 } } as PageData;
		const saved = serializePage(page);
		const back = parsePage(saved, "fallback").data;
		expect(back.blockBox).toEqual({ width: 612.5, height: 96 });
		expect(serializePage(back)).toBe(saved);
	});

	it("a bad box on a block page is read as no box and written back as found, byte-same", () => {
		const bad = { width: 0, height: "tall" };
		const saved = serializePage({ ...blockPage(BLOCK_ID), unknownTop: { blockBox: bad } } as PageData);
		const back = parsePage(saved, "fallback").data;
		expect(back.blockBox, "a bad box was read as a box").toBeUndefined();
		expect(back.unknownTop?.blockBox).toEqual(bad);
		expect(serializePage(back)).toBe(saved);
	});

	it("a box on a note's page is not read, and is written back as found, byte-same", () => {
		const box = { width: 600, height: 96 };
		const saved = serializePage({ ...emptyPage(NOTE_ID), unknownTop: { blockBox: box } } as PageData);
		const back = parsePage(saved, "fallback").data;
		expect(back.blockBox, "a note's page read a block box").toBeUndefined();
		expect(back.unknownTop?.blockBox).toEqual(box);
		expect(serializePage(back)).toBe(saved);
	});
});

describe("the automatic svg copy leaves block pages to their own writer", () => {
	it("A4 and C3: a block page is not a note page, so a save of it marks no copy owed", () => {
		expect(isNotePageId(BLOCK_ID)).toBe(false);
		expect(isNotePageId(`${NOTE_ID}.block10`)).toBe(false);
	});

	it("control: the note's own page is still a note page", () => {
		expect(isNotePageId(NOTE_ID)).toBe(true);
	});
});
