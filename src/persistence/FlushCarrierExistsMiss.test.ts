import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeAdapter } from "./FakeAdapter";
import { PageStore, contentStamp } from "./PageStore";
import { PageData, emptyPage, parsePage, serializePage } from "../model/PageData";

// A flush carrier that is there, which `exists` answers false for (the vault's `exists` answers false on any error).

(globalThis as { window?: unknown }).window = globalThis;

const LIVE = ".handwriting/p1.json";
const CARRIER = `${LIVE}.flush`;
const TMP = `${LIVE}.tmp`;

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

class Disk extends FakeAdapter {
	/** From this call on (1 = every call), `exists` answers false for the path though the file is there. */
	missFrom = new Map<string, number>();
	/** `stat` throws for the path: with this code, or with none when it is "". */
	statThrows = new Map<string, string>();
	existsCalls: string[] = [];
	statCalls: string[] = [];
	override async exists(path: string): Promise<boolean> {
		this.existsCalls.push(path);
		const from = this.missFrom.get(path);
		if (from !== undefined && this.existsCalls.filter((p) => p === path).length >= from) return false;
		return super.exists(path);
	}
	override async stat(path: string): Promise<{ type?: "folder"; mtime: number; size?: number } | null> {
		this.statCalls.push(path);
		const code = this.statThrows.get(path);
		if (code !== undefined) throw Object.assign(new Error(`stat failed ${path}`), code === "" ? {} : { code });
		return super.stat(path);
	}
}

const A = serializePage(pageWith("a0"));
const CARRIED = `{"flushBase":${JSON.stringify(contentStamp(A))},"page":${serializePage(pageWith("a0", "b1"))}}`;
let disk: Disk;

const holding = (id: string): boolean => [...disk.files.values()].some((text) => pageIdsIn(text).includes(id));
const count = (calls: string[], path: string): number => calls.filter((p) => p === path).length;

function put(d: Disk, path: string, text: string): void {
	d.files.set(path, text);
	d.mtimes.set(path, ++d.clock);
}

// The last session: live page a0; its carrier, built on those bytes, holds a0 + b1. b1 is in no other file.
function lay(d: Disk): void {
	put(d, LIVE, A);
	put(d, CARRIER, CARRIED);
}

const open = (d: Disk): PageStore => new PageStore({ vault: { adapter: d } } as never, ".handwriting");

