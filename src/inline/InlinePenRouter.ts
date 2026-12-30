import { sideButtonErasesEnabled } from "./TipMode";
import { GuardDecision, ManipulationGuard } from "../input/ManipulationGuard";
import { PalmGate } from "../input/PalmGate";
import { PenSample } from "../input/PointerRouter";
import { visualToNote } from "./ZoomScale";
import { diagnosticsEnabled } from "../diag/DiagSwitch";
import { VelocitySample } from "../input/Fling";

import { type ScrollCarry } from "./AssistScroll";
import { armGuardStyle, disarmGuardStyle } from "./GuardStyle";
import { HOVER_GHOST_MS, PenTrail } from "./PenCursor";
import { InkFeedArbiter } from "./InkFeed";
import type { HeldRaw } from "./InkFeedHeld";
import { penGuardEatsEvent, penGuardReachesTarget, penGuardRoot } from "./PenGuardReach";
import { mouseActsAsPen, toolIsLit } from "./MouseInk";
import { MouseTrail } from "../input/MouseTrail";
import { deviceHasNeverSeenAPen } from "./PenToolsMode";
import { FINGER_INK_PRESSURE } from "./FingerInk";
import { installInlinePenRouterInput } from "./InlinePenRouterInput";
import { armWindowMirror, computedTouchActionNote, disarmWindowMirror, liveChromeDescribers, liveRouters, liveScrollers, liveSuppressedTypes, noteSuppressedNative, tr } from "./InlinePenRouterTrace";
import { installInlinePenRouterNav } from "./InlinePenRouterNav";
import { installInlinePenRouterBind } from "./InlinePenRouterBind";
import type { InlinePenCallbacks } from "./InlinePenCallbacks";
import { installInlinePenRouterEnd } from "./InlinePenRouterEnd";

export type { InlinePenCallbacks } from "./InlinePenCallbacks";

export function bandEraserIntent(
	pointerType: string,
	buttons: number,
	button: number,
	eraserMode: boolean,
	mouseInk: boolean
): boolean {
	const eraserEnd = (buttons & 32) !== 0 || button === 5;
	if (pointerType === "pen") return eraserEnd || eraserMode || (sideButtonErasesEnabled() && (buttons & 2) !== 0);
	if (pointerType === "mouse") return eraserMode && mouseInk && (buttons & 1) !== 0;
	return false;
}

export {
	anyHandOnGlass,
	captureInlinePenTrace,
	clearInlinePenTrace,
	computedTouchActionNote,
	csOf,
	formatInlinePenTrace,
	liveRouters,
	summarizeAcquisitions,
	tr,
	traceSampleBudget,
	traceStripClick,
	traceSurface,
} from "./InlinePenRouterTrace";
export type { TraceCapture, TraceEntry, TraceEnv, TraceSample } from "./InlinePenRouterTrace";

export let guardEnabled = true;

export function isPenGestureGuardEnabled(): boolean {
	return guardEnabled;
}

export function setPenGestureGuardEnabled(on: boolean): void {
	guardEnabled = on;
}

const GUARD_REARM_MS = 1000;

const PEN_HOLD_QUIET_FRAMES = 6;
const PEN_HOLD_AWAY_MS = 500;

interface PenScrollHold {
	overflowX: string;
	overflowXPriority: string;
	overflowY: string;
	overflowYPriority: string;
	gutter: string | null;
	gutterPriority: string;
	raf: number;
	quiet: number;
	awaySince: number | null;
}

function putStyleBack(s: CSSStyleDeclaration, name: string, value: string, priority: string): void {
	if (value) s.setProperty?.(name, value, priority);
	else s.removeProperty?.(name);
}

const OWNED_NATIVE_EVENTS = [
	"mousedown",
	"mousemove",
	"mouseup",
	"click",
	"auxclick",
	"dblclick",
	"dragstart",
	"selectstart",
	"contextmenu",
] as const;

export const OWNERSHIP_TAIL_MS = 350;

export function ownsNativeFallout(opts: {
	activeStroke: boolean;
	now: number;
	ownershipTailUntil: number;
}): boolean {
	return opts.activeStroke || opts.now < opts.ownershipTailUntil;
}

export function suppressNativeFallout(opts: {
	activeStroke: boolean;
	now: number;
	ownershipTailUntil: number;
	fromTouch: boolean;
}): boolean {
	if (opts.activeStroke) return true;
	if (opts.now >= opts.ownershipTailUntil) return false;
	return !opts.fromTouch;
}

