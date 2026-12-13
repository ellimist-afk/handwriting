/** Pen only: while on, a touch on a note's scroller is eaten at window capture, from its down to its lift. Kept per device. */
import { Notice } from "obsidian";
import { tl } from "../i18n/tl";
import { FLING_VELOCITY_WINDOW_MS, flingStep, releaseVelocity, type VelocitySample } from "../input/Fling";
import { palmRadiusTrustworthy } from "../input/PalmShield";
import { timerHost } from "../util/RuntimeScheduler";
import { PALM_RADIUS_KEYBOARD_PX } from "./StylusTouch";

/** The device store key for the pen-only choice. */
export const PEN_ONLY_KEY = "handwriting-device-pen-only";

/** This device's local store, never data.json. */
export interface PenOnlyStore {
	load(key: string): unknown;
	save(key: string, value: string): void;
}

let store: PenOnlyStore | null = null;
let on = false;
let changed: (() => void) | null = null;

/** Registers the device store and reads the saved choice from it. */
export function setPenOnlyStore(s: PenOnlyStore | null): void {
	store = s;
	let saved: unknown = null;
	try {
		saved = s?.load(PEN_ONLY_KEY) ?? null;
	} catch {
		saved = null;
	}
	on = saved === "true" || saved === true;
	syncAll();
}

/** True while pen only is on for this device. */
export function penOnlyEnabled(): boolean {
	return on;
}

/** Sets pen only and saves it on this device; a refused save keeps it for this session. Mounted notes follow at once. */
export function setPenOnly(next: boolean): void {
	if (next && !on) {
		stuckQuiet = false;
		lastPenAt = now(); // turning pen only on counts as a pen near the note
	}
	if (!next) resetStuck();
	on = next;
	syncAll();
	try {
		store?.save(PEN_ONLY_KEY, next ? "true" : "false");
	} catch {
		/* storage refused: kept for this session */
	}
	changed?.();
}

/** Sets the one listener setPenOnly runs last, after the save. */
export function onPenOnlyChange(fn: (() => void) | null): void {
	changed = fn;
}

/** Flips pen only and returns the new state. */
export function togglePenOnly(): boolean {
	setPenOnly(!on);
	return on;
}

/** Puts the module back to its load state. */
export function resetPenOnlyForTest(): void {
	store = null;
	on = false;
	changed = null;
	resetStuck();
	lastPenAt = Number.NEGATIVE_INFINITY;
	stuckQuiet = false;
	stuckRestUntil = Number.NEGATIVE_INFINITY;
	syncAll();
}

/** The edge strip width in screen px. */
export const PEN_ONLY_STRIP_PX = 48;

/** The reading view glide's decay in ms, the canvas glide's curve. */
const READING_GLIDE_TAU_MS = 200;

/** Where a note's edge strips hang, and whether its canvas is on. */
export interface PenOnlyStripHost {
	host: () => HTMLElement;
	canvasOn: () => boolean;
}

/** True when a pen tip at `clientX` scrolls the note instead of inking: pen only on, and outside the text column with canvas off or on a shown edge strip with canvas on. */
export function penOnlyMarginPan(
	canvasOn: boolean,
	pointerType: string,
	clientX: number,
	column: () => { left: number; right: number } | null,
	owner?: object
): boolean {
	if (on && canvasOn && pointerType === "pen") return onStrip(owner, clientX);
	if (!on || canvasOn || pointerType !== "pen") return false;
	const box = column();
	if (!box || !Number.isFinite(box.left) || !Number.isFinite(box.right) || box.right <= box.left) return false;
	return clientX < box.left || clientX > box.right;
}

const POINTER_TYPES = ["pointerdown", "pointermove", "pointerup", "pointercancel"];
const TOUCH_TYPES = ["touchstart", "touchmove", "touchend", "touchcancel"];

/** One note's gate: its listeners, the window they are on, whether they are on it now, the contacts it holds and its edge strips. */
interface Gate {
	owner: object;
	win: Window;
	onPointer: (ev: Event) => void;
	onTouch: (ev: Event) => void;
	listening: boolean;
	pointers: Set<number>;
	touches: Set<number>;
	penOff: () => boolean;
	strip: PenOnlyStripHost | null;
	strips: HTMLElement[];
	scroller: HTMLElement;
	/** Ends the watch that keeps the right strip clear of the scroller's track. */
	stopTrack: (() => void) | null;
}

