import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const strips = vi.hoisted(() => ({ all: [] as Array<{ host: unknown; destroyed: boolean }> }));
vi.mock("../inline/MobileTools", async (importOriginal) => {
	const actual = (await importOriginal()) as Record<string, unknown>;
	class MobileTools {
		private readonly rec: { host: unknown; destroyed: boolean };
		constructor(_root: unknown, host: unknown) {
			this.rec = { host, destroyed: false };
			strips.all.push(this.rec);
		}
		setCorner(): void {}
		refresh(): void {}
		stale(): boolean {
			return false;
		}
		destroy(): void {
			this.rec.destroyed = true;
		}
	}
	return { ...actual, MobileTools };
});

const notes = vi.hoisted(() => {
	const shown: Array<{ message: unknown; hidden: boolean }> = [];
	class RecNotice {
		readonly containerEl = { addEventListener: () => undefined };
		readonly messageEl = { createDiv: () => ({ createEl: () => ({ addEventListener: () => undefined }) }) };
		hidden = false;
		constructor(readonly message: unknown) {
			shown.push(this);
		}
		hide(): void {
			this.hidden = true;
		}
	}
	return { RecNotice, shown };
});
vi.mock("obsidian", async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), Notice: notes.RecNotice }));

import { inkColorFor, resetInkTheme, setInkReadableOnScreen, setInkThemeOverride } from "../ink/InkTheme";
import type { PenStyle } from "../ink/PenStyle";
import { computeBBox, type InkPoint, type InkStroke } from "../ink/Stroke";
import { StrokeBuilder } from "../ink/StrokeBuilder";
import { getEraserRadiusPx, repaintAllInkOverlays, setEraserRadiusPx, setInlineTool } from "../inline/InkOverlay";
import { hideCursorSurfaces, repaintSurfaces, setPenReticle } from "../inline/InkOverlayToolState";
import { setSideButtonErases, setTipMode, tipMode } from "../inline/TipMode";
import type { MobileToolsHost } from "../inline/MobileToolsHost";
import { nibIsLit } from "../inline/MobileToolsButtons";
import { clearToolPicked, mouseInkEnabled, setMouseInk } from "../inline/MouseInk";
import { resetPenOnlyForTest, setPenOnly, unmountAllPenOnlyGates } from "../inline/PenOnlyTouch";
import { deviceHasNeverSeenAPen, markPenHardwareSeen, penHardwareSeen, penSeenThisSession, type PenToolsMode, resetPenToolsForTest, setPenToolsMode } from "../inline/PenToolsMode";
import { emptyPage, serializePage, type PageData } from "../model/PageData";
import { FakeDoc, FakeEl } from "../testUtils/fakeDom";
import { BoardBand, type BandCanvas } from "./BoardBand";
import { type BoardControllerHost, BoardControllers, type BoardLeaf, type BoardToolsTarget } from "./BoardController";
import type { BoardHead, BoardWet } from "./BoardInkPath";
import { BoardStore, type BoardRead, type BoardStoreHost } from "./BoardStore";
import { mountBoardTools } from "./BoardTools";
import { runGatedCommand } from "../CommandPaletteSplit";
import { DEFAULT_ERASER_RADIUS_PX } from "../ink/EraserSize";
import { HandwritingPlugin } from "../main";
import { installFakeWindow } from "../../test/routerHarness";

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

function fakeWin() {
	const capture = new Map<string, Set<(e: Event) => void>>();
	const isCapture = (o?: boolean | EventListenerOptions) => (typeof o === "boolean" ? o : !!o?.capture);
	const win = {
		addEventListener: (t: string, fn: (e: Event) => void, o?: boolean | AddEventListenerOptions) => {
			if (!isCapture(o)) return;
			if (!capture.has(t)) capture.set(t, new Set());
			capture.get(t)?.add(fn);
		},
		removeEventListener: (t: string, fn: (e: Event) => void, o?: boolean | EventListenerOptions) => {
			if (isCapture(o)) capture.get(t)?.delete(fn);
		},
	};
	const listening = () => [...capture.values()].reduce((n, s) => n + s.size, 0);
	return { win, capture, listening };
}

type FakeWin = ReturnType<typeof fakeWin>;

type FingerBoard = { inside: object; fire: (type: string, fields: object) => boolean };

function finger(fw: FakeWin, fb: FingerBoard, at: object, type: string, fields: object): boolean {
	const e = new Event(type, { cancelable: true });
	let stopped = false;
	Object.defineProperty(e, "stopPropagation", { value: () => void (stopped = true) });
	Object.defineProperty(e, "target", { value: at });
	for (const [k, v] of Object.entries(fields)) Object.defineProperty(e, k, { value: v });
	for (const fn of [...(fw.capture.get(type) ?? [])]) fn(e);
	if (stopped) return false;
	return fb.fire(type, { ...fields, target: at });
}

