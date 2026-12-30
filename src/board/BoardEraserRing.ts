import { ERASER_CURSOR_CLASS, HOVER_GHOST_MS, PEN_HOVER_CLASS } from "../inline/PenCursor";
import type { TipMode } from "../inline/TipMode";
import type { BoardPointer, BoardRing } from "./BoardInkPath";

const CONTACT_CLASS = "handwriting-eraser-cursor";
const HOVER_CLASS = `handwriting-pen-cursor ${ERASER_CURSOR_CLASS}`;
const POINTER_CLASS: Record<BoardPointer, string | null> = { hidden: PEN_HOVER_CLASS, plain: "handwriting-pen-plain", own: null };

export interface BoardRingState {
	tip: TipMode | null;
	mouse: boolean;
	r: number | null;
}

export class BoardEraserRing {
	private el: HTMLElement | null = null;
	private shown = false;
	private hover: "pen" | "mouse" | null = null;
	private seenAt = 0;
	private at: BoardRing | null = null;
	private pointerClass: string | null = null;

	constructor(
		private readonly body: () => HTMLElement | null,
		private readonly now: () => number,
		private readonly frame: () => { classList?: DOMTokenList } = () => ({})
	) {}

	pointer(to: BoardPointer): void {
		const cls = POINTER_CLASS[to];
		if (cls === this.pointerClass) return;
		const { classList } = this.frame();
		if (this.pointerClass) classList?.remove(this.pointerClass);
		if (cls) classList?.add(cls);
		this.pointerClass = cls;
	}

	place(ring: BoardRing | null): void {
		if (!this.draw(ring)) return;
		this.seenAt = this.now();
	}

	private draw(ring: BoardRing | null): boolean {
		if (!ring || !(ring.r > 0)) {
			this.hide();
			return false;
		}
		const el = this.element();
		if (!el) return false;
		const cls = ring.look?.cls ?? (ring.hover ? HOVER_CLASS : CONTACT_CLASS);
		if (el.className !== cls) el.className = cls;
		el.setCssStyles({
			display: "block",
			width: `${ring.r * 2}px`,
			height: `${ring.r * 2}px`,
			transform: `translate(${ring.x - ring.r}px, ${ring.y - ring.r}px)`,
			backgroundColor: ring.look?.color ?? "",
			opacity: ring.look?.opacity ?? "",
		});
		this.shown = true;
		this.hover = ring.hover;
		this.at = ring;
		return true;
	}

	hide(): void {
		this.hover = null;
		this.at = null;
		if (!this.shown) return;
		this.shown = false;
		this.el?.setCssStyles({ display: "none" });
	}

	hideHover(): void {
		if (this.hover) this.hide();
	}

	check(moved: boolean, read: () => BoardRingState): void {
		const at = this.at;
		if (!this.shown || !at) return;
		const state = read();
		const hover = this.hover;
		if (hover && (moved || state.tip !== at.tip || (hover === "mouse" && !state.mouse) || (hover === "pen" && this.now() - this.seenAt >= HOVER_GHOST_MS))) {
			this.hide();
			return;
		}
		if (at.tip !== "eraser") return;
		if (state.r === null) this.hide();
		else if (state.r !== at.r) this.draw({ ...at, r: state.r });
	}

	drop(): void {
		this.pointer("own");
		this.removeMark();
	}

	private removeMark(): void {
		this.hide();
		this.el?.remove();
		this.el = null;
	}

	private element(): HTMLElement | null {
		const body = this.body();
		if (!body) {
			this.removeMark();
			return null;
		}
		if (this.el?.parentElement === body) return this.el;
		this.el?.remove();
		const el = body.createDiv();
		el.setAttribute("aria-hidden", "true");
		el.setCssStyles({ position: "fixed", zIndex: "10000" });
		this.el = el;
		return el;
	}
}
