import { CameraState } from "../camera/coordinates";
import { PenSample } from "../input/PointerRouter";
import { PenStyle, widthForPressure } from "./PenStyle";
import { Point2 } from "./Smoothing";
import { flooredHalfWidth } from "./WidthFloor";
import { discFloor, fillRibbon } from "./RibbonRenderer";
import { liveInkColorFor } from "./InkTheme";
import type { InkStroke } from "./Stroke";
import { strokeRev } from "./StrokeRev";
import { canvasLayerBox } from "../inline/ZoomScale";
import { drawAttachButton as paintAttachButton, drawTransformHandles, framePoints, type AttachButtonColours, type TransformParams } from "../inline/LassoTransform";

const TAIL_TIP_TAPER = 0.5;

const COMPACT_TILE_CSS_PX = 256;

const COMPACT_TILE_MAX_ZOOM = 2;

function compactTileSidePx(backing: number, dpr: number): number {
	return backing <= COMPACT_TILE_MAX_ZOOM * dpr * (1 + 1e-9)
		? COMPACT_TILE_CSS_PX * backing
		: COMPACT_TILE_CSS_PX * COMPACT_TILE_MAX_ZOOM * dpr;
}

type LiveHead = {
	cam: CameraState;
	style: PenStyle;
	from: Point2;
	to: Point2;
	pressure: number;
	hwWorld: number;
};

type LivePrediction = {
	fromX: number;
	fromY: number;
	points: readonly PenSample[];
	lineWidthPx: number;
};

type InlineBacking = {
	width: number;
	height: number;
	backing: number;
	dpr: number;
	cssScale: number;
	hostZoom: boolean;
	grid: number | null;
	tileW: number;
	tileH: number;
};

function discPath(ctx: CanvasRenderingContext2D, cam: CameraState, p: Readonly<{ x: number; y: number; hw: number }>, floorR: number): void {
	const r = Math.max(floorR, p.hw * cam.zoom);
	const sx = (p.x - cam.x) * cam.zoom;
	const sy = (p.y - cam.y) * cam.zoom;
	ctx.moveTo(sx + r, sy);
	ctx.arc(sx, sy, r, 0, Math.PI * 2, true);
}

const CUT_BACK_REACH_PX = 1.5;

function runDir(cam: CameraState, run: Readonly<{ from: Point2; to: Point2 }> | undefined): { x: number; y: number } | undefined {
	if (!run) return undefined;
	const dx = (run.to.x - run.from.x) * cam.zoom, dy = (run.to.y - run.from.y) * cam.zoom, l = Math.hypot(dx, dy);
	return l > 1e-6 ? { x: dx / l, y: dy / l } : undefined;
}

function cutPath(ctx: CanvasRenderingContext2D, cam: CameraState, end: Readonly<{ x: number; y: number; hw: number }>, dir: { x: number; y: number } | undefined, floorR: number): void {
	discPath(ctx, cam, end, floorR);
	if (!dir) return;
	const R = Math.max(floorR, end.hw * cam.zoom) + CUT_BACK_REACH_PX;
	const sx = (end.x - cam.x) * cam.zoom, sy = (end.y - cam.y) * cam.zoom;
	const a = Math.atan2(dir.y, dir.x), q = Math.PI / 2;
	ctx.moveTo(sx + R * Math.cos(a - q), sy + R * Math.sin(a - q));
	ctx.arc(sx, sy, R, a - q, a - 3 * q, true);
	ctx.closePath();
}

function cutContour(ctx: CanvasRenderingContext2D, cam: CameraState, end: Readonly<{ x: number; y: number; hw: number }>, dir: { x: number; y: number } | undefined, floorR: number): void {
	if (!dir) {
		discPath(ctx, cam, end, floorR);
		return;
	}
	const r = Math.max(floorR, end.hw * cam.zoom), R = r + CUT_BACK_REACH_PX;
	const sx = (end.x - cam.x) * cam.zoom, sy = (end.y - cam.y) * cam.zoom;
	const a = Math.atan2(dir.y, dir.x), q = Math.PI / 2;
	ctx.moveTo(sx + r * Math.cos(a + q), sy + r * Math.sin(a + q));
	ctx.arc(sx, sy, r, a + q, a - q, true);
	ctx.lineTo(sx + R * Math.cos(a - q), sy + R * Math.sin(a - q));
	ctx.arc(sx, sy, R, a - q, a - 3 * q, true);
	ctx.closePath();
}

