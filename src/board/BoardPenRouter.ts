import { PenTrail } from "../inline/PenCursor";
import { PALM_RADIUS_KEYBOARD_PX } from "../inline/StylusTouch";
import { palmRadiusTrustworthy } from "../input/PalmShield";
import { stillTap } from "../input/PointerRouter";
import { liftContact } from "./BoardInkPath";
import { BoardPenRules, mouseInks, type BoardPalm } from "./BoardPenRules";

export interface BoardInkSink {
	down(e: PointerEvent, barrel: boolean): void;
	move(e: PointerEvent): void;
	up(e: PointerEvent): void;
	cancel(): void;
	hover?(e: PointerEvent): void;
	away?(): void;
	ownPointer?(): void;
	lostHold?(): void;
}

export interface BoardRouterTarget {
	addEventListener(type: string, fn: (e: Event) => void, opts: AddEventListenerOptions): void;
	removeEventListener(type: string, fn: (e: Event) => void, opts: AddEventListenerOptions): void;
	setPointerCapture?(id: number): void;
	ownerDocument?: Document | null;
	contains?(n: Node | null): boolean;
}

export interface BoardKeys {
	activateBoard(): void;
	focusedEditor(): { blur(): void } | null;
}

export function claimBoardKeys(keys: BoardKeys): void {
	keys.activateBoard();
	keys.focusedEditor()?.blur();
}

export interface BoardButton {
	at(e: PointerEvent): boolean;
	press(): void;
	hover(e: PointerEvent): void;
	hoverOff(): void;
}

const BUTTON_GROUPS = ".canvas-controls, .canvas-card-menu, .canvas-menu-container";

export const CANVAS_BUTTONS = `${BUTTON_GROUPS}, .canvas-mover`;

export const CARD_IN_EDIT = ".canvas-node.is-editing";

const CARD_DOT = ".canvas-node-connection-point";

function palmSized(e: PointerEvent): boolean {
	if (typeof navigator !== "undefined" && !palmRadiusTrustworthy(navigator)) return false;
	return Math.max(e.width || 0, e.height || 0) / 2 >= PALM_RADIUS_KEYBOARD_PX;
}

function within(target: EventTarget | null, sel: string): boolean {
	const closest = (target as { closest?: (sel: string) => unknown } | null)?.closest;
	return typeof closest === "function" && !!closest.call(target, sel);
}

export function onCanvasButton(target: EventTarget | null): boolean {
	return within(target, CANVAS_BUTTONS);
}

export function fingerOnCanvasButton(target: EventTarget | null): boolean {
	return within(target, BUTTON_GROUPS);
}

export function inCardInEdit(target: EventTarget | null): boolean {
	return within(target, CARD_IN_EDIT);
}

const POINTER = ["pointerdown", "pointermove", "pointerup", "pointercancel"];
const MOUSE = ["mousedown", "mousemove", "mouseup", "click", "auxclick", "dblclick", "contextmenu"];
const TOUCH = ["touchstart", "touchmove", "touchend", "touchcancel"];
const OPTS: AddEventListenerOptions = { capture: true, passive: false };
const LEAVE_OPTS: AddEventListenerOptions = { capture: true, passive: true };
const CONTACT_BUTTONS = 1 | 32;

function eat(e: Event): void {
	e.preventDefault();
	e.stopImmediatePropagation();
}

export class BoardPenRouter {
	private readonly rules: BoardPenRules;
	private off: (() => void) | null = null;
	private readonly canvasIds = new Set<number>();
	private buttonClick = false;
	private canvasLast = false;
	private pressId: number | null = null;
	private pressClick = false;
	private finger: { id: number; x: number; y: number; at: number; tap: boolean } | null = null;
	private fingerLast = false;
	private inkId: number | null = null;
	private readonly penTrail = new PenTrail();
	private readonly boardTouches = new Map<number, PointerEvent>();
	private readonly sentCancels = new WeakSet<Event>();
	private blurWin: Window | null = null;
	private readonly onBlur = (): void => {
		if (!this.rules.inkDown || this.inkId !== null) this.endContact();
	};

	constructor(
		private readonly target: BoardRouterTarget,
		private readonly sink: BoardInkSink,
		private readonly palm: BoardPalm,
		private readonly now: () => number = () => performance.now(),
		private readonly keys: BoardKeys | null = null,
		private readonly button: BoardButton | null = null
	) {
		this.rules = new BoardPenRules(palm);
	}

	get mounted(): boolean {
		return this.off !== null;
	}

	get penDown(): boolean {
		return this.rules.penDown;
	}

