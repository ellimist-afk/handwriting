import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const notes = vi.hoisted(() => {
	const shown: unknown[] = [];
	class RecNotice {
		readonly containerEl = { addEventListener: () => undefined };
		readonly messageEl = { createDiv: () => ({ createEl: () => ({ addEventListener: () => undefined }) }) };
		constructor(message: unknown) {
			shown.push(message);
		}
		hide(): void {}
	}
	return { RecNotice, shown };
});
vi.mock("obsidian", async (importOriginal) => ({ ...(await importOriginal<object>()), Notice: notes.RecNotice }));

import type { PenStyle } from "../ink/PenStyle";
import { computeBBox, type InkPoint, type InkStroke } from "../ink/Stroke";
import { PalmGate } from "../input/PalmGate";
import { liveRouters } from "../inline/InlinePenRouterTrace";
import { attachButtonPoint } from "../inline/LassoTransform";
import { setMouseInk } from "../inline/MouseInk";
import { mountPenOnlyGate, mountPenOnlyReading, resetPenOnlyForTest, setPenOnly, unmountAllPenOnlyGates } from "../inline/PenOnlyTouch";
import { emptyPage, type PageData } from "../model/PageData";
import type { BandCanvas } from "./BoardBand";
import { type BoardControllerHost, BoardControllers } from "./BoardController";
import type { BoardHead, BoardWet } from "./BoardInkPath";
import { BoardStore } from "./BoardStore";

const RECT = { left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600 };

interface Place {
	box: object;
	own?: string;
	closest(sel: string): object | null;
}
const place = (box: object, own?: string): Place => ({ box, own, closest: (sel) => (own && sel.split(",").some((s) => s.trim() === `.${own}`) ? {} : null) });

interface Card { id: string; x: number; y: number; width: number; height: number; isEditing: boolean; nodeEl?: { contains(n: unknown): boolean } }

function fakeWin() {
	const listeners: Array<{ type: string; fn: (e: Event) => void }> = [];
	return {
		listeners,
		document: { getElementsByClassName: () => [] },
		addEventListener: (type: string, fn: (e: Event) => void) => void listeners.push({ type, fn }),
		removeEventListener: (type: string, fn: (e: Event) => void) => {
			const at = listeners.findIndex((l) => l.type === type && l.fn === fn);
			if (at >= 0) listeners.splice(at, 1);
		},
	};
}

function fakeBoard(win: object) {
	const frame = new Map<string, Set<(e: Event) => void>>();
	const nodes = new Map<string, Card>();
	const calls: string[] = [];
	const handles: { target: Card | null; interactionEl: { contains(n: unknown): boolean } } = { target: null, interactionEl: { contains: (n) => n === handle } };
	const board = {
		x: 0, y: 0, zoom: 0, scale: 1,
		nodes,
		selection: new Set<Card>(),
		nodeInteractionLayer: handles,
		menu: { selection: { selectionEl: null as Place | null } },
		selectOnly(card: Card): void {
			if (board.selection.size === 1 && board.selection.has(card)) return;
			for (const c of board.selection) c.isEditing = false;
			board.selection.clear();
			board.selection.add(card);
			calls.push(card.id);
		},
		deselectAll(): void {
			if (board.selection.size === 0) return;
			for (const c of board.selection) c.isEditing = false;
			board.selection.clear();
			calls.push("none");
		},
		posFromClient: (p: { x: number; y: number }) => ({ x: p.x - 400 + board.x, y: p.y - 300 + board.y }),
		canvasEl: { getBoundingClientRect: () => RECT, appendChild: <T>(c: T) => c },
		wrapperEl: {
			getBoundingClientRect: () => RECT,
			appendChild: <T>(c: T) => c,
			addEventListener: (t: string, fn: (e: Event) => void) => void (frame.get(t) ?? frame.set(t, new Set()).get(t)!).add(fn),
			removeEventListener: (t: string, fn: (e: Event) => void) => void frame.get(t)?.delete(fn),
			setPointerCapture: () => undefined,
			contains: (n: unknown) => n === board.wrapperEl || (n as Place).box === board,
			ownerDocument: { defaultView: win },
		},
		history: { data: [{}] as unknown[], current: 0, push: () => undefined, replace: () => undefined },
		undo: () => undefined,
		redo: () => undefined,
		requestPushHistory: { run: () => undefined },
		requestSave: () => void calls.push("the .canvas file was saved"),
	};
	const handle = place(board);
	const frameOfMany = place(board);
	board.menu.selection.selectionEl = frameOfMany;
	const addCard = (id: string, x: number, y: number, inside = place(board)): Place => {
		nodes.set(id, { id, x, y, width: 200, height: 100, isEditing: false, nodeEl: { contains: (n) => n === inside } });
		return inside;
	};
	return { board, frame, calls, addCard, handle, frameOfMany, arrow: place(board), sheet: place(board, "canvas-mover"), controls: place(board, "canvas-controls") };
}