const gates = new WeakMap<object, Gate>();
/** The mounted gates, so a switch reaches each one. */
const mountedGates = new Set<Gate>();

function addListeners(g: Gate): void {
	for (const type of POINTER_TYPES) g.win.addEventListener(type, g.onPointer, { capture: true, passive: false });
	for (const type of TOUCH_TYPES) g.win.addEventListener(type, g.onTouch, { capture: true, passive: false });
	g.listening = true;
}

function removeListeners(g: Gate): void {
	for (const type of POINTER_TYPES) g.win.removeEventListener(type, g.onPointer, { capture: true });
	for (const type of TOUCH_TYPES) g.win.removeEventListener(type, g.onTouch, { capture: true });
	g.listening = false;
	g.pointers.clear();
	g.touches.clear();
}

function removeStrips(g: Gate): void {
	g.stopTrack?.();
	g.stopTrack = null;
	for (const el of g.strips.splice(0)) el.remove();
}

/** Hangs the two edge strips on `host` and returns them. */
function hangStrips(host: HTMLElement): HTMLElement[] {
	const out: HTMLElement[] = [];
	for (const side of ["is-left", "is-right"]) {
		const el = host.createDiv({ cls: `handwriting-pen-only-strip ${side}` });
		out.push(el);
		el.setAttribute("aria-hidden", "true");
		el.setCssStyles({ width: `${PEN_ONLY_STRIP_PX}px` });
	}
	return out;
}

/** The screen x where `scroller`'s scrollbar track starts on its right side; null when it has none there, as on a phone or tablet. */
function trackStart(win: Window, scroller: HTMLElement): number | null {
	try {
		const outer = scroller.offsetWidth;
		let border = 0;
		try {
			border = Number.parseFloat(win.getComputedStyle(scroller).borderRightWidth) || 0;
		} catch {
			border = 0;
		}
		const track = outer - scroller.clientLeft - scroller.clientWidth - border;
		if (!(outer > 0) || !Number.isFinite(track) || track < 1) return null;
		const box = scroller.getBoundingClientRect();
		const scale = box.width / outer;
		if (!Number.isFinite(scale) || scale <= 0) return null;
		return box.right - (border + track) * scale;
	} catch {
		return null;
	}
}

/** Sets the right strip clear of the scroller's track, or back to the host's edge with no track; returns how far in it sits. */
function placeRight(win: Window, strips: HTMLElement[], host: HTMLElement, scroller: HTMLElement | null): number {
	let inset = 0;
	try {
		const start = scroller ? trackStart(win, scroller) : null;
		if (start !== null) {
			const gap = host.getBoundingClientRect().right - start;
			if (Number.isFinite(gap) && gap > 0) inset = gap;
		}
		const right = strips[1];
		const want = inset > 0 ? `${inset}px` : "";
		if (right && right.style.right !== want) right.setCssStyles({ right: want });
	} catch {
		inset = 0;
	}
	return inset;
}

/** Places the right strip now and again each time the scroller's box changes, as its track comes or goes; returns the call that ends it. */
function followTrack(win: Window, strips: HTMLElement[], host: HTMLElement, scroller: HTMLElement | null): () => void {
	placeRight(win, strips, host, scroller);
	const Observer = (win as Window & { ResizeObserver?: typeof ResizeObserver }).ResizeObserver;
	if (!scroller || !Observer) return () => {};
	try {
		const watch = new Observer(() => placeRight(win, strips, host, scroller));
		watch.observe(scroller);
		return () => watch.disconnect();
	} catch {
		return () => {};
	}
}

/** Shows the edge strips while pen only is on, the canvas is on and the pen is not off; a strip fault leaves none. */
function syncStrips(g: Gate): void {
	try {
		if (on && g.strip && g.strip.canvasOn() && !g.penOff()) {
			if (g.strips.length > 0) {
				const host = g.strips[0]?.parentElement;
				if (host) placeRight(g.win, g.strips, host, g.scroller);
				return;
			}
			const shown = g.strip.host();
			g.strips.push(...hangStrips(shown));
			g.stopTrack = followTrack(g.win, g.strips, shown, g.scroller);
			return;
		}
	} catch {
		/* no strips, so no strip pan */
	}
	removeStrips(g);
}

