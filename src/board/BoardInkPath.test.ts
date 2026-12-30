import { afterEach, describe, expect, it } from "vitest";
import type { CameraState } from "../camera/coordinates";
import type { PenStyle } from "../ink/PenStyle";
import type { InkPoint, InkStroke, InkTool } from "../ink/Stroke";
import { coarseGridFor, StrokeBuilder } from "../ink/StrokeBuilder";
import { resetLatencyEstimate } from "../ink/LatencyEstimate";
import { TailRenderer } from "../ink/TailRenderer";
import { setPrediction, setPredictionEink } from "../inline/StrokePrediction";
import { resetTipModeForTest, setSideButtonErases, setTipMode } from "../inline/TipMode";
import { type BandFit, bandDrawTransform } from "./BoardBandFit";
import { BoardInkPath, type BoardHead, type BoardInkPathHost, type BoardWet } from "./BoardInkPath";
import { BoardPenRouter } from "./BoardPenRouter";

const SCALE = 2;
const ORIGIN = 100;
const REGION = { x0: -50, y0: -50, x1: 450, y1: 650 };
const BACKING_W = 1500;

function ev(pointerId: number, bx: number, by: number, t: number, more: Record<string, unknown> = {}): PointerEvent {
	return { pointerId, clientX: bx * SCALE + ORIGIN, clientY: by * SCALE + ORIGIN, pressure: 0.5, timeStamp: t, pointerType: "pen", buttons: 1, button: 0, tiltX: 0, tiltY: 0, ...more } as unknown as PointerEvent;
}

interface WetSeen {
	dprs: [number, number][];
	cams: CameraState[];
}

interface WetTailCalls {
	clearStroke(cssWidth: number, cssHeight: number): void;
	liveWidthPx(cam: CameraState, style: PenStyle, pressure: number): number;
}

function fakeWet(tool: InkTool, log: string[], seen: WetSeen): BoardWet & WetTailCalls {
	return {
		shape: false,
		applyDpr: (sx: number, sy?: number) => {
			log.push(`${tool}:applyDpr:${sx},${sy ?? sx}`);
			seen.dprs.push([sx, sy ?? sx]);
		},
		beginStroke: (_f: InkPoint, _s?: PenStyle, flat?: boolean) => log.push(`${tool}:begin:flat=${flat}`),
		appendPoint: (cam: CameraState) => {
			log.push(`${tool}:append`);
			seen.cams.push(cam);
		},
		clear: (w, h) => log.push(`${tool}:clear:${w}x${h}`),
		clearStroke: (w, h) => log.push(`${tool}:clearStroke:${w}x${h}`),
		contactHalfWidth: () => 1.25,
		liveWidthPx: () => 3,
		head: () => undefined,
		liveHalfWidth: () => 1,
		setDiscScreen: () => undefined,
	};
}

interface HeadSeen {
	draws: { tool: InkTool; cam: CameraState; from: { x: number; y: number }; to: { x: number; y: number }; pressure: number; hw: number | undefined }[];
	events: string[];
	tails: { tool: InkTool; from: { x: number; y: number }; points: { x: number; y: number }[]; color: string; width: number }[];
}

interface HeadTailCalls {
	draw(fromX: number, fromY: number, points: readonly { x: number; y: number }[], color: string, lineWidthPx: number): void;
	clearAll(cssWidth: number, cssHeight: number): void;
}

function fakeHead(tool: InkTool, log: string[], seen: HeadSeen): BoardHead & HeadTailCalls {
	return {
		applyDpr: (sx: number, sy?: number) => void seen.events.push(`${tool}:applyDpr:${sx},${sy ?? sx}`),
		clear: (w?: number, h?: number) => void seen.events.push(`${tool}:clear:${w ?? "-"}x${h ?? "-"}@${log.length}`),
		clearAll: (w, h) => void seen.events.push(`${tool}:clearAll:${w}x${h}@${log.length}`),
		drawHead: (cam, _style, from, to, pressure, hw) => {
			seen.draws.push({ tool, cam, from: { x: from.x, y: from.y }, to: { x: to.x, y: to.y }, pressure, hw });
			seen.events.push(`${tool}:draw@${log.length}`);
		},
		draw: (fromX, fromY, points, color, width) => {
			seen.tails.push({ tool, from: { x: fromX, y: fromY }, points: points.map((p) => ({ x: p.x, y: p.y })), color, width });
			seen.events.push(`${tool}:tail@${log.length}`);
		},
		setDiscScreen: () => undefined,
	};
}

