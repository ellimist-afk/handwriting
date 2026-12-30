import { drawNoteLink } from "./LinkSymbol";
import type { CameraState } from "../camera/coordinates";
import type { Point2 } from "../ink/Smoothing";
import { BBox, computeBBox, InkPoint, InkStroke, LineAnchor } from "../ink/Stroke";
import { MAX_WIDTH } from "../model/PageData";
import type { InkOverlayPlugin } from "./InkOverlay";

export type TransformHandle = "nw" | "ne" | "se" | "sw" | "rotate";
export type HandleInput = "pen" | "mouse" | "touch";

export interface TransformParams {
	readonly pivot: Point2;
	readonly scale: number;
	readonly angle: number;
	readonly shift?: Point2;
}

export interface TransformGesture {
	readonly handle: TransformHandle;
	readonly box: BBox;
	readonly pivot: Point2;
	readonly from: Point2;
	accepted: TransformParams;
	readonly widths?: WidthRange;
}

export interface WidthRange {
	readonly min: number;
	readonly max: number;
}

export interface StrokeShape {
	points: InkPoint[];
	width: number;
	bbox: BBox;
	lineAnchor?: LineAnchor;
}

export const HANDLE_TOUCH_PX = 44;
export const HANDLE_POINTER_PX = 12;
export const HANDLE_DRAW_PX = 8;
export const ROTATE_KNOB_GAP_PX = 24;
const BOX_PAD_PX = 6;
export const MIN_TRANSFORM_SCALE = 0.1;
export const WIDTH_FLOOR = 0.001;
export const ROTATE_SNAP = Math.PI / 12;

const IDENTITY_SCALE = 1;
const WALL_TOLERANCE = 1e-6;

export function handlesShown(sel: { strokes: number; boxes: number; images: number }): boolean {
	return sel.strokes > 0 && sel.boxes === 0 && sel.images === 0;
}

export function handlePoints(box: BBox, zoom: number, cssScale = 1): Record<TransformHandle, Point2> {
	const pad = BOX_PAD_PX / (zoom * cssScale);
	const left = box.x - pad;
	const top = box.y - pad;
	const right = box.x + box.width + pad;
	const bottom = box.y + box.height + pad;
	return {
		nw: { x: left, y: top },
		ne: { x: right, y: top },
		se: { x: right, y: bottom },
		sw: { x: left, y: bottom },
		rotate: { x: box.x + box.width / 2, y: top - ROTATE_KNOB_GAP_PX / (zoom * cssScale) },
	};
}

export interface TransformFrame {
	readonly corners: readonly [Point2, Point2, Point2, Point2];
	readonly handles: Record<TransformHandle, Point2>;
	readonly stemFoot: Point2;
}

export function framePoints(box: BBox, t: TransformParams, zoom: number, cssScale = 1): TransformFrame {
	const pad = BOX_PAD_PX / (zoom * cssScale);
	const gap = ROTATE_KNOB_GAP_PX / (zoom * cssScale);
	const ux = Math.cos(t.angle), uy = Math.sin(t.angle);
	const vx = -uy, vy = ux;
	const at = (x: number, y: number, du: number, dv: number): Point2 => {
		const p = transformPoint({ x, y }, t);
		return { x: p.x + du * ux + dv * vx, y: p.y + du * uy + dv * vy };
	};
	const right = box.x + box.width, bottom = box.y + box.height;
	const nw = at(box.x, box.y, -pad, -pad);
	const ne = at(right, box.y, pad, -pad);
	const se = at(right, bottom, pad, pad);
	const sw = at(box.x, bottom, -pad, pad);
	const stemFoot = at(box.x + box.width / 2, box.y, 0, -pad);
	const rotate = at(box.x + box.width / 2, box.y, 0, -pad - gap);
	return { corners: [nw, ne, se, sw], handles: { nw, ne, se, sw, rotate }, stemFoot };
}

export const IDENTITY_TRANSFORM: TransformParams = { pivot: { x: 0, y: 0 }, scale: 1, angle: 0 };

