import { computeBBox, type InkStroke } from "../ink/Stroke";
import { DWELL_MS, snapKindOf, type SnappedKind } from "../ink/ShapeSnap";
import { snapTry } from "../diag/SnapTryRow";
import { drawStroke } from "../ink/StrokeRenderer";
import { worldToScreen, type CameraState } from "../camera/coordinates";
import { farWallSlide, scaledTime, wallSlide } from "./LassoTransform";
import { visualToNote } from "./ZoomScale";

interface PreviewHost {
	clock: Pick<Window, "setTimeout" | "clearTimeout">;
	valid(): boolean;
	snapshot(): InkStroke[];
	show(stroke: InkStroke): boolean;
	hide(): void;
	world?(x: number, y: number): { x: number; y: number };
	ended?(): void;
	frame?: { request(draw: () => void): number; cancel(id: number): void };
	scale?(): number;
	walls?: { right: number; bottom: number };
}

const ADJUST_SLOP = 4;
const ADJUST_MIN_RADIUS = 8;
const MIN_SCALE = 0.25;
const MAX_SCALE = 4;
const SQUARE_SNAP = 4 * Math.PI / 180;
const LATE_MS = 4;

const fitNotePen = (stroke: InkStroke, dwellConfirmed: boolean): InkStroke | null => snapTry(stroke, dwellConfirmed, "note pen");

function turnFor(kind: SnappedKind | undefined, angle: number): number {
	if (kind === "circle") return 0;
	if (kind === "line" || kind === "rectangle" || kind === "triangle") {
		const square = Math.round(angle / (Math.PI / 2)) * (Math.PI / 2);
		if (Math.abs(angle - square) <= SQUARE_SNAP) return square;
	}
	return angle;
}

export function transformed(base: InkStroke, cx: number, cy: number, scale: number, angle: number): InkStroke {
	const cos = Math.cos(angle) * scale, sin = Math.sin(angle) * scale;
	const t0 = base.points[0]?.t ?? 0;
	const points = base.points.map(p => {
		const dx = p.x - cx, dy = p.y - cy;
		return { ...p, x: cx + dx * cos - dy * sin, y: cy + dx * sin + dy * cos, t: scaledTime(p.t, t0, scale) };
	});
	return { ...base, points, bbox: computeBBox(points, base.width * 2) };
}

function moved(stroke: InkStroke, dx: number, dy: number): InkStroke {
	const points = stroke.points.map(p => ({ ...p, x: p.x + dx, y: p.y + dy }));
	return { ...stroke, points, bbox: { ...stroke.bbox, x: stroke.bbox.x + dx, y: stroke.bbox.y + dy } };
}

