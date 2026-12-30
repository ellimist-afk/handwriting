import { beforeEach, describe, expect, it } from "vitest";
import type { InkStroke, InkTool } from "../ink/Stroke";
import { setPrediction } from "../inline/StrokePrediction";
import { setTipMode } from "../inline/TipMode";
import { parsePage, serializePage, type PageData } from "../model/PageData";
import type { BandCanvas } from "./BoardBand";
import { type BoardControllerHost, BoardControllers, type BoardToolsTarget } from "./BoardController";
import type { BoardNib } from "./BoardInkPath";
import { BoardStore, type BoardStoreHost } from "./BoardStore";
import { boardHead, boardStyle, boardWet } from "./BoardTools";

const RECT = { left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600 };
const NIBS: Record<InkTool, BoardNib> = {
	pen: { tool: "pen", color: "#112233", width: 2 },
	highlighter: { tool: "highlighter", color: "#ffd60a", width: 12 },
};
const PLACES = ["highlight", "highlightWet", "highlightHead", "pen", "penWet", "penHead"] as const;
type Place = (typeof PLACES)[number];

interface Layer extends BandCanvas {
	asks: unknown[][];
	ops: { name: string; args: unknown[] }[];
	held: boolean;
}
type Band = Record<Place, Layer>;

function layer(gives: () => boolean): Layer {
	const style = {} as CSSStyleDeclaration;
	const ops: Layer["ops"] = [];
	const ctx = new Proxy(
		{},
		{
			get: (_t, prop) => (prop === "getContextAttributes" ? () => ({ desynchronized: false }) : (...args: unknown[]) => void ops.push({ name: String(prop), args })),
			set: (_t, prop, value: unknown) => {
				ops.push({ name: `${String(prop)}=`, args: [value] });
				return true;
			},
		}
	) as unknown as CanvasRenderingContext2D;
	const c: Layer = {
		width: 300,
		height: 150,
		style,
		asks: [],
		ops,
		held: false,
		setCssStyles: (s) => void Object.assign(style, s),
		getContext: (...how: unknown[]) => {
			c.asks.push(how);
			c.held ||= gives();
			return c.held ? ctx : null;
		},
		getBoundingClientRect: () => ({ left: 0, top: 0, width: Number.parseFloat(style.width) || 0, height: Number.parseFloat(style.height) || 0 }),
	};
	return c;
}

const paints = (c: Layer): number => c.ops.filter((o) => o.name === "fill" || o.name === "stroke").length;

function blank(c: Layer): boolean {
	const lastPaint = c.ops.map((o) => o.name === "fill" || o.name === "stroke").lastIndexOf(true);
	const lastClear = c.ops.map((o) => o.name === "clearRect" && o.args[0] === 0 && o.args[1] === 0 && Number(o.args[2]) >= c.width - 1 && Number(o.args[3]) >= c.height - 1).lastIndexOf(true);
	return lastClear > lastPaint;
}

function fakeBoard() {
	const listeners = new Map<string, Set<(e: Event) => void>>();
	const thrown: unknown[] = [];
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
		scale: 1,
		posFromClient: (p: { x: number; y: number }) => ({ x: p.x, y: p.y }),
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
			contains: () => false,
		},
		history,
		undo: () => undefined,
		redo: () => undefined,
		requestPushHistory: { run: () => undefined },
		data: {},
	};
	const fire = (type: string, fields: object): void => {
		const e = new Event(type, { cancelable: true });
		for (const [k, value] of Object.entries(fields)) Object.defineProperty(e, k, { value });
		for (const fn of [...(listeners.get(type) ?? [])]) {
			try {
				fn(e);
			} catch (err) {
				thrown.push(err);
			}
		}
	};
	return { board, fire, thrown };
}
type FakeBoard = ReturnType<typeof fakeBoard>;

declare function setImmediate(done: (value: unknown) => void): unknown;
const settle = async () => {
	for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r));
};

const at = (x: number, y: number, t: number, buttons = 1) => ({ pointerId: 1, pointerType: "pen", isPrimary: true, clientX: x, clientY: y, pressure: 0.5, buttons, button: 0, timeStamp: t, tiltX: 0, tiltY: 0 });

