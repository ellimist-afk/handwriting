import { describe, expect, it, vi } from "vitest";

(globalThis as { window?: unknown }).window = globalThis;

import { InkOverlayPlugin } from "./InkOverlay";
import { MAX_PINCH_SCALE, PINCH_GIVE } from "./PinchScale";

const CAP = MAX_PINCH_SCALE;
const PAST_CAP = CAP * (6.4 / 6);

type Phase = "start" | "move" | "end";
type Point = { x: number; y: number };
type Fields = Record<string, unknown>;

interface OverlayPrototype {
	pinch(this: unknown, phase: Phase, ratio: number, centroid: Point): void;
	restoreViewportLayout(this: unknown): void;
}

function makeRig(shared?: { view: Fields }) {
	let view: Fields;
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	let host: any;
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	let scroller: any;
	let requestMeasure: ReturnType<typeof vi.fn>;
	let measure: ReturnType<typeof vi.fn>;
	let setTimeout: ReturnType<typeof vi.fn>;
	let clearTimeout: ReturnType<typeof vi.fn>;
	const frames = new Map<number, FrameRequestCallback>();
	const timers = new Map<number, () => void>();
	const hostStyles: Record<string, string> = {};

	if (shared) {
		view = shared.view;
		host = view.dom as Fields;
		scroller = view.scrollDOM as Fields;
		requestMeasure = view.requestMeasure as ReturnType<typeof vi.fn>;
		measure = view.measure as ReturnType<typeof vi.fn>;
		const sharedWin = (host.ownerDocument as Fields).defaultView as Fields;
		setTimeout = sharedWin.setTimeout as ReturnType<typeof vi.fn>;
		clearTimeout = sharedWin.clearTimeout as ReturnType<typeof vi.fn>;
	} else {
		let nextFrame = 1;
		const requestAnimationFrame = vi.fn((callback: FrameRequestCallback): number => {
			const id = nextFrame++;
			frames.set(id, callback);
			return id;
		});
		const cancelAnimationFrame = vi.fn((id: number): void => {
			frames.delete(id);
		});
		let nextTimer = 1;
		setTimeout = vi.fn((callback: () => void, _ms: number): number => {
			const id = nextTimer++;
			timers.set(id, callback);
			return id;
		});
		clearTimeout = vi.fn((id: number): void => {
			timers.delete(id);
		});
		const win = { requestAnimationFrame, cancelAnimationFrame, setTimeout, clearTimeout };
		host = {
			clientWidth: 640, clientHeight: 480,
			ownerDocument: { defaultView: win },
			getBoundingClientRect: () => ({ left: 0, top: 0 }),
			style: {
				removeProperty(name: string): void { delete hostStyles[name]; },
			},
			setCssStyles(styles: Record<string, string>): void { Object.assign(hostStyles, styles); },
		};
		scroller = {
			scrollLeft: 12,
			scrollTop: 20,
			getBoundingClientRect: () => ({ left: 0, top: 0 }),
		};
		requestMeasure = vi.fn();
		measure = vi.fn();
		view = { dom: host, scrollDOM: scroller, contentDOM: { getBoundingClientRect: () => ({ left: 0, top: 0 }), children: [] as unknown[] }, posAtCoords: () => null, requestMeasure, measure };
	}

	const overlay = Object.create(InkOverlayPlugin.prototype) as Fields;
	overlay.view = view;
	const containerStyles = vi.fn();
	overlay.container = { setCssStyles: containerStyles };
	overlay.frame = { locked: false }; overlay.cssScale = 1; overlay.fontZoom = 1;
	overlay.builder = null; overlay.mode = "ink";
	overlay.camera = { snapshot: { x: 0, y: 0, zoom: 1 } };
	overlay.canvasMode = true;
	overlay.pinchScaleNow = 1;
	overlay.pinchRasterScale = 1;
	overlay.pinchRefScale = null;
	overlay.pinchStartPan = { x: 0, y: 0 };
	overlay.pinchBand = { history: [] as number[], lastPan: { x: 0, y: 0 } };
	overlay.pinchAnchor = null;
	overlay.pinchPending = null;
	overlay.pinchRaf = 0;
	overlay.pinchScrollAt = 0;
	overlay.pinchHiddenCanvases = new Map();
	overlay.handleResize = vi.fn();
	overlay.getNoteViewportState = () => ({ busy: false });
	overlay.prepareViewportLayout = () => {
		if (!overlay.viewportLayout) overlay.viewportLayout = { width: 640, height: 480, baseTransform: "none" };
		return true;
	};
	overlay.viewportLayout = { width: 640, height: 480, baseTransform: "none" };
	overlay.applyViewportBox = (next: number) => host.setCssStyles({ transform: `scale(${next})`, transformOrigin: "0 0" });
	const settles: number[] = [];
	const settleScrolls: { left: number; top: number }[] = [];
	const settleTargets: { x: number; y: number }[] = [];
	overlay.commitCameraScale = (next: number, scroll?: { left: number; top: number }) => {
		settles.push(next);
		if (scroll) settleScrolls.push(scroll);
		const anchor = overlay.pinchAnchor as { targetX?: number; targetY?: number; focalX?: number; focalY?: number } | null;
		if (anchor) settleTargets.push({ x: anchor.targetX ?? anchor.focalX ?? NaN, y: anchor.targetY ?? anchor.focalY ?? NaN });
		overlay.pinchScaleNow = next;
		overlay.cssScale = next;
		host.setCssStyles({ transform: `scale(${next})`, transformOrigin: "0 0" });
		(view as { requestMeasure: () => void }).requestMeasure();
		return true;
	};

	const prototype = InkOverlayPlugin.prototype as unknown as OverlayPrototype;
	const onPinch = (phase: Phase, ratio: number, centroid: Point): void =>
		prototype.pinch.call(overlay, phase, ratio, centroid);
	const runNextFrame = (): void => {
		const entry = frames.entries().next().value as [number, FrameRequestCallback] | undefined;
		if (!entry) throw new Error("expected one requested animation frame");
		frames.delete(entry[0]);
		entry[1](0);
	};
	const runLastFrame = (): void => {
		const entries = [...frames.entries()];
		const entry = entries[entries.length - 1];
		if (!entry) throw new Error("expected a requested animation frame");
		frames.delete(entry[0]);
		entry[1](0);
	};
	const runFrames = (): number => {
		let n = 0;
		while (frames.size) { runNextFrame(); n++; }
		return n;
	};
	const fireTimers = (): number => {
		const due = [...timers.values()];
		timers.clear();
		for (const callback of due) callback();
		return due.length;
	};
	const entry = (name: "requestMeasure" | "measure"): unknown => Object.getOwnPropertyDescriptor(view, name)?.value;
	const held = (): boolean => entry("requestMeasure") !== requestMeasure && entry("measure") !== measure;
	const plainCalls = (): number => requestMeasure.mock.calls.filter((call) => call.length === 0 || call[0] === undefined).length;
	const previewAt = (ratio: number): void => { onPinch("move", ratio, { x: 100, y: 80 }); runNextFrame(); };
	const reset = (): void => { overlay.viewportLayout = null; prototype.restoreViewportLayout.call(overlay); };

	return { onPinch, previewAt, runNextFrame, runLastFrame, runFrames, fireTimers, entry, held, plainCalls, requestMeasure, measure, containerStyles, view, overlay, settles, settleScrolls, settleTargets, setTimeout, clearTimeout, reset, pendingTimers: () => timers.size, pendingFrames: () => frames.size, scale: () => overlay.pinchScaleNow as number, scroller, transform: () => hostStyles.transform };
}

