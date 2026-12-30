import { InkStroke } from "../ink/Stroke";
import { visualToNote } from "./ZoomScale";
import { alreadyMoved, forgetMove } from "./NoteRename";

export const EXTENT_CHUNK = 256;
export const EXTENT_HEADROOM = 256;
export const EXTENT_MARGIN = 120;

export interface Extent {
	readonly x: number;
	readonly y: number;
}

export const ZERO_EXTENT: Extent = Object.freeze({ x: 0, y: 0 });

interface ScrollRoom {
	left: number; top: number; width: number; height: number;
	nativeWidth?: number; nativeHeight?: number;
	edgeX: number; edgeY: number; origin: { left: number; top: number };
	fontZoom: number; pinchScale: number;
}

export class ScrollExpansionDemand {
	revision = 0;
	private path = "";
	private enabled = false;
	private left = 0;
	private top = 0;
	private pendingX = false;
	private pendingY = false;
	private room: ScrollRoom | null = null;
	private rebased = false;

	sample(path: string, enabled: boolean, left: number, top: number): number {
		if (path !== this.path || enabled !== this.enabled) {
			this.path = path; this.enabled = enabled; this.room = null;
			this.pendingX = this.pendingY = enabled;
			this.revision++;
		} else if (enabled && this.room) {
			const r = this.room;
			const x = left > this.left && r.edgeX - left - (r.nativeWidth ?? r.width) < r.width / 4;
			const y = top > this.top && r.edgeY - top - (r.nativeHeight ?? r.height) < r.height / 4;
			if ((x && !this.pendingX) || (y && !this.pendingY)) this.revision++;
			this.pendingX ||= x; this.pendingY ||= y;
		}
		this.left = left; this.top = top;
		return this.revision;
	}

 rebase(left:number,top:number,preserveDemand=false):void {
  this.left=left; this.top=top;
  this.rebased=true;
  if(this.room && !preserveDemand) { this.pendingX=false; this.pendingY=false; }
 }

	reserve(next: ScrollRoom, navigation?: { left: number; top: number }): Extent {
		if (!this.enabled || next.width <= 0 || next.height <= 0 || next.fontZoom <= 0) return ZERO_EXTENT;
		const old = this.room;
		const resized = !old || old.fontZoom !== next.fontZoom || old.pinchScale !== next.pinchScale;
		const x = this.pendingX || !old || (!this.rebased && (resized || old.width !== next.width));
		const y = this.pendingY || !old || (!this.rebased && (resized || old.height !== next.height));
		this.rebased = false;
		this.room = next;
		this.pendingX = this.pendingY = false;
		const nativeWidth = next.nativeWidth ?? next.width;
		const nativeHeight = next.nativeHeight ?? next.height;
		const strandedX = !!old && (resized || old.width !== next.width) && next.edgeX <= nativeWidth;
		const strandedY = !!old && (resized || old.height !== next.height) && next.edgeY <= nativeHeight;
		const left = navigation && Number.isFinite(navigation.left) ? Math.max(next.left, navigation.left) : next.left;
		const top = navigation && Number.isFinite(navigation.top) ? Math.max(next.top, navigation.top) : next.top;
		return {
			x: Math.max(strandedX ? Math.max(0, (nativeWidth + next.width - next.origin.left) / next.fontZoom) : 0,
				(x || left > next.left) && next.edgeX - left - nativeWidth < next.width
					? Math.max(0, (left + nativeWidth + next.width - next.origin.left) / next.fontZoom) : 0),
			y: Math.max(strandedY ? Math.max(0, (nativeHeight + next.height - next.origin.top) / next.fontZoom) : 0,
				(y || top > next.top) && next.edgeY - top - nativeHeight < next.height
					? Math.max(0, (top + nativeHeight + next.height - next.origin.top) / next.fontZoom) : 0),
		};
	}

	applied(edgeX: number, edgeY: number): void {
		if (!this.room) return;
		this.room.edgeX = Math.max(this.room.edgeX, edgeX);
		this.room.edgeY = Math.max(this.room.edgeY, edgeY);
	}
}

