import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { transformSync } from "esbuild";
import { TFile } from "obsidian";
import HandwritingPlugin from "../main";
import mainSource from "../main.ts?raw";
import { isNotePageId } from "../export/AutoSvgCopyHost";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { emptyPage, newPageId } from "../model/PageData";
import { boardDeletedFrom } from "../settings/PluginSettings";
import type { BoardDeleted } from "../settings/SettingsModel";
import { installFakeWindow } from "../../test/routerHarness";
import { newBoardInkId } from "./BoardId";
import { BoardStore, type BoardRead, type BoardStoreHost } from "./BoardStore";

type Loose = Record<string, unknown>;
type Call = (...a: unknown[]) => unknown;

let undoWindow: () => void = () => undefined;
beforeAll(() => {
	undoWindow = installFakeWindow();
});
afterAll(() => undoWindow());

function bare(fields: Loose): Loose {
	const plugin = Object.create(HandwritingPlugin.prototype) as Loose;
	Object.assign(plugin, fields);
	return plugin;
}

function file(path: string): TFile {
	const f = Object.create(TFile.prototype) as TFile;
	const extension = path.slice(path.lastIndexOf(".") + 1);
	Object.assign(f, { path, extension, name: path.slice(path.lastIndexOf("/") + 1) });
	return f;
}

function boardInk(id: string, path: string, stroke: string): BoardRead {
	const points = [{ x: 12, y: -4, pressure: 0.5, t: 0 }, { x: 19, y: 3, pressure: 0.75, t: 17 }];
	const strokes: InkStroke[] = [{ id: stroke, points, tool: "pen", width: 2, color: "#123456", createdAt: 100, bbox: computeBBox(points, 2) }];
	return { data: { ...emptyPage(id), surface: "canvas-board", boardPaths: [path], strokes } };
}

describe("canvas boards in the plugin: start", () => {
	it("starts the board ink, and matches the board leaves on layout changes and file opens", () => {
		const events: string[] = [];
		const plugin = bare({
			settings: { boardOwners: {} },
			saveSettings: async () => undefined,
			store: {},
			registerEvent: () => undefined,
			app: {
				workspace: {
					on: (name: string) => (events.push(name), { name }),
					onLayoutReady: (fn: () => void) => fn(),
					getLeavesOfType: () => [],
					setActiveLeaf: () => undefined,
				},
				vault: { on: (name: string) => (events.push(`vault:${name}`), { name }), getAbstractFileByPath: () => null },
			},
		});
		(plugin.startBoardInk as Call | undefined)?.call(plugin);
		expect({ boards: !!plugin.boards, boardStore: !!plugin.boardStore }, "the board ink did not start").toEqual({ boards: true, boardStore: true });
		expect(events, "the board leaves are not matched on a layout change or a file open").toEqual(expect.arrayContaining(["layout-change", "file-open"]));
		expect(events, "a .canvas rename or create does not reach the board store").toEqual(expect.arrayContaining(["vault:rename", "vault:create"]));
	});

	it("a focus change between panes reaches the boards: the plugin tells them which leaf has the focus now", () => {
		const heard = new Map<string, Call>();
		const plugin = bare({
			settings: { boardOwners: {} },
			saveSettings: async () => undefined,
			store: {},
			registerEvent: () => undefined,
			app: {
				workspace: {
					on: (name: string, fn: Call) => (heard.set(name, fn), { name }),
					onLayoutReady: () => undefined,
					getLeavesOfType: () => [],
					setActiveLeaf: () => undefined,
				},
				vault: { on: (name: string) => ({ name }), getAbstractFileByPath: () => null },
			},
		});
		(plugin.startBoardInk as Call | undefined)?.call(plugin);
		const told: unknown[] = [];
		(plugin.boards as { leafActive: Call }).leafActive = (leaf) => void told.push(leaf);
		const leaf = { view: {} };
		heard.get("active-leaf-change")?.(leaf);
		expect(told, "the boards never hear that the focus moved, so the pane that lost it keeps its eraser ring").toEqual([leaf]);
	});

	it("with the settings file unread at launch, a board opens locked: its first stroke makes no id, saves no settings and writes no ink", async () => {
		let saves = 0;
		let writes = 0;
		const plugin = bare({
			settings: { boardOwners: {} },
			settingsReadFailed: true,
			saveSettingsNow: () => void saves++,
			store: { schedule: () => void writes++, saveNow: async () => void writes++, load: async () => null },
			registerEvent: () => undefined,
			app: {
				workspace: { on: (name: string) => ({ name }), onLayoutReady: () => undefined, getLeavesOfType: () => [], setActiveLeaf: () => undefined },
				vault: { on: (name: string) => ({ name }), getAbstractFileByPath: () => null },
			},
		});
		(plugin.startBoardInk as Call | undefined)?.call(plugin);
		const store = plugin.boardStore as BoardStore;
		expect(await store.open("B.canvas")).toEqual([]);
		store.commit("B.canvas", [{ id: "s1", points: [] } as unknown as InkStroke]);
		expect(store.locked("B.canvas"), "the board is not locked").toBe(true);
		expect((plugin.settings as { boardOwners: Record<string, string> }).boardOwners, "an id was made").toEqual({});
		expect({ saves, writes }, "settings saved or ink written").toEqual({ saves: 0, writes: 0 });
	});

	it("a board in a pop-out window takes its pixel ratio and its frames from that window, and a cancel reaches it there", () => {
		const plugin = bare({
			settings: { boardOwners: {} },
			saveSettings: async () => undefined,
			store: {},
			registerEvent: () => undefined,
			app: {
				workspace: { on: (name: string) => ({ name }), onLayoutReady: () => undefined, getLeavesOfType: () => [], setActiveLeaf: () => undefined },
				vault: { on: (name: string) => ({ name }), getAbstractFileByPath: () => null },
			},
		});
		(plugin.startBoardInk as Call | undefined)?.call(plugin);
		const host = (plugin.boards as { host: { dpr: Call; frame: Call; cancelFrame: Call } }).host;
		const asked: Array<() => void> = [];
		const cancelled: number[] = [];
		const popWin = {
			devicePixelRatio: 2,
			requestAnimationFrame: (fn: () => void) => asked.push(fn) + 40,
			cancelAnimationFrame: (h: number) => void cancelled.push(h),
		};
		const board = { canvasEl: { ownerDocument: { win: popWin } } };
		expect(host.dpr(board), "the pop-out's pixel ratio").toBe(2);
		let ran = 0;
		host.frame(() => void ran++, board);
		expect(asked.length, "the frame was asked of another window").toBe(1);
		asked[0]?.();
		expect(ran).toBe(1);
		const second = host.frame(() => void ran++, board);
		host.cancelFrame(second);
		expect(cancelled, "the cancel did not reach the pop-out's own frame").toEqual([42]);
	});
});

