import { diagnosticsEnabled } from "../diag/DiagSwitch";
import { markPenHardwareSeen, markPenSeen, pointerRaisesPenTools } from "../inline/PenToolsMode";
import { DEFAULT_PEN, HIGHLIGHTER_PEN } from "../ink/PenStyle";
import { getInkColorHex } from "../ink/InkColor";
import { getInkSizeMult, getInlineTool, penReticleEnabled } from "../inline/InkOverlay";
import { anyHandOnGlass, traceSurface } from "../inline/InlinePenRouter";
import { describeEl } from "../inline/PenHitProbe";
import { PenSample } from "../input/PointerRouter";
import { getEraserRadiusPx } from "../inline/InkOverlay";
import { penInkEnabled } from "../inline/PenInk";
import { penReticleShown } from "../inline/PenCursor";
import { tipMode } from "../inline/TipMode";
import { installMethods } from "../inline/InstallMethods";
import { pdfPenWidth, type ReticleOutcome, type PdfInkController } from "./PdfInkController";

declare module "./PdfInkController" {
	interface PdfInkController {
		showCursor(sample: PenSample, pointerType?: string): ReticleOutcome;
		hideCursor(): void;
		concealCursor(): void;
		armPenGone(): void;
		restCursor(): void;
		showEraserCursor(sample: PenSample): ReticleOutcome;
		hideEraserCursor(): void;
		showLassoCursor(sample: PenSample): void;
		hideLassoCursor(): void;
		beginPanDragCursor(scroller: HTMLElement): void;
		endPanDragCursor(): void;
		showSpaceCursor(sample: PenSample): void;
		hideSpaceCursor(): void;
	}
}

const LASSO_CURSOR_RADIUS_PX = 9;
const PAN_CURSOR_RADIUS_PX = 11;
const SPACE_CURSOR_HALF_PX = 24;

const cursorPaintedEls = new Set<HTMLElement>();

const hoverPaintedEls = new Set<HTMLElement>();

function noteCursorPainted(el: HTMLElement): void {
	cursorPaintedEls.add(el);
}

function noteHoverPainted(el: HTMLElement): void {
	cursorPaintedEls.add(el);
	hoverPaintedEls.add(el);
}

