import { afterEach, describe, expect, it, vi } from "vitest";

const tips = vi.hoisted(() => ({ calls: [] as Array<{ el: unknown; text: unknown; opts: unknown }> }));
vi.mock("obsidian", async (importOriginal) => ({
	...(await importOriginal<object>()),
	displayTooltip: (el: unknown, text: unknown, opts: unknown) => void tips.calls.push({ el, text, opts }),
}));
import { computeBBox, type InkPoint, type InkStroke } from "../ink/Stroke";
import { setTipMode } from "../inline/TipMode";
import { clearToolPicked, markToolPicked, setMouseInk } from "../inline/MouseInk";
import { setPenInk } from "../inline/PenInk";
import { deviceHasNeverSeenAPen, resetPenToolsForTest } from "../inline/PenToolsMode";
import { mountOverlay, RigEl } from "../inline/mountRig.test.util";
import { installFakeWindow } from "../../test/routerHarness";
import { ATTACH_BUTTON_DRAW_PX, attachButtonPoint } from "../inline/LassoTransform";
import { cardAttachmentData, isOpaqueAttachment, readCardAttachment, type AttachmentData, type CardAttachment } from "../inline/InkAttachments";
import { emptyPage, parsePage, serializePage, type PageData } from "../model/PageData";
import type { PenStyle } from "../ink/PenStyle";
import { BoardBand, type BandCanvas } from "./BoardBand";
import { type BoardControllerHost, BoardControllers, type BoardLeaf } from "./BoardController";
import { BoardInkPath, type BoardHead, type BoardWet } from "./BoardInkPath";
import { BoardStore, type BoardStoreHost } from "./BoardStore";

const RECT = { left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600 };

interface Card {
	id: string;
	x: number;
	y: number;
	width: number;
	height: number;
}

function fakeBoard() {
	const listeners = new Map<string, Set<(e: Event) => void>>();
	const nodes = new Map<string, Card>();
	const snap = () => ({ cards: [...nodes.values()].map((n) => ({ ...n })) });
	const restore = () => {
		nodes.clear();
		for (const n of (history.data[history.current] as ReturnType<typeof snap>).cards) nodes.set(n.id, { ...n });
	};
	const history = {
		data: [snap()] as unknown[],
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
		nodes,
		selection: new Set<Card>(),
		posFromClient:(p: { x: number; y: number }) => ({ x: (p.x - 400) / board.scale + board.x, y: (p.y - 300) / board.scale + board.y }),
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
		undo() {
			if (history.current > 0) {
				history.current--;
				restore();
			}
		},
		redo() {
			if (history.current < history.data.length - 1) {
				history.current++;
				restore();
			}
		},
		requestPushHistory: { run: () => undefined },
	};
	const fire = (type: string, fields: object): boolean => {
		const e = new Event(type, { cancelable: true });
		for (const [k, v] of Object.entries(fields)) Object.defineProperty(e, k, { value: v });
		for (const fn of [...(listeners.get(type) ?? [])]) fn(e);
		return !e.defaultPrevented;
	};
	const addCard = (id: string, x: number, y: number, width = 300, height = 200) => {
		nodes.set(id, { id, x, y, width, height });
		history.data[0] = snap();
	};
	const change = (fn: (cards: Map<string, Card>) => void) => {
		fn(nodes);
		history.push(snap());
	};
	return { board, nodes, fire, addCard, change };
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

const madeCanvases: Array<BandCanvas & { attrs: Map<string, string> }> = [];

const buttonCanvas = () => madeCanvases.filter((m) => m.style.pointerEvents === "auto").pop();

function bandCanvas(): BandCanvas {
	const ctx = new Proxy({}, { get: () => () => undefined, set: () => true });
	const style = {} as CSSStyleDeclaration;
	const attrs = new Map<string, string>();
	const c = { width: 0, height: 0, style, attrs, setAttribute: (k: string, v: string) => void attrs.set(k, v), setCssStyles: (s: Partial<CSSStyleDeclaration>) => void Object.assign(style, s), getContext: () => ctx as CanvasRenderingContext2D, getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }) };
	madeCanvases.push(c as unknown as BandCanvas & { attrs: Map<string, string> });
	return c as unknown as BandCanvas;
}

const wet = (): BoardWet => ({ shape: false, applyDpr: () => undefined, beginStroke: () => undefined, appendPoint: () => undefined, clear: () => undefined, clearStroke: () => undefined, contactHalfWidth: () => 1, liveWidthPx: () => 1, head: () => undefined, liveHalfWidth: () => 1, setDiscScreen: () => undefined });
const head = (): BoardHead => ({ applyDpr: () => undefined, clear: () => undefined, clearAll: () => undefined, setDiscScreen: () => undefined, drawHead: () => undefined, draw: () => undefined });

const clock = { now: 0 };
const REAL_MOUSE_MS = 200;

function rig() {
	const owners: Record<string, string> = {};
	const written = new Map<string, PageData>();
	const scheduled = new Map<string, PageData>();
	let n = 0;
	const storeHost: BoardStoreHost = {
		owners: () => owners,
		saveOwners: () => undefined,
		newId: () => `id${++n}.board`,
		load: async (id) => {
			const data = written.get(id);
			return data ? { data: parsePage(serializePage(data), id).data } : null;
		},
		schedule: (id, page) => void scheduled.set(id, page),
		saveNow: async (id, page) => void written.set(id, page),
		landed: () => true,
		remove: async (id) => written.delete(id),
		exists: () => true,
		setTimer: () => 0,
		clearTimer: () => undefined,
		notice: () => undefined,
	};
	const store = new BoardStore(storeHost);
	const frames = new Map<number, () => void>();
	let frameId = 0;
	let toolbar: { undo: () => void; redo: () => void } | null = null;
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
		eraseWholeStrokes: () => false,
		palm: () => ({ penStrokeStarted: () => undefined, penStrokeEnded: () => undefined, penHoverSeen: () => undefined, blocksNewTouch: () => false }),
		keys: () => ({ activateBoard: () => undefined, focusedEditor: () => null }),
		frame: (fn) => {
			frames.set(++frameId, fn);
			return frameId;
		},
		cancelFrame: (h) => void frames.delete(h),
		now: () => clock.now,
		tools: (_view, hooks) => {
			toolbar = hooks;
			return () => undefined;
		},
	};
	const boards = new BoardControllers(host);
	const tick = () => {
		const due = [...frames.values()];
		frames.clear();
		for (const fn of due) fn();
	};
	const frame = () => {
		tick();
		tick();
	};
	return { owners, written, scheduled, store, boards, frame, tick, toolbar: () => toolbar };
}

const settle = async () => {
	for (let i = 0; i < 20; i++) await Promise.resolve();
};

function lineAt(id: string, x: number, y: number, len = 10): InkStroke {
	const points: InkPoint[] = [];
	for (let d = 0; d <= len; d += 5) points.push({ x: x + d, y, pressure: 0.5, t: d });
	return { id, tool: "pen", color: "#000000", width: 2, createdAt: 1, points, bbox: computeBBox(points, 4) } as unknown as InkStroke;
}

function seed(r: ReturnType<typeof rig>, path: string, id: string, strokes: InkStroke[], attachments?: AttachmentData[]): void {
	r.owners[id] = path;
	r.written.set(id, { ...emptyPage(id), surface: "canvas-board", boardPaths: [path], strokes, ...(attachments ? { attachments } : {}) } as PageData);
}

function drawnLog(): { last: () => Map<string, InkStroke> } {
	let last: readonly InkStroke[] = [];
	const real = BoardBand.prototype.redraw;
	vi.spyOn(BoardBand.prototype, "redraw").mockImplementation(function (this: BoardBand, strokes: readonly InkStroke[]) {
		last = strokes;
		real.call(this, strokes);
	});
	return { last: () => new Map(last.map((s) => [s.id, s])) };
}

function moveOf(drawn: InkStroke | undefined, stored: InkStroke): { dx: number; dy: number } | null {
	if (!drawn || drawn.points.length !== stored.points.length) return null;
	const dx = drawn.points[0]!.x - stored.points[0]!.x;
	const dy = drawn.points[0]!.y - stored.points[0]!.y;
	const one = drawn.points.every((p, i) => p.x === stored.points[i]!.x + dx && p.y === stored.points[i]!.y + dy && p.pressure === stored.points[i]!.pressure && p.t === stored.points[i]!.t);
	return one ? { dx, dy } : null;
}

async function openBoard(r: ReturnType<typeof rig>, fb: FakeBoard, path = "a.canvas") {
	const leaf: BoardLeaf = { view: fakeView(path, fb) };
	r.boards.sync([leaf]);
	await settle();
	const c = r.boards.forLeaf(leaf);
	if (!c) throw new Error("no controller");
	return { leaf, c };
}

const ON = lineAt("on", 150, 150);
const PLAIN = lineAt("plain", 600, 500);
const fileOf = (r: ReturnType<typeof rig>, id = "seed.board") => JSON.parse(serializePage(r.written.get(id)!)) as { strokes: unknown[]; attachments?: Array<Record<string, unknown>> };

const select = (fb: FakeBoard, ...ids: string[]) => void (fb.board.selection = new Set(ids.map((id) => fb.nodes.get(id)!)));

function penAt(fb: FakeBoard, pointerId: number, x: number, y: number, t: number, buttons: number) {
	const s = fb.board.scale;
	return { pointerId, pointerType: "pen", isPrimary: true, clientX: (x - fb.board.x) * s + 400, clientY: (y - fb.board.y) * s + 300, pressure: buttons ? 0.5 : 0, buttons, button: 0, timeStamp: t, tiltX: 0, tiltY: 0 };
}

function penLine(fb: FakeBoard, x0: number, y0: number, x1: number, y1: number, pointerId = 8): void {
	const at = (x: number, y: number, t: number, buttons: number) => penAt(fb, pointerId, x, y, t, buttons);
	fb.fire("pointerdown", at(x0, y0, 0, 1));
	for (let i = 1; i <= 4; i++) fb.fire("pointermove", at(x0 + ((x1 - x0) * i) / 4, y0 + ((y1 - y0) * i) / 4, i * 8, 1));
	fb.fire("pointerup", at(x1, y1, 40, 0));
}

function pressButton(fb: FakeBoard, card: string): void {
	const n = fb.nodes.get(card)!;
	const p = attachButtonPoint({ x: n.x, y: n.y, width: n.width, height: n.height }, fb.board.scale);
	penLine(fb, p.x, p.y, p.x, p.y, 9);
}

const ONE = lineAt("one", 150, 150);
const TWO = lineAt("two", 350, 280, 100);
const THREE = (() => {
	const s = lineAt("three", 390, 200, 60);
	return { ...s, points: [...s.points].reverse() };
})();
const mockBoard = () => {
	const fb = fakeBoard();
	fb.addCard("card-1", 100, 100);
	fb.addCard("card-2", 380, 120, 200, 150);
	return fb;
};

afterEach(() => {
	vi.restoreAllMocks();
	setTipMode("nib");
	clock.now = 0;
});

