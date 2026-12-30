import { tl } from "../i18n/tl";
import type { InkOverlayPlugin } from "../inline/InkOverlay";
import type { InlineInkStore } from "../inline/InlineInkStore";
import { visualToNote } from "../inline/ZoomScale";
import { depthBehind, isBehind } from "./NoteImage";
import { frontAt, pageImages } from "./NoteImageSelection";
import { applyImageChange, imageOp, type ImageChange } from "./NoteImageStore";
import { rightClickOf, watchPointer } from "./NotePointer";

export type DepthPick = { ids: string[]; behind: boolean };

export function depthWords(behind: boolean): string {
	return behind ? tl("Send image behind text") : tl("Bring image in front of text");
}

const RIGHT_CLICK_MS = 1000;
export const watchRightClicks = watchPointer;

export function depthAtRightClick(o: InkOverlayPlugin, ink: InlineInkStore): DepthPick | null {
	const click = rightClickOf(o), now = o.winRef?.performance?.now() ?? click?.at ?? 0;
	if (!click || !o.container || now - click.at > RIGHT_CLICK_MS) return null;
	const images = pageImages(o, ink);
	if (!images.length) return null;
	const pane = o.container.getBoundingClientRect();
	const image = frontAt(images, o.camera.screenToWorld(
		visualToNote(click.x - pane.left - o.inkInputPanX(), o.cssScale),
		visualToNote(click.y - pane.top - o.inkInputPanY(), o.cssScale)
	));
	return image ? { ids: [image.id], behind: !isBehind(image) } : null;
}

export function depthOfPicked(o: InkOverlayPlugin, ink: InlineInkStore, behind: boolean): DepthPick | null {
	const picked = o.selection?.imageIds, path = o.filePath?.();
	if (!picked?.length || !path) return null;
	const ids = ink.images(path).filter(i => picked.includes(i.id) && isBehind(i) !== behind).map(i => i.id);
	return ids.length ? { ids, behind } : null;
}

export function setDepth(o: InkOverlayPlugin, ink: InlineInkStore, pick: DepthPick): boolean {
	const path = o.filePath?.();
	if (!path) return false;
	const before = ink.images(path).filter(i => pick.ids.includes(i.id) && isBehind(i) !== pick.behind);
	if (!before.length) return false;
	const change: ImageChange = { before, after: before.map(i => ({ ...i, z: depthBehind(i.z, pick.behind) })) };
	if (!applyImageChange(ink.record(path), change)) return false;
	ink.save(path);
	o.dispatchInk(imageOp(path, change));
	o.scheduleRepaint();
	o.repaintPath(path);
	o.redrawSelectionUI();
	o.refreshStrip();
	return true;
}
