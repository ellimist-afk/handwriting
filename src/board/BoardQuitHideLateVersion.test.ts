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

async function readForElse() {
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
	run.p.pdfStore.parkedInk = () => false;
	run.p.pdfStore.settle = async () => {};
	return m;
}

const pen = (x: number, y: number, t: number) => ({ pointerId: 1, pointerType: "pen", isPrimary: true, clientX: x, clientY: y, pressure: 0.5, buttons: 1, button: 0, timeStamp: t, tiltX: 0, tiltY: 0 });

function penDown(fb: FakeBoard): void {
	fb.fire("pointerdown", pen(115, 130, 0));
	for (let i = 1; i <= 8; i++) fb.fire("pointermove", pen(115 + 25 * i, 130 + 15 * i, i * 8));
}

function holdReads(run: Run): () => void {
	let open!: () => void;
	run.adapter.readGate = new Promise<void>((r) => (open = r));
	return () => {
		run.adapter.readGate = null;
		open();
	};
}

const localOf = (run: Run): string[] => idx(run.boards.strokes(PLAN)).filter((id) => id !== "k1" && id !== "later");

it("a stroke the quit ends is owed to the quit and on disk, with the other device's stroke, as the window goes", async () => {
	const m = await readForElse();
	const { run } = m;
	penDown(m.a);
	const release = holdReads(run);
	m.ui.views.finishStrokes();
	const tasks: Array<() => Promise<void>> = [];
	run.p.flushOnQuit({ add: (t: () => Promise<void>) => tasks.push(t) });
	const local = localOf(run);
	expect(local, "premise: the quit ended the stroke onto Plan's copy").toHaveLength(1);
	const owed = { queued: run.p.store.hasAnyQueuedWrite(), tasks: tasks.length };
	const atClose = new Map(run.adapter.files);
	release();
	for (const t of tasks) await t();
	const disk = tasks.length > 0 ? new Map(run.adapter.files) : atClose;
	expect.soft(owed, "what the quit sees as owed").toEqual({ queued: true, tasks: 1 });
	expect.soft(fileIds(disk.get(KEPT_FILE)).strokes, "kept.board.json as the window goes").toEqual(["k1", "later", ...local].sort());
});

it("a stroke the main window's hide ends is in the page store's queue when the hide sends its writes, with the other device's stroke", async () => {
	const m = await readForElse();
	const { run } = m;
	penDown(m.a);
	const release = holdReads(run);
	m.ui.views.finishStrokes();
	const sent: string[][] = [];
	const realDispatch = run.p.store.flushDispatch.bind(run.p.store);
	vi.spyOn(run.p.store, "flushDispatch").mockImplementation(() => {
		sent.push(idx((run.p.store.latestUnlanded(KEPT) as { strokes: InkStroke[] } | null)?.strokes ?? []));
		realDispatch();
	});
	run.p.flushOnHide();
	const local = localOf(run);
	expect(local, "premise: the hide ended the stroke onto Plan's copy").toHaveLength(1);
	expect.soft(sent[0], "Plan's page in the queue at the hide's first send").toEqual(["k1", "later", ...local].sort());
	expect.soft(run.p.store.hasAnyQueuedWrite(), "a write is queued or on its way as the hide returns").toBe(true);
	release();
	for (let i = 0; i < 20; i++) await settle();
	expect.soft(fileIds(run.adapter.files.get(KEPT_FILE)).strokes, "kept.board.json with no quiet time waited").toEqual(["k1", "later", ...local].sort());
});

it("control: a second pane draws right after the first, before any check: both strokes and the other device's are saved", async () => {
	const m = await readForElse();
	const { run } = m;
	const release = holdReads(run);
	m.ui.line(m.a, 115, 130, 335, 250);
	await m.tick(2);
	m.ui.line(m.b, 400, 100, 600, 300);
	await m.tick(2);
	release();
	await m.tick(180000);
	const local = localOf(run);
	expect(local, "premise: two strokes of Plan's own").toHaveLength(2);
	const all = ["k1", "later", ...local].sort();
	expect.soft([m.pane(m.a), m.pane(m.b)], "Plan's two panes").toEqual([all, all]);
	expect.soft(fileIds(run.adapter.files.get(KEPT_FILE)).strokes, "kept.board.json").toEqual(all);
	await m.closeAll();
	const one = await coldStart(run);
	expect.soft(one.plan, "Plan at a cold start").toEqual(all);
	expect.soft(vi.mocked(console.error).mock.calls).toEqual([]);
});