export class SnapPreview {
	private timer: number | null = null;
	private epoch = 0;
	private body: InkStroke | null = null;
	private candidate: InkStroke | null = null;
	private shown: InkStroke | null = null;
	private pivot: { cx: number; cy: number; r: number; a: number } | null = null;
	private live = false;
	private x = 0;
	private y = 0;
	private movedAt = Number.NEGATIVE_INFINITY;
	private pending: { x: number; y: number } | null = null;
	private frameId: number | null = null;
	private settleId: number | null = null;
	constructor(private host: PreviewHost, private fit = fitNotePen) {}
	start(x: number, y: number): void {
		this.clear();
		this.live = true;
		this.x = x; this.y = y;
		this.arm(DWELL_MS);
	}
	get holding(): boolean {
		return this.candidate !== null;
	}
	move(x: number, y: number): boolean {
		if (!this.check()) return false;
		if (this.candidate) { this.adjust(x, y); return true; }
		if (Math.hypot(x - this.x, y - this.y) <= this.slack()) return false;
		this.x = x; this.y = y;
		this.movedAt = Date.now();
		if (this.timer === null && this.settleId === null) this.arm(DWELL_MS);
		return false;
	}
	private adjust(x: number, y: number): void {
		const base = this.candidate!;
		if (!this.pivot) {
			if (Math.hypot(x - this.x, y - this.y) <= this.slack()) return;
			const w = this.toWorld(x, y);
			const cx = base.bbox.x + base.bbox.width / 2, cy = base.bbox.y + base.bbox.height / 2;
			this.pivot = { cx, cy, r: Math.hypot(w.x - cx, w.y - cy), a: Math.atan2(w.y - cy, w.x - cx) };
			return;
		}
		const frame = this.host.frame;
		if (!frame) { this.showAt(x, y); return; }
		this.pending = { x, y };
		if (this.frameId !== null) return;
		const epoch = this.epoch;
		this.frameId = frame.request(() => {
			this.frameId = null;
			if (epoch !== this.epoch || !this.check()) return;
			this.flush();
		});
	}
	private flush(): void {
		if (this.frameId !== null) { this.host.frame?.cancel(this.frameId); this.frameId = null; }
		const at = this.pending;
		this.pending = null;
		if (at && this.candidate && this.pivot) this.showAt(at.x, at.y);
	}
	private showAt(x: number, y: number): void {
		const base = this.candidate!;
		const p = this.pivot!;
		const w = this.toWorld(x, y);
		const scale = p.r < ADJUST_MIN_RADIUS ? 1
			: Math.min(MAX_SCALE, Math.max(MIN_SCALE, Math.hypot(w.x - p.cx, w.y - p.cy) / p.r));
		const angle = turnFor(snapKindOf(base), Math.atan2(w.y - p.cy, w.x - p.cx) - p.a);
		const resized = transformed(base, p.cx, p.cy, scale, angle);
		const walls = this.host.walls;
		const far = walls ? farWallSlide(base.bbox, resized.bbox, walls.right, walls.bottom) : { x: 0, y: 0 };
		const inside = far.x === 0 && far.y === 0 ? resized : moved(resized, far.x, far.y);
		const slide = wallSlide(base.bbox, inside.bbox);
		const next = slide.x === 0 && slide.y === 0 ? inside : moved(inside, slide.x, slide.y);
		this.shown = this.host.show(next) ? next : null;
	}
	private slack(): number {
		return visualToNote(ADJUST_SLOP, this.host.scale?.() ?? 1);
	}
	private toWorld(x: number, y: number): { x: number; y: number } {
		return this.host.world ? this.host.world(x, y) : { x, y };
	}
	check(): boolean {
		if (!this.live) return false;
		if (!this.host.valid()) { this.clear(); return false; }
		return true;
	}
	private arm(ms: number): void {
		const epoch = this.epoch;
		const due = Date.now() + ms;
		this.timer = this.host.clock.setTimeout(() => {
			if (epoch !== this.epoch || !this.check()) return;
			this.timer = null;
			const rest = this.movedAt + DWELL_MS - Date.now();
			if (rest > 0) { this.arm(rest); return; }
			if (Date.now() - due > LATE_MS) { this.settle(); return; }
			this.showFit();
		}, ms);
	}
	private settle(): void {
		const frame = this.host.frame;
		if (!frame) { this.arm(0); return; }
		const epoch = this.epoch;
		this.settleId = frame.request(() => {
			this.settleId = null;
			if (epoch !== this.epoch || !this.check() || this.timer !== null) return;
			const rest = this.movedAt + DWELL_MS - Date.now();
			if (rest > 0) this.arm(rest); else this.showFit();
		});
	}
	private showFit(): void {
		const strokes = this.host.snapshot();
		if (strokes.length !== 1) return;
		const body = strokes[0]!;
		const candidate = this.fit(body, true);
		if (candidate && this.host.show(candidate)) {
			this.body = body;
			this.candidate = candidate;
			this.shown = candidate;
		}
	}
	take(final: InkStroke[]): InkStroke | null {
		if (this.check()) this.flush();
		const body = this.body;
		const stroke = final[0];
		const matches = this.check() && this.shown && body && final.length === 1 && stroke &&
			stroke.points.length === body.points.length && body.points.every((point, i) => {
				const end = stroke.points[i]!;
				return point.x === end.x && point.y === end.y && point.t === end.t;
			});
		const shown = matches ? this.shown : null;
		this.reset();
		return shown;
	}
	clear(): void {
		const held = this.candidate !== null;
		this.reset();
		if (held) this.host.ended?.();
	}
	private reset(): void {
		this.epoch++;
		if (this.timer !== null) this.host.clock.clearTimeout(this.timer);
		this.timer = null;
		if (this.frameId !== null) this.host.frame?.cancel(this.frameId);
		this.frameId = null;
		if (this.settleId !== null) this.host.frame?.cancel(this.settleId);
		this.settleId = null;
		this.pending = null;
		this.movedAt = Number.NEGATIVE_INFINITY;
		this.live = false;
		this.body = null;
		this.candidate = null;
		this.shown = null;
		this.pivot = null;
		this.host.hide();
	}
}

