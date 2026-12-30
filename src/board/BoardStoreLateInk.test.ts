import { describe, expect, it } from "vitest";
import type { InkStroke } from "../ink/Stroke";
import { cardAttachmentData } from "../inline/InkAttachments";
import { emptyPage, parsePage, serializePage, type PageData } from "../model/PageData";
import { contentStamp } from "../persistence/PageStore";
import { BoardStore, unionPages, type BoardInkFiles, type BoardRead, type BoardStoreHost } from "./BoardStore";

const P = "B.canvas";
const LOCK_NOTICE = "Handwriting: this board's ink file could not be read so new ink is not being saved.";

function stroke(id: string, x = 0): InkStroke {
	return { id, tool: "pen", color: "#000000", width: 2, createdAt: 1, points: [{ x, y: 0, pressure: 0.5, t: 0 }, { x: x + 10, y: 5, pressure: 0.5, t: 8 }] } as unknown as InkStroke;
}

function boardPage(id: string, path: string, strokeIds: string[]): PageData {
	return { ...emptyPage(id), surface: "canvas-board", boardPaths: [path], strokes: strokeIds.map((s) => stroke(s)) };
}

const ids = (strokes: readonly InkStroke[]): string[] => strokes.map((s) => s.id);
const sorted = (strokes: readonly InkStroke[]): string[] => ids(strokes).sort();
const ticks = async (): Promise<void> => {
	for (let i = 0; i < 60; i++) await Promise.resolve();
};

function device(name: string) {
	const disk = new Map<string, string>();
	let known = new Map<string, string | null>();
	let waiting = new Map<string, PageData>();
	const answers = new Map<string, BoardRead>();
	const owners: Record<string, string> = {};
	const released: Record<string, true> = {};
	const vault = new Set<string>([P]);
	const writes: string[] = [];
	const loads: string[] = [];
	const notices: string[] = [];
	const trash: string[] = [];
	const flags = { readFailed: false };
	const hold: { read: Promise<void> | null } = { read: null };
	let ownerSaves = 0;
	let lists = 0;
	let seq = 0;
	const clock = { t: 1_000_000 };
	const timers: Array<() => void> = [];
	const put = (id: string, page: PageData): void => {
		const text = serializePage(page);
		disk.set(id, text);
		known.set(id, text);
	};
	const host: BoardStoreHost = {
		settingsReadFailed: () => flags.readFailed,
		owners: () => owners,
		released: () => released,
		saveOwners: () => void ownerSaves++,
		newId: () => `${name}${++seq}.board`,
		load: async (id) => {
			loads.push(id);
			const held = waiting.get(id);
			if (held) return { data: held };
			const text = disk.get(id);
			if (hold.read) await hold.read;
			const answer = answers.get(id);
			if (answer) return answer;
			if (text === undefined) {
				known.set(id, null);
				return null;
			}
			const read = parsePage(text, id);
			if (!read.damaged) known.set(id, text);
			return { data: read.data, ...(read.damaged ? { damaged: true } : {}), ...(read.futureVersion !== undefined ? { futureVersion: read.futureVersion } : {}) };
		},
		schedule: (id, page) => {
			writes.push(id);
			waiting.set(id, page);
		},
		saveNow: async (id, page) => {
			writes.push(id);
			waiting.delete(id);
			put(id, page);
		},
		landed: () => true,
		listIds: async () => {
			lists++;
			return [...disk.keys()];
		},
		remove: async (id) => {
			trash.push(id);
			return disk.delete(id);
		},
		exists: (path) => vault.has(path),
		setTimer: (fn) => timers.push(fn),
		clearTimer: () => undefined,
		notice: (text) => void notices.push(text),
		now: () => clock.t,
	};
	const files: BoardInkFiles = {
		externallyChanged: async (id) => !waiting.has(id) && disk.has(id) && disk.get(id) !== known.get(id),
		hasQueuedWrite: (id) => waiting.has(id),
		resolveFor: async (id) => ({ path: id, found: disk.has(id) }),
		readText: async (path) => disk.get(path) ?? "",
	};
	const d = {
		name, disk, answers, owners, released, vault, writes, loads, notices, trash, flags, hold, host, files,
		store: new BoardStore(host),
		ownerSaves: () => ownerSaves,
		lists: () => lists,
		waiting: () => waiting,
		land(): void {
			for (const [id, page] of waiting) put(id, page);
			waiting.clear();
		},
		graceEnds(): void {
			for (const fn of timers.splice(0)) fn();
		},
		check(list = false): Promise<boolean> {
			clock.t += 2000;
			return d.store.reloadOpen(files, list);
		},
		checkAtOnce: (list = false): Promise<boolean> => d.store.reloadOpen(files, list),
		checkIfAny: async (list = false): Promise<boolean> => (typeof (d.store as { reloadOpen?: unknown }).reloadOpen === "function" ? d.check(list) : false),
		onDisk(id: string): string[] {
			const text = disk.get(id);
			return text === undefined ? [] : ids(parsePage(text, id).data.strokes);
		},
		filesWith(strokeId: string): string[] {
			return [...disk.keys()].filter((id) => d.onDisk(id).includes(strokeId));
		},
		cold(): BoardStore {
			d.land();
			known = new Map();
			waiting = new Map();
			d.store = new BoardStore(host);
			return d.store;
		},
	};
	return d;
}

type Device = ReturnType<typeof device>;

function sync(from: Device, to: Device, ...fileIds: string[]): void {
	for (const id of fileIds) {
		const text = from.disk.get(id);
		if (text === undefined) to.disk.delete(id);
		else to.disk.set(id, text);
		if (from.owners[id] === undefined) delete to.owners[id];
		else to.owners[id] = from.owners[id]!;
	}
}

const text = (page: PageData): string => serializePage(page);

async function afterReopen(d: Device, panes: number, strokeId: string) {
	await d.store.flush(P);
	for (let i = 0; i < panes; i++) d.store.close(P);
	d.land();
	const reopened = ids(await d.store.open(P));
	await ticks();
	d.land();
	const inFiles = d.filesWith(strokeId);
	d.store.close(P);
	const cold = ids(await d.cold().open(P));
	return { reopened, cold, inFiles };
}

