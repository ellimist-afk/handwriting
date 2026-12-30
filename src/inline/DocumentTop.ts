export function declaredPaddingTop(
	cssPaddingTop: string | undefined,
	scaleY: number
): number | null {
	if (cssPaddingTop === undefined) return null;
	const px = Number.parseInt(cssPaddingTop, 10);
	if (!Number.isFinite(px)) return null;
	const scale = Number.isFinite(scaleY) && scaleY > 0 ? scaleY : 1;
	return px * scale;
}

export interface TopAnchorView {
	readonly contentDOM: { getBoundingClientRect(): { readonly top: number } };
	readonly documentTop: number;
	readonly scaleY: number;
	readonly scaleX?: number;
}

export function anchorTop(view: TopAnchorView, cssPaddingTop: string | undefined, currentScaleX?: number): number {
	const declared = anchorPaddingTop(view, cssPaddingTop, currentScaleX);
	if (declared === null) return view.documentTop;
	return view.contentDOM.getBoundingClientRect().top + declared;
}

export function anchorPaddingTop(view: TopAnchorView, cssPaddingTop: string | undefined, currentScaleX?: number): number | null {
	let scaleY = view.scaleY;
	const cachedX = view.scaleX;
	if (currentScaleX !== undefined && Number.isFinite(currentScaleX) && currentScaleX > 0 &&
		cachedX !== undefined && Number.isFinite(cachedX) && cachedX > 0 &&
		Number.isFinite(scaleY) && scaleY > 0 && Math.abs(currentScaleX - cachedX) > cachedX * 1e-3) {
		scaleY *= currentScaleX / cachedX;
	}
	return declaredPaddingTop(cssPaddingTop, scaleY);
}
