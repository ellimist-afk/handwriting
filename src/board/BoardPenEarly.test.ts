import { createHash } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("../inline/MobileTools", async (importOriginal) => {
	const actual = (await importOriginal()) as Record<string, unknown>;
	class MobileTools {
		setCorner(): void {}
		refresh(): void {}
		stale(): boolean {
			return false;
		}
		destroy(): void {}
	}
	return { ...actual, MobileTools };
});

import HandwritingPlugin from "../main";
import { ListingAdapter } from "../../test/recover/findHarness";
import { installFakeWindow } from "../../test/routerHarness";
import type { PenStyle } from "../ink/PenStyle";
import { computeBBox, type InkPoint, type InkStroke } from "../ink/Stroke";
import { cardAttachmentData } from "../inline/InkAttachments";
import { repaintSurfaces } from "../inline/InkOverlayToolState";
import { setTipMode } from "../inline/TipMode";
import { emptyPage, parsePage, serializePage, type PageData } from "../model/PageData";
import { PageStore } from "../persistence/PageStore";
import { findInkOffPage } from "../recover/FindInk";
import type { BoardDeleted } from "../settings/SettingsModel";
import { BoardBand, type BandCanvas } from "./BoardBand";
import { type BoardControllerHost, BoardControllers, type BoardToolsTarget } from "./BoardController";
import type { BoardHead, BoardWet } from "./BoardInkPath";
import { BoardStore, boardTrashHolds, boardTrashPaths, type BoardRead, type BoardStoreHost } from "./BoardStore";

const RECT = { left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600 };

interface CanvasSpy {
	requestSave: number;
	pushHistory: number;
	setData: number;
	importData: number;
}

function fakeBoard() {
	const spy: CanvasSpy = { requestSave: 0, pushHistory: 0, setData: 0, importData: 0 };
	const listeners = new Map<string, Set<(e: Event) => void>>();
	const inside = { card: true };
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
			getBoundingClientRect: () => RECT,
			appendChild: <T>(c: T) => c,
			addEventListener: (t: string, fn: (e: Event) => void) => {
				if (!listeners.has(t)) listeners.set(t, new Set());
				listeners.get(t)?.add(fn);
			},
			removeEventListener: (t: string, fn: (e: Event) => void) => void listeners.get(t)?.delete(fn),
			setPointerCapture: () => undefined,
			contains: (n: unknown) => n === inside || n === board.wrapperEl,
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
		data: {},
	};
	const fire = (type: string, fields: object): boolean => {
		const e = new Event(type, { cancelable: true });
		for (const [k, v] of Object.entries(fields)) Object.defineProperty(e, k, { value: v });
		for (const fn of [...(listeners.get(type) ?? [])]) fn(e);
		return !e.defaultPrevented;
	};
	const listening = () => [...listeners.values()].reduce((n, s) => n + s.size, 0);
	return { board, spy, fire, listening };
}

type FakeBoard = ReturnType<typeof fakeBoard>;

function fakeView(path: string, fb: FakeBoard) {
	return {
		getViewType: () => "canvas",
		file: { path } as { path: string },
		canvas: fb.board,
		containerEl: { closest: () => null },
		contentEl: {},
		async onUnloadFile(_file: unknown) {},
		async onLoadFile(_file: { path: string }) {},
	};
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

function strokeAt(id: string, x: number, y: number): InkStroke {
	const points: InkPoint[] = [{ x, y, pressure: 0.5, t: 0 }, { x: x + 10, y: y + 5, pressure: 0.5, t: 8 }];
	return { id, tool: "pen", color: "#000000", width: 2, createdAt: 1, points, bbox: computeBBox(points, 4) } as unknown as InkStroke;
}

function seedPage(id: string, path: string): PageData {
	return { ...emptyPage(id), surface: "canvas-board", boardPaths: [path], strokes: [strokeAt(`${id}-s0`, 0, 0)] } as PageData;
}

function rig(more: (readOut: () => Promise<void>) => Partial<BoardStoreHost> = () => ({})) {
	const owners: Record<string, string> = {};
	const saved: Record<string, string> = {};
	let ownerSaves = 0;
	const queued = new Map<string, PageData>();
	const written = new Map<string, PageData>();
	const hold: { read: Promise<void> | null; save: Promise<void> | null } = { read: null, save: null };
	const answers = new Map<string, BoardRead>();
	const fails = new Set<string>();
	const eraser = { whole: true };
	const notices: string[] = [];
	const frames = new Map<number, () => void>();
	let frameId = 0;
	const layers = { live: 0 };
	let tools: BoardToolsTarget | null = null;
	let n = 0;
	const storeHost: BoardStoreHost = {
		owners: () => owners,
		saveOwners: () => {
			ownerSaves++;
			for (const id of Object.keys(saved)) delete saved[id];
			Object.assign(saved, owners);
		},
		newId: () => `id${++n}.board`,
		load: async (id) => {
			if (hold.read) await hold.read;
			if (fails.has(id)) throw new Error("the ink file could not be read");
			const answer = answers.get(id);
			if (answer) return answer;
			const data = written.get(id);
			return data ? { data } : null;
		},
		schedule: (id, page) => void queued.set(id, page),
		saveNow: async (id, page) => {
			if (hold.save) await hold.save;
			written.set(id, page);
			queued.delete(id);
		},
		landed: () => true,
		remove: async () => true,
		exists: () => true,
		setTimer: () => 0,
		clearTimer: () => undefined,
		notice: (m) => void notices.push(String(m)),
		now: () => 0,
		...more(async () => {
			if (hold.read) await hold.read;
		}),
	};
	const store = new BoardStore(storeHost);
	const host: BoardControllerHost = {
		store,
		dpr: () => 1,
		makeLayer: () => {
			layers.live++;
			return { style: {} as CSSStyleDeclaration, appendChild: <T>(c: T) => c, remove: () => void layers.live-- };
		},
		makeCanvas: () => bandCanvas(),
		wet: () => wet(),
		head: () => head(),
		nib: () => ({ tool: "pen", color: "#112233", width: 2 }),
		style: (nib) => ({ color: nib.color, baseWidth: nib.width, minWidthFactor: 0.5 }) as PenStyle,
		eraserRadiusPx: () => 10,
		eraseWholeStrokes: () => eraser.whole,
		palm: () => ({ penStrokeStarted: () => undefined, penStrokeEnded: () => undefined, penHoverSeen: () => undefined, blocksNewTouch: () => false }),
		keys: () => ({ activateBoard: () => undefined, focusedEditor: () => null }),
		frame: (fn) => {
			frames.set(++frameId, fn);
			return frameId;
		},
		cancelFrame: (id) => void frames.delete(id),
		now: () => 0,
		tools: (_view, target) => {
			tools = target;
			return () => undefined;
		},
	} as BoardControllerHost;
	const boards = new BoardControllers(host);
	const seed = (id: string, path: string) => {
		owners[id] = saved[id] = path;
		written.set(id, seedPage(id, path));
	};
	const holding = (what: "read" | "save") => (): (() => void) => {
		let land = (): void => undefined;
		hold[what] = new Promise<void>((go) => (land = go));
		return () => {
			hold[what] = null;
			land();
		};
	};
	const dispatch = () => {
		for (const [id, page] of queued) written.set(id, page);
		queued.clear();
	};
	const holdReads = holding("read");
	const holdSaves = holding("save");
	const runFrame = () => {
		const due = [...frames.entries()];
		frames.clear();
		for (const [, fn] of due) fn();
	};
	const at = (x: number, y: number, t: number) => ({ pointerId: 1, pointerType: "pen", isPrimary: true, clientX: x, clientY: y, pressure: 0.5, buttons: 1, button: 0, timeStamp: t, tiltX: 0, tiltY: 0 });
	const line = (fb: FakeBoard, x0: number, y0: number, x1: number, y1: number, t0 = 0): boolean[] => {
		const out = [fb.fire("pointerdown", at(x0, y0, t0))];
		for (let i = 1; i <= 8; i++) out.push(fb.fire("pointermove", at(x0 + ((x1 - x0) * i) / 8, y0 + ((y1 - y0) * i) / 8, t0 + i * 8)));
		out.push(fb.fire("pointerup", { ...at(x1, y1, t0 + 80), buttons: 0 }));
		return out;
	};
	return { store, boards, owners, saved, ownerSaves: () => ownerSaves, queued, written, answers, fails, eraser, notices, layers, seed, dispatch, holdReads, holdSaves, runFrame, at, line, tools: () => tools };
}

declare function setImmediate(done: (value: unknown) => void): unknown;

const settle = async () => {
	for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r));
};

const sha256 = (text: string): string => createHash("sha256").update(new TextEncoder().encode(text)).digest("hex");

afterEach(() => vi.restoreAllMocks());

