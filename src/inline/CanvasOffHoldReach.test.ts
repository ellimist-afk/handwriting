import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mountOverlay, type MountedOverlay } from "./mountRig.test.util";
import { noteCameras } from "./NoteCamera";

const PATH = "canvas-off-hold-reach.md";
const LAST_BOTTOM = 1000;
const HELD_TOP = 2000;
const MOVED_TOP = 1500;

type Measure = { key: unknown; read: () => number[] | null; write: (before: number[] | null) => void };
type Report = { top: number; writes: number; attempts: number; outcome: string; endedBy: string | null } | null;

let mounted: MountedOverlay | null = null;

function landInBlankRoom(reach: number) {
	const m = mountOverlay(PATH);
	mounted = m;
	const o = m.o;
	const scroller = m.scrollDOM as unknown as { scrollLeft: number; scrollTop: number; scrollWidth: number; scrollHeight: number };
	scroller.scrollWidth = 800;
	scroller.scrollHeight = 4000;
	scroller.scrollTop = HELD_TOP;
	const view = o.view as Record<string, unknown>;
	const state = view.state as Record<string, unknown>;
	state.doc = { length: 20 };
	state.facet = () => [];
	view.viewport = { from: 0, to: 0 };
	view.contentHeight = LAST_BOTTOM;
	view.scaleY = 1;
	view.lineBlockAt = () => ({ from: 10, to: 20, top: LAST_BOTTOM - 20, bottom: LAST_BOTTOM, height: 20 });
	const measures: Measure[] = [];
	view.requestMeasure = (measure: Measure) => void measures.push(measure);
	o.canvasMode = false;
	o.pinchScaleNow = 1;
	o.viewportPan = null;
	o.scrollExpansion = null;
	o.viewportLayout = { width: 800, height: 600, baseTransform: "none", externalScale: 1, columnLocal: null };
	o.restoreViewportLayout = () => { o.viewportLayout = null; };
	for (const name of ["updatePaperSpacing", "applyColumnHold", "handleResize", "scheduleRepaint"]) o[name] = vi.fn();
	o.firstSettleConsumer = () => true;
	o.setViewportScroll = (left: number, top: number) => {
		scroller.scrollLeft = left;
		scroller.scrollTop = Math.min(top, reach);
	};
	const landed = (o.landCanvasOff as () => string).call(o);
	const report = (): Report => (o.canvasOffHoldReport as () => Report).call(o);
	return { scroller, measures, landed, report };
}

function readback(measure: Measure | undefined): void {
	if (!measure) throw new Error("premise: the hold asked no readback here");
	measure.write(measure.read());
}

beforeEach(() => noteCameras.clear());
afterEach(() => {
	mounted?.destroy();
	mounted = null;
	noteCameras.clear();
	vi.restoreAllMocks();
});

describe("the canvas-off place hold says held only with the page at its held place", () => {
	it("the held top out of the scroller's reach: the write-back changes nothing, and the hold ends failed with the warning, not held", () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		const r = landInBlankRoom(MOVED_TOP);
		expect(r.landed, "premise: the land ran through").toBe("done");
		expect(r.measures.length, "premise: the hold stood in the blank room and asked one readback").toBe(1);
		r.scroller.scrollTop = MOVED_TOP;
		readback(r.measures[0]);
		const report = r.report();
		expect(r.scroller.scrollTop, "premise: the scroller could not reach the held top").toBe(MOVED_TOP);
		expect(report?.writes, `one write-back was tried: ${JSON.stringify(report)}`).toBe(1);
		expect(report?.outcome, `the page is ${HELD_TOP - MOVED_TOP} px off its held top: ${JSON.stringify(report)}`).toBe("failed");
		expect(warn, "the warning").toHaveBeenCalledWith("Canvas off: the held place did not settle");
	});

	it("the held top in reach: one write-back puts it back, the next readback needs nothing, and the hold is held", () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		const r = landInBlankRoom(Number.POSITIVE_INFINITY);
		expect(r.landed, "premise: the land ran through").toBe("done");
		expect(r.measures.length, "premise: the hold stood in the blank room and asked one readback").toBe(1);
		r.scroller.scrollTop = MOVED_TOP;
		readback(r.measures[0]);
		expect(r.measures.length, "the write-back moved the scroll, so a second readback was asked").toBe(2);
		readback(r.measures[1]);
		const report = r.report();
		expect(r.scroller.scrollTop).toBe(HELD_TOP);
		expect([report?.outcome, report?.writes, report?.attempts], JSON.stringify(report)).toEqual(["held", 1, 1]);
		expect(warn).not.toHaveBeenCalled();
	});
});
