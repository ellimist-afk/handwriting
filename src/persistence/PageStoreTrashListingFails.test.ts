import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("obsidian", () => ({
	normalizePath: (p: string) => p.replace(/\\/g, "/").replace(/\/+/g, "/"),
}));

import { PageStore } from "./PageStore";
import { FakeAdapter } from "./FakeAdapter";
import { PageData, emptyPage } from "../model/PageData";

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

type Host = "desktop" | "mobile";

function disk(host: Host = "desktop") {
	const adapter = new FakeAdapter() as FakeAdapter & {
		list(folder: string): Promise<{ files: string[]; folders: string[] }>;
	};
	const failing = { trash: new Map<string, number>(), calls: new Map<string, number>() };
	const inFolder = (folder: string) =>
		[...adapter.files.keys()].filter((p) => p.startsWith(folder + "/") && !p.slice(folder.length + 1).includes("/"));
	adapter.list = async (folder: string) => {
		const files = inFolder(folder);
		const holdsFolder = [...adapter.files.keys()].some((p) => p.startsWith(folder + "/"));
		if (files.length === 0 && !adapter.dirs.has(folder) && !holdsFolder) {
			if (host === "mobile") throw new Error(`could not open folder ${folder}`);
			throw Object.assign(new Error(`ENOENT: no such file or directory, scandir '${folder}'`), { code: "ENOENT" });
		}
		failing.calls.set(folder, (failing.calls.get(folder) ?? 0) + 1);
		const left = failing.trash.get(folder) ?? 0;
		if (left > 0) {
			failing.trash.set(folder, left - 1);
			if (host === "mobile") throw new Error(`could not stat ${folder}/p0-1.json.tmp`);
			throw Object.assign(new Error(`ENOENT: no such file or directory, stat '${folder}/p0-1.json.tmp'`), { code: "ENOENT" });
		}
		return { files, folders: [] };
	};
	const exists = adapter.exists.bind(adapter);
	adapter.exists = async (p: string) => (await exists(p)) || inFolder(p).length > 0;
	function listingFails(folder: string, n: number) {
		failing.trash.set(folder, n);
	}
	function listed(folder: string) {
		return failing.calls.get(folder) ?? 0;
	}
	return { adapter, listingFails, listed };
}

type Disk = ReturnType<typeof disk>;

let clock = 5_000_000;
beforeEach(() => {
	vi.useFakeTimers();
	(globalThis as { window?: unknown }).window = globalThis;
	clock = 5_000_000;
});

function store(d: Disk) {
	return new PageStore({ vault: { adapter: d.adapter } } as never, ".handwriting", () => clock);
}

function trashed(d: Disk, folder: string, pageId: string): string[] {
	return [...d.adapter.files.keys()].filter((p) => p.startsWith(`${folder}/trash/${pageId}-`) && p.endsWith(".json")).sort();
}

async function inkedThenDeleted(d: Disk, folder: string, pageId: string, ...labels: string[]) {
	d.adapter.files.set(`${folder}/${pageId}.json`, JSON.stringify(pageOf(pageId, ...labels)));
	d.adapter.mtimes.set(`${folder}/${pageId}.json`, 42);
	const s = store(d);
	await s.load(pageId);
	await s.remove(pageId);
	expect(d.adapter.files.has(`${folder}/${pageId}.json`), "precondition: the delete moved the live ink file away").toBe(false);
}

const ids = (page: { data: PageData } | null | undefined) => page?.data.strokes.map((x) => x.id);

function live(d: Disk, pageId: string): string[] {
	return [...d.adapter.files.keys()].filter((p) => p.endsWith(`/${pageId}.json`) && !p.includes("/trash/")).sort();
}

