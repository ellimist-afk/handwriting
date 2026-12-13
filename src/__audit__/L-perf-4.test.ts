/**
 * Audit probe L-perf-4: the PDF eraser's per-sample work must not scale with
 * ink the nib cannot reach (strokes on OTHER pages of the document).
 *
 * Harness copied from src/pdf/PdfInkController.test.ts: the real
 * PdfInkController, only the viewer probe stubbed. The stroke sources and the
 * op sink are main.ts's own wiring (main.ts:1241-1285) over the REAL
 * PdfInkStore and REAL applyOp: strokes(page) = pdfStore.strokesOnPage,
 * allStrokes = pdfStore.strokes, sink = applyLivePage for the eraser's page-local
 * live op, applyOp + replaceAllLive/replaceAll for the rest.
 *
 * Page-2 strokes carry counting getters on `page` and `id`. A page-1 eraser
 * cannot touch them, so a correct eraser reads them O(1) times per gesture,
 * not per coalesced sample. Asserts CORRECT behaviour: red only if every
 * sample walks the whole document (strokesOnPage filter, applyOp copies).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { InkStroke, computeBBox } from "../ink/Stroke";
import { PenSample } from "../input/PointerRouter";
import { resetTipModeForTest, setTipMode } from "../inline/TipMode";
import { setEraserRadiusPx, setEraserWholeStrokes } from "../inline/InkOverlay";

class NoopObserver {
	observe(): void {}
	unobserve(): void {}
	disconnect(): void {}
}
const g = globalThis as unknown as Record<string, unknown>;
g.ResizeObserver ??= NoopObserver;
g.MutationObserver ??= NoopObserver;

const probe = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("../pdf/PdfViewerProbe", () => ({
	probeViewer: () => probe.current,
	viewerCanvasOf: () => null,
}));

import { PdfInkController } from "../pdf/PdfInkController";
import { PdfInkStore } from "../pdf/PdfInkStore";
import { applyOp } from "../pdf/PdfInkHistory";
import type { InkOp } from "../inline/InkHistory";

const SCALE = 2; // css px per page point
const DOC = "doc-1";

function sample(x: number, y: number): PenSample {
	return { x, y, pressure: 0.5, timestamp: 0, tiltX: 0, tiltY: 0 };
}

/** A page-1 stroke along page-point y, from x0 to x1, a point every 2 units. */
function line(id: string, y: number, x0: number, x1: number, page = 1): InkStroke {
	const points = [];
	for (let x = x0, i = 0; x <= x1; x += 2, i++) points.push({ x, y, pressure: 0.5, t: i * 8 });
	return { id, tool: "pen", color: "#000000", width: 2, points, bbox: computeBBox(points, 2), createdAt: 0, page };
}

const counter = { reads: 0 };

/** A page-2 stroke whose `page` and `id` reads are counted. */
function farStroke(i: number, counted: boolean): InkStroke {
	const base = line(`far-${i}`, 50 + (i % 300), 20, 26, 2);
	if (!counted) return base;
	const { id, page, ...rest } = base;
	const s = { ...rest } as InkStroke;
	Object.defineProperty(s, "page", { enumerable: true, get: () => (counter.reads++, page) });
	Object.defineProperty(s, "id", { enumerable: true, get: () => (counter.reads++, id) });
	return s;
}

interface Pen {
	penDown(s: PenSample): void;
	penRaw(s: PenSample[]): void;
	penUp(): void;
}

/** The far page-2 ink, built once so a timed cell can reuse it instead of allocating it again on every drag. */
function farInk(farCount: number, counted: boolean): InkStroke[] {
	const far: InkStroke[] = [];
	for (let i = 0; i < farCount; i++) far.push(farStroke(i, counted));
	return far;
}

