export const FLING_TAU_MS = 325;
export const FLING_STOP_SPEED = 0.02;
export const FLING_MIN_START_SPEED = 0.25;
export const FLING_VELOCITY_WINDOW_MS = 80;
export const FLING_MAX_SPEED = 8;

export interface VelocitySample {
	t: number;
	x: number;
	y: number;
}

export function releaseVelocity(
	samples: readonly VelocitySample[],
	now: number
): { vx: number; vy: number } | null {
	const recent = samples.filter((s) => now - s.t <= FLING_VELOCITY_WINDOW_MS);
	if (recent.length < 2) return null;
	const first = recent[0]!;
	const last = recent[recent.length - 1]!;
	const dt = last.t - first.t;
	if (dt <= 0) return null;
	let vx = (last.x - first.x) / dt;
	let vy = (last.y - first.y) / dt;
	const speed = Math.hypot(vx, vy);
	if (speed < FLING_MIN_START_SPEED) return null;
	if (speed > FLING_MAX_SPEED) {
		const k = FLING_MAX_SPEED / speed;
		vx *= k;
		vy *= k;
	}
	return { vx, vy };
}

export function flingStep(
	vx: number,
	vy: number,
	dtMs: number,
	tauMs: number = FLING_TAU_MS
): { dx: number; dy: number; vx: number; vy: number; done: boolean } {
	if (dtMs <= 0) return { dx: 0, dy: 0, vx, vy, done: false };
	const decay = Math.exp(-dtMs / tauMs);
	const travel = tauMs * (1 - decay);
	const dx = vx * travel;
	const dy = vy * travel;
	const nvx = vx * decay;
	const nvy = vy * decay;
	return { dx, dy, vx: nvx, vy: nvy, done: Math.hypot(nvx, nvy) < FLING_STOP_SPEED };
}
