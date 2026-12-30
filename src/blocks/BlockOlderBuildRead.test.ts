import { describe, expect, it } from "vitest";
import { emptyPage, serializePage } from "../model/PageData";
import { FakeAdapter } from "../persistence/FakeAdapter";
import { PageStore } from "../persistence/PageStore";
import { findInkOffPage, type FindInkAdapter } from "../recover/FindInk";
import { computeBBox, type InkStroke } from "../ink/Stroke";

const FOLDER = ".handwriting";
const NOTE_ID = "11111111-2222-3333-4444-555555555555";
const BLOCK_1 = `${NOTE_ID}.block1`;
const BLOCK_10 = `${NOTE_ID}.block10`;

function stroke(id: string, x = 10): InkStroke {
	const width = 2;
	const points = [{ x, y: 10, pressure: 0.5, t: 0 }, { x: x + 10, y: 20, pressure: 0.5, t: 8 }];
	return { id, color: "#000", width, tool: "pen", points, bbox: computeBBox(points, width * 2), createdAt: 1 } as InkStroke;
}

function folder() {
	const fake = new FakeAdapter();
	fake.dirs.add(FOLDER);
	const note = emptyPage(NOTE_ID);
	note.surface = "inline";
	note.strokes = [stroke("note-stroke", 5)];
	fake.externalWrite(`${FOLDER}/${NOTE_ID}.json`, serializePage(note));
	const blocks = new Map<string, string>();
	for (const [id, s] of [[BLOCK_1, "block-one"], [BLOCK_10, "block-ten"]] as const) {
		const page = emptyPage(id);
		page.surface = "block";
		page.strokes = [stroke(s, 40)];
		const path = `${FOLDER}/${id}.json`;
		fake.externalWrite(path, serializePage(page));
		blocks.set(path, fake.files.get(path)!);
	}
	const reads: string[] = [];
	const read = fake.read.bind(fake);
	fake.read = async (p: string) => {
		reads.push(p);
		return read(p);
	};
	const inFolder = (f: string) => [...fake.files.keys()].filter((p) => p.startsWith(`${f}/`) && !p.slice(f.length + 1).includes("/"));
	const adapter = Object.assign(fake, { list: async (f: string) => ({ files: inFolder(f), folders: [] as string[] }) });
	return { fake, adapter, blocks, reads };
}

function untouched(f: ReturnType<typeof folder>, where: string): void {
	expect(f.fake.log, `${where}: the folder was written, renamed or removed in`).toEqual([]);
	for (const [path, bytes] of f.blocks) expect(f.fake.files.get(path), `${where}: ${path} is not byte-same`).toBe(bytes);
}

describe("block pages beside a note, read by an older build's code", () => {
	it("the note's load reads only the note's page, gives only its strokes, and writes nothing", async () => {
		const f = folder();
		const loaded = await new PageStore({ vault: { adapter: f.adapter } } as never).load(NOTE_ID);
		expect(loaded?.data.strokes.map((s) => s.id), "the note's load did not give the note's own strokes").toEqual(["note-stroke"]);
		expect(f.reads.filter((p) => p.includes(".block")), "the note's load read a block page").toEqual([]);
		untouched(f, "after the note's load");
	});

	it("Recover ink's folder list reads the block pages and writes nothing", async () => {
		const f = folder();
		const result = await findInkOffPage(f.adapter as unknown as FindInkAdapter, [FOLDER], {
			censusReady: true,
			notesFor: (id) => (id === NOTE_ID ? ["n.md"] : []),
			pdfHeadAt: async () => null,
		});
		expect(result.ready, "precondition: the list ran").toBe(true);
		expect(result.unchecked, "precondition: the folder was listed").toBe(false);
		untouched(f, "after Recover ink's list");
	});
});
