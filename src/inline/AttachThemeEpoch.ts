import { repaintSurfaces } from "./InkOverlayToolState";

let repaints = 0, hooked = false;

export function themeRepaints(): number {
	if (!hooked) {
		hooked = true;
		repaintSurfaces.add(() => { repaints++; });
	}
	return repaints;
}