/** True when `clientX` lands on a strip as painted: the left one at `host`'s left edge, the right one `inset` in from its right edge. */
function withinStrip(host: HTMLElement, clientX: number, inset: number): boolean {
	const box = host.getBoundingClientRect();
	const left = clientX - box.left;
	const right = box.right - inset - clientX;
	return (Number.isFinite(left) && left >= 0 && left < PEN_ONLY_STRIP_PX) || (Number.isFinite(right) && right >= 0 && right < PEN_ONLY_STRIP_PX);
}

/** True when `clientX` lands on one of the owner's shown edge strips, with the track read afresh. */
function onStrip(owner: object | undefined, clientX: number): boolean {
	const g = owner ? gates.get(owner) : undefined;
	const host = g && g.strips.length > 0 ? g.strips[0]?.parentElement : null;
	if (!g || !host) return false;
	return withinStrip(host, clientX, placeRight(g.win, g.strips, host, g.scroller));
}

/** Adds the window listeners while pen only is on and takes them off while it is off; the strips follow. */
function sync(g: Gate): void {
	if (on && !g.listening) addListeners(g);
	else if (!on && g.listening) removeListeners(g);
	syncStrips(g);
}

function syncAll(): void {
	for (const g of mountedGates) sync(g);
	for (const r of readingGates.values()) syncReading(r);
}

/** Mounts the gate for one note on the scroller's window; it takes no new contact while `penOff` returns true. `strip` hangs its edge strips. */
export function mountPenOnlyGate(owner: object, scroller: HTMLElement, win: Window, penOff: () => boolean, strip?: PenOnlyStripHost): void {
	unmountPenOnlyGate(owner);
	const pointers = new Set<number>();
	const touches = new Set<number>();
	const eat = (ev: Event): void => {
		ev.preventDefault();
		ev.stopPropagation();
	};
	const takes = (target: EventTarget | null): boolean =>
		on && !penOff() && target !== null && scroller.contains(target as Node);
	const strips: HTMLElement[] = [];
	const onNote = (target: EventTarget | null): boolean =>
		target !== null && (scroller.contains(target as Node) || strips.some((el) => el.contains(target as Node)));
	const onPointer = (ev: Event): void => {
		const pe = ev as PointerEvent;
		if (pe.pointerType === "pen") {
			if (onNote(pe.target)) notePen();
			return;
		}
		if (pe.pointerType !== "touch") return;
		if (pe.type === "pointerdown") {
			if (!takes(pe.target)) return;
			pointers.add(pe.pointerId);
			fingerDown(`p${pe.pointerId}`, pointerRadius(pe), pe.isPrimary);
			eat(pe);
			return;
		}
		if (!pointers.has(pe.pointerId)) return;
		if (pe.type === "pointerup" || pe.type === "pointercancel") {
			pointers.delete(pe.pointerId);
			fingerUp(`p${pe.pointerId}`, pe.type === "pointercancel");
		} else {
			fingerMove(`p${pe.pointerId}`, pointerRadius(pe));
		}
		eat(pe);
	};
	const onTouch = (ev: Event): void => {
		const te = ev as TouchEvent;
		const changed = te.changedTouches;
		if (!changed) return;
		let ours = false;
		if (te.type === "touchstart") {
			if (!takes(te.target)) return;
			const first = !te.touches || te.touches.length <= changed.length;
			for (let i = 0; i < changed.length; i++) {
				const t = changed[i];
				const id = t?.identifier;
				if (typeof id !== "number") continue;
				touches.add(id);
				fingerDown(`t${id}`, touchRadius(t), first);
			}
			ours = true;
		} else {
			for (let i = 0; i < changed.length; i++) {
				const t = changed[i];
				const id = t?.identifier;
				if (typeof id !== "number" || !touches.has(id)) continue;
				ours = true;
				if (te.type === "touchmove") fingerMove(`t${id}`, touchRadius(t));
			}
			if (te.type === "touchend" || te.type === "touchcancel") {
				for (let i = 0; i < changed.length; i++) {
					const id = changed[i]?.identifier;
					if (typeof id !== "number") continue;
					touches.delete(id);
					fingerUp(`t${id}`, te.type === "touchcancel");
				}
				// No finger left: drops every held contact.
				if (!te.touches || te.touches.length === 0) {
					touches.clear();
					pointers.clear();
					endGesture();
				}
			}
		}
		if (ours) eat(te);
	};
	const g: Gate = { owner, win, onPointer, onTouch, listening: false, pointers, touches, penOff, strip: strip ?? null, strips, scroller, stopTrack: null };
	gates.set(owner, g);
	mountedGates.add(g);
	sync(g);
}

