import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import HandwritingPlugin from "./main";
import { computeBBox } from "./ink/Stroke";
import { emptyPage, parsePage, serializePage } from "./model/PageData";
import { FakeAdapter } from "./persistence/FakeAdapter";
import { PageStore } from "./persistence/PageStore";
import { findInkOffPage } from "./recover/FindInk";
import { ListingAdapter } from "../test/recover/findHarness";

const PATH = "Plans.canvas";
const KEPT = "kept0001.board";
const MINE = "mine0002.board";

async function device() {
	const adapter = new FakeAdapter();
	const p = Object.create(HandwritingPlugin.prototype) as Record<string, any>;
	p.disk = { hideStatusBarOnInkedNotes: false };
	p.writes = 0;
	p.loadData = () => Promise.resolve(JSON.parse(JSON.stringify(p.disk)));
	p.saveData = (d: unknown) => {
		p.writes++;
		p.disk = JSON.parse(JSON.stringify(d));
		return Promise.resolve();
	};
	p.settingsTimer = null;
	p.settingsDirty = false;
	p.settingsWriting = null;
	p.settingsWriteAgain = false;
	p.store = new PageStore({ vault: { adapter } } as never);
	p.pdfStore = { attachHost: () => {}, settle: async () => true, parkedInk: () => false };
	p.app = { workspace: { onLayoutReady: () => {}, iterateAllLeaves: () => {} }, vault: { adapter } };
	p.manifest = { version: "1.4.22", dir: ".obsidian/plugins/handwriting" };
	p.applyPaperTo = () => {};
	p.applyBooxMode = () => {};
	p.refreshHeaderActions = () => {};
	p.applyStatusBarVisibility = () => {};
	p.applyGatedCommandRegistration = () => {};
	p.gatedCommandDefs = new Map();
	await p.loadSettings();
	return p;
}

async function settle() {
	for (let i = 0; i < 50; i++) await Promise.resolve();
}

async function boot(disk: unknown, files: Map<string, string>) {
	const p = await device();
	const adapter: FakeAdapter = p.app.vault.adapter;
	for (const [name, bytes] of files) adapter.externalWrite(name, bytes);
	Object.assign(adapter, { list: async (dir: string) => ({
		files: [...adapter.files.keys()].filter((f) => f.slice(0, f.lastIndexOf("/")) === dir), folders: [],
	}) });
	p.disk = JSON.parse(JSON.stringify(disk));
	await p.loadSettings();
	p.registerEvent = () => {};
	p.app.workspace.on = p.app.vault.on = () => ({});
	p.app.vault.getAbstractFileByPath = (name: string) => (name === PATH ? { path: PATH } : null);
	p.pdfInk = new Map();
	p.pdfIds = new Map();
	p.pollStats = { ticks: 0, hidden: 0, spaced: 0, checks: 0 };
	p.registerInterval = (id: number) => {
		p.pollHandle = id;
	};
	p.startBoardInk();
	const drain = async () => {
		await p.store.flush();
		await p.settingsWriting;
		await settle();
	};
	return { p, adapter, boards: p.boardStore, drain };
}

const stroke = (id: string, x: number) => {
	const points = [{ x, y: 10, pressure: 0.5, t: 0 }, { x: x + 20, y: 40, pressure: 0.75, t: 17 }];
	return { id, tool: "pen" as const, color: "#123456", width: 2, createdAt: 100, points, bbox: computeBBox(points, 4) };
};
const a1 = stroke("a1", 0);
const k1 = stroke("k1", 100);
const S = stroke("S", 200);
const bytes = (id: string, strokes: unknown[]) => serializePage({ ...emptyPage(id), surface: "canvas-board", boardPaths: [PATH], strokes: strokes as never });
const idsOf = (strokes: ReadonlyArray<{ id: string }>): string[] => strokes.map((s) => s.id);

