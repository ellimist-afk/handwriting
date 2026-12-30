import { diagnosticsEnabled } from "../diag/DiagSwitch";
import { drawStroke } from "../ink/StrokeRenderer";
import { installMethods } from "../inline/InstallMethods";
import { log, type SlidesDeck } from "./SlidesInkSurface";

declare module "./SlidesInkSurface" {
	interface SlidesDeck {
		startFollow(from: number, to: number): boolean;
		followPair(index: number): FollowPair | null;
		followFrame(fromTransitionEnd?: boolean): void;
		landFollow(): void;
		cancelFollow(): void;
	}
}

export const FOLLOW_TIMEOUT_MS = 1500;
export const LAND_SLOP_PX = 0.5;
const LAND_OPACITY_SLOP = 0.01;
const MATRIX_EPS = 1e-4;

export const FOLLOW_COMMITTED_CLASS = "handwriting-slides-ink-follow";
export const FOLLOW_HIGHLIGHT_CLASS = "handwriting-slides-highlight-follow";

export interface SectionPose {
	dx: number;
	dy: number;
	opacity: number;
	pure: boolean;
}

export interface FollowPair {
	committed: HTMLCanvasElement;
	highlight: HTMLCanvasElement;
}

export interface SlidesFollow {
	out: HTMLElement;
	inc: HTMLElement;
	main: FollowPair;
	extra: FollowPair | null;
	mode: "translate" | "hide";
	frame: number | null;
	timer: number | null;
	settled: number;
	onEnd: (ev: Event) => void;
}

type MatrixCtor = new (init?: string) => DOMMatrixReadOnly;

export function sectionPose(section: HTMLElement, k: number, win: Window): SectionPose {
	const cs = win.getComputedStyle(section);
	const parsed = Number.parseFloat(cs.opacity);
	const opacity = Number.isFinite(parsed) ? parsed : 1;
	const Matrix = (win as unknown as { DOMMatrixReadOnly?: MatrixCtor }).DOMMatrixReadOnly;
	if (!Matrix) return { dx: 0, dy: 0, opacity, pure: false };
	const m = new Matrix(cs.transform && cs.transform !== "none" ? cs.transform : undefined);
	const near = (v: number, to: number) => Math.abs(v - to) < MATRIX_EPS;
	const pure =
		near(m.m11, 1) && near(m.m12, 0) && near(m.m21, 0) && near(m.m22, 1) &&
		(m.is2D || (near(m.m13, 0) && near(m.m14, 0) && near(m.m23, 0) && near(m.m24, 0) && near(m.m31, 0) &&
			near(m.m32, 0) && near(m.m33, 1) && near(m.m34, 0) && near(m.m43, 0) && near(m.m44, 1)));
	return { dx: m.m41 * k, dy: m.m42 * k, opacity, pure };
}

function nearRest(p: SectionPose): boolean {
	return p.pure && Math.abs(p.dx) <= LAND_SLOP_PX && Math.abs(p.dy) <= LAND_SLOP_PX && p.opacity >= 1 - LAND_OPACITY_SLOP;
}

function atRest(p: SectionPose): boolean {
	return p.pure && p.dx === 0 && p.dy === 0 && p.opacity >= 1;
}

function release(pair: FollowPair): void {
	for (const c of [pair.committed, pair.highlight]) {
		c.width = 0;
		c.height = 0;
		c.remove();
	}
}

