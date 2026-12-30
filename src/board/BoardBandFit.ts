import { BAND_MARGIN_FRACTION, BAND_MARGIN_MAX, BAND_MARGIN_MIN } from "../inline/ScrollBand";
import { bandBacking } from "../pdf/PageBand";

export interface BoardRect {
	x0: number;
	y0: number;
	x1: number;
	y1: number;
}

export interface DeviceBox {
	x: number;
	y: number;
	w: number;
	h: number;
}

export interface BandFit {
	backingW: number;
	backingH: number;
	screenW: number;
	screenH: number;
	tx: number;
	ty: number;
	sx: number;
	sy: number;
	budgetCut: boolean;
}

export function bandMarginPx(viewPx: number): number {
	return Math.min(BAND_MARGIN_MAX, Math.max(BAND_MARGIN_MIN, Math.round(viewPx * BAND_MARGIN_FRACTION)));
}

export function bandFor(view: BoardRect, scale: number): BoardRect {
	const mx = bandMarginPx((view.x1 - view.x0) * scale) / scale;
	const my = bandMarginPx((view.y1 - view.y0) * scale) / scale;
	return { x0: Math.floor(view.x0 - mx), y0: Math.floor(view.y0 - my), x1: Math.ceil(view.x1 + mx), y1: Math.ceil(view.y1 + my) };
}

export function bandRegion(band: BoardRect, ink: BoardRect | null): BoardRect | null {
	if (!ink) return null;
	const x0 = Math.max(band.x0, Math.floor(ink.x0));
	const y0 = Math.max(band.y0, Math.floor(ink.y0));
	const x1 = Math.min(band.x1, Math.ceil(ink.x1));
	const y1 = Math.min(band.y1, Math.ceil(ink.y1));
	return x1 > x0 && y1 > y0 ? { x0, y0, x1, y1 } : null;
}

export function wholeLayoutPx(r: BoardRect, dpr: number): BoardRect {
	const down = (v: number): number => Math.floor(v * dpr + 0.01) / dpr;
	const up = (v: number): number => Math.ceil(v * dpr - 0.01) / dpr;
	return { x0: down(r.x0), y0: down(r.y0), x1: up(r.x1), y1: up(r.y1) };
}

export interface DrawnBand {
	band: BoardRect;
	scale: number;
	dpr: number;
}

export function bandNeedsRedraw(last: DrawnBand | null, view: BoardRect, scale: number, dpr: number): boolean {
	if (!last) return true;
	if (Math.abs(last.scale - scale) > 1e-9 * Math.max(1, scale) || last.dpr !== dpr) return true;
	const b = last.band;
	return view.x0 < b.x0 || view.y0 < b.y0 || view.x1 > b.x1 || view.y1 > b.y1;
}

export function fitBand(box: DeviceBox, scale: number, dpr: number, maxPx: number): BandFit | null {
	const screenW = Math.round(box.w);
	const screenH = Math.round(box.h);
	if (!(screenW > 0 && screenH > 0 && scale > 0 && dpr > 0)) return null;
	const k = bandBacking(screenW, screenH, 1, maxPx);
	const budgetCut = k < 1;
	const backingW = budgetCut ? Math.max(1, Math.floor(screenW * k)) : screenW;
	const backingH = budgetCut ? Math.max(1, Math.floor(screenH * k)) : screenH;
	const unit = scale * dpr;
	return {
		backingW,
		backingH,
		screenW,
		screenH,
		tx: (Math.round(box.x) - box.x) / unit,
		ty: (Math.round(box.y) - box.y) / unit,
		sx: screenW / box.w,
		sy: screenH / box.h,
		budgetCut,
	};
}

export function fitTransformCss(fit: BandFit): string {
	return `translate(${fit.tx}px, ${fit.ty}px) scale(${fit.sx}, ${fit.sy})`;
}

export interface BandDrawFrame {
	kx: number;
	ky: number;
	x: number;
	y: number;
	w: number;
	h: number;
}

export function bandDrawFrame(region: BoardRect, fit: BandFit): BandDrawFrame {
	const kx = fit.backingW / ((region.x1 - region.x0) * fit.sx);
	const ky = fit.backingH / ((region.y1 - region.y0) * fit.sy);
	return { kx, ky, x: region.x0 + fit.tx, y: region.y0 + fit.ty, w: fit.backingW / kx, h: fit.backingH / ky };
}

export function bandDiscScreen(frame: BandDrawFrame, dpr: number): { backing: number; dpr: number } {
	return { backing: frame.kx, dpr };
}

export function bandDrawTransform(region: BoardRect, fit: BandFit): [number, number, number, number, number, number] {
	const d = bandDrawFrame(region, fit);
	return [d.kx, 0, 0, d.ky, -d.x * d.kx, -d.y * d.ky];
}