/** Moves the gate to the window the note is in now. */
export function followPenOnlyGate(owner: object, win: Window): void {
	const g = gates.get(owner);
	if (!g || g.win === win) return;
	if (g.listening) removeListeners(g);
	g.win = win;
	const host = g.strips[0]?.parentElement;
	if (g.stopTrack && host) {
		g.stopTrack();
		g.stopTrack = followTrack(win, g.strips, host, g.scroller);
	}
	sync(g);
}

/** Takes the gate off its window. */
export function unmountPenOnlyGate(owner: object): void {
	const g = gates.get(owner);
	if (!g) return;
	if (g.listening) removeListeners(g);
	removeStrips(g);
	gates.delete(owner);
	mountedGates.delete(g);
}

/** Re-reads one note's canvas and pen state for its edge strips. */
export function refreshPenOnlyGate(owner: object): void {
	const g = gates.get(owner);
	if (g) syncStrips(g);
}

/** Takes every mounted gate off its window, reading view gates too, for the plugin's unload. */
export function unmountAllPenOnlyGates(): void {
	for (const g of [...mountedGates]) unmountPenOnlyGate(g.owner);
	for (const win of [...readingGates.keys()]) unmountPenOnlyReading(win);
	resetStuck();
}

// ---- the stuck notice -----------------------------------------------------------------------------------------------

/** Finger tries that show the notice, and the span they and the pen-free time before them fall in. */
const STUCK_TRIES = 3;
const STUCK_SPAN_MS = 5000;
/** A gesture this long or longer is a resting hand, not a try. */
const TRY_MAX_MS = 1000;
/** How long the notice stays, and how long it stays away after that. */
const STUCK_SHOW_MS = 10000;
const STUCK_REST_MS = 30000;

/** One finger gesture the gates took, from its first down to its last lift. */
interface Gesture {
	start: number;
	contacts: Set<string>;
	palm: boolean;
	cancelled: boolean;
}

let lastPenAt = Number.NEGATIVE_INFINITY;
const tries: Array<{ start: number; end: number }> = [];
let gesture: Gesture | null = null;
let stuck: { notice: Notice; timer: number } | null = null;
/** Closed by a tap: quiet until pen only is turned on again. */
let stuckQuiet = false;
/** Closed by its own timer: quiet until this time. */
let stuckRestUntil = Number.NEGATIVE_INFINITY;

const now = (): number => performance.now();

/** True for a contact of palm size, where the platform's contact sizes can be trusted. */
function palmSized(radius: number): boolean {
	if (typeof navigator !== "undefined" && !palmRadiusTrustworthy(navigator)) return false;
	return Number.isFinite(radius) && radius >= PALM_RADIUS_KEYBOARD_PX;
}

/** A pointer's larger radius: its width and height are diameters. */
const pointerRadius = (pe: PointerEvent): number => Math.max(pe.width || 0, pe.height || 0) / 2;
const touchRadius = (t: Touch | undefined): number => Math.max(t?.radiusX || 0, t?.radiusY || 0);

/** A finger contact a gate took; `first` when no other finger is on the glass, which drops a gesture left open. */
function fingerDown(key: string, radius: number, first: boolean): void {
	const at = now();
	if (gesture && first && at - gesture.start >= TRY_MAX_MS) gesture = null;
	if (!gesture) gesture = { start: at, contacts: new Set(), palm: false, cancelled: false };
	gesture.contacts.add(key);
	if (palmSized(radius)) gesture.palm = true;
}

function fingerMove(key: string, radius: number): void {
	if (gesture?.contacts.has(key) && palmSized(radius)) gesture.palm = true;
}

function fingerUp(key: string, cancelled: boolean): void {
	const g = gesture;
	if (!g?.contacts.delete(key)) return;
	if (cancelled) g.cancelled = true;
	if (g.contacts.size === 0) endGesture();
}

/** The gesture ends; a lift under a second with no palm and no cancel is a try. */
function endGesture(): void {
	const g = gesture;
	gesture = null;
	if (!g) return;
	const end = now();
	if (g.cancelled || g.palm || end - g.start >= TRY_MAX_MS) return;
	countTry(g.start, end);
}

