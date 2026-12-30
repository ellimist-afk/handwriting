import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mountOverlay, type MountedOverlay } from "./mountRig.test.util";
import { setRegularNoteZoomEnabled } from "./InkOverlay";
import { noteCameras } from "./NoteCamera";
import { inkClaimX, surfaceExtents } from "./SurfaceExtent";

const PATH = "canvas-off-keep-text.md";
const SEEN = 300;

let mounted: MountedOverlay[] = [];

function pane(path: string, k: number, given: number, room: () => number, width = 800) {
	const m = mountOverlay(path);
	mounted.push(m);
	const o = m.o;
	const scroller = m.scrollDOM as unknown as { scrollLeft: number; scrollTop: number; clientWidth: number };
	scroller.scrollLeft = 0;
	scroller.scrollTop = 0;
	scroller.clientWidth = width;
	let layoutLeft = SEEN;
	const line = (m.contentDOM as unknown as { createDiv: (o: { cls: string }) => Record<string, unknown> }).createDiv({ cls: "cm-line" });
	const left = () => layoutLeft - scroller.scrollLeft;
	line.getBoundingClientRect = () => ({ left: left(), right: left() + 400, top: 40, bottom: 60, width: 400, height: 20, x: left(), y: 40 });
	const writes: number[] = [];
	o.setViewportScroll = (l: number, t: number) => {
		writes.push(l);
		scroller.scrollLeft = Math.max(0, Math.min(room(), l));
		scroller.scrollTop = t;
	};
	o.viewportPan = null;
	o.scrollExpansion = null;
	o.viewportLayout = { width: 800, height: 600, baseTransform: "none", externalScale: 1, columnLocal: null };
	o.restoreViewportLayout = () => { o.viewportLayout = null; layoutLeft = given; };
	for (const name of ["updatePaperSpacing", "applyColumnHold", "handleResize", "scheduleRepaint", "scheduleCanvasOffLand", "syncPageGuideBox"]) o[name] = vi.fn();
	o.zoomAroundCenter = vi.fn(() => { o.pinchScaleNow = 1; return true; });
	o.firstSettleConsumer = () => false;
	o.canvasMode = true;
	o.pinchScaleNow = k;
	const owed = () => (o.canvasOffKeepOwed as () => boolean).call(o);
	const switchOff = () => (o.applyCanvasMode as () => void).call(o);
	const land = () => (o.landCanvasOff as () => string).call(o);
	return { o, scroller, writes, left, owed, switchOff, land, room };
}

function switchAndLand(k: number, given: number, room: number) {
	const p = pane(PATH, k, given, () => room);
	p.switchOff();
	const owedAtSwitch = p.owed();
	const landed = p.land();
	const owedAfter = p.owed();
	return { ...p, landed, owedAtSwitch, owedAfter };
}

beforeEach(() => noteCameras.clear());
afterEach(() => {
	for (const m of mounted) m.destroy();
	mounted = [];
	setRegularNoteZoomEnabled(false);
	noteCameras.clear();
	vi.restoreAllMocks();
});