it("control: every pane closes right after a stroke, while disk reads wait: the stroke and the other device's are saved", async () => {
	const m = await readForElse();
	const { run } = m;
	const release = holdReads(run);
	m.ui.line(m.a, 115, 130, 335, 250);
	const local = localOf(run);
	expect(local, "premise: Plan's new stroke").toHaveLength(1);
	clearInterval(run.p.pollHandle);
	m.ui.views.unmountAll();
	release();
	await m.tick(2000);
	await drain(run);
	const all = ["k1", "later", ...local].sort();
	expect.soft(fileIds(run.adapter.files.get(KEPT_FILE)).strokes, "kept.board.json after the close").toEqual(all);
	const one = await coldStart(run);
	expect.soft(one.plan, "Plan at a cold start").toEqual(all);
});

const later2 = stroke("later2", 300);
const localWithoutLater2 = (run: Run): string[] => idx(run.boards.strokes(PLAN)).filter((id) => !["k1", "later", "later2"].includes(id));
const holding = (files: ReadonlyMap<string, string>, id: string): string[] =>
	[...files].filter(([name, text]) => name.startsWith(".handwriting/") && text.includes(`"${id}"`)).map(([name]) => name).sort();

it("E1 quit, a newer version after the behind read: the other device's later2 lands after Else's read; the quit ends a stroke; as the window goes later2 is in some file", async () => {
	const m = await readForElse();
	const { run } = m;
	run.p.pdfStore.parkedInk = () => false;
	run.p.pdfStore.settle = async () => {};
	run.adapter.externalWrite(KEPT_FILE, pack(KEPT, [k1, later, later2]));
	penDown(m.a);
	m.ui.views.finishStrokes();
	const tasks: Array<() => Promise<void>> = [];
	run.p.flushOnQuit({ add: (t: () => Promise<void>) => tasks.push(t) });
	const local = localWithoutLater2(run);
	expect(local, "premise: the quit ended the stroke onto Plan's copy").toHaveLength(1);
	for (const t of tasks) await t();
	const disk = new Map(run.adapter.files);
	expect.soft(tasks.length, "quit tasks").toBeGreaterThan(0);
	expect.soft(holding(disk, local[0]!), "files holding the quit's stroke as the window goes").toContain(KEPT_FILE);
	expect.soft(holding(disk, "later2"), "files holding later2 as the window goes").not.toEqual([]);
	expect.soft(fileIds(disk.get(KEPT_FILE)).strokes, "kept.board.json as the window goes").toEqual(["k1", "later", "later2", ...local].sort());
});

it("E1 control: the same newer version and quit with no Else read (Plan not behind): later2 is kept in some file as the window goes", async () => {
	const m = await mounted({ [KEPT]: PLAN }, new Map([[KEPT_FILE, pack(KEPT, [k1])]]));
	const { run } = m;
	run.p.pdfStore.parkedInk = () => false;
	run.p.pdfStore.settle = async () => {};
	run.adapter.externalWrite(KEPT_FILE, pack(KEPT, [k1, later, later2]));
	penDown(m.a);
	m.ui.views.finishStrokes();
	const tasks: Array<() => Promise<void>> = [];
	run.p.flushOnQuit({ add: (t: () => Promise<void>) => tasks.push(t) });
	const local = localWithoutLater2(run);
	expect(local, "premise: the quit ended the stroke onto Plan's copy").toHaveLength(1);
	for (const t of tasks) await t();
	const disk = new Map(run.adapter.files);
	expect.soft(holding(disk, local[0]!), "files holding the quit's stroke").toContain(KEPT_FILE);
	expect.soft(holding(disk, "later2"), "files holding later2 as the window goes").not.toEqual([]);
});

it("E2 hide, a newer version after the behind read: the hide ends a stroke; the phone ends the app with no clock time passed: later2 is in some file", async () => {
	const m = await readForElse();
	const { run } = m;
	run.p.pdfStore.parkedInk = () => false;
	run.p.pdfStore.settle = async () => {};
	run.adapter.externalWrite(KEPT_FILE, pack(KEPT, [k1, later, later2]));
	penDown(m.a);
	m.ui.views.finishStrokes();
	run.p.flushOnHide();
	const local = localWithoutLater2(run);
	expect(local, "premise: the hide ended the stroke onto Plan's copy").toHaveLength(1);
	for (let i = 0; i < 40; i++) await settle();
	const disk = new Map(run.adapter.files);
	expect.soft(holding(disk, local[0]!), "files holding the hide's stroke").not.toEqual([]);
	expect.soft(holding(disk, "later2"), "files holding later2 when the app is ended").not.toEqual([]);
	await m.tick(180000);
	expect.soft(fileIds(run.adapter.files.get(KEPT_FILE)).strokes, "kept.board.json once JS ran on").toEqual(["k1", "later", "later2", ...local].sort());
});

