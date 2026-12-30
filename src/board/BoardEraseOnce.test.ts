import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import HandwritingPlugin from "../main";
import { FakeAdapter, gate } from "../persistence/FakeAdapter";
import { newPageWriter, PageStore } from "../persistence/PageStore";
import { setTipMode } from "../inline/TipMode";
import type { PenStyle } from "../ink/PenStyle";
import type { BandCanvas } from "./BoardBand";
import { BoardStore } from "./BoardStore";
import type { InkStroke } from "../ink/Stroke";
import { BoardController, type BoardControllerHost, BoardControllers, type BoardLeaf } from "./BoardController";
import type { BoardHead, BoardWet } from "./BoardInkPath";

interface CanvasSpy {
	data: number;
	requestSave: number;
	pushHistory: number;
	setData: number;
	importData: number;
}
const spies: CanvasSpy[] = [];

const RECT = { left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600 };

function canvasButton(group: string) {
	return { group, closest: (sel: string) => (sel.split(",").some((s) => s.trim() === `.${group}`) ? {} : null) };
}

const CANVAS_GROUPS = ["canvas-controls", "canvas-card-menu", "canvas-menu-container"];

function fakeBoard(win?: object) {
	const spy: CanvasSpy = { data: 0, requestSave: 0, pushHistory: 0, setData: 0, importData: 0 };
	spies.push(spy);
	const listeners = new Map<string, Set<(e: Event) => void>>();
	const inside = { card: true };
	const buttons = CANVAS_GROUPS.map(canvasButton);
	const frame = { ...RECT };
	const history = {
		data: [{ n: 0 }] as unknown[],
		current: 0,
		push(entry: unknown) {
			this.data.splice(this.current + 1);
			this.data.push(entry);
			this.current = this.data.length - 1;
		},
		replace(entry: unknown) {
			this.data[this.current] = entry;
		},
	};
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
			getBoundingClientRect: () => frame,
			appendChild: <T>(c: T) => c,
			addEventListener: (t: string, fn: (e: Event) => void) => {
				if (!listeners.has(t)) listeners.set(t, new Set());
				listeners.get(t)?.add(fn);
			},
			removeEventListener: (t: string, fn: (e: Event) => void) => void listeners.get(t)?.delete(fn),
			setPointerCapture: () => undefined,
			contains: (n: unknown) => n === inside || n === board.wrapperEl || buttons.includes(n as (typeof buttons)[number]),
			...(win ? { ownerDocument: { defaultView: win } } : {}),
		},
		history,
		undo() {
			if (history.current > 0) history.current--;
		},
		redo() {
			if (history.current < history.data.length - 1) history.current++;
		},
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
	const listening = () => [...listeners.values()].reduce((n, s) => n + s.size, 0);
	const listeningTo = (type: string) => listeners.get(type)?.size ?? 0;
	const fire = (type: string, fields: object): boolean => {
		const e = new Event(type, { cancelable: true });
		for (const [k, v] of Object.entries(fields)) Object.defineProperty(e, k, { value: v });
		for (const fn of [...(listeners.get(type) ?? [])]) fn(e);
		return !e.defaultPrevented;
	};
	return { board, spy, listening, listeningTo, fire, inside, buttons, frame };
}
type FakeBoard = ReturnType<typeof fakeBoard>;

function fakeView(path: string, fb: FakeBoard, inEmbed = false) {
	const view = {
		getViewType: () => "canvas",
		file: { path } as { path: string },
		canvas: fb.board,
		containerEl: { closest: (sel: string) => (inEmbed && sel.includes(".internal-embed") ? {} : null) },
		contentEl: {},
		loads: [] as string[],
		onLoadHook: null as null | ((path: string) => void),
		async onUnloadFile(_file: unknown) {},
		async onLoadFile(file: { path: string }) {
			view.onLoadHook?.(file.path);
			view.loads.push(file.path);
		},
	};
	return view;
}