describe("canvas off at 100 percent keeps the text where it was; a stopped write lands in one step", () => {
	it("in reach: the given-back column 142.5 px right of where it was, room 1000: one write of 142.5 px, the text back where it was, the keep owed from the switch until the land", () => {
		const r = switchAndLand(1, SEEN + 142.5, 1000);
		expect(r.o.canvasMode, "premise: the canvas went off").toBe(false);
		expect(r.landed, "premise: the land ran through").toBe("done");
		expect(r.owedAtSwitch, "the keep owed from the switch").toBe(true);
		expect(r.owedAfter, "nothing owed once the land gave the layout back").toBe(false);
		expect(r.writes, "one scroll write, by the column's move").toEqual([142.5]);
		expect(r.left(), "the text where it was").toBe(SEEN);
	});

	it("the stopped write, at the left edge: the given-back column 50 px left at scrollLeft 0; the one write asks 50 px left and is stopped at 0, so the note sits where the given-back layout puts it, in that one write", () => {
		const r = switchAndLand(1, SEEN - 50, 1000);
		expect(r.landed, "premise: the land ran through").toBe("done");
		expect(r.writes, "one scroll write, asked 50 px left").toEqual([-50]);
		expect(r.scroller.scrollLeft, "the scroller stopped it at its left edge").toBe(0);
		expect(r.left(), "the note where the given-back layout puts it").toBe(SEEN - 50);
	});

	it("the stopped write, at the room's end: the given-back column 142.5 px right, room 100: the one write is stopped at 100, so the note sits 42.5 px right of where it was, the nearest place the scroller has, in that one write", () => {
		const r = switchAndLand(1, SEEN + 142.5, 100);
		expect(r.landed, "premise: the land ran through").toBe("done");
		expect(r.writes, "one scroll write, asked by the whole move").toEqual([142.5]);
		expect(r.scroller.scrollLeft, "the scroller stopped it at its room's end").toBe(100);
		expect(r.left(), "the nearest place the scroller has").toBe(SEEN + 42.5);
	});

	it("a zoomed note: canvas off at 200 percent owes no keep; the land writes no scroll and the note sits at the given-back place", () => {
		const r = switchAndLand(2, SEEN + 142.5, 1000);
		expect(r.o.zoomAroundCenter, "premise: the reset to 100 percent ran").toHaveBeenCalled();
		expect(r.landed, "premise: the land ran through").toBe("done");
		expect(r.owedAtSwitch, "no keep owed for a zoomed note").toBe(false);
		expect(r.writes, "no scroll write").toEqual([]);
		expect(r.left(), "the given-back place").toBe(SEEN + 142.5);
	});

	function twoPanes(path: string) {
		const NARROW = 400;
		const WIDE = 900;
		const grant = () => surfaceExtents.get(path).x;
		const a = pane(path, 1, SEEN, () => Math.max(0, grant() - NARROW), NARROW);
		const b = pane(path, 1, SEEN + 142.5, () => Math.max(0, grant() - WIDE), WIDE);
		surfaceExtents.grow(path, { x: 2048, y: 0 });
		const before = grant();
		b.o.sidewaysView = { path, scrollLeft: 0, clientWidth: WIDE, originLeft: 0, fontZoom: 1 };
		const pass = (p: typeof a) => {
			(p.o.shrinkSideways as (...args: unknown[]) => unknown).call(p.o, path, { x: 100, y: 0 }, surfaceExtents.get(path), 100, 0, p.scroller, true);
			for (const q of [a, b]) q.scroller.scrollLeft = Math.min(q.scroller.scrollLeft, q.room());
		};
		a.switchOff();
		b.switchOff();
		expect([(a.o.filePath as () => string).call(a.o), (b.o.filePath as () => string).call(b.o)], "premise: both panes show the note").toEqual([path, path]);
		expect([a.o.canvasMode, b.o.canvasMode], "premise: the canvas went off in both").toEqual([false, false]);
		expect([a.owed(), b.owed()], "premise: both owe the keep").toEqual([true, true]);
		expect(surfaceExtents.shrinkDue(path), "premise: the switch owes the room back").toBeDefined();
		expect(b.room(), "premise: the wide pane has room for its keep").toBeGreaterThanOrEqual(142.5);
		return { a, b, pass, grant, before };
	}

	it("two panes of one note, narrow and wide, canvas off at 100 percent in both: the narrow pane lands first and its extent pass leaves the room the wide pane's keep still needs, so both texts sit within 1 px of where they were", () => {
		const { a, b, pass, grant, before } = twoPanes("canvas-off-keep-two-panes.md");
		expect(a.land(), "premise: the narrow pane landed").toBe("done");
		pass(a);
		expect(b.land(), "premise: the wide pane landed").toBe("done");
		pass(b);
		pass(a);
		expect(b.writes, "the wide pane's one keep write").toEqual([142.5]);
		expect(Math.abs(b.left() - SEEN), "the wide pane's text within 1 px of where it was").toBeLessThanOrEqual(1);
		expect(Math.abs(a.left() - SEEN), "the narrow pane's text within 1 px of where it was").toBeLessThanOrEqual(1);
		expect(grant(), "the room still comes back once no pane owes a keep").toBeLessThan(before);
	});

	it("two panes of one note, the other order: the wide pane lands and the narrow pane's extent pass runs before the wide pane's own, so it does not take the room on the wide pane's sample from before its write; both texts within 1 px of where they were", () => {
		const { a, b, pass, grant, before } = twoPanes("canvas-off-keep-two-panes-other-order.md");
		expect(a.land(), "premise: the narrow pane landed").toBe("done");
		pass(a);
		expect(b.land(), "premise: the wide pane landed").toBe("done");
		expect(b.writes, "premise: the wide pane's one keep write").toEqual([142.5]);
		pass(a);
		pass(b);
		pass(a);
		expect(Math.abs(b.left() - SEEN), "the wide pane's text within 1 px of where it was").toBeLessThanOrEqual(1);
		expect(Math.abs(a.left() - SEEN), "the narrow pane's text within 1 px of where it was").toBeLessThanOrEqual(1);
		expect(grant(), "the room still comes back once the wide pane sampled its scroll").toBeLessThan(before);
	});

	it("one pane, an extent pass run from inside the land's resize (before the keep's write): it does not take the room the write needs, so the one write lands whole and the text sits within 1 px of where it was", () => {
		const path = "canvas-off-keep-pass-in-resize.md";
		const WIDE = 900;
		const grant = () => surfaceExtents.get(path).x;
		const p = pane(path, 1, SEEN + 142.5, () => Math.max(0, grant() - WIDE), WIDE);
		surfaceExtents.grow(path, { x: 2048, y: 0 });
		const before = grant();
		const pass = () => {
			(p.o.shrinkSideways as (...args: unknown[]) => unknown).call(p.o, path, { x: 100, y: 0 }, surfaceExtents.get(path), 100, 0, p.scroller, true);
			p.scroller.scrollLeft = Math.min(p.scroller.scrollLeft, p.room());
		};
		let passesInResize = 0;
		p.o.handleResize = () => { passesInResize++; pass(); };
		p.switchOff();
		expect(p.owed(), "premise: the keep owed from the switch").toBe(true);
		expect(surfaceExtents.shrinkDue(path), "premise: the switch owes the room back").toBeDefined();
		expect(p.room(), "premise: room for the keep before the land").toBeGreaterThanOrEqual(142.5);
		expect(p.land(), "premise: the land ran through").toBe("done");
		expect(passesInResize, "premise: one extent pass ran inside the land's resize").toBe(1);
		expect(p.writes, "the one keep write, asked by the whole move").toEqual([142.5]);
		expect(Math.abs(p.left() - SEEN), "the text within 1 px of where it was after the land").toBeLessThanOrEqual(1);
		pass();
		expect(Math.abs(p.left() - SEEN), "the text within 1 px of where it was after the pane's next extent pass").toBeLessThanOrEqual(1);
		expect(grant(), "the room still comes back once the pane sampled its scroll").toBeLessThan(before);
	});

	it("a pane whose layout was given up before its land (a file switch gives it up) owes no keep, so it holds no pane's step", () => {
		const p = pane(PATH, 1, SEEN + 142.5, () => 1000);
		p.switchOff();
		expect(p.owed(), "premise: the keep owed from the switch").toBe(true);
		p.o.viewportLayout = null;
		expect(p.owed(), "no keep owed once the layout is given up").toBe(false);
	});
});