beforeEach(() => {
	disk = new Disk();
	vi.spyOn(console, "warn").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe("exists answers false for a carrier that is there", () => {
	it("after this session's flush and a landed save, the carrier's b1 is still in a file", async () => {
		lay(disk);
		disk.missFrom.set(CARRIER, 1);
		const store = open(disk);
		const loaded = await store.load("p1");
		disk.missFrom.clear();
		const opened = loaded?.data.strokes.map((s) => s.id) ?? [];
		store.schedule("p1", pageWith(...opened, "c1"));
		store.flushDispatch();
		await settle();
		await store.flushPage("p1");
		await settle();
		expect(idsIn(disk.files.get(LIVE)), "precondition: this session's save landed").toContain("c1");
		expect(holding("b1"), "the carrier's b1 is in no file").toBe(true);
		// The next launch, on the same disk.
		const after = new Disk();
		for (const [k, v] of disk.files) put(after, k, v);
		disk = after;
		await open(after).load("p1");
		expect(holding("b1"), "after the next launch's load, the carrier's b1 is in no file").toBe(true);
	});

	it("looked at once more and there: the load recovers the carrier's page, as when exists sees it", async () => {
		lay(disk);
		disk.missFrom.set(CARRIER, 1);
		const loaded = await open(disk).load("p1");
		expect(loaded?.damaged ?? false, "served locked").toBe(false);
		expect(loaded?.data.strokes.map((s) => s.id), "the load").toEqual(["a0", "b1"]);
		expect(idsIn(disk.files.get(LIVE)), "the live page").toEqual(["a0", "b1"]);
		expect(disk.files.has(CARRIER), "the carrier, after it is promoted").toBe(false);
	});

	it("looked at once more and that look fails: the load is served locked, and the carrier is kept and not written over", async () => {
		lay(disk);
		disk.missFrom.set(CARRIER, 1);
		disk.statThrows.set(CARRIER, "EBUSY");
		const store = open(disk);
		const loaded = await store.load("p1");
		expect(loaded?.damaged, "served as damaged").toBe(true);
		expect(loaded?.transient, "served as a read that threw").toBe(true);
		expect(loaded?.data.strokes ?? [], "strokes served").toEqual([]);
		store.schedule("p1", pageWith("c1"));
		store.flushDispatch();
		await settle();
		expect(disk.files.get(CARRIER), "the carrier").toBe(CARRIED);
		expect(idsIn(disk.files.get(LIVE)), "precondition: this session's save landed").toContain("c1");
	});

	it("seen at the load's look, missed inside the queued recovery, and that second look fails: served locked, carrier kept", async () => {
		lay(disk);
		disk.missFrom.set(CARRIER, 2);
		disk.statThrows.set(CARRIER, "EBUSY");
		const loaded = await open(disk).load("p1");
		expect(count(disk.existsCalls, CARRIER), "precondition: exists asked twice").toBe(2);
		expect(loaded?.damaged, "served as damaged").toBe(true);
		expect(loaded?.transient, "served as a read that threw").toBe(true);
		expect(loaded?.data.strokes ?? [], "strokes served").toEqual([]);
		expect(disk.files.get(CARRIER), "the carrier").toBe(CARRIED);
	});

	it("no live page, an interrupted save promoted, the carrier missed and its look fails: served locked, carrier kept", async () => {
		put(disk, TMP, A);
		put(disk, CARRIER, CARRIED);
		disk.missFrom.set(CARRIER, 1);
		disk.statThrows.set(CARRIER, "EBUSY");
		const loaded = await open(disk).load("p1");
		expect(idsIn(disk.files.get(LIVE)), "precondition: the interrupted save is promoted").toEqual(["a0"]);
		expect(loaded?.damaged, "served as damaged").toBe(true);
		expect(loaded?.transient, "served as a read that threw").toBe(true);
		expect(disk.files.get(CARRIER), "the carrier").toBe(CARRIED);
	});
});

describe("no carrier", () => {
	it("the look past exists finds none: the live page is served as before", async () => {
		put(disk, LIVE, A);
		const loaded = await open(disk).load("p1");
		expect(loaded?.damaged ?? false, "served locked").toBe(false);
		expect(loaded?.data.strokes.map((s) => s.id)).toEqual(["a0"]);
	});

	it("the look past exists fails with no code, the mobile host's not-found: the live page is served as before", async () => {
		put(disk, LIVE, A);
		disk.statThrows.set(CARRIER, "");
		const loaded = await open(disk).load("p1");
		expect(loaded?.damaged ?? false, "served locked").toBe(false);
		expect(loaded?.data.strokes.map((s) => s.id)).toEqual(["a0"]);
	});

	for (const [name, lay1] of [
		["a page with a live file", (d: Disk) => put(d, LIVE, A)],
		["a page with no file", (_d: Disk) => {}],
	] as Array<[string, (d: Disk) => void]>) {
		it(`${name}: the carrier's name costs one exists and at most one stat per load`, async () => {
			lay1(disk);
			await open(disk).load("p1");
			expect(count(disk.existsCalls, CARRIER), "exists on the carrier").toBe(1);
			expect(count(disk.statCalls, CARRIER), "stat on the carrier").toBeLessThanOrEqual(1);
			expect(disk.log.filter((l) => l.includes(CARRIER)), "writes, renames and removes at the carrier").toEqual([]);
		});
	}
});
