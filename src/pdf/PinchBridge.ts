/**
 * Two fingers on a pdf, translated into the zoom the viewer anchors right.
 *
 * The viewer owns pinch on this surface (1.4.3, and for good reason on the
 * iPad), but its own pinch re-centres on its idea of an anchor rather than
 * the fingers - zooming out from under the point being pinched. Its
 * ctrl+wheel zoom, meanwhile, anchors at the cursor exactly (verified on
 * glass, 2026-08-30). So this claims two-finger gestures at capture - the
 * palm shield's proven mechanism, starving the viewer's touch handlers and
 * the browser's - and re-issues the pinch as the events the viewer already
 * handles well: synthesized ctrl+wheel at the pinch centroid for scale,
 * scrolling for centroid drift.
 *
 * No internals touched: the bridge speaks to the viewer only in DOM events
 * it publicly listens for, which is what keeps the containment rule intact.
 *
 * Desktop-only, behind the same platform gate as the palm shield: the iPad's
 * native behaviour predates tonight and stays as it is until it is tested as
 * its own platform rather than patched blind.
 */

import { TouchLike } from "../input/PalmShield";

export interface PinchPoint {
	identifier: number;
	clientX: number;
	clientY: number;
}

export function spreadOf(a: PinchPoint, b: PinchPoint): number {
	return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
}

export function centroidOf(a: PinchPoint, b: PinchPoint): { x: number; y: number } {
	return { x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2 };
}

/**
 * The lowest scale a landing can teach a gain from. getScale reads
 * `--scale-factor`, which is pdf.js currentScale times 96/72, so the viewer's
 * 10% floor reads about 0.133 here; a landing at or below it is a clamp, and a
 * clamp measures the floor, not the gain.
 */
const MIN_LEARNABLE = 0.1 * (96 / 72) * 1.001;

/** Largest wheel the viewer zooms by factor, not by whole ticks: |exp(-dY/100) - 1| stays under 0.05. */
const SMALL_WHEEL_PX = 4.4;
/** The small wheel for zooming in from the 10% floor, still under 0.05. */
const FLOOR_WHEEL_PX = 4.8;
/** The viewer's 1000% ceiling as getScale reads it, less float room. */
const MAX_READ = (10 * (96 / 72)) / 1.001;
/** The viewer's 10% and 1000% as getScale reads them. */
const MIN_SCALE = 0.1 * (96 / 72);
const MAX_SCALE = 10 * (96 / 72);

/** The read sits on the viewer's floor or ceiling and the target lies past it. */
function pastLimit(now: number, target: number): boolean {
	return (now <= MIN_LEARNABLE && target < now) || (now >= MAX_READ && target > now);
}
/** One viewer step, 0.01 of its scale, as --scale-factor reads it. */
const ONE_STEP = 0.01 * (96 / 72);
/** Most small wheels one landing sends. */
const MAX_LANDING_WHEELS = 64;
/** Reads a landing looks back over before a cycle ends it: four loops and the read it arrives on. */
const CYCLE_READS = 9;
/** How long the page eases to rest after a lift: the note page's overscroll bounce (OVERSCROLL_BOUNCE_MS). */
export const LIFT_EASE_MS = 500;
/** A lift that leaves the point off the fingers by less than this is not eased. */
const MIN_EASE_PX = 0.5;
/** Contacts that put the page at rest before anything reads the page under them. */
const EASE_ENDERS = ["pointerdown", "touchstart", "wheel"] as const;

/** How a live pinch ended, in the order the bug report lists them. */
export const PINCH_END_CAUSES = [
	"lift",
	"touch cancelled",
	"another contact down",
	"a finger swallowed",
	"a finger gone, no lift seen",
	"pen landed",
	"pane closed",
] as const;
export type PinchEndCause = (typeof PINCH_END_CAUSES)[number];

const radii = (x: number, y: number): string => `rX=${x.toFixed(1)} rY=${y.toFixed(1)}`;

