import { installMethods } from "./InstallMethods";
import { markPenHardwareSeen, markPenSeen, pointerRaisesPenTools } from "./PenToolsMode";
import { getInkColorHex } from "../ink/InkColor";
import { DEFAULT_PEN, HIGHLIGHTER_ALPHA, HIGHLIGHTER_PEN } from "../ink/PenStyle";
import type { PenSample } from "../input/PointerRouter";
import { ERASER_CURSOR_CLASS, HOVER_GHOST_MS, PAN_DRAG_CLASS, PEN_HOVER_CLASS, penCursorLayout, penReticleShown } from "./PenCursor";
import { tipMode } from "./TipMode";
import { visualToNote } from "./ZoomScale";
import { anyHandOnGlass } from "./InlinePenRouter";
import { penInkEnabled } from "./PenInk";
import { getInkSizeMult, inlineEraserRadiusPx, inlineTool, type InkOverlayPlugin } from "./InkOverlay";
import { penReticleOn } from "./InkOverlayToolState";

declare module "./InkOverlay" {
	interface InkOverlayPlugin {
		showPenCursor(sample: PenSample, pointerType?: string): void;
		refreshPenCursor(): void;
		paintPenCursor(sample: PenSample, cursorScale: number, cursorZoom: number, feedbackSample: PenSample | null): void;
		hidePenCursor(): void;
		hidePenRing(): void;
		mouseRingLit(): boolean;
		concealPenCursor(): void;
		armHoverWatchdog(): void;
		clearHoverWatchdog(): void;
		showEraserCursor(sample: PenSample): void;
		hideEraserCursor(): void;
		showLassoCursor(sample: PenSample): void;
		hideLassoCursor(): void;
		beginPanDragCursor(): void;
		restoreReticleAfterPan(ev?: PointerEvent): void;
		showSpaceCursor(sample: PenSample): void;
		hideSpaceCursor(): void;
		showSnapCursor(sample: PenSample): void;
	}
}

const LASSO_CURSOR_CLASS = "handwriting-pen-hover-lasso";
const SPACE_CURSOR_CLASS = "handwriting-pen-hover-space";
const PAN_CURSOR_CLASS = "handwriting-pen-hover-pan";
const MODE_CURSOR_CLASSES = [ERASER_CURSOR_CLASS, LASSO_CURSOR_CLASS, SPACE_CURSOR_CLASS, PAN_CURSOR_CLASS];

const penCursorWritten = new WeakMap<HTMLElement, { modeClass?: string | null; style: Record<string, string> }>();

function writePenCursor(el: HTMLElement, modeClass: string | null | undefined, style: Record<string, string>): void {
	let written = penCursorWritten.get(el);
	if (!written) {
		written = { style: {} };
		penCursorWritten.set(el, written);
	}
	if (modeClass !== undefined && written.modeClass !== modeClass) {
		for (const cls of MODE_CURSOR_CLASSES) if (cls !== modeClass) el.classList.remove(cls);
		if (modeClass) el.classList.add(modeClass);
		written.modeClass = modeClass;
	}
	let changed: Record<string, string> | null = null;
	for (const key in style) {
		const value = style[key]!;
		if (written.style[key] === value) continue;
		written.style[key] = value;
		(changed ??= {})[key] = value;
	}
	if (changed) el.setCssStyles(changed);
}

const ringForMouse = new WeakMap<object, boolean>();

