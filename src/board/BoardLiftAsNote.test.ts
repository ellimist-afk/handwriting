import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CameraState } from "../camera/coordinates";
import { EXP7_PEN } from "../ink/PenStyle";
import type { InkStroke } from "../ink/Stroke";
import { coarseGridFor, StrokeBuilder } from "../ink/StrokeBuilder";
import { drawCommitted, drawStroke } from "../ink/StrokeRenderer";
import { TailRenderer } from "../ink/TailRenderer";
import { WetInkRenderer } from "../ink/WetInkRenderer";
import { predictionEnabled, setPrediction } from "../inline/StrokePrediction";
import { packPointsV2 } from "../model/PageData";
import type { BandCanvas } from "./BoardBand";
import { fitBand } from "./BoardBandFit";
import { BoardInkPath } from "./BoardInkPath";
import { boardHead, boardStyle, boardWet } from "./BoardTools";

type Shape = { kind: "poly"; pts: [number, number][] } | { kind: "disc"; x: number; y: number; r: number };
function recorder() {
	const shapes: Shape[] = [];
	let path: Shape[] = [];
	let cur: [number, number][] | null = null;
	const flush = () => { if (cur && cur.length >= 3) path.push({ kind: "poly", pts: cur }); cur = null; };
	const ctx = new Proxy({}, {
		get(_t, prop) {
			switch (prop) {
				case "beginPath": return () => { path = []; cur = null; };
				case "moveTo": return (x: number, y: number) => { flush(); cur = [[x, y]]; };
				case "lineTo": return (x: number, y: number) => { cur?.push([x, y]); };
				case "arc": return (x: number, y: number, r: number) => { flush(); path.push({ kind: "disc", x, y, r }); };
				case "fill": return () => { flush(); shapes.push(...path); path = []; };
				case "getContextAttributes": return () => ({ desynchronized: false });
				default: return () => undefined;
			}
		},
		set() { return true; },
	}) as unknown as CanvasRenderingContext2D;
	return { ctx, shapes, canvas: { getContext: () => ctx, width: 4000, height: 4000 } as unknown as HTMLCanvasElement };
}
function inPoly(px: number, py: number, pts: [number, number][]): boolean {
	let inside = false;
	for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
		const [xi, yi] = pts[i]!, [xj, yj] = pts[j]!;
		if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
	}
	return inside;
}
const covered = (shapes: Shape[], x: number, y: number) =>
	shapes.some(s => s.kind === "disc" ? Math.hypot(x - s.x, y - s.y) <= s.r : inPoly(x, y, s.pts));
const right = (shapes: Shape[]) => Math.max(...shapes.flatMap(s => s.kind === "disc" ? [s.x + s.r] : s.pts.map(p => p[0])));
function lift(t: { before: Shape[]; dry: Shape[] }, step = 0.1) {
	let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
	for (const s of [...t.before, ...t.dry]) {
		const ps = s.kind === "disc" ? [[s.x - s.r, s.y - s.r], [s.x + s.r, s.y + s.r]] : s.pts;
		for (const [x, y] of ps) { x0 = Math.min(x0, x!); y0 = Math.min(y0, y!); x1 = Math.max(x1, x!); y1 = Math.max(y1, y!); }
	}
	let onlySaved = 0;
	for (let x = x0; x <= x1; x += step) for (let y = y0; y <= y1; y += step) {
		if (covered(t.dry, x, y) && !covered(t.before, x, y)) onlySaved++;
	}
	return { dx: right(t.dry) - right(t.before), onlySavedPx2: onlySaved * step * step };
}

type S = { x: number; y: number; p: number; t: number };
const pointer = (s: S) => ({ pointerType: "pen", pointerId: 1, clientX: s.x, clientY: s.y, buttons: 1, button: 0,
	timeStamp: s.t, tiltX: 0, tiltY: 0, pressure: s.p } as PointerEvent);
const COLOR = "#123456";

