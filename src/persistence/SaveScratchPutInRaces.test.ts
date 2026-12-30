import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyPage, parsePage, READ_SCHEMA_VERSION, serializePage, type PageData } from "../model/PageData";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { FakeAdapter, gate } from "./FakeAdapter";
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
afterEach(() => { vi.useRealTimers(); resetForks(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

function mark(i: number): InkStroke {
	const points = [
		{ x: i + 0.17, y: 123.01, pressure: 0.412, t: 0 },
		{ x: i + 4.92, y: 104.25 + i, pressure: 0.893, t: 21 },
	];
	return { id: "s-" + i, createdAt: 900 + i, tool: "pen", color: "#235aa1", width: 1.219, points, bbox: computeBBox(points, 2.438) };
}
const page = (...marks: number[]): PageData => ({ ...emptyPage(ID), surface: "inline", strokes: marks.map(mark) });
const text = (...marks: number[]) => serializePage(page(...marks));
const ids = (p: { data: PageData } | null | undefined) => (p?.data.strokes ?? []).map((s) => s.id);
const scratchOf = (install: string, dir = DIR) => `${dir}/${saveTmpFileName({ pageId: ID, device: deviceNamePart(install) })}`;
const never = <T>() => new Promise<T>(() => undefined);
declare const setImmediate: (run: () => void) => unknown;
const turns = async (n: number): Promise<void> => {
	for (let i = 0; i < n; i++) await new Promise<void>((go) => setImmediate(go));
};
const midWrite = () => text(1, 9).slice(0, 60);

class Disk extends FakeAdapter {
	locals = new Map<string, Map<string, unknown>>();
	beforeRename: ((from: string, to: string) => void) | null = null;
	afterRename: ((from: string, to: string) => void) | null = null;
	failRead: ((path: string) => boolean) | null = null;
	calls = 0;
	killAt: number | null = null;
	constructor() {
		super();
		this.refuseRenameOntoFile = true;
		this.dirs.add(DIR);
	}
	private killed(): boolean {
		this.calls++;
		return this.killAt !== null && this.calls >= this.killAt;
	}
	async list(dir: string) {
		if (this.killed()) return never<{ files: string[]; folders: string[] }>();
		const direct = (x: string) => x.slice(0, x.lastIndexOf("/")) === dir;
		return { files: [...this.files.keys()].filter(direct), folders: [...this.dirs].filter(direct) };
	}
	override exists(path: string): Promise<boolean> {
		return this.killed() ? never() : super.exists(path);
	}
	override stat(path: string) {
		return this.killed() ? never<Awaited<ReturnType<FakeAdapter["stat"]>>>() : super.stat(path);
	}
	override async read(path: string): Promise<string> {
		if (this.killed()) return never();
		if (this.failRead?.(path)) throw Object.assign(new Error(`EBUSY ${path}`), { code: "EBUSY" });
		return super.read(path);
	}
	override write(path: string, data: string): Promise<void> {
		return this.killed() ? never() : super.write(path, data);
	}
	override async rename(from: string, to: string): Promise<void> {
		if (this.killed()) return never();
		this.beforeRename?.(from, to);
		await super.rename(from, to);
		this.afterRename?.(from, to);
	}
	override remove(path: string): Promise<void> {
		return this.killed() ? never() : super.remove(path);
	}
	store(install: string, dir = DIR): PageStore {
		let local = this.locals.get(install);
		if (!local) this.locals.set(install, (local = new Map()));
		const own = local;
		const app = {
			vault: { adapter: this },
			loadLocalStorage: (key: string) => own.get(key) ?? null,
			saveLocalStorage: (key: string, value: unknown) => { if (value === null || value === undefined) own.delete(key); else own.set(key, value); },
		};
		const s = new PageStore(app as never, dir);
		s.useDeviceId(install);
		return s;
	}
	restarted(): Disk {
		const d = new Disk();
		for (const dir of this.dirs) d.dirs.add(dir);
		for (const [p, t] of this.files) d.externalWrite(p, t);
		for (const [install, local] of this.locals) d.locals.set(install, new Map(local));
		return d;
	}
	holders(strokeId: string): string[] {
		return [...this.files.entries()].filter(([, t]) => {
			try { return (JSON.parse(t).strokes ?? []).some((s: InkStroke) => s.id === strokeId); } catch { return false; }
		}).map(([p]) => p).sort();
	}
}

async function listed(disk: Disk): Promise<string[]> {
	const host = {
		list: async (folder: string) => (await disk.list(folder)).files,
		read: (p: string) => disk.read(p),
		stat: (p: string) => disk.stat(p),
	} as unknown as ForkHost;
	const found: string[] = [];
	for (const folder of [DIR, OTHER]) {
		if (!disk.dirs.has(folder)) continue;
		found.push(...(await scanForForks(host, folder)).filter((r) => r.pageId === ID).map((r) => r.incomingPath));
	}
	return found.sort();
}
async function liveOrListed(disk: Disk, strokeId: string): Promise<boolean> {
	const kept = await listed(disk);
	return disk.holders(strokeId).some((p) => p === LIVE || kept.includes(p));
}

function cutBetweenRenames(disk: Disk, install = "install-A"): void {
	disk.externalWrite(`${DIR}/${ID}.conflict-1000.json`, text(1));
	disk.externalWrite(scratchOf(install), text(1, 2));
}
function ownSaveOnRecord(disk: Disk): void {
	disk.externalWrite(LIVE, text(1));
	disk.externalWrite(scratchOf("install-A"), text(1, 2));
	disk.store("install-A").writeSaveRecord(ID, { tmp: scratchOf("install-A"), base: contentStamp(text(1)), self: contentStamp(text(1, 2)) });
}
function landOnLiveAfterRename(disk: Disk, bytes: string): () => boolean {
	let landed = false;
	disk.afterRename = (_from, to) => {
		if (landed || to !== LIVE) return;
		landed = true;
		disk.externalWrite(LIVE, bytes);
	};
	return () => landed;
}
function landOnNameBeforeFirstMove(disk: Disk, name: string, bytes: string): () => boolean {
	let landed = false;
	disk.beforeRename = (from) => {
		if (landed || from !== name) return;
		landed = true;
		disk.externalWrite(from, bytes);
	};
	return () => landed;
}
async function bytesListed(disk: Disk, bytes: string): Promise<boolean> {
	return (await listed(disk)).some((p) => disk.files.get(p) === bytes);
}

describe("B1: bytes that are not a page land on the live name right after the put-in's rename", () => {
	for (const [name, install] of [["this install's own name", "install-A"], ["another install's name", "install-B"]] as const) {
		it(`B1 load (${name}): the note opens the save it judged, the bytes are listed, and after the sync ends and a save s-2 and s-9 are live or listed`, async () => {
			const disk = new Disk();
			cutBetweenRenames(disk, install);
			const landed = landOnLiveAfterRename(disk, midWrite());
			const a = disk.store("install-A");
			const opened = await a.load(ID);
			disk.afterRename = null;
			expect(landed(), "precondition: the bytes landed").toBe(true);
			expect(opened !== null && !opened.damaged, "the note opens").toBe(true);
			expect(ids(opened), "the save it judged").toEqual(["s-1", "s-2"]);
			expect(await bytesListed(disk, midWrite()), "the bytes moved off the live name are listed").toBe(true);
			disk.externalWrite(LIVE, text(1, 9));
			await a.saveNow(ID, opened!.data);
			expect(await liveOrListed(disk, "s-2"), "s-2 live or listed").toBe(true);
			expect(await liveOrListed(disk, "s-9"), "s-9 live or listed").toBe(true);
		});
	}

	it("B1 repair (this install's own name): the note opens the save it judged; the damaged file stays on disk and the bytes are listed", async () => {
		const disk = new Disk();
		const damaged = text(1).slice(0, 40);
		disk.externalWrite(LIVE, damaged);
		disk.externalWrite(scratchOf("install-A"), text(1, 2));
		const landed = landOnLiveAfterRename(disk, midWrite());
		const a = disk.store("install-A");
		const opened = await a.load(ID);
		disk.afterRename = null;
		expect(landed()).toBe(true);
		expect(opened !== null && !opened.damaged, "the note opens").toBe(true);
		expect(ids(opened), "the save it judged").toEqual(["s-1", "s-2"]);
		expect([...disk.files.values()], "the damaged bytes are on disk").toContain(damaged);
		expect(await bytesListed(disk, midWrite()), "the bytes moved off the live name are listed").toBe(true);
		await a.saveNow(ID, page(1, 2, 3));
		expect(disk.files.get(LIVE)).toBe(text(1, 2, 3));
		expect([...disk.files.values()], "the damaged bytes are still on disk after the save").toContain(damaged);
	});

	it("B1 record promotion: the note opens the save on record; the live page is back and the bytes are listed", async () => {
		const disk = new Disk();
		ownSaveOnRecord(disk);
		const landed = landOnLiveAfterRename(disk, midWrite());
		const a = disk.store("install-A");
		const opened = await a.load(ID);
		disk.afterRename = null;
		expect(landed()).toBe(true);
		expect(ids(opened), "the save on record").toEqual(["s-1", "s-2"]);
		expect(disk.files.get(LIVE), "the live page is back under its name").toBe(text(1));
		expect(await bytesListed(disk, midWrite()), "the bytes moved off the live name are listed").toBe(true);
		await a.saveNow(ID, page(1, 2, 3));
		expect(disk.files.get(LIVE)).toBe(text(1, 2, 3));
		expect(await liveOrListed(disk, "s-2")).toBe(true);
	});

	it("B1 record promotion: the replaced live page's copy cannot be removed: the note still opens the save now live", async () => {
		const disk = new Disk();
		ownSaveOnRecord(disk);
		const remove = disk.remove.bind(disk);
		let refused = false;
		disk.remove = async (path: string) => {
			if (!refused) { refused = true; throw new Error("EPERM"); }
			return remove(path);
		};
		const opened = await disk.store("install-A").load(ID);
		expect(refused, "precondition: a remove was refused").toBe(true);
		expect(disk.files.get(LIVE)).toBe(text(1, 2));
		expect(ids(opened), "the save now live").toEqual(["s-1", "s-2"]);
	});
});

const ROADS: Array<[string, (disk: Disk) => void]> = [
	["load, this install's own name", (disk) => cutBetweenRenames(disk)],
	["load, another install's name", (disk) => cutBetweenRenames(disk, "install-B")],
	["repair", (disk) => { disk.externalWrite(LIVE, text(1).slice(0, 40)); disk.externalWrite(scratchOf("install-A"), text(1, 2)); }],
	["record promotion", ownSaveOnRecord],
];
const LANDINGS: Array<[string, () => string]> = [
	["a file caught mid-write", midWrite],
	["another device's whole page", () => text(1, 9)],
	["JSON null", () => "null"],
	["a JSON list", () => "[]"],
];
async function closeAndReopen(disk: Disk, store: PageStore): Promise<string[]> {
	expect(await store.flushPage(ID), "the close writes what is queued").toBe(true);
	const again = await disk.restarted().store("install-A").load(ID);
	return again === null ? ["blank"] : again.damaged ? ["damaged"] : ids(again);
}

describe("Owed: the save judged is queued at the open when other bytes stand at the live name", () => {
	for (const [road, setup] of ROADS) {
		for (const [what, bytes] of LANDINGS) {
			it(`Owed (${road}; ${what}): opened, nothing drawn, closed, opened cold: s-1 and s-2 show, and the other bytes are kept`, async () => {
				const disk = new Disk();
				setup(disk);
				const landed = landOnLiveAfterRename(disk, bytes());
				const a = disk.store("install-A");
				const opened = await a.load(ID);
				disk.afterRename = null;
				expect(landed(), "precondition: the bytes landed").toBe(true);
				expect(ids(opened), "the save judged opens").toEqual(["s-1", "s-2"]);
				expect(a.hasQueuedWrite(ID), "its save is queued at the open").toBe(true);
				expect(await closeAndReopen(disk, a)).toEqual(["s-1", "s-2"]);
				expect(disk.files.get(LIVE), "the save judged is the live file").toBe(text(1, 2));
				expect([...disk.files.entries()].filter(([, t]) => t === bytes()).map(([p]) => p), "the other bytes are kept under one name").toHaveLength(1);
				if (bytes() === text(1, 9)) expect(await liveOrListed(disk, "s-9"), "s-9 is listed").toBe(true);
			});
		}

		it(`Owed control (${road}): nothing lands: no save is queued, and the next open shows s-1 and s-2`, async () => {
			const disk = new Disk();
			setup(disk);
			const a = disk.store("install-A");
			expect(ids(await a.load(ID))).toEqual(["s-1", "s-2"]);
			expect(a.hasQueuedWrite(ID)).toBe(false);
			expect(await closeAndReopen(disk, a)).toEqual(["s-1", "s-2"]);
		});
	}

	for (const [road, setup] of ROADS) {
		for (const [what, left] of [
			["another device's page is there", text(1, 9)],
			["the file is gone for a moment", null],
		] as const) {
			it(`Owed (${road}; the read right after the put-in fails, ${what}): opened, nothing drawn, closed, opened cold: s-1 and s-2 show`, async () => {
				const disk = new Disk();
				setup(disk);
				let failed = false;
				disk.afterRename = (_from, to) => {
					if (failed || to !== LIVE) return;
					disk.failRead = (p) => p === LIVE && !failed && (failed = true);
					if (left !== null) disk.externalWrite(LIVE, left);
					else disk.files.delete(LIVE);
				};
				const a = disk.store("install-A");
				const opened = await a.load(ID);
				disk.afterRename = null;
				disk.failRead = null;
				expect(failed, "precondition: the read failed").toBe(true);
				expect(ids(opened), "the save judged opens").toEqual(["s-1", "s-2"]);
				expect(await closeAndReopen(disk, a)).toEqual(["s-1", "s-2"]);
				if (left !== null) expect(await liveOrListed(disk, "s-9"), "s-9 is listed").toBe(true);
			});
		}
	}

	for (const [road, setup] of [ROADS[0]!, ROADS[3]!]) {
		it(`Owed (${road}; the read right after the put-in fails, a newer background flush beside it): the flush's page opens, and no older save is queued over it`, async () => {
			const disk = new Disk();
			setup(disk);
			disk.externalWrite(`${LIVE}.flush`, JSON.stringify({ flushBase: contentStamp(text(1, 2)), flushInFlight: [], page: JSON.parse(text(1, 2, 4)) }));
			let failed = false;
			disk.afterRename = (_from, to) => {
				if (!failed && to === LIVE) disk.failRead = (p) => p === LIVE && !failed && (failed = true);
			};
			const a = disk.store("install-A");
			const opened = await a.load(ID);
			expect(failed, "precondition: the read failed").toBe(true);
			expect(ids(opened)).toEqual(["s-1", "s-2", "s-4"]);
			expect(a.hasQueuedWrite(ID)).toBe(false);
			expect(await closeAndReopen(disk, a)).toEqual(["s-1", "s-2", "s-4"]);
		});
	}

	for (const [road, setup] of [ROADS[0]!, ROADS[3]!]) {
		for (const [what, bytes] of [LANDINGS[0]!, LANDINGS[1]!]) {
			it(`Owed (${road}; ${what}; a second load reads those bytes while the first is at its put-in): the first opens the save judged, and after the close s-1 and s-2 show and the other bytes are kept`, async () => {
				const disk = new Disk();
				setup(disk);
				const landed = landOnLiveAfterRename(disk, bytes());
				const g = gate();
				let holding = false;
				const read = disk.read.bind(disk);
				disk.read = async (path: string) => {
					if (landed() && !holding && path === LIVE) { holding = true; await g.promise; }
					return read(path);
				};
				const a = disk.store("install-A");
				const first = a.load(ID);
				for (let i = 0; i < 200 && !holding; i++) await turns(1);
				expect(holding, "precondition: the first load is reading the live name after its put-in").toBe(true);
				const second = a.load(ID);
				for (let i = 0; i < 20; i++) await turns(1);
				g.release();
				const [opened] = await Promise.all([first, second]);
				disk.afterRename = null;
				expect(ids(opened), "the save judged opens").toEqual(["s-1", "s-2"]);
				expect(await closeAndReopen(disk, a)).toEqual(["s-1", "s-2"]);
				expect([...disk.files.values()], "the other bytes are kept").toContain(bytes());
			});
		}

		it(`Owed (${road}; another device's whole page; a second load reads it only after the first has opened): the save owed keeps that page as a listed copy`, async () => {
			const disk = new Disk();
			setup(disk);
			const landed = landOnLiveAfterRename(disk, text(1, 9));
			const gates = [gate(), gate()];
			let reads = 0;
			const read = disk.read.bind(disk);
			disk.read = async (path: string) => {
				if (landed() && path === LIVE && reads < 2) await gates[reads++]!.promise;
				return read(path);
			};
			const a = disk.store("install-A");
			const first = a.load(ID);
			for (let i = 0; i < 200 && reads < 1; i++) await turns(1);
			const second = a.load(ID);
			for (let i = 0; i < 200 && reads < 2; i++) await turns(1);
			expect(reads, "precondition: both loads are reading the live name").toBe(2);
			gates[0]!.release();
			expect(ids(await first)).toEqual(["s-1", "s-2"]);
			gates[1]!.release();
			await second;
			disk.afterRename = null;
			expect(await closeAndReopen(disk, a)).toEqual(["s-1", "s-2"]);
			expect(await liveOrListed(disk, "s-9"), "s-9 is listed").toBe(true);
		});

		it(`Owed (${road}; a file caught mid-write; the background flush beside it cannot be read): the note opens locked, and the save judged is still written`, async () => {
			const disk = new Disk();
			setup(disk);
			disk.externalWrite(`${LIVE}.flush`, JSON.stringify({ flushBase: "other", flushInFlight: [], page: JSON.parse(text(1)) }));
			disk.failRead = (p) => p === `${LIVE}.flush`;
			landOnLiveAfterRename(disk, midWrite());
			const a = disk.store("install-A");
			const opened = await a.load(ID);
			disk.afterRename = null;
			disk.failRead = null;
			expect(opened?.damaged).toBe(true);
			expect(await closeAndReopen(disk, a)).toEqual(["s-1", "s-2"]);
		});
	}

	for (const [road, setup] of [ROADS[0]!, ROADS[2]!, ROADS[3]!]) {
		const flushOfThree = (disk: Disk) => disk.externalWrite(`${LIVE}.flush`,
			JSON.stringify({ flushBase: contentStamp(text(1)), flushInFlight: [contentStamp(text(1, 2))], page: JSON.parse(text(1, 2, 3)) }));
		for (const [what, bytes] of [LANDINGS[0]!, LANDINGS[1]!]) {
			it(`Owed (${road}; ${what}; a background flush with a newer stroke beside the save): opened, nothing drawn, the app hidden: s-3 is still on a file, and it is named`, async () => {
				const disk = new Disk();
				setup(disk);
				flushOfThree(disk);
				const landed = landOnLiveAfterRename(disk, bytes());
				const a = disk.store("install-A");
				const named: string[] = [];
				a.onFlushKeptAside = (_id, path) => named.push(path);
				const opened = await a.load(ID);
				disk.afterRename = null;
				expect(landed()).toBe(true);
				expect(ids(opened)).toEqual(["s-1", "s-2"]);
				a.flushDispatch();
				await turns(1);
				expect(await closeAndReopen(disk, a)).toEqual(["s-1", "s-2"]);
				expect(disk.holders("s-3"), "s-3 is in one file").toHaveLength(1);
				expect(named, "and that file is named").toEqual(disk.holders("s-3"));
			});
		}

		if (road === "repair") continue;
		it(`Owed control (${road}; nothing lands; a background flush with a newer stroke beside the save): it opens`, async () => {
			const disk = new Disk();
			setup(disk);
			flushOfThree(disk);
			const a = disk.store("install-A");
			expect(ids(await a.load(ID))).toEqual(["s-1", "s-2", "s-3"]);
			expect(a.hasQueuedWrite(ID)).toBe(false);
		});
	}

	it("Owed (load, this install's own name; caught mid-write, then written whole while a second load reads it): the save owed keeps the whole page as a listed copy", async () => {
		const disk = new Disk();
		cutBetweenRenames(disk);
		const landed = landOnLiveAfterRename(disk, midWrite());
		const a = disk.store("install-A");
		const g = gate();
		let holding = false;
		const exists = disk.exists.bind(disk);
		let second = false;
		disk.exists = async (path: string) => {
			if (second && !holding && path === LIVE) { holding = true; await g.promise; }
			return exists(path);
		};
		const first = a.load(ID);
		second = true;
		const b = a.load(ID);
		expect(ids(await first)).toEqual(["s-1", "s-2"]);
		disk.afterRename = null;
		expect(landed()).toBe(true);
		disk.externalWrite(LIVE, text(1, 9));
		g.release();
		expect(ids(await b), "the second load answers the page that waits to be saved").toEqual(["s-1", "s-2"]);
		expect(await closeAndReopen(disk, a)).toEqual(["s-1", "s-2"]);
		expect(await liveOrListed(disk, "s-9"), "s-9 is listed").toBe(true);
	});

	for (const [what, bytes] of LANDINGS) {
		it(`Owed (Replace's look; ${what}): the look is told the page is occupied, and the save judged ends live`, async () => {
			const disk = new Disk();
			disk.externalWrite(scratchOf("install-A"), text(1, 2));
			const landed = landOnLiveAfterRename(disk, bytes());
			const a = disk.store("install-A");
			const answer = await a.load(ID, { restore: false, inspectReplace: () => {} }).then(() => "empty", () => "occupied");
			disk.afterRename = null;
			expect(landed(), "precondition: the bytes landed").toBe(true);
			expect(answer).toBe("occupied");
			expect(await closeAndReopen(disk, a)).toEqual(["s-1", "s-2"]);
			expect([...disk.files.values()], "the other bytes are kept").toContain(bytes());
		});
	}

	it("Owed: a note deleted while the load ran is owed no save", async () => {
		const disk = new Disk();
		cutBetweenRenames(disk);
		const landed = landOnLiveAfterRename(disk, midWrite());
		const a = disk.store("install-A");
		const land = disk.afterRename!;
		disk.afterRename = (from, to) => {
			land(from, to);
			a.removals.set(ID, (a.removals.get(ID) ?? 0) + 1);
		};
		await a.load(ID);
		expect(landed()).toBe(true);
		expect(a.hasQueuedWrite(ID)).toBe(false);
	});

	it("Null: JSON null on this install's own scratch name before the record promotion's rename: opened, not drawn on, killed, opened cold: not blank", async () => {
		const disk = new Disk();
		ownSaveOnRecord(disk);
		const landed = landOnNameBeforeFirstMove(disk, scratchOf("install-A"), "null");
		const opened = await disk.store("install-A").load(ID);
		disk.beforeRename = null;
		expect(landed()).toBe(true);
		expect(ids(opened)).toEqual(["s-1", "s-2"]);
		expect(ids(await disk.restarted().store("install-A").load(ID)), "the live page is back under its name").toEqual(["s-1"]);
	});
});

function newerBuildLive(): string {
	const raw = JSON.parse(text(1, 2, 8)) as { strokes: Record<string, unknown>[] };
	const s8 = raw.strokes.find((s) => s.id === "s-8")!;
	const pointsish = s8.ptsd ?? s8.pts ?? s8.points;
	delete s8.ptsd;
	delete s8.pts;
	delete s8.points;
	s8.laterInk = pointsish;
	return JSON.stringify(raw);
}

describe("B2: a newer build's page of this note lands on the live name right after the put-in's rename", () => {
	it("B2: B's whole save put in with no live file; B's newer-build live file stays live, A is told nothing, A opens B's save", async () => {
		const disk = new Disk();
		cutBetweenRenames(disk, "install-B");
		const newer = newerBuildLive();
		const parsed = parsePage(newer, ID);
		expect([parsed.damaged, parsed.onlyUnknownPointKeys, parsed.futureVersion], "precondition: read as ink under an unknown key only").toEqual([true, true, undefined]);
		const landed = landOnLiveAfterRename(disk, newer);
		const a = disk.store("install-A");
		const opened = await a.load(ID);
		disk.afterRename = null;
		expect(landed()).toBe(true);
		expect(disk.files.get(LIVE), "B's live file is not moved off the live name").toBe(newer);
		expect(a.pendingConflict.has(ID), "A, which did not draw s-8, is told nothing").toBe(false);
		expect(ids(opened), "A opens the save it judged").toEqual(["s-1", "s-2"]);
	});

	it("B2 under this install's own name: the newer-build page stays live and the note opens the save it judged", async () => {
		const disk = new Disk();
		cutBetweenRenames(disk);
		const newer = newerBuildLive();
		landOnLiveAfterRename(disk, newer);
		const a = disk.store("install-A");
		const opened = await a.load(ID);
		disk.afterRename = null;
		expect(disk.files.get(LIVE)).toBe(newer);
		expect(a.pendingConflict.has(ID)).toBe(false);
		expect(ids(opened)).toEqual(["s-1", "s-2"]);
	});
});

describe("B2: a newer build's page at the live name keeps it while nothing is drawn, and the save judged is in a listed copy", () => {
	const NEWER: Array<[string, () => string]> = [
		["ink under a key this build does not read", newerBuildLive],
		["a newer format", () => JSON.stringify({ ...JSON.parse(text(1, 2, 8)), schemaVersion: READ_SCHEMA_VERSION + 1 })],
	];
	const copiesOfJudged = async (disk: Disk) => (await listed(disk)).filter((p) => disk.files.get(p) === text(1, 2));
	for (const [road, setup] of ROADS) {
		for (const [what, bytes] of NEWER) {
			it(`B2 (${road}; ${what}): opened, nothing drawn, past the time a save owed takes, closed, opened cold: the page is byte for byte the same, and s-1 and s-2 are in one listed copy`, async () => {
				vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
				const disk = new Disk();
				setup(disk);
				const newer = bytes();
				const landed = landOnLiveAfterRename(disk, newer);
				const a = disk.store("install-A");
				const opened = await a.load(ID);
				disk.afterRename = null;
				expect(landed(), "precondition: the page landed").toBe(true);
				expect(ids(opened), "the save judged opens").toEqual(["s-1", "s-2"]);
				await vi.advanceTimersByTimeAsync(800);
				vi.useRealTimers();
				expect(await a.flushPage(ID)).toBe(true);
				expect(disk.files.get(LIVE), "the newer page is not moved or written").toBe(newer);
				expect(await copiesOfJudged(disk), "the save judged is in one listed copy").toHaveLength(1);
				const cold = disk.restarted();
				await cold.store("install-A").load(ID);
				expect(cold.files.get(LIVE), "nor by the next open").toBe(newer);
				expect(await copiesOfJudged(cold)).toHaveLength(1);
				await a.saveNow(ID, page(1, 2, 3));
				expect(disk.files.get(LIVE)).toBe(text(1, 2, 3));
				expect(await bytesListed(disk, newer), "the newer page is listed").toBe(true);
			});
		}
	}

	it("B2 (load, this install's own name; the listed copy cannot be written): the save judged is queued instead, and the newer page is a listed copy after it", async () => {
		const disk = new Disk();
		cutBetweenRenames(disk);
		const newer = newerBuildLive();
		landOnLiveAfterRename(disk, newer);
		disk.failWriteTimes = 1;
		const a = disk.store("install-A");
		expect(ids(await a.load(ID))).toEqual(["s-1", "s-2"]);
		disk.afterRename = null;
		expect(disk.failWriteTimes, "precondition: the write failed").toBe(0);
		expect(a.hasQueuedWrite(ID)).toBe(true);
		expect(await closeAndReopen(disk, a)).toEqual(["s-1", "s-2"]);
		expect(await bytesListed(disk, newer), "the newer page is listed").toBe(true);
	});

	it("B2: this install's own save in a newer format meets other bytes at the live name: it is in a listed copy", async () => {
		const disk = new Disk();
		const newer = JSON.stringify({ ...JSON.parse(text(1, 2)), schemaVersion: READ_SCHEMA_VERSION + 1 });
		disk.externalWrite(scratchOf("install-A"), newer);
		landOnLiveAfterRename(disk, text(1, 9));
		await disk.store("install-A").load(ID);
		expect(await bytesListed(disk, newer), "its bytes are listed").toBe(true);
	});
});

describe("N1: another device's save left in the other ink folder after a put-in", () => {
	const cases: Array<[string, (disk: Disk) => void]> = [
		["load with no live file, with B's record of it", (disk) => {
			disk.store("install-B").writeSaveRecord(ID, { tmp: scratchOf("install-B", OTHER), base: null, self: contentStamp(text(1, 2)) });
		}],
		["load with no live file, no record on B", () => {}],
		["repair of a damaged live file", (disk) => { disk.externalWrite(LIVE, text(1).slice(0, 40)); }],
	];
	for (const [name, extra] of cases) {
		it(`N1 (${name}): after A opens and B opens and draws, B's s-2 is live or in a listed copy`, async () => {
			const disk = new Disk();
			disk.dirs.add(OTHER);
			disk.externalWrite(scratchOf("install-B", OTHER), text(1, 2));
			disk.externalWrite(scratchOf("install-C"), text(1, 3));
			extra(disk);
			const a = disk.store("install-A");
			const aOpened = await a.load(ID);
			expect(ids(aOpened)).toEqual(["s-1", "s-3"]);
			const b = disk.store("install-B");
			const bOpened = await b.load(ID);
			await b.saveNow(ID, page(...ids(bOpened).map((s) => Number(s.slice(2))), 5));
			expect(await liveOrListed(disk, "s-2"), "s-2 live or listed").toBe(true);
			expect(disk.holders("s-2"), "in one file").toHaveLength(1);
		});
	}

	for (const [road, live] of [["load with no live file", null], ["repair", text(1).slice(0, 40)]] as const) {
		for (const [what, bytes] of [["a file caught mid-write", midWrite()], ["another device's whole page", text(1, 9)]] as const) {
			it(`N1 (${road}; ${what} at the live name after the put-in): after A opens and closes and B opens and draws, B's s-2 is live or in a listed copy`, async () => {
				const disk = new Disk();
				disk.dirs.add(OTHER);
				if (live !== null) disk.externalWrite(LIVE, live);
				disk.externalWrite(scratchOf("install-B", OTHER), text(1, 2));
				disk.externalWrite(scratchOf("install-C"), text(1, 3));
				const landed = landOnLiveAfterRename(disk, bytes);
				const a = disk.store("install-A");
				const aOpened = await a.load(ID);
				disk.afterRename = null;
				expect(landed()).toBe(true);
				expect(ids(aOpened)).toEqual(["s-1", "s-3"]);
				await a.flushPage(ID);
				const b = disk.store("install-B");
				const bOpened = await b.load(ID);
				expect(ids(bOpened)).toEqual(["s-1", "s-3"]);
				await b.saveNow(ID, page(1, 3, 5));
				expect(await liveOrListed(disk, "s-2"), "s-2 live or listed").toBe(true);
			});
		}
	}

	it("N1 (B's ink folder set to the other folder, both saves cut between their renames): after A opens and B opens and draws, B's s-2 is live or in a listed copy", async () => {
		const disk = new Disk();
		disk.dirs.add(OTHER);
		disk.externalWrite(`${OTHER}/${ID}.conflict-900.json`, text(1));
		disk.externalWrite(scratchOf("install-B", OTHER), text(1, 2));
		disk.externalWrite(`${DIR}/${ID}.conflict-901.json`, text(1));
		disk.externalWrite(scratchOf("install-C"), text(1, 3));
		await disk.store("install-A").load(ID);
		const b = disk.store("install-B", OTHER);
		const bOpened = await b.load(ID);
		await b.saveNow(ID, page(...ids(bOpened).map((s) => Number(s.slice(2))), 5));
		expect(await liveOrListed(disk, "s-2"), "s-2 live or listed").toBe(true);
	});
});

describe("N3: the repair's damaged file and another device's scratch name", () => {
	const damaged = text(1).slice(0, 40);
	const setup = (disk: Disk) => {
		disk.externalWrite(LIVE, damaged);
		disk.externalWrite(scratchOf("install-B"), text(1, 2));
	};
	const arm = (disk: Disk) => { landOnNameBeforeFirstMove(disk, scratchOf("install-B"), text(1, 2, 3).slice(0, 50)); };

	it("N3 (no kill): the damaged file is back under the live name, never under B's name, and the note opens the save it judged", async () => {
		const disk = new Disk();
		setup(disk);
		arm(disk);
		const from = disk.log.length;
		const opened = await disk.store("install-A").load(ID);
		const renames = disk.log.slice(from).filter((l) => l.startsWith("rename "));
		expect(renames.some((l) => l.endsWith(`-> ${scratchOf("install-B")}`)), "nothing is moved onto B's scratch name").toBe(false);
		expect(disk.files.get(LIVE), "the damaged file is back").toBe(damaged);
		expect(ids(opened), "the save it judged").toEqual(["s-1", "s-2"]);
		expect(await bytesListed(disk, text(1, 2, 3).slice(0, 50)), "the bytes that landed are listed").toBe(true);
	});

	it("N3 sweep: a kill at any step never leaves this device's damaged bytes under B's scratch name, and the next open is never blank", async () => {
		const bad: string[] = [];
		let points = 0;
		for (let at = 1; at < 500; at++) {
			const disk = new Disk();
			setup(disk);
			arm(disk);
			disk.calls = 0;
			disk.killAt = at;
			const finished = await Promise.race([disk.store("install-A").load(ID).then(() => true, () => true), turns(20).then(() => false)]);
			if (!finished && disk.calls < at) throw new Error(`the wait ended before call ${at}`);
			const left = disk.restarted();
			if (left.files.get(scratchOf("install-B")) === damaged) bad.push(`kill at ${at}: A's damaged bytes under B's name`);
			const again = await left.store("install-A").load(ID);
			if (again === null || (!again.damaged && again.data.strokes.length === 0)) bad.push(`kill at ${at}: next open blank and writable`);
			if (finished && disk.calls < at) { points = at - 1; break; }
		}
		expect(points).toBeGreaterThan(5);
		expect(bad).toEqual([]);
	});
});

const UID = "5c2e8f14-7a3b-4d6e-9f01-2b4c6d8e0a13";
const ULIVE = `${DIR}/${UID}.json`;
const UCARRIER = `${ULIVE}.flush`;
const UTRASH = `${DIR}/trash/${UID}-1000.json`;

function upage(...labels: string[]): PageData {
	const p = emptyPage(UID);
	p.surface = "inline";
	p.strokes = labels.map((l) => ({
		id: l,
		tool: "pen",
		color: "#4b7bec",
		width: 2.2,
		points: [
			{ x: 0, y: 0, pressure: 0.5, t: 0 },
			{ x: 10, y: 0, pressure: 0.5, t: 8 },
		],
	})) as PageData["strokes"];
	return p;
}
function uvault(): FakeAdapter {
	const fake = new FakeAdapter();
	fake.dirs.add(DIR);
	(fake as unknown as { list: (folder: string) => Promise<{ files: string[]; folders: string[] }> }).list = async (folder) => ({
		files: [...fake.files.keys()].filter((k) => k.startsWith(`${folder}/`) && !k.slice(folder.length + 1).includes("/")),
		folders: [],
	});
	return fake;
}
const ustore = (fake: FakeAdapter) => {
	const s = new PageStore({ vault: { adapter: fake } } as never, DIR, () => 5000);
	s.useDeviceId("install-A");
	return s;
};
const carrierText = (p: PageData) => `{"flushBase":null,"flushInFlight":[],"page":${serializePage(p)}}`;
const uids = (r: { data: PageData } | null) => (r === null ? null : r.data.strokes.map((s) => s.id));
const liveIds = (fake: FakeAdapter) => {
	const t = fake.files.get(ULIVE);
	return t === undefined ? null : parsePage(t, UID).data.strokes.map((s) => s.id);
};
const tick = () => turns(1);

async function twoLoads(fake: FakeAdapter): Promise<[ReturnType<typeof uids>, ReturnType<typeof uids>]> {
	const store = ustore(fake);
	const g = gate();
	const read = fake.read.bind(fake);
	let held = false;
	fake.read = async (path: string) => {
		if (path === UCARRIER && !held) {
			held = true;
			await g.promise;
		}
		return read(path);
	};
	const first = store.load(UID);
	for (let i = 0; i < 50 && !held; i++) await Promise.resolve();
	await tick();
	const second = store.load(UID);
	await tick();
	g.release();
	const [a, b] = await Promise.all([first, second]);
	return [uids(a), uids(b)];
}

describe("U: two loads of one page with no live file", () => {
	it("U control: one load puts the carrier in and leaves the trash generation alone", async () => {
		const fake = uvault();
		fake.externalWrite(UCARRIER, carrierText(upage("a1", "a2", "a3")));
		fake.externalWrite(UTRASH, serializePage(upage("old")));
		const r = await ustore(fake).load(UID);
		expect(uids(r)).toEqual(["a1", "a2", "a3"]);
		expect(liveIds(fake)).toEqual(["a1", "a2", "a3"]);
		expect(fake.files.has(UTRASH)).toBe(true);
	});

	it("U1 carrier, no trash generation: both loads answer the carrier's page", async () => {
		const fake = uvault();
		fake.externalWrite(UCARRIER, carrierText(upage("a1", "a2", "a3")));
		const [a, b] = await twoLoads(fake);
		expect(liveIds(fake), "live file").toEqual(["a1", "a2", "a3"]);
		expect(a, "first load").toEqual(["a1", "a2", "a3"]);
		expect(b, "second load").toEqual(["a1", "a2", "a3"]);
	});

	it("U2 carrier, an older trash generation, rename refused (desktop): both loads answer the carrier's page", async () => {
		const fake = uvault();
		fake.refuseRenameOntoFile = true;
		fake.externalWrite(UCARRIER, carrierText(upage("a1", "a2", "a3")));
		fake.externalWrite(UTRASH, serializePage(upage("old")));
		const [a, b] = await twoLoads(fake);
		expect(liveIds(fake), "live file").toEqual(["a1", "a2", "a3"]);
		expect(a, "first load").toEqual(["a1", "a2", "a3"]);
		expect(b, "second load").toEqual(["a1", "a2", "a3"]);
	});

	it("U3 cut save (this install's own scratch file, no live file), no trash: the second load looked before the put-in and answers the save's page", async () => {
		const fake = uvault();
		const tmp = `${DIR}/${saveTmpFileName({ pageId: UID, device: deviceNamePart("install-A") })}`;
		fake.externalWrite(tmp, serializePage(upage("t1", "t2")));
		const store = ustore(fake);
		const rename = fake.rename.bind(fake);
		const stat = fake.stat.bind(fake);
		const put = gate();
		const look = gate();
		let putting = false;
		let looked = false;
		fake.rename = async (from: string, to: string) => {
			if (!putting && from === tmp && to === ULIVE) {
				putting = true;
				await put.promise;
			}
			return rename(from, to);
		};
		fake.stat = async (path: string) => {
			const answer = await stat(path);
			if (putting && !looked && path === ULIVE) {
				looked = true;
				await look.promise;
			}
			return answer;
		};
		const first = store.load(UID);
		for (let i = 0; i < 200 && !putting; i++) await tick();
		expect(putting, "precondition: the first load is at its put-in").toBe(true);
		const second = store.load(UID);
		for (let i = 0; i < 200 && !looked; i++) await tick();
		expect(looked, "precondition: the second load looked at the live name before the put-in").toBe(true);
		put.release();
		const a = await first;
		look.release();
		const b = await second;
		expect(liveIds(fake), "live file").toEqual(["t1", "t2"]);
		expect(uids(a), "first load").toEqual(["t1", "t2"]);
		expect(uids(b), "second load").toEqual(["t1", "t2"]);
	});

	it("U4 carrier, an older trash generation, rename overwrites (mobile): the live file keeps the carrier's page", async () => {
		const fake = uvault();
		fake.externalWrite(UCARRIER, carrierText(upage("a1", "a2", "a3")));
		fake.externalWrite(UTRASH, serializePage(upage("old")));
		const [a, b] = await twoLoads(fake);
		const everywhere = [...fake.files.entries()].filter(([, t]) => t.includes('"a3"')).map(([p]) => p);
		expect(liveIds(fake), `live file; files holding a3: ${everywhere.join(", ")}`).toEqual(["a1", "a2", "a3"]);
		expect(a, "first load").toEqual(["a1", "a2", "a3"]);
		expect(b, "second load").toEqual(["a1", "a2", "a3"]);
	});

	it("U6 carrier: the second load reads the first load's working file half written: it answers the carrier's page, not a locked note", async () => {
		const fake = uvault();
		fake.externalWrite(UCARRIER, carrierText(upage("a1", "a2", "a3")));
		const store = ustore(fake);
		const write = fake.write.bind(fake);
		const g = gate();
		let half = false;
		fake.write = async (path: string, data: string) => {
			if (!half && path === `${ULIVE}.tmp`) {
				half = true;
				fake.externalWrite(path, data.slice(0, 40));
				await g.promise;
			}
			return write(path, data);
		};
		const first = store.load(UID);
		for (let i = 0; i < 200 && !half; i++) await tick();
		expect(half, "precondition: the first load is writing its working file").toBe(true);
		const second = store.load(UID);
		for (let i = 0; i < 20; i++) await tick();
		g.release();
		const [a, b] = await Promise.all([first, second]);
		expect(uids(a), "first load").toEqual(["a1", "a2", "a3"]);
		expect(b !== null && !b.damaged, "the second load is not locked").toBe(true);
		expect(uids(b), "second load").toEqual(["a1", "a2", "a3"]);
	});

	for (const [what, tmpName, seed] of [
		["the cut save's scratch file", `${DIR}/${saveTmpFileName({ pageId: UID, device: deviceNamePart("install-A") })}`, (fake: FakeAdapter, tmp: string) => fake.externalWrite(tmp, serializePage(upage("t1", "t2")))],
		["the flush recovery's working file", `${ULIVE}.tmp`, (fake: FakeAdapter) => fake.externalWrite(UCARRIER, carrierText(upage("t1", "t2")))],
	] as const) {
		it(`U8 ${what} goes in between the second load's look at it and its read: the second load answers the page, not a locked one`, async () => {
			const fake = uvault();
			seed(fake, tmpName);
			const store = ustore(fake);
			const rename = fake.rename.bind(fake);
			const read = fake.read.bind(fake);
			const put = gate();
			const look = gate();
			let putting = false;
			let reading = false;
			fake.rename = async (from: string, to: string) => {
				if (!putting && from === tmpName && to === ULIVE) {
					putting = true;
					await put.promise;
				}
				return rename(from, to);
			};
			fake.read = async (path: string) => {
				if (putting && !reading && path === tmpName) {
					reading = true;
					await look.promise;
				}
				return read(path);
			};
			const first = store.load(UID);
			for (let i = 0; i < 200 && !putting; i++) await tick();
			expect(putting, "precondition: the first load is at its put-in").toBe(true);
			const second = store.load(UID);
			for (let i = 0; i < 200 && !reading; i++) await tick();
			expect(reading, "precondition: the second load saw the file and is reading it").toBe(true);
			put.release();
			const a = await first;
			look.release();
			const b = await second;
			expect(uids(a), "first load").toEqual(["t1", "t2"]);
			expect(b !== null && !b.damaged, "the second load is not locked").toBe(true);
			expect(uids(b), "second load").toEqual(["t1", "t2"]);
			expect(liveIds(fake), "live file").toEqual(["t1", "t2"]);
		});
	}

	it("U7 a board's cut save, read by its own open and by another board's at launch: both loads answer its page", async () => {
		const id = `${UID}.board`;
		const live = `${DIR}/${id}.json`;
		const fake = uvault();
		fake.externalWrite(`${live}.flush`, carrierText({ ...upage("b1", "b2"), pageId: id, surface: "canvas-board" }));
		const store = ustore(fake);
		const read = fake.read.bind(fake);
		const g = gate();
		let held = false;
		fake.read = async (path: string) => {
			if (!held && path === `${live}.flush`) {
				held = true;
				await g.promise;
			}
			return read(path);
		};
		const first = store.load(id);
		for (let i = 0; i < 200 && !held; i++) await tick();
		expect(held, "precondition: the first load is reading the cut save").toBe(true);
		const second = store.load(id);
		for (let i = 0; i < 20; i++) await tick();
		g.release();
		const [a, b] = await Promise.all([first, second]);
		expect(uids(a), "first load").toEqual(["b1", "b2"]);
		expect(uids(b), "second load").toEqual(["b1", "b2"]);
	});

	it("U5 the newest trash generation is not put in over a live file that landed while the trash was listed (rename overwrites)", async () => {
		const fake = uvault();
		fake.externalWrite(UTRASH, serializePage(upage("old")));
		const list = (fake as unknown as { list: (folder: string) => Promise<{ files: string[]; folders: string[] }> }).list;
		let landed = false;
		(fake as unknown as { list: typeof list }).list = async (folder: string) => {
			const answer = await list(folder);
			if (!landed && folder === `${DIR}/trash`) {
				landed = true;
				fake.externalWrite(ULIVE, serializePage(upage("n1", "n2")));
			}
			return answer;
		};
		const r = await ustore(fake).load(UID);
		expect(landed, "precondition: the live file landed while the trash was listed").toBe(true);
		expect(liveIds(fake), "the live file that landed stays").toEqual(["n1", "n2"]);
		expect(uids(r), "the load answers it").toEqual(["n1", "n2"]);
		expect(fake.files.has(UTRASH), "the trash generation stays in the trash").toBe(true);
	});
});
