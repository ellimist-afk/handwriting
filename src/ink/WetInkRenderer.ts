import { CameraState } from "../camera/coordinates";
import { countPaintedPixels } from "../diag/Raster";
import { PenStyle, widthForPressure } from "./PenStyle";
import { InkPoint } from "./Stroke";
import { IncrementalSmoother, Point2, type SmoothSegment } from "./Smoothing";
import { RibbonPt, flattenSegment, flattenSegmentHw } from "./Ribbon";
import { IncrementalShaper, centerlineSmoothed, inkShapingEnabled } from "./InkShape";
import { flooredHalfWidth } from "./WidthFloor";
import { fillRibbon } from "./RibbonRenderer";
import { liveInkColorFor, setLiveInkAsSaved, setLiveInkPage } from "./InkTheme";
import { drawSegment } from "./StrokeRenderer";
import { strokeWidthPolicy, type PressureProfile } from "./StrokeWidth";
import { canvasLayerBox } from "../inline/ZoomScale";

const WET_TILE_CSS_PX = 256;

const WET_TILE_MAX_ZOOM = 2;

const STRIP_IS_NO_TAP = false;

function wetTileSidePx(backing: number, dpr: number): number {
	return backing <= WET_TILE_MAX_ZOOM * dpr * (1 + 1e-9)
		? WET_TILE_CSS_PX * backing
		: WET_TILE_CSS_PX * WET_TILE_MAX_ZOOM * dpr;
}

function wetTileGrid(backing: number, cssScale: number, dpr: number, hostZoom: boolean): number | null {
	if (!(backing > 0) || !(cssScale > 0) || !(dpr > 0) ||
		![backing, cssScale, dpr].every(Number.isFinite)) return null;
	const k = !hostZoom && cssScale < 1 ? cssScale : 1;
	const whole = (n: number) => Math.abs(n - Math.round(n)) < 1e-8;
	for (let grid = 1; grid <= 64; grid++) {
		if (whole(grid * cssScale * dpr / backing) &&
			whole(64 * grid / backing) && whole(64 * grid * k / backing)) return grid;
	}
	if ((hostZoom || Math.abs(cssScale - 1) <= 1e-9) && Math.abs(cssScale * dpr / backing - 1) <= 1e-9) return 1;
	return null;
}

function wetTileAxis(lo: number, hi: number, tile: number, full: number, grid: number): number {
	const min = Math.max(0, hi - tile);
	const max = Math.min(lo, Math.floor((full - tile) / grid) * grid);
	const centred = Math.floor(((lo + hi) / 2 - tile / 2) / grid) * grid;
	return Math.min(max, Math.max(min, centred));
}

type Box = { x0: number; y0: number; x1: number; y1: number };
const touches = (b: Box | null, others: readonly Box[]): boolean => !!b && others.some((o) => b.x0 < o.x1 && b.x1 > o.x0 && b.y0 < o.y1 && b.y1 > o.y0);

type WetTileConfig = {
	width: number; height: number; backing: number; cssScale: number; hostZoom: boolean;
	grid: number | null; tileW: number; tileH: number;
	dpr: number;
};

export interface CanvasAttrs {
	alpha?: boolean;
	desynchronized?: boolean;
	willReadFrequently?: boolean;
	colorSpace?: string;
}

