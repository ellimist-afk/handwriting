import { describe, expect, it } from "vitest";
import type { InkStroke } from "../ink/Stroke";
import { emptyPage, serializePage, type PageData } from "../model/PageData";
import { findInkOffPage, type FindInkAdapter, type FindInkLookups } from "../recover/FindInk";

const FOLDER = ".handwriting";
const NOTE_ID = "0b6f1d2e-0000-4000-8000-00000000a001";
const BOARD_ID = "0b6f1d2e-0000-4000-8000-00000000b001.board";

function stroke(x: number, id: string): InkStroke {
	return {
		id,
		page: 1,
		tool: "pen",
		color: "#111111",
		width: 2,
		createdAt: 0,
		points: [
			{ x, y: 10, pressure: 0.5, t: 0 },
			{ x: x + 10, y: 20, pressure: 0.5, t: 8 },
		],
		bbox: { x, y: 10, width: 10, height: 10 },
	};
}

function noteInk(id = NOTE_ID): string {
	return serializePage({ ...emptyPage(id), strokes: [stroke(10, "n-1")] });
}

function boardInk(id = BOARD_ID): string {
	const page: PageData = { ...emptyPage(id), surface: "canvas-board", boardPaths: ["Boards/Plan.canvas"], strokes: [stroke(40, "b-1")] };
	return serializePage(page);
}

function disk(files: Record<string, string>) {
	const map = new Map(Object.entries(files));
	const folders = (p: string) => [...map.keys()].some((k) => k.startsWith(`${p}/`));
	const adapter: FindInkAdapter = {
		exists: async (p) => map.has(p) || folders(p),
		list: async (p) => ({
			files: [...map.keys()].filter((k) => k.startsWith(`${p}/`) && !k.slice(p.length + 1).includes("/")),
			folders: [],
		}),
		stat: async (p) => (map.has(p) ? { mtime: 1_700_000_000_000, size: map.get(p)!.length } : null),
		read: async (p) => {
			const t = map.get(p);
			if (t === undefined) throw new Error(`no file ${p}`);
			return t;
		},
	};
	return { map, adapter };
}

describe("Recover ink census (FindInk.findInkOffPage) skips board ink", () => {
	const lookups: FindInkLookups = { censusReady: true, notesFor: () => [], pdfHeadAt: async () => null };

	it("a note's live and trashed ink with no note are rows; the board's live and trashed ink beside them are not, byte-same", async () => {
		const files = {
			[`${FOLDER}/${NOTE_ID}.json`]: noteInk(),
			[`${FOLDER}/${BOARD_ID}.json`]: boardInk(),
			[`${FOLDER}/trash/${NOTE_ID}-1700000000000.json`]: noteInk(),
			[`${FOLDER}/trash/${BOARD_ID}-1700000000000.json`]: boardInk(),
		};
		const { map, adapter } = disk(files);
		const found = await findInkOffPage(adapter, [FOLDER], lookups);
		expect(found.ready).toBe(true);
		const paths = found.rows.map((r) => r.path).sort();
		expect(paths.filter((p) => p.includes(NOTE_ID))).toEqual([`${FOLDER}/${NOTE_ID}.json`, `${FOLDER}/trash/${NOTE_ID}-1700000000000.json`]);
		for (const [p, text] of Object.entries(files)) expect(map.get(p), p).toBe(text);
		expect(paths.filter((p) => p.includes(".board"))).toEqual([]);
	});

	it("a board file under a note-shaped name (renamed by hand) is known by what it says it is", async () => {
		const files = {
			[`${FOLDER}/${NOTE_ID}.json`]: noteInk(),
			[`${FOLDER}/0b6f1d2e-0000-4000-8000-00000000c001.json`]: boardInk("0b6f1d2e-0000-4000-8000-00000000c001.board"),
		};
		const { adapter } = disk(files);
		const found = await findInkOffPage(adapter, [FOLDER], lookups);
		expect(found.rows.map((r) => r.path)).toContain(`${FOLDER}/${NOTE_ID}.json`);
		expect(found.rows.map((r) => r.path).filter((p) => p.includes("c001"))).toEqual([]);
	});

	it("a board's save scratch file under the per-device name is never read and never a row; a note's beside it is a row", async () => {
		const noteTmp = `${FOLDER}/${NOTE_ID}+save-local.json.tmp`;
		const boardTmp = `${FOLDER}/${BOARD_ID}+save-local.json.tmp`;
		const files = { [noteTmp]: noteInk(), [boardTmp]: boardInk() };
		const { map, adapter } = disk(files);
		const reads: string[] = [];
		const read = adapter.read;
		adapter.read = async (p: string) => {
			reads.push(p);
			return read(p);
		};
		const found = await findInkOffPage(adapter, [FOLDER], lookups);
		expect(found.ready).toBe(true);
		expect(found.rows.find((r) => r.path === noteTmp)).toMatchObject({ where: "kept", kind: "tmp", pageId: NOTE_ID });
		expect(found.rows.map((r) => r.path).filter((p) => p.includes(".board"))).toEqual([]);
		expect(reads.filter((p) => p.includes(".board")), "a read of the board's scratch file").toEqual([]);
		for (const [p, text] of Object.entries(files)) expect(map.get(p), p).toBe(text);
	});
});
