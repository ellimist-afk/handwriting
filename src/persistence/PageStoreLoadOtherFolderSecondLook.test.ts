/** A page's ink file in another folder than the one the load looked at, which `exists` answers false for. */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("obsidian", () => ({
	normalizePath: (p: string) => p.replace(/\\/g, "/").replace(/\/+/g, "/"),
}));

import { PageStore, WRITE_RETRY_MS } from "./PageStore";
import { FakeAdapter } from "./FakeAdapter";
import { PageData, emptyPage } from "../model/PageData";

const X = "x1";

function pageOf(id: string, ...labels: string[]): PageData {
	const p = emptyPage(id);
	p.surface = "inline";
	p.strokes = labels.map((label) => ({
		id: label,
		tool: "pen",
		color: "#4b7bec",
		width: 2.2,
		points: [
			{ x: 0, y: 0, pressure: 0.5, t: 0 },
			{ x: 10, y: 0, pressure: 0.5, t: 8 },
		],
		bbox: { x: 0, y: 0, width: 10, height: 0 },
		createdAt: 0,
	}));
	return p;
}

/** How the look at one file fails: "access-only", `exists` false while `stat` and `read` work; "unseen", `stat` rejects EACCES too. */
type Fault = "access-only" | "unseen";

/** The in-memory vault, with a trash listing and looks that fail as the host's do; every adapter call is logged in order. */
function disk() {
	const adapter = new FakeAdapter() as FakeAdapter & {
		list(folder: string): Promise<{ files: string[]; folders: string[] }>;
	};
	const looks: string[] = [];
	const faults = new Map<string, Fault>();
	const inFolder = (folder: string) =>
		[...adapter.files.keys()].filter((p) => p.startsWith(folder + "/") && !p.slice(folder.length + 1).includes("/"));
	adapter.list = async (folder: string) => {
		looks.push(`list ${folder}`);
		const files = inFolder(folder);
		if (files.length === 0 && !adapter.dirs.has(folder)) {
			throw Object.assign(new Error(`ENOENT: no such file or directory, scandir '${folder}'`), { code: "ENOENT" });
		}
		return { files, folders: [] };
	};
	const exists = adapter.exists.bind(adapter);
	const stat = adapter.stat.bind(adapter);
	adapter.exists = async (p: string) => {
		looks.push(`exists ${p}`);
		if (faults.has(p)) return false;
		return (await exists(p)) || inFolder(p).length > 0;
	};
	adapter.stat = async (p: string) => {
		looks.push(`stat ${p}`);
		if (faults.get(p) === "unseen") throw Object.assign(new Error(`EACCES: permission denied, stat '${p}'`), { code: "EACCES" });
		return stat(p);
	};
	const logged = adapter as unknown as Record<string, (...args: string[]) => Promise<unknown>>;
	for (const name of ["read", "write", "rename", "remove", "mkdir"]) {
		const call = logged[name]!.bind(adapter);
		logged[name] = async (...args: string[]) => {
			looks.push(name === "rename" ? `rename ${args[0]} -> ${args[1]}` : `${name} ${args[0]}`);
			return call(...args);
		};
	}
	return {
		adapter,
		looks,
		fault: (path: string, kind: Fault) => faults.set(path, kind),
		heal: (path: string) => faults.delete(path),
	};
}

type Disk = ReturnType<typeof disk>;

let clock = 5_000_000;
beforeEach(() => {
	vi.useFakeTimers();
	(globalThis as { window?: unknown }).window = globalThis;
	clock = 5_000_000;
});

function store(d: Disk, folder: string) {
	return new PageStore({ vault: { adapter: d.adapter } } as never, folder, () => clock);
}

/** The store's announcements, as the views would get them. */
function announced(s: PageStore) {
	const said = { promoted: [] as string[], keptAside: [] as string[], restored: [] as string[], conflicts: [] as string[] };
	s.onFlushPromoted = (_id, keptAs) => said.promoted.push(keptAs);
	s.onFlushKeptAside = (_id, keptAs) => said.keptAside.push(keptAs);
	s.onInkTrashRestored = (_id, restoredTo) => said.restored.push(restoredTo);
	s.onConflict = (_id, keptAs) => said.conflicts.push(keptAs);
	return said;
}