	mount(): void {
		if (this.off) return;
		const onPointer = (ev: Event): void => {
			if (this.sentCancels.has(ev)) return;
			const e = ev as PointerEvent;
			if (e.type === "pointerdown" && e.pointerType === "pen" && this.rules.penDown && this.inkId !== null && e.pointerId !== this.inkId) {
				this.rules.pointer({ type: "pointercancel", pointerType: "pen", pointerId: this.inkId }, this.now());
				this.inkId = null;
				this.sink.cancel();
			}
			this.hoverWords(e);
			this.hoverRing(e);
			if (e.pointerType === "pen") this.penTrail.note(this.now(), e.clientX, e.clientY);
			if (e.type === "pointerdown") this.canvasIds.delete(e.pointerId);
			const press = this.fingerPress(e) || this.buttonPress(e);
			this.canvasLast = !press && this.buttonContact(e);
			if (press || this.canvasLast) {
				if (e.pointerType === "pen") this.palm.penHoverSeen(this.now());
				return;
			}
			const r = this.rules.pointer(e, this.now());
			if (r.to === "board") {
				if (e.pointerType === "touch") {
					this.sink.away?.();
					this.sink.ownPointer?.();
				}
				this.noteBoardTouch(e);
				return;
			}
			eat(e);
			if (r.to !== "ink") return;
			if (r.phase === "down") {
				this.hearBlur();
				for (const id of r.cut ?? []) this.endBoardPan(id);
				if (this.keys) claimBoardKeys(this.keys);
				try {
					this.target.setPointerCapture?.(e.pointerId);
				} catch {
					/* empty */
				}
				this.inkId = e.pointerId;
				this.sink.down(e, r.barrel);
			} else if (r.phase === "move") this.sink.move(e);
			else {
				this.inkId = null;
				if (r.phase === "up") this.sink.up(e);
				else {
					if (e.type === "pointermove" && liftContact(e).length > 0) this.sink.move(e);
					this.sink.cancel();
				}
			}
		};
		const onMouse = (ev: Event): void => {
			if (this.fingerLast || this.pressId !== null || this.pressClick) return eat(ev);
			if (this.canvasIds.size > 0 || this.buttonClick) return;
			if (this.rules.mouse(ev, this.now()).to !== "board") eat(ev);
		};
		const onTouch = (ev: Event): void => {
			if (this.canvasLast) return;
			if (this.finger || this.fingerLast) return eat(ev);
			if (this.rules.touch(ev, this.now()).to !== "board") eat(ev);
		};
		const onLeave = (ev: Event): void => {
			const next = (ev as PointerEvent).relatedTarget as Node | null;
			if (next && this.target.contains?.(next)) return;
			this.button?.hoverOff();
			if (!this.rules.inkDown) this.sink.away?.();
			else if ((ev as PointerEvent).pointerId === this.inkId) this.sink.lostHold?.();
		};
		const onLostCapture = (ev: Event): void => {
			if (this.inkId !== null && (ev as PointerEvent).pointerId === this.inkId) this.sink.lostHold?.();
		};
		for (const t of POINTER) this.target.addEventListener(t, onPointer, OPTS);
		for (const t of MOUSE) this.target.addEventListener(t, onMouse, OPTS);
		for (const t of TOUCH) this.target.addEventListener(t, onTouch, OPTS);
		this.target.addEventListener("pointerleave", onLeave, LEAVE_OPTS);
		this.target.addEventListener("lostpointercapture", onLostCapture, LEAVE_OPTS);
		this.hearBlur();
		this.off = () => {
			for (const t of POINTER) this.target.removeEventListener(t, onPointer, OPTS);
			for (const t of MOUSE) this.target.removeEventListener(t, onMouse, OPTS);
			for (const t of TOUCH) this.target.removeEventListener(t, onTouch, OPTS);
			this.target.removeEventListener("pointerleave", onLeave, LEAVE_OPTS);
			this.target.removeEventListener("lostpointercapture", onLostCapture, LEAVE_OPTS);
			this.blurWin?.removeEventListener("blur", this.onBlur);
			this.blurWin = null;
		};
	}

	private hearBlur(): void {
		const win = this.target.ownerDocument?.defaultView ?? null;
		if (win === this.blurWin) return;
		this.blurWin?.removeEventListener("blur", this.onBlur);
		this.blurWin = win;
		win?.addEventListener("blur", this.onBlur);
	}

	endContact(): void {
		if (this.rules.inkDown) this.sink.cancel();
		this.sink.away?.();
		this.button?.hoverOff();
		this.rules.reset(this.now());
		this.inkId = null;
		this.boardTouches.clear();
		this.canvasIds.clear();
		this.buttonClick = false;
		this.pressId = null;
		this.pressClick = false;
		this.dropFinger();
	}

	private dropFinger(): void {
		this.finger = null;
		this.fingerLast = false;
	}

	private hoverWords(e: PointerEvent): void {
		const button = this.button;
		if (!button) return;
		if (e.type !== "pointermove") button.hoverOff();
		else if ((e.buttons & CONTACT_BUTTONS) !== 0) return;
		else if (e.pointerType === "mouse" && this.penTrail.near(this.now(), e.clientX, e.clientY)) return;
		else if (!onCanvasButton(e.target) && (e.pointerType === "pen" || (e.pointerType === "mouse" && mouseInks()))) button.hover(e);
		else button.hoverOff();
	}

