import { describe, expect, it } from "vitest";
import type { InkStroke } from "../ink/Stroke";
import { cardAttachmentData } from "../inline/InkAttachments";
import { emptyPage, parsePage, serializePage, type PageData } from "../model/PageData";
import { BoardStore, type BoardRead, type BoardStoreHost } from "./BoardStore";

const settle = async () => {
	for (let i = 0; i < 20; i++) await Promise.resolve();
};

function stroke(id: string): InkStroke {
	return { id, tool: "pen", color: "#000000", width: 2, createdAt: 1, points: [{ x: 0, y: 0, pressure: 0.5, t: 0 }, { x: 10, y: 5, pressure: 0.5, t: 8 }] } as unknown as InkStroke;
}

function storeRig() {
	const files = new Map<string, PageData>();
	const owners: Record<string, string> = {};
	const trash: string[] = [];
	const notices: string[] = [];
	const flags = { landed: true };
	let seq = 0;
	const host: BoardStoreHost = {
		owners: () => owners,
		saveOwners: () => undefined,
		newId: () => `b${++seq}.board`,
		load: async (id): Promise<BoardRead | null> => {
			const data = files.get(id);
			return data ? { data: parsePage(serializePage(data), id).data } : null;
		},
		schedule: (id, page) => void files.set(id, page),
		saveNow: async (id, page) => void files.set(id, page),
		landed: () => flags.landed,
		remove: async (id) => {
			trash.push(id);
			return files.delete(id);
		},
		exists: () => true,
		setTimer: () => 0,
		clearTimer: () => undefined,
		notice: (t) => void notices.push(t),
	};
	return { files, owners, trash, notices, flags, store: new BoardStore(host) };
}

function twoIdBoard(r: ReturnType<typeof storeRig>): string {
	const P = "P.canvas";
	r.owners["b1.board"] = P;
	r.owners["b2.board"] = P;
	r.files.set("b1.board", { ...emptyPage("b1.board"), surface: "canvas-board", boardPaths: [P], strokes: [stroke("s1")] } as PageData);
	const record = cardAttachmentData({ v: 2, id: "att-1", strokeIds: ["s2"], target: { kind: "card", card: "c1" }, ref: { x: 0, y: 0 } });
	r.files.set("b2.board", { ...emptyPage("b2.board"), surface: "canvas-board", boardPaths: [P], strokes: [stroke("s2")], attachments: [record] } as PageData);
	return P;
}

describe("Two files reach an open board by a delete's grace end (a rename heard as a delete and a create)", () => {
	async function joinRoad(shownDiffers: boolean) {
		const timers: Array<() => void> = [];
		const files = new Map<string, PageData>();
		const owners: Record<string, string> = {};
		const vault = new Set<string>(["Q.canvas"]);
		const notices: string[] = [];
		let seq = 10;
		const host: BoardStoreHost = {
			owners: () => owners,
			saveOwners: () => undefined,
			newId: () => `b${++seq}.board`,
			load: async (id): Promise<BoardRead | null> => {
				const data = files.get(id);
				return data ? { data: parsePage(serializePage(data), id).data } : null;
			},
			schedule: (id, page) => void files.set(id, page),
			saveNow: async (id, page) => void files.set(id, page),
			landed: () => true,
			remove: async (id) => files.delete(id),
			exists: (p) => vault.has(p),
			setTimer: (fn) => {
				timers.push(fn);
				return timers.length;
			},
			clearTimer: () => undefined,
			notice: (t) => void notices.push(t),
		};
		const store = new BoardStore(host);
		const P = "P.canvas";
		owners["b1.board"] = P;
		owners["b2.board"] = P;
		const rec = (shown?: { dx: number; dy: number }) => cardAttachmentData({ v: 2, id: "att-1", strokeIds: ["s2"], target: { kind: "card", card: "c1" }, ref: { x: 0, y: 0 }, ...(shown ? { shown } : {}) });
		files.set("b1.board", { ...emptyPage("b1.board"), surface: "canvas-board", boardPaths: [P], strokes: [stroke("s1"), stroke("s2")], attachments: [rec(shownDiffers ? { dx: 40, dy: 0 } : undefined)] } as PageData);
		files.set("b2.board", { ...emptyPage("b2.board"), surface: "canvas-board", boardPaths: [P], strokes: [stroke("s2")], attachments: [rec()] } as PageData);
		const locks: string[] = [];
		store.onLocked((p) => void locks.push(p));
		await store.open("Q.canvas");
		const stat = { mtime: 1000, size: 50 };
		store.deleted(P, stat);
		store.created("Q.canvas", stat);
		for (const fn of timers.splice(0)) fn();
		await settle();
		await settle();
		store.commit("Q.canvas", [...store.strokes("Q.canvas"), stroke("x")]);
		return { locked: store.locked("Q.canvas"), told: locks.length, notices: notices.length, holds: store.strokes("Q.canvas").map((s) => s.id) };
	}

	it("control: one record, same in both files: the open board takes the ink, and a pen line after it is kept", async () => {
		const out = await joinRoad(false);
		expect(out.locked).toBe(false);
		expect(out.holds).toContain("x");
	});

	it("shown differs: the pen line after the join is kept, or the panes are told the board locked", async () => {
		const out = await joinRoad(true);
		expect(out).toMatchObject({ locked: false, told: 0, notices: 0 });
		expect({ keptOrTold: out.holds.includes("x") || out.told > 0 }, `locked=${out.locked} told=${out.told} notices=${out.notices} holds=${out.holds.join(",")}`).toEqual({ keptOrTold: true });
	});
});