/** Counts a try; the third within the span, with no pen from the span before the first, shows the notice. */
function countTry(start: number, end: number): void {
	tries.push({ start, end });
	if (tries.length > STUCK_TRIES) tries.shift();
	const first = tries[0];
	if (!first || tries.length < STUCK_TRIES || stuck || stuckQuiet || end < stuckRestUntil) return;
	if (end - first.start > STUCK_SPAN_MS) return;
	if (lastPenAt >= first.start - STUCK_SPAN_MS) return;
	tries.length = 0;
	showStuck();
}

/** A pen on or over a note: the tries so far are dropped and the notice closes. */
function notePen(): void {
	lastPenAt = now();
	tries.length = 0;
	if (stuck) closeStuck(null);
}

function showStuck(): void {
	try {
		const notice = new Notice(tl("Handwriting: Pen only mode (touch off) is on. Touch does nothing in notes. Turn it off?"), 0);
		const s = { notice, timer: timerHost().setTimeout(() => closeStuck("timeout"), STUCK_SHOW_MS) };
		stuck = s;
		const button = notice.messageEl.createDiv().createEl("button", { text: tl("Turn off") });
		button.addEventListener("click", () => setPenOnly(false));
		notice.containerEl.addEventListener("click", () => {
			if (stuck === s) closeStuck("tap");
		});
	} catch {
		/* no notice: touch is still eaten as before */
	}
}

/** Closes the notice: a tap keeps it away until pen only is turned on again, its timer for the rest time. */
function closeStuck(how: "tap" | "timeout" | null): void {
	const s = stuck;
	if (!s) return;
	stuck = null;
	timerHost().clearTimeout(s.timer);
	if (how === "tap") stuckQuiet = true;
	else if (how === "timeout") stuckRestUntil = now() + STUCK_REST_MS;
	try {
		s.notice.hide();
	} catch {
		/* already gone */
	}
}

/** Drops the gesture, the tries and the notice. */
function resetStuck(): void {
	closeStuck(null);
	tries.length = 0;
	gesture = null;
}

// ---- reading view ----------------------------------------------------------------------------------------------

/** The class that positions a note's reading view for its edge strips (styles.css). */
export const PEN_ONLY_READING_HOST = "handwriting-pen-only-reading";

/** The note reading view a target sits in, in a workspace tab; null in a hover preview, a canvas card, a PDF or slides. */
export function penOnlyReadingHost(target: EventTarget | null): HTMLElement | null {
	let el = target as HTMLElement | null;
	if (el && !el.classList) el = el.parentElement;
	let host: HTMLElement | null = null;
	let leaf = false;
	for (; el; el = el.parentElement) {
		const cls = el.classList;
		if (!cls) continue;
		if (cls.contains("hover-popover") || cls.contains("canvas-node")) return null;
		if (!host) {
			if (cls.contains("markdown-reading-view")) host = el;
		} else if (!leaf && cls.contains("workspace-leaf-content")) {
			if (el.getAttribute("data-type") !== "markdown") return null;
			leaf = true;
		}
	}
	return leaf ? host : null;
}

/** The reading view's scroller, its preview child. */
function readingScroller(host: HTMLElement): HTMLElement | null {
	for (const child of Array.from(host.children)) if (child.classList.contains("markdown-preview-view")) return child as HTMLElement;
	return null;
}

/** One window's reading view gate: its listeners, the contacts it holds and the strips it hung. */
interface ReadingGate {
	win: Window;
	penOff: () => boolean;
	onPointer: (ev: Event) => void;
	onTouch: (ev: Event) => void;
	listening: boolean;
	/** Finger pointers and touches taken at their down. */
	fingers: Set<number>;
	fingerTouches: Set<number>;
	/** Pens that landed on a strip: the scroller they drag, their last y and their recent moves. */
	pens: Map<number, { scroller: HTMLElement; y: number; samples: VelocitySample[] }>;
	/** The glide running after a fast strip lift, if any. */
	glide: Glide | null;
	/** The pen's touch stream: on a strip (kept from the browser) or off it (left to it). */
	stripPenTouches: Set<number>;
	freePenTouches: Set<number>;
	/** Pen downs in a reading view not yet matched to their touch, for engines that do not tag a pen's touches. */
	penDowns: Map<number, { x: number; y: number }>;
	strips: Map<HTMLElement, HTMLElement[]>;
	/** Per host, the call that ends the watch keeping its right strip clear of the scroller's track. */
	tracks: Map<HTMLElement, () => void>;
}

