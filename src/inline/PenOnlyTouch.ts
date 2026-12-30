import { Notice } from "obsidian";
import { tl } from "../i18n/tl";
import { FLING_VELOCITY_WINDOW_MS, flingStep, releaseVelocity, type VelocitySample } from "../input/Fling";
import { palmRadiusTrustworthy } from "../input/PalmShield";
import { TAP_MAX_MOVE_PX, TAP_MAX_MS } from "../input/PointerRouter";
import { timerHost } from "../util/RuntimeScheduler";
import { contentOrigin } from "./ContentOrigin";
import { PALM_RADIUS_KEYBOARD_PX } from "./StylusTouch";

export const PEN_ONLY_KEY = "handwriting-device-pen-only";

export interface PenOnlyStore {
	load(key: string): unknown;
	save(key: string, value: string): void;
}

let store: PenOnlyStore | null = null;
let on = false;
let changed: (() => void) | null = null;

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

export function penOnlyEnabled(): boolean {
	return on;
}

export function setPenOnly(next: boolean): void {
	if (next && !on) {
		stuckShown = false;
		lastPenAt = now();
	}
	if (!next) resetStuck();
	on = next;
	syncAll();
	try {
		store?.save(PEN_ONLY_KEY, next ? "true" : "false");
	} catch {
		/* empty */
	}
	changed?.();
}

export function onPenOnlyChange(fn: (() => void) | null): void {
	changed = fn;
}

export function togglePenOnly(): boolean {
	setPenOnly(!on);
	return on;
}

export function resetPenOnlyForTest(): void {
	store = null;
	on = false;
	changed = null;
	resetStuck();
	lastPenAt = Number.NEGATIVE_INFINITY;
	stuckShown = false;
	syncAll();
}

export const PEN_ONLY_STRIP_PX = 48;

const READING_GLIDE_TAU_MS = 200;

export interface PenOnlyStripHost {
	host: () => HTMLElement;
	canvasOn: () => boolean;
	column?: () => { left: number; right: number } | null;
}

export function textLinesBox(content: HTMLElement): { left: number; right: number } {
	return (contentOrigin(content).line ?? content).getBoundingClientRect();
}

function besideColumn(column: () => { left: number; right: number } | null, clientX: number): boolean {
	const box = column();
	if (!box || !Number.isFinite(box.left) || !Number.isFinite(box.right) || box.right <= box.left) return false;
	return clientX < box.left || clientX > box.right;
}

export function penOnlyMarginPan(
	canvasOn: boolean,
	pointerType: string,
	clientX: number,
	column: () => { left: number; right: number } | null,
	owner?: object
): boolean {
	if (on && canvasOn && pointerType === "pen") return onStrip(owner, clientX);
	if (!on || canvasOn || pointerType !== "pen") return false;
	return besideColumn(column, clientX);
}

const POINTER_TYPES = ["pointerdown", "pointermove", "pointerup", "pointercancel"];
const TOUCH_TYPES = ["touchstart", "touchmove", "touchend", "touchcancel"];
const HOLD_TYPES = ["contextmenu", "selectstart"];
const passedLifts = new WeakSet<Event>();
export const PEN_ONLY_HOLD_TAIL_MS = 350;

function deviceMenu(ev: Event): boolean {
	const type = (ev as { pointerType?: unknown }).pointerType;
	return type === "mouse" || type === "pen";
}

export function penOnlyPassedLift(ev: Event): boolean {
	return passedLifts.has(ev);
}

export function penOnlyPassing(owner: object): boolean {
	const g = gates.get(owner);
	return g !== undefined && (g.passPointers.size > 0 || g.passTouches.size > 0);
}

interface Gate {
	owner: object;
	win: Window;
	onPointer: (ev: Event) => void;
	onTouch: (ev: Event) => void;
	onHold: (ev: Event) => void;
	listening: boolean;
	pointers: Set<number>;
	touches: Set<number>;
	passPointers: Set<number>;
	passTouches: Set<number>;
	liftsDue: Map<number, "passed" | "eaten">;
	penOff: () => boolean;
	strip: PenOnlyStripHost | null;
	strips: HTMLElement[];
	scroller: HTMLElement;
	stopTrack: (() => void) | null;
}

