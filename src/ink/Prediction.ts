import { PenSample } from "../input/PointerRouter";

/**
 * Transient stroke prediction (v0.1.3 experiment).
 *
 * Predicted points are NEVER added to the stroke being built. They exist only
 * as a disposable visual tail that is erased and rebuilt on every real input
 * event. Everything here works in screen space (CSS px): the camera is frozen
 * for the duration of a stroke, and the tail never outlives the next real
 * sample, so there is nothing to transform into world space.
 *
 * Two sources:
 *   "chromium"   PointerEvent.getPredictedEvents(), if the platform has it
 *   "extrap"     short velocity/acceleration extrapolation from recent real
 *                samples, for when it doesn't (or returns nothing useful)
 *
 * Both go through the same conservative caps. The purpose of the caps is that
 * a wrong prediction must be small enough that erasing it is invisible: sharp
 * corners are exactly where extrapolation overshoots, so the turn guard scales
 * the horizon down to zero as the path bends.
 */

export type PredictionSource = "chromium" | "extrap" | "none";

export interface PredictionCaps {
	/** Never predict further ahead in time than this. */
	maxHorizonMs: number;
	/** Never let the tail travel further than this (screen px). */
	maxDistPx: number;
	/** At this much direction change, prediction is fully suppressed. */
	maxTurnDeg: number;
	/** Below this speed the pen is effectively parked; predicting adds jitter. */
	minSpeedPxPerMs: number;
}

/**
 * Tuned against the latency that actually exists.
 *
 * 24ms and 20px were chosen while age@present measured 25-37ms: guessing a
 * frame and a half ahead is right when the ink is a frame and a half behind.
 * Turning INLINE_DESYNCHRONIZED off took the software path to ~7ms (the
 * measurements live on that constant), and this horizon then overshot by the
 * difference - the tip leading the nib instead of sitting under it (hardware,
 * 2026-08-30: the writing read as slightly offset).
 *
 * Halved rather than matched to 7ms on purpose: age@present measures OUR
 * path only, and the digitizer and the panel add latency it cannot see.
 * Predicting a little beyond the software delay is the whole point;
 * predicting three times it is what put the ink in the wrong place.
 */
export const DEFAULT_CAPS: PredictionCaps = {
	maxHorizonMs: 12,
	maxDistPx: 10,
	maxTurnDeg: 30,
	minSpeedPxPerMs: 0.02,
};

/**
 * E-ink caps, sized from the field rather than this desk: the first NoteAir
 * trace (2026-09-01, upload 9b223109) measured the webview DELIVERING pen
 * events a median 58ms / p90 103ms after their samples were generated,
 * against a clean 60Hz digitizer underneath. A 12ms horizon aimed into that
 * hole is invisible - which is exactly what its user reported. 48ms closes
 * most of the median gap while staying under it; the distance cap widens to
 * match the longer window. The turn and speed guards do NOT loosen: on a
 * panel that cannot quietly erase, a wrong guess is a visible artifact, so
 * the horizon grows but the wrongness guards hold.
 */
export const EINK_CAPS: PredictionCaps = {
	maxHorizonMs: 48,
	maxDistPx: 24,
	maxTurnDeg: 30,
	minSpeedPxPerMs: 0.02,
};

/**
 * Digitizer and panel latency, which age@present cannot see.
 *
 * age@present measures from the sample's own timestamp to a frame going out,
 * so it covers this plugin's path and nothing before or after it: the pen
 * reporting, the OS delivering, and the display lighting the pixel all sit
 * outside it. DEFAULT_CAPS aims 12ms into a measured 7ms for exactly that
 * reason. 5ms is that gap, kept as one number rather than a multiplier so it
 * does not grow on machines that are already slow - a slow path does not
 * imply a slow digitizer.
 */
const UNSEEN_LATENCY_MS = 5;

