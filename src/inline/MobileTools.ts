import {
	ToolbarCorner,
} from "./ToolbarCorner";
import { stripEscapeVerdict } from "./StripEscape";
import { announce, getPenToolsMode } from "./PenToolsMode";
import { describeEl } from "./PenHitProbe";
import { traceStripClick } from "./InlinePenRouter";
import { DEFAULT_FOLD_ORDER, normalizeFoldOrder, normalizeToolbarBlocks, offToolbarId, sameToolbarBlocks, startsInTray, type ButtonSpec, type ToolbarBlocks } from "./MobileToolsButtons";
import { installMobileToolsBuild } from "./MobileToolsBuild";
import { installMobileToolsDrag } from "./MobileToolsDrag";
import { installMobileToolsPaint } from "./MobileToolsPaint";
import { installMobileToolsLayout } from "./MobileToolsLayout";
import { installMobileToolsBuildRest } from "./MobileToolsBuildRest";
import type { MobileToolsHost } from "./MobileToolsHost";
import { NoteZoomControls, StepAside } from "./NoteZoomControls";
import { installMobileToolsPops } from "./MobileToolsPops";
import { diagnosticsEnabled } from "../diag/DiagSwitch";
import { traceToolbarPress } from "../diag/InkActionRows";
export { collapsedSession } from "./MobileToolsPops";
export { refreshNoteZoomControlsAll, NoteZoomControls, ensureNoteZoomControls, destroyNoteZoomControls } from "./NoteZoomControls";
export type { MobileToolsHost } from "./MobileToolsHost";
export { PEN_INK_TOGGLE, DEFAULT_FOLD_ORDER, normalizeFoldOrder, stripButtonFace, stripBuildsButton, NEVER_FOLDING_FACES, nibIsLit, nibInkColor } from "./MobileToolsButtons";
export type { StripButtonFace } from "./MobileToolsButtons";


export const pxToMult = (px: number, base: number): number => Math.round((px / base) * 1000) / 1000;
export const multToPx = (mult: number, base: number): number => Math.round(mult * base * 1000) / 1000;
export interface SliderParts {
	pop: HTMLElement;
	input: HTMLInputElement;
	tool: "pen" | "highlighter" | null;
	colors: HTMLElement | null;
	presets: HTMLElement | null;
	num: HTMLElement;
	decimals: number;
}

export const paintValue = (s: SliderParts): void => {
	const text = `${Number(s.input.value).toFixed(s.decimals)}px`;
	if (s.num.textContent !== text) s.num.textContent = text;
};

export interface MobileToolsOptions {
	supportedCommands?: ReadonlySet<string>;
	additionalButtons?: readonly ButtonSpec[];
	preview?: boolean;
	clearOf?: string;
}

export let foldOrder: readonly string[] = DEFAULT_FOLD_ORDER;
export const liveStrips = new Set<MobileTools>();
export const eraserEdge: { owner: MobileTools | null } = { owner: null };

let foldOrderChanged: (() => void) | null = null;

export function setStripFoldOrder(order: readonly string[]): void {
	const before = foldOrder.join();
	foldOrder = normalizeFoldOrder(order);
	for (const strip of liveStrips) strip.applyFoldOrder();
	foldOrderChanged?.();
	if (foldOrder.join() !== before) announce();
}

export let toolbarBlocks: ToolbarBlocks | null = null;
export let placedIds: ReadonlySet<string> | null = null;

export function setToolbarBlocks(blocks: unknown): void {
	const next = normalizeToolbarBlocks(blocks);
	if (sameToolbarBlocks(next, toolbarBlocks)) return;
	toolbarBlocks = next;
	placedIds = next === null ? null : new Set([...next.middle, ...next.end]);
	foldOrderChanged?.();
	announce();
}

export function onStripFoldOrderChange(fn: (() => void) | null): void {
	foldOrderChanged = fn;
}







export const ANCHOR_FLIGHT_MS = 160;

export interface ToolbarDragState {
	pointerId: number;
	handle: HTMLElement;
	startX: number;
	startY: number;
	moved: boolean;
	box: { left: number; top: number; right: number; bottom: number };
	dodge: { x: number; y: number };
}

