import { afterEach, describe, expect, it } from "vitest";
import type { CameraState } from "../camera/coordinates";
import { HIGHLIGHTER_ALPHA, HIGHLIGHTER_PEN } from "../ink/PenStyle";
import type { InkStroke, InkTool } from "../ink/Stroke";
import { TailRenderer } from "../ink/TailRenderer";
import { setPrediction } from "../inline/StrokePrediction";
import { BoardBand, type BandCanvas } from "./BoardBand";
import { bandDrawFrame, fitBand } from "./BoardBandFit";
import { type BoardHead, BoardInkPath } from "./BoardInkPath";
import { boardHead, boardStyle, boardWet } from "./BoardTools";

type Shape = { kind: "poly"; pts: [number, number][]; op: string } | { kind: "disc"; x: number; y: number; r: number; op: string };

function recorder() {
	const shapes: Shape[] = [];
	let path: Shape[] = [];
	let cur: [number, number][] | null = null;
	let op = "source-over";
	const stack: string[] = [];
	const flush = () => {
		if (cur && cur.length >= 3) path.push({ kind: "poly", pts: cur, op });
		cur = null;
	};
	const ctx = new Proxy(
		{},
		{
			get(_t, prop) {
				switch (prop) {
					case "globalCompositeOperation": return op;
					case "save": return () => void stack.push(op);
					case "restore": return () => void (op = stack.pop() ?? "source-over");
					case "beginPath": return () => { path = []; cur = null; };
					case "moveTo": return (x: number, y: number) => { flush(); cur = [[x, y]]; };
					case "lineTo": return (x: number, y: number) => { cur?.push([x, y]); };
					case "arc": return (x: number, y: number, r: number) => { flush(); path.push({ kind: "disc", x, y, r, op }); };
					case "fill": return () => { flush(); for (const s of path) shapes.push({ ...s, op }); path = []; };
					case "getContextAttributes": return () => ({ desynchronized: false });
					default: return () => undefined;
				}
			},
			set(_t, prop, v) {
				if (prop === "globalCompositeOperation") op = String(v);
				return true;
			},
		}
	) as unknown as CanvasRenderingContext2D;
	return { ctx, shapes, canvas: { getContext: () => ctx, width: 4000, height: 4000, style: {} } as unknown as HTMLCanvasElement };
}

function inPoly(px: number, py: number, pts: [number, number][]): boolean {
	let inside = false;
	for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
		const [xi, yi] = pts[i]!, [xj, yj] = pts[j]!;
		if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
	}
	return inside;
}
const hits = (s: Shape, x: number, y: number) => (s.kind === "disc" ? Math.hypot(x - s.x, y - s.y) <= s.r : inPoly(x, y, s.pts));
function inkAt(shapes: Shape[], x: number, y: number): boolean {
	let ink = false;
	for (const s of shapes) if (hits(s, x, y)) ink = s.op !== "destination-out";
	return ink;
}

const pointer = (x: number, y: number, t: number, buttons = 1) =>
	({ pointerType: "pen", pointerId: 1, clientX: x, clientY: y, buttons, button: 0, timeStamp: t, tiltX: 0, tiltY: 0, pressure: buttons ? 0.5 : 0 }) as PointerEvent;

afterEach(() => setPrediction(false));

const NIBS: Record<"highlighter" | "pen", { tool: InkTool; width: number; color: string }> = {
	highlighter: { tool: "highlighter", width: 12, color: "#ffd60a" },
	pen: { tool: "pen", width: 3, color: "#1e66f5" },
};

function held(kind: "highlighter" | "pen", opts: { lift?: boolean; head?: (h: TailRenderer) => BoardHead } = {}) {
	setPrediction(false);
	const w = recorder(), h = recorder();
	const wet = boardWet(w.canvas as unknown as BandCanvas);
	const tail = boardHead(h.canvas as unknown as BandCanvas);
	const head = opts.head ? opts.head(tail) : tail;
	const region = { x0: 0, y0: 0, x1: 400, y1: 300 };
	const fit = fitBand({ x: 0, y: 0, w: 400, h: 300 }, 1, 1, 10_000_000)!;
	const frame = bandDrawFrame(region, fit);
	let saved: readonly InkStroke[] = [];
	const path = new BoardInkPath({
		toBoard: (x, y) => ({ x, y }), scale: () => 1, dpr: () => 1,
		wetFit: () => ({ region, fit }), wet: () => wet, head: () => head,
		nib: () => NIBS[kind], style: boardStyle,
		strokes: () => saved, save: (after) => { saved = after; }, record: () => undefined,
		redraw: () => undefined, live: () => undefined, eraserRadiusPx: () => 10, eraseWholeStrokes: () => true,
	});
	path.down(pointer(40, 100, 0), false);
	for (let i = 1; i <= 6; i++) path.move(pointer(40 + i * 20, 100, i * 16));
	h.shapes.length = 0;
	path.move(pointer(40 + 7 * 20, 100, 7 * 16));
	const end = wet.stripEnd();
	const at = end ? { x: end.x - frame.x, y: end.y - frame.y, hw: end.hw } : null;
	const headShapes = [...h.shapes];
	if (opts.lift) path.up(pointer(40 + 7 * 20, 100, 8 * 16, 0));
	return { w, h, headShapes, at, saved: () => saved };
}

