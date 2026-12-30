import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeEl, installFakeWindow, penEvent, recorder, type PenOpts } from "../../test/routerHarness";
import { blockLayout } from "../blocks/BlockEmbed";
import { listBlock } from "../blocks/BlockHits";
import { bindBlockPermission, liveBlockPage, setBlockSaves } from "../blocks/BlockInkSession";
import { setDiagnosticsEnabled } from "../diag/DiagSwitch";
import { emptyPage, parsePage, serializePage, type PageData } from "../model/PageData";
import { inlineInk } from "./InkOverlay";
import { finishLiveStrokesOnHide, InlinePenRouter } from "./InlinePenRouter";
import { captureInlinePenTrace, clearInlinePenTrace } from "./InlinePenRouterTrace";
import { mountOverlay, RigWin, type MountedOverlay } from "./mountRig.test.util";
import { noteCameras, setNoteCameraStore } from "./NoteCamera";
import { resetPenToolsForTest } from "./PenToolsMode";
import { resetTipModeForTest, setTipMode, type TipMode } from "./TipMode";

type WinFn = (ev: Event) => void;

let clock = 0;

function tick(ms: number): void {
	for (let i = 0; i < ms; i++) {
		clock++;
		vi.advanceTimersByTime(1);
	}
}

function touchEvent(type: string, target: unknown, id: number, live: number[], touchType: string | null = "stylus"): Event {
	const touch = (identifier: number) => ({
		identifier, touchType: identifier === id ? (touchType ?? undefined) : "direct", clientX: 70, clientY: 133, radiusX: 1, radiusY: 1,
	});
	return {
		type,
		target,
		cancelable: true,
		changedTouches: [touch(id)],
		touches: live.map(touch),
		preventDefault() {},
		stopPropagation() {},
	} as unknown as Event;
}

