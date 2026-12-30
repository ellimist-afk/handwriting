import { instances } from "../inline/InkOverlayRegistry";
import type { NoteScaleAt } from "./TraceNoteScale";

export function noteScaleZoom(): { scale: number; cssScale: number; fontZoom: number; scaleX: number; scaleY: number; cameraZoom: number }[] {
	return [...instances].map((p) => ({
		scale: p.scale,
		cssScale: p.cssScale,
		fontZoom: p.fontZoom,
		scaleX: p.view.scaleX,
		scaleY: p.view.scaleY,
		cameraZoom: p.camera.zoom,
	}));
}

export function noteScaleAtTarget(target: EventTarget | null): NoteScaleAt | null {
	if (!target) return null;
	for (const p of instances) if (p.view.dom.contains(target as Node)) return { scale: p.scale, zoom: p.camera.zoom };
	return null;
}
