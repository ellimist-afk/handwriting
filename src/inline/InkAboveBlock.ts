import type { StateEffect } from "@codemirror/state";
import { type BlockInfo, BlockType, type EditorView } from "@codemirror/view";
import { isBlockPageId } from "../blocks/BlockIdentity";
import { isOpaqueAttachment } from "./InkAttachments";
import type { InkOp } from "./InkHistory";
import { inlineInk, instances } from "./InkOverlayRegistry";
import { type PlacedBlockBox, strokeById, underRatio } from "./LineAnchor";

export function isBlockWidget(w: unknown): boolean {
	const id = (w as { pageId?: unknown } | null | undefined)?.pageId;
	return typeof id === "string" && isBlockPageId(id);
}

export function ownText(line: BlockInfo): { top: number; bottom: number } {
	let { top, bottom } = line;
	if (typeof line.type !== "object") return { top, bottom };
	for (const part of line.type) {
		if (!isBlockWidget(part.widget)) continue;
		if (part.type === BlockType.WidgetAfter) bottom = Math.min(bottom, part.top);
		else top = Math.max(top, part.bottom);
	}
	return { top, bottom };
}

export function blockBetween(boxes: readonly PlacedBlockBox[], h: number, line: BlockInfo): boolean {
	const { top, bottom } = ownText(line);
	return boxes.some((b) => (h < top ? b.top < top && b.top + b.height > h : h >= bottom && b.top < h && b.top + b.height > bottom));
}

export function onBlockOver(line: BlockInfo, top: number, bottom: number): boolean {
	return (top + bottom) / 2 >= line.top && bottom <= ownText(line).top;
}

function rowTop(view: EditorView, pos: number): number {
	const line = view.lineBlockAt(pos), at = view.coordsAtPos(pos, 1), first = view.coordsAtPos(line.from, 1);
	return ownText(line).top + (at && first ? Math.max(0, at.top - first.top) : 0);
}

export function letInkStay(view: EditorView, path: string, place: number): StateEffect<InkOp>[] {
	const o = [...instances].find((p) => p.view === view), px = o ? view.scaleY * o.fontZoom : 0;
	if (!o || o.filePath() !== path || !(px > 0)) return [];
	const list = inlineInk.attachments(path), strokes = inlineInk.strokes(path), { follow } = o.lineAnchors, top = ownText(view.lineBlockAt(place)).top;
	follow.setList(list);
	const groups: { id: string; from: number; off: boolean; head: number; foot: number }[] = [];
	for (const a of list) {
		if (isOpaqueAttachment(a) || a.target.from < place || !follow.followsText(a.id)) continue;
		const moved = follow.groupOffset(a.id);
		if (!moved) continue;
		const at = view.state.doc.lineAt(a.target.from).from, line = view.lineBlockAt(at), parts = typeof line.type === "object" ? line.type : [line];
		if (parts.some((p) => p.type === BlockType.Text && p.from < at && p.to >= at)) continue;
		let head = Infinity, foot = -Infinity;
		for (const id of a.strokeIds) {
			const s = strokeById(strokes, id);
			for (const p of s?.points ?? []) {
				head = Math.min(head, p.y - s!.width / 2);
				foot = Math.max(foot, p.y + s!.width / 2);
			}
		}
		if (foot === -Infinity) continue;
		const { sig } = o.lineAnchors, own = underRatio({ width: a.layout.width, fontPx: a.layout.font }, sig), ref = own ? null : o.followRefAt(a.target.from);
		const off = !own && (!ref || Math.abs(a.layout.font - (sig?.fontPx ?? 0)) > 0.01 || [moved.dx, moved.dy, ref.x - a.ref.x, ref.y - a.ref.y].some((d) => Math.abs(d) * px >= 1));
		groups.push({ id: a.id, from: a.target.from, off, head: (head + moved.dy) * px, foot: (foot + moved.dy) * px });
	}
	const short = (g: { from: number; foot: number }): boolean => g.foot <= rowTop(view, g.from) + view.defaultLineHeight / 4;
	const level = (g: { head: number; foot: number }, h: { head: number; foot: number }): boolean => Math.min(g.foot, h.foot) - Math.max(g.head, h.head) > Math.max(g.foot - g.head, h.foot - h.head) / 2;
	const over = groups.filter((g) => ((g.head + g.foot) / 2 < top || g.foot <= top + view.defaultLineHeight / 2) && short(g));
	const go = groups.filter((g) => over.includes(g) || (over.some((h) => level(g, h)) && short(g))), kept = new Set(go.filter((g) => g.off));
	for (const k of kept) for (const g of go) if (level(g, k) || g.head + g.foot >= k.head + k.foot) kept.add(g);
	return go.filter((g) => !kept.has(g)).flatMap((g) => o.detachEffect(path, g.id) ?? []);
}
