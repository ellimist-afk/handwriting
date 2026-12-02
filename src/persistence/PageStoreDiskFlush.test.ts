/** On desktop, every save path flushes a page's new copy to the device before its last other whole copy goes. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { promises as nodeFs } from "node:fs";
import { join } from "node:path";
import { Platform } from "obsidian";
import { PageStore, contentStamp } from "./PageStore";
import * as PageStoreWrite from "./PageStoreWrite";
import { FakeAdapter, gate } from "./FakeAdapter";
import { type PageData, emptyPage, parsePage, serializePage } from "../model/PageData";

/** The temp-file calls the real-file cell needs, declared here as narrowly as the others. */
declare module "node:fs" {
	export function mkdtempSync(prefix: string): string;
	export function rmSync(path: string, options: { recursive: true; force: true }): void;
	export function renameSync(from: string, to: string): void;
	export const promises: { open(path: string, flags: string): Promise<unknown> };
}

/** Nor any node:os typing to widen: the one call, typed where it is taken. */
async function osTmpdir(): Promise<string> {
	const os = (await import("node:os" as string)) as { tmpdir(): string };
	return os.tmpdir();
}

const g = globalThis as { window?: unknown; require?: unknown };
g.window ??= globalThis;

const DIR = ".handwriting";
const VAULT = "/vault-root";
const sidecar = (id: string): string => `${DIR}/${id}.json`;

function pageOf(id: string, ...labels: string[]): PageData {
	const p = emptyPage(id);
	p.surface = "inline";
	p.strokes = labels.map((l, i) => ({
		id: l,
		tool: "pen",
		color: "#4b7bec",
		width: 2.2,
		points: [
			{ x: i * 20, y: 0, pressure: 0.5, t: 0 },
			{ x: i * 20 + 10, y: 0, pressure: 0.5, t: 8 },
		],
	})) as PageData["strokes"];
	return p;
}

/** The desktop vault adapter's one extra: the absolute path of a vault path. */
class DesktopAdapter extends FakeAdapter {
	getFullPath(path: string): string {
		return `${VAULT}/${path}`;
	}
}

interface FsFaults {
	openThrows?: boolean;
	syncThrows?: boolean;
	/** While set, every sync waits on it before it returns. */
	syncGate?: Promise<void> | null;
}

/** One task later, after every microtask already queued: a message on a fresh channel, not a timer. */
function aTaskLater(): Promise<void> {
	return new Promise<void>((go) => {
		const channel = new MessageChannel();
		channel.port1.onmessage = () => {
			channel.port1.close();
			go();
		};
		channel.port2.postMessage(null);
	});
}

/** Node's fs as the flush uses it, logging open, sync and closed into the adapter's log; sync answers a task later. */
function fsFor(adapter: FakeAdapter, faults: FsFaults = {}) {
	const rel = (full: string): string => (full.startsWith(`${VAULT}/`) ? full.slice(VAULT.length + 1) : full);
	return {
		promises: {
			open: async (full: string, flags: string) => {
				const p = rel(full);
				adapter.log.push(`open ${p} ${flags}`);
				if (faults.openThrows) throw new Error(`EPERM injected open ${p}`);
				return {
					sync: async () => {
						await aTaskLater();
						if (faults.syncGate) await faults.syncGate;
						if (faults.syncThrows) throw new Error(`EIO injected sync ${p}`);
						adapter.log.push(`sync ${p}`);
					},
					close: async () => {
						adapter.log.push(`closed ${p}`);
					},
				};
			},
		},
	};
}

/** FakeAdapter whose every write, rename, remove and folder also lands in a real folder on disk. */
class RealDiskAdapter extends FakeAdapter {
	root: string;
	constructor(root: string) {
		super();
		this.root = root;
	}
	real(path: string): string {
		return join(this.root, path);
	}
	getFullPath(path: string): string {
		return this.real(path);
	}
	async write(path: string, data: string): Promise<void> {
		await super.write(path, data);
		writeFileSync(this.real(path), data);
	}
	async rename(from: string, to: string): Promise<void> {
		await super.rename(from, to);
		renameSync(this.real(from), this.real(to));
	}
	async remove(path: string): Promise<void> {
		await super.remove(path);
		rmSync(this.real(path), { recursive: true, force: true });
	}
	async mkdir(path: string): Promise<void> {
		await super.mkdir(path);
		mkdirSync(this.real(path), { recursive: true });
	}
	externalWrite(path: string, data: string): void {
		super.externalWrite(path, data);
		writeFileSync(this.real(path), data);
	}
}

