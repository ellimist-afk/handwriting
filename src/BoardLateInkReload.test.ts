import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import HandwritingPlugin from "./main";
import { computeBBox } from "./ink/Stroke";
import { emptyPage, parsePage, serializePage } from "./model/PageData";
import { FakeAdapter } from "./persistence/FakeAdapter";
import { PageStore } from "./persistence/PageStore";

const PATH = "Plans.canvas";
const PEER = "theirs01.board";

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
	p.pdfStore = { attachHost: () => {} };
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
	const loads = vi.spyOn(p.store, "load");
	const conflicts: string[] = [];
	p.store.onConflict = (_id: string, keptAs: string) => void conflicts.push(keptAs);
	p.startBoardInk();
	const drain = async () => {
		await p.store.flush();
		await p.settingsWriting;
		await settle();
	};
	return { p, adapter, boards: p.boardStore, loads, conflicts, drain };
}

type Run = Awaited<ReturnType<typeof boot>>;

const stroke = (id: string, color: string, points: Array<{ x: number; y: number; pressure: number; t: number }>) =>
	({ id, tool: "pen" as const, color, width: 2, createdAt: 100, points, bbox: computeBBox(points, 4) });
const known = stroke("known14", "#123456", [{ x: 12, y: -4, pressure: 0.5, t: 0 }, { x: 19, y: 3, pressure: 0.75, t: 17 }]);
const local = stroke("local14", "#ab3210", [{ x: 50, y: 31, pressure: 0.25, t: 0 }, { x: 72, y: 80, pressure: 0.875, t: 21 }]);
const later = stroke("later14", "#0a0b0c", [{ x: 150, y: 31, pressure: 0.25, t: 0 }, { x: 172, y: 80, pressure: 0.875, t: 21 }]);
const peerBytes = (strokes: unknown[], id = PEER) => serializePage({ ...emptyPage(id), surface: "canvas-board", boardPaths: [PATH], strokes: strokes as never });
const idsOf = (strokes: ReadonlyArray<{ id: string }>): string[] => strokes.map((s) => s.id);
const copyId = (run: Run): string | null => run.boards.boards.get(PATH)?.id ?? null;
const poll = async (ms: number) => {
	await vi.advanceTimersByTimeAsync(ms);
	await settle();
};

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

describe("late Plans.canvas ink, its owners row lost on the way, reaches the board while it is open", () => {
	for (const mode of ["no drawing", "new stroke saved", "new stroke queued"] as const) {
		it(`${mode}: the open board shows the late ink after the poll, so does a second pane, and a reopen and a cold start show every stroke once`, async () => {
			const first = await boot({ hideStatusBarOnInkedNotes: false }, new Map());
			const { p, adapter, boards } = first;
			const oldFile = p.store.path(PEER);
			const oldBytes = peerBytes([known]);
			const draw = mode !== "no drawing";
			const expected = draw ? [known, local] : [known];
			const mine = draw ? [local] : [];

			expect(await boards.open(PATH), "the board opened").toEqual([]);
			expect(boards.idForPath(PATH), "premise: no owners row for the board").toBeNull();
			expect(boards.locked(PATH)).toBe(false);
			expect(adapter.files.size, "premise: no ink file yet").toBe(0);
			p.onloadLiveReload();
			if (draw) {
				boards.began(PATH);
				boards.commit(PATH, [local]);
				if (mode === "new stroke saved") {
					await boards.flush(PATH);
					await first.drain();
				}
			}
			const localId = copyId(first);
			expect(boards.strokes(PATH), "the board before the late file").toEqual(mine);
			if (draw) {
				expect(localId, "the stroke's own id").toBeTruthy();
				expect(localId).not.toBe(PEER);
				expect(p.store.hasQueuedWrite(localId), "premise: the stroke's write").toBe(mode === "new stroke queued");
				expect(adapter.files.has(p.store.path(localId)), "premise: the stroke's file").toBe(mode === "new stroke saved");
			}

			adapter.externalWrite(oldFile, oldBytes);
			await poll(60000);
			expect(p.pollStats.checks, "premise: the poll ran").toBeGreaterThan(1);
			expect(p.pollStats.hidden).toBe(0);
			expect(boards.strokes(PATH), "the open board after the poll").toHaveLength(expected.length);
			expect(boards.strokes(PATH), "the open board after the poll").toEqual(expect.arrayContaining(expected));
			expect(first.loads.mock.calls.some((c) => c[0] === PEER), "the late file was read").toBe(true);
			expect(boards.locked(PATH), "the board locked").toBe(false);
			expect(adapter.files.get(oldFile), "the late file's bytes").toBe(oldBytes);
			expect(copyId(first), "the copy's id").toBe(draw ? localId : PEER);
			const second = await boards.open(PATH);
			expect(second, "a second pane").toHaveLength(expected.length);
			expect(second, "a second pane").toEqual(expect.arrayContaining(expected));

			await boards.flush(PATH);
			boards.close(PATH);
			await first.drain();
			expect(boards.strokes(PATH), "one pane left").toHaveLength(expected.length);
			expect(adapter.files.get(oldFile), "the late file's bytes with one pane left").toBe(oldBytes);
			if (draw) {
				const saved = adapter.files.get(p.store.path(localId));
				expect(saved && idsOf(parsePage(saved, localId as string).data.strokes).includes(local.id), "the stroke drawn here is in its own file").toBe(true);
			}
			await boards.flush(PATH);
			boards.close(PATH);
			await first.drain();
			expect(boards.boards.has(PATH), "the copy outlived its last pane").toBe(false);

			const reopened = await boards.open(PATH);
			await first.drain();
			const kept = copyId(first) as string;
			const merged = adapter.files.get(p.store.path(kept));
			expect(boards.locked(PATH), "the reopened board locked").toBe(false);
			expect(reopened, "reopened").toHaveLength(expected.length);
			expect(reopened, "reopened").toEqual(expect.arrayContaining(expected));
			expect(merged && parsePage(merged, kept).data.strokes, "the board's file after the reopen").toEqual(reopened);
			expect(p.disk.boardOwners, "one owners row after the reopen").toEqual({ [kept]: PATH });
			if (!draw) expect(adapter.files.get(oldFile), "a board no stroke was drawn on had its file written").toBe(oldBytes);
			await boards.flush(PATH);
			boards.close(PATH);
			await first.drain();

			const cold = await boot(p.disk, adapter.files);
			const again = await cold.boards.open(PATH);
			await cold.drain();
			expect(copyId(cold), "the cold board's id").toBe(kept);
			expect(again, "after a cold start").toEqual(reopened);
			expect(again, "after a cold start").toHaveLength(expected.length);
			expect(first.conflicts.concat(cold.conflicts), "a file was kept aside as changed outside the session").toEqual([]);
			expect(vi.mocked(console.error).mock.calls.map((c) => c.map(String))).toEqual([]);
			clearInterval(p.pollHandle);
		});
	}
});