describe("canvas boards in the plugin: quit and unload", () => {
	it("quit ends every board's stroke before the writes are dispatched", () => {
		const order: string[] = [];
		const plugin = bare({
			store: { flushDispatch: () => void order.push("dispatch"), hasAnyQueuedWrite: () => false },
			flushSettings: async () => undefined,
			pdfStore: { settle: async () => undefined, parkedInk: () => false },
			boards: { finishStrokes: () => void order.push("boards") },
		});
		(plugin.flushOnQuit as Call).call(plugin, { add: () => undefined });
		expect(order, "a board stroke on the glass at quit never reached the store").toEqual(["boards", "dispatch"]);
	});

	async function quitInGrace(lists: boolean): Promise<void> {
		const owners: Record<string, string> = { "a.board": "b/A.canvas", "b.board": "b/B.canvas" };
		const vault = new Set(["b/A.canvas", "b/B.canvas"]);
		const files: Record<string, BoardRead> = { "a.board": boardInk("a.board", "b/A.canvas", "a1"), "b.board": boardInk("b.board", "b/B.canvas", "b1") };
		const trashed: string[] = [];
		const released: Record<string, true> = {};
		let saved: Record<string, string> = { ...owners };
		let savedReleased: Record<string, true> = { ...released };
		const save = (): void => void ((saved = { ...owners }), (savedReleased = { ...released }));
		const host: BoardStoreHost = {
			owners: () => owners,
			released: () => released,
			saveOwners: save,
			newId: () => "n.board",
			load: async (id) => files[id] ?? null,
			schedule: () => undefined,
			saveNow: async () => undefined,
			landed: () => true,
			remove: async (id) => (trashed.push(id), true),
			exists: (path) => vault.has(path),
			setTimer: () => 0,
			clearTimer: () => undefined,
			notice: () => undefined,
			...(lists ? { listIds: async () => Object.keys(files) } : {}),
		};
		const plugin = bare({
			app: { workspace: { layoutReady: true } },
			settings: { boardOwners: owners, boardReleased: released },
			boardStore: new BoardStore(host),
			persistSettings: async () => save(),
			store: { flushDispatch: () => undefined, hasAnyQueuedWrite: () => false },
			pdfStore: { parkedInk: () => false },
			boards: { finishStrokes: () => undefined },
		});
		vault.delete("b/A.canvas");
		await (plugin.onFileDeleted as Call).call(plugin, file("b/A.canvas"));
		vault.delete("b/B.canvas");
		vault.add("b/A.canvas");
		(plugin.onBoardRenamed as Call).call(plugin, file("b/A.canvas"), "b/B.canvas");
		expect(saved, "premise: both claims on A's path are saved").toEqual({ "a.board": "b/A.canvas", "b.board": "b/A.canvas" });
		const tasks: Array<() => Promise<unknown>> = [];
		(plugin.flushOnQuit as Call).call(plugin, { add: (fn: () => Promise<unknown>) => void tasks.push(fn) });
		expect(tasks.length, "the owners' save is not a quit task").toBe(1);
		await Promise.all(tasks.map((fn) => fn()));
		expect(trashed, "nothing goes to the ink trash at quit").toEqual([]);
		expect(saved, "the saved claims").toEqual({ "b.board": "b/A.canvas" });
		const next = { ...saved };
		const nextReleased = { ...savedReleased };
		const rebuilt = new BoardStore({ ...host, owners: () => next, released: () => nextReleased });
		expect((await rebuilt.open("b/A.canvas")).map((s) => s.id), "A's path after the rebuild").toEqual(["b1"]);
	}

	it("A deleted, B renamed onto A's path, quit in the grace: the owners are saved in a quit task with one claim on A's path, B's, nothing goes to the ink trash, and a rebuilt store opens B's ink there", () =>
		quitInGrace(false));

	it("the same with a host that lists its ink folder: a rebuilt store opens B's ink only at A's path", () => quitInGrace(true));

	function device(raw: unknown, files: Record<string, BoardRead>, vault: Set<string>) {
		const settingsFrom = (HandwritingPlugin.prototype as unknown as { settingsFrom: Call }).settingsFrom;
		let written: string | null = null;
		const plugin = bare({
			store: {
				load: async (id: string) => files[id] ?? null,
				listIds: async () => Object.keys(files),
				schedule: () => undefined,
				saveNow: async () => undefined,
				hasLanded: () => true,
				remove: async () => true,
				flushDispatch: () => undefined,
				hasAnyQueuedWrite: () => false,
			},
			pdfStore: { settle: async () => undefined, parkedInk: () => false },
			registerEvent: () => undefined,
			app: {
				workspace: { layoutReady: true, on: (name: string) => ({ name }), onLayoutReady: () => undefined, getLeavesOfType: () => [], setActiveLeaf: () => undefined },
				vault: { on: (name: string) => ({ name }), getAbstractFileByPath: (path: string) => (vault.has(path) ? file(path) : null) },
			},
		});
		plugin.settings = settingsFrom.call(plugin, raw);
		plugin.persistSettings = async () => void (written = JSON.stringify(plugin.settings));
		plugin.saveSettingsNow = () => void (written = JSON.stringify(plugin.settings));
		(plugin.startBoardInk as Call).call(plugin);
		return { plugin, store: plugin.boardStore as BoardStore, written: (): unknown => (written === null ? null : JSON.parse(written)) };
	}

	it("A deleted, B renamed onto A's path, quit in the grace on one device: a second device that reads the saved settings opens B's ink only at A's path", async () => {
		const files: Record<string, BoardRead> = { "a.board": boardInk("a.board", "b/A.canvas", "a1"), "b.board": boardInk("b.board", "b/B.canvas", "b1") };
		const vault = new Set(["b/A.canvas", "b/B.canvas"]);
		const one = device({ boardOwners: { "a.board": "b/A.canvas", "b.board": "b/B.canvas" } }, files, vault);
		vault.delete("b/A.canvas");
		await (one.plugin.onFileDeleted as Call).call(one.plugin, file("b/A.canvas"));
		vault.delete("b/B.canvas");
		vault.add("b/A.canvas");
		(one.plugin.onBoardRenamed as Call).call(one.plugin, file("b/A.canvas"), "b/B.canvas");
		const tasks: Array<() => Promise<unknown>> = [];
		(one.plugin.flushOnQuit as Call).call(one.plugin, { add: (fn: () => Promise<unknown>) => void tasks.push(fn) });
		await Promise.all(tasks.map((fn) => fn()));
		const saved = one.written() as { boardOwners?: unknown } | null;
		expect(saved?.boardOwners, "the saved claims").toEqual({ "b.board": "b/A.canvas" });
		const two = device(saved, files, vault);
		expect((await two.store.open("b/A.canvas")).map((s) => s.id), "A's path on the second device").toEqual(["b1"]);
		expect(two.store.idForPath("b/A.canvas"), "the claim there").toBe("b.board");
	});

	function hideRig(pop: Window) {
		const order: string[] = [];
		const plugin = bare({
			store: { flushDispatch: () => void order.push("dispatch") },
			flushSettings: async () => undefined,
			pdfStore: { settle: async () => undefined },
			boards: {
				finishStrokes: (win?: Window) => void order.push(win === undefined ? "boards in every window" : win === window ? "boards in the main window" : win === pop ? "boards in the pop-out" : "boards in another window"),
			},
		});
		return { plugin, order };
	}

	it("the main window's hide ends the main window's board strokes before the writes are dispatched", () => {
		const pop = { document: {} } as Window;
		const r = hideRig(pop);
		(r.plugin.flushOnHide as Call).call(r.plugin);
		expect(r.order.slice(0, 2), "a board stroke on the glass at hide never reached the store").toEqual(["boards in the main window", "dispatch"]);
	});

	it("a pop-out's hide ends that window's board strokes only, before the writes are dispatched", () => {
		const pop = { document: {} } as Window;
		const r = hideRig(pop);
		(r.plugin.flushOnWindowHide as Call).call(r.plugin, pop);
		expect(r.order, "a pop-out's hide did not end its own board strokes, or ended the main window's too").toEqual(["boards in the pop-out", "dispatch"]);
	});

	it("unload drops the board deletes still waiting and takes every board controller down", () => {
		const classList = { add: () => undefined, remove: () => undefined, contains: () => false, toggle: () => false };
		vi.stubGlobal("document", { body: { classList }, documentElement: { classList }, querySelectorAll: () => [], querySelector: () => null });
		const order: string[] = [];
		const plugin = bare({
			app: { workspace: { iterateAllLeaves: () => undefined } },
			unloaded: false,
			notePaper: null,
			pendingRecycle: new Map(),
			declaimTimers: new Map(),
			pdfStore: { cancelPendingDeletes: () => undefined },
			boards: { unmountAll: () => void order.push("controllers") },
			boardStore: { cancelPendingDeletes: () => void order.push("deletes") },
		});
		try {
			(plugin.onunload as Call).call(plugin);
		} finally {
			vi.unstubAllGlobals();
		}
		expect(order.sort(), "unload left a board delete waiting or a board controller up").toEqual(["controllers", "deletes"]);
	});
});

