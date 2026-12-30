import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { parsePage, serializePage, emptyPage } from "../model/PageData";
import { FakeAdapter } from "../persistence/FakeAdapter";
import { tmpPageId } from "../persistence/InkFolder";
import { newPageWriter, PageStore } from "../persistence/PageStore";
import type { BoardDeleted } from "../settings/SettingsModel";
import { BoardStore, boardTrashHolds } from "./BoardStore";

const A = "Ideas.canvas", B = "Work.canvas";
const K = "a.board", Z = "z.board";
const file = (id: string) => `.handwriting/${id}.json`;
const isScratchOf = (path: string, id: string) =>
	path.slice(0, path.lastIndexOf("/")) === ".handwriting" && tmpPageId(path.slice(path.lastIndexOf("/") + 1)) === id;
type Owners = Record<string, string>;
const ids = (strokes: readonly InkStroke[]) => strokes.map((s) => s.id).sort();

function ink(id: string, x = 12): InkStroke {
	const points = [{ x, y: -4, pressure: 0.5, t: 0 }, { x: x + 7, y: 3, pressure: 0.75, t: 17 }];
	return { id, points, tool: "pen", width: 2, color: "#123456", createdAt: 100, bbox: computeBBox(points, 2) };
}
function seed(d: FakeAdapter, id: string, strokes: InkStroke[], path = A) {
	d.externalWrite(file(id), serializePage({ ...emptyPage(id), surface: "canvas-board", boardPaths: [path], strokes }));
}
function snapshot(d: FakeAdapter) {
	const copy = new FakeAdapter();
	copy.files = new Map(d.files);
	copy.mtimes = new Map(d.mtimes);
	copy.dirs = new Set(d.dirs);
	copy.clock = d.clock;
	copy.refuseRenameOntoFile = true;
	return copy;
}
function listing(d: FakeAdapter) {
	return Object.assign(d, {
		list: async (root: string) => ({ files: [...d.files.keys()].filter((p) => p.slice(0, p.lastIndexOf("/")) === root), folders: [] }),
	});
}
function trash(d: FakeAdapter) {
	return [...d.files].filter(([p]) => p.startsWith(".handwriting/trash/"));
}
function readIds(raw: string) {
	const read = parsePage(raw, "fallback");
	expect(read.damaged).not.toBe(true);
	return ids(read.data.strokes);
}
function machine(d: FakeAdapter, owners: Owners, prefix = "fresh", released: Record<string, true> = {}) {
	const pages = new PageStore({ vault: { adapter: d } } as never, ".handwriting", () => Date.now());
	const writer = newPageWriter("board");
	const paths = new Set([A, B]);
	const mtimes = new Map<string, number>();
	const deleted: Record<string, BoardDeleted> = {};
	const notices: string[] = [];
	let seq = 0;
	const boards = new BoardStore({
		owners: () => owners, released: () => released, saveOwners: () => undefined, newId: () => `${prefix}${++seq}.board`,
		deleted: () => deleted, fileTime: (p) => (paths.has(p) ? (mtimes.get(p) ?? 0) : null),
		trashHolds: (list) => boardTrashHolds(d as never, pages.searchFolders().map((f) => pages.trashDirIn(f)), list),
		load: (id) => pages.load(id), schedule: (id, page) => pages.schedule(id, page, writer),
		saveNow: (id, page) => pages.saveNow(id, page, writer), landed: (page) => pages.hasLanded(page),
		listIds: (cut) => pages.listIds("", cut),
		remove: (id) => pages.remove(id), exists: (p) => paths.has(p), setTimer: (fn, ms) => window.setTimeout(fn, ms),
		clearTimer: (h) => window.clearTimeout(h), notice: (text) => void notices.push(text),
	});
	return { boards, pages, paths, mtimes, owners, released, deleted, notices, d };
}
async function cold(d: FakeAdapter, owners: Owners, path = A) {
	return ids(await machine(snapshot(d), { ...owners }).boards.open(path));
}

