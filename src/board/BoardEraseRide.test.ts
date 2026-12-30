import { afterEach, describe, expect, it, vi } from "vitest";
import { computeBBox, type InkPoint, type InkStroke } from "../ink/Stroke";
import { setTipMode } from "../inline/TipMode";
import { emptyPage, parsePage, serializePage, type PageData } from "../model/PageData";
import type { PenStyle } from "../ink/PenStyle";
import type { BandCanvas } from "./BoardBand";
import { type BoardControllerHost, BoardControllers, type BoardLeaf } from "./BoardController";
import type { BoardHead, BoardWet } from "./BoardInkPath";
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

function bandCanvas(): BandCanvas {
	const ctx = new Proxy({}, { get: () => () => undefined, set: () => true });
	const style = {} as CSSStyleDeclaration;
	const c = { width: 0, height: 0, style, setAttribute: () => undefined, setCssStyles: (s: Partial<CSSStyleDeclaration>) => void Object.assign(style, s), getContext: () => ctx as CanvasRenderingContext2D, getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }) };
	return c as unknown as BandCanvas;
}

const wet = (): BoardWet => ({ shape: false, applyDpr: () => undefined, beginStroke: () => undefined, appendPoint: () => undefined, clear: () => undefined, clearStroke: () => undefined, contactHalfWidth: () => 1, liveWidthPx: () => 1, head: () => undefined, liveHalfWidth: () => 1, setDiscScreen: () => undefined });
const head = (): BoardHead => ({ applyDpr: () => undefined, clear: () => undefined, clearAll: () => undefined, setDiscScreen: () => undefined, drawHead: () => undefined, draw: () => undefined });