describe("canvas boards in the plugin: the board's file comes and goes", () => {
	const ready = () => ({ workspace: { layoutReady: true } });

	it("a .canvas delete, rename and create reach the board store; a note's do not", async () => {
		const calls: string[] = [];
		const plugin = bare({
			app: ready(),
			boardStore: {
				deleted: (p: string) => void calls.push(`deleted ${p}`),
				renamed: (a: string, b: string) => void calls.push(`renamed ${a} ${b}`),
				created: (p: string) => void calls.push(`created ${p}`),
			},
		});
		await (plugin.onFileDeleted as Call).call(plugin, file("b/old.canvas"));
		(plugin.onBoardRenamed as Call | undefined)?.call(plugin, file("b/new.canvas"), "b/was.canvas");
		(plugin.onBoardCreated as Call | undefined)?.call(plugin, file("b/old.canvas"));
		(plugin.onBoardRenamed as Call | undefined)?.call(plugin, file("n/new.md"), "n/was.md");
		(plugin.onBoardCreated as Call | undefined)?.call(plugin, file("n/new.md"));
		expect(calls).toEqual(["deleted b/old.canvas", "renamed b/was.canvas b/new.canvas", "created b/old.canvas"]);
	});

	it("a .canvas in any case is a board: its delete, rename, rename out and create reach the board store", async () => {
		const calls: string[] = [];
		const plugin = bare({
			app: ready(),
			boardStore: {
				deleted: (p: string) => void calls.push(`deleted ${p}`),
				renamed: (a: string, b: string) => void calls.push(`renamed ${a} ${b}`),
				created: (p: string) => void calls.push(`created ${p}`),
			},
		});
		await (plugin.onFileDeleted as Call).call(plugin, file("b/Old.Canvas"));
		(plugin.onBoardRenamed as Call).call(plugin, file("b/New.CANVAS"), "b/Was.Canvas");
		(plugin.onBoardRenamed as Call).call(plugin, file("b/plan.md"), "b/Plan.Canvas");
		(plugin.onBoardCreated as Call).call(plugin, file("b/Made.Canvas"));
		expect(calls).toEqual(["deleted b/Old.Canvas", "renamed b/Was.Canvas b/New.CANVAS", "deleted b/Plan.Canvas", "created b/Made.Canvas"]);
	});

	function renameRig(opts: { deleted?: Record<string, BoardDeleted>; layoutReady?: boolean } = {}) {
		const vault = new Set(["b/plan.canvas"]);
		const owners: Record<string, string> = { "ink1.board": "b/plan.canvas" };
		const deleted: Record<string, BoardDeleted> = opts.deleted ?? {};
		const timers = new Map<number, () => void>();
		const trashed: string[] = [];
		let n = 0;
		const host: BoardStoreHost = {
			owners: () => owners,
			deleted: () => deleted,
			saveOwners: () => undefined,
			newId: () => "ink2.board",
			load: async () => null,
			schedule: () => undefined,
			saveNow: async () => undefined,
			landed: () => true,
			remove: async (id) => (trashed.push(id), true),
			exists: (path) => vault.has(path),
			setTimer: (fn) => (timers.set(++n, fn), n),
			clearTimer: (h) => void timers.delete(h),
			notice: () => undefined,
		};
		const store = new BoardStore(host);
		const retiring: Array<Promise<void>> = [];
		const s = store as unknown as { retire(path: string, id: string): Promise<void> };
		const own = s.retire.bind(store);
		s.retire = (path, id) => {
			const work = own(path, id);
			retiring.push(work);
			return work;
		};
		const layoutWaiting: Array<() => void> = [];
		const workspace = { layoutReady: opts.layoutReady ?? true, onLayoutReady: (fn: () => void) => void layoutWaiting.push(fn) };
		const plugin = bare({ boardStore: store, app: { workspace } });
		const rename = (from: string, to: string) => {
			vault.delete(from);
			vault.add(to);
			(plugin.onBoardRenamed as Call).call(plugin, file(to), from);
		};
		const fire = async () => {
			const due = [...timers.values()];
			for (const fn of due) fn();
			timers.clear();
			expect(retiring, "a grace end that ran did not reach the store's own work").toHaveLength(due.length);
			await Promise.all(retiring.splice(0));
		};
		return { owners, deleted, timers, trashed, rename, fire, plugin, vault, workspace };
	}

	it("S1: a .canvas delete and create carry the file's modified time and size to the board store", async () => {
		const calls: unknown[] = [];
		const plugin = bare({
			app: ready(),
			boardStore: {
				deleted: (...a: unknown[]) => void calls.push(["deleted", ...a]),
				created: (...a: unknown[]) => void calls.push(["created", ...a]),
			},
		});
		const stat = { ctime: 5, mtime: 1_700_000_000_000, size: 412 };
		await (plugin.onFileDeleted as Call).call(plugin, Object.assign(file("b/old.canvas"), { stat }));
		(plugin.onBoardCreated as Call).call(plugin, Object.assign(file("b/new.canvas"), { stat }));
		expect(calls).toEqual([
			["deleted", "b/old.canvas", { mtime: 1_700_000_000_000, size: 412 }],
			["created", "b/new.canvas", { mtime: 1_700_000_000_000, size: 412 }],
		]);
	});

	it("S2: a board renamed outside Obsidian, heard as a delete and a create with the file's time and size, keeps its ink at the new path after the grace", async () => {
		const r = renameRig();
		const stat = { ctime: 5, mtime: 1_700_000_000_000, size: 412 };
		r.vault.delete("b/plan.canvas");
		await (r.plugin.onFileDeleted as Call).call(r.plugin, Object.assign(file("b/plan.canvas"), { stat }));
		r.vault.add("b/renamed.canvas");
		(r.plugin.onBoardCreated as Call).call(r.plugin, Object.assign(file("b/renamed.canvas"), { stat }));
		await r.fire();
		expect({ trashed: r.trashed, owners: r.owners }).toEqual({ trashed: [], owners: { "ink1.board": "b/renamed.canvas" } });
	});

	it("L1: the boards Obsidian lists as created while the vault loads take no deleted board's ink, and no grace end finds one of them", async () => {
		const stat = { ctime: 5, mtime: 1_700_000_000_000, size: 412 };
		const r = renameRig({ layoutReady: false, deleted: { "old.board": { path: "b/gone.canvas", deletedAt: 1_000, mtime: stat.mtime, size: stat.size } } });
		r.vault.add("b/copy.canvas");
		(r.plugin.onBoardCreated as Call).call(r.plugin, Object.assign(file("b/plan.canvas"), { stat }));
		(r.plugin.onBoardCreated as Call).call(r.plugin, Object.assign(file("b/copy.canvas"), { stat }));
		expect({ owners: r.owners, kept: Object.keys(r.deleted) }, "after the launch listing").toEqual({ owners: { "ink1.board": "b/plan.canvas" }, kept: ["old.board"] });
		r.workspace.layoutReady = true;
		r.vault.delete("b/plan.canvas");
		await (r.plugin.onFileDeleted as Call).call(r.plugin, Object.assign(file("b/plan.canvas"), { stat }));
		await r.fire();
		expect({ trashed: r.trashed, owners: r.owners }, "after the grace").toEqual({ trashed: ["ink1.board"], owners: {} });
	});

	it("S3: a deleted board's kept time and size come back from the settings file; either one alone, or a bad one, is dropped and the entry kept", () => {
		expect(boardDeletedFrom({
			"a.board": { path: "b/A.canvas", deletedAt: 5, mtime: 7, size: 9 },
			"b.board": { path: "b/B.canvas", deletedAt: 5, mtime: 7 },
			"c.board": { path: "b/C.canvas", deletedAt: 5, mtime: 7, size: -1 },
			"d.board": { path: "b/D.canvas", deletedAt: 5, mtime: "7", size: 9 },
		})).toEqual({
			"a.board": { path: "b/A.canvas", deletedAt: 5, mtime: 7, size: 9 },
			"b.board": { path: "b/B.canvas", deletedAt: 5 },
			"c.board": { path: "b/C.canvas", deletedAt: 5 },
			"d.board": { path: "b/D.canvas", deletedAt: 5 },
		});
	});

	it("a board renamed to another kind of file waits out the delete grace, then its ink goes to the ink trash", async () => {
		const r = renameRig();
		r.rename("b/plan.canvas", "b/plan.md");
		expect(r.timers.size, "a board renamed out of .canvas left no delete waiting").toBe(1);
		await r.fire();
		expect(r.trashed, "the renamed-out board's ink did not go to the ink trash after the grace").toEqual(["ink1.board"]);
	});

	it("a board renamed back to .canvas inside the grace keeps its ink", async () => {
		const r = renameRig();
		r.rename("b/plan.canvas", "b/plan.md");
		expect(r.timers.size, "premise: the rename out left a delete waiting").toBe(1);
		r.rename("b/plan.md", "b/plan.canvas");
		expect(r.timers.size, "the rename back did not call off the waiting delete").toBe(0);
		await r.fire();
		expect(r.trashed, "the board came back and its ink still went to the ink trash").toEqual([]);
		expect(r.owners, "the board that came back lost its ink").toEqual({ "ink1.board": "b/plan.canvas" });
	});
});