let disk: FakeAdapter;
beforeEach(() => {
	vi.useFakeTimers();
	vi.stubGlobal("window", globalThis);
	disk = new FakeAdapter();
	disk.refuseRenameOntoFile = true;
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.clearAllTimers();
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe("a merge retires an id only once the joined ink is on disk", () => {
	it("D6: a failed union write leaves both claims and both files before the retry", async () => {
		seed(disk, K, [ink("left")]);
		seed(disk, Z, [ink("right")]);
		const m = machine(disk, { [K]: A, [Z]: A });
		disk.failWriteTimes = 1;
		expect(ids(await m.boards.open(A))).toEqual(["left", "right"]);
		expect(m.pages.pending.has(K)).toBe(true);
		expect({ owners: m.owners, secondLive: disk.files.has(file(Z)), trash: trash(disk).length, cold: await cold(disk, m.owners) })
			.toEqual({ owners: { [K]: A, [Z]: A }, secondLive: true, trash: 0, cold: ["left", "right"] });
	});

	it("D27: a merge held by an ink folder move retires nothing before the writes are let go", async () => {
		seed(disk, K, [ink("one")]);
		seed(disk, Z, [ink("two")]);
		const m = machine(disk, { [K]: A, [Z]: A });
		m.pages.holdWrites();
		try {
			expect(ids(await m.boards.open(A))).toEqual(["one", "two"]);
			expect(m.pages.pending.has(K)).toBe(true);
			expect(readIds(disk.files.get(file(K))!)).toEqual(["one"]);
			expect({ second: m.owners[Z], live: disk.files.has(file(Z)), visible: await cold(disk, m.owners) })
				.toEqual({ second: A, live: true, visible: ["one", "two"] });
		} finally {
			m.pages.releaseWrites();
			await m.pages.flush();
		}
	});
});

describe("a retire reads the store's answer", () => {
	it("D7: a failed move to the trash in a merge keeps the second file's claim", async () => {
		seed(disk, K, [ink("left")]);
		seed(disk, Z, [ink("right")]);
		disk.failRenameTimes = 1;
		disk.failRenameWhen = (from, to) => from === file(Z) && to.includes("/trash/");
		const m = machine(disk, { [K]: A, [Z]: A });
		await m.boards.open(A);
		expect(disk.failRenameTimes).toBe(0);
		expect(disk.files.has(file(Z))).toBe(true);
		expect(readIds(disk.files.get(file(K))!)).toEqual(["left", "right"]);
		expect(m.owners[Z]).toBe(A);
	});

	it("D14: a delete whose move to the trash failed keeps the claim, so the restored board opens with its ink", async () => {
		seed(disk, K, [ink("held")]);
		const m = machine(disk, { [K]: A });
		disk.failRenameTimes = 1;
		m.paths.delete(A);
		m.boards.deleted(A);
		await vi.advanceTimersByTimeAsync(10_000);
		m.paths.add(A);
		m.boards.created(A);
		expect(disk.failRenameTimes).toBe(0);
		expect(readIds(disk.files.get(file(K))!)).toEqual(["held"]);
		expect(m.owners[K]).toBe(A);
		expect(await cold(disk, m.owners)).toEqual(["held"]);
	});

	it("a board deleted past the grace and then restored opens with its ink", async () => {
		const m = await deletedPastGrace();
		m.paths.add(A);
		m.boards.created(A);
		expect(ids(await m.boards.open(A))).toEqual(["first"]);
		expect({ owners: m.owners, deleted: m.deleted }).toEqual({ owners: { [m.id]: A }, deleted: {} });
		expect(await cold(disk, m.owners)).toEqual(["first"]);
	});

	it("a new board made at a deleted board's path past the grace opens blank, and its first stroke leaves the delete's entry for the deleted board", async () => {
		const m = await deletedPastGrace();
		expect(Object.values(m.deleted).map((e) => e.path), "the delete is kept for a restore").toEqual([A]);
		m.paths.add(A);
		m.mtimes.set(A, Date.now());
		m.boards.created(A);
		expect(ids(await m.boards.open(A))).toEqual([]);
		m.boards.commit(A, [ink("new")]);
		await m.boards.flush(A);
		expect(Object.keys(m.deleted), "the new board's own ink does not end the entry").toEqual([m.id]);
		expect(trash(disk), "the deleted board's ink is still in the ink trash").toHaveLength(1);
		expect(await cold(disk, m.owners)).toEqual(["new"]);
		m.boards.close(A);
		expect(ids(await m.boards.open(A))).toEqual(["new"]);
	});

	it("a deleted board's entry stays when the ink trash lists nothing, and the board takes its ink once the trash holds it", async () => {
		const m = await deletedPastGrace();
		expect(Object.values(m.deleted).map((e) => e.path), "the delete is kept for a restore").toEqual([A]);
		const kept = trash(disk);
		for (const [p] of kept) disk.files.delete(p);
		expect(ids(await m.boards.open(B))).toEqual([]);
		m.boards.close(B);
		m.paths.add(A);
		m.boards.created(A);
		expect(ids(await m.boards.open(A))).toEqual([]);
		m.boards.close(A);
		expect(Object.keys(m.deleted)).toEqual([m.id]);
		for (const [p, text] of kept) disk.files.set(p, text);
		expect(ids(await m.boards.open(A))).toEqual(["first"]);
		expect({ owners: m.owners, deleted: m.deleted }).toEqual({ owners: { [m.id]: A }, deleted: {} });
	});

	it("a board made before the delete and renamed onto a deleted board's path past the grace keeps its own ink, not the deleted board's, and the delete's entry stays", async () => {
		const m = await deletedPastGrace();
		expect(Object.values(m.deleted).map((e) => e.path), "the delete is kept for a restore").toEqual([A]);
		m.paths.delete(B);
		m.paths.add(A);
		m.mtimes.set(A, m.mtimes.get(B)!);
		m.boards.renamed(B, A);
		expect(ids(await m.boards.open(A))).toEqual([]);
		expect(m.deleted[m.id]).toMatchObject({ path: A, reused: true });
		expect(trash(disk)).toHaveLength(1);
		m.boards.close(A);
		expect(ids(await m.boards.open(A))).toEqual([]);
		expect(m.owners).toEqual({});
	});
});

async function deletedPastGrace() {
	const m = machine(listing(disk), {});
	m.mtimes.set(A, Date.now());
	m.mtimes.set(B, Date.now());
	await m.boards.open(A);
	m.boards.commit(A, [ink("first")]);
	await m.boards.flush(A);
	const id = Object.keys(m.owners)[0]!;
	m.boards.close(A);
	await vi.advanceTimersByTimeAsync(1_000);
	m.paths.delete(A);
	m.boards.deleted(A);
	await vi.advanceTimersByTimeAsync(10_000);
	expect({ trash: trash(disk).length, live: disk.files.has(file(id)), owners: m.owners }, "the ink went to the ink trash").toEqual({ trash: 1, live: false, owners: {} });
	return { ...m, id };
}

describe("just before each retire the owner and the file are checked again", () => {
	it("D33: a second id claimed by another board during the first write stays that board's", async () => {
		seed(disk, K, [ink("one")]);
		seed(disk, Z, [ink("two")]);
		const m = machine(disk, { [K]: A, [Z]: A });
		const write = disk.write.bind(disk);
		disk.write = async (path, text) => {
			await write(path, text);
			if (isScratchOf(path, K)) m.owners[Z] = B;
		};
		await m.boards.open(A);
		expect(m.owners[Z]).toBe(B);
		expect(await cold(disk, m.owners, B)).toEqual(["two"]);
		expect(await cold(disk, m.owners, A)).toEqual(["one"]);
		expect(trash(disk)).toHaveLength(0);
	});

	it("D9: a line that lands on the second id during the merge stays on the board", async () => {
		seed(disk, K, [ink("left")]);
		seed(disk, Z, [ink("right")]);
		const m = machine(disk, { [K]: A, [Z]: A });
		const write = disk.write.bind(disk);
		disk.write = async (p, data) => {
			await write(p, data);
			if (isScratchOf(p, K)) seed(disk, Z, [ink("right"), ink("late")]);
		};
		expect(ids(await m.boards.open(A))).toEqual(["late", "left", "right"]);
		expect(readIds(disk.files.get(file(K))!)).toEqual(["late", "left", "right"]);
		expect(await cold(disk, m.owners)).toEqual(["late", "left", "right"]);
	});
});

describe("the merge keeps every drawing and every field", () => {
	it("D10: one stroke id with two different drawings keeps both", async () => {
		seed(disk, K, [ink("same", 10)]);
		seed(disk, Z, [ink("same", 90)]);
		const m = machine(disk, { [K]: A, [Z]: A });
		expect((await m.boards.open(A)).map((s) => s.points[0]!.x).sort((a, b) => a - b)).toEqual([10, 90]);
		const saved = JSON.parse(disk.files.get(file(K))!) as { strokes: Array<{ id: string }> };
		expect(new Set(saved.strokes.map((s) => s.id)).size).toBe(2);
		expect((await machine(snapshot(disk), { ...m.owners }).boards.open(A)).map((s) => s.points[0]!.x).sort((a, b) => a - b)).toEqual([10, 90]);
	});

	it("D24: a field this build does not know on the second id's stroke survives the merge", async () => {
		seed(disk, K, [ink("one")]);
		seed(disk, Z, [ink("two")]);
		const page = JSON.parse(disk.files.get(file(Z))!);
		page.strokes[0].futureNib = { angle: 41 };
		disk.externalWrite(file(Z), JSON.stringify(page));
		const m = machine(disk, { [K]: A, [Z]: A });
		await m.boards.open(A);
		const saved = JSON.parse(disk.files.get(file(K))!);
		expect(ids(saved.strokes)).toEqual(["one", "two"]);
		expect(saved.strokes.find((s: InkStroke) => s.id === "two").futureNib).toEqual({ angle: 41 });
	});
});

describe("a board file whose claim was lost", () => {
	it("D4: a first stroke saved before its owners row is claimed again on open by the path its file names", async () => {
		const m = machine(disk, {});
		const savedSettings = { ...m.owners };
		await m.boards.open(A);
		m.boards.commit(A, [ink("first")]);
		await m.boards.flush(A);
		expect(await cold(disk, m.owners)).toEqual(["first"]);
		expect(JSON.parse([...disk.files.values()][0]!).boardPaths).toEqual([A]);
		const next = machine(listing(snapshot(disk)), { ...savedSettings });
		expect(ids(await next.boards.open(A))).toEqual(["first"]);
		expect(Object.values(next.owners)).toEqual([A]);
		const other = machine(listing(snapshot(disk)), { ...savedSettings });
		expect(ids(await other.boards.open(B)), "a path the file does not name claims nothing").toEqual([]);
		expect(other.owners).toEqual({});
	});

	it("a first stroke that reached the disk only as a hide's carrier, its owners row lost to the kill, is claimed again on open", async () => {
		const m = machine(disk, {});
		const savedSettings = { ...m.owners };
		await m.boards.open(A);
		m.boards.commit(A, [ink("first")]);
		const id = Object.keys(m.owners)[0]!;
		m.pages.flushDispatch();
		const left = listing(snapshot(disk));
		expect({ live: left.files.has(file(id)), carrier: left.files.has(`${file(id)}.flush`) }).toEqual({ live: false, carrier: true });
		const next = machine(left, { ...savedSettings });
		expect(ids(await next.boards.open(A))).toEqual(["first"]);
		expect(next.owners).toEqual({ [id]: A });
	});

	it("an id a merge retired is not claimed again on a device whose settings came after the merge while its ink folder still lists the file: a stroke erased since stays erased", async () => {
		seed(disk, K, [ink("one")]);
		seed(disk, Z, [ink("two")]);
		const zFile = disk.files.get(file(Z))!;
		const m = machine(disk, { [K]: A, [Z]: A });
		expect(ids(await m.boards.open(A))).toEqual(["one", "two"]);
		expect({ owners: m.owners, live: disk.files.has(file(Z)) }, "the merge retired Z").toEqual({ owners: { [K]: A }, live: false });
		m.boards.commit(A, m.boards.strokes(A).filter((s) => s.id !== "two"), ["two"]);
		await m.boards.flush(A);
		const other = listing(snapshot(disk));
		other.externalWrite(file(Z), zFile);
		const next = machine(other, { ...m.owners }, "fresh", { ...m.released });
		expect(ids(await next.boards.open(A)), "A on the second device").toEqual(["one"]);
		expect(next.owners, "the claims there").toEqual({ [K]: A });
	});

	it("a retired id's mark stays once its ink folder no longer lists the file: a folder that lists the file again later still does not claim it", async () => {
		seed(disk, K, [ink("one")]);
		seed(disk, Z, [ink("two")]);
		const zFile = disk.files.get(file(Z))!;
		const m = machine(disk, { [K]: A, [Z]: A });
		expect(ids(await m.boards.open(A))).toEqual(["one", "two"]);
		m.boards.commit(A, m.boards.strokes(A).filter((s) => s.id !== "two"), ["two"]);
		await m.boards.flush(A);
		const again = machine(listing(snapshot(disk)), { ...m.owners }, "fresh", { ...m.released });
		expect(ids(await again.boards.open(A)), "A after the restart").toEqual(["one"]);
		expect(again.released, "the marks after a listing without Z's file").toEqual({ [Z]: true });
		const other = listing(snapshot(disk));
		other.externalWrite(file(Z), zFile);
		const next = machine(other, { ...again.owners }, "fresh", { ...again.released });
		expect(ids(await next.boards.open(A)), "A once Z's file is listed again").toEqual(["one"]);
		expect({ owners: next.owners, released: next.released }, "the claims and marks there").toEqual({ owners: { [K]: A }, released: { [Z]: true } });
	});
});

describe("a board renamed outside Obsidian keeps its ink", () => {
	const SIZE = 412;
	const C = "Copy.canvas";

	async function inkedAtA() {
		const m = machine(listing(disk), {});
		m.paths.delete(B);
		const made = Date.now();
		m.mtimes.set(A, made);
		await m.boards.open(A);
		m.boards.commit(A, [ink("first")]);
		await m.boards.flush(A);
		const id = Object.keys(m.owners)[0]!;
		m.boards.close(A);
		await vi.advanceTimersByTimeAsync(1_000);
		return { ...m, id, made, stat: { mtime: made, size: SIZE } };
	}

	function appear(m: Awaited<ReturnType<typeof inkedAtA>>, path: string, stat: { mtime: number; size: number }) {
		m.paths.add(path);
		m.mtimes.set(path, stat.mtime);
		m.boards.created(path, stat);
	}

	async function renamedOutside() {
		const m = await inkedAtA();
		m.paths.delete(A);
		m.boards.deleted(A, m.stat);
		appear(m, B, m.stat);
		await vi.advanceTimersByTimeAsync(10_000);
		return m;
	}

	it("R1: after the grace the renamed board opens with its ink, nothing is in the ink trash, no claim is let go, and a restart opens the same", async () => {
		const m = await renamedOutside();
		expect({ live: disk.files.has(file(m.id)), trash: trash(disk).length, owners: m.owners, released: m.released, deleted: m.deleted })
			.toEqual({ live: true, trash: 0, owners: { [m.id]: B }, released: {}, deleted: {} });
		expect(ids(await m.boards.open(B)), "the renamed board").toEqual(["first"]);
		await m.boards.flush(B);
		expect(JSON.parse(disk.files.get(file(m.id))!).boardPaths, "the ink file names the new path once the board has been open").toEqual([B]);
		expect(ids(await machine(listing(snapshot(disk)), { ...m.owners }, "cold", { ...m.released }).boards.open(B)), "after a restart").toEqual(["first"]);
	});

	it("R2t (renamed back, found by time and size): a card added on the renamed board, then renamed back outside Obsidian: the ink is back at the first name", async () => {
		const m = await renamedOutside();
		expect(ids(await m.boards.open(B)), "the renamed board").toEqual(["first"]);
		await m.boards.flush(B);
		m.boards.close(B);
		expect(JSON.parse(disk.files.get(file(m.id))!).boardPaths, "premise: the ink file names B").toEqual([B]);
		await vi.advanceTimersByTimeAsync(5_000);
		const changed = { mtime: Date.now(), size: SIZE + 57 };
		m.mtimes.set(B, changed.mtime);
		m.paths.delete(B);
		m.boards.deleted(B, changed);
		appear(m, A, changed);
		await vi.advanceTimersByTimeAsync(11_000);
		expect(ids(await m.boards.open(A)), "the board back at its first name").toEqual(["first"]);
		expect({ live: disk.files.has(file(m.id)), trash: trash(disk).length, owners: m.owners, released: m.released })
			.toEqual({ live: true, trash: 0, owners: { [m.id]: A }, released: {} });
	});

	it("R2f (renamed back, found by the ink file): the renamed board, never opened, is renamed back outside Obsidian by a tool that writes a new file time: the ink file still names the first name, so the ink is back there", async () => {
		const m = await renamedOutside();
		expect(JSON.parse(disk.files.get(file(m.id))!).boardPaths, "premise: the ink file still names A").toEqual([A]);
		await vi.advanceTimersByTimeAsync(5_000);
		m.paths.delete(B);
		m.boards.deleted(B, m.stat);
		appear(m, A, { mtime: Date.now(), size: SIZE });
		await vi.advanceTimersByTimeAsync(11_000);
		expect(ids(await m.boards.open(A)), "the board back at its first name").toEqual(["first"]);
		expect({ live: disk.files.has(file(m.id)), trash: trash(disk).length, owners: m.owners, released: m.released })
			.toEqual({ live: true, trash: 0, owners: { [m.id]: A }, released: {} });
	});

	it("R3: the create comes 11 s after the delete, past the grace: the board takes the deleted id back and its open brings the ink out of the ink trash; the release mark stops neither", async () => {
		const m = await inkedAtA();
		m.paths.delete(A);
		const deletedAt = Date.now();
		m.boards.deleted(A, m.stat);
		await vi.advanceTimersByTimeAsync(11_000);
		expect({ trash: trash(disk).length, owners: m.owners, released: m.released, deleted: m.deleted }, "premise: the grace end sent the ink to the ink trash and kept the delete")
			.toEqual({ trash: 1, owners: {}, released: { [m.id]: true }, deleted: { [m.id]: { path: A, deletedAt, mtime: m.made, size: SIZE } } });
		appear(m, B, m.stat);
		expect({ owners: m.owners, deleted: m.deleted }, "the create").toEqual({ owners: { [m.id]: B }, deleted: {} });
		expect(ids(await m.boards.open(B)), "the renamed board").toEqual(["first"]);
		expect(disk.files.has(file(m.id)), "the ink file is back in the ink folder").toBe(true);
		expect(ids(await machine(listing(snapshot(disk)), { ...m.owners }, "cold", { ...m.released }).boards.open(B)), "after a restart, the release mark still set").toEqual(["first"]);
	});

	it("R4: on another device a synced rename comes as a delete and a create with a new file time; the ink file there already names the new path, so the board keeps its ink", async () => {
		seed(disk, K, [ink("first")], B);
		const m = machine(disk, { [K]: A });
		m.paths.delete(A);
		m.boards.deleted(A, { mtime: 1_000, size: SIZE });
		m.mtimes.set(B, Date.now());
		m.boards.created(B, { mtime: Date.now(), size: SIZE });
		await vi.advanceTimersByTimeAsync(10_000);
		expect({ owners: m.owners, live: disk.files.has(file(K)), trash: trash(disk).length, released: m.released })
			.toEqual({ owners: { [K]: B }, live: true, trash: 0, released: {} });
		expect(ids(await m.boards.open(B)), "the renamed board").toEqual(["first"]);
	});

	it("N1 (pins today's outcome, kept on purpose): a blank board made at a deleted board's path 2 s after the delete is the same board to the store: it shows the deleted board's ink, and nothing goes to the ink trash", async () => {
		const m = await inkedAtA();
		m.paths.delete(A);
		m.boards.deleted(A, m.stat);
		await vi.advanceTimersByTimeAsync(2_000);
		appear(m, A, { mtime: Date.now(), size: 2 });
		await vi.advanceTimersByTimeAsync(10_000);
		expect(ids(await m.boards.open(A)), "the board at the path").toEqual(["first"]);
		expect({ trash: trash(disk).length, owners: m.owners }).toEqual({ trash: 0, owners: { [m.id]: A } });
	});

	it("C1 control: a real delete still sends the ink to the ink trash at the grace end and lets its claim go; the kept delete has the deleted file's time and size", async () => {
		const m = await inkedAtA();
		m.paths.delete(A);
		const deletedAt = Date.now();
		m.boards.deleted(A, m.stat);
		await vi.advanceTimersByTimeAsync(10_000);
		expect({ live: disk.files.has(file(m.id)), trash: trash(disk).length, owners: m.owners, released: m.released, deleted: m.deleted })
			.toEqual({ live: false, trash: 1, owners: {}, released: { [m.id]: true }, deleted: { [m.id]: { path: A, deletedAt, mtime: m.made, size: SIZE } } });
	});

	it("C2 control: a new blank board made at another path in the grace, with its own time and size, does not take the deleted board's ink", async () => {
		const m = await inkedAtA();
		m.paths.delete(A);
		const deletedAt = Date.now();
		m.boards.deleted(A, m.stat);
		appear(m, B, { mtime: Date.now(), size: 2 });
		await vi.advanceTimersByTimeAsync(10_000);
		expect({ trash: trash(disk).length, owners: m.owners, released: m.released, deleted: m.deleted })
			.toEqual({ trash: 1, owners: {}, released: { [m.id]: true }, deleted: { [m.id]: { path: A, deletedAt, mtime: m.made, size: SIZE } } });
		expect(ids(await m.boards.open(B)), "the new board").toEqual([]);
	});

	it("C3 two-match tie: two boards made in the grace, both with the deleted file's time and size: neither takes the ink, nothing goes to the ink trash, the file stays in the ink folder and the delete is kept, so a restore at the path takes the ink back", async () => {
		const m = await inkedAtA();
		m.paths.delete(A);
		const deletedAt = Date.now();
		m.boards.deleted(A, m.stat);
		appear(m, B, m.stat);
		appear(m, C, m.stat);
		await vi.advanceTimersByTimeAsync(10_000);
		const kept = { [m.id]: { path: A, deletedAt, mtime: m.made, size: SIZE } };
		expect({ live: disk.files.has(file(m.id)), trash: trash(disk).length, owners: m.owners, released: m.released, deleted: m.deleted })
			.toEqual({ live: true, trash: 0, owners: {}, released: { [m.id]: true }, deleted: kept });
		expect([ids(await m.boards.open(B)), ids(await m.boards.open(C))], "B and C").toEqual([[], []]);
		expect(m.deleted, "the delete is still kept after the opens").toEqual(kept);
		m.paths.add(A);
		m.mtimes.set(A, m.made);
		m.boards.created(A);
		expect(ids(await m.boards.open(A)), "the board restored at A").toEqual(["first"]);
		expect({ owners: m.owners, deleted: m.deleted, trash: trash(disk).length }).toEqual({ owners: { [m.id]: A }, deleted: {}, trash: 0 });
	});

	it("T2 (a tie with an older delete): a board renamed outside Obsidian whose time and size match a board deleted on purpose before does not take that board's ink, and its own ink is not sent to the ink trash", async () => {
		const m = await inkedAtA();
		const X = "Old.canvas";
		m.paths.add(X);
		m.mtimes.set(X, m.made);
		await m.boards.open(X);
		m.boards.commit(X, [ink("old", 60)]);
		await m.boards.flush(X);
		m.boards.close(X);
		const xId = Object.keys(m.owners).find((x) => x !== m.id)!;
		m.paths.delete(X);
		m.boards.deleted(X, m.stat);
		await vi.advanceTimersByTimeAsync(11_000);
		expect({ trash: trash(disk).length, kept: Object.keys(m.deleted) }, "premise: X's ink is in the ink trash, its delete kept").toEqual({ trash: 1, kept: [xId] });
		m.paths.delete(A);
		m.boards.deleted(A, m.stat);
		appear(m, B, m.stat);
		expect(m.owners, "the create takes nothing").toEqual({ [m.id]: A });
		await vi.advanceTimersByTimeAsync(10_000);
		expect(ids(await m.boards.open(B)), "the renamed board").toEqual(["first"]);
		expect({ trash: trash(disk).length, live: disk.files.has(file(m.id)), owners: m.owners, kept: Object.keys(m.deleted) })
			.toEqual({ trash: 1, live: true, owners: { [m.id]: B }, kept: [xId] });
	});

	it("D3 (drawn in the grace): a board renamed outside Obsidian and drawn on inside the grace keeps both inks: the old ink joins it at the grace end and nothing goes to the ink trash", async () => {
		const m = await inkedAtA();
		m.paths.delete(A);
		m.boards.deleted(A, m.stat);
		appear(m, B, m.stat);
		await vi.advanceTimersByTimeAsync(3_000);
		expect(ids(await m.boards.open(B)), "B opened in the grace").toEqual([]);
		m.boards.commit(B, [ink("new", 40)]);
		await m.boards.flush(B);
		m.boards.close(B);
		await vi.advanceTimersByTimeAsync(7_000);
		expect({ trash: trash(disk).length, live: disk.files.has(file(m.id)), owners: Object.values(m.owners), released: m.released })
			.toEqual({ trash: 0, live: true, owners: [B, B], released: {} });
		expect(ids(await m.boards.open(B)), "B reopened").toEqual(["first", "new"]);
		m.boards.close(B);
		expect(await cold(disk, m.owners, B), "after a restart").toEqual(["first", "new"]);
	});

	it("S4 (a stale name in the ink file): a board renamed inside Obsidian while closed still names its old path in its ink file; a board made at that old path long before the delete does not take its ink when it is deleted on purpose", async () => {
		const m = await inkedAtA();
		m.paths.delete(A);
		m.paths.add(B);
		m.mtimes.set(B, m.made);
		m.boards.renamed(A, B);
		appear(m, A, { mtime: Date.now(), size: 2 });
		await vi.advanceTimersByTimeAsync(60_000);
		expect(JSON.parse(disk.files.get(file(m.id))!).boardPaths, "premise: the ink file names the old path").toEqual([A]);
		m.paths.delete(B);
		m.boards.deleted(B, m.stat);
		await vi.advanceTimersByTimeAsync(10_000);
		expect({ trash: trash(disk).length, owners: m.owners }).toEqual({ trash: 1, owners: {} });
		expect(ids(await m.boards.open(A)), "the board made at the old name").toEqual([]);
	});

	it("O6 (a pane open at the grace end): a pane open on the renamed board shows the ink that joins it, and a stroke drawn there after is kept, with no lock and no notice", async () => {
		const m = await inkedAtA();
		m.paths.delete(A);
		m.boards.deleted(A, m.stat);
		appear(m, B, m.stat);
		await vi.advanceTimersByTimeAsync(3_000);
		expect(ids(await m.boards.open(B)), "B opened in the grace").toEqual([]);
		const told: string[] = [];
		m.boards.onCommitted((p) => void told.push(p));
		await vi.advanceTimersByTimeAsync(7_000);
		expect({ shown: ids(m.boards.strokes(B)), told }, "the pane after the grace end").toEqual({ shown: ["first"], told: [B] });
		m.boards.began(B);
		m.boards.commit(B, [...m.boards.strokes(B), ink("after", 40)]);
		expect({ shown: ids(m.boards.strokes(B)), locked: m.boards.locked(B), notices: m.notices }).toEqual({ shown: ["after", "first"], locked: false, notices: [] });
		await m.boards.flush(B);
		m.boards.close(B);
		expect({ trash: trash(disk).length, owners: m.owners }).toEqual({ trash: 0, owners: { [m.id]: B } });
		expect(await cold(disk, m.owners, B), "after a restart").toEqual(["after", "first"]);
	});

	it("O6b (a pane open at the grace end, drawn on in the grace): the pane shows the old ink beside its own, and a stroke drawn there after is kept, with no lock and no notice", async () => {
		const m = await inkedAtA();
		m.paths.delete(A);
		m.boards.deleted(A, m.stat);
		appear(m, B, m.stat);
		await vi.advanceTimersByTimeAsync(3_000);
		expect(ids(await m.boards.open(B)), "B opened in the grace").toEqual([]);
		m.boards.commit(B, [ink("new", 40)]);
		await vi.advanceTimersByTimeAsync(7_000);
		expect(ids(m.boards.strokes(B)), "the pane after the grace end").toEqual(["first", "new"]);
		m.boards.began(B);
		m.boards.commit(B, [...m.boards.strokes(B), ink("after", 70)]);
		expect({ locked: m.boards.locked(B), notices: m.notices }).toEqual({ locked: false, notices: [] });
		await m.boards.flush(B);
		m.boards.close(B);
		expect({ trash: trash(disk).length, live: disk.files.has(file(m.id)) }).toEqual({ trash: 0, live: true });
		expect(await cold(disk, m.owners, B), "after a restart").toEqual(["after", "first", "new"]);
	});

	it("C4 control: two deleted boards kept with one time and size: a board created past the grace takes neither", async () => {
		const m = await inkedAtA();
		m.paths.add(B);
		await m.boards.open(B);
		m.boards.commit(B, [ink("second")]);
		await m.boards.flush(B);
		m.boards.close(B);
		const [one, two] = [m.id, Object.keys(m.owners).find((x) => x !== m.id)!];
		m.paths.delete(A);
		m.boards.deleted(A, m.stat);
		await vi.advanceTimersByTimeAsync(1_000);
		m.paths.delete(B);
		m.boards.deleted(B, m.stat);
		await vi.advanceTimersByTimeAsync(10_000);
		expect({ trash: trash(disk).length, kept: Object.fromEntries(Object.entries(m.deleted).map(([x, e]) => [x, [e.path, e.mtime, e.size]])) }, "premise: both went to the ink trash, each kept with one time and size")
			.toEqual({ trash: 2, kept: { [one]: [A, m.made, SIZE], [two]: [B, m.made, SIZE] } });
		appear(m, C, m.stat);
		expect({ owners: m.owners, kept: Object.keys(m.deleted).sort() }, "the create").toEqual({ owners: {}, kept: [one, two].sort() });
		expect(ids(await m.boards.open(C)), "the new board").toEqual([]);
	});
});
