import type { Point } from "../camera/coordinates";
import { telemetry } from "../diag/Telemetry";
import { PalmGate } from "./PalmGate";

export interface PenSample {
	x: number;
	y: number;
	pressure: number;
	timestamp: number;
	tiltX: number;
	tiltY: number;
}

export interface PointerStatus {
	pointerType: string;
	buttons: number;
	pressure: number;
	tiltX: number;
	tiltY: number;
	penStrokeActive: boolean;
	activeTouches: number;
	blockedTouches: number;
}

export interface RouterCallbacks {
	onPenDown(sample: PenSample, ev: PointerEvent): void;
	onPenMove(samples: PenSample[], ev: PointerEvent, coalescedCount: number): void;
	onPenUp(ev: PointerEvent): void;
	onStatus(status: PointerStatus): void;
	onPenRaw?: (samples: PenSample[], ev: PointerEvent, predicted: PenSample[]) => void;
	onTap?(x: number, y: number, source: "mouse" | "touch", ev: PointerEvent): void;
}

interface TapCandidate {
	x: number;
	y: number;
	at: number;
	source: "mouse" | "touch";
}

export const TAP_MAX_MOVE_PX = 8;
export const TAP_MAX_MS = 500;

export function stillTap(dx: number, dy: number, ms: number): boolean {
	return !(Math.hypot(dx, dy) > TAP_MAX_MOVE_PX || ms > TAP_MAX_MS);
}

interface TouchState {
	x: number;
	y: number;
}

const EMPTY_SAMPLES: PenSample[] = [];

function isTextEditingContext(target: EventTarget | null): boolean {
	const looksEditable = (el: Element | null): boolean => {
		const h = el as HTMLElement | null;
		if (!h || typeof h.tagName !== "string") return false;
		return (
			h.isContentEditable === true ||
			h.tagName === "TEXTAREA" ||
			h.tagName === "INPUT" ||
			h.tagName === "SELECT" ||
			h.closest?.(".cm-editor, .handwriting-box-editor") != null
		);
	};
	return looksEditable(target as Element | null) || looksEditable(document.activeElement);
}

export function silentLift(sample: { pressure: number; buttons: number }): boolean {
	return sample.pressure === 0 && (sample.buttons & 1) === 0 && (sample.buttons & 32) === 0;
}

const WHEEL_LINE_HEIGHT = 16;
const ZOOM_WHEEL_SENSITIVITY = 0.0015;

export interface NavigationCamera {
	readonly zoom: number;
	panBy(dx: number, dy: number): void;
	zoomAt(sx: number, sy: number, zoom: number): void;
	pinch(prevMid: Point, prevDist: number, nextMid: Point, nextDist: number): void;
}

export class PointerRouter {
	private root: HTMLElement;
	private camera: NavigationCamera;
	private gate = new PalmGate();
	private callbacks: RouterCallbacks;

	private rect: DOMRect;
	private activePenId: number | null = null;
	private touches = new Map<number, TouchState>();
	private ignoredTouchIds = new Set<number>();
	private panPointerId: number | null = null;
	private panLast: Point | null = null;
	private spaceHeld = false;

	private disposers: Array<() => void> = [];

	deliverMoveSamples = true;

	static rawUpdatesSupported(win: Window = window): boolean {
		return "onpointerrawupdate" in win;
	}
	wantPredicted = false;

	penDowns = 0;
	penUps = 0;
	fallbackEnds = 0;
	silentLiftEnds = 0;

	private winEndFn: ((e: Event) => void) | null = null;
	private winEndWin: Window | null = null;
	private tapCandidates = new Map<number, TapCandidate>();

	constructor(root: HTMLElement, camera: NavigationCamera, callbacks: RouterCallbacks) {
		this.root = root;
		this.camera = camera;
		this.callbacks = callbacks;
		this.rect = root.getBoundingClientRect();

		const on = <K extends keyof HTMLElementEventMap>(
			type: K,
			fn: (ev: HTMLElementEventMap[K]) => void,
			options?: AddEventListenerOptions
		) => {
			root.addEventListener(type, fn as EventListener, options);
			this.disposers.push(() => root.removeEventListener(type, fn as EventListener, options));
		};

		on("pointerdown", (e) => this.pointerDown(e));
		on("pointermove", (e) => this.pointerMove(e));
		{
			const rawFn = (ev: Event) => this.pointerRawUpdate(ev as PointerEvent);
			root.addEventListener("pointerrawupdate", rawFn);
			this.disposers.push(() =>
				root.removeEventListener("pointerrawupdate", rawFn)
			);
		}
		on("pointerup", (e) => this.pointerUp(e));
		on("pointercancel", (e) => this.pointerUp(e));
		on("pointerleave", (e) => this.pointerLeave(e));
		on("lostpointercapture", (e) => this.lostCapture(e));
		on("wheel", (e) => this.wheel(e), { passive: false });
		on("keydown", (e) => this.key(e, true));
		on("keyup", (e) => this.key(e, false));
		on("contextmenu", (e) => e.preventDefault());
	}