export class PinchBridge {
	private el: HTMLElement | null = null;
	private ids: [number, number] | null = null;
	private startSpread = 0;
	/** The element the live transform rides on: the viewer's content. */
	private contentEl: HTMLElement | null = null;
	/** The gesture's accumulated zoom, applied as CSS until the commit. */
	private liveRatio = 1;
	/** The least and most the preview shows over the size the pinch began at: the viewer's 10% and 1000%. */
	private shownMin = 0.25;
	private shownMax = 6;
	/**
	 * The centre is LOCKED where the pinch began - the note surface's rule
	 * ("pinch anchors where it started"), adopted here by ruling
	 * (2026-08-31): following the fingers read as the page wandering while
	 * zooming. Finger drift is ignored; every step anchors to this point.
	 */
	private startCentroid = { x: 0, y: 0 };
	/**
	 * ln(scale)/deltaY, learned from every one-wheel landing and KEPT between
	 * gestures: the viewer's response fits no clean model (measured 0.0019
	 * to 0.0043 in one session), but it is locally consistent - so the
	 * previous pinch's measurement is the best guess for this one.
	 *
	 * One gain PER DIRECTION, because the measured spread is largely a
	 * direction split: with a single k, a zoom-out pinch overwrote it with
	 * the out-gain and the next zoom-in flew long on it (glass,
	 * 2026-08-31: "snap zooms in further"). Each direction learns only
	 * from its own landings.
	 */
	private kIn = 0.0035;
	private kOut = 0.0035;

	/** Gestures bridged since attach, for the diagnostics report. */
	bridged = 0;
	/** Live pinch ends by cause, for the diagnostics report. */
	readonly ends = new Map<PinchEndCause, number>();
	/** The last end that was not a lift, with its contacts' radii; null until one. */
	lastEndNotLift: string | null = null;
	/** Each held finger's radii as this bridge last saw them. */
	private heldRadii = new Map<number, [number, number]>();
	/** The elements the live pinch's fingers landed on, heard beside the pane. */
	private fingerEls: HTMLElement[] = [];

	/** Hear each held finger on the element it landed on: once the viewer takes that element off the page, its events miss the pane. */
	private hearFingers(e: TouchEvent): void {
		this.dropFingers();
		const ids: readonly number[] = this.ids ?? [];
		const opts = { capture: true, passive: false } as const;
		for (const t of Array.from(e.touches)) {
			const at = t.target as HTMLElement | null;
			if (!ids.includes(t.identifier) || !at || at === this.el || this.fingerEls.includes(at)) continue;
			at.addEventListener("touchmove", this.onMove, opts);
			at.addEventListener("touchend", this.onEnd, opts);
			at.addEventListener("touchcancel", this.onEnd, opts);
			this.fingerEls.push(at);
		}
	}

	/** Stop hearing the fingers' elements. */
	private dropFingers(): void {
		const opts = { capture: true } as const;
		for (const at of this.fingerEls.splice(0)) {
			at.removeEventListener("touchmove", this.onMove, opts);
			at.removeEventListener("touchend", this.onEnd, opts);
			at.removeEventListener("touchcancel", this.onEnd, opts);
		}
	}

	/** The live pinch is over: hold no finger and hear no finger's element. */
	private letGo(): void {
		this.ids = null;
		this.dropFingers();
	}

	/** Whether a live pinch holds this contact. */
	holds(identifier: number): boolean {
		return this.ids !== null && this.ids.includes(identifier);
	}

	/** The report's pinch ends row: each cause seen, with its count. */
	describeEnds(): string {
		const seen = PINCH_END_CAUSES.filter((c) => this.ends.has(c));
		return seen.length > 0 ? seen.map((c) => `${c} ${this.ends.get(c)}`).join(", ") : "(none this session)";
	}

	/** Keep each held finger's radii from an event this bridge sees. */
	private see(e: TouchEvent): void {
		const ids = this.ids;
		if (!ids) return;
		for (const t of [...Array.from(e.touches), ...Array.from(e.changedTouches)])
			if (ids.includes(t.identifier)) this.heldRadii.set(t.identifier, [t.radiusX ?? 0, t.radiusY ?? 0]);
	}

