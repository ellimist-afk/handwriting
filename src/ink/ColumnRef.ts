import type { InkStroke } from "./Stroke";

export function validColumnRef(px: unknown): px is number {
	return typeof px === "number" && Number.isInteger(px) && px > 0;
}

const FONT_SLACK = 1e-3;

export function columnRefOf(strokes: readonly InkStroke[], fontRefPx?: number | null): number | undefined {
	const ref = typeof fontRefPx === "number" && Number.isFinite(fontRefPx) && fontRefPx > 0 ? fontRefPx : null;
	if (ref === null) return vote(strokes, (a) => a.width);
	return vote(strokes, (a) => (Math.abs(a.fontPx - ref) <= FONT_SLACK ? a.width : undefined)) ??
		vote(strokes, (a) => (a.fontPx > 0 && Number.isFinite(a.width) ? Math.round((a.width * ref) / a.fontPx) : undefined));
}

function vote(strokes: readonly InkStroke[], widthOf: (a: { readonly width: number; readonly fontPx: number }) => number | undefined): number | undefined {
	const counts = new Map<number, number>();
	for (const s of strokes) {
		const w = s.lineAnchor ? widthOf(s.lineAnchor) : undefined;
		if (validColumnRef(w)) counts.set(w, (counts.get(w) ?? 0) + 1);
	}
	let best: number | undefined, most = 0;
	for (const [w, n] of counts) {
		if (n > most) {
			best = w;
			most = n;
		}
	}
	return best;
}

export function takeColumnRef(rec: { columnRefPx?: number },
	page: { readonly columnRefPx?: number; readonly fontRefPx?: number; readonly strokes: readonly InkStroke[] }): void {
	if (page.columnRefPx !== undefined || rec.columnRefPx !== undefined) return;
	const w = columnRefOf(page.strokes, page.fontRefPx);
	if (w !== undefined) rec.columnRefPx = w;
}
