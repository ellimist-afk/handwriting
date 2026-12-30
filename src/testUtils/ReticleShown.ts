export function reticleShown(style: Record<string, unknown>): boolean {
	const opacity = style.opacity;
	return opacity !== undefined && opacity !== "" && Number(opacity) > 0;
}

export function hideReticle(style: Record<string, unknown>): void {
	style.opacity = "0";
}

export function reticleVisible(style: { display: string; opacity: string }): boolean {
	return style.display !== "none" && Number(style.opacity) > 0;
}
