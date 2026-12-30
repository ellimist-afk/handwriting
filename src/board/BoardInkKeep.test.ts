import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeAdapter } from "../persistence/FakeAdapter";
import { newPageWriter, PageStore } from "../persistence/PageStore";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { emptyPage, parsePage, serializePage } from "../model/PageData";
import { findInkLookups } from "../recover/FindInkModal";
import { boardDeletedFrom } from "../settings/PluginSettings";
import type { BoardDeleted } from "../settings/SettingsModel";
import { lookups, requireFind, runFind, type FindInkLookups, type FindInkResult, type FoundRow } from "../../test/recover/findHarness";
import * as boardStore from "./BoardStore";
import { BoardStore, boardTrashHolds, type BoardFileStat, type BoardStoreHost } from "./BoardStore";

const F = ".handwriting";
const T = `${F}/trash`;
const A = "Plans.canvas";
const K = "a.board";
const Z = "z.board";
const file = (id: string): string => `${F}/${id}.json`;
const first: BoardFileStat = { mtime: 1797818397000, size: 901 };

function ink(id: string, x = 20): InkStroke {
	const points = [{ x, y: 15, pressure: 0.5, t: 0 }, { x: x + 8, y: 23, pressure: 0.75, t: 16 }];
	return { id, points, bbox: computeBBox(points, 2), tool: "pen" as const, color: "#123456", width: 2, createdAt: 101 } as InkStroke;
}
const ids = (strokes: readonly { id: string }[] = []): string[] => strokes.map((s) => s.id);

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
const blank = (): State => ({ owners: {}, released: {}, deleted: {} });
let made = 0;
const pagesOn = (d: Disk): PageStore => new PageStore({ vault: { adapter: d } } as never, F, () => Date.now());

type TrashPaths = (adapter: unknown, dirs: readonly string[], id: string) => Promise<string[]>;
const trashPaths = (boardStore as unknown as { boardTrashPaths?: TrashPaths }).boardTrashPaths;

