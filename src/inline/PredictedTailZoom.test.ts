import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mountOverlay, type MountedOverlay } from "./mountRig.test.util";
import { resetTipModeForTest } from "./TipMode";
import { resetLatencyEstimate } from "../ink/LatencyEstimate";
import { setPrediction, setPredictionEink } from "./StrokePrediction";
import { setDiagnosticsEnabled } from "../diag/DiagSwitch";
import { clearInlinePenTrace, formatInlinePenTrace } from "./InlinePenRouterTrace";
import type { PenSample } from "../input/PointerRouter";

type Pen = Record<string, unknown> & {
	penDown(s: PenSample, ev: unknown): void;
	penRaw(s: PenSample[], ev: unknown): void;
	penUp(ev?: unknown): void;
};

interface Tail {
	fromX: number;
	fromY: number;
	points: PenSample[];
}

const ORIGIN = { x: 60, y: 60 };

const penEv = (t: number) =>
	({ pointerType: "pen", buttons: 1, button: 0, pointerId: 7, timeStamp: t, clientX: 0, clientY: 0 }) as unknown;

function arm(m: MountedOverlay, scale: number) {
	const o = m.o as Pen;
	o.cssScale = scale;
	let offered: PenSample[] = [];
	let asked = 0;
	const router = o.router as { predictedSamples(ev: unknown): PenSample[] };
	router.predictedSamples = () => {
		asked++;
		return offered;
	};
	const tails: Tail[] = [];
	const tail = o.tail as { draw(fromX: number, fromY: number, points: readonly PenSample[], ...rest: unknown[]): void };
	const realDraw = tail.draw.bind(tail);
	tail.draw = (fromX, fromY, points, ...rest) => {
		tails.push({ fromX, fromY, points: points.map((p) => ({ ...p })) });
		realDraw(fromX, fromY, points, ...rest);
	};
	const at = (gx: number, gy: number, t: number): PenSample => ({
		x: ORIGIN.x + gx / scale,
		y: ORIGIN.y + gy / scale,
		pressure: 0.5,
		timestamp: t,
		tiltX: 0,
		tiltY: 0,
	});
	const glass = (d: number) => d * scale;
	return {
		o,
		tails,
		at,
		glass,
		offer: (s: PenSample[]) => void (offered = s),
		asked: () => asked,
	};
}

function reach(t: Tail, glass: (d: number) => number): number {
	const tip = t.points[t.points.length - 1]!;
	return glass(Math.hypot(tip.x - t.fromX, tip.y - t.fromY));
}

interface ArmResult {
	scale: number;
	reachGlass: number;
	towardOldEnd: string[];
	firstMovesAsked: number;
	oldEndGlass: number;
	laterTail: Tail | undefined;
	laterOffered: PenSample[];
}

