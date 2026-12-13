/**
 * Attached ink at a pinch's end: every group whose word is in the drawn range shows at a correction read in the layout
 * the end left, in the frame that end paints, by lift, cancel, cap, give or refused settle. The overlay rig runs the real
 * pinch, settle, measure hold and follow read. The word's place is the layout's: DRIFT world units lower once the pane
 * is laid out at a zoom other than 100% (device arm two), plus `shift` for a layout change the test makes.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Prec, StateEffect } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { consumeViewportScroll } from "./InkOverlay";
import { openRepaintRig, type RepaintRig } from "./overlayRig.testutil";
import { inlineInk } from "./InkOverlayRegistry";
import { targetAt, type AttachmentRecord } from "./InkAttachments";
import { noteToVisual } from "./ZoomScale";
import { WheelZoomRun } from "./WheelZoom";
import { GROUP_READS_PER_MEASURE } from "./AttachFollow";
import type { AttachedGroup } from "./InkOverlayAttachedLayer";
import type { InkStroke } from "../ink/Stroke";

type Fields = Record<string, any>;
type P = { x: number; y: number };

/** How far a word sits from its 100% place once the pane is laid out at another zoom, world units. */
const DRIFT = 0.75;
/** Where the fingers are, client px. */
const AT: P = { x: 300, y: 200 };

/** The pinch fields at their initial values (InkOverlay.ts field initializers), which the rig leaves unset. */
function pinchReady(o: Fields): void {
	const init: Fields = {
		wheelZoomRun: new WheelZoomRun(), wheelZoomTimer: 0, pinchPending: null, pinchScrollAt: 0, pinchPaintedValid: false, pinchPaintedX: 0,
		pinchPaintedY: 0, pinchPaintedOffsetX: 0, pinchPaintedOffsetY: 0, pinchGiveEnding: false, measureHold: null, pinchRatioBase: 1, pinchGive: null,
		pinchLastRatio: 1, pinchPaintedTarget: null, pinchStartPan: { x: 0, y: 0 }, pinchBand: { history: [], lastPan: { x: 0, y: 0 } },
		previewSettleOwed: false, previewPaintedBlank: null, pinchComposite: false, previewColumnLocal: null, pinchRaf: 0, pinchRasterScale: 1,
		rasterColumnLocal: null, previewAnchorStale: false, repaintDeferredByPinch: false, pinchDeferTimer: 0, viewportStyleDirty: null,
		paperPanWritten: null, previewPaperEl: null, previewPaperPitch: 0, previewPaperPhaseX: 0, previewPaperPhaseY: 0, previewPaperBox: null,
		previewPaperKd: 0, previewPaperBoxDirty: false, previewPaperInset: "", previewPaperTransform: "", previewPaperHandoff: false,
		previewPaperSettling: false, previewPaperEnded: null, previewPaperSwaps: 0, inQueuedFrame: false, inUpdate: false,
		previewInkOffset: 0, previewInkOffsetY: 0, predReal: [], predLastTail: [],
	};
	for (const [k, v] of Object.entries(init)) if (o[k] === undefined) o[k] = v;
	const view = o.view as Fields;
	view.dom.getBoundingClientRect ??= () => view.scrollDOM.getBoundingClientRect();
	if (view.dom.parentElement) view.dom.parentElement.getBoundingClientRect ??= () => view.scrollDOM.getBoundingClientRect();
	view.posAtCoords ??= () => null;
	// The scroller's style writes (the paper pan a settle clears), kept as plain fields.
	const style = view.scrollDOM.style as Fields;
	style.setProperty ??= (k: string, v: string) => { style[k] = v; };
}

/** One follow read: the pinch's state when it was asked and what it gave. */
interface Read { held: boolean; refScale: boolean; preview: boolean; hold: boolean; got: P | null }

interface Pane {
	rig: RepaintRig;
	o: Fields;
	path: string;
	follow: Fields;
	groups: number;
	reads: Read[];
	/** Layout reads of a word made while a pinch was held. */
	heldLayoutReads: { n: number };
	/** Each attached layer paint: group id to the correction it painted at. */
	paints: Map<string, number>[];
	/** Reads made by each follow measure, in order. */
	perMeasure: number[];
	/** Reads each follow measure made that gave nothing, in order. */
	refusedPerMeasure: number[];
	/** A layout change the test makes: every word moves down by this, world units. */
	shift: { y: number };
	/** The correction group `i` shows at now. */
	group: (i: number) => { dx: number; dy: number } | null | undefined;
	/** The store's strokes, deep-copied. */
	stored: () => InkStroke[];
	/** CodeMirror's measure loop: measures cut past five restarts, and the request kept for its next measure. */
	cm: { cut: number; left: unknown };
	/** With `queued`: measures a layout read ran at once because one was pending (CodeMirror's readMeasured); `hold`: of
	 * those, the ones that ran the settle hold's own measure (InkOverlayZoomApi.ts :466). */
	forced: { n: number; hold: number };
	/** The settle hold's measure writes (InkOverlayZoomApi.ts :467), and how many ran inside a forced measure. */
	holdWrites: { n: number; forced: number };
	/**
	 * Scroller moves the test makes, px; each is a scroll the browser reports, so the overlay's scroll paint is asked.
	 * `jump`: once, in the measure that finds the layout changed (a zoom's height pass keeping its anchor); `before`: in each
	 * CodeMirror measure, before its requests run; `after`: after each follow read.
	 */
	scroll: { jump: number; before: number; after: number };
}

/**
 * A note of `strokes` strokes, the first `groups` each attached to the word "line" on its own line; read once at 100%.
 * `queued`: the editor has a `.cm-sizer` and the overlay's scroll handler, as the app's does, so a pinch settle builds its
 * hold (InkOverlayPinch.ts :398) and the commit runs the hold's measure (InkOverlayZoomApi.ts :451). After the 100% read,
 * a measure request made outside a measure waits for CodeMirror's next frame, and a layout read made outside a measure
 * while one waits runs that measure first, as CodeMirror's readMeasured does.
 * `lag`: a word's rect is where the browser shows it at the scroller's place now, while the overlay converts it through the
 * camera synced at its last paint: a scroll since that sync puts the read off by the scroll.
 */