function fingerContact(fw: FakeWin, fb: FingerBoard, id: number, at: object = fb.inside): boolean[] {
	const p = (x: number, buttons: number, t: number) => ({ pointerId: id, pointerType: "touch", isPrimary: true, clientX: x, clientY: 200, buttons, button: 0, timeStamp: t });
	const held = [{ identifier: id }];
	return [
		finger(fw, fb, at, "pointerdown", p(200, 1, 0)),
		finger(fw, fb, at, "touchstart", { changedTouches: held, touches: held }),
		finger(fw, fb, at, "pointermove", p(260, 1, 8)),
		finger(fw, fb, at, "touchmove", { changedTouches: held, touches: held }),
		finger(fw, fb, at, "pointerup", p(260, 0, 16)),
		finger(fw, fb, at, "touchend", { changedTouches: held, touches: [] }),
	];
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

function fakeStore() {
	const owners: Record<string, string> = {};
	const queued = new Map<string, PageData>();
	const written = new Map<string, PageData>();
	const calls: string[] = [];
	const loads: string[] = [];
	const hold: { read: Promise<void> | null } = { read: null };
	const answers = new Map<string, BoardRead>();
	const notices: string[] = [];
	let n = 0;
	const clock = { now: 0 };
	const host: BoardStoreHost = {
		owners: () => owners,
		saveOwners: () => void calls.push("saveOwners"),
		newId: () => `id${++n}.board`,
		load: async (id) => {
			loads.push(id);
			if (hold.read) await hold.read;
			const answer = answers.get(id);
			if (answer) return answer;
			const data = written.get(id);
			return data ? { data } : null;
		},
		schedule: (id, page) => {
			calls.push(`schedule:${id}`);
			queued.set(id, page);
		},
		saveNow: async (id, page) => {
			calls.push(`saveNow:${id}`);
			written.set(id, page);
			queued.delete(id);
		},
		landed: () => true,
		remove: async () => true,
		exists: () => true,
		setTimer: () => 0,
		clearTimer: () => undefined,
		notice: (text) => void notices.push(text),
		now: () => clock.now,
	};
	return { store: new BoardStore(host), owners, queued, written, calls, loads, hold, answers, notices, clock };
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
	const st = fakeStore();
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
		eraseWholeStrokes: () => true,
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
	return { ...st, host, boards, runFrame, line, editor, layers, active: () => activeLeaf, tools: () => tools };
}

const settle = () => new Promise((r) => setTimeout(r, 0));

afterEach(() => {
	vi.restoreAllMocks();
	for (const spy of spies.splice(0)) expect(spy).toEqual({ data: 0, requestSave: 0, pushHistory: 0, setData: 0, importData: 0 });
});

describe("board controller: mount", () => {
	it("one controller per board leaf, none on other leaves, gone when the leaf closes", async () => {
		const r = rig();
		const fb = fakeBoard();
		const board: BoardLeaf = { view: fakeView("a.canvas", fb) };
		const note: BoardLeaf = { view: { getViewType: () => "markdown", file: { path: "n.md" } } };
		const own = fb.board.undo;
		r.boards.sync([board, note]);
		await settle();
		expect(r.boards.size).toBe(1);
		expect(r.boards.forLeaf(board)?.attachedPath).toBe("a.canvas");
		expect(r.boards.forLeaf(note)).toBeNull();
		expect(fb.listening()).toBeGreaterThan(0);
		expect(fb.listeningTo("pointermove"), "the router's move and the pen hover listener").toBe(2);
		expect(r.tools()).toBe(1);
		expect(fb.board.undo).not.toBe(own);
		r.boards.sync([note]);
		await settle();
		expect(r.boards.size).toBe(0);
		expect(fb.listeningTo("pointermove"), "the pen hover listener stayed on the closed board").toBe(0);
		expect(fb.listening()).toBe(0);
		expect(r.layers).toEqual(["removed"]);
		expect(r.tools()).toBe(0);
		expect(fb.board.undo).toBe(own);
	});

	it("a board shown inside an embed mounts no controller, and the note beside it is left as it was", async () => {
		const r = rig();
		const fb = fakeBoard();
		const appended: unknown[] = [];
		const note: BoardLeaf = { view: { getViewType: () => "markdown", file: { path: "n.md" }, containerEl: { appendChild: (c: unknown) => appended.push(c) } } };
		r.boards.sync([{ view: fakeView("a.canvas", fb, true) }, note]);
		await settle();
		expect(r.boards.size).toBe(0);
		expect(fb.listening()).toBe(0);
		expect(appended).toEqual([]);
	});
});

describe("board controller: host", () => {
	it("a stroke at client (x, y) lands at the board's own posFromClient(x, y) under a moved and zoomed camera", async () => {
		const r = rig();
		const fb = fakeBoard();
		Object.assign(fb.board, { x: 300, y: -120, zoom: 1 });
		r.boards.sync([{ view: fakeView("a.canvas", fb) }]);
		await settle();
		r.line(fb, 500, 350, 700, 450);
		const page = [...r.queued.values()][0];
		const first = page?.strokes[0]?.points[0];
		const want = fb.board.posFromClient({ x: 500, y: 350 });
		expect(want).toEqual({ x: 350, y: -95 });
		expect(Math.abs((first?.x ?? NaN) - want.x)).toBeLessThan(0.5);
		expect(Math.abs((first?.y ?? NaN) - want.y)).toBeLessThan(0.5);
	});
});

describe("board controller: store", () => {
	it("a board with no ink writes nothing through open, pan, settle and close; the first stroke makes the id and the owners row", async () => {
		const r = rig();
		const fb = fakeBoard();
		const leaf = { view: fakeView("a.canvas", fb) };
		r.boards.sync([leaf]);
		await settle();
		for (const x of [100, 900, 5000, 5000, 5000]) {
			fb.board.x = x;
			r.runFrame();
		}
		r.boards.sync([]);
		await settle();
		expect(r.calls).toEqual([]);
		expect(r.owners).toEqual({});
		r.boards.sync([leaf]);
		await settle();
		r.line(fb, 100, 100, 300, 200);
		expect(Object.entries(r.owners)).toEqual([["id1.board", "a.canvas"]]);
		expect(r.calls).toEqual(["saveOwners", "schedule:id1.board"]);
	});

	it("a board with ink opened and closed with no edit writes nothing: not at a leaf switch, not at the pane's close", async () => {
		const r = rig();
		seed(r, "a.canvas");
		const fb = fakeBoard();
		const view = fakeView("a.canvas", fb);
		const leaf = { view };
		r.boards.sync([leaf]);
		await settle();
		fb.board.x = 900;
		r.runFrame();
		await switchTo(view, "b.canvas");
		r.boards.sync([leaf]);
		await settle();
		await switchTo(view, "a.canvas");
		r.boards.sync([leaf]);
		await settle();
		r.boards.sync([]);
		await settle();
		expect(r.loads, "the board's file read at each open").toEqual(["seed.board", "seed.board"]);
		expect(r.calls, "a write with no edit").toEqual([]);
	});
});

describe("board controller: leaf switch", () => {
	it("A to B in one leaf with a stroke live and an ink step on the stack: A's file has both strokes before B loads, B gets none, B's stack is empty", async () => {
		const r = rig();
		const fb = fakeBoard();
		const view = fakeView("a.canvas", fb);
		const leaf = { view };
		r.boards.sync([leaf]);
		await settle();
		r.line(fb, 100, 100, 300, 200);
		const ctl = r.boards.forLeaf(leaf);
		expect(ctl?.depth.done).toBe(1);
		r.line(fb, 100, 300, 300, 400, { hold: true, id: 2 });
		let atLoad: PageData | undefined;
		view.onLoadHook = () => (atLoad = r.written.get("id1.board"));
		await switchTo(view, "b.canvas");
		r.boards.sync([leaf]);
		await settle();
		expect(atLoad?.strokes.length).toBe(2);
		expect(ctl?.attachedPath).toBe("b.canvas");
		expect(Object.values(r.owners)).toEqual(["a.canvas"]);
		expect(r.boards.forLeaf(leaf)?.depth).toEqual({ done: 0, undone: 0 });
		r.line(fb, 100, 100, 300, 200, { id: 3 });
		const b = [...r.queued.entries()].find(([id]) => r.owners[id] === "b.canvas")?.[1];
		const aIds = new Set(atLoad?.strokes.map((s) => s.id));
		expect(b?.strokes.length).toBe(1);
		expect(b?.strokes.some((s) => aIds.has(s.id))).toBe(false);
	});

	it("the board is left before the view's own unload empties it: A's live stroke is written whole, at its page points", async () => {
		const r = rig();
		const fb = fakeBoard();
		Object.assign(fb.board, { x: 300, y: -120, zoom: 1 });
		const view = fakeView("a.canvas", fb);
		view.onUnloadFile = (_file: unknown) => {
			r.calls.push("own");
			Object.assign(fb.board, { x: 0, y: 0, zoom: 0 });
			return Promise.resolve();
		};
		const leaf = { view };
		r.boards.sync([leaf]);
		await settle();
		const first = fb.board.posFromClient({ x: 500, y: 350 });
		const last = fb.board.posFromClient({ x: 700, y: 450 });
		r.line(fb, 500, 350, 700, 450, { hold: true });
		await switchTo(view, "b.canvas");
		const flushed = r.calls.indexOf("saveNow:id1.board");
		expect(flushed).toBeGreaterThanOrEqual(0);
		expect(flushed).toBeLessThan(r.calls.indexOf("own"));
		const strokes = r.written.get("id1.board")?.strokes ?? [];
		expect(strokes.length).toBe(1);
		const pts = strokes[0]?.points ?? [];
		expect(pts.length).toBeGreaterThan(1);
		for (const [got, want] of [
			[pts[0], first],
			[pts[pts.length - 1], last],
		] as const) {
			expect(Math.abs((got?.x ?? NaN) - want.x)).toBeLessThan(0.5);
			expect(Math.abs((got?.y ?? NaN) - want.y)).toBeLessThan(0.5);
		}
	});
});

describe("board controller: a window's hide", () => {
	async function twoWindows() {
		const r = rig();
		const main = { name: "main" } as unknown as Window;
		const pop = { name: "pop-out" } as unknown as Window;
		const fa = fakeBoard();
		const fb = fakeBoard();
		const va = fakeView("a.canvas", fa);
		const vb = fakeView("b.canvas", fb);
		Object.assign(va.containerEl, { ownerDocument: { defaultView: main } });
		Object.assign(vb.containerEl, { ownerDocument: { defaultView: pop } });
		r.boards.sync([{ view: va }, { view: vb }]);
		await settle();
		r.line(fa, 100, 100, 300, 200, { hold: true, id: 1 });
		r.line(fb, 100, 100, 300, 200, { hold: true, id: 2 });
		const inStore = (path: string) => [...r.queued.entries()].find(([id]) => r.owners[id] === path)?.[1].strokes.length ?? 0;
		const lift = (fake: FakeBoard, id: number) =>
			fake.fire("pointerup", { pointerId: id, pointerType: "pen", isPrimary: true, clientX: 300, clientY: 200, pressure: 0, buttons: 0, button: 0, timeStamp: 90, tiltX: 0, tiltY: 0 });
		const endIn = (win?: Window) => (r.boards.finishStrokes as (win?: Window) => void).call(r.boards, win);
		return { r, main, pop, fa, fb, inStore, lift, endIn };
	}

	it("a pop-out's hide ends the pop-out board's stroke, committed, and leaves the main window's stroke drawing", async () => {
		const w = await twoWindows();
		w.endIn(w.pop);
		expect(w.inStore("b.canvas"), "the pop-out board's stroke on the glass did not reach the store").toBe(1);
		expect(w.inStore("a.canvas"), "the pop-out's hide ended the main window's stroke").toBe(0);
		w.lift(w.fa, 1);
		expect(w.inStore("a.canvas"), "the main window's stroke did not go on to its lift").toBe(1);
	});

	it("the main window's hide ends the main window board's stroke, committed, and leaves the pop-out's stroke drawing", async () => {
		const w = await twoWindows();
		w.endIn(w.main);
		expect(w.inStore("a.canvas"), "the main window board's stroke on the glass did not reach the store").toBe(1);
		expect(w.inStore("b.canvas"), "the main window's hide ended the pop-out's stroke").toBe(0);
		w.lift(w.fb, 2);
		expect(w.inStore("b.canvas"), "the pop-out's stroke did not go on to its lift").toBe(1);
	});

	it("quit ends the board strokes in every window", async () => {
		const w = await twoWindows();
		w.endIn();
		expect([w.inStore("a.canvas"), w.inStore("b.canvas")], "a board stroke on the glass at quit did not reach the store").toEqual([1, 1]);
	});

	it("a hide ends the pen's contact as well as its stroke: a finger after it reaches the board, though the pen's lift never came", async () => {
		const w = await twoWindows();
		w.endIn(w.main);
		const finger = (fake: FakeBoard, id: number) =>
			fake.fire("pointerdown", { pointerId: id, pointerType: "touch", isPrimary: true, clientX: 200, clientY: 200, buttons: 1, button: 0, timeStamp: 100 });
		expect(finger(w.fa, 9), "a finger on the hidden window's board after the hide").toBe(true);
		expect(finger(w.fb, 8), "a finger on the pop-out's board, its pen still down").toBe(false);
	});

	it("a board whose pane cannot tell its window is the main window's: the main window's hide ends its stroke", async () => {
		const r = rig();
		const main = { name: "main" } as unknown as Window;
		const fa = fakeBoard();
		r.boards.sync([{ view: fakeView("a.canvas", fa) }]);
		await settle();
		r.line(fa, 100, 100, 300, 200, { hold: true });
		vi.stubGlobal("window", main);
		try {
			(r.boards.finishStrokes as (win?: Window) => void).call(r.boards, main);
		} finally {
			vi.unstubAllGlobals();
		}
		expect([...r.queued.values()].map((p) => p.strokes.length), "the stroke on the glass").toEqual([1]);
	});
});

describe("board controller: undo hookup", () => {
	it("wrapped at mount, put back at unmount; with an editor focused, board ink then Ctrl+Z undoes the ink and the text stays", async () => {
		const r = rig();
		const fb = fakeBoard();
		const own = fb.board.undo;
		const leaf = { view: fakeView("a.canvas", fb) };
		r.boards.sync([leaf]);
		await settle();
		expect(fb.board.undo).not.toBe(own);
		r.editor.focused = true;
		r.line(fb, 100, 100, 300, 200);
		expect(r.active()).toBe(leaf);
		const ctrlZ = () => (r.editor.focused ? r.editor.undo() : fb.board.undo());
		ctrlZ();
		expect(r.editor.text).toBe("typed");
		expect([...r.queued.values()][0]?.strokes.length).toBe(0);
		r.boards.unmountAll();
		expect(fb.board.undo).toBe(own);
		expect(Object.prototype.hasOwnProperty.call(fb.board, "undo")).toBe(true);
	});

	it("a card move, a board undo, then a stroke: Redo shows nothing to redo, and the toolbar repaints at the stroke and at a keyboard undo", async () => {
		const r = rig();
		const toolbar: { target: BoardToolsTarget | null } = { target: null };
		const boards = new BoardControllers({
			...r.host,
			tools: (view, target) => {
				toolbar.target = target;
				return r.host.tools(view, target);
			},
		});
		const fb = fakeBoard();
		boards.sync([{ view: fakeView("a.canvas", fb) }]);
		await settle();
		const target = toolbar.target!;
		let repaints = 0;
		expect(target.watch, "the toolbar cannot hear the board's undo steps").toBeDefined();
		target.watch?.(() => void repaints++);
		fb.board.history.push({ n: 1 });
		fb.board.undo();
		expect(target.canRedo(), "premise: the card move can be redone").toBe(true);
		repaints = 0;
		r.line(fb, 100, 100, 300, 200);
		expect(target.canRedo(), "Redo shown live after the stroke cut board redo").toBe(false);
		expect(repaints, "toolbar repaints at the stroke").toBe(1);
		fb.board.undo();
		expect(target.canRedo(), "the stroke's redo").toBe(true);
		expect(repaints, "toolbar repaints after the keyboard undo").toBe(2);
		boards.unmountAll();
	});
});

describe("board controller: settle", () => {
	it("a pan, then a hold, gives one settle redraw", async () => {
		const r = rig();
		const fb = fakeBoard();
		r.boards.sync([{ view: fakeView("a.canvas", fb) }]);
		await settle();
		const settles = vi.spyOn(BoardBand.prototype, "settle");
		const redraws = vi.spyOn(BoardBand.prototype, "redraw");
		r.runFrame();
		r.runFrame();
		expect(settles).toHaveBeenCalledTimes(0);
		for (const x of [2000, 4000, 6000]) {
			fb.board.x = x;
			r.runFrame();
		}
		for (let i = 0; i < 4; i++) r.runFrame();
		expect(settles).toHaveBeenCalledTimes(1);
		expect(redraws).toHaveBeenCalledTimes(1);
	});
});

describe("board controller: the band settles when the frame changes, camera still", () => {
	function keptRig(r: ReturnType<typeof rig>) {
		const made: BandCanvas[] = [];
		const boards = new BoardControllers({
			...r.host,
			makeCanvas: () => {
				const c = bandCanvas();
				made.push(c);
				return c;
			},
		});
		return { boards, made };
	}
	const setFrame = (fb: ReturnType<typeof fakeBoard>, w: number, h: number) => Object.assign(fb.frame, { right: w, bottom: h, width: w, height: h });
	const shows = (c: BandCanvas) => c.style.display !== "none";
	const covers = (c: BandCanvas, x: number, y: number) => {
		const l = parseFloat(c.style.left);
		const t = parseFloat(c.style.top);
		const w = parseFloat(c.style.width);
		const h = parseFloat(c.style.height);
		return shows(c) && l <= x && t <= y && l + w >= x + 10 && t + h >= y + 5;
	};

	it("the frame grows with the camera still: the band covers the new area, and the ink there shows", async () => {
		const r = rig();
		seed(r, "a.canvas", "seed.board", [strokeAt("far", 3000, 2000)]);
		const { boards, made } = keptRig(r);
		const fb = fakeBoard();
		boards.sync([{ view: fakeView("a.canvas", fb) }]);
		await settle();
		r.runFrame();
		r.runFrame();
		const pen = made[3] as BandCanvas;
		expect(covers(pen, 0, 0), "premise: the seed shows").toBe(true);
		expect(covers(pen, 3000, 2000), "premise: the ink past the first frame is outside the band").toBe(false);
		setFrame(fb, 4000, 3000);
		for (let i = 0; i < 4; i++) r.runFrame();
		expect({ x: fb.board.x, y: fb.board.y, zoom: fb.board.zoom }, "premise: the camera held still").toEqual({ x: 0, y: 0, zoom: 0 });
		expect(covers(pen, 3000, 2000), "the ink in the grown frame's new area").toBe(true);
		boards.unmountAll();
	});

	it("a redraw while hidden, then shown: the ink shows, and a stroke draws", async () => {
		const r = rig();
		seed(r, "a.canvas");
		const { boards, made } = keptRig(r);
		const a = fakeBoard();
		const b = fakeBoard();
		boards.sync([{ view: fakeView("a.canvas", a) }, { view: fakeView("a.canvas", b) }]);
		await settle();
		r.runFrame();
		r.runFrame();
		const pen = made[3] as BandCanvas;
		const penWet = made[4] as BandCanvas;
		setFrame(a, 0, 0);
		r.runFrame();
		r.runFrame();
		r.line(b, 100, 300, 300, 400, { id: 2 });
		expect(r.store.strokes("a.canvas").length, "premise: B's stroke is in the copy").toBe(2);
		expect(shows(pen), "premise: A's redraw while hidden took its band down").toBe(false);
		setFrame(a, 800, 600);
		for (let i = 0; i < 4; i++) r.runFrame();
		expect(covers(pen, 0, 0), "A's ink once shown, camera still").toBe(true);
		r.line(a, 500, 350, 600, 400, { hold: true });
		expect(shows(penWet), "A's live stroke draws on a shown wet canvas").toBe(true);
		a.fire("pointerup", { pointerId: 1, pointerType: "pen", isPrimary: true, clientX: 600, clientY: 400, pressure: 0.5, buttons: 0, button: 0, timeStamp: 80, tiltX: 0, tiltY: 0 });
		expect(r.store.strokes("a.canvas").length, "A's stroke lands in the copy").toBe(3);
		boards.unmountAll();
	});
});

describe("board controller: the .canvas stays byte-same", () => {
	it("open, ink, undo, redo, pan, switch and close: no data read or write, no save, no history push on the board", async () => {
		const r = rig();
		const fb = fakeBoard();
		const view = fakeView("a.canvas", fb);
		const leaf = { view };
		r.boards.sync([leaf]);
		await settle();
		r.line(fb, 100, 100, 300, 200);
		fb.board.undo();
		fb.board.redo();
		fb.board.x = 4000;
		r.runFrame();
		r.runFrame();
		await switchTo(view, "b.canvas");
		r.boards.sync([leaf]);
		await settle();
		r.boards.sync([]);
		await settle();
		expect(fb.spy).toEqual({ data: 0, requestSave: 0, pushHistory: 0, setData: 0, importData: 0 });
	});
});

describe("board controller: a pen on the board tells the toolbar", () => {
	const pen = (fields: object = {}) => ({ pointerId: 7, pointerType: "pen", isPrimary: true, clientX: 100, clientY: 100, pressure: 0.5, buttons: 0, button: -1, timeStamp: 0, ...fields });
	const mouse = (fields: object = {}) => ({ ...pen(fields), pointerType: "mouse" });

	beforeEach(() => {
		strips.all.length = 0;
		resetPenToolsForTest();
		setMouseInk(false);
		clearToolPicked();
	});

	afterEach(() => {
		resetPenToolsForTest();
		setMouseInk(false);
		setInlineTool("pen");
	});

	async function open() {
		const r = rig();
		const fb = fakeBoard();
		r.boards.sync([{ view: fakeView("a.canvas", fb) }]);
		await settle();
		return { r, fb };
	}

	const told = () => ({ hardware: penHardwareSeen(), seen: penSeenThisSession() });

	it("a pen contact on the board marks the pen hardware and raises the toolbar", async () => {
		const { r, fb } = await open();
		expect(told(), "premise: no pen yet").toEqual({ hardware: false, seen: false });
		fb.fire("pointerdown", pen({ buttons: 1, button: 0 }));
		expect(told(), "a pen touched the board and nothing was told").toEqual({ hardware: true, seen: true });
		fb.fire("pointerup", pen());
		r.boards.unmountAll();
	});

	it("a pen hovering the board marks the pen hardware and raises the toolbar", async () => {
		const { r, fb } = await open();
		fb.fire("pointermove", pen());
		expect(told(), "a pen hovered the board and nothing was told").toEqual({ hardware: true, seen: true });
		r.boards.unmountAll();
	});

	it("a mouse with mouse ink off raises nothing, hovering or clicking", async () => {
		const { r, fb } = await open();
		expect(mouseInkEnabled(), "premise: mouse ink is off").toBe(false);
		fb.fire("pointermove", mouse());
		fb.fire("pointerdown", mouse({ buttons: 1, button: 0 }));
		fb.fire("pointerup", mouse());
		expect(told(), "a plain mouse on the board raised the pen toolbar").toEqual({ hardware: false, seen: false });
		r.boards.unmountAll();
	});

	it("auto toolbar mode: a pen on the board brings its toolbar out with the pen and highlighter buttons lit", async () => {
		setPenToolsMode("auto");
		const parent = new FakeEl("div", new FakeDoc());
		const r = rig();
		const fb = fakeBoard();
		const host: BoardControllerHost = { ...r.host, tools: (_view, target) => mountBoardTools(parent as unknown as HTMLElement, target, () => {}, () => {}) };
		const boards = new BoardControllers(host);
		boards.sync([{ view: fakeView("a.canvas", fb) }]);
		await settle();
		const live = () => strips.all.filter((s) => !s.destroyed);
		expect(live(), "premise: auto mode with no pen shows no toolbar").toHaveLength(0);
		r.line(fb, 100, 100, 200, 150);
		const strip = live()[0];
		expect(strip, "a pen drew on the board in auto mode and no toolbar came out").toBeDefined();
		const stripHost = strip!.host as MobileToolsHost;
		setInlineTool("pen");
		const penLit = nibIsLit(stripHost, "pen");
		setInlineTool("highlighter");
		const highlighterLit = nibIsLit(stripHost, "highlighter");
		expect({ penLit, highlighterLit }, "the board's nib buttons stayed dark for a pen user").toEqual({ penLit: true, highlighterLit: true });
		boards.unmountAll();
		expect(live(), "the toolbar stayed up after the board closed").toHaveLength(0);
	});
});

describe("board controller: the eraser ring under the nib, as on notes", () => {
	const CONTACT_RING = "handwriting-eraser-cursor";
	const HOVER_RING = "handwriting-pen-cursor handwriting-pen-hover-eraser";
	const pen = (x: number, y: number, fields: object = {}) => ({ pointerId: 7, pointerType: "pen", isPrimary: true, clientX: x, clientY: y, pressure: 0.5, buttons: 1, button: 0, timeStamp: 0, tiltX: 0, tiltY: 0, ...fields });
	const air = (x: number, y: number, fields: object = {}) => pen(x, y, { pressure: 0, buttons: 0, button: -1, ...fields });
	const mouseAir = (x: number, y: number) => air(x, y, { pointerId: 1, pointerType: "mouse" });

	const reset = () => {
		resetPenToolsForTest();
		setMouseInk(false);
		clearToolPicked();
		setTipMode("nib");
		setSideButtonErases(false);
		setPenReticle(true);
		setEraserRadiusPx(DEFAULT_ERASER_RADIUS_PX);
	};
	beforeEach(reset);
	afterEach(() => {
		reset();
		setInlineTool("pen");
	});

	function realCommands(): (id: string) => void {
		type Cmd = { id: string; callback?: () => void };
		const registry = new Map<string, Cmd>();
		const plugin = Object.create(HandwritingPlugin.prototype) as {
			addCommand(command: Cmd): unknown;
			settings: Record<string, unknown>;
			gatedCommandDefs: Map<string, unknown>;
			persistSettings(): Promise<void>;
			registerCommands(deps: Parameters<HandwritingPlugin["registerCommands"]>[0]): void;
		};
		plugin.addCommand = (command) => {
			registry.set(command.id, command);
			return command;
		};
		plugin.settings = { colorSizeCommands: false, devDiagnostics: false, mouseInk: mouseInkEnabled(), eraserRadiusPx: getEraserRadiusPx() };
		plugin.gatedCommandDefs = new Map();
		plugin.persistSettings = async () => undefined;
		const quiet = (): void => {};
		plugin.registerCommands({
			TRACE_UPLOAD_URL: "",
			loadedBuild: (version) => ({ version, sourceCommit: "", sourceTree: "", dirtyStatus: "", verified: false }),
			penInkCommandHost: { tool: () => "pen", tipMode: () => false, pickPen: quiet, afterFlip: quiet },
			penToggleNoticeText: (on) => String(on),
			platformOs: () => "",
			showPenToggleNotice: quiet,
			showEraserToggleNotice: quiet,
			showLassoToggleNotice: quiet,
			showSpaceToggleNotice: quiet,
			showPanToggleNotice: quiet,
			showMouseInkToggleNotice: quiet,
		});
		return (id) => {
			if (runGatedCommand(`handwriting:${id}`)) return;
			const command = registry.get(id);
			expect(command?.callback, `no command ${id} was registered`).toBeTypeOf("function");
			command?.callback?.();
		};
	}

	async function open(zoom = 0, tools?: PenToolsMode) {
		const r = rig();
		let t = 0;
		r.host.now = () => t;
		if (tools) {
			setPenToolsMode(tools);
			const parent = new FakeEl("div", new FakeDoc());
			r.host.tools = (_view, target) => mountBoardTools(parent as unknown as HTMLElement, target, () => {}, () => {});
			setEraserRadiusPx(10);
			r.host.eraserRadiusPx = () => getEraserRadiusPx();
		}
		const fb = fakeBoard();
		fb.board.zoom = zoom;
		const body = new FakeEl("body", new FakeDoc());
		Object.assign(fb.board.wrapperEl, { ownerDocument: { body } });
		const view = fakeView("a.canvas", fb);
		const leaf: BoardLeaf = { view };
		r.boards.sync([leaf]);
		await settle();
		let run: ((id: string) => void) | null = null;
		return { r, fb, body, view, leaf, clock: (ms: number) => void (t += ms), cmd: (id: string) => (run ??= realCommands())(id) };
	}
	type Open = Awaited<ReturnType<typeof open>>;

	function ringOf(body: FakeEl) {
		const el = body.children.find((c) => c.className.includes("eraser"));
		if (!el || el.style.display !== "block") return null;
		return { cls: el.className, width: el.style.width, height: el.style.height, transform: el.style.transform, position: el.style.position };
	}

	const ringAt = (x: number, y: number, cls: string, r = 10) => ({ cls, width: `${r * 2}px`, height: `${r * 2}px`, transform: `translate(${x - r}px, ${y - r}px)`, position: "fixed" });

	const contact = (o: Open) => {
		setTipMode("eraser");
		o.fb.fire("pointerdown", pen(400, 300));
	};
	const hover = (o: Open) => {
		setTipMode("eraser");
		o.fb.fire("pointermove", air(400, 300));
	};
	const mouseHover = (o: Open) => {
		setMouseInk(true);
		setTipMode("eraser");
		o.fb.fire("pointermove", mouseAir(400, 300));
	};
	const mouseHoverPenDevice = (o: Open) => {
		markPenHardwareSeen();
		mouseHover(o);
	};

	it.each([
		{ name: "the Eraser tool in contact", act: contact, want: ringAt(400, 300, CONTACT_RING) },
		{
			name: "a barrel erase in contact (side button set to erase)",
			act: (o: Open) => {
				setSideButtonErases(true);
				o.fb.fire("pointerdown", pen(400, 300, { buttons: 3 }));
			},
			want: ringAt(400, 300, CONTACT_RING),
		},
		{
			name: "an erase contact's move: the ring follows the nib",
			act: (o: Open) => {
				contact(o);
				o.fb.fire("pointermove", pen(460, 330, { timeStamp: 8 }));
			},
			want: ringAt(460, 330, CONTACT_RING),
		},
		{ name: "a pen hovering in Eraser mode", act: hover, want: ringAt(400, 300, HOVER_RING) },
		{
			name: "a mouse hovering with mouse ink on, in Eraser mode",
			act: (o: Open) => {
				setMouseInk(true);
				setTipMode("eraser");
				o.fb.fire("pointermove", mouseAir(400, 300));
			},
			want: ringAt(400, 300, HOVER_RING),
		},
		{
			name: "a mouse's hover ring outlasts the pen's wait: a mouse cannot leave hover range unseen",
			act: (o: Open) => {
				setMouseInk(true);
				setTipMode("eraser");
				o.fb.fire("pointermove", mouseAir(400, 300));
				o.clock(5000);
				o.r.runFrame();
			},
			want: ringAt(400, 300, HOVER_RING),
		},
		{
			name: "the pen cursor setting off: no ring in the air, the contact's ring stays",
			act: (o: Open) => {
				setPenReticle(false);
				setTipMode("eraser");
				o.fb.fire("pointermove", air(380, 280));
				expect(ringOf(o.body), "a hover ring with the pen cursor off").toBeNull();
				o.fb.fire("pointerdown", pen(400, 300));
			},
			want: ringAt(400, 300, CONTACT_RING),
		},
	])("shows: $name", async ({ act, want }) => {
		const o = await open();
		act(o);
		expect(ringOf(o.body)).toEqual(want);
		o.r.boards.unmountAll();
	});

	it.each([
		{ name: "50%", zoom: -1 },
		{ name: "200%", zoom: 1 },
	])("the ring is the circle that erases, centred on the contact, at board zoom $name", async ({ zoom }) => {
		const o = await open(zoom);
		o.r.line(o.fb, 300, 307, 500, 307);
		o.r.line(o.fb, 300, 313, 500, 313, { id: 2 });
		const [near, far] = o.r.store.strokes("a.canvas");
		expect(far, "premise: two lines on the board").toBeDefined();
		setTipMode("eraser");
		o.fb.fire("pointerdown", pen(400, 300));
		expect(ringOf(o.body)).toEqual(ringAt(400, 300, CONTACT_RING));
		o.fb.fire("pointerup", pen(400, 300, { buttons: 0, timeStamp: 40 }));
		expect(o.r.store.strokes("a.canvas").map((s) => s.id)).toEqual([far!.id]);
		expect(near!.id).not.toBe(far!.id);
		o.r.boards.unmountAll();
	});

	it.each([
		{ name: "the lift", show: contact, hide: (o: Open) => void o.fb.fire("pointerup", pen(400, 300, { buttons: 0, timeStamp: 40 })) },
		{ name: "a pointercancel", show: contact, hide: (o: Open) => void o.fb.fire("pointercancel", pen(400, 300, { buttons: 0 })) },
		{
			name: "the pen out of hover range with no leave: gone at the notes' 1 s wait, not before",
			show: hover,
			hide: (o: Open) => {
				o.clock(999);
				o.r.runFrame();
				expect(ringOf(o.body), "gone before the wait").not.toBeNull();
				o.clock(1);
				o.r.runFrame();
			},
		},
		{ name: "the pen leaving the board", show: hover, hide: (o: Open) => void o.fb.fire("pointerleave", { pointerId: 7, pointerType: "pen", relatedTarget: null }) },
		{
			name: "a tool change with the pen in the air",
			show: hover,
			hide: (o: Open) => {
				setTipMode("nib");
				o.r.runFrame();
			},
		},
		{
			name: "a tool change mid-erase (the toolbar ends the stroke)",
			tools: "show" as const,
			show: contact,
			hide: (o: Open) => o.cmd("inline-tool-eraser"),
		},
		{
			name: "a pan under the hovering pen",
			show: hover,
			hide: (o: Open) => {
				o.fb.board.x += 40;
				o.r.runFrame();
			},
		},
		{ name: "the leaf switching to another board", show: hover, hide: (o: Open) => switchTo(o.view, "b.canvas") },
		{ name: "the leaf closing", show: hover, hide: (o: Open) => void o.r.boards.sync([]) },
	])("hides: $name", async ({ show, hide, tools }: { show: (o: Open) => void; hide: (o: Open) => unknown; tools?: PenToolsMode }) => {
		const o = await open(0, tools);
		show(o);
		expect(ringOf(o.body), "premise: the ring is on screen").not.toBeNull();
		await hide(o);
		expect(ringOf(o.body)).toBeNull();
		o.r.boards.unmountAll();
	});

	const mouseDown = (x: number, y: number) => pen(x, y, { pointerId: 1, pointerType: "mouse" });

	for (const { name, show, hide, tools } of [
		{
			name: "a mouse erase that leaves the board with no capture, to be released outside it",
			show: (o: Open) => {
				o.fb.board.wrapperEl.setPointerCapture = () => {
					throw new Error("no capture");
				};
				setMouseInk(true);
				setTipMode("eraser");
				o.fb.fire("pointerdown", mouseDown(400, 300));
			},
			hide: (o: Open) => void o.fb.fire("pointerleave", { pointerId: 1, pointerType: "mouse", relatedTarget: null }),
		},
		{ name: "an erase contact whose pointer capture is lost", show: contact, hide: (o: Open) => void o.fb.fire("lostpointercapture", { pointerId: 7, pointerType: "pen" }) },
		{
			name: "a tool change by command with the toolbar hidden, the mouse resting (Eraser to Lasso)",
			tools: "hide" as const,
			show: mouseHover,
			hide: (o: Open) => o.cmd("inline-tool-lasso"),
		},
		{
			name: "mouse ink turned off by its command with the toolbar hidden, the mouse resting",
			tools: "hide" as const,
			show: mouseHoverPenDevice,
			hide: (o: Open) => o.cmd("mouse-ink-toggle"),
		},
		{
			name: "mouse ink turned off by its command with a pen resting in the air (the notes' hide, heard with the toolbar hidden)",
			tools: "hide" as const,
			show: (o: Open) => {
				setMouseInk(true);
				hover(o);
			},
			hide: (o: Open) => o.cmd("mouse-ink-toggle"),
		},
		{
			name: "mouse ink off under a resting mouse, seen by the board's own frame with no toolbar module to tell it",
			show: mouseHoverPenDevice,
			hide: (o: Open) => {
				setMouseInk(false);
				o.r.runFrame();
			},
		},
	] as Array<{ name: string; show: (o: Open) => void; hide: (o: Open) => unknown; tools?: PenToolsMode }>) it(`hides with no pointer event: ${name}`, async () => {
		const o = await open(0, tools);
		show(o);
		expect(ringOf(o.body), "premise: the ring is on screen").not.toBeNull();
		await hide(o);
		expect(ringOf(o.body)).toBeNull();
		o.r.boards.unmountAll();
	});

	it("a ring taken off at a lost capture comes back with the erase's next move, and goes at its lift", async () => {
		const o = await open();
		contact(o);
		o.fb.fire("lostpointercapture", { pointerId: 7, pointerType: "pen" });
		expect(ringOf(o.body), "the ring stayed with the capture gone").toBeNull();
		o.fb.fire("pointermove", pen(430, 320, { timeStamp: 8 }));
		expect(ringOf(o.body), "the erase went on and showed no ring").toEqual(ringAt(430, 320, CONTACT_RING));
		o.fb.fire("pointerup", pen(430, 320, { buttons: 0, timeStamp: 40 }));
		o.fb.fire("lostpointercapture", { pointerId: 7, pointerType: "pen" });
		expect(ringOf(o.body)).toBeNull();
		o.r.boards.unmountAll();
	});

	it("hides the old pane's ring when the focus goes to another pane and both panes stay open", async () => {
		const r = rig();
		const panes = ["a.canvas", "b.canvas"].map((path) => {
			const fb = fakeBoard();
			const body = new FakeEl("body", new FakeDoc());
			Object.assign(fb.board.wrapperEl, { ownerDocument: { body } });
			const leaf: BoardLeaf = { view: fakeView(path, fb) };
			return { fb, body, leaf };
		});
		const [a, b] = panes as [(typeof panes)[number], (typeof panes)[number]];
		const leaves = [a.leaf, b.leaf];
		r.boards.sync(leaves);
		await settle();
		const focus = (leaf: BoardLeaf): void => (r.boards as unknown as { leafActive?(leaf: unknown): void }).leafActive?.(leaf);
		setMouseInk(true);
		setTipMode("eraser");
		a.fb.fire("pointermove", mouseAir(400, 300));
		expect(ringOf(a.body), "premise: the resting mouse's ring is on pane A").toEqual(ringAt(400, 300, HOVER_RING));
		focus(a.leaf);
		expect(ringOf(a.body), "the focused pane lost its own ring").not.toBeNull();
		focus(b.leaf);
		r.boards.sync(leaves);
		await settle();
		expect(r.boards.size, "premise: both panes are still open").toBe(2);
		expect(ringOf(a.body), "pane A kept its ring after the focus left it").toBeNull();
		a.fb.fire("pointermove", mouseAir(410, 300));
		expect(ringOf(a.body)).toEqual(ringAt(410, 300, HOVER_RING));
		r.boards.unmountAll();
	});

	for (const { name, show, cls } of [
		{ name: "a resting mouse's hover ring", show: mouseHover, cls: HOVER_RING },
		{ name: "the ring of an erase contact held still", show: contact, cls: CONTACT_RING },
	]) it(`the eraser size command redraws ${name} at the new size, with no pointer event`, async () => {
		const o = await open(0, "hide");
		show(o);
		expect(ringOf(o.body), "premise: the ring at the 10 px eraser").toEqual(ringAt(400, 300, cls));
		o.cmd("eraser-size-cycle");
		const r = getEraserRadiusPx();
		expect(r, "premise: the command changed the eraser's size").not.toBe(10);
		o.r.runFrame();
		expect(ringOf(o.body)).toEqual(ringAt(400, 300, cls, r));
		o.r.boards.unmountAll();
	});

	for (const { name, show, cls } of [
		{ name: "a resting mouse's hover ring", show: mouseHover, cls: HOVER_RING },
		{ name: "the ring of an erase contact held still", show: contact, cls: CONTACT_RING },
	]) it(`the eraser size command redraws ${name} for a change of under a hundredth of a px: saved at 13.991 px, set to 14`, async () => {
		const o = await open(0, "hide");
		setEraserRadiusPx(13.991);
		show(o);
		expect(ringOf(o.body), "premise: the ring at the 13.991 px eraser").toEqual(ringAt(400, 300, cls, 13.991));
		o.cmd("eraser-size-cycle");
		expect(getEraserRadiusPx(), "premise: the command set the eraser to 14 px").toBe(14);
		o.r.runFrame();
		expect(ringOf(o.body), "the ring kept the old size").toEqual(ringAt(400, 300, cls, 14));
		o.r.boards.unmountAll();
	});

	for (const { name, show, cls } of [
		{ name: "a resting mouse's hover ring", show: mouseHover, cls: HOVER_RING },
		{ name: "the ring of an erase contact held still", show: contact, cls: CONTACT_RING },
	]) it(`${name} is drawn once for one size change, and not again on the frames where nothing changed`, async () => {
		const zoom = -0.5;
		const scale = 2 ** zoom;
		expect((13.991 / scale) * scale, "premise: 13.991 px does not come back whole at this zoom").not.toBe(13.991);
		expect((14 / scale) * scale, "premise: 14 px does not come back whole at this zoom").not.toBe(14);
		const o = await open(zoom, "hide");
		setEraserRadiusPx(13.991);
		show(o);
		const el = o.body.children.find((c) => c.className.includes("eraser"));
		expect(ringOf(o.body), "premise: the ring at the 13.991 px eraser").toEqual(ringAt(400, 300, cls, (13.991 / scale) * scale));
		const draws = vi.spyOn(el as FakeEl, "setCssStyles");
		for (let i = 0; i < 5; i++) o.r.runFrame();
		expect(draws, "a still ring of one size was drawn again").not.toHaveBeenCalled();
		o.cmd("eraser-size-cycle");
		for (let i = 0; i < 5; i++) o.r.runFrame();
		expect(ringOf(o.body), "the ring kept the old size").toEqual(ringAt(400, 300, cls, (14 / scale) * scale));
		expect(draws, "one size change, so one draw").toHaveBeenCalledTimes(1);
		o.r.boards.unmountAll();
	});

	function unloadPlugin(boards: BoardControllers): void {
		const classList = { add: () => undefined, remove: () => undefined, contains: () => false, toggle: () => false };
		const undoWindow = installFakeWindow();
		vi.stubGlobal("document", { body: { classList }, documentElement: { classList }, querySelectorAll: () => [], querySelector: () => null });
		const plugin = Object.create(HandwritingPlugin.prototype) as Record<string, unknown>;
		Object.assign(plugin, {
			app: { workspace: { iterateAllLeaves: () => undefined } },
			unloaded: false,
			notePaper: null,
			pendingRecycle: new Map(),
			declaimTimers: new Map(),
			pdfStore: { cancelPendingDeletes: () => undefined },
			boardStore: { cancelPendingDeletes: () => undefined },
			boards,
			finishPersistence: async () => undefined,
		});
		try {
			(plugin.onunload as () => void).call(plugin);
		} finally {
			vi.unstubAllGlobals();
			undoWindow();
		}
	}

	it("the plugin unloading takes the ring's element off the page and its ears off the tool state", async () => {
		const before = hideCursorSurfaces.size;
		const o = await open(0, "hide");
		mouseHoverPenDevice(o);
		expect(ringOf(o.body), "premise: the ring is on screen").not.toBeNull();
		expect(hideCursorSurfaces.size, "an open board with its toolbar hidden does not hear mouse ink going off").toBe(before + 1);
		unloadPlugin(o.r.boards);
		expect(o.r.boards.size, "premise: the unload took the board's controller down").toBe(0);
		const left = () => o.body.children.filter((c) => c.className.includes("eraser")).length;
		expect(left(), "the ring's element stayed on the page").toBe(0);
		expect(hideCursorSurfaces.size, "the closed board still hears the tool state").toBe(before);
		o.cmd("inline-tool-lasso");
		o.cmd("mouse-ink-toggle");
		expect(left()).toBe(0);
	});
});

function paintedCanvas(painted: string[]): BandCanvas {
	const ctx = new Proxy({}, {
		get: () => () => undefined,
		set: (_t, key, value) => {
			if (key === "strokeStyle" || key === "fillStyle") painted.push(String(value));
			return true;
		},
	});
	return { ...bandCanvas(), getContext: () => ctx as CanvasRenderingContext2D };
}

describe("board controller: a lit Pen on a device that has never seen a pen", () => {
	afterEach(() => {
		resetPenToolsForTest();
		clearToolPicked();
		setMouseInk(false);
	});

	it("draws with the mouse, as on notes: mouse ink off, the Pen picked, a left-button drag on the board makes ink", async () => {
		resetPenToolsForTest();
		setMouseInk(false);
		setInlineTool("pen");
		expect(deviceHasNeverSeenAPen(), "premise: this device has never seen a pen").toBe(true);
		const r = rig();
		const fb = fakeBoard();
		r.boards.sync([{ view: fakeView("a.canvas", fb) }]);
		await settle();
		const at = (x: number, y: number, t: number, buttons: number) => ({ pointerId: 1, pointerType: "mouse", isPrimary: true, clientX: x, clientY: y, pressure: buttons ? 0.5 : 0, buttons, button: 0, timeStamp: t, tiltX: 0, tiltY: 0 });
		const reached = fb.fire("pointerdown", at(300, 300, 0, 1));
		for (let i = 1; i <= 4; i++) fb.fire("pointermove", at(300 + i * 20, 300 + i * 10, i * 8, 1));
		fb.fire("pointerup", at(380, 340, 40, 0));
		expect(reached, "the mouse's down went to the board, not the ink").toBe(false);
		expect(r.store.strokes("a.canvas"), "the drag made no ink").toHaveLength(1);
		r.boards.unmountAll();
	});
});

describe("board controller: a theme switch repaints the board's ink (M20)", () => {
	afterEach(() => {
		resetInkTheme();
		resetPenToolsForTest();
	});

	it("with a board open, repaintAllInkOverlays() redraws its saved ink in the new theme's colours, and nothing once it closes", async () => {
		setInkReadableOnScreen(true);
		setPenToolsMode("show");
		const saved = { color: "#000000", tool: "pen" } as const;
		setInkThemeOverride(true);
		const dark = inkColorFor(saved);
		setInkThemeOverride(false);
		const light = inkColorFor(saved);
		expect(dark, "premise: a black pen reads differently on a dark page").not.toBe(light);
		const r = rig();
		seed(r, "a.canvas");
		const painted: string[] = [];
		const parent = new FakeEl("div", new FakeDoc());
		const host: BoardControllerHost = {
			...r.host,
			makeCanvas: () => paintedCanvas(painted),
			tools: (_view, target) => mountBoardTools(parent as unknown as HTMLElement, target, () => {}, () => {}),
		};
		const boards = new BoardControllers(host);
		boards.sync([{ view: fakeView("a.canvas", fakeBoard()) }]);
		await settle();
		expect(painted, "premise: the board drew its saved ink at open in the light theme's colour").toContain(light);
		setInkThemeOverride(true);
		painted.length = 0;
		repaintAllInkOverlays();
		expect(painted, "a theme switch with a board open left its ink in the old theme's colours").toContain(dark);
		expect(painted, "the repaint drew the old theme's colour as well").not.toContain(light);
		boards.unmountAll();
		painted.length = 0;
		repaintAllInkOverlays();
		expect(painted, "a closed board still repainted on a theme switch").toEqual([]);
	});
});

function seed(r: ReturnType<typeof rig>, path: string, id = "seed.board", more: InkStroke[] = []): void {
	r.owners[id] = path;
	r.written.set(id, { ...emptyPage(id), surface: "canvas-board", boardPaths: [path], strokes: [strokeAt("s0", 0, 0), ...more] } as PageData);
}

function strokeAt(id: string, x: number, y: number): InkStroke {
	const points: InkPoint[] = [{ x, y, pressure: 0.5, t: 0 }, { x: x + 10, y: y + 5, pressure: 0.5, t: 8 }];
	return { id, tool: "pen", color: "#000000", width: 2, createdAt: 1, points, bbox: computeBBox(points, 4) } as unknown as InkStroke;
}

const idOf = (r: ReturnType<typeof rig>, path: string): string => Object.keys(r.owners).find((id) => r.owners[id] === path) ?? "";

describe("board controller: new ink carries the ink generation, old ink is saved as it was", () => {
	it("a new board stroke saves gen 1; the board's old stroke with no gen is saved again byte for byte, no field added", async () => {
		const r = rig();
		const fb = fakeBoard();
		seed(r, "a.canvas");
		const before = JSON.parse(serializePage(r.written.get("seed.board") as PageData)) as { strokes: Array<Record<string, unknown>> };
		expect("gen" in (before.strokes[0] ?? {}), "premise: the seeded stroke has no gen").toBe(false);
		r.boards.sync([{ view: fakeView("a.canvas", fb) }]);
		await settle();
		r.line(fb, 100, 100, 300, 200);
		const page = r.queued.get("seed.board");
		expect(page?.strokes.map((s) => s.id), "premise: the old stroke and one new one").toHaveLength(2);
		const saved = JSON.parse(serializePage(page as PageData)) as { strokes: Array<Record<string, unknown>> };
		const old = saved.strokes.find((s) => s.id === "s0");
		const fresh = saved.strokes.find((s) => s.id !== "s0");
		expect(fresh?.gen, "the new board stroke's saved gen").toBe(1);
		expect(old, "the old stroke as saved again").toEqual(before.strokes[0]);
		expect(JSON.stringify(old), "the old stroke's saved bytes").toBe(JSON.stringify(before.strokes[0]));
	});
});

describe("board controller: one ink copy per board, shared by its panes", () => {
	it("pane A inks, then pane B opens the same board before the write lands: B shows the stroke, and A's next stroke keeps both", async () => {
		const r = rig();
		const a = fakeBoard();
		const leafA = { view: fakeView("a.canvas", a) };
		r.boards.sync([leafA]);
		await settle();
		r.line(a, 100, 100, 300, 200);
		const id = idOf(r, "a.canvas");
		expect(r.written.has(id), "the write landed before B opened").toBe(false);
		const drawn = vi.spyOn(BoardBand.prototype, "redraw");
		r.boards.sync([leafA, { view: fakeView("a.canvas", fakeBoard()) }]);
		await settle();
		expect(drawn.mock.calls.map((c) => c[0].length), "B's board at open").toEqual([1]);
		expect(r.loads, "B read the file again").toEqual([]);
		r.line(a, 100, 300, 300, 400);
		expect(r.queued.get(id)?.strokes).toHaveLength(2);
	});

	it("B closes, then A inks: nothing is lost", async () => {
		const r = rig();
		const a = fakeBoard();
		const leafA = { view: fakeView("a.canvas", a) };
		r.boards.sync([leafA]);
		await settle();
		r.line(a, 100, 100, 300, 200);
		const id = idOf(r, "a.canvas");
		r.written.set(id, r.queued.get(id) as PageData);
		r.queued.delete(id);
		r.boards.sync([leafA, { view: fakeView("a.canvas", fakeBoard()) }]);
		await settle();
		r.boards.sync([leafA]);
		await settle();
		r.line(a, 100, 300, 300, 400);
		expect(r.queued.get(id)?.strokes).toHaveLength(2);
	});

	it("two panes open a board with ink at once: its file is read once, and both show its stroke", async () => {
		const r = rig();
		seed(r, "a.canvas");
		const drawn = vi.spyOn(BoardBand.prototype, "redraw");
		r.boards.sync([{ view: fakeView("a.canvas", fakeBoard()) }, { view: fakeView("a.canvas", fakeBoard()) }]);
		await settle();
		expect(r.loads).toEqual(["seed.board"]);
		expect(drawn.mock.calls.map((c) => c[0].length)).toEqual([1, 1]);
	});

	it("when the last pane closes, the board opened again reads its file again", async () => {
		const r = rig();
		seed(r, "a.canvas");
		r.boards.sync([{ view: fakeView("a.canvas", fakeBoard()) }]);
		await settle();
		r.boards.sync([]);
		await settle();
		const page = r.written.get("seed.board") as PageData;
		const synced = { ...page.strokes[0], id: "s1" } as InkStroke;
		r.written.set("seed.board", { ...page, strokes: [...page.strokes, synced] });
		const drawn = vi.spyOn(BoardBand.prototype, "redraw");
		r.boards.sync([{ view: fakeView("a.canvas", fakeBoard()) }]);
		await settle();
		expect(r.loads).toEqual(["seed.board", "seed.board"]);
		expect(drawn.mock.calls.map((c) => c[0].length)).toEqual([2]);
	});

	it("a board's file read lands after its pane has closed: no ink is drawn, no toolbar is left up, and the store keeps no copy", async () => {
		const r = rig();
		seed(r, "a.canvas");
		let land = (): void => undefined;
		r.hold.read = new Promise<void>((go) => (land = go));
		const drawn = vi.spyOn(BoardBand.prototype, "redraw");
		r.boards.sync([{ view: fakeView("a.canvas", fakeBoard()) }]);
		await settle();
		expect(r.loads, "the read is out").toEqual(["seed.board"]);
		r.boards.sync([]);
		land();
		await settle();
		await settle();
		expect(drawn, "ink drawn").not.toHaveBeenCalled();
		expect(r.tools(), "toolbars up").toBe(0);
		expect(r.store.strokes("a.canvas"), "the store's copy").toEqual([]);
	});
});

describe("board controller: Pen only", () => {
	beforeEach(() => resetPenOnlyForTest());
	afterEach(() => {
		unmountAllPenOnlyGates();
		resetPenOnlyForTest();
	});

	it("with Pen only on, a finger on the board is eaten from down to lift; switched off, the next finger reaches the board", async () => {
		const r = rig();
		const fw = fakeWin();
		const fb = fakeBoard(fw.win);
		r.boards.sync([{ view: fakeView("a.canvas", fb) }]);
		await settle();
		setPenOnly(true);
		expect(fingerContact(fw, fb, 5), "a finger reached the board with Pen only on").toEqual([false, false, false, false, false, false]);
		setPenOnly(false);
		expect(fingerContact(fw, fb, 6), "a finger was eaten with Pen only off").toEqual([true, true, true, true, true, true]);
		setPenOnly(true);
		expect(fingerContact(fw, fb, 7).some(Boolean), "a finger reached the board with Pen only on again").toBe(false);
		expect(r.queued.size).toBe(0);
	});

	it("each board's gate is on its own window, a pop-out's too, and comes off when its leaf closes", async () => {
		const r = rig();
		const main = fakeWin();
		const pop = fakeWin();
		const a = fakeBoard(main.win);
		const b = fakeBoard(pop.win);
		setPenOnly(true);
		r.boards.sync([{ view: fakeView("a.canvas", a) }, { view: fakeView("b.canvas", b) }]);
		await settle();
		expect(fingerContact(main, a, 5).some(Boolean), "the main window's board").toBe(false);
		expect(fingerContact(pop, b, 6).some(Boolean), "the pop-out's board").toBe(false);
		r.boards.sync([]);
		await settle();
		expect(main.listening() + pop.listening(), "the gate stayed on a window after its board closed").toBe(0);
		expect(fingerContact(pop, b, 7).every(Boolean)).toBe(true);
	});

	it("a board's tab moved to a pop-out takes its Pen only gate with it: a finger on the board there is eaten, and the main window lets go", async () => {
		const r = rig();
		const main = fakeWin();
		const pop = fakeWin();
		const fb = fakeBoard(main.win);
		const watch: { fn?: (moved: Window) => void } = {};
		Object.assign(fb.board.wrapperEl, {
			onWindowMigrated: (fn: (moved: Window) => void) => {
				watch.fn = fn;
				return () => void delete watch.fn;
			},
		});
		setPenOnly(true);
		const leaf = { view: fakeView("a.canvas", fb) };
		r.boards.sync([leaf]);
		await settle();
		expect(fingerContact(main, fb, 5).some(Boolean), "a finger before the move").toBe(false);
		Object.assign(fb.board.wrapperEl, { ownerDocument: { defaultView: pop.win } });
		expect(watch.fn, "the board's frame is not watched for a move").toBeDefined();
		watch.fn?.(pop.win as unknown as Window);
		r.boards.sync([leaf]);
		await settle();
		expect(fingerContact(pop, fb, 6).some(Boolean), "a finger on the board in the pop-out reached it").toBe(false);
		expect(main.listening(), "the gate stayed on the main window").toBe(0);
	});
});

describe("board controller: a board in a pop-out window", () => {
	it("draws at its own window's pixel ratio and runs on its own window's frames, beside a board in the main window", async () => {
		const r = rig();
		seed(r, "a.canvas", "a.board");
		seed(r, "b.canvas", "b.board");
		const inMain = fakeBoard();
		const inPop = fakeBoard();
		const isPop = (board: unknown) => board === inPop.board;
		const made = new Map<unknown, BandCanvas[]>();
		const popFrames = new Map<number, () => void>();
		let popId = 1000;
		const boards = new BoardControllers({
			...r.host,
			dpr: (board) => (isPop(board) ? 2 : 1),
			makeCanvas: (board) => {
				const c = bandCanvas();
				made.set(board, [...(made.get(board) ?? []), c]);
				return c;
			},
			frame: (fn, board) => {
				if (!isPop(board)) return r.host.frame(fn, board);
				popFrames.set(++popId, fn);
				return popId;
			},
			cancelFrame: (h) => (popFrames.has(h) ? void popFrames.delete(h) : r.host.cancelFrame(h)),
		});
		boards.sync([{ view: fakeView("a.canvas", inMain) }, { view: fakeView("b.canvas", inPop) }]);
		await settle();
		expect(popFrames.size, "the pop-out board's frames were asked of the main window").toBeGreaterThan(0);
		for (let i = 0; i < 4; i++) {
			r.runFrame();
			const due = [...popFrames.values()];
			popFrames.clear();
			for (const fn of due) fn();
		}
		const mainPen = made.get(inMain.board)?.[3] as BandCanvas;
		const popPen = made.get(inPop.board)?.[3] as BandCanvas;
		expect(mainPen.width, "premise: the main board's ink is drawn").toBeGreaterThan(0);
		expect(popPen.width, "the pop-out's ink at its own ratio").toBe(mainPen.width * 2);
		expect(popPen.height).toBe(mainPen.height * 2);
		boards.unmountAll();
	});

	it("a pop-out's last board tab dragged to the main window, the pop-out closing before its frame: a pan there still settles the band", async () => {
		const r = rig();
		const main = fakeWin();
		const pop = fakeWin();
		const fb = fakeBoard(pop.win);
		const watch: { fn?: (moved: Window) => void } = {};
		Object.assign(fb.board.wrapperEl, {
			onWindowMigrated: (fn: (moved: Window) => void) => {
				watch.fn = fn;
				return () => void delete watch.fn;
			},
		});
		const popFrames = new Map<number, () => void>();
		let popId = 1000;
		const inPop = () => (fb.board.wrapperEl as unknown as { ownerDocument?: { defaultView?: unknown } }).ownerDocument?.defaultView === pop.win;
		const boards = new BoardControllers({
			...r.host,
			frame: (fn, board) => {
				if (!inPop()) return r.host.frame(fn, board);
				popFrames.set(++popId, fn);
				return popId;
			},
			cancelFrame: (h) => (popFrames.has(h) ? void popFrames.delete(h) : r.host.cancelFrame(h)),
		});
		const leaf = { view: fakeView("a.canvas", fb) };
		try {
			boards.sync([leaf]);
			await settle();
			expect(popFrames.size, "premise: the board's frames run on the pop-out").toBeGreaterThan(0);
			for (let i = 0; i < 3; i++) {
				const due = [...popFrames.values()];
				popFrames.clear();
				for (const fn of due) fn();
			}
			Object.assign(fb.board.wrapperEl, { ownerDocument: { defaultView: main.win } });
			expect(watch.fn, "premise: the board's frame is watched for a move").toBeDefined();
			watch.fn?.(main.win as unknown as Window);
			popFrames.clear();
			const settles = vi.spyOn(BoardBand.prototype, "settle");
			for (const x of [2000, 4000, 6000]) {
				fb.board.x = x;
				r.runFrame();
			}
			for (let i = 0; i < 4; i++) r.runFrame();
			expect(settles, "the band settled after a pan in the main window").toHaveBeenCalledTimes(1);
		} finally {
			boards.unmountAll();
		}
	});

	it("a board tab dragged out of a pop-out that stays open: one frame waits, on the main window, and none on the pop-out", async () => {
		const r = rig();
		const main = fakeWin();
		const pop = fakeWin();
		const fb = fakeBoard(pop.win);
		const watch: { fn?: (moved: Window) => void } = {};
		Object.assign(fb.board.wrapperEl, {
			onWindowMigrated: (fn: (moved: Window) => void) => {
				watch.fn = fn;
				return () => void delete watch.fn;
			},
		});
		const popFrames = new Map<number, () => void>();
		const mainFrames = new Map<number, () => void>();
		let id = 1000;
		const inPop = () => (fb.board.wrapperEl as unknown as { ownerDocument?: { defaultView?: unknown } }).ownerDocument?.defaultView === pop.win;
		const runAll = (frames: Map<number, () => void>) => {
			const due = [...frames.values()];
			frames.clear();
			for (const fn of due) fn();
		};
		const boards = new BoardControllers({
			...r.host,
			frame: (fn) => {
				(inPop() ? popFrames : mainFrames).set(++id, fn);
				return id;
			},
			cancelFrame: (h) => void (popFrames.delete(h) || mainFrames.delete(h)),
		});
		try {
			boards.sync([{ view: fakeView("a.canvas", fb) }]);
			await settle();
			expect([popFrames.size, mainFrames.size], "premise: one frame waits, on the pop-out").toEqual([1, 0]);
			for (let i = 0; i < 3; i++) runAll(popFrames);
			Object.assign(fb.board.wrapperEl, { ownerDocument: { defaultView: main.win } });
			expect(watch.fn, "premise: the board's frame is watched for a move").toBeDefined();
			watch.fn?.(main.win as unknown as Window);
			expect([popFrames.size, mainFrames.size], "after the move: none waits on the pop-out, one on the main window").toEqual([0, 1]);
			for (let i = 0; i < 4; i++) {
				runAll(popFrames);
				runAll(mainFrames);
				expect([popFrames.size, mainFrames.size], `frame ${i + 1} after the move: still one, on the main window`).toEqual([0, 1]);
			}
		} finally {
			boards.unmountAll();
		}
	});
});

describe("board controller: Canvas's own buttons", () => {
	beforeEach(() => resetPenOnlyForTest());
	afterEach(() => {
		unmountAllPenOnlyGates();
		resetPenOnlyForTest();
	});

	it("a pen tap on Canvas's zoom buttons, add-card bar or selection menu makes no ink and reaches the board, its click too", async () => {
		const r = rig();
		const fb = fakeBoard();
		r.boards.sync([{ view: fakeView("a.canvas", fb) }]);
		await settle();
		const pen = (id: number, target: object, more: object = {}) => ({ pointerId: id, pointerType: "pen", isPrimary: true, clientX: 780, clientY: 40, pressure: 0.5, buttons: 1, button: 0, timeStamp: 0, tiltX: 0, tiltY: 0, target, ...more });
		fb.buttons.forEach((b, i) => {
			const id = 10 + i;
			const got = [
				fb.fire("pointerdown", pen(id, b)),
				fb.fire("mousedown", { target: b, buttons: 1, button: 0 }),
				fb.fire("pointermove", pen(id, b)),
				fb.fire("pointerup", pen(id, b, { pressure: 0, buttons: 0 })),
				fb.fire("mouseup", { target: b, buttons: 0, button: 0 }),
				fb.fire("click", pen(id, b, { pressure: 0, buttons: 0 })),
			];
			expect(got, `a pen tap on ${b.group}`).toEqual([true, true, true, true, true, true]);
		});
		expect(Object.keys(r.owners).length + r.queued.size, "a pen tap on a button made ink").toBe(0);
		expect(r.active(), "a pen tap on a button took the keys").toBeNull();
		r.line(fb, 100, 100, 300, 200);
		expect(r.queued.get(idOf(r, "a.canvas"))?.strokes, "a pen on the board after the taps").toHaveLength(1);
	});

	it("with Pen only on, a finger on Canvas's buttons reaches them, and a finger on the board is eaten", async () => {
		const r = rig();
		const fw = fakeWin();
		const fb = fakeBoard(fw.win);
		r.boards.sync([{ view: fakeView("a.canvas", fb) }]);
		await settle();
		setPenOnly(true);
		fb.buttons.forEach((b, i) => expect(fingerContact(fw, fb, 20 + i, b), `a finger on ${b.group}`).toEqual([true, true, true, true, true, true]));
		expect(fingerContact(fw, fb, 30).some(Boolean), "a finger on the board reached it").toBe(false);
		expect(r.queued.size).toBe(0);
	});

	it("with Space held, a drag with the pen or with a mouse that inks is Canvas's pan: no ink, and Canvas gets every event of it; with Space let go the pen inks", async () => {
		const r = rig();
		const fb = fakeBoard();
		r.boards.sync([{ view: fakeView("a.canvas", fb) }]);
		await settle();
		setMouseInk(true);
		try {
			const sheet = canvasButton("canvas-mover");
			for (const [pointerId, pointerType] of [[1, "mouse"], [7, "pen"]] as const) {
				const drag = (type: string, x: number, buttons: number) => fb.fire(type, { pointerId, pointerType, isPrimary: true, clientX: x, clientY: 200, pressure: buttons ? 0.5 : 0, buttons, button: 0, timeStamp: x, tiltX: 0, tiltY: 0, target: sheet });
				const got = [
					drag("pointerdown", 200, 1),
					fb.fire("mousedown", { target: sheet, buttons: 1, button: 0 }),
					drag("pointermove", 240, 1),
					fb.fire("mousemove", { target: sheet, buttons: 1, button: 0 }),
					drag("pointerup", 280, 0),
					fb.fire("mouseup", { target: sheet, buttons: 0, button: 0 }),
					drag("click", 280, 0),
				];
				expect(got, `a drag with the ${pointerType}`).toEqual([true, true, true, true, true, true, true]);
			}
			expect(r.store.strokes("a.canvas"), "ink drawn by the pan").toHaveLength(0);
			r.line(fb, 100, 100, 300, 200);
			expect(r.store.strokes("a.canvas"), "a pen line with Space let go").toHaveLength(1);
		} finally {
			setMouseInk(false);
			r.boards.unmountAll();
		}
	});

	it("with Space held and Pen only on, a finger on the board is held back and the pen still pans; Pen only off, the finger pans", async () => {
		const r = rig();
		const fw = fakeWin();
		const fb = fakeBoard(fw.win);
		r.boards.sync([{ view: fakeView("a.canvas", fb) }]);
		await settle();
		const groups = [...fb.buttons];
		const sheet = canvasButton("canvas-mover");
		fb.buttons.push(sheet);
		const all = (got: boolean) => Array.from({ length: 6 }, () => got);
		expect(fingerContact(fw, fb, 40, sheet), "Pen only off: a finger on the sheet").toEqual(all(true));
		setPenOnly(true);
		expect(fingerContact(fw, fb, 41, sheet), "Pen only on: a finger on the sheet").toEqual(all(false));
		const pen = (type: string, x: number, buttons: number) => finger(fw, fb, sheet, type, { pointerId: 7, pointerType: "pen", isPrimary: true, clientX: x, clientY: 200, pressure: buttons ? 0.5 : 0, buttons, button: 0, timeStamp: x, tiltX: 0, tiltY: 0 });
		expect([pen("pointerdown", 200, 1), pen("pointermove", 240, 1), pen("pointerup", 280, 0)], "Pen only on: a pen on the sheet").toEqual([true, true, true]);
		groups.forEach((b, i) => expect(fingerContact(fw, fb, 50 + i, b), `Pen only on: a finger on ${b.group}`).toEqual(all(true)));
		expect(r.store.strokes("a.canvas"), "ink drawn by any of it").toHaveLength(0);
		r.boards.unmountAll();
	});
});

function card(editing: boolean) {
	const own = editing ? [".canvas-node", ".canvas-node.is-editing"] : [".canvas-node"];
	return { closest: (sel: string) => (sel.split(",").some((s) => own.includes(s.trim())) ? {} : null) };
}

describe("board controller: a card whose text is being edited", () => {
	const pen = (id: number, x: number, y: number, t: number, target: object, buttons = 1) => ({ pointerId: id, pointerType: "pen", isPrimary: true, clientX: x, clientY: y, pressure: buttons ? 0.5 : 0, buttons, button: 0, timeStamp: t, tiltX: 0, tiltY: 0, target });
	const penLine = (fb: FakeBoard, id: number, target: object): boolean[] => {
		const got = [fb.fire("pointerdown", pen(id, 100, 100, 0, target))];
		for (let i = 1; i <= 8; i++) got.push(fb.fire("pointermove", pen(id, 100 + i * 25, 100 + i * 12, i * 8, target)));
		got.push(fb.fire("pointerup", pen(id, 300, 196, 80, target, 0)));
		return got;
	};

	it("a pen line inside a card in edit writes nothing, and the card keeps its text editor", async () => {
		const r = rig();
		const fb = fakeBoard();
		r.boards.sync([{ view: fakeView("a.canvas", fb) }]);
		await settle();
		r.editor.focused = true;
		penLine(fb, 3, card(true));
		expect(r.store.strokes("a.canvas"), "ink inside the card in edit").toHaveLength(0);
		expect(Object.keys(r.owners).length + r.queued.size, "the pen made the board an ink file").toBe(0);
		expect(r.editor.focused, "the card's text editor lost its focus").toBe(true);
		expect(r.active(), "the pen took the keys from the card").toBeNull();
		r.boards.unmountAll();
	});

	it("a pen line over a card not in edit, or beside the card in edit, still inks", async () => {
		const r = rig();
		const fb = fakeBoard();
		r.boards.sync([{ view: fakeView("a.canvas", fb) }]);
		await settle();
		penLine(fb, 4, card(false));
		expect(r.store.strokes("a.canvas"), "a pen line over a card not in edit").toHaveLength(1);
		r.editor.focused = true;
		penLine(fb, 5, fb.inside);
		expect(r.store.strokes("a.canvas"), "a pen line beside the card in edit").toHaveLength(2);
		expect(r.editor.focused, "a pen line beside the card in edit takes the keys, as before").toBe(false);
		r.boards.unmountAll();
	});

	afterEach(() => setMouseInk(false));

	const mouse = (id: number, x: number, y: number, t: number, target: object, buttons = 1) => ({ pointerId: id, pointerType: "mouse", isPrimary: true, clientX: x, clientY: y, pressure: buttons ? 0.5 : 0, buttons, button: 0, timeStamp: t, tiltX: 0, tiltY: 0, target });
	const mouseDown = (fb: FakeBoard, id: number, x: number, y: number, target: object): boolean[] => [fb.fire("pointerdown", mouse(id, x, y, 0, target)), fb.fire("mousedown", { target, buttons: 1, button: 0 })];
	const mouseUp = (fb: FakeBoard, id: number, x: number, y: number, target: object): boolean[] => [
		fb.fire("pointerup", mouse(id, x, y, 90, target, 0)),
		fb.fire("mouseup", { target, buttons: 0, button: 0 }),
		fb.fire("click", mouse(id, x, y, 90, target, 0)),
	];
	const mouseDrag = (fb: FakeBoard, id: number, target: object): boolean[] => {
		const got = mouseDown(fb, id, 300, 300, target);
		for (let i = 1; i <= 4; i++) got.push(fb.fire("pointermove", mouse(id, 300 + i * 20, 300 + i * 10, i * 8, target)), fb.fire("mousemove", { target, buttons: 1, button: 0 }));
		return [...got, ...mouseUp(fb, id, 380, 340, target)];
	};

	it("a mouse held in the card in edit, then a pen line in that card: no ink, nothing written, and the card keeps its text editor", async () => {
		const r = rig();
		const fb = fakeBoard();
		r.boards.sync([{ view: fakeView("a.canvas", fb) }]);
		await settle();
		r.editor.focused = true;
		const inCard = card(true);
		const held = mouseDown(fb, 1, 120, 110, inCard);
		penLine(fb, 2, inCard);
		held.push(...mouseUp(fb, 1, 130, 110, inCard));
		expect(r.store.strokes("a.canvas"), "ink inside the card in edit").toHaveLength(0);
		expect(Object.keys(r.owners).length + r.queued.size, "the pen made the board an ink file").toBe(0);
		expect(r.calls, "a write").toEqual([]);
		expect(r.editor.focused, "the card's text editor lost its focus").toBe(true);
		expect(r.active(), "the pen took the keys from the card").toBeNull();
		expect(held, "the mouse in the card was kept from Canvas").toEqual([true, true, true, true, true]);
		r.boards.unmountAll();
	});

	it("a mouse held in the card in edit, then the eraser end over ink in that card: nothing erased, nothing written", async () => {
		const r = rig();
		seed(r, "a.canvas");
		const fb = fakeBoard();
		r.boards.sync([{ view: fakeView("a.canvas", fb) }]);
		await settle();
		expect(r.store.strokes("a.canvas"), "premise: the board's ink").toHaveLength(1);
		const calls = [...r.calls];
		r.editor.focused = true;
		const inCard = card(true);
		mouseDown(fb, 1, 420, 310, inCard);
		const end = (t: number, buttons: number, button: number) => ({ pointerId: 7, pointerType: "pen", isPrimary: true, clientX: 405, clientY: 302, pressure: buttons ? 0.5 : 0, buttons, button, timeStamp: t, tiltX: 0, tiltY: 0, target: inCard });
		fb.fire("pointerdown", end(0, 32, 5));
		r.runFrame();
		fb.fire("pointerup", end(16, 0, 5));
		mouseUp(fb, 1, 420, 310, inCard);
		expect(r.store.strokes("a.canvas"), "the eraser end erased ink inside the card in edit").toHaveLength(1);
		expect(r.queued.size, "the eraser queued a write").toBe(0);
		expect(r.calls, "a write").toEqual(calls);
		expect(r.editor.focused, "the card's text editor lost its focus").toBe(true);
		r.boards.unmountAll();
	});

	it("a mouse down in the card in edit whose lift never comes here: the next down with that id outside the card goes as on a fresh board", async () => {
		setMouseInk(true);
		const open = async () => {
			const r = rig();
			const fb = fakeBoard();
			r.boards.sync([{ view: fakeView("a.canvas", fb) }]);
			await settle();
			r.editor.focused = true;
			return { r, fb };
		};
		const fresh = await open();
		const want = mouseDrag(fresh.fb, 1, fresh.fb.inside);
		expect(fresh.r.store.strokes("a.canvas"), "premise: with mouse ink on, a mouse drag on a fresh board inks").toHaveLength(1);
		const { r, fb } = await open();
		const inCard = card(true);
		mouseDown(fb, 1, 120, 110, inCard);
		fb.fire("pointermove", mouse(1, 160, 110, 8, inCard));
		const got = mouseDrag(fb, 1, fb.inside);
		expect(got, "the board got what a fresh board gets").toEqual(want);
		expect(r.store.strokes("a.canvas"), "the drag's ink").toHaveLength(1);
		expect(r.editor.focused, "the drag took the keys, as on a fresh board").toBe(fresh.r.editor.focused);
		expect(r.active() !== null, "the board's leaf is active, as on a fresh board").toBe(fresh.r.active() !== null);
		fresh.r.boards.unmountAll();
		r.boards.unmountAll();
	});

	it("a mouse drag inside the card in edit, mouse ink on: every event reaches Canvas, so the card's text selection works, and no ink", async () => {
		setMouseInk(true);
		const r = rig();
		const fb = fakeBoard();
		r.boards.sync([{ view: fakeView("a.canvas", fb) }]);
		await settle();
		r.editor.focused = true;
		const got = mouseDrag(fb, 1, card(true));
		expect(got.every(Boolean), "an event of the mouse in the card was kept from Canvas").toBe(true);
		expect(r.store.strokes("a.canvas"), "ink inside the card in edit").toHaveLength(0);
		expect(r.editor.focused, "the card's text editor lost its focus").toBe(true);
		r.boards.unmountAll();
	});

	it("a mouse held in the card in edit, a pen line beside the card still inks; after the mouse lifts, the next pen line inks", async () => {
		const r = rig();
		const fb = fakeBoard();
		r.boards.sync([{ view: fakeView("a.canvas", fb) }]);
		await settle();
		r.editor.focused = true;
		const inCard = card(true);
		mouseDown(fb, 1, 120, 110, inCard);
		penLine(fb, 5, fb.inside);
		expect(r.store.strokes("a.canvas"), "a pen line beside the card while the mouse is held in it").toHaveLength(1);
		expect(mouseUp(fb, 1, 130, 110, inCard), "the mouse's lift in the card").toEqual([true, true, true]);
		penLine(fb, 6, fb.inside);
		expect(r.store.strokes("a.canvas"), "the next pen line on the board").toHaveLength(2);
		r.boards.unmountAll();
	});
});

describe("board controller: Pen only's stuck notice is the notes' one", () => {
	const WORDS = "Pen only mode is on. Touch is blocked.";
	beforeEach(() => resetPenOnlyForTest());
	afterEach(() => {
		unmountAllPenOnlyGates();
		resetPenOnlyForTest();
		notes.shown.length = 0;
		vi.useRealTimers();
	});

	it("with Pen only on and no pen near, three finger tries on the board show the notes' notice; a pen on the board drops the count", async () => {
		const r = rig();
		const fw = fakeWin();
		const fb = fakeBoard(fw.win);
		r.boards.sync([{ view: fakeView("a.canvas", fb) }]);
		await settle();
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
		vi.advanceTimersByTime(60_000);
		notes.shown.length = 0;
		let id = 40;
		const tries = (n: number) => {
			for (let i = 0; i < n; i++) {
				if (i > 0) vi.advanceTimersByTime(500);
				fingerContact(fw, fb, id++);
			}
		};
		const pen = (x: number, t: number, buttons = 1) => ({ pointerId: 9, pointerType: "pen", isPrimary: true, clientX: x, clientY: 300, pressure: buttons ? 0.5 : 0, buttons, button: 0, timeStamp: t, tiltX: 0, tiltY: 0 });
		const said = () => notes.shown.map((n) => String(n.message));
		setPenOnly(true);
		vi.advanceTimersByTime(5100);
		tries(2);
		finger(fw, fb, fb.inside, "pointerdown", pen(300, 0));
		finger(fw, fb, fb.inside, "pointermove", pen(340, 8));
		finger(fw, fb, fb.inside, "pointerup", pen(380, 16, 0));
		vi.advanceTimersByTime(500);
		tries(1);
		expect(said(), "a notice after a pen on the board dropped the count").toEqual([]);
		vi.advanceTimersByTime(5100);
		tries(3);
		expect(said(), "three finger tries on the board, no pen near").toEqual([WORDS]);
	});
});

describe("board controller: the board's theme repaint, and one during a live gesture", () => {
	afterEach(() => {
		setTipMode("nib");
		resetInkTheme();
	});

	it("a repaint mid-stroke leaves the live stroke's wet canvas where the stroke began", async () => {
		const r = rig();
		seed(r, "a.canvas");
		const made: BandCanvas[] = [];
		const boards = new BoardControllers({
			...r.host,
			makeCanvas: () => {
				const c = bandCanvas();
				made.push(c);
				return c;
			},
		});
		const fb = fakeBoard();
		boards.sync([{ view: fakeView("a.canvas", fb) }]);
		await settle();
		expect(made.length, "premise: one band of six canvases").toBe(6);
		const redraws = vi.spyOn(BoardBand.prototype, "redraw");
		r.runFrame();
		r.runFrame();
		fb.board.x = 20;
		for (let i = 0; i < 4; i++) r.runFrame();
		expect(redraws, "premise: a pan inside the band's margin redraws nothing").toHaveBeenCalledTimes(0);
		const penWet = made[4] as BandCanvas;
		r.line(fb, 300, 300, 500, 400, { hold: true });
		const before = { left: penWet.style.left, top: penWet.style.top, transform: penWet.style.transform };
		expect(before.left, "premise: the wet canvas is placed").toBe("-600px");
		repaintAllInkOverlays();
		expect({ left: penWet.style.left, top: penWet.style.top, transform: penWet.style.transform }, "a repaint mid-stroke moved the live stroke's wet canvas").toEqual(before);
		boards.unmountAll();
	});

	it("a repaint draws the strokes made since the board opened", async () => {
		const r = rig();
		seed(r, "a.canvas");
		const painted: string[] = [];
		const boards = new BoardControllers({ ...r.host, makeCanvas: () => paintedCanvas(painted) });
		const fb = fakeBoard();
		boards.sync([{ view: fakeView("a.canvas", fb) }]);
		await settle();
		r.line(fb, 300, 300, 500, 400);
		expect(r.store.strokes("a.canvas").length, "premise: the seed and the new stroke").toBe(2);
		const fresh = inkColorFor({ color: "#112233", tool: "pen" });
		expect(fresh, "premise: the new stroke's colour differs from the seed's").not.toBe(inkColorFor({ color: "#000000", tool: "pen" }));
		painted.length = 0;
		repaintAllInkOverlays();
		expect(painted, "a repaint dropped the stroke drawn since open").toContain(fresh);
		boards.unmountAll();
	});

	it("the board's repaint leaves the shared set on leave and on close", async () => {
		const base = repaintSurfaces.size;
		const r = rig();
		const fb = fakeBoard();
		const view = fakeView("a.canvas", fb);
		r.boards.sync([{ view }]);
		await settle();
		expect(repaintSurfaces.size, "premise: an open board adds one repaint").toBe(base + 1);
		await switchTo(view, "b.canvas");
		expect(repaintSurfaces.size, "a left board kept its repaint in the shared set").toBe(base);
		r.boards.sync([{ view }]);
		await settle();
		expect(repaintSurfaces.size, "premise: the next board adds one").toBe(base + 1);
		r.boards.unmountAll();
		expect(repaintSurfaces.size, "a closed board kept its repaint in the shared set").toBe(base);
	});

	it("after a rename, a repaint still draws the board's ink", async () => {
		const r = rig();
		seed(r, "a.canvas");
		const painted: string[] = [];
		const boards = new BoardControllers({ ...r.host, makeCanvas: () => paintedCanvas(painted) });
		const fb = fakeBoard();
		const view = fakeView("a.canvas", fb);
		boards.sync([{ view }]);
		await settle();
		view.file.path = "b.canvas";
		r.store.renamed("a.canvas", "b.canvas");
		expect(r.store.strokes("b.canvas").length, "premise: the copy moved to the new path").toBe(1);
		painted.length = 0;
		repaintAllInkOverlays();
		expect(painted.length, "after a rename a repaint drew nothing").toBeGreaterThan(0);
		boards.unmountAll();
	});

	it("a repaint mid-erase keeps the strokes the eraser has taken off the screen", async () => {
		const r = rig();
		seed(r, "a.canvas");
		const painted: string[] = [];
		const made: BandCanvas[] = [];
		const boards = new BoardControllers({
			...r.host,
			makeCanvas: () => {
				const c = paintedCanvas(painted);
				made.push(c);
				return c;
			},
		});
		const fb = fakeBoard();
		boards.sync([{ view: fakeView("a.canvas", fb) }]);
		await settle();
		const pen = made[3] as BandCanvas;
		expect(painted.length, "premise: the seed drew at open").toBeGreaterThan(0);
		expect(pen.style.display, "premise: the committed pen canvas shows").toBe("");
		setTipMode("eraser");
		const at = (x: number, y: number, t: number, buttons: number) => ({ pointerId: 7, pointerType: "pen", isPrimary: true, clientX: x, clientY: y, pressure: 0.5, buttons, button: 0, timeStamp: t, tiltX: 0, tiltY: 0 });
		fb.fire("pointerdown", at(405, 302, 0, 1));
		painted.length = 0;
		r.runFrame();
		expect(pen.style.display, "premise: the live erase took the seed off the screen").toBe("none");
		expect(r.store.strokes("a.canvas").length, "premise: the erase is not committed yet").toBe(1);
		repaintAllInkOverlays();
		expect(painted, "a repaint mid-erase brought back ink the eraser had taken").toEqual([]);
		expect(pen.style.display, "a repaint mid-erase showed the committed canvas again").toBe("none");
		fb.fire("pointerup", at(405, 302, 16, 0));
		boards.unmountAll();
	});

	async function repaintDuringEmptyGesture(tool: "nib" | "eraser", x: number, y: number, end: "lift" | "endStroke" | "cancel" = "lift") {
		setInkReadableOnScreen(true);
		const saved = { color: "#000000", tool: "pen" } as const;
		setInkThemeOverride(true);
		const dark = inkColorFor(saved);
		setInkThemeOverride(false);
		const lightColour = inkColorFor(saved);
		expect(dark, "premise: a black pen reads differently on a dark page").not.toBe(lightColour);
		const r = rig();
		seed(r, "a.canvas");
		const painted: string[] = [];
		const toolbar: { target: { endStroke(): void } | null } = { target: null };
		const boards = new BoardControllers({
			...r.host,
			makeCanvas: () => paintedCanvas(painted),
			tools: (view, target) => {
				toolbar.target = target;
				return r.host.tools(view, target);
			},
		});
		const fb = fakeBoard();
		boards.sync([{ view: fakeView("a.canvas", fb) }]);
		await settle();
		expect(painted, "premise: the seed drew at open in the light theme's colour").toContain(lightColour);
		setTipMode(tool);
		const at = (t: number, buttons: number) => ({ pointerId: 7, pointerType: "pen", isPrimary: true, clientX: x, clientY: y, pressure: buttons ? 0.5 : 0, buttons, button: 0, timeStamp: t, tiltX: 0, tiltY: 0 });
		fb.fire("pointerdown", at(0, 1));
		setInkThemeOverride(true);
		painted.length = 0;
		repaintAllInkOverlays();
		const during = [...painted];
		const beforeLift = painted.length;
		if (end === "lift") fb.fire("pointerup", at(16, 0));
		else if (end === "cancel") fb.fire("pointercancel", at(16, 0));
		else {
			expect(toolbar.target, "premise: the board's toolbar is up").not.toBeNull();
			toolbar.target!.endStroke();
		}
		expect(r.store.strokes("a.canvas"), "premise: the contact saved nothing").toHaveLength(1);
		return { during, after: painted.slice(beforeLift), dark, light: lightColour, done: () => boards.unmountAll() };
	}

	it("a repaint during a pen tap that makes no ink waits for the lift, then the board shows the new theme's colours", async () => {
		vi.spyOn(StrokeBuilder.prototype, "finishReleaseFiltered").mockReturnValue([]);
		const g = await repaintDuringEmptyGesture("nib", 405, 302);
		expect(g.during, "a repaint during a live pen contact drew the board at once").toEqual([]);
		expect(g.after, "after a tap that made no ink the board kept the old theme's colours").toContain(g.dark);
		expect(g.after, "the held repaint drew the old theme's colour as well").not.toContain(g.light);
		g.done();
	});

	it("a repaint during a pen tap ended by the toolbar's end-stroke: the board shows the new theme's colours at once", async () => {
		vi.spyOn(StrokeBuilder.prototype, "finishReleaseFiltered").mockReturnValue([]);
		const g = await repaintDuringEmptyGesture("nib", 405, 302, "endStroke");
		expect(g.during, "a repaint during a live pen contact drew the board at once").toEqual([]);
		expect(g.after, "after end-stroke the board kept the old theme's colours").toContain(g.dark);
		expect(g.after, "the held repaint drew the old theme's colour as well").not.toContain(g.light);
		g.done();
	});

	it("a repaint during a pen tap ended by a pointer cancel: the board shows the new theme's colours at once", async () => {
		vi.spyOn(StrokeBuilder.prototype, "finishReleaseFiltered").mockReturnValue([]);
		const g = await repaintDuringEmptyGesture("nib", 405, 302, "cancel");
		expect(g.during, "a repaint during a live pen contact drew the board at once").toEqual([]);
		expect(g.after, "after a pointer cancel the board kept the old theme's colours").toContain(g.dark);
		expect(g.after, "the held repaint drew the old theme's colour as well").not.toContain(g.light);
		g.done();
	});

	it("a repaint during an erase that touches nothing waits for the lift, then the board shows the new theme's colours", async () => {
		const g = await repaintDuringEmptyGesture("eraser", 605, 502);
		expect(g.during, "a repaint during a live erase drew the board at once").toEqual([]);
		expect(g.after, "after an erase that touched nothing the board kept the old theme's colours").toContain(g.dark);
		expect(g.after, "the held repaint drew the old theme's colour as well").not.toContain(g.light);
		g.done();
	});
});

describe("board controller: an open board renamed", () => {
	it("an open board with ink is renamed with no layout change, then inked: every stroke kept under one id, claimed at the new path; the close drops the copy", async () => {
		const r = rig();
		seed(r, "a.canvas");
		const fb = fakeBoard();
		const view = fakeView("a.canvas", fb);
		r.boards.sync([{ view }]);
		await settle();
		view.file.path = "b.canvas";
		r.store.renamed("a.canvas", "b.canvas");
		r.line(fb, 100, 100, 300, 200);
		expect(r.owners, "one id, claimed at the new path").toEqual({ "seed.board": "b.canvas" });
		expect(r.queued.get("seed.board")?.strokes, "the seeded stroke and the new one").toHaveLength(2);
		r.boards.sync([]);
		await settle();
		expect(r.written.get("seed.board")?.strokes, "written at close").toHaveLength(2);
		expect(r.store.strokes("b.canvas"), "the copy outlived its last pane").toEqual([]);
	});
});

const idsOf = (strokes: readonly InkStroke[]): string[] => strokes.map((s) => s.id);

const penAt = (x: number, y: number, t: number, buttons = 1) => ({ pointerId: 1, pointerType: "pen", isPrimary: true, clientX: x, clientY: y, pressure: 0.5, buttons, button: 0, timeStamp: t, tiltX: 0, tiltY: 0 });

describe("board controller: a board whose ink file did not read whole is locked", () => {
	it("a pen on it makes no ink and writes nothing: the pen reaches the board, and no toolbar comes up", async () => {
		const r = rig();
		seed(r, "a.canvas");
		r.answers.set("seed.board", { data: emptyPage("seed.board"), damaged: true });
		const fb = fakeBoard();
		r.boards.sync([{ view: fakeView("a.canvas", fb) }]);
		await settle();
		const drawn = vi.spyOn(BoardBand.prototype, "redraw");
		const reached = fb.fire("pointerdown", penAt(300, 300, 0));
		fb.fire("pointerup", penAt(300, 300, 8, 0));
		r.line(fb, 100, 100, 300, 200);
		expect(reached, "the board's own handlers never saw the pen").toBe(true);
		expect(drawn.mock.calls.map((c) => c[0].length), "ink drawn on a locked board").toEqual([]);
		expect(r.tools(), "a toolbar came up on a locked board").toBe(0);
		r.boards.unmountAll();
		await settle();
		expect(r.calls, "a locked board wrote").toEqual([]);
		expect(idsOf(r.written.get("seed.board")?.strokes ?? []), "the file's own ink").toEqual(["s0"]);
	});

	it("a damaged load shows one notice, however many panes open it, with the exact text", async () => {
		const r = rig();
		seed(r, "a.canvas");
		r.answers.set("seed.board", { data: emptyPage("seed.board"), damaged: true });
		r.boards.sync([{ view: fakeView("a.canvas", fakeBoard()) }, { view: fakeView("a.canvas", fakeBoard()) }]);
		await settle();
		expect(r.notices).toEqual(["Handwriting: this board's ink file could not be read so new ink is not being saved."]);
		r.boards.unmountAll();
	});

	it("a damaged read that still decoded some strokes shows none of them: the band is empty, the board is locked, one notice", async () => {
		const r = rig();
		seed(r, "a.canvas");
		const remnant = r.written.get("seed.board")!;
		expect(idsOf(remnant.strokes), "premise: the damaged read carries a stroke").toEqual(["s0"]);
		r.answers.set("seed.board", { data: remnant, damaged: true });
		const shown = shownByBoard();
		const fb = fakeBoard();
		r.boards.sync([{ view: fakeView("a.canvas", fb) }]);
		await settle();
		expect(shown.get(fb.board), "the band showed the damaged file's remnant").toEqual([]);
		expect(idsOf(r.store.strokes("a.canvas")), "the copy took the damaged file's remnant").toEqual([]);
		expect(r.store.locked("a.canvas"), "the board is locked").toBe(true);
		expect(r.notices.length, "the lock's notice").toBe(1);
		r.boards.unmountAll();
		await settle();
		expect(r.calls, "a locked board wrote").toEqual([]);
	});

	it("a newer build's file still shows its ink, locked, with one notice", async () => {
		const r = rig();
		seed(r, "a.canvas");
		r.answers.set("seed.board", { data: r.written.get("seed.board")!, futureVersion: 99 });
		const shown = shownByBoard();
		const fb = fakeBoard();
		r.boards.sync([{ view: fakeView("a.canvas", fb) }]);
		await settle();
		expect(shown.get(fb.board), "a newer build's board hid its ink").toEqual(["s0"]);
		expect(r.store.locked("a.canvas"), "the board is locked").toBe(true);
		expect(r.notices.length, "the lock's notice").toBe(1);
		r.boards.unmountAll();
	});
});

function shownByBoard(): Map<unknown, string[]> {
	const shown = new Map<unknown, string[]>();
	const real = BoardBand.prototype.redraw;
	vi.spyOn(BoardBand.prototype, "redraw").mockImplementation(function (this: BoardBand, strokes: readonly InkStroke[]) {
		shown.set((this as unknown as { host: { board: unknown } }).host.board, idsOf(strokes));
		real.call(this, strokes);
	});
	return shown;
}

const placeOf = (c: BandCanvas) => ({ left: c.style.left, top: c.style.top, transform: c.style.transform });

describe("board controller: a board renamed while its ink file is read", () => {
	it("the read lands locked after the rename: a pen on the board makes no ink, no toolbar comes up, and nothing is written", async () => {
		const r = rig();
		seed(r, "a.canvas");
		r.answers.set("seed.board", { data: r.written.get("seed.board")!, futureVersion: 99 });
		let release!: () => void;
		r.hold.read = new Promise<void>((res) => (release = res));
		const fb = fakeBoard();
		const view = fakeView("a.canvas", fb);
		r.boards.sync([{ view }]);
		await settle();
		view.file.path = "b.canvas";
		r.store.renamed("a.canvas", "b.canvas");
		r.hold.read = null;
		release();
		await settle();
		expect(r.store.locked("b.canvas"), "the board is locked").toBe(true);
		const drawn = vi.spyOn(BoardBand.prototype, "redraw");
		r.line(fb, 100, 100, 300, 200);
		expect(drawn.mock.calls.map((c) => c[0].length), "ink drawn on a locked board").toEqual([]);
		expect(r.tools(), "a toolbar came up on a locked board").toBe(0);
		r.boards.unmountAll();
		await settle();
		expect(r.calls, "a locked board wrote ink (the one owners save is the rename's claim)").toEqual(["saveOwners"]);
		expect(r.owners, "the claim follows the rename").toEqual({ "seed.board": "b.canvas" });
	});
});

describe("board controller: a board that locks while open", () => {
	it("a board open blank gains an owner by sync and the pen draws: the stroke stays on screen and is written under the board's own id, with no lock and no notice, and a second pen line makes ink too", async () => {
		const r = rig();
		const fb = fakeBoard();
		r.boards.sync([{ view: fakeView("a.canvas", fb) }]);
		await settle();
		r.owners["remote.board"] = "a.canvas";
		r.written.set("remote.board", { ...emptyPage("remote.board"), surface: "canvas-board", boardPaths: ["a.canvas"], strokes: [strokeAt("r1", 0, 0)] } as PageData);
		const drawn = vi.spyOn(BoardBand.prototype, "redraw");
		r.line(fb, 100, 100, 300, 200);
		expect(r.notices, "a notice showed").toEqual([]);
		expect(r.store.locked("a.canvas"), "the board locked under the stroke").toBe(false);
		expect(drawn.mock.calls.at(-1)?.[0], "the stroke is off the screen").toHaveLength(1);
		expect(r.calls, "the stroke's own id and its write").toEqual(["saveOwners", "schedule:id1.board"]);
		await settle();
		expect(drawn.mock.calls.at(-1)?.[0].map((s) => s.id).includes("r1"), "the other device's ink is not drawn beside the stroke").toBe(true);
		expect(drawn.mock.calls.at(-1)?.[0], "the stroke and the other device's ink").toHaveLength(2);
		r.line(fb, 100, 300, 300, 400);
		expect(drawn.mock.calls.at(-1)?.[0], "the second pen line made no ink").toHaveLength(3);
		expect(r.tools(), "the toolbar went down").toBe(1);
		r.boards.unmountAll();
		await settle();
		expect(r.written.get("id1.board")?.strokes, "the board's own file: both pen lines, and not the other device's ink, which stays in its own file").toHaveLength(2);
		expect(r.calls.some((c) => c.endsWith(":remote.board")), "the other device's file was written from this pane").toBe(false);
		expect(Object.keys(r.owners), "the owners").toEqual(["remote.board", "id1.board"]);
		r.boards.sync([{ view: fakeView("a.canvas", fakeBoard()) }]);
		await settle();
		expect(r.store.strokes("a.canvas"), "reopened: each stroke once").toHaveLength(3);
	});

	it("a board open on its second id, which a merge on another device retires by sync: the board locks with the notice once, the pen's stroke stays on screen and is written under a new id claimed at the path, the retired id's file is not written again, a second pen line makes no ink, and a reopen shows the merged board with the stroke", async () => {
		const r = rig();
		r.owners["kept.board"] = "a.canvas";
		seed(r, "a.canvas", "mine.board");
		const fb = fakeBoard();
		r.boards.sync([{ view: fakeView("a.canvas", fb) }]);
		await settle();
		expect(r.store.strokes("a.canvas").map((s) => s.id), "the copy before the sync").toEqual(["s0"]);
		r.written.set("kept.board", { ...emptyPage("kept.board"), surface: "canvas-board", boardPaths: ["a.canvas"], strokes: [strokeAt("s0", 0, 0), strokeAt("k1", 20, 20)] } as PageData);
		delete r.owners["mine.board"];
		r.written.delete("mine.board");
		const drawn = vi.spyOn(BoardBand.prototype, "redraw");
		r.line(fb, 100, 100, 300, 200);
		expect(r.notices, "the lock notice, once").toEqual(["Handwriting: this board's ink file could not be read so new ink is not being saved."]);
		expect(r.store.locked("a.canvas"), "the board did not lock").toBe(true);
		const shown = drawn.mock.calls.at(-1)?.[0].map((s) => s.id) ?? [];
		expect(shown, "the stroke that hit the lock went off the screen").toHaveLength(2);
		expect(shown[0], "the board's ink at the lock").toBe("s0");
		drawn.mockClear();
		r.line(fb, 100, 300, 300, 400);
		expect(drawn.mock.calls.map((c) => c[0].length), "ink drawn after the lock").toEqual([]);
		expect(r.tools(), "a toolbar is up after the lock").toBe(0);
		r.boards.unmountAll();
		await settle();
		expect(r.calls, "the stroke's new id and its write, and nothing else").toEqual(["saveOwners", "schedule:id1.board"]);
		expect(r.queued.get("id1.board")?.strokes.map((s) => s.id), "the file under the new id holds the stroke alone").toEqual([shown[1]]);
		expect(r.written.has("mine.board"), "the retired id's file was written again").toBe(false);
		expect(r.owners, "the owners").toEqual({ "kept.board": "a.canvas", "id1.board": "a.canvas" });
		for (const [id, page] of r.queued) r.written.set(id, page);
		r.boards.sync([{ view: fakeView("a.canvas", fakeBoard()) }]);
		await settle();
		expect(r.store.strokes("a.canvas").map((s) => s.id).sort(), "reopened: the merged board and the stroke").toEqual(["k1", "s0", shown[1]].sort());
		expect(r.store.locked("a.canvas"), "the reopened board is locked").toBe(false);
	});

	it("a board open on its second id, which a merge on another device retires by sync, then closed with no new stroke: nothing is written and no notice shows", async () => {
		const r = rig();
		r.owners["kept.board"] = "a.canvas";
		seed(r, "a.canvas", "mine.board");
		r.boards.sync([{ view: fakeView("a.canvas", fakeBoard()) }]);
		await settle();
		r.written.set("kept.board", { ...emptyPage("kept.board"), surface: "canvas-board", boardPaths: ["a.canvas"], strokes: [strokeAt("s0", 0, 0), strokeAt("k1", 20, 20)] } as PageData);
		delete r.owners["mine.board"];
		r.written.delete("mine.board");
		r.boards.unmountAll();
		await settle();
		expect(r.calls, "the close wrote").toEqual([]);
		expect(r.written.has("mine.board"), "the retired id's file was written again").toBe(false);
		expect(r.notices, "a notice showed on the close").toEqual([]);
		expect(r.owners, "the owners changed").toEqual({ "kept.board": "a.canvas" });
	});

	it("a board renamed on this device, then a pen line: the stroke writes to the board's id as before, with no lock and no notice", async () => {
		const r = rig();
		seed(r, "a.canvas");
		const fb = fakeBoard();
		const view = fakeView("a.canvas", fb);
		r.boards.sync([{ view }]);
		await settle();
		view.file.path = "b.canvas";
		r.store.renamed("a.canvas", "b.canvas");
		r.calls.length = 0;
		r.line(fb, 100, 100, 300, 200);
		expect(r.notices, "a notice showed").toEqual([]);
		expect(r.store.locked("b.canvas"), "the board locked").toBe(false);
		expect(r.store.strokes("b.canvas"), "the stroke is not on the board").toHaveLength(2);
		expect(r.calls, "the stroke's write").toEqual(["schedule:seed.board"]);
		expect(r.owners, "the claim").toEqual({ "seed.board": "b.canvas" });
	});

	it("a board open blank in two panes gains an owner by sync while a mouse-ink stroke is live in one, and a pen line is drawn in the other: nothing locks, the live stroke stays on its wet canvas, and both strokes are written under the board's own id", async () => {
		setMouseInk(true);
		try {
			const r = rig();
			const wets: Array<BoardWet & { clears: number }> = [];
			const boards = new BoardControllers({
				...r.host,
				wet: () => {
					const w = { ...wet(), clears: 0 };
					w.clear = () => void w.clears++;
					w.clearStroke = () => void w.clears++;
					wets.push(w);
					return w;
				},
			});
			const a = fakeBoard();
			const b = fakeBoard();
			boards.sync([{ view: fakeView("a.canvas", a) }, { view: fakeView("a.canvas", b) }]);
			await settle();
			const mouseAt = (x: number, y: number, t: number, buttons = 1) => ({ pointerId: 9, pointerType: "mouse", isPrimary: true, clientX: x, clientY: y, pressure: 0.5, buttons, button: 0, timeStamp: t, tiltX: 0, tiltY: 0 });
			b.fire("pointerdown", mouseAt(300, 300, 0));
			for (let i = 1; i <= 4; i++) b.fire("pointermove", mouseAt(300 + i * 40, 300 + i * 20, i * 8));
			expect(wets.length, "premise: the mouse stroke draws on a wet canvas").toBe(1);
			const bWet = wets[0] as BoardWet & { clears: number };
			const before = bWet.clears;
			r.owners["remote.board"] = "a.canvas";
			r.written.set("remote.board", { ...emptyPage("remote.board"), surface: "canvas-board", boardPaths: ["a.canvas"], strokes: [strokeAt("r1", 0, 0)] } as PageData);
			r.line(a, 100, 100, 300, 200);
			await settle();
			expect(r.notices, "a notice showed").toEqual([]);
			expect(r.store.locked("a.canvas"), "the board locked").toBe(false);
			expect(bWet.clears, "the live mouse stroke was taken off its wet canvas").toBe(before);
			b.fire("pointerup", mouseAt(500, 400, 40, 0));
			boards.unmountAll();
			await settle();
			expect(r.written.get("id1.board")?.strokes, "the board's own file: the pen line and the mouse stroke, and not the other device's ink, which stays in its own file").toHaveLength(2);
			expect(r.calls.some((c) => c.endsWith(":remote.board")), "the other device's file was written from these panes").toBe(false);
			expect(Object.keys(r.owners), "the owners").toEqual(["remote.board", "id1.board"]);
		} finally {
			setMouseInk(false);
		}
	});

	it("a board in two panes whose id's claim went by sync: a pen line in one locks it while a mouse-ink stroke is live in the other, and both strokes are kept under the new id", async () => {
		setMouseInk(true);
		try {
			const r = rig();
			r.owners["kept.board"] = "a.canvas";
			seed(r, "a.canvas", "mine.board");
			const a = fakeBoard();
			const b = fakeBoard();
			r.boards.sync([{ view: fakeView("a.canvas", a) }, { view: fakeView("a.canvas", b) }]);
			await settle();
			const mouseAt = (x: number, y: number, t: number, buttons = 1) => ({ pointerId: 9, pointerType: "mouse", isPrimary: true, clientX: x, clientY: y, pressure: 0.5, buttons, button: 0, timeStamp: t, tiltX: 0, tiltY: 0 });
			b.fire("pointerdown", mouseAt(300, 300, 0));
			for (let i = 1; i <= 4; i++) b.fire("pointermove", mouseAt(300 + i * 40, 300 + i * 20, i * 8));
			r.written.set("kept.board", { ...emptyPage("kept.board"), surface: "canvas-board", boardPaths: ["a.canvas"], strokes: [strokeAt("s0", 0, 0), strokeAt("k1", 20, 20)] } as PageData);
			delete r.owners["mine.board"];
			r.written.delete("mine.board");
			r.line(a, 100, 100, 300, 200);
			expect(r.notices, "the lock notice, once").toEqual(["Handwriting: this board's ink file could not be read so new ink is not being saved."]);
			expect(r.store.strokes("a.canvas"), "the locked board: its ink, the pen line and the mouse stroke that was live").toHaveLength(3);
			b.fire("pointerup", mouseAt(500, 400, 40, 0));
			r.boards.unmountAll();
			await settle();
			expect(r.queued.get("id1.board")?.strokes, "the file under the new id: the pen line and the mouse stroke").toHaveLength(2);
			expect(r.queued.get("id1.board")?.strokes.some((s) => s.id === "s0"), "a stroke read from a file was written under the new id").toBe(false);
			expect(r.calls.filter((c) => c.startsWith("schedule:") || c.startsWith("saveNow:")), "the writes").toEqual(["schedule:id1.board"]);
			expect(r.written.has("mine.board"), "the retired id's file was written again").toBe(false);
		} finally {
			setMouseInk(false);
		}
	});

	it("ink that reaches the ink folder while the board is open in two panes: both panes draw it at the next check, and a pane with a stroke in contact draws it at its lift, with its own stroke", async () => {
		const r = rig();
		seed(r, "a.canvas");
		const shown = shownByBoard();
		const a = fakeBoard();
		const b = fakeBoard();
		r.boards.sync([{ view: fakeView("a.canvas", a) }, { view: fakeView("a.canvas", b) }]);
		await settle();
		expect([shown.get(a.board), shown.get(b.board)], "both panes before the sync").toEqual([["s0"], ["s0"]]);
		const theirs = { ...emptyPage("seed.board"), surface: "canvas-board", boardPaths: ["a.canvas"], strokes: [strokeAt("s0", 0, 0), strokeAt("k1", 20, 20)] } as PageData;
		let arrived = true;
		const files = {
			externallyChanged: async () => arrived,
			hasQueuedWrite: (id: string) => r.queued.has(id),
			resolveFor: async (id: string) => ({ path: id, found: r.written.has(id) }),
			readText: async (id: string) => serializePage(r.written.get(id) as PageData),
		};
		r.written.set("seed.board", theirs);
		r.line(b, 100, 100, 300, 200, { hold: true });
		r.clock.now += 5000;
		expect(await r.store.reloadOpen(files, false), "the check took the file in").toBe(true);
		arrived = false;
		expect(shown.get(a.board), "the first pane after the check").toEqual(["s0", "k1"]);
		expect(shown.get(b.board), "the pane with a pen down was redrawn under its stroke").toEqual(["s0"]);
		b.fire("pointerup", { pointerId: 1, pointerType: "pen", isPrimary: true, clientX: 300, clientY: 200, pressure: 0.5, buttons: 0, button: 0, timeStamp: 80, tiltX: 0, tiltY: 0 });
		expect(shown.get(b.board), "the second pane after its lift").toHaveLength(3);
		expect(shown.get(b.board)?.slice(0, 2), "the second pane after its lift").toEqual(["s0", "k1"]);
		expect(shown.get(a.board), "the first pane after the second pane's stroke").toHaveLength(3);
		r.boards.unmountAll();
		await settle();
		expect(r.written.get("seed.board")?.strokes, "the file: the board's ink, the other device's stroke and this device's").toHaveLength(3);
	});
});

describe("board controller: a tip mode the board's strip does not show", () => {
	afterEach(() => setTipMode("nib"));

	async function counted() {
		const r = rig();
		const began: string[] = [];
		const boards = new BoardControllers({
			...r.host,
			wet: () => ({ ...wet(), beginStroke: () => void began.push("began") }),
		});
		const fb = fakeBoard();
		boards.sync([{ view: fakeView("a.canvas", fb) }]);
		await settle();
		return { r, boards, fb, began };
	}

	const penLine = (fb: FakeBoard, x0: number, y0: number, x1: number, y1: number, more: object = {}): boolean[] => {
		const at = (x: number, y: number, t: number, buttons = 1) => ({ pointerId: 1, pointerType: "pen", isPrimary: true, clientX: x, clientY: y, pressure: 0.5, buttons, button: 0, timeStamp: t, tiltX: 0, tiltY: 0, ...more });
		const got = [fb.fire("pointerdown", at(x0, y0, 0))];
		for (let i = 1; i <= 8; i++) got.push(fb.fire("pointermove", at(x0 + ((x1 - x0) * i) / 8, y0 + ((y1 - y0) * i) / 8, i * 8)));
		got.push(fb.fire("pointerup", { ...at(x1, y1, 80, 0), pressure: 0 }));
		return got;
	};

	for (const mode of ["lasso", "pan", "space"] as const) {
		it(`with ${mode} picked, a pen line on a board draws nothing, moves nothing and writes nothing, and the note keeps ${mode}`, async () => {
			const { r, boards, fb, began } = await counted();
			setTipMode(mode);
			const view = { x: fb.board.x, y: fb.board.y, zoom: fb.board.zoom };
			const reached = penLine(fb, 100, 100, 300, 200);
			expect(began, "the pen began a stroke on the board").toEqual([]);
			expect(r.store.strokes("a.canvas"), "the pen left ink on the board").toHaveLength(0);
			expect(Object.keys(r.owners).length + r.queued.size, "the pen made the board an ink file").toBe(0);
			expect(reached.some(Boolean), "the pen's events reached the board, which pans or drags with them").toBe(false);
			expect({ x: fb.board.x, y: fb.board.y, zoom: fb.board.zoom }, "the board moved").toEqual(view);
			expect(tipMode(), "the note's own mode").toBe(mode);
			boards.unmountAll();
		});
	}

	it("with Pen picked, a pen line on a board still inks and writes it", async () => {
		const { r, boards, fb, began } = await counted();
		setTipMode("nib");
		penLine(fb, 100, 100, 300, 200);
		expect(began, "the pen began no stroke").toEqual(["began"]);
		expect(r.store.strokes("a.canvas"), "the pen's line on the board").toHaveLength(1);
		expect(Object.keys(r.owners), "the board's ink file").toHaveLength(1);
		boards.unmountAll();
	});

	it("with Lasso picked, the pen's eraser end still erases on a board", async () => {
		const r = rig();
		seed(r, "a.canvas");
		const fb = fakeBoard();
		r.boards.sync([{ view: fakeView("a.canvas", fb) }]);
		await settle();
		setTipMode("lasso");
		const end = (t: number, buttons: number, button: number) => ({ pointerId: 7, pointerType: "pen", isPrimary: true, clientX: 405, clientY: 302, pressure: buttons ? 0.5 : 0, buttons, button, timeStamp: t, tiltX: 0, tiltY: 0 });
		fb.fire("pointerdown", end(0, 32, 5));
		r.runFrame();
		fb.fire("pointerup", end(16, 0, 5));
		expect(r.queued.get("seed.board")?.strokes, "the seeded stroke after the eraser end went over it").toEqual([]);
		r.boards.unmountAll();
	});
});

describe("board controller: two panes on one board, undo in one", () => {
	it("A draws, B draws, undo in A: B's stroke stays in the file, and both panes show it", async () => {
		const r = rig();
		const a = fakeBoard();
		const b = fakeBoard();
		r.boards.sync([{ view: fakeView("a.canvas", a) }, { view: fakeView("a.canvas", b) }]);
		await settle();
		const shown = shownByBoard();
		r.line(a, 100, 100, 300, 200);
		const [s1] = idsOf(r.store.strokes("a.canvas"));
		expect(shown.get(b.board), "pane B after A's stroke").toEqual([s1]);
		r.line(b, 100, 300, 300, 400);
		const s2 = idsOf(r.store.strokes("a.canvas")).find((id) => id !== s1);
		expect(s2, "premise: B's stroke is in the copy").toBeTruthy();
		a.board.undo();
		const id = idOf(r, "a.canvas");
		expect(idsOf(r.queued.get(id)?.strokes ?? []), "the file after undo in A").toEqual([s2]);
		expect({ a: shown.get(a.board), b: shown.get(b.board) }, "the panes after undo in A").toEqual({ a: [s2], b: [s2] });
		a.board.redo();
		expect(idsOf(r.queued.get(id)?.strokes ?? []), "the file after redo in A").toEqual([s1, s2]);
		r.boards.unmountAll();
	});

	it("A draws while B's stroke is live: B's wet canvas stays where its stroke began, and B shows A's stroke after its lift", async () => {
		const r = rig();
		seed(r, "a.canvas");
		const made: BandCanvas[] = [];
		const boards = new BoardControllers({
			...r.host,
			makeCanvas: () => {
				const c = bandCanvas();
				made.push(c);
				return c;
			},
		});
		const a = fakeBoard();
		const b = fakeBoard();
		boards.sync([{ view: fakeView("a.canvas", a) }, { view: fakeView("a.canvas", b) }]);
		await settle();
		expect(made.length, "premise: two bands of six canvases").toBe(12);
		const bWet = made[10] as BandCanvas;
		r.line(b, 300, 300, 500, 400, { hold: true, id: 2 });
		b.board.zoom = 1;
		const before = placeOf(bWet);
		r.line(a, 100, 100, 300, 200);
		expect(placeOf(bWet), "A's stroke moved B's live wet canvas").toEqual(before);
		const shown = shownByBoard();
		b.fire("pointerup", { ...penAt(500, 400, 80, 0), pointerId: 2 });
		expect(shown.get(b.board)?.length, "B after its lift: the seed, A's stroke and its own").toBe(3);
		boards.unmountAll();
	});
});

describe("board controller: two panes on one board, an erase in one", () => {
	afterEach(() => setTipMode("nib"));

	it("A erases live, B draws and commits, A ends the erase: B's stroke stays in the file, and both panes show it", async () => {
		const r = rig();
		seed(r, "a.canvas");
		const a = fakeBoard();
		const b = fakeBoard();
		r.boards.sync([{ view: fakeView("a.canvas", a) }, { view: fakeView("a.canvas", b) }]);
		await settle();
		const shown = shownByBoard();
		setTipMode("eraser");
		const at = (x: number, y: number, t: number, buttons: number) => ({ pointerId: 7, pointerType: "pen", isPrimary: true, clientX: x, clientY: y, pressure: 0.5, buttons, button: 0, timeStamp: t, tiltX: 0, tiltY: 0 });
		a.fire("pointerdown", at(405, 302, 0, 1));
		r.runFrame();
		expect(shown.get(a.board), "premise: A's live erase took the seed off A").toEqual([]);
		setTipMode("nib");
		r.line(b, 100, 300, 300, 400, { id: 2 });
		const s2 = idsOf(r.store.strokes("a.canvas")).find((id) => id !== "s0");
		expect(idsOf(r.store.strokes("a.canvas")), "premise: B's stroke is in the copy beside the seed").toEqual(["s0", s2]);
		a.fire("pointerup", at(405, 302, 16, 0));
		expect(idsOf(r.queued.get("seed.board")?.strokes ?? []), "the file after A's erase").toEqual([s2]);
		expect({ a: shown.get(a.board), b: shown.get(b.board) }, "the panes after A's erase").toEqual({ a: [s2], b: [s2] });
		r.boards.unmountAll();
	});

	const erasePen = (x: number, y: number, t: number, buttons: number) => ({ pointerId: 7, pointerType: "pen", isPrimary: true, clientX: x, clientY: y, pressure: 0.5, buttons, button: 0, timeStamp: t, tiltX: 0, tiltY: 0 });

	it("Ctrl+Z during a live erase in the same pane, then lift: the stroke the undo brought back stays in the file and on screen", async () => {
		const r = rig();
		seed(r, "a.canvas");
		const a = fakeBoard();
		r.boards.sync([{ view: fakeView("a.canvas", a) }]);
		await settle();
		const shown = shownByBoard();
		r.line(a, 100, 100, 300, 200);
		const s1 = idsOf(r.store.strokes("a.canvas")).find((id) => id !== "s0");
		setTipMode("eraser");
		a.fire("pointerdown", erasePen(200, 150, 0, 1));
		a.fire("pointerup", erasePen(200, 150, 16, 0));
		expect(idsOf(r.store.strokes("a.canvas")), "premise: the first erase took A's stroke").toEqual(["s0"]);
		a.fire("pointerdown", erasePen(405, 302, 32, 1));
		a.board.undo();
		expect(idsOf(r.store.strokes("a.canvas")), "premise: Ctrl+Z mid-erase put A's stroke back in the copy").toEqual(["s0", s1]);
		a.fire("pointerup", erasePen(405, 302, 48, 0));
		expect(idsOf(r.queued.get("seed.board")?.strokes ?? []), "the file after the lift").toEqual([s1]);
		expect(shown.get(a.board), "the pane after the lift").toEqual([s1]);
		r.boards.unmountAll();
	});

	it("Ctrl+Z during a live erase in the same pane, then lift: the stroke the undo took out stays out of the file and off screen", async () => {
		const r = rig();
		seed(r, "a.canvas");
		const a = fakeBoard();
		r.boards.sync([{ view: fakeView("a.canvas", a) }]);
		await settle();
		const shown = shownByBoard();
		r.line(a, 100, 100, 300, 200);
		expect(r.store.strokes("a.canvas").length, "premise: A's stroke is in the copy beside the seed").toBe(2);
		setTipMode("eraser");
		a.fire("pointerdown", erasePen(405, 302, 0, 1));
		a.board.undo();
		expect(idsOf(r.store.strokes("a.canvas")), "premise: Ctrl+Z mid-erase took A's stroke out of the copy").toEqual(["s0"]);
		a.fire("pointerup", erasePen(405, 302, 16, 0));
		expect(idsOf(r.queued.get("seed.board")?.strokes ?? []), "the file after the lift").toEqual([]);
		expect(shown.get(a.board), "the pane after the lift").toEqual([]);
		r.boards.unmountAll();
	});
});

describe("board controller: a band redraw waits for the live stroke's end", () => {
	async function liveRig() {
		const r = rig();
		seed(r, "a.canvas");
		const made: BandCanvas[] = [];
		const boards = new BoardControllers({
			...r.host,
			makeCanvas: () => {
				const c = bandCanvas();
				made.push(c);
				return c;
			},
		});
		const fb = fakeBoard();
		boards.sync([{ view: fakeView("a.canvas", fb) }]);
		await settle();
		r.runFrame();
		r.runFrame();
		r.line(fb, 100, 100, 200, 150);
		return { r, boards, fb, penWet: made[4] as BandCanvas };
	}

	it("a zoom mid-stroke, then held: the settle leaves the live stroke's wet canvas where the stroke began", async () => {
		const { r, boards, fb, penWet } = await liveRig();
		r.line(fb, 300, 300, 500, 400, { hold: true, id: 2 });
		const before = placeOf(penWet);
		fb.board.zoom = 1;
		for (let i = 0; i < 4; i++) r.runFrame();
		expect(placeOf(penWet), "a settle mid-stroke moved the live stroke's wet canvas").toEqual(before);
		boards.unmountAll();
	});

	it("a zoom mid-stroke, then Ctrl+Z: the undo lands in the copy, and the live stroke's wet canvas stays where the stroke began", async () => {
		const { r, boards, fb, penWet } = await liveRig();
		r.line(fb, 300, 300, 500, 400, { hold: true, id: 2 });
		const before = placeOf(penWet);
		fb.board.zoom = 1;
		fb.board.undo();
		expect(r.store.strokes("a.canvas").length, "premise: the undo took the finished stroke").toBe(1);
		expect(placeOf(penWet), "an undo mid-stroke moved the live stroke's wet canvas").toEqual(before);
		boards.unmountAll();
	});
});