	/** Why the live pinch ends at this event when no held finger lifted in it. */
	private causeAt(e: TouchEvent): PinchEndCause {
		const ids: readonly number[] = this.ids ?? [];
		if (e.type === "touchcancel") return "touch cancelled";
		if (ids.some((id) => this.swallowed(id))) return "a finger swallowed";
		const present = new Set([...Array.from(e.touches), ...Array.from(e.changedTouches)].map((t) => t.identifier));
		if (ids.some((id) => !present.has(id))) return "a finger gone, no lift seen";
		return "another contact down";
	}

	/** Count the live pinch's end; any end but a lift keeps its contacts' radii. Call before `ids` clears. */
	private ended(cause: PinchEndCause, e: TouchEvent | null): void {
		this.ends.set(cause, (this.ends.get(cause) ?? 0) + 1);
		if (cause === "lift") return;
		const ids: readonly number[] = this.ids ?? [];
		const mark = (id: number): string => (this.swallowed(id) ? " swallowed" : "");
		const rows: string[] = [];
		const inEvent = new Set<number>();
		for (const t of e ? [...Array.from(e.touches), ...Array.from(e.changedTouches)] : []) {
			if (inEvent.has(t.identifier)) continue;
			inEvent.add(t.identifier);
			const who = ids.includes(t.identifier) ? "finger" : "other";
			rows.push(`${who} ${radii(t.radiusX ?? 0, t.radiusY ?? 0)}${mark(t.identifier)}`);
		}
		for (const id of ids) {
			if (inEvent.has(id)) continue;
			const r = this.heldRadii.get(id);
			const size = r ? radii(r[0], r[1]) : "radius not seen";
			rows.push(`finger ${e ? "not in the event, last " : ""}${size}${mark(id)}`);
		}
		this.lastEndNotLift = `${cause}; contacts: ${rows.join(", ")}`;
	}

	constructor(
		/** The pen always wins: no bridging while a gesture holds the pane. */
		private allowed: () => boolean,
		/** The viewer's current scale, read cheap; null when unknowable. */
		private getScale: () => number | null = () => null,
		/** Read the shield's existing decision, including radius shrink. */
		private swallowed: (identifier: number) => boolean = () => false
	) {}

	/**
	 * A zoom step whose anchor correction is still owed: the anchored point
	 * measured as an offset INTO A PAGE, not into the scroller. A scroll
	 * formula assumed the content scales about the scroller's origin, but
	 * zoomed far out the page floats inside centering margins that do not
	 * scale with it - the miss was margin x zoom, largest exactly on a big
	 * zoom in from far away (glass, 2026-08-31). A page's own box scales
	 * rigidly, so an offset into the page can be scaled honestly, and
	 * re-measuring the page after the zoom prices the margins in for free.
	 */
	private pending: {
		pageNo: string;
		ax: number;
		ay: number;
		cx: number;
		cy: number;
		preScale: number;
	} | null = null;

	/** The pen landed while a settle was owed: it waits for the lift (penLifted), so nothing moves the page under the pen. */
	private held = false;

	/** The settle a pinch's commit owes is still being tried (settleSoon, up to its last retry): only that one can the pen hold. 0 = none. */
	private owing = 0;
	private settleWindows = 0;

	/** The page held where the fingers left it, by a transform, until it eases to where the scroll holds it. */
	private ease: { el: HTMLElement; content: HTMLElement; win: Window; x: number; y: number; startedAt: number | null; raf: number; keep: HTMLElement | null } | null = null;

	/** The page under the pinch centre, pre-zoom - the anchor's home. */
	private armAnchor(preScale: number): void {
		this.pending = null;
		this.held = false;
		this.owing = 0;
		const el = this.el;
		if (!el) return;
		const cx = this.startCentroid.x;
		const cy = this.startCentroid.y;
		let best: { pageNo: string; ax: number; ay: number } | null = null;
		let bestDist = Infinity;
		for (const page of Array.from(el.querySelectorAll<HTMLElement>("div.page[data-page-number]"))) {
			const pageNo = page.getAttribute("data-page-number");
			if (pageNo === null) continue;
			const r = page.getBoundingClientRect();
			const dx = Math.max(0, r.left - cx, cx - r.right);
			const dy = Math.max(0, r.top - cy, cy - r.bottom);
			const dist = Math.hypot(dx, dy);
			if (dist < bestDist) {
				bestDist = dist;
				best = { pageNo, ax: cx - r.left, ay: cy - r.top };
			}
		}
		if (best) this.pending = { ...best, cx, cy, preScale };
	}

