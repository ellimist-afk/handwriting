import { beforeEach, describe, expect, it, vi } from "vitest";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { drawnBox, ribbonOf } from "../ink/StrokeOutline";
import type { InkOp } from "../inline/InkHistory";
import { resetTipModeForTest, setTipMode } from "../inline/TipMode";
import type { PenSample } from "../input/PointerRouter";
import type { PageBox } from "./PageMap";
import { clearInkClipboard, copyInk } from "../inline/InkClipboard";

const probe = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("./PdfViewerProbe", () => ({ probeViewer: () => probe.current, viewerCanvasOf: () => null }));
import { PdfInkController } from "./PdfInkController";
import { applyOp } from "./PdfInkHistory";
import { setPdfPageSizeSource } from "./PdfInkSelection";
import { PdfInkStore } from "./PdfInkStore";

declare const setImmediate: (run: () => void) => unknown;
const SCALE = 2;
const sample = (x: number, y: number): PenSample => ({ x, y, pressure: 0.5, timestamp: 0, tiltX: 0, tiltY: 0 });

function mark(id: string, x: number, y: number, page = 1, size = 10): InkStroke {
	const points = [0, size / 2, size].map((v) => ({ x: x + v, y: y + v, pressure: 0.5, t: v }));
	return { id, points, bbox: computeBBox(points, 2), tool: "pen", color: "#000000", width: 2, createdAt: 0, page };
}

function highlight(id: string, x: number, y: number, page = 1): InkStroke {
	const points = [0, 50, 100].map((v) => ({ x: x + v, y, pressure: 0.5, t: v }));
	return { id, points, bbox: computeBBox(points, 32), tool: "highlighter", color: "#ffd60a", width: 16, createdAt: 0, page };
}

interface Rig { widthPx?: number; heightPx?: number; ink?: InkStroke[]; synthetic?: boolean; unloaded?: boolean }

function rig({ widthPx = 600, heightPx = 800, ink: seed = [mark("picked", 100, 100)], synthetic = false, unloaded = false }: Rig = {}) {
	let ink = seed;
	const ops: InkOp[] = [];
	const context = new Proxy<Record<PropertyKey, unknown>>({}, { get: (set, key) => (key in set ? set[key] : () => undefined) });
	const boxes: PageBox[] = [1, 2].map((pageNumber) => ({ pageNumber, leftPx: 0, topPx: (pageNumber - 1) * (heightPx + 10), widthPx, heightPx }));
	const scroller = { scrollLeft: 0, scrollTop: 0, classList: { add() {}, remove() {} }, querySelector: () => null };
	probe.current = { scroller, scaleFactor: SCALE, scaleSource: "test", pages: boxes.map((b) => ({ ...b, hasCanvas: !unloaded || b.pageNumber === 1 })) };
	const frames = new Map<number, () => void>();
	let next = 0;
	const win = {
		devicePixelRatio: 1, clearTimeout() {}, setTimeout: () => 0,
		requestAnimationFrame: (fn: () => void) => { frames.set(++next, fn); return next; },
		cancelAnimationFrame: (id: number) => frames.delete(id),
	};
	const said: string[] = [];
	const controller = new PdfInkController({} as HTMLElement, win as unknown as Window,
		(page) => ink.filter((s) => s.page === page), () => "pdf-b", () => ink,
		(op) => { ops.push(op); ink = applyOp(ink, op); }, () => {}, (m) => said.push(m), () => {}, () => synthetic);
	const pen = controller as unknown as {
		boundScroller: unknown; wetOn(page: number): unknown; cameraFor(box: PageBox): unknown; viewTurn(): number | null;
		penDown(s: PenSample, ev?: PointerEvent): void; penRaw(s: PenSample[]): void; penUp(ev?: PointerEvent): void;
		historyStep(redo: boolean): boolean; spaceLineY: number | null; history: { undo?: unknown };
	};
	pen.boundScroller = scroller;
	pen.wetOn = () => ({ wetCanvas: { getContext: () => context }, wet: { clear: () => {} } });
	pen.cameraFor = () => ({ x: 0, y: 0, zoom: SCALE });
	const flush = () => { const pending = [...frames.values()]; frames.clear(); pending.forEach((fn) => fn()); };
	const loop = (left: number, top: number, right: number, bottom: number): void => {
		pen.penDown(sample(left, top), { buttons: 2, button: 2, pointerType: "pen" } as PointerEvent);
		pen.penRaw([sample(right, top), sample(right, bottom), sample(left, bottom), sample(left, top)]);
		pen.penUp();
		expect(controller.hasSelection, "premise: the loop chose nothing").toBe(true);
	};
	const contact = (points: [number, number][]): void => {
		pen.penDown(sample(...points[0]!));
		for (const p of points.slice(1)) {
			pen.penRaw([sample(...p)]);
			flush();
		}
		pen.penUp();
		flush();
	};
	return { controller, pen, loop, contact, ops, said, ink: () => ink, moves: () => ops.filter((op) => op.type === "move") };
}