const readingGates = new Map<Window, ReadingGate>();

/** A strip glide: the scroller, its speed in px/ms, the clock at the last step, where it stands and the frame it waits on. */
interface Glide {
	scroller: HTMLElement;
	v: number;
	t: number;
	at: number;
	frame: number;
	stopWheel: () => void;
}

/** Ends the window's glide where it stands. */
function stopGlide(r: ReadingGate): void {
	const g = r.glide;
	if (!g) return;
	r.glide = null;
	g.stopWheel();
	try {
		if (g.frame) r.win.cancelAnimationFrame(g.frame);
	} catch {
		/* the frame finds the glide gone and does nothing */
	}
}

/** Carries `scroller` on at `v` px/ms after a strip lift, slowing on the canvas glide's curve; it ends at the first scroll end it reaches, or when anything else moves the scroller. */
function startGlide(r: ReadingGate, scroller: HTMLElement, v: number): void {
	stopGlide(r);
	const max = scroller.scrollHeight - scroller.clientHeight;
	if (!Number.isFinite(max) || max <= 0 || typeof r.win.requestAnimationFrame !== "function") return;
	const onWheel = (): void => stopGlide(r);
	const g: Glide = { scroller, v, t: performance.now(), at: scroller.scrollTop, frame: 0, stopWheel: () => r.win.removeEventListener("wheel", onWheel, { capture: true }) };
	const tick = (): void => {
		if (r.glide !== g) return;
		g.frame = 0;
		// Something else moved the scroller: the glide gives way.
		if (Math.abs(scroller.scrollTop - g.at) > 1) {
			stopGlide(r);
			return;
		}
		const end = scroller.scrollHeight - scroller.clientHeight;
		// A hidden or emptied scroller has no room left: the glide ends without a write.
		if (!(end > 0)) {
			stopGlide(r);
			return;
		}
		const now = performance.now();
		const s = flingStep(0, g.v, now - g.t, READING_GLIDE_TAU_MS);
		g.t = now;
		g.v = s.vy;
		const want = g.at + s.dy;
		const at = Math.min(Math.max(want, 0), end);
		scroller.scrollTop = at;
		g.at = at;
		// The glide ends at the scroll end it reaches, or once its speed has run down.
		if (s.done || at !== want) {
			stopGlide(r);
			return;
		}
		g.frame = r.win.requestAnimationFrame(tick);
	};
	r.glide = g;
	r.win.addEventListener("wheel", onWheel, { capture: true, passive: true });
	g.frame = r.win.requestAnimationFrame(tick);
}

function listenReading(r: ReadingGate, add: boolean): void {
	for (const type of POINTER_TYPES) {
		if (add) r.win.addEventListener(type, r.onPointer, { capture: true, passive: false });
		else r.win.removeEventListener(type, r.onPointer, { capture: true });
	}
	for (const type of TOUCH_TYPES) {
		if (add) r.win.addEventListener(type, r.onTouch, { capture: true, passive: false });
		else r.win.removeEventListener(type, r.onTouch, { capture: true });
	}
	r.listening = add;
	if (add) return;
	stopGlide(r);
	r.fingers.clear();
	r.fingerTouches.clear();
	r.pens.clear();
	r.stripPenTouches.clear();
	r.freePenTouches.clear();
	r.penDowns.clear();
}

/** Takes one window's strips off `host`; the host class stays while another window still has strips on it. */
function dropReadingStrips(r: ReadingGate, host: HTMLElement): void {
	if (r.glide && host.contains(r.glide.scroller)) stopGlide(r);
	r.tracks.get(host)?.();
	r.tracks.delete(host);
	for (const el of r.strips.get(host) ?? []) el.remove();
	r.strips.delete(host);
	for (const g of readingGates.values()) if (g.strips.has(host)) return;
	host.classList.remove(PEN_ONLY_READING_HOST);
}