function compactTile(width: number, height: number, backing: number, grid: number | null, dpr: number): { tileW: number; tileH: number } {
	if (!grid) return { tileW: 0, tileH: 0 };
	const fullW = Math.round(width * backing), fullH = Math.round(height * backing);
	const side = Math.ceil(compactTileSidePx(backing, dpr) / grid) * grid;
	const tileW = Math.min(side, Math.floor(fullW / grid) * grid);
	const tileH = Math.min(side, Math.floor(fullH / grid) * grid);
	return tileW > 0 && tileH > 0 && tileW * tileH < fullW * fullH ? { tileW, tileH } : { tileW: 0, tileH: 0 };
}

function tileOrigin(lo: number, hi: number, tile: number, full: number, grid: number): number {
	const min = Math.max(0, hi - tile);
	const max = Math.min(lo, Math.floor((full - tile) / grid) * grid);
	const centred = Math.floor(((lo + hi) / 2 - tile / 2) / grid) * grid;
	return Math.min(max, Math.max(min, centred));
}

function backingGrid(backing: number, cssScale: number, dpr: number, hostZoom: boolean): number | null {
	if (!(backing > 0) || !(cssScale > 0) || !(dpr > 0) ||
		![backing, cssScale, dpr].every(Number.isFinite)) return null;
	const k = !hostZoom && cssScale < 1 ? cssScale : 1;
	const whole = (n: number) => Math.abs(n - Math.round(n)) < 1e-8;
	for (let grid = 1; grid <= 64; grid++) {
		if (whole(grid * cssScale * dpr / backing) &&
			whole(64 * grid / backing) && whole(64 * grid * k / backing)) return grid;
	}
	if ((hostZoom || cssScale >= 1) && Math.abs(cssScale * dpr / backing - 1) <= 1e-9) return 1;
	return null;
}

type ContextState = {
	lineCap: CanvasLineCap;
	lineJoin: CanvasLineJoin;
	lineWidth: number;
	strokeStyle: string | CanvasGradient | CanvasPattern;
	fillStyle: string | CanvasGradient | CanvasPattern;
	globalAlpha: number;
	globalCompositeOperation: GlobalCompositeOperation;
	lineDash: number[];
	lineDashOffset: number;
	miterLimit: number;
	filter: string;
	imageSmoothingEnabled: boolean;
	shadowBlur: number;
	shadowColor: string;
	shadowOffsetX: number;
	shadowOffsetY: number;
	font: string;
	textAlign: CanvasTextAlign;
	textBaseline: CanvasTextBaseline;
};

