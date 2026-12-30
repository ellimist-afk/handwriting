import { describe, expect, it, vi } from "vitest";
import type { InkStroke } from "../ink/Stroke";
import { emptyPage, type PageData } from "../model/PageData";
import { BoardStore, type BoardRead, type BoardStoreHost } from "./BoardStore";

const stroke = (id: string): InkStroke =>
	({ id, tool: "pen", color: "#000000", width: 2, createdAt: 1, points: [{ x: 0, y: 0, pressure: 0.5, t: 0 }, { x: 10, y: 5, pressure: 0.5, t: 8 }] }) as unknown as InkStroke;

function catchRetires(store: BoardStore, into: Array<Promise<void>>): void {
	const s = store as unknown as { retire(path: string, id: string): Promise<void> };
	const own = s.retire.bind(store);
	s.retire = (path, id) => {
		const work = own(path, id);
		into.push(work);
		return work;
	};
}

const ids = (strokes: readonly InkStroke[]): string[] => strokes.map((s) => s.id);

const read = (data: PageData | undefined): BoardRead | null => (data ? { data } : null);

function rig(opts: { remove?: (id: string) => Promise<boolean>; failRead?: () => boolean } = {}) {
	const owners: Record<string, string> = { "k.board": "B.canvas" };
	const files = new Map<string, PageData>([["k.board", { ...emptyPage("k.board"), surface: "canvas-board", boardPaths: ["B.canvas"], strokes: [stroke("s1")] } as PageData]]);
	const writes: string[] = [];
	const waiting: Array<() => void> = [];
	const timers: Array<() => void> = [];
	let ownerSaves = 0;
	const host: BoardStoreHost = {
		owners: () => owners,
		saveOwners: () => void ownerSaves++,
		newId: () => "n.board",
		load: (id) =>
			new Promise((resolve, reject) => waiting.push(() => (opts.failRead?.() ? reject(new Error("the ink file could not be read")) : resolve(read(files.get(id)))))),
		schedule: (id, page) => void writes.push(`schedule:${id}:${page.strokes.length}`),
		saveNow: async (id, page) => void writes.push(`saveNow:${id}:${page.strokes.length}`),
		landed: () => true,
		remove: opts.remove ?? (async () => true),
		exists: () => false,
		setTimer: (fn) => timers.push(fn),
		clearTimer: () => undefined,
		notice: () => undefined,
	};
	const land = (): Promise<void> => {
		for (const go of waiting.splice(0)) go();
		return Promise.resolve();
	};
	const store = new BoardStore(host);
	const retiring: Array<Promise<void>> = [];
	catchRetires(store, retiring);
	return { store, owners, writes, timers, retiring, land, ownerSaves: () => ownerSaves };
}

describe("board store: one copy per board, counted", () => {
	it("a rename carries the copy and its count: two opens, a rename, one close, and the other pane's ink is still there", async () => {
		const r = rig();
		const one = r.store.open("B.canvas");
		const two = r.store.open("B.canvas");
		await r.land();
		await Promise.all([one, two]);
		r.store.renamed("B.canvas", "C.canvas");
		r.store.close("C.canvas");
		expect(r.store.strokes("C.canvas").map((s) => s.id)).toEqual(["s1"]);
		r.store.close("C.canvas");
		expect(r.store.strokes("C.canvas")).toEqual([]);
	});

	it("a flush or a rename while the file is still being read writes nothing; the read then lands whole, under the new name", async () => {
		const r = rig();
		const opened = r.store.open("B.canvas");
		await r.store.flush("B.canvas");
		r.store.renamed("B.canvas", "C.canvas");
		expect(r.writes).toEqual([]);
		await r.land();
		expect((await opened).map((s) => s.id)).toEqual(["s1"]);
		expect(r.store.strokes("C.canvas").map((s) => s.id)).toEqual(["s1"]);
	});

	it("a stroke while the file is still being read writes nothing; the read then lands whole, and the next stroke keeps it", async () => {
		const r = rig();
		const opened = r.store.open("B.canvas");
		r.store.commit("B.canvas", [stroke("x")]);
		expect(r.writes, "written while the read is out").toEqual([]);
		await r.land();
		const strokes = await opened;
		expect(ids(strokes)).toEqual(["s1"]);
		r.store.commit("B.canvas", [...strokes, stroke("s2")]);
		expect(r.writes).toEqual(["schedule:k.board:2"]);
	});

	it("a failed read, then a reopen: the reopen reads the file afresh, and the next stroke keeps the file's strokes", async () => {
		let fail = true;
		const r = rig({ failRead: () => fail });
		const first = r.store.open("B.canvas").then(
			() => null,
			(err: unknown) => err
		);
		await r.land();
		expect(await first).toBeInstanceOf(Error);
		fail = false;
		const again = r.store.open("B.canvas").then(ids, (err: unknown) => err);
		await r.land();
		expect(await again, "the reopen reads the file afresh").toEqual(["s1"]);
		r.store.commit("B.canvas", [...r.store.strokes("B.canvas"), stroke("s2")]);
		expect(r.writes, "the next stroke keeps the file's strokes").toEqual(["schedule:k.board:2"]);
	});
});