const asideOf = (run: Run): string[] => [...run.adapter.files.keys()].filter((f) => f.startsWith(".handwriting/" + KEPT) && f !== KEPT_FILE).sort();

const x1 = stroke("x1", 190);
function newerOnDisk(run: Run): void {
	run.adapter.externalWrite(KEPT_FILE, pack(KEPT, [k1, later, x1]));
}

const mineOf = (run: Run): string[] => idx(run.boards.strokes(PLAN)).filter((id) => !["k1", "later", "x1"].includes(id));

it("E2-Q3 hide: a newer version (x1) reached the file after Else's read; the hide sends from the kept read: once the writes land, x1 and the stroke are both in the live file", async () => {
	const m = await readForElse();
	const { run } = m;
	newerOnDisk(run);
	penDown(m.a);
	const release = holdReads(run);
	m.ui.views.finishStrokes();
	run.p.flushOnHide();
	const local = mineOf(run);
	expect(local, "premise: the hide ended the stroke").toHaveLength(1);
	release();
	for (let i = 0; i < 40; i++) await settle();
	await m.tick(2000);
	await drain(run);
	expect.soft(fileIds(run.adapter.files.get(KEPT_FILE)).strokes, "kept.board.json after the hide's writes land").toEqual(["k1", "later", "x1", ...local].sort());
	expect.soft([m.pane(m.a), m.pane(m.b)], "Plan's panes").toEqual([["k1", "later", "x1", ...local].sort(), ["k1", "later", "x1", ...local].sort()]);
	await m.closeAll();
	const one = await coldStart(run);
	expect.soft(one.plan, "Plan at a cold start").toEqual(["k1", "later", "x1", ...local].sort());
	expect.soft(asideOf(run), "copies kept aside").toEqual([]);
});

it("E2-Q4 quit: a newer version (x1) reached the file after Else's read; the quit's stroke: as the window goes the live file holds x1 and the stroke", async () => {
	const m = await readForElse();
	const { run } = m;
	newerOnDisk(run);
	penDown(m.a);
	const release = holdReads(run);
	m.ui.views.finishStrokes();
	const tasks: Array<() => Promise<void>> = [];
	run.p.flushOnQuit({ add: (t: () => Promise<void>) => tasks.push(t) });
	const local = mineOf(run);
	expect(local, "premise: the quit ended the stroke").toHaveLength(1);
	const owed = { queued: run.p.store.hasAnyQueuedWrite(), tasks: tasks.length };
	const atClose = new Map(run.adapter.files);
	release();
	for (const t of tasks) await t();
	const disk = tasks.length > 0 ? new Map(run.adapter.files) : atClose;
	const live = fileIds(disk.get(KEPT_FILE)).strokes;
	const aside = [...disk.keys()].filter((f) => f.startsWith(".handwriting/" + KEPT) && f !== KEPT_FILE).map((f) => fileIds(disk.get(f)).strokes);
	const onDisk = { live, aside, stillQueued: run.p.store.latestUnlanded(KEPT) ? idx(run.p.store.latestUnlanded(KEPT)!.strokes) : null };
	expect.soft(owed, "what the quit sees as owed").toEqual({ queued: true, tasks: 1 });
	expect.soft(onDisk, "kept.board.json, any copy kept aside, and what is still queued, as the window goes").toEqual({ live: ["k1", "later", "x1", ...local].sort(), aside: [], stillQueued: null });
	expect.soft([live, ...aside].some((s) => s.includes("x1")), "x1 is in some file as the window goes").toBe(true);
});

it("E2-Q4b quit, no read held: a newer version (x1) reached the file after Else's read; the quit's stroke: x1 is in some file as the window goes", async () => {
	const m = await readForElse();
	const { run } = m;
	newerOnDisk(run);
	penDown(m.a);
	m.ui.views.finishStrokes();
	const tasks: Array<() => Promise<void>> = [];
	run.p.flushOnQuit({ add: (t: () => Promise<void>) => tasks.push(t) });
	const local = mineOf(run);
	expect(local, "premise: the quit ended the stroke").toHaveLength(1);
	const atClose = new Map(run.adapter.files);
	for (const t of tasks) await t();
	const disk = tasks.length > 0 ? new Map(run.adapter.files) : atClose;
	const live = fileIds(disk.get(KEPT_FILE)).strokes;
	const aside = [...disk.keys()].filter((f) => f.startsWith(".handwriting/" + KEPT) && f !== KEPT_FILE).map((f) => fileIds(disk.get(f)).strokes);
	const onDisk = { tasks: tasks.length, live, aside, stillQueued: run.p.store.latestUnlanded(KEPT) ? idx(run.p.store.latestUnlanded(KEPT)!.strokes) : null };
	expect.soft(onDisk, "as the window goes").toEqual({ tasks: 1, live: ["k1", "later", "x1", ...local].sort(), aside: [], stillQueued: null });
	expect.soft([live, ...aside].some((s) => s.includes("x1")), "x1 is in some file as the window goes").toBe(true);
});