export class MobileTools {
	el!: HTMLElement;
	face!: HTMLElement;
	buttons: Array<{ el: HTMLElement; spec: ButtonSpec }> = [];
	readonly built = new Set<string>();
	supported: ReadonlySet<string> | undefined;
	carriesPenOnly = false;
	offId: string | null = null;
	offNow(): string | null {
		return this.carriesPenOnly && toolbarBlocks === null ? offToolbarId(foldOrder, this.host) : null;
	}
	foldNow(): readonly string[] {
		return foldOrder;
	}
	builtBlocks: ToolbarBlocks | null = null;
	blocksNow(): ToolbarBlocks | null {
		return toolbarBlocks;
	}
	placesNow(id: string): boolean {
		return placedIds === null ? !startsInTray(id) : placedIds.has(id);
	}
	moreRow!: HTMLElement;
	moreBtn!: HTMLElement;
	moreOpen = false;
	readonly rowOrder: HTMLElement[] = [];
	appliedPlan = "";
	appliedOrder = "";
	appliedGrid = "";
	resizeWatch: { disconnect(): void } | null = null;
	inking = false;
	private readonly stepAside = new StepAside(() => [this.el, this.pill]);
	stopModeWatch: (() => void) | null = null;
	corner: ToolbarCorner = "top-right";
	dodge: { x: number; y: number } = { x: 0, y: 0 };
	panelTold = 0;
	panel = 0;
	panelShift = 0;
	dragOffset: { x: number; y: number } = { x: 0, y: 0 };
	drag: ToolbarDragState | null = null;
	dragClickArmed = false;
	anchorTimer: number | null = null;
	grip!: HTMLElement;
	slider!: SliderParts;
	penSlider!: SliderParts;
	hlSlider!: SliderParts;
	openInkSlider: "pen" | "highlighter" | null = null;
	lassoPop: "pen" | "highlighter" | null = null;
	sliderHoverTimer: number | null = null;
	recordingHoldTimer: number | null = null;
	presetHoldTimer: number | null = null;
	suppressNextPresetContextMenu = false;
	suppressNextPresetClick = false;
	recordingDot!: HTMLElement;
	recordingShown = false;
	syncUpdateDot?: () => void;
	stopUpdateWatch?: () => void;
	zoomBarWatch: ResizeObserver | null = null;
	collapseBtn!: HTMLElement;
	sliderFromHover = false;

	heldSlider: HTMLInputElement | null = null;

	strokeChip!: HTMLElement;
	reticleChip!: HTMLElement;

	eraserPopClosed = false;

	eraserPopFromHover = false;

	wasEraserOn = false;

	pill!: HTMLElement;

	readonly pane: HTMLElement;

	readonly clearOf: string | null;

	eraserPopOpen(): boolean {
		return this.host.eraserOn() && !this.eraserPopClosed;
	}

	hasOpenPop(): boolean {
		return this.openInkSlider !== null || this.eraserPopOpen();
	}

	readonly outsideTap = (ev: PointerEvent): void => {
		const t = ev.target as Node | null;
		if (!t) return;
		if (this.el.contains(t) || this.pill.contains(t)) return;
		if (!this.isPreview) this.setMoreOpen(false);
		this.closeInkSliders();
	};

	readonly traceClick = (ev: MouseEvent): void => {
		const t = ev.target as Node | null;
		if (!t || !(this.el.contains(t) || this.pill.contains(t))) return;
		traceStripClick(t as Element);
		if (!diagnosticsEnabled()) return;
		const pressed = this.pill.contains(t) ? "pill" : this.buttons.find(({ el }) => el.contains(t))?.spec.commandId;
		if (pressed) traceToolbarPress(pressed);
	};

	readonly releaseSlider = (): void => {
		this.heldSlider = null;
	};

	readonly escapeKey = (ev: KeyboardEvent): void => {
		if (ev.key === "Escape" && !ev.defaultPrevented && this.drag?.moved === true) {
			this.cancelDrag(true);
			ev.preventDefault();
			ev.stopPropagation();
			return;
		}
		const verdict = stripEscapeVerdict({
			key: ev.key,
			defaultPrevented: ev.defaultPrevented,
			anyOpen: this.hasOpenPop() || this.moreOpen,
			ownsTarget: this.pane.contains(ev.target as Node | null),
		});
		if (verdict === "ignore") return;
		this.setMoreOpen(false);
		this.closeInkSliders();
		if (verdict === "close-consume") {
			ev.preventDefault();
			ev.stopPropagation();
		}
	};

	viewportControls: NoteZoomControls | null = null;
	private readonly isPreview: boolean;

	constructor(parent: HTMLElement, readonly host: MobileToolsHost, opts: MobileToolsOptions = {}) {
		const preview = opts.preview === true;
		this.isPreview = preview;
		this.pane = parent;
		this.clearOf = opts.clearOf ?? null;
  if (host.noteViewport && !preview) this.viewportControls = new NoteZoomControls(parent, host);

		this.buildChrome(parent, host, opts);
		this.buildPops();
		this.finishBuild(parent, host, preview);
	}

	refreshQueued = false;

	setInking(on: boolean): void {
		this.inking = on;
		this.stepAside.set(on && getPenToolsMode() === "auto");
		this.viewportControls?.setInking(on);
		if (!on) this.keepRightOf(this.panelTold);
	}

	refreshNoteZoomControls(): void {
		this.viewportControls?.refresh();
	}

	readonly endDrag = (ev: PointerEvent): void => {
		const drag = this.drag;
		if (!drag) return;
		if (ev.pointerId !== drag.pointerId) return;
		try {
			drag.handle.releasePointerCapture(drag.pointerId);
		} catch {
			/* empty */
		}
		if (ev.type === "pointercancel") {
			this.cancelDrag(false);
			return;
		}
		if (!drag.moved) {
			this.drag = null;
			return;
		}
		this.dropDrag(drag);
	};

