/**
 * PAGE GUIDES ON AN INFINITE CANVAS NOTE: the arithmetic. A faint dashed page outline, screen only: the printed page's
 * two side lines and a line at every page height from its top, between the side lines only. A guide draws, clips and
 * moves nothing: it is one box behind the text (the overlay's `syncPageGuideBox`), every line one of its background
 * layers (styles.css), and no export draws it.
 *
 * The page is the one the Export to PDF dialog last saved (its page area: the paper less its margins, over its
 * downscale, at 96 css px an inch, as `paperWidthFor` and `paperHeightFor` read it for the export), else Letter
 * portrait at the dialog's default margin.
 *
 * The box is the printed page the export decides on (`pageGuideFrame`, from EmbedInkPrint `printPageFit`): its edges,
 * its zoom and so its pitch and width, and its page count.
 */
import { InkStroke } from "../ink/Stroke";
import { embedInkBounds } from "./EmbedInk";
import { inkReachOf, paperHeightFor, paperWidthFor, printedPageHeightFor, printPageFit, savedPaperSettings } from "./EmbedInkPrint";

/** The print container's own padding, css px. */
export const PRINT_CONTAINER_PAD: Readonly<{ left: number; right: number; top: number }> = { left: 32, right: 32, top: 32 };

/** Letter portrait at the dialog's default margin (0.4 in a side), css px at 96 an inch: 7.7 in by 10.2 in. */
export const LETTER_PAGE_AREA: Readonly<{ w: number; h: number }> = { w: (8.5 - 0.8) * 96, h: (11 - 0.8) * 96 };

/** The page area the guides mark, css px: the export dialog's saved page when it reads, else Letter portrait. */
export function guidePageArea(saved: unknown): { w: number; h: number } {
	const w = paperWidthFor(saved), h = printedPageHeightFor(saved);
	if (w !== null && h !== null && Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) return { w, h };
	return { ...LETTER_PAGE_AREA };
}

/** The printed page, layout px: edges from the column's left and the note origin, pitch, width and page count. */
export interface PageGuideFrame {
	left: number;
	top: number;
	pitch: number;
	width: number;
	pages: number;
}

/** The printed page for a column, the note's strokes at `zoom` and its text's foot below the origin; null with no column. */
export function pageGuideFrame(column: number, strokes: readonly InkStroke[], zoom: number, textFoot: number, saved: unknown): PageGuideFrame | null {
	if (!Number.isFinite(column) || column <= 0 || !(zoom > 0) || !Number.isFinite(textFoot)) return null;
	const area = guidePageArea(saved), pad = PRINT_CONTAINER_PAD;
	const known = paperWidthFor(saved) !== null && paperHeightFor(saved) !== null;
	const placed = embedInkBounds(strokes, zoom), world = embedInkBounds(strokes);
	// The drawn reach, read only where the placed boxes reach left of or above the text.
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

/** The printed page now, one read of the dialog's saved settings. */
export function pageGuideFrameNow(column: number, strokes: readonly InkStroke[], zoom: number, textFoot: number): PageGuideFrame | null {
	return pageGuideFrame(column, strokes, zoom, textFoot, savedPaperSettings());
}

/** The dash and the gap of every guide line, screen px at every zoom (the overlay writes it over the painted scale). */
export const PAGE_GUIDE_DASH_SCREEN_PX = 4;
