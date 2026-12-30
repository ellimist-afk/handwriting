import { sideButtonErasesEnabled } from "./TipMode";
import { sideButtonAirHover, sideButtonAirInterrupt } from "./SideButtonAir";
import { telemetry } from "../diag/Telemetry";
import { PAROLE_DIST_PX, PAROLE_MAX_CONTACT_PX, PAROLE_WINDOW_MS, paroleEarned, paroleRefusals, type LoneWatch } from "../input/PalmGate";
import { isAppleTouchPlatform, palmRadiusTrustworthy } from "../input/PalmShield";
import { PALM_RADIUS_KEYBOARD_PX } from "./StylusTouch";
import { PenSample, silentLift, TAP_MAX_MOVE_PX, TAP_MAX_MS } from "../input/PointerRouter";
import { hideProbeMarkers, markRawPointer } from "./PenProbe";
import { hitProbeDown, hitProbeHover, isHitProbeEnabled } from "./PenHitProbe";
import { scrollProbeTouch } from "./ScrollProbe";
import { diagnosticsEnabled } from "../diag/DiagSwitch";
import { deviceHasNeverSeenAPen } from "./PenToolsMode";
import { setPenInk } from "./PenInk";
import { installMethods } from "./InstallMethods";
import { flatPairPinches, penAway, penSeen, withinHandReach, type Contact, type Spot } from "./HandReach";
import { backstopMayEnd, computedTouchActionNote, csOf, guardEnabled, liveRouters, OWNERSHIP_TAIL_MS, tr, type InlinePenRouter } from "./InlinePenRouter";
import { mergeByFullerList, mergeHeldRaw, RAW_LIFT_WAIT_MS, releaseHeldRaw, traceHeldAtEnd, type HeldRaw } from "./InkFeedHeld";
import { PressedRunHold } from "./PressedRunHold";
import { othersMayScroll } from "./WhoScrolls";

const oneDecimal = (v: number): string => String(Math.round(v * 10) / 10);

function notePenPoint(router: InlinePenRouter, e: PointerEvent): void {
	router.penTrail.note(performance.now(), e.clientX, e.clientY);
}

function heldEndNote(router: InlinePenRouter, e: PointerEvent): string {
	const travelPx = Math.abs(e.clientX - router.paroleDownX) + Math.abs(e.clientY - router.paroleDownY);
	const sinceDownMs = performance.now() - router.paroleDownAt;
	const why = paroleRefusals({
		travelPx,
		sinceDownMs,
		penStrokeActive: router.anyPenStrokeActive(),
		contactPx: router.paroleContactPx,
		penContactOverlapped: router.paroleOverlapped,
		watch: loneWatchOf(router)?.watch,
	});
	return `touch PALM-BLOCKED end: travel ${Math.round(travelPx)} px in ${Math.round(sinceDownMs)} ms, parole refused: ${why.length > 0 ? why.join("; ") : "none at the lift"}`;
}

type TapStart = { x: number; y: number; at: number; caught: boolean; landedNow: number };
const tapStarts = new WeakMap<InlinePenRouter, Map<number, TapStart>>();
function noteTapStart(router: InlinePenRouter, e: PointerEvent, caught: boolean): void {
	let starts = tapStarts.get(router);
	if (!starts) tapStarts.set(router, (starts = new Map<number, TapStart>()));
	if (router.touchPos.size === 0 && router.activePenId === null) {
		starts.set(e.pointerId, { x: e.clientX, y: e.clientY, at: e.timeStamp, caught, landedNow: performance.now() });
	} else starts.clear();
}

function anyPaneHoveredSince(since: number): boolean {
	for (const r of liveRouters) if (r.gate.penHoveredSince(since)) return true;
	return false;
}

type SelectionTouch = { pointerId: number; x: number; y: number; down: PenSample; contactPx: number; settled?: boolean };
const selectionTouches = new WeakMap<InlinePenRouter, SelectionTouch>();

export function rebaseSelectionTouch(router: InlinePenRouter | null | undefined, map: (s: PenSample) => PenSample): void {
	const t = router ? selectionTouches.get(router) : undefined;
	if (!t) return;
	t.down = map(t.down);
	t.settled = true;
}

type SelectionClaimAnchor = { at: PenSample; settled: boolean };
const selectionClaimAnchors = new WeakMap<InlinePenRouter, SelectionClaimAnchor>();

export function takeSelectionClaimAnchor(router: InlinePenRouter | null | undefined): SelectionClaimAnchor | null {
	if (!router) return null;
	const a = selectionClaimAnchors.get(router) ?? null;
	selectionClaimAnchors.delete(router);
	return a;
}

const selectionTaken = new WeakMap<InlinePenRouter, number>();

function traceTakenEnd(router: InlinePenRouter, pointerId: number, e: PointerEvent | null, how: string): void {
	if (selectionTaken.get(router) !== pointerId) return;
	selectionTaken.delete(router);
	tr("selection-touch-end", e, `touch the selection took: ${how}`);
}

export const PALM_SIZED_RADIUS_PX = PALM_RADIUS_KEYBOARD_PX;

const contactRadius = (e: PointerEvent): number => Math.max(e.width || 0, e.height || 0) / 2;

function palmSizedTouch(e: PointerEvent): boolean {
	if (typeof navigator !== "undefined" && !palmRadiusTrustworthy(navigator)) return false;
	return contactRadius(e) >= PALM_SIZED_RADIUS_PX;
}

type Down = Contact & { since: number };
const touchSpots = new WeakMap<InlinePenRouter, Map<number, Down>>();
const handPalms = new WeakMap<InlinePenRouter, Set<number>>();

function spotsOf(router: InlinePenRouter): Map<number, Down> {
	let spots = touchSpots.get(router);
	if (!spots) touchSpots.set(router, (spots = new Map<number, Down>()));
	return spots;
}
function noteSpot(router: InlinePenRouter, e: PointerEvent, lands: boolean): void {
	const spots = spotsOf(router), was = lands ? undefined : spots.get(e.pointerId);
	spots.set(e.pointerId, {
		x: e.clientX,
		y: e.clientY,
		long: Math.max(contactRadius(e), was?.long ?? 0),
		short: Math.max(Math.min(e.width || 0, e.height || 0) / 2, was?.short ?? 0),
		since: was?.since ?? performance.now(),
	});
}

const windowTouches = new WeakMap<InlinePenRouter, number>();
export function noteWindowTouches(router: InlinePenRouter, count: number): void {
	windowTouches.set(router, count);
}

const landings = new WeakMap<InlinePenRouter, { at: number; spots: Map<number, Spot>; penNear: boolean; oldPalm: boolean; windowOpen: boolean }>();

function noteLanding(router: InlinePenRouter, e: PointerEvent): void {
	const before = landings.get(router), spots = spotsOf(router), at = performance.now();
	const others = [...new Set([...router.touchPos.keys(), ...router.guardTouches, ...router.swallowedTouches])].filter((id) => id !== e.pointerId && spots.has(id));
	landings.set(router, {
		at,
		spots: new Map([...others, e.pointerId].map((id) => [id, { ...spots.get(id)! }])),
		penNear: router.anyPenDown() || router.anyGateBlocksNewTouch(at) || (others.length > 0 && (before?.penNear ?? false)),
		oldPalm: others.some((id) => {
			const s = spots.get(id)!;
			return s.long >= PALM_SIZED_RADIUS_PX ? at - s.since > PAROLE_WINDOW_MS : router.swallowedTouches.has(id);
		}),
		windowOpen: router.manip.current === "touch-open" || router.manip.current === "touch-linger" || (others.length > 0 && (before?.windowOpen ?? false)),
	});
}

type LandedPair = { ids: [number, number]; was: [Spot, Spot]; ms: number; oldPalm: boolean };
function landedPair(router: InlinePenRouter): LandedPair | null {
	const landed = landings.get(router), now = performance.now();
	if (!landed || landed.spots.size !== 2 || landed.penNear || !router.nativeTouchWindow || !sizesHonest()) return null;
	const ids = [...landed.spots.keys()] as [number, number];
	if (router.pinchLive || router.activePenId !== null || !ids.some((id) => router.swallowedTouches.has(id))) return null;
	if (new Set([...router.touchPos.keys(), ...router.guardTouches, ...router.swallowedTouches]).size !== 2 || !(router.cb.pinchZoom?.() ?? true)) return null;
	if (router.anyPenDown() || router.anyGateBlocksNewTouch(now) || ids.some((id) => restedThroughPen.get(router)?.has(id))) return null;
	return { ids, was: [landed.spots.get(ids[0])!, landed.spots.get(ids[1])!], ms: now - landed.at, oldPalm: landed.oldPalm };
}

