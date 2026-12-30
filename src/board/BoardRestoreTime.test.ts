import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeAdapter } from "../persistence/FakeAdapter";
import { newPageWriter, PageStore } from "../persistence/PageStore";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { emptyPage, serializePage } from "../model/PageData";
import type { BoardDeleted } from "../settings/SettingsModel";
import { BoardStore, boardTrashHolds, boardTrashPaths, type BoardFileStat, type BoardStoreHost } from "./BoardStore";

const F = ".handwriting";
const T = `${F}/trash`;
const A = "Plans.canvas";
const file = (id: string): string => `${F}/${id}.json`;

function ink(id: string, x = 20): InkStroke {
	const points = [{ x, y: 15, pressure: 0.5, t: 0 }, { x: x + 8, y: 23, pressure: 0.75, t: 16 }];
	return { id, points, bbox: computeBBox(points, 2), tool: "pen" as const, color: "#123456", width: 2, createdAt: 101 } as InkStroke;
}
const ids = (strokes: readonly { id: string }[] = []): string[] => strokes.map((s) => s.id);
const boardBytes = (id: string, names: string[]): string =>
	serializePage({ ...emptyPage(id), surface: "canvas-board", boardPaths: [A], strokes: names.map((n) => ink(n, 30)) });

class Disk extends FakeAdapter {
	constructor() {
		super();
		this.dirs.add(F);
		this.dirs.add(T);
		this.refuseRenameOntoFile = true;
	}
	async list(folder: string): Promise<{ files: string[]; folders: string[] }> {
		if (!(await this.exists(folder))) throw Object.assign(new Error(`ENOENT ${folder}`), { code: "ENOENT" });
		return {
			files: [...this.files.keys()].filter((p) => p.slice(0, p.lastIndexOf("/")) === folder),
			folders: [...this.dirs].filter((p) => p.slice(0, p.lastIndexOf("/")) === folder),
		};
	}
}

type State = { owners: Record<string, string>; released: Record<string, true>; deleted: Record<string, BoardDeleted> };
let made = 0;

function boards(d: Disk, state: State, files: Map<string, BoardFileStat>, extra: Partial<BoardStoreHost> = {}): BoardStore {
	const pages = new PageStore({ vault: { adapter: d } } as never, F, () => Date.now());
	const writer = newPageWriter("board");
	const dirs = (): string[] => pages.searchFolders().map((f) => pages.trashDirIn(f));
	const host = {
		owners: () => state.owners,
		released: () => state.released,
		deleted: () => state.deleted,
		saveOwners: () => undefined,
		newId: () => `local${++made}.board`,
		fileTime: (p: string) => files.get(p)?.mtime ?? null,
		fileStat: (p: string) => files.get(p) ?? null,
		exists: (p: string) => files.has(p),
		trashHolds: (list: readonly string[]) => boardTrashHolds(d as never, dirs(), list),
		inTrash: { paths: (id: string) => boardTrashPaths(d as never, dirs(), id), read: (p: string) => d.read(p) },
		listIds: (cut: Set<string>) => pages.listIds("", cut),
		load: (id: string) => pages.load(id),
		schedule: (id: string, data: never) => pages.schedule(id, data, writer),
		saveNow: (id: string, data: never) => pages.saveNow(id, data, writer),
		landed: (p: never) => pages.hasLanded(p),
		remove: (id: string) => pages.remove(id),
		setTimer: (fn: () => void, ms: number) => window.setTimeout(fn, ms),
		clearTimer: (h: number) => window.clearTimeout(h),
		notice: () => undefined,
		...extra,
	};
	return new BoardStore(host as unknown as BoardStoreHost);
}

