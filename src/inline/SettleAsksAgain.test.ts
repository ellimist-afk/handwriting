import { describe, expect, it, vi } from "vitest";
import { EditorSelection, EditorState, type TransactionSpec } from "@codemirror/state";

(globalThis as { window?: unknown }).window = globalThis;

import { InkOverlayPlugin } from "./InkOverlay";
import { MIN_PINCH_SCALE } from "./PinchScale";

function settle() {
	const frames: (() => void)[] = [], styles: Record<string, string> = {};
	const win = { requestAnimationFrame: vi.fn((f: () => void) => frames.push(f)), cancelAnimationFrame: vi.fn(), setTimeout: vi.fn(() => 0), clearTimeout: vi.fn() };
	const host = {
		clientWidth: 640, clientHeight: 480, ownerDocument: { defaultView: win }, getBoundingClientRect: () => ({ left: 0, top: 0 }),
		style: { getPropertyValue: (n: string) => styles[n] ?? "", setProperty: (n: string, v: string) => { styles[n] = v; }, removeProperty: (n: string) => { delete styles[n]; } },
		setCssStyles: (s: Record<string, string>) => { Object.assign(styles, s); },
	};
	const scroller = { scrollLeft: 0, scrollTop: 0, scrollWidth: 64000, scrollHeight: 48000, getBoundingClientRect: () => ({ left: 0, top: 0, width: 640, height: 480 }) };
	const own: { read(): unknown; write(v: unknown): void }[] = [], count = { asks: 0 };
	const view = {
		dom: host, scrollDOM: scroller, contentDOM: { getBoundingClientRect: () => ({ left: 0, top: 0 }), children: [] as unknown[], firstElementChild: null }, viewport: { from: 0, to: 0 }, contentHeight: 1000,
		requestMeasure: (m?: { read(): unknown; write(v: unknown): void }) => { if (m) own.push(m); else count.asks++; }, measure: vi.fn(),
		state: EditorState.create({ doc: "one\ntwo\nthree\n" }), dispatch: (spec: TransactionSpec) => { view.state = view.state.update(spec).state; },
	};
	const overlay = Object.create(InkOverlayPlugin.prototype) as Record<string, any>;
	Object.assign(overlay, {
		view, container: { setCssStyles: vi.fn() }, frame: { locked: false }, canvasMode: true, cssScale: 1, fontZoom: 1, scale: 1, pinchScaleNow: 1, zoomFloor: MIN_PINCH_SCALE, pinchRasterScale: 1, pinchRefScale: null,
		pinchStartPan: { x: 0, y: 0 }, pinchBand: { history: [], lastPan: { x: 0, y: 0 } }, pinchAnchor: null, pinchPending: null, pinchRaf: 0, pinchScrollAt: 0, pinchHiddenCanvases: new Map(), pinchPreview: false, viewportGeneration: 0,
		retiring: false, scrollExpansion: null, prepareViewportLayout: () => true, viewportLayout: { width: 640, height: 480, baseTransform: "none" }, filePath: () => "note.md", panX: () => 0, panY: () => 0, restingColumnMargin: 0,
		getNoteViewportState: () => ({ zoom: overlay.pinchScaleNow, busy: false, fitAvailable: true }), applyViewportBox: () => {}, syncBand: () => "none", firstSettleConsumer: () => true, ownScrollRange: () => EditorSelection.cursor(0),
		setViewportScroll: (l: number, t: number) => { scroller.scrollLeft = l; scroller.scrollTop = t; },
	});
	for (const name of ["restorePinchLayers", "releaseMeasures", "clearViewportPan", "updatePaperSpacing", "refreshPenCursor", "updateExtent", "reanchorPan", "scheduleRepaint", "handleResize"]) overlay[name] = vi.fn();
	const commit = (next: number) => {
		const hold = { left: 0, top: 0, ready: false, outcome: "pending", attempts: 0, request: null, issuance: [] as unknown[], generation: overlay.viewportGeneration + 1, path: "note.md", container: overlay.container, fromScale: 1, toScale: next };
		overlay.panAnchorHold = hold;
		expect(overlay.commitCameraScale(next, { left: 0, top: 0 }, hold)).toBe(true);
		return hold;
	};
	const hold = commit(0.8), frame = (n = 1) => { for (let i = 0; i < n; i++) for (const f of frames.splice(0)) f(); };
	return { overlay, hold, commit, frame, frames, count, own };
}

describe("a settle the editor stopped before", () => {
	it("asks for a measure from the second frame on, once a frame, ten times and no more", () => {
		const s = settle(), seen: number[] = [];
		expect(s.own.length, "premise: its own measure is in the editor's list").toBe(1);
		for (let i = 0; i < 20; i++) { s.frame(); seen.push(s.count.asks); }
		expect(seen).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10]);
		expect(s.frames.length, "nothing of it runs on").toBe(0);
	});
	it("asks no more once it has ended", () => {
		const s = settle();
		s.frame(3);
		s.overlay.retirePanSettle("test");
		s.frame(5);
		expect(s.count.asks).toBe(2);
	});
	it("asks at every attempt it still stands at: the editor can stop between two of them too", () => {
		const s = settle();
		s.hold.attempts = 2;
		s.frame(2);
		expect(s.count.asks).toBe(1);
	});
});

describe("nothing is asked", () => {
	it("after a settle that ended by itself in the first frame", () => {
		const s = settle();
		s.hold.outcome = "converged";
		s.overlay.panAnchorHold = null;
		s.frame(12);
		expect(s.count.asks).toBe(0);
		expect(s.frames.length).toBe(0);
	});
	it.each<[string, (o: Record<string, any>) => void]>([
		["for a settle whose place another one took", o => { o.panAnchorHold = { outcome: "pending" }; }],
		["once the zoom it settled is over", o => { o.viewportGeneration++; }],
		["in a new pinch", o => { o.pinchPreview = true; }],
		["under a pen", o => { o.frame.locked = true; }],
		["once the overlay is gone", o => { o.retiring = true; }],
	])("%s", (_, then) => {
		const s = settle();
		s.frame();
		then(s.overlay);
		s.frame(12);
		expect(s.count.asks).toBe(0);
		expect(s.frames.length).toBe(0);
	});
});
