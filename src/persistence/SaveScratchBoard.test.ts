import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyPage, serializePage, type PageData } from "../model/PageData";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { FakeAdapter } from "./FakeAdapter";
import { deviceNamePart, saveTmpFileName } from "./InkFolder";
import { contentStamp, PageStore } from "./PageStore";
import { resetForks } from "./ForkResolution";

const DIR = ".handwriting";
const ID = "11111111-2222-3333-4444-555555555555.board";
const LIVE = `${DIR}/${ID}.json`;

beforeEach(() => {
	vi.stubGlobal("window", globalThis);
	vi.spyOn(console, "error").mockImplementation(() => {});
	vi.spyOn(console, "warn").mockImplementation(() => {});
	resetForks();
});
afterEach(() => { resetForks(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

function mark(i: number): InkStroke {
	const points = [
		{ x: i + 0.17, y: 123.01, pressure: 0.412, t: 0 },
		{ x: i + 4.92, y: 104.25 + i, pressure: 0.893, t: 21 },
	];
	return { id: "s-" + i, createdAt: 900 + i, tool: "pen", color: "#235aa1", width: 1.219, points, bbox: computeBBox(points, 2.438) };
}
const page = (...marks: number[]): PageData => ({ ...emptyPage(ID), surface: "canvas-board", strokes: marks.map(mark) });
const text = (...marks: number[]) => serializePage(page(...marks));
const ids = (p: PageData | undefined) => (p?.strokes ?? []).map((s) => s.id);
const scratchOf = (install: string) => `${DIR}/${saveTmpFileName({ pageId: ID, device: deviceNamePart(install) })}`;

class Disk extends FakeAdapter {
	private locals = new Map<string, Map<string, unknown>>();
	constructor() {
		super();
		this.refuseRenameOntoFile = true;
		this.dirs.add(DIR);
	}
	async list(dir: string) {
		const direct = (x: string) => x.slice(0, x.lastIndexOf("/")) === dir;
		const files = [...this.files.keys()].filter(direct);
		const folders = [...this.dirs].filter(direct);
		if (!this.dirs.has(dir) && files.length === 0) throw Object.assign(new Error(`ENOENT ${dir}`), { code: "ENOENT" });
		return { files, folders };
	}
	store(install: string): PageStore {
		let local = this.locals.get(install);
		if (local === undefined) {
			local = new Map();
			this.locals.set(install, local);
		}
		const kept = local;
		const app = {
			vault: { adapter: this },
			loadLocalStorage: (key: string) => kept.get(key) ?? null,
			saveLocalStorage: (key: string, value: unknown) => { if (value === null || value === undefined) kept.delete(key); else kept.set(key, value); },
		};
		const s = new PageStore(app as never, DIR);
		s.useDeviceId(install);
		return s;
	}
	beside(): string[] {
		return [...this.files.keys()].filter((p) => p.startsWith(`${DIR}/${ID}`)).sort();
	}
	holders(strokeId: string): string[] {
		return [...this.files.entries()].filter(([, t]) => {
			try { return (JSON.parse(t).strokes ?? []).some((s: InkStroke) => s.id === strokeId); } catch { return false; }
		}).map(([p]) => p);
	}
}

function cutSave(disk: Disk, install: string, p: PageData, base: string | null): void {
	const bytes = serializePage(p);
	disk.externalWrite(scratchOf(install), bytes);
	disk.store(install).writeSaveRecord(ID, { tmp: scratchOf(install), base: base === null ? null : contentStamp(base), self: contentStamp(bytes) });
}

const DAMAGED = "{\"schemaVersion\":1,\"pageId\":\"" + ID + "\",\"strokes\":[{\"id\":";

describe("board 1: device A never takes, settles or parks device B's scratch file of a board", () => {
	it("board 1a (the review's case): beside a valid live file, A leaves B's file untouched, and B then opens with its stroke", async () => {
		const disk = new Disk();
		disk.externalWrite(LIVE, text(1));
		cutSave(disk, "install-B", page(1, 2), text(1));
		const a = await disk.store("install-A").load(ID);
		expect(ids(a?.data), "A opens the live board").toEqual(["s-1"]);
		expect(disk.files.get(scratchOf("install-B")), "B's scratch file is where it was, with the same bytes").toBe(text(1, 2));
		expect(disk.beside(), "nothing moved, nothing kept").toEqual([LIVE, scratchOf("install-B")].sort());
		const b = await disk.store("install-B").load(ID);
		expect(ids(b?.data), "B's next open shows its stroke").toEqual(["s-1", "s-2"]);
		expect(disk.files.get(LIVE), "and it is the live board").toBe(text(1, 2));
		expect(disk.beside(), "one file left").toEqual([LIVE]);
	});

	it("board 1b: with no live file, A takes nothing of B's, and B then opens with its strokes", async () => {
		const disk = new Disk();
		cutSave(disk, "install-B", page(1, 2), null);
		await disk.store("install-A").load(ID);
		expect(disk.files.get(scratchOf("install-B")), "B's scratch file is where it was, with the same bytes").toBe(text(1, 2));
		expect(disk.beside(), "nothing put in, nothing kept").toEqual([scratchOf("install-B")]);
		const b = await disk.store("install-B").load(ID);
		expect(ids(b?.data), "B's next open shows its strokes").toEqual(["s-1", "s-2"]);
		expect(disk.files.get(LIVE)).toBe(text(1, 2));
	});

	it("board 1c: beside a damaged live file, A's repair takes nothing of B's, and B's own open repairs it", async () => {
		const disk = new Disk();
		disk.externalWrite(LIVE, DAMAGED);
		cutSave(disk, "install-B", page(1, 2), DAMAGED);
		await disk.store("install-A").load(ID);
		expect(disk.files.get(scratchOf("install-B")), "B's scratch file is where it was, with the same bytes").toBe(text(1, 2));
		expect(disk.files.get(LIVE), "the damaged file stays").toBe(DAMAGED);
		const b = await disk.store("install-B").load(ID);
		expect(ids(b?.data), "B's next open repairs from its own save").toEqual(["s-1", "s-2"]);
		expect(disk.files.get(LIVE)).toBe(text(1, 2));
	});

	it("board 1d: A puts its own cut save in, and leaves B's beside it untouched", async () => {
		const disk = new Disk();
		cutSave(disk, "install-B", page(1, 2), null);
		cutSave(disk, "install-A", page(3), null);
		const a = await disk.store("install-A").load(ID);
		expect(ids(a?.data), "A opens its own save").toEqual(["s-3"]);
		expect(disk.files.get(LIVE)).toBe(text(3));
		expect(disk.files.get(scratchOf("install-B")), "B's scratch file is where it was, with the same bytes").toBe(text(1, 2));
		expect(disk.holders("s-2"), "B's stroke is in B's file only").toEqual([scratchOf("install-B")]);
	});
});

describe("board 2: a board with only its own device's scratch files settles as before", () => {
	it("board 2a: its own cut save, on record as built on the live board, is put in over it", async () => {
		const disk = new Disk();
		disk.externalWrite(LIVE, text(1));
		cutSave(disk, "install-A", page(1, 2), text(1));
		const a = await disk.store("install-A").load(ID);
		expect(ids(a?.data)).toEqual(["s-1", "s-2"]);
		expect(disk.files.get(LIVE)).toBe(text(1, 2));
		expect(disk.beside(), "one file").toEqual([LIVE]);
	});

	it("board 2b: its own cut save with no live file opens and becomes the live board", async () => {
		const disk = new Disk();
		cutSave(disk, "install-A", page(1, 2), null);
		const a = await disk.store("install-A").load(ID);
		expect(ids(a?.data)).toEqual(["s-1", "s-2"]);
		expect(disk.files.get(LIVE)).toBe(text(1, 2));
		expect(disk.beside(), "one file").toEqual([LIVE]);
	});

	it("board 2c: a copy of the live board under its own name and under the 1.5.4 name is dropped", async () => {
		const disk = new Disk();
		disk.externalWrite(LIVE, text(1));
		disk.externalWrite(scratchOf("install-A"), text(1));
		disk.externalWrite(`${LIVE}.tmp`, text(1));
		const a = await disk.store("install-A").load(ID);
		expect(ids(a?.data)).toEqual(["s-1"]);
		expect(disk.beside(), "one file").toEqual([LIVE]);
	});

	it("board 2d: a damaged live board is repaired from its own cut save", async () => {
		const disk = new Disk();
		disk.externalWrite(LIVE, DAMAGED);
		cutSave(disk, "install-A", page(1, 2), DAMAGED);
		const a = await disk.store("install-A").load(ID);
		expect(ids(a?.data)).toEqual(["s-1", "s-2"]);
		expect(disk.files.get(LIVE)).toBe(text(1, 2));
	});
});