function oppositeInkCorner(box: BBox, handle: Exclude<TransformHandle, "rotate">): Point2 {
	return {
		x: handle === "nw" || handle === "sw" ? box.x + box.width : box.x,
		y: handle === "nw" || handle === "ne" ? box.y + box.height : box.y,
	};
}

export function hitTransformHandle(box: BBox & { cornersOnly?: boolean }, zoom: number, at: Point2, input: HandleInput, cssScale = 1): TransformHandle | null {
	const half = (input === "touch" ? HANDLE_TOUCH_PX : HANDLE_POINTER_PX) / 2 / (zoom * cssScale);
	const h = handlePoints(box, zoom, cssScale);
	const finger = HANDLE_TOUCH_PX / (zoom * cssScale);
	const small = h.ne.x - h.nw.x < 2 * finger && h.sw.y - h.nw.y < 2 * finger;
	const inside = input === "touch" && small && at.x > h.nw.x && at.x < h.ne.x && at.y > h.nw.y && at.y < h.sw.y;
	const inX = inside ? Math.min(half, Math.max(0, (h.ne.x - h.nw.x - finger) / 2)) : half;
	const inY = inside ? Math.min(half, Math.max(0, (h.sw.y - h.nw.y - finger) / 2)) : half;
	let best: TransformHandle | null = null, bestD = Infinity;
	for (const id of ["rotate", "nw", "ne", "se", "sw"] as const) {
		if (box.cornersOnly && id === "rotate") continue;
		const dx = at.x - h[id].x, dy = at.y - h[id].y;
		if (Math.abs(dx) > half || Math.abs(dy) > half) continue;
		if (inside && id !== "rotate" && (Math.abs(dx) > inX || Math.abs(dy) > inY)) continue;
		const d = dx * dx + dy * dy;
		if (d < bestD) { best = id; bestD = d; }
	}
	return best;
}

export function beginTransform(box: BBox, handle: TransformHandle, at: Point2, _zoom: number, widths?: WidthRange): TransformGesture {
	const pivot =
		handle === "rotate"
			? { x: box.x + box.width / 2, y: box.y + box.height / 2 }
			: oppositeInkCorner(box, handle);
	return { handle, box, pivot, from: { x: at.x, y: at.y }, accepted: { pivot, scale: IDENTITY_SCALE, angle: 0 }, widths };
}

export function widthRange(strokes: readonly { width: number }[]): WidthRange | undefined {
	if (strokes.length === 0) return undefined;
	let min = Infinity, max = 0;
	for (const s of strokes) { min = Math.min(min, s.width); max = Math.max(max, s.width); }
	return { min, max };
}

function clampScaleToWidths(scale: number, widths: WidthRange | undefined): number {
	if (!widths) return scale;
	const lo = Math.max(MIN_TRANSFORM_SCALE, WIDTH_FLOOR / widths.min), hi = MAX_WIDTH / widths.max;
	return lo > hi ? IDENTITY_SCALE : Math.min(hi, Math.max(lo, scale));
}

export function stepTransform(g: TransformGesture, at: Point2, opts: { shift: boolean; input: HandleInput; k?: number; left?: number; right?: number }): TransformParams {
	const { pivot, from, box } = g;
	let next: TransformParams;
	if (g.handle === "rotate") {
		let angle = Math.atan2(at.y - pivot.y, at.x - pivot.x) - Math.atan2(from.y - pivot.y, from.x - pivot.x);
		if (angle > Math.PI) angle -= 2 * Math.PI;
		else if (angle <= -Math.PI) angle += 2 * Math.PI;
		if (opts.shift && opts.input === "mouse") angle = Math.round(angle / ROTATE_SNAP) * ROTATE_SNAP;
		next = { pivot, scale: IDENTITY_SCALE, angle };
	} else {
		const dx = from.x - pivot.x;
		const dy = from.y - pivot.y;
		const len2 = dx * dx + dy * dy;
		const k = len2 > 0 ? ((at.x - pivot.x) * dx + (at.y - pivot.y) * dy) / len2 : IDENTITY_SCALE;
		const widest = (Math.max(opts.right ?? Infinity, box.x + box.width) - Math.min(opts.left ?? 0, box.x)) / box.width;
		next = { pivot, scale: Math.min(widest, clampScaleToWidths(Math.max(MIN_TRANSFORM_SCALE, k), g.widths)), angle: 0 };
	}
	if (opts.k !== undefined && opts.k > 0 && cornerMove(box, next) * opts.k < 0.5) next = { pivot, scale: IDENTITY_SCALE, angle: 0 };
	g.accepted = slideInsideWalls(box, next, opts.left, opts.right);
	return g.accepted;
}