/**
 * The band the adaptive horizon may move in.
 *
 * The floor is the shipped desktop horizon: adaptation may lengthen the
 * reach on a machine that needs it, never shorten it below what already
 * ships.
 *
 * The ceiling used to be `EINK_CAPS.maxHorizonMs` (48ms). That was wrong:
 * this function's only callers all gate `predictionEinkOn()` first -
 * `predictionEinkOn() ? EINK_CAPS : adaptiveCaps(presentLagMs())` at
 * InkOverlay.ts:2191 and PdfInkController.ts:1594, the only two call sites
 * left in the tree (a third went with the canvas page view) - so
 * e-ink mode never reaches `adaptiveCaps` at all; it uses `EINK_CAPS`
 * directly. The e-ink ceiling was bounding a function e-ink never calls.
 *
 * 48ms is a DESKTOP-unsafe number wearing an e-ink justification: it is
 * only safe where the panel's own delivery gap (58-103ms on the NoteAir
 * trace this project measured) hides a wrong guess before anyone sees it.
 * On an LCD refreshing the tail ~200 times a second, nothing hides it.
 * Both 12ms/10px and 48ms/24px were validated on real hardware, but
 * interpolating between two validated points does not validate the line
 * between them - every horizon strictly between them was assumed, and the
 * assumption was wrong: measured with synthetic cursive, a machine at
 * 35ms of present lag painted a same-coloured line up to 9px to one side
 * on 86% of events, which the eye reads as a doubled line, not a whisker.
 *
 * 20ms is the new, desktop-only ceiling. It is not a guess at a smaller
 * number: see the dist clamp below, which this ceiling makes collapse to
 * a constant, so the desktop path never predicts further in PIXELS than
 * the hand-tuned default that has always shipped - only the time horizon
 * stretches, 12ms -> 20ms.
 */
const MIN_ADAPTIVE_HORIZON_MS = DEFAULT_CAPS.maxHorizonMs;
const MAX_ADAPTIVE_HORIZON_MS = 20;

/**
 * Distance ceiling as a function of the horizon.
 *
 * 0.5px/ms is unchanged: it is what put the ORIGINAL formula through both
 * hand-tuned points, 10px at 12ms and 24px at 48ms. Now that
 * `MAX_ADAPTIVE_HORIZON_MS` is 20ms rather than 48ms, `horizon *
 * DIST_PX_PER_MS` is only ever asked for a value in [6, 10]px, and the
 * clamp's own lower bound is `DEFAULT_CAPS.maxDistPx` (10px) - so the
 * clamp below collapses to that constant at every horizon this function
 * can now reach. That collapse is the proof, not an accident: the desktop
 * path's pixel reach is exactly the one that has always shipped.
 */
const DIST_PX_PER_MS = 0.5;

/**
 * Caps sized from this machine's own measured presentation lag.
 *
 * The wrongness guards - turn and speed - are NOT touched. The horizon is
 * how far ahead a guess reaches; those two are what stop a wrong guess from
 * ever being drawn, and they were tuned against handwriting, not against
 * hardware. Only the reach adapts.
 *
 * `undefined` (still warming up, or measurement unavailable) returns the
 * shipped default unchanged: no measurement means no reason to move.
 */
export function adaptiveCaps(presentLagMs: number | undefined): PredictionCaps {
	if (presentLagMs === undefined || !Number.isFinite(presentLagMs)) return DEFAULT_CAPS;
	const horizon = clamp(
		presentLagMs + UNSEEN_LATENCY_MS,
		MIN_ADAPTIVE_HORIZON_MS,
		MAX_ADAPTIVE_HORIZON_MS
	);
	// Collapses to DEFAULT_CAPS.maxDistPx at every horizon this function can
	// reach now (see the comment above DIST_PX_PER_MS) - kept as a clamp
	// rather than a bare constant so the formula stays visible.
	const dist = clamp(horizon * DIST_PX_PER_MS, DEFAULT_CAPS.maxDistPx, DEFAULT_CAPS.maxDistPx);
	return {
		maxHorizonMs: horizon,
		maxDistPx: dist,
		maxTurnDeg: DEFAULT_CAPS.maxTurnDeg,
		minSpeedPxPerMs: DEFAULT_CAPS.minSpeedPxPerMs,
	};
}

/** Real points a stroke needs before the browser's guessed points are drawn. */
export const BROWSER_GUESS_MIN_REAL = 4;

/** The caps with the tail's reach held on the screen above 100% zoom; at 100% and below they come back unchanged. */
export function glassCaps(caps: PredictionCaps, cssScale: number): PredictionCaps {
	if (!(Number.isFinite(cssScale) && cssScale > 1)) return caps;
	return { ...caps, maxDistPx: caps.maxDistPx / cssScale };
}