describe.each(["desktop", "mobile"] as const)("a restored note whose trash listing fails once, on the %s host", (host) => {
	it("the load still brings its newest ink back, and a stroke right after it lands on top, in one live file", async () => {
		const d = disk(host);
		await inkedThenDeleted(d, ".handwriting", "p1", "older");
		clock += 1000;
		await inkedThenDeleted(d, ".handwriting", "p1", "newer");
		expect(trashed(d, ".handwriting", "p1"), "precondition: two generations in the trash").toHaveLength(2);
		d.listingFails(".handwriting/trash", 1);
		const s = store(d);
		const before = d.listed(".handwriting/trash");
		const back = await s.load("p1");
		expect(d.listed(".handwriting/trash"), "precondition: the load listed the trash").toBeGreaterThan(before);
		expect(back, "the note came back blank while its ink sat in the trash").not.toBeNull();
		expect(back?.damaged ?? false, "the note came back locked").toBe(false);
		expect(ids(back), "the note came back without its newest ink").toEqual(["newer"]);
		await s.saveNow("p1", pageOf("p1", "newer", "next"));
		expect(live(d, "p1"), "the stroke after the open began a second live ink file").toEqual([".handwriting/p1.json"]);
		expect(ids(await store(d).load("p1")), "after a stroke and a relaunch, an earlier stroke is gone").toEqual(["newer", "next"]);
		expect(trashed(d, ".handwriting", "p1"), "the older generation left the trash").toHaveLength(1);
	});

	it("with an older generation in the other folder's trash: the newest still comes back, not the older one", async () => {
		const d = disk(host);
		await inkedThenDeleted(d, "handwriting", "p1", "older");
		clock += 1000;
		await inkedThenDeleted(d, ".handwriting", "p1", "newer");
		d.listingFails(".handwriting/trash", 1);
		const back = await store(d).load("p1");
		expect(ids(back), "the older generation came back over the newest").toEqual(["newer"]);
		expect(trashed(d, "handwriting", "p1"), "the older generation left the other folder's trash").toHaveLength(1);
	});
});

describe.each(["desktop", "mobile"] as const)("a trash that keeps failing to list, on the %s host", (host) => {
	it("a restored note opens blank, as before, takes a stroke, and its trashed ink stays in the trash", async () => {
		const d = disk(host);
		await inkedThenDeleted(d, ".handwriting", "p1", "gone");
		d.listingFails(".handwriting/trash", Infinity);
		const s = store(d);
		const back = await s.load("p1");
		expect(d.listed(".handwriting/trash"), "precondition: the load listed the trash").toBeGreaterThan(0);
		expect(back, "a trash that keeps failing locked the note or served something other than blank").toBeNull();
		await s.saveNow("p1", pageOf("p1", "fresh"));
		expect(ids(await store(d).load("p1")), "the stroke on the blank note was not kept").toEqual(["fresh"]);
		expect(trashed(d, ".handwriting", "p1"), "the trashed ink left the trash").toHaveLength(1);
	});

	it("a new note is never locked: it opens blank and its stroke is kept", async () => {
		const d = disk(host);
		await inkedThenDeleted(d, ".handwriting", "p1", "gone");
		d.listingFails(".handwriting/trash", Infinity);
		const s = store(d);
		const fresh = await s.load("new");
		expect(d.listed(".handwriting/trash"), "precondition: the load listed the trash").toBeGreaterThan(0);
		expect(fresh, "a trash that keeps failing locked a new note").toBeNull();
		await s.saveNow("new", pageOf("new", "first"));
		expect(ids(await store(d).load("new")), "the new note's stroke was not kept").toEqual(["first"]);
	});
});

describe.each(["desktop", "mobile"] as const)("a trash folder that is not there, on the %s host", (host) => {
	it("is an empty one: a new note opens blank and its stroke is kept", async () => {
		const d = disk(host);
		const s = store(d);
		expect(await s.load("new"), "an absent trash locked a new note").toBeNull();
		await s.saveNow("new", pageOf("new", "first"));
		expect(ids(await store(d).load("new")), "the new note's stroke was not kept").toEqual(["first"]);
	});
});