function domEv(type: string, fields: object): Event {
	const e = new Event(type, { cancelable: true });
	for (const [k, v] of Object.entries(fields)) Object.defineProperty(e, k, { value: v });
	return e;
}

function arcCanvas(): { canvas: HTMLCanvasElement; arcs: { m: number[]; x: number; y: number }[] } {
	const arcs: { m: number[]; x: number; y: number }[] = [];
	let m = [1, 0, 0, 1, 0, 0];
	const ctx = new Proxy(
		{},
		{
			get(_t, prop) {
				if (prop === "setTransform") return (...a: number[]) => void (m = a);
				if (prop === "arc") return (x: number, y: number) => void arcs.push({ m: [...m], x, y });
				return () => undefined;
			},
			set() {
				return true;
			},
		}
	);
	return { canvas: { width: 0, height: 0, getContext: () => ctx } as unknown as HTMLCanvasElement, arcs };
}

function pathCanvas(): { canvas: HTMLCanvasElement; ops: { op: string; m: number[]; x: number; y: number }[] } {
	const ops: { op: string; m: number[]; x: number; y: number }[] = [];
	let m = [1, 0, 0, 1, 0, 0];
	const ctx = new Proxy(
		{},
		{
			get(_t, prop) {
				if (prop === "setTransform") return (...a: number[]) => void (m = a);
				if (prop === "moveTo" || prop === "lineTo" || prop === "arc") return (x: number, y: number) => void ops.push({ op: prop, m: [...m], x, y });
				return () => undefined;
			},
			set() {
				return true;
			},
		}
	);
	return { canvas: { width: 0, height: 0, getContext: () => ctx } as unknown as HTMLCanvasElement, ops };
}

function rig(opts: { tool?: InkTool; whole?: boolean; band?: boolean; fit?: BandFit; heads?: { pen: BoardHead; highlighter: BoardHead } } = {}) {
	const log: string[] = [];
	const seen: WetSeen = { dprs: [], cams: [] };
	const wets = { pen: fakeWet("pen", log, seen), highlighter: fakeWet("highlighter", log, seen) };
	const head: HeadSeen = { draws: [], events: [], tails: [] };
	const heads = opts.heads ?? { pen: fakeHead("pen", log, head), highlighter: fakeHead("highlighter", log, head) };
	let strokes: readonly InkStroke[] = [];
	const records: { before: readonly InkStroke[]; after: readonly InkStroke[] }[] = [];
	const lives: number[] = [];
	const host: BoardInkPathHost = {
		toBoard: (x, y) => ({ x: (x - ORIGIN) / SCALE, y: (y - ORIGIN) / SCALE }),
		scale: () => SCALE,
		dpr: () => 2,
		wetFit: () => (opts.band === false ? null : { region: REGION, fit: opts.fit ?? ({ backingW: BACKING_W, backingH: 2100, tx: 0, ty: 0, sx: 1, sy: 1 } as BandFit) }),
		wet: (tool) => wets[tool],
		head: (tool) => heads[tool],
		nib: () => ({ tool: opts.tool ?? "pen", color: "#112233", width: 2 }),
		style: (nib) => ({ color: nib.color, baseWidth: nib.width, minWidthFactor: 0.5 }) as PenStyle,
		strokes: () => strokes,
		save: (after) => {
			log.push(`save:${after.length}`);
			strokes = after;
		},
		record: (before, after) => {
			log.push(`record:${before.length}->${after.length}`);
			records.push({ before, after });
		},
		redraw: (after) => log.push(`redraw:${after.length}`),
		live: (after) => lives.push(after.length),
		eraserRadiusPx: () => 10,
		eraseWholeStrokes: () => opts.whole ?? true,
	};
	const path = new BoardInkPath(host);
	const line = (x0: number, x1: number, y: number, id = 1) => {
		path.down(ev(id, x0, y, 0), false);
		for (let i = 1; i <= 4; i++) path.move(ev(id, x0 + ((x1 - x0) * i) / 4, y, i * 8));
		path.up(ev(id, x1, y, 40));
	};
	return { path, log, records, lives, line, seen, head, strokes: () => strokes };
}

