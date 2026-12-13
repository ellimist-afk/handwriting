/**
 * Shape snap on a PDF, at the lift: a pen held still at the end of a stroke lands the clean shape in place of the freehand.
 * The shape shows at the hold and the lift lands it as shown, as on a note (PdfSnapPreview.test.ts holds the showing and
 * the drag). The pane's timers run on the test's clock, and every lift lands at the pinned clock, so saved bytes compare.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InkOp } from "../inline/InkHistory";
import { InkStroke } from "../ink/Stroke";
import { setInlineTool, setShapeSnap } from "../inline/InkOverlayToolState";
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
import { DWELL_MS, snapKindOf } from "../ink/ShapeSnap";
import { SnapPreviewCanvas } from "../inline/SnapPreview";
import { PdfInkController } from "./PdfInkController";
import { setDiagnosticsEnabled } from "../diag/DiagSwitch";
import { snapRows } from "../diag/SnapTryRow.testutil";
import { clearInlinePenTrace } from "../inline/InlinePenRouterTrace";

/** Saved bytes of each non-snap road at base 1a02de19 (ids numbered, clock pinned). */
const BASE_BYTES: Record<string, string> = {
	mouse: "fee0c999dcede3f8d95503475f5ac655daea68fbaa9aea5f719e98895714cb62",
	finger: "4fa9347b584c32075c74d558bf249d6b1505d1f77dfa03ff386e9779f7ccb584",
	cancel: "4fa9347b584c32075c74d558bf249d6b1505d1f77dfa03ff386e9779f7ccb584",
	ordinary: "4fa9347b584c32075c74d558bf249d6b1505d1f77dfa03ff386e9779f7ccb584",
	settingOff: "4fa9347b584c32075c74d558bf249d6b1505d1f77dfa03ff386e9779f7ccb584",
	turnedDown: "c8ea006c5c70195a13ce49e6301644930c33449dc45f5cf790f777f2ef3ad4a0",
};

const T0 = 100000;
/** The wall clock every lift lands at. */
const PIN = new Date("2026-12-01T18:00:00Z").getTime();
const PAGE_W = 612;
const PAGE_H = 792;

type Pen = {
	boundScroller: unknown;
	wetOn(page: number): unknown;
	cameraFor(box: PageBox): unknown;
	pageElement(scroller: unknown, page: number): unknown;
	backingFor(pageEl: unknown, box: PageBox): unknown;
	attachPair(pageEl: unknown, box: PageBox): void;
	ensureOverlay(page: number): void;
	showCursor(): unknown;
	penDown(s: PenSample, ev?: PointerEvent): void;
	penRaw(s: PenSample[], ev?: PointerEvent): void;
	penUp(ev?: PointerEvent): void;
	historyStep(redo: boolean): boolean;
};

function sample(x: number, y: number, timestamp: number): PenSample {
	return { x, y, pressure: 0.5, timestamp, tiltX: 0, tiltY: 0 };
}

