import { describe, expect, it } from "vitest";

import { isSafePageId } from "../model/PageData";
import { blockPageId, isBlockPageId, noteIdOfBlock } from "./BlockIdentity";

const NOTE_ID = "11111111-2222-3333-4444-555555555555";

describe("block page ids", () => {
	it("a note's block n is `<note id>.block<n>`, a safe page id", () => {
		const id = blockPageId(NOTE_ID, 1);
		expect(id).toBe(`${NOTE_ID}.block1`);
		expect(isSafePageId(id)).toBe(true);
		expect(noteIdOfBlock(`${NOTE_ID}.block10`)).toBe(NOTE_ID);
	});

	it("A11: an id ending in -<digits> is refused, as is any number below 1", () => {
		expect(isBlockPageId(`${NOTE_ID}.block1-1765497600000`)).toBe(false);
		expect(isBlockPageId(`${NOTE_ID}.block-1`)).toBe(false);
		expect(isBlockPageId(`${NOTE_ID}.block0`)).toBe(false);
		expect(blockPageId(NOTE_ID, 0)).toBeNull();
		expect(blockPageId(NOTE_ID, 1.5)).toBeNull();
	});

	it("the note's own id and the slides id are not block ids", () => {
		expect(isBlockPageId(NOTE_ID)).toBe(false);
		expect(isBlockPageId(`${NOTE_ID}.slides`)).toBe(false);
		expect(noteIdOfBlock(NOTE_ID)).toBeNull();
	});
});