const centroid = { x: 100, y: 80 };

describe("InkOverlay pinch preview holds CodeMirror's measuring", () => {
	it("holds both entries for the preview and replays what was asked, last per key, at the settle", () => {
		const rig = makeRig();
		rig.onPinch("start", 1, centroid);
		rig.previewAt(2);
		expect(rig.held(), "the preview frame did not take both entries").toBe(true);

		const ask = rig.view.requestMeasure as (request?: object) => void;
		const keyedFirst = { key: "k", read: () => 1 }, keyedLast = { key: "k", read: () => 2 }, unkeyed = { read: () => 3 };
		ask();
		ask(keyedFirst);
		ask(unkeyed);
		ask(keyedLast);
		ask(unkeyed);
		expect(rig.requestMeasure, "a mid-preview request reached CodeMirror").not.toHaveBeenCalled();
		expect(rig.measure).not.toHaveBeenCalled();

		rig.onPinch("end", 2, centroid);
		expect(rig.held()).toBe(false);
		expect(rig.entry("requestMeasure"), "the settle did not put the scheduler back").toBe(rig.requestMeasure);
		expect(rig.entry("measure"), "the settle did not put the sink back").toBe(rig.measure);
		const objects = rig.requestMeasure.mock.calls.map((call) => call[0]).filter((request) => request !== undefined);
		expect(objects, "keyed requests replay last-per-key, unkeyed ones once").toEqual([keyedLast, unkeyed]);
		expect(rig.plainCalls()).toBe(1);
		expect(rig.measure, "CodeMirror does not measure again after the settle").toHaveBeenCalledTimes(1);
		expect(rig.measure).toHaveBeenCalledWith(false);
		const plainAt = rig.requestMeasure.mock.calls.findIndex((call) => call.length === 0 || call[0] === undefined);
		expect(rig.measure.mock.invocationCallOrder[0]!, "the fold came after the settle's own request").toBeLessThan(rig.requestMeasure.mock.invocationCallOrder[plainAt]!);
		expect(rig.pendingFrames(), "the release left a frame queued").toBe(0);
		expect(rig.pendingTimers(), "the lost-end timer outlived the settle").toBe(0);
		expect(rig.containerStyles.mock.calls.map((c) => c[0])).toEqual([{ overflow: "visible" }, { overflow: "hidden" }]);
	});

	it("a measure callback CodeMirror scheduled before the hold resolves to the shadow and measures after the settle", () => {
		const rig = makeRig();
		const scheduledBeforeTheHold = () => (rig.view as { measure: (flush?: boolean) => void }).measure();
		rig.onPinch("start", 1, centroid);
		rig.previewAt(2);
		scheduledBeforeTheHold();
		expect(rig.measure, "the pending callback measured under the preview").not.toHaveBeenCalled();
		rig.onPinch("end", 2, centroid);
		rig.runFrames();
		expect(rig.measure, "the swallowed callback was never made up for").toHaveBeenCalledTimes(1);
	});

	it("holds nothing outside a preview and nothing after a settle", () => {
		const rig = makeRig();
		const ask = rig.view.requestMeasure as (request?: object) => void;
		ask();
		expect(rig.requestMeasure).toHaveBeenCalledTimes(1);
		expect(rig.setTimeout).not.toHaveBeenCalled();
		rig.onPinch("start", 1, centroid);
		rig.previewAt(2);
		rig.onPinch("end", 2, centroid);
		rig.runFrames();
		(rig.view as { measure: () => void }).measure();
		ask();
		expect(rig.requestMeasure).toHaveBeenCalledTimes(3);
		expect(rig.measure).toHaveBeenCalledTimes(1);
	});

	it("the router's cancel, an end at the start ratio, releases", () => {
		const rig = makeRig();
		rig.onPinch("start", 1, centroid);
		rig.previewAt(2);
		(rig.view.requestMeasure as () => void)();
		rig.onPinch("end", 1, centroid);
		expect(rig.held()).toBe(false);
		rig.runFrames();
		expect(rig.measure).toHaveBeenCalledTimes(1);
	});

	it("the reset path releases, with the make-up measure a frame later (it can run inside CodeMirror's update)", () => {
		const rig = makeRig();
		rig.onPinch("start", 1, centroid);
		rig.previewAt(2);
		(rig.view.requestMeasure as () => void)();
		rig.reset();
		expect(rig.held()).toBe(false);
		expect(rig.measure, "the reset measured synchronously").not.toHaveBeenCalled();
		expect(rig.pendingFrames()).toBe(1);
		rig.runFrames();
		expect(rig.measure).toHaveBeenCalledTimes(1);
	});

	it("a deferred make-up measure that fires under a newer hold belongs to that hold", () => {
		const rig = makeRig();
		rig.onPinch("start", 1, centroid);
		rig.previewAt(2);
		(rig.view.requestMeasure as () => void)();
		rig.reset();
		rig.onPinch("start", 1, centroid);
		rig.onPinch("move", 2, centroid);
		rig.runLastFrame();
		expect(rig.held()).toBe(true);
		rig.runFrames();
		expect(rig.measure, "the captured sink measured under the new hold").not.toHaveBeenCalled();
		rig.onPinch("end", 2, centroid);
		expect(rig.measure, "the swallowed callback was not replayed at the new hold's release").toHaveBeenCalledTimes(1);
	});

	it("the watchdog re-anchors at the raw client centroid, so a still constrained hold does not move", () => {
		const rig = makeRig();
		rig.onPinch("start", 1, centroid);
		const anchor = rig.overlay.pinchAnchor as { constraint: unknown; targetX: number; targetY: number; focalX: number };
		anchor.constraint = { clientX: centroid.x, clientY: centroid.y, offsetX: -50, offsetY: 0, geometry: null };
		anchor.targetX = centroid.x - 50; anchor.targetY = centroid.y;
		rig.previewAt(2);

		const lift = makeRig();
		lift.onPinch("start", 1, centroid);
		const liftAnchor = lift.overlay.pinchAnchor as { constraint: unknown; targetX: number; targetY: number };
		liftAnchor.constraint = { clientX: centroid.x, clientY: centroid.y, offsetX: -50, offsetY: 0, geometry: null };
		liftAnchor.targetX = centroid.x - 50; liftAnchor.targetY = centroid.y;
		lift.previewAt(2);
		lift.onPinch("end", 2, centroid);

		const beforeTransform = rig.transform();
		rig.fireTimers();
		const next = rig.overlay.pinchAnchor as { focalX: number; constraint: { clientX: number } | null };
		expect(next.focalX, "the re-anchor took the offset target as the fingers").toBe(centroid.x);
		expect(next.constraint?.clientX ?? next.focalX).toBe(centroid.x);
		expect(rig.settles, "the watchdog settled more than once").toHaveLength(1);
		expect(rig.transform(), "the scale changed for a still hold").toBe(beforeTransform);
		expect(rig.settleTargets[0], "the accepted target reaching the settle was not client + offset").toEqual({ x: centroid.x - 50, y: centroid.y });
		expect(rig.settleScrolls[0], "the watchdog did not settle where a normal lift would").toEqual(lift.settleScrolls[0]);
	});

	it("a deferred replay fires after a successor overlay installed its own hold on the same view, and belongs to that hold", () => {
		const a = makeRig();
		a.onPinch("start", 1, centroid);
		a.previewAt(2);
		(a.view.requestMeasure as () => void)();
		a.reset();
		expect(a.overlay.view, "A's view was cleared on teardown").toBe(a.view);

		const b = makeRig({ view: a.view });
		b.onPinch("start", 1, centroid);
		b.onPinch("move", 2, centroid);
		a.runLastFrame();
		expect(b.held(), "B's hold did not take on the shared view").toBe(true);

		a.runFrames();
		expect(a.measure, "the captured sink measured beneath a successor's hold").not.toHaveBeenCalled();
		expect(
			(b.overlay.measureHold as { swallowed: boolean } | null)?.swallowed,
			"B's hold did not record the swallowed callback"
		).toBe(true);

		b.onPinch("end", 2, centroid);
		expect(a.measure, "the swallowed callback did not replay exactly once, at B's release").toHaveBeenCalledTimes(1);
	});

	it("the watchdog settles a live preview in place and re-anchors it; later ratios continue from there", () => {
		const rig = makeRig();
		rig.onPinch("start", 1, centroid);
		rig.previewAt(2);
		(rig.view.requestMeasure as () => void)();
		rig.previewAt(2.5);
		expect(rig.pendingTimers(), "each preview frame armed its own timer").toBe(1);

		expect(rig.fireTimers()).toBe(1);
		expect(rig.settles, "the watchdog did not settle at the scale on screen").toEqual([2.5]);
		expect(rig.held(), "the watchdog left the entries held").toBe(false);
		expect(rig.pendingTimers()).toBe(0);
		rig.runFrames();
		expect(rig.measure, "CodeMirror does not measure again after the watchdog").toHaveBeenCalledTimes(1);

		rig.previewAt(3);
		expect(rig.scale()).toBeCloseTo(3, 6);
		expect(rig.held(), "the continued gesture did not hold again").toBe(true);
		rig.onPinch("end", 3, centroid);
		expect(rig.scale()).toBeCloseTo(3, 6);
		expect(rig.settles).toEqual([2.5, 3]);
		expect(rig.held()).toBe(false);
	});

	it("the watchdog firing on a preview past the cap eases it back to the cap and settles there, not re-anchored past it", () => {
		const now = vi.spyOn(performance, "now").mockReturnValue(1000);
		try {
			const rig = makeRig();
			rig.overlay.pinchGive = null;
			rig.onPinch("start", 1, centroid);
			expect(PAST_CAP, "premise: the preview stays inside the give").toBeLessThan(CAP * PINCH_GIVE);
			rig.previewAt(PAST_CAP);
			expect(rig.scale(), "premise: the preview is past the cap").toBeGreaterThan(CAP);
			expect(rig.fireTimers(), "premise: the watchdog fired").toBe(1);
			expect({ easing: rig.overlay.pinchGive !== null, settles: rig.settles }, "the watchdog's lift eases back to the cap, with nothing settled yet").toEqual({ easing: true, settles: [] });
			now.mockReturnValue(5000);
			rig.runFrames();
			expect({ scale: rig.scale(), settles: rig.settles }, "the gesture settled at the cap").toEqual({ scale: CAP, settles: [CAP] });
		} finally { now.mockRestore(); }
	});

	it("a shadow is inert once its hold is over, and a wrapper that took the entry keeps it", () => {
		const rig = makeRig();
		rig.onPinch("start", 1, centroid);
		rig.previewAt(2);
		const shadow = rig.entry("requestMeasure") as (request?: object) => void;
		(rig.view.requestMeasure as () => void)();
		const foreign = vi.fn((request?: object) => shadow(request));
		Object.defineProperty(rig.view, "requestMeasure", { configurable: true, writable: true, value: foreign });
		rig.onPinch("end", 2, centroid);
		expect(rig.entry("requestMeasure"), "the release clobbered the wrapper that owns the entry").toBe(foreign);
		expect(rig.entry("measure")).toBe(rig.measure);
		expect(foreign).toHaveBeenCalledTimes(1);
		expect(rig.requestMeasure).toHaveBeenCalledTimes(1);
		shadow();
		expect(rig.requestMeasure).toHaveBeenCalledTimes(2);
	});
});

