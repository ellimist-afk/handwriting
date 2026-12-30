import "./regularNoteZoomPage";
import * as zoomBarModule from "../../src/inline/NoteZoomControlsMode";
import { overlayForPath } from "../../src/inline/InkOverlay";

const PATH = "scroll-anchor-tear.md";
const POINTER = 7341;
let held: { el: Element; x: number; y: number } | null = null;

function overlay(): any {
	const o = overlayForPath(PATH) as any;
	if (!o) throw new Error("no overlay mounted at " + PATH);
	return o;
}

function pen(el: Element, type: string, x: number, y: number, buttons: number): boolean {
	return el.dispatchEvent(new PointerEvent(type, {
		pointerId: POINTER, pointerType: "pen", isPrimary: true, bubbles: true, cancelable: true,
		clientX: x, clientY: y, buttons, pressure: buttons ? 0.5 : 0,
	}));
}

(window as any).regularZoomBar = {
	setRegularRow(mode: "auto" | "show" | "hide"): boolean {
		const set = (zoomBarModule as any).setRegularNoteZoomBarMode;
		if (typeof set !== "function") return false;
		set(mode);
		return true;
	},
	setCanvasRow(mode: "auto" | "show" | "hide"): boolean {
		zoomBarModule.setNoteZoomControlsMode(mode);
		return true;
	},
	bar(): { hidden: boolean; inking: boolean; display: string; opacity: number; events: string; box: { x: number; y: number; w: number; h: number } } | null {
		const o = overlay();
		if (!o.noteZoomControls) o.ensurePenTools();
		const el = o.noteZoomControls?.element as HTMLElement | undefined;
		if (!el) return null;
		const cs = getComputedStyle(el), r = el.getBoundingClientRect();
		return { hidden: el.classList.contains("is-hidden"), inking: el.classList.contains("is-inking"), display: cs.display,
			opacity: Number(cs.opacity), events: cs.pointerEvents, box: { x: r.left, y: r.top, w: r.width, h: r.height } };
	},
	penDown(fx = 0.35, fy = 0.5): { claimed: boolean; building: boolean } {
		if (held) throw new Error("the pen is already down");
		const s = overlay().view.scrollDOM.getBoundingClientRect();
		const x = s.left + s.width * fx, y = s.top + s.height * fy;
		const el = document.elementFromPoint(x, y);
		if (!el) throw new Error("nothing under the pen");
		const claimed = !pen(el, "pointerdown", x, y, 1);
		for (let i = 1; i <= 8; i++) pen(el, "pointermove", x + i * 14, y + (i % 2 ? 6 : -6), 1);
		held = { el, x: x + 112, y };
		return { claimed, building: !!overlay().builder };
	},
	penUp(): void {
		if (!held) throw new Error("the pen is not down");
		pen(held.el, "pointerup", held.x, held.y, 0);
		held = null;
	},
	async wait(ms: number): Promise<void> {
		const end = performance.now() + ms;
		while (performance.now() < end) await new Promise<void>((r) => requestAnimationFrame(() => r()));
	},
};