function cornerMove(box: BBox, t: TransformParams): number {
	let most = 0;
	for (const [x, y] of [[box.x, box.y], [box.x + box.width, box.y], [box.x + box.width, box.y + box.height], [box.x, box.y + box.height]] as const) {
		const p = transformPoint({ x, y }, t);
		most = Math.max(most, Math.hypot(p.x - x, p.y - y));
	}
	return most;
}

export function leftLimit(o: InkOverlayPlugin): number {
	const { band, viewportLayout: layout } = o;
	let x = 0;
	if (o.pinchScaleNow !== 1) x = -(layout?.columnLocal ?? 0) / o.fontZoom;
	else if (band) x = o.camera.snapshot.x + ((o.rasterPan?.x ?? 0) - band.left) / o.fontZoom;
	return x < 0 && Number.isFinite(x) ? x : 0;
}

export function rightLimit(o: InkOverlayPlugin): number {
	const { viewportLayout: layout, sidewaysView: view, pinchScaleNow: zoom } = o;
	if (o.canvasMode) return Infinity;
	let x = NaN;
	if (zoom !== 1) x = layout ? layout.width - layout.gutterScreen / (layout.externalScale * Math.max(1, zoom)) - (layout.columnLocal ?? NaN) : NaN;
	else if (view?.path === o.filePath()) x = view.clientWidth - view.originLeft;
	x = x / o.fontZoom - 0.02;
	return x > 0 ? x : Infinity;
}

function slideInsideWalls(box: BBox, t: TransformParams, left?: number, right?: number): TransformParams {
	const { x, y } = wallSlide(box, transformedBox(box, t), left, right);
	return x === 0 && y === 0 ? t : { ...t, shift: { x, y } };
}

export function wallSlide(box: BBox, out: BBox, left = 0, right = Infinity): { x: number; y: number } {
	const wallX = Math.min(left, box.x), wallY = Math.min(0, box.y), past = out.x + out.width - Math.max(right, box.x + box.width);
	return {
		x: out.x < wallX - WALL_TOLERANCE ? wallX - out.x : past > WALL_TOLERANCE ? Math.max(wallX - out.x, -past) : 0,
		y: out.y < wallY - WALL_TOLERANCE ? wallY - out.y : 0,
	};
}

export function farWallSlide(box: BBox, out: BBox, right: number, bottom: number): { x: number; y: number } {
	const wallX = Math.max(right, box.x + box.width), wallY = Math.max(bottom, box.y + box.height);
	const outX = out.x + out.width, outY = out.y + out.height;
	return {
		x: outX > wallX + WALL_TOLERANCE ? wallX - outX : 0,
		y: outY > wallY + WALL_TOLERANCE ? wallY - outY : 0,
	};
}

export function transformPoint(p: Point2, t: TransformParams): Point2 {
	const m = previewMatrix(t);
	return { x: m[0] * p.x + m[2] * p.y + m[4], y: m[1] * p.x + m[3] * p.y + m[5] };
}

export function previewMatrix(t: TransformParams): [number, number, number, number, number, number] {
	const c = Math.cos(t.angle) * t.scale;
	const s = Math.sin(t.angle) * t.scale;
	const { x, y } = t.pivot, shift = t.shift;
	return [c, s, -s, c, x - c * x + s * y + (shift ? shift.x : 0), y - s * x - c * y + (shift ? shift.y : 0)];
}