describe("ink rides a board card", () => {
	it("attach: the press writes one v 2 record; the stroke bytes are the same", async () => {
		const r = rig();
		seed(r, "a.canvas", "seed.board", [ON, PLAIN]);
		const before = JSON.stringify(fileOf(r).strokes);
		const fb = fakeBoard();
		fb.addCard("card-1", 100, 100);
		const { c } = await openBoard(r, fb);
		expect(c.attachToCard("card-1", ["on"])).toBe(true);
		await r.store.flush("a.canvas");
		const file = fileOf(r);
		expect(JSON.stringify(file.strokes), "a stroke byte changed at Attach").toBe(before);
		expect(file.attachments).toHaveLength(1);
		expect(file.attachments![0]).toEqual({ v: 2, id: expect.any(String), strokeIds: ["on"], target: { kind: "card", card: "card-1" }, ref: { x: 100, y: 100 } });
		r.boards.unmountAll();
	});

	it("row 1: a drag with snap steps: on every frame, the drop frame too, the ink's drawn offset minus the card's move is 0, read in the same frame", async () => {
		const r = rig();
		seed(r, "a.canvas", "seed.board", [ON]);
		const fb = fakeBoard();
		fb.addCard("card-1", 100, 100);
		const log = drawnLog();
		const { c } = await openBoard(r, fb);
		c.attachToCard("card-1", ["on"]);
		r.frame();
		const steps: Array<[number, number]> = [[103, 101], [107, 104], [120, 100], [120, 100], [140, 120], [157.5, 133.25], [160, 140]];
		for (const [x, y] of steps) {
			const card = fb.nodes.get("card-1")!;
			card.x = x;
			card.y = y;
			r.tick();
			expect(moveOf(log.last().get("on"), ON), `the ink lagged the card at ${x}, ${y}`).toEqual({ dx: x - 100, dy: y - 100 });
		}
		fb.change(() => undefined);
		r.tick();
		expect(moveOf(log.last().get("on"), ON), "the ink left the card at the drop").toEqual({ dx: 60, dy: 40 });
		r.boards.unmountAll();
	});

	it("row 10: drag the card: attached ink moves by exactly the card's move; plain ink stays", async () => {
		const r = rig();
		seed(r, "a.canvas", "seed.board", [ON, PLAIN]);
		const fb = fakeBoard();
		fb.addCard("card-1", 100, 100);
		fb.addCard("card-2", 500, 400);
		const log = drawnLog();
		const { c } = await openBoard(r, fb);
		c.attachToCard("card-1", ["on"]);
		fb.change((cards) => {
			cards.get("card-1")!.x += 37.375;
			cards.get("card-1")!.y -= 12.125;
			cards.get("card-2")!.x += 80;
		});
		r.frame();
		expect(moveOf(log.last().get("on"), ON)).toEqual({ dx: 37.375, dy: -12.125 });
		expect(log.last().get("plain"), "plain ink moved with a card").toBe(r.store.strokes("a.canvas").find((s) => s.id === "plain"));
		expect(r.store.strokes("a.canvas").find((s) => s.id === "on"), "a ride moved a stored point").toEqual(ON);
		r.boards.unmountAll();
	});

	it("row 11: a left or top resize moves the ink by the corner's move; a right or bottom resize moves nothing; the ink's size is the same", async () => {
		const r = rig();
		seed(r, "a.canvas", "seed.board", [ON]);
		const fb = fakeBoard();
		fb.addCard("card-1", 100, 100);
		const log = drawnLog();
		const { c } = await openBoard(r, fb);
		c.attachToCard("card-1", ["on"]);
		fb.change((cards) => {
			const k = cards.get("card-1")!;
			k.width += 50;
			k.height += 30;
		});
		r.frame();
		expect(moveOf(log.last().get("on") ?? ON, ON), "a right or bottom resize moved the ink").toEqual({ dx: 0, dy: 0 });
		fb.change((cards) => {
			const k = cards.get("card-1")!;
			k.x -= 20;
			k.width += 20;
			k.y -= 7;
			k.height += 7;
		});
		r.frame();
		const shown = log.last().get("on");
		expect(moveOf(shown, ON)).toEqual({ dx: -20, dy: -7 });
		expect([shown!.bbox.width, shown!.bbox.height], "the ink changed size").toEqual([ON.bbox.width, ON.bbox.height]);
		r.boards.unmountAll();
	});

	it("5 a: delete: the ink stays where it was last shown, also after a reopen; Obsidian's undo makes it ride again", async () => {
		const r = rig();
		seed(r, "a.canvas", "seed.board", [ON]);
		const fb = fakeBoard();
		fb.addCard("card-1", 100, 100);
		const log = drawnLog();
		const { c } = await openBoard(r, fb);
		c.attachToCard("card-1", ["on"]);
		await r.store.flush("a.canvas");
		fb.change((cards) => {
			cards.get("card-1")!.x += 30;
			cards.get("card-1")!.y += 40;
		});
		r.frame();
		fb.change((cards) => void cards.delete("card-1"));
		r.frame();
		expect(moveOf(log.last().get("on"), ON), "the ink left its place when the card went").toEqual({ dx: 30, dy: 40 });
		fb.board.undo();
		fb.change((cards) => void (cards.get("card-1")!.x += 10));
		r.frame();
		expect(moveOf(log.last().get("on"), ON), "the card came back and its ink did not ride").toEqual({ dx: 40, dy: 40 });
		fb.change((cards) => void cards.delete("card-1"));
		r.frame();
		r.boards.sync([]);
		await settle();
		const rec = fileOf(r).attachments?.[0];
		expect(rec, "the record went with the card").toMatchObject({ v: 2, strokeIds: ["on"], shown: { dx: 40, dy: 40 } });
		const again = fakeBoard();
		await openBoard(r, again);
		r.frame();
		expect(moveOf(log.last().get("on"), ON), "a reopen with the card gone moved the ink").toEqual({ dx: 40, dy: 40 });
		r.boards.unmountAll();
	});

	it("row 2: card moved, then deleted, no ink write between: no ink moves at the delete; the write the delete schedules holds the place last drawn; a reopen from that write alone draws the same", async () => {
		const r = rig();
		seed(r, "a.canvas", "seed.board", [ON, PLAIN]);
		const fb = fakeBoard();
		fb.addCard("card-1", 100, 100);
		const log = drawnLog();
		const { c } = await openBoard(r, fb);
		c.attachToCard("card-1", ["on"]);
		await r.store.flush("a.canvas");
		fb.change((cards) => {
			cards.get("card-1")!.x += 30;
			cards.get("card-1")!.y += 40;
		});
		r.frame();
		expect(moveOf(log.last().get("on"), ON), "the ink did not ride the move").toEqual({ dx: 30, dy: 40 });
		const before = log.last().get("on")!.points;
		r.scheduled.clear();
		fb.change((cards) => void cards.delete("card-1"));
		r.frame();
		expect(log.last().get("on")?.points, "the ink moved at the delete").toEqual(before);
		const page = r.scheduled.get("seed.board");
		expect(page, "the delete scheduled no page write").toBeDefined();
		const saved = serializePage(page!);
		const rec = (JSON.parse(saved) as { attachments?: Array<Record<string, unknown>> }).attachments?.[0];
		expect(rec, "the scheduled write holds another place").toMatchObject({ strokeIds: ["on"], shown: { dx: 30, dy: 40 } });
		r.boards.unmountAll();
		const again = rig();
		again.owners["seed.board"] = "a.canvas";
		again.written.set("seed.board", parsePage(saved, "seed.board").data);
		await openBoard(again, fakeBoard());
		again.frame();
		expect(log.last().get("on")?.points, "the reopen moved the ink").toEqual(before);
		again.boards.unmountAll();
	});

	it("move then close: card moved, pane closed with the card still there: the file holds shown = the move", async () => {
		const r = rig();
		seed(r, "a.canvas", "seed.board", [ON]);
		const fb = fakeBoard();
		fb.addCard("card-1", 100, 100);
		const log = drawnLog();
		const { c } = await openBoard(r, fb);
		c.attachToCard("card-1", ["on"]);
		await r.store.flush("a.canvas");
		fb.change((cards) => {
			cards.get("card-1")!.x += 30;
			cards.get("card-1")!.y += 40;
		});
		r.frame();
		expect(moveOf(log.last().get("on"), ON), "the ink did not ride the move").toEqual({ dx: 30, dy: 40 });
		r.boards.sync([]);
		await settle();
		const rec = fileOf(r).attachments?.[0];
		expect(rec, "the close did not write the move").toMatchObject({ v: 2, strokeIds: ["on"], shown: { dx: 30, dy: 40 } });
		r.boards.unmountAll();
	});

	it("copy: the copy has no ink; the original keeps its ink", async () => {
		const r = rig();
		seed(r, "a.canvas", "seed.board", [ON]);
		const fb = fakeBoard();
		fb.addCard("card-1", 100, 100);
		const log = drawnLog();
		const { c } = await openBoard(r, fb);
		c.attachToCard("card-1", ["on"]);
		fb.change((cards) => void cards.set("card-1-copy", { ...cards.get("card-1")!, id: "card-1-copy", x: 400 }));
		r.frame();
		fb.change((cards) => void (cards.get("card-1-copy")!.y += 90));
		r.frame();
		expect(moveOf(log.last().get("on") ?? ON, ON), "the ink rode the copy").toEqual({ dx: 0, dy: 0 });
		expect(r.store.cardGroups("a.canvas").map((g) => g.target.card)).toEqual(["card-1"]);
		fb.change((cards) => void (cards.get("card-1")!.y += 15));
		r.frame();
		expect(moveOf(log.last().get("on"), ON), "the original lost its ink").toEqual({ dx: 0, dy: 15 });
		r.boards.unmountAll();
	});

	it("undo: Attach undo and redo, mixed with Obsidian card moves", async () => {
		const r = rig();
		seed(r, "a.canvas", "seed.board", [ON]);
		const fb = fakeBoard();
		fb.addCard("card-1", 100, 100);
		const log = drawnLog();
		const { c } = await openBoard(r, fb);
		const groups = () => r.store.cardGroups("a.canvas").length;
		const at = () => moveOf(log.last().get("on") ?? ON, ON);
		c.attachToCard("card-1", ["on"]);
		fb.change((cards) => void (cards.get("card-1")!.x += 25));
		r.frame();
		expect([groups(), at()]).toEqual([1, { dx: 25, dy: 0 }]);
		fb.board.undo();
		r.frame();
		expect([groups(), at()], "the first undo is the card's move").toEqual([1, { dx: 0, dy: 0 }]);
		fb.board.undo();
		r.frame();
		expect(groups(), "the second undo is the Attach").toBe(0);
		fb.board.redo();
		r.frame();
		expect(groups(), "redo brought the Attach back").toBe(1);
		fb.board.redo();
		r.frame();
		expect([groups(), at()], "redo brought the move back and the ink rode it").toEqual([1, { dx: 25, dy: 0 }]);
		fb.board.undo();
		fb.board.undo();
		r.frame();
		fb.change((cards) => void (cards.get("card-1")!.x += 60));
		r.frame();
		expect([groups(), at()], "a move after the Attach's undo moved the ink").toEqual([0, { dx: 0, dy: 0 }]);
		await r.store.flush("a.canvas");
		expect(fileOf(r).attachments, "an undone Attach was written").toBeUndefined();
		r.boards.unmountAll();
	});

	it.each([[true, false], [true, true], [false, false], [false, true]])(
		"Attach redo leaves the replacement cut still, wrapped %s peer first %s", async (wrapped, reverse) => {
			const path = "a.canvas";
			const r = rig();
			const fb = fakeBoard();
			const log = drawnLog();
			fb.addCard("card-1", 100, 100);
			if (!wrapped) Reflect.deleteProperty(fb.board, "history");
			const x = lineAt("x", 150, 200, 100);
			const y = lineAt("y", 150, 150);
			seed(r, path, reverse ? "b.board" : "a.board", [x, y]);
			const { c } = await openBoard(r, fb);
			const strokes = () => r.store.strokes(path);
			try {
				expect(c.attachToCard("card-1", ["x", "y"])).toBe(true);
				r.toolbar()!.undo();
				expect(r.store.cardGroups(path)).toHaveLength(0);
				r.store.commit(path, [y], ["x"]);
				await r.store.flush(path);
				r.store.close(path);
				seed(r, path, reverse ? "a.board" : "b.board", [{ ...x, width: 7 }]);
				await r.store.open(path);
				expect(strokes().find((s) => s.id === "x")?.width).toBe(7);
				const unexpected = (): never => { throw new Error("unexpected pen step"); };
				const ink = new BoardInkPath({
					toBoard: (px, py) => ({ x: px, y: py }), scale: () => 1, dpr: () => 1,
					wetFit: () => null, wet: unexpected, head: unexpected, nib: unexpected, style: unexpected,
					strokes, cuts: () => r.store.cuts(path), redraw: () => {}, live: () => {}, record: () => {},
					save: (after, removed) => r.store.commit(path, after, removed),
					eraserRadiusPx: () => 10, eraseWholeStrokes: () => false,
				});
				setTipMode("eraser");
				const event = { pointerType: "pen", pointerId: 1, clientX: 200, clientY: 200, buttons: 1, button: 0 } as PointerEvent;
				ink.down(event, false);
				ink.up(event);
				const pieces = strokes().filter((s) => s.id !== "y");
				expect(pieces).toHaveLength(2);
				expect(pieces.every((s) => s.width === 7 && s.id !== "x")).toBe(true);
				await r.store.flush(path);
				const prior = r.written.get("a.board")!;
				r.toolbar()!.redo();
				await r.store.flush(path);
				const saved = r.written.get("a.board")!;
				expect(saved.strokes).toEqual(prior.strokes);
				expect(saved.gone).toEqual(prior.gone);
				for (const replay of [false, true]) {
					const again = rig();
					again.owners["a.board"] = path;
					again.written.set("a.board", saved);
					if (replay) {
						again.owners["b.board"] = path;
						again.written.set("b.board", { ...prior, pageId: "b.board" });
					}
					await again.store.open(path);
					expect.soft(again.store.cardGroups(path).map((g) => g.strokeIds)).toEqual([["y"]]);
				}
				r.toolbar()!.undo();
				expect(r.store.cardGroups(path)).toHaveLength(0);
				r.toolbar()!.redo();
				fb.change((cards) => void (cards.get("card-1")!.x += 30));
				r.frame();
				expect(moveOf(log.last().get("y"), y)).toEqual({ dx: 30, dy: 0 });
				for (const piece of pieces) expect(moveOf(log.last().get(piece.id), piece)).toEqual({ dx: 0, dy: 0 });
			} finally {
				r.boards.unmountAll();
			}
		}
	);

	it.each([false, true])("toolbar settles only the renamed rider after a peer takes x, peer moving %s", async (moving) => {
		const path = "a.canvas";
		const r = rig();
		const fb = fakeBoard();
		const log = drawnLog();
		fb.addCard("card-1", 100, 100);
		fb.addCard("card-2", 300, 100);
		Reflect.deleteProperty(fb.board, "history");
		seed(r, path, "b.board", [{ ...lineAt("x", 150, 150), width: 3 }]);
		const { c } = await openBoard(r, fb);
		expect(c.attachToCard("card-1", ["x"])).toBe(true);
		await r.store.flush(path);
		const group = r.store.cardGroups(path)[0]!;
		r.store.close(path);
		seed(r, path, "a.board", [{ ...lineAt("x", 320, 150), width: 7 }], [cardAttachmentData({
			v: 2, id: "att-12345678", strokeIds: ["x"], target: { kind: "card", card: "card-2" }, ref: { x: 300, y: 100 },
		})]);
		await r.store.open(path);
		const strokes = () => r.store.strokes(path);
		const byWidth = (width: number) => strokes().find((s) => s.width === width)!;
		const peer = byWidth(7);
		const rider = byWidth(3);
		expect(peer.id).toBe("x");
		expect(rider.id).not.toBe("x");
		fb.change((cards) => {
			cards.get("card-1")!.x += 30;
			cards.get("card-1")!.y += 10;
			if (moving) cards.get("card-2")!.x += 20;
		});
		r.frame();
		const peerFrame = () => {
			expect(byWidth(7)).toBe(peer);
			expect(moveOf(log.last().get(peer.id), peer)).toEqual({ dx: moving ? 20 : 0, dy: 0 });
			expect(r.store.cardGroups(path).find((g) => g.id === "att-12345678")!.strokeIds).toEqual(["x"]);
		};
		peerFrame();
		expect(moveOf(log.last().get(rider.id), rider)).toEqual({ dx: 30, dy: 10 });
		const shown = log.last().get(rider.id)!.points;
		await r.store.flush(path);
		const stale = r.written.get("a.board")!;
		r.toolbar()!.undo();
		r.frame();
		const settled = byWidth(3);
		expect(settled.id, "undo gives the rider a fresh ID").not.toBe(rider.id);
		expect(settled.id).not.toBe(peer.id);
		expect(settled.points).toEqual(shown);
		expect(log.last().get(settled.id)!.points).toEqual(shown);
		peerFrame();
		expect(r.store.cardGroups(path)).toHaveLength(1);
		await r.store.flush(path);
		const undone = r.written.get("a.board")!;
		expect(undone.gone?.map((m) => m.id)).toEqual([rider.id]);
		fb.change((cards) => void (cards.get("card-1")!.x += 15));
		r.frame();
		expect(log.last().get(settled.id)!.points).toEqual(shown);
		peerFrame();
		fb.board.undo();
		r.frame();
		expect(log.last().get(settled.id)!.points).toEqual(shown);
		peerFrame();
		r.toolbar()!.redo();
		r.frame();
		peerFrame();
		expect(strokes()).toHaveLength(2);
		expect(byWidth(3)).toEqual(rider);
		expect(log.last().get(rider.id)!.points).toEqual(shown);
		expect(r.store.cardGroups(path).find((g) => g.id === group.id)).toMatchObject({
			strokeIds: [rider.id], target: group.target, ref: group.ref,
		});
		await r.store.flush(path);
		const redone = r.written.get("a.board")!;
		expect(redone.gone?.some((m) => m.id === peer.id)).toBe(false);
		for (const page of [undone, redone]) {
			const again = rig();
			again.owners["a.board"] = path;
			again.written.set("a.board", page);
			await again.store.open(path);
			const check = () => {
				expect(again.store.strokes(path)).toEqual(page.strokes);
				const records = again.store.cardGroups(path);
				expect(records.map((g) => g.strokeIds).flat().sort()).toEqual(page === undone ? ["x"] : ["x", rider.id].sort());
			};
			check();
			again.store.close(path);
			again.owners["b.board"] = path;
			again.written.set("b.board", { ...stale, pageId: "b.board" });
			await again.store.open(path);
			check();
			expect(again.owners["b.board"]).toBeUndefined();
		}
		r.boards.unmountAll();
	});

	it("row 5: no board history to read: an Attach undo after the card moved settles the ink where it is shown; redo puts the old strokes and the record back; no frame moves the ink", async () => {
		const r = rig();
		seed(r, "a.canvas", "seed.board", [ON, PLAIN]);
		const fb = fakeBoard();
		fb.addCard("card-1", 100, 100);
		Reflect.deleteProperty(fb.board, "history");
		const log = drawnLog();
		const { c } = await openBoard(r, fb);
		c.attachToCard("card-1", ["on"]);
		fb.change((cards) => {
			cards.get("card-1")!.x += 30;
			cards.get("card-1")!.y += 10;
		});
		r.frame();
		const shown = log.last().get("on")!.points;
		r.toolbar()!.undo();
		r.frame();
		expect(r.store.cardGroups("a.canvas"), "the undo left the record").toEqual([]);
		const now = r.store.strokes("a.canvas");
		expect(now.map((s) => s.id), "the undo kept the old id").not.toContain("on");
		const settled = now.find((s) => s.id !== "plain")!;
		expect(log.last().get(settled.id)?.points, "the ink moved on the frame of the undo").toEqual(shown);
		expect(moveOf(settled, ON), "the settled stroke is not the old one moved by the card's move").toEqual({ dx: 30, dy: 10 });
		fb.change((cards) => void (cards.get("card-1")!.x += 20));
		r.frame();
		expect(log.last().get(settled.id)?.points, "the undone ink still rides its card").toEqual(shown);
		fb.board.undo();
		r.frame();
		r.toolbar()!.redo();
		r.frame();
		expect(r.store.strokes("a.canvas").map((s) => s.id), "the redo did not put the old stroke back").toEqual(["on", "plain"]);
		expect(r.store.cardGroups("a.canvas"), "the redo did not put the record back").toHaveLength(1);
		expect(log.last().get("on")?.points, "the ink moved on the frame of the redo").toEqual(shown);
		r.boards.unmountAll();
	});

	for (const wrapped of [true, false]) for (const order of ["session", "local first", "peer first"]) {
		for (const mode of ["joined", "nested", "nested mixed", "mixed", "reused", "occupied", "free", "detached", "partial", "split", "missing", "sibling gone", "redo claim"]) {
			if (order === "session" && mode !== "joined") continue;
			it(`retained card cut: ${mode}, ${order}, wrapped ${wrapped}`, async () => {
				const path = "a.canvas";
				const r = rig();
				const fb = fakeBoard();
				const log = drawnLog();
				fb.addCard("card-1", 100, 100);
				fb.addCard("card-2", 500, 400);
				if (!wrapped) Reflect.deleteProperty(fb.board, "history");
				const source = order === "peer first" ? "b.board" : "a.board";
				const x = lineAt("x", 150, 200, 100);
				const y = lineAt("y", 150, 150);
				const reuse = mode === "reused" || mode === "occupied";
				const peer = lineAt(reuse ? "x" : "z", 550, 500);
				const nested = mode.startsWith("nested");
				const mixed = mode.endsWith("mixed") || mode === "split";
				const original = [x, y];
				if (mixed) original.push(lineAt("loose", 200, 224, 100), lineAt("dot", 247, 220, 5));
				seed(r, path, source, original);
				const { c } = await openBoard(r, fb);
				const strokes = () => r.store.strokes(path);
				const members = (q: typeof r, id: string) => q.store.cardGroups(path)
					.filter((g) => g.id === id).flatMap((g) => q.store.members(path, g)).sort();
				const raw = (page: PageData) => JSON.parse(serializePage(page)).strokes as { id: string }[];
				const tap = (at: number, id: number) => {
					fb.fire("pointerdown", penAt(fb, id, at, 220, 0, 1));
					fb.fire("pointerup", penAt(fb, id, at, 220, 16, 0));
					r.frame();
				};
				try {
					expect(c.attachToCard("card-1", ["x", "y"])).toBe(true);
					const group = r.store.cardGroups(path)[0]!;
					fb.change((cards) => {
						cards.get("card-1")!.x += 50;
						cards.get("card-1")!.y += 20;
					});
					r.frame();
					expect(moveOf(log.last().get("x"), x)).toEqual({ dx: 50, dy: 20 });
					setTipMode("eraser");
					tap(250, 7);
					if (nested) tap(275, 8);
					const pieces = strokes().filter((s) => s.points[0]!.y === 200);
					if (mixed) {
						expect(strokes().some((s) => s.id === "dot")).toBe(false);
						expect(strokes().filter((s) => s.points[0]!.y === 224)).toHaveLength(nested ? 3 : 2);
					}
					expect(pieces).toHaveLength(nested ? 3 : 2);
					const cutIds = [...pieces.map((s) => s.id), "y"].sort();
					expect(members(r, group.id)).toEqual(cutIds);
					for (const p of pieces) expect(moveOf(log.last().get(p.id), p)).toEqual({ dx: 50, dy: 20 });
					await r.store.flush(path);
					const erased = r.written.get(source)!;
					const alt = "x-" + erased.gone!.find((m) => m.id === "x")!.form.replace(/:/g, "-");
					const second: CardAttachment = {
						v: 2, id: "att-12345678", strokeIds: [peer.id], target: { kind: "card", card: "card-2" }, ref: { x: 500, y: 400 },
					};
					if (order !== "session") {
						const page = JSON.parse(serializePage(erased));
						page.attachments[0].later = { keep: true };
						r.written.set(source, parsePage(JSON.stringify(page), source).data);
						r.store.close(path);
						const peers = mode === "occupied" ? [peer, lineAt(alt, 560, 510)] : [peer];
						seed(r, path, source === "a.board" ? "b.board" : "a.board", peers, [cardAttachmentData(second)]);
						await r.store.open(path);
						expect(r.store.locked(path)).toBe(false);
						expect(r.written.has("b.board")).toBe(false);
					}
					expect(members(r, group.id)).toEqual(cutIds);
					const current = r.store.cardGroups(path).find((g) => g.id === group.id)!;
					const replace = (record: CardAttachment, ids: string[]) => {
						expect(r.store.setCards(path, [{ id: record.id, after: { ...record, strokeIds: ids } }])).toBe(true);
					};
					const drop = (id: string) => r.store.commit(path, strokes().filter((s) => s.id !== id), [id]);
					const schedules = vi.spyOn(r.scheduled, "set");
					const notices: string[][] = [];
					r.store.onCommitted(() => notices.push(members(r, group.id)));
					const blocked = async (action: "undo" | "redo") => {
						await r.store.flush(path);
						const saved = serializePage(r.written.get("a.board")!);
						const refs = strokes().slice();
						const cards = JSON.stringify(r.store.cardGroups(path));
						const depth = c.depth;
						const index = wrapped ? fb.board.history.current : 0;
						for (let i = 0; i < 2; i++) {
							schedules.mockClear();
							notices.length = 0;
							r.toolbar()![action]();
							expect(schedules).not.toHaveBeenCalled();
							expect(notices).toEqual([]);
							expect(c.depth).toEqual(depth);
							if (wrapped) expect(fb.board.history.current).toBe(index);
							expect(JSON.stringify(r.store.cardGroups(path))).toBe(cards);
							expect(strokes()).toHaveLength(refs.length);
							refs.forEach((s, j) => expect(strokes()[j]).toBe(s));
							await r.store.flush(path);
							expect(serializePage(r.written.get("a.board")!)).toBe(saved);
						}
					};
					if (mode === "detached") {
						const other = rig();
						const board = fakeBoard();
						board.addCard("card-1", 150, 120);
						other.owners["a.board"] = path;
						other.written.set("a.board", r.written.get("a.board")!);
						const opened = await openBoard(other, board);
						try {
							expect(opened.c.detachCards([group.id])).toBe(true);
							await other.store.flush(path);
							r.store.close(path);
							r.written.set("a.board", other.written.get("a.board")!);
							await r.store.open(path);
							expect(members(r, group.id)).toEqual([]);
							await blocked("undo");
							return;
						} finally {
							other.boards.unmountAll();
						}
					}
					if (mode === "missing") {
						drop(pieces[0]!.id);
						await blocked("undo");
						return;
					}
					if (mode === "occupied") {
						await blocked("undo");
						drop(alt);
					}
					if (mode === "partial" || mode === "split") {
						replace(current, current.strokeIds.filter((id) => id !== pieces[0]!.id));
						if (mode === "split") replace(second, [peer.id, pieces[0]!.id]);
						await blocked("undo");
						if (mode === "split") replace(second, [peer.id]);
						replace(current, current.strokeIds);
					}
					if (mode === "sibling gone") drop("y");
					if (mode === "free") replace(current, ["y"]);
					await r.store.flush(path);
					const prior = r.written.get("a.board")!;
					const savedIds = (page: PageData) => page.attachments?.map(readCardAttachment)
						.find((g) => g?.id === group.id)?.strokeIds ?? [];
					const verify = async (saved: PageData, stale: PageData, wanted: string[], dx: number) => {
						expect.soft(members(r, group.id), "live").toEqual(wanted.slice().sort());
						const disk = fileOf(r, "a.board").attachments?.find((g) => g.id === group.id);
						expect.soft(disk, "placement").toMatchObject({ ref: group.ref, target: group.target, shown: { dx, dy: 20 }, strokeIds: wanted });
						if (order !== "session") {
							expect.soft(disk?.later).toEqual({ keep: true });
							expect(members(r, second.id)).toEqual([peer.id]);
							expect(raw(saved).find((s) => s.id === peer.id)).toEqual(raw(prior).find((s) => s.id === peer.id));
						}
						for (const replay of ["none", "first", "last"]) {
							const q = rig();
							const pages = replay === "none" ? [saved] : replay === "first" ? [stale, saved] : [saved, stale];
							for (const [i, page] of pages.entries()) {
								const id = i ? "b.board" : "a.board";
								q.owners[id] = path;
								q.written.set(id, { ...page, pageId: id });
							}
							await q.store.open(path);
							expect(q.store.locked(path)).toBe(false);
							const ink = raw(q.written.get("a.board")!);
							expect(ink).toHaveLength(saved.strokes.length);
							for (const s of raw(saved)) expect(ink).toContainEqual(s);
							expect.soft(members(q, group.id), replay).toEqual(wanted.slice().sort());
						}
					};
					const follow = (ids: string[], dx: number) => {
						for (const s of strokes()) {
							const move = ids.includes(s.id) ? { dx, dy: 20 } : { dx: 0, dy: 0 };
							expect.soft(moveOf(log.last().get(s.id), s), s.id).toEqual(move);
						}
					};
					const step = async (action: "undo" | "redo") => {
						schedules.mockClear();
						notices.length = 0;
						r.toolbar()![action]();
						expect(schedules).toHaveBeenCalledTimes(1);
						expect(notices).toEqual([members(r, group.id)]);
						const published = schedules.mock.calls[0]![1];
						r.frame();
						await r.store.flush(path);
						const saved = r.written.get("a.board")!;
						expect(raw(published)).toEqual(raw(saved));
						expect(savedIds(published)).toEqual(savedIds(saved));
						expect(published.gone).toEqual(saved.gone);
						return saved;
					};
					if (nested) await step("undo");
					const joined = await step("undo");
					const parent = joined.strokes.find((s) => s.points[0]?.x === 150 && s.points[0]?.y === 200)!;
					expect(parent).toBeDefined();
					expect(parent.id).toBe(reuse ? alt : "x");
					const ids = [...(mode === "free" ? [] : [parent.id]), ...(mode === "sibling gone" ? [] : ["y"])];
					const restored = original.filter((s) => mode !== "sibling gone" || s.id !== "y")
						.map((s) => s === x ? { ...x, id: parent.id } : s);
					for (const s of raw({ ...joined, strokes: restored })) expect(raw(joined)).toContainEqual(s);
					expect(joined.gone).toContainEqual(expect.objectContaining({ id: "x", n: 2, live: true }));
					for (const piece of pieces) expect(joined.gone).toContainEqual(expect.objectContaining({ id: piece.id, live: false }));
					await verify(joined, prior, ids, 50);
					follow(ids, 50);
					fb.nodes.get("card-1")!.x += 30;
					r.frame();
					follow(ids, 80);
					if (mode === "redo claim") {
						replace(second, [peer.id, pieces[0]!.id]);
						await blocked("redo");
						replace(second, [peer.id]);
					}
					await r.store.flush(path);
					const moved = r.written.get("a.board")!;
					if (nested) await step("redo");
					const again = await step("redo");
					expect(raw(again)).toHaveLength(prior.strokes.length);
					for (const s of raw(prior)) expect(raw(again)).toContainEqual(s);
					expect(again.gone).toContainEqual(expect.objectContaining({ id: "x", n: 3, live: false }));
					await verify(again, moved, savedIds(prior), 80);
					follow(savedIds(prior), 80);
				} finally {
					r.boards.unmountAll();
				}
			});
		}
	}

	for (const wrapped of [true, false]) for (const peerFirst of [false, true]) {
		for (const mode of ["claimed", "cleared", "free alias", "claimed alias", "inverse"]) {
			const kind = mode === "claimed" || mode === "cleared" ? "mixed cut and loose dot" : "mixed destination";
			it(`${kind}: wrapped ${wrapped}, peer first ${peerFirst}, ${mode}`, async () => {
				const alias = mode.endsWith("alias");
				const path = "a.canvas";
				const r = rig();
				const fb = fakeBoard();
				const log = drawnLog();
				fb.addCard("card-1", 100, 100);
				fb.addCard("card-2", 500, 400);
				if (!wrapped) Reflect.deleteProperty(fb.board, "history");
				const nativeUndo = vi.spyOn(fb.board, "undo");
				const nativeRedo = vi.spyOn(fb.board, "redo");
				const source = peerFirst ? "b.board" : "a.board";
				const x = lineAt("x", 150, 200, 100);
				const y = lineAt("y", 150, 150);
				const dot = lineAt("dot", 247, 220, 5);
				const peer = lineAt("z", 550, 500);
				const other = lineAt("dot", 575, 450, 15);
				const second: CardAttachment = {
					v: 2, id: "att-12345678", strokeIds: ["z", "dot"], target: { kind: "card", card: "card-2" }, ref: { x: 500, y: 400 },
				};
				const raw = (page: PageData) => JSON.parse(serializePage(page)).strokes as { id: string }[];
				seed(r, path, source, [x, y, dot]);
				r.written.get(source)!.unknownByObject.dot = { future: [3, 2] };
				const original = raw(r.written.get(source)!);
				const { c } = await openBoard(r, fb);
				const strokes = () => r.store.strokes(path);
				const members = (q: typeof r, id: string) => q.store.cardGroups(path)
					.filter((g) => g.id === id).flatMap((g) => q.store.members(path, g)).sort();
				const offset = (s: InkStroke) => moveOf(log.last().get(s.id), s);
				try {
					expect(c.attachToCard("card-1", ["x", "y"])).toBe(true);
					const first = r.store.cardGroups(path)[0]!.id;
					fb.change((cards) => {
						cards.get("card-1")!.x += 50;
						cards.get("card-1")!.y += 20;
					});
					r.frame();
					expect(offset(x)).toEqual({ dx: 50, dy: 20 });
					expect(offset(dot)).toEqual({ dx: 0, dy: 0 });
					setTipMode("eraser");
					fb.fire("pointerdown", penAt(fb, 7, 250, 220, 0, 1));
					fb.fire("pointerup", penAt(fb, 7, 250, 220, 16, 0));
					r.frame();
					const pieces = strokes().filter((s) => s.id !== "y");
					expect(pieces).toHaveLength(2);
					expect(strokes().some((s) => s.id === "dot" || s.id === "x")).toBe(false);
					const cutIds = [...pieces.map((s) => s.id), "y"].sort();
					expect(members(r, first)).toEqual(cutIds);
					await r.store.flush(path);
					const local = r.written.get(source)!;
					const ownMark = local.gone!.find((m) => m.id === "dot")!;
					expect(ownMark).toMatchObject({ n: 1, live: false });
					r.store.close(path);
					seed(r, path, peerFirst ? "a.board" : "b.board", [peer, other], [cardAttachmentData(second)]);
					await r.store.open(path);
					expect(r.store.locked(path)).toBe(false);
					expect(members(r, second.id)).toEqual(["dot", "z"]);
					expect(strokes().find((s) => s.id === "dot")!.points).toEqual(other.points);

					if (!alias) r.store.commit(path, strokes().filter((s) => s.id !== "dot"), ["dot"]);
					fb.nodes.get("card-2")!.x += 40;
					r.frame();
					await r.store.flush(path);
					const claim = r.store.cardGroups(path).find((g) => g.id === second.id)!;
					expect(claim.strokeIds).toContain("dot");
					const restoredId = alias ? "dot-" + ownMark.form.replace(/:/g, "-") : "dot";
					const peerIds = alias ? ["dot", "z"] : ["z"];
					const change = async (ids: string[]) => {
						expect(r.store.setCards(path, [{ id: claim.id, after: { ...claim, strokeIds: ids } }])).toBe(true);
						r.frame();
						await r.store.flush(path);
					};
					if (mode === "claimed alias") await change([...peerIds, restoredId]);
					const before = r.written.get("a.board")!;
					const peerMark = before.gone!.find((m) => m.id === "dot" && m.form !== ownMark.form)!;
					if (!alias) expect(peerMark).toMatchObject({ n: 1, live: false });
					expect(members(r, first)).toEqual(cutIds);
					expect(members(r, second.id)).toEqual(peerIds);
					expect(offset(peer)).toEqual({ dx: 40, dy: 0 });
					const schedules = vi.spyOn(r.scheduled, "set");
					const writes = vi.spyOn(r.written, "set");
					const notices: string[][][] = [];
					r.store.onCommitted(() => notices.push([members(r, first), members(r, second.id)]));
					const depth = c.depth;
					const blocked = async (action: "undo" | "redo") => {
						r.frame();
						await r.store.flush(path);
						const current = r.written.get("a.board")!;
						const page = serializePage(current);
						const prior = c.depth;
						const stamp = wrapped ? fb.board.history.current : null;
						const links = [...r.store.cuts(path)];
						const redraw = vi.mocked(BoardBand.prototype.redraw);
						const count = redraw.mock.calls.length;
						schedules.mockClear();
						writes.mockClear();
						notices.length = 0;
						const cards = JSON.stringify(r.store.cardGroups(path));
						const refs = strokes().slice();
						for (let i = 0; i < 2; i++) {
							r.toolbar()![action]();
							r.frame();
							await r.store.flush(path);
							expect(schedules).not.toHaveBeenCalled();
							expect(writes).not.toHaveBeenCalled();
							expect(notices).toEqual([]);
							expect(nativeUndo).not.toHaveBeenCalled();
							expect(nativeRedo).not.toHaveBeenCalled();
							expect(c.depth).toEqual(prior);
							if (wrapped) expect(fb.board.history.current).toBe(stamp);
							expect(redraw.mock.calls).toHaveLength(count);
							expect([...r.store.cuts(path)]).toEqual(links);
							expect(JSON.stringify(r.store.cardGroups(path))).toBe(cards);
							expect(strokes()).toHaveLength(refs.length);
							refs.forEach((s, j) => expect(strokes()[j]).toBe(s));
							expect(serializePage(r.written.get("a.board")!)).toBe(page);
							expect(r.written.get("a.board")!.gone).toEqual(current.gone);
						}
					};
					if (mode === "claimed" || mode === "claimed alias") await blocked("undo");
					await change(peerIds);
					expect(c.depth).toEqual(depth);
					const step = async (action: "undo" | "redo", n: number) => {
						const stale = r.written.get("a.board")!;
						const undo = action === "undo";
						const wanted = undo ? ["x", "y"] : cutIds;
						schedules.mockClear();
						notices.length = 0;
						r.toolbar()![action]();
						expect(schedules).toHaveBeenCalledTimes(1);
						expect(notices).toEqual([[wanted, peerIds]]);
						expect(nativeUndo).not.toHaveBeenCalled();
						expect(nativeRedo).not.toHaveBeenCalled();
						const published = schedules.mock.calls[0]![1];
						r.frame();
						await r.store.flush(path);
						const saved = r.written.get("a.board")!;
						expect(raw(published)).toEqual(raw(saved));
						expect(published.attachments).toEqual(saved.attachments);
						expect(published.gone).toEqual(saved.gone);
						expect(raw(saved).find((s) => s.id === "z")).toEqual(raw(before).find((s) => s.id === "z"));
						const expected = undo ? original.map((s) => s.id === "dot" ? { ...s, id: restoredId } : s) : raw(local);
						expect(raw(saved).filter((s) => !peerIds.includes(s.id))).toEqual(expected);
						if (alias) {
							expect(raw(saved).find((s) => s.id === "dot")).toEqual(raw(before).find((s) => s.id === "dot"));
							expect(offset(other)).toEqual({ dx: 40, dy: 0 });
						} else expect(saved.gone).toContainEqual(peerMark);
						expect(saved.gone).toHaveLength(alias ? 4 : 5);
						expect(saved.gone).toContainEqual({ ...ownMark, n, live: undo });
						expect(saved.gone).toContainEqual(expect.objectContaining({ id: "x", n, live: undo }));
						for (const p of pieces) expect(saved.gone).toContainEqual(expect.objectContaining({ id: p.id, n: n - 1, live: !undo }));
						expect(offset(peer)).toEqual({ dx: 40, dy: 0 });
						for (const s of undo ? [x, y] : [...pieces, y]) expect(offset(s)).toEqual({ dx: 50, dy: 20 });
						if (undo) expect(offset({ ...dot, id: restoredId })).toEqual({ dx: 0, dy: 0 });
						else expect(log.last().has(restoredId)).toBe(false);
						const q = rig();
						q.owners["a.board"] = path;
						const disk = parsePage(serializePage(saved), "a.board").data;
						q.written.set("a.board", disk);
						await q.store.open(path);
						expect(q.store.locked(path)).toBe(false);
						expect(members(q, first)).toEqual(wanted);
						expect(members(q, second.id)).toEqual(peerIds);
						const groups = q.store.cardGroups(path);
						expect(groups.find((g) => g.id === first)?.shown).toEqual({ dx: 50, dy: 20 });
						expect(groups.find((g) => g.id === second.id)?.shown).toEqual({ dx: 40, dy: 0 });
						expect(raw(disk)).toEqual(raw(saved));
						expect(disk.gone).toEqual(saved.gone);
						for (const pages of [[stale, saved], [saved, stale]]) {
							const replay = rig();
							pages.forEach((p, i) => {
								const id = i ? "b.board" : "a.board";
								replay.owners[id] = path;
								replay.written.set(id, { ...p, pageId: id });
							});
							await replay.store.open(path);
							expect(replay.store.locked(path)).toBe(false);
							expect(members(replay, first)).toEqual(wanted);
							expect(members(replay, second.id)).toEqual(peerIds);
							const joined = replay.written.get("a.board")!;
							expect(raw(joined)).toHaveLength(raw(saved).length);
							for (const s of raw(saved)) expect(raw(joined)).toContainEqual(s);
							expect(joined.gone).toHaveLength(saved.gone!.length);
							for (const m of saved.gone!) expect(joined.gone).toContainEqual(m);
						}
					};
					await step("undo", 2);
					expect(c.depth).toEqual({ done: depth.done - 1, undone: depth.undone + 1 });
					if (mode === "inverse") {
						await change([...peerIds, pieces[0]!.id]);
						await blocked("redo");
						await change(peerIds);
					}
					await step("redo", 3);
					expect(c.depth).toEqual(depth);
					await step("undo", 4);
				} finally {
					r.boards.unmountAll();
				}
			});
		}
	}

	for (const wrapped of [true, false]) for (const changed of [false, true]) {
		it(`mixed destination: own dormant dot, wrapped ${wrapped}, changed reference ${changed}`, async () => {
			const path = "a.canvas";
			const r = rig();
			const fb = fakeBoard();
			const log = drawnLog();
			fb.addCard("card-1", 100, 100);
			if (!wrapped) Reflect.deleteProperty(fb.board, "history");
			const x = lineAt("x", 150, 200, 100);
			const dot = lineAt("dot", 197, 200, 5);
			seed(r, path, "a.board", [x, dot]);
			const { c } = await openBoard(r, fb);
			try {
				expect(c.attachToCard("card-1", ["x", "dot"])).toBe(true);
				setTipMode("eraser");
				fb.fire("pointerdown", penAt(fb, 7, 200, 200, 0, 1));
				fb.fire("pointerup", penAt(fb, 7, 200, 200, 16, 0));
				const pieces = r.store.strokes(path);
				expect(pieces).toHaveLength(2);
				expect(pieces.some((s) => s.id === "dot")).toBe(false);
				fb.nodes.get("card-1")!.x += 60;
				r.frame();
				const own = r.store.cardGroups(path)[0]!;
				expect(own.strokeIds).toContain("dot");
				if (changed) {
					const after = { ...own, ref: { ...own.ref, x: own.ref.x + 10 } };
					expect(r.store.setCards(path, [{ id: own.id, after }])).toBe(true);
					const depth = c.depth;
					const schedules = vi.spyOn(r.scheduled, "set");
					r.toolbar()!.undo();
					expect(schedules).not.toHaveBeenCalled();
					expect(c.depth).toEqual(depth);
					expect(r.store.setCards(path, [{ id: own.id, after: own }])).toBe(true);
				}
				for (const dx of [60, 90]) {
					fb.nodes.get("card-1")!.x = 100 + dx;
					r.frame();
					r.toolbar()!.undo();
					r.frame();
					await r.store.flush(path);
					expect(moveOf(log.last().get("dot"), dot)).toEqual({ dx, dy: 0 });
					expect(moveOf(log.last().get("x"), x)).toEqual({ dx, dy: 0 });
					expect(r.store.strokes(path)).toEqual([x, dot]);
					expect(fileOf(r, "a.board").attachments?.[0]).toMatchObject({ strokeIds: ["x", "dot"], shown: { dx, dy: 0 } });
					r.toolbar()!.redo();
					expect(r.store.strokes(path)).toEqual(pieces);
				}
			} finally {
				r.boards.unmountAll();
			}
		});
	}

	for (const wrapped of [true, false]) for (const drawing of [false, true]) for (const claimed of [false, true]) {
		it(`standalone destination: ${drawing ? "drawing redo" : "erase undo"}, wrapped ${wrapped}, claimed ${claimed}`, async () => {
			const path = "a.canvas";
			const r = rig();
			const fb = fakeBoard();
			const log = drawnLog();
			fb.addCard("card-2", 540, 400);
			if (!wrapped) Reflect.deleteProperty(fb.board, "history");
			const nativeUndo = vi.spyOn(fb.board, "undo");
			const nativeRedo = vi.spyOn(fb.board, "redo");
			const peer = lineAt("z", 550, 500);
			const dot = lineAt("dot", 247, 220, 5);
			seed(r, path, "a.board", drawing ? [peer] : [peer, dot]);
			const { c } = await openBoard(r, fb);
			try {
				let restored = dot;
				if (drawing) {
					penLine(fb, 200, 250, 240, 250);
					restored = r.store.strokes(path).find((s) => s.id !== "z")!;
					expect(restored).toBeDefined();
					r.toolbar()!.undo();
				} else {
					setTipMode("eraser");
					fb.fire("pointerdown", penAt(fb, 7, 250, 220, 0, 1));
					fb.fire("pointerup", penAt(fb, 7, 250, 220, 16, 0));
				}
				expect(r.store.strokes(path)).toEqual([peer]);
				const group: CardAttachment = {
					v: 2, id: "att-12345678", strokeIds: ["z", claimed ? restored.id : "unrelated"],
					target: { kind: "card", card: "card-2" }, ref: { x: 500, y: 400 },
				};
				expect(r.store.setCards(path, [{ id: group.id, after: group }])).toBe(true);
				r.frame();
				await r.store.flush(path);
				const depth = c.depth;
				const schedules = vi.spyOn(r.scheduled, "set");
				const action = drawing ? "redo" : "undo";
				const prior = r.written.get("a.board")!;
				const bytes = serializePage(prior);
				const mark = prior.gone![0]!;
				expect(prior.gone).toEqual([expect.objectContaining({ id: restored.id, n: 1, live: false })]);
				const writes = vi.spyOn(r.written, "set");
				const notices: string[][] = [];
				const members = (q: typeof r) => q.store.cardGroups(path).flatMap((g) => q.store.members(path, g));
				r.store.onCommitted(() => notices.push(members(r)));
				if (claimed) {
					const stamp = wrapped ? fb.board.history.current : null;
					const cards = JSON.stringify(r.store.cardGroups(path));
					const refs = r.store.strokes(path).slice();
					const redraw = vi.mocked(BoardBand.prototype.redraw);
					const count = redraw.mock.calls.length;
					for (let i = 0; i < 2; i++) {
						r.toolbar()![action]();
						r.frame();
						await r.store.flush(path);
						expect(schedules).not.toHaveBeenCalled();
						expect(writes).not.toHaveBeenCalled();
						expect(notices).toEqual([]);
						expect(nativeUndo).not.toHaveBeenCalled();
						expect(nativeRedo).not.toHaveBeenCalled();
						expect(redraw.mock.calls).toHaveLength(count);
						expect(c.depth).toEqual(depth);
						if (wrapped) expect(fb.board.history.current).toBe(stamp);
						expect(JSON.stringify(r.store.cardGroups(path))).toBe(cards);
						expect(r.store.strokes(path)).toHaveLength(refs.length);
						refs.forEach((s, j) => expect(r.store.strokes(path)[j]).toBe(s));
						expect(serializePage(r.written.get("a.board")!)).toBe(bytes);
					}
					const after = { ...r.store.cardGroups(path)[0]!, strokeIds: ["z"] };
					expect(r.store.setCards(path, [{ id: group.id, after }])).toBe(true);
					r.frame();
					await r.store.flush(path);
					expect(c.depth).toEqual(depth);
				}
				schedules.mockClear();
				writes.mockClear();
				notices.length = 0;
				r.toolbar()![action]();
				expect(schedules).toHaveBeenCalledTimes(1);
				expect(notices).toEqual([["z"]]);
				expect(nativeUndo).not.toHaveBeenCalled();
				expect(nativeRedo).not.toHaveBeenCalled();
				expect(c.depth).toEqual(drawing ? { done: 1, undone: 0 } : { done: 0, undone: 1 });
				r.frame();
				expect(moveOf(log.last().get(restored.id), restored)).toEqual({ dx: 0, dy: 0 });
				expect(moveOf(log.last().get("z"), peer)).toEqual({ dx: 40, dy: 0 });
				await r.store.flush(path);
				expect(writes).toHaveBeenCalledTimes(1);
				const saved = r.written.get("a.board")!;
				expect(saved.gone).toEqual([{ ...mark, n: 2, live: true }]);
				const raw = (page: PageData) => JSON.parse(serializePage(page)).strokes as { id: string }[];
				expect(raw(saved)).toEqual(raw({ ...prior, strokes: [peer, restored] }));
				expect(raw(schedules.mock.calls[0]![1])).toEqual(raw(saved));
				expect(schedules.mock.calls[0]![1].gone).toEqual(saved.gone);
				const q = rig();
				const reopened = fakeBoard();
				reopened.addCard("card-2", 540, 400);
				q.owners["a.board"] = path;
				const disk = parsePage(serializePage(saved), "a.board").data;
				q.written.set("a.board", disk);
				try {
					await openBoard(q, reopened);
					q.frame();
					expect(q.store.locked(path)).toBe(false);
					expect(members(q)).toEqual(["z"]);
					expect(raw(disk)).toEqual(raw(saved));
					expect(disk.gone).toEqual(saved.gone);
					const loose = disk.strokes.find((s) => s.id === restored.id)!;
					expect(moveOf(log.last().get(restored.id), loose)).toEqual({ dx: 0, dy: 0 });
					expect(moveOf(log.last().get("z"), peer)).toEqual({ dx: 40, dy: 0 });
				} finally {
					q.boards.unmountAll();
				}
			} finally {
				r.boards.unmountAll();
			}
		});
	}

	it("erase: cut an attached stroke where it is shown: the pieces stay in the group; undo puts it back", async () => {
		const LONG = lineAt("long", 150, 200, 100);
		const r = rig();
		seed(r, "a.canvas", "seed.board", [LONG]);
		const fb = fakeBoard();
		fb.addCard("card-1", 100, 100);
		const log = drawnLog();
		const { c } = await openBoard(r, fb);
		c.attachToCard("card-1", ["long"]);
		fb.change((cards) => {
			cards.get("card-1")!.x += 50;
			cards.get("card-1")!.y += 20;
		});
		r.frame();
		setTipMode("eraser");
		const tap = (bx: number, by: number) => {
			const at = (t: number, buttons: number) => ({ pointerId: 7, pointerType: "pen", isPrimary: true, clientX: bx + 400, clientY: by + 300, pressure: buttons ? 0.5 : 0, buttons, button: 0, timeStamp: t, tiltX: 0, tiltY: 0 });
			fb.fire("pointerdown", at(0, 1));
			fb.fire("pointerup", at(16, 0));
		};
		tap(200, 200);
		expect(r.store.strokes("a.canvas").map((s) => s.id), "the eraser hit the place the ink left").toEqual(["long"]);
		tap(250, 220);
		const pieces = r.store.strokes("a.canvas");
		expect(pieces.length, "the eraser missed the ink where it is shown").toBe(2);
		for (const p of pieces) {
			expect(moveOf(log.last().get(p.id), p), "a piece is not drawn at its group's ride").toEqual({ dx: 50, dy: 20 });
			for (const q of p.points) expect(Math.abs(q.y - 200) < 1e-9 && q.x >= 150 - 1e-9 && q.x <= 250 + 1e-9, "a piece was stored where it is shown").toBe(true);
		}
		await r.store.flush("a.canvas");
		expect(fileOf(r).attachments?.[0]?.strokeIds, "the pieces left the group").toEqual(pieces.map((p) => p.id));
		fb.board.undo();
		r.frame();
		expect(r.store.strokes("a.canvas").map((s) => s.id)).toEqual(["long"]);
		expect(moveOf(log.last().get("long"), LONG), "the stroke came back out of its group").toEqual({ dx: 50, dy: 20 });
		await r.store.flush("a.canvas");
		expect(fileOf(r).attachments?.[0]?.strokeIds).toEqual(["long"]);
		r.boards.unmountAll();
	});

	it("detach (zero snap): Detach after a move: nothing on screen moves, the ink stops riding under new ids, the old ids gone from the page; undo puts strokes and record back", async () => {
		const r = rig();
		seed(r, "a.canvas", "seed.board", [ON, PLAIN]);
		const fb = fakeBoard();
		fb.addCard("card-1", 100, 100);
		const log = drawnLog();
		const { c } = await openBoard(r, fb);
		c.attachToCard("card-1", ["on"]);
		fb.change((cards) => {
			cards.get("card-1")!.x += 30.375;
			cards.get("card-1")!.y += 10.625;
		});
		r.frame();
		const plain = r.store.strokes("a.canvas").find((s) => s.id === "plain");
		expect(c.detachCards([r.store.cardGroups("a.canvas")[0]!.id])).toBe(true);
		r.frame();
		const now = r.store.strokes("a.canvas");
		const left = now.find((s) => s.id !== "plain")!;
		expect(r.store.cardGroups("a.canvas")).toEqual([]);
		expect(moveOf(log.last().get(left.id), ON), "the ink moved at Detach").toEqual({ dx: 30.375, dy: 10.625 });
		expect(now.find((s) => s.id === "plain"), "Detach touched plain ink").toBe(plain);
		expect(now.map((s) => s.id), "Detach kept an old id").not.toContain("on");
		await r.store.flush("a.canvas");
		expect(fileOf(r).strokes.map((s) => (s as { id: string }).id), "an old id is still in the file").not.toContain("on");
		expect(fileOf(r).strokes.map((s) => (s as { id: string }).id), "the new id is not in the file").toContain(left.id);
		fb.change((cards) => void (cards.get("card-1")!.x += 50));
		r.frame();
		expect(moveOf(log.last().get(left.id), ON), "detached ink still rode its card").toEqual({ dx: 30.375, dy: 10.625 });
		fb.board.undo();
		fb.board.undo();
		r.frame();
		expect(r.store.strokes("a.canvas").map((s) => s.id)).toEqual(["on", "plain"]);
		expect(r.store.cardGroups("a.canvas")).toHaveLength(1);
		expect(moveOf(log.last().get("on"), ON), "the undone Detach moved the ink").toEqual({ dx: 30.375, dy: 10.625 });
		fb.board.redo();
		r.frame();
		expect(r.store.strokes("a.canvas").map((s) => s.id), "the redone Detach did not put the new ids back").toContain(left.id);
		expect(r.store.cardGroups("a.canvas"), "the redone Detach left the record").toEqual([]);
		expect(moveOf(log.last().get(left.id), ON), "the redone Detach moved the ink").toEqual({ dx: 30.375, dy: 10.625 });
		r.boards.unmountAll();
	});

	it("Detach with no offset survives stale peer and next move", async () => {
		const LONG = lineAt("long", 150, 200, 100);
		const log = drawnLog();
		const r = rig();
		seed(r, "a.canvas", "a.board", [LONG]);
		r.written.get("a.board")!.unknownByObject.long = { future: [3, 2] };
		const fb = fakeBoard();
		fb.addCard("card-1", 100, 100);
		const { c } = await openBoard(r, fb);
		c.attachToCard("card-1", ["long"]);
		r.frame();
		await r.store.flush("a.canvas");
		const before = parsePage(serializePage(r.written.get("a.board")!), "b.board").data;
		expect(c.detachCards([r.store.cardGroups("a.canvas")[0]!.id])).toBe(true);
		r.frame();
		await r.store.flush("a.canvas");
		const settledInk = r.store.strokes("a.canvas").slice();
		const settled = settledInk.map((s) => s.id);
		expect(r.store.cardGroups("a.canvas")).toEqual([]);
		expect.soft(settled).not.toContain("long");
		expect.soft(settledInk[0]!.points).toEqual(LONG.points);
		fb.board.undo();
		r.frame();
		expect(r.store.cardGroups("a.canvas")).toHaveLength(1);
		expect(r.store.strokes("a.canvas")).toEqual([LONG]);
		fb.board.redo();
		r.frame();
		await r.store.flush("a.canvas");
		expect(r.store.strokes("a.canvas")).toEqual(settledInk);
		expect(before.attachments?.length).toBeGreaterThan(0);
		r.boards.sync([]);
		await settle();
		r.owners["b.board"] = "a.canvas";
		r.written.set("b.board", before);
		await openBoard(r, fb);
		r.frame();
		const now = r.store.strokes("a.canvas");
		expect.soft(now).toEqual(settledInk);
		expect.soft(r.store.cardGroups("a.canvas")).toEqual([]);
		const saved = r.written.get("a.board")!;
		expect.soft(parsePage(serializePage(saved), "a.board").data.unknownByObject[settled[0]!]).toEqual({ future: [3, 2] });
		expect.soft(saved.strokes).toEqual(settledInk);
		expect.soft(saved.attachments ?? []).toEqual([]);
		fb.change((cards) => {
			cards.get("card-1")!.x += 50;
			cards.get("card-1")!.y += 20;
		});
		r.frame();
		const drawn = log.last();
		for (const s of settledInk) expect.soft(drawn.get(s.id)?.points).toEqual(s.points);
		r.boards.unmountAll();
	});

	it("board merge marks: toolbar Attach redo then merge keeps only the riding ink", async () => {
		const LONG = lineAt("long", 150, 200, 100);
		const log = drawnLog();
		const r = rig();
		seed(r, "a.canvas", "a.board", [LONG]);
		const fb = fakeBoard();
		fb.addCard("card-1", 100, 100);
		Reflect.deleteProperty(fb.board, "history");
		await openBoard(r, fb);
		select(fb, "card-1");
		r.frame();
		pressButton(fb, "card-1");
		expect(r.store.cardGroups("a.canvas")).toHaveLength(1);
		fb.change((cards) => {
			cards.get("card-1")!.x += 50;
			cards.get("card-1")!.y += 20;
		});
		r.frame();
		await r.store.flush("a.canvas");
		const shown = log.last().get("long")!.points;
		r.toolbar()!.undo();
		r.frame();
		await r.store.flush("a.canvas");
		const stale = parsePage(serializePage(r.written.get("a.board")!), "b.board").data;
		expect(stale.strokes[0]!.id).not.toBe("long");
		r.toolbar()!.redo();
		r.frame();
		await r.store.flush("a.canvas");
		expect(log.last().get("long")!.points).toEqual(shown);
		for (let replay = 0; replay < 2; replay++) {
			r.boards.sync([]);
			await settle();
			r.owners["b.board"] = "a.canvas";
			r.written.set("b.board", stale);
			await openBoard(r, fb);
			r.frame();
			expect(r.store.strokes("a.canvas")).toEqual([LONG]);
			expect(r.store.cardGroups("a.canvas").map((g) => g.strokeIds)).toEqual([["long"]]);
			const saved = parsePage(serializePage(r.written.get("a.board")!), "a.board").data;
			expect(saved.strokes).toEqual([LONG]);
			expect(saved.attachments).toHaveLength(1);
			expect(log.last().get("long")!.points).toEqual(shown);
		}
		r.boards.unmountAll();
	});

	it("board merge marks: Detach keeps only settled ink after a card move", async () => {
		const LONG = lineAt("long", 150, 200, 100);
		const log = drawnLog();
		const r = rig();
		seed(r, "a.canvas", "a.board", [LONG]);
		const fb = fakeBoard();
		fb.addCard("card-1", 100, 100);
		const { c } = await openBoard(r, fb);
		c.attachToCard("card-1", ["long"]);
		fb.change((cards) => {
			cards.get("card-1")!.x += 50;
			cards.get("card-1")!.y += 20;
		});
		r.frame();
		await r.store.flush("a.canvas");
		const before = parsePage(serializePage(r.written.get("a.board")!), "b.board").data;
		expect(c.detachCards([r.store.cardGroups("a.canvas")[0]!.id])).toBe(true);
		r.frame();
		await r.store.flush("a.canvas");
		const settledInk = r.store.strokes("a.canvas").slice();
		const settled = settledInk.map((s) => s.id);
		expect(settled, "the Detach left the old id on the page").not.toContain("long");
		r.boards.sync([]);
		await settle();
		seed(r, "a.canvas", "b.board", before.strokes, before.attachments);
		await openBoard(r, fb);
		r.frame();
		const now = r.store.strokes("a.canvas");
		expect(now).toEqual(settledInk);
		expect(r.store.cardGroups("a.canvas")).toEqual([]);
		const saved = r.written.get("a.board")!;
		expect(saved.strokes).toEqual(settledInk);
		expect(saved.attachments ?? []).toEqual([]);
		const drawn = log.last();
		expect(drawn.has("long")).toBe(false);
		for (const s of settledInk) expect(drawn.get(s.id)?.points).toEqual(s.points);
		r.boards.unmountAll();
	});

	it("board merge marks: toolbar Attach undo then merge keeps only the settled ink", async () => {
		const LONG = lineAt("long", 150, 200, 100);
		const log = drawnLog();
		const r = rig();
		seed(r, "a.canvas", "a.board", [LONG]);
		const fb = fakeBoard();
		fb.addCard("card-1", 100, 100);
		Reflect.deleteProperty(fb.board, "history");
		await openBoard(r, fb);
		select(fb, "card-1");
		r.frame();
		pressButton(fb, "card-1");
		expect(r.store.cardGroups("a.canvas")).toHaveLength(1);
		fb.change((cards) => {
			cards.get("card-1")!.x += 50;
			cards.get("card-1")!.y += 20;
		});
		r.frame();
		await r.store.flush("a.canvas");
		const before = parsePage(serializePage(r.written.get("a.board")!), "b.board").data;
		const shown = log.last().get("long")!.points;
		r.toolbar()!.undo();
		r.frame();
		await r.store.flush("a.canvas");
		const settledInk = r.store.strokes("a.canvas").slice();
		const settled = settledInk.map((s) => s.id);
		expect(settledInk).toHaveLength(1);
		expect(settledInk[0]!.points).toEqual(shown);
		expect(settled, "the toolbar undo left the old id on the page").not.toContain("long");
		r.boards.sync([]);
		await settle();
		seed(r, "a.canvas", "b.board", before.strokes, before.attachments);
		await openBoard(r, fb);
		r.frame();
		const now = r.store.strokes("a.canvas");
		expect(now).toEqual(settledInk);
		expect(r.store.cardGroups("a.canvas")).toEqual([]);
		const saved = r.written.get("a.board")!;
		expect(saved.strokes).toEqual(settledInk);
		expect(saved.attachments ?? []).toEqual([]);
		const drawn = log.last();
		expect(drawn.has("long")).toBe(false);
		for (const s of settledInk) expect(drawn.get(s.id)?.points).toEqual(s.points);
		r.boards.unmountAll();
	});

	it("second attach: on a card whose ink has ridden, only ink in no group is taken, into a new group at the card's place now; nothing moves", async () => {
		const TWO = lineAt("two", 160, 170);
		const r = rig();
		seed(r, "a.canvas", "seed.board", [ON, TWO, PLAIN]);
		const fb = fakeBoard();
		fb.addCard("card-1", 100, 100);
		const log = drawnLog();
		const { c } = await openBoard(r, fb);
		c.attachToCard("card-1", ["on"]);
		fb.change((cards) => {
			cards.get("card-1")!.x += 30;
			cards.get("card-1")!.y += 10;
		});
		r.frame();
		const first = r.store.cardGroups("a.canvas")[0]!;
		const before = new Map([...log.last()].map(([id, s]) => [id, s.points]));
		expect(c.attachToCard("card-1", ["on", "two"])).toBe(true);
		r.frame();
		for (const [id, points] of before) expect(log.last().get(id)?.points, `the press moved ${id}`).toEqual(points);
		const groups = r.store.cardGroups("a.canvas");
		expect(groups.find((g) => g.id === first.id), "the older group changed").toEqual(first);
		const added = groups.find((g) => g.id !== first.id);
		expect(added, "the press made no new group at the card's place now").toMatchObject({ strokeIds: ["two"], ref: { x: 130, y: 110 } });
		expect(added && "shown" in added, "the new group carries a correction").toBe(false);
		fb.change((cards) => void (cards.get("card-1")!.x += 5));
		r.frame();
		expect(moveOf(log.last().get("on"), ON), "the older group stopped riding").toEqual({ dx: 35, dy: 10 });
		expect(moveOf(log.last().get("two"), TWO), "the new group rode by more than the move since the press").toEqual({ dx: 5, dy: 0 });
		r.boards.unmountAll();
	});

	it("old file: a page with no records opens and writes the same bytes", async () => {
		const r = rig();
		seed(r, "a.canvas", "seed.board", [ON, PLAIN]);
		const before = serializePage(r.written.get("seed.board")!);
		const fb = fakeBoard();
		fb.addCard("card-1", 100, 100);
		await openBoard(r, fb);
		r.frame();
		r.store.commit("a.canvas", r.store.strokes("a.canvas"));
		await r.store.flush("a.canvas");
		expect(serializePage(r.written.get("seed.board")!)).toBe(before);
		r.boards.unmountAll();
	});

	it("older form: a reader of v 1 keeps a v 2 record opaque, byte for byte; this build reads it as a card record", () => {
		const raw = { v: 2, id: "att-k", strokeIds: ["on"], target: { kind: "card", card: "c9" }, ref: { x: 100.125, y: -3 }, shown: { dx: 4, dy: 5 }, later: { keep: true } };
		const text = JSON.stringify({ schemaVersion: 1, pageId: "b1", surface: "canvas-board", textBoxes: [], images: [], strokes: [JSON.parse(serializePage({ ...emptyPage("x"), strokes: [ON] })).strokes[0]], attachments: [raw] });
		const page = parsePage(text, "b1").data;
		expect(page.attachments!.every(isOpaqueAttachment)).toBe(true);
		expect(JSON.parse(serializePage(page)).attachments).toEqual([raw]);
		const card = readCardAttachment(page.attachments![0]!);
		expect(card).toMatchObject({ v: 2, id: "att-k", strokeIds: ["on"], target: { kind: "card", card: "c9" }, ref: { x: 100.125, y: -3 }, shown: { dx: 4, dy: 5 } });
		expect(JSON.stringify((cardAttachmentData(card!) as { raw: unknown }).raw), "a written card record lost a field or changed a number").toBe(JSON.stringify(raw));
	});

	it("merge: two board files, each with records: both are kept", async () => {
		const r = rig();
		const rec = (id: string, stroke: string, card: string): CardAttachment => ({ v: 2, id, strokeIds: [stroke], target: { kind: "card", card }, ref: { x: 0, y: 0 } });
		seed(r, "a.canvas", "a.board", [ON], [cardAttachmentData(rec("att-a", "on", "card-a"))]);
		seed(r, "a.canvas", "b.board", [PLAIN], [cardAttachmentData(rec("att-b", "plain", "card-b"))]);
		const fb = fakeBoard();
		await openBoard(r, fb);
		expect(r.store.cardGroups("a.canvas").map((g) => g.id).sort()).toEqual(["att-a", "att-b"]);
		expect((fileOf(r, "a.board").attachments ?? []).map((a) => a.id).sort(), "the merged file lost a record").toEqual(["att-a", "att-b"]);
		r.boards.unmountAll();
	});

	it("merge, one stroke id in both files: the record of the file whose stroke took a new id follows it", async () => {
		const r = rig();
		const other = { ...lineAt("on", 400, 400) };
		const rec = (id: string, card: string): CardAttachment => ({ v: 2, id, strokeIds: ["on"], target: { kind: "card", card }, ref: { x: 0, y: 0 } });
		seed(r, "a.canvas", "a.board", [ON], [cardAttachmentData(rec("att-a", "card-a"))]);
		seed(r, "a.canvas", "b.board", [other], [cardAttachmentData(rec("att-b", "card-b"))]);
		const fb = fakeBoard();
		await openBoard(r, fb);
		const strokes = r.store.strokes("a.canvas");
		const renamed = strokes.find((s) => s.id !== "on")!;
		expect(renamed.points[0]).toMatchObject({ x: 400, y: 400 });
		const byId = new Map(r.store.cardGroups("a.canvas").map((g) => [g.id, g.strokeIds] as const));
		expect(byId.get("att-a")).toEqual(["on"]);
		expect(byId.get("att-b"), "the second file's record kept the first file's stroke").toEqual([renamed.id]);
		r.boards.unmountAll();
	});

	it("shows: one card selected with ink starting on it: the button is there. 0 cards, 2 or more, or an unreadable selection: no button", async () => {
		const r = rig();
		seed(r, "a.canvas", "seed.board", [ONE, TWO, THREE]);
		const fb = mockBoard();
		fb.addCard("card-3", 1000, 1000);
		const { c } = await openBoard(r, fb);
		r.frame();
		expect(c.attachButton, "a button with no card selected").toBeNull();
		select(fb, "card-1");
		r.frame();
		expect(c.attachButton, "no button on one selected card with ink on it").toEqual({ card: "card-1", attaches: true });
		select(fb, "card-1", "card-2");
		r.frame();
		expect(c.attachButton, "a button with two cards selected").toBeNull();
		select(fb, "card-3");
		r.frame();
		expect(c.attachButton, "a button on a card with no ink starting on it").toBeNull();
		select(fb, "card-1");
		r.frame();
		Object.defineProperty(fb.board, "selection", { configurable: true, get: () => { throw new Error("unreadable"); } });
		r.frame();
		expect(c.attachButton, "a button on a selection that cannot be read").toBeNull();
		r.boards.unmountAll();
	});

	it("3 strokes: the mock's 1, 2 and 3: after the press and a drag, 1 and 2 ride, all of each; 3 stays", async () => {
		const r = rig();
		seed(r, "a.canvas", "seed.board", [ONE, TWO, THREE]);
		const fb = mockBoard();
		const log = drawnLog();
		await openBoard(r, fb);
		select(fb, "card-1");
		r.frame();
		pressButton(fb, "card-1");
		fb.change((cards) => {
			cards.get("card-1")!.x += 30;
			cards.get("card-1")!.y += 40;
		});
		r.frame();
		expect(moveOf(log.last().get("one"), ONE), "stroke 1 did not ride").toEqual({ dx: 30, dy: 40 });
		expect(moveOf(log.last().get("two"), TWO), "stroke 2 did not ride, all of it").toEqual({ dx: 30, dy: 40 });
		expect(moveOf(log.last().get("three"), THREE), "stroke 3, which starts on the other card, moved").toEqual({ dx: 0, dy: 0 });
		expect(r.store.cardGroups("a.canvas").map((g) => g.strokeIds), "the press took other ink").toEqual([["one", "two"]]);
		r.boards.unmountAll();
	});

	it("no move at press: the frame before the press = the frame after", async () => {
		const r = rig();
		seed(r, "a.canvas", "seed.board", [ONE, TWO, THREE]);
		const fb = fakeBoard();
		fb.addCard("card-1", 100.25, 100.75);
		const log = drawnLog();
		await openBoard(r, fb);
		select(fb, "card-1");
		r.frame();
		const before = [...log.last().values()].map((s) => s.points);
		pressButton(fb, "card-1");
		expect(r.store.cardGroups("a.canvas").length, "the press attached nothing").toBe(1);
		expect([...log.last().values()].map((s) => s.points), "the ink moved on the frame of the press").toEqual(before);
		r.frame();
		expect([...log.last().values()].map((s) => s.points), "the ink moved on the frame after the press").toEqual(before);
		r.boards.unmountAll();
	});

	it("detach: when all of the card's ink is attached, the press detaches it; the frame before = the frame after", async () => {
		const r = rig();
		seed(r, "a.canvas", "seed.board", [ONE, TWO]);
		const fb = mockBoard();
		const log = drawnLog();
		const { c } = await openBoard(r, fb);
		select(fb, "card-1");
		r.frame();
		pressButton(fb, "card-1");
		fb.change((cards) => {
			cards.get("card-1")!.x += 30;
			cards.get("card-1")!.y += 40;
		});
		r.frame();
		expect(c.attachButton, "the button does not detach with all the card's ink attached").toEqual({ card: "card-1", attaches: false });
		const before = [...log.last().values()].map((s) => s.points);
		pressButton(fb, "card-1");
		expect(r.store.cardGroups("a.canvas"), "the press did not detach").toEqual([]);
		expect([...log.last().values()].map((s) => s.points), "the ink moved on the frame of the detach").toEqual(before);
		fb.change((cards) => void (cards.get("card-1")!.x += 25));
		r.frame();
		expect([...log.last().values()].map((s) => s.points), "detached ink still rides").toEqual(before);
		r.boards.unmountAll();
	});

	it("later ink: ink written on the card after Attach stays put through a drag, until the next press", async () => {
		const r = rig();
		seed(r, "a.canvas", "seed.board", [ONE]);
		const fb = mockBoard();
		const log = drawnLog();
		await openBoard(r, fb);
		select(fb, "card-1");
		r.frame();
		pressButton(fb, "card-1");
		penLine(fb, 200, 250, 240, 250);
		const later = r.store.strokes("a.canvas").find((s) => s.id !== "one")!;
		expect(later, "the pen line was not saved").toBeDefined();
		fb.change((cards) => {
			cards.get("card-1")!.x += 30;
			cards.get("card-1")!.y += 40;
		});
		r.frame();
		expect(moveOf(log.last().get("one"), ONE)).toEqual({ dx: 30, dy: 40 });
		expect(moveOf(log.last().get(later.id), later), "later ink rode with no press").toEqual({ dx: 0, dy: 0 });
		pressButton(fb, "card-1");
		fb.change((cards) => void (cards.get("card-1")!.x += 10));
		r.frame();
		expect(moveOf(log.last().get("one"), ONE), "the first Attach was undone by the second press").toEqual({ dx: 40, dy: 40 });
		expect(moveOf(log.last().get(later.id), later), "later ink did not ride after the next press").toEqual({ dx: 10, dy: 0 });
		r.boards.unmountAll();
	});

	it("pen tap: a pen tap on the button: no stroke is saved", async () => {
		const r = rig();
		seed(r, "a.canvas", "seed.board", [ONE]);
		const fb = mockBoard();
		const { c } = await openBoard(r, fb);
		select(fb, "card-1");
		r.frame();
		const ids = r.store.strokes("a.canvas").map((s) => s.id);
		pressButton(fb, "card-1");
		expect(r.store.strokes("a.canvas").map((s) => s.id), "the tap on the button saved a stroke").toEqual(ids);
		expect(c.attachButton, "the tap did not press the button").toEqual({ card: "card-1", attaches: false });
		r.boards.unmountAll();
	});

	it("bar over it: a pen or mouse tap on Canvas's add-card bar where the button lies under it is Canvas's: the card's ink is not attached", async () => {
		const r = rig();
		seed(r, "a.canvas", "seed.board", [ONE]);
		const fb = mockBoard();
		const { c } = await openBoard(r, fb);
		select(fb, "card-1");
		r.frame();
		const n = fb.nodes.get("card-1")!;
		const p = attachButtonPoint({ x: n.x, y: n.y, width: n.width, height: n.height }, fb.board.scale);
		const bar = { closest: (sel: string) => (sel.split(",").some((s) => s.trim() === ".canvas-card-menu") ? {} : null) };
		for (const [pointerId, pointerType] of [[9, "pen"], [1, "mouse"]] as const) {
			const tap = (type: string, buttons: number) => fb.fire(type, { ...penAt(fb, pointerId, p.x, p.y, 0, buttons), pointerType, target: bar });
			expect([tap("pointerdown", 1), tap("pointerup", 0), tap("click", 0)], `Canvas gets the ${pointerType}'s tap`).toEqual([true, true, true]);
			expect(r.store.cardGroups("a.canvas"), `the ${pointerType}'s tap on the bar attached the ink`).toEqual([]);
		}
		pressButton(fb, "card-1");
		expect(c.attachButton, "a tap on the button itself").toEqual({ card: "card-1", attaches: false });
		r.boards.unmountAll();
	});

	it("lift lost: a button press whose lift never comes, then a pen line with the same pointer id: the line is saved; the press took pointer capture", async () => {
		const r = rig();
		seed(r, "a.canvas", "seed.board", [ONE]);
		const fb = mockBoard();
		const captured: number[] = [];
		(fb.board.wrapperEl as { setPointerCapture: (id: number) => void }).setPointerCapture = (id) => void captured.push(id);
		await openBoard(r, fb);
		select(fb, "card-1");
		r.frame();
		const n = fb.nodes.get("card-1")!;
		const p = attachButtonPoint({ x: n.x, y: n.y, width: n.width, height: n.height }, fb.board.scale);
		fb.fire("pointerdown", penAt(fb, 9, p.x, p.y, 0, 1));
		expect(captured, "the press on the button took no pointer capture, so a lift off the board never reaches it").toEqual([9]);
		const before = r.store.strokes("a.canvas").length;
		penLine(fb, 150, 250, 250, 250, 9);
		expect(r.store.strokes("a.canvas").length, "the pen line after the lost lift was not saved").toBe(before + 1);
		r.boards.unmountAll();
	});

	it("zoom 0.37: at a scale that is not a power of two, the button's canvas sits at attachButtonPoint for that scale; a pen tap just inside its top edge presses it and saves no stroke", async () => {
		const r = rig();
		seed(r, "a.canvas", "seed.board", [ONE]);
		const fb = mockBoard();
		fb.board.zoom = 0.37;
		const { c } = await openBoard(r, fb);
		select(fb, "card-1");
		r.frame();
		const scale = fb.board.scale;
		const n = fb.nodes.get("card-1")!;
		const p = attachButtonPoint({ x: n.x, y: n.y, width: n.width, height: n.height }, scale);
		const btn = buttonCanvas();
		expect(btn, "no button canvas").toBeDefined();
		const half = ATTACH_BUTTON_DRAW_PX / 2 / scale;
		expect([parseFloat(btn!.style.left), parseFloat(btn!.style.top)], "the button is not drawn at its place for this scale").toEqual([p.x - half, p.y - half]);
		const ids = r.store.strokes("a.canvas").map((s) => s.id);
		penLine(fb, p.x, p.y - 0.8 * half, p.x, p.y - 0.8 * half, 9);
		expect(r.store.strokes("a.canvas").map((s) => s.id), "the tap on the button saved a stroke").toEqual(ids);
		expect(c.attachButton, "the tap at this scale did not press the button").toEqual({ card: "card-1", attaches: false });
		r.boards.unmountAll();
	});

	type TipOpts = { cls?: string | string[]; text?: string; attr?: Record<string, string> };
	type TipEl = {
		classes: string[];
		text: string | undefined;
		attr: Record<string, string> | undefined;
		style: Record<string, string>;
		kids: TipEl[];
		isConnected: boolean;
		createDiv(o: TipOpts): TipEl;
		addClass(...c: string[]): void;
		removeClass(...c: string[]): void;
		hasClass(c: string): boolean;
		remove(): void;
		getBoundingClientRect(): { width: number; height: number };
		setAttribute(k: string, v: string): void;
		setCssStyles(s: Record<string, string>): void;
	};

	function tipDoc() {
		const made: TipEl[] = [];
		const make = (o: TipOpts, parent: TipEl[]): TipEl => {
			const style: Record<string, string> = {};
			Object.defineProperty(style, "removeProperty", { value: (p: string) => void delete style[p] });
			const t: TipEl = {
				classes: typeof o.cls === "string" ? o.cls.split(" ") : [...(o.cls ?? [])],
				text: o.text,
				attr: o.attr,
				style,
				kids: [],
				isConnected: true,
				createDiv: (k) => make(k, t.kids),
				addClass: (...c) => {
					for (const x of c) if (!t.classes.includes(x)) t.classes.push(x);
				},
				removeClass: (...c) => {
					t.classes = t.classes.filter((x) => !c.includes(x));
				},
				hasClass: (c) => t.classes.includes(c),
				remove: () => {
					t.isConnected = false;
					if (parent.includes(t)) parent.splice(parent.indexOf(t), 1);
				},
				getBoundingClientRect: () => ({ width: 46, height: 26 }),
				setAttribute: (k, v) => void (t.attr = { ...t.attr, [k]: v }),
				setCssStyles: (s) => void Object.assign(style, s),
			};
			parent.push(t);
			made.push(t);
			return t;
		};
		const children: TipEl[] = [];
		const body = { clientWidth: 1900, clientHeight: 900, children, createDiv: (o: TipOpts = {}) => make(o, children) };
		return { doc: { body }, made, labels: () => labelsIn(children) };
	}

	const labelsIn = <T extends { hasClass(c: string): boolean }>(children: readonly T[]): T[] => children.filter((c) => c.hasClass("tooltip") && c.hasClass("hw-attach-tip"));

	const hoverFields = (pointerType: string, x: number, y: number) => ({
		pointerType,
		pointerId: pointerType === "mouse" ? 1 : pointerType === "pen" ? 2 : 3,
		isPrimary: true,
		clientX: x,
		clientY: y,
		pressure: 0,
		buttons: 0,
		button: -1,
		timeStamp: 0,
		tiltX: 0,
		tiltY: 0,
		width: 1,
		height: 1,
		relatedTarget: null,
	});

	interface HoverSide {
		fire(type: "pointermove" | "pointerleave", pointerType: string, dx: number): void;
		words(): boolean;
		labels(): unknown[];
		close(): void;
	}

	function noteSide(): HoverSide & { doc: { body: { children: RigEl[] } } } {
		const heard = new Map<string, Array<(e: Event) => void>>();
		const proto = RigEl.prototype as unknown as { addEventListener(type: string, fn: (e: Event) => void): void };
		vi.spyOn(proto, "addEventListener").mockImplementation(function (this: unknown, type: string, fn: (e: Event) => void) {
			if ((this as RigEl).classes.has("cm-scroller")) heard.set(type, [...(heard.get(type) ?? []), fn]);
		});
		const m = mountOverlay("board-hover-parity.md");
		const o = m.o as Record<string, unknown>;
		const ON = { x: 200, y: 150 };
		const s = (o.router as { sampleFrom(e: unknown): { x: number; y: number } }).sampleFrom(hoverFields("pen", ON.x, ON.y));
		const onW = (o.camera as { screenToWorld(x: number, y: number): { x: number; y: number } }).screenToWorld(s.x, s.y);
		Object.assign(o, {
			attachButtonAt: (w: { x: number; y: number }) => Math.abs(w.x - onW.x) <= 12 && Math.abs(w.y - onW.y) <= 12,
			selectionBounds: () => ({ x: 40, y: 40, width: 100, height: 60 }),
		});
		return {
			fire: (type, pointerType, dx) => {
				const e = { ...hoverFields(pointerType, ON.x + dx, ON.y), type, getCoalescedEvents: () => [], preventDefault: () => {}, stopPropagation: () => {}, stopImmediatePropagation: () => {} };
				for (const fn of heard.get(type) ?? []) fn(e as unknown as Event);
			},
			words: () => labelsIn(m.doc.body.children).length > 0,
			labels: () => labelsIn(m.doc.body.children),
			doc: m.doc,
			close: () => m.destroy(),
		};
	}

	const BUTTON_RECT = { left: 380, top: 290, width: 24, height: 24 };

	async function boardSide(shared?: { body: { children: RigEl[] } }): Promise<HoverSide & { d: ReturnType<typeof tipDoc> }> {
		const r = rig();
		seed(r, "a.canvas", "seed.board", [ONE]);
		const fb = mockBoard();
		const d = tipDoc();
		(fb.board.wrapperEl as { ownerDocument?: unknown }).ownerDocument = shared ?? d.doc;
		await openBoard(r, fb);
		select(fb, "card-1");
		r.frame();
		Object.assign(buttonCanvas()!, { getBoundingClientRect: () => BUTTON_RECT });
		const n = fb.nodes.get("card-1")!;
		const p = attachButtonPoint({ x: n.x, y: n.y, width: n.width, height: n.height }, fb.board.scale);
		const on = penAt(fb, 2, p.x, p.y, 0, 0);
		const labels = () => (shared ? labelsIn(shared.body.children) : d.labels());
		return {
			d,
			fire: (type, pointerType, dx) => void fb.fire(type, hoverFields(pointerType, on.clientX + dx, on.clientY)),
			words: () => labels().length > 0,
			labels,
			close: () => r.boards.unmountAll(),
		};
	}

	type HoverStep = { name: string; after?: number; set?: () => void; act: (s: HoverSide) => void; words: boolean };
	const PEN_ON: HoverStep = { name: "pen on", act: (s) => s.fire("pointermove", "pen", 0), words: true };
	const PEN_OFF: HoverStep = { name: "pen off 540 px", act: (s) => s.fire("pointermove", "pen", 540), words: false };
	const PEN_GONE: HoverStep = { name: "lift (out of range)", act: (s) => s.fire("pointerleave", "pen", 0), words: false };
	const PEN_STEPS: HoverStep[] = [PEN_ON, PEN_OFF, { ...PEN_ON, name: "pen back on" }, PEN_GONE];
	const pensOwnMouse = (words: boolean): HoverStep => ({ name: "the pen's own mouse move on the button", after: 8, act: (s) => s.fire("pointermove", "mouse", 0), words });
	const armedMouse = (name: string, set: () => void): HoverStep[] => [
		{ name: `${name} on`, after: REAL_MOUSE_MS, set, act: (s) => s.fire("pointermove", "mouse", 0), words: true },
		{ name: `${name} off 540 px`, act: (s) => s.fire("pointermove", "mouse", 540), words: false },
	];
	const FINGER: HoverStep = { name: "finger", act: (s) => s.fire("pointermove", "touch", 0), words: false };
	const UNARMED: HoverStep = {
		name: "unarmed mouse",
		set: () => {
			setMouseInk(false);
			clearToolPicked();
		},
		act: (s) => s.fire("pointermove", "mouse", 0),
		words: false,
	};

	async function hoverParity(steps: readonly HoverStep[]): Promise<void> {
		const restore = installFakeWindow();
		resetPenToolsForTest();
		setPenInk(true);
		setMouseInk(false);
		clearToolPicked();
		tips.calls.length = 0;
		clock.now = 10_000;
		vi.spyOn(performance, "now").mockImplementation(() => clock.now);
		const note = noteSide();
		const board = await boardSide();
		try {
			const notes: string[] = [];
			const boards: string[] = [];
			const want: string[] = [];
			for (const st of steps) {
				clock.now += st.after ?? 0;
				st.set?.();
				st.act(note);
				notes.push(`${st.name}: ${note.words() ? "Attach" : "none"} x${note.labels().length}`);
				st.act(board);
				boards.push(`${st.name}: ${board.words() ? "Attach" : "none"} x${board.labels().length}`);
				want.push(`${st.name}: ${st.words ? "Attach x1" : "none x0"}`);
			}
			expect(boards, "the board shows or hides its words at a step where the notes do not").toEqual(notes);
			expect(notes, "the notes' own rule").toEqual(want);
			const made = board.d.made.filter((t) => t.hasClass("hw-attach-tip"));
			expect(made.length, "a fresh label at each step that shows the words where none stood: each going took the last one off").toBe(steps.filter((s, i) => s.words && !steps[i - 1]?.words).length);
			for (const t of made) {
				expect(t.classes, "Obsidian's tooltip class, and the plugin's name for its label").toEqual(["tooltip", "hw-attach-tip"]);
				expect(t.text, "it reads Attach").toBe("Attach");
				expect(t.attr, "no aria-label for Obsidian to hang its own tooltip from").toBeUndefined();
				expect(t.kids.map((k) => k.classes), "Obsidian's tooltip arrow").toEqual([["tooltip-arrow"]]);
			}
			const at = BUTTON_RECT;
			expect(made[0]!.style, "under the button, as the notes place it").toEqual({ left: `${at.left + at.width / 2}px`, top: `${at.top + at.height + 8}px`, width: "46px", height: "26px" });
			expect(buttonCanvas()?.attrs.has("aria-label"), "the button canvas carries no words of its own").toBe(false);
			expect(tips.calls, "Obsidian's own tooltip is never asked, by the note or the board").toEqual([]);
		} finally {
			note.close();
			board.close();
			setMouseInk(false);
			clearToolPicked();
			resetPenToolsForTest();
			restore();
		}
	}

	it("parity, mouse ink on: the same hover sequence on a note's button and the board's shows and hides Attach at the same steps", async () => {
		await hoverParity([...PEN_STEPS, ...armedMouse("armed mouse (mouse ink on)", () => setMouseInk(true)), FINGER, UNARMED]);
	});

	it("parity, lit tool on a never-pen device: the same hover sequence on a note's button and the board's shows and hides Attach at the same steps", async () => {
		await hoverParity([
			...armedMouse("armed mouse (lit tool, never-pen device)", () => {
				expect(deviceHasNeverSeenAPen(), "precondition: a device that has never seen a pen").toBe(true);
				markToolPicked();
			}),
			...PEN_STEPS,
			{
				name: "the same mouse after a pen",
				after: REAL_MOUSE_MS,
				set: () => expect(deviceHasNeverSeenAPen(), "precondition: the pen steps marked the device").toBe(false),
				act: (s) => s.fire("pointermove", "mouse", 0),
				words: false,
			},
			FINGER,
			UNARMED,
		]);
	});

	it("parity, the pen's own mouse move, mouse ink on: once the pen has left the button, the mouse move Windows sends after it brings no words back, on a note or a board", async () => {
		await hoverParity([
			{ ...PEN_ON, set: () => setMouseInk(true) },
			PEN_GONE,
			pensOwnMouse(false),
			PEN_ON,
			PEN_OFF,
			pensOwnMouse(false),
		]);
	});

	it("parity, the pen's own mouse move, mouse ink off: while the pen hovers on the button, the mouse move Windows sends after it leaves the words up, on a note and a board; a real mouse takes them off", async () => {
		await hoverParity([
			PEN_ON,
			pensOwnMouse(true),
			{ name: "a real mouse 540 px away, right after the pen", after: 8, act: (s) => s.fire("pointermove", "mouse", 540), words: false },
			PEN_ON,
			pensOwnMouse(true),
			{ name: "a real mouse on the button, later", after: REAL_MOUSE_MS, act: (s) => s.fire("pointermove", "mouse", 0), words: false },
		]);
	});

	it("the board's words say what the press will do: Attach over loose ink, Detach once the card's ink is attached, Attach again after the detach", async () => {
		const restore = installFakeWindow();
		resetPenToolsForTest();
		setPenInk(true);
		setMouseInk(false);
		clearToolPicked();
		const r = rig();
		seed(r, "a.canvas", "seed.board", [ONE]);
		const fb = mockBoard();
		const d = tipDoc();
		(fb.board.wrapperEl as { ownerDocument?: unknown }).ownerDocument = d.doc;
		const { c } = await openBoard(r, fb);
		try {
			select(fb, "card-1");
			r.frame();
			Object.assign(buttonCanvas()!, { getBoundingClientRect: () => BUTTON_RECT });
			const n = fb.nodes.get("card-1")!;
			const p = attachButtonPoint({ x: n.x, y: n.y, width: n.width, height: n.height }, fb.board.scale);
			const hover = () => {
				const on = penAt(fb, 2, p.x, p.y, 0, 0);
				fb.fire("pointermove", hoverFields("pen", on.clientX, on.clientY));
				return { attaches: c.attachButton?.attaches, words: d.labels().map((t) => t.text) };
			};
			expect(hover(), "loose ink on the card").toEqual({ attaches: true, words: ["Attach"] });
			pressButton(fb, "card-1");
			r.frame();
			expect(r.store.cardGroups("a.canvas").length, "the press attached").toBe(1);
			expect(hover(), "all the card's ink attached").toEqual({ attaches: false, words: ["Detach"] });
			pressButton(fb, "card-1");
			r.frame();
			expect(r.store.cardGroups("a.canvas"), "the press detached").toEqual([]);
			expect(hover(), "loose again").toEqual({ attaches: true, words: ["Attach"] });
		} finally {
			r.boards.unmountAll();
			setMouseInk(false);
			clearToolPicked();
			resetPenToolsForTest();
			restore();
		}
	});

	async function wordBoard(doc: unknown, rect = BUTTON_RECT) {
		const r = rig();
		seed(r, "a.canvas", "seed.board", [ONE]);
		const fb = mockBoard();
		(fb.board.wrapperEl as { ownerDocument?: unknown }).ownerDocument = doc;
		const { c } = await openBoard(r, fb);
		select(fb, "card-1");
		r.frame();
		Object.assign(buttonCanvas()!, { getBoundingClientRect: () => rect });
		const n = fb.nodes.get("card-1")!;
		const p = attachButtonPoint({ x: n.x, y: n.y, width: n.width, height: n.height }, fb.board.scale);
		const on = penAt(fb, 2, p.x, p.y, 0, 0);
		return {
			hover: () => {
				clock.now += REAL_MOUSE_MS;
				fb.fire("pointermove", hoverFields("mouse", on.clientX, on.clientY));
			},
			tap: () => {
				pressButton(fb, "card-1");
				r.frame();
			},
			key: (kind: "undo" | "redo") => {
				fb.board[kind]();
				r.frame();
			},
			attaches: () => c.attachButton?.attaches,
			close: () => r.boards.unmountAll(),
		};
	}

	async function withArmedMouse(fn: () => Promise<void>): Promise<void> {
		const restore = installFakeWindow();
		resetPenToolsForTest();
		setPenInk(true);
		setMouseInk(true);
		clearToolPicked();
		try {
			await fn();
		} finally {
			setMouseInk(false);
			clearToolPicked();
			resetPenToolsForTest();
			restore();
		}
	}

	it("the word, pointer still: the board's Undo of the Attach turns the label Detach into Attach, and the press attaches", () =>
		withArmedMouse(async () => {
			const d = tipDoc();
			const b = await wordBoard(d.doc);
			try {
				const said = () => ({ attaches: b.attaches(), words: d.labels().map((t) => t.text) });
				b.tap();
				b.hover();
				expect(said(), "precondition: the card's ink is attached and the hover says so").toEqual({ attaches: false, words: ["Detach"] });
				const placed = { ...d.labels()[0]!.style };
				b.key("undo");
				expect(said(), "after Undo, with no pointer event since the hover").toEqual({ attaches: true, words: ["Attach"] });
				expect(d.labels()[0]!.style, "the label is where it was").toEqual(placed);
				b.tap();
				expect(b.attaches(), "the press did what the label said: it attached").toBe(false);
			} finally {
				b.close();
			}
		}));

	it("the word, pointer still: the board's Redo of the Attach turns the label Attach into Detach, and the press detaches", () =>
		withArmedMouse(async () => {
			const d = tipDoc();
			const b = await wordBoard(d.doc);
			try {
				const said = () => ({ attaches: b.attaches(), words: d.labels().map((t) => t.text) });
				b.tap();
				b.key("undo");
				expect(d.labels(), "Undo with no label up makes none").toEqual([]);
				b.hover();
				expect(said(), "precondition: the Attach is undone and the hover says Attach").toEqual({ attaches: true, words: ["Attach"] });
				const placed = { ...d.labels()[0]!.style };
				b.key("redo");
				expect(said(), "after Redo, with no pointer event since the hover").toEqual({ attaches: false, words: ["Detach"] });
				expect(d.labels()[0]!.style, "the label is where it was").toEqual(placed);
				b.tap();
				expect(b.attaches(), "the press did what the label said: it detached").toBe(true);
			} finally {
				b.close();
			}
		}));

	it("the word, two boards in one window: the board whose label is up keeps it through the other board's Undo and Redo, and its own Undo and Redo change it", () =>
		withArmedMouse(async () => {
			const d = tipDoc();
			const first = await wordBoard(d.doc);
			const second = await wordBoard(d.doc, { left: 900, top: 500, width: 24, height: 24 });
			try {
				const label = () => d.labels().map((t) => ({ text: t.text, style: { ...t.style } }));
				first.tap();
				second.tap();
				first.hover();
				second.hover();
				const up = d.labels()[0]!;
				const own = label();
				expect(own.map((t) => t.text), "precondition: one label, the second board's, and it says Detach").toEqual(["Detach"]);
				expect(own[0]!.style.left, "precondition: placed on the second board's button").toBe(`${900 + 24 / 2}px`);
				first.key("undo");
				expect([first.attaches(), second.attaches()], "precondition: the first board's Undo changed its own press alone").toEqual([true, false]);
				expect(label(), "the first board's Undo left the second board's label as it was").toEqual(own);
				expect(d.labels()[0], "the same element").toBe(up);
				first.key("redo");
				expect(first.attaches(), "precondition: the first board's Redo put its press back").toBe(false);
				expect(label(), "the first board's Redo left the second board's label as it was").toEqual(own);
				expect(d.labels()[0], "the same element").toBe(up);
				second.key("undo");
				expect(second.attaches(), "precondition: the second board's Undo changed its press").toBe(true);
				expect(label(), "the second board's own Undo changed its label, in the same place").toEqual([{ text: "Attach", style: own[0]!.style }]);
				second.key("redo");
				expect(label(), "and its own Redo changed it back").toEqual(own);
			} finally {
				first.close();
				second.close();
			}
		}));

	it("pop-out: the label is made in the board's own document; a board moved to another window makes it there and leaves none behind; none is left after the board closes", async () => {
		tips.calls.length = 0;
		const r = rig();
		seed(r, "a.canvas", "seed.board", [ONE]);
		const fb = mockBoard();
		const main = tipDoc();
		const pop = tipDoc();
		const frame = fb.board.wrapperEl as { ownerDocument?: unknown };
		frame.ownerDocument = main.doc;
		const { leaf } = await openBoard(r, fb);
		select(fb, "card-1");
		r.frame();
		const n = fb.nodes.get("card-1")!;
		const p = attachButtonPoint({ x: n.x, y: n.y, width: n.width, height: n.height }, fb.board.scale);
		const on = penAt(fb, 2, p.x, p.y, 0, 0);
		const hover = () => void fb.fire("pointermove", hoverFields("pen", on.clientX, on.clientY));
		hover();
		expect(main.labels().length, "the hover made one label in the board's document").toBe(1);
		const first = main.labels()[0]!;
		frame.ownerDocument = pop.doc;
		hover();
		expect(pop.labels().length, "the label is made in the pop-out's document").toBe(1);
		expect(main.labels(), "a label left in the window the board left").toEqual([]);
		expect(first.isConnected, "the old window's label is out of its document").toBe(false);
		const second = pop.labels()[0]!;
		r.boards.sync([]);
		expect(r.boards.forLeaf(leaf), "precondition: the board view closed").toBeFalsy();
		expect(pop.labels(), "a label left after the board closed").toEqual([]);
		expect(second.isConnected, "the pop-out's label is out of its document").toBe(false);
		expect(tips.calls, "Obsidian's own tooltip is never asked").toEqual([]);
		r.boards.unmountAll();
	});

	it("bar over it, in the air: a pen or an inking mouse over Canvas's add-card bar shows no word for the button behind it, and on the button beside the bar it shows", () =>
		withArmedMouse(async () => {
			const r = rig();
			seed(r, "a.canvas", "seed.board", [ONE]);
			const fb = mockBoard();
			const d = tipDoc();
			(fb.board.wrapperEl as { ownerDocument?: unknown }).ownerDocument = d.doc;
			await openBoard(r, fb);
			select(fb, "card-1");
			r.frame();
			Object.assign(buttonCanvas()!, { getBoundingClientRect: () => BUTTON_RECT });
			const n = fb.nodes.get("card-1")!;
			const p = attachButtonPoint({ x: n.x, y: n.y, width: n.width, height: n.height }, fb.board.scale);
			const on = penAt(fb, 2, p.x, p.y, 0, 0);
			const bar = { closest: (sel: string) => (sel.split(",").some((s) => s.trim() === ".canvas-card-menu") ? {} : null) };
			try {
				for (const kind of ["pen", "mouse"]) {
					clock.now += REAL_MOUSE_MS;
					const words = (dx: number, target: object) => {
						fb.fire("pointermove", { ...hoverFields(kind, on.clientX + dx, on.clientY), target });
						return d.labels().map((t) => t.text);
					};
					expect([words(6, bar), words(-6, fb.board.wrapperEl), words(6, bar)], `a ${kind} over the bar, beside it, over it again`).toEqual([[], ["Attach"], []]);
				}
			} finally {
				r.boards.unmountAll();
			}
		}));

	it("board stuck: the pen moves off the board's button and its label is gone in that step; Obsidian's tooltip is never asked", async () => {
		tips.calls.length = 0;
		const board = await boardSide();
		try {
			board.fire("pointermove", "pen", 0);
			const shown = board.d.labels();
			expect(shown.length, "pen on: the label shows").toBe(1);
			board.fire("pointermove", "pen", 540);
			expect(board.labels(), "pen off: the label is gone in that step").toEqual([]);
			expect(shown[0]!.isConnected, "and out of its document").toBe(false);
			board.fire("pointermove", "pen", 541);
			expect(board.labels(), "a later move off the button: still none").toEqual([]);
			expect(tips.calls, "Obsidian's own tooltip is never asked").toEqual([]);
		} finally {
			board.close();
		}
	});

	it("note then board, one body: one label, the board's; the note's later hide leaves it; the other way round too", async () => {
		const restore = installFakeWindow();
		resetPenToolsForTest();
		setPenInk(true);
		setMouseInk(false);
		clearToolPicked();
		tips.calls.length = 0;
		const note = noteSide();
		const board = await boardSide(note.doc);
		try {
			note.fire("pointermove", "pen", 0);
			expect(note.labels().length, "precondition: the note shows its label").toBe(1);
			board.fire("pointermove", "pen", 0);
			expect(board.labels().length, "note then board: one label in the body").toBe(1);
			note.fire("pointermove", "pen", 540);
			expect(board.labels().length, "the note's later hide leaves the board's label").toBe(1);
			board.fire("pointermove", "pen", 540);
			expect(board.labels(), "the board's own hide takes it off").toEqual([]);
			board.fire("pointermove", "pen", 0);
			note.fire("pointermove", "pen", 0);
			expect(note.labels().length, "board then note: one label in the body").toBe(1);
			board.fire("pointermove", "pen", 540);
			expect(note.labels().length, "the board's later hide leaves the note's label").toBe(1);
			note.fire("pointerleave", "pen", 0);
			expect(note.labels(), "the note's own leave takes it off").toEqual([]);
			expect(tips.calls, "Obsidian's own tooltip is never asked").toEqual([]);
		} finally {
			note.close();
			board.close();
			resetPenToolsForTest();
			restore();
		}
	});
});