function dropPenHoverClass(plugin: InkOverlayPlugin): void {
	const classes = plugin.view.scrollDOM.classList;
	if (classes.contains(PEN_HOVER_CLASS)) classes.remove(PEN_HOVER_CLASS);
}

	function showPenCursor(this: InkOverlayPlugin, sample: PenSample, pointerType?: string): void {
		const mousePaused =
			!penInkEnabled() &&
			(pointerType === "mouse" || (pointerType === undefined && this.mouseStroke));
		if (mousePaused) {
			dropPenHoverClass(this);
			return;
		}
		if (pointerType === "pen") markPenHardwareSeen();
		else if (pointerRaisesPenTools(pointerType)) markPenSeen();
		this.ensurePenTools();
		if (!penReticleOn) {
			dropPenHoverClass(this);
			return;
		}
		if (!this.penCursorEl) return;
		if (!penReticleShown(tipMode(), this.mode === "pan")) return;
		const mousePointer =
			pointerType === "mouse" || (pointerType === undefined && this.mouseStroke);
		if (mousePointer && anyHandOnGlass()) {
			dropPenHoverClass(this);
			return;
		}
		if (mousePointer) this.clearHoverWatchdog();
		else this.armHoverWatchdog();
		if (!this.view.scrollDOM.classList.contains(PEN_HOVER_CLASS)) this.view.scrollDOM.classList.add(PEN_HOVER_CLASS);
		ringForMouse.set(this, mousePointer);
		const client = this.penCursorPinned ? this.router?.clientPointForSample(sample) : null;
		const position = client ? { ...sample, x: client.x, y: client.y } : sample;
		this.penCursorClient = client ? position : null;
		this.paintPenCursor(position, this.penCursorPinned ? 1 : this.cssScale,
			this.camera.zoom * (this.penCursorPinned ? this.cssScale : 1), sample);
	}

	function refreshPenCursor(this: InkOverlayPlugin): void {
		if (!this.penCursorClient || !this.penCursorEl || !this.penCursorShown) return;
		this.paintPenCursor(this.penCursorClient, 1, this.camera.zoom * this.cssScale, null);
	}

	function paintPenCursor(this: InkOverlayPlugin, sample: PenSample, cursorScale: number, cursorZoom: number, feedbackSample: PenSample | null): void {
		if (!this.penCursorEl) return;
		this.penCursorShown = true;
		if (tipMode() === "eraser") {
			const r = visualToNote(inlineEraserRadiusPx, cursorScale);
			writePenCursor(this.penCursorEl, ERASER_CURSOR_CLASS, {
				width: `${r * 2}px`,
				height: `${r * 2}px`,
				transform: `translate(${sample.x - r}px, ${sample.y - r}px)`,
				backgroundColor: "transparent",
				opacity: "1",
			});
			return;
		}
		if (tipMode() === "lasso") {
			const r = visualToNote(9, cursorScale);
			writePenCursor(this.penCursorEl, LASSO_CURSOR_CLASS, {
				width: `${r * 2}px`,
				height: `${r * 2}px`,
				transform: `translate(${sample.x - r}px, ${sample.y - r}px)`,
				backgroundColor: "transparent",
				opacity: "1",
			});
			return;
		}
		if (tipMode() === "space") {
			const half = visualToNote(7, cursorScale);
			writePenCursor(this.penCursorEl, SPACE_CURSOR_CLASS, {
				width: `${half * 2}px`,
				height: "0px",
				transform: `translate(${sample.x - half}px, ${sample.y}px)`,
				backgroundColor: "transparent",
				opacity: "1",
			});
			if (feedbackSample) this.queueSpaceFeedback(this.camera.screenToWorld(feedbackSample.x,feedbackSample.y).y);
			return;
		}
		if (tipMode() === "pan") {
			const r = visualToNote(11, cursorScale);
			writePenCursor(this.penCursorEl, PAN_CURSOR_CLASS, {
				width: `${r * 2}px`,
				height: `${r * 2}px`,
				transform: `translate(${sample.x - r}px, ${sample.y - r}px)`,
				backgroundColor: "transparent",
				opacity: "1",
			});
			return;
		}
		const tool = inlineTool;
		const strokeWidth =
			(tool === "highlighter" ? HIGHLIGHTER_PEN.baseWidth : DEFAULT_PEN.baseWidth) *
			getInkSizeMult(tool);
		const cursor = penCursorLayout({
			x: sample.x,
			y: sample.y,
			strokeWidth,
			cameraZoom: cursorZoom,
			cssScale: cursorScale,
		});
		writePenCursor(this.penCursorEl, null, {
			width: `${cursor.diameter}px`,
			height: `${cursor.diameter}px`,
			transform: `translate(${cursor.x}px, ${cursor.y}px)`,
			backgroundColor: getInkColorHex(tool),
			opacity: tool === "highlighter" ? String(HIGHLIGHTER_ALPHA) : "0.9",
		});
	}

	function hidePenCursor(this: InkOverlayPlugin): void {
		this.penCursorClient = null;
		if (this.mode !== "space" || this.spacePlan === null) this.clearSpaceFeedback();
		this.clearHoverWatchdog();
		this.view.scrollDOM.classList.remove(PEN_HOVER_CLASS);
		this.view.scrollDOM.classList.remove(PAN_DRAG_CLASS);
		this.concealPenCursor();
		this.attachHoverOff();
	}

	function hidePenRing(this: InkOverlayPlugin): void {
		this.penCursorClient = null;
		if (this.mode !== "space" || this.spacePlan === null) this.clearSpaceFeedback();
		this.clearHoverWatchdog();
		this.concealPenCursor();
		this.attachHoverOff();
	}

	function mouseRingLit(this: InkOverlayPlugin): boolean {
		return this.penCursorShown && ringForMouse.get(this) === true;
	}

	function concealPenCursor(this: InkOverlayPlugin): void {
		if (!this.penCursorEl) return;
		this.penCursorShown = false;
		writePenCursor(this.penCursorEl, undefined, { opacity: "0" });
	}

	function armHoverWatchdog(this: InkOverlayPlugin): void {
		this.hoverSeenAt = performance.now();
		if (this.hoverWatchdog === null) startHoverWatchdog(this, HOVER_GHOST_MS);
	}

	const CONTACT_POLL_MS = HOVER_GHOST_MS / 4;

	function startHoverWatchdog(plugin: InkOverlayPlugin, ms: number): void {
		plugin.hoverWatchdog = plugin.winRef.setTimeout(() => {
			plugin.hoverWatchdog = null;
			if (plugin.router?.anyPenDown()) {
				plugin.hoverSeenAt = performance.now();
				startHoverWatchdog(plugin, CONTACT_POLL_MS);
				return;
			}
			const rest = plugin.hoverSeenAt + HOVER_GHOST_MS - performance.now();
			if (rest > 0) { startHoverWatchdog(plugin, rest); return; }
			plugin.hidePenRing();
		}, ms);
	}

	function clearHoverWatchdog(this: InkOverlayPlugin): void {
		if (this.hoverWatchdog === null) return;
		this.winRef.clearTimeout(this.hoverWatchdog);
		this.hoverWatchdog = null;
	}

	function showEraserCursor(this: InkOverlayPlugin, sample: PenSample): void {
		if (!this.eraserEl) return;
		const r = visualToNote(inlineEraserRadiusPx, this.cssScale);
		this.eraserEl.setCssStyles({
			display: "block",
			width: `${r * 2}px`,
			height: `${r * 2}px`,
			transform: `translate(${sample.x - r}px, ${sample.y - r}px)`,
		});
	}

	function hideEraserCursor(this: InkOverlayPlugin): void {
		if (this.eraserEl) this.eraserEl.setCssStyles({ display: "none" });
	}

	function showLassoCursor(this: InkOverlayPlugin, sample: PenSample): void {
		this.showPenCursor(sample);
	}

	function hideLassoCursor(this: InkOverlayPlugin): void {
		this.hidePenRing();
	}

	function beginPanDragCursor(this: InkOverlayPlugin): void {
		this.hidePenCursor();
		this.view.scrollDOM.classList.add(PAN_DRAG_CLASS);
	}

	function restoreReticleAfterPan(this: InkOverlayPlugin, ev?: PointerEvent): void {
		this.router?.refreshRect();
		if (!ev || !this.container) return;
		const rect = this.container.getBoundingClientRect();
		this.showPenCursor({
			x: visualToNote(ev.clientX - rect.left - this.inkInputPanX(), this.cssScale),
			y: visualToNote(ev.clientY - rect.top - this.inkInputPanY(), this.cssScale),
			pressure: 0,
			timestamp: ev.timeStamp,
			tiltX: 0,
			tiltY: 0,
		});
	}

	function showSpaceCursor(this: InkOverlayPlugin, sample: PenSample): void {
		this.showPenCursor(sample);
	}

	function hideSpaceCursor(this: InkOverlayPlugin): void {
		this.hidePenRing();
	}

	function showSnapCursor(this: InkOverlayPlugin, sample: PenSample): void {
		this.showPenCursor(sample);
	}

export function installCursors(proto: InkOverlayPlugin): void {
	installMethods(proto, {
		showPenCursor,
		refreshPenCursor,
		paintPenCursor,
		hidePenCursor,
		hidePenRing,
		mouseRingLit,
		concealPenCursor,
		armHoverWatchdog,
		clearHoverWatchdog,
		showEraserCursor,
		hideEraserCursor,
		showLassoCursor,
		hideLassoCursor,
		beginPanDragCursor,
		restoreReticleAfterPan,
		showSpaceCursor,
		hideSpaceCursor,
		showSnapCursor,
	});
}