async function open(groups: number, strokes = groups + 2, queued = false, lag = false): Promise<Pane> {
	const rig = await openRepaintRig(strokes, { onCommittedDraw: () => undefined, onPostDraw: () => undefined }, { sized: true, attached: true, mix: true, dpr: 2 });
	const o = rig.overlay as Fields;
	pinchReady(o);
	const path = o.filePath() as string;
	const view = o.view as Fields;
	if (queued) {
		const sizerStyle: Fields = {};
		sizerStyle.setProperty = (k: string, v: string) => { sizerStyle[k] = v; };
		sizerStyle.removeProperty = (k: string) => { delete sizerStyle[k]; };
		const sizer = {
			style: sizerStyle, isConnected: true, contains: () => false,
			setCssStyles: (s: Fields) => { Object.assign(sizerStyle, s); },
			getBoundingClientRect: () => view.scrollDOM.getBoundingClientRect(),
		};
		view.dom.querySelector = (sel: string) => (sel === ".cm-sizer" ? sizer : null);
		view.dispatch({ effects: StateEffect.appendConfig.of(Prec.highest(EditorView.scrollHandler.of(consumeViewportScroll))) });
		expect(o.panSizer(), "premise: the editor has a .cm-sizer").toBe(sizer);
		expect(o.firstSettleConsumer(), "premise: the overlay's scroll handler comes first").toBe(true);
	}
	const doc = view.state.doc as { line(n: number): { from: number }; lineAt(pos: number): { from: number; to: number; number: number }; length: number; toString(): string };
	const text = doc.toString(), shift = { y: 0 }, heldLayoutReads = { n: 0 };
	// Each word's world place in the layout the pane has now.
	const placeOf = (i: number): P => ({ x: 40, y: 80 + i * 300 + (view.scaleY !== 1 ? DRIFT : 0) + shift.y });
	const records: AttachmentRecord[] = [];
	if (groups > 0) {
		for (let i = 0; i < groups; i++) {
			const from = doc.line(i + 1).from, s = inlineInk.strokes(path).find((k) => k.id === `s${i}`)!;
			records.push({ v: 1, id: `att-${i}`, strokeIds: [s.id], target: targetAt(text, from, from + 4, "range"), ref: { x: 40, y: 80 + i * 300 }, layout: { width: 600, font: 16 }, probe: { id: s.id, x: s.points[0]!.x, y: s.points[0]!.y } });
		}
	}
	view.viewport = { from: 0, to: doc.length };
	view.lineBlockAt = (pos: number) => { const l = doc.lineAt(pos), top = (l.number - 1) * 300; return { from: l.from, to: l.to, top, bottom: top + 20, height: 20, type: 0 }; };
	// The browser's rect for a word: its world place where the overlay shows world points now (followRefAt's inverse).
	view.coordsAtPos = (pos: number) => {
		// CodeMirror's readMeasured: outside a measure, a pending measure runs before the layout is read.
		if (queueing && !measuring && depth === 0 && cmQueued) {
			forced.n++;
			if ([...pending.values()].some((r) => holdMeasures.has(r as object))) forced.hold++;
			inForced = true;
			try {
				cmMeasure();
			} finally {
				inForced = false;
			}
		}
		if (o.pinchHeld()) heldLayoutReads.n++;
		const w = placeOf(doc.lineAt(pos).number - 1), s = o.camera.worldToScreen(w.x, w.y) as P, box = o.container.getBoundingClientRect();
		const sd = view.scrollDOM as Fields;
		const lagX = lag ? noteToVisual(sd.scrollLeft - o.lastSyncScrollLeft, o.cssScale) : 0, lagY = lag ? noteToVisual(sd.scrollTop - o.lastSyncScrollTop, o.cssScale) : 0;
		const left = box.left + o.inkInputPanX() + noteToVisual(s.x, o.cssScale) - lagX, top = box.top + o.inkInputPanY() + noteToVisual(s.y, o.cssScale) - lagY;
		return { left, right: left + 1, top, bottom: top + 10 };
	};
	const follow = o.lineAnchors.follow as Fields;
	if (groups > 0) {
		inlineInk.setAttachments(path, records, false);
		follow.setList(inlineInk.attachments(path));
		for (const r of records) follow.attached(r, view.lineBlockAt(r.target.from).top);
	}
	// CodeMirror's measure: a scale it has not measured yet, or a layout the test changed, is a geometry change in its
	// update to the overlay (updateLineAnchors), which asks the follow's read. A measure that finds neither changes nothing.
	let cmScale = 1, cmShift = 0;
	const scroll = { jump: 0, before: 0, after: 0 };
	const scrollBy = (dy: number) => {
		(view.scrollDOM as Fields).scrollTop += dy;
		o.scheduleRepaint("scroll");
	};
	view.measure = () => {
		if (scroll.before) scrollBy(scroll.before);
		if (view.scaleY === cmScale && shift.y === cmShift) return;
		cmScale = view.scaleY;
		cmShift = shift.y;
		if (scroll.jump) {
			scrollBy(scroll.jump);
			scroll.jump = 0;
		}
		if (!follow.any) return;
		follow.layoutChanged();
		o.requestFollowMeasure();
	};
	// A plain ask schedules CodeMirror's measure in the next frame; a request with a read runs at once (the rig's own).
	const run = view.requestMeasure as (req?: unknown) => void;
	let cmQueued = false, depth = 0, queueing = false, measuring = false, inForced = false;
	const forced = { n: 0, hold: 0 }, holdWrites = { n: 0, forced: 0 };
	// The settle hold's measure: the overlay-keyed request asked while the hold has issued its scroll request (:456-:506).
	// The generic follow-up (:521) is asked only with no hold.
	const holdMeasures = new WeakSet<object>();
	const asHold = <R extends { key?: unknown; write?: (m: unknown) => void }>(req: R): R => {
		const hold = o.panAnchorHold as Fields | null;
		if (req.key !== o || !hold?.request || holdMeasures.has(req)) return req;
		const write = req.write!;
		const wrapped = { ...req, write: (m: unknown) => { holdWrites.n++; if (inForced) holdWrites.forced++; return write(m); } };
		holdMeasures.add(wrapped);
		return wrapped;
	};
	// With `queued`: requests asked outside a measure, last per key, for the next measure.
	const pending = new Map<unknown, unknown>();
	// A request asked in a write runs again in the same measure; past five restarts CodeMirror warns, stops, and keeps the
	// request for its next measure.
	const cm: { cut: number; left: unknown } = { cut: 0, left: null };
	const runNow = (req: unknown) => {
		if (depth > 5) {
			cm.cut++;
			cm.left = req;
			return;
		}
		depth++;
		try {
			return run(req);
		} finally {
			depth--;
		}
	};
	// One CodeMirror measure: its own geometry read, then the requests waiting for it.
	const cmMeasure = () => {
		cmQueued = false;
		measuring = true;
		try {
			view.measure();
			for (let pass = 0; pass < 6 && pending.size > 0; pass++) {
				const reqs = [...pending.values()];
				pending.clear();
				for (const r of reqs) runNow(r);
			}
		} finally {
			measuring = false;
		}
		const left = cm.left;
		cm.left = null;
		if (left) view.requestMeasure(left);
	};
	view.requestMeasure = (asked?: { key?: unknown; write?: (m: unknown) => void }) => {
		const req = asked && asHold(asked);
		if (req && !(queueing && !measuring && depth === 0)) return runNow(req);
		if (req) pending.set(req.key ?? req, req);
		if (cmQueued) return;
		cmQueued = true;
		o.winRef.requestAnimationFrame(() => {
			if (!cmQueued) return;
			if (queueing) cmMeasure();
			else {
				cmQueued = false;
				view.measure();
				const left = cm.left;
				cm.left = null;
				if (left) view.requestMeasure(left);
			}
		});
	};
	// CodeMirror's resize observer asks a measure for every write of the host box.
	const box = o.applyViewportBox as (next: number) => void;
	o.applyViewportBox = (next: number) => { box(next); view.requestMeasure(); };
	const reads: Read[] = [];
	const proto = Object.getPrototypeOf(o) as Fields;
	o.followRefAt = function (...a: unknown[]) {
		const got = proto.followRefAt.apply(this, a) as P | null;
		reads.push({ held: o.pinchHeld(), refScale: o.pinchRefScale !== null, preview: o.pinchPreview, hold: o.measureHold !== null, got });
		return got;
	};
	const perMeasure: number[] = [], refusedPerMeasure: number[] = [];
	const measure = follow.measure as (...a: unknown[]) => unknown;
	follow.measure = function (...a: unknown[]) {
		const before = reads.length;
		const r = measure.apply(this, a);
		perMeasure.push(reads.length - before);
		refusedPerMeasure.push(reads.slice(before).filter((x) => !x.got).length);
		if (scroll.after) scrollBy(scroll.after);
		return r;
	};
	const paints: Map<string, number>[] = [];
	const layer = o.attachedLayer as Fields, paint = layer.paint as (...a: unknown[]) => void;
	layer.paint = function (cam: unknown, list: readonly AttachedGroup[], ...rest: unknown[]) {
		paints.push(new Map(list.map((g) => [g.id, g.offset.dy])));
		return paint.call(this, cam, list, ...rest);
	};
	// The first read at 100%: every group sits on its word, no correction.
	shift.y = 0;
	follow.layoutChanged();
	o.requestFollowMeasure();
	const made = reads.filter((r) => r.got && Number.isFinite(r.got.x) && Number.isFinite(r.got.y)).length;
	expect(made, `premise: each group was read at 100%; reads ${JSON.stringify(reads)}`).toBe(groups);
	for (let i = 0; i < groups; i++) expect(follow.offsetOf(`s${i}`), `premise: group ${i} reads no correction at 100%`).toEqual({ dx: 0, dy: 0 });
	rig.repaintNow();
	reads.length = 0;
	paints.length = 0;
	perMeasure.length = 0;
	refusedPerMeasure.length = 0;
	queueing = queued;
	const group =(i: number) => follow.offsetOf(`s${i}`) as { dx: number; dy: number } | null | undefined;
	const stored = () => structuredClone([...inlineInk.strokes(path)]);
	return { rig, o, path, follow, groups, reads, heldLayoutReads, paints, perMeasure, refusedPerMeasure, shift, group, stored, cm, forced, holdWrites, scroll };
}

