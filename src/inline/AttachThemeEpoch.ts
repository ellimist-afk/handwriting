import { repaintSurfaces } from "./InkOverlayToolState";

let repaints = 0, hooked = false;

/** How many full ink repaints (a theme switch runs one) have run; attach marks read the theme again when it moves. */
export function themeRepaints(): number {
	if (!hooked) {
		hooked = true;
		repaintSurfaces.add(() => { repaints++; });
	}
	return repaints;
}