function rig() {
	const owners: Record<string, string> = {};
	const files = new Map<string, PageData>();
	const hold: { read: Promise<void> | null } = { read: null };
	const system = { gives: (_c: Layer): boolean => true };
	const made = new Map<unknown, Layer[]>();
	const tools = new Map<string, BoardToolsTarget>();
	let nib = NIBS.pen;
	let n = 0;
	let frame = 0;
	const storeHost: BoardStoreHost = {
		owners: () => owners,
		saveOwners: () => undefined,
		newId: () => `id${++n}.board`,
		load: async (id) => {
			if (hold.read) await hold.read;
			const data = files.get(id);
			return data ? { data } : null;
		},
		schedule: (id, page) => void files.set(id, page),
		saveNow: async (id, page) => void files.set(id, page),
		landed: () => true,
		remove: async () => true,
		exists: () => true,
		setTimer: () => 0,
		clearTimer: () => undefined,
		notice: () => undefined,
		now: () => 0,
	};
	const host: BoardControllerHost = {
		store: new BoardStore(storeHost),
		dpr: () => 1,
		makeLayer: () => ({ style: {} as CSSStyleDeclaration, appendChild: <T>(c: T) => c, remove: () => undefined }),
		makeCanvas: (board) => {
			const c: Layer = layer(() => system.gives(c));
			made.set(board, [...(made.get(board) ?? []), c]);
			return c;
		},
		wet: boardWet,
		head: boardHead,
		nib: () => nib,
		style: boardStyle,
		eraserRadiusPx: () => 10,
		eraseWholeStrokes: () => false,
		palm: () => ({ penStrokeStarted: () => undefined, penStrokeEnded: () => undefined, penHoverSeen: () => undefined, blocksNewTouch: () => false }),
		keys: () => ({ activateBoard: () => undefined, focusedEditor: () => null }),
		frame: () => ++frame,
		cancelFrame: () => undefined,
		now: () => 0,
		tools: (view, target) => {
			tools.set((view as { file: { path: string } }).file.path, target);
			return () => undefined;
		},
	};
	const controllers = new BoardControllers(host);
	const leaves: { view: unknown }[] = [];
	const open = async (path: string): Promise<FakeBoard> => {
		const fb = fakeBoard();
		leaves.push({ view: { getViewType: () => "canvas", file: { path }, canvas: fb.board, containerEl: { closest: () => null }, contentEl: {}, onUnloadFile: async () => undefined } });
		controllers.sync(leaves);
		await settle();
		return fb;
	};
	const band = (fb: FakeBoard): Band => {
		const six = (made.get(fb.board) ?? []).slice(-PLACES.length);
		return Object.fromEntries(PLACES.map((place, i) => [place, six[i]])) as Band;
	};
	const inFile = (path: string): InkStroke[] =>
		Object.keys(owners).filter((id) => owners[id] === path).flatMap((id) => {
			const page = files.get(id);
			return page ? parsePage(serializePage(page), id).data.strokes : [];
		});
	const press = (fb: FakeBoard, tool: InkTool, y: number) => {
		nib = NIBS[tool];
		fb.fire("pointerdown", at(200, y, 1000 * y));
	};
	const moves = (fb: FakeBoard, y: number, step = 25) => {
		for (let i = 1; i <= 8; i++) fb.fire("pointermove", at(200 + step * i, y, 1000 * y + i * 8));
	};
	const lift = (fb: FakeBoard, y: number) => fb.fire("pointerup", at(400, y, 1000 * y + 72, 0));
	const draw = (fb: FakeBoard, tool: InkTool, y: number) => {
		press(fb, tool, y);
		moves(fb, y);
		lift(fb, y);
	};
	const holdReads = (): (() => Promise<void>) => {
		let land = (): void => undefined;
		hold.read = new Promise<void>((go) => (land = go));
		return async () => {
			hold.read = null;
			land();
			await settle();
		};
	};
	const used = () => [...made.values()].flat().filter((c) => c.held).reduce((sum, c) => sum + c.width * c.height, 0);
	const close = () => {
		controllers.unmountAll();
		leaves.length = 0;
	};
	return { system, open, inFile, press, moves, lift, draw, holdReads, used, band, tools: (path: string) => tools.get(path)!, close };
}

const shape = (s: InkStroke | undefined) => s && { ...s, id: "", createdAt: 0 };
const TOOLS = ["pen", "highlighter"] as const;
const wetOf = (band: Band, tool: InkTool): Layer => (tool === "pen" ? band.penWet : band.highlightWet);
const headOf = (band: Band, tool: InkTool): Layer => (tool === "pen" ? band.penHead : band.highlightHead);
const savedOf = (band: Band, tool: InkTool): Layer => (tool === "pen" ? band.pen : band.highlight);

beforeEach(() => {
	setTipMode("nib");
	setPrediction(false);
});

