/**
 * The veto on palm-shaped touches, for surfaces that hand gestures to the
 * browser.
 *
 * The pdf surface passes `touch-action: pinch-zoom` on purpose: the viewer
 * owns two-finger zoom, and taking every touch made the iPad read them as
 * sidebar swipes. The cost arrived later - a hand nudging the glass lands as
 * two contacts, the browser reads them as a pinch, and the document zooms
 * under someone who was reaching for the keyboard (Surface, 2026-08-30). The
 * pen-proximity gate never fires there, because there was
 * no pen anywhere near.
 *
 * So this rejects by SHAPE instead of by proximity. A fingertip reports a
 * contact radius of a few pixels; the heel of a hand reports a slab. Any
 * touch whose radius crosses the threshold is swallowed at capture, before
 * the browser's gesture recognizer or the viewer's own handlers see it -
 * which is the only stage where preventDefault still cancels a native
 * gesture.
 *
 * What this deliberately does NOT do: guess from timing or spread. Two
 * fingertips landing close together and moving apart is a real pinch that
 * merely started small, and a rejector that eats it teaches people the
 * feature is broken. Hardware that reports no radius at all (some drivers
 * report 0 for everything) makes the shield inert rather than trigger-happy:
 * a shield that cannot see palms must not start seeing them everywhere.
 *
 * The classifier is pure and the DOM wiring is thin, so the decision table
 * is testable without synthesizing TouchEvents.
 */

import { PALM_RADIUS_KEYBOARD_PX } from "../inline/StylusTouch";

/**
 * Contact radius, in css px, at and above which a touch is swallowed at
 * capture (before the browser's gesture recognizer or the viewer's own
 * handlers see it).
 *
 * A fingertip on the hardware here reports 2-10px; a palm heel 20-40. The
 * threshold sits well clear of fingers rather than close to palms: a missed
 * palm zooms one document once, a swallowed finger breaks scrolling in a way
 * nobody can diagnose from the outside. That asymmetry - a false swallow
 * here eats a real touch outright, at capture, before anything downstream
 * gets a chance to recover it - is why this number is the aggressive,
 * evidence-backed Boox one. Compare `PALM_RADIUS_KEYBOARD_PX` in
 * `src/inline/StylusTouch.ts`, which is deliberately much higher because
 * its false-positive cost is smaller (a suppressed keyboard pop, not a
 * dropped touch).
 */
export const PALM_RADIUS_SWALLOW_PX = 16;

/** The line on a device whose fingertips read 16 px or more: the keyboard palm line. */
export const PALM_RADIUS_WIDE_DEVICE_PX = PALM_RADIUS_KEYBOARD_PX;

/** Pen-away PDF contacts in a row at 16-39 px that move a device not marked small to the wide line. */
export const WIDE_TOUCHES_TO_RAISE = 4;

/** Pen-away PDF contacts in a row at 16-39 px that move a device marked small to the wide line. */
export const WIDE_TOUCHES_TO_RAISE_MARKED = 24;

/** Pen-away PDF contacts in a row under 16 px that mark this device small: line 16, kept on the device. */
export const NARROW_TOUCHES_TO_MARK = 2;

/** Pen-away PDF contacts in a row under 16 px that move a device on the wide line back to 16, marked small. */
export const NARROW_TOUCHES_TO_LEAVE_WIDE = 6;

/** This device's own store key: "40" = the wide line, "16" = marked small, nothing = not learned yet; never data.json. */
export const PALM_LINE_KEY = "handwriting-device-palm-line";

/** What this device has shown of its fingertips: nothing yet, small ones (the mark), or 16 px and up. */
type DeviceScale = "unlearned" | "small" | "wide";

/** The device-local store seam, wired by the plugin at load; null in tests and before load. */
export interface PalmLineStore {
	load(key: string): unknown;
	save(key: string, value: string): void;
}

let palmLineStore: PalmLineStore | null = null;

export function setPalmLineStore(s: PalmLineStore | null): void {
	palmLineStore = s;
}

/** The stored scale, or null when nothing usable is stored. */
function loadDeviceScale(): DeviceScale | null {
	let v: unknown = null;
	try {
		v = palmLineStore?.load(PALM_LINE_KEY) ?? null;
	} catch {
		return null;
	}
	if (v === String(PALM_RADIUS_WIDE_DEVICE_PX) || v === PALM_RADIUS_WIDE_DEVICE_PX) return "wide";
	if (v === String(PALM_RADIUS_SWALLOW_PX) || v === PALM_RADIUS_SWALLOW_PX) return "small";
	return null;
}

