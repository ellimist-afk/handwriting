import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { mountOverlay, RigDocument, RigEl, RigWin, type MountedOverlay } from "./mountRig.test.util";
import { InkOverlayPlugin, refreshPenToolsAll, releaseTipModes, setInlineTool, setPenReticle, setScrollExpansionEnabled } from "./InkOverlay";
import { penOnOff } from "./PenCommand";
import { setCanvasNoteOverrideForTest, type CanvasNoteOverride } from "./CanvasNoteOverride";
import { SelectionModel } from "../objects/SelectionModel";
import { Camera } from "../camera/Camera";
import { StrokeFrame } from "./StrokeFrame";
import { resetTipModeForTest, setTipMode } from "./TipMode";
import { DEFAULT_PEN } from "../ink/PenStyle";
import { setPenInk } from "./PenInk";
import type { PenSample } from "../input/PointerRouter";

type Gate = typeof import("./PenOnlyTouch");
const ABSENT = { setPenOnly: () => {}, penOnlyEnabled: () => false, resetPenOnlyForTest: () => {} } as unknown as Gate;
let loaded = false;
const load = async (): Promise<Gate> => {
	try {
		const m = await import("./PenOnlyTouch");
		loaded = true;
		return m;
	} catch {
		loaded = false;
		return ABSENT;
	}
};

interface Listener {
	target: unknown;
	type: string;
	fn: (ev: Event) => void;
}

let listeners: Listener[] = [];

function record(proto: { addEventListener: unknown; removeEventListener: unknown }): void {
	vi.spyOn(proto as RigWin, "addEventListener").mockImplementation(function (this: unknown, type: string, fn: unknown) {
		if (typeof fn === "function") listeners.push({ target: this, type, fn: fn as (ev: Event) => void });
	} as never);
	vi.spyOn(proto as RigWin, "removeEventListener").mockImplementation(function (this: unknown, type: string, fn: unknown) {
		listeners = listeners.filter((l) => !(l.target === this && l.type === type && l.fn === fn));
	} as never);
}

interface Routed {
	prevented: boolean;
	stopped: boolean;
	scroller: boolean;
	editor: boolean;
}

interface FakeEvent {
	type: string;
	target: unknown;
	defaultPrevented: boolean;
	stopped: boolean;
	halted: boolean;
	preventDefault(): void;
	stopPropagation(): void;
	stopImmediatePropagation(): void;
	[k: string]: unknown;
}

function fakeEvent(type: string, target: unknown, fields: Record<string, unknown>): FakeEvent {
	return {
		type,
		target,
		defaultPrevented: false,
		stopped: false,
		halted: false,
		preventDefault() {
			this.defaultPrevented = true;
		},
		stopPropagation() {
			this.stopped = true;
		},
		stopImmediatePropagation() {
			this.stopped = true;
			this.halted = true;
		},
		...fields,
	};
}

function route(m: MountedOverlay, ev: FakeEvent): Routed {
	const win = m.doc.defaultView;
	for (const l of listeners.filter((x) => x.target === win && x.type === ev.type)) {
		if (ev.halted) break;
		l.fn(ev as unknown as Event);
	}
	let scroller = false;
	let editor = false;
	if (!ev.stopped && m.scrollDOM.contains(ev.target)) {
		scroller = true;
		for (const l of listeners.filter((x) => x.target === m.scrollDOM && x.type === ev.type)) l.fn(ev as unknown as Event);
		if (!ev.stopped) editor = true;
	}
	return { prevented: ev.defaultPrevented, stopped: ev.stopped, scroller, editor };
}

let clock = 1000;

function finger(m: MountedOverlay, type: string, id: number, x: number, y: number, target: unknown): Routed {
	clock += 16;
	return route(m, fakeEvent(type, target, {
		pointerType: "touch", pointerId: id, isPrimary: true, clientX: x, clientY: y, buttons: type === "pointerup" ? 0 : 1,
		button: 0, pressure: 0.5, timeStamp: clock, width: 10, height: 10, tiltX: 0, tiltY: 0,
		getCoalescedEvents: () => [],
	}));
}

function touch(m: MountedOverlay, type: string, id: number, x: number, y: number, target: unknown, left = true): Routed {
	const contact = { identifier: id, clientX: x, clientY: y, radiusX: 10, radiusY: 10, target };
	return route(m, fakeEvent(type, target, {
		changedTouches: [contact],
		touches: left ? (type === "touchend" || type === "touchcancel" ? [] : [contact]) : [],
	}));
}

function fingerDrag(m: MountedOverlay, target: unknown, x: number, y0: number, y1: number): Routed[] {
	const out: Routed[] = [];
	out.push(finger(m, "pointerdown", 41, x, y0, target));
	const start = touch(m, "touchstart", 41, x, y0, target);
	out.push(start);
	out.push(finger(m, "pointermove", 41, x, y1, target));
	const move = touch(m, "touchmove", 41, x, y1, target);
	out.push(move);
	if (!start.prevented && !move.prevented) m.scrollDOM.scrollTop -= y1 - y0;
	out.push(finger(m, "pointerup", 41, x, y1, target));
	out.push(touch(m, "touchend", 41, x, y1, target));
	return out;
}

function routerOf(m: MountedOverlay): { touchPos: Map<number, unknown>; lastTouchAt: number; liveTouchIds: Set<number> } {
	return m.o.router as { touchPos: Map<number, unknown>; lastTouchAt: number; liveTouchIds: Set<number> };
}

const GATE_TYPES = ["pointerdown", "pointermove", "pointerup", "pointercancel", "touchstart", "touchmove", "touchend", "touchcancel"];

interface Scroller {
	scrollLeft: number;
	scrollTop: number;
	classList: { add(c: string): void; remove(c: string): void; contains(c: string): boolean };
}

interface Bare {
	inst: Record<string, unknown>;
	scroller: Scroller;
	inked: () => number;
}

function bare(canvasOn: boolean): Bare {
	const noop = (): void => undefined;
	const classes = new Set<string>();
	const scroller: Scroller = {
		scrollLeft: 0,
		scrollTop: 1000,
		classList: { add: (c) => void classes.add(c), remove: (c) => void classes.delete(c), contains: (c) => classes.has(c) },
	};
	let strokes = 0;
	const v = Object.create(InkOverlayPlugin.prototype) as Record<string, unknown>;
	v.mode = "ink";
	v.canvasMode = canvasOn;
	v.camera = new Camera();
	v.scale = 1;
	v.cssScale = 1;
	v.fontZoom = 1;
	v.selection = new SelectionModel();
	v.lassoPts = [];
	v.lassoActive = false;
	v.dragFrom = null;
	v.dragTotal = null;
	v.panLast = null;
	v.erased = [];
	v.eraseFrom = [];
	v.mobileTools = null;
	v.hoverWatchdog = null;
	v.mouseStroke = false;
	v.frame = new StrokeFrame();
	v.viewportPan = { x: 0, y: 0 };
	v.previewInkOffset = 0;
	v.penCursorEl = { setAttribute: noop, classList: { add: noop, remove: noop }, setCssStyles: noop };
	v.penStyle = { ...DEFAULT_PEN };
	v.highlighterStyle = { ...DEFAULT_PEN };
	const wet = { shape: true, beginStroke: () => void strokes++, contactHalfWidth: () => 1 };
	v.wet = wet;
	v.highlightWet = wet;
	v.allocateWet = noop;
	v.allocateHighlightPair = noop;
	v.dressTail = noop;
	v.predReal = [];
	v.predLastTail = [];
	v.tail = { clear: noop, drawHead: noop, prepareLive: noop };
	v.view = {
		hasFocus: true,
		focus: noop,
		scrollDOM: scroller,
		contentDOM: { children: [], getBoundingClientRect: () => ({ left: 200, right: 600, top: 0, bottom: 2000, width: 400, height: 2000 }) },
		dom: { ownerDocument: { defaultView: { devicePixelRatio: 1, setTimeout: () => 1, clearTimeout: noop } } },
	};
	v.container = { getBoundingClientRect: () => ({ left: 0, top: 0 }) };
	v.router = { refreshRect: noop, isStroking: false };
	v.syncCamera = noop;
	v.captureProbeGeometry = noop;
	v.recordPenDownState = noop;
	v.redrawSelectionUI = noop;
	v.selectionBounds = () => null;
	v.updateExtent = noop;
	v.filePath = (): string | null => "note.md";
	v.startFrameTicker = noop;
	v.ensurePenTools = noop;
	v.probeSample = noop;
	v.beginSnapPreview = noop;
	return { inst: v, scroller, inked: () => strokes };
}

interface Proto {
	penDown(this: unknown, s: PenSample, ev: PointerEvent): void;
	penRaw(this: unknown, s: PenSample[], ev: PointerEvent): void;
}
const proto = InkOverlayPlugin.prototype as unknown as Proto;

function sample(x: number, y: number): PenSample {
	return { x, y, pressure: 0.5, timestamp: 0, tiltX: 0, tiltY: 0 };
}

function penEv(x: number, y: number): PointerEvent {
	return { clientX: x, clientY: y, buttons: 1, button: 0, pointerType: "pen" } as unknown as PointerEvent;
}

function penDrag(b: Bare, x: number, y: number, dy: number): void {
	proto.penDown.call(b.inst, sample(x, y), penEv(x, y));
	if (b.inst.mode !== "pan") return;
	for (let i = 1; i <= 10; i++) proto.penRaw.call(b.inst, [sample(x, y + (dy * i) / 10)], penEv(x, y + (dy * i) / 10));
}

const bareGates: object[] = [];

function bareGate(gate: Gate, b: Bare, win: RigWin = new RigWin()): RigEl {
	const pane = new RigEl("div", new RigDocument(), "workspace-leaf-content");
	const strip = { host: () => pane as unknown as HTMLElement, canvasOn: () => b.inst.canvasMode === true };
	const mountGate = gate.mountPenOnlyGate as (...args: unknown[]) => void;
	mountGate(b.inst, b.scroller, win, () => false, strip);
	bareGates.push(b.inst);
	return pane;
}