	/**
	 * Settle the owed correction against the zoom the viewer actually
	 * applied: find the anchor page again, see where the anchored point
	 * landed, and scroll the error away. Sync when the viewer zoomed
	 * synchronously; retried on the next frame when it deferred. Needed at
	 * all because the viewer anchors REAL wheels and ignores ours -
	 * synthesized events evidently skip its correction (glass, 2026-08-30).
	 */
	private settle(): void {
		const el = this.el;
		const p = this.pending;
		if (!el || !p || this.held) return;
		const scale = this.getScale();
		if (scale === null || scale === p.preScale) return;
		this.pending = null;
		const page = el.querySelector<HTMLElement>(`div.page[data-page-number="${p.pageNo}"]`);
		if (!page) return;
		const f = scale / p.preScale;
		const r = page.getBoundingClientRect();
		el.scrollLeft += r.left + p.ax * f - p.cx;
		el.scrollTop += r.top + p.ay * f - p.cy;
		// What the browser's scroll clamp kept back stays on the page and eases away.
		const at = page.getBoundingClientRect();
		this.easeFrom(el, at.left + p.ax * f - p.cx, at.top + p.ay * f - p.cy);
	}

	/** Hold the anchored point under the fingers by a transform, then ease the page to rest over LIFT_EASE_MS from its first frame. */
	private easeFrom(el: HTMLElement, rx: number, ry: number): void {
		this.endEase();
		if (Math.hypot(rx, ry) < MIN_EASE_PX) return;
		const content = el.querySelector<HTMLElement>(".pdfViewer") ?? (el.firstElementChild as HTMLElement | null);
		if (!content) return;
		const win = el.ownerDocument.defaultView ?? window;
		const ease = { el, content, win, x: -rx, y: -ry, startedAt: null as number | null, raf: 0, keep: null as HTMLElement | null };
		this.ease = ease;
		// Held toward the start, the page's far edge comes in and the pane's scroll range with it: the browser pulls the
		// scroll back and the hold is lost. A hidden pixel at the far corner keeps the range while the page is held.
		if (ease.x < 0 || ease.y < 0) {
			const keep = el.createDiv();
			keep.setCssStyles({ position: "absolute", left: `${el.scrollWidth - 1}px`, top: `${el.scrollHeight - 1}px`, width: "1px", height: "1px", visibility: "hidden", pointerEvents: "none" });
			ease.keep = keep;
		}
		content.setCssStyles({ transform: `translate(${ease.x}px, ${ease.y}px)`, willChange: "transform" });
		for (const type of EASE_ENDERS) win.addEventListener(type, this.onEaseContact, { capture: true, passive: true });
		const step = (now: number): void => {
			if (this.ease !== ease) return;
			ease.startedAt ??= now;
			const t = (now - ease.startedAt) / LIFT_EASE_MS;
			if (t >= 1) {
				this.endEase();
				return;
			}
			// Ease out, as the note page's bounce: never past the rest.
			const left = (1 - t) ** 3;
			content.setCssStyles({ transform: `translate(${ease.x * left}px, ${ease.y * left}px)` });
			ease.raf = win.requestAnimationFrame(step);
		};
		ease.raf = win.requestAnimationFrame(step);
	}

	/** A pen, finger or wheel in the pane: the page goes to rest before the contact is read. */
	private onEaseContact = (e: Event): void => {
		if (this.ease?.el.contains(e.target as Node | null)) this.endEase();
	};

	/** The page at rest now: no transform, no frame owed, no contact heard. */
	private endEase(): void {
		const ease = this.ease;
		if (!ease) return;
		this.ease = null;
		ease.win.cancelAnimationFrame(ease.raf);
		for (const type of EASE_ENDERS) ease.win.removeEventListener(type, this.onEaseContact, { capture: true });
		ease.content.setCssStyles({ transform: "", willChange: "" });
		ease.keep?.remove();
	}