/** Hangs the edge strips on every note reading view in the window while pen only is on and the pen is not off; a fault leaves none. */
function syncReadingStrips(r: ReadingGate): void {
	let hosts: HTMLElement[] = [];
	try {
		if (on && !r.penOff()) {
			const found = Array.from(r.win.document.getElementsByClassName("markdown-reading-view")) as HTMLElement[];
			hosts = found.filter((el) => penOnlyReadingHost(el) === el);
		}
		for (const host of [...r.strips.keys()]) if (!hosts.includes(host)) dropReadingStrips(r, host);
		for (const host of hosts) {
			const shown = r.strips.get(host);
			if (shown) {
				placeRight(r.win, shown, host, readingScroller(host));
				continue;
			}
			host.classList.add(PEN_ONLY_READING_HOST);
			const strips = hangStrips(host);
			r.strips.set(host, strips);
			r.tracks.set(host, followTrack(r.win, strips, host, readingScroller(host)));
		}
	} catch {
		for (const host of [...r.strips.keys()]) dropReadingStrips(r, host);
	}
}

function syncReading(r: ReadingGate): void {
	if (on && !r.listening) listenReading(r, true);
	else if (!on && r.listening) listenReading(r, false);
	syncReadingStrips(r);
}

/** Mounts the reading view gate on one window; a window keeps the gate it has. It takes no new contact while `penOff` returns true. */
export function mountPenOnlyReading(win: Window, penOff: () => boolean): void {
	if (readingGates.has(win)) return;
	const eat = (ev: Event): void => {
		ev.preventDefault();
		ev.stopPropagation();
	};
	const live = (): boolean => on && !penOff();
	/** The scroller a pen at `clientX` drags when it lands on a shown strip of the reading view under `target`. */
	const stripScroller = (target: EventTarget | null, clientX: number): HTMLElement | null => {
		if (!live()) return null;
		const host = penOnlyReadingHost(target);
		const shown = host ? r.strips.get(host) : undefined;
		if (!host || !shown) return null;
		const scroller = readingScroller(host);
		return withinStrip(host, clientX, placeRight(r.win, shown, host, scroller)) ? scroller : null;
	};
	const isPenTouch = (t: Touch): boolean => {
		if ((t as Touch & { touchType?: string }).touchType === "stylus") return true;
		for (const [id, d] of r.penDowns) {
			if (Math.abs(d.x - t.clientX) <= 1 && Math.abs(d.y - t.clientY) <= 1) {
				r.penDowns.delete(id);
				return true;
			}
		}
		return false;
	};
	const onPointer = (ev: Event): void => {
		const pe = ev as PointerEvent;
		// Any new contact stops a glide at once.
		if (pe.type === "pointerdown") stopGlide(r);
		if (pe.pointerType === "touch") {
			if (pe.type === "pointerdown") {
				if (!live() || !penOnlyReadingHost(pe.target)) return;
				r.fingers.add(pe.pointerId);
				fingerDown(`p${pe.pointerId}`, pointerRadius(pe), pe.isPrimary);
				eat(pe);
				return;
			}
			if (!r.fingers.has(pe.pointerId)) return;
			if (pe.type === "pointerup" || pe.type === "pointercancel") {
				r.fingers.delete(pe.pointerId);
				fingerUp(`p${pe.pointerId}`, pe.type === "pointercancel");
			} else {
				fingerMove(`p${pe.pointerId}`, pointerRadius(pe));
			}
			eat(pe);
			return;
		}
		if (pe.pointerType !== "pen") return;
		const onNote = penOnlyReadingHost(pe.target) !== null;
		if (onNote) notePen();
		if (pe.type === "pointerdown") {
			if (onNote && r.penDowns.size < 8) r.penDowns.set(pe.pointerId, { x: pe.clientX, y: pe.clientY });
			const scroller = stripScroller(pe.target, pe.clientX);
			if (!scroller) return;
			r.pens.set(pe.pointerId, { scroller, y: pe.clientY, samples: [{ t: performance.now(), x: 0, y: pe.clientY }] });
			eat(pe);
			return;
		}
		if (pe.type === "pointerup" || pe.type === "pointercancel") r.penDowns.delete(pe.pointerId);
		const held = r.pens.get(pe.pointerId);
		if (!held) return;
		if (pe.type === "pointermove") {
			held.scroller.scrollTop += held.y - pe.clientY;
			held.y = pe.clientY;
			const now = performance.now();
			held.samples.push({ t: now, x: 0, y: pe.clientY });
			while (held.samples.length > 2 && now - (held.samples[0]?.t ?? now) > FLING_VELOCITY_WINDOW_MS) held.samples.shift();
		} else {
			r.pens.delete(pe.pointerId);
			// A fast lift carries the scroll on at the pen's own speed; a slow one leaves it where it is.
			const v = pe.type === "pointerup" ? releaseVelocity(held.samples, performance.now()) : null;
			if (v) startGlide(r, held.scroller, -v.vy);
		}
		eat(pe);
	};
	const onTouch = (ev: Event): void => {
		const te = ev as TouchEvent;
		const changed = te.changedTouches;
		if (te.type === "touchstart") stopGlide(r);
		if (!changed) return;
		let ours = false;
		let freePen = false;
		const first = !te.touches || te.touches.length <= changed.length;
		for (let i = 0; i < changed.length; i++) {
			const t = changed[i];
			if (!t || typeof t.identifier !== "number") continue;
			const id = t.identifier;
			if (te.type === "touchstart") {
				const target = t.target ?? te.target;
				if (isPenTouch(t)) {
					if (stripScroller(target, t.clientX)) {
						r.stripPenTouches.add(id);
						ours = true;
					} else {
						r.freePenTouches.add(id);
						freePen = true;
					}
				} else if (live() && penOnlyReadingHost(target)) {
					r.fingerTouches.add(id);
					fingerDown(`t${id}`, touchRadius(t), first);
					ours = true;
				}
			} else if (r.fingerTouches.has(id) || r.stripPenTouches.has(id)) {
				ours = true;
				if (te.type === "touchmove" && r.fingerTouches.has(id)) fingerMove(`t${id}`, touchRadius(t));
			} else if (r.freePenTouches.has(id)) {
				freePen = true;
			}
		}
		if (te.type === "touchend" || te.type === "touchcancel") {
			for (let i = 0; i < changed.length; i++) {
				const id = changed[i]?.identifier;
				if (typeof id !== "number") continue;
				r.fingerTouches.delete(id);
				r.stripPenTouches.delete(id);
				r.freePenTouches.delete(id);
				fingerUp(`t${id}`, te.type === "touchcancel");
			}
			// No contact left: drops every held touch and finger.
			if (!te.touches || te.touches.length === 0) {
				r.fingerTouches.clear();
				r.stripPenTouches.clear();
				r.freePenTouches.clear();
				r.fingers.clear();
				r.penDowns.clear();
				endGesture();
			}
		}
		// A free pen in the event leaves the whole event to the browser.
		if (ours && !freePen) eat(te);
	};
	const r: ReadingGate = {
		win,
		penOff,
		onPointer,
		onTouch,
		listening: false,
		fingers: new Set(),
		fingerTouches: new Set(),
		pens: new Map(),
		stripPenTouches: new Set(),
		freePenTouches: new Set(),
		penDowns: new Map(),
		strips: new Map(),
		tracks: new Map(),
		glide: null,
	};
	readingGates.set(win, r);
	syncReading(r);
}