describe("a pen on a board whose ink file is still being read", () => {
	it("1 (red at base): the pen line is taken for ink, not handed to Canvas, and joins the read once it lands", async () => {
		const r = rig();
		r.seed("seed.board", "a.canvas");
		const land = r.holdReads();
		const fb = fakeBoard();
		r.boards.sync([{ view: fakeView("a.canvas", fb) }]);
		await settle();
		const passed = r.line(fb, 200, 200, 400, 300);
		land();
		await settle();
		expect(passed[0], "the pen down went on to Canvas untaken (a card drag, a pan or a selection box)").toBe(false);
		expect(passed.filter(Boolean).length, "pen events that went on to Canvas").toBe(0);
		expect(r.store.strokes("a.canvas").length, "the line drawn while the file was read is not on the board").toBe(2);
		expect(r.queued.get("seed.board")?.strokes.length, "the joined ink is not on its way to the board's own file").toBe(2);
		expect(r.notices, "the wait showed words").toEqual([]);
		expect(fb.spy, "the read window changed the .canvas file").toEqual({ requestSave: 0, pushHistory: 0, setData: 0, importData: 0 });
		r.boards.unmountAll();
	});

	it("2 (red at base): the switch road: a tab switched from one board to another takes the pen while the new board is read", async () => {
		const r = rig();
		r.seed("a.board", "a.canvas");
		r.seed("b.board", "b.canvas");
		const fb = fakeBoard();
		const view = fakeView("a.canvas", fb);
		r.boards.sync([{ view }]);
		await settle();
		expect(r.store.strokes("a.canvas").length, "premise: board a is open with its ink").toBe(1);
		const land = r.holdReads();
		await switchTo(view, "b.canvas");
		r.boards.sync([{ view }]);
		await settle();
		const passed = r.line(fb, 200, 200, 400, 300);
		land();
		await settle();
		expect(passed.filter(Boolean).length, "pen events on the new board that went on to Canvas").toBe(0);
		expect(r.store.strokes("b.canvas").length, "the line drawn while board b was read is not on it").toBe(2);
		expect(r.written.get("a.board")?.strokes.length, "board a's file changed").toBe(1);
		r.boards.unmountAll();
	});

	it("3 (red at base): a stroke in contact as the read lands is kept whole, as one stroke, and its late mouse events stay off Canvas", async () => {
		const r = rig();
		r.seed("seed.board", "a.canvas");
		const land = r.holdReads();
		const fb = fakeBoard();
		r.boards.sync([{ view: fakeView("a.canvas", fb) }]);
		await settle();
		const passed = [fb.fire("pointerdown", r.at(200, 200, 0))];
		for (let i = 1; i <= 4; i++) passed.push(fb.fire("pointermove", r.at(200 + 25 * i, 200, i * 8)));
		land();
		await settle();
		for (let i = 5; i <= 8; i++) passed.push(fb.fire("pointermove", r.at(200 + 25 * i, 200, i * 8)));
		passed.push(fb.fire("pointerup", { ...r.at(400, 200, 80), buttons: 0 }));
		await settle();
		passed.push(fb.fire("mouseup", { button: 0, buttons: 0 }), fb.fire("click", { button: 0, buttons: 0 }));
		r.runFrame();
		expect(passed.filter(Boolean).length, "pen events, or the contact's own mouseup and click, that went on to Canvas").toBe(0);
		const strokes = r.store.strokes("a.canvas");
		expect(strokes.length, "the board does not hold its stroke and the one drawn across the read's end").toBe(2);
		const xs = strokes[1]!.points.map((p) => p.x);
		expect(Math.min(...xs), "the stroke lost the part drawn before the read landed").toBeLessThanOrEqual(-175);
		expect(Math.max(...xs), "the stroke lost the part drawn after the read landed").toBeGreaterThan(-100);
		r.boards.unmountAll();
	});

	it("4 (red at base): the board left before its read lands keeps the line drawn meanwhile, at a switch (two syncs) and at a close", async () => {
		const r = rig();
		r.seed("a.board", "a.canvas");
		r.seed("c.board", "c.canvas");
		const land = r.holdReads();
		const fb = fakeBoard();
		const view = fakeView("a.canvas", fb);
		r.boards.sync([{ view }]);
		await settle();
		const passedA = r.line(fb, 200, 200, 400, 300);
		await switchTo(view, "b.canvas");
		r.boards.sync([{ view }]);
		const fc = fakeBoard();
		r.boards.sync([{ view }, { view: fakeView("c.canvas", fc) }]);
		await settle();
		const passedB = r.line(fb, 200, 200, 400, 300);
		const passedC = r.line(fc, 200, 200, 400, 300);
		r.boards.sync([{ view }]);
		land();
		await settle();
		expect([...passedA, ...passedC].filter(Boolean).length, "pen events that went on to Canvas").toBe(0);
		expect(passedB.filter(Boolean).length, "pen events on board b that went on to Canvas while board a's read was still out").toBe(0);
		expect(r.store.strokes("b.canvas").length, "the line drawn on board b is not on it, alone").toBe(1);
		expect(r.written.get("a.board")?.strokes.length, "the line drawn on board a before a switch away lost").toBe(2);
		expect(r.written.get("c.board")?.strokes.length, "the line drawn on board c before its pane closed lost").toBe(2);
		expect(r.store.strokes("c.canvas").length, "the closed board's copy is still held").toBe(0);
		r.boards.unmountAll();
		expect([fb.listening(), fc.listening()], "a pen router was left on a board's frame after every pane closed").toEqual([0, 0]);
	});

	it("5 (red at base): the line drawn during the read is one undo step after it lands", async () => {
		const r = rig();
		r.seed("seed.board", "a.canvas");
		const land = r.holdReads();
		const fb = fakeBoard();
		r.boards.sync([{ view: fakeView("a.canvas", fb) }]);
		await settle();
		r.line(fb, 200, 200, 400, 300);
		land();
		await settle();
		const tools = r.tools();
		expect(tools?.canUndo(), "the line drawn during the read cannot be undone").toBe(true);
		tools?.undo();
		expect(r.store.strokes("a.canvas").map((s) => s.id), "undo did not take the line off and leave the read's stroke").toEqual(["seed.board-s0"]);
		tools?.redo();
		expect(r.store.strokes("a.canvas").length, "redo did not put the line back").toBe(2);
		r.boards.unmountAll();
	});

	it("6 (control): the same pen line after the read has landed is taken for ink and kept", async () => {
		const r = rig();
		r.seed("seed.board", "a.canvas");
		const fb = fakeBoard();
		r.boards.sync([{ view: fakeView("a.canvas", fb) }]);
		await settle();
		const passed = r.line(fb, 200, 200, 400, 300);
		expect(passed.filter(Boolean).length, "pen events that went on to Canvas").toBe(0);
		expect(r.store.strokes("a.canvas").length).toBe(2);
		r.boards.unmountAll();
	});

	it("7 (control): a stroke after the read lands is written byte for byte as at base", async () => {
		vi.spyOn(Date, "now").mockReturnValue(1_766_000_000_000);
		let uuid = 0;
		vi.spyOn(globalThis.crypto, "randomUUID").mockImplementation(() => `00000000-0000-4000-8000-${String(++uuid).padStart(12, "0")}` as `${string}-${string}-${string}-${string}-${string}`);
		const r = rig();
		r.seed("seed.board", "a.canvas");
		const fb = fakeBoard();
		r.boards.sync([{ view: fakeView("a.canvas", fb) }]);
		await settle();
		const passed = r.line(fb, 200, 200, 400, 300, 1000);
		const scheduled = serializePage(r.queued.get("seed.board")!);
		r.boards.sync([]);
		await settle();
		const saved = serializePage(r.written.get("seed.board")!);
		expect(passed, "pen events that went on to Canvas").toEqual(Array(10).fill(false));
		expect({ scheduled: sha256(scheduled), saved: sha256(saved), layers: r.layers.live }).toEqual({
			scheduled: "de8cfdf43ddd9886ede42ea2e3bc6ad26df47221ba439d484f0ac141e5309ebd",
			saved: "de8cfdf43ddd9886ede42ea2e3bc6ad26df47221ba439d484f0ac141e5309ebd",
			layers: 0,
		});
	});

	it("8 (red at base: the line was lost): a board whose read comes back damaged takes no pen after it lands and its own file is not written; the line drawn during the read goes to a file of its own", async () => {
		const r = rig();
		r.seed("seed.board", "a.canvas");
		r.answers.set("seed.board", { data: seedPage("seed.board", "a.canvas"), damaged: true });
		const land = r.holdReads();
		const fb = fakeBoard();
		r.boards.sync([{ view: fakeView("a.canvas", fb) }]);
		await settle();
		r.line(fb, 200, 200, 400, 300);
		land();
		await settle();
		const after = r.line(fb, 200, 400, 400, 500, 200);
		expect(after.every(Boolean), "a locked board took the pen after its read").toBe(true);
		expect([...r.queued].map(([id, page]) => [id, page.strokes.length]), "a locked board's writes: the line drawn during the read, and nothing else").toEqual([["id1.board", 1]]);
		expect(r.layers.live, "board layers left on screen (one is the board's own band)").toBe(1);
		r.boards.unmountAll();
		await settle();
		expect(r.written.get("seed.board")?.strokes.length, "the damaged board's file was written").toBe(1);
	});

	it("9 (red at base): a pen line drawn while the board being left is still written is taken for ink, and is in that board's file before the next board loads", async () => {
		const r = rig();
		r.seed("a.board", "a.canvas");
		const fb = fakeBoard();
		const view = fakeView("a.canvas", fb);
		r.boards.sync([{ view }]);
		await settle();
		r.line(fb, 200, 100, 400, 200);
		const land = r.holdSaves();
		const switching = switchTo(view, "b.canvas");
		await settle();
		expect(view.file.path, "premise: board a's write is out, so the view still shows it").toBe("a.canvas");
		const passed = r.line(fb, 200, 200, 400, 300, 200);
		land();
		await switching;
		expect(passed.filter(Boolean).length, "pen events that went on to Canvas while the board's ink was written").toBe(0);
		expect(r.written.get("a.board")?.strokes.length, "the line drawn during the write is not in board a's file").toBe(3);
		r.boards.sync([{ view }]);
		await settle();
		expect(r.store.strokes("b.canvas").length, "board a's ink came along to board b").toBe(0);
		r.boards.unmountAll();
		expect(fb.listening(), "a pen router was left on the frame").toBe(0);
	});

	it("10 (red at base): away to another board and back while the read is still out: both lines are on the board, and its copy is let go at the close", async () => {
		const r = rig();
		r.seed("a.board", "a.canvas");
		const land = r.holdReads();
		const fb = fakeBoard();
		const view = fakeView("a.canvas", fb);
		r.boards.sync([{ view }]);
		await settle();
		const passed = r.line(fb, 200, 100, 400, 200);
		for (const path of ["b.canvas", "a.canvas"]) {
			await switchTo(view, path);
			r.boards.sync([{ view }]);
			await settle();
		}
		passed.push(...r.line(fb, 200, 200, 400, 300, 200));
		land();
		await settle();
		expect(passed.filter(Boolean).length, "pen events that went on to Canvas").toBe(0);
		expect(r.store.strokes("a.canvas").length, "the board does not hold its stroke and both lines").toBe(3);
		r.boards.unmountAll();
		await settle();
		expect(r.written.get("a.board")?.strokes.length, "the board's file does not hold its stroke and both lines").toBe(3);
		expect(r.store.strokes("a.canvas").length, "the closed board's copy is still held").toBe(0);
	});

	it("11 (red at base): a board renamed after its pane closed, its read still out: the line drawn meanwhile is in its file", async () => {
		const r = rig();
		r.seed("a.board", "a.canvas");
		const land = r.holdReads();
		const fb = fakeBoard();
		r.boards.sync([{ view: fakeView("a.canvas", fb) }]);
		await settle();
		r.line(fb, 200, 200, 400, 300);
		r.boards.sync([]);
		r.store.renamed("a.canvas", "z.canvas");
		land();
		await settle();
		expect(r.written.get("a.board")?.strokes.length, "the line drawn during the read is not in the renamed board's file").toBe(2);
		expect(r.owners, "the rename's claim, and no other").toEqual({ "a.board": "z.canvas" });
		expect(r.store.strokes("z.canvas").length, "the closed board's copy is still held").toBe(0);
	});

	it("12 (red with the unload wrapped only after the read): switched away while the read is out, a pen line on the new board before the plugin hears of it is not saved to the old one", async () => {
		const r = rig();
		r.seed("a.board", "a.canvas");
		r.seed("b.board", "b.canvas");
		const land = r.holdReads();
		const fb = fakeBoard();
		const view = fakeView("a.canvas", fb);
		const leaf = { view };
		r.boards.sync([leaf]);
		await settle();
		await switchTo(view, "b.canvas");
		expect(view.file.path, "premise: the view shows board b, and no sync has come yet").toBe("b.canvas");
		r.line(fb, 200, 200, 400, 300);
		r.boards.sync([leaf]);
		await settle();
		land();
		await settle();
		r.boards.unmountAll();
		await settle();
		expect(r.written.get("a.board")?.strokes.length, "a line drawn on board b was saved into board a's file").toBe(1);
	});
});

