import { diagnosticsEnabled } from "./DiagSwitch";
import { boxNote } from "./InkActionRows";
import { tr } from "../inline/InlinePenRouterTrace";
import { lastSnapMiss, snapKindOf, snapStroke } from "../ink/ShapeSnap";
import type { InkStroke } from "../ink/Stroke";

/** Record row type for one snap try. */
export const SNAP_ROW = "snap";

/** Where a snap was tried: a pen hold on a note, a mouse hold on a note (an offer, never applied), a pen hold on a PDF page. */
export type SnapSurface = "note pen" | "note mouse (offer)" | "pdf pen";

/** One row: the shape it snapped to or why it stayed, where, and the drawn stroke's point count and box. */
function snapRow(drawn: InkStroke, out: InkStroke | null, via: SnapSurface): void {
	try {
		const verdict = out ? `snap: ${snapKindOf(out) ?? "?"}` : `no snap: ${lastSnapMiss() ?? "?"}`;
		tr(SNAP_ROW, null, `${verdict}; via ${via}; drawn ${drawn.points.length} points, ${boxNote(drawn.bbox)}`);
	} catch {
		// A failed row never reaches the caller.
	}
}

/** snapStroke, with one record row per try while recording; the verdict is snapStroke's own. */
export function snapTry(stroke: InkStroke, dwellConfirmed: boolean, via: SnapSurface): InkStroke | null {
	const out = snapStroke(stroke, dwellConfirmed);
	if (diagnosticsEnabled()) snapRow(stroke, out, via);
	return out;
}
