export const BAND_MARGIN_FRACTION = 0.25;
export const BAND_MARGIN_MIN = 120;
export const BAND_MARGIN_MAX = 320;

export function bandMarginMax(scale = 1, pinch = scale): number {
	if (scale > 0 && scale < 1) return Math.round(BAND_MARGIN_MAX / scale);
	const d = zoomInDivisor(scale, pinch);
	return d > 1 ? Math.round(BAND_MARGIN_MAX / d) : BAND_MARGIN_MAX;
}
export function bandMarginMin(scale = 1, pinch = scale): number {
	const d = zoomInDivisor(scale, pinch);
	return d > 1 ? Math.round(BAND_MARGIN_MIN / d) : BAND_MARGIN_MIN;
}
function zoomInDivisor(scale: number, pinch: number): number {
	if (!(scale > 1 && Number.isFinite(scale))) return 1;
	return pinch > 0 && Number.isFinite(pinch) ? Math.min(scale, pinch) : scale;
}
export const BAND_MOVE_EPSILON = 1;

export interface BandViewport {
	scrollLeft: number;
	scrollTop: number;
	clientWidth: number;
	clientHeight: number;
	scrollWidth: number;
	scrollHeight: number;
	scale?: number;
	pinch?: number;
}

export interface Band {
	left: number;
	top: number;
	width: number;
	height: number;
}

export function emptyBand(): Band {
	return { left: 0, top: 0, width: 0, height: 0 };
}

function reachable(reported: number, viewportEdge: number): number {
	return Math.min(Math.max(reported, viewportEdge), reported + 1);
}

export function bandMargin(clientHeight: number, scale = 1, pinch = scale): number {
	const want = Math.round(clientHeight * BAND_MARGIN_FRACTION);
	return Math.min(bandMarginMax(scale, pinch), Math.max(bandMarginMin(scale, pinch), want));
}

export function bandFor(v: BandViewport): Band {
	if (v.clientWidth <= 0 || v.clientHeight <= 0) return emptyBand();
	const margin = bandMargin(v.clientHeight, v.scale, v.pinch);
	const height = v.clientHeight + margin * 2;
	const bottom = reachable(v.scrollHeight, v.scrollTop + v.clientHeight);
	const top = Math.min(v.scrollTop - margin, bottom - height);
	const hMargin = v.scrollWidth > v.clientWidth ? margin : 0;
	const width = v.clientWidth + hMargin * 2;
	const right = reachable(v.scrollWidth, v.scrollLeft + v.clientWidth);
	const left = Math.min(v.scrollLeft - hMargin, right - width);
	return { left, top, width, height };
}

export function bandCovers(band: Band, v: BandViewport): boolean {
	return (
		band.top <= v.scrollTop &&
		band.left <= v.scrollLeft &&
		band.top + band.height >= v.scrollTop + v.clientHeight &&
		band.left + band.width >= v.scrollLeft + v.clientWidth
	);
}

export function bandNeedsMove(current: Band | null, v: BandViewport): boolean {
	if (!current) return true;
	const want = bandFor(v);
	if (current.width !== want.width || current.height !== want.height) return true;
	const slack = bandMargin(v.clientHeight, v.scale, v.pinch) / 2;
	if (Math.abs(current.top - want.top) >= BAND_MOVE_EPSILON) {
		const above = v.scrollTop - current.top;
		const below = current.top + current.height - (v.scrollTop + v.clientHeight);
		if (above < slack || below < slack) return true;
	}
	if (Math.abs(current.left - want.left) >= BAND_MOVE_EPSILON) {
		const before = v.scrollLeft - current.left;
		const after = current.left + current.width - (v.scrollLeft + v.clientWidth);
		if (before < slack || after < slack) return true;
	}
	return false;
}