export function grownAxis(current: number, needed: number): number {
	if (!Number.isFinite(needed) || needed <= 0 || needed <= current - EXTENT_MARGIN) {
		return current;
	}
	const next = Math.ceil((needed + EXTENT_HEADROOM) / EXTENT_CHUNK) * EXTENT_CHUNK;
	return Math.max(current, next);
}

export function grownExtent(current: Extent, needed: Extent): Extent {
	const x = grownAxis(current.x, needed.x);
	const y = grownAxis(current.y, needed.y);
	return x === current.x && y === current.y ? current : { x, y };
}

export function reachedExtent(e: Extent, reach: Extent): Extent {
	const x = Number.isFinite(reach.x) && reach.x > e.x ? reach.x : e.x;
	const y = Number.isFinite(reach.y) && reach.y > e.y ? reach.y : e.y;
	return x === e.x && y === e.y ? e : { x, y };
}

export function extentClaim(g: {
	ink: Extent;
	inkX: number;
	zoom: Extent;
	writeRoom: Extent;
	scroll: Extent;
	infiniteCanvas: boolean;
}): { needed: Extent; reach: Extent } {
	if (g.infiniteCanvas) {
		return {
			needed: { x: Math.max(g.inkX, g.zoom.x, g.scroll.x), y: Math.max(g.ink.y, g.zoom.y, g.writeRoom.y, g.scroll.y) },
			reach: ZERO_EXTENT,
		};
	}
	const needed = { x: Math.max(g.zoom.x, g.scroll.x), y: Math.max(g.zoom.y, g.writeRoom.y, g.scroll.y) };
	return {
		needed,
		reach: { x: Number.isFinite(needed.x) ? g.inkX : 0, y: Number.isFinite(needed.y) ? g.ink.y : 0 },
	};
}

export function inkClaimX(g: {
	frontierX: number;
	originLeft: number;
	clientWidth: number;
	fontZoom: number;
	infiniteCanvas: boolean;
}): number {
	if (g.infiniteCanvas) return g.frontierX;
	if (!Number.isFinite(g.frontierX) || g.frontierX <= 0 || !Number.isFinite(g.fontZoom) || g.fontZoom <= 0) return 0;
	return g.originLeft + g.frontierX * g.fontZoom > g.clientWidth ? g.frontierX : 0;
}

export function infiniteCanvasStartX(g: { clientWidth: number; originLeft: number; fontZoom: number }): number {
	if (!Number.isFinite(g.clientWidth) || g.clientWidth <= 0 || !Number.isFinite(g.fontZoom) || g.fontZoom <= 0) return 0;
	return Math.max(0, (2 * g.clientWidth - g.originLeft) / g.fontZoom);
}

export function onScreenFloorX(g: {
	scrollLeft: number;
	clientWidth: number;
	originLeft: number;
	fontZoom: number;
}): number {
	if (!Number.isFinite(g.scrollLeft) || g.scrollLeft <= 0 || !Number.isFinite(g.fontZoom) || g.fontZoom <= 0) return 0;
	const needed = (g.scrollLeft + g.clientWidth + 1 - g.originLeft) / g.fontZoom;
	return needed <= 0 ? 0 : Math.ceil(needed / EXTENT_CHUNK) * EXTENT_CHUNK;
}

export function shrunkAxis(current: number, needed: number, floor: number): { value: number; complete: boolean } {
	const settled = grownAxis(0, needed);
	const held = Number.isFinite(floor) && floor > settled ? floor : settled;
	return { value: Math.min(current, held), complete: held === settled || current <= settled };
}

export const SHRINK_SCROLL_IDLE_MS = 250;

export function inkFrontier(strokes: readonly InkStroke[]): Extent {
	let x = 0;
	let y = 0;
	for (const s of strokes) {
		const right = s.bbox.x + s.bbox.width;
		const bottom = s.bbox.y + s.bbox.height;
		if (right > x) x = right;
		if (bottom > y) y = bottom;
	}
	return { x, y };
}

export interface HeldInk {
	readonly revision: number;
	over(id: string): Extent | null | undefined;
}

interface Holds {
	revision: number;
	over: Map<string, Extent | null>;
	unmeasured: InkStroke[];
	moved: Map<string, { stroke: InkStroke; floor: Extent }>;
	places: Map<string, Array<{ right: number; bottom: number; reach: Extent }>>;
}