export interface PredictionResult {
	/** Tail points to draw after the last real sample, in order. Never persisted. */
	points: PenSample[];
	source: PredictionSource;
	/** How far ahead of the last real sample the tip is, in ms. */
	horizonMs: number;
	/** Straight-line distance from last real sample to the tip, in px. */
	tipDistPx: number;
	/** Recent direction change, degrees. */
	turnDeg: number;
	/** Guard factor actually applied (1 = straight, 0 = fully suppressed). */
	guard: number;
	suppressed: boolean;
}

const EMPTY: PredictionResult = {
	points: [],
	source: "none",
	horizonMs: 0,
	tipDistPx: 0,
	turnDeg: 0,
	guard: 0,
	suppressed: true,
};

function clamp(v: number, lo: number, hi: number): number {
	return v < lo ? lo : v > hi ? hi : v;
}

/** Anything with a position: the turn only ever needs x and y. */
interface Xy {
	x: number;
	y: number;
}

/** Direction change at b, in degrees, across a→b→c. 0 when degenerate. */
export function turnDegrees(a: Xy, b: Xy, c: Xy): number {
	const ux = b.x - a.x;
	const uy = b.y - a.y;
	const vx = c.x - b.x;
	const vy = c.y - b.y;
	const lu = Math.hypot(ux, uy);
	const lv = Math.hypot(vx, vy);
	if (lu < 1e-6 || lv < 1e-6) return 0;
	const cos = clamp((ux * vx + uy * vy) / (lu * lv), -1, 1);
	return (Math.acos(cos) * 180) / Math.PI;
}

/**
 * Direction change at the pen, measured between AVERAGED positions rather
 * than between three raw samples.
 *
 * At 200+ Hz three consecutive samples can span a fraction of a pixel, and
 * the angle between two sub-pixel vectors is mostly digitizer noise. Feeding
 * that to the turn guard made it flap between "straight" and "fully
 * suppressed" several times per letter, and the tail strobed at the tip
 * (hardware, 2026-08-29 - flicker while writing).
 *
 * The window is split into three, and each third contributes its centroid.
 * Averaging cuts the noise without lengthening the baseline, which matters:
 * a longer baseline would dilute a real corner and let the tail hook past it.
 * Early in a stroke, when only three samples exist, this is exactly the old
 * measurement - there is nothing better to be had yet.
 */
export function recentTurnDegrees(real: readonly PenSample[], window = 9): number {
	const n = real.length;
	if (n < 3) return 0;
	const w = Math.min(window, n);
	const k = Math.floor(w / 3);
	if (k < 1) return 0;
	const start = n - k * 3;
	const centroid = (from: number, count: number): Xy => {
		let x = 0;
		let y = 0;
		for (let i = from; i < from + count; i++) {
			x += real[i]!.x;
			y += real[i]!.y;
		}
		return { x: x / count, y: y / count };
	};
	return turnDegrees(
		centroid(start, k),
		centroid(start + k, k),
		centroid(start + 2 * k, k)
	);
}

/** Recent speed in px/ms from the tail of the real-sample history. */
export function recentSpeed(real: readonly PenSample[]): number {
	const n = real.length;
	if (n < 2) return 0;
	const last = real[n - 1]!;
	// Look back up to 3 samples for a stable estimate.
	const ref = real[Math.max(0, n - 4)]!;
	const dt = last.timestamp - ref.timestamp;
	if (dt <= 0) return 0;
	return Math.hypot(last.x - ref.x, last.y - ref.y) / dt;
}

/**
 * Velocity + damped acceleration extrapolation from the last few real samples.
 * Acceleration is halved and clamped: it sharpens the tail on accelerating
 * strokes without letting a noisy sample fling the tip away.
 */
