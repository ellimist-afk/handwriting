import { afterEach, beforeEach, expect, it, vi } from "vitest";

import HandwritingPlugin from "../main";
import type { PenStyle } from "../ink/PenStyle";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { emptyPage, serializePage } from "../model/PageData";
import { FakeAdapter } from "../persistence/FakeAdapter";
import { PageStore } from "../persistence/PageStore";
import { BoardBand, type BandCanvas } from "./BoardBand";
import { BoardControllers, type BoardControllerHost } from "./BoardController";
import type { BoardHead, BoardWet } from "./BoardInkPath";
import type { BoardStore } from "./BoardStore";

const PLAN = "Plan.canvas";
const ELSE = "Else.canvas";
const KEPT = "kept.board";
const KEPT_FILE = ".handwriting/" + KEPT + ".json";

interface CanvasSpy {
	data: number;
	requestSave: number;
	pushHistory: number;
	setData: number;
	importData: number;
}
const spies: CanvasSpy[] = [];

const RECT = { left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600 };

function fakeBoard() {
	const spy: CanvasSpy = { data: 0, requestSave: 0, pushHistory: 0, setData: 0, importData: 0 };
	spies.push(spy);
	const listeners = new Map<string, Set<(e: Event) => void>>();
	const history = { data: [{ n: 0 }] as unknown[], current: 0 };
	const board = {
		x: 0,
		y: 0,
		zoom: 0,
		get scale() {
			return 2 ** board.zoom;
		},
		posFromClient: (p: { x: number; y: number }) => ({ x: (p.x - 400) / board.scale + board.x, y: (p.y - 300) / board.scale + board.y }),
		canvasEl: { getBoundingClientRect: () => RECT, appendChild: <T>(c: T) => c },
		wrapperEl: {
			getBoundingClientRect: () => RECT,
			appendChild: <T>(c: T) => c,
			addEventListener: (t: string, fn: (e: Event) => void) => {
				if (!listeners.has(t)) listeners.set(t, new Set());
				listeners.get(t)?.add(fn);
			},
			removeEventListener: (t: string, fn: (e: Event) => void) => void listeners.get(t)?.delete(fn),
			setPointerCapture: () => undefined,
			contains: (n: unknown) => n === board.wrapperEl,
		},
		history,
		undo: () => undefined,
		redo: () => undefined,
		requestPushHistory: { run: () => undefined },
		requestSave: () => void spy.requestSave++,
		pushHistory: () => void spy.pushHistory++,
		setData: () => void spy.setData++,
		importData: () => void spy.importData++,
	};
	Object.defineProperty(board, "data", {
		get: () => {
			spy.data++;
			return {};
		},
		set: () => void spy.data++,
	});
	const fire = (type: string, fields: object): void => {
		const e = new Event(type, { cancelable: true });
		for (const [k, v] of Object.entries(fields)) Object.defineProperty(e, k, { value: v });
		for (const fn of [...(listeners.get(type) ?? [])]) fn(e);
	};
	return { board, fire };
}

type FakeBoard = ReturnType<typeof fakeBoard>;

function fakeView(path: string, fb: FakeBoard) {
	return {
		getViewType: () => "canvas",
		file: { path },
		canvas: fb.board,
		containerEl: { closest: () => null },
		contentEl: {},
		async onUnloadFile() {},
		async onLoadFile() {},
	};
}

function bandCanvas(): BandCanvas {
	const ctx = new Proxy({}, { get: () => () => undefined, set: () => true });
	const style = {} as CSSStyleDeclaration;
	return {
		width: 0,
		height: 0,
		style,
		setCssStyles: (s) => void Object.assign(style, s),
		getContext: () => ctx as CanvasRenderingContext2D,
		getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
	};
}

