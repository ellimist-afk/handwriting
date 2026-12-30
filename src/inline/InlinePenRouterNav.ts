import { noteToVisual, visualToNote } from "./ZoomScale";
import { flingStep, releaseVelocity } from "../input/Fling";
import { carryFrom, carryPinned, carryStep, scrollGrid } from "./AssistScroll";
import { pinchEngaged, pinchMidpoint, pinchRatio, pinchSpread } from "./PinchScale";
import { tr } from "./InlinePenRouterTrace";
import { installMethods } from "./InstallMethods";
import type { InlinePenRouter } from "./InlinePenRouter";
import { weScroll } from "./WhoScrolls";

declare module "./InlinePenRouter" {
	interface InlinePenRouter {
		beginPinch(e: PointerEvent): void;
		startPinch(e: PointerEvent): void;
		pinchCentroid(): { x: number; y: number };
		rebasePinch(): void;
		updatePinch(e: PointerEvent): boolean;
		endPinch(e: PointerEvent | null, centroid?: { x: number; y: number }): void;
		prepareFingerInk(): void;
		fingerInkContactActive(): boolean;
		finishFingerInkPreparation(): void;
		setCanvasMomentumDisabled(on: boolean): void;
		beginAssist(e: Pick<PointerEvent, "pointerId" | "clientX" | "clientY">): void;
		yieldAssistToHost(pointerId: number): void;
		palmStopsPan(pointerId: number): void;
		cameraTransformChanged(): void;
		assistMove(e: PointerEvent): boolean;
		endAssist(e: PointerEvent): boolean;
		startFling(vx: number, vy: number): void;
		regularPanActive?: boolean;
		onNativePan?: () => void;
		fingerLeads?: () => void;
		panRegularPage?: (dx: number, dy: number) => { pullX: number; pullY: number; xPinned: boolean; yPinned: boolean } | null;
		carryScrollBy(dx: number, dy: number): ReturnType<typeof carryScrollBy>;
		accrueOverscrollPull(refusedNoteX: number, refusedNoteY: number, scale: number): void;
		releaseOverscrollPull(): void;
		liftAgainstAnEnd(): boolean;
		dragBeginsAgainstAnEnd(): boolean;
		cancelFling(): void;
	}
}

const CANVAS_FLING_TAU_MS = 200;

