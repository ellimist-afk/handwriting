import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("obsidian", () => ({
	normalizePath: (p: string) => p.replace(/\\/g, "/").replace(/\/+/g, "/"),
}));

import { PageStore, WRITE_RETRY_MS } from "./PageStore";
import { FakeAdapter } from "./FakeAdapter";
import { PageData, emptyPage, serializePage } from "../model/PageData";

// A save whose rename into place fails is retried; the retry must never write over the only whole copy of the page.

const LIVE = ".handwriting/p1.json";
const TMP = `${LIVE}.tmp`;

function pageWith(...strokeIds: string[]): PageData {
	const p = emptyPage("p1");
	p.surface = "inline";
	p.strokes = strokeIds.map((sid) => ({
		id: sid,
		tool: "pen",
		color: "#4b7bec",
		width: 2,
		points: [
			{ x: 0, y: 0, pressure: 0.5, t: 0 },
			{ x: 10, y: 0, pressure: 0.5, t: 8 },
		],
		bbox: { x: 0, y: 0, width: 10, height: 0 },
		createdAt: 0,
	})) as PageData["strokes"];
	return p;
}

/** The fake vault, plus a scratch write cut off half way (a kill, a crash or a full disk), and the bytes of every rename into the live name. */
class CutAdapter extends FakeAdapter {
	cutNextTmpWrite = false;
	renamedIn: string[] = [];
	/** `exists` answers false this many times for this path while it is there, as Obsidian's does on any error. */
	existsFalse: { path: string; times: number } | null = null;
	async exists(path: string): Promise<boolean> {
		if (this.existsFalse?.path === path && this.existsFalse.times > 0 && this.files.has(path)) {
			this.existsFalse.times--;
			return false;
		}
		return super.exists(path);
	}
	/** `stat` of this path throws this error, this many times. */
	statThrows: { path: string; times: number; err: unknown } | null = null;
	async stat(path: string): Promise<{ type?: "folder"; mtime: number; size?: number } | null> {
		if (this.statThrows?.path === path && this.statThrows.times > 0) {
			this.statThrows.times--;
			throw this.statThrows.err;
		}
		return super.stat(path);
	}
	/** `read` of this path throws this error, this many times. */
	readThrows: { path: string; times: number; err: unknown } | null = null;
	async read(path: string): Promise<string> {
		if (this.readThrows?.path === path && this.readThrows.times > 0) {
			this.readThrows.times--;
			throw this.readThrows.err;
		}
		return super.read(path);
	}
	async write(path: string, data: string): Promise<void> {
		if (this.cutNextTmpWrite && path.endsWith(".tmp")) {
			this.cutNextTmpWrite = false;
			this.writeAttempts++;
			this.files.set(path, data.slice(0, Math.floor(data.length / 2)));
			this.mtimes.set(path, ++this.clock);
			this.log.push(`write ${path} (cut)`);
			throw new Error("EIO injected: the write was cut half way");
		}
		return super.write(path, data);
	}
	async rename(from: string, to: string): Promise<void> {
		const bytes = this.files.get(from);
		await super.rename(from, to);
		if (to === LIVE && bytes !== undefined) this.renamedIn.push(bytes);
	}
}

const ids = (text: string | undefined): string[] => (JSON.parse(text ?? "null")?.strokes ?? []).map((s: { id: string }) => s.id);
const whole = (text: string): boolean => {
	try {
		JSON.parse(text);
		return true;
	} catch {
		return false;
	}
};

let fake: CutAdapter;
let store: PageStore;

beforeEach(async () => {
	vi.useFakeTimers();
	(globalThis as { window?: unknown }).window = globalThis;
	fake = new CutAdapter();
	fake.files.set(LIVE, serializePage(pageWith("a0")));
	fake.mtimes.set(LIVE, ++fake.clock);
	store = new PageStore({ vault: { adapter: fake } } as never, ".handwriting", () => 5_000_000);
	await store.load("p1");
});

