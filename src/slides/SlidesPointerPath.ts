import type { CameraState } from "../camera/coordinates";
import { diagnosticsEnabled } from "../diag/DiagSwitch";
import { InkFeedArbiter } from "../inline/InkFeed";
import { markPenHardwareSeen } from "../inline/PenToolsMode";
import { mouseInkEnabled } from "../inline/MouseInk";
import { ERASER_CURSOR_CLASS, HOVER_GHOST_MS } from "../inline/PenCursor";
import { sideButtonAirInterrupt } from "../inline/SideButtonAir";
import { predictionEinkOn } from "../inline/StrokePrediction";
import { tipMode } from "../inline/TipMode";
import { DEFAULT_ERASER_RADIUS_PX } from "../ink/EraserSize";
import type { PenStyle } from "../ink/PenStyle";
import { type InkPoint, type InkStroke, type InkTool, newStrokeId } from "../ink/Stroke";
import { coarseGridFor, StrokeBuilder } from "../ink/StrokeBuilder";
import { pageOfSlide } from "./SlidesSections";
import { SILENT_LIFT_QUIET_MS, silentLift, STROKE_HOLD_MS, type StrokeEndReason, strokeSessionReducer } from "./SlidesStrokeSession";
import { installMethods } from "../inline/InstallMethods";
import { contactBecameStroke, describe, eraserHitsInSlide, eraserIntent, insideRect, isPenHoverEvent, type Layers, log, mapScreenToSlide, now, partialEraseInSlide, type RestedContact, slideEraseCircle, slideScale, type SlideNib, type SlidesDeck } from "./SlidesInkSurface";
import { beforeCopyEdit, copySplitParents } from "./SlidesPersistence";
import { tl } from "../i18n/tl";

declare module "./SlidesInkSurface" {
	interface SlidesDeck {
		onPointerDown(ev: PointerEvent): void;
		beginInkAt(l: Layers, nib: SlideNib, sample: { clientX: number; clientY: number; pressure: number; timeStamp: number; pointerType: string }, fromMouse: boolean): void;
		eraserRadiusPx(): number;
		eraseAt(clientX: number, clientY: number): boolean;
		markErased(): void;
		flushErase(): void;
		capture(pointerId: number): void;
		promoteToStroke(pointerId: number): void;
		startRestedContact(ev: PointerEvent, rest: RestedContact, at: { x: number; y: number; t: number; pressure: number }, promoted: boolean): boolean;
		liftAfterRest(ev: PointerEvent, rest: RestedContact): void;
		onPointerMove(ev: PointerEvent): void;
		onPointerMoveBody(ev: PointerEvent): void;
		onPointerEnd(ev: PointerEvent, kind: "up" | "cancel" | "lost-capture" | "got-capture"): void;
		onHoldExpired(): void;
		syncHoldTimer(): void;
		endSilentLift(pointerId: number, t: number): void;
		armQuietTimer(waitMs: number): void;
		clearQuietTimer(): void;
		onQuietExpired(): void;
		logStrokeEndFocus(): void;
		commitStroke(pointerId: number, reason: StrokeEndReason, samples: number): void;
		totalStrokes(): number;
		redrawLiveStroke(): void;
		showEraserCursor(clientX: number, clientY: number, hover?: "pen" | "mouse" | null, seen?: boolean): void;
		hideEraserCursor(): void;
		hideHoverEraserRing(): void;
		watchEraserHover(ms: number): void;
		watchEraserRing(): void;
		checkEraserRing(): void;
		hoverRingWanted(pointer: "pen" | "mouse"): boolean;
		hoverEraserRing(ev: PointerEvent): void;
	}
}

const CONTACT_RING_CLASS = "handwriting-eraser-cursor";
const HOVER_RING_CLASS = `handwriting-pen-cursor ${ERASER_CURSOR_CLASS}`;

const ERASER_RING_CHECK_MS = 100;

const liveStrokes = new WeakMap<
	StrokeBuilder,
	{ first: InkPoint; flat: boolean; points: InkPoint[]; tool: InkTool; fromMouse: boolean }
