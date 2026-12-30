import { Point2 } from "../ink/Smoothing";
import { BBox, InkStroke, scaledAnchor, translatedAnchor } from "../ink/Stroke";
import { bumpStrokeRev } from "../ink/StrokeRev";

export function pointInPolygon(x: number, y: number, poly: readonly Point2[]): boolean {
	let winding = 0;
	for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
		const a = poly[j]!;
		const b = poly[i]!;
		const side = (b.x - a.x) * (y - a.y) - (x - a.x) * (b.y - a.y);
		if (a.y <= y) {
			if (b.y > y && side > 0) winding++;
		} else if (b.y <= y && side < 0) {
			winding--;
		}
	}
	return winding !== 0;
}

export function polygonBounds(poly: readonly Point2[]): BBox {
	if (poly.length === 0) return { x: 0, y: 0, width: 0, height: 0 };
	let minX = Infinity;
	let minY = Infinity;
	let maxX = -Infinity;
	let maxY = -Infinity;
	for (const p of poly) {
		if (p.x < minX) minX = p.x;
		if (p.y < minY) minY = p.y;
		if (p.x > maxX) maxX = p.x;
		if (p.y > maxY) maxY = p.y;
	}
	return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

export function bboxOverlaps(a: BBox, b: BBox): boolean {
	return !(
		a.x > b.x + b.width ||
		b.x > a.x + a.width ||
		a.y > b.y + b.height ||
		b.y > a.y + a.height
	);
}

function orient(a: Point2, b: Point2, c: Point2): number {
	return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

export function segmentsIntersect(a: Point2, b: Point2, c: Point2, d: Point2): boolean {
	const d1 = orient(a, b, c);
	const d2 = orient(a, b, d);
	const d3 = orient(c, d, a);
	const d4 = orient(c, d, b);
	if (((d1 > 0) !== (d2 > 0)) && ((d3 > 0) !== (d4 > 0))) return true;
	const onSeg = (p: Point2, q: Point2, r: Point2) =>
		Math.abs(orient(p, q, r)) < 1e-9 &&
		r.x >= Math.min(p.x, q.x) - 1e-9 &&
		r.x <= Math.max(p.x, q.x) + 1e-9 &&
		r.y >= Math.min(p.y, q.y) - 1e-9 &&
		r.y <= Math.max(p.y, q.y) + 1e-9;
	return onSeg(a, b, c) || onSeg(a, b, d) || onSeg(c, d, a) || onSeg(c, d, b);
}

function polygonCrossesSegment(poly: readonly Point2[], a: Point2, b: Point2): boolean {
	for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
		if (segmentsIntersect(a, b, poly[i]!, poly[j]!)) return true;
	}
	return false;
}

const LASSO_INSIDE_FRACTION = 0.5;

export function strokeInLasso(
	stroke: InkStroke,
	poly: readonly Point2[],
	bounds: BBox
): boolean {
	if (poly.length < 3) return false;
	if (!bboxOverlaps(stroke.bbox, bounds)) return false;
	const pts = stroke.points;
	if (pts.length === 0) return false;
	let inside = 0;
	let total = 0;
	for (let i = 1; i < pts.length; i++) {
		const a = pts[i - 1]!;
		const b = pts[i]!;
		const length = Math.hypot(b.x - a.x, b.y - a.y);
		total += length;
		if (segmentMissesBounds(a, b, bounds)) continue;
		inside += length * insideFraction(a, b, poly);
	}
	if (total > 0) return inside > total * LASSO_INSIDE_FRACTION;
	let count = 0;
	for (const p of pts) {
		if (pointInPolygon(p.x, p.y, poly)) count++;
	}
	return count >= pts.length * LASSO_INSIDE_FRACTION && count > 0;
}

function segmentMissesBounds(a: Point2, b: Point2, bounds: BBox): boolean {
	return (
		(a.x < bounds.x && b.x < bounds.x) ||
		(a.x > bounds.x + bounds.width && b.x > bounds.x + bounds.width) ||
		(a.y < bounds.y && b.y < bounds.y) ||
		(a.y > bounds.y + bounds.height && b.y > bounds.y + bounds.height)
	);
}

function insideFraction(a: Point2, b: Point2, poly: readonly Point2[]): number {
	const cuts = [0, 1];
	const dx = b.x - a.x;
	const dy = b.y - a.y;
	for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
		const c = poly[j]!;
		const ex = poly[i]!.x - c.x;
		const ey = poly[i]!.y - c.y;
		const den = dx * ey - dy * ex;
		if (den === 0) continue;
		const t = ((c.x - a.x) * ey - (c.y - a.y) * ex) / den;
		const u = ((c.x - a.x) * dy - (c.y - a.y) * dx) / den;
		if (t > 0 && t < 1 && u >= 0 && u <= 1) cuts.push(t);
	}
	cuts.sort((p, q) => p - q);
	let fraction = 0;
	for (let k = 1; k < cuts.length; k++) {
		const mid = (cuts[k - 1]! + cuts[k]!) / 2;
		if (pointInPolygon(a.x + dx * mid, a.y + dy * mid, poly)) fraction += cuts[k]! - cuts[k - 1]!;
	}
	return fraction;
}