	dispose(): void {
		for (const d of this.disposers) d();
		this.disposers = [];
		this.disarmEndBackstop();
	}

	refreshRect(): void {
		this.rect = this.root.getBoundingClientRect();
	}

	private toLocal(clientX: number, clientY: number): Point {
		return { x: clientX - this.rect.left, y: clientY - this.rect.top };
	}

	private sampleFrom(e: PointerEvent): PenSample {
		const p = this.toLocal(e.clientX, e.clientY);
		return {
			x: p.x,
			y: p.y,
			pressure: e.pressure > 0 ? e.pressure : e.pointerType === "pen" ? 0 : 0.5,
			timestamp: e.timeStamp,
			tiltX: e.tiltX,
			tiltY: e.tiltY,
		};
	}

	private emitStatus(e?: PointerEvent): void {
		this.callbacks.onStatus({
			pointerType: e?.pointerType ?? "",
			buttons: e?.buttons ?? 0,
			pressure: e?.pressure ?? 0,
			tiltX: e?.tiltX ?? 0,
			tiltY: e?.tiltY ?? 0,
			penStrokeActive: this.activePenId !== null,
			activeTouches: this.touches.size,
			blockedTouches: this.ignoredTouchIds.size,
		});
	}

	private pointerDown(e: PointerEvent): void {
		const target = e.target as HTMLElement | null;
		if (target?.closest?.(".handwriting-ui")) return;

		this.refreshRect();
		switch (e.pointerType) {
			case "pen":
				this.penDown(e);
				break;
			case "touch":
				this.touchDown(e);
				break;
			default:
				this.mouseDown(e);
				break;
		}
		this.emitStatus(e);
	}

	private penDown(e: PointerEvent): void {
		if (this.activePenId !== null) return;
		e.preventDefault();
		this.activePenId = e.pointerId;
		this.penDowns++;
		telemetry.bump("router.penDown");
		this.armEndBackstop();
		this.gate.penStrokeStarted();
		this.dropTouchGesture();
		try {
			this.root.setPointerCapture(e.pointerId);
		} catch {
			/* empty */
		}
		this.callbacks.onPenDown(this.sampleFrom(e), e);
	}

	private touchDown(e: PointerEvent): void {
		const now = performance.now();
		if (this.gate.blocksNewTouch(now)) {
			this.ignoredTouchIds.add(e.pointerId);
			return;
		}
		const p = this.toLocal(e.clientX, e.clientY);
		if (this.touches.size === 0) {
			this.tapCandidates.set(e.pointerId, {
				x: p.x,
				y: p.y,
				at: performance.now(),
				source: "touch",
			});
		} else {
			this.tapCandidates.clear();
		}
		this.touches.set(e.pointerId, { x: p.x, y: p.y });
		try {
			this.root.setPointerCapture(e.pointerId);
		} catch {
			/* empty */
		}
	}

	private mouseDown(e: PointerEvent): void {
		const isMiddle = e.button === 1;
		const isSpacePan = e.button === 0 && this.spaceHeld;
		if (isMiddle || isSpacePan) {
			e.preventDefault();
			this.panPointerId = e.pointerId;
			this.panLast = this.toLocal(e.clientX, e.clientY);
			try {
				this.root.setPointerCapture(e.pointerId);
			} catch {
				/* empty */
			}
		}
		if (e.button === 0 && !this.spaceHeld) {
			const p = this.toLocal(e.clientX, e.clientY);
			this.tapCandidates.set(e.pointerId, {
				x: p.x,
				y: p.y,
				at: performance.now(),
				source: "mouse",
			});
		}
	}

