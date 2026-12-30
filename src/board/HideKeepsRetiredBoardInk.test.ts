import { afterEach, beforeEach, expect, it, vi } from "vitest";

import HandwritingPlugin from "../main";
import { computeBBox } from "../ink/Stroke";
import { emptyPage, parsePage, serializePage, type PageData } from "../model/PageData";
import { FakeAdapter } from "../persistence/FakeAdapter";
import { PageStore } from "../persistence/PageStore";

const PATH = "Plans.canvas";
const KEPT = "kept0001.board";
const MINE = "mine0002.board";

type Device = Record<string, any>;

async function device(): Promise<Device> {
	const adapter = new FakeAdapter();
	const p = Object.create(HandwritingPlugin.prototype) as Device;
	p.disk = { hideStatusBarOnInkedNotes: false };
	p.loadData = () => Promise.resolve(JSON.parse(JSON.stringify(p.disk)));
	p.saveData = (d: unknown) => {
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

async function settle(): Promise<void> {
	for (let i = 0; i < 50; i++) await Promise.resolve();
}

async function boot(disk: unknown, files: Map<string, string>) {
	const p = await device();
	const adapter: FakeAdapter = p.app.vault.adapter;
	for (const [name, text] of files) adapter.externalWrite(name, text);
	Object.assign(adapter, {
		list: async (dir: string) => ({ files: [...adapter.files.keys()].filter((f) => f.slice(0, f.lastIndexOf("/")) === dir), folders: [] }),
	});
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
	const drain = async (): Promise<void> => {
		await p.store.flush();
		await p.settingsWriting;
		await settle();
	};
	return { p, adapter, boards: p.boardStore, drain };
}

function stroke(id: string, x: number) {
	const points = [{ x, y: 10, pressure: 0.5, t: 0 }, { x: x + 20, y: 40, pressure: 0.75, t: 17 }];
	return { id, tool: "pen" as const, color: "#123456", width: 2, createdAt: 100, points, bbox: computeBBox(points, 4) };
}
const a1 = stroke("a1", 0);
const k1 = stroke("k1", 100);
const S = stroke("S", 200);
const page = (id: string, strokes: unknown[]) => serializePage({ ...emptyPage(id), surface: "canvas-board", boardPaths: [PATH], strokes: strokes as never });
const idsOf = (strokes: ReadonlyArray<{ id: string }>): string[] => strokes.map((s) => s.id);

function pageIn(text: string): PageData | null {
	let raw: unknown;
	try {
		raw = JSON.parse(text);
	} catch {
		return null;
	}
	const inner = raw && typeof raw === "object" && "flushBase" in raw ? (raw as Record<string, unknown>).page : raw;
	const id = (inner as { pageId?: unknown } | null)?.pageId;
	if (typeof id !== "string") return null;
	const parsed = parsePage(JSON.stringify(inner), id);
	return parsed.damaged ? null : parsed.data;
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

for (const end of ["retired file deleted by sync", "retired file kept by sync"] as const) {
	it(`(${end}) the stroke is handed over at the hide, before any wait, under a new id, and the next start shows it`, async () => {
		const run = await boot({ boardOwners: { [KEPT]: PATH, [MINE]: PATH } }, new Map([[".handwriting/" + MINE + ".json", page(MINE, [a1])]]));
		const { p, adapter, boards } = run;
		expect(idsOf(await boards.open(PATH)), "precondition: the board before the stroke").toEqual(["a1"]);
		p.onloadLiveReload();
		boards.began(PATH);
		boards.commit(PATH, [...boards.strokes(PATH), S]);
		await vi.advanceTimersByTimeAsync(5_000);
		await run.drain();
		expect(idsOf(parsePage(adapter.files.get(p.store.path(MINE))!, MINE).data.strokes), "precondition: S is in MINE's file").toEqual(["a1", "S"]);
		adapter.externalWrite(p.store.path(KEPT), page(KEPT, [k1, a1]));
		if (end === "retired file deleted by sync") {
			adapter.files.delete(p.store.path(MINE));
			adapter.externalWrite(p.store.trashDirIn(".handwriting") + "/" + MINE + "-1700000000000.json", page(MINE, [a1]));
		}
		p.disk = { ...p.disk, boardOwners: { [KEPT]: PATH }, boardReleased: { [MINE]: true } };
		await p.onExternalSettingsChange();
		await vi.advanceTimersByTimeAsync(60_000);
		await settle();
		expect(idsOf(boards.strokes(PATH)), "precondition: S still on the screen").toContain("S");
		expect(boards.locked(PATH), "precondition: the open board did not lock").toBe(false);

		const before = new Map(adapter.files);
		p.flushOnHide();
		const frozen = new Map(adapter.files);
		const settings = JSON.parse(JSON.stringify(p.disk));
		const handed = [...frozen].filter(([name, text]) => before.get(name) !== text);
		const holding = handed.filter(([, text]) => pageIn(text)?.strokes.some((s) => s.id === "S"));
		console.log("hide board", JSON.stringify({ end, handed: handed.map(([n]) => n), holding: holding.map(([n]) => n), owners: settings.boardOwners }));
		expect(holding.length, "a write handed over at the hide holds S").toBeGreaterThan(0);
		const id = pageIn(holding[0]![1])!.pageId;
		expect([MINE, KEPT], "S is under a new id").not.toContain(id);
		expect(handed.filter(([name]) => name.includes(MINE) || name.includes(KEPT)), "nothing under the retired or the kept id").toEqual([]);
		const copy = new FakeAdapter();
		copy.dirs.add(".handwriting");
		for (const [name, text] of frozen) copy.externalWrite(name, text);
		const cold = await new PageStore({ vault: { adapter: copy } } as never).load(id);
		expect(idsOf(cold?.data.strokes ?? []), "a cold read finds S").toContain("S");
		clearInterval(p.pollHandle);
		await vi.advanceTimersByTimeAsync(5_000);

		const next = await boot(settings, frozen);
		const shown = idsOf(await next.boards.open(PATH));
		await next.drain();
		clearInterval(next.p.pollHandle);
		expect(shown, "the next start shows S on the board").toContain("S");
	});
}