/** The correction group `id`'s last attached paint showed. */
const lastPainted = (pane: Pane, id: string): number | undefined => {
	for (let i = pane.paints.length - 1; i >= 0; i--) if (pane.paints[i]!.has(id)) return pane.paints[i]!.get(id);
	return undefined;
};

const seen = (pane: Pane): string =>
	`reads ${pane.reads.length} (refused ${pane.reads.filter((r) => !r.got).length}): ${pane.reads.slice(0, 4).map((r) =>`{held ${r.held}, refScale ${r.refScale}, preview ${r.preview}, hold ${r.hold}, got ${r.got ? r.got.y.toFixed(2) : "null"}}`).join(" ")}; ` +
	`groupsMeasured ${pane.follow.counts.groupsMeasured}; reads per measure [${pane.perMeasure.join(",")}]; paints ${pane.paints.map((m) => [...m.values()].map((v) => v.toFixed(2)).join("/")).join(" ")}; ` +
	`scale ${pane.o.pinchScaleNow}; loop cut ${pane.cm.cut}; forced measures ${pane.forced.n} (hold ${pane.forced.hold}); hold writes ${pane.holdWrites.n} (forced ${pane.holdWrites.forced})`;

/** Two fingers down at AT, a move to `scale` and, with `frame`, the preview frame it asks. */
function pinchTo(pane: Pane, scale: number, frame = true): void {
	const { o, rig } = pane;
	o.pinch("start", 1, AT);
	o.pinch("move", scale / (o.pinchScaleNow as number), AT);
	if (frame) {
		rig.deliverPaintCallbacks();
		expect(o.pinchPreview, "premise: the preview frame is up").toBe(true);
	}
}

