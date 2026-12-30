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

const MIN_LEARNABLE = 0.1 * (96 / 72) * 1.001;

const SMALL_WHEEL_PX = 4.4;
const FLOOR_WHEEL_PX = 4.8;
const MAX_READ = (10 * (96 / 72)) / 1.001;
const MIN_SCALE = 0.1 * (96 / 72);
const MAX_SCALE = 10 * (96 / 72);

function pastLimit(now: number, target: number): boolean {
	return (now <= MIN_LEARNABLE && target < now) || (now >= MAX_READ && target > now);
}
const ONE_STEP = 0.01 * (96 / 72);
const MAX_LANDING_WHEELS = 64;
const CYCLE_READS = 9;
export const LIFT_EASE_MS = 500;
const MIN_EASE_PX = 0.5;
const EASE_ENDERS = ["pointerdown", "touchstart", "wheel"] as const;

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
	private beforeSettle?: () => void;
	private ids: [number, number] | null = null;
	private startSpread = 0;
	private contentEl: HTMLElement | null = null;
	private liveRatio = 1;
	private shownMin = 0.25;
	private shownMax = 6;
	private startCentroid = { x: 0, y: 0 };
	private kIn = 0.0035;
	private kOut = 0.0035;

	bridged = 0;
	readonly ends = new Map<PinchEndCause, number>();
	lastEndNotLift: string | null = null;
	private heldRadii = new Map<number, [number, number]>();
	private fingerEls: HTMLElement[] = [];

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

	private dropFingers(): void {
		const opts = { capture: true } as const;
		for (const at of this.fingerEls.splice(0)) {
			at.removeEventListener("touchmove", this.onMove, opts);
			at.removeEventListener("touchend", this.onEnd, opts);
			at.removeEventListener("touchcancel", this.onEnd, opts);
		}
	}

	private letGo(): void {
		this.ids = null;
		this.dropFingers();
	}

	holds(identifier: number): boolean {
		return this.ids !== null && this.ids.includes(identifier);
	}

	describeEnds(): string {
		const seen = PINCH_END_CAUSES.filter((c) => this.ends.has(c));
		return seen.length > 0 ? seen.map((c) => `${c} ${this.ends.get(c)}`).join(", ") : "(none this session)";
	}

	private see(e: TouchEvent): void {
		const ids = this.ids;
		if (!ids) return;
		for (const t of [...Array.from(e.touches), ...Array.from(e.changedTouches)])
			if (ids.includes(t.identifier)) this.heldRadii.set(t.identifier, [t.radiusX ?? 0, t.radiusY ?? 0]);
	}

	private causeAt(e: TouchEvent): PinchEndCause {
		const ids: readonly number[] = this.ids ?? [];
		if (e.type === "touchcancel") return "touch cancelled";
		if (ids.some((id) => this.swallowed(id))) return "a finger swallowed";
		const present = new Set([...Array.from(e.touches), ...Array.from(e.changedTouches)].map((t) => t.identifier));
		if (ids.some((id) => !present.has(id))) return "a finger gone, no lift seen";
		return "another contact down";
	}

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
		private allowed: () => boolean,
		private getScale: () => number | null = () => null,
		private swallowed: (identifier: number) => boolean = () => false
	) {}

	private pending: {
		pageNo: string;
		ax: number;
		ay: number;
		cx: number;
		cy: number;
		preScale: number;
	} | null = null;

	private held = false;

	private owing = 0;
	private settleWindows = 0;

	private ease: { el: HTMLElement; content: HTMLElement; win: Window; x: number; y: number; startedAt: number | null; raf: number; keep: HTMLElement | null } | null = null;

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

	private settle(): void {
		const el = this.el;
		const p = this.pending;
		if (!el || !p || this.held) return;
		const scale = this.getScale();
		if (scale === null || scale === p.preScale) return;
		this.pending = null;
		const page = el.querySelector<HTMLElement>(`div.page[data-page-number="${p.pageNo}"]`);
		if (!page) return;
		this.beforeSettle?.();
		const f = scale / p.preScale;
		const r = page.getBoundingClientRect();
		el.scrollLeft += r.left + p.ax * f - p.cx;
		el.scrollTop += r.top + p.ay * f - p.cy;
		const at = page.getBoundingClientRect();
		this.easeFrom(el, at.left + p.ax * f - p.cx, at.top + p.ay * f - p.cy);
	}

	private easeFrom(el: HTMLElement, rx: number, ry: number): void {
		this.endEase();
		if (Math.hypot(rx, ry) < MIN_EASE_PX) return;
		const content = el.querySelector<HTMLElement>(".pdfViewer") ?? (el.firstElementChild as HTMLElement | null);
		if (!content) return;
		const win = el.ownerDocument.defaultView ?? window;
		const ease = { el, content, win, x: -rx, y: -ry, startedAt: null as number | null, raf: 0, keep: null as HTMLElement | null };
		this.ease = ease;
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
			const left = (1 - t) ** 3;
			content.setCssStyles({ transform: `translate(${ease.x * left}px, ${ease.y * left}px)` });
			ease.raf = win.requestAnimationFrame(step);
		};
		ease.raf = win.requestAnimationFrame(step);
	}

	private onEaseContact = (e: Event): void => {
		if (this.ease?.el.contains(e.target as Node | null)) this.endEase();
	};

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
		this.liveRatio = Math.min(6, Math.max(0.25, spread / this.startSpread));
		this.refreshPreviewOrigin();
		const shown = Math.min(this.shownMax, Math.max(this.shownMin, this.liveRatio));
		this.contentEl.setCssStyles({ transform: `scale(${shown})` });
	};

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

	private commit(): void {
		const el = this.el;
		const ratio = this.clearPreview();
		if (!el) return;
		if (Math.abs(Math.log(ratio)) < 0.08) return;
		const start = this.getScale();
		if (start === null) return;
		const target = start * ratio;
		const steps = target / ONE_STEP < 100 - 1e-6;
		const near = steps ? ONE_STEP / 2 + 1e-9 : Math.max(0.01 * target, ONE_STEP) + 1e-9;
		const mid = (Math.round(target / ONE_STEP) + 0.5) * ONE_STEP;
		let now = start;
		let kept = start;
		let unmoved = 0;
		const seen = [start];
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

	private oneWheel(el: HTMLElement, preScale: number, ratio: number): void {
		const win = el.ownerDocument.defaultView ?? window;
		const zoomIn = ratio > 1;
		const k = zoomIn ? this.kIn : this.kOut;
		const delta = -Math.log(ratio) / k;
		this.wheel(el, delta);
		this.settleSoon(el);
		win.setTimeout(() => {
			if (this.el !== el) return;
			const actual = this.getScale();
			if (actual === null || actual <= MIN_LEARNABLE || actual >= 10) return;
			const observed = Math.log(actual / preScale);
			if (Math.abs(observed) > 1e-4 && Math.abs(delta) > 1) {
				const learned = Math.abs(observed / delta);
				if (zoomIn) this.kIn = learned;
				else this.kOut = learned;
			}
		}, 120);
	}

	attach(el: HTMLElement, beforeSettle?: () => void): void {
		this.dispose();
		this.beforeSettle = beforeSettle;
		this.el = el;
		const opts = { capture: true, passive: false } as const;
		el.addEventListener("touchstart", this.onStart, opts);
		el.addEventListener("touchmove", this.onMove, opts);
		el.addEventListener("touchend", this.onEnd, opts);
		el.addEventListener("touchcancel", this.onEnd, opts);
	}

	cancel(): void {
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

	penLifted(): void {
		if (!this.held) return;
		this.held = false;
		if (this.el) this.settleSoon(this.el);
	}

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
		this.pending = null;
		this.held = false;
		this.owing = 0;
		const opts = { capture: true } as const;
		this.el.removeEventListener("touchstart", this.onStart, opts);
		this.el.removeEventListener("touchmove", this.onMove, opts);
		this.el.removeEventListener("touchend", this.onEnd, opts);
		this.el.removeEventListener("touchcancel", this.onEnd, opts);
		this.el = null;
		this.beforeSettle = undefined;
		this.letGo();
	}
}

export type { TouchLike };