	private points(e: TouchEvent): PinchPoint[] {
		return Array.from(e.touches).filter((t) => !this.swallowed(t.identifier)).map((t) => ({
			identifier: t.identifier,
			clientX: t.clientX,
			clientY: t.clientY,
		}));
	}

	private claim(e: TouchEvent): void {
		// A touch the browser will not let be cancelled is only stopped.
		if (e.cancelable) e.preventDefault();
		e.stopImmediatePropagation();
	}

	private onStart = (e: TouchEvent): void => {
		if (!this.allowed()) return;
		const pts = this.points(e);
		if (this.ids) {
			this.see(e);
			this.ended(this.causeAt(e), e);
		}
		if (pts.length !== 2) {
			// A third finger ends the bridge; whatever the browser makes of
			// three is not a pinch. The live preview goes with it: nothing
			// else clears that transform, because onEnd returns the moment
			// `ids` is null, so the document stayed CSS-scaled with no
			// gesture left to commit it.
			this.letGo();
			this.clearPreview();
			return;
		}
		this.ids = [pts[0]!.identifier, pts[1]!.identifier];
		this.heldRadii.clear();
		this.see(e);
		this.hearFingers(e);
		this.startSpread = spreadOf(pts[0]!, pts[1]!);
		this.startCentroid = centroidOf(pts[0]!, pts[1]!);
		this.liveRatio = 1;
		const startScale = this.getScale();
		const known = startScale !== null && startScale > 0;
		this.shownMin = known ? Math.max(0.25, Math.min(1, MIN_SCALE / startScale)) : 0.25;
		this.shownMax = known ? Math.min(6, Math.max(1, MAX_SCALE / startScale)) : 6;
		if (startScale === null) this.pending = null;
		else this.armAnchor(startScale);
		// The gesture is a TRANSFORM; the wheels come at the end, in one task.
		// Stepwise wheels re-laid the document out on every finger move -
		// pdf.js rebuilds pages per zoom step - and the pinch felt like it
		// was climbing stairs. Scaling the viewer's content in CSS costs a
		// composite per frame, and the single commit re-renders sharp.
		const el = this.el;
		if (el) {
			this.contentEl =
				el.querySelector<HTMLElement>(".pdfViewer") ??
				(el.firstElementChild as HTMLElement | null);
			this.refreshPreviewOrigin();
		}
		this.bridged++;
		this.claim(e);
	};

	/** Re-measure the locked centre after the viewer changes its layout. */
	private refreshPreviewOrigin(): void {
		const el = this.el;
		if (!el || !this.ids || !this.contentEl) return;
		const rect = el.getBoundingClientRect();
		const ox = this.startCentroid.x - rect.left + el.scrollLeft;
		const oy = this.startCentroid.y - rect.top + el.scrollTop;
		this.contentEl.setCssStyles({
			transformOrigin: `${ox}px ${oy}px`,
			willChange: "transform",
		});
	}
	private onMove = (e: TouchEvent): void => {
		if (!this.ids) return;
		this.see(e);
		const pts = this.points(e);
		if (pts.length !== 2 || pts.some((p) => !this.ids!.includes(p.identifier))) {
			this.ended(this.causeAt(e), e);
			this.letGo();
			this.clearPreview();
			return;
		}
		this.claim(e);
		const spread = spreadOf(pts[0]!, pts[1]!);
		if (this.startSpread <= 0 || spread <= 0 || !this.contentEl) return;
		// Soft bounds: the viewer clamps real zoom anyway; the preview
		// should not sail past anything the commit can honour.
		this.liveRatio = Math.min(6, Math.max(0.25, spread / this.startSpread));
		this.refreshPreviewOrigin();
		// The page stops at the viewer's limits; the landing keeps the fingers' size and ends on the same limit.
		const shown = Math.min(this.shownMax, Math.max(this.shownMin, this.liveRatio));
		this.contentEl.setCssStyles({ transform: `scale(${shown})` });
	};