describe("canvas boards in the plugin: a board renamed on another device syncs in while Obsidian loads", () => {
	const stat = { ctime: 5, mtime: 1_700_000_000_000, size: 412 };
	const PLAN = "b/plan.canvas", NEW = "b/renamed.canvas", COPY = "b/copy.canvas", OTHER = "b/other.canvas";

	function launchRig(opts: { other?: boolean } = {}) {
		const vault = new Set([PLAN, ...(opts.other ? [OTHER] : [])]);
		const owners: Record<string, string> = { "ink1.board": PLAN, ...(opts.other ? { "ink3.board": OTHER } : {}) };
		const released: Record<string, true> = {};
		const deleted: Record<string, BoardDeleted> = {};
		const files: Record<string, BoardRead> = {
			"ink1.board": boardInk("ink1.board", PLAN, "s1"),
			...(opts.other ? { "ink3.board": boardInk("ink3.board", OTHER, "s3") } : {}),
		};
		const trashed: string[] = [];
		const timers = new Map<number, () => void>();
		let n = 0;
		const host: BoardStoreHost = {
			owners: () => owners,
			released: () => released,
			deleted: () => deleted,
			saveOwners: () => undefined,
			newId: () => "ink2.board",
			load: async (id) => files[id] ?? null,
			schedule: () => undefined,
			saveNow: async () => undefined,
			landed: () => true,
			remove: async (id) => {
				if (!files[id]) return false;
				trashed.push(id);
				delete files[id];
				return true;
			},
			exists: (path) => vault.has(path),
			setTimer: (fn) => (timers.set(++n, fn), n),
			clearTimer: (h) => void timers.delete(h),
			notice: () => undefined,
		};
		const store = new BoardStore(host);
		const retiring: Array<Promise<void>> = [];
		const s = store as unknown as { retire(path: string, id: string): Promise<void> };
		const own = s.retire.bind(store);
		s.retire = (path, id) => {
			const work = own(path, id);
			retiring.push(work);
			return work;
		};
		const layoutWaiting: Array<() => void> = [];
		const workspace = {
			layoutReady: false,
			onLayoutReady: (fn: () => void) => void (workspace.layoutReady ? fn() : layoutWaiting.push(fn)),
		};
		const plugin = bare({ boardStore: store, app: { workspace }, unloaded: false });
		const settle = async () => {
			while (retiring.length > 0) await Promise.all(retiring.splice(0));
		};
		return {
			owners,
			released,
			deleted,
			trashed,
			timers,
			create: (path: string, st: object = stat) => {
				vault.add(path);
				(plugin.onBoardCreated as Call).call(plugin, Object.assign(file(path), { stat: st }));
			},
			remove: async (path: string, st: object = stat) => {
				vault.delete(path);
				await (plugin.onFileDeleted as Call).call(plugin, Object.assign(file(path), { stat: st }));
			},
			graceEnds: async () => {
				const due = [...timers.values()];
				timers.clear();
				for (const fn of due) fn();
				await settle();
			},
			ready: async () => {
				workspace.layoutReady = true;
				for (const fn of layoutWaiting.splice(0)) fn();
				await settle();
			},
			open: async (path: string) => (await store.open(path)).map((x) => x.id),
			cold: async (path: string) => (await new BoardStore({ ...host, owners: () => ({ ...owners }) }).open(path)).map((x) => x.id),
		};
	}

	it("P1: the delete is heard while Obsidian loads and the new path is only listed; the grace ends before the layout is ready: once the list is read the ink is on the board at the new path, nothing went to the ink trash, and a cold restart shows the same", async () => {
		const r = launchRig();
		r.create(PLAN);
		await r.remove(PLAN);
		r.create(NEW);
		await r.graceEnds();
		expect({ trashed: r.trashed, owners: r.owners }, "the grace ended before the list was read").toEqual({ trashed: [], owners: { "ink1.board": PLAN } });
		await r.ready();
		expect({ trashed: r.trashed, owners: r.owners, released: r.released, deleted: r.deleted }, "once the list is read")
			.toEqual({ trashed: [], owners: { "ink1.board": NEW }, released: {}, deleted: {} });
		expect(await r.open(NEW), "the board at the new path").toEqual(["s1"]);
		expect(await r.cold(NEW), "after a cold restart").toEqual(["s1"]);
	});

	it("P1b: the same with the new path listed only after the grace ended, still before the layout is ready", async () => {
		const r = launchRig();
		r.create(PLAN);
		await r.remove(PLAN);
		await r.graceEnds();
		r.create(NEW);
		expect(r.trashed, "before the list was read").toEqual([]);
		await r.ready();
		expect({ trashed: r.trashed, owners: r.owners }).toEqual({ trashed: [], owners: { "ink1.board": NEW } });
		expect(await r.cold(NEW), "after a cold restart").toEqual(["s1"]);
	});

	it("P1t (two boards): two boards listed at new paths with the deleted file's time and size: neither takes the ink, nothing goes to the ink trash, the file stays and the delete is kept with its time and size", async () => {
		const r = launchRig();
		r.create(PLAN);
		const before = Date.now();
		await r.remove(PLAN);
		const after = Date.now();
		r.create(NEW);
		r.create(COPY);
		await r.ready();
		await r.graceEnds();
		const kept = r.deleted["ink1.board"];
		expect({ trashed: r.trashed, owners: r.owners, released: r.released, kept: kept && { ...kept, deletedAt: 0 } })
			.toEqual({ trashed: [], owners: {}, released: { "ink1.board": true }, kept: { path: PLAN, deletedAt: 0, mtime: stat.mtime, size: stat.size } });
		expect(kept!.deletedAt >= before && kept!.deletedAt <= after, "the delete is kept with the time it came").toBe(true);
		expect([await r.open(NEW), await r.open(COPY)], "neither listed board shows the ink").toEqual([[], []]);
	});

	it("P1c control: a real delete heard while Obsidian loads, with no board matching: nothing goes to the ink trash till the list is read, then the ink goes as a delete after the launch sends it", async () => {
		const r = launchRig();
		r.create(PLAN);
		r.create(COPY, { ctime: 5, mtime: stat.mtime + 1, size: stat.size });
		await r.remove(PLAN);
		await r.graceEnds();
		expect({ trashed: r.trashed, owners: r.owners, deleted: r.deleted }, "the grace ended before the list was read")
			.toEqual({ trashed: [], owners: { "ink1.board": PLAN }, deleted: {} });
		await r.ready();
		expect({ trashed: r.trashed, owners: r.owners, released: r.released, kept: Object.keys(r.deleted) })
			.toEqual({ trashed: ["ink1.board"], owners: {}, released: { "ink1.board": true }, kept: ["ink1.board"] });
		expect({ path: r.deleted["ink1.board"]!.path, mtime: r.deleted["ink1.board"]!.mtime, size: r.deleted["ink1.board"]!.size }).toEqual({ path: PLAN, mtime: stat.mtime, size: stat.size });
	});

	it("P1d control: a delete heard once the layout is ready, beside a board listed at the launch with its time and size, sends the ink to the ink trash as before, even while a delete heard in the listing still waits", async () => {
		const r = launchRig({ other: true });
		const otherStat = { ctime: 5, mtime: stat.mtime + 9, size: stat.size + 9 };
		r.create(PLAN);
		r.create(OTHER, otherStat);
		r.create(COPY);
		await r.remove(OTHER, otherStat);
		await r.ready();
		await r.remove(PLAN);
		await r.graceEnds();
		expect({ trashed: [...r.trashed].sort(), owners: r.owners }).toEqual({ trashed: ["ink1.board", "ink3.board"], owners: {} });
		expect(await r.open(COPY), "the listed copy").toEqual([]);
	});
});

