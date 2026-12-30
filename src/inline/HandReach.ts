import { PALM_RADIUS_KEYBOARD_PX } from "./StylusTouch";
import { PAROLE_WINDOW_MS } from "../input/PalmGate";

export const HAND_REACH_PX = 350;

export type Spot = { x: number; y: number };

export const withinHandReach = (p: Spot, palm: Spot): boolean => Math.hypot(p.x - palm.x, p.y - palm.y) <= HAND_REACH_PX;

export type Contact = Spot & { long: number; short: number };

const THUMB_MAX_RADIUS_PX = 64;
const PEN_AWAY_MS = 3000;
let penSeenAt = Number.NEGATIVE_INFINITY;
export function penSeen(): void {
	penSeenAt = performance.now();
}
export const penAway = (): boolean => performance.now() - penSeenAt >= PEN_AWAY_MS;
export function forgetPenForTest(): void {
	penSeenAt = Number.NEGATIVE_INFINITY;
}
const FLAT_PAIR_TRAVEL_PX = 8;
const FLAT_PAIR_SPREAD_PX = 24;

export function flatPairPinches(was: readonly [Spot, Spot], is: readonly [Contact, Contact], ms: number, away: boolean): boolean {
	const spread = (p: readonly [Spot, Spot]): number => Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y);
	return ms <= PAROLE_WINDOW_MS && (away || !withinHandReach(was[0], was[1])) &&
		is.every((c, i) => c.long <= THUMB_MAX_RADIUS_PX && c.short < PALM_RADIUS_KEYBOARD_PX && Math.hypot(c.x - was[i]!.x, c.y - was[i]!.y) >= FLAT_PAIR_TRAVEL_PX) &&
		Math.abs(spread(is) - spread(was)) >= FLAT_PAIR_SPREAD_PX;
}

type NativeTouch = { identifier: number; clientX: number; clientY: number; radiusX?: number; radiusY?: number };

function nativePalm(t: NativeTouch): boolean {
	const rx = t.radiusX, ry = t.radiusY;
	return typeof rx === "number" && typeof ry === "number" && Number.isFinite(rx) && Number.isFinite(ry) && Math.max(rx, ry) >= PALM_RADIUS_KEYBOARD_PX;
}

const spotOf = (t: NativeTouch): Spot => ({ x: t.clientX, y: t.clientY });

export class NativeHand {
	private readonly palms = new Set<number>();
	private readonly hand = new Set<number>();

	read(type: string, changed: ArrayLike<NativeTouch>, touches: ArrayLike<NativeTouch>): boolean {
		const down = Array.from(touches), moved = Array.from(changed);
		if (type === "touchstart") this.forget(moved);
		for (const t of [...down, ...moved]) {
			if (this.palms.has(t.identifier) || !nativePalm(t)) continue;
			this.palms.add(t.identifier);
			for (const u of down) if (!this.palms.has(u.identifier) && !nativePalm(u) && withinHandReach(spotOf(u), spotOf(t))) this.hand.add(u.identifier);
		}
		if (type === "touchstart") {
			for (const c of moved) {
				if (this.palms.has(c.identifier)) continue;
				if (down.some((p) => p.identifier !== c.identifier && this.palms.has(p.identifier) && withinHandReach(spotOf(c), spotOf(p)))) this.hand.add(c.identifier);
			}
		}
		const eats = moved.length > 0 && moved.every((c) => this.palms.has(c.identifier) || this.hand.has(c.identifier)) && moved.some((c) => this.hand.has(c.identifier));
		if (type === "touchend" || type === "touchcancel") {
			this.forget(moved);
			if (down.length === 0) this.clear();
		}
		return eats;
	}

	pass(type: string, changed: ArrayLike<NativeTouch>): void {
		if (type === "touchstart" || type === "touchend" || type === "touchcancel") this.forget(Array.from(changed));
	}

	private forget(contacts: NativeTouch[]): void {
		for (const c of contacts) {
			this.palms.delete(c.identifier);
			this.hand.delete(c.identifier);
		}
	}

	clear(): void {
		this.palms.clear();
		this.hand.clear();
	}
}
