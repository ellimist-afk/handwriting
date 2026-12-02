/** A recolour of listed strokes of one kind: the pure part the note and PDF calls share. */
import { HEX_RE } from "./InkColor";
import type { InkStroke, InkTool } from "./Stroke";

/** The strokes one recolour changes, in store order, with each one's colour before and after. */
export interface RecolourEdits {
	strokeIds: string[];
	before: string[];
	after: string[];
}

/** The colour a recolour stores: the swatch's form, six hex digits in lower case; null for any other form. */
export function recolourHex(color: unknown): string | null {
	return typeof color === "string" && HEX_RE.test(color) ? color.toLowerCase() : null;
}

/** The listed strokes of `tool` not already `color`, leaving out any whose saved tool this build does not know. */
export function recolourEdits(
	strokes: readonly InkStroke[],
	ids: readonly string[],
	tool: InkTool,
	color: string,
	unknownTool: (id: string) => boolean
): RecolourEdits {
	const listed = new Set(ids);
	const edits: RecolourEdits = { strokeIds: [], before: [], after: [] };
	for (const s of strokes) {
		if (!listed.has(s.id) || s.tool !== tool || s.color === color || unknownTool(s.id)) continue;
		edits.strokeIds.push(s.id);
		edits.before.push(s.color);
		edits.after.push(color);
	}
	return edits;
}

/** Whether a colour step applies now: every listed stroke is held and carries the colour `from` gives it. */
export function recolourStands(strokes: readonly InkStroke[], ids: readonly string[], from: readonly string[]): boolean {
	const byId = new Map(strokes.map((s) => [s.id, s] as const));
	return ids.every((id, i) => byId.get(id)?.color === from[i]);
}