async function whereS(adapter: FakeAdapter): Promise<{ files: string[]; rows: string[] }> {
	const files = [...adapter.files].filter(([, text]) => {
		try {
			return JSON.parse(text)?.strokes?.some?.((s: { id: string }) => s.id === "S") === true;
		} catch {
			return false;
		}
	}).map(([name]) => name);
	const copy = new ListingAdapter();
	copy.dirs.add(".handwriting");
	for (const [name, text] of adapter.files) copy.externalWrite(name, text);
	const hits = await findInkOffPage(copy, [".handwriting"], { censusReady: true, notesFor: () => [], pdfHeadAt: async () => null });
	return { files, rows: hits.rows.map((r) => r.path).filter((p) => files.includes(p)) };
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.stubGlobal("window", globalThis);
	vi.stubGlobal("document", { body: { classList: { add: () => {}, remove: () => {}, toggle: () => {}, contains: () => false } } });
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

type SyncEnd = "retired file deleted by sync" | "retired file kept by sync";

async function retiredWhileOpen(end: SyncEnd) {
	const run = await boot({ boardOwners: { [KEPT]: PATH, [MINE]: PATH } }, new Map([[".handwriting/" + MINE + ".json", bytes(MINE, [a1])]]));
	const { p, adapter, boards } = run;
	expect(idsOf(await boards.open(PATH)), "the board on A before the stroke").toEqual(["a1"]);
	expect(boards.boards.get(PATH)?.id, "premise: A's copy holds its own id").toBe(MINE);
	p.onloadLiveReload();
	boards.began(PATH);
	boards.commit(PATH, [...boards.strokes(PATH), S]);
	await vi.advanceTimersByTimeAsync(5_000);
	await run.drain();
	expect(idsOf(parsePage(adapter.files.get(p.store.path(MINE))!, MINE).data.strokes), "premise: S is in MINE's file").toEqual(["a1", "S"]);
	adapter.externalWrite(p.store.path(KEPT), bytes(KEPT, [k1, a1]));
	if (end === "retired file deleted by sync") {
		adapter.files.delete(p.store.path(MINE));
		adapter.externalWrite(p.store.trashDirIn(".handwriting") + "/" + MINE + "-1700000000000.json", bytes(MINE, [a1]));
	}
	p.disk = { ...p.disk, boardOwners: { [KEPT]: PATH }, boardReleased: { [MINE]: true } };
	await p.onExternalSettingsChange();
	expect(p.settings.boardOwners, "premise: the synced owners on A").toEqual({ [KEPT]: PATH });
	expect(p.settings.boardReleased, "premise: MINE released on A").toEqual({ [MINE]: true });
	await vi.advanceTimersByTimeAsync(60_000);
	await settle();
	expect(idsOf(boards.strokes(PATH)), "premise: S still on A's screen").toContain("S");
	expect(boards.locked(PATH), "premise: the open board did not lock").toBe(false);
	return run;
}

async function coldReopen(run: Awaited<ReturnType<typeof boot>>) {
	clearInterval(run.p.pollHandle);
	const cold = await boot(run.p.disk, run.adapter.files);
	const shown = idsOf(await cold.boards.open(PATH));
	await cold.drain();
	clearInterval(cold.p.pollHandle);
	return { shown, owners: run.p.disk.boardOwners, ...(await whereS(run.adapter)) };
}

describe("an open board whose id another device's merge retired", () => {
	for (const end of ["retired file deleted by sync", "retired file kept by sync"] as const) {
		it(`(${end}) phone hide, then the OS ends the app: S is on the board or in a Find Ink row at the next start`, async () => {
			const run = await retiredWhileOpen(end);
			run.p.flushOnHide();
			await vi.advanceTimersByTimeAsync(2_000);
			await settle();
			const cold = await coldReopen(run);
			console.log("hide", JSON.stringify({ end, ...cold }));
			expect(cold.shown.includes("S") || cold.rows.length > 0, "S is on the board or in a Find Ink row").toBe(true);
		});

		it(`(${end}) desktop quit, the quit's tasks only: S is on the board or in a Find Ink row at the next start`, async () => {
			const run = await retiredWhileOpen(end);
			const tasks: Array<() => Promise<void>> = [];
			run.p.flushOnQuit({ add: (t: () => Promise<void>) => tasks.push(t) });
			const all = Promise.all(tasks.map((t) => t()));
			await vi.advanceTimersByTimeAsync(3_500);
			await all;
			const cold = await coldReopen(run);
			console.log("quit", JSON.stringify({ end, tasks: tasks.length, ...cold }));
			expect(cold.shown.includes("S") || cold.rows.length > 0, "S is on the board or in a Find Ink row").toBe(true);
		});

		it(`control (${end}): the pane is closed before the hide: S is on the board at the next start`, async () => {
			const run = await retiredWhileOpen(end);
			await run.boards.flush(PATH);
			run.boards.close(PATH);
			await run.drain();
			run.p.flushOnHide();
			await vi.advanceTimersByTimeAsync(2_000);
			await settle();
			const cold = await coldReopen(run);
			console.log("closed first", JSON.stringify({ end, ...cold }));
			expect(cold.shown, "S is on the board").toContain("S");
		});

		it(`control (${end}): quit, then unload's board close runs to its end: S is on the board at the next start`, async () => {
			const run = await retiredWhileOpen(end);
			const tasks: Array<() => Promise<void>> = [];
			run.p.flushOnQuit({ add: (t: () => Promise<void>) => tasks.push(t) });
			await Promise.all(tasks.map((t) => t()));
			run.p.boards.unmountAll();
			void run.boards.flush(PATH).catch(() => undefined);
			run.boards.close(PATH);
			await vi.advanceTimersByTimeAsync(5_000);
			await run.drain();
			const cold = await coldReopen(run);
			console.log("unload", JSON.stringify({ end, ...cold }));
			expect(cold.shown, "S is on the board").toContain("S");
		});
	}
});