export class TailRenderer {
	private ctx: CanvasRenderingContext2D;
	private dirty: { x0: number; y0: number; x1: number; y1: number } | null = null;
	private readonly requested: boolean;
	private spacePaths = new WeakMap<InkStroke,{rev:number;path:Path2D}>();
	private blank = false;
	private untrackedPixels = true;
	private backingScaleX = 1;
	private backingScaleY = 1;
	private inlineBacking: InlineBacking | null = null;
	private hostDiscScreen: { backing: number; dpr: number } | null = null;
	private get discScreen(): { backing: number; dpr: number } | undefined { return this.inlineBacking ?? this.hostDiscScreen ?? undefined; }
	private backingMode: "full" | "compact" | "empty" = "full";
	private originX = 0;
	private originY = 0;
	private backingResizeTotal = 0;
	private fullFallbacks = 0;
	private translateSupport: boolean | undefined;
	beforeWrite?: () => void;
	get provenBlank(): boolean { return this.blank; }
	get resizeTotal(): number { return this.backingResizeTotal; }
	get fullFallbackTotal(): number { return this.fullFallbacks; }
	get inlineGrid(): { grid: number | null; mode: "full" | "compact" | "empty" } | null {
		return this.inlineBacking ? { grid: this.inlineBacking.grid, mode: this.backingMode } : null;
	}
	private fallBackToFullSurface(): void {
		if (this.backingMode !== "full") this.fullFallbacks++;
		this.restoreFullSurface();
	}
	noteBackingCleared(): void { this.blank = true; this.untrackedPixels = false; }
	private contextState(): ContextState {
		const c = this.ctx;
		return {
			lineCap: c.lineCap, lineJoin: c.lineJoin, lineWidth: c.lineWidth,
			strokeStyle: c.strokeStyle, fillStyle: c.fillStyle,
			globalAlpha: c.globalAlpha, globalCompositeOperation: c.globalCompositeOperation,
			lineDash: c.getLineDash?.() ?? [], lineDashOffset: c.lineDashOffset,
			miterLimit: c.miterLimit, filter: c.filter, imageSmoothingEnabled: c.imageSmoothingEnabled,
			shadowBlur: c.shadowBlur, shadowColor: c.shadowColor,
			shadowOffsetX: c.shadowOffsetX, shadowOffsetY: c.shadowOffsetY,
			font: c.font, textAlign: c.textAlign, textBaseline: c.textBaseline,
		};
	}
	private restoreContext(state: ContextState): void {
		const c = this.ctx;
		c.lineCap = state.lineCap; c.lineJoin = state.lineJoin; c.lineWidth = state.lineWidth;
		c.strokeStyle = state.strokeStyle; c.fillStyle = state.fillStyle;
		c.globalAlpha = state.globalAlpha; c.globalCompositeOperation = state.globalCompositeOperation;
		c.setLineDash(state.lineDash); c.lineDashOffset = state.lineDashOffset;
		c.miterLimit = state.miterLimit; c.filter = state.filter;
		c.imageSmoothingEnabled = state.imageSmoothingEnabled;
		c.shadowBlur = state.shadowBlur; c.shadowColor = state.shadowColor;
		c.shadowOffsetX = state.shadowOffsetX; c.shadowOffsetY = state.shadowOffsetY;
		c.font = state.font; c.textAlign = state.textAlign; c.textBaseline = state.textBaseline;
	}
	private translateSupported(): boolean {
		if (this.translateSupport === undefined) {
			const css = (this.canvas.ownerDocument?.defaultView as unknown as { CSS?: { supports?: (property: string, value: string) => boolean } } | null | undefined)?.CSS;
			this.translateSupport = css?.supports?.("translate", "1px 1px") === true;
		}
		return this.translateSupport;
	}
	private placeInlineBacking(): void {
		const config = this.inlineBacking;
		if (!config) return;
		const width = this.backingMode === "full" ? config.width : this.canvas.width / config.backing;
		const height = this.backingMode === "full" ? config.height : this.canvas.height / config.backing;
		const box = canvasLayerBox(width, height, config.cssScale, config.hostZoom);
		const style = this.canvas.style;
		const translation = this.originX || this.originY
			? `${this.originX / config.backing}px ${this.originY / config.backing}px`
			: "none";
		if (style.left !== "0px") style.left = "0px";
		if (style.top !== "0px") style.top = "0px";
		if (style.right !== "auto") style.right = "auto";
		if (style.bottom !== "auto") style.bottom = "auto";
		if (this.translateSupport === true && style.translate !== translation) style.translate = translation;
		if (style.width !== `${box.width}px`) style.width = `${box.width}px`;
		if (style.height !== `${box.height}px`) style.height = `${box.height}px`;
		if (style.transform !== box.transform) style.transform = box.transform;
		const transformOrigin = box.transform ? "0 0" : "";
		if (style.transformOrigin !== transformOrigin) style.transformOrigin = transformOrigin;
	}
	private wipeBacking(): void {
		if (this.blank) return;
		this.beforeWrite?.();
		this.ctx.save();
		this.ctx.setTransform(1, 0, 0, 1, 0, 0);
		this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
		this.ctx.restore();
		this.noteBackingCleared();
	}
	private emptySize(config: InlineBacking): { width: number; height: number } {
		return config.tileW > 0
			? { width: config.tileW, height: config.tileH }
			: { width: Math.round(config.width * config.backing), height: Math.round(config.height * config.backing) };
	}
	private emptyBacking(config: InlineBacking): void {
		const { width, height } = this.emptySize(config);
		const keep = this.canvas.width === width && this.canvas.height === height;
		if (keep) this.wipeBacking();
		this.resizeBacking(width, height, keep ? this.originX : 0, keep ? this.originY : 0, "empty");
	}
	private resizeBacking(width: number, height: number, x: number, y: number,
		mode: "full" | "compact" | "empty"): void {
		const changed = this.canvas.width !== width || this.canvas.height !== height;
		if (changed) this.beforeWrite?.();
		const state = changed ? this.contextState() : null;
		if (this.canvas.width !== width) this.canvas.width = width;
		if (this.canvas.height !== height) this.canvas.height = height;
		if (changed) this.backingResizeTotal++;
		this.originX = x; this.originY = y; this.backingMode = mode;
		if (state) {
			this.restoreContext(state);
			this.dirty = null;
			this.noteBackingCleared();
		}
		if (mode === "empty") { this.dirty = null; this.noteBackingCleared(); }
		this.ctx.setTransform(this.backingScaleX, 0, 0, this.backingScaleY, -x, -y);
		this.placeInlineBacking();
	}
	configureInlineBacking(width: number, height: number, backing: number, cssScale: number, hostZoom: boolean): void {
		const dpr = this.canvas.ownerDocument?.defaultView?.devicePixelRatio ?? backing;
		const grid = backingGrid(backing, cssScale, dpr, hostZoom);
		this.inlineBacking = {
			width, height, backing, dpr, cssScale, hostZoom, grid,
			...(this.translateSupported() ? compactTile(width, height, backing, grid, dpr) : { tileW: 0, tileH: 0 }),
		};
		this.backingScaleX = backing;
		this.backingScaleY = backing;
		this.emptyBacking(this.inlineBacking);
	}
	placeInline(cssScale: number, hostZoom: boolean): void {
		const config = this.inlineBacking;
		if (!config) return;
		if (config.cssScale !== cssScale || config.hostZoom !== hostZoom) {
			config.cssScale = cssScale;
			config.hostZoom = hostZoom;
			const dpr = this.canvas.ownerDocument?.defaultView?.devicePixelRatio ?? config.backing;
			config.grid = backingGrid(config.backing, cssScale, dpr, hostZoom);
			Object.assign(config, this.translateSupported()
				? compactTile(config.width, config.height, config.backing, config.grid, dpr) : { tileW: 0, tileH: 0 });
			if (this.backingMode === "compact") this.restoreFullSurface(true);
			else if (this.backingMode === "empty") this.emptyBacking(config);
		}
		this.placeInlineBacking();
	}
	restoreFullSurface(preserve = false): void {
		const config = this.inlineBacking;
		if (!config || this.backingMode === "full") return;
		const x = this.originX, y = this.originY;
		const oldW = this.canvas.width, oldH = this.canvas.height;
		const oldDirty = this.dirty, oldUntracked = this.untrackedPixels, oldBlank = this.blank;
		let copy: HTMLCanvasElement | null = null;
		if (preserve && oldW > 0 && oldH > 0) {
			copy = this.canvas.cloneNode(false) as HTMLCanvasElement;
			copy.width = oldW; copy.height = oldH;
			copy.getContext("2d")?.drawImage(this.canvas, 0, 0);
		}
		this.resizeBacking(Math.round(config.width * config.backing), Math.round(config.height * config.backing), 0, 0, "full");
		if (copy) {
			this.ctx.save();
			this.ctx.setTransform(1, 0, 0, 1, 0, 0);
			this.ctx.globalAlpha = 1;
			this.ctx.globalCompositeOperation = "source-over";
			this.ctx.filter = "none";
			this.ctx.drawImage(copy, x, y);
			this.ctx.restore();
			this.blank = oldBlank;
			this.untrackedPixels = oldUntracked;
			this.dirty = oldDirty;
		}
	}
	private headRadius(hw: number, zoom: number): number {
		const band = this.inlineBacking;
		return band ? flooredHalfWidth(hw, band.backing, band.dpr) * zoom : hw * zoom;
	}
	prepareLive(head: LiveHead | null, prediction: LivePrediction | null): void {
		const config = this.inlineBacking;
		if (!config) return;
		if (!head && (!prediction || prediction.points.length === 0)) {
			this.emptyBacking(config);
			return;
		}
		let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
		const cover = (x: number, y: number, radius: number) => {
			const pad = radius + Math.max(2, 2 / config.backing);
			left = Math.min(left, x - pad); top = Math.min(top, y - pad);
			right = Math.max(right, x + pad); bottom = Math.max(bottom, y + pad);
		};
		if (head) {
			const { cam, from, to } = head;
			const radius = Math.max(0.25, this.headRadius(head.hwWorld, cam.zoom));
			cover((from.x - cam.x) * cam.zoom, (from.y - cam.y) * cam.zoom, radius);
			cover((to.x - cam.x) * cam.zoom, (to.y - cam.y) * cam.zoom, radius);
		}
		if (prediction?.points.length) {
			const radius = Math.max(0.25, prediction.lineWidthPx / 2);
			cover(prediction.fromX, prediction.fromY, radius);
			for (const point of prediction.points) cover(point.x, point.y, radius);
		}
		const grid = config.grid, b = config.backing;
		if (!grid || ![left, top, right, bottom].every(Number.isFinite)) {
			this.fallBackToFullSurface();
			return;
		}
		const x0 = Math.floor(Math.floor(left * b) / grid) * grid;
		const y0 = Math.floor(Math.floor(top * b) / grid) * grid;
		const x1 = Math.ceil(Math.ceil(right * b) / grid) * grid;
		const y1 = Math.ceil(Math.ceil(bottom * b) / grid) * grid;
		const fullW = Math.round(config.width * b), fullH = Math.round(config.height * b);
		const { tileW, tileH } = config;
		if (this.backingMode !== "full" && (x1 <= 0 || y1 <= 0 || x0 >= fullW || y0 >= fullH)) { this.emptyBacking(config); return; }
		if (x0 < 0 || y0 < 0 || x1 > fullW || y1 > fullH || x1 <= x0 || y1 <= y0 ||
			!(tileW > 0) || x1 - x0 > tileW || y1 - y0 > tileH) {
			this.fallBackToFullSurface();
			return;
		}
		if (this.backingMode === "full") return;
		const sized = this.canvas.width === tileW && this.canvas.height === tileH;
		if (sized && x0 >= this.originX && y0 >= this.originY &&
			x1 <= this.originX + tileW && y1 <= this.originY + tileH) {
			if (this.backingMode !== "compact") { this.backingMode = "compact"; this.placeInlineBacking(); }
			return;
		}
		const x = tileOrigin(x0, x1, tileW, fullW, grid), y = tileOrigin(y0, y1, tileH, fullH, grid);
		if (!sized) {
			this.resizeBacking(tileW, tileH, x, y, "compact");
			return;
		}
		this.wipeBacking();
		this.dirty = null;
		this.originX = x; this.originY = y; this.backingMode = "compact";
		this.ctx.setTransform(b, 0, 0, b, -x, -y);
		this.placeInlineBacking();
	}
	carry(shiftX: number, shiftY: number): void {
		if (shiftX === 0 && shiftY === 0) return;
		if (this.inlineBacking && this.backingMode === "empty") return;
		if (this.inlineBacking && this.backingMode === "compact") {
			const { grid, backing, width, height } = this.inlineBacking;
			const dx = Math.round(shiftX * backing), dy = Math.round(shiftY * backing);
			const x = this.originX + dx, y = this.originY + dy;
			if (grid && dx % grid === 0 && dy % grid === 0 &&
				x >= 0 && y >= 0 && x + this.canvas.width <= Math.round(width * backing) &&
				y + this.canvas.height <= Math.round(height * backing)) {
				this.beforeWrite?.();
				this.originX = x; this.originY = y;
				this.ctx.setTransform(backing, 0, 0, backing, -x, -y);
				this.placeInlineBacking();
				if (this.dirty) this.dirty = { x0: this.dirty.x0 + shiftX, y0: this.dirty.y0 + shiftY,
					x1: this.dirty.x1 + shiftX, y1: this.dirty.y1 + shiftY };
				return;
			}
		}
		this.beforeWrite?.();
		const ctx = this.ctx, bx = this.backingScaleX, by = this.backingScaleY;
		ctx.save();
		ctx.setTransform(1, 0, 0, 1, 0, 0);
		ctx.globalCompositeOperation = "copy";
		ctx.drawImage(this.canvas, Math.round(shiftX * bx), Math.round(shiftY * by));
		ctx.restore();
		if (this.dirty) this.dirty = { x0: this.dirty.x0 + shiftX, y0: this.dirty.y0 + shiftY, x1: this.dirty.x1 + shiftX, y1: this.dirty.y1 + shiftY };
	}
	private fullClearCovers(width: number, height: number): boolean {
		return Number.isFinite(width) && Number.isFinite(height) && this.backingScaleX > 0 && this.backingScaleY > 0 &&
			width >= this.canvas.width / this.backingScaleX && height >= this.canvas.height / this.backingScaleY;
	}
	private markPaint(): void {
		this.beforeWrite?.();
		this.blank = false;
		this.untrackedPixels = true;
	}