export function rectInLasso(
	rect: BBox,
	poly: readonly Point2[],
	bounds: BBox
): boolean {
	if (poly.length < 3) return false;
	if (!bboxOverlaps(rect, bounds)) return false;
	const corners: Point2[] = [
		{ x: rect.x, y: rect.y },
		{ x: rect.x + rect.width, y: rect.y },
		{ x: rect.x + rect.width, y: rect.y + rect.height },
		{ x: rect.x, y: rect.y + rect.height },
	];
	for (const c of corners) {
		if (pointInPolygon(c.x, c.y, poly)) return true;
	}
	for (const p of poly) {
		if (
			p.x >= rect.x &&
			p.x <= rect.x + rect.width &&
			p.y >= rect.y &&
			p.y <= rect.y + rect.height
		) {
			return true;
		}
	}
	for (let i = 0; i < 4; i++) {
		if (polygonCrossesSegment(poly, corners[i]!, corners[(i + 1) % 4]!)) return true;
	}
	return false;
}

export function unionBounds(boxes: readonly BBox[]): BBox | null {
	if (boxes.length === 0) return null;
	let minX = Infinity;
	let minY = Infinity;
	let maxX = -Infinity;
	let maxY = -Infinity;
	for (const b of boxes) {
		if (b.x < minX) minX = b.x;
		if (b.y < minY) minY = b.y;
		if (b.x + b.width > maxX) maxX = b.x + b.width;
		if (b.y + b.height > maxY) maxY = b.y + b.height;
	}
	return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

export function pointInBBox(x: number, y: number, b: BBox): boolean {
	return x >= b.x && x <= b.x + b.width && y >= b.y && y <= b.y + b.height;
}

export function padBBox(b: BBox, pad: number): BBox {
	return { x: b.x - pad, y: b.y - pad, width: b.width + pad * 2, height: b.height + pad * 2 };
}

export function translateStroke(stroke: InkStroke, dx: number, dy: number): void {
	for (const p of stroke.points) {
		p.x += dx;
		p.y += dy;
	}
	stroke.bbox = {
		x: stroke.bbox.x + dx,
		y: stroke.bbox.y + dy,
		width: stroke.bbox.width,
		height: stroke.bbox.height,
	};
	if (stroke.lineAnchor) stroke.lineAnchor = translatedAnchor(stroke.lineAnchor, dy);
	bumpStrokeRev(stroke);
}

export function scaleStroke(stroke: InkStroke, k: number): void {
	for (const p of stroke.points) {
		p.x *= k;
		p.y *= k;
	}
	stroke.width *= k;
	stroke.bbox = {
		x: stroke.bbox.x * k,
		y: stroke.bbox.y * k,
		width: stroke.bbox.width * k,
		height: stroke.bbox.height * k,
	};
	if (stroke.lineAnchor) stroke.lineAnchor = scaledAnchor(stroke.lineAnchor, k);
	bumpStrokeRev(stroke);
}