export class WetInkRenderer {
	private ctx: CanvasRenderingContext2D;
	private lastPoint: InkPoint | undefined;
	private smoother = new IncrementalSmoother();
	private lastRibbon: RibbonPt | undefined;
	private dirty: { x0: number; y0: number; x1: number; y1: number } | null = null;
	private blank = false;
	private strokeOwnsAllPixels = false;
	private incompletePaint = false;
	private backingScaleX = 1;
	private backingScaleY = 1;
	private tile: HTMLCanvasElement | null = null;
	private tileCtx: CanvasRenderingContext2D | null = null;
	private tileConfig: WetTileConfig | null = null;
	private tileOn = true;
	private tileThisStroke = false;
	private tilePlaced = false;
	private tileX = 0;
	private tileY = 0;
	private tileBlank = true;
	private tileFallbacks = 0;
	private uncovered: readonly Box[] | null = null;
	tileTranslate = true;
	beforeWrite?: () => void;
	get provenBlank(): boolean { return this.blank; }
	get tileOrigin(): { x: number; y: number } | null {
		return this.tileConfig && this.tilePlaced ? { x: this.tileX, y: this.tileY } : null;
	}
	get tileFallbackTotal(): number { return this.tileFallbacks; }
	get wetTileEnabled(): boolean { return this.tileOn; }
	get tileGrid(): number | null { return this.tileConfig?.grid ?? null; }
	private get discScreen(): { backing: number; dpr: number } | undefined { return this.tileConfig ?? this.hostDiscScreen ?? undefined; }
	private untiledFloor?: { backing: number; dpr: number };
	setInlineWidthFloor(backing: number, dpr: number): void {
		this.untiledFloor = backing < dpr ? { backing, dpr } : undefined;
	}
	private get widthFloor() {
		const band = this.tileConfig ?? this.untiledFloor;
		return band && band.backing < band.dpr ? band : undefined;
	}
	private hostDiscScreen: { backing: number; dpr: number } | null = null;
	setDiscScreen(screen: { backing: number; dpr: number } | null): void {
		this.hostDiscScreen = screen ? { backing: screen.backing, dpr: screen.dpr } : null;
	}
	configureWetTile(tile: HTMLCanvasElement, cssWidth: number, cssHeight: number, backing: number, cssScale: number, hostZoom: boolean): void {
		this.flushTile();
		if (this.tile !== tile || !this.tileCtx) {
			this.tile = tile;
			this.tileCtx = tile.getContext("2d", { desynchronized: this.requested });
		}
		const dpr = tile.ownerDocument?.defaultView?.devicePixelRatio ?? backing;
		const grid = wetTileGrid(backing, cssScale, dpr, hostZoom);
		const fullW = Math.round(cssWidth * backing), fullH = Math.round(cssHeight * backing);
		let tileW = 0, tileH = 0;
		if (grid && this.tileTranslate) {
			const side = Math.ceil(wetTileSidePx(backing, dpr) / grid) * grid;
			tileW = Math.min(side, Math.floor(fullW / grid) * grid);
			tileH = Math.min(side, Math.floor(fullH / grid) * grid);
			if (!(tileW > 0 && tileH > 0 && tileW * tileH < fullW * fullH)) tileW = tileH = 0;
		}
		this.tileConfig = { width: cssWidth, height: cssHeight, backing, cssScale, hostZoom, grid, tileW, tileH, dpr };
		const w = tileW || 1, h = tileH || 1;
		if (tile.width !== w) tile.width = w;
		if (tile.height !== h) tile.height = h;
		this.tilePlaced = false;
		this.tileX = this.tileY = 0;
		this.wipeTile(true);
		this.placeTile();
	}
	dropWetTile(): void {
		this.wipeTile();
		this.tilePlaced = false;
	}
	placeWetTile(cssScale: number, hostZoom: boolean): void {
		const c = this.tileConfig;
		if (!c || !this.tile) return;
		if (c.cssScale !== cssScale || c.hostZoom !== hostZoom) {
			this.tileThisStroke = false;
			this.configureWetTile(this.tile, c.width, c.height, c.backing, cssScale, hostZoom);
			return;
		}
		this.placeTile();
	}
	setWetTile(on: boolean): boolean {
		if (this.lastPoint !== undefined) return false;
		this.flushTile();
		this.tileOn = on;
		return true;
	}
	private placeTile(): void {
		const c = this.tileConfig, t = this.tile;
		if (!c || !t) return;
		const box = canvasLayerBox(t.width / c.backing, t.height / c.backing, c.cssScale, c.hostZoom);
		const s = t.style;
		const translation = this.tileX || this.tileY ? `${this.tileX / c.backing}px ${this.tileY / c.backing}px` : "none";
		if (s.left !== "0px") s.left = "0px";
		if (s.top !== "0px") s.top = "0px";
		if (s.right !== "auto") s.right = "auto";
		if (s.bottom !== "auto") s.bottom = "auto";
		if (this.tileTranslate && s.translate !== translation) s.translate = translation;
		if (s.width !== `${box.width}px`) s.width = `${box.width}px`;
		if (s.height !== `${box.height}px`) s.height = `${box.height}px`;
		if (s.transform !== box.transform) s.transform = box.transform;
		const transformOrigin = box.transform ? "0 0" : "";
		if (s.transformOrigin !== transformOrigin) s.transformOrigin = transformOrigin;
	}
	private wipeTile(force = false): void {
		const t = this.tile, tc = this.tileCtx;
		if (!t || !tc || (this.tileBlank && !force)) return;
		tc.save();
		tc.setTransform(1, 0, 0, 1, 0, 0);
		tc.clearRect(0, 0, t.width, t.height);
		tc.restore();
		this.tileBlank = true;
	}
	private flushTile(): void {
		const t = this.tile;
		if (!t || !this.tilePlaced || this.tileBlank) return;
		this.beforeWrite?.();
		const ctx = this.ctx;
		ctx.save();
		ctx.setTransform(1, 0, 0, 1, 0, 0);
		ctx.globalCompositeOperation = "source-over";
		ctx.globalAlpha = 1;
		ctx.drawImage(t, this.tileX, this.tileY);
		ctx.restore();
		this.wipeTile();
	}
	private target(box: { x0: number; y0: number; x1: number; y1: number }): CanvasRenderingContext2D {
		const c = this.tileConfig, tc = this.tileCtx;
		if (!this.tileThisStroke || !c || !tc || !c.grid || !(c.tileW > 0)) return this.ctx;
		const b = c.backing, fullW = Math.round(c.width * b), fullH = Math.round(c.height * b);
		const x0 = Math.max(0, Math.floor(box.x0 * b)), y0 = Math.max(0, Math.floor(box.y0 * b));
		const x1 = Math.min(fullW, Math.ceil(box.x1 * b)), y1 = Math.min(fullH, Math.ceil(box.y1 * b));
		if (![x0, y0, x1, y1].every(Number.isFinite) || x1 <= x0 || y1 <= y0) return this.ctx;
		if (x1 - x0 > c.tileW || y1 - y0 > c.tileH) {
			this.tileFallbacks++;
			return this.ctx;
		}
		if (!(this.tilePlaced && x0 >= this.tileX && y0 >= this.tileY &&
			x1 <= this.tileX + c.tileW && y1 <= this.tileY + c.tileH)) {
			const x = wetTileAxis(x0, x1, c.tileW, fullW, c.grid), y = wetTileAxis(y0, y1, c.tileH, fullH, c.grid);
			if (x1 > x + c.tileW || y1 > y + c.tileH) {
				this.tileFallbacks++;
				return this.ctx;
			}
			this.flushTile();
			this.tileX = x;
			this.tileY = y;
			this.tilePlaced = true;
			tc.setTransform(b, 0, 0, b, -this.tileX, -this.tileY);
			this.placeTile();
		}
		this.tileBlank = false;
		return tc;
	}
	private stripPad(hw: number, zoom: number): number {
		const floor = this.widthFloor;
		if (!floor) return hw * zoom + 2;
		return flooredHalfWidth(hw, floor.backing, floor.dpr) * zoom + Math.max(2, 2 / floor.backing);
	}
	private stripBox(cam: CameraState, strip: readonly RibbonPt[]): { x0: number; y0: number; x1: number; y1: number } | null {
		let hw = 0, minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
		for (const p of strip) {
			if (p.hw > hw) hw = p.hw;
			if (p.x < minX) minX = p.x;
			if (p.y < minY) minY = p.y;
			if (p.x > maxX) maxX = p.x;
			if (p.y > maxY) maxY = p.y;
		}
		if (!Number.isFinite(minX)) return null;
		const pad = this.stripPad(hw, cam.zoom);
		return {
			x0: (minX - cam.x) * cam.zoom - pad, y0: (minY - cam.y) * cam.zoom - pad,
			x1: (maxX - cam.x) * cam.zoom + pad, y1: (maxY - cam.y) * cam.zoom + pad,
		};
	}
	private stripTarget(cam: CameraState, strip: readonly RibbonPt[]): CanvasRenderingContext2D | null {
		const box = this.stripBox(cam, strip);
		if (this.uncovered) return touches(box, this.uncovered) ? this.ctx : null;
		return box ? this.target(box) : this.ctx;
	}
	private passesBy(cam: CameraState, { from, ctrl, to }: SmoothSegment, hw: number): boolean {
		if (!this.uncovered) return false;
		const z = cam.zoom, pad = this.stripPad(hw, z);
		return !touches({
			x0: (Math.min(from.x, ctrl.x, to.x) - cam.x) * z - pad, y0: (Math.min(from.y, ctrl.y, to.y) - cam.y) * z - pad,
			x1: (Math.max(from.x, ctrl.x, to.x) - cam.x) * z + pad, y1: (Math.max(from.y, ctrl.y, to.y) - cam.y) * z + pad,
		}, this.uncovered);
	}
	private paintStrip(cam: CameraState, style: PenStyle, strip: readonly RibbonPt[]): void {
		const ctx = this.stripTarget(cam, strip);
		if (ctx) fillRibbon(ctx, cam, strip, liveInkColorFor(style), false, this.widthFloor, false, this.discScreen, STRIP_IS_NO_TAP);
		this.growDirtyStrip(cam, strip);
		this.lastRibbon = strip[strip.length - 1];
	}
	noteBackingCleared(): void { this.blank = true; this.strokeOwnsAllPixels = true; this.incompletePaint = false; }
	notePixelsChanged(): void { this.blank = false; this.strokeOwnsAllPixels = false; }
	carry(shiftX: number, shiftY: number): void {
		if (shiftX === 0 && shiftY === 0) return;
		if (this.zeroSized()) return;
		this.flushTile();
		this.beforeWrite?.();
		const ctx = this.ctx, bx = this.backingScaleX, by = this.backingScaleY;
		ctx.save();
		ctx.setTransform(1, 0, 0, 1, 0, 0);
		ctx.globalCompositeOperation = "copy";
		ctx.drawImage(this.canvas, Math.round(shiftX * bx), Math.round(shiftY * by));
		ctx.restore();
		if (this.dirty) this.dirty = { x0: this.dirty.x0 + shiftX, y0: this.dirty.y0 + shiftY, x1: this.dirty.x1 + shiftX, y1: this.dirty.y1 + shiftY };
	}
	repaintUncovered(shiftX: number, shiftY: number, replay: () => void): void {
		const { ctx, backingScaleX: bx, backingScaleY: by, dirty, strokeOwnsAllPixels, tileThisStroke } = this;
		const { width, height } = this.canvas, dx = Math.round(shiftX * bx), dy = Math.round(shiftY * by);
		const strips = [{ x0: dx > 0 ? 0 : width + dx, y0: 0, x1: dx > 0 ? dx : width, y1: height }, { x0: 0, y0: dy > 0 ? 0 : height + dy, x1: width, y1: dy > 0 ? dy : height }]
			.filter((s) => s.x1 > s.x0 && s.y1 > s.y0);
		const uncovered = strips.map((s) => ({ x0: s.x0 / bx, y0: s.y0 / by, x1: s.x1 / bx, y1: s.y1 / by }));
		if (!touches(dirty, uncovered)) return;
		ctx.save();
		try {
			ctx.setTransform(1, 0, 0, 1, 0, 0);
			ctx.beginPath();
			for (const s of strips) ctx.rect(s.x0, s.y0, s.x1 - s.x0, s.y1 - s.y0);
			ctx.clip();
			ctx.setTransform(bx, 0, 0, by, 0, 0);
			this.uncovered = uncovered;
			replay();
		} finally {
			this.uncovered = null;
			ctx.restore();
			this.dirty = dirty;
			this.strokeOwnsAllPixels = strokeOwnsAllPixels;
			this.tileThisStroke = tileThisStroke;
		}
	}
	private zeroSized(): boolean {
		return this.canvas.width === 0 || this.canvas.height === 0;
	}
	private fullClearCovers(width: number, height: number): boolean {
		return Number.isFinite(width) && Number.isFinite(height) && this.backingScaleX > 0 && this.backingScaleY > 0 &&
			width >= this.canvas.width / this.backingScaleX && height >= this.canvas.height / this.backingScaleY;
	}
	private markPaint(): void {
		this.beforeWrite?.();
		this.blank = false;
	}

