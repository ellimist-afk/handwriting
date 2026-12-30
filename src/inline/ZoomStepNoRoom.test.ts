import { describe, expect, it, vi } from "vitest";

(globalThis as { window?: unknown }).window = globalThis;

import { InkOverlayPlugin } from "./InkOverlay";
import { ScrollExpansionDemand } from "./SurfaceExtent";

type Fields = Record<string, unknown>;
const TEXT = 48, AT = 148, WIDE = 640, HIGH = 480;
const TOP = 40.3;
type Axis = { place: number; room: number };

function landing(pane: number, k: number, dx: number, dy: number, own = true, from = [AT, AT]): { x: Axis; y: Axis } {
	const frames: FrameRequestCallback[] = [];
	const win = { requestAnimationFrame: (f: FrameRequestCallback): number => frames.push(f), cancelAnimationFrame: () => {}, setTimeout: (): number => 0, clearTimeout: () => {} };
	let transform = "";
	const o = Object.create(InkOverlayPlugin.prototype) as Fields;
	const step = () => Number(/translate\((-?[\d.]+)px/.exec(transform)?.[1] ?? 0), at = (x: number) => Math.fround(pane + step() + x), box = (left: number, top: number, width: number, height: number) => ({ left, top, width, height, right: left + width, bottom: top + height });
	const dom = { clientWidth: WIDE, clientHeight: HIGH, ownerDocument: { defaultView: win }, style: { getPropertyValue: () => "", setProperty: () => {}, removeProperty: () => {} }, setCssStyles: () => {}, getBoundingClientRect: () => box(at(0), Math.fround(TOP), WIDE, HIGH) };
	const scroller = { scrollLeft: from[0]!, scrollTop: from[1]!, scrollWidth: 64000, scrollHeight: 48000, clientWidth: WIDE / k, clientHeight: HIGH / k, getBoundingClientRect: () => box(at(0), Math.fround(TOP), WIDE, HIGH) };
	const text = () => box(at((TEXT - from[0]!) * k), Math.fround(TOP - from[1]! * k), 500 * k, 24 * k);
	const content = { getBoundingClientRect: text, children: [{ classList: { contains: (n: string) => n === "cm-line" }, children: [], getBoundingClientRect: text }] };
	const sizer = { style: {}, setCssStyles: () => {}, getBoundingClientRect: text };
	Object.assign(o, {
		view: { dom, scrollDOM: scroller, contentDOM: content, contentHeight: 9600, posAtCoords: () => null, requestMeasure: vi.fn(), measure: vi.fn() },
		container: { setCssStyles: vi.fn() }, frame: { locked: false }, canvasMode: true, cssScale: k, fontZoom: 1, scale: k, pinchScaleNow: k, zoomFloor: 0.05, pinchRasterScale: k, pinchRefScale: null, zoomCentre: 0, leftReserveHeld: 0,
		pinchStartPan: { x: 0, y: 0 }, pinchBand: { history: [], lastPan: { x: 0, y: 0 } }, pinchAnchor: null, pinchPending: null, pinchRaf: 0, pinchScrollAt: 0, pinchHiddenCanvases: new Map(), scrollResidual: { x: 0, y: 0, left: 0, top: 0 },
		viewportGeneration: 0, retiring: false, panAnchorHold: null, scrollExpansion: null, hostZoomSupport: true, liveForm: false, liveFormOff: !own, hostTransformScale: null, previewHostOrigin: { left: 0, top: 0, valid: false },
		viewportLayout: { width: WIDE, height: HIGH, paneWidth: WIDE, paneHeight: HIGH, gutterScreen: 0, columnBox: 500, externalScale: 1, columnInset: false, baseTransform: "none" },
		getNoteViewportState: () => ({ zoom: o.pinchScaleNow, busy: false, fitAvailable: true }), prepareViewportLayout: () => true, filePath: () => "note.md", panX: () => 0, panY: () => 0, pageContentWidth: () => 500,
		panSizer: () => sizer, syncBand: () => "none", firstSettleConsumer: () => false, setViewportScroll: () => {},
		applyPreviewInkOffset: (next: number) => { o.previewColumnLocal = (o.columnLocalAt as (k: number) => number | null).call(o, next); },
		applyViewportBox: (next: number) => {
			const rest = (o.zoomFormAt as (k: number) => boolean).call(o, next);
			o.hostTransformScale = rest ? null : next;
			transform = rest ? "" : (o.hostTransform as (k: number) => string).call(o, next);
		},
	});
	const updateExtent = vi.fn();
	Object.assign(o, { updateExtent });
	for (const name of ["restorePinchLayers", "retirePanSettle", "clearViewportPan", "updatePaperSpacing", "refreshPenCursor", "reanchorPan", "anchorPanTo", "scheduleRepaint", "handleResize", "restColumnAgainstCurrentGrant", "payCommitRepaint"]) o[name] = vi.fn();
	const pinch = (phase: "start" | "move" | "end", x: number, y: number): void => (o as unknown as InkOverlayPlugin).pinch(phase, 1, { x, y });
	const x = pane + 300, y = TOP + 240;
	pinch("start", x, y);
	pinch("move", x - dx * k, y - dy * k);
	for (const f of frames.splice(0)) f(0);
	expect([o.liveForm, step()], "premise: a zoom ran, with the step on the editor in its own form").toEqual(own ? [true, 0.001] : [false, 0]);
	if (own && pane === 0) expect(dom.getBoundingClientRect().left, "premise: the browser gives the step back in its own floats").toBe(0.0010000000474974513);
	pinch("end", x - dx * k, y - dy * k);
	const want = updateExtent.mock.calls[0]?.[1] as { left: number; top: number } | undefined;
	expect(want, "premise: the landing asked for a place").toBeDefined();
	const demand = new ScrollExpansionDemand(), width = WIDE / k, height = HIGH / k;
	const now = () => ({ left: from[0]!, top: from[1]!, width, height, edgeX: from[0]! + width + 40, edgeY: from[1]! + height + 40, origin: { left: 0, top: 0 }, fontZoom: 1, pinchScale: k });
	demand.sample("note.md", true, from[0]!, from[1]!);
	demand.reserve(now());
	demand.rebase(from[0]!, from[1]!);
	const room = demand.reserve(now(), want);
	return { x: { place: want!.left - from[0]!, room: room.x }, y: { place: want!.top - from[1]!, room: room.y } };
}

describe("the room beside and under an Infinite canvas note when a zoom lands", () => {
	for (const pane of [0, 300, 240.7]) for (const k of [0.4, 0.1, 0.05]) it(`at ${k * 100} percent, the pane ${pane} px from the screen's left, a short note: none on the side the fingers did not go to, as before for fingers that carry the page 1 px further`, () => {
		const up = landing(pane, k, 0, 1), left = landing(pane, k, 1, 0);
		expect(up.x, "beside the page, fingers that went up").toEqual({ place: 0, room: 0 });
		expect(left.y, "under the page, fingers that went left").toEqual({ place: 0, room: 0 });
		const off = (got: number, want: number) => Math.abs(got - want) * k;
		expect(Math.max(off(left.x.place, 1), off(up.y.place, 1)), `fingers that went 1 px of the note: ${left.x.place} and ${up.y.place}, off by px of the screen`).toBeLessThan(1 / 64);
		expect(Math.max(off(left.x.room, AT + 1 + 2 * WIDE / k), off(up.y.room, AT + 1 + 2 * HIGH / k)), `the pane they came to and one more: ${left.x.room} and ${up.y.room}, off by px of the screen`).toBeLessThan(1 / 64);
	});

	for (const pane of [0, 300, 240.7]) for (const k of [0.4, 0.1, 0.05]) it(`at ${k * 100} percent, the pane ${pane} px from the screen's left: ten zooms that each carry the page 1 px further are under 1/64 px of the screen off in all`, () => {
		const from = [AT, AT];
		for (let i = 0; i < 10; i++) { const went = landing(pane, k, 1, 1, true, from); from[0]! += went.x.place; from[1]! += went.y.place; }
		expect(Math.max(...from.map(at => Math.abs(at - AT - 10) * k)), `the pane stands at ${from.join(" and ")}, off by px of the screen`).toBeLessThan(1 / 64);
	});

	it("a zoom that runs in the form of rest, as on an iPad, lands where it did: a hundredth of a px across the screen is still one", () => {
		expect(landing(0, 0.4, 0.025, 1, false).x.place).toBeCloseTo(0.025, 3);
	});
});
