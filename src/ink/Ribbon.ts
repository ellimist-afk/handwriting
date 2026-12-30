import { PenStyle, widthForPressure } from "./PenStyle";
import { Point2, SmoothSegment, smoothSegments } from "./Smoothing";
import { InkPoint } from "./Stroke";

export interface RibbonPt {
	x: number;
	y: number;
	hw: number;
}

const FLATTEN_TOLERANCE_PX = 0.25;
const MAX_SUBDIVISIONS = 24;

function quadAt(seg: SmoothSegment, t: number): Point2 {
	const mt = 1 - t;
	return {
		x: mt * mt * seg.from.x + 2 * mt * t * seg.ctrl.x + t * t * seg.to.x,
		y: mt * mt * seg.from.y + 2 * mt * t * seg.ctrl.y + t * t * seg.to.y,
	};
}

export function segmentDeviationPx(seg: SmoothSegment, pxPerWorld: number): number {
	const ax = seg.to.x - seg.from.x;
	const ay = seg.to.y - seg.from.y;
	const cx = seg.ctrl.x - seg.from.x;
	const cy = seg.ctrl.y - seg.from.y;
	const chord = Math.hypot(ax, ay);
	const dist =
		chord < 1e-9
			? Math.hypot(cx, cy)
			: Math.abs(cx * ay - cy * ax) / chord;
	return (dist / 2) * pxPerWorld;
}

export function subdivisionsFor(seg: SmoothSegment, pxPerWorld: number): number {
	const dev = segmentDeviationPx(seg, pxPerWorld);
	if (!Number.isFinite(dev) || dev <= FLATTEN_TOLERANCE_PX) return 1;
	const n = Math.ceil(Math.sqrt(dev / FLATTEN_TOLERANCE_PX));
	return Math.max(1, Math.min(MAX_SUBDIVISIONS, n));
}

export function flattenSegment(
	seg: SmoothSegment,
	style: PenStyle,
	pxPerWorld: number
): RibbonPt[] {
	const n = subdivisionsFor(seg, pxPerWorld);
	const hw = widthForPressure(style, seg.pressure) / 2;
	const out: RibbonPt[] = [];
	for (let i = 1; i <= n; i++) {
		const p = quadAt(seg, i / n);
		out.push({ x: p.x, y: p.y, hw });
	}
	return out;
}

export function flattenSegmentHw(
	seg: SmoothSegment,
	hwFrom: number,
	hwTo: number,
	pxPerWorld: number
): RibbonPt[] {
	const n = subdivisionsFor(seg, pxPerWorld);
	const out: RibbonPt[] = [];
	for (let i = 1; i <= n; i++) {
		const t = i / n;
		const p = quadAt(seg, t);
		out.push({ x: p.x, y: p.y, hw: hwFrom + (hwTo - hwFrom) * t });
	}
	return out;
}

export function flattenStroke(
	points: readonly InkPoint[],
	style: PenStyle,
	pxPerWorld: number,
	smooth = true
): RibbonPt[] {
	if (points.length === 0) return [];
	const first = points[0]!;
	if (points.length === 1) {
		return [{ x: first.x, y: first.y, hw: widthForPressure(style, first.pressure) / 2 }];
	}
	if (!smooth) {
		return points.map((p) => ({
			x: p.x,
			y: p.y,
			hw: widthForPressure(style, p.pressure) / 2,
		}));
	}
	const segs = smoothSegments(points);
	const out: RibbonPt[] = [
		{ x: segs[0]!.from.x, y: segs[0]!.from.y, hw: widthForPressure(style, segs[0]!.pressure) / 2 },
	];
	for (const seg of segs) {
		for (const p of flattenSegment(seg, style, pxPerWorld)) out.push(p);
	}
	return out;
}

export interface RibbonSides {
	left: Point2[];
	right: Point2[];
}

export function ribbonSides(pts: readonly RibbonPt[]): RibbonSides {
	const left: Point2[] = [];
	const right: Point2[] = [];
	const n = pts.length;
	for (let i = 0; i < n; i++) {
		const prev = pts[Math.max(0, i - 1)]!;
		const next = pts[Math.min(n - 1, i + 1)]!;
		const cur = pts[i]!;
		let tx = next.x - prev.x;
		let ty = next.y - prev.y;
		const len = Math.hypot(tx, ty);
		if (len < 1e-9) {
			tx = 1;
			ty = 0;
		} else {
			tx /= len;
			ty /= len;
		}
		const nx = -ty;
		const ny = tx;
		left.push({ x: cur.x + nx * cur.hw, y: cur.y + ny * cur.hw });
		right.push({ x: cur.x - nx * cur.hw, y: cur.y - ny * cur.hw });
	}
	return { left, right };
}

export function jointIndices(pts: readonly RibbonPt[], minTurnDeg = 12): number[] {
	const out: number[] = [];
	for (let i = 1; i < pts.length - 1; i++) {
		const a = pts[i - 1]!;
		const b = pts[i]!;
		const c = pts[i + 1]!;
		const ux = b.x - a.x;
		const uy = b.y - a.y;
		const vx = c.x - b.x;
		const vy = c.y - b.y;
		const lu = Math.hypot(ux, uy);
		const lv = Math.hypot(vx, vy);
		if (lu < 1e-9 || lv < 1e-9) continue;
		const cos = Math.min(1, Math.max(-1, (ux * vx + uy * vy) / (lu * lv)));
		if ((Math.acos(cos) * 180) / Math.PI >= minTurnDeg) out.push(i);
	}
	return out;
}