	readonly requested: boolean;
	readonly attrsAtCreate: CanvasAttrs | undefined;
	attrsAfterFirstDraw: CanvasAttrs | undefined;
	private drewOnce = false;

	constructor(private canvas: HTMLCanvasElement, desynchronized: boolean) {
		this.requested = desynchronized;
		const ctx = canvas.getContext("2d", { desynchronized });
		if (!ctx) throw new Error("Handwriting: could not acquire wet ink 2d context");
		this.ctx = ctx;
		this.attrsAtCreate = this.currentAttrs();
	}

	currentAttrs(): CanvasAttrs | undefined {
		return (
			this.ctx as CanvasRenderingContext2D & {
				getContextAttributes?: () => CanvasAttrs;
			}
		).getContextAttributes?.();
	}

	get actualDesynchronized(): boolean | undefined {
		return this.currentAttrs()?.desynchronized;
	}

	describe(): string {
		const at = (a: CanvasAttrs | undefined) =>
			a ? String(a.desynchronized) : "n/a";
		return (
			`req ${this.requested} | at-create ${at(this.attrsAtCreate)}` +
			` | post-draw ${at(this.attrsAfterFirstDraw)} | now ${at(this.currentAttrs())}`
		);
	}

	applyDpr(sx: number, sy: number = sx): void {
		if (!this.zeroSized()) this.ctx.setTransform(sx, 0, 0, sy, 0, 0);
		this.backingScaleX = sx;
		this.backingScaleY = sy;
	}

