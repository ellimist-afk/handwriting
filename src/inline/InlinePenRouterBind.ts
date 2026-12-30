import { diagnosticsEnabled } from "../diag/DiagSwitch";
import { palmSizedTouches, penTouchEnded, stylusOnlyTouches } from "./StylusTouch";
import { mouseInkEnabled } from "./MouseInk";
import { penHardwareEverSeen, penSeenThisSession } from "./PenToolsMode";
import { tr } from "./InlinePenRouterTrace";
import { installMethods } from "./InstallMethods";
import { contextMenuSuppressed, type InlinePenRouter } from "./InlinePenRouter";
import { sideButtonAirInterrupt } from "./SideButtonAir";
import { NativeHand, penSeen } from "./HandReach";
import { awaitLift, noteWindowTouches, pairIsOurs } from "./InlinePenRouterInput";
import { palmRadiusTrustworthy } from "../input/PalmShield";

declare module "./InlinePenRouter" {
	interface InlinePenRouter {
		bindPointerListeners(): void;
		bindBandRoot(scrollEl: HTMLElement): void;
		bindStylusTouches(): void;
		bindContextMenu(): void;
		followWindow(): void;
	}
}

const oneDecimal = (v: number | undefined): string => (typeof v === "number" && Number.isFinite(v) ? String(Math.round(v * 10) / 10) : "?");

function touchPlaces(touches: TouchList): string {
	const parts: string[] = [];
	for (let i = 0; i < touches.length; i++) {
		const t = touches[i];
		if (t) parts.push(`${t.identifier} at ${oneDecimal(t.clientX)},${oneDecimal(t.clientY)} r ${oneDecimal(t.radiusX)}x${oneDecimal(t.radiusY)}`);
	}
	return `; ${parts.join(", ")}`;
}

const nativeHands = new WeakMap<InlinePenRouter, NativeHand>();

function nativeHandEats(router: InlinePenRouter, te: TouchEvent): boolean {
	if (!router.nativeTouchWindow) return false;
	if (typeof navigator !== "undefined" && !palmRadiusTrustworthy(navigator)) return false;
	let hand = nativeHands.get(router);
	if (!hand) nativeHands.set(router, (hand = new NativeHand()));
	return hand.read(te.type, te.changedTouches, te.touches ?? []);
}

interface WindowListener {
	type: string;
	fn: (ev: Event) => void;
	capture: boolean;
	passive?: boolean;
	win: Window;
}

const windowListeners = new WeakMap<InlinePenRouter, WindowListener[]>();

function addOptions(l: WindowListener): AddEventListenerOptions | undefined {
	return l.passive === undefined ? undefined : { capture: l.capture, passive: l.passive };
}

function removeOptions(l: WindowListener): EventListenerOptions | undefined {
	return l.capture ? { capture: true } : undefined;
}

function onWindow(router: InlinePenRouter, l: Omit<WindowListener, "win">): void {
	const listener: WindowListener = { ...l, win: router.winRef };
	let list = windowListeners.get(router);
	if (!list) {
		list = [];
		windowListeners.set(router, list);
	}
	list.push(listener);
	listener.win.addEventListener(listener.type, listener.fn, addOptions(listener));
	const own = list;
	router.disposers.push(() => {
		listener.win.removeEventListener(listener.type, listener.fn, removeOptions(listener));
		const at = own.indexOf(listener);
		if (at >= 0) own.splice(at, 1);
	});
}

function recorderState(r: InlinePenRouter, now: number): string {
	const ago = (at: number) => (at === Number.NEGATIVE_INFINITY ? "never" : `${(now - at).toFixed(0)}ms`);
	return (
		`stroke ${r.activePenId !== null ? "live" : "none"}, pen near ${r.gate.isPenNear(now) ? "yes" : "no"}, ` +
		`touches ${r.liveTouchIds.size}, last finger ${ago(r.lastTouchAt)}, last hover ${ago(r.lastPenHoverAt)}, ` +
		`last pen hover ${ago(r.penHoverAt)}, last pen down ${r.strokeDownAt === 0 ? "never" : ago(r.strokeDownAt)}`
	);
}

function menuRow(r: InlinePenRouter, ev: Event, outcome: string): void {
	if (!diagnosticsEnabled()) return;
	tr("contextmenu", ev as PointerEvent, `${outcome} | ${recorderState(r, performance.now())}`);
}

