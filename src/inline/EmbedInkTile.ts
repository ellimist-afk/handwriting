export const TILE_PX = 16_000_000;
export const TILE_PX_MOBILE = 8_000_000;

export interface InkRect { x: number; y: number; w: number; h: number }

export interface InkTile extends InkRect { scale: number; bx: number; by: number; bw: number; bh: number }

export function embedInkUsesTile(readingView: boolean, wholeScale: number, dpr: number): boolean {
	return readingView && wholeScale < dpr;
}

export function embedInkVisible(box: { w: number; h: number }, view: InkRect): InkRect | null {
	const x0 = Math.max(0, view.x), y0 = Math.max(0, view.y);
	const x1 = Math.min(box.w, view.x + view.w), y1 = Math.min(box.h, view.y + view.h);
	if (x1 <= x0 || y1 <= y0) return null;
	return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

export function embedInkTile(
	box: { w: number; h: number },
	view: InkRect,
	scaleOf: (w: number, h: number) => number
): InkTile | null {
	if (!embedInkVisible(box, view)) return null;
	const mx = view.w / 4, my = view.h / 4;
	const x0 = Math.max(0, Math.floor(view.x - mx)), y0 = Math.max(0, Math.floor(view.y - my));
	const x1 = Math.min(box.w, Math.ceil(view.x + view.w + mx)), y1 = Math.min(box.h, Math.ceil(view.y + view.h + my));
	const scale = scaleOf(view.w + view.w / 2, view.h + view.h / 2);
	const bx = Math.floor(x0 * scale), by = Math.floor(y0 * scale);
	const bw = Math.max(1, Math.ceil(x1 * scale) - bx), bh = Math.max(1, Math.ceil(y1 * scale) - by);
	return { x: bx / scale, y: by / scale, w: bw / scale, h: bh / scale, scale, bx, by, bw, bh };
}

export function embedInkTileHolds(tile: InkTile | null, box: { w: number; h: number }, view: InkRect): boolean {
	const seen = embedInkVisible(box, view);
	if (!seen) return true;
	if (!tile) return false;
	return seen.x >= tile.x && seen.y >= tile.y && seen.x + seen.w <= tile.x + tile.w && seen.y + seen.h <= tile.y + tile.h;
}
