import { CameraState } from "../camera/coordinates";
import {
	PenStyle,
	enterStrokePressure,
	leaveStrokePressure,
	pressureSensitivityEnabled,
	shapeFor,
	widthForPressure,
} from "./PenStyle";
import { SmoothSegment } from "./Smoothing";
import { flattenStroke, RibbonPt } from "./Ribbon";
import { centerlineSmoothed, flattenStrokeShaped, inkShapingEnabled } from "./InkShape";
import { fillRibbon, isDot, MAX_RASTER_PATH_EXTENT } from "./RibbonRenderer";
import { InkPoint, InkStroke, InkTool, isNewInk } from "./Stroke";
import { paintPurgeSentinel } from "./PurgeSentinel";
import { sourceOf, strokeRev } from "./StrokeRev";
import { inkColorFor, liveInkColorFor } from "./InkTheme";
import { strokeWidthPolicy } from "./StrokeWidth";

function strokeStyleFor(stroke: { color: string; tool?: InkTool }): string {
	return inkColorFor(stroke);
}

interface RibbonEntry {
	rev: number;
	zoom: number;
	shaping: boolean;
	smooth: boolean;
	pressure: boolean;
	tool: InkStroke["tool"];
	widthMode: InkStroke["widthMode"];
	pressureProfile: InkStroke["pressureProfile"];
	ribbon: RibbonPt[];
}

const ribbonCache = new WeakMap<InkStroke, RibbonEntry>();

let cacheHits = 0;
let cacheMisses = 0;
let flattens = 0;

export function ribbonCacheStats(): { hits: number; misses: number; flattens: number } {
	return { hits: cacheHits, misses: cacheMisses, flattens };
}

export function resetRibbonCacheStats(): void {
	cacheHits = 0;
	cacheMisses = 0;
	flattens = 0;
}

function flattenFor(
	pts: readonly InkPoint[],
	style: PenStyle,
	zoom: number,
	shaping: boolean,
	smooth: boolean
): RibbonPt[] {
	flattens++;
	return shaping
		? flattenStrokeShaped(pts, style, zoom)
		: flattenStroke(pts, style, zoom, smooth);
}

export function drawSegment(
	ctx: CanvasRenderingContext2D,
	cam: CameraState,
	style: PenStyle,
	from: InkPoint,
	to: InkPoint
): void {
	const x1 = (from.x - cam.x) * cam.zoom;
	const y1 = (from.y - cam.y) * cam.zoom;
	const x2 = (to.x - cam.x) * cam.zoom;
	const y2 = (to.y - cam.y) * cam.zoom;
	const wWorld = widthForPressure(style, (from.pressure + to.pressure) / 2);
	ctx.strokeStyle = liveInkColorFor(style);
	ctx.lineWidth = Math.max(0.5, wWorld * cam.zoom);
	ctx.lineCap = "round";
	ctx.lineJoin = "round";
	if (Math.abs(x2 - x1) + ctx.lineWidth > MAX_RASTER_PATH_EXTENT || Math.abs(y2 - y1) + ctx.lineWidth > MAX_RASTER_PATH_EXTENT) {
		ctx.save();
		try {
			const hw = ctx.lineWidth / (2 * cam.zoom);
			fillRibbon(ctx, cam, [{ x: from.x, y: from.y, hw }, { x: to.x, y: to.y, hw }], liveInkColorFor(style), true);
		} finally { ctx.restore(); }
		return;
	}
	ctx.beginPath();
	ctx.moveTo(x1, y1);
	ctx.lineTo(x2, y2);
	ctx.stroke();
}

export function drawSmoothSegment(
	ctx: CanvasRenderingContext2D,
	cam: CameraState,
	style: PenStyle,
	seg: SmoothSegment
): void {
	const sx = (seg.from.x - cam.x) * cam.zoom;
	const sy = (seg.from.y - cam.y) * cam.zoom;
	const cx = (seg.ctrl.x - cam.x) * cam.zoom;
	const cy = (seg.ctrl.y - cam.y) * cam.zoom;
	const ex = (seg.to.x - cam.x) * cam.zoom;
	const ey = (seg.to.y - cam.y) * cam.zoom;
	ctx.strokeStyle = liveInkColorFor(style);
	ctx.lineWidth = Math.max(0.5, widthForPressure(style, seg.pressure) * cam.zoom);
	ctx.lineCap = "round";
	ctx.lineJoin = "round";
	ctx.beginPath();
	ctx.moveTo(sx, sy);
	ctx.quadraticCurveTo(cx, cy, ex, ey);
	ctx.stroke();
}

export function drawStroke(
	ctx: CanvasRenderingContext2D,
	cam: CameraState,
	stroke: InkStroke,
	styleOverride?: Partial<PenStyle>,
	ribbon = false,
	cacheRibbon = true,
	floor?: { backing: number; dpr: number }
): void {
	const previous = enterStrokePressure(stroke.pressureSensitivity);
	try {
		drawStrokeUnderItsPressure(ctx, cam, stroke, styleOverride, ribbon, cacheRibbon, floor);
	} finally {
		leaveStrokePressure(previous);
	}
}

export function widestHalfWidth(style: PenStyle): number {
	return (style.baseWidth * Math.max(style.minWidthFactor, style.maxWidthFactor, style.pressureOffWidthFactor)) / 2;
}

function ribbonKnownSmall(
	stroke: InkStroke,
	style: PenStyle,
	zoom: number,
	floor: { backing: number; dpr: number } | undefined
): boolean {
	const hw = Math.max(widestHalfWidth(style), floor && floor.backing > 0 ? 0.5 / floor.backing : 0);
	const reach = 2 * Math.max(0.25, hw * zoom);
	const b = stroke.bbox;
	return b.width * zoom + reach < MAX_RASTER_PATH_EXTENT && b.height * zoom + reach < MAX_RASTER_PATH_EXTENT;
}

