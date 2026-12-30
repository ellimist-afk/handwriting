import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyPage, serializePage, type PageData } from "../model/PageData";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { FakeAdapter } from "./FakeAdapter";
import { deviceNamePart, saveTmpFileName } from "./InkFolder";
import { contentStamp, PageStore } from "./PageStore";
import { resetForks, scanForForks, type ForkHost } from "./ForkResolution";

const DIR = ".handwriting";
const OTHER = "handwriting";
const ID = "11111111-2222-3333-4444-555555555555";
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
const page = (...marks: number[]): PageData => ({ ...emptyPage(ID), surface: "inline", strokes: marks.map(mark) });
const text = (...marks: number[]) => serializePage(page(...marks));
const ids = (p: PageData) => p.strokes.map((s) => s.id);
const scratchOf = (install: string) => `${DIR}/${saveTmpFileName({ pageId: ID, device: deviceNamePart(install) })}`;

const NAMES = [
	["another install's scratch name", scratchOf("install-B")],
	["this install's own scratch name", scratchOf("install-A")],
	["the 1.5.4 scratch name", `${LIVE}.tmp`],
] as const;

class Disk extends FakeAdapter {
	local = new Map<string, unknown>();
	failList = new Map<string, number>();
	ahead: (op: "rename" | "remove", from: string, to?: string) => void = () => {};
	constructor() {
		super();
		this.refuseRenameOntoFile = true;
		this.dirs.add(DIR);
	}
	async list(dir: string) {
		const left = this.failList.get(dir) ?? 0;
		if (left > 0) {
			this.failList.set(dir, left - 1);
			throw Object.assign(new Error(`EBUSY ${dir}`), { code: "EBUSY" });
		}
		const direct = (x: string) => x.slice(0, x.lastIndexOf("/")) === dir;
		const files = [...this.files.keys()].filter(direct);
		const folders = [...this.dirs].filter(direct);
		if (!this.dirs.has(dir) && files.length === 0) throw Object.assign(new Error(`ENOENT ${dir}`), { code: "ENOENT" });
		return { files, folders };
	}
	override async rename(from: string, to: string): Promise<void> {
		this.ahead("rename", from, to);
		await super.rename(from, to);
	}
	override async remove(path: string): Promise<void> {
		this.ahead("remove", path);
		await super.remove(path);
	}
	store(install: string): PageStore {
		const local = this.local;
		const app = {
			vault: { adapter: this },
			loadLocalStorage: (key: string) => local.get(key) ?? null,
			saveLocalStorage: (key: string, value: unknown) => { if (value === null || value === undefined) local.delete(key); else local.set(key, value); },
		};
		const s = new PageStore(app as never, DIR);
		s.useDeviceId(install);
		return s;
	}
	copy(): Disk {
		const d = new Disk();
		for (const dir of this.dirs) d.dirs.add(dir);
		for (const [p, t] of this.files) d.externalWrite(p, t);
		return d;
	}
	holders(strokeId: string): string[] {
		return [...this.files.entries()].filter(([, t]) => {
			try { return (JSON.parse(t).strokes ?? []).some((s: InkStroke) => s.id === strokeId); } catch { return false; }
		}).map(([p]) => p);
	}
	holding(bytes: string): string[] {
		return [...this.files.entries()].filter(([, t]) => t === bytes).map(([p]) => p);
	}
	beside(): string[] {
		return [...this.files.keys()].filter((p) => p.startsWith(`${DIR}/${ID}`) || p.startsWith(`${OTHER}/${ID}`)).sort();
	}
	scratch(): string[] {
		return this.beside().filter((p) => p.endsWith(".tmp"));
	}
}

async function listed(disk: Disk): Promise<string[]> {
	const host = {
		list: async (folder: string) => (await disk.list(folder)).files,
		read: (p: string) => disk.read(p),
		stat: (p: string) => disk.stat(p),
	} as unknown as ForkHost;
	return (await scanForForks(host, DIR)).filter((r) => r.pageId === ID).map((r) => r.incomingPath).sort();
}