it("E2-Q3b hide, then the app freezes: a newer version (x1) reached the file after Else's read; once the hide's sends land, x1 is in some file", async () => {
	const m = await readForElse();
	const { run } = m;
	newerOnDisk(run);
	penDown(m.a);
	m.ui.views.finishStrokes();
	run.p.flushOnHide();
	const local = mineOf(run);
	expect(local, "premise: the hide ended the stroke").toHaveLength(1);
	for (let i = 0; i < 40; i++) await settle();
	const disk = new Map(run.adapter.files);
	const live = fileIds(disk.get(KEPT_FILE)).strokes;
	const aside = [...disk.keys()].filter((f) => f.startsWith(".handwriting/" + KEPT) && f !== KEPT_FILE).map((f) => fileIds(disk.get(f)).strokes);
	expect.soft({ live, aside }, "on disk once the hide's sends land").toEqual({ live: ["k1", "later", "x1", ...local].sort(), aside: [] });
	expect.soft([live, ...aside].some((s) => s.includes("x1")), "x1 is in some file").toBe(true);
});

it("R1 hide: a stroke the main window's hide ends, on Plan while its own id is behind, is in the page store's queue when the hide dispatches", async () => {
	const m = await readForElse();
	const { run } = m;
	penDown(m.a);
	const release = holdReads(run);
	m.ui.views.finishStrokes();
	run.p.store.flushDispatch();
	const local = localOf(run);
	expect(local, "premise: the hide ended the stroke onto Plan's copy").toHaveLength(1);
	expect.soft(run.p.store.hasAnyQueuedWrite(), "a write of Plan's file is queued at the hide's dispatch").toBe(true);
	release();
	await m.tick(180000);
	expect.soft(fileIds(run.adapter.files.get(KEPT_FILE)).strokes, "kept.board.json once the read lands").toEqual(["k1", "later", ...local].sort());
});

it("a re-read that returns to the board after the flush leaves the unseen bytes in a conflict copy", async () => {
	const m = await readForElse();
	const { run } = m;
	newerOnDisk(run);
	const original = run.adapter.files.get(KEPT_FILE);
	const store: PageStore = run.p.store;
	const load = store.load.bind(store);
	let release!: () => void;
	const held = new Promise<void>((done) => { release = done; });
	let reached = false;
	run.loads.mockImplementationOnce(async () => {
		const result = await load(KEPT);
		reached = true;
		await held;
		return result;
	});
	penDown(m.a);
	m.ui.views.finishStrokes();
	run.p.flushOnHide();
	const local = mineOf(run);
	expect(local).toHaveLength(1);
	await settle();
	await m.tick(500);
	expect(reached).toBe(true);
	const copies = [...run.adapter.files].filter(([path]) => path.startsWith(".handwriting/" + KEPT + ".conflict-"));
	expect(copies.map(([, bytes]) => bytes)).toContain(original);
	expect(fileIds(run.adapter.files.get(KEPT_FILE)).strokes).toEqual(["k1", "later", ...local].sort());
	release();
	await m.tick(2000);
	expect(fileIds(run.adapter.files.get(KEPT_FILE)).strokes).toEqual(["k1", "later", "x1", ...local].sort());
});

const copiesOf = (run: Run): Record<string, string[]> =>
	Object.fromEntries(asideOf(run).filter((f) => f.endsWith(".json")).map((f) => [f, fileIds(run.adapter.files.get(f)).strokes]));

it("a phone ends the app while the board's read is still out: the hide's own carrier holds the stroke, and nothing on disk was written over", async () => {
	const m = await readForElse();
	const { run } = m;
	newerOnDisk(run);
	const newer = run.adapter.files.get(KEPT_FILE);
	penDown(m.a);
	holdReads(run);
	m.ui.views.finishStrokes();
	run.p.flushOnHide();
	const local = mineOf(run);
	expect(local, "premise: the hide ended the stroke").toHaveLength(1);
	const sent = run.adapter.files.get(KEPT_FILE + ".flush");
	expect.soft(sent?.includes(`"${local[0]}"`), "the carrier holds the stroke as the hide returns").toBe(true);
	for (let i = 0; i < 20; i++) await settle();
	expect.soft(run.adapter.files.get(KEPT_FILE) === newer, "kept.board.json is the newer version still").toBe(true);
	const next = await boot(run.p.disk, run.adapter.files);
	expect.soft(idx(await next.boards.open(PLAN)), "Plan at the next start").toEqual(["k1", "later", "x1"]);
	expect.soft(Object.values(copiesOf(next)).some((ids) => ids.includes(local[0]!)), "the stroke is in a kept copy").toBe(true);
});