const PLACES_KEPT = 64;

function overNow(h: Holds, id: string): Extent | null | undefined {
	const m = h.moved.get(id);
	if (!m) return h.over.get(id);
	const b = m.stroke.bbox;
	return { x: Math.max(0, b.x + b.width - m.floor.x), y: Math.max(0, b.y + b.height - m.floor.y) };
}

function reachOf(s: InkStroke, over: Extent | null | undefined): Extent {
	if (over === null) return ZERO_EXTENT;
	return { x: s.bbox.x + s.bbox.width - (over?.x ?? 0), y: s.bbox.y + s.bbox.height - (over?.y ?? 0) };
}

export function heldInkFrontier(strokes: readonly InkStroke[], held: HeldInk): Extent {
	let x = 0;
	let y = 0;
	for (const s of strokes) {
		const over = held.over(s.id);
		if (over === null) continue;
		const right = s.bbox.x + s.bbox.width - (over?.x ?? 0);
		const bottom = s.bbox.y + s.bbox.height - (over?.y ?? 0);
		if (right > x) x = right;
		if (bottom > y) y = bottom;
	}
	return { x, y };
}

export function inkLeftReach(strokes: readonly InkStroke[]): number {
	let reach = 0;
	for (const s of strokes) if (-s.bbox.x > reach) reach = -s.bbox.x;
	return Number.isFinite(reach) ? reach : 0;
}

export function leftReserve(_g: { reachNote: number; naturalMargin: number; fontZoom: number }): number {
	return 0;
}

export function surfaceOriginInScroller(g: {
	contentLeftVisual: number;
	documentTopVisual: number;
	scrollRectLeft: number;
	scrollRectTop: number;
	scrollLeft: number;
	scrollTop: number;
	scale: number;
}): { left: number; top: number } {
	return {
		left: visualToNote(g.contentLeftVisual - g.scrollRectLeft, g.scale) + g.scrollLeft,
		top: visualToNote(g.documentTopVisual - g.scrollRectTop, g.scale) + g.scrollTop,
	};
}

export function zoomFrontier(g: {
	clientWidth: number;
	clientHeight: number;
	contentBottom: number;
	origin: { left: number; top: number };
	pinchScale: number;
	fontZoom: number;
}): Extent {
	const k = g.pinchScale;
	if (!Number.isFinite(k) || k <= 1 || g.fontZoom <= 0) return ZERO_EXTENT;
	const over = 1 - 1 / k;
	const x = (g.clientWidth * (1 + over) - g.origin.left) / g.fontZoom;
	const y = (g.contentBottom + g.clientHeight * over - g.origin.top) / g.fontZoom;
	return { x: Math.max(0, x), y: Math.max(0, y) };
}

export const WRITE_FRONTIER_VIEWPORT_FRACTION = 0.75;

export function writeFrontierApplies(g: {
	writtenOn: boolean;
	pinchScale: number;
}): boolean {
	return g.writtenOn || g.pinchScale < 1;
}

export function writeFrontier(g: {
	clientHeight: number;
	contentBottom: number;
	origin: { top: number };
	fontZoom: number;
}): Extent {
	if (!Number.isFinite(g.fontZoom) || g.fontZoom <= 0) return ZERO_EXTENT;
	const y =
		(g.contentBottom + g.clientHeight * WRITE_FRONTIER_VIEWPORT_FRACTION - g.origin.top) /
		g.fontZoom;
	return { x: 0, y: Math.max(0, y) };
}

export function spacerPosition(
	origin: { left: number; top: number },
	extent: Extent
): { left: number; top: number } {
	return {
		left: Math.round(origin.left + extent.x),
		top: Math.round(origin.top + extent.y),
	};
}

export function isScrollableOverflow(value: string): boolean {
	const v = value.trim().toLowerCase();
	return v === "auto" || v === "scroll" || v === "overlay";
}

export const HSCROLL_AXIS_CLASS = "handwriting-hscroll-axis";

export class ScrollAxisGuard {
	private on = false;

	get patched(): boolean {
		return this.on;
	}

	assert(el: HTMLElement, computedOverflowX: string): void {
		if (this.on) return;
		if (isScrollableOverflow(computedOverflowX)) return;
		el.classList.add(HSCROLL_AXIS_CLASS);
		this.on = true;
	}