const gates = new WeakMap<object, Gate>();
const mountedGates = new Set<Gate>();

function addListeners(g: Gate): void {
	for (const type of POINTER_TYPES) g.win.addEventListener(type, g.onPointer, { capture: true, passive: false });
	for (const type of TOUCH_TYPES) g.win.addEventListener(type, g.onTouch, { capture: true, passive: false });
	for (const type of HOLD_TYPES) g.win.addEventListener(type, g.onHold, { capture: true, passive: false });
	g.listening = true;
}

function removeListeners(g: Gate): void {
	for (const type of POINTER_TYPES) g.win.removeEventListener(type, g.onPointer, { capture: true });
	for (const type of TOUCH_TYPES) g.win.removeEventListener(type, g.onTouch, { capture: true });
	for (const type of HOLD_TYPES) g.win.removeEventListener(type, g.onHold, { capture: true });
	g.listening = false;
	g.pointers.clear();
	g.touches.clear();
	g.passPointers.clear();
	g.passTouches.clear();
	g.liftsDue.clear();
}

function removeStrips(g: Gate): void {
	g.stopTrack?.();
	g.stopTrack = null;
	for (const el of g.strips.splice(0)) el.remove();
}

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
		/* empty */
	}
	removeStrips(g);
}

function withinStrip(host: HTMLElement, clientX: number, inset: number): boolean {
	const box = host.getBoundingClientRect();
	const left = clientX - box.left;
	const right = box.right - inset - clientX;
	return (Number.isFinite(left) && left >= 0 && left < PEN_ONLY_STRIP_PX) || (Number.isFinite(right) && right >= 0 && right < PEN_ONLY_STRIP_PX);
}

function onStrip(owner: object | undefined, clientX: number): boolean {
	const g = owner ? gates.get(owner) : undefined;
	const host = g && g.strips.length > 0 ? g.strips[0]?.parentElement : null;
	if (!g || !host) return false;
	return withinStrip(host, clientX, placeRight(g.win, g.strips, host, g.scroller));
}

function sync(g: Gate): void {
	if (on && !g.listening) addListeners(g);
	else if (!on && g.listening) removeListeners(g);
	syncStrips(g);
}

function syncAll(): void {
	for (const g of mountedGates) sync(g);
	for (const r of readingGates.values()) syncReading(r);
}

export interface PenOnlyTap {
	held(): boolean;
	act(target: EventTarget | null, x: number, y: number): boolean;
}