describe("an open board takes in ink that reaches the ink folder after its open", () => {
	it("late page, its owners row there first: the check after the file arrives puts its ink on the open board and in a second pane, and the board writes under that id from then on", async () => {
		const b = device("b");
		b.owners["a1.board"] = P;
		expect(await b.store.open(P), "the board opened").toEqual([]);
		const heard: string[] = [];
		b.store.onCommitted((path) => heard.push(path));
		expect(await b.check(), "a check with no file there took something in").toBe(false);
		b.disk.set("a1.board", text(boardPage("a1.board", P, ["k1"])));
		expect(await b.check(), "the check after the file arrived").toBe(true);
		expect(ids(b.store.strokes(P)), "the open board after the check").toEqual(["k1"]);
		expect(heard, "the panes on the board were told to draw").toEqual([P]);
		expect(ids(await b.store.open(P)), "a second pane on the board").toEqual(["k1"]);
		expect(b.writes, "taking a file in wrote").toEqual([]);
		expect(b.store.locked(P), "the board locked").toBe(false);
		b.store.commit(P, [...b.store.strokes(P), stroke("m1", 40)]);
		expect(b.writes, "the next stroke's write").toEqual(["a1.board"]);
		expect(b.owners, "the owners").toEqual({ "a1.board": P });
		b.land();
		expect(b.onDisk("a1.board"), "the file after the stroke").toEqual(["k1", "m1"]);
		expect(await b.check(), "this device's own write read as an arrival").toBe(false);
		expect(heard, "the panes were told again").toEqual([P, P]);
	});

	it("late page no owner claims (its owners row was lost on the way): a check that lists the ink folder claims it for the path it names and the open board shows it; a check that does not list leaves it", async () => {
		const b = device("b");
		expect(await b.store.open(P)).toEqual([]);
		b.disk.set("a1.board", text(boardPage("a1.board", P, ["k1"])));
		b.disk.set("other.board", text(boardPage("other.board", "Other.canvas", ["o1"])));
		b.disk.set("gone.board", text(boardPage("gone.board", P, ["g1"])));
		b.released["gone.board"] = true;
		const listed = b.lists();
		expect(await b.check(false), "a check that does not list took the file").toBe(false);
		expect(b.lists(), "the ink folder was listed by a check that does not list").toBe(listed);
		expect(await b.check(true), "the listing check").toBe(true);
		expect(ids(b.store.strokes(P)), "the open board after the listing check").toEqual(["k1"]);
		expect(b.owners, "the file is claimed for the path it names, and no other file is").toEqual({ "a1.board": P });
		expect(b.ownerSaves(), "the claim was saved").toBe(1);
		expect(ids(await b.store.open(P)), "a second pane").toEqual(["k1"]);
		const before = b.loads.filter((id) => id === "other.board").length;
		await b.check(true);
		await b.check(true);
		expect(b.loads.filter((id) => id === "other.board").length, "another board's file was read again with no change").toBe(before);
		expect(b.loads.includes("gone.board"), "a file whose claim was let go on purpose was read").toBe(false);
	});

	for (const mode of ["its write landed", "its write still waiting"] as const) {
		it(`a stroke drawn on the blank board before the late page arrives, ${mode}: both show, each once, the other id is never written from this copy, and the reopen joins the two ids once`, async () => {
			const b = device("b");
			expect(await b.store.open(P)).toEqual([]);
			b.store.commit(P, [stroke("m1", 40)]);
			expect(b.owners, "the stroke's own id").toEqual({ "b1.board": P });
			if (mode === "its write landed") b.land();
			b.disk.set("a1.board", text(boardPage("a1.board", P, ["k1"])));
			const late = b.disk.get("a1.board");
			expect(await b.check(true), "the listing check").toBe(true);
			expect(sorted(b.store.strokes(P)), "the open board: both, each once").toEqual(["k1", "m1"]);
			expect(sorted(await b.store.open(P)), "a second pane: both, each once").toEqual(["k1", "m1"]);
			expect(b.store.locked(P), "the board locked").toBe(false);
			b.land();
			expect(b.writes.includes("a1.board"), "the other id was written from this copy").toBe(false);
			expect(b.disk.get("a1.board"), "the late file's bytes changed").toBe(late);
			expect(b.onDisk("b1.board").includes("m1"), "the stroke drawn here is in its file").toBe(true);
			const o = await afterReopen(b, 2, "m1");
			expect(o.reopened.slice().sort(), "reopened: both, each once").toEqual(["k1", "m1"]);
			expect(o.cold.slice().sort(), "after a cold start: both, each once").toEqual(["k1", "m1"]);
			expect(Object.keys(b.owners), "one id after the reopen joined them").toEqual(["a1.board"]);
			expect(b.trash, "the other id's file went to the ink trash once its strokes were written").toEqual(["b1.board"]);
			expect(b.notices, "a notice showed").toEqual([]);
		});
	}

	it("the board's own file gains a stroke on the other device: it shows after the check, and nothing is written, at the check or at the leave", async () => {
		const b = device("b");
		b.owners["x.board"] = P;
		b.disk.set("x.board", text(boardPage("x.board", P, ["s0"])));
		expect(ids(await b.store.open(P))).toEqual(["s0"]);
		b.disk.set("x.board", text(boardPage("x.board", P, ["s0", "k1"])));
		const theirs = b.disk.get("x.board");
		expect(await b.check(), "the check after the file changed").toBe(true);
		expect(ids(b.store.strokes(P)), "the open board").toEqual(["s0", "k1"]);
		await b.store.flush(P);
		b.land();
		expect(b.writes, "a board that only took ink in wrote").toEqual([]);
		expect(b.disk.get("x.board"), "the other device's bytes").toBe(theirs);
		expect(await b.check(), "a second check with no change").toBe(false);
	});

	it("the board's own file changes while this copy holds a stroke the file lacks: both show, and the write that follows holds both", async () => {
		const b = device("b");
		b.owners["x.board"] = P;
		b.disk.set("x.board", text(boardPage("x.board", P, ["s0"])));
		expect(ids(await b.store.open(P))).toEqual(["s0"]);
		b.store.commit(P, [...b.store.strokes(P), stroke("m1", 40)]);
		b.land();
		b.disk.set("x.board", text(boardPage("x.board", P, ["s0", "k1"])));
		b.writes.length = 0;
		expect(await b.check()).toBe(true);
		expect(sorted(b.store.strokes(P)), "the open board").toEqual(["k1", "m1", "s0"]);
		expect(b.writes, "the write that puts this copy's stroke back in the file").toEqual(["x.board"]);
		b.land();
		expect(b.onDisk("x.board").slice().sort(), "the file").toEqual(["k1", "m1", "s0"]);
		expect(await b.check(), "the write read as an arrival").toBe(false);
	});

	it("a line the other device erased leaves the open board, and this copy's next write does not bring it back", async () => {
		const a = device("a");
		const b = device("b");
		a.owners["x.board"] = P;
		a.disk.set("x.board", text(boardPage("x.board", P, ["s0", "s1"])));
		sync(a, b, "x.board");
		expect(ids(await a.store.open(P))).toEqual(["s0", "s1"]);
		expect(ids(await b.store.open(P))).toEqual(["s0", "s1"]);
		a.store.commit(P, a.store.strokes(P).filter((s) => s.id !== "s0"), ["s0"]);
		a.land();
		sync(a, b, "x.board");
		expect(await b.check()).toBe(true);
		expect(ids(b.store.strokes(P)), "the open board after the erase arrived").toEqual(["s1"]);
		b.store.commit(P, [...b.store.strokes(P), stroke("m1", 40)]);
		b.land();
		expect(b.onDisk("x.board"), "this copy's write").toEqual(["s1", "m1"]);
		sync(b, a, "x.board");
		expect(await a.check()).toBe(true);
		expect(ids(a.store.strokes(P)), "the first device after this copy's write arrived").toEqual(["s1", "m1"]);
	});

	it("two devices with one board open: each stroke reaches the other, and once both hold the same ink neither writes again, however often the files go back and forth", async () => {
		const a = device("a");
		const b = device("b");
		a.owners["x.board"] = P;
		a.disk.set("x.board", text(boardPage("x.board", P, ["s0"])));
		sync(a, b, "x.board");
		await a.store.open(P);
		await b.store.open(P);
		a.store.commit(P, [...a.store.strokes(P), stroke("k1", 20)]);
		b.store.commit(P, [...b.store.strokes(P), stroke("m1", 40)]);
		a.land();
		b.land();
		const theirs = a.disk.get("x.board")!;
		a.disk.set("x.board", b.disk.get("x.board")!);
		b.disk.set("x.board", theirs);
		for (let round = 0; round < 3; round++) {
			await a.check();
			await b.check();
			a.land();
			b.land();
			const aText = a.disk.get("x.board")!;
			a.disk.set("x.board", b.disk.get("x.board")!);
			b.disk.set("x.board", aText);
		}
		expect(sorted(a.store.strokes(P)), "the first device").toEqual(["k1", "m1", "s0"]);
		expect(sorted(b.store.strokes(P)), "the second device").toEqual(["k1", "m1", "s0"]);
		a.writes.length = 0;
		b.writes.length = 0;
		for (let round = 0; round < 6; round++) {
			await a.check();
			await b.check();
			a.land();
			b.land();
			const aText = a.disk.get("x.board")!;
			a.disk.set("x.board", b.disk.get("x.board")!);
			b.disk.set("x.board", aText);
		}
		expect([a.writes, b.writes], "the devices kept writing the file to each other").toEqual([[], []]);
		expect(a.onDisk("x.board").slice().sort(), "the first device's file").toEqual(["k1", "m1", "s0"]);
		expect(b.onDisk("x.board").slice().sort(), "the second device's file").toEqual(["k1", "m1", "s0"]);
	});

	it("a board a pen was on a moment ago is left for a later check: nothing is read while it is written on, and the check after the pen has been up takes the file in", async () => {
		const b = device("b");
		b.owners["x.board"] = P;
		b.disk.set("x.board", text(boardPage("x.board", P, ["s0"])));
		expect(ids(await b.store.open(P))).toEqual(["s0"]);
		b.disk.set("x.board", text(boardPage("x.board", P, ["s0", "k1"])));
		b.store.began(P);
		b.loads.length = 0;
		expect(await b.checkAtOnce(true), "a check took a file in under the pen").toBe(false);
		expect(b.loads, "a file was read under the pen").toEqual([]);
		expect(ids(b.store.strokes(P)), "the copy under the pen").toEqual(["s0"]);
		expect(await b.check(), "the check two seconds after the pen went down").toBe(true);
		expect(ids(b.store.strokes(P))).toEqual(["s0", "k1"]);
	});

	it("while this copy's own write of the id waits, the id's file is not read: the waiting write goes first", async () => {
		const b = device("b");
		b.owners["x.board"] = P;
		b.disk.set("x.board", text(boardPage("x.board", P, ["s0"])));
		expect(ids(await b.store.open(P))).toEqual(["s0"]);
		b.store.commit(P, [...b.store.strokes(P), stroke("m1", 40)]);
		b.disk.set("x.board", text(boardPage("x.board", P, ["s0", "k1"])));
		b.loads.length = 0;
		expect(await b.check(), "a check under a waiting write took the file in").toBe(false);
		expect(b.loads, "the file was read under a waiting write").toEqual([]);
		expect(ids(b.store.strokes(P)), "the copy").toEqual(["s0", "m1"]);
	});

	it("a stroke committed while the changed file is being read: the write that follows holds the stroke and the file's ink", async () => {
		const b = device("b");
		b.owners["x.board"] = P;
		b.disk.set("x.board", text(boardPage("x.board", P, ["s0"])));
		expect(ids(await b.store.open(P))).toEqual(["s0"]);
		b.disk.set("x.board", text(boardPage("x.board", P, ["s0", "k1"])));
		let release!: () => void;
		b.hold.read = new Promise<void>((res) => (release = res));
		const checking = b.check();
		await ticks();
		expect(b.loads.at(-1), "premise: the read of the changed file is out").toBe("x.board");
		b.store.commit(P, [...b.store.strokes(P), stroke("m1", 40)]);
		expect(ids(b.waiting().get("x.board")!.strokes), "premise: the stroke's write was made from the copy before the read").toEqual(["s0", "m1"]);
		b.hold.read = null;
		release();
		expect(await checking).toBe(true);
		expect(sorted(b.store.strokes(P)), "the open board").toEqual(["k1", "m1", "s0"]);
		expect(sorted(b.waiting().get("x.board")!.strokes), "the write now waiting").toEqual(["k1", "m1", "s0"]);
		b.land();
		expect(b.onDisk("x.board").slice().sort(), "the file").toEqual(["k1", "m1", "s0"]);
	});

	it("a leave's write that goes out while the changed file is being read is followed by a write that holds the file's ink", async () => {
		const b = device("b");
		b.owners["x.board"] = P;
		b.disk.set("x.board", text(boardPage("x.board", P, ["s0"])));
		expect(ids(await b.store.open(P))).toEqual(["s0"]);
		b.store.commit(P, [...b.store.strokes(P), stroke("m1", 40)]);
		b.land();
		b.disk.set("x.board", text({ ...boardPage("x.board", P, []), strokes: [stroke("s0"), stroke("m1", 40), stroke("k1")] }));
		let release!: () => void;
		b.hold.read = new Promise<void>((res) => (release = res));
		const checking = b.check();
		await ticks();
		expect(b.loads.at(-1), "premise: the read of the changed file is out").toBe("x.board");
		b.hold.read = null;
		const leaving = b.store.flush(P);
		release();
		await leaving;
		await checking;
		b.land();
		expect(sorted(b.store.strokes(P)), "the open board").toEqual(["k1", "m1", "s0"]);
		expect(b.onDisk("x.board").slice().sort(), "the file once every write landed").toEqual(["k1", "m1", "s0"]);
	});

	it("a card tie in another id's file rides on the open board and is not written under this copy's id", async () => {
		const b = device("b");
		expect(await b.store.open(P)).toEqual([]);
		b.store.commit(P, [stroke("m1", 40)]);
		b.land();
		const tie = cardAttachmentData({ v: 2, id: "att-12345678", strokeIds: ["k1"], target: { kind: "card", card: "card-1" }, ref: { x: 5, y: 9 } });
		b.owners["a1.board"] = P;
		b.disk.set("a1.board", text({ ...boardPage("a1.board", P, ["k1"]), attachments: [tie] }));
		expect(await b.check()).toBe(true);
		expect(b.store.cardGroups(P).map((g) => [g.id, g.strokeIds]), "the tie on the open board").toEqual([["att-12345678", ["k1"]]]);
		b.store.commit(P, [...b.store.strokes(P), stroke("m2", 60)]);
		b.land();
		expect(parsePage(b.disk.get("b1.board")!, "b1.board").data.attachments ?? [], "this copy's file carries the other file's tie").toEqual([]);
		expect(b.writes.includes("a1.board"), "the other id was written").toBe(false);
		const o = await afterReopen(b, 1, "m2");
		expect(o.reopened.slice().sort()).toEqual(["k1", "m1", "m2"]);
		expect(b.notices, "the reopen locked the board").toEqual([]);
	});

	it("a card's place both devices hold: the file's place stands on the open board, and nothing is written", async () => {
		const a = device("a");
		const b = device("b");
		const tie = cardAttachmentData({ v: 2, id: "att-12345678", strokeIds: ["s0"], target: { kind: "card", card: "card-1" }, ref: { x: 5, y: 9 } });
		a.owners["x.board"] = P;
		a.disk.set("x.board", text({ ...boardPage("x.board", P, ["s0"]), attachments: [tie] }));
		sync(a, b, "x.board");
		await a.store.open(P);
		await b.store.open(P);
		a.store.showAt(P, "att-12345678", 30, 12);
		await a.store.flush(P);
		sync(a, b, "x.board");
		b.writes.length = 0;
		expect(await b.check()).toBe(true);
		expect(b.store.cardGroups(P).map((g) => g.shown), "the place on the second device").toEqual([{ dx: 30, dy: 12 }]);
		expect(b.writes, "the second device wrote the place back").toEqual([]);
		expect(await b.check(), "a second check").toBe(false);
	});

	it("a file a sync tool is still writing is left where it is, and taken in once it reads whole", async () => {
		const b = device("b");
		b.owners["x.board"] = P;
		b.disk.set("x.board", text(boardPage("x.board", P, ["s0"])));
		expect(ids(await b.store.open(P))).toEqual(["s0"]);
		const whole = text(boardPage("x.board", P, ["s0", "k1"]));
		b.disk.set("x.board", whole.slice(0, Math.floor(whole.length / 2)));
		b.loads.length = 0;
		expect(await b.check(), "half a file was taken in").toBe(false);
		expect(await b.check(), "half a file was taken in at the second check").toBe(false);
		expect(b.loads, "half a file was read as the board's").toEqual([]);
		expect(b.store.locked(P), "the board locked on half a file").toBe(false);
		expect(ids(b.store.strokes(P)), "the copy").toEqual(["s0"]);
		b.disk.set("x.board", whole);
		expect(await b.check(), "the whole file").toBe(true);
		expect(ids(b.store.strokes(P))).toEqual(["s0", "k1"]);
	});

	it("a newer build's file at the board's own id is left where it is: the board is not locked, and it is not read as this session's", async () => {
		const b = device("b");
		b.owners["x.board"] = P;
		b.disk.set("x.board", text(boardPage("x.board", P, ["s0"])));
		expect(ids(await b.store.open(P))).toEqual(["s0"]);
		const newer = JSON.stringify({ ...(JSON.parse(text(boardPage("x.board", P, ["s0", "k1"]))) as Record<string, unknown>), schemaVersion: 99 });
		expect(parsePage(newer, "x.board").futureVersion, "premise: the file reads as a newer build's").toBe(99);
		b.disk.set("x.board", newer);
		b.loads.length = 0;
		expect(await b.check()).toBe(false);
		expect(b.loads, "the newer file was read as the board's").toEqual([]);
		expect(b.store.locked(P), "the board locked").toBe(false);
		expect(b.notices).toEqual([]);
		expect(b.disk.get("x.board"), "the newer file's bytes").toBe(newer);
	});

	it("the board's own file turns out a newer build's at the read itself: the copy locks as an open of that file does, the notice shows once, and the strokes drawn on it are kept under a new id", async () => {
		const b = device("b");
		b.owners["x.board"] = P;
		b.disk.set("x.board", text(boardPage("x.board", P, ["s0"])));
		expect(ids(await b.store.open(P))).toEqual(["s0"]);
		b.store.commit(P, [...b.store.strokes(P), stroke("m1", 40)]);
		b.land();
		const locked: string[] = [];
		b.store.onLocked((path) => locked.push(path));
		b.disk.set("x.board", text(boardPage("x.board", P, ["s0", "k1"])));
		b.answers.set("x.board", { data: boardPage("x.board", P, ["s0", "k1"]), futureVersion: 99 });
		b.writes.length = 0;
		await b.check();
		expect(b.store.locked(P), "the copy is not locked").toBe(true);
		expect(b.notices, "the lock notice, once").toEqual([LOCK_NOTICE]);
		expect(locked, "the panes were told").toEqual([P]);
		expect(b.writes, "the newer build's file was written, or the stroke drawn here was not kept").toEqual(["b1.board"]);
		b.land();
		expect(b.onDisk("b1.board"), "the file under the new id").toEqual(["m1"]);
		expect(b.owners, "the owners").toEqual({ "x.board": P, "b1.board": P });
	});

	it("a board that opened locked, and a board opened while the settings are unread, are left as they are", async () => {
		const b = device("b");
		b.owners["x.board"] = P;
		b.disk.set("x.board", text(boardPage("x.board", P, ["s0"])));
		b.answers.set("x.board", { data: emptyPage("x.board"), damaged: true });
		expect(await b.store.open(P)).toEqual([]);
		expect(b.store.locked(P)).toBe(true);
		b.answers.delete("x.board");
		b.disk.set("x.board", text(boardPage("x.board", P, ["s0", "k1"])));
		expect(await b.check(true), "a locked board took a file in").toBe(false);
		expect(b.store.strokes(P), "the locked copy").toEqual([]);
		expect(b.store.locked(P), "the lock lifted without a reopen").toBe(true);

		const c = device("c");
		c.flags.readFailed = true;
		expect(await c.store.open(P)).toEqual([]);
		c.disk.set("a1.board", text(boardPage("a1.board", P, ["k1"])));
		expect(await c.check(true), "a board took a file in while the settings are unread").toBe(false);
		expect(c.owners, "a file was claimed while the settings are unread").toEqual({});
	});
});