describe("one board both devices already share, open here while the other device draws", () => {
	it("the other device's stroke shows after the poll, the stroke drawn here next is written with it, and no file is kept aside", async () => {
		const first = await boot({ boardOwners: { [PEER]: PATH } }, new Map([[".handwriting/" + PEER + ".json", peerBytes([known])]]));
		const { p, adapter, boards } = first;
		const file = p.store.path(PEER);
		expect(idsOf(await boards.open(PATH)), "the board opened").toEqual(["known14"]);
		p.onloadLiveReload();
		const theirs = peerBytes([known, later]);
		adapter.externalWrite(file, theirs);
		await poll(10000);
		expect(idsOf(boards.strokes(PATH)), "the open board after the poll").toEqual(["known14", "later14"]);
		expect(adapter.files.get(file), "taking the file in wrote it").toBe(theirs);
		boards.began(PATH);
		boards.commit(PATH, [...boards.strokes(PATH), local]);
		await first.drain();
		expect(idsOf(parsePage(adapter.files.get(file) as string, PEER).data.strokes), "the file after the stroke drawn here").toEqual(["known14", "later14", "local14"]);
		expect(first.conflicts, "the other device's file was kept aside as a conflict").toEqual([]);
		expect([...adapter.files.keys()], "the ink folder").toEqual([file]);
		expect(p.disk.boardOwners ?? { [PEER]: PATH }, "the owners").toEqual({ [PEER]: PATH });
		clearInterval(p.pollHandle);
	});

	it("a newer build's file arrives at the open board's id: it is not taken in, the board stays open for ink, the stroke drawn next is saved, and the newer file is kept byte for byte beside it", async () => {
		const first = await boot({ boardOwners: { [PEER]: PATH } }, new Map([[".handwriting/" + PEER + ".json", peerBytes([known])]]));
		const { p, adapter, boards } = first;
		const file = p.store.path(PEER);
		expect(idsOf(await boards.open(PATH))).toEqual(["known14"]);
		p.onloadLiveReload();
		const newer = JSON.stringify({ ...(JSON.parse(peerBytes([known, later])) as Record<string, unknown>), schemaVersion: 99 });
		adapter.externalWrite(file, newer);
		await poll(20000);
		expect(idsOf(boards.strokes(PATH)), "the newer build's file was taken in").toEqual(["known14"]);
		expect(boards.locked(PATH), "the board locked").toBe(false);
		expect(adapter.files.get(file), "the newer file's bytes").toBe(newer);
		boards.began(PATH);
		boards.commit(PATH, [...boards.strokes(PATH), local]);
		await first.drain();
		expect(idsOf(parsePage(adapter.files.get(file) as string, PEER).data.strokes), "the stroke drawn here is saved").toEqual(["known14", "local14"]);
		expect([...adapter.files.values()].filter((bytes) => bytes === newer), "the newer build's file is kept byte for byte").toHaveLength(1);
		expect(first.conflicts, "the kept copy was named to the user").toHaveLength(1);
		clearInterval(p.pollHandle);
	});

	it("control: a stroke drawn here after the other device's file arrived and before the poll's next look: the stroke is saved, and the other device's bytes are still in the ink folder", async () => {
		const first = await boot({ boardOwners: { [PEER]: PATH } }, new Map([[".handwriting/" + PEER + ".json", peerBytes([known])]]));
		const { p, adapter, boards } = first;
		const file = p.store.path(PEER);
		expect(idsOf(await boards.open(PATH))).toEqual(["known14"]);
		const theirs = peerBytes([known, later]);
		adapter.externalWrite(file, theirs);
		boards.began(PATH);
		boards.commit(PATH, [...boards.strokes(PATH), local]);
		await first.drain();
		expect(idsOf(parsePage(adapter.files.get(file) as string, PEER).data.strokes).includes("local14"), "the stroke drawn here is saved").toBe(true);
		expect([...adapter.files.values()].some((bytes) => bytes.includes("later14")), "the other device's stroke is in no file in the ink folder").toBe(true);
	});
});
