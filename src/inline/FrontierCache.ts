import { InkStroke } from "../ink/Stroke";
import { Extent, heldInkFrontier, inkFrontier, inkLeftReach, type HeldInk } from "./SurfaceExtent";

export interface ReachBox {
	readonly x: number;
	readonly y: number;
	readonly right: number;
	readonly bottom: number;
}

export interface InkReach {
	readonly frontier: Extent;
	readonly left: number;
}

export class FrontierCache {
	private byPath = new Map<string, { count: number; frontier: Extent; left: number }>();
	private mergedByPath = new Map<string, { frontier: Extent; left: number }>();
	passes = 0;
	private heldByPath = new Map<string, { count: number; revision: number; frontier: Extent }>();
	private heldGroups = new WeakMap<object, { revision: number; boxes: Map<string, Extent> }>();
	heldPasses = 0;

	get(path: string, strokes: readonly InkStroke[]): Extent {
		return this.entry(path, strokes).frontier;
	}

	leftReach(path: string, strokes: readonly InkStroke[]): number {
		return this.entry(path, strokes).left;
	}

	reach(path: string, free: readonly InkStroke[], boxes: readonly ReachBox[]): InkReach {
		const e = this.entry(path, free);
		if (boxes.length === 0) return e;
		let x = e.frontier.x, y = e.frontier.y, left = e.left;
		for (const b of boxes) {
			if (b.right > x) x = b.right;
			if (b.bottom > y) y = b.bottom;
			if (-b.x > left && Number.isFinite(b.x)) left = -b.x;
		}
		const was = this.mergedByPath.get(path);
		if (was && was.frontier.x === x && was.frontier.y === y) {
			was.left = left;
			return was;
		}
		const next = { frontier: { x, y }, left };
		this.mergedByPath.set(path, next);
		return next;
	}

	held(
		path: string,
		free: readonly InkStroke[],
		members: ReadonlyMap<string, readonly InkStroke[]> | null,
		offset: (id: string) => { readonly dx: number; readonly dy: number } | null,
		held: HeldInk
	): Extent {
		let e = this.heldByPath.get(path);
		if (!e || e.count !== free.length || e.revision !== held.revision) {
			this.heldPasses++;
			e = { count: free.length, revision: held.revision, frontier: heldInkFrontier(free, held) };
			this.heldByPath.set(path, e);
		}
		if (!members || members.size === 0) return e.frontier;
		let groups = this.heldGroups.get(members);
		if (!groups || groups.revision !== held.revision) {
			groups = { revision: held.revision, boxes: new Map() };
			for (const [id, list] of members) {
				let right = -Infinity, bottom = -Infinity;
				for (const s of list) {
					const over = held.over(s.id);
					if (over === null) continue;
					right = Math.max(right, s.bbox.x + s.bbox.width - (over?.x ?? 0));
					bottom = Math.max(bottom, s.bbox.y + s.bbox.height - (over?.y ?? 0));
				}
				if (right > -Infinity) groups.boxes.set(id, { x: right, y: bottom });
			}
			this.heldGroups.set(members, groups);
		}
		let { x, y } = e.frontier;
		for (const [id, b] of groups.boxes) {
			const o = offset(id);
			if (!o) continue;
			if (b.x + o.dx > x) x = b.x + o.dx;
			if (b.y + o.dy > y) y = b.y + o.dy;
		}
		return x === e.frontier.x && y === e.frontier.y ? e.frontier : { x, y };
	}

	private entry(path: string, strokes: readonly InkStroke[]): { count: number; frontier: Extent; left: number } {
		const hit = this.byPath.get(path);
		if (hit && hit.count === strokes.length) return hit;
		this.passes++;
		const next = { count: strokes.length, frontier: inkFrontier(strokes), left: inkLeftReach(strokes) };
		this.byPath.set(path, next);
		return next;
	}

	invalidate(path: string): void {
		this.byPath.delete(path);
		this.heldByPath.delete(path);
	}
}

export interface ExtentInputs {
	readonly scrollRevision?: number;
	readonly granted?: Extent;
	readonly path: string;
	readonly frontier: Extent;
	readonly writtenOn: boolean;
	readonly camX: number;
	readonly camY: number;
	readonly camZoom: number;
	readonly fontZoom: number;
	readonly pinchScale: number;
	readonly cssScale: number;
	readonly cssWidth: number;
	readonly cssHeight: number;
}

export function sameExtentInputs(a: ExtentInputs | null, b: ExtentInputs): boolean {
	return (
		a !== null &&
		a.scrollRevision === b.scrollRevision &&
		a.granted === b.granted &&
		a.path === b.path &&
		a.frontier === b.frontier &&
		a.writtenOn === b.writtenOn &&
		a.camX === b.camX &&
		a.camY === b.camY &&
		a.camZoom === b.camZoom &&
		a.fontZoom === b.fontZoom &&
		a.pinchScale === b.pinchScale &&
		a.cssScale === b.cssScale &&
		a.cssWidth === b.cssWidth &&
		a.cssHeight === b.cssHeight
	);
}
