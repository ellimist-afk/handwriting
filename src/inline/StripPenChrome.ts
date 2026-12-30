import type { MobileTools, NoteZoomControls } from "./MobileTools";

export function stripPenDown(tools: MobileTools | null | undefined, zoom?: NoteZoomControls | null): void {
	tools?.setInking(true);
	zoom?.setInking(true);
	tools?.closeInkSliders();
}

export function stripPenUp(tools: MobileTools | null | undefined, zoom?: NoteZoomControls | null): void {
	tools?.setInking(false);
	zoom?.penUp();
	queueMicrotask(() => tools?.refresh());
}

export function armStripPenFocus(root: HTMLElement | null | undefined): void {
	if (!root || typeof root.setAttribute !== "function") return;
	if (typeof root.hasAttribute === "function" && root.hasAttribute("tabindex")) return;
	root.setAttribute("tabindex", "-1");
}

export function stripPenFocus(root: HTMLElement | null | undefined): void {
	if (!root || typeof root.focus !== "function" || typeof root.contains !== "function") return;
	if (root.contains(root.ownerDocument.activeElement)) return;
	root.focus({ preventScroll: true });
}
