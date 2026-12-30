import { flattenStroke, ribbonSides, jointIndices, RibbonPt } from "./Ribbon";
import { applyEndTaper, flattenStrokeShaped, inkShapingEnabled, shapedHalfWidths } from "./InkShape";
import { PenStyle, enterStrokePressure, leaveStrokePressure, shapeFor, widthForPressure } from "./PenStyle";
import { BBox, InkStroke } from "./Stroke";
import { strokeWidthPolicy } from "./StrokeWidth";

export const EXPORT_PX_PER_WORLD = 2;

export interface Pt {
	x: number;
	y: number;
}

export interface Disc {
	x: number;
	y: number;
	r: number;
}

export interface StrokeOutline {
	left: readonly Pt[];
	right: readonly Pt[];
	discs: readonly Disc[];
}

export function ribbonOf(stroke: InkStroke): RibbonPt[] {
	const previous = enterStrokePressure(stroke.pressureSensitivity);
	try {
		return ribbonUnderItsPressure(stroke);
	} finally {
		leaveStrokePressure(previous);
	}
}

function widthLawOf(stroke: InkStroke): { style: PenStyle; shaped: boolean } {
	const flat = stroke.tool === "highlighter";
	const shape = shapeFor(flat, stroke.pressureProfile);
	const baseStyle: PenStyle = {
		color: stroke.color,
		baseWidth: stroke.width,
		...shape,
	};
	const widthPolicy = strokeWidthPolicy(baseStyle, stroke.widthMode, flat ? undefined : stroke.pressureProfile);
	return { style: widthPolicy.style, shaped: widthPolicy.shapeWidth && !flat && stroke.device !== "mouse" };
}

export function drawnBox(stroke: InkStroke): BBox {
	if (stroke.points.length === 0) return stroke.bbox;
	const previous = enterStrokePressure(stroke.pressureSensitivity);
	try {
		const { style, shaped } = widthLawOf(stroke);
		const hws = shaped && inkShapingEnabled() ? shapedHalfWidths(stroke.points, style) : null;
		const pts = stroke.points.map((p, i): RibbonPt => ({ x: p.x, y: p.y, hw: hws ? hws[i]! : widthForPressure(style, p.pressure) / 2 }));
		if (hws) applyEndTaper(pts, style);
		let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
		for (const p of pts) {
			left = Math.min(left, p.x - p.hw);
			top = Math.min(top, p.y - p.hw);
			right = Math.max(right, p.x + p.hw);
			bottom = Math.max(bottom, p.y + p.hw);
		}
		return { x: left, y: top, width: right - left, height: bottom - top };
	} finally {
		leaveStrokePressure(previous);
	}
}

function ribbonUnderItsPressure(stroke: InkStroke): RibbonPt[] {
	const pts = stroke.points;
	if (pts.length === 0) return [];
	const { style, shaped } = widthLawOf(stroke);
	return shaped
		? flattenStrokeShaped(pts, style, EXPORT_PX_PER_WORLD)
		: flattenStroke(pts, style, EXPORT_PX_PER_WORLD);
}

const MIN_DISC_R = 0.125;

const discOf = (p: RibbonPt): Disc => ({ x: p.x, y: p.y, r: Math.max(MIN_DISC_R, p.hw) });

export function strokeOutline(stroke: InkStroke): StrokeOutline | null {
	const ribbon = ribbonOf(stroke);
	if (ribbon.length === 0) return null;
	if (ribbon.length === 1) {
		return { left: [], right: [], discs: [discOf(ribbon[0]!)] };
	}
	const { left, right } = ribbonSides(ribbon);
	return {
		left,
		right,
		discs: [
			discOf(ribbon[0]!),
			discOf(ribbon[ribbon.length - 1]!),
			...jointIndices(ribbon).map((i) => discOf(ribbon[i]!)),
		],
	};
}
