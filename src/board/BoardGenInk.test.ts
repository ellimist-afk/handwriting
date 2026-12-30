import { writeFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import type { CameraState } from "../camera/coordinates";
import { setInkShaping } from "../ink/InkShape";
import { DEFAULT_PEN, type PenStyle } from "../ink/PenStyle";
import type { InkStroke } from "../ink/Stroke";
import { StrokeBuilder } from "../ink/StrokeBuilder";
import { drawCommitted } from "../ink/StrokeRenderer";
import type { BandCanvas } from "./BoardBand";
import type { BandFit } from "./BoardBandFit";
import { BoardInkPath, type BoardInkPathHost } from "./BoardInkPath";
import { boardHead, boardWet } from "./BoardTools";

declare const process: { env: Record<string, string | undefined> };
const CAM: CameraState = { x: 0, y: 0, zoom: 1 };
type Arc = { x: number; y: number; r: number };

afterEach(() => setInkShaping(true));

function recCtx(dpr: number, width = 1, height = 1) {
	const arcs: Arc[] = [];
	const ops: string[] = [];
	const num = (v: unknown) => (typeof v === "number" ? Number(v.toFixed(9)) : v);
	const ctx = new Proxy({} as CanvasRenderingContext2D, {
		get(_t, prop) {
			if (prop === "getContextAttributes") return () => ({ desynchronized: false });
			return (...args: unknown[]) => {
				ops.push(`${String(prop)}(${JSON.stringify(args.map(num))})`);
				if (prop === "arc") arcs.push({ x: args[0] as number, y: args[1] as number, r: args[2] as number });
			};
		},
		set(_t, prop, value) {
			ops.push(`${String(prop)}=${JSON.stringify(num(value))}`);
			return true;
		},
	});
	const win = { devicePixelRatio: dpr, CSS: { supports: (p: string) => p === "translate" } };
	const canvas = { width, height, style: {}, ownerDocument: { defaultView: win }, getContext: () => ctx, setCssStyles: () => undefined, getBoundingClientRect: () => ({ left: 0, top: 0, width, height }) };
	return { ctx, arcs, ops, canvas };
}

const THIN: PenStyle = { ...DEFAULT_PEN, color: "#000", baseWidth: 0.02 };
const SAMPLES: readonly (readonly [number, number])[] = [[10, 10], [11, 10], [12, 10.5], [12.5, 11.5], [12.5, 12.5], [12, 13.5], [11, 14]];

function newStroke(samples = SAMPLES): InkStroke {
	const b = new StrokeBuilder("pen", "#000", THIN.baseWidth, undefined, undefined, "uniform");
	b.start(0);
	let t = 0;
	for (const [x, y] of samples) b.add(x, y, 0.5, (t += 8));
	return b.finish()!;
}

function oldStroke(s: InkStroke): InkStroke {
	const { gen: _gen, ...rest } = s as InkStroke & { gen?: number };
	return rest as InkStroke;
}

function band(strokes: InkStroke[], kx: number, dpr: number) {
	const rec = recCtx(dpr);
	rec.ctx.setTransform(kx, 0, 0, kx, 0, 0);
	drawCommitted(rec.ctx, CAM, strokes, 400, 300, true, "pen", false, { backing: kx, dpr });
	return rec;
}

const ends = (s: InkStroke, arcs: Arc[]) => {
	const a = s.points[0]!, b = s.points[s.points.length - 1]!;
	return arcs.filter((r) => (r.x === a.x && r.y === a.y) || (r.x === b.x && r.y === b.y));
};

describe("a board's committed ink at board zoom 8 (backing kx 8, dpr 1)", () => {
	it("a new stroke's end discs take the 0.03125 floor; an old stroke with no gen keeps 0.25", () => {
		const fresh = newStroke();
		const old = oldStroke(fresh);
		const b = band([old], 8, 1);
		if (process.env.HW_BOARD_OLD_INK_LOG) writeFileSync(process.env.HW_BOARD_OLD_INK_LOG, b.ops.join("\n") + "\n");
		expect(fresh.gen, "premise: the builder marks new ink").toBe(1);
		expect("gen" in old, "premise: the old stroke has no gen field").toBe(false);
		const a = band([fresh], 8, 1);
		const freshEnds = ends(fresh, a.arcs), oldEnds = ends(old, b.arcs);
		expect(freshEnds.length, "premise: end discs painted").toBeGreaterThan(0);
		expect(oldEnds.length, "premise: end discs painted").toBeGreaterThan(0);
		for (const e of freshEnds) expect(e.r, "new ink end disc, board px").toBeCloseTo(0.03125, 12);
		for (const e of oldEnds) expect(e.r, "old ink end disc, board px").toBe(0.25);
	});
});

describe("a board's live ink, thin stroke at high zoom: no disc bigger than the lift's, as in notes", () => {
	const HAIRPIN: readonly (readonly [number, number])[] = [...SAMPLES, [11.2, 14], [11, 14], [10, 15]];
	for (const [kx, dpr] of [[16, 2], [8, 1]] as const) {
		it(`backing kx ${kx}, dpr ${dpr}: the pen path's live discs are within 0.5 device px of the kept stroke's`, () => {
			setInkShaping(true);
			const scale = kx / dpr;
			const wetRec = recCtx(dpr, 400 * kx, 300 * kx);
			const headRec = recCtx(dpr, 400 * kx, 300 * kx);
			const wet = boardWet(wetRec.canvas as unknown as BandCanvas);
			const head = boardHead(headRec.canvas as unknown as BandCanvas);
			const fit = { backingW: 400 * kx, backingH: 300 * kx, screenW: 400 * kx, screenH: 300 * kx, tx: 0, ty: 0, sx: 1, sy: 1, budgetCut: false } as BandFit;
			let saved: readonly InkStroke[] = [];
			const host: BoardInkPathHost = {
				toBoard: (x, y) => ({ x: x / scale, y: y / scale }),
				scale: () => scale,
				dpr: () => dpr,
				wetFit: () => ({ region: { x0: 0, y0: 0, x1: 400, y1: 300 }, fit }),
				wet: () => wet,
				head: () => head,
				nib: () => ({ tool: "pen", color: "#000", width: THIN.baseWidth }),
				style: () => THIN,
				strokes: () => saved,
				save: (after) => void (saved = after),
				record: () => undefined,
				redraw: () => undefined,
				live: () => undefined,
				eraserRadiusPx: () => 10,
				eraseWholeStrokes: () => true,
			};
			const path = new BoardInkPath(host);
			const pen = (x: number, y: number, t: number) => ({ pointerId: 1, clientX: x * scale, clientY: y * scale, pressure: 0.5, timeStamp: t, pointerType: "pen", buttons: 1, button: 0, tiltX: 0, tiltY: 0 }) as unknown as PointerEvent;
			const [x0, y0] = HAIRPIN[0]!;
			path.down(pen(x0, y0, 0), false);
			let t = 0;
			for (const [x, y] of HAIRPIN.slice(1)) path.move(pen(x, y, (t += 8)));
			path.up(pen(10, 15, t + 8));
			expect(saved.length, "premise: the lift saved one stroke").toBe(1);
			const stroke = saved[0]!;
			expect(stroke.gen, "premise: new ink").toBe(1);
			const kept = band([stroke], kx, dpr);
			const notDot = (a: Arc) => !(a.x === x0 && a.y === y0);
			const wetArcs = wetRec.arcs, headArcs = headRec.arcs.filter(notDot);
			expect(wetArcs.length, "premise: the live strip painted discs").toBeGreaterThan(0);
			const biggest = (arcs: Arc[]) => Math.max(THIN.baseWidth / 2, ...arcs.map((a) => a.r));
			const wetR = biggest(wetArcs), headR = biggest(headArcs), keptR = biggest(kept.arcs);
			const liveR = Math.max(wetR, headR);
			expect(Math.abs(liveR - keptR) * kx, `live: wet ${wetR}, head ${headR}; kept ${keptR} board px; in device px`).toBeLessThanOrEqual(0.5);
		});
	}
});