/** The save of a0 a1 writes its scratch file whole, removes the old copy, and its rename into place throws once. */
async function failTheRename(times = 1): Promise<void> {
	fake.failRenameWhen = (from, to) => from === TMP && to === LIVE;
	fake.failRenameTimes = times;
	await store.saveNow("p1", pageWith("a0", "a1"));
	expect(fake.files.has(LIVE), "premise: the old copy is gone and no live file stands").toBe(false);
	expect(ids(fake.files.get(TMP)), "premise: the scratch file holds the failed save's page, whole").toEqual(["a0", "a1"]);
}

describe("a retried save never writes over the only whole copy of a page", () => {
	it("rename throws once, the retry's write is cut half way, the store stops: a new store opens the page whole, not locked", async () => {
		await failTheRename();
		fake.cutNextTmpWrite = true;
		await vi.advanceTimersByTimeAsync(WRITE_RETRY_MS + 10);
		expect(fake.cutNextTmpWrite, "premise: the retry reached a scratch write and it was cut").toBe(false);

		const fresh = new PageStore({ vault: { adapter: fake } } as never, ".handwriting", () => 6_000_000);
		const loaded = await fresh.load("p1");
		expect(loaded?.damaged ?? false, "blank and locked: the next open found only the cut scratch file").toBe(false);
		expect(fresh.unreadable.has("p1"), "the page is locked as unreadable").toBe(false);
		expect(ids(serializePage(loaded!.data)), "the page the failed save held").toEqual(["a0", "a1"]);
	});

	it("while no live file stands, the whole scratch file is not written over (the rename keeps failing)", async () => {
		await failTheRename(2);
		const mark = fake.log.length;
		const before = fake.files.get(TMP);
		await vi.advanceTimersByTimeAsync(WRITE_RETRY_MS + 10);
		expect(fake.log.slice(mark).filter((l) => l.startsWith(`write ${TMP}`)), "the retry wrote the scratch file while it was the only whole copy").toEqual([]);
		expect(fake.files.get(TMP), "the scratch file's bytes").toBe(before);
		expect(fake.files.has(LIVE)).toBe(false);
	});

	it("a scratch file whose own write was cut is never renamed in (the live file goes before the retry)", async () => {
		fake.cutNextTmpWrite = true;
		await store.saveNow("p1", pageWith("a0", "a1"));
		expect(whole(fake.files.get(TMP)!), "premise: a cut scratch file").toBe(false);
		fake.files.delete(LIVE);
		fake.mtimes.delete(LIVE);
		await vi.advanceTimersByTimeAsync(WRITE_RETRY_MS + 10);
		expect(fake.renamedIn.filter((t) => !whole(t)), "a cut scratch file was renamed into place").toEqual([]);
		expect(ids(fake.files.get(LIVE)), "the retry's own whole write lands").toEqual(["a0", "a1"]);
	});

	it("a scratch file cut short after this store's whole write is never renamed in", async () => {
		await failTheRename();
		const text = fake.files.get(TMP)!;
		fake.externalWrite(TMP, text.slice(0, Math.floor(text.length / 2)));
		await vi.advanceTimersByTimeAsync(WRITE_RETRY_MS + 10);
		expect(fake.renamedIn.filter((t) => !whole(t)), "a cut scratch file was renamed into place").toEqual([]);
		expect(ids(fake.files.get(LIVE)), "the retry's own whole write lands").toEqual(["a0", "a1"]);
	});

	it("this session's own bytes renamed in on the retry make no conflict copy and no notice", async () => {
		const kept: string[] = [];
		store.onConflict = (_id, path) => kept.push(path);
		await failTheRename();
		store.schedule("p1", pageWith("a0", "a1", "a2"));
		await vi.advanceTimersByTimeAsync(WRITE_RETRY_MS + 10);
		await store.flush();
		expect(ids(fake.files.get(LIVE)), "the newest page lands").toEqual(["a0", "a1", "a2"]);
		expect(kept, "a conflict notice for this session's own bytes").toEqual([]);
		expect([...fake.files.keys()].filter((k) => k !== LIVE), "a conflict copy or a stray file").toEqual([]);
	});

	it("the scratch file goes after the failed rename, with no live file: the retry and every later save still land", async () => {
		await failTheRename();
		fake.files.delete(TMP);
		fake.mtimes.delete(TMP);
		for (let i = 0; i < 6; i++) await vi.advanceTimersByTimeAsync(WRITE_RETRY_MS + 10);
		expect(ids(fake.files.get(LIVE)), "the retry never lands").toEqual(["a0", "a1"]);
		store.schedule("p1", pageWith("a0", "a1", "a2"));
		for (let i = 0; i < 6; i++) await vi.advanceTimersByTimeAsync(WRITE_RETRY_MS + 10);
		expect(ids(fake.files.get(LIVE)), "a later stroke's save never lands").toEqual(["a0", "a1", "a2"]);
		const fresh = new PageStore({ vault: { adapter: fake } } as never, ".handwriting", () => 6_000_000);
		const loaded = await fresh.load("p1");
		expect(ids(serializePage(loaded?.data ?? emptyPage("p1"))), "a new store opens the page blank").toEqual(["a0", "a1", "a2"]);
	});

	it("a new page's first save fails its rename, the retry's write throws: the pin stays provisional and a synced copy is used", async () => {
		const P2 = ".handwriting/p2.json";
		const s = new PageStore({ vault: { adapter: fake } } as never, ".handwriting", () => 5_000_000);
		fake.failRenameWhen = (from, to) => from === `${P2}.tmp` && to === P2;
		fake.failRenameTimes = 1;
		await s.saveNow("p2", { ...pageWith("b0"), pageId: "p2" });
		expect(fake.files.has(P2), "premise: the first save did not land").toBe(false);
		fake.failWriteTimes = 1;
		for (let i = 0; i < 3; i++) await vi.advanceTimersByTimeAsync(WRITE_RETRY_MS + 10);
		expect(fake.files.has(P2), "premise: the page landed by the second retry").toBe(true);
		expect.soft(s.provisional.has("p2"), "the blind first save's pin is no longer provisional").toBe(true);
		fake.externalWrite("handwriting/p2.json", serializePage({ ...pageWith("b0", "s1"), pageId: "p2" }));
		await s.saveNow("p2", { ...pageWith("b0", "b1"), pageId: "p2" });
		expect.soft(fake.files.has(P2), "fork: a second live sidecar stays beside the synced copy").toBe(false);
	});

	it("exists answers false for a whole scratch file that is there, and the retry's next write is cut: a new store opens the page whole, not locked", async () => {
		await failTheRename();
		fake.existsFalse = { path: TMP, times: 1 };
		fake.cutNextTmpWrite = true;
		await vi.advanceTimersByTimeAsync(WRITE_RETRY_MS + 10);
		expect(fake.cutNextTmpWrite, "premise: the retry reached a scratch write and it was cut").toBe(false);
		fake.existsFalse = null;

		const fresh = new PageStore({ vault: { adapter: fake } } as never, ".handwriting", () => 6_000_000);
		const loaded = await fresh.load("p1");
		expect(loaded?.damaged ?? false, "blank and locked: the whole scratch file was written over and cut").toBe(false);
		expect(fresh.unreadable.has("p1"), "the page is locked as unreadable").toBe(false);
		expect(ids(serializePage(loaded!.data)), "the page the failed save held").toEqual(["a0", "a1"]);
	});

	it("the scratch file is there and the look at it fails: that save fails, the file is not written over, and the next retry lands the page", async () => {
		await failTheRename();
		const before = fake.files.get(TMP);
		const busy = { path: TMP, times: 1, err: Object.assign(new Error("EBUSY injected stat"), { code: "EBUSY" }) };
		fake.statThrows = busy;
		const mark = fake.log.length;
		await vi.advanceTimersByTimeAsync(WRITE_RETRY_MS + 10);
		expect(busy.times, "premise: the failed look was met").toBe(0);
		expect(fake.log.slice(mark).filter((l) => l.startsWith(`write ${TMP}`)), "the scratch file was written over while it could not be looked at").toEqual([]);
		expect(fake.files.get(TMP), "the scratch file's bytes").toBe(before);
		expect(fake.files.has(LIVE), "premise: that save did not land").toBe(false);
		await vi.advanceTimersByTimeAsync(WRITE_RETRY_MS + 10);
		expect(ids(fake.files.get(LIVE)), "the next retry never lands").toEqual(["a0", "a1"]);
	});

	const notFound: [string, unknown][] = [
		["a not-found code", Object.assign(new Error("ENOENT injected stat"), { code: "ENOENT" })],
		["no code, as the phone's does", new Error("File does not exist")],
	];
	for (const [how, err] of notFound) {
		it(`the scratch file is gone and the look at it throws with ${how}: the retry lands`, async () => {
			await failTheRename();
			fake.files.delete(TMP);
			fake.mtimes.delete(TMP);
			fake.statThrows = { path: TMP, times: 99, err };
			await vi.advanceTimersByTimeAsync(WRITE_RETRY_MS + 10);
			expect(ids(fake.files.get(LIVE)), "the retry never lands").toEqual(["a0", "a1"]);
		});
	}

	it("a whole scratch file whose look fails with no code is still renamed in first: the retry's next write is cut, and a new store opens the page whole, not locked", async () => {
		await failTheRename();
		fake.statThrows = { path: TMP, times: 1, err: new Error("stat failed") };
		fake.cutNextTmpWrite = true;
		await vi.advanceTimersByTimeAsync(WRITE_RETRY_MS + 10);
		expect(fake.cutNextTmpWrite, "premise: the retry reached a scratch write and it was cut").toBe(false);

		const fresh = new PageStore({ vault: { adapter: fake } } as never, ".handwriting", () => 6_000_000);
		const loaded = await fresh.load("p1");
		expect(loaded?.damaged ?? false, "blank and locked: the whole scratch file was written over and cut").toBe(false);
		expect(fresh.unreadable.has("p1"), "the page is locked as unreadable").toBe(false);
		expect(ids(serializePage(loaded!.data)), "the page the failed save held").toEqual(["a0", "a1"]);
	});

	const failedReads: [string, boolean, unknown][] = [
		["after a look that fails with no code, a read that fails busy fails that save", true, Object.assign(new Error("EBUSY injected read"), { code: "EBUSY" })],
		["the scratch file is there, the look meets it and its read fails: that save fails", false, new Error("EIO injected read")],
	];
	for (const [what, lookFails, err] of failedReads) {
		it(`${what}, the file is not written over, and the next retry lands the page`, async () => {
			await failTheRename();
			const before = fake.files.get(TMP);
			if (lookFails) fake.statThrows = { path: TMP, times: 1, err: new Error("stat failed") };
			const read = { path: TMP, times: 1, err };
			fake.readThrows = read;
			const mark = fake.log.length;
			await vi.advanceTimersByTimeAsync(WRITE_RETRY_MS + 10);
			expect(read.times, "premise: the failed read was met").toBe(0);
			expect(fake.log.slice(mark).filter((l) => l.startsWith(`write ${TMP}`)), "the scratch file was written over while it could not be read").toEqual([]);
			expect(fake.files.get(TMP), "the scratch file's bytes").toBe(before);
			expect(fake.files.has(LIVE), "premise: that save did not land").toBe(false);
			await vi.advanceTimersByTimeAsync(WRITE_RETRY_MS + 10);
			expect(ids(fake.files.get(LIVE)), "the next retry never lands").toEqual(["a0", "a1"]);
		});
	}
});