function build(farCount: number, counted: boolean, shared?: InkStroke[]) {
	const store = new PdfInkStore(); // no host = session-memory mode
	const page1 = [
		line("hitme", 50, 20, 280), // the stroke the hit drag runs along
		line("p1-a", 350, 200, 280),
		line("p1-b", 380, 200, 280),
	];
	const far = shared ?? farInk(farCount, counted);
	store.replaceAll(DOC, [...far, ...page1]);
	const ops: { op: InkOp; mode: string }[] = [];
	probe.current = {
		scroller: {
			scrollLeft: 0,
			scrollTop: 0,
			classList: { add: () => {}, remove: () => {} },
			querySelector: () => null,
		},
		scaleFactor: SCALE,
		scaleSource: "test",
		pages: [{ pageNumber: 1, leftPx: 0, topPx: 0, widthPx: 600, heightPx: 800, hasCanvas: true }],
	};
	const win = { devicePixelRatio: 1, clearTimeout: () => {}, setTimeout: () => 0, requestAnimationFrame: () => 0 };
	const controller = new PdfInkController(
		{} as HTMLElement,
		win as unknown as Window,
		(page) => store.strokesOnPage(DOC, page), // main.ts:1241-1246
		() => DOC,
		() => store.strokes(DOC), // main.ts:1255-1259
		(op, mode) => {
			// main.ts:1260-1285
			ops.push({ op, mode: mode ?? "commit" });
			// The eraser's page-local live op goes to the page alone, as main.ts routes it.
			if (mode === "live-page") {
				store.applyLivePage(op.path, op);
				return;
			}
			const next = applyOp(store.strokes(op.path), op);
			if (mode === "live") store.replaceAllLive(op.path, next);
			else store.replaceAll(op.path, next);
		}
	);
	return { store, ops, controller, pen: controller as unknown as Pen };
}

const K = 64; // coalesced samples in one drag
const BATCH = 4; // ~240 Hz pen at 60 fps

/** Drag the nib along content-px y from x0, 4 content px (2 page units) a sample. */
function drag(pen: Pen, x0: number, y: number): void {
	pen.penDown(sample(x0, y));
	dragSamples(pen, x0, y);
}

/** The coalesced samples of a drag whose pen-down has already happened. */
function dragSamples(pen: Pen, x0: number, y: number): void {
	counter.reads = 0;
	for (let i = 0; i < K; i += BATCH) {
		const batch: PenSample[] = [];
		for (let j = 0; j < BATCH; j++) batch.push(sample(x0 + 4 * (i + j + 1), y));
		pen.penRaw(batch);
	}
}

/** Per far-ink size: the median call and each drag's slowest call, in ms. */
type PerCallRun = Record<number, { median: number; slowest: number[] }>;

/** What grew from 1k to 50k far strokes within one run, as ratios with no ms limit; [] when nothing grew. */
function perCallGrowth(run: PerCallRun): string[] {
	const near = run[1000]!;
	const far = run[50000]!;
	const grew: string[] = [];
	if (!(far.median < 2 * Math.max(near.median, 0.005))) grew.push(`median call ${far.median} ms at 50k, ${near.median} ms at 1k`);
	// The slowest call of the quietest drag at each size.
	const nearSlowest = Math.min(...near.slowest);
	const farSlowest = Math.min(...far.slowest);
	if (!(farSlowest < 4 * Math.max(nearSlowest, 0.025))) grew.push(`slowest call ${farSlowest} ms at 50k, ${nearSlowest} ms at 1k`);
	return grew;
}

const mapRun = (run: PerCallRun, f: (far: number, r: PerCallRun[number]) => PerCallRun[number]): PerCallRun =>
	Object.fromEntries(Object.entries(run).map(([far, r]) => [far, f(Number(far), r)]));

