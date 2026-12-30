import { pointSegmentDistSq } from "./Eraser";
import type { BBox, InkPoint, InkStroke } from "./Stroke";

export const SCRIBBLE_MIN_REVERSALS = 5;
export const SCRIBBLE_TURN_SHARE = 0.4;
export const SCRIBBLE_MAX_SPACING = 0.07;
export const SCRIBBLE_MAX_STEP_WIDTHS = 2;
export const SCRIBBLE_MIN_INSIDE = 0.6;
export const SCRIBBLE_BAND_REACH = 4;
export const SCRIBBLE_MIN_LEG_WIDTHS = 4;
export const SCRIBBLE_ROUND_MAX_INSIDE = 0.1;
export const SCRIBBLE_ROUND_MIN_TURN = 1.5 * Math.PI;

export interface ScribbleShape {
	reversals: number;
	legs: number;
	meanLeg: number;
	spacing: number;
	sideStep: number;
}

export function scribbleShape(points: readonly InkPoint[]): ScribbleShape | null {
	const n = points.length;
	if (n < 3) return null;
	let mx = 0;
	let my = 0;
	for (const p of points) {
		mx += p.x;
		my += p.y;
	}
	mx /= n;
	my /= n;
	let sxx = 0;
	let syy = 0;
	let sxy = 0;
	for (const p of points) {
		const dx = p.x - mx;
		const dy = p.y - my;
		sxx += dx * dx;
		syy += dy * dy;
		sxy += dx * dy;
	}
	const angle = 0.5 * Math.atan2(2 * sxy, sxx - syy);
	const ux = Math.cos(angle);
	const uy = Math.sin(angle);
	const along: number[] = [];
	const side: number[] = [];
	for (const p of points) {
		along.push(p.x * ux + p.y * uy);
		side.push(-p.x * uy + p.y * ux);
	}
	const extent = Math.max(...along) - Math.min(...along);
	const sideExtent = Math.max(...side) - Math.min(...side);
	if (!(extent > 0)) return null;
	const turn = extent * SCRIBBLE_TURN_SHARE;
	const extremes: number[] = [along[0]!];
	let dir = 0;
	let peak = along[0]!;
	for (let i = 1; i < n; i++) {
		const a = along[i]!;
		if (dir === 0) {
			if (Math.abs(a - peak) >= turn) dir = Math.sign(a - peak);
			continue;
		}
		if ((a - peak) * dir > 0) {
			peak = a;
		} else if (Math.abs(a - peak) >= turn) {
			extremes.push(peak);
			dir = -dir;
			peak = a;
		}
	}
	if (dir !== 0) extremes.push(peak);
	const legs = extremes.length - 1;
	if (legs < 1) return { reversals: 0, legs: 0, meanLeg: 0, spacing: Infinity, sideStep: Infinity };
	let total = 0;
	for (let i = 1; i < extremes.length; i++) total += Math.abs(extremes[i]! - extremes[i - 1]!);
	const meanLeg = total / legs;
	const sideStep = sideExtent / legs;
	return { reversals: legs - 1, legs, meanLeg, spacing: sideStep / meanLeg, sideStep };
}

export function isScribbleShape(stroke: InkStroke): boolean {
	const shape = scribbleShape(stroke.points);
	if (!shape) return false;
	const penWidth = Math.max(stroke.width, 0.5);
	return (
		shape.reversals >= SCRIBBLE_MIN_REVERSALS &&
		shape.spacing <= SCRIBBLE_MAX_SPACING &&
		shape.sideStep <= SCRIBBLE_MAX_STEP_WIDTHS * penWidth &&
		shape.meanLeg >= SCRIBBLE_MIN_LEG_WIDTHS * penWidth
	);
}

export function scribbleBandReach(scribble: InkStroke): number {
	return scribble.width / 2 + SCRIBBLE_BAND_REACH;
}