/** Every group shows at `dy`, and the last attached paint showed each at it. */
function allAt(pane: Pane, dy: number, label: string): void {
	const shown: string[] = [], painted: string[] = [];
	for (let i = 0; i < pane.groups; i++) {
		shown.push(String(pane.group(i)?.dy.toFixed(2)));
		painted.push(String(lastPainted(pane, `att-${i}`)?.toFixed(2)));
	}
	const want = Array.from({ length: pane.groups }, () => dy.toFixed(2));
	expect(shown, `${label}: the correction each group shows; ${seen(pane)}`).toEqual(want);
	expect(painted, `${label}: the correction each group's last paint showed; ${seen(pane)}`).toEqual(want);
}

/** The end's frame and the two after it: at each, every group shows at `dy` and its last attached paint showed it. */
function endFrames(pane: Pane, dy: number, label: string, frames = 3): void {
	for (let f = 1; f <= frames; f++) {
		pane.rig.deliverPaintCallbacks();
		allAt(pane, dy, `${label}, frame ${f} after the end`);
	}
}

describe("attached ink at a pinch's end shows in the layout the end left, in the frame it paints", () => {
	it("a lift at 743%: the settle's measure is refused while the pinch is held, and the group is read again at the end", async () => {
		const pane = await open(1);
		const { o } = pane;
		const measured = pane.follow.counts.groupsMeasured as number;
		pinchTo(pane, 7.43);
		o.pinch("end", 1, AT);
		console.info(`SEEN lift ${seen(pane)}`);
		expect([o.pinchScaleNow, o.pinchRefScale], "premise: the lift settled at 7.43").toEqual([7.43, null]);
		// The path: the release's measure asks the read while the gesture is still held, and it is refused and counted.
		const refused = pane.reads.filter((r) => r.refScale && !r.preview && !r.hold && r.got === null);
		expect(refused.length, `premise: the settle's release asked the read before the pinch cleared; ${seen(pane)}`).toBeGreaterThan(0);
		expect(pane.follow.counts.groupsMeasured - measured, "premise: the refused read was counted").toBeGreaterThanOrEqual(refused.length);
		endFrames(pane, DRIFT, "the lift");
		expect(pane.heldLayoutReads.n, "no layout read while the pinch was held").toBe(0);
	});

	it("a cancel (the fingers leave with no zoom asked): a read refused while held is made at the end", async () => {
		const pane = await open(1);
		const { o } = pane;
		o.pinch("start", 1, AT);
		// CodeMirror measures under the held gesture (a touch scroll's measure): the layout moved, the read is refused.
		pane.shift.y = 4;
		(o.view as Fields).measure();
		expect(pane.reads.some((r) => r.held && r.got === null), `premise: the read under the held pinch was refused; ${seen(pane)}`).toBe(true);
		o.pinch("end", 1, AT);
		console.info(`SEEN cancel ${seen(pane)}`);
		expect([o.pinchScaleNow, o.pinchRefScale], "premise: nothing settled, the pinch cleared").toEqual([1, null]);
		endFrames(pane, 4, "the cancel");
		expect(pane.heldLayoutReads.n, "no layout read while the pinch was held").toBe(0);
	});

	it("a lift past the cap before any frame painted: it settles at the cap and the group is read in that frame", async () => {
		const pane = await open(1);
		const { o } = pane;
		pinchTo(pane, 8.6, false);
		o.pinch("end", 1, AT);
		console.info(`SEEN cap ${seen(pane)}`);
		expect([o.pinchScaleNow, o.pinchGive], "premise: the lift settled at the cap, no ease").toEqual([8, null]);
		endFrames(pane, DRIFT, "the cap");
		expect(pane.heldLayoutReads.n, "no layout read while the pinch was held").toBe(0);
	});

	it("a lift past the cap with a frame painted: the ease back ends at the cap and its last frame shows the group read", async () => {
		const pane = await open(1);
		const { o, rig } = pane;
		pinchTo(pane, 8.6);
		o.pinch("end", 1, AT);
		expect(o.pinchGive, "premise: the lift started the ease back to the cap").not.toBeNull();
		const proto = Object.getPrototypeOf(o) as Fields;
		let atEnd: { scale: number; dy: number | undefined; painted: number | undefined } | null = null;
		o.finishPinchGive = function (...a: unknown[]) {
			const r = proto.finishPinchGive.apply(this, a);
			atEnd = { scale: o.pinchScaleNow, dy: pane.group(0)?.dy, painted: lastPainted(pane, "att-0") };
			return r;
		};
		await (rig as Fields).mix.wait(1000);
		console.info(`SEEN give ${seen(pane)}; at the ease's last frame ${JSON.stringify(atEnd)}`);
		expect(atEnd, "premise: the ease finished").not.toBeNull();
		const end = atEnd as unknown as { scale: number; dy: number | undefined; painted: number | undefined };
		expect(end.scale, "premise: the ease settled at the cap").toBe(8);
		expect([end.dy?.toFixed(2), end.painted?.toFixed(2)], `the ease's last frame: the correction shown and painted; ${seen(pane)}`).toEqual([DRIFT.toFixed(2), DRIFT.toFixed(2)]);
		allAt(pane, DRIFT, "a second after the ease");
		expect(pane.heldLayoutReads.n, "no layout read while the pinch or its ease was held").toBe(0);
	});

	it("a refused settle: the commit is refused at the lift, and the group is read in the layout the refusal left", async () => {
		const pane = await open(1);
		const { o } = pane;
		pinchTo(pane, 7.43);
		o.scaleGeometryValid = false;
		o.pinch("end", 1, AT);
		o.scaleGeometryValid = true;
		console.info(`SEEN refused ${seen(pane)}`);
		expect([o.pinchRefScale, o.pinchPreview], "premise: the pinch cleared").toEqual([null, false]);
		expect(o.pinchRasterScale, "premise: the settle was refused, no raster at the new scale").toBe(1);
		endFrames(pane, DRIFT, "the refusal");
		expect(pane.heldLayoutReads.n, "no layout read while the pinch was held").toBe(0);
	});

	for (const queued of [false, true]) it(`ten groups in the drawn range: a measure refused under the held pinch asks no other, and the end reads every group in its frame${queued ? "; the end read's first layout read runs the settle hold's pending measure" : ""}`, async () => {
		const pane = await open(10, 12, queued);
		const { o } = pane;
		pinchTo(pane, 7.43);
		const forcedBefore = pane.forced.n, holdBefore = pane.forced.hold, writesBefore = pane.holdWrites.forced;
		o.pinch("end", 1, AT);
		const forcedAtEnd = pane.forced.n - forcedBefore, holdAtEnd = pane.forced.hold - holdBefore, holdWritesAtEnd = pane.holdWrites.forced - writesBefore;
		console.info(`SEEN ten${queued ? " queued" : ""} ${seen(pane)}; refused per measure [${pane.refusedPerMeasure.join(",")}]; forced at the end ${forcedAtEnd} (hold ${holdAtEnd}, hold writes ${holdWritesAtEnd})`);
		if (queued) {
			expect(forcedAtEnd, `premise: the end read ran CodeMirror's pending measure; ${seen(pane)}`).toBeGreaterThan(0);
			expect([holdAtEnd, holdWritesAtEnd].map((n) => n > 0), `premise: that measure ran the settle hold's measure and its write; ${seen(pane)}`).toEqual([true, true]);
		}
		expect.soft(pane.cm.cut, `no measure loop cut by CodeMirror; ${seen(pane)}`).toBe(0);
		expect.soft(pane.refusedPerMeasure.filter((n) => n > 0).length, `refused reads in one measure at most: [${pane.refusedPerMeasure.join(",")}]`).toBeLessThanOrEqual(1);
		endFrames(pane, DRIFT, "the lift");
	});

	it("a camera commit with the fingers down takes the preview down and the pinch stays held: the end reads the group", async () => {
		const pane = await open(1);
		const { o } = pane;
		pinchTo(pane, 7.43);
		// Every camera commit clears the preview flag (commitCameraScale); the gesture's reference scale stays set.
		o.commitCameraScale(o.pinchScaleNow);
		expect([o.pinchPreview, o.pinchRefScale === null, o.pinchHeld()], "premise: the commit took the preview down, the pinch is held").toEqual([false, false, true]);
		pane.shift.y = 4;
		(o.view as Fields).measure();
		expect(pane.reads.some((r) => r.held && r.refScale && !r.preview && r.got === null), `premise: a read after the commit was refused, the pinch held; ${seen(pane)}`).toBe(true);
		o.pinch("end", 1, AT);
		console.info(`SEEN commit-held ${seen(pane)}`);
		expect([o.pinchScaleNow, o.pinchRefScale, o.pinchPreview], "premise: the end settled at 7.43 and cleared the pinch").toEqual([7.43, null, false]);
		endFrames(pane, DRIFT + 4, "the end after a commit");
		expect(pane.heldLayoutReads.n, "no layout read while the pinch was held").toBe(0);
	});
});

