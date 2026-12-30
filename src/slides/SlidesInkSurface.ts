import { SlidesInkHistory } from "./SlidesInkHistory";
import { slideActionAvailable, type SlidesAction, type SlidesActions, type SlidesStatus } from "./SlidesActions";

import { CameraState } from "../camera/coordinates";
import { diagnosticsEnabled } from "../diag/DiagSwitch";
import {
	PalmShield,
} from "../input/PalmShield";
import { MAX_BACKING_AREA } from "../inline/ZoomScale";
import { DEFAULT_PEN, HIGHLIGHTER_PEN, PenStyle } from "../ink/PenStyle";
import { InkStroke, InkTool } from "../ink/Stroke";
import { StrokeBuilder } from "../ink/StrokeBuilder";
import { TailRenderer } from "../ink/TailRenderer";
import { WetInkRenderer } from "../ink/WetInkRenderer";
import { PageData } from "../model/PageData";
import type { ExternalAdoptionPrep, LoadResult, PreparedExternalAdoption } from "../persistence/PageStore";
import { SlidesMoveTrace } from "./SlidesMoveTrace";
import { type StoredSlide } from "./SlidesSections";
import {
	IDLE_SESSION,
	type StrokeSession,
} from "./SlidesStrokeSession";
import { beforeCopyEdit, installSlidesPersistence } from "./SlidesPersistence";
import { installSlidesPenGuards } from "./SlidesPenGuards";
import { installSlidesMount } from "./SlidesMount";
import { installSlidesPointerPath } from "./SlidesPointerPath";
import { installSlidesBind } from "./SlidesBind";
import { FOLLOW_TIMEOUT_MS, installSlidesTransition, type SlidesFollow } from "./SlidesTransition";
import { describe, log, now } from "./SlidesController";
import { tl } from "../i18n/tl";

export const COMMITTED_CLASS = "handwriting-slides-ink";
export const WET_CLASS = "handwriting-slides-ink-wet";
export const TAIL_CLASS = "handwriting-slides-tail";

export const SLIDES_DESYNCHRONIZED = false;

export const BLACK_DECK_LINK = 'link[href*="/lib/reveal/black.css"]';
export const WHITE_DECK_LINK = 'link[href*="/lib/reveal/white.css"]';

export interface HeadLike {
	querySelector?(selectors: string): unknown;
}

export function opaqueRgb(value: unknown): { r: number; g: number; b: number } | null {
	if (typeof value !== "string") return null;
	const m = /^rgba?\(([^)]*)\)$/i.exec(value.trim());
	if (!m) return null;
	const parts = m[1]!
		.replace(/\//g, " ")
		.split(/[\s,]+/)
		.filter((p) => p !== "");
	if (parts.length !== 3 && parts.length !== 4) return null;
	if (parts.length === 4) {
		const a = parts[3]!;
		const alpha = a.endsWith("%") ? Number(a.slice(0, -1)) / 100 : Number(a);
		if (!Number.isFinite(alpha) || alpha < 1) return null;
	}
	const chans: number[] = [];
	for (let i = 0; i < 3; i++) {
		const p = parts[i]!;
		if (p.endsWith("%")) return null;
		const n = Number(p);
		if (!Number.isFinite(n)) return null;
		chans.push(Math.min(255, Math.max(0, Math.round(n))));
	}
	return { r: chans[0]!, g: chans[1]!, b: chans[2]! };
}

export interface SlideNib {
	tool: InkTool;
	color: string;
	width: number;
}

export interface SlidesInkHost {
	recovery?: import("./SlidesRecovery").SlideRecovery | null;
	mountTools?(parent: HTMLElement, actions: SlidesActions): () => void;
	candidatePaths?(): string[];
	activeFilePath?(): string | null;
	documents?(): Document[];
	onDocumentChange?(cb: () => void): () => void;
	readSource(path: string): Promise<string | null>;
	sourceFile?(path: string): import("obsidian").TFile | null;
	readPageId(path: string): string | null;
	duplicateLockedWith?(path: string): string | null;
	claimId(path: string, proposedId: string): Promise<{ pageId: string; futureVersion?: number }>;
	newPageId(): string;
	loadSidecar(sidecarId: string, options?: { reloadRead?: boolean }): Promise<LoadResult | null>;
	scheduleSidecar(sidecarId: string, page: PageData): void;
	hasQueuedSidecar?(sidecarId: string): boolean;
	sidecarThere?(sidecarId: string): Promise<boolean>;
	prepareExternalAdoption?(sidecarId: string, outgoing: PageData, again?: boolean): Promise<ExternalAdoptionPrep>;
	acceptExternalAdoption?(prepared: PreparedExternalAdoption): void;
	saveSidecarNow(sidecarId: string, page: PageData): Promise<void>;
	nib(): SlideNib;
	eraserRadiusPx(): number;
	eraseWholeStrokes(): boolean;
	penReticle?(): boolean;
	notify(message: string): void;
	buildId: string;
}

