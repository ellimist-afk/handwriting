import { PALM_PAROLE_WIDE_MS } from "../inline/StylusTouch";

const RELEASE_TAIL_MS = 250;
const HOVER_TAIL_MS = 300;

export class PalmGate {
	private penStrokeActive = false;
	private lastPenContactEnd = -Infinity;
	private lastPenHover = -Infinity;
	private hoverHoldEnded = false;

	get isPenStrokeActive(): boolean {
		return this.penStrokeActive;
	}

	penStrokeStarted(): void {
		this.penStrokeActive = true;
	}

	penStrokeEnded(now: number): void {
		this.penStrokeActive = false;
		this.lastPenContactEnd = now;
	}

	penHoverSeen(now: number): void {
		this.lastPenHover = now;
		this.hoverHoldEnded = false;
	}

	penLeftRange(): void {
		this.hoverHoldEnded = true;
	}

	penLiftedWithin(now: number, ms: number): boolean {
		return this.penStrokeActive || now - this.lastPenContactEnd < ms;
	}

	penHoveredSince(since: number): boolean {
		return this.lastPenHover >= since;
	}

	blocksNewTouch(now: number, leaveEndsHold = true): boolean {
		if (this.penStrokeActive) return true;
		if (now - this.lastPenContactEnd < RELEASE_TAIL_MS) return true;
		if ((!leaveEndsHold || !this.hoverHoldEnded) && now - this.lastPenHover < HOVER_TAIL_MS) return true;
		return false;
	}

	isPenNear(now: number): boolean {
		if (this.penStrokeActive) return true;
		return now - this.lastPenHover < HOVER_TAIL_MS;
	}
}

export const PAROLE_DIST_PX = 18;
export const PAROLE_WINDOW_MS = 400;
export const PAROLE_MAX_CONTACT_PX = 50;

export type LoneWatch = "away" | "lone";

type ParoleAsk = {
	travelPx: number;
	sinceDownMs: number;
	penStrokeActive: boolean;
	contactPx?: number;
	penContactOverlapped?: boolean;
	watch?: LoneWatch;
};

function wideRefusal(g: ParoleAsk): "over" | "late" | null {
	if ((g.contactPx ?? 0) <= PAROLE_MAX_CONTACT_PX || g.watch === "away") return null;
	if (g.watch !== "lone") return "over";
	return g.sinceDownMs > PALM_PAROLE_WIDE_MS ? "late" : null;
}

export function paroleEarned(g: ParoleAsk): boolean {
	if (g.penStrokeActive) return false;
	if (g.penContactOverlapped) return false;
	if (wideRefusal(g) !== null) return false;
	if (g.sinceDownMs > PAROLE_WINDOW_MS) return false;
	return g.travelPx >= PAROLE_DIST_PX;
}

export function paroleRefusals(g: ParoleAsk): string[] {
	const out: string[] = [];
	if (g.penStrokeActive) out.push("pen writing");
	if (g.penContactOverlapped) out.push("a pen stroke overlapped it (palm for life)");
	const wide = wideRefusal(g);
	if (wide === "over") out.push(`contact ${Math.round(g.contactPx ?? 0)} px over ${PAROLE_MAX_CONTACT_PX}`);
	if (g.travelPx < PAROLE_DIST_PX) out.push(`travel ${Math.round(g.travelPx)} px under ${PAROLE_DIST_PX}`);
	else if (wide === "late") out.push(`contact ${Math.round(g.contactPx ?? 0)} px over ${PAROLE_MAX_CONTACT_PX}: travel ${Math.round(g.travelPx)} px came after ${PALM_PAROLE_WIDE_MS} ms`);
	else if (g.sinceDownMs > PAROLE_WINDOW_MS) out.push(`travel ${Math.round(g.travelPx)} px came after ${PAROLE_WINDOW_MS} ms`);
	return out;
}
