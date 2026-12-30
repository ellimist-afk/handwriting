import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("obsidian", () => ({
	normalizePath: (p: string) => p.replace(/\\/g, "/").replace(/\/+/g, "/"),
}));

import { PageStore } from "./PageStore";
import { changeFolder, migrateInkFolder } from "./InkFolder";
import { PageData, emptyPage, serializePage } from "../model/PageData";

class Disk {
	files = new Map<string, string>();
	mtimes = new Map<string, number>();
	dirs = new Set<string>();
	clock = 1000;
	onExists: ((path: string) => Promise<void> | null) | null = null;
	async exists(path: string): Promise<boolean> {
		const hold = this.onExists?.(path);
		if (hold) await hold;
		return this.files.has(path) || this.dirs.has(path);
	}
	async read(path: string): Promise<string> {
		const f = this.files.get(path);
		if (f === undefined) throw new Error(`ENOENT ${path}`);
		return f;
	}
	async write(path: string, data: string): Promise<void> {
		this.files.set(path, data);
		this.mtimes.set(path, ++this.clock);
	}
	async rename(from: string, to: string): Promise<void> {
		const f = this.files.get(from);
		if (f === undefined) throw new Error(`ENOENT ${from}`);
		if (this.files.has(to)) throw new Error(`Destination file already exists! ${to}`);
		this.files.delete(from);
		this.files.set(to, f);
		this.mtimes.set(to, this.mtimes.get(from) ?? ++this.clock);
		this.mtimes.delete(from);
	}
	async remove(path: string): Promise<void> {
		this.files.delete(path);
		this.mtimes.delete(path);
	}
	async mkdir(path: string): Promise<void> {
		this.dirs.add(path);
	}
	async stat(path: string): Promise<{ type?: "folder"; mtime: number; size?: number } | null> {
		if (this.files.has(path)) return { mtime: this.mtimes.get(path)!, size: this.files.get(path)!.length };
		const inside = `${path}/`;
		if (this.dirs.has(path) || [...this.files.keys()].some((p) => p.startsWith(inside))) return { type: "folder", mtime: 0 };
		return null;
	}
	async list(path: string): Promise<{ files: string[]; folders: string[] }> {
		const prefix = path.endsWith("/") ? path : `${path}/`;
		const files: string[] = [];
		const folders = new Set<string>();
		let seen = this.dirs.has(path);
		for (const p of this.files.keys()) {
			if (!p.startsWith(prefix)) continue;
			seen = true;
			const rest = p.slice(prefix.length);
			if (rest.includes("/")) folders.add(prefix + rest.split("/")[0]);
			else files.push(p);
		}
		if (!seen) throw new Error(`ENOENT ${path}`);
		return { files, folders: [...folders] };
	}
	copy(): Disk {
		const d = new Disk();
		d.files = new Map(this.files);
		d.mtimes = new Map(this.mtimes);
		d.dirs = new Set(this.dirs);
		d.clock = this.clock;
		return d;
	}
}

function stroke(label: string): PageData["strokes"][number] {
	return {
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
	};
}

function pageOf(id: string, ...labels: string[]): PageData {
	const p = emptyPage(id);
	p.surface = "inline";
	p.strokes = labels.map(stroke);
	return p;
}

async function drain(): Promise<void> {
	for (let i = 0; i < 20; i++) await Promise.resolve();
	await vi.advanceTimersByTimeAsync(0);
}

async function strokeThenHide(store: PageStore, ...ids: string[]): Promise<void> {
	for (const id of ids) store.schedule(id, pageOf(id, "old", "newest"));
	await vi.advanceTimersByTimeAsync(900);
	store.flushDispatch();
	await drain();
}

function turnOff(store: PageStore, disk: Disk, migrate?: (from: string, to: string) => ReturnType<typeof migrateInkFolder>) {
	return changeFolder(
		{
			settle: async () => {
				await store.flush();
				return !store.busy;
			},
			holdWrites: () => store.holdWrites(),
			releaseWrites: () => store.releaseWrites(),
			migrate: migrate ?? ((from, to) => migrateInkFolder(disk, from, to)),
			repoint: (to) => store.useInkFolder(to),
			persist: async () => {},
		},
		"handwriting",
		".handwriting"
	);
}

async function strokesAtNextOpen(after: Disk, folder: string, id: string): Promise<string[]> {
	const next = new PageStore({ vault: { adapter: after } } as never, folder);
	const r = await next.load(id);
	return r === null ? [] : r.data.strokes.map((s) => s.id);
}