function landAhead(disk: Disk, at: string, bytes: string): () => boolean {
	let landed = false;
	disk.ahead = (_op, from) => {
		if (from !== at || landed) return;
		landed = true;
		disk.externalWrite(at, bytes);
	};
	return () => landed;
}

async function coldReads(disk: Disk): Promise<Array<{ install: string; disk: Disk; opened: Awaited<ReturnType<PageStore["load"]>> }>> {
	const reads = [];
	for (const install of ["install-A", "install-B"]) {
		resetForks();
		const copy = disk.copy();
		reads.push({ install, disk: copy, opened: await copy.store(install).load(ID) });
	}
	resetForks();
	return reads;
}

async function replaceLook(store: PageStore): Promise<{ empty: unknown } | Error> {
	return store.load(ID, { restore: false, inspectReplace: () => {} }).then((r) => ({ empty: r }), (e: Error) => e);
}

describe("cleanup: a copy of the live page is judged on the bytes that were moved, under every scratch name", () => {
	for (const [name, at] of NAMES) {
		it(`cleanup 4: a newer save lands on ${name} just ahead of the cleanup: its stroke is kept, listed, and there after a cold read`, async () => {
			const disk = new Disk();
			disk.externalWrite(LIVE, text(1));
			disk.externalWrite(at, text(1));
			const landed = landAhead(disk, at, text(1, 2));
			const a = await disk.store("install-A").load(ID);
			expect(landed(), "precondition: the save landed ahead of the cleanup").toBe(true);
			expect(ids(a!.data), "A opens its live page").toEqual(["s-1"]);
			expect(disk.files.get(LIVE)).toBe(text(1));
			expect(disk.holders("s-2"), "the new stroke has one copy").toHaveLength(1);
			expect(await listed(disk), "and the fork screen lists it").toEqual(disk.holders("s-2"));
			expect(disk.scratch(), "no scratch file left").toEqual([]);
			for (const cold of await coldReads(disk)) {
				expect(ids(cold.opened!.data), `${cold.install} opens the live page cold`).toEqual(["s-1"]);
				expect(cold.disk.files.get(LIVE)).toBe(text(1));
				expect(cold.disk.holders("s-2"), `${cold.install}: the new stroke is still in one file`).toHaveLength(1);
				expect(await listed(cold.disk), `${cold.install}: and still listed`).toEqual(cold.disk.holders("s-2"));
			}
		});

		it(`cleanup 6: with nothing landing on the way, a copy of the live page under ${name} is dropped and one file is left`, async () => {
			const disk = new Disk();
			disk.externalWrite(LIVE, text(1));
			disk.externalWrite(at, text(1));
			const a = await disk.store("install-A").load(ID);
			expect(ids(a!.data)).toEqual(["s-1"]);
			expect(disk.beside(), "only the live file").toEqual([LIVE]);
			expect(disk.files.get(LIVE)).toBe(text(1));
		});
	}

	it("cleanup 5: after this install's own scratch file is put in, a newer save that lands on device B's name ahead of its cleanup is kept and listed", async () => {
		const disk = new Disk();
		disk.externalWrite(scratchOf("install-A"), text(1));
		disk.externalWrite(scratchOf("install-B"), text(1));
		const landed = landAhead(disk, scratchOf("install-B"), text(1, 2));
		const a = await disk.store("install-A").load(ID);
		expect(landed(), "precondition: the save landed ahead of the cleanup").toBe(true);
		expect(ids(a!.data), "A opens the page its own save held").toEqual(["s-1"]);
		expect(disk.files.get(LIVE)).toBe(text(1));
		expect(disk.holders("s-2"), "B's new stroke has one copy").toHaveLength(1);
		expect(await listed(disk), "and the fork screen lists it").toEqual(disk.holders("s-2"));
		expect(disk.scratch(), "no scratch file left").toEqual([]);
		for (const cold of await coldReads(disk)) {
			expect(ids(cold.opened!.data), `${cold.install} opens the live page cold`).toEqual(["s-1"]);
			expect(await listed(cold.disk), `${cold.install}: B's stroke is still listed`).toEqual(cold.disk.holders("s-2"));
			expect(cold.disk.holders("s-2")).toHaveLength(1);
		}
	});
});