describe("an owner the path gains by sync before the stroke no longer locks the board", () => {
	it("owner gained then a stroke: the stroke is saved under the board's own id, the gained id's file is read at once, and after a cold read both show, each once", async () => {
		const b = device("b");
		expect(await b.store.open(P)).toEqual([]);
		b.owners["a1.board"] = P;
		b.disk.set("a1.board", text(boardPage("a1.board", P, ["k1"])));
		b.store.began(P);
		b.store.commit(P, [stroke("m1", 40)]);
		expect(b.store.locked(P), "the board locked under the stroke").toBe(false);
		expect(b.notices, "a notice showed").toEqual([]);
		expect(b.owners, "the stroke's own id beside the gained one").toEqual({ "a1.board": P, "b1.board": P });
		expect(b.writes, "the stroke's write").toEqual(["b1.board"]);
		expect(ids(b.store.strokes(P)).includes("m1"), "the stroke is on the board").toBe(true);
		await ticks();
		expect(sorted(b.store.strokes(P)), "the gained id's file was read at once").toEqual(["k1", "m1"]);
		b.store.commit(P, [...b.store.strokes(P), stroke("m2", 60)]);
		b.land();
		expect(b.onDisk("b1.board").slice().sort(), "the board's own file: the strokes drawn here, and not k1, which stays in the gained id's file").toEqual(["m1", "m2"]);
		expect(b.onDisk("a1.board"), "the gained id's file was written from this copy").toEqual(["k1"]);
		const o = await afterReopen(b, 1, "m1");
		expect(o.inFiles, "the stroke is in no ink file").not.toEqual([]);
		expect(o.reopened.slice().sort(), "reopened: each stroke once").toEqual(["k1", "m1", "m2"]);
		expect(o.cold.slice().sort(), "after a cold read: each stroke once").toEqual(["k1", "m1", "m2"]);
		expect(Object.keys(b.owners), "one id after the reopen joined them").toEqual(["a1.board"]);
	});

	it("the owners row arrives and its file not yet: the stroke is saved under the board's own id, and the file shows on the open board once it arrives", async () => {
		const b = device("b");
		expect(await b.store.open(P)).toEqual([]);
		b.owners["a1.board"] = P;
		b.store.commit(P, [stroke("m1", 40)]);
		await ticks();
		expect(b.store.locked(P)).toBe(false);
		expect(b.notices).toEqual([]);
		expect(b.writes, "the stroke's write").toEqual(["b1.board"]);
		expect(b.disk.has("a1.board"), "a file was made for the id whose file has not arrived").toBe(false);
		b.land();
		b.disk.set("a1.board", text(boardPage("a1.board", P, ["k1"])));
		expect(await b.check()).toBe(true);
		expect(sorted(b.store.strokes(P)), "the open board once the file arrived").toEqual(["k1", "m1"]);
		const o = await afterReopen(b, 1, "m1");
		expect(o.cold.slice().sort()).toEqual(["k1", "m1"]);
	});

	for (const where of ["still in the ink folder", "no longer in the ink folder"] as const) {
		it(`a blank replacement board is open when a stale owners row for its path syncs in, the old file ${where}: the next stroke is saved under the board's own id, with no lock and no notice`, async () => {
			const b = device("b");
			b.released["old.board"] = true;
			if (where === "still in the ink folder") b.disk.set("old.board", text(boardPage("old.board", P, ["o1"])));
			expect(await b.store.open(P), "the replacement board opened").toEqual([]);
			b.owners["old.board"] = P;
			b.store.began(P);
			b.store.commit(P, [stroke("n1", 40)]);
			await ticks();
			expect(b.store.locked(P), "the board locked under the stroke").toBe(false);
			expect(b.notices, "a notice showed").toEqual([]);
			expect(b.owners["b1.board"], "the stroke's own id is claimed at the path").toBe(P);
			expect(b.writes.includes("old.board"), "the old board's file was written").toBe(false);
			b.land();
			expect(b.onDisk("b1.board").includes("n1"), "the stroke is in the board's own file").toBe(true);
			const o = await afterReopen(b, 1, "n1");
			expect(o.inFiles, "the stroke is in no ink file").not.toEqual([]);
			expect(o.reopened.includes("n1"), "the reopened board lacks the stroke").toBe(true);
			expect(o.cold.includes("n1"), "after a cold read the board lacks the stroke").toBe(true);
		});
	}
});

async function onSecondId(b: Device): Promise<void> {
	b.owners["kept.board"] = P;
	b.owners["mine.board"] = P;
	b.disk.set("mine.board", text(boardPage("mine.board", P, ["s0"])));
	expect(ids(await b.store.open(P)), "the copy before the sync").toEqual(["s0"]);
}

function mergeArrives(b: Device, kept: string): void {
	b.disk.set("kept.board", kept);
	delete b.owners["mine.board"];
	b.released["mine.board"] = true;
	b.disk.delete("mine.board");
}