function pathDistSq(px: number, py: number, pts: readonly InkPoint[], near: readonly number[]): number {
	if (pts.length === 1) return (pts[0]!.x - px) ** 2 + (pts[0]!.y - py) ** 2;
	let best = Infinity;
	for (const i of near) {
		const a = pts[i - 1]!;
		const b = pts[i]!;
		const d = pointSegmentDistSq(px, py, a.x, a.y, b.x, b.y);
		if (d < best) best = d;
	}
	return best;
}

function segmentsNear(pts: readonly InkPoint[], box: BBox, r: number): number[] {
	const x0 = box.x - r, x1 = box.x + box.width + r, y0 = box.y - r, y1 = box.y + box.height + r;
	const out: number[] = [];
	for (let i = 1; i < pts.length; i++) {
		const a = pts[i - 1]!, b = pts[i]!;
		if (Math.max(a.x, b.x) < x0 || Math.min(a.x, b.x) > x1 || Math.max(a.y, b.y) < y0 || Math.min(a.y, b.y) > y1) continue;
		out.push(i);
	}
	return out;
}

interface ScribbleInterior {
	x0: number;
	y0: number;
	x1: number;
	y1: number;
	cx: number;
	cy: number;
}

function scribbleInterior(pts: readonly InkPoint[], r: number): ScribbleInterior | null {
	let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
	for (const p of pts) {
		if (p.x < x0) x0 = p.x;
		if (p.x > x1) x1 = p.x;
		if (p.y < y0) y0 = p.y;
		if (p.y > y1) y1 = p.y;
	}
	if (!(x1 - r > x0 + r && y1 - r > y0 + r)) return null;
	return { x0: x0 + r, y0: y0 + r, x1: x1 - r, y1: y1 - r, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2 };
}

function drawnRound(pts: readonly InkPoint[], inner: ScribbleInterior): boolean {
	const n = pts.length;
	let inside = 0;
	for (const p of pts) if (p.x > inner.x0 && p.x < inner.x1 && p.y > inner.y0 && p.y < inner.y1) inside++;
	if (inside / n > SCRIBBLE_ROUND_MAX_INSIDE) return false;
	let turn = 0;
	let prev = Math.atan2(pts[0]!.y - inner.cy, pts[0]!.x - inner.cx);
	for (let i = 1; i < n; i++) {
		const a = Math.atan2(pts[i]!.y - inner.cy, pts[i]!.x - inner.cx);
		let d = a - prev;
		if (d > Math.PI) d -= 2 * Math.PI;
		else if (d <= -Math.PI) d += 2 * Math.PI;
		turn += d;
		prev = a;
	}
	return Math.abs(turn) >= SCRIBBLE_ROUND_MIN_TURN;
}

function boxesWithin(a: BBox, b: BBox, r: number): boolean {
	return a.x - r <= b.x + b.width && b.x <= a.x + a.width + r && a.y - r <= b.y + b.height && b.y <= a.y + a.height + r;
}

export function scribbleEraseTargets(scribble: InkStroke, existing: readonly InkStroke[]): string[] | null {
	if (!isScribbleShape(scribble)) return null;
	const band = scribbleBandReach(scribble);
	const path = scribble.points;
	const out: string[] = [];
	let inner: ScribbleInterior | null | undefined;
	for (const s of existing) {
		if (s.id === scribble.id || s.points.length === 0) continue;
		const r = band + s.width / 2;
		if (!boxesWithin(scribble.bbox, s.bbox, r)) continue;
		const near = segmentsNear(path, s.bbox, r);
		if (near.length === 0 && path.length > 1) continue;
		const rSq = r * r, n = s.points.length;
		let outside = 0;
		for (const q of s.points) {
			if (pathDistSq(q.x, q.y, path, near) <= rSq) continue;
			outside++;
			if ((n - outside) / n < SCRIBBLE_MIN_INSIDE) break;
		}
		if ((n - outside) / n < SCRIBBLE_MIN_INSIDE) continue;
		if (inner === undefined) inner = scribbleInterior(path, band);
		if (inner && drawnRound(s.points, inner)) continue;
		out.push(s.id);
	}
	return out.length > 0 ? out : null;
}