describe("listing: one failed listing of a folder that holds another device's scratch file, then the same store again", () => {
	it("listing 8: the load opens device B's ink, and so does a second load in the same store", async () => {
		const disk = new Disk();
		disk.externalWrite(scratchOf("install-B"), text(1, 2));
		disk.failList.set(DIR, 1);
		const store = disk.store("install-A");
		const first = await store.load(ID);
		expect(first !== null && !first.damaged, "the first load opens a page").toBe(true);
		expect(ids(first!.data)).toEqual(["s-1", "s-2"]);
		const second = await store.load(ID);
		expect(second !== null && !second.damaged, "the second load opens a page").toBe(true);
		expect(ids(second!.data)).toEqual(["s-1", "s-2"]);
		expect(disk.files.get(LIVE)).toBe(text(1, 2));
		expect(disk.scratch(), "no scratch file left").toEqual([]);
	});

	it("listing 9: Replace's look is told the page is not empty, the first time and again in the same store", async () => {
		const disk = new Disk();
		disk.externalWrite(scratchOf("install-B"), text(1, 2));
		disk.failList.set(DIR, 1);
		const store = disk.store("install-A");
		const first = await replaceLook(store);
		expect(first instanceof Error && first.message === "occupied", "the first look: not empty").toBe(true);
		expect(disk.files.get(LIVE), "B's page is the live file").toBe(text(1, 2));
		const second = await replaceLook(store);
		expect(second instanceof Error && second.message === "occupied", "the second look: not empty").toBe(true);
		expect(disk.files.get(LIVE)).toBe(text(1, 2));
	});

	it("listing 10: a delete takes device B's scratch file to the trash before it answers gone, and asked again it is still gone", async () => {
		const disk = new Disk();
		disk.externalWrite(LIVE, text(1));
		disk.externalWrite(scratchOf("install-B"), text(1, 2));
		disk.ahead = (op, from) => { if (op === "rename" && from === LIVE) disk.failList.set(DIR, 1); };
		const store = disk.store("install-A");
		expect(await store.remove(ID), "every file of the page is out of the way").toBe(true);
		expect(disk.beside(), "nothing of the page left beside it").toEqual([]);
		expect(disk.holders("s-2").filter((p) => p.startsWith(`${DIR}/trash/${ID}-`) && p.endsWith("-tmp.json")), "B's page is in the ink trash, as an interrupted save").toHaveLength(1);
		expect(await store.remove(ID), "asked again").toBe(true);
		expect(disk.beside()).toEqual([]);
		const back = await disk.store("install-A").load(ID);
		expect(ids(back!.data), "the note brought back opens the live page it had").toEqual(["s-1"]);
	});
});

const CUT_SHORT = text(1, 2, 3).slice(0, 60);
const ANOTHER_PAGE = serializePage({ ...emptyPage("aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"), surface: "inline", strokes: [mark(9)] });
const NOT_THIS_PAGE = [
	["a save cut short", CUT_SHORT],
	["another page's whole save", ANOTHER_PAGE],
] as const;
const DAMAGED = text(1).slice(0, 40);

