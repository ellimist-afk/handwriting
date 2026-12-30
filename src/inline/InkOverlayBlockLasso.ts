import { Keymap } from "obsidian";
import type { CameraState } from "../camera/coordinates";
import { recolourEdits } from "../ink/InkRecolour";
import type { InkStroke, InkTool } from "../ink/Stroke";
import { TAP_MAX_MOVE_PX, type PenSample } from "../input/PointerRouter";
import type { PageData } from "../model/PageData";
import { followBlockContact } from "../blocks/BlockPenContact";
import { blockAt, blockHitFor, blockRect, landedOn, type BlockHit } from "../blocks/BlockHits";
import { blockStep, blockRecolourInto, changeBlockStrokes, drawBlockChanges, liveBlockPage, mayWriteBlock, movedStroke } from "../blocks/BlockInkSession";
import { BlockLassoContact, blockOffset, blockOverlayCamera, blockRowUnits, blockStrokesBox, type BlockBox } from "../blocks/BlockLassoContact";
import { iconAt } from "./AttachDecoration";
import type { InkOverlayPlugin } from "./InkOverlay";
import { SELECTION_GRAB_PAD } from "./InkOverlayConstants";
import type { DeleteSelectionOutcome } from "./InlineSelectionDelete";
import { hitTransformHandle, type HandleInput, type TransformParams } from "./LassoTransform";
import { openNoteLink } from "./NoteLinkTap";
import { noteToVisual, visualToNote } from "./ZoomScale";

export interface BlockPlace {
	pageId: string;
	hit: BlockHit;
	offset: { x: number; y: number };
	corner: { left: number; top: number };
}

export interface BlockSelectionTag extends BlockPlace {
	revision: number;
	unwatch: () => void;
	landed?: { x: number; y: number; time: number | undefined };
}

declare module "./InkOverlay" {
	interface InkOverlayPlugin {
		blockSelectionTag?: BlockSelectionTag | null;
		penBlock?: BlockPlace | null;
	}
}

export function blockSelection(o: InkOverlayPlugin): BlockSelectionTag | null {
	const tag = o.blockSelectionTag;
	if (!tag) return null;
	if (tag.revision === o.selection.revision && !o.selection.isEmpty) return tag;
	tag.unwatch();
	o.blockSelectionTag = null;
	return null;
}

function selectedHit(o: InkOverlayPlugin, tag: BlockPlace): BlockHit | null {
	if (tag.hit.sourcePath && tag.hit.sourcePath !== o.filePath()) return null;
	if (tag.hit.wrap.isConnected) return tag.hit;
	const hit = blockHitFor(o.view, tag.pageId);
	if (!hit) return null;
	tag.hit = followBlockContact(hit);
	return tag.hit;
}

function cornerNow(o: InkOverlayPlugin, hit: BlockHit): { x: number; y: number; left: number; top: number } | null {
	const over = o.container?.getBoundingClientRect(), at = landedOn(hit);
	if (!over) return null;
	const { left, top } = blockRect(hit);
	if (at) return { ...blockOffset(at.rect, at.sample, at.down, o.cssScale), left, top };
	return {
		x: visualToNote(left - over.left - o.inkInputPanX(), o.cssScale),
		y: visualToNote(top - over.top - o.inkInputPanY(), o.cssScale),
		left, top,
	};
}

function shownPage(pageId: string, hit: BlockHit | null): PageData | undefined {
	return liveBlockPage(pageId) ?? hit?.pen?.page();
}

function selectedBox(o: InkOverlayPlugin, pageId: string, hit: BlockHit | null): BlockBox | null {
	const page = shownPage(pageId, hit);
	return page ? blockStrokesBox(page.strokes, new Set(o.selection.strokeIds)) : null;
}

function onSelectedBox(o: InkOverlayPlugin, tag: BlockSelectionTag, hit: BlockHit, offset: { x: number; y: number }, s: { x: number; y: number }, input?: HandleInput): boolean {
	const zoom = hit.layout()?.cam.zoom;
	if (zoom === undefined || !(zoom > 0)) return false;
	const box = selectedBox(o, tag.pageId, hit);
	if (!box) return false;
	const pad = visualToNote(SELECTION_GRAB_PAD, o.cssScale) / zoom;
	const x = (s.x - offset.x) / zoom, y = (s.y - offset.y) / zoom;
	if (x >= box.x - pad && x <= box.x + box.width + pad && y >= box.y - pad && y <= box.y + box.height + pad) return true;
	return input !== undefined && hitTransformHandle(box, zoom, { x, y }, input, o.cssScale) !== null;
}

