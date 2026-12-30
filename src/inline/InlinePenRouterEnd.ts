import { telemetry } from "../diag/Telemetry";
import { hideProbeMarkers } from "./PenProbe";
import { installMethods } from "./InstallMethods";
import type { InlinePenRouter } from "./InlinePenRouter";
import { releaseHeldRaw } from "./InkFeedHeld";

declare module "./InlinePenRouter" {
	interface InlinePenRouter {
		finishActiveStroke(opts?: { preserveMouse?: boolean; keepTouches?: boolean }): boolean;
		abandonActiveStroke(): boolean;
	}
}


	function finishActiveStroke(this: InlinePenRouter, opts: { preserveMouse?: boolean; keepTouches?: boolean } = {}): boolean {
		if (this.activePenId === null) return false;
		const wasFinger = this.activeIsFinger;
		if (opts.preserveMouse && !wasFinger && !this.activeIsPen) return false;
		if (this.inkFeed.heldCount() > 0) releaseHeldRaw(this, null, "commit");
		const penId = this.activePenId;
		this.activePenId = null;
		this.activeIsFinger = false;
		try {
			this.scrollEl.releasePointerCapture(penId);
		} catch {
			/* empty */
		}
		this.penUps++;
		telemetry.bump("inline.penUp");
		this.disarmEndBackstop();
		this.inkFeed.strokeEnd();
		if (!wasFinger) this.gate.penStrokeEnded(performance.now());
		this.touchesAtStrokeStart.clear();
		if (!opts.keepTouches) {
			this.touchPos.clear();
			this.guardTouches.clear();
			this.swallowedTouches.clear();
			this.paroleId = null;
			this.paroleOverlapped = false;
			this.fingerInkBlockedUntilAllLift = false;
		}
		if (wasFinger) this.applyGuard(this.manip.penSignal(), "finger-blur");
		this.gesturePanned = false;
		this.cancelFling();
		hideProbeMarkers();
		if (!wasFinger) this.scheduleOwnershipDisarm();
		this.cb.onPenUp();
		this.finishFingerInkPreparation();
		return true;
	}

	function abandonActiveStroke(this: InlinePenRouter): boolean {
		const hasLiveGesture =
			this.activePenId !== null ||
			this.ownershipFn !== null ||
			this.ownershipDisarmTimer !== null ||
			performance.now() < this.ownershipTailUntil ||
			this.flingRaf !== 0 ||
			this.gesturePanned ||
			this.touchesAtStrokeStart.size > 0 ||
			this.touchPos.size > 0 ||
			this.liveTouchIds.size > 0 ||
			this.guardTouches.size > 0;
		if (!hasLiveGesture) return false;
		const hadStroke = this.activePenId !== null;
		const abandonedFinger = hadStroke && this.activeIsFinger;
		const tearingDownPenGesture =
			hadStroke ||
			this.ownershipFn !== null ||
			this.ownershipDisarmTimer !== null ||
			performance.now() < this.ownershipTailUntil;
		if (this.activePenId !== null) {
			const penId = this.activePenId;
			this.activePenId = null;
			this.activeIsFinger = false;
			try {
				this.scrollEl.releasePointerCapture(penId);
			} catch {
				/* empty */
			}
			this.disarmEndBackstop();
			this.inkFeed.strokeEnd();
			if (!abandonedFinger) this.gate.penStrokeEnded(performance.now());
			hideProbeMarkers();
		}
		if (hadStroke) {
			this.touchesAtStrokeStart.clear();
			this.touchPos.clear();
			this.liveTouchIds.clear();
			this.guardTouches.clear();
			this.fingerInkBlockedUntilAllLift = false;
			if (abandonedFinger) this.manip.penSignal();
		}
		this.gesturePanned = false;
		this.cancelFling();
		if (this.ownershipDisarmTimer !== null) {
			window.clearTimeout(this.ownershipDisarmTimer);
			this.ownershipDisarmTimer = null;
		}
		this.ownershipTailUntil = 0;
		if (tearingDownPenGesture) {
			this.disarmOwnership();
			this.restoreGuardStyle();
		}
		return hadStroke;
	}

export function installInlinePenRouterEnd(proto: InlinePenRouter): void {
	installMethods(proto, {
		finishActiveStroke,
		abandonActiveStroke,
	});
}
