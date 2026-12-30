import { computeBBox, type InkStroke } from "../ink/Stroke";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { InlineInkStore } from "../inline/InlineInkStore";
import { emptyPage, parsePage, serializePage, type ImageData, type PageData } from "../model/PageData";
import { PageStore, WRITE_ATTEMPTS, WRITE_RETRY_MS } from "../persistence/PageStore";
import { mergePages } from "../persistence/PageMerge";
import { carrierSucceeds } from "../persistence/PageStoreLoad";
import { migrateInkFolder } from "../persistence/InkFolder";

const file = "notes/field.md";
const home = ".handwriting";
const img = (id = "a", z = -1): ImageData => ({ id, x: 10.25, y: 27.52, width: 20, height: 15, z });
const sheet = (id: string, images: ImageData[]): PageData => ({ ...emptyPage(id), surface: "inline", images });
const bytes = (n: number) => new Uint8Array([9, n, 7]).buffer;

function vault() {
	const dirs = new Set([home]);
	const files = new Map<string, string | ArrayBuffer>();
	const get = (p: string) => {
		const v = files.get(p);
		if (v === undefined) throw Object.assign(new Error("missing"), { code: "ENOENT" });
		return v;
	};
	const adapter = {
		async exists(p: string) { return files.has(p) || dirs.has(p); },
		async read(p: string) { const v = get(p); if (typeof v !== "string") throw Error("binary"); return v; },
		async readBinary(p: string) { const v = get(p); if (typeof v === "string") throw Error("text"); return v.slice(0); },
		async write(p: string, s: string) { files.set(p, s); },
		appendBinary: vi.fn(async (p: string, s: ArrayBuffer) => {
			if (get(p) !== "" || !p.includes("/+image-")) throw Error("not an empty scratch file");
			files.set(p, s.slice(0));
		}),
		async rename(p: string, q: string) { files.set(q, get(p)); files.delete(p); },
		async remove(p: string) { files.delete(p); },
		async mkdir(p: string) { dirs.add(p); },
		async stat(p: string) { return files.has(p) || dirs.has(p) ? { mtime: 123 } : null; },
		async list(p: string) {
			const child = (s: string) => s.slice(0, s.lastIndexOf("/")) === p;
			return { files: [...files.keys()].filter(child), folders: [...dirs].filter(child) };
		},
	};
	const store = new PageStore({ vault: { adapter } });
	return { store, adapter, files, dirs };
}

function seeded() {
	const v = vault();
	v.files.set(home + "/page.json", serializePage(sheet("page", [img(), img("b", 5)])));
	v.files.set(home + "/page+a.hwi", bytes(1));
	v.files.set(home + "/page+b.hwi", bytes(2));
	return v;
}

describe("an image as the only thing on a note", () => {
	it("holds the page even without strokes", () => {
		const s = new InlineInkStore(), rec = s.record(file);
		rec.basePage = sheet("page", [img()]);
		expect(s.hasInk(file)).toBe(true);
	});

	it("asks for the same page id as the first stroke", () => {
		const s = new InlineInkStore(), claimId = vi.fn(async (_path: string, pageId: string) => ({ pageId }));
		s.attachHost({ readPageId: () => null, claimId, loadSidecar: async () => null, scheduleSidecar: vi.fn(), notify: vi.fn() });
		const rec = s.record(file);
		rec.load = "yes";
		Object.assign(rec, { images: [img()] });
		s.save(file);
		expect(claimId).toHaveBeenCalledOnce();
	});

	it("adopts an image-only sidecar and asks the pane to paint", async () => {
		const s = new InlineInkStore();
		s.attachHost({ readPageId: () => "page", claimId: vi.fn(), loadSidecar: async () => ({ data: sheet("page", [img()]), recovered: false }), scheduleSidecar: vi.fn(), notify: vi.fn() });
		expect(await s.ensureLoaded(file)).toBe(true);
		expect(s.hasInk(file)).toBe(true);
	});

	it("a carrier with an uncertain base cannot replace a disk-only image", () => {
		const disk = serializePage(sheet("page", [img()]));
		expect(carrierSucceeds({ page: sheet("page", []), base: null, inFlight: null }, disk, "page")).toBe(false);
	});

	it("keeps both writers and lets a stale second writer restore a deleted place", () => {
		const local = sheet("page", [img("b")]), disk = sheet("page", [img()]);
		expect(mergePages(disk, local).images).toEqual([img("b"), img()]);
		expect(mergePages(disk, sheet("page", [])).images).toEqual([img()]);
	});

	it("keeps unknown fields and negative depth across reopen", () => {
		const page = sheet("page", [img()]);
		page.unknownByObject.a = { future: 913 };
		const back = parsePage(serializePage(page), "page").data;
		expect(back.images).toEqual([img()]);
		expect(back.unknownByObject.a).toEqual({ future: 913 });
	});

	it("duplicates both companions under the new id without sweeping a board", async () => {
		const { store, files } = seeded();
		const board = home + "/page-old.json";
		files.set(board, "board");
		expect(await store.clone("page", "next")).toBe("cloned");
		expect(files.get(home + "/next+a.hwi")).toEqual(bytes(1));
		expect(files.get(home + "/next+b.hwi")).toEqual(bytes(2));
		expect(files.get(board)).toBe("board");
		expect(files.has(home + "/next-old.json")).toBe(false);
	});

	it("moves the two companions before the sidecar changes folder", async () => {
		const { files, adapter } = seeded();
		const rename = adapter.rename;
		adapter.rename = async (p, q) => {
			if (p === home + "/page.json") {
				expect(files.get("handwriting/page+a.hwi")).toEqual(bytes(1));
				expect(files.get("handwriting/page+b.hwi")).toEqual(bytes(2));
			}
			await rename(p, q);
		};
		await migrateInkFolder(adapter, home, "handwriting");
		expect(files.has("handwriting/page.json")).toBe(true);
	});

	it("does not move the sidecar after a failed second copy", async () => {
		const { files, adapter } = seeded();
		adapter.appendBinary.mockImplementationOnce(async (p, s) => { files.set(p, s); }).mockRejectedValueOnce(Error("full"));
		await expect(migrateInkFolder(adapter, home, "handwriting")).rejects.toThrow("full");
		expect(files.has(home + "/page.json")).toBe(true);
		expect(files.get(home + "/page+a.hwi")).toEqual(bytes(1));
		expect(files.get(home + "/page+b.hwi")).toEqual(bytes(2));
		await migrateInkFolder(adapter, home, "handwriting");
		expect(files.get("handwriting/page+b.hwi")).toEqual(bytes(2));
	});

	it("takes both companions into the ink trash", async () => {
		const { store, files } = seeded();
		await store.remove("page");
		expect(files.get(home + "/trash/page+a.hwi")).toEqual(bytes(1));
		expect(files.get(home + "/trash/page+b.hwi")).toEqual(bytes(2));
	});

	it("brings both companions back from an older trash generation", async () => {
		const { store, dirs, files } = vault();
		dirs.add(home + "/trash");
		files.set(home + "/trash/page-23.json", serializePage(sheet("page", [img(), img("b")])));
		files.set(home + "/trash/page+a.hwi", bytes(1));
		files.set(home + "/trash/page+b.hwi", bytes(2));
		expect((await store.load("page"))?.data.images).toHaveLength(2);
		expect(files.get(home + "/page+a.hwi")).toEqual(bytes(1));
		expect(files.get(home + "/page+b.hwi")).toEqual(bytes(2));
	});
});