export function mountPenOnlyGate(
	owner: object,
	scroller: HTMLElement,
	win: Window,
	penOff: () => boolean,
	strip?: PenOnlyStripHost,
	penNear: () => boolean = () => false,
	skip?: (target: EventTarget | null) => boolean,
	tap?: PenOnlyTap
): void {
	unmountPenOnlyGate(owner);
	const pointers = new Set<number>();
	const touches = new Set<number>();
	const passPointers = new Set<number>();
	const passTouches = new Set<number>();
	const liftsDue = new Map<number, "passed" | "eaten">();
	let tailUntil = Number.NEGATIVE_INFINITY;
	const liftTail = (): void => {
		tailUntil = performance.now() + PEN_ONLY_HOLD_TAIL_MS;
	};
	const penDowns = new Map<number, { x: number; y: number }>();
	const eat = (ev: Event): void => {
		ev.preventDefault();
		ev.stopPropagation();
	};
	const takes = (target: EventTarget | null): boolean =>
		on && !penOff() && target !== null && scroller.contains(target as Node) && !skip?.(target);
	const strips: HTMLElement[] = [];
	const onNote = (target: EventTarget | null): boolean =>
		target !== null && (scroller.contains(target as Node) || strips.some((el) => el.contains(target as Node)));
	const palms = new Set<string>();
	const passing = (): boolean => (passPointers.size > 0 || passTouches.size > 0) && palms.size === 0 && !penNear();
	const noFinger = (): boolean => pointers.size === 0 && touches.size === 0 && passPointers.size === 0 && passTouches.size === 0;
	const panZone = (clientX: number): boolean => {
		if (!strip || !Number.isFinite(clientX)) return false;
		try {
			if (strip.canvasOn()) return onStrip(owner, clientX);
			return strip.column !== undefined && besideColumn(strip.column, clientX);
		} catch {
			return false;
		}
	};
	const penTouch = (t: Touch): boolean => {
		if ((t as Touch & { touchType?: string }).touchType === "stylus") return true;
		for (const [id, d] of penDowns) {
			if (Math.abs(d.x - t.clientX) <= 1 && Math.abs(d.y - t.clientY) <= 1) {
				penDowns.delete(id);
				return true;
			}
		}
		return false;
	};
	const tapFrom = (target: EventTarget | null, at: ClientPoint | undefined): TapStart | null =>
		tap && at && !tap.held() ? { by: tap, target, x: at.clientX, y: at.clientY } : null;
	const notAlone = (): void => {
		if (tap && gesture?.tap?.by === tap) gesture.tap = null;
	};
	const onPointer = (ev: Event): void => {
		const pe = ev as PointerEvent;
		if (pe.pointerType === "pen") {
			if (onNote(pe.target)) {
				notePen();
				if (pe.type === "pointerdown" && penDowns.size < 8) penDowns.set(pe.pointerId, { x: pe.clientX, y: pe.clientY });
			}
			if (pe.type === "pointerup" || pe.type === "pointercancel") penDowns.delete(pe.pointerId);
			return;
		}
		if (pe.pointerType !== "touch") return;
		if (pe.type === "pointerdown") {
			liftsDue.clear();
			if (!takes(pe.target)) return notAlone();
			if (noFinger()) palms.clear();
			const palm = palmSized(pointerRadius(pe));
			if (palm) palms.add(`p${pe.pointerId}`);
			if (!palm && (passing() || (noFinger() && panZone(pe.clientX)))) {
				passPointers.add(pe.pointerId);
				return;
			}
			pointers.add(pe.pointerId);
			fingerDown(`p${pe.pointerId}`, pointerRadius(pe), pe.isPrimary, tapFrom(pe.target, pe));
			eat(pe);
			return;
		}
		if (passPointers.has(pe.pointerId)) {
			if (pe.type === "pointerup" || pe.type === "pointercancel") {
				passPointers.delete(pe.pointerId);
				palms.delete(`p${pe.pointerId}`);
				if (pe.type === "pointerup") {
					passedLifts.add(pe);
					liftTail();
				}
			} else if (palmSized(pointerRadius(pe))) palms.add(`p${pe.pointerId}`);
			return;
		}
		if (!pointers.has(pe.pointerId)) {
			if (pe.type !== "pointerup" && pe.type !== "pointercancel") return;
			const due = liftsDue.get(pe.pointerId);
			liftsDue.delete(pe.pointerId);
			if (due === "passed" && pe.type === "pointerup") passedLifts.add(pe);
			else if (due === "eaten") eat(pe);
			return;
		}
		if (pe.type === "pointerup" || pe.type === "pointercancel") {
			pointers.delete(pe.pointerId);
			palms.delete(`p${pe.pointerId}`);
			fingerUp(`p${pe.pointerId}`, pe.type === "pointercancel", pe);
		} else {
			fingerMove(`p${pe.pointerId}`, pointerRadius(pe), pe);
		}
		eat(pe);
	};
	const onTouch = (ev: Event): void => {
		const te = ev as TouchEvent;
		const changed = te.changedTouches;
		if (!changed) return;
		let ours = false;
		let passedEnd = false;
		if (te.type === "touchstart") {
			liftsDue.clear();
			if (!takes(te.target)) return notAlone();
			const first = !te.touches || te.touches.length <= changed.length;
			for (let i = 0; i < changed.length; i++) {
				const t = changed[i];
				const id = t?.identifier;
				if (typeof id !== "number") continue;
				if (noFinger()) palms.clear();
				const palm = palmSized(touchRadius(t));
				if (palm) palms.add(`t${id}`);
				if (t && !penTouch(t) && !palm && (passing() || (noFinger() && panZone(t.clientX)))) {
					passTouches.add(id);
					continue;
				}
				touches.add(id);
				fingerDown(`t${id}`, touchRadius(t), first, tapFrom(te.target, t));
				ours = true;
			}
		} else {
			for (let i = 0; i < changed.length; i++) {
				const t = changed[i];
				const id = t?.identifier;
				if (typeof id !== "number") continue;
				if (passTouches.has(id)) {
					if (te.type === "touchend") {
						passedEnd = true;
						liftTail();
					} else if (te.type === "touchmove" && palmSized(touchRadius(t))) palms.add(`t${id}`);
					continue;
				}
				if (!touches.has(id)) continue;
				ours = true;
				if (te.type === "touchmove") fingerMove(`t${id}`, touchRadius(t), t);
			}
			if (te.type === "touchend" || te.type === "touchcancel") {
				for (let i = 0; i < changed.length; i++) {
					const id = changed[i]?.identifier;
					if (typeof id !== "number") continue;
					touches.delete(id);
					passTouches.delete(id);
					palms.delete(`t${id}`);
					fingerUp(`t${id}`, te.type === "touchcancel", changed[i]);
				}
				if (!te.touches || te.touches.length === 0) {
					for (const id of pointers) liftsDue.set(id, "eaten");
					for (const id of passPointers) liftsDue.set(id, "passed");
					touches.clear();
					pointers.clear();
					passTouches.clear();
					passPointers.clear();
					palms.clear();
					penDowns.clear();
					endGesture();
				}
			}
		}
		if (ours) eat(te);
		else if (passedEnd) te.preventDefault();
	};
	const onHold = (ev: Event): void => {
		if (!onNote(ev.target)) return;
		if (passPointers.size > 0 || passTouches.size > 0 || (performance.now() < tailUntil && !deviceMenu(ev))) eat(ev);
	};
	const g: Gate = {
		owner,
		win,
		onPointer,
		onTouch,
		onHold,
		listening: false,
		pointers,
		touches,
		passPointers,
		passTouches,
		liftsDue,
		penOff,
		strip: strip ?? null,
		strips,
		scroller,
		stopTrack: null,
	};
	gates.set(owner, g);
	mountedGates.add(g);
	sync(g);
}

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

