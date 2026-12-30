import type { NoteZoomControlsMode } from "./NoteZoomControlsMode";
import type { PenToolsMode } from "./PenToolsMode";

export interface BarsPair {
	penTools: PenToolsMode;
	noteZoomControls: NoteZoomControlsMode;
}

const MODES: readonly string[] = ["auto", "show", "hide"];

export function normalizeBarsRestore(raw: unknown): BarsPair | null {
	if (!raw || typeof raw !== "object") return null;
	const r = raw as { penTools?: unknown; noteZoomControls?: unknown };
	if (typeof r.penTools !== "string" || typeof r.noteZoomControls !== "string") return null;
	if (!MODES.includes(r.penTools) || !MODES.includes(r.noteZoomControls)) return null;
	return { penTools: r.penTools as PenToolsMode, noteZoomControls: r.noteZoomControls as NoteZoomControlsMode };
}