const canvas = (): BandCanvas => {
	const style = {} as CSSStyleDeclaration;
	const ctx = new Proxy({}, { get: () => () => undefined, set: () => true });
	return { width: 0, height: 0, style, setCssStyles: (s: object) => void Object.assign(style, s), getContext: () => ctx, getBoundingClientRect: () => RECT } as unknown as BandCanvas;
};
const wet = (): BoardWet => ({ shape: false, applyDpr: () => undefined, beginStroke: () => undefined, appendPoint: () => undefined, clear: () => undefined, clearStroke: () => undefined, contactHalfWidth: () => 1, liveWidthPx: () => 1, head: () => undefined, liveHalfWidth: () => 1, setDiscScreen: () => undefined });
const head = (): BoardHead => ({ applyDpr: () => undefined, clear: () => undefined, clearAll: () => undefined, setDiscScreen: () => undefined, drawHead: () => undefined, draw: () => undefined });

function lineAt(id: string, x: number, y: number): InkStroke {
	const points: InkPoint[] = [0, 5, 10].map((d) => ({ x: x + d, y, pressure: 0.5, t: d }));
	return { id, tool: "pen", color: "#000000", width: 2, createdAt: 1, points, bbox: computeBBox(points, 4) } as unknown as InkStroke;
}

const settle = async (): Promise<void> => {
	for (let i = 0; i < 30; i++) await Promise.resolve();
};

type Order = "pointer first" | "touch first" | "pointer alone";
const ORDERS: Order[] = ["pointer first", "touch first", "pointer alone"];

const FINGER = { rx: 31.5, ry: 32 };
const PALM = { rx: 21.5, ry: 42 };

const CARD_1 = { x: -300, y: -200, width: 200, height: 100 };
const MID = attachButtonPoint(CARD_1, 1);
const AT = { one: [200, 150], two: [600, 150], button: [MID.x + 400, MID.y + 300], bare: [400, 500] } as const;

let made: Array<{ off: () => void }> = [];