function stripsUnder(el: RigEl): RigEl[] {
	return el.children.flatMap((c) => (c.classes.has("handwriting-pen-only-strip") ? [c] : stripsUnder(c)));
}

function refreshGate(gate: Gate, owner: unknown): void {
	(gate as { refreshPenOnlyGate?: (o: unknown) => void }).refreshPenOnlyGate?.(owner);
}

const mounted: MountedOverlay[] = [];
let notes = 0;

function mount(): MountedOverlay {
	const m = mountOverlay(`pen-only-${notes++}.md`);
	mounted.push(m);
	m.scrollDOM.scrollTop = 500;
	return m;
}

describe("pen only: touch off on the note", () => {
	beforeEach(async () => {
		listeners = [];
		clock = 1000;
		vi.spyOn(performance, "now").mockImplementation(() => clock);
		record(RigWin.prototype);
		record(RigEl.prototype);
		resetTipModeForTest();
		releaseTipModes();
		setTipMode("nib");
		setInlineTool("pen");
		setPenReticle(true);
		setPenInk(true);
		(await load()).resetPenOnlyForTest();
	});

	afterEach(async () => {
		for (const m of mounted.splice(0)) m.destroy();
		for (const o of bareGates.splice(0)) (await load()).unmountPenOnlyGate(o);
		setScrollExpansionEnabled(false);
		setCanvasNoteOverrideForTest(null);
		vi.restoreAllMocks();
		resetTipModeForTest();
		releaseTipModes();
		setPenInk(true);
		(await load()).resetPenOnlyForTest();
	});

	it("the pen only module loads", async () => {
		await load();
		expect(loaded, "claim: no pen only module in this build").toBe(true);
	});

	it("B1 on: a finger on the scroller is prevented and stopped at the window; no router, no focus, no scroll", async () => {
		const gate = await load();
		gate.setPenOnly(true);
		const m = mount();
		const target = m.contentDOM;
		const routed = fingerDrag(m, target, 300, 400, 200);
		for (const [i, r] of routed.entries()) {
			expect(r.prevented, `claim: event ${i} reached the browser's own action`).toBe(true);
			expect(r.stopped, `claim: event ${i} went on past the window`).toBe(true);
			expect(r.scroller, `claim: event ${i} reached the router's scroller listeners`).toBe(false);
			expect(r.editor, `claim: event ${i} reached the editor (focus, keyboard)`).toBe(false);
		}
		expect(routerOf(m).touchPos.size, "claim: the router holds the finger").toBe(0);
		expect(routerOf(m).lastTouchAt, "claim: the router heard the finger").toBe(Number.NEGATIVE_INFINITY);
		expect(m.scrollDOM.scrollTop, "claim: the finger scrolled the note").toBe(500);
	});

	it("B1 on: a second finger and a pinch-sized pair are eaten the same way", async () => {
		const gate = await load();
		gate.setPenOnly(true);
		const m = mount();
		expect(finger(m, "pointerdown", 51, 300, 300, m.contentDOM).stopped).toBe(true);
		expect(finger(m, "pointerdown", 52, 400, 300, m.contentDOM).stopped).toBe(true);
		expect(finger(m, "pointermove", 52, 450, 350, m.contentDOM).stopped).toBe(true);
		expect(routerOf(m).touchPos.size, "claim: the router saw a contact of the pair").toBe(0);
	});

	it("B9 Keyboard mode (pen input off): the gate takes no new finger, so the finger places the caret", async () => {
		const gate = await load();
		gate.setPenOnly(true);
		const m = mount();
		setPenInk(false);
		const p = finger(m, "pointerdown", 61, 300, 300, m.contentDOM);
		const r = touch(m, "touchstart", 61, 300, 300, m.contentDOM);
		expect(p.stopped, "claim: Keyboard mode, the gate stopped the finger's pointer").toBe(false);
		expect(r.prevented, "claim: Keyboard mode lost the caret to the gate").toBe(false);
		expect(r.editor).toBe(true);
		setPenInk(true);
		expect(touch(m, "touchstart", 62, 300, 300, m.contentDOM).prevented, "premise: pen back on, the gate eats again").toBe(true);
	});

	it("B9 Keyboard mode: a pen's untagged touch stream (Android shape) reaches the editor and the caret lands", async () => {
		const gate = await load();
		gate.setPenOnly(true);
		const m = mount();
		setPenInk(false);
		const pen = route(m, fakeEvent("pointerdown", m.contentDOM, {
			pointerType: "pen", pointerId: 8, isPrimary: true, clientX: 300, clientY: 300, buttons: 1, button: 0, pressure: 0.5,
			timeStamp: clock, width: 1, height: 1, tiltX: 0, tiltY: 0, getCoalescedEvents: () => [],
		}));
		const t = touch(m, "touchstart", 63, 300, 300, m.contentDOM);
		const end = touch(m, "touchend", 63, 300, 300, m.contentDOM);
		expect(pen.scroller, "claim: Keyboard mode, the gate kept the pen from the note").toBe(true);
		expect(t.prevented, "claim: Keyboard mode, the pen's touch lost the caret").toBe(false);
		expect(t.editor, "claim: the pen's touch never reached the editor").toBe(true);
		expect(end.prevented).toBe(false);
	});

	it("B2 on: a pen inside the column passes the gate and inks as today", async () => {
		const gate = await load();
		gate.setPenOnly(true);
		const m = mount();
		const down = route(m, fakeEvent("pointerdown", m.contentDOM, {
			pointerType: "pen", pointerId: 7, isPrimary: true, clientX: 300, clientY: 300, buttons: 1, button: 0, pressure: 0.5,
			timeStamp: clock, width: 1, height: 1, tiltX: 0, tiltY: 0, getCoalescedEvents: () => [],
		}));
		expect(down.scroller, "claim: the gate kept the pen from the router").toBe(true);
		const b = bare(false);
		penDrag(b, 300, 300, 200);
		expect(b.inst.mode, "claim: a pen inside the column did not ink").toBe("ink");
		expect(b.inked(), "claim: no stroke began").toBe(1);
		expect(b.scroller.scrollTop, "claim: the pen scrolled inside the column").toBe(1000);
	});

	it("B3 on, canvas off: a 200 px pen drag in either margin scrolls by 200 and inks nothing", async () => {
		const gate = await load();
		gate.setPenOnly(true);
		for (const x of [100, 700]) {
			const b = bare(false);
			penDrag(b, x, 300, -200);
			expect(b.inst.mode, `claim: the margin at x ${x} did not start a pan`).toBe("pan");
			expect(b.scroller.scrollTop, `claim: a 200 px drag at x ${x} did not scroll 200`).toBe(1200);
			expect(b.inked(), `claim: the margin at x ${x} inked`).toBe(0);
		}
	});

	it("B4 on, canvas on: a pen drag in the margin inks; with Pan on a pen drag scrolls", async () => {
		const gate = await load();
		gate.setPenOnly(true);
		const b = bare(true);
		penDrag(b, 100, 300, -200);
		expect(b.inst.mode, "claim: canvas on, the margin did not ink").toBe("ink");
		expect(b.inked()).toBe(1);
		expect(b.scroller.scrollTop, "claim: canvas on, the margin scrolled").toBe(1000);
		const p = bare(true);
		setTipMode("pan");
		penDrag(p, 300, 300, -200);
		expect(p.inst.mode, "claim: Pan on did not pan").toBe("pan");
		expect(p.scroller.scrollTop, "claim: Pan on, the drag did not scroll").toBe(1200);
	});

	it("B10 off: a finger reaches the router and the editor untouched, and a margin tip inks with canvas off as before", async () => {
		const gate = await load();
		gate.setPenOnly(false);
		const m = mount();
		const down = finger(m, "pointerdown", 71, 300, 300, m.contentDOM);
		expect(down.stopped, "claim: off, the gate stopped a finger").toBe(false);
		expect(routerOf(m).touchPos.size, "claim: off, the router missed the finger").toBe(1);
		const start = touch(m, "touchstart", 71, 300, 300, m.contentDOM);
		expect(start.prevented).toBe(false);
		expect(start.editor).toBe(true);
		const b = bare(false);
		penDrag(b, 100, 300, -200);
		expect(b.inst.mode, "claim: off, the margin did not ink").toBe("ink");
		expect(b.scroller.scrollTop).toBe(1000);
	});

	it("B6 on: a finger on the toolbar, the sidebar and the setting toggle is not touched", async () => {
		const gate = await load();
		gate.setPenOnly(true);
		const m = mount();
		const strip = m.root.createDiv({ cls: "handwriting-mobile-tools" });
		const sidebar = m.doc.body.createDiv({ cls: "workspace-ribbon" });
		const toggle = m.doc.body.createDiv({ cls: "checkbox-container" });
		for (const target of [strip, sidebar, toggle]) {
			const name = [...target.classes][0];
			const p = finger(m, "pointerdown", 81, 10, 10, target);
			const t = touch(m, "touchstart", 81, 10, 10, target);
			expect(p.prevented || p.stopped, `claim: the gate took a finger on ${name}`).toBe(false);
			expect(t.prevented || t.stopped, `claim: the gate took a touch on ${name}`).toBe(false);
			finger(m, "pointerup", 81, 10, 10, target);
			touch(m, "touchend", 81, 10, 10, target);
		}
	});

	it("B1 a finger already down when pen only turns on runs to its lift; the next one is eaten", async () => {
		const gate = await load();
		const m = mount();
		expect(touch(m, "touchstart", 91, 300, 300, m.contentDOM).prevented).toBe(false);
		gate.setPenOnly(true);
		expect(touch(m, "touchmove", 91, 300, 350, m.contentDOM).prevented, "claim: a contact older than the switch was cut").toBe(false);
		touch(m, "touchend", 91, 300, 350, m.contentDOM);
		expect(touch(m, "touchstart", 92, 300, 300, m.contentDOM).prevented, "claim: the next contact passed").toBe(true);
	});

	it("B7 live: a mounted note follows the switch at once, and off leaves no gate listener on its window", async () => {
		const gate = await load();
		const m = mount();
		const win = m.doc.defaultView;
		const onWindow = (): number => listeners.filter((l) => l.target === win && GATE_TYPES.includes(l.type)).length;
		const offCount = onWindow();
		expect(touch(m, "touchstart", 97, 300, 300, m.contentDOM).prevented, "premise: off, a finger passes").toBe(false);
		touch(m, "touchend", 97, 300, 300, m.contentDOM);
		gate.setPenOnly(true);
		expect(onWindow(), "claim: turning on added other than the eight gate listeners").toBe(offCount + 8);
		expect(touch(m, "touchstart", 98, 300, 300, m.contentDOM).prevented, "claim: on, the mounted note's finger passed").toBe(true);
		touch(m, "touchend", 98, 300, 300, m.contentDOM);
		gate.setPenOnly(false);
		expect(onWindow(), "claim: off left gate listeners on the window").toBe(offCount);
		expect(touch(m, "touchstart", 99, 300, 300, m.contentDOM).prevented, "claim: off again, the finger was eaten").toBe(false);
	});

	it("B11 after destroy, a finger on the old scroller is not eaten and no gate listener is left on the window", async () => {
		const gate = await load();
		gate.setPenOnly(true);
		const m = mount();
		const win = m.doc.defaultView;
		expect(touch(m, "touchstart", 92, 300, 300, m.contentDOM).prevented, "premise: mounted, the gate eats").toBe(true);
		touch(m, "touchend", 92, 300, 300, m.contentDOM);
		m.destroy();
		mounted.splice(mounted.indexOf(m), 1);
		const p = finger(m, "pointerdown", 93, 300, 300, m.contentDOM);
		const r = touch(m, "touchstart", 93, 300, 300, m.contentDOM);
		expect(p.stopped, "claim: a destroyed note's gate still stops a finger").toBe(false);
		expect(r.prevented, "claim: a destroyed note's gate still eats").toBe(false);
		expect(listeners.filter((l) => l.target === win && GATE_TYPES.includes(l.type)), "claim: listeners left on the window").toEqual([]);
	});

	it("B12 on: a finger down and up is eaten and leaves the router's live touch-id set empty", async () => {
		const gate = await load();
		gate.setPenOnly(true);
		const m = mount();
		const start = touch(m, "touchstart", 94, 300, 300, m.contentDOM);
		expect(start.prevented, "premise: the gate ate the touch").toBe(true);
		expect(routerOf(m).liveTouchIds.has(94), "claim: the router's window bookkeeping missed the eaten touch").toBe(true);
		touch(m, "touchend", 94, 300, 300, m.contentDOM);
		expect([...routerOf(m).liveTouchIds], "claim: the eaten touch's id was left in the router's set").toEqual([]);
	});

	it("B13 after a window move, a finger in the new window is eaten and the old window holds no gate listener", async () => {
		const gate = await load();
		gate.setPenOnly(true);
		const m = mount();
		const oldWin = m.doc.defaultView;
		const newWin = Object.assign(new RigWin(), { document: { body: { appendChild: (): void => undefined } } });
		m.doc.defaultView = newWin;
		(m.o as { windowMoved(win: unknown): void }).windowMoved(newWin);
		const p = finger(m, "pointerdown", 96, 300, 300, m.contentDOM);
		const t = touch(m, "touchstart", 96, 300, 300, m.contentDOM);
		expect(p.stopped, "claim: the new window's finger pointer passed").toBe(true);
		expect(t.prevented, "claim: the new window's touch passed").toBe(true);
		expect(listeners.filter((l) => l.target === oldWin && GATE_TYPES.includes(l.type)), "claim: listeners left on the old window").toEqual([]);
		m.doc.defaultView = oldWin;
	});

	it("B14 a teardown step that throws leaves no gate listener on the window", async () => {
		const gate = await load();
		const m = mount();
		const win = m.doc.defaultView;
		const before = new Set(listeners);
		gate.setPenOnly(true);
		const own = listeners.filter((l) => l.target === win && GATE_TYPES.includes(l.type) && !before.has(l));
		expect(own.length, "premise: pen only on did not add the eight gate listeners").toBe(8);
		expect(touch(m, "touchstart", 95, 300, 300, m.contentDOM).prevented, "premise: mounted, the gate eats").toBe(true);
		touch(m, "touchend", 95, 300, 300, m.contentDOM);
		(m.o as unknown as { router: { dispose(): void } }).router.dispose = () => {
			throw new Error("teardown step");
		};
		expect(() => m.destroy(), "premise: the teardown step did not throw").toThrow("teardown step");
		mounted.splice(mounted.indexOf(m), 1);
		expect(listeners.filter((l) => own.includes(l)), "claim: gate listeners left on the window").toEqual([]);
	});

	it("B15 on, canvas on: a pen landing 8 px inside either pane edge pans a 200 px drag and inks nothing", async () => {
		const gate = await load();
		gate.setPenOnly(true);
		for (const x of [8, 792]) {
			const b = bare(true);
			bareGate(gate, b);
			penDrag(b, x, 300, -200);
			expect(b.inst.mode, `claim: the strip at x ${x} did not start a pan`).toBe("pan");
			expect(b.scroller.scrollTop, `claim: a 200 px drag at x ${x} did not scroll 200`).toBe(1200);
			expect(b.inked(), `claim: the strip at x ${x} inked`).toBe(0);
		}
	});

	it("B16 on, canvas on: a pen landing 47 px inside either pane edge pans and inks nothing; 48 px inside, just past the strip, inks", async () => {
		const gate = await load();
		gate.setPenOnly(true);
		for (const [x, want] of [[47, "pan"], [753, "pan"], [48, "ink"], [752, "ink"]] as const) {
			const b = bare(true);
			bareGate(gate, b);
			penDrag(b, x, 300, -200);
			expect(b.inst.mode, `claim: a pen at x ${x}, pane 0 to 800, was not ${want}`).toBe(want);
			expect(b.inked(), `claim: a pen at x ${x} left the wrong stroke count`).toBe(want === "pan" ? 0 : 1);
			expect(b.scroller.scrollTop, `claim: a pen at x ${x} scrolled the wrong amount`).toBe(want === "pan" ? 1200 : 1000);
		}
	});

	it("B17 the edge strips show only with pen only on, the canvas on and the pen not off, follow the pen command, a mount, the note's canvas answer and a note switch, and go at unmount", async () => {
		const gate = await load();
		const m = mount();
		const o = m.o as { canvasMode: boolean };
		const shown = (): number => stripsUnder(m.root).length;
		o.canvasMode = true;
		refreshGate(gate, m.o);
		expect(shown(), "claim: pen only off, strips shown").toBe(0);
		gate.setPenOnly(true);
		expect(shown(), "claim: pen only on with the canvas on, not two strips").toBe(2);
		o.canvasMode = false;
		refreshGate(gate, m.o);
		expect(shown(), "claim: canvas off, strips shown").toBe(0);
		o.canvasMode = true;
		refreshGate(gate, m.o);
		expect(shown(), "claim: canvas back on, not two strips").toBe(2);
		setPenInk(false);
		refreshGate(gate, m.o);
		expect(shown(), "claim: pen off, strips shown").toBe(0);
		setPenInk(true);
		refreshGate(gate, m.o);
		expect(shown(), "claim: pen back on, not two strips").toBe(2);
		const own = m.o as { ensurePenTools?: unknown; ensurePenToolsInner?: unknown };
		delete own.ensurePenTools;
		own.ensurePenToolsInner = () => {};
		const cmd = { tool: () => "pen", tipMode: () => false, pickPen: () => {}, afterFlip: () => refreshPenToolsAll() };
		expect(penOnOff(cmd), "premise: the pen command did not put the pen down").toBe(false);
		expect(shown(), "claim: pen off through the pen command, strips shown").toBe(0);
		expect(penOnOff(cmd), "premise: the pen command did not pick the pen up").toBe(true);
		expect(shown(), "claim: pen on through the pen command, not two strips").toBe(2);
		for (const s of stripsUnder(m.root)) {
			expect(s.getAttribute("aria-hidden"), "claim: a strip is not hidden from screen readers").toBe("true");
			expect(s.children.length, "claim: a strip holds content").toBe(0);
		}
		gate.setPenOnly(false);
		expect(shown(), "claim: pen only off, strips left").toBe(0);
		gate.setPenOnly(true);
		expect(shown(), "premise: pen only on again, two strips").toBe(2);
		m.destroy();
		mounted.splice(mounted.indexOf(m), 1);
		expect(shown(), "claim: strips left after unmount").toBe(0);
		const rig = RigEl.prototype as unknown as { scrollTo?: () => void };
		rig.scrollTo = () => {};
		try {
			for (const route of ["global", "note"] as const) {
				setScrollExpansionEnabled(route === "global");
				setCanvasNoteOverrideForTest(route === "note" ? ({ canvasForNote: () => true, onChanged: () => () => {} } as unknown as CanvasNoteOverride) : null);
				const n = mount();
				expect((n.o as { canvasMode: boolean }).canvasMode, `premise: the ${route} canvas answer is not on at mount`).toBe(true);
				expect(stripsUnder(n.root).length, `claim: a note mounted with the ${route} canvas answer on, not two strips`).toBe(2);
			}
			let answer = false;
			const heard: Array<(p: string) => void> = [];
			setScrollExpansionEnabled(false);
			setCanvasNoteOverrideForTest({
				canvasForNote: () => answer,
				onChanged: (l: (p: string) => void) => {
					heard.push(l);
					return () => void heard.splice(heard.indexOf(l), 1);
				},
			} as unknown as CanvasNoteOverride);
			const f = mount();
			const fo = f.o as { canvasMode: boolean; filePath(): string };
			expect(stripsUnder(f.root).length, "premise: a canvas-off note mounted with strips").toBe(0);
			expect(heard.length, "premise: the mounted note does not listen for its canvas answer").toBeGreaterThan(0);
			answer = true;
			for (const l of [...heard]) l(fo.filePath());
			expect(fo.canvasMode, "premise: the note's answer did not turn its canvas on").toBe(true);
			expect(stripsUnder(f.root).length, "claim: the note's canvas turned on, not two strips").toBe(2);
			answer = false;
			for (const l of [...heard]) l(fo.filePath());
			expect(stripsUnder(f.root).length, "claim: the note's canvas turned off, strips left").toBe(0);
			setCanvasNoteOverrideForTest({ canvasForNote: (p: string | null) => p === "pen-only-canvas.md", onChanged: () => () => {} } as unknown as CanvasNoteOverride);
			const s = mount();
			const switchTo = (path: string): void => {
				const view = s.o.view as { state: Record<string, unknown> };
				const info = { file: { path }, editor: {} };
				view.state = { ...view.state, field: () => info };
				(s.o as { update(u: unknown): void }).update({ transactions: [], docChanged: false, geometryChanged: false, viewportChanged: false, selectionSet: false, focusChanged: false, heightChanged: false });
			};
			expect(stripsUnder(s.root).length, "premise: a plain note mounted with strips").toBe(0);
			switchTo("pen-only-canvas.md");
			expect((s.o as { canvasMode: boolean }).canvasMode, "premise: the switch did not take the canvas note's answer").toBe(true);
			expect(stripsUnder(s.root).length, "claim: a switch to a canvas note, not two strips").toBe(2);
			switchTo("pen-only-plain.md");
			expect(stripsUnder(s.root).length, "claim: a switch back to a plain note, strips left").toBe(0);
		} finally {
			delete rig.scrollTo;
		}
	});

	it("B18 the strip is 48 px of screen at 50% and 200% zoom, and hangs outside the zoomed editor", async () => {
		const gate = await load();
		gate.setPenOnly(true);
		for (const zoom of [0.5, 2]) {
			for (const [x, want] of [[8, "pan"], [56, "ink"]] as const) {
				const b = bare(true);
				b.inst.scale = zoom;
				b.inst.cssScale = zoom;
				bareGate(gate, b);
				penDrag(b, x, 300, -200);
				expect(b.inst.mode, `claim: at zoom ${zoom}, x ${x} was not ${want}`).toBe(want);
			}
		}
		const m = mount();
		const pane = new RigEl("div", m.doc, "workspace-leaf-content");
		m.root.parentElement = pane;
		pane.children.push(m.root);
		(m.o as { canvasMode: boolean }).canvasMode = true;
		refreshGate(gate, m.o);
		const strips = stripsUnder(pane);
		expect(strips.length, "premise: two strips").toBe(2);
		for (const s of strips) {
			expect(s.parentElement, "claim: a strip hangs inside the element zoom scales").toBe(pane);
			expect(s.style.width, "claim: a strip is not 48 px wide").toBe("48px");
		}
	});

	it("S1 a note sized 0x0, as a background tab is, shows both strips once it fronts, before any pen stroke, and a pen on the edge pans", async () => {
		const gate = await load();
		gate.setPenOnly(true);
		const m = mount();
		const o = m.o as { canvasMode: boolean; scaleGeometryValid: boolean; view: { scaleX?: number } };
		o.canvasMode = true;
		refreshGate(gate, m.o);
		expect(stripsUnder(m.root).length, "premise: a canvas note with pen only on mounted without two strips").toBe(2);
		const box = { w: 0, h: 0 };
		const c = m.container as unknown as Record<string, unknown>;
		c.getBoundingClientRect = () => ({ left: 0, top: 0, right: box.w, bottom: box.h, width: box.w, height: box.h, x: 0, y: 0 });
		Object.defineProperties(c, { offsetWidth: { get: () => box.w }, offsetHeight: { get: () => box.h } });
		o.view.scaleX = 1;
		const stand = m.o as { updatePaperSpacing: () => void; repaint: () => void };
		stand.updatePaperSpacing = () => {};
		stand.repaint = () => {};
		const resize = (): void => (InkOverlayPlugin.prototype as unknown as { handleResize(this: unknown): void }).handleResize.call(m.o);
		resize();
		expect(o.scaleGeometryValid, "premise: a 0x0 pane left the geometry valid").toBe(false);
		refreshGate(gate, m.o);
		expect(stripsUnder(m.root).length, "premise: a 0x0 pane kept its strips").toBe(0);
		box.w = 800;
		box.h = 600;
		resize();
		expect(o.scaleGeometryValid, "premise: the fronted pane's geometry is not valid").toBe(true);
		expect(stripsUnder(m.root).length, "claim: the fronted tab has no two strips before any pen stroke").toBe(2);
		const column = (): { left: number; right: number } => ({ left: 200, right: 600 });
		expect(gate.penOnlyMarginPan(true, "pen", 8, column, m.o), "claim: a pen 8 px inside the left edge of the fronted tab does not pan").toBe(true);
		expect(gate.penOnlyMarginPan(true, "pen", 792, column, m.o), "claim: a pen 8 px inside the right edge of the fronted tab does not pan").toBe(true);
	});

	it("M1 on, canvas off: with the lines narrower than the content box, as Minimal lays them, a pen beside the lines pans and inside them inks", async () => {
		const gate = await load();
		gate.setPenOnly(true);
		const line = {
			classList: { contains: (c: string) => c === "cm-line" },
			children: [],
			getBoundingClientRect: () => ({ left: 200, right: 600, top: 0, bottom: 20, width: 400, height: 20 }),
		};
		const content = { children: [line], getBoundingClientRect: () => ({ left: 0, right: 800, top: 0, bottom: 2000, width: 800, height: 2000 }) };
		for (const [x, want] of [[100, "pan"], [700, "pan"], [300, "ink"]] as const) {
			const b = bare(false);
			(b.inst.view as { contentDOM: unknown }).contentDOM = content;
			penDrag(b, x, 300, -200);
			expect(b.inst.mode, `claim: a pen at x ${x}, lines at 200 to 600, was not ${want}`).toBe(want);
			expect(b.inked(), `claim: a pen at x ${x} left the wrong stroke count`).toBe(want === "pan" ? 0 : 1);
			expect(b.scroller.scrollTop, `claim: a pen at x ${x} scrolled the wrong amount`).toBe(want === "pan" ? 1200 : 1000);
		}
	});

	it("G1 a 12 px scrollbar track on the scroller: the right strip sits clear of it, the left strip stays at the pane's edge", async () => {
		const gate = await load();
		gate.setPenOnly(true);
		const b = bare(true);
		withTrack(b, 12);
		const { left, right } = sides(bareGate(gate, b));
		expect(right?.style.right, "claim: the right strip is not clear of the 12 px track").toBe("12px");
		expect(right?.style.width, "claim: the right strip is not 48 px wide").toBe("48px");
		expect(left?.style.right ?? "", "claim: the left strip took a right offset").toBe("");
		expect(left?.style.left ?? "", "claim: the left strip moved off the pane's edge").toBe("");
	});

	it("G2 a pen on the 12 px track is not a strip drag", async () => {
		const gate = await load();
		gate.setPenOnly(true);
		for (const x of [790, 799]) {
			const b = bare(true);
			withTrack(b, 12);
			bareGate(gate, b);
			penDrag(b, x, 300, -200);
			expect(b.inst.mode, `claim: a pen on the track at x ${x} started a strip drag`).not.toBe("pan");
			expect(b.scroller.scrollTop, `claim: a pen on the track at x ${x} scrolled the note`).toBe(1000);
		}
	});

	it("G3 a pen 14 px inside the 12 px track pans a 200 px drag and inks nothing; 48 px inside it inks; the left strip as before", async () => {
		const gate = await load();
		gate.setPenOnly(true);
		for (const [x, want] of [[774, "pan"], [740, "ink"], [8, "pan"]] as const) {
			const b = bare(true);
			withTrack(b, 12);
			bareGate(gate, b);
			penDrag(b, x, 300, -200);
			expect(b.inst.mode, `claim: a pen at x ${x}, track 788 to 800, was not ${want}`).toBe(want);
			expect(b.inked(), `claim: a pen at x ${x} left the wrong stroke count`).toBe(want === "pan" ? 0 : 1);
			expect(b.scroller.scrollTop, `claim: a pen at x ${x} scrolled the wrong amount`).toBe(want === "pan" ? 1200 : 1000);
		}
	});

	it("G4 no scrollbar track, as on a phone or tablet: the right strip at the pane's edge, hits as before", async () => {
		const gate = await load();
		gate.setPenOnly(true);
		const probe = bare(true);
		withTrack(probe, 0);
		const { right } = sides(bareGate(gate, probe));
		expect(right?.style.right ?? "", "claim: with no track the right strip took a right offset").toBe("");
		for (const [x, want] of [[792, "pan"], [752, "ink"], [8, "pan"]] as const) {
			const b = bare(true);
			withTrack(b, 0);
			bareGate(gate, b);
			penDrag(b, x, 300, -200);
			expect(b.inst.mode, `claim: with no track, a pen at x ${x} was not ${want}`).toBe(want);
		}
	});

	it("G5 the right strip follows the track as it comes and goes, and its watch ends with the strips", async () => {
		const gate = await load();
		const win = new RigWin();
		const watches = stubResizeObservers(win);
		gate.setPenOnly(true);
		const b = bare(true);
		withTrack(b, 0);
		const { right } = sides(bareGate(gate, b, win));
		expect(right?.style.right ?? "", "premise: no track, a right offset").toBe("");
		expect(watches.some((w) => w.targets.includes(b.scroller) && !w.off), "claim: nothing watches the scroller for its track").toBe(true);
		Object.assign(b.scroller, { clientWidth: 788 });
		for (const w of watches) if (!w.off) w.fire();
		expect(right?.style.right, "claim: the track came and the right strip stayed over it").toBe("12px");
		Object.assign(b.scroller, { clientWidth: 800 });
		for (const w of watches) if (!w.off) w.fire();
		expect(right?.style.right ?? "", "claim: the track went and the right strip kept its offset").toBe("");
		gate.setPenOnly(false);
		expect(watches.filter((w) => !w.off).length, "claim: a watch left on after the strips went").toBe(0);
	});

	it("G6 a pen down reads the track afresh: a track that came with no resize moves the strip and its hit zone before the pen lands", async () => {
		const gate = await load();
		gate.setPenOnly(true);
		for (const [x, want] of [[774, "pan"], [794, "ink"]] as const) {
			const b = bare(true);
			withTrack(b, 0);
			const { right } = sides(bareGate(gate, b));
			Object.assign(b.scroller, { clientWidth: 788 });
			penDrag(b, x, 300, -200);
			expect(b.inst.mode, `claim: after the track came, a pen at x ${x} was not ${want}`).toBe(want);
			expect(right?.style.right, `claim: the pen down at x ${x} left the right strip over the new track`).toBe("12px");
		}
	});

	it("FP1 row 1, canvas on: a finger drag that starts on an edge strip is handled as with pen only off", async () => {
		const gate = await load();
		for (const x of [20, 780]) {
			const { on, off } = await twins(gate, canvasOn, (m) => drag(m, 81, x, 400, x, 200));
			expect(on.eatenAtWindow, `claim: a strip drag at x ${x} was eaten at the window`).toBe(0);
			expect(asOff(on, off), `claim: a strip drag at x ${x} was not handled as with pen only off`).toEqual(off);
		}
	});

	it("FP3 row 3, canvas off: a finger drag that starts beside the text column is handled as with pen only off", async () => {
		const gate = await load();
		for (const x of [100, 700]) {
			const { on, off } = await twins(gate, canvasOff, (m) => drag(m, 82, x, 400, x, 200));
			expect(on.eatenAtWindow, `claim: a margin drag at x ${x} was eaten at the window`).toBe(0);
			expect(asOff(on, off), `claim: a margin drag at x ${x} was not handled as with pen only off`).toEqual(off);
		}
	});

	it("FP2 rows 2 and 4: a finger drag that starts in the body stays eaten, canvas on and off", async () => {
		const gate = await load();
		gate.setPenOnly(true);
		for (const [prep, x] of [[canvasOn, 400], [canvasOff, 400], [canvasOn, 300]] as const) {
			const m = mount();
			prep(gate, m);
			const out = outcome(m, drag(m, 83, x, 400, x, 200));
			expect(out.eatenAtWindow, `claim: a body drag at x ${x} was not eaten whole`).toBe(out.events);
			expect(out.heard, `claim: a body drag at x ${x} reached the router`).toBe(false);
			expect(out.scrollTop, `claim: a body drag at x ${x} scrolled the note`).toBe(500);
		}
	});

	it("FP11 row 11: a drag that starts on a strip or in the margin and runs into the body is handled as with pen only off to its lift", async () => {
		const gate = await load();
		for (const [prep, x0] of [[canvasOn, 20], [canvasOff, 100]] as const) {
			const { on, off } = await twins(gate, prep, (m) => drag(m, 84, x0, 400, 400, 200));
			expect(on.eatenAtWindow, `claim: a drag from x ${x0} into the body was eaten at the window`).toBe(0);
			expect(asOff(on, off), `claim: a drag from x ${x0} into the body was not handled as with pen only off`).toEqual(off);
		}
	});

	it("FP7 row 7, canvas on: a pinch whose first finger lands on a strip reaches the router's pinch, as with pen only off", async () => {
		const gate = await load();
		const { on, off } = await twins(gate, canvasOn, (m) => pinch(m, { id: 85, x: 20, y: 300 }, { id: 86, x: 400, y: 300 }));
		expect(on.eatenAtWindow, "claim: a strip-first pinch was eaten at the window").toBe(0);
		expect(on.pinch, "claim: a strip-first pinch did not begin a pinch in the router").toBe(true);
		expect(asOff(on, off), "claim: a strip-first pinch was not handled as with pen only off").toEqual(off);
	});

	it("FP7b row 7 limit: a pinch whose first finger lands in the body stays eaten, its second finger on a strip too", async () => {
		const gate = await load();
		gate.setPenOnly(true);
		const m = mount();
		canvasOn(gate, m);
		const out = outcome(m, pinch(m, { id: 87, x: 400, y: 300 }, { id: 88, x: 20, y: 300 }));
		expect(out.eatenAtWindow, "claim: a body-first pinch was not eaten whole").toBe(out.events);
		expect(out.heard, "claim: a body-first pinch reached the router").toBe(false);
	});

	it("FP10 row 10: a tap on a strip or in the margin reaches the router but does nothing: no overlay tap, no caret, either stream first", async () => {
		const gate = await load();
		for (const order of ["pointer", "touch"] as const) {
			for (const [prep, x] of [[canvasOn, 20], [canvasOff, 100]] as const) {
				const taps: number[] = [];
				const [off, on] = [false, true].map((side) => {
					gate.setPenOnly(false);
					const m = mount();
					prep(gate, m);
					gate.setPenOnly(side);
					const tap = vi.spyOn(m.o as unknown as TapOverlay, "tapReleasesSelection");
					const out = outcome(m, tapAt(m, 89, x, 300, order));
					taps.push(tap.mock.calls.length);
					return out;
				}) as [Outcome, Outcome];
				const at = `${order} first, a tap at x ${x}`;
				expect(off.heard, `premise: pen only off, ${at} did not reach the router`).toBe(true);
				expect(taps[0], `premise: pen only off, ${at} did not reach the overlay's tap`).toBe(1);
				expect(on.eatenAtWindow, `claim: ${at} was eaten at the window`).toBe(0);
				expect(on.heard, `claim: ${at} did not reach the router`).toBe(true);
				expect(taps[1], `claim: ${at} ran the overlay's tap`).toBe(0);
				expect(on.touchendPrevented, `claim: ${at} was left to place the caret and raise the keyboard`).toEqual([true]);
			}
		}
	});

	it("FP10q row 10: a strip finger whose pointer lift never comes, or that ends in a cancel, marks no later tap", async () => {
		const gate = await load();
		gate.setPenOnly(true);
		const m = mount();
		canvasOn(gate, m);
		const tap = vi.spyOn(m.o as unknown as TapOverlay, "tapReleasesSelection");
		const lost: Touchpoint = { id: 150, x: 20, y: 300 };
		step(m, "down", lost, [], "touch");
		step(m, "up", lost, [], "touch only");
		const cancelled = { identifier: 151, clientX: 20, clientY: 300, radiusX: 5, radiusY: 5, target: m.contentDOM };
		step(m, "down", { id: 151, x: 20, y: 300 }, [], "touch");
		clock += 16;
		route(m, fakeEvent("touchcancel", m.contentDOM, { changedTouches: [cancelled], touches: [] }));
		route(m, fakeEvent("pointercancel", m.contentDOM, {
			pointerType: "touch", pointerId: 151, isPrimary: true, clientX: 20, clientY: 300, buttons: 0, button: 0, pressure: 0,
			timeStamp: clock, width: 10, height: 10, tiltX: 0, tiltY: 0, getCoalescedEvents: () => [],
		}));
		vi.spyOn(m.o.router as { penOff(): boolean }, "penOff").mockReturnValue(true);
		const taps = [152, 150, 151].map((id) => {
			const before = tap.mock.calls.length;
			tapAt(m, id, 400, 300);
			return tap.mock.calls.length - before;
		});
		expect(taps[0], "premise: with no tool on the tip, a tap with a new id did not reach the overlay's tap").toBe(1);
		expect(taps[1], "claim: a tap that reuses the id of a strip finger whose pointer lift never came ran no overlay tap").toBe(1);
		expect(taps[2], "claim: a tap that reuses the id of a cancelled strip finger ran no overlay tap").toBe(1);
	});

	it("FP10a row 10: a strip tap over a selection's Attach button never reaches the overlay's tap", async () => {
		const gate = await load();
		const r = await stripTap(gate, 140, (o) => {
			o.selection.selectExactly(["s1"]);
			vi.spyOn(o, "selectionBounds").mockReturnValue({ minX: 0, minY: 0, maxX: 10, maxY: 10 });
			const button = vi.spyOn(o, "attachButtonAt").mockReturnValue(true);
			return () => button.mock.calls.length;
		});
		expect(r.off.took, "premise: pen only off, the overlay's tap did not take the tap on the Attach button").toEqual([true]);
		expect(r.on.taps, "claim: a strip tap reached the overlay's tap, which works the Attach button").toBe(0);
		expect(r.on.effect, "claim: a strip tap asked for the Attach button").toBe(0);
		expect(r.on.touchendPrevented, "claim: a strip tap over the Attach button was left to place the caret").toEqual([true]);
	});

	it("FP10b row 10: a strip tap over an attached group's pin selects nothing", async () => {
		const gate = await load();
		const r = await stripTap(gate, 141, (o) => {
			const pin = vi.spyOn(o, "attachPinAt").mockReturnValue({ id: "pin-1" });
			return () => pin.mock.calls.length;
		});
		expect(r.off.took, "premise: pen only off, the overlay's tap did not take the tap on the pin").toEqual([true]);
		expect(r.on.taps, "claim: a strip tap reached the overlay's tap, which selects a pin's group").toBe(0);
		expect(r.on.effect, "claim: a strip tap asked for a pin").toBe(0);
	});

	it("FP10c row 10: a strip tap keeps a live ink selection", async () => {
		const gate = await load();
		const r = await stripTap(gate, 142, (o) => {
			o.selection.selectExactly(["s1"]);
			vi.spyOn(o, "selectionBounds").mockReturnValue(null);
			const drop = vi.spyOn(o, "dissolveSelection").mockImplementation(() => {});
			return () => drop.mock.calls.length;
		});
		expect(r.off.effect, "premise: pen only off, a tap off the selection did not let it go").toBe(1);
		expect(r.on.taps, "claim: a strip tap reached the overlay's tap, which lets a selection go").toBe(0);
		expect(r.on.effect, "claim: a strip tap let the ink selection go").toBe(0);
	});

	it("FP10L row 10: a long press on a strip opens no menu, selects nothing and places no caret", async () => {
		const gate = await load();
		gate.setPenOnly(true);
		const m = mount();
		canvasOn(gate, m);
		const menu = (): Routed => route(m, fakeEvent("contextmenu", m.contentDOM, { clientX: 20, clientY: 300, button: 0, pointerType: "touch" }));
		const none = menu();
		const f: Touchpoint = { id: 143, x: 20, y: 300 };
		step(m, "down", f);
		clock += 800;
		const held = menu();
		const select = route(m, fakeEvent("selectstart", m.contentDOM, {}));
		const tap = vi.spyOn(m.o as unknown as TapOverlay, "tapReleasesSelection");
		const up = step(m, "up", f);
		expect(none.stopped && !none.scroller, "claim: with no strip finger down, the gate ate a menu at the window").toBe(false);
		expect([held.prevented, held.stopped && !held.scroller], "claim: a long press on a strip opened the menu").toEqual([true, true]);
		expect(select.prevented, "claim: a long press on a strip began a selection").toBe(true);
		expect(tap.mock.calls.length, "claim: a long press on a strip ran the overlay's tap").toBe(0);
		expect(up[1]?.prevented, "claim: a long press's lift on a strip was left to place the caret").toBe(true);
	});

	it("FP10Lw row 10: a long press's menu that comes after the strip finger lifts, as Windows sends it, opens nothing; after a short tail menus are left alone", async () => {
		const gate = await load();
		gate.setPenOnly(true);
		const m = mount();
		canvasOn(gate, m);
		const eaten = (r: Routed): boolean => r.stopped && !r.scroller;
		const menu = (pointerType: string): Routed => route(m, fakeEvent("contextmenu", m.contentDOM, { clientX: 20, clientY: 300, button: 0, pointerType }));
		for (const [order, id] of [["pointer", 146], ["touch", 147]] as const) {
			const f: Touchpoint = { id, x: 20, y: 300 };
			step(m, "down", f, [], order);
			clock += 800;
			step(m, "up", f, [], order);
			const after = menu("touch");
			const select = route(m, fakeEvent("selectstart", m.contentDOM, {}));
			clock += 1000;
			const later = [menu("touch"), route(m, fakeEvent("selectstart", m.contentDOM, {}))];
			expect([after.prevented, eaten(after)], `claim: ${order} first, a menu just after a long press's lift on a strip opened`).toEqual([true, true]);
			expect(select.prevented, `claim: ${order} first, a selection just after a long press's lift on a strip began`).toBe(true);
			expect(later.map(eaten), `claim: ${order} first, the gate ate a menu or a selection a second after the lift`).toEqual([false, false]);
		}
		step(m, "down", { id: 148, x: 20, y: 300 });
		step(m, "up", { id: 148, x: 20, y: 300 });
		expect(eaten(menu("mouse")), "claim: the gate ate a mouse's right click just after a strip finger's lift").toBe(false);
	});

	it("FP10Lp: the tail after a strip finger's lift is the router's own tail after a pen's lift", async () => {
		const gateTail = ((await load()) as unknown as { PEN_ONLY_HOLD_TAIL_MS?: unknown }).PEN_ONLY_HOLD_TAIL_MS;
		const routerTail = ((await import("./InlinePenRouter")) as unknown as { OWNERSHIP_TAIL_MS?: unknown }).OWNERSHIP_TAIL_MS;
		expect(typeof routerTail, "premise: the router's tail after a pen's lift is not exported").toBe("number");
		expect(gateTail, "claim: the tail after a strip finger's lift is not the router's").toBe(routerTail);
	});

	it("FP12 row 12: a palm first on a strip is eaten like a body touch, and a centre finger after it stays eaten, either stream first", async () => {
		const gate = await load();
		gate.setPenOnly(true);
		for (const order of ["pointer", "touch"] as const) {
			const m = mount();
			canvasOn(gate, m);
			const k = order === "touch" ? 10 : 0;
			const palm: Touchpoint = { id: 90 + k, x: 20, y: 400, size: 90 };
			const body: Touchpoint = { id: 91 + k, x: 400, y: 300 };
			const moved = { ...body, y: 200 };
			const down = step(m, "down", palm, [], order);
			const later = [...step(m, "down", body, [palm], order), ...step(m, "move", moved, [palm], order), ...step(m, "up", moved, [palm], order)];
			step(m, "up", palm, [], order);
			expect(pointersEaten(down), `claim: ${order} first, a palm on a strip was let through`).toEqual([true]);
			expect(pointersEaten(later), `claim: ${order} first, a centre finger after a palm on a strip was let through`).toEqual([true, true, true]);
		}
	});

	it("FP12g row 12: a palm first on a strip or in the margin is eaten whole on both streams, so it never scrolls; a finger drag after it passes", async () => {
		const gate = await load();
		gate.setPenOnly(true);
		let id = 160;
		for (const order of ["pointer", "touch"] as const) {
			for (const [prep, x] of [[canvasOn, 20], [canvasOn, 780], [canvasOff, 100]] as const) {
				const m = mount();
				prep(gate, m);
				id += 2;
				const palm: Touchpoint = { id, x, y: 400, size: 90 };
				const moved = [{ ...palm, y: 350 }, { ...palm, y: 300 }];
				const palmSteps = [...step(m, "down", palm, [], order), ...moved.flatMap((p) => step(m, "move", p, [], order)), ...step(m, "up", moved[1]!, [], order)];
				const after = drag(m, id + 1, x, 400, x, 200);
				const at = `${order} first, a palm at x ${x}`;
				expect(palmSteps.filter((s) => s.type.startsWith("touch")).map((s) => s.prevented && s.stopped && !s.scroller), `claim: ${at} had a touch event left to the browser or the note`).toEqual([true, true, true, true]);
				expect(pointersEaten(palmSteps), `claim: ${at} had a pointer event let through`).toEqual([true, true, true, true]);
				expect(pointersEaten(after).some(Boolean), `claim: after ${at} lifted, a finger drag there was eaten`).toBe(false);
			}
		}
	});

	it("FP12b row 12: a palm joining a strip pan is eaten; the pan's finger keeps to its lift and no new finger joins", async () => {
		const gate = await load();
		gate.setPenOnly(true);
		const m = mount();
		canvasOn(gate, m);
		const pan: Touchpoint = { id: 120, x: 20, y: 400 };
		const palm: Touchpoint = { id: 121, x: 60, y: 500, size: 90 };
		const late: Touchpoint = { id: 122, x: 400, y: 300 };
		const pan2 = { ...pan, y: 300 };
		const panDown = step(m, "down", pan);
		const palmDown = step(m, "down", palm, [pan]);
		const panMove = step(m, "move", pan2, [palm]);
		const lateDown = step(m, "down", late, [pan2, palm]);
		const panUp = step(m, "up", pan2, [palm, late]);
		step(m, "up", late, [palm]);
		step(m, "up", palm);
		expect(pointersEaten(panDown), "premise: a strip finger's down was eaten at the window").toEqual([false]);
		expect(pointersEaten(palmDown), "claim: a palm joining a strip pan was let through").toEqual([true]);
		expect(pointersEaten([...panMove, ...panUp]), "claim: the pan's own finger was taken when a palm joined").toEqual([false, false]);
		expect(pointersEaten(lateDown), "claim: a finger joined a strip pan after a palm did").toEqual([true]);
	});

	it("FP12c row 12: a palm on the touch stream alone, first on a strip, opens nothing for a centre finger", async () => {
		const gate = await load();
		gate.setPenOnly(true);
		const m = mount();
		canvasOn(gate, m);
		const palm: Touchpoint = { id: 123, x: 20, y: 400, size: 90 };
		const body: Touchpoint = { id: 124, x: 400, y: 300 };
		step(m, "down", palm, [], "touch only");
		const later = [...step(m, "down", body, [palm]), ...step(m, "up", body, [palm])];
		step(m, "up", palm, [], "touch only");
		expect(pointersEaten(later), "claim: a centre finger joined after a palm's touch on a strip").toEqual([true, true]);
	});

	it("FP12d row 12: a strip finger that spreads to a palm closes its pan to new fingers", async () => {
		const gate = await load();
		gate.setPenOnly(true);
		const m = mount();
		canvasOn(gate, m);
		const pan: Touchpoint = { id: 125, x: 20, y: 400 };
		const flat = { ...pan, y: 350, size: 90 };
		const late: Touchpoint = { id: 126, x: 400, y: 300 };
		step(m, "down", pan);
		step(m, "move", flat);
		const lateDown = step(m, "down", late, [flat]);
		step(m, "up", late, [flat]);
		step(m, "up", flat);
		expect(pointersEaten(lateDown), "claim: a finger joined a strip pan whose finger had spread to a palm").toEqual([true]);
	});

	it("FP12e: after a palm closed a pan and every finger lifted, a fresh strip-first pinch is let through whole", async () => {
		const gate = await load();
		gate.setPenOnly(true);
		const m = mount();
		canvasOn(gate, m);
		const pan: Touchpoint = { id: 127, x: 20, y: 400 };
		const palm: Touchpoint = { id: 128, x: 60, y: 500, size: 90 };
		step(m, "down", pan);
		step(m, "down", palm, [pan]);
		step(m, "up", pan, [palm]);
		step(m, "up", palm);
		const fresh = pinch(m, { id: 129, x: 20, y: 300 }, { id: 130, x: 400, y: 300 });
		expect(pointersEaten(fresh).some(Boolean), "claim: a strip-first pinch after a closed pan was eaten in part").toBe(false);
	});

	it("FP12f row 12: once a palm that joined a strip pan lifts, the pan's finger still down takes a new finger again", async () => {
		const gate = await load();
		gate.setPenOnly(true);
		const m = mount();
		canvasOn(gate, m);
		const pan: Touchpoint = { id: 131, x: 20, y: 400 };
		const palm: Touchpoint = { id: 132, x: 60, y: 500, size: 90 };
		const late: Touchpoint = { id: 133, x: 400, y: 300 };
		step(m, "down", pan);
		step(m, "down", palm, [pan]);
		step(m, "up", palm, [pan]);
		const lateDown = step(m, "down", late, [pan]);
		step(m, "up", late, [pan]);
		step(m, "up", pan);
		expect(pointersEaten(lateDown), "claim: a finger was kept from a strip pan after the palm in it had lifted").toEqual([false]);
	});

	it("FP12h row 12: a strip pan's finger and a palm that joined it end in one touchend before either pointer lift; the palm's late lift is eaten, the pan's is the browser's and runs no overlay tap", async () => {
		const gate = await load();
		gate.setPenOnly(true);
		const seen: Record<string, unknown> = {};
		const want: Record<string, unknown> = {};
		let id = 380;
		for (const [prep, x] of [[canvasOn, 20], [canvasOff, 100]] as const) {
			const m = mount();
			prep(gate, m);
			const tap = vi.spyOn(m.o as unknown as TapOverlay, "tapReleasesSelection");
			id += 3;
			const pan: Touchpoint = { id, x, y: 400 };
			const palm: Touchpoint = { id: id + 1, x: x + 40, y: 500, size: 90 };
			step(m, "down", pan);
			step(m, "down", palm, [pan]);
			const contact = (q: Touchpoint) => ({ identifier: q.id, clientX: q.x, clientY: q.y, radiusX: (q.size ?? 10) / 2, radiusY: (q.size ?? 10) / 2, target: m.contentDOM });
			clock += 16;
			route(m, fakeEvent("touchend", m.contentDOM, { changedTouches: [contact(pan), contact(palm)], touches: [] }));
			const lateUp = (q: Touchpoint): Step => {
				clock += 16;
				return { ...route(m, fakeEvent("pointerup", m.contentDOM, {
					pointerType: "touch", pointerId: q.id, isPrimary: q.id === pan.id, clientX: q.x, clientY: q.y, buttons: 0, button: 0, pressure: 0.5,
					timeStamp: clock, width: q.size ?? 10, height: q.size ?? 10, tiltX: 0, tiltY: 0, getCoalescedEvents: () => [],
				})), type: "pointerup" };
			};
			const lifts = [lateUp(pan), lateUp(palm)];
			const after = outcome(m, drag(m, id + 2, x, 400, x, 200));
			const key = `x ${x}`;
			seen[key] = { liftsEaten: pointersEaten(lifts), overlayTaps: tap.mock.calls.length, stripDragAfterEaten: after.eatenAtWindow };
			want[key] = { liftsEaten: [false, true], overlayTaps: 0, stripDragAfterEaten: 0 };
		}
		expect(seen, "claim: per zone, the two late pointer lifts eaten (pan, palm), the overlay's taps, and the events eaten in a strip drag after").toEqual(want);
	});

	it("FP10d row 10: a strip tap whose lift only the window hears (the router's backstop) runs no overlay tap either", async () => {
		const gate = await load();
		const taps: number[] = [];
		for (const on of [false, true]) {
			gate.setPenOnly(false);
			const m = mount();
			canvasOn(gate, m);
			gate.setPenOnly(on);
			const tap = vi.spyOn(m.o as unknown as TapOverlay, "tapReleasesSelection");
			const f: Touchpoint = { id: on ? 145 : 144, x: 20, y: 300 };
			step(m, "down", f);
			clock += 16;
			const off = {};
			route(m, fakeEvent("pointerup", off, {
				pointerType: "touch", pointerId: f.id, isPrimary: true, clientX: 20, clientY: 300, buttons: 0, button: 0, pressure: 0,
				timeStamp: clock, width: 10, height: 10, tiltX: 0, tiltY: 0, getCoalescedEvents: () => [],
			}));
			route(m, fakeEvent("touchend", off, { changedTouches: [{ identifier: f.id, clientX: 20, clientY: 300, radiusX: 5, radiusY: 5, target: off }], touches: [] }));
			taps.push(tap.mock.calls.length);
		}
		expect(taps, "claim: a lift only the window heard ran the overlay's tap").toEqual([0, 0]);
	});

	it("FP10e row 10: a strip finger that lands on an ink selection and drags moves the page, never the selection", async () => {
		const gate = await load();
		const offers = (m: MountedOverlay) => vi.spyOn(m.o as unknown as { selectionTouchClaim(s: object): boolean | "pin" }, "selectionTouchClaim").mockReturnValue(true);
		gate.setPenOnly(false);
		const off = mount();
		canvasOn(gate, off);
		const offAsked = offers(off);
		step(off, "down", { id: 146, x: 20, y: 500 });
		expect(offAsked.mock.calls.length, "premise: pen only off, a finger on the selection was not offered to it").toBeGreaterThan(0);
		step(off, "up", { id: 146, x: 20, y: 500 });
		const on = mount();
		canvasOn(gate, on);
		gate.setPenOnly(true);
		const onAsked = offers(on);
		step(on, "down", { id: 147, x: 20, y: 500 });
		expect(onAsked.mock.calls.length, "claim: a strip finger was offered to the ink selection at its down").toBe(0);
		for (const y of [450, 400, 350, 300]) step(on, "move", { id: 147, x: 20, y });
		step(on, "up", { id: 147, x: 20, y: 300 });
		expect(onAsked.mock.calls.length, "claim: a strip finger was offered to the ink selection as it dragged").toBe(0);
	});

	it("FP13b row 13: a pen that comes near the note during a strip pan closes it to new fingers", async () => {
		const gate = await load();
		gate.setPenOnly(true);
		const m = mount();
		canvasOn(gate, m);
		const pan: Touchpoint = { id: 134, x: 20, y: 400 };
		const late: Touchpoint = { id: 135, x: 400, y: 300 };
		step(m, "down", pan);
		const hover = route(m, fakeEvent("pointermove", m.contentDOM, {
			pointerType: "pen", pointerId: 10, isPrimary: true, clientX: 500, clientY: 300, buttons: 0, button: -1, pressure: 0,
			timeStamp: clock, width: 1, height: 1, tiltX: 0, tiltY: 0, getCoalescedEvents: () => [],
		}));
		const lateDown = step(m, "down", late, [pan]);
		step(m, "up", late, [pan]);
		step(m, "up", pan);
		expect(hover.stopped && !hover.scroller, "premise: the pen's hover was eaten at the window").toBe(false);
		expect(pointersEaten(lateDown), "claim: a finger joined a strip pan while the pen was near").toEqual([true]);
	});

	it("FP13c row 13: once the pen is no longer near, a new finger joins the strip pan again", async () => {
		const gate = await load();
		gate.setPenOnly(true);
		const m = mount();
		canvasOn(gate, m);
		const router = m.o.router as { anyGateBlocksNewTouch(now: number): boolean };
		const pan: Touchpoint = { id: 136, x: 20, y: 400 };
		const late: Touchpoint = { id: 137, x: 400, y: 300 };
		step(m, "down", pan);
		route(m, fakeEvent("pointermove", m.contentDOM, {
			pointerType: "pen", pointerId: 11, isPrimary: true, clientX: 500, clientY: 300, buttons: 0, button: -1, pressure: 0,
			timeStamp: clock, width: 1, height: 1, tiltX: 0, tiltY: 0, getCoalescedEvents: () => [],
		}));
		const nearAtHover = router.anyGateBlocksNewTouch(performance.now());
		clock += 1000;
		const nearLater = router.anyGateBlocksNewTouch(performance.now());
		const lateDown = step(m, "down", late, [pan]);
		step(m, "up", late, [pan]);
		step(m, "up", pan);
		expect(nearAtHover, "premise: the router did not read the pen as near at its hover").toBe(true);
		expect(nearLater, "premise: the router still read the pen as near a second after its last hover").toBe(false);
		expect(pointersEaten(lateDown), "claim: a finger was kept from a strip pan after the pen was no longer near").toEqual([false]);
	});

	it("FP13 row 13: a finger in the margin while the pen hovers meets the router's palm gate, as with pen only off", async () => {
		const gate = await load();
		const swallowed: boolean[] = [];
		const live: boolean[] = [];
		const { on, off } = await twins(gate, canvasOff, (m) => {
			const router = m.o.router as { gate: { penHoverSeen(now: number): void }; penOff(): boolean; swallowedTouches: Set<number> };
			router.gate.penHoverSeen(performance.now());
			live.push(!router.penOff());
			const down = step(m, "down", { id: 91, x: 100, y: 400 });
			swallowed.push(router.swallowedTouches.has(91));
			return [...down, ...step(m, "move", { id: 91, x: 100, y: 300 }), ...step(m, "up", { id: 91, x: 100, y: 300 })];
		});
		expect(live, "premise: the router was idle, so neither gate was asked").toEqual([true, true]);
		expect(swallowed[0], "premise: pen only off, the router let a finger through while the pen hovered").toBe(true);
		expect(on.eatenAtWindow, "claim: the gate ate more of a margin finger at the window than the router does with pen only off").toBe(off.eatenAtWindow);
		expect(swallowed[1], "claim: a finger in the margin while the pen hovered skipped the router's palm gate").toBe(true);
		expect(asOff(on, off), "claim: a finger in the margin while the pen hovered was not handled as with pen only off").toEqual(off);
	});

	it("FP13p: a pen's own touch on a strip never starts a pass, so a finger that joins while it is down stays eaten", async () => {
		const gate = await load();
		gate.setPenOnly(true);
		const m = mount();
		canvasOn(gate, m);
		const twin = { identifier: 97, clientX: 20, clientY: 300, radiusX: 1, radiusY: 1, touchType: "stylus", target: m.contentDOM };
		route(m, fakeEvent("touchstart", m.contentDOM, { changedTouches: [twin], touches: [twin] }));
		const body = step(m, "down", { id: 98, x: 400, y: 400 }, [{ id: 97, x: 20, y: 300 }]);
		expect(pointersEaten(body), "claim: a finger that joined while the pen's touch was down was let through").toEqual([true]);
	});

	it("FP14 row 14: a fast finger lift on a strip does what it does with pen only off", async () => {
		const gate = await load();
		const { on, off } = await twins(gate, canvasOn, (m) => drag(m, 92, 20, 500, 20, 100, 10, 8));
		expect(on.eatenAtWindow, "claim: a fast strip drag was eaten at the window").toBe(0);
		expect(asOff(on, off), "claim: a fast strip lift was not handled as with pen only off").toEqual(off);
	});

	it("FP15 row 15: a strip drag past the top of the note does what it does with pen only off", async () => {
		const gate = await load();
		const atTop = (g: Gate, m: MountedOverlay): void => {
			canvasOn(g, m);
			m.scrollDOM.scrollTop = 0;
		};
		const { on, off } = await twins(gate, atTop, (m) => drag(m, 93, 20, 200, 20, 500));
		expect(on.eatenAtWindow, "claim: a strip drag past the top was eaten at the window").toBe(0);
		expect(asOff(on, off), "claim: a strip drag past the top was not handled as with pen only off").toEqual(off);
	});

	it("FP20 row 20: a finger landing on a strip stops a running glide at its down, as with pen only off; a body tap leaves it running", async () => {
		const gate = await load();
		const glide = (m: MountedOverlay): void => void ((m.o.router as { flingRaf: number }).flingRaf = 7);
		const running = (m: MountedOverlay): boolean => (m.o.router as { flingRaf: number }).flingRaf !== 0;
		gate.setPenOnly(false);
		const off = mount();
		canvasOn(gate, off);
		glide(off);
		step(off, "down", { id: 94, x: 20, y: 300 });
		expect(running(off), "premise: pen only off, a finger's down did not stop the glide").toBe(false);
		step(off, "up", { id: 94, x: 20, y: 300 });
		gate.setPenOnly(true);
		const on = mount();
		canvasOn(gate, on);
		glide(on);
		tapAt(on, 95, 400, 300);
		expect(running(on), "claim: a body tap stopped the glide; row 20 is no change").toBe(true);
		step(on, "down", { id: 96, x: 20, y: 300 });
		expect(running(on), "claim: a strip finger's down left the glide running").toBe(false);
		step(on, "up", { id: 96, x: 20, y: 300 });
	});
});