	private hoverRing(e: PointerEvent): void {
		if (this.rules.inkDown || e.pointerType === "touch") return;
		const pen = e.pointerType === "pen";
		if (e.type === "pointermove") {
			if ((e.buttons & CONTACT_BUTTONS) !== 0) return;
			if (!pen && this.penTrail.near(this.now(), e.clientX, e.clientY)) return;
		}
		const canvas = onCanvasButton(e.target) || inCardInEdit(e.target);
		const air = e.type === "pointermove" && (pen || (e.pointerType === "mouse" && mouseInks()));
		if (air && !canvas && (pen || !this.button?.at(e))) this.sink.hover?.(e);
		else this.sink.away?.();
		if (!pen || canvas) this.sink.ownPointer?.();
	}

	private fingerPress(e: PointerEvent): boolean {
		if (e.type === "pointerdown" && e.pointerType === "touch" && e.isPrimary) {
			this.finger = null;
			if (this.takesFinger(e)) {
				this.finger = { id: e.pointerId, x: e.clientX, y: e.clientY, at: this.now(), tap: true };
				this.pressClick = false;
				this.buttonClick = false;
				try {
					this.target.setPointerCapture?.(e.pointerId);
				} catch {
					/* empty */
				}
			}
		}
		const f = this.finger;
		this.fingerLast = f !== null && f.id === e.pointerId;
		if (!f) return false;
		if (!this.fingerLast) {
			if (e.type === "pointerdown" || e.pointerType === "pen") f.tap = false;
			return false;
		}
		eat(e);
		if (palmSized(e) || !stillTap(e.clientX - f.x, e.clientY - f.y, this.now() - f.at)) f.tap = false;
		if (e.type === "pointerup" || e.type === "pointercancel") {
			this.finger = null;
			if (e.type === "pointerup" && f.tap && this.button?.at(e)) this.button.press();
		}
		return true;
	}

	private takesFinger(e: PointerEvent): boolean {
		if (!this.button || this.rules.inkDown || this.pressId !== null || this.canvasIds.size > 0) return false;
		return !onCanvasButton(e.target) && !within(e.target, CARD_DOT) && !this.palm.blocksNewTouch(this.now()) && this.button.at(e);
	}

	private buttonPress(e: PointerEvent): boolean {
		if (e.type === "pointerdown" && this.pressId !== null && e.pointerType !== "touch") this.pressId = null;
		if (e.type === "pointerdown" && this.pressId === null) {
			this.pressClick = false;
			if (!this.button || e.pointerType === "touch" || this.rules.inkDown || this.canvasIds.size > 0 || onCanvasButton(e.target) || !this.button.at(e)) return false;
			this.pressId = e.pointerId;
			this.pressClick = true;
			try {
				this.target.setPointerCapture?.(e.pointerId);
			} catch {
				/* empty */
			}
			eat(e);
			return true;
		}
		if (this.pressId === null || e.pointerId !== this.pressId) return false;
		eat(e);
		if (e.type === "pointerup") {
			this.pressId = null;
			if (this.button?.at(e)) this.button.press();
		} else if (e.type === "pointercancel") this.pressId = null;
		return true;
	}

	private buttonContact(e: PointerEvent): boolean {
		if (e.type === "pointerdown") {
			const own = e.pointerType !== "touch" && !this.rules.inkDown && (onCanvasButton(e.target) || inCardInEdit(e.target));
			if (own) this.canvasIds.add(e.pointerId);
			if (own || this.canvasIds.size === 0) this.buttonClick = own;
			return own;
		}
		if (!this.canvasIds.has(e.pointerId)) return false;
		if (e.type === "pointerup" || e.type === "pointercancel") this.canvasIds.delete(e.pointerId);
		return true;
	}

	private noteBoardTouch(e: PointerEvent): void {
		if (e.pointerType !== "touch") return;
		if (e.type === "pointerup" || e.type === "pointercancel") this.boardTouches.delete(e.pointerId);
		else this.boardTouches.set(e.pointerId, e);
	}

	private endBoardPan(id: number): void {
		const last = this.boardTouches.get(id);
		this.boardTouches.delete(id);
		if (!last) return;
		const win = last.view ?? (typeof window === "undefined" ? null : window);
		if (!win) return;
		const init = {
			pointerId: id,
			pointerType: "touch",
			isPrimary: last.isPrimary,
			clientX: last.clientX,
			clientY: last.clientY,
			screenX: last.screenX,
			screenY: last.screenY,
		};
		const Pointer = (win as unknown as { PointerEvent?: typeof PointerEvent }).PointerEvent;
		const cancel = Pointer
			? new Pointer("pointercancel", { ...init, bubbles: true })
			: Object.assign(new Event("pointercancel", { bubbles: true }), init);
		this.sentCancels.add(cancel);
		win.dispatchEvent(cancel);
	}

	unmount(): void {
		if (this.rules.penDown) this.sink.cancel();
		this.sink.away?.();
		this.button?.hoverOff();
		this.rules.reset(this.now());
		this.inkId = null;
		this.boardTouches.clear();
		this.canvasIds.clear();
		this.buttonClick = false;
		this.dropFinger();
		this.off?.();
		this.off = null;
	}
}