function drawStrokeUnderItsPressure(
	ctx: CanvasRenderingContext2D,
	cam: CameraState,
	stroke: InkStroke,
	styleOverride: Partial<PenStyle> | undefined,
	ribbon: boolean,
	cacheRibbon: boolean,
	floor: { backing: number; dpr: number } | undefined
): void {
	const pts = stroke.points;
	if (pts.length < 2) return;
	const flat = stroke.tool === "highlighter";
	const shape = shapeFor(flat, stroke.pressureProfile);
	const baseStyle: PenStyle & { readonly tool?: InkTool } = {
		color: inkColorFor(stroke),
		tool: stroke.tool,
		baseWidth: stroke.width,
		minWidthFactor: styleOverride?.minWidthFactor ?? shape.minWidthFactor,
		gamma: styleOverride?.gamma ?? shape.gamma,
		maxWidthFactor: styleOverride?.maxWidthFactor ?? shape.maxWidthFactor,
		pressureOffWidthFactor:
			styleOverride?.pressureOffWidthFactor ?? shape.pressureOffWidthFactor,
	};
	const widthPolicy = strokeWidthPolicy(baseStyle, stroke.widthMode, flat ? undefined : stroke.pressureProfile);
	const style = widthPolicy.style;
	ctx.lineCap = "round";
	ctx.lineJoin = "round";
	ctx.strokeStyle = strokeStyleFor(stroke);
	if (ribbon) {
		const shaping =
			widthPolicy.shapeWidth && !flat && stroke.device !== "mouse" && inkShapingEnabled();
		const smooth = centerlineSmoothed(flat);
		const perSegment = !smooth;
		const small = ribbonKnownSmall(stroke, style, cam.zoom, floor);
		const disc = isNewInk(stroke) ? floor : undefined;
		const tap = disc ? isDot(sourceOf(stroke).points) : undefined;
		if (!cacheRibbon || styleOverride !== undefined) {
			fillRibbon(
				ctx,
				cam,
				flattenFor(pts, style, cam.zoom, shaping, smooth),
				strokeStyleFor(stroke),
				perSegment,
				floor,
				small,
				disc,
				tap
			);
			return;
		}
		const rev = strokeRev(stroke);
		const pressure = pressureSensitivityEnabled();
		const hit = ribbonCache.get(stroke);
		if (
			hit !== undefined &&
			hit.rev === rev &&
			hit.zoom === cam.zoom &&
			hit.shaping === shaping &&
			hit.smooth === smooth &&
			hit.pressure === pressure &&
			hit.tool === stroke.tool &&
			hit.widthMode === stroke.widthMode &&
			hit.pressureProfile === stroke.pressureProfile
		) {
			cacheHits++;
			fillRibbon(ctx, cam, hit.ribbon, strokeStyleFor(stroke), perSegment, floor, small, disc, tap);
			return;
		}
		cacheMisses++;
		const pts2 = flattenFor(pts, style, cam.zoom, shaping, smooth);
		ribbonCache.set(stroke, {
			rev,
			zoom: cam.zoom,
			shaping,
			smooth,
			pressure,
			tool: stroke.tool,
			widthMode: stroke.widthMode,
			pressureProfile: stroke.pressureProfile,
			ribbon: pts2,
		});
		fillRibbon(ctx, cam, pts2, strokeStyleFor(stroke), perSegment, floor, small, disc, tap);
		return;
	}
	for (let i = 1; i < pts.length; i++) {
		drawSegment(ctx, cam, style, pts[i - 1]!, pts[i]!);
	}
}

export function drawRegion(
	ctx: CanvasRenderingContext2D,
	cam: CameraState,
	strokes: readonly InkStroke[],
	rect: { x: number; y: number; width: number; height: number },
	ribbon = false,
	tool?: InkStroke["tool"],
	floor?: { backing: number; dpr: number }
): void {
	const cssX = (rect.x - cam.x) * cam.zoom;
	const cssY = (rect.y - cam.y) * cam.zoom;
	const cssW = rect.width * cam.zoom;
	const cssH = rect.height * cam.zoom;
	ctx.save();
	ctx.beginPath();
	ctx.rect(cssX, cssY, cssW, cssH);
	ctx.clip();
	ctx.clearRect(cssX, cssY, cssW, cssH);
	for (const s of strokes) {
		if (tool !== undefined && s.tool !== tool) continue;
		drawStroke(ctx, cam, s, undefined, ribbon, undefined, floor);
	}
	ctx.restore();
}

export function drawCommitted(
	ctx: CanvasRenderingContext2D,
	cam: CameraState,
	strokes: readonly InkStroke[],
	viewportCssWidth: number,
	viewportCssHeight: number,
	ribbon = false,
	tool?: InkStroke["tool"],
	sentinel = false,
	floor?: { backing: number; dpr: number }
): void {
	ctx.clearRect(0, 0, viewportCssWidth, viewportCssHeight);
	const worldLeft = cam.x;
	const worldTop = cam.y;
	const worldRight = cam.x + viewportCssWidth / cam.zoom;
	const worldBottom = cam.y + viewportCssHeight / cam.zoom;
	for (const s of strokes) {
		if (tool !== undefined && s.tool !== tool) continue;
		const b = s.bbox;
		if (
			b.x > worldRight ||
			b.y > worldBottom ||
			b.x + b.width < worldLeft ||
			b.y + b.height < worldTop
		) {
			continue;
		}
		drawStroke(ctx, cam, s, undefined, ribbon, undefined, floor);
	}
	if (sentinel) paintPurgeSentinel(ctx);
}