export function blockSelectionUnder(o: InkOverlayPlugin, s: { x: number; y: number; timestamp?: number }): boolean {
	const tag = blockSelection(o);
	const hit = tag ? selectedHit(o, tag) : null;
	const corner = hit ? cornerNow(o, hit) : null;
	if (tag && corner && tag.landed?.time !== s.timestamp) tag.landed = { x: corner.left + noteToVisual(s.x - corner.x, o.cssScale), y: corner.top + noteToVisual(s.y - corner.y, o.cssScale), time: s.timestamp };
	return tag !== null && hit !== null && corner !== null && onSelectedBox(o, tag, hit, corner, s, "touch");
}

function take(o: InkOverlayPlugin, contact: BlockLassoContact): void {
	o.mode = "ink";
	o.builder = null;
	o.blockContact = contact;
	o.penBlock = { pageId: contact.pageId, hit: contact.hit, offset: contact.offset, corner: contact.corner };
}

export function penInBlock(o: InkOverlayPlugin, hit: BlockHit, sample: { x: number; y: number }, ev: { clientX: number; clientY: number }): void {
	const r = hit.wrap.getBoundingClientRect();
	o.penBlock = { pageId: hit.pageId, hit: followBlockContact(hit), offset: blockOffset(r, sample, ev, o.cssScale), corner: { left: r.left, top: r.top } };
}

export function penOnNote(o: InkOverlayPlugin): void {
	o.penBlock = null;
}