function past(s: InkStroke, w = 300, h = 400): Record<string, number> {
	const over = (n: number) => Math.max(0, Math.round(n * 1e4) / 1e4);
	const b = drawnBox(s);
	return { left: over(-b.x), top: over(-b.y), right: over(b.x + b.width - w), bottom: over(b.y + b.height - h) };
}
const WHOLE = { left: 0, top: 0, right: 0, bottom: 0 };
const find = (ink: InkStroke[], id: string): InkStroke => ink.find((s) => s.id === id)!;
const boxOfPoints = (s: InkStroke) => computeBBox(s.points, s.width);

beforeEach(() => {
	resetTipModeForTest();
	clearInkClipboard();
});

describe("the box the ink shows in", () => {
	it("a highlighter reaches half its drawn width each side, well inside its padded box", () => {
		const s = highlight("h", 100, 200);
		const b = drawnBox(s);
		expect([b.x, b.y, b.width, b.height].map((n) => Math.round(n * 1e6) / 1e6)).toEqual([92.4, 192.4, 115.2, 15.2]);
		expect(s.bbox).toEqual({ x: 68, y: 168, width: 164, height: 64 });
	});

	it("a line of one width reaches half that width each side", () => {
		const s: InkStroke = { ...mark("u", 100, 100), width: 4, widthMode: "uniform" };
		expect(drawnBox(s)).toEqual({ x: 98, y: 98, width: 14, height: 14 });
	});

	it("a pen line's is the box of the line as it is drawn, thin ends and all", () => {
		const points = Array.from({ length: 41 }, (_, i) => ({ x: 100 + i * 2, y: 100, pressure: 0.5, t: i * 8 }));
		const s: InkStroke = { ...mark("p", 0, 0), width: 2.2, points, bbox: computeBBox(points, 4.4) };
		const line = ribbonOf(s), b = drawnBox(s);
		const edges = [Math.min(...line.map((p) => p.x - p.hw)), Math.min(...line.map((p) => p.y - p.hw)), Math.max(...line.map((p) => p.x + p.hw)), Math.max(...line.map((p) => p.y + p.hw))];
		for (const [i, n] of [b.x, b.y, b.x + b.width, b.y + b.height].entries()) expect(Math.abs(n - edges[i]!), `side ${i}`).toBeLessThan(0.1);
	});

	it("a stroke with no points answers its own box", () => {
		const s: InkStroke = { ...mark("e", 0, 0), points: [], bbox: { x: 1, y: 2, width: 3, height: 4 } };
		expect(drawnBox(s)).toEqual({ x: 1, y: 2, width: 3, height: 4 });
	});
});