function place(pair: FollowPair, p: SectionPose): void {
	const transform = `translate(${p.dx}px, ${p.dy}px)`;
	const opacity = String(p.opacity);
	for (const c of [pair.committed, pair.highlight]) {
		c.style.transform = transform;
		c.style.opacity = opacity;
	}
}

	function startFollow(this: SlidesDeck, from: number, to: number): boolean {
		const l = this.layers;
		if (!l || from < 0 || this.follow) return false;
		const sections = this.sections();
		const out = sections[from];
		const inc = sections[to];
		if (!out || !inc) return false;
		const win = this.win();
		if (
			!(win as unknown as { DOMMatrixReadOnly?: MatrixCtor }).DOMMatrixReadOnly ||
			typeof win.getComputedStyle !== "function" ||
			typeof win.requestAnimationFrame !== "function"
		) {
			return false;
		}
		const k = this.geometry().k;
		const pin = sectionPose(inc, k, win);
		if (atRest(pin)) return false;
		const pout = sectionPose(out, k, win);
		const extra = pin.pure && pout.pure ? this.followPair(to) : null;
		const follow: SlidesFollow = {
			out,
			inc,
			main: { committed: l.committed, highlight: l.highlight },
			extra,
			mode: extra ? "translate" : "hide",
			frame: null,
			timer: null,
			settled: 0,
			onEnd: (ev: Event) => {
				if (ev.target === inc) this.followFrame(true);
			},
		};
		inc.addEventListener("transitionend", follow.onEnd);
		follow.timer = win.setTimeout(() => this.landFollow(), this.followTimeoutMs);
		this.follow = follow;
		if (diagnosticsEnabled()) {
			log(`slide change ${from} -> ${to}: following (${follow.mode}${pin.pure && pout.pure && !extra ? ", extra pair refused" : ""})`);
		}
		this.followFrame();
		return true;
	}

	function followPair(this: SlidesDeck, index: number): FollowPair | null {
		const l = this.layers;
		if (!l) return null;
		const make = (cls: string, like: HTMLCanvasElement): HTMLCanvasElement => {
			const canvas = this.revealEl.createEl("canvas", { cls });
			Object.assign(canvas.style, {
				position: "absolute",
				left: "0",
				top: "0",
				pointerEvents: "none",
				zIndex: like.style.zIndex,
				width: like.style.width,
				height: like.style.height,
			} as Partial<CSSStyleDeclaration>);
			canvas.width = like.width;
			canvas.height = like.height;
			return canvas;
		};
		const committed = make(FOLLOW_COMMITTED_CLASS, l.committed);
		const highlight = make(FOLLOW_HIGHLIGHT_CLASS, l.highlight);
		const ctx = committed.getContext("2d");
		const highlightCtx = highlight.getContext("2d");
		if (!ctx || !highlightCtx) {
			committed.remove();
			highlight.remove();
			log("follow pair refused a 2d context; the slide's ink is hidden until it lands");
			return null;
		}
		try {
			ctx.setTransform(l.ctx.getTransform());
			highlightCtx.setTransform(l.highlightCtx.getTransform());
			const cam = this.geometry().camera;
			for (const s of this.strokes.get(index) ?? []) {
				drawStroke(s.tool === "highlighter" ? highlightCtx : ctx, cam, s, undefined, true);
			}
		} catch (err) {
			committed.remove();
			highlight.remove();
			log(`follow pair draw failed (${String(err)}); the slide's ink is hidden until it lands`);
			return null;
		}
		l.committed.after(committed);
		l.highlight.after(highlight);
		return { committed, highlight };
	}

	function followFrame(this: SlidesDeck, fromTransitionEnd = false): void {
		const f = this.follow;
		if (!f) return;
		const win = this.win();
		if (f.frame !== null) win.cancelAnimationFrame(f.frame);
		f.frame = null;
		const k = this.geometry().k;
		const pin = sectionPose(f.inc, k, win);
		const pout = sectionPose(f.out, k, win);
		if (f.mode === "translate" && !(pin.pure && pout.pure)) {
			if (f.extra) release(f.extra);
			f.extra = null;
			f.mode = "hide";
		}
		if (f.mode === "translate" && f.extra) {
			place(f.main, pout);
			place(f.extra, pin);
		} else {
			for (const c of [f.main.committed, f.main.highlight]) c.setCssStyles({ visibility: "hidden" });
		}
		f.settled = nearRest(pin) ? f.settled + 1 : 0;
		if (atRest(pin) || f.settled >= 2 || (fromTransitionEnd && f.settled > 0)) {
			this.landFollow();
			return;
		}
		f.frame = win.requestAnimationFrame(() => this.followFrame());
	}

	function landFollow(this: SlidesDeck): void {
		if (!this.follow) return;
		this.cancelFollow();
		this.repaint();
	}

	function cancelFollow(this: SlidesDeck): void {
		const f = this.follow;
		if (!f) return;
		this.follow = null;
		const win = this.win();
		if (f.frame !== null) win.cancelAnimationFrame(f.frame);
		if (f.timer !== null) win.clearTimeout(f.timer);
		f.inc.removeEventListener("transitionend", f.onEnd);
		if (f.extra) release(f.extra);
		for (const c of [f.main.committed, f.main.highlight]) {
			c.style.removeProperty("transform");
			c.style.removeProperty("opacity");
			c.style.removeProperty("visibility");
		}
	}

export function installSlidesTransition(proto: SlidesDeck): void {
	installMethods(proto, {
		startFollow,
		followPair,
		followFrame,
		landFollow,
		cancelFollow,
	});
}