const wet = (): BoardWet => ({ shape: false, applyDpr: () => undefined, beginStroke: () => undefined, appendPoint: () => undefined, clear: () => undefined, clearStroke: () => undefined, contactHalfWidth: () => 1, liveWidthPx: () => 1, head: () => undefined, liveHalfWidth: () => 1, setDiscScreen: () => undefined });
const head = (): BoardHead => ({ applyDpr: () => undefined, clear: () => undefined, clearAll: () => undefined, setDiscScreen: () => undefined, drawHead: () => undefined, draw: () => undefined });

function panes(store: BoardStore) {
	const frames = new Map<number, () => void>();
	let frameId = 0;
	const host: BoardControllerHost = {
		store,
		dpr: () => 1,
		makeLayer: () => ({ style: {} as CSSStyleDeclaration, appendChild: <T>(c: T) => c, remove: () => undefined }),
		makeCanvas: () => bandCanvas(),
		wet: () => wet(),
		head: () => head(),
		nib: () => ({ tool: "pen", color: "#112233", width: 2 }),
		style: (nib) => ({ color: nib.color, baseWidth: nib.width, minWidthFactor: 0.5 }) as PenStyle,
		eraserRadiusPx: () => 10,
		eraseWholeStrokes: () => true,
		palm: () => ({ penStrokeStarted: () => undefined, penStrokeEnded: () => undefined, penHoverSeen: () => undefined, blocksNewTouch: () => false }),
		keys: () => ({ activateBoard: () => undefined, focusedEditor: () => null }),
		frame: (fn) => {
			frames.set(++frameId, fn);
			return frameId;
		},
		cancelFrame: (h) => void frames.delete(h),
		now: () => 0,
		tools: () => () => undefined,
	};
	const views = new BoardControllers(host);
	const runFrame = (): void => {
		const due = [...frames.values()];
		frames.clear();
		for (const fn of due) fn();
	};
	const line = (fb: FakeBoard, x0: number, y0: number, x1: number, y1: number): void => {
		const at = (x: number, y: number, t: number) => ({ pointerId: 1, pointerType: "pen", isPrimary: true, clientX: x, clientY: y, pressure: 0.5, buttons: 1, button: 0, timeStamp: t, tiltX: 0, tiltY: 0 });
		fb.fire("pointerdown", at(x0, y0, 0));
		for (let i = 1; i <= 8; i++) fb.fire("pointermove", at(x0 + ((x1 - x0) * i) / 8, y0 + ((y1 - y0) * i) / 8, i * 8));
		fb.fire("pointerup", { ...at(x1, y1, 80), buttons: 0 });
	};
	return { views, runFrame, line };
}

const drawn = new Map<unknown, string[]>();
function watchRedraws(): void {
	drawn.clear();
	const real = BoardBand.prototype.redraw;
	vi.spyOn(BoardBand.prototype, "redraw").mockImplementation(function (this: BoardBand, strokes: readonly InkStroke[]) {
		drawn.set((this as unknown as { host: { board: unknown } }).host.board, strokes.map((s) => s.id));
		real.call(this, strokes);
	});
}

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

async function boot(disk: unknown, files: ReadonlyMap<string, string>) {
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
	p.app.vault.getAbstractFileByPath = (name: string) => ([PLAN, ELSE].includes(name) ? { path: name } : null);
	p.pdfInk = new Map();
	p.pdfIds = new Map();
	p.pollStats = { ticks: 0, hidden: 0, spaced: 0, checks: 0 };
	p.registerInterval = (id: number) => {
		p.pollHandle = id;
	};
	const loads = vi.spyOn(p.store, "load");
	p.startBoardInk();
	return { p, adapter, boards: p.boardStore as BoardStore, loads };
}

type Run = Awaited<ReturnType<typeof boot>>;