	constructor(private canvas: HTMLCanvasElement, desynchronized = false) {
		this.requested = desynchronized;
		const ctx = desynchronized
			? canvas.getContext("2d", { desynchronized: true })
			: canvas.getContext("2d");
		if (!ctx) throw new Error("Handwriting: could not acquire tail 2d context");
		this.ctx = ctx;
	}

	get actualDesynchronized(): boolean | undefined {
		return (
			this.ctx as CanvasRenderingContext2D & {
				getContextAttributes?: () => { desynchronized?: boolean };
			}
		).getContextAttributes?.().desynchronized;
	}

	describeLatency(): string {
		return `tail: req ${this.requested} | granted ${String(this.actualDesynchronized ?? "n/a")}`;
	}

	applyDpr(sx: number, sy: number = sx): void {
		this.ctx.setTransform(sx, 0, 0, sy, -this.originX, -this.originY);
		this.backingScaleX = sx;
		this.backingScaleY = sy;
	}

	clear(cssWidth?: number, cssHeight?: number): void {
		this.beforeWrite?.();
		const d = this.dirty;
		if (!d) {
			if (
				cssWidth !== undefined &&
				cssHeight !== undefined &&
				cssWidth > 0 &&
				cssHeight > 0
			) {
				this.ctx.clearRect(0, 0, cssWidth, cssHeight);
				if (this.fullClearCovers(cssWidth, cssHeight)) this.noteBackingCleared();
			}
			return;
		}
		this.ctx.clearRect(d.x0, d.y0, d.x1 - d.x0, d.y1 - d.y0);
		this.blank = !this.untrackedPixels && Number.isFinite(d.x0) && Number.isFinite(d.y0) && Number.isFinite(d.x1) && Number.isFinite(d.y1);
		this.dirty = null;
	}