it("the hide's carrier cannot be written: the board's page is written at once, with no wait for the read, and the newer version is kept as a copy", async () => {
	const m = await readForElse();
	const { run } = m;
	newerOnDisk(run);
	const store: PageStore = run.p.store;
	const load = store.load.bind(store);
	run.loads.mockImplementationOnce(async () => {
		const read = await load(KEPT);
		await new Promise<void>(() => undefined);
		return read;
	});
	penDown(m.a);
	m.ui.views.finishStrokes();
	const write = run.adapter.write.bind(run.adapter);
	run.adapter.write = async (path, data) => {
		if (path.endsWith(".flush")) throw new Error("EIO injected");
		return write(path, data);
	};
	run.p.flushOnHide();
	const local = mineOf(run);
	expect(local, "premise: the hide ended the stroke").toHaveLength(1);
	for (let i = 0; i < 40; i++) await settle();
	expect.soft(fileIds(run.adapter.files.get(KEPT_FILE)).strokes, "kept.board.json").toEqual(["k1", "later", ...local].sort());
	expect.soft(Object.values(copiesOf(run)), "the kept copies").toEqual([["k1", "later", "x1"]]);
});

it("the pane closes right after a stroke and the app is hidden while the board's read is out: the hide sends the stroke, with the other device's", async () => {
	const m = await readForElse();
	const { run } = m;
	const release = holdReads(run);
	m.ui.line(m.a, 115, 130, 335, 250);
	const local = localOf(run);
	expect(local, "premise: Plan's new stroke").toHaveLength(1);
	m.ui.views.unmountAll();
	expect(run.boards.strokes(PLAN), "premise: Plan's copy is closed").toEqual([]);
	run.p.flushOnHide();
	const sent = run.adapter.files.get(KEPT_FILE + ".flush");
	expect.soft(sent?.includes(`"${local[0]}"`), "the carrier holds the stroke as the hide returns").toBe(true);
	release();
	await m.tick(2000);
	await drain(run);
	expect.soft(fileIds(run.adapter.files.get(KEPT_FILE)).strokes, "kept.board.json").toEqual(["k1", "later", ...local].sort());
});

it("the pane closes right after a stroke and the board is opened again while its read is out: the reopened board shows the stroke, and its next save keeps it", async () => {
	const m = await readForElse();
	const { run } = m;
	const release = holdReads(run);
	m.ui.line(m.a, 115, 130, 335, 250);
	const [first] = localOf(run);
	m.ui.views.unmountAll();
	const opening = run.boards.open(PLAN);
	await settle();
	release();
	expect.soft(idx(await opening), "the reopened board").toEqual(["k1", "later", first!].sort());
	run.boards.began(PLAN);
	run.boards.commit(PLAN, [...run.boards.strokes(PLAN), stroke("after", 210)]);
	await flushPlan(run);
	expect.soft(fileIds(run.adapter.files.get(KEPT_FILE)).strokes, "kept.board.json after the next stroke").toEqual(["after", "k1", "later", first!].sort());
});

it("control: a board whose file came back from an interrupted save, or from the ink trash, saves its next stroke with no copy kept aside", async () => {
	const page = pack(KEPT, [k1, later]);
	const carrier = `{"flushBase":null,"flushInFlight":[],"page":${page}}`;
	for (const file of [KEPT_FILE + ".flush", `.handwriting/trash/${KEPT}-1700000000000.json`]) {
		const run = await boot({ boardOwners: { [KEPT]: PLAN } }, new Map([[file, file.endsWith(".flush") ? carrier : page]]));
		expect(idx(await run.boards.open(PLAN)), `premise: Plan reads ${file}`).toEqual(["k1", "later"]);
		run.boards.began(PLAN);
		run.boards.commit(PLAN, [...run.boards.strokes(PLAN), x1]);
		await flushPlan(run);
		expect.soft(fileIds(run.adapter.files.get(KEPT_FILE)).strokes, `kept.board.json from ${file}`).toEqual(["k1", "later", "x1"]);
		expect.soft(copiesOf(run), `copies kept from ${file}`).toEqual({});
	}
});

