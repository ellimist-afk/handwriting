import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeAdapter } from "./FakeAdapter";
import { PageStore, contentStamp } from "./PageStore";
import { PageData, emptyPage, parsePage, serializePage } from "../model/PageData";

// Flush recovery never writes over a file that lands at the live name.

// A save's refused rename arms the retry timer on window.
(globalThis as { window?: unknown }).window = globalThis;

const LIVE = ".handwriting/p1.json";
const TMP = `${LIVE}.tmp`;
const CARRIER = `${LIVE}.flush`;

function pageWith(...ids: string[]): PageData {
	const p = emptyPage("p1");
	p.surface = "inline";
	p.strokes = ids.map((id) => ({
		id,
		tool: "pen",
		color: "#000000",
		width: 2,
		points: [
			{ x: 0, y: 0, pressure: 0.5, t: 0 },
			{ x: 10, y: 0, pressure: 0.5, t: 8 },
		],
		bbox: { x: 0, y: 0, width: 10, height: 0 },
		createdAt: 0,
	}));
	return p;
}

const idsIn = (text: string | undefined): string[] => (text === undefined ? [] : parsePage(text, "p1").data.strokes.map((s) => s.id));

// Stroke ids in a page file, or in the page a carrier holds.
function pageIdsIn(text: string): string[] {
	try {
		const raw = JSON.parse(text) as { page?: unknown } | null;
		if (raw && typeof raw === "object" && raw.page && typeof raw.page === "object") return idsIn(JSON.stringify(raw.page));
	} catch {
		return [];
	}
	return idsIn(text);
}

async function settle(): Promise<void> {
	for (let i = 0; i < 50; i++) await Promise.resolve();
}

// Obsidian's rename refuses a taken name; this one also lands a file, fails a call or stops the process at a chosen call.
class Disk extends FakeAdapter {
	calls: string[] = [];
	land: { when: (op: string, a: string, b?: string) => boolean; path: string; data: string } | null = null;
	/** Lands `landData` at the live name just before the call with this index in `calls`. */
	landAt: number | null = null;
	landData = "";
	fail: ((op: string, a: string, b?: string) => boolean) | null = null;
	kill: ((op: string, a: string, b?: string) => boolean) | null = null;
	snapshot: Map<string, string> | null = null;
	private at(op: string, a: string, b?: string): void {
		this.calls.push(b === undefined ? `${op} ${a}` : `${op} ${a} -> ${b}`);
		if (this.landAt === this.calls.length - 1) {
			this.externalWrite(LIVE, this.landData);
			this.landAt = null;
		}
		if (this.land?.when(op, a, b)) {
			this.externalWrite(this.land.path, this.land.data);
			this.land = null;
		}
		if (this.fail?.(op, a, b)) {
			this.fail = null;
			throw new Error("disk busy");
		}
		if (this.kill?.(op, a, b)) {
			this.kill = null;
			this.snapshot = new Map(this.files);
			throw new Error("process stopped");
		}
	}
	override async exists(path: string): Promise<boolean> {
		this.at("exists", path);
		return super.exists(path);
	}
	override async read(path: string): Promise<string> {
		this.at("read", path);
		return super.read(path);
	}
	override async stat(path: string): Promise<{ type?: "folder"; mtime: number; size?: number } | null> {
		this.at("stat", path);
		return super.stat(path);
	}
	override async write(path: string, data: string): Promise<void> {
		this.at("write", path);
		return super.write(path, data);
	}
	override async rename(from: string, to: string): Promise<void> {
		this.at("rename", from, to);
		if (this.files.has(to)) throw new Error("Destination file already exists!");
		return super.rename(from, to);
	}
	override async remove(path: string): Promise<void> {
		this.at("remove", path);
		return super.remove(path);
	}
}

// The call that puts the carrier's page at the live name, whichever verb it is.
const reachesLive = (op: string, a: string, b?: string): boolean => (op === "write" && a === LIVE) || (op === "rename" && b === LIVE);