	clearAll(cssWidth: number, cssHeight: number): void {
		this.beforeWrite?.();
		this.ctx.clearRect(0, 0, cssWidth, cssHeight);
		if (this.fullClearCovers(cssWidth, cssHeight)) this.noteBackingCleared();
		this.dirty = null;
	}

	drawLasso(cam: CameraState, world: readonly Point2[], color: string): void {
		if (world.length < 2) return;
		this.markPaint();
		const ctx = this.ctx, u = 1 / (this.inlineBacking?.cssScale ?? 1);
		ctx.save();
		ctx.strokeStyle = color;
		ctx.lineWidth = 1.5 * u;
		ctx.setLineDash([6 * u, 4 * u]);
		ctx.beginPath();
		ctx.moveTo((world[0]!.x - cam.x) * cam.zoom, (world[0]!.y - cam.y) * cam.zoom);
		for (let i = 1; i < world.length; i++) {
			ctx.lineTo((world[i]!.x - cam.x) * cam.zoom, (world[i]!.y - cam.y) * cam.zoom);
		}
		ctx.closePath();
		ctx.stroke();
		ctx.restore();
		this.dirty = null;
	}

	drawSelectionBox(
		cam: CameraState,
		box: { x: number; y: number; width: number; height: number },
		color: string,
		handles = false,
		step?: TransformParams
	): void {
		this.markPaint();
		const ctx = this.ctx, u = 1 / (this.inlineBacking?.cssScale ?? 1);
		const pad = 6 * u;
		ctx.save();
		ctx.strokeStyle = color;
		ctx.lineWidth = 1.5 * u;
		ctx.setLineDash([4 * u, 4 * u]);
		if (step) {
			const corners = framePoints(box, step, cam.zoom, this.inlineBacking?.cssScale ?? 1).corners;
			ctx.beginPath();
			ctx.moveTo((corners[0].x - cam.x) * cam.zoom, (corners[0].y - cam.y) * cam.zoom);
			for (let i = 1; i < 4; i++) ctx.lineTo((corners[i]!.x - cam.x) * cam.zoom, (corners[i]!.y - cam.y) * cam.zoom);
			ctx.closePath();
			ctx.stroke();
		} else {
			ctx.strokeRect(
				(box.x - cam.x) * cam.zoom - pad,
				(box.y - cam.y) * cam.zoom - pad,
				box.width * cam.zoom + pad * 2,
				box.height * cam.zoom + pad * 2
			);
		}
		ctx.restore();
		if (handles) drawTransformHandles(ctx, box, cam, color, this.inlineBacking?.cssScale ?? 1, step);
		this.dirty = null;
	}