function stroke(id: string, x: number): InkStroke {
	const points = [{ x, y: 2, t: 0, pressure: 0.6 }, { x: x + 20, y: 25, t: 20, pressure: 0.75 }];
	return { id, points, tool: "pen", width: 2, color: "#124863", createdAt: 100 + x, bbox: computeBBox(points, 4) };
}
const k1 = stroke("k1", 60);
const later = stroke("later", 125);
const pack = (id: string, strokes: InkStroke[]): string => serializePage({ ...emptyPage(id), surface: "canvas-board", boardPaths: [PLAN], strokes });
const idx = (strokes: ReadonlyArray<{ id: string }>): string[] => strokes.map((s) => s.id).sort();
const inkFiles = (run: Run): Array<[string, string[]]> =>
	[...run.adapter.files].filter(([name]) => /^\.handwriting\/[^/]+\.board\.json$/.test(name)).map(([name, text]) => [name, idx(JSON.parse(text).strokes)]);
const k1Files = (run: Run): string[] => inkFiles(run).filter(([, ids]) => ids.includes("k1")).map(([name]) => name);
const fileIds = (text: string | undefined) => {
	const page = JSON.parse(text ?? "{}") as { strokes?: Array<{ id: string }>; gone?: Array<{ id: string }> };
	return { strokes: idx(page.strokes ?? []), gone: (page.gone ?? []).map((m) => m.id).sort() };
};
const loadsOf = (run: Run, id: string): number => run.loads.mock.calls.filter(([read]) => read === id).length;

async function syncOwners(run: Run, owners: Record<string, string>) {
	run.p.disk = { ...JSON.parse(JSON.stringify(run.p.disk)), boardOwners: owners };
	run.p.applyRuntimeSettings = () => {};
	run.p.applyPaper = () => {};
	await run.p.onExternalSettingsChange();
	await settle();
}

async function drain(run: Run) {
	await settle();
	await run.p.store.flush();
	await run.p.settingsWriting;
	await settle();
}

async function flushPlan(run: Run) {
	await settle();
	await run.boards.flush(PLAN);
	await drain(run);
}

async function coldStart(run: Run) {
	const c = await boot(run.p.disk, run.adapter.files);
	const plan = idx(await c.boards.open(PLAN));
	const other = idx(await c.boards.open(ELSE));
	await drain(c);
	await c.boards.flush(PLAN);
	await c.boards.flush(ELSE);
	c.boards.close(PLAN);
	c.boards.close(ELSE);
	await drain(c);
	return { c, plan, other };
}

async function mounted(owners: Record<string, string>, files: ReadonlyMap<string, string>) {
	const run = await boot({ boardOwners: owners }, files);
	const ui = panes(run.boards);
	const a = fakeBoard(), b = fakeBoard(), c = fakeBoard(), d = fakeBoard();
	const plan = [{ view: fakeView(PLAN, a) }, { view: fakeView(PLAN, b) }];
	const other = { view: fakeView(ELSE, c) };
	const third = { view: fakeView(PLAN, d) };
	const tick = async (ms: number) => {
		await vi.advanceTimersByTimeAsync(ms);
		await settle();
		ui.runFrame();
		await settle();
	};
	const pane = (fb: FakeBoard): string[] | null => drawn.get(fb.board)?.slice().sort() ?? null;
	ui.views.sync(plan);
	await tick(1);
	const closeAll = async () => {
		clearInterval(run.p.pollHandle);
		ui.views.unmountAll();
		await tick(2000);
		await drain(run);
	};
	return { run, ui, a, b, c, d, plan, other, third, tick, pane, closeAll };
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.stubGlobal("window", globalThis);
	vi.stubGlobal("document", { body: { classList: { add: () => {}, remove: () => {}, toggle: () => {}, contains: () => false } } });
	vi.spyOn(console, "error").mockImplementation(() => {});
	watchRedraws();
});
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	for (const spy of spies.splice(0)) expect(spy).toEqual({ data: 0, requestSave: 0, pushHistory: 0, setData: 0, importData: 0 });
});

