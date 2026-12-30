import { newId, type ImageData } from "../model/PageData";
import { type InkStroke, settleLineAnchors } from "../ink/Stroke";
import type { LineLayout } from "../inline/LineAnchor";
import { pointInBBox } from "../objects/Selection";
import { attachmentMembership, type AttachmentData, type AttachmentRecord, type AttachmentTarget } from "../inline/InkAttachments";
import type { InkOp } from "../inline/InkHistory";
import type { InkOverlayPlugin } from "../inline/InkOverlay";
import type { InlineInkStore } from "../inline/InlineInkStore";
import { orderedImages } from "./NoteImage";
import { frontAt, pageImages } from "./NoteImageSelection";
import { actedOnGroups } from "../inline/InlineInkStorePersist";
import { applyImageChange, bindTieWriter, imageOp, rememberAttach, type ImageChange } from "./NoteImageStore";
import { followRecord, isRide, type TieChange, withoutRiders, packed, stamped, stampTie, still, tie, ties, type Reader } from "./NoteImageFollow";

bindTieWriter(actedOnGroups);

function missingOrder(from: readonly AttachmentData[], to: readonly AttachmentData[]) {
	const kept = new Set(to.map(a => a.id));
	return from.some(a => !kept.has(a.id)) ? from.map(a => a.id) : undefined;
}

export function changedTies(before: readonly AttachmentData[], after: readonly AttachmentData[],
	images?: readonly ImageData[]): TieChange | undefined {
	const was = new Set(before), now = new Set(after);
	const removed = before.filter(t => !now.has(t)), added = after.filter(t => !was.has(t));
	if (!removed.length && !added.length) return;
	const change: TieChange = { before: removed, after: added,
		beforeOrder: missingOrder(before, after), afterOrder: missingOrder(after, before) };
	if (images) {
		const live = new Map(images.map(i => [i.id, i]));
		const owners = new Set<string>();
		for (const t of ties([...removed, ...added])) if (isRide(t) && t.target.image) owners.add(t.target.image);
		change.owners = [...owners].map(id => ({ id, placement: live.get(id) }));
	}
	return change;
}

export function drawWithRides(ink: InlineInkStore, prior: readonly AttachmentData[],
	op: Extract<InkOp, { type: "add" | "replace" }>): InkOp {
	const current = ink.attachments(op.path);
	if (prior === current) return op;
	const ties = changedTies(prior, current, ink.images(op.path));
	if (!ties) return op;
	const inserted = op.type === "add" ? op.strokes : op.inserted;
	const images: ImageChange = { before: [], after: [], ties, restoring: inserted.map(s => s.id) };
	if (op.type === "replace") return { ...op, images };
	const start = ink.strokes(op.path).length - inserted.length;
	return { ...imageOp(op.path, images), inserted, insertedAt: inserted.map((_, i) => start + i) };
}

export function eraseRides(ink: InlineInkStore, path: string, removed: readonly InkStroke[], inserted: readonly InkStroke[]) {
	const list = ink.attachments(path);
	if (!list.length) return {};
	const restoring = inserted.map(s => s.id);
	const before = withoutRiders(list, restoring);
	const after = withoutRiders(list, removed.map(s => s.id));
	const ties = changedTies(before, after, ink.images(path));
	if (!ties) return {};
	ink.setAttachments(path, after, false, true);
	return { images: { before: [], after: [], ties, restoring } };
}

function touches(i: ImageData, s: InkStroke) {
	let p = s.points[0];
	if (!p) return false;
	for (const q of s.points) {
		if (pointInBBox(q.x, q.y, i)) return true;
		let lo = 0, hi = 1;
		for (const k of ["x", "y"] as const) {
			const d = q[k] - p[k], a = i[k] - p[k], b = a + (k === "x" ? i.width : i.height);
			if (d === 0) {
				if (a > 0 || b < 0) hi = -1;
			} else {
				lo = Math.max(lo, Math.min(a / d, b / d));
				hi = Math.min(hi, Math.max(a / d, b / d));
			}
		}
		if (lo <= hi) return true;
		p = q;
	}
	return false;
}