function twoBoards(opts: { lists?: boolean; bEmpty?: boolean } = {}) {
	const owners: Record<string, string> = opts.bEmpty ? { "a.board": "A.canvas" } : { "a.board": "A.canvas", "b.board": "B.canvas" };
	const page = (id: string, path: string, s: string): PageData =>
		({ ...emptyPage(id), surface: "canvas-board", boardPaths: [path], strokes: [stroke(s)], unknownTop: { base: id } }) as PageData;
	const files = new Map<string, PageData>([["a.board", page("a.board", "A.canvas", "a1")]]);
	if (!opts.bEmpty) files.set("b.board", page("b.board", "B.canvas", "b1"));
	const released: Record<string, true> = {};
	const standing = new Set(["A.canvas", "B.canvas"]);
	const trashed: string[] = [];
	const timers: Array<(() => void) | null> = [];
	let saved: Record<string, string> = { ...owners };
	let savedReleased: Record<string, true> = { ...released };
	const host: BoardStoreHost = {
		owners: () => owners,
		released: () => released,
		saveOwners: () => void ((saved = { ...owners }), (savedReleased = { ...released })),
		newId: () => "n.board",
		load: async (id) => read(files.get(id)),
		schedule: (id, p) => void files.set(id, p),
		saveNow: async (id, p) => void files.set(id, p),
		landed: () => true,
		remove: async (id) => {
			trashed.push(id);
			return files.delete(id);
		},
		exists: (path) => standing.has(path),
		setTimer: (fn) => timers.push(fn),
		clearTimer: (handle) => void (timers[handle - 1] = null),
		notice: () => undefined,
		...(opts.lists ? { listIds: async () => [...files.keys()] } : {}),
	};
	const store = new BoardStore(host);
	const retiring: Array<Promise<void>> = [];
	catchRetires(store, retiring);
	return {
		store,
		owners,
		files,
		trashed,
		del: (path: string): void => {
			standing.delete(path);
			store.deleted(path);
		},
		move: (from: string, to: string): void => {
			standing.delete(from);
			standing.add(to);
			store.renamed(from, to);
		},
		back: (path: string): void => {
			standing.add(path);
			store.created(path);
		},
		graceEnds: async (): Promise<void> => {
			const due = timers.splice(0).filter((fn): fn is () => void => fn !== null);
			for (const fn of due) fn();
			expect(retiring, "a grace end that ran did not reach the store's own work").toHaveLength(due.length);
			await Promise.all(retiring.splice(0));
		},
		inFile: (id: string): string[] => ids(files.get(id)?.strokes ?? []),
		saved: (): Record<string, string> => ({ ...saved }),
		restart: (): BoardStore => {
			store.cancelPendingDeletes();
			const next = { ...saved };
			const nextReleased = { ...savedReleased };
			const again = new BoardStore({
				...host,
				owners: () => next,
				released: () => nextReleased,
				saveOwners: () => void ((saved = { ...next }), (savedReleased = { ...nextReleased })),
			});
			catchRetires(again, retiring);
			return again;
		},
	};
}