/** Check (20) of CI run 47364513137, red under the old 2 ms limit. */
const SLOW_RUNNER: PerCallRun = {
	1000: { median: 0.0225, slowest: [3.8584, 5.0851, 0.0437, 3.6713, 2.938, 0.0445, 2.8441] },
	10000: { median: 0.0235, slowest: [0.0641, 0.4843, 0.0537, 2.8166, 2.1212, 0.6225, 0.0493] },
	50000: { median: 0.0238, slowest: [0.6655, 3.0568, 5.901, 0.0711, 3.073, 3.6516, 0.5659] },
};
/** The slow runner plus one call a drag costing 20 ns per far stroke. */
const GROWING_SLOWEST = mapRun(SLOW_RUNNER, (far, r) => ({ median: r.median, slowest: r.slowest.map((ms) => Math.max(ms, 0.04 + 2e-5 * far)) }));
/** The slow runner with every call costing 2 ns more per far stroke. */
const GROWING_MEDIAN = mapRun(SLOW_RUNNER, (far, r) => ({ median: r.median + 2e-6 * far, slowest: r.slowest.map((ms) => ms + 2e-6 * far) }));

describe("L-perf-4: PDF eraser per-sample cost vs ink on other pages", () => {
	beforeEach(() => {
		resetTipModeForTest();
		setTipMode("eraser");
		setEraserRadiusPx(12);
	});

	it("miss path: crossing blank paper on page 1 does not walk page 2's ink per sample", () => {
		const N = 5000;
		const { store, ops, controller, pen } = build(N, true);
		expect(store.strokes(DOC).length).toBe(N + 3); // precondition: big document
		drag(pen, 40, 400); // page-point y=200: blank on page 1
		const erasing = (controller as unknown as { erasing: boolean }).erasing;
		const readsDuringDrag = counter.reads;
		pen.penUp();
		expect(erasing).toBe(true); // precondition: eraser live through the drag
		expect(ops.filter((o) => o.op.type === "replace")).toEqual([]); // precondition: a pure miss
		console.log(`[L-perf-4 miss] ${K} samples, doc ${N + 3} strokes: page-2 stroke reads = ${readsDuringDrag} (${(readsDuringDrag / K).toFixed(0)} per sample)`);
		// Correct: page-2 ink is unreachable, so it is not walked once per sample.
		expect(readsDuringDrag).toBeLessThan(K);
	});

	it("hit path: erasing through page-1 ink does not walk page 2's ink per sample", () => {
		setEraserWholeStrokes(false); // reticle: every sample along the line hits
		const N = 5000;
		const { store, ops, pen } = build(N, true);
		expect(store.strokes(DOC).length).toBe(N + 3);
		drag(pen, 40, 100); // page-point y=50: along "hitme"
		const readsDuringDrag = counter.reads;
		pen.penUp();
		const liveReplaces = ops.filter((o) => o.op.type === "replace" && o.mode === "live-page").length;
		expect(liveReplaces).toBeGreaterThanOrEqual(K); // precondition: every sample hit and applied live
		console.log(`[L-perf-4 hit] ${K} samples, doc ${N + 3} strokes: page-2 stroke reads = ${readsDuringDrag} (${(readsDuringDrag / K).toFixed(0)} per sample), live replaces = ${liveReplaces}`);
		setEraserWholeStrokes(true);
		expect(readsDuringDrag).toBeLessThan(K);
	});

	it("timing: per-sample erase cost does not grow with ink on other pages", () => {
		setEraserWholeStrokes(false);
		const perSample = (shared: InkStroke[], y: number): number => {
			const { pen, ops } = build(shared.length, false, shared);
			// Pen-down untimed, as in the per-call cell: its one pass over the document is per gesture, not per
			// sample, and timing it here put that pass under a per-sample bound (failed 3 of 15 in npm test).
			pen.penDown(sample(40, y));
			const t0 = performance.now();
			dragSamples(pen, 40, y);
			const dt = performance.now() - t0;
			pen.penUp();
			if (y === 100) expect(ops.filter((o) => o.mode === "live-page").length).toBeGreaterThanOrEqual(K);
			return dt / K;
		};
		perSample(farInk(1000, false), 400); // warm up the JIT
		perSample(farInk(1000, false), 100);
		const rows: string[] = [];
		const out: Record<string, number> = {};
		for (const far of [0, 10000, 50000]) {
			const shared = farInk(far, false); // built once per size and shared, as in the per-call cell: no timed drag builds it
			perSample(shared, 400); // one untimed drag first: what the build left to collect is collected here, not in a timed drag
			// Best of three drags: the cost is the floor, and one scheduler or GC pause under a parallel suite is not cost.
			const miss = Math.min(perSample(shared, 400), perSample(shared, 400), perSample(shared, 400));
			const hit = Math.min(perSample(shared, 100), perSample(shared, 100), perSample(shared, 100));
			out[`miss${far}`] = miss;
			out[`hit${far}`] = hit;
			rows.push(`far=${far}: miss ${(miss * 1000).toFixed(1)} us/sample, hit ${(hit * 1000).toFixed(1)} us/sample, hit per 4-sample frame ${(hit * 4).toFixed(2)} ms`);
		}
		setEraserWholeStrokes(true);
		console.log(`[L-perf-4 timing]\n${rows.join("\n")}`);
		// Correct: cost independent of page-2 ink (allow 5x noise).
		expect(out.hit50000!).toBeLessThan(5 * Math.max(out.hit0!, 0.01));
	});

	it("per call: each erase sample, pen-down excluded, stays flat from 1k to 50k strokes, the slowest call too", () => {
		setEraserWholeStrokes(false);
		const DRAGS = 7;
		/**
		 * Per-sample times of one hit drag: pen-down untimed, every coalesced sample timed on its own. The far ink is
		 * built once per size and shared, so a drag allocates only its own page-1 ink and store, not 50k strokes whose
		 * collection would land in the next drag's timed calls. A first drag over blank paper (a pure miss, so the
		 * ink is unchanged) comes first and is not timed, for first-use costs.
		 */
		const calls = (shared: InkStroke[]): number[] => {
			const { pen, ops } = build(shared.length, false, shared);
			drag(pen, 40, 400);
			pen.penUp();
			const before = ops.length;
			pen.penDown(sample(40, 100));
			const times: number[] = [];
			for (let i = 0; i < K; i++) {
				const t0 = performance.now();
				pen.penRaw([sample(40 + 4 * (i + 1), 100)]);
				times.push(performance.now() - t0);
			}
			pen.penUp();
			expect(ops.slice(before).filter((o) => o.mode === "live-page").length, "precondition: every timed sample hit and applied live").toBeGreaterThanOrEqual(K);
			return times;
		};
		const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[xs.length >> 1]!;
		calls(farInk(1000, false)); // warm up the JIT
		const sizes = [1000, 10000, 50000];
		const inks = sizes.map((far) => farInk(far, false));
		// Two untimed full drags per size first.
		for (const ink of inks) {
			calls(ink);
			calls(ink);
		}
		// Sizes take turns, one drag each.
		const runs: number[][][] = sizes.map(() => []);
		for (let d = 0; d < DRAGS; d++) inks.forEach((ink, s) => runs[s]!.push(calls(ink)));
		const run: PerCallRun = {};
		const rows: string[] = [];
		sizes.forEach((far, s) => {
			const maxes = runs[s]!.map((r) => Math.max(...r));
			run[far] = { median: Math.min(...runs[s]!.map(median)), slowest: maxes };
			rows.push(`far=${far}: median ${(run[far]!.median * 1000).toFixed(1)} us/call, slowest per drag ${maxes.map((m) => (m * 1000).toFixed(1)).join(" ")} us/call`);
		});
		setEraserWholeStrokes(true);
		console.log(`[L-perf-4 per call]\n${rows.join("\n")}`);
		expect(perCallGrowth(run), "per-call cost at 50k against 1k, same run").toEqual([]);
	});

	it("per-call verdict: a slow runner's numbers pass", () => {
		expect(perCallGrowth(SLOW_RUNNER)).toEqual([]);
	});

	it("per-call verdict: a per-call cost that grows with far ink fails", () => {
		expect(perCallGrowth(GROWING_SLOWEST)).toEqual([expect.stringMatching(/^slowest call/)]);
		expect(perCallGrowth(GROWING_MEDIAN)).toContainEqual(expect.stringMatching(/^median call/));
	});
});