	restore(el: HTMLElement): void {
		if (!this.on) return;
		this.on = false;
		el.classList.remove(HSCROLL_AXIS_CLASS);
	}
}

export class SurfaceExtents {
	private byPath = new Map<string, Extent>();
	private owedX = new Map<string, number>();
	private owedGeneration = 0;
	private shrinks = new Map<string, number>();
	private cleared = new Set<string>();
	private held = new Map<string, Holds>();
	private heldRevision = 0;

	get(path: string): Extent {
		return this.byPath.get(path) ?? ZERO_EXTENT;
	}

	drewInk(path: string, strokes: readonly InkStroke[]): void {
		if (strokes.length === 0) return;
		const h = this.holdsOf(path);
		for (const s of strokes) {
			h.over.set(s.id, null);
			h.unmeasured.push(s);
		}
		h.revision = ++this.heldRevision;
	}

	cutInk(path: string, parent: string, pieces: readonly InkStroke[]): void {
		const h = this.held.get(path);
		if (!h) return;
		const over = overNow(h, parent);
		if (over === undefined) return;
		for (const p of pieces) {
			if (p.id === parent) continue;
			h.over.set(p.id, over);
			if (over === null) h.unmeasured.push(p);
		}
		h.revision = ++this.heldRevision;
	}

	replacedInk(path: string, was: InkStroke, now: readonly InkStroke[]): void {
		if (now.length === 0) return;
		const h = this.holdsOf(path);
		const over = overNow(h, was.id);
		for (const s of now) {
			if (over === null) {
				h.over.set(s.id, null);
				h.unmeasured.push(s);
			} else h.moved.set(s.id, { stroke: s, floor: reachOf(was, over) });
		}
		h.revision = ++this.heldRevision;
	}

	movingInk(path: string, ids: readonly string[], strokes: readonly InkStroke[], sameDrag = false): void {
		if (ids.length === 0) return;
		const wanted = new Set(ids);
		const h = this.holdsOf(path);
		for (const s of strokes) {
			if (!wanted.has(s.id)) continue;
			const reach = reachOf(s, overNow(h, s.id));
			let at = h.places.get(s.id);
			if (!at) h.places.set(s.id, (at = []));
			if (!sameDrag || at.length === 0) {
				at.push({ right: s.bbox.x + s.bbox.width, bottom: s.bbox.y + s.bbox.height, reach });
				if (at.length > PLACES_KEPT) at.shift();
			}
			h.moved.set(s.id, { stroke: s, floor: reach });
		}
		h.revision = ++this.heldRevision;
	}

	measureDrawnInk(path: string, room: Extent | null, shown: (s: InkStroke) => Extent = () => ZERO_EXTENT): void {
		const h = this.held.get(path);
		if (!h || (h.unmeasured.length === 0 && h.moved.size === 0)) return;
		if (room && !(Number.isFinite(room.x) && Number.isFinite(room.y))) return;
		const hold = (s: InkStroke, floor: Extent | null): void => {
			let x = 0, y = 0;
			if (room) {
				const c = shown(s), cx = Number.isFinite(c.x) ? c.x : 0, cy = Number.isFinite(c.y) ? c.y : 0;
				x = Math.max(0, s.bbox.x + s.bbox.width + cx - Math.max(room.x, floor ? floor.x + cx : 0));
				y = Math.max(0, s.bbox.y + s.bbox.height + cy - Math.max(room.y, floor ? floor.y + cy : 0));
			}
			if (x > 0 || y > 0) h.over.set(s.id, { x, y });
			else h.over.delete(s.id);
		};
		for (const s of h.unmeasured) if (h.over.get(s.id) === null && !h.moved.has(s.id)) hold(s, null);
		for (const [id, m] of h.moved) {
			const right = m.stroke.bbox.x + m.stroke.bbox.width, bottom = m.stroke.bbox.y + m.stroke.bbox.height;
			let fx = m.floor.x, fy = m.floor.y;
			for (const p of h.places.get(id) ?? []) {
				if (Math.abs(p.right - right) <= 1e-6) fx = Math.max(fx, p.reach.x);
				if (Math.abs(p.bottom - bottom) <= 1e-6) fy = Math.max(fy, p.reach.y);
			}
			hold(m.stroke, { x: fx, y: fy });
		}
		h.unmeasured = [];
		h.moved.clear();
		h.revision = ++this.heldRevision;
		if (h.over.size === 0 && h.places.size === 0) this.held.delete(path);
	}

