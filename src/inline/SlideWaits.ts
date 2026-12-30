import type { InkOverlayPlugin } from "./InkOverlay";
import { canGrow, rowHeld } from "./PageUnderPen";

const SLIDE_WAITS_MS = 3000;
interface Wait { readonly path: string | null; readonly win: Window; timer: number; readonly off: () => void }
const waits = new WeakMap<InkOverlayPlugin, Wait>();
const over = new WeakMap<InkOverlayPlugin, number>(), SLIDES_MS = 600;

export const slideWaits = (o: InkOverlayPlugin): boolean => waits.has(o);

export function slideWaitOver(o: InkOverlayPlugin): void {
	const wait = waits.get(o);
	if (!wait) return;
	waits.delete(o);
	over.set(o, performance.now());
	wait.win.clearTimeout(wait.timer);
	wait.off();
}

export function slideNow(o: InkOverlayPlugin): boolean {
	const wait = waits.get(o);
	if (!wait || o.router?.isStroking) return false;
	slideWaitOver(o);
	return !o.retiring && !!o.container && wait.path === o.lastPath && o.view.scrollDOM.clientWidth > 0 && o.resumeStrandedPan();
}

function begin(o: InkOverlayPlugin, wait: Wait): void {
	const { win } = wait;
	win.clearTimeout(wait.timer);
	wait.timer = win.setTimeout(() => {
		const router = o.router;
		if (waits.get(o) !== wait) return;
		if (o.retiring) slideWaitOver(o);
		else if (router && (router.isStroking || router.hasActiveNavigation || router.touchPos.size > 0 || router.swallowedTouches.size > 0)) begin(o, wait);
		else slideNow(o);
	}, SLIDE_WAITS_MS);
}

const stands = (o: InkOverlayPlugin, wait: Wait): boolean => wait.path === o.lastPath && wait.win === o.winRef;

export function slideWillWait(o: InkOverlayPlugin): void {
	const had = waits.get(o), zoom = o.panAnchorHold, late = performance.now() - (over.get(o) ?? -Infinity) < SLIDES_MS;
	if (had && stands(o, had)) return;
	slideWaitOver(o);
	if (!late && !canGrow(o) && !rowHeld(o) && !(zoom && zoom.toScale !== zoom.fromScale)) return;
	const win = o.winRef, pane = o.view.scrollDOM;
	const wheel = (e: Event): void => { if (e.composedPath().includes(pane)) slideNow(o); };
	const press = (e: MouseEvent): void => {
		const way = e.composedPath();
		if ([o.mobileTools?.el, o.mobileTools?.pill, o.noteZoomControls?.element].some(own => own && way.includes(own))) begin(o, wait);
		else if (!way.includes(pane) && (e.type === "click" || (e as PointerEvent).pointerType !== "touch")) slideNow(o);
	};
	const key = (e: KeyboardEvent): void => { if (!["Shift", "Control", "Alt", "Meta"].includes(e.key)) slideNow(o); };
	win.addEventListener("wheel", wheel, { capture: true, passive: true });
	win.addEventListener("pointerdown", press, true);
	win.addEventListener("click", press, true);
	win.addEventListener("keydown", key, true);
	const wait: Wait = {
		path: o.lastPath, win, timer: 0,
		off: () => {
			win.removeEventListener("wheel", wheel, true);
			win.removeEventListener("pointerdown", press, true);
			win.removeEventListener("click", press, true);
			win.removeEventListener("keydown", key, true);
		},
	};
	waits.set(o, wait);
	begin(o, wait);
}

export function slideHeldBack(o: InkOverlayPlugin): boolean {
	const wait = waits.get(o);
	if (!wait) return false;
	if (!stands(o, wait)) { slideWaitOver(o); return false; }
	begin(o, wait);
	return true;
}