describe("a lasso drag stops with the ink at its page's edge", () => {
	const drags: [string, [number, number], Partial<Record<"left" | "top" | "right" | "bottom", number>>][] = [
		["down onto the next page", [205, 1205], { bottom: 400 }],
		["into the gap below the page", [205, 805], { bottom: 400 }],
		["past the right edge", [1400, 205], { right: 300 }],
		["past the left edge", [-900, 205], { left: 0 }],
		["past the top edge", [205, -900], { top: 0 }],
		["past the bottom right corner", [1400, 1500], { bottom: 400, right: 300 }],
	];
	for (const [name, to, edge] of drags) {
		it(`${name}: the ink is whole on page 1, against the edge, as one step`, () => {
			const r = rig();
			r.loop(150, 150, 250, 250);
			r.contact([[205, 205], to]);
			const s = find(r.ink(), "picked");
			expect(s.page).toBe(1);
			expect(past(s), "the drag left ink past its page's edge").toEqual(WHOLE);
			const b = drawnBox(s);
			if (edge.bottom !== undefined) expect(b.y + b.height).toBeCloseTo(edge.bottom, 6);
			if (edge.right !== undefined) expect(b.x + b.width).toBeCloseTo(edge.right, 6);
			if (edge.left !== undefined) expect(b.x).toBeCloseTo(edge.left, 6);
			if (edge.top !== undefined) expect(b.y).toBeCloseTo(edge.top, 6);
			expect(r.moves(), "one step in history, and what it says is where the ink is").toHaveLength(r.ops.length);
			expect(s.points[0]!.x - s.bbox.x, "the box moved with the points").toBeCloseTo(100 - find([mark("picked", 100, 100)], "picked").bbox.x, 6);
			expect(boxOfPoints(s).width).toBeCloseTo(boxOfPoints(mark("picked", 100, 100)).width, 6);
		});
	}

	it("a pen that goes over the next page and comes back has the ink under it again", () => {
		const r = rig();
		r.loop(150, 150, 250, 250);
		r.contact([[205, 205], [205, 700], [205, 1205], [205, 1000], [205, 405]]);
		const s = find(r.ink(), "picked");
		expect(s.points[0]!.y, "the ink did not come back with the pen").toBeCloseTo(200, 6);
		expect(s.points[0]!.x).toBeCloseTo(100, 6);
	});

	it("several strokes stop together, so the ink keeps its shape", () => {
		const r = rig({ ink: [mark("high", 80, 80), mark("low", 100, 110)] });
		r.loop(150, 150, 250, 260);
		r.contact([[205, 205], [205, 1205]]);
		const high = find(r.ink(), "high"), low = find(r.ink(), "low");
		expect(drawnBox(low).y + drawnBox(low).height).toBeCloseTo(400, 6);
		expect(low.points[0]!.y - high.points[0]!.y, "the strokes slid into each other").toBeCloseTo(30, 6);
	});

	it("ink already part way past an edge may come back in and never goes further out", () => {
		const r = rig({ ink: [mark("picked", 294, 100)] });
		const before = find(r.ink(), "picked");
		expect(past(before).right, "premise: part way past the right edge").toBeGreaterThan(0);
		r.loop(560, 150, 640, 250);
		r.contact([[595, 205], [900, 205]]);
		expect(find(r.ink(), "picked").points[0]!.x, "it went further out").toBeCloseTo(294, 6);
		r.contact([[595, 205], [495, 205]]);
		expect(find(r.ink(), "picked").points[0]!.x, "it did not come back in").toBeCloseTo(244, 6);
	});

	it("a highlighter near the left edge, whose padded box is past it, is dragged as the pen goes until its ink is at the edge", () => {
		const r = rig({ ink: [highlight("picked", 20, 100)] });
		expect(find(r.ink(), "picked").bbox.x, "premise: the padded box is past the edge").toBeLessThan(0);
		r.loop(30, 150, 260, 250);
		r.contact([[120, 200], [108, 200]]);
		expect(find(r.ink(), "picked").points[0]!.x, "it could not be dragged closer to the edge").toBe(14);
		r.contact([[108, 200], [-900, 200]]);
		expect(find(r.ink(), "picked").points[0]!.x, "it did not stop with its ink at the edge").toBeCloseTo(7.6, 6);
		expect(past(find(r.ink(), "picked"))).toEqual(WHOLE);
	});

	it("control: a drag that stays on the page is the pen's own steps, to the last bit", () => {
		const path: [number, number][] = [[205, 205], [211.3, 219.7], [250.1, 333.3], [399.9, 401.7], [203.7, 407.1]];
		let from = { x: 205 / SCALE, y: 205 / SCALE }, dx = 0, dy = 0;
		for (const [x, y] of path.slice(1)) {
			const p = { x: x / SCALE, y: y / SCALE };
			dx += p.x - from.x;
			dy += p.y - from.y;
			from = p;
		}
		const r = rig();
		r.loop(150, 150, 250, 250);
		r.contact(path);
		const steps = r.moves() as Extract<InkOp, { type: "move" }>[];
		const start = mark("picked", 100, 100);
		let x = start.points[0]!.x, y = start.points[0]!.y;
		for (const op of steps) {
			x += op.dx;
			y += op.dy;
		}
		expect([find(r.ink(), "picked").points[0]!.x, find(r.ink(), "picked").points[0]!.y]).toEqual([x, y]);
		expect([x - 100, y - 100], "premise: the live steps add up to the pen's way").toEqual([expect.closeTo(dx, 9), expect.closeTo(dy, 9)]);
		expect(steps.map((op) => [op.dx, op.dy]), "a step is not the pen's own").toEqual(path.slice(1).map(([px, py], i) => [px / SCALE - path[i]![0] / SCALE, py / SCALE - path[i]![1] / SCALE]));
	});
});

