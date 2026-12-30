import { BESIDE_100, tooNear } from "./PinchScale";

export const ZOOM_STEP_RATIO = 1.25;
export const ZOOM_GRID_TOLERANCE = BESIDE_100;

const LOG_RATIO = Math.log(ZOOM_STEP_RATIO);
const gridAt = (n: number): number => Math.pow(ZOOM_STEP_RATIO, n);

export function nextZoomStep(current: number, direction: 1 | -1, floor: number, ceiling: number): number {
	if (!Number.isFinite(current) || current <= 0) return current;
	if (direction < 0 && current <= floor * (1 + ZOOM_GRID_TOLERANCE)) return current;
	if (direction > 0 && current >= ceiling * (1 - ZOOM_GRID_TOLERANCE)) return current;
	const n = Math.log(current) / LOG_RATIO;
	const near = Math.round(n);
	const onGrid = Math.abs(current / gridAt(near) - 1) <= ZOOM_GRID_TOLERANCE;
	const end = direction > 0 ? ceiling : floor;
	for (let step = onGrid ? near + direction : direction > 0 ? Math.ceil(n) : Math.floor(n); ; step += direction) {
		const next = direction > 0 ? Math.min(gridAt(step), end) : Math.max(gridAt(step), end);
		if (next === 1 || !tooNear(current, next)) return next;
		if (next === end) return current;
	}
}
