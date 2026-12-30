import { diagnosticsEnabled } from "../diag/DiagSwitch";
import { computeCanvasSize } from "../diag/Raster";
import { DARK_MAX_LUMINANCE, isDarkTheme, relativeLuminance, setInkThemeOverride } from "../ink/InkTheme";
import { HIGHLIGHTER_ALPHA } from "../ink/PenStyle";
import { InkTool } from "../ink/Stroke";
import { drawStroke } from "../ink/StrokeRenderer";
import { TailRenderer } from "../ink/TailRenderer";
import { WetInkRenderer } from "../ink/WetInkRenderer";
import { installMethods } from "../inline/InstallMethods";
import { BLACK_DECK_LINK, COMMITTED_CLASS, type DeckGeometry, describe, type HeadLike, type Layers, log, opaqueRgb, presentIndex, slideCamera, SLIDES_DESYNCHRONIZED, slidesBackingScale, slideScale, TAIL_CLASS, WET_CLASS, WHITE_DECK_LINK, type SlidesDeck } from "./SlidesInkSurface";

declare module "./SlidesInkSurface" {
	interface SlidesDeck {
		remount(): void;
		mountCanvases(index: number): boolean;
		measureDeckTheme(): void;
		setDeckTheme(dark: boolean, how: "measured" | "link" | "body"): void;
		onCssChange(): void;
		win(): Window;
		measureGeometry(): DeckGeometry;
		geometry(): DeckGeometry;
		refresh(): void;
		watchResolution(): void;
		unwatchResolution(): void;
		syncGeometry(): void;
		ensureCanvasesMounted(): boolean;
		repaint(): void;
		dressWet(l: Layers, tool: InkTool): void;
	}
}


	function remount(this: SlidesDeck): void {
		if (this.disposed) return;
		const index = presentIndex(this.sections());
		if (index < 0) {
			if (!this.awaitingPresent) {
				this.awaitingPresent = true;
				if (diagnosticsEnabled()) log("no slide marked present yet; waiting for reveal to mark one");
			}
			return;
		}
		if (!this.layers && !this.mountCanvases(index)) return;
		const l = this.layers;
		if (!l) return;
		if (l.index !== index) {
			this.endStrokeForSlideChange();
			this.hideEraserCursor();
			const from = l.index;
			if (this.follow) {
				this.cancelFollow();
				this.repaint();
			}
			l.index = index;
			this.actionsChanged();
			if (diagnosticsEnabled()) {
				log(
					`slide ${index} now present: ${(this.strokes.get(index) ?? []).length} stroke(s)`
				);
			}
			if (this.startFollow(from, index)) return;
		} else if (this.follow) {
			return;
		}
		this.refresh();
	}

	function mountCanvases(this: SlidesDeck, index: number): boolean {
		const doc = this.revealEl.ownerDocument;
		const win = doc.defaultView ?? window;
		const make = (cls: string, z: string): HTMLCanvasElement => {
			const canvas = this.revealEl.createEl("canvas");
			canvas.className = cls;
			Object.assign(canvas.style, {
				position: "absolute",
				left: "0",
				top: "0",
				pointerEvents: "none",
				zIndex: z,
			} as Partial<CSSStyleDeclaration>);
			return canvas;
		};
		const highlightGroup = this.revealEl.createDiv();
		highlightGroup.className = "handwriting-slides-highlight-group";
		Object.assign(highlightGroup.style, {
			position: "absolute", left: "0", top: "0", width: "100%", height: "100%",
			pointerEvents: "none", zIndex: "19", opacity: String(HIGHLIGHTER_ALPHA),
		});
		const highlight = make("handwriting-slides-highlight", "0");
		highlightGroup.appendChild(highlight);
		const committed = make(COMMITTED_CLASS, "20");
		const wetCanvas = make(WET_CLASS, "21");
		const tailCanvas = make(TAIL_CLASS, "22");
		if (win.getComputedStyle(this.revealEl).position === "static") {
			const saved = this.revealEl.style.position;
			this.revealEl.setCssStyles({ position: "relative" });
			this.disposers.push(() => {
				this.revealEl.setCssStyles({ position: saved });
			});
			if (diagnosticsEnabled()) log("reveal element was position:static; patched to relative");
		}
		if (this.revealEl.tabIndex < 0 && !this.revealEl.hasAttribute("tabindex")) {
			this.revealEl.tabIndex = -1;
			if (diagnosticsEnabled()) log("reveal element had no tabindex; patched to -1");
		} else {
			if (diagnosticsEnabled()) {
				log(
					`reveal element already has a tabindex ` +
						`(${this.revealEl.getAttribute("tabindex") ?? this.revealEl.tabIndex}); left alone`
				);
			}
		}
		this.revealEl.appendChild(committed);
		this.revealEl.appendChild(wetCanvas);
		this.revealEl.appendChild(tailCanvas);
		const ctx = committed.getContext("2d");
		const highlightCtx = highlight.getContext("2d");
		if (!ctx || !highlightCtx) {
			highlightGroup.remove();
			committed.remove();
			wetCanvas.remove();
			tailCanvas.remove();
			log("2d context refused; slides ink inert for this deck");
			return false;
		}
		let wet: WetInkRenderer;
		let tail: TailRenderer;
		try {
			wet = new WetInkRenderer(wetCanvas, SLIDES_DESYNCHRONIZED);
			tail = new TailRenderer(tailCanvas);
		} catch (err) {
			highlightGroup.remove();
			committed.remove();
			wetCanvas.remove();
			tailCanvas.remove();
			log(`wet ink context refused (${String(err)}); slides ink inert for this deck`);
			return false;
		}
		wet.smooth = true;
		wet.shape = true;
		this.layers = {
			highlightGroup,
			highlight,
			highlightCtx,
			wetTool: "pen",
			committed,
			ctx,
			wetCanvas,
			wet,
			tailCanvas,
			tail,
			index,
			cssWidth: 0,
			cssHeight: 0,
		};
		if (diagnosticsEnabled()) {
			const vw = this.revealEl.clientWidth;
			const vh = this.revealEl.clientHeight;
			const mountDpr = win.devicePixelRatio || 1;
			const ratio = slidesBackingScale(vw, vh, mountDpr);
			const mountSize = computeCanvasSize(vw, vh, ratio);
			log(
				`mount: four canvases on ${describe(this.revealEl)}, starting on slide ${index}, ` +
					`wet desynchronized: requested ${wet.requested} actual ${wet.actualDesynchronized}, ` +
					`backing ${mountSize.backingW}x${mountSize.backingH} at ratio ${ratio.toFixed(3)} ` +
					`(dpr ${mountDpr}${ratio < mountDpr ? ", capped" : ""}), build ${this.host.buildId}`
			);
		}
		this.measureDeckTheme();
		return true;
	}

	function measureDeckTheme(this: SlidesDeck): void {
		const doc = this.revealEl.ownerDocument;
		const win = doc.defaultView ?? window;
		const rgb = opaqueRgb(win.getComputedStyle(this.revealEl)?.backgroundColor);
		if (rgb !== null) {
			this.setDeckTheme(relativeLuminance(rgb.r, rgb.g, rgb.b) < DARK_MAX_LUMINANCE, "measured");
			return;
		}
		const head: HeadLike | null = (doc as unknown as { head?: HeadLike | null }).head ?? null;
		if (typeof head?.querySelector === "function") {
			if (head.querySelector(BLACK_DECK_LINK)) return void this.setDeckTheme(true, "link");
			if (head.querySelector(WHITE_DECK_LINK)) return void this.setDeckTheme(false, "link");
		}
		this.setDeckTheme(isDarkTheme(doc), "body");
	}

	function setDeckTheme(this: SlidesDeck, dark: boolean, how: "measured" | "link" | "body"): void {
		this.deckDark = dark;
		setInkThemeOverride(dark);
		if (diagnosticsEnabled()) log(`deck theme: ${dark ? "dark" : "light"} (${how})`);
	}

	function onCssChange(this: SlidesDeck): void {
		if (this.disposed) return;
		const before = this.deckDark;
		this.measureDeckTheme();
		if (this.deckDark !== before) this.repaint();
	}

	function win(this: SlidesDeck): Window {
		return this.revealEl.ownerDocument.defaultView ?? window;
	}

	function measureGeometry(this: SlidesDeck): DeckGeometry {
		this.moveTrace.countLayoutRead();
		const rect = this.slidesEl.getBoundingClientRect();
		const layoutWidth = this.slidesEl.clientWidth;
		const k = slideScale(rect, layoutWidth);
		const camera = slideCamera(rect, this.revealEl.getBoundingClientRect(), k);
		const geom = { rect, k, layoutWidth, camera };
		this.geom = geom;
		return geom;
	}

	function geometry(this: SlidesDeck): DeckGeometry {
		return this.geom ?? this.measureGeometry();
	}

	function refresh(this: SlidesDeck): void {
		this.cancelFollow();
		if (this.eraserHover !== null) this.hideEraserCursor();
		this.syncGeometry();
		this.repaint();
		this.redrawLiveStroke();
	}

	function watchResolution(this: SlidesDeck): void {
		this.unwatchResolution();
		const win = this.win();
		const dpr = win.devicePixelRatio || 1;
		this.watchedDpr = dpr;
		if (typeof win.matchMedia !== "function") return;
		const mq = win.matchMedia(`(resolution: ${dpr}dppx)`);
		if (!mq || typeof mq.addEventListener !== "function") return;
		const fn = () => {
			if (this.disposed) return;
			if (diagnosticsEnabled()) {
				log(`devicePixelRatio changed from ${dpr} to ${this.win().devicePixelRatio || 1}`);
			}
			this.refresh();
			this.watchResolution();
		};
		this.mediaQuery = mq;
		this.mediaFn = fn;
		mq.addEventListener("change", fn);
	}

	function unwatchResolution(this: SlidesDeck): void {
		if (this.mediaQuery && this.mediaFn) {
			this.mediaQuery.removeEventListener("change", this.mediaFn);
		}
		this.mediaQuery = null;
		this.mediaFn = null;
	}

	function syncGeometry(this: SlidesDeck): void {
		this.measureGeometry();
		if (!this.ensureCanvasesMounted()) return;
		const l = this.layers;
		if (!l) return;
		const win = this.revealEl.ownerDocument.defaultView ?? window;
		const w = this.revealEl.clientWidth;
		const h = this.revealEl.clientHeight;
		if (w <= 0 || h <= 0) return;
		const dpr = win.devicePixelRatio || 1;
		if (dpr !== this.watchedDpr) this.watchResolution();
		const ratio = slidesBackingScale(w, h, dpr);
		const size = computeCanvasSize(w, h, ratio);
		const cssW = `${size.cssW}px`;
		const cssH = `${size.cssH}px`;
		l.cssWidth = size.cssW;
		l.cssHeight = size.cssH;
		for (const canvas of [l.highlight, l.committed, l.wetCanvas, l.tailCanvas]) {
			if (canvas.style.width !== cssW || canvas.style.height !== cssH) {
				canvas.style.width = cssW;
				canvas.style.height = cssH;
			}
			if (canvas.width !== size.backingW || canvas.height !== size.backingH) {
				canvas.width = size.backingW;
				canvas.height = size.backingH;
			}
		}
		l.ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
		l.highlightCtx.setTransform(ratio, 0, 0, ratio, 0, 0);
		l.wet.applyDpr(ratio);
		l.tail.applyDpr(ratio);
		const deckW = this.slidesEl.clientWidth;
		const deckH = this.slidesEl.clientHeight;
		if (deckW > 0 && deckH > 0) this.deckSize = { width: deckW, height: deckH };
	}

	function ensureCanvasesMounted(this: SlidesDeck): boolean {
		const l = this.layers;
		if (!l) return false;
		const liveParent = l.wetTool === "highlighter" ? l.highlightGroup : this.revealEl;
		if (
			l.highlightGroup.parentElement === this.revealEl &&
			l.highlight.parentElement === l.highlightGroup &&
			l.committed.parentElement === this.revealEl &&
			l.wetCanvas.parentElement === liveParent &&
			l.tailCanvas.parentElement === liveParent
		) {
			return true;
		}
		if (this.remounting) return false;
		this.remounting = true;
		try {
			const index = l.index;
			this.cancelFollow();
			l.highlightGroup.remove();
			l.committed.remove();
			l.wetCanvas.remove();
			l.tailCanvas.remove();
			this.layers = null;
			log(`canvases no longer under ${describe(this.revealEl)}; remounting on slide ${index}`);
			if (!this.mountCanvases(index)) return false;
			this.syncGeometry();
		} finally {
			this.remounting = false;
		}
		return this.layers !== null;
	}

	function repaint(this: SlidesDeck): void {
		this.cancelFollow();
		if (!this.ensureCanvasesMounted()) return;
		const l = this.layers;
		if (!l) return;
		l.ctx.clearRect(0, 0, l.cssWidth || l.committed.width, l.cssHeight || l.committed.height);
		l.highlightCtx.clearRect(0, 0, l.cssWidth || l.highlight.width, l.cssHeight || l.highlight.height);
		const cam = this.geometry().camera;
		for (const s of this.strokes.get(l.index) ?? []) {
			drawStroke(s.tool === "highlighter" ? l.highlightCtx : l.ctx, cam, s, undefined, true);
		}
	}

	function dressWet(this: SlidesDeck, l: Layers, tool: InkTool): void {
		if (l.wetTool === tool) return;
		const parent = tool === "highlighter" ? l.highlightGroup : this.revealEl;
		parent.appendChild(l.wetCanvas);
		parent.appendChild(l.tailCanvas);
		l.wetTool = tool;
	}

export function installSlidesMount(proto: SlidesDeck): void {
	installMethods(proto, {
		remount,
		mountCanvases,
		measureDeckTheme,
		setDeckTheme,
		onCssChange,
		win,
		measureGeometry,
		geometry,
		refresh,
		watchResolution,
		unwatchResolution,
		syncGeometry,
		ensureCanvasesMounted,
		repaint,
		dressWet,
	});
}