export function contextMenuSuppressed(opts: {
	activeStroke: boolean;
	now: number;
	ownershipTailUntil: number;
	pointerType: string | undefined;
	penNear: boolean;
}): boolean {
	if (ownsNativeFallout(opts)) return true;
	if (opts.pointerType === "pen") return true;
	if (opts.penNear) return true;
	return false;
}

export function backstopMayEnd(opts: {
	pointerType: string | undefined;
	scrollerInPath: boolean;
}): boolean {
	if (opts.pointerType !== "pen") return false;
	return !opts.scrollerInPath;
}

export function mouseMayStartOrHover(mouseGranted: boolean, keyboardPaused: boolean): boolean {
	return mouseGranted && !keyboardPaused;
}

export function ownedMouseStroke(
	pointerType: string | undefined,
	pointerId: number,
	activePointerId: number | null,
	activeIsMouse: boolean
): boolean {
	return pointerType === "mouse" && activeIsMouse && activePointerId !== null && pointerId === activePointerId;
}

const NO_ORIGIN_PAN = Object.freeze({ x: 0, y: 0 });

export class InlinePenRouter {
	scrollEl: HTMLElement;
	rectEl: HTMLElement;
	rect: DOMRect;
	mouseStrokeTrail: MouseTrail | null = null;
	readonly mouseTrail = new MouseTrail();
	cb: InlinePenCallbacks;
	private describeChromeFn: ((target: Element | null) => string) | null = null;
	scaleProvider: () => number;
	gate = new PalmGate();

	private claimId: number | null = null;
	private claimIsPen = false;
	get activePenId(): number | null {
		return this.claimId;
	}
	set activePenId(id: number | null) {
		this.claimId = id;
		if (id === null) this.passPenClaim();
	}
	passPenClaim(): void {
		try {
			this.cb?.onPenClaim?.(this.claimId !== null && this.claimIsPen);
		} catch (err) {
			console.error("[handwriting] pen claim callback failed", err);
		}
	}
	get activeIsPen(): boolean {
		return this.claimIsPen;
	}
	set activeIsPen(pen: boolean) {
		this.claimIsPen = pen;
		if (!pen) this.passPenClaim();
	}
	activeIsFinger = false;
	fingerInkBlockedUntilAllLift = false;
	swallowedTouches = new Set<number>();
	paroleId: number | null = null;
	paroleDownX = 0;
	paroleDownY = 0;
	paroleDownAt = 0;
	paroleContactPx = 0;
	paroleOverlapped = false;
	disposers: Array<() => void> = [];
	winEndFn: ((e: Event) => void) | null = null;

	manip: ManipulationGuard;
	guardApplied = false;
	private rearmTimer: number | null = null;
	penScrollHold: PenScrollHold | null = null;
	fingerInkPreparationPending = false;
	private savedTouchAction = "";
	private savedTouchActionKnown = false;
	private savedTouchActionPriority = "";
	guardTouches = new Set<number>();
	touchPos = new Map<number, { x: number; y: number }>();
	pinchStartSpread = 0;
	pinchFocal = { x: 0, y: 0 };
	liveTouchIds = new Set<number>();
	touchLandings = new Map<number, "guarded" | "open" | "held">();
	blockedNativeTouchIds = new Set<number>();
	touchesAtStrokeStart = new Set<number>();
	pinchLive = false;
	assistPointerId: number | null = null;
	assistLastX = 0;
	assistLastY = 0;
	assistMoved = 0;
	scrollCarryX: ScrollCarry | null = null;
	scrollCarryY: ScrollCarry | null = null;
	assistEngaged = false;
	gesturePanned = false;
	assistSamples: VelocitySample[] = [];
	flingRaf = 0;
	flingVx = 0;
	flingVy = 0;
	flingLastT = 0;

	ownershipTailUntil = 0;
	ownershipFn: ((e: Event) => void) | null = null;
	ownershipDisarmTimer: number | null = null;
	private guardRoot: HTMLElement | null = null;
	private suppressedTraced = new Set<string>();

	strokeDownAt = 0;
	claimY: number | null = null;
	claimX = 0;
	claimAt = 0;
	firstRawTraced = false;
	inkFeed = new InkFeedArbiter<HeldRaw>({
		strokeStarted: () => this.bindRawListener(),
		strokeEnded: () => this.unbindRawListener(),
	});
	rawListener: ((ev: Event) => void) | null = null;

