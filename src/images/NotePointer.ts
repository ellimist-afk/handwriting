import { onScrollbar } from "../diag/ScrollJumpTrace";
import type { InkOverlayPlugin } from "../inline/InkOverlay";
import { PALM_RADIUS_KEYBOARD_PX } from "../inline/StylusTouch";
import { noteToVisual, visualToNote } from "../inline/ZoomScale";

export type Point = { x: number; y: number };
export type PageBox = { left: number; top: number; right: number; bottom: number };

type Pointed = {
	path: string | null; epoch: number; mouse: Point | null; touch: Point | null; down: number | null; pen: Point | null;
	click: (Point & { at: number }) | null;
};
const pointed = new WeakMap<InkOverlayPlugin, Pointed>();

function kept(o: InkOverlayPlugin): Pointed | null {
	const p = pointed.get(o);
	return p && p.path === o.lastPath && p.epoch === o.reloadBindingEpoch ? p : null;
}

function keep(o: InkOverlayPlugin): Pointed {
	const now = kept(o);
	if (now) return now;
	const fresh: Pointed = { path: o.lastPath, epoch: o.reloadBindingEpoch, mouse: null, touch: null, down: null, pen: null, click: null };
	pointed.set(o, fresh);
	return fresh;
}

export function placeAt(o: InkOverlayPlugin, at: Point): Point | null {
	if (!o.container || !o.scaleGeometryValid || o.pinchPreview) return null;
	const pane = o.container.getBoundingClientRect();
	const place = o.camera.screenToWorld(
		visualToNote(at.x - pane.left - o.inkInputPanX(), o.cssScale),
		visualToNote(at.y - pane.top - o.inkInputPanY(), o.cssScale)
	);
	return Number.isFinite(place.x) && Number.isFinite(place.y) ? place : null;
}

export function pointOf(o: InkOverlayPlugin, place: Point): Point | null {
	if (!o.container || !o.scaleGeometryValid || o.pinchPreview) return null;
	const pane = o.container.getBoundingClientRect(), at = o.camera.worldToScreen(place.x, place.y);
	return { x: pane.left + o.inkInputPanX() + noteToVisual(at.x, o.cssScale), y: pane.top + o.inkInputPanY() + noteToVisual(at.y, o.cssScale) };
}

export function shownPage(o: InkOverlayPlugin): PageBox | null {
	if (!o.container) return null;
	o.syncCamera();
	if (!o.scaleGeometryValid || o.pinchPreview) return null;
	const pane = o.visibleBandArea(o.container);
	const x = pane.left - visualToNote(o.inkInputPanX(), o.cssScale), y = pane.top - visualToNote(o.inkInputPanY(), o.cssScale);
	const from = o.camera.screenToWorld(x, y), to = o.camera.screenToWorld(x + pane.width, y + pane.height);
	return to.x > from.x && to.y > from.y ? { left: from.x, top: from.y, right: to.x, bottom: to.y } : null;
}

export type PageDrop = {
	takes(o: InkOverlayPlugin, data: DataTransfer): boolean;
	put(o: InkOverlayPlugin, data: DataTransfer, at: Point): void;
};
let pageDrop: PageDrop | null = null;

export function onPageDrop(does: PageDrop | null): void {
	pageDrop = does;
}

function besideText(o: InkOverlayPlugin, e: DragEvent): boolean {
	const page = o.view.scrollDOM, text = o.view.contentDOM, at = e.target as Element | null;
	if (!at || !page?.contains(at) || text.contains(at)) return false;
	if (at === page) return !onScrollbar(e, page);
	return at.contains(text) || !!at.closest?.(".cm-gutters");
}

function watchDrops(o: InkOverlayPlugin, dom: HTMLElement): () => void {
	let yes = false;
	const over = (e: DragEvent) => {
		const data = e.dataTransfer;
		yes = !e.defaultPrevented && !!data && besideText(o, e) && !!pageDrop?.takes(o, data);
		if (!yes || !data) return;
		e.preventDefault();
		data.dropEffect = "copy";
	};
	const drop = (e: DragEvent) => {
		const mine = yes && !e.defaultPrevented, data = e.dataTransfer;
		yes = false;
		if (!mine) return;
		e.preventDefault();
		if (data) pageDrop?.put(o, data, { x: e.clientX, y: e.clientY });
	};
	dom.addEventListener("dragover", over);
	dom.addEventListener("drop", drop);
	return () => {
		dom.removeEventListener("dragover", over);
		dom.removeEventListener("drop", drop);
	};
}