describe("what a pinch's end leaves as it was", () => {
	it("stored points and free ink: the read moves no stored point, and free ink takes no correction", async () => {
		const pane = await open(2, 5);
		const { o, rig } = pane;
		const before = pane.stored();
		pinchTo(pane, 7.43);
		o.pinch("end", 1, AT);
		rig.deliverPaintCallbacks();
		expect(pane.stored(), "stored points as they were").toEqual(before);
		for (const id of ["s2", "s3", "s4"]) expect(pane.follow.offsetOf(id), `free stroke ${id} takes no correction`).toBeUndefined();
	});

	it("other measures keep their read cap: an ordinary measure reads at most GROUP_READS_PER_MEASURE groups", async () => {
		const pane = await open(10);
		pane.shift.y = 2;
		(pane.o.view as Fields).measure();
		console.info(`SEEN cap-other ${seen(pane)}`);
		expect(pane.perMeasure, `reads per measure; ${seen(pane)}`).toEqual([GROUP_READS_PER_MEASURE, 10 - GROUP_READS_PER_MEASURE]);
	});

	it("a read that gives nothing with no pinch held asks for the next measure, as before", async () => {
		const pane = await open(10);
		const view = pane.o.view as Fields;
		view.coordsAtPos = () => null;
		pane.shift.y = 2;
		view.measure();
		console.info(`SEEN null-read ${seen(pane)}`);
		expect(pane.reads.every((r) => !r.held && r.got === null), `premise: every read gave nothing, no pinch held; ${seen(pane)}`).toBe(true);
		// As at the base: the same first groups are asked again each measure until CodeMirror cuts the loop.
		const full = Array.from({ length: 6 }, () => GROUP_READS_PER_MEASURE);
		expect([pane.perMeasure, pane.cm.cut], `reads per measure, loop cuts; ${seen(pane)}`).toEqual([full, 1]);
		for (let i = 0; i < 10; i++) expect(pane.group(i), `group ${i} keeps the correction it showed`).toEqual({ dx: 0, dy: 0 });
	});

	for (const queued of [false, true]) it(`the page's place at the lift is the same with attached ink as without${queued ? "; the end read's first layout read runs the settle hold's pending measure" : ""}`, async () => {
		const place = async (groups: number) => {
			const pane = await open(groups, 4, queued);
			const { o, rig } = pane;
			const sd = (o.view as Fields).scrollDOM;
			const now = () => [o.pinchScaleNow, sd.scrollLeft, sd.scrollTop, o.panX(), o.panY()].map((v: number) => v.toFixed(4)).join(" ");
			const holdNow = () => { const h = o.panAnchorHold as Fields | null; return h ? `${h.outcome} ready ${h.ready} attempts ${h.attempts}` : "none"; };
			pinchTo(pane, 7.43);
			const forcedBefore = pane.forced.n, holdBefore = pane.forced.hold, beforeEnd = now();
			o.pinch("end", 1, AT);
			const atLift = now(), forcedAtEnd = pane.forced.n - forcedBefore, holdAtEnd = pane.forced.hold - holdBefore;
			const writes = { atLift: pane.holdWrites.n, forcedAtLift: pane.holdWrites.forced, later: 0 }, holdAtLift = holdNow();
			rig.deliverPaintCallbacks();
			await (rig as Fields).mix.wait(200);
			writes.later = pane.holdWrites.n;
			return { place: { atLift, later: now() }, forcedAtEnd, holdAtEnd, writes, hold: { atLift: holdAtLift, later: holdNow() }, beforeEnd };
		};
		const withGroups = await place(2), without = await place(0);
		console.info(`SEEN place${queued ? " queued" : ""} with ${JSON.stringify(withGroups)} without ${JSON.stringify(without)}`);
		if (queued) {
			expect(withGroups.forcedAtEnd, "premise: with two groups the end read ran CodeMirror's pending measure").toBeGreaterThan(0);
			expect([withGroups.holdAtEnd > 0, withGroups.writes.forcedAtLift > 0], "premise: that measure ran the settle hold's measure and its write").toEqual([true, true]);
			expect(without.writes.later, "premise: with no groups the settle hold's write ran in the next frame").toBeGreaterThan(0);
		}
		expect(withGroups.place, "with two groups, as with none: at the lift and 200 ms on").toEqual(without.place);
	});
});

