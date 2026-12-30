import { PenStyle, pressureSensitivityEnabled, widthForPressure } from "./PenStyle";
import { smoothSegments } from "./Smoothing";
import { InkPoint } from "./Stroke";
import { RibbonPt, flattenSegmentHw } from "./Ribbon";

export interface ShapeParams {
	pressureAlpha: number;
	velocityAlpha: number;
	thinningK: number;
	minVelocityFactor: number;
	taperWidths: number;
	taperMaxShare: number;
	tipFloor: number;
	liftHoldRatio: number;
	exp7TipTaper: boolean;
	edgeSlope: number;
}

export const RIBBON_EDGE_SLOPE = 0.5;

export const PEN_SHAPE: ShapeParams = {
	pressureAlpha: 0.4,
	velocityAlpha: 0.3,
	thinningK: 0.18,
	minVelocityFactor: 0.65,
	taperWidths: 2.4,
	taperMaxShare: 0.18,
	tipFloor: 0.12,
	liftHoldRatio: 0.35,
	exp7TipTaper: false,
	edgeSlope: RIBBON_EDGE_SLOPE,
};

let shapingOn = true;

export function setInkShaping(on: boolean): void {
	shapingOn = on;
}

export function inkShapingEnabled(): boolean {
	return shapingOn;
}

export function centerlineSmoothed(flat: boolean): boolean {
	return flat || shapingOn;
}

function taperEase(u: number, tipFloor: number): number {
	const c = Math.min(1, Math.max(0, u));
	const s = c * c * (3 - 2 * c);
	return tipFloor + (1 - tipFloor) * s;
}

export function shapedHalfWidths(
	points: readonly InkPoint[],
	style: PenStyle,
	params: ShapeParams = PEN_SHAPE
): number[] {
	const out: number[] = [];
	if (points.length === 0) return out;
	const last = points.length - 1;
	const held =
		style.pressureProfile === "exp7" &&
		pressureSensitivityEnabled() &&
		params.liftHoldRatio > 0 &&
		last > 1 &&
		points[last]!.pressure <= params.liftHoldRatio * points[last - 1]!.pressure;
	const capped = edgeSlopeFor(style, params);
	let pHat = points[0]!.pressure;
	let vHat = 0;
	let prev = points[0]!;
	for (let i = 0; i < points.length; i++) {
		const pt = points[i]!;
		let d = 0;
		if (i > 0) {
			d = Math.hypot(pt.x - prev.x, pt.y - prev.y);
			const dt = Math.max(1, pt.t - prev.t);
			vHat += params.velocityAlpha * (d / dt - vHat);
			const pressure = held && i === last ? prev.pressure : pt.pressure;
			pHat += params.pressureAlpha * (pressure - pHat);
		}
		const f = Math.max(params.minVelocityFactor, 1 / (1 + params.thinningK * vHat));
		const hw = (widthForPressure(style, pHat) / 2) * f;
		out.push(i > 0 && capped ? capEdge(hw, out[i - 1]!, d, params.edgeSlope) : hw);
		prev = pt;
	}
	return out;
}

function edgeSlopeFor(style: PenStyle, params: ShapeParams): boolean {
	return style.pressureProfile === "exp7" && pressureSensitivityEnabled() && Number.isFinite(params.edgeSlope);
}

function capEdge(hw: number, previous: number, d: number, slope: number): number {
	const room = slope * d;
	return Math.min(previous + room, Math.max(previous - room, hw));
}

export function applyEndTaper(
	pts: RibbonPt[],
	style: PenStyle,
	params: ShapeParams = PEN_SHAPE
): void {
	const n = pts.length;
	if (n < 2) return;
	if (style.pressureProfile === "exp7" && pressureSensitivityEnabled() && !params.exp7TipTaper) return;
	const arc: number[] = [0];
	for (let i = 1; i < n; i++) {
		const a = pts[i - 1]!;
		const b = pts[i]!;
		arc.push(arc[i - 1]! + Math.hypot(b.x - a.x, b.y - a.y));
	}
	const total = arc[n - 1]!;
	if (total < 1e-9) return;
	if (total < style.baseWidth) return;
	const taperLen = Math.min(params.taperWidths * style.baseWidth, total * params.taperMaxShare);
	if (taperLen < 1e-9) return;
	let startFloor = params.tipFloor;
	let endFloor = params.tipFloor;
	if (style.pressureProfile === "exp7" && pressureSensitivityEnabled()) {
		let maxHw = 0;
		for (const point of pts) if (point.hw > maxHw) maxHw = point.hw;
		if (maxHw > 0) {
			startFloor = Math.max(params.tipFloor, pts[0]!.hw / maxHw);
			endFloor = Math.max(params.tipFloor, pts[n - 1]!.hw / maxHw);
		}
	}
	for (let i = 0; i < n; i++) {
		const fromStart = taperEase(arc[i]! / taperLen, startFloor);
		const fromEnd = taperEase((total - arc[i]!) / taperLen, endFloor);
		pts[i]!.hw *= fromStart * fromEnd;
	}
}

