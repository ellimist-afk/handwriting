import { Keymap } from "obsidian";
import { onScrollbar } from "../diag/ScrollJumpTrace";
import { pressImage } from "../images/NoteImageMouse";
import { iconAt } from "./AttachDecoration";
import type { InkOverlayPlugin } from "./InkOverlay";
import { inlineInk } from "./InkOverlayRegistry";
import { mouseInkEnabled } from "./MouseInk";
import { noteLinkOf, openNoteLink } from "./NoteLinkTap";
import { penInkEnabled } from "./PenInk";
import { visualToNote } from "./ZoomScale";

const HEARD = ["pointerdown", "mousedown", "click", "auxclick"] as const;

function plainPress(o: InkOverlayPlugin, e: PointerEvent): boolean {
	if (e.pointerType === "pen") return e.button === 0 && !penInkEnabled();
	return e.pointerType === "mouse" && (e.button === 1 || (e.button === 0 && !o.router?.mouseMayStartOrHover(e)));
}

function linkUnder(o: InkOverlayPlugin, e: MouseEvent): string | null {
	const r = o.container?.getBoundingClientRect();
	if (!r) return null;
	const w = o.camera.screenToWorld(visualToNote(e.clientX - r.left - o.inkInputPanX(), o.cssScale), visualToNote(e.clientY - r.top - o.inkInputPanY(), o.cssScale));
	const icon = iconAt(o, w.x, w.y, 0);
	return icon?.noteLink && noteLinkOf(o, icon.id) ? icon.id : null;
}

export function hearChromeMouse(o: InkOverlayPlugin): () => void {
	const scroller = o.view.scrollDOM;
	let pressed: string | null = null;
	let pointer = "";
	const elsewhere = (e: MouseEvent) => (e.target === scroller && onScrollbar(e, scroller)) || !!o.container?.contains(e.target as Node);
	const onPicture = (e: MouseEvent, take: boolean) => pointer === "mouse" && !(mouseInkEnabled() && penInkEnabled()) && !elsewhere(e) && pressImage(o, inlineInk, e, take);
	const hear = (e: MouseEvent) => {
		if (e.type === "pointerdown") {
			pointer = (e as PointerEvent).pointerType;
			pressed = plainPress(o, e as PointerEvent) && !elsewhere(e) ? linkUnder(o, e) : null;
			if (pressed !== null || onPicture(e, false)) e.stopPropagation();
			return;
		}
		const link = pressed;
		if (e.type === "mousedown") {
			if (link === null && !onPicture(e, true)) return;
			o.view.dom.dispatchEvent(new MouseEvent(e.type, e));
		} else {
			pressed = null;
			if (link === null || linkUnder(o, e) !== link) return;
			openNoteLink(o, link, Keymap.isModEvent(e));
		}
		e.preventDefault();
		e.stopPropagation();
	};
	for (const type of HEARD) scroller.addEventListener(type, hear, true);
	return () => {
		for (const type of HEARD) scroller.removeEventListener(type, hear, true);
	};
}