describe("a pen on a board when the system has no layer to give for the live stroke", () => {
	for (const tool of TOOLS) {
		it(`1 (red at base): two boards, pen and highlighter used on the first, and no room left for a live layer: a ${tool} stroke on the second is in its file and drawn at the lift, the first board untouched`, async () => {
			const r = rig();
			const a = await r.open("a.canvas");
			const b = await r.open("b.canvas");
			r.draw(a, "pen", 100);
			r.draw(a, "highlighter", 200);
			expect(r.inFile("a.canvas").length, "premise: the first board's two strokes").toBe(2);
			const limit = r.used() + 100_000;
			r.system.gives = (c) => r.used() + c.width * c.height <= limit;
			const first = () => ({ file: JSON.stringify(r.inFile("a.canvas")), calls: PLACES.map((p) => r.band(a)[p].ops.length) });
			const before = first();
			const band = r.band(b);
			r.press(b, tool, 300);
			r.moves(b, 300);
			expect({ asked: wetOf(band, tool).asks.length > 0, given: wetOf(band, tool).held }, "premise: the live layer was asked for and refused").toEqual({ asked: true, given: false });
			expect(paints(savedOf(band, tool)), "the saved layer before the lift").toBe(0);
			r.lift(b, 300);
			const strokes = r.inFile("b.canvas");
			expect(strokes.length, "strokes in the second board's file").toBe(1);
			const xs = strokes[0]!.points.map((p) => p.x);
			expect({ tool: strokes[0]!.tool, from: Math.min(...xs), to: Math.max(...xs) }, "the stroke in the file").toEqual({ tool, from: 200, to: 400 });
			expect(paints(savedOf(band, tool)), "the stroke is not drawn at the lift").toBeGreaterThan(0);
			expect(first(), "the first board's file and layers").toEqual(before);
			expect([...a.thrown, ...b.thrown], "errors out of the pen's events").toEqual([]);
			r.close();
		});

		for (const missing of [["wet"], ["head"], ["wet", "head"]] as ("wet" | "head")[][]) {
			it(`2 (red at base): ${tool}, no ${missing.join(" and no ")} layer: the stroke is the one a board with every layer saves, one undo step, and no live layer keeps any of it`, async () => {
				const r = rig();
				const whole = await r.open("whole.canvas");
				r.draw(whole, tool, 300);
				const b = await r.open("b.canvas");
				const band = r.band(b);
				const live = { wet: wetOf(band, tool), head: headOf(band, tool) };
				const refused = missing.map((m) => live[m]);
				r.system.gives = (c) => !refused.includes(c);
				r.draw(b, tool, 300);
				const saved = r.inFile("b.canvas");
				expect(saved.map(shape), "the stroke in the file").toEqual(r.inFile("whole.canvas").map(shape));
				expect(saved.length).toBe(1);
				expect(refused.map((c) => c.asks.length > 0 && !c.held), "premise: asked for and refused").toEqual(refused.map(() => true));
				for (const [name, c] of Object.entries(live)) if (c.held) expect({ painted: paints(c) > 0, blank: blank(c) }, `the ${name} layer that was given`).toEqual({ painted: true, blank: true });
				const tools = r.tools("b.canvas");
				tools.undo();
				expect({ left: r.inFile("b.canvas").length, more: tools.canUndo() }, "after one undo").toEqual({ left: 0, more: false });
				tools.redo();
				expect(r.inFile("b.canvas").map((s) => s.id), "after the redo").toEqual(saved.map((s) => s.id));
				expect(b.thrown).toEqual([]);
				r.close();
			});
		}

		it(`3 (red at base): ${tool}: two strokes with no live layer, then room: each pen down asks again, and the third is drawn live call for call as on a board never refused`, async () => {
			const r = rig();
			const never = await r.open("never.canvas");
			r.draw(never, tool, 300);
			const b = await r.open("b.canvas");
			const band = r.band(b);
			const wet = wetOf(band, tool), head = headOf(band, tool);
			r.system.gives = (c) => c !== wet && c !== head;
			r.draw(b, tool, 100);
			r.draw(b, tool, 200);
			expect(r.inFile("b.canvas").length, "strokes in the file after two with no live layer").toBe(2);
			expect([wet.asks.length, head.asks.length], "one ask at each pen down").toEqual([2, 2]);
			r.system.gives = () => true;
			r.draw(b, tool, 300);
			expect(paints(wetOf(r.band(never), tool)), "premise: a live stroke paints its layer").toBeGreaterThan(0);
			expect(wet.ops, "the live strip").toEqual(wetOf(r.band(never), tool).ops);
			expect(head.ops, "the live head").toEqual(headOf(r.band(never), tool).ops);
			r.draw(b, tool, 400);
			expect([wet.asks.length, head.asks.length], "a layer that was given is kept").toEqual([3, 3]);
			expect(r.inFile("b.canvas").length, "strokes in the file").toBe(4);
			r.close();
		});
	}

	it("4 (control): with every layer given, each live layer is asked for once, at its tool's first pen down, as before", async () => {
		const r = rig();
		const a = await r.open("a.canvas");
		const band = r.band(a);
		const asks = () => [band.penWet, band.penHead, band.highlightWet, band.highlightHead].map((c) => c.asks);
		expect(asks(), "at the open").toEqual([[], [], [], []]);
		const wet = ["2d", { desynchronized: false }], head = ["2d"];
		r.draw(a, "pen", 100);
		expect(asks(), "after a pen stroke").toEqual([[wet], [head], [], []]);
		r.draw(a, "pen", 200);
		r.draw(a, "highlighter", 300);
		r.draw(a, "highlighter", 400);
		expect(asks(), "after two of each").toEqual([[wet], [head], [wet], [head]]);
		r.close();
	});

	it("5 (control): the eraser cuts a stroke with no live layer to be had, and asks for none", async () => {
		const r = rig();
		const a = await r.open("a.canvas");
		r.draw(a, "pen", 300);
		const [line] = r.inFile("a.canvas");
		const b = await r.open("a.canvas");
		const band = r.band(b);
		const live = [band.penWet, band.penHead, band.highlightWet, band.highlightHead];
		r.system.gives = (c) => !live.includes(c);
		const drawn = paints(band.pen);
		setTipMode("eraser");
		b.fire("pointerdown", at(300, 260, 0));
		for (let i = 1; i <= 8; i++) b.fire("pointermove", at(300, 260 + 10 * i, i * 8));
		b.fire("pointerup", at(300, 340, 72, 0));
		const pieces = r.inFile("a.canvas");
		expect({ pieces: pieces.length, whole: pieces.some((s) => s.id === line!.id) }, "the file after the cut").toEqual({ pieces: 2, whole: false });
		expect(paints(band.pen), "the cut is drawn").toBeGreaterThan(drawn);
		expect(live.map((c) => c.asks.length), "asks for a live layer").toEqual([0, 0, 0, 0]);
		expect(b.thrown).toEqual([]);
		r.close();
	});

	it("6 (red at base): a tap with no live layer is saved as its dot", async () => {
		const r = rig();
		const whole = await r.open("whole.canvas");
		r.press(whole, "pen", 300);
		r.lift(whole, 300);
		expect(r.inFile("whole.canvas").length, "premise: a tap is a dot").toBe(1);
		const b = await r.open("b.canvas");
		const { penWet, penHead } = r.band(b);
		r.system.gives = (c) => c !== penWet && c !== penHead;
		r.press(b, "pen", 300);
		r.lift(b, 300);
		expect(r.inFile("b.canvas").map(shape)).toEqual(r.inFile("whole.canvas").map(shape));
		r.close();
	});

	it("7 (red at base): a stroke with no live layer while the board's file is still read joins the read", async () => {
		const r = rig();
		r.draw(await r.open("a.canvas"), "pen", 100);
		r.close();
		await settle();
		const land = r.holdReads();
		r.system.gives = (c) => c.width * c.height <= 100_000;
		const again = await r.open("a.canvas");
		r.draw(again, "pen", 300);
		await land();
		expect(r.inFile("a.canvas").map((s) => Math.round(s.points[0]!.y)), "the heights of the strokes in the file").toEqual([100, 300]);
		expect(again.thrown).toEqual([]);
		r.close();
	});

	it("8 (red at base): no wet layer but a head: the dot under the pen is the nib's width, and what is guessed ahead of it is drawn in real numbers", async () => {
		setPrediction(true);
		const r = rig();
		const b = await r.open("b.canvas");
		const { penWet, penHead } = r.band(b);
		r.system.gives = (c) => c !== penWet;
		r.press(b, "pen", 300);
		const discs = penHead.ops.filter((o) => o.name === "arc").map((o) => o.args[2]);
		expect(new Set(discs), "the radius of the contact dot, half the nib").toEqual(new Set([1]));
		r.moves(b, 300, 10);
		const widths = penHead.ops.filter((o) => o.name === "lineWidth=").map((o) => o.args[0] as number);
		expect(widths.length, "premise: a guess was drawn ahead of the pen").toBeGreaterThan(0);
		expect(widths.filter((w) => !(w > 0 && w <= NIBS.pen.width)), "widths no pen of this size has").toEqual([]);
		r.lift(b, 300);
		expect(blank(penHead), "the head after the lift").toBe(true);
		r.close();
	});

	it("9 (red at base): no room even for the saved layer: the stroke is in the file, and is drawn with the next one once there is room", async () => {
		const r = rig();
		const b = await r.open("b.canvas");
		const band = r.band(b);
		r.system.gives = () => false;
		r.draw(b, "pen", 100);
		expect({ file: r.inFile("b.canvas").length, drawn: paints(band.pen) }).toEqual({ file: 1, drawn: 0 });
		r.system.gives = () => true;
		const alone = await r.open("alone.canvas");
		r.draw(alone, "pen", 300);
		r.draw(b, "pen", 300);
		expect(r.inFile("b.canvas").length, "strokes in the file").toBe(2);
		expect(paints(band.pen), "paints of both strokes against one alone").toBeGreaterThan(paints(r.band(alone).pen));
		expect(b.thrown).toEqual([]);
		r.close();
	});
});
