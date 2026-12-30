import { anchorTop } from "./DocumentTop";
import type { InkOverlayPlugin } from "./InkOverlay";
import { markContentForMeasure } from "./InkOverlayViewportBox";

export function heldLineTop(o: InkOverlayPlugin, held: { readonly pos: number; readonly el?: Element }): { top: number; painted: boolean; off: boolean } {
	const view = o.view, scale = view.scaleY || 1, told = view.lineBlockAt(held.pos).top / scale;
	let el = held.el;
	if (el && !(el.isConnected && view.posAtDOM(el) === held.pos)) el = Array.from(view.contentDOM.children).find((c) => !c.classList.contains("cm-gap") && view.posAtDOM(c) === held.pos);
	const top = el ? (el.getBoundingClientRect().top - anchorTop(view, o.contentStyle?.paddingTop, o.cssScale)) / o.cssScale : NaN;
	return Number.isFinite(top) ? { top, painted: true, off: beside(o, told, top) } : { top: told, painted: false, off: false };
}
const beside = (o: InkOverlayPlugin, told: number, painted: number): boolean => Math.abs(told - painted) > 1 / o.cssScale + Math.abs(painted * ((o.view.scaleY || 1) / o.cssScale - 1));

export function listOff(o: InkOverlayPlugin): boolean {
	const view = o.view, end = view.contentDOM.lastElementChild?.getBoundingClientRect().bottom;
	return end !== undefined && beside(o, view.lineBlockAt(view.state.doc.length).bottom / (view.scaleY || 1), (end - anchorTop(view, o.contentStyle?.paddingTop, o.cssScale)) / o.cssScale);
}

export function readDrawn(o: InkOverlayPlugin, line?: { readonly pos: number; readonly el?: Element }): void {
	o.view.requestMeasure({ read: () => (!!line && heldLineTop(o, line).off) || listOff(o), write: (off) => { if (off) markContentForMeasure(o.view); } });
}
