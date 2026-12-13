/**
 * The held shape on a PDF page, as on a note (issue 72, the shape preview): after DWELL_MS of a pen held still the matched
 * shape shows over the page; every pen move after that resizes and turns it about its box centre and is not ink; whatever
 * ends the gesture lands the shape exactly as it shows, as one add and two undo steps.
 *
 * Driven through the controller's own pen callbacks with the note's SnapPreview and the real fitter. Only the preview
 * canvas's draw is stood in for, as the note's cells stand it in (SnapDrag.test.ts), so a cell reads what was shown and
 * where. The pane window's timers and frames are the test's: the dwell runs on that window's clock.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type CameraState, worldToScreen } from "../camera/coordinates";
import type { InkOp } from "../inline/InkHistory";
import { InkStroke } from "../ink/Stroke";
import { setInlineTool, setShapeSnap } from "../inline/InkOverlayToolState";
import { getInkColorHex, setInkColorHex } from "../ink/InkColor";
import { resetTipModeForTest } from "../inline/TipMode";
import { PenSample } from "../input/PointerRouter";
import { applyOp } from "./PdfInkHistory";
import { PageBox } from "./PageMap";

const snap = vi.hoisted(() => ({ calls: [] as Array<InkStroke | null> }));
vi.mock("../ink/ShapeSnap", async (importOriginal) => {
	const real = await importOriginal<typeof import("../ink/ShapeSnap")>();
	return {
		...real,
		snapStroke: (stroke: InkStroke, dwell?: boolean) => {
			const out = real.snapStroke(stroke, dwell);
			snap.calls.push(out);
			return out;
		},
	};
});
const probe = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("./PdfViewerProbe", () => ({ probeViewer: () => probe.current, viewerCanvasOf: () => null }));
import { DWELL_MS } from "../ink/ShapeSnap";
import { SnapPreviewCanvas } from "../inline/SnapPreview";
import { PdfInkController } from "./PdfInkController";

const T0 = 100000;
const PAGE_W = 612;
const PAGE_H = 792;
const BACKING = 1.5;

type Pen = {
	boundScroller: unknown;
	builder: { pointCount: number } | null;
	wetOn(page: number): unknown;
	cameraFor(box: PageBox): unknown;
	pageElement(scroller: unknown, page: number): unknown;
	backingFor(pageEl: unknown, box: PageBox): unknown;
	attachPair(pageEl: unknown, box: PageBox): void;
	ensureOverlay(page: number): void;
	showCursor(s: PenSample): unknown;
	cursorEl: unknown;
	penDown(s: PenSample, ev?: PointerEvent): void;
	penRaw(s: PenSample[], ev?: PointerEvent): void;
	penUp(ev?: PointerEvent): void;
	historyStep(redo: boolean): boolean;
};

type Shown = { parent: unknown; cam: CameraState; stroke: InkStroke; width: number; height: number; backing: number };

let shown: Shown[] = [];
let visible = false;

function sample(x: number, y: number, timestamp: number): PenSample {
	return { x, y, pressure: 0.5, timestamp, tiltX: 0, tiltY: 0 };
}

/**
 * A controller over two pages at `zoom` css px per point. `paneTimers: "own"` gives the pane window a timer queue of its
 * own that only `runPane` empties, so a cell can tell the pane's clock from the global one.
 */