	bindRawListener(): void {
		if (this.rawListener) return;
		const h = (ev: Event) => this.pointerRawUpdate(ev as PointerEvent);
		this.rawListener = h;
		this.scrollEl.addEventListener("pointerrawupdate", h, { capture: true });
	}

	unbindRawListener(): void {
		const h = this.rawListener;
		if (!h) return;
		this.rawListener = null;
		this.scrollEl.removeEventListener("pointerrawupdate", h, { capture: true });
	}

	lastTouchAt = Number.NEGATIVE_INFINITY;
	lastPenHoverAt = Number.NEGATIVE_INFINITY;
	penHoverAt = Number.NEGATIVE_INFINITY;
	readonly penTrail = new PenTrail();
	lastHoverTraceAt = Number.NEGATIVE_INFINITY;
	lastHoverButtons = -1;

	penDowns = 0;
	penUps = 0;
	fallbackEnds = 0;
	silentLiftEnds = 0;
	palmsBlocked = 0;

	constructor(
		scrollEl: HTMLElement,
		rectEl: HTMLElement,
		cb: InlinePenCallbacks,
		scaleProvider: () => number = () => 1,
		private guardTouchAction: string = "none",
		readonly originPan: () => { x: number; y: number } = () => NO_ORIGIN_PAN,
		readonly nativeTouchWindow = true
	) {
		this.manip = new ManipulationGuard(nativeTouchWindow);
		this.scrollEl = scrollEl;
		this.rectEl = rectEl;
		this.cb = cb;
		this.scaleProvider = scaleProvider;
		this.rect = rectEl.getBoundingClientRect();
		liveScrollers.add(scrollEl);
		liveRouters.add(this);
		liveSuppressedTypes.add(this.suppressedTraced);
		if (cb.describeChrome) {
			this.describeChromeFn = (target) => cb.describeChrome!(target);
			liveChromeDescribers.add(this.describeChromeFn);
		}
		armWindowMirror(() => [...liveScrollers]);
		this.applyGuard(this.manip.penSignal(), "resting");

		this.bindPointerListeners();
		this.bindBandRoot(scrollEl);

		this.bindStylusTouches();

		this.bindContextMenu();
	}

	armOwnership(): void {
		if (this.ownershipDisarmTimer !== null) {
			window.clearTimeout(this.ownershipDisarmTimer);
			this.ownershipDisarmTimer = null;
		}
		this.suppressedTraced.clear();
		this.guardRoot = penGuardRoot(this.scrollEl);
		if (this.ownershipFn) return;
		const fn = (ev: Event) => {
			const now = performance.now();
			if (
				!penGuardEatsEvent({
					targetInsideSurface: penGuardReachesTarget(this.guardRoot, ev.target),
					penContactLive: ownsNativeFallout({
						activeStroke: this.activePenId !== null,
						now,
						ownershipTailUntil: this.ownershipTailUntil,
					}),
					penHoverLive: this.gate.isPenNear(now),
				})
			) {
				return;
			}
			const fromTouch =
				(ev as PointerEvent).pointerType === "touch" ||
				((ev as UIEvent & { sourceCapabilities?: { firesTouchEvents?: boolean } })
					.sourceCapabilities?.firesTouchEvents ??
					false);
			if (
				!suppressNativeFallout({
					activeStroke: this.activePenId !== null,
					now,
					ownershipTailUntil: this.ownershipTailUntil,
					fromTouch,
				})
			) {
				return;
			}
			this.traceSuppressed(ev.type);
			ev.preventDefault();
			ev.stopPropagation();
		};
		this.ownershipFn = fn;
		for (const type of OWNED_NATIVE_EVENTS) {
			this.winRef.addEventListener(type, fn, { capture: true });
		}
	}

	scheduleOwnershipDisarm(): void {
		this.ownershipTailUntil = performance.now() + OWNERSHIP_TAIL_MS;
		if (this.ownershipDisarmTimer !== null) window.clearTimeout(this.ownershipDisarmTimer);
		this.ownershipDisarmTimer = window.setTimeout(() => {
			this.ownershipDisarmTimer = null;
			this.disarmOwnership();
		}, OWNERSHIP_TAIL_MS + 50);
	}