function flatPair(router: InlinePenRouter): LandedPair | null {
	const pair = landedPair(router);
	return pair && !pair.oldPalm && pair.ms <= PAROLE_WINDOW_MS && (windowTouches.get(router) ?? 0) <= 2 ? pair : null;
}

const windowCarried = new WeakMap<InlinePenRouter, number>();

function carryBesideFlat(router: InlinePenRouter): void {
	if (router.manip.current !== "touch-open" || router.assistPointerId !== null || router.cb.pinchZoom?.() !== true) return;
	const id = landedPair(router)?.ids.find((i) => router.touchPos.has(i)), at = id === undefined ? undefined : spotsOf(router).get(id);
	if (id === undefined || !at) return;
	windowCarried.set(router, id);
	router.beginAssist({ pointerId: id, clientX: at.x, clientY: at.y });
	tr("guard", null, `touch ${id} beside a flat touch in the native window: carried by the assist`);
}

export function pairIsOurs(router: InlinePenRouter): boolean {
	return router.cb.pinchZoom?.() === true && landings.get(router)?.windowOpen === true && ((router.touchPos.size === 2 && !restedInPair(router)) || router.guardTouches.has(windowCarried.get(router) ?? Number.NaN) || flatPair(router) !== null);
}

const flatPinches = new WeakMap<InlinePenRouter, [number, number]>();
const inFlatPinch = (router: InlinePenRouter): boolean => flatPinches.get(router)?.some((id) => router.touchPos.has(id)) ?? false;

function flatLeftIsHand(router: InlinePenRouter, lifted: number): void {
	const ids = flatPinches.get(router);
	if (!ids?.includes(lifted)) return;
	flatPinches.delete(router);
	const left = ids[0] === lifted ? ids[1] : ids[0], spot = spotsOf(router).get(left);
	if (!spot || !router.touchPos.has(left) || spot.long < PALM_SIZED_RADIUS_PX) return;
	router.palmStopsPan(left);
	router.swallowedTouches.add(left);
	handPalms.get(router)?.add(left);
	spot.since = Number.NEGATIVE_INFINITY;
}

function flatPairTurnsPinch(router: InlinePenRouter, e: PointerEvent): boolean {
	const pair = flatPair(router), spots = spotsOf(router);
	if (!pair?.ids.includes(e.pointerId)) return false;
	const { ids } = pair, is = [spots.get(ids[0]), spots.get(ids[1])] as const;
	if (!is[0] || !is[1] || !flatPairPinches(pair.was, [is[0], is[1]], pair.ms, penAway())) return false;
	landings.get(router)?.spots.clear();
	flatPinches.set(router, ids);
	loneWatches.delete(router);
	lonePans.delete(router);
	tapStarts.get(router)?.clear();
	selectionTouches.delete(router);
	router.paroleId = null;
	router.paroleOverlapped = false;
	for (const [i, id] of ids.entries()) {
		router.swallowedTouches.delete(id);
		handPalms.get(router)?.delete(id);
		if (!router.guardTouches.has(id)) {
			router.guardTouches.add(id);
			router.manip.touchStart();
		}
		router.touchPos.set(id, { x: is[i]!.x, y: is[i]!.y });
	}
	tr("guard", e, `flat pair is a pinch: ${Math.round(is[0].long)}x${Math.round(is[0].short)} and ${Math.round(is[1].long)}x${Math.round(is[1].short)} px, ${Math.round(pair.ms)} ms after the second landing`);
	router.startPinch(e);
	return true;
}

function palmWithinReach(router: InlinePenRouter, p: Spot, except: number): number | null {
	const palms = handPalms.get(router);
	if (!palms) return null;
	const spots = spotsOf(router);
	let near: number | null = null;
	for (const id of palms) {
		if (id === except) continue;
		if (!router.swallowedTouches.has(id)) {
			palms.delete(id);
			continue;
		}
		const s = spots.get(id);
		if (!s || !withinHandReach(p, s)) continue;
		const d = Math.hypot(p.x - s.x, p.y - s.y);
		if (near === null || d < near) near = d;
	}
	return near;
}

function handTakes(router: InlinePenRouter, id: number, e: PointerEvent, distance: number): void {
	if (router.pinchLive && router.touchPos.has(id)) router.endPinch(e, router.pinchCentroid());
	if (router.touchPos.has(id) || router.assistPointerId === id || router.guardTouches.has(id)) router.palmStopsPan(id);
	tapStarts.get(router)?.delete(id);
	if (selectionTouches.get(router)?.pointerId === id) selectionTouches.delete(router);
	if (router.paroleId === id) {
		router.paroleId = null;
		router.paroleOverlapped = false;
	}
	router.swallowedTouches.add(id);
	telemetry.bump("inline.hand");
	tr(e.type, e, `touch HAND: touch ${id} already down ${Math.round(distance)} px from a palm, pan and pinch stopped`);
}

const loneWatches = new WeakMap<InlinePenRouter, { id: number; watch: LoneWatch; palm: boolean }>();
const lonePans = new WeakMap<InlinePenRouter, { id: number; palm: boolean }>();

function loneWatchOf(router: InlinePenRouter): { watch: LoneWatch; palm: boolean } | undefined {
	const w = loneWatches.get(router);
	return w && w.id === router.paroleId ? w : undefined;
}

function aloneOnGlass(router: InlinePenRouter, id: number): boolean {
	if (router.activePenId !== null || router.touchPos.size > 0 || router.guardTouches.size > 0 || router.assistPointerId !== null) return false;
	for (const other of router.swallowedTouches) if (other !== id) return false;
	return true;
}

const sizesHonest = (): boolean => typeof navigator === "undefined" || palmRadiusTrustworthy(navigator);

function watchLonePalm(router: InlinePenRouter, e: PointerEvent): void {
	router.paroleId = e.pointerId;
	router.paroleDownX = e.clientX;
	router.paroleDownY = e.clientY;
	router.paroleDownAt = performance.now();
	router.paroleContactPx = Math.max(e.width || 0, e.height || 0);
	router.paroleOverlapped = false;
	loneWatches.set(router, { id: e.pointerId, watch: router.anyGateBlocksNewTouch(performance.now()) ? "lone" : "away", palm: true });
}

function secondTouchLands(router: InlinePenRouter, e: PointerEvent): void {
	const w = loneWatches.get(router);
	loneWatches.delete(router);
	if (w && w.id !== e.pointerId && w.id === router.paroleId) {
		router.paroleId = null;
		router.paroleOverlapped = false;
		tr("pointerdown", e, `touch ${w.id} watch ended: a second touch landed`);
	}
	const p = lonePans.get(router);
	lonePans.delete(router);
	if (!p?.palm || p.id === e.pointerId) return;
	if (!router.touchPos.has(p.id) && router.assistPointerId !== p.id && !router.guardTouches.has(p.id)) return;
	router.palmStopsPan(p.id);
	tapStarts.get(router)?.delete(p.id);
	router.swallowedTouches.add(p.id);
	if (router.nativeTouchWindow) {
		let palms = handPalms.get(router);
		if (!palms) handPalms.set(router, (palms = new Set<number>()));
		palms.add(p.id);
	}
	telemetry.bump("inline.palmSized");
	tr("pointerdown", e, `touch ${p.id} PALM-SIZED: a second touch landed, its lone pan stopped`);
}

function lonePanGoesOn(router: InlinePenRouter, e: PointerEvent): boolean {
	const p = lonePans.get(router);
	if (p?.id !== e.pointerId || router.anyPenDown()) return false;
	if (!p.palm) {
		p.palm = true;
		tr("pointermove", e, `touch PALM-SIZED while panning alone: the pan goes on, radius ${oneDecimal(contactRadius(e))} px`);
	}
	return true;
}

const restedThroughPen = new WeakMap<InlinePenRouter, Set<number>>();

function restedInPair(router: InlinePenRouter): boolean {
	const rested = restedThroughPen.get(router);
	if (!rested || rested.size === 0) return false;
	for (const id of router.touchPos.keys()) if (rested.has(id)) return true;
	return false;
}

function palmAnchorsHand(router: InlinePenRouter, e: PointerEvent): void {
	if (!router.nativeTouchWindow) return;
	let palms = handPalms.get(router);
	if (!palms) handPalms.set(router, (palms = new Set<number>()));
	palms.add(e.pointerId);
	if (router.penOff()) return;
	const at = { x: e.clientX, y: e.clientY };
	const spots = spotsOf(router);
	const down = new Set<number>([...router.touchPos.keys(), ...router.guardTouches]);
	if (router.assistPointerId !== null) down.add(router.assistPointerId);
	if (router.paroleId !== null) down.add(router.paroleId);
	down.delete(e.pointerId);
	if (router.activeIsFinger && router.activePenId !== null) down.delete(router.activePenId);
	for (const id of down) {
		if (palms.has(id)) continue;
		const s = spots.get(id);
		if (s && withinHandReach(s, at)) handTakes(router, id, e, Math.hypot(s.x - at.x, s.y - at.y));
	}
}

