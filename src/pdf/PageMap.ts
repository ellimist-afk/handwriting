import type { BBox } from "../ink/Stroke";

export interface PageBox {
	pageNumber: number;
	leftPx: number;
	topPx: number;
	widthPx: number;
	heightPx: number;
}

export interface PagePoint {
	pageNumber: number;
	x: number;
	y: number;
}

export function pageSizePt(box: PageBox, scale: number): { w: number; h: number } | null {
	if (!Number.isFinite(scale) || scale <= 0) return null;
	return { w: box.widthPx / scale, h: box.heightPx / scale };
}

export function toPagePoint(box: PageBox, scale: number, contentX: number, contentY: number): PagePoint | null {
	if (!Number.isFinite(scale) || scale <= 0) return null;
	return {
		pageNumber: box.pageNumber,
		x: (contentX - box.leftPx) / scale,
		y: (contentY - box.topPx) / scale,
	};
}

export interface PageRoom {
	minX: number;
	maxX: number;
	minY: number;
	maxY: number;
}

export function pageRoom(boxes: readonly BBox[], page: { w: number; h: number }): PageRoom {
	const room: PageRoom = { minX: -Infinity, maxX: Infinity, minY: -Infinity, maxY: Infinity };
	for (const b of boxes) {
		const left = -b.x, right = page.w - (b.x + b.width), top = -b.y, bottom = page.h - (b.y + b.height);
		room.minX = Math.max(room.minX, Math.min(0, left, right));
		room.maxX = Math.min(room.maxX, Math.max(0, left, right));
		room.minY = Math.max(room.minY, Math.min(0, top, bottom));
		room.maxY = Math.min(room.maxY, Math.max(0, top, bottom));
	}
	return room;
}

const dragRooms = new WeakMap<object, PageRoom>();

export function dragRoom(drag: object, box: PageBox, scale: number, moving: () => readonly BBox[]): PageRoom {
	let room = dragRooms.get(drag);
	if (!room) {
		room = pageRoom(moving(), pageSizePt(box, scale) ?? { w: Infinity, h: Infinity });
		dragRooms.set(drag, room);
	}
	return room;
}

export function stepInRoom(total: number, d: number, min: number, max: number): number {
	const slack = 1e-6;
	if (total + d > max + slack) return max - total;
	if (total + d < min - slack) return min - total;
	return d;
}

export function fromPagePoint(box: PageBox, scale: number, x: number, y: number): { x: number; y: number } {
	return { x: box.leftPx + x * scale, y: box.topPx + y * scale };
}

export function boxContains(box: PageBox, contentX: number, contentY: number): boolean {
	return (
		contentX >= box.leftPx &&
		contentX <= box.leftPx + box.widthPx &&
		contentY >= box.topPx &&
		contentY <= box.topPx + box.heightPx
	);
}

export function pageAt(boxes: readonly PageBox[], contentX: number, contentY: number): PageBox | null {
	let best: PageBox | null = null;
	let bestDist = Infinity;
	for (const box of boxes) {
		if (boxContains(box, contentX, contentY)) return box;
		const above = box.topPx - contentY;
		const below = contentY - (box.topPx + box.heightPx);
		const dx = Math.max(0, box.leftPx - contentX, contentX - (box.leftPx + box.widthPx));
		const dist = Math.hypot(dx, Math.max(0, above, below));
		if (dist < bestDist) {
			bestDist = dist;
			best = box;
		}
	}
	return best;
}

export function strokePage(boxes: readonly PageBox[], firstX: number, firstY: number): PageBox | null {
	return pageAt(boxes, firstX, firstY);
}

export function livePages(boxes: readonly PageBox[], hasCanvas: (page: number) => boolean): PageBox[] {
	return boxes.filter((b) => hasCanvas(b.pageNumber));
}

export function snipViewport(
	b: { x: number; y: number; width: number; height: number },
	padPt: number,
	wPt: number,
	hPt: number,
	pxPerPt: number,
	capPx: number
): { x0: number; y0: number; x1: number; y1: number; scale: number } | null {
	if (!(wPt > 0) || !(hPt > 0)) return null;
	return cappedCrop(
		Math.max(0, b.x - padPt),
		Math.max(0, b.y - padPt),
		Math.min(wPt, b.x + b.width + padPt),
		Math.min(hPt, b.y + b.height + padPt),
		pxPerPt,
		capPx
	);
}

export function noteSnipViewport(
	b: { x: number; y: number; width: number; height: number },
	padPt: number,
	pxPerPt: number,
	capPx: number
): { x0: number; y0: number; x1: number; y1: number; scale: number } | null {
	return cappedCrop(b.x - padPt, b.y - padPt, b.x + b.width + padPt, b.y + b.height + padPt, pxPerPt, capPx);
}

function cappedCrop(
	x0: number,
	y0: number,
	x1: number,
	y1: number,
	pxPerPt: number,
	capPx: number
): { x0: number; y0: number; x1: number; y1: number; scale: number } | null {
	if (!(pxPerPt > 0) || !(capPx > 0)) return null;
	if (!(x1 > x0) || !(y1 > y0)) return null;
	let scale = pxPerPt;
	const area = (x1 - x0) * scale * ((y1 - y0) * scale);
	if (area > capPx) {
		scale *= Math.sqrt(capPx / area);
		scale = Math.min(
			Math.max(1, Math.floor((x1 - x0) * scale)) / (x1 - x0),
			Math.max(1, Math.floor((y1 - y0) * scale)) / (y1 - y0)
		);
	}
	return { x0, y0, x1, y1, scale };
}