function carriers(d: Disk): string[] {
	return [...d.files.keys()].filter((p) => p.endsWith(".flush")).sort();
}

function refuseOnce(d: Disk, path: string, meanwhile?: () => Promise<void>): void {
	const rename = d.rename.bind(d);
	let refused = false;
	d.rename = async (from, to) => {
		if (from !== path || refused) return rename(from, to);
		refused = true;
		await meanwhile?.();
		throw Object.assign(new Error(`EBUSY: resource busy or locked, rename '${from}'`), { code: "EBUSY" });
	};
}

function hideWhenLooking(store: PageStore, d: Disk, at: string, id: string): void {
	let hid = false;
	d.onExists = (path) => {
		if (path !== at || hid) return null;
		hid = true;
		return strokeThenHide(store, id);
	};
}

let disk: Disk;

beforeEach(() => {
	vi.useFakeTimers();
	(globalThis as { window?: unknown }).window = globalThis;
	disk = new Disk();
	disk.dirs.add("handwriting");
	disk.files.set("handwriting/p1.json", serializePage(pageOf("p1", "old")));
});

afterEach(() => {
	vi.useRealTimers();
});

describe("a hide or a quit during an ink folder move", () => {
	it("control: a hide with no move, then the app is closed: the carrier is beside the page and the next open shows the stroke", async () => {
		const store = new PageStore({ vault: { adapter: disk } } as never, "handwriting");
		await store.load("p1");

		store.schedule("p1", pageOf("p1", "old", "newest"));
		store.flushDispatch();
		const after = disk.copy();

		expect(carriers(after)).toEqual(["handwriting/p1.json.flush"]);
		expect(await strokesAtNextOpen(after, "handwriting", "p1")).toEqual(["old", "newest"]);
	});

	it("a hide after the move has taken the page, closed after the move ends and before the retry: the next open shows the stroke", async () => {
		const store = new PageStore({ vault: { adapter: disk } } as never, "handwriting");
		await store.load("p1");

		const outcome = await turnOff(store, disk, async (from, to) => {
			const result = await migrateInkFolder(disk, from, to);
			await strokeThenHide(store, "p1");
			return result;
		});
		expect(outcome.kind).toBe("moved");
		const after = disk.copy();

		expect(await strokesAtNextOpen(after.copy(), ".handwriting", "p1"), "the stroke drawn during the move").toEqual(["old", "newest"]);
		expect([...after.files.keys()].sort(), "where the files are").toEqual([".handwriting/p1.json", ".handwriting/p1.json.flush"]);
	});

	it("a hide before the move reaches the page, closed after the move ends and before the retry: the carrier went with the page", async () => {
		const store = new PageStore({ vault: { adapter: disk } } as never, "handwriting");
		await store.load("p1");

		let hid = false;
		disk.onExists = (path) => {
			if (path !== ".handwriting/p1.json" || hid) return null;
			hid = true;
			return strokeThenHide(store, "p1");
		};
		const outcome = await turnOff(store, disk);
		disk.onExists = null;
		expect(hid).toBe(true);
		expect(outcome.kind).toBe("moved");
		const after = disk.copy();

		expect(await strokesAtNextOpen(after.copy(), ".handwriting", "p1"), "the stroke drawn during the move").toEqual(["old", "newest"]);
		expect(carriers(after), "no carrier left in the old folder").toEqual([".handwriting/p1.json.flush"]);
	});

	it("a page with no file yet, written during the move, closed after the move ends and before the retry: the next open shows the stroke", async () => {
		const store = new PageStore({ vault: { adapter: disk } } as never, "handwriting");
		await store.load("p1");
		await store.load("p9");

		let hid = false;
		disk.onExists = (path) => {
			if (path !== ".handwriting/p1.json" || hid) return null;
			hid = true;
			return strokeThenHide(store, "p9");
		};
		const outcome = await turnOff(store, disk);
		disk.onExists = null;
		expect(hid).toBe(true);
		expect(outcome.kind).toBe("moved");
		const after = disk.copy();

		expect(await strokesAtNextOpen(after.copy(), ".handwriting", "p9"), "the stroke drawn during the move").toEqual(["old", "newest"]);
		expect(carriers(after), "no carrier left in the old folder").toEqual([".handwriting/p9.json.flush"]);
	});

	it("desktop quit mid-move, next start on the old setting: a page the move had taken and one it had not both open with their strokes", async () => {
		disk.files.set("handwriting/p2.json", serializePage(pageOf("p2", "old")));
		const store = new PageStore({ vault: { adapter: disk } } as never, "handwriting");
		await store.load("p1");
		await store.load("p2");

		let quit: Promise<void> | undefined;
		disk.onExists = (path) => {
			if (path !== ".handwriting/p2.json" || quit !== undefined) return null;
			quit = (async () => {
				await strokeThenHide(store, "p1", "p2");
				await store.flush();
				await drain();
			})();
			return new Promise<void>(() => {});
		};
		void turnOff(store, disk);
		for (let i = 0; i < 50 && quit === undefined; i++) await drain();
		expect(quit, "the quit landed mid-move").toBeDefined();
		await quit;
		const after = disk.copy();
		const afterToo = disk.copy();

		expect(after.files.has(".handwriting/p1.json") && after.files.has("handwriting/p2.json"), "the move was cut between the pages").toBe(true);
		expect(await strokesAtNextOpen(after, "handwriting", "p1"), "the page the move had taken").toEqual(["old", "newest"]);
		expect(await strokesAtNextOpen(afterToo, "handwriting", "p2"), "the page the move had not reached").toEqual(["old", "newest"]);
	});

	it("a hide during the move, then the page's rename is refused and the app is closed: page and carrier are both still in the old folder", async () => {
		const store = new PageStore({ vault: { adapter: disk } } as never, "handwriting");
		await store.load("p1");
		refuseOnce(disk, "handwriting/p1.json");
		hideWhenLooking(store, disk, ".handwriting/p1.json", "p1");
		await expect(turnOff(store, disk)).rejects.toThrow(/EBUSY/);
		const after = disk.copy();

		expect(await strokesAtNextOpen(after.copy(), "handwriting", "p1"), "the stroke drawn during the move").toEqual(["old", "newest"]);
		expect([...after.files.keys()].sort(), "where the files are").toEqual(["handwriting/p1.json", "handwriting/p1.json.flush"]);
	});

	it("a carrier an earlier session left, then a move whose rename of that page is refused: the next open still shows its stroke", async () => {
		const store = new PageStore({ vault: { adapter: disk } } as never, "handwriting");
		await store.load("p1");
		store.schedule("p1", pageOf("p1", "old", "newest"));
		store.flushDispatch();
		const closed = disk.copy();
		expect(carriers(closed)).toEqual(["handwriting/p1.json.flush"]);

		refuseOnce(closed, "handwriting/p1.json");
		await expect(migrateInkFolder(closed, "handwriting", ".handwriting")).rejects.toThrow(/EBUSY/);

		expect(await strokesAtNextOpen(closed.copy(), "handwriting", "p1")).toEqual(["old", "newest"]);
		expect([...closed.files.keys()].sort(), "where the files are").toEqual(["handwriting/p1.json", "handwriting/p1.json.flush"]);
	});

	it("the page's rename refused, the app alive past the retry: the stroke is on the page and no carrier is left in either folder", async () => {
		const store = new PageStore({ vault: { adapter: disk } } as never, "handwriting");
		await store.load("p1");
		refuseOnce(disk, "handwriting/p1.json");
		hideWhenLooking(store, disk, ".handwriting/p1.json", "p1");
		await expect(turnOff(store, disk)).rejects.toThrow(/EBUSY/);
		for (let i = 0; i < 6; i++) await vi.advanceTimersByTimeAsync(2000);

		expect(await strokesAtNextOpen(disk.copy(), "handwriting", "p1")).toEqual(["old", "newest"]);
		expect(carriers(disk)).toEqual([]);
	});

	it("a hide while the page's rename is under way, which is then refused, the app closed: the carrier is beside the page", async () => {
		const store = new PageStore({ vault: { adapter: disk } } as never, "handwriting");
		await store.load("p1");
		refuseOnce(disk, "handwriting/p1.json", () => strokeThenHide(store, "p1"));
		await expect(turnOff(store, disk)).rejects.toThrow(/EBUSY/);
		const after = disk.copy();

		expect(await strokesAtNextOpen(after.copy(), "handwriting", "p1"), "the stroke drawn during the move").toEqual(["old", "newest"]);
		expect(carriers(after)).toEqual(["handwriting/p1.json.flush"]);
	});

	it("a hide while the page's rename is under way, which then lands, closed after the move: the carrier followed the page", async () => {
		const store = new PageStore({ vault: { adapter: disk } } as never, "handwriting");
		await store.load("p1");
		const rename = disk.rename.bind(disk);
		disk.rename = async (from, to) => {
			if (from === "handwriting/p1.json") await strokeThenHide(store, "p1");
			return rename(from, to);
		};
		expect((await turnOff(store, disk)).kind).toBe("moved");
		const after = disk.copy();

		expect(await strokesAtNextOpen(after.copy(), ".handwriting", "p1"), "the stroke drawn during the move").toEqual(["old", "newest"]);
		expect(carriers(after)).toEqual([".handwriting/p1.json.flush"]);
	});

	it("a hide during the move, then the carrier's own rename is refused and the app is closed: the page went back beside it", async () => {
		const store = new PageStore({ vault: { adapter: disk } } as never, "handwriting");
		await store.load("p1");
		refuseOnce(disk, "handwriting/p1.json.flush");
		hideWhenLooking(store, disk, ".handwriting/p1.json", "p1");
		await expect(turnOff(store, disk)).rejects.toThrow(/EBUSY/);
		const after = disk.copy();

		expect(await strokesAtNextOpen(after.copy(), "handwriting", "p1"), "the stroke drawn during the move").toEqual(["old", "newest"]);
		expect([...after.files.keys()].sort(), "where the files are").toEqual(["handwriting/p1.json", "handwriting/p1.json.flush"]);
	});

	it("two notes with no file yet, the first one's carrier refused at the end: the move still ends, and the other note opens with its stroke", async () => {
		const logged = vi.spyOn(console, "error").mockImplementation(() => {});
		const store = new PageStore({ vault: { adapter: disk } } as never, "handwriting");
		for (const id of ["p1", "p8", "p9"]) await store.load(id);
		refuseOnce(disk, "handwriting/p9.json.flush");
		let hid = false;
		disk.onExists = (path) => {
			if (path !== ".handwriting/p1.json" || hid) return null;
			hid = true;
			return strokeThenHide(store, "p8", "p9");
		};
		const outcome = await turnOff(store, disk);
		const after = disk.copy();
		logged.mockRestore();

		expect(outcome.kind).toBe("moved");
		expect(await strokesAtNextOpen(after.copy(), ".handwriting", "p8"), "the note whose carrier went").toEqual(["old", "newest"]);
		expect(carriers(after), "the refused one is still whole where it was").toEqual([".handwriting/p8.json.flush", "handwriting/p9.json.flush"]);
	});

	it("the page is in both folders with the same bytes, a hide during the move, closed after it: the next open shows the stroke", async () => {
		disk.dirs.add(".handwriting");
		disk.files.set(".handwriting/p1.json", disk.files.get("handwriting/p1.json")!);
		const store = new PageStore({ vault: { adapter: disk } } as never, "handwriting");
		await store.load("p1");
		hideWhenLooking(store, disk, ".handwriting/p1.json", "p1");
		await turnOff(store, disk);
		const after = disk.copy();

		expect(await strokesAtNextOpen(after.copy(), ".handwriting", "p1"), "the stroke drawn during the move").toEqual(["old", "newest"]);
		expect(carriers(after), "no carrier left in the old folder").toEqual([".handwriting/p1.json.flush"]);
	});

	it("control 3: a carrier with ink of its own already at the new name is not written over by a hide during the move", async () => {
		const stray = `{"flushBase":"other","flushInFlight":[],"page":${serializePage(pageOf("p1", "stray"))}}`;
		disk.dirs.add(".handwriting");
		disk.files.set(".handwriting/p1.json.flush", stray);
		const store = new PageStore({ vault: { adapter: disk } } as never, "handwriting");
		await store.load("p1");
		await turnOff(store, disk, async (from, to) => {
			const result = await migrateInkFolder(disk, from, to);
			await strokeThenHide(store, "p1");
			return result;
		});
		for (let i = 0; i < 6; i++) await vi.advanceTimersByTimeAsync(2000);

		expect(disk.files.get(".handwriting/p1.json.flush")).toBe(stray);
		expect(disk.files.get(".handwriting/p1.json"), "the held save landed").toContain('"newest"');
	});

	it("control 2: the same move with the app alive past the retry: the stroke is in the new folder and no carrier is left in the old one", async () => {
		const store = new PageStore({ vault: { adapter: disk } } as never, "handwriting");
		await store.load("p1");
		await turnOff(store, disk, async (from, to) => {
			const result = await migrateInkFolder(disk, from, to);
			await strokeThenHide(store, "p1");
			return result;
		});
		for (let i = 0; i < 6; i++) await vi.advanceTimersByTimeAsync(2000);

		expect(await strokesAtNextOpen(disk.copy(), ".handwriting", "p1")).toEqual(["old", "newest"]);
		expect(carriers(disk), "no stray carrier in either folder once the held save landed").toEqual([]);
	});
});