const PIN_MAX_CONTACT_PX = PALM_SIZED_RADIUS_PX * 2;

function selectionContactPx(e: PointerEvent): number {
	return typeof navigator !== "undefined" && isAppleTouchPlatform(navigator) ? 0 : Math.max(e.width || 0, e.height || 0);
}

function selectionPartTakes(part: boolean | "pin" | undefined, contactPx: number): boolean {
	if (!part || contactPx >= PIN_MAX_CONTACT_PX) return false;
	return contactPx <= PAROLE_MAX_CONTACT_PX || part === "pin";
}

function selectionTakesTouch(router: InlinePenRouter, e: PointerEvent): boolean {
	if (!router.cb.claimTouch || router.touchPos.size !== 0 || router.activePenId !== null || router.fingerInkBlockedUntilAllLift) return false;
	const contactPx = selectionContactPx(e);
	if (contactPx >= PIN_MAX_CONTACT_PX) return false;
	router.refreshRect();
	return selectionPartTakes(router.cb.claimTouch(router.sampleFrom(e)), contactPx);
}

export const TAP_FALLOUT_MS = 350;
export const TAP_FALLOUT_PX = 24;
const TAP_FALLOUT_EVENTS = ["touchend", "mousedown", "mouseup", "click"] as const;
const tapEaters = new WeakMap<InlinePenRouter, () => void>();
const tapEaterDisposers = new WeakMap<InlinePenRouter, () => void>();

function eatTapFallout(router: InlinePenRouter, e: PointerEvent): void {
	tapEaters.get(router)?.();
	const win = router.winRef, x = e.clientX, y = e.clientY;
	const near = (ev: Event): boolean => {
		const t = (ev as TouchEvent).changedTouches?.[0], m = ev as MouseEvent;
		const cx = t ? t.clientX : m.clientX, cy = t ? t.clientY : m.clientY;
		return typeof cx !== "number" || typeof cy !== "number" || Math.hypot(cx - x, cy - y) <= TAP_FALLOUT_PX;
	};
	const eat = (ev: Event): void => {
		if (!near(ev)) return;
		ev.preventDefault();
		if (ev.type !== "touchend") ev.stopPropagation();
		if (ev.type === "click") stop();
	};
	let timer: number | null = null;
	const stop = (): void => {
		for (const type of TAP_FALLOUT_EVENTS) win.removeEventListener(type, eat, { capture: true });
		if (timer !== null) win.clearTimeout(timer);
		timer = null;
		if (tapEaters.get(router) === stop) tapEaters.delete(router);
	};
	for (const type of TAP_FALLOUT_EVENTS) win.addEventListener(type, eat, { capture: true, passive: false });
	timer = win.setTimeout(stop, TAP_FALLOUT_MS);
	tapEaters.set(router, stop);
	let drop = tapEaterDisposers.get(router);
	if (!drop) tapEaterDisposers.set(router, (drop = () => tapEaters.get(router)?.()));
	if (!router.disposers.includes(drop)) router.disposers.push(drop);
}