/** Every adapter call, in order: the method and its path arguments. */
function logged(target: FakeAdapter, calls: string[]): FakeAdapter {
	return new Proxy(target, {
		get(t, k, r) {
			const v = Reflect.get(t, k, r) as unknown;
			if (typeof v !== "function") return v;
			return (...a: unknown[]) => {
				calls.push(k === "rename" ? `rename ${String(a[0])} -> ${String(a[1])}` : `${String(k)} ${String(a[0])}`);
				return (v as (...x: unknown[]) => unknown).apply(t, a);
			};
		},
	});
}

// The adapter calls of a save that meets no failed rename, as c8b56e51 makes them.
const PLAIN_LOADED: string[] = [
	"exists .handwriting/p1.json",
	"exists .handwriting",
	"mkdir .handwriting",
	"exists .handwriting/p1.json.tmp",
	"write .handwriting/p1.json.tmp",
	"exists .handwriting/p1.json",
	"stat .handwriting/p1.json",
	"exists .handwriting/p1.conflict-1001.json",
	"rename .handwriting/p1.json -> .handwriting/p1.conflict-1001.json",
	"read .handwriting/p1.conflict-1001.json",
	"remove .handwriting/p1.conflict-1001.json",
	"exists .handwriting/p1.json",
	"rename .handwriting/p1.json.tmp -> .handwriting/p1.json",
	"stat .handwriting/p1.json",
];
const PLAIN_NEW: string[] = [
	"exists .handwriting/p2.json",
	"exists handwriting/p2.json",
	"exists .handwriting",
	"mkdir .handwriting",
	"exists .handwriting/p2.json.tmp",
	"write .handwriting/p2.json.tmp",
	"exists .handwriting/p2.json",
	"exists .handwriting/p2.json",
	"rename .handwriting/p2.json.tmp -> .handwriting/p2.json",
	"stat .handwriting/p2.json",
];
const WRITE_THROWS: string[] = [
	"exists .handwriting/p1.json",
	"exists .handwriting",
	"mkdir .handwriting",
	"exists .handwriting/p1.json.tmp",
	"write .handwriting/p1.json.tmp",
	"exists .handwriting/p1.json",
	"exists .handwriting",
	"write .handwriting/p1.json.tmp",
	"exists .handwriting/p1.json",
	"stat .handwriting/p1.json",
	"exists .handwriting/p1.conflict-1001.json",
	"rename .handwriting/p1.json -> .handwriting/p1.conflict-1001.json",
	"read .handwriting/p1.conflict-1001.json",
	"remove .handwriting/p1.conflict-1001.json",
	"exists .handwriting/p1.json",
	"rename .handwriting/p1.json.tmp -> .handwriting/p1.json",
	"stat .handwriting/p1.json",
];