it("control: another board's open is answered with Plan's queued page while the owners row is gone: Plan's next save keeps no copy aside", async () => {
	const m = await mounted({ [KEPT]: PLAN }, new Map([[KEPT_FILE, pack(KEPT, [k1])]]));
	const { run } = m;
	m.ui.line(m.a, 115, 130, 335, 250);
	expect(run.p.store.latestUnlanded(KEPT), "premise: Plan's page is queued").not.toBeNull();
	await syncOwners(run, {});
	m.ui.views.sync([...m.plan, m.other]);
	await m.tick(1);
	expect(loadsOf(run, KEPT), "premise: Else's open asked for kept.board").toBe(2);
	await syncOwners(run, { [KEPT]: PLAN });
	m.ui.line(m.b, 400, 100, 600, 300);
	const local = localOf(run);
	expect(local, "premise: two strokes of Plan's own").toHaveLength(2);
	await m.tick(3000);
	await drain(run);
	expect.soft(fileIds(run.adapter.files.get(KEPT_FILE)).strokes, "kept.board.json").toEqual(["k1", ...local].sort());
	expect.soft(copiesOf(run), "copies kept aside").toEqual({});
});

it("the app is hidden while the board's read is out and the pane closes before it lands: the newer version's stroke is in the board's file, with no copy kept aside", async () => {
	const m = await readForElse();
	const { run } = m;
	newerOnDisk(run);
	penDown(m.a);
	const release = holdReads(run);
	m.ui.views.finishStrokes();
	run.p.flushOnHide();
	const local = mineOf(run);
	expect(local, "premise: the hide ended the stroke").toHaveLength(1);
	clearInterval(run.p.pollHandle);
	m.ui.views.unmountAll();
	release();
	await m.tick(2000);
	await drain(run);
	const all = ["k1", "later", "x1", ...local].sort();
	expect.soft(fileIds(run.adapter.files.get(KEPT_FILE)).strokes, "kept.board.json").toEqual(all);
	expect.soft(copiesOf(run), "copies kept aside").toEqual({});
	expect.soft((await coldStart(run)).plan, "Plan at the next start").toEqual(all);
});

async function withSecondFile() {
	const OTHER_FILE = ".handwriting/other.board.json";
	const o1 = stroke("o1", 240);
	const m = await mounted({ [KEPT]: PLAN }, new Map([[KEPT_FILE, pack(KEPT, [k1])]]));
	const { run } = m;
	run.p.pdfStore.parkedInk = () => false;
	run.p.pdfStore.settle = async () => {};
	run.adapter.externalWrite(OTHER_FILE, pack("other.board", [o1]));
	await syncOwners(run, { [KEPT]: PLAN, "other.board": PLAN });
	await run.boards.reloadOpen(run.p.store, false);
	expect(m.run.boards.strokes(PLAN).map((s) => s.id).sort(), "premise: the second file's ink shows").toEqual(["k1", "o1"]);
	await run.adapter.remove(OTHER_FILE);
	return m;
}

it("another file a board shows ink from goes, and the app is quit before any check: as the window goes that ink is in the board's own file", async () => {
	const m = await withSecondFile();
	const { run } = m;
	const tasks: Array<() => Promise<void>> = [];
	m.ui.views.finishStrokes();
	run.p.flushOnQuit({ add: (t: () => Promise<void>) => tasks.push(t) });
	expect.soft(tasks.length, "quit tasks").toBe(1);
	for (const t of tasks) await t();
	expect.soft(fileIds(run.adapter.files.get(KEPT_FILE)).strokes, "kept.board.json as the window goes").toEqual(["k1", "o1"]);
});

it("another file a board shows ink from goes, and the app is hidden before any check: while the app still runs that ink goes into the board's own file", async () => {
	const m = await withSecondFile();
	const { run } = m;
	m.ui.views.finishStrokes();
	run.p.flushOnHide();
	for (let i = 0; i < 40; i++) await settle();
	expect.soft(fileIds(run.adapter.files.get(KEPT_FILE)).strokes, "kept.board.json with no clock time passed").toEqual(["k1", "o1"]);
});

it("control: a quit with every file still there writes nothing", async () => {
	const m = await mounted({ [KEPT]: PLAN }, new Map([[KEPT_FILE, pack(KEPT, [k1])]]));
	const { run } = m;
	run.p.pdfStore.parkedInk = () => false;
	run.p.pdfStore.settle = async () => {};
	const before = run.adapter.log.length;
	const tasks: Array<() => Promise<void>> = [];
	m.ui.views.finishStrokes();
	run.p.flushOnQuit({ add: (t: () => Promise<void>) => tasks.push(t) });
	expect.soft(tasks.length, "quit tasks").toBe(0);
	expect.soft(run.adapter.log.length, "file changes").toBe(before);
});

const OTHER = "other.board";
const OTHER_FILE = ".handwriting/" + OTHER + ".json";
const o1 = stroke("o1", 240);
const n1 = stroke("n1", 320);