const NOTHING_SAID = { promoted: [], keptAside: [], restored: [], conflicts: [] };
const ids = (page: { data: PageData } | null | undefined) => page?.data.strokes.map((x) => x.id);
const strokesIn = (d: Disk, path: string) =>
	(JSON.parse(d.adapter.files.get(path) ?? "null") as PageData | null)?.strokes.map((x) => x.id);
const at = (folder: string, id = X) => `${folder}/${id}.json`;
const vaultFiles = (d: Disk) => [...d.adapter.files.keys()].sort();
/** Every logged write, rename or remove that names `path` or its `.tmp`. */
const touching = (d: Disk, path: string) =>
	d.adapter.log.filter((l) => l.split(" ").some((token) => token === path || token === `${path}.tmp`));

/** Configured folder, and the other folder that holds the ink: each well-known folder, and a custom configured one. */
const CASES: Array<[string, string]> = [
	[".handwriting", "handwriting"],
	["handwriting", ".handwriting"],
	["Ink", ".handwriting"],
	["Ink", "handwriting"],
];
const FOLDERS = [".handwriting", "handwriting", "Ink"];

/** The live ink (s1, s2) in `other` only, which `exists` misses and `stat` and `read` meet. */
function inkElsewhere(d: Disk, other: string) {
	const live = at(other);
	const liveText = JSON.stringify(pageOf(X, "s1", "s2"));
	d.adapter.files.set(live, liveText);
	d.adapter.mtimes.set(live, 42);
	d.fault(live, "access-only");
	return { live, liveText };
}

/** An older generation (s0) of the page in the configured folder's trash, put there by a delete. */
async function trashGeneration(d: Disk, configured: string): Promise<string> {
	d.adapter.files.set(at(configured), JSON.stringify(pageOf(X, "s0")));
	d.adapter.mtimes.set(at(configured), 40);
	const first = store(d, configured);
	await first.load(X);
	await first.remove(X);
	const trash = [...d.adapter.files.keys()].filter((p) => p.startsWith(`${configured}/trash/${X}-`));
	expect(trash, "precondition: the delete moved the ink file to the configured folder's trash").toHaveLength(1);
	clock += 1000;
	return trash[0]!;
}