async function laterVersion(change: "append" | "erase", elseReads: boolean) {
	const m = await mounted({ [KEPT]: PLAN }, new Map([[KEPT_FILE, pack(KEPT, [k1])]]));
	const { run } = m;
	expect([m.pane(m.a), m.pane(m.b)], "premise: both Plan panes draw k1").toEqual([["k1"], ["k1"]]);

	const peer = await boot({ boardOwners: { [KEPT]: PLAN } }, new Map([[KEPT_FILE, pack(KEPT, [k1])]]));
	await peer.boards.open(PLAN);
	peer.boards.began(PLAN);
	if (change === "erase") peer.boards.commit(PLAN, [], ["k1"]);
	else peer.boards.commit(PLAN, [...peer.boards.strokes(PLAN), later]);
	await flushPlan(peer);
	const bytes = peer.adapter.files.get(KEPT_FILE) as string;
	expect(fileIds(bytes), "premise: the other device's new version").toEqual(change === "erase" ? { strokes: [], gone: ["k1"] } : { strokes: ["k1", "later"], gone: [] });

	run.p.onloadLiveReload();
	await syncOwners(run, {});
	expect(run.p.settings.boardOwners[KEPT], "premise: the owners row is gone for now").toBeUndefined();
	run.adapter.externalWrite(KEPT_FILE, bytes);
	if (elseReads) m.ui.views.sync([...m.plan, m.other]);
	await m.tick(1);
	expect(loadsOf(run, KEPT), "premise: reads of kept.board.json so far").toBe(elseReads ? 2 : 1);
	if (elseReads) expect(m.pane(m.c), "premise: Else shows no ink").toEqual([]);
	await syncOwners(run, { [KEPT]: PLAN });
	expect(run.p.settings.boardOwners[KEPT], "premise: the row is back").toBe(PLAN);
	await m.tick(180000);
	m.ui.views.sync([...m.plan, ...(elseReads ? [m.other] : []), m.third]);
	await m.tick(1);
	const live = [m.pane(m.a), m.pane(m.b), m.pane(m.d)];

	m.ui.line(m.a, 115, 130, 335, 250);
	await m.tick(2);
	const local = idx(run.boards.strokes(PLAN)).filter((id) => id !== "k1" && id !== "later");
	expect(local, "premise: Plan's new stroke").toHaveLength(1);
	await m.tick(180000);
	const saved = fileIds(run.adapter.files.get(KEPT_FILE));
	const files = inkFiles(run);
	await m.closeAll();
	const one = await coldStart(run);
	const two = await coldStart(one.c);
	return { live, local, saved, files, cold: [one.plan, two.plan] };
}

it("C2: the same file id arrives with a new stroke while Else's read takes it and the owner row is briefly missing: Plan shows the new stroke and its next autosave keeps it", async () => {
	const { live, local, saved, files, cold } = await laterVersion("append", true);
	const all = ["k1", "later", ...local].sort();
	expect.soft(live, "Plan's two panes and a third Plan pane after the poll").toEqual([["k1", "later"], ["k1", "later"], ["k1", "later"]]);
	expect.soft(saved.strokes, "kept.board.json after Plan's next stroke and autosave").toEqual(all);
	expect.soft(files, "the ink folder").toEqual([[KEPT_FILE, all]]);
	expect.soft(cold, "Plan at two cold starts").toEqual([all, all]);
	expect.soft(vi.mocked(console.error).mock.calls).toEqual([]);
});

it("C3: another store erases k1 and saves the erase mark while Else's read takes the file: Plan's next stroke does not save k1 back, and it stays erased after a cold start", async () => {
	const { saved, files, cold, local } = await laterVersion("erase", true);
	expect.soft(saved, "kept.board.json after Plan's next stroke and autosave").toEqual({ strokes: local, gone: ["k1"] });
	expect.soft(files, "the ink folder").toEqual([[KEPT_FILE, local]]);
	expect.soft(cold, "Plan at two cold starts").toEqual([local, local]);
	expect.soft(vi.mocked(console.error).mock.calls).toEqual([]);
});