	smooth = false;
	shape = false;
	private shaper = new IncrementalShaper();
	private shapingThisStroke = false;
	private smoothThisStroke = true;
	private lastMidHw: number | undefined;
	private prevSampleHw = 0;
	private strokeStyle: PenStyle | undefined;
	asSaved = false;
	pageDark: (() => boolean | null) | null = null;

	beginStroke(first: InkPoint, style?: PenStyle, flat = false, pressureProfile?: PressureProfile): void {
		const profile = pressureProfile;
		setLiveInkAsSaved(this.asSaved || flat);
		setLiveInkPage(flat || this.pageDark === null ? null : this.pageDark());
		this.strokeStyle = style && !flat && profile === "exp7"
			? strokeWidthPolicy(style, undefined, profile).style
			: undefined;
		style = this.strokeStyle ?? style;
		this.lastPoint = first;
		this.smoother.reset(first);
		this.lastRibbon = undefined;
		this.strokeOwnsAllPixels = this.blank;
		this.dirty = null;
		this.tileThisStroke = this.tileOn && !!this.tileCtx && !!this.tileConfig?.grid && (this.tileConfig?.tileW ?? 0) > 0;
		this.shapingThisStroke = this.shape && !flat && inkShapingEnabled();
		this.smoothThisStroke = centerlineSmoothed(flat);
		if (this.shapingThisStroke) {
			this.shaper.reset(first, style);
			this.prevSampleHw = this.shaper.last();
			this.lastMidHw = undefined;
		}
	}