describe("promotion: a load and the repair put a scratch file in only as the page that was checked, under every scratch name", () => {
	for (const [name, at] of NAMES) {
		for (const [what, bad] of NOT_THIS_PAGE) {
			it(`promotion 5: no live file, ${what} lands on ${name} ahead of the move: it is not put in as the page; it is kept, and the note opens the page that was checked`, async () => {
				const disk = new Disk();
				disk.externalWrite(at, text(1, 2));
				const landed = landAhead(disk, at, bad);
				const store = disk.store("install-A");
				const a = await store.load(ID);
				expect(landed(), "precondition: the bytes landed ahead of the move").toBe(true);
				expect(disk.files.has(LIVE), "nothing unchecked was put in as the live file").toBe(false);
				expect(a !== null && !a.damaged && ids(a.data), "the page that was checked, on no file once the bytes landed on its name").toEqual(["s-1", "s-2"]);
				expect(disk.holding(bad), "the bytes that were moved are kept, once").toHaveLength(1);
				expect(await listed(disk), "under a name the fork screen lists").toEqual(disk.holding(bad));
				expect(disk.scratch(), "no scratch file left").toEqual([]);
				for (const cold of await coldReads(disk)) {
					expect(cold.opened, `${cold.install} opens no page cold`).toBeNull();
					expect(cold.disk.files.has(LIVE)).toBe(false);
				}
				expect(await store.flushPage(ID), "the close writes the save owed").toBe(true);
				for (const cold of await coldReads(disk)) {
					expect(ids(cold.opened!.data), `${cold.install} opens the page that was checked, after the close`).toEqual(["s-1", "s-2"]);
					expect(cold.disk.holding(bad), "the bytes that were moved are still kept").toHaveLength(1);
				}
			});

			it(`promotion 6: the repair of a damaged live file does not put in ${what} that lands on ${name} ahead of the move; the note opens the page that was checked`, async () => {
				const disk = new Disk();
				disk.externalWrite(LIVE, DAMAGED);
				disk.externalWrite(at, text(1, 2));
				const landed = landAhead(disk, at, bad);
				const store = disk.store("install-A");
				const a = await store.load(ID);
				expect(landed(), "precondition: the bytes landed ahead of the move").toBe(true);
				expect(a !== null && !a.damaged && ids(a.data), "the page that was checked, on no file once the bytes landed on its name").toEqual(["s-1", "s-2"]);
				expect(disk.files.get(LIVE), "the damaged file is where it was").toBe(DAMAGED);
				expect(disk.holding(bad), "the bytes that were moved are kept, once").toHaveLength(1);
				expect(await listed(disk), "under a name the fork screen lists").toEqual(disk.holding(bad));
				for (const cold of await coldReads(disk)) {
					expect(cold.opened !== null && cold.opened.damaged === true, `${cold.install}: still read-only cold`).toBe(true);
					expect(cold.disk.files.get(LIVE)).toBe(DAMAGED);
				}
				expect(await store.flushPage(ID), "the close writes the save owed").toBe(true);
				for (const cold of await coldReads(disk)) {
					expect(ids(cold.opened!.data), `${cold.install} opens the page that was checked, after the close`).toEqual(["s-1", "s-2"]);
					expect(cold.disk.holding(bad), "the bytes that were moved are still kept").toHaveLength(1);
				}
			});
		}

		it(`promotion 8: a newer whole save that lands on ${name} ahead of the move stays the live file; the note opens the page that was checked, and the next save keeps the newer one as a listed copy`, async () => {
			const disk = new Disk();
			disk.externalWrite(at, text(1, 2));
			const landed = landAhead(disk, at, text(1, 2, 3));
			const store = disk.store("install-A");
			const a = await store.load(ID);
			expect(landed(), "precondition: the newer save landed ahead of the move").toBe(true);
			expect(ids(a!.data), "the page answered is the page that was checked").toEqual(["s-1", "s-2"]);
			expect(disk.files.get(LIVE), "the newer save is not moved off the live name").toBe(text(1, 2, 3));
			expect(disk.beside(), "one file").toEqual([LIVE]);
			expect(store.pendingConflict.has(ID), "nothing told at the open").toBe(false);
			await store.saveNow(ID, page(1, 2, 4));
			expect(disk.files.get(LIVE)).toBe(text(1, 2, 4));
			expect((await listed(disk)).map((p) => disk.files.get(p)), "the newer save is kept by the save").toEqual([text(1, 2, 3)]);
			for (const cold of await coldReads(disk)) {
				expect(ids(cold.opened!.data), `${cold.install} opens the live page cold`).toEqual(["s-1", "s-2", "s-4"]);
				expect(await listed(cold.disk), `${cold.install}: the newer save is still listed`).toEqual(cold.disk.holding(text(1, 2, 3)));
			}
		});

		it(`promotion 9: the repair answers the page it checked when a newer whole save lands on ${name} ahead of the move; the newer one stays live, then a listed copy`, async () => {
			const disk = new Disk();
			disk.externalWrite(LIVE, DAMAGED);
			disk.externalWrite(at, text(1, 2));
			const landed = landAhead(disk, at, text(1, 2, 3));
			const store = disk.store("install-A");
			const a = await store.load(ID);
			expect(landed(), "precondition: the newer save landed ahead of the move").toBe(true);
			expect(a !== null && !a.damaged, "repaired").toBe(true);
			expect(ids(a!.data), "the page answered is the page that was checked").toEqual(["s-1", "s-2"]);
			expect(disk.files.get(LIVE), "the newer save is not moved off the live name").toBe(text(1, 2, 3));
			expect(disk.holding(DAMAGED), "the damaged bytes are kept").toHaveLength(1);
			await store.saveNow(ID, page(1, 2, 4));
			expect(disk.files.get(LIVE)).toBe(text(1, 2, 4));
			expect((await listed(disk)).map((p) => disk.files.get(p)), "the newer save is kept by the save").toEqual([text(1, 2, 3)]);
		});

		it(`promotion 10: with nothing landing on the way, the page under ${name} goes in: by a load, by the repair, and by Replace's look`, async () => {
			const plain = new Disk();
			plain.externalWrite(at, text(1, 2));
			const a = await plain.store("install-A").load(ID);
			expect(ids(a!.data)).toEqual(["s-1", "s-2"]);
			expect(plain.files.get(LIVE)).toBe(text(1, 2));
			expect(plain.beside(), "one file").toEqual([LIVE]);

			const repaired = new Disk();
			repaired.externalWrite(LIVE, DAMAGED);
			repaired.externalWrite(at, text(1, 2));
			const r = await repaired.store("install-A").load(ID);
			expect(r !== null && !r.damaged, "repaired").toBe(true);
			expect(ids(r!.data)).toEqual(["s-1", "s-2"]);
			expect(repaired.files.get(LIVE)).toBe(text(1, 2));
			expect(repaired.holding(DAMAGED), "the damaged bytes are kept").toHaveLength(1);
			expect(repaired.scratch(), "no scratch file left").toEqual([]);

			const looked = new Disk();
			looked.externalWrite(at, text(1, 2));
			const answer = await replaceLook(looked.store("install-A"));
			expect(answer instanceof Error && answer.message === "occupied", "Replace is told the page is not empty").toBe(true);
			expect(looked.files.get(LIVE)).toBe(text(1, 2));
			expect(looked.beside(), "one file").toEqual([LIVE]);
		});

		const ours = at !== scratchOf("install-B");

		it(`promotion 13: a put-in from ${name} that is refused once loses nothing, and ${ours ? "the next open puts the save in" : "the save is kept where it can be found"}`, async () => {
			const disk = new Disk();
			disk.externalWrite(at, text(1, 2));
			disk.failRenameTimes = 1;
			disk.failRenameWhen = (_from, to) => to === LIVE;
			const a = await disk.store("install-A").load(ID);
			expect(ids(a!.data), "the page is answered from the bytes in hand").toEqual(["s-1", "s-2"]);
			expect(disk.files.has(LIVE), "the put-in was refused").toBe(false);
			expect(disk.holding(text(1, 2)), "the save is on disk once").toHaveLength(1);
			const kept = await listed(disk);
			expect(disk.holding(text(1, 2)).every((p) => p === at || kept.includes(p)), "under the name a load reads, or a name the fork screen lists").toBe(true);
			if (!ours) return;
			expect(disk.holding(text(1, 2)), "back under the name a load reads").toEqual([at]);
			for (const cold of await coldReads(disk)) {
				expect(ids(cold.opened!.data), `${cold.install} opens the save cold`).toEqual(["s-1", "s-2"]);
				expect(cold.disk.files.get(LIVE)).toBe(text(1, 2));
			}
		});

		it(`promotion 14: the repair's put-in from ${name} refused once loses nothing, and ${ours ? "the next open puts the save in" : "the save is kept where it can be found"}`, async () => {
			const disk = new Disk();
			disk.externalWrite(LIVE, DAMAGED);
			disk.externalWrite(at, text(1, 2));
			disk.failRenameTimes = 1;
			disk.failRenameWhen = (_from, to) => to === LIVE;
			const a = await disk.store("install-A").load(ID);
			expect(a !== null && a.damaged === true, "this open stays read-only").toBe(true);
			expect(disk.holding(DAMAGED), "the damaged bytes are kept").toHaveLength(1);
			expect(disk.holding(text(1, 2)), "the save is on disk once").toHaveLength(1);
			const kept = await listed(disk);
			expect(disk.holding(text(1, 2)).every((p) => p === at || kept.includes(p)), "under the name a load reads, or a name the fork screen lists").toBe(true);
			if (!ours) return;
			expect(disk.holding(text(1, 2)), "back under the name a load reads").toEqual([at]);
			for (const cold of await coldReads(disk)) {
				expect(cold.opened !== null && !cold.opened.damaged, `${cold.install} opens a page cold`).toBe(true);
				expect(ids(cold.opened!.data)).toEqual(["s-1", "s-2"]);
				expect(cold.disk.files.get(LIVE)).toBe(text(1, 2));
			}
		});
	}
});