/** Node's real fs for the flush, writing `open`, `sync` and `closed` into the adapter's log as each real call returns. */
function realFsLogged(adapter: RealDiskAdapter) {
	const rel = (full: string): string => full.slice(adapter.root.length + 1).replace(/\\/g, "/");
	return {
		promises: {
			open: async (full: string, flags: string) => {
				const p = rel(full);
				adapter.log.push(`open ${p} ${flags}`);
				const handle = (await nodeFs.open(full, flags)) as { sync(): Promise<void>; close(): Promise<void> };
				return {
					sync: async () => {
						await handle.sync();
						adapter.log.push(`sync ${p}`);
					},
					close: async () => {
						await handle.close();
						adapter.log.push(`closed ${p}`);
					},
				};
			},
		},
	};
}

function installRequire(fs: unknown): void {
	g.require = (mod: string) => (mod === "fs" ? fs : undefined);
}

function store(adapter: FakeAdapter): PageStore {
	return new PageStore({ vault: { adapter } } as never, DIR, () => 5000);
}

type Counts = { done: number; failed: number };

/** The two diagnostics numbers, read through the module's export. */
function countsOf(mod: unknown): Counts {
	const read = (mod as { pageFlushCounts?: () => Counts }).pageFlushCounts;
	expect(typeof read, "the page store exports no flush counts").toBe("function");
	return read!();
}
const counts = (): Counts => countsOf(PageStoreWrite);
/** The counts before a step, read without a claim. */
function countsBefore(mod: unknown = PageStoreWrite): Counts {
	return (mod as { pageFlushCounts?: () => Counts }).pageFlushCounts?.() ?? { done: 0, failed: 0 };
}

type Flush = (path: string) => Promise<void> | null;
function flushOf(s: PageStore): Flush {
	const f = (s as unknown as { flushToDisk?: Flush }).flushToDisk;
	expect(typeof f, "the page store has no flush to disk").toBe("function");
	return f!.bind(s);
}

/** The flush of `path` was opened "r+", synced and closed after its write, before the next rename or remove. */
function expectFlushedBeforeNextMove(log: string[], path: string, what: string): void {
	const w = log.indexOf(`write ${path}`);
	expect(w, `${what}: ${path} was never written (log ${JSON.stringify(log)})`).toBeGreaterThanOrEqual(0);
	const closed = log.indexOf(`closed ${path}`, w);
	expect(closed, `${what}: ${path} was not flushed to disk after its write (log ${JSON.stringify(log)})`).toBeGreaterThan(w);
	const steps = log.slice(w, closed + 1);
	expect(steps, `${what}: the flush did not open ${path} read-write`).toContain(`open ${path} r+`);
	expect(steps, `${what}: the flush did not sync ${path}`).toContain(`sync ${path}`);
	const next = log.findIndex((l, i) => i > w && (l.startsWith("rename ") || l.startsWith("remove ")));
	if (next >= 0) {
		expect(closed, `${what}: "${log[next]}" ran before ${path} was flushed (log ${JSON.stringify(log)})`).toBeLessThan(next);
	}
}

/** The path of the first write in the log whose path passes `match`. */
function writtenPath(log: string[], match: (path: string) => boolean): string {
	const line = log.find((l) => l.startsWith("write ") && match(l.slice("write ".length)));
	expect(line, `no matching write (log ${JSON.stringify(log)})`).toBeDefined();
	return line!.slice("write ".length);
}

beforeEach(() => {
	delete g.require;
});
afterEach(() => {
	delete g.require;
	(Platform as { isDesktopApp: boolean }).isDesktopApp = true;
	vi.restoreAllMocks();
});