async function joinedElsewhere() {
	const both = new Map([[KEPT_FILE, pack(KEPT, [k1])], [OTHER_FILE, pack(OTHER, [o1])]]);
	const owners = { [KEPT]: PLAN, [OTHER]: PLAN };
	const m = await mounted({ [KEPT]: PLAN }, new Map([[KEPT_FILE, both.get(KEPT_FILE)!]]));
	const { run } = m;
	run.p.pdfStore.parkedInk = () => false;
	run.p.pdfStore.settle = async () => {};
	run.adapter.externalWrite(OTHER_FILE, both.get(OTHER_FILE)!);
	await syncOwners(run, owners);
	run.p.onloadLiveReload();
	await m.tick(15000);
	expect(idx(run.boards.strokes(PLAN)), "premise: this device shows both files' ink").toEqual(["k1", "o1"]);
	const peer = await boot({ boardOwners: owners }, both);
	expect(idx(await peer.boards.open(PLAN)), "premise: the other device shows both").toEqual(["k1", "o1"]);
	await settle();
	peer.boards.began(PLAN);
	peer.boards.commit(PLAN, peer.boards.strokes(PLAN).filter((s) => s.id !== "k1"), ["k1"]);
	peer.boards.commit(PLAN, [...peer.boards.strokes(PLAN), n1]);
	await flushPlan(peer);
	peer.boards.close(PLAN);
	const theirs = peer.adapter.files.get(KEPT_FILE)!;
	expect(fileIds(theirs), "premise: the other device's joined file").toEqual({ strokes: ["n1", "o1"], gone: ["k1"] });
	expect(peer.adapter.files.has(OTHER_FILE), "premise: the other file was retired there").toBe(false);
	const files = async (own = theirs): Promise<void> => {
		run.adapter.externalWrite(KEPT_FILE, own);
		await run.adapter.remove(OTHER_FILE);
	};
	const settings = async (): Promise<void> => {
		run.p.disk = { ...JSON.parse(JSON.stringify(run.p.disk)), boardOwners: JSON.parse(JSON.stringify(peer.p.disk.boardOwners)), boardReleased: JSON.parse(JSON.stringify(peer.p.disk.boardReleased ?? {})) };
		run.p.applyRuntimeSettings = () => {};
		run.p.applyPaper = () => {};
		await run.p.onExternalSettingsChange();
		await settle();
	};
	return { m, run, peer, theirs, files, settings };
}
type Joined = Awaited<ReturnType<typeof joinedElsewhere>>;

const ROADS: Record<string, (j: Pick<Joined, "m" | "run">) => Promise<void>> = {
	"the live check": async (j) => {
		await j.m.tick(15000);
		await drain(j.run);
	},
	"every pane closes": (j) => j.m.closeAll(),
	"the app is hidden": async (j) => {
		clearInterval(j.run.p.pollHandle);
		j.m.ui.views.finishStrokes();
		j.run.p.flushOnHide();
		for (let i = 0; i < 40; i++) await settle();
	},
	"the app is quit": async (j) => {
		clearInterval(j.run.p.pollHandle);
		const tasks: Array<() => Promise<void>> = [];
		j.m.ui.views.finishStrokes();
		j.run.p.flushOnQuit({ add: (t: () => Promise<void>) => tasks.push(t) });
		for (const t of tasks) await t();
	},
};

async function theirsStands(j: Joined): Promise<void> {
	const { run, peer, theirs } = j;
	const disk = new Map(run.adapter.files);
	expect.soft(disk.get(KEPT_FILE) === theirs, "kept.board.json is the other device's file, byte for byte").toBe(true);
	expect.soft(copiesOf(run), "copies kept aside").toEqual({});
	const here = await boot(run.p.disk, disk);
	expect.soft(idx(await here.boards.open(PLAN)), "Plan at this device's next start").toEqual(["n1", "o1"]);
	const back = new Map(peer.adapter.files);
	back.set(KEPT_FILE, disk.get(KEPT_FILE)!);
	const there = await boot(peer.p.disk, back);
	expect.soft(idx(await there.boards.open(PLAN)), "Plan on the other device after this device's file goes back").toEqual(["n1", "o1"]);
}

for (const [road, go] of Object.entries(ROADS)) {
	for (const withSettings of [false, true]) {
		it(`another device joined the board's files, erased and drew; ${withSettings ? "files and settings" : "files"} arrive in one batch; ${road}: its version is taken in first and nothing goes over it`, async () => {
			const j = await joinedElsewhere();
			await j.files();
			if (withSettings) await j.settings();
			await go(j);
			if (road === "the live check") expect.soft(idx(j.run.boards.strokes(PLAN)), "the open board").toEqual(["n1", "o1"]);
			await theirsStands(j);
		});
	}
	it(`the board's own file arrives damaged, or from a newer build, as the other file goes; ${road}: nothing is taken back and nothing is written`, async () => {
		for (const own of ["{ this is not an ink file", serializePage({ ...emptyPage(KEPT), surface: "canvas-board", boardPaths: [PLAN], strokes: [n1] }, 99)]) {
			const j = await joinedElsewhere();
			await j.files(own);
			await go(j);
			expect.soft(j.run.adapter.files.get(KEPT_FILE) === own, "kept.board.json is as it arrived").toBe(true);
			expect.soft(copiesOf(j.run), "copies kept aside").toEqual({});
			clearInterval(j.run.p.pollHandle);
		}
	});
}

