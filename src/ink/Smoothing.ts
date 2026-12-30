import { InkPoint } from "./Stroke";

export interface Point2 {
	x: number;
	y: number;
}

export interface SmoothSegment {
	from: Point2;
	ctrl: Point2;
	to: Point2;
	pressure: number;
}

export function midpoint(a: Point2, b: Point2): Point2 {
	return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

export function smoothSegments(points: readonly InkPoint[]): SmoothSegment[] {
	const out: SmoothSegment[] = [];
	if (points.length < 2) return out;
	let prev = points[0]!;
	let lastMid: Point2 | undefined;
	for (let i = 1; i < points.length; i++) {
		const cur = points[i]!;
		const mid = midpoint(prev, cur);
		out.push({
			from: lastMid ?? { x: prev.x, y: prev.y },
			ctrl: { x: prev.x, y: prev.y },
			to: mid,
			pressure: (prev.pressure + cur.pressure) / 2,
		});
		lastMid = mid;
		prev = cur;
	}
	if (lastMid) {
		out.push({
			from: lastMid,
			ctrl: { x: prev.x, y: prev.y },
			to: { x: prev.x, y: prev.y },
			pressure: prev.pressure,
		});
	}
	return out;
}

export class IncrementalSmoother {
	private prev: InkPoint | undefined;
	private lastMid: Point2 | undefined;
	private lastPressure = 0.5;

	reset(first?: InkPoint): void {
		this.prev = first;
		this.lastMid = undefined;
		this.lastPressure = first?.pressure ?? 0.5;
	}

	push(point: InkPoint): SmoothSegment | undefined {
		const prev = this.prev;
		this.prev = point;
		if (!prev) return undefined;
		const mid = midpoint(prev, point);
		const seg: SmoothSegment = {
			from: this.lastMid ?? { x: prev.x, y: prev.y },
			ctrl: { x: prev.x, y: prev.y },
			to: mid,
			pressure: (prev.pressure + point.pressure) / 2,
		};
		this.lastMid = mid;
		this.lastPressure = seg.pressure;
		return seg;
	}

	head(): { from: Point2; to: Point2; pressure: number } | undefined {
		const prev = this.prev;
		if (!prev) return undefined;
		const to = { x: prev.x, y: prev.y };
		return {
			from: this.lastMid ?? to,
			to,
			pressure: this.lastMid ? this.lastPressure : prev.pressure,
		};
	}

	finish(): SmoothSegment | undefined {
		if (!this.prev || !this.lastMid) return undefined;
		return {
			from: this.lastMid,
			ctrl: { x: this.prev.x, y: this.prev.y },
			to: { x: this.prev.x, y: this.prev.y },
			pressure: this.prev.pressure,
		};
	}
}
