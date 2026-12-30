import { describe, expect, it } from "vitest";
import type { InkStroke } from "../ink/Stroke";
import { emptyPage, parsePage, serializePage, type PageData } from "../model/PageData";
import { scanForForks, type ForkHost } from "../persistence/ForkResolution";
import { adoptInkFolder, migrateInkFolder, type MigrationAdapter } from "../persistence/InkFolder";
import { findSplitInk, splitInkReportText } from "../persistence/SplitInk";
import { oneDriveCopyOf } from "../persistence/SyncToolCopies";
import { findInkOffPage, type FindInkAdapter } from "../recover/FindInk";
import { BoardStore } from "./BoardStore";

const NOTE_ID = "0b6f1d2e-0000-4000-8000-00000000a001";
const BOARD_ID = "0b6f1d2e-0000-4000-8000-00000000b001.board";
const BOARD_CUT_ID = "0b6f1d2e-0000-4000-8000-00000000b002.board";
const BOARD_PATH = "Boards/Plan.canvas";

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

function noteInk(x = 10, id = NOTE_ID): string {
	return serializePage({ ...emptyPage(id), strokes: [stroke(x, "n-1")] });
}

function boardInk(x = 40, id = BOARD_ID): string {
	const page: PageData = { ...emptyPage(id), surface: "canvas-board", boardPaths: [BOARD_PATH], strokes: [stroke(x, "b-1")] };
	return serializePage(page);
}

function disk(files: Record<string, string>, extraFolders: string[] = []) {
	const map = new Map(Object.entries(files));
	const dirs = new Set(extraFolders);
	const isDir = (p: string) => dirs.has(p) || [...map.keys()].some((k) => k.startsWith(`${p}/`));
	const childrenOf = (p: string) => {
		const files: string[] = [];
		const folders = new Set<string>();
		for (const k of map.keys()) {
			if (!k.startsWith(`${p}/`)) continue;
			const rest = k.slice(p.length + 1);
			const slash = rest.indexOf("/");
			if (slash < 0) files.push(k);
			else folders.add(`${p}/${rest.slice(0, slash)}`);
		}
		for (const d of dirs) if (d.startsWith(`${p}/`) && !d.slice(p.length + 1).includes("/")) folders.add(d);
		return { files, folders: [...folders] };
	};
	const read = async (p: string) => {
		const t = map.get(p);
		if (t === undefined) throw new Error(`no file ${p}`);
		return t;
	};
	const adapter: MigrationAdapter & FindInkAdapter = {
		exists: async (p) => map.has(p) || isDir(p),
		mkdir: async (p) => { dirs.add(p); },
		rename: async (from, to) => {
			const t = map.get(from);
			if (t === undefined) throw new Error(`no file ${from}`);
			map.delete(from);
			map.set(to, t);
		},
		list: async (p) => childrenOf(p),
		read,
		stat: async (p) => (map.has(p) ? { mtime: 1_700_000_000_000, size: map.get(p)!.length } : null),
	};
	return { map, adapter };
}

describe("folder move carries board ink", () => {
	it("a note file, a whole board file, a cut-off board file, a board conflict copy and a board trash copy all move, byte-same; a foreign file stays; the board is still unlisted and its owner still finds it", async () => {
		const from = ".handwriting";
		const to = "handwriting";
		const cut = boardInk(60, BOARD_CUT_ID).slice(0, 10);
		const files: Record<string, string> = {
			[`${from}/${NOTE_ID}.json`]: noteInk(),
			[`${from}/${BOARD_ID}.json`]: boardInk(),
			[`${from}/${BOARD_CUT_ID}.json`]: cut,
			[`${from}/${BOARD_ID}.conflict-1700000000001.json`]: boardInk(41),
			[`${from}/trash/${NOTE_ID}-1700000000000.json`]: noteInk(11),
			[`${from}/trash/${BOARD_ID}-1700000000000.json`]: boardInk(42),
			[`${from}/notes.json`]: `{"mine":true}`,
		};
		const { map, adapter } = disk(files);
		const result = await migrateInkFolder(adapter, from, to);
		const want: Record<string, string> = {};
		for (const [p, text] of Object.entries(files)) {
			if (p.endsWith("/notes.json")) continue;
			want[p.replace(`${from}/`, `${to}/`)] = text;
		}
		expect(map.get(`${to}/${NOTE_ID}.json`)).toBe(files[`${from}/${NOTE_ID}.json`]);
		expect(map.get(`${to}/${BOARD_ID}.json`), "live board file").toBe(want[`${to}/${BOARD_ID}.json`]);
		expect(map.get(`${to}/${BOARD_CUT_ID}.json`), "cut-off board file").toBe(cut);
		expect(map.get(`${to}/${BOARD_ID}.conflict-1700000000001.json`), "board conflict copy").toBe(want[`${to}/${BOARD_ID}.conflict-1700000000001.json`]);
		expect(map.get(`${to}/trash/${BOARD_ID}-1700000000000.json`), "board trash copy").toBe(want[`${to}/trash/${BOARD_ID}-1700000000000.json`]);
		expect([...map.keys()].filter((k) => k.startsWith(`${from}/`))).toEqual([`${from}/notes.json`]);
		expect(result).toEqual({ moved: 6, skipped: 0, unsupported: false });
		const found = await findInkOffPage(adapter, [to], { censusReady: true, notesFor: () => [], pdfHeadAt: async () => null });
		expect(found.ready).toBe(true);
		expect(found.rows.map((r) => r.path).filter((p) => p.includes(".board"))).toEqual([]);
		expect(found.rows.map((r) => r.path).filter((p) => p.includes(NOTE_ID)).length).toBeGreaterThan(0);
		const owners: Record<string, string> = { [BOARD_ID]: BOARD_PATH };
		const store = new BoardStore({
			owners: () => owners,
			saveOwners: () => undefined,
			newId: () => "unused.board",
			load: async (id) => { const t = map.get(`${to}/${id}.json`); return t === undefined ? null : parsePage(t, id); },
			schedule: () => undefined,
			saveNow: async () => undefined,
			landed: () => true,
			remove: async () => false,
			exists: () => true,
			setTimer: () => 0,
			clearTimer: () => undefined,
			notice: () => undefined,
		});
		expect((await store.open(BOARD_PATH)).map((s) => s.id)).toEqual(["b-1"]);
	});
});