function saveDeviceScale(scale: "small" | "wide"): void {
	try {
		palmLineStore?.save(PALM_LINE_KEY, String(scale === "wide" ? PALM_RADIUS_WIDE_DEVICE_PX : PALM_RADIUS_SWALLOW_PX));
	} catch {
		/* storage denied: this session keeps the line in memory */
	}
}

/** What a shield that learns its line needs from its surface. */
export interface PalmLineSource {
	/** True while a pen is near this surface; those touches meet 16 and teach nothing. */
	penNear: () => boolean;
	/** True for a contact a live pinch holds; on the wide line a move never newly swallows it. */
	pinchHolds?: (identifier: number) => boolean;
}

const NO_HOLD: ReadonlySet<number> = new Set();

/**
 * Whether this platform's contact radii mean what the threshold assumes.
 *
 * The 16px line was calibrated on Windows touch hardware, where a fingertip
 * reports a few pixels. iOS reports the honest contact ellipse - a fingertip
 * lands at 20-40px - so on an iPad EVERY finger read as a palm and the
 * shield swallowed all touch on the pdf scroller: no scroll, no pinch, from
 * the first finger after a stroke (release eve, 2026-08-30). Apple runs its
 * own palm rejection whenever a Pencil is active, so the shield is not just
 * miscalibrated there - it is redundant. It stays off on Apple touch
 * platforms rather than re-tuned for them.
 */
export function isAppleTouchPlatform(nav: {
	userAgent?: string;
	platform?: string;
	maxTouchPoints?: number;
}): boolean {
	const ua = nav.userAgent ?? "";
	return (
		/iPad|iPhone|iPod/.test(ua) ||
		// iPadOS reports itself as MacIntel; the touch points give it away.
		(nav.platform === "MacIntel" && (nav.maxTouchPoints ?? 0) > 1)
	);
}

export function palmRadiusTrustworthy(nav: {
	userAgent?: string;
	platform?: string;
	maxTouchPoints?: number;
}): boolean {
	// Android Chromium reports honest ellipses like iOS does: on a Boox a
	// fingertip meets the 16px line and the shield ate all finger scroll
	// (found in the 1.3.11 review before any Boox user could). The
	// threshold is desktop-calibrated and runs only there.
	if (/Android/i.test(nav.userAgent ?? "")) return false;
	return !isAppleTouchPlatform(nav);
}

/** The slice of Touch this cares about, for tests and for the future. */
export interface TouchLike {
	identifier: number;
	radiusX?: number;
	radiusY?: number;
}

export function isPalmTouch(t: TouchLike, line: number = PALM_RADIUS_SWALLOW_PX): boolean {
	return Math.max(t.radiusX ?? 0, t.radiusY ?? 0) >= line;
}

/**
 * One event's verdict: which new identifiers to start swallowing, and
 * whether this event must be vetoed. An event is vetoed when ANY of its
 * changed touches is a palm or already swallowed - a palm plus a finger is
 * still a hand on the glass, and letting the finger half through hands the
 * browser a one-finger gesture the person never meant.
 * A `held` contact is never newly swallowed; one already swallowed still vetoes.
 */
export function palmVerdict(
	changed: readonly TouchLike[],
	swallowed: ReadonlySet<number>,
	line: number = PALM_RADIUS_SWALLOW_PX,
	held: ReadonlySet<number> = NO_HOLD
): { veto: boolean; begin: number[] } {
	const begin: number[] = [];
	let veto = false;
	for (const t of changed) {
		if (swallowed.has(t.identifier)) {
			veto = true;
		} else if (!held.has(t.identifier) && isPalmTouch(t, line)) {
			begin.push(t.identifier);
			veto = true;
		}
	}
	return { veto, begin };
}

/**
 * The wiring. Capture phase and non-passive, or the veto arrives after the
 * browser has already committed to the gesture. `stopImmediatePropagation`
 * keeps the viewer's own touch handlers - pdf.js implements pinch itself on
 * some platforms - from acting on a contact the shield has claimed.
 */
/**
 * One touch contact as it crossed the shield, for the diagnostics report.
 * `radiusX`/`radiusY` are exactly what the hardware reported (0 if the
 * driver never fills them in - see `palmRadiusTrustworthy`); `swallowed` is
 * this shield's verdict at that instant, not a guess about intent.
 */