/** A pane of `groups` groups scrolled to 600 with the camera synced there, CodeMirror's measures in frames, every frame run. */
async function scrolledPane(groups = 2): Promise<Pane> {
	const pane = await open(groups, groups + 2, true, true);
	const sd = (pane.o.view as Fields).scrollDOM as Fields;
	sd.scrollTop = 600;
	pane.rig.repaintNow();
	for (let f = 0; f < 4 && pane.rig.deliverPaintCallbacks() > 0; f++);
	expect([sd.scrollTop, pane.o.lastSyncScrollTop], "premise: the pane is scrolled to 600 and the camera synced there").toEqual([600, 600]);
	pane.reads.length = 0;
	pane.paints.length = 0;
	pane.perMeasure.length = 0;
	pane.refusedPerMeasure.length = 0;
	return pane;
}

/** The editor's next measure finds every word moved down by `dy` and moves the scroller by `jump` in it (a zoom's height pass). */
function heightPass(pane: Pane, dy: number, jump: number): void {
	pane.shift.y += dy;
	pane.scroll.jump = jump;
	(pane.o.view as Fields).requestMeasure();
}

/** Every group shows the correction `dy` (no paint asked). */
function shownAt(pane: Pane, dy: number, label: string): void {
	const shown = Array.from({ length: pane.groups }, (_, i) => String(pane.group(i)?.dy.toFixed(2)));
	expect(shown, `${label}: the correction each group shows; ${seen(pane)}`).toEqual(Array.from({ length: pane.groups }, () => dy.toFixed(2)));
}