export function extrapolate(
	real: readonly PenSample[],
	horizonMs: number,
	stepMs = 4,
	maxSteps = 8
): PenSample[] {
	const n = real.length;
	if (n < 2 || horizonMs <= 0) return [];
	const last = real[n - 1]!;
	const mid = real[Math.max(0, n - 3)]!;
	const dt1 = last.timestamp - mid.timestamp;
	if (dt1 <= 0) return [];
	const vx = (last.x - mid.x) / dt1;
	const vy = (last.y - mid.y) / dt1;

	let ax = 0;
	let ay = 0;
	if (n >= 4) {
		const older = real[Math.max(0, n - 5)]!;
		const dt0 = mid.timestamp - older.timestamp;
		if (dt0 > 0) {
			const pvx = (mid.x - older.x) / dt0;
			const pvy = (mid.y - older.y) / dt0;
			const span = (dt0 + dt1) / 2;
			if (span > 0) {
				// Damp by half; full second-order extrapolation overshoots.
				ax = (0.5 * (vx - pvx)) / span;
				ay = (0.5 * (vy - pvy)) / span;
			}
		}
	}
	const speed = Math.hypot(vx, vy);
	// Never let acceleration contribute more than the velocity term itself.
	const aMax = speed / Math.max(1, horizonMs);
	const aMag = Math.hypot(ax, ay);
	if (aMag > aMax && aMag > 0) {
		ax = (ax / aMag) * aMax;
		ay = (ay / aMag) * aMax;
	}

	const steps = Math.min(maxSteps, Math.max(1, Math.ceil(horizonMs / stepMs)));
	const out: PenSample[] = [];
	for (let i = 1; i <= steps; i++) {
		const t = Math.min(horizonMs, i * stepMs);
		out.push({
			x: last.x + vx * t + 0.5 * ax * t * t,
			y: last.y + vy * t + 0.5 * ay * t * t,
			pressure: last.pressure,
			timestamp: last.timestamp + t,
			tiltX: last.tiltX,
			tiltY: last.tiltY,
		});
		if (t >= horizonMs) break;
	}
	return out;
}

/**
 * Build the tail to draw after `real`'s last sample. `predicted` is whatever
 * getPredictedEvents() handed us (may be empty, which falls back to nothing in
 * "chromium" mode; the caller decides whether to retry as "extrap").
 */
export function buildTail(
	real: readonly PenSample[],
	predicted: readonly PenSample[],
	mode: "chromium" | "extrap",
	caps: PredictionCaps = DEFAULT_CAPS
): PredictionResult {
	const n = real.length;
	const last = real[n - 1];
	if (!last) return EMPTY;

	if (recentSpeed(real) < caps.minSpeedPxPerMs) {
		return { ...EMPTY, source: "none" };
	}

	// Turn guard: scale the horizon down as the recent path bends, to zero at
	// maxTurnDeg. This is what keeps corners from growing hooks.
	// Measured over a baseline, not over the last three samples: at pen rates
	// the last three can be sub-pixel apart, and the guard was flapping on
	// noise rather than on the shape of the letter.
	const turnDeg = recentTurnDegrees(real);
	const guard = clamp(1 - turnDeg / caps.maxTurnDeg, 0, 1);
	if (guard <= 0) {
		return { ...EMPTY, turnDeg, guard: 0, suppressed: true };
	}

	const horizon = caps.maxHorizonMs * guard;
	const maxDist = caps.maxDistPx * guard;

	const candidates =
		mode === "chromium"
			? [...predicted]
					.filter((p) => p.timestamp > last.timestamp)
					.sort((a, b) => a.timestamp - b.timestamp)
			: extrapolate(real, horizon);

	const points: PenSample[] = [];
	let prevX = last.x;
	let prevY = last.y;
	let travelled = 0;
	for (const p of candidates) {
		if (p.timestamp - last.timestamp > horizon) break;
		const step = Math.hypot(p.x - prevX, p.y - prevY);
		if (travelled + step > maxDist) break;
		travelled += step;
		points.push({ ...p, pressure: last.pressure });
		prevX = p.x;
		prevY = p.y;
	}

	if (points.length === 0) {
		return { ...EMPTY, turnDeg, guard, suppressed: true };
	}
	const tip = points[points.length - 1]!;
	return {
		points,
		source: mode,
		horizonMs: tip.timestamp - last.timestamp,
		tipDistPx: Math.hypot(tip.x - last.x, tip.y - last.y),
		turnDeg,
		guard,
		suppressed: false,
	};
}

/**
 * How wrong the last tail turned out to be: distance between the real sample
 * that just arrived and where the tail claimed the pen would be at that time.
 * Returns undefined when the tail didn't cover that timestamp.
 */
export function correctionError(
	tail: readonly PenSample[],
	actual: PenSample
): number | undefined {
	if (tail.length === 0) return undefined;
	let best: PenSample | undefined;
	let bestDt = Infinity;
	for (const p of tail) {
		const dt = Math.abs(p.timestamp - actual.timestamp);
		if (dt < bestDt) {
			bestDt = dt;
			best = p;
		}
	}
	// Only meaningful if the tail actually spans this moment (±8ms).
	if (!best || bestDt > 8) return undefined;
	return Math.hypot(best.x - actual.x, best.y - actual.y);
}