async function rig(ink = true) {
	const win = fakeWin();
	const fb = fakeBoard(win);
	const one = fb.addCard("one", CARD_1.x, CARD_1.y);
	const two = fb.addCard("two", 100, -200);
	const palm = new PalmGate();
	const notePalm = new PalmGate();
	const noteRouter = { gate: notePalm } as never;
	liveRouters.add(noteRouter);
	const written = new Map<string, PageData>();
	if (ink) written.set("a.board", { ...emptyPage("a.board"), surface: "canvas-board", boardPaths: ["a.canvas"], strokes: [lineAt("on", -280, -150)] } as PageData);
	const store = new BoardStore({
		owners: (): Record<string, string> => (ink ? { "a.board": "a.canvas" } : {}),
		saveOwners: () => undefined,
		newId: () => "new.board",
		load: async (id) => (written.has(id) ? { data: written.get(id)! } : null),
		schedule: () => undefined,
		saveNow: async (id, page) => void written.set(id, page),
		landed: () => true,
		remove: async () => true,
		exists: () => true,
		setTimer: () => 0,
		clearTimer: () => undefined,
		notice: () => undefined,
	});
	const frames: Array<() => void> = [];
	const host: BoardControllerHost = {
		store,
		dpr: () => 1,
		makeLayer: () => ({ style: {} as CSSStyleDeclaration, appendChild: <T>(c: T) => c, remove: () => undefined }),
		makeCanvas: canvas,
		wet,
		head,
		nib: () => ({ tool: "pen", color: "#112233", width: 2 }),
		style: (nib) => ({ color: nib.color, baseWidth: nib.width, minWidthFactor: 0.5 }) as PenStyle,
		eraserRadiusPx: () => 10,
		eraseWholeStrokes: () => false,
		palm: () => palm,
		keys: () => ({ activateBoard: () => undefined, focusedEditor: () => null }),
		frame: (fn) => frames.push(fn),
		cancelFrame: () => void frames.splice(0),
		now: () => performance.now(),
		tools: () => null,
	};
	const boards = new BoardControllers(host);
	const note = () => {
		const box = {};
		return { owner: {}, scroller: { contains: (n: unknown) => (n as Place).box === box } as unknown as HTMLElement, line: place(box) };
	};
	const before = note();
	const after = note();
	const w = win as unknown as Window;
	mountPenOnlyReading(w, () => false);
	mountPenOnlyGate(before.owner, before.scroller, w, () => false);
	const leaf = { view: { getViewType: () => "canvas", file: { path: "a.canvas" }, canvas: fb.board, containerEl: { closest: () => null }, contentEl: {}, onUnloadFile: async () => undefined } };
	boards.sync([leaf]);
	await settle();
	mountPenOnlyGate(after.owner, after.scroller, w, () => false);
	made.push({
		off: () => {
			boards.unmountAll();
			liveRouters.delete(noteRouter);
		},
	});

	const frame = (): void => {
		for (let i = 0; i < 2; i++) for (const fn of frames.splice(0)) fn();
	};
	const heard: string[] = [];
	const send = (type: string, target: unknown, fields: object): boolean => {
		const e = new Event(type, { cancelable: true });
		let stopped = false;
		for (const k of ["stopPropagation", "stopImmediatePropagation"]) Object.defineProperty(e, k, { value: () => void (stopped = true) });
		for (const [k, v] of Object.entries({ target, ...fields })) Object.defineProperty(e, k, { value: v });
		for (const l of [...win.listeners]) if (l.type === type) l.fn(e);
		if (stopped || !fb.board.wrapperEl.contains(target)) return !stopped;
		for (const fn of [...(fb.frame.get(type) ?? [])]) fn(e);
		if (!stopped) heard.push(type);
		return !stopped;
	};
	const down = new Map<number, { identifier: number }>();
	const step = (what: "down" | "move" | "up" | "cancel", id: number, target: unknown, x: number, y: number, o: { size?: typeof FINGER; order?: Order } = {}): boolean => {
		const { size = FINGER, order = "pointer first" } = o;
		const isPrimary = down.size === 0 || [...down.keys()][0] === id;
		const t = { identifier: 100 + id, clientX: x, clientY: y, target, radiusX: size.rx, radiusY: size.ry };
		if (what === "up" || what === "cancel") down.delete(id);
		else down.set(id, t);
		const pointer = () => send(`pointer${what}`, target, { pointerType: "touch", pointerId: id, isPrimary, clientX: x, clientY: y, width: size.rx * 2, height: size.ry * 2, button: 0, buttons: 1 });
		const touch = () => send({ down: "touchstart", move: "touchmove", up: "touchend", cancel: "touchcancel" }[what], target, { changedTouches: [t], touches: [...down.values()] });
		const got = order === "pointer alone" ? [pointer()] : order === "pointer first" ? [pointer(), touch()] : [touch(), pointer()];
		return got.some(Boolean);
	};
	let nextId = 10;
	const tap = (target: unknown, [x, y]: readonly [number, number], o: { ms?: number; dx?: number; size?: typeof FINGER; order?: Order } = {}): boolean => {
		const { ms = 80, dx = 2 } = o;
		const id = nextId++;
		const got = [step("down", id, target, x, y, o)];
		vi.advanceTimersByTime(ms / 2);
		got.push(step("move", id, target, x + dx, y, o));
		vi.advanceTimersByTime(ms / 2);
		got.push(step("up", id, target, x + dx, y, o));
		return got.some(Boolean);
	};
	const pen = (type: string, x: number, y: number, buttons: number, target: unknown = fb.board.wrapperEl): boolean =>
		send(type, target, { pointerType: "pen", pointerId: 900, isPrimary: true, clientX: x, clientY: y, pressure: buttons ? 0.5 : 0, button: 0, buttons, width: 1, height: 1, timeStamp: performance.now(), tiltX: 0, tiltY: 0 });
	const penLine = (): void => {
		pen("pointerdown", 60, 400, 1);
		for (let i = 1; i <= 3; i++) {
			vi.advanceTimersByTime(8);
			pen("pointermove", 60 + i * 10, 400, 1);
		}
		pen("pointerup", 90, 400, 0);
	};
	const selected = () => [...fb.board.selection].map((c) => c.id);
	const tied = () => store.cardGroups("a.canvas").length;
	const wrap = fb.board.wrapperEl;
	const reset = (): void => {
		fb.board.selection.clear();
		fb.board.selection.add(fb.board.nodes.get("one")!);
		fb.calls.length = 0;
		frame();
	};
	const tries = (act: (target: unknown, at: readonly [number, number]) => void): string[] => {
		const out: string[] = [];
		for (const [name, target, at] of [["card", two, AT.two], ["button", fb.arrow, AT.button], ["bare", wrap, AT.bare]] as const) {
			reset();
			const was = tied();
			act(target, at);
			if (fb.calls.length > 0 || tied() !== was) out.push(name);
		}
		return out;
	};
	return { ...fb, win, one, two, wrap, before, after, store, notePalm, frame, heard, send, step, tap, pen, penLine, selected, tied, reset, tries, camera: () => [fb.board.x, fb.board.y, fb.board.zoom] };
}
type Rig = Awaited<ReturnType<typeof rig>>;