describe("board store: a board renamed onto a deleted board's path in the grace", () => {
	it("B renamed onto deleted A's path shows B's strokes, in the grace and after; at grace end one claim, B's, and A's file goes to the ink trash", async () => {
		const r = twoBoards();
		r.del("A.canvas");
		r.move("B.canvas", "A.canvas");
		expect(ids(await r.store.open("A.canvas")), "in the grace").toEqual(["b1"]);
		r.store.commit("A.canvas", [...r.store.strokes("A.canvas"), stroke("b2")]);
		await r.graceEnds();
		expect(r.trashed, "A's file").toEqual(["a.board"]);
		expect(r.owners, "one claim").toEqual({ "b.board": "A.canvas" });
		r.store.commit("A.canvas", [...r.store.strokes("A.canvas"), stroke("b3")]);
		expect(r.inFile("b.board"), "B's file after the grace, its pane still open").toEqual(["b1", "b2", "b3"]);
		expect(r.files.get("b.board")?.unknownTop, "B's file keeps its base").toEqual({ base: "b.board" });
		r.store.close("A.canvas");
		expect(ids(await r.store.open("A.canvas")), "opened again after the grace").toEqual(["b1", "b2", "b3"]);
	});

	it("B renamed onto deleted A's path, then on to C, in the grace: its ink follows, A's file still goes to the ink trash, and nothing claims A's path", async () => {
		const r = twoBoards();
		r.del("A.canvas");
		r.move("B.canvas", "A.canvas");
		await r.store.open("A.canvas");
		r.move("A.canvas", "C.canvas");
		expect(ids(r.store.strokes("C.canvas")), "the open copy").toEqual(["b1"]);
		expect(r.owners["b.board"], "B's claim").toBe("C.canvas");
		await r.graceEnds();
		expect(r.trashed, "A's file").toEqual(["a.board"]);
		expect(r.owners, "the claims").toEqual({ "b.board": "C.canvas" });
		expect(r.store.idForPath("A.canvas")).toBeNull();
		r.store.close("C.canvas");
		expect(ids(await r.store.open("C.canvas")), "opened again after the grace").toEqual(["b1"]);
	});

	it("B renamed onto deleted A's path, then on to C, then A back at its path in the grace: A shows its strokes, in the grace and after, its file stays, and one claim on A's path", async () => {
		const r = twoBoards();
		r.del("A.canvas");
		r.move("B.canvas", "A.canvas");
		r.move("A.canvas", "C.canvas");
		r.back("A.canvas");
		expect(ids(await r.store.open("A.canvas")), "in the grace").toEqual(["a1"]);
		await r.graceEnds();
		expect(r.trashed, "trashed").toEqual([]);
		expect(r.owners, "the claims").toEqual({ "a.board": "A.canvas", "b.board": "C.canvas" });
		r.store.close("A.canvas");
		expect(ids(await r.store.open("A.canvas")), "opened again after the grace").toEqual(["a1"]);
	});

	it("the deleted board's id claims another path by grace end, the board renamed onto its path standing there: its file stays", async () => {
		const r = twoBoards();
		r.del("A.canvas");
		r.move("B.canvas", "A.canvas");
		r.owners["a.board"] = "Z.canvas";
		await r.graceEnds();
		expect(r.trashed, "trashed").toEqual([]);
		expect(r.owners).toEqual({ "a.board": "Z.canvas", "b.board": "A.canvas" });
	});

	it("B renamed onto deleted A's path, then deleted in A's grace: at grace end both files go to the ink trash, nothing claims A's path, and a new board there opens blank", async () => {
		const r = twoBoards();
		r.del("A.canvas");
		r.move("B.canvas", "A.canvas");
		r.del("A.canvas");
		await r.graceEnds();
		expect(r.trashed, "trashed").toEqual(["a.board", "b.board"]);
		expect(r.owners, "the claims").toEqual({});
		r.back("A.canvas");
		expect(ids(await r.store.open("A.canvas")), "a new board at A's path").toEqual([]);
	});

	it("B renamed onto deleted A's path, deleted in A's grace, and the delete undone: B keeps its ink and claim, and A's file still goes to the ink trash", async () => {
		const r = twoBoards();
		r.del("A.canvas");
		r.move("B.canvas", "A.canvas");
		r.del("A.canvas");
		r.back("A.canvas");
		await r.graceEnds();
		expect(r.trashed, "trashed").toEqual(["a.board"]);
		expect(r.owners, "the claims").toEqual({ "b.board": "A.canvas" });
		expect(ids(await r.store.open("A.canvas")), "B at A's path").toEqual(["b1"]);
	});
});

