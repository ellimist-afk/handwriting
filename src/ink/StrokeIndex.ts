import { BBox, InkStroke } from "./Stroke";

export const BUCKET_WORLD = 256;

export const MAX_STROKE_BUCKETS = 4096;

export class StrokeIndex {
	private buckets = new Map<string, InkStroke[]>();
	private all: readonly InkStroke[] = [];
	private zOf = new Map<InkStroke, number>();
	private oversized: InkStroke[] = [];
	private pending: ReadonlyMap<InkStroke, number> | null = null;

	rebuild(strokes: readonly InkStroke[], depths?: readonly number[] | null, pending?: ReadonlyMap<InkStroke, number> | null): void {
		this.buckets.clear();
		this.zOf.clear();
		this.oversized = [];
		this.all = strokes;
		this.pending = pending ?? null;
		for (let z = 0; z < strokes.length; z++) {
			const s = strokes[z]!;
			this.zOf.set(s, depths ? depths[z]! : z);
			const b = s.bbox;
			const x0 = Math.floor(b.x / BUCKET_WORLD);
			const y0 = Math.floor(b.y / BUCKET_WORLD);
			const x1 = Math.floor((b.x + b.width) / BUCKET_WORLD);
			const y1 = Math.floor((b.y + b.height) / BUCKET_WORLD);
			const cells = (x1 - x0 + 1) * (y1 - y0 + 1);
			if (!(cells >= 1 && cells <= MAX_STROKE_BUCKETS)) {
				this.oversized.push(s);
				continue;
			}
			for (let by = y0; by <= y1; by++) {
				for (let bx = x0; bx <= x1; bx++) {
					const key = `${bx},${by}`;
					const list = this.buckets.get(key);
					if (list) list.push(s);
					else this.buckets.set(key, [s]);
				}
			}
		}
	}

	remove(s: InkStroke): void {
		const span = cellSpan(s.bbox);
		if (!span) {
			const at = this.oversized.indexOf(s);
			if (at >= 0) this.oversized.splice(at, 1);
			return;
		}
		for (let by = span.y0; by <= span.y1; by++) {
			for (let bx = span.x0; bx <= span.x1; bx++) {
				const key = `${bx},${by}`;
				const list = this.buckets.get(key);
				if (!list) continue;
				const at = list.indexOf(s);
				if (at >= 0) list.splice(at, 1);
				if (list.length === 0) this.buckets.delete(key);
			}
		}
	}

	insertLike(s: InkStroke, original: InkStroke): void {
		this.insertAt(s, this.zOf.get(original) ?? 0);
	}

	replaceMoved(old: InkStroke, now: InkStroke): void {
		const a = cellSpan(old.bbox), b = cellSpan(now.bbox);
		if (!a || !b || a.x0 !== b.x0 || a.y0 !== b.y0 || a.x1 !== b.x1 || a.y1 !== b.y1) {
			this.remove(old);
			this.insertLike(now, old);
			return;
		}
		this.zOf.set(now, this.zOf.get(old) ?? 0);
		for (let by = a.y0; by <= a.y1; by++) {
			for (let bx = a.x0; bx <= a.x1; bx++) {
				const key = `${bx},${by}`;
				const list = this.buckets.get(key);
				const at = list ? list.indexOf(old) : -1;
				if (at >= 0) list![at] = now;
				else if (list) list.push(now);
				else this.buckets.set(key, [now]);
			}
		}
	}

	moveInPlace(s: InkStroke, was: BBox): boolean {
		if (!this.zOf.has(s)) return false;
		const a = cellSpan(was), n = cellSpan(s.bbox);
		if (a && n && a.x0 === n.x0 && a.y0 === n.y0 && a.x1 === n.x1 && a.y1 === n.y1) return true;
		if (!a) {
			const at = this.oversized.indexOf(s);
			if (at >= 0) this.oversized.splice(at, 1);
		} else {
			for (let by = a.y0; by <= a.y1; by++) {
				for (let bx = a.x0; bx <= a.x1; bx++) {
					const key = `${bx},${by}`;
					const list = this.buckets.get(key);
					if (!list) continue;
					const at = list.indexOf(s);
					if (at >= 0) list.splice(at, 1);
					if (list.length === 0) this.buckets.delete(key);
				}
			}
		}
		this.insertAt(s, this.zOf.get(s)!);
		return true;
	}