>();

	function onPointerDown(this: SlidesDeck, ev: PointerEvent): void {
		if (this.disposed) return;
		{
			const held = sideButtonAirInterrupt();
			if (held !== null && diagnosticsEnabled()) log(held);
		}
		if (this.controlEvent(ev)) {
			if (ev.pointerType !== "touch") {
				this.finishGesture();
				this.dropPenGuard();
				this.penContactPending = false;
			}
			return;
		}
		this.penContactPending = ev.pointerType === "pen";
		if (ev.pointerType === "pen") markPenHardwareSeen();
		if (ev.pointerType === "pen") this.armContactGuard();
		if (!this.claims(ev) || this.session.phase === "drawing") return;
		const l = this.layers;
		if (!l) {
			log("UNEXPECTED pen down with nothing mounted (no slide marked present); ignored");
			return;
		}
		if (!insideRect(ev.clientX, ev.clientY, this.revealEl.getBoundingClientRect())) return;
		ev.preventDefault();
		if (this.follow) this.repaint();
		const erasing = eraserIntent(
			ev.pointerType,
			ev.buttons,
			ev.button,
			tipMode() === "eraser",
			mouseInkEnabled()
		);
		this.erasing = erasing;
		this.gestureBefore = { index: l.index, strokes: (this.strokes.get(l.index) ?? []).slice() };
		this.measureGeometry();
		if (erasing) this.showEraserCursor(ev.clientX, ev.clientY);
		else this.hideEraserCursor();
		this.armPenGuard(ev.pointerId);
		this.penStroke = false;
		this.contactStart = { x: ev.clientX, y: ev.clientY, t: ev.timeStamp, pressure: ev.pressure };
		this.contactNib = null;
		this.ensureDeckFocused();
		this.capturedContact = false;
		if (this.penStroke) this.capture(ev.pointerId);
		this.restedContact = null;
		this.session = strokeSessionReducer(this.session, {
			kind: "down",
			pointerId: ev.pointerId,
			t: ev.timeStamp,
			captured: this.capturedContact,
		}).state;
		if (ev.pointerType === "pen") this.armQuietTimer(SILENT_LIFT_QUIET_MS);
		if (erasing) {
			this.erasedCount = 0;
			return;
		}
		const nib = this.host.nib();
		this.contactNib = nib;
		this.beginInkAt(l, nib, ev, ev.pointerType === "mouse");
	}

	function beginInkAt(
		this: SlidesDeck,
		l: Layers,
		nib: SlideNib,
		sample: { clientX: number; clientY: number; pressure: number; timeStamp: number; pointerType: string },
		fromMouse: boolean
	): void {
		this.dressWet(l, nib.tool);
		this.activeStyle = this.style(nib);
		const { rect, layoutWidth, camera: cam } = this.geometry();
		const p = mapScreenToSlide(sample.clientX, sample.clientY, rect, layoutWidth, this.samplePoint);
		l.wet.shape = !fromMouse;
		this.builder = new StrokeBuilder(
			nib.tool,
			nib.color,
			nib.width,
			undefined,
			fromMouse ? "mouse" : undefined
		);
		const dpr = this.win().devicePixelRatio || 1;
		this.builder.start(sample.timeStamp, fromMouse ? undefined : coarseGridFor("slides", sample.pointerType, dpr, dpr * slideScale(rect, layoutWidth)));
		this.builder.add(p.x, p.y, sample.pressure, sample.timeStamp);
		const first: InkPoint = { x: p.x, y: p.y, pressure: sample.pressure, t: sample.timeStamp };
		const flat = nib.tool === "highlighter";
		liveStrokes.set(this.builder, { first, flat, points: [], tool: nib.tool, fromMouse });
		l.wet.beginStroke(first, this.activeStyle, flat, this.builder.resolvedPressureProfile);
		l.tail.clear();
		l.tail.drawHead(
			cam,
			this.activeStyle,
			{ x: p.x, y: p.y },
			{ x: p.x, y: p.y },
			sample.pressure,
			l.wet.contactHalfWidth(this.activeStyle, sample.pressure)
		);
	}

	function eraserRadiusPx(this: SlidesDeck): number {
		const r = this.host.eraserRadiusPx();
		return Number.isFinite(r) && r > 0 ? r : DEFAULT_ERASER_RADIUS_PX;
	}

	function eraseAt(this: SlidesDeck, clientX: number, clientY: number): boolean {
		const l = this.layers;
		if (!l) return false;
		const list = this.strokes.get(l.index);
		if (!list || list.length === 0) return false;
		const { rect, layoutWidth } = this.geometry();
		const radiusPx = this.eraserRadiusPx();
		const hits = eraserHitsInSlide(list, clientX, clientY, rect, layoutWidth, radiusPx);
		if (hits.length === 0) return false;
		if (this.host.eraseWholeStrokes()) {
			const hitSet = new Set(hits);
			const remaining = list.filter((s) => !hitSet.has(s.id));
			if (remaining.length === list.length) return false;
			this.erasedCount += list.length - remaining.length;
			this.strokes.set(l.index, remaining);
			return true;
		}
		const circle = slideEraseCircle(clientX, clientY, rect, layoutWidth, radiusPx);
		const parents = copySplitParents(this);
		const cut = parents ? { strokes: [] as InkStroke[], touched: 0 } : partialEraseInSlide(list, hits, circle, newStrokeId);
		if (parents) {
			const selected = new Set(hits);
			for (const stroke of list) {
				if (!selected.has(stroke.id)) { cut.strokes.push(stroke); continue; }
				const part = partialEraseInSlide([stroke], [stroke.id], circle, newStrokeId);
				cut.touched += part.touched;
				for (const piece of part.strokes) {
					if (piece !== stroke) parents.set(piece, parents.get(stroke) ?? stroke);
					cut.strokes.push(piece);
				}
			}
		}
		if (cut.touched === 0) return false;
		this.erasedCount += cut.touched;
		this.strokes.set(l.index, cut.strokes);
		return true;
	}

	function markErased(this: SlidesDeck): void {
		this.eraseDirty = true;
		if (this.eraseFrame !== null) return;
		const win = this.revealEl.ownerDocument.defaultView ?? window;
		this.eraseFrame = win.requestAnimationFrame(() => {
			this.eraseFrame = null;
			if (!this.eraseDirty || this.disposed) return;
			this.eraseDirty = false;
			this.repaint();
		});
	}

	function flushErase(this: SlidesDeck): void {
		const win = this.revealEl.ownerDocument.defaultView ?? window;
		if (this.eraseFrame !== null) {
			win.cancelAnimationFrame(this.eraseFrame);
			this.eraseFrame = null;
		}
		if (!this.eraseDirty) return;
		this.eraseDirty = false;
		this.repaint();
	}

	function capture(this: SlidesDeck, pointerId: number): void {
		try {
			this.revealEl.setPointerCapture(pointerId);
			this.capturedContact = true;
		} catch (e) {
			log(`setPointerCapture refused: ${String(e)}`);
		}
	}

	function promoteToStroke(this: SlidesDeck, pointerId: number): void {
		if (diagnosticsEnabled() && !this.moveTrace.active) this.moveTrace.begin();
		if (this.capturedContact) return;
		this.capture(pointerId);
	}

	function startRestedContact(
		this: SlidesDeck,
		ev: PointerEvent,
		rest: RestedContact,
		at: { x: number; y: number; t: number; pressure: number },
		promoted: boolean
	): boolean {
		const l = this.layers;
		if (!l) return false;
		if (!rest.erasing && !rest.nib) return false;
		this.restedContact = null;
		this.erasing = rest.erasing;
		this.gestureBefore = { index: l.index, strokes: (this.strokes.get(l.index) ?? []).slice() };
		this.measureGeometry();
		this.armPenGuard(ev.pointerId);
		this.penStroke = promoted;
		this.contactStart = { x: at.x, y: at.y, t: at.t, pressure: at.pressure };
		this.contactNib = rest.nib;
		this.capturedContact = false;
		if (this.penStroke) this.promoteToStroke(ev.pointerId);
		this.session = strokeSessionReducer(this.session, {
			kind: "down",
			pointerId: ev.pointerId,
			t: at.t,
			captured: this.capturedContact,
		}).state;
		this.armQuietTimer(SILENT_LIFT_QUIET_MS);
		if (diagnosticsEnabled()) {
			log(
				`contact resumed after a rest on slide ${l.index}: pointer ${ev.pointerId}, ` +
					`${rest.erasing ? "erase" : "ink"}, ${promoted ? "new stroke" : "held contact"}`
			);
		}
		if (rest.erasing) {
			this.erasedCount = 0;
			this.showEraserCursor(at.x, at.y);
			if (promoted && this.eraseAt(at.x, at.y)) this.markErased();
			return true;
		}
		const nib = rest.nib;
		if (!nib) return false;
		this.beginInkAt(l, nib, { clientX: at.x, clientY: at.y, pressure: at.pressure, timeStamp: at.t, pointerType: ev.pointerType }, false);
		return true;
	}

	function liftAfterRest(this: SlidesDeck, ev: PointerEvent, rest: RestedContact): void {
		this.restedContact = null;
		if (rest.promoted) {
			this.armPenGuard(ev.pointerId);
			this.penStroke = true;
			return;
		}
		if (rest.start) this.startRestedContact(ev, rest, rest.start, false);
	}

	function onPointerMove(this: SlidesDeck, ev: PointerEvent): void {
		if (ev.pointerType === "pen") markPenHardwareSeen();
		if (ev.pointerType === "pen") this.armContactGuard();
		const startedAt = this.moveTrace.markHandlerStart();
		if (startedAt === undefined) {
			this.onPointerMoveBody(ev);
			return;
		}
		try {
			this.onPointerMoveBody(ev);
		} finally {
			this.moveTrace.endHandler(startedAt);
		}
	}

	function onPointerMoveBody(this: SlidesDeck, ev: PointerEvent): void {
		this.hoverEraserRing(ev);
		if (this.guardPointerId === ev.pointerId) this.lastPointerAt = now();
		const rest = this.restedContact;
		if (rest !== null && rest.pointerId === ev.pointerId && this.session.phase === "idle") {
			if (ev.pointerType === "pen" && silentLift(ev.pressure, ev.buttons)) {
				this.restedContact = null;
				return;
			}
			this.startRestedContact(
				ev,
				rest,
				{ x: ev.clientX, y: ev.clientY, t: ev.timeStamp, pressure: ev.pressure },
				true
			);
			ev.preventDefault();
			return;
		}
		if (this.session.pointerId !== ev.pointerId) return;
		const mouseButtonUp = ev.pointerType === "mouse" && (ev.buttons & 1) === 0;
		if ((ev.pointerType === "pen" && silentLift(ev.pressure, ev.buttons)) || mouseButtonUp) {
			if (ev.pointerType === "pen") feedLiftContact(this, ev);
			this.endSilentLift(ev.pointerId, ev.timeStamp);
			return;
		}
		const l = this.layers;
		if (!l) return;
		const step = strokeSessionReducer(this.session, {
			kind: "move",
			pointerId: ev.pointerId,
			t: ev.timeStamp,
		});
		this.session = step.state;
		this.syncHoldTimer();
		if (step.recapture) this.capture(ev.pointerId);
		const start = this.contactStart;
		if (!this.penStroke && start) {
			this.penStroke = contactBecameStroke(
				ev.clientX - start.x,
				ev.clientY - start.y,
				ev.timeStamp - start.t
			);
			if (this.penStroke) {
				this.promoteToStroke(ev.pointerId);
				if (this.erasing && this.eraseAt(start.x, start.y)) this.markErased();
			}
		}
		if (this.erasing) {
			this.showEraserCursor(ev.clientX, ev.clientY);
			if (this.penStroke) {
				const samples = typeof ev.getCoalescedEvents === "function" ? ev.getCoalescedEvents() : [];
				const list = gated(this, samples.length > 0 ? samples : [ev]);
				let erased = false;
				for (const s of list) {
					if (this.eraseAt(s.clientX, s.clientY)) erased = true;
				}
				if (erased) this.markErased();
			}
			ev.preventDefault();
			return;
		}
		if (!this.builder) return;
		const style = this.activeStyle;
		if (!style) return;
		const { rect, layoutWidth, camera: cam } = this.geometry();
		const samples = typeof ev.getCoalescedEvents === "function" ? ev.getCoalescedEvents() : [];
		const list = samples.length > 0 ? samples : [ev];
		this.moveTrace.countSamples(list.length);
		let accepted = 0;
		const live = liveStrokes.get(this.builder);
		for (const s of gated(this, list)) {
			const p = mapScreenToSlide(s.clientX, s.clientY, rect, layoutWidth, this.samplePoint);
			const point = this.builder.add(p.x, p.y, s.pressure, s.timeStamp);
			if (point) {
				l.wet.appendPoint(cam, style, point);
				live?.points.push(point);
				accepted++;
			}
		}
		l.tail.clear();
		const contact = accepted === 0 && this.builder.pointCount === 1 ? this.builder.lastPoint : undefined;
		drawLiveHead(l, cam, style, contact);
		ev.preventDefault();
	}

	function drawLiveHead(l: Layers, cam: CameraState, style: PenStyle, contact: InkPoint | undefined): void {
		const head = l.wet.head();
		if (contact) {
			l.tail.drawHead(
				cam,
				style,
				{ x: contact.x, y: contact.y },
				{ x: contact.x, y: contact.y },
				contact.pressure,
				l.wet.contactHalfWidth(style, contact.pressure)
			);
		} else if (head) {
			l.tail.drawHead(
				cam,
				style,
				head.from,
				head.to,
				head.pressure,
				l.wet.liveHalfWidth(style, head.pressure)
			);
		}
	}

	function redrawLiveStroke(this: SlidesDeck): void {
		const l = this.layers;
		const builder = this.builder;
		const style = this.activeStyle;
		if (!l || !builder || !style) return;
		const live = liveStrokes.get(builder);
		if (!live) return;
		const cam = this.geometry().camera;
		l.wet.clear(l.cssWidth, l.cssHeight);
		l.tail.clearAll(l.cssWidth, l.cssHeight);
		this.dressWet(l, live.tool);
		l.wet.shape = !live.fromMouse;
		l.wet.beginStroke(live.first, style, live.flat, builder.resolvedPressureProfile);
		for (const point of live.points) l.wet.appendPoint(cam, style, point);
		const contact = builder.pointCount === 1 ? builder.lastPoint : undefined;
		drawLiveHead(l, cam, style, contact);
	}

	function onPointerEnd(
		this: SlidesDeck,
		ev: PointerEvent,
		kind: "up" | "cancel" | "lost-capture" | "got-capture"
	): void {
		if (ev.pointerType === "pen") this.penContactPending = false;
		if ((kind === "cancel" || kind === "lost-capture") && this.eraserShown) {
			const own = this.eraserHover === null ? this.session.pointerId === ev.pointerId : kind === "cancel" && this.eraserHover === ev.pointerType;
			if (own) this.hideEraserCursor();
		}
		const rested = this.restedContact;
		if (rested !== null && rested.pointerId === ev.pointerId && this.session.phase === "idle") {
			if (kind === "up") this.liftAfterRest(ev, rested);
			else if (kind === "cancel") this.restedContact = null;
		}
		if (this.guardPointerId === ev.pointerId) {
			this.lastPointerAt = now();
			if (kind === "up") {
				this.lastPenLiftAt = now();
				this.releasePenGuard();
			}
		}
		if (this.session.phase !== "drawing" || this.session.pointerId !== ev.pointerId) return;
		const before = this.session;
		const step = strokeSessionReducer(before, {
			kind,
			pointerId: ev.pointerId,
			t: ev.timeStamp,
		});
		this.session = step.state;
		this.syncHoldTimer();
		if (kind === "lost-capture" || kind === "cancel") this.capturedContact = false;
		if (kind === "got-capture") {
			this.capturedContact = true;
			return;
		}
		if (!step.end) return;
		const start = this.contactStart;
		if (!this.penStroke && start) {
			this.penStroke = contactBecameStroke(
				ev.clientX - start.x,
				ev.clientY - start.y,
				ev.timeStamp - start.t
			);
			if (this.penStroke) this.promoteToStroke(ev.pointerId);
			if (this.penStroke && this.erasing) {
				if (this.eraseAt(ev.clientX, ev.clientY)) this.markErased();
			}
		}
		this.commitStroke(ev.pointerId, step.end, before.samples);
	}

	function onHoldExpired(this: SlidesDeck): void {
		if (this.disposed) return;
		const before = this.session;
		const step = strokeSessionReducer(before, { kind: "tick", t: now() });
		this.session = step.state;
		this.syncHoldTimer();
		if (!step.end || before.pointerId === null) return;
		this.commitStroke(before.pointerId, step.end, before.samples);
	}

	function syncHoldTimer(this: SlidesDeck): void {
		const win = this.revealEl.ownerDocument.defaultView ?? window;
		if (this.session.holdSince === null) {
			if (this.holdTimer !== null) {
				win.clearTimeout(this.holdTimer);
				this.holdTimer = null;
			}
			return;
		}
		if (this.holdTimer !== null) return;
		this.holdTimer = win.setTimeout(() => {
			this.holdTimer = null;
			this.onHoldExpired();
		}, STROKE_HOLD_MS);
	}

	function endSilentLift(this: SlidesDeck, pointerId: number, t: number): void {
		const before = this.session;
		const step = strokeSessionReducer(before, { kind: "silent-lift", pointerId, t });
		this.session = step.state;
		this.syncHoldTimer();
		if (!step.end) return;
		this.commitStroke(pointerId, step.end, before.samples);
	}

	function feedLiftContact(deck: SlidesDeck, ev: PointerEvent): void {
		if (typeof ev.getCoalescedEvents !== "function") return;
		const contact = gated(deck, ev.getCoalescedEvents().filter(
			(s) => s.pointerType === "pen" && s.pointerId === ev.pointerId && s.timeStamp <= ev.timeStamp && !silentLift(s.pressure, s.buttons)
		));
		const last = contact[contact.length - 1];
		if (!last) return;
		const start = deck.contactStart;
		if (!deck.penStroke && start) {
			deck.penStroke = contactBecameStroke(last.clientX - start.x, last.clientY - start.y, last.timeStamp - start.t);
			if (deck.penStroke && deck.erasing && deck.eraseAt(start.x, start.y)) deck.markErased();
		}
		if (deck.erasing) {
			if (!deck.penStroke) return;
			let erased = false;
			for (const s of contact) {
				if (deck.eraseAt(s.clientX, s.clientY)) erased = true;
			}
			if (erased) deck.markErased();
			return;
		}
		const builder = deck.builder;
		if (!builder) return;
		const { rect, layoutWidth } = deck.geometry();
		for (const s of contact) {
			const p = mapScreenToSlide(s.clientX, s.clientY, rect, layoutWidth, deck.samplePoint);
			builder.add(p.x, p.y, s.pressure, s.timeStamp);
		}
	}

	const contactGates = new WeakMap<object, InkFeedArbiter>();

	function gated(deck: SlidesDeck, list: readonly PointerEvent[]): PointerEvent[] {
		const start = deck.contactStart;
		if (!start) return [...list];
		let gate = contactGates.get(start);
		if (!gate) {
			gate = new InkFeedArbiter();
			gate.strokeStart(start.t);
			contactGates.set(start, gate);
		}
		const out: PointerEvent[] = [];
		for (const i of gate.feed(list.map((s) => s.timeStamp))) {
			const s = list[i];
			if (s) out.push(s);
		}
		return out;
	}

	function armQuietTimer(this: SlidesDeck, waitMs: number): void {
		const win = this.revealEl.ownerDocument.defaultView ?? window;
		if (this.quietTimer !== null) win.clearTimeout(this.quietTimer);
		this.quietTimer = win.setTimeout(() => {
			this.quietTimer = null;
			this.onQuietExpired();
		}, Math.max(0, waitMs));
	}

	function clearQuietTimer(this: SlidesDeck): void {
		if (this.quietTimer === null) return;
		const win = this.revealEl.ownerDocument.defaultView ?? window;
		win.clearTimeout(this.quietTimer);
		this.quietTimer = null;
	}

	function onQuietExpired(this: SlidesDeck): void {
		if (this.disposed) return;
		const before = this.session;
		if (before.phase !== "drawing" || before.pointerId === null) return;
		const since = now() - this.lastPointerAt;
		if (Number.isFinite(since) && since < SILENT_LIFT_QUIET_MS) {
			this.armQuietTimer(SILENT_LIFT_QUIET_MS - since);
			return;
		}
		const start = this.contactStart;
		const rest: RestedContact = {
			pointerId: before.pointerId,
			erasing: this.erasing,
			nib: this.contactNib,
			start: start ? { ...start } : null,
			promoted: this.penStroke,
		};
		this.endSilentLift(before.pointerId, now());
		if (this.session.phase === "idle") this.restedContact = rest;
	}

	function logStrokeEndFocus(this: SlidesDeck): void {
		if (diagnosticsEnabled()) {
			const active = this.revealEl.ownerDocument.activeElement;
			log(
				`focus at stroke end: active=${active ? describe(active) : "none"}, ` +
					`insideDeck=${active ? this.revealEl.contains(active) : false}, ` +
					`revealFocused=${this.revealEl.classList.contains("focused")}`
			);
		}
	}

	function commitStroke(this: SlidesDeck, pointerId: number, reason: StrokeEndReason, samples: number): void {
		const resumeReload = this.reloadAfterStroke;
		this.reloadAfterStroke = null;
		resumeReload?.();
		const builder = this.builder;
		this.builder = null;
		this.activeStyle = null;
		const wasStroke = this.penStroke;
		const wasErasing = this.erasing;
		this.erasing = false;
		if (wasErasing) this.hideEraserCursor();
		this.contactStart = null;
		this.clearQuietTimer();
		this.holdPenGuard();
		if (this.capturedContact) {
			this.capturedContact = false;
			try {
				this.revealEl.releasePointerCapture(pointerId);
			} catch {
				/* empty */
			}
		}
		const l = this.layers;
		if (l) {
			if (predictionEinkOn()) {
				l.wet.clearStroke(l.cssWidth, l.cssHeight);
				l.tail.clear();
			} else {
				l.wet.clear(l.cssWidth, l.cssHeight);
				l.tail.clearAll(l.cssWidth, l.cssHeight);
			}
		}
		if (this.moveTrace.active) {
			const line = this.moveTrace.end({
				cssWidth: l?.cssWidth ?? 0,
				cssHeight: l?.cssHeight ?? 0,
				dpr: this.win().devicePixelRatio || 1,
			});
			if (line) console.debug(line);
		}
		this.logStrokeEndFocus();
		this.ensureDeckFocused();
		const win = this.revealEl.ownerDocument.defaultView ?? window;
		win.setTimeout(() => {
			if (this.disposed) return;
			this.logStrokeEndFocus();
			this.ensureDeckFocused();
		}, 0);
		if (wasErasing) {
			if (!wasStroke) {
				if (l) {
					if (diagnosticsEnabled()) {
						log(
							`erase end on slide ${l.index}: reason=tap, samples=${samples}, ` +
								`nothing touched (click passed through)`
						);
					}
				}
				return;
			}
			if (l && this.erasedCount > 0) beforeCopyEdit(this, "erase", l.index)?.();
			this.flushErase();
			const erased = this.erasedCount;
			this.erasedCount = 0;
			if (!l) return;
			if (erased === 0) {
				if (diagnosticsEnabled()) {
					log(`erase end on slide ${l.index}: reason=${reason}, samples=${samples}, nothing touched`);
				}
				return;
			}
			if (diagnosticsEnabled()) {
				log(
					`erase end on slide ${l.index}: reason=${reason}, samples=${samples}, ` +
						`-${erased}, slide total ${this.strokes.get(l.index)?.length ?? 0}, ` +
						`deck total ${this.totalStrokes()}`
				);
			}
			this.recordGesture(tl("Erase"));
			this.persist();
			return;
		}
		if (!builder || !l) return;
		if (!wasStroke) {
			if (diagnosticsEnabled()) {
				log(`stroke end on slide ${l.index}: reason=tap, samples=${samples}, +0 (click passed through)`);
			}
			return;
		}
		builder.flushRaw();
		const finished = builder.finishReleaseFiltered();
		if (finished.length > 0) {
			const capture = beforeCopyEdit(this, "draw", l.index);
			for (const s of finished) s.page = pageOfSlide(this.visualSlots.get(l.index) ?? l.index);
			const list = this.strokes.get(l.index) ?? [];
			list.push(...finished);
			this.strokes.set(l.index, list);
			capture?.();
		}
		this.repaint();
		if (diagnosticsEnabled()) {
			log(
				`stroke end on slide ${l.index}: reason=${reason}, samples=${samples}, ` +
					`+${finished.length}, slide total ${this.strokes.get(l.index)?.length ?? 0}, ` +
					`deck total ${this.totalStrokes()}`
			);
		}
		if (finished.length > 0) {
			this.recordGesture(tl("Draw"));
			this.persist();
		}
	}

	function totalStrokes(this: SlidesDeck): number {
		let n = 0;
		for (const list of this.strokes.values()) n += list.length;
		return n;
	}

	function showEraserCursor(this: SlidesDeck, clientX: number, clientY: number, hover: "pen" | "mouse" | null = null, seen = true): void {
		if (this.disposed) return;
		const { rect, layoutWidth, camera: cam } = this.geometry();
		const radiusPx = this.eraserRadiusPx();
		const c = slideEraseCircle(clientX, clientY, rect, layoutWidth, radiusPx);
		const r = c.r * cam.zoom;
		if (!(r > 0)) {
			this.hideEraserCursor();
			return;
		}
		let el = this.eraserEl;
		if (!el || el.parentElement !== this.revealEl) {
			el?.remove();
			el = this.revealEl.createDiv();
			el.setAttribute("aria-hidden", "true");
			this.eraserEl = el;
		}
		const cls = hover ? HOVER_RING_CLASS : CONTACT_RING_CLASS;
		if (el.className !== cls) el.className = cls;
		const x = (c.x - cam.x) * cam.zoom;
		const y = (c.y - cam.y) * cam.zoom;
		el.setCssStyles({
			display: "block",
			zIndex: "23",
			width: `${r * 2}px`,
			height: `${r * 2}px`,
			transform: `translate(${x - r}px, ${y - r}px)`,
		});
		this.eraserShown = true;
		this.eraserHover = hover;
		const at = this.eraserAt;
		if (at) {
			at.x = clientX;
			at.y = clientY;
			at.radiusPx = radiusPx;
		} else this.eraserAt = { x: clientX, y: clientY, radiusPx };
		if (this.eraserCheck === null) this.watchEraserRing();
		if (hover === "pen") {
			if (seen) this.eraserHoverAt = now();
			if (this.eraserWatch === null) this.watchEraserHover(HOVER_GHOST_MS);
		} else if (this.eraserWatch !== null) {
			this.win().clearTimeout(this.eraserWatch);
			this.eraserWatch = null;
		}
	}

	function hideEraserCursor(this: SlidesDeck): void {
		this.eraserHover = null;
		this.eraserAt = null;
		if (this.eraserWatch !== null) {
			this.win().clearTimeout(this.eraserWatch);
			this.eraserWatch = null;
		}
		if (this.eraserCheck !== null) {
			this.win().clearTimeout(this.eraserCheck);
			this.eraserCheck = null;
		}
		if (!this.eraserShown) return;
		this.eraserShown = false;
		this.eraserEl?.setCssStyles({ display: "none" });
	}

	function hideHoverEraserRing(this: SlidesDeck): void {
		if (this.eraserHover !== null) this.hideEraserCursor();
	}

	function hoverRingWanted(this: SlidesDeck, pointer: "pen" | "mouse"): boolean {
		return tipMode() === "eraser" && (this.host.penReticle?.() ?? true) && (pointer === "pen" || mouseInkEnabled());
	}

	function checkEraserRing(this: SlidesDeck): void {
		const at = this.eraserAt;
		if (this.disposed || !this.eraserShown || !at) return;
		const hover = this.eraserHover;
		if (hover !== null && !this.hoverRingWanted(hover)) {
			this.hideEraserCursor();
			return;
		}
		if (this.eraserRadiusPx() !== at.radiusPx) this.showEraserCursor(at.x, at.y, hover, false);
	}

	function watchEraserRing(this: SlidesDeck): void {
		this.eraserCheck = this.win().setTimeout(() => {
			this.eraserCheck = null;
			if (this.disposed) return;
			this.checkEraserRing();
			if (this.eraserShown && this.eraserCheck === null) this.watchEraserRing();
		}, ERASER_RING_CHECK_MS);
	}

	function watchEraserHover(this: SlidesDeck, ms: number): void {
		this.eraserWatch = this.win().setTimeout(() => {
			this.eraserWatch = null;
			if (this.disposed || this.eraserHover !== "pen") return;
			const rest = this.eraserHoverAt + HOVER_GHOST_MS - now();
			if (rest > 0) this.watchEraserHover(rest);
			else this.hideEraserCursor();
		}, ms);
	}

	function hoverEraserRing(this: SlidesDeck, ev: PointerEvent): void {
		if (this.session.phase === "drawing") return;
		const pen = isPenHoverEvent(ev.type, ev.pointerType, ev.buttons);
		const mouse = ev.pointerType === "mouse" && (ev.buttons & 1) === 0;
		if ((pen || mouse) && this.hoverRingWanted(pen ? "pen" : "mouse") && !this.controlEvent(ev)) {
			this.showEraserCursor(ev.clientX, ev.clientY, pen ? "pen" : "mouse");
		} else this.hideHoverEraserRing();
	}

export function installSlidesPointerPath(proto: SlidesDeck): void {
	installMethods(proto, {
		onPointerDown,
		beginInkAt,
		eraserRadiusPx,
		eraseAt,
		markErased,
		flushErase,
		capture,
		promoteToStroke,
		startRestedContact,
		liftAfterRest,
		onPointerMove,
		onPointerMoveBody,
		onPointerEnd,
		onHoldExpired,
		syncHoldTimer,
		endSilentLift,
		armQuietTimer,
		clearQuietTimer,
		onQuietExpired,
		logStrokeEndFocus,
		commitStroke,
		totalStrokes,
		redrawLiveStroke,
		showEraserCursor,
		hideEraserCursor,
		hideHoverEraserRing,
		watchEraserHover,
		watchEraserRing,
		checkEraserRing,
		hoverRingWanted,
		hoverEraserRing,
	});
}