	/**
	 * Drop the CSS preview and report the ratio it was showing.
	 *
	 * Separate from commit() because the preview has to come off on every
	 * way out of a pinch, not just the one that fires a wheel.
	 */
	private clearPreview(): number {
		const content = this.contentEl;
		this.contentEl = null;
		const ratio = this.liveRatio;
		this.liveRatio = 1;
		content?.setCssStyles({ transform: "", willChange: "", transformOrigin: "" });
		return ratio;
	}

	private onEnd = (e: TouchEvent): void => {
		if (!this.ids) return;
		this.see(e);
		const present = new Set([...Array.from(e.touches), ...Array.from(e.changedTouches)].map((t) => t.identifier));
		if (this.ids.some((id) => this.swallowed(id) || !present.has(id))) {
			this.ended(this.causeAt(e), e);
			this.letGo();
			this.clearPreview();
			return;
		}
		for (const t of Array.from(e.changedTouches)) {
			if (this.ids.includes(t.identifier)) {
				this.ended(e.type === "touchcancel" ? "touch cancelled" : "lift", e);
				this.letGo();
				this.claim(e);
				this.commit();
				return;
			}
		}
	};

	/** Drop the preview and land on its size: small wheels, each read back, all in this task; two in a row that move nothing hand over to one learned wheel, or end it on a limit. */
	private commit(): void {
		const el = this.el;
		const ratio = this.clearPreview();
		if (!el) return;
		// Dead-zone: a very brief pinch reads as ratio ~1; any wheel would
		// still zoom. Nothing happened.
		if (Math.abs(Math.log(ratio)) < 0.08) return;
		const start = this.getScale();
		if (start === null) return;
		const target = start * ratio;
		// Under 100% the viewer moves in whole steps: land on the step nearest the target.
		const steps = target / ONE_STEP < 100 - 1e-6;
		const near = steps ? ONE_STEP / 2 + 1e-9 : Math.max(0.01 * target, ONE_STEP) + 1e-9;
		// The middle of that step: the viewer floors what it multiplies down to a step.
		const mid = (Math.round(target / ONE_STEP) + 0.5) * ONE_STEP;
		let now = start;
		// The viewer's scale times the factor it kept from its last small wheel; known from the first wheel on.
		let kept = start;
		let unmoved = 0;
		// Under 100%, three moves in a row that repeat an earlier three are a cycle: end on the read it arrives on when none of the last CYCLE_READS reads is nearer the target.
		const seen = [start];
		// Each three moves in a row made so far.
		const moves = new Set<string>();
		let end: number | null = null;
		for (let sent = 0; Math.abs(now - target) > near && now !== end && sent < MAX_LANDING_WHEELS; sent++) {
			const cap = now <= MIN_LEARNABLE && target > now ? FLOOR_WHEEL_PX : SMALL_WHEEL_PX;
			const want = steps ? mid / kept : target / now;
			const dy = Math.max(-cap, Math.min(cap, -100 * Math.log(want)));
			this.wheel(el, dy);
			const read = this.getScale();
			if (read === null) break;
			kept = now * Math.exp(-dy / 100);
			if (read === now && ++unmoved === 2) {
				if (pastLimit(now, target)) break;
				this.oneWheel(el, now, target / now);
				return;
			}
			if (read !== now) {
				unmoved = 0;
				const move = `${seen.slice(-3).join(">")}>${read}`;
				const again = moves.has(move);
				moves.add(move);
				seen.push(read);
				if (steps && again && seen.slice(-CYCLE_READS).every((x) => Math.abs(read - target) <= Math.abs(x - target))) end = read;
			}
			now = read;
		}
		this.settleSoon(el);
	}

	/** One ctrl+wheel at the locked centre, so a viewer that anchors wheels itself agrees with the correction about where. */
	private wheel(el: HTMLElement, deltaY: number): void {
		el.dispatchEvent(
			new WheelEvent("wheel", {
				clientX: this.startCentroid.x,
				clientY: this.startCentroid.y,
				deltaY,
				deltaMode: 0,
				ctrlKey: true,
				bubbles: true,
				cancelable: true,
			})
		);
	}

