export function normalizeInlinePenPressure(pressure: number): number {
	if (!Number.isFinite(pressure)) return 0.5;
	return Math.max(0, Math.min(1, pressure));
}
