/**
 * The open PDF views, for the settings that change what a held shape would land.
 *
 * A change of tool, size, the colour of the tool in hand, or Shape snap going off takes a held shape off every open note
 * (InkOverlayToolState.ts); the list of notes it walks, `instances`, has never held a PDF. A PDF's held shape checks the
 * same settings (PdfInkPenPath.ts, its `valid`), but only at its next pen sample or the lift, so it stayed on the page
 * after the change and the freehand landed at the lift. The same setters walk this list too.
 *
 * A view joins at mount and leaves at unmount (PdfInkTools.ts), so a closed view is not kept. A view joined twice is
 * held once. No imports: InkOverlayToolState.ts reads this file, and the PDF surface imports that one.
 */

/** What the setters ask of a view: drop its held shape, as a scroll or a turned page does. */
export interface HeldShapeView {
	clearSnapPreview(): void;
}

const views = new Set<HeldShapeView>();

/** Join the list; returns the leave. */
export function joinPdfViewList(view: HeldShapeView): () => void {
	views.add(view);
	return () => {
		views.delete(view);
	};
}

/** Take a held shape off every open PDF view. */
export function clearPdfHeldShapes(): void {
	for (const view of views) view.clearSnapPreview();
}
