import { computeBBox, type InkStroke } from "../../src/ink/Stroke";
import { bandFor } from "../../src/inline/ScrollBand";

export type At = [number, number];

export function marks(left: number, top: number, rows: number, columns: number, gap = 30): InkStroke[] {
	const out: InkStroke[] = [];
	for (let r = 0; r < rows; r++) for (let c = 0; c < columns; c++) {
		const y = top + r * gap, points = [0, 2, 4].map((d, i) => ({ x: left + c * gap + d, y, pressure: 0.5, t: i * 8 }));
		if (y > 0) out.push({ id: `m-${r}-${c}`, tool: "pen", color: "#0000ff", width: 1.5, points, bbox: computeBBox(points, 1.5), createdAt: 0 });
	}
	return out;
}

function off(p: At, road: At[]): number {
	let best = road.length ? Math.hypot(p[0] - road[0]![0], p[1] - road[0]![1]) : Infinity;
	for (let i = 1; i < road.length; i++) {
		const [ax, ay] = road[i - 1]!, dx = road[i]![0] - ax, dy = road[i]![1] - ay, l2 = dx * dx + dy * dy;
		const t = l2 > 0 ? Math.max(0, Math.min(1, ((p[0] - ax) * dx + (p[1] - ay) * dy) / l2)) : 0;
		best = Math.min(best, Math.hypot(p[0] - ax - t * dx, p[1] - ay - t * dy));
	}
	return best;
}
export const apart = (a: At[], b: At[]): number => (a.length && b.length ? Math.max(...a.map((p) => off(p, b)), ...b.map((p) => off(p, a))) : Infinity);

function inside([x, y]: At, road: At[]): boolean {
	let hit = false;
	for (let i = 0, j = road.length - 1; i < road.length; j = i++) {
		const [xi, yi] = road[i]!, [xj, yj] = road[j]!;
		if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
	}
	return hit;
}

export interface Layer { size: At; asks: At; range: At }
export function layerOf(o: any): Layer {
	const s = o.view.scrollDOM as HTMLElement, { scrollLeft, scrollTop, clientWidth, clientHeight, scrollWidth, scrollHeight } = s;
	const b = bandFor({ scrollLeft, scrollTop, clientWidth, clientHeight, scrollWidth, scrollHeight, scale: 1, pinch: o.pinchScaleNow });
	return { size: [o.band.width, o.band.height], asks: [b.width, b.height], range: [scrollWidth - clientWidth, scrollHeight - clientHeight] };
}

export interface Taken { under: number; missed: number; others: number }
export function taken(places: Iterable<[id: string, at: At]>, road: At[], tool: "loop" | { radius: number }, took: (id: string) => boolean): Taken {
	const got: Taken = { under: 0, missed: 0, others: 0 }, ring = [...road, road[0]!];
	for (const [id, p] of places) {
		const d = tool === "loop" ? off(p, ring) : Math.min(...road.map((q) => Math.hypot(p[0] - q[0], p[1] - q[1])));
		const under = tool === "loop" ? d > 6 && inside(p, road) : d < tool.radius - 3, clear = tool === "loop" ? d > 6 && !inside(p, road) : d > tool.radius + 4;
		if (under) { got.under++; if (!took(id)) got.missed++; } else if (clear && took(id)) got.others++;
	}
	return got;
}