interface Touchpoint {
	id: number;
	x: number;
	y: number;
	size?: number;
}

function step(m: MountedOverlay, kind: "down" | "move" | "up", c: Touchpoint, others: Touchpoint[] = [], order: "pointer" | "touch" | "touch only" = "pointer"): Step[] {
	clock += 16;
	const size = c.size ?? 10;
	const ptype = kind === "down" ? "pointerdown" : kind === "move" ? "pointermove" : "pointerup";
	const ttype = kind === "down" ? "touchstart" : kind === "move" ? "touchmove" : "touchend";
	const target = m.contentDOM;
	const pointer = (): Step => ({ ...route(m, fakeEvent(ptype, target, {
		pointerType: "touch", pointerId: c.id, isPrimary: others.length === 0, clientX: c.x, clientY: c.y, buttons: kind === "up" ? 0 : 1,
		button: 0, pressure: 0.5, timeStamp: clock, width: size, height: size, tiltX: 0, tiltY: 0, getCoalescedEvents: () => [],
	})), type: ptype });
	const contact = (q: Touchpoint) => ({ identifier: q.id, clientX: q.x, clientY: q.y, radiusX: (q.size ?? 10) / 2, radiusY: (q.size ?? 10) / 2, target });
	const held = kind === "up" ? others : [c, ...others];
	const touchStep = (): Step => ({ ...route(m, fakeEvent(ttype, target, { changedTouches: [contact(c)], touches: held.map(contact) })), type: ttype });
	if (order === "touch only") return [touchStep()];
	if (order === "touch") {
		const t = touchStep();
		return [t, pointer()];
	}
	const p = pointer();
	return [p, touchStep()];
}

