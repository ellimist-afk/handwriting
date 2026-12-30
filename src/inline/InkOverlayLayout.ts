import { Platform } from "obsidian";
import { contentOriginLeft } from "./ContentOrigin";
import { anchorTop } from "./DocumentTop";
import { anchorParityBar, refuseDocumentAnchor } from "./DocumentAnchor";
import { stableCameraOriginY } from "./CameraOriginY";
import { computeCanvasSize } from "../diag/Raster";
import { MAX_VIEWPORT_LAYOUT } from "./PinchScale";
import { backingScale, canvasLayerBox, fontZoomFactor, ownedEffectiveScale, rasterScale } from "./ZoomScale";
import { scrollProbeExtent } from "./ScrollProbe";
import { paperRowPx } from "./PaperPlan";
import { installMethods } from "./InstallMethods";
import { refreshPenOnlyGate } from "./PenOnlyTouch";
import { restInNewPane } from "./InkOverlayPanSettle";
import { CONTENT_ORIGIN_EPSILON, SCALE_EPSILON, bumpCanvasReallocs, inlineInk, type InkOverlayPlugin } from "./InkOverlay";

declare module "./InkOverlay" {
	interface InkOverlayPlugin {
		watchResolution(): void;
		unwatchResolution(): void;
		replayDeferredResize(lift?: boolean): void;
		handleResize(lift?: boolean): void;
		resolveColumnLeft(left: number | null): number;
		columnLeft(): number;
		originLineResized(): void;
		watchOriginLine(line: Element | null, left: number): void;
		originStyle(el: Element): CSSStyleDeclaration;
		ownedColumnLayoutLeft(line: Element | null): number | null;
		canonicalCameraY(raw: number, adopt: boolean): number;
		gateAnchorParity(reason: string, implied: number, rungTopLayout: number): void;
		anchorTopExactOnZoomHost(overlayTop: number): boolean;
		zoomRectExactLimit(): number;
		commitRepaintOwed?: boolean;
	}
}