describe("board store: the plugin unloads inside a delete's grace", () => {
	it("B renamed onto deleted A's path, unload in the grace: after a restart A's path opens B's strokes, one claim there, and A's file stays in the ink folder", async () => {
		const r = twoBoards();
		r.del("A.canvas");
		r.move("B.canvas", "A.canvas");
		const next = r.restart();
		await r.graceEnds();
		expect(r.trashed, "nothing goes to the ink trash at unload").toEqual([]);
		expect(r.files.has("a.board"), "A's file in the ink folder").toBe(true);
		expect(r.saved(), "the saved claims").toEqual({ "b.board": "A.canvas" });
		expect(ids(await next.open("A.canvas")), "A's path after the restart").toEqual(["b1"]);
	});

	it("the same with a host that lists its ink folder: after a restart A's path opens B's strokes only, and A's file is not joined into B's", async () => {
		const r = twoBoards({ lists: true });
		r.del("A.canvas");
		r.move("B.canvas", "A.canvas");
		const next = r.restart();
		await r.graceEnds();
		expect(r.saved(), "the saved claims").toEqual({ "b.board": "A.canvas" });
		expect(ids(await next.open("A.canvas")), "A's path after the restart").toEqual(["b1"]);
		expect(r.inFile("b.board"), "B's file").toEqual(["b1"]);
		expect(r.files.has("a.board"), "A's file in the ink folder").toBe(true);
	});

	it("the same with B empty, no ink yet, on a host that lists its ink folder: after a restart A's path opens no strokes and claims nothing, and A's file stays", async () => {
		const r = twoBoards({ lists: true, bEmpty: true });
		r.del("A.canvas");
		r.move("B.canvas", "A.canvas");
		const next = r.restart();
		await r.graceEnds();
		expect(r.saved(), "the saved claims").toEqual({});
		expect(ids(await next.open("A.canvas")), "A's path after the restart").toEqual([]);
		expect(next.idForPath("A.canvas"), "a claim on A's path").toBeNull();
		expect(r.files.has("a.board"), "A's file in the ink folder").toBe(true);
	});

	it("A deleted, unload in the grace with nothing renamed onto its path: A's claim and file stay", async () => {
		const r = twoBoards();
		r.del("A.canvas");
		const next = r.restart();
		await r.graceEnds();
		expect(r.trashed, "nothing goes to the ink trash at unload").toEqual([]);
		expect(r.files.has("a.board"), "A's file in the ink folder").toBe(true);
		expect(r.saved(), "the saved claims").toEqual({ "a.board": "A.canvas", "b.board": "B.canvas" });
		expect(next.idForPath("A.canvas"), "A's claim").toBe("a.board");
	});
});

describe("board store: a deleted board whose ink cannot go to the ink trash", () => {
	it("the move to the ink trash fails: nothing goes unhandled, and the claim stays", async () => {
		const unhandled: unknown[] = [];
		const onUnhandled = (reason: unknown): void => void unhandled.push(reason);
		const proc = (globalThis as unknown as { process: { on(e: string, f: (r: unknown) => void): void; off(e: string, f: (r: unknown) => void): void } }).process;
		proc.on("unhandledRejection", onUnhandled);
		const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
		try {
			const r = rig({
				remove: async () => {
					throw new Error("the ink file is locked");
				},
			});
			r.store.deleted("B.canvas");
			expect(r.timers).toHaveLength(1);
			r.timers[0]?.();
			expect(r.retiring, "the grace end did not reach the store's own work").toHaveLength(1);
			await r.land();
			await Promise.all(r.retiring);
			expect(logged, "the failed move to the ink trash was not caught in the store").toHaveBeenCalledWith(expect.stringContaining("could not go to the ink trash"), expect.any(Error));
			expect(unhandled).toEqual([]);
			expect(r.owners).toEqual({ "k.board": "B.canvas" });
			expect(r.ownerSaves()).toBe(0);
		} finally {
			logged.mockRestore();
			proc.off("unhandledRejection", onUnhandled);
		}
	});
});