// The rename in, failed with nothing at the live name.
const renameIn = (op: string, a: string, b?: string): boolean => op === "rename" && a === TMP && b === LIVE;

const NEWCOMER = serializePage(pageWith("x1"));
const A = serializePage(pageWith("a0"));

let disk: Disk;
let promoted: string[];
let keptAside: string[];
let conflicts: string[];

// Is there a file on disk, page or carrier, that holds every one of these stroke ids?
const holding = (...ids: string[]): boolean =>
	[...disk.files.values()].some((text) => {
		const got = pageIdsIn(text);
		return ids.every((id) => got.includes(id));
	});

// Calls that wrote or removed the live name.
const liveTouched = (): string[] => disk.calls.filter((c) => c === `write ${LIVE}` || c === `remove ${LIVE}`);

const flushConflicts = (): string[] => [...disk.files.keys()].filter((k) => k.includes(".flush-conflict-"));

function storeOn(d: Disk): PageStore {
	const store = new PageStore({ vault: { adapter: d } } as never, ".handwriting");
	store.onFlushPromoted = (_id, keptAs) => promoted.push(keptAs);
	store.onFlushKeptAside = (_id, keptAs) => keptAside.push(keptAs);
	store.onConflict = (_id, keptAs) => conflicts.push(keptAs);
	return store;
}

function carrierOver(base: string | null, page: PageData): string {
	return `{"flushBase":${JSON.stringify(base)},"page":${serializePage(page)}}`;
}

function put(d: FakeAdapter, path: string, text: string): void {
	d.files.set(path, text);
	d.mtimes.set(path, ++d.clock);
}

// The disk before a load: the carrier's page a0 + b1, over the live page A or over none.
function lay(d: FakeAdapter, live: boolean): void {
	if (live) put(d, LIVE, A);
	put(d, CARRIER, carrierOver(live ? contentStamp(A) : null, pageWith("a0", "b1")));
}