it("control for C2: the same new stroke with no Else open shows on Plan and Plan's next autosave keeps it", async () => {
	const { live, local, saved, files, cold } = await laterVersion("append", false);
	const all = ["k1", "later", ...local].sort();
	expect.soft(live, "Plan's two panes and a third Plan pane after the poll").toEqual([["k1", "later"], ["k1", "later"], ["k1", "later"]]);
	expect.soft(saved.strokes, "kept.board.json after Plan's next stroke and autosave").toEqual(all);
	expect.soft(files, "the ink folder").toEqual([[KEPT_FILE, all]]);
	expect.soft(cold, "Plan at two cold starts").toEqual([all, all]);
	expect.soft(vi.mocked(console.error).mock.calls).toEqual([]);
});

it("control for C3: the same erase with no Else open stays erased through Plan's next stroke and a cold start", async () => {
	const { live, saved, files, cold, local } = await laterVersion("erase", false);
	expect.soft(live, "Plan's two panes and a third Plan pane after the poll").toEqual([[], [], []]);
	expect.soft(saved, "kept.board.json after Plan's next stroke and autosave").toEqual({ strokes: local, gone: ["k1"] });
	expect.soft(files, "the ink folder").toEqual([[KEPT_FILE, local]]);
	expect.soft(cold, "Plan at two cold starts").toEqual([local, local]);
	expect.soft(vi.mocked(console.error).mock.calls).toEqual([]);
});

it("C2 before the poll: the owner row comes back and Plan draws at once, before any poll looks: Plan's save keeps the new stroke", async () => {
	const m = await mounted({ [KEPT]: PLAN }, new Map([[KEPT_FILE, pack(KEPT, [k1])]]));
	const { run } = m;
	const peer = await boot({ boardOwners: { [KEPT]: PLAN } }, new Map([[KEPT_FILE, pack(KEPT, [k1])]]));
	await peer.boards.open(PLAN);
	peer.boards.began(PLAN);
	peer.boards.commit(PLAN, [...peer.boards.strokes(PLAN), later]);
	await flushPlan(peer);
	const bytes = peer.adapter.files.get(KEPT_FILE) as string;
	run.p.onloadLiveReload();
	await syncOwners(run, {});
	run.adapter.externalWrite(KEPT_FILE, bytes);
	m.ui.views.sync([...m.plan, m.other]);
	await m.tick(1);
	expect(loadsOf(run, KEPT), "premise: Else's open read kept.board.json").toBe(2);
	await syncOwners(run, { [KEPT]: PLAN });
	m.ui.line(m.a, 115, 130, 335, 250);
	await m.tick(2);
	const local = idx(run.boards.strokes(PLAN)).filter((id) => id !== "k1" && id !== "later");
	expect(local, "premise: Plan's new stroke").toHaveLength(1);
	await m.tick(180000);
	const all = ["k1", "later", ...local].sort();
	expect.soft([m.pane(m.a), m.pane(m.b)], "Plan's two panes").toEqual([all, all]);
	expect.soft(fileIds(run.adapter.files.get(KEPT_FILE)).strokes, "kept.board.json after Plan's save").toEqual(all);
	expect.soft(inkFiles(run), "the ink folder").toEqual([[KEPT_FILE, all]]);
	await m.closeAll();
	const one = await coldStart(run);
	const two = await coldStart(one.c);
	expect.soft([one.plan, two.plan], "Plan at two cold starts").toEqual([all, all]);
	expect.soft(vi.mocked(console.error).mock.calls).toEqual([]);
});

async function liveJoin() {
	const m = await mounted({}, new Map());
	const { run } = m;
	m.ui.line(m.a, 100, 100, 300, 200);
	await flushPlan(run);
	const own = run.boards.idForPath(PLAN) as string;
	const mine = idx(run.boards.strokes(PLAN));
	expect(inkFiles(run), "premise: Plan's own file holds its stroke").toEqual([[run.p.store.path(own), mine]]);
	run.p.onloadLiveReload();
	const bytes = pack(KEPT, [k1]);
	run.adapter.externalWrite(KEPT_FILE, bytes);
	await syncOwners(run, { ...run.p.disk.boardOwners, [KEPT]: PLAN });
	await m.tick(120000);
	const all = [...mine, "k1"].sort();
	expect([m.pane(m.a), m.pane(m.b)], "premise: the live join drew k1 on both Plan panes").toEqual([all, all]);
	expect(k1Files(run), "premise: k1 is in kept.board.json only before any write").toEqual([KEPT_FILE]);
	return { m, run, bytes, all };
}

