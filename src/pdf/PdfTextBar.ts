import { tl } from "../i18n/tl";
import type { TextRect } from "./PdfTextLines";

export const TEXT_BAR_GAP = 8;
export const TEXT_BAR_RECHECK_MS = 300;
export const TEXT_BAR_TOUCH_SETTLE_MS = 150;
export const TEXT_BAR_CLASS = "handwriting-pdf-text-bar";
export const TEXT_PAGE_SELECTOR = "div.page[data-page-number]";

export type BarSide = "below" | "above";

export interface TextBarPick {
	first: TextRect;
	last: TextRect;
	firstPage: TextRect;
	lastPage: TextRect;
	page: Element | null;
}

export interface TextBarHost {
	readonly root: HTMLElement;
	win(): Window;
	pickLive(): boolean;
	pick(): TextBarPick | null;
	inkTakes(ev: PointerEvent): boolean;
	toolKey(): string;
	copy(): void;
	highlight(): void;
}

export function barPlace(pick: TextBarPick, w: number, h: number, side: BarSide): { left: number; top: number } | null {
	const line = side === "below" ? pick.last : pick.first;
	const page = side === "below" ? pick.lastPage : pick.firstPage;
	const top = side === "below" ? line.bottom + TEXT_BAR_GAP : line.top - TEXT_BAR_GAP - h;
	if (top < page.top || top + h > page.bottom) return null;
	const centred = (line.left + line.right) / 2 - w / 2;
	return { left: Math.max(page.left, Math.min(centred, page.right - w)), top };
}

export function isOurs(el: Element, bar: Element, root: Element): boolean {
	if (bar.contains(el)) return true;
	if (el.contains(root)) return true;
	if (!root.contains(el)) return false;
	if (el.closest(TEXT_PAGE_SELECTOR) !== null) return true;
	return el.querySelector(TEXT_PAGE_SELECTOR) !== null;
}

export class PdfTextBar {
	el: HTMLElement | null = null;
	side: BarSide | null = null;
	pressing = false;
	private pointerType = "";
	private downHere = false;
	private toolAtShow = "";
	private timers: number[] = [];
	private resize: ResizeObserver | null = null;
	private off: Array<() => void> = [];

	constructor(readonly host: TextBarHost) {}

	get shown(): boolean {
		return this.side !== null;
	}

	attach(): () => void {
		const root = this.host.root;
		const doc = root.ownerDocument;
		const win = this.host.win();
		const listen = (target: EventTarget, type: string, fn: (ev: never) => void, capture: boolean): void => {
			if (typeof target?.addEventListener !== "function") return;
			const handler = fn as unknown as EventListener;
			target.addEventListener(type, handler, capture);
			this.off.push(() => target.removeEventListener(type, handler, capture));
		};
		listen(doc, "pointerdown", this.onPointerDown, true);
		listen(doc, "pointerup", this.onPointerUp, true);
		listen(doc, "selectionchange", this.onSelectionChange, false);
		listen(root, "scroll", this.onScroll, true);
		listen(win, "resize", this.onScroll, false);
		return () => this.dispose();
	}

	onPointerDown = (ev: PointerEvent): void => {
		if (this.el?.contains(ev.target as Node | null)) return;
		this.pressing = false;
		this.pointerType = ev.pointerType;
		this.downHere = this.host.root.contains(ev.target as Node | null);
		this.hide();
	};

	onPointerUp = (ev: PointerEvent): void => {
		if (this.el?.contains(ev.target as Node | null)) return;
		this.pointerType = ev.pointerType;
		const here = this.downHere;
		this.downHere = false;
		if (!here || ev.pointerType === "touch") return;
		if (this.host.inkTakes(ev)) {
			this.hide();
			return;
		}
		this.later(0, () => this.show());
	};

	onSelectionChange = (): void => {
		if (this.pressing) return;
		if (!this.host.pickLive()) {
			this.hide();
			return;
		}
		if (this.pointerType !== "touch") return;
		this.clearTimers();
		this.later(TEXT_BAR_TOUCH_SETTLE_MS, () => this.show());
	};

	onScroll = (): void => {
		this.hide();
	};

	show(): void {
		this.clearTimers();
		const pick = this.host.pickLive() ? this.host.pick() : null;
		if (!pick) {
			this.hide();
			return;
		}
		const el = this.ensureEl();
		el.setCssStyles({ display: "flex", visibility: "hidden", left: "0px", top: "0px" });
		this.toolAtShow = this.host.toolKey();
		this.resize?.disconnect();
		this.resize = null;
		if (!this.settle(pick, "below")) return;
		this.watch(pick.page);
		this.later(TEXT_BAR_RECHECK_MS, () => this.recheck());
	}

	recheck(): void {
		if (!this.side) return;
		const pick = this.host.pickLive() ? this.host.pick() : null;
		if (!pick) {
			this.hide();
			return;
		}
		this.settle(pick, this.side);
	}