	holds(s: InkStroke): boolean {
		return this.zOf.has(s);
	}

	insertFirst(s: InkStroke, stored: InkStroke): boolean {
		const z = this.zOf.get(stored) ?? this.pending?.get(stored);
		if (z === undefined) return false;
		this.insertAt(s, z);
		return true;
	}

	private insertAt(s: InkStroke, z: number): void {
		this.zOf.set(s, z);
		const span = cellSpan(s.bbox);
		if (!span) {
			this.oversized.push(s);
			return;
		}
		for (let by = span.y0; by <= span.y1; by++) {
			for (let bx = span.x0; bx <= span.x1; bx++) {
				const key = `${bx},${by}`;
				const list = this.buckets.get(key);
				if (list) list.push(s);
				else this.buckets.set(key, [s]);
			}
		}
	}

	get size(): number {
		return this.all.length;
	}

	get oversizedCount(): number {
		return this.oversized.length;
	}

	query(rect: BBox): InkStroke[] {
		const x0 = Math.floor(rect.x / BUCKET_WORLD);
		const y0 = Math.floor(rect.y / BUCKET_WORLD);
		const x1 = Math.floor((rect.x + rect.width) / BUCKET_WORLD);
		const y1 = Math.floor((rect.y + rect.height) / BUCKET_WORLD);
		const seen = new Set<InkStroke>();
		if ((x1 - x0 + 1) * (y1 - y0 + 1) > this.buckets.size) {
			for (const list of this.buckets.values()) {
				for (const s of list) {
					if (hits(s.bbox, rect)) seen.add(s);
				}
			}
		} else {
			for (let by = y0; by <= y1; by++) {
				for (let bx = x0; bx <= x1; bx++) {
					const list = this.buckets.get(`${bx},${by}`);
					if (!list) continue;
					for (const s of list) {
						if (hits(s.bbox, rect)) seen.add(s);
					}
				}
			}
		}
		for (const s of this.oversized) {
			if (hits(s.bbox, rect)) seen.add(s);
		}
		if (seen.size === 0) return [];
		const out = [...seen];
		out.sort((a, b) => (this.zOf.get(a) ?? 0) - (this.zOf.get(b) ?? 0));
		return out;
	}
}

export function strokesIn(strokes: readonly InkStroke[], rect: BBox): InkStroke[] {
	const out: InkStroke[] = [];
	for (const s of strokes) if (hits(s.bbox, rect)) out.push(s);
	return out;
}

function hits(b: BBox, rect: BBox): boolean {
	if (!Number.isFinite(b.x) || !Number.isFinite(b.y) || !Number.isFinite(b.width) || !Number.isFinite(b.height)) {
		return false;
	}
	return !(
		b.x > rect.x + rect.width ||
		b.y > rect.y + rect.height ||
		b.x + b.width < rect.x ||
		b.y + b.height < rect.y
	);
}

function cellSpan(b: BBox): { x0: number; y0: number; x1: number; y1: number } | null {
	const x0 = Math.floor(b.x / BUCKET_WORLD);
	const y0 = Math.floor(b.y / BUCKET_WORLD);
	const x1 = Math.floor((b.x + b.width) / BUCKET_WORLD);
	const y1 = Math.floor((b.y + b.height) / BUCKET_WORLD);
	const cells = (x1 - x0 + 1) * (y1 - y0 + 1);
	if (!(cells >= 1 && cells <= MAX_STROKE_BUCKETS)) return null;
	return { x0, y0, x1, y1 };
}