function rig(zoom = 2, paneTimers: "global" | "own" = "global") {
	let ink: InkStroke[] = [];
	const ops: InkOp[] = [];
	const boxes: PageBox[] = [
		{ pageNumber: 1, leftPx: 0, topPx: 0, widthPx: PAGE_W * zoom, heightPx: PAGE_H * zoom },
		{ pageNumber: 2, leftPx: 0, topPx: (PAGE_H + 10) * zoom, widthPx: PAGE_W * zoom, heightPx: PAGE_H * zoom },
	];
	const scroller = {
		scrollLeft: 0, scrollTop: 0, classList: { add() {}, remove() {} }, querySelector: () => null,
		getBoundingClientRect: () => ({ left: 0, top: 0, right: 2000, bottom: 4000, width: 2000, height: 4000 }),
	};
	probe.current = { scroller, scaleFactor: zoom, scaleSource: "test", pages: boxes.map((b) => ({ ...b, hasCanvas: true })) };
	const context = {
		clearRect() {}, save() {}, restore() {}, setLineDash() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {}, strokeRect() {},
	};
	const frames = new Map<number, (t: number) => void>();
	let nextFrame = 1;
	const pane: Array<{ id: number; at: number; fn: () => void }> = [];
	let nextTimer = 1;
	const paneSetTimeout = vi.fn((fn: () => void, ms?: number): number => {
		if (paneTimers === "global") return setTimeout(fn, ms) as unknown as number;
		const id = nextTimer++;
		pane.push({ id, at: Date.now() + (ms ?? 0), fn });
		return id;
	});
	const paneClearTimeout = (id: number): void => {
		if (paneTimers === "global") { clearTimeout(id); return; }
		const at = pane.findIndex((t) => t.id === id);
		if (at >= 0) pane.splice(at, 1);
	};
	const win = {
		devicePixelRatio: 1,
		setTimeout: paneSetTimeout,
		clearTimeout: paneClearTimeout,
		getComputedStyle: () => ({ position: "relative" }),
		requestAnimationFrame: (cb: (t: number) => void) => { const id = nextFrame++; frames.set(id, cb); return id; },
		cancelAnimationFrame: (id: number) => { frames.delete(id); },
	};
	const controller = new PdfInkController(
		{} as HTMLElement,
		win as unknown as Window,
		(page) => ink.filter((s) => s.page === page),
		() => "pdf-id",
		() => ink,
		(op) => {
			ops.push(op);
			ink = applyOp(ink, op);
		},
		() => {},
		() => {},
		vi.fn()
	);
	const pen = controller as unknown as Pen;
	pen.boundScroller = scroller;
	const cursor: PenSample[] = [];
	pen.cursorEl = { setCssStyles() {}, parentElement: null };
	pen.showCursor = (s: PenSample) => { cursor.push(s); return "wrote"; };
	const quiet = (): unknown => new Proxy(function () {}, { get: () => quiet(), apply: () => quiet(), set: () => true });
	const part = (own: Record<string, unknown>): unknown =>
		new Proxy(own, { get: (t, k) => (k in t ? t[k as string] : quiet()), set: () => true });
	const pair = part({
		wetCanvas: part({ getContext: () => context, setCssProps: () => {} }),
		wet: part({ pageDark: null }),
	});
	pen.wetOn = () => pair;
	pen.cameraFor = () => ({ x: 0, y: 0, zoom });
	const pages: Record<number, { page: number }> = { 1: { page: 1 }, 2: { page: 2 } };
	pen.pageElement = (_scroller, page) => pages[page] ?? null;
	pen.backingFor = () => ({ backing: BACKING });
	// The wet pair is the stand-in above; nothing is put on these stand-in pages.
	pen.attachPair = () => {};
	pen.ensureOverlay = () => {};
	/** Run every frame asked for so far, once; one asked inside a frame waits for the next. */
	const frame = (): void => {
		const due = [...frames.values()];
		frames.clear();
		for (const cb of due) cb(Date.now());
	};
	/** Run the pane window's timers that are due by now. */
	const runPane = (): void => {
		for (const t of pane.filter((p) => p.at <= Date.now())) {
			pane.splice(pane.indexOf(t), 1);
			t.fn();
		}
	};
	return { pen, ink: () => ink, ops, boxes, pages, zoom, frame, runPane, paneSetTimeout, cursor };
}
type Rig = ReturnType<typeof rig>;

const BODY = Array.from({ length: 20 }, (_, i) => [i * 12, i % 2 ? 3 : -3] as [number, number]);

/** Pen down and a wobbly line, 16 ms a sample on the event clock, delivered at once; the pen stays down. Returns the end. */
function stroke(r: Rig, from: [number, number] = [40, 100], pointerType = "pen", body = BODY): { x: number; y: number; t: number } {
	const [x0, y0] = from;
	const down = { buttons: 1, button: 0, pointerType } as PointerEvent;
	r.pen.penDown(sample(x0 + body[0]![0], y0 + body[0]![1], T0), down);
	const rest = body.slice(1).map(([x, y], i) => sample(x0 + x, y0 + y, T0 + (i + 1) * 16));
	r.pen.penRaw(rest, down);
	const end = rest[rest.length - 1]!;
	return { x: end.x, y: end.y, t: end.timestamp };
}