export interface RecentContact {
	radiusX: number;
	radiusY: number;
	swallowed: boolean;
}

/**
 * How many contacts the diagnostics ring keeps. Small on purpose: this is
 * read off a tablet screen by a person mid-report, not analysed offline: a
 * couple of the last stroke's worth of touches is enough to answer "does a
 * stabilising side-finger read above or below 16px on THIS hardware" without
 * scrolling.
 */
export const RECENT_CONTACT_CAP = 12;

export class PalmShield {
	private swallowed = new Set<number>();
	private el: HTMLElement | null = null;
	/** Palm contacts rejected since attach, for the diagnostics report. */
	rejected = 0;
	/**
	 * Last `RECENT_CONTACT_CAP` contacts seen, oldest first - the radius the
	 * hardware reported and this shield's verdict, so a hardware question
	 * ("what radius does a resting side-finger report?") can be read off the
	 * bug report instead of guessed at from the swallow count alone.
	 */
	readonly recent: RecentContact[] = [];
	/** Set on a surface that learns its line (the PDF); null keeps the fixed 16 line. */
	private lineSource: PalmLineSource | null = null;
	/** What this device has shown while the pen is away. */
	private scale: DeviceScale = "unlearned";
	/** Pen-away contacts in a row at 16-39 px. */
	private wideRun = 0;
	/** Pen-away contacts in a row under 16 px. */
	private narrowRun = 0;

	/** The line a pen-away touch meets now. */
	get palmLine(): number {
		return this.lineSource && this.scale === "wide" ? PALM_RADIUS_WIDE_DEVICE_PX : PALM_RADIUS_SWALLOW_PX;
	}

	/** The bug report's palm line row: the line and what moves it. */
	describeLine(): string {
		const narrow = PALM_RADIUS_SWALLOW_PX;
		const wide = PALM_RADIUS_WIDE_DEVICE_PX;
		const band = `${narrow}-${wide - 1} px`;
		if (!this.lineSource) return `${narrow} px (fixed)`;
		if (this.scale === "wide")
			return `${wide} px with the pen away (${NARROW_TOUCHES_TO_LEAVE_WIDE} touches in a row under ${narrow} px move it to ${narrow})`;
		if (this.scale === "small")
			return `${narrow} px, small fingertips seen (${WIDE_TOUCHES_TO_RAISE_MARKED} touches in a row at ${band} move it to ${wide})`;
		return `${narrow} px, nothing learned yet (${WIDE_TOUCHES_TO_RAISE} touches in a row at ${band} move it to ${wide})`;
	}

	/** The line this event's touches meet: 16 with a pen near or on a fixed surface. */
	private lineNow(): number {
		if (!this.lineSource || this.lineSource.penNear()) return PALM_RADIUS_SWALLOW_PX;
		return this.palmLine;
	}

	/** Take the stored scale if another pane or session changed it. */
	private syncScale(): void {
		const stored = loadDeviceScale();
		if (stored !== null && stored !== this.scale) {
			this.scale = stored;
			this.wideRun = 0;
			this.narrowRun = 0;
		}
	}

	private setScale(scale: "small" | "wide"): void {
		this.scale = scale;
		this.wideRun = 0;
		this.narrowRun = 0;
		saveDeviceScale(scale);
	}

	/** One pen-away landing teaches: under 16 px in a row mark the device small (2, or 6 on the wide line); 16-39 px in a row move it to 40 (4, or 24 once marked). */
	private teach(t: TouchLike): void {
		const r = Math.max(t.radiusX ?? 0, t.radiusY ?? 0);
		if (!(r > 0) || r >= PALM_RADIUS_WIDE_DEVICE_PX) return;
		if (r < PALM_RADIUS_SWALLOW_PX) {
			this.wideRun = 0;
			this.narrowRun++;
			const mark = this.scale === "wide" ? NARROW_TOUCHES_TO_LEAVE_WIDE : NARROW_TOUCHES_TO_MARK;
			if (this.scale !== "small" && this.narrowRun >= mark) this.setScale("small");
			return;
		}
		this.narrowRun = 0;
		this.wideRun++;
		const need = this.scale === "small" ? WIDE_TOUCHES_TO_RAISE_MARKED : WIDE_TOUCHES_TO_RAISE;
		if (this.scale !== "wide" && this.wideRun >= need) this.setScale("wide");
	}