describe("a save that meets no failed rename makes the same adapter calls as before", () => {
	it("a loaded page saved once", async () => {
		const calls: string[] = [];
		const s = new PageStore({ vault: { adapter: logged(fake, calls) } } as never, ".handwriting", () => 5_000_000);
		await s.load("p1");
		calls.length = 0;
		await s.saveNow("p1", pageWith("a0", "a1"));
		expect(calls).toEqual(PLAIN_LOADED);
	});

	it("a page with no file yet saved once", async () => {
		const calls: string[] = [];
		const s = new PageStore({ vault: { adapter: logged(fake, calls) } } as never, ".handwriting", () => 5_000_000);
		await s.saveNow("p2", { ...pageWith("b0"), pageId: "p2" });
		expect(calls).toEqual(PLAIN_NEW);
	});

	it("a save whose scratch write throws, then its retry", async () => {
		const calls: string[] = [];
		const s = new PageStore({ vault: { adapter: logged(fake, calls) } } as never, ".handwriting", () => 5_000_000);
		await s.load("p1");
		calls.length = 0;
		fake.failWriteTimes = 1;
		await s.saveNow("p1", pageWith("a0", "a1"));
		await vi.advanceTimersByTimeAsync(WRITE_RETRY_MS + 10);
		expect(ids(fake.files.get(LIVE))).toEqual(["a0", "a1"]);
		expect(calls).toEqual(WRITE_THROWS);
	});
});
