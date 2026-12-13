import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeAdapter } from "./FakeAdapter";
import { PageStore, contentStamp } from "./PageStore";
import { PageData, emptyPage, parsePage, serializePage } from "../model/PageData";

// A failed step inside flush recovery, then this session's next background flush and save.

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
	fail: ((op: string, a: string, b?: string) => boolean) | null = null;
	private at(op: string, a: string, b?: string): void {
		if (this.fail?.(op, a, b)) {
			this.fail = null;
			throw new Error("disk busy");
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

const A = serializePage(pageWith("a0"));
let disk: Disk;
let errors: string[];

const holding = (id: string): boolean => [...disk.files.values()].some((text) => pageIdsIn(text).includes(id));

// Each step that can throw inside the queued recovery, made fresh per cell: it throws once, "disk busy".
const steps: Array<[string, () => (op: string, a: string, b?: string) => boolean]> = [
	["the carrier's read is busy", () => (op, a) => op === "read" && a === CARRIER],
	["the move aside of the live page is busy", () => (op, a, b) => op === "rename" && a === LIVE && (b ?? "").includes(".superseded-")],
	[
		"the second read of the live page is busy",
		() => {
			let reads = 0;
			return (op, a) => op === "read" && a === LIVE && ++reads === 2;
		},
	],
	["the .tmp write is busy", () => (op, a) => op === "write" && a === TMP],
];

function put(d: FakeAdapter, path: string, text: string): void {
	d.files.set(path, text);
	d.mtimes.set(path, ++d.clock);
}

// The last session: live page a0; its carrier, built on those bytes, holds a0 + b1. b1 is in no other file.
function lay(d: FakeAdapter): void {
	put(d, LIVE, A);
	put(d, CARRIER, `{"flushBase":${JSON.stringify(contentStamp(A))},"page":${serializePage(pageWith("a0", "b1"))}}`);
}

beforeEach(() => {
	disk = new Disk();
	errors = [];
	vi.spyOn(console, "warn").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
		errors.push(String(args[0]));
	});
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe("flush recovery with a failed step, then this session draws and is put away", () => {
	it("control: no failed step, the carrier's b1 is promoted to the live name", async () => {
		lay(disk);
		const loaded = await new PageStore({ vault: { adapter: disk } } as never, ".handwriting").load("p1");
		expect(loaded?.data.strokes.map((s) => s.id)).toEqual(["a0", "b1"]);
		expect(idsIn(disk.files.get(LIVE))).toEqual(["a0", "b1"]);
	});

	for (const [name, when] of steps) {
		it(`${name}: after this session's flush and save, some file still holds the carrier's b1`, async () => {
			lay(disk);
			disk.fail = when();
			const store = new PageStore({ vault: { adapter: disk } } as never, ".handwriting");
			const loaded = await store.load("p1");
			expect(disk.fail, "precondition: the step failed").toBeNull();
			expect(errors, "precondition: recovery failed").toContain("[handwriting] background flush recovery failed");
			expect(holding("b1"), "precondition: b1 on disk after the load").toBe(true);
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
			await new PageStore({ vault: { adapter: after } } as never, ".handwriting").load("p1");
			expect(holding("b1"), "after the next launch's load, the carrier's b1 is in no file").toBe(true);
		});
	}
});

describe("flush recovery with a failed step: the load ends as a read that threw", () => {
	for (const [name, when] of steps) {
		it(`${name}: the page is served locked, damaged and transient, with no strokes`, async () => {
			lay(disk);
			disk.fail = when();
			const loaded = await new PageStore({ vault: { adapter: disk } } as never, ".handwriting").load("p1");
			expect(disk.fail, "precondition: the step failed").toBeNull();
			expect(loaded?.damaged, "served as damaged").toBe(true);
			expect(loaded?.transient, "served as a read that threw").toBe(true);
			expect(loaded?.data.strokes ?? [], "strokes served").toEqual([]);
		});

		it(`${name}: the next load with no failed step serves the carrier's b1`, async () => {
			lay(disk);
			disk.fail = when();
			const store = new PageStore({ vault: { adapter: disk } } as never, ".handwriting");
			await store.load("p1");
			expect(disk.fail, "precondition: the step failed").toBeNull();
			const again = await store.load("p1");
			expect(again?.damaged ?? false, "the next load is not locked").toBe(false);
			expect(again?.data.strokes.map((s) => s.id), "the next load").toEqual(["a0", "b1"]);
		});
	}
});

describe("a failed step after the .tmp is written", () => {
	it("the move aside of the live page is busy: the .tmp is not this session's, so its next save keeps it as a copy", async () => {
		lay(disk);
		disk.fail = (op, a, b) => op === "rename" && a === LIVE && (b ?? "").includes(".superseded-");
		const store = new PageStore({ vault: { adapter: disk } } as never, ".handwriting");
		await store.load("p1");
		expect(disk.fail, "precondition: the step failed").toBeNull();
		expect(pageIdsIn(disk.files.get(TMP) ?? ""), "precondition: the .tmp holds the carrier's page").toEqual(["a0", "b1"]);
		await store.saveNow("p1", pageWith("c1"));
		expect(idsIn(disk.files.get(LIVE)), "precondition: this session's save landed").toContain("c1");
		const besides = [...disk.files.entries()].filter(([k, text]) => k !== CARRIER && pageIdsIn(text).includes("b1")).map(([k]) => k);
		expect(besides, "a file besides the carrier holding b1").not.toEqual([]);
	});
});

describe("the step after the .tmp write fails on loads in a row", () => {
	it("the move aside of the live page is busy on three loads in a row: no conflict copy, and one .tmp holds the carrier's page", async () => {
		lay(disk);
		const store = new PageStore({ vault: { adapter: disk } } as never, ".handwriting");
		for (let i = 1; i <= 3; i++) {
			disk.fail = (op, a, b) => op === "rename" && a === LIVE && (b ?? "").includes(".superseded-");
			const loaded = await store.load("p1");
			expect(disk.fail, `precondition: load ${i}: the step failed`).toBeNull();
			expect(loaded?.damaged, `precondition: load ${i} is served locked`).toBe(true);
		}
		expect([...disk.files.keys()].filter((k) => k.includes(".conflict")), "conflict copies").toEqual([]);
		expect(store.pendingConflict.get("p1") ?? [], "copies owed a notice").toEqual([]);
		expect([...disk.files.keys()].filter((k) => k.endsWith(".tmp")), "the .tmp files").toEqual([TMP]);
		expect(pageIdsIn(disk.files.get(TMP) ?? ""), "the .tmp").toEqual(["a0", "b1"]);
		expect(pageIdsIn(disk.files.get(CARRIER) ?? ""), "the carrier").toEqual(["a0", "b1"]);
	});

	it("a .tmp with other bytes is still kept as a copy before the name is reused", async () => {
		lay(disk);
		put(disk, TMP, serializePage(pageWith("x9")));
		const store = new PageStore({ vault: { adapter: disk } } as never, ".handwriting");
		const loaded = await store.load("p1");
		expect(loaded?.data.strokes.map((s) => s.id), "precondition: the carrier's page is promoted").toEqual(["a0", "b1"]);
		const kept = [...disk.files.entries()].filter(([k]) => k.includes(".conflict")).map(([, text]) => pageIdsIn(text));
		expect(kept, "the other .tmp, kept as a copy").toEqual([["x9"]]);
		expect(store.pendingConflict.get("p1")?.length ?? 0, "copies owed a notice").toBe(1);
	});
});
