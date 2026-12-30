import { installMethods } from "./InstallMethods";
import { canvasNearX, regularPanBounds } from "./InkOverlayPanSettle";
import { diagnosticsEnabled } from "../diag/DiagSwitch";
import { scrollProbeExtent } from "./ScrollProbe";
import { THEME_PLACED_BLOCKS } from "./ContentOrigin";
import { PAN_FIT_SLACK_PX, OVERSCROLL_BOUNCE_MS, OVERSCROLL_BOUNCE_MIN_PX, OVERSCROLL_GIVE_PX, travelledEaseRoom, type InkOverlayPlugin } from "./InkOverlay";
import { slideWaitOver } from "./SlideWaits";

declare module "./InkOverlay" {
	interface InkOverlayPlugin {
		paintedColumnMargin(): number | null;
		appliedColumnMargin(next: number): number;
		restColumnAgainstCurrentGrant(next: number, effective: number, shownPainted?: number | null, book?: boolean): void;
		columnMarginDebtScrollLeft(effective: number, left: number): number;
		columnRestPan(next: number, effective: number): number | null;
		ownLinesPageBoxScrollLeft(next: number, effective: number, left: number): number;
		columnFitsPane(next: number, effective: number, canvas?: boolean): boolean;
		columnRestCentred(_next: number, _effective: number): number | null;
		holdOverscrollGive(x: number, y: number): void;
		releaseOverscrollGive(): void;
		startOverscrollBounce(hold: object, dx: number, dy: number, travelled?: boolean, reaim?: boolean): boolean;
		overscrollBounceReadout(): { active: boolean; x: number; y: number; fromX: number; fromY: number; startedAt: number | null; restX: number; restY: number; floorX: number; floorY: number; bx: number; width: number; rawX: number; cx: number; rawY: number; cy: number };
		notePanBound(fits: boolean, requested: number, accepted: number): void;
	}
}

	function paintedColumnMargin(this: InkOverlayPlugin): number | null {
		const layout = this.viewportLayout;
		if (!layout || layout.columnLocal === null) return null;
		if (layout.ownLines && this.columnHeldSizer && !this.view.dom.classList.contains("handwriting-note-viewport")) return Math.max(0, this.columnMarginLocal(layout)!);
		const el = layout.ownLines ? startMarginCarrier(this.view.contentDOM) : layout.sizerColumn ? this.panSizer() : null;
		const win = el?.ownerDocument?.defaultView;
		if (!el || !win) return null;
		const px = parseFloat(win.getComputedStyle(el).marginLeft);
		return Number.isFinite(px) ? px : null;
	}

	function startMarginCarrier(content: HTMLElement | null | undefined): Element | null {
		let el = content?.firstElementChild ?? null;
		for (let i = 0; el && i < 12; i++, el = el.nextElementSibling) {
			if (typeof el.matches !== "function" || !el.matches(THEME_PLACED_BLOCKS)) return el;
		}
		return null;
	}

	function appliedColumnMargin(this: InkOverlayPlugin, next: number): number {
		const layout = this.viewportLayout, auto = layout?.columnAuto;
		if (!layout || layout.columnLocal === null) return 0;
		const want = Math.max(0, this.columnRestMargin ?? this.columnMarginLocal(layout)!);
		return (layout.sizerColumn || layout.ownLines) && auto
			? Math.max(0, Math.min(Math.max(layout.ownLines ? this.columnGutterReserve ?? 0 : 0, (layout.width / next - auto.fixed - this.scrollbarLocalAt(auto.scrollbar, next) - auto.lineWidth) / 2), want))
			: want;
	}

	function restColumnAgainstCurrentGrant(this: InkOverlayPlugin, next: number, effective: number, shownPainted: number | null = null, book = true): void {
		const layout = this.viewportLayout;
		if (!layout || this.pinchPreview || layout.columnLocal === null) return;
		this.columnRestMargin = !layout.sizerColumn ? null : this.columnRestCentred(next, layout.externalScale * next);
		const host = this.view.dom, value = `${Math.max(0, this.columnRestMargin ?? (layout.sizerColumn || layout.ownLines ? this.columnMarginLocal(layout)! : 0))}px`;
		if (host.style.getPropertyValue("--handwriting-column-margin-left") !== value) {
			host.style.setProperty("--handwriting-column-margin-left", value);
			this.panGuttersMode = null;
		}
		const after = shownPainted === null ? null : this.paintedColumnMargin(), painted = after !== null;
		const settled = painted ? after : this.appliedColumnMargin(next), shown = painted ? shownPainted : this.restingColumnMargin;
		this.restingColumnMargin = settled;
		if (!book || shown === null || settled === shown) return;
		this.columnMarginDebt += (shown - settled) * effective;
	}

	function columnMarginDebtScrollLeft(this: InkOverlayPlugin, effective: number, left: number): number {
		const debt = this.columnMarginDebt;
		if (!debt || !Number.isFinite(left) || !(effective > 0)) return left;
		const scroller = this.view.scrollDOM, want = -debt / effective;
		const room = want > 0 ? Math.max(0, scroller.scrollWidth - scroller.clientWidth - left) : Math.max(0, left);
		const by = want > 0 ? Math.min(room, want) : -Math.min(room, -want);
		if (!Number.isFinite(by) || by === 0) return left;
		this.columnMarginDebt = debt + by * effective;
		return left + by;
	}

	function columnRestPan(this: InkOverlayPlugin, next: number, effective: number): number | null {
		const centred = this.columnRestCentred(next, effective);
		const layout = this.viewportLayout;
		if (centred === null || !layout || layout.columnLocal === null) return null;
		if (layout.ownLines) return 0;
		const rest = (centred - this.appliedColumnMargin(next)) * effective;
		return Number.isFinite(rest) ? rest : null;
	}

	function ownLinesPageBoxScrollLeft(this: InkOverlayPlugin, next: number, effective: number, left: number): number {
		const layout = this.viewportLayout;
		if (!layout || !layout.ownLines || !(effective > 0) || !Number.isFinite(left)) return left;
		const width = this.pageContentWidth() * effective;
		const span = layout.width * layout.externalScale - layout.gutterScreen;
		if (!(width > 0 && width <= span + PAN_FIT_SLACK_PX)) return left;
		const own = Math.max(0, this.appliedColumnMargin(next) * effective);
		const overflow = own + width - span - left * effective;
		if (!Number.isFinite(overflow) || !(overflow > PAN_FIT_SLACK_PX)) return left;
		const scroller = this.view.scrollDOM;
		const room = Math.max(0, scroller.scrollWidth - scroller.clientWidth - left);
		const by = Math.min(room, overflow / effective);
		return by > 0 ? left + by : left;
	}

	function columnFitsPane(this: InkOverlayPlugin, next: number, effective: number, canvas = false): boolean {
		const layout = this.viewportLayout;
		if (!layout || !layout.columnInset || !(next > 0) || !(effective > 0)) return false;
		if (this.canvasMode && !canvas) return false;
		const width = this.pageContentWidth() * effective;
		const span = layout.width * layout.externalScale - layout.gutterScreen;
		return width > 0 && width <= span + PAN_FIT_SLACK_PX;
	}

	function columnRestCentred(this: InkOverlayPlugin, _next: number, _effective: number): number | null {
		return null;
	}

	function holdOverscrollGive(this: InkOverlayPlugin, x: number, y: number): void {
		const offset = this.bounceOffset;
		if (!offset) return;
		if (this.retiring) return;
		if (this.bounceState) this.cancelOverscrollBounce();
		const pan = this.viewportPan, px = pan?.x ?? 0, py = pan?.y ?? 0;
		const give = OVERSCROLL_GIVE_PX * (this.viewportLayout?.externalScale ?? 1);
		const bounds = regularPanBounds(this);
		const standX = px - (this.canvasMode ? Math.min(px, 0) : Math.max(this.boundReadout.floorX, Math.min(px, 0)));
		const standY = py - (this.canvasMode ? Math.min(py, 0) : Math.max(this.boundReadout.floorY, Math.min(py, 0)));
		const reach = canvasNearX(this);
		const gx = bounds ? bounds.x(px + x, give) - px : Number.isFinite(give) ? Math.max(0, Math.min(give + reach, standX + x)) - standX : x;
		const gy = bounds ? bounds.y(py + y, give) - py : Number.isFinite(give) ? Math.max(0, Math.min(give, standY + y)) - standY : y;
		if (offset.x === gx && offset.y === gy) return;
		if (offset.x === 0 && offset.y === 0) this.beginPreviewPaper();
		offset.x = gx;
		offset.y = gy;
		this.writeViewportPan();
	}

	function releaseOverscrollGive(this: InkOverlayPlugin): void {
		const offset = this.bounceOffset;
		if (!offset) return;
		if (this.retiring) return;
		slideWaitOver(this);
		const x = offset.x, y = offset.y;
		offset.x = 0;
		offset.y = 0;
		const pan = this.viewportPan;
		pan.x += x;
		pan.y += y;
		if (regularPanBounds(this)) {
			this.noteCameraMoved();
			if (!this.resumeStrandedPan()) {
				this.endPreviewPaper("bounce-end");
				this.syncCamera();
			}
			return;
		}
		if (this.resumeStrandedPan()) return;
		if (x === 0 && y === 0) {
			if (!this.bounceState && !this.pinchPreview) this.endPreviewPaper("bounce-end");
			return;
		}
		const near = canvasNearX(this);
		const keep = near > 0 ? Math.max(0, Math.min(x, near - (pan.x - x))) : 0;
		pan.x -= x - keep;
		pan.y -= y;
		this.endPreviewPaper("bounce-end");
		this.writeViewportPan();
	}

	function easedDistances(this: InkOverlayPlugin, dx: number, dy: number, travelled: boolean): { x: number; y: number } {
		let room = { x: Infinity, y: Infinity };
		if (travelled && (dx < 0 || dy < 0) && this.cssScale > 0) {
			const s = this.view.scrollDOM;
			room = travelledEaseRoom({ scrollLeft: s.scrollLeft, scrollTop: s.scrollTop, clientWidth: s.clientWidth, clientHeight: s.clientHeight, scrollWidth: this.bandFreeScrollWidth ?? s.scrollWidth, scrollHeight: s.scrollHeight, scale: this.cssScale, pinch: this.pinchScaleNow });
		}
		return {
			x: Math.abs(dx) >= OVERSCROLL_BOUNCE_MIN_PX && !(this.canvasMode && dx < 0 && (!travelled || Math.ceil(-dx / this.cssScale) > room.x)) ? dx : 0,
			y: Math.abs(dy) >= OVERSCROLL_BOUNCE_MIN_PX && !(this.canvasMode && dy < 0 && (!travelled || Math.ceil(-dy / this.cssScale) > room.y)) ? dy : 0,
		};
	}
	function startOverscrollBounce(this: InkOverlayPlugin, hold: object, dx: number, dy: number, travelled = false, reaim = false): boolean {
		const offset = this.bounceOffset;
		if (!offset) return false;
		if (this.bouncedHold === hold) {
			const running = this.bounceState;
			if (!reaim || !running || running.hold !== hold) return false;
			const eased = easedDistances.call(this, dx, dy, travelled);
			if (!this.canvasMode && (this.pinchScaleNow > 1 || ((hold as { fromScale?: number }).fromScale ?? 1) > 1)) {
				const remaining = running.fromX ? offset.x / running.fromX : running.fromY ? offset.y / running.fromY : 0;
				running.fromX = eased.x;
				running.fromY = eased.y;
				offset.x = eased.x * remaining;
				offset.y = eased.y * remaining;
				return true;
			}
			running.fromX = eased.x;
			running.fromY = eased.y;
			running.startedAt = this.winRef.performance.now();
			offset.x = running.fromX; offset.y = running.fromY;
			return true;
		}
		let coverX = Infinity, coverY = Infinity;
		if (travelled && diagnosticsEnabled() && (dx < 0 || dy < 0)) {
			const ink = this.committedCanvas?.getBoundingClientRect?.(), pane = this.view?.scrollDOM?.getBoundingClientRect?.();
			coverX = ink && pane ? Math.max(0, ink.right - pane.right) : 0;
			coverY = ink && pane ? Math.max(0, ink.bottom - pane.bottom) : 0;
		}
		const { x: bx, y: by } = easedDistances.call(this, dx, dy, travelled);
		if (travelled) scrollProbeExtent(`settle ease ${bx === 0 && by === 0 ? "refused" : "eased"} correction ${dx.toFixed(2)},${dy.toFixed(2)} cover ${coverX.toFixed(2)},${coverY.toFixed(2)} pan ${this.viewportPan.x.toFixed(2)},${this.viewportPan.y.toFixed(2)} offset ${offset.x.toFixed(2)},${offset.y.toFixed(2)} to ${(bx === 0 && by === 0 ? offset.x : bx).toFixed(2)},${(bx === 0 && by === 0 ? offset.y : by).toFixed(2)}`);
		if (bx === 0 && by === 0) return false;
		this.cancelOverscrollBounce();
		this.bouncedHold = hold;
		offset.x = bx; offset.y = by;
		this.beginPreviewPaper();
		this.inkLayer?.setCssStyles({ willChange: "transform" });
		this.panSizer()?.setCssStyles({ willChange: "transform" });
		const state = { hold, fromX: bx, fromY: by, startedAt: this.winRef.performance.now(), raf: 0 };
		this.bounceState = state;
		const step = (now: number): void => {
			if (this.bounceState !== state) return;
			const t = Math.min(1, Math.max(0, (now - state.startedAt) / OVERSCROLL_BOUNCE_MS));
			const left = t >= 1 ? 0 : (1 - t) ** 3;
			offset.x = left === 0 ? 0 : state.fromX * left; offset.y = left === 0 ? 0 : state.fromY * left;
			this.writeViewportPan();
			if (t >= 1) {
				this.bounceState = null;
				this.inkLayer?.setCssStyles({ willChange: "" });
				this.panSizer()?.setCssStyles({ willChange: "" });
				this.endPreviewPaper("bounce-end"); this.syncCamera();
				this.scheduleCanvasOffLand();
				return;
			}
			state.raf = this.winRef.requestAnimationFrame(step);
		};
		state.raf = this.winRef.requestAnimationFrame(step);
		scrollProbeExtent(`overscroll bounce from ${bx.toFixed(2)},${by.toFixed(2)} px`);
		return true;
	}

	function overscrollBounceReadout(this: InkOverlayPlugin): { active: boolean; x: number; y: number; fromX: number; fromY: number; startedAt: number | null; restX: number; restY: number;
		floorX: number; floorY: number; bx: number; width: number; rawX: number; cx: number; rawY: number; cy: number } {
		const s = this.bounceState;
		return { active: !!s, x: this.bounceOffset.x, y: this.bounceOffset.y, fromX: s?.fromX ?? 0, fromY: s?.fromY ?? 0, startedAt: s?.startedAt ?? null,
			restX: this.restPanX(), restY: this.restPanY(),
			floorX: this.boundReadout.floorX, floorY: this.boundReadout.floorY, bx: this.boundReadout.bx, width: this.boundReadout.width,
			rawX: this.boundReadout.rawX, cx: this.boundReadout.cx, rawY: this.boundReadout.rawY, cy: this.boundReadout.cy };
	}

	function notePanBound(this: InkOverlayPlugin, fits: boolean, requested: number, accepted: number): void {
		if (!fits || !(Number.isFinite(requested) && Number.isFinite(accepted)) || accepted === requested) return;
		this.panBoundHits++;
		const by = Math.abs(accepted - requested);
		if (by > this.panBoundMaxPx) this.panBoundMaxPx = by;
	}

export function installInkOverlayColumnMargin(proto: InkOverlayPlugin): void {
	installMethods(proto, {
		paintedColumnMargin,
		appliedColumnMargin,
		restColumnAgainstCurrentGrant,
		columnMarginDebtScrollLeft,
		columnRestPan,
		ownLinesPageBoxScrollLeft,
		columnFitsPane,
		columnRestCentred,
		holdOverscrollGive,
		releaseOverscrollGive,
		startOverscrollBounce,
		overscrollBounceReadout,
		notePanBound,
	});
}