export function unmountPenOnlyGate(owner: object): void {
	const g = gates.get(owner);
	if (!g) return;
	if (g.listening) removeListeners(g);
	removeStrips(g);
	gates.delete(owner);
	mountedGates.delete(g);
}

export function refreshPenOnlyGate(owner: object): void {
	const g = gates.get(owner);
	if (g) syncStrips(g);
}

export function unmountAllPenOnlyGates(): void {
	for (const g of [...mountedGates]) unmountPenOnlyGate(g.owner);
	for (const win of [...readingGates.keys()]) unmountPenOnlyReading(win);
	resetStuck();
}

const STUCK_TRIES = 3;
const STUCK_SPAN_MS = 5000;
const TRY_MAX_MS = 1000;
const STUCK_SHOW_MS = 10000;

type ClientPoint = Pick<Touch, "clientX" | "clientY">;

interface TapStart {
	by: PenOnlyTap;
	target: EventTarget | null;
	x: number;
	y: number;
}

interface Gesture {
	start: number;
	contacts: Set<string>;
	palm: boolean;
	cancelled: boolean;
	tap: TapStart | null;
}

let lastPenAt = Number.NEGATIVE_INFINITY;
const tries: Array<{ start: number; end: number }> = [];
let gesture: Gesture | null = null;
let stuck: { notice: Notice; timer: number } | null = null;
let stuckShown = false;

const now = (): number => performance.now();

function palmSized(radius: number): boolean {
	if (typeof navigator !== "undefined" && !palmRadiusTrustworthy(navigator)) return false;
	return Number.isFinite(radius) && radius >= PALM_RADIUS_KEYBOARD_PX;
}

const pointerRadius = (pe: PointerEvent): number => Math.max(pe.width || 0, pe.height || 0) / 2;
const touchRadius = (t: Touch | undefined): number => Math.max(t?.radiusX || 0, t?.radiusY || 0);

