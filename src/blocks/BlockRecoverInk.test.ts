import { describe, expect, it } from "vitest";
import { emptyPage, serializePage } from "../model/PageData";
import { findInkOffPage, type FindInkAdapter } from "../recover/FindInk";
import { computeBBox, type InkStroke } from "../ink/Stroke";

const FOLDER = ".handwriting";
const NOTE_ID = "11111111-2222-3333-4444-555555555555";
const BLOCK_1 = `${NOTE_ID}.block1`;
const OTHER_NOTE = "99999999-8888-7777-6666-555555555555";

function stroke(id: string): InkStroke {
	const width = 2;
	const points = [{ x: 20, y: 20, pressure: 0.5, t: 0 }, { x: 50, y: 40, pressure: 0.5, t: 8 }];
	return { id, color: "#000", width, tool: "pen", points, bbox: computeBBox(points, width * 2), createdAt: 1 } as InkStroke;
}

function page(id: string, surface: "inline" | "block"): string {
	const p = emptyPage(id);
	p.surface = surface;
	if (surface === "block") p.blockBox = { width: 600, height: 120 };
	p.strokes = [stroke(`${id}-s`)];
	return serializePage(p);
}

function adapter(files: Record<string, string>): FindInkAdapter {
	const all = new Map(Object.entries(files).map(([name, text]) => [`${FOLDER}/${name}`, text]));
	return {
		exists: async (p) => p === FOLDER,
		list: async (p) => ({ files: p === FOLDER ? [...all.keys()] : [], folders: [] }),
		stat: async (p) => (all.has(p) ? { mtime: 1700000000000, size: all.get(p)!.length } : null),
		read: async (p) => {
			const t = all.get(p);
			if (t === undefined) throw new Error(`ENOENT ${p}`);
			return t;
		},
	};
}

async function rows(notes: Record<string, string[]>) {
	const files = {
		[`${BLOCK_1}.json`]: page(BLOCK_1, "block"),
		[`${OTHER_NOTE}.json`]: page(OTHER_NOTE, "inline"),
	};
	const result = await findInkOffPage(adapter(files), [FOLDER], { censusReady: true, notesFor: (id) => notes[id] ?? [], pdfHeadAt: async () => null });
	expect(result.ready, "precondition: the list ran").toBe(true);
	return result.rows;
}

describe("A12: Recover ink takes a block's page as its note's, as a Slides page", () => {
	it("a live block page whose note is found is on its page: no row", async () => {
		const found = await rows({ [NOTE_ID]: ["n.md"], [OTHER_NOTE]: ["o.md"] });
		expect(found.map((r) => r.pageId), "a block page on its page was listed as lost ink").toEqual([]);
	});

	it("a live block page whose note is gone shows with no put-back", async () => {
		const found = await rows({ [OTHER_NOTE]: ["o.md"] });
		const row = found.find((r) => r.pageId === BLOCK_1);
		expect(row, "the block page whose note is gone is not listed").toBeDefined();
		expect(row!.canPutBack, "a block row offers a put-back").toBe(false);
		expect(row!.notes).toEqual([]);
	});

	it("control: a note's own live page whose note is gone still shows with its put-back", async () => {
		const found = await rows({ [NOTE_ID]: ["n.md"] });
		const row = found.find((r) => r.pageId === OTHER_NOTE);
		expect(row).toBeDefined();
		expect(row!.canPutBack).toBe(true);
	});
});
