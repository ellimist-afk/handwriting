import { diagnosticsEnabled } from "../diag/DiagSwitch";
import { mouseInkEnabled } from "../inline/MouseInk";
import { isSlidesControl } from "./SlidesActions";
import { installMethods } from "../inline/InstallMethods";
import {
	PEN_CONTACT_GUARDED_EVENTS,
	PEN_GUARD_TAIL_MS,
	claimsContact,
	describe,
	isPenHoverEvent,
	isTextEntryElement,
	log,
	now,
	palmShapedContact,
	penIsNear,
	suppressDeckContextMenu,
	swallowDuringPenContact,
	withinPalmReleaseTail,
	type SlidesDeck,
} from "./SlidesInkSurface";

declare module "./SlidesInkSurface" {
	interface SlidesDeck {
		controlEvent(ev: Event): boolean;
		claims(ev: PointerEvent): boolean;
		onGuardedEvent(ev: Event): void;
		penOwnsGlass(at: number): boolean;
		onDeckContextMenu(ev: Event): void;
		armPenGuard(pointerId: number): void;
		clearGuardTimers(): void;
		releasePenGuard(): void;
		holdPenGuard(): void;
		dropPenGuard(): void;
		ensureDeckFocused(): void;
		logDeckTookFocus(from: Element | null): void;
	}
}

	function controlEvent(this: SlidesDeck, ev: Event): boolean {
		return isSlidesControl(ev.target, this.revealEl) ||
			(ev.composedPath?.().some(node => isSlidesControl(node, this.revealEl)) ?? false);
	}

	function claims(this: SlidesDeck, ev: PointerEvent): boolean {
		return claimsContact(ev.pointerType, ev.isPrimary, ev.buttons, mouseInkEnabled());
	}

	function onGuardedEvent(this: SlidesDeck, ev: Event): void {
		const touchEvent = (ev as PointerEvent).pointerType === "touch" || ev.type.startsWith("touch");
		if (this.controlEvent(ev) && (!touchEvent || !this.penOwnsGlass(now()))) return;
		const pe = ev as PointerEvent;
		const pointerType = pe.pointerType;
		if (isPenHoverEvent(ev.type, pointerType, pe.buttons)) this.lastPenHoverAt = now();
		const at = now();
		if (
			this.palmShieldLive &&
			pointerType === "touch" &&
			PEN_CONTACT_GUARDED_EVENTS.includes(ev.type) &&
			palmShapedContact(pe.width, pe.height)
		) {
			ev.stopPropagation();
			return;
		}
		const swallow = swallowDuringPenContact(
			this.penOwnsGlass(at),
			this.penContact && this.penStroke,
			ev.type,
			pointerType
		);
		if (!swallow) return;
		ev.stopPropagation();
	}

	function penOwnsGlass(this: SlidesDeck, at: number): boolean {
		if (this.penContact) return true;
		if (penIsNear(this.lastPenHoverAt, at)) return true;
		return withinPalmReleaseTail(this.lastPenLiftAt, at);
	}

	function onDeckContextMenu(this: SlidesDeck, ev: Event): void {
		const at = now();
		if (
			!suppressDeckContextMenu({
				penDown: this.penContact,
				strokeLive: this.penContact && this.penStroke,
				penNear: penIsNear(this.lastPenHoverAt, at),
				pointerType: (ev as PointerEvent).pointerType,
			})
		) {
			return;
		}
		ev.preventDefault();
		ev.stopPropagation();
	}

	function armPenGuard(this: SlidesDeck, pointerId: number): void {
		this.clearGuardTimers();
		this.penContact = true;
		this.guardPointerId = pointerId;
		this.lastPointerAt = now();
	}

	function clearGuardTimers(this: SlidesDeck): void {
		const win = this.revealEl.ownerDocument.defaultView ?? window;
		if (this.penGuardRelease !== null) {
			win.clearTimeout(this.penGuardRelease);
			this.penGuardRelease = null;
		}
		if (this.penGuardTail !== null) {
			win.clearTimeout(this.penGuardTail);
			this.penGuardTail = null;
		}
	}

	function releasePenGuard(this: SlidesDeck): void {
		if (!this.penContact || this.penGuardRelease !== null) return;
		const win = this.revealEl.ownerDocument.defaultView ?? window;
		if (this.penGuardTail !== null) {
			win.clearTimeout(this.penGuardTail);
			this.penGuardTail = null;
		}
		this.penGuardRelease = win.setTimeout(() => {
			this.penGuardRelease = null;
			this.dropPenGuard();
		}, 0);
	}

	function holdPenGuard(this: SlidesDeck): void {
		if (!this.penContact || this.penGuardRelease !== null) return;
		const win = this.revealEl.ownerDocument.defaultView ?? window;
		if (this.penGuardTail !== null) win.clearTimeout(this.penGuardTail);
		const waited = now() - this.lastPointerAt;
		const wait = Math.max(0, PEN_GUARD_TAIL_MS - (Number.isFinite(waited) ? waited : 0));
		this.penGuardTail = win.setTimeout(() => {
			this.penGuardTail = null;
			this.dropPenGuard();
		}, wait);
	}

	function dropPenGuard(this: SlidesDeck): void {
		this.penContact = false;
		this.penStroke = false;
		this.guardPointerId = null;
	}

	function ensureDeckFocused(this: SlidesDeck): void {
		const doc = this.revealEl.ownerDocument;
		const before = doc.activeElement;
		if (before && this.revealEl.contains(before)) return;
		try {
			this.revealEl.focus({ preventScroll: true });
		} catch {
			/* empty */
		}
		const after = doc.activeElement;
		if (after && this.revealEl.contains(after)) {
			this.logDeckTookFocus(before);
			return;
		}
		if (after && isTextEntryElement(after)) {
			after.blur();
			this.logDeckTookFocus(before);
		}
	}

	function logDeckTookFocus(this: SlidesDeck, from: Element | null): void {
		if (this.deckFocusLogged) return;
		this.deckFocusLogged = true;
		if (diagnosticsEnabled()) log(`deck took focus from ${from ? describe(from) : "none"}`);
	}

export function installSlidesPenGuards(proto: SlidesDeck): void {
	installMethods(proto, {
		controlEvent,
		claims,
		onGuardedEvent,
		penOwnsGlass,
		onDeckContextMenu,
		armPenGuard,
		clearGuardTimers,
		releasePenGuard,
		holdPenGuard,
		dropPenGuard,
		ensureDeckFocused,
		logDeckTookFocus,
	});
}