	disarmOwnership(): void {
		if (!this.ownershipFn) return;
		if (this.activePenId !== null) return;
		for (const type of OWNED_NATIVE_EVENTS) {
			this.winRef.removeEventListener(type, this.ownershipFn, { capture: true });
		}
		this.ownershipFn = null;
	}

	traceSuppressed(type: string): void {
		if (!diagnosticsEnabled()) return;
		noteSuppressedNative();
		if (this.suppressedTraced.has(type)) return;
		this.suppressedTraced.add(type);
		tr("suppressed", null, `${type}: claimed pen gesture owns this interaction`);
	}

	dispose(): void {
		this.blockedNativeTouchIds.clear();
		this.canvasMomentumDisabled = false;
		this.scrollEl.classList.remove("handwriting-no-momentum");
		this.cancelFling();
		this.touchPos.clear();
		this.pinchLive = false;
		liveScrollers.delete(this.scrollEl);
		liveRouters.delete(this);
		liveSuppressedTypes.delete(this.suppressedTraced);
		if (this.describeChromeFn) {
			liveChromeDescribers.delete(this.describeChromeFn);
			this.describeChromeFn = null;
		}
		disarmWindowMirror();
		for (const d of this.disposers) d();
		this.disposers = [];
		this.unbindRawListener();
		this.disarmEndBackstop();
		this.restoreGuardStyle();
		if (this.ownershipDisarmTimer !== null) {
			window.clearTimeout(this.ownershipDisarmTimer);
			this.ownershipDisarmTimer = null;
		}
		this.activePenId = null;
		this.activeIsFinger = false;
		this.disarmOwnership();
	}

	private armedTouchAction(): string {
		return (this.cb.pinchZoom?.() ?? true) ? this.guardTouchAction : "pinch-zoom";
	}

	applyGuard(d: GuardDecision, why: string): void {
		if (!guardEnabled) {
			this.restoreGuardStyle();
			return;
		}
		const penCame = why === "pen-down" || why === "pen-hover";
		if (penCame && this.liveTouchIds.size > 0 && (!this.guardApplied || this.heldTouchDown())) this.holdNativeScroll(why);
		if (d.cancelRearm && this.rearmTimer !== null) {
			window.clearTimeout(this.rearmTimer);
			this.rearmTimer = null;
		}
		if (d.scheduleRearm) {
			if (this.rearmTimer !== null) window.clearTimeout(this.rearmTimer);
			this.rearmTimer = window.setTimeout(() => {
				this.rearmTimer = null;
				this.applyGuard(this.manip.rearm(), "rearm");
			}, GUARD_REARM_MS);
		}
		const wantNone = d.touchAction === "none";
		if (wantNone && !this.guardApplied) {
			this.captureRootTouchAction();
			this.guardApplied = true;
			armGuardStyle(this.scrollEl, this.armedTouchAction());
			tr("guard", null, `touch-action: none (${why})`);
		} else if (!wantNone && this.guardApplied) {
			this.guardApplied = false;
			disarmGuardStyle(this.scrollEl, this.savedTouchAction);
			tr("guard", null, `touch-action restored (${why})${computedTouchActionNote("scroller", this.scrollEl)}`);
		}
		this.syncRootTouchAction();
	}

	restoreGuardStyle(): void {
		if (this.rearmTimer !== null) {
			window.clearTimeout(this.rearmTimer);
			this.rearmTimer = null;
		}
		if (this.guardApplied) {
			this.guardApplied = false;
			disarmGuardStyle(this.scrollEl, this.savedTouchAction);
			tr("guard", null, "touch-action restored (guard disabled/disposed)");
		}
		this.releaseNativeScroll("guard disabled/disposed");
		this.syncRootTouchAction();
	}