const GROW_ROOM = 1.25;

export const SNAP_PREVIEW_CLASS = "handwriting-snap-preview";

export class SnapPreviewCanvas {
	private canvas: HTMLCanvasElement | null = null;
	private backing = 0;
	constructor(private readonly cls = SNAP_PREVIEW_CLASS) {}
	get element(): HTMLCanvasElement | null {
		return this.canvas;
	}
	show(parent: HTMLElement, cam: CameraState, stroke: InkStroke, width: number, height: number, backing: number,
		floor?: { backing: number; dpr: number }): boolean {
		const box = stroke.bbox;
		const start = worldToScreen(cam, box.x, box.y);
		const end = worldToScreen(cam, box.x + box.width, box.y + box.height);
		const left = Math.max(0, Math.floor(start.x - 2));
		const top = Math.max(0, Math.floor(start.y - 2));
		const right = Math.min(width, Math.ceil(end.x + 2));
		const bottom = Math.min(height, Math.ceil(end.y + 2));
		if (![left, top, right, bottom, backing].every(Number.isFinite) || right <= left || bottom <= top || backing <= 0) { this.clear(); return false; }
		if (this.canvas && this.canvas.parentElement !== parent) this.clear();
		const fresh = !this.canvas;
		const canvas = this.canvas ?? parent.createEl("canvas");
		if (fresh) {
			canvas.className = this.cls;
			canvas.setAttribute("aria-hidden", "true");
		}
		Object.assign(canvas.style, { position: "absolute", pointerEvents: "none", opacity: "0.45", zIndex: "4" });
		const w = Math.ceil((right-left) * backing), h = Math.ceil((bottom-top) * backing);
		const ctx = canvas.getContext("2d");
		if (!ctx) { canvas.remove(); this.canvas = null; this.backing = 0; return false; }
		if (fresh || this.backing !== backing) { canvas.width = w; canvas.height = h; }
		else if (canvas.width < w || canvas.height < h) {
			const maxW = Math.floor(width * backing), maxH = Math.floor(height * backing);
			canvas.width = Math.max(w, Math.min(maxW, Math.ceil(Math.max(canvas.width, w) * GROW_ROOM)));
			canvas.height = Math.max(h, Math.min(maxH, Math.ceil(Math.max(canvas.height, h) * GROW_ROOM)));
		}
		else { ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, canvas.width, canvas.height); }
		this.backing = backing;
		const boxW = canvas.width / backing, boxH = canvas.height / backing;
		const x = Math.max(0, Math.min(left, width - boxW)), y = Math.max(0, Math.min(top, height - boxH));
		Object.assign(canvas.style, { left: `${x}px`, top: `${y}px`, width: `${boxW}px`, height: `${boxH}px` });
		ctx.setTransform(backing, 0, 0, backing, 0, 0);
		drawStroke(ctx, { ...cam, x: cam.x+x/cam.zoom, y: cam.y+y/cam.zoom }, stroke, undefined, true, false, floor);
		if (fresh) parent.appendChild(canvas);
		this.canvas = canvas;
		return true;
	}
	clear(): void {
		if (!this.canvas) return;
		this.canvas.remove();
		this.canvas.width = this.canvas.height = 0;
		this.canvas = null;
		this.backing = 0;
	}
}