	drawAttachButton(cam: CameraState, box: { x: number; y: number; width: number; height: number }, attached: boolean, colours: AttachButtonColours, noteLink = false): void {
		this.markPaint();
		paintAttachButton(this.ctx, box, cam, attached, colours, this.inlineBacking?.cssScale ?? 1, noteLink);
		this.dirty = null;
	}

	drawGroupTag(cam: CameraState, box: { x: number; y: number }, label: string, color: string, background: string, cssScale: number): void {
		this.markPaint();
		drawTagPill(this.ctx, cam, box, label, color, background, cssScale);
		this.dirty = null;
	}

	drawAttachPin(cam: CameraState, at: Point2, color: string, background: string, cssScale: number): void {
		this.markPaint();
		drawPin(this.ctx, cam, at, color, background, cssScale);
		this.dirty = null;
	}

	drawSpaceDivider(cam: CameraState, yWorld: number, color: string, cssWidth: number): void {
		this.markPaint();
		const y = (yWorld - cam.y) * cam.zoom;
		const ctx = this.ctx;
		ctx.save();
		ctx.strokeStyle = color;
		ctx.lineWidth = 1.5;
		ctx.setLineDash([8, 5]);
		ctx.beginPath();
		ctx.moveTo(0, y);
		ctx.lineTo(cssWidth, y);
		ctx.stroke();
		ctx.restore();
		this.dirty = null;
	}

	spaceStrokeOnScreen(cam:CameraState,stroke:InkStroke,width:number,height:number,cssScale:number):boolean {
		const b=stroke.bbox,pad=4/cssScale;
		return !((b.x+b.width-cam.x)*cam.zoom < -pad || (b.y+b.height-cam.y)*cam.zoom < -pad ||
			(b.x-cam.x)*cam.zoom > width+pad || (b.y-cam.y)*cam.zoom > height+pad || !stroke.points.length);
	}