describe("a regular note back at 100 percent in one pane while another pane of it is still zoomed", () => {
	const PANE = 1245;
	const K = 2.61;

	function zoomedPane(path: string, inkX: number) {
		const m = mountOverlay(path);
		mounted.push(m);
		const o = m.o;
		const scroller = m.scrollDOM as unknown as { scrollLeft: number; scrollTop: number; clientWidth: number; clientHeight: number; scrollWidth: number; scrollHeight: number };
		const room = () => Math.max(0, surfaceExtents.get(path).x - scroller.clientWidth);
		scroller.scrollLeft = 0;
		scroller.scrollTop = 0;
		scroller.clientHeight = 600;
		scroller.scrollWidth = 64000;
		scroller.scrollHeight = 48000;
		o.canvasMode = false;
		o.fontZoom = 1;
		o.pinchScaleNow = K;
		o.cssScale = K;
		o.scale = K;
		o.prepareViewportLayout = vi.fn(() => true);
		o.restoreViewportLayout = vi.fn();
		(o.view as Record<string, unknown>).requestMeasure = vi.fn();
		o.viewportLayout = { width: PANE, height: 600, baseTransform: "none", externalScale: 1, columnLocal: null };
		for (const name of ["restorePinchLayers", "retirePanSettle", "releaseMeasures", "clearViewportPan", "refreshPenCursor", "updateExtent", "reanchorPan", "scheduleRepaint", "handleResize"]) o[name] = vi.fn();
		o.applyViewportBox = (k: number) => { scroller.clientWidth = Math.round(PANE / k); };
		(o.applyViewportBox as (k: number) => void)(K);
		const scrollTo = (l: number, t: number) => {
			scroller.scrollLeft = Math.max(0, Math.min(room(), l));
			scroller.scrollTop = t;
		};
		o.setViewportScroll = scrollTo;
		o.syncBand = () => "none";
		o.firstSettleConsumer = () => false;
		const pass = (force: boolean) => {
			const claim = inkClaimX({ frontierX: inkX, originLeft: 0, clientWidth: scroller.clientWidth, fontZoom: 1, infiniteCanvas: false });
			const grown = surfaceExtents.grow(path, { x: claim, y: 0 });
			(o.shrinkSideways as (...args: unknown[]) => unknown).call(o, path, { x: inkX, y: 0 }, grown, claim, 0, scroller, force);
		};
		const commit = (next: number) => (o.commitCameraScale as (n: number, s: { left: number; top: number }) => boolean).call(o, next, { left: 0, top: 0 });
		return { m, o, scroller, room, pass, commit, scrollTo };
	}

	it.each([
		{ row: "at its left edge", inkX: 900, left: 0 },
		{ row: "scrolled, ink past its floor's margin", inkX: 950, left: 300 },
		{ row: "scrolled, ink inside its floor's margin", inkX: 900, left: 300 },
	])("B $row: B keeps its scroll left and its range, the room does not step up and down, and with both back at 100 percent the room is that of a note that never zoomed", ({ inkX, left }) => {
		const path = `zoom-back-two-panes-${inkX}-${left}.md`;
		const a = zoomedPane(path, inkX);
		const b = zoomedPane(path, inkX);
		const settle = () => { for (const q of [a, b]) q.scroller.scrollLeft = Math.min(q.scroller.scrollLeft, q.room()); };
		a.pass(true);
		b.pass(true);
		b.scrollTo(left, 0);
		b.pass(false);
		expect(surfaceExtents.get(path).x, "premise: the grant while both are zoomed").toBe(1280);
		expect(b.scroller.scrollLeft, "premise: B scrolled sideways").toBe(left);
		const rangeB = b.room();

		expect(a.commit(1), "premise: A's commit at 100 percent ran through").toBe(true);
		expect([a.scroller.clientWidth, a.scroller.scrollLeft], "premise: A's box back at the pane's width, at scroll left 0").toEqual([PANE, 0]);
		a.pass(true);
		settle();
		expect(b.scroller.scrollLeft, "B keeps its scroll left after A's pass").toBe(left);

		b.pass(false);
		settle();
		expect(b.scroller.scrollLeft, "B keeps its scroll left after its own pass").toBe(left);
		expect(b.room(), "B's range after its own pass").toBe(rangeB);

		const grant = surfaceExtents.get(path).x;
		const steps = surfaceExtents.shrinkCount(path);
		const seen: number[] = [];
		for (let round = 0; round < 3; round++) {
			for (const force of [false, true]) {
				a.pass(force);
				settle();
				seen.push(surfaceExtents.get(path).x);
				b.pass(force);
				settle();
				seen.push(surfaceExtents.get(path).x);
			}
		}
		expect(seen, "no step up and down while B is zoomed").toEqual(seen.map(() => grant));
		expect(surfaceExtents.shrinkCount(path), "no shrink step while B is zoomed").toBe(steps);
		expect(b.scroller.scrollLeft, "B keeps its scroll left through them").toBe(left);

		expect(b.commit(1), "premise: B's commit at 100 percent ran through").toBe(true);
		b.pass(true);
		settle();
		a.pass(false);
		settle();
		expect([a.room(), b.room()], "both back at 100 percent: the range of a note that never zoomed").toEqual([0, 0]);
	});

	it.each(["close", "switch", "unmount", "return then close"])("%s: give back the last zoomed pane's room on the note it left", route => {
		const path = `last-zoomed-pane-${route}.md`;
		const a = zoomedPane(path, 900);
		const b = zoomedPane(path, 900);
		a.pass(true);
		b.pass(true);
		expect(a.commit(1)).toBe(true);
		a.pass(true);
		expect(a.room()).toBe(35);
		expect(surfaceExtents.owesShrinkX(path)).toBe(false);
		if (route === "switch") {
			b.scrollTo(803, 0);
			b.pass(false);
			const view = b.o.view as { state: { field(): { file: { path: string } } } };
			const next = "after-switch.md";
			view.state.field().file = { path: next };
			(b.o.update as (u: object) => void)({ transactions: [] });
			expect(b.o.lastPath).toBe(next);
			expect(surfaceExtents.owesShrinkX(next)).toBe(false);
		} else if (route === "unmount") {
			(b.o.unmount as () => void)();
		} else {
			if (route === "return then close") {
				expect(b.commit(1)).toBe(true);
				b.pass(true);
			}
			b.m.destroy();
		}
		for (const force of [false, true, false, true]) a.pass(force);
		expect(a.room()).toBe(0);
		expect(a.scroller.scrollLeft).toBe(0);
		if (route !== "return then close") expect(a.o.shrinkIdleTimer).not.toBeNull();
	});

	it("closing one zoomed pane leaves the other zoomed pane's room alone", () => {
		const path = "still-zoomed.md";
		const a = zoomedPane(path, 900);
		const b = zoomedPane(path, 900);
		a.pass(true);
		b.pass(true);
		a.scrollTo(803, 0);
		b.m.destroy();
		expect(surfaceExtents.owesShrinkX(path)).toBe(false);
		a.pass(true);
		expect([a.room(), a.scroller.scrollLeft]).toEqual([803, 803]);
	});

	it.each([
		{ route: "zoomed then preview at 100%", start: K, frames: [1] },
		{ route: "pinch from 100% away and back to a 100% preview", start: 1, frames: [K, 1] },
		{ route: "pinch from 100% away with the return only at settle", start: 1, frames: [K] },
	])("$route: the settled range is zero", ({ route, start, frames }) => {
		setRegularNoteZoomEnabled(true);
		const path = `room-after-${route}.md`;
		const pane = zoomedPane(path, 900);
		const { o, commit, pass, room } = pane;
		expect(commit(start)).toBe(true);
		pass(true);
		if (start === 1) expect(room()).toBe(0);
		o.pinchRefScale = start;
		for (const scale of frames) {
			o.pinchPreview = true;
			o.pinchScaleNow = o.cssScale = o.scale = scale;
			(o.applyViewportBox as (k: number) => void)(scale);
			pass(true);
			o.pinchPaintedValid = true;
		}
		expect(surfaceExtents.get(path).x).toBe(1280);
		expect(surfaceExtents.owesShrinkX(path)).toBe(false);
		o.pinchPreview = false;
		o.previewPaperSettling = true;
		expect(commit(1)).toBe(true);
		o.previewPaperSettling = false;
		o.pinchRefScale = null;
		o.pinchPaintedValid = false;
		pass(true);
		expect(room()).toBe(0);
	});

	it("a plain 100% refresh without a zoom or preview leaves the room alone", () => {
		const path = "refresh-without-zoom.md";
		const pane = zoomedPane(path, 900);
		expect(pane.commit(1)).toBe(true);
		pane.pass(true);
		surfaceExtents.grow(path, { x: 1280, y: 0 });
		expect(pane.commit(1)).toBe(true);
		expect(surfaceExtents.owesShrinkX(path)).toBe(false);
	});

	it("a second pane previewing 100% still needs its room until it leaves", () => {
		const path = "other-pane-preview.md";
		const a = zoomedPane(path, 900);
		const b = zoomedPane(path, 900);
		a.pass(true);
		b.pass(true);
		b.o.pinchRefScale = K;
		b.o.pinchPreview = true;
		b.o.pinchScaleNow = 1;
		b.o.pinchPaintedValid = true;
		expect(a.commit(1)).toBe(true);
		a.pass(true);
		expect(a.room()).toBe(35);
		expect(surfaceExtents.owesShrinkX(path)).toBe(false);
		b.m.destroy();
		a.pass(true);
		expect(a.room()).toBe(0);
	});

	function livePane(path: string) {
		setRegularNoteZoomEnabled(true);
		surfaceExtents.grow(path, { x: 1280, y: 0 });
		const pane = zoomedPane(path, 900);
		const { m, o, scroller } = pane;
		const win = m.doc.defaultView;
		const timers = new Map<number, () => void>();
		let id = 100;
		Object.assign(win, {
			getComputedStyle: () => ({ position: "relative", fontSize: "16px", overflowX: "hidden", getPropertyValue: () => "" }),
			setTimeout: (fn: () => void) => { timers.set(++id, fn); return id; },
			clearTimeout: (key: number) => timers.delete(key),
		});
		const geometry = {
			inkReach: () => ({ frontier: { x: 900, y: 0 }, left: 0 }),
			columnLeft: () => -scroller.scrollLeft * Number(o.cssScale),
			documentTopUnpanned: () => 0, getNoteViewportState: () => ({ busy: false }),
			columnLocalAt: () => 0, contentTopLocalAt: () => 0, panSizer: () => null,
		};
		Object.assign(o, geometry);
		delete o.updateExtent;
		const view = o.view as Record<string, unknown>;
		Object.assign(view, { posAtCoords: () => null, contentHeight: 600, scaleY: 1, defaultLineHeight: 20 });
		Object.assign(view.state as object, { doc: { length: 0 } });
		view.lineBlockAt = () => ({ bottom: 450, top: 0 });
		const range = () => Math.max(0, parseFloat(m.scrollDOM.find("handwriting-surface-extent")?.style.left ?? "-1") + 1 - scroller.clientWidth);
		let repaint = false;
		o.scheduleRepaint = (reason: string) => { if (reason === "extent-shrink") repaint = true; };
		const runTimer = () => {
			const key = o.shrinkIdleTimer as number;
			const due = timers.get(key);
			if (!due) return false;
			timers.delete(key);
			due();
			return true;
		};
		const idle = () => {
			runTimer();
			if (repaint) { repaint = false; (o.updateExtent as () => void)(); }
		};
		const extent = () => (o.updateExtent as (force: boolean) => void)(true);
		const at = { x: 0, y: 0 };
		const pinch = (phase: string, ratio: number) => (o.pinch as (phase: string, ratio: number, at: object) => void)(phase, ratio, at);
		const preview = () => {
			pinch("start", 1);
			pinch("move", 1 / K);
			(o.flushPinch as (end: boolean) => void)(false);
			expect(o.pinchScaleNow).toBeCloseTo(1, 9);
			expect(o.pinchPaintedValid).toBe(true);
		};
		extent();
		return { ...pane, idle, runTimer, extent, range, preview, end: () => pinch("end", 1), geometry };
	}

	it.each(["first", "last", "all"])("an idle survivor recovers when a hidden timer fires %s", order => {
		const path = "hidden-" + order + ".md";
		const a = livePane(path), hidden = livePane(path), b = livePane(path);
		expect(a.commit(1) && hidden.commit(1)).toBe(true);
		expect(a.range()).toBeGreaterThan(0);
		b.m.destroy();
		hidden.scroller.clientWidth = 0;
		if (order === "all") a.scroller.clientWidth = 0;
		if (order !== "last") hidden.idle();
		a.idle();
		if (order === "last") hidden.idle();
		if (order === "all") {
			expect(surfaceExtents.owesShrinkX(path)).toBe(true);
			a.scroller.clientWidth = PANE;
			(a.o.retryCanvasOffReset as () => void)();
			a.idle();
		}
		expect(a.range()).toBe(0);
	});

	it("a scrolled 100 percent peer leaving wakes a blocked shrink", () => {
		const path = "departing-floor.md";
		const a = livePane(path), c = livePane(path), b = livePane(path);
		expect(a.commit(1) && c.commit(1)).toBe(true);
		c.scrollTo(20, 0);
		c.extent();
		b.m.destroy();
		a.idle();
		c.idle();
		expect(c.scroller.scrollLeft).toBe(20);
		expect(a.range()).toBeGreaterThan(0);
		c.m.destroy();
		a.idle();
		expect(a.range()).toBe(0);
	});

	it("closing a zoomed pane clears the applied spacer from the scheduled callback alone", () => {
		const a = livePane("scheduled.md"), b = livePane("scheduled.md");
		expect(a.commit(1)).toBe(true);
		expect(a.range()).toBeGreaterThan(0);
		b.scrollTo(300, 0);
		b.extent();
		expect(b.scroller.scrollLeft).toBe(300);
		b.m.destroy();
		expect(a.runTimer()).toBe(true);
		expect(a.range()).toBe(0);
	});

	it.each(["close", "switch", "retry"])("a refused pinch ending at 100 percent preserves the original note's request on %s", route => {
		const path = "refused-" + route + ".md";
		const a = livePane(path), b = livePane(path);
		expect(a.commit(1)).toBe(true);
		b.preview();
		b.m.root.clientWidth = 0;
		const commit = vi.spyOn(b.o as { commitCameraScale(): boolean }, "commitCameraScale");
		b.end();
		expect(commit).toHaveReturnedWith(false);
		expect(b.o.pinchRefScale).toBeNull();
		expect(a.range()).toBeGreaterThan(0);
		b.m.root.clientWidth = PANE;
		if (route === "retry") { expect(b.commit(1)).toBe(true); }
		else if (route === "switch") {
			const view = b.o.view as { state: { field(): { file: { path: string } } } };
			view.state.field().file = { path: "other.md" };
			(b.o.update as (u: object) => void)({ transactions: [] });
			expect(b.o.lastPath).toBe("other.md");
			expect(surfaceExtents.owesShrinkX("other.md")).toBe(false);
		} else b.m.destroy();
		a.idle();
		expect(a.range()).toBe(0);
	});

	it.each([false, true])("turning regular zoom off ends a painted touch preview, refused %s", refused => {
		const a = livePane("disabled-preview.md"), b = livePane("disabled-preview.md");
		expect(a.commit(1)).toBe(true);
		b.preview();
		if (refused) b.m.root.clientWidth = 0;
		setRegularNoteZoomEnabled(false);
		expect(b.o.pinchRefScale).toBeNull();
		expect(b.o.pinchPaintedValid).toBe(false);
		if (refused) b.m.destroy();
		a.idle();
		expect(a.range()).toBe(0);
	});

	it.each(["scroll", "zoom buttons", "refused buttons", "scroll at rest", "untouched"])("G37 a late restore after %s respects the last accepted move", route => {
		const path = "Notes/late-" + route + ".md";
		const pane = livePane(path);
		const { o, scroller } = pane;
		expect(pane.commit(1)).toBe(true);
		const position = () => [o.pinchScaleNow, scroller.scrollLeft, scroller.scrollTop];
		const retry = () => (o.restoreNoteCamera as (path: string) => string)(path);
		const step = (factor: number) => (o.zoomNoteBy as (factor: number) => boolean)(factor);
		noteCameras.save(path, { zoom: 2, left: 0, top: 80 });
		(o.armNoteCameraRestore as (path: string) => void)(path);
		o.scaleGeometryValid = false;
		expect(retry()).toBe("refused");
		expect([o.noteCameraRestore, o.restoreWhenSized]).toEqual([path, true]);
		expect(position()).toEqual([1, 0, 0]);
		o.scaleGeometryValid = true;
		if (route === "scroll at rest") {
			(o.scrollFn as () => void)();
		} else if (route === "scroll") {
			for (const top of [45, 0]) {
				scroller.scrollTop = top;
				(o.scrollFn as () => void)();
				expect(position()).toEqual([1, 0, top]);
			}
		} else if (route === "zoom buttons") {
			expect(step(2)).toBe(true);
			expect(o.pinchScaleNow).toBe(2);
			expect(step(0.5)).toBe(true);
		} else if (route === "refused buttons") {
			o.scaleGeometryValid = false;
			expect(step(2)).toBe(false);
			o.scaleGeometryValid = true;
		}
		expect(position()).toEqual([1, 0, 0]);
		const moved = route === "scroll" || route === "zoom buttons";
		const result = retry();
		expect([position(), result, o.noteCameraRestore, o.restoreWhenSized]).toEqual(
			moved ? [[1, 0, 0], "skipped", null, false] : [[2, 0, 80], "restored", null, false]);
	});

	it.each(["between callbacks", "after both callbacks"])("a hidden note restores once when its only resize comes %s", async order => {
		const path = "Notes/reveal-" + order + ".md", next = "Archive/reveal-" + order + ".md";
		const pane = livePane(path);
		const { o, scroller } = pane;
		expect(pane.commit(1)).toBe(true);
		await inlineInk.ensureLoaded(path, true);
		await Promise.resolve();
		const measures: { key: unknown; write(): void }[] = [];
		(o.view as Record<string, unknown>).requestMeasure = (q: typeof measures[number]) => measures.push(q);
		const run = () => {
			for (const q of measures.splice(0)) if (q.key === o.noteCameraMeasure) q.write();
		};
		const commits = vi.spyOn(o as { commitCameraScale(): boolean }, "commitCameraScale");
		const resize = () => (o.restoreNoteCamera as (path: string) => string)(next);
		noteCameras.save(path, { zoom: 2, left: 0, top: 80 });
		o.scaleGeometryValid = false;
		(o.armNoteCameraRestore as (path: string) => void)(path);
		run();
		expect([o.noteCameraRestore, o.restoreWhenSized]).toEqual([path, true]);
		commits.mockClear();
		(o.lastFile as { path: string }).path = next;
		(o.followNoteRename as (path: string) => void)(next);
		expect(o.noteCameraRestore).toBe(next);
		o.scaleGeometryValid = true;
		if (order === "between callbacks") expect(resize()).toBe("skipped");
		inlineInk.handleRename(path, next);
		surfaceExtents.handleRename(path, next);
		noteCameras.handleRename(path, next);
		renameOpenNote(path, next);
		if (order === "after both callbacks") expect(resize()).toBe("restored");
		run();
		expect([o.pinchScaleNow, scroller.scrollTop, o.noteCameraRestore, o.restoreWhenSized]).toEqual([2, 80, null, false]);
		expect(commits).toHaveBeenCalledTimes(1);
	});

	it.each(["one scroll", "two scrolls", "cancel", "blocked at the top", "tap"])("a short touch pan before a late restore with %s", route => {
		const path = "Notes/late-" + route + ".md";
		const pane = livePane(path);
		const { o, scroller } = pane;
		expect(pane.commit(1)).toBe(true);
		const position = () => [o.pinchScaleNow, scroller.scrollLeft, scroller.scrollTop];
		const retry = () => (o.restoreNoteCamera as (path: string) => string)(path);
		noteCameras.save(path, { zoom: 2, left: 0, top: 80 });
		(o.armNoteCameraRestore as (path: string) => void)(path);
		o.scaleGeometryValid = false;
		expect(retry()).toBe("refused");
		expect([o.noteCameraRestore, o.restoreWhenSized]).toEqual([path, true]);
		expect(position()).toEqual([1, 0, 0]);
		o.scaleGeometryValid = true;
		const router = o.router as { beginAssist(e: PointerEvent): void; assistMove(e: PointerEvent): boolean; endAssist(e: PointerEvent): boolean; flingRaf: number };
		const sample = (y: number, type = "pointermove") => ({ pointerId: 42, pointerType: "touch", clientX: 200, clientY: y, type } as PointerEvent);
		const blocked = route === "blocked at the top";
		const moved = !blocked && route !== "tap";
		const clock = vi.spyOn(performance, "now").mockReturnValue(100);
		try {
			router.beginAssist(sample(100, "pointerdown"));
			if (moved) {
				expect(router.assistMove(sample(55))).toBe(true);
				expect(position()).toEqual([1, 0, 45]);
				if (route === "two scrolls") (o.scrollFn as () => void)();
				expect(router.assistMove(sample(100))).toBe(true);
			} else if (blocked) {
				expect(router.assistMove(sample(145))).toBe(true);
				expect(position()).toEqual([1, 0, 0]);
			}
			expect(router.endAssist(sample(blocked ? 145 : 100, route === "cancel" ? "pointercancel" : "pointerup"))).toBe(moved || blocked);
			expect(router.flingRaf).toBeFalsy();
		} finally {
			clock.mockRestore();
		}
		(o.scrollFn as () => void)();
		expect(position()).toEqual([1, 0, 0]);
		const result = retry();
		expect([position(), result, o.noteCameraRestore, o.restoreWhenSized]).toEqual(
			moved ? [[1, 0, 0], "skipped", null, false] : [[2, 0, 80], "restored", null, false]);
	});

	for (const order of ["before Undo", "after Undo", "after a placement retry"]) {
		it.each([0.75, 2])("leaving canvas at %s places the page when the next frame is " + order, k => {
			const path = "off-" + k + "-" + order + ".md";
			const pane = livePane(path);
			const { m, o, scroller } = pane;
			expect(pane.commit(k)).toBe(true);
			Object.assign(o.viewportLayout as object, { gutterScreen: 0 });
			o.canvasMode = true;
			scroller.scrollLeft = 2400;
			o.syncRegularPage = () => {
				const layer = m.scrollDOM.createDiv({ cls: "regular-layer" });
				o.regularPage = { path, width: PANE, height: 1600, layer, el: layer.createDiv({ cls: "regular-page" }) };
			};
			for (const name of ["updatePaperSpacing", "applyColumnHold", "syncPageGuideBox"]) o[name] = vi.fn();
			const frame = o.frame as { begin(): void; locked: boolean };
			frame.begin();
			o.mode = "erase";
			const win = m.doc.defaultView;
			const land = (o.scheduleCanvasOffLand as () => void).bind(o);
			const callbacks: ((t: number) => void)[] = [];
			o.scheduleCanvasOffLand = () => {
				const start = win.frames.length;
				land();
				callbacks.push(...win.frames.slice(start));
			};
			(o.applyCanvasMode as () => void)();
			expect([frame.locked, o.canvasMode, o.canvasOffResetPending, scroller.scrollLeft]).toEqual([true, false, false, 2400]);
			expect(callbacks).toHaveLength(1);
			if (order === "before Undo") {
				callbacks.shift()!(8);
				expect(scroller.scrollLeft).toBe(2400);
			}
			o.inUpdate = true;
			(o.endLiveGestureForHistory as () => void)();
			o.inUpdate = false;
			expect(frame.locked).toBe(false);
			expect(callbacks).toHaveLength(1);
			expect(scroller.scrollLeft).toBe(2400);
			if (order === "after a placement retry") (o.retryCanvasOffReset as () => boolean)();
			callbacks.shift()!(16);
			expect(o.pinchScaleNow).toBe(k);
			const offset = scroller.scrollLeft * k - (o.panX as () => number)();
			expect(offset).toBeGreaterThanOrEqual(-1);
			expect(offset).toBeLessThanOrEqual(Math.max(0, PANE * (k - 1)) + 1);
		});
	}

	it.each(["one scroll", "two scrolls", "stationary", "untouched"])("a late restore after a native wheel round trip with %s", route => {
		const path = "Notes/wheel-" + route + ".md";
		const pane = livePane(path);
		const { o, scroller } = pane;
		expect(pane.commit(1)).toBe(true);
		const position = () => [o.pinchScaleNow, scroller.scrollLeft, scroller.scrollTop];
		const retry = () => (o.restoreNoteCamera as (path: string) => string)(path);
		noteCameras.save(path, { zoom: 2, left: 0, top: 80 });
		(o.armNoteCameraRestore as (path: string) => void)(path);
		o.scaleGeometryValid = false;
		expect(retry()).toBe("refused");
		expect([o.noteCameraRestore, o.restoreWhenSized]).toEqual([path, true]);
		expect(position()).toEqual([1, 0, 0]);
		o.scaleGeometryValid = true;
		const moved = route === "one scroll" || route === "two scrolls";
		const wheel = (dy: number) => {
			const preventDefault = vi.fn();
			(o.ctrlWheelFn as (e: WheelEvent) => void)({ deltaY: dy, deltaX: 0, deltaMode: 0, cancelable: true,
				ctrlKey: false, metaKey: false, defaultPrevented: false, preventDefault } as unknown as WheelEvent);
			expect(preventDefault).not.toHaveBeenCalled();
		};
		if (moved) {
			wheel(45);
			scroller.scrollTop = 45;
			if (route === "two scrolls") (o.scrollFn as () => void)();
			wheel(-45);
			scroller.scrollTop = 0;
			(o.scrollFn as () => void)();
		} else if (route === "stationary") {
			wheel(-45);
		}
		expect(position()).toEqual([1, 0, 0]);
		const result = retry();
		expect([position(), result, o.noteCameraRestore, o.restoreWhenSized]).toEqual(
			moved ? [[1, 0, 0], "skipped", null, false] : [[2, 0, 80], "restored", null, false]);
	});

	it("Infinite canvas off: two fingers zoom a regular note, and do nothing once regular zoom is off", () => {
		const two = (pane: ReturnType<typeof livePane>, phase: string, ratio: number) =>
			(pane.o.pinch as (phase: string, ratio: number, at: object) => void)(phase, ratio, { x: 0, y: 0 });
		const a = livePane("pinch-canvas-off.md");
		expect(a.o.canvasMode, "premise: Infinite canvas is off").toBe(false);
		expect(a.o.pinchScaleNow).toBeCloseTo(K, 9);
		a.preview();
		expect(a.o.pinchRefScale).toBeCloseTo(K, 9);
		a.end();

		const b = livePane("pinch-zoom-off.md");
		setRegularNoteZoomEnabled(false);
		const rest = b.o.pinchScaleNow;
		two(b, "start", 1);
		two(b, "move", 2);
		(b.o.flushPinch as (end: boolean) => void)(false);
		two(b, "end", 1);
		expect([b.o.pinchScaleNow, b.o.pinchRefScale, b.o.pinchPaintedValid]).toEqual([rest, null, false]);
	});

	it("a rejected return to 100 percent gives the room back when regular zoom turns off", () => {
		const a = livePane("off-after-refusal.md"), b = livePane("off-after-refusal.md");
		expect(a.commit(1)).toBe(true);
		b.preview();
		b.m.root.clientWidth = 0;
		const commit = vi.spyOn(b.o as { commitCameraScale(): boolean }, "commitCameraScale");
		b.end();
		expect(commit).toHaveReturnedWith(false);
		expect(a.range()).toBeGreaterThan(0);
		setRegularNoteZoomEnabled(false);
		b.m.root.clientWidth = PANE;
		(b.o.retryCanvasOffReset as () => void)();
		expect((b.o.landCanvasOff as () => string)()).toBe("done");
		b.idle();
		a.idle();
		expect([a.range(), b.range()]).toEqual([0, 0]);
	});

	function rename(pane: ReturnType<typeof livePane>, path: string, next: string) {
		const view = pane.o.view as { state: { field(): { file: { path: string } } } };
		const file = view.state.field().file;
		expect(file).toBe(pane.o.lastFile);
		file.path = next;
		surfaceExtents.handleRename(path, next);
		(pane.o.update as (u: object) => void)({ transactions: [], state: {} });
		expect(pane.o.lastPath).toBe(next);
		expect(pane.o.lastFile).toBe(file);
	}

	it("a refused settle follows a rename until the camera commits", () => {
		const path = "refused-old.md", next = "refused-new.md";
		const b = livePane(path);
		b.preview();
		b.m.root.clientWidth = 0;
		const commit = vi.spyOn(b.o as { commitCameraScale(): boolean }, "commitCameraScale");
		b.end();
		expect(commit).toHaveReturnedWith(false);
		rename(b, path, next);
		expect(surfaceExtents.owesShrinkX(next)).toBe(false);
		b.m.root.clientWidth = PANE;
		expect(b.commit(1)).toBe(true);
		b.idle();
		expect(b.range()).toBe(0);
		expect(surfaceExtents.owesShrinkX(path)).toBe(false);
	});

	it("a hidden pane waiting for its box follows a rename", () => {
		const path = "hidden-old.md", next = "hidden-new.md";
		const a = livePane(path), b = livePane(path);
		expect(a.commit(1)).toBe(true);
		b.m.destroy();
		a.scroller.clientWidth = 0;
		expect(a.runTimer()).toBe(true);
		rename(a, path, next);
		expect(surfaceExtents.owesShrinkX(next)).toBe(true);
		a.scroller.clientWidth = PANE;
		(a.o.retryCanvasOffReset as () => void)();
		a.idle();
		expect(a.range()).toBe(0);
	});

	it.each([.75, .05])("leave saves a full gap at outer scale %s and clamps it on a smaller pane", async externalScale => {
		const { setNoteCameraStore } = await import("./NoteCamera");
		const { placeRegularCamera } = await import("./InkOverlayPanSettle");
		const path = "scaled-gap.md", { o } = livePane(path);
		let value: unknown;
		const store = { load: () => value, save: (_: string, next: unknown) => { value = next; } };
		setNoteCameraStore(store);
		const size = 900 / externalScale;
		const layout = { width: size, height: size, gutterScreen: 0, externalScale };
		const scale = externalScale * 1.25;
		Object.assign(o, { pinchScaleNow: 1.25, cssScale: scale, scaleGeometryValid: true, viewportLayout: layout,
			regularPage: { path, width: size, height: size }, viewportPan: { x: 64, y: 64 }, writeViewportPan: vi.fn() });
		(o.saveNoteCamera as () => void)();
		noteCameras.flush();
		setNoteCameraStore(store);
		const camera = noteCameras.get(path)!;
		expect(camera).toEqual({ zoom: 1.25, left: -64 / scale, top: -64 / scale });
		layout.width = layout.height = 360 / externalScale;
		placeRegularCamera(o as unknown as Parameters<typeof placeRegularCamera>[0], camera.left, camera.top);
		expect(o.viewportPan).toEqual({ x: 30, y: 30 });
		o.regularPage = undefined;
	});


	it("Z1k turning zoom off in both panes returns the room once without moving either column", () => {
		const path = "two-zoomed.md";
		const a = livePane(path), b = livePane(path);
		const measure = () => [a, b].map(p => [p.scroller.scrollLeft, p.geometry.columnLeft()]);
		expect(a.range()).toBeGreaterThan(0);
		const shrink = vi.spyOn(surfaceExtents, "oweShrinkX");
		try {
			setRegularNoteZoomEnabled(false);
			expect([a.o.pinchScaleNow, b.o.pinchScaleNow]).toEqual([1, 1]);
			const before = measure();
			a.idle(); b.idle();
			expect(measure()).toEqual(before);
			expect(shrink).toHaveBeenCalledTimes(1);
			expect([a.range(), b.range()]).toEqual([0, 0]);
		} finally { shrink.mockRestore(); }
	});

	it("Z2a G28 the room timer follows a rename after the other pane closes", () => {
		const path = "room-before.md", next = "room-after.md";
		const a = livePane(path), b = livePane(path);
		expect(a.commit(1)).toBe(true);
		b.m.destroy();
		expect(a.range()).toBeGreaterThan(0);
		rename(a, path, next);
		a.idle();
		expect(a.range()).toBe(0);
		expect(surfaceExtents.owesShrinkX(next)).toBe(false);
	});

	it("G39a a pen held during the idle check lets the room shrink after lift", () => {
		const a = livePane("held-room.md"), b = livePane("held-room.md");
		a.scrollTo(300, 0);
		expect(a.commit(1)).toBe(true);
		b.m.destroy();
		const frame = a.o.frame as { locked: boolean };
		Object.defineProperty(frame, "locked", { configurable: true, value: true });
		expect(a.runTimer()).toBe(true);
		Object.defineProperty(frame, "locked", { configurable: true, value: false });
		a.idle();
		expect(a.range()).toBe(0);
	});

	it.each([false, true])("Z2b G31 unload restores the surviving editor with an unsaved rest %s", async pending => {
		const { HandwritingPlugin } = await import("../main");
		const { setNoteCameraStore } = await import("./NoteCamera");
		const { InkOverlayPlugin } = await import("./InkOverlay");
		const { PageIdIndex } = await import("../model/PageIdIndex");
		const path = "surviving-editor.md";
		let value: unknown;
		const store = { load: () => value, save: (_key: string, v: unknown) => { value = v; } };
		setNoteCameraStore(store);
		const pane = livePane(path);
		const { m, o, geometry } = pane;
		const sc = m.scrollDOM;
		const old = sc.find("handwriting-surface-extent");
		expect(pane.range()).toBeGreaterThan(0);
		noteCameras.save(path, { zoom: 1, left: 0, top: 23 });
		const expected = pending ? { zoom: 2, left: 0, top: 80 } : { zoom: 1, left: 0, top: 23 };
		if (pending) {
			expect(pane.commit(2)).toBe(true);
			pane.scrollTo(0, 80);
			(o.noteCameraMoved as () => void)();
		}
		const host = () => Object.assign(Object.create(HandwritingPlugin.prototype), {
			pendingRecycle: new Map(), declaimTimers: new Map(), pdfStore: { cancelPendingDeletes() {} }, pageIds: new PageIdIndex(),
			applyPaper() {}, finishPersistence: async () => {}, notePageId: () => null,
			registerView() {}, register() {}, registerEvent() {}, addCommand() {}, registerEditorExtension: vi.fn(),
			app: { metadataCache: { on() {} }, workspace: { on() {} }, vault: { getAbstractFileByPath: () => null } },
		});
		const unload = (plugin: { onunload(): void }) => {
			vi.stubGlobal("document", m.doc);
			try { plugin.onunload(); } finally { vi.unstubAllGlobals(); }
		};
		unload(host());
		expect(value).toBeDefined();
		m.destroy();
		expect(old?.parentElement).toBeNull();
		expect(sc.find("handwriting-surface-extent")).toBeNull();
		expect(sc.hasClass("handwriting-hscroll-axis")).toBe(false);
		pane.scroller.clientWidth = PANE;
		pane.scroller.scrollTop = pane.scroller.scrollLeft = 0;
		const view = o.view as Record<string, unknown>;
		const measures: { key: unknown; write: () => void }[] = [];
		view.requestMeasure = (req: typeof measures[number]) => measures.push(req);
		setNoteCameraStore(store);
		expect(noteCameras.get(path)).toEqual(expected);
		const next = host();
		next.onloadViews();
		const spec = next.registerEditorExtension.mock.calls[0][0][2];
		const proto = InkOverlayPlugin.prototype as unknown as { handleResize(): void; ensurePenTools(): void };
		const resize = vi.spyOn(proto, "handleResize").mockImplementation(() => {});
		const tools = vi.spyOn(proto, "ensurePenTools").mockImplementation(() => {});
		const fresh = spec.create(view);
		try {
			expect(fresh.container).toBe(sc.find("handwriting-ink-overlay"));
			expect(fresh.container).not.toBe(m.container);
			Object.assign(fresh, geometry, { viewportLayout: { width: PANE, height: 600, baseTransform: "none", externalScale: 1, columnLocal: null } });
			for (const key of ["prepareViewportLayout", "restoreViewportLayout", "applyViewportBox", "syncBand", "setViewportScroll",
				"firstSettleConsumer", "scheduleRepaint", "reanchorPan", "refreshPenCursor"]) fresh[key] = o[key];
			const restore = measures.find(q => q.key === fresh.noteCameraMeasure);
			expect(restore).toBeDefined();
			restore!.write();
			expect([fresh.noteCameraRestore, fresh.pinchScaleNow, sc.scrollTop]).toEqual([null, expected.zoom, expected.top]);
			const clean = mountOverlay("never-zoomed-control.md");
			mounted.push(clean);
			clean.scrollDOM.clientWidth = PANE;
			clean.doc.defaultView.getComputedStyle = m.doc.defaultView.getComputedStyle;
			Object.assign(clean.o, geometry);
			(clean.o.updateExtent as (force: boolean) => void)(true);
			if (pending) expect(pane.range()).toBeGreaterThan(0);
			else expect(pane.range()).toBe(0);
			expect(clean.scrollDOM.find("handwriting-surface-extent")?.style.left ?? "0px").toBe("0px");
		} finally {
			unload(next);
			fresh.destroy();
			resize.mockRestore();
			tools.mockRestore();
		}
	});
});