	appendPoint(cam: CameraState, style: PenStyle, point: InkPoint): void {
		if (this.lastPoint) this.markPaint();
		const incomplete = this.incompletePaint;
		this.incompletePaint = true;
		style = this.strokeStyle ?? style;
		if (this.lastPoint) {
			if (this.smooth && !this.smoothThisStroke) {
				const prev = this.lastPoint;
				const rp = (p: InkPoint): RibbonPt => ({
					x: p.x,
					y: p.y,
					hw: widthForPressure(style, p.pressure) / 2,
				});
				const strip: RibbonPt[] = [this.lastRibbon ?? rp(prev), rp(point)];
				this.paintStrip(cam, style, strip);
			} else if (this.smooth) {
				const sampleHw = this.shapingThisStroke
					? this.shaper.push(style, point)
					: 0;
				const seg = this.smoother.push(point);
				if (seg) {
					let startHw: number, endHw: number;
					if (this.shapingThisStroke) {
						endHw = (this.prevSampleHw + sampleHw) / 2;
						startHw = this.lastMidHw ?? this.prevSampleHw;
						this.lastMidHw = endHw;
					} else startHw = endHw = widthForPressure(style, seg.pressure) / 2;
					if (this.passesBy(cam, seg, Math.max(startHw, endHw))) this.lastRibbon = { ...seg.to, hw: startHw + (endHw - startHw) };
					else this.paintStrip(cam, style, [
						this.lastRibbon ?? { x: seg.from.x, y: seg.from.y, hw: startHw },
						...(this.shapingThisStroke ? flattenSegmentHw(seg, startHw, endHw, cam.zoom) : flattenSegment(seg, style, cam.zoom)),
					]);
				}
				if (this.shapingThisStroke) this.prevSampleHw = sampleHw;
			} else {
				const hw = widthForPressure(style, (this.lastPoint.pressure + point.pressure) / 2) / 2;
				const ax = (this.lastPoint.x - cam.x) * cam.zoom, ay = (this.lastPoint.y - cam.y) * cam.zoom;
				const bx = (point.x - cam.x) * cam.zoom, by = (point.y - cam.y) * cam.zoom, pad = hw * cam.zoom + 2;
				drawSegment(this.target({ x0: Math.min(ax, bx) - pad, y0: Math.min(ay, by) - pad, x1: Math.max(ax, bx) + pad, y1: Math.max(ay, by) + pad }),
					cam, style, this.lastPoint, point);
				this.growDirty(
					(this.lastPoint.x - cam.x) * cam.zoom,
					(this.lastPoint.y - cam.y) * cam.zoom,
					(point.x - cam.x) * cam.zoom,
					(point.y - cam.y) * cam.zoom,
					hw * cam.zoom + 2
				);
			}
			if (!this.drewOnce) {
				this.drewOnce = true;
				this.attrsAfterFirstDraw = this.currentAttrs();
			}
		}
		this.lastPoint = point;
		this.incompletePaint = incomplete;
	}