describe("promotion: Replace's look puts a scratch file in only as the page that was checked, under every scratch name", () => {
	for (const [name, at] of NAMES) {
		for (const [what, bad] of NOT_THIS_PAGE) {
			it(`promotion 7: Replace's look does not put in ${what} that lands on ${name} after its last check`, async () => {
				const disk = new Disk();
				disk.externalWrite(at, text(1, 2));
				const landed = landAhead(disk, at, bad);
				const answer = await replaceLook(disk.store("install-A"));
				expect(landed(), "precondition: the bytes landed ahead of the move").toBe(true);
				expect(answer instanceof Error, "Replace is not told the page is empty").toBe(true);
				expect(disk.files.has(LIVE), "nothing unchecked was put in as the live file").toBe(false);
				expect(disk.holding(bad), "the bytes that were moved are kept, once").toHaveLength(1);
				expect(await listed(disk), "under a name the fork screen lists").toEqual(disk.holding(bad));
				expect(disk.scratch(), "no scratch file left").toEqual([]);
			});
		}
	}
});

describe("promotion: this install's own save, on record as built on the live page, is put in only as the bytes that were checked", () => {
	function ownSaveOverLive(): { disk: Disk; store: PageStore; own: string } {
		const disk = new Disk();
		const own = scratchOf("install-A");
		disk.externalWrite(LIVE, text(1));
		disk.externalWrite(own, text(1, 2));
		const store = disk.store("install-A");
		store.writeSaveRecord(ID, { tmp: own, base: contentStamp(text(1)), self: contentStamp(text(1, 2)) });
		return { disk, store, own };
	}

	for (const [what, bad] of NOT_THIS_PAGE) {
		it(`promotion 11: ${what} lands on the name ahead of the move: the live page stands, the bytes are kept, and the note opens the save on record`, async () => {
			const { disk, store, own } = ownSaveOverLive();
			const landed = landAhead(disk, own, bad);
			const a = await store.load(ID);
			expect(landed(), "precondition: the bytes landed ahead of the move").toBe(true);
			expect(a !== null && !a.damaged, "the note opens").toBe(true);
			expect(ids(a!.data), "the save on record, on no file once the bytes landed on its name").toEqual(["s-1", "s-2"]);
			expect(disk.files.get(LIVE), "the live file is as it was").toBe(text(1));
			expect(disk.holding(bad), "the bytes that were moved are kept, once").toHaveLength(1);
			expect(await listed(disk), "under a name the fork screen lists").toEqual(disk.holding(bad));
			expect(disk.scratch(), "no scratch file left").toEqual([]);
			for (const cold of await coldReads(disk)) {
				expect(ids(cold.opened!.data), `${cold.install} opens the live page cold`).toEqual(["s-1"]);
				expect(cold.disk.files.get(LIVE)).toBe(text(1));
			}
			expect(await store.flushPage(ID), "the close writes the save owed").toBe(true);
			for (const cold of await coldReads(disk)) {
				expect(ids(cold.opened!.data), `${cold.install} opens the page that was checked, after the close`).toEqual(["s-1", "s-2"]);
				expect(cold.disk.holding(bad), "the bytes that were moved are still kept").toHaveLength(1);
			}
		});
	}

	it("promotion 12: with nothing landing on the way, it is put in over the live page it was built on, and one file is left", async () => {
		const { disk, store } = ownSaveOverLive();
		const a = await store.load(ID);
		expect(ids(a!.data)).toEqual(["s-1", "s-2"]);
		expect(disk.files.get(LIVE)).toBe(text(1, 2));
		expect(disk.beside(), "one file").toEqual([LIVE]);
	});
});