export interface SectionLike {
	classList: { contains(token: string): boolean };
}

export function presentIndex(sections: readonly SectionLike[]): number {
	for (let i = 0; i < sections.length; i++) {
		if (sections[i]!.classList.contains("present")) return i;
	}
	return -1;
}

export interface ScreenRect {
	left: number;
	top: number;
	width: number;
	height: number;
}

export function slideScale(rect: ScreenRect, layoutWidth: number): number {
	if (!Number.isFinite(rect.width) || !Number.isFinite(layoutWidth)) return 1;
	if (layoutWidth <= 0 || rect.width <= 0) return 1;
	return rect.width / layoutWidth;
}

export function insideRect(clientX: number, clientY: number, rect: ScreenRect): boolean {
	return (
		clientX >= rect.left &&
		clientX <= rect.left + rect.width &&
		clientY >= rect.top &&
		clientY <= rect.top + rect.height
	);
}

export interface SlidePoint {
	x: number;
	y: number;
}

export function mapScreenToSlide(
	clientX: number,
	clientY: number,
	rect: ScreenRect,
	layoutWidth: number
): SlidePoint;
export function mapScreenToSlide(
	clientX: number,
	clientY: number,
	rect: ScreenRect,
	layoutWidth: number,
	out: SlidePoint
): SlidePoint;
export function mapScreenToSlide(
	clientX: number,
	clientY: number,
	rect: ScreenRect,
	layoutWidth: number,
	out?: SlidePoint
): SlidePoint {
	const k = slideScale(rect, layoutWidth);
	const x = (clientX - rect.left) / k;
	const y = (clientY - rect.top) / k;
	if (!out) return { x, y };
	out.x = x;
	out.y = y;
	return out;
}

export function slideCamera(deck: ScreenRect, viewport: ScreenRect, k: number): CameraState {
	const zoom = k > 0 && Number.isFinite(k) ? k : 1;
	return {
		x: -(deck.left - viewport.left) / zoom,
		y: -(deck.top - viewport.top) / zoom,
		zoom,
	};
}

export function slidesBackingScale(cssWidth: number, cssHeight: number, dpr: number): number {
	const d = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
	const px = cssWidth * cssHeight;
	if (!Number.isFinite(px) || px <= 0) return d;
	return px * d * d <= MAX_BACKING_AREA ? d : Math.sqrt(MAX_BACKING_AREA / px);
}

export {
	claimsContact,
	contactBecameStroke,
	eraserHitsInSlide,
	eraserIntent,
	isEraserContact,
	isPenHoverEvent,
	PALM_CONTACT_SWALLOW_PX,
	palmShapedContact,
	partialEraseInSlide,
	PEN_CONTACT_GUARDED_EVENTS,
	PEN_GUARD_TAIL_MS,
	PEN_GUARDED_EVENTS,
	PEN_NEAR_TAIL_MS,
	PEN_RELEASE_TAIL_MS,
	penIsNear,
	slideEraseCircle,
	suppressDeckContextMenu,
	swallowDuringPenContact,
	TAP_MS,
	TAP_SLOP_PX,
	withinPalmReleaseTail,
} from "./SlidesContact";
export type {
	SlideEraseCircle,
} from "./SlidesContact";

export {
	NOTE_CHECK_CHARS,
	NOTE_CHECK_COVERAGE_DENOMINATOR,
	NOTE_CHECK_COVERAGE_NUMERATOR,
	NOTE_CHECK_NEEDLE_CHARS,
	SLIDES_SIDECAR_SUFFIX,
	deckSectionText,
	keptSlides,
	noteMatchesDeck,
	pageOfSlide,
	remapSlides,
	remapStrokes,
	sectionHash,
	sectionHashes,
	slideOfPage,
	slidesSidecarId,
	splitSlideSections,
} from "./SlidesSections";
export type { DeckSectionEl, StoredSlide } from "./SlidesSections";

export {
	IDLE_SESSION,
	SILENT_LIFT_QUIET_MS,
	STROKE_HOLD_MS,
	silentLift,
	strokeSessionReducer,
} from "./SlidesStrokeSession";
export type {
	StrokeEndReason,
	StrokeSession,
	StrokeSessionEvent,
	StrokeSessionStep,
} from "./SlidesStrokeSession";

export interface RestedContact {
	readonly pointerId: number;
	readonly erasing: boolean;
	readonly nib: SlideNib | null;
	readonly start: { x: number; y: number; t: number; pressure: number } | null;
	readonly promoted: boolean;
}