	head(): { from: Point2; to: Point2; pressure: number } | undefined {
		return this.smooth && this.smoothThisStroke ? this.smoother.head() : undefined;
	}

	stripEnd(): Readonly<RibbonPt> | undefined {
		const end = this.lastRibbon, floor = this.widthFloor;
		if (!end || !floor) return end;
		const hw = flooredHalfWidth(end.hw, floor.backing, floor.dpr);
		return hw === end.hw ? end : { ...end, hw };
	}

	liveWidthPx(cam: CameraState, style: PenStyle, pressure: number): number {
		style = this.strokeStyle ?? style;
		return this.liveHalfWidth(style, pressure) * 2 * cam.zoom;
	}

	liveHalfWidth(style: PenStyle, pressure: number): number {
		style = this.strokeStyle ?? style;
		return this.shapingThisStroke
			? this.shaper.last()
			: widthForPressure(style, pressure) / 2;
	}

	contactHalfWidth(style: PenStyle, _pressure: number): number {
		style = this.strokeStyle ?? style;
		return style.baseWidth / 2;
	}

	finishStroke(cam: CameraState, style: PenStyle): void {
		style = this.strokeStyle ?? style;
		if (!this.smooth) return;
		if (!this.smoothThisStroke) return;
		const seg = this.smoother.finish();
		if (!seg) return;
		const flatSeg = this.shapingThisStroke
			? flattenSegmentHw(
					seg,
					this.lastMidHw ?? this.prevSampleHw,
					this.shaper.last(),
					cam.zoom
				)
			: flattenSegment(seg, style, cam.zoom);
		const strip: RibbonPt[] = this.lastRibbon
			? [this.lastRibbon, ...flatSeg]
			: flatSeg;
		this.markPaint();
		const incomplete = this.incompletePaint;
		this.incompletePaint = true;
		this.paintStrip(cam, style, strip);
		this.incompletePaint = incomplete;
	}