export function watchPointer(o: InkOverlayPlugin): () => void {
	const dom = o.view?.dom;
	if (!dom || typeof dom.addEventListener !== "function") return () => {};
	const move = (e: PointerEvent) => {
		const memory = keep(o), at = { x: e.clientX, y: e.clientY }, { pen } = memory;
		if (e.pointerType === "pen") memory.pen = at;
		else if (e.pointerType === "mouse" && !(pen && Math.abs(pen.x - at.x) <= 1 && Math.abs(pen.y - at.y) <= 1)) {
			memory.mouse = at;
			memory.pen = null;
		}
	};
	const leave = (e: PointerEvent) => { if (e.pointerType === "mouse") keep(o).mouse = null; };
	const press = (e: PointerEvent) => {
		const page = o.view.scrollDOM;
		if (o.destroyed || !page?.contains(e.target as Node | null) || (e.target === page && onScrollbar(e, page))) return;
		if (e.pointerType === "touch" && (Math.max(e.width, e.height) / 2 >= PALM_RADIUS_KEYBOARD_PX ||
			o.router?.anyGateBlocksNewTouch(performance.now()))) return;
		const at = { x: e.clientX, y: e.clientY }, memory = keep(o);
		memory.mouse = e.pointerType === "mouse" ? at : null;
		memory.pen = e.pointerType === "pen" ? at : null;
		memory.touch = placeAt(o, at) ?? memory.touch;
		memory.down = e.pointerId;
	};
	const lift = (e: PointerEvent) => {
		const memory = kept(o), at = { x: e.clientX, y: e.clientY };
		if (!memory || memory.down !== e.pointerId) return;
		memory.down = null;
		if (memory.pen) memory.pen = at;
		const pane = o.view.scrollDOM.getBoundingClientRect();
		if (at.x >= pane.left && at.x <= pane.right && at.y >= pane.top && at.y <= pane.bottom) memory.touch = placeAt(o, at) ?? memory.touch;
	};
	const click = (e: MouseEvent) => { keep(o).click = { x: e.clientX, y: e.clientY, at: e.timeStamp }; };
	const over = { capture: true, passive: true }, own = { passive: true }, endDrops = watchDrops(o, dom);
	dom.addEventListener("pointermove", move, over);
	dom.addEventListener("pointerdown", press, over);
	dom.addEventListener("pointerup", lift, over);
	dom.addEventListener("contextmenu", click, over);
	dom.addEventListener("pointerenter", move, own);
	dom.addEventListener("pointerleave", leave, own);
	return () => {
		dom.removeEventListener("pointermove", move, over);
		dom.removeEventListener("pointerdown", press, over);
		dom.removeEventListener("pointerup", lift, over);
		dom.removeEventListener("contextmenu", click, over);
		dom.removeEventListener("pointerenter", move);
		dom.removeEventListener("pointerleave", leave);
		endDrops();
		pointed.delete(o);
	};
}

export function rightClickOf(o: InkOverlayPlugin): (Point & { at: number }) | null {
	return kept(o)?.click ?? null;
}

const MENU_MS = 1000;

export function rightClickPlace(o: InkOverlayPlugin): Point | null {
	const click = rightClickOf(o);
	if (!click || (o.winRef?.performance?.now() ?? click.at) - click.at > MENU_MS) return null;
	return shownPage(o) && placeAt(o, click);
}

export function pastePlace(o: InkOverlayPlugin): Point | null {
	const memory = kept(o), shown = memory && shownPage(o);
	if (!memory || !shown) return null;
	const inView = (at: Point | null) => (at && at.x >= shown.left && at.x <= shown.right && at.y >= shown.top && at.y <= shown.bottom ? at : null);
	const { mouse } = memory, page = o.view.scrollDOM;
	const free = !!mouse && page.contains(page.ownerDocument.elementFromPoint(mouse.x, mouse.y));
	return (free ? inView(placeAt(o, mouse)) : null) ?? inView(memory.touch);
}
