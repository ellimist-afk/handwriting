// A OneDrive copy `<id>-<computer name>.json` is never a page of its own: the instance listing and Find ink count it as its live page's kept copy.
import { describe, expect, it, vi } from "vitest";
vi.mock("obsidian", async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	normalizePath: (p: string) => p.replace(/\\/g, "/").replace(/\/+/g, "/"),
	Notice: class { constructor(_text: string) {} },
}));
import { FakeAdapter } from "./FakeAdapter";
import { PageStore } from "./PageStore";
import { findInkOffPage, type FindInkAdapter, type FindInkLookups } from "../recover/FindInk";

const FOLDER = ".handwriting";
const NOTE = "3b7d9e21-0c4a-4f6e-8a15-2d9c7b4e6f80";
const PDF = "pdf-9f2c41d07a5e6b38";
const PC = "SURFACE-PRO";

function page(id: string, ...strokes: string[]): string {
	return JSON.stringify({ schemaVersion: 1, pageId: id, surface: "inline", textBoxes: [], images: [],
		strokes: strokes.map((s) => ({ id: s, tool: "pen", color: "#5f6673", width: 2.86, createdAt: 1700000000000,
			pts: [10, 20, 0.5, 0, 11, 21, 0.5, 1] })) });
}

async function idsFor(prefix: string, files: Record<string, string>): Promise<string[]> {
	const fake = new FakeAdapter();
	const inFolder = (folder: string) => [...fake.files.keys()].filter((p) => p.startsWith(`${folder}/`) && !p.slice(folder.length + 1).includes("/"));
	const adapter = Object.assign(fake, { list: async (folder: string) => ({ files: inFolder(folder), folders: [] as string[] }) });
	for (const [name, text] of Object.entries(files)) fake.files.set(`${FOLDER}/${name}`, text);
	return (await new PageStore({ vault: { adapter } } as never, FOLDER).listIds(prefix)).sort();
}

describe("the instance listing leaves out a OneDrive copy", () => {
	it("PDF page: the copy is not listed as an instance; the live page is", async () => {
		expect(await idsFor(PDF, { [`${PDF}.json`]: page(PDF, "a"), [`${PDF}-${PC}.json`]: page(PDF, "a", "b") })).toEqual([PDF]);
	});
	it("PDF page: a copy whose live page is gone is not listed either", async () => {
		expect(await idsFor(PDF, { [`${PDF}-${PC}.json`]: page(PDF, "b") })).toEqual([]);
	});
	it("PDF page: a copy whose field names itself is not listed either, by its name alone", async () => {
		expect(await idsFor(PDF, { [`${PDF}.json`]: page(PDF, "a"), [`${PDF}-${PC}.json`]: page(`${PDF}-${PC}`, "b") })).toEqual([PDF]);
	});
	it("PDF page: a copy of the second instance is not listed; both instances are", async () => {
		expect(await idsFor(PDF, { [`${PDF}.json`]: page(PDF, "a"), [`${PDF}-2.json`]: page(`${PDF}-2`, "b"), [`${PDF}-2-${PC}.json`]: page(`${PDF}-2`, "b", "c") })).toEqual([PDF, `${PDF}-2`]);
	});
	it("control: every id the plugin mints stays listed", async () => {
		const ids = [PDF, `${PDF}-2`, `${PDF}-12`, `${PDF}.slides`, `${PDF}-2.slides`, `${PDF}-${PC}.slides`];
		expect(await idsFor(PDF, Object.fromEntries(ids.map((id) => [`${id}.json`, page(id, "a")])))).toEqual([...ids].sort());
	});
	it("control: a note page's suffixed file, which names alone cannot tell, is listed as before", async () => {
		expect(await idsFor(NOTE, { [`${NOTE}.json`]: page(NOTE, "a"), [`${NOTE}-${PC}.json`]: page(NOTE, "a", "b") })).toEqual([NOTE, `${NOTE}-${PC}`]);
	});
	it("control: a PDF's second instance, its own id in its field, stays listed", async () => {
		expect(await idsFor(PDF, { [`${PDF}.json`]: page(PDF, "a"), [`${PDF}-2.json`]: page(`${PDF}-2`, "b") })).toEqual([PDF, `${PDF}-2`]);
	});
	it("control: a plain second id `<id>-2` stays listed whatever its field says", async () => {
		expect(await idsFor(PDF, { [`${PDF}.json`]: page(PDF, "a"), [`${PDF}-2.json`]: page(PDF, "b") })).toEqual([PDF, `${PDF}-2`]);
	});
	it("control: a UUID page beside a live page named its first part stays listed", async () => {
		const head = NOTE.slice(0, NOTE.indexOf("-"));
		expect(await idsFor(head, { [`${head}.json`]: page(head, "a"), [`${NOTE}.json`]: page(NOTE, "b") })).toEqual([head, NOTE]);
	});
});

function findInkAdapter(files: Record<string, string>): FindInkAdapter {
	const all = new Map(Object.entries(files).map(([name, text]) => [`${FOLDER}/${name}`, text]));
	return {
		exists: async (p) => p === FOLDER,
		list: async (p) => ({ files: p === FOLDER ? [...all.keys()] : [], folders: [] }),
		stat: async (p) => (all.has(p) ? { mtime: 1700000000000, size: all.get(p)!.length } : null),
		read: async (p) => {
			const text = all.get(p);
			if (text === undefined) throw new Error(`no file ${p}`);
			return text;
		},
	};
}

function lookups(notes: Record<string, string[]>): FindInkLookups {
	return { censusReady: true, notesFor: (id) => notes[id] ?? [], pdfHeadAt: async () => null };
}

async function rowFor(name: string, files: Record<string, string>, notes: Record<string, string[]>) {
	const result = await findInkOffPage(findInkAdapter(files), [FOLDER], lookups(notes));
	return result.rows.find((r) => r.path === `${FOLDER}/${name}`) ?? null;
}

describe("Find ink lists a OneDrive copy as its live page's kept copy", () => {
	it("note page: one kept sync-copy row against the live page", async () => {
		const name = `${NOTE}-${PC}.json`;
		const row = await rowFor(name, { [`${NOTE}.json`]: page(NOTE, "a"), [name]: page(NOTE, "a", "b") }, { [NOTE]: ["Notes/a.md"] });
		expect(row).toMatchObject({ where: "kept", kind: "sync-copy", pageId: NOTE, notes: ["Notes/a.md"], strokes: 2 });
	});
	it("control: a plain second id `<id>-2` is not called a sync tool's copy", async () => {
		const name = `${NOTE}-2.json`;
		const row = await rowFor(name, { [`${NOTE}.json`]: page(NOTE, "a"), [name]: page(NOTE, "a", "b") }, { [NOTE]: ["Notes/a.md"] });
		expect(row?.kind ?? null).not.toBe("sync-copy");
	});
	it("control: a suffixed file a note owns is not called a sync tool's copy", async () => {
		const name = `${NOTE}-${PC}.json`;
		const row = await rowFor(name, { [`${NOTE}.json`]: page(NOTE, "a"), [name]: page(NOTE, "a", "b") }, { [NOTE]: ["Notes/a.md"], [`${NOTE}-${PC}`]: ["Notes/b.md"] });
		expect(row?.kind ?? null).not.toBe("sync-copy");
	});
	it("control: a suffixed file with no live page beside it is not called a sync tool's copy", async () => {
		const name = `${NOTE}-${PC}.json`;
		const row = await rowFor(name, { [name]: page(NOTE, "a", "b") }, { [NOTE]: ["Notes/a.md"] });
		expect(row?.kind ?? null).not.toBe("sync-copy");
	});
});