import { beforeAll } from "vitest";
import { inlineInk } from "./InkOverlay";
import { renameOpenNote } from "./InkOverlayReload";

function renamePane(file: { path: string }) {
	const m = mountOverlay(file.path);
	mounted.push(m);
	const { o, scrollDOM: s } = m;
	const view = o.view as { state: { field(): { file: typeof file } } };
	view.state.field().file = file;
	o.lastFile = file;
	const timers = new Map<number, () => void>();
	let id = 100, repaint = false;
	Object.assign(m.doc.defaultView, {
		getComputedStyle: () => ({ position: "relative", fontSize: "16px", overflowX: "hidden", getPropertyValue: () => "" }),
		setTimeout: (fn: () => void) => { timers.set(++id, fn); return id; },
		clearTimeout: (key: number) => timers.delete(key),
	});
	Object.assign(view, { requestMeasure: vi.fn(), posAtCoords: () => null, contentHeight: 600, scaleY: 1,
		defaultLineHeight: 20, lineBlockAt: () => ({ bottom: 450, top: 0 }) });
	Object.assign(view.state, { doc: { length: 0 } });
	Object.assign(s, { clientWidth: Math.round(1245 / 2.61), clientHeight: 600, scrollWidth: 64000, scrollHeight: 48000 });
	for (const name of ["restoreViewportLayout", "restorePinchLayers", "retirePanSettle", "releaseMeasures",
		"clearViewportPan", "refreshPenCursor", "reanchorPan"]) o[name] = vi.fn();
	Object.assign(o, {
		canvasMode: false, fontZoom: 1, pinchScaleNow: 2.61, cssScale: 2.61, scale: 2.61,
		viewportLayout: { width: 1245, height: 600, baseTransform: "none", externalScale: 1, columnLocal: null },
		prepareViewportLayout: () => true, applyViewportBox: (k: number) => { s.clientWidth = Math.round(1245 / k); },
		setViewportScroll: (left: number, top: number) => { s.scrollLeft = left; s.scrollTop = top; },
		syncBand: () => "none", firstSettleConsumer: () => false,
		inkReach: () => ({ frontier: { x: 900, y: 0 }, left: 0 }),
		columnLeft: () => -s.scrollLeft * Number(o.cssScale),
		documentTopUnpanned: () => 0, getNoteViewportState: () => ({ busy: false }),
		columnLocalAt: () => 0, contentTopLocalAt: () => 0, panSizer: () => null,
		scheduleRepaint: (reason: string) => { if (reason === "extent-shrink") repaint = true; },
	});
	const extent = () => (o.updateExtent as (force?: boolean) => void)(true);
	extent();
	const range = () => {
		const edge = m.scrollDOM.find("handwriting-surface-extent")?.style.left;
		return Math.max(0, parseFloat(edge ?? "0") + 1 - s.clientWidth);
	};
	const idle = () => {
		const key = o.shrinkIdleTimer as number, due = timers.get(key);
		if (!due) return false;
		timers.delete(key);
		due();
		if (repaint) { repaint = false; (o.updateExtent as () => void)(); }
		return true;
	};
	const fit = () => expect((o.commitCameraScale as (k: number, pos: object) => boolean)(1, { left: 0, top: 0 })).toBe(true);
	const editor = () => (o.update as (u: object) => void)({ transactions: [], state: {} });
	return { m, o, s, fit, editor, idle, range };
}