function pointersEaten(steps: Step[]): boolean[] {
	return steps.filter((x) => x.type.startsWith("pointer")).map((x) => x.stopped && !x.scroller);
}

interface TapOverlay {
	tapReleasesSelection(sample: PenSample, ev: PointerEvent): boolean;
	attachButtonAt(...args: unknown[]): boolean;
	attachPinAt(...args: unknown[]): unknown;
	selectionBounds(): unknown;
	dissolveSelection(): void;
	selection: SelectionModel;
}

async function stripTap(gate: Gate, id: number, setup: (o: TapOverlay) => () => number): Promise<Record<"off" | "on", { taps: number; took: boolean[]; effect: number; touchendPrevented: (boolean | null)[] }>> {
	const out = {} as Record<"off" | "on", { taps: number; took: boolean[]; effect: number; touchendPrevented: (boolean | null)[] }>;
	for (const side of ["off", "on"] as const) {
		gate.setPenOnly(false);
		const m = mount();
		canvasOn(gate, m);
		gate.setPenOnly(side === "on");
		const o = m.o as unknown as TapOverlay;
		const effect = setup(o);
		const tap = vi.spyOn(o, "tapReleasesSelection");
		const routed = tapAt(m, id, 20, 300);
		out[side] = {
			taps: tap.mock.calls.length,
			took: tap.mock.results.map((r) => r.value === true),
			effect: effect(),
			touchendPrevented: outcome(m, routed).touchendPrevented,
		};
	}
	return out;
}