	drawSpaceStroke(cam:CameraState,stroke:InkStroke,color:string,width:number,height:number,cssScale:number,into?:CanvasRenderingContext2D):boolean {
		if(into?!stroke.points.length:!this.spaceStrokeOnScreen(cam,stroke,width,height,cssScale))return false;
		if(!into)this.markPaint();
		let cached=this.spacePaths.get(stroke);
		const rev=strokeRev(stroke);
		if(!cached||cached.rev!==rev){
			const path=new Path2D(),points=stroke.points;
			path.moveTo(points[0]!.x,points[0]!.y);
			for(let i=1;i<points.length;i++)path.lineTo(points[i]!.x,points[i]!.y);
			if(points.length===1)path.lineTo(points[0]!.x+.001,points[0]!.y);
			cached={rev,path};this.spacePaths.set(stroke,cached);
		}
		const ctx=into??this.ctx;
		ctx.save();ctx.translate(-cam.x*cam.zoom,-cam.y*cam.zoom);ctx.scale(cam.zoom,cam.zoom);
		ctx.strokeStyle=color;ctx.globalAlpha=.65;ctx.lineWidth=Math.max(stroke.width,4/(cssScale*cam.zoom));
		ctx.lineCap="round";ctx.lineJoin="round";ctx.setLineDash([]);ctx.stroke(cached.path);ctx.restore();
		if(!into)this.dirty=null;
		return true;
	}

	drawSpaceLabel(cam:CameraState,yWorld:number,label:string,color:string,cssScale:number,landing=false,left=0):void {
		this.markPaint();
		const ctx=this.ctx,y=(yWorld-cam.y)*cam.zoom;
		ctx.save();ctx.translate(left,y);ctx.scale(1/cssScale,1/cssScale);
		ctx.font="12px sans-serif";ctx.fillStyle=color;ctx.strokeStyle=color;ctx.lineWidth=2;ctx.setLineDash([]);
		if(landing){ctx.beginPath();ctx.moveTo(8,-4);ctx.lineTo(8,4);ctx.moveTo(8,0);ctx.lineTo(30,0);ctx.stroke();}
		ctx.fillText(label,landing?36:8,landing?16:-7);ctx.restore();this.dirty=null;
	}

	setDiscScreen(screen: { backing: number; dpr: number } | null): void {
		this.hostDiscScreen = screen ? { backing: screen.backing, dpr: screen.dpr } : null;
	}

	drawHead(
		cam: CameraState,
		style: PenStyle,
		from: Point2,
		to: Point2,
		pressure: number,
		hwWorld?: number
	): void {
		const x1 = (from.x - cam.x) * cam.zoom;
		const y1 = (from.y - cam.y) * cam.zoom;
		const x2 = (to.x - cam.x) * cam.zoom;
		const y2 = (to.y - cam.y) * cam.zoom;
		const hw = hwWorld ?? widthForPressure(style, pressure) / 2;
		const untracked = this.untrackedPixels;
		this.markPaint();
		fillRibbon(
			this.ctx,
			cam,
			[
				{ x: from.x, y: from.y, hw },
				{ x: to.x, y: to.y, hw },
			],
			liveInkColorFor(style),
			false,
			this.inlineBacking && this.inlineBacking.backing < this.inlineBacking.dpr ? this.inlineBacking : undefined,
			false,
			this.discScreen
		);
		const fringe = this.inlineBacking ? Math.max(2, 2 / this.inlineBacking.backing) : 2;
		this.growDirty(x1, y1, x2, y2, this.headRadius(hw, cam.zoom) + fringe);
		this.untrackedPixels = untracked;
	}

	cutDisc(cam: CameraState, end: Readonly<{ x: number; y: number; hw: number }>, run?: Readonly<{ from: Point2; to: Point2 }>): void {
		const ctx = this.ctx;
		ctx.save();
		ctx.globalCompositeOperation = "destination-out";
		ctx.fillStyle = "#000";
		ctx.beginPath();
		cutPath(ctx, cam, end, runDir(cam, run), discFloor(this.discScreen));
		ctx.fill();
		ctx.restore();
	}