function twoStrokes(scale: number): ArmResult {
	const m = mountOverlay(`tip-zoom/arm-${scale}.md`);
	try {
		const a = arm(m, scale);
		const { o, at } = a;

		o.penDown(at(0, 0, 0), penEv(0));
		const one = Array.from({ length: 8 }, (_, i) => at((i + 1) * 6, 0, (i + 1) * 4));
		a.offer([at(30, 0, 20), at(36, 0, 24), at(42, 0, 28)]);
		o.penRaw(one.slice(0, 4), penEv(16));
		a.offer([at(54, 0, 36), at(60, 0, 40), at(66, 0, 44)]);
		const before = a.tails.length;
		o.penRaw(one.slice(4), penEv(32));
		const lastOfOne = a.tails.length > before ? a.tails[a.tails.length - 1] : undefined;
		o.penUp(penEv(40));
		const oldEnd = one[one.length - 1]!;

		const down = at(50, -6, 400);
		o.penDown(down, penEv(400));
		const two = Array.from({ length: 5 }, (_, i) => at(50 + (i + 1) * 1.5, -6, 400 + (i + 1) * 4));
		a.offer([{ ...oldEnd, timestamp: 414 }]);
		const askedBefore = a.asked();
		const firstFrom = a.tails.length;
		o.penRaw(two.slice(0, 3), penEv(412));
		const firstMoves = a.tails.slice(firstFrom);
		const newestFirst = two[2]!;
		const oldEndGlass = a.glass(Math.hypot(oldEnd.x - newestFirst.x, oldEnd.y - newestFirst.y));
		const towardOldEnd = firstMoves
			.filter((t) => {
				const tip = t.points[t.points.length - 1]!;
				return Math.hypot(tip.x - oldEnd.x, tip.y - oldEnd.y) < Math.hypot(t.fromX - oldEnd.x, t.fromY - oldEnd.y) - 1e-9;
			})
			.map((t) => {
				const tip = t.points[t.points.length - 1]!;
				return `from (${a.glass(t.fromX - ORIGIN.x).toFixed(1)},${a.glass(t.fromY - ORIGIN.y).toFixed(1)}) to (${a.glass(tip.x - ORIGIN.x).toFixed(1)},${a.glass(tip.y - ORIGIN.y).toFixed(1)}) glass px`;
			});
		const firstMovesAsked = a.asked() - askedBefore;

		const laterOffered = [at(59, -6, 424), at(60.5, -6, 428)];
		a.offer(laterOffered);
		const laterFrom = a.tails.length;
		o.penRaw(two.slice(3), penEv(420));
		const laterTail = a.tails.length > laterFrom ? a.tails[a.tails.length - 1] : undefined;
		o.penUp(penEv(430));

		return {
			scale,
			reachGlass: lastOfOne ? reach(lastOfOne, a.glass) : 0,
			towardOldEnd,
			firstMovesAsked,
			oldEndGlass,
			laterTail,
			laterOffered,
		};
	} finally {
		m.destroy();
	}
}

beforeEach(() => {
	resetTipModeForTest();
	resetLatencyEstimate();
	setPrediction(true);
	setPredictionEink(false);
});
afterEach(() => {
	setDiagnosticsEnabled(false);
	clearInlinePenTrace();
	resetTipModeForTest();
});

describe("the guessed tip at 800%", () => {
	it("draws no tail toward the stroke before at a stroke's first moves, and reaches no farther on the glass than at 100%", () => {
		const r800 = twoStrokes(8);
		const r100 = twoStrokes(1);
		const log = (r: ArmResult) =>
			`${r.scale * 100}%: stroke one reach=${r.reachGlass.toFixed(2)} glass px; stroke two first moves asked=${r.firstMovesAsked}, old end ${r.oldEndGlass.toFixed(2)} glass px away, toward it: [${r.towardOldEnd.join("; ")}]; later tail=${r.laterTail ? r.laterTail.points.length : "none"} points`;
		const summary = `${log(r800)} | ${log(r100)}`;
		console.log(`guessed tip cell: ${summary}`);

		for (const r of [r800, r100]) {
			expect(r.firstMovesAsked, summary).toBeGreaterThan(0);
			expect(r.oldEndGlass, summary).toBeLessThan(10);
			expect(r.reachGlass, summary).toBeGreaterThan(0);
		}

		expect(r800.towardOldEnd, summary).toEqual([]);
		expect(r100.towardOldEnd, summary).toEqual([]);
		expect(r800.reachGlass, summary).toBeLessThanOrEqual(r100.reachGlass + 1e-9);
		expect(r100.laterTail?.points.map((p) => [p.x, p.y]), summary).toEqual(r100.laterOffered.map((p) => [p.x, p.y]));
	});

	it("writes one row per stroke for the browser's points at its first moves, only with diagnostics on", () => {
		const rows = () =>
			formatInlinePenTrace()
				.split("\n")
				.filter((line) => /ms {2}pred-first-moves /.test(line));
		setDiagnosticsEnabled(false);
		clearInlinePenTrace();
		twoStrokes(8);
		expect(rows(), "no row with diagnostics off").toEqual([]);

		setDiagnosticsEnabled(true);
		clearInlinePenTrace();
		twoStrokes(8);
		const got = rows();
		expect(got, got.join("\n")).toHaveLength(2);
		expect(got[0]).toContain("zoom 800%");
		expect(got[1]).toMatch(/points 3, dropped 1 \(farthest 8\.\d px\), taken 2 \(farthest \d+\.\d px\)/);
	});
});