describe("startup folder choice counts board ink", () => {
	it("the synced folder holding only a board file is the folder with ink", async () => {
		const { adapter } = disk({ [`handwriting/${BOARD_ID}.json`]: boardInk() }, [".handwriting"]);
		expect(await adapter.exists(".handwriting")).toBe(true);
		expect(await adoptInkFolder(adapter)).toBe("handwriting");
	});
});

function copyShapes(id: string): Record<string, string> {
	return {
		kept: `${id}.conflict-1700000000001.json`,
		migration: `${id}.conflict-migration-1700000000002.json`,
		flush: `${id}.flush-conflict-1700000000003.json`,
		syncthing: `${id}.sync-conflict-20261209-120000-ABCDEFG.json`,
		dropbox: `${id} (PC's conflicted copy 2026-12-09).json`,
		icloud: `${id} 2.json`,
		onedrive: `${id}-DESKTOP.json`,
		outgoing: `${id}.conflict-external-tok1-outgoing.json`,
		incoming: `${id}.conflict-external-tok1-incoming.json`,
	};
}

describe("conflict scan skips board ink at both sites", () => {
	it("every copy shape of a note is listed; the same shape of a board beside it is not, and every file stays byte-same", async () => {
		const folder = ".handwriting";
		const files: Record<string, string> = {
			[`${folder}/${NOTE_ID}.json`]: noteInk(),
			[`${folder}/${BOARD_ID}.json`]: boardInk(),
		};
		let n = 0;
		for (const name of Object.values(copyShapes(NOTE_ID))) files[`${folder}/${name}`] = noteInk(100 + n++);
		for (const name of Object.values(copyShapes(BOARD_ID))) files[`${folder}/${name}`] = boardInk(100 + n++);
		const { map } = disk(files);
		const host: ForkHost = {
			read: async (p) => map.get(p) ?? null,
			stat: async (p) => (map.has(p) ? { mtime: 1_700_000_000_000 } : null),
			saveNow: async () => { throw new Error("the scan writes nothing"); },
			list: async (f) => [...map.keys()].filter((k) => k.startsWith(`${f}/`) && !k.slice(f.length + 1).includes("/")),
			noteFor: () => null,
		};
		const records = await scanForForks(host, folder);
		const shapeOf = (path: string, id: string) => {
			const shapes = copyShapes(id);
			return Object.keys(shapes).find((k) => `${folder}/${shapes[k]}` === path) ?? path;
		};
		const noteShapes = records.filter((r) => r.pageId === NOTE_ID).map((r) => (r.kept ? shapeOf(r.incomingPath, NOTE_ID) : "pair")).sort();
		expect(noteShapes).toEqual(["dropbox", "flush", "icloud", "kept", "migration", "onedrive", "pair", "syncthing"]);
		const boardShapes = records.filter((r) => r.pageId.includes(".board")).map((r) => (r.kept ? shapeOf(r.incomingPath, BOARD_ID) : "pair")).sort();
		expect(boardShapes).toEqual([]);
		for (const [p, text] of Object.entries(files)) expect(map.get(p), p).toBe(text);
	});
});

describe("OneDrive heads: an id ending .board is never a copy", () => {
	it("a name ending .board is no OneDrive copy of the note it starts with, even when its text names that note", async () => {
		const look = (name: string) => ({
			names: new Set([`${NOTE_ID}.json`, name]),
			read: async () => noteInk(),
			noteOwns: () => false,
		});
		expect(await oneDriveCopyOf(`${NOTE_ID}-PC.json`, look(`${NOTE_ID}-PC.json`))).toBe(NOTE_ID);
		expect(await oneDriveCopyOf(`${NOTE_ID}-PC.board.json`, look(`${NOTE_ID}-PC.board.json`))).toBeNull();
	});
});

describe("split-ink report skips board ink", () => {
	it("a board in two folders with different bytes, beside a note split the same way: the note is listed, the board is not, and the scanned count is notes only", async () => {
		const files = {
			[`.handwriting/${NOTE_ID}.json`]: noteInk(10),
			[`handwriting/${NOTE_ID}.json`]: noteInk(20),
			[`.handwriting/${BOARD_ID}.json`]: boardInk(40),
			[`handwriting/${BOARD_ID}.json`]: boardInk(50),
		};
		const { map, adapter } = disk(files);
		const report = await findSplitInk(adapter, ".handwriting");
		expect(report.enumerable).toBe(true);
		expect(report.split.map((p) => p.pageId)).toEqual([NOTE_ID]);
		expect(report.scanned).toBe(2);
		const text = splitInkReportText(report, new Map());
		expect(text.includes(".board")).toBe(false);
		for (const [p, t] of Object.entries(files)) expect(map.get(p), p).toBe(t);
	});
});