afterEach(() => {
	resetTipModeForTest();
	setPrediction(false);
	setPredictionEink(false);
	resetLatencyEstimate();
});

describe("board pen path: strokes", () => {
	it("a pen stroke: wet on the pen canvas at the band's device scale; at the lift the band redrawn, the wet cleared, then saved and one undo step, in that order", () => {
		const r = rig();
		r.line(0, 100, 0);
		const wet = r.log.filter((l) => l.startsWith("pen:"));
		expect(wet[0]).toBe(`pen:applyDpr:${BACKING_W / (REGION.x1 - REGION.x0)},${2100 / (REGION.y1 - REGION.y0)}`);
		expect(wet[1]).toBe("pen:clear:500x700");
		expect(wet[2]).toBe("pen:begin:flat=false");
		expect(wet.filter((l) => l === "pen:append").length).toBeGreaterThan(0);
		expect(r.log.slice(-4)).toEqual(["redraw:1", "pen:clear:500x700", "save:1", "record:0->1"]);
		const s = r.strokes()[0]!;
		expect(s.tool).toBe("pen");
		expect(s.points[0]).toMatchObject({ x: 0, y: 0 });
		expect(s.points[s.points.length - 1]).toMatchObject({ x: 100, y: 0 });
		expect(r.records).toHaveLength(1);
	});

	it("a highlighter stroke draws on the highlighter's wet canvas, flat", () => {
		const r = rig({ tool: "highlighter" });
		r.line(0, 100, 0);
		expect(r.log).toContain("highlighter:begin:flat=true");
		expect(r.log.some((l) => l.startsWith("pen:"))).toBe(false);
		expect(r.strokes()[0]!.tool).toBe("highlighter");
	});

	it("no wet band (the view cannot be read): the contact draws nothing and saves nothing", () => {
		const r = rig({ band: false });
		r.line(0, 100, 0);
		expect(r.log).toEqual([]);
		expect(r.strokes()).toHaveLength(0);
	});

	it("a contact cut off before its lift (leaf switch, pointercancel) is saved with what was drawn", () => {
		const r = rig();
		r.path.down(ev(1, 0, 0, 0), false);
		r.path.move(ev(1, 40, 0, 8));
		r.path.move(ev(1, 80, 0, 16));
		r.path.cancel();
		expect(r.strokes()).toHaveLength(1);
		expect(r.records).toHaveLength(1);
		expect(r.path.active).toBeNull();
	});

	it("another pointer's moves do not join the stroke", () => {
		const r = rig();
		r.path.down(ev(1, 0, 0, 0), false);
		r.path.move(ev(1, 40, 0, 8));
		r.path.move(ev(7, 40, 300, 12));
		r.path.up(ev(1, 80, 0, 16));
		expect(r.strokes()[0]!.points.every((p) => p.y === 0)).toBe(true);
	});

	it("a pen lift ends the stroke as on notes: the last raw sample kept, then the release-travel cut", () => {
		const at: [number, number, number][] = [[0, 0.5, 0], [25, 0.5, 8], [50, 0.5, 16], [75, 0.5, 24], [100, 0.5, 32], [106, 0.01, 40], [112, 0.01, 48]];
		const r = rig();
		r.path.down(ev(1, at[0]![0], 0, at[0]![2], { pressure: at[0]![1] }), false);
		for (const [x, p, t] of at.slice(1)) r.path.move(ev(1, x, 0, t, { pressure: p }));
		r.path.up(ev(1, 113, 0, 56, { pressure: 0 }));
		const built = (end: (b: StrokeBuilder) => InkStroke[]) => {
			const b = new StrokeBuilder("pen", "#112233", 2, undefined, undefined);
			b.start(0, coarseGridFor("board", "pen", 2, 2 * SCALE));
			for (const [x, p, t] of at) b.add(x, 0, p, t, 0, 0);
			return end(b).map((s) => s.points);
		};
		const notes = built((b) => {
			b.flushRaw();
			return b.finishReleaseFiltered();
		});
		const plain = built((b) => {
			const s = b.finish();
			return s ? [s] : [];
		});
		expect(notes).toHaveLength(1);
		expect(plain).not.toEqual(notes);
		expect(r.strokes().map((s) => s.points)).toEqual(notes);
		expect(r.records).toHaveLength(1);
	});

	it("a pen's pointerup adds no point, as on notes: a firm line lifted 1 unit past its last move at pressure 0 ends on that move", () => {
		const r = rig();
		r.path.down(ev(1, 0, 0, 0), false);
		for (let x = 5; x <= 100; x += 5) r.path.move(ev(1, x, 0, x * 1.6));
		r.path.up(ev(1, 101, 0, 168, { pressure: 0 }));
		const b = new StrokeBuilder("pen", "#112233", 2, undefined, undefined);
		b.start(0, coarseGridFor("board", "pen", 2, 2 * SCALE));
		for (let x = 0; x <= 100; x += 5) b.add(x, 0, 0.5, x * 1.6, 0, 0);
		b.flushRaw();
		const notes = b.finishReleaseFiltered().map((s) => s.points);
		const got = r.strokes().map((s) => s.points);
		expect(got).toEqual(notes);
		const last = got[0]![got[0]!.length - 1];
		expect(last).toMatchObject({ x: 100, pressure: 0.5 });
	});

	it("a mouse keeps finish(), not the release-travel cut, and its pointerup is the stroke's last point", () => {
		const at: [number, number, number][] = [[0, 0.5, 0], [25, 0.5, 8], [50, 0.5, 16], [75, 0.5, 24], [100, 0.5, 32], [106, 0.01, 40], [112, 0.01, 48]];
		const mouse = { pointerType: "mouse" };
		const r = rig();
		r.path.down(ev(1, at[0]![0], 0, at[0]![2], { ...mouse, pressure: at[0]![1] }), false);
		for (const [x, p, t] of at.slice(1)) r.path.move(ev(1, x, 0, t, { ...mouse, pressure: p }));
		r.path.up(ev(1, 118, 0, 56, { ...mouse, pressure: 0 }));
		const built = (end: (b: StrokeBuilder) => InkStroke[]) => {
			const b = new StrokeBuilder("pen", "#112233", 2, undefined, "mouse");
			b.start(0, undefined);
			for (const [x, p, t] of at) b.add(x, 0, p, t, 0, 0);
			b.add(118, 0, 0, 56, 0, 0);
			return end(b).map((s) => s.points);
		};
		const plain = built((b) => {
			const s = b.finish();
			return s ? [s] : [];
		});
		const filtered = built((b) => {
			b.flushRaw();
			return b.finishReleaseFiltered();
		});
		expect(plain).toHaveLength(1);
		expect(filtered).not.toEqual(plain);
		expect(r.strokes().map((s) => s.points)).toEqual(plain);
	});

	it("a second down ends the contact in progress first: it is saved as its own undo step, then the new one draws", () => {
		const r = rig();
		r.path.down(ev(1, 0, 0, 0), false);
		r.path.move(ev(1, 40, 0, 8));
		r.path.move(ev(1, 80, 0, 16));
		r.path.down(ev(2, 0, 100, 24), false);
		expect(r.strokes()).toHaveLength(1);
		expect(r.records).toHaveLength(1);
		r.path.move(ev(2, 40, 100, 32));
		r.path.up(ev(2, 40, 100, 40));
		expect(r.strokes()).toHaveLength(2);
		expect(r.strokes()[0]!.points.every((p) => p.y === 0)).toBe(true);
		expect(r.records).toHaveLength(2);
	});

	it("a band whose two axes scale apart: the wet draws under the committed band's transform on both axes", () => {
		const fit = { backingW: 1501, backingH: 2099, tx: 0, ty: 0, sx: 1, sy: 1 } as BandFit;
		const r = rig({ fit });
		r.line(0, 100, 0);
		const committed = bandDrawTransform(REGION, fit);
		expect(committed[0]).not.toBe(committed[3]);
		const [sx, sy] = r.seen.dprs[0]!;
		const cam = r.seen.cams[0]!;
		expect([sx * cam.zoom, 0, 0, sy * cam.zoom, -cam.x * cam.zoom * sx, -cam.y * cam.zoom * sy]).toEqual(committed);
	});
});