describe("a board whose id's claim went by sync keeps the strokes drawn on it", () => {
	it("claim gone under the pen: the board locks with its notice, and the stroke is in a file and on the board after a reopen and after a cold start", async () => {
		const b = device("b");
		await onSecondId(b);
		mergeArrives(b, text(boardPage("kept.board", P, ["s0", "k1"])));
		b.store.began(P);
		b.store.commit(P, [...b.store.strokes(P), stroke("m1", 40)]);
		expect(b.store.locked(P), "the copy did not lock").toBe(true);
		expect(b.notices, "the lock notice, once").toEqual([LOCK_NOTICE]);
		expect(ids(b.store.strokes(P)), "the stroke that met the lock is on the locked board").toEqual(["s0", "m1"]);
		expect(b.writes.includes("mine.board"), "the retired id's file was written again").toBe(false);
		b.land();
		expect(b.disk.has("mine.board"), "the retired id's file is back").toBe(false);
		expect(b.filesWith("m1"), "the stroke is in no ink file").toEqual(["b1.board"]);
		const o = await afterReopen(b, 1, "m1");
		expect(o.inFiles, "the stroke is in no ink file after the reopen").not.toEqual([]);
		expect(o.reopened.slice().sort(), "the reopened board").toEqual(["k1", "m1", "s0"]);
		expect(o.cold.slice().sort(), "the board after a cold start").toEqual(["k1", "m1", "s0"]);
		expect(b.store.locked(P), "the cold board is locked").toBe(false);
	});

	it("only the strokes drawn on the copy go under the new id: none the copy read from a file, and one drawn earlier that the merge did not see goes with the stroke that met the lock", async () => {
		const b = device("b");
		await onSecondId(b);
		b.store.commit(P, [...b.store.strokes(P), stroke("m0", 30)]);
		b.land();
		mergeArrives(b, text(boardPage("kept.board", P, ["s0", "k1"])));
		b.writes.length = 0;
		b.store.commit(P, [...b.store.strokes(P), stroke("m1", 40)]);
		b.land();
		expect(b.writes, "the writes at the lock").toEqual(["b1.board"]);
		expect(b.owners, "the new id is claimed at the path").toEqual({ "kept.board": P, "b1.board": P });
		expect(b.onDisk("b1.board"), "the file under the new id").toEqual(["m0", "m1"]);
		const page = parsePage(b.disk.get("b1.board")!, "b1.board").data;
		expect([page.surface, page.boardPaths], "the file under the new id names the board").toEqual(["canvas-board", [P]]);
		const o = await afterReopen(b, 1, "m1");
		expect(o.cold.slice().sort()).toEqual(["k1", "m0", "m1", "s0"]);
	});

	for (const order of ["the stroke before any check", "a check takes the merged file in first"] as const) {
		it(`a line erased on the other device after its merge stays erased (${order}): it is not written under the new id, and the reopened board does not show it`, async () => {
			const a = device("a");
			const b = device("b");
			await onSecondId(b);
			a.owners["kept.board"] = P;
			a.disk.set("kept.board", text(boardPage("kept.board", P, ["s0", "k1"])));
			await a.store.open(P);
			a.store.commit(P, a.store.strokes(P).filter((s) => s.id !== "s0"), ["s0"]);
			a.land();
			expect(a.onDisk("kept.board"), "premise: the other device's file after its erase").toEqual(["k1"]);
			mergeArrives(b, a.disk.get("kept.board")!);
			if (order === "a check takes the merged file in first") {
				await b.check();
				expect(ids(b.store.strokes(P)), "the open board after the merged file arrived").toEqual(["k1"]);
			}
			b.store.commit(P, [...b.store.strokes(P), stroke("m1", 40)]);
			expect(b.store.locked(P)).toBe(true);
			b.land();
			expect(b.onDisk("b1.board"), "the file under the new id").toEqual(["m1"]);
			expect(b.filesWith("s0"), "the erased line is in a file again").toEqual([]);
			const o = await afterReopen(b, 1, "m1");
			expect(o.reopened.slice().sort(), "the reopened board").toEqual(["k1", "m1"]);
			expect(o.cold.slice().sort(), "the board after a cold start").toEqual(["k1", "m1"]);
		});
	}

	it("ink a board renamed outside Obsidian brought onto the open copy is a file's: when the copy's claim goes, it is not written under the new id", async () => {
		const b = device("b");
		const OLD = "Old.canvas";
		const stat = { mtime: 5, size: 9 };
		b.vault.delete(P);
		b.vault.add(OLD);
		b.owners["x.board"] = OLD;
		b.disk.set("x.board", text(boardPage("x.board", OLD, ["s0"])));
		b.vault.delete(OLD);
		b.store.deleted(OLD, stat);
		b.vault.add(P);
		b.store.created(P, stat);
		expect(await b.store.open(P), "the renamed board opened inside the grace").toEqual([]);
		b.store.commit(P, [stroke("m0", 30)]);
		b.land();
		expect(b.owners, "premise: the stroke's own id, the old ink still at the old name").toEqual({ "x.board": OLD, "b1.board": P });
		b.graceEnds();
		await ticks();
		expect(b.owners, "premise: the old ink followed the board").toEqual({ "x.board": P, "b1.board": P });
		expect(sorted(b.store.strokes(P)), "premise: the open board shows the old ink beside its own").toEqual(["m0", "s0"]);
		b.disk.set("x.board", text({ ...boardPage("x.board", P, []), strokes: [stroke("s0"), stroke("m0", 30), stroke("k1", 60)] }));
		delete b.owners["b1.board"];
		b.released["b1.board"] = true;
		b.disk.delete("b1.board");
		b.writes.length = 0;
		b.store.commit(P, [...b.store.strokes(P), stroke("m1", 40)]);
		expect(b.store.locked(P), "the copy did not lock").toBe(true);
		b.land();
		expect(b.writes, "the writes at the lock").toEqual(["b2.board"]);
		expect(b.onDisk("b2.board"), "the file under the new id: the strokes drawn here, and none a file brought").toEqual(["m0", "m1"]);
		expect(b.filesWith("s0"), "the old ink was written to a second file").toEqual(["x.board"]);
		const o = await afterReopen(b, 1, "m1");
		expect(o.cold.slice().sort(), "the board after a cold start").toEqual(["k1", "m0", "m1", "s0"]);
	});

	it("control: a retired id still locks: the notice shows once, the panes are told once, and after the lock a further stroke makes no ink and writes nothing, nor does a leave or a check", async () => {
		const b = device("b");
		await onSecondId(b);
		mergeArrives(b, text(boardPage("kept.board", P, ["s0", "k1"])));
		const locked: string[] = [];
		b.store.onLocked((path) => locked.push(path));
		b.store.commit(P, [...b.store.strokes(P), stroke("m1", 40)]);
		expect(b.store.locked(P), "the copy did not lock").toBe(true);
		expect(locked, "the panes were told of the lock once").toEqual([P]);
		expect(b.notices, "the lock notice, once").toEqual([LOCK_NOTICE]);
		b.land();
		const atLock = ids(b.store.strokes(P));
		b.writes.length = 0;
		b.store.commit(P, [...b.store.strokes(P), stroke("m2", 60)]);
		await b.store.flush(P);
		expect(await b.checkIfAny(true), "a locked board took a file in").toBe(false);
		expect(ids(b.store.strokes(P)), "a stroke after the lock made ink").toEqual(atLock);
		expect(b.writes, "a stroke, a leave or a check after the lock wrote").toEqual([]);
		expect(b.notices, "a second notice showed").toEqual([LOCK_NOTICE]);
		expect(b.writes.includes("mine.board") || b.disk.has("mine.board"), "the retired id's file was written again").toBe(false);
	});

	it("control: an erase that meets the lock changes nothing: the board locks, the line stays, and nothing is written", async () => {
		const b = device("b");
		await onSecondId(b);
		mergeArrives(b, text(boardPage("kept.board", P, ["s0", "k1"])));
		b.store.commit(P, [], ["s0"]);
		expect(b.store.locked(P)).toBe(true);
		expect(ids(b.store.strokes(P)), "the locked copy").toEqual(["s0"]);
		expect(b.writes, "an erase at the lock wrote").toEqual([]);
		expect(Object.keys(b.owners), "an id was made for an erase").toEqual(["kept.board"]);
	});

	it("claim gone and the pane leaves with no further stroke: a stroke drawn earlier that no file read here holds is kept under a new id, with no lock and no notice; with nothing drawn, nothing is written", async () => {
		const b = device("b");
		await onSecondId(b);
		b.store.commit(P, [...b.store.strokes(P), stroke("m0", 30)]);
		b.land();
		mergeArrives(b, text(boardPage("kept.board", P, ["s0", "k1"])));
		b.writes.length = 0;
		await b.store.flush(P);
		expect(b.store.locked(P), "the leave locked the board").toBe(false);
		expect(b.notices, "a notice showed on the leave").toEqual([]);
		expect(b.writes, "the leave's write").toEqual(["b1.board"]);
		await b.store.flush(P);
		expect(b.writes, "a second leave wrote the same strokes again").toEqual(["b1.board"]);
		const o = await afterReopen(b, 1, "m0");
		expect(o.cold.slice().sort(), "the board after a cold start").toEqual(["k1", "m0", "s0"]);

		const c = device("c");
		await onSecondId(c);
		mergeArrives(c, text(boardPage("kept.board", P, ["s0", "k1"])));
		await c.store.flush(P);
		expect(c.writes, "a leave with nothing drawn wrote").toEqual([]);
		expect(Object.keys(c.owners), "a leave with nothing drawn made an id").toEqual(["kept.board"]);
	});

	it("claim gone and the merged file already taken in by a check: a stroke the merge holds is not written again at the leave", async () => {
		const b = device("b");
		await onSecondId(b);
		b.store.commit(P, [...b.store.strokes(P), stroke("m0", 30)]);
		b.land();
		mergeArrives(b, text({ ...boardPage("kept.board", P, []), strokes: [stroke("s0"), stroke("m0", 30), stroke("k1")] }));
		expect(await b.check()).toBe(true);
		expect(sorted(b.store.strokes(P)), "the open board after the merged file arrived").toEqual(["k1", "m0", "s0"]);
		b.writes.length = 0;
		await b.store.flush(P);
		expect(b.writes, "the leave wrote a stroke the merged file holds").toEqual([]);
		expect(Object.keys(b.owners), "an id was made for it").toEqual(["kept.board"]);
	});
});

describe("control: a board no sync touches reads and writes as before", () => {
	async function session(checks: boolean): Promise<string> {
		const d = device("d");
		d.owners["x.board"] = P;
		d.disk.set("x.board", text(boardPage("x.board", P, ["s0", "s1"])));
		const look = async (): Promise<void> => {
			if (checks) expect(await d.checkIfAny(true), "a check on a board no sync touched took something in").toBe(false);
		};
		const store = d.store;
		const opened = ids(await store.open(P));
		await look();
		store.commit(P, [...store.strokes(P), stroke("m1", 40)]);
		await look();
		d.land();
		await look();
		store.commit(P, store.strokes(P).filter((s) => s.id !== "s0"), ["s0"]);
		await look();
		await store.flush(P);
		await look();
		store.close(P);
		const reopened = ids(await store.open(P));
		await look();
		await store.flush(P);
		store.close(P);
		const blank = ids(await store.open("New.canvas"));
		await look();
		store.commit("New.canvas", [stroke("n1")]);
		await look();
		d.land();
		return JSON.stringify({ opened, reopened, blank, writes: d.writes, owners: d.owners, notices: d.notices, trash: d.trash, ownerSaves: d.ownerSaves(), disk: [...d.disk].sort() });
	}

	it("the same session with and without the live reload check between its steps leaves the same files, owners and writes", async () => {
		const plain = await session(false);
		expect(await session(true), "the checks changed what the session wrote").toBe(plain);
		expect(contentStamp(plain), plain).toBe(PLAIN_SESSION);
	});
});

const PLAIN_SESSION = "971:804638689:1575745208";

const E = "Else.canvas";

function gate() {
	let open!: () => void;
	const p = new Promise<void>((r) => (open = r));
	return { p, open };
}

describe("ink is drawn on a board only if it owns the id once the last read is back", () => {
	it("the row moves to another board while the open, its file read, waits on the ink folder listing: the open draws none of it", async () => {
		const d = device("d");
		d.vault.add(E);
		d.owners["kept.board"] = P;
		d.disk.set("kept.board", text(boardPage("kept.board", P, ["k1"])));
		const g = gate();
		let listing = false;
		const realList = d.host.listIds!;
		d.host.listIds = async (cut) => {
			listing = true;
			await g.p;
			return realList(cut);
		};
		const opening = d.store.open(P);
		await ticks();
		expect(d.loads, "premise: the open read the file").toEqual(["kept.board"]);
		expect(listing, "premise: the open waits on the listing").toBe(true);
		d.owners["kept.board"] = E;
		g.open();
		const shown = sorted(await opening);
		expect.soft(shown, "the board whose row moved away").toEqual([]);
		expect.soft(sorted(await d.store.open(E)), "the board that owns the id now").toEqual(["k1"]);
		d.store.began(P);
		d.store.commit(P, [...d.store.strokes(P), stroke("m1", 40)]);
		await ticks();
		d.land();
		expect.soft(d.store.locked(P), "locked under its first stroke").toBe(false);
		expect.soft(d.notices, "notices").toEqual([]);
		expect.soft(d.filesWith("m1").length, "files holding the stroke").toBe(1);
		expect.soft(d.onDisk("kept.board"), "the other board's file").toEqual(["k1"]);
	});

	it("a board claims two ids and the first one's row moves away while the open reads the second: it draws the second only, and the first file is not written", async () => {
		const d = device("d");
		d.vault.add(E);
		d.owners["a.board"] = P;
		d.owners["b.board"] = P;
		d.disk.set("a.board", text(boardPage("a.board", P, ["a1"])));
		d.disk.set("b.board", text(boardPage("b.board", P, ["b1"])));
		const aBytes = d.disk.get("a.board");
		const g = gate();
		let held = false;
		let released = false;
		const realLoad = d.host.load;
		d.host.load = async (id) => {
			if (id === "b.board" && !released) {
				held = true;
				await g.p;
			}
			return realLoad(id);
		};
		const opening = d.store.open(P);
		await ticks();
		expect(held, "premise: the read of b.board is out").toBe(true);
		d.owners["a.board"] = E;
		released = true;
		g.open();
		const shown = sorted(await opening);
		await ticks();
		expect.soft(shown, "the open").toEqual(["b1"]);
		expect.soft(d.onDisk("a.board"), "a.board, the other board's file now").toEqual(["a1"]);
		expect.soft(d.disk.get("a.board") === aBytes, "a.board bytes as they were").toBe(true);
		expect.soft(d.writes, "writes during the open").toEqual([]);
		d.store.close(P);
		const c = d.cold();
		expect.soft(sorted(await c.open(E)), "the other board after a cold start").toEqual(["a1"]);
		expect.soft(sorted(await c.open(P)), "this board after a cold start").toEqual(["b1"]);
	});

	it("a board joins two ids at its open and the first one's row moves away while the second file is read again: nothing more is written into the first file", async () => {
		const d = device("d");
		d.vault.add(E);
		d.owners["a.board"] = P;
		d.owners["b.board"] = P;
		d.disk.set("a.board", text(boardPage("a.board", P, ["a1"])));
		d.disk.set("b.board", text(boardPage("b.board", P, ["b1"])));
		let reads = 0;
		let between: string[] | null = null;
		const realLoad = d.host.load;
		d.host.load = async (id) => {
			if (id === "b.board" && ++reads === 2) {
				between = d.onDisk("a.board").slice().sort();
				d.owners["a.board"] = E;
				d.disk.set("b.board", text(boardPage("b.board", P, ["b1", "b2"])));
			}
			return realLoad(id);
		};
		await d.store.open(P);
		await ticks();
		expect(between, "premise: the join wrote a.board once while the board owned it").toEqual(["a1", "b1"]);
		expect.soft(d.onDisk("a.board").slice().sort(), "a.board, the other board's file now").toEqual(["a1", "b1"]);
		expect.soft(d.writes.filter((id) => id === "a.board").length, "writes of a.board").toBe(1);
		expect.soft(d.onDisk("b.board").slice().sort(), "b.board, still this board's").toEqual(["b1", "b2"]);
		expect.soft(d.trash, "files sent to the ink trash").toEqual([]);
	});

	it("a board joins two ids at its open and the second one's row moves away while the ink trash is listed for it: its file and its claim stay", async () => {
		const d = device("d");
		d.vault.add(E);
		d.owners["a.board"] = P;
		d.owners["b.board"] = P;
		d.disk.set("a.board", text(boardPage("a.board", P, ["a1"])));
		d.disk.set("b.board", text(boardPage("b.board", P, ["b1"])));
		const g = gate();
		let listing = false;
		d.host.inTrash = {
			paths: async (id) => {
				if (id === "b.board") {
					listing = true;
					await g.p;
				}
				return [];
			},
			read: async () => "",
		};
		const opening = d.store.open(P);
		await ticks();
		expect(listing, "premise: the join is about to send b.board to the ink trash").toBe(true);
		d.owners["b.board"] = E;
		g.open();
		await opening;
		await ticks();
		expect.soft(d.trash, "files sent to the ink trash").toEqual([]);
		expect.soft(d.owners["b.board"], "b.board's row").toBe(E);
		expect.soft(d.released["b.board"], "b.board marked as let go").toBeUndefined();
		expect.soft(d.onDisk("b.board"), "b.board, the other board's file now").toEqual(["b1"]);
	});

	it("two ids reach a board open with no ink and the first one's row moves away while the check reads the second: the board takes the second only", async () => {
		const d = device("d");
		d.vault.add(E);
		expect(await d.store.open(P)).toEqual([]);
		d.owners["x.board"] = P;
		d.owners["y.board"] = P;
		d.disk.set("x.board", text(boardPage("x.board", P, ["x1"])));
		d.disk.set("y.board", text(boardPage("y.board", P, ["y1"])));
		const xBytes = d.disk.get("x.board");
		const g = gate();
		let held = false;
		let released = false;
		const realLoad = d.host.load;
		d.host.load = async (id) => {
			if (id === "y.board" && !released) {
				held = true;
				await g.p;
			}
			return realLoad(id);
		};
		const checking = d.check();
		await ticks();
		expect(held, "premise: the check's read of y.board is out").toBe(true);
		expect(d.loads.includes("x.board"), "premise: x.board was read first").toBe(true);
		d.owners["x.board"] = E;
		released = true;
		g.open();
		await checking;
		expect.soft(sorted(d.store.strokes(P)), "the open board").toEqual(["y1"]);
		d.store.began(P);
		d.store.commit(P, [...d.store.strokes(P), stroke("m1", 40)]);
		await d.store.flush(P);
		d.land();
		expect.soft(d.disk.get("x.board") === xBytes, "x.board, the other board's file now, as it was").toBe(true);
		expect.soft(d.filesWith("m1"), "files holding the stroke drawn after").toEqual(["y.board"]);
		expect.soft(d.notices, "notices").toEqual([]);
		expect.soft(sorted(await d.store.open(E)), "the board that owns x.board now").toEqual(["x1"]);
	});
});

