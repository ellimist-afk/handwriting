import { liftLink, moveLinkPress, pressLink, resetLinkPress, tapLink } from "./PdfInkLink";
import { emptyPageNoticeText, inkChangeRearmsNotice } from "../inline/EmptyPageNotice";
import { isAppleTouchPlatform, palmRadiusTrustworthy } from "../input/PalmShield";
import { InlinePenRouter } from "../inline/InlinePenRouter";
import { penInkEnabled } from "../inline/PenInk";
import { armStripPenFocus, stripPenFocus, stripPenUp } from "../inline/StripPenChrome";
import { installMethods } from "../inline/InstallMethods";
import type { PdfInkController } from "./PdfInkController";
import { bindPdfEdgeGap } from "./PdfEdgeGap";

declare module "./PdfInkController" {
	interface PdfInkController {
		emptyPageNoticeKey(pageNumber: number): string | null;
		sayIfPageEmpty(pageNumber: number, kind: "erase" | "select"): void;
		peelEscapeSelection(ev: KeyboardEvent): boolean;
		textSelectionLive(): boolean;
		releaseFocusBinding(): void;
		pdfEdges?: ReturnType<typeof bindPdfEdgeGap>;
		bindTo(scroller: HTMLElement): void;
		endLiveStroke(preserveMouse?: boolean): void;
		strokeAbandoned(): void;
		clearWetTrail(page: number): void;
		resetGestureState(): void;
		refresh(): void;
	}
}


	function emptyPageNoticeKey(this: PdfInkController, pageNumber: number): string | null {
		const id = this.documentId();
		return id === null ? null : `${id}#${pageNumber}`;
	}

	function sayIfPageEmpty(this: PdfInkController, pageNumber: number, kind: "erase" | "select"): void {
		const key = this.emptyPageNoticeKey(pageNumber);
		const presence = !this.inkReady() ? "unknown" : this.strokes(pageNumber).length > 0 ? "ink" : "none";
		if (key !== null && inkChangeRearmsNotice(presence)) { this.emptyPageNotice.forget(key); this.claimedPages.delete(pageNumber); }
		const text = emptyPageNoticeText(presence, kind);
		if (text && this.emptyPageNotice.claim(key, kind)) { this.notify(text); this.claimedPages.add(pageNumber); }
	}

	function peelEscapeSelection(this: PdfInkController, ev: KeyboardEvent): boolean {
		if (ev.key !== "Escape" || ev.defaultPrevented || this.selected.length === 0) return false;
		this.clearSelection();
		this.refreshStrip();
		ev.preventDefault();
		return true;
	}

	function textSelectionLive(this: PdfInkController): boolean {
		const sel = this.win.getSelection?.();
		return !!sel && !sel.isCollapsed && this.root.contains(sel.anchorNode);
	}

	function releaseFocusBinding(this: PdfInkController): void {
		resetLinkPress(this);
		this.pdfEdges?.dispose();
		this.pdfEdges = undefined;
		const binding = this.focusBinding;
		this.focusBinding = null;
		if (!binding) return;
		const { scroller, priorFocus } = binding;
		scroller.removeEventListener("click", this.onLinkClick, true);
		scroller.removeEventListener("pointerdown", this.onTagPress, true);
		scroller.removeEventListener("pointerup", this.onTagLift, true);
		const ownsFocus = scroller.ownerDocument?.activeElement === scroller;
		if (binding.addedTabindex && scroller.getAttribute?.("tabindex") === "-1") scroller.removeAttribute?.("tabindex");
		if (ownsFocus && priorFocus?.isConnected && priorFocus.ownerDocument === scroller.ownerDocument) {
			stripPenFocus(priorFocus);
		}
	}

	function bindTo(this: PdfInkController, scroller: HTMLElement): void {
		if (this.focusBinding?.scroller !== scroller) {
			this.releaseFocusBinding();
			const hadTabindex = scroller.hasAttribute?.("tabindex") ?? true;
			armStripPenFocus(scroller);
			scroller.addEventListener("click", this.onLinkClick, true);
			scroller.addEventListener("pointerdown", this.onTagPress, true);
			scroller.addEventListener("pointerup", this.onTagLift, true);
			this.focusBinding = {
				scroller,
				addedTabindex: !hadTabindex && scroller.getAttribute?.("tabindex") === "-1",
				priorFocus: null,
			};
		}
		this.router?.dispose();
		this.ro?.disconnect();
		this.boundScroller?.removeEventListener("scroll", this.onScroll);
		this.boundScroller = scroller;
		this.band = null;
		this.scrollerSize = null;
		scroller.addEventListener("scroll", this.onScroll, { passive: true });
		if (palmRadiusTrustworthy(this.win.navigator)) this.palmShield.attach(scroller, { penNear: () => this.router?.gate.blocksNewTouch(performance.now()) ?? false, pinchHolds: (id) => this.pinchBridge.holds(id) });
		else this.palmShield.dispose();
		const position = this.pdfEdges?.dispose(scroller);
		this.pdfEdges = bindPdfEdgeGap(scroller, this.win,
			() => !!this.router?.isStroking,
			() => {
				this.band = null;
				this.scrollerSize = null;
				this.cursorEl?.parentElement?.setCssStyles({ left: `${scroller.scrollLeft}px`, top: `${scroller.scrollTop}px` });
				this.invalidateProbe();
				this.schedule();
			}, position);
		if (!isAppleTouchPlatform(this.win.navigator)) this.pinchBridge.attach(scroller, this.pdfEdges?.preparePinch);
		else this.pinchBridge.dispose();
		this.ro = new ResizeObserver(() => {
			this.clearSnapPreview();
			this.invalidateProbe();
			this.router?.refreshRect();
			this.hideCursor();
			this.schedule();
			if (!this.tools?.panelTold) this.followPagePanel();
		});
		this.ro.observe(scroller);
		this.router = new InlinePenRouter(
			scroller,
			scroller,
			{
				overscrollAllowancePx: () => this.pdfEdges?.allowance() ?? 0,
				onOverscrollPull: (x, y) => this.pdfEdges?.pull(x, y),
				onOverscrollRelease: () => this.pdfEdges?.release(),
				onPenDown: (s, ev) => {
					if (!pressLink(this, s, ev)) this.penDown(s, ev);
				},
				onTapLift: (s) => tapLink(this, s),
				onPenHover: (s, pointerType) => this.showCursor(s, pointerType),
				onPenLeave: () => this.hideCursor(),
				onPinch: () => {},
				onPenRaw: (samples, ev) => {
					if (!moveLinkPress(this, samples, ev)) this.penRaw(samples, ev);
				},
				onPenMove: (_ev, count) => this.metrics.recordEvent("move", count, 0, false),
				onPenUp: (ev) => {
					if (!liftLink(this, ev)) this.penUp(ev);
				},
				onHandOnGlass: () => {
					if (this.router?.isStroking) return;
					this.hideCursor();
				},
				penOff: () => !penInkEnabled(),
				onStrokeAbandoned: () => this.strokeAbandoned(),
			},
			() => 1,
			"pinch-zoom",
			undefined,
			false
		);
	}

	function endLiveStroke(this: PdfInkController, preserveMouse = false): void {
		this.router?.finishActiveStroke({ preserveMouse });
	}

	function strokeAbandoned(this: PdfInkController): void {
		stripPenUp(this.tools);
		this.hideCursor();
		this.pinchBridge.penLifted();
		this.clearWetTrail(this.strokePageNumber);
		this.resetGestureState();
	}

	function clearWetTrail(this: PdfInkController, page: number): void {
		const pair = this.wetOn(page);
		const box = this.frameBox(page);
		if (pair && box) {
			pair.wet.clearStroke(box.widthPx, box.heightPx);
			pair.tail.clear(box.widthPx, box.heightPx);
		}
		this.undressWet(this.overlays.get(page));
	}

	function resetGestureState(this: PdfInkController): void {
		resetLinkPress(this);
		this.clearSnapPreview();
		this.snapSealed = false;
		if (this.editFrame !== null) this.win.cancelAnimationFrame(this.editFrame);
		this.editFrame = null;
		this.editPaint = null;
		this.editTarget = null;
		this.editDelta = { dx: 0, dy: 0 };
		this.builder = null;
		this.frame = null;
		this.wetFrom = null;
		this.wetBegun = false;
		this.erasing = false;
		this.eraseFrom = null;
		this.dragFrom = null;
		this.dragTotal = { dx: 0, dy: 0 };
		this.strokePageNumber = 0;
		this.panLast = null;
		this.spaceLineY = null;
		this.spaceIds = [];
		this.spaceTotalDy = 0;
		this.lassoPts = [];
		this.mouseStroke = false;
		this.predReal = [];
		this.predLastTail = [];
		this.endMetrics();
		this.clearSelection();
	}

	function refresh(this: PdfInkController): void {
		for (const page of this.claimedPages) {
			if (this.strokes(page).length === 0) continue;
			const key = this.emptyPageNoticeKey(page);
			if (key !== null) this.emptyPageNotice.forget(key);
			this.claimedPages.delete(page);
		}
		for (const a of this.overlays.values()) a.paintedCount = -1;
		this.schedule();
	}

export function installPdfInkBind(proto: PdfInkController): void {
	installMethods(proto, {
		emptyPageNoticeKey,
		sayIfPageEmpty,
		peelEscapeSelection,
		textSelectionLive,
		releaseFocusBinding,
		bindTo,
		endLiveStroke,
		strokeAbandoned,
		clearWetTrail,
		resetGestureState,
		refresh,
	});
}