type Step = Routed & { type: string };

function drag(m: MountedOverlay, id: number, x0: number, y0: number, x1: number, y1: number, size = 10, moves = 4, ms = 16): Step[] {
	const out = step(m, "down", { id, x: x0, y: y0, size });
	let native = !out[1]!.prevented;
	for (let i = 1; i <= moves; i++) {
		clock += ms - 16;
		const r = step(m, "move", { id, x: x0 + ((x1 - x0) * i) / moves, y: y0 + ((y1 - y0) * i) / moves, size });
		native &&= !r[1]!.prevented;
		out.push(...r);
	}
	if (native) m.scrollDOM.scrollTop = Math.max(0, m.scrollDOM.scrollTop - (y1 - y0));
	out.push(...step(m, "up", { id, x: x1, y: y1, size }));
	return out;
}

function tapAt(m: MountedOverlay, id: number, x: number, y: number, order: "pointer" | "touch" = "pointer"): Step[] {
	return [...step(m, "down", { id, x, y }, [], order), ...step(m, "up", { id, x, y }, [], order)];
}

function pinch(m: MountedOverlay, a: Touchpoint, b: Touchpoint): Step[] {
	const out = [...step(m, "down", a), ...step(m, "down", b, [a])];
	let pa = a;
	let pb = b;
	for (let i = 1; i <= 4; i++) {
		pa = { ...a, y: a.y - (50 * i) / 4 };
		pb = { ...b, y: b.y + (50 * i) / 4 };
		out.push(...step(m, "move", pa, [pb]), ...step(m, "move", pb, [pa]));
	}
	out.push(...step(m, "up", pb, [pa]), ...step(m, "up", pa));
	return out;
}