function board(samples: S[], dpr: number) {
	const w = recorder(), h = recorder();
	const wet = boardWet(w.canvas as unknown as BandCanvas);
	const head = boardHead(h.canvas as unknown as BandCanvas);
	const region = { x0: 0, y0: 0, x1: 400, y1: 300 };
	const fit = fitBand({ x: 0, y: 0, w: 400 * dpr, h: 300 * dpr }, 1, dpr, 10_000_000)!;
	let saved: readonly InkStroke[] = [];
	let dry: Shape[] = [];
	const path = new BoardInkPath({
		toBoard: (x, y) => ({ x, y }), scale: () => 1, dpr: () => dpr,
		wetFit: () => ({ region, fit }), wet: () => wet, head: () => head,
		nib: () => ({ tool: "pen", width: 2, color: COLOR }), style: boardStyle,
		strokes: () => saved, save: (after) => { saved = after; }, record: () => undefined,
		redraw: (after) => {
			const c = recorder();
			drawCommitted(c.ctx, { x: 0, y: 0, zoom: 1 }, after, 400, 300, true, "pen", false, { backing: dpr, dpr });
			dry = c.shapes;
		},
		live: () => undefined, eraserRadiusPx: () => 10, eraseWholeStrokes: () => true,
	});
	const evs = samples.map(pointer);
	path.down(evs[0]!, false);
	for (const e of evs.slice(1)) path.move(e);
	const before = [...w.shapes, ...h.shapes];
	const last = evs[evs.length - 1]!;
	path.up({ ...last, pressure: 0, buttons: 0, timeStamp: last.timeStamp + 8 } as PointerEvent);
	return { before, dry, saved };
}

function note(samples: S[], dpr: number) {
	const cam: CameraState = { x: 0, y: 0, zoom: 1 };
	const style = { ...EXP7_PEN, color: COLOR, baseWidth: 2 };
	const wetRec = recorder(), tailRec = recorder(), comRec = recorder();
	const wet = new WetInkRenderer(wetRec.canvas, false);
	wet.smooth = true;
	wet.shape = true;
	const tail = new TailRenderer(tailRec.canvas);
	const b = new StrokeBuilder("pen", COLOR, 2);
	b.start(samples[0]!.t, coarseGridFor("note", "pen", dpr, dpr));
	let first = true, moved = false;
	for (const s of samples) {
		const pt = b.add(s.x, s.y, s.p, s.t, 0, 0);
		if (!pt) continue;
		if (first) {
			wet.beginStroke(pt, style, false, b.resolvedPressureProfile);
			tail.drawHead(cam, style, pt, pt, pt.pressure, wet.contactHalfWidth(style, pt.pressure));
			first = false;
		} else {
			wet.appendPoint(cam, style, pt);
			moved = true;
		}
	}
	const head = moved ? wet.head() : undefined;
	if (head) {
		tailRec.shapes.length = 0;
		tail.drawHead(cam, style, head.from, head.to, head.pressure, wet.liveHalfWidth(style, head.pressure));
	}
	b.flushRaw();
	const saved = b.finishReleaseFiltered();
	for (const s of saved) drawStroke(comRec.ctx, cam, s, undefined, true, false);
	return { before: [...wetRec.shapes, ...tailRec.shapes], dry: comRec.shapes, saved };
}

const SETS: [string, S[]][] = [
	["M2", [10, 17, 13, 21, 20, 10, 23, 11, 15].map((y, i) => ({ x: 10 + i * 8, y, p: 0.3 + i / 22, t: 8 * i }))],
	["M3", [0, 25, 50, 75, 100, 106, 112].map((x, i) => ({ x: x + 10, y: 30, p: x > 100 ? 0.01 : 0.5, t: 8 * i }))],
	["M4", Array.from({ length: 11 }, (_, i) => ({ x: 10 + i * 4, y: 30, p: 0.6, t: 8 * i }))],
];
const packed = (strokes: readonly InkStroke[]) =>
	strokes.map((s) => ({ tool: s.tool, color: s.color, width: s.width, points: packPointsV2(s.points) }));

const prediction = predictionEnabled();
beforeEach(() => setPrediction(false));
afterEach(() => setPrediction(prediction));

describe("E: a board saves what a note saves", () => {
	for (const [name, samples] of SETS) {
		for (const dpr of [1, 2]) {
			it(`E pin, ${name} at ratio ${dpr}: the board's saved strokes pack to the note path's bytes`, () => {
				const b = board(samples, dpr).saved, n = note(samples, dpr).saved;
				expect(n.length).toBeGreaterThan(0);
				expect(packed(b)).toEqual(packed(n));
			});
		}
	}
});

describe("E: a board's lift changes what a note's lift changes", () => {
	it("E lift, M4 at ratio 2: a steady line grows nothing at the lift, as on a note", () => {
		const samples = SETS[2]![1];
		const n = lift(note(samples, 2));
		expect(Math.abs(n.dx)).toBeLessThan(0.01);
		expect(n.onlySavedPx2).toBe(0);
		const b = lift(board(samples, 2));
		expect(Math.abs(b.dx)).toBeLessThan(0.01);
		expect(b.onlySavedPx2).toBe(0);
	});
});
