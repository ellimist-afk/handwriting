import { describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { contentStamp } from "../persistence/PageStore";
import { cardAttachmentData } from "../inline/InkAttachments";
import { setTipMode, tipMode } from "../inline/TipMode";
import { BoardInkPath } from "./BoardInkPath";
import { BoardInkHistory, recordCut, stepOnto } from "./BoardInkHistory";
import type { InkStroke } from "../ink/Stroke";
import { emptyPage, parsePage, serializePage, type PageData } from "../model/PageData";
import { BOARD_DELETE_GRACE_MS, BoardStore, boardAlternates, isBoardInkId, newBoardInkId, type BoardRead, type BoardStoreHost } from "./BoardStore";

declare module "node:fs" {
	export function unlinkSync(path: string): void;
}

function stroke(id: string): InkStroke {
	return { id, tool: "pen", color: "#000000", width: 2, createdAt: 1, points: [{ x: 0, y: 0, pressure: 0.5, t: 0 }, { x: 10, y: 5, pressure: 0.5, t: 8 }] } as unknown as InkStroke;
}

function rig(): {
	host: BoardStoreHost;
	files: Map<string, PageData>;
	answers: Map<string, BoardRead>;
	trash: string[];
	owners: Record<string, string>;
	vault: Set<string>;
	writes: string[];
	notices: string[];
	ownerSaves: () => number;
	flags: { readFailed: boolean };
	advance(ms: number): Promise<void>;
} {
	const files = new Map<string, PageData>();
	const answers = new Map<string, BoardRead>();
	const trash: string[] = [];
	const owners: Record<string, string> = {};
	const vault = new Set<string>();
	const writes: string[] = [];
	const notices: string[] = [];
	let saves = 0;
	let now = 0;
	let seq = 0;
	const flags = { readFailed: false };
	const timers = new Map<number, { at: number; fn: () => void }>();
	const host: BoardStoreHost = {
		settingsReadFailed: () => flags.readFailed,
		owners: () => owners,
		saveOwners: () => void saves++,
		newId: () => `b${++seq}.board`,
		load: async (id) => {
			const answer = answers.get(id);
			if (answer) return answer;
			const data = files.get(id);
			return data ? { data } : null;
		},
		schedule: (id, page) => {
			writes.push(id);
			files.set(id, page);
		},
		saveNow: async (id, page) => {
			writes.push(id);
			files.set(id, page);
		},
		landed: () => true,
		remove: async (id) => {
			trash.push(id);
			return files.delete(id);
		},
		exists: (path) => vault.has(path),
		setTimer: (fn, ms) => {
			timers.set(++seq, { at: now + ms, fn });
			return seq;
		},
		clearTimer: (h) => void timers.delete(h),
		notice: (text) => void notices.push(text),
	};
	return {
		host, files, answers, trash, owners, vault, writes, notices, ownerSaves: () => saves, flags,
		async advance(ms: number) {
			now += ms;
			for (const [h, t] of [...timers]) if (t.at <= now) { timers.delete(h); t.fn(); }
			await Promise.resolve();
			await Promise.resolve();
		},
	};
}

describe("BoardStore: board ink in the ink folder, keyed by an id claimed by the board's path", () => {
	it("a board with no ink writes nothing and claims no id", async () => {
		const r = rig();
		const store = new BoardStore(r.host);
		r.vault.add("B.canvas");
		expect(await store.open("B.canvas")).toEqual([]);
		store.commit("B.canvas", []);
		await store.flush("B.canvas");
		expect(r.writes).toEqual([]);
		expect(r.owners).toEqual({});
	});

	it("the first stroke makes the id, claims it by path, and writes a canvas-board page holding the stroke", async () => {
		const r = rig();
		const store = new BoardStore(r.host);
		await store.open("B.canvas");
		store.commit("B.canvas", [stroke("s1")]);
		expect(r.owners).toEqual({ "b1.board": "B.canvas" });
		expect(r.ownerSaves()).toBe(1);
		const page = r.files.get("b1.board")!;
		expect(page.surface).toBe("canvas-board");
		expect(page.boardPaths).toEqual(["B.canvas"]);
		expect(page.strokes.map((s) => s.id)).toEqual(["s1"]);
		store.commit("B.canvas", [stroke("s1"), stroke("s2")]);
		expect(Object.keys(r.owners)).toEqual(["b1.board"]);
	});

	it("reopen reads the strokes back; a duplicated board (a new path) opens blank", async () => {
		const r = rig();
		const store = new BoardStore(r.host);
		await store.open("B.canvas");
		store.commit("B.canvas", [stroke("s1")]);
		store.close("B.canvas");
		expect((await store.open("B.canvas")).map((s) => s.id)).toEqual(["s1"]);
		expect(await store.open("B 1.canvas")).toEqual([]);
	});

	it("a rename inside Obsidian moves the claim and the file's path; the old path opens blank", async () => {
		const r = rig();
		const store = new BoardStore(r.host);
		await store.open("B.canvas");
		store.commit("B.canvas", [stroke("s1")]);
		store.renamed("B.canvas", "Boards/C.canvas");
		expect(r.owners).toEqual({ "b1.board": "Boards/C.canvas" });
		expect(r.files.get("b1.board")!.boardPaths).toEqual(["Boards/C.canvas"]);
		expect((await store.open("Boards/C.canvas")).map((s) => s.id)).toEqual(["s1"]);
		expect(await store.open("B.canvas")).toEqual([]);
	});

	it("a board renamed while closed: its next close writes the file once, with the new path; an open and close after that writes nothing", async () => {
		const r = rig();
		const store = new BoardStore(r.host);
		await store.open("B.canvas");
		store.commit("B.canvas", [stroke("s1")]);
		store.close("B.canvas");
		store.renamed("B.canvas", "C.canvas");
		expect(r.files.get("b1.board")!.boardPaths, "the closed board's file").toEqual(["B.canvas"]);
		r.writes.length = 0;
		expect((await store.open("C.canvas")).map((s) => s.id)).toEqual(["s1"]);
		await store.flush("C.canvas");
		store.close("C.canvas");
		expect(r.files.get("b1.board")!.boardPaths).toEqual(["C.canvas"]);
		await store.open("C.canvas");
		await store.flush("C.canvas");
		store.close("C.canvas");
		expect(r.writes).toEqual(["b1.board"]);
	});

	it("delete: ink stays through the 10 s grace; a restore inside it keeps the ink", async () => {
		const r = rig();
		const store = new BoardStore(r.host);
		r.vault.add("B.canvas");
		await store.open("B.canvas");
		store.commit("B.canvas", [stroke("s1")]);
		r.vault.delete("B.canvas");
		store.deleted("B.canvas");
		await r.advance(BOARD_DELETE_GRACE_MS - 1);
		expect(r.trash).toEqual([]);
		r.vault.add("B.canvas");
		store.created("B.canvas");
		await r.advance(10 * BOARD_DELETE_GRACE_MS);
		expect(r.trash).toEqual([]);
		expect(r.owners).toEqual({ "b1.board": "B.canvas" });
	});

	it("delete: after the grace the ink file goes to the ink trash and the claim is dropped", async () => {
		const r = rig();
		const store = new BoardStore(r.host);
		r.vault.add("B.canvas");
		await store.open("B.canvas");
		store.commit("B.canvas", [stroke("s1")]);
		r.vault.delete("B.canvas");
		store.deleted("B.canvas");
		await r.advance(BOARD_DELETE_GRACE_MS);
		expect(r.trash).toEqual(["b1.board"]);
		expect(r.owners).toEqual({});
	});

	it("unload calls off pending deletes and keeps the ink", async () => {
		const r = rig();
		const store = new BoardStore(r.host);
		await store.open("B.canvas");
		store.commit("B.canvas", [stroke("s1")]);
		store.deleted("B.canvas");
		store.cancelPendingDeletes();
		await r.advance(10 * BOARD_DELETE_GRACE_MS);
		expect(r.trash).toEqual([]);
	});

	it("board ink ids end in .board and survive a write and parse round trip with surface and boardPaths", () => {
		const id = newBoardInkId();
		expect(isBoardInkId(id)).toBe(true);
		const page: PageData = { ...emptyPage(id), surface: "canvas-board", boardPaths: ["B.canvas"], strokes: [] };
		const back = parsePage(serializePage(page), "fallback").data;
		expect(back.pageId).toBe(id);
		expect(back.surface).toBe("canvas-board");
		expect(back.boardPaths).toEqual(["B.canvas"]);
	});
});

const ids = (strokes: readonly InkStroke[]): string[] => strokes.map((s) => s.id);

function claimed(r: ReturnType<typeof rig>): PageData {
	const page: PageData = { ...emptyPage("k.board"), surface: "canvas-board", boardPaths: ["B.canvas"], strokes: [stroke("s1")] };
	r.owners["k.board"] = "B.canvas";
	r.files.set("k.board", page);
	return page;
}

describe("BoardStore: a board whose ink file did not read whole, or came from a newer build, is locked", () => {
	it("the read answers damaged with an empty page: the board opens blank, and a stroke and a flush write nothing; a good read at reopen lifts the lock", async () => {
		const r = rig();
		claimed(r);
		r.answers.set("k.board", { data: emptyPage("k.board"), damaged: true });
		const store = new BoardStore(r.host);
		expect(await store.open("B.canvas")).toEqual([]);
		store.commit("B.canvas", [stroke("s2")]);
		await store.flush("B.canvas");
		expect(r.writes, "a stroke on a board whose file did not read was written").toEqual([]);
		expect(ids(r.files.get("k.board")!.strokes), "the file's own ink").toEqual(["s1"]);
		expect(store.strokes("B.canvas"), "the locked board took the stroke in").toEqual([]);
		expect(r.notices.length, "the lock's notice").toBe(1);
		store.close("B.canvas");
		r.answers.delete("k.board");
		expect(ids(await store.open("B.canvas")), "a good read at reopen").toEqual(["s1"]);
		store.commit("B.canvas", [stroke("s1"), stroke("s2")]);
		expect(r.writes, "a good read at reopen did not lift the lock").toEqual(["k.board"]);
		expect(r.notices.length, "a good read showed a notice").toBe(1);
	});

	it("the read answers a newer build's file: its ink shows, and a stroke, a flush and a rename write nothing; the claim follows the rename", async () => {
		const r = rig();
		const page = claimed(r);
		r.answers.set("k.board", { data: page, futureVersion: 99 });
		const store = new BoardStore(r.host);
		expect(ids(await store.open("B.canvas"))).toEqual(["s1"]);
		store.commit("B.canvas", [stroke("s1"), stroke("s2")]);
		await store.flush("B.canvas");
		store.renamed("B.canvas", "C.canvas");
		expect(r.writes, "a newer build's board was written").toEqual([]);
		expect(r.owners).toEqual({ "k.board": "C.canvas" });
	});
});

function boardPage(id: string, path: string, strokeIds: string[]): PageData {
	return { ...emptyPage(id), surface: "canvas-board", boardPaths: [path], strokes: strokeIds.map(stroke) };
}

it("a pre-merge undo and redo keep both imported strokes through a second merge", async () => {
	const os = (await import("node:os" as string)) as { tmpdir(): string };
	const dir = mkdtempSync(join(os.tmpdir(), "board-history-"));
	try {
		const r = rig();
		const path = "B.canvas";
		const a = "a.board";
		const b = "b.board";
		const file = (id: string) => {
			if (id !== a && id !== b) throw new Error("unexpected board id");
			return join(dir, id + ".json");
		};
		const read = (id: string) => readFileSync(file(id), "utf8");
		const save = (id: string, page: PageData) => writeFileSync(file(id), serializePage(page));
		const store = new BoardStore({
			...r.host,
			load: async (id) => existsSync(file(id)) ? parsePage(read(id), id) : null,
			schedule: save,
			saveNow: async (id, page) => save(id, page),
			landed: (page) => read(a) === serializePage(page),
			remove: async (id) => {
				unlinkSync(file(id));
				return true;
			},
		});
		r.vault.add(path);
		r.owners[a] = path;
		save(a, boardPage(a, path, ["base"]));
		const before = await store.open(path);
		const current = () => store.strokes(path);
		const apply = (next: readonly InkStroke[], removed: readonly string[] = []) => store.commit(path, next, removed);
		const unexpected = () => { throw new Error("unexpected board step"); };
		const board = { history: { data: [{}], current: 0 }, undo: unexpected, redo: unexpected };
		const history = new BoardInkHistory(board, apply, current, () => store.cuts(path));
		expect(history.wrap()).toBe(true);
		const local = parsePage(serializePage(boardPage(a, path, ["local"])), a).data.strokes;
		expect(local.map((s) => s.id)).toEqual(["local"]);
		const after = [...before, ...local];
		apply(after);
		history.record(before, after);
		await store.flush(path);

		const incoming = boardPage(b, path, ["remote1", "remote2"]);
		incoming.strokes[1] = { ...stroke("remote2"), color: "#123456", width: 5 };
		const bytes = serializePage(incoming);
		const remote = parsePage(bytes, b).data.strokes;
		expect(remote.map((s) => s.id)).toEqual(["remote1", "remote2"]);
		const merge = async () => {
			store.close(path);
			r.owners[b] = path;
			writeFileSync(file(b), bytes);
			await store.open(path);
			expect(existsSync(file(b))).toBe(false);
			expect(r.owners[b]).toBeUndefined();
		};
		const check = (local: readonly InkStroke[]) => {
			expect(store.locked(path)).toBe(false);
			const expected = [...local, ...remote];
			expect.soft(current(), "board strokes").toEqual(expected);
			const raw = read(a);
			const disk = parsePage(raw, a);
			expect(disk.damaged).not.toBe(true);
			expect.soft(disk.data.strokes, "saved strokes").toEqual(expected);
			const { gone = [] } = JSON.parse(raw) as { gone?: { id: string }[] };
			expect.soft(gone.filter((mark) => remote.some((s) => s.id === mark.id))).toEqual([]);
		};
		await merge();
		check(after);
		history.toolbar("undo");
		await store.flush(path);
		check(before);
		history.toolbar("redo");
		await store.flush(path);
		check(after);
		await merge();
		check(after);

		store.commit(path, current().filter((s) => s.id !== "remote1"));
		await store.flush(path);
		check(after);
		await merge();
		check(after);
		history.unwrap();
		store.close(path);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

describe("board merge marks", () => {
	const path = "B.canvas";
	const own = "a.board";
	const peer = "b.board";
	const roundTrip = (page: PageData) => parsePage(serializePage(page), page.pageId).data;
	const original = () => roundTrip(boardPage(own, path, ["x"]));
	const marks = (page: PageData) => (JSON.parse(serializePage(page)).gone ?? []) as
		{ id: string; form: string; n: number; live: boolean }[];

	async function device(seed = original()) {
		const r = rig();
		r.vault.add(path);
		r.owners[own] = path;
		r.files.set(own, roundTrip({ ...seed, pageId: own }));
		const store = new BoardStore(r.host);
		await store.open(path);
		const page = () => roundTrip(r.files.get(own)!);
		const current = () => store.strokes(path);
		const change = (next: readonly InkStroke[], ...removed: string[]) => store.commit(path, next, removed);
		const merge = async (other: PageData, reverse = false) => {
			store.close(path);
			const local = page();
			r.files.set(own, reverse ? roundTrip({ ...other, pageId: own }) : local);
			r.owners[peer] = path;
			r.files.set(peer, roundTrip({ ...(reverse ? local : other), pageId: peer }));
			await store.open(path);
			expect(store.locked(path)).toBe(false);
			expect(r.files.has(peer)).toBe(false);
			expect(page().strokes).toEqual(roundTrip({ ...original(), strokes: [...current()] }).strokes);
		};
		return { store, current, page, change, merge };
	}

	type Device = Awaited<ReturnType<typeof device>>;
	function retainedHistory(a: Device) {
		const unexpected = () => { throw new Error("unexpected board step"); };
		const board = { history: { data: [{}], current: 0 }, undo: unexpected, redo: unexpected };
		const history = new BoardInkHistory(board, (next, removed) => a.store.commit(path, next, removed), a.current, () => a.store.cuts(path));
		expect(history.wrap()).toBe(true);
		return history;
	}

	function cut(a: Device, x: number) {
		const unexpected = (): never => { throw new Error("unexpected pen step"); };
		const ink = new BoardInkPath({
			toBoard: (px, py) => ({ x: px, y: py }), scale: () => 1, dpr: () => 1,
			wetFit: () => null, wet: unexpected, head: unexpected, nib: unexpected, style: unexpected,
			strokes: a.current, cuts: () => a.store.cuts(path), redraw: () => {}, live: () => {}, record: () => {},
			save: (after, removed) => a.store.commit(path, after, removed),
			eraserRadiusPx: () => 10, eraseWholeStrokes: () => false,
		});
		const mode = tipMode();
		try {
			setTipMode("eraser");
			const event = { pointerType: "pen", pointerId: 1, clientX: x, clientY: 0, buttons: 1, button: 0 } as PointerEvent;
			ink.down(event, false);
			ink.up(event);
		} finally {
			setTipMode(mode);
		}
	}

	async function redoAfterCut(changed: boolean, nested: boolean) {
		const points = Array.from({ length: 101 }, (_, i) => ({ x: 2 * i, y: 0, pressure: 0.5, t: i }));
		const a = await device({ ...original(), strokes: [{ ...stroke("x"), points }] });
		const history = retainedHistory(a);
		try {
			const before = a.current().slice();
			a.change([], "x");
			history.record(before, []);
			await a.store.flush(path);
			if (changed) await a.merge(roundTrip({ ...original(), strokes: [{ ...before[0]!, width: 7 }] }));
			history.toolbar("undo");
			await a.store.flush(path);
			if (changed) {
				const restored = a.current().filter((s) => s.width === 2);
				expect(restored).toHaveLength(1);
				expect(restored[0]!.id).not.toBe("x");
				a.change(a.current().filter((s) => s.width === 7), restored[0]!.id);
				await a.store.flush(path);
			}
			expect(a.current()[0]!.width).toBe(changed ? 7 : 2);
			expect(a.page().strokes).toEqual(a.current());
			cut(a, 50);
			expect(a.current()).toHaveLength(2);
			if (nested) cut(a, 150);
			await a.store.flush(path);
			const copy = a.page();
			const pieces = a.current().slice();
			expect(pieces).toHaveLength(nested ? 3 : 2);
			expect(ids(pieces)).not.toContain("x");
			expect(copy.strokes).toEqual(roundTrip({ ...original(), strokes: pieces }).strokes);
			history.toolbar("redo");
			await a.store.flush(path);
			expect.soft(a.current()).toEqual(changed ? pieces : []);
			const check = (d: Device) => {
				expect.soft(d.page().strokes).toEqual(changed ? copy.strokes : []);
				if (changed) expect.soft(marks(d.page())).toEqual(marks(copy));
				else for (const piece of pieces) expect.soft(marks(d.page())).toContainEqual(expect.objectContaining({ id: piece.id, live: false }));
			};
			check(a);
			await a.merge(copy);
			check(a);
			const again = await device(a.page());
			check(again);
			expect.soft(again.current()).toEqual(changed ? copy.strokes : []);
		} finally {
			history.unwrap();
		}
	}

	const rawInk = (page: PageData): string => JSON.stringify(JSON.parse(serializePage(page)).strokes);
	const card = (id: string, strokeIds: string[]) => cardAttachmentData({
		v: 2, id, strokeIds, target: { kind: "card", card: "card-1" }, ref: { x: 5, y: 9 },
	});
	async function interrupted(pair: PageData[], expected: PageData, groups = 0): Promise<void> {
		const r = rig();
		r.vault.add(path);
		for (const [i, id] of [own, peer].entries()) {
			r.owners[id] = path;
			r.files.set(id, roundTrip({ ...pair[i]!, pageId: id }));
		}
		const bytes = () => [own, peer].map((id) => serializePage(r.files.get(id)!));
		const originalBytes = bytes();
		const store = new BoardStore(r.host);
		const save = r.host.saveNow;
		r.host.saveNow = async () => {};
		r.host.landed = () => false;
		await store.open(path);
		expect(store.strokes(path)).toEqual(expected.strokes);
		expect(store.cardGroups(path)).toHaveLength(groups);
		expect(bytes()).toEqual(originalBytes);
		expect(r.owners[peer]).toBe(path);
		store.close(path);
		r.host.saveNow = save;
		r.host.landed = () => true;
		await store.open(path);
		expect(r.owners[peer]).toBeUndefined();
		const reopened = await device(r.files.get(own)!);
		expect(rawInk(reopened.page())).toBe(rawInk(expected));
		expect(reopened.store.cardGroups(path)).toHaveLength(groups);
		expect(marks(reopened.page())).toHaveLength(marks(expected).length);
		for (const mark of marks(expected)) expect(marks(reopened.page())).toContainEqual(mark);
	}

	async function reusedId(mode: "fields" | "card" | "own fields"): Promise<void> {
		const old = original();
		if (mode !== "card") old.unknownByObject.x = { future: [3, 2] };
		else old.attachments = [card("att-12345678", ["x"])];
		const a = await device(old);
		if (mode !== "card") expect(a.page().unknownByObject.x).toEqual({ future: [3, 2] });
		else expect(a.store.cardGroups(path).map((c) => c.strokeIds)).toEqual([["x"]]);
		const stale = a.page();
		a.change([], "x");
		await a.store.flush(path);
		expect(a.page().strokes).toHaveLength(0);
		const seed = original();
		const changed = roundTrip({ ...seed, strokes: [{ ...seed.strokes[0]!, width: 7 }] });
		expect(changed.strokes).toHaveLength(1);
		expect(changed.strokes[0]!.id).toBe("x");
		expect(changed.strokes[0]!.width).toBe(7);
		expect(changed.strokes[0]!.points).toEqual(seed.strokes[0]!.points);
		expect(changed.unknownByObject.x).toBeUndefined();
		expect(changed.attachments ?? []).toHaveLength(0);
		if (mode === "own fields") changed.unknownByObject.x = { future: [7] };
		const b = await device(changed);
		expect(b.current()).toEqual(changed.strokes);
		expect(b.page().unknownByObject.x).toEqual(changed.unknownByObject.x);
		expect(b.store.cardGroups(path)).toHaveLength(0);
		await b.merge(a.page());
		expect(b.page().strokes).toEqual(changed.strokes);
		expect(b.page().unknownByObject.x).toEqual(changed.unknownByObject.x);
		expect(b.store.cardGroups(path)).toHaveLength(0);
		const live = b.page();
		for (const [i, pair] of [[stale, live], [live, stale]].entries()) {
			const d = await device(pair[0]!);
			await d.merge(pair[1]!);
			const again = await device(d.page());
			expect(again.current()).toEqual(changed.strokes);
			if (mode === "fields") expect.soft(again.page().unknownByObject.x, "reopen order " + i).toBeUndefined();
			else if (mode === "card") expect.soft(again.store.cardGroups(path), "reopen order " + i).toHaveLength(0);
			await again.merge(stale);
			for (const check of [d, again, await device(again.page())]) {
				expect(check.current()).toEqual(changed.strokes);
				expect(rawInk(check.page())).toBe(rawInk(changed));
				expect(check.page().unknownByObject.x).toEqual(changed.unknownByObject.x);
				expect(check.store.cardGroups(path)).toHaveLength(0);
				expect(JSON.parse(serializePage(check.page())).attachments ?? []).toHaveLength(0);
				expect(marks(check.page())).toEqual(marks(live));
			}
			await interrupted(pair, live);
			const history = retainedHistory(d);
			try {
				const before = d.current().slice();
				d.change([], "x");
				history.record(before, []);
				await d.store.flush(path);
				expect(d.page().strokes).toEqual([]);
				history.toolbar("undo");
				await d.store.flush(path);
				expect(rawInk(d.page())).toBe(rawInk(changed));
				expect((await device(d.page())).page().unknownByObject.x).toEqual(changed.unknownByObject.x);
			} finally {
				history.unwrap();
			}
		}
	}

	async function opposed(reverse: boolean): Promise<void> {
		const a = await device();
		const b = await device();
		a.change([{ ...a.current()[0]!, width: 3 }], "x");
		b.change([{ ...b.current()[0]!, width: 7 }], "x");
		await a.store.flush(path);
		await b.store.flush(path);
		const three = a.page();
		const seven = b.page();
		await a.merge(seven);
		await b.merge(three);
		expect(a.current().map((s) => s.width)).toEqual([3, 7]);
		expect(b.current().map((s) => s.width)).toEqual([7, 3]);
		const history = retainedHistory(a);
		const widths = (d: Device) => d.current().map((s) => s.width).sort((l, r) => l - r);
		const before = a.current().slice();
		const after = [before[1]!];
		const prior = marks(a.page());
		const check = (d: Device, n: number) => {
			const wanted = n % 2 ? [7] : [3, 7];
			expect(widths(d)).toEqual(wanted);
			expect(d.current().find((s) => s.width === 7)).toEqual(after[0]);
			expect(marks(d.page())).toEqual([...prior, { id: "x", form: "87:2667907610:786654835", n, live: n % 2 === 0 }]);
		};
		try {
			a.change(after, "x");
			history.record(before, after);
			await a.store.flush(path);
			check(a, 1);
			history.toolbar("undo");
			await a.store.flush(path);
			check(a, 2);
			await a.merge(b.page(), reverse);
			check(a, 2);
			for (const n of [3, 4, 5, 6]) {
				history.toolbar(n % 2 ? "redo" : "undo");
				expect.soft(widths(a), "retained step " + n).toEqual(n % 2 ? [7] : [3, 7]);
				await a.store.flush(path);
				check(a, n);
				check(await device(a.page()), n);
				await a.merge(b.page(), reverse);
				check(a, n);
				check(await device(a.page()), n);
			}
		} finally {
			history.unwrap();
		}
	}

	async function cutCard(reverse: boolean): Promise<void> {
		const points = Array.from({ length: 101 }, (_, i) => ({ x: 2 * i, y: 0, pressure: 0.5, t: i }));
		const old = roundTrip({ ...original(), strokes: [{ ...stroke("x"), points }, stroke("y")], attachments: [card("att-12345678", ["x", "y"])] });
		const a = await device(old);
		const idsOf = (d: Device) => d.current().map((s) => s.id).sort();
		const membersOf = (d: Device) => d.store.cardGroups(path).flatMap((g) => d.store.members(path, g)).sort();
		expect(membersOf(a)).toEqual(["x", "y"]);
		cut(a, 50);
		await a.store.flush(path);
		const fresh = a.page();
		const kept = idsOf(a);
		expect(kept).toHaveLength(3);
		expect(kept).toContain("y");
		expect(kept).not.toContain("x");
		expect(membersOf(await device(fresh))).toEqual(kept);
		const d = await device(reverse ? fresh : old);
		for (const page of [reverse ? old : fresh, fresh, old]) {
			await d.merge(page);
			for (const check of [d, await device(d.page())]) {
				expect(idsOf(check)).toEqual(kept);
				expect(membersOf(check)).toEqual(kept);
				expect(check.store.cardGroups(path)).toHaveLength(1);
				const saved = JSON.parse(serializePage(check.page())).attachments as { strokeIds: string[] }[];
				expect(saved).toHaveLength(1);
				expect(saved[0]!.strokeIds.sort()).toEqual(kept);
			}
		}
	}

	const threeKeys = [
		{ id: "x", form: "87:2667907610:786654835" },
		{ id: "x-87-2667907610-786654835", form: "111:3602328018:2721306975" },
	];
	async function pairedErase(early: boolean) {
		for (const inverse of [false, true]) for (const reverse of [false, true]) {
			const a = await device();
			const b = await device();
			a.change([{ ...a.current()[0]!, width: 3 }], "x");
			b.change([{ ...b.current()[0]!, width: 7 }], "x");
			await a.store.flush(path);
			await b.store.flush(path);
			const three = a.page();
			const seven = b.page();
			seven.attachments = [card("att-12345678", ["x"])];
			await a.merge(seven);
			await b.merge(three);
			const peerStroke = a.current()[1]!;
			expect(peerStroke.width).toBe(7);
			const [d, other] = inverse ? [b, a] : [a, b];
			const history = retainedHistory(d);
			const key = threeKeys[Number(inverse)]!;
			const alternate = threeKeys[Number(!inverse)]!;
			const check = (dev: Device, n: number) => {
				const live = n % 2 === 0;
				expect(dev.current().map((s) => s.width).sort()).toEqual(live ? [3, 7] : [7]);
				expect(dev.current().find((s) => s.width === 7)).toEqual(peerStroke);
				expect(dev.page().strokes).toEqual(dev.current());
				expect(dev.store.cardGroups(path).map((g) => g.strokeIds)).toEqual([[peerStroke.id]]);
				expect(marks(dev.page())).toHaveLength(3);
				expect(marks(dev.page())).toContainEqual({ id: "x", form: "87:2600650039:854016446", n: 1, live: false });
				expect(marks(dev.page())).toContainEqual({ ...key, n, live });
				expect(marks(dev.page())).toContainEqual({ ...alternate, n: 1, live: false });
			};
			try {
				for (const dev of [d, other]) {
					const before = dev.current().slice();
					const victim = before.find((s) => s.width === 3)!;
					const after = before.filter((s) => s !== victim);
					expect(victim.id).toBe(dev === d ? key.id : alternate.id);
					dev.change(after, victim.id);
					if (dev === d) history.record(before, after);
					await dev.store.flush(path);
					expect(marks(dev.page())).toContainEqual({ ...(dev === d ? key : alternate), n: 1, live: false });
				}
				const stale = other.page();
				if (!early) {
					await d.merge(stale, reverse);
					check(d, 1);
				}
				for (const n of [2, 3, 4]) {
					history.toolbar(n === 3 ? "redo" : "undo");
					await d.store.flush(path);
					if (early && n === 2) {
						expect((await device(d.page())).current()).toHaveLength(2);
						await d.merge(stale, reverse);
					}
					check(d, n);
					const saved = d.page();
					check(await device(saved), n);
					for (let i = 0; i < 2; i++) {
						await d.merge(stale, reverse);
						check(d, n);
						expect(d.page().strokes).toEqual(expect.arrayContaining(saved.strokes));
						check(await device(d.page()), n);
					}
				}
			} finally {
				history.unwrap();
			}
		}
	}

	async function competing(live: number, deleted: number) {
		for (const inverse of [false, true]) for (const swapped of [false, true]) {
			const exact = threeKeys[Number(inverse)]!;
			const prior = threeKeys[Number(swapped)]!;
			const other = threeKeys[Number(!swapped)]!;
			const seed = original();
			seed.strokes = [{ ...stroke(exact.id), width: 3 }];
			seed.gone = [{ ...prior, n: live, live: true }, { ...other, n: deleted, live: false }];
			const d = await device(seed);
			expect(d.current().map((s) => s.width)).toEqual(live >= deleted ? [3] : []);
			if (live >= deleted) {
				d.change([], exact.id);
				await d.store.flush(path);
				expect(marks(d.page())).toContainEqual({ ...exact, n: live + 1, live: false });
				expect(marks(d.page())).toHaveLength(2);
				expect((await device(d.page())).current()).toEqual([]);
			}
			expect((await device({ ...seed, strokes: [] })).current()).toEqual([]);
		}
	}

	async function displaced(fields: boolean) {
		for (const reverse of [false, true]) for (const wrapped of [false, true]) {
			const seed = original();
			if (fields) seed.unknownByObject.x = { future: [2, { pressure: 0.321 }] };
			const a = await device(seed);
			const before = a.current().slice();
			const x = before[0]!;
			const changed = roundTrip({ ...original(), strokes: [{ ...x, width: 7 }] });
			changed.unknownByObject.x = { future: [7] };
			changed.attachments = [card("att-12345678", ["x"])];
			const unrelated = { ...threeKeys[0]!, n: 5, live: false };
			changed.gone = [unrelated];
			const host = { ...(wrapped ? { history: { data: [{}], current: 0 } } : {}), undo() {}, redo() {} };
			const h = new BoardInkHistory(host, (next, removed) => a.change(next, ...removed), a.current, () => a.store.cuts(path));
			expect(h.wrap()).toBe(wrapped);
			try {
				a.change([], "x");
				h.record(before, []);
				await a.store.flush(path);
				const stale = a.page();
				const key = marks(stale)[0]!;
				if (!fields) expect(key.form).toBe("87:2600650039:854016446");
				expect(marks(stale)).toEqual([{ id: "x", form: key.form, n: 1, live: false }]);
				const id = "x-" + key.form.replace(/:/g, "-");
				await a.merge(changed, reverse);
				expect(a.current()).toEqual(changed.strokes);
				for (const n of [2, 3, 4]) {
					const live = n !== 3;
					h.toolbar(live ? "undo" : "redo");
					if (n === 2) expect(a.current().find((s) => s.id === id)?.points).toBe(x.points);
					await a.store.flush(path);
					const check = (d: Device) => {
						const saved = d.page();
						expect(d.current().filter((s) => s.id === "x")).toEqual(changed.strokes);
						expect(d.current().filter((s) => s.id !== "x")).toEqual(live ? [{ ...x, id }] : []);
						expect(saved.strokes).toEqual(d.current());
						expect(saved.unknownByObject.x).toEqual(changed.unknownByObject.x);
						expect(saved.unknownByObject[id]).toEqual(live ? seed.unknownByObject.x : undefined);
						expect(d.store.cardGroups(path).map((g) => g.strokeIds)).toEqual([["x"]]);
						expect(marks(saved)).toHaveLength(2);
						expect(marks(saved)).toContainEqual(unrelated);
						expect(marks(saved)).toContainEqual({ ...key, n, live });
					};
					check(a);
					check(await device(a.page()));
					const pair = reverse ? [stale, a.page()] : [a.page(), stale];
					await interrupted(pair, a.page(), 1);
					for (const other of [stale, seed, seed]) {
						await a.merge(other, reverse);
						check(a);
						check(await device(a.page()));
					}
				}
			} finally { h.unwrap(); }
		}
	}

	async function cutCollision(reverse: boolean, mode: "free" | "blocked" | "nested" | "inverse") {
		const points = Array.from({ length: 101 }, (_, i) => ({ x: 2 * i, y: 0, pressure: 0.5, t: i }));
		const mixed = mode === "nested" || mode === "inverse";
		const inverse = mode === "inverse";
		const d = await device({ ...original(), strokes: [{ ...stroke("x"), points }, ...(mixed ? [stroke("z")] : [])] });
		const wrapped = !reverse;
		const fallback = (): never => { throw new Error("board fallback"); };
		const host = { ...(wrapped ? { history: { data: [{}], current: 0 } } : {}), undo: fallback, redo: fallback };
		let calls = 0;
		const h = new BoardInkHistory(host, (next, removed) => {
			calls++;
			d.change(next, ...removed);
		}, d.current, () => d.store.cuts(path));
		expect(h.wrap()).toBe(wrapped);
		try {
			const before = d.current().slice();
			if (mixed) d.change([before[0]!], "z");
			cut(d, 50);
			const pieces = d.current().slice();
			expect(pieces).toHaveLength(2);
			h.record(before, pieces);
			if (inverse) {
				h.toolbar("undo");
				expect(d.current()).toEqual(before);
			}
			await d.store.flush(path);
			const target = inverse ? pieces[1]! : before[0]!;
			const key = marks(d.page()).find((m) => m.id === target.id)!;
			expect(key).toMatchObject({ n: 1, live: false });
			const alt = target.id + "-" + key.form.replace(/:/g, "-");
			const peerStroke = { ...stroke(target.id), width: 7 };
			const changed = roundTrip({ ...original(), strokes: [peerStroke, ...(mode === "free" ? [] : [{ ...peerStroke, id: alt, width: 8 }])] });
			changed.unknownByObject[target.id] = { future: [7, 5] };
			changed.attachments = [card("att-12345678", [target.id])];
			await d.merge(changed, reverse);
			if (mode === "nested") cut(d, 150);
			await d.store.flush(path);
			const prior = d.page();
			const leaves = prior.strokes.filter((s) => s.width === 2);
			expect(leaves).toHaveLength(mode === "nested" ? 3 : 2);
			const checkPeer = (dev: Device) => {
				expect(dev.current().filter((s) => s.width === 7)).toEqual([changed.strokes[0]]);
				expect(dev.page().unknownByObject[target.id]).toEqual(changed.unknownByObject[target.id]);
				expect(dev.store.cardGroups(path).map((g) => dev.store.members(path, g))).toEqual([[target.id]]);
			};
			const action = inverse ? "redo" : "undo";
			const opposite = inverse ? "undo" : "redo";
			const depth = h.depth;
			const count = calls;
			const links = [...d.store.cuts(path)];
			if (mode !== "free") {
				const raw = d.current().slice();
				const unchanged = (dev: Device) => {
					checkPeer(dev);
					expect(rawInk(dev.page())).toBe(rawInk(prior));
					expect(marks(dev.page())).toEqual(marks(prior));
					expect(dev.current()).toEqual(prior.strokes);
				};
				for (let i = 0; i < 2; i++) {
					h.toolbar(action);
					expect(calls).toBe(count);
					expect(h.depth).toEqual(depth);
					expect([...d.store.cuts(path)]).toEqual(links);
					raw.forEach((s, index) => expect(d.current()[index]).toBe(s));
					await d.store.flush(path);
					unchanged(d);
					const fresh = await device(d.page());
					unchanged(fresh);
					await fresh.merge(prior, reverse);
					unchanged(fresh);
				}
				d.change(d.current().filter((s) => s.id !== alt), alt);
				await d.store.flush(path);
			}
			h.toolbar(action);
			expect(calls).toBe(count + 1);
			expect(h.depth).toEqual({ done: depth.undone, undone: depth.done });
			await d.store.flush(path);
			const restored = inverse ? pieces : before;
			const expected = roundTrip({ ...original(), strokes: restored.map((s) => s.id === target.id ? { ...s, id: alt } : s) });
			const saved = d.page();
			expect(saved.strokes.filter((s) => s.width === 2)).toEqual(expected.strokes);
			expect(marks(saved)).toContainEqual({ ...key, n: 2, live: true });
			for (const s of leaves) expect(marks(saved)).toContainEqual(expect.objectContaining({ id: s.id, live: false }));
			const fresh = await device(saved);
			checkPeer(fresh);
			await fresh.merge(prior, reverse);
			checkPeer(fresh);
			expect(fresh.current().filter((s) => s.width === 2)).toEqual(expected.strokes);
			expect(fresh.current().some((s) => s.width === 8)).toBe(false);
			for (const [id, link] of links) expect(d.store.cuts(path).get(id)).toBe(link);
			h.toolbar(opposite);
			await d.store.flush(path);
			expect(calls).toBe(count + 2);
			expect(h.depth).toEqual(depth);
			expect(marks(d.page())).toContainEqual({ ...key, n: 3, live: false });
			expect(d.page().strokes.filter((s) => s.width === 2)).toEqual(leaves);
			checkPeer(await device(d.page()));
		} finally { h.unwrap(); }
	}

	async function unsafeCut(mode: "missing" | "changed" | "ambiguous" | "cycle" | "shared") {
		const d = await device();
		const h = retainedHistory(d);
		try {
			const before = d.current().slice();
			const left = stroke("left");
			const right = stroke("right");
			const cuts = d.store.cuts(path)!;
			cuts.set("x", recordCut(before[0]!, [left, right]));
			d.change([left, right], "x");
			h.record(before, d.current());
			if (mode === "missing") d.change([right], "left");
			if (mode === "changed") d.change([{ ...left, width: 9 }, right], "left");
			if (mode === "ambiguous") d.change([left, right, { ...left, id: boardAlternates(left)[0]! }]);
			if (mode === "cycle" || mode === "shared") {
				cuts.set("left", recordCut(left, [mode === "cycle" ? left : right]));
				d.change([right], "left");
			}
			await d.store.flush(path);
			const saved = d.page();
			const links = [...cuts];
			h.toolbar("undo");
			await d.store.flush(path);
			expect(h.depth).toEqual({ done: 1, undone: 0 });
			expect([...cuts]).toEqual(links);
			expect(rawInk(d.page())).toBe(rawInk(saved));
			expect(marks(d.page())).toEqual(marks(saved));
		} finally { h.unwrap(); }
	}

	const cases: [string, (a: Device, x: InkStroke) => Promise<void>][] = [
		["linked cut free local first", () => cutCollision(false, "free")],
		["linked cut free peer first", () => cutCollision(true, "free")],
		["linked cut blocked local first", () => cutCollision(false, "blocked")],
		["linked cut blocked peer first", () => cutCollision(true, "blocked")],
		["linked cut nested local first", () => cutCollision(false, "nested")],
		["linked cut nested peer first", () => cutCollision(true, "nested")],
		["linked cut inverse local first", () => cutCollision(false, "inverse")],
		["linked cut inverse peer first", () => cutCollision(true, "inverse")],
		["linked cut refuses missing descendants", () => unsafeCut("missing")],
		["linked cut refuses changed descendants", () => unsafeCut("changed")],
		["linked cut refuses ambiguous descendants", () => unsafeCut("ambiguous")],
		["linked cut refuses cycle descendants", () => unsafeCut("cycle")],
		["linked cut refuses shared descendants", () => unsafeCut("shared")],
		["retained erase restores the displaced drawing once and advances only its mark", () => displaced(false)],
		["retained erase restores the displaced drawing with its own fields", () => displaced(true)],
		["a removal miss and an occupied conflict ID leave unrelated ink alone", async () => {
			const seed = original();
			seed.strokes = [{ ...stroke("x"), width: 7 }, { ...stroke("x-87-2600650039-854016446"), width: 8 }];
			const d = await device(seed);
			const h = retainedHistory(d);
			try {
				const prior = rawInk(d.page());
				h.record([], original().strokes);
				h.toolbar("undo");
				await d.store.flush(path);
				expect(rawInk(d.page())).toBe(prior);
				expect(marks(d.page())).toEqual([]);
				expect(h.depth).toEqual({ done: 0, undone: 0 });
			} finally { h.unwrap(); }
		}],
		["Attach redo follows verified cuts and rejoins the source after cut undo", async () => {
			for (const wrapped of [true, false]) {
				const points = Array.from({ length: 101 }, (_, i) => ({ x: 2 * i, y: 0, pressure: 0.5, t: i }));
				const d = await device({ ...original(), strokes: [{ ...stroke("x"), points }, stroke("y")],
					attachments: [card("att-12345678", ["x", "y"])] });
				const record = d.store.cardGroups(path)[0]!;
				const host = { ...(wrapped ? { history: { data: [{}], current: 0 } } : {}), undo() {}, redo() {} };
				const h = new BoardInkHistory(host, (next, removed) => d.change(next, ...removed), d.current, () => d.store.cuts(path),
					undefined, (changes) => { d.store.setCards(path, changes); });
				expect(h.wrap()).toBe(wrapped);
				const cutter = retainedHistory(d);
				try {
					h.recordCards([{ id: record.id, before: null, after: record }]);
					h.toolbar("undo");
					const before = d.current().slice();
					cut(d, 50);
					cutter.record(before, d.current());
					h.toolbar("redo");
					const ids = d.current().map((s) => s.id).sort();
					expect(ids).toHaveLength(3);
					const check = async (wanted: string[]) => {
						await d.store.flush(path);
						for (const dev of [d, await device(d.page())]) {
							expect(dev.store.cardGroups(path).flatMap((g) => dev.store.members(path, g)).sort()).toEqual(wanted);
						}
					};
					await check(ids);
					cutter.toolbar("undo");
					await check(["x", "y"]);
					cutter.toolbar("redo");
					await check(ids);
					h.toolbar("undo");
					await check([]);
				} finally {
					cutter.unwrap();
					h.unwrap();
				}
			}
		}],
		["unwrapped Attach checks the cut parent and each leaf before settling or reattaching", async () => {
			for (const mode of ["valid", "changed parent", "changed leaf", "unproved", "missing"]) {
				const seed = boardPage(own, path, ["x", "y"]);
				seed.attachments = [card("att-12345678", ["x", "y"])];
				const d = await device(seed);
				const record = d.store.cardGroups(path)[0]!;
				const [source, sibling] = d.current();
				const cuts = d.store.cuts(path)!;
				const received: string[] = [];
				const h = new BoardInkHistory({ undo() {}, redo() {} }, (next, removed) => d.change(next, ...removed),
					d.current, () => cuts, undefined, (changes) => { d.store.setCards(path, changes); }, (groups) => {
						for (const g of groups) received.push(...d.store.members(path, g));
						return null;
					});
				expect(h.wrap()).toBe(false);
				if (mode === "missing") d.change([sibling!], "x");
				h.recordCards([{ id: record.id, before: null, after: record }]);
				const piece = { ...source!, id: "piece" };
				const parent = mode === "changed parent" ? { ...source!, width: 6 } : source!;
				const leaf = mode === "changed leaf" ? { ...piece, width: 7 } : piece;
				if (mode === "missing") d.change([{ ...source!, width: 9 }, sibling!]);
				else {
					cuts.set("x", mode === "unproved" ? [piece] : recordCut(parent, [piece]));
					d.change([leaf, sibling!], "x");
				}
				const expected = mode === "valid" ? ["piece", "y"] : ["y"];
				const before = d.current().slice();
				h.toolbar("undo");
				expect(received, "settled " + mode).toEqual(expected);
				h.toolbar("redo");
				expect(d.current()).toEqual(before);
				expect(d.store.members(path, d.store.cardGroups(path)[0]!), "redo " + mode).toEqual(expected);
				await d.store.flush(path);
				expect((await device(d.page())).store.cardGroups(path)[0]!.strokeIds).toEqual(expected);
			}
		}],
		["two independent erases then undo after merge survive reopen and replay", () => pairedErase(false)],
		["two independent erases then undo before sync survive reopen and replay", () => pairedErase(true)],
		["newer live mark defeats an older alias veto", () => competing(2, 1)],
		["live wins equal counts across proven IDs", () => competing(2, 2)],
		["newer deletion beats an older live alias", () => competing(2, 3)],
		["next erase advances the higher alternate count once", () => competing(4, 3)],
		["a changed form under either erased ID stays independent", async () => {
			for (const { id } of threeKeys) for (const mode of ["pressure", "width", "fields"]) {
				const seed = original();
				const s = { ...stroke(id), width: mode === "width" ? 9 : 3 };
				if (mode === "pressure") s.points[0]!.pressure = 0.8;
				if (mode === "fields") seed.unknownByObject[id] = { future: [8] };
				seed.strokes = [s, { ...stroke("independent"), width: 3 }, { ...stroke("x-87-1-2"), width: 3 }];
				seed.gone = threeKeys.map((key) => ({ ...key, n: 3, live: false }));
				const d = await device(seed);
				expect(d.current()).toEqual(roundTrip(seed).strokes);
				await d.merge(seed);
				expect(rawInk(d.page())).toBe(rawInk(roundTrip(seed)));
			}
		}],
		["retained Attach redo follows the proven alias instead of the peer at x", async () => {
			const seed = roundTrip({ ...original(), strokes: [{ ...stroke("x"), width: 3 }] });
			seed.attachments = [card("att-12345678", ["x"])];
			const a = await device(seed);
			const record = a.store.cardGroups(path)[0]!;
			const host = { history: { data: [{}], current: 0 }, undo: () => {}, redo: () => {} };
			const h = new BoardInkHistory(host, (next, removed) => a.change(next, ...removed), a.current, () => a.store.cuts(path),
				undefined, (changes) => { a.store.setCards(path, changes); });
			expect(h.wrap()).toBe(true);
			try {
				h.recordCards([{ id: record.id, before: null, after: record }]);
				h.toolbar("undo");
				await a.store.flush(path);
				await a.merge(roundTrip({ ...original(), strokes: [{ ...stroke("x"), width: 7 }] }), true);
				const renamed = a.current().find((s) => s.width === 3)!;
				expect(renamed.id).not.toBe("x");
				h.toolbar("redo");
				await a.store.flush(path);
				for (const d of [a, await device(a.page())]) {
					expect(d.store.cardGroups(path).map((g) => g.strokeIds)).toEqual([[renamed.id]]);
					expect(marks(d.page())).toEqual([]);
				}
			} finally {
				h.unwrap();
			}
		}],
		["retained toolbar follows a renamed stroke through two cycles", () => opposed(false)],
		["retained toolbar follows a renamed stroke with peer first", () => opposed(true)],
		["stale card sibling cannot detach the other member's cut pieces", () => cutCard(false)],
		["fresh cut card keeps both pieces against a stale subset", () => cutCard(true)],
		["undo skips an equivalent already present under a generated ID", async () => {
			const a = await device();
			const recorded = roundTrip({ ...original(), strokes: [{ ...stroke("x"), width: 3 }] }).strokes[0]!;
			const alias = { ...recorded, id: "x-87-2667907610-786654835" };
			const d = await device({ ...a.page(), strokes: [alias] });
			const h = retainedHistory(d);
			try {
				h.record([recorded], []);
				h.toolbar("undo");
				expect(d.current()).toEqual([alias]);
				expect(marks(d.page())).toEqual([]);
			} finally {
				h.unwrap();
			}
		}],
		["keys resolve a recorded alias back to its original and keep a changed occupant", async () => {
			const x = roundTrip({ ...original(), strokes: [{ ...stroke("x"), width: 3 }] }).strokes[0]!;
			const alias = { ...x, id: "x-87-2667907610-786654835" };
			for (const inverse of [false, true]) {
				const recorded = inverse ? alias : x;
				const actual = inverse ? x : alias;
				const changed = { ...recorded, width: 9 };
				const d = await device({ ...original(), strokes: [changed, actual] });
				const other = d.current()[0]!;
				const host = { history: { data: [{}], current: 0 }, undo: () => {}, redo: () => {} };
				const h = new BoardInkHistory(host, (next, removed) => d.change(next, ...removed), d.current);
				expect(h.wrap()).toBe(true);
				try {
					h.record([], [recorded]);
					host.undo();
					expect(d.current()).toEqual([other]);
					expect(marks(d.page())).toMatchObject([{ id: actual.id, n: 1, live: false }]);
					host.redo();
					expect(d.current()).toContainEqual(other);
					expect(d.current()).toContainEqual(actual);
					expect(marks(d.page())).toMatchObject([{ id: actual.id, n: 2, live: true }]);
				} finally {
					h.unwrap();
				}
			}
		}],
		["history refuses suffixes and a changed saved form without making a mark", async () => {
			const x = roundTrip({ ...original(), strokes: [{ ...stroke("x"), width: 3 }] }).strokes[0]!;
			const id = "x-87-2667907610-786654835";
			const seed = roundTrip({ ...original(), strokes: [{ ...x, id }, { ...x, id: "independent" }, { ...x, id: "x-87-1-2" }] });
			seed.unknownByObject[id] = { future: [42] };
			const d = await device(seed);
			const h = retainedHistory(d);
			try {
				h.record([], [x]);
				h.toolbar("undo");
				expect(d.current()).toEqual(seed.strokes);
				expect(rawInk(d.page())).toBe(rawInk(seed));
				expect(marks(d.page())).toEqual([]);
				expect(stepOnto([{ ...x, id }], [x], [])).toEqual([{ ...x, id }]);
			} finally {
				h.unwrap();
			}
		}],
		["mapped compatible card subsets combine once after an interrupted write", async () => {
			const link = (members: string[]) => {
				const data = card("att-12345678", members);
				data.raw.shown = { dx: 3, dy: 2 };
				data.raw.future = [6, 4];
				return data;
			};
			const left = boardPage(own, path, ["x", "y"]);
			left.attachments = [link(["x", "y", "missing"])];
			const right = boardPage(peer, path, ["y", "z"]);
			right.attachments = [link(["y", "z"]), card("att-11111111", ["z"])];
			for (const pair of [[left, right], [right, left]]) {
				const r = rig();
				r.vault.add(path);
				for (const [i, id] of [own, peer].entries()) {
					r.owners[id] = path;
					r.files.set(id, roundTrip({ ...pair[i]!, pageId: id }));
				}
				const bytes = () => [own, peer].map((id) => serializePage(r.files.get(id)!));
				const originalBytes = bytes();
				const store = new BoardStore(r.host);
				const save = r.host.saveNow;
				r.host.saveNow = async () => {};
				r.host.landed = () => false;
				await store.open(path);
				expect(bytes()).toEqual(originalBytes);
				expect(r.owners[peer]).toBe(path);
				store.close(path);
				r.host.saveNow = save;
				r.host.landed = () => true;
				await store.open(path);
				expect(r.owners[peer]).toBeUndefined();
				const d = await device(r.files.get(own)!);
				await d.merge(pair[0]!);
				const groups = d.store.cardGroups(path);
				expect(groups).toHaveLength(2);
				const group = groups.find((g) => g.id === "att-12345678")!;
				expect(group.strokeIds.slice().sort()).toEqual(["x", "y", "z"]);
				expect(group).toMatchObject({ shown: { dx: 3, dy: 2 }, rest: { future: [6, 4] } });
			}
		}],
		["incompatible card or opaque records preserve both source files and claims", async () => {
			for (const edit of [{ ref: { x: 3, y: 4 } }, { target: { kind: "card", card: "other" } },
				{ future: [8] }, { v: 9 }]) {
				const left = boardPage(own, path, ["x"]);
				const right = boardPage(peer, path, ["y"]);
				left.attachments = [card("att-12345678", ["x"])];
				const other = card("att-12345678", ["y"]);
				Object.assign(other.raw, edit);
				right.attachments = [other];
				for (const pair of [[left, right], [right, left]]) {
					const r = rig();
					r.vault.add(path);
					for (const [i, id] of [own, peer].entries()) {
						r.owners[id] = path;
						r.files.set(id, roundTrip({ ...pair[i]!, pageId: id }));
					}
					const bytes = () => [own, peer].map((id) => serializePage(r.files.get(id)!));
					const originalBytes = bytes();
					const store = new BoardStore(r.host);
					for (let i = 0; i < 2; i++) {
						await store.open(path);
						expect(store.cardGroups(path).every((g) => g.strokeIds.length === 1)).toBe(true);
						await store.flush(path);
						store.close(path);
						expect(r.writes).toEqual([]);
						expect(bytes()).toEqual(originalBytes);
						expect(r.owners).toEqual({ [own]: path, [peer]: path });
					}
				}
			}
		}],
		["a card record that differs only in where its card was last drawn joins: one record holds both files' strokes, and the board takes ink", async () => {
			for (const drawn of [own, peer]) {
				const r = rig();
				r.vault.add(path);
				for (const [id, name] of [[own, "x"], [peer, "y"]] as const) {
					const record = card("att-12345678", [name]);
					if (id === drawn) Object.assign(record.raw, { shown: { dx: 1, dy: 2 } });
					r.owners[id] = path;
					r.files.set(id, roundTrip({ ...boardPage(id, path, [name]), attachments: [record] }));
				}
				const store = new BoardStore(r.host);
				expect((await store.open(path)).map((s) => s.id)).toEqual(["x", "y"]);
				expect(store.locked(path)).toBe(false);
				expect(store.cardGroups(path).map((g) => [g.id, g.strokeIds])).toEqual([["att-12345678", ["x", "y"]]]);
				expect(r.owners).toEqual({ [own]: path });
				store.commit(path, [...store.strokes(path), stroke("z")]);
				expect(store.strokes(path).map((s) => s.id)).toEqual(["x", "y", "z"]);
			}
		}],
		["renamed history leaves the riding peer's raw pressure, order and fields intact", async () => {
			const left = roundTrip({ ...original(), strokes: [{ ...stroke("x"), width: 3 }] });
			const right = roundTrip({ ...original(), strokes: [{ ...stroke("x"), width: 7 }] });
			right.unknownByObject.x = { future: [7] };
			right.attachments = [card("att-12345678", ["x"])];
			const a = await device(left);
			const b = await device(right);
			await a.merge(right);
			await b.merge(left);
			const h = retainedHistory(a);
			try {
				const before = a.current().slice();
				a.change([before[1]!], "x");
				h.record(before, [before[1]!]);
				h.toolbar("undo");
				await a.merge(b.page());
				const kept = a.current().find((s) => s.width === 7)!;
				const raw = { ...kept, points: kept.points.map((p) => ({ ...p, pressure: 0.500001, x: p.x + 0.00001 })) };
				a.store.copyStrokeFields(path, kept, raw);
				a.change(a.current().map((s) => s === kept ? raw : s));
				h.toolbar("redo");
				expect(a.current()).toHaveLength(1);
				expect(a.current()[0]).toBe(raw);
				expect(a.page().unknownByObject[raw.id]).toEqual({ future: [7] });
				expect(a.store.cardGroups(path).map((g) => g.strokeIds)).toEqual([[raw.id]]);
				h.toolbar("undo");
				expect(a.current()[1]).toBe(raw);
				await a.store.flush(path);
				const again = await device(a.page());
				expect(again.store.cardGroups(path).map((g) => g.strokeIds)).toEqual([[raw.id]]);
				expect(again.page().unknownByObject[raw.id]).toEqual({ future: [7] });
			} finally {
				h.unwrap();
			}
		}],
		["opposite local resolutions never revive the erased original", async () => {
			const a = await device();
			const b = await device();
			a.change([{ ...a.current()[0]!, width: 3 }], "x");
			b.change([{ ...b.current()[0]!, width: 7 }], "x");
			await a.store.flush(path);
			await b.store.flush(path);
			const three = a.page();
			const seven = b.page();
			await a.merge(seven);
			await b.merge(three);
			expect(a.current().map((s) => s.width)).toEqual([3, 7]);
			expect(b.current().map((s) => s.width)).toEqual([7, 3]);
			const copy = b.page();
			expect(a.current()[1]!.id).toBe("x-87-2668599158-787346735");
			const right = a.current()[1]!;
			a.change([right], "x");
			await a.store.flush(path);
			const erased = a.page();
			expect(erased.strokes).toEqual([right]);
			expect(marks(erased)).toContainEqual(expect.objectContaining({ id: "x", live: false, n: 1 }));
			for (const [i, pair] of [[erased, copy], [copy, erased]].entries()) {
				const d = await device(pair[0]!);
				await d.merge(pair[1]!);
				const again = await device(d.page());
				expect.soft(d.current().map((s) => s.width), "merge order " + i).toEqual([7]);
				expect.soft(again.current().map((s) => s.width), "reopen order " + i).toEqual([7]);
				expect(rawInk(d.page())).toBe(rawInk(erased));
				await again.merge(copy);
				expect(rawInk(again.page())).toBe(rawInk(erased));
				expect(marks(again.page())).toEqual(marks(erased));
				await interrupted(pair, erased);
			}
		}],
		["a deleted stroke cannot lend fields to a reused ID", () => reusedId("fields")],
		["a deleted stroke cannot lend a card to a reused ID", () => reusedId("card")],
		["a reused ID keeps its own extra fields across erase and undo", () => reusedId("own fields")],
		["opposite merges keep unrelated ink, misleading suffixes and changed forms", async (a, x) => {
			a.change([{ ...x, width: 3 }], "x");
			const three = a.page();
			const seven = roundTrip({ ...original(), strokes: [{ ...x, width: 7 }] });
			const b = await device(seven);
			await b.merge(three);
			const alias = b.current()[1]!;
			expect(alias.id).toBe("x-87-2667907610-786654835");
			a.change([], "x");
			const erased = a.page();
			for (const candidate of [
				{ ...alias, id: "independent" }, { ...alias, id: "y-87-2667907610-786654835" },
				{ ...alias, width: 9 }, { ...alias, id: "x", width: 9 }, alias,
			]) {
				const changed = roundTrip({ ...original(), strokes: [candidate] });
				if (candidate === alias) changed.unknownByObject[alias.id] = { future: [6] };
				for (const [left, right] of [[changed, erased], [erased, changed]] as const) {
					const d = await device(left);
					await d.merge(right);
					expect(rawInk(d.page())).toBe(rawInk(changed));
					expect(marks(d.page())).toEqual(marks(erased));
					expect((await device(d.page())).current()).toEqual(changed.strokes);
				}
			}
			a.change(three.strokes);
			await a.merge(b.page());
			expect(a.current().map((s) => s.width).sort((l, r) => l - r)).toEqual([3, 7]);
			const restored = a.current().find((s) => s.width === 3)!;
			expect(marks(a.page())).toContainEqual(expect.objectContaining({ id: "x", n: 2, live: true }));
			a.change(a.current().filter((s) => s !== restored), restored.id);
			await a.merge(three);
			expect(a.current().map((s) => s.width)).toEqual([7]);
		}],
		["deleted members spare valid siblings, later cards and unrelated records", async () => {
			const old = boardPage(own, path, ["x", "y"]);
			const other = { v: 99, id: "att-00000003", future: [6] };
			old.attachments = [
				card("att-00000001", ["x"]), card("att-00000002", ["x", "y"]),
				{ opaque: true, id: other.id, raw: other },
			];
			const d = await device(old);
			const stale = d.page();
			d.change([d.current()[1]!], "x");
			const clean = boardPage(peer, path, ["x", "y", "z"]);
			clean.strokes[0] = { ...clean.strokes[0]!, width: 7 };
			clean.attachments = [card("att-00000001", ["z"]), card("att-00000004", ["y"])];
			const fresh = await device(clean);
			await fresh.merge(d.page());
			for (const [left, right] of [[stale, fresh.page()], [fresh.page(), stale]] as const) {
				const result = await device(left);
				await result.merge(right);
				for (const check of [result, await device(result.page())]) {
					const groups = check.store.cardGroups(path);
					expect(groups.slice().sort((l, r) => l.id.localeCompare(r.id)).map((c) => [c.id, c.strokeIds])).toEqual([
						["att-00000001", ["z"]], ["att-00000002", ["y"]], ["att-00000004", ["y"]],
					]);
					expect(JSON.parse(serializePage(check.page())).attachments).toContainEqual(other);
				}
			}
		}],
		["a renamed member retains raw local samples, its fields and its own card", async (a, x) => {
			const seven = roundTrip({ ...original(), strokes: [{ ...x, width: 7 }] });
			seven.unknownByObject.x = { future: [7] };
			seven.attachments = [card("att-12345678", ["x"])];
			await a.merge(seven);
			const alias = a.current()[1]!;
			expect(alias.id).not.toBe("x");
			const points = alias.points.map((p) => ({ ...p, x: p.x + 0.00001, pressure: 0.500001 }));
			const raw = { ...alias, points };
			const board = a.store["boards"].get(path)!;
			a.store.copyStrokeFields(path, alias, raw);
			board.strokes = [a.current()[0]!, raw];
			a.store["takeUnion"](board, [a.page(), seven]);
			expect(a.current().map((s) => s.id)).toEqual(["x", alias.id]);
			expect(a.current()[1]).toBe(raw);
			expect(a.current()[1]!.points).toEqual(points);
			expect(a.store.cardGroups(path).map((c) => c.strokeIds)).toEqual([[alias.id]]);
			expect(board.base!.unknownByObject[alias.id]).toEqual({ future: [7] });
		}],
		["redo after cut keeps both pieces of a changed peer parent", () => redoAfterCut(true, false)],
		["redo after nested cuts keeps the changed peer pieces", () => redoAfterCut(true, true)],
		["redo after nested cuts removes descendants of the recorded parent", () => redoAfterCut(false, true)],
		["unrenamed conflict erase keeps one exact survivor in either replay order", async (a, x) => {
			const b = await device();
			a.change([{ ...x, width: 3 }], "x");
			b.change([{ ...x, width: 7 }], "x");
			await a.store.flush(path);
			await b.store.flush(path);
			const stale = b.page();
			stale.attachments = [cardAttachmentData({ v: 2, id: "att-12345678", strokeIds: ["x"], target: { kind: "card", card: "card-1" }, ref: { x: 5, y: 9 } })];
			await a.merge(stale);
			const [erased, survivor] = a.current();
			expect(erased).toMatchObject({ id: "x", width: 3 });
			expect(survivor!.id).not.toBe("x");
			expect(survivor!.width).toBe(7);
			a.change([survivor!], erased!.id);
			await a.store.flush(path);
			const once = a.page();
			expect(once.strokes).toEqual([survivor]);
			expect(a.store.cardGroups(path).map((c) => c.strokeIds)).toEqual([[survivor!.id]]);
			const reverse = await device(stale);
			await a.merge(stale);
			await reverse.merge(once);
			for (const d of [a, reverse]) {
				expect.soft(d.current()).toEqual(once.strokes);
				expect.soft(d.page().strokes).toEqual(once.strokes);
				const reopened = await device(d.page());
				expect.soft(reopened.current()).toEqual(once.strokes);
				expect.soft(reopened.store.cardGroups(path).map((c) => c.strokeIds)).toEqual([[survivor!.id]]);
				reopened.change([], survivor!.id);
				await reopened.store.flush(path);
				await reopened.merge(stale);
				expect.soft(reopened.current()).toEqual([]);
				expect.soft(reopened.page().strokes).toEqual([]);
			}
		}],
		["alias replay survives interrupted save in both orders without absorbing other IDs or later edits", async (a, x) => {
			a.change([{ ...x, width: 3 }], "x");
			const stale = roundTrip({ ...original(), strokes: [{ ...x, width: 7 }] });
			await a.merge(stale);
			const survivor = a.current()[1]!;
			a.change([survivor], "x");
			await a.store.flush(path);
			const once = a.page();
			for (const pair of [[stale, once], [once, stale]]) {
				const r = rig();
				r.vault.add(path);
				for (const [i, id] of [own, peer].entries()) {
					r.owners[id] = path;
					r.files.set(id, roundTrip({ ...pair[i]!, pageId: id }));
				}
				const bytes = [own, peer].map((id) => serializePage(r.files.get(id)!));
				const store = new BoardStore(r.host);
				const save = r.host.saveNow;
				r.host.saveNow = async () => {};
				r.host.landed = () => false;
				await store.open(path);
				expect.soft(store.strokes(path)).toEqual([survivor]);
				expect([own, peer].map((id) => serializePage(r.files.get(id)!))).toEqual(bytes);
				expect(r.owners[peer]).toBe(path);
				store.close(path);
				r.host.saveNow = save;
				r.host.landed = () => true;
				await store.open(path);
				expect.soft(store.strokes(path)).toEqual([survivor]);
				expect.soft(roundTrip(r.files.get(own)!).strokes).toEqual([survivor]);
				expect(r.owners[peer]).toBeUndefined();
				const reopened = await device(r.files.get(own)!);
				await reopened.merge(stale);
				expect.soft(reopened.current()).toEqual([survivor]);
				const later = roundTrip({ ...original(), strokes: [{ ...x, width: 9 }, { ...survivor, id: "independent" }] });
				await reopened.merge(later);
				expect.soft(reopened.page().strokes).toEqual([survivor, ...later.strokes]);
			}
		}],
		["undo after unrelated merge restores opaque stroke fields and the live mark", async () => {
			const seed = original();
			seed.unknownByObject.x = { future: [3, 2] };
			const a = await device(seed);
			const history = retainedHistory(a);
			try {
				const before = a.current().slice();
				expect(a.page().unknownByObject.x).toEqual(seed.unknownByObject.x);
				a.change([], "x");
				history.record(before, []);
				await a.store.flush(path);
				const erased = a.page();
				const mark = marks(erased)[0]!;
				expect(mark).toMatchObject({ id: "x", live: false });
				const other = boardPage(peer, path, ["y"]);
				other.unknownByObject.y = { future: [8, 9] };
				await a.merge(other);
				history.toolbar("undo");
				await a.store.flush(path);
				const check = (d: Device) => {
					expect.soft(d.current()).toEqual([...before, ...roundTrip(other).strokes]);
					expect.soft(d.page().strokes).toEqual(d.current());
					expect.soft(d.page().unknownByObject.x).toEqual(seed.unknownByObject.x);
					expect.soft(d.page().unknownByObject.y).toEqual(other.unknownByObject.y);
					expect.soft(marks(d.page())).toEqual([{ ...mark, live: true, n: mark.n + 1 }]);
				};
				check(a);
				await a.merge(erased);
				check(await device(a.page()));
				history.toolbar("redo");
				await a.store.flush(path);
				expect.soft(a.page().strokes).toEqual(roundTrip(other).strokes);
				expect.soft(a.page().unknownByObject.y).toEqual(other.unknownByObject.y);
				expect.soft(marks(a.page())).toEqual([{ ...mark, live: false, n: 3 }]);
			} finally {
				history.unwrap();
			}
		}],
		["erased conflict stays erased on replay of the exact peer", async (a, x) => {
			const b = await device();
			a.change([{ ...x, width: 3 }], "x");
			b.change([{ ...x, width: 7 }], "x");
			await a.store.flush(path);
			await b.store.flush(path);
			const stale = b.page();
			await a.merge(stale);
			const kept = a.current()[0]!, removed = a.current()[1]!;
			expect([kept.width, removed.width]).toEqual([3, 7]);
			expect(removed.id).not.toBe("x");
			a.change([kept], removed.id);
			await a.store.flush(path);
			expect(a.page().strokes).toEqual([kept]);
			expect(marks(a.page()).some(m => m.id === removed.id && !m.live)).toBe(true);
			await a.merge(stale);
			expect.soft(a.current()).toEqual([kept]);
			expect.soft(a.page().strokes).toEqual([kept]);
			const reverse = await device(stale);
			await reverse.merge(a.page());
			expect.soft(reverse.current()).toEqual([kept]);
			const reopened = await device(a.page());
			await reopened.merge(stale);
			expect.soft(reopened.current()).toEqual([kept]);
			await reopened.merge({ ...stale, strokes: [{ ...x, width: 9 }] });
			expect.soft(reopened.current().map((s) => s.width)).toEqual([3, 9]);
		}],
		["erased conflict stays erased when the stale peer is read first, and the other two survive", async (a, x) => {
			const b = await device();
			const y = { ...stroke("y"), width: 4 };
			a.change([{ ...x, width: 3 }], "x");
			b.change([{ ...x, width: 7 }, y], "x");
			await a.store.flush(path);
			await b.store.flush(path);
			const stale = b.page();
			await a.merge(stale);
			const [mine, copy, other] = a.current();
			expect([mine!.id, mine!.width, copy!.width, other!.id]).toEqual(["x", 3, 7, "y"]);
			expect(copy!.id).not.toBe("x");
			a.change([copy!, other!], "x");
			await a.store.flush(path);
			expect(ids(a.page().strokes)).toEqual([copy!.id, "y"]);
			await a.merge(stale, true);
			const look = a.current().slice();
			expect.soft(look.map((s) => s.id + " " + s.width).sort()).toEqual([copy!.id + " 7", "y 4"].sort());
			expect.soft(a.page().strokes).toEqual(look);
			await a.store.flush(path);
			const reopened = await device(a.page());
			expect.soft(reopened.current()).toEqual(look);
			await reopened.merge(stale, true);
			expect.soft(reopened.current()).toEqual(look);
			expect.soft(reopened.page().strokes).toEqual(look);
		}],
		["a stroke edited and put back to the same form on another device while erased here survives: its come-back count is higher", async (a, x) => {
			const b = await device();
			b.change([{ ...x, width: 7 }], "x");
			await b.store.flush(path);
			b.change([x], "x");
			await b.store.flush(path);
			expect(b.current()).toEqual([x]);
			a.change([], "x");
			await a.store.flush(path);
			const here = marks(a.page()).find((m) => m.id === "x")!;
			expect(here).toMatchObject({ id: "x", live: false });
			const back = b.page();
			const there = marks(back).find((m) => m.id === "x" && m.form === here.form);
			expect.soft(there).toMatchObject({ live: true });
			expect.soft(there?.n ?? 0).toBeGreaterThan(here.n);
			await a.merge(back);
			expect.soft(a.current()).toEqual([x]);
			expect.soft(a.page().strokes).toEqual([x]);
			await a.store.flush(path);
			const reopened = await device(a.page());
			expect.soft(reopened.current()).toEqual([x]);
			await reopened.merge(back);
			expect.soft(reopened.current()).toEqual([x]);
		}],
		["erased conflict copy stays erased when the stale peer is read first: reversed arrival, the erased stroke is the copy", async (a, x) => {
			const b = await device();
			const y = { ...stroke("y"), width: 4 };
			a.change([{ ...x, width: 3 }], "x");
			b.change([{ ...x, width: 7 }, y], "x");
			await a.store.flush(path);
			await b.store.flush(path);
			const stale = b.page();
			await a.merge(stale);
			const [mine, copy, other] = a.current();
			expect([mine!.id, mine!.width, copy!.width, other!.id]).toEqual(["x", 3, 7, "y"]);
			expect(copy!.id).not.toBe("x");
			a.change([mine!, other!], copy!.id);
			await a.store.flush(path);
			expect(ids(a.page().strokes)).toEqual(["x", "y"]);
			expect(marks(a.page()).some((m) => m.id === copy!.id && !m.live)).toBe(true);
			await a.merge(stale, true);
			const look = a.current().slice();
			expect.soft(look.map((s) => s.id + " " + s.width).sort()).toEqual(["x 3", "y 4"]);
			expect.soft(a.page().strokes).toEqual(look);
			await a.store.flush(path);
			const reopened = await device(a.page());
			expect.soft(reopened.current()).toEqual(look);
			await reopened.merge(stale, true);
			expect.soft(reopened.current()).toEqual(look);
			expect.soft(reopened.page().strokes).toEqual(look);
		}],
		["an erased stroke whose id was made from another conflict id stays erased when the stale peer comes back", async (_a, x) => {
			const seven = roundTrip({ ...original(), strokes: [{ ...x, width: 7 }] }).strokes[0]!;
			const alias = boardAlternates(seven)[0]!;
			const here = await device(roundTrip({ ...original(), strokes: [{ ...x, width: 3 }, { ...x, id: alias, width: 8 }] }));
			const stale = roundTrip({ ...original(), pageId: peer, strokes: [seven] });
			await here.merge(stale);
			const third = here.current()[2]!;
			expect(here.current().map((s) => s.width)).toEqual([3, 8, 7]);
			expect(["x", alias, ...boardAlternates(seven)]).not.toContain(third.id);
			here.change(here.current().slice(0, 2), third.id);
			await here.store.flush(path);
			expect(marks(here.page()).map((m) => [m.id, m.live])).toEqual([[third.id, false]]);
			await here.merge(stale);
			const look = here.current().slice();
			expect.soft(look.map((s) => s.id + " " + s.width)).toEqual(["x 3", alias + " 8"]);
			expect.soft(here.page().strokes).toEqual(look);
			await here.store.flush(path);
			const reopened = await device(here.page());
			expect.soft(reopened.current()).toEqual(look);
			await reopened.merge(stale);
			expect.soft(reopened.current()).toEqual(look);
			expect.soft(reopened.page().strokes).toEqual(look);
		}],
		["unreadable peer metadata survives retirement", async (a) => {
			const foreign = boardPage(peer, path, ["y"]);
			const opaque = [{id:"y",form:"1:2:3",n:"future",live:false}];
			foreign.unknownTop.gone = opaque;
			expect(roundTrip(foreign).unknownTop.gone).toEqual(opaque);
			await a.merge(foreign);
			expect(ids(a.current())).toEqual(["x","y"]);
			expect(a.page().unknownTop.gone).toEqual(opaque);
		}],
		["redo of old erase spares changed peer form under retained history", async (a, x) => {
			const unexpected = () => { throw new Error("unexpected board step"); };
			const board = {history:{data:[{}],current:0},undo:unexpected,redo:unexpected};
			const h = new BoardInkHistory(board, (next, removed) => a.store.commit(path, next, removed), a.current, () => a.store.cuts(path));
			expect(h.wrap()).toBe(true);
			const before = a.current().slice();
			a.change([], "x");
			h.record(before, []);
			await a.store.flush(path);
			const erasedMarks = marks(a.page());
			const changed = roundTrip({ ...original(), strokes: [{ ...x, width: 7 }] });
			await a.merge(changed);
			expect(a.current()).toEqual(changed.strokes);
			h.toolbar("undo");
			await a.store.flush(path);
			const undone = a.page().strokes;
			h.toolbar("redo");
			await a.store.flush(path);
			const redone = a.page().strokes;
			expect.soft(marks(a.page())).toEqual([{ ...erasedMarks[0]!, n: 3, live: false }]);
			await a.merge(changed);
			h.unwrap();
			expect.soft(undone).toContainEqual(changed.strokes[0]);
			expect.soft(redone).toContainEqual(changed.strokes[0]);
			expect.soft(a.current()).toContainEqual(changed.strokes[0]);
			expect.soft(a.page().strokes).toContainEqual(changed.strokes[0]);
		}],
		["opaque and decoded marks retain both files through an interrupted write in either order", async (a) => {
			a.change([], "x");
			const erased = a.page();
			const opaque = original();
			opaque.unknownTop.gone = { future: ["keep", 9] };
			for (const pair of [[opaque, erased], [erased, opaque]]) {
				const r = rig();
				r.vault.add(path);
				for (const [i, id] of [own, peer].entries()) {
					r.owners[id] = path;
					r.files.set(id, roundTrip({ ...pair[i]!, pageId: id }));
				}
				const source = serializePage(r.files.get(peer)!);
				const save = r.host.saveNow;
				r.host.saveNow = async () => {};
				r.host.landed = () => false;
				for (let pass = 0; pass < 3; pass++) {
					const store = new BoardStore(r.host);
					await store.open(path);
					expect(store.strokes(path)).toEqual([]);
					expect(r.owners[peer]).toBe(path);
					expect(serializePage(r.files.get(peer)!)).toBe(source);
					expect(r.trash).toEqual([]);
					if (pass) expect(r.files.get(own)!.strokes).toEqual([]);
					expect(roundTrip(r.files.get(own)!).unknownTop.gone).toEqual(pair[0]!.unknownTop.gone);
					expect(roundTrip(r.files.get(own)!).gone).toEqual(pair[0]!.gone);
					store.close(path);
					r.host.saveNow = save;
					r.host.landed = () => true;
				}
			}
		}],
		["history removes proven pieces only, keeping a peer edit under the same piece ID", async (a, x) => {
			const piece = { ...x, id: "piece" };
			const other = { ...x, id: "other" };
			const edited = { ...piece, width: 9 };
			const changed = roundTrip({ ...original(), strokes: [edited] }).strokes[0]!;
			expect(changed).toEqual({ ...edited, bbox: changed.bbox });
			expect(changed.id).toBe("piece");
			expect(changed.width).toBe(9);
			expect(changed.points).toEqual(piece.points);
			a.change([changed, other], "x");
			const cuts = a.store.cuts(path);
			cuts.set("x", recordCut(x, [piece, other]));
			const removed: string[] = [];
			const next = stepOnto(a.current(), [x], [], cuts, removed);
			expect(next).toEqual([changed]);
			expect(removed).toEqual(["other"]);
			a.change(next, ...removed);
			await a.store.flush(path);
			expect((await device(a.page())).current()).toEqual([changed]);
		}],
		["decoder keeps a note's gone key byte for byte", async () => {
			const note = emptyPage("note");
			note.unknownTop.gone = [{ id: "x", form: "1:2:3", n: 1, live: false }];
			const bytes = serializePage(note);
			const back = parsePage(bytes, "note").data;
			expect(back.unknownTop.gone).toEqual(note.unknownTop.gone);
			expect(serializePage(back)).toBe(bytes);
		}],
		["decoder preserves a board's whole unreadable list without dropping ink", async () => {
			const seed = original();
			const record = JSON.parse(serializePage(seed)).strokes[0];
			delete record.id;
			const form = contentStamp("x|" + JSON.stringify(record, Object.keys(record).sort()));
			const gone = [{ id: "x", form, n: 1, live: false }, { id: "bad", form, n: "future", live: false }];
			seed.unknownTop.gone = gone;
			const a = await device(seed);
			expect(ids(a.current())).toEqual(["x"]);
			await a.merge(boardPage(peer, path, ["y"]));
			expect(ids(a.current())).toEqual(["x", "y"]);
			a.change([a.current()[0]!], "y");
			await a.store.flush(path);
			expect(ids(a.page().strokes)).toEqual(["x"]);
			expect(JSON.stringify(a.page().unknownTop.gone)).toBe(JSON.stringify(gone));
		}],
		["erase keeps only the pieces", async (a, x) => {
			const pieces = [{ ...x, id: "left", points: x.points.slice(0, 1) }, { ...x, id: "right", points: x.points.slice(1) }];
			a.change(pieces, "x");
			await a.merge(original());
			expect(ids(a.current())).toEqual(["left", "right"]);
			expect(marks(a.page())).toMatchObject([{ id: "x", n: 1, live: false }]);
		}],
		["a later edit on the other device survives an erase", async (a, x) => {
			a.change([], "x");
			const edited = roundTrip({ ...original(), strokes: [{ ...x, width: 5 }] });
			await a.merge(edited);
			expect(a.current()).toEqual(edited.strokes);
		}],
		["undo restores ink and redo removes it after merge", async (a, x) => {
			a.change([], "x");
			a.change([x]);
			await a.merge(original());
			expect(a.current()).toEqual([x]);
			a.change([], "x");
			await a.merge(original());
			expect(a.current()).toEqual([]);
			expect(marks(a.page())).toMatchObject([{ n: 3, live: false }]);
		}],
		["a board without marks keeps its bytes", async (a, x) => {
			const bytes = serializePage(original());
			expect(JSON.parse(bytes)).not.toHaveProperty("gone");
			a.change([x]);
			await a.store.flush(path);
			expect(serializePage(a.page())).toBe(bytes);
		}],
		["older build merge keeps the first file's marks only (dev builds)", async (a) => {
			a.change([], "x");
			const raw = serializePage(a.page());
			const gone = JSON.parse(raw).gone;
			expect(gone).toHaveLength(1);
			const old = JSON.parse(raw);
			delete old.gone;
			const copy = parsePage(JSON.stringify(old), own).data;
			copy.unknownTop.gone = gone;
			expect(JSON.stringify(JSON.parse(serializePage(copy)).gone)).toBe(JSON.stringify(gone));
		}],
		["one device moves a stroke and its old form stays gone", async (a, x) => {
			const moved = { ...x, points: x.points.map((p) => ({ ...p, x: p.x + 12 })) };
			a.change([moved], "x");
			await a.merge(original());
			expect(a.current()).toHaveLength(1);
			expect(a.current()[0]!.points).toEqual(moved.points);
		}],
		["two devices changed one stroke: both kept", async (a, x) => {
			const b = await device();
			a.change([{ ...x, width: 3 }], "x");
			b.change([{ ...x, width: 7 }], "x");
			await a.merge(b.page());
			expect(a.current().map((s) => s.width)).toEqual([3, 7]);
			expect(new Set(ids(a.current())).size).toBe(2);
		}],
		["memory wins over the stale own file before flush", async (a) => {
			const stale = a.page();
			a.change([], "x");
			const board = a.store["boards"].get(path)!;
			a.store["takeUnion"](board, [stale, boardPage(peer, path, ["y"])]);
			expect(ids(a.current())).toEqual(["y"]);
			await a.store.flush(path);
			expect(ids(a.page().strokes)).toEqual(["y"]);
		}],
		["an erase reaches both devices before undo and redo", async (a, x) => {
			const b = await device();
			a.change([], "x");
			await b.merge(a.page());
			expect(b.current()).toEqual([]);
			a.change([x]);
			await a.merge(b.page());
			await b.merge(a.page());
			expect([a.current(), b.current()]).toEqual([[x], [x]]);
			a.change([], "x");
			await b.merge(a.page());
			await a.merge(b.page());
			expect([a.current(), b.current()]).toEqual([[], []]);
		}],
		["undo Detach restores old ids after the marks spread", async (a, x) => {
			const b = await device();
			a.change([{ ...x, id: "settled" }], "x");
			await b.merge(a.page());
			expect(ids(b.current())).toEqual(["settled"]);
			a.change([x], "settled");
			await a.merge(b.page());
			await b.merge(a.page());
			expect([a.current(), b.current()]).toEqual([[x], [x]]);
		}],
		["erase and undo at once on two devices: ink kept", async (a, x) => {
			const b = await device();
			a.change([], "x");
			b.change([], "x");
			b.change([x]);
			await a.merge(b.page());
			expect(a.current()).toEqual([x]);
			const tied = JSON.parse(serializePage(a.page()));
			expect(tied.gone).toHaveLength(1);
			tied.gone[0].live = false;
			tied.strokes = [];
			await a.merge(parsePage(JSON.stringify(tied), peer).data);
			expect(a.current()).toEqual([x]);
			expect(marks(a.page())).toMatchObject([{ n: 2, live: true }]);
		}],
		["a live entry survives reopen and beats the older erase", async (a, x) => {
			a.change([], "x");
			const erased = a.page();
			a.change([x]);
			const reopened = await device(a.page());
			expect(marks(reopened.page())).toMatchObject([{ id: "x", n: 2, live: true }]);
			await reopened.merge(erased);
			expect(reopened.current()).toEqual([x]);
		}],
	];
	it.each(cases)("%s", async (_name, run) => {
		const a = await device();
		await run(a, a.current()[0]!);
	});
});

describe("BoardStore: owners that changed on another device", () => {
	it("a board open blank gains an owner by sync, then takes a first stroke: the stroke makes the board's own id and is written under it, the copy does not lock, no notice shows, and a reopen shows both devices' ink", async () => {
		const r = rig();
		const store = new BoardStore(r.host);
		r.vault.add("B.canvas");
		expect(await store.open("B.canvas")).toEqual([]);
		r.owners["remote.board"] = "B.canvas";
		r.files.set("remote.board", boardPage("remote.board", "B.canvas", ["remote1"]));
		store.commit("B.canvas", [stroke("local1")]);
		expect(r.owners, "the stroke's own id beside the other device's").toEqual({ "remote.board": "B.canvas", "b1.board": "B.canvas" });
		expect(r.writes, "the first stroke's write").toEqual(["b1.board"]);
		expect(r.ownerSaves(), "the owners were not saved").toBe(1);
		store.commit("B.canvas", [stroke("local1"), stroke("local2")]);
		await store.flush("B.canvas");
		await ticks();
		expect(store.locked("B.canvas"), "the copy locked").toBe(false);
		expect(r.notices, "a notice showed").toEqual([]);
		expect(new Set(r.writes), "an id other than the copy's own was written").toEqual(new Set(["b1.board"]));
		expect(ids(store.strokes("B.canvas")).sort(), "the copy holds both strokes and the other device's, read at once").toEqual(["local1", "local2", "remote1"]);
		expect(ids(r.files.get("remote.board")!.strokes), "the other device's file changed").toEqual(["remote1"]);
		expect(ids(r.files.get("b1.board")!.strokes).filter((id) => id.startsWith("local")), "the strokes drawn here are in the copy's own file").toEqual(["local1", "local2"]);
		store.close("B.canvas");
		expect(ids(await store.open("B.canvas")).sort(), "reopened: every stroke once").toEqual(["local1", "local2", "remote1"]);
		expect(Object.keys(r.owners), "one id after the reopen joined them").toHaveLength(1);
	});

	it("a board open on its second id, which a merge on another device retires by sync, then renamed on this device: the kept id's claim moves, and the retired id's file is not written again", async () => {
		const r = rig();
		const store = new BoardStore(r.host);
		r.vault.add("B.canvas");
		r.owners["kept.board"] = "B.canvas";
		r.owners["mine.board"] = "B.canvas";
		r.files.set("mine.board", boardPage("mine.board", "B.canvas", ["s0"]));
		expect(ids(await store.open("B.canvas")), "the copy before the sync").toEqual(["s0"]);
		r.files.set("kept.board", boardPage("kept.board", "B.canvas", ["s0", "k1"]));
		delete r.owners["mine.board"];
		r.files.delete("mine.board");
		store.renamed("B.canvas", "C.canvas");
		expect(r.owners, "the claims after the rename").toEqual({ "kept.board": "C.canvas" });
		expect(r.writes, "the rename wrote ink").toEqual([]);
		expect(r.files.has("mine.board"), "the retired id's file was written again").toBe(false);
	});

	it("a board with two owner ids opens showing both files' strokes, each stroke id once; the union is written to one id, the other id's file goes to the ink trash and its claim goes", async () => {
		const r = rig();
		r.vault.add("B.canvas");
		r.owners["a.board"] = "B.canvas";
		r.owners["b.board"] = "B.canvas";
		r.files.set("a.board", boardPage("a.board", "B.canvas", ["s0", "a1"]));
		r.files.set("b.board", boardPage("b.board", "B.canvas", ["s0", "b1"]));
		const store = new BoardStore(r.host);
		expect(ids(await store.open("B.canvas")), "the board shows").toEqual(["s0", "a1", "b1"]);
		expect(ids(r.files.get("a.board")?.strokes ?? []), "the kept id's file").toEqual(["s0", "a1", "b1"]);
		expect(r.trash, "the ink trash").toEqual(["b.board"]);
		expect(r.owners, "the owners").toEqual({ "a.board": "B.canvas" });
		r.writes.length = 0;
		store.commit("B.canvas", [stroke("s0"), stroke("a1"), stroke("b1"), stroke("c1")]);
		expect(r.writes, "a later stroke writes to the kept id only").toEqual(["a.board"]);
	});

	it("the other id retires only after the write to the kept id lands; a write that fails retires nothing", async () => {
		for (const fails of [false, true]) {
			const tag = fails ? "the write fails" : "the write lands";
			const r = rig();
			r.vault.add("B.canvas");
			r.owners["a.board"] = "B.canvas";
			r.owners["b.board"] = "B.canvas";
			r.files.set("a.board", boardPage("a.board", "B.canvas", ["a1"]));
			r.files.set("b.board", boardPage("b.board", "B.canvas", ["b1"]));
			let land!: () => void;
			const landed = new Promise<void>((res) => (land = res));
			const save = r.host.saveNow;
			r.host.saveNow = async (id, page) => {
				await landed;
				if (fails) throw new Error("the disk is full");
				await save(id, page);
			};
			const store = new BoardStore(r.host);
			const opened = store.open("B.canvas");
			for (let i = 0; i < 6; i++) await Promise.resolve();
			expect(r.trash, `[${tag}] retired before the write landed`).toEqual([]);
			expect(Object.keys(r.owners), `[${tag}] a claim went before the write landed`).toEqual(["a.board", "b.board"]);
			land();
			expect(ids(await opened), `[${tag}] the board shows`).toEqual(["a1", "b1"]);
			if (fails) {
				expect(r.trash, `[${tag}] the ink trash`).toEqual([]);
				expect(Object.keys(r.owners), `[${tag}] the owners`).toEqual(["a.board", "b.board"]);
				expect(r.files.has("b.board"), `[${tag}] the other id's file`).toBe(true);
			} else {
				expect(r.trash, `[${tag}] the ink trash`).toEqual(["b.board"]);
				expect(r.owners, `[${tag}] the owners`).toEqual({ "a.board": "B.canvas" });
			}
		}
	});

	it("an owner id whose file has not arrived yet keeps its claim: the board shows the file that read and writes to it, and merges at the reopen after the file arrives", async () => {
		const r = rig();
		r.vault.add("B.canvas");
		r.owners["a.board"] = "B.canvas";
		r.owners["b.board"] = "B.canvas";
		r.files.set("b.board", boardPage("b.board", "B.canvas", ["b1"]));
		const store = new BoardStore(r.host);
		expect(ids(await store.open("B.canvas")), "the board shows").toEqual(["b1"]);
		store.commit("B.canvas", [stroke("b1"), stroke("b2")]);
		expect(r.writes, "the stroke is written to the file that read").toEqual(["b.board"]);
		expect(r.files.has("a.board"), "a file was made for the id whose file has not arrived").toBe(false);
		expect(r.trash, "the ink trash").toEqual([]);
		expect(Object.keys(r.owners), "the owners").toEqual(["a.board", "b.board"]);
		store.close("B.canvas");
		r.files.set("a.board", boardPage("a.board", "B.canvas", ["a1"]));
		expect(ids(await store.open("B.canvas")), "reopened after the file arrived").toEqual(["a1", "b1", "b2"]);
		expect(r.owners, "the owners after the merge").toEqual({ "a.board": "B.canvas" });
		expect(r.trash, "the ink trash after the merge").toEqual(["b.board"]);
	});

	it("a board whose only owner id's file has not arrived yet opens blank: its first stroke makes its own id and never writes that id, and a reopen after the file arrives shows both strokes under one id", async () => {
		const r = rig();
		r.vault.add("B.canvas");
		r.owners["a.board"] = "B.canvas";
		const store = new BoardStore(r.host);
		expect(await store.open("B.canvas"), "the board shows").toEqual([]);
		store.commit("B.canvas", [stroke("m1")]);
		expect(r.files.has("a.board"), "a file was made for the id whose file has not arrived").toBe(false);
		expect(r.writes, "the first stroke's write").toEqual(["b1.board"]);
		expect(r.owners, "the owners after the first stroke").toEqual({ "a.board": "B.canvas", "b1.board": "B.canvas" });
		expect(store.locked("B.canvas"), "the board locked").toBe(false);
		expect(r.notices, "a notice showed").toEqual([]);
		store.close("B.canvas");
		r.files.set("a.board", boardPage("a.board", "B.canvas", ["a1"]));
		expect(ids(await store.open("B.canvas")), "reopened after the file arrived").toEqual(["a1", "m1"]);
		expect(r.owners, "the owners after the merge").toEqual({ "a.board": "B.canvas" });
		expect(r.trash, "the ink trash after the merge").toEqual(["b1.board"]);
	});

	it("a board with two owner ids keeps the same id whichever order the owners list them in, so two devices merging at once keep one id", async () => {
		for (const order of [["a.board", "b.board"], ["b.board", "a.board"]]) {
			const tag = order.join(" then ");
			const r = rig();
			r.vault.add("B.canvas");
			for (const id of order) r.owners[id] = "B.canvas";
			r.files.set("a.board", boardPage("a.board", "B.canvas", ["a1"]));
			r.files.set("b.board", boardPage("b.board", "B.canvas", ["b1"]));
			const store = new BoardStore(r.host);
			expect(ids(await store.open("B.canvas")), `[${tag}] the board shows`).toEqual(["a1", "b1"]);
			expect(r.owners, `[${tag}] the owners after the merge`).toEqual({ "a.board": "B.canvas" });
			expect(r.trash, `[${tag}] the ink trash`).toEqual(["b.board"]);
			expect(ids(r.files.get("a.board")?.strokes ?? []), `[${tag}] the kept id's file`).toEqual(["a1", "b1"]);
		}
	});
});

function twoIds(r: ReturnType<typeof rig>): void {
	r.vault.add("B.canvas");
	r.owners["a.board"] = "B.canvas";
	r.owners["b.board"] = "B.canvas";
	r.files.set("a.board", boardPage("a.board", "B.canvas", ["a1"]));
	r.files.set("b.board", boardPage("b.board", "B.canvas", ["b1"]));
}

const ticks = async (): Promise<void> => {
	for (let i = 0; i < 8; i++) await Promise.resolve();
};

describe("BoardStore: a board with two owner ids renamed or deleted", () => {
	it("a rename moves every claim: a new board made at the old path opens blank, and the renamed board shows both ids' ink", async () => {
		const r = rig();
		twoIds(r);
		const store = new BoardStore(r.host);
		r.vault.delete("B.canvas");
		r.vault.add("C.canvas");
		store.renamed("B.canvas", "C.canvas");
		expect(r.owners, "the claims after the rename").toEqual({ "a.board": "C.canvas", "b.board": "C.canvas" });
		expect(r.ownerSaves(), "the owners saves").toBe(1);
		r.vault.add("B.canvas");
		expect(await store.open("B.canvas"), "a new board at the old path").toEqual([]);
		expect(ids(await store.open("C.canvas")), "the renamed board").toEqual(["a1", "b1"]);
	});

	it("a delete takes every id through the grace; a restore inside it brings them all back; a board renamed onto the path inside it keeps only its own ink", async () => {
		for (const mode of ["not restored", "restored in the grace", "another board renamed onto the path"] as const) {
			const r = rig();
			twoIds(r);
			r.owners["x.board"] = "X.canvas";
			r.files.set("x.board", boardPage("x.board", "X.canvas", ["x1"]));
			r.vault.add("X.canvas");
			const store = new BoardStore(r.host);
			r.vault.delete("B.canvas");
			store.deleted("B.canvas");
			if (mode === "restored in the grace") {
				r.vault.add("B.canvas");
				store.created("B.canvas");
			}
			if (mode === "another board renamed onto the path") {
				r.vault.delete("X.canvas");
				r.vault.add("B.canvas");
				store.renamed("X.canvas", "B.canvas");
			}
			await r.advance(BOARD_DELETE_GRACE_MS);
			await ticks();
			if (mode === "restored in the grace") {
				expect(r.trash, `[${mode}] the ink trash`).toEqual([]);
				expect(r.owners, `[${mode}] the owners`).toEqual({ "a.board": "B.canvas", "b.board": "B.canvas", "x.board": "X.canvas" });
				expect(ids(await store.open("B.canvas")), `[${mode}] the board`).toEqual(["a1", "b1"]);
			} else {
				expect([...r.trash].sort(), `[${mode}] the ink trash`).toEqual(["a.board", "b.board"]);
				const x = mode === "not restored" ? "X.canvas" : "B.canvas";
				expect(r.owners, `[${mode}] the owners`).toEqual({ "x.board": x });
				r.vault.add("B.canvas");
				expect(ids(await store.open("B.canvas")), `[${mode}] the board at the path`).toEqual(mode === "not restored" ? [] : ["x1"]);
			}
		}
	});

	it("a delete, a restore and a delete again inside the first grace: no id goes at the first grace's end, and a restore then brings them all back", async () => {
		const r = rig();
		twoIds(r);
		const store = new BoardStore(r.host);
		r.vault.delete("B.canvas");
		store.deleted("B.canvas");
		await r.advance(3_000);
		r.vault.add("B.canvas");
		store.created("B.canvas");
		r.vault.delete("B.canvas");
		store.deleted("B.canvas");
		await r.advance(BOARD_DELETE_GRACE_MS - 3_000);
		await ticks();
		expect(r.trash, "the ink trash at the first grace's end").toEqual([]);
		r.vault.add("B.canvas");
		store.created("B.canvas");
		await r.advance(BOARD_DELETE_GRACE_MS);
		await ticks();
		expect(r.trash, "the ink trash after the second grace").toEqual([]);
		expect(r.owners, "the owners").toEqual({ "a.board": "B.canvas", "b.board": "B.canvas" });
		expect(ids(await store.open("B.canvas")), "the board").toEqual(["a1", "b1"]);
	});
});

describe("BoardStore: settings that could not be read at launch", () => {
	it("a board opens locked: its first stroke makes no id and writes nothing, a board no pane has open takes none either, and no lock notice shows", async () => {
		const r = rig();
		r.flags.readFailed = true;
		const store = new BoardStore(r.host);
		r.vault.add("B.canvas");
		expect(await store.open("B.canvas")).toEqual([]);
		expect(store.locked("B.canvas"), "the board is not locked").toBe(true);
		store.commit("B.canvas", [stroke("s1")]);
		await store.flush("B.canvas");
		store.commit("C.canvas", [stroke("s2")]);
		expect(r.owners, "an id was made").toEqual({});
		expect(r.writes, "a board wrote").toEqual([]);
		expect(r.ownerSaves(), "the owners were saved").toBe(0);
		expect(r.notices, "a notice beyond the launch one").toEqual([]);
		store.close("B.canvas");
		r.flags.readFailed = false;
		expect(await store.open("B.canvas")).toEqual([]);
		store.commit("B.canvas", [stroke("s1")]);
		expect(r.writes, "a board opened after a good read").toEqual(["b1.board"]);
	});
});