async function shownBeside(withTie = false) {
	const b = device("b");
	expect(await b.store.open(P)).toEqual([]);
	b.store.began(P);
	b.store.commit(P, [stroke("m1", 40)]);
	b.land();
	expect(b.onDisk("b1.board"), "premise: own file").toEqual(["m1"]);
	const tie = cardAttachmentData({ v: 2, id: "att-12345678", strokeIds: ["k1"], target: { kind: "card", card: "card-1" }, ref: { x: 5, y: 9 } });
	b.owners["c1.board"] = P;
	b.disk.set("c1.board", text({ ...boardPage("c1.board", P, ["k1"]), ...(withTie ? { attachments: [tie] } : {}) }));
	expect(await b.check(), "premise: the check took c1 in").toBe(true);
	expect(sorted(b.store.strokes(P)), "premise: k1 shows").toEqual(["k1", "m1"]);
	b.store.commit(P, [...b.store.strokes(P), stroke("m2", 60)]);
	b.land();
	expect(b.onDisk("b1.board").slice().sort(), "premise: k1 stays in c1's file only").toEqual(["m1", "m2"]);
	return b;
}

function claimGoes(b: Device): void {
	delete b.owners["c1.board"];
	b.released["c1.board"] = true;
	b.disk.delete("c1.board");
}

describe("ink shown from another id's file goes into the board's own file once that file's claim goes", () => {
	it("the claim and the file go, then a stroke and a close: the ink is in the board's own file and shows after a cold start", async () => {
		const b = await shownBeside();
		claimGoes(b);
		await b.check();
		expect(sorted(b.store.strokes(P)), "premise: k1 still shows").toEqual(["k1", "m1", "m2"]);
		b.store.commit(P, [...b.store.strokes(P), stroke("m3", 80)]);
		await b.store.flush(P);
		b.store.close(P);
		b.land();
		expect.soft(b.filesWith("k1"), "files holding k1 after the stroke and the close").toEqual(["b1.board"]);
		expect.soft(sorted(await b.cold().open(P)), "after a cold start").toEqual(["k1", "m1", "m2", "m3"]);
	});

	it("the claim and the file go, then a close with no stroke and no check between: the ink is in the board's own file", async () => {
		const b = await shownBeside();
		await b.store.flush(P);
		const before = b.writes.length;
		await b.store.flush(P);
		expect(b.writes.length, "premise: a leave with nothing owed writes nothing").toBe(before);
		claimGoes(b);
		await b.store.flush(P);
		b.store.close(P);
		b.land();
		expect.soft(b.filesWith("k1"), "files holding k1 after the close").toEqual(["b1.board"]);
		expect.soft(sorted(await b.cold().open(P)), "after a cold start").toEqual(["k1", "m1", "m2"]);
	});

	it("the claim and the file go: the next check alone queues the board's own file with the ink", async () => {
		const b = await shownBeside();
		await b.store.flush(P);
		claimGoes(b);
		await b.check();
		expect.soft(sorted(b.waiting().get("b1.board")?.strokes ?? []), "the write waiting for b1").toEqual(["k1", "m1", "m2"]);
		b.land();
		expect.soft(b.filesWith("k1"), "files holding k1").toEqual(["b1.board"]);
	});

	it("the claim and the file go, then the app is hidden or quit: nothing is taken back unlooked, and the part that can wait looks at the board's own file and queues it with the ink", async () => {
		const b = await shownBeside();
		await b.store.flush(P);
		claimGoes(b);
		b.store.keepDrawnOnLeaving();
		expect.soft(b.waiting().size, "writes queued before the board's own file was looked at").toBe(0);
		await b.store.takeBackAtExit();
		expect.soft(sorted(b.waiting().get("b1.board")?.strokes ?? []), "the write waiting for b1 as the app goes").toEqual(["k1", "m1", "m2"]);
		expect.soft(Object.keys(b.owners), "no new id is claimed").toEqual(["b1.board"]);
	});

	it("a card tie shown with that ink goes into the board's own file with it", async () => {
		const b = await shownBeside(true);
		expect(parsePage(b.disk.get("b1.board")!, "b1.board").data.attachments ?? [], "premise: the tie stays in c1's file only").toEqual([]);
		claimGoes(b);
		await b.store.flush(P);
		b.store.close(P);
		b.land();
		const page = parsePage(b.disk.get("b1.board")!, "b1.board").data;
		expect.soft(ids(page.strokes).sort(), "b1's strokes").toEqual(["k1", "m1", "m2"]);
		expect.soft((page.attachments ?? []).map((a) => a.id), "b1's records").toEqual(["att-12345678"]);
		const cold = b.cold();
		expect.soft(sorted(await cold.open(P)), "after a cold start").toEqual(["k1", "m1", "m2"]);
		expect.soft(cold.cardGroups(P).map((g) => [g.id, g.strokeIds]), "the tie after a cold start").toEqual([["att-12345678", ["k1"]]]);
	});

	it("control: while the claim stands, the ink stays in the other file only through a check, a stroke and a close", async () => {
		const b = await shownBeside(true);
		await b.check();
		b.store.keepDrawnOnLeaving();
		b.store.commit(P, [...b.store.strokes(P), stroke("m3", 80)]);
		await b.store.flush(P);
		b.land();
		expect.soft(b.filesWith("k1"), "files holding k1").toEqual(["c1.board"]);
		expect.soft(parsePage(b.disk.get("b1.board")!, "b1.board").data.attachments ?? [], "b1's records").toEqual([]);
		expect.soft(b.writes.includes("c1.board"), "c1 was written").toBe(false);
	});

	it("control: the other file's row is missing for a moment, not let go: the ink stays out of the board's own file", async () => {
		const b = await shownBeside(true);
		await b.store.flush(P);
		delete b.owners["c1.board"];
		await b.check();
		b.store.keepDrawnOnLeaving();
		b.store.commit(P, [...b.store.strokes(P), stroke("m3", 80)]);
		await b.store.flush(P);
		b.land();
		b.owners["c1.board"] = P;
		expect.soft(b.filesWith("k1"), "files holding k1").toEqual(["c1.board"]);
		expect.soft(parsePage(b.disk.get("b1.board")!, "b1.board").data.attachments ?? [], "b1's records").toEqual([]);
		b.store.close(P);
		expect.soft(sorted(await b.cold().open(P)), "after a cold start").toEqual(["k1", "m1", "m2", "m3"]);
	});

	it("control: the other file's row moves to another board: its ink is never written into this board's own file", async () => {
		const b = await shownBeside(true);
		b.vault.add(E);
		await b.store.flush(P);
		b.owners["c1.board"] = E;
		await b.check();
		b.store.keepDrawnOnLeaving();
		b.store.commit(P, [...b.store.strokes(P), stroke("m3", 80)]);
		await b.store.flush(P);
		b.land();
		expect.soft(b.filesWith("k1"), "files holding k1").toEqual(["c1.board"]);
		expect.soft(parsePage(b.disk.get("b1.board")!, "b1.board").data.attachments ?? [], "b1's records").toEqual([]);
		b.store.close(P);
		const cold = b.cold();
		expect.soft(sorted(await cold.open(P)), "this board after a cold start").toEqual(["m1", "m2", "m3"]);
		expect.soft(sorted(await cold.open(E)), "the other board after a cold start").toEqual(["k1"]);
	});

	it("control: ink shown from another file and erased on the board stays erased through a close, a reopen and a cold start", async () => {
		const b = await shownBeside();
		b.store.commit(P, b.store.strokes(P).filter((s) => s.id !== "k1"), ["k1"]);
		await b.store.flush(P);
		b.land();
		expect.soft(b.onDisk("c1.board"), "c1 as it was before the reopen").toEqual(["k1"]);
		b.store.close(P);
		const reopened = sorted(await b.store.open(P));
		await ticks();
		b.land();
		expect.soft(reopened, "reopened").toEqual(["m1", "m2"]);
		await b.store.flush(P);
		b.store.close(P);
		expect.soft(sorted(await b.cold().open(P)), "after a cold start").toEqual(["m1", "m2"]);
		expect.soft(b.filesWith("k1"), "files holding k1").toEqual([]);
	});
});