declare module "./InlinePenRouter" {
	interface InlinePenRouter {
		pointerDown(e: PointerEvent): void;
		claimFingerInk(e: PointerEvent, down?: PenSample, landed?: { x: number; y: number }): void;
		cancelFingerInkForPinch(): void;
		commitFingerInkForPenPreemption(): void;
		traceHover(e: PointerEvent): void;
		pointerMove(e: PointerEvent): void;
		pointerRawUpdate(e: PointerEvent): void;
		feedBeforeSilentLift(e: PointerEvent): void;
		smoothed(samples: PenSample[]): PenSample[];
		pointerUpOrCancel(e: PointerEvent): void;
		resumeEaseIfIdle(): void;
		endPenStroke(e: PointerEvent, viaFallback: boolean): void;
		settleHeldLift(endedBy: string): boolean;
		dropPressedRun(): void;
		retireAllContactsOnNativeEnd(): void;
		retireEndedFingerContact(pointerId: number): void;
		armEndBackstop(): void;
		disarmEndBackstop(): void;
	}
}


	const airPress = new WeakMap<InlinePenRouter, number>();

	const pressedRuns = new WeakMap<InlinePenRouter, PressedRunHold<PointerEvent>>();
	function pressedRunOf(router: InlinePenRouter): PressedRunHold<PointerEvent> {
		let hold = pressedRuns.get(router);
		if (!hold) pressedRuns.set(router, (hold = new PressedRunHold<PointerEvent>()));
		return hold;
	}

	function takePressedRun(router: InlinePenRouter, e: PointerEvent): PointerEvent[] {
		if (e.pointerType !== "pen") return [];
		const hold = pressedRuns.get(router);
		if (!hold) return [];
		return mergeByFullerList(hold.take(e.pointerId, e.timeStamp, e.buttons, performance.now()));
	}

	function joinPressedRun(router: InlinePenRouter, e: PointerEvent, joined: readonly PointerEvent[]): void {
		const fed = router.inkFeed.feed(joined.map((ce) => ce.timeStamp));
		const samples: PenSample[] = [];
		let last: PointerEvent | undefined;
		for (const i of fed) {
			const ce = joined[i];
			if (ce !== undefined) {
				samples.push(router.sampleFrom(ce));
				last = ce;
			}
		}
		if (last === undefined) return;
		if (diagnosticsEnabled()) {
			tr("pointerdown", e, `LATE DOWN: ${samples.length} pressed sample(s) seen before this pointerdown joined the stroke`, csOf(joined), "sample");
		}
		router.cb.onPenRaw(router.smoothed(samples), last);
	}

	function contactUpTo(router: InlinePenRouter, e: PointerEvent, cutoff: number): PointerEvent[] {
		const coalesced = typeof e.getCoalescedEvents === "function" ? e.getCoalescedEvents() : [];
		const list = coalesced.length > 0 ? coalesced : [e];
		return list.filter((ce) =>
			ce.pointerType === "pen" && ce.pointerId === router.activePenId && ce.timeStamp <= cutoff && !silentLift(ce)
		);
	}

	function holdRawLift(router: InlinePenRouter, e: PointerEvent): void {
		const events = contactUpTo(router, e, e.timeStamp);
		const lift: HeldRaw = { e, events };
		const contact: HeldRaw = { e: events.at(-1) ?? e, events };
		const timer = window.setTimeout(() => {
			if (router.inkFeed.liftWaiting() === lift) endRawLift(router, null, `no move ${RAW_LIFT_WAIT_MS} ms after the lift`);
		}, RAW_LIFT_WAIT_MS);
		router.inkFeed.holdLift(lift, contact, () => window.clearTimeout(timer));
		if (diagnosticsEnabled()) {
			tr(e.type, e, `lift on the raw stream before the stroke's first move: the stroke waits for that move (${RAW_LIFT_WAIT_MS} ms at most)`, csOf(events), "annotation");
		}
	}

	function endRawLift(router: InlinePenRouter, move: PointerEvent | null, endedBy: string): void {
		const lift = router.inkFeed.takeLift();
		if (lift === null || router.activePenId === null) return;
		const e = lift.e;
		const heldRaws = router.inkFeed.heldCount();
		if (move === null) {
			traceHeldAtEnd(e, heldRaws, endedBy);
		} else if (diagnosticsEnabled()) {
			tr(move.type, move, `lift on the raw stream released by this move: ${heldRaws} raw(s) merged`, undefined, "annotation");
		}
		const own = move === null ? [] : contactUpTo(router, move, e.timeStamp);
		const events = mergeHeldRaw(router, own).filter((ce) => ce.timeStamp <= e.timeStamp);
		const fed = router.inkFeed.feed(events.map((ce) => ce.timeStamp));
		const samples: PenSample[] = [];
		let lastContact: PointerEvent | undefined;
		for (const i of fed) {
			const ce = events[i];
			if (ce !== undefined) {
				samples.push(router.sampleFrom(ce));
				lastContact = ce;
			}
		}
		if (diagnosticsEnabled() && samples.length > 0) {
			tr(e.type, e, `pre-lift INK-FED ${samples.length} sample(s)`, csOf(events), "sample");
		}
		if (lastContact !== undefined) router.cb.onPenRaw(samples, lastContact);
		router.silentLiftEnds++;
		telemetry.bump("inline.penUp.silentLift");
		tr(e.type, e, "SILENT LIFT, TERMINATES STROKE", undefined, "lifecycle", "silent-lift");
		if ((e.buttons & 2) !== 0) airPress.set(router, e.pointerId);
		router.endPenStroke(e, false);
	}

	const endedTouch = new WeakMap<InlinePenRouter, number>();

	export function awaitLift(router: InlinePenRouter): void {
		window.clearTimeout(endedTouch.get(router));
		endedTouch.set(router, window.setTimeout(() => router.settleHeldLift(`no lift in ${RAW_LIFT_WAIT_MS} ms`), RAW_LIFT_WAIT_MS));
	}

	function settleHeldLift(this: InlinePenRouter, endedBy: string): boolean {
		if (this.activePenId === null) return false;
		if (this.inkFeed.liftWaiting() !== null) {
			endRawLift(this, null, endedBy);
			return true;
		}
		if (!endedTouch.has(this)) return false;
		tr("touchend", null, `pen ${this.activePenId} sent no lift after its touch end, STROKE ENDED: ${endedBy}`);
		return this.finishActiveStroke({ keepTouches: true });
	}

	function dropPressedRun(this: InlinePenRouter): void {
		pressedRuns.get(this)?.clear();
	}

	function pointerDown(this: InlinePenRouter, e: PointerEvent): void {
		if (e.pointerType === "pen") penSeen();
		if (this.inkFeed.liftWaiting() !== null) endRawLift(this, null, "pointerdown");
		tapEaters.get(this)?.();
		const caughtGlide = this.flingRaf !== 0 || (this.cb.easePlaying?.() ?? false);
		this.cb.onViewportInput?.();
		this.cancelFling();
		{
			const held = sideButtonAirInterrupt();
			if (held !== null) tr("pointerdown", e, held);
		}
		const lateJoin = takePressedRun(this, e);
		if (e.pointerType === "touch") {
			this.lastTouchAt = performance.now();
			scrollProbeTouch();
			noteSpot(this, e, true);
			restedThroughPen.get(this)?.delete(e.pointerId);
			if (this.cb.touchJoinsNoPinch?.(this.anyPenWithin(this.lastTouchAt, OWNERSHIP_TAIL_MS))) {
				let rested = restedThroughPen.get(this);
				if (!rested) restedThroughPen.set(this, (rested = new Set<number>()));
				rested.add(e.pointerId);
			}
			if (
				e.isPrimary &&
				!this.touchPos.has(e.pointerId) &&
				(this.touchPos.size > 0 || this.guardTouches.size > 0 || this.assistPointerId !== null || this.swallowedTouches.size > 0)
			) {
				tr("pointerdown", e, "primary touch with a contact still held: lost lift retired");
				this.retireAllContactsOnNativeEnd();
				this.swallowedTouches.clear();
			}
			noteLanding(this, e);
			secondTouchLands(this, e);
			noteTapStart(this, e, caughtGlide);
			if (!this.handOnGlass()) for (const r of liveRouters) r.cb.onHandOnGlass?.();
			if (selectionTouches.get(this)?.pointerId !== e.pointerId) selectionTouches.delete(this);
			if (palmSizedTouch(e)) {
				const alone = aloneOnGlass(this, e.pointerId) && !this.anyPenDown();
				this.swallowedTouches.add(e.pointerId);
				telemetry.bump("inline.palmSized");
				tr("pointerdown", e, `touch PALM-SIZED: no pan, no pinch, radius ${oneDecimal(contactRadius(e))} px`);
				if (alone) watchLonePalm(this, e);
				palmAnchorsHand(this, e);
				carryBesideFlat(this);
				e.preventDefault();
				e.stopPropagation();
				return;
			}
			const reach = this.penOff() ? null : palmWithinReach(this, { x: e.clientX, y: e.clientY }, e.pointerId);
			if (reach !== null) {
				this.swallowedTouches.add(e.pointerId);
				telemetry.bump("inline.hand");
				tr("pointerdown", e, `touch HAND: ${Math.round(reach)} px from a palm, no pan, no pinch, no tap`);
				e.preventDefault();
				e.stopPropagation();
				return;
			}
			const onSelection = selectionTakesTouch(this, e);

			if (
				!onSelection &&
				!this.fingerInkBlockedUntilAllLift &&
				this.activePenId === null &&
				this.touchPos.size === 0 &&
				(this.cb.fingerInk?.() ?? false)
			) {
				this.guardTouches.add(e.pointerId);
				this.touchPos.set(e.pointerId, { x: e.clientX, y: e.clientY });
				this.applyGuard(this.manip.touchStart(), "finger-ink");
				this.claimFingerInk(e);
				return;
			}

			if (this.activeIsFinger && this.activePenId !== null) {
				this.guardTouches.add(e.pointerId);
				this.touchPos.set(e.pointerId, { x: e.clientX, y: e.clientY });
				this.manip.touchStart();
				this.cancelFingerInkForPinch();
				if (this.touchPos.size === 2 && (this.cb.pinchZoom?.() ?? true)) this.beginPinch(e);
				e.preventDefault();
				e.stopPropagation();
				return;
			}
			if (this.anyGateBlocksNewTouch(performance.now())) {
				this.palmsBlocked++;
				telemetry.bump("inline.palmBlocked");
				this.swallowedTouches.add(e.pointerId);
				this.paroleId = e.pointerId;
				this.paroleDownX = e.clientX;
				this.paroleDownY = e.clientY;
				this.paroleDownAt = performance.now();
				this.paroleContactPx =
					typeof navigator !== "undefined" && isAppleTouchPlatform(navigator)
						? 0
						: Math.max(e.width || 0, e.height || 0);
				this.paroleOverlapped = this.anyPenDown();
				if (!this.paroleOverlapped && this.paroleContactPx > PAROLE_MAX_CONTACT_PX && sizesHonest() && aloneOnGlass(this, e.pointerId))
					loneWatches.set(this, { id: e.pointerId, watch: "lone", palm: false });
				tr(
					"pointerdown",
					e,
					(this.paroleOverlapped
						? "touch PALM-BLOCKED (landed mid-stroke: palm for life)"
						: "touch PALM-BLOCKED (parole watched)") + `, contact ${oneDecimal(e.width || 0)}x${oneDecimal(e.height || 0)} px`
				);
				e.preventDefault();
				e.stopPropagation();
				return;
			}
			if (aloneOnGlass(this, e.pointerId)) lonePans.set(this, { id: e.pointerId, palm: false });
			if (this.touchPos.size === 1 && !(this.cb.pinchZoom?.() ?? true)) {
				const first = this.assistPointerId;
				if (first !== null && this.assistEngaged && this.touchPos.has(first)) this.yieldAssistToHost(first);
				else if (first !== null) {
					this.assistPointerId = null;
					this.assistSamples = [];
				}
				return;
			}
			this.guardTouches.add(e.pointerId);
			this.touchPos.set(e.pointerId, { x: e.clientX, y: e.clientY });
			const d = this.manip.touchStart();
			if (this.touchPos.size === 2) {
				this.beginPinch(e);
				e.preventDefault();
				e.stopPropagation();
				return;
			}
			this.applyGuard(d, "touch");
			if (this.fingerInkBlockedUntilAllLift) {
				e.preventDefault();
				e.stopPropagation();
				return;
			}
			if (onSelection) {
				selectionTouches.set(this, { pointerId: e.pointerId, x: e.clientX, y: e.clientY, down: this.sampleFrom(e), contactPx: selectionContactPx(e) });
				tr("pointerdown", e, "touch on the selection (waits for the tap limit)");
				return;
			}
			const edgeStart = this.dragBeginsAgainstAnEnd();
			this.assistGateReadout = { assistThisGesture: d.assistThisGesture, guardEnabled, edgeStart, took: false };
			if (this.canvasMomentumDisabled || (d.assistThisGesture && guardEnabled) || edgeStart) {
				this.assistGateReadout.took = true;
				this.beginAssist(e);
				tr("pointerdown", e, "touch (guard held; assist will carry this gesture)");
			} else {
				othersMayScroll(this.scrollEl);
				tr(
					"pointerdown",
					e,
					d.touchAction === ""
						? `touch passthrough (native window)${computedTouchActionNote("touched element", e.target)}`
						: "touch (guard held)"
				);
				carryBesideFlat(this);
			}
			return;
		}
		if (e.pointerType === "pen" && this.activeIsFinger) {
			this.commitFingerInkForPenPreemption();
		}
		if (e.pointerType === "pen" && deviceHasNeverSeenAPen() && this.penOff()) {
			setPenInk(true);
		}
		if (e.pointerType === "pen" && this.penOff()) {
			tr("pointerdown", e, "pen NOT CLAIMED: pen off on this surface");
			return;
		}
		if (e.pointerType !== "pen") {
			if (!this.mouseMayStartOrHover(e) || (e.buttons & 1) === 0) return;
		}
		if (this.activePenId !== null) {
			tr("pointerdown", e, `pen IGNORED: stroke ${this.activePenId} still active`);
			if (isHitProbeEnabled()) hitProbeDown(e, false, this.scrollEl);
			return;
		}
		if (e.pointerType === "pen" && (e.buttons & 2) !== 0 && (e.buttons & 1) === 0 && (e.buttons & 32) === 0 && e.pressure === 0) {
			airPress.set(this, e.pointerId);
			tr("pointerdown", e, `pen NOT CLAIMED: button pressed in the air (buttons=${e.buttons}); the tip landing claims`);
			return;
		}

		const kind =
			(e.buttons & 32) !== 0 || e.button === 5 || (sideButtonErasesEnabled() && (e.buttons & 2) !== 0)
				? "eraser"
				: (e.buttons & 2) !== 0
					? "side"
					: "tip";
		{
			const now = performance.now();
			const ago = (at: number) =>
				at === Number.NEGATIVE_INFINITY ? "never" : `${(now - at).toFixed(0)}ms ago`;
			tr(
				"pointerdown",
				e,
				`pen CLAIMED (${kind}) guard=${this.guardApplied ? "prearmed" : "COLD"}` +
					` | last finger ${ago(this.lastTouchAt)}, last pen hover ${ago(this.lastPenHoverAt)}` +
					` | touch-action at entry "${this.scrollEl.style.touchAction || "(unset)"}"`
			);
		}
		this.strokeDownAt = performance.now();
		this.firstRawTraced = false;
		this.claimY = e.clientY;
		this.claimX = e.clientX;
		this.claimAt = e.timeStamp;
		this.inkFeed.strokeStart(e.timeStamp, this.strokeDownAt);
		this.armOwnership();
		for (const r of liveRouters) {
			if (r.assistPointerId !== null) {
				tr("guard", e, `assist cancelled: leading touch ${r.assistPointerId} reclassified as palm`);
				r.assistPointerId = null;
				r.assistEngaged = false;
				r.assistSamples = [];
				r.releaseOverscrollPull();
			}
			const landed = landings.get(r);
			if (landed) landed.penNear = true;
			if ((!r.pinchLive || inFlatPinch(r)) && r.touchPos.size > 0) {
				let rested = restedThroughPen.get(r);
				if (!rested) restedThroughPen.set(r, (rested = new Set<number>()));
				for (const id of r.touchPos.keys()) rested.add(id);
			}
			if (r.pinchLive) {
				r.pinchLive = false;
				r.cb.onPinch("end", 1, r.pinchCentroid());
				r.rebasePinch();
				tr("guard", e, "pinch cancelled: pen claimed the surface");
			}
			if (r !== this) r.finishStrandedPenStroke();
			r.voidParoleOnPenDown(e);
			tapStarts.get(r)?.clear();
			if (r !== this && r.manip.current === "armed-assist") r.applyGuard(r.manip.penSignal(), "pen-down in another pane");
		}
		this.gesturePanned = false;
		this.applyGuard(this.manip.penSignal(), "pen-down");
		e.preventDefault();
		e.stopPropagation();
		this.activePenId = e.pointerId;
		this.activeIsPen = e.pointerType === "pen";
		if (this.activeIsPen) notePenPoint(this, e);
		this.penDowns++;
		telemetry.bump("inline.penDown");
		this.armEndBackstop();
		this.gate.penStrokeStarted();
		this.touchesAtStrokeStart = new Set(this.liveTouchIds);
		try {
			this.scrollEl.setPointerCapture(e.pointerId);
		} catch {
			/* empty */
		}
		if (isHitProbeEnabled()) hitProbeDown(e, true, this.scrollEl);
		if (this.mouseActsAsPen(e)) {
			this.mouseTrail.reset();
			this.mouseStrokeTrail = this.mouseTrail;
		} else {
			this.mouseStrokeTrail = null;
		}
		this.cb.onViewportInput?.();
		this.cb.onBeforePenDown?.();
		this.claimY = null;
		this.refreshRect();
		const s = this.sampleFrom(e);
		if (diagnosticsEnabled()) {
			const scale = this.scaleProvider();
			const pan = this.originPan?.();
			const panX = pan && Number.isFinite(pan.x) ? pan.x : 0;
			const panY = pan && Number.isFinite(pan.y) ? pan.y : 0;
			const offsetX = Number.isFinite(e.offsetX) ? e.offsetX : -1;
			const offsetY = Number.isFinite(e.offsetY) ? e.offsetY : -1;
			const tgt = e.target === this.rectEl ? 1 : 0;
			tr(
				"guard",
				e,
				`geo rect=(${this.rect.left.toFixed(3)},${this.rect.top.toFixed(3)})` +
					` scale=${scale.toFixed(3)} pan=(${panX.toFixed(3)},${panY.toFixed(3)})` +
					` offset=(${offsetX.toFixed(3)},${offsetY.toFixed(3)}) tgt=${tgt}` +
					` sample=(${s.x.toFixed(3)},${s.y.toFixed(3)})`
			);
		}
		this.cb.onPenDown(s, e);
		this.passPenClaim();
		if (lateJoin.length > 0) joinPressedRun(this, e, lateJoin);
	}

	function claimFingerInk(this: InlinePenRouter, e: PointerEvent, down?: PenSample, landed?: { x: number; y: number; settled?: boolean }): void {
		this.strokeDownAt = performance.now();
		this.firstRawTraced = false;
		this.claimY = landed?.y ?? e.clientY;
		this.claimX = landed?.x ?? e.clientX;
		this.claimAt = down ? down.timestamp : e.timeStamp;
		this.inkFeed.strokeStart(down ? down.timestamp : e.timeStamp);
		e.preventDefault();
		e.stopPropagation();
		this.activePenId = e.pointerId;
		this.activeIsPen = false;
		this.activeIsFinger = true;
		this.penDowns++;
		telemetry.bump("inline.fingerDown");
		this.armEndBackstop();
		try {
			this.scrollEl.setPointerCapture(e.pointerId);
		} catch {
			/* empty */
		}
		this.mouseStrokeTrail = null;
		this.cb.onViewportInput?.();
		this.cb.onBeforePenDown?.();
		this.claimY = null;
		this.refreshRect();
		selectionTaken.delete(this);
		if (down && landed) {
			const at = this.sampleFrom({ clientX: landed.x, clientY: landed.y, pointerType: e.pointerType, pressure: e.pressure, timeStamp: down.timestamp, tiltX: down.tiltX, tiltY: down.tiltY } as PointerEvent);
			selectionClaimAnchors.set(this, { at: { ...down, x: at.x, y: at.y }, settled: landed.settled === true });
			selectionTaken.set(this, e.pointerId);
		}
		this.cb.onPenDown(down ?? this.sampleFrom(e), e);
	}

	function cancelFingerInkForPinch(this: InlinePenRouter): void {
		if (this.activePenId === null || !this.activeIsFinger) return;
		const pointerId = this.activePenId;
		traceTakenEnd(this, pointerId, null, "ended by a pinch");
		this.activePenId = null;
		this.activeIsFinger = false;
		this.fingerInkBlockedUntilAllLift = true;
		try {
			this.scrollEl.releasePointerCapture(pointerId);
		} catch {
			/* empty */
		}
		this.disarmEndBackstop();
		this.inkFeed.strokeEnd();
		this.mouseStrokeTrail = null;
		this.cb.onFingerInkCancelled?.();
	}

	function commitFingerInkForPenPreemption(this: InlinePenRouter): void {
		if (this.activePenId === null || !this.activeIsFinger) return;
		const pointerId = this.activePenId;
		traceTakenEnd(this, pointerId, null, "ended by a pen landing");
		this.activePenId = null;
		this.activeIsFinger = false;
		try {
			this.scrollEl.releasePointerCapture(pointerId);
		} catch {
			/* empty */
		}
		this.penUps++;
		telemetry.bump("inline.fingerUp.penPreempted");
		this.disarmEndBackstop();
		this.inkFeed.strokeEnd();
		this.mouseStrokeTrail = null;
		this.touchesAtStrokeStart.clear();
		hideProbeMarkers();
		this.cb.onPenUp();
	}

	function traceHover(this: InlinePenRouter, e: PointerEvent): void {
		if (!diagnosticsEnabled()) return;
		const now = performance.now();
		if (e.buttons === this.lastHoverButtons && now - this.lastHoverTraceAt < 150) return;
		this.lastHoverTraceAt = now;
		this.lastHoverButtons = e.buttons;
		tr(
			"pen-hover",
			e,
			`NO CONTACT CLAIMED; buttons=${e.buttons} pressure=${e.pressure.toFixed(3)}` +
				(e.buttons !== 0 ? "  <-- PRESSED BUT NO pointerdown" : "")
		);
	}

	function pointerMove(this: InlinePenRouter, e: PointerEvent): void {
		if (e.pointerType === "pen") penSeen();
		const ownedFinger =
			e.pointerType === "touch" && this.activeIsFinger && e.pointerId === this.activePenId;
		if (ownedFinger && this.touchPos.has(e.pointerId)) {
			this.touchPos.set(e.pointerId, { x: e.clientX, y: e.clientY });
		}
		if (e.pointerType === "mouse" && !this.ownedMouseStroke(e) && this.penTrail.near(performance.now(), e.clientX, e.clientY)) return;
		if (e.pointerType === "mouse" && !this.mouseMayStartOrHover(e) && !this.anyPenClaimed()) {
			if (this.cb.onForeignPointer) this.cb.onForeignPointer();
			else this.cb.onPenLeave();
		}
		if (e.pointerType === "touch" && !ownedFinger) {
			this.lastTouchAt = performance.now();
			scrollProbeTouch();
			noteSpot(this, e, false);
			if (flatPairTurnsPinch(this, e)) {
				e.preventDefault();
				e.stopPropagation();
				return;
			}
			const waiting = selectionTouches.get(this);
			if (waiting?.pointerId === e.pointerId) {
				this.touchPos.set(e.pointerId, { x: e.clientX, y: e.clientY });
				const nowPx = selectionContactPx(e);
				if (nowPx >= PIN_MAX_CONTACT_PX) {
					selectionTouches.delete(this);
					this.palmStopsPan(e.pointerId);
					tapStarts.get(this)?.delete(e.pointerId);
					this.swallowedTouches.add(e.pointerId);
					telemetry.bump("inline.palmSized");
					tr("pointermove", e, `touch on the selection PALM-SIZED in the wait: no claim, no pan, ${oneDecimal(nowPx)} px across`);
					if (palmSizedTouch(e)) palmAnchorsHand(this, e);
					e.preventDefault();
					e.stopPropagation();
					return;
				}
				if (Math.hypot(e.clientX - waiting.x, e.clientY - waiting.y) <= TAP_MAX_MOVE_PX) return;
				if (flatPair(this) !== null) return;
				selectionTouches.delete(this);
				if (
					this.activePenId !== null ||
					this.fingerInkBlockedUntilAllLift ||
					this.anyGateBlocksNewTouch(performance.now()) ||
					!selectionPartTakes(this.cb.claimTouch?.(waiting.down), waiting.contactPx)
				) {
					this.swallowedTouches.add(e.pointerId);
					tr("pointermove", e, "touch on the selection passed the tap limit: the pen, the palm gate or the selection said no, swallowed");
					e.preventDefault();
					e.stopPropagation();
					return;
				}
				tr("pointermove", e, "touch on the selection passed the tap limit: claimed");
				this.claimFingerInk(e, waiting.down, waiting);
				this.pointerMove(e);
				return;
			}
			if (this.swallowedTouches.has(e.pointerId)) {
				const lone = loneWatchOf(this);
				if (e.pointerId === this.paroleId && !lone?.palm && palmSizedTouch(e)) {
					this.paroleId = null;
					this.paroleOverlapped = false;
					telemetry.bump("inline.palmSized");
					tr("pointermove", e, `touch PALM-SIZED before parole: no parole, no pan, radius ${oneDecimal(contactRadius(e))} px`);
					palmAnchorsHand(this, e);
					e.preventDefault();
					e.stopPropagation();
					return;
				}
				const sinceDownMs = performance.now() - this.paroleDownAt;
				if (
					e.pointerId === this.paroleId &&
					paroleEarned({
						travelPx:
							Math.abs(e.clientX - this.paroleDownX) +
							Math.abs(e.clientY - this.paroleDownY),
						sinceDownMs,
						penStrokeActive: this.anyPenStrokeActive(),
						contactPx: this.paroleContactPx,
						penContactOverlapped: this.paroleOverlapped,
						watch: lone?.watch,
					})
				) {
					if (lone) {
						loneWatches.delete(this);
						if (lone.palm) lonePans.set(this, { id: e.pointerId, palm: true });
						tr("guard", e, `touch earned its pan alone: ${Math.round(this.paroleContactPx)} px across, ${Math.round(sinceDownMs)} ms to ${PAROLE_DIST_PX} px`);
					}
					this.swallowedTouches.delete(e.pointerId);
					this.paroleId = null;
					this.paroleOverlapped = false;
					this.guardTouches.add(e.pointerId);
					this.applyGuard(this.manip.touchStart(), "touch-parole");
					this.beginAssist(e);
					this.assistEngaged = true;
					this.gesturePanned = true;
					this.carryScrollBy(e.clientX - this.paroleDownX, e.clientY - this.paroleDownY);
					this.assistSamples.push({
						t: this.paroleDownAt,
						x: this.paroleDownX,
						y: this.paroleDownY,
					});
					try {
						this.scrollEl.setPointerCapture(e.pointerId);
					} catch {
						/* empty */
					}
					tr("guard", e, "palm parole: swallowed touch became assist pan");
					e.preventDefault();
					e.stopPropagation();
					return;
				}
				e.preventDefault();
				e.stopPropagation();
				return;
			}
			if ((this.touchPos.has(e.pointerId) || this.assistPointerId === e.pointerId) && !this.pinchLive && palmSizedTouch(e) && !lonePanGoesOn(this, e)) {
				this.palmStopsPan(e.pointerId);
				tapStarts.get(this)?.delete(e.pointerId);
				this.swallowedTouches.add(e.pointerId);
				telemetry.bump("inline.palmSized");
				tr("pointermove", e, `touch PALM-SIZED while down: pan stopped, no pinch, radius ${oneDecimal(contactRadius(e))} px`);
				palmAnchorsHand(this, e);
				e.preventDefault();
				e.stopPropagation();
				return;
			}
			if (this.touchPos.has(e.pointerId)) {
				this.touchPos.set(e.pointerId, { x: e.clientX, y: e.clientY });
				if (!restedInPair(this) && this.updatePinch(e)) {
					e.preventDefault();
					e.stopPropagation();
					return;
				}
			}
			if (this.fingerInkBlockedUntilAllLift && this.guardTouches.has(e.pointerId)) {
				e.preventDefault();
				e.stopPropagation();
				return;
			}
			if (this.activePenId !== null && this.guardTouches.has(e.pointerId)) {
				e.preventDefault();
				e.stopPropagation();
				return;
			}
			if (this.assistMove(e)) {
				e.preventDefault();
				e.stopPropagation();
			}
			return;
		}
		if (!ownedFinger && e.pointerType !== "pen" && !this.ownedMouseStroke(e) && !this.mouseMayStartOrHover(e)) return;
		if (this.activePenId === null) {
			if (e.pointerType === "pen" && this.penOff()) {
				pressedRuns.get(this)?.clear();
				this.cb.onForeignPointer?.();
				return;
			}
			if (e.pointerType === "pen" && airPress.get(this) === e.pointerId && e.pressure > 0) {
				tr(e.type, e, "pen contact after a button pressed in the air: claimed on this row");
				this.pointerDown(e);
				return;
			}
			if (e.pointerType === "pen") {
				const hold = pressedRunOf(this);
				if ((e.buttons & 1) !== 0) {
					const list = typeof e.getCoalescedEvents === "function" ? e.getCoalescedEvents() : [];
					hold.note(e.pointerId, list.length > 0 ? list : [e], performance.now());
				} else {
					hold.noteUnpressed(e.pointerId, e.timeStamp);
				}
			}
			this.lastPenHoverAt = performance.now();
			if (e.pointerType === "pen") this.penHoverAt = this.lastPenHoverAt;
			if (e.pointerType === "pen") notePenPoint(this, e);
			if (e.pointerType === "pen") this.gate.penHoverSeen(performance.now());
			if (e.pointerType === "pen") this.applyGuard(this.manip.penSignal(), "pen-hover");
			this.traceHover(e);
			{
				const click = sideButtonAirHover(e.pointerType, e.buttons, e.pressure, e.timeStamp);
				if (click !== null) tr("pen-hover", e, click);
			}
			if (isHitProbeEnabled()) hitProbeHover(e);
			this.cb.onPenHover(this.sampleFrom(e), e.pointerType);
			return;
		}
		if (e.pointerId !== this.activePenId) return;
		if (endedTouch.has(this)) awaitLift(this);
		if (this.activeIsPen) notePenPoint(this, e);
		if (this.inkFeed.liftWaiting() !== null) {
			endRawLift(this, e, "move");
			return;
		}
		this.inkFeed.noteMove();
		if (silentLift(e)) {
			this.feedBeforeSilentLift(e);
			this.silentLiftEnds++;
			telemetry.bump("inline.penUp.silentLift");
			tr(e.type, e, "SILENT LIFT, TERMINATES STROKE", undefined, "lifecycle", "silent-lift");
			if (e.pointerType === "pen" && (e.buttons & 2) !== 0) airPress.set(this, e.pointerId);
			this.endPenStroke(e, false);
			return;
		}
		e.preventDefault();
		e.stopPropagation();
		telemetry.bump("inline.penMove");
		if (ownedFinger || this.inkFeed.moveFeedsInk()) {
			markRawPointer(e.clientX, e.clientY);
			telemetry.bump("inline.moveFedInk");
			const coalesced =
				typeof e.getCoalescedEvents === "function" ? e.getCoalescedEvents() : [];
			const own = coalesced.length > 0 ? coalesced : [e];
			const heldRaws = this.inkFeed.heldCount();
			const events = heldRaws > 0 ? mergeHeldRaw(this, own) : own;
			if (heldRaws > 0 && diagnosticsEnabled()) {
				tr("pointermove", e, `held raw released by this move: ${heldRaws} raw(s) merged, ${events.length - own.length} sample(s) the move lacked`, undefined, "annotation");
			}
			if (diagnosticsEnabled()) {
				tr("pointermove", e, `move-fed coalesced=${events.length}`, csOf(events), "sample");
			}
			const fed = this.inkFeed.feed(events.map((ce) => ce.timeStamp));
			const samples: PenSample[] = [];
			for (const i of fed) {
				const ce = events[i];
				if (ce !== undefined) samples.push(this.sampleFrom(ce));
			}
			if (diagnosticsEnabled()) {
				tr(
					"pointermove",
					e,
					`coalesced=${events.length} ` +
					(samples.length > 0
						? `INK-FED ${samples.length} sample(s), no rawupdate this session`
						: "fed nothing (all samples at or below the stroke's high-water mark)")
					, undefined, "annotation"
				);
			}
			if (samples.length > 0) this.cb.onPenRaw(this.smoothed(samples), e);
			this.cb.onPenMove(e, own.length);
			return;
		}
		if (diagnosticsEnabled()) {
			const coalesced =
				typeof e.getCoalescedEvents === "function" ? e.getCoalescedEvents() : [];
			const n = coalesced.length > 0 ? coalesced.length : 1;
			tr("pointermove", e, `coalesced=${n}`, coalesced.length > 0 ? csOf(coalesced) : undefined, "sample");
			this.cb.onPenMove(e, n);
		} else {
			this.cb.onPenMove(e, 1);
		}
	}

	function pointerRawUpdate(this: InlinePenRouter, e: PointerEvent): void {
		const ownedFinger =
			e.pointerType === "touch" && this.activeIsFinger && e.pointerId === this.activePenId;
		if (!ownedFinger && e.pointerType !== "pen" && !this.ownedMouseStroke(e) && !this.mouseMayStartOrHover(e)) return;
		if (this.activePenId === null) {
			if (e.pointerType === "pen" && this.penOff()) return;
			this.lastPenHoverAt = performance.now();
			if (e.pointerType === "pen") this.penHoverAt = this.lastPenHoverAt;
			if (e.pointerType === "pen") this.gate.penHoverSeen(performance.now());
			if (e.pointerType === "pen") this.applyGuard(this.manip.penSignal(), "pen-hover");
			this.traceHover(e);
			{
				const click = sideButtonAirHover(e.pointerType, e.buttons, e.pressure, e.timeStamp);
				if (click !== null) tr("pen-hover", e, click);
			}
			return;
		}
		if (e.pointerId !== this.activePenId) return;
		if (endedTouch.has(this)) awaitLift(this);
		if (this.inkFeed.liftWaiting() !== null) return;
		if (silentLift(e)) {
			if (e.pointerType === "pen" && !this.inkFeed.movedThisStroke()) {
				holdRawLift(this, e);
				return;
			}
			this.feedBeforeSilentLift(e);
			this.silentLiftEnds++;
			telemetry.bump("inline.penUp.silentLift");
			tr(e.type, e, "SILENT LIFT, TERMINATES STROKE", undefined, "lifecycle", "silent-lift");
			if (e.pointerType === "pen" && (e.buttons & 2) !== 0) airPress.set(this, e.pointerId);
			this.endPenStroke(e, false);
			return;
		}
		markRawPointer(e.clientX, e.clientY);
		telemetry.bump("inline.rawUpdate");
		const coalesced =
			typeof e.getCoalescedEvents === "function" ? e.getCoalescedEvents() : [];
		const events = coalesced.length > 0 ? coalesced : [e];
		if (diagnosticsEnabled()) {
			if (!this.firstRawTraced) {
				this.firstRawTraced = true;
				const sinceDown = performance.now() - this.strokeDownAt;
				const span = e.timeStamp - (events[0]?.timeStamp ?? e.timeStamp);
				tr(
					"first-raw",
					e,
					`+${sinceDown.toFixed(1)}ms after down, ${events.length} coalesced spanning ${span.toFixed(1)}ms`
				);
			}
			tr("pointerrawupdate", e, `coalesced=${events.length}`, csOf(events), "sample");
		}
		const stamps = events.map((ce) => ce.timeStamp);
		if (!ownedFinger && this.inkFeed.moveFeedsInk() && this.inkFeed.rawArrived(stamps, { e, events })) {
			if (diagnosticsEnabled()) {
				const waiting = this.inkFeed.heldCount();
				tr("pointerrawupdate", e, `HELD for the next move (${waiting} waiting): the claim came after the newest fed sample`, undefined, "annotation");
			}
			return;
		}
		const fed = this.inkFeed.feed(stamps);
		const samples: PenSample[] = [];
		for (const i of fed) {
			const ce = events[i];
			if (ce !== undefined) samples.push(this.sampleFrom(ce));
		}
		if (samples.length > 0) this.cb.onPenRaw(this.smoothed(samples), e);
	}

	function feedBeforeSilentLift(this: InlinePenRouter, e: PointerEvent): void {
		if (e.pointerType !== "pen" || typeof e.getCoalescedEvents !== "function") {
			if (this.inkFeed.heldCount() > 0) releaseHeldRaw(this, e, e.type === "pointermove" ? null : "silent lift");
			return;
		}
		const contact = e.getCoalescedEvents().filter((ce) =>
			ce.pointerType === "pen" && ce.pointerId === this.activePenId &&
			ce.timeStamp <= e.timeStamp && !silentLift(ce)
		);
		const heldRaws = this.inkFeed.heldCount();
		if (e.type !== "pointermove") traceHeldAtEnd(e, heldRaws, "silent lift");
		else if (heldRaws > 0 && diagnosticsEnabled()) {
			tr("pointermove", e, `held raw released by this move: ${heldRaws} raw(s) merged, the move ends in a lift`, undefined, "annotation");
		}
		const events = heldRaws > 0 ? mergeHeldRaw(this, contact) : contact;
		const fed = this.inkFeed.feed(events.map((ce) => ce.timeStamp));
		const samples: PenSample[] = [];
		let lastContact: PointerEvent | undefined;
		for (const i of fed) {
			const ce = events[i];
			if (ce !== undefined) {
				samples.push(this.sampleFrom(ce));
				lastContact = ce;
			}
		}
		if (diagnosticsEnabled() && samples.length > 0) {
			tr(e.type, e, `pre-lift INK-FED ${samples.length} sample(s)`, csOf(events), "sample");
		}
		if (lastContact !== undefined) this.cb.onPenRaw(samples, lastContact);
	}

	function smoothed(this: InlinePenRouter, samples: PenSample[]): PenSample[] {
		const trail = this.mouseStrokeTrail;
		return trail === null ? samples : samples.map((sample) => trail.push(sample));
	}

	function pointerUpOrCancel(this: InlinePenRouter, e: PointerEvent): void {
		if (e.pointerType === "pen") penSeen();
		if (e.pointerType === "pen") pressedRuns.get(this)?.clear();
		if (e.pointerType === "touch") {
			touchSpots.get(this)?.delete(e.pointerId);
			landings.get(this)?.spots.clear();
			handPalms.get(this)?.delete(e.pointerId);
			restedThroughPen.get(this)?.delete(e.pointerId);
			if (selectionTouches.get(this)?.pointerId === e.pointerId) selectionTouches.delete(this);
			const blockedFingerGesture = this.fingerInkBlockedUntilAllLift;
			const ownedFinger = this.activeIsFinger && e.pointerId === this.activePenId;
			if (ownedFinger) this.endPenStroke(e, false);
			if (this.swallowedTouches.delete(e.pointerId)) {
				if (this.paroleId === e.pointerId) {
					tr(e.type, e, heldEndNote(this, e));
					this.paroleId = null;
					this.paroleOverlapped = false;
				} else {
					tr(e.type, e, "touch PALM-BLOCKED end: not watched for parole");
				}
				e.preventDefault();
				e.stopPropagation();
				this.finishFingerInkPreparation();
				this.resumeEaseIfIdle();
				return;
			}
			const endedLivePinch = this.touchPos.has(e.pointerId) && this.pinchLive;
			if (this.touchPos.has(e.pointerId)) {
				const centroid = this.pinchCentroid();
				this.touchPos.delete(e.pointerId);
				this.endPinch(e, centroid);
				this.rebasePinch();
			}
			const wasAssistPan = this.endAssist(e);
			const duringStroke =
				ownedFinger || (this.activePenId !== null && this.guardTouches.has(e.pointerId));
			const panned = this.gesturePanned || wasAssistPan;
			const start = tapStarts.get(this)?.get(e.pointerId);
			tapStarts.get(this)?.delete(e.pointerId);
			if (this.guardTouches.delete(e.pointerId)) {
				if (this.manip.current === "touch-open") tr("guard", e, `touch lift inside the native window (${e.type})`);
				let lift = this.manip.touchEnd(this.gesturePanned || wasAssistPan);
				if (lift.scheduleRearm && this.liftAgainstAnEnd()) lift = this.manip.rearm();
				this.applyGuard(lift, "touch-end");
				if (this.guardTouches.size === 0) {
					this.gesturePanned = false;
					this.fingerInkBlockedUntilAllLift = false;
				}
			}
			flatLeftIsHand(this, e.pointerId);
			this.finishFingerInkPreparation();
			if (!endedLivePinch && !wasAssistPan && !duringStroke && this.touchPos.size === 0 && this.guardTouches.size === 0) {
				this.cb.onAllContactsLifted?.();
			}
			if (
				e.type === "pointerup" && start !== undefined && !start.caught && !panned && !endedLivePinch && !duringStroke &&
				!blockedFingerGesture && this.touchPos.size === 0 && this.guardTouches.size === 0 &&
				Math.hypot(e.clientX - start.x, e.clientY - start.y) <= TAP_MAX_MOVE_PX &&
				e.timeStamp - start.at <= TAP_MAX_MS &&
				!this.anyGateBlocksNewTouch(performance.now()) &&
				!anyPaneHoveredSince(start.landedNow)
			) {
				if (this.cb.onTapLift?.(this.sampleFrom(e), e) === true) {
					e.preventDefault();
					e.stopPropagation();
					eatTapFallout(this, e);
				}
			}
			if (wasAssistPan || duringStroke || blockedFingerGesture) {
				e.preventDefault();
				e.stopPropagation();
			}
			return;
		}
		if (e.pointerType !== "pen" && !this.ownedMouseStroke(e)) {
			this.resumeEaseIfIdle();
			return;
		}
		if (e.pointerType === "pen" && airPress.get(this) === e.pointerId) airPress.delete(this);
		const wasOurs = this.activePenId !== null && e.pointerId === this.activePenId;
		tr(e.type, e, wasOurs ? "TERMINATES STROKE" : "");
		if (wasOurs) {
			e.preventDefault();
			e.stopPropagation();
		}
		this.endPenStroke(e, false);
		if (!wasOurs) this.resumeEaseIfIdle();
	}

	function resumeEaseIfIdle(this: InlinePenRouter): void {
		if (
			this.activePenId !== null ||
			this.touchPos.size > 0 ||
			this.guardTouches.size > 0 ||
			this.swallowedTouches.size > 0
		) {
			return;
		}
		this.cb.onAllContactsLifted?.();
	}

	function endPenStroke(this: InlinePenRouter, e: PointerEvent, viaFallback: boolean): void {
		if (this.activePenId === null || e.pointerId !== this.activePenId) return;
		if (this.inkFeed.heldCount() > 0) releaseHeldRaw(this, e, e.type);
		const wasFinger = this.activeIsFinger;
		if (this.activeIsPen) notePenPoint(this, e);
		this.activePenId = null;
		this.activeIsFinger = false;
		this.penUps++;
		telemetry.bump("inline.penUp");
		if (viaFallback) {
			this.fallbackEnds++;
			telemetry.bump("inline.penUp.backstop");
			tr(e.type, e, "END VIA WINDOW BACKSTOP");
		}
		if (wasFinger) {
			const how = viaFallback ? "ended by the window backstop" : e.type === "pointerup" ? "lifted" : e.type === "pointercancel" ? "cancelled" : `ended by ${e.type}`;
			traceTakenEnd(this, e.pointerId, e, how);
		}
		this.disarmEndBackstop();
		this.inkFeed.strokeEnd();
		if (!wasFinger) this.gate.penStrokeEnded(performance.now());
		this.touchesAtStrokeStart.clear();
		if (wasFinger) this.retireEndedFingerContact(e.pointerId);
		hideProbeMarkers();
		if (!wasFinger) this.scheduleOwnershipDisarm();
		this.cb.onPenUp(e);
		this.finishFingerInkPreparation();
	}

	function retireAllContactsOnNativeEnd(this: InlinePenRouter): void {
		selectionTouches.delete(this);
		if (this.pinchLive) {
			const centroid = this.pinchCentroid();
			this.endPinch(null, centroid);
		}
		this.assistPointerId = null;
		this.assistEngaged = false;
		this.assistSamples = [];
		this.releaseOverscrollPull();
		for (const id of new Set([...this.touchPos.keys(), ...this.guardTouches])) {
			this.retireEndedFingerContact(id);
		}
		this.pinchStartSpread = 0;
		this.paroleId = null;
		this.paroleOverlapped = false;
	}

	function retireEndedFingerContact(this: InlinePenRouter, pointerId: number): void {
		this.touchPos.delete(pointerId);
		if (!this.guardTouches.delete(pointerId)) return;
		this.applyGuard(this.manip.touchEnd(this.gesturePanned), "finger-ink-end");
		if (this.guardTouches.size === 0) {
			this.gesturePanned = false;
			this.fingerInkBlockedUntilAllLift = false;
		}
	}

	function armEndBackstop(this: InlinePenRouter): void {
		this.disarmEndBackstop();
		const fn = (ev: Event) => {
			const pe = ev as PointerEvent;
			const path = typeof pe.composedPath === "function" ? pe.composedPath() : [];
			const fingerMayEnd =
				this.activeIsFinger &&
				pe.pointerType === "touch" &&
				pe.pointerId === this.activePenId &&
				!path.includes(this.scrollEl);
			if (
				!fingerMayEnd &&
				!backstopMayEnd({ pointerType: pe.pointerType, scrollerInPath: path.includes(this.scrollEl) })
			) {
				if (pe.pointerType === "pen" && this.activePenId !== null) {
					tr(`window-${pe.type}`, pe, "backstop stood down: scroller in path, normal handler ends it");
				}
				return;
			}
			if (fingerMayEnd) {
				pe.preventDefault();
				pe.stopPropagation();
			}
			this.endPenStroke(pe, true);
		};
		this.winEndFn = fn;
		this.winRef.addEventListener("pointerup", fn, { capture: true });
		this.winRef.addEventListener("pointercancel", fn, { capture: true });
	}

	function disarmEndBackstop(this: InlinePenRouter): void {
		const wait = endedTouch.get(this);
		if (wait !== undefined) window.clearTimeout(wait);
		endedTouch.delete(this);
		if (!this.winEndFn) return;
		this.winRef.removeEventListener("pointerup", this.winEndFn, { capture: true });
		this.winRef.removeEventListener("pointercancel", this.winEndFn, { capture: true });
		this.winEndFn = null;
	}

export function installInlinePenRouterInput(proto: InlinePenRouter): void {
	installMethods(proto, {
		pointerDown,
		claimFingerInk,
		cancelFingerInkForPinch,
		commitFingerInkForPenPreemption,
		traceHover,
		pointerMove,
		pointerRawUpdate,
		feedBeforeSilentLift,
		smoothed,
		pointerUpOrCancel,
		resumeEaseIfIdle,
		endPenStroke,
		settleHeldLift,
		dropPressedRun,
		retireAllContactsOnNativeEnd,
		retireEndedFingerContact,
		armEndBackstop,
		disarmEndBackstop,
	});
}