export function transformedBox(box: BBox, t: TransformParams): BBox {
	const corners = [
		transformPoint({ x: box.x, y: box.y }, t),
		transformPoint({ x: box.x + box.width, y: box.y }, t),
		transformPoint({ x: box.x, y: box.y + box.height }, t),
		transformPoint({ x: box.x + box.width, y: box.y + box.height }, t),
	];
	const xs = corners.map((p) => p.x);
	const ys = corners.map((p) => p.y);
	const x = Math.min(...xs);
	const y = Math.min(...ys);
	return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

export function shapeOf(stroke: InkStroke): StrokeShape {
	const shape: StrokeShape = {
		points: stroke.points.map((p) => ({ ...p })),
		width: stroke.width,
		bbox: { ...stroke.bbox },
	};
	if (stroke.lineAnchor) shape.lineAnchor = { ...stroke.lineAnchor };
	return shape;
}

export function transformStorePoint(p: Point2, t: TransformParams, dy: number, dx = 0): Point2 {
	const q = transformPoint({ x: p.x + dx, y: p.y + dy }, t);
	return { x: q.x - dx, y: q.y - dy };
}

export function transformedShape(stroke: InkStroke, t: TransformParams, dy: number, dx = 0): StrokeShape {
	const t0 = stroke.points[0]?.t ?? 0;
	const points = stroke.points.map((p) => {
		const q = transformStorePoint(p, t, dy, dx);
		return { ...p, x: q.x, y: q.y, t: scaledTime(p.t, t0, t.scale) };
	});
	const width = stroke.width * t.scale;
	const bbox = computeBBox(points, width * 2);
	const shape: StrokeShape = { points, width, bbox };
	if (stroke.lineAnchor) shape.lineAnchor = { ...stroke.lineAnchor, y: stroke.lineAnchor.y + (bbox.y - stroke.bbox.y) };
	return shape;
}

export function scaledTime(time: number, t0: number, scale: number): number {
	return scale === 1 ? time : Math.round(t0 + (time - t0) * scale);
}

export function handleInput(pointerType: string): HandleInput {
	return pointerType === "touch" ? "touch" : pointerType === "mouse" ? "mouse" : "pen";
}

export interface TransformEdits {
	readonly strokeIds: readonly string[];
	readonly before: readonly StrokeShape[];
	readonly after: readonly StrokeShape[];
}

export function transformEdits(
	strokes: readonly InkStroke[],
	ids: readonly string[],
	t: TransformParams,
	dyOf: (stroke: InkStroke) => number,
	dxOf?: (stroke: InkStroke) => number
): TransformEdits {
	const wanted = new Set(ids);
	const strokeIds: string[] = [];
	const before: StrokeShape[] = [];
	const after: StrokeShape[] = [];
	for (const s of strokes) {
		if (!wanted.has(s.id)) continue;
		strokeIds.push(s.id);
		before.push(shapeOf(s));
		after.push(transformedShape(s, t, dyOf(s), dxOf ? dxOf(s) : 0));
	}
	return { strokeIds, before, after };
}

export function pictureMatrix(t: TransformParams, cam: CameraState, k: number): [number, number, number, number, number, number] {
	const [a, b, c, d, e, f] = previewMatrix(t);
	const ex = k * (a * cam.x + c * cam.y + e - cam.x);
	const fy = k * (b * cam.x + d * cam.y + f - cam.y);
	return [a, b, c, d, ex, fy];
}

export interface HandleContext {
	save(): void;
	restore(): void;
	beginPath(): void;
	moveTo(x: number, y: number): void;
	lineTo(x: number, y: number): void;
	arc(x: number, y: number, r: number, start: number, end: number): void;
	rect(x: number, y: number, w: number, h: number): void;
	fill(): void;
	stroke(): void;
	setLineDash(segments: number[]): void;
	fillStyle: string | CanvasGradient | CanvasPattern;
	strokeStyle: string | CanvasGradient | CanvasPattern;
	lineWidth: number;
}

export function drawTransformHandles(ctx: HandleContext, box: BBox & { cornersOnly?: boolean }, cam: CameraState, color: string, cssScale = 1, t: TransformParams = IDENTITY_TRANSFORM): void {
	const frame = framePoints(box, t, cam.zoom, cssScale), h = frame.handles, foot = frame.stemFoot;
	const sx = (p: Point2) => (p.x - cam.x) * cam.zoom;
	const sy = (p: Point2) => (p.y - cam.y) * cam.zoom;
	const side = HANDLE_DRAW_PX / cssScale, half = side / 2;
	ctx.save();
	ctx.setLineDash([]);
	ctx.lineWidth = 1.5 / cssScale;
	ctx.strokeStyle = color;
	ctx.fillStyle = color;
	if (!box.cornersOnly) {
		const knob = h.rotate;
		ctx.beginPath();
		ctx.moveTo(sx(foot), sy(foot));
		ctx.lineTo(sx(knob), sy(knob));
		ctx.stroke();
		ctx.beginPath();
		ctx.arc(sx(knob), sy(knob), half, 0, Math.PI * 2);
		ctx.fill();
	}
	ctx.beginPath();
	for (const id of ["nw", "ne", "se", "sw"] as const) ctx.rect(sx(h[id]) - half, sy(h[id]) - half, side, side);
	ctx.fill();
	ctx.restore();
}

export const ATTACH_BUTTON_DRAW_PX = 28;
export const ATTACH_BUTTON_POINTER_PX = 28;
export const ATTACH_BUTTON_GAP_PX = 12;

export function attachButtonPoint(box: BBox, zoom: number, cssScale = 1): Point2 {
	const bottom = box.y + box.height + BOX_PAD_PX / (zoom * cssScale);
	return { x: box.x + box.width / 2, y: bottom + (ATTACH_BUTTON_GAP_PX + ATTACH_BUTTON_DRAW_PX / 2) / (zoom * cssScale) };
}

export function hitAttachButton(box: BBox, zoom: number, at: Point2, input: HandleInput, cssScale = 1): boolean {
	const half = (input === "touch" ? HANDLE_TOUCH_PX : ATTACH_BUTTON_POINTER_PX) / 2 / (zoom * cssScale);
	const p = attachButtonPoint(box, zoom, cssScale);
	return Math.abs(at.x - p.x) <= half && Math.abs(at.y - p.y) <= half;
}

export interface AttachButtonState {
	attach: boolean;
	detach: boolean;
	kinds: { strokes: number; boxes: number; images: number };
	lassoActive: boolean;
	moving: boolean;
}

export function attachButtonShown(s: AttachButtonState): boolean {
	return (s.attach || s.detach) && s.kinds.strokes > 0 && !s.lassoActive && !s.moving;
}

export interface AttachButtonColours {
	attached: string;
	loose: string;
	background: string;
}

export function drawAttachButton(ctx: CanvasRenderingContext2D, box: BBox, cam: CameraState, attached: boolean, colours: AttachButtonColours, cssScale = 1, noteLink = false): void {
	const p = attachButtonPoint(box, cam.zoom, cssScale);
	const u = 1 / cssScale;
	const x = (p.x - cam.x) * cam.zoom, y = (p.y - cam.y) * cam.zoom, r = (ATTACH_BUTTON_DRAW_PX / 2) * u;
	ctx.save();
	ctx.setLineDash([]);
	ctx.lineWidth = 1.5 * u;
	const fill = attached ? colours.attached : colours.loose;
	ctx.fillStyle = fill;
	ctx.strokeStyle = fill;
	ctx.beginPath();
	ctx.arc(x, y, r - u, 0, Math.PI * 2);
	ctx.fill();
	ctx.stroke();
	ctx.strokeStyle = colours.background;
	if (!noteLink || !drawNoteLink(ctx, x, y, 16 * u)) {
		ctx.lineWidth = 2 * u;
		for (const dx of [-3, 3]) {
			ctx.beginPath();
			ctx.arc(x + dx * u, y, 4 * u, 0, Math.PI * 2);
			ctx.stroke();
		}
	}
	ctx.restore();
}