describe("a follow read made while the camera lags the scroller", () => {
	it("the editor moves the scroller inside the measure that reads: the camera is synced in the read, each group is read right in that measure, and the store keeps the correction each shows", async () => {
		const pane = await scrolledPane();
		const before = structuredClone(inlineInk.attachments(pane.path));
		heightPass(pane, 2, -224);
		pane.rig.deliverPaintCallbacks();
		console.info(`SEEN lag-synced ${seen(pane)}`);
		expect((pane.o.view as Fields).scrollDOM.scrollTop, "premise: the measure moved the scroller").toBe(376);
		expect([pane.perMeasure, pane.cm.cut, pane.o.lastSyncScrollTop], `one follow measure, both groups read in it, no loop, the camera synced at the moved scroller; ${seen(pane)}`).toEqual([[2], 0, 376]);
		shownAt(pane, 2, "the measure that moved the scroller");
		const store = inlineInk.attachments(pane.path) as readonly Fields[], was = before as readonly Fields[];
		expect(store.map((a) => a.shown?.dy.toFixed(2) ?? "none"), "the store's list keeps the correction each group shows").toEqual(["2.00", "2.00"]);
		expect(store.map(({ shown: _, ...rest }) => rest), "the store's list otherwise as it was").toEqual(was.map(({ shown: _, ...rest }) => rest));
	});

	it("the read is asked again once a paint has synced the camera: read right in the next measure, shown in the frame after", async () => {
		const pane = await scrolledPane();
		heightPass(pane, 2, -224);
		pane.rig.deliverPaintCallbacks();
		pane.rig.deliverPaintCallbacks();
		expect(pane.o.lastSyncScrollTop, `premise: the scroll's paint synced the camera; ${seen(pane)}`).toBe(376);
		pane.rig.deliverPaintCallbacks();
		console.info(`SEEN lag-asked ${seen(pane)}`);
		shownAt(pane, 2, "the measure after the camera's sync");
		pane.rig.deliverPaintCallbacks();
		allAt(pane, 2, "the frame after that read");
		// Paints with the scroller still ask nothing more.
		const measures = pane.perMeasure.length;
		for (let f = 0; f < 3; f++) {
			pane.rig.repaintNow();
			pane.rig.deliverPaintCallbacks();
		}
		expect(pane.perMeasure.length, `no follow measure after the read; ${seen(pane)}`).toBe(measures);
	});

	it("the font size changed since the camera's last sync and the editor moves the scroller inside the measure that reads: the camera is not synced in the read, no word is read and each group keeps its correction; after a paint the groups are read right", async () => {
		const pane = await scrolledPane();
		const { o, follow } = pane;
		// Each camera sync, marked when made inside a follow read: from the read's first call (the follow's snapshot) to its
		// measure.
		const syncs: { inRead: boolean; font: string }[] = [];
		let inRead = false;
		const snapshot = follow.snapshot as (...a: unknown[]) => unknown, measure = follow.measure as (...a: unknown[]) => unknown;
		follow.snapshot = function (...a: unknown[]) { inRead = true; return snapshot.apply(this, a); };
		follow.measure = function (...a: unknown[]) { inRead = false; return measure.apply(this, a); };
		const sync = o.syncCamera as (...a: unknown[]) => unknown;
		o.syncCamera = function (...a: unknown[]) {
			const at = inRead, r = sync.apply(this, a);
			syncs.push({ inRead: at, font: String(o.lastSyncFontStr) });
			return r;
		};
		// The content at 16px, synced by a paint.
		o.contentStyle = { fontSize: "16px" };
		pane.rig.repaintNow();
		for (let f = 0; f < 4 && pane.rig.deliverPaintCallbacks() > 0; f++);
		expect([o.lastSyncFontStr, o.lastSyncScrollTop], "premise: a paint synced the camera at 16px, the scroller at 600").toEqual(["16px", 600]);
		syncs.length = 0;
		pane.reads.length = 0;
		pane.paints.length = 0;
		pane.perMeasure.length = 0;
		// The font goes to 20px; before a paint syncs it, the editor's next measure finds the words moved and moves the scroller.
		(o.contentStyle as Fields).fontSize = "20px";
		heightPass(pane, 2, -224);
		pane.rig.deliverPaintCallbacks();
		console.info(`SEEN lag-font ${seen(pane)}; syncs ${JSON.stringify(syncs)}`);
		expect([(o.view as Fields).scrollDOM.scrollTop, pane.perMeasure.length > 0], "premise: the measure moved the scroller and a follow read ran").toEqual([376, true]);
		expect(syncs.filter((s) => s.inRead), `no camera sync in the read; ${seen(pane)}`).toEqual([]);
		expect(pane.reads.length, `no word read; ${seen(pane)}`).toBe(0);
		shownAt(pane, 0, "the measure that moved the scroller, the font not yet synced");
		// The scroll's paint syncs the camera, the font with it, and asks the read again.
		pane.rig.deliverPaintCallbacks();
		expect([o.lastSyncFontStr, o.lastSyncScrollTop], `premise: a paint synced the camera at 20px and the moved scroller; ${seen(pane)}`).toEqual(["20px", 376]);
		pane.rig.deliverPaintCallbacks();
		shownAt(pane, 2, "the measure after the paint's sync");
		pane.rig.deliverPaintCallbacks();
		allAt(pane, 2, "the frame after that read");
		expect(syncs.filter((s) => s.inRead), `no camera sync in any read; ${JSON.stringify(syncs)}`).toEqual([]);
	});

	it("more refusals than four in one layout, a stroke in flight owning the camera's frame while the scroller moves after each read too; then the stroke ends, the scroller stops and the camera syncs: read right within two frames", async () => {
		const pane = await scrolledPane();
		// The stroke in flight: the camera keeps its pen-down frame, so a read's sync is refused and the read with it.
		pane.o.frame.begin();
		heightPass(pane, 2, -224);
		pane.scroll.before = 10;
		pane.scroll.after = 10;
		for (let f = 0; f < 24 && pane.perMeasure.filter((n) => n === 0).length < 6; f++) pane.rig.deliverPaintCallbacks();
		const refused = pane.perMeasure.filter((n) => n === 0).length;
		console.info(`SEEN lag-many ${seen(pane)}`);
		expect(refused, `premise: more refusals than four, in one layout; ${seen(pane)}`).toBeGreaterThan(4);
		expect(pane.perMeasure.every((n) => n === 0), `premise: every read so far was refused; ${seen(pane)}`).toBe(true);
		pane.o.frame.end();
		pane.scroll.before = 0;
		pane.scroll.after = 0;
		// The stroke ends and the scroller stops. No editor update: only the overlay's paints and the reads they ask.
		pane.rig.deliverPaintCallbacks();
		pane.rig.deliverPaintCallbacks();
		shownAt(pane, 2, "two frames after the stroke ended and the scroller stopped");
		pane.rig.deliverPaintCallbacks();
		allAt(pane, 2, "the frame after");
	});

	it("the pane's width changes with the scroller moved since the last paint: the read waits for the frame's paint and the move shows in that frame", async () => {
		const pane = await scrolledPane();
		const { o } = pane;
		(o.view as Fields).scrollDOM.scrollTop = 500;
		pane.shift.y += 2;
		o.scheduleRepaint("scroll");
		o.followMeasureNow();
		console.info(`SEEN lag-resize ${seen(pane)}`);
		allAt(pane, 2, "the resize read's frame");
	});

	// Queued: CodeMirror's measures wait for its next frame, as in the app, so a read the end's paint asks again lands a
	// frame after that paint; only a read made after a paint inside the end shows the group right in the end's frame.
	for (const queued of [false, true]) it(`a lift with the scroller moved past the camera's last sync before the end's read: the end's frame shows the group read right${queued ? "; CodeMirror's measures in frames, so a read the end's paint asks again would show a frame late" : ""}`, async () => {
		const pane = await open(1, 3, queued, true);
		const { o } = pane;
		const sd = (o.view as Fields).scrollDOM as Fields;
		let lagAtEnd = 0;
		const ended = o.followPinchEnded as () => void;
		// The rig's end syncs the camera before its read; the scroller moves 40 px after that sync (a scroll the browser
		// reports, so a paint is queued), as the editor's own measure can move it.
		o.followPinchEnded = function () {
			sd.scrollTop += 40;
			o.scheduleRepaint("scroll");
			lagAtEnd = Math.abs(sd.scrollTop - o.lastSyncScrollTop) + Math.abs(sd.scrollLeft - o.lastSyncScrollLeft);
			return ended.call(this);
		};
		pinchTo(pane, 7.43);
		o.pinch("end", 1, AT);
		console.info(`SEEN lag-lift${queued ? " queued" : ""} ${seen(pane)} lag ${lagAtEnd}`);
		expect(lagAtEnd, "premise: at the end's read the scroller sat off the camera's last sync").toBeGreaterThan(0);
		endFrames(pane, DRIFT, "the lift, the scroller moved");
	});

	it("the app's overlay always has the camera's scroll stash: its fields start as numbers (a read checks lag only with them)", () => {
		const src = readFileSync("src/inline/InkOverlay.ts", "utf8");
		expect([/^\tlastSyncScrollLeft = 0;$/m.test(src), /^\tlastSyncScrollTop = 0;$/m.test(src)], "both field initialisers in InkOverlay.ts").toEqual([true, true]);
	});
});