function releasePaintedCursorEls(): void {
	for (const el of cursorPaintedEls) {
		el.classList.remove("handwriting-pdf-hover");
		el.classList.remove("handwriting-pdf-pan-drag");
	}
	cursorPaintedEls.clear();
	hoverPaintedEls.clear();
}


	function showCursor(this: PdfInkController, sample: PenSample, pointerType?: string): ReticleOutcome {
		const mousePaused =
			!penInkEnabled() &&
			(pointerType === "mouse" || (pointerType === undefined && this.mouseStroke));
		if (mousePaused) return "off";
		if (pointerType === "pen") markPenHardwareSeen();
		else if (pointerRaisesPenTools(pointerType)) markPenSeen();
		if (!penReticleEnabled()) return "off";
		if (!penReticleShown(tipMode(), this.panLast !== null)) return "pan-drag";
		const mousePointer =
			pointerType === "mouse" || (pointerType === undefined && this.mouseStroke);
		if (mousePointer && anyHandOnGlass()) return "hand-on-glass";
		const probed = this.probe();
		if (!probed) return "no-probe";
		if (probed.scaleFactor === null) return "no-scale";
		this.ensureTools();
		if (
			this.cursorEl?.parentElement?.parentElement !== probed.scroller ||
			!this.cursorEl.parentElement.classList.contains("handwriting-pdf-cursor-viewport")
		) {
			if (diagnosticsEnabled()) {
				traceSurface(
					"pdf-hover",
					null,
					`reticle rebuilt: old parent ${describeEl(this.cursorEl?.parentElement ?? null)} -> new scroller ${describeEl(probed.scroller)}`
				);
			}
			const oldViewport = this.cursorEl?.parentElement;
			if (oldViewport?.classList.contains("handwriting-pdf-cursor-viewport")) oldViewport.remove();
			else this.cursorEl?.remove();
			if (this.win.getComputedStyle(probed.scroller).position === "static") {
				probed.scroller.setCssStyles({ position: "relative" });
			}
			const viewport = probed.scroller.createDiv({ cls: "handwriting-pdf-cursor-viewport" });
			viewport.setCssStyles({ position: "absolute", overflow: "hidden", pointerEvents: "none", zIndex: "100" });
			this.cursorEl = viewport.createDiv({ cls: "handwriting-pdf-cursor" });
			this.cursorEl.setAttribute("aria-hidden", "true");
			if (!this.cursorDisposed) {
				this.cursorDisposed = true;
				this.disposers.push(() => {
					const viewport = this.cursorEl?.parentElement;
					if (viewport?.classList.contains("handwriting-pdf-cursor-viewport")) viewport.remove();
					else this.cursorEl?.remove();
					this.cursorEl = null;
					this.boundScroller?.classList.remove("handwriting-pdf-hover");
					this.boundScroller?.classList.remove("handwriting-pdf-pan-drag");
					releasePaintedCursorEls();
					this.cursorScroller = null;
				});
			}
		}
		if (diagnosticsEnabled() && this.cursorTraceHidden) {
			traceSurface("pdf-hover", null, "reticle resumed: first hover after hide/pen-up");
		}
		this.cursorTraceHidden = false;
		this.cursorEl.parentElement!.setCssStyles({
			display: "block",
			left: `${probed.scroller.scrollLeft}px`,
			top: `${probed.scroller.scrollTop}px`,
			width: "100%",
			height: "100%",
		});
		const cx = sample.x;
		const cy = sample.y;
		const mode = this.erasing ? "eraser" : tipMode();
		const tool = getInlineTool();
		const nib =
			(pdfPenWidth(
				tool === "highlighter" ? HIGHLIGHTER_PEN.baseWidth : DEFAULT_PEN.baseWidth,
				getInkSizeMult(tool)
			) *
				probed.scaleFactor) /
			2;
		this.cursorEl.classList.remove(
			"handwriting-pdf-cursor-ring",
			"handwriting-pdf-cursor-pan",
			"handwriting-pdf-cursor-space"
		);
		this.cursorEl.classList.toggle("handwriting-pdf-cursor-mouse", mousePointer);
		this.cursorEl.classList.toggle("handwriting-pdf-cursor-waiting", !this.documentId());
		if (mode === "space") {
			this.cursorEl.classList.add("handwriting-pdf-cursor-space");
			const transform = `translate(${cx - SPACE_CURSOR_HALF_PX}px, ${cy}px)`;
			this.cursorEl.setCssStyles({
				display: "block",
				width: `${SPACE_CURSOR_HALF_PX * 2}px`,
				height: "0px",
				transform,
				backgroundColor: "transparent",
			});
			this.lastCursorTransform = transform;
		} else {
			const r =
				mode === "eraser"
					? getEraserRadiusPx()
					: mode === "lasso"
						? LASSO_CURSOR_RADIUS_PX
						: mode === "pan"
							? PAN_CURSOR_RADIUS_PX
							: Math.max(1.5, nib);
			this.cursorEl.classList.toggle("handwriting-pdf-cursor-ring", mode === "eraser" || mode === "lasso");
			this.cursorEl.classList.toggle("handwriting-pdf-cursor-pan", mode === "pan");
			const transform = `translate(${cx - r}px, ${cy - r}px)`;
			this.cursorEl.setCssStyles({
				display: "block",
				width: `${r * 2}px`,
				height: `${r * 2}px`,
				transform,
				backgroundColor: mode === "nib" ? getInkColorHex(tool) : "transparent",
			});
			this.lastCursorTransform = transform;
		}
		probed.scroller.classList.add("handwriting-pdf-hover");
		this.cursorScroller = probed.scroller;
		noteHoverPainted(probed.scroller);
		if (this.cursorTimer !== null) this.win.clearTimeout(this.cursorTimer);
		this.cursorTimer = mousePointer ? null : this.win.setTimeout(() => this.hideCursor(), 1000);
		return "wrote";
	}

	function hideCursor(this: PdfInkController): void {
		this.concealCursor();
		this.panHoverScroller = null;
		this.cursorScroller?.classList.remove("handwriting-pdf-hover");
		this.boundScroller?.classList.remove("handwriting-pdf-hover");
		this.cursorScroller?.classList.remove("handwriting-pdf-pan-drag");
		this.boundScroller?.classList.remove("handwriting-pdf-pan-drag");
		releasePaintedCursorEls();
		this.cursorTraceHidden = true;
	}

	function concealCursor(this: PdfInkController): void {
		if (this.cursorTimer !== null) {
			this.win.clearTimeout(this.cursorTimer);
			this.cursorTimer = null;
		}
		this.cursorEl?.setCssStyles({ display: "none" });
		const viewport = this.cursorEl?.parentElement;
		if (viewport?.classList.contains("handwriting-pdf-cursor-viewport")) {
			viewport.setCssStyles({ display: "none" });
		}
	}

	function armPenGone(this: PdfInkController): void {
		if (!this.cursorScroller || !hoverPaintedEls.has(this.cursorScroller)) return;
		if (this.cursorTimer !== null) this.win.clearTimeout(this.cursorTimer);
		this.cursorTimer = this.win.setTimeout(() => this.hideCursor(), 1000);
	}

	function restCursor(this: PdfInkController): void {
		if (this.mouseStroke) {
			this.hideCursor();
			return;
		}
		this.concealCursor();
		this.armPenGone();
	}

	function showEraserCursor(this: PdfInkController, sample: PenSample): ReticleOutcome {
		if (!this.cursorEl) return "no-cursor-el";
		return this.showCursor(sample);
	}

	function hideEraserCursor(this: PdfInkController): void {
		this.restCursor();
	}

	function showLassoCursor(this: PdfInkController, sample: PenSample): void {
		if (!this.cursorEl) return;
		this.showCursor(sample);
	}

	function hideLassoCursor(this: PdfInkController): void {
		this.restCursor();
	}

	function beginPanDragCursor(this: PdfInkController, scroller: HTMLElement): void {
		const hovered = !this.mouseStroke && hoverPaintedEls.has(scroller);
		this.hideCursor();
		this.panHoverScroller = hovered ? scroller : null;
		scroller.classList.add("handwriting-pdf-pan-drag");
		this.cursorScroller = scroller;
		noteCursorPainted(scroller);
	}

	function endPanDragCursor(this: PdfInkController): void {
		const back = this.panHoverScroller;
		this.hideCursor();
		if (back && penReticleEnabled()) {
			back.classList.add("handwriting-pdf-hover");
			this.cursorScroller = back;
			noteHoverPainted(back);
			this.armPenGone();
		}
	}

	function showSpaceCursor(this: PdfInkController, sample: PenSample): void {
		if (!this.cursorEl) return;
		this.showCursor(sample);
	}

	function hideSpaceCursor(this: PdfInkController): void {
		this.restCursor();
	}

export function installPdfCursors(proto: PdfInkController): void {
	installMethods(proto, {
		showCursor,
		hideCursor,
		concealCursor,
		armPenGone,
		restCursor,
		showEraserCursor,
		hideEraserCursor,
		showLassoCursor,
		hideLassoCursor,
		beginPanDragCursor,
		endPanDragCursor,
		showSpaceCursor,
		hideSpaceCursor,
	});
}