function owner(images: readonly ImageData[], s: InkStroke) {
	const first = s.points[0];
	return first && (frontAt(images, first) ?? orderedImages(images.filter(i => touches(i, s))).at(-1));
}

function joined(i: ImageData, s: InkStroke, dx: number, dy: number) {
	return stamped({ v: 3, id: newId("att"), strokeIds: [s.id], target: { kind: "image", image: i.id },
		ref: { x: i.x - dx, y: i.y - dy } }, { dx, dy });
}

export function automaticRides(o: InkOverlayPlugin, ink: InlineInkStore, path: string, strokes: readonly InkStroke[]) {
	if (!ink.images(path).length) return strokes;
	const images = pageImages(o, ink).filter(i => i.id);
	const list = ink.attachments(path), members = attachmentMembership(list);
	for (const t of ties(list)) if (isRide(t)) for (const id of t.strokeIds) members.set(id, t.id);
	const add: AttachmentData[] = [], loose: InkStroke[] = [];
	const owners = new Set<string>();
	for (const s of strokes) {
		if (members.has(s.id)) continue;
		const i = owner(images, s);
		if (i) {
			owners.add(i.id);
			add.push(joined(i, s, 0, 0));
		} else loose.push(s);
	}
	if (add.length) {
		const atLift = list.map(a => {
			const t = tie(a);
			if (!t || !owners.has(!isRide(t) ? t.image : t.target.image)) return a;
			return stampTie(a, o.lineAnchors.follow.groupOffset(t.id));
		});
		ink.setAttachments(path, atLift.concat(add), true);
		o.lineAnchors.follow.setList(ink.attachments(path));
		o.lineAnchorsMoved(path, false);
		ink.save(path);
	}
	return loose;
}

function eligible(images: readonly ImageData[], s: InkStroke) {
	return images.length === 1 ? images[0] : owner(images, s);
}

export function imageChips(list: readonly AttachmentData[], images: readonly string[], strokes: readonly string[],
	geometry?: { selected: readonly ImageData[]; shown: (id: string) => InkStroke | undefined }) {
	const picked = new Set(strokes), pictures = new Set(images);
	const active = new Map<string, string>();
	let first: string | undefined, anyRide = false;
	for (const t of ties(list)) {
		if (!isRide(t)) {
			if (pictures.has(t.image)) first ??= t.id;
			continue;
		}
		for (const id of t.strokeIds) {
			if (!picked.has(id)) continue;
			anyRide = true;
			if (!t.target.image) continue;
			first ??= t.id;
			active.set(id, t.target.image);
		}
	}
	if (!pictures.size && !anyRide) return;
	const line = attachmentMembership(list);
	const loose = strokes.some(id => {
		if (line.has(id)) return false;
		if (!geometry || !pictures.size) return !active.has(id);
		const s = geometry.shown(id), image = s && eligible(geometry.selected, s);
		return !!image && active.get(id) !== image.id;
	});
	return { attach: true, detach: first !== undefined && !loose, groupIds: first === undefined ? [] : [first] };
}

function pictureUnder(o: InkOverlayPlugin, ink: InlineInkStore, list: readonly AttachmentData[]) {
	const pictures = pageImages(o, ink), taken = new Set<string>();
	for (const t of ties(list)) if (isRide(t) && t.target.image) for (const id of t.strokeIds) taken.add(id);
	let layout: LineLayout | null | undefined;
	return (s: InkStroke) => {
		const shown = taken.has(s.id) ? null : o.lineAnchors.shownOne(s), i = shown && owner(pictures, shown);
		if (!i || !o.selection.hasImage(i.id)) return;
		if (!s.lineAnchor || o.lineAnchors.follow.memberMap.has(s.id)) return i;
		if (layout === undefined) {
			settleLineAnchors();
			layout = o.lineLayout();
		}
		const { line } = s.lineAnchor;
		return layout && line >= 1 && line <= layout.lines && layout.hidden?.(line) ? undefined : i;
	};
}

