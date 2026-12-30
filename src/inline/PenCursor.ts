import type { TipMode } from "./TipMode";

export const MIN_CURSOR_VISUAL_PX = 6;
const PEN_COMPAT_MOUSE_WINDOW_MS = 120;
const PEN_COMPAT_MOUSE_DISTANCE_PX = 4;
export const PEN_HOVER_CLASS = "handwriting-pen-hover";

export const PAN_DRAG_CLASS = "handwriting-pan-drag";

export function penReticleShown(tip: TipMode, dragging: boolean): boolean {
	return !(dragging && tip === "pan");
}

export const HOVER_GHOST_MS = 1000;

export interface PenCursorLayoutInput {
	x: number;
	y: number;
	strokeWidth: number;
	cameraZoom: number;
	cssScale: number;
}

export function penCursorLayout(input: PenCursorLayoutInput): {
	x: number;
	y: number;
	diameter: number;
} {
	const cssScale = Number.isFinite(input.cssScale) && input.cssScale > 0 ? input.cssScale : 1;
	const cameraZoom =
		Number.isFinite(input.cameraZoom) && input.cameraZoom > 0 ? input.cameraZoom : 1;
	const strokeWidth =
		Number.isFinite(input.strokeWidth) && input.strokeWidth > 0 ? input.strokeWidth : 0;
	const diameter = Math.max(MIN_CURSOR_VISUAL_PX / cssScale, strokeWidth * cameraZoom);
	return {
		x: input.x - diameter / 2,
		y: input.y - diameter / 2,
		diameter,
	};
}

export function isPenCompatMouseMove(input: {
	now: number;
	lastPenHoverAt: number;
	mouseX: number;
	mouseY: number;
	penX: number;
	penY: number;
}): boolean {
	return (
		input.now - input.lastPenHoverAt >= 0 &&
		input.now - input.lastPenHoverAt <= PEN_COMPAT_MOUSE_WINDOW_MS &&
		Math.hypot(input.mouseX - input.penX, input.mouseY - input.penY) <=
			PEN_COMPAT_MOUSE_DISTANCE_PX
	);
}

export class PenTrail {
	private readonly points: { at: number; x: number; y: number }[] = [];

	note(at: number, x: number, y: number): void {
		while (this.points.length > 0 && at - this.points[0]!.at > PEN_COMPAT_MOUSE_WINDOW_MS) this.points.shift();
		this.points.push({ at, x, y });
	}

	near(now: number, mouseX: number, mouseY: number): boolean {
		return this.points.some((p, i) => {
			const from = this.points[i - 1] ?? p, dx = p.x - from.x, dy = p.y - from.y, len2 = dx * dx + dy * dy;
			const f = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((mouseX - from.x) * dx + (mouseY - from.y) * dy) / len2));
			return isPenCompatMouseMove({ now, lastPenHoverAt: p.at, mouseX, mouseY, penX: from.x + f * dx, penY: from.y + f * dy });
		});
	}
}

export const ERASER_CURSOR_CLASS = "handwriting-pen-hover-eraser";
