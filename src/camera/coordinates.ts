export interface CameraState {
	x: number;
	y: number;
	zoom: number;
}

export interface Point {
	x: number;
	y: number;
}

export const MIN_ZOOM = 0.1;
export const MAX_ZOOM = 8;

export function clampZoom(zoom: number): number {
	if (!Number.isFinite(zoom)) return 1;
	return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
}

export function screenToWorld(cam: CameraState, sx: number, sy: number): Point {
	return {
		x: cam.x + sx / cam.zoom,
		y: cam.y + sy / cam.zoom,
	};
}

export function worldToScreen(cam: CameraState, wx: number, wy: number): Point {
	return {
		x: (wx - cam.x) * cam.zoom,
		y: (wy - cam.y) * cam.zoom,
	};
}

export function zoomBetweenAcceptedPoints(cam: CameraState, previous: Point, next: Point, zoom: number): CameraState {
	const anchor = screenToWorld(cam, previous.x, previous.y);
	return { x: anchor.x - next.x / zoom, y: anchor.y - next.y / zoom, zoom };
}

export function panBy(cam: CameraState, dxScreen: number, dyScreen: number): CameraState {
	return {
		x: cam.x - dxScreen / cam.zoom,
		y: cam.y - dyScreen / cam.zoom,
		zoom: cam.zoom,
	};
}

export function zoomAtPoint(cam: CameraState, sx: number, sy: number, newZoom: number): CameraState {
	const z = clampZoom(newZoom);
	const anchor = screenToWorld(cam, sx, sy);
	return {
		x: anchor.x - sx / z,
		y: anchor.y - sy / z,
		zoom: z,
	};
}

export function pinchUpdate(
	cam: CameraState,
	prevMid: Point,
	prevDist: number,
	nextMid: Point,
	nextDist: number
): CameraState {
	const scale = prevDist > 0 ? nextDist / prevDist : 1;
	const z = clampZoom(cam.zoom * scale);
	const anchor = screenToWorld(cam, prevMid.x, prevMid.y);
	return {
		x: anchor.x - nextMid.x / z,
		y: anchor.y - nextMid.y / z,
		zoom: z,
	};
}