async function session(pageId: string | null) {
	const v = vault(), s = new InlineInkStore(), order: string[] = [], notices: string[] = [];
	let stored: PageData | undefined;
	const write = (id: string, data: PageData) => {
		order.push("place:" + data.images.map(i => i.id).join(","));
		expect(id).toBe(pageId);
		stored = parsePage(serializePage(data), id).data;
	};
	s.attachHost({
		readPageId: () => pageId,
		claimId: async (_p, proposed) => { order.push("id"); pageId = proposed; return { pageId }; },
		loadSidecar: async () => stored ? { data: stored, recovered: false } : null,
		scheduleSidecar: write,
		scheduleSidecarNow: async (id, page) => write(id, page),
		notify: message => notices.push(message),
	});
	v.store.onWriteError = (_id, problem) => notices.push(problem);
	v.adapter.appendBinary.mockImplementation(async (p, b) => { order.push("bytes"); v.files.set(p, b); });
	await s.ensureLoaded(file);
	const api = await import("./NoteImageStore");
	const add = (id = "a") => api.insertNoteImages(s, s.captureHistoryIdentity(file), v.store, [{ image: img(id), bytes: bytes(1) }]);
	const flush = async () => {
		await vi.advanceTimersByTimeAsync(WRITE_RETRY_MS * WRITE_ATTEMPTS);
		while (s.pendingPersists.size || s.firstWrites.size) await Promise.all([...s.pendingPersists, ...s.firstWrites]);
	};
	return { ...v, s, add, order, notices, flush, api, saved: () => stored };
}

describe("the note owns each pending image", () => {
	beforeEach(() => {
		vi.stubGlobal("window", globalThis);
		vi.useFakeTimers();
	});
	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});
	it("writes id then bytes then placement and reopens without a second claim", async () => {
		const v = await session(null);
		v.add();
		await v.flush();
		expect(v.order).toEqual(["id", "bytes", "place:a"]);
		expect(v.saved()?.images).toEqual([img("a", 0)]);
		await v.s.reloadExternal(file);
		expect(v.s.images(file)).toEqual(v.saved()?.images);
		v.add("b");
		await v.flush();
		expect(v.order).toEqual(["id", "bytes", "place:a", "place:a", "bytes", "place:a,b"]);
		expect(v.saved()?.images[1]?.z).toBe(1);
	});

	it("waits for the claim and keeps the picture in memory", async () => {
		const v = await session(null);
		let allow!: () => void;
		const claim = v.s.host!.claimId;
		v.s.host!.claimId = async (_p, pageId) => {
			await new Promise<void>(resolve => { allow = resolve; });
			return claim(_p, pageId);
		};
		v.add();
		expect(v.s.images(file)).toHaveLength(1);
		expect(v.order).toEqual([]);
		allow();
		await v.flush();
		expect(v.order).toEqual(["id", "bytes", "place:a"]);
		expect(v.saved()?.images).toHaveLength(1);
	});

	it.each(["claimRefused", "damagedLocked", "futureLocked", "legacyLocked"] as const)("does not write while %s", async flag => {
		const v = await session(null);
		v.s.record(file)[flag] = true;
		v.add();
		await v.flush();
		expect(v.order).toEqual([]);
		expect(v.s.images(file)).toHaveLength(1);
	});

	it("fails closed after an image write fails and retries on the next save", async () => {
		const v = await session("page");
		v.adapter.appendBinary.mockRejectedValue(Error("full"));
		v.add();
		await v.flush();
		expect(v.saved()).toBeUndefined();
		expect(v.notices).toHaveLength(1);
		v.adapter.appendBinary.mockImplementation(async (p, b) => { v.files.set(p, b); });
		v.s.save(file);
		await v.flush();
		expect(v.saved()?.images).toHaveLength(1);
	});

	it("does not place on a replacement record after a delayed decode", async () => {
		const v = await session("page");
		const identity = v.s.captureHistoryIdentity(file);
		v.s.handleDelete(file);
		v.s.record(file);
		expect(v.api.insertNoteImages(v.s, identity, v.store, [{ image: img(), bytes: bytes(1) }])).toBeNull();
		expect(v.order).toEqual([]);
	});

	it("undo before the first save leaves the note untouched and redo retains its private bytes", async () => {
		const v = await session(null);
		const { invertInkOp } = await import("../inline/InkHistory");
		const data = bytes(4);
		const edit = v.api.insertNoteImages(v.s, v.s.captureHistoryIdentity(file), v.store, [{ image: img(), bytes: data }], false)!;
		new Uint8Array(data).fill(0);
		const undo = invertInkOp(edit);
		if (undo.type !== "replace" || !undo.images) throw Error("missing image step");
		expect(v.api.applyImageChange(v.s.record(file), undo.images)).toBe(true);
		v.s.save(file);
		expect(v.order).toEqual([]);
		expect(v.api.applyImageChange(v.s.record(file), edit.images!)).toBe(true);
		v.s.save(file);
		await v.flush();
		expect(v.order).toEqual(["id", "bytes", "place:a"]);
		expect([...v.files.values()]).toEqual([bytes(4)]);
	});

	it("keeps a copy that arrives between the first lookup and creation", async () => {
		const v = seeded();
		const { writeImageBytes } = await import("./NoteImageFiles");
		const key = home + "/page+c.hwi";
		const exists = v.adapter.exists;
		v.adapter.exists = async p => {
			const found = await exists(p);
			if (p === key && !found) v.files.set(key, bytes(8));
			return found;
		};
		await expect(writeImageBytes(v.store, "page", "c", bytes(3))).rejects.toThrow();
		expect(v.files.get(key)).toEqual(bytes(8));
		expect(v.adapter.appendBinary).not.toHaveBeenCalled();
	});

	it("finds bytes left in the old folder and refuses a different destination", async () => {
		const v = seeded();
		const { readImageBytes, imagePath, writeImageBytes } = await import("./NoteImageFiles");
		v.dirs.add("handwriting");
		await v.adapter.rename(home + "/page.json", "handwriting/page.json");
		expect(await readImageBytes(v.store, "page", "a")).toEqual(bytes(1));
		expect(v.files.get("handwriting/page+a.hwi")).toEqual(bytes(1));
		await expect(writeImageBytes(v.store, "page", "a", bytes(9))).rejects.toThrow();
		expect(v.files.get("handwriting/page+a.hwi")).toEqual(bytes(1));
		expect(() => imagePath(home, "../page", "a")).toThrow();
		expect(() => imagePath(home, "page", "a/b")).toThrow();
		expect(imagePath(home, "a-b", "c")).not.toBe(imagePath(home, "a", "b-c"));
	});
});

