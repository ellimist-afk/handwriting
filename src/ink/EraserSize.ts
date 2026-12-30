export const ERASER_SIZE_STEPS: ReadonlyArray<{ name: string; radiusPx: number }> = [
	{ name: "fine", radiusPx: 8 },
	{ name: "medium", radiusPx: 14 },
	{ name: "bold", radiusPx: 28 },
];

export const DEFAULT_ERASER_RADIUS_PX = 14;

export function clampEraserRadius(px: number): number {
	if (!Number.isFinite(px) || px <= 0) return DEFAULT_ERASER_RADIUS_PX;
	return Math.min(64, Math.max(3, px));
}

export function nextEraserSize(current: number): { name: string; radiusPx: number } {
	const i = ERASER_SIZE_STEPS.findIndex((s) => Math.abs(s.radiusPx - current) < 1e-6);
	if (i < 0) return ERASER_SIZE_STEPS[1]!;
	return ERASER_SIZE_STEPS[(i + 1) % ERASER_SIZE_STEPS.length] ?? ERASER_SIZE_STEPS[1]!;
}