export function redrawLiveStrip(o: InkOverlayPlugin, shift?: { x: number; y: number }): void {
	const live = o.builder, wet = o.activeWet, count = live?.pointCount ?? 0;
	const sized = wet === o.wet ? !o.wetDeferred : wet === o.highlightWet && !o.highlightPairDeferred;
	const sofar = live && count > 0 && sized ? live.finish() : undefined;
	if (!live || !sofar) return;
	const pts = sofar.points.slice(0, count), cam = o.camera.snapshot;
	const replay = (): void => {
		wet.beginStroke(pts[0]!, o.activeStyle, sofar.tool === "highlighter", live.resolvedPressureProfile);
		for (let i = 1; i < pts.length; i++) wet.appendPoint(cam, o.activeStyle, pts[i]!);
	};
	if (shift) wet.repaintUncovered(shift.x, shift.y, replay);
	else replay();
}

	function watchResolution(this: InkOverlayPlugin): void {
		this.unwatchResolution();
		const dpr = this.winRef.devicePixelRatio || 1;
		const mq = this.winRef.matchMedia(`(resolution: ${dpr}dppx)`);
		const fn = () => {
			this.handleResize();
			this.watchResolution();
		};
		this.mediaQuery = mq;
		this.mediaFn = fn;
		mq.addEventListener("change", fn);
	}

	function unwatchResolution(this: InkOverlayPlugin): void {
		if (this.mediaQuery && this.mediaFn) {
			this.mediaQuery.removeEventListener("change", this.mediaFn);
		}
		this.mediaQuery = null;
		this.mediaFn = null;
	}

	function replayDeferredResize(this: InkOverlayPlugin, lift = false): void {
		if (!this.resizeDeferred) return;
		this.resizeDeferred = false;
		if (this.container && !this.frame.locked) this.handleResize(lift);
	}

	function handleResize(this: InkOverlayPlugin, lift = false): void {
		const hidden = this.scaleGeometryValid === false;
		resizeOverlay.call(this, lift);
		if (hidden && this.scaleGeometryValid && !lift) restInNewPane(this);
		refreshPenOnlyGate(this);
	}

	function resizeOverlay(this: InkOverlayPlugin, lift: boolean): void {
  if(this.deferPinchRaster())return;
		this.restorePinchLayers();
  this.mobileTools?.refresh();
  this.noteZoomControls?.refresh();
  this.scrollExpansion?.rebase(this.view.scrollDOM.scrollLeft,this.view.scrollDOM.scrollTop,true);
  const layout=this.viewportLayout;
  if(layout&&layout.parent.clientWidth>0&&layout.parent.clientHeight>0&&this.viewportStyleDirty)this.scheduleViewportStyleRefresh();
  this.resizeDeferred=!!layout&&this.frame.locked&&layout.parent.clientWidth>0&&layout.parent.clientHeight>0&&
   (layout.parent.clientWidth!==layout.paneWidth||layout.parent.clientHeight!==layout.paneHeight);
  if(layout && !this.frame.locked && layout.parent.clientWidth>0 && layout.parent.clientHeight>0 &&
   (layout.parent.clientWidth!==layout.paneWidth||layout.parent.clientHeight!==layout.paneHeight)) {
   const width=layout.width+layout.parent.clientWidth-layout.paneWidth;
   const height=layout.height+layout.parent.clientHeight-layout.paneHeight;
   if(width>0&&height>0&&width/this.pinchScaleNow<=MAX_VIEWPORT_LAYOUT&&height/this.pinchScaleNow<=MAX_VIEWPORT_LAYOUT) {
    const savedLeft=this.view.scrollDOM.scrollLeft,savedTop=this.view.scrollDOM.scrollTop;
        layout.width=width;layout.height=height;layout.paneWidth=layout.parent.clientWidth;layout.paneHeight=layout.parent.clientHeight;
    const natural=this.measureNaturalColumn({width,height});
    if(natural.column>0){layout.column=natural.column;layout.columnBox=natural.columnBox;layout.lineContent=natural.lineContent;layout.sizerWidth=natural.sizerWidth;layout.sizerMargin=natural.sizerMargin;layout.gutterX=natural.gutterX;layout.sizerColumn=natural.sizerColumn;layout.columnInset=natural.columnInset;layout.ownLines=natural.ownLines;layout.left=natural.left;layout.right=natural.right;}
    layout.columnLocal=natural.columnLocal;layout.columnReserve=natural.columnReserve;layout.columnPad=natural.columnPad;layout.columnInner=natural.columnInner;
    layout.columnAuto=natural.columnAuto;
    this.applyViewportBox(this.pinchScaleNow);
    this.view.scrollDOM.scrollLeft=savedLeft;this.view.scrollDOM.scrollTop=savedTop;
    if(this.scaleGeometryValid!==false&&this.commitCameraScale(this.pinchScaleNow, undefined, undefined, true)){if(!lift)restInNewPane(this);return;}
   }
  }
		if (this.pinchPreview) return;
		this.clearSnapPreview();
		if (!this.container) return;
		if (this.canvasMode) this.lastExtentInputs = null;
		this.syncBand();
		const prevScale = this.scale;
		const rect = this.container.getBoundingClientRect();
		if (rect.width === 0 || rect.height === 0) {
			if (!this.frame.locked) {
				this.scaleGeometryValid = false;
				this.router?.cameraTransformChanged();
			}
			if (!this.frame.locked && this.committedCanvas.width > 0) this.releaseBackings();
			return;
		}
		const paintedDpr = this.dpr;
		this.dpr = this.winRef.devicePixelRatio || 1;
		const measuredCssScale = ownedEffectiveScale({
			visualWidth: rect.width,
			layoutWidth: this.container.offsetWidth,
			cmScaleX: this.view.scaleX,
		}, this.pinchScaleNow);
		if (measuredCssScale === null) {
			if (!this.frame.locked) {
				this.scaleGeometryValid = false;
				this.router?.cameraTransformChanged();
			}
			return;
		}
		this.contentStyle ??= this.winRef.getComputedStyle(this.view.contentDOM);
		this.lastFontStr = this.contentStyle.fontSize;
		const rowMoved = this.contentStyle.lineHeight !== this.lastLineHeightStr;
		this.lastLineHeightStr = this.contentStyle.lineHeight;
		const fontPx = Number.parseFloat(this.lastFontStr);
		if (this.refFontPx <= 0 && Number.isFinite(fontPx) && fontPx > 0) {
			this.refFontPx = fontPx;
			const path = this.view.state ? this.filePath() : null;
			if (path !== null) inlineInk.setFontRefPx(path, fontPx);
		}
		const measuredFontZoom = fontZoomFactor(fontPx, this.refFontPx);
		if (!this.frame.locked) {
			this.scaleGeometryValid = true;
			if (Math.abs(measuredCssScale - this.cssScale) > this.cssScale * SCALE_EPSILON)
				this.router?.cameraTransformChanged();
			this.cssScale = measuredCssScale;
   if(this.viewportLayout && Math.abs(measuredCssScale/this.pinchScaleNow-this.viewportLayout.externalScale)>SCALE_EPSILON) this.viewportLayout.externalScale=measuredCssScale/this.pinchScaleNow;
			const fontMoved = measuredFontZoom !== this.fontZoom;
			if (fontMoved || ((this.zoomedText || this.signatureUnread || !this.lineAnchors?.sig) && this.pinchScaleNow === 1)) this.requestLineSignature();
			this.fontZoom = measuredFontZoom;
			this.scale = this.cssScale * this.fontZoom;
			this.paperFontPx = fontPx;
			this.paperRowPx = paperRowPx(this.lastLineHeightStr, this.view.defaultLineHeight);
			this.paperRestZoom = Number.NaN;
			this.updatePaperSpacing();
			if (fontMoved || this.columnChromeUnread) {
				this.columnChromeUnread = false;
				this.applyColumnHold();
			}
		} else if (rowMoved) {
			this.paperRowPx = paperRowPx(this.lastLineHeightStr, this.view.defaultLineHeight);
			this.updatePaperSpacing();
		}
		if (this.retryCanvasOffReset()) return;
		if (!this.inUpdate && !this.commitDepth && !this.frame.locked && this.restoreWhenSized && this.noteCameraRestore &&
			this.restoreNoteCamera(this.noteCameraRestore) === "restored") return;
		const layoutW = this.container.offsetWidth || rect.width;
		const layoutH = this.container.offsetHeight || rect.height;
		const raster = rasterScale(measuredCssScale, this.pinchScaleNow, SCALE_EPSILON);
		const backing = backingScale(
			this.dpr,
			raster,
			layoutW,
			layoutH,
			Platform.isMobileApp
		);
		const size = computeCanvasSize(layoutW, layoutH, backing);
		const restored = this.backingRestored === true;
		const unchanged =
			!restored &&
			this.scale === prevScale &&
			this.committedCanvas.width === size.backingW &&
			this.committedCanvas.height === size.backingH &&
			this.cssWidth === size.cssW &&
			this.cssHeight === size.cssH;
		this.cssWidth = size.cssW;
		this.cssHeight = size.cssH;
		if (unchanged) {
			if (!this.frame.locked) this.router?.refreshRect();
			if (!this.frame.locked) {
				const contentLeft = this.columnLeft();
				if (Math.abs(contentLeft - this.lastSyncContentLeft) > CONTENT_ORIGIN_EPSILON) {
					this.syncCamera();
					this.scheduleRepaint("content-resize");
				}
			}
			return;
		}
		this.backingRestored = false;
		if (restored) this.dropRestoredPictures();
		else this.takeStandIn(paintedDpr, backing);
		for (const c of [
			this.committedCanvas,
			this.wetCanvas,
			this.highlightCanvas,
			this.highlightWetCanvas,
		]) {
			const deferred = (this.highlightPairDeferred && (c === this.highlightCanvas || c === this.highlightWetCanvas)) ||
				(this.wetDeferred && c === this.wetCanvas);
			if (!deferred) {
				bumpCanvasReallocs();
				c.width = size.backingW;
				c.height = size.backingH;
			}
			if (this.standIn) this.standIn.mark = null;
			const box = canvasLayerBox(size.cssW, size.cssH, raster, this.zoomFormAt(this.pinchScaleNow));
			c.setCssStyles({ width: `${box.width}px`, height: `${box.height}px`, transform: box.transform, transformOrigin: box.transform ? "0 0" : "" });
		}
		const layer = this.attachedLayer;
		if (layer) {
			const box = canvasLayerBox(size.cssW, size.cssH, raster, this.zoomFormAt(this.pinchScaleNow));
			for (const c of [layer.pen, layer.hl]) c.setCssStyles({ width: `${box.width}px`, height: `${box.height}px`, transform: box.transform, transformOrigin: box.transform ? "0 0" : "" });
			layer.invalidate("layout");
			if (restored) layer.canvasesRestored();
		}
		const rectBackingW = Math.round(rect.width * this.dpr);
		this.backingBoxMismatch = Math.abs(size.backingW - rectBackingW) > 1
			? { backingW: size.backingW, rectBackingW }
			: null;
		this.committedCtx.setTransform(backing, 0, 0, backing, 0, 0);
		this.committedBacking = backing;
		if (!this.highlightPairDeferred) this.highlightCtx.setTransform(backing, 0, 0, backing, 0, 0);
		this.wet.applyDpr(backing);
		this.highlightWet.applyDpr(backing);
		this.highlightWet.setInlineWidthFloor?.(backing, this.dpr);
		this.tail.applyDpr(backing);
		this.wet.noteBackingCleared?.();
		this.wet.dropWetTile?.();
		this.highlightWet.noteBackingCleared?.();
		this.tail.noteBackingCleared?.();
		this.tail.configureInlineBacking(size.cssW, size.cssH, backing, raster, this.zoomFormAt(this.pinchScaleNow));
		this.wet.tileTranslate = this.translateSupported();
		this.wet.configureWetTile?.(this.wetTileCanvas, size.cssW, size.cssH, backing, raster, this.zoomFormAt(this.pinchScaleNow));
		redrawLiveStrip(this);
		this.committedBlank = this.highlightBlank = true;
		if (!this.frame.locked) this.router?.refreshRect();
		this.axisChecked = false;
		this.damage.addAll();
		this.indexDirty = true;
		this.lastPaintCam = null;
		if ((this.commitDepth || 0) > 0) {
			this.commitRepaintOwed = true;
		} else if (this.builder === null && this.mode === "ink" && !this.inkPaintAwaitsMeasure) {
			this.repaint();
		} else {
			this.scheduleRepaint("resize");
		}
	}

	function resolveColumnLeft(this: InkOverlayPlugin, left: number | null): number {
		if (left !== null) {
			this.lastGoodColumnLeft = left;
			return left;
		}
		return (
			this.lastGoodColumnLeft ?? this.view.contentDOM.getBoundingClientRect().left
		);
	}

	function columnLeft(this: InkOverlayPlugin): number {
		return this.resolveColumnLeft(this.unpanX(contentOriginLeft(this.view.contentDOM)));
	}

	function originLineResized(this: InkOverlayPlugin): void {
		if (!this.container || this.frame.locked) return;
		const before = this.lastSyncContentLeft;
		this.syncCamera();
		if (Math.abs(this.lastSyncContentLeft - before) > CONTENT_ORIGIN_EPSILON) {
			this.scheduleRepaint("content-resize");
		}
	}

	function watchOriginLine(this: InkOverlayPlugin, line: Element | null, left: number): void {
		if (line === this.originLine) return;
		const observer = this.originLineObserver;
		if (!observer) return;
		if (line === null && this.originLine?.isConnected) return;
		if (
			line !== null &&
			this.originLine?.isConnected &&
			Math.abs(left - this.lastSyncContentLeft) <= CONTENT_ORIGIN_EPSILON
		) {
			return;
		}
		if (this.originLine) observer.unobserve(this.originLine);
		this.originLine = line;
		if (line) observer.observe(line);
	}

	function originStyle(this: InkOverlayPlugin, el: Element): CSSStyleDeclaration {
		this.originStyles ??= new WeakMap<Element, CSSStyleDeclaration>();
		let value = this.originStyles.get(el);
		if (!value) { value = this.winRef.getComputedStyle(el); this.originStyles.set(el, value); }
		return value;
	}

	function ownedColumnLayoutLeft(this: InkOverlayPlugin, line: Element | null): number | null {
		if (!this.viewportLayout || !this.band || !line) return null;
		const scroller = this.view.scrollDOM, sizer = this.panSizer();
		if (!sizer || !sizer.contains(line)) return null;
		const reserve = this.leftReserveHeld > 0 ? this.leftReserveHeld : 0;
		const isReserve = (translate: string): boolean => {
			const parts = translate.trim().split(/\s+/);
			return reserve > 0 && parts.length === 1 && Math.abs(parseFloat(parts[0]!) - reserve) <= 0.01;
		};

		let x = 0;
		for (let el: Element | null = line; el && el !== scroller; el = el.parentElement) {
			const parent: Element | null = el.parentElement;
			if (!parent) return null;
			const cs = this.originStyle(el), ps = this.originStyle(parent);
			if (cs.direction !== 'ltr' || cs.writingMode !== 'horizontal-tb' || cs.cssFloat !== 'none' ||
				(cs.position !== 'static' && cs.position !== 'relative') ||
				(cs.position === 'relative' && ((cs.left !== 'auto' && parseFloat(cs.left) !== 0) || (cs.right !== 'auto' && parseFloat(cs.right) !== 0))) ||
				(el !== sizer && cs.transform !== 'none') || (cs.translate !== 'none' && !(el === sizer && isReserve(cs.translate))) || cs.rotate !== 'none' || cs.scale !== 'none' ||
				(cs.display !== 'block' && cs.display !== 'flow-root' && cs.display !== 'flex') || ps.display.includes('grid') ||
				(cs.zoom !== '1' && cs.zoom !== 'normal') || (ps.zoom !== '1' && ps.zoom !== 'normal')) return null;
			if (ps.display.includes('flex')) {
				const row = ps.flexDirection === 'row';
				const alignment = cs.alignSelf === 'auto' ? ps.alignItems : cs.alignSelf;
				if (ps.flexWrap !== 'nowrap' || cs.order !== '0') return null;
				if (row && ps.justifyContent !== 'normal' && ps.justifyContent !== 'start' && ps.justifyContent !== 'flex-start' && ps.justifyContent !== 'left') return null;
				if (!row && (ps.flexDirection !== 'column' || (alignment !== 'normal' && alignment !== 'stretch' && alignment !== 'start' && alignment !== 'flex-start'))) return null;
				if (row) for (let sibling: Element | null = parent.firstElementChild; sibling; sibling = sibling.nextElementSibling) {
					if (sibling === el) continue;
					const ss = this.originStyle(sibling);
					if (ss.display !== 'none' && ss.position !== 'absolute' && ss.position !== 'fixed') return null;
				}
			}
			const margin = parseFloat(cs.marginLeft), padding = parseFloat(ps.paddingLeft), border = parent === scroller ? 0 : parseFloat(ps.borderLeftWidth);
			if (!Number.isFinite(margin) || !Number.isFinite(padding) || !Number.isFinite(border)) return null;
			x += margin + padding + border;
			if (el === sizer && cs.translate !== 'none') x += reserve;
			if (parent === scroller) return x;
		}
		return null;
	}

	function canonicalCameraY(this: InkOverlayPlugin, raw: number, adopt: boolean): number {
		const canvases = [this.committedCanvas, this.highlightCanvas, this.wetCanvas, this.highlightWetCanvas, this.tailCanvas];
		const backing = Math.max(...canvases.map(c => c ? Math.max(c.width / this.cssWidth, c.height / this.cssHeight) : NaN));
		if (!this.viewportLayout || !this.band || !this.scaleGeometryValid || !Number.isFinite(raw) || !Number.isFinite(backing)) {
			if (adopt) this.cameraOriginY = null;
			return raw;
		}
		const basis = [this.filePath(), this.view.contentDOM, this.container, this.panSizer(), this.band,
			this.cssScale, this.fontZoom, this.panX(), this.panY(), this.rasterPan?.x, this.rasterPan?.y,
			this.contentStyle?.paddingTop, this.view.scaleX, this.view.scaleY, this.dpr, backing,
			this.viewportLayout];
		const priorY = this.cameraOriginY ? this.cameraOriginY.y : null;
		const y = stableCameraOriginY(raw, this.cameraOriginY, basis, this.cssScale, this.fontZoom, backing);
		if (adopt) this.anchorAdoptionEvent = priorY === null || (y === raw && raw !== priorY);
		if (adopt && (y === raw || !this.cameraOriginY)) this.cameraOriginY = { y, basis };
		return y;
	}

	function gateAnchorParity(this: InkOverlayPlugin, reason: string, implied: number, rungTopLayout: number): void {
		const shipped = anchorTop(this.view, this.contentStyle?.paddingTop, this.cssScale);
		const contentTop = this.view.contentDOM.getBoundingClientRect().top;
		const bar = anchorParityBar(contentTop, rungTopLayout, this.cssScale);
		if (Number.isFinite(implied) && Number.isFinite(shipped) && Math.abs(implied - shipped) <= bar) return;
		refuseDocumentAnchor(this.view, { implied, shipped, bar, reason });
		scrollProbeExtent(`document anchor refused (${reason}): implied ${implied} vs anchorTop ${shipped}, delta ${Math.abs(implied - shipped)} > bar ${bar}`);
	}

	function anchorTopExactOnZoomHost(this: InkOverlayPlugin, overlayTop: number): boolean {
		const layout = this.viewportLayout;
		if (!layout || !this.container || !this.zoomFormAt(this.pinchScaleNow)) return false;
		if (layout.baseTransform !== "none" && layout.baseTransform !== "") return false;
		if (this.dpr !== 1 && this.dpr !== 2) return false;
		const width = this.container.offsetWidth;
		const own = layout.baseZoom * this.pinchScaleNow;
		if (!(width > 0) || !(own > 0) || !Number.isFinite(this.cssScale)) return false;
		if (Math.abs(this.cssScale / own - 1) > 2 / width) return false;
		return Math.abs(this.view.scrollDOM.scrollTop * this.cssScale) + Math.abs(overlayTop) < this.zoomRectExactLimit() / this.dpr;
	}

	function zoomRectExactLimit(this: InkOverlayPlugin): number {
		return 2 ** 18;
	}

export function installLayout(proto: InkOverlayPlugin): void {
	installMethods(proto, {
		watchResolution,
		unwatchResolution,
		replayDeferredResize,
		handleResize,
		resolveColumnLeft,
		columnLeft,
		originLineResized,
		watchOriginLine,
		originStyle,
		ownedColumnLayoutLeft,
		canonicalCameraY,
		gateAnchorParity,
		anchorTopExactOnZoomHost,
		zoomRectExactLimit,
	});
}
