import { expect, it } from "vitest";

(globalThis as { window?: unknown }).window = globalThis;

import { InkOverlayPlugin } from "../inline/InkOverlay";

type Fields = Record<string, unknown>;
const noop = () => undefined;

function rig(mode: string): Fields {
	const o = Object.create(InkOverlayPlugin.prototype) as Fields;
	const renderer = { clear: noop };
	Object.assign(o, {
		mode,
		builder: null,
		frame: { locked: true, cancel() { (this as { locked: boolean }).locked = false; } },
		clearSnapPreview: noop,
		hidePenCursor: noop,
		hideEraserCursor: noop,
		snapChip: null,
		selection: { clear: noop },
		erasePieces: new Set<string>(),
		selectionDeleteKeys: { reset: noop },
		resizeDeferred: false,
		bandSyncDeferred: false,
		mobileTools: null,
		noteZoomControls: null,
		router: null,
		wet: renderer,
		highlightWet: renderer,
		highlightWetCanvas: { setCssStyles: noop },
		tail: { clearAll: noop, prepareLive: noop },
		cssWidth: 0,
		cssHeight: 0,
		view: { dom: { ownerDocument: { defaultView: { requestAnimationFrame: () => 1, cancelAnimationFrame: noop, setTimeout: () => 1, clearTimeout: noop } } } },
		pinchScaleNow: 8.4,
		pinchGive: { from: 8.6, to: 8, startedAt: 0, raf: 0, centroid: { x: 0, y: 0 }, stepping: false, scrollLeft: 0, scrollTop: 0, paused: true },
	});
	return o;
}

const proto = InkOverlayPlugin.prototype as unknown as Record<string, (this: Fields) => void>;

it("window blur or finger ink turned pinch: a give paused for the contact goes on easing to the cap", () => {
	const o = rig("ink");
	proto.strokeAbandoned!.call(o);
	const give = o.pinchGive as { paused: boolean } | null;
	expect(give === null || give.paused === false, `give after the abandon: ${JSON.stringify(give)}`).toBe(true);
});

it("undo with the pen down mid-erase: a give paused for the contact goes on easing to the cap", () => {
	const o = rig("erase");
	proto.endLiveGestureForHistory!.call(o);
	const give = o.pinchGive as { paused: boolean } | null;
	expect(give === null || give.paused === false, `give after the undo: ${JSON.stringify(give)}`).toBe(true);
});

it("finger ink turned into a pinch by a second finger: a give paused for the contact goes on easing to the cap", () => {
	const o = rig("ink");
	Object.assign(o, { frameTicking: false, frameTickToken: null, frameRaf: 0 });
	proto.cancelFingerInkForPinch!.call(o);
	const give = o.pinchGive as { paused: boolean } | null;
	expect(give === null || give.paused === false, `give after the pinch takeover: ${JSON.stringify(give)}`).toBe(true);
});

it("the pinch that ended the finger ink takes the zoom over: the resumed ease is dropped and its frame cancelled", () => {
	const o = rig("ink");
	const cancelled: number[] = [];
	const win = (o.view as { dom: { ownerDocument: { defaultView: Record<string, unknown> } } }).dom.ownerDocument.defaultView;
	win.requestAnimationFrame = () => 7;
	win.cancelAnimationFrame = (id: number) => { cancelled.push(id); };
	Object.assign(o, { frameTicking: false, frameTickToken: null, frameRaf: 0, retiring: false, canvasMode: true, getNoteViewportState: () => ({ busy: true }) });
	proto.cancelFingerInkForPinch!.call(o);
	expect((o.pinchGive as { raf: number } | null)?.raf, "precondition: the ease resumed with a frame queued").toBe(7);
	(InkOverlayPlugin.prototype as unknown as { pinch: (this: Fields, phase: string, ratio: number, c: { x: number; y: number }) => void })
		.pinch.call(o, "start", 1, { x: 0, y: 0 });
	expect(o.pinchGive, "the new pinch owns the zoom").toBeNull();
	expect(cancelled, "the resumed ease's frame is cancelled, so the two do not fight").toEqual([7]);
});

function undoRig(): { o: Fields; scrolls: string[]; resizes: () => number } {
	const o = rig("erase");
	const scrolls: string[] = [];
	let resizes = 0;
	Object.assign(o, {
		pinchGive: null,
		frameTicking: false, frameTickToken: null, frameRaf: 0,
		scheduleRepaint: (via: string) => { scrolls.push(via); },
		replayDeferredResize: () => { resizes++; },
	});
	return { o, scrolls, resizes: () => resizes };
}

it("undo with the pen down replays a band move the contact deferred, as a blur does", () => {
	const { o, scrolls } = undoRig();
	o.bandSyncDeferred = true;
	proto.endLiveGestureForHistory!.call(o);
	expect(scrolls, "the deferred band update runs").toContain("scroll");
});

it("undo with the pen down replays a pane resize the contact deferred, as a blur does", () => {
	const { o, resizes } = undoRig();
	proto.endLiveGestureForHistory!.call(o);
	expect(resizes(), "replayDeferredResize runs once").toBe(1);
});