describe("One card record in two ink files of a board, differing only in shown", () => {
	it("control: the merge's write did not land, the card stands where it was attached: the next open merges, the board takes ink", async () => {
		const r = storeRig();
		const P = twoIdBoard(r);
		r.flags.landed = false;
		await r.store.open(P);
		expect(r.store.locked(P)).toBe(false);
		await r.store.flush(P);
		r.store.close(P);
		r.flags.landed = true;
		await r.store.open(P);
		expect(r.store.locked(P)).toBe(false);
		expect(r.trash).toContain("b2.board");
		r.store.close(P);
	});

	it("the merge's write did not land, then the card is seen moved (shown changes): every later open stays unlocked", async () => {
		const r = storeRig();
		const P = twoIdBoard(r);
		r.flags.landed = false;
		await r.store.open(P);
		expect(r.store.locked(P)).toBe(false);
		r.store.showAt(P, "att-1", 40, 0);
		await r.store.flush(P);
		r.store.close(P);
		r.flags.landed = true;
		await r.store.open(P);
		const first = r.store.locked(P);
		r.store.close(P);
		await r.store.open(P);
		const second = r.store.locked(P);
		r.store.close(P);
		expect({ first, second, notices: r.notices.length, retired: r.trash.includes("b2.board") }, "the board locked at every open, with the read-failure notice, and never merged").toEqual({ first: false, second: false, notices: 0, retired: true });
	});
});

it("two different card targets lock every pane once and leave both files intact", async () => {
	const r = storeRig();
	const path = twoIdBoard(r);
	const locks: string[] = [];
	r.store.onLocked((p) => void locks.push(p));
	r.files.get("b1.board")!.attachments = [cardAttachmentData({ v: 2, id: "att-1", strokeIds: ["s1"], target: { kind: "card", card: "other" }, ref: { x: 0, y: 0 } })];
	const before = [...r.files.values()].map((page) => serializePage(page));
	await Promise.all([r.store.open(path), r.store.open(path)]);
	expect(r.store.locked(path)).toBe(true);
	r.store.commit(path, [...r.store.strokes(path), stroke("refused")]);
	await r.store.flush(path);
	expect(r.store.strokes(path).map((s) => s.id)).not.toContain("refused");
	expect([...r.files.values()].map((page) => serializePage(page))).toEqual(before);
	expect(r.notices).toHaveLength(1);
	expect(locks).toEqual([path]);
});

const tieTo = (card: string, dx = 0) => cardAttachmentData({ v: 2, id: "att-1", strokeIds: ["s2"], target: { kind: "card", card }, ref: { x: 0, y: 0 }, ...(dx ? { shown: { dx, dy: 0 } } : {}) });

it("two files that differ only in where the card was last drawn join, and the place in the board's own file stands", async () => {
	const r = storeRig();
	const path = twoIdBoard(r);
	r.files.get("b1.board")!.strokes = [stroke("s1"), stroke("s2")];
	r.files.get("b1.board")!.attachments = [tieTo("c1", 40)];
	r.files.get("b2.board")!.attachments = [tieTo("c1", 15)];
	await r.store.open(path);
	expect.soft(r.store.locked(path), "locked").toBe(false);
	expect.soft(r.store.cardGroups(path).map((g) => [g.id, g.strokeIds, g.shown]), "the record").toEqual([["att-1", ["s2"], { dx: 40, dy: 0 }]]);
	expect.soft(r.trash, "the other file joined").toEqual(["b2.board"]);
	expect.soft(r.notices, "notices").toEqual([]);
});

it("the second file gains another card for one record while the open joins the two: the board locks with its notice and the panes are told", async () => {
	const r = storeRig();
	const path = twoIdBoard(r);
	r.files.get("b1.board")!.strokes = [stroke("s1"), stroke("s2")];
	r.files.get("b1.board")!.attachments = [tieTo("c1")];
	r.files.get("b2.board")!.attachments = [tieTo("c1")];
	const locks: string[] = [];
	r.store.onLocked((p) => void locks.push(p));
	const set = r.files.set.bind(r.files);
	let changed = false;
	r.files.set = (id, page) => {
		set(id, page);
		if (id !== "b1.board" || changed) return r.files;
		changed = true;
		return set("b2.board", { ...r.files.get("b2.board")!, attachments: [tieTo("other")] });
	};
	await r.store.open(path);
	expect(changed, "premise: the second file changed during the join").toBe(true);
	expect.soft(r.store.locked(path), "locked").toBe(true);
	expect.soft(r.notices.length, "notices").toBe(1);
	expect.soft(locks, "the panes told").toEqual([path]);
	expect.soft(r.trash, "files retired").toEqual([]);
	r.store.commit(path, [...r.store.strokes(path), stroke("refused")]);
	expect.soft(r.store.strokes(path).map((s) => s.id), "ink after the lock").toEqual(["s1", "s2"]);
});