/** A controller on two pages at `zoom` css px per page unit; the pane window's timers are the test's. */
function rig(zoom = 2) {
	let ink: InkStroke[] = [];
	const log: string[] = [];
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
	const win = {
		devicePixelRatio: 1,
		setTimeout: (fn: () => void, ms?: number) => setTimeout(fn, ms),
		clearTimeout: (id: number) => clearTimeout(id),
		getComputedStyle: () => ({ position: "relative" }),
		requestAnimationFrame: () => 0, cancelAnimationFrame() {},
	};
	const controller = new PdfInkController(
		{} as HTMLElement,
		win as unknown as Window,
		(page) => ink.filter((s) => s.page === page),
		() => "pdf-id",
		() => ink,
		(op) => {
			log.push(`op:${op.type}`);
			ops.push(op);
			ink = applyOp(ink, op);
		},
		() => {},
		() => {},
		vi.fn()
	);
	const pen = controller as unknown as Pen;
	pen.boundScroller = scroller;
	pen.showCursor = () => "off";
	const quiet = (): unknown => new Proxy(function () {}, { get: () => quiet(), apply: () => quiet(), set: () => true });
	const part = (own: Record<string, unknown>): unknown =>
		new Proxy(own, { get: (t, k) => (k in t ? t[k as string] : quiet()), set: () => true });
	const pair = part({
		wetCanvas: part({
			getContext: () => context,
			setCssProps: (props: Record<string, string>) => log.push(`opacity:${props.opacity}`),
		}),
		wet: part({ clearStroke: () => log.push("wet-clear"), pageDark: null }),
	});
	pen.wetOn = () => pair;
	pen.cameraFor = () => ({ x: 0, y: 0, zoom });
	pen.pageElement = (_scroller, page) => ({ page });
	pen.backingFor = () => ({ backing: 1 });
	// The wet pair is the stand-in above; nothing is put on these stand-in pages.
	pen.attachPair = () => {};
	pen.ensureOverlay = () => {};
	/** Ink another pane added: in the store, not in this pane's undo. */
	const other = (s: InkStroke): void => {
		ink = [...ink, s];
	};
	return { pen, ink: () => ink, log, ops, other };
}

type Draw = {
	pointerType?: string;
	/** Lift this long after the last line sample. */
	heldMs?: number;
	/** Samples during the hold, as offsets from the line's end with their time after it. */
	hold?: Array<[number, number, number]>;
	/** Where the pen leaves the glass, as an offset from the line's end. */
	lift?: [number, number];
	up?: "pointerup" | "pointercancel";
	/** First sample's position in css px. */
	from?: [number, number];
	/** The drawn body; a wobbly line when absent. */
	body?: Array<[number, number]>;
	/** False: the lift is stamped `heldMs` later, but the wall clock does not wait for it. */
	wait?: boolean;
};

/**
 * A wobbly line (or `body`), 16 ms a sample, then the hold samples and the lift. The wall clock moves with the event
 * clock from the line's end, and the lift lands at PIN.
 */
function draw(pen: Pen, d: Draw = {}): void {
	const pointerType = d.pointerType ?? "pen";
	const [x0, y0] = d.from ?? [40, 100];
	const body = d.body ?? Array.from({ length: 20 }, (_, i) => [i * 12, i % 2 ? 3 : -3] as [number, number]);
	const wait = d.wait ?? true;
	const heldMs = d.heldMs ?? 0;
	vi.setSystemTime(wait ? PIN - heldMs : PIN);
	const down = { buttons: 1, button: 0, pointerType } as PointerEvent;
	pen.penDown(sample(x0 + body[0]![0], y0 + body[0]![1], T0), down);
	const rest = body.slice(1).map(([x, y], i) => sample(x0 + x, y0 + y, T0 + (i + 1) * 16));
	pen.penRaw(rest, down);
	const end = rest[rest.length - 1]!;
	let waited = 0;
	for (const [dx, dy, dt] of d.hold ?? []) {
		if (wait) vi.advanceTimersByTime(dt - waited);
		waited = dt;
		pen.penRaw([sample(end.x + dx, end.y + dy, end.timestamp + dt)], down);
	}
	if (wait) vi.advanceTimersByTime(heldMs - waited);
	const [lx, ly] = d.lift ?? [0, 0];
	pen.penUp({
		type: d.up ?? "pointerup", pointerType, clientX: end.x + lx, clientY: end.y + ly, timeStamp: end.timestamp + (d.heldMs ?? 0),
	} as PointerEvent);
}

/** Largest distance of any point from the segment between the stroke's ends, in page units. */
function wobble(stroke: InkStroke): number {
	const a = stroke.points[0]!;
	const b = stroke.points[stroke.points.length - 1]!;
	const len = Math.hypot(b.x - a.x, b.y - a.y);
	return Math.max(...stroke.points.map((p) => Math.abs((b.x - a.x) * (a.y - p.y) - (a.x - p.x) * (b.y - a.y)) / len));
}