	private resolveTap(e: PointerEvent): void {
		const cand = this.tapCandidates.get(e.pointerId);
		if (!cand) return;
		this.tapCandidates.delete(e.pointerId);
		const p = this.toLocal(e.clientX, e.clientY);
		const moved = Math.hypot(p.x - cand.x, p.y - cand.y);
		if (moved > TAP_MAX_MOVE_PX) return;
		if (performance.now() - cand.at > TAP_MAX_MS) return;
		if (this.activePenId !== null) return;
		this.callbacks.onTap?.(cand.x, cand.y, cand.source, e);
	}

	private pointerMove(e: PointerEvent): void {
		switch (e.pointerType) {
			case "pen":
				this.penMove(e);
				break;
			case "touch":
				this.touchMove(e);
				break;
			default:
				this.mouseMove(e);
				break;
		}
		if (this.activePenId === null) this.emitStatus(e);
	}

	private penMove(e: PointerEvent): void {
		if (this.activePenId === null) {
			this.gate.penHoverSeen(performance.now());
			return;
		}
		if (e.pointerId !== this.activePenId) return;
		if (silentLift(e)) {
			this.silentLiftEnds++;
			telemetry.bump("router.penUp.silentLift");
			this.endPenStroke(e, false);
			return;
		}
		e.preventDefault();
		telemetry.bump("router.penMove");
		const coalesced =
			typeof e.getCoalescedEvents === "function" ? e.getCoalescedEvents() : [];
		const count = coalesced.length > 0 ? coalesced.length : 1;
		if (!this.deliverMoveSamples) {
			this.callbacks.onPenMove(EMPTY_SAMPLES, e, count);
			return;
		}
		const events = coalesced.length > 0 ? coalesced : [e];
		this.callbacks.onPenMove(events.map((ce) => this.sampleFrom(ce)), e, count);
	}

	private pointerRawUpdate(e: PointerEvent): void {
		if (e.pointerType !== "pen") return;
		if (this.activePenId === null) {
			this.gate.penHoverSeen(performance.now());
			return;
		}
		if (e.pointerId !== this.activePenId) return;
		if (silentLift(e)) {
			this.silentLiftEnds++;
			telemetry.bump("router.penUp.silentLift");
			this.endPenStroke(e, false);
			return;
		}
		const cb = this.callbacks.onPenRaw;
		if (!cb) return;
		telemetry.bump("router.rawUpdate");
		const coalesced =
			typeof e.getCoalescedEvents === "function" ? e.getCoalescedEvents() : [];
		const events = coalesced.length > 0 ? coalesced : [e];
		const predicted = this.wantPredicted ? this.predictedFrom(e) : EMPTY_SAMPLES;
		cb(events.map((ce) => this.sampleFrom(ce)), e, predicted);
	}

	private predictedFrom(e: PointerEvent): PenSample[] {
		if (typeof e.getPredictedEvents !== "function") {
			telemetry.bump("pred.apiMissing");
			return EMPTY_SAMPLES;
		}
		let events: PointerEvent[] = [];
		try {
			events = e.getPredictedEvents();
		} catch (err) {
			telemetry.fail("getPredictedEvents", err);
			return EMPTY_SAMPLES;
		}
		if (events.length === 0) {
			telemetry.bump("pred.apiEmpty");
			return EMPTY_SAMPLES;
		}
		telemetry.bump("pred.apiEvents", events.length);
		return events.map((pe) => this.sampleFrom(pe));
	}

	private touchMove(e: PointerEvent): void {
		const state = this.touches.get(e.pointerId);
		if (!state) return;
		const p = this.toLocal(e.clientX, e.clientY);

		if (this.touches.size === 1) {
			this.camera.panBy(p.x - state.x, p.y - state.y);
			state.x = p.x;
			state.y = p.y;
			return;
		}

		const ids = [...this.touches.keys()].slice(0, 2);
		if (!ids.includes(e.pointerId)) {
			state.x = p.x;
			state.y = p.y;
			return;
		}
		const a = this.touches.get(ids[0]!)!;
		const b = this.touches.get(ids[1]!)!;
		const prevMid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
		const prevDist = Math.hypot(a.x - b.x, a.y - b.y);

		state.x = p.x;
		state.y = p.y;

		const a2 = this.touches.get(ids[0]!)!;
		const b2 = this.touches.get(ids[1]!)!;
		const nextMid = { x: (a2.x + b2.x) / 2, y: (a2.y + b2.y) / 2 };
		const nextDist = Math.hypot(a2.x - b2.x, a2.y - b2.y);

		this.camera.pinch(prevMid, prevDist, nextMid, nextDist);
	}