/** Takes the reading view gate and its strips off one window. */
export function unmountPenOnlyReading(win: Window): void {
	const r = readingGates.get(win);
	if (!r) return;
	if (r.listening) listenReading(r, false);
	stopGlide(r);
	for (const host of [...r.strips.keys()]) dropReadingStrips(r, host);
	readingGates.delete(win);
}

/** Re-reads every window's note reading views and the pen state for their edge strips. */
export function refreshPenOnlyReading(): void {
	for (const r of readingGates.values()) syncReadingStrips(r);
}

/** The workspace hooks the reading view gate follows; each subscription is taken off at unload. */
export interface PenOnlyReadingHooks {
	onWindowOpen(cb: (win: Window) => void): void;
	onWindowClose(cb: (win: Window) => void): void;
	onLayoutChange(cb: () => void): void;
	/** The windows that hold a leaf now. */
	leafWindows(): Window[];
}

/** Gates the main window now, each pop-out as it opens, and re-reads every window's reading views after a layout change. */
export function wirePenOnlyReading(main: Window, penOff: () => boolean, hooks: PenOnlyReadingHooks): void {
	const follow = (): void => {
		for (const w of hooks.leafWindows()) if (!w.closed) mountPenOnlyReading(w, penOff);
		refreshPenOnlyReading();
	};
	mountPenOnlyReading(main, penOff);
	hooks.onWindowOpen((win) => mountPenOnlyReading(win, penOff));
	hooks.onWindowClose((win) => unmountPenOnlyReading(win));
	hooks.onLayoutChange(follow);
	follow();
}