describe("a pen whose touch ends and whose lift never comes", () => {
	let undoWindow: () => void = () => {};
	let listeners: Array<{ win: unknown; type: string; fn: WinFn }>;
	let was: { add: unknown; remove: unknown };
	const routers: InlinePenRouter[] = [];
	function hear<T extends object>(win: T): T {
		return Object.assign(win, {
			addEventListener: (type: string, fn: WinFn) => void listeners.push({ win, type, fn }),
			removeEventListener: (type: string, fn: WinFn) => {
				listeners = listeners.filter((l) => l.win !== win || l.type !== type || l.fn !== fn);
			},
		});
	}
	const otherWindow = (): Window => hear({ ...window }) as unknown as Window;
	beforeAll(() => {
		undoWindow = installFakeWindow();
	});
	afterAll(() => undoWindow());
	beforeEach(() => {
		clock = 1000;
		vi.spyOn(performance, "now").mockImplementation(() => clock);
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		resetPenToolsForTest();
		listeners = [];
		const w = window as unknown as { addEventListener: unknown; removeEventListener: unknown };
		was = { add: w.addEventListener, remove: w.removeEventListener };
		hear(w);
	});
	afterEach(() => {
		for (const r of routers.splice(0)) r.dispose();
		const w = window as unknown as { addEventListener: unknown; removeEventListener: unknown };
		w.addEventListener = was.add;
		w.removeEventListener = was.remove;
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	interface Drawn {
		pen: number;
		fed: number[];
		ends: string[];
	}

	function rig(win: Window = window) {
		const el = fakeEl() as ReturnType<typeof fakeEl> & Record<string, unknown>;
		Object.assign(el, {
			ownerDocument: { defaultView: win },
			clientWidth: 800, clientHeight: 600, scrollWidth: 100_000, scrollHeight: 100_000,
			scrollTo(o: { left: number; top: number }) { el.scrollLeft = o.left; el.scrollTop = o.top; },
		});
		el.scrollLeft = 5000;
		el.scrollTop = 5000;
		const drawn: Drawn[] = [];
		const cb = {
			...recorder().cb,
			fingerInk: () => false,
			penOff: () => false,
			onPenDown: (_s: unknown, ev: PointerEvent) => void drawn.push({ pen: ev.pointerId, fed: [], ends: [] }),
			onPenRaw: (samples: Array<{ timestamp: number }>) => void drawn.at(-1)!.fed.push(...samples.map((s) => s.timestamp)),
			onPenUp: (ev?: PointerEvent) => void drawn.at(-1)!.ends.push(ev ? ev.type : "none"),
		};
		const router = new InlinePenRouter(el as unknown as HTMLElement, el as unknown as HTMLElement, cb as never, () => 1);
		routers.push(router);
		router.setCanvasMomentumDisabled(true);
		const window_ = (ev: Event): void => {
			for (const l of listeners.filter((x) => x.win === win && x.type === ev.type)) l.fn(ev);
		};
		const pointer = (type: string, id: number, opts: PenOpts = {}): void => {
			const up = type === "pointerup" || type === "pointercancel" || type === "lostpointercapture";
			const ev = Object.assign(penEvent(type, clock, { pointerId: id, x: 70, y: 133, buttons: up ? 0 : 1, pressure: up ? 0 : 0.4, ...opts }), {
				target: el,
				composedPath: () => [el],
			});
			window_(ev);
			el.handlers.get(type)?.(ev);
		};
		const finger = (type: string, id: number, y: number): void => pointer(type, id, { pointerType: "touch", x: 400, y });
		const touch = (type: string, id: number, live: number[], touchType?: string | null): void => window_(touchEvent(type, el, id, live, touchType));
		const land = (id: number, held = 60, end = "touchend", live: number[] = []): void => {
			pointer("pointerdown", id);
			tick(1);
			touch("touchstart", id, [...live, id]);
			tick(held);
			touch(end, id, live);
		};
		const drag = (id: number): number => {
			const top = el.scrollTop;
			finger("pointerdown", id, 400);
			touch("touchstart", id, [id], "direct");
			for (let i = 1; i <= 6; i++) {
				tick(8);
				finger("pointermove", id, 400 - i * 10);
			}
			finger("pointerup", id, 340);
			touch("touchend", id, [], "direct");
			return el.scrollTop - top;
		};
		return { el, router, drawn, pointer, finger, touch, land, drag, window: window_ };
	}

	it.each([
		{ hung: 203, held: 1178, next: 204 },
		{ hung: 247, held: 1111, next: 248 },
	])("the recording: pen $hung sends no lift and pen $next lands in the ms of its touch end: that pen draws", ({ hung, held, next }) => {
		const r = rig();
		r.land(hung, held);
		r.pointer("pointerdown", next);
		r.touch("touchstart", next, [next]);
		tick(8);
		r.pointer("pointermove", next, { x: 90 });
		tick(8);
		r.pointer("pointermove", next, { x: 110 });
		const fed = [clock - 8, clock];
		tick(8);
		r.pointer("pointerup", next, { x: 110 });
		r.touch("touchend", next, []);
		const want = [{ pen: hung, fed: [], ends: ["none"] }, { pen: next, fed, ends: ["pointerup"] }];
		expect(r.drawn).toEqual(want);
		tick(1000);
		expect(r.drawn, "a later end").toEqual(want);
	});

	it("the recording: pen 239 sends no lift and finger 240 lands 1 ms after its touch end: the stroke ends, and the next finger scrolls", () => {
		const r = rig();
		r.land(239, 2670);
		tick(1);
		const swipe = r.drag(240);
		expect(r.drawn).toEqual([{ pen: 239, fed: [], ends: ["none"] }]);
		tick(250);
		expect(r.drag(241), "the next finger did not scroll the note").not.toBe(0);
		r.router.dispose();
		tick(1000);
		const lifted = rig();
		lifted.pointer("pointerdown", 239);
		tick(2670);
		lifted.pointer("pointerup", 239);
		tick(1);
		expect(swipe, "the finger itself did other than after a lift").toBe(lifted.drag(240));
	});

	it.each(["touchend", "touchcancel"])("no contact after its %s: the stroke ends once, 100 ms later, and a finger then scrolls the note", (end) => {
		const r = rig();
		r.land(203, 60, end);
		tick(99);
		expect(r.drawn, "ended before the 100 ms").toEqual([{ pen: 203, fed: [], ends: [] }]);
		tick(1);
		expect(r.drawn).toEqual([{ pen: 203, fed: [], ends: ["none"] }]);
		tick(1000);
		expect(r.drawn, "ended twice").toEqual([{ pen: 203, fed: [], ends: ["none"] }]);
		expect(r.drag(31), "the finger did not scroll the note").not.toBe(0);
	});

	it.each([0, 4, 8])("a touch end %i ms before the lift, with a last move between them: the same points and the same lift as with the lift first", (gap) => {
		const draw = (early: boolean): Drawn[] => {
			clock = 1000;
			const r = rig();
			r.pointer("pointerdown", 203);
			r.touch("touchstart", 203, [203]);
			for (const x of [80, 95]) {
				tick(8);
				r.pointer("pointermove", 203, { x });
			}
			tick(8);
			if (early) r.touch("touchend", 203, []);
			tick(gap / 2);
			r.pointer("pointermove", 203, { x: 120 });
			tick(gap / 2);
			r.pointer("pointerup", 203, { x: 122 });
			if (!early) r.touch("touchend", 203, []);
			tick(1000);
			return r.drawn;
		};
		const asToday = draw(false);
		expect(asToday, "premise: three moves and one lift").toEqual([{ pen: 203, fed: [1008, 1016, 1024 + gap / 2], ends: ["pointerup"] }]);
		expect(draw(true)).toEqual(asToday);
	});

	it.each(["pointermove", "pointerrawupdate"])("a pen that still sends %s for 300 ms after a touch end draws one whole stroke", (type) => {
		const r = rig();
		r.land(203);
		const fed: number[] = [];
		for (let i = 1; i <= 5; i++) {
			tick(60);
			r.pointer(type, 203, { x: 70 + i * 10 });
			fed.push(clock);
		}
		tick(60);
		r.pointer("pointerup", 203, { x: 120 });
		tick(1000);
		expect(r.drawn).toEqual([{ pen: 203, fed, ends: ["pointerup"] }]);
	});

	it.each([4, 50, 99])("another pen lands %i ms after the touch end: the first stroke ends once, before it, and that pen draws", (gap) => {
		const r = rig();
		r.land(203);
		tick(gap);
		r.pointer("pointerdown", 204);
		expect(r.drawn).toEqual([{ pen: 203, fed: [], ends: ["none"] }, { pen: 204, fed: [], ends: [] }]);
		tick(1000);
		r.pointer("pointermove", 204, { x: 90 });
		const fed = [clock];
		r.pointer("pointerup", 204, { x: 90 });
		expect(r.drawn).toEqual([{ pen: 203, fed: [], ends: ["none"] }, { pen: 204, fed, ends: ["pointerup"] }]);
	});

	it.each([4, 50, 99])("a finger lands %i ms after the touch end: the stroke ends once, at that moment, and the next finger scrolls", (gap) => {
		const r = rig();
		r.land(203);
		tick(gap);
		r.finger("pointerdown", 240, 400);
		expect(r.drawn, "still live after the finger landed").toEqual([{ pen: 203, fed: [], ends: ["none"] }]);
		r.touch("touchstart", 240, [240], "direct");
		tick(200);
		r.finger("pointerup", 240, 400);
		r.touch("touchend", 240, [], "direct");
		tick(300);
		expect(r.drag(241), "the next finger did not scroll the note").not.toBe(0);
		expect(r.drawn).toEqual([{ pen: 203, fed: [], ends: ["none"] }]);
	});

	it("another pen in the air, and a hand already down that moves, do not make the 100 ms longer", () => {
		const r = rig();
		r.pointer("pointerdown", 203);
		r.touch("touchstart", 203, [203]);
		tick(20);
		r.finger("pointerdown", 31, 400);
		r.touch("touchstart", 31, [203, 31], "direct");
		tick(40);
		r.touch("touchend", 203, [31]);
		for (let i = 1; i <= 9; i++) {
			tick(11);
			r.finger("pointermove", 31, 400 - i);
			r.pointer("pointermove", 204, { x: 70 + i, buttons: 0, pressure: 0 });
		}
		expect(r.drawn, "ended before the 100 ms").toEqual([{ pen: 203, fed: [], ends: [] }]);
		tick(1);
		expect(r.drawn).toEqual([{ pen: 203, fed: [], ends: ["none"] }]);
	});

	it("the same pen seen in the air inside the 100 ms has lifted: the stroke ends there, once", () => {
		const r = rig();
		r.land(203);
		tick(50);
		r.pointer("pointermove", 203, { buttons: 0, pressure: 0 });
		expect(r.router.isStroking).toBe(false);
		tick(1000);
		expect(r.drawn.map((d) => d.ends.length)).toEqual([1]);
	});

	it("the next pen lands in another window: the stroke here ends then, once, and the one there goes on", () => {
		const here = rig();
		const there = rig(otherWindow());
		here.land(203);
		tick(1);
		there.pointer("pointerdown", 204);
		there.touch("touchstart", 204, [204]);
		expect(here.drawn).toEqual([{ pen: 203, fed: [], ends: ["none"] }]);
		tick(1000);
		expect([here.drawn, there.drawn]).toEqual([[{ pen: 203, fed: [], ends: ["none"] }], [{ pen: 204, fed: [], ends: [] }]]);
	});

	it("only another window hears the pen's touch end: the stroke here goes on to its window's blur, as before", () => {
		const here = rig();
		const there = rig(otherWindow());
		here.pointer("pointerdown", 203);
		tick(60);
		there.touch("touchend", 203, []);
		tick(1000);
		expect(here.drawn).toEqual([{ pen: 203, fed: [], ends: [] }]);
		here.window({ type: "blur" } as Event);
		expect([here.drawn, there.drawn]).toEqual([[{ pen: 203, fed: [], ends: ["none"] }], []]);
	});

	it.each(["touchend", "touchcancel"])("another app comes to the front after the %s: the stroke ends once, and back here the next pen draws and the next finger scrolls", (end) => {
		const r = rig();
		r.land(203, 60, end);
		tick(30);
		r.window({ type: "blur" } as Event);
		finishLiveStrokesOnHide(window);
		expect(r.drawn).toEqual([{ pen: 203, fed: [], ends: ["none"] }]);
		tick(5000);
		r.pointer("pointerdown", 204);
		tick(1000);
		r.pointer("pointerup", 204);
		expect(r.drawn).toEqual([{ pen: 203, fed: [], ends: ["none"] }, { pen: 204, fed: [], ends: ["pointerup"] }]);
		tick(500);
		expect(r.drag(31), "the finger did not scroll the note").not.toBe(0);
	});

	it("an app put to sleep in the 100 ms runs no timer: the next pen ends the stroke first, and is not ended by the late timer", () => {
		const r = rig();
		r.land(203);
		tick(30);
		clock += 20_000;
		r.pointer("pointerdown", 204);
		expect(r.drawn).toEqual([{ pen: 203, fed: [], ends: ["none"] }, { pen: 204, fed: [], ends: [] }]);
		tick(1000);
		expect(r.drawn).toEqual([{ pen: 203, fed: [], ends: ["none"] }, { pen: 204, fed: [], ends: [] }]);
	});

	it.each(["pointerup", "pointercancel", "lostpointercapture", "blur", "hide", "note switch"])("a stroke ended by its %s after a touch end takes the wait with it: the next stroke of the same pen id rests a second and goes on", (how) => {
		const r = rig();
		r.land(7);
		tick(4);
		if (how === "blur") r.window({ type: "blur" } as Event);
		else if (how === "hide") finishLiveStrokesOnHide(window);
		else if (how === "note switch") r.router.abandonActiveStroke();
		else r.pointer(how, 7);
		expect(r.router.isStroking, "premise: the first stroke is over").toBe(false);
		tick(20);
		r.pointer("pointerdown", 7);
		r.touch("touchstart", 7, [7]);
		tick(1000);
		expect(r.drawn.at(-1), "the resting pen's stroke was ended by the one before").toEqual({ pen: 7, fed: [], ends: [] });
		expect(r.drawn).toHaveLength(2);
	});

	it("a closed pane ends nothing later", () => {
		const r = rig();
		r.land(203);
		r.router.dispose();
		const ends = r.drawn[0]!.ends.length;
		tick(1000);
		expect(r.drawn[0]!.ends).toHaveLength(ends);
	});

	it.each([
		{ name: "a finger's touch", id: 31, touchType: "direct" },
		{ name: "another pen's touch", id: 8, touchType: "stylus" },
		{ name: "a touch of the same number that is no pen's", id: 7, touchType: "direct" },
		{ name: "a touch of the same number the browser does not name", id: 7, touchType: null },
	])("$name ends while the pen rests: the stroke goes on", ({ id, touchType }) => {
		const r = rig();
		r.pointer("pointerdown", 7);
		r.touch("touchstart", 7, [7]);
		tick(20);
		r.touch("touchend", id, [7], touchType);
		tick(1000);
		expect(r.drawn).toEqual([{ pen: 7, fed: [], ends: [] }]);
	});

	it("a lift that comes after the next pen has landed does not end that pen's stroke", () => {
		const r = rig();
		r.land(203);
		r.pointer("pointerdown", 204);
		tick(5);
		r.pointer("pointerup", 203);
		tick(1000);
		expect(r.drawn).toEqual([{ pen: 203, fed: [], ends: ["none"] }, { pen: 204, fed: [], ends: [] }]);
	});

	it.each(["before the pen", "while the pen is down"])("a hand that landed %s and stays is known after the stroke as after a lift, and moves nothing", (when) => {
		const known = (r: ReturnType<typeof rig>) => ({
			positions: [...r.router.touchPos.keys()],
			guarded: [...r.router.guardTouches],
			swallowed: [...r.router.swallowedTouches],
			parole: r.router.paroleId,
			blocked: r.router.fingerInkBlockedUntilAllLift,
		});
		const hand = (r: ReturnType<typeof rig>, live: number[]): void => {
			r.finger("pointerdown", 31, 400);
			r.touch("touchstart", 31, live, "direct");
		};
		const rest = (lift: boolean) => {
			const r = rig();
			if (when === "before the pen") hand(r, [31]);
			tick(20);
			r.pointer("pointerdown", 203);
			r.touch("touchstart", 203, [31, 203]);
			tick(20);
			if (when !== "before the pen") hand(r, [203, 31]);
			tick(20);
			if (lift) r.pointer("pointerup", 203);
			r.touch("touchend", 203, [31]);
			tick(100);
			expect(r.drawn, "premise: the stroke is over").toEqual([{ pen: 203, fed: [], ends: [lift ? "pointerup" : "none"] }]);
			const after = known(r);
			tick(500);
			const top = r.el.scrollTop;
			for (let i = 1; i <= 6; i++) {
				tick(8);
				r.finger("pointermove", 31, 400 - i * 10);
			}
			const moved = r.el.scrollTop - top;
			r.finger("pointerup", 31, 340);
			r.touch("touchend", 31, [], "direct");
			const end = known(r);
			r.router.dispose();
			tick(1000);
			return { after, moved, end };
		};
		const lifted = rest(true);
		expect([...lifted.after.guarded, ...lifted.after.swallowed], "premise: the hand is known after a lift").toContain(31);
		expect(lifted.moved, "premise: the hand moves nothing after a lift").toBe(0);
		expect(rest(false)).toEqual(lifted);
	});

	it("a bug report says that the lift never came, and what ended the stroke", () => {
		setDiagnosticsEnabled(true);
		clearInlinePenTrace();
		try {
			const r = rig();
			r.land(203);
			tick(100);
			const rows = captureInlinePenTrace({}).events.map((e) => e.note).filter((n) => n.includes("STROKE ENDED"));
			expect(rows).toEqual(["pen 203 sent no lift after its touch end, STROKE ENDED: no lift in 100 ms"]);
		} finally {
			setDiagnosticsEnabled(false);
			clearInlinePenTrace();
		}
	});
});

const PATH = "no-lift.md";
const OTHER = "no-lift-other.md";
const BLOCK = "11111111-2222-3333-4444-555555555555.block1";
const LAYOUT = blockLayout({ width: 300, height: 72 }, 600, 24, 2)!;
const IN_BLOCK = { x: 100 + 30 * LAYOUT.cam.zoom, y: 200 + 20 * LAYOUT.cam.zoom };
const ON_NOTE = { x: 400, y: 450 };

describe("on a note, a tap whose lift never comes leaves what the same tap leaves with its lift", () => {
	let mounted: MountedOverlay[];
	let unlist: Array<() => void>;
	let saved: Array<{ pageId: string; data: PageData }>;
	let listeners: Array<{ win: RigWin; type: string; fn: WinFn }>;
	const empty = (path: string): void => void inlineInk.applyRemove(path, inlineInk.strokes(path).map((s) => s.id));
	beforeEach(() => {
		clock = 1000;
		vi.spyOn(performance, "now").mockImplementation(() => clock);
		listeners = [];
		vi.spyOn(RigWin.prototype, "addEventListener").mockImplementation(function (this: RigWin, ...args: unknown[]) {
			const [type, fn] = args;
			if (typeof fn === "function") listeners.push({ win: this, type: String(type), fn: fn as WinFn });
		});
		vi.spyOn(RigWin.prototype, "removeEventListener").mockImplementation(function (this: RigWin, ...args: unknown[]) {
			const [type, fn] = args;
			listeners = listeners.filter((l) => !(l.win === this && l.type === type && l.fn === fn));
		});
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		resetTipModeForTest();
		mounted = [];
		unlist = [];
		setNoteCameraStore({ load: () => null, save: () => {} });
		empty(PATH);
	});
	afterEach(() => {
		for (const off of unlist) off();
		for (const m of mounted) if (m.o.container) m.destroy();
		setBlockSaves(null);
		noteCameras.clear();
		resetTipModeForTest();
		empty(PATH);
		empty(OTHER);
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	function open() {
		setBlockSaves(null);
		saved = [];
		setBlockSaves({ schedule: (pageId, data) => void saved.push({ pageId, data }) });
		bindBlockPermission(() => true);
		const m = mountOverlay(PATH, { unload: () => {} });
		mounted.push(m);
		const view = m.o.view as Record<string, unknown>;
		view.requestMeasure = () => {};
		const wrap = {
			isConnected: true,
			getBoundingClientRect: () => ({ left: 100, top: 200, right: 100 + LAYOUT.cssWidth, bottom: 200 + LAYOUT.cssHeight }),
		} as unknown as HTMLElement;
		const base = emptyPage(BLOCK);
		base.surface = "block";
		base.blockBox = { width: 300, height: 72 };
		unlist.push(
			listBlock(view as never, {
				wrap,
				pageId: BLOCK,
				layout: () => LAYOUT,
				pen: { page: () => liveBlockPage(BLOCK) ?? base, fontZoom: () => 2, dpr: () => 1, wet: () => null },
			})
		);
		const router = m.o.router as InlinePenRouter | null;
		if (!router) throw new Error("the mount built no router");
		const strip: boolean[] = [];
		m.o.mobileTools = new Proxy({}, { get: (_t, name) => (name === "setInking" ? (on: boolean) => void strip.push(on) : () => undefined) });
		const pointer = (type: "pointerdown" | "pointermove" | "pointerup", id: number, p: { x: number; y: number }): void => {
			const ev = penEvent(type, clock, { ...p, pointerId: id, buttons: type === "pointerup" ? 0 : 1, pressure: type === "pointerup" ? 0 : 0.4 });
			for (const l of listeners.filter((x) => x.win === m.doc.defaultView && x.type === type)) l.fn(Object.assign(ev, { composedPath: () => [m.scrollDOM], target: m.scrollDOM }));
			if (type === "pointerdown") router.pointerDown(ev);
			else if (type === "pointermove") router.pointerMove(ev);
			else router.pointerUpOrCancel(ev);
		};
		const touchEnd = (id: number): void => {
			for (const l of listeners.filter((x) => x.win === m.doc.defaultView && x.type === "touchend")) l.fn(touchEvent("touchend", m.scrollDOM, id, []));
		};
		return { m, router, strip, pointer, touchEnd };
	}

	const points = (strokes: Readonly<PageData["strokes"]>) => strokes.map((s) => s.points.map((q) => [q.x, q.y]));
	const block = () => {
		const last = saved.filter((s) => s.pageId === BLOCK).at(-1);
		return last ? points(parsePage(serializePage(last.data), BLOCK).data.strokes) : [];
	};

	function tap(tool: TipMode, at: { x: number; y: number }, lift: boolean) {
		clock = 1000;
		empty(PATH);
		setTipMode("nib");
		const { m, router, strip, pointer, touchEnd } = open();
		pointer("pointerdown", 1, { x: 380, y: 450 });
		for (const x of [390, 400, 410, 420]) {
			tick(8);
			pointer("pointermove", 1, { x, y: 450 });
		}
		tick(8);
		pointer("pointerup", 1, { x: 420, y: 450 });
		tick(1000);
		const line = points(inlineInk.strokes(PATH));
		const steps = m.dispatched.length;
		setTipMode(tool);
		m.o.scaleGeometryValid = true;
		if (tool === "space") Object.assign(m.o, { planSpace: () => ({ y: 0, from: 0, lineHeight: 20 }), redrawSelectionUI: () => {} });
		pointer("pointerdown", 203, at);
		tick(60);
		if (tool === "space") expect(m.o.spaceIds, "premise: insert space holds the line").toHaveLength(1);
		expect({ stroking: router.isStroking, toolbar: strip.at(-1) }, "premise: the tap is live and the toolbar is away").toEqual({ stroking: true, toolbar: true });
		if (lift) pointer("pointerup", 203, at);
		touchEnd(203);
		tick(100);
		const left = {
			stroking: router.isStroking,
			mode: m.o.mode,
			toolbar: strip.at(-1),
			note: points(inlineInk.strokes(PATH)),
			block: block(),
			steps: m.dispatched.length - steps,
			held: m.o.spaceIds,
		};
		tick(1000);
		expect({ note: points(inlineInk.strokes(PATH)), steps: m.dispatched.length - steps }, "something came later").toEqual({ note: left.note, steps: left.steps });
		m.destroy();
		return { line, left };
	}

	it.each<TipMode>(["nib", "eraser", "lasso", "pan", "space"])("the %s", (tool) => {
		const lifted = tap(tool, ON_NOTE, true);
		expect(lifted.line, "premise: the line is on the note").toHaveLength(1);
		expect({ stroking: lifted.left.stroking, mode: lifted.left.mode, toolbar: lifted.left.toolbar }).toEqual({ stroking: false, mode: "ink", toolbar: false });
		if (tool === "nib") expect(lifted.left.note, "premise: a pen's tap is one more stroke").toHaveLength(2);
		else if (tool === "eraser") expect(lifted.left.note, "premise: an eraser's tap took of the line").not.toEqual(lifted.line);
		else expect(lifted.left.note).toEqual(lifted.line);
		expect(tap(tool, ON_NOTE, false).left).toEqual(lifted.left);
	});

	it("the pen in a handwriting block", () => {
		const lifted = tap("nib", IN_BLOCK, true);
		expect({ block: lifted.left.block.length, note: lifted.left.note }, "premise: one dot in the block, none on the note").toEqual({ block: 1, note: lifted.line });
		expect(tap("nib", IN_BLOCK, false).left).toEqual(lifted.left);
	});

	it("the note closed or left right after the touch end keeps the dot, and the note opened gets none", () => {
		const dot = (after: (m: MountedOverlay) => void): number[][][] => {
			clock = 1000;
			empty(PATH);
			const { m, pointer, touchEnd } = open();
			pointer("pointerdown", 203, ON_NOTE);
			tick(60);
			touchEnd(203);
			after(m);
			tick(1000);
			return points(inlineInk.strokes(PATH));
		};
		const kept = dot(() => {});
		expect(kept, "premise: the dot is kept when nothing else comes").toHaveLength(1);
		expect(dot((m) => m.destroy()), "closed").toEqual(kept);
		expect(
			dot((m) => {
				const view = m.o.view as { state: { field(f: unknown): unknown } & Record<string, unknown> };
				const info = view.state.field(null) as { file: unknown; onUnloadFile(file: unknown): void };
				info.onUnloadFile(info.file);
				info.file = { path: OTHER };
				view.state = { ...view.state };
				(m.o as { update(u: unknown): void }).update({
					transactions: [], docChanged: false, geometryChanged: false, viewportChanged: false, selectionSet: false, focusChanged: false, heightChanged: false,
				});
			}),
			"left"
		).toEqual(kept);
		expect(inlineInk.strokes(OTHER), "the dot went to the note opened").toEqual([]);
	});
});
