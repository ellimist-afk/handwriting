import type { ImageData } from "../model/PageData";
import type { InkOverlayPlugin } from "../inline/InkOverlay";
import type { InlineInkStore } from "../inline/InlineInkStore";
import { transformedBox, type TransformParams } from "../inline/LassoTransform";
import { orderedImages, imageBox, placed, type ImageCamera } from "./NoteImage";
import { carryRides } from "./NoteImageAttach";
import { isRide, shownImages, ties } from "./NoteImageFollow";
import { imageFrame, paintImages } from "./NoteImageLayer";
import { applyImageChange, type ImageChange } from "./NoteImageStore";

export interface ImageGrab {
	identity: symbol;
	before: ImageData[];
	display?: readonly ImageData[];
	rides?: Map<string, { dx: number; dy: number }>;
	readings?: Map<string, { dx: number; dy: number }>;
}

export function grabImages(view: InkOverlayPlugin, ink: InlineInkStore): ImageGrab | undefined {
	const ids = view.selection?.imageIds;
	if (!ids?.length) return;
	const path = view.filePath();
	if (!path) return;
	const before = ink.images(path).filter(i => view.selection.hasImage(i.id)).map(i => ({ ...i }));
	if (before.length !== ids.length) return;
	const list = ink.attachments(path), follow = view.lineAnchors.follow;
	const readings = new Map<string, { dx: number; dy: number }>();
	if (list.length) {
		follow.setList(list);
		for (const t of ties(list)) {
			const owner = !isRide(t) ? t.image : t.target.image;
			if (!owner || !ids.includes(owner)) continue;
			const d = follow.groupOffset(t.id) ?? t.shown;
			if (d) readings.set(t.id, { ...d });
		}
	}
	const display = shownImages(before, list, follow);
	return { identity: ink.captureHistoryIdentity(path), before, display, readings };
}

export function projectImages(grab: ImageGrab, dx: number, dy: number, t?: TransformParams): ImageChange {
	const before = grab.before;
	const after = before.map((i,k) => {
		const at = grab.display?.[k] ?? i;
		const b = t ? transformedBox(at, t) : { ...at, x: at.x + dx, y: at.y + dy };
		const step = placed({ ...i, ...b, x: b.x - at.x, y: b.y - at.y });
		return { ...step, x: i.x + (t ? b.x - at.x : dx), y: i.y + (t ? b.y - at.y : dy) };
	});
	if (!after.every(i => i.width > 0 && i.height > 0)) return { before, after: before };
	return t ? { before, after } : { before, after, translation: { dx, dy } };
}

export function paintPageImages(view: InkOverlayPlugin, ink: InlineInkStore, path: string | null, cam: ImageCamera) {
	if (!path || !ink.images(path).length || !ink.attachments(path).length) return paintImages(view, ink, path, cam);
	const projected = Object.create(ink) as InlineInkStore;
	const list = ink.attachments(path);
	view.lineAnchors.follow.setList(list);
	projected.images = () => [...shownImages(ink.images(path), list, view.lineAnchors.follow)];
	paintImages(view, projected, path, cam);
}

export function previewImages(view: InkOverlayPlugin, ink: InlineInkStore, path: string, cam: ImageCamera, change: ImageChange, grab?: ImageGrab) {
	const list = ink.attachments(path);
	const next = new Map(shownImages(change.after, list, view.lineAnchors?.follow).map(i => [i.id, i]));
	if (grab && list.length) {
		const offsets = new Map<string, { dx: number; dy: number }>();
		for (const t of ties(list)) {
			if (!isRide(t) || !t.target.image) continue;
			const image = next.get(t.target.image);
			const at = (grab.display ?? grab.before).find(i => i.id === t.target.image);
			if (!image || !at) continue;
			const d = grab.readings?.get(t.id) ?? t.shown ?? { dx: 0, dy: 0 };
			offsets.set(t.id, { dx: d.dx + (change.translation?.dx ?? image.x - at.x), dy: d.dy + (change.translation?.dy ?? image.y - at.y) });
		}
		grab.rides = offsets;
		if (offsets.size) view.paintAttached(view.camera.snapshot, true);
	}
	const live = shownImages(ink.images(path), list, view.lineAnchors?.follow).map(i => {
		const shown = next.get(i.id);
		if (!shown) return i;
		const x = shown.x + Math.max(0, shown.width - i.width);
		const y = shown.y + Math.max(0, shown.height - i.height);
		return { ...i, x: Math.min(x, Math.max(cam.x, shown.x)), y: Math.min(y, Math.max(cam.y, shown.y)) };
	});
	const preview = Object.create(ink) as InlineInkStore;
	preview.images = () => live;
	paintImages(view, preview, path, cam);
	if (!view.inkLayer || !change.after.some((i, k) => i.width !== change.before[k]?.width || i.height !== change.before[k]?.height)) return;
	const visible = orderedImages(live).filter(i => {
		const b = imageBox(i, cam);
		return b.x < view.cssWidth && b.y < view.cssHeight && b.x + b.width > 0 && b.y + b.height > 0;
	});
	for (const i of visible) {
		const shown = next.get(i.id), frame = shown && imageFrame(view, i.id);
		if (!shown || !frame) continue;
		const b = imageBox(shown, cam);
		frame.setCssStyles({transform: "translate(" + b.x + "px," + b.y + "px)", width: b.width + "px", height: b.height + "px"});
	}
}

export function putImages(ink: InlineInkStore, path: string, grab: ImageGrab, ids: readonly string[], change: ImageChange, view: InkOverlayPlugin, resize = false): boolean {
	if (ink.pathForHistoryIdentity(grab.identity) !== path || (ids.length && !ink.holdsAll(path, ids))) return false;
	const reader = grab.readings ? { groupOffset: (id: string) => grab.readings!.get(id) ?? null } : view.lineAnchors.follow;
	carryRides(ink.attachments(path), change, resize ? ids : [], reader);
	return applyImageChange(ink.record(path), change);
}