const ALL = ["card", "button", "bare"];
const turnOn = (): void => {
	setPenOnly(true);
	vi.advanceTimersByTime(6000);
};

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
	vi.advanceTimersByTime(60_000);
	resetPenOnlyForTest();
	notes.shown.length = 0;
});

afterEach(() => {
	for (const m of made.splice(0)) m.off();
	made = [];
	unmountAllPenOnlyGates();
	resetPenOnlyForTest();
	setMouseInk(false);
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

describe("board, Pen only on: a finger's clean tap", () => {
	it.each(ORDERS)("%s: on a card it selects that card, once; on the empty board it clears; the board hears nothing of it and saves nothing", async (order) => {
		const r = await rig(false);
		turnOn();
		expect(r.tap(r.one, AT.one, { order }), "the board or the browser got an event of the tap").toBe(false);
		expect(r.selected()).toEqual(["one"]);
		expect(r.calls, "one tap, one selection").toEqual(["one"]);
		vi.advanceTimersByTime(200);
		r.tap(r.two, AT.two, { order });
		expect(r.selected(), "the other card alone").toEqual(["two"]);
		r.tap(r.two, AT.two, { order });
		expect(r.calls, "a tap on the card selected already changes nothing").toEqual(["one", "two"]);
		r.tap(r.wrap, AT.bare, { order });
		expect(r.selected()).toEqual([]);
		r.tap(r.wrap, AT.bare, { order });
		expect(r.calls).toEqual(["one", "two", "none"]);
		expect(r.heard).toEqual([]);
	});

	it.each(ORDERS)("%s: on the link button it presses it once, on a finger's larger square too: the ink is tied, a second tap unties it, the card stays selected", async (order) => {
		const r = await rig();
		turnOn();
		r.tap(r.one, AT.one, { order });
		r.frame();
		expect(r.tied(), "premise: loose ink").toBe(0);
		expect(r.tap(r.arrow, [AT.button[0] + 18, AT.button[1]], { order })).toBe(false);
		expect(r.tied(), "tied once: a press of the pen router's own would untie it again").toBe(1);
		r.frame();
		r.tap(r.arrow, AT.button, { order });
		expect(r.tied()).toBe(0);
		expect(r.selected()).toEqual(["one"]);
		expect(r.calls, "the button's tap selected or cleared nothing").toEqual(["one"]);
		expect(r.heard).toEqual([]);
	});

	it("on the link button over another card it presses the button, and the other card is not selected", async () => {
		const r = await rig();
		const under = r.addCard("under", -290, -90);
		turnOn();
		r.tap(r.one, AT.one);
		r.frame();
		r.tap(under, AT.button);
		expect([r.tied(), r.selected()]).toEqual([1, ["one"]]);
	});

	it("on the handles Canvas lays over the card a pen hovered last, it selects that card, as a click there does", async () => {
		const r = await rig();
		turnOn();
		r.reset();
		r.board.nodeInteractionLayer.target = r.board.nodes.get("two")!;
		r.tap(r.handle, [600, 195]);
		expect(r.calls).toEqual(["two"]);
	});

	it("with several cards selected it clears them on the empty board between them too, which is Canvas's frame round them", async () => {
		const r = await rig();
		turnOn();
		for (const card of r.board.nodes.values()) r.board.selection.add(card);
		r.tap(r.frameOfMany, [400, 150]);
		expect([r.calls, r.selected()]).toEqual([["none"], []]);
	});

	it.each(ORDERS.flatMap((order) => [true, false].map((early) => ({ order, early }))))("$order, Pen only on before the board opens: $early: a card whose text shows as a reading view is selected; a note's reading view beside it is not the board's", async ({ order, early }) => {
		if (early) turnOn();
		const r = await rig();
		if (!early) turnOn();
		const inReading = (box: object, ...outer: Array<{ cls: string; type?: string }>) => {
			const chain = [{ cls: "markdown-preview-sizer" }, { cls: "markdown-reading-view" }, ...outer] as Array<{ cls: string; type?: string }>;
			const parentElement = chain.reduceRight<object | null>((up, c) => ({ classList: { contains: (n: string) => n === c.cls }, getAttribute: () => c.type ?? null, parentElement: up, children: [] }), null);
			return Object.assign(place(box), { classList: { contains: () => false }, parentElement });
		};
		const text = inReading(r.board, { cls: "canvas-node" }, { cls: "workspace-leaf-content", type: "canvas" });
		r.addCard("read", 100, 100, text);
		const note = inReading({}, { cls: "workspace-leaf-content", type: "markdown" });
		expect(r.tap(text, [600, 450], { order })).toBe(false);
		expect([r.calls, r.selected()]).toEqual([["read"], ["read"]]);
		expect(r.tap(note, [600, 450], { order }), "premise: the reading view's gate is up and eats a note's finger").toBe(false);
		r.tap(r.one, AT.one, { order });
		expect(r.calls, "the finger on the note changed nothing, the next tap here does").toEqual(["read", "one"]);
	});

	it("8 px off, 500 ms long and a 39.5 px finger are still a tap; so is a palm's size where sizes say nothing (Android, iPad)", async () => {
		const r = await rig();
		turnOn();
		expect(r.tries((t, at) => r.tap(t, at, { dx: 8 })), "8 px").toEqual(ALL);
		expect(r.tries((t, at) => r.tap(t, at, { ms: 500 })), "500 ms").toEqual(ALL);
		expect(r.tries((t, at) => r.tap(t, at, { size: { rx: 39.5, ry: 39.5 } })), "39.5 px").toEqual(ALL);
		for (const nav of [{ userAgent: "Mozilla/5.0 (Linux; Android 13)", platform: "Linux armv8l", maxTouchPoints: 10 }, { userAgent: "Mozilla/5.0 (Macintosh)", platform: "MacIntel", maxTouchPoints: 5 }]) {
			vi.stubGlobal("navigator", nav);
			expect(r.tries((t, at) => r.tap(t, at, { size: PALM })), nav.platform).toEqual(ALL);
		}
	});
});

describe("board, Pen only on: what is no clean tap selects nothing, clears nothing and presses nothing", () => {
	const REFUSED: Array<{ name: string; act: (r: Rig, target: unknown, at: readonly [number, number]) => void }> = [
		{ name: "moved 9 px", act: (r, t, at) => void r.tap(t, at, { dx: 9 }) },
		{
			name: "moved away and back",
			act: (r, t, [x, y]) => {
				r.step("down", 1, t, x, y);
				r.step("move", 1, t, x + 30, y);
				r.step("move", 1, t, x, y);
				r.step("up", 1, t, x, y);
			},
		},
		...ORDERS.map((order) => ({
			name: `lifted 12 px off with no move before it, ${order}`,
			act: (r: Rig, t: unknown, [x, y]: readonly [number, number]) => {
				r.step("down", 1, t, x, y, { order });
				r.step("up", 1, t, x + 12, y, { order });
			},
		})),
		{ name: "501 ms long", act: (r, t, at) => void r.tap(t, at, { ms: 502 }) },
		{
			name: "joined by a second finger, also one that has lifted again",
			act: (r, t, [x, y]) => {
				r.step("down", 1, t, x, y);
				r.step("down", 2, r.wrap, 50, 50);
				r.step("up", 2, r.wrap, 50, 50);
				r.step("up", 1, t, x, y);
			},
		},
		{
			name: "joined by a second finger that stays longer",
			act: (r, t, [x, y]) => {
				r.step("down", 1, t, x, y);
				r.step("down", 2, r.wrap, 50, 50);
				r.step("up", 1, t, x, y);
				r.step("up", 2, r.wrap, 50, 50);
			},
		},
		...(["controls", "before"] as const).map((where) => ({
			name: `joined by a finger on ${where === "controls" ? "Canvas's own buttons" : "a note beside the board"}`,
			act: (r: Rig, t: unknown, [x, y]: readonly [number, number]) => {
				const other = where === "controls" ? r.controls : r.before.line;
				r.step("down", 1, t, x, y);
				r.step("down", 2, other, 780, 20);
				r.step("up", 2, other, 780, 20);
				r.step("up", 1, t, x, y);
			},
		})),
		{
			name: "the second finger, with the first held on Canvas's own buttons",
			act: (r, t, [x, y]) => {
				r.step("down", 1, r.controls, 780, 20);
				r.step("down", 2, t, x, y);
				r.step("up", 2, t, x, y);
				r.step("up", 1, r.controls, 780, 20);
			},
		},
		{ name: "of palm size", act: (r, t, at) => void r.tap(t, at, { size: PALM }) },
		{
			name: "grown to palm size",
			act: (r, t, [x, y]) => {
				r.step("down", 1, t, x, y);
				r.step("move", 1, t, x, y, { size: PALM });
				r.step("up", 1, t, x, y);
			},
		},
		...ORDERS.map((order) => ({
			name: `cancelled, ${order}`,
			act: (r: Rig, t: unknown, [x, y]: readonly [number, number]) => {
				r.step("down", 1, t, x, y, { order });
				r.step("cancel", 1, t, x, y, { order });
			},
		})),
		{
			name: "under a pen that is down, and has stood still for 2 s",
			act: (r, t, at) => {
				r.pen("pointerdown", 60, 400, 1);
				vi.advanceTimersByTime(2000);
				r.tap(t, at);
				r.pen("pointerup", 60, 400, 0);
				vi.advanceTimersByTime(1000);
			},
		},
		{
			name: "249 ms after the pen's lift",
			act: (r, t, at) => {
				r.penLine();
				vi.advanceTimersByTime(249);
				r.tap(t, at);
				vi.advanceTimersByTime(1000);
			},
		},
		{
			name: "299 ms after the pen's last hover",
			act: (r, t, at) => {
				r.pen("pointermove", 60, 400, 0);
				vi.advanceTimersByTime(299);
				r.tap(t, at);
				vi.advanceTimersByTime(1000);
			},
		},
		{
			name: "while the pen writes in the note's pane beside the board",
			act: (r, t, at) => {
				r.notePalm.penStrokeStarted();
				r.tap(t, at);
				r.notePalm.penStrokeEnded(performance.now());
				vi.advanceTimersByTime(1000);
			},
		},
		{
			name: "249 ms after the pen's lift in the note's pane beside the board",
			act: (r, t, at) => {
				r.notePalm.penStrokeStarted();
				r.notePalm.penStrokeEnded(performance.now());
				vi.advanceTimersByTime(249);
				r.tap(t, at);
				vi.advanceTimersByTime(1000);
			},
		},
		{
			name: "down before the pen's stroke in the note's pane, and up during it",
			act: (r, t, [x, y]) => {
				r.step("down", 1, t, x, y);
				r.notePalm.penStrokeStarted();
				r.step("up", 1, t, x, y);
				r.notePalm.penStrokeEnded(performance.now());
				vi.advanceTimersByTime(1000);
			},
		},
		...(["wrap", "before"] as const).map((where) => ({
			name: `with a pen in the air over ${where === "wrap" ? "the board" : "a note beside it"} meanwhile`,
			act: (r: Rig, t: unknown, [x, y]: readonly [number, number]) => {
				r.step("down", 1, t, x, y);
				vi.advanceTimersByTime(20);
				r.pen("pointermove", 60, 400, 0, where === "wrap" ? r.wrap : r.before.line);
				vi.advanceTimersByTime(20);
				r.step("up", 1, t, x, y);
				vi.advanceTimersByTime(1000);
			},
		})),
		{
			name: "during a line of a mouse that inks, begun while the finger was down",
			act: (r, t, [x, y]) => {
				setMouseInk(true);
				const mouse = (type: string, mx: number, buttons: number): boolean => r.send(type, r.wrap, { pointerType: "mouse", pointerId: 1, isPrimary: true, clientX: mx, clientY: 450, pressure: buttons ? 0.5 : 0, button: 0, buttons, timeStamp: performance.now(), tiltX: 0, tiltY: 0 });
				r.step("down", 1, t, x, y);
				mouse("pointerdown", 60, 1);
				r.step("up", 1, t, x, y);
				mouse("pointerup", 60, 0);
				setMouseInk(false);
			},
		},
	];
	const BOTH = REFUSED.flatMap((c) => [true, false].map((early) => ({ ...c, early })));
	it.each(BOTH)("$name, Pen only on before the board opens: $early; the next clean tap does its work", async ({ act, early }) => {
		if (early) turnOn();
		const r = await rig();
		if (!early) turnOn();
		expect(r.tries((t, at) => act(r, t, at))).toEqual([]);
		vi.advanceTimersByTime(1000);
		expect(r.tries((t, at) => r.tap(t, at)), "premise: a clean tap works from here").toEqual(ALL);
	});

	it("251 ms after the pen's lift, and 301 ms after its last hover, a tap does its work: the palm gate's own times", async () => {
		const r = await rig();
		turnOn();
		const later = (pen: () => void, ms: number) => r.tries((t, at) => {
			pen();
			vi.advanceTimersByTime(ms);
			r.tap(t, at);
			vi.advanceTimersByTime(1000);
		});
		expect(later(() => r.penLine(), 251)).toEqual(ALL);
		expect(later(() => r.pen("pointermove", 60, 400, 0), 301)).toEqual(ALL);
		expect(later(() => {
			r.notePalm.penStrokeStarted();
			r.notePalm.penStrokeEnded(performance.now());
		}, 251), "the pen lifted in the note's pane").toEqual(ALL);
	});

	it("while a card is open for typing a tap does nothing, on another card, on the button and on the empty board; a pen down closes it", async () => {
		const r = await rig();
		turnOn();
		const open = r.board.nodes.get("one")!;
		expect(r.tries((t, at) => {
			open.isEditing = true;
			r.tap(t, at);
			expect(open.isEditing, "the tap closed the card").toBe(true);
		})).toEqual([]);
		r.penLine();
		expect([open.isEditing, r.selected()]).toEqual([false, []]);
	});

	it("a tap on an arrow, and on the sheet Canvas lays over the board while Space is held, does nothing; one on Canvas's own buttons is Canvas's", async () => {
		const r = await rig();
		turnOn();
		r.reset();
		r.tap(r.arrow, [400, 20]);
		r.tap(r.sheet, AT.bare);
		r.tap(r.sheet, AT.button);
		expect([r.calls, r.tied(), r.heard]).toEqual([[], 0, []]);
		r.tap(r.controls, AT.button);
		expect([r.calls, r.tied()]).toEqual([[], 0]);
		expect(r.heard).toEqual(["pointerdown", "touchstart", "pointermove", "touchmove", "pointerup", "touchend"]);
	});

	it("a drag and a pinch move nothing, and the board hears neither", async () => {
		const r = await rig();
		turnOn();
		r.reset();
		for (const t of [r.two, r.wrap]) {
			for (const s of [["down", 300], ["move", 340], ["move", 420], ["up", 420]] as const) r.step(s[0], 1, t, s[1], 300);
			r.step("down", 1, t, 300, 300);
			r.step("down", 2, t, 400, 300);
			r.step("move", 2, t, 500, 300);
			r.step("move", 1, t, 200, 300);
			r.step("up", 2, t, 500, 300);
			r.step("up", 1, t, 200, 300);
		}
		expect([r.calls, r.heard, r.camera()]).toEqual([[], [], [0, 0, 0]]);
	});

	it("a writing hand, the palm report's rows (464 ms after the pen's lift): none selects, clears or presses, the pair or either of its contacts alone, also where sizes say nothing", async () => {
		const r = await rig();
		turnOn();
		const rows = (which: "both" | "finger" | "palm") => r.tries((t, [x, y]) => {
			r.penLine();
			vi.advanceTimersByTime(464);
			const f = which !== "palm";
			const p = which !== "finger";
			const [px, py] = f ? [x - 20.5, y + 342.5] : [x, y];
			if (f) r.step("down", 1, t, x, y);
			vi.advanceTimersByTime(0.3);
			if (p) r.step("down", 2, t, px, py, { size: PALM });
			for (let i = 1; i <= 10; i++) {
				vi.advanceTimersByTime(8);
				if (f) r.step("move", 1, t, x + 2.2 * i, y + 10.05 * i);
				if (p) r.step("move", 2, t, px + 4.25 * i, py - 10.1 * i, { size: PALM });
			}
			if (f) r.step("up", 1, t, x + 22, y + 100.5);
			if (p) r.step("up", 2, t, px + 42.5, py - 101, { size: PALM });
			vi.advanceTimersByTime(200);
			r.penLine();
			vi.advanceTimersByTime(300);
		});
		const seen = () => ({ both: rows("both"), finger: rows("finger"), palm: rows("palm") });
		expect(seen(), "where a palm's size is told").toEqual({ both: [], finger: [], palm: [] });
		vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 (Linux; Android 13)", platform: "Linux armv8l", maxTouchPoints: 10 });
		expect(seen(), "where it is not").toEqual({ both: [], finger: [], palm: [] });
	});
});

describe("board, Pen only: a Canvas that is not as we know it", () => {
	const boom = (): never => {
		throw new Error("not as we know it");
	};
	it.each<{ name: string; spoil: (b: Rig["board"]) => void; left: string[] }>([
		{ name: "no selectOnly", spoil: (b) => void Reflect.deleteProperty(b, "selectOnly"), left: ["button", "bare"] },
		{ name: "a selectOnly that throws", spoil: (b) => void Object.assign(b, { selectOnly: boom }), left: ["button", "bare"] },
		{ name: "a deselectAll that throws", spoil: (b) => void Object.assign(b, { deselectAll: boom }), left: ["card", "button"] },
		{ name: "a card with no element", spoil: (b) => void Reflect.deleteProperty(b.nodes.get("one")!, "nodeEl"), left: ["button"] },
		{ name: "a card whose element throws", spoil: (b) => void (b.nodes.get("one")!.nodeEl = { contains: boom }), left: ["button"] },
	])("$name: the tap that needs it does nothing, with no error, and the finger is still eaten", async ({ spoil, left }) => {
		const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
		const r = await rig();
		turnOn();
		spoil(r.board);
		expect(r.tries((t, at) => expect(r.tap(t, at)).toBe(false))).toEqual(left);
		expect([r.heard, errors.mock.calls]).toEqual([[], []]);
		errors.mockRestore();
	});

	it("a selection that can't be read: no tap does anything, with no error", async () => {
		const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
		const r = await rig();
		turnOn();
		r.reset();
		Object.defineProperty(r.board, "selection", { configurable: true, get: boom });
		for (const [t, at] of [[r.two, AT.two], [r.arrow, AT.button], [r.wrap, AT.bare]] as const) expect(r.tap(t, at)).toBe(false);
		expect([r.calls, r.tied(), r.heard, errors.mock.calls]).toEqual([[], 0, [], []]);
		errors.mockRestore();
		Object.defineProperty(r.board, "selection", { configurable: true, value: new Set() });
	});
});

describe("board, Pen only: where nothing of this runs", () => {
	it("Pen only off: the finger is the board's, and the plugin selects and clears nothing", async () => {
		const r = await rig();
		r.reset();
		r.tap(r.two, AT.two);
		r.tap(r.wrap, AT.bare);
		expect(r.calls).toEqual([]);
		const one = ["pointerdown", "touchstart", "pointermove", "touchmove", "pointerup", "touchend"];
		expect(r.heard).toEqual([...one, ...one]);
	});

	it("a note beside the board, before or after it: its fingers are eaten and are tries as ever, and the board's selection stays", async () => {
		const r = await rig();
		r.reset();
		for (const n of [r.before, r.after]) {
			setPenOnly(false);
			turnOn();
			notes.shown.length = 0;
			for (let i = 0; i < 3; i++) {
				expect(notes.shown.length, "a notice before the third try").toBe(0);
				expect(r.tap(n.line, AT.two)).toBe(false);
				vi.advanceTimersByTime(400);
			}
			expect(notes.shown.length, "three taps on a note show the notice").toBe(1);
			vi.advanceTimersByTime(60_000);
		}
		expect([r.calls, r.tied()]).toEqual([[], 0]);
	});
});

describe("board, Pen only on: the stuck notice", () => {
	const after3 = async (act: (r: Rig, i: number) => void): Promise<number> => {
		const r = await rig();
		turnOn();
		for (let i = 0; i < 3; i++) {
			act(r, i);
			vi.advanceTimersByTime(400);
		}
		return notes.shown.length;
	};

	it("taps that did something are no tries: three of them show no notice", async () => {
		expect(await after3((r, i) => r.tap(i % 2 ? r.two : r.one, i % 2 ? AT.two : AT.one)), "cards").toBe(0);
		expect(await after3((r, i) => {
			if (i === 0) r.reset();
			r.tap(r.arrow, AT.button);
			r.frame();
		}), "the link button").toBe(0);
	});

	it.each<[string, (r: Rig, i: number) => void]>([
		["on the empty board with nothing selected", (r) => void r.tap(r.wrap, AT.bare)],
		["on an arrow", (r) => void r.tap(r.arrow, [400, 20])],
		["too long for a tap", (r) => void r.tap(r.two, AT.two, { ms: 600 })],
		["a swipe", (r) => void r.tap(r.two, AT.two, { dx: 90 })],
		["with a card open for typing", (r) => {
			if (r.selected().length === 0) r.reset();
			r.board.nodes.get("one")!.isEditing = true;
			r.tap(r.two, AT.two);
		}],
	])("%s: a finger that did nothing is still a try, and three show it", async (_name, act) => {
		expect(await after3(act)).toBe(1);
	});
});