async function deletedBoard(stat: BoardFileStat, extra: Partial<BoardStoreHost> = {}) {
	const state: State = { owners: {}, released: {}, deleted: {} };
	const d = new Disk();
	const files = new Map([[A, stat]]);
	const app = boards(d, state, files, extra);
	expect(await app.open(A)).toEqual([]);
	app.began(A);
	app.commit(A, [ink("original", 10)]);
	await app.flush(A);
	app.close(A);
	const id = Object.keys(state.owners)[0]!;
	files.delete(A);
	app.deleted(A, stat);
	await vi.advanceTimersByTimeAsync(11000);
	expect(d.files.has(file(id))).toBe(false);
	return { d, state, files, app, id };
}

async function coldOpen(d: Disk, state: State, files: Map<string, BoardFileStat>): Promise<string[]> {
	return ids(await boards(d, state, files).open(A)).sort();
}

const trashed = (d: Disk): string[] => [...d.files.keys()].filter((p) => p.startsWith(`${T}/`));

beforeEach(() => {
	vi.stubGlobal("window", globalThis);
	vi.useFakeTimers();
	vi.setSystemTime(1797818400000);
	made = 0;
});
afterEach(() => {
	vi.clearAllTimers();
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

const precise: BoardFileStat = { mtime: 1797818397456, size: 901 };
const rounded: BoardFileStat = { mtime: 1797818397000, size: 901 };

describe("a deleted board restored with its .canvas time off", () => {
	it("control: restored with the exact time, the board shows its ink", async () => {
		const { files, app } = await deletedBoard(precise);
		files.set(A, precise);
		app.created(A, precise);
		expect(ids(await app.open(A))).toEqual(["original"]);
	});

	it("restored with the same file's time in whole seconds (older than the delete), the board shows its ink, after a restart too", async () => {
		const { d, files, app, state, id } = await deletedBoard(precise);
		expect(state.deleted[id]).toMatchObject({ path: A, mtime: precise.mtime, size: precise.size });
		files.set(A, rounded);
		app.created(A, rounded);
		expect(ids(await app.open(A)), "the restored board's own ink").toEqual(["original"]);
		app.close(A);
		expect({ owners: state.owners, deleted: state.deleted }).toEqual({ owners: { [id]: A }, deleted: {} });
		expect(await coldOpen(d, state, files)).toEqual(["original"]);
	});

	it("another device's entry for the same delete, with that device's time for the file, still lets this device's restore take the ink", async () => {
		const { files, app, state, id } = await deletedBoard(precise);
		state.deleted[id] = { ...state.deleted[id]!, mtime: rounded.mtime, deletedAt: state.deleted[id]!.deletedAt + 4000 };
		files.set(A, precise);
		app.created(A, precise);
		expect(ids(await app.open(A)), "the restored board's own ink").toEqual(["original"]);
	});

	it("a host that cannot read the ink trash: the create of a board with no ink, older than the delete, claims the one delete at its path", async () => {
		const { files, app, state, id } = await deletedBoard(precise, { inTrash: undefined });
		files.set(A, rounded);
		app.created(A, rounded);
		expect({ owners: state.owners, deleted: state.deleted }, "claimed at the create").toEqual({ owners: { [id]: A }, deleted: {} });
		expect(ids(await app.open(A))).toEqual(["original"]);
	});

	it("an inked board at the path with a differing time does not take the entry", async () => {
		const { d, files, app, state, id } = await deletedBoard(precise);
		const own = "0b6f1d2e-0000-4000-8000-00000000e001.board";
		d.externalWrite(file(own), boardBytes(own, ["b-line"]));
		state.owners[own] = A;
		files.set(A, rounded);
		app.created(A, rounded);
		expect(ids(await app.open(A))).toEqual(["b-line"]);
		app.close(A);
		expect(state.owners).toEqual({ [own]: A });
		expect(Object.keys(state.deleted)).toEqual([id]);
		expect(trashed(d)).toHaveLength(1);
		expect(await coldOpen(d, state, files)).toEqual(["b-line"]);
	});

	it("two deletes at the path: a restore whose time fits neither takes neither", async () => {
		const { d, files, app, state, id } = await deletedBoard(precise);
		const second = "0b6f1d2e-0000-4000-8000-00000000e002.board";
		d.externalWrite(`${T}/${second}-1797818405000.json`, boardBytes(second, ["second"]));
		state.deleted[second] = { path: A, deletedAt: state.deleted[id]!.deletedAt + 60000, mtime: precise.mtime + 30000, size: 640 };
		files.set(A, rounded);
		app.created(A, rounded);
		expect(ids(await app.open(A))).toEqual([]);
		app.close(A);
		expect(state.owners).toEqual({});
		expect(Object.keys(state.deleted).sort()).toEqual([id, second].sort());
		expect(await coldOpen(d, state, files)).toEqual([]);
	});

	it("an older board with no ink, renamed onto the path with the deleted file's size, opens blank, after a restart too; the entry stays", async () => {
		const { d, files, app, state, id } = await deletedBoard(precise);
		const spare = "Draft.canvas";
		const older: BoardFileStat = { mtime: precise.mtime - 60000, size: precise.size };
		files.set(spare, older);
		app.created(spare, older);
		files.delete(spare);
		files.set(A, older);
		app.renamed(spare, A);
		expect(ids(await app.open(A))).toEqual([]);
		app.close(A);
		expect(state.owners).toEqual({});
		expect(Object.keys(state.deleted)).toEqual([id]);
		expect(await coldOpen(d, state, files)).toEqual([]);
	});

	it("control: a new board made at the path after the delete opens blank", async () => {
		const { files, app, state, id } = await deletedBoard(precise);
		const fresh: BoardFileStat = { mtime: Date.now(), size: precise.size };
		files.set(A, fresh);
		app.created(A, fresh);
		expect(ids(await app.open(A))).toEqual([]);
		expect(Object.keys(state.deleted)).toEqual([id]);
	});
});

describe("another board with no ink, older than the delete, that comes to the path in a way the store cannot tell from a restore", () => {
	const other: BoardFileStat = { mtime: precise.mtime - 60000, size: 640 };

	it("a board with another size, created at the path (renamed outside Obsidian, or synced in), opens blank, saved and reopened; the ink stays in the ink trash", async () => {
		const { d, files, app, state, id } = await deletedBoard(precise);
		files.set(A, other);
		app.created(A, other);
		expect(ids(await app.open(A))).toEqual([]);
		app.close(A);
		expect(ids(await app.open(A)), "reopened").toEqual([]);
		app.close(A);
		expect(state.owners).toEqual({});
		expect(Object.keys(state.deleted)).toEqual([id]);
		expect(trashed(d)).toHaveLength(1);
		expect(await coldOpen(d, state, files)).toEqual([]);
	});

	it("a host that cannot read the ink trash: a board with another size claims nothing at the create", async () => {
		const { files, app, state, id } = await deletedBoard(precise, { inTrash: undefined });
		files.set(A, other);
		app.created(A, other);
		expect(state.owners).toEqual({});
		expect(Object.keys(state.deleted)).toEqual([id]);
		expect(ids(await app.open(A))).toEqual([]);
	});

	for (const known of ["no size", "its own size"] as const) {
		it(`a file renamed to .canvas, created with no stat (${known} known at the open), takes nothing`, async () => {
			const { d, files, app, state, id } = await deletedBoard(precise);
			files.set(A, other);
			const session = known === "no size" ? boards(d, state, files, { fileStat: () => null }) : app;
			session.created(A);
			expect(ids(await session.open(A))).toEqual([]);
			session.close(A);
			expect(state.owners).toEqual({});
			expect(Object.keys(state.deleted)).toEqual([id]);
			expect(trashed(d)).toHaveLength(1);
		});
	}
});

describe("another board that holds only ink: its .canvas has the deleted file's size, so only its time tells it apart", () => {
	const blank: BoardFileStat = { mtime: precise.mtime - 60000, size: precise.size };

	it("a board of the same size, 60 s older, created at the path (renamed outside Obsidian, or synced in), opens blank, saved and reopened; the ink stays in the ink trash", async () => {
		const { d, files, app, state, id } = await deletedBoard(precise);
		files.set(A, blank);
		app.created(A, blank);
		expect(ids(await app.open(A))).toEqual([]);
		app.close(A);
		expect(ids(await app.open(A)), "reopened").toEqual([]);
		app.close(A);
		expect(state.owners).toEqual({});
		expect(Object.keys(state.deleted)).toEqual([id]);
		expect(trashed(d)).toHaveLength(1);
		expect(await coldOpen(d, state, files)).toEqual([]);
	});

	it("a line drawn on that board is its own, saved and reopened; the deleted board's ink stays in the ink trash", async () => {
		const { d, files, app, state, id } = await deletedBoard(precise);
		files.set(A, blank);
		app.created(A, blank);
		expect(ids(await app.open(A))).toEqual([]);
		app.began(A);
		app.commit(A, [ink("draft-line", 50)]);
		await app.flush(A);
		app.close(A);
		expect(Object.keys(state.deleted)).toEqual([id]);
		expect(trashed(d)).toHaveLength(1);
		expect(await coldOpen(d, state, files)).toEqual(["draft-line"]);
	});

	it("a host that cannot read the ink trash: a board of the same size, 60 s older, claims nothing at the create", async () => {
		const { files, app, state, id } = await deletedBoard(precise, { inTrash: undefined });
		files.set(A, blank);
		app.created(A, blank);
		expect(state.owners).toEqual({});
		expect(Object.keys(state.deleted)).toEqual([id]);
		expect(ids(await app.open(A))).toEqual([]);
	});

	it("a board of the same size created with no stat, 60 s older at the open, takes nothing", async () => {
		const { d, files, app, state, id } = await deletedBoard(precise);
		files.set(A, blank);
		app.created(A);
		expect(ids(await app.open(A))).toEqual([]);
		app.close(A);
		expect(state.owners).toEqual({});
		expect(Object.keys(state.deleted)).toEqual([id]);
		expect(trashed(d)).toHaveLength(1);
	});

	for (const [side, sign] of [["earlier", -1], ["later", 1]] as const) {
		it(`the same size, 1999 ms ${side} than the deleted file: the board takes the ink, after a restart too`, async () => {
			const { d, files, app, state, id } = await deletedBoard(precise);
			const near: BoardFileStat = { mtime: precise.mtime + sign * 1999, size: precise.size };
			expect(near.mtime, "older than the delete").toBeLessThan(state.deleted[id]!.deletedAt);
			files.set(A, near);
			app.created(A, near);
			expect(ids(await app.open(A))).toEqual(["original"]);
			app.close(A);
			expect({ owners: state.owners, deleted: state.deleted }).toEqual({ owners: { [id]: A }, deleted: {} });
			expect(await coldOpen(d, state, files)).toEqual(["original"]);
		});

		it(`the same size, 2000 ms ${side} than the deleted file: the board takes nothing, saved and reopened`, async () => {
			const { d, files, app, state, id } = await deletedBoard(precise);
			const far: BoardFileStat = { mtime: precise.mtime + sign * 2000, size: precise.size };
			expect(far.mtime, "older than the delete").toBeLessThan(state.deleted[id]!.deletedAt);
			files.set(A, far);
			app.created(A, far);
			expect(ids(await app.open(A))).toEqual([]);
			app.close(A);
			expect(ids(await app.open(A)), "reopened").toEqual([]);
			app.close(A);
			expect(state.owners).toEqual({});
			expect(Object.keys(state.deleted)).toEqual([id]);
			expect(trashed(d)).toHaveLength(1);
			expect(await coldOpen(d, state, files)).toEqual([]);
		});

		it(`a host that cannot read the ink trash: 1999 ms ${side} claims the delete at the create, 2000 ms ${side} claims nothing`, async () => {
			const near = await deletedBoard(precise, { inTrash: undefined });
			const at1999: BoardFileStat = { mtime: precise.mtime + sign * 1999, size: precise.size };
			near.files.set(A, at1999);
			near.app.created(A, at1999);
			expect({ owners: near.state.owners, deleted: near.state.deleted }, "1999 ms").toEqual({ owners: { [near.id]: A }, deleted: {} });
			made = 0;
			const far = await deletedBoard(precise, { inTrash: undefined });
			const at2000: BoardFileStat = { mtime: precise.mtime + sign * 2000, size: precise.size };
			far.files.set(A, at2000);
			far.app.created(A, at2000);
			expect(far.state.owners, "2000 ms").toEqual({});
			expect(Object.keys(far.state.deleted), "2000 ms").toEqual([far.id]);
			expect(ids(await far.app.open(A)), "2000 ms").toEqual([]);
		});
	}
});

describe("the grace end's gap between the claim going and the entry being written", () => {
	it("settings saved while the moved file is read back hold the claim or the entry", async () => {
		const state: State = { owners: {}, released: {}, deleted: {} };
		let seen: State | null = null;
		let disk: Disk | null = null;
		const extra: Partial<BoardStoreHost> = {
			inTrash: {
				paths: (id: string) => boardTrashPaths(disk as never, [T], id),
				read: async (p: string) => {
					seen ??= structuredClone(state);
					return disk!.read(p);
				},
			},
		};
		const d = new Disk();
		disk = d;
		const files = new Map([[A, precise]]);
		const app = boards(d, state, files, extra);
		await app.open(A);
		app.began(A);
		app.commit(A, [ink("original", 10)]);
		await app.flush(A);
		app.close(A);
		const id = Object.keys(state.owners)[0]!;
		files.delete(A);
		app.deleted(A, precise);
		await vi.advanceTimersByTimeAsync(11000);
		expect(state.deleted[id], "the entry is written in the end").toBeTruthy();
		expect(state.deleted[id]!.ink, "with the stamp of the moved file").toBeTruthy();
		expect(seen, "the read-back ran").not.toBeNull();
		const snap = seen as unknown as State;
		files.set(A, precise);
		const cold = ids(await boards(d, structuredClone(snap), files).open(A));
		expect({ claim: snap.owners[id] ?? null, entry: snap.deleted[id] ?? null, cold }).toMatchObject({ cold: ["original"] });
	});

	it("a board restored and opened while the moved file is read back shows its ink, and a line drawn then is kept with it", async () => {
		const state: State = { owners: {}, released: {}, deleted: {} };
		let disk: Disk | null = null;
		let app: BoardStore | null = null;
		let opened: Promise<InkStroke[]> | null = null;
		const files = new Map([[A, precise]]);
		const extra: Partial<BoardStoreHost> = {
			inTrash: {
				paths: (id: string) => boardTrashPaths(disk as never, [T], id),
				read: async (p: string) => {
					if (!opened && !files.has(A)) {
						files.set(A, precise);
						app!.created(A, precise);
						opened = app!.open(A);
						await opened;
					}
					return disk!.read(p);
				},
			},
		};
		const d = new Disk();
		disk = d;
		app = boards(d, state, files, extra);
		await app.open(A);
		app.began(A);
		app.commit(A, [ink("original", 10)]);
		await app.flush(A);
		app.close(A);
		const id = Object.keys(state.owners)[0]!;
		files.delete(A);
		app.deleted(A, precise);
		await vi.advanceTimersByTimeAsync(11000);
		expect(opened, "the restore landed in the read-back").not.toBeNull();
		expect(ids(await opened!), "the restored board's ink").toEqual(["original"]);
		app.began(A);
		app.commit(A, [ink("later", 40)]);
		await app.flush(A);
		app.close(A);
		expect({ owners: state.owners, deleted: state.deleted }).toEqual({ owners: { [id]: A }, deleted: {} });
		expect(await coldOpen(d, state, files)).toEqual(["later", "original"]);
	});
});
