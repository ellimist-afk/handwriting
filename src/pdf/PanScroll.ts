export interface PanPoint {
	readonly x: number;
	readonly y: number;
}

export interface PanBatchDelta {
	readonly dx: number;
	readonly dy: number;
	readonly last: PanPoint;
}

export function panBatchDelta(from: PanPoint, samples: ReadonlyArray<PanPoint>): PanBatchDelta {
	const end = samples.length > 0 ? samples[samples.length - 1]! : from;
	return { dx: from.x - end.x, dy: from.y - end.y, last: { x: end.x, y: end.y } };
}

export interface PanScrollLimit {
	readonly maxX: number;
	readonly maxY: number;
}

export interface PanScrollExtent {
	readonly clientWidth: number;
	readonly clientHeight: number;
	readonly scrollWidth: number;
	readonly scrollHeight: number;
}

export function panScrollLimit(size: PanScrollExtent | null): PanScrollLimit {
	if (!size) return { maxX: Number.POSITIVE_INFINITY, maxY: Number.POSITIVE_INFINITY };
	return {
		maxX: Math.max(0, size.scrollWidth - size.clientWidth),
		maxY: Math.max(0, size.scrollHeight - size.clientHeight),
	};
}

export function panScrollNext(
	at: PanPoint,
	delta: { readonly dx: number; readonly dy: number },
	limit: PanScrollLimit
): PanPoint {
	return {
		x: Math.min(Math.max(0, at.x + delta.dx), limit.maxX),
		y: Math.min(Math.max(0, at.y + delta.dy), limit.maxY),
	};
}

export interface PanEdgeLatch {
	readonly x: boolean;
	readonly y: boolean;
}

export const PAN_EDGE_CLEAR: PanEdgeLatch = { x: false, y: false };

export interface PanEdgeContact {
	readonly remeasure: boolean;
	readonly latch: PanEdgeLatch;
}

export function panEdgeContact(
	at: PanPoint,
	limit: PanScrollLimit,
	latch: PanEdgeLatch
): PanEdgeContact {
	const onX = at.x >= limit.maxX;
	const onY = at.y >= limit.maxY;
	return { remeasure: (onX && !latch.x) || (onY && !latch.y), latch: { x: onX, y: onY } };
}