function boards(d: Disk, state: State, files: Map<string, BoardFileStat>, extra: Partial<BoardStoreHost> = {}): BoardStore {
	const pages = pagesOn(d);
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
		...(trashPaths ? { inTrash: { paths: (id: string) => trashPaths(d, dirs(), id), read: (p: string) => d.read(p) } } : {}),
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

async function coldOpen(d: Disk, state: State, files: Map<string, BoardFileStat>): Promise<string[]> {
	return ids(await boards(d, structuredClone(state), files).open(A));
}

function boardBytes(id: string, names: string[]): string {
	return serializePage({ ...emptyPage(id), surface: "canvas-board", boardPaths: [A], strokes: names.map((n, i) => ink(n, 30 + i * 30)) });
}

function look(state: State, files: Map<string, BoardFileStat>): FindInkLookups {
	return { ...lookups(), boardClaimed: (id: string) => state.owners[id] !== undefined && files.has(state.owners[id]!) } as FindInkLookups;
}

async function recoverRows(d: Disk, state: State, files: Map<string, BoardFileStat>): Promise<FindInkResult> {
	return runFind(d as never, [F], look(state, files));
}

function heldBy(d: Disk, rows: readonly FoundRow[]): string[][] {
	return rows.map((r) => ids(parsePage(d.files.get(r.path) ?? "", "fallback").data.strokes));
}

async function erasedBoard() {
	const d = new Disk();
	const state = blank();
	const files = new Map([[A, first]]);
	const app = boards(d, state, files);
	expect(await app.open(A)).toEqual([]);
	app.began(A);
	app.commit(A, [ink("original", 10)]);
	await app.flush(A);
	app.close(A);
	const id = Object.keys(state.owners)[0]!;
	const bytes = d.files.get(file(id));
	expect(bytes).toBeTruthy();
	files.delete(A);
	app.deleted(A, first);
	await vi.advanceTimersByTimeAsync(11000);
	expect(state.deleted[id]?.path).toBe(A);
	expect(d.files.has(file(id))).toBe(false);
	expect([...d.files.values()]).toContain(bytes);
	return { d, state, files, app, id, bytes: bytes! };
}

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

describe("a board that comes back after another board used its name", () => {
	it("control: a board deleted and restored, with no other board at its name, shows its ink", async () => {
		const { d, state, files, app, bytes } = await erasedBoard();
		files.set(A, first);
		app.created(A, first);
		const shown = ids(await app.open(A));
		app.close(A);
		expect([...d.files.values()]).toContain(bytes);
		expect(await coldOpen(d, state, files)).toEqual(shown);
		expect(shown).toEqual(["original"]);
	});

	it("the first of two boards deleted at one name shows its own ink when restored, and the second board's ink is listed in Recover ink", async () => {
		const { d, state, files, app, bytes } = await erasedBoard();
		const next: BoardFileStat = { mtime: Date.now(), size: 1550 };
		files.set(A, next);
		app.created(A, next);
		expect(await app.open(A)).toEqual([]);
		app.began(A);
		app.commit(A, [ink("replacement", 60)]);
		await app.flush(A);
		app.close(A);
		await vi.advanceTimersByTimeAsync(2000);
		files.delete(A);
		app.deleted(A, next);
		await vi.advanceTimersByTimeAsync(11000);
		files.set(A, first);
		app.created(A, first);
		const shown = ids(await app.open(A));
		app.close(A);
		const cold = await coldOpen(d, state, files);
		expect([...d.files.values()]).toContain(bytes);
		expect(cold).toEqual(shown);
		expect(shown).toEqual(["original"]);
		const found = await recoverRows(d, state, files);
		expect(found.ready).toBe(true);
		expect(heldBy(d, found.rows)).toEqual([["replacement"]]);
	});

	it("the second of two boards deleted at one name shows its own ink when restored, and the first board's ink is listed", async () => {
		const { d, state, files, app } = await erasedBoard();
		const next: BoardFileStat = { mtime: Date.now(), size: 1550 };
		files.set(A, next);
		app.created(A, next);
		expect(await app.open(A)).toEqual([]);
		app.began(A);
		app.commit(A, [ink("replacement", 60)]);
		await app.flush(A);
		app.close(A);
		await vi.advanceTimersByTimeAsync(2000);
		files.delete(A);
		app.deleted(A, next);
		await vi.advanceTimersByTimeAsync(11000);
		files.set(A, next);
		app.created(A, next);
		const shown = ids(await app.open(A));
		app.close(A);
		expect(await coldOpen(d, state, files)).toEqual(shown);
		expect(shown).toEqual(["replacement"]);
		expect(heldBy(d, (await recoverRows(d, state, files)).rows)).toEqual([["original"]]);
	});
});

describe("a restored board on a device the ink trash has not reached yet", () => {
	for (const late of [false, true]) {
		it(late ? "the board and the settings arrive before the ink trash: once the trash is there the board reopens with its ink" : "control: the board, the settings and the ink trash arrive together, and the board opens with its ink", async () => {
			const { d, state, files, bytes } = await erasedBoard();
			const receiver = new Disk();
			const deliver = (): void => {
				for (const [p, raw] of d.files) receiver.externalWrite(p, raw);
			};
			if (!late) deliver();
			files.set(A, first);
			const session = boards(receiver, state, files);
			session.listed(A, first);
			session.listingRead();
			const initial = ids(await session.open(A));
			session.close(A);
			if (late) deliver();
			const restarted = boards(receiver, structuredClone(state), files);
			restarted.listed(A, first);
			restarted.listingRead();
			const cold = ids(await restarted.open(A));
			expect(initial).toEqual(late ? [] : ["original"]);
			expect([...receiver.files.values()]).toContain(bytes);
			expect(cold).toEqual(["original"]);
		});
	}

	it("a line drawn on the restored board before the ink trash arrives stays beside the ink that comes back", async () => {
		const { d, state, files } = await erasedBoard();
		const receiver = new Disk();
		files.set(A, first);
		const session = boards(receiver, state, files);
		session.listed(A, first);
		session.listingRead();
		expect(await session.open(A)).toEqual([]);
		session.began(A);
		session.commit(A, [ink("early", 90)]);
		await session.flush(A);
		session.close(A);
		for (const [p, raw] of d.files) receiver.externalWrite(p, raw);
		const again = boards(receiver, structuredClone(state), files);
		expect(ids(await again.open(A)).sort()).toEqual(["early", "original"]);
	});

	it("the ink trash holds only another file of the board's id: the board waits for the ink that was deleted, and shows it once it is there", async () => {
		const { d, state, files, id } = await erasedBoard();
		const receiver = new Disk();
		receiver.externalWrite(`${T}/${id}-1797000000000.json`, serializePage({ ...emptyPage(id), surface: "canvas-board", boardPaths: [A], strokes: [ink("older", 5)] }));
		files.set(A, first);
		const session = boards(receiver, state, files);
		const initial = ids(await session.open(A));
		session.close(A);
		expect(initial).toEqual([]);
		expect(Object.keys(state.deleted)).toEqual([id]);
		for (const [p, raw] of d.files) receiver.externalWrite(p, raw);
		expect(await coldOpen(receiver, state, files)).toEqual(["original"]);
	});
});

describe("a board with ink of its own never takes a deleted board's ink", () => {
	const OTHER = "Other.canvas";

	async function twins() {
		const d = new Disk();
		const state = blank();
		const files = new Map([[A, first], [OTHER, first]]);
		const app = boards(d, state, files);
		for (const [path, name] of [[A, "a-line"], [OTHER, "b-line"]] as const) {
			expect(await app.open(path)).toEqual([]);
			app.began(path);
			app.commit(path, [ink(name, 10)]);
			await app.flush(path);
			app.close(path);
		}
		const idA = Object.keys(state.owners).find((id) => state.owners[id] === A)!;
		const idB = Object.keys(state.owners).find((id) => state.owners[id] === OTHER)!;
		files.delete(A);
		app.deleted(A, first);
		await vi.advanceTimersByTimeAsync(11000);
		expect(state.deleted[idA]).toMatchObject({ path: A, mtime: first.mtime, size: first.size });
		expect(d.files.has(file(idA))).toBe(false);
		return { d, state, files, app, idA, idB };
	}

	async function onlyItsOwn(t: Awaited<ReturnType<typeof twins>>) {
		const shown = ids(await t.app.open(A));
		t.app.close(A);
		expect(shown).toEqual(["b-line"]);
		expect(await coldOpen(t.d, t.state, t.files)).toEqual(["b-line"]);
		expect(t.state.owners).toEqual({ [t.idB]: A });
		expect(Object.keys(t.state.deleted)).toEqual([t.idA]);
		expect(heldBy(t.d, (await recoverRows(t.d, t.state, t.files)).rows)).toEqual([["a-line"]]);
	}

	it("the other board, renamed onto the deleted board's name, shows only its own ink; the deleted ink stays in the ink trash and Recover ink lists it", async () => {
		const t = await twins();
		t.files.delete(OTHER);
		t.files.set(A, first);
		t.app.renamed(OTHER, A);
		await onlyItsOwn(t);
	});

	it("the same when the other board is renamed outside Obsidian and the store finds it at the deleted board's name by its time and size", async () => {
		const t = await twins();
		t.files.delete(OTHER);
		t.app.deleted(OTHER, first);
		t.files.set(A, first);
		t.app.created(A, first);
		await vi.advanceTimersByTimeAsync(11000);
		expect(t.state.owners[t.idB]).toBe(A);
		await onlyItsOwn(t);
	});
});

describe("a restored board whose ink trash holds another file of its id", () => {
	const older = 1797000000000;
	const newer = 1797900000000;
	const otherBytes = (id: string): string => serializePage({ ...emptyPage(id), surface: "canvas-board", boardPaths: [A], strokes: [ink("other", 5)] });

	for (const named of [older, newer]) {
		for (const late of [true, false]) {
			const control = named === older && !late;
			const which = named === older ? "the other file is older" : "the other file has the newer name";
			const when = late ? "the deleted ink reaches the ink trash after the board arrives" : "both files are in the ink trash when the board arrives";
			it(`${control ? "control: " : ""}${which}, ${when}: the board shows the deleted ink and never the other file's`, async () => {
				const { d, state, files, id } = await erasedBoard();
				const receiver = new Disk();
				const deliver = (): void => {
					for (const [p, raw] of d.files) receiver.externalWrite(p, raw);
				};
				receiver.externalWrite(`${T}/${id}-${named}.json`, otherBytes(id));
				if (!late) deliver();
				files.set(A, first);
				const session = boards(receiver, state, files);
				session.created(A, first);
				const initial = ids(await session.open(A));
				session.close(A);
				if (late) deliver();
				const again = ids(await session.open(A));
				session.close(A);
				expect(initial).toEqual(late ? [] : ["original"]);
				expect(again).toEqual(["original"]);
				expect(await coldOpen(receiver, state, files)).toEqual(["original"]);
				expect(state.deleted).toEqual({});
				expect([...receiver.files.values()]).toContain(otherBytes(id));
			});
		}
	}

	for (const other of [false, true]) {
		it(`${other ? "" : "control: "}a board renamed outside Obsidian whose create comes past the grace${other ? ", with a file of its id with a newer name in the ink trash," : ""} shows the deleted ink at its new name, after a restart too`, async () => {
			const { d, state, files, id } = await erasedBoard();
			const moved = "Moved.canvas";
			if (other) d.externalWrite(`${T}/${id}-${newer}.json`, otherBytes(id));
			files.set(moved, first);
			const app = boards(d, state, files);
			app.created(moved, first);
			const copy = new Disk();
			for (const [p, raw] of d.files) copy.externalWrite(p, raw);
			const cold = ids(await boards(copy, structuredClone(state), files).open(moved));
			expect(ids(await app.open(moved))).toEqual(["original"]);
			expect(cold).toEqual(["original"]);
		});
	}
});

describe("a board with ink under two ids, joined at its open", () => {
	for (const race of [false, true]) {
		it(race ? "a line that reaches the second file as that file goes to the ink trash is on the board at the next open" : "control: the two files' lines are on the board, once each", async () => {
			const d = new Disk();
			const state = blank();
			const files = new Map([[A, first]]);
			state.owners = { [K]: A, [Z]: A };
			d.externalWrite(file(K), boardBytes(K, ["local"]));
			d.externalWrite(file(Z), boardBytes(Z, ["remote"]));
			const rename = d.rename.bind(d);
			let writes = 0;
			const incoming = boardBytes(Z, ["remote", "postscript"]);
			d.rename = async (source, target) => {
				if (race && !writes && source === file(Z) && target.startsWith(`${T}/`)) {
					writes++;
					d.externalWrite(source, incoming);
				}
				await rename(source, target);
			};
			const app = boards(d, state, files);
			const initial = ids(await app.open(A));
			app.close(A);
			const saves = d.log.filter((l) => l.startsWith("rename ") && l.endsWith(` -> ${file(K)}`)).length;
			expect(saves).toBe(race ? 2 : 1);
			const cold = await coldOpen(d, state, files);
			const wanted = (race ? ["local", "remote", "postscript"] : ["local", "remote"]).sort();
			expect(writes).toBe(Number(race));
			expect([...cold].sort()).toEqual(wanted);
			expect([...initial].sort()).toEqual(wanted);
			const live = [...d.files.keys()].filter((p) => p.startsWith(`${F}/`) && !p.startsWith(`${T}/`) && p.endsWith(".board.json"));
			expect(live).toEqual([file(K)]);
			expect(ids(parsePage(d.files.get(file(K))!, K).data.strokes).sort()).toEqual(wanted);
		});
	}

	it("a line that reaches the second file after it was read, just before the store is asked to move it, is on the board", async () => {
		const d = new Disk();
		const state = blank();
		const files = new Map([[A, first]]);
		state.owners = { [K]: A, [Z]: A };
		d.externalWrite(file(K), boardBytes(K, ["local"]));
		d.externalWrite(file(Z), boardBytes(Z, ["remote"]));
		const pages = pagesOn(d);
		let writes = 0;
		const app = boards(d, state, files, {
			remove: async (id) => {
				if (id === Z && !writes) {
					writes++;
					d.externalWrite(file(Z), boardBytes(Z, ["remote", "postscript"]));
				}
				return pages.remove(id);
			},
		});
		await app.open(A);
		app.close(A);
		expect(writes).toBe(1);
		expect((await coldOpen(d, state, files)).sort()).toEqual(["local", "postscript", "remote"]);
	});
});

describe("a blank board that borrows a deleted board's name", () => {
	for (const back of [true, false]) {
		it(back ? "a blank board renamed onto the name and back: the restored board reopens with its ink" : "control: the blank board is renamed to another name and back, and the restored board opens with its ink", async () => {
			const { d, state, files, app, bytes } = await erasedBoard();
			const spare = "Draft.canvas";
			const temp = back ? A : "Notes.canvas";
			const different: BoardFileStat = { mtime: Date.now(), size: 1920 };
			files.set(spare, different);
			app.created(spare, different);
			const rename = (a: string, b: string): void => {
				files.delete(a);
				files.set(b, different);
				app.renamed(a, b);
			};
			rename(spare, temp);
			rename(temp, spare);
			files.set(A, first);
			app.created(A, first);
			const initial = ids(await app.open(A));
			app.close(A);
			const cold = await coldOpen(d, state, files);
			expect([...d.files.values()]).toContain(bytes);
			expect(initial).toEqual(["original"]);
			expect(cold).toEqual(["original"]);
		});
	}

	it("an older blank board renamed onto the name and left there opens blank: it is not the deleted board, whose ink stays listed", async () => {
		const { d, state, files, app, id } = await erasedBoard();
		const spare = "Draft.canvas";
		const older: BoardFileStat = { mtime: first.mtime - 60000, size: 1920 };
		files.set(spare, older);
		app.created(spare, older);
		files.delete(spare);
		files.set(A, older);
		app.renamed(spare, A);
		const shown = ids(await app.open(A));
		app.close(A);
		expect(shown).toEqual([]);
		expect(await coldOpen(d, state, files)).toEqual([]);
		expect(Object.keys(state.deleted)).toEqual([id]);
		expect(heldBy(d, (await recoverRows(d, state, files)).rows)).toEqual([["original"]]);
	});
});

describe("Recover ink lists board ink in the ink trash that no board claims", () => {
	it("an unclaimed board ink file in the ink trash is a row, with the board's name and its count; one a standing board claims is not", async () => {
		const d = new Disk();
		const lost = "0b6f1d2e-0000-4000-8000-00000000d001.board";
		const kept = "0b6f1d2e-0000-4000-8000-00000000d002.board";
		const lostPath = `${T}/${lost}-1797818390000.json`;
		const keptPath = `${T}/${kept}-1797818391000.json`;
		d.externalWrite(lostPath, serializePage({ ...emptyPage(lost), surface: "canvas-board", boardPaths: ["Folder/Sketch.canvas"], strokes: [ink("gone", 10)] }));
		d.externalWrite(keptPath, serializePage({ ...emptyPage(kept), surface: "canvas-board", boardPaths: [A], strokes: [ink("held", 10)] }));
		const state = blank();
		state.owners = { [kept]: A };
		const files = new Map([[A, first]]);
		const found = await recoverRows(d, state, files);
		expect(found.ready).toBe(true);
		expect(found.rows.map((r) => r.path)).toEqual([lostPath]);
		const row = found.rows[0]!;
		const mod = await requireFind();
		expect({ where: row.where, kind: row.kind, pageId: row.pageId, strokes: row.strokes, readable: row.readable, canPutBack: row.canPutBack, date: row.date })
			.toEqual({ where: "trash", kind: "trash", pageId: lost, strokes: 1, readable: true, canPutBack: false, date: 1797818390000 });
		expect(mod.rowName(row)).toBe("Sketch.canvas");
		expect(mod.rowLine(row)).toBe("1 stroke");
		expect(mod.rowReason(row)).toBeNull();
		files.delete(A);
		expect((await recoverRows(d, state, files)).rows.map((r) => r.path).sort()).toEqual([keptPath, lostPath].sort());
	});

	it("the plugin's own lookups say a board ink id is claimed only while its owners row names a board that stands", () => {
		const standing = new Set([A]);
		const plugin = {
			pageIdWatchReady: false,
			settings: { boardOwners: { "held.board": A, "gone.board": "Old.canvas" } },
			store: {},
			app: { loadLocalStorage: () => null, vault: { getAbstractFileByPath: (p: string) => (standing.has(p) ? { path: p } : null) } },
		};
		const claimed = findInkLookups(plugin as never).boardClaimed;
		expect(claimed).toBeTypeOf("function");
		expect(["held.board", "gone.board", "never.board", "constructor"].map((id) => claimed?.(id))).toEqual([true, false, false, false]);
	});

	it("a deleted board's note of its ink file's stamp, and its mark that another board stood at the path, come back from the settings file", () => {
		const read = boardDeletedFrom({
			"a.board": { path: A, deletedAt: 5, mtime: 3, size: 901, ink: "1a2b3c:44", reused: true },
			"b.board": { path: A, deletedAt: 6, ink: "", reused: "yes" },
			"c.board": { path: A, deletedAt: 7, ink: 12 },
		});
		expect(read).toEqual({
			"a.board": { path: A, deletedAt: 5, mtime: 3, size: 901, ink: "1a2b3c:44", reused: true },
			"b.board": { path: A, deletedAt: 6 },
			"c.board": { path: A, deletedAt: 7 },
		});
	});

	it("control: a board's live ink file, and an empty board ink file in the ink trash, are no rows", async () => {
		const d = new Disk();
		const live = "0b6f1d2e-0000-4000-8000-00000000d003.board";
		const empty = "0b6f1d2e-0000-4000-8000-00000000d004.board";
		d.externalWrite(file(live), serializePage({ ...emptyPage(live), surface: "canvas-board", boardPaths: [A], strokes: [ink("live", 10)] }));
		d.externalWrite(`${T}/${empty}-1797818390000.json`, serializePage({ ...emptyPage(empty), surface: "canvas-board", boardPaths: [A], strokes: [] }));
		expect((await recoverRows(d, blank(), new Map([[A, first]]))).rows).toEqual([]);
	});
});