describe("promotion: a put-in refused after the scratch file was moved loses nothing", () => {
	for (const [name, at] of NAMES) {
		const ours = at !== scratchOf("install-B");

		it(`promotion 15: Replace's look's put-in from ${name} refused once: ${ours ? "the save is back under its name, and the next open puts it in" : "the save is kept where it can be found"}`, async () => {
			const disk = new Disk();
			disk.externalWrite(at, text(1, 2));
			disk.failRenameTimes = 1;
			disk.failRenameWhen = (_from, to) => to === LIVE;
			const answer = await replaceLook(disk.store("install-A"));
			expect(answer instanceof Error, "Replace is not told the page is empty").toBe(true);
			expect(disk.files.has(LIVE), "the put-in was refused").toBe(false);
			expect(disk.holding(text(1, 2)), "the save is on disk once").toHaveLength(1);
			const kept = await listed(disk);
			expect(disk.holding(text(1, 2)).every((p) => p === at || kept.includes(p)), "under the name a load reads, or a name the fork screen lists").toBe(true);
			if (!ours) return;
			expect(disk.holding(text(1, 2)), "back under the name a load reads").toEqual([at]);
			for (const cold of await coldReads(disk)) {
				expect(ids(cold.opened!.data), `${cold.install} opens the save cold`).toEqual(["s-1", "s-2"]);
				expect(cold.disk.files.get(LIVE)).toBe(text(1, 2));
			}
		});
	}

	it("promotion 16: this install's own save on record, its put-in over the live page refused once: both pages are on disk and the next open puts the save in", async () => {
		const disk = new Disk();
		const own = scratchOf("install-A");
		disk.externalWrite(LIVE, text(1));
		disk.externalWrite(own, text(1, 2));
		const store = disk.store("install-A");
		store.writeSaveRecord(ID, { tmp: own, base: contentStamp(text(1)), self: contentStamp(text(1, 2)) });
		disk.failRenameTimes = 1;
		disk.failRenameWhen = (_from, to) => to === LIVE;
		const a = await store.load(ID);
		expect(ids(a!.data), "this open answers the page it read").toEqual(["s-1"]);
		expect(disk.holding(text(1, 2)), "the save is back under the name a load reads").toEqual([own]);
		expect(disk.holding(text(1)), "the page that was live is on disk once").toHaveLength(1);
		for (const cold of await coldReads(disk)) {
			expect(ids(cold.opened!.data), `${cold.install} opens the save cold`).toEqual(["s-1", "s-2"]);
			expect(cold.disk.files.get(LIVE)).toBe(text(1, 2));
			expect(cold.disk.holding(text(1)), `${cold.install}: the page that was live is still on disk`).toHaveLength(1);
		}
	});
});