type Line = { target: AttachmentTarget; ref: { x: number; y: number } };
export function changeTies(o: InkOverlayPlugin, ink: InlineInkStore, path: string, anchors?: Map<string, Line>) {
	const list = ink.attachments(path), follow = o.lineAnchors.follow;
	follow.setList(list);
	const lines = attachmentMembership(list), sig = o.lineAnchors.sig;
	if (anchors && !sig) return false;
	const selected = pageImages(o, ink).filter(i => i.id && o.selection.hasImage(i.id));
	const before = ink.images(path).filter(i => o.selection.hasImage(i.id));
	if (selected.length !== o.selection.imageIds.length) return false;
	const taking = new Map<string, ImageData>();
	const next: AttachmentData[] = [], ids = o.selection.strokeIds;
	let anchored: Set<string> | undefined;
	if (anchors) {
		const under = pictureUnder(o, ink, list);
		for (const s of ink.strokes(path)) {
			if (lines.has(s.id)) continue;
			const i = o.selection.hasStroke(s.id) ? eligible(selected, o.lineAnchors.shownOne(s) ?? s) : under(s);
			if (i) taking.set(s.id, i);
		}
	}
	for (const a of list) {
		const t = tie(a);
		if (!t) { next.push(a); continue; }
		if (!isRide(t)) {
			if (!o.selection.hasImage(t.image)) next.push(a);
			continue;
		}
		const some = t.strokeIds.filter(id => anchors ? taking.has(id) : ids.includes(id) && !!t.target.image);
		const current = o.selection.hasImage(t.target.image) ? follow.groupOffset(t.id) : null;
		if (!some.length) {
			next.push(o.selection.hasImage(t.target.image) ? stamped(t, current ?? t.shown ?? still) : a);
			continue;
		}
		const rest = t.strokeIds.filter(id => !some.includes(id));
		if (rest.length) next.push(stampTie(packed({ ...t, id: newId("att"), strokeIds: rest }), current));
		const d = follow.groupOffset(t.id) ?? t.shown ?? still;
		if (!anchors) {
			if (!d.dx && !d.dy) anchored ??= new Set(ink.strokes(path).filter(s => s.lineAnchor).map(s => s.id));
			const released = d.dx || d.dy ? some : some.filter(id => anchored?.has(id));
			if (released.length) next.push(stamped({ ...t, strokeIds: released, target: { ...t.target, image: "" } }, d));
		}
	}
	const after = selected.map(i => ({ ...i }));
	if (anchors && sig) {
		for (const i of selected) {
			const line = anchors.get(i.id);
			if (!line) return false;
			next.push(packed({ v: 3, id: newId("att"), image: i.id, ...line, layout: {width:sig.width,font:sig.fontPx},
				probe: {id:i.id,x:i.x,y:i.y} }));
		}
		for (const s of ink.strokes(path)) {
			const i = taking.get(s.id);
			if (!i || !s.points.length) continue;
			const shown = o.lineAnchors.shownOne(s)?.points[0] ?? s.points[0]!;
			next.push(joined(i, s, shown.x - s.points[0]!.x, shown.y - s.points[0]!.y));
		}
	}
	const change: ImageChange = { before, after, ties: changedTies(list, next, ink.images(path)) };
	if (!change.ties || !applyImageChange(ink.record(path), change)) return false;
	rememberAttach(change);
	change.ties.before = change.ties.before.map(a => stampTie(a, follow.groupOffset(a.id)));
	follow.setList(ink.attachments(path));
	if (anchors) {
		for (const t of ties(change.ties.after)) {
			if (!isRide(t)) follow.seeded(followRecord(t), o.view.lineBlockAt(t.target.from).top);
		}
		o.requestFollowMeasure();
	}
	o.lineAnchorsMoved(path, false);
	ink.save(path);
	o.dispatchInk(imageOp(path, change));
	o.repaintPath(path);
	o.redrawSelectionUI();
	o.refreshStrip();
	return true;
}

