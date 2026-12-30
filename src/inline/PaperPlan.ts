export const BASE_PITCH = 28;
export const BASE_FONT_PX = 16;

const LAYOUT_UNIT = 64;

export interface PaperPlan {
	pitch: number;
	rule: number;
	dot: number;
	phase: number | null;
	phaseX: number | null;
}

export type PaperMark = "rule" | "dot";

const toLayoutUnit = (px: number): number => Math.round(px * LAYOUT_UNIT) / LAYOUT_UNIT;

export const RULE_FLOOR_DEVICE_PX = 1 + 1 / 64;

export function paperThickness(mark: PaperMark, textScale: number, devicePx: number): number {
	const literal = 1 * textScale;
	if (!Number.isFinite(devicePx) || devicePx <= 0) return literal;
	if (mark === "dot") return Math.max(literal, Math.SQRT1_2 / devicePx);
	return literal * devicePx >= 1 ? literal : RULE_FLOOR_DEVICE_PX / devicePx;
}

export function paperRowPx(lineHeight: string | undefined, defaultLineHeight?: number): number {
	const px = lineHeight !== undefined && /px$/.test(lineHeight.trim()) ? Number.parseFloat(lineHeight) : Number.NaN;
	if (Number.isFinite(px) && px > 0) return px;
	return defaultLineHeight !== undefined && Number.isFinite(defaultLineHeight) && defaultLineHeight > 0 ? defaultLineHeight : Number.NaN;
}

export function paperPlan(textFontPx: number, noteOriginY: number | null, devicePx: number, noteOriginX: number | null = null, textRowPx = Number.NaN): PaperPlan | null {
	if (!Number.isFinite(textFontPx) || textFontPx <= 0) return null;
	const scale = textFontPx / BASE_FONT_PX;
	const pitch = toLayoutUnit(Number.isFinite(textRowPx) && textRowPx > 0 ? textRowPx : BASE_PITCH * scale);
	return { pitch, rule: paperThickness("rule", scale, devicePx), dot: paperThickness("dot", scale, devicePx), phase: wrapPhase(noteOriginY, pitch, devicePx), phaseX: wrapPhase(noteOriginX, pitch, devicePx) };
}

function wrapPhase(origin: number | null, pitch: number, devicePx: number): number | null {
	if (origin === null || !Number.isFinite(origin)) return null;
	const folded = ((origin % pitch) + pitch) % pitch;
	const onGrid = Number.isFinite(devicePx) && devicePx > 0 ? Math.round(folded * devicePx) / devicePx : folded;
	const wrapped = toLayoutUnit(onGrid);
	return wrapped >= toLayoutUnit(pitch) ? 0 : wrapped;
}
