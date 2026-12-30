import { afterEach, describe, expect, it, vi } from "vitest";
import { computeBBox, type InkPoint, type InkStroke } from "../ink/Stroke";
import type { PenStyle } from "../ink/PenStyle";
import { setTipMode } from "../inline/TipMode";
import { emptyPage, parsePage, serializePage, type PageData } from "../model/PageData";
import type { BandCanvas } from "./BoardBand";
import { type BoardControllerHost, BoardControllers, type BoardLeaf, type BoardToolsTarget } from "./BoardController";
import type { BoardHead, BoardWet } from "./BoardInkPath";
import { BoardStore, type BoardRead, type BoardStoreHost } from "./BoardStore";

const RECT = { left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600 };

interface Card {
	id: string;
	x: number;
	y: number;
	width: number;
	height: number;
}

class History {
	data: Card[][] = [];
	current = 0;
	canUndo(): boolean { return this.current > 0; }
	undo(): Card[] | null { return this.canUndo() ? this.data[--this.current]! : null; }
	canRedo(): boolean { return this.current < this.data.length - 1; }
	redo(): Card[] | null { return this.canRedo() ? this.data[++this.current]! : null; }
	push(t: Card[]): void {
		if (this.data.length - 1 > this.current) this.data.length = this.current + 1;
		this.data.push(t);
		if (this.data.length >= 100) this.data.shift();
		this.current = this.data.length - 1;
	}
	replace(t: Card[]): void { this.data[this.current] = t; }
}

class Arrow {
	private on = false;
	constructor(private readonly onClick: () => void) {}
	get enabled(): boolean { return this.on; }
	setEnabled(on: boolean): this {
		this.on = on;
		return this;
	}
	press(): void {
		if (!this.enabled) return;
		this.onClick();
	}
}

abstract class Board {
	x = 0;
	y = 0;
	zoom = 0;
	scale = 1;
	readonly = false;
	drawn = 0;
	readonly history = new History();
	readonly nodes = new Map<string, Card>();
	readonly selection = new Set<Card>();
	private readonly listeners = new Map<string, Set<(e: Event) => void>>();
	private pending: Card[] | null = null;
	readonly requestPushHistory = {
		run: () => {
			const waits = this.pending;
			this.pending = null;
			if (waits) this.pushHistory(waits);
		},
	};
	readonly canvasEl = { getBoundingClientRect: () => RECT, appendChild: <T>(c: T) => c };
	readonly wrapperEl = {
		getBoundingClientRect: () => RECT,
		appendChild: <T>(c: T) => c,
		addEventListener: (t: string, fn: (e: Event) => void) => {
			if (!this.listeners.has(t)) this.listeners.set(t, new Set());
			this.listeners.get(t)?.add(fn);
		},
		removeEventListener: (t: string, fn: (e: Event) => void) => void this.listeners.get(t)?.delete(fn),
		setPointerCapture: () => undefined,
		contains: (n: unknown): boolean => n === this.wrapperEl,
	};
	posFromClient(p: { x: number; y: number }): { x: number; y: number } {
		return { x: p.x - 400 + this.x, y: p.y - 300 + this.y };
	}
	fire(type: string, fields: object): void {
		const e = new Event(type, { cancelable: true });
		for (const [k, v] of Object.entries(fields)) Object.defineProperty(e, k, { value: v });
		for (const fn of [...(this.listeners.get(type) ?? [])]) fn(e);
	}
	getData(): Card[] { return [...this.nodes.values()].map((n) => ({ ...n })); }
	importData(cards: readonly Card[]): void {
		this.nodes.clear();
		for (const n of cards) this.nodes.set(n.id, { ...n });
	}
	setData(cards: Card[]): void {
		this.importData(cards);
		this.pushHistory(cards);
	}
	undo(): void { if (this.history.canUndo()) this.applyHistory(this.history.undo()!); }
	redo(): void { if (this.history.canRedo()) this.applyHistory(this.history.redo()!); }
	applyHistory(cards: Card[]): void {
		this.importData(cards);
		this.updateHistoryUI();
	}
	pushHistory(cards: Card[]): void {
		this.history.push(cards);
		this.updateHistoryUI();
	}
	overrideHistory(): void {
		this.requestPushHistory.run();
		this.history.replace(this.getData());
		this.updateHistoryUI();
	}
	setReadonly(on: boolean): void { this.readonly = on; }
	drag(dx: number): void {
		this.nodes.get("card-1")!.x += dx;
		this.pending = this.getData();
	}
	move(dx: number): void {
		this.drag(dx);
		this.requestPushHistory.run();
	}
	abstract updateHistoryUI(): void;
}