describe("the zoom watchdog under a pen contact", () => {
	type Contact = "ink" | "pan";
	type Give = { paused: boolean } | null;
	const proto = InkOverlayPlugin.prototype as unknown as Record<string, (this: Fields, ...args: unknown[]) => void>;

	function pausedUnderPen(contact: Contact) {
		const rig = makeRig();
		const o = rig.overlay;
		o.pinchGive = null;
		o.wheelZoomRun = { isLive: false };
		const attempts: number[] = [];
		const commit = o.commitCameraScale as (next: number, scroll?: { left: number; top: number }) => boolean;
		o.commitCameraScale = (next: number, scroll?: { left: number; top: number }) => {
			attempts.push(next);
			return (o.frame as { locked: boolean }).locked ? false : commit(next, scroll);
		};
		const panCleared = vi.fn();
		o.clearViewportPan = panCleared;
		const now = vi.spyOn(performance, "now").mockReturnValue(1000);
		rig.onPinch("start", 1, centroid);
		rig.previewAt(PAST_CAP);
		rig.onPinch("end", PAST_CAP, centroid);
		expect(o.pinchGive, "premise: the lift past the cap started the ease back").not.toBeNull();
		proto.beforePenDown!.call(o);
		if (contact === "ink") { (o.frame as { locked: boolean }).locked = true; o.builder = {}; o.mode = "ink"; }
		else o.mode = "pan";
		expect((o.pinchGive as Give)?.paused, "premise: the pen paused the ease").toBe(true);
		const before = { scale: rig.scale(), transform: rig.transform() };
		const still = () => ({ paused: (o.pinchGive as Give)?.paused ?? null, scale: rig.scale(), transform: rig.transform(), commits: [...attempts], panCleared: panCleared.mock.calls.length });
		const unmoved = { paused: true, scale: before.scale, transform: before.transform, commits: [], panCleared: 0 };
		const endContact = (): void => { (o.frame as { locked: boolean }).locked = false; o.builder = null; o.mode = "ink"; };
		const lift = (): void => { endContact(); if ((o.pinchGive as Give)?.paused) proto.resumePinchGive!.call(o); };
		const after = (ms: number): void => { now.mockReturnValue(1000 + ms); rig.runFrames(); };
		return { rig, o, attempts, still, unmoved, endContact, lift, after, now };
	}

	it("C6: the watchdog at 10 s moves nothing under the pen, and the lift lands the cap", () => {
		const t = pausedUnderPen("ink");
		try {
			expect(t.rig.fireTimers(), "premise: the watchdog fired").toBeGreaterThan(0);
			t.after(10_000);
			expect(t.still(), "the watchdog moved the page under the pen").toEqual(t.unmoved);
			t.now.mockReturnValue(11_000); t.lift(); t.after(10_600);
			expect({ scale: t.rig.scale(), settles: t.rig.settles }, "the lift's ease lands the cap").toEqual({ scale: CAP, settles: [CAP] });
		} finally { t.now.mockRestore(); }
	});

	it("C7: a second end while the ease is paused under the pen moves nothing", () => {
		const t = pausedUnderPen("ink");
		try {
			t.rig.onPinch("end", 1, centroid);
			t.after(500);
			expect(t.still(), "a second end moved the page under the pen").toEqual(t.unmoved);
			t.now.mockReturnValue(2000); t.lift(); t.after(1600);
			expect({ scale: t.rig.scale(), settles: t.rig.settles }, "the lift's ease lands the cap").toEqual({ scale: CAP, settles: [CAP] });
		} finally { t.now.mockRestore(); }
	});

	it("C8: under the pan tool (frame live) the watchdog moves nothing either", () => {
		const t = pausedUnderPen("pan");
		try {
			expect((t.o.frame as { locked: boolean }).locked, "premise: the pan leaves the frame live").toBe(false);
			expect(t.rig.fireTimers(), "premise: the watchdog fired").toBeGreaterThan(0);
			t.after(10_000);
			expect(t.still(), "the watchdog stepped the page to the cap under the pan drag").toEqual(t.unmoved);
		} finally { t.now.mockRestore(); }
	});

	it("C9: a pinch start under the pen keeps the paused ease, and the watchdog then moves nothing", () => {
		const t = pausedUnderPen("ink");
		t.o.getNoteViewportState = () => ({ busy: (t.o.frame as { locked: boolean }).locked || t.o.builder !== null || t.o.mode !== "ink" });
		try {
			t.rig.onPinch("start", 1, centroid);
			expect((t.o.pinchGive as Give)?.paused ?? null, "the start dropped the paused ease").toBe(true);
			t.rig.fireTimers();
			t.after(10_500);
			expect(t.still(), "the page moved under the pen at 10.5 s").toEqual(t.unmoved);
		} finally { t.now.mockRestore(); }
	});

	it("C10: a contact that ends without a lift after the watchdog still lands the cap and lets the hold go", () => {
		const t = pausedUnderPen("ink");
		const noop = (): void => undefined;
		const layer = { clear: noop, clearAll: noop, prepareLive: noop };
		Object.assign(t.o, { scheduleRepaint: noop, replayDeferredResize: noop, wet: layer, highlightWet: layer, tail: layer, highlightWetCanvas: { setCssStyles: noop }, cssWidth: 0, cssHeight: 0 });
		try {
			t.rig.fireTimers();
			t.after(10_000);
			t.now.mockReturnValue(11_000); t.endContact(); proto.contactEndedWithoutLift!.call(t.o, false); t.after(10_600);
			expect({ scale: t.rig.scale(), hold: t.o.measureHold ?? null }, "after the contact the page sits at the cap with no hold").toEqual({ scale: CAP, hold: null });
		} finally { t.now.mockRestore(); }
	});

	it("C11: the canvas going off under the pen still takes the preview and the hold down", () => {
		const t = pausedUnderPen("ink");
		try {
			proto.endZoomGestureInFlight!.call(t.o);
			t.o.canvasMode = false;
			t.now.mockReturnValue(2000); t.lift(); t.after(1600);
			expect({ preview: t.o.pinchPreview, hold: t.o.measureHold ?? null }, "the preview or the hold stayed up").toEqual({ preview: false, hold: null });
		} finally { t.now.mockRestore(); }
	});
});