	drawHeadOutside(
		cam: CameraState,
		style: PenStyle,
		from: Point2,
		to: Point2,
		pressure: number,
		hwWorld: number,
		end: Readonly<{ x: number; y: number; hw: number }>
	): void {
		const ctx = this.ctx;
		const pad = Math.max(this.headRadius(hwWorld, cam.zoom), end.hw * cam.zoom) + 4;
		const x0 = Math.min(from.x, to.x, end.x), y0 = Math.min(from.y, to.y, end.y);
		const x1 = Math.max(from.x, to.x, end.x), y1 = Math.max(from.y, to.y, end.y);
		ctx.save();
		ctx.beginPath();
		ctx.rect((x0 - cam.x) * cam.zoom - pad, (y0 - cam.y) * cam.zoom - pad, (x1 - x0) * cam.zoom + 2 * pad, (y1 - y0) * cam.zoom + 2 * pad);
		cutContour(ctx, cam, end, runDir(cam, { from, to }), discFloor(this.discScreen));
		ctx.clip("evenodd");
		this.drawHead(cam, style, from, to, pressure, hwWorld);
		ctx.restore();
	}

	private growDirty(
		x1: number,
		y1: number,
		x2: number,
		y2: number,
		pad: number
	): void {
		const box = {
			x0: Math.min(x1, x2) - pad,
			y0: Math.min(y1, y2) - pad,
			x1: Math.max(x1, x2) + pad,
			y1: Math.max(y1, y2) + pad,
		};
		if (!this.dirty) {
			this.dirty = box;
			return;
		}
		this.dirty = {
			x0: Math.min(this.dirty.x0, box.x0),
			y0: Math.min(this.dirty.y0, box.y0),
			x1: Math.max(this.dirty.x1, box.x1),
			y1: Math.max(this.dirty.y1, box.y1),
		};
	}

	draw(
		fromX: number,
		fromY: number,
		points: readonly PenSample[],
		color: string,
		lineWidthPx: number
	): void {
		if (points.length === 0) return;
		const untracked = this.untrackedPixels;
		this.markPaint();
		const ctx = this.ctx;
		ctx.strokeStyle = liveInkColorFor(color);
		ctx.lineCap = "round";
		ctx.lineJoin = "round";
		const base = Math.max(0.5, lineWidthPx);
		let px = fromX;
		let py = fromY;
		let x0 = fromX;
		let y0 = fromY;
		let x1 = fromX;
		let y1 = fromY;
		for (let i = 0; i < points.length; i++) {
			const p = points[i]!;
			const t = (i + 1) / points.length;
			ctx.lineWidth = Math.max(0.5, base * (1 - TAIL_TIP_TAPER * t));
			ctx.beginPath();
			ctx.moveTo(px, py);
			ctx.lineTo(p.x, p.y);
			ctx.stroke();
			px = p.x;
			py = p.y;
			if (p.x < x0) x0 = p.x;
			if (p.y < y0) y0 = p.y;
			if (p.x > x1) x1 = p.x;
			if (p.y > y1) y1 = p.y;
		}
		this.growDirty(x0, y0, x1, y1, base / 2 + 2);
		this.untrackedPixels = untracked;
	}
}

export const PIN_HEAD_PX = 10;
export const PIN_LIFT_PX = 13;

export function drawPin(ctx: CanvasRenderingContext2D, cam: CameraState, at: Point2, color: string, background: string, cssScale: number): void {
	const x = (at.x - cam.x) * cam.zoom, y = (at.y - cam.y) * cam.zoom, u = 1 / cssScale, hy = y - PIN_LIFT_PX * u;
	ctx.save();
	ctx.setLineDash([]);
	ctx.strokeStyle = color;
	ctx.fillStyle = color;
	ctx.lineWidth = 1.5 * u;
	ctx.beginPath();
	ctx.moveTo(x, y);
	ctx.lineTo(x, hy);
	ctx.stroke();
	ctx.beginPath();
	ctx.arc(x, hy, (PIN_HEAD_PX / 2) * u, 0, Math.PI * 2);
	ctx.fill();
	ctx.fillStyle = background;
	ctx.beginPath();
	ctx.arc(x, hy, 1.5 * u, 0, Math.PI * 2);
	ctx.fill();
	ctx.restore();
}

export function drawTagPill(ctx: CanvasRenderingContext2D, cam: CameraState, box: { x: number; y: number }, label: string, color: string, background: string, cssScale: number): void {
	const pad = 6 / cssScale;
	ctx.save();
	ctx.translate((box.x - cam.x) * cam.zoom - pad, (box.y - cam.y) * cam.zoom - pad);
	ctx.scale(1 / cssScale, 1 / cssScale);
	ctx.font = "12px sans-serif";
	ctx.setLineDash([]);
	const w = ctx.measureText(label).width;
	ctx.fillStyle = background;
	ctx.fillRect(0, -18, w + 8, 16);
	ctx.fillStyle = color;
	ctx.fillText(label, 4, -6);
	ctx.restore();
}