describe("a save flushes the new file before the live file is moved or deleted", () => {
	it("the scratch file is opened read-write, synced and closed before the live file is moved aside", async () => {
		const fake = new DesktopAdapter();
		fake.dirs.add(DIR);
		fake.externalWrite(sidecar("X"), serializePage(pageOf("X", "base")));
		installRequire(fsFor(fake));
		const s = store(fake);
		await s.load("X");
		const before = countsBefore();

		await s.saveNow("X", pageOf("X", "base", "mine"));

		expect(fake.files.get(sidecar("X")), "premise: the save landed").toContain('"mine"');
		const moved = fake.log.findIndex((l) => l.startsWith(`rename ${sidecar("X")} -> `));
		expect(moved, "premise: the live file was moved aside").toBeGreaterThanOrEqual(0);
		expectFlushedBeforeNextMove(fake.log, `${sidecar("X")}.tmp`, "save");
		expect(counts()).toEqual({ done: before.done + 1, failed: before.failed });
	});
});

describe("the flush on a real file", () => {
	it("opens it read-write, leaves its bytes as they are and counts one flush done", async () => {
		const dir = mkdtempSync(join(await osTmpdir(), "page-flush-"));
		try {
			const name = "page.json";
			const bytes = serializePage(pageOf("R", "real"));
			writeFileSync(join(dir, name), bytes);
			const flags: string[] = [];
			installRequire({
				promises: {
					open: (full: string, f: string) => {
						flags.push(f);
						return nodeFs.open(full, f);
					},
				},
			});
			const fake = new (class extends FakeAdapter {
				getFullPath(path: string): string {
					return join(dir, path);
				}
			})();
			const s = store(fake);
			const before = countsBefore();

			const f = flushOf(s)(name);
			expect(f, "a desktop adapter with a full path got no flush").not.toBeNull();
			await f;

			// Soft, the real call first.
			expect.soft(counts(), "the flush on a real file did not count as done").toEqual({ done: before.done + 1, failed: before.failed });
			expect.soft(readFileSync(join(dir, name), "utf8"), "the flush changed the file's bytes").toBe(bytes);
			expect.soft(flags, "the flush did not open the file read-write").toEqual(["r+"]);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("a save on real files: the scratch file is synced on disk before the real rename, and the page lands whole", async () => {
		const root = mkdtempSync(join(await osTmpdir(), "page-save-"));
		try {
			const fake = new RealDiskAdapter(root);
			await fake.mkdir(DIR);
			fake.externalWrite(sidecar("W"), serializePage(pageOf("W", "base")));
			installRequire(realFsLogged(fake));
			const s = store(fake);
			await s.load("W");
			const before = countsBefore();

			await s.saveNow("W", pageOf("W", "base", "mine"));

			const onDisk = readFileSync(fake.real(sidecar("W")), "utf8");
			expect.soft(parsePage(onDisk, "W").data.strokes.map((k) => k.id), "the page on disk does not hold the save").toEqual(["base", "mine"]);
			expect.soft(existsSync(fake.real(`${sidecar("W")}.tmp`)), "the scratch file is still on disk").toBe(false);
			expectFlushedBeforeNextMove(fake.log, `${sidecar("W")}.tmp`, "save on real files");
			expect(counts(), "the real flush did not count as done").toEqual({ done: before.done + 1, failed: before.failed });
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
});

describe("every other path that replaces or deletes the last whole copy flushes the new copy first", () => {
	it("an id move: the new id's file is flushed before the old copy goes", async () => {
		const fake = new DesktopAdapter();
		fake.dirs.add(DIR);
		fake.refuseRenameOntoFile = true;
		fake.externalWrite(sidecar("old-id"), serializePage(pageOf("old-id", "mine")));
		installRequire(fsFor(fake));

		const out = await store(fake).keepAsideUnder("old-id", "new-id");

		expect(out.kind, "premise: the move ran").toBe("moved");
		expectFlushedBeforeNextMove(fake.log, `${DIR}/new-id+from-old-id.json.tmp`, "id move");
	});

	it("load, a carrier built on other bytes: the copy kept aside is flushed before the carrier is removed", async () => {
		const fake = new DesktopAdapter();
		fake.dirs.add(DIR);
		fake.externalWrite(sidecar("p1"), serializePage(pageOf("p1", "live")));
		fake.externalWrite(`${sidecar("p1")}.flush`, `{"flushBase":"some-other-stamp","page":${serializePage(pageOf("p1", "carried"))}}`);
		installRequire(fsFor(fake));
		vi.spyOn(console, "warn").mockImplementation(() => {});

		const r = await store(fake).load("p1");

		expect(r?.data.strokes[0]?.id, "premise: the live file stands").toBe("live");
		expect(fake.files.has(`${sidecar("p1")}.flush`), "premise: the carrier was removed").toBe(false);
		expectFlushedBeforeNextMove(fake.log, writtenPath(fake.log, (p) => p.includes(".flush-conflict-")), "carrier kept aside");
	});

	it("load, a carrier built on the live bytes: the promoted page is flushed before the carrier is removed", async () => {
		const fake = new DesktopAdapter();
		fake.dirs.add(DIR);
		const live = serializePage(pageOf("p1", "old"));
		fake.externalWrite(sidecar("p1"), live);
		fake.externalWrite(`${sidecar("p1")}.flush`, `{"flushBase":${JSON.stringify(contentStamp(live))},"page":${serializePage(pageOf("p1", "new"))}}`);
		installRequire(fsFor(fake));

		const r = await store(fake).load("p1");

		expect(r?.recovered, "premise: the carrier was promoted").toBe(true);
		expectFlushedBeforeNextMove(fake.log, `${sidecar("p1")}.tmp`, "carrier promoted");
	});

	it("delete a note with a carrier from an earlier session: its trash copy is flushed before the carrier goes", async () => {
		const fake = new DesktopAdapter();
		fake.dirs.add(DIR);
		fake.externalWrite(sidecar("X"), serializePage(pageOf("X", "base")));
		fake.externalWrite(`${sidecar("X")}.flush`, `{"flushBase":null,"page":${serializePage(pageOf("X", "base", "flushed"))}}`);
		installRequire(fsFor(fake));

		await store(fake).remove("X");

		const copy = writtenPath(fake.log, (p) => p.startsWith(`${DIR}/trash/`));
		expect(fake.files.get(copy), "premise: the carrier's page went to the trash").toContain('"flushed"');
		expectFlushedBeforeNextMove(fake.log, copy, "carrier to the trash");
	});

	it("delete a note with a queued page: its trash copy is flushed before the live file is moved", async () => {
		const fake = new DesktopAdapter();
		fake.dirs.add(DIR);
		fake.externalWrite(sidecar("X"), serializePage(pageOf("X", "base")));
		installRequire(fsFor(fake));
		const s = store(fake);
		await s.load("X");
		s.schedule("X", pageOf("X", "base", "queued"));

		await s.remove("X");

		const copy = writtenPath(fake.log, (p) => p.startsWith(`${DIR}/trash/`));
		expect(fake.files.get(copy), "premise: the queued page went to the trash").toContain('"queued"');
		expectFlushedBeforeNextMove(fake.log, copy, "queued page to the trash");
	});

	it("the wipe backup of a queued page that a failed save put back: flushed before the backup is handed back", async () => {
		const fake = new DesktopAdapter();
		fake.dirs.add(DIR);
		fake.externalWrite(sidecar("p1"), serializePage(pageOf("p1", "old")));
		installRequire(fsFor(fake));
		const s = store(fake);
		await s.load("p1");
		s.schedule("p1", pageOf("p1", "old", "newest"));
		const held = gate();
		fake.writeGate = held.promise;
		fake.failWriteTimes = 1;
		const attempts = fake.writeAttempts;
		const saving = s.writePending("p1");
		for (let i = 0; i < 2000 && fake.writeAttempts === attempts; i++) await Promise.resolve();
		expect(fake.writeAttempts, "premise: the save's write is held at the adapter").toBe(attempts + 1);

		const backup = s.preserve("p1");
		fake.writeGate = null;
		held.release();
		await saving;
		const to = await backup;
		const logAtReturn = [...fake.log];
		s.clearTimers("p1");

		expect(to, "premise: a backup was made").not.toBeNull();
		expect(fake.files.get(to!), "premise: the backup holds the queued page").toContain('"newest"');
		expectFlushedBeforeNextMove(logAtReturn, to!, "wipe backup of the queued page");
	});

	it("the wipe backup of the file on disk: flushed before the backup is handed back", async () => {
		const fake = new DesktopAdapter();
		fake.dirs.add(DIR);
		fake.externalWrite(sidecar("p1"), serializePage(pageOf("p1", "on-disk")));
		installRequire(fsFor(fake));
		const s = store(fake);
		await s.load("p1");

		const to = await s.preserve("p1");
		const logAtReturn = [...fake.log];

		expect(to, "premise: a backup was made").not.toBeNull();
		expect(fake.files.get(to!), "premise: the backup holds the file's page").toContain('"on-disk"');
		expectFlushedBeforeNextMove(logAtReturn, to!, "wipe backup of the file");
	});
});

describe("no full path, no Electron require, or not the desktop app: saves exactly as today", () => {
	/** A save, an id move and a delete with a carrier, on `adapter`; answers its call log. */
	async function scenario(adapter: FakeAdapter): Promise<string[]> {
		adapter.dirs.add(DIR);
		adapter.refuseRenameOntoFile = true;
		adapter.externalWrite(sidecar("X"), serializePage(pageOf("X", "base")));
		adapter.externalWrite(sidecar("old-id"), serializePage(pageOf("old-id", "moved")));
		adapter.externalWrite(sidecar("D"), serializePage(pageOf("D", "base")));
		adapter.externalWrite(`${sidecar("D")}.flush`, `{"flushBase":null,"page":${serializePage(pageOf("D", "base", "flushed"))}}`);
		const s = store(adapter);
		await s.load("X");
		await s.saveNow("X", pageOf("X", "base", "mine"));
		await s.keepAsideUnder("old-id", "new-id");
		await s.remove("D");
		return adapter.log;
	}

	it("each of the three: the same calls in the same order as with no flush at all, no fs call, no count", async () => {
		const today = await scenario(new FakeAdapter());
		expect(today.length, "premise: the scenario wrote, moved and removed").toBeGreaterThan(5);
		const variants: [string, () => FakeAdapter][] = [
			["no full path", () => {
				const a = new FakeAdapter();
				installRequire(fsFor(a));
				return a;
			}],
			["no Electron require", () => {
				delete g.require;
				return new DesktopAdapter();
			}],
			["not the desktop app", () => {
				(Platform as { isDesktopApp: boolean }).isDesktopApp = false;
				const a = new DesktopAdapter();
				installRequire(fsFor(a));
				return a;
			}],
		];
		for (const [what, make] of variants) {
			const adapter = make();
			const before = countsBefore();
			const log = await scenario(adapter);
			expect(log, `${what}: the saves did not run as they do today`).toEqual(today);
			expect(log.filter((l) => /^(open|sync|closed) /.test(l)), `${what}: fs was called`).toEqual([]);
			expect(counts(), `${what}: a flush was counted`).toEqual(before);
			expect(flushOf(store(adapter))(sidecar("X")), `${what}: the flush did not answer null at once`).toBeNull();
			delete g.require;
			(Platform as { isDesktopApp: boolean }).isDesktopApp = true;
		}
	});
});

describe("a flush that throws never fails the save", () => {
	it("open throws, then sync throws: each save lands whole, unannounced, counted failed, one console line in all", async () => {
		// A fresh module graph.
		vi.resetModules();
		const fresh = await import("./PageStore");
		const freshWrite = await import("./PageStoreWrite");
		const fake = new DesktopAdapter();
		fake.dirs.add(DIR);
		fake.externalWrite(sidecar("X"), serializePage(pageOf("X", "base")));
		const faults: FsFaults = { openThrows: true };
		installRequire(fsFor(fake, faults));
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		const s = new fresh.PageStore({ vault: { adapter: fake } } as never, DIR, () => 5000);
		const told: string[] = [];
		s.onWriteError = (id) => told.push(`error ${id}`);
		s.onConflict = (id) => told.push(`conflict ${id}`);
		await s.load("X");
		const before = countsBefore(freshWrite);

		await s.saveNow("X", pageOf("X", "base", "first"));
		expect(parsePage(fake.files.get(sidecar("X"))!, "X").data.strokes.map((t) => t.id), "open threw: the save did not land whole").toEqual(["base", "first"]);
		expect(countsOf(freshWrite), "open threw: not counted as failed").toEqual({ done: before.done, failed: before.failed + 1 });
		expect(warn, "open threw: not one console line at the first failure").toHaveBeenCalledTimes(1);

		faults.openThrows = false;
		faults.syncThrows = true;
		await s.saveNow("X", pageOf("X", "base", "first", "second"));
		expect(parsePage(fake.files.get(sidecar("X"))!, "X").data.strokes.map((t) => t.id), "sync threw: the save did not land whole").toEqual(["base", "first", "second"]);
		expect(countsOf(freshWrite), "sync threw: not counted as failed").toEqual({ done: before.done, failed: before.failed + 2 });
		expect(warn, "a console line at a later failure").toHaveBeenCalledTimes(1);
		expect(s.pending.has("X"), "a save was put back in the queue").toBe(false);
		expect(told, "the user was told something").toEqual([]);
	});

	it("the full path throws: a save, an id move and a delete with a carrier each land whole, unannounced, counted failed, with no fs call", async () => {
		/** A desktop adapter whose full path throws. */
		class ThrowingPathAdapter extends FakeAdapter {
			getFullPath(path: string): string {
				throw new Error(`injected getFullPath ${path}`);
			}
		}
		/** The three paths on `adapter`; answers the files left, what was told and the count steps. */
		async function run(adapter: FakeAdapter) {
			adapter.dirs.add(DIR);
			adapter.refuseRenameOntoFile = true;
			adapter.externalWrite(sidecar("X"), serializePage(pageOf("X", "base")));
			adapter.externalWrite(sidecar("old-id"), serializePage(pageOf("old-id", "moved")));
			adapter.externalWrite(sidecar("D"), serializePage(pageOf("D", "base")));
			adapter.externalWrite(`${sidecar("D")}.flush`, `{"flushBase":null,"page":${serializePage(pageOf("D", "base", "flushed"))}}`);
			installRequire(fsFor(adapter));
			const s = store(adapter);
			const told: string[] = [];
			s.onWriteError = (id) => told.push(`error ${id}`);
			s.onConflict = (id) => told.push(`conflict ${id}`);
			await s.load("X");
			const before = countsBefore();
			let threw = "";
			try {
				await s.saveNow("X", pageOf("X", "base", "mine"));
				await s.keepAsideUnder("old-id", "new-id");
				await s.remove("D");
			} catch (err) {
				threw = String(err);
			}
			const after = countsBefore();
			return {
				threw,
				files: [...adapter.files.entries()].sort(([a], [b]) => a.localeCompare(b)),
				told,
				pending: s.pending.has("X"),
				done: after.done - before.done,
				failed: after.failed - before.failed,
				fsCalls: adapter.log.filter((l) => /^(open|sync|closed) /.test(l)),
			};
		}
		const flushed = await run(new DesktopAdapter());
		expect([flushed.threw, flushed.failed], "premise: with a full path nothing threw or failed").toEqual(["", 0]);
		expect(flushed.done, "premise: with a full path the save, the move and the delete each flushed").toBeGreaterThanOrEqual(3);
		vi.spyOn(console, "warn").mockImplementation(() => {});

		const thrown = await run(new ThrowingPathAdapter());
		expect(thrown.threw, "the full path threw: the throw reached the caller").toBe("");
		expect(thrown.files, "the full path threw: the files are not what a flushed run leaves").toEqual(flushed.files);
		expect([thrown.done, thrown.failed], "the full path threw: each flush not counted failed").toEqual([0, flushed.done]);
		expect(thrown.fsCalls, "the full path threw: fs was called").toEqual([]);
		expect([flushed.told, flushed.pending], "premise: with a full path nobody was told and nothing was put back").toEqual([[], false]);
		expect([thrown.told, thrown.pending], "the full path threw: the user was told something or a save was put back").toEqual([[], false]);
	});
});