const START: Card = { id: "card-1", x: 100, y: 100, width: 300, height: 200 };

class Board16 extends Board {
	undoButton: Arrow | null = new Arrow(() => this.undo());
	redoButton: Arrow | null = new Arrow(() => this.redo());
	constructor() {
		super();
		this.setData([START]);
	}
	updateHistoryUI(): void {
		this.drawn++;
		this.undoButton!.setEnabled(this.history.canUndo());
		this.redoButton!.setEnabled(this.history.canRedo());
	}
}

class Board15 extends Board {
	readonly undoBtnEl = { faded: false, press: () => this.undo() };
	readonly redoBtnEl = { faded: false, press: () => this.redo() };
	constructor() {
		super();
		this.setData([START]);
	}
	updateHistoryUI(): void {
		this.drawn++;
		this.undoBtnEl.faded = !this.history.canUndo();
		this.redoBtnEl.faded = !this.history.canRedo();
	}
}

function bandCanvas(): BandCanvas {
	const ctx = new Proxy({}, { get: () => () => undefined, set: () => true });
	const style = {} as CSSStyleDeclaration;
	const c = { width: 0, height: 0, style, setAttribute: () => undefined, setCssStyles: (s: Partial<CSSStyleDeclaration>) => void Object.assign(style, s), getContext: () => ctx as CanvasRenderingContext2D, getBoundingClientRect: () => RECT };
	return c as unknown as BandCanvas;
}

const wet = (): BoardWet => ({ shape: false, applyDpr: () => undefined, beginStroke: () => undefined, appendPoint: () => undefined, clear: () => undefined, clearStroke: () => undefined, contactHalfWidth: () => 1, liveWidthPx: () => 1, head: () => undefined, liveHalfWidth: () => 1, setDiscScreen: () => undefined });
const head = (): BoardHead => ({ applyDpr: () => undefined, clear: () => undefined, clearAll: () => undefined, setDiscScreen: () => undefined, drawHead: () => undefined, draw: () => undefined });

const settle = async () => {
	for (let i = 0; i < 20; i++) await Promise.resolve();
};

const PATH = "a.canvas";