function outcome(m: MountedOverlay, routed: Step[]) {
	const r = m.o.router as { lastTouchAt: number; swallowedTouches: Set<number>; flingRaf: number; pinchStartSpread: number; touchPos: Map<number, unknown> };
	const touchend = (x: Step): boolean => x.type === "touchend";
	return {
		events: routed.length,
		eatenAtWindow: routed.filter((x) => x.stopped && !x.scroller).length,
		routing: routed.map((x) => (touchend(x) ? { ...x, prevented: null } : x)),
		touchendPrevented: routed.filter(touchend).map((x) => x.prevented),
		heard: r.lastTouchAt !== Number.NEGATIVE_INFINITY,
		swallowed: r.swallowedTouches.size,
		held: r.touchPos.size,
		gliding: r.flingRaf !== 0,
		pinch: r.pinchStartSpread > 0,
		scrollTop: m.scrollDOM.scrollTop,
	};
}

type Outcome = ReturnType<typeof outcome>;

function asOff(on: Outcome, off: Outcome): Outcome {
	return { ...on, touchendPrevented: off.touchendPrevented };
}

function overscrollRig(m: MountedOverlay): void {
	const win = (m.o as { winRef: RigWin }).winRef;
	const base = win.getComputedStyle.bind(win);
	Object.assign(win, { performance, getComputedStyle: () => ({ ...base(), direction: "ltr", getPropertyValue: () => "" }) });
}

