import { PenSample } from "../input/PointerRouter";

export type PredictionSource = "chromium" | "extrap" | "none";

export interface PredictionCaps {
	maxHorizonMs: number;
	maxDistPx: number;
	maxTurnDeg: number;
	minSpeedPxPerMs: number;
}

export const DEFAULT_CAPS: PredictionCaps = {
	maxHorizonMs: 12,
	maxDistPx: 10,
	maxTurnDeg: 30,
	minSpeedPxPerMs: 0.02,
};

export const EINK_CAPS: PredictionCaps = {
	maxHorizonMs: 48,
	maxDistPx: 24,
	maxTurnDeg: 30,
	minSpeedPxPerMs: 0.02,
};

const UNSEEN_LATENCY_MS = 5;

const MIN_ADAPTIVE_HORIZON_MS = DEFAULT_CAPS.maxHorizonMs;
const MAX_ADAPTIVE_HORIZON_MS = 20;

const DIST_PX_PER_MS = 0.5;

export function adaptiveCaps(presentLagMs: number | undefined): PredictionCaps {
	if (presentLagMs === undefined || !Number.isFinite(presentLagMs)) return DEFAULT_CAPS;
	const horizon = clamp(
		presentLagMs + UNSEEN_LATENCY_MS,
		MIN_ADAPTIVE_HORIZON_MS,
		MAX_ADAPTIVE_HORIZON_MS
	);
	const dist = clamp(horizon * DIST_PX_PER_MS, DEFAULT_CAPS.maxDistPx, DEFAULT_CAPS.maxDistPx);
	return {
		maxHorizonMs: horizon,
		maxDistPx: dist,
		maxTurnDeg: DEFAULT_CAPS.maxTurnDeg,
		minSpeedPxPerMs: DEFAULT_CAPS.minSpeedPxPerMs,
	};
}

export const BROWSER_GUESS_MIN_REAL = 4;

export function glassCaps(caps: PredictionCaps, cssScale: number): PredictionCaps {
	if (!(Number.isFinite(cssScale) && cssScale > 1)) return caps;
	return { ...caps, maxDistPx: caps.maxDistPx / cssScale };
}

export interface PredictionResult {
	points: PenSample[];
	source: PredictionSource;
	horizonMs: number;
	tipDistPx: number;
	turnDeg: number;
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

interface Xy {
	x: number;
	y: number;
}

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

export function recentSpeed(real: readonly PenSample[]): number {
	const n = real.length;
	if (n < 2) return 0;
	const last = real[n - 1]!;
	const ref = real[Math.max(0, n - 4)]!;
	const dt = last.timestamp - ref.timestamp;
	if (dt <= 0) return 0;
	return Math.hypot(last.x - ref.x, last.y - ref.y) / dt;
}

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
				ax = (0.5 * (vx - pvx)) / span;
				ay = (0.5 * (vy - pvy)) / span;
			}
		}
	}
	const speed = Math.hypot(vx, vy);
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
	if (!best || bestDt > 8) return undefined;
	return Math.hypot(best.x - actual.x, best.y - actual.y);
}
