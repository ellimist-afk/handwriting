import { EditorView } from "@codemirror/view";
import { Platform } from "obsidian";
import { unmarkedInkPressure } from "../ink/PenStyle";
import { inkReadableOnScreenEnabled, inkThemeAdaptationEnabled, inkThemeOverride, screenInkDark } from "../ink/InkTheme";
import { inkShapingEnabled } from "../ink/InkShape";
import { BandViewport, bandMarginMax } from "./ScrollBand";

export const PINCH_SCROLL_QUIET_MS = 120;

export type CmMeasureRequest = NonNullable<Parameters<EditorView["requestMeasure"]>[0]>;

export interface MeasureHoldEntry {
	name: "requestMeasure" | "measure";
	displaced: PropertyDescriptor | undefined;
	callable: (this: EditorView, ...args: unknown[]) => unknown;
	shadow: (...args: unknown[]) => unknown;
}

export interface MeasureHold {
	entries: MeasureHoldEntry[];
	requests: CmMeasureRequest[];
	plain: boolean;
	swallowed: boolean;
	timer: ReturnType<Window["setTimeout"]>;
}

export const PAN_MIN_VISIBLE_PX = 24;
export const PAN_DRAG_SCALE_EPS = 0.05;
export const PAN_DRAG_FRAME_EPS = 0.008;
export const PAN_DRAG_WINDOW = 8;
export const PAN_FIT_SLACK_PX = 1;
export const PAN_SETTLE_ZOOM_BAND = { below: 0.8, above: 1.25 };

export const EXTENT_RASTER_MAX_PX_DESKTOP = 20_000_000;
export const EXTENT_RASTER_MAX_PX_MOBILE = 8_000_000;
export function inkLookKey(): number {
	const o = inkThemeOverride();
	const readable = inkReadableOnScreenEnabled() ? (screenInkDark() ? 96 : 32) : 0;
	return (inkShapingEnabled() ? 1 : 0) | (unmarkedInkPressure() ? 2 : 0) | (inkThemeAdaptationEnabled() ? 4 : 0) | (o === null ? 0 : o ? 8 : 16) | readable;
}
export const EXTENT_PIECE_MS = 4;
export const EXTENT_PIECE_RETRY_MS = 50;
export const EXTENT_SCROLL_QUIET_MS = 150;

export function extentRasterFits(w: number, h: number, mobile: boolean = Platform.isMobile): boolean {
	const cap = mobile ? EXTENT_RASTER_MAX_PX_MOBILE : EXTENT_RASTER_MAX_PX_DESKTOP;
	return w > 0 && h > 0 && w <= 16_384 && h <= 16_384 && w * h <= cap;
}
export const EXTENT_PAIR_FACTOR = 1.6;
export const STAND_IN_MIN_FACTOR = 0.25;
export const ZOOM_STAND_IN_ENABLED: boolean = true;
const STAND_IN_MAX_FACTOR_AT_100 = 4;
export function standInFactorFits(f: number, atOrAbove100 = false): boolean {
	return f >= STAND_IN_MIN_FACTOR - 1e-9 && (!atOrAbove100 || f <= STAND_IN_MAX_FACTOR_AT_100 + 1e-9);
}
export function extentPairCapPx(mobile: boolean = Platform.isMobile): number {
	return EXTENT_PAIR_FACTOR * (mobile ? EXTENT_RASTER_MAX_PX_MOBILE : EXTENT_RASTER_MAX_PX_DESKTOP);
}
export function extentPairFits(buildPx: number, heldPx: number, mobile: boolean = Platform.isMobile): boolean {
	return buildPx + heldPx <= extentPairCapPx(mobile);
}
export const OVERSCROLL_BOUNCE_MS = 500;
export const OVERSCROLL_BOUNCE_MIN_PX = 2;
export const OVERSCROLL_GIVE_PX = 96;

export function travelledEaseRoom(v: BandViewport): { x: number; y: number } {
	const max = bandMarginMax(v.scale ?? 1, v.pinch);
	return {
		x: Math.min(max, Math.max(0, v.scrollWidth - v.scrollLeft - v.clientWidth)),
		y: Math.min(max, Math.max(0, v.scrollHeight - v.scrollTop - v.clientHeight)),
	};
}

export interface PinchConstraintGeometry {
	left: number; top: number; paneWidth: number; paneHeight: number;
	gutterScreen: number;
	width: number; height: number; external: number; x: boolean; y: boolean;
	pageWidth: number;
	naturalLeft: number | null;
	naturalTop: number | null;
	centre?: number;
	scrollLeft: number; scrollTop: number;
}

export interface PinchConstraint {
	clientX: number; clientY: number; offsetX: number; offsetY: number;
	geometry: PinchConstraintGeometry | null;
}

export let canvasReallocs = 0;

export function inkCanvasReallocs(): number {
	return canvasReallocs;
}
export function bumpCanvasReallocs(): void { canvasReallocs++; }

export const SCALE_EPSILON = 1e-3;

export const CONTENT_ORIGIN_EPSILON = 1;

export const PAPER_PROPERTIES = ["--handwriting-paper-pitch", "--handwriting-paper-rule", "--handwriting-paper-dot", "--handwriting-paper-phase", "--handwriting-paper-phase-x"] as const;

export const SELECTION_GRAB_PAD = 8;

export type PenMode = "ink" | "erase" | "lasso" | "space" | "pan";

export const INLINE_DESYNCHRONIZED = false;
export const PRED_HISTORY = 12;
