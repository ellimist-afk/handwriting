interface TouchLike {
	touchType?: string;
}

export function stylusOnlyTouches(touches: ArrayLike<TouchLike>): boolean {
	if (touches.length === 0) return false;
	for (let i = 0; i < touches.length; i++) {
		if (touches[i]?.touchType !== "stylus") return false;
	}
	return true;
}

export function penTouchEnded(te: TouchEvent, penId: number | null): boolean {
	if (te.type !== "touchend" && te.type !== "touchcancel") return false;
	return Array.from(te.changedTouches).some((t: Touch & TouchLike) => t.touchType === "stylus" && t.identifier === penId);
}

export const PALM_RADIUS_KEYBOARD_PX = 40;

export const PALM_PAROLE_WIDE_MS = 50;

interface SizedTouch {
	touchType?: string;
	radiusX?: number;
	radiusY?: number;
}

export function palmSizedTouches(touches: ArrayLike<SizedTouch>): boolean {
	if (touches.length === 0) return false;
	for (let i = 0; i < touches.length; i++) {
		const touch = touches[i];
		if (!touch) return false;
		const rx = touch.radiusX;
		const ry = touch.radiusY;
		if (typeof rx !== "number" || typeof ry !== "number") return false;
		if (!Number.isFinite(rx) || !Number.isFinite(ry)) return false;
		if (Math.max(rx, ry) < PALM_RADIUS_KEYBOARD_PX) return false;
	}
	return true;
}

interface IdentifiedTouch {
	identifier?: number;
}

export function touchesPredateStroke(
	touches: ArrayLike<IdentifiedTouch>,
	downBeforeStroke: ReadonlySet<number>
): boolean {
	if (touches.length === 0) return false;
	for (let i = 0; i < touches.length; i++) {
		const id = touches[i]?.identifier;
		if (typeof id !== "number" || !downBeforeStroke.has(id)) return false;
	}
	return true;
}
