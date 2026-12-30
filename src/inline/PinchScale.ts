import { validCameraScale } from "./ZoomScale";

export const MAX_PINCH_SCALE = 8;
export const MIN_PINCH_SCALE = 0.1;

export const PINCH_GIVE = 1.1;

export const BESIDE_100 = 0.012;

function offBeside100(scale: number): number {
	if (scale === 1 || Math.abs(scale - 1) >= BESIDE_100) return scale;
	return scale < 1 ? 1 - BESIDE_100 : 1 + BESIDE_100;
}

function near(from: number, to: number): boolean {
	return Math.abs(to / from - 1) < BESIDE_100 || Math.abs(to - from) < 0.006;
}

export function tooNear(from: number, to: number): boolean {
	return Math.abs(from - 1) >= BESIDE_100 && near(from, to);
}

const ROUND_100 = 0.03 + 1e-9;

export function landingScale(from: number, painted: number, floor = MIN_PINCH_SCALE, _canvas = false): number {
	const at = clampPinchScale(painted, Math.min(floor, from)), off = Math.abs(at - 1);
	if (at !== 1 && from !== 1 && from <= MAX_PINCH_SCALE && near(from, at)) return from;
	return off < BESIDE_100 || (off <= ROUND_100 && Math.abs(from - 1) > ROUND_100) ? 1 : at;
}

export function clampPinchScale(scale: number, floor = MIN_PINCH_SCALE, preview = false): number {
 const ceiling = preview ? MAX_PINCH_SCALE * PINCH_GIVE : MAX_PINCH_SCALE;
 const bottom = MIN_PINCH_SCALE;
 const min = validCameraScale(floor) ? Math.min(bottom, floor) : bottom;
 return validCameraScale(scale) ? Math.max(min, Math.min(ceiling, scale)) : 1;
}

export function clampToReachable(
 bounds: InkFitBounds | null,
 origin: { originLeftNote: number; originTopNote: number },
): InkFitBounds | null {
 if (!bounds) return null;
 const { originLeftNote: minX, originTopNote: minY } = origin;
 if (![bounds.x, bounds.y, bounds.width, bounds.height, minX, minY].every(Number.isFinite)) return null;
 if (bounds.width < 0 || bounds.height < 0) return null;
 const right = bounds.x + bounds.width, bottom = bounds.y + bounds.height;
 const x = Math.max(bounds.x, minX), y = Math.max(bounds.y, minY);
 if (right < x || bottom < y) return null;
 return { x, y, width: right - x, height: bottom - y };
}

export interface InkFitBounds { x:number; y:number; width:number; height:number; }
export type InkFitPlan = { kind:"fit"; zoom:number } | { kind:"empty"; zoom:1 } | { kind:"unrepresentable" };
export const MAX_VIEWPORT_LAYOUT = 8_000_000;
export function fitInkBounds(g:{bounds:InkFitBounds|null; viewportWidthScreen:number; viewportHeightScreen:number; externalScale:number; fontZoom:number; marginScreen:number; zoomNow?:number}):InkFitPlan {
 const {bounds:b,viewportWidthScreen:w,viewportHeightScreen:h,externalScale:e,fontZoom:f}=g;
 if (![w,h,e,f].every(n=>Number.isFinite(n)&&n>0) || !Number.isFinite(g.marginScreen)||g.marginScreen<0) return {kind:"unrepresentable"};
 if (!b) return {kind:"empty",zoom:1};
 if (![b.x,b.y,b.width,b.height,b.x+b.width,b.y+b.height].every(Number.isFinite)||b.width<0||b.height<0) return {kind:"unrepresentable"};
 const margin=Math.min(g.marginScreen,w/4,h/4);
 const plan=offBeside100(Math.min(1,(w-2*margin)/(Math.max(1,b.width)*e*f),(h-2*margin)/(Math.max(1,b.height)*e*f)));
 const now=g.zoomNow??plan,zoom=tooNear(now,plan)&&b.width*e*f*now<=w&&b.height*e*f*now<=h?now:plan;
 if (!validCameraScale(zoom,w/e,h/e)||Math.max(w/(e*zoom),h/(e*zoom),Math.abs(b.x*f),Math.abs(b.y*f),(b.x+b.width)*f,(b.y+b.height)*f)>MAX_VIEWPORT_LAYOUT) return {kind:"unrepresentable"};
 return {kind:"fit",zoom};
}

export function pinchScale(referenceScale: number, ratio: number, floor = MIN_PINCH_SCALE, preview = false): number {
	if (!Number.isFinite(referenceScale) || referenceScale <= 0) return 1;
	const lower = Math.min(floor, referenceScale);
	if (!Number.isFinite(ratio) || ratio <= 0) return clampPinchScale(referenceScale, lower, preview);
	const next = referenceScale * ratio;
	return clampPinchScale(Math.abs(next - 1) < 1e-9 ? 1 : next, lower, preview);
}

export function counterSizePercent(scale: number, floor: number): number {
	const k = clampPinchScale(scale, floor);
	return 100 / k;
}

export function anchoredScroll(
	startScroll: number,
	startOffset: number,
	fromScale: number,
	toScale: number
): number {
	if (!Number.isFinite(startScroll) || !Number.isFinite(startOffset)) return 0;
	if (!Number.isFinite(fromScale) || fromScale <= 0) return startScroll;
	if (!Number.isFinite(toScale) || toScale <= 0) return startScroll;
	const next = startScroll + startOffset * (1 / fromScale - 1 / toScale);
	return Number.isFinite(next) ? Math.max(0, next) : 0;
}

export const PINCH_SLOP_PX = 12;

export interface PinchPoint {
	x: number;
	y: number;
}

export function pinchSpread(a: PinchPoint, b: PinchPoint): number {
	const dx = b.x - a.x;
	const dy = b.y - a.y;
	const d = Math.hypot(dx, dy);
	return Number.isFinite(d) ? d : 0;
}

export function pinchMidpoint(a: PinchPoint, b: PinchPoint): PinchPoint {
	return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

export function pinchEngaged(startSpread: number, currentSpread: number): boolean {
	if (!Number.isFinite(startSpread) || !Number.isFinite(currentSpread)) return false;
	return Math.abs(currentSpread - startSpread) >= PINCH_SLOP_PX;
}

export function pinchRatio(startSpread: number, currentSpread: number): number {
	if (!Number.isFinite(startSpread) || startSpread < 1) return 1;
	if (!Number.isFinite(currentSpread) || currentSpread <= 0) return 1;
	return currentSpread / startSpread;
}