function fingerDown(key: string, radius: number, first: boolean, tap: TapStart | null = null): void {
	const at = now();
	if (gesture && first && at - gesture.start >= TRY_MAX_MS) gesture = null;
	if (!gesture) gesture = { start: at, contacts: new Set(), palm: false, cancelled: false, tap };
	if (!first) gesture.tap = null;
	gesture.contacts.add(key);
	if (palmSized(radius)) gesture.palm = true;
}

function fingerMove(key: string, radius: number, at?: ClientPoint): void {
	if (gesture?.contacts.has(key) && palmSized(radius)) gesture.palm = true;
	keepStill(at);
}

function keepStill(at?: ClientPoint): void {
	const t = gesture?.tap;
	if (gesture && t && at && !(Math.hypot(at.clientX - t.x, at.clientY - t.y) <= TAP_MAX_MOVE_PX)) gesture.tap = null;
}

function fingerUp(key: string, cancelled: boolean, at?: ClientPoint): void {
	keepStill(at);
	const g = gesture;
	if (!g?.contacts.delete(key)) return;
	if (cancelled) g.cancelled = true;
	if (g.contacts.size === 0) endGesture();
}

function endGesture(): void {
	const g = gesture;
	gesture = null;
	if (!g) return;
	const end = now();
	if (g.cancelled || g.palm || end - g.start >= TRY_MAX_MS || tapped(g, end)) return;
	countTry(g.start, end);
}

function tapped({ start, tap }: Gesture, end: number): boolean {
	if (!tap || end - start > TAP_MAX_MS || lastPenAt >= start) return false;
	try {
		return !tap.by.held() && tap.by.act(tap.target, tap.x, tap.y);
	} catch (err) {
		console.error("[handwriting] a finger's tap with Pen only on failed", err);
		return false;
	}
}

function countTry(start: number, end: number): void {
	tries.push({ start, end });
	if (tries.length > STUCK_TRIES) tries.shift();
	const first = tries[0];
	if (!first || tries.length < STUCK_TRIES || stuckShown) return;
	if (end - first.start > STUCK_SPAN_MS) return;
	if (lastPenAt >= first.start - STUCK_SPAN_MS) return;
	tries.length = 0;
	showStuck();
}

function notePen(): void {
	lastPenAt = now();
	tries.length = 0;
	closeStuck();
}

function showStuck(): void {
	try {
		const notice = new Notice(tl("Pen only mode is on. Touch is blocked."), 0);
		stuckShown = true;
		const s = { notice, timer: timerHost().setTimeout(closeStuck, STUCK_SHOW_MS) };
		stuck = s;
		const button = notice.messageEl.createDiv({ cls: "handwriting-pen-only-off" }).createEl("button", { text: tl("Turn off") });
		button.addEventListener("click", () => setPenOnly(false));
		notice.containerEl.addEventListener("click", () => {
			if (stuck === s) closeStuck();
		});
	} catch {
		/* empty */
	}
}

function closeStuck(): void {
	const s = stuck;
	if (!s) return;
	stuck = null;
	timerHost().clearTimeout(s.timer);
	try {
		s.notice.hide();
	} catch {
		/* empty */
	}
}

function resetStuck(): void {
	closeStuck();
	tries.length = 0;
	gesture = null;
}

export const PEN_ONLY_READING_HOST = "handwriting-pen-only-reading";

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

function readingScroller(host: HTMLElement): HTMLElement | null {
	for (const child of Array.from(host.children)) if (child.classList.contains("markdown-preview-view")) return child as HTMLElement;
	return null;
}

interface ReadingGate {
	win: Window;
	penOff: () => boolean;
	onPointer: (ev: Event) => void;
	onTouch: (ev: Event) => void;
	onHold: (ev: Event) => void;
	listening: boolean;
	fingers: Set<number>;
	fingerTouches: Set<number>;
	liftsDue: Set<number>;
	passFingers: Set<number>;
	passTouches: Set<number>;
	pens: Map<number, { scroller: HTMLElement; y: number; samples: VelocitySample[] }>;
	glide: Glide | null;
	stripPenTouches: Set<number>;
	freePenTouches: Set<number>;
	penDowns: Map<number, { x: number; y: number }>;
	strips: Map<HTMLElement, HTMLElement[]>;
	tracks: Map<HTMLElement, () => void>;
}

