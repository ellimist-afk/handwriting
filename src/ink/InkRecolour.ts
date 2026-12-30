import { HEX_RE } from "./InkColor";
import type { InkStroke, InkTool } from "./Stroke";

export interface RecolourEdits {
	strokeIds: string[];
	before: string[];
	after: string[];
}

export function recolourHex(color: unknown): string | null {
	return typeof color === "string" && HEX_RE.test(color) ? color.toLowerCase() : null;
}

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

export function recolourStands(strokes: readonly InkStroke[], ids: readonly string[], from: readonly string[]): boolean {
	const byId = new Map(strokes.map((s) => [s.id, s] as const));
	return ids.every((id, i) => byId.get(id)?.color === from[i]);
}