describe("no ink twice: a held highlighter's tip on a board", () => {
	it("premise: the board's highlighter wet canvas and its head canvas are two canvases, each washed", () => {
		const fakeCanvas = (): BandCanvas => ({ width: 300, height: 150, style: {} as CSSStyleDeclaration, getContext: () => recorder().ctx }) as unknown as BandCanvas;
		const band = new BoardBand({
			board: { canvasEl: { appendChild: <T>(x: T) => x } } as never,
			makeLayer: () => ({ style: {} as CSSStyleDeclaration, appendChild: <T>(x: T) => x, remove: () => undefined }),
			makeCanvas: fakeCanvas,
			dpr: () => 1,
		} as never);
		expect(band.highlightWet).not.toBe(band.highlightHead);
		expect(band.highlightWet.style.opacity).toBe(String(HIGHLIGHTER_ALPHA));
		expect(band.highlightHead.style.opacity).toBe(String(HIGHLIGHTER_ALPHA));
		expect(band.penHead.style.opacity, "a pen's head carries no wash").not.toBe(String(HIGHLIGHTER_ALPHA));
	});

	it("control: the cut the note path makes (TailRenderer.cutDisc) leaves no head ink at the strip's end", () => {
		const h = recorder();
		const tail = new TailRenderer(h.canvas);
		const cam: CameraState = { x: 0, y: 0, zoom: 1 };
		const end = { x: 100, y: 50, hw: 6 };
		tail.drawHead(cam, HIGHLIGHTER_PEN, { x: 100, y: 50 }, { x: 110, y: 50 }, 0.5, 6);
		expect(inkAt(h.shapes, 100, 50), "premise: the head covers the strip end before the cut").toBe(true);
		tail.cutDisc(cam, end, { from: { x: 100, y: 50 }, to: { x: 110, y: 50 } });
		expect(inkAt(h.shapes, 100, 50), "after the cut").toBe(false);
	});

	it("the board path leaves no head ink over the strip's end disc, so that disc shows the wash once", () => {
		const out = held("highlighter");
		expect(out.at, "premise: a strip is painted").not.toBeNull();
		const { x, y } = out.at!;
		expect(inkAt(out.w.shapes, x, y), "premise: the wet strip shows its end disc there").toBe(true);
		expect(out.headShapes.filter((s) => s.op !== "destination-out").length, "premise: the live head was drawn this move").toBeGreaterThan(0);
		expect(inkAt(out.headShapes, x, y) && inkAt(out.w.shapes, x, y), "head ink over the strip's end disc on a second washed canvas").toBe(false);
		const ahead = Array.from({ length: 40 }, (_, i) => x + out.at!.hw + 1 + i).some((ax) => inkAt(out.headShapes, ax, y));
		expect(ahead, "the tip ahead of the disc is still drawn").toBe(true);
	});

	it("control: a pen's live tip is not cut (its canvases carry no wash)", () => {
		const out = held("pen");
		expect(out.at, "premise: a strip is painted").not.toBeNull();
		const { x, y } = out.at!;
		expect(out.headShapes.some((s) => s.op === "destination-out"), "no cut on a pen's head").toBe(false);
		expect(inkAt(out.headShapes, x, y), "the pen's head covers the strip end, as before").toBe(true);
	});

	it("control: the stroke after the lift is the one the same input saves with no cut at all", () => {
		const cut = held("highlighter", { lift: true }).saved();
		const uncut = held("highlighter", {
			lift: true,
			head: (t) => ({
				applyDpr: (sx, sy) => t.applyDpr(sx, sy),
				clear: (cw, ch) => t.clear(cw, ch),
				clearAll: (cw, ch) => t.clearAll(cw, ch),
				drawHead: (...a) => t.drawHead(...a),
				draw: (...a) => t.draw(...a),
				setDiscScreen: (s) => t.setDiscScreen(s),
			}),
		}).saved();
		expect(cut.length).toBe(1);
		const strip = (s: InkStroke) => ({ ...s, id: "x", createdAt: 0 });
		expect(JSON.stringify(cut.map(strip))).toBe(JSON.stringify(uncut.map(strip)));
	});
});