function rig() {
	const owners: Record<string, string> = {};
	const written = new Map<string, PageData>();
	const answers = new Map<string, BoardRead>();
	const hold: { wait: Promise<void> | null } = { wait: null };
	let n = 0;
	const storeHost: BoardStoreHost = {
		owners: () => owners,
		saveOwners: () => undefined,
		newId: () => `id${++n}.board`,
		load: async (id) => {
			if (hold.wait) await hold.wait;
			const data = written.get(id);
			return answers.get(id) ?? (data ? { data: parsePage(serializePage(data), id).data } : null);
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
	const toolbars = new Map<unknown, BoardToolsTarget>();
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
		frame: () => 1,
		cancelFrame: () => undefined,
		now: () => 0,
		tools: (view, target) => {
			toolbars.set(view, target);
			return () => void toolbars.delete(view);
		},
	};
	const boards = new BoardControllers(host);
	const leaves: BoardLeaf[] = [];
	const open = async <B extends Board>(b: B) => {
		const view = { getViewType: () => "canvas", file: { path: PATH }, canvas: b, containerEl: { closest: () => null }, contentEl: {}, async onUnloadFile() {}, async onLoadFile() {} };
		const leaf: BoardLeaf = { view };
		leaves.push(leaf);
		boards.sync(leaves);
		await settle();
		return { b, leaf, c: boards.forLeaf(leaf)!, toolbar: () => toolbars.get(view) };
	};
	const seed = (strokes: InkStroke[]) => {
		owners["seed.board"] = PATH;
		written.set("seed.board", { ...emptyPage("seed.board"), surface: "canvas-board", boardPaths: [PATH], strokes } as PageData);
	};
	const ink = () => store.strokes(PATH).map((s) => Math.round(s.points[0]!.y)).join(" ") || "none";
	return { store, boards, leaves, answers, hold, open, seed, ink };
}

type Pane = Awaited<ReturnType<ReturnType<typeof rig>["open"]>> & { b: Board16 };

const penAt = (x: number, y: number, t: number, buttons: number) => ({ pointerId: 8, pointerType: "pen", isPrimary: true, clientX: x + 400, clientY: y + 300, pressure: buttons ? 0.5 : 0, buttons, button: 0, timeStamp: t, tiltX: 0, tiltY: 0 });

function line(b: Board, y: number): void {
	b.fire("pointerdown", penAt(0, y, 0, 1));
	for (let i = 1; i <= 4; i++) b.fire("pointermove", penAt(i * 25, y, i * 8, 1));
	b.fire("pointerup", penAt(100, y, 40, 0));
}

function erase(b: Board, y: number): void {
	setTipMode("eraser");
	b.fire("pointerdown", penAt(50, y, 0, 1));
	b.fire("pointerup", penAt(50, y, 16, 0));
	setTipMode("nib");
}

function strokeAt(id: string, x: number, y: number): InkStroke {
	const points: InkPoint[] = [];
	for (let d = 0; d <= 100; d += 5) points.push({ x: x + d, y, pressure: 0.5, t: d });
	return { id, tool: "pen", color: "#000000", width: 2, createdAt: 1, points, bbox: computeBBox(points, 4) } as unknown as InkStroke;
}

const words = (undo: boolean, redo: boolean) => [undo ? "undo" : "", redo ? "redo" : ""].filter(Boolean).join(" ") || "none";

const arrows = (b: Board16) => words(b.undoButton!.enabled, b.redoButton!.enabled);

function lit(p: Pane): string {
	const t = p.toolbar()!;
	const now = arrows(p.b);
	expect(words(t.canUndo(), t.canRedo()), "our own toolbar's answer").toBe(now);
	return now;
}

const cardX = (b: Board) => b.nodes.get("card-1")!.x;
const ownMembers = (b: Board) => ["undo", "redo", "updateHistoryUI", "setReadonly"].filter((k) => Object.prototype.hasOwnProperty.call(b, k));

afterEach(() => {
	vi.restoreAllMocks();
	setTipMode("nib");
});

describe("Canvas's own Undo and Redo arrows light for ink (Obsidian 1.16)", () => {
	it("premise: on a board with no ink the stand-in's arrows are off, light at a card move, and ignore a press while off", () => {
		const b = new Board16();
		expect(arrows(b)).toBe("none");
		b.move(50);
		expect(arrows(b)).toBe("undo");
		b.redoButton!.press();
		expect(cardX(b)).toBe(150);
		b.undoButton!.press();
		expect([cardX(b), arrows(b)]).toEqual([100, "redo"]);
	});

	it("a pen line lights Undo; a press takes the line and lights Redo; a press there gives it back", async () => {
		const r = rig();
		const p = await r.open(new Board16());
		expect(lit(p)).toBe("none");
		line(p.b, 10);
		expect(lit(p)).toBe("undo");
		p.b.undoButton!.press();
		expect([r.ink(), lit(p)]).toEqual(["none", "redo"]);
		p.b.redoButton!.press();
		expect([r.ink(), lit(p)]).toEqual(["10", "undo"]);
	});

	it("an erase of ink from the file lights Undo, and a press gives the ink back", async () => {
		const r = rig();
		r.seed([strokeAt("one", 0, 10), strokeAt("two", 0, 50)]);
		const p = await r.open(new Board16());
		expect([r.ink(), lit(p)], "ink from the file is no step").toEqual(["10 50", "none"]);
		erase(p.b, 10);
		expect([r.ink(), lit(p)]).toEqual(["50", "undo"]);
		p.b.undoButton!.press();
		expect([r.ink(), lit(p)]).toEqual(["10 50", "redo"]);
	});

	it("Attach lights Undo, and a press unties the ink", async () => {
		const r = rig();
		r.seed([strokeAt("on", 150, 150)]);
		const p = await r.open(new Board16());
		expect(p.c.attachToCard("card-1", ["on"])).toBe(true);
		expect(lit(p)).toBe("undo");
		p.b.undoButton!.press();
		expect([r.store.cardGroups(PATH).length, lit(p)]).toEqual([0, "redo"]);
		p.b.redoButton!.press();
		expect([r.store.cardGroups(PATH).length, lit(p)]).toEqual([1, "undo"]);
	});

	it("Detach lights Undo, and a press ties the ink again", async () => {
		const r = rig();
		r.seed([strokeAt("on", 150, 150)]);
		expect((await r.open(new Board16())).c.attachToCard("card-1", ["on"])).toBe(true);
		r.boards.unmountAll();
		r.leaves.length = 0;
		await settle();
		const p = await r.open(new Board16());
		expect([r.store.cardGroups(PATH).length, lit(p)]).toEqual([1, "none"]);
		expect(p.c.detachCards(r.store.cardGroups(PATH).map((g) => g.id))).toBe(true);
		expect(lit(p)).toBe("undo");
		p.b.undoButton!.press();
		expect([r.store.cardGroups(PATH).length, lit(p)]).toEqual([1, "redo"]);
	});

	it.each<[string, (p: Pane, kind: "undo" | "redo") => void]>([
		["the keys", (p, kind) => p.b[kind]()],
		["the arrows", (p, kind) => p.b[`${kind}Button`]!.press()],
		["our toolbar", (p, kind) => p.toolbar()![kind]()],
	])("undo and redo by %s: after each one the arrows show what is left", async (_name, go) => {
		const r = rig();
		const p = await r.open(new Board16());
		line(p.b, 10);
		line(p.b, 20);
		const seen: string[] = [];
		for (const kind of ["undo", "undo", "redo", "redo"] as const) {
			go(p, kind);
			seen.push(`${r.ink()}: ${lit(p)}`);
		}
		expect(seen).toEqual(["10: undo redo", "none: redo", "10: undo redo", "10 20: undo"]);
	});

	it("a card move between two lines: each press takes one step, the newest first, and the arrow goes off when nothing is left", async () => {
		const r = rig();
		const p = await r.open(new Board16());
		line(p.b, 10);
		p.b.drag(50);
		line(p.b, 20);
		const state = () => `${r.ink()}, card ${cardX(p.b)}: ${lit(p)}`;
		const walk = (arrow: Arrow) => {
			const out: string[] = [];
			for (let i = 0; i < 4; i++) {
				arrow.press();
				out.push(state());
			}
			return out;
		};
		expect(state()).toBe("10 20, card 150: undo");
		expect(walk(p.b.undoButton!)).toEqual(["10, card 150: undo redo", "10, card 100: undo redo", "none, card 100: redo", "none, card 100: redo"]);
		expect(walk(p.b.redoButton!)).toEqual(["10, card 100: undo redo", "10, card 150: undo redo", "10 20, card 150: undo", "10 20, card 150: undo"]);
	});

	it("a line drawn after the board undid a card move: Redo is off, as on our toolbar, until the board changes again", async () => {
		const r = rig();
		const p = await r.open(new Board16());
		p.b.move(50);
		p.b.undoButton!.press();
		expect(lit(p), "premise: the move can be redone").toBe("redo");
		line(p.b, 10);
		expect(p.b.history.canRedo(), "premise: the board's own answer is still yes").toBe(true);
		expect(lit(p)).toBe("undo");
		p.b.updateHistoryUI();
		expect(lit(p), "the board drew its arrows again").toBe("undo");
		p.b.move(20);
		p.b.undoButton!.press();
		expect([r.ink(), cardX(p.b), lit(p)]).toEqual(["10", 100, "undo redo"]);
	});

	it("an image card that settles its size makes the board draw its arrows: Undo stays lit for the line", async () => {
		const r = rig();
		const p = await r.open(new Board16());
		line(p.b, 10);
		p.b.overrideHistory();
		expect(lit(p)).toBe("undo");
		p.b.undoButton!.press();
		expect([r.ink(), lit(p)]).toEqual(["none", "redo"]);
	});

	it("one board in two panes: each pane's arrows are about its own steps, after a line and a card move in the other too", async () => {
		const r = rig();
		const a = await r.open(new Board16());
		const b = await r.open(new Board16());
		line(a.b, 10);
		expect([lit(a), lit(b)]).toEqual(["undo", "none"]);
		line(b.b, 20);
		expect([lit(a), lit(b)]).toEqual(["undo", "undo"]);
		a.b.undoButton!.press();
		expect([r.ink(), lit(a), lit(b)]).toEqual(["20", "redo", "undo"]);
		b.b.move(50);
		a.b.setData(b.b.getData());
		expect([lit(a), lit(b)], "the card change drops a's ink redo").toEqual(["undo", "undo"]);
		a.b.undoButton!.press();
		expect([r.ink(), cardX(a.b), lit(a)]).toEqual(["20", 100, "redo"]);
	});
});

describe("Canvas's own arrows are left to Obsidian (1.16)", () => {
	it("a board set to Read-only: the arrows show the board's own steps; with Read-only off again they show the ink's too", async () => {
		const r = rig();
		const p = await r.open(new Board16());
		line(p.b, 10);
		expect(arrows(p.b)).toBe("undo");
		p.b.setReadonly(true);
		expect([p.b.readonly, arrows(p.b)]).toEqual([true, "none"]);
		line(p.b, 20);
		expect(arrows(p.b), "a line on the read-only board").toBe("none");
		p.b.pushHistory(p.b.getData());
		expect(arrows(p.b), "the board's own step").toBe("undo");
		p.b.undo();
		expect(arrows(p.b)).toBe("redo");
		p.b.setReadonly(false);
		expect(arrows(p.b)).toBe("undo redo");
	});

	it("a board whose ink is locked, from its opening or while it is open: nothing of the board is wrapped", async () => {
		const r = rig();
		r.seed([strokeAt("one", 0, 10)]);
		r.answers.set("seed.board", { data: emptyPage("seed.board"), damaged: true });
		const p = await r.open(new Board16());
		expect(r.store.locked(PATH), "premise").toBe(true);
		line(p.b, 20);
		expect([ownMembers(p.b), arrows(p.b)]).toEqual([[], "none"]);
		p.b.move(50);
		expect(arrows(p.b)).toBe("undo");

		const r2 = rig();
		const q = await r2.open(new Board16());
		line(q.b, 10);
		expect(arrows(q.b)).toBe("undo");
		q.c.locked(PATH);
		expect([ownMembers(q.b), arrows(q.b)]).toEqual([[], "none"]);
	});

	it("while the board's ink file is read nothing is wrapped; a line drawn meanwhile lights Undo once the read lands", async () => {
		const r = rig();
		r.seed([strokeAt("one", 0, 10)]);
		let land!: () => void;
		r.hold.wait = new Promise<void>((done) => (land = done));
		const p = await r.open(new Board16());
		line(p.b, 20);
		expect([ownMembers(p.b), arrows(p.b)]).toEqual([[], "none"]);
		land();
		await settle();
		expect([r.ink(), lit(p)]).toEqual(["10 20", "undo"]);
		p.b.undoButton!.press();
		expect(r.ink()).toBe("10");
	});

	it("the pane closes, or the plugin goes off: the board draws its own arrows once and keeps nothing of ours; on again, one press is one step", async () => {
		const r = rig();
		const p = await r.open(new Board16());
		line(p.b, 10);
		expect(ownMembers(p.b)).toEqual(["undo", "redo", "updateHistoryUI", "setReadonly"]);
		const drawn = p.b.drawn;
		r.boards.unmountAll();
		expect([ownMembers(p.b), arrows(p.b), p.b.drawn - drawn]).toEqual([[], "none", 1]);
		p.b.move(50);
		expect([arrows(p.b), p.b.drawn - drawn], "the board's own again").toEqual(["undo", 2]);
		r.boards.sync(r.leaves);
		await settle();
		const again: Pane = { ...p, c: r.boards.forLeaf(p.leaf)! };
		expect(lit(again)).toBe("undo");
		line(p.b, 20);
		line(p.b, 30);
		p.b.undoButton!.press();
		expect([cardX(p.b), lit(again), r.ink().split(" ").includes("30")]).toEqual([150, "undo redo", false]);
		p.b.undoButton!.press();
		p.b.undoButton!.press();
		expect([cardX(p.b), lit(again)]).toEqual([100, "redo"]);
	});

	it("a board whose arrows go while it is open: a line, an undo and the close go on, and the store lets the board go", async () => {
		const r = rig();
		const p = await r.open(new Board16());
		const close = vi.spyOn(r.store, "close");
		p.b.undoButton = null;
		p.b.redoButton = null;
		line(p.b, 10);
		p.b.undo();
		expect(r.ink()).toBe("none");
		r.boards.unmountAll();
		expect(close).toHaveBeenCalledWith(PATH);
		expect(ownMembers(p.b)).toEqual([]);
	});
});

describe("a board without the 1.16 arrows is as it was", () => {
	it("1.15: only undo() and redo() are wrapped, and nothing makes the board draw its arrows", async () => {
		const r = rig();
		const p = await r.open(new Board15());
		const drawn = p.b.drawn;
		expect(ownMembers(p.b)).toEqual(["undo", "redo"]);
		line(p.b, 10);
		line(p.b, 20);
		p.b.undoBtnEl.press();
		expect(r.ink(), "a faded arrow still undoes").toBe("10");
		p.b.setReadonly(true);
		r.boards.unmountAll();
		expect([p.b.drawn - drawn, p.b.undoBtnEl.faded, p.b.redoBtnEl.faded]).toEqual([0, true, true]);
		expect(ownMembers(p.b)).toEqual([]);
	});

	it.each<[string, (b: Board16) => void]>([
		["undoButton", (b) => Object.assign(b, { undoButton: undefined })],
		["redoButton", (b) => Object.assign(b, { redoButton: undefined })],
		["the buttons' setEnabled", (b) => Object.assign(b, { redoButton: { enabled: false } })],
		["updateHistoryUI", (b) => Object.assign(b, { updateHistoryUI: undefined })],
	])("%s gone or renamed: the arrows are left alone, and ink undoes by key", async (_name, change) => {
		const r = rig();
		const b = new Board16();
		change(b);
		const was = { ...b };
		const p = await r.open(b);
		expect([b.undoButton, b.redoButton, Object.keys(b).filter((k) => !(k in was))]).toEqual([was.undoButton, was.redoButton, ["undo", "redo"]]);
		line(b, 10);
		expect(b.undoButton?.enabled ?? false).toBe(false);
		p.b.undo();
		expect(r.ink()).toBe("none");
		r.boards.unmountAll();
		expect(Object.keys(b).filter((k) => !(k in was))).toEqual([]);
	});
});