	clear(cssWidth: number, cssHeight: number): void {
		this.beforeWrite?.();
		this.wipeTile();
		if (!this.zeroSized()) {
			this.ctx.clearRect(0, 0, cssWidth, cssHeight);
			if (this.fullClearCovers(cssWidth, cssHeight)) this.noteBackingCleared();
		}
		this.reset();
	}

	clearStroke(cssWidth: number, cssHeight: number): void {
		this.beforeWrite?.();
		this.wipeTile(true);
		if (this.zeroSized()) {
			this.reset();
			return;
		}
		const d = this.dirty;
		const x0 = d ? Math.max(0, Math.floor(d.x0)) : NaN;
		const y0 = d ? Math.max(0, Math.floor(d.y0)) : NaN;
		const x1 = d ? Math.min(cssWidth, Math.ceil(d.x1)) : NaN;
		const y1 = d ? Math.min(cssHeight, Math.ceil(d.y1)) : NaN;
		if (x1 > x0 && y1 > y0) {
			this.ctx.clearRect(x0, y0, x1 - x0, y1 - y0);
			this.blank = this.strokeOwnsAllPixels && !this.incompletePaint && this.fullClearCovers(cssWidth, cssHeight);
		} else {
			this.ctx.clearRect(0, 0, cssWidth, cssHeight);
			if (this.fullClearCovers(cssWidth, cssHeight)) this.noteBackingCleared();
		}
		this.reset();
	}

	private reset(): void {
		this.lastPoint = undefined;
		this.lastRibbon = undefined;
		this.dirty = null;
		this.smoother.reset();
	}

	private growDirty(x1: number, y1: number, x2: number, y2: number, pad: number): void {
		const box = {
			x0: Math.min(x1, x2) - pad,
			y0: Math.min(y1, y2) - pad,
			x1: Math.max(x1, x2) + pad,
			y1: Math.max(y1, y2) + pad,
		};
		this.dirty = this.dirty
			? {
					x0: Math.min(this.dirty.x0, box.x0),
					y0: Math.min(this.dirty.y0, box.y0),
					x1: Math.max(this.dirty.x1, box.x1),
					y1: Math.max(this.dirty.y1, box.y1),
				}
			: box;
	}

	private growDirtyStrip(cam: CameraState, strip: readonly RibbonPt[]): void {
		let hw = 0;
		let minX = Infinity;
		let minY = Infinity;
		let maxX = -Infinity;
		let maxY = -Infinity;
		for (const p of strip) {
			if (p.hw > hw) hw = p.hw;
			if (p.x < minX) minX = p.x;
			if (p.y < minY) minY = p.y;
			if (p.x > maxX) maxX = p.x;
			if (p.y > maxY) maxY = p.y;
		}
		if (!Number.isFinite(minX)) return;
		this.growDirty(
			(minX - cam.x) * cam.zoom,
			(minY - cam.y) * cam.zoom,
			(maxX - cam.x) * cam.zoom,
			(maxY - cam.y) * cam.zoom,
			this.stripPad(hw, cam.zoom)
		);
	}

	countPainted(
		xCss: number,
		yCss: number,
		wCss: number,
		hCss: number,
		backing: number
	): number {
		this.flushTile();
		return countPaintedPixels(this.ctx, xCss, yCss, wCss, hCss, backing);
	}
}