it("that batch arrives while a pen was on the board a moment ago: the look waits for both files, and then takes the newer version in", async () => {
	const j = await joinedElsewhere();
	await j.files();
	j.run.boards.began(PLAN);
	await j.run.boards.reloadOpen(j.run.p.store, false);
	expect.soft(idx(j.run.boards.strokes(PLAN)), "the board right after the pen").toEqual(["k1", "o1"]);
	expect.soft(j.run.p.store.hasQueuedWrite(KEPT), "a write of the board's file is queued right after the pen").toBe(false);
	await j.m.tick(15000);
	await drain(j.run);
	expect.soft(idx(j.run.boards.strokes(PLAN)), "the board once the pen has been up").toEqual(["n1", "o1"]);
	await theirsStands(j);
});

it("that batch arrives and a stroke drawn before any check is still owed as the app is quit: that stroke and every stroke of the other device are each in a file", async () => {
	const j = await joinedElsewhere();
	const { run } = j;
	await j.files();
	clearInterval(run.p.pollHandle);
	penDown(j.m.a);
	const tasks: Array<() => Promise<void>> = [];
	j.m.ui.views.finishStrokes();
	run.p.flushOnQuit({ add: (t: () => Promise<void>) => tasks.push(t) });
	const local = idx(run.boards.strokes(PLAN)).filter((id) => !["k1", "o1", "n1"].includes(id));
	expect(local, "premise: the quit ended the stroke").toHaveLength(1);
	for (const t of tasks) await t();
	const live = fileIds(run.adapter.files.get(KEPT_FILE)).strokes;
	expect.soft(live, "kept.board.json").toEqual(expect.arrayContaining([local[0]!, "o1"]));
	expect.soft(holding(run.adapter.files, "n1"), "files holding n1").not.toEqual([]);
});

it("control: the newer file comes first, a check, then the other file's delete: the newer version is shown and stays", async () => {
	const j = await joinedElsewhere();
	j.run.adapter.externalWrite(KEPT_FILE, j.theirs);
	await j.m.tick(15000);
	expect.soft(idx(j.run.boards.strokes(PLAN)), "the open board").toEqual(["n1", "o1"]);
	await j.run.adapter.remove(OTHER_FILE);
	await ROADS["the live check"]!(j);
	await theirsStands(j);
});

for (const road of ["the app is quit", "the app is hidden"]) {
	it(`another file's claim and the file go while the check reads a third file, and then ${road} with nothing drawn: its ink is in the board's own file`, async () => {
		const THIRD = "third.board";
		const m = await mounted({ [KEPT]: PLAN }, new Map([[KEPT_FILE, pack(KEPT, [k1])]]));
		const { run } = m;
		run.p.pdfStore.parkedInk = () => false;
		run.p.pdfStore.settle = async () => {};
		run.adapter.externalWrite(OTHER_FILE, pack(OTHER, [o1]));
		await syncOwners(run, { [KEPT]: PLAN, [OTHER]: PLAN });
		await run.boards.reloadOpen(run.p.store, false);
		expect(idx(run.boards.strokes(PLAN)), "premise: the second file's ink shows").toEqual(["k1", "o1"]);
		run.adapter.externalWrite(`.handwriting/${THIRD}.json`, pack(THIRD, [n1]));
		await syncOwners(run, { [KEPT]: PLAN, [OTHER]: PLAN, [THIRD]: PLAN });
		const release = holdReads(run);
		const checking = run.boards.reloadOpen(run.p.store, false);
		await settle();
		await run.adapter.remove(OTHER_FILE);
		run.p.disk = { ...JSON.parse(JSON.stringify(run.p.disk)), boardReleased: { [OTHER]: true } };
		await syncOwners(run, { [KEPT]: PLAN, [THIRD]: PLAN });
		release();
		await checking;
		expect(idx(run.boards.strokes(PLAN)), "premise: every file's ink shows").toEqual(["k1", "n1", "o1"]);
		await ROADS[road]!({ m, run });
		expect.soft(holding(run.adapter.files, "o1"), "files holding o1").toEqual([KEPT_FILE]);
		expect.soft((await coldStart(run)).plan, "Plan at the next start").toEqual(["k1", "n1", "o1"]);
	});
}