describe("board pen path: eraser and the pen button", () => {
	it("the eraser tool takes strokes whole when the setting says whole: one undo step for the gesture, painted live", () => {
		const r = rig({ whole: true });
		r.line(0, 100, 0);
		r.line(0, 100, 300);
		const [a, b] = r.strokes();
		setTipMode("eraser");
		r.path.down(ev(1, 50, 60, 100), false);
		r.path.move(ev(1, 50, 30, 108));
		r.path.move(ev(1, 50, 0, 116));
		r.path.up(ev(1, 50, -20, 124));
		expect(r.lives).toEqual([1]);
		expect(r.strokes()).toEqual([b]);
		expect(r.log.slice(-3)).toEqual(["redraw:1", "save:1", "record:2->1"]);
		expect(r.records).toHaveLength(3);
		expect(r.records[2]!.before).toEqual([a, b]);
		expect(r.records[2]!.after).toEqual([b]);
	});

	it("a partial erase leaves the pieces where the stroke sat, under the strokes drawn after it", () => {
		const r = rig({ whole: false });
		r.line(0, 100, 0);
		r.line(0, 100, 300);
		const [a, b] = r.strokes();
		setTipMode("eraser");
		r.path.down(ev(1, 50, 0, 100), false);
		r.path.up(ev(1, 50, 0, 108));
		const after = r.strokes();
		expect(after).toHaveLength(3);
		expect(after[2]).toBe(b);
		expect(after.slice(0, 2).every((s) => s.id !== a!.id)).toBe(true);
		expect(Math.max(...after[0]!.points.map((p) => p.x))).toBeLessThan(50);
		expect(Math.min(...after[1]!.points.map((p) => p.x))).toBeGreaterThan(50);
	});

	it("the eraser radius is screen px: at zoom 2 a 10 px eraser reaches 5 board units, not 10", () => {
		const r = rig({ whole: true });
		r.line(0, 100, 0);
		setTipMode("eraser");
		r.path.down(ev(1, 50, 7.5, 100), false);
		r.path.up(ev(1, 50, 7.5, 108));
		expect(r.strokes()).toHaveLength(1);
		r.path.down(ev(1, 50, 3, 200), false);
		r.path.up(ev(1, 50, 3, 208));
		expect(r.strokes()).toHaveLength(0);
	});

	it("an erase that touches nothing writes nothing", () => {
		const r = rig();
		r.line(0, 100, 0);
		setTipMode("eraser");
		r.path.down(ev(1, 50, 200, 100), false);
		r.path.up(ev(1, 60, 200, 108));
		expect(r.records).toHaveLength(1);
		expect(r.log.filter((l) => l.startsWith("save:"))).toEqual(["save:1"]);
	});

	it("the pen's eraser end erases with the pen tool chosen", () => {
		const r = rig();
		r.line(0, 100, 0);
		r.path.down(ev(1, 50, 0, 100, { buttons: 32 }), false);
		r.path.up(ev(1, 50, 0, 108, { buttons: 0 }));
		expect(r.strokes()).toHaveLength(0);
	});

	it("the pen button erases when the pen button is set to erase", () => {
		const r = rig();
		r.line(0, 100, 0);
		setSideButtonErases(true);
		r.path.down(ev(1, 50, 0, 100), true);
		r.path.up(ev(1, 50, 0, 108));
		expect(r.strokes()).toHaveLength(0);
	});

	it("the pen button set to lasso draws and saves nothing (no lasso on a board in this cut)", () => {
		const r = rig();
		setSideButtonErases(false);
		r.path.down(ev(1, 0, 0, 0), true);
		r.path.move(ev(1, 50, 0, 8));
		r.path.up(ev(1, 100, 0, 16));
		expect(r.log).toEqual([]);
		expect(r.strokes()).toHaveLength(0);
	});

	it("the pen button set to lasso: no ink, nothing erased, and the board under the pen sees none of it; the lasso, pan and space tip modes, which the board's strip does not show, draw nothing and move nothing either", () => {
		const r = rig();
		r.line(0, 100, 0);
		const [a] = r.strokes();
		const logged = r.log.length;
		const frame = new EventTarget();
		const palm = { penStrokeStarted: () => undefined, penStrokeEnded: () => undefined, penHoverSeen: () => undefined, blocksNewTouch: () => false };
		new BoardPenRouter(frame, r.path, palm, () => 1000).mount();
		const board: string[] = [];
		for (const t of ["pointerdown", "pointermove", "pointerup", "click", "contextmenu"]) frame.addEventListener(t, () => board.push(t));
		const contact = (id: number, buttons: number) => {
			frame.dispatchEvent(domEv("pointerdown", ev(id, 40, 0, 100 * id, { buttons })));
			frame.dispatchEvent(domEv("pointermove", ev(id, 60, 0, 100 * id + 8, { buttons })));
			frame.dispatchEvent(domEv("pointerup", ev(id, 80, 0, 100 * id + 16, { buttons: 0 })));
		};
		setSideButtonErases(false);
		contact(2, 3);
		expect(board).toEqual([]);
		expect(r.strokes()).toEqual([a]);
		expect(r.records).toHaveLength(1);
		expect(r.log.slice(logged)).toEqual([]);
		expect(r.lives).toEqual([]);
		setTipMode("lasso");
		contact(3, 1);
		setTipMode("pan");
		contact(4, 1);
		setTipMode("space");
		contact(5, 1);
		expect(board, "the board under the pen saw a lasso, pan or space contact").toEqual([]);
		expect(r.strokes(), "a lasso, pan or space contact on a board made ink or erased").toEqual([a]);
		expect(r.records, "a lasso, pan or space contact on a board left an undo step").toHaveLength(1);
		expect(r.lives, "a lasso, pan or space contact on a board drew live").toEqual([]);
	});

	it("a mouse with the eraser mode held erases, through the same contact rule as the pen", () => {
		const r = rig();
		r.line(0, 100, 0);
		setTipMode("eraser");
		r.path.down(ev(2, 50, 0, 100, { pointerType: "mouse", buttons: 1 }), false);
		r.path.up(ev(2, 50, 0, 110, { pointerType: "mouse", buttons: 0 }));
		expect(r.strokes()).toEqual([]);
		expect(r.records).toHaveLength(2);
	});
});