	private mouseMove(e: PointerEvent): void {
		if (this.panPointerId === e.pointerId && this.panLast) {
			const p = this.toLocal(e.clientX, e.clientY);
			this.camera.panBy(p.x - this.panLast.x, p.y - this.panLast.y);
			this.panLast = p;
		}
	}

	private endPenStroke(e: PointerEvent, viaFallback: boolean): void {
		if (this.activePenId === null || e.pointerId !== this.activePenId) return;
		this.activePenId = null;
		this.penUps++;
		telemetry.bump("router.penUp");
		if (viaFallback) {
			this.fallbackEnds++;
			telemetry.bump("router.penUp.backstop");
		}
		this.disarmEndBackstop();
		this.gate.penStrokeEnded(performance.now());
		this.callbacks.onPenUp(e);
	}

	private armEndBackstop(): void {
		this.disarmEndBackstop();
		const fn = (ev: Event) => {
			const pe = ev as PointerEvent;
			if (pe.pointerType !== "pen") return;
			this.endPenStroke(pe, !this.pathIncludesRoot(ev));
		};
		this.winEndFn = fn;
		const win = this.backstopWin();
		this.winEndWin = win;
		win.addEventListener("pointerup", fn, { capture: true });
		win.addEventListener("pointercancel", fn, { capture: true });
	}

	private pathIncludesRoot(ev: Event): boolean {
		if (typeof ev.composedPath === "function") {
			return ev.composedPath().includes(this.root);
		}
		const target = ev.target as Node | null;
		return target !== null && this.root.contains(target);
	}

	private backstopWin(): Window {
		return this.root.ownerDocument.defaultView ?? window;
	}

	private disarmEndBackstop(): void {
		if (!this.winEndFn) return;
		const win = this.winEndWin ?? this.backstopWin();
		win.removeEventListener("pointerup", this.winEndFn, { capture: true });
		win.removeEventListener("pointercancel", this.winEndFn, { capture: true });
		this.winEndWin = null;
		this.winEndFn = null;
	}

	private pointerUp(e: PointerEvent): void {
		switch (e.pointerType) {
			case "pen":
				this.endPenStroke(e, false);
				break;
			case "touch":
				if (e.type === "pointerup") this.resolveTap(e);
				else this.tapCandidates.delete(e.pointerId);
				this.touches.delete(e.pointerId);
				this.ignoredTouchIds.delete(e.pointerId);
				if (this.touches.size === 1) {
					/* empty */
				}
				break;
			default:
				if (e.type === "pointerup") this.resolveTap(e);
				else this.tapCandidates.delete(e.pointerId);
				if (e.pointerId === this.panPointerId) {
					this.panPointerId = null;
					this.panLast = null;
				}
				break;
		}
		this.emitStatus(e);
	}

	private pointerLeave(e: PointerEvent): void {
		if (e.pointerType === "pen" && this.activePenId === null) {
			this.emitStatus(e);
		}
	}

	private lostCapture(e: PointerEvent): void {
		this.endPenStroke(e, false);
		this.touches.delete(e.pointerId);
		this.ignoredTouchIds.delete(e.pointerId);
		if (e.pointerId === this.panPointerId) {
			this.panPointerId = null;
			this.panLast = null;
		}
	}

	private dropTouchGesture(): void {
		for (const id of this.touches.keys()) this.ignoredTouchIds.add(id);
		this.touches.clear();
	}

	private wheel(e: WheelEvent): void {
		if (this.activePenId !== null) {
			e.preventDefault();
			return;
		}
		e.preventDefault();
		const scale = e.deltaMode === 1 ? WHEEL_LINE_HEIGHT : 1;
		const dx = e.deltaX * scale;
		const dy = e.deltaY * scale;
		if (e.ctrlKey) {
			const p = this.toLocal(e.clientX, e.clientY);
			const factor = Math.exp(-dy * ZOOM_WHEEL_SENSITIVITY);
			this.camera.zoomAt(p.x, p.y, this.camera.zoom * factor);
		} else if (e.shiftKey) {
			this.camera.panBy(-dy, -dx);
		} else {
			this.camera.panBy(-dx, -dy);
		}
	}

	private key(e: KeyboardEvent, down: boolean): void {
		if (isTextEditingContext(e.target)) return;
		if (e.code === "Space" && !e.repeat) {
			this.spaceHeld = down;
			if (down) e.preventDefault();
		}
	}
}