describe("an Insert space drag stops with the ink at its page's edge", () => {
	beforeEach(() => setTipMode("space"));

	it("down past the page's bottom: the ink is whole on the page, at its bottom, and the line stopped with it", () => {
		const r = rig({ ink: [mark("above", 100, 20), mark("picked", 100, 100), mark("last", 100, 200)] });
		r.pen.penDown(sample(100, 160));
		r.pen.penRaw([sample(100, 500)]);
		r.pen.penRaw([sample(100, 1700)]);
		const line = r.pen.spaceLineY;
		r.pen.penUp();
		const last = find(r.ink(), "last");
		expect(past(last), "the drag left ink past its page's edge").toEqual(WHOLE);
		expect(drawnBox(last).y + drawnBox(last).height).toBeCloseTo(400, 6);
		const moved = last.points[0]!.y - 200;
		expect(find(r.ink(), "picked").points[0]!.y, "the rows below the line did not move together").toBeCloseTo(100 + moved, 6);
		expect(line, "the line left the ink it pushes").toBeCloseTo(80 + moved, 6);
		expect(find(r.ink(), "above").points[0]!.y, "ink above the line moved").toBe(20);
	});

	it("up past the page's top: the ink is whole on the page, at its top", () => {
		const r = rig();
		r.contact([[100, 160], [100, -900]]);
		const s = find(r.ink(), "picked");
		expect(past(s), "the drag left ink past its page's edge").toEqual(WHOLE);
		expect(drawnBox(s).y).toBeCloseTo(0, 6);
	});

	it("a highlighter on the last line, whose padded box is past the bottom, does not hold the rows above it still", () => {
		const r = rig({ ink: [mark("picked", 100, 350), highlight("last", 100, 385)] });
		const { bbox } = find(r.ink(), "last");
		expect(bbox.y + bbox.height, "premise: the padded box is past the bottom").toBeGreaterThan(400);
		r.contact([[100, 600], [100, 612]]);
		expect([find(r.ink(), "picked").points[0]!.y, find(r.ink(), "last").points[0]!.y], "Insert space moved nothing").toEqual([356, 391]);
		r.contact([[100, 600], [100, 1700]]);
		expect(find(r.ink(), "last").points[0]!.y, "it did not stop with its ink at the bottom").toBeCloseTo(392.4, 6);
		expect(find(r.ink(), "picked").points[0]!.y).toBeCloseTo(357.4, 6);
	});

	it("control: a drag that stays on the page is the pen's own steps, to the last bit", () => {
		const r = rig();
		const ys = [160, 203.3, 377.7, 301.1];
		r.contact(ys.map((y) => [100, y]));
		const steps = r.moves() as Extract<InkOp, { type: "move" }>[];
		expect(steps.map((op) => [op.dx, op.dy])).toEqual(ys.slice(1).map((y, i) => [0, y / SCALE - ys[i]! / SCALE]));
	});
});

