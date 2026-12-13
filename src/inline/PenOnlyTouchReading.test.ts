/** Pen only in a note's reading view: a finger does nothing, the pen is the browser's, and the edge strips scroll by a pen drag. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { penInkEnabled, setPenInk } from "./PenInk";
import { setCanvasNoteOverrideForTest, type CanvasNoteOverride } from "./CanvasNoteOverride";
import { togglePenInput, type PenCommandHost } from "./PenCommand";

type Mod = typeof import("./PenOnlyTouch");
let m: Partial<Mod> = {};
const noop = (..._args: unknown[]): void => {};

/** The module's reading view calls; a build without them gets ones that do nothing, so each claim fails on its own line. */
const api = () => ({
	mount: m.mountPenOnlyReading ?? noop,
	unmount: m.unmountPenOnlyReading ?? noop,
	refresh: m.refreshPenOnlyReading ?? noop,
	wire: m.wirePenOnlyReading ?? noop,
	setPenOnly: m.setPenOnly ?? noop,
	unmountAll: m.unmountAllPenOnlyGates ?? noop,
	mountEditor: m.mountPenOnlyGate ?? noop,
	marginPan: m.penOnlyMarginPan ?? ((..._args: unknown[]): boolean => false),
});

/** The test clock: performance.now() reads it, and a frame moves it on. */
let clock = 1000;

// ---- a browser's window and the workspace DOM, enough for the gate --------------------------------------------------

class El {
	private cls = new Set<string>();
	readonly classList = {
		contains: (c: string): boolean => this.cls.has(c),
		add: (c: string): void => void this.cls.add(c),
		remove: (c: string): void => void this.cls.delete(c),
	};
	parentElement: El | null = null;
	children: El[] = [];
	private attrs = new Map<string, string>();
	scrollTop = 0;
	box = { left: 0, right: 800 };
	style: Record<string, string> = {};
	constructor(cls = "", attrs: Record<string, string> = {}) {
		for (const c of cls.split(" ").filter(Boolean)) this.cls.add(c);
		for (const [k, v] of Object.entries(attrs)) this.attrs.set(k, v);
	}
	getAttribute(n: string): string | null {
		return this.attrs.get(n) ?? null;
	}
	setAttribute(n: string, v: string): void {
		this.attrs.set(n, v);
	}
	div(cls = "", attrs: Record<string, string> = {}): El {
		const child = new El(cls, attrs);
		child.parentElement = this;
		this.children.push(child);
		return child;
	}
	createDiv(o: { cls?: string }): El {
		return this.div(o.cls ?? "");
	}
	/** Moves `child` from where it is to the end of this element. */
	append(child: El): void {
		child.remove();
		child.parentElement = this;
		this.children.push(child);
	}
	setCssStyles(s: Record<string, string>): void {
		Object.assign(this.style, s);
	}
	remove(): void {
		const p = this.parentElement;
		if (p) p.children = p.children.filter((c) => c !== this);
		this.parentElement = null;
	}
	contains(n: unknown): boolean {
		for (let e = n as El | null; e; e = e.parentElement) if (e === this) return true;
		return false;
	}
	getBoundingClientRect(): { left: number; right: number; top: number; bottom: number; width: number; height: number } {
		return { left: this.box.left, right: this.box.right, top: 0, bottom: 600, width: this.box.right - this.box.left, height: 600 };
	}
	all(): El[] {
		return [this, ...this.children.flatMap((c) => c.all())];
	}
}

interface Listener {
	type: string;
	fn: (ev: Event) => void;
	capture: boolean;
}

class Win {
	readonly root = new El("app-container");
	readonly document = { getElementsByClassName: (c: string): El[] => this.root.all().filter((e) => e.classList.contains(c)) };
	closed = false;
	listeners: Listener[] = [];
	/** The frames asked for and not yet run or cancelled. */
	frames = new Map<number, (t: number) => void>();
	private lastFrame = 0;
	requestAnimationFrame(cb: (t: number) => void): number {
		this.frames.set(++this.lastFrame, cb);
		return this.lastFrame;
	}
	cancelAnimationFrame(id: number): void {
		this.frames.delete(id);
	}
	addEventListener(type: string, fn: (ev: Event) => void, opts?: boolean | { capture?: boolean }): void {
		this.listeners.push({ type, fn, capture: typeof opts === "boolean" ? opts : opts?.capture === true });
	}
	removeEventListener(type: string, fn: (ev: Event) => void, opts?: boolean | { capture?: boolean }): void {
		const capture = typeof opts === "boolean" ? opts : opts?.capture === true;
		this.listeners = this.listeners.filter((l) => !(l.type === type && l.fn === fn && l.capture === capture));
	}
}

interface FakeEvent {
	type: string;
	target: unknown;
	defaultPrevented: boolean;
	stopped: boolean;
	preventDefault(): void;
	stopPropagation(): void;
	[k: string]: unknown;
}

function fakeEvent(type: string, target: unknown, fields: Record<string, unknown>): FakeEvent {
	return {
		type,
		target,
		defaultPrevented: false,
		stopped: false,
		preventDefault() {
			this.defaultPrevented = true;
		},
		stopPropagation() {
			this.stopped = true;
		},
		...fields,
	};
}

/** Runs the window's capture listeners; true when the event was kept from the browser and the page. */
function send(win: Win, ev: FakeEvent): boolean {
	for (const l of win.listeners.filter((x) => x.type === ev.type && x.capture)) l.fn(ev as unknown as Event);
	expect(ev.defaultPrevented, `premise: ${ev.type} prevented without being stopped, or the reverse`).toBe(ev.stopped);
	return ev.defaultPrevented;
}

const ptr = (win: Win, type: string, target: El, pointerType: string, pointerId: number, x: number, y: number): boolean =>
	send(win, fakeEvent(type, target, { pointerType, pointerId, clientX: x, clientY: y }));

interface T {
	identifier: number;
	clientX: number;
	clientY: number;
	target: El;
	touchType?: string;
}

