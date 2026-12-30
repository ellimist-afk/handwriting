import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("obsidian", () => ({
	normalizePath: (p: string) => p.replace(/\\/g, "/").replace(/\/+/g, "/"),
}));

import { PageStore } from "../persistence/PageStore";
import { FakeAdapter } from "../persistence/FakeAdapter";
import { emptyPage, type PageData } from "../model/PageData";
import { strokeFrom } from "../ink/ScribbleErase.fixture";

const NOTE_ID = "11111111-2222-3333-4444-555555555555";
const BLOCK_1 = `${NOTE_ID}.block1`;
const BLOCK_10 = `${NOTE_ID}.block10`;

function blockJson(id: string, ...labels: string[]): string {
	const page = { ...emptyPage(id), surface: "block" } as PageData;
	page.strokes = labels.map((label, i) => strokeFrom(label, [{ x: 10, y: 10 + i }, { x: 40, y: 12 + i }]));
	return JSON.stringify(page);
}

function disk() {
	const adapter = new FakeAdapter() as FakeAdapter & {
		list(folder: string): Promise<{ files: string[]; folders: string[] }>;
	};
	const inFolder = (folder: string) =>
		[...adapter.files.keys()].filter((p) => p.startsWith(folder + "/") && !p.slice(folder.length + 1).includes("/"));
	adapter.list = async (folder: string) => {
		const files = inFolder(folder);
		if (files.length === 0 && !adapter.dirs.has(folder)) {
			throw Object.assign(new Error(`ENOENT: no such file or directory, scandir '${folder}'`), { code: "ENOENT" });
		}
		return { files, folders: [] };
	};
	const exists = adapter.exists.bind(adapter);
	adapter.exists = async (p: string) => (await exists(p)) || inFolder(p).length > 0;
	return adapter;
}

type Disk = ReturnType<typeof disk>;

beforeEach(() => {
	vi.useFakeTimers();
	(globalThis as { window?: unknown }).window = globalThis;
});

const store = (d: Disk) => new PageStore({ vault: { adapter: d } } as never, ".handwriting", () => 6_000_000);

function trash(d: Disk, pageId: string, stamp: number, text: string): string {
	const path = `.handwriting/trash/${pageId}-${stamp}.json`;
	d.files.set(path, text);
	d.mtimes.set(path, stamp);
	return path;
}

const ids = (page: { data: PageData } | null | undefined) => page?.data.strokes.map((x) => x.id) ?? [];

describe("pin, green at base: block pages and their trash copies", () => {
	it("block 1 and block 10 each take back their own trash copy, not the other's", async () => {
		const d = disk();
		const one = trash(d, BLOCK_1, 5_000_000, blockJson(BLOCK_1, "one"));
		const ten = trash(d, BLOCK_10, 5_001_000, blockJson(BLOCK_10, "ten"));
		expect(ids(await store(d).load(BLOCK_10)), "block 10 took the wrong copy").toEqual(["ten"]);
		expect(d.files.has(one), "block 1's copy left the trash on block 10's load").toBe(true);
		expect(ids(await store(d).load(BLOCK_1)), "block 1 took the wrong copy").toEqual(["one"]);
		expect(d.files.has(ten)).toBe(false);
	});

	it("block 10 with only block 1's copy in the trash takes nothing", async () => {
		const d = disk();
		const one = trash(d, BLOCK_1, 5_000_000, blockJson(BLOCK_1, "one"));
		expect(ids(await store(d).load(BLOCK_10)), "block 10 took block 1's copy").toEqual([]);
		expect(d.files.has(one), "block 1's copy left the trash").toBe(true);
	});

	it("block 1 with only block 10's copy in the trash takes nothing", async () => {
		const d = disk();
		const ten = trash(d, BLOCK_10, 5_000_000, blockJson(BLOCK_10, "ten"));
		expect(ids(await store(d).load(BLOCK_1)), "block 1 took block 10's copy").toEqual([]);
		expect(d.files.has(ten), "block 10's copy left the trash").toBe(true);
	});

	it("the note's own page never takes a block's trash copy", async () => {
		const d = disk();
		const one = trash(d, BLOCK_1, 5_000_000, blockJson(BLOCK_1, "one"));
		expect(ids(await store(d).load(NOTE_ID)), "the note took its block's copy").toEqual([]);
		expect(d.files.has(one), "the block's copy left the trash").toBe(true);
	});
});