	/** Settle now, on the next frame, and once more at 120 ms; after that last try a settle still owed is dropped, unless the pen holds it for its lift. */
	private settleSoon(el: HTMLElement): void {
		const win = el.ownerDocument.defaultView ?? window;
		const id = ++this.settleWindows;
		this.owing = id;
		this.settle();
		win.requestAnimationFrame(() => this.settle());
		win.setTimeout(() => {
			if (this.el !== el) return;
			this.settle();
			if (this.owing !== id) return;
			this.owing = 0;
			if (!this.held) this.pending = null;
		}, 120);
	}

	/** The one-wheel road: a wheel sized by the learned gain, and the gain learned again from where it lands. */
	private oneWheel(el: HTMLElement, preScale: number, ratio: number): void {
		const win = el.ownerDocument.defaultView ?? window;
		const zoomIn = ratio > 1;
		const k = zoomIn ? this.kIn : this.kOut;
		const delta = -Math.log(ratio) / k;
		this.wheel(el, delta);
		this.settleSoon(el);
		// Learn for next time; never correct THIS time. A pane rebound
		// inside the window reads as a different viewer: no learning
		// across it.
		win.setTimeout(() => {
			if (this.el !== el) return;
			const actual = this.getScale();
			if (actual === null || actual <= MIN_LEARNABLE || actual >= 10) return;
			// The viewer caps scale at 10%/1000%; a partial landing is not gain.
			const observed = Math.log(actual / preScale);
			if (Math.abs(observed) > 1e-4 && Math.abs(delta) > 1) {
				const learned = Math.abs(observed / delta);
				if (zoomIn) this.kIn = learned;
				else this.kOut = learned;
			}
		}, 120);
	}

	attach(el: HTMLElement): void {
		this.dispose();
		this.el = el;
		const opts = { capture: true, passive: false } as const;
		el.addEventListener("touchstart", this.onStart, opts);
		el.addEventListener("touchmove", this.onMove, opts);
		el.addEventListener("touchend", this.onEnd, opts);
		el.addEventListener("touchcancel", this.onEnd, opts);
	}

	/**
	 * Drop a pinch in progress: the preview comes off and no wheel fires. The
	 * pen landing on the pane calls this; a pinch the pen interrupts is not
	 * applied under it.
	 */
	cancel(): void {
		// Still held past its pinch's tries at a new pen-down: the contact that held it ended with nothing told, and its hold ended with it.
		if (this.held && this.owing === 0) {
			this.held = false;
			this.pending = null;
		}
		if (this.pending && this.owing !== 0) this.held = true;
		if (!this.ids) return;
		this.ended("pen landed", null);
		this.letGo();
		this.clearPreview();
	}

	/** The pen is off the pane: a settle it held runs now, and again on the next frame and at 120 ms if the zoom is still late. */
	penLifted(): void {
		if (!this.held) return;
		this.held = false;
		if (this.el) this.settleSoon(this.el);
	}

	/**
	 * A settle owed or held is dropped with no try: the pane switched to another file (the settle names a page of the
	 * file let go of), or the pen landed to pan (its lift leaves the page where the pan put it).
	 */
	forgetSettle(): void {
		this.pending = null;
		this.held = false;
		this.owing = 0;
	}

	dispose(): void {
		if (!this.el) return;
		if (this.ids) this.ended("pane closed", null);
		this.clearPreview();
		this.endEase();
		// An owed correction is owed to THIS binding; the next one starts
		// with nothing pending.
		this.pending = null;
		this.held = false;
		this.owing = 0;
		const opts = { capture: true } as const;
		this.el.removeEventListener("touchstart", this.onStart, opts);
		this.el.removeEventListener("touchmove", this.onMove, opts);
		this.el.removeEventListener("touchend", this.onEnd, opts);
		this.el.removeEventListener("touchcancel", this.onEnd, opts);
		this.el = null;
		this.letGo();
	}
}

// Referenced so the import shape matches the shield's; the bridge reads radii for the report only.
export type { TouchLike };