/** A touch event with `changed` contacts while `held` are on the glass after it. */
const touch = (win: Win, type: string, changed: T[], held: T[]): boolean =>
	send(win, fakeEvent(type, changed[0]?.target ?? null, { changedTouches: changed, touches: held }));

/** One finger or pen contact on both streams: down, a move, up. True for each step kept from the browser. */
function pointerStroke(win: Win, target: El, pointerType: string, id: number, x: number, y0: number, y1: number): boolean[] {
	return [ptr(win, "pointerdown", target, pointerType, id, x, y0), ptr(win, "pointermove", target, pointerType, id, x, y1), ptr(win, "pointerup", target, pointerType, id, x, y1)];
}

function touchStroke(win: Win, t: T, y1: number): boolean[] {
	const moved = { ...t, clientY: y1 };
	return [touch(win, "touchstart", [t], [t]), touch(win, "touchmove", [moved], [moved]), touch(win, "touchend", [moved], [])];
}

/** A markdown tab: header, editor and reading view, the reading view 800 px wide from x 0. */
function note(win: Win, parent: El = win.root, type = "markdown", withReading = true) {
	const leaf = parent.div("workspace-leaf-content", { "data-type": type });
	const header = leaf.div("view-header");
	const content = leaf.div("view-content");
	const source = content.div("markdown-source-view");
	const sourceScroller = source.div("cm-scroller");
	const line = sourceScroller.div("cm-line");
	const reading = withReading ? content.div("markdown-reading-view") : null;
	const preview = reading ? reading.div("markdown-preview-view markdown-rendered") : null;
	const para = preview ? preview.div("el-p") : null;
	return { leaf, header, content, source, sourceScroller, line, reading, preview, para };
}

const stripsOf = (host: El | null): El[] => (host ? host.children.filter((c) => c.classList.contains("handwriting-pen-only-strip")) : []);
const penOff = (): boolean => !penInkEnabled();

/** Gives a scroller 800 px wide a `track` px scrollbar track on its right, as a desktop lays it out. */
function withTrack(el: El, track: number): void {
	Object.assign(el, { offsetWidth: 800, clientWidth: 800 - track, clientLeft: 0 });
}