	hide(): void {
		if (this.side === null && this.timers.length === 0 && this.resize === null) return;
		this.takeDown();
	}

	private takeDown(): void {
		this.clearTimers();
		this.resize?.disconnect();
		this.resize = null;
		this.el?.setCssStyles({ display: "none" });
		this.side = null;
	}

	peelEscape(ev: KeyboardEvent): boolean {
		if (ev.key !== "Escape" || ev.defaultPrevented || !this.shown) return false;
		this.hide();
		ev.preventDefault();
		return true;
	}

	toolMaybeChanged(): void {
		if (this.shown && this.host.toolKey() !== this.toolAtShow) this.hide();
	}

	dispose(): void {
		this.takeDown();
		for (const f of this.off) f();
		this.off = [];
		this.el?.remove();
		this.el = null;
	}

	private settle(pick: TextBarPick, first: BarSide): boolean {
		const el = this.el!;
		const r = el.getBoundingClientRect();
		const other: BarSide = first === "below" ? "above" : "below";
		const spots: Array<[BarSide, { left: number; top: number }]> = [];
		for (const side of [first, other]) {
			const at = barPlace(pick, r.width, r.height, side);
			if (at) spots.push([side, at]);
		}
		if (spots.length === 0) {
			const line = pick.last;
			spots.push(["below", { left: (line.left + line.right) / 2 - r.width / 2, top: line.bottom + TEXT_BAR_GAP }]);
		}
		for (const [side, at] of spots) {
			el.setCssStyles({ display: "flex", visibility: "visible", left: `${at.left}px`, top: `${at.top}px` });
			if (!this.taken()) {
				this.side = side;
				return true;
			}
		}
		this.takeDown();
		return false;
	}

	private taken(): boolean {
		const el = this.el!;
		const doc = this.host.root.ownerDocument;
		const win = this.host.win();
		const r = el.getBoundingClientRect();
		const points: Array<[number, number]> = [
			[(r.left + r.right) / 2, (r.top + r.bottom) / 2],
			[r.left + 1, r.top + 1],
			[r.right - 1, r.top + 1],
			[r.left + 1, r.bottom - 1],
			[r.right - 1, r.bottom - 1],
		];
		return points.some(([x, y]) => {
			if (x < 0 || y < 0 || x >= win.innerWidth || y >= win.innerHeight) return true;
			const hits = doc.elementsFromPoint(x, y);
			return hits.length === 0 || hits.some((hit) => !isOurs(hit, el, this.host.root));
		});
	}

	private watch(page: Element | null): void {
		const RO = (this.host.win() as Window & { ResizeObserver?: typeof ResizeObserver }).ResizeObserver;
		if (!RO || !page) return;
		let initial = true;
		this.resize = new RO(() => {
			if (initial) initial = false;
			else this.hide();
		});
		this.resize.observe(page);
	}

	private later(ms: number, run: () => void): void {
		const win = this.host.win();
		const id = win.setTimeout(() => {
			this.timers = this.timers.filter((t) => t !== id);
			run();
		}, ms);
		this.timers.push(id);
	}

	private clearTimers(): void {
		const win = this.host.win();
		for (const t of this.timers) win.clearTimeout(t);
		this.timers = [];
	}

	private ensureEl(): HTMLElement {
		if (this.el) return this.el;
		const el = this.host.root.ownerDocument.body.createDiv({ cls: TEXT_BAR_CLASS });
		el.setCssStyles({
			position: "fixed",
			display: "none",
			alignItems: "center",
			height: "36px",
			zIndex: "var(--layer-popover)",
			borderRadius: "var(--radius-m)",
			border: "1px solid var(--background-modifier-border)",
			background: "var(--background-primary)",
			boxShadow: "var(--shadow-s)",
			overflow: "hidden",
		});
		this.button(el, tl("Copy"), () => this.host.copy());
		el.createDiv().setCssStyles({ width: "1px", height: "18px", background: "var(--background-modifier-border)" });
		this.button(el, tl("Highlight"), () => this.host.highlight());
		this.el = el;
		return el;
	}

	private button(parent: HTMLElement, label: string, run: () => void): HTMLElement {
		const b = parent.createEl("button", { text: label });
		b.setCssStyles({
			height: "100%",
			padding: "0 14px",
			border: "none",
			borderRadius: "0",
			background: "transparent",
			boxShadow: "none",
			color: "var(--text-normal)",
			fontSize: "var(--font-ui-small)",
		});
		b.addEventListener("pointerdown", (ev) => {
			ev.preventDefault();
			this.pressing = true;
		});
		b.addEventListener("mousedown", (ev) => ev.preventDefault());
		b.addEventListener("click", (ev) => {
			ev.preventDefault();
			try {
				run();
			} finally {
				this.pressing = false;
				this.hide();
			}
		});
		return b;
	}
}
