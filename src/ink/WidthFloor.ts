export function flooredHalfWidth(hw: number, backing: number, dpr: number): number {
	if (
		!Number.isFinite(hw) ||
		!Number.isFinite(backing) ||
		!Number.isFinite(dpr) ||
		hw <= 0 ||
		backing <= 0 ||
		dpr <= 0
	) {
		return hw;
	}
	return Math.max(hw, Math.min(0.5, hw * dpr) / backing);
}