describe("a save on a board whose own file was read again for another board", () => {
	async function readForAnother() {
		const d = device("d");
		d.vault.add(E);
		d.owners["kept.board"] = P;
		d.disk.set("kept.board", text(boardPage("kept.board", P, ["k1"])));
		expect(sorted(await d.store.open(P)), "premise: the board").toEqual(["k1"]);
		delete d.owners["kept.board"];
		d.disk.set("kept.board", text(boardPage("kept.board", P, ["k1", "later"])));
		expect(sorted(await d.store.open(E)), "premise: the other board shows nothing").toEqual([]);
		expect(d.loads.filter((x) => x === "kept.board").length, "premise: the other board's open read kept.board").toBe(2);
		d.owners["kept.board"] = P;
		return d;
	}

	it("a stroke's save waits on its file being read again; the app is hidden or quit before that read lands: the save goes at once, with the newer version in it", async () => {
		const d = await readForAnother();
		const g = gate();
		d.hold.read = g.p;
		d.store.began(P);
		d.store.commit(P, [...d.store.strokes(P), stroke("m1", 40)]);
		expect(d.waiting().has("kept.board"), "premise: the save waits on the read").toBe(false);
		d.store.keepDrawnOnLeaving();
		expect.soft(sorted(d.waiting().get("kept.board")?.strokes ?? []), "the write waiting as the app goes").toEqual(["k1", "later", "m1"]);
		expect.soft(sorted(d.store.strokes(P)), "the board as the app goes").toEqual(["k1", "later", "m1"]);
		expect.soft(Object.keys(d.owners), "no new id is claimed").toEqual(["kept.board"]);
		d.hold.read = null;
		g.open();
		await ticks();
		d.land();
		expect.soft(d.onDisk("kept.board").slice().sort(), "kept.board once the read is back").toEqual(["k1", "later", "m1"]);
		expect.soft(d.notices, "notices").toEqual([]);
	});

	it("the read that was out when the app was hidden lands after: a still newer version it brings is taken in and sent too", async () => {
		const d = await readForAnother();
		d.disk.set("kept.board", text(boardPage("kept.board", P, ["k1", "later", "later2"])));
		const g = gate();
		d.hold.read = g.p;
		d.store.began(P);
		d.store.commit(P, [...d.store.strokes(P), stroke("m1", 40)]);
		d.store.keepDrawnOnLeaving();
		expect.soft(sorted(d.waiting().get("kept.board")?.strokes ?? []), "the write waiting as the app goes").toEqual(["k1", "later", "m1"]);
		d.hold.read = null;
		g.open();
		await ticks();
		expect.soft(sorted(d.waiting().get("kept.board")?.strokes ?? []), "the write waiting once the read is back").toEqual(["k1", "later", "later2", "m1"]);
		expect.soft(sorted(d.store.strokes(P)), "the board").toEqual(["k1", "later", "later2", "m1"]);
	});

	it("the save's own read of the file throws: the stroke is saved all the same, with the newer version in it, and a leave writes it", async () => {
		const d = await readForAnother();
		const realLoad = d.host.load;
		d.host.load = async (id) => {
			if (id === "kept.board") throw new Error("read failed");
			return realLoad(id);
		};
		d.store.began(P);
		d.store.commit(P, [...d.store.strokes(P), stroke("m1", 40)]);
		await ticks();
		expect.soft(sorted(d.waiting().get("kept.board")?.strokes ?? []), "the write waiting after the failed read").toEqual(["k1", "later", "m1"]);
		let threw = false;
		await d.store.flush(P).catch(() => void (threw = true));
		expect.soft(threw, "the leave's write failed").toBe(false);
		expect.soft(d.onDisk("kept.board").slice().sort(), "kept.board after the leave").toEqual(["k1", "later", "m1"]);
	});

	it("control: with time to read, a version that reached the file after the other board's read is on the board and in the save", async () => {
		const d = await readForAnother();
		d.disk.set("kept.board", text(boardPage("kept.board", P, ["k1", "later", "later2"])));
		d.store.began(P);
		d.store.commit(P, [...d.store.strokes(P), stroke("m1", 40)]);
		await ticks();
		d.land();
		expect.soft(d.onDisk("kept.board").slice().sort(), "kept.board").toEqual(["k1", "later", "later2", "m1"]);
		expect.soft(sorted(d.store.strokes(P)), "the board").toEqual(["k1", "later", "later2", "m1"]);
	});

	it("control: the app is hidden or quit with nothing owed: nothing is sent, and the board is as it was", async () => {
		const d = await readForAnother();
		const before = d.writes.length;
		d.store.keepDrawnOnLeaving();
		await ticks();
		expect.soft(d.writes.length, "writes at the hide").toBe(before);
		expect.soft(sorted(d.store.strokes(P)), "the board").toEqual(["k1"]);
	});

	it("control: every pane hears the newer version once the stroke's own commit is over", async () => {
		const d = await readForAnother();
		const heard: string[][] = [];
		d.store.onCommitted(() => void heard.push(sorted(d.store.strokes(P))));
		d.store.began(P);
		d.store.commit(P, [...d.store.strokes(P), stroke("m1", 40)]);
		await ticks();
		expect.soft(heard.length, "times the panes were told").toBe(2);
		expect.soft(heard[heard.length - 1], "what the last telling showed").toEqual(["k1", "later", "m1"]);
	});

	it("control: the panes hear the newer version a hide's save took in, after the hide's own work", async () => {
		const d = await readForAnother();
		const g = gate();
		d.hold.read = g.p;
		d.store.began(P);
		d.store.commit(P, [...d.store.strokes(P), stroke("m1", 40)]);
		const heard: string[][] = [];
		d.store.onCommitted(() => void heard.push(sorted(d.store.strokes(P))));
		d.store.keepDrawnOnLeaving();
		expect(heard, "premise: nothing is told inside the hide's own call").toEqual([]);
		await ticks();
		expect.soft(heard, "what the panes were told after").toEqual([["k1", "later", "m1"]]);
		d.hold.read = null;
		g.open();
		await ticks();
	});
});

async function joined() {
	const b = device("b");
	expect(await b.store.open(P)).toEqual([]);
	b.store.began(P);
	b.store.commit(P, [stroke("m1", 40)]);
	b.land();
	b.owners["c1.board"] = P;
	b.disk.set("c1.board", text(boardPage("c1.board", P, ["k1"])));
	expect(await b.check(), "premise: the check joined c1").toBe(true);
	expect(sorted(b.store.strokes(P)), "premise: k1 shows").toEqual(["k1", "m1"]);
	b.store.commit(P, [...b.store.strokes(P), stroke("m2", 60)]);
	b.land();
	return b;
}

describe("a stroke shown from another id's file", () => {
	it("E2-L2: c1's claim is let go while its file is still here; a stroke and a close; then c1's file goes: k1 is in Plan's own file and shows after a cold start", async () => {
		const b = await joined();
		delete b.owners["c1.board"];
		b.released["c1.board"] = true;
		await b.check();
		b.store.commit(P, [...b.store.strokes(P), stroke("m3", 80)]);
		await b.store.flush(P);
		b.store.close(P);
		b.land();
		b.disk.delete("c1.board");
		expect.soft(b.filesWith("k1"), "files holding k1 once c1's file goes").toEqual(["b1.board"]);
		expect.soft(sorted(await b.cold().open(P)), "Plan after a cold start").toEqual(["k1", "m1", "m2", "m3"]);
	});

	it("E2-L3: c1's file goes first (its claim still here); a stroke and a close; then c1's claim is let go: k1 is in a file and shows after a cold start", async () => {
		const b = await joined();
		b.disk.delete("c1.board");
		await b.check();
		expect(sorted(b.store.strokes(P)), "premise: k1 still shows on Plan").toEqual(["k1", "m1", "m2"]);
		b.store.commit(P, [...b.store.strokes(P), stroke("m3", 80)]);
		await b.store.flush(P);
		b.store.close(P);
		b.land();
		const inFiles = b.filesWith("k1");
		delete b.owners["c1.board"];
		b.released["c1.board"] = true;
		expect.soft(inFiles, "files holding k1 as Plan closes").toEqual(["b1.board"]);
		expect.soft(sorted(await b.cold().open(P)), "Plan after a cold start").toEqual(["k1", "m1", "m2", "m3"]);
	});

	it("E2-L3h: c1's file goes first; the app is hidden with Plan open: Plan's own file queued at the hide holds k1", async () => {
		const b = await joined();
		b.disk.delete("c1.board");
		await b.check();
		b.store.commit(P, [...b.store.strokes(P), stroke("m3", 80)]);
		b.store.keepDrawnOnLeaving();
		const queued = b.waiting().get("b1.board");
		expect.soft(queued ? sorted(queued.strokes) : [], "b1.board as the hide queues it").toEqual(["k1", "m1", "m2", "m3"]);
	});

	it("E2-L4 c1's row moves to Else, then Else's device joins c1 into e1 and lets c1 go: k1 is not written into Plan's file", async () => {
		const b = await joined();
		b.vault.add(E);
		b.owners["c1.board"] = E;
		await b.check();
		b.owners["e1.board"] = E;
		b.disk.set("e1.board", text(boardPage("e1.board", E, ["k1"])));
		delete b.owners["c1.board"];
		b.released["c1.board"] = true;
		b.disk.delete("c1.board");
		await b.check();
		b.store.commit(P, [...b.store.strokes(P), stroke("m3", 80)]);
		await b.store.flush(P);
		b.store.close(P);
		b.land();
		expect.soft(b.filesWith("k1"), "files holding k1").toEqual(["e1.board"]);
		const c = b.cold();
		expect.soft(sorted(await c.open(P)), "Plan after a cold start").toEqual(["m1", "m2", "m3"]);
		expect.soft(sorted(await c.open(E)), "Else after a cold start").toEqual(["k1"]);
	});
});

describe("a save that waits on its file's read", () => {
	it("E2-N1 Plan's own id is behind; a stroke's save waits on the re-read; the id's row moves to Moved.canvas (a rename synced) while that read is out: the stroke is in a file", async () => {
		const d = device("d");
		d.vault.add(E);
		d.owners["kept.board"] = P;
		d.disk.set("kept.board", text(boardPage("kept.board", P, ["k1"])));
		expect(sorted(await d.store.open(P)), "premise: Plan").toEqual(["k1"]);
		delete d.owners["kept.board"];
		expect(sorted(await d.store.open(E)), "premise: Else").toEqual([]);
		expect(d.loads.filter((x) => x === "kept.board").length, "premise: Else's open read kept.board").toBe(2);
		d.owners["kept.board"] = P;
		const g = gate();
		d.hold.read = g.p;
		d.store.began(P);
		d.store.commit(P, [...d.store.strokes(P), stroke("m1", 40)]);
		await ticks();
		const reads = d.loads.filter((x) => x === "kept.board").length;
		d.owners["kept.board"] = "Moved.canvas";
		d.hold.read = null;
		g.open();
		await ticks();
		await d.store.flush(P);
		d.store.close(P);
		d.land();
		expect.soft({ reads, files: d.filesWith("m1").length }, "the save's re-read was out; files holding m1").toEqual({ reads: 3, files: 1 });
	});
});

it("closing before the next check keeps a missing file's stroke and its card record", async () => {
	const b = await shownBeside(true);
	await b.store.flush(P);
	b.disk.delete("c1.board");
	await b.store.flush(P);
	b.store.close(P);
	b.land();
	expect(b.filesWith("k1")).toEqual(["b1.board"]);
	const page = parsePage(b.disk.get("b1.board")!, "b1.board").data;
	expect(page.attachments?.map((a) => a.id)).toEqual(["att-12345678"]);
	expect(sorted(await b.cold().open(P))).toEqual(["k1", "m1", "m2"]);
});

it("one remaining lender keeps the stroke out of the board file until that lender goes too", async () => {
	const b = await shownBeside();
	b.owners["d1.board"] = P;
	b.disk.set("d1.board", text(boardPage("d1.board", P, ["k1"])));
	await b.check();
	b.disk.delete("c1.board");
	await b.check();
	await b.store.flush(P);
	b.land();
	expect(b.filesWith("k1")).toEqual(["d1.board"]);
	b.disk.delete("d1.board");
	await b.check();
	b.land();
	expect(b.filesWith("k1")).toEqual(["b1.board"]);
});

