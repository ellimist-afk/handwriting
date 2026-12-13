/**
 * A shape held on a PDF page goes off at a change of tool, size, the colour of the tool in hand, or Shape snap off, as a
 * note's does. The stroke lands as drawn and the rest of the contact is not ink.
 *
 * Before, the setters walked the open notes only. A PDF's held shape checks the same settings, but only at its next pen
 * sample or the lift, so it stayed on the page after the change and the freehand landed at the lift.
 *
 * Driven as PdfSnapPreview.test.ts drives the held shape: the controller's own pen callbacks, the note's SnapPreview and
 * the real fitter, with only the preview canvas's draw stood in for. The controller here is MOUNTED, the way an open PDF
 * pane's is, since an open view is what the setters must reach.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InkStroke } from "../ink/Stroke";
import { getInkSizeMult, setInkSizeMult, setInlineTool, setShapeSnap } from "../inline/InkOverlayToolState";
import { getInkColorHex, setInkColorHex } from "../ink/InkColor";
import { instances } from "../inline/InkOverlayRegistry";
import { resetTipModeForTest } from "../inline/TipMode";
import { PenSample } from "../input/PointerRouter";
import type { InkOp } from "../inline/InkHistory";
import { applyOp } from "./PdfInkHistory";
import { PageBox } from "./PageMap";

const probe = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("./PdfViewerProbe", () => ({ probeViewer: () => probe.current, viewerCanvasOf: () => null }));
vi.mock("../inline/MobileTools", () => ({ MobileTools: class {
	setCorner() {} refresh() {} setInking() {} closeInkSliders() {} stale() { return false; } destroy() {}
} }));
import { DWELL_MS } from "../ink/ShapeSnap";
import { SnapPreviewCanvas } from "../inline/SnapPreview";
import { PdfInkController } from "./PdfInkController";

const T0 = 100000;
const PAGE_W = 612;
const PAGE_H = 792;
const HELD = DWELL_MS + 50;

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
	mount(): void;
	unmount(): void;
	sync(): void;
	clearSnapPreview(): void;
};

let visible = false;
let mounted: Pen[] = [];

function sample(x: number, y: number, timestamp: number): PenSample {
	return { x, y, pressure: 0.5, timestamp, tiltX: 0, tiltY: 0 };
}

/** A mounted controller over one page at zoom 2, its pen wired to stand-ins as PdfSnapPreview.test.ts wires them. */
function rig() {
	const zoom = 2;
	let ink: InkStroke[] = [];
	const ops: InkOp[] = [];
	const boxes: PageBox[] = [{ pageNumber: 1, leftPx: 0, topPx: 0, widthPx: PAGE_W * zoom, heightPx: PAGE_H * zoom }];
	const scroller = {
		scrollLeft: 0, scrollTop: 0, classList: { add() {}, remove() {} }, querySelector: () => null,
		// The unmount takes its scroll listener off the bound scroller.
		addEventListener() {}, removeEventListener() {},
		getBoundingClientRect: () => ({ left: 0, top: 0, right: 2000, bottom: 4000, width: 2000, height: 4000 }),
	};
	probe.current = { scroller, scaleFactor: zoom, scaleSource: "test", pages: boxes.map((b) => ({ ...b, hasCanvas: true })) };
	const context = { clearRect() {}, save() {}, restore() {}, setLineDash() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {}, strokeRect() {} };
	const win = {
		devicePixelRatio: 1,
		navigator: { userAgent: "test", maxTouchPoints: 0 },
		setTimeout: (fn: () => void, ms?: number) => setTimeout(fn, ms) as unknown as number,
		clearTimeout: (id: number) => clearTimeout(id),
		getComputedStyle: () => ({ position: "relative" }),
		// The mount's first sync asks for a frame; no cell runs it, so the pen keeps the stand-in scroller below.
		requestAnimationFrame: () => 1,
		cancelAnimationFrame() {},
	};
	const root = { addEventListener() {}, removeEventListener() {}, querySelector: () => null, isConnected: true };
	const controller = new PdfInkController(
		root as unknown as HTMLElement,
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
	pen.mount();
	mounted.push(pen);
	pen.boundScroller = scroller;
	pen.cursorEl = { setCssStyles() {}, parentElement: null };
	pen.showCursor = () => "wrote";
	const quiet = (): unknown => new Proxy(function () {}, { get: () => quiet(), apply: () => quiet(), set: () => true });
	const part = (own: Record<string, unknown>): unknown =>
		new Proxy(own, { get: (t, k) => (k in t ? t[k as string] : quiet()), set: () => true });
	const pair = part({ wetCanvas: part({ getContext: () => context, setCssProps: () => {} }), wet: part({ pageDark: null }) });
	pen.wetOn = () => pair;
	pen.cameraFor = () => ({ x: 0, y: 0, zoom });
	pen.pageElement = () => ({ page: 1 });
	pen.backingFor = () => ({ backing: 1.5 });
	pen.attachPair = () => {};
	pen.ensureOverlay = () => {};
	// The page paint after a lift is stood in for: a mounted view paints its pages there, and these cells read the held
	// shape and what lands, not the page's pixels.
	pen.sync = () => {};
	return { pen, ink: () => ink, ops };
}
type Rig = ReturnType<typeof rig>;

const BODY = Array.from({ length: 20 }, (_, i) => [i * 12, i % 2 ? 3 : -3] as [number, number]);

/** Pen down and a wobbly line, 16 ms a sample, the pen left down; then held still until the shape shows. */
function holdShape(r: Rig): { x: number; y: number; t: number; count: number } {
	const down = { buttons: 1, button: 0, pointerType: "pen" } as PointerEvent;
	r.pen.penDown(sample(40 + BODY[0]![0], 100 + BODY[0]![1], T0), down);
	const rest = BODY.slice(1).map(([x, y], i) => sample(40 + x, 100 + y, T0 + (i + 1) * 16));
	r.pen.penRaw(rest, down);
	const end = rest[rest.length - 1]!;
	vi.advanceTimersByTime(HELD);
	expect(visible, "premise: the shape shows").toBe(true);
	return { x: end.x, y: end.y, t: end.timestamp, count: r.pen.builder!.pointCount };
}

function move(r: Rig, x: number, y: number, t: number): void {
	r.pen.penRaw([sample(x, y, t)], { buttons: 1, button: -1, pointerType: "pen" } as PointerEvent);
}

function lift(r: Rig, x: number, y: number, t: number): void {
	r.pen.penUp({ type: "pointerup", pointerType: "pen", clientX: x, clientY: y, timeStamp: t } as PointerEvent);
}

/** Largest distance of any point from the segment between the stroke's ends. */
function wobble(s: InkStroke): number {
	const a = s.points[0]!;
	const b = s.points[s.points.length - 1]!;
	const len = Math.hypot(b.x - a.x, b.y - a.y);
	return Math.max(...s.points.map((p) => Math.abs((b.x - a.x) * (a.y - p.y) - (a.x - p.x) * (b.y - a.y)) / len));
}

/** After the change: two more pen moves add nothing, and the lift lands the freehand exactly as it was at the hold. */
function landsAsDrawn(r: Rig, e: { x: number; y: number; t: number; count: number }): void {
	move(r, e.x + 40, e.y + 20, e.t + 400);
	move(r, e.x + 80, e.y + 40, e.t + 416);
	expect(r.pen.builder!.pointCount, "nothing after the shape went is ink").toBe(e.count);
	lift(r, e.x + 80, e.y + 40, e.t + 432);
	expect(r.ink().length, "one stroke lands").toBe(1);
	expect(wobble(r.ink()[0]!) > 0.5, "the freehand lands, not the shape").toBe(true);
	expect(r.ink()[0]!.points.length, "as it was when the shape showed").toBe(e.count);
}

describe("a change that would alter a shape held on a PDF takes it off at the change", () => {
	const size = getInkSizeMult("pen");
	const penColour = getInkColorHex("pen");
	const highlighterColour = getInkColorHex("highlighter");
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
		vi.setSystemTime(new Date("2026-12-12T07:00:00Z"));
		vi.stubGlobal("MutationObserver", class { observe() {} disconnect() {} });
		resetTipModeForTest();
		setShapeSnap(true);
		setInlineTool("pen");
		visible = false;
		vi.spyOn(SnapPreviewCanvas.prototype, "show").mockImplementation(() => { visible = true; return true; });
		vi.spyOn(SnapPreviewCanvas.prototype, "clear").mockImplementation(() => { visible = false; });
	});
	afterEach(() => {
		for (const pen of mounted.splice(0)) pen.unmount();
		setInkSizeMult("pen", size);
		setInkColorHex("pen", penColour);
		setInkColorHex("highlighter", highlighterColour);
		setInlineTool("pen");
		setShapeSnap(true);
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
		vi.useRealTimers();
	});

	it("PDF, hold, change size: the shape is off at the change; the stroke lands as drawn", () => {
		const r = rig();
		const e = holdShape(r);
		setInkSizeMult("pen", size === 1 ? 1.5 : 1);
		expect(visible, "off at the size change, before any pen sample or frame").toBe(false);
		landsAsDrawn(r, e);
	});

	it("the same size applied again leaves the shape, and the shape lands", () => {
		const r = rig();
		const e = holdShape(r);
		setInkSizeMult("pen", size);
		expect(visible, "an unchanged size leaves the shape").toBe(true);
		lift(r, e.x, e.y, e.t + 432);
		expect(r.ink().length).toBe(1);
		expect(wobble(r.ink()[0]!) < 1e-6, "the shape lands").toBe(true);
	});

	it("the colour of the pen in hand: off at the change; the stroke lands as drawn", () => {
		const r = rig();
		const e = holdShape(r);
		setInkColorHex("pen", penColour === "#ff0000" ? "#00ff00" : "#ff0000");
		expect(visible, "off at the colour change").toBe(false);
		landsAsDrawn(r, e);
	});

	it("the same colour applied again, or the other tool's colour changed, leaves the shape", () => {
		const r = rig();
		holdShape(r);
		setInkColorHex("pen", penColour.toUpperCase());
		expect(visible, "the pen's own colour again leaves it").toBe(true);
		setInkColorHex("highlighter", highlighterColour === "#ffd60a" ? "#a9e34b" : "#ffd60a");
		expect(visible, "the highlighter's colour is not the colour in hand").toBe(true);
	});

	it("a tool change: off at the change; the stroke lands as drawn", () => {
		const r = rig();
		const e = holdShape(r);
		setInlineTool("highlighter");
		expect(visible, "off at the tool change").toBe(false);
		landsAsDrawn(r, e);
	});

	it("Shape snap off: off at the change; the stroke lands as drawn", () => {
		const r = rig();
		const e = holdShape(r);
		setShapeSnap(false);
		expect(visible, "off when Shape snap goes off").toBe(false);
		landsAsDrawn(r, e);
	});

	it("a closed PDF view is not kept by the list: a change after unmount does not reach it", () => {
		const r = rig();
		r.pen.unmount();
		mounted = mounted.filter((p) => p !== r.pen);
		const clear = vi.spyOn(r.pen, "clearSnapPreview");
		setInkSizeMult("pen", size === 1 ? 1.5 : 1);
		setInlineTool("highlighter");
		expect(clear, "the closed view is not told").not.toHaveBeenCalled();
	});

	it("on a note too: the colour of the tool in hand takes a held shape off; the same colour or the other tool's does not", () => {
		const note = { clearSnapPreview: vi.fn() };
		const notes = instances as unknown as Set<unknown>;
		notes.add(note);
		try {
			setInkColorHex("pen", penColour);
			setInkColorHex("highlighter", highlighterColour === "#ffd60a" ? "#a9e34b" : "#ffd60a");
			expect(note.clearSnapPreview, "the same pen colour, or the highlighter's, leaves it").not.toHaveBeenCalled();
			setInkColorHex("pen", penColour === "#ff0000" ? "#00ff00" : "#ff0000");
			expect(note.clearSnapPreview, "the pen's colour changed: off").toHaveBeenCalledTimes(1);
		} finally {
			notes.delete(note);
		}
	});
});