describe("board pen path: the contact dot", () => {
	it("a held tap shows the nib dot at pen-down, before any move: drawn at the wet's contact width on the wet's scale, taken off at the first move, cleared at the lift after the band redraws", () => {
		const r = rig();
		r.path.down(ev(1, 10, 20, 0), false);
		expect(r.head.draws).toEqual([
			{ tool: "pen", cam: { x: REGION.x0, y: REGION.y0, zoom: 1 }, from: { x: 10, y: 20 }, to: { x: 10, y: 20 }, pressure: 0.5, hw: 1.25 },
		]);
		expect(r.head.events[0]).toBe(`pen:applyDpr:${BACKING_W / (REGION.x1 - REGION.x0)},${2100 / (REGION.y1 - REGION.y0)}`);
		const drawn = r.head.events.length;
		r.path.move(ev(1, 30, 20, 8));
		expect(r.head.events.slice(drawn).some((e) => e.startsWith("pen:clear:-x-"))).toBe(true);
		expect(r.head.draws).toHaveLength(1);
		r.path.up(ev(1, 30, 20, 16));
		const last = r.head.events[r.head.events.length - 1]!;
		expect(last).toMatch(/^pen:clearAll:500x700@\d+$/);
		const at = Number(last.split("@")[1]);
		expect(r.log.slice(0, at).slice(-2)).toEqual(["redraw:1", "pen:clear:500x700"]);
	});

	it("a band whose two axes scale apart: the dot draws under the committed band's transform on both axes, through the real head", () => {
		const fit = { backingW: 1501, backingH: 2099, tx: 0, ty: 0, sx: 1, sy: 1 } as BandFit;
		const pen = arcCanvas();
		const tail = new TailRenderer(pen.canvas);
		const r = rig({ fit, heads: { pen: tail, highlighter: tail } });
		r.path.down(ev(1, 10, 20, 0), false);
		const committed = bandDrawTransform(REGION, fit);
		expect(committed[0]).not.toBe(committed[3]);
		expect(pen.arcs.length, "the dot was drawn on the real head").toBeGreaterThan(0);
		const { m, x, y } = pen.arcs[0]!;
		expect([m[0], m[1], m[2], m[3]]).toEqual([committed[0], 0, 0, committed[3]]);
		expect(m[0]! * x + m[4]!).toBeCloseTo(committed[0] * 10 + committed[4], 9);
		expect(m[3]! * y + m[5]!).toBeCloseTo(committed[3] * 20 + committed[5], 9);
	});

	it("a highlighter's dot goes on the highlighter's head; an erase draws no dot", () => {
		const r = rig({ tool: "highlighter" });
		r.path.down(ev(1, 10, 20, 0), false);
		r.path.up(ev(1, 10, 20, 8));
		expect(r.head.draws.map((d) => d.tool)).toEqual(["highlighter"]);
		setTipMode("eraser");
		r.path.down(ev(2, 10, 20, 100), false);
		r.path.up(ev(2, 10, 20, 108));
		expect(r.head.draws).toHaveLength(1);
	});
});