export function flattenStrokeShaped(
	points: readonly InkPoint[],
	style: PenStyle,
	pxPerWorld: number,
	params: ShapeParams = PEN_SHAPE
): RibbonPt[] {
	if (points.length === 0) return [];
	const hws = shapedHalfWidths(points, style, params);
	if (points.length === 1) {
		const p = points[0]!;
		return [{ x: p.x, y: p.y, hw: hws[0]! }];
	}
	const segs = smoothSegments(points);
	const midHw = (a: number, b: number) => (hws[a]! + hws[b]!) / 2;
	const last = points.length - 1;
	const out: RibbonPt[] = [{ x: segs[0]!.from.x, y: segs[0]!.from.y, hw: hws[0]! }];
	for (let j = 0; j < segs.length; j++) {
		const hwFrom = j === 0 ? hws[0]! : midHw(j - 1, Math.min(j, last));
		const hwTo = j >= last ? hws[last]! : midHw(j, j + 1);
		for (const p of flattenSegmentHw(segs[j]!, hwFrom, hwTo, pxPerWorld)) out.push(p);
	}
	applyEndTaper(out, style, params);
	return out;
}

export class IncrementalShaper {
	private pHat = 0.5;
	private vHat = 0;
	private prev: InkPoint | undefined;
	private arcFromStart = 0;
	private lastHw = 0;
	private startHw = 0;
	private maxHw = 0;
	private cappedHw = 0;

	constructor(private params: ShapeParams = PEN_SHAPE) {}

	reset(first: InkPoint | undefined, style: PenStyle | undefined): void {
		this.pHat = first?.pressure ?? 0.5;
		this.vHat = 0;
		this.prev = first;
		this.arcFromStart = 0;
		this.startHw = first && style ? widthForPressure(style, first.pressure) / 2 : 0;
		this.maxHw = this.startHw;
		this.cappedHw = this.startHw;
		this.lastHw = this.startHw *
			(style?.pressureProfile === "exp7" && pressureSensitivityEnabled() ? 1 : this.params.tipFloor);
	}

	push(style: PenStyle, pt: InkPoint): number {
		const prev = this.prev;
		let d = 0;
		if (prev) {
			d = Math.hypot(pt.x - prev.x, pt.y - prev.y);
			const dt = Math.max(1, pt.t - prev.t);
			this.arcFromStart += d;
			this.vHat += this.params.velocityAlpha * (d / dt - this.vHat);
			this.pHat += this.params.pressureAlpha * (pt.pressure - this.pHat);
		}
		const f = Math.max(
			this.params.minVelocityFactor,
			1 / (1 + this.params.thinningK * this.vHat)
		);
		let hw = (widthForPressure(style, this.pHat) / 2) * f;
		if (prev && edgeSlopeFor(style, this.params)) hw = capEdge(hw, this.cappedHw, d, this.params.edgeSlope);
		this.cappedHw = hw;
		this.maxHw = Math.max(this.maxHw, hw);
		const exp7 = style.pressureProfile === "exp7" && pressureSensitivityEnabled();
		const startFloor = exp7
			? Math.max(this.params.tipFloor, this.maxHw > 0 ? this.startHw / this.maxHw : this.params.tipFloor)
			: this.params.tipFloor;
		const taper = exp7 && !this.params.exp7TipTaper
			? 1
			: taperEase(this.arcFromStart / (this.params.taperWidths * style.baseWidth), startFloor);
		this.prev = pt;
		this.lastHw = hw * taper;
		return this.lastHw;
	}

	last(): number {
		return this.lastHw;
	}
}
