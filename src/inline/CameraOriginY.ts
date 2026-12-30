export interface CameraOriginY {
	y: number;
	basis: readonly unknown[];
}

export function stableCameraOriginY(
	raw: number, prior: CameraOriginY | null | undefined, basis: readonly unknown[],
	cssScale: number, fontZoom: number, backing: number,
): number {
	if (!prior || ![raw, prior.y, cssScale, fontZoom, backing].every(Number.isFinite) ||
		cssScale <= 0 || fontZoom <= 0 || backing <= 0 ||
		prior.basis.length !== basis.length || prior.basis.some((value, i) => value !== basis[i])) return raw;
	const delta = Math.abs(raw - prior.y) * fontZoom;
	return delta * cssScale <= 1 / 1024 && delta * backing <= 1 / 64 ? prior.y : raw;
}