export interface DeckGeometry {
	rect: ScreenRect;
	k: number;
	layoutWidth: number;
	camera: CameraState;
}

export interface Layers {
	highlightGroup: HTMLElement;
	highlight: HTMLCanvasElement;
	highlightCtx: CanvasRenderingContext2D;
	wetTool: InkTool;
	committed: HTMLCanvasElement;
	ctx: CanvasRenderingContext2D;
	wetCanvas: HTMLCanvasElement;
	wet: WetInkRenderer;
	tailCanvas: HTMLCanvasElement;
	tail: TailRenderer;
	index: number;
	cssWidth: number;
	cssHeight: number;
}

export class SlidesDeck implements SlidesActions {
	sourceUncertain = false;
	actionsReadBlocked = false;
	private actionRevision = 0;
	readonly history = new SlidesInkHistory();
	gestureBefore: { index: number; strokes: InkStroke[] } | null = null;
	readonly actionListeners = new Set<() => void>();
	get ownerDocument(): Document { return this.revealEl.ownerDocument; }
	status(): SlidesStatus {
		const live = !this.disposed && this._container.isConnected !== false;
		const index = this.layers?.index ?? -1;
		return { revision: this.actionRevision, pendingGesture: this.session.phase === "drawing" && this.penStroke, live, mutable: live && index >= 0 && this.loaded && !this.loadInFlight &&
			!this.claimInFlight && !this.futureLocked && !this.noteMismatch && !!this.path && !this.sourceUncertain && !this.actionsReadBlocked, index,
			currentCount: this.strokes.get(index)?.length ?? 0, totalCount: this.totalStrokes(),
			undoLabel: this.history.undoLabel, redoLabel: this.history.redoLabel };
	}
	finishGesture(): void {
		if (this.disposed) return;
		this.hideEraserCursor();
		this.endStrokeForSlideChange();
	}
	repaintSettings(): void { if (!this.disposed) this.repaint(); }
	onChange(fn: () => void): () => void { this.actionListeners.add(fn); return () => { this.actionListeners.delete(fn); }; }
	actionsChanged(): void { this.actionRevision++; for (const fn of this.actionListeners) fn(); }
	run(action: SlidesAction): boolean {
		if (!this.status().mutable) return false;
		this.finishGesture();
		const status = this.status();
		if (!slideActionAvailable(status, action)) return false;
		const capture = beforeCopyEdit(this, action === "clear-current" ? "clear" : action, status.index);
		let label: string | null;
		if (action === "undo" || action === "redo") {
			label = this.history[action](this.strokes);
		} else {
			const indexes = action === "clear-all" ? [...this.strokes.keys()] : [status.index];
			label = action === "clear-all" ? tl("Clear all presentation ink") : tl("Clear ink on slide {index}", { index: status.index + 1 });
			const changes = indexes.map(index => ({ index, before: this.strokes.get(index) ?? [], after: [] }));
			if (!this.history.record(label, changes)) return false;
			for (const index of indexes) this.strokes.delete(index);
		}
		if (!label) return false;
		capture?.();
		this.repaint();
		this.persist();
		this.actionsChanged();
		this.host.notify(tl("Handwriting: {value}{label}", { value: action === "undo" ? tl("Undid ") : action === "redo" ? tl("Redid ") : "", label }));
		return true;
	}
	recordGesture(label: string): void {
		const before = this.gestureBefore;
		this.gestureBefore = null;
		if (before) this.history.record(tl("{label} on slide {index}", { label, index: before.index + 1 }), [{ index: before.index, before: before.strokes, after: this.strokes.get(before.index) ?? [] }]);
		this.actionsChanged();
	}

	readonly strokes = new Map<number, InkStroke[]>();
	layers: Layers | null = null;
	follow: SlidesFollow | null = null;
	followTimeoutMs = FOLLOW_TIMEOUT_MS;
	deckDark: boolean | null = null;
	remounting = false;
	mediaQuery: MediaQueryList | null = null;
	mediaFn: (() => void) | null = null;
	watchedDpr = Number.NaN;
	readonly disposers: Array<() => void> = [];
	builder: StrokeBuilder | null = null;
	activeStyle: PenStyle | null = null;
	session: StrokeSession = IDLE_SESSION;
	holdTimer: number | null = null;
	quietTimer: number | null = null;
	contactGuardArmed = false;
	penContactPending = false;
	awaitingPresent = false;
	disposed = false;
	deckFocusLogged = false;
	penContact = false;
	penStroke = false;
	capturedContact = false;
	contactStart: { x: number; y: number; t: number; pressure: number } | null = null;
	contactNib: SlideNib | null = null;
	restedContact: RestedContact | null = null;
	penGuardRelease: number | null = null;
	penGuardTail: number | null = null;
	guardPointerId: number | null = null;
	lastPenHoverAt = -Infinity;
	lastPenLiftAt = -Infinity;
	readonly palmShield = new PalmShield();
	palmShieldLive = false;
	lastPointerAt = 0;
	geom: DeckGeometry | null = null;
	readonly samplePoint: SlidePoint = { x: 0, y: 0 };
	readonly moveTrace = new SlidesMoveTrace({
		now: () => now(),
		requestAnimationFrame: (fn) => this.win().requestAnimationFrame(fn),
		cancelAnimationFrame: (h) => this.win().cancelAnimationFrame(h),
	});
	erasing = false;
	erasedCount = 0;
	eraseDirty = false;
	eraseFrame: number | null = null;
	eraserEl: HTMLElement | null = null;
	eraserShown = false;
	eraserHover: "pen" | "mouse" | null = null;
	eraserHoverAt = -Infinity;
	eraserWatch: number | null = null;
	eraserAt: { x: number; y: number; radiusPx: number } | null = null;
	eraserCheck: number | null = null;