	holdNativeScroll(why: string): void {
		if (this.penScrollHold) return;
		const el = this.scrollEl;
		if (el.scrollHeight <= el.clientHeight && el.scrollWidth <= el.clientWidth) return;
		const s = el.style;
		const bar = el.offsetWidth - el.clientWidth - 2 * el.clientLeft;
		const hold: PenScrollHold = {
			overflowX: s.getPropertyValue?.("overflow-x") ?? "",
			overflowXPriority: s.getPropertyPriority?.("overflow-x") ?? "",
			overflowY: s.getPropertyValue?.("overflow-y") ?? "",
			overflowYPriority: s.getPropertyPriority?.("overflow-y") ?? "",
			gutter: bar > 0 ? (s.getPropertyValue?.("scrollbar-gutter") ?? "") : null,
			gutterPriority: s.getPropertyPriority?.("scrollbar-gutter") ?? "",
			raf: 0,
			quiet: 0,
			awaySince: null,
		};
		this.penScrollHold = hold;
		for (const id of this.liveTouchIds) if (this.touchLandings.get(id) === "open") this.touchLandings.set(id, "held");
		if (hold.gutter !== null) s.setProperty?.("scrollbar-gutter", "stable", "important");
		s.setProperty?.("overflow-x", "hidden", "important");
		s.setProperty?.("overflow-y", "hidden", "important");
		tr("guard", null, `native scroll held (${why}): a touch is down in the open window`);
		const tick = (): void => {
			if (this.penScrollHold !== hold) return;
			const now = performance.now();
			hold.quiet = this.liveTouchIds.size === 0 && this.activePenId === null ? hold.quiet + 1 : 0;
			hold.awaySince = this.activePenId !== null || this.gate.isPenNear(now) ? null : (hold.awaySince ?? now);
			if (hold.quiet >= PEN_HOLD_QUIET_FRAMES) this.releaseNativeScroll("pen up and hand off");
			else if (hold.awaySince !== null && now - hold.awaySince >= PEN_HOLD_AWAY_MS) this.releaseNativeScroll("pen-gone");
			else hold.raf = window.requestAnimationFrame(tick);
		};
		hold.raf = window.requestAnimationFrame(tick);
	}

	releaseNativeScroll(why: string): void {
		const hold = this.penScrollHold;
		if (!hold) return;
		this.penScrollHold = null;
		window.cancelAnimationFrame(hold.raf);
		const s = this.scrollEl.style;
		putStyleBack(s, "overflow-x", hold.overflowX, hold.overflowXPriority);
		putStyleBack(s, "overflow-y", hold.overflowY, hold.overflowYPriority);
		if (hold.gutter !== null) putStyleBack(s, "scrollbar-gutter", hold.gutter, hold.gutterPriority);
		tr("guard", null, `native scroll hold released (${why})`);
	}

	noteTouchLanded(id: number): void {
		for (const k of this.touchLandings.keys()) if (!this.liveTouchIds.has(k)) this.touchLandings.delete(k);
		this.touchLandings.set(id, this.guardApplied ? "guarded" : "open");
	}

	heldTouchDown(): boolean {
		for (const [id, how] of this.touchLandings) if (how === "held" && this.liveTouchIds.has(id)) return true;
		return false;
	}

	captureRootTouchAction(): void {
		if (this.savedTouchActionKnown) return;
		this.savedTouchAction = this.scrollEl.style.touchAction;
		this.savedTouchActionPriority = this.scrollEl.style.getPropertyPriority?.("touch-action") ?? "";
		this.savedTouchActionKnown = true;
	}

	syncRootTouchAction(): void {
		if (!this.savedTouchActionKnown) return;
		const owned = this.canvasMomentumDisabled || this.guardApplied;
		const touchAction = this.canvasMomentumDisabled ? "none" : this.guardApplied ? this.armedTouchAction() : this.savedTouchAction;
		if (this.scrollEl.style.touchAction !== touchAction) this.scrollEl.setCssStyles({ touchAction });
		if (!owned && this.savedTouchActionPriority) this.scrollEl.style.setProperty("touch-action", this.savedTouchAction, this.savedTouchActionPriority);
	}

	canvasMomentumDisabled = false;

	overscrollPullX = 0;
	overscrollPullY = 0;

	assistGateReadout: { assistThisGesture: boolean; guardEnabled: boolean; edgeStart: boolean; took: boolean } =
		{ assistThisGesture: false, guardEnabled: false, edgeStart: false, took: false };

	get isStroking(): boolean {
		return this.activePenId !== null;
	}

	get hasActiveNavigation(): boolean {
		return this.guardTouches.size > 0 || this.pinchLive || this.assistPointerId !== null || this.flingRaf !== 0;
	}

	anyGateBlocksNewTouch(now: number): boolean {
		const leaveEndsHold = this.cb.penLeaveEndsHoverHold?.() ?? false;
		for (const r of liveRouters) if (r.gate.blocksNewTouch(now, leaveEndsHold)) return true;
		return false;
	}