describe("a page whose ink is only in another folder, which `exists` misses and `stat` meets", () => {
	it.each(CASES)("configured %s, ink in %s: the page loads whole and is not marked missing", async (configured, other) => {
		const d = disk();
		const a = inkElsewhere(d, other);
		const s = store(d, configured);
		const said = announced(s);
		const got = await s.load(X);
		expect(got?.damaged ?? false, "the page was locked").toBe(false);
		expect(ids(got), "the page served is not the other folder's ink").toEqual(["s1", "s2"]);
		expect(s.observedMissing.has(X), "the page was marked missing").toBe(false);
		expect(s.knownMtime.get(X), "the baseline is not the mtime of the file read").toBe(42);
		expect(d.adapter.files.get(a.live), "the other folder's ink file changed").toBe(a.liveText);
		expect(said, "something was restored, promoted or kept aside").toEqual(NOTHING_SAID);
	});

	it.each(CASES)("configured %s, ink in %s: with the fault cleared, the next save lands in that file", async (configured, other) => {
		const d = disk();
		const a = inkElsewhere(d, other);
		const s = store(d, configured);
		const said = announced(s);
		await s.load(X);
		d.heal(a.live);
		await s.saveNow(X, pageOf(X, "s1", "s2", "s3"));
		expect(strokesIn(d, a.live), "the save did not land in the other folder's file").toEqual(["s1", "s2", "s3"]);
		expect(vaultFiles(d), "the save began a second ink file or kept a conflict copy").toEqual([a.live]);
		expect(said.conflicts, "the save took the file it was read from for another device's").toEqual([]);
	});

	it.each(CASES)("configured %s, ink in %s: with the fault still on, the next save starts no file in the configured folder", async (configured, other) => {
		const d = disk();
		// The hosts refuse a rename onto a file that is there; the fake does too here.
		d.adapter.refuseRenameOntoFile = true;
		const a = inkElsewhere(d, other);
		const s = store(d, configured);
		await s.load(X);
		await s.saveNow(X, pageOf(X, "s1", "s2", "s3"));
		expect(touching(d, at(configured)), "the save wrote toward the configured folder").toEqual([]);
		expect(d.adapter.files.has(at(configured)), "the save began a second ink file in the configured folder").toBe(false);
		expect(d.adapter.files.get(a.live), "the other folder's ink file changed while `exists` missed it").toBe(a.liveText);
		d.heal(a.live);
		await vi.advanceTimersByTimeAsync(WRITE_RETRY_MS);
		for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(100);
		expect(strokesIn(d, a.live), "the retried save did not land in the other folder's file").toEqual(["s1", "s2", "s3"]);
		expect(touching(d, at(configured)), "the retried save wrote toward the configured folder").toEqual([]);
		expect(vaultFiles(d), "the retried save left a second ink file or a conflict copy").toEqual([a.live]);
	});

	it.each(CASES)("configured %s, ink in %s: an interrupted save beside the configured path is not promoted", async (configured, other) => {
		const d = disk();
		const a = inkElsewhere(d, other);
		const tmp = `${at(configured)}.tmp`;
		const tmpText = JSON.stringify(pageOf(X, "s1"));
		d.adapter.files.set(tmp, tmpText);
		const got = await store(d, configured).load(X);
		expect(ids(got), "the page served is not the other folder's ink").toEqual(["s1", "s2"]);
		expect(d.adapter.files.has(at(configured)), "the interrupted save became a live file in the configured folder").toBe(false);
		expect(d.adapter.files.get(tmp), "the interrupted save was moved").toBe(tmpText);
		expect(d.adapter.files.get(a.live), "the other folder's ink file changed").toBe(a.liveText);
	});

	it.each(CASES)("configured %s, ink in %s: an older interrupted save beside that file is not moved over it", async (configured, other) => {
		const d = disk();
		const a = inkElsewhere(d, other);
		const tmp = `${a.live}.tmp`;
		const tmpText = JSON.stringify(pageOf(X, "s1"));
		d.adapter.files.set(tmp, tmpText);
		d.adapter.mtimes.set(tmp, 41);
		const got = await store(d, configured).load(X);
		expect(ids(got), "the page served is not the other folder's ink").toEqual(["s1", "s2"]);
		expect(d.adapter.files.get(a.live), "the older interrupted save was moved over the other folder's ink file").toBe(a.liveText);
		expect(d.adapter.files.get(tmp), "the older interrupted save was moved").toBe(tmpText);
		expect(d.adapter.files.has(at(configured)), "a live file was made in the configured folder").toBe(false);
	});

	it.each(CASES)("configured %s, ink in %s: a flush carrier beside the configured path is not promoted", async (configured, other) => {
		const d = disk();
		const a = inkElsewhere(d, other);
		const carrier = `${at(configured)}.flush`;
		const carrierText = JSON.stringify({ flushBase: null, flushInFlight: [], page: pageOf(X, "s1") });
		d.adapter.files.set(carrier, carrierText);
		d.adapter.mtimes.set(carrier, 43);
		const s = store(d, configured);
		const said = announced(s);
		const got = await s.load(X);
		expect(ids(got), "the page served is not the other folder's ink").toEqual(["s1", "s2"]);
		expect(d.adapter.files.has(at(configured)), "the carrier became a live file in the configured folder").toBe(false);
		expect(d.adapter.files.get(carrier), "the carrier was moved").toBe(carrierText);
		expect(said.promoted, "a carrier was promoted").toEqual([]);
	});

	it.each(CASES)("configured %s, ink in %s: an older generation in the configured folder's trash is not restored", async (configured, other) => {
		const d = disk();
		const trash = await trashGeneration(d, configured);
		const a = inkElsewhere(d, other);
		const s = store(d, configured);
		const said = announced(s);
		const got = await s.load(X);
		expect(ids(got), "the page served is not the other folder's ink").toEqual(["s1", "s2"]);
		expect(said.restored, "a trash generation was restored").toEqual([]);
		expect(d.adapter.files.has(trash), "the generation left the trash").toBe(true);
		expect(d.adapter.files.get(a.live), "the other folder's ink file changed").toBe(a.liveText);
	});

	it.each(CASES)("configured %s, ink in %s: with every leftover on disk at once, the load moves none of them", async (configured, other) => {
		const d = disk();
		await trashGeneration(d, configured);
		const a = inkElsewhere(d, other);
		d.adapter.files.set(`${at(configured)}.tmp`, JSON.stringify(pageOf(X, "s1")));
		d.adapter.files.set(`${a.live}.tmp`, JSON.stringify(pageOf(X, "s1")));
		d.adapter.mtimes.set(`${a.live}.tmp`, 41);
		d.adapter.files.set(`${at(configured)}.flush`, JSON.stringify({ flushBase: null, flushInFlight: [], page: pageOf(X, "s1") }));
		d.adapter.mtimes.set(`${at(configured)}.flush`, 43);
		const before = new Map(d.adapter.files);
		const s = store(d, configured);
		const said = announced(s);
		const got = await s.load(X);
		expect(ids(got), "the page served is not the other folder's ink").toEqual(["s1", "s2"]);
		expect(new Map(d.adapter.files), "the load moved, wrote or removed a file").toEqual(before);
		expect(said, "something was restored, promoted or kept aside").toEqual(NOTHING_SAID);
	});

	it.each(CASES)("configured %s, ink in %s: a damaged file there locks the page and the lock names that file", async (configured, other) => {
		const d = disk();
		const live = at(other);
		d.adapter.files.set(live, "{ not a page");
		d.adapter.mtimes.set(live, 42);
		d.fault(live, "access-only");
		const got = await store(d, configured).load(X);
		expect(got?.damaged, "a damaged ink file was not locked").toBe(true);
		expect(got?.damagedPath, "the lock does not name the file that was read").toBe(live);
		expect(d.adapter.files.get(live), "the damaged ink file changed").toBe("{ not a page");
		expect(d.adapter.files.has(at(configured)), "a live file was made in the configured folder").toBe(false);
	});

	it.each(CASES)("configured %s, pin in %s gone, ink in the configured folder: the page loads whole", async (configured, other) => {
		const d = disk();
		const pinned = at(other);
		d.adapter.files.set(pinned, JSON.stringify(pageOf(X, "s1")));
		d.adapter.mtimes.set(pinned, 30);
		const s = store(d, configured);
		expect(ids(await s.load(X)), "precondition: the page did not load from the other folder").toEqual(["s1"]);
		expect(s.resolved.get(X), "precondition: the page is not pinned to the other folder").toBe(pinned);
		d.adapter.files.delete(pinned);
		d.adapter.mtimes.delete(pinned);
		const live = at(configured);
		const liveText = JSON.stringify(pageOf(X, "s1", "s2"));
		d.adapter.files.set(live, liveText);
		d.adapter.mtimes.set(live, 42);
		d.fault(live, "access-only");
		const got = await s.load(X);
		expect(got?.damaged ?? false, "the page was locked").toBe(false);
		expect(ids(got), "the page served is not the configured folder's ink").toEqual(["s1", "s2"]);
		expect(s.observedMissing.has(X), "the page was marked missing").toBe(false);
		expect(d.adapter.files.get(live), "the configured folder's ink file changed").toBe(liveText);
	});

	it("configured Ink, unseen in .handwriting, ink in handwriting: the page loads whole and is pinned there", async () => {
		const d = disk();
		const unseen = at(".handwriting");
		const unseenText = JSON.stringify(pageOf(X, "u1"));
		d.adapter.files.set(unseen, unseenText);
		d.fault(unseen, "unseen");
		const a = inkElsewhere(d, "handwriting");
		const s = store(d, "Ink");
		const got = await s.load(X);
		expect(got?.damaged ?? false, "the page was locked").toBe(false);
		expect(ids(got), "the page served is not handwriting's ink").toEqual(["s1", "s2"]);
		expect(s.resolved.get(X), "the page is not pinned to the file it was read from").toBe(a.live);
		expect(d.adapter.files.get(unseen), "the unseen file changed").toBe(unseenText);
		expect(d.adapter.files.get(a.live), "handwriting's ink file changed").toBe(a.liveText);
	});
});