const isShape = (s: InkStroke | undefined): boolean => s !== undefined && wobble(s) < 1e-6;
const isFreehand = (s: InkStroke | undefined): boolean => s !== undefined && wobble(s) > 0.5;

/** The saved strokes with ids numbered, hashed: what the store would write. */
async function bytes(ink: readonly InkStroke[]): Promise<string> {
	// The ink generation key is left out, so the pins stay the base's bytes for every other field.
	const text = JSON.stringify(ink.map((s, i) => ({ ...s, id: `s${i}`, gen: undefined })));
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
	return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** The saved bytes match the base's for this road. */
async function sameAsBase(ink: readonly InkStroke[], road: string): Promise<void> {
	expect(ink.map((s) => s.gen), "every saved stroke carries ink generation 1").toEqual(ink.map(() => 1));
	const got = await bytes(ink);
	expect(got, `saved bytes ${got}`).toBe(BASE_BYTES[road]);
}

/** Every field but the id and the geometry. */
function fields(s: InkStroke): Record<string, unknown> {
	const { id: _id, points: _points, bbox: _bbox, ...rest } = s;
	return rest;
}

const HELD = DWELL_MS + 50;

describe("shape snap on a PDF, at the lift (issue 72)", () => {
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
		vi.setSystemTime(PIN);
		resetTipModeForTest();
		setShapeSnap(true);
		setInlineTool("pen");
		snap.calls = [];
		vi.spyOn(SnapPreviewCanvas.prototype, "show").mockImplementation(() => true);
		vi.spyOn(SnapPreviewCanvas.prototype, "clear").mockImplementation(() => {});
	});
	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
		setInlineTool("pen");
		setShapeSnap(true);
	});

	it("while recording, a pen held still writes one snap row naming the shape it landed and the PDF", () => {
		clearInlinePenTrace();
		setDiagnosticsEnabled(true);
		try {
			const r = rig();
			draw(r.pen, { heldMs: HELD });
			expect(isShape(r.ink()[0]), "premise: the held line snapped").toBe(true);
			const rows = snapRows();
			expect(rows).toHaveLength(1);
			expect(rows[0]).toMatch(new RegExp(`^snap: ${snapKindOf(snap.calls[0]!)}; via pdf pen; drawn \\d+ points, box `));
		} finally {
			setDiagnosticsEnabled(false);
			clearInlinePenTrace();
		}
	});

	describe("a: every other road saves what the base saved", () => {
		it("a mouse held still at the end lands its freehand", async () => {
			const r = rig();
			draw(r.pen, { pointerType: "mouse", heldMs: HELD });
			expect(isFreehand(r.ink()[0]), "premise: the stroke is wobbly").toBe(true);
			await sameAsBase(r.ink(), "mouse");
		});
		it("a finger held still at the end lands its freehand", async () => {
			const r = rig();
			draw(r.pen, { pointerType: "touch", heldMs: HELD });
			expect(isFreehand(r.ink()[0]), "premise: the stroke is wobbly").toBe(true);
			await sameAsBase(r.ink(), "finger");
		});
		it("a pen cancelled before the shape shows lands its freehand", async () => {
			const r = rig();
			draw(r.pen, { heldMs: 16, up: "pointercancel" });
			expect(isFreehand(r.ink()[0]), "premise: the stroke is wobbly").toBe(true);
			await sameAsBase(r.ink(), "cancel");
		});
		it("a pen lifted without a hold lands its freehand", async () => {
			const r = rig();
			draw(r.pen, { heldMs: 16 });
			expect(isFreehand(r.ink()[0]), "premise: the stroke is wobbly").toBe(true);
			await sameAsBase(r.ink(), "ordinary");
		});
		it("with Shape snap off, a pen held still lands its freehand", async () => {
			setShapeSnap(false);
			const r = rig();
			draw(r.pen, { heldMs: HELD });
			expect(isFreehand(r.ink()[0]), "premise: the stroke is wobbly").toBe(true);
			await sameAsBase(r.ink(), "settingOff");
		});
	});

	describe("b: the hold is 4 screen px for DWELL_MS before the lift, at every zoom, on the pane's clock", () => {
		for (const zoom of [0.5, 3]) {
			it(`at zoom ${zoom}: 3 px of wander still snaps; a 5 px move inside the hold does not`, () => {
				const still = rig(zoom);
				draw(still.pen, { hold: [[3, 0, 100], [0, 3, 200], [-3, 0, 300]], lift: [2, 2], heldMs: HELD });
				expect(still.ink().length).toBe(1);
				expect(isShape(still.ink()[0]), "3 px of wander is a hold").toBe(true);
				const moved = rig(zoom);
				// The lift is within 4 px of both the end and the moved point, so only the hold's restart can refuse it.
				draw(moved.pen, { hold: [[5, 0, 200]], lift: [2, 0], heldMs: HELD });
				expect(moved.ink().length).toBe(1);
				expect(isFreehand(moved.ink()[0]), "a 5 px move restarts the hold").toBe(true);
			});
		}
		it("a lift DWELL_MS after the last move snaps; one ms sooner does not", () => {
			const held = rig();
			draw(held.pen, { heldMs: DWELL_MS });
			expect(isShape(held.ink()[0]), "held for DWELL_MS").toBe(true);
			const short = rig();
			draw(short.pen, { heldMs: DWELL_MS - 1 });
			expect(isFreehand(short.ink()[0]), "one ms short of DWELL_MS").toBe(true);
		});
		it("once the shape shows, the lift point is not ink: lifted 10 px off, the shape still lands", () => {
			const moved = rig();
			draw(moved.pen, { heldMs: HELD, lift: [10, 0] });
			expect(isShape(moved.ink()[0]), "lifted 10 px off the hold").toBe(true);
		});
		it("the hold is the time the pen waited, not the lift's stamp: stamped DWELL_MS later with no wait, the freehand lands", () => {
			const stamped = rig();
			draw(stamped.pen, { heldMs: HELD, wait: false });
			expect(isFreehand(stamped.ink()[0]), "the stamp says held, the pen never waited").toBe(true);
			expect(snap.calls, "nothing unseen was fitted").toEqual([]);
			const waited = rig();
			draw(waited.pen, { heldMs: HELD });
			expect(isShape(waited.ink()[0]), "the same stroke, waited").toBe(true);
		});
	});

	describe("c: the shape lands on the stroke's own page with its time, color, width and tool", () => {
		for (const tool of ["pen", "highlighter"] as const) {
			it(`${tool}, on page 2`, () => {
				setInlineTool(tool);
				const plain = rig();
				draw(plain.pen, { from: [60, (PAGE_H + 40) * 2], heldMs: 16 });
				const freehand = plain.ink()[0]!;
				expect(freehand.page, "premise: drawn on page 2").toBe(2);
				expect(freehand.tool, "premise: the tool picked").toBe(tool);
				const held = rig();
				draw(held.pen, { from: [60, (PAGE_H + 40) * 2], heldMs: HELD });
				const shape = held.ink()[0]!;
				expect(held.ink().length).toBe(1);
				expect(isShape(shape), "the shape landed").toBe(true);
				expect(fields(shape)).toEqual(fields(freehand));
			});
		}
	});

	describe("d: undo puts the freehand back, a second undo takes it off, redo gives the shape", () => {
		it("undo, undo, redo, redo; and undo then redo", () => {
			const r = rig();
			draw(r.pen, { heldMs: HELD });
			const shape = r.ink()[0]!;
			expect(r.ink().length).toBe(1);
			expect(isShape(shape), "the shape landed").toBe(true);
			expect(r.pen.historyStep(false), "first undo").toBe(true);
			expect(r.ink().length).toBe(1);
			const freehand = r.ink()[0]!;
			expect(isFreehand(freehand), "first undo puts the freehand back").toBe(true);
			expect(freehand.page).toBe(1);
			expect(r.pen.historyStep(false), "second undo").toBe(true);
			expect(r.ink(), "second undo takes it off").toEqual([]);
			expect(r.pen.historyStep(false), "nothing left to undo").toBe(false);
			expect(r.pen.historyStep(true), "first redo").toBe(true);
			expect(r.ink().map((s) => s.id)).toEqual([freehand.id]);
			expect(r.pen.historyStep(true), "second redo").toBe(true);
			expect(r.ink().map((s) => s.id), "redo gives the shape").toEqual([shape.id]);
			expect(r.pen.historyStep(false)).toBe(true);
			expect(r.pen.historyStep(true)).toBe(true);
			expect(r.ink().map((s) => s.id), "undo then redo gives the shape").toEqual([shape.id]);
		});
		it("the freehand comes back at the shape's depth, under ink another pane added since", () => {
			const r = rig();
			draw(r.pen, { heldMs: 16, from: [40, 400] });
			draw(r.pen, { heldMs: HELD });
			const later = { ...r.ink()[0]!, id: "other-pane" };
			r.other(later);
			expect(isShape(r.ink()[1]), "the middle stroke is the shape").toBe(true);
			expect(r.pen.historyStep(false)).toBe(true);
			expect(r.ink().length).toBe(3);
			expect(isFreehand(r.ink()[1]), "the freehand is back in the middle").toBe(true);
			expect(r.ink()[2]!.id, "the other pane's ink stays on top").toBe("other-pane");
		});
	});

	describe("e: at the lift no frame shows both strokes or neither", () => {
		for (const tool of ["pen", "highlighter"] as const) {
			it(`${tool}: one add of the shape, then the wet trail clears, in the same call`, () => {
				setInlineTool(tool);
				const r = rig();
				const body = Array.from({ length: 20 }, (_, i) => [i * 12, i % 2 ? 3 : -3] as [number, number]);
				const down = { buttons: 1, button: 0, pointerType: "pen" } as PointerEvent;
				r.pen.penDown(sample(40 + body[0]![0], 100 + body[0]![1], T0), down);
				r.pen.penRaw(body.slice(1).map(([x, y], i) => sample(40 + x, 100 + y, T0 + (i + 1) * 16)), down);
				vi.advanceTimersByTime(HELD);
				r.log.length = 0;
				r.ops.length = 0;
				const end = { x: 40 + body[19]![0], y: 100 + body[19]![1] };
				r.pen.penUp({ type: "pointerup", pointerType: "pen", clientX: end.x, clientY: end.y, timeStamp: T0 + 19 * 16 + HELD } as PointerEvent);
				expect(r.ops.length, "one op at the lift").toBe(1);
				const op = r.ops[0]!;
				expect(op.type).toBe("add");
				const added = op.type === "add" ? op.strokes : [];
				expect(added.length).toBe(1);
				expect(isShape(added[0]), "the store is given the shape, never the freehand").toBe(true);
				const steps = r.log.filter((l) => l === "op:add" || l === "wet-clear" || l === "opacity:0");
				const want = tool === "highlighter" ? ["op:add", "opacity:0", "wet-clear"] : ["op:add", "wet-clear"];
				expect(steps, "the wet trail clears after the shape is in, in the lift's own call").toEqual(want);
			});
		}
	});

	describe("f: a stroke the recognizer turns down saves as drawn", () => {
		it("a held scribble lands its freehand", async () => {
			const scribble: Array<[number, number]> = [
				[0, 0], [30, 25], [5, 40], [45, 5], [10, 60], [60, 30], [0, 15], [50, 55], [20, 0], [65, 45], [15, 35], [40, 70],
			];
			const r = rig();
			draw(r.pen, { body: scribble, heldMs: HELD });
			expect(r.ink().length).toBe(1);
			await sameAsBase(r.ink(), "turnedDown");
			expect(snap.calls, "the recognizer was asked and turned it down").toEqual([null]);
			expect(r.pen.historyStep(false), "one undo").toBe(true);
			expect(r.ink(), "one undo takes it off").toEqual([]);
		});
	});
});