describe("ink drawn while a board's ink is read is in a file before the app can go", () => {
	let undoWindow: () => void = () => undefined;
	beforeAll(() => {
		undoWindow = installFakeWindow();
	});
	afterAll(() => undoWindow());
	afterEach(() => setTipMode("nib"));

	type Rig = ReturnType<typeof rig>;
	type Call = (...a: unknown[]) => unknown;
	interface Left {
		files: Map<string, PageData>;
		owners: Record<string, string>;
	}

	const ids = (strokes: readonly InkStroke[]): string[] => strokes.map((s) => s.id);
	const drawnIn = (page: PageData | undefined): string[] => ids(page?.strokes ?? []).filter((id) => !id.endsWith("-s0"));
	const drawnFiles = (left: Left): Record<string, { strokes: number; claimedBy: string }> =>
		Object.fromEntries([...left.files].filter(([, page]) => drawnIn(page).length > 0).map(([id, page]) => [id, { strokes: drawnIn(page).length, claimedBy: left.owners[id] ?? "no board" }]));

	function goes(r: Rig, how: "hide" | "quit"): Left {
		const plugin = Object.assign(Object.create(HandwritingPlugin.prototype) as Record<string, unknown>, {
			store: { flushDispatch: r.dispatch, hasAnyQueuedWrite: () => r.queued.size > 0 },
			flushSettings: async () => undefined,
			pdfStore: { settle: async () => undefined, parkedInk: () => false },
			boards: r.boards,
			boardStore: r.store,
		});
		if (how === "hide") (plugin.flushOnHide as Call).call(plugin);
		else (plugin.flushOnQuit as Call).call(plugin, { add: () => undefined });
		return { files: new Map(r.written), owners: { ...r.saved } };
	}

	async function nextStart(left: Left, path = "a.canvas"): Promise<string[]> {
		const files = new Map(left.files);
		const owners = { ...left.owners };
		let n = 0;
		const store = new BoardStore({
			owners: () => owners,
			saveOwners: () => undefined,
			newId: () => `next${++n}.board`,
			load: async (id) => (files.has(id) ? { data: files.get(id)! } : null),
			schedule: (id, page) => void files.set(id, page),
			saveNow: async (id, page) => void files.set(id, page),
			landed: () => true,
			remove: async (id) => files.delete(id),
			exists: () => true,
			setTimer: () => 0,
			clearTimer: () => undefined,
			notice: () => undefined,
			now: () => 0,
		});
		await store.open(path);
		return ids(store.strokes(path)).sort();
	}

	function seedClash(r: Rig): void {
		for (const [id, x] of [["a.board", 0], ["b.board", 50]] as const) {
			r.seed(id, "a.canvas");
			const tie = cardAttachmentData({ v: 2, id: "tie", strokeIds: [`${id}-s0`], target: { kind: "card", card: "card1" }, ref: { x, y: 0 } });
			r.written.set(id, { ...seedPage(id, "a.canvas"), attachments: [tie] });
		}
	}

	async function reading(r: Rig) {
		const land = r.holdReads();
		const fb = fakeBoard();
		const leaf = { view: fakeView("a.canvas", fb) };
		r.boards.sync([leaf]);
		await settle();
		const landed = async (): Promise<void> => {
			land();
			await settle();
		};
		return { fb, leaf, land: landed };
	}

	const draw = (r: Rig, fb: FakeBoard, n = 0) => r.line(fb, 100, 100 + 40 * n, 300, 100 + 40 * n, 1000 * n);
	const drawUnlifted = (r: Rig, fb: FakeBoard) => {
		fb.fire("pointerdown", r.at(100, 100, 0));
		for (let i = 1; i <= 6; i++) fb.fire("pointermove", r.at(100 + 25 * i, 100, i * 8));
	};
	const erase = (r: Rig, fb: FakeBoard, n = 0) => {
		setTipMode("eraser");
		r.line(fb, 100, 100 + 40 * n, 300, 100 + 40 * n, 1000 * n + 500);
		setTipMode("nib");
	};

	const ONE_LINE = { "id1.board": { strokes: 1, claimedBy: "a.canvas" } };
	const LANDED_SHA = "18c9ed74c923505f1a0ecb1d0a9365128e71fba83907ef3f1e130df539831001";

	it("13 (red at base): the read locks the board, two of its files giving one card record two places: the line is in one file, and stays on the screen", async () => {
		const redraws = vi.spyOn(BoardBand.prototype, "redraw");
		const r = rig();
		seedClash(r);
		const before = [...r.written].map(([id, page]) => [id, serializePage(page)]);
		const { fb, land } = await reading(r);
		draw(r, fb);
		await land();
		expect(r.store.locked("a.canvas"), "premise: the read locked the board").toBe(true);
		const shown = (): string[] => ids(redraws.mock.calls.at(-1)![0]).sort();
		const atLock = shown();
		for (const paint of [...repaintSurfaces]) paint();
		const painted = shown();
		const left = goes(r, "quit");
		expect(drawnFiles(left), "the files that hold the line").toEqual(ONE_LINE);
		const all = ["a.board-s0", "b.board-s0", ...drawnIn(left.files.get("id1.board"))].sort();
		expect({ atLock, painted }, "the locked board's screen, at the lock and drawn again").toEqual({ atLock: all, painted: all });
		expect([...left.files].filter(([id]) => id !== "id1.board").map(([id, page]) => [id, serializePage(page)]), "the board's own files").toEqual(before);
		expect(r.notices.length, "the lock's notice, once").toBe(1);
		expect(await nextStart(left), "the board at the next start").toEqual(all);
		r.boards.unmountAll();
	});

	for (const lifted of [true, false]) {
		it(`14 (red at base): the read throws, the pen ${lifted ? "already lifted" : "still down"}: the line is in one file, and on the board at a start whose read is sound`, async () => {
			vi.spyOn(console, "error").mockImplementation(() => undefined);
			const r = rig();
			r.seed("a.board", "a.canvas");
			r.fails.add("a.board");
			const { fb, land } = await reading(r);
			if (lifted) draw(r, fb);
			else drawUnlifted(r, fb);
			await land();
			expect(console.error, "premise: the read threw").toHaveBeenCalled();
			const left = goes(r, "quit");
			expect(drawnFiles(left), "the files that hold the line").toEqual(ONE_LINE);
			expect(await nextStart(left), "the board at the next start").toEqual(["a.board-s0", ...drawnIn(left.files.get("id1.board"))].sort());
			r.boards.unmountAll();
		});
	}

	for (const end of ["locks the board", "throws"] as const) {
		it(`15 (red at base): the pane closes during the read, and the read then ${end}: the line is in one file`, async () => {
			vi.spyOn(console, "error").mockImplementation(() => undefined);
			const r = rig();
			if (end === "throws") {
				r.seed("a.board", "a.canvas");
				r.fails.add("a.board");
			} else seedClash(r);
			const { fb, land } = await reading(r);
			draw(r, fb);
			r.boards.sync([]);
			await land();
			const left = goes(r, "quit");
			expect(drawnFiles(left), "the files that hold the line").toEqual(ONE_LINE);
			expect(r.store.strokes("a.canvas").length, "the closed board's copy is still held").toBe(0);
		});
	}

	for (const how of ["hide", "quit"] as const) {
		for (const pen of ["lifted", "still down", "lifted and the pane closed"] as const) {
			it(`${how === "hide" ? 16 : 17} (red at base): the app ${how === "hide" ? "is hidden" : "quits"} during the read, the pen ${pen}: the line is in one file as the call returns, and on the board at the next start`, async () => {
				const r = rig();
				r.seed("a.board", "a.canvas");
				const { fb, land } = await reading(r);
				if (pen === "still down") drawUnlifted(r, fb);
				else draw(r, fb);
				if (pen === "lifted and the pane closed") r.boards.sync([]);
				const left = goes(r, how);
				expect(drawnFiles(left), "the files that hold the line").toEqual(ONE_LINE);
				expect(await nextStart(left), "the board at the next start").toEqual(["a.board-s0", ...drawnIn(left.files.get("id1.board"))].sort());
				await land();
				r.boards.unmountAll();
			});
		}
	}

	it("18 (control): with no hide, a read that lands well writes the board's file byte for byte as before, and no second file", async () => {
		vi.spyOn(Date, "now").mockReturnValue(1_766_000_000_000);
		let uuid = 0;
		vi.spyOn(globalThis.crypto, "randomUUID").mockImplementation(() => `00000000-0000-4000-8000-${String(++uuid).padStart(12, "0")}` as `${string}-${string}-${string}-${string}-${string}`);
		const r = rig();
		r.seed("a.board", "a.canvas");
		const { fb, land } = await reading(r);
		draw(r, fb);
		draw(r, fb, 1);
		erase(r, fb, 1);
		expect(r.queued.size, "written before the read landed").toBe(0);
		await land();
		const scheduled = serializePage(r.queued.get("a.board")!);
		r.boards.sync([]);
		await settle();
		const left = goes(r, "quit");
		expect({ files: [...left.files.keys()], owners: left.owners, saves: r.ownerSaves() }, "the files, the claims, and how often the claims were saved").toEqual({ files: ["a.board"], owners: { "a.board": "a.canvas" }, saves: 0 });
		expect({ scheduled: sha256(scheduled), saved: sha256(serializePage(left.files.get("a.board")!)) }).toEqual({ scheduled: LANDED_SHA, saved: LANDED_SHA });
	});

	it("19: later strokes of the same read go in the same file at the next hide, all of them, and a line alone does not write it", async () => {
		const r = rig();
		r.seed("a.board", "a.canvas");
		const { fb, land } = await reading(r);
		draw(r, fb);
		draw(r, fb, 1);
		goes(r, "hide");
		draw(r, fb, 2);
		expect(r.queued.size, "writes queued by the third line").toBe(0);
		const left = goes(r, "hide");
		expect(drawnFiles(left)).toEqual({ "id1.board": { strokes: 3, claimedBy: "a.canvas" } });
		await land();
		r.boards.unmountAll();
	});

	for (const then of ["left alone", "erased", "undone"] as const) {
		it(`20: hidden during the read, which then lands well; the line, ${then} on the open board, is ${then === "left alone" ? "there once" : "not back"} at the next start`, async () => {
			const r = rig();
			r.seed("a.board", "a.canvas");
			const { fb, land } = await reading(r);
			draw(r, fb);
			const line = drawnIn(goes(r, "hide").files.get("id1.board"));
			await land();
			expect(ids(r.store.strokes("a.canvas")), "the open board").toEqual(["a.board-s0", ...line]);
			if (then === "erased") erase(r, fb);
			else if (then === "undone") r.tools()!.undo();
			const shown = ["a.board-s0", ...(then === "left alone" ? line : [])];
			expect(ids(r.store.strokes("a.canvas")), "the open board as the app goes").toEqual(shown);
			expect(await nextStart(goes(r, "quit")), "the board at the next start").toEqual([...shown].sort());
			r.boards.unmountAll();
		});
	}

	for (const lands of [false, true]) {
		it(`21: a line in that file, erased during the same read, is not back ${lands ? "on the board once the read lands, nor at the next start" : "at the next start when the app goes with the read still out"}`, async () => {
			const r = rig();
			r.seed("a.board", "a.canvas");
			const { fb, land } = await reading(r);
			draw(r, fb);
			draw(r, fb, 1);
			const [first] = drawnIn(goes(r, "hide").files.get("id1.board"));
			erase(r, fb, 1);
			if (lands) {
				await land();
				expect(ids(r.store.strokes("a.canvas")), "the open board").toEqual(["a.board-s0", first]);
			}
			expect(await nextStart(goes(r, "quit"))).toEqual(["a.board-s0", first].sort());
			await land();
			r.boards.unmountAll();
		});
	}

	for (const erased of [false, true]) {
		it(`22: hidden during the read, another device joins the line's file to the board's own before that is read: the line is ${erased ? "not back when it was erased meanwhile" : "on the board once"}`, async () => {
			const r = rig();
			r.seed("a.board", "a.canvas");
			const { fb, land } = await reading(r);
			draw(r, fb);
			const made = goes(r, "hide").files.get("id1.board")!;
			r.written.set("a.board", { ...seedPage("a.board", "a.canvas"), strokes: [...seedPage("a.board", "a.canvas").strokes, ...made.strokes] });
			r.written.delete("id1.board");
			delete r.owners["id1.board"];
			if (erased) erase(r, fb);
			await land();
			const shown = ["a.board-s0", ...(erased ? [] : drawnIn(made))];
			expect(ids(r.store.strokes("a.canvas")), "the open board").toEqual(shown);
			expect(await nextStart(goes(r, "quit"))).toEqual([...shown].sort());
			r.boards.unmountAll();
		});
	}

	it("23: the line's file joined to the board's by another device, its claim gone: the next line of the same read goes under a new id the board claims", async () => {
		const r = rig();
		r.seed("a.board", "a.canvas");
		const { fb, land } = await reading(r);
		draw(r, fb);
		goes(r, "hide");
		r.written.delete("id1.board");
		delete r.owners["id1.board"];
		draw(r, fb, 1);
		expect(drawnFiles(goes(r, "hide"))).toEqual({ "id2.board": { strokes: 2, claimedBy: "a.canvas" } });
		await land();
		r.boards.unmountAll();
	});

	it("24: the read comes back damaged with the pen still down: the line is kept as the pen lifts, and is on the screen", async () => {
		const redraws = vi.spyOn(BoardBand.prototype, "redraw");
		const r = rig();
		r.seed("a.board", "a.canvas");
		r.answers.set("a.board", { data: seedPage("a.board", "a.canvas"), damaged: true });
		const { fb, land } = await reading(r);
		drawUnlifted(r, fb);
		await land();
		fb.fire("pointerup", { ...r.at(250, 100, 60), buttons: 0 });
		await settle();
		const shown = ids(redraws.mock.calls.at(-1)![0]);
		const left = goes(r, "quit");
		expect(drawnFiles(left)).toEqual(ONE_LINE);
		expect(shown, "the locked board's screen").toEqual(drawnIn(left.files.get("id1.board")));
		r.boards.unmountAll();
	});

	it("25 (control): with the settings file unread nothing is kept: no id is made, nothing is written, and the locked board shows no line it did not keep", async () => {
		const r = rig(() => ({ settingsReadFailed: () => true }));
		r.seed("a.board", "a.canvas");
		const { fb, land } = await reading(r);
		draw(r, fb);
		goes(r, "hide");
		await land();
		const left = goes(r, "quit");
		expect({ files: drawnFiles(left), owners: left.owners, locked: r.store.locked("a.canvas"), shown: ids(r.store.strokes("a.canvas")) })
			.toEqual({ files: {}, owners: { "a.board": "a.canvas" }, locked: true, shown: ["a.board-s0"] });
		r.boards.unmountAll();
	});

	it("26: a board with no ink yet, hidden while its open lists the ink folder: the line is in one file then, and on the board once from there on", async () => {
		const r = rig((readOut) => ({
			listIds: async () => {
				await readOut();
				return [];
			},
		}));
		const { fb, land } = await reading(r);
		draw(r, fb);
		const left = goes(r, "hide");
		expect(drawnFiles(left)).toEqual(ONE_LINE);
		const line = drawnIn(left.files.get("id1.board"));
		await land();
		expect(ids(r.store.strokes("a.canvas")), "the open board").toEqual(line);
		expect(await nextStart(goes(r, "quit"))).toEqual(line);
		r.boards.unmountAll();
	});

	it("27: the board is renamed during the read, then the app is hidden: the line's file is claimed at the new name", async () => {
		const r = rig();
		r.seed("a.board", "a.canvas");
		const { fb, leaf, land } = await reading(r);
		draw(r, fb);
		leaf.view.file = { path: "z.canvas" };
		r.store.renamed("a.canvas", "z.canvas");
		const left = goes(r, "hide");
		expect(drawnFiles(left)).toEqual({ "id1.board": { strokes: 1, claimedBy: "z.canvas" } });
		expect((await nextStart(left, "z.canvas")).length, "the renamed board at the next start").toBe(2);
		await land();
		r.boards.unmountAll();
	});

	for (const how of ["hide", "quit"] as const) {
		it(`28 (red at base): the read lands with the pen still down on a second line, and the app ${how === "hide" ? "is hidden" : "quits"} before it lifts: both lines are in a file as the call returns`, async () => {
			const r = rig();
			r.seed("a.board", "a.canvas");
			const { fb, land } = await reading(r);
			draw(r, fb, 1);
			drawUnlifted(r, fb);
			await land();
			const left = goes(r, how);
			expect(drawnFiles(left)).toEqual({ "id1.board": { strokes: 2, claimedBy: "a.canvas" } });
			expect((await nextStart(left)).length, "the board at a start on what that call left").toBe(3);
			await settle();
			expect(r.store.strokes("a.canvas").length, "the open board: its stroke and both lines, once").toBe(3);
			expect((await nextStart(goes(r, "quit"))).length, "the board at the next start").toBe(3);
			r.boards.unmountAll();
		});
	}

	it("29: hidden while the open still waits to ask which files the board has: that open does not take the line's own file for one of them", async () => {
		const r = rig((readOut) => ({
			deleted: () => ({ "gone.board": { path: "a.canvas", deletedAt: 5, mtime: 7, size: 9 } }),
			fileStat: () => ({ mtime: 7, size: 9 }),
			trashHolds: async () => {
				await readOut();
				return new Set<string>();
			},
		}));
		r.seed("z.board", "a.canvas");
		const { fb, land } = await reading(r);
		draw(r, fb);
		const line = drawnIn(goes(r, "hide").files.get("id1.board"));
		expect(line.length, "premise: the hide kept the line").toBe(1);
		await land();
		expect(ids(r.store.strokes("a.canvas")), "the open board").toEqual(["z.board-s0", ...line]);
		const left = goes(r, "quit");
		expect(drawnIn(left.files.get("z.board")), "the board's own file").toEqual(line);
		expect(left.owners, "the claims").toEqual({ "z.board": "a.canvas", "id1.board": "a.canvas" });
		r.boards.unmountAll();
	});

	it("30: the line's file, joined with the board's others by another device, is not written over when the open board locks later", async () => {
		const r = rig();
		r.seed("a.board", "a.canvas");
		const { fb, land } = await reading(r);
		draw(r, fb);
		const made = goes(r, "hide").files.get("id1.board")!;
		await land();
		goes(r, "hide");
		const joined = { ...made, strokes: [...seedPage("a.board", "a.canvas").strokes, ...made.strokes, strokeAt("k1-s0", 60, 60)] };
		r.written.set("id1.board", joined);
		r.written.delete("a.board");
		delete r.owners["a.board"];
		draw(r, fb, 1);
		expect(r.store.locked("a.canvas"), "premise: a stroke on a board whose id was let go locks it").toBe(true);
		const left = goes(r, "quit");
		expect(serializePage(left.files.get("id1.board")!), "the joined file").toBe(serializePage(joined));
		expect(left.owners["id2.board"], "the later line's file is claimed").toBe("a.canvas");
		expect((await nextStart(left)).length, "the board at the next start: its stroke, the other device's, and both lines").toBe(4);
		r.boards.unmountAll();
	});

	it("31: the same when the line was erased in the read and its pane closed, and another pane keeps the board open", async () => {
		const r = rig();
		r.seed("a.board", "a.canvas");
		const { fb, leaf, land } = await reading(r);
		const other = fakeBoard();
		const stays = { view: fakeView("a.canvas", other) };
		r.boards.sync([leaf, stays]);
		draw(r, fb);
		const made = goes(r, "hide").files.get("id1.board")!;
		erase(r, fb);
		r.boards.sync([stays]);
		await land();
		goes(r, "hide");
		const joined = { ...made, strokes: [...seedPage("a.board", "a.canvas").strokes, strokeAt("k1-s0", 60, 60)] };
		r.written.set("id1.board", joined);
		r.written.delete("a.board");
		delete r.owners["a.board"];
		draw(r, other, 1);
		expect(r.store.locked("a.canvas"), "premise: a stroke on a board whose id was let go locks it").toBe(true);
		const left = goes(r, "quit");
		expect(serializePage(left.files.get("id1.board")!), "the joined file").toBe(serializePage(joined));
		expect((await nextStart(left)).length, "the board at the next start: its stroke, the other device's, and the later line").toBe(3);
		r.boards.unmountAll();
	});

	it("32: two panes on the board, the one that drew closes during the read, which then locks the board: the line is in one file, and on the other pane's screen", async () => {
		const redraws = vi.spyOn(BoardBand.prototype, "redraw");
		const r = rig();
		seedClash(r);
		const { fb, leaf, land } = await reading(r);
		const stays = { view: fakeView("a.canvas", fakeBoard()) };
		r.boards.sync([leaf, stays]);
		draw(r, fb);
		r.boards.sync([stays]);
		await land();
		const shown = ids(redraws.mock.calls.at(-1)![0]).sort();
		const left = goes(r, "quit");
		expect(drawnFiles(left)).toEqual(ONE_LINE);
		expect(shown, "the other pane's screen").toEqual(["a.board-s0", "b.board-s0", ...drawnIn(left.files.get("id1.board"))].sort());
		r.boards.unmountAll();
	});

	it("33: the settings file read well later, the board still open and locked: the next hide keeps the line drawn during the board's read", async () => {
		let unread = true;
		const r = rig(() => ({ settingsReadFailed: () => unread }));
		r.seed("a.board", "a.canvas");
		const { fb, land } = await reading(r);
		draw(r, fb);
		await land();
		expect(drawnFiles(goes(r, "hide")), "premise: nothing is kept while the settings are unread").toEqual({});
		unread = false;
		const left = goes(r, "hide");
		expect(drawnFiles(left)).toEqual(ONE_LINE);
		expect((await nextStart(left)).length, "the board at the next start").toBe(2);
		r.boards.unmountAll();
	});

	for (const joinedPen of [false, true]) {
		it(`34: two panes, each with a line of its own, then a hide: both lines are in the file; one erased ${joinedPen ? "while the other pane's pen is still down as the read lands" : "once both have joined the read"} is not back`, async () => {
			const r = rig();
			r.seed("a.board", "a.canvas");
			const { fb, leaf, land } = await reading(r);
			const other = fakeBoard();
			r.boards.sync([leaf, { view: fakeView("a.canvas", other) }]);
			draw(r, fb, 1);
			const [first] = drawnIn(goes(r, "hide").files.get("id1.board"));
			if (joinedPen) drawUnlifted(r, other);
			else {
				draw(r, other);
				expect(drawnFiles(goes(r, "hide")), "both panes' lines").toEqual({ "id1.board": { strokes: 2, claimedBy: "a.canvas" } });
			}
			await land();
			expect(ids(r.store.strokes("a.canvas")), "premise: the first pane's line has joined the read").toContain(first);
			erase(r, fb, 1);
			const left = goes(r, "hide");
			const [second, ...more] = new Set([...left.files.values()].flatMap(drawnIn).filter((id) => id !== first));
			expect({ second: typeof second, more }, "the other pane's line is in a file, and no other").toEqual({ second: "string", more: [] });
			expect(await nextStart(left), "the board at a start on what that hide left").toEqual(["a.board-s0", second].sort());
			await settle();
			expect(ids(r.store.strokes("a.canvas")).sort(), "the open board").toEqual(["a.board-s0", second].sort());
			expect(await nextStart(goes(r, "quit")), "the board at the next start").toEqual(["a.board-s0", second].sort());
			r.boards.unmountAll();
		});
	}

	const inkFile = (id: string): string => `.handwriting/${id}.json`;
	const seedStroke = seedPage("a.board", "a.canvas").strokes[0]!;
	const CANVAS_FILE = { mtime: 7, size: 9 };

	function diskHost(adapter: ListingAdapter, pages: PageStore, vault: { stands: boolean }, deleted: Record<string, BoardDeleted>): Omit<BoardStoreHost, "owners" | "saveOwners" | "newId" | "setTimer" | "clearTimer" | "notice"> {
		const trash = (): string[] => pages.searchFolders().map((folder) => pages.trashDirIn(folder));
		return {
			load: (id) => pages.load(id),
			schedule: (id, page) => pages.schedule(id, page),
			saveNow: (id, page) => pages.saveNow(id, page),
			landed: (page) => pages.hasLanded(page),
			listIds: (cut) => pages.listIds("", cut),
			remove: (id) => pages.remove(id),
			exists: () => vault.stands,
			fileStat: () => (vault.stands ? CANVAS_FILE : null),
			deleted: () => deleted,
			trashHolds: (wanted) => boardTrashHolds(adapter, trash(), wanted),
			inTrash: { paths: (id) => boardTrashPaths(adapter, trash(), id), read: (path) => adapter.read(path) },
		};
	}

	function onDisk(before?: { adapter: ListingAdapter; r: Rig }) {
		const adapter = before?.adapter ?? new ListingAdapter();
		const pages = new PageStore({ vault: { adapter } } as never);
		const clock = { t: 0 };
		const vault = { stands: true };
		const deleted: Record<string, BoardDeleted> = {};
		const timers: Array<(() => void) | undefined> = [];
		const only: { id: string | null } = { id: null };
		const mem = rig((readOut) => ({
			...diskHost(adapter, pages, vault, deleted),
			load: async (id) => {
				if (only.id === null || only.id === id) await readOut();
				return pages.load(id);
			},
			setTimer: (fn) => timers.push(fn),
			clearTimer: (handle) => void (timers[handle - 1] = undefined),
			now: () => clock.t,
		}));
		const r: Rig = { ...mem, dispatch: () => pages.flushDispatch() };
		const arrives = (id: string, strokes: readonly InkStroke[] | null): void => {
			if (strokes) adapter.externalWrite(inkFile(id), serializePage({ ...seedPage(id, "a.canvas"), strokes: [...strokes] }));
			else adapter.files.delete(inkFile(id));
		};
		if (!before) arrives("a.board", [seedStroke]);
		for (const claims of [r.owners, r.saved]) Object.assign(claims, before?.r.saved ?? { "a.board": "a.canvas" });
		return {
			r,
			adapter,
			vault,
			deleted,
			only,
			arrives,
			strokesIn: (id: string): InkStroke[] => parsePage(adapter.files.get(inkFile(id)) ?? "", id).data.strokes,
			flush: (): Promise<void> => pages.flush(),
			holdLoad: (id: string) => {
				const load = pages.load.bind(pages);
				const read = adapter.read.bind(adapter);
				let release = (): void => undefined;
				const held = new Promise<void>((go) => (release = go));
				let asked = false;
				let begun = false;
				pages.load = (one, ...rest) => {
					if (one === id) asked = true;
					return load(one, ...rest);
				};
				adapter.read = async (path) => {
					if (asked && path === inkFile(id)) {
						begun = true;
						await held;
					}
					return read(path);
				};
				return { release, begun: () => begun };
			},
			runsOn: async (): Promise<void> => {
				await settle();
				await pages.flush();
				await settle();
			},
			look: async (): Promise<void> => {
				clock.t += 2000;
				await r.store.reloadOpen(pages, true);
				await settle();
			},
			graceEnds: async (): Promise<void> => {
				const s = r.store as unknown as { retire(path: string, id: string): Promise<void> };
				const own = s.retire.bind(r.store);
				const work: Array<Promise<void>> = [];
				s.retire = (path, id) => {
					const one = own(path, id);
					work.push(one);
					return one;
				};
				for (const fn of timers.splice(0)) fn?.();
				await Promise.all(work);
			},
		};
	}

	async function startsAgain(d: ReturnType<typeof onDisk>): Promise<{ shown: string[]; listed: string[] }> {
		const adapter = new ListingAdapter();
		for (const [name, text] of d.adapter.files) adapter.externalWrite(name, text);
		const pages = new PageStore({ vault: { adapter } } as never);
		const owners = { ...d.r.saved };
		let n = 0;
		const store = new BoardStore({
			...diskHost(adapter, pages, d.vault, { ...d.deleted }),
			owners: () => owners,
			saveOwners: () => undefined,
			newId: () => `next${++n}.board`,
			setTimer: () => 0,
			clearTimer: () => undefined,
			notice: () => undefined,
		});
		await store.open("a.canvas");
		await pages.flush();
		const found = await findInkOffPage(adapter, [".handwriting"], { censusReady: true, notesFor: () => [], pdfHeadAt: async () => null, boardAt: (id) => owners[id] ?? null, boardClaimed: (id) => owners[id] !== undefined });
		const listed = found.rows.flatMap((row) => ids((JSON.parse(adapter.files.get(row.path)!) as PageData).strokes));
		return { shown: ids(store.strokes("a.canvas")).sort(), listed: [...new Set(listed)].sort() };
	}

	for (const end of ["the read lands well", "the app runs on with the read still out", "the app is ended as that hide's first writes land"] as const) {
		it(`35 (the real page store): hidden during the read, another device joins the board's files into the one that hide made, one more line, a second hide, and ${end}: every stroke is on the board at the next start or in a copy Recover ink lists`, async () => {
			const redraws = vi.spyOn(BoardBand.prototype, "redraw");
			const d = onDisk();
			const { r } = d;
			const { fb, land } = await reading(r);
			draw(r, fb);
			goes(r, "hide");
			await d.runsOn();
			const made = d.strokesIn("id1.board");
			expect(made.length, "premise: the first hide's file holds the line").toBe(1);
			const theirs = strokeAt("k1-s0", 60, 60);
			d.arrives("id1.board", [seedStroke, ...made, theirs]);
			d.arrives("a.board", null);
			delete r.owners["a.board"];
			delete r.saved["a.board"];
			draw(r, fb, 1);
			const lines = ids(redraws.mock.calls.at(-1)![0]);
			expect(lines.length, "premise: both lines are on the screen").toBe(2);
			const joined = d.adapter.files.get(inkFile("id1.board"));
			if (end === "the read lands well") {
				await land();
				await d.runsOn();
				expect(d.adapter.files.get(inkFile("id1.board")), "the joined file, once the read has landed").toBe(joined);
				expect(ids(r.store.strokes("a.canvas")).sort(), "the open board").toEqual([seedStroke.id, theirs.id, ...lines].sort());
			}
			goes(r, "hide");
			if (end === "the app is ended as that hide's first writes land") await settle();
			else await d.runsOn();
			const { shown, listed } = await startsAgain(d);
			const all = [seedStroke.id, theirs.id, ...lines];
			expect(all.filter((id) => !shown.includes(id) && !listed.includes(id)), `strokes in no place; on the board ${shown.length}, listed ${listed.length}`).toEqual([]);
			if (end === "the read lands well") expect(shown, "the board at the next start").toEqual([...all].sort());
			await land();
			r.boards.unmountAll();
			await d.runsOn();
		});
	}

	for (const how of ["cut in pieces", "erased whole, so nothing is left of it"] as const) {
		for (const lands of [true, false]) {
			it(`36 (the real page store): a line in the file a hide made, then ${how}, in the same read: it is not back ${lands ? "once the read lands, at a look, nor" : "with the read still out,"} at the next start`, async () => {
				const redraws = vi.spyOn(BoardBand.prototype, "redraw");
				const d = onDisk();
				const { r } = d;
				const { fb, land } = await reading(r);
				draw(r, fb);
				goes(r, "hide");
				await d.runsOn();
				const [whole] = ids(d.strokesIn("id1.board"));
				expect(typeof whole, "premise: the hide's file holds the line").toBe("string");
				r.eraser.whole = how !== "cut in pieces";
				setTipMode("eraser");
				r.line(fb, 200, 60, 200, 140, 500);
				setTipMode("nib");
				const pieces = ids(redraws.mock.calls.at(-1)![0]);
				expect({ pieces: pieces.length, whole: pieces.includes(whole!) }, "premise: what the eraser left on the screen").toEqual({ pieces: r.eraser.whole ? 0 : 2, whole: false });
				const shown = ["a.board-s0", ...pieces].sort();
				if (lands) {
					await land();
					expect(ids(r.store.strokes("a.canvas")).sort(), "the open board").toEqual(shown);
					await d.look();
					await d.runsOn();
					await d.look();
					expect(ids(r.store.strokes("a.canvas")).sort(), "the open board after two looks").toEqual(shown);
				}
				goes(r, "hide");
				await d.runsOn();
				expect((await startsAgain(d)).shown, "the board at the next start").toEqual(shown);
				await land();
				r.boards.unmountAll();
				await d.runsOn();
			});
		}
	}

	function turnsOff(r: Rig, flush: () => Promise<void> = async () => r.dispatch()): void {
		const classList = { add: () => undefined, remove: () => undefined, contains: () => false, toggle: () => false };
		vi.stubGlobal("document", { body: { classList }, documentElement: { classList }, querySelectorAll: () => [], querySelector: () => null });
		const plugin = Object.assign(Object.create(HandwritingPlugin.prototype) as Record<string, unknown>, {
			app: { workspace: { iterateAllLeaves: () => undefined } },
			unloaded: false,
			notePaper: null,
			pendingRecycle: new Map(),
			declaimTimers: new Map(),
			store: { dropLiveMoveRetries: () => undefined, flush, hasAnyQueuedWrite: () => false },
			pdfStore: { cancelPendingDeletes: () => undefined, settle: async () => true, parkedInk: () => false },
			boards: r.boards,
			boardStore: r.store,
		});
		try {
			(plugin.onunload as Call).call(plugin);
		} finally {
			vi.unstubAllGlobals();
		}
	}

	for (const end of ["is still out as the app ends", "lands well", "locks the board", "throws"] as const) {
		it(`37: the plugin is turned off during the read, which then ${end}: the line is in one file, its claim saved, the board's own files are not written, and the next start shows it once`, async () => {
			vi.spyOn(console, "error").mockImplementation(() => undefined);
			const r = rig();
			if (end === "locks the board") seedClash(r);
			else r.seed("a.board", "a.canvas");
			if (end === "throws") r.fails.add("a.board");
			const own = [...r.written].map(([id, page]) => [id, serializePage(page)]);
			const { fb, land } = await reading(r);
			draw(r, fb);
			turnsOff(r);
			await settle();
			expect(fb.listening(), "premise: no pane is left on the board").toBe(0);
			if (end !== "is still out as the app ends") {
				await land();
				r.dispatch();
			}
			const left: Left = { files: new Map(r.written), owners: { ...r.saved } };
			expect(drawnFiles(left), "the files that hold the line").toEqual(ONE_LINE);
			expect([...left.files].filter(([id]) => id !== "id1.board").map(([id, page]) => [id, serializePage(page)]), "the board's own files").toEqual(own);
			expect(await nextStart(left), "the board at the next start").toEqual([...own.map(([id]) => `${id}-s0`), ...drawnIn(left.files.get("id1.board"))].sort());
			await land();
		});
	}

	it("38 (the real page store): the plugin is turned off during the read and on again while that read is still out: each stroke is there once, and the first read writes nothing as it lands", async () => {
		const d = onDisk();
		const { fb, land } = await reading(d.r);
		draw(d.r, fb);
		turnsOff(d.r, d.flush);
		await d.runsOn();
		const again = onDisk(d);
		const on = await reading(again.r);
		await on.land();
		expect(again.r.store.strokes("a.canvas").length, "the board in the plugin turned on again: its stroke and the line").toBe(2);
		draw(again.r, on.fb, 1);
		await again.runsOn();
		const shown = ids(again.r.store.strokes("a.canvas")).sort();
		expect(shown.length, "premise: one more line is drawn there").toBe(3);
		const before = { files: new Map(d.adapter.files), saves: d.r.ownerSaves() };
		await land();
		await d.runsOn();
		expect({ files: d.adapter.files, saves: d.r.ownerSaves() }, "the ink folder and the claims once the first read has landed").toEqual(before);
		expect((await startsAgain(again)).shown, "the board at the next start").toEqual(shown);
		again.r.boards.unmountAll();
		await again.runsOn();
	});

	it("39 (control): the plugin is turned off with no read out: the board's file is written byte for byte as at base, and no second file", async () => {
		vi.spyOn(Date, "now").mockReturnValue(1_766_000_000_000);
		let uuid = 0;
		vi.spyOn(globalThis.crypto, "randomUUID").mockImplementation(() => `00000000-0000-4000-8000-${String(++uuid).padStart(12, "0")}` as `${string}-${string}-${string}-${string}-${string}`);
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		const r = rig();
		r.seed("seed.board", "a.canvas");
		const fb = fakeBoard();
		r.boards.sync([{ view: fakeView("a.canvas", fb) }]);
		await settle();
		r.line(fb, 200, 200, 400, 300, 1000);
		turnsOff(r);
		await settle();
		expect({ files: [...r.written].map(([id, page]) => [id, sha256(serializePage(page))]), queued: r.queued.size, owners: r.owners, saves: r.ownerSaves() }).toEqual({
			files: [["seed.board", "49be46452d971d61fd7964ec10e6f331bfbfa1faa610222e92e054e8d5918c5b"]],
			queued: 0,
			owners: { "seed.board": "a.canvas" },
			saves: 0,
		});
	});

	for (const back of ["inside the delete's grace", "after it"] as const) {
		it(`40 (the real page store): the board is deleted during the read, then the app is hidden; brought back ${back}, the board shows each stroke once`, async () => {
			const d = onDisk();
			const { r } = d;
			const { fb, leaf, land } = await reading(r);
			draw(r, fb);
			r.store.deleted("a.canvas", CANVAS_FILE);
			d.vault.stands = false;
			r.boards.sync([]);
			goes(r, "hide");
			await d.runsOn();
			const line = ids(d.strokesIn("id1.board"));
			expect(line.length, "premise: the hide kept the line").toBe(1);
			await land();
			await d.runsOn();
			if (back === "after it") {
				await d.graceEnds();
				await d.runsOn();
				expect(Object.keys(d.deleted), "premise: the board's own ink went to the ink trash").toContain("a.board");
			}
			d.vault.stands = true;
			r.store.created("a.canvas", CANVAS_FILE);
			const shown = ["a.board-s0", ...line].sort();
			expect((await startsAgain(d)).shown, "the board at the next start").toEqual(shown);
			r.boards.sync([leaf]);
			await d.runsOn();
			expect(ids(r.store.strokes("a.canvas")).sort(), "the board opened again with no restart").toEqual(shown);
			r.boards.unmountAll();
			await d.runsOn();
		});
	}

	async function keptAtHide() {
		const d = onDisk();
		const { r } = d;
		const fb = fakeBoard();
		r.boards.sync([{ view: fakeView("a.canvas", fb) }]);
		await settle();
		draw(r, fb);
		await d.runsOn();
		const claims = [r.owners, r.saved];
		const theirs = strokeAt("k1-s0", 60, 60);
		d.arrives("kept.board", [seedStroke, theirs]);
		d.arrives("a.board", null);
		for (const claim of claims) {
			delete claim["a.board"];
			claim["kept.board"] = "a.canvas";
		}
		goes(r, "hide");
		await d.runsOn();
		const kept = d.strokesIn("id1.board");
		expect(kept.length, "premise: the hide kept the line in a file of its own").toBe(1);
		return { d, r, fb, claims, theirs, first: kept[0]! };
	}

	for (const joined of [false, true]) {
		it(`41 (the real page store, red at base): a line a hide kept, ${joined ? "all of the board's files then joined into its file by the other device, " : ""}read back by a check, and one more line, which locks the board: that file is not written over, and the next start shows every stroke once`, async () => {
			const { d, r, fb, claims, theirs, first } = await keptAtHide();
			const more = strokeAt("k2-s0", 90, 90);
			if (joined) {
				d.arrives("id1.board", [seedStroke, theirs, first, more]);
				d.arrives("kept.board", null);
				for (const claim of claims) delete claim["kept.board"];
			}
			const file = d.adapter.files.get(inkFile("id1.board"));
			await d.look();
			const shown = ids(r.store.strokes("a.canvas"));
			expect(shown, "premise: the check read the other device's ink").toContain(theirs.id);
			draw(r, fb, 1);
			expect(r.store.locked("a.canvas"), "premise: the line locked the board").toBe(true);
			const second = ids(r.store.strokes("a.canvas")).filter((id) => !shown.includes(id));
			expect(second.length, "premise: the second line is on the board").toBe(1);
			goes(r, "quit");
			await d.runsOn();
			expect(d.adapter.files.get(inkFile("id1.board")), "the file the hide made").toBe(file);
			expect((await startsAgain(d)).shown, "the board at the next start").toEqual([seedStroke.id, theirs.id, first.id, ...(joined ? [more.id] : []), ...second].sort());
			r.boards.unmountAll();
			await d.runsOn();
		});
	}

	it("42 (control, the real page store): a line a hide kept, no check in between, and one more line: both are in the one file", async () => {
		const { d, r, fb, theirs, first } = await keptAtHide();
		draw(r, fb, 1);
		expect(r.store.locked("a.canvas"), "premise: the line locked the board").toBe(true);
		goes(r, "quit");
		await d.runsOn();
		const both = ids(d.strokesIn("id1.board"));
		expect({ lines: both.length, first: both.includes(first.id), claims: Object.keys(r.saved).sort() }).toEqual({ lines: 2, first: true, claims: ["id1.board", "kept.board"] });
		expect((await startsAgain(d)).shown, "the board at the next start").toEqual([seedStroke.id, theirs.id, ...both].sort());
		r.boards.unmountAll();
		await d.runsOn();
	});

	it("43 (the real page store): the other device joins the board's files into the one a hide made, and one more line locks the board while the check is still reading that file: every stroke is on the board at the next start or in a copy Recover ink lists", async () => {
		const { d, r, fb, claims, theirs, first } = await keptAtHide();
		const more = strokeAt("k2-s0", 90, 90);
		d.arrives("id1.board", [seedStroke, theirs, first, more]);
		d.arrives("kept.board", null);
		for (const claim of claims) delete claim["kept.board"];
		const before = ids(r.store.strokes("a.canvas"));
		const held = d.holdLoad("id1.board");
		const looking = d.look();
		await settle();
		expect(held.begun(), "premise: the check has begun to read the joined file").toBe(true);
		draw(r, fb, 1);
		expect(r.store.locked("a.canvas"), "premise: the line locked the board").toBe(true);
		const second = ids(r.store.strokes("a.canvas")).filter((id) => !before.includes(id));
		expect(second.length, "premise: the second line is on the board").toBe(1);
		held.release();
		await looking;
		goes(r, "quit");
		await d.runsOn();
		const { shown, listed } = await startsAgain(d);
		const all = [seedStroke.id, theirs.id, first.id, more.id, ...second];
		expect(all.filter((id) => !shown.includes(id) && !listed.includes(id)), `strokes in no place; on the board ${shown.length}, listed ${listed.length}`).toEqual([]);
		r.boards.unmountAll();
		await d.runsOn();
	});

	for (const hides of [1, 2]) {
		it(`44 (control, the real page store): ${hides === 1 ? "a hide" : "two hides, a line before each,"} with no other device at the file: no copy is kept beside it`, async () => {
			const { d, r, fb } = await keptAtHide();
			if (hides === 2) {
				draw(r, fb, 1);
				goes(r, "hide");
				await d.runsOn();
				expect(d.strokesIn("id1.board").length, "premise: both lines are in the file").toBe(2);
			}
			expect([...d.adapter.files.keys()].sort(), "the ink folder").toEqual([inkFile("id1.board"), inkFile("kept.board")]);
			r.boards.unmountAll();
			await d.runsOn();
		});
	}

	it("45 (the real page store): two hides during the board's read, a line before each: one file holds both, and no copy is kept beside it", async () => {
		const d = onDisk();
		const { fb, land } = await reading(d.r);
		for (const n of [0, 1]) {
			draw(d.r, fb, n);
			goes(d.r, "hide");
			await d.runsOn();
		}
		expect(d.strokesIn("id1.board").length, "lines in the file").toBe(2);
		expect([...d.adapter.files.keys()].sort(), "the ink folder").toEqual([inkFile("a.board"), inkFile("id1.board")]);
		await land();
		d.r.boards.unmountAll();
		await d.runsOn();
	});

	const otherBoard = { path: "q.canvas", page: seedPage("q.board", "q.canvas") };

	for (const how of ["erased", "erased with a second line left", "cut in pieces"] as const) {
		for (const claim of ["back before the erase", "back once the read has landed", "never back"] as const) {
			it(`46 (the real page store): a line in the file a hide made; a settings sync drops that file's claim (${claim}), another board's open reads the file, and the line is ${how}, all in the same read: it is not back as the read lands, at a look, nor at the next start`, async () => {
				const redraws = vi.spyOn(BoardBand.prototype, "redraw");
				const d = onDisk();
				const { r } = d;
				const claims = [r.owners, r.saved];
				d.adapter.externalWrite(inkFile("q.board"), serializePage(otherBoard.page));
				for (const one of claims) one["q.board"] = otherBoard.path;
				d.only.id = "a.board";
				const { fb, leaf, land } = await reading(r);
				draw(r, fb);
				if (how === "erased with a second line left") draw(r, fb, 1);
				goes(r, "hide");
				await d.runsOn();
				const old = ids(d.strokesIn("id1.board"))[0]!;
				expect(typeof old, "premise: the hide's file holds the line").toBe("string");
				for (const one of claims) delete one["id1.board"];
				r.boards.sync([leaf, { view: fakeView(otherBoard.path, fakeBoard()) }]);
				await settle();
				expect(ids(r.store.strokes(otherBoard.path)), "premise: the other board is open on its own ink").toEqual(["q.board-s0"]);
				if (claim === "back before the erase") for (const one of claims) one["id1.board"] = "a.canvas";
				r.eraser.whole = how !== "cut in pieces";
				if (r.eraser.whole) erase(r, fb);
				else {
					setTipMode("eraser");
					r.line(fb, 200, 60, 200, 140, 500);
					setTipMode("nib");
				}
				const stays = ids(redraws.mock.calls.at(-1)![0]);
				expect({ left: stays.length, old: stays.includes(old) }, "premise: what the eraser left").toEqual({ left: how === "erased" ? 0 : how === "cut in pieces" ? 2 : 1, old: false });
				const shown = ["a.board-s0", ...stays].sort();
				await land();
				expect(ids(r.store.strokes("a.canvas")).sort(), "the open board as the read lands").toEqual(shown);
				if (claim === "back once the read has landed") for (const one of claims) one["id1.board"] = "a.canvas";
				for (let i = 0; i < 2; i++) {
					await d.runsOn();
					await d.look();
				}
				expect(ids(r.store.strokes("a.canvas")).sort(), "the open board after two looks").toEqual(shown);
				goes(r, "quit");
				await d.runsOn();
				expect((await startsAgain(d)).shown, "the board at the next start").toEqual(shown);
				r.boards.unmountAll();
				await d.runsOn();
			});
		}
	}

	it("47: the read locks the board, and the file its line was kept in is then read by another board's open: the line stays on the screen, and is on the board once at the next start", async () => {
		const redraws = vi.spyOn(BoardBand.prototype, "redraw");
		const r: Rig = rig(() => ({ listIds: async () => [...r.written.keys()] }));
		seedClash(r);
		r.seed("q.board", otherBoard.path);
		const { fb, leaf, land } = await reading(r);
		draw(r, fb);
		await land();
		expect(r.store.locked("a.canvas"), "premise: the read locked the board").toBe(true);
		const line = drawnIn(goes(r, "hide").files.get("id1.board"));
		expect(line.length, "premise: the line is kept").toBe(1);
		for (const claims of [r.owners, r.saved]) delete claims["id1.board"];
		r.boards.sync([leaf, { view: fakeView(otherBoard.path, fakeBoard()) }]);
		await settle();
		expect(ids(r.store.strokes(otherBoard.path)), "premise: the other board is open on its own ink").toEqual(["q.board-s0"]);
		redraws.mockClear();
		for (const paint of [...repaintSurfaces]) paint();
		const all = ["a.board-s0", "b.board-s0", ...line].sort();
		expect(redraws.mock.calls.map(([strokes]) => ids(strokes).sort()), "what the two boards draw").toContainEqual(all);
		for (const claims of [r.owners, r.saved]) claims["id1.board"] = "a.canvas";
		expect(await nextStart(goes(r, "quit")), "the board at the next start").toEqual(all);
		r.boards.unmountAll();
	});

	for (const how of ["erased", "cut in pieces"] as const) {
		it(`48 (the real page store): the read lands with the eraser down on a line a hide kept, and a look takes that file in before the eraser lifts: the line, ${how}, is not on the screen after the lift, nor back at a look or the next start`, async () => {
			const redraws = vi.spyOn(BoardBand.prototype, "redraw");
			const d = onDisk();
			const { r } = d;
			const { fb, land } = await reading(r);
			draw(r, fb);
			goes(r, "hide");
			await d.runsOn();
			const old = ids(d.strokesIn("id1.board"))[0]!;
			r.eraser.whole = how === "erased";
			const at = (i: number, t: number) => (r.eraser.whole ? r.at(100 + 25 * i, 100, t) : r.at(200, 60 + 10 * i, t));
			setTipMode("eraser");
			fb.fire("pointerdown", at(0, 500));
			for (let i = 1; i <= 8; i++) fb.fire("pointermove", at(i, 500 + 8 * i));
			await land();
			await d.look();
			expect(ids(r.store.strokes("a.canvas")), "premise: the look took the kept line into the board").toContain(old);
			fb.fire("pointerup", { ...at(8, 600), buttons: 0 });
			setTipMode("nib");
			await settle();
			const screen = ids(redraws.mock.calls.at(-1)![0]);
			expect({ strokes: screen.length, seed: screen.includes("a.board-s0"), old: screen.includes(old) }, "the screen after the lift").toEqual({ strokes: r.eraser.whole ? 1 : 3, seed: true, old: false });
			const shown = [...screen].sort();
			await d.runsOn();
			await d.look();
			expect(ids(r.store.strokes("a.canvas")).sort(), "the open board after one more look").toEqual(shown);
			goes(r, "quit");
			await d.runsOn();
			expect((await startsAgain(d)).shown, "the board at the next start").toEqual(shown);
			r.boards.unmountAll();
			await d.runsOn();
		});
	}

	for (const again of [false, true]) {
		it(`49: another board's open reads the file a hide kept the line in, then the board's own read takes that file in ${again ? "by its claim, which is back," : "as one no board claims"} and locks: the line is on the screen once, and once at the next start`, async () => {
			const redraws = vi.spyOn(BoardBand.prototype, "redraw");
			const own = ["a.board", "b.board"];
			const r: Rig = rig((readOut) => ({
				listIds: async () => [...r.written.keys()],
				load: async (id) => {
					if (!again && own.includes(id)) await readOut();
					const page = r.written.get(id);
					return page ? { data: page } : null;
				},
				...(again
					? {
							deleted: () => ({ "gone.board": { path: "a.canvas", deletedAt: 5, ...CANVAS_FILE } }),
							fileStat: () => CANVAS_FILE,
							trashHolds: async () => {
								await readOut();
								return new Set<string>();
							},
						}
					: {}),
			}));
			seedClash(r);
			r.seed("q.board", otherBoard.path);
			const { fb, leaf, land } = await reading(r);
			draw(r, fb);
			const line = drawnIn(goes(r, "hide").files.get("id1.board"));
			expect(line.length, "premise: the hide kept the line").toBe(1);
			for (const claims of [r.owners, r.saved]) delete claims["id1.board"];
			r.boards.sync([leaf, { view: fakeView(otherBoard.path, fakeBoard()) }]);
			await settle();
			expect(ids(r.store.strokes(otherBoard.path)), "premise: the other board is open on its own ink").toEqual(["q.board-s0"]);
			if (again) for (const claims of [r.owners, r.saved]) claims["id1.board"] = "a.canvas";
			await land();
			expect({ locked: r.store.locked("a.canvas"), claim: r.owners["id1.board"] }, "premise: the read took that file in and locked the board").toEqual({ locked: true, claim: "a.canvas" });
			const all = ["a.board-s0", "b.board-s0", ...line].sort();
			expect(ids(r.store.strokes("a.canvas")).sort(), "the locked board's strokes").toEqual(all);
			redraws.mockClear();
			for (const paint of [...repaintSurfaces]) paint();
			expect(redraws.mock.calls.map(([strokes]) => ids(strokes).sort()), "what the two boards draw").toContainEqual(all);
			expect(await nextStart(goes(r, "quit")), "the board at the next start").toEqual(all);
			r.boards.unmountAll();
		});
	}

	it("50 (the real page store): the read lands with the pen down on a second line, a look takes in the file a hide kept the first one in, and a line in another pane then locks the board: every line is on the screen once, and once at the next start", async () => {
		const redraws = vi.spyOn(BoardBand.prototype, "redraw");
		const d = onDisk();
		const { r } = d;
		const { fb, leaf, land } = await reading(r);
		const other = fakeBoard();
		r.boards.sync([leaf, { view: fakeView("a.canvas", other) }]);
		draw(r, fb, 1);
		goes(r, "hide");
		await d.runsOn();
		const first = ids(d.strokesIn("id1.board"))[0]!;
		drawUnlifted(r, fb);
		await land();
		await d.look();
		expect(ids(r.store.strokes("a.canvas")), "premise: the look took the kept line into the board").toContain(first);
		for (const claims of [r.owners, r.saved]) delete claims["a.board"];
		draw(r, other, 2);
		expect(r.store.locked("a.canvas"), "premise: the other pane's line locked the board").toBe(true);
		await settle();
		const all = ids(r.store.strokes("a.canvas")).sort();
		expect({ strokes: all.length, different: new Set(all).size, first: all.includes(first), seed: all.includes("a.board-s0") }, "the board's own stroke and the three lines, each once").toEqual({ strokes: 4, different: 4, first: true, seed: true });
		redraws.mockClear();
		for (const paint of [...repaintSurfaces]) paint();
		expect(redraws.mock.calls.map(([strokes]) => ids(strokes).sort()), "what both panes draw").toEqual([all, all]);
		goes(r, "quit");
		await d.runsOn();
		expect((await startsAgain(d)).shown, "the board at the next start").toEqual(all);
		r.boards.unmountAll();
		await d.runsOn();
	});
});