/** A pen sample at (x, y), the event clock moved on by the same ms as the wall clock. */
function move(r: Rig, x: number, y: number, t: number, pointerType = "pen"): void {
	r.pen.penRaw([sample(x, y, t)], { buttons: 1, button: -1, pointerType } as PointerEvent);
}

function lift(r: Rig, x: number, y: number, t: number, type: "pointerup" | "pointercancel" = "pointerup", pointerType = "pen"): void {
	r.pen.penUp({ type, pointerType, clientX: x, clientY: y, timeStamp: t } as PointerEvent);
}

/** Largest distance of any point from the segment between the stroke's ends. */
function wobble(s: InkStroke): number {
	const a = s.points[0]!;
	const b = s.points[s.points.length - 1]!;
	const len = Math.hypot(b.x - a.x, b.y - a.y);
	return Math.max(...s.points.map((p) => Math.abs((b.x - a.x) * (a.y - p.y) - (a.x - p.x) * (b.y - a.y)) / len));
}
const isShape = (s: InkStroke | undefined): boolean => s !== undefined && wobble(s) < 1e-6;
const isFreehand = (s: InkStroke | undefined): boolean => s !== undefined && wobble(s) > 0.5;
const lastShown = (): InkStroke => shown[shown.length - 1]!.stroke;

const HELD = DWELL_MS + 50;

