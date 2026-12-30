import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import HandwritingPlugin from "../main";
import { computeBBox } from "../ink/Stroke";
import { emptyPage, serializePage } from "../model/PageData";
import { FakeAdapter } from "../persistence/FakeAdapter";
import { PageStore } from "../persistence/PageStore";

type Rig = Record<string, any>;

const PLAN = "Plan.canvas";
const INK = "plan.board";
const START = new Date("2026-12-21T12:00:00Z").getTime();
const FILE = { mtime: START - 600_000, size: 40 };

function line(id: string, x: number) {
	const points = [{ x, y: 2, t: 0, pressure: 0.6 }, { x: x + 20, y: 25, t: 20, pressure: 0.75 }];
	return { id, points, tool: "pen" as const, width: 2, color: "#124863", createdAt: 100 + x, bbox: computeBBox(points, 4) };
}
const drawn = [line("s1", 10), line("s2", 50)];
const ids = (strokes: readonly { id: string }[]): string[] => strokes.map((s) => s.id).sort();
const inkPath = `.handwriting/${INK}.json`;

async function settle(): Promise<void> {
	for (let i = 0; i < 60; i++) await Promise.resolve();
}

async function boot(owners: Record<string, string>) {
	const adapter = new FakeAdapter();
	adapter.externalWrite(inkPath, serializePage({ ...emptyPage(INK), surface: "canvas-board", boardPaths: [PLAN], strokes: drawn } as never));
	Object.assign(adapter, {
		list: async (dir: string) => ({ files: [...adapter.files.keys()].filter((f) => f.slice(0, f.lastIndexOf("/")) === dir), folders: [] }),
	});
	const canvases = new Map([[PLAN, FILE]]);
	const p = Object.create(HandwritingPlugin.prototype) as Rig;
	p.disk = { hideStatusBarOnInkedNotes: false, boardOwners: owners };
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
	p.manifest = { version: "1.6.0", dir: ".obsidian/plugins/handwriting" };
	p.applyPaperTo = () => {};
	p.applyBooxMode = () => {};
	p.refreshHeaderActions = () => {};
	p.applyStatusBarVisibility = () => {};
	p.applyGatedCommandRegistration = () => {};
	p.gatedCommandDefs = new Map();
	await p.loadSettings();
	p.registerEvent = () => {};
	p.app.workspace.on = p.app.vault.on = () => ({});
	p.app.vault.getAbstractFileByPath = (name: string) => {
		const stat = canvases.get(name);
		return stat ? { path: name, stat } : null;
	};
	p.pdfInk = new Map();
	p.pdfIds = new Map();
	p.registerInterval = () => {};
	p.startBoardInk();
	const r = { p, adapter, canvases, boards: p.boardStore as Rig };
	await drain(r);
	return r;
}
type Booted = { p: Rig; adapter: FakeAdapter; canvases: Map<string, { mtime: number; size: number }>; boards: Rig };

async function drain(r: Booted): Promise<void> {
	await settle();
	await r.p.store.flush();
	await r.p.settingsWriting;
	await settle();
}
async function settingsArrive(r: Booted): Promise<void> {
	r.p.disk = { ...JSON.parse(JSON.stringify(r.p.disk)), toolbarCorner: "bottom-left" };
	r.p.applyRuntimeSettings = () => {};
	r.p.applyPaper = () => {};
	await r.p.onExternalSettingsChange();
	await settle();
	expect(r.p.settings.toolbarCorner, "the other device's change was taken").toBe("bottom-left");
}
function gate() {
	let open: () => void = () => undefined;
	const held = new Promise<void>((resolve) => (open = resolve));
	return { held, open: () => open() };
}
async function deletedBoard(): Promise<Booted> {
	const r = await boot({ [INK]: PLAN });
	r.canvases.delete(PLAN);
	r.boards.deleted(PLAN, FILE);
	await vi.advanceTimersByTimeAsync(11_000);
	await drain(r);
	expect(r.p.disk.boardOwners, "the claim is let go").toEqual({});
	expect(r.adapter.files.has(inkPath), "the ink file went to the ink trash").toBe(false);
	return r;
}
function claimed(r: Booted): void {
	expect(r.p.settings.boardOwners, "the claim in the settings").toEqual({ [INK]: PLAN });
	expect(r.p.disk.boardOwners, "the claim in data.json").toEqual({ [INK]: PLAN });
	r.boards.commit(PLAN, [...r.boards.strokes(PLAN), line("s3", 90)]);
	expect(r.boards.locked(PLAN), "the board locked at its next stroke").toBe(false);
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(START);
	vi.stubGlobal("window", globalThis);
	vi.stubGlobal("document", { body: { classList: { add: () => {}, remove: () => {}, toggle: () => {}, contains: () => false } } });
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe("a board claims its ink again while the settings maps are replaced", () => {
	it("a deleted board restored after the ten seconds and opened at once shows its ink", async () => {
		const r = await deletedBoard();
		r.canvases.set(PLAN, FILE);
		r.boards.created(PLAN, FILE);
		const shown = ids(await r.boards.open(PLAN));
		await drain(r);
		expect(shown).toEqual(["s1", "s2"]);
		claimed(r);
		expect(r.p.settings.boardDeleted, "the delete's entry is gone").toEqual({});
	});

	it("control: restored and opened once its settings are saved, it shows its ink", async () => {
		const r = await deletedBoard();
		r.canvases.set(PLAN, FILE);
		r.boards.created(PLAN, FILE);
		await drain(r);
		const shown = ids(await r.boards.open(PLAN));
		await drain(r);
		expect(shown).toEqual(["s1", "s2"]);
		claimed(r);
	});

	it("another device's settings arrive while a restored board's open reads the ink trash: the claim stays", async () => {
		const r = await deletedBoard();
		r.canvases.set(PLAN, FILE);
		r.boards.created(PLAN, FILE);
		await drain(r);
		const g = gate();
		const disk = r.adapter as unknown as Rig;
		const list = disk.list as (dir: string) => Promise<unknown>;
		disk.list = async (dir: string) => {
			const listed = await list(dir);
			await g.held;
			return listed;
		};
		const opening = r.boards.open(PLAN);
		await settle();
		await settingsArrive(r);
		g.open();
		expect(ids(await opening)).toEqual(["s1", "s2"]);
		await drain(r);
		claimed(r);
	});

	it("another device's settings arrive while an open reads an ink file with no owner: the claim stays", async () => {
		const r = await boot({});
		const g = gate();
		const load = r.p.store.load.bind(r.p.store);
		r.p.store.load = async (id: string) => {
			const read = await load(id);
			await g.held;
			return read;
		};
		const opening = r.boards.open(PLAN);
		await settle();
		await settingsArrive(r);
		g.open();
		expect(ids(await opening)).toEqual(["s1", "s2"]);
		await drain(r);
		claimed(r);
	});
});