/**
 * Adapter calls per method on a load whose file is met, measured before the fix; key: configured | other | shape.
 * The second stat is one look at a flush carrier `exists` did not see.
 */
const BASE_COUNTS: Record<string, Record<string, number>> = {
	".handwriting | handwriting | configured, by exists": { exists: 4, stat: 2, read: 1 },
	".handwriting | handwriting | other, by exists": { exists: 4, stat: 2, read: 1 },
	".handwriting | handwriting | configured, by stat": { exists: 4, stat: 2, read: 1 },
	"handwriting | .handwriting | configured, by exists": { exists: 4, stat: 2, read: 1 },
	"handwriting | .handwriting | other, by exists": { exists: 4, stat: 2, read: 1 },
	"handwriting | .handwriting | configured, by stat": { exists: 4, stat: 2, read: 1 },
	"Ink | .handwriting | configured, by exists": { exists: 5, stat: 2, read: 1 },
	"Ink | .handwriting | other, by exists": { exists: 4, stat: 2, read: 1 },
	"Ink | .handwriting | configured, by stat": { exists: 5, stat: 2, read: 1 },
	"Ink | handwriting | configured, by exists": { exists: 5, stat: 2, read: 1 },
	"Ink | handwriting | other, by exists": { exists: 5, stat: 2, read: 1 },
	"Ink | handwriting | configured, by stat": { exists: 5, stat: 2, read: 1 },
};