	consumePresetHoldClick(ev: Event): boolean {
		if (!this.suppressNextPresetClick) return false;
		this.suppressNextPresetClick = false;
		return (ev as MouseEvent).detail !== 0;
	}

	tip!: HTMLElement;
	pillTip!: HTMLElement;
	tipTimer: number | null = null;

	listenDoc: Document | null = null;
	stopWindowWatches: Array<() => void> = [];

	listenOn(doc: Document): void {
		if (this.listenDoc === doc) return;
		this.stopListening();
		doc.addEventListener("pointerdown", this.outsideTap, { capture: true });
		doc.addEventListener("keydown", this.escapeKey, { capture: true });
		doc.addEventListener("pointerup", this.releaseSlider, { capture: true });
		doc.addEventListener("pointercancel", this.releaseSlider, { capture: true });
		doc.addEventListener("pointerup", this.endDrag, { capture: true });
		doc.addEventListener("pointercancel", this.endDrag, { capture: true });
		doc.addEventListener("click", this.traceClick, { capture: true });
		this.listenDoc = doc;
	}

	stopListening(): void {
		const doc = this.listenDoc;
		if (!doc) return;
		doc.removeEventListener("pointerdown", this.outsideTap, { capture: true });
		doc.removeEventListener("keydown", this.escapeKey, { capture: true });
		doc.removeEventListener("pointerup", this.releaseSlider, { capture: true });
		doc.removeEventListener("pointercancel", this.releaseSlider, { capture: true });
		doc.removeEventListener("pointerup", this.endDrag, { capture: true });
		doc.removeEventListener("pointercancel", this.endDrag, { capture: true });
		doc.removeEventListener("click", this.traceClick, { capture: true });
		this.listenDoc = null;
	}

	watchWindowMoves(): void {
		for (const node of [this.el, this.pill]) {
			if (!("onWindowMigrated" in node)) continue;
			this.stopWindowWatches.push(
				node.onWindowMigrated(() => {
					if (this.listenDoc) this.listenOn(this.el.ownerDocument);
				})
			);
		}
	}

	destroy(): void {
		this.stopModeWatch?.();
		this.stopModeWatch = null;
		this.stopUpdateWatch?.();
		this.stopUpdateWatch = undefined;
		this.syncUpdateDot = undefined;
		this.cancelSliderClose();
		this.stepAside.cancel();
		this.cancelRecordingHold();
		this.cancelPresetHold();
		this.cancelTipTimer();
		this.cancelDrag(false);
		this.endAnchorFlight();
		liveStrips.delete(this);
		if (eraserEdge.owner === this) eraserEdge.owner = null;
		this.resizeWatch?.disconnect();
		this.resizeWatch = null;
		this.zoomBarWatch?.disconnect();
		for (const stop of this.stopWindowWatches) stop();
		this.stopWindowWatches = [];
		this.stopListening();
		this.heldSlider = null;
		this.el.remove();
		this.pill.remove();
		this.pillTip.remove();
		this.viewportControls?.destroy();
		this.viewportControls = null;
		this.buttons = [];
	}

	get foldedIds(): string[] {
		return this.appliedPlan === "" ? [] : this.appliedPlan.split(",");
	}

	get openNibSlider(): "pen" | "highlighter" | null {
		return this.openInkSlider;
	}

	traceState(target: Element | null): string {
		const style = (el: Element | null): string => {
			if (!el) return "(none)";
			const cs = getComputedStyle(el);
			return `vis=${cs.visibility} pe=${cs.pointerEvents} op=${cs.opacity} disp=${cs.display}`;
		};
		const part = ((): string => {
			if (!target) return "none";
			if (this.pill.contains(target)) return "pill";
			if (
				this.penSlider.pop.contains(target) ||
				this.hlSlider.pop.contains(target) ||
				this.slider.pop.contains(target)
			) {
				return "slider-pop";
			}
			if (this.buttons.some(({ el }) => el.contains(target))) return "button";
			if (this.el.contains(target)) return "strip-root";
			return "none";
		})();
		const openPop = this.eraserPopOpen() ? "eraser" : (this.openInkSlider ?? "none");
		const stuckPressed = [this.pill, ...this.buttons.map((b) => b.el)]
			.filter((el) => el.classList.contains("is-pressed"))
			.map((el) => describeEl(el));
		return (
			`hit=${describeEl(target)} strip-part=${part} ` +
			`hitStyle[${style(target)}] stripStyle[${style(this.el)}] pillStyle[${style(this.pill)}] ` +
			`is-inking=${this.el.classList.contains("is-inking")} ` +
			`is-collapsed=${this.el.classList.contains("is-collapsed")} ` +
			`openPop=${openPop} stuckPressed=${stuckPressed.length ? stuckPressed.join(",") : "none"} ` +
			`activeTool=${this.host.activeTool()}`
		);
	}
}

installMobileToolsBuild(MobileTools.prototype);

installMobileToolsDrag(MobileTools.prototype);
installMobileToolsPaint(MobileTools.prototype);
installMobileToolsLayout(MobileTools.prototype);
installMobileToolsBuildRest(MobileTools.prototype);
installMobileToolsPops(MobileTools.prototype);