export function lineInstead(o: InkOverlayPlugin, ink: InlineInkStore, path: string, members: InkStroke[], record: AttachmentRecord) {
	const list = ink.attachments(path), ids = new Set(record.strokeIds);
	if (!ties(list).some(t => isRide(t) && t.strokeIds.some(id => ids.has(id)))) return false;
	const next: AttachmentData[] = [];
	for (const a of list) {
		const t = tie(a);
		if (t && isRide(t) && t.strokeIds.some(id => ids.has(id))) {
			const rest = t.strokeIds.filter(id => !ids.has(id));
			if (rest.length) next.push(packed({ ...t, strokeIds: rest }));
		} else if ("opaque" in a || !a.strokeIds.some(id => ids.has(id))) next.push(a);
	}
	const groups = new Map<string, AttachmentRecord>();
	for (const s of members) {
		const p = s.points[0]!, at = o.lineAnchors.shownOf(s).points[0]!;
		const dx = at.x - p.x, dy = at.y - p.y, key = dx + "," + dy;
		const g = groups.get(key);
		if (g) g.strokeIds.push(s.id);
		else groups.set(key, {
			...record, id: newId("att-picture-line"), strokeIds: [s.id],
			ref: { x: record.ref.x - dx, y: record.ref.y - dy }, shown: { dx, dy },
			probe: { id: s.id, x: p.x, y: p.y },
		});
	}
	next.push(...groups.values());
	const change: ImageChange = { before: [], after: [], ties: changedTies(list, next, ink.images(path)) };
	if (!applyImageChange(ink.record(path), change)) return true;
	const follow = o.lineAnchors.follow;
	follow.setList(ink.attachments(path));
	for (const g of groups.values()) follow.seeded(g, o.view.lineBlockAt(g.target.from).top, g.shown);
	o.requestFollowMeasure();
	o.lineAnchorsMoved(path, false);
	ink.save(path);
	o.dispatchInk(imageOp(path, change));
	o.repaintPath(path);
	return true;
}

export function carryRides(list: readonly AttachmentData[], change: ImageChange, selected: readonly string[], reader: Reader) {
	if (!list.length) return;
	const picked = new Set(selected);
	const fromById = new Map(change.before.map(i => [i.id, i]));
	const toById = new Map(change.after.map(i => [i.id, i]));
	const next: AttachmentData[] = [];
	for (const a of list) {
		const t = tie(a);
		if (!t) { next.push(a); continue; }
		const image = !isRide(t) ? t.image : t.target.image;
		const from = image && fromById.get(image);
		if (!from) { next.push(a); continue; }
		const to = toById.get(image);
		if (!isRide(t)) {
			if (to) next.push(stamped({ ...t, probe: { ...t.probe, x: to.x, y: to.y } },
				reader.groupOffset(t.id) ?? t.shown ?? still));
			continue;
		}
		const d = reader.groupOffset(t.id) ?? t.shown ?? still;
		if (!to) {
			next.push(stamped(t, d));
			continue;
		}
		const lifted = t.strokeIds.filter(id => picked.has(id));
		const stays = t.strokeIds.filter(id => !picked.has(id));
		const dx = change.translation?.dx ?? to.x - from.x, dy = change.translation?.dy ?? to.y - from.y;
		if (stays.length) next.push(stamped({ ...t, strokeIds: stays }, { dx: d.dx + dx, dy: d.dy + dy }));
		if (lifted.length) next.push(stamped({ ...t, id: stays.length ? newId("att") : t.id, strokeIds: lifted,
			ref: { x: t.ref.x + dx, y: t.ref.y + dy } }, d));
	}
	change.ties = changedTies(list, next);
}