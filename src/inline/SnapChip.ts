import { tl } from "../i18n/tl";
export const SNAP_CHIP_CLASS = "handwriting-snap-chip";

export const SNAP_CHIP_LABEL = tl("Snap");

export const SNAP_CHIP_MS = 2000;

export const SNAP_CHIP_OFFSET = 14;

export const SNAP_CHIP_W = 56;
export const SNAP_CHIP_H = 26;

export interface ChipEvent {
	target?: unknown;
	stopPropagation?(): void;
	preventDefault?(): void;
}

export interface ChipParent {
	createDiv(opts: { cls: string; text?: string }): ChipEl;
}

export interface ChipEl {
	setCssStyles(styles: Record<string, string>): void;
	setAttribute(name: string, value: string): void;
	addEventListener(type: string, fn: (ev: ChipEvent) => void): void;
	contains(node: unknown): boolean;
	remove(): void;
}

export interface ChipTarget {
	addEventListener(type: string, fn: (ev: ChipEvent) => void, options?: unknown): void;
	removeEventListener(type: string, fn: (ev: ChipEvent) => void, options?: unknown): void;
}

export interface ChipClock {
	setTimeout(fn: () => void, ms: number): number;
	clearTimeout(id: number): void;
}

export interface SnapChipDeps {
	parent: ChipParent;
	guardRoot: ChipTarget;
	scroller: ChipTarget;
	keyRoot: ChipTarget;
	pane: { left?: number; top?: number; width: number; height: number };
	clock: ChipClock;
}

export function snapChipOrigin(
	x: number,
	y: number,
	pane: { left?: number; top?: number; width: number; height: number }
): { left: number; top: number } {
	const left0 = pane.left ?? 0, top0 = pane.top ?? 0;
	const fits = y + SNAP_CHIP_OFFSET + SNAP_CHIP_H <= top0 + pane.height ||
		x + SNAP_CHIP_OFFSET + SNAP_CHIP_W <= left0 + pane.width;
	return {
		left: Math.max(left0, Math.min(x + SNAP_CHIP_OFFSET, left0 + pane.width - SNAP_CHIP_W)),
		top: Math.max(top0, fits
			? Math.min(y + SNAP_CHIP_OFFSET, top0 + pane.height - SNAP_CHIP_H)
			: y - SNAP_CHIP_OFFSET - SNAP_CHIP_H),
	};
}

export class SnapChip {
	private el: ChipEl | null = null;
	private timer: number | null = null;
	private clock: ChipClock | null = null;
	private undo: Array<() => void> = [];

	get showing(): boolean {
		return this.el !== null;
	}

	offer(deps: SnapChipDeps, x: number, y: number, take: () => void): void {
		this.dismiss();
		const el = deps.parent.createDiv({ cls: SNAP_CHIP_CLASS, text: SNAP_CHIP_LABEL });
		const at = snapChipOrigin(x, y, deps.pane);
		el.setCssStyles({
			position: "absolute",
			left: `${at.left}px`,
			top: `${at.top}px`,
			pointerEvents: "auto",
		});
		el.setAttribute("tabindex", "-1");
		el.setAttribute("role", "button");
		el.setAttribute("aria-label", SNAP_CHIP_LABEL);
		this.el = el;
		this.clock = deps.clock;

		el.addEventListener("mousedown", (ev) => ev.preventDefault?.());
		el.addEventListener("click", () => {
			if (this.el !== el) return;
			try {
				take();
			} finally {
				this.dismiss();
			}
		});

		const onDown = (ev: ChipEvent): void => {
			if (this.el?.contains(ev.target ?? null)) {
				ev.stopPropagation?.();
				return;
			}
			this.dismiss();
		};
		const onAway = (): void => this.dismiss();
		this.listen(deps.guardRoot, "pointerdown", onDown, true);
		this.listen(deps.keyRoot, "keydown", onAway, true);
		this.listen(deps.scroller, "scroll", onAway, { passive: true });

		this.timer = deps.clock.setTimeout(() => {
			this.timer = null;
			this.dismiss();
		}, SNAP_CHIP_MS);
	}

	dismiss(): void {
		if (this.timer !== null) {
			this.clock?.clearTimeout(this.timer);
			this.timer = null;
		}
		this.clock = null;
		for (const off of this.undo) off();
		this.undo = [];
		this.el?.remove();
		this.el = null;
	}

	private listen(
		target: ChipTarget,
		type: string,
		fn: (ev: ChipEvent) => void,
		options: unknown
	): void {
		target.addEventListener(type, fn, options);
		this.undo.push(() => target.removeEventListener(type, fn, options));
	}
}
