import { beforeEach, expect, it, vi } from "vitest";
import { computeBBox, InkStroke } from "../ink/Stroke";
import { InkOp } from "../inline/InkHistory";
import { resetTipModeForTest } from "../inline/TipMode";
import { PageBox } from "./PageMap";

const probe = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("./PdfViewerProbe", () => ({ probeViewer: () => probe.current, viewerCanvasOf: () => null }));
import { PdfInkController } from "./PdfInkController";
import { applyOp } from "./PdfInkHistory";

function stroke(id: string, x = 100): InkStroke {
	const points = [{ x, y: 100, pressure: 0.5, t: 0 }, { x: x + 10, y: 110, pressure: 0.5, t: 8 }];
	return { id, points, bbox: computeBBox(points, 2), tool: "pen", color: "#000000", width: 2, createdAt: 0, page: 1 };
}

function rig() {
	let ink: InkStroke[] = [];
	const ops: InkOp[] = [];
	const boxes: PageBox[] = [{ pageNumber: 1, leftPx: 0, topPx: 0, widthPx: 600, heightPx: 800 }];
	const scroller = { scrollLeft: 0, scrollTop: 0, classList: { add() {}, remove() {} }, querySelector: () => null };
	probe.current = { scroller, scaleFactor: 1, scaleSource: "test", pages: boxes.map((b) => ({ ...b, hasCanvas: true })) };
	const win = {
		devicePixelRatio: 1, clearTimeout() {}, setTimeout: () => 0,
		requestAnimationFrame: () => 0, cancelAnimationFrame() {},
	};
	const controller = new PdfInkController({} as HTMLElement, win as unknown as Window,
		(page) => ink.filter((s) => s.page === page), () => "pdf-id", () => ink,
		(op) => { ops.push(op); ink = applyOp(ink, op); });
	const pen = controller as unknown as { emit(op: InkOp): boolean; historyStep(redo: boolean): boolean };
	return {
		ops,
		ids: () => ink.map((s) => s.id),
		draw: (...strokes: InkStroke[]) => expect(pen.emit({ type: "add", path: "pdf-id", strokes })).toBe(true),
		otherDeviceWrote(strokes: InkStroke[]) { ink = strokes; controller.refresh(); },
		undo: () => pen.historyStep(false),
		redo: () => pen.historyStep(true),
	};
}

beforeEach(() => resetTipModeForTest());

it("redo after an adoption does not lay a stroke back over the pieces another device erased it into", () => {
	const r = rig();
	r.draw(stroke("S"));
	r.otherDeviceWrote([stroke("piece-a", 100), stroke("piece-b", 106)]);
	expect(r.undo()).toBe(true);
	expect(r.ids()).toEqual(["piece-a", "piece-b"]);
	expect(r.redo()).toBe(false);
	expect(r.ops).toHaveLength(1);
	expect(r.ids()).toEqual(["piece-a", "piece-b"]);
});

it("redo after an adoption does not bring back a stroke another device erased whole", () => {
	const r = rig();
	r.draw(stroke("S"));
	r.otherDeviceWrote([]);
	expect(r.undo()).toBe(true);
	expect(r.redo()).toBe(false);
	expect(r.ops).toHaveLength(1);
	expect(r.ids()).toEqual([]);
});

it("a refused undo after adoption leaves the surviving stroke in place and no redo", () => {
	const r = rig();
	r.draw(stroke("S", 100), stroke("T", 200));
	r.otherDeviceWrote([stroke("T", 200)]);
	expect(r.undo()).toBe(true);
	expect(r.ids()).toEqual(["T"]);
	expect(r.redo()).toBe(false);
	expect(r.ops).toHaveLength(1);
	expect(r.ids()).toEqual(["T"]);
});

it("redo with no adoption between still restores exactly what the undo removed", () => {
	const r = rig();
	r.draw(stroke("S"));
	expect(r.undo()).toBe(true);
	expect(r.ids()).toEqual([]);
	expect(r.redo()).toBe(true);
	expect(r.ids()).toEqual(["S"]);
});