const readingGates = new Map<Window, ReadingGate>();

interface Glide {
	scroller: HTMLElement;
	v: number;
	t: number;
	at: number;
	frame: number;
	stopWheel: () => void;
}

function stopGlide(r: ReadingGate): void {
	const g = r.glide;
	if (!g) return;
	r.glide = null;
	g.stopWheel();
	try {
		if (g.frame) r.win.cancelAnimationFrame(g.frame);
	} catch {
		/* empty */
	}
}

function startGlide(r: ReadingGate, scroller: HTMLElement, v: number): void {
	stopGlide(r);
	const max = scroller.scrollHeight - scroller.clientHeight;
	if (!Number.isFinite(max) || max <= 0 || typeof r.win.requestAnimationFrame !== "function") return;
	const onWheel = (): void => stopGlide(r);
	const g: Glide = { scroller, v, t: performance.now(), at: scroller.scrollTop, frame: 0, stopWheel: () => r.win.removeEventListener("wheel", onWheel, { capture: true }) };
	const tick = (): void => {
		if (r.glide !== g) return;
		g.frame = 0;
		if (Math.abs(scroller.scrollTop - g.at) > 1) {
			stopGlide(r);
			return;
		}
		const end = scroller.scrollHeight - scroller.clientHeight;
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
	for (const type of HOLD_TYPES) {
		if (add) r.win.addEventListener(type, r.onHold, { capture: true, passive: false });
		else r.win.removeEventListener(type, r.onHold, { capture: true });
	}
	r.listening = add;
	if (add) return;
	stopGlide(r);
	r.fingers.clear();
	r.fingerTouches.clear();
	r.liftsDue.clear();
	r.passFingers.clear();
	r.passTouches.clear();
	r.pens.clear();
	r.stripPenTouches.clear();
	r.freePenTouches.clear();
	r.penDowns.clear();
}

function dropReadingStrips(r: ReadingGate, host: HTMLElement): void {
	if (r.glide && host.contains(r.glide.scroller)) stopGlide(r);
	r.tracks.get(host)?.();
	r.tracks.delete(host);
	for (const el of r.strips.get(host) ?? []) el.remove();
	r.strips.delete(host);
	for (const g of readingGates.values()) if (g.strips.has(host)) return;
	host.classList.remove(PEN_ONLY_READING_HOST);
}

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

export function mountPenOnlyReading(win: Window, penOff: () => boolean): void {
	if (readingGates.has(win)) return;
	const eat = (ev: Event): void => {
		ev.preventDefault();
		ev.stopPropagation();
	};
	const live = (): boolean => on && !penOff();
	const stripScroller = (target: EventTarget | null, clientX: number): HTMLElement | null => {
		if (!live()) return null;
		const host = penOnlyReadingHost(target);
		const shown = host ? r.strips.get(host) : undefined;
		if (!host || !shown) return null;
		const scroller = readingScroller(host);
		return withinStrip(host, clientX, placeRight(r.win, shown, host, scroller)) ? scroller : null;
	};
	const palms = new Set<string>();
	const passing = (): boolean => (r.passFingers.size > 0 || r.passTouches.size > 0) && palms.size === 0;
	let tailUntil = Number.NEGATIVE_INFINITY;
	const liftTail = (): void => {
		tailUntil = performance.now() + PEN_ONLY_HOLD_TAIL_MS;
	};
	const noFinger = (): boolean => r.fingers.size === 0 && r.fingerTouches.size === 0 && r.passFingers.size === 0 && r.passTouches.size === 0;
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
		if (pe.type === "pointerdown") stopGlide(r);
		if (pe.pointerType === "touch") {
			if (pe.type === "pointerdown") {
				r.liftsDue.clear();
				if (!live() || !penOnlyReadingHost(pe.target)) return;
				if (noFinger()) palms.clear();
				const palm = palmSized(pointerRadius(pe));
				if (palm) palms.add(`p${pe.pointerId}`);
				if (!palm && (passing() || (noFinger() && stripScroller(pe.target, pe.clientX)))) {
					r.passFingers.add(pe.pointerId);
					return;
				}
				r.fingers.add(pe.pointerId);
				fingerDown(`p${pe.pointerId}`, pointerRadius(pe), pe.isPrimary);
				eat(pe);
				return;
			}
			if (r.passFingers.has(pe.pointerId)) {
				if (pe.type === "pointerup" || pe.type === "pointercancel") {
					r.passFingers.delete(pe.pointerId);
					palms.delete(`p${pe.pointerId}`);
					if (pe.type === "pointerup") liftTail();
				} else if (palmSized(pointerRadius(pe))) palms.add(`p${pe.pointerId}`);
				return;
			}
			if (!r.fingers.has(pe.pointerId)) {
				if ((pe.type === "pointerup" || pe.type === "pointercancel") && r.liftsDue.delete(pe.pointerId)) eat(pe);
				return;
			}
			if (pe.type === "pointerup" || pe.type === "pointercancel") {
				r.fingers.delete(pe.pointerId);
				palms.delete(`p${pe.pointerId}`);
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
			const v = pe.type === "pointerup" ? releaseVelocity(held.samples, performance.now()) : null;
			if (v) startGlide(r, held.scroller, -v.vy);
		}
		eat(pe);
	};
	const onTouch = (ev: Event): void => {
		const te = ev as TouchEvent;
		const changed = te.changedTouches;
		if (te.type === "touchstart") {
			stopGlide(r);
			r.liftsDue.clear();
		}
		if (!changed) return;
		let ours = false;
		let freePen = false;
		let passedEnd = false;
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
					if (noFinger()) palms.clear();
					const palm = palmSized(touchRadius(t));
					if (palm) palms.add(`t${id}`);
					if (!palm && (passing() || (noFinger() && stripScroller(target, t.clientX)))) {
						r.passTouches.add(id);
					} else {
						r.fingerTouches.add(id);
						fingerDown(`t${id}`, touchRadius(t), first);
						ours = true;
					}
				}
			} else if (r.passTouches.has(id)) {
				if (te.type === "touchend") {
					passedEnd = true;
					liftTail();
				} else if (te.type === "touchmove" && palmSized(touchRadius(t))) palms.add(`t${id}`);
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
				r.passTouches.delete(id);
				r.stripPenTouches.delete(id);
				r.freePenTouches.delete(id);
				palms.delete(`t${id}`);
				fingerUp(`t${id}`, te.type === "touchcancel", changed[i]);
			}
			if (!te.touches || te.touches.length === 0) {
				for (const id of r.fingers) r.liftsDue.add(id);
				palms.clear();
				r.fingerTouches.clear();
				r.passTouches.clear();
				r.stripPenTouches.clear();
				r.freePenTouches.clear();
				r.fingers.clear();
				r.passFingers.clear();
				r.penDowns.clear();
				endGesture();
			}
		}
		if (ours && !freePen) eat(te);
		else if (passedEnd) te.preventDefault();
	};
	const onHold = (ev: Event): void => {
		if (!penOnlyReadingHost(ev.target)) return;
		if (r.passFingers.size > 0 || r.passTouches.size > 0 || (performance.now() < tailUntil && !deviceMenu(ev))) eat(ev);
	};
	const r: ReadingGate = {
		win,
		penOff,
		onPointer,
		onTouch,
		onHold,
		listening: false,
		fingers: new Set(),
		fingerTouches: new Set(),
		liftsDue: new Set(),
		passFingers: new Set(),
		passTouches: new Set(),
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

export function unmountPenOnlyReading(win: Window): void {
	const r = readingGates.get(win);
	if (!r) return;
	if (r.listening) listenReading(r, false);
	stopGlide(r);
	for (const host of [...r.strips.keys()]) dropReadingStrips(r, host);
	readingGates.delete(win);
}

export function refreshPenOnlyReading(): void {
	for (const r of readingGates.values()) syncReadingStrips(r);
}

export interface PenOnlyReadingHooks {
	onWindowOpen(cb: (win: Window) => void): void;
	onWindowClose(cb: (win: Window) => void): void;
	onLayoutChange(cb: () => void): void;
	leafWindows(): Window[];
}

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