/** The left and right edge strips under `host`. */
function sides(host: El | null): { left: El | undefined; right: El | undefined } {
	const s = stripsOf(host);
	expect(s.length, "premise: not two strips").toBe(2);
	return { left: s.find((x) => x.classList.contains("is-left")), right: s.find((x) => x.classList.contains("is-right")) };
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

/** Moves the clock on `ms` and runs the frames the window was waiting on. */
function frame(win: Win, ms = 16): void {
	clock += ms;
	const due = [...win.frames.values()];
	win.frames.clear();
	for (const cb of due) cb(clock);
}

/** Runs frames until the window waits on none, at most `cap`; returns how many ran. */
function framesToRest(win: Win, cap = 200): number {
	let n = 0;
	while (win.frames.size > 0 && n < cap) {
		frame(win);
		n++;
	}
	return n;
}

/** Gives a scroller a page `height` px tall in a 600 px box, so a glide has room and ends. */
function withPage(el: El, height: number): void {
	Object.assign(el, { scrollHeight: height, clientHeight: 600 });
}

/** A pen lands at (x, y0), moves `dy` in `steps` moves `ms` apart, and lifts where it stopped. */
function penFlick(win: Win, target: El, id: number, x: number, y0: number, dy: number, steps: number, ms: number): boolean[] {
	const out = [ptr(win, "pointerdown", target, "pen", id, x, y0)];
	for (let i = 1; i <= steps; i++) {
		clock += ms;
		out.push(ptr(win, "pointermove", target, "pen", id, x, y0 + (dy * i) / steps));
	}
	out.push(ptr(win, "pointerup", target, "pen", id, x, y0 + dy));
	return out;
}

beforeEach(async () => {
	clock = 1000;
	vi.spyOn(performance, "now").mockImplementation(() => clock);
	m = (await import("./PenOnlyTouch")) as Partial<Mod>;
	api().unmountAll();
	m.resetPenOnlyForTest?.();
	setPenInk(true);
});

afterEach(() => {
	api().unmountAll();
	m.resetPenOnlyForTest?.();
	setPenInk(true);
	setCanvasNoteOverrideForTest(null);
	vi.restoreAllMocks();
});

describe("pen only, a note's reading view", () => {
	it("B21 a finger on the reading view is kept from the browser and the page, down to lift, on both streams", () => {
		const win = new Win();
		const n = note(win);
		api().setPenOnly(true);
		api().mount(win as unknown as Window, penOff);
		expect(pointerStroke(win, n.para!, "touch", 11, 400, 300, 200), "claim: a finger's pointer stream reached the reading view").toEqual([true, true, true]);
		expect(touchStroke(win, { identifier: 1, clientX: 400, clientY: 300, target: n.para! }, 200), "claim: a finger's touch stream reached the reading view").toEqual([true, true, true]);
		expect(pointerStroke(win, n.preview!, "touch", 12, 790, 300, 200), "claim: a finger on the scroller itself reached it").toEqual([true, true, true]);
	});

	it("B22 a finger anywhere but a note's reading view in a tab passes: header, editor, hover preview, canvas card, PDF", () => {
		const win = new Win();
		const n = note(win);
		const popover = win.root.div("hover-popover");
		const pop = note(win, popover);
		const canvas = win.root.div("workspace-leaf-content", { "data-type": "canvas" });
		const card = canvas.div("canvas-node").div("markdown-reading-view").div("markdown-preview-view").div("el-p");
		const pdf = note(win, win.root, "pdf");
		api().setPenOnly(true);
		api().mount(win as unknown as Window, penOff);
		expect(ptr(win, "pointerdown", n.para!, "touch", 9, 400, 300), "claim: the reading view gate is not up").toBe(true);
		ptr(win, "pointerup", n.para!, "touch", 9, 400, 300);
		const outside: Array<[string, El]> = [["header", n.header], ["editor", n.line], ["hover preview", pop.para!], ["canvas card", card], ["PDF", pdf.para!]];
		let id = 20;
		for (const [where, target] of outside) {
			id++;
			expect(pointerStroke(win, target, "touch", id, 400, 300, 200), `claim: a finger's pointer stream in the ${where} was taken`).toEqual([false, false, false]);
			expect(touchStroke(win, { identifier: id, clientX: 400, clientY: 300, target }, 200), `claim: a finger's touch stream in the ${where} was taken`).toEqual([false, false, false]);
		}
	});

	it("B23 the pen off the strips is the browser's on both streams, with a palm down on the note too", () => {
		const win = new Win();
		const n = note(win);
		api().setPenOnly(true);
		api().mount(win as unknown as Window, penOff);
		const palm: T = { identifier: 1, clientX: 500, clientY: 400, target: n.para! };
		expect(ptr(win, "pointerdown", n.para!, "touch", 31, 500, 400), "claim: the palm's pointer down reached the note").toBe(true);
		expect(touch(win, "touchstart", [palm], [palm]), "claim: the palm's touch down reached the note").toBe(true);
		n.preview!.scrollTop = 1000;
		expect(pointerStroke(win, n.para!, "pen", 40, 300, 300, 100), "claim: the pen's pointer stream was taken").toEqual([false, false, false]);
		// The pen's touch twin, untagged (matched to its pointer down) and tagged stylus.
		ptr(win, "pointerdown", n.para!, "pen", 41, 300, 300);
		const twin: T = { identifier: 2, clientX: 300, clientY: 300, target: n.para! };
		expect(touch(win, "touchstart", [twin], [palm, twin]), "claim: the pen's untagged touch down was taken").toBe(false);
		const both = [{ ...palm, clientY: 390 }, { ...twin, clientY: 250 }];
		expect(touch(win, "touchmove", both, both), "claim: a move of the palm and the pen together was taken").toBe(false);
		expect(touch(win, "touchmove", [both[0]!], both), "claim: the palm's own move reached the note").toBe(true);
		expect(touch(win, "touchend", [both[1]!], [both[0]!]), "claim: the pen's touch lift was taken").toBe(false);
		ptr(win, "pointerup", n.para!, "pen", 41, 300, 250);
		const stylus: T = { identifier: 3, clientX: 320, clientY: 300, target: n.para!, touchType: "stylus" };
		const palmNow = both[0]!;
		const stylusUp = { ...stylus, clientY: 150 };
		expect(
			[touch(win, "touchstart", [stylus], [palmNow, stylus]), touch(win, "touchmove", [stylusUp], [palmNow, stylusUp]), touch(win, "touchend", [stylusUp], [palmNow])],
			"claim: the stylus-tagged touch stream was taken"
		).toEqual([false, false, false]);
		expect(n.preview!.scrollTop, "claim: the gate scrolled the note under a pen off the strips").toBe(1000);
		expect(ptr(win, "pointerup", n.para!, "touch", 31, 500, 390), "claim: the palm's lift reached the note").toBe(true);
	});

	it("B24 pen only off and Keyboard mode: a finger on the reading view passes", () => {
		const win = new Win();
		const n = note(win);
		api().mount(win as unknown as Window, penOff);
		expect(win.listeners.length, "claim: listeners on the window with pen only off").toBe(0);
		expect(pointerStroke(win, n.para!, "touch", 5, 400, 300, 200), "claim: a finger was taken with pen only off").toEqual([false, false, false]);
		api().setPenOnly(true);
		expect(ptr(win, "pointerdown", n.para!, "touch", 6, 400, 300), "claim: pen only on, the reading view gate is not up").toBe(true);
		ptr(win, "pointerup", n.para!, "touch", 6, 400, 300);
		setPenInk(false);
		expect(pointerStroke(win, n.para!, "touch", 7, 400, 300, 200), "claim: a finger was taken in Keyboard mode").toEqual([false, false, false]);
		expect(touchStroke(win, { identifier: 7, clientX: 400, clientY: 300, target: n.para! }, 200), "claim: a finger's touch stream was taken in Keyboard mode").toEqual([false, false, false]);
		setPenInk(true);
		expect(ptr(win, "pointerdown", n.para!, "touch", 8, 400, 300), "claim: back from Keyboard mode, a finger passes").toBe(true);
	});

	it("B25 two edge strips under the reading view, with the note's canvas on and off", () => {
		for (const canvasOn of [true, false]) {
			setCanvasNoteOverrideForTest({ canvasForNote: () => canvasOn, onChanged: () => () => {} } as unknown as CanvasNoteOverride);
			const win = new Win();
			const n = note(win);
			api().setPenOnly(true);
			api().mount(win as unknown as Window, penOff);
			api().refresh();
			const s = stripsOf(n.reading);
			expect(s.length, `claim: canvas ${canvasOn ? "on" : "off"}, not two strips under the reading view`).toBe(2);
			expect(s.map((x) => (x.classList.contains("is-left") ? "left" : x.classList.contains("is-right") ? "right" : "none")).sort(), "claim: not one strip each side").toEqual(["left", "right"]);
			for (const x of s) {
				expect(x.style.width, "claim: a strip is not 48 px").toBe("48px");
				expect(x.getAttribute("aria-hidden"), "claim: a strip is not hidden from screen readers").toBe("true");
			}
			expect(n.reading!.classList.contains("handwriting-pen-only-reading"), "claim: the reading view does not carry the host class").toBe(true);
			expect(stripsOf(n.preview).length + stripsOf(n.source).length, "claim: strips hung on the scroller or the editor").toBe(0);
			api().unmountAll();
			m.resetPenOnlyForTest?.();
		}
	});

	it("B26 a pen 8 px in on a strip drags 200 and scrolls about 200, no glide, kept from the browser on both streams", () => {
		const win = new Win();
		const n = note(win);
		api().setPenOnly(true);
		api().mount(win as unknown as Window, penOff);
		n.preview!.scrollTop = 1000;
		const steps = [ptr(win, "pointerdown", n.para!, "pen", 50, 8, 500)];
		for (let y = 450; y >= 300; y -= 50) steps.push(ptr(win, "pointermove", n.para!, "pen", 50, 8, y));
		steps.push(ptr(win, "pointerup", n.para!, "pen", 50, 8, 300));
		expect(steps, "claim: a pen step on the left strip reached the browser").toEqual(steps.map(() => true));
		expect(Math.abs(n.preview!.scrollTop - 1200), "claim: a 200 px pen drag on the left strip did not scroll about 200").toBeLessThanOrEqual(2);
		expect(ptr(win, "pointermove", n.para!, "pen", 50, 8, 100), "claim: a move after the lift was taken").toBe(false);
		expect(n.preview!.scrollTop, "claim: the scroll glided on after the lift").toBe(1200);
		// The right strip, with the pen's touch twin untagged (matched to its pointer down) and then tagged.
		expect(ptr(win, "pointerdown", n.para!, "pen", 51, 792, 300), "claim: a pen on the right strip reached the browser").toBe(true);
		const twin: T = { identifier: 4, clientX: 792, clientY: 300, target: n.para! };
		expect(touchStroke(win, twin, 500), "claim: the pen's untagged touch stream on the strip reached the browser").toEqual([true, true, true]);
		ptr(win, "pointermove", n.para!, "pen", 51, 792, 500);
		ptr(win, "pointerup", n.para!, "pen", 51, 792, 500);
		expect(Math.abs(n.preview!.scrollTop - 1000), "claim: a 200 px pen drag down on the right strip did not scroll back about 200").toBeLessThanOrEqual(2);
		const stylus: T = { identifier: 5, clientX: 4, clientY: 300, target: n.para!, touchType: "stylus" };
		expect(touchStroke(win, stylus, 200), "claim: the stylus-tagged touch stream on the strip reached the browser").toEqual([true, true, true]);
	});

	it("B27 a pen 48 px in, just past the strip, passes untouched on both streams", () => {
		const win = new Win();
		const n = note(win);
		api().setPenOnly(true);
		api().mount(win as unknown as Window, penOff);
		n.preview!.scrollTop = 1000;
		expect(ptr(win, "pointerdown", n.para!, "pen", 60, 8, 500), "claim: a pen 8 px in was not kept").toBe(true);
		ptr(win, "pointerup", n.para!, "pen", 60, 8, 500);
		for (const x of [48, 752]) {
			expect(pointerStroke(win, n.para!, "pen", 61, x, 500, 300), `claim: a pen ${x} px from the left was taken`).toEqual([false, false, false]);
			ptr(win, "pointerdown", n.para!, "pen", 62, x, 500);
			expect(touchStroke(win, { identifier: 6, clientX: x, clientY: 500, target: n.para! }, 300), `claim: the pen's touch stream ${x} px from the left was taken`).toEqual([false, false, false]);
			ptr(win, "pointerup", n.para!, "pen", 62, x, 300);
		}
		expect(n.preview!.scrollTop, "claim: the gate scrolled under a pen off the strips").toBe(1000);
	});

	it("G1 a 12 px scrollbar track on the reading view's scroller: the right strip sits clear of it, the left strip stays at the edge", () => {
		const win = new Win();
		const n = note(win);
		withTrack(n.preview!, 12);
		api().setPenOnly(true);
		api().mount(win as unknown as Window, penOff);
		const { left, right } = sides(n.reading);
		expect(right?.style.right, "claim: the right strip is not clear of the 12 px track").toBe("12px");
		expect(right?.style.width, "claim: the right strip is not 48 px wide").toBe("48px");
		expect(left?.style.right ?? "", "claim: the left strip took a right offset").toBe("");
		expect(left?.style.left ?? "", "claim: the left strip moved off the edge").toBe("");
	});

	it("G2 a pen on the 12 px track is not a strip drag, on both streams", () => {
		const win = new Win();
		const n = note(win);
		withTrack(n.preview!, 12);
		api().setPenOnly(true);
		api().mount(win as unknown as Window, penOff);
		n.preview!.scrollTop = 1000;
		for (const x of [790, 799]) {
			expect(pointerStroke(win, n.para!, "pen", 70, x, 500, 300), `claim: a pen on the track at x ${x} was kept as a strip drag`).toEqual([false, false, false]);
			const stylus: T = { identifier: 7, clientX: x, clientY: 500, target: n.para!, touchType: "stylus" };
			expect(touchStroke(win, stylus, 300), `claim: the pen's touch stream on the track at x ${x} was kept`).toEqual([false, false, false]);
		}
		expect(n.preview!.scrollTop, "claim: a pen on the track scrolled the note through the gate").toBe(1000);
	});

	it("G3 a pen 14 px inside the 12 px track drags 200 and scrolls about 200; 48 px inside it passes", () => {
		const win = new Win();
		const n = note(win);
		withTrack(n.preview!, 12);
		api().setPenOnly(true);
		api().mount(win as unknown as Window, penOff);
		n.preview!.scrollTop = 1000;
		expect(pointerStroke(win, n.para!, "pen", 71, 774, 500, 300), "claim: a pen 14 px inside the track was not kept as a strip drag").toEqual([true, true, true]);
		expect(Math.abs(n.preview!.scrollTop - 1200), "claim: a 200 px pen drag 14 px inside the track did not scroll about 200").toBeLessThanOrEqual(2);
		const stylus: T = { identifier: 8, clientX: 774, clientY: 300, target: n.para!, touchType: "stylus" };
		expect(touchStroke(win, stylus, 500), "claim: the pen's touch stream 14 px inside the track reached the browser").toEqual([true, true, true]);
		expect(pointerStroke(win, n.para!, "pen", 72, 740, 500, 300), "claim: a pen 48 px inside the track was taken").toEqual([false, false, false]);
	});

	it("G4 no scrollbar track, as on a phone or tablet: the right strip at the edge, hits as before", () => {
		const win = new Win();
		const n = note(win);
		withTrack(n.preview!, 0);
		api().setPenOnly(true);
		api().mount(win as unknown as Window, penOff);
		const { right } = sides(n.reading);
		expect(right?.style.right ?? "", "claim: with no track the right strip took a right offset").toBe("");
		expect(ptr(win, "pointerdown", n.para!, "pen", 73, 792, 500), "claim: with no track, a pen 8 px in on the right was not kept").toBe(true);
		ptr(win, "pointerup", n.para!, "pen", 73, 792, 500);
		expect(pointerStroke(win, n.para!, "pen", 74, 752, 500, 300), "claim: with no track, a pen 48 px in on the right was taken").toEqual([false, false, false]);
	});

	it("G5 the right strip follows the track as it comes and goes, and its watch ends with the strips", () => {
		const win = new Win();
		const watches = stubResizeObservers(win);
		const n = note(win);
		withTrack(n.preview!, 0);
		api().setPenOnly(true);
		api().mount(win as unknown as Window, penOff);
		const { right } = sides(n.reading);
		expect(right?.style.right ?? "", "premise: no track, a right offset").toBe("");
		expect(watches.some((w) => w.targets.includes(n.preview) && !w.off), "claim: nothing watches the scroller for its track").toBe(true);
		Object.assign(n.preview!, { clientWidth: 788 });
		for (const w of watches) if (!w.off) w.fire();
		expect(right?.style.right, "claim: the track came and the right strip stayed over it").toBe("12px");
		Object.assign(n.preview!, { clientWidth: 800 });
		for (const w of watches) if (!w.off) w.fire();
		expect(right?.style.right ?? "", "claim: the track went and the right strip kept its offset").toBe("");
		api().setPenOnly(false);
		expect(watches.filter((w) => !w.off).length, "claim: a watch left on after the strips went").toBe(0);
	});

	it("G6 a pen down reads the track afresh: a track that came with no resize moves the strip and its hit zone before the pen lands", () => {
		const win = new Win();
		const n = note(win);
		withTrack(n.preview!, 0);
		api().setPenOnly(true);
		api().mount(win as unknown as Window, penOff);
		const { right } = sides(n.reading);
		Object.assign(n.preview!, { clientWidth: 788 });
		expect(pointerStroke(win, n.para!, "pen", 75, 794, 500, 300), "claim: after the track came, a pen on it was kept as a strip drag").toEqual([false, false, false]);
		expect(right?.style.right, "claim: the pen down left the right strip over the new track").toBe("12px");
		expect(pointerStroke(win, n.para!, "pen", 76, 774, 500, 300), "claim: after the track came, a pen 14 px inside it was not kept").toEqual([true, true, true]);
	});

	it("B28 pen only off and Keyboard mode: no strips, and a pen at the edge passes", () => {
		const win = new Win();
		const n = note(win);
		api().setPenOnly(true);
		api().mount(win as unknown as Window, penOff);
		expect(stripsOf(n.reading).length, "claim: pen only on, not two strips").toBe(2);
		for (const off of ["pen only off", "Keyboard mode"]) {
			if (off === "pen only off") api().setPenOnly(false);
			else {
				api().setPenOnly(true);
				setPenInk(false);
				api().refresh();
			}
			expect(stripsOf(n.reading).length, `claim: ${off}, strips shown`).toBe(0);
			expect(n.reading!.classList.contains("handwriting-pen-only-reading"), `claim: ${off}, the host class stayed`).toBe(false);
			n.preview!.scrollTop = 1000;
			expect(pointerStroke(win, n.para!, "pen", 70, 8, 500, 300), `claim: ${off}, an edge pen was taken`).toEqual([false, false, false]);
			ptr(win, "pointerdown", n.para!, "pen", 71, 8, 500);
			expect(touchStroke(win, { identifier: 7, clientX: 8, clientY: 500, target: n.para! }, 300), `claim: ${off}, an edge pen's touch stream was taken`).toEqual([false, false, false]);
			ptr(win, "pointerup", n.para!, "pen", 71, 8, 300);
			expect(n.preview!.scrollTop, `claim: ${off}, the gate scrolled`).toBe(1000);
		}
	});

	it("B29 the strips follow pen only, and Keyboard mode through the real pen flip", async () => {
		const win = new Win();
		const n = note(win);
		api().setPenOnly(true);
		api().mount(win as unknown as Window, penOff);
		expect(stripsOf(n.reading).length, "claim: pen only on, not two strips").toBe(2);
		api().setPenOnly(false);
		expect(stripsOf(n.reading).length, "claim: pen only off, strips stayed").toBe(0);
		api().setPenOnly(true);
		expect(stripsOf(n.reading).length, "claim: pen only back on, not two strips").toBe(2);
		// The real flip: the host main.ts hands its commands at onload.
		const { HandwritingPlugin } = await import("../main");
		const bare = Object.create(HandwritingPlugin.prototype) as Record<string, unknown> & { onload(): Promise<void> };
		const got: { host: PenCommandHost | null } = { host: null };
		for (const name of Object.getOwnPropertyNames(HandwritingPlugin.prototype)) {
			if (name === "constructor" || name === "onload") continue;
			if (typeof Object.getOwnPropertyDescriptor(HandwritingPlugin.prototype, name)?.value === "function") bare[name] = () => undefined;
		}
		bare.registerCommands = (deps: { penInkCommandHost: PenCommandHost }) => {
			got.host = deps.penInkCommandHost;
		};
		await bare.onload();
		const host = got.host;
		if (!host) throw new Error("premise: onload handed no pen command host");
		expect(togglePenInput(host), "premise: the Keyboard mode button did not put the pen down").toBe(false);
		expect(stripsOf(n.reading).length, "claim: Keyboard mode through the pen flip, strips stayed").toBe(0);
		expect(togglePenInput(host), "premise: the Keyboard mode button did not pick the pen up").toBe(true);
		expect(stripsOf(n.reading).length, "claim: pen back through the pen flip, not two strips").toBe(2);
	}, 30_000);

	it("B30 the strips follow a tab opened later and a flip to reading view, through the layout change", () => {
		const main = new Win();
		const first = note(main);
		let layoutChange: () => void = noop;
		api().setPenOnly(true);
		api().wire(main as unknown as Window, penOff, {
			onWindowOpen: noop,
			onWindowClose: noop,
			onLayoutChange: (cb: () => void) => {
				layoutChange = cb;
			},
			leafWindows: () => [main as unknown as Window],
		});
		expect(stripsOf(first.reading).length, "claim: the open tab's reading view has not two strips").toBe(2);
		const later = note(main);
		layoutChange();
		expect(stripsOf(later.reading).length, "claim: a tab opened later has not two strips after the layout change").toBe(2);
		const editing = note(main, main.root, "markdown", false);
		const reading = editing.content.div("markdown-reading-view");
		reading.div("markdown-preview-view");
		layoutChange();
		expect(stripsOf(reading).length, "claim: a flip to reading view has not two strips after the layout change").toBe(2);
		later.leaf.remove();
		layoutChange();
		expect(stripsOf(first.reading).length + stripsOf(reading).length, "claim: a closed tab took the other strips with it").toBe(4);
	});

	it("B31 a pop-out window gets its own gate as it opens, and loses it as it closes", () => {
		const main = new Win();
		const pop = new Win();
		const n = note(pop);
		let open: (w: Window) => void = noop;
		let close: (w: Window) => void = noop;
		api().setPenOnly(true);
		api().wire(main as unknown as Window, penOff, {
			onWindowOpen: (cb: (w: Window) => void) => {
				open = cb;
			},
			onWindowClose: (cb: (w: Window) => void) => {
				close = cb;
			},
			onLayoutChange: noop,
			leafWindows: () => [main as unknown as Window],
		});
		expect(main.listeners.length, "claim: the main window has no gate").toBe(8);
		open(pop as unknown as Window);
		expect(stripsOf(n.reading).length, "claim: the pop-out's reading view has not two strips").toBe(2);
		expect(pointerStroke(pop, n.para!, "touch", 3, 400, 300, 200), "claim: a finger in the pop-out reached its reading view").toEqual([true, true, true]);
		close(pop as unknown as Window);
		expect(pop.listeners.length, "claim: listeners left on the closed pop-out").toBe(0);
		expect(stripsOf(n.reading).length, "claim: strips left in the closed pop-out").toBe(0);
		expect(main.listeners.length, "claim: the main window lost its gate with the pop-out").toBe(8);
		// A pop-out already open when the plugin loads: found through its leaves.
		const early = new Win();
		const e = note(early);
		const mainAgain = new Win();
		api().unmountAll();
		api().wire(mainAgain as unknown as Window, penOff, { onWindowOpen: noop, onWindowClose: noop, onLayoutChange: noop, leafWindows: () => [mainAgain as unknown as Window, early as unknown as Window] });
		expect(stripsOf(e.reading).length, "claim: a pop-out open at load has not two strips").toBe(2);
		expect(early.listeners.length, "claim: a pop-out open at load has no gate").toBe(8);
	});

	it("B32 unload leaves no listener, no strip and no host class on any window", () => {
		const main = new Win();
		const pop = new Win();
		const a = note(main);
		const b = note(pop);
		api().setPenOnly(true);
		api().mount(main as unknown as Window, penOff);
		api().mount(pop as unknown as Window, penOff);
		expect(main.listeners.length + pop.listeners.length, "claim: the two gates are not up").toBe(16);
		api().unmountAll();
		expect(main.listeners.length + pop.listeners.length, "claim: listeners left after unload").toBe(0);
		expect(stripsOf(a.reading).length + stripsOf(b.reading).length, "claim: strips left after unload").toBe(0);
		expect(a.reading!.classList.contains("handwriting-pen-only-reading") || b.reading!.classList.contains("handwriting-pen-only-reading"), "claim: a host class left after unload").toBe(false);
		api().setPenOnly(false);
		api().setPenOnly(true);
		expect(main.listeners.length + pop.listeners.length, "claim: a later switch put listeners back after unload").toBe(0);
	});

	it("B33 a finger held through a flip to reading view is held to its lift, and so is one held the other way", () => {
		const win = new Win();
		const n = note(win);
		api().setPenOnly(true);
		api().mountEditor({}, n.sourceScroller as unknown as HTMLElement, win as unknown as Window, penOff);
		api().mount(win as unknown as Window, penOff);
		// Down in the editor, then the note flips: the move and lift land on the reading view.
		expect(ptr(win, "pointerdown", n.line, "touch", 80, 400, 300), "premise: the editor gate did not take the finger").toBe(true);
		const t: T = { identifier: 8, clientX: 400, clientY: 300, target: n.line };
		expect(touch(win, "touchstart", [t], [t]), "premise: the editor gate did not take the touch").toBe(true);
		expect(ptr(win, "pointermove", n.para!, "touch", 80, 400, 200), "claim: the held finger's move reached the reading view").toBe(true);
		expect(ptr(win, "pointerup", n.para!, "touch", 80, 400, 200), "claim: the held finger's lift reached the reading view").toBe(true);
		expect(touch(win, "touchend", [{ ...t, clientY: 200 }], []), "claim: the held touch's lift reached the page").toBe(true);
		// Down on the reading view, then back to the editor.
		expect(ptr(win, "pointerdown", n.para!, "touch", 81, 400, 300), "claim: a finger down on the reading view reached it").toBe(true);
		expect(ptr(win, "pointermove", n.line, "touch", 81, 400, 200), "claim: its move over the editor reached the editor").toBe(true);
		expect(ptr(win, "pointerup", n.line, "touch", 81, 400, 200), "claim: its lift over the editor reached the editor").toBe(true);
		expect(ptr(win, "pointermove", n.line, "touch", 81, 400, 150), "claim: a move after the lift was taken").toBe(false);
	});

	it("B35 a reading view moved to another window keeps its host class and two strips, whichever gate refreshes first", () => {
		const HOST = "handwriting-pen-only-reading";
		// Gates refresh in mount order, main first: one move puts the losing gate first, the other puts it last.
		for (const [from, to] of [["main", "pop-out"], ["pop-out", "main"]] as const) {
			api().unmountAll();
			const wins = { main: new Win(), "pop-out": new Win() };
			const n = note(wins[from]);
			api().setPenOnly(true);
			api().mount(wins.main as unknown as Window, penOff);
			api().mount(wins["pop-out"] as unknown as Window, penOff);
			expect(stripsOf(n.reading).length, `premise: the ${from} reading view has not two strips`).toBe(2);
			wins[to].root.append(n.leaf);
			api().refresh();
			expect(n.reading!.classList.contains(HOST), `claim: ${from} to ${to} took the host class off`).toBe(true);
			expect(stripsOf(n.reading).length, `claim: ${from} to ${to} has not exactly two strips`).toBe(2);
			setPenInk(false);
			api().refresh();
			expect([n.reading!.classList.contains(HOST), stripsOf(n.reading).length], `claim: ${from} to ${to}, Keyboard mode left the class or strips`).toEqual([false, 0]);
			setPenInk(true);
			api().refresh();
			api().setPenOnly(false);
			expect([n.reading!.classList.contains(HOST), stripsOf(n.reading).length], `claim: ${from} to ${to}, pen only off left the class or strips`).toEqual([false, 0]);
			api().setPenOnly(true);
			expect([n.reading!.classList.contains(HOST), stripsOf(n.reading).length], `claim: ${from} to ${to}, pen only back on has not the class and two strips`).toEqual([true, 2]);
			api().unmountAll();
			expect([n.reading!.classList.contains(HOST), stripsOf(n.reading).length], `claim: ${from} to ${to}, unload left the class or strips`).toEqual([false, 0]);
		}
	});
});

describe("pen only, the reading view's strips: a glide", () => {
	it("S3 reading view: a strip drag lifted at speed glides on and slows to a stop in the curve's time; a pen down, a finger or a wheel stops it at once; a slow lift does not glide", () => {
		const win = new Win();
		const n = note(win);
		const sc = n.preview!;
		withPage(sc, 20000);
		api().setPenOnly(true);
		api().mount(win as unknown as Window, penOff);
		// 160 px up the left strip in 80 ms: 2 px/ms.
		sc.scrollTop = 1000;
		expect(penFlick(win, n.para!, 90, 8, 500, -160, 5, 16), "claim: a step of the flick on the strip reached the browser").toEqual([true, true, true, true, true, true, true]);
		expect(sc.scrollTop, "premise: the drag did not scroll 160").toBe(1160);
		const lift = clock;
		const steps: number[] = [];
		let last = sc.scrollTop;
		for (let i = 0; i < 3; i++) {
			frame(win);
			steps.push(sc.scrollTop - last);
			last = sc.scrollTop;
		}
		expect(steps[0], "claim: the scroll did not carry on after a fast lift").toBeGreaterThan(0);
		expect(steps[1]! < steps[0]! && steps[2]! < steps[1]! && steps[2]! > 0, `claim: the glide did not slow frame by frame (${steps.join(", ")})`).toBe(true);
		framesToRest(win);
		// 2 px/ms runs down to the stop speed in 200 ms x ln(100), about 921 ms, over about 2 x 200 = 400 px.
		expect(win.frames.size, "claim: the glide never ended").toBe(0);
		expect(clock - lift, "claim: the glide ran past the curve's time").toBeLessThanOrEqual(940);
		const travel = sc.scrollTop - 1160;
		expect(travel > 380 && travel <= 400, `claim: the glide carried ${travel} px, not the curve's about 400`).toBe(true);
		const rest = sc.scrollTop;
		frame(win);
		frame(win);
		expect(sc.scrollTop, "claim: the scroll moved after the glide ended").toBe(rest);

		// Each new contact mid-glide stops it where it stands.
		const stops: Array<[string, () => boolean, boolean]> = [
			["a pen down off the strips", () => ptr(win, "pointerdown", n.para!, "pen", 92, 400, 300), false],
			["a finger down", () => ptr(win, "pointerdown", n.para!, "touch", 93, 400, 300), true],
			["a wheel", () => send(win, fakeEvent("wheel", n.para!, { deltaY: 100 })), false],
		];
		for (const [what, act, kept] of stops) {
			sc.scrollTop = 1000;
			penFlick(win, n.para!, 91, 8, 500, -160, 5, 16);
			frame(win);
			frame(win);
			const at = sc.scrollTop;
			expect(at, `premise: before ${what}, the flick did not glide`).toBeGreaterThan(1160);
			expect(act(), `premise: ${what} was handled otherwise than before`).toBe(kept);
			expect(win.frames.size, `claim: after ${what}, a glide frame still waits`).toBe(0);
			frame(win);
			frame(win);
			expect(sc.scrollTop, `claim: ${what} did not stop the glide at once`).toBe(at);
			ptr(win, "pointerup", n.para!, "pen", 92, 400, 300);
			ptr(win, "pointerup", n.para!, "touch", 93, 400, 300);
		}

		// A slow lift, and a fast drag held still before its lift: neither glides.
		sc.scrollTop = 1000;
		penFlick(win, n.para!, 94, 8, 500, -160, 20, 50);
		expect(sc.scrollTop, "premise: the slow drag did not scroll 160").toBe(1160);
		expect(win.frames.size, "claim: a slow lift asked for a glide frame").toBe(0);
		frame(win);
		frame(win);
		expect(sc.scrollTop, "claim: the scroll moved after a slow lift").toBe(1160);
		ptr(win, "pointerdown", n.para!, "pen", 95, 8, 500);
		for (let i = 1; i <= 5; i++) {
			clock += 16;
			ptr(win, "pointermove", n.para!, "pen", 95, 8, 500 - 32 * i);
		}
		clock += 120;
		ptr(win, "pointerup", n.para!, "pen", 95, 8, 340);
		expect(win.frames.size, "claim: a lift after the pen held still asked for a glide frame").toBe(0);
		frame(win);
		expect(sc.scrollTop, "claim: the scroll moved after a held-still lift").toBe(1320);
	});

	it("S4 editor, canvas on: strips 48 px, a pen 47 px in is on one and 48 px in is not, and the reading view gate starts no glide there", () => {
		const win = new Win();
		const n = note(win);
		withPage(n.sourceScroller, 20000);
		const owner = {};
		api().setPenOnly(true);
		api().mount(win as unknown as Window, penOff);
		api().mountEditor(owner, n.sourceScroller as unknown as HTMLElement, win as unknown as Window, penOff, { host: () => n.content as unknown as HTMLElement, canvasOn: () => true });
		const s = stripsOf(n.content);
		expect(s.length, "premise: not two editor strips").toBe(2);
		for (const x of s) expect(x.style.width, "claim: an editor strip is not 48 px").toBe("48px");
		const pan = (x: number): boolean => api().marginPan(true, "pen", x, () => null, owner);
		expect(pan(47), "claim: a pen 47 px in on the editor's left is not on its strip").toBe(true);
		expect(pan(48), "claim: a pen 48 px in on the editor's left is on its strip").toBe(false);
		expect(pan(753), "claim: a pen 47 px in on the editor's right is not on its strip").toBe(true);
		expect(pan(752), "claim: a pen 48 px in on the editor's right is on its strip").toBe(false);
		n.sourceScroller.scrollTop = 1000;
		penFlick(win, n.line, 96, 8, 500, -160, 5, 16);
		expect(win.frames.size, "claim: a fast lift on an editor strip asked for a glide frame").toBe(0);
		frame(win);
		frame(win);
		expect(n.sourceScroller.scrollTop, "claim: the reading view gate scrolled the editor").toBe(1000);
	});

	it("S5 pen only off: no strips in the reading view or the editor, and a fast flick at the edge passes with no glide", () => {
		const win = new Win();
		const n = note(win);
		withPage(n.preview!, 20000);
		const owner = {};
		api().mount(win as unknown as Window, penOff);
		api().mountEditor(owner, n.sourceScroller as unknown as HTMLElement, win as unknown as Window, penOff, { host: () => n.content as unknown as HTMLElement, canvasOn: () => true });
		expect(stripsOf(n.reading).length + stripsOf(n.content).length, "claim: strips with pen only off").toBe(0);
		expect(api().marginPan(true, "pen", 8, () => null, owner), "claim: with pen only off, the editor edge is a strip").toBe(false);
		n.preview!.scrollTop = 1000;
		expect(penFlick(win, n.para!, 97, 8, 500, -160, 5, 16), "claim: with pen only off, a pen step at the edge was taken").toEqual([false, false, false, false, false, false, false]);
		expect(win.frames.size, "claim: with pen only off, a lift asked for a glide frame").toBe(0);
		frame(win);
		frame(win);
		expect(n.preview!.scrollTop, "claim: with pen only off, the gate scrolled the note").toBe(1000);
	});

	it("S6 a fast lift near the top and near the bottom: scrollTop never leaves 0 to its end, and is still two frames after it stops", () => {
		for (const [where, start, dy] of [["top", 200, 160], ["bottom", 1200, -160]] as const) {
			const win = new Win();
			const n = note(win);
			const sc = n.preview!;
			const end = 2000 - 600;
			const asked: number[] = [];
			let top: number = start;
			Object.defineProperty(sc, "scrollTop", {
				configurable: true,
				get: () => top,
				set: (v: number) => {
					asked.push(v);
					top = Math.min(Math.max(v, 0), end);
				},
			});
			withPage(sc, 2000);
			api().setPenOnly(true);
			api().mount(win as unknown as Window, penOff);
			penFlick(win, n.para!, 98, 8, 500, dy, 5, 16);
			framesToRest(win);
			expect(win.frames.size, `claim: near the ${where}, the glide never ended`).toBe(0);
			expect(asked.filter((v) => !(v >= 0 && v <= end)), `claim: near the ${where}, scrollTop was asked to leave 0 to ${end}`).toEqual([]);
			const rest = sc.scrollTop;
			frame(win);
			frame(win);
			expect(sc.scrollTop, `claim: near the ${where}, the scroll moved after it stopped`).toBe(rest);
			api().unmountAll();
		}
	});
});

describe("pen only, the reading view's wiring", () => {
	const SRC = import.meta.glob("/src/PluginOnload.ts", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
	it("B34 the note chrome phase wires the reading view gate once, through its one pop-out open and close handler, on Keyboard mode's pen switch", () => {
		const src = (SRC["/src/PluginOnload.ts"] ?? "").replace(/\r\n/g, "\n");
		const phase = src.indexOf("function onloadNoteChrome(this: HandwritingPlugin): void {");
		const next = src.indexOf("function onloadVaultEvents(this: HandwritingPlugin): void {");
		const call = "wirePenOnlyReading(window, () => !penInkEnabled(), {";
		const at = src.indexOf(call);
		expect(at, "claim: the note chrome phase does not wire the reading view gate").toBeGreaterThan(phase);
		expect(at, "claim: the wiring is not in the note chrome phase").toBeLessThan(next);
		expect(src.indexOf(call, at + 1), "claim: the reading view gate is wired twice").toBe(-1);
		const chrome = src.slice(phase, next);
		expect((chrome.match(/\.on\("window-open"/g) ?? []).length, "claim: the phase adds a second window-open handler").toBe(1);
		expect((chrome.match(/\.on\("window-close"/g) ?? []).length, "claim: the phase adds a second window-close handler").toBe(1);
		expect(chrome.includes("readingWindow.onOpen?.(win);"), "claim: the pop-out open does not reach the reading view gate").toBe(true);
		expect(chrome.includes("readingWindow.onClose?.(win);"), "claim: the pop-out close does not reach the reading view gate").toBe(true);
		const body = src.slice(at, src.indexOf("\n\t\t});", at));
		for (const hook of ["readingWindow.onOpen = cb", "readingWindow.onClose = cb", 'ws.on("layout-change"', "ws.iterateAllLeaves("]) {
			expect(body.includes(hook), `claim: the wiring does not use ${hook}`).toBe(true);
		}
		expect((body.match(/this\.registerEvent\(/g) ?? []).length, "claim: the layout hook is not taken off at unload").toBe(1);
	});
});