export function tapInText(o: InkOverlayPlugin, ev: { clientX?: number; clientY?: number } | null | undefined): void {
	const place = o.penBlock;
	const x = ev?.clientX, y = ev?.clientY;
	if (!place || typeof x !== "number" || typeof y !== "number" || !Number.isFinite(x) || !Number.isFinite(y)) return;
	const r = selectedHit(o, place)?.wrap.getBoundingClientRect();
	if (r && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return;
	o.penBlock = null;
}

export function blockLassoDown(
	o: InkOverlayPlugin,
	sample: PenSample,
	at: { x: number; y: number },
	ev: { clientX: number; clientY: number; pointerType: string },
	lasso: boolean,
	grabs: boolean,
	input: HandleInput
): boolean {
	const tag = blockSelection(o);
	const hit = tag && (lasso || grabs) ? selectedHit(o, tag) : null;
	const offset = hit ? cornerNow(o, hit) : null;
	if (tag && hit && offset) {
		const handle = { at, input, backing: o.committedBacking ?? 0 };
		const landed = at === sample ? null : tag.landed?.time === sample.timestamp ? tag.landed : { x: ev.clientX, y: ev.clientY };
		const from = landed ? { ...sample, x: offset.x + visualToNote(landed.x - offset.left, o.cssScale), y: offset.y + visualToNote(landed.y - offset.top, o.cssScale) } : sample;
		const contact = BlockLassoContact.grab(hit, from, offset, o.cssScale, new Set(o.selection.strokeIds), ev.pointerType === "touch", handle);
		if (contact && (contact.isTransform || onSelectedBox(o, tag, hit, contact.offset, at))) {
			tag.offset = contact.offset;
			tag.corner = contact.corner;
			take(o, contact);
			return true;
		}
		contact?.cancel();
	}
	if (!lasso) return false;
	const w = o.camera.screenToWorld(at.x, at.y);
	if (o.selectionContactAt(w, input) !== null) return false;
	const where = blockAt(o.view, ev.clientX, ev.clientY);
	const loop = where ? BlockLassoContact.loop(where, sample, ev, o.cssScale) : null;
	if (!loop) return false;
	const icon = loop.loop.length > 0 ? iconAt(o, w.x, w.y, 0) : null;
	o.linkPress = icon?.noteLink ? icon.id : null;
	if (!o.linkPress && o.selection.clear()) o.redrawSelectionUI();
	take(o, loop);
	return true;
}

export function blockLassoUp(o: InkOverlayPlugin, contact: BlockLassoContact, ev?: PointerEvent): void {
	const taken = !ev || ev.type === "pointercancel";
	if (contact.isLoop) {
		const [from] = contact.loop, reach = visualToNote(TAP_MAX_MOVE_PX, o.cssScale) / contact.camera.zoom;
		const tap = !taken && contact.loop.every((p) => Math.hypot(p.x - from!.x, p.y - from!.y) <= reach);
		if (!(tap && o.linkPress && openNoteLink(o, o.linkPress, Keymap.isModEvent(ev)))) {
			if (o.linkPress) o.selection.clear();
			if (!taken && contact.select(o.selection) && !o.selection.isEmpty) tagSelection(o, contact);
		}
		contact.lift();
		o.redrawSelectionUI();
		o.refreshStrip();
		return;
	}
	if (taken && contact.finger) {
		contact.cancel();
		o.redrawSelectionUI();
		return;
	}
	const op = contact.lift();
	if (op) o.dispatchInk(op);
	o.redrawSelectionUI();
}

function tagSelection(o: InkOverlayPlugin, contact: BlockLassoContact): void {
	tagBlock(o, contact.pageId, contact.hit, contact.offset, contact.corner);
}

function tagBlock(o: InkOverlayPlugin, pageId: string, hit: BlockHit, offset: { x: number; y: number }, corner: { left: number; top: number }): void {
	o.blockSelectionTag?.unwatch();
	const tag: BlockSelectionTag = { pageId, hit: followBlockContact(hit), revision: o.selection.revision, offset, corner, unwatch: () => {} };
	tag.unwatch = drawBlockChanges(pageId, (page) => blockChanged(o, tag, page));
	o.blockSelectionTag = tag;
}

function blockChanged(o: InkOverlayPlugin, tag: BlockSelectionTag, page: PageData): void {
	if (blockSelection(o) !== tag) {
		tag.unwatch();
		return;
	}
	if (o.blockContact instanceof BlockLassoContact && o.blockContact.pageId === tag.pageId) return;
	const have = new Set(page.strokes.map((s) => s.id));
	if (!o.selection.strokeIds.every((id) => have.has(id))) {
		o.selection.prune(have, new Set(), new Set());
		if (o.selection.isEmpty) blockSelection(o);
		else tag.revision = o.selection.revision;
		o.refreshStrip();
	}
	o.redrawSelectionUI();
}

export function blockLassoChrome(
	o: InkOverlayPlugin
): { cam: CameraState; loop: ReadonlyArray<{ x: number; y: number }> | null; box: BlockBox | null; step?: TransformParams } | null {
	const c = o.blockContact;
	if (c instanceof BlockLassoContact) {
		const at = c.hit.wrap.isConnected ? cornerNow(o, c.hit) : null, cam = at ? blockOverlayCamera(at, c.camera.zoom) : c.camera;
		if (c.isLoop) return { cam, loop: c.loop, box: null };
		const frame = blockSelection(o) ? c.frame : null;
		return frame ? { cam, loop: null, box: frame.box, step: frame.step } : null;
	}
	const tag = blockSelection(o);
	const hit = tag ? selectedHit(o, tag) : null;
	const zoom = hit?.layout()?.cam.zoom;
	if (!tag || !hit || zoom === undefined || !(zoom > 0)) return null;
	const box = selectedBox(o, tag.pageId, hit);
	const corner = box ? cornerNow(o, hit) : null;
	return box && corner ? { cam: blockOverlayCamera(corner, zoom), loop: null, box } : null;
}

function liftBlockMove(o: InkOverlayPlugin): void {
	const c = o.blockContact;
	if (!(c instanceof BlockLassoContact) || c.isLoop) return;
	o.blockContact = null;
	o.router?.refreshRect();
	const moved = c.lift();
	if (moved) o.dispatchInk(moved);
}

export function recolourBlockSelection(o: InkOverlayPlugin, ids: readonly string[], tool: InkTool, hex: string): boolean | null {
	const tag = blockSelection(o);
	if (!tag) return null;
	liftBlockMove(o);
	const hit = selectedHit(o, tag);
	const page = shownPage(tag.pageId, hit);
	if (!page) return false;
	const edits = recolourEdits(page.strokes, ids, tool, hex, () => false);
	if (edits.strokeIds.length === 0) return false;
	const layout = hit?.layout();
	const rows = layout && hit?.pen ? blockRowUnits(layout, hit.pen) : undefined;
	const saved = changeBlockStrokes(tag.pageId, (list) => blockRecolourInto(list, edits.strokeIds, edits.before, edits.after), page, rows, undefined, tag.hit.sourcePath);
	if (!saved) return false;
	o.dispatchInk(blockStep({ type: "recolour", path: tag.pageId, pageId: tag.pageId, ...edits }, tag.hit.sourcePath));
	o.redrawSelectionUI();
	o.refreshStrip();
	return true;
}

export function deleteBlockSelection(o: InkOverlayPlugin): DeleteSelectionOutcome | null {
	const tag = blockSelection(o);
	if (!tag) return null;
	liftBlockMove(o);
	const ids = new Set(o.selection.strokeIds);
	const hit = selectedHit(o, tag);
	const page = shownPage(tag.pageId, hit);
	const strokes: InkStroke[] = [];
	const indices: number[] = [];
	(page?.strokes ?? []).forEach((s, i) => {
		if (!ids.has(s.id)) return;
		strokes.push(s);
		indices.push(i);
	});
	const layout = hit?.layout();
	const rows = layout && hit?.pen ? blockRowUnits(layout, hit.pen) : undefined;
	const gone = new Set(strokes.map((s) => s.id));
	const saved = strokes.length > 0 ? changeBlockStrokes(tag.pageId, (list) => list.filter((s) => !gone.has(s.id)), page, rows, undefined, tag.hit.sourcePath) : null;
	if (!saved) {
		console.error("[handwriting] lasso delete in a handwriting block matched no strokes", { pageId: tag.pageId, strokeIds: [...ids] });
		return { kind: "unmatched", count: ids.size };
	}
	o.selection.clear();
	o.redrawSelectionUI();
	o.refreshStrip();
	o.dispatchInk(blockStep({ type: "remove", path: tag.pageId, pageId: tag.pageId, strokes, indices }, tag.hit.sourcePath));
	return { kind: "deleted", count: ids.size };
}

function placed(s: InkStroke, k: number, at: { x: number; y: number }): InkStroke {
	return {
		...s,
		points: s.points.map((p) => ({ ...p, x: at.x + p.x * k, y: at.y + p.y * k })),
		width: s.width * k,
		bbox: { x: at.x + s.bbox.x * k, y: at.y + s.bbox.y * k, width: s.bbox.width * k, height: s.bbox.height * k },
	};
}

function drawnAt(o: InkOverlayPlugin, tag: BlockPlace): { hit: BlockHit; offset: { x: number; y: number }; k: number } | null {
	const hit = selectedHit(o, tag);
	const zoom = hit?.layout()?.cam.zoom;
	const noteZoom = o.camera.snapshot.zoom;
	if (!hit || zoom === undefined || !(zoom > 0) || !(noteZoom > 0)) return null;
	const offset = cornerNow(o, hit);
	return offset && { hit, offset, k: zoom / noteZoom };
}

export function blockSelectionInNote(o: InkOverlayPlugin): { pageId: string; strokes: InkStroke[] } | null {
	const tag = blockSelection(o);
	if (!tag) return null;
	const at = drawnAt(o, tag);
	const page = at ? shownPage(tag.pageId, at.hit) : undefined;
	if (!at || !page) return { pageId: tag.pageId, strokes: [] };
	const ids = new Set(o.selection.strokeIds);
	const corner = o.camera.screenToWorld(at.offset.x, at.offset.y);
	return { pageId: tag.pageId, strokes: page.strokes.filter((s) => ids.has(s.id)).map((s) => placed(s, at.k, corner)) };
}

function insideBlock(strokes: InkStroke[], block: { width: number; height: number } | undefined): InkStroke[] {
	let box = blockStrokesBox(strokes, new Set(strokes.map((s) => s.id)));
	if (!box) return strokes;
	let out = strokes;
	const width = block && Number.isFinite(block.width) && block.width > 0 ? block.width : Infinity;
	const height = block && Number.isFinite(block.height) && block.height > 0 ? block.height : Infinity;
	if (box.width > width) {
		const f = width / box.width;
		const from = box;
		out = out.map((s) => placed(s, f, { x: from.x * (1 - f), y: from.y * (1 - f) }));
		box = { x: from.x, y: from.y, width, height: from.height * f };
	}
	const dx = Math.min(Math.max(box.x, 0), Math.max(0, width - box.width)) - box.x;
	const dy = Math.min(Math.max(box.y, 0), Math.max(0, height - box.height)) - box.y;
	return dx === 0 && dy === 0 ? out : out.map((s) => movedStroke(s, dx, dy));
}

export function pasteIntoBlock(o: InkOverlayPlugin, take: (pageId: string) => InkStroke[]): number | null {
	const place = blockSelection(o) ?? o.penBlock ?? null;
	if (!place) return null;
	liftBlockMove(o);
	const at = drawnAt(o, place);
	const page = at ? shownPage(place.pageId, at.hit) : undefined;
	if (!at || !page || !mayWriteBlock(place.pageId, place.hit.sourcePath)) {
		o.penBlock = null;
		o.blockSelectionTag?.unwatch();
		o.blockSelectionTag = null;
		return null;
	}
	const pasted = take(place.pageId);
	if (pasted.length === 0) return 0;
	const corner = o.camera.screenToWorld(at.offset.x, at.offset.y);
	const strokes = insideBlock(pasted.map((s) => placed(s, 1 / at.k, { x: -corner.x / at.k, y: -corner.y / at.k })), page.blockBox);
	const layout = at.hit.layout();
	const rows = layout && at.hit.pen ? blockRowUnits(layout, at.hit.pen) : undefined;
	if (!changeBlockStrokes(place.pageId, (list) => [...list, ...strokes], page, rows, undefined, place.hit.sourcePath)) return null;
	o.dispatchInk(blockStep({ type: "add", path: place.pageId, pageId: place.pageId, strokes }, place.hit.sourcePath));
	o.selection.selectExactly(strokes.map((s) => s.id));
	const r = at.hit.wrap.getBoundingClientRect();
	tagBlock(o, place.pageId, at.hit, at.offset, { left: r.left, top: r.top });
	o.redrawSelectionUI();
	o.refreshStrip();
	return strokes.length;
}