type RenameOrder = "editor" | "vault" | "editor idle" | "vault idle" | "reveal" | "split" | "zoomed" | "reuse";

function roomAfterRename(order: RenameOrder) {
	setRegularNoteZoomEnabled(true);
	const old = "old-" + order + ".md", next = "new-" + order + ".md", file = { path: old };
	surfaceExtents.grow(old, { x: 1280, y: 0 });
	const a = renamePane(file), peer = renamePane(file);
	const second = order === "split" ? renamePane(file) : undefined;
	a.fit();
	second?.fit();
	const width = a.range();
	expect(width).toBeGreaterThan(0);
	if (order !== "zoomed") {
		peer.m.destroy();
		expect(surfaceExtents.owesShrinkX(old)).toBe(true);
		expect(a.o.shrinkIdleTimer).not.toBeNull();
	}
	const vault = () => {
		inlineInk.handleRename(old, next);
		surfaceExtents.handleRename(old, next);
		noteCameras.handleRename(old, next);
		renameOpenNote(old, next);
	};
	if (order === "reveal") {
		a.s.clientWidth = 0;
		expect(a.idle()).toBe(true);
		expect(a.o.shrinkIdleTimer).toBeNull();
	}
	if (order === "vault idle") {
		vault();
		expect(a.idle()).toBe(true);
	}
	file.path = next;
	if (order === "vault") vault();
	a.editor();
	expect(a.o.lastFile).toBe(file);
	expect(a.o.lastPath).toBe(next);
	if (order === "editor idle") expect(a.idle()).toBe(true);
	if (order === "reveal") {
		a.s.clientWidth = 1245;
		(a.o.retryCanvasOffReset as () => void)();
	}
	if (!order.startsWith("vault")) vault();
	if (second) expect(second.o.lastPath).toBe(next);
	const other = order === "reuse" ? renamePane({ path: old }) : undefined;
	const prior = other?.range();
	if (other) expect(other.o.lastFile).not.toBe(file);
	a.idle();
	second?.idle();
	if (other) {
		expect(other.range()).toBe(prior);
		expect(other.o.shrinkIdleTimer).toBeNull();
	}
	if (order === "zoomed") {
		expect(peer.o.pinchScaleNow).toBe(2.61);
		expect(a.range()).toBe(width);
		peer.m.destroy();
		a.idle();
	}
	const result = { range: a.range(), peer: second?.range() ?? 0, timer: a.o.shrinkIdleTimer,
		peerTimer: second?.o.shrinkIdleTimer ?? null, old: surfaceExtents.owesShrinkX(old), next: surfaceExtents.owesShrinkX(next) };
	console.info("G28", order, width, result);
	return result;
}

function checkRoom(order: RenameOrder, title: string) {
	describe("Room after a rename", () => {
		let observed: ReturnType<typeof roomAfterRename>;
		beforeAll(() => { observed = roomAfterRename(order); });
		it(title + " and retires the extra width after idle", () => {
			expect(observed).toEqual({ range: 0, peer: 0, timer: null, peerTimer: null, old: false, next: false });
		});
	});
}

checkRoom("vault", "R5 G28 #4 the vault sees the rename first");
checkRoom("editor", "R5 G28 #4 the editor sees the rename first");
checkRoom("editor idle", "R5 G28 #4 the old timer runs before the vault moves the note");
checkRoom("vault idle", "R5 G28 #4 the old timer runs before the editor sees the new name");
checkRoom("split", "R5 G28 #4 only one of two open panes sees the new name first");
checkRoom("zoomed", "R5 G28 #4 a zoomed pane keeps its room until it closes");
checkRoom("reuse", "R5 G28 #4 a new note at the old name keeps its own room");
checkRoom("reveal", "R5 G28 #5 the hidden note reappears before the vault sees its new name");
