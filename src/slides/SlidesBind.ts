import { diagnosticsEnabled } from "../diag/DiagSwitch";
import { penHardwareEverSeen } from "../inline/PenToolsMode";
import { palmRadiusTrustworthy } from "../input/PalmShield";
import { setInkThemeOverride } from "../ink/InkTheme";
import { IDLE_SESSION, strokeSessionReducer } from "./SlidesStrokeSession";
import { installMethods } from "../inline/InstallMethods";
import { drains, log, now, PEN_CONTACT_GUARDED_EVENTS, PEN_GUARDED_EVENTS, presentIndex, type SlidesDeck } from "./SlidesInkSurface";
import { hasPrivateSlides, closeGoneLook, dropGoneLook, keepCopyInk, slidesCopyDrain, slidesCopyOutstanding, thrownHoldOwed } from "./SlidesPersistence";

declare module "./SlidesInkSurface" {
	interface SlidesDeck {
		bind(): void;
		armPalmShield(): void;
		armGestureGuard(): void;
		armContactGuard(): void;
		disarmContactGuard(): void;
		onPresentClassChanged(): void;
		endStrokeForSlideChange(): void;
		dispose(): void;
		drainParkedWrite(parked: Promise<unknown>, initialLoad?: boolean, liftRead?: boolean, looked?: boolean): Promise<void>;
	}
}

	function bind(this: SlidesDeck): void {
		const onSlideChanged = () => this.remount();
		this.revealEl.addEventListener("slidechanged", onSlideChanged);
		this.disposers.push(() =>
			this.revealEl.removeEventListener("slidechanged", onSlideChanged)
		);
		const onReady = () => this.remount();
		this.revealEl.addEventListener("ready", onReady);
		this.disposers.push(() => this.revealEl.removeEventListener("ready", onReady));
		const win = this.revealEl.ownerDocument.defaultView ?? window;
		const classes = new win.MutationObserver(() => this.onPresentClassChanged());
		classes.observe(this.slidesEl, {
			subtree: true,
			attributes: true,
			attributeFilter: ["class"],
		});
		this.disposers.push(() => classes.disconnect());
		const onResize = () => this.refresh();
		this.revealEl.addEventListener("resize", onResize);
		this.disposers.push(() => this.revealEl.removeEventListener("resize", onResize));
		win.addEventListener("resize", onResize);
		this.disposers.push(() => win.removeEventListener("resize", onResize));
		if (typeof win.ResizeObserver !== "undefined") {
			const ro = new win.ResizeObserver((entries) => {
				if (diagnosticsEnabled()) {
					const box = entries[0]?.contentRect;
					log(
						`reveal resize observed: ${box ? `${Math.round(box.width)}x${Math.round(box.height)}` : "?"}`
					);
				}
				this.refresh();
			});
			ro.observe(this.revealEl);
			this.disposers.push(() => ro.disconnect());
		}
		this.watchResolution();
		this.disposers.push(() => this.unwatchResolution());

		const handlers: Array<[string, (ev: Event) => void]> = [
			["pointerdown", (ev) => this.onPointerDown(ev as PointerEvent)],
			["pointermove", (ev) => this.onPointerMove(ev as PointerEvent)],
			["pointerup", (ev) => this.onPointerEnd(ev as PointerEvent, "up")],
			["pointercancel", (ev) => this.onPointerEnd(ev as PointerEvent, "cancel")],
			["lostpointercapture", (ev) => this.onPointerEnd(ev as PointerEvent, "lost-capture")],
			["gotpointercapture", (ev) => this.onPointerEnd(ev as PointerEvent, "got-capture")],
		];
		for (const [type, fn] of handlers) {
			this.revealEl.addEventListener(type, fn, { capture: true });
			this.disposers.push(() =>
				this.revealEl.removeEventListener(type, fn, { capture: true })
			);
		}
		const onLeave = (ev: Event) => {
			if (ev.target !== this.revealEl || !this.eraserShown) return;
			if (this.eraserHover !== null || (ev as PointerEvent).pointerId === this.session.pointerId) this.hideEraserCursor();
		};
		this.revealEl.addEventListener("pointerleave", onLeave);
		this.disposers.push(() => this.revealEl.removeEventListener("pointerleave", onLeave));
		const onBlur = () => this.hideEraserCursor();
		win.addEventListener("blur", onBlur);
		this.disposers.push(() => win.removeEventListener("blur", onBlur));

		const guard = (ev: Event) => this.onGuardedEvent(ev);
		for (const type of new Set([...PEN_GUARDED_EVENTS, ...PEN_CONTACT_GUARDED_EVENTS])) {
			this.revealEl.addEventListener(type, guard, { capture: true });
			this.disposers.push(() =>
				this.revealEl.removeEventListener(type, guard, { capture: true })
			);
		}

		const menu = (ev: Event) => this.onDeckContextMenu(ev);
		this.revealEl.addEventListener("contextmenu", menu, { capture: true });
		this.disposers.push(() =>
			this.revealEl.removeEventListener("contextmenu", menu, { capture: true })
		);

		this.armPalmShield();
		this.armGestureGuard();
	}

	function armPalmShield(this: SlidesDeck): void {
		const nav = (this.revealEl.ownerDocument.defaultView ?? window)?.navigator;
		this.palmShieldLive = !!nav && palmRadiusTrustworthy(nav);
		if (this.palmShieldLive) this.palmShield.attach(this.revealEl);
		else this.palmShield.dispose();
		this.disposers.push(() => {
			this.palmShieldLive = false;
			this.palmShield.dispose();
		});
	}

	function armGestureGuard(this: SlidesDeck): void {
		this.disposers.push(() => this.disarmContactGuard());
		if (penHardwareEverSeen()) this.armContactGuard();
	}

	function armContactGuard(this: SlidesDeck): void {
		if (this.contactGuardArmed || this.disposed) return;
		this.contactGuardArmed = true;
		this.revealEl.addEventListener("touchstart", this.onDeckTouchStart, {
			capture: true,
			passive: false,
		});
	}

	function disarmContactGuard(this: SlidesDeck): void {
		if (!this.contactGuardArmed) return;
		this.contactGuardArmed = false;
		this.revealEl.removeEventListener("touchstart", this.onDeckTouchStart, { capture: true });
	}

	function onPresentClassChanged(this: SlidesDeck): void {
		if (this.disposed) return;
		const index = presentIndex(this.sections());
		if (index < 0) return;
		if (this.layers && this.layers.index === index) return;
		this.remount();
	}

	function endStrokeForSlideChange(this: SlidesDeck): void {
		this.restedContact = null;
		const before = this.session;
		if (before.phase !== "drawing") return;
		const step = strokeSessionReducer(before, { kind: "slide-change", t: now() });
		this.session = step.state;
		this.syncHoldTimer();
		if (!step.end) return;
		this.commitStroke(before.pointerId ?? -1, step.end, before.samples);
	}

	function dispose(this: SlidesDeck): void {
		if (this.disposed) return;
		if (this.session.phase === "drawing" && (this.builder !== null || this.erasing)) {
			this.commitStroke(this.session.pointerId ?? -1, "leave", this.session.samples);
		}
		this.flushErase();
		this.disposed = true;
		this.restedContact = null;
		this.actionsChanged();
		this.session = IDLE_SESSION;
		this.syncHoldTimer();
		this.clearQuietTimer();
		this.clearGuardTimers();
		this.dropPenGuard();
		this.builder = null;
		this.activeStyle = null;
		let parked = this.claimInFlight ?? ((this.saveAfterLoad || this.dirty) ? this.loadInFlight : null);
		if (!parked && (this.saveAfterLoad || this.dirty)) parked = slidesCopyDrain(this) ?? null;
		if (!parked && (this.saveAfterLoad || this.dirty) && hasPrivateSlides(this)) parked = Promise.resolve();
		if (!parked && this.initialLoadFailed && (this.saveAfterLoad || this.dirty)) {
			this.draining = true;
			parked = this.startInitialLoad();
		}
		let liftRead = false;
		if (!parked && this.liftHeld()) {
			this.draining = true;
			parked = this.readOwedLift();
			liftRead = true;
		}
		dropGoneLook(this);
		let looked = false;
		if (!parked) {
			const look = closeGoneLook(this);
			if (look) {
				this.draining = true;
				parked = look;
				looked = true;
			}
		}
		if (parked) this.dirty = true;
		if (this.dirty && parked) {
			log(
				`teardown: ${this.strokes.size} slide(s) inked, ${this.totalStrokes()} stroke(s), ` +
					`waiting on the ${this.claimInFlight ? "page id claim" : "sidecar load"} before the write` +
					`${this.loaded ? "" : " (load never finished)"}`
			);
			this.draining = true;
			const drain = this.drainParkedWrite(parked, !this.loaded && !this.sidecarId && !this.claimInFlight, liftRead, looked);
			this.teardownDrain = drain;
			drains.add(drain);
			void drain.finally(() => drains.delete(drain));
		} else if (this.dirty) {
			const page = this.snapshot();
			const id = page && !hasPrivateSlides(this) ? this.sidecarId : null;
			if (page && id) {
				void this.host.saveSidecarNow(id, page).catch((err) => {
					log(`save failed at teardown: ${id}: ${String(err)}`);
				});
			}
			log(
				`teardown: ${this.strokes.size} slide(s) inked, ${this.totalStrokes()} stroke(s), ` +
					`${id ? `flushed to ${id}` : this.sidecarId ? "writes are held, nothing written" : "nothing to save"}` +
					`${this.loaded ? "" : " (load never finished)"}`
			);
		} else {
			log(
				`teardown: ${this.strokes.size} slide(s) inked, ${this.totalStrokes()} stroke(s), ` +
					`nothing changed, no write` +
					`${this.loaded ? "" : " (load never finished)"}`
			);
		}
		setInkThemeOverride(null);
		this.cancelFollow();
		if (this.layers) {
			this.layers.highlightGroup.remove();
			this.layers.committed.remove();
			this.layers.wetCanvas.remove();
			this.layers.tailCanvas.remove();
			this.layers = null;
		}
		this.hideEraserCursor();
		this.eraserEl?.remove();
		this.eraserEl = null;
		this.moveTrace.dispose();
		for (const d of this.disposers.splice(0)) d();
		this.actionListeners.clear();
		if (!this.draining && !hasPrivateSlides(this)) this.strokes.clear();
	}

	async function drainParkedWrite(this: SlidesDeck, parked: Promise<unknown>, initialLoad = false, liftRead = false, looked = false): Promise<void> {
		let delivered = false;
		try {
			await parked;
			const copy = slidesCopyDrain(this);
			if (copy) await copy;
			const second = this.claimInFlight ?? this.loadInFlight;
			if (second && second !== parked) await second;
			if (!this.loaded) {
				if (this.initialLoadFailed) this.noticeSaveFailure();
				return;
			}
			if (!liftRead && this.liftHeld()) await this.readOwedLift();
			if (this.liftHeld()) {
				log(`teardown: parked write dropped - ${this.sidecarId ?? "?"} could not be read again after the duplicate lock lifted`);
				this.noticeSaveFailure();
				return;
			}
			if (!looked) await closeGoneLook(this);
			if (thrownHoldOwed(this)) {
				log(`teardown: parked write dropped - ${this.sidecarId ?? "?"} could not be read at the close`);
				this.noticeSaveFailure();
				return;
			}
			const page = this.snapshot();
			const id = this.sidecarId;
			if (hasPrivateSlides(this) || (!page && slidesCopyOutstanding(this))) {
				await keepCopyInk(this);
				return;
			}
			if (page && id) {
				try {
					await this.host.saveSidecarNow(id, page);
					delivered = true;
				} catch (err) {
					this.handOverInk(id, false);
					throw err;
				}
				log(
					`teardown: parked write flushed to ${id}, ${page.strokes.length} stroke(s) ` +
						`(the claim/load landed after the deck was gone)`
				);
				this.handOverInk(id, true);
			} else {
				log(
					`teardown: parked write dropped - ${id ? "the deck is read-only" : "no page id was claimed"}`
				);
			}
		} catch (err) {
			log(`save failed at teardown: ${String(err)}`);
			if (initialLoad) this.noticeSaveFailure();
		} finally {
			this.draining = false;
			this.teardownDrain = null;
			if (delivered || !slidesCopyOutstanding(this)) this.strokes.clear();
		}
	}

export function installSlidesBind(proto: SlidesDeck): void {
	installMethods(proto, {
		bind,
		armPalmShield,
		armGestureGuard,
		armContactGuard,
		disarmContactGuard,
		onPresentClassChanged,
		endStrokeForSlideChange,
		dispose,
		drainParkedWrite,
	});
}
