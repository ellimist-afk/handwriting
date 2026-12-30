import { HIGHLIGHTER_ALPHA } from "../ink/PenStyle";
import type { InkStroke } from "../ink/Stroke";
import { drawCommitted } from "../ink/StrokeRenderer";
import { bandDiscScreen, bandDrawFrame, bandFor, bandNeedsRedraw, bandRegion, fitBand, fitTransformCss, wholeLayoutPx, type BandFit, type BoardRect, type DrawnBand } from "./BoardBandFit";
import { boardViewRect, type BoardLike } from "./BoardProbe";

export const BOARD_BAND_MAX_PX = 10_000_000;

export const LAYER_Z = "9999998";

export interface BandCanvas {
	width: number;
	height: number;
	style: CSSStyleDeclaration;
	setCssStyles(styles: Partial<CSSStyleDeclaration>): void;
	getContext(kind: "2d"): CanvasRenderingContext2D | null;
	getBoundingClientRect(): { left: number; top: number; width: number; height: number };
}

export interface BoardBandHost {
	board: BoardLike;
	makeLayer(): { style: CSSStyleDeclaration; appendChild<T>(c: T): T; remove(): void };
	makeCanvas(): BandCanvas;
	dpr(): number;
}

export function inkBox(strokes: readonly InkStroke[]): BoardRect | null {
	let box: BoardRect | null = null;
	for (const s of strokes) {
		const b = s.bbox;
		if (!b || !Number.isFinite(b.x) || !Number.isFinite(b.y)) continue;
		if (!box) box = { x0: b.x, y0: b.y, x1: b.x + b.width, y1: b.y + b.height };
		else {
			box.x0 = Math.min(box.x0, b.x);
			box.y0 = Math.min(box.y0, b.y);
			box.x1 = Math.max(box.x1, b.x + b.width);
			box.y1 = Math.max(box.y1, b.y + b.height);
		}
	}
	return box;
}

function place(c: BandCanvas, r: BoardRect): void {
	Object.assign(c.style, {
		display: "",
		left: `${r.x0}px`,
		top: `${r.y0}px`,
		width: `${r.x1 - r.x0}px`,
		height: `${r.y1 - r.y0}px`,
		transformOrigin: "0 0",
		transform: "",
	});
}

export class BoardBand {
	readonly highlight: BandCanvas;
	readonly highlightWet: BandCanvas;
	readonly highlightHead: BandCanvas;
	readonly pen: BandCanvas;
	readonly penWet: BandCanvas;
	readonly penHead: BandCanvas;
	private readonly layer: ReturnType<BoardBandHost["makeLayer"]>;
	private drawn: DrawnBand | null = null;
	lastFit: { region: BoardRect; fit: BandFit } | null = null;
	wetFit: { region: BoardRect; fit: BandFit } | null = null;

	constructor(private readonly host: BoardBandHost) {
		const layer = host.makeLayer();
		Object.assign(layer.style, { position: "absolute", left: "0", top: "0", width: "0", height: "0", overflow: "visible", pointerEvents: "none", zIndex: LAYER_Z });
		const canvas = (): BandCanvas => {
			const c = host.makeCanvas();
			Object.assign(c.style, { position: "absolute", pointerEvents: "none", display: "none" });
			return layer.appendChild(c);
		};
		this.highlight = canvas();
		this.highlightWet = canvas();
		this.highlightHead = canvas();
		this.pen = canvas();
		this.penWet = canvas();
		this.penHead = canvas();
		for (const c of [this.highlight, this.highlightWet, this.highlightHead]) c.style.opacity = String(HIGHLIGHTER_ALPHA);
		host.board.canvasEl.appendChild(layer);
		this.layer = layer;
	}

	settle(strokes: readonly InkStroke[]): boolean {
		const view = boardViewRect(this.host.board);
		if (!view) return false;
		if (!bandNeedsRedraw(this.drawn, view, this.host.board.scale, this.host.dpr())) return false;
		this.redraw(strokes);
		return true;
	}

	redraw(strokes: readonly InkStroke[]): void {
		const board = this.host.board;
		const view = boardViewRect(board);
		const scale = board.scale;
		const dpr = this.host.dpr();
		if (!view) {
			this.hideAll();
			this.drawn = null;
			return;
		}
		const band = bandFor(view, scale);
		this.drawn = { band, scale, dpr };
		this.wetFit = this.fitTogether([this.highlightWet, this.highlightHead, this.penWet, this.penHead], band, scale, dpr);
		const inked = bandRegion(band, inkBox(strokes));
		this.lastFit = inked && this.fitTogether([this.highlight, this.pen], inked, scale, dpr);
		if (!this.lastFit) {
			this.hide(this.highlight);
			this.hide(this.pen);
			return;
		}
		const { region, fit } = this.lastFit;
		const d = bandDrawFrame(region, fit);
		const cam = { x: d.x, y: d.y, zoom: 1 };
		const floor = bandDiscScreen(d, dpr);
		for (const [c, tool] of [
			[this.highlight, "highlighter"],
			[this.pen, "pen"],
		] as const) {
			const ctx = c.getContext("2d");
			if (!ctx) continue;
			ctx.setTransform(d.kx, 0, 0, d.ky, 0, 0);
			drawCommitted(ctx, cam, strokes, d.w, d.h, true, tool, false, floor);
		}
	}

	private fitTogether(cs: readonly [BandCanvas, ...BandCanvas[]], over: BoardRect, scale: number, dpr: number): { region: BoardRect; fit: BandFit } | null {
		const r = wholeLayoutPx(over, dpr);
		for (const c of cs) place(c, r);
		const m = cs[0].getBoundingClientRect();
		const fit = fitBand({ x: m.left * dpr, y: m.top * dpr, w: m.width * dpr, h: m.height * dpr }, scale, dpr, BOARD_BAND_MAX_PX);
		if (!fit) {
			for (const c of cs) this.hide(c);
			return null;
		}
		const css = fitTransformCss(fit);
		for (const c of cs) {
			c.style.transform = css;
			if (c.width !== fit.backingW) c.width = fit.backingW;
			if (c.height !== fit.backingH) c.height = fit.backingH;
		}
		return { region: r, fit };
	}

	private hide(c: BandCanvas): void {
		c.setCssStyles({ display: "none" });
	}

	private hideAll(): void {
		for (const c of [this.highlight, this.highlightWet, this.highlightHead, this.pen, this.penWet, this.penHead]) this.hide(c);
	}

	destroy(): void {
		this.layer.remove();
		this.drawn = null;
		this.lastFit = null;
		this.wetFit = null;
	}
}