	static rootGateBlocksNewTouch(root: Node, now: number): boolean {
		for (const r of liveRouters) if (root.contains(r.scrollEl)) return r.anyGateBlocksNewTouch(now);
		return false;
	}

	anyPenStrokeActive(): boolean {
		for (const r of liveRouters) if (r.gate.isPenStrokeActive) return true;
		return false;
	}

	anyPenDown(): boolean {
		for (const r of liveRouters) if (r.activePenId !== null) return true;
		return false;
	}

	anyPenWithin(now: number, ms: number): boolean {
		for (const r of liveRouters) if (r.gate.penLiftedWithin(now, ms)) return true;
		return false;
	}

	anyPenClaimed(): boolean {
		for (const r of liveRouters) if (r.activePenId !== null && r.activeIsPen) return true;
		return false;
	}

	finishStrandedPenStroke(): void {
		if (this.activePenId === null || !this.activeIsPen) return;
		this.finishActiveStroke();
	}

	voidParoleOnPenDown(e: PointerEvent): void {
		if (this.paroleId === null || this.paroleOverlapped) return;
		this.paroleOverlapped = true;
		tr("guard", e, `parole voided: pen landed while touch ${this.paroleId} was down (palm for life)`);
	}

	handOnGlass(): boolean {
		if (this.guardTouches.size > 0 || this.swallowedTouches.size > 0) return true;
		if (this.activePenId !== null && this.activeIsPen) return true;
		return performance.now() - this.penHoverAt <= HOVER_GHOST_MS;
	}

	predictedSamples(e: PointerEvent): PenSample[] {
		const pe = e as PointerEvent & { getPredictedEvents?: () => PointerEvent[] };
		if (typeof pe.getPredictedEvents !== "function") return [];
		try {
			return pe.getPredictedEvents().map((p) => this.sampleFrom(p));
		} catch {
			return [];
		}
	}

	refreshRect(): void {
		this.rect = this.rectEl.getBoundingClientRect();
	}

	get winRef(): Window {
		return this.scrollEl.ownerDocument?.defaultView ?? window;
	}

	mouseActsAsPen(e: PointerEvent): boolean {
		return mouseActsAsPen(e.pointerType, toolIsLit(!this.penOff()), deviceHasNeverSeenAPen());
	}

	mouseMayStartOrHover(e: PointerEvent): boolean {
		return mouseMayStartOrHover(this.mouseActsAsPen(e), this.penOff());
	}

	ownedMouseStroke(e: PointerEvent): boolean {
		return ownedMouseStroke(e.pointerType, e.pointerId, this.activePenId, !this.activeIsPen && !this.activeIsFinger);
	}

	penOff(): boolean {
		return this.cb.penOff?.() ?? false;
	}

	clientPointForSample(sample: PenSample): { x: number; y: number } {
		const scale = this.scaleProvider(), pan = this.originPan?.();
		return { x: this.rect.left + sample.x * scale + (pan && Number.isFinite(pan.x) ? pan.x : 0),
			y: this.rect.top + sample.y * scale + (pan && Number.isFinite(pan.y) ? pan.y : 0) };
	}

	sampleAt(e: PointerEvent): PenSample {
		return this.sampleFrom(e);
	}

	sampleFrom(e: PointerEvent): PenSample {
		const scale = this.scaleProvider();
		const pan = this.originPan?.();
		const panX = pan && Number.isFinite(pan.x) ? pan.x : 0;
		const panY = pan && Number.isFinite(pan.y) ? pan.y : 0;
		return {
			x: visualToNote(e.clientX - this.rect.left - panX, scale),
			y: visualToNote(e.clientY - this.rect.top - panY, scale),
			pressure:
				e.pointerType === "touch"
					? FINGER_INK_PRESSURE
					: e.pressure > 0
					? e.pressure
					: e.pointerType === "pen"
						? 0
						: 0.5,
			timestamp: e.timeStamp,
			tiltX: e.tiltX,
			tiltY: e.tiltY,
		};
	}
}

export function finishLiveStrokesOnHide(win?: Window): void {
	for (const r of [...liveRouters]) if (win === undefined || r.winRef === win) r.finishActiveStroke();
}

installInlinePenRouterNav(InlinePenRouter.prototype);
installInlinePenRouterBind(InlinePenRouter.prototype);
installInlinePenRouterEnd(InlinePenRouter.prototype);
installInlinePenRouterInput(InlinePenRouter.prototype);