function keyFields(ev: KeyboardEvent): string {
	const keyCode = (ev as { keyCode?: number }).keyCode;
	const mods = [ev.ctrlKey && "ctrl", ev.altKey && "alt", ev.shiftKey && "shift", ev.metaKey && "meta"].filter(Boolean).join("+") || "none";
	if (ev.isComposing || keyCode === 229 || ev.key === "Process") return `composing mods=${mods}`;
	if (typeof ev.key !== "string" || ev.key === "Dead" || !/^[A-Z][A-Za-z0-9]+$/.test(ev.key)) return `printable mods=${mods}`;
	return `key=${ev.key} code=${ev.code} keyCode=${keyCode} repeat=${ev.repeat} mods=${mods}`;
}

function keyPlace(target: EventTarget | null): "password" | "field" | "surface" {
	const el = target as { tagName?: unknown; type?: unknown; isContentEditable?: unknown; closest?: unknown } | null;
	if (!el || typeof el !== "object") return "surface";
	const tag = typeof el.tagName === "string" ? el.tagName.toLowerCase() : "";
	if (tag === "input" && typeof el.type === "string" && el.type.toLowerCase() === "password") return "password";
	if (typeof el.closest === "function" && (el as { closest: (s: string) => unknown }).closest(".pdf-password-dialog") !== null)
		return "password";
	if (tag === "input" || tag === "textarea" || tag === "select" || el.isContentEditable === true) return "field";
	return "surface";
}

	function bindPointerListeners(this: InlinePenRouter): void {
		const on = (type: string, fn: (ev: PointerEvent) => void) => {
			const h = (ev: Event) => fn(ev as PointerEvent);
			this.scrollEl.addEventListener(type, h, { capture: true });
			this.disposers.push(() =>
				this.scrollEl.removeEventListener(type, h, { capture: true })
			);
		};

		on("pointerdown", (e) => this.pointerDown(e));
		on("pointermove", (e) => this.pointerMove(e));
		on("pointerup", (e) => this.pointerUpOrCancel(e));
		on("pointercancel", (e) => this.pointerUpOrCancel(e));
		on("gotpointercapture", (e) => {
			if (e.pointerType === "pen") tr("gotpointercapture", e);
		});
		on("lostpointercapture", (e) => {
			const ownedFinger =
				e.pointerType === "touch" &&
				this.activeIsFinger &&
				e.pointerId === this.activePenId &&
				e.target === this.scrollEl;
			const ownedMouse = this.ownedMouseStroke(e);
			if (!ownedFinger && e.pointerType !== "pen" && !ownedMouse) return;
			tr("lostpointercapture", e, this.activePenId !== null ? "DURING STROKE" : "");
			this.endPenStroke(e, false);
		});
		{
			const onBlur = () => {
				if (this.activePenId !== null) tr("blur", null, "DURING STROKE: committing");
				if (this.finishActiveStroke()) return;
				if (this.abandonActiveStroke()) this.cb.onStrokeAbandoned?.();
			};
			onWindow(this, { type: "blur", fn: onBlur, capture: false });
		}
		const notePen = (ev: Event | undefined): void => {
			if ((ev as PointerEvent | undefined)?.pointerType === "pen") penSeen();
		};
		onWindow(this, { type: "pointerover", fn: notePen, capture: true, passive: true });
		const onDown = (ev: Event): void => {
			notePen(ev);
			this.settleHeldLift("a pointerdown in the window");
		};
		onWindow(this, { type: "pointerdown", fn: onDown, capture: true, passive: true });
		on("pointerleave", (e) => {
			const isPen = e.pointerType === "pen";
			if (!isPen && !this.mouseMayStartOrHover(e)) return;
			const next = e.relatedTarget as Node | null;
			const stillInside =
				next !== null && typeof next.nodeType === "number" && this.scrollEl.contains(next);
			const endsHold = isPen && next === null && this.activePenId === null && (this.cb.penLeaveEndsHoverHold?.() ?? false);
			if (endsHold) this.gate.penLeftRange();
			if (isPen) {
				const went = next === null ? "no element (out of range)" : stillInside ? "inside the pane" : "another part of the app";
				tr("pointerleave", e, `${this.activePenId !== null ? "DURING STROKE; " : ""}went: ${went}${endsHold ? "; hover hold ended" : ""}`);
			}
			const held = isPen && !stillInside ? sideButtonAirInterrupt(true) : null;
			if (held !== null) tr("pointerleave", e, held);
			if (this.activePenId === null && !stillInside) this.cb.onPenLeave();
		});
	}

	function bindBandRoot(this: InlinePenRouter, scrollEl: HTMLElement): void {
		const bandRoot =
			typeof scrollEl.closest === "function"
				? scrollEl.closest(".markdown-source-view")
				: null;
		if (bandRoot && bandRoot !== scrollEl) {
			const h = (ev: Event) => {
				const pe = ev as PointerEvent;
				const t = pe.target as Element | null;
				if (!t || typeof t.closest !== "function") return;
				if (this.scrollEl.contains(t)) return;
				if (!t.closest(".embedded-backlinks")) return;
				if (!(this.cb.claimBandContact?.(pe) ?? false)) return;
				this.pointerDown(pe);
			};
			bandRoot.addEventListener("pointerdown", h, { capture: true });
			this.disposers.push(() =>
				bandRoot.removeEventListener("pointerdown", h, { capture: true })
			);
		}
	}

	function bindStylusTouches(this: InlinePenRouter): void {
		{
			const eatStylus = (ev: Event) => {
				const te = ev as TouchEvent;
				if (!te.changedTouches) return;
				noteWindowTouches(this, te.touches?.length ?? 0);
				if (this.activeIsPen && penTouchEnded(te, this.activePenId)) awaitLift(this);
				const target = te.target as Node | null;
				if (!target || !this.scrollEl.contains(target)) {
					nativeHands.get(this)?.pass(te.type, te.changedTouches);
					return;
				}
				const nativeGateBlocks = !this.penOff() && this.anyGateBlocksNewTouch(performance.now());
				if (te.type === "touchstart" && nativeGateBlocks) {
					for (let i = 0; i < te.changedTouches.length; i++) {
						const id = te.changedTouches[i]?.identifier;
						if (typeof id === "number" && !this.liveTouchIds.has(id)) {
							this.blockedNativeTouchIds.add(id);
						}
					}
				}
				let blockedNativeContact = false;
				for (let i = 0; i < te.changedTouches.length; i++) {
					const id = te.changedTouches[i]?.identifier;
					if (typeof id === "number" && this.blockedNativeTouchIds.has(id)) {
						blockedNativeContact = true;
					}
				}
				if (te.type === "touchstart") {
					for (let i = 0; i < te.changedTouches.length; i++) {
						const id = te.changedTouches[i]?.identifier;
						if (typeof id === "number") this.liveTouchIds.add(id);
						if (typeof id === "number") this.noteTouchLanded(id);
					}
				} else if (te.type === "touchend" || te.type === "touchcancel") {
					for (let i = 0; i < te.changedTouches.length; i++) {
						const id = te.changedTouches[i]?.identifier;
						if (typeof id === "number") {
							this.liveTouchIds.delete(id);
							this.blockedNativeTouchIds.delete(id);
						}
					}
					if (te.touches.length === 0) this.blockedNativeTouchIds.clear();
					if (
						te.touches.length === 0 &&
						(this.touchPos.size > 0 || this.guardTouches.size > 0 || this.assistPointerId !== null)
					) {
						this.retireAllContactsOnNativeEnd();
					}
					if (te.touches.length === 0 && this.swallowedTouches.size > 0) {
						this.swallowedTouches.clear();
						this.paroleId = null;
						this.paroleOverlapped = false;
						this.resumeEaseIfIdle();
					}
					this.finishFingerInkPreparation();
				}
				const handEats = nativeHandEats(this, te);
				if ((te.type === "touchstart" || te.type === "touchmove") && te.cancelable && pairIsOurs(this)) te.preventDefault();
				if (this.penOff()) {
					this.blockedNativeTouchIds.clear();
					return;
				}
				if (this.activeIsFinger || this.fingerInkBlockedUntilAllLift) {
					te.preventDefault();
					te.stopPropagation();
					return;
				}
				if (stylusOnlyTouches(te.changedTouches)) {
					te.preventDefault();
					te.stopPropagation();
					if (diagnosticsEnabled()) tr(te.type, null, "stylus touch eaten (webkit text layer)" + touchPlaces(te.changedTouches));
					return;
				}
				if (blockedNativeContact) {
					te.preventDefault();
					te.stopPropagation();
					if (diagnosticsEnabled()) tr(te.type, null, "touch eaten: native contact belongs to palm gate" + touchPlaces(te.changedTouches));
					return;
				}
				if (handEats) {
					if (te.cancelable) te.preventDefault();
					te.stopPropagation();
					if (diagnosticsEnabled()) tr(te.type, null, "touch eaten: the hand, within reach of a palm" + touchPlaces(te.changedTouches));
					return;
				}
				if (nativeGateBlocks) return;
				if (te.type === "touchstart" && diagnosticsEnabled()) {
					const sizes: string[] = [];
					for (let i = 0; i < te.changedTouches.length; i++) {
						const touch = te.changedTouches[i];
						sizes.push(
							`${touch?.radiusX ?? "?"}x${touch?.radiusY ?? "?"}` +
								(typeof (touch as { touchType?: string })?.touchType === "string"
									? `/${(touch as { touchType?: string }).touchType}`
									: "")
						);
					}
					tr(te.type, null, `touch radii: ${sizes.join(", ")}`);
				}
				if (palmSizedTouches(te.changedTouches)) {
					te.preventDefault();
					te.stopPropagation();
					if (diagnosticsEnabled()) tr(te.type, null, "palm-sized touch eaten (keyboard suppression)" + touchPlaces(te.changedTouches));
				}
			};
			for (const type of ["touchstart", "touchmove", "touchend", "touchcancel"]) {
				onWindow(this, { type, fn: eatStylus, capture: true, passive: false });
			}
		}
	}

	function bindContextMenu(this: InlinePenRouter): void {
		{
			const h = (ev: Event) => {
				const pt = (ev as PointerEvent).pointerType;
				if (pt === "pen" && this.penOff()) {
					menuRow(this, ev, "pen off, passed");
					return;
				}
				const stabilizingHand = pt === "touch" && penSeenThisSession() && penHardwareEverSeen();
				const suppress =
					stabilizingHand ||
					contextMenuSuppressed({
						activeStroke: this.activePenId !== null,
						now: performance.now(),
						ownershipTailUntil: this.ownershipTailUntil,
						pointerType: pt,
						penNear:
							this.gate.isPenNear(performance.now()) &&
							!(pt === "mouse" && mouseInkEnabled()),
					});
				if (suppress) {
					this.traceSuppressed("contextmenu(scroller)");
					ev.preventDefault();
					ev.stopPropagation();
				}
				menuRow(this, ev, suppress ? "suppressed" : "passed");
			};
			this.scrollEl.addEventListener("contextmenu", h, { capture: true });
			this.disposers.push(() =>
				this.scrollEl.removeEventListener("contextmenu", h, { capture: true })
			);
		}
		{
			const k = (ev: Event) => {
				if (!diagnosticsEnabled()) return;
				const place = keyPlace(ev.target);
				if (place === "password") return;
				const fields = keyFields(ev as KeyboardEvent);
				if (place === "field" && !fields.startsWith("key=")) return;
				tr("keydown", null, `${fields} | ${recorderState(this, performance.now())}`);
			};
			this.scrollEl.addEventListener("keydown", k, { capture: true });
			this.disposers.push(() => this.scrollEl.removeEventListener("keydown", k, { capture: true }));
		}
		{
			const s = () => {
				if (!diagnosticsEnabled()) return;
				const doc = this.scrollEl.ownerDocument;
				const sel = doc?.getSelection?.() ?? null;
				if (!sel || sel.type !== "Range") return;
				if (keyPlace(doc?.activeElement ?? null) === "password") return;
				const inside = (n: Node | null) => n !== null && this.scrollEl.contains(n);
				if (!inside(sel.anchorNode) && !inside(sel.focusNode)) return;
				tr(
					"selectionchange",
					null,
					`type=${sel.type} collapsed=${sel.isCollapsed} ranges=${sel.rangeCount} | ${recorderState(this, performance.now())}`
				);
			};
			onWindow(this, { type: "selectionchange", fn: s, capture: true, passive: true });
		}
	}

	function followWindow(this: InlinePenRouter): void {
		const list = windowListeners.get(this);
		if (!list || list.length === 0) return;
		const to = this.winRef;
		for (const l of list) {
			if (l.win === to) continue;
			l.win.removeEventListener(l.type, l.fn, removeOptions(l));
			l.win = to;
			to.addEventListener(l.type, l.fn, addOptions(l));
		}
	}

export function installInlinePenRouterBind(proto: InlinePenRouter): void {
	installMethods(proto, {
		bindPointerListeners,
		bindBandRoot,
		bindStylusTouches,
		bindContextMenu,
		followWindow,
	});
}