describe("a stroke while a note image cannot be saved", () => {
	beforeEach(() => {
		vi.stubGlobal("window", globalThis);
		vi.useFakeTimers();
		vi.spyOn(console, "error").mockImplementation(() => {});
	});
	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});

	function mark(id: string): InkStroke {
		const points = [{ x: 7, y: 11, pressure: 0.4, t: 0 }, { x: 51, y: 41, pressure: 0.9, t: 10 }];
		return { id, points, color: "#203141", width: 2, createdAt: 12, tool: "pen", bbox: computeBBox(points, 4) };
	}

	it("moves a picture-only page to a new id with both companions", async () => {
		const { store, files, adapter } = seeded();
		const moved = await store.keepAsideUnder("page", "next");
		if (moved.kind !== "moved") throw Error(moved.kind);
		expect(JSON.parse(await adapter.read(moved.to)).pageId).toBe("next");
		expect(files.has(home + "/page.json")).toBe(false);
		expect(files.get(home + "/next+a.hwi")).toEqual(bytes(1));
		expect(files.get(home + "/next+b.hwi")).toEqual(bytes(2));
	});

	it("leaves a live picture page alone when recycling cannot copy the picture", async () => {
		const { store, files, adapter } = seeded();
		const before = new Map(files);
		adapter.appendBinary.mockRejectedValueOnce(Error("full"));
		expect(await store.remove("page")).toBe(false);
		expect(files).toEqual(before);
	});

	it("keeps a recycled page under its own name if its picture cannot be restored", async () => {
		const { store, files, dirs, adapter } = vault();
		const file = home + "/trash/page-23.json";
		dirs.add(home + "/trash");
		files.set(file, serializePage(sheet("page", [img()])));
		files.set(home + "/trash/page+a.hwi", bytes(1));
		const before = new Map(files);
		adapter.appendBinary.mockRejectedValueOnce(Error("full"));
		const result = await store.restoreFirstOf("page", [{ file, home }]);
		expect(result?.fromInkTrash).toBe(true);
		expect(result?.data.images).toEqual([img()]);
		expect(files).toEqual(before);
	});

	it("restores a picture page and a board independently from the same trash", async () => {
		const { boardTrashHolds } = await import("../board/BoardStore");
		const { store, files, adapter } = seeded();
		const boardId = "page.board";
		const board = serializePage({ ...emptyPage(boardId), surface: "canvas-board", strokes: [mark("board")] });
		files.set(home + "/" + boardId + ".json", board);
		const held = () => boardTrashHolds(adapter, [home + "/trash"], [boardId]);
		expect(await store.remove("page")).toBe(true);
		expect(await held()).toEqual(new Set());
		expect(await store.remove(boardId)).toBe(true);
		expect(await held()).toEqual(new Set([boardId]));
		const reopened = new PageStore({ vault: { adapter } });
		expect((await reopened.load("page"))?.data.images).toHaveLength(2);
		expect(await held()).toEqual(new Set([boardId]));
		expect((await reopened.load(boardId))?.data.strokes.map(s => s.id)).toEqual(["board"]);
		expect(await held()).toEqual(new Set());
		expect(files.get(home + "/" + boardId + ".json")).toBe(board);
		expect(files.get(home + "/page+a.hwi")).toEqual(bytes(1));
	});

	it.each(["plain", "wrapped", "extended"])("a marked %s page keeps the original bytes and both valid pictures in the safety copy", async kind => {
		const { files, store } = seeded();
		const page = {
			...sheet("page", []),
			strokes: [mark("old")],
			images: [img("a"), null, { id: "" }, { id: "../bad" }, img("b", 5)],
		};
		const original = "\ufeff" + JSON.stringify(kind === "extended"
			? { ...page, flushBase: null, page: 7 }
			: kind === "plain" ? page : { page, flushBase: null });
		files.set(home + "/page.json", original);
		const kept = await store.preserve("page", "restore");
		expect(kept).toBeTruthy();
		expect(files.get(kept!)).toBe(original);
		expect(files.get(home + "/page.json")).toBe(original);
		expect(files.get(home + "/trash/page+a.hwi")).toEqual(bytes(1));
		expect(files.get(home + "/trash/page+b.hwi")).toEqual(bytes(2));
	});

	it.each(["plain", "wrapped"])("skips unsafe image ids and carries the valid companions of a %s page without changing its ink", async (kind) => {
		const { files, adapter } = seeded();
		const page = {
			...sheet("page", []),
			strokes: [mark("old")],
			images: [null, { id: 1 }, { id: "" }, img("a"), { id: "../bad" }, img("b", 5)],
		};
		const original = JSON.stringify(kind === "plain" ? page : { page, flushBase: null });
		files.set(home + "/page.json", original);
		await migrateInkFolder(adapter, home, "handwriting");
		expect(files.get("handwriting/page+a.hwi")).toEqual(bytes(1));
		expect(files.get("handwriting/page+b.hwi")).toEqual(bytes(2));
		expect(files.get("handwriting/page.json")).toBe(original);
	});

	async function open() {
		const v = vault(), s = new InlineInkStore();
		let target = "page";
		const old = { ...sheet(target, []), strokes: [mark("old")] };
		v.files.set(home + "/page.json", serializePage(old));
		const notice = vi.fn();
		v.store.onWriteError = notice;
		s.attachHost({
			readPageId: () => target, claimId: vi.fn(), notify: vi.fn(),
			loadSidecar: id => v.store.load(id),
			scheduleSidecar: (id, page) => v.store.schedule(id, page),
			scheduleSidecarNow: (id, page) => v.store.saveNow(id, page),
			sidecarLanded: page => v.store.hasLanded(page),
		});
		await s.ensureLoaded(file);
		const rec = s.record(file);
		const { insertNoteImages } = await import("./NoteImageStore");
		const add = (id = "a") => {
			expect(insertNoteImages(s, s.captureHistoryIdentity(file), v.store,
				[{ image: img(id), bytes: bytes(3) }])).not.toBeNull();
		};
		const draw = (id = "new") => {
			s.commit(file, mark(id));
		};
		const change = () => { target = "next"; s.reassignPage(file, target, "owner.md"); };
		const reopen = async () => (await new PageStore({ vault: { adapter: v.adapter } }).load(target))?.data;
		return { ...v, s, rec, notice, add, draw, change, reopen };
	}

	for (const fault of ["fails", "stalls"] as const) {
		for (const reassign of [false, true]) {
			it.each(["ordinary", "hide", "quit"])("image " + fault + (reassign ? " after id change" : "") + " at %s", async flush => {
				const v = await open();
				const old = JSON.parse(await v.adapter.read(home + "/page.json")).strokes[0];
				v.adapter.appendBinary.mockImplementation(async () => {
					if (fault === "fails") throw new Error("full");
					await new Promise<void>(() => {});
				});
				v.add();
				await vi.advanceTimersByTimeAsync(0);
				expect(v.adapter.appendBinary).toHaveBeenCalledTimes(1);
				if (reassign) v.change();
				v.draw();
				if (flush === "ordinary") await vi.advanceTimersByTimeAsync(700);
				else if (flush === "hide") v.store.flushDispatch();
				else {
					const quit = v.s.settle().then(() => v.store.flush());
					await vi.advanceTimersByTimeAsync(0);
					expect(v.s.pendingPersists.size).toBe(0);
					await quit;
				}
				await vi.advanceTimersByTimeAsync(0);
				const disk = await v.reopen();
				expect(disk?.strokes.map(stroke => stroke.id)).toEqual(["old", "new"]);
				expect(disk?.images).toEqual([]);
				expect(JSON.parse(await v.adapter.read(home + (reassign ? "/next.json" : "/page.json"))).strokes[0]).toEqual(old);
				expect(v.s.images(file)).toHaveLength(1);
				if (reassign) expect(parsePage(await v.adapter.read(home + "/page.json"), "page").data.images).toEqual([]);
			});
		}
	}

	it.each(["Invalid image identity", "Binary read unavailable", "Binary write unavailable", "Image copy differs", "adapter"])(
		"keeps the existing save notice for %s", async fault => {
			const v = await open();
			const path = home + "/page+a.hwi";
			const { imagePath } = await import("./NoteImageFiles");
			if (fault === "Invalid image identity") {
				v.adapter.appendBinary.mockImplementation(async () => {
					imagePath(home, "page", "../bad");
				});
			} else if (fault === "Binary read unavailable") Reflect.deleteProperty(v.adapter, "readBinary");
			else if (fault === "Binary write unavailable") Reflect.deleteProperty(v.adapter, "appendBinary");
			else if (fault === "Image copy differs") v.files.set(path, bytes(4));
			else v.adapter.appendBinary.mockRejectedValue(new Error("full"));
			v.add();
			for (let n = 1; n < WRITE_ATTEMPTS; ++n) {
				await vi.advanceTimersByTimeAsync(WRITE_RETRY_MS - 1);
				expect(v.notice).not.toHaveBeenCalled();
				if (fault === "adapter") expect(v.adapter.appendBinary).toHaveBeenCalledTimes(n);
				await vi.advanceTimersByTimeAsync(1);
			}
			expect(v.notice).toHaveBeenCalledTimes(1);
			expect(v.notice.mock.calls[0]?.slice(0, 2)).toEqual([v.rec.pageId,
				fault === "adapter" ? "Error: full" : fault === "Invalid image identity" ? home : path]);
			expect(console.error).toHaveBeenCalled();
			v.s.save(file);
			await vi.advanceTimersByTimeAsync(WRITE_RETRY_MS * WRITE_ATTEMPTS);
			expect(v.notice).toHaveBeenCalledTimes(1);
			if (fault === "adapter") expect(v.adapter.appendBinary).toHaveBeenCalledTimes(2 * WRITE_ATTEMPTS);
		});

	it("keeps the place through reload and saves it on verification without another stroke", async () => {
		const v = await open();
		let allow!: () => void;
		v.adapter.appendBinary.mockImplementation(async (path, b) => {
			await new Promise<void>(done => { allow = done; });
			v.files.set(path, b);
		});
		v.add();
		v.draw();
		await vi.advanceTimersByTimeAsync(700);
		expect((await v.reopen())?.strokes).toHaveLength(2);
		await v.s.reloadExternal(file);
		expect(v.s.images(file)).toHaveLength(1);
		allow();
		await vi.advanceTimersByTimeAsync(700);
		const disk = await v.reopen();
		expect(disk?.images).toEqual([img("a", 0)]);
		expect(disk?.strokes).toHaveLength(2);
	});

	it("carries only a duplicate note's unverified images when the shared id goes away", async () => {
		const v = await open();
		v.rec.duplicateLocked = true;
		v.add();
		v.s.host!.readPageId = () => "fresh";
		v.s.handleDeclaimed(file);
		await vi.advanceTimersByTimeAsync(700);
		expect(v.s.images(file)).toEqual([img("a", 0)]);
		expect(v.files.get(home + "/fresh+a.hwi")).toEqual(bytes(3));
		const next = await new PageStore({ vault: { adapter: v.adapter } }).load("fresh");
		expect(next?.data.images).toEqual([img("a", 0)]);
		expect(next?.data.strokes).toEqual([]);
		expect((await v.reopen())?.strokes.map(i => i.id)).toEqual(["old"]);
	});

	it("keeps a moved placement owed when the sidecar failed after verification", async () => {
		const v = await open();
		const api = await import("./NoteImageStore");
		const first = v.adapter.write;
		v.adapter.write = async (p, text) => {
			if (p.includes("/+image-")) return first(p, text);
			throw new Error("full");
		};
		v.add();
		await vi.advanceTimersByTimeAsync(0);
		expect(v.files.get(home + "/page+a.hwi")).toEqual(bytes(3));
		expect(api.imagesDirty(v.rec)).toBe(true);
		const moved = { ...img("a", 0), x: 33 };
		expect(api.applyImageChange(v.rec, { before: [img("a", 0)], after: [moved] })).toBe(true);
		await v.s.reloadExternal(file);
		expect(v.s.images(file)).toEqual([moved]);
		v.adapter.write = first;
		v.draw();
		await vi.advanceTimersByTimeAsync(700);
		const disk = await v.reopen();
		expect(disk?.images).toEqual([moved]);
		expect(disk?.strokes.map(i => i.id)).toEqual(["old", "new"]);
		expect(v.adapter.appendBinary).toHaveBeenCalledOnce();
	});

	it("does not wait on another image from the same page", async () => {
		const v = await open();
		v.adapter.appendBinary.mockImplementationOnce(() => new Promise<void>(() => {}));
		v.add();
		await vi.advanceTimersByTimeAsync(0);
		v.add("b");
		v.draw();
		await vi.advanceTimersByTimeAsync(700);
		const disk = await v.reopen();
		expect(disk?.images).toEqual([img("b", 1)]);
		expect(disk?.strokes.map(i => i.id)).toEqual(["old", "new"]);
		expect(v.s.images(file)).toHaveLength(2);
	});

	it("keeps note bytes and old ink through insert, move, resize, delete, undo and reopen", async () => {
		const v = await open();
		const note = "---\r\nhandwriting-page-id: page\r\n---\r\n![[a.png]]\r\n";
		v.files.set(file, note);
		const { applyImageChange } = await import("./NoteImageStore");
		const { placed } = await import("./NoteImage");
		const old = JSON.parse(await v.adapter.read(home + "/page.json")).strokes;
		const first = img("a", 0), moved = placed({ ...first, x: 13.529 });
		const resized = placed({ ...moved, width: 56.321, height: 42.241 });
		v.add();
		for (const [before, after] of [[null, [first]], [[first], [moved]], [[moved], [resized]], [[resized], []], [[], [resized]]] as const) {
			if (before) {
				expect(applyImageChange(v.rec, { before: [...before], after: [...after] })).toBe(true);
				v.s.save(file);
			}
			await vi.advanceTimersByTimeAsync(700);
			expect((await v.reopen())?.images).toEqual(after);
			expect(await v.adapter.read(file)).toBe(note);
			expect(JSON.parse(await v.adapter.read(home + "/page.json")).strokes).toEqual(old);
			expect(v.files.get(home + "/page+a.hwi")).toEqual(bytes(3));
		}
	});

	it("verifies in the current folder if the ink moves during a binary write", async () => {
		const v = await open();
		let finish!: () => void;
		v.adapter.appendBinary.mockImplementationOnce(async (p, b) => {
			await new Promise<void>(done => { finish = done; });
			v.files.set(p, b);
		});
		v.add();
		await vi.advanceTimersByTimeAsync(0);
		await v.store.flush();
		await migrateInkFolder(v.adapter, home, "handwriting");
		v.store.useInkFolder("handwriting");
		v.draw();
		await vi.advanceTimersByTimeAsync(700);
		const disk = async () => parsePage(await v.adapter.read("handwriting/page.json"), "page").data;
		expect((await disk()).strokes.map(s => s.id)).toEqual(["old", "new"]);
		expect((await disk()).images).toEqual([]);
		finish();
		await vi.advanceTimersByTimeAsync(WRITE_RETRY_MS * WRITE_ATTEMPTS);
		expect(v.files.get("handwriting/page+a.hwi")).toEqual(bytes(3));
		expect((await disk()).images).toEqual([img("a", 0)]);
	});

	it("never writes an image whose destination cannot be checked", async () => {
		const v = await open();
		Reflect.deleteProperty(v.adapter, "readBinary");
		v.add();
		await vi.advanceTimersByTimeAsync(WRITE_RETRY_MS * WRITE_ATTEMPTS);
		expect(v.adapter.appendBinary).not.toHaveBeenCalled();
		expect((await v.reopen())?.images).toEqual([]);
	});

	it("can stage an image where the host lacks randomUUID", async () => {
		const v = await open();
		vi.stubGlobal("crypto", {});
		v.add();
		await vi.advanceTimersByTimeAsync(WRITE_RETRY_MS * WRITE_ATTEMPTS);
		expect(v.files.get(home + "/page+a.hwi")).toEqual(bytes(3));
		expect((await v.reopen())?.images).toEqual([img("a", 0)]);
	});

	it("a short write never claims the name and the next attempt succeeds", async () => {
		const v = await open();
		const key = home + "/page+a.hwi";
		v.adapter.appendBinary.mockImplementationOnce(async (p, b) => {
			v.files.set(p, b.slice(0, 1));
		});
		v.add();
		await vi.advanceTimersByTimeAsync(0);
		expect(v.files.has(key)).toBe(false);
		await vi.advanceTimersByTimeAsync(WRITE_RETRY_MS * WRITE_ATTEMPTS);
		expect(v.files.get(key)).toEqual(bytes(3));
		expect((await v.reopen())?.images).toEqual([img("a", 0)]);
		expect([...v.files.keys()].filter(p => p.includes("+image-"))).toEqual([]);
	});

	it("never replaces a synced copy while new bytes are in flight", async () => {
		const v = await open();
		const key = home + "/page+a.hwi";
		v.adapter.appendBinary.mockImplementationOnce(async (p, b) => {
			v.files.set(key, bytes(9));
			v.files.set(p, b);
		});
		v.add();
		await vi.advanceTimersByTimeAsync(WRITE_RETRY_MS * WRITE_ATTEMPTS);
		expect(v.files.get(key)).toEqual(bytes(9));
		expect((await v.reopen())?.images).toEqual([]);
		expect(v.notice).toHaveBeenCalledTimes(1);
	});

	it("a late old write cannot authorize or delay a new id", async () => {
		const v = await open();
		let finish!: () => void;
		v.adapter.appendBinary.mockImplementationOnce(async (p, b) => {
			await new Promise<void>(done => { finish = done; });
			v.files.set(p, b);
		});
		v.add();
		await vi.advanceTimersByTimeAsync(0);
		v.change();
		v.draw();
		await vi.advanceTimersByTimeAsync(700);
		expect(v.files.get(home + "/next+a.hwi")).toEqual(bytes(3));
		expect((await v.reopen())?.images).toEqual([img("a", 0)]);
		finish();
		await vi.advanceTimersByTimeAsync(700);
		expect((await v.reopen())?.strokes.map(s => s.id)).toEqual(["old", "new"]);
		expect(parsePage(await v.adapter.read(home + "/page.json"), "page").data.images).toEqual([]);
	});
});