	/** This move's contacts a live pinch holds, on the wide line only; elsewhere none. */
	private pinchHeld(changed: readonly TouchLike[]): ReadonlySet<number> {
		const holds = this.lineSource?.pinchHolds;
		if (!holds || this.scale !== "wide") return NO_HOLD;
		const held = new Set<number>();
		for (const t of changed) if (holds(t.identifier)) held.add(t.identifier);
		return held;
	}

	/** Whether this contact remains rejected for its current lifetime. */
	hasSwallowedContact(identifier: number): boolean {
		return this.swallowed.has(identifier);
	}

	private record(t: TouchLike, swallowed: boolean): void {
		this.recent.push({ radiusX: t.radiusX ?? 0, radiusY: t.radiusY ?? 0, swallowed });
		if (this.recent.length > RECENT_CONTACT_CAP) this.recent.shift();
	}

	private onStart = (e: TouchEvent): void => {
		const changed = Array.from(e.changedTouches);
		const learning = this.lineSource !== null && !this.lineSource.penNear();
		if (learning) this.syncScale();
		const line = learning ? this.palmLine : PALM_RADIUS_SWALLOW_PX;
		const { veto, begin } = palmVerdict(changed, this.swallowed, line);
		for (const id of begin) this.swallowed.add(id);
		this.rejected += begin.length;
		for (const t of changed) this.record(t, isPalmTouch(t, line) || this.swallowed.has(t.identifier));
		if (learning) for (const t of changed) this.teach(t);
		// PDF only: a palm already down that never reached this shield (eaten earlier at the window) refuses this start too.
		const unseenPalm =
			this.lineSource !== null &&
			Array.from(e.touches).some(
				(t) => !this.swallowed.has(t.identifier) && !changed.some((c) => c.identifier === t.identifier) && isPalmTouch(t, line)
			);
		if (veto || unseenPalm) {
			// A touch the browser will not let be cancelled is only stopped.
			if (e.cancelable) e.preventDefault();
			e.stopImmediatePropagation();
		}
	};

	private onMove = (e: TouchEvent): void => {
		// The same begin logic as the start handler: a palm that lands
		// gently and FLATTENS mid-contact only crosses the threshold on a
		// move, and judging moves by past verdicts alone let it through.
		// Still shape, never timing.
		const changed = Array.from(e.changedTouches);
		const line = this.lineNow();
		const held = this.pinchHeld(changed);
		const { veto, begin } = palmVerdict(changed, this.swallowed, line, held);
		for (const id of begin) this.swallowed.add(id);
		this.rejected += begin.length;
		for (const t of changed)
			this.record(t, (!held.has(t.identifier) && isPalmTouch(t, line)) || this.swallowed.has(t.identifier));
		if (veto) {
			if (e.cancelable) e.preventDefault();
			e.stopImmediatePropagation();
		}
	};

	private onEnd = (e: TouchEvent): void => {
		let held = false;
		for (const t of Array.from(e.changedTouches)) {
			if (this.swallowed.delete(t.identifier)) held = true;
		}
		if (held) {
			if (e.cancelable) e.preventDefault();
			e.stopImmediatePropagation();
		}
	};

	/** `source` makes this shield learn its device's line (the PDF); without it the line stays 16. */
	attach(el: HTMLElement, source: PalmLineSource | null = null): void {
		this.dispose();
		this.el = el;
		this.lineSource = source;
		if (source) this.syncScale();
		const opts = { capture: true, passive: false } as const;
		el.addEventListener("touchstart", this.onStart, opts);
		el.addEventListener("touchmove", this.onMove, opts);
		el.addEventListener("touchend", this.onEnd, opts);
		el.addEventListener("touchcancel", this.onEnd, opts);
	}

	dispose(): void {
		if (!this.el) return;
		const opts = { capture: true } as const;
		this.el.removeEventListener("touchstart", this.onStart, opts);
		this.el.removeEventListener("touchmove", this.onMove, opts);
		this.el.removeEventListener("touchend", this.onEnd, opts);
		this.el.removeEventListener("touchcancel", this.onEnd, opts);
		this.el = null;
		this.swallowed.clear();
		// `recent` is left alone: the diagnostics report is read after the
		// pane closes as often as while it is open, and the last stroke's
		// contacts are the ones worth showing then.
	}
}