describe("undo of a drag the page's edge stopped", () => {
	function stored(ink: InkStroke[]) {
		const r = rig({ ink });
		const id = "pdf-b", pdf = new PdfInkStore();
		pdf.replaceAll(id, ink);
		Object.assign(r.controller, {
			allStrokes: () => pdf.strokes(id),
			strokes: (page: number) => pdf.strokes(id).filter((s) => s.page === page),
			onOp: (op: InkOp, mode?: string) => {
				const next = applyOp(pdf.strokes(id), op);
				if (mode === "live") pdf.replaceAllLive(id, next);
				else pdf.replaceAll(id, next);
			},
			linkHost: () => ({ store: pdf }),
		});
		return { ...r, ink: () => [...pdf.strokes(id)] };
	}
	const drags: [string, "lasso" | "space", [number, number][]][] = [
		["a lasso drag past the bottom", "lasso", [[205, 205], [211.3, 419.7], [207.9, 1205.1]]],
		["a lasso drag past the bottom right corner and part of the way back", "lasso", [[205, 205], [433.3, 519.7], [1400.7, 1500.3], [571.1, 777.7]]],
		["a lasso drag past the top left corner", "lasso", [[205, 205], [133.3, 119.7], [-700.7, -500.3]]],
		["an Insert space drag past the bottom", "space", [[100, 160], [100, 377.7], [100, 1700.3]]],
		["an Insert space drag past the top", "space", [[100, 160], [100, 133.3], [100, -900.7]]],
	];
	for (const [name, mode, path] of drags) {
		it(`${name}: undo puts the ink back to the last bit, and redo puts it at the edge again`, () => {
			const r = stored([mark("picked", 100.123, 100.456), mark("other", 100.123, 20.789, 2)]);
			const before = structuredClone(r.ink());
			if (mode === "space") setTipMode("space");
			else r.loop(150, 150, 250, 250);
			r.contact(path);
			const moved = structuredClone(r.ink());
			expect(moved, "premise: the drag moved the ink").not.toEqual(before);
			expect(past(find(moved, "picked")), "the drag left ink past its page's edge").toEqual(WHOLE);
			expect(r.pen.historyStep(false), "premise: the drag was one step").toBe(true);
			expect(r.ink(), "undo did not put the ink back exactly").toEqual(before);
			expect(r.pen.historyStep(false), "the drag left a second step").toBe(false);
			expect(r.pen.historyStep(true), "premise: a redo").toBe(true);
			expect(r.ink(), "redo did not put the ink at the edge again").toEqual(moved);
		});
	}
});

