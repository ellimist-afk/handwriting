import type { PageData } from "../model/PageData";
import type { InkStroke } from "../ink/Stroke";
import { BLOCK_MIN_ROWS } from "./BlockEmbed";
import { isBlockPageId } from "./BlockIdentity";

export const BLOCK_EMPTY_ROWS = 3;

export interface BlockBox {
	width: number;
	height: number;
	madeWidth?: number;
	strip?: number;
	locked?: true;
}

const usable = (n: number | undefined): n is number => n !== undefined && Number.isFinite(n) && n > 0;

export function blockMadeWidth(box: BlockBox): number {
	return usable(box.madeWidth) ? box.madeWidth : box.width;
}

export function fittedBlockBox(box: BlockBox, strokes: readonly InkStroke[], rowUnits: number, cap: number = box.width): BlockBox | null {
	if (!usable(box.width) || !usable(rowUnits)) return null;
	let lowest = 0;
	let rightmost = 0;
	for (const s of strokes) {
		const bottom = s.bbox.y + s.bbox.height;
		if (Number.isFinite(bottom) && bottom > lowest) lowest = bottom;
		const right = s.bbox.x + s.bbox.width;
		if (Number.isFinite(right) && right > rightmost) rightmost = right;
	}
	const inkRows = lowest > 0 ? Math.floor(lowest / rowUnits - 1e-6) + 1 : 0;
	const rows = Math.max(BLOCK_MIN_ROWS, inkRows + BLOCK_EMPTY_ROWS);
	const made = blockMadeWidth(box);
	const want = rightmost > 0 ? rightmost + BLOCK_EMPTY_ROWS * rowUnits : 0;
	const limit = Math.max(Number.isNaN(cap) ? box.width : cap, box.width);
	const width = Math.max(made, Math.min(want, limit));
	const strip = usable(box.strip) ? { strip: box.strip } : {};
	return width === made ? { width, height: rows * rowUnits, ...strip } : { width, height: rows * rowUnits, madeWidth: made, ...strip };
}

export function blockPageWithStrokes(page: PageData, strokes: InkStroke[], rowUnits: number, cap?: number): PageData {
	const box = page.blockBox;
	if (box?.locked === true) return { ...page, strokes, blockBox: box };
	const fitted = box ? fittedBlockBox(box, strokes, rowUnits, cap) : null;
	const keep =
		!box || fitted === null || (fitted.width === box.width && fitted.height === box.height && fitted.madeWidth === box.madeWidth && fitted.strip === box.strip);
	return { ...page, strokes, blockBox: keep ? box : fitted };
}

export function unlockedBlockBox(box: BlockBox, strokes: readonly InkStroke[], rowUnits: number, cap?: number): BlockBox | null {
	const open: BlockBox = { ...box };
	delete open.locked;
	return fittedBlockBox(open, strokes, rowUnits, cap);
}

export function saveBlockStrokes(
	store: { schedule(pageId: string, data: PageData): void },
	pageId: string,
	page: PageData,
	strokes: InkStroke[],
	rowUnits: number,
	cap?: number
): PageData {
	if (!isBlockPageId(pageId) || page.surface !== "block") throw new Error(`not a handwriting block's page: ${pageId}`);
	const next = blockPageWithStrokes(page, strokes, rowUnits, cap);
	store.schedule(pageId, next);
	return next;
}