it("C1: after a live join, a normal pane close or an explicit flush leaves the joined stroke k1 in one file only", async () => {
	const closed = await liveJoin();
	await closed.m.closeAll();
	expect.soft(k1Files(closed.run), "files holding k1 after a normal close of both Plan panes").toEqual([KEPT_FILE]);
	expect.soft(closed.run.adapter.files.get(KEPT_FILE), "kept.board.json after the close").toBe(closed.bytes);

	const flushed = await liveJoin();
	await flushPlan(flushed.run);
	expect.soft(k1Files(flushed.run), "files holding k1 after an explicit flush").toEqual([KEPT_FILE]);
	await flushed.m.tick(60000);
	expect.soft(k1Files(flushed.run), "files holding k1 a minute later").toEqual([KEPT_FILE]);
	await flushed.m.closeAll();
	expect.soft(k1Files(flushed.run), "files holding k1 after the close").toEqual([KEPT_FILE]);
	const one = await coldStart(flushed.run);
	const two = await coldStart(one.c);
	expect.soft([one.plan, two.plan], "Plan at two cold starts").toEqual([flushed.all, flushed.all]);
	expect.soft([k1Files(one.c).length, k1Files(two.c).length], "files holding k1 at two cold starts").toEqual([1, 1]);
	expect.soft(vi.mocked(console.error).mock.calls).toEqual([]);
});

it("C4: the owner row moves to Else while Plan's read of the file is in flight: k1 draws only on Else, the board that owns it", async () => {
	const m = await mounted({}, new Map());
	const { run } = m;
	run.p.onloadLiveReload();
	await syncOwners(run, { [KEPT]: PLAN });
	await m.tick(2000);
	expect(loadsOf(run, KEPT), "premise: no file yet, nothing read").toBe(0);
	let resume!: () => void;
	const gate = new Promise<void>((resolve) => (resume = resolve));
	let held = false;
	let released = false;
	Object.defineProperty(run.adapter, "readGate", {
		configurable: true,
		get: () => {
			if (released || loadsOf(run, KEPT) === 0) return null;
			held = true;
			return gate;
		},
	});
	const bytes = pack(KEPT, [k1]);
	run.adapter.externalWrite(KEPT_FILE, bytes);
	for (let i = 0; i < 10 && !held; i++) await m.tick(1000);
	expect(held, "premise: Plan's read of kept.board.json is in flight").toBe(true);
	await syncOwners(run, { [KEPT]: ELSE });
	expect(run.p.settings.boardOwners[KEPT], "premise: the row moved to Else").toBe(ELSE);
	released = true;
	resume();
	await m.tick(120000);
	m.ui.views.sync([...m.plan, m.third, m.other]);
	await m.tick(1);
	expect.soft([m.pane(m.a), m.pane(m.b), m.pane(m.d)], "Plan's two panes and a third Plan pane").toEqual([[], [], []]);
	expect.soft(idx(run.boards.strokes(PLAN)), "Plan's open copy").toEqual([]);
	expect.soft(m.pane(m.c), "Else, opened after").toEqual(["k1"]);
	await m.closeAll();
	expect.soft(inkFiles(run), "the ink folder").toEqual([[KEPT_FILE, ["k1"]]]);
	const cold = await coldStart(run);
	expect.soft([cold.plan, cold.other], "Plan and Else at a cold start").toEqual([[], ["k1"]]);
	expect.soft(vi.mocked(console.error).mock.calls).toEqual([]);
});
