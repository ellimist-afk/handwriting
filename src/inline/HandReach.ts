/**
 * The hand on the glass. A touch landing within HAND_REACH_PX of a palm-sized contact that is down is the hand, and so is a
 * touch already down within that reach when a contact lands or grows to palm size. The hand does nothing to its lift.
 */
import { PALM_RADIUS_KEYBOARD_PX } from "./StylusTouch";

/** How far from a palm-sized contact a touch is the hand's, css px. One named number. */
export const HAND_REACH_PX = 350;

export type Spot = { x: number; y: number };

/** Is this point within reach of the spot? */
export const withinHandReach = (p: Spot, palm: Spot): boolean => Math.hypot(p.x - palm.x, p.y - palm.y) <= HAND_REACH_PX;

type NativeTouch = { identifier: number; clientX: number; clientY: number; radiusX?: number; radiusY?: number };

/** A native touch is palm-sized by the same line the pointer side reads: its larger radius. */
function nativePalm(t: NativeTouch): boolean {
	const rx = t.radiusX, ry = t.radiusY;
	return typeof rx === "number" && typeof ry === "number" && Number.isFinite(rx) && Number.isFinite(ry) && Math.max(rx, ry) >= PALM_RADIUS_KEYBOARD_PX;
}

const spotOf = (t: NativeTouch): Spot => ({ x: t.clientX, y: t.clientY });

/**
 * The browser's touch stream, read by native id: which touches are palms and which are the hand. With the touch window open the
 * browser scrolls from these events, so the pointer side's refusal alone does not hold the page.
 */
export class NativeHand {
	private readonly palms = new Set<number>();
	private readonly hand = new Set<number>();

	/**
	 * Reads one touch event. True when it is the hand's: every changed touch a palm or the hand, one of them the hand. A palm alone
	 * is left to the palm rule as it is; an event with any touch outside reach is left as it is.
	 */
	read(type: string, changed: ArrayLike<NativeTouch>, touches: ArrayLike<NativeTouch>): boolean {
		const down = Array.from(touches), moved = Array.from(changed);
		// A landing touch is a new contact: no palm or hand of an earlier contact with its id.
		if (type === "touchstart") this.forget(moved);
		// A contact that lands or grows to palm size: every other touch down within reach is the hand from now on.
		for (const t of [...down, ...moved]) {
			if (this.palms.has(t.identifier) || !nativePalm(t)) continue;
			this.palms.add(t.identifier);
			for (const u of down) if (!this.palms.has(u.identifier) && !nativePalm(u) && withinHandReach(spotOf(u), spotOf(t))) this.hand.add(u.identifier);
		}
		// A touch landing within reach of a palm that is down.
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

	/** A touch event off the note, not read: a touch landing or lifting there takes its id out of the palms and the hand. */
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