describe("the owners give another board the id whose file lent ink here", () => {
	async function moves(b: Device, joinedThere = false): Promise<void> {
		b.vault.add(E);
		b.owners["c1.board"] = E;
		await b.check();
		if (!joinedThere) return;
		b.owners["e1.board"] = E;
		b.disk.set("e1.board", text(boardPage("e1.board", E, ["k1"])));
		delete b.owners["c1.board"];
		b.released["c1.board"] = true;
		b.disk.delete("c1.board");
		await b.check();
	}

	it("its ink leaves this board, and every stroke drawn, cut or changed here stays and is saved here", async () => {
		const b = await shownBeside();
		b.disk.set("c1.board", text(boardPage("c1.board", P, ["k1", "k2", "k3"])));
		await b.check();
		expect(sorted(b.store.strokes(P)), "premise: c1's ink shows").toEqual(["k1", "k2", "k3", "m1", "m2"]);
		const pieces = [stroke("k2-a", 5), stroke("k2-b", 9)];
		b.store.cuts(P).set("k2", pieces);
		b.store.commit(P, [...b.store.strokes(P).filter((s) => s.id !== "k2"), ...pieces], ["k2"]);
		const red = { ...stroke("k3"), color: "#cc0000" };
		b.store.commit(P, b.store.strokes(P).map((s) => (s.id === "k3" ? red : s)), ["k3"]);
		b.store.commit(P, [...b.store.strokes(P), stroke("m3", 80)]);
		const heard: string[][] = [];
		b.store.onCommitted(() => void heard.push(sorted(b.store.strokes(P))));
		await moves(b, true);
		const mine = ["k2-a", "k2-b", "k3", "m1", "m2", "m3"];
		expect.soft(sorted(b.store.strokes(P)), "the open board").toEqual(mine);
		expect.soft(b.store.strokes(P).find((s) => s.id === "k3")?.color, "k3 as it was changed here").toBe("#cc0000");
		expect.soft(heard[heard.length - 1], "what the panes were told").toEqual(mine);
		await b.store.flush(P);
		b.store.close(P);
		b.land();
		expect.soft(b.onDisk("b1.board").slice().sort(), "b1.board").toEqual(mine);
		expect.soft(b.filesWith("k1"), "files holding k1").toEqual(["e1.board"]);
		const cold = b.cold();
		expect.soft(sorted(await cold.open(P)), "this board after a cold start").toEqual(mine);
		expect.soft(sorted(await cold.open(E)), "the other board after a cold start").toEqual(["k1"]);
		expect.soft(b.notices, "notices").toEqual([]);
	});

	it("a card record from that file that ties a piece cut here stays with the piece, and one that ties only its ink goes", async () => {
		const b = await shownBeside(true);
		const pieces = [stroke("k1-a", 5), stroke("k1-b", 9)];
		b.store.cuts(P).set("k1", pieces);
		b.store.commit(P, [...b.store.strokes(P).filter((s) => s.id !== "k1"), ...pieces], ["k1"]);
		await moves(b);
		b.land();
		const page = parsePage(b.disk.get("b1.board")!, "b1.board").data;
		expect.soft(page.attachments?.map((a) => a.id), "b1's records").toEqual(["att-12345678"]);
		expect.soft(b.store.cardGroups(P).map((g) => b.store.members(P, g)), "the record's strokes on the board").toEqual([["k1-a", "k1-b"]]);
		const c = await shownBeside(true);
		await moves(c);
		expect.soft(c.store.cardGroups(P), "with nothing cut: the board's records").toEqual([]);
		expect.soft(sorted(c.store.strokes(P)), "with nothing cut: the board's ink").toEqual(["m1", "m2"]);
	});

	it("the row comes back: the ink shows here again, from its own file", async () => {
		const b = await shownBeside();
		await moves(b);
		expect(sorted(b.store.strokes(P)), "premise: k1 left the board").toEqual(["m1", "m2"]);
		b.owners["c1.board"] = P;
		await b.check();
		expect.soft(sorted(b.store.strokes(P)), "the board").toEqual(["k1", "m1", "m2"]);
		await b.store.flush(P);
		b.land();
		expect.soft(b.filesWith("k1"), "files holding k1").toEqual(["c1.board"]);
	});

	it("a pen that was on the board a moment ago: its ink leaves at a later check, never under the pen", async () => {
		const b = await shownBeside();
		b.vault.add(E);
		b.owners["c1.board"] = E;
		b.store.began(P);
		await b.checkAtOnce();
		expect.soft(sorted(b.store.strokes(P)), "the check right after the pen").toEqual(["k1", "m1", "m2"]);
		await b.check();
		expect.soft(sorted(b.store.strokes(P)), "the check after the pen has been up").toEqual(["m1", "m2"]);
	});

	it("two files lent one stroke; one goes to another board and the other's file is gone: the stroke is this board's own", async () => {
		const b = await shownBeside();
		b.vault.add(E);
		b.owners["d1.board"] = P;
		b.disk.set("d1.board", text(boardPage("d1.board", P, ["k1"])));
		await b.check();
		b.owners["c1.board"] = E;
		b.disk.delete("d1.board");
		await b.check();
		b.land();
		expect.soft(b.onDisk("b1.board").slice().sort(), "b1.board").toEqual(["k1", "m1", "m2"]);
		expect.soft(sorted(b.store.strokes(P)), "the board").toEqual(["k1", "m1", "m2"]);
	});
});

describe("a leave whose look at the ink folder is still out", () => {
	async function heldLook() {
		const b = await shownBeside();
		const g = gate();
		const list = b.host.listIds!;
		b.host.listIds = async (cut) => {
			await g.p;
			return list(cut);
		};
		return { b, g };
	}

	it("the stroke before it is with the page store before the look, and the closed copy is still found by a hide", async () => {
		const { b, g } = await heldLook();
		b.store.commit(P, [...b.store.strokes(P), stroke("m3", 80)]);
		const leaving = b.store.flush(P);
		b.store.close(P);
		await ticks();
		expect.soft(b.onDisk("b1.board").slice().sort(), "b1.board while the look is out").toEqual(["m1", "m2", "m3"]);
		b.released["c1.board"] = true;
		delete b.owners["c1.board"];
		b.store.keepDrawnOnLeaving();
		expect.soft(b.waiting().size, "writes queued before the board's own file was looked at").toBe(0);
		expect(b.store.showsLent(), "premise: the closed copy counts").toBe(true);
		const exit = b.store.takeBackAtExit();
		g.open();
		await exit;
		await leaving;
		b.land();
		expect.soft(b.onDisk("b1.board").slice().sort(), "b1.board once the hide's look is over").toEqual(["k1", "m1", "m2", "m3"]);
	});

	it("the board opened again meanwhile waits for it: a stroke whose file is gone shows, and the next save keeps it", async () => {
		const { b, g } = await heldLook();
		b.disk.delete("c1.board");
		const leaving = b.store.flush(P);
		b.store.close(P);
		const opening = b.store.open(P);
		await ticks();
		g.open();
		await leaving;
		expect.soft(sorted(await opening), "the reopened board").toEqual(["k1", "m1", "m2"]);
		b.store.commit(P, [...b.store.strokes(P), stroke("m3", 80)]);
		await b.store.flush(P);
		b.land();
		expect.soft(b.filesWith("k1"), "files holding k1").toEqual(["b1.board"]);
	});

	it("control: the ink folder will not list: the leave is over, the ink stays in its own file, and the stroke is saved", async () => {
		const b = await shownBeside();
		b.host.listIds = async () => {
			throw new Error("no listing");
		};
		b.store.commit(P, [...b.store.strokes(P), stroke("m3", 80)]);
		await b.store.flush(P);
		b.store.close(P);
		b.land();
		expect.soft(b.filesWith("k1"), "files holding k1").toEqual(["c1.board"]);
		expect.soft(b.onDisk("b1.board").slice().sort(), "b1.board").toEqual(["m1", "m2", "m3"]);
	});
});

describe("a board's id leaves its path while a save waits on the file's read", () => {
	async function waitingSave() {
		const d = device("d");
		d.vault.add(E);
		d.owners["kept.board"] = P;
		d.disk.set("kept.board", text(boardPage("kept.board", P, ["k1"])));
		await d.store.open(P);
		delete d.owners["kept.board"];
		await d.store.open(E);
		d.owners["kept.board"] = P;
		const g = gate();
		d.hold.read = g.p;
		d.store.began(P);
		d.store.commit(P, [...d.store.strokes(P), stroke("m1", 40)]);
		await ticks();
		expect(d.waiting().size, "premise: the save waits on the read").toBe(0);
		const land = async (): Promise<void> => {
			d.hold.read = null;
			g.open();
			await ticks();
		};
		return { d, land };
	}

	it("the app is hidden before the read lands: the stroke is queued under a new id at the board's path", async () => {
		const { d, land } = await waitingSave();
		d.owners["kept.board"] = "Moved.canvas";
		d.store.keepDrawnOnLeaving();
		expect.soft([...d.waiting()].map(([id, page]) => [d.owners[id], ids(page.strokes)]), "queued as the app goes").toEqual([[P, ["m1"]]]);
		await land();
		d.land();
		expect.soft(d.filesWith("m1").length, "files holding m1").toBe(1);
		expect.soft(d.onDisk("kept.board"), "the other board's file").toEqual(["k1"]);
	});

	it("the pane closes before the read lands: the stroke is in one file and shows at the board's next open", async () => {
		const { d, land } = await waitingSave();
		const leaving = d.store.flush(P);
		d.store.close(P);
		d.owners["kept.board"] = "Moved.canvas";
		await land();
		await leaving;
		d.land();
		expect.soft(d.filesWith("m1").length, "files holding m1").toBe(1);
		expect.soft(ids(await d.cold().open(P)), "the board after a cold start").toEqual(["m1"]);
	});

	it("the row is only missing for a moment as the read lands: the stroke is in a file, the board stays open to ink, and all of it shows once after a cold start", async () => {
		const { d, land } = await waitingSave();
		delete d.owners["kept.board"];
		await land();
		d.land();
		expect.soft(d.filesWith("m1").length, "files holding m1 while the row is gone").toBe(1);
		expect.soft(d.store.locked(P), "locked").toBe(false);
		d.owners["kept.board"] = P;
		d.store.commit(P, [...d.store.strokes(P), stroke("m2", 60)]);
		await d.store.flush(P);
		d.store.close(P);
		expect.soft(sorted(await d.cold().open(P)), "the board after a cold start").toEqual(["k1", "m1", "m2"]);
		expect.soft(d.notices, "notices").toEqual([]);
	});
});

describe("a card tie on ink shown from another id's file", () => {
	const tieOf = (id: string, strokeIds: string[]) => ({ v: 2 as const, id, strokeIds, target: { kind: "card" as const, card: "card-1" }, ref: { x: 5, y: 9 } });
	async function reopened(b: Device) {
		await b.store.flush(P);
		b.store.close(P);
		b.land();
		const cold = b.cold();
		const ink = sorted(await cold.open(P));
		return { ink, ties: cold.cardGroups(P).map((g) => [g.id, cold.members(P, g).sort()]) };
	}

	it("made here, on that ink alone or with ink drawn here: it holds after the reopen, and its ink is still in one file", async () => {
		for (const tied of [["k1"], ["k1", "m1"]]) {
			const b = await shownBeside();
			expect(b.store.setCards(P, [{ id: "att-new00001", after: tieOf("att-new00001", tied) }]), "premise: the tie was taken").toBe(true);
			expect(b.store.cardGroups(P).map((g) => b.store.members(P, g).sort()), "premise: tied while open").toEqual([tied]);
			const after = await reopened(b);
			expect.soft(after.ink, `ink after the reopen, ${tied.join(" and ")} tied`).toEqual(["k1", "m1", "m2"]);
			expect.soft(after.ties, `ties after the reopen, ${tied.join(" and ")} tied`).toEqual([["att-new00001", tied]]);
			expect.soft(b.filesWith("k1"), "files holding k1").toEqual(["b1.board"]);
		}
	});

	it("made here, seen by the device whose own file holds that ink: it shows there too", async () => {
		const b = await shownBeside();
		b.store.setCards(P, [{ id: "att-new00001", after: tieOf("att-new00001", ["k1"]) }]);
		await b.store.flush(P);
		b.land();
		const c = device("c");
		c.owners["c1.board"] = P;
		c.disk.set("c1.board", b.disk.get("c1.board")!);
		await c.store.open(P);
		c.store.commit(P, [...c.store.strokes(P), stroke("n1", 90)]);
		c.land();
		c.owners["b1.board"] = P;
		c.disk.set("b1.board", b.disk.get("b1.board")!);
		await c.check();
		expect.soft(c.store.cardGroups(P).map((g) => [g.id, c.store.members(P, g)]), "the ties on the other device").toEqual([["att-new00001", ["k1"]]]);
	});

	it("that came with that ink, and an erase here cuts the ink: the pieces still ride the card after the reopen", async () => {
		const b = await shownBeside(true);
		const pieces = [stroke("k1-a", 5), stroke("k1-b", 9)];
		b.store.cuts(P).set("k1", pieces);
		b.store.commit(P, [...b.store.strokes(P).filter((s) => s.id !== "k1"), ...pieces], ["k1"]);
		const after = await reopened(b);
		expect.soft(after.ink, "ink after the reopen").toEqual(["k1-a", "k1-b", "m1", "m2"]);
		expect.soft(after.ties, "ties after the reopen").toEqual([["att-12345678", ["k1-a", "k1-b"]]]);
		expect.soft(b.notices, "notices").toEqual([]);
	});

	it("control: a tie on ink that was erased whole goes with it", async () => {
		const b = await shownBeside();
		b.store.setCards(P, [{ id: "att-new00001", after: tieOf("att-new00001", ["k1"]) }]);
		await b.store.flush(P);
		b.store.commit(P, b.store.strokes(P).filter((s) => s.id !== "k1"), ["k1"]);
		const after = await reopened(b);
		expect.soft(after.ink, "ink after the reopen").toEqual(["m1", "m2"]);
		expect.soft(after.ties, "ties after the reopen").toEqual([]);
	});
});

