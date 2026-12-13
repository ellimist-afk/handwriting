/** Pen only: a finger on a note does nothing while it is on; the pen scrolls in the margins with Infinite Canvas off. */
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
/** A build without the module: a switch that does nothing. */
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

// ---- a browser's routing over the mount rig --------------------------------------------------------------------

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
	/** The scroller's own listeners (the router's) were reached. */
	scroller: boolean;
	/** The editor under the scroller was reached. */
	editor: boolean;
}

interface FakeEvent {
	type: string;
	target: unknown;
	defaultPrevented: boolean;
	stopped: boolean;
	/** stopImmediatePropagation: later listeners on the same node are skipped too. */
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

/** Window capture listeners in the order they were added, then the scroller's when the target is inside it, then the editor. */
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

/** One finger lands at (x, y0), drags to y1 and lifts; the scroller scrolls unless the touch was prevented. Returns each routing. */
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

// ---- a bare overlay for penDown and penRaw ---------------------------------------------------------------------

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

/** A real `InkOverlayPlugin` without mount: the fields penDown's ink and pan branches read. Column 200 to 600. */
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

/** A pen tip lands at (x, y); a pan then drags straight to (x, y + dy) in ten steps. An ink stroke is left at its down. */
function penDrag(b: Bare, x: number, y: number, dy: number): void {
	proto.penDown.call(b.inst, sample(x, y), penEv(x, y));
	if (b.inst.mode !== "pan") return;
	for (let i = 1; i <= 10; i++) proto.penRaw.call(b.inst, [sample(x, y + (dy * i) / 10)], penEv(x, y + (dy * i) / 10));
}

/** Bare overlays given a gate, taken off after each cell. */
const bareGates: object[] = [];

/** Mounts the gate for a bare overlay on a pane 0 to 800 wide; the canvas answer is the overlay's own. */
function bareGate(gate: Gate, b: Bare, win: RigWin = new RigWin()): RigEl {
	const pane = new RigEl("div", new RigDocument(), "workspace-leaf-content");
	const strip = { host: () => pane as unknown as HTMLElement, canvasOn: () => b.inst.canvasMode === true };
	const mountGate = gate.mountPenOnlyGate as (...args: unknown[]) => void;
	mountGate(b.inst, b.scroller, win, () => false, strip);
	bareGates.push(b.inst);
	return pane;
}

/** The edge strips under `el`, at any depth. */
function stripsUnder(el: RigEl): RigEl[] {
	return el.children.flatMap((c) => (c.classes.has("handwriting-pen-only-strip") ? [c] : stripsUnder(c)));
}

/** Re-reads a mounted note's canvas and pen state for its strips; a build without it does nothing. */
function refreshGate(gate: Gate, owner: unknown): void {
	(gate as { refreshPenOnlyGate?: (o: unknown) => void }).refreshPenOnlyGate?.(owner);
}

// ---- cells -----------------------------------------------------------------------------------------------------

const mounted: MountedOverlay[] = [];
let notes = 0;

/** A fresh note path each mount. */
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
		// No touchType on the contact.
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
		// A new window whose body takes the pen cursor's append.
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
		// A canvas-on mount stops scroll momentum with scrollTo, which the rig's scroller lacks.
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
			// The note's own canvas answer flips through the real override listener, as a frontmatter change does.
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
			// The same pane opens a canvas-on note after a plain one, through the overlay's own update.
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
		// The pane's box, as the browser lays it out: 0x0 while the tab is behind another, 800x600 once it fronts.
		const box = { w: 0, h: 0 };
		const c = m.container as unknown as Record<string, unknown>;
		c.getBoundingClientRect = () => ({ left: 0, top: 0, right: box.w, bottom: box.h, width: box.w, height: box.h, x: 0, y: 0 });
		Object.defineProperties(c, { offsetWidth: { get: () => box.w }, offsetHeight: { get: () => box.h } });
		o.view.scaleX = 1;
		// The paper lines and the paint are not under test and need a styled page the rig lacks.
		const stand = m.o as { updatePaperSpacing: () => void; repaint: () => void };
		stand.updatePaperSpacing = () => {};
		stand.repaint = () => {};
		// The overlay's own resize, as the ResizeObserver runs it; the rig stands the instance's copy down.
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
		// The content box spans the pane, 0 to 800; its lines sit centred in it, 200 to 600.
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
});

/** Gives a bare overlay's scroller a box 0 to 800 with a `track` px scrollbar track on its right, as a desktop lays it out. */
function withTrack(b: Bare, track: number): void {
	Object.assign(b.scroller, {
		offsetWidth: 800,
		clientWidth: 800 - track,
		clientLeft: 0,
		getBoundingClientRect: () => ({ left: 0, right: 800, top: 0, bottom: 600, width: 800, height: 600, x: 0, y: 0 }),
	});
}

/** The left and right edge strips under `el`. */
function sides(el: RigEl): { left: RigEl | undefined; right: RigEl | undefined } {
	const strips = stripsUnder(el);
	expect(strips.length, "premise: not two strips").toBe(2);
	return { left: strips.find((s) => s.classes.has("is-left")), right: strips.find((s) => s.classes.has("is-right")) };
}

/** Puts a ResizeObserver on `win` that the test fires by hand; each one built lands in the list. */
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
