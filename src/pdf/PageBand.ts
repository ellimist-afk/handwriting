import { Band, BandViewport } from "../inline/ScrollBand";

export type { Band, BandViewport };
export { bandCovers, bandFor, bandMargin, bandNeedsMove } from "../inline/ScrollBand";

export interface PageRect {
	leftPx: number;
	topPx: number;
	widthPx: number;
	heightPx: number;
}

export interface PageBandBox {
	left: number;
	top: number;
	width: number;
	height: number;
}

export function wholePage(page: PageRect): PageBandBox {
	return { left: 0, top: 0, width: page.widthPx, height: page.heightPx };
}

export interface ScrollerSize {
	clientWidth: number;
	clientHeight: number;
	scrollWidth: number;
	scrollHeight: number;
}

export function scrollerSizeOf(scroller: ScrollerSize): ScrollerSize {
	return {
		clientWidth: scroller.clientWidth || 0,
		clientHeight: scroller.clientHeight || 0,
		scrollWidth: scroller.scrollWidth || 0,
		scrollHeight: scroller.scrollHeight || 0,
	};
}

export function viewportAt(size: ScrollerSize, scrollLeft: number, scrollTop: number): BandViewport {
	return {
		scrollLeft: scrollLeft || 0,
		scrollTop: scrollTop || 0,
		clientWidth: size.clientWidth,
		clientHeight: size.clientHeight,
		scrollWidth: size.scrollWidth,
		scrollHeight: size.scrollHeight,
	};
}

export function pageBandFor(band: Band, page: PageRect): PageBandBox | null {
	if (page.widthPx <= 0 || page.heightPx <= 0) return null;
	if (band.width <= 0 || band.height <= 0) return null;
	const l = Math.max(band.left, page.leftPx);
	const t = Math.max(band.top, page.topPx);
	const r = Math.min(band.left + band.width, page.leftPx + page.widthPx);
	const b = Math.min(band.top + band.height, page.topPx + page.heightPx);
	if (r <= l || b <= t) return null;
	const left = Math.max(0, Math.floor(l - page.leftPx));
	const top = Math.max(0, Math.floor(t - page.topPx));
	const right = Math.min(page.widthPx, Math.ceil(r - page.leftPx));
	const bottom = Math.min(page.heightPx, Math.ceil(b - page.topPx));
	if (right <= left || bottom <= top) return null;
	return { left, top, width: right - left, height: bottom - top };
}

export function bandBacking(width: number, height: number, dpr: number, maxPx: number): number {
	const d = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
	const px = width * height;
	if (px <= 0) return d;
	return px * d * d <= maxPx ? d : Math.sqrt(maxPx / px);
}