async function switchTo(view: ReturnType<typeof fakeView>, path: string): Promise<void> {
	await view.onUnloadFile(view.file);
	view.file = { path };
	await view.onLoadFile(view.file);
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

function rig() {
	const disk = new FakeAdapter(), owners: Record<string, string> = {};
	const makePages = (d: FakeAdapter) => new PageStore({ vault: { adapter: d } } as never, ".handwriting", () => Date.now());
	const pages = makePages(disk);
	const writer = newPageWriter("board");
	let seq = 0;
	const store = new BoardStore({
		owners: () => owners, saveOwners: () => undefined, newId: () => `b${++seq}.board`,
		load: id => pages.load(id), schedule: (id, page) => pages.schedule(id, page, writer),
		saveNow: (id, page) => pages.saveNow(id, page, writer), landed: page => pages.hasLanded(page),
		remove: id => pages.remove(id),
		exists: () => true, setTimer: (fn, ms) => window.setTimeout(fn, ms),
		clearTimer: t => window.clearTimeout(t), notice: () => undefined,
	});
	const st = { store, owners, pages, disk };
	const cold = async () => {
		const copy = new FakeAdapter();
		copy.dirs = new Set(disk.dirs);
		copy.files = new Map(disk.files);
		copy.mtimes = new Map(disk.mtimes);
		const again = makePages(copy), rows = { ...owners };
		return new BoardStore({
			owners: () => rows, saveOwners: () => undefined, newId: () => "cold.board",
			load: id => again.load(id), schedule: (id, page) => again.schedule(id, page, writer),
			saveNow: (id, page) => again.saveNow(id, page, writer), landed: page => again.hasLanded(page),
			remove: id => again.remove(id), exists: () => true, setTimer: (fn, ms) => window.setTimeout(fn, ms),
			clearTimer: t => window.clearTimeout(t), notice: () => undefined,
		}).open(PATH);
	};
	const frames = new Map<number, () => void>();
	let frameId = 0;
	const editor = { text: "typed", focused: false, blur: () => void (editor.focused = false), undo: () => void (editor.text = "") };
	let activeLeaf: BoardLeaf | null = null;
	let tools = 0;
	const layers: string[] = [];
	const host: BoardControllerHost = {
		store: st.store,
		dpr: () => 1,
		makeLayer: () => ({ style: {} as CSSStyleDeclaration, appendChild: <T>(c: T) => c, remove: () => void layers.push("removed") }),
		makeCanvas: () => bandCanvas(),
		wet: () => wet(),
		head: () => head(),
		nib: () => ({ tool: "pen", color: "#112233", width: 2 }),
		style: (nib) => ({ color: nib.color, baseWidth: nib.width, minWidthFactor: 0.5 }) as PenStyle,
		eraserRadiusPx: () => 10,
		eraseWholeStrokes: () => false,
		palm: () => ({ penStrokeStarted: () => undefined, penStrokeEnded: () => undefined, penHoverSeen: () => undefined, blocksNewTouch: () => false }),
		keys: (leaf) => ({ activateBoard: () => void (activeLeaf = leaf), focusedEditor: () => (editor.focused ? editor : null) }),
		frame: (fn) => {
			frames.set(++frameId, fn);
			return frameId;
		},
		cancelFrame: (h) => void frames.delete(h),
		now: () => 0,
		tools: () => {
			tools++;
			return () => void tools--;
		},
	};
	const boards = new BoardControllers(host);
	const runFrame = () => {
		const due = [...frames.values()];
		frames.clear();
		for (const fn of due) fn();
	};
	const line = (fb: FakeBoard, x0: number, y0: number, x1: number, y1: number, opts: { hold?: boolean; id?: number } = {}) => {
		const id = opts.id ?? 1;
		const at = (x: number, y: number, t: number) => ({ pointerId: id, pointerType: "pen", isPrimary: true, clientX: x, clientY: y, pressure: 0.5, buttons: 1, button: 0, timeStamp: t, tiltX: 0, tiltY: 0 });
		fb.fire("pointerdown", at(x0, y0, 0));
		for (let i = 1; i <= 8; i++) fb.fire("pointermove", at(x0 + ((x1 - x0) * i) / 8, y0 + ((y1 - y0) * i) / 8, i * 8));
		if (!opts.hold) fb.fire("pointerup", { ...at(x1, y1, 80), buttons: 0 });
	};
	return { ...st, cold, host, boards, runFrame, line, editor, layers, active: () => activeLeaf, tools: () => tools };
}

afterEach(() => {
	vi.restoreAllMocks();
	for (const spy of spies.splice(0)) expect(spy).toEqual({ data: 0, requestSave: 0, pushHistory: 0, setData: 0, importData: 0 });
});

const PATH = "Ideas.canvas";
type Rig = ReturnType<typeof rig>;
const live = (r: Rig) => r.store.strokes(PATH);
const ids = (xs: readonly InkStroke[]) => xs.map(x => x.id);
const leaf = (a: FakeBoard) => ({ view: fakeView(PATH, a) });
const erasePen = (buttons: number) => ({ pointerId: 7, pointerType: "pen", isPrimary: true, clientX: 200,
	clientY: 100, pressure: 0.5, buttons, button: 0, timeStamp: buttons ? 0 : 16, tiltX: 0, tiltY: 0 });
const opened: Rig[] = [];
async function mount(...panes: FakeBoard[]) {
	const r = rig();
	opened.push(r);
	const attach = vi.spyOn(BoardController.prototype, "attach");
	r.boards.sync(panes.map(leaf));
	expect(attach, "a pane's board was not opened").toHaveBeenCalledTimes(panes.length);
	await Promise.all(attach.mock.results.map((call) => call.value));
	attach.mockRestore();
	expect(r.boards.size).toBe(panes.length);
	return r;
}
beforeEach(() => {
	vi.stubGlobal("window", globalThis);
	setTipMode("nib");
});
afterEach(async () => {
	vi.useRealTimers();
	for (const r of opened.splice(0)) {
		r.boards.unmountAll();
		await r.pages.flush();
	}
	setTipMode("nib");
	vi.unstubAllGlobals();
});

describe("an erase saves each piece once", () => {
	it("H5: an erase whose line was undone before the lift saves nothing", async () => {
		const a = fakeBoard(), r = await mount(a);
		r.line(a, 100, 100, 300, 100);
		expect(live(r)).toHaveLength(1);
		setTipMode("eraser");
		a.fire("pointerdown", erasePen(1));
		a.board.undo();
		expect(live(r)).toHaveLength(0);
		a.fire("pointerup", erasePen(0));
		await r.store.flush(PATH);
		expect(await r.cold()).toHaveLength(0);
	});

	it("H6: two panes cutting the same line before either lifts apply that cut once", async () => {
		const a = fakeBoard(), b = fakeBoard(), r = await mount(a, b);
		r.line(a, 100, 100, 300, 100);
		expect(live(r)).toHaveLength(1);
		setTipMode("eraser");
		for (const pane of [a, b]) pane.fire("pointerdown", erasePen(1));
		a.fire("pointerup", erasePen(0));
		const shape = (xs: readonly InkStroke[]) => xs.map(s => s.points.map(p => [p.x, p.y]));
		const once = shape(live(r));
		expect(once).toHaveLength(2);
		b.fire("pointerup", erasePen(0));
		await r.store.flush(PATH);
		const saved = shape(await r.cold());
		expect(saved).toEqual(once);
	});

	it("H7: undo and redo in one pane follow the pieces another pane cut", async () => {
		const a = fakeBoard(), b = fakeBoard(), r = await mount(a, b);
		r.line(a, 100, 100, 300, 100);
		setTipMode("eraser");
		b.fire("pointerdown", erasePen(1));
		b.fire("pointerup", erasePen(0));
		const pieces = ids(live(r));
		expect(pieces).toHaveLength(2);
		a.board.undo();
		a.board.redo();
		await r.store.flush(PATH);
		expect(ids(await r.cold())).toEqual(pieces);
	});

	it("a cut undone in its own pane is gone: undo and redo of the line it cut bring back the whole line", async () => {
		const a = fakeBoard(), r = await mount(a);
		r.line(a, 100, 100, 300, 100);
		const first = ids(live(r));
		setTipMode("eraser");
		a.fire("pointerdown", erasePen(1));
		a.fire("pointerup", erasePen(0));
		expect(live(r)).toHaveLength(2);
		a.board.undo();
		expect(ids(live(r))).toEqual(first);
		setTipMode("nib");
		r.line(a, 100, 300, 300, 300);
		expect(live(r)).toHaveLength(2);
		a.board.undo();
		a.board.undo();
		expect(live(r)).toHaveLength(0);
		a.board.redo();
		expect(ids(live(r))).toEqual(first);
		await r.store.flush(PATH);
		expect(ids(await r.cold())).toEqual(first);
	});
});

describe("a stroke in contact when an owner arrives", () => {
	it("H10: a stroke in contact when a remote owner arrives is kept", async () => {
		const a = fakeBoard(), r = await mount(a);
		r.line(a, 100, 100, 300, 100, { hold: true });
		r.owners["remote.board"] = PATH;
		r.boards.unmountAll();
		await r.pages.flush();
		expect(await r.cold()).toHaveLength(1);
	});

});
