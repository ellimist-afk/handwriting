import { diagnosticsEnabled } from "./DiagSwitch";
import { boxNote } from "./InkActionRows";
import { tr } from "../inline/InlinePenRouterTrace";
import { lastSnapMiss, snapKindOf, snapStroke } from "../ink/ShapeSnap";
import type { InkStroke } from "../ink/Stroke";

export const SNAP_ROW = "snap";

export type SnapSurface = "note pen" | "note mouse (offer)" | "pdf pen";

function snapRow(drawn: InkStroke, out: InkStroke | null, via: SnapSurface): void {
	try {
		const verdict = out ? `snap: ${snapKindOf(out) ?? "?"}` : `no snap: ${lastSnapMiss() ?? "?"}`;
		tr(SNAP_ROW, null, `${verdict}; via ${via}; drawn ${drawn.points.length} points, ${boxNote(drawn.bbox)}`);
	} catch {
		/* empty */
	}
}

export function snapTry(stroke: InkStroke, dwellConfirmed: boolean, via: SnapSurface): InkStroke | null {
	const out = snapStroke(stroke, dwellConfirmed);
	if (diagnosticsEnabled()) snapRow(stroke, out, via);
	return out;
}