function rideRig(whole = false) {
	const owners: Record<string, string> = {};
	const written = new Map<string, PageData>();
	let n = 0;
	const storeHost: BoardStoreHost = {
		owners: () => owners,
		saveOwners: () => undefined,
		newId: () => `id${++n}.board`,
		load: async (id) => {
			const data = written.get(id);
			return data ? { data: parsePage(serializePage(data), id).data } : null;
		},
		schedule: () => undefined,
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
		eraseWholeStrokes: () => whole,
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
	return { owners, written, store, boards, frame };
}

const settle = async () => {
	for (let i = 0; i < 20; i++) await Promise.resolve();
};

function lineAt(id: string, x: number, y: number, len = 10): InkStroke {
	const points: InkPoint[] = [];
	for (let d = 0; d <= len; d += 5) points.push({ x: x + d, y, pressure: 0.5, t: d });
	return { id, tool: "pen", color: "#000000", width: 2, createdAt: 1, points, bbox: computeBBox(points, 4) } as unknown as InkStroke;
}

afterEach(() => {
	vi.restoreAllMocks();
	setTipMode("nib");
});

interface Erased {
	ids: string[];
	file: string[];
	pieces: InkStroke[];
	members: string[];
	r: ReturnType<typeof rideRig>;
	fb: FakeBoard;
}

async function erase(opts: { card: boolean; drag: boolean; whole?: boolean; mid?: (fb: FakeBoard) => void }): Promise<Erased> {
	const r = rideRig(opts.whole ?? false);
	const LONG = lineAt("long", 150, 200, 100);
	r.owners["seed.board"] = "a.canvas";
	r.written.set("seed.board", { ...emptyPage("seed.board"), surface: "canvas-board", boardPaths: ["a.canvas"], strokes: [LONG] } as PageData);
	const fb = fakeBoard();
	fb.addCard("card-1", 100, 100);
	const leaf: BoardLeaf = { view: fakeView("a.canvas", fb) };
	r.boards.sync([leaf]);
	await settle();
	const c = r.boards.forLeaf(leaf)!;
	if (opts.card) expect(c.attachToCard("card-1", ["long"])).toBe(true);
	if (opts.drag) {
		fb.change((cards) => {
			cards.get("card-1")!.x += 50;
			cards.get("card-1")!.y += 20;
		});
	}
	r.frame();
	setTipMode("eraser");
	const shownX = opts.card && opts.drag ? 250 : 200;
	const shownY = opts.card && opts.drag ? 220 : 200;
	const at = (t: number, buttons: number) => ({ pointerId: 7, pointerType: "pen", isPrimary: true, clientX: shownX + 400, clientY: shownY + 300, pressure: buttons ? 0.5 : 0, buttons, button: 0, timeStamp: t, tiltX: 0, tiltY: 0 });
	fb.fire("pointerdown", at(0, 1));
	opts.mid?.(fb);
	fb.fire("pointerup", at(16, 0));
	r.frame();
	await r.store.flush("a.canvas");
	const all = r.store.strokes("a.canvas");
	const ids = all.map((s) => s.id);
	const file = (r.written.get("seed.board")?.strokes ?? []).map((s) => s.id);
	const group = r.store.cardGroups("a.canvas")[0];
	const members = group ? r.store.members("a.canvas", group) : [];
	return { ids, file, pieces: all.filter((s) => s.id !== "long"), members, r, fb };
}

function placeOf(pieces: readonly InkStroke[]): { y: number[]; x0: number; x1: number } {
	const pts = pieces.flatMap((s) => s.points);
	return { y: [...new Set(pts.map((p) => Math.round(p.y * 1000) / 1000))], x0: Math.min(...pts.map((p) => p.x)), x1: Math.max(...pts.map((p) => p.x)) };
}

describe("an erase of ink riding a card, while the card moves under the live erase", () => {
	it("control: no move mid-erase: the line is cut, two pieces stored on the line's own place, riding the card", async () => {
		const out = await erase({ card: true, drag: true });
		expect(out.ids).not.toContain("long");
		expect(out.ids.length).toBe(2);
		expect(out.file).not.toContain("long");
		const at = placeOf(out.pieces);
		expect(at.y).toEqual([200]);
		expect(at.x0).toBeCloseTo(150, 6);
		expect(at.x1).toBeCloseTo(250, 6);
		expect(out.members.sort()).toEqual(out.pieces.map((s) => s.id).sort());
		out.r.boards.unmountAll();
	});

	it("Ctrl+Z (the card's drag undone) while the eraser is down: the line is cut and nothing is added", async () => {
		const out = await erase({ card: true, drag: true, mid: (fb) => fb.board.undo() });
		expect.soft({ whole: out.ids.includes("long"), count: out.ids.length }, "the erased line stayed whole and its pieces were added").toEqual({ whole: false, count: 2 });
		expect.soft({ whole: out.file.includes("long"), count: out.file.length }, "the file holds the whole line and pieces of it").toEqual({ whole: false, count: 2 });
		const at = placeOf(out.pieces);
		expect.soft(at.y, "the pieces' row as stored").toEqual([200]);
		expect.soft(at.x0, "the pieces' left end as stored").toBeCloseTo(150, 6);
		expect.soft(at.x1, "the pieces' right end as stored").toBeCloseTo(250, 6);
		expect.soft(out.members.sort(), "the pieces ride the card").toEqual(out.pieces.map((s) => s.id).sort());
		out.r.boards.unmountAll();
	});

	it("the card moved by a sync or another pane while the eraser is down: the line is cut and nothing is added", async () => {
		const out = await erase({ card: true, drag: true, mid: (fb) => void (fb.nodes.get("card-1")!.x += 30) });
		expect.soft({ whole: out.ids.includes("long"), count: out.ids.length }, "the erased line stayed whole and its pieces were added").toEqual({ whole: false, count: 2 });
		const at = placeOf(out.pieces);
		expect.soft(at.y, "the pieces' row as stored").toEqual([200]);
		expect.soft(at.x0, "the pieces' left end as stored, not moved back by the card's later move").toBeCloseTo(150, 6);
		expect.soft(at.x1, "the pieces' right end as stored").toBeCloseTo(250, 6);
		expect.soft(out.members.sort(), "the pieces ride the card").toEqual(out.pieces.map((s) => s.id).sort());
		out.r.boards.unmountAll();
	});

	it("\"erase whole strokes\" while the card moves under the eraser: the line goes", async () => {
		const out = await erase({ card: true, drag: true, whole: true, mid: (fb) => void (fb.nodes.get("card-1")!.x += 30) });
		expect({ whole: out.ids.includes("long"), count: out.ids.length }, "the erase was not applied").toEqual({ whole: false, count: 0 });
		expect(out.file).toEqual([]);
		out.r.boards.unmountAll();
	});

	it("\"erase whole strokes\" with Ctrl+Z under the eraser: the line goes", async () => {
		const out = await erase({ card: true, drag: true, whole: true, mid: (fb) => fb.board.undo() });
		expect({ whole: out.ids.includes("long"), count: out.ids.length }, "the erase was not applied").toEqual({ whole: false, count: 0 });
		out.r.boards.unmountAll();
	});

	it("after the moved-under erase, one Undo puts the line back whole and takes its pieces off", async () => {
		const out = await erase({ card: true, drag: true, mid: (fb) => void (fb.nodes.get("card-1")!.x += 30) });
		out.fb.board.undo();
		expect(out.r.store.strokes("a.canvas").map((s) => s.id)).toEqual(["long"]);
		out.r.boards.unmountAll();
	});

	it("the pieces keep riding: the card's next move takes them with it, and a second erase where they show cuts them", async () => {
		const out = await erase({ card: true, drag: true, mid: (fb) => void (fb.nodes.get("card-1")!.x += 30) });
		out.r.frame();
		const before = out.r.store.strokes("a.canvas").map((s) => s.id).sort();
		const at = (t: number, buttons: number) => ({ pointerId: 8, pointerType: "pen", isPrimary: true, clientX: 710, clientY: 520, pressure: buttons ? 0.5 : 0, buttons, button: 0, timeStamp: t, tiltX: 0, tiltY: 0 });
		out.fb.fire("pointerdown", at(100, 1));
		out.fb.fire("pointerup", at(116, 0));
		out.r.frame();
		const after = out.r.store.strokes("a.canvas");
		expect(after.length, "the right piece was cut where it shows").toBe(3);
		expect(after.map((s) => s.id).filter((id) => before.includes(id)).length, "the left piece stays").toBe(1);
		const row = placeOf(after);
		expect(row.y).toEqual([200]);
		out.r.boards.unmountAll();
	});

	it("control: an erase with no card: the line is cut where it is stored", async () => {
		const out = await erase({ card: false, drag: false });
		expect(out.ids).not.toContain("long");
		expect(out.ids.length).toBe(2);
		const at = placeOf(out.pieces);
		expect(at.y).toEqual([200]);
		expect(at.x0).toBeCloseTo(150, 6);
		expect(at.x1).toBeCloseTo(250, 6);
		out.r.boards.unmountAll();
	});

	it("control: an erase on a card that does not move: the line is cut where it is stored, the pieces riding", async () => {
		const out = await erase({ card: true, drag: false });
		expect(out.ids).not.toContain("long");
		expect(out.ids.length).toBe(2);
		const at = placeOf(out.pieces);
		expect(at.y).toEqual([200]);
		expect(at.x0).toBeCloseTo(150, 6);
		expect(at.x1).toBeCloseTo(250, 6);
		expect(out.members.sort()).toEqual(out.pieces.map((s) => s.id).sort());
		out.r.boards.unmountAll();
	});
});
