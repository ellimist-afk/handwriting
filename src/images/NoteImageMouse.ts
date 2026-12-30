import { EditorSelection, Transaction } from "@codemirror/state";
import { Platform } from "obsidian";
import { TAP_MAX_MOVE_PX, type PenSample } from "../input/PointerRouter";
import { focusClaimedPenEditor } from "../inline/InlineFocus";
import type { InkOverlayPlugin } from "../inline/InkOverlay";
import type { InlineInkStore } from "../inline/InlineInkStore";
import { visualToNote } from "../inline/ZoomScale";
import { isBehind } from "./NoteImage";
import { noteWriting } from "./NoteImageInput";
import { frontAt, pageImages, pickImage } from "./NoteImageSelection";

type Grip = "box" | "handle" | "button";

export function pressImage(o: InkOverlayPlugin, ink: InlineInkStore, e: MouseEvent, take = true): boolean {
	const grip = gripUnder(o, ink, e);
	if (!grip && !pickImage(o, ink, e, take)) return false;
	if (!take) return true;
	noteWriting(o.container);
	if (grip) e.preventDefault();
	const doc = o.container?.ownerDocument, win = doc?.defaultView, path = o.filePath(), options = { capture: true };
	holdImage(o, ink, e, grip);
	let unmark = !grip || grip === "box";
	const lift = (ev: Event) => {
		if (ev.type === "mouseup" && (ev as MouseEvent).button !== 0) return;
		if (ev.type === "blur" && ev.target !== win) return;
		if (ev.type === "mouseup" || ev.type === "pointerdown") {
			doc?.removeEventListener("mouseup", lift, options);
			doc?.removeEventListener("pointerdown", lift, options);
			doc?.removeEventListener("pointercancel", lift, options);
			win?.removeEventListener("blur", lift, options);
		}
		if (o.destroyed) return;
		if (ev.type === "mouseup") focusClaimedPenEditor(o.view, Platform.isMobileApp);
		if (unmark && o.filePath() === path) unmarkText(o);
		unmark = false;
	};
	doc?.addEventListener("mouseup", lift, options);
	doc?.addEventListener("pointerdown", lift, options);
	doc?.addEventListener("pointercancel", lift, options);
	win?.addEventListener("blur", lift, options);
	return true;
}

function unmarkText(o: InkOverlayPlugin): void {
	const { main, ranges } = o.view.state.selection;
	if (main.empty && !ranges?.some((r) => !r.empty)) return;
	const text = o.view.contentDOM, keys = text.ownerDocument.activeElement;
	if (keys !== text && text.contains(keys)) return;
	o.view.dispatch({ selection: EditorSelection.cursor(main.head), annotations: Transaction.addToHistory.of(false) });
}

function sampleOf(o: InkOverlayPlugin, e: MouseEvent): PenSample {
	const r = o.container!.getBoundingClientRect();
	return {
		x: visualToNote(e.clientX - r.left - o.inkInputPanX(), o.cssScale),
		y: visualToNote(e.clientY - r.top - o.inkInputPanY(), o.cssScale),
		timestamp: e.timeStamp, pressure: 0.5, tiltX: 0, tiltY: 0,
	};
}

function gripUnder(o: InkOverlayPlugin, ink: InlineInkStore, e: MouseEvent): Grip | null {
	if (!o.selection?.imageIds?.length || !o.container?.ownerDocument?.defaultView || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return null;
	const s = sampleOf(o, e), at = o.camera.screenToWorld(s.x, s.y), hit = o.selectionContactAt(at, "mouse");
	if (hit === "button" || hit === "handle") return hit;
	if (hit !== "box") return null;
	const image = frontAt(pageImages(o, ink), at);
	return image && !isBehind(image) && o.selection.hasImage(image.id) ? "box" : null;
}

function holdImage(o: InkOverlayPlugin, ink: InlineInkStore, e: MouseEvent, grip: Grip | null): void {
	const root = o.container!, doc = root.ownerDocument, win = doc?.defaultView;
	if (!win) return;
	const path = o.filePath(), options = { capture: true }, picked = o.selection.imageIds[0]!;
	const start = sampleOf(o, e), at = o.camera.screenToWorld(start.x, start.y);
	let behind: { x: number; y: number } | null = null;
	const live = () => !o.destroyed && o.container === root && o.filePath() === path;
	const take = (from: PenSample, by: { x: number; y: number }) => {
		o.lassoDown(from, "mouse");
		behind = by;
		quietClick(doc);
	};
	const pull = (ev: MouseEvent) => {
		const x = ev.clientX - e.clientX, y = ev.clientY - e.clientY, far = Math.hypot(x, y);
		const image = far > TAP_MAX_MOVE_PX && o.selection.hasImage(picked) ? pageImages(o, ink).find((i) => i.id === picked) : undefined;
		if (!image) return;
		const grab = [at, { x: image.x + image.width / 2, y: image.y + image.height / 2 }].find((p) => o.selectionContactAt(p, "mouse") === "box");
		if (!grab) return;
		const pressed = o.camera.worldToScreen(at.x, at.y), from = o.camera.worldToScreen(grab.x, grab.y), slack = TAP_MAX_MOVE_PX / far;
		take({ ...start, ...from }, { x: pressed.x - from.x + visualToNote(x * slack, o.cssScale), y: pressed.y - from.y + visualToNote(y * slack, o.cssScale) });
	};
	const follow = (ev: MouseEvent) => {
		if (!behind) pull(ev);
		if (!behind) return;
		const s = sampleOf(o, ev);
		o.lassoMove([{ ...s, x: s.x - behind.x, y: s.y - behind.y }], ev.shiftKey);
	};
	const move = (ev: MouseEvent) => {
		if (!live()) { end(); return; }
		ev.preventDefault();
		follow(ev);
	};
	const end = (ev?: MouseEvent) => {
		doc.removeEventListener("mousemove", move, options);
		doc.removeEventListener("mouseup", up, options);
		doc.removeEventListener("pointercancel", cancel, options);
		win.removeEventListener("blur", cancel, options);
		if (!live()) return;
		if (ev) follow(ev);
		if (!behind) return;
		o.hideLassoCursor();
		o.lassoUp(!ev);
		o.updateExtent(true);
	};
	const up = (ev: MouseEvent) => { if (ev.button === 0) end(ev); };
	const cancel = (ev: Event) => { if (ev.type !== "blur" || ev.target === win || ev.target === o.view.contentDOM) end(); };
	doc.addEventListener("mousemove", move, options);
	doc.addEventListener("mouseup", up, options);
	doc.addEventListener("pointercancel", cancel, options);
	win.addEventListener("blur", cancel, options);
	if (grip) take(start, { x: 0, y: 0 });
}

function quietClick(doc: Document): void {
	const options = { capture: true };
	const clear = () => {
		doc.removeEventListener("click", click, options);
		doc.removeEventListener("pointerdown", clear, options);
	};
	const click = (ev: MouseEvent) => {
		clear();
		if (ev.detail && ev.button === 0) {
			ev.preventDefault();
			ev.stopImmediatePropagation();
		}
	};
	doc.addEventListener("click", click, options);
	doc.addEventListener("pointerdown", clear, options);
}
