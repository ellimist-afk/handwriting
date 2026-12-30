import { InkStroke } from "../ink/Stroke";
import { embedInkBounds } from "./EmbedInk";
import { inkReachOf, paperHeightFor, paperWidthFor, printedPageHeightFor, printPageFit, savedPaperSettings } from "./EmbedInkPrint";

export const PRINT_CONTAINER_PAD: Readonly<{ left: number; right: number; top: number }> = { left: 32, right: 32, top: 32 };

export const LETTER_PAGE_AREA: Readonly<{ w: number; h: number }> = { w: (8.5 - 0.8) * 96, h: (11 - 0.8) * 96 };

export function guidePageArea(saved: unknown): { w: number; h: number } {
	const w = paperWidthFor(saved), h = printedPageHeightFor(saved);
	if (w !== null && h !== null && Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) return { w, h };
	return { ...LETTER_PAGE_AREA };
}

export interface PageGuideFrame {
	left: number;
	top: number;
	pitch: number;
	width: number;
	pages: number;
}

export function pageGuideFrame(column: number, strokes: readonly InkStroke[], zoom: number, textFoot: number, saved: unknown): PageGuideFrame | null {
	if (!Number.isFinite(column) || column <= 0 || !(zoom > 0) || !Number.isFinite(textFoot)) return null;
	const area = guidePageArea(saved), pad = PRINT_CONTAINER_PAD;
	const known = paperWidthFor(saved) !== null && paperHeightFor(saved) !== null;
	const placed = embedInkBounds(strokes, zoom), world = embedInkBounds(strokes);
	const drawn = placed.x < 0 || placed.y < 0 ? inkReachOf(strokes, zoom) : { x: 0, y: 0 };
	const inkFoot = placed.y + placed.h;
	const fit = printPageFit({
		column, padLeft: pad.left, padRight: pad.right, textTop: pad.top, paper: area.w, page: known ? paperHeightFor(saved) : null,
		inkRight: (world.x + world.w) * zoom, drawnLeft: drawn.x, drawnTop: drawn.y, placedLeft: placed.x, placedTop: placed.y, inkFoot, textFoot,
	});
	const pitch = area.h / fit.zoom;
	const pages = fit.onePage ? 1 : Math.max(1, Math.ceil((pad.top + Math.max(textFoot, inkFoot)) / pitch));
	return { left: -pad.left - fit.reachLeft, top: -pad.top - fit.reachTop, pitch, width: area.w / fit.zoom, pages };
}

export function pageGuideFrameNow(column: number, strokes: readonly InkStroke[], zoom: number, textFoot: number): PageGuideFrame | null {
	return pageGuideFrame(column, strokes, zoom, textFoot, savedPaperSettings());
}

export const PAGE_GUIDE_DASH_SCREEN_PX = 4;