describe("guards, as today", () => {
	it.each(FOLDERS)("configured %s: a page with no ink file anywhere opens blank and is marked missing", async (configured) => {
		const d = disk();
		const s = store(d, configured);
		expect(await s.load(X), "a page with no ink file was locked or served something").toBeNull();
		expect(s.observedMissing.has(X), "a page with no ink file was not marked missing").toBe(true);
	});

	it.each(FOLDERS)("configured %s: with no ink file anywhere, the trash generation is restored", async (configured) => {
		const d = disk();
		await trashGeneration(d, configured);
		const s = store(d, configured);
		const said = announced(s);
		expect(ids(await s.load(X)), "the trash generation was not served").toEqual(["s0"]);
		expect(said.restored, "the restore was not announced").toHaveLength(1);
	});

	it.each(FOLDERS)("configured %s: with no ink file anywhere, a whole interrupted save is promoted", async (configured) => {
		const d = disk();
		const tmp = `${at(configured)}.tmp`;
		const tmpText = JSON.stringify(pageOf(X, "s1"));
		d.adapter.files.set(tmp, tmpText);
		expect(ids(await store(d, configured).load(X)), "the interrupted save was not served").toEqual(["s1"]);
		expect(d.adapter.files.get(at(configured)), "the interrupted save was not promoted").toBe(tmpText);
		expect(d.adapter.files.has(tmp), "the interrupted save was left beside the page").toBe(false);
	});

	it.each(CASES)("configured %s, ink in %s: a look that cannot see the other folder's file ends as today", async (configured, other) => {
		const d = disk();
		const live = at(other);
		const liveText = JSON.stringify(pageOf(X, "s1", "s2"));
		d.adapter.files.set(live, liveText);
		d.fault(live, "unseen");
		const s = store(d, configured);
		expect(await s.load(X), "a look that cannot see was served as a page or locked it").toBeNull();
		expect(d.adapter.files.get(live), "the other folder's ink file changed").toBe(liveText);
	});

	it.each(CASES)("configured %s, ink in %s: a load that meets the file makes today's adapter calls, no more", async (configured, other) => {
		for (const shape of ["configured, by exists", "other, by exists", "configured, by stat"]) {
			const d = disk();
			const where = shape.startsWith("other") ? other : configured;
			d.adapter.files.set(at(where), JSON.stringify(pageOf(X, "s1", "s2")));
			d.adapter.mtimes.set(at(where), 42);
			if (shape.endsWith("by stat")) d.fault(at(where), "access-only");
			const got = await store(d, configured).load(X);
			expect(ids(got), `the page was not served, ${shape}`).toEqual(["s1", "s2"]);
			const key = `${configured} | ${other} | ${shape}`;
			const counts: Record<string, number> = {};
			for (const l of d.looks) counts[l.split(" ")[0]!] = (counts[l.split(" ")[0]!] ?? 0) + 1;
			console.info(`[count] ${key}: ${JSON.stringify(counts)} :: ${d.looks.join(" | ")}`);
			expect.soft(counts, `adapter calls per method, ${key}`).toEqual(BASE_COUNTS[key]);
			const elsewhere = [configured, ".handwriting", "handwriting"].filter((f) => f !== where).map((f) => at(f));
			expect(
				d.looks.filter((l) => elsewhere.some((p) => l === `stat ${p}` || l === `read ${p}`)),
				`looks past exists at another folder's file, ${key}`
			).toEqual([]);
		}
	});
});
