import type { EditorView } from "@codemirror/view";
import { editorInfoField } from "obsidian";
import { instances, overlayForPath } from "../inline/InkOverlayRegistry";
import { noteCameras } from "../inline/NoteCamera";
import type { BlockEmbedHost } from "./BlockEmbedExtension";

export function noteFontZoom(view: EditorView): number {
	const info = view.state.field(editorInfoField, false) as { file?: { path?: string } } | undefined;
	const path = info?.file?.path;
	const z = path ? overlayForPath(path)?.fontZoom : undefined;
	return typeof z === "number" && Number.isFinite(z) && z > 0 ? z : 1;
}

export function noteInfiniteCanvas(view: EditorView): boolean {
	const info = view.state.field(editorInfoField, false) as { file?: { path?: string } } | undefined;
	const path = info?.file?.path;
	return path ? overlayForPath(path)?.canvasMode === true : false;
}

export function notePenDown(state: EditorView["state"]): boolean {
	for (const o of instances) if (o.view.state === state && (o.frame.locked || o.router?.isStroking)) return true;
	return false;
}

export function noteKeptScroll(view: EditorView): number | null {
	const path = view.state.field(editorInfoField, false)?.file?.path;
	return path ? (noteCameras.get(path)?.top ?? null) : null;
}

export function withNoteFontZoom(host: BlockEmbedHost): BlockEmbedHost {
	return { ...host, fontZoom: noteFontZoom, infiniteCanvas: noteInfiniteCanvas, penDown: notePenDown, keptScroll: noteKeptScroll };
}