describe("a paste lands on its page", () => {
	const paste = (r: ReturnType<typeof rig>): InkStroke[] => {
		const before = new Set(r.ink().map((s) => s.id));
		r.controller.pasteFromClipboard();
		return r.ink().filter((s) => !before.has(s.id));
	};
	const onTop = (a: InkStroke, b: InkStroke) => a.points.every((p, i) => Math.hypot(p.x - b.points[i]!.x, p.y - b.points[i]!.y) < 1);

	it("ink from low on a tall page, pasted into a PDF whose page is shorter, is whole on that page, and the notice is true", () => {
		expect(copyInk([mark("src", 100, 350)], "pdf-a", null, "pdf", "a.pdf")).toBe(1);
		const r = rig({ heightPx: 400, ink: [] });
		const [s] = paste(r);
		expect(past(s!, 300, 200), "the paste is past its page's edge, and says it was pasted").toEqual(WHOLE);
		expect(s!.points[0]!.x, "it slid along the page as well").toBeCloseTo(100, 6);
		expect(r.said).toEqual(["Handwriting: pasted 1 stroke"]);
	});

	it("ink at the bottom of a page, pasted back into its PDF again and again, stays whole on the page", () => {
		const src = mark("src", 100, 386);
		expect(copyInk([src], "pdf-b", null, "pdf", null)).toBe(1);
		const r = rig({ ink: [src] });
		for (let i = 0; i < 20; i++) expect(past(paste(r)[0]!), `paste ${i + 1} is past its page's edge`).toEqual(WHOLE);
	});

	it("ink in the bottom right corner, pasted back three times, never lies on ink already there", () => {
		const src = mark("src", 286, 386);
		expect(copyInk([src], "pdf-b", null, "pdf", null)).toBe(1);
		const r = rig({ ink: [src] });
		const all = [src];
		for (let i = 0; i < 3; i++) {
			const [s] = paste(r);
			expect(past(s!), `paste ${i + 1} is past its page's edge`).toEqual(WHOLE);
			expect(all.some((other) => onTop(other, s!)), `paste ${i + 1} is drawn over ink already there`).toBe(false);
			all.push(s!);
		}
	});

	it("a set bigger than the page it is pasted on is scaled down to it: every stroke is on the page", () => {
		const set = [mark("tl", 10, 10), mark("tr", 580, 10), mark("bl", 10, 780), mark("br", 580, 780), mark("mid", 300, 400)];
		expect(copyInk(set, "pdf-a", null, "pdf", "a.pdf")).toBe(5);
		const r = rig({ ink: [] });
		const landed = paste(r);
		expect(landed).toHaveLength(5);
		for (const [i, s] of landed.entries()) expect(past(s), `${set[i]!.id} is past its page's edge`).toEqual(WHOLE);
		const k = landed[0]!.width / 2;
		expect(k, "it was not scaled down").toBeLessThan(1);
		expect(landed[4]!.points[0]!.x - landed[0]!.points[0]!.x, "the set lost its shape").toBeCloseTo(290 * k, 6);
		expect(landed[4]!.points[0]!.y - landed[0]!.points[0]!.y, "the set lost its shape").toBeCloseTo(390 * k, 6);
	});

	it("a page shown on its side is measured upright: ink low on it is not moved", () => {
		expect(copyInk([mark("src", 100, 350)], "pdf-a", null, "pdf", "a.pdf")).toBe(1);
		const r = rig({ widthPx: 800, heightPx: 600, ink: [] });
		r.pen.viewTurn = () => 90;
		const [s] = paste(r);
		expect([s!.points[0]!.x, s!.points[0]!.y]).toEqual([100, 350]);
	});

	it("a highlighter whose ink shows inside the page, its padded box past the left and the bottom edge, lands as it was copied, to the last bit", () => {
		const src = highlight("src", 10.123, 385.456);
		expect(src.bbox.x, "premise: the padded box is past the left edge").toBeLessThan(0);
		expect(copyInk([src, mark("with", 40.7, 300.3)], "pdf-a", null, "pdf", "a.pdf")).toBe(2);
		const [h, m] = paste(rig({ ink: [] }));
		expect(h!.points.map((p) => [p.x, p.y]), "ink that shows inside the page was moved").toEqual(src.points.map((p) => [p.x, p.y]));
		expect(h!.bbox).toEqual(src.bbox);
		expect([m!.points[0]!.x, m!.points[0]!.y]).toEqual([40.7, 300.3]);
	});

	it("a highlighter past the left edge slides in until its ink is at the edge", () => {
		expect(copyInk([highlight("src", -30, 100)], "pdf-a", null, "pdf", "a.pdf")).toBe(1);
		const [s] = paste(rig({ ink: [] }));
		expect(s!.points[0]!.x).toBeCloseTo(7.6, 6);
		expect(s!.points[0]!.y).toBe(100);
	});

	it("a paste the PDF does not take is not said to be pasted", () => {
		expect(copyInk([mark("src", 100, 100)], "pdf-a", null, "pdf", "a.pdf")).toBe(1);
		const r = rig({ ink: [], synthetic: true });
		expect(paste(r)).toEqual([]);
		expect(r.said).toEqual([]);
	});

	describe("a page the viewer has not loaded yet, whose box is still page 1's size", () => {
		const settled = () => new Promise<void>((done) => { setImmediate(done); });
		function opening(size: { wPt: number; hPt: number } | null | Error) {
			const r = rig({ ink: [], unloaded: true });
			const pane = Object.assign(r.controller, { mounted: true });
			const asked: number[] = [];
			setPdfPageSizeSource(r.controller, async (page) => {
				asked.push(page);
				if (size instanceof Error) throw size;
				return size;
			});
			return { ...r, pane, asked, stored: () => [...r.controller.pageSize.keys()] };
		}

		it("shorter than page 1: ink low on it is whole on the page it will be, and page 1's size is not kept for it", async () => {
			expect(copyInk([mark("src", 100, 350, 2)], "pdf-a", null, "pdf", "a.pdf")).toBe(1);
			const r = opening({ wPt: 300, hPt: 200 });
			r.controller.pasteFromClipboard();
			await settled();
			expect(r.ink(), "the paste did not land").toHaveLength(1);
			const s = r.ink()[0]!;
			expect(past(s, 300, 200), "the paste is past the edge of the page it is on").toEqual(WHOLE);
			expect(s.page).toBe(2);
			expect([r.asked, r.stored()], "a size was kept for a page not loaded yet").toEqual([[2], []]);
			expect(r.said).toEqual(["Handwriting: pasted 1 stroke"]);
			expect(r.ops, "the paste is not one step").toHaveLength(1);
		});

		it("taller than page 1: ink low on it lands where it was copied from, to the last bit", async () => {
			expect(copyInk([mark("src", 100.123, 700.456, 2)], "pdf-a", null, "pdf", "a.pdf")).toBe(1);
			const r = opening({ wPt: 300, hPt: 800 });
			r.controller.pasteFromClipboard();
			await settled();
			expect(r.ink().map((s) => [s.points[0]!.x, s.points[0]!.y]), "it was brought onto a page of page 1's size").toEqual([[100.123, 700.456]]);
			expect(r.stored()).toEqual([]);
		});

		it("ink on both pages: each is brought onto its own page", async () => {
			expect(copyInk([mark("one", 100, 350), mark("two", 100, 350, 2)], "pdf-a", null, "pdf", "a.pdf")).toBe(2);
			const r = opening({ wPt: 300, hPt: 200 });
			r.controller.pasteFromClipboard();
			await settled();
			const [one, two] = r.ink();
			expect([one!.points[0]!.x, one!.points[0]!.y], "the ink on page 1 moved").toEqual([100, 350]);
			expect(past(two!, 300, 200)).toEqual(WHOLE);
			expect(r.stored()).toEqual([1]);
		});

		for (const [name, answer] of [["gives no size", null], ["fails to read", new Error("no page")]] as const) {
			it(`a PDF that ${name}: the ink lands as it was copied, and page 1's size is not kept`, async () => {
				expect(copyInk([mark("src", 100, 700, 2)], "pdf-a", null, "pdf", "a.pdf")).toBe(1);
				const r = opening(answer);
				r.controller.pasteFromClipboard();
				await settled();
				expect(r.ink().map((s) => [s.points[0]!.x, s.points[0]!.y])).toEqual([[100, 700]]);
				expect(r.stored()).toEqual([]);
			});
		}

		it("the pane closes while the PDF is asked: the ink is pasted as it was copied, once, and said", async () => {
			expect(copyInk([mark("src", 100, 350, 2)], "pdf-a", null, "pdf", "a.pdf")).toBe(1);
			const r = opening({ wPt: 300, hPt: 200 });
			r.controller.pasteFromClipboard();
			r.controller.unmount();
			await settled();
			expect(r.ink().map((s) => [s.page, s.points[0]!.x, s.points[0]!.y])).toEqual([[2, 100, 350]]);
			expect(r.said).toEqual(["Handwriting: pasted 1 stroke"]);
		});

		it("the size is read off the PDF the leaf shows, and any missing step answers nothing", async () => {
			const { readPdfPageSize } = await vi.importActual<typeof import("./PdfViewerProbe")>("./PdfViewerProbe");
			const root = {} as HTMLElement;
			const doc = { getPage: async (n: number) => ({ getViewport: ({ scale }: { scale: number }) => ({ width: 100 * n * scale, height: 50 * scale }) }) };
			const view = (viewer: unknown) => ({ containerEl: root, viewer: { child: { pdfViewer: viewer } } });
			expect(await readPdfPageSize(view({ pdfViewer: { pdfDocument: doc } }), root, 3)).toEqual({ wPt: 300, hPt: 50 });
			expect(await readPdfPageSize(view({ pdfDocument: doc, pdfViewer: {} }), root, 2)).toEqual({ wPt: 200, hPt: 50 });
			expect(await readPdfPageSize(view({ pdfViewer: { pdfDocument: doc } }), {} as HTMLElement, 3), "another pane's view").toBeNull();
			expect(await readPdfPageSize(view({ pdfViewer: {} }), root, 3)).toBeNull();
			expect(await readPdfPageSize(null, root, 3)).toBeNull();
			const failing = { getPage: async () => { throw new Error("no page"); } };
			expect(await readPdfPageSize(view({ pdfViewer: { pdfDocument: failing } }), root, 3)).toBeNull();
		});
	});

	it("control: ink that fits its page pastes as before, 16 further each time into its own PDF, to the last bit", () => {
		const src = mark("src", 100.123, 100.456);
		expect(copyInk([src], "pdf-b", null, "pdf", null)).toBe(1);
		const r = rig({ ink: [src] });
		for (const n of [1, 2]) {
			const [s] = paste(r);
			expect(s!.points.map((p) => [p.x, p.y]), `paste ${n}`).toEqual(src.points.map((p) => [p.x + 16 * n, p.y + 16 * n]));
			expect(s!.bbox).toEqual({ ...src.bbox, x: src.bbox.x + 16 * n, y: src.bbox.y + 16 * n });
			expect(s!.width).toBe(src.width);
		}
		expect(r.said).toEqual(["Handwriting: pasted 1 stroke", "Handwriting: pasted 1 stroke"]);
	});
});
