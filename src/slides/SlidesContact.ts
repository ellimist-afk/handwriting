import { PALM_RADIUS_SWALLOW_PX } from "../input/PalmShield";
import { penContactIntent } from "../inline/TipMode";
import { splitStrokeByCircle, strokesHitByCircle } from "../ink/Eraser";
import { InkStroke } from "../ink/Stroke";
import { mapScreenToSlide, type ScreenRect, slideScale } from "./SlidesInkSurface";

export const TAP_SLOP_PX = 6;
export const TAP_MS = 250;

export function contactBecameStroke(
	dxPx: number,
	dyPx: number,
	elapsedMs: number
): boolean {
	if (elapsedMs > TAP_MS) return true;
	return Math.hypot(dxPx, dyPx) > TAP_SLOP_PX;
}

export const PEN_GUARDED_EVENTS: readonly string[] = [
	"click",
	"auxclick",
	"dblclick",
	"pointerup",
	"touchstart",
	"touchmove",
	"touchend",
];

export const PEN_CONTACT_GUARDED_EVENTS: readonly string[] = [
	"pointerdown",
	"pointermove",
	"pointerup",
	"pointercancel",
	"touchstart",
	"touchmove",
	"touchend",
];

export const PEN_GUARD_TAIL_MS = 300;

export const PEN_NEAR_TAIL_MS = 300;

export const PEN_RELEASE_TAIL_MS = 250;

export const PALM_CONTACT_SWALLOW_PX = PALM_RADIUS_SWALLOW_PX * 2;

export function isPenHoverEvent(
	type: string,
	pointerType: string | undefined,
	buttons: number | undefined
): boolean {
	return type === "pointermove" && pointerType === "pen" && buttons === 0;
}

export function penIsNear(lastHoverAt: number, at: number): boolean {
	return at - lastHoverAt < PEN_NEAR_TAIL_MS;
}

export function withinPalmReleaseTail(lastLiftAt: number, at: number): boolean {
	return at - lastLiftAt < PEN_RELEASE_TAIL_MS;
}

export function palmShapedContact(width: number | undefined, height: number | undefined): boolean {
	return Math.max(width ?? 0, height ?? 0) >= PALM_CONTACT_SWALLOW_PX;
}

export function suppressDeckContextMenu(opts: {
	penDown: boolean;
	strokeLive: boolean;
	penNear: boolean;
	pointerType: string | undefined;
}): boolean {
	if (opts.strokeLive || opts.penDown) return true;
	if (opts.pointerType === "pen") return true;
	return opts.penNear;
}

export function swallowDuringPenContact(
	penOwnsGlass: boolean,
	strokeLive: boolean,
	type: string,
	pointerType: string | undefined
): boolean {
	if (penOwnsGlass && PEN_CONTACT_GUARDED_EVENTS.includes(type)) {
		if (pointerType === "touch" || type.startsWith("touch")) return true;
	}
	if (!strokeLive) return false;
	return PEN_GUARDED_EVENTS.includes(type);
}

export function claimsContact(
	pointerType: string,
	isPrimary: boolean,
	buttons: number,
	mouseInk: boolean
): boolean {
	if (pointerType === "pen") return true;
	if (pointerType === "mouse") return mouseInk && (buttons & 1) !== 0;
	return false;
}

export function isEraserContact(buttons: number, button: number): boolean {
	return (buttons & 32) !== 0 || button === 5;
}

export function eraserIntent(
	pointerType: string,
	buttons: number,
	button: number,
	eraserMode: boolean,
	mouseInk: boolean
): boolean {
	if (pointerType === "pen")
		return penContactIntent(buttons, button, eraserMode ? "eraser" : "nib") === "erase";
	if (pointerType === "mouse") return eraserMode && mouseInk && (buttons & 1) !== 0;
	return false;
}

export interface SlideEraseCircle {
	x: number;
	y: number;
	r: number;
}

export function slideEraseCircle(
	clientX: number,
	clientY: number,
	rect: ScreenRect,
	layoutWidth: number,
	radiusPx: number
): SlideEraseCircle {
	const k = slideScale(rect, layoutWidth);
	const center = mapScreenToSlide(clientX, clientY, rect, layoutWidth);
	return { x: center.x, y: center.y, r: k > 0 ? radiusPx / k : radiusPx };
}

export function eraserHitsInSlide(
	strokes: readonly InkStroke[],
	clientX: number,
	clientY: number,
	rect: ScreenRect,
	layoutWidth: number,
	radiusPx: number
): string[] {
	const c = slideEraseCircle(clientX, clientY, rect, layoutWidth, radiusPx);
	return strokesHitByCircle(strokes, c.x, c.y, c.r);
}

export function partialEraseInSlide(
	list: readonly InkStroke[],
	hits: readonly string[],
	circle: SlideEraseCircle,
	makeId: () => string
): { strokes: InkStroke[]; touched: number } {
	const hitSet = new Set(hits);
	const out: InkStroke[] = [];
	let touched = 0;
	for (const s of list) {
		if (!hitSet.has(s.id)) {
			out.push(s);
			continue;
		}
		const pieces = splitStrokeByCircle(s, circle.x, circle.y, circle.r, makeId);
		if (pieces.length === 1 && pieces[0] === s) {
			out.push(s);
			continue;
		}
		touched++;
		for (const p of pieces) out.push(p);
	}
	return { strokes: out, touched };
}
