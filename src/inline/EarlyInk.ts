import { readBlockPlaces } from "../blocks/BlockPlaceSave";
import type { InkStroke } from "../ink/Stroke";
import { attachmentMembership } from "./InkAttachments";
import { inlineInk, instances, type InkOverlayPlugin } from "./InkOverlay";
import { placedBlockBoxes } from "./InkOverlayLineAnchors";
import { carryLeftAs } from "./InkOverlayOps";
import type { NoteRecord } from "./InlineInkStore";

interface Early { by: InkOverlayPlugin; here: readonly (string | undefined)[]; out: Set<string> | null }
const early = new WeakMap<NoteRecord, Map<string, Early>>();

const named = (path: string): string[] | null =>
	inlineInk.isLoaded(path) ? readBlockPlaces(inlineInk.blockPlaces(path) ?? []).places.map((p) => p.pageId) : null;

export function inkWritten(o: InkOverlayPlugin, path: string, strokes: readonly InkStroke[]): void {
	const all = named(path);
	if (all?.length === 0) return;
	const here = o.view.state ? placedBlockBoxes(o.view).map((b) => b.pageId) : [], out = all?.filter((id) => !here.includes(id));
	if (out?.length === 0) return;
	const rec = inlineInk.record(path), map = early.get(rec) ?? new Map<string, Early>();
	early.set(rec, map);
	for (const s of strokes) map.set(s.id, { by: o, here, out: out ? new Set(out) : null });
}

export function inkUnderBlocks(o: InkOverlayPlugin): void {
	const path = o.filePath(), rec = path ? inlineInk.byPath?.get(path) : undefined, map = rec && early.get(rec);
	const all = path && map?.size ? named(path) : null, px = all ? o.lineLayout()?.pxPerWorld : undefined;
	if (!path || !map || !all || !px) return;
	const boxes = placedBlockBoxes(o.view), members = attachmentMembership(inlineInk.attachments(path)), moved: string[] = [];
	for (const s of inlineInk.strokes(path)) {
		const e = map.get(s.id);
		if (!e || (e.by !== o && instances.has(e.by) && e.by.filePath() === path)) continue;
		const out = (e.out ??= new Set(all.filter((id) => !e.here.includes(id)))), came = boxes.filter((b) => b.pageId && out.delete(b.pageId));
		if (out.size === 0) map.delete(s.id);
		if (came.length === 0 || members.has(s.id)) continue;
		const { bbox } = o.lineAnchors.shownOf(s), at = (bbox.y + bbox.height / 2) * px;
		let by = 0;
		for (const b of came) if (b.top <= at + by) by += b.height;
		if (by === 0) continue;
		inlineInk.moveStrokes(path, [s.id], 0, by / px);
		carryLeftAs(path, [s.id], 0, by / px);
		moved.push(s.id);
	}
	if (moved.length === 0) return;
	for (const p of instances) if (p.filePath() === path) p.lineAnchorsMoved(path, false);
	inlineInk.save(path);
}
