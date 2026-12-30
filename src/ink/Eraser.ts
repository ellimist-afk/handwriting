import { BBox, InkPoint, InkStroke, computeBBox, pieceAnchor } from "./Stroke";

export function bboxHitsCircle(box: BBox, cx: number, cy: number, r: number): boolean {
	const nearestX = Math.max(box.x, Math.min(cx, box.x + box.width));
	const nearestY = Math.max(box.y, Math.min(cy, box.y + box.height));
	const dx = cx - nearestX;
	const dy = cy - nearestY;
	return dx * dx + dy * dy <= r * r;
}

export function eraserRect(cx: number, cy: number, r: number): BBox {
	return { x: cx - r, y: cy - r, width: r * 2, height: r * 2 };
}

export function pointSegmentDistSq(
	px: number,
	py: number,
	ax: number,
	ay: number,
	bx: number,
	by: number
): number {
	const abx = bx - ax;
	const aby = by - ay;
	const apx = px - ax;
	const apy = py - ay;
	const lenSq = abx * abx + aby * aby;
	let t = lenSq > 0 ? (apx * abx + apy * aby) / lenSq : 0;
	if (t < 0) t = 0;
	else if (t > 1) t = 1;
	const dx = ax + abx * t - px;
	const dy = ay + aby * t - py;
	return dx * dx + dy * dy;
}

function reachOf(stroke: InkStroke, r: number): number {
	return r + stroke.width / 2;
}

export function strokeHitsCircle(
	stroke: InkStroke,
	cx: number,
	cy: number,
	radius: number
): boolean {
	const r = reachOf(stroke, radius);
	if (!bboxHitsCircle(stroke.bbox, cx, cy, r)) return false;
	const pts = stroke.points;
	const rSq = r * r;
	if (pts.length === 1) {
		const p = pts[0]!;
		return (p.x - cx) ** 2 + (p.y - cy) ** 2 <= rSq;
	}
	for (let i = 1; i < pts.length; i++) {
		const a = pts[i - 1]!;
		const b = pts[i]!;
		if (pointSegmentDistSq(cx, cy, a.x, a.y, b.x, b.y) <= rSq) return true;
	}
	return false;
}

export function strokesHitByCircle(
	strokes: readonly InkStroke[],
	cx: number,
	cy: number,
	r: number
): string[] {
	const hits: string[] = [];
	for (const s of strokes) {
		if (strokeHitsCircle(s, cx, cy, r)) hits.push(s.id);
	}
	return hits;
}


export function splitStrokeByCircle(
	stroke: InkStroke,
	cx: number,
	cy: number,
	radius: number,
	makeId: () => string
): InkStroke[] {
	const pts = stroke.points;
	if (pts.length === 0) return [];
	const r = reachOf(stroke, radius);
	const rSq = r * r;
	const insideSq = rSq - rSq * 1e-9;
	const inside = (p: InkPoint): boolean => {
		const dx = p.x - cx;
		const dy = p.y - cy;
		return dx * dx + dy * dy < insideSq;
	};
	if (pts.length === 1) return inside(pts[0]!) ? [] : [stroke];

	const runs: InkPoint[][] = [];
	let run: InkPoint[] = [];
	const own = (p: InkPoint): InkPoint => ({ ...p });
	let cut = false;
	const close = (): void => {
		if (run.length > 0) runs.push(run);
		run = [];
	};

	if (inside(pts[0]!)) cut = true;
	else run.push(pts[0]!);

	for (let i = 0; i < pts.length - 1; i++) {
		const a = pts[i]!;
		const b = pts[i + 1]!;
		const aIn = inside(a);
		const bIn = inside(b);
		if (aIn && bIn) {
			cut = true;
			close();
			continue;
		}
		const crossings = segmentCircleCrossings(a, b, cx, cy, r);
		if (!aIn && !bIn) {
			if (crossings.length === 2) {
				cut = true;
				run.push(lerpPoint(a, b, crossings[0]!));
				close();
				run.push(lerpPoint(a, b, crossings[1]!));
			}
			run.push(b);
			continue;
		}
		if (!aIn && bIn) {
			cut = true;
			if (crossings.length > 0) run.push(lerpPoint(a, b, crossings[0]!));
			close();
			continue;
		}
		cut = true;
		if (crossings.length > 0) run.push(lerpPoint(a, b, crossings[crossings.length - 1]!));
		run.push(b);
	}
	close();

	if (!cut) return [stroke];
	const out: InkStroke[] = [];
	for (const raw of runs) {
		const points = raw.map(own);
		const kept =
			points.length === 1
				? [points[0]!, { ...points[0]!, x: points[0]!.x + 0.01, t: points[0]!.t + 1 }]
				: points;
		const piece: InkStroke = {
			...stroke,
			id: makeId(),
			points: kept,
			bbox: computeBBox(kept, stroke.width * 2),
		};
		if (stroke.lineAnchor) piece.lineAnchor = pieceAnchor(stroke, piece);
		out.push(piece);
	}
	return out;
}

export function segmentCircleCrossings(
	a: InkPoint,
	b: InkPoint,
	cx: number,
	cy: number,
	r: number
): number[] {
	const dx = b.x - a.x;
	const dy = b.y - a.y;
	const A = dx * dx + dy * dy;
	if (A <= 1e-12) return [];
	const fx = a.x - cx;
	const fy = a.y - cy;
	const B = 2 * (fx * dx + fy * dy);
	const C = fx * fx + fy * fy - r * r;
	const disc = B * B - 4 * A * C;
	if (disc <= 0) return [];
	const root = Math.sqrt(disc);
	const out: number[] = [];
	for (const t of [(-B - root) / (2 * A), (-B + root) / (2 * A)]) {
		if (t > 0 && t < 1) out.push(t);
	}
	return out;
}

function lerpPoint(a: InkPoint, b: InkPoint, t: number): InkPoint {
	const p: InkPoint = {
		x: a.x + (b.x - a.x) * t,
		y: a.y + (b.y - a.y) * t,
		pressure: a.pressure + (b.pressure - a.pressure) * t,
		t: Math.round(a.t + (b.t - a.t) * t),
	};
	if (a.tiltX !== undefined && b.tiltX !== undefined) {
		p.tiltX = a.tiltX + (b.tiltX - a.tiltX) * t;
	}
	if (a.tiltY !== undefined && b.tiltY !== undefined) {
		p.tiltY = a.tiltY + (b.tiltY - a.tiltY) * t;
	}
	return p;
}