	heldInk(path: string): HeldInk | null {
		const h = this.held.get(path);
		if (!h || (h.over.size === 0 && h.moved.size === 0)) return null;
		return { revision: h.revision, over: (id) => overNow(h, id) };
	}

	private holdsOf(path: string): Holds {
		let h = this.held.get(path);
		if (!h) this.held.set(path, (h = { revision: 0, over: new Map(), unmeasured: [], moved: new Map(), places: new Map() }));
		return h;
	}

	grow(path: string, needed: Extent, reach: Extent = ZERO_EXTENT): Extent {
		const current = this.get(path);
		const next = reachedExtent(grownExtent(current, needed), reach);
		if (next !== current) this.byPath.set(path, next);
		return next;
	}

	oweShrinkX(path: string): void {
		if (this.get(path).x > 0) this.owedX.set(path, ++this.owedGeneration);
	}

	oweShrinkXForClear(path: string): void {
		if (this.get(path).x <= 0) return;
		this.owedX.set(path, ++this.owedGeneration);
		this.cleared.add(path);
	}

	shrinkIsClear(path: string): boolean {
		return this.cleared.has(path);
	}

	oweShrinkXEverywhere(): void {
		for (const [path, extent] of this.byPath) if (extent.x > 0) this.owedX.set(path, ++this.owedGeneration);
	}

	owesShrinkX(path: string): boolean {
		return this.owedX.has(path);
	}

	shrinkDue(path: string): number | undefined {
		return this.owedX.get(path);
	}

	settleShrinkX(path: string): void {
		this.owedX.delete(path);
		this.cleared.delete(path);
	}

	shrinkCount(path: string): number {
		return this.shrinks.get(path) ?? 0;
	}

	shrinkX(path: string, x: number): Extent {
		const current = this.get(path);
		if (!Number.isFinite(x) || x >= current.x) return current;
		const next = { x: Math.max(0, x), y: current.y };
		this.byPath.set(path, next);
		this.shrinks.set(path, this.shrinkCount(path) + 1);
		return next;
	}

	handleRename(oldPath: string, newPath: string): void {
		if (alreadyMoved(this, oldPath, newPath)) return;
		const held = this.held.get(oldPath);
		if (held) {
			this.held.delete(oldPath);
			const into = this.holdsOf(newPath);
			for (const [id, over] of held.over) into.over.set(id, over);
			into.unmeasured.push(...held.unmeasured);
			for (const [id, m] of held.moved) into.moved.set(id, m);
			for (const [id, at] of held.places) into.places.set(id, [...(into.places.get(id) ?? []), ...at].slice(-PLACES_KEPT));
			into.revision = ++this.heldRevision;
		}
		const moved = this.byPath.get(oldPath);
		if (!moved) return;
		this.byPath.delete(oldPath);
		const owed = this.owedX.get(oldPath);
		if (owed !== undefined) { this.owedX.delete(oldPath); this.owedX.set(newPath, Math.max(owed, this.owedX.get(newPath) ?? owed)); }
		const shrinks = this.shrinks.get(oldPath);
		if (shrinks !== undefined) { this.shrinks.delete(oldPath); this.shrinks.set(newPath, Math.max(shrinks, this.shrinkCount(newPath))); }
		if (this.cleared.delete(oldPath)) this.cleared.add(newPath);
		const existing = this.byPath.get(newPath);
		this.byPath.set(
			newPath,
			existing
				? { x: Math.max(existing.x, moved.x), y: Math.max(existing.y, moved.y) }
				: moved
		);
	}

	handleDelete(path: string): void {
		forgetMove(this, path);
		this.byPath.delete(path);
		this.owedX.delete(path);
		this.shrinks.delete(path);
		this.cleared.delete(path);
		this.held.delete(path);
	}
}

export const surfaceExtents = new SurfaceExtents();