/** A pane in a fling, and one frame of it. */
interface Fling {
	pane: Pane;
	view: Fields;
	sd: Fields;
	/**
	 * One frame. With `step`, the browser moves the scroller up by it first and both scroll handlers ask for this frame:
	 * CodeMirror's for its measure, the overlay's for its paint, in that order, as in the app. With 0, the frame's
	 * callbacks only (the fling has stopped).
	 */
	frame: (step: number) => void;
}

/**
 * Three groups at 600 with the camera synced there, the third group's line below the view. The words move down by `dy`
 * (a layout change) and the two groups in view are read at it; the third keeps its correction from before, 0.
 */
async function flingPane(dy: number): Promise<Fling> {
	const pane = await scrolledPane(3);
	const view = pane.o.view as Fields, sd = view.scrollDOM as Fields;
	view.viewport = { from: 0, to: view.state.doc.line(2).to };
	heightPass(pane, dy, 0);
	for (let f = 0; f < 6 && pane.rig.deliverPaintCallbacks() > 0; f++);
	const shown = [0, 1, 2].map((i) => pane.group(i)?.dy.toFixed(2));
	expect([shown, sd.scrollTop, pane.o.lastSyncScrollTop], `premise: the two groups in view read at ${dy}, the third below the view kept 0, the camera synced at 600; ${seen(pane)}`)
		.toEqual([[dy.toFixed(2), dy.toFixed(2), "0.00"], 600, 600]);
	pane.reads.length = 0;
	pane.paints.length = 0;
	pane.perMeasure.length = 0;
	pane.refusedPerMeasure.length = 0;
	const frame = (step: number) => {
		if (step) {
			sd.scrollTop -= step;
			view.requestMeasure();
			pane.o.scheduleRepaint("scroll");
		}
		pane.rig.deliverPaintCallbacks();
	};
	return { pane, view, sd, frame };
}

/** The third group's line comes into view: the editor's update for the new viewport asks the follow's read (updateLineAnchors). */
function thirdInView(f: Fling): void {
	f.view.viewport = { from: 0, to: f.view.state.doc.length };
	f.pane.o.requestFollowMeasure();
}

describe("a follow read in a fling, the scroller moving at every frame", () => {
	it("a group whose word comes into view is read by the second paint after it came in, at the word's move", async () => {
		const f = await flingPane(2);
		for (let i = 0; i < 3; i++) f.frame(10);
		thirdInView(f);
		f.frame(10);
		f.frame(10);
		console.info(`SEEN fling-read ${seen(f.pane)}`);
		expect(f.sd.scrollTop, "premise: the scroller moved at every frame").toBe(550);
		expect([f.pane.group(2)?.dy.toFixed(2), lastPainted(f.pane, "att-2")?.toFixed(2)], `the third group, two paints after its word came in: shown, last painted; ${seen(f.pane)}`)
			.toEqual(["2.00", "2.00"]);
	});

	it("every group read sits within 1 px of its word at every frame and at rest (at 100% a world unit is a px)", async () => {
		const f = await flingPane(2);
		const { pane } = f;
		expect(pane.o.cssScale, "premise: the pane at 100%").toBe(1);
		let thirdRead = false;
		const off: string[] = [];
		// A group read in this layout shows, and its last paint since the fling began showed, the word's own move (0, 2) within 1.
		const sample = (label: string) => {
			const third = pane.group(2);
			if (third && (third.dx !== 0 || third.dy !== 0)) thirdRead = true;
			for (let i = 0; i < 3; i++) {
				if (i === 2 && !thirdRead) continue;
				const shown = pane.group(i), painted = lastPainted(pane, `att-${i}`);
				if (!shown || Math.abs(shown.dx) > 1 || Math.abs(shown.dy - 2) > 1) off.push(`${label} group ${i} shown ${JSON.stringify(shown)}`);
				if (painted !== undefined && Math.abs(painted - 2) > 1) off.push(`${label} group ${i} painted ${painted.toFixed(2)}`);
			}
		};
		for (let i = 0; i < 3; i++) {
			f.frame(10);
			sample(`frame ${i + 1}`);
		}
		thirdInView(f);
		for (let i = 3; i < 12; i++) {
			f.frame(10);
			sample(`frame ${i + 1}`);
		}
		for (let i = 0; i < 4; i++) {
			f.frame(0);
			sample(`rest ${i + 1}`);
		}
		console.info(`SEEN fling-near ${seen(pane)} off ${off.length}`);
		expect(f.sd.scrollTop, "premise: the fling moved the scroller at each of its twelve frames").toBe(480);
		expect(thirdRead, `premise: the third group was read; ${seen(pane)}`).toBe(true);
		expect(off, `groups off their words; ${seen(pane)}`).toEqual([]);
		allAt(pane, 2, "at rest");
	});

	it("a stroke in flight: the camera keeps its frame, so the read reads no word and each group keeps its last correction; once the stroke ends, read right within two frames", async () => {
		const f = await flingPane(2);
		const { pane } = f, o = pane.o;
		o.frame.begin();
		f.frame(10);
		thirdInView(f);
		for (let i = 0; i < 4; i++) f.frame(10);
		console.info(`SEEN fling-stroke ${seen(pane)}`);
		expect([pane.perMeasure.length > 0, f.sd.scrollTop], `premise: a follow measure ran in the stroke, the scroller moved; ${seen(pane)}`).toEqual([true, 550]);
		expect([pane.reads.length, pane.perMeasure.every((n) => n === 0)], `no word read while the stroke owns the frame; ${seen(pane)}`).toEqual([0, true]);
		expect([0, 1, 2].map((i) => pane.group(i)?.dy.toFixed(2)), `each group keeps its correction in the stroke; ${seen(pane)}`).toEqual(["2.00", "2.00", "0.00"]);
		o.frame.end();
		o.scheduleRepaint();
		f.frame(0);
		f.frame(0);
		expect(pane.group(2)?.dy.toFixed(2), `two frames after the stroke ended; ${seen(pane)}`).toBe("2.00");
		f.frame(0);
		allAt(pane, 2, "the frame after");
	});
});
