import type { CameraState } from "../camera/coordinates";
import { drawCommitted } from "../ink/StrokeRenderer";
import type { InkStroke } from "../ink/Stroke";
import { committedFloorFor } from "../inline/InkOverlayRegistry";

export interface SvgEmbedAt {
	from: number;
	to: number;
	link: string;
}

const SVG_EMBED = /!\[\[([^\]|#\n]+?\.svg)(?:[#|][^\]\n]*)?\]\]/gi;

export function svgEmbedsIn(text: string, offset = 0): SvgEmbedAt[] {
	const out: SvgEmbedAt[] = [];
	SVG_EMBED.lastIndex = 0;
	for (let m = SVG_EMBED.exec(text); m !== null; m = SVG_EMBED.exec(text)) {
		out.push({ from: offset + m.index, to: offset + m.index + m[0].length, link: m[1]!.trim() });
	}
	return out;
}

export const BLOCK_MIN_ROWS = 3;
export const BLOCK_GUIDE_ALPHA = 0.25;

export interface BlockLayout {
	cssWidth: number;
	cssHeight: number;
	rowPx: number;
	rows: number;
	cam: CameraState;
	cap: number;
	reach: number;
	left: number;
}

export interface BlockPane {
	room: number;
	infinite: boolean;
	margin?: number;
}

export function blockLayout(
	box: { width: number; height: number; madeWidth?: number; strip?: number },
	textWidth: number,
	rowPx: number,
	fontZoom = 1,
	pane: BlockPane = { room: textWidth, infinite: false }
): BlockLayout | null {
	const ok = (n: number | undefined): n is number => n !== undefined && Number.isFinite(n) && n > 0;
	if (!ok(box.width) || !ok(box.height) || !ok(textWidth) || !ok(rowPx)) return null;
	const f = ok(fontZoom) ? fontZoom : 1;
	const strip = ok(box.strip) && box.strip < box.width ? box.strip : 0;
	const made = ok(box.madeWidth) ? box.madeWidth : box.width;
	const madeText = made - strip > 0 ? made - strip : made;
	const room = ok(pane.room) && pane.room > textWidth ? pane.room : textWidth;
	const margin = pane.margin !== undefined && Number.isFinite(pane.margin) && pane.margin >= 0 ? pane.margin : Number.POSITIVE_INFINITY;
	let zoom = madeText * f > textWidth ? textWidth / madeText : f;
	if (!pane.infinite && (box.width - strip) * zoom > room + 1e-6) zoom = room / (box.width - strip);
	if (!pane.infinite && strip > 0 && box.width * zoom > margin + room + 1e-6) zoom = (margin + room) / box.width;
	const rows = Math.max(BLOCK_MIN_ROWS, Math.ceil(((box.height - 0.01) * zoom) / rowPx - 1e-6));
	const left = Math.min(strip * zoom, margin);
	const cssWidth = left + Math.max(textWidth, box.width * zoom - left);
	const cam = { x: 0, y: 0, zoom };
	const { cap, reach } = blockSpan({ cssWidth, left, cam }, textWidth, { room, infinite: pane.infinite });
	return { cssWidth, cssHeight: rows * rowPx, rowPx, rows, cam, cap, reach, left };
}

export function blockSpan(
	layout: { cssWidth: number; left: number; cam: { zoom: number } },
	textWidth: number,
	pane: { room: number; infinite: boolean; scrollLeft?: number }
): { cap: number; reach: number; edge: number } {
	const room = Number.isFinite(pane.room) && pane.room > textWidth ? pane.room : textWidth;
	const scrolled = pane.infinite && pane.scrollLeft !== undefined && Number.isFinite(pane.scrollLeft) && pane.scrollLeft > 0 ? pane.scrollLeft : 0;
	const edge = (Number.isFinite(pane.room) ? pane.room : textWidth) + scrolled;
	const cap = pane.infinite ? Number.POSITIVE_INFINITY : Math.floor(((layout.left + room) / layout.cam.zoom) * 100) / 100;
	return { cap, reach: Math.max(layout.cssWidth, layout.left + edge), edge };
}

export function paintBlockGuides(ctx: CanvasRenderingContext2D, layout: BlockLayout, color: string): void {
	const { cssWidth: w, cssHeight: h, rows, rowPx } = layout;
	ctx.clearRect(0, 0, w, h);
	ctx.save();
	ctx.globalAlpha = BLOCK_GUIDE_ALPHA;
	ctx.strokeStyle = color;
	ctx.lineWidth = 1;
	ctx.strokeRect(0.5, 0.5, w - 1, h - 1);
	for (let k = 1; k < rows; k++) {
		const y = Math.round(k * rowPx) + 0.5;
		ctx.beginPath();
		ctx.moveTo(0, y);
		ctx.lineTo(w, y);
		ctx.stroke();
	}
	ctx.restore();
}

export function paintBlockInk(
	highlight: CanvasRenderingContext2D,
	pen: CanvasRenderingContext2D,
	strokes: readonly InkStroke[],
	layout: BlockLayout,
	backing: number | null,
	dpr: number
): void {
	const floor = committedFloorFor(backing, dpr);
	drawCommitted(highlight, layout.cam, strokes, layout.cssWidth, layout.cssHeight, true, "highlighter", undefined, floor);
	drawCommitted(pen, layout.cam, strokes, layout.cssWidth, layout.cssHeight, true, "pen", false, floor);
}