	path: string | null = null;
	pageId: string | null = null;
	sidecarId: string | null = null;
	basePage: PageData | null = null;
	hashes: string[] = [];
	retainedSlides = new Map<number, StoredSlide>();
	visualSlots = new Map<number, number>();
	deckSize: { width: number; height: number } | null = null;
	claimInFlight: Promise<void> | null = null;
	loadInFlight: Promise<void> | null = null;
	initialLoadFailed = false;
	draining = false;
	teardownDrain: Promise<void> | null = null;
	memoryOnlyLogged = false;
	noteMismatch = false;
	saveFailureNoticed = false;
	readOnlyNoticed = false;
	futureLocked = false;
	reloadDamaged = false;
	coldReadPending = false;
	transientSince: number | null = null;
	transientNoticed = false;
	reloadAfterStroke: (() => void) | null = null;
	adoptedIds = new Set<string>();
	queuedIds = new Set<string>();
	loaded = false;
	saveAfterLoad = false;
	dirty = false;

	constructor(
		private readonly _container: HTMLElement,
		readonly revealEl: HTMLElement,
		readonly slidesEl: HTMLElement,
		readonly host: SlidesInkHost
	) {
		if (diagnosticsEnabled()) {
			log(
				`deck found: container ${describe(_container)}, reveal ${describe(revealEl)}, ` +
					`slides ${describe(slidesEl)}, ${this.sections().length} section(s)`
			);
		}
		this.bind();
		this.remount();
		const win = this.revealEl.ownerDocument.defaultView ?? window;
		const raf1 = win.requestAnimationFrame(() => {
			const raf2 = win.requestAnimationFrame(() => this.remount());
			this.disposers.push(() => win.cancelAnimationFrame(raf2));
		});
		this.disposers.push(() => win.cancelAnimationFrame(raf1));
		this.path = this.host.candidatePaths ? null : (this.host.activeFilePath?.() ?? null);
		const unmountTools = this.host.mountTools?.(this._container, this);
		if (unmountTools) this.disposers.push(unmountTools);
		if (diagnosticsEnabled()) log(`file resolved: ${this.path ?? "none"}`);
		void this.startInitialLoad();
		win.setTimeout(() => {
			if (this.disposed) return;
			this.ensureDeckFocused();
		}, 0);
	}

	sections(): HTMLElement[] {
		return Array.from(this.slidesEl.children).filter(
			(el): el is HTMLElement => el.tagName.toLowerCase() === "section"
		);
	}

	readonly onDeckTouchStart = (ev: Event): void => {
		if (!this.penContactPending) return;
		ev.preventDefault();
	};

	style(nib: SlideNib): PenStyle {
		const base = nib.tool === "highlighter" ? HIGHLIGHTER_PEN : DEFAULT_PEN;
		return { ...base, color: nib.color, baseWidth: nib.width };
	}

	owns(container: Node): boolean {
		return this._container === container;
	}

	get container(): HTMLElement {
		return this._container;
	}
}

installSlidesPersistence(SlidesDeck.prototype);
installSlidesPenGuards(SlidesDeck.prototype);
installSlidesMount(SlidesDeck.prototype);
installSlidesPointerPath(SlidesDeck.prototype);
installSlidesBind(SlidesDeck.prototype);
installSlidesTransition(SlidesDeck.prototype);

export {
	activeSlidesActions,
	describe,
	drains,
	finishSlidesGesture,
	isTextEntryElement,
	log,
	now,
	onSlidesCssChange,
	reloadSlidesExternal,
	scanForSlides,
	setSlidesInk,
	settleSlidesInk,
	slidesInkEnabled,
	slidesParkedInk,
	slidesReloadCandidate,
} from "./SlidesController";
