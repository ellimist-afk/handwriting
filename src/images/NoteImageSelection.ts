import type { ImageData } from "../model/PageData";
import type { BBox } from "../ink/Stroke";
import { pointInPolygon, pointInBBox } from "../objects/Selection";
import type { InkOverlayPlugin } from "../inline/InkOverlay";
import type { InlineInkStore } from "../inline/InlineInkStore";
import { visualToNote } from "../inline/ZoomScale";
import { shownImages } from "./NoteImageFollow";
import { isBehind, orderedImages } from "./NoteImage";

type Point = { x: number; y: number };

export function pageImages(view: InkOverlayPlugin, ink: InlineInkStore) {
	if (!ink.byPath?.size) return [];
	const path = view.filePath?.();
	if (!path) return [];
	const images = ink.images(path);
	if (!images.length) return images;
	const list = ink.attachments(path), follow = view.lineAnchors?.follow;
	if (list.length) follow?.setList(list);
	return shownImages(images, list, follow);
}

export function frontAt(images: readonly ImageData[], p: Point) {
	return orderedImages(images.filter(i => pointInBBox(p.x, p.y, i))).at(-1);
}

export function imageContact(view: InkOverlayPlugin, ink: InlineInkStore, p: Point): boolean {
	const images = pageImages(view, ink).filter(i => !isBehind(i));
	return images.length > 0 && !!frontAt(images, view.camera.screenToWorld(p.x, p.y));
}

export function pickImage(view: InkOverlayPlugin, ink: InlineInkStore, e: MouseEvent, take = true): boolean {
	if (e.button !== 0 || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || !view.container) return false;
	const images = pageImages(view, ink);
	if (!images.length) return false;
	const rect = view.container.getBoundingClientRect();
	const p = view.camera.screenToWorld(
		visualToNote(e.clientX - rect.left - view.inkInputPanX(), view.cssScale),
		visualToNote(e.clientY - rect.top - view.inkInputPanY(), view.cssScale)
	);
	const image = frontAt(images.filter(i => !isBehind(i)), p);
	if (!image) return false;
	if (!take) return true;
	e.preventDefault();
	const doc = view.container.ownerDocument;
	if (doc && e.target) {
		const capture = { capture: true, once: true };
		const stop = () => {
			doc.removeEventListener("click", click, capture);
			doc.removeEventListener("pointerdown", stop, capture);
			doc.removeEventListener("pointercancel", stop, capture);
		};
		const click = (ev: MouseEvent) => {
			stop();
			if (!ev.detail || ev.button !== 0 || !ev.composedPath().includes(e.target!)) return;
			ev.preventDefault();
			ev.stopImmediatePropagation();
		};
		doc.addEventListener("click", click, capture);
		doc.addEventListener("pointerdown", stop, capture);
		doc.addEventListener("pointercancel", stop, capture);
	}
	view.selection.selectExactly([], [image.id]);
	view.redrawSelectionUI();
	view.refreshStrip();
	return true;
}

export function enclosesImage(loop: readonly Point[], b: BBox): boolean {
	if (loop.length < 3 || !pointInPolygon(b.x + b.width / 2, b.y + b.height / 2, loop)) return false;
	let prev = loop[loop.length - 1]!;
	for (const p of loop) {
		let lo = 0, hi = 1;
		for (const key of ["x","y"] as const) {
			const start = b[key], end = start + (key === "x" ? b.width : b.height);
			const d = p[key] - prev[key];
			if (d === 0) {
				if (prev[key] <= start || prev[key] >= end) hi = 0;
			} else {
				const a = (start - prev[key]) / d, z = (end - prev[key]) / d;
				lo = Math.max(lo, Math.min(a,z));
				hi = Math.min(hi, Math.max(a,z));
			}
		}
		if (lo < hi) return false;
		prev = p;
	}
	return true;
}

export function cornerBox(box: BBox, images: number): BBox & { cornersOnly?: boolean } {
	return images ? { ...box, cornersOnly: true } : box;
}