describe("board pen path: the predicted tail", () => {
	const swipe = (r: ReturnType<typeof rig>) => {
		r.path.down(ev(1, 0, 20, 0), false);
		for (let i = 1; i <= 6; i++) r.path.move(ev(1, 5 * i, 20, 8 * i));
	};
	const lastTail = (r: ReturnType<typeof rig>) => r.head.tails[r.head.tails.length - 1]!;
	const reach = (r: ReturnType<typeof rig>) => {
		const t = lastTail(r);
		return t.points[t.points.length - 1]!.x - t.from.x;
	};

	it("prediction on: a tail runs ahead of the newest sample while the pen is down, on that tool's head, in the pen's colour at the wet's live width, each one cleared before the next", () => {
		setPrediction(true);
		const r = rig();
		swipe(r);
		expect(r.head.tails.length, "a tail was drawn").toBeGreaterThan(0);
		const t = lastTail(r);
		expect(t.tool).toBe("pen");
		expect(t.from).toEqual({ x: 30 - REGION.x0, y: 20 - REGION.y0 });
		expect(t.color).toBe("#112233");
		expect(t.width).toBe(3);
		expect(reach(r)).toBeGreaterThan(0);
		for (const p of t.points) expect(p.y).toBeCloseTo(t.from.y, 9);
		const order = r.head.events.map((e) => e.split("@")[0]).filter((e) => e === "pen:tail" || e === "pen:clear:-x-");
		for (let i = 1; i < order.length; i++) if (order[i] === "pen:tail") expect(order[i - 1], `event ${i}`).toBe("pen:clear:-x-");
	});

	it("prediction off: no tail is drawn, while drawing or at the lift", () => {
		setPrediction(false);
		const r = rig();
		swipe(r);
		r.path.up(ev(1, 31, 20, 56, { pressure: 0 }));
		expect(r.head.tails).toEqual([]);
		expect(r.strokes()).toHaveLength(1);
	});

	it("the lift, Boox mode off and on: the saved stroke holds the real samples only, no tail is drawn after it, and the tail goes after the band redraws and before the save (off: both canvases whole; on: the stroke's box and the head's)", () => {
		const b = new StrokeBuilder("pen", "#112233", 2, undefined, undefined);
		b.start(0, coarseGridFor("board", "pen", 2, 2 * SCALE));
		for (let i = 0; i <= 6; i++) b.add(5 * i, 20, 0.5, 8 * i, 0, 0);
		b.flushRaw();
		const real = b.finishReleaseFiltered().map((s) => s.points);
		for (const eink of [false, true]) {
			setPrediction(true);
			setPredictionEink(eink);
			const r = rig();
			swipe(r);
			const drawn = r.head.tails.length;
			expect(drawn, `a tail was up at the lift, Boox ${eink}`).toBeGreaterThan(0);
			r.path.up(ev(1, 31, 20, 56, { pressure: 0 }));
			expect(r.head.tails).toHaveLength(drawn);
			expect(r.strokes().map((s) => s.points)).toEqual(real);
			const last = r.head.events[r.head.events.length - 1]!;
			expect(last, `Boox ${eink}`).toMatch(eink ? /^pen:clear:-x-@\d+$/ : /^pen:clearAll:500x700@\d+$/);
			const at = Number(last.split("@")[1]);
			expect(r.log.slice(0, at).slice(-2)).toEqual(["redraw:1", eink ? "pen:clearStroke:500x700" : "pen:clear:500x700"]);
			expect(r.log.slice(at)).toEqual(["save:1", "record:0->1"]);
		}
	});

	it("Boox mode: the e-ink reach comes to the board", () => {
		setPrediction(true);
		const plain = rig();
		swipe(plain);
		expect(plain.head.tails.length).toBeGreaterThan(0);
		setPredictionEink(true);
		const eink = rig();
		swipe(eink);
		expect(eink.head.tails.length).toBeGreaterThan(0);
		expect(reach(eink)).toBeGreaterThan(reach(plain) * 1.5);
	});

	it("a tap at rest with the platform's guesses: the dot stays up while each tail is cleared for the next", () => {
		setPrediction(true);
		const r = rig();
		r.path.down(ev(1, 10, 20, 0), false);
		for (let i = 1; i <= 4; i++) {
			const x = 10 + 0.03 * i;
			const t = 2 * i;
			r.path.move(ev(1, x, 20, t, { getPredictedEvents: () => [ev(1, x + 0.05, 20, t + 4), ev(1, x + 0.1, 20, t + 8)] }));
		}
		expect(r.head.tails.length, "a tail was drawn while the dot was up").toBeGreaterThan(1);
		const dot = { tool: "pen", cam: { x: REGION.x0, y: REGION.y0, zoom: 1 }, from: { x: 10, y: 20 }, to: { x: 10, y: 20 }, pressure: 0.5, hw: 1.25 };
		expect(r.head.draws.length, "the dot was drawn again after a tail clear").toBe(r.head.tails.length);
		for (const d of r.head.draws) expect(d).toEqual(dot);
		const order = r.head.events.map((e) => e.split("@")[0]).filter((e) => e !== "pen:applyDpr:3,3");
		expect(order.slice(-3)).toEqual(["pen:clear:-x-", "pen:draw", "pen:tail"]);
	});

	it("a band whose two axes scale apart: the tail draws under the committed band's transform on both axes, through the real head", () => {
		setPrediction(true);
		const fit = { backingW: 1501, backingH: 2099, tx: 0, ty: 0, sx: 1, sy: 1 } as BandFit;
		const pen = pathCanvas();
		const tail = new TailRenderer(pen.canvas);
		const r = rig({ fit, heads: { pen: tail, highlighter: tail } });
		swipe(r);
		const committed = bandDrawTransform(REGION, fit);
		expect(committed[0]).not.toBe(committed[3]);
		const segs = pen.ops.flatMap((o, i) => (o.op === "moveTo" && pen.ops[i + 1]?.op === "lineTo" && pen.ops[i + 2]?.op !== "lineTo" ? [[o, pen.ops[i + 1]!] as const] : []));
		expect(segs.length, "the tail was drawn on the real head").toBeGreaterThan(0);
		const dev = (o: { m: number[]; x: number; y: number }) => ({ x: o.m[0]! * o.x + o.m[4]!, y: o.m[3]! * o.y + o.m[5]! });
		const x30 = committed[0] * 30 + committed[4];
		const y20 = committed[3] * 20 + committed[5];
		expect(segs.some(([a]) => Math.abs(dev(a).x - x30) < 1e-6 && Math.abs(dev(a).y - y20) < 1e-6), "a tail starts on the newest sample as the band draws it").toBe(true);
		for (const [a, b] of segs) {
			expect(dev(a).y).toBeCloseTo(y20, 6);
			expect(dev(b).y).toBeCloseTo(y20, 6);
		}
		expect(Math.max(...segs.map(([, b]) => dev(b).x))).toBeGreaterThan(x30);
	});
});