function canvasOn(gate: Gate, m: MountedOverlay): void {
	(m.o as { canvasMode: boolean }).canvasMode = true;
	refreshGate(gate, m.o);
	overscrollRig(m);
}

function canvasOff(gate: Gate, m: MountedOverlay): void {
	(m.o as { canvasMode: boolean }).canvasMode = false;
	refreshGate(gate, m.o);
	overscrollRig(m);
	const box = { left: 200, right: 600, top: 0, bottom: 2000, width: 400, height: 2000, x: 200, y: 0 };
	for (const el of [m.contentDOM, ...m.contentDOM.children]) (el as unknown as { getBoundingClientRect: () => typeof box }).getBoundingClientRect = () => box;
}

async function twins(gate: Gate, prep: (g: Gate, m: MountedOverlay) => void, act: (m: MountedOverlay) => Step[]): Promise<{ on: Outcome; off: Outcome }> {
	gate.setPenOnly(false);
	const a = mount();
	prep(gate, a);
	const off = outcome(a, act(a));
	gate.setPenOnly(true);
	const b = mount();
	prep(gate, b);
	const on = outcome(b, act(b));
	return { on, off };
}

function withTrack(b: Bare, track: number): void {
	Object.assign(b.scroller, {
		offsetWidth: 800,
		clientWidth: 800 - track,
		clientLeft: 0,
		getBoundingClientRect: () => ({ left: 0, right: 800, top: 0, bottom: 600, width: 800, height: 600, x: 0, y: 0 }),
	});
}

function sides(el: RigEl): { left: RigEl | undefined; right: RigEl | undefined } {
	const strips = stripsUnder(el);
	expect(strips.length, "premise: not two strips").toBe(2);
	return { left: strips.find((s) => s.classes.has("is-left")), right: strips.find((s) => s.classes.has("is-right")) };
}

function stubResizeObservers(win: object): Array<{ targets: unknown[]; off: boolean; fire(): void }> {
	const out: Array<{ targets: unknown[]; off: boolean; fire(): void }> = [];
	Object.assign(win, {
		ResizeObserver: class {
			private readonly w: { targets: unknown[]; off: boolean; fire(): void };
			constructor(cb: () => void) {
				this.w = { targets: [], off: false, fire: () => cb() };
				out.push(this.w);
			}
			observe(t: unknown): void {
				this.w.targets.push(t);
			}
			unobserve(): void {}
			disconnect(): void {
				this.w.off = true;
			}
		},
	});
	return out;
}