describe("pictures travelling with a saved page", () => {
	beforeEach(() => {
		vi.stubGlobal("window", globalThis);
	});
	afterEach(() => {
		vi.unstubAllGlobals();
	});
	it.each(["", "/trash"])("moves a page whose only picture is still in the previous folder %s", async suffix => {
		const { files, dirs, adapter } = vault();
		for (const folder of ["handwriting", home + suffix, "handwriting" + suffix]) dirs.add(folder);
		const name = suffix ? "/page-23.json" : "/page.json";
		const text = serializePage(sheet("page", [img()]));
		files.set(home + suffix + name, text);
		files.set("handwriting" + suffix + "/page+a.hwi", bytes(1));
		const rename = adapter.rename;
		adapter.rename = async (from, to) => {
			if (from === home + suffix + name) expect(files.get("other" + suffix + "/page+a.hwi")).toEqual(bytes(1));
			await rename(from, to);
		};
		await migrateInkFolder(adapter, home, "other");
		expect(files.get("other" + suffix + name)).toBe(text);
		expect(files.get("handwriting" + suffix + "/page+a.hwi")).toEqual(bytes(1));
	});

	it("trashes a page whose only picture is still in the previous folder", async () => {
		const { store, dirs, files } = vault();
		dirs.add("handwriting");
		files.set(home + "/page.json", serializePage(sheet("page", [img()])));
		files.set("handwriting/page+a.hwi", bytes(1));
		expect(await store.remove("page")).toBe(true);
		expect(files.get(home + "/trash/page+a.hwi")).toEqual(bytes(1));
	});

	it.each([false, true])("copies pictures before a page across folders with an occupied target: %s", async beside => {
		const { store, adapter, files, dirs } = seeded();
		const old = files.get(home + "/page.json");
		const other = serializePage(sheet("next", []));
		dirs.add("handwriting");
		store.useInkFolder("handwriting");
		if (beside) files.set("handwriting/next.json", other);
		const id = beside ? "page" : "next";
		const write = adapter.write;
		const snapshots: unknown[] = [];
		adapter.write = async (path, text) => {
			if (text) snapshots.push([files.get("handwriting/" + id + "+a.hwi"), files.get("handwriting/" + id + "+b.hwi")]);
			await write(path, text);
		};
		const result = await store.keepAsideUnder("page", "next", undefined, undefined, true);
		if (result.kind !== "moved") throw Error(result.kind);
		expect(result.to.startsWith("handwriting/next")).toBe(true);
		expect(JSON.parse(await adapter.read(result.to)).pageId).toBe(id);
		expect(snapshots).toEqual([[bytes(1), bytes(2)]]);
		expect(files.has(home + "/next+a.hwi")).toBe(false);
		expect(files.get(home + "/page.json")).toBe(old);
		if (beside) {
			expect(files.get(result.to)).toBe(old);
			expect(files.get("handwriting/next.json")).toBe(other);
			expect(files.has("handwriting/next+a.hwi")).toBe(false);
		}
	});

	it("leaves the source in place when a copy across folders cannot carry its picture", async () => {
		const { store, adapter, files } = seeded();
		store.useInkFolder("handwriting");
		const before = new Map(files);
		adapter.appendBinary.mockRejectedValueOnce(Error("full"));
		await expect(store.keepAsideUnder("page", "next", undefined, undefined, true)).rejects.toThrow();
		expect(files).toEqual(before);
	});

	for (const target of [home, "handwriting"]) for (const route of ["choice", "Find Ink"]) {
		it.each(["different", "identical", "unreadable", "changed picture", "changed page", "single"])(
			"displaced same-ID picture in " + target + " via " + route + " with %s bytes", async phase => {
				const { applyForkDecision, forkHostFor, refreshForks, listForks, resetForks, scanForForks } = await import("../persistence/ForkResolution");
				const { readImageBytes } = await import("./NoteImageFiles");
				const { replaceRow } = await import("../recover/ReplaceInk");
				const { findInkOffPage } = await import("../recover/FindInk");
				const { lookups } = await import("../../test/recover/findHarness");
				const { store, files, dirs, adapter } = vault();
				const other = target === home ? "handwriting" : home;
				dirs.add("handwriting");
				store.useInkFolder(target);
				const live = target + "/page.json", adjacent = target + "/page+a.hwi", prior = other + "/page+a.hwi";
				const old = serializePage(sheet("page", [img()])), blank = sheet("page", []);
				const png = (s: string) => Uint8Array.from(atob(s), c => c.charCodeAt(0)).buffer;
				const red = png("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC");
				const blue = png("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYPgPAAEDAQAIicLsAAAAAElFTkSuQmCC");
				files.set(live, serializePage(blank));
				files.set(other + "/page.json", old);
				files.set(prior, red.slice(0));
				files.set(adjacent, phase === "different" ? blue : red.slice(0));
				await store.load("page");
				await store.saveNow("page", { ...blank, fontRefPx: 24 });
				const kept = [...files.keys()].find(p => p.startsWith(target + "/page.conflict-"))!;
				expect(files.get(kept)).toBe(old);
				expect(files.get(prior)).toEqual(red);
				if (phase === "single") files.delete(adjacent);
				const census = lookups({ page: [file] });
				const pathForNote = (id: string) => id === "page" ? file : null;
				const host = forkHostFor({ adapter, store, pathForNote });
				const list = async () => (await findInkOffPage(adapter, [target, other], census)).rows.find(r => r.path === kept);
				resetForks();
				await refreshForks(host, target);
				const record = listForks().find(r => r.incomingPath === kept);
				expect(record).toMatchObject({ pageId: "page", kept: true, outgoingPath: live });
				const row = await list();
				expect(row).toMatchObject({ canPutBack: true, kind: "conflict" });
				const expected = new Map(files);
				const read = adapter.readBinary;
				let seen = 0;
				adapter.readBinary = async path => {
					const value = await read(path);
					if (path === prior && ++seen === 1) {
						if (phase === "unreadable") throw new Error("unreadable");
						if (phase === "changed picture") { files.set(prior, blue); expected.set(prior, blue); }
						if (phase === "changed page") {
							const changed = serializePage(sheet("page", [{ ...img(), x: 43 }]));
							files.set(kept, changed);
							expected.set(kept, changed);
						}
					}
					return value;
				};
				const take = async () => {
					if (route === "choice") return (await applyForkDecision(host, record!, "take-theirs")).kind === "applied";
					return (await replaceRow(row!, {
						adapter, store, pathForNote, lookups: census, openNote: () => null, openPdf: () => null,
						confirm: async () => true, endGestures: async () => {},
					})).replaced;
				};
				const success = phase === "identical" || phase === "single";
				const applied = await take();
				expect.soft(applied).toBe(success);
				expect.soft(seen).toBeGreaterThan(0);
				adapter.readBinary = read;
				if (!success) {
					expect.soft(files).toEqual(expected);
					expect.soft((await scanForForks(host, target)).map(r => r.incomingPath)).toContain(kept);
					expect.soft((await list())?.canPutBack).toBe(true);
				}
				expect(files.get(prior)).toEqual(expected.get(prior));
				expect(files.get(adjacent)).toEqual(expected.get(adjacent));
				const cold = vault();
				cold.store.useInkFolder(target);
				for (const dir of dirs) cold.dirs.add(dir);
				for (const [p, v] of files) cold.files.set(p, typeof v === "string" ? v : v.slice(0));
				const page = (await cold.store.load("page", { restore: false }))!.data;
				expect(page.images).toEqual(success ? [img()] : []);
				if (success) expect(await readImageBytes(cold.store, "page", "a")).toEqual(red);
				await cold.store.saveNow("page", { ...page, fontRefPx: 32 });
				expect(parsePage(await cold.adapter.read(live), "page").data.images).toEqual(page.images);
				if (success) expect(await readImageBytes(cold.store, "page", "a")).toEqual(red);
				else expect(cold.files.get(kept)).toBe(expected.get(kept));
				resetForks();
			});
	}

	for (const target of [home, "handwriting"]) for (const route of ["choice", "Find Ink"]) {
		it.each(["after save", "returning prior", "adjacent only", "changed mark", "new owner", "changed prior", ...(route === "choice" ? ["new offer"] : [])])(
			 "competing same-ID picture in " + target + " via " + route + " with %s bytes", async phase => {
				const { applyForkDecision, forkHostFor, refreshForks, listForks, resetForks, scanForForks, recordFork } = await import("../persistence/ForkResolution");
				const { readImageBytes } = await import("./NoteImageFiles");
				const { replaceRow } = await import("../recover/ReplaceInk");
				const { findInkOffPage } = await import("../recover/FindInk");
				const { lookups } = await import("../../test/recover/findHarness");
				const { store, files, dirs, adapter } = vault();
				const other = target === home ? "handwriting" : home;
				dirs.add("handwriting");
				store.useInkFolder(target);
				const live = target + "/page.json", adjacent = target + "/page+a.hwi", prior = other + "/page+a.hwi";
				const old = serializePage(sheet("page", [img()])), blank = sheet("page", []);
				const png = (s: string) => Uint8Array.from(atob(s), c => c.charCodeAt(0)).buffer;
				const red = png("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC");
				const blue = png("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYPgPAAEDAQAIicLsAAAAAElFTkSuQmCC");
				files.set(live, serializePage(blank));
				files.set(other + "/page.json", old);
				files.set(prior, phase === "adjacent only" ? blue.slice(0) : red.slice(0));
				const duringRead = phase === "changed mark" || phase === "new owner" || phase === "changed prior" || phase === "new offer";
				files.set(adjacent, duringRead || phase === "after save" ? red.slice(0) : blue.slice(0));
				await store.load("page");
				await store.saveNow("page", { ...blank, fontRefPx: 24 });
				const kept = [...files.keys()].find(p => p.startsWith(target + "/page.conflict-"))!;
				expect(files.get(kept)).toBe(old);
				expect(files.get(prior)).toEqual(phase === "adjacent only" ? blue : red);
				if (phase === "after save" || duringRead) files.delete(adjacent);
				else files.delete(prior);
				const saved = store.saveNow.bind(store);
				let injected = false;
				let written = false;
				let owner: string = file;
				vi.spyOn(store, "saveNow").mockImplementation(async (id, data, writer) => {
					await saved(id, data, writer);
					written = true;
					if (phase === "after save" && !injected) {
						expect(files.has(adjacent)).toBe(false);
						files.set(adjacent, blue.slice(0));
						injected = true;
					}
				});
				const census = lookups({ page: [file] });
				const pathForNote = (id: string) => id === "page" ? owner : null;
				const host = forkHostFor({ adapter, store, pathForNote });
				const list = async () => (await findInkOffPage(adapter, [target, other], census)).rows.find(r => r.path === kept);
				resetForks();
				await refreshForks(host, target);
				const record = listForks().find(r => r.incomingPath === kept);
				expect(record).toMatchObject({ pageId: "page", kept: true, outgoingPath: live });
				const newer = { ...record!, at: record!.at + 1 };
				const row = await list();
				expect(row).toMatchObject({ canPutBack: true, kind: "conflict" });
				const inventory = () => [...files].map(([p,v]) => [p, typeof v === "string" ? v : Array.from(new Uint8Array(v))]);
				const before = inventory();
				const observations: unknown[] = [];
				for (const method of ["read", "readBinary", "exists", "stat"] as const) {
					const original = adapter[method].bind(adapter);
					Object.assign(adapter, { [method]: async (p: string) => {
						const v = await original(p);
						if (written && duringRead && !injected && method === "read" && p === live) {
							if (phase === "new owner") owner = "moved.md";
							if (phase === "new offer") recordFork(newer);
							if (phase === "changed mark") store.scheduled.set("page", (store.scheduled.get("page") ?? 0) + 1);
							if (phase === "changed prior") files.set(prior, blue.slice(0));
							injected = true;
						}
						observations.push([method, p, v instanceof ArrayBuffer ? Array.from(new Uint8Array(v)) : v]);
						return v;
					} });
				}
				const take = async () => {
					if (route === "choice") return (await applyForkDecision(host, record!, "take-theirs")).kind === "applied";
					return (await replaceRow(row!, {
						adapter, store, pathForNote, lookups: census, openNote: () => null, openPdf: () => null,
						confirm: async () => true, endGestures: async () => {},
					})).replaced;
				};
				const applied = await take();
				const atDecision = inventory();
				if (phase === "new offer") expect.soft(listForks().find(r => r.incomingPath === kept)).toBe(newer);
				if (phase === "returning prior") files.set(prior, red.slice(0));
				const listed = (await scanForForks(host, target)).some(r => r.incomingPath === kept);
				const findable = (await list())?.canPutBack === true;
				const cold = vault();
				cold.store.useInkFolder(target);
				for (const dir of dirs) cold.dirs.add(dir);
				for (const [p, v] of files) cold.files.set(p, typeof v === "string" ? v : v.slice(0));
				const page = (await cold.store.load("page", { restore: false }))!.data;
				const visible = page.images.length ? await readImageBytes(cold.store, "page", "a") : null;
				console.info("LATE_PICTURE", JSON.stringify({ target, route, phase, before, observations, atDecision, listed, findable, applied,
					visible: visible && Array.from(new Uint8Array(visible)), after: inventory() }));
				expect(injected).toBe(phase === "after save" || duringRead);
				const taken = phase === "adjacent only" || phase === "returning prior";
				expect.soft(applied).toBe(taken);
				expect.soft(listed).toBe(!taken);
				expect.soft(findable).toBe(!taken);
				if (duringRead) expect(files.has(adjacent)).toBe(false);
				else expect(files.get(adjacent)).toEqual(blue);
				if (phase !== "adjacent only") expect(files.get(prior)).toEqual(phase === "changed prior" ? blue : red);
				if (phase === "after save" || taken || duringRead) {
					expect(page.images).toEqual([img()]);
					expect(visible).toEqual(duringRead && phase !== "changed prior" ? red : blue);
				}
				if (!taken) expect.soft(files.get(kept)).toBe(old);
				if (phase === "returning prior") {
					const now = inventory().map(([, v]) => JSON.stringify(v));
					for (const [p, v] of before) expect(now, "bytes of " + p + " no longer on disk").toContain(JSON.stringify(v));
					expect(now).toContain(JSON.stringify(old));
				}
				await cold.store.saveNow("page", { ...page, fontRefPx: 32 });
				if (visible) expect(await readImageBytes(cold.store, "page", "a")).toEqual(visible);
				if (phase === "returning prior") expect(cold.files.get(prior)).toEqual(red);
				resetForks();
			});
	}

	for (const folder of [home, "handwriting"]) {
		it.each(["first comparison", "picture verification", "unchanged"])(
			"matching picture choice in " + folder + " during %s", async phase => {
				const { applyForkDecision, forkHostFor, listForks, recordFork, refreshForks, resetForks, scanForForks } = await import("../persistence/ForkResolution");
				const { readImageBytes } = await import("./NoteImageFiles");
				const { store, files, dirs, adapter } = vault();
				dirs.add("handwriting");
				store.useInkFolder(folder);
				const live = folder + "/page.json", kept = folder + "/page.conflict-1919.json";
				const picture = (folder === home ? "handwriting" : home) + "/page+a.hwi";
				const data = sheet("page", [img()]);
				const text = serializePage(data);
				files.set(live, text);
				files.set(kept, text);
				files.set(picture, bytes(3));
				await store.load("page");
				const host = forkHostFor({ adapter, store, pathForNote: () => file });
				resetForks();
				await refreshForks(host, folder);
				const original = listForks().find(r => r.incomingPath === kept)!;
				expect(original).toMatchObject({ kept: true, outgoingPath: live });
				const newer = { ...original, at: original.at + 1 };
				const save = vi.spyOn(store, "saveNow"), preserve = vi.spyOn(store, "preserve");
				const events: string[] = [];
				let changed = false;
				const inject = (when: string) => {
					events.push(when);
					if (changed || phase !== when) return;
					changed = true;
					recordFork(newer);
					expect(listForks()).toContain(newer);
				};
				const read = adapter.read, binary = adapter.readBinary;
				adapter.read = async p => {
					const result = await read(p);
					if (p === live) inject("first comparison");
					return result;
				};
				adapter.readBinary = async p => {
					const result = await binary(p);
					if (p === picture) inject("picture verification");
					return result;
				};
				const result = await applyForkDecision(host, original, "take-theirs");
				const registered = listForks().find(r => r.incomingPath === kept);
				const offered = (await scanForForks(host, folder)).some(r => r.incomingPath === kept);
				const initial = files.get(kept);
				const first = events.slice();
				const retry = changed ? await applyForkDecision(host, newer, "take-theirs") : null;
				console.info("MATCHING_CHOICE", JSON.stringify({ folder, phase, first, result, registered, offered, initial, retry,
					live: files.get(live), saved: save.mock.calls.length, preserved: preserve.mock.calls.length }));
				expect(first[0]).toBe("first comparison");
				if (phase !== "first comparison") expect(first).toContain("picture verification");
				expect(changed).toBe(phase !== "unchanged");
				expect.soft(result).toMatchObject({ kind: changed ? "refused" : "applied", stillListed: changed, wrote: false });
				expect.soft(registered).toBe(changed ? newer : undefined);
				expect.soft(offered).toBe(changed);
				expect.soft(initial).toBe(changed ? text : undefined);
				if (changed) expect.soft(retry).toMatchObject({ kind: "applied", stillListed: false, wrote: false });
				expect(listForks()).toEqual([]);
				expect(files.has(kept)).toBe(false);
				expect(save).not.toHaveBeenCalled();
				expect(preserve).not.toHaveBeenCalled();
				expect(files.get(live)).toBe(text);
				const cold = vault();
				cold.dirs.add("handwriting");
				cold.store.useInkFolder(folder);
				for (const [p, v] of files) cold.files.set(p, typeof v === "string" ? v : v.slice(0));
				expect((await cold.store.load("page", { restore: false }))!.data.images).toEqual(data.images);
				expect(await readImageBytes(cold.store, "page", "a")).toEqual(bytes(3));
				resetForks();
			});
	}

	for (const target of [home, "handwriting"]) for (const route of ["choice", "Find Ink"]) {
		it.each(["stroke", "order", "text", "attachment", "placement", "unchanged"])(
			"delivered picture page in " + target + " via " + route + " changes %s", async phase => {
				const { applyForkDecision, forkHostFor, listForks, refreshForks, resetForks, scanForForks } = await import("../persistence/ForkResolution");
				const { readImageBytes } = await import("./NoteImageFiles");
				const { packed } = await import("./NoteImageFollow");
				const { replaceRow } = await import("../recover/ReplaceInk");
				const { findInkOffPage } = await import("../recover/FindInk");
				const { lookups } = await import("../../test/recover/findHarness");
				const { store, files, dirs, adapter } = vault();
				dirs.add("handwriting");
				store.useInkFolder(target);
				const prior = target === home ? "handwriting" : home;
				const live = target + "/page.json", kept = target + "/page.conflict-2020.json";
				const picture = prior + "/page+a.hwi";
				const png = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC"), c => c.charCodeAt(0)).buffer;
				const stroke = (id: string, y: number): InkStroke => {
					const points = [{ x: 5.257, y, pressure: 0.5, t: 0 }, { x: 80, y, pressure: 0.8, t: 11 }];
					return { id, points, createdAt: 21, color: "#193284", width: 2, tool: "pen", bbox: computeBBox(points, 4) };
				};
				const link = (dy: number) => packed({ v: 3, id: "group", target: { kind: "image", image: "a" },
					ref: { x: 30, y: 12 }, strokeIds: ["s1", "s2"], shown: { dx: 3, dy } });
				const selected = serializePage({ ...sheet("page", [img()]), strokes: [stroke("s1", 22), stroke("s2", 32)],
					textBoxes: [{ id: "box", x: 1, y: 2.237, width: 160, z: 1 }], attachments: [link(4)] });
				const wanted = parsePage(selected, "page").data;
				expect(wanted.strokes.map(s => s.id)).toEqual(["s1", "s2"]);
				expect(wanted.textBoxes).toHaveLength(1);
				expect(wanted.attachments).toHaveLength(1);
				const content = (p: PageData) => [p.strokes, p.textBoxes, p.images, p.attachments];
				files.set(live, serializePage(sheet("page", [])));
				files.set(kept, selected);
				files.set(picture, png.slice(0));
				await store.load("page");
				const census = lookups({ page: [file] });
				const pathForNote = (id: string) => id === "page" ? file : null;
				const host = forkHostFor({ adapter, store, pathForNote });
				const list = async () => (await findInkOffPage(adapter, [target, prior], census)).rows.find(r => r.path === kept);
				resetForks();
				await refreshForks(host, target);
				const record = listForks().find(r => r.incomingPath === kept)!;
				const row = (await list())!;
				expect(row.canPutBack).toBe(true);
				const saved = store.saveNow.bind(store), read = adapter.read, binary = adapter.readBinary;
				let written = false, hit = false, first = "", final = "", mark = "";
				const events: unknown[] = [];
				vi.spyOn(store, "saveNow").mockImplementation(async (id, page, writer) => {
					await saved(id, page, writer);
					written = true;
					mark = store.fileMark("page");
					events.push(["saved", mark, files.get(live)]);
				});
				adapter.read = async p => {
					const v = await read(p);
					if (written) {
						if (p === live && !first) first = v;
						events.push(["read", p, v]);
					}
					return v;
				};
				adapter.readBinary = async p => {
					const v = await binary(p);
					if (written && first && p === picture && !hit) {
						hit = true;
						const page = parsePage(first, "page").data;
						if (phase === "stroke") page.strokes[0]!.points[1]!.pressure = 0.25;
						if (phase === "order") page.strokes.reverse();
						if (phase === "text") page.textBoxes[0]!.width = 190;
						if (phase === "attachment") page.attachments = [link(7)];
						if (phase === "placement") page.images[0]!.x += 5;
						final = phase === "unchanged" ? first : serializePage(page);
						if (phase !== "unchanged") files.set(live, final);
						events.push(["picture", p, Array.from(new Uint8Array(v)), final, store.fileMark("page")]);
					}
					return v;
				};
				const success = route === "choice" ? (await applyForkDecision(host, record, "take-theirs")).kind === "applied"
					: (await replaceRow(row, { adapter, store, pathForNote, lookups: census, openNote: () => null, openPdf: () => null,
						confirm: async () => true, endGestures: async () => {} })).replaced;
				const registered = listForks().includes(record);
				const listed = (await scanForForks(host, target)).some(r => r.incomingPath === kept);
				const findable = (await list())?.canPutBack === true;
				const cold = vault();
				cold.store.useInkFolder(target);
				cold.dirs.add("handwriting");
				for (const [p, v] of files) cold.files.set(p, typeof v === "string" ? v : v.slice(0));
				const opened = (await cold.store.load("page", { restore: false }))!.data;
				const visible = await readImageBytes(cold.store, "page", "a");
				console.info("DELIVERED_PAGE", JSON.stringify({ target, route, phase, first, final, mark, selected, events,
					success, registered, listed, findable, opened, visible: visible && Array.from(new Uint8Array(visible)) }));
				expect(hit).toBe(true);
				expect(store.fileMark("page")).toBe(mark);
				expect(content(parsePage(first, "page").data)).toEqual(content(wanted));
				const clean = phase === "unchanged";
				if (!clean) expect(content(opened)).not.toEqual(content(wanted));
				if (phase !== "placement") expect(opened.images).toEqual(wanted.images);
				expect(content(opened)).toEqual(content(parsePage(final, "page").data));
				expect(files.get(live)).toBe(final);
				expect(files.get(picture)).toEqual(png);
				expect(visible).toEqual(png);
				expect.soft(success).toBe(clean);
				expect.soft(listed).toBe(!clean);
				expect.soft(findable).toBe(!clean);
				if (route === "choice") expect.soft(registered).toBe(!clean);
				if (!clean) expect.soft(files.get(kept)).toBe(selected);
				await cold.store.saveNow("page", { ...opened, fontRefPx: 36 });
				expect(content(parsePage(await cold.adapter.read(live), "page").data)).toEqual(content(opened));
				expect(await readImageBytes(cold.store, "page", "a")).toEqual(png);
				resetForks();
			});
	}

	it.each(["available", "unreadable", "different"])("keeps displaced ink and announces it when its picture is %s", async state => {
		const { store, files, dirs, adapter } = vault();
		dirs.add("handwriting");
		const stale = serializePage(sheet("page", [img()]));
		const winner = sheet("page", []);
		files.set(home + "/page.json", serializePage(winner));
		files.set("handwriting/page.json", stale);
		files.set("handwriting/page+a.hwi", bytes(1));
		if (state === "different") files.set(home + "/page+a.hwi", bytes(9));
		const read = adapter.readBinary;
		let attempted = false;
		adapter.readBinary = async path => {
			if (path === "handwriting/page+a.hwi") {
				attempted = true;
				if (state === "unreadable") throw Error("unreadable");
			}
			return read(path);
		};
		const rename = adapter.rename;
		let atRename: unknown;
		adapter.rename = async (from, to) => {
			if (from === "handwriting/page.json") atRename = files.get(home + "/page+a.hwi");
			await rename(from, to);
		};
		const announced = vi.fn();
		store.onConflict = announced;
		await store.load("page");
		const saved = { ...winner, fontRefPx: 24 };
		await store.saveNow("page", saved);
		const kept = [...files.keys()].find(name => name.startsWith(home + "/page.conflict-"));
		expect(kept).toBeDefined();
		expect(files.get(kept!)).toBe(stale);
		expect(announced).toHaveBeenCalledWith("page", kept);
		expect(files.get(home + "/page.json")).toBe(serializePage(saved));
		expect(files.get("handwriting/page+a.hwi")).toEqual(bytes(1));
		expect(attempted).toBe(true);
		expect(atRename).toEqual(state === "unreadable" ? undefined : bytes(state === "different" ? 9 : 1));
	});

	it.each([["../page", "a"], ["page", "a/b"]])("rejects unsafe picture ids before resolving %s and %s", async (page, id) => {
		const { store, files } = vault();
		const resolve = vi.spyOn(store, "resolvePath");
		const { writeImageBytes } = await import("./NoteImageFiles");
		await expect(writeImageBytes(store, page, id, bytes(1))).rejects.toMatchObject({ path: store.folder, detail: "Invalid image identity" });
		expect(resolve).not.toHaveBeenCalled();
		expect(files.size).toBe(0);
	});

	it("moves a damaged page without using an unsafe owner to look up pictures", async () => {
		const { files, adapter } = seeded();
		const text = JSON.stringify({ schemaVersion: 1, pageId: "../unsafe", images: [null, { id: "a" }], strokes: [] });
		files.set(home + "/page.conflict-123.json", text);
		await migrateInkFolder(adapter, home, "handwriting");
		expect(files.get("handwriting/page.conflict-123.json")).toBe(text);
		expect(files.get("handwriting/page+a.hwi")).toEqual(bytes(1));
	});

	it("tries a waiting picture write even if the previous append failed", async () => {
		const { store, files, adapter } = vault();
		const { writeImageBytes } = await import("./NoteImageFiles");
		adapter.appendBinary.mockRejectedValueOnce(Error("full"));
		const write = () => writeImageBytes(store, "page", "a", bytes(1));
		const results = await Promise.allSettled([write(), write()]);
		expect(results.map(r => r.status)).toEqual(["rejected", "fulfilled"]);
		expect(files.get(home + "/page+a.hwi")).toEqual(bytes(1));
		expect(adapter.appendBinary).toHaveBeenCalledTimes(2);
	});

	it("reports the original verification error if scratch cleanup fails", async () => {
		const { store, files, adapter } = vault();
		const { writeImageBytes } = await import("./NoteImageFiles");
		adapter.appendBinary.mockImplementationOnce(async path => { files.set(path, bytes(9)); });
		vi.spyOn(adapter, "remove").mockRejectedValueOnce(Error("busy"));
		await expect(writeImageBytes(store, "page", "a", bytes(1))).rejects.toMatchObject({
			path: home + "/page+a.hwi", detail: "Image copy differs",
		});
		expect(adapter.remove).toHaveBeenCalledOnce();
		expect(files.has(home + "/page+a.hwi")).toBe(false);
	});

	it("lists picture diagnostics after export and before ink", async () => {
		const { readFileSync } = await import("node:fs");
		const rows = readFileSync("src/i18n/raw-text-allowlist.txt", "utf8").split("\n");
		const groups = rows.map(row => row.split("/")[1]).filter(name => ["export", "images", "ink"].includes(name!));
		expect([...new Set(groups)]).toEqual(["export", "images", "ink"]);
		expect(groups).toEqual([...groups].sort());
	});
});