describe("the app ends, with time to look, on a board that shows ink from another id's file", () => {
	it("that file has gone since the last check: the look puts the ink in the board's own file; with the file there it stays out", async () => {
		const b = await shownBeside();
		expect(b.store.showsLent(), "premise: the board shows such ink").toBe(true);
		await b.store.takeBackAtExit();
		expect.soft(b.waiting().size, "writes queued with the file still there").toBe(0);
		b.disk.delete("c1.board");
		b.store.commit(P, [...b.store.strokes(P), stroke("m3", 80)]);
		b.store.keepDrawnOnLeaving();
		await b.store.takeBackAtExit();
		b.land();
		expect.soft(b.filesWith("k1"), "files holding k1").toEqual(["b1.board"]);
		expect.soft(b.onDisk("b1.board").slice().sort(), "b1.board").toEqual(["k1", "m1", "m2", "m3"]);
		expect.soft(b.store.showsLent(), "nothing left to look for").toBe(false);
	});

	it("its pane closed just before, the leave's own look still out: the closed board is looked at too", async () => {
		const b = await shownBeside();
		const g = gate();
		const list = b.host.listIds!;
		let first = true;
		b.host.listIds = async (cut) => {
			if (first) {
				first = false;
				await g.p;
			}
			return list(cut);
		};
		b.disk.delete("c1.board");
		const leaving = b.store.flush(P);
		b.store.close(P);
		await ticks();
		expect(first, "premise: the leave's own look is out").toBe(false);
		expect(b.store.showsLent(), "premise: the closed copy counts").toBe(true);
		await b.store.takeBackAtExit();
		b.land();
		expect.soft(b.filesWith("k1"), "files holding k1 before the leave's look is back").toEqual(["b1.board"]);
		g.open();
		await leaving;
		b.land();
		expect.soft(b.filesWith("k1"), "files holding k1 after it").toEqual(["b1.board"]);
	});
});

describe("the order ink is drawn in, with ink shown from another id's file", () => {
	const at = (id: string, createdAt: number): InkStroke => ({ ...stroke(id, createdAt), createdAt });
	const filed = (id: string, strokes: InkStroke[]): string => text({ ...boardPage(id, P, []), strokes });

	it("strokes drawn before and after that ink arrived keep their places through a close, a reopen and a cold start, whichever file has the lower id", async () => {
		for (const other of ["c1.board", "a1.board"]) {
			const b = device("b");
			await b.store.open(P);
			b.store.began(P);
			b.store.commit(P, [at("m1", 10), at("m2", 30)]);
			b.land();
			b.owners[other] = P;
			b.disk.set(other, filed(other, [at("k1", 5), at("k2", 20)]));
			expect(await b.check(), "premise: the check took the other file in").toBe(true);
			b.store.commit(P, [...b.store.strokes(P), at("over", 40)]);
			const shown = ids(b.store.strokes(P));
			expect(shown[shown.length - 1], "premise: the last line is on top of all").toBe("over");
			await b.store.flush(P);
			b.store.close(P);
			b.land();
			expect.soft(ids(await b.store.open(P)), `reopened, the other file ${other}`).toEqual(shown);
			await ticks();
			await b.store.flush(P);
			b.store.close(P);
			b.land();
			expect.soft(ids(await b.cold().open(P)), `after a cold start, the other file ${other}`).toEqual(shown);
		}
	});

	const page = (id: string, strokes: InkStroke[]): PageData => ({ ...boardPage(id, P, []), strokes });
	const order = (a: InkStroke[], b: InkStroke[]): string[] => ids(unionPages([page("a.board", a), page("b.board", b)]).strokes);

	it("strokes only one file holds go in by when they were drawn, before, between and after the strokes both hold", async () => {
		expect.soft(order([at("m1", 2), at("s", 5), at("m2", 7), at("t", 9), at("m3", 12)], [at("k0", 1), at("s", 5), at("k1", 8), at("t", 9), at("k2", 11)])).toEqual(["k0", "m1", "s", "m2", "k1", "t", "k2", "m3"]);
		expect.soft(order([at("m1", 9), at("m2", 3)], [at("k1", 5)]), "never before a stroke that an earlier one follows").toEqual(["m1", "m2", "k1"]);
	});

	it("control: strokes with one time, or none, go where they went before", async () => {
		for (const t of [0, 1]) {
			expect.soft(order([at("m1", t), at("m2", t)], [at("k1", t)]), `no stroke in both, time ${t}`).toEqual(["m1", "m2", "k1"]);
			expect.soft(order([at("m0", t), at("s", t), at("m1", t), at("t", t), at("m2", t)], [at("k0", t), at("s", t), at("k1", t), at("t", t), at("k2", t)]), `two strokes in both, time ${t}`).toEqual(["m0", "k0", "s", "k1", "m1", "t", "m2", "k2"]);
			expect.soft(order([at("s", t), at("m1", t), at("t", t)], [at("t", t), at("k1", t), at("s", t)]), `two strokes in both, the other way round, time ${t}`).toEqual(["s", "m1", "t", "k1"]);
		}
	});
});

describe("ink that no file lends any more is owed at once", () => {
	const roads: Record<string, (b: Device) => Promise<unknown>> = {
		"the next check": (b) => b.check(),
		"a hide or a quit": async (b) => {
			b.store.keepDrawnOnLeaving();
			expect.soft(b.store.showsLent(), "the app's end has a look to take").toBe(true);
			await b.store.takeBackAtExit();
		},
	};

	for (const [road, go] of Object.entries(roads)) {
		it(`a lender's claim and file go while the check reads a third file; ${road} puts its ink and its card tie in the board's own file`, async () => {
			const b = await shownBeside(true);
			b.owners["d1.board"] = P;
			b.disk.set("d1.board", text(boardPage("d1.board", P, ["n1"])));
			const g = gate();
			b.hold.read = g.p;
			const checking = b.check();
			await ticks();
			claimGoes(b);
			b.hold.read = null;
			g.open();
			await checking;
			expect(sorted(b.store.strokes(P)), "premise: every file's ink shows").toEqual(["k1", "m1", "m2", "n1"]);
			await go(b);
			b.land();
			expect.soft(b.filesWith("k1"), "files holding k1").toEqual(["b1.board"]);
			expect.soft(parsePage(b.disk.get("b1.board")!, "b1.board").data.attachments?.map((a) => a.id), "b1's records").toEqual(["att-12345678"]);
			expect.soft(sorted(await b.cold().open(P)), "after a cold start").toEqual(["k1", "m1", "m2", "n1"]);
		});

		it(`the lending file is written again without that ink and with no erase of it; ${road} puts it and its card tie in the board's own file`, async () => {
			const b = await shownBeside(true);
			b.disk.set("c1.board", text(boardPage("c1.board", P, ["k9"])));
			await b.check();
			expect(sorted(b.store.strokes(P)), "premise: k1 still shows").toEqual(["k1", "k9", "m1", "m2"]);
			await go(b);
			b.land();
			expect.soft(b.filesWith("k1"), "files holding k1").toEqual(["b1.board"]);
			expect.soft(b.filesWith("k9"), "files holding k9").toEqual(["c1.board"]);
			expect.soft(parsePage(b.disk.get("b1.board")!, "b1.board").data.attachments?.map((a) => a.id), "b1's records").toEqual(["att-12345678"]);
		});
	}

	it("the lending file goes to another board as a newer version of the board's own file arrives, with a piece cut here on a card: the newer version is taken in and nothing goes over it", async () => {
		const b = await shownBeside(true);
		const pieces = [stroke("k1-a", 5), stroke("k1-b", 9)];
		b.store.cuts(P).set("k1", pieces);
		b.store.commit(P, [...b.store.strokes(P).filter((s) => s.id !== "k1"), ...pieces], ["k1"]);
		b.land();
		const own = parsePage(b.disk.get("b1.board")!, "b1.board").data;
		const newer = text({ ...own, strokes: [...own.strokes, stroke("n1", 90)] });
		b.disk.set("b1.board", newer);
		b.vault.add(E);
		b.owners["c1.board"] = E;
		await b.check();
		b.land();
		expect.soft(sorted(b.store.strokes(P)), "the board").toEqual(["k1-a", "k1-b", "m1", "m2", "n1"]);
		expect.soft(b.disk.get("b1.board") === newer, "b1.board is the newer version, byte for byte").toBe(true);
		expect.soft(b.store.cardGroups(P).map((g) => b.store.members(P, g)), "the record's strokes").toEqual([["k1-a", "k1-b"]]);
	});
});

describe("a line a hide kept under a new id, its board's own id let go by another device", () => {
	async function keptAtHide(): Promise<Device> {
		const b = device("b");
		await onSecondId(b);
		b.store.commit(P, [...b.store.strokes(P), stroke("m0", 30)]);
		b.land();
		mergeArrives(b, text(boardPage("kept.board", P, ["s0", "k1"])));
		b.store.keepDrawnOnLeaving();
		b.land();
		expect(b.filesWith("m0"), "premise: the hide kept m0").toEqual(["b1.board"]);
		return b;
	}

	it("(red at base) a check reads that file back, and the next stroke locks the board: the stroke goes in a file of its own, and both are on the board after a cold start", async () => {
		const b = await keptAtHide();
		const kept = b.disk.get("b1.board");
		await b.check();
		b.store.commit(P, [...b.store.strokes(P), stroke("m1", 40)]);
		expect(b.store.locked(P), "premise: the stroke locked the board").toBe(true);
		b.land();
		expect({ m0: b.filesWith("m0"), m1: b.filesWith("m1") }, "the files that hold each line").toEqual({ m0: ["b1.board"], m1: ["b2.board"] });
		expect(b.disk.get("b1.board"), "the file the hide made").toBe(kept);
		expect(b.owners, "both are claimed at the path").toEqual({ "kept.board": P, "b1.board": P, "b2.board": P });
		expect(sorted(await b.cold().open(P)), "the board after a cold start").toEqual(["k1", "m0", "m1", "s0"]);
	});

	it("(red at base) the other device joins the board's files into that one, a check reads it, and the next stroke locks the board: that file is not written over", async () => {
		const b = await keptAtHide();
		const joined = text({ ...boardPage("b1.board", P, []), strokes: [stroke("s0"), stroke("k1"), stroke("m0", 30), stroke("k2", 70)] });
		b.disk.set("b1.board", joined);
		b.disk.delete("kept.board");
		delete b.owners["kept.board"];
		b.released["kept.board"] = true;
		await b.check();
		b.store.commit(P, [...b.store.strokes(P), stroke("m1", 40)]);
		expect(b.store.locked(P), "premise: the stroke locked the board").toBe(true);
		b.land();
		expect(b.disk.get("b1.board"), "the joined file").toBe(joined);
		expect(sorted(await b.cold().open(P)), "the board after a cold start").toEqual(["k1", "k2", "m0", "m1", "s0"]);
	});

	it("control: with no check in between, the next stroke goes in the same file, beside the first", async () => {
		const b = await keptAtHide();
		b.store.commit(P, [...b.store.strokes(P), stroke("m1", 40)]);
		expect(b.store.locked(P), "premise: the stroke locked the board").toBe(true);
		b.land();
		expect(b.onDisk("b1.board")).toEqual(["m0", "m1"]);
		expect(b.owners).toEqual({ "kept.board": P, "b1.board": P });
		expect(sorted(await b.cold().open(P)), "the board after a cold start").toEqual(["k1", "m0", "m1", "s0"]);
	});

	for (const checked of [false, true]) {
		it(`control: an erase of the kept line, ${checked ? "after a check read its file back" : "with no check in between"}, meets the lock and changes nothing`, async () => {
			const b = await keptAtHide();
			if (checked) await b.check();
			const before = { files: new Map(b.disk), owners: { ...b.owners }, shown: sorted(b.store.strokes(P)) };
			b.store.commit(P, b.store.strokes(P).filter((s) => s.id !== "m0"), ["m0"]);
			expect(b.store.locked(P), "premise: the erase met the lock").toBe(true);
			b.land();
			expect({ files: b.disk, owners: b.owners, shown: sorted(b.store.strokes(P)) }, "the files, the claims and the board").toEqual(before);
			expect(sorted(await b.cold().open(P)), "the board after a cold start").toEqual(["k1", "m0", "s0"]);
		});
	}
});