beforeEach(() => {
	disk = new Disk();
	promoted = [];
	keptAside = [];
	conflicts = [];
	vi.spyOn(console, "warn").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe("the fake disk refuses a taken name as Obsidian's adapters do", () => {
	it("control: a rename onto a taken name throws and leaves both files; onto a free name it moves", async () => {
		put(disk, "a.json", "A");
		put(disk, "b.json", "B");
		await expect(disk.rename("a.json", "b.json")).rejects.toThrow("Destination file already exists!");
		expect(disk.files.get("a.json")).toBe("A");
		expect(disk.files.get("b.json")).toBe("B");
		await disk.rename("a.json", "c.json");
		expect(disk.files.get("c.json")).toBe("A");
		expect(disk.files.has("a.json")).toBe(false);
	});
});

describe("flush recovery with no live file: a file that lands at the live name after the look", () => {
	it("keeps its bytes at the live name; the carrier's page is kept aside and named, with no promoted notice", async () => {
		lay(disk, false);
		disk.land = { when: reachesLive, path: LIVE, data: NEWCOMER };
		const store = storeOn(disk);
		await store.load("p1");
		expect(disk.land, "precondition: the file landed").toBeNull();
		expect(liveTouched(), "the recovery wrote or removed the live name").toEqual([]);
		expect(disk.files.get(LIVE), "the landed file was written over").toBe(NEWCOMER);
		expect(flushConflicts(), "the carrier's page was not kept aside").toHaveLength(1);
		expect(idsIn(disk.files.get(flushConflicts()[0]!))).toEqual(["a0", "b1"]);
		expect(keptAside, "the kept copy was not named").toEqual(flushConflicts());
		expect(disk.files.has(CARRIER), "the carrier outlived its kept copy").toBe(false);
		expect(disk.files.has(TMP)).toBe(false);
		expect(promoted).toEqual([]);
	});

	it("still has the landed bytes and the carrier's strokes on disk after this session's next save", async () => {
		lay(disk, false);
		disk.land = { when: reachesLive, path: LIVE, data: NEWCOMER };
		const store = storeOn(disk);
		await store.load("p1");
		await store.saveNow("p1", pageWith("c1"));
		expect([...disk.files.values()], "the landed bytes are gone after the next save").toContain(NEWCOMER);
		expect(holding("a0", "b1"), "the carrier's strokes are in no file after the next save").toBe(true);
		expect(idsIn(disk.files.get(LIVE))).toEqual(["c1"]);
	});

	it("control: nothing lands, the carrier's page is promoted to the live name and the carrier goes", async () => {
		lay(disk, false);
		const store = storeOn(disk);
		const loaded = await store.load("p1");
		expect(liveTouched(), "the recovery wrote or removed the live name").toEqual([]);
		expect(loaded?.data.strokes.map((s) => s.id)).toEqual(["a0", "b1"]);
		expect(idsIn(disk.files.get(LIVE))).toEqual(["a0", "b1"]);
		expect(disk.files.has(CARRIER)).toBe(false);
		expect(disk.files.has(TMP)).toBe(false);
		expect(keptAside).toEqual([]);
	});
});

describe("flush recovery over a live file: a file that lands at the live name after the move aside", () => {
	it("keeps its bytes at the live name; the carrier's page is kept aside and named, the moved-aside page stays, no promoted notice", async () => {
		lay(disk, true);
		disk.land = { when: reachesLive, path: LIVE, data: NEWCOMER };
		const store = storeOn(disk);
		await store.load("p1");
		expect(disk.land, "precondition: the file landed").toBeNull();
		expect(liveTouched(), "the recovery wrote or removed the live name").toEqual([]);
		expect(disk.files.get(LIVE), "the landed file was written over").toBe(NEWCOMER);
		expect([...disk.files.values()], "the page moved aside is gone").toContain(A);
		expect(flushConflicts(), "the carrier's page was not kept aside").toHaveLength(1);
		expect(idsIn(disk.files.get(flushConflicts()[0]!))).toEqual(["a0", "b1"]);
		expect(keptAside, "the kept copy was not named").toEqual(flushConflicts());
		expect(disk.files.has(CARRIER), "the carrier outlived its kept copy").toBe(false);
		expect(promoted).toEqual([]);
	});

	it("after this session's next save the landed bytes, the carrier's strokes and the moved-aside page are on disk, and the moved-aside page is not named", async () => {
		lay(disk, true);
		disk.land = { when: reachesLive, path: LIVE, data: NEWCOMER };
		const store = storeOn(disk);
		await store.load("p1");
		const aside = [...disk.files.keys()].filter((k) => k.includes(".superseded-"));
		await store.saveNow("p1", pageWith("a0", "c1"));
		expect([...disk.files.values()], "the landed bytes are gone after the next save").toContain(NEWCOMER);
		expect([...disk.files.values()], "the moved-aside page is gone after the next save").toContain(A);
		expect(holding("a0", "b1"), "the carrier's strokes are in no file after the next save").toBe(true);
		expect(aside, "precondition: one page moved aside").toHaveLength(1);
		expect(conflicts, "the page this load read was named as changed outside").not.toContain(aside[0]);
	});

	it("the rename in is the adapter's next call after the move aside", async () => {
		lay(disk, true);
		const store = storeOn(disk);
		await store.load("p1");
		const moved = disk.calls.findIndex((c) => c.startsWith(`rename ${LIVE} -> `) && c.includes(".superseded-"));
		expect(moved, "precondition: the live page was moved aside").toBeGreaterThanOrEqual(0);
		expect(disk.calls[moved + 1]).toBe(`rename ${TMP} -> ${LIVE}`);
	});

	it("control: nothing lands, the carrier's page is promoted, the old page kept and named as promoted", async () => {
		lay(disk, true);
		const store = storeOn(disk);
		const loaded = await store.load("p1");
		expect(liveTouched(), "the recovery wrote or removed the live name").toEqual([]);
		expect(loaded?.data.strokes.map((s) => s.id)).toEqual(["a0", "b1"]);
		expect(idsIn(disk.files.get(LIVE))).toEqual(["a0", "b1"]);
		const aside = [...disk.files.keys()].filter((k) => k.includes(".superseded-"));
		expect(aside).toHaveLength(1);
		expect(disk.files.get(aside[0]!)).toBe(A);
		expect(promoted).toEqual(aside);
		expect(disk.files.has(CARRIER)).toBe(false);
		expect(disk.files.has(TMP)).toBe(false);
	});
});

describe("a file landing before any call of the load, up to the rename in", () => {
	for (const live of [false, true]) {
		it(`${live ? "over a live file" : "with no live file"}: the landed bytes and the carrier's strokes stay on disk, and the live name is never written or removed`, async () => {
			const dry = new Disk();
			lay(dry, live);
			disk = dry;
			await storeOn(dry).load("p1");
			const last = dry.calls.indexOf(`rename ${TMP} -> ${LIVE}`);
			expect(last, "precondition: the dry run renames the tmp in").toBeGreaterThan(0);
			for (let k = 0; k <= last; k++) {
				disk = new Disk();
				lay(disk, live);
				disk.landAt = k;
				disk.landData = NEWCOMER;
				await storeOn(disk).load("p1");
				const at = `landed before call ${k} (${dry.calls[k]})`;
				expect(disk.landAt, `${at}: precondition`).toBeNull();
				expect([...disk.files.values()], `${at}: the landed bytes are gone`).toContain(NEWCOMER);
				expect(holding("a0", "b1"), `${at}: the carrier's strokes are in no file`).toBe(true);
				expect(liveTouched(), `${at}: the live name was written or removed`).toEqual([]);
			}
		});
	}
});

describe("a rename in that fails with nothing at the live name", () => {
	for (const live of [false, true]) {
		it(`${live ? "over a live file" : "with no live file"}: no promoted notice, nothing kept aside, and the next launch opens with the carrier's strokes`, async () => {
			lay(disk, live);
			disk.fail = renameIn;
			await storeOn(disk).load("p1");
			expect(disk.fail, "precondition: the rename in failed").toBeNull();
			expect(liveTouched(), "the recovery wrote or removed the live name").toEqual([]);
			expect(promoted).toEqual([]);
			expect(keptAside).toEqual([]);
			const after = new Disk();
			for (const [k, v] of disk.files) put(after, k, v);
			disk = after;
			const loaded = await storeOn(after).load("p1");
			expect(loaded?.data.strokes.map((s) => s.id), "the next launch").toEqual(["a0", "b1"]);
			expect(idsIn(after.files.get(LIVE)), "the live page").toEqual(["a0", "b1"]);
			if (live) expect([...after.files.values()], "the old page").toContain(A);
		});
	}
});

describe("a process stopped between the tmp write and the rename in", () => {
	it("leaves every page on disk, and the next launch opens with the carrier's strokes", async () => {
		const stops: Array<[string, (op: string, a: string, b?: string) => boolean]> = [
			["before the move aside", (op, a, b) => op === "rename" && a === LIVE && (b ?? "").includes(".superseded-")],
			["before the rename in", renameIn],
		];
		for (const [name, when] of stops) {
			disk = new Disk();
			lay(disk, true);
			disk.kill = when;
			await storeOn(disk).load("p1");
			expect(disk.snapshot, `${name}: the stop was not reached`).not.toBeNull();
			const after = new Disk();
			for (const [k, v] of disk.snapshot!) put(after, k, v);
			expect(after.files.has(TMP), `${name}: no tmp at the stop`).toBe(true);
			const loaded = await storeOn(after).load("p1");
			expect(loaded?.data.strokes.map((s) => s.id), `${name}: the next launch`).toEqual(["a0", "b1"]);
			expect([...after.files.values()], `${name}: the old page`).toContain(A);
			expect(idsIn(after.files.get(LIVE)), `${name}: the live page`).toEqual(["a0", "b1"]);
		}
	});
});

describe("this session's next background flush and save after a failed rename in", () => {
	for (const live of [false, true]) {
		for (const lands of [true, false]) {
			for (const flushFirst of [true, false]) {
				const road = `${live ? "over a live file" : "with no live file"}, ${lands ? "a file landed" : "nothing landed"}, ${flushFirst ? "flush then save" : "save then flush"}`;
				it(`${road}: one file holds every stroke of the carrier's page${lands ? " and one the landed bytes" : ""}`, async () => {
					lay(disk, live);
					if (lands) disk.land = { when: reachesLive, path: LIVE, data: NEWCOMER };
					else disk.fail = renameIn;
					const store = storeOn(disk);
					const loaded = await store.load("p1");
					expect(disk.land ?? disk.fail, "precondition: the rename in failed").toBeNull();
					const opened = loaded?.data.strokes.map((s) => s.id) ?? [];
					if (flushFirst) {
						store.schedule("p1", pageWith(...opened, "c1"));
						store.flushDispatch();
						await settle();
						await store.flushPage("p1");
					} else {
						await store.saveNow("p1", pageWith(...opened, "c1"));
						store.schedule("p1", pageWith(...opened, "c1", "d1"));
						store.flushDispatch();
						await settle();
						await store.flushPage("p1");
					}
					await settle();
					expect(idsIn(disk.files.get(LIVE)), "precondition: the session's save landed").toContain("c1");
					expect(holding("a0", "b1"), "the carrier's strokes are in no file").toBe(true);
					if (lands) expect([...disk.files.values()], "the landed bytes are gone").toContain(NEWCOMER);
				});
			}
		}
	}
});

// The files, page or carrier, that hold every one of these stroke ids.
const filesHolding = (...ids: string[]): string[] =>
	[...disk.files.entries()]
		.filter(([, text]) => {
			const got = pageIdsIn(text);
			return ids.every((id) => got.includes(id));
		})
		.map(([k]) => k);

describe("a .tmp already beside the page when flush recovery runs", () => {
	it("over a live file: an interrupted save's .tmp keeps its strokes through the load and the next save, and is named", async () => {
		lay(disk, true);
		put(disk, TMP, serializePage(pageWith("a0", "s9")));
		const store = storeOn(disk);
		const loaded = await store.load("p1");
		expect(loaded?.data.strokes.map((s) => s.id), "precondition: the carrier was promoted").toEqual(["a0", "b1"]);
		expect(filesHolding("s9"), "the interrupted save's strokes are in no file after the load").not.toEqual([]);
		await store.saveNow("p1", pageWith("a0", "b1", "c1"));
		const kept = filesHolding("s9");
		expect(kept, "the interrupted save's strokes are in no file after the next save").not.toEqual([]);
		expect(conflicts.filter((c) => kept.includes(c)), "the kept .tmp was not named").not.toEqual([]);
	});

	it("with no live file: a damaged .tmp keeps its bytes through the load", async () => {
		const damaged = '{"pageId":"p1","version":';
		lay(disk, false);
		put(disk, TMP, damaged);
		const loaded = await storeOn(disk).load("p1");
		expect(loaded?.data.strokes.map((s) => s.id), "precondition: the carrier was promoted").toEqual(["a0", "b1"]);
		expect([...disk.files.values()], "the damaged .tmp's bytes are gone after the load").toContain(damaged);
	});
});

describe("a refused rename in with a file at the live name: the carrier goes only after its page is kept", () => {
	for (const live of [false, true]) {
		it(`${live ? "over a live file" : "with no live file"}: a stop at the kept copy's rename finds the carrier still on disk`, async () => {
			lay(disk, live);
			disk.land = { when: reachesLive, path: LIVE, data: NEWCOMER };
			disk.kill = (op, a, b) => op === "rename" && a === TMP && (b ?? "").includes(".flush-conflict-");
			await storeOn(disk).load("p1");
			expect(disk.land, "precondition: the file landed").toBeNull();
			expect(disk.snapshot, "precondition: the stop was reached").not.toBeNull();
			expect(disk.snapshot!.has(CARRIER), "the carrier went before its page was kept").toBe(true);
			expect(disk.snapshot!.get(LIVE), "the landed file was written over").toBe(NEWCOMER);
		});
	}
});
