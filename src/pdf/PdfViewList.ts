export interface HeldShapeView {
	clearSnapPreview(): void;
}

const views = new Set<HeldShapeView>();

export function joinPdfViewList(view: HeldShapeView): () => void {
	views.add(view);
	return () => {
		views.delete(view);
	};
}

export function clearPdfHeldShapes(): void {
	for (const view of views) view.clearSnapPreview();
}
