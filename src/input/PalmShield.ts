import { PALM_RADIUS_KEYBOARD_PX } from "../inline/StylusTouch";

export const PALM_RADIUS_SWALLOW_PX = 16;

export const PALM_RADIUS_WIDE_DEVICE_PX = PALM_RADIUS_KEYBOARD_PX;

export const WIDE_TOUCHES_TO_RAISE = 4;

export const WIDE_TOUCHES_TO_RAISE_MARKED = 24;

export const NARROW_TOUCHES_TO_MARK = 2;

export const NARROW_TOUCHES_TO_LEAVE_WIDE = 6;

export const PALM_LINE_KEY = "handwriting-device-palm-line";

type DeviceScale = "unlearned" | "small" | "wide";

export interface PalmLineStore {
	load(key: string): unknown;
	save(key: string, value: string): void;
}

let palmLineStore: PalmLineStore | null = null;

export function setPalmLineStore(s: PalmLineStore | null): void {
	palmLineStore = s;
}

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
		/* empty */
	}
}

export interface PalmLineSource {
	penNear: () => boolean;
	pinchHolds?: (identifier: number) => boolean;
}

const NO_HOLD: ReadonlySet<number> = new Set();

export function isAppleTouchPlatform(nav: {
	userAgent?: string;
	platform?: string;
	maxTouchPoints?: number;
}): boolean {
	const ua = nav.userAgent ?? "";
	return (
		/iPad|iPhone|iPod/.test(ua) ||
		(nav.platform === "MacIntel" && (nav.maxTouchPoints ?? 0) > 1)
	);
}

export function palmRadiusTrustworthy(nav: {
	userAgent?: string;
	platform?: string;
	maxTouchPoints?: number;
}): boolean {
	if (/Android/i.test(nav.userAgent ?? "")) return false;
	return !isAppleTouchPlatform(nav);
}

export interface TouchLike {
	identifier: number;
	radiusX?: number;
	radiusY?: number;
}

export function isPalmTouch(t: TouchLike, line: number = PALM_RADIUS_SWALLOW_PX): boolean {
	return Math.max(t.radiusX ?? 0, t.radiusY ?? 0) >= line;
}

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

export interface RecentContact {
	radiusX: number;
	radiusY: number;
	swallowed: boolean;
}

export const RECENT_CONTACT_CAP = 12;

export class PalmShield {
	private swallowed = new Set<number>();
	private el: HTMLElement | null = null;
	rejected = 0;
	readonly recent: RecentContact[] = [];
	private lineSource: PalmLineSource | null = null;
	private scale: DeviceScale = "unlearned";
	private wideRun = 0;
	private narrowRun = 0;

	get palmLine(): number {
		return this.lineSource && this.scale === "wide" ? PALM_RADIUS_WIDE_DEVICE_PX : PALM_RADIUS_SWALLOW_PX;
	}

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

	private lineNow(): number {
		if (!this.lineSource || this.lineSource.penNear()) return PALM_RADIUS_SWALLOW_PX;
		return this.palmLine;
	}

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

	private pinchHeld(changed: readonly TouchLike[]): ReadonlySet<number> {
		const holds = this.lineSource?.pinchHolds;
		if (!holds || this.scale !== "wide") return NO_HOLD;
		const held = new Set<number>();
		for (const t of changed) if (holds(t.identifier)) held.add(t.identifier);
		return held;
	}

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
		const unseenPalm =
			this.lineSource !== null &&
			Array.from(e.touches).some(
				(t) => !this.swallowed.has(t.identifier) && !changed.some((c) => c.identifier === t.identifier) && isPalmTouch(t, line)
			);
		if (veto || unseenPalm) {
			if (e.cancelable) e.preventDefault();
			e.stopImmediatePropagation();
		}
	};

	private onMove = (e: TouchEvent): void => {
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
	}
}
