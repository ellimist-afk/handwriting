import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import HandwritingPlugin from "../main";
import { computeBBox } from "../ink/Stroke";
import { emptyPage, serializePage } from "../model/PageData";
import { FakeAdapter } from "../persistence/FakeAdapter";
import { PageStore } from "../persistence/PageStore";

type Rig = Record<string, any>;

const PLAN = "Plan.canvas";
const OTHER = "Else.canvas";
const KEPT = "kept.board";

function line(id: string, x: number) {
	const points = [{ x, y: 2, t: 0, pressure: 0.6 }, { x: x + 20, y: 25, t: 20, pressure: 0.75 }];
	return { id, points, tool: "pen" as const, width: 2, color: "#124863", createdAt: 100 + x, bbox: computeBBox(points, 4) };
}
const peer = line("k1", 60);
const local = line("local1", 90);
const sorted = (strokes: readonly { id: string }[]): string[] => strokes.map((s) => s.id).sort();
const pack = (id: string, strokes: unknown[]): string => serializePage({ ...emptyPage(id), surface: "canvas-board", boardPaths: [PLAN], strokes } as never);

async function settle(): Promise<void> {
	for (let i = 0; i < 50; i++) await Promise.resolve();
}

async function device(): Promise<Rig> {
	const adapter = new FakeAdapter();
	const p = Object.create(HandwritingPlugin.prototype) as Rig;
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

async function boot(disk: unknown, files: Map<string, string>) {
	const p = await device();
	const adapter: FakeAdapter = p.app.vault.adapter;
	for (const [name, bytes] of files) adapter.externalWrite(name, bytes);
	Object.assign(adapter, {
		list: async (dir: string) => ({ files: [...adapter.files.keys()].filter((f) => f.slice(0, f.lastIndexOf("/")) === dir), folders: [] }),
	});
	p.disk = JSON.parse(JSON.stringify(disk));
	await p.loadSettings();
	p.registerEvent = () => {};
	p.app.workspace.on = p.app.vault.on = () => ({});
	p.app.vault.getAbstractFileByPath = (name: string) => ([PLAN, OTHER].includes(name) ? { path: name } : null);
	p.pdfInk = new Map();
	p.pdfIds = new Map();
	p.pollStats = { ticks: 0, hidden: 0, spaced: 0, checks: 0 };
	p.registerInterval = (id: number) => {
		p.pollHandle = id;
	};
	const loads = vi.spyOn(p.store, "load");
	p.startBoardInk();
	return { p, adapter, boards: p.boardStore as Rig, loads };
}
type Booted = Awaited<ReturnType<typeof boot>>;

function liveFiles(r: Booted): Array<[string, string[]]> {
	return [...r.adapter.files]
		.filter(([k]) => /^\.handwriting\/[^/]+\.board\.json$/.test(k))
		.map(([k, v]) => [k, (JSON.parse(v) as { strokes: Array<{ id: string }> }).strokes.map((s) => s.id).sort()]);
}
const deliver = (r: Booted, id: string, strokes: unknown[]): void => r.adapter.externalWrite(r.p.store.path(id), pack(id, strokes));
async function settingsArrive(r: Booted, data: unknown): Promise<void> {
	r.p.disk = JSON.parse(JSON.stringify(data));
	r.p.applyRuntimeSettings = () => {};
	r.p.applyPaper = () => {};
	await r.p.onExternalSettingsChange();
	await settle();
}
async function drain(r: Booted): Promise<void> {
	await settle();
	await r.p.store.flush();
	await r.p.settingsWriting;
	await settle();
}
async function save(r: Booted): Promise<void> {
	await settle();
	await r.boards.flush(PLAN);
	await drain(r);
}
function pen(r: Booted, stroke: unknown): void {
	r.boards.began(PLAN);
	r.boards.commit(PLAN, [...r.boards.strokes(PLAN), stroke]);
}
async function restart(r: Booted) {
	const c = await boot(r.p.disk, r.adapter.files);
	const shown = await c.boards.open(PLAN);
	await drain(c);
	return { c, shown };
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

const CASES = ["control", "another board opened meanwhile", "another board's check, with this board under the pen"] as const;

describe("a board's ink file read for another board before its owners row arrived", () => {
	for (const action of CASES) {
		it(`${action}: every pane on the board draws the line once, and a restart shows it once`, async () => {
			const r = await boot({ boardOwners: {} }, new Map());
			const { p, boards: b } = r;
			const underPen = action === CASES[2];
			expect(await b.open(PLAN)).toEqual([]);
			expect(await b.open(PLAN)).toEqual([]);
			let heard = 0;
			b.onCommitted((path: string) => {
				if (path === PLAN) heard++;
			});
			p.onloadLiveReload();
			if (underPen) {
				await b.open(OTHER);
				pen(r, local);
				await save(r);
			}
			deliver(r, KEPT, [peer]);
			if (underPen) await vi.advanceTimersByTimeAsync(1050);
			else if (action === CASES[1]) expect(await b.open(OTHER)).toEqual([]);
			const readFirst = r.loads.mock.calls.filter((c: unknown[]) => c[0] === KEPT).length;
			const heardBefore = heard;
			await settingsArrive(r, { ...p.disk, boardOwners: { ...p.disk.boardOwners, [KEPT]: PLAN } });
			expect(p.settings.boardOwners[KEPT]).toBe(PLAN);
			await vi.advanceTimersByTimeAsync(120000);
			await settle();
			const expected = ["k1", ...(underPen ? ["local1"] : [])];
			expect(readFirst).toBe(action === CASES[0] ? 0 : 1);
			expect(sorted(b.strokes(PLAN))).toEqual(expected);
			expect(heard).toBeGreaterThan(heardBefore);
			expect(sorted(await b.open(PLAN))).toEqual(expected);
			expect(sorted(b.strokes(OTHER))).toEqual([]);
			clearInterval(p.pollHandle);
			expect(liveFiles(r).filter(([, held]) => held.includes("k1")).map(([name]) => name)).toEqual([p.store.path(KEPT)]);
			const { c, shown } = await restart(r);
			expect(sorted(shown)).toEqual(expected);
			expect(liveFiles(c).flatMap(([, held]) => held).sort()).toEqual(expected);
			expect(vi.mocked(console.error).mock.calls).toEqual([]);
		});
	}
});