const ASSIST_SLOP_PX = 8;


	function beginPinch(this: InlinePenRouter, e: PointerEvent): void {
		const pts = [...this.touchPos.values()];
		if (pts.length !== 2) return;
		this.cancelFling();
		if (this.assistPointerId !== null) {
			this.assistPointerId = null;
			this.assistEngaged = false;
			this.assistSamples = [];
		}
		this.applyGuard(this.manip.pinchStart(), "pinch");
		this.pinchStartSpread = pinchSpread(pts[0]!, pts[1]!);
		this.pinchFocal = pinchMidpoint(pts[0]!, pts[1]!);
		if (this.pinchLive) {
			this.pinchLive = false;
			this.cb.onPinch("end", 1, this.pinchCentroid());
			tr("guard", e, "pinch re-armed: ended the live one first");
		}
		this.pinchLive = false;
		tr("guard", e, `pinch watched (spread ${this.pinchStartSpread.toFixed(0)}px)`);
	}

	function startPinch(this: InlinePenRouter, e: PointerEvent): void {
		this.beginPinch(e);
		if (this.touchPos.size !== 2) return;
		this.pinchLive = true;
		this.cb.onPinch("start", 1, this.pinchCentroid());
		tr("guard", e, "pinch engaged");
	}

	function pinchCentroid(this: InlinePenRouter): { x: number; y: number } {
		const pts = [...this.touchPos.values()];
		if (pts.length === 2) this.pinchFocal = pinchMidpoint(pts[0]!, pts[1]!);
		return { ...this.pinchFocal };
	}

	function rebasePinch(this: InlinePenRouter): void {
		if (this.pinchLive || this.touchPos.size !== 2) return;
		const pts = [...this.touchPos.values()];
		this.pinchStartSpread = pinchSpread(pts[0]!, pts[1]!);
		this.pinchFocal = pinchMidpoint(pts[0]!, pts[1]!);
	}

	function updatePinch(this: InlinePenRouter, e: PointerEvent): boolean {
		if (this.anyPenDown()) {
			this.rebasePinch();
			return false;
		}
		if (this.touchPos.size !== 2) return false;
		const pts = [...this.touchPos.values()];
		const spread = pinchSpread(pts[0]!, pts[1]!);
		if (!this.pinchLive) {
			if (!pinchEngaged(this.pinchStartSpread, spread)) return false;
			this.pinchLive = true;
			this.cb.onPinch("start", 1, this.pinchCentroid());
			tr("guard", e, "pinch engaged");
		}
		this.cb.onPinch("move", pinchRatio(this.pinchStartSpread, spread), this.pinchCentroid());
		return true;
	}

	function endPinch(this: InlinePenRouter, e: PointerEvent | null, centroid?: { x: number; y: number }): void {
		if (!this.pinchLive) return;
		this.pinchLive = false;
		this.cb.onPinch("end", 1, centroid ?? this.pinchCentroid());
		tr("guard", e, "pinch released");
	}

	function prepareFingerInk(this: InlinePenRouter): void {
		if (!(this.cb.fingerInk?.() ?? false)) {
			this.fingerInkPreparationPending = false;
			return;
		}
		if (this.fingerInkContactActive()) {
			this.fingerInkPreparationPending = true;
			return;
		}
		this.fingerInkPreparationPending = false;
		this.cancelFling();
		this.gesturePanned = false;
		this.applyGuard(this.manip.penSignal(), "finger-ink-selected");
	}

	function fingerInkContactActive(this: InlinePenRouter): boolean {
		return (
			this.activePenId !== null ||
			this.guardTouches.size > 0 ||
			this.swallowedTouches.size > 0 ||
			this.liveTouchIds.size > 0
		);
	}

	function finishFingerInkPreparation(this: InlinePenRouter): void {
		if (!this.fingerInkPreparationPending || this.fingerInkContactActive()) return;
		if (!(this.cb.fingerInk?.() ?? false)) {
			this.fingerInkPreparationPending = false;
			return;
		}
		this.fingerInkPreparationPending = false;
		this.cancelFling();
		this.gesturePanned = false;
		this.applyGuard(this.manip.penSignal(), "finger-ink-selected-after-touch");
	}

	function setCanvasMomentumDisabled(this: InlinePenRouter, on: boolean): void {
		if (on === this.canvasMomentumDisabled) {
			this.syncRootTouchAction();
			return;
		}
		if (on) this.captureRootTouchAction();
		this.canvasMomentumDisabled = on;
		this.scrollEl.classList.toggle("handwriting-no-momentum", on);
		this.syncRootTouchAction();
		if (on) {
			this.cancelFling();
			this.scrollEl.scrollTo({ left: this.scrollEl.scrollLeft, top: this.scrollEl.scrollTop, behavior: "instant" });
		}
	}

	function beginAssist(this: InlinePenRouter, e: Pick<PointerEvent, "pointerId" | "clientX" | "clientY">): void {
		this.cb.onViewportInput?.();
		this.cancelFling();
		this.assistSamples = [];
		this.assistPointerId = e.pointerId;
		this.assistLastX = e.clientX;
		this.assistLastY = e.clientY;
		this.assistMoved = 0;
		this.assistEngaged = false;
		this.scrollCarryX = null;
		this.scrollCarryY = null;
		this.fingerLeads?.();
	}

	function yieldAssistToHost(this: InlinePenRouter, pointerId: number): void {
		this.releaseOverscrollPull();
		this.cancelFling();
		this.assistPointerId = null;
		this.assistEngaged = false;
		this.assistSamples = [];
		try {
			this.scrollEl.releasePointerCapture(pointerId);
		} catch {
			/* empty */
		}
		this.touchPos.delete(pointerId);
		if (this.guardTouches.delete(pointerId)) {
			this.applyGuard(this.manip.touchEnd(true), "second finger: gesture to host");
			if (this.guardTouches.size === 0) {
				this.gesturePanned = false;
				this.fingerInkBlockedUntilAllLift = false;
			}
		}
		tr("guard", null, "assist pan ended: second finger, gesture to host");
	}

	function palmStopsPan(this: InlinePenRouter, pointerId: number): void {
		if (this.assistPointerId === pointerId) {
			this.releaseOverscrollPull();
			this.assistPointerId = null;
			this.assistEngaged = false;
			this.assistSamples = [];
			try {
				this.scrollEl.releasePointerCapture(pointerId);
			} catch {
				/* empty */
			}
		}
		this.cancelFling();
		this.touchPos.delete(pointerId);
		this.rebasePinch();
		if (this.guardTouches.delete(pointerId)) {
			this.applyGuard(this.manip.touchEnd(false), "palm-sized contact: pan stopped");
			if (this.guardTouches.size === 0) {
				this.gesturePanned = false;
				this.fingerInkBlockedUntilAllLift = false;
			}
		}
	}

	function cameraTransformChanged(this: InlinePenRouter): void {
		this.cancelFling();
		this.assistPointerId = null;
		this.assistEngaged = false;
		this.assistSamples = [];
		this.paroleId = null;
		this.scrollCarryX = null;
		this.scrollCarryY = null;
	}

	function assistMove(this: InlinePenRouter, e: PointerEvent): boolean {
		if (e.pointerId !== this.assistPointerId) return false;
		const dx = e.clientX - this.assistLastX;
		const dy = e.clientY - this.assistLastY;
		this.assistLastX = e.clientX;
		this.assistLastY = e.clientY;
		this.assistMoved += Math.abs(dx) + Math.abs(dy);
		if (!this.assistEngaged && this.assistMoved > ASSIST_SLOP_PX) {
			this.assistEngaged = true;
			this.gesturePanned = true;
			try {
				this.scrollEl.setPointerCapture(e.pointerId);
			} catch {
				/* empty */
			}
			tr("guard", e, "assist pan engaged (transition gesture)");
		}
		if (this.assistEngaged) {
			this.carryScrollBy(dx, dy);
			const now = performance.now();
			this.assistSamples.push({ t: now, x: e.clientX, y: e.clientY });
			if (this.assistSamples.length > 12) this.assistSamples.shift();
			return true;
		}
		return false;
	}

	function endAssist(this: InlinePenRouter, e: PointerEvent): boolean {
		if (e.pointerId !== this.assistPointerId) return false;
		this.releaseOverscrollPull();
		const engaged = this.assistEngaged;
		this.assistPointerId = null;
		this.assistEngaged = false;
		if (engaged && e.type !== "pointercancel") {
			const v = releaseVelocity(this.assistSamples, performance.now());
			if (v) this.startFling(v.vx, v.vy);
		}
		this.assistSamples = [];
		return engaged;
	}

	function startFling(this: InlinePenRouter, vx: number, vy: number): void {
		tr(
			"fling",
			null,
			`release v=(${vx.toFixed(2)}, ${vy.toFixed(2)}) px/ms  speed ${Math.hypot(vx, vy).toFixed(2)}`
		);
		this.cancelFling();
		this.flingVx = vx;
		this.flingVy = vy;
		this.flingLastT = performance.now();
		const tick = () => {
			this.flingRaf = 0;
			const now = performance.now();
			const s = flingStep(this.flingVx, this.flingVy, now - this.flingLastT,
				this.canvasMomentumDisabled ? CANVAS_FLING_TAU_MS : undefined);
			this.flingLastT = now;
			this.flingVx = s.vx;
			this.flingVy = s.vy;
			const { xPinned, yPinned } = this.carryScrollBy(s.dx, s.dy);
			const pinned = Math.abs(this.flingVx) >= Math.abs(this.flingVy) ? xPinned : yPinned;
			if (s.done || (pinned && Math.abs(s.dx) + Math.abs(s.dy) > 0.5)) {
				this.releaseOverscrollPull();
				return;
			}
			this.flingRaf = this.winRef.requestAnimationFrame(tick);
		};
		this.flingRaf = this.winRef.requestAnimationFrame(tick);
	}

	function carryScrollBy(this: InlinePenRouter, dx: number, dy: number) {
		const page = this.panRegularPage?.(dx, dy);
		if (page) {
			this.scrollCarryX = this.scrollCarryY = null;
			this.regularPanActive = true;
			this.overscrollPullX = page.pullX;
			this.overscrollPullY = page.pullY;
			this.cb.onOverscrollPull?.(page.pullX, page.pullY);
			this.fingerLeads?.();
			return page;
		}
		const el = this.scrollEl;
		const scale = this.scaleProvider();
		const grid = scrollGrid(visualToNote(1, scale));
		const left = el.scrollLeft;
		const top = el.scrollTop;
		const beforeX = this.scrollCarryX ?? carryFrom(left);
		const beforeY = this.scrollCarryY ?? carryFrom(top);
		const stepX = -visualToNote(dx, scale);
		const stepY = -visualToNote(dy, scale);
		const x = carryStep(beforeX, { offset: left, range: el.scrollWidth - el.clientWidth }, stepX, grid);
		const y = carryStep(beforeY, { offset: top, range: el.scrollHeight - el.clientHeight }, stepY, grid);
		this.scrollCarryX = x.carry;
		this.scrollCarryY = y.carry;
		weScroll(el);
		el.scrollLeft = x.carry.target;
		el.scrollTop = y.carry.target;
		if (x.carry.target !== left || y.carry.target !== top) this.onNativePan?.();
		this.accrueOverscrollPull(
			stepX - (x.carry.target - (x.adopted ? left : beforeX.target)),
			stepY - (y.carry.target - (y.adopted ? top : beforeY.target)),
			scale,
		);
		const pinned = { xPinned: carryPinned(x, left, grid), yPinned: carryPinned(y, top, grid) };
		this.fingerLeads?.();
		return pinned;
	}

	function accrueOverscrollPull(this: InlinePenRouter, refusedNoteX: number, refusedNoteY: number, scale: number): void {
		const allowance = this.cb.overscrollAllowancePx?.() ?? 0;
		if (allowance <= 0) return;
		const refusedX = noteToVisual(refusedNoteX, scale);
		const refusedY = noteToVisual(refusedNoteY, scale);
		if (Math.abs(refusedX) < 1e-9 && Math.abs(refusedY) < 1e-9) return;
		const clamp = (v: number): number => Math.max(-allowance, Math.min(allowance, v));
		this.overscrollPullX = clamp(this.overscrollPullX - refusedX);
		this.overscrollPullY = clamp(this.overscrollPullY - refusedY);
		this.cb.onOverscrollPull?.(this.overscrollPullX, this.overscrollPullY);
	}

	function releaseOverscrollPull(this: InlinePenRouter): void {
		if (!this.regularPanActive && this.overscrollPullX === 0 && this.overscrollPullY === 0) return;
		this.regularPanActive = false;
		this.overscrollPullX = 0;
		this.overscrollPullY = 0;
		this.cb.onOverscrollRelease?.();
	}

	function liftAgainstAnEnd(this: InlinePenRouter): boolean {
		if ((this.cb.overscrollAllowancePx?.() ?? 0) <= 0) return false;
		const el = this.scrollEl;
		const rangeX = el.scrollWidth - el.clientWidth;
		const rangeY = el.scrollHeight - el.clientHeight;
		const endX = rangeX > 0 && (el.scrollLeft <= 0 || el.scrollLeft >= rangeX);
		const endY = rangeY > 0 && (el.scrollTop <= 0 || el.scrollTop >= rangeY);
		return endX || endY || (rangeX <= 0 && rangeY <= 0);
	}

	function dragBeginsAgainstAnEnd(this: InlinePenRouter): boolean {
		if ((this.cb.overscrollAllowancePx?.() ?? 0) <= 0) return false;
		const el = this.scrollEl;
		const rangeX = el.scrollWidth - el.clientWidth;
		const rangeY = el.scrollHeight - el.clientHeight;
		const atX = rangeX <= 0 || el.scrollLeft <= 0 || el.scrollLeft >= rangeX;
		const atY = rangeY <= 0 || el.scrollTop <= 0 || el.scrollTop >= rangeY;
		return atX || atY;
	}

	function cancelFling(this: InlinePenRouter): void {
		if (this.flingRaf !== 0) {
			this.winRef.cancelAnimationFrame(this.flingRaf);
			this.flingRaf = 0;
		}
		this.releaseOverscrollPull();
	}

export function installInlinePenRouterNav(proto: InlinePenRouter): void {
	installMethods(proto, {
		beginPinch,
		startPinch,
		pinchCentroid,
		rebasePinch,
		updatePinch,
		endPinch,
		prepareFingerInk,
		fingerInkContactActive,
		finishFingerInkPreparation,
		setCanvasMomentumDisabled,
		beginAssist,
		yieldAssistToHost,
		palmStopsPan,
		cameraTransformChanged,
		assistMove,
		endAssist,
		startFling,
		carryScrollBy,
		accrueOverscrollPull,
		releaseOverscrollPull,
		liftAgainstAnEnd,
		dragBeginsAgainstAnEnd,
		cancelFling,
	});
}
