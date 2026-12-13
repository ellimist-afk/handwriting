import type { PenSample } from "../input/PointerRouter";
import { BROWSER_GUESS_MIN_REAL } from "../ink/Prediction";
import { diagnosticsEnabled } from "./DiagSwitch";
import { tr } from "../inline/InlinePenRouterTrace";

/** The pen-trace row type for the browser's guessed points at a stroke's first moves. */
export const PRED_FIRST_MOVES_ROW = "pred-first-moves";

/** One stroke's first moves so far; `real` is the stroke's own sample array, new at each pen down. */
interface FirstMoves {
	real: readonly PenSample[];
	events: number;
	dropped: number;
	droppedFar: number;
	taken: number;
	takenFar: number;
	done: boolean;
}

const strokes = new WeakMap<object, FirstMoves>();

const key = (p: PenSample): string => `${p.x},${p.y},${p.timestamp}`;

/** One event's browser points up to the stroke's fourth real point; the row goes out at the event that reaches it. */
export function tracePredFirstMoves(
	owner: object,
	real: readonly PenSample[],
	offered: readonly PenSample[],
	drawn: readonly PenSample[],
	cssScale: number
): void {
	if (!diagnosticsEnabled()) return;
	try {
		let s = strokes.get(owner);
		if (!s || s.real !== real) {
			s = { real, events: 0, dropped: 0, droppedFar: 0, taken: 0, takenFar: 0, done: false };
			strokes.set(owner, s);
		}
		if (s.done) return;
		const newest = real[real.length - 1];
		if (!newest) return;
		const scale = Number.isFinite(cssScale) && cssScale > 0 ? cssScale : 1;
		const drawnKeys = new Set(drawn.map(key));
		s.events++;
		for (const p of offered) {
			const far = Math.hypot(p.x - newest.x, p.y - newest.y) * scale;
			if (drawnKeys.has(key(p))) {
				s.taken++;
				s.takenFar = Math.max(s.takenFar, far);
			} else {
				s.dropped++;
				s.droppedFar = Math.max(s.droppedFar, far);
			}
		}
		if (real.length < BROWSER_GUESS_MIN_REAL) return;
		s.done = true;
		const part = (n: number, far: number) => (n > 0 ? `${n} (farthest ${far.toFixed(1)} px)` : "0");
		tr(
			PRED_FIRST_MOVES_ROW,
			null,
			`zoom ${Math.round(scale * 100)}%, events ${s.events} to real point ${BROWSER_GUESS_MIN_REAL}: points ${s.dropped + s.taken}, dropped ${part(s.dropped, s.droppedFar)}, taken ${part(s.taken, s.takenFar)}, px on screen`
		);
	} catch {
		// A failed row never reaches the pen path.
	}
}
