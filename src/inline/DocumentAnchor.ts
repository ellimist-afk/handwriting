import type { EditorView } from "@codemirror/view";
import { editorInfoField } from "obsidian";

export const RUNG_SPACING = 2048;

export const MAX_RUNGS = 1024;

export interface DocumentAnchorLadder {
	readonly wrapper: HTMLElement;
	rungs: HTMLElement[];
	spacing: number;
}

const ladders = new WeakMap<EditorView, DocumentAnchorLadder>();

export function documentAnchorLadder(view: EditorView): DocumentAnchorLadder | null {
	const held = ladders.get(view);
	return held && held.rungs.length > 0 && anchorIsLive(held.wrapper, view) ? held : null;
}

export function anchorIsLive(wrapper: HTMLElement, view: EditorView): boolean {
	return wrapper.isConnected && wrapper.nextSibling === view.contentDOM && wrapper.parentNode === view.contentDOM.parentNode;
}

function makeRung(index: number, spacing: number): HTMLElement {
	const rung = createDiv();
	rung.className = "handwriting-document-anchor-rung";
	rung.setAttribute("aria-hidden", "true");
	rung.style.cssText = `position:absolute;left:0;top:${index * spacing}px;width:0;height:0;pointer-events:none`;
	return rung;
}

export function mountDocumentAnchor(view: EditorView): DocumentAnchorLadder | null {
	if (documentAnchorRefused(view)) return null;
	const held = ladders.get(view);
	if (held && anchorIsLive(held.wrapper, view)) return held;
	const host = view.contentDOM.parentElement;
	if (!host || host === view.scrollDOM) return null;
	held?.wrapper.remove();
	for (const stale of Array.from(host.children)) {
		if (stale !== view.contentDOM && stale.classList.contains("handwriting-document-anchor")) stale.remove();
	}
	const wrapper = createDiv();
	wrapper.className = "handwriting-document-anchor";
	wrapper.contentEditable = "false";
	wrapper.setAttribute("aria-hidden", "true");
	wrapper.style.cssText = "position:absolute;top:auto;left:auto;right:auto;bottom:auto;align-self:flex-start;" +
		"width:0;height:0;margin:0;padding:0;border:0;overflow:hidden;pointer-events:none;user-select:none";
	wrapper.appendChild(makeRung(0, RUNG_SPACING));
	host.insertBefore(wrapper, view.contentDOM);
	const made: DocumentAnchorLadder = { wrapper, rungs: [wrapper.firstElementChild as HTMLElement], spacing: RUNG_SPACING };
	ladders.set(view, made);
	return made;
}

export function unmountDocumentAnchor(view: EditorView): void {
	ladders.get(view)?.wrapper.remove();
	ladders.delete(view);
}

const refused = new WeakMap<EditorView, string | null>();

function refusalNote(view: EditorView): string | null {
	return view.state.field(editorInfoField, false)?.file?.path ?? null;
}

export function anchorParityBar(contentTop: number, rungTopLayout: number, cssScale: number): number {
	const ulp32 = (x: number) => { const a = Math.abs(x); return a > 0 && Number.isFinite(a) ? 2 ** (Math.floor(Math.log2(a)) - 23) : 0; };
	return 2.5e-5 + 2 * ulp32(contentTop) + ulp32(rungTopLayout) * cssScale;
}

export const anchorRefusals: { count: number; last: { implied: number; shipped: number; bar: number; delta: number; reason: string } | null } = { count: 0, last: null };

export function refuseDocumentAnchor(view: EditorView, detail: { implied: number; shipped: number; bar: number; reason: string }): void {
	refused.set(view, refusalNote(view));
	unmountDocumentAnchor(view);
	anchorRefusals.count++;
	anchorRefusals.last = { ...detail, delta: Math.abs(detail.implied - detail.shipped) };
}

export function documentAnchorRefused(view: EditorView): boolean {
	return refused.has(view) && refused.get(view) === refusalNote(view);
}

export function ladderShape(extentLayoutPx: number): { count: number; spacing: number } {
	let spacing = RUNG_SPACING;
	const extent = Number.isFinite(extentLayoutPx) && extentLayoutPx > 0 ? extentLayoutPx : 0;
	let count = Math.floor(extent / spacing) + 1;
	while (count > MAX_RUNGS) { spacing *= 2; count = Math.floor(extent / spacing) + 1; }
	return { count, spacing };
}

export function growDocumentAnchorLadder(view: EditorView, extentLayoutPx: number): number {
	const held = mountDocumentAnchor(view);
	if (!held) return 0;
	const want = ladderShape(extentLayoutPx);
	if (want.spacing === held.spacing && want.count <= held.rungs.length) return held.rungs.length;
	if (want.spacing !== held.spacing) {
		const fragment = createFragment();
		const rungs: HTMLElement[] = [];
		for (let i = 0; i < want.count; i++) { const rung = makeRung(i, want.spacing); rungs.push(rung); fragment.appendChild(rung); }
		held.wrapper.replaceChildren(fragment);
		held.rungs = rungs;
		held.spacing = want.spacing;
		return rungs.length;
	}
	const fragment = createFragment();
	for (let i = held.rungs.length; i < want.count; i++) { const rung = makeRung(i, held.spacing); held.rungs.push(rung); fragment.appendChild(rung); }
	held.wrapper.appendChild(fragment);
	return held.rungs.length;
}

export function rungIndexFor(cameraYLayout: number, spacing: number, count: number): number {
	if (!Number.isFinite(cameraYLayout) || !(spacing > 0) || count <= 0) return 0;
	return Math.min(count - 1, Math.max(0, Math.round(cameraYLayout / spacing)));
}

export function cameraOriginYLayout(
	rungTopLayout: number, overlayTop: number, rungRectTop: number, panY: number, cssScale: number, paddingTop: number,
): number | null {
	if (![rungTopLayout, overlayTop, rungRectTop, panY, cssScale, paddingTop].every(Number.isFinite) || cssScale <= 0) return null;
	return rungTopLayout + (overlayTop - rungRectTop + panY - paddingTop) / cssScale;
}

export function impliedDocumentTop(rungTopLayout: number, rungRectTop: number, cssScale: number, paddingTop: number): number {
	return rungRectTop - rungTopLayout * cssScale + paddingTop;
}