describe("canvas boards in the plugin: what a board is not", () => {
	it("a board's ink file is not a note's page, so it gets no note SVG copy", () => {
		expect(isNotePageId(newPageId()), "premise: a note's page id is a note's page").toBe(true);
		expect(isNotePageId(newBoardInkId()), "a board's ink file was taken for a note's page").toBe(false);
	});

	const source = (mainSource as string).replace(/\r\n/g, "\n");
	const SIGNATURE = '\tactiveInkSurface(): { kind: "inline"; overlay: InkOverlayPlugin } | { kind: "pdf"; controller: PdfInkController } | null {';
	const start = source.indexOf(SIGNATURE);
	const block = source.slice(start, source.indexOf("\n\t}", start) + 3);
	const Lifted = new Function(
		"overlayForActiveEditor",
		"View",
		transformSync(`class Lifted { ${block} }\nreturn Lifted;`, { loader: "ts", target: "es2022" }).code
	)(() => ({ an: "overlay" }), class {}) as { prototype: { activeInkSurface(this: unknown): unknown } };

	const on = (path: string) => {
		const f = { path, extension: path.slice(path.lastIndexOf(".") + 1) };
		return { app: { workspace: { getActiveFile: () => f, activeEditor: { editor: {}, file: f } } } };
	};

	it("the ink commands get no surface on a board, even with a card's editor active", () => {
		expect(source.split(SIGNATURE), "the surface method's signature moved").toHaveLength(2);
		expect(Lifted.prototype.activeInkSurface.call(on("n/note.md")), "premise: a note's active editor answers its overlay").toEqual({ kind: "inline", overlay: { an: "overlay" } });
		expect(Lifted.prototype.activeInkSurface.call(on("b/board.canvas")), "a board answered an ink surface").toBeNull();
	});
});