describe("the held shape on a PDF page, as on a note (issue 72, the preview)", () => {
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
		vi.setSystemTime(new Date("2026-12-11T18:00:00Z"));
		resetTipModeForTest();
		setShapeSnap(true);
		setInlineTool("pen");
		snap.calls = [];
		shown = [];
		visible = false;
		vi.spyOn(SnapPreviewCanvas.prototype, "show").mockImplementation((parent, cam, s, width, height, backing) => {
			shown.push({ parent, cam, stroke: s, width, height, backing });
			visible = true;
			return true;
		});
		vi.spyOn(SnapPreviewCanvas.prototype, "clear").mockImplementation(() => { visible = false; });
	});
	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
		setInlineTool("pen");
		setShapeSnap(true);
	});

	describe("a: a pen held still shows the shape before the lift, at every PDF zoom", () => {
		for (const zoom of [0.5, 2, 3]) {
			it(`zoom ${zoom}: nothing shows one ms short of DWELL_MS; at DWELL_MS the fitted shape shows over the stroke's page`, () => {
				const r = rig(zoom);
				stroke(r);
				vi.advanceTimersByTime(DWELL_MS - 1);
				expect(shown, "nothing shows before the hold is done").toEqual([]);
				vi.advanceTimersByTime(1);
				expect(shown.length, "the shape shows while the pen is still down").toBe(1);
				expect(visible).toBe(true);
				expect(isShape(shown[0]!.stroke), "what shows is the clean shape").toBe(true);
				expect(snap.calls.length, "one fit for the pause").toBe(1);
				expect(shown[0]!.parent, "over the stroke's own page").toBe(r.pages[1]);
				expect(shown[0]!.cam, "in the page's camera").toEqual({ x: 0, y: 0, zoom });
				expect([shown[0]!.width, shown[0]!.height, shown[0]!.backing], "cut at the page's box, at the page ink's backing")
					.toEqual([PAGE_W * zoom, PAGE_H * zoom, BACKING]);
				expect(r.ops, "nothing is saved before the lift").toEqual([]);
			});
		}
		it("on page 2, with the highlighter: shows over page 2 and lands there with the freehand's fields", () => {
			setInlineTool("highlighter");
			const plain = rig();
			const e1 = stroke(plain, [60, (PAGE_H + 40) * 2]);
			lift(plain, e1.x, e1.y, e1.t + 16);
			const freehand = plain.ink()[0]!;
			expect(freehand.page, "premise: drawn on page 2").toBe(2);
			const r = rig();
			const e = stroke(r, [60, (PAGE_H + 40) * 2]);
			vi.advanceTimersByTime(HELD);
			expect(shown[0]?.parent, "over page 2").toBe(r.pages[2]);
			lift(r, e.x, e.y, e.t + HELD);
			const landed = r.ink()[0]!;
			expect(r.ink().length).toBe(1);
			expect(isShape(landed)).toBe(true);
			const fields = (s: InkStroke) => { const { id: _i, points: _p, bbox: _b, createdAt: _c, ...rest } = s; return rest; };
			expect(fields(landed)).toEqual(fields(freehand));
		});
	});

	describe("b: once the shape shows, the pen drags it and the stroke under it stops; the lift lands it as last shown", () => {
		for (const zoom of [0.5, 2, 3]) {
			it(`zoom ${zoom}: a drag out grows the shape, a drag back shrinks it, the lift point is not ink`, () => {
				const r = rig(zoom);
				const e = stroke(r);
				vi.advanceTimersByTime(HELD);
				expect(shown.length, "premise: the shape shows").toBe(1);
				const first = shown[0]!.stroke;
				const count = r.pen.builder!.pointCount;
				// The first move past the slack fixes the drag's centre and reach; it shows nothing new.
				move(r, e.x + 7, e.y, e.t + 400);
				move(r, e.x + 121, e.y, e.t + 416);
				r.frame();
				expect(shown.length, "the drag redrew the shape once, on the frame").toBe(2);
				const grown = lastShown();
				expect(grown.bbox.width, "a drag outward grows it").toBeGreaterThan(first.bbox.width * 1.5);
				expect(isShape(grown), "still the clean shape").toBe(true);
				move(r, e.x + 64, e.y, e.t + 432);
				expect(r.pen.builder!.pointCount, "the stroke under the shape stopped growing").toBe(count);
				expect(r.cursor.length, "the reticle follows the pen while it drags the shape").toBeGreaterThan(0);
				// Lifted well off the last move: the sample still waiting for its frame shows, and that is what lands.
				lift(r, e.x + 90, e.y + 40, e.t + 440);
				const want = lastShown();
				expect(want.bbox.width, "the last move shrank it back").toBeLessThan(grown.bbox.width);
				expect(r.ops.length, "one add at the lift").toBe(1);
				const landed = r.ink()[0]!;
				expect(r.ink().length).toBe(1);
				expect(landed.points, "the shape lands exactly as it last showed").toEqual(want.points);
				expect(landed.bbox).toEqual(want.bbox);
				expect(landed.page).toBe(1);
				expect(visible, "the preview is off once the shape is in").toBe(false);
				expect(r.pen.historyStep(false), "first undo").toBe(true);
				const freehand = r.ink()[0]!;
				expect(isFreehand(freehand), "first undo puts the freehand back").toBe(true);
				expect(freehand.points.length, "the freehand is the stroke as it was when the shape showed").toBe(count);
				expect(r.pen.historyStep(false), "second undo").toBe(true);
				expect(r.ink(), "second undo takes it off").toEqual([]);
			});
		}
		it("a pointercancel after the shape shows lands the shape as it shows, as any gesture end does on a note", () => {
			const r = rig();
			const e = stroke(r);
			vi.advanceTimersByTime(HELD);
			lift(r, e.x, e.y, e.t + HELD, "pointercancel");
			expect(r.ink().length).toBe(1);
			expect(r.ink()[0]!.points).toEqual(shown[0]!.stroke.points);
		});
	});

	describe("c: the hold is 4 screen px for DWELL_MS, at every zoom", () => {
		for (const zoom of [0.5, 3]) {
			it(`zoom ${zoom}: 3 px of wander still shows the shape; a 5 px move restarts the hold`, () => {
				const still = rig(zoom);
				const e = stroke(still);
				vi.advanceTimersByTime(100);
				move(still, e.x + 3, e.y, e.t + 100);
				vi.advanceTimersByTime(100);
				move(still, e.x, e.y + 3, e.t + 200);
				vi.advanceTimersByTime(DWELL_MS - 200);
				expect(shown.length, "3 px of wander is a hold").toBe(1);
				shown = [];
				const moved = rig(zoom);
				const m = stroke(moved);
				vi.advanceTimersByTime(200);
				move(moved, m.x + 5, m.y, m.t + 200);
				vi.advanceTimersByTime(DWELL_MS - 1);
				expect(shown, "a 5 px move restarted the hold").toEqual([]);
				vi.advanceTimersByTime(1);
				expect(shown.length, "the hold from the move").toBe(1);
			});
		}
	});

	describe("d: the shape lands only if it showed", () => {
		it("the dwell runs on the pane window's clock; a lift after a held pause whose show never ran lands the freehand, unfitted", () => {
			const r = rig(2, "own");
			const e = stroke(r);
			vi.advanceTimersByTime(HELD);
			expect(r.paneSetTimeout, "the dwell was set on the pane's window").toHaveBeenCalledWith(expect.any(Function), DWELL_MS);
			expect(shown, "the global clock does not show it").toEqual([]);
			lift(r, e.x, e.y, e.t + HELD);
			expect(isFreehand(r.ink()[0]), "held to the lift, never shown: the freehand").toBe(true);
			expect(snap.calls, "and nothing unseen was fitted").toEqual([]);
			const s = rig(2, "own");
			const f = stroke(s);
			vi.advanceTimersByTime(HELD);
			s.runPane();
			s.frame();
			expect(shown.length, "the pane's own timer shows it").toBe(1);
			lift(s, f.x, f.y, f.t + HELD);
			expect(isShape(s.ink()[0])).toBe(true);
		});
		for (const pointerType of ["mouse", "touch"]) {
			it(`a ${pointerType} held still shows nothing and lands its freehand`, () => {
				const r = rig();
				const e = stroke(r, [40, 100], pointerType);
				vi.advanceTimersByTime(HELD);
				expect(shown).toEqual([]);
				lift(r, e.x, e.y, e.t + HELD, "pointerup", pointerType);
				expect(isFreehand(r.ink()[0])).toBe(true);
			});
		}
		it("with Shape snap off, a pen held still shows nothing and lands its freehand", () => {
			setShapeSnap(false);
			const r = rig();
			const e = stroke(r);
			vi.advanceTimersByTime(HELD);
			expect(shown).toEqual([]);
			lift(r, e.x, e.y, e.t + HELD);
			expect(isFreehand(r.ink()[0])).toBe(true);
			expect(snap.calls).toEqual([]);
		});
	});

	describe("e: a change that would change what lands takes the shape off, and the rest of the contact is not ink", () => {
		it("a colour picked while the shape shows: off at the next frame, later moves add nothing, the freehand lands as it was", () => {
			const before = getInkColorHex("pen");
			try {
				const r = rig();
				const e = stroke(r);
				vi.advanceTimersByTime(HELD);
				expect(visible, "premise: the shape shows").toBe(true);
				const count = r.pen.builder!.pointCount;
				setInkColorHex("pen", before === "#ff0000" ? "#00ff00" : "#ff0000");
				r.frame();
				expect(visible, "the shape is off at the next frame").toBe(false);
				move(r, e.x + 40, e.y + 20, e.t + 400);
				move(r, e.x + 80, e.y + 40, e.t + 416);
				expect(r.pen.builder!.pointCount, "nothing after the shape went is ink").toBe(count);
				lift(r, e.x + 80, e.y + 40, e.t + 432);
				const landed = r.ink()[0]!;
				expect(r.ink().length).toBe(1);
				expect(isFreehand(landed), "the freehand lands").toBe(true);
				expect(landed.points.length, "as it was when the shape showed").toBe(count);
			} finally {
				setInkColorHex("pen", before);
			}
		});
	});

	describe("f: a shape stays on its page: a drag past the right or bottom edge slides it back whole (A1 ANS-PDF-SNAP-PREVIEW-01)", () => {
		const right = (s: InkStroke): number => s.bbox.x + s.bbox.width;
		const bottom = (s: InkStroke): number => s.bbox.y + s.bbox.height;
		/** Hold a line ending 32 css px short of the page's right edge, then drag it to about 1.9x: past the edge. */
		function dragPastRight(r: Rig): { first: InkStroke; e: { x: number; y: number; t: number } } {
			const e = stroke(r, [PAGE_W * r.zoom - 260, 300]);
			vi.advanceTimersByTime(HELD);
			expect(shown.length, "premise: the shape shows").toBe(1);
			move(r, e.x + 7, e.y, e.t + 400);
			move(r, e.x + 121, e.y, e.t + 416);
			r.frame();
			expect(shown.length, "premise: the drag redrew the shape").toBe(2);
			return { first: shown[0]!.stroke, e };
		}
		for (const zoom of [2, 3]) {
			it(`zoom ${zoom}: past the right edge, the shape lands on the edge at its dragged size`, () => {
				const r = rig(zoom);
				const { first, e } = dragPastRight(r);
				const grown = lastShown();
				expect(Math.abs(right(grown) - PAGE_W), "the box did not land on the page's right edge").toBeLessThanOrEqual(1e-6);
				expect(Math.max(...grown.points.map((p) => p.x)), "a point is off the page").toBeLessThan(PAGE_W);
				expect(grown.bbox.width, "slid back whole, not squashed").toBeGreaterThan(first.bbox.width * 1.5);
				lift(r, e.x + 121, e.y, e.t + 432);
				expect(r.ink().length).toBe(1);
				expect(r.ink()[0]!.points, "lands as it shows").toEqual(grown.points);
			});
			it(`zoom ${zoom}: past the bottom edge, the shape lands on the edge at its dragged size`, () => {
				const r = rig(zoom);
				const down = BODY.map(([x, y]) => [y, x] as [number, number]);
				const e = stroke(r, [300, PAGE_H * zoom - 260], "pen", down);
				vi.advanceTimersByTime(HELD);
				expect(shown.length, "premise: the shape shows").toBe(1);
				const first = shown[0]!.stroke;
				move(r, e.x, e.y + 7, e.t + 400);
				move(r, e.x, e.y + 121, e.t + 416);
				r.frame();
				const grown = lastShown();
				expect(Math.abs(bottom(grown) - PAGE_H), "the box did not land on the page's bottom edge").toBeLessThanOrEqual(1e-6);
				expect(grown.bbox.height, "slid back whole, not squashed").toBeGreaterThan(first.bbox.height * 1.5);
				lift(r, e.x, e.y + 121, e.t + 432);
				expect(r.ink()[0]!.points, "lands as it shows").toEqual(grown.points);
				expect(r.ink()[0]!.page, "on its own page").toBe(1);
			});
		}
		it("zoom 0.5: dragged wider than the page, the left edge wins and the rest runs past the right edge", () => {
			const r = rig(0.5);
			dragPastRight(r);
			const grown = lastShown();
			expect(Math.abs(grown.bbox.x), "the box did not land on the page's left edge").toBeLessThanOrEqual(1e-6);
			expect(right(grown), "premise: wider than the page").toBeGreaterThan(PAGE_W);
		});
		it("zoom 2: a round loop drawn just inside the bottom edge shows and lands as a circle wholly on the page", () => {
			const r = rig(2);
			// An oval 370 x 300 pt whose lowest point is 8 pt above the page's bottom edge: it fits a circle 335 pt across.
			const loop = Array.from({ length: 49 }, (_, i) => {
				const a = (i / 48) * 2 * Math.PI;
				return [185 * r.zoom * (1 - Math.cos(a)), 150 * r.zoom * Math.sin(a)] as [number, number];
			});
			const e = stroke(r, [60, (PAGE_H - 8 - 150) * r.zoom], "pen", loop);
			vi.advanceTimersByTime(HELD);
			expect(shown.length, "premise: the shape shows").toBe(1);
			const fit = snap.calls[snap.calls.length - 1]!;
			expect(bottom(fit), "premise: the circle as fitted runs past the page's bottom edge").toBeGreaterThan(PAGE_H);
			const first = lastShown();
			expect(bottom(first), "the first show runs past the page's bottom edge").toBeLessThanOrEqual(PAGE_H + 1e-6);
			expect(first.bbox.height, "slid back whole, not squashed").toBeCloseTo(fit.bbox.height, 6);
			lift(r, e.x, e.y, e.t + 16);
			expect(r.ink().length).toBe(1);
			expect(r.ink()[0]!.points, "lands as it shows").toEqual(first.points);
			expect(Math.max(...r.ink()[0]!.points.map((p) => p.y)), "a point landed off the page").toBeLessThanOrEqual(PAGE_H);
		});
		it("zoom 2: a line drawn down past the bottom edge, its fit centred off the page, shows inside the walls, stays through a shrink to the smallest size, and lands as last shown", () => {
			const r = rig(2);
			// The real canvas draws nothing and says so when the box is wholly off the page (SnapPreviewCanvas.show); so does this one.
			vi.spyOn(SnapPreviewCanvas.prototype, "show").mockImplementation((parent, cam, s, width, height, backing) => {
				const a = worldToScreen(cam, s.bbox.x, s.bbox.y);
				const b = worldToScreen(cam, s.bbox.x + s.bbox.width, s.bbox.y + s.bbox.height);
				const on = Math.min(width, Math.ceil(b.x + 2)) > Math.max(0, Math.floor(a.x - 2))
					&& Math.min(height, Math.ceil(b.y + 2)) > Math.max(0, Math.floor(a.y - 2));
				if (on) shown.push({ parent, cam, stroke: s, width, height, backing });
				visible = on;
				return on;
			});
			const span = (s: InkStroke): number => Math.max(...s.points.map((p) => p.y)) - Math.min(...s.points.map((p) => p.y));
			// A line from 780 pt down to 894 pt; page 1 ends at 792, so the fit's centre, near 837, is off the page.
			const down = BODY.map(([x, y]) => [y, x] as [number, number]);
			const e = stroke(r, [300, 780 * r.zoom], "pen", down);
			vi.advanceTimersByTime(HELD);
			expect(shown.length, "premise: the shape shows").toBe(1);
			const fit = snap.calls[snap.calls.length - 1]!;
			expect(fit.bbox.y + fit.bbox.height / 2, "premise: the fit's centre is off the page").toBeGreaterThan(PAGE_H);
			const first = lastShown();
			expect(bottom(first), "the first show lands inside the page's bottom wall").toBeLessThanOrEqual(PAGE_H + 1e-6);
			expect(first.bbox.height, "slid back whole, not squashed").toBeCloseTo(fit.bbox.height, 6);
			// Past the slack toward the shape, then on along the same ray to a tenth of the way from its centre: the smallest size.
			const c = { x: (first.bbox.x + first.bbox.width / 2) * r.zoom, y: (first.bbox.y + first.bbox.height / 2) * r.zoom };
			const p = { x: e.x, y: e.y - 7 };
			move(r, p.x, p.y, e.t + 400);
			move(r, c.x + (p.x - c.x) * 0.1, c.y + (p.y - c.y) * 0.1, e.t + 416);
			r.frame();
			expect(visible, "the shape still shows at the smallest size").toBe(true);
			const small = lastShown();
			expect(span(small), "shrunk to the smallest size").toBeCloseTo(span(first) * 0.25, 3);
			expect(bottom(small), "the shrunk shape is on the page").toBeLessThanOrEqual(PAGE_H + 1e-6);
			lift(r, c.x + (p.x - c.x) * 0.1, c.y + (p.y - c.y) * 0.1, e.t + 432);
			expect(r.ink().length).toBe(1);
			expect(isShape(r.ink()[0]), "a shape lands, not the freehand").toBe(true);
			expect(r.ink()[0]!.points, "lands as last shown").toEqual(small.points);
			expect(r.ink()[0]!.page, "on its own page").toBe(1);
		});
	});

	describe("g: what lands is what showed: a change to where the page sits takes the shape off, and the stroke lands as drawn", () => {
		it("a scroll while the shape shows: off at once, later moves are not ink, the freehand lands as it was", () => {
			const r = rig(2);
			const e = stroke(r);
			vi.advanceTimersByTime(HELD);
			expect(visible, "premise: the shape shows").toBe(true);
			const count = r.pen.builder!.pointCount;
			move(r, e.x + 7, e.y, e.t + 400);
			(r.pen.boundScroller as { scrollTop: number }).scrollTop = 400;
			(r.pen as unknown as { onScroll(): void }).onScroll();
			expect(visible, "the scroll took the shape off").toBe(false);
			move(r, e.x + 8, e.y, e.t + 416);
			lift(r, e.x + 8, e.y, e.t + 420);
			expect(r.ink().length).toBe(1);
			const landed = r.ink()[0]!;
			expect(isFreehand(landed), "the freehand lands").toBe(true);
			expect(landed.points.length, "as it was when the shape showed").toBe(count);
		});
	});

	describe("h: the preview's pixels stay under the ink band's cap; over it the preview is coarser, in the same place", () => {
		const CAP = 10_000_000;
		it("zoom 8 at backing 3: the preview is drawn at a backing whose whole page stays under the cap", () => {
			const r = rig(8);
			r.pen.backingFor = () => ({ backing: 3 });
			stroke(r);
			vi.advanceTimersByTime(HELD);
			expect(shown.length, "premise: the shape shows").toBe(1);
			const s = shown[0]!;
			expect(s.width * s.height * 9, "premise: the page at backing 3 is over the cap").toBeGreaterThan(CAP);
			expect(s.width * s.height * s.backing * s.backing, `backing ${s.backing}`).toBeLessThanOrEqual(CAP);
			expect(s.backing).toBeGreaterThan(0);
			expect([s.width, s.height], "the same page box").toEqual([PAGE_W * 8, PAGE_H * 8]);
		});
		it("control: zoom 2 at backing 1.5 is under the cap and keeps its backing", () => {
			const r = rig(2);
			stroke(r);
			vi.advanceTimersByTime(HELD);
			expect(shown[0]!.backing).toBe(BACKING);
		});
	});

	describe("i: a pinch's settle held at pen-down waits for the lift: the controller tells the pinch bridge the pen is off", () => {
		for (const type of ["pointerup", "pointercancel"] as const) {
			it(`a ${type}: the bridge is told once, at the lift, and not while the pen is down`, () => {
				const r = rig();
				const bridge = (r.pen as unknown as { pinchBridge: { penLifted?: () => void } }).pinchBridge;
				const own = bridge.penLifted;
				let told = 0;
				bridge.penLifted = () => {
					told++;
					own?.call(bridge);
				};
				const e = stroke(r);
				vi.advanceTimersByTime(HELD);
				expect(told, "not while the pen is down").toBe(0);
				lift(r, e.x, e.y, e.t + HELD, type);
				expect(told, `the ${type} told the bridge`).toBe(1);
			});
		}
	});

	describe("j: a contact that ends with no lift ends what the pinch bridge held for it: an abandoned stroke tells it the pen is off, a file switch drops it first", () => {
		/** What the controller tells the bridge, in order, from here on. */
		function told(r: Rig): string[] {
			const calls: string[] = [];
			const bridge = (r.pen as unknown as { pinchBridge: Record<string, unknown> }).pinchBridge;
			for (const name of ["penLifted", "forgetSettle"]) {
				const own = bridge[name] as (() => void) | undefined;
				bridge[name] = () => {
					calls.push(name);
					own?.call(bridge);
				};
			}
			return calls;
		}

		it("an abandoned stroke: the bridge is told the pen is off, once, and not while the pen is down", () => {
			const r = rig();
			const calls = told(r);
			stroke(r);
			vi.advanceTimersByTime(HELD);
			expect(calls, "not while the pen is down").toEqual([]);
			(r.pen as unknown as { strokeAbandoned(): void }).strokeAbandoned();
			expect(calls, "the abandon told the bridge").toEqual(["penLifted"]);
		});

		it("a switch to another file with the pen down: the bridge drops what it held before anything tells it the pen is off", () => {
			const r = rig();
			const calls = told(r);
			stroke(r);
			vi.advanceTimersByTime(HELD);
			(r.pen as unknown as { forgetHistory(): void }).forgetHistory();
			expect(calls[0], "the switch dropped the bridge's settle first").toBe("forgetSettle");
		});
	});
});
