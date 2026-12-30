import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyPage, READ_SCHEMA_VERSION, serializePage, type PageData } from "../model/PageData";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { FakeAdapter } from "./FakeAdapter";
import { deviceNamePart, saveTmpFileName } from "./InkFolder";
import { PageStore } from "./PageStore";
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
const scratchOf = (install: string, dir = DIR) => `${dir}/${saveTmpFileName({ pageId: ID, device: deviceNamePart(install) })}`;

class Disk extends FakeAdapter {
	local = new Map<string, unknown>();
	listed: string[] = [];
	failList = new Map<string, number>();
	ahead: (op: "rename" | "remove", from: string, to?: string) => void = () => {};
	constructor() {
		super();
		this.refuseRenameOntoFile = true;
		this.dirs.add(DIR);
	}
	async list(dir: string) {
		this.listed.push(dir);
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
	failRead: (path: string) => boolean = () => false;
	override async read(path: string): Promise<string> {
		if (this.failRead(path)) throw Object.assign(new Error(`EBUSY ${path}`), { code: "EBUSY" });
		return super.read(path);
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
	holders(strokeId: string): string[] {
		return [...this.files.entries()].filter(([, t]) => {
			try { return (JSON.parse(t).strokes ?? []).some((s: InkStroke) => s.id === strokeId); } catch { return false; }
		}).map(([p]) => p);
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
	const found: string[] = [];
	for (const folder of [DIR, OTHER]) found.push(...(await scanForForks(host, folder)).filter((r) => r.pageId === ID).map((r) => r.incomingPath));
	return found.sort();
}

async function liveOrListed(disk: Disk, strokeId: string): Promise<boolean> {
	const kept = await listed(disk);
	return disk.holders(strokeId).some((p) => p === LIVE || kept.includes(p));
}

describe("listing: a folder that will not list is not a folder with no scratch file", () => {
	it("listing 1: one failed listing is asked again, and the note opens with device B's ink", async () => {
		const disk = new Disk();
		disk.externalWrite(scratchOf("install-B"), text(1, 2));
		disk.failList.set(DIR, 1);
		const a = await disk.store("install-A").load(ID);
		expect(a !== null && !a.damaged, "device A opens a page").toBe(true);
		expect(ids(a!.data)).toEqual(["s-1", "s-2"]);
		expect(disk.files.get(LIVE)).toBe(text(1, 2));
	});

	it("listing 2: a folder that fails twice ends the load as a read that threw, and the next load lists it again", async () => {
		const disk = new Disk();
		disk.externalWrite(scratchOf("install-B"), text(1, 2));
		disk.failList.set(DIR, 2);
		const store = disk.store("install-A");
		const first = await store.load(ID);
		expect(first, "not answered as a page with no ink file").not.toBeNull();
		expect(first!.damaged === true && first!.transient === true, "the load ends as a read that threw").toBe(true);
		expect(disk.files.has(scratchOf("install-B")), "B's scratch file is where it was").toBe(true);
		const asked = disk.listed.length;
		const second = await store.load(ID);
		expect(disk.listed.length, "the same session lists the folder again").toBeGreaterThan(asked);
		expect(second !== null && !second.damaged).toBe(true);
		expect(ids(second!.data)).toEqual(["s-1", "s-2"]);
		expect(disk.files.get(LIVE)).toBe(text(1, 2));
	});

	it("listing 3: Replace's look at a page whose folder will not list is not told the page is empty", async () => {
		const disk = new Disk();
		disk.externalWrite(scratchOf("install-B"), text(1, 2));
		disk.failList.set(DIR, 2);
		const store = disk.store("install-A");
		const said: Array<boolean | undefined> = [];
		const look = () => store.load(ID, { inspectReplace: (occupied) => said.push(occupied) }).then((r) => ({ page: r }), (e: Error) => e);
		const first = await look();
		expect(first instanceof Error, "the look ends without an answer of empty").toBe(true);
		expect(disk.files.has(scratchOf("install-B")), "B's scratch file is where it was").toBe(true);
		const second = await look();
		expect(second instanceof Error && second.message === "occupied", "asked again, Replace is told the page is not empty").toBe(true);
		expect(disk.files.get(LIVE), "B's page is the live file").toBe(text(1, 2));
	});

	it("listing 4: a delete beside a folder that will not list does not answer gone, and a delete asked again clears it", async () => {
		const disk = new Disk();
		disk.externalWrite(LIVE, text(1));
		disk.externalWrite(scratchOf("install-B"), text(1, 2));
		const store = disk.store("install-A");
		disk.ahead = (op, from) => { if (op === "rename" && from === LIVE) disk.failList.set(DIR, 2); };
		expect(await store.remove(ID), "B's scratch file may still be there: not gone").toBe(false);
		expect(disk.files.has(LIVE), "the live file went to the trash").toBe(false);
		expect(await store.remove(ID), "asked again, the folder lists").toBe(true);
		expect(disk.beside(), "nothing of the page left beside it").toEqual([]);
		expect(disk.holders("s-2").filter((p) => p.startsWith(`${DIR}/trash/${ID}-`)), "B's page is in the ink trash").toHaveLength(1);
		const back = await disk.store("install-A").load(ID);
		expect(ids(back!.data)).toEqual(["s-1"]);
	});

	it("listing 5: beside a live file that reads, a failed listing changes nothing, and the next load drops C's copy and leaves B's save for B", async () => {
		const disk = new Disk();
		disk.externalWrite(LIVE, text(1));
		disk.externalWrite(scratchOf("install-B"), text(1, 2));
		disk.externalWrite(scratchOf("install-C"), text(1));
		disk.failList.set(DIR, 2);
		const store = disk.store("install-A");
		const first = await store.load(ID);
		expect(first !== null && !first.damaged).toBe(true);
		expect(ids(first!.data)).toEqual(["s-1"]);
		expect(disk.files.get(LIVE)).toBe(text(1));
		expect(disk.files.get(scratchOf("install-B")), "B's scratch file waits, as it was").toBe(text(1, 2));
		expect(disk.files.has(scratchOf("install-C")), "C's scratch file waits").toBe(true);
		await store.load(ID);
		expect(disk.files.get(LIVE)).toBe(text(1));
		expect(disk.scratch(), "once the folder lists, C's copy of the live page is dropped").toEqual([scratchOf("install-B")]);
		expect(disk.files.get(scratchOf("install-B")), "B's save, with a stroke of its own, is left for B as it was").toBe(text(1, 2));
		expect(disk.holders("s-2"), "B's stroke is in B's scratch file only").toEqual([scratchOf("install-B")]);
		expect(await listed(disk), "nothing is listed on this device").toEqual([]);
		expect(store.pendingConflict.has(ID), "and nothing waits to be announced on this device").toBe(false);
	});

	it("listing 7: a PDF's page keeps its open's own rule (blank, able to take a stroke) and the next load lists again", async () => {
		const pdf = "pdf-0a1b2c3d";
		const scratch = `${DIR}/${saveTmpFileName({ pageId: pdf, device: deviceNamePart("install-B") })}`;
		const saved = serializePage({ ...emptyPage(pdf), surface: "pdf", strokes: [mark(1), mark(2)] });
		const disk = new Disk();
		disk.externalWrite(scratch, saved);
		disk.failList.set(DIR, 2);
		const store = disk.store("install-A");
		expect(await store.load(pdf, { restore: false }), "the PDF open's load is not ended as a read that threw").toBeNull();
		expect(disk.files.get(scratch), "B's scratch file is as it was").toBe(saved);
		disk.failList.set(DIR, 2);
		const strict = await store.load(pdf, { restore: false, everyScratch: true });
		expect(strict !== null && strict.transient === true, "Replace's load ends as a read that threw").toBe(true);
		const next = await store.load(pdf, { restore: false });
		expect(next !== null && !next.damaged, "once the folder lists, the page opens").toBe(true);
		expect(ids(next!.data)).toEqual(["s-1", "s-2"]);
	});
});

describe("recycle: a delete reaches every ink folder's scratch file and does not call a failed move gone", () => {
	it("recycle 1: device B's scratch file in the other ink folder goes to that folder's trash, and the note comes back with its live page", async () => {
		const disk = new Disk();
		disk.externalWrite(LIVE, text(1));
		disk.externalWrite(scratchOf("install-B", OTHER), text(1, 2));
		expect(await disk.store("install-A").remove(ID), "every file of the page is out of the way").toBe(true);
		expect(disk.beside(), "nothing of the page left in either ink folder").toEqual([]);
		expect(disk.holders("s-2").filter((p) => p.startsWith(`${OTHER}/trash/${ID}-`) && p.endsWith("-tmp.json")), "B's page is in its folder's trash, as an interrupted save").toHaveLength(1);
		const back = await disk.store("install-A").load(ID);
		expect(ids(back!.data), "the note brought back opens the live page it had").toEqual(["s-1"]);
		expect(disk.files.get(LIVE)).toBe(text(1));
	});

	it("recycle 2: with no live file, the other folder's whole scratch file is the page a restore opens, as opening the note would", async () => {
		const disk = new Disk();
		disk.externalWrite(scratchOf("install-B", OTHER), text(1, 2));
		expect(await disk.store("install-A").remove(ID)).toBe(true);
		expect(disk.beside(), "nothing of the page left in either ink folder").toEqual([]);
		const back = await disk.store("install-A").load(ID);
		expect(ids(back!.data), "the note brought back opens what opening it would have shown").toEqual(["s-1", "s-2"]);
	});

	it("recycle 3: a scratch file that could not be moved is not answered as gone, and a delete asked again clears it", async () => {
		const disk = new Disk();
		disk.externalWrite(LIVE, text(1));
		disk.externalWrite(scratchOf("install-B"), text(1, 2));
		let refused = 0;
		disk.ahead = (op, from) => {
			if (op === "rename" && from === scratchOf("install-B") && refused++ === 0) throw Object.assign(new Error("EBUSY"), { code: "EBUSY" });
		};
		const store = disk.store("install-A");
		expect(await store.remove(ID), "B's scratch file is still where a load opens it: not gone").toBe(false);
		expect(disk.files.has(LIVE), "the live file went to the trash").toBe(false);
		expect(disk.files.get(scratchOf("install-B")), "B's scratch file is as it was").toBe(text(1, 2));
		expect(await store.remove(ID), "asked again, the move lands").toBe(true);
		expect(disk.beside(), "nothing of the page left beside it").toEqual([]);
		expect(disk.holders("s-2").filter((p) => p.startsWith(`${DIR}/trash/${ID}-`) && p.endsWith("-tmp.json")), "B's page is in the ink trash, as an interrupted save").toHaveLength(1);
		const back = await disk.store("install-A").load(ID);
		expect(ids(back!.data), "the note brought back opens the live page it had").toEqual(["s-1"]);
	});
});


describe("cleanup: a scratch file read as a copy of the live page is judged on the bytes that were moved", () => {
	it("cleanup 1: device B's next save lands on its scratch name just ahead of the cleanup: its new stroke is kept and listed", async () => {
		const disk = new Disk();
		disk.externalWrite(LIVE, text(1));
		disk.externalWrite(scratchOf("install-B"), text(1));
		let landed = false;
		disk.ahead = (_op, from) => {
			if (from !== scratchOf("install-B") || landed) return;
			landed = true;
			disk.externalWrite(scratchOf("install-B"), text(1, 2));
		};
		const a = await disk.store("install-A").load(ID);
		expect(landed, "precondition: the save landed ahead of the cleanup").toBe(true);
		expect(ids(a!.data), "A opens its live page").toEqual(["s-1"]);
		expect(disk.files.get(LIVE)).toBe(text(1));
		expect(disk.holders("s-2"), "B's new stroke has a copy").toHaveLength(1);
		expect(await liveOrListed(disk, "s-2"), "and the fork screen lists it").toBe(true);
		expect(disk.scratch(), "no scratch file left").toEqual([]);
	});

	it("cleanup 2: moved bytes that cannot be read are kept under a listed name, not dropped", async () => {
		const disk = new Disk();
		disk.externalWrite(LIVE, text(1));
		disk.externalWrite(scratchOf("install-B"), text(1));
		disk.failRead = (path) => path.includes(".conflict-");
		const a = await disk.store("install-A").load(ID);
		expect(ids(a!.data)).toEqual(["s-1"]);
		expect(disk.files.get(LIVE)).toBe(text(1));
		disk.failRead = () => false;
		expect(disk.scratch(), "no scratch file left").toEqual([]);
		expect(await listed(disk), "the moved file is kept, and the fork screen lists it").toHaveLength(1);
	});

	it("cleanup 3: with nothing landing on the way, a copy of the live page is dropped and one file is left", async () => {
		const disk = new Disk();
		disk.externalWrite(LIVE, text(1));
		disk.externalWrite(scratchOf("install-B"), text(1));
		const a = await disk.store("install-A").load(ID);
		expect(ids(a!.data)).toEqual(["s-1"]);
		expect(disk.beside(), "only the live file").toEqual([LIVE]);
		expect(disk.files.get(LIVE)).toBe(text(1));
	});
});


describe("bad page: another device's scratch file is the page only when it names this page itself", () => {
	function badAheadOfWhole(bad: string, live?: string): Disk {
		const disk = new Disk();
		if (live !== undefined) disk.externalWrite(LIVE, live);
		disk.externalWrite(scratchOf("install-B"), text(1, 2));
		disk.externalWrite(scratchOf("install-C"), bad);
		return disk;
	}
	const noId = (): string => {
		const { pageId: _dropped, ...rest } = JSON.parse(text(3)) as Record<string, unknown>;
		return JSON.stringify(rest);
	};
	const newer = (): string => JSON.stringify({ ...(JSON.parse(text(3)) as Record<string, unknown>), schemaVersion: READ_SCHEMA_VERSION + 1 });

	for (const [name, bad] of [["JSON null", () => "null"], ["a page with no id of its own", noId], ["a page in a newer format", newer]] as const) {
		it(`bad page 1: ${name} in the newest scratch file does not win; the whole save next to it opens`, async () => {
			const held = bad();
			const disk = badAheadOfWhole(held);
			const a = await disk.store("install-A").load(ID);
			expect(a !== null && !a.damaged && a.futureVersion === undefined, "device A opens a page it can write").toBe(true);
			expect(ids(a!.data)).toEqual(["s-1", "s-2"]);
			expect(disk.files.get(LIVE), "B's page is the live file").toBe(text(1, 2));
			expect([...disk.files.values()].filter((t) => t === held), "the other file's bytes are still on disk").toHaveLength(1);
		});
	}

	it("bad page 2: JSON null alone is not put in as the page", async () => {
		const disk = new Disk();
		disk.externalWrite(scratchOf("install-C"), "null");
		const a = await disk.store("install-A").load(ID);
		expect(a, "no page to open").toBeNull();
		expect(disk.files.has(LIVE), "nothing was put in as the live file").toBe(false);
		expect(disk.files.get(scratchOf("install-C")), "the file is as it was").toBe("null");
	});

	it("bad page 3: the repair of a damaged live file passes over JSON null and puts the whole save in", async () => {
		const disk = badAheadOfWhole("null", text(1).slice(0, 40));
		const a = await disk.store("install-A").load(ID);
		expect(a !== null && !a.damaged, "repaired").toBe(true);
		expect(ids(a!.data)).toEqual(["s-1", "s-2"]);
		expect(disk.files.get(LIVE)).toBe(text(1, 2));
	});

	it("bad page 4: a delete with no live file files the whole save, not JSON null, as the page a restore opens", async () => {
		const disk = badAheadOfWhole("null");
		expect(await disk.store("install-A").remove(ID)).toBe(true);
		expect(disk.beside()).toEqual([]);
		const back = await disk.store("install-A").load(ID);
		expect(ids(back!.data), "the note brought back opens the whole save").toEqual(["s-1", "s-2"]);
	});

	for (const [name, at] of [["this install's own scratch file", scratchOf("install-A")], ["the 1.5.4 name", `${LIVE}.tmp`]] as const) {
		it(`bad page 5: ${name} keeps its rule: a page with no id of its own still opens`, async () => {
			const disk = new Disk();
			const held = noId();
			disk.externalWrite(at, held);
			const a = await disk.store("install-A").load(ID);
			expect(ids(a!.data)).toEqual(["s-3"]);
			expect(disk.files.get(LIVE)).toBe(held);
		});
	}
});


describe("promotion: another device's scratch file goes in by one rename, and only the page that was checked opens", () => {
	function landAhead(disk: Disk, bytes: string): () => boolean {
		let landed = false;
		disk.ahead = (op, from) => {
			if (op !== "rename" || from !== scratchOf("install-B") || landed) return;
			landed = true;
			disk.externalWrite(scratchOf("install-B"), bytes);
		};
		return () => landed;
	}
	const cutShort = text(1, 2, 3).slice(0, 60);

	it("promotion 1: a save cut short that lands ahead of the move is not put in as the page; it is kept and listed, and the note opens the page that was checked", async () => {
		const disk = new Disk();
		disk.externalWrite(scratchOf("install-B"), text(1, 2));
		const landed = landAhead(disk, cutShort);
		const a = await disk.store("install-A").load(ID);
		expect(landed(), "precondition: the cut save landed ahead of the move").toBe(true);
		expect(a !== null && !a.damaged && ids(a.data), "the page that was checked, on no file once the cut save landed on its name").toEqual(["s-1", "s-2"]);
		expect(disk.files.has(LIVE), "nothing unchecked was put in as the live file").toBe(false);
		const kept = await listed(disk);
		expect(kept.map((p) => disk.files.get(p)), "the bytes that were moved are kept under a listed name").toEqual([cutShort]);
		expect(disk.scratch()).toEqual([]);
	});

	it("promotion 2: a newer whole save that lands ahead of the move stays the live file; the note opens the page that was checked, and the next save keeps the newer one as a listed copy", async () => {
		const disk = new Disk();
		disk.externalWrite(scratchOf("install-B"), text(1, 2));
		const landed = landAhead(disk, text(1, 2, 3));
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
	});

	it("promotion 3: the repair of a damaged live file does not put in a save cut short ahead of the move; the note opens the page that was checked", async () => {
		const damaged = text(1).slice(0, 40);
		const disk = new Disk();
		disk.externalWrite(LIVE, damaged);
		disk.externalWrite(scratchOf("install-B"), text(1, 2));
		const landed = landAhead(disk, cutShort);
		const a = await disk.store("install-A").load(ID);
		expect(landed(), "precondition: the cut save landed ahead of the move").toBe(true);
		expect(a !== null && !a.damaged && ids(a.data), "the page that was checked, on no file once the cut save landed on its name").toEqual(["s-1", "s-2"]);
		expect(disk.files.get(LIVE), "the damaged file is where it was").toBe(damaged);
		expect((await listed(disk)).map((p) => disk.files.get(p)), "the bytes that were moved are kept under a listed name").toEqual([cutShort]);
	});

	it("promotion 4: with nothing landing on the way, B's page goes in and one file is left", async () => {
		const disk = new Disk();
		disk.externalWrite(scratchOf("install-B"), text(1, 2));
		const a = await disk.store("install-A").load(ID);
		expect(ids(a!.data)).toEqual(["s-1", "s-2"]);
		expect(disk.files.get(LIVE)).toBe(text(1, 2));
		expect(disk.beside(), "one file").toEqual([LIVE]);
	});
});


describe("leftovers: once a page is put in from a scratch file, no other scratch file of the page is lost or taken from its device", () => {
	const damaged = text(1).slice(0, 40);

	it("leftovers 1: the repair of a damaged live file leaves the other device's whole save for that device, whose next open keeps it listed", async () => {
		const disk = new Disk();
		disk.externalWrite(LIVE, damaged);
		disk.externalWrite(scratchOf("install-B"), text(1, 2));
		disk.externalWrite(scratchOf("install-C"), text(1, 3));
		const store = disk.store("install-A");
		const a = await store.load(ID);
		expect(a !== null && !a.damaged, "repaired").toBe(true);
		expect(ids(a!.data), "the newer save is the page").toEqual(["s-1", "s-3"]);
		expect(disk.files.get(LIVE)).toBe(text(1, 3));
		expect(disk.scratch(), "B's file is left where it lies, for B").toEqual([scratchOf("install-B")]);
		expect(store.pendingConflict.has(ID), "this device, which did not draw s-2, is told nothing").toBe(false);
		await disk.store("install-B").load(ID);
		expect(disk.scratch(), "no scratch file left once B opens").toEqual([]);
		expect(await liveOrListed(disk, "s-2"), "B's own stroke is in a listed copy").toBe(true);
		expect(disk.holders("s-2"), "in one file").toHaveLength(1);
	});

	it("leftovers 2: after the repair, a scratch file that is a copy of the page put in is dropped", async () => {
		const disk = new Disk();
		disk.externalWrite(LIVE, damaged);
		disk.externalWrite(scratchOf("install-B"), text(1, 2));
		disk.externalWrite(scratchOf("install-C"), text(1, 2));
		const a = await disk.store("install-A").load(ID);
		expect(ids(a!.data)).toEqual(["s-1", "s-2"]);
		expect(disk.scratch(), "no scratch file left").toEqual([]);
		expect(disk.holders("s-2"), "the page is in the live file only").toEqual([LIVE]);
		expect(await listed(disk), "nothing to offer").toEqual([]);
	});

	it("leftovers 3: a load with no live file settles the other ink folder's scratch file too: a copy of the page is dropped, another device's save of its own is kept under a listed name", async () => {
		const disk = new Disk();
		disk.externalWrite(scratchOf("install-B", OTHER), text(1, 2));
		disk.externalWrite(scratchOf("install-D", OTHER), text(1, 3));
		disk.externalWrite(scratchOf("install-C"), text(1, 3));
		const store = disk.store("install-A");
		const a = await store.load(ID);
		expect(ids(a!.data), "the configured folder's save is the page").toEqual(["s-1", "s-3"]);
		expect(disk.files.get(LIVE)).toBe(text(1, 3));
		expect(disk.scratch(), "no scratch file left in either folder").toEqual([]);
		expect(await liveOrListed(disk, "s-2"), "B's own stroke is in a listed copy").toBe(true);
		expect(disk.holders("s-2"), "in one file").toHaveLength(1);
	});

	it("leftovers 4: the repair settles the other ink folder's scratch file too: a copy of the page is dropped, another device's save of its own is kept under a listed name", async () => {
		const disk = new Disk();
		disk.externalWrite(LIVE, damaged);
		disk.externalWrite(scratchOf("install-B", OTHER), text(1, 2));
		disk.externalWrite(scratchOf("install-D", OTHER), text(1, 3));
		disk.externalWrite(scratchOf("install-C"), text(1, 3));
		const store = disk.store("install-A");
		const a = await store.load(ID);
		expect(ids(a!.data)).toEqual(["s-1", "s-3"]);
		expect(disk.scratch(), "no scratch file left in either folder").toEqual([]);
		expect(await liveOrListed(disk, "s-2"), "B's own stroke is in a listed copy").toBe(true);
		expect(disk.holders("s-2"), "in one file").toHaveLength(1);
	});

	it("leftovers 5: an open that finds a good live file and no scratch file moves and lists nothing more than before", async () => {
		const disk = new Disk();
		disk.externalWrite(LIVE, text(1));
		const before = new Map(disk.files);
		const store = disk.store("install-A");
		const a = await store.load(ID);
		expect(ids(a!.data)).toEqual(["s-1"]);
		expect([...disk.files], "no file added, moved or changed").toEqual([...before]);
		expect(disk.log, "no write, rename or remove").toEqual([]);
		expect(disk.listed, "one listing of the page's own folder, none of the other").toEqual([DIR]);
		await store.load(ID);
		expect(disk.listed, "and none on the next open").toEqual([DIR]);
	});
});
